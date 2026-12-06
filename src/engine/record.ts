/**
 * Record plans: filling one record — the table's row, a nested group, or one entry of a list.
 *
 * Variables are settled one at a time in a fixed order (gate questions before the questions
 * they gate). Every record-level condition of the schema is tracked while this happens: as
 * soon as all but one of a condition's variables have values, what the condition still demands
 * of the last one is worked out and that variable is drawn from what remains — a skip rule
 * that fires pins its target to the "not applicable" code, one that does not removes that code.
 *
 * Before a value is committed, the conditions it completes are looked at: if it would leave
 * another variable with nothing to take, it is rejected and another is tried (forward
 * checking). When nothing fits, the record is abandoned and started again.
 *
 * Missing data are applied in a second pass over a complete record, so that the reasons for
 * missingness can depend on true values while every rule is still enforced on what is
 * reported: a gate reported as "don't know" no longer forces its follow-up question to "not
 * applicable", and a follow-up whose gate changed is brought back in line with the rules.
 */
import { SchemaSimError } from '../errors.js';
import { isObject, show, type Json, type JsonObject } from '../json.js';
import { hashString32, type State4 } from '../rng.js';
import { F, T, U, atomsOf, condKey, evaluateFor, domainFor, hasOpaque, literalsOf, reduceCond, type Cond, type Truth } from '../schema/cond.js';
import type { Domain } from '../schema/domain.js';
import type { RecordModel, RuleType } from '../schema/model.js';
import { normCdf, normQuantile } from '../stats/special.js';
import type { Engine } from './engine.js';
import {
  FAILED,
  OMIT,
  type CopulaBlock,
  type Drawn,
  type Frame,
  type Gen,
  type Latent,
  type Narrowing,
  type Selection,
} from './types.js';
import { TIERS, type DrawTable, type Restricted, type Structured, type ValuePlan } from './value.js';

/** What a condition demands once a single variable is left open. */
type Residual = true | false | { variable: number; narrowing: Narrowing };

const SALT_PRESENCE = 0x70726573;
const SALT_MASK = 0x6d61736b;
const SALT_CODE = 0x636f6465;
const SALT_REDRAW = 0x72656472;
const SALT_COPULA = 0x636f7075;
const SALT_LATENT = 0x6c617465;
const MAX_TRIES = 48;
const NO_EXCLUSIONS: readonly number[] = [];
const RULE_PRIORITY: Record<RuleType, number> = { skip: 0, applicability: 1, presence: 2, narrow: 3, other: 4 };

class State {
  readonly frame: Frame;
  /** A view of the reported values, for values that are recomputed from what is reported. */
  readonly view: Frame;
  /** Reported values; the frame's own array while complete data are being generated. */
  out: Array<Json | undefined>;
  readonly reported: Array<Json | undefined>;
  readonly truth: Uint8Array;
  readonly pending: Int32Array;
  readonly narrow: Narrowing[][];
  readonly mask: Uint8Array;
  readonly u: Float64Array;
  readonly undo: number[] = [];

  constructor(variables: number, atoms: number, constraints: number, latents: number) {
    this.frame = { vals: new Array<Json | undefined>(variables).fill(undefined), parent: null, index: 0, latents: new Array<Json | undefined>(latents).fill(undefined) };
    this.reported = new Array<Json | undefined>(variables).fill(undefined);
    this.view = { vals: this.reported, parent: null, index: 0, latents: this.frame.latents };
    this.out = this.frame.vals;
    this.truth = new Uint8Array(atoms);
    this.pending = new Int32Array(constraints);
    this.narrow = Array.from({ length: variables }, () => []);
    this.mask = new Uint8Array(variables);
    this.u = new Float64Array(variables).fill(Number.NaN);
  }
}

export class RecordPlan {
  readonly key: number;
  readonly plans: ValuePlan[];
  /** Helper variables that are drawn but not written out. Added by the specification. */
  readonly latents: Latent[] = [];
  /** Groups of variables tied together by a Gaussian copula. Added by the specification. */
  readonly blocks: CopulaBlock[] = [];
  /** The order in which variables (and latent variables, numbered after them) are settled. */
  order: number[] = [];
  /** Why the order is what it is: for each variable, the variables that must come first. */
  readonly before: number[][] = [];

  private readonly names: string[];
  private readonly atomsByVariable: number[][];
  /** Conditions that are tracked while the record is filled, by variable. */
  private readonly constraintsByVariable: number[][];
  private readonly initialPending: Int32Array;
  private readonly staticNarrow: Narrowing[][];
  /** Conditions that can only be judged on the finished record. */
  private readonly finalConstraints: number[] = [];
  private readonly residuals: Array<Map<number | string, Residual>>;
  private readonly narrowings = new Map<string, Narrowing>();
  private readonly extras = new Map<string, Narrowing[][]>();
  private readonly pool: State[] = [];
  private readonly latentStore = new WeakMap<object, Array<Json | undefined>>();
  private maskable: number[] = [];
  private nestedMissing: boolean[] = [];
  private finalized = false;
  private scratch = new Float64Array(0);

  constructor(
    readonly engine: Engine,
    readonly model: RecordModel,
  ) {
    this.key = hashString32(`${model.path}{}`);
    this.plans = model.variables.map((variable) => engine.valuePlan(variable));
    this.names = model.variables.map((variable) => variable.name);
    const count = model.variables.length;
    this.atomsByVariable = Array.from({ length: count }, () => []);
    for (const atom of model.atoms) this.atomsByVariable[atom.variable]!.push(atom.index);
    this.constraintsByVariable = Array.from({ length: count }, () => []);
    this.staticNarrow = Array.from({ length: count }, () => []);
    this.initialPending = new Int32Array(model.constraints.length);
    this.residuals = model.constraints.map(() => new Map());
    for (const constraint of model.constraints) {
      if (hasOpaque(constraint.cond)) {
        this.finalConstraints.push(constraint.index);
        continue;
      }
      if (constraint.variables.length === 1) {
        // Concerns one variable only: a standing restriction.
        this.staticNarrow[constraint.variables[0]!]!.push(this.narrowing(constraint.cond));
        continue;
      }
      this.initialPending[constraint.index] = constraint.variables.length;
      for (const variable of constraint.variables) this.constraintsByVariable[variable]!.push(constraint.index);
    }
  }

  // -------------------------------------------------------------------------------------------
  // Preparation
  // -------------------------------------------------------------------------------------------

  /** Can anything in this record (or below it) go missing? */
  get hasMissing(): boolean {
    for (const plan of this.plans) if (plan.masker || plan.nestedMissing) return true;
    return false;
  }

  /** The longest list this record can be an entry of: entries numbered by a sequence cannot outnumber its values. */
  sequenceCapacity(): number {
    let capacity = Infinity;
    for (const plan of this.plans) {
      if (plan.source?.sequence && plan.source.capacity !== undefined) capacity = Math.min(capacity, plan.source.capacity);
    }
    return capacity;
  }

  /** Fix the order of the variables. Call after sources, latent variables and copula blocks are in place. */
  finalize(): void {
    if (this.finalized) return;
    this.finalized = true;
    const variables = this.model.variables;
    const count = variables.length;
    const total = count + this.latents.length;
    const next: Array<Set<number>> = Array.from({ length: total }, () => new Set());
    const before: Array<Set<number>> = Array.from({ length: total }, () => new Set());
    const label = (node: number): string => (node < count ? variables[node]!.path : `latent "${this.latents[node - count]!.name}"`);
    const reaches = (from: number, to: number): boolean => {
      if (from === to) return true;
      const seen = new Set<number>([from]);
      const stack = [from];
      while (stack.length > 0) {
        for (const node of next[stack.pop()!]!) {
          if (node === to) return true;
          if (!seen.has(node)) {
            seen.add(node);
            stack.push(node);
          }
        }
      }
      return false;
    };
    const link = (from: number, to: number): void => {
      next[from]!.add(to);
      before[to]!.add(from);
    };
    // What the specification requires: a variable is drawn after the variables its distribution reads.
    const hard = (parents: readonly number[], node: number): void => {
      for (const parent of parents) {
        if (parent === node || parent < 0 || parent >= total) continue;
        if (reaches(node, parent)) {
          throw new SchemaSimError(
            'spec',
            `Circular dependency: ${label(node)} is specified in terms of ${label(parent)}, which (directly or indirectly) depends on ${label(node)}.`,
          );
        }
        link(parent, node);
      }
    };
    this.plans.forEach((plan, v) => {
      if (plan.source) hard(plan.source.parents, v);
    });
    this.latents.forEach((latent, l) => hard(latent.parents, count + l));
    // What the schema suggests: the variables a rule tests come before the variables it constrains.
    const rules = [...this.model.rules].sort((a, b) => RULE_PRIORITY[a.type] - RULE_PRIORITY[b.type] || a.index - b.index);
    for (const rule of rules) {
      for (const gate of rule.gates) {
        for (const target of rule.targets) {
          if (gate !== target && !next[gate]!.has(target) && !reaches(target, gate)) link(gate, target);
        }
      }
    }
    // Topological order; among the variables that are ready, schema order (latent variables as early as possible).
    const waiting = before.map((set) => set.size);
    const ready: number[] = [];
    const rank = (node: number): number => (node < count ? node : node - total - 1);
    const push = (node: number): void => {
      let i = ready.length;
      ready.push(node);
      while (i > 0 && rank(ready[i - 1]!) < rank(node)) {
        ready[i] = ready[i - 1]!;
        i--;
      }
      ready[i] = node; // kept sorted descending by rank, so pop() yields the smallest
    };
    for (let node = total - 1; node >= 0; node--) if (waiting[node] === 0) push(node);
    const order: number[] = [];
    while (ready.length > 0) {
      const node = ready.pop()!;
      order.push(node);
      for (const follower of next[node]!) if (--waiting[follower]! === 0) push(follower);
    }
    this.order = order;
    this.before.length = 0;
    for (let node = 0; node < total; node++) this.before.push([...before[node]!]);
    this.maskable = this.plans.flatMap((plan, v) => (plan.masker ? [v] : []));
    this.nestedMissing = this.plans.map((plan) => plan.nestedMissing);
    let widest = 0;
    for (const block of this.blocks) widest = Math.max(widest, block.members.length);
    this.scratch = new Float64Array(widest);
  }

  // -------------------------------------------------------------------------------------------
  // Running
  // -------------------------------------------------------------------------------------------

  /** One attempt at the table's row. `base` identifies the record and the attempt. */
  runRoot(gen: Gen, base: State4): JsonObject | typeof FAILED {
    const complete = this.run(gen, null, 0, base, undefined, undefined);
    if (complete === FAILED || !this.hasMissing) return complete as JsonObject | typeof FAILED;
    return this.run(gen, null, 0, base, undefined, complete as JsonObject) as JsonObject | typeof FAILED;
  }

  /**
   * A nested group or list entry. With `preferred` (its complete-data value) the entry is
   * reported again: values go missing as configured, and everything else is kept wherever the
   * rules still allow it.
   */
  runNested(
    gen: Gen,
    parent: Frame,
    position: number,
    base: State4,
    structured: Structured | undefined,
    preferred: JsonObject | undefined,
  ): Drawn {
    return this.run(gen, parent, position, base, structured, preferred);
  }

  private run(
    gen: Gen,
    parent: Frame | null,
    position: number,
    base: State4,
    structured: Structured | undefined,
    preferred: JsonObject | undefined,
  ): Drawn {
    if (!this.finalized) this.finalize();
    const model = this.model;
    const state = this.pool.pop() ?? new State(model.variables.length, model.atoms.length, model.constraints.length, this.latents.length);
    try {
      const frame = state.frame;
      frame.parent = parent;
      frame.index = position;
      state.view.parent = parent;
      state.view.index = position;
      const extra = structured ? this.extraNarrowings(structured) : undefined;
      this.reset(state, extra);
      const reporting = preferred !== undefined;
      if (reporting) {
        const names = this.names;
        for (let v = 0; v < names.length; v++) {
          const name = names[v]!;
          frame.vals[v] = Object.prototype.hasOwnProperty.call(preferred, name) ? preferred[name] : undefined;
        }
        const latents = this.latentStore.get(preferred);
        for (let l = 0; l < frame.latents.length; l++) frame.latents[l] = latents ? latents[l] : undefined;
        state.reported.fill(undefined);
        state.out = state.reported;
        this.decideMasks(state, gen, base);
      } else {
        frame.vals.fill(undefined);
        frame.latents.fill(undefined);
        state.out = frame.vals;
        if (this.blocks.length > 0) this.drawUniforms(state, gen, base);
      }
      const count = model.variables.length;
      for (const node of this.order) {
        if (node >= count) {
          if (!reporting) {
            gen.rng.derive(base, SALT_LATENT, node - count);
            frame.latents[node - count] = this.latents[node - count]!.draw(frame, gen);
          }
          continue;
        }
        const settled = reporting ? this.report(node, state, gen, base) : this.draw(node, state, gen, base, 0);
        if (!settled) {
          gen.diagnostics.count(gen.diagnostics.deadEnds, this.plans[node]!.model.path);
          return FAILED;
        }
        if (gen.observing && !reporting) this.plans[node]!.source?.observe?.(state.out[node]);
      }
      const object = this.finish(state, structured);
      if (object !== FAILED && !reporting && this.latents.length > 0 && this.engine.hasMissing) {
        this.latentStore.set(object as JsonObject, frame.latents.slice());
      }
      return object;
    } finally {
      this.pool.push(state);
    }
  }

  private reset(state: State, extra: Narrowing[][] | undefined): void {
    state.truth.fill(U);
    state.pending.set(this.initialPending);
    state.undo.length = 0;
    const narrow = state.narrow;
    const fixed = this.staticNarrow;
    for (let v = 0; v < narrow.length; v++) {
      const list = narrow[v]!;
      list.length = 0;
      const own = fixed[v]!;
      for (let i = 0; i < own.length; i++) list.push(own[i]!);
      if (extra) {
        const more = extra[v]!;
        for (let i = 0; i < more.length; i++) list.push(more[i]!);
      }
    }
  }

  /** Correlated uniform numbers for the variables of each copula block. */
  private drawUniforms(state: State, gen: Gen, base: State4): void {
    const rng = gen.rng;
    const z = this.scratch;
    this.blocks.forEach((block, b) => {
      rng.derive(base, SALT_COPULA ^ this.key, b);
      const n = block.members.length;
      for (let i = 0; i < n; i++) z[i] = normQuantile(Math.min(Math.max(rng.next(), 1e-16), 1 - 1e-16));
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let j = 0; j <= i; j++) sum += block.factor[i * n + j]! * z[j]!;
        state.u[block.members[i]!] = Math.min(Math.max(normCdf(sum), 1e-12), 1 - 1e-12);
      }
    });
  }

  private decideMasks(state: State, gen: Gen, base: State4): void {
    const rng = gen.rng;
    const frame = state.frame;
    state.mask.fill(0);
    for (const v of this.maskable) {
      const plan = this.plans[v]!;
      const truth = frame.vals[v];
      // Only values that exist can go missing: a question that was skipped by design stays "not applicable".
      if (truth === undefined || plan.kindOf(truth) !== 'value') continue;
      const p = plan.masker!.probability(frame);
      if (!(p > 0)) continue;
      rng.derive(base, plan.key, SALT_MASK);
      if (rng.next() < p) state.mask[v] = 1;
    }
  }

  /** Settle one variable of a complete-data record (or redraw one while reporting, with another `salt`). */
  private draw(v: number, state: State, gen: Gen, base: State4, salt: number): boolean {
    const plan = this.plans[v]!;
    const variable = this.model.variables[v]!;
    const restricted = plan.restrict(state.narrow[v]!);
    const canBeAbsent = !variable.required && restricted.allowsAbsent;
    if (!restricted.any || variable.forbidden) return canBeAbsent && this.assign(v, undefined, state);
    const frame = state.frame;
    const rng = gen.rng;
    const source = plan.source;
    if (canBeAbsent) {
      const p = source?.present ? source.present(frame) : variable.declared ? 1 : 0;
      if (p < 1) {
        rng.derive(base, plan.key, SALT_PRESENCE + salt);
        if (!(rng.next() < p) && this.assign(v, undefined, state)) return true;
      }
    }

    const selection: Selection = source?.select ? source.select(frame, gen) : plan.defaultMarginal;
    let table: DrawTable;
    if (selection.kind === 'computed') {
      const value = selection.value === undefined ? undefined : plan.coerce(selection.value);
      if (value !== undefined) {
        if (!plan.model.check(value)) {
          // Where a rule in force leaves no substantive value anyway (the question did not apply),
          // what the formula says does not matter: the schema decides below.
          if (plan.tierTable(restricted, 'value').entries.length > 0) {
            // A formula left the range the schema allows: the record is not kept.
            const diagnostics = gen.diagnostics;
            diagnostics.count(diagnostics.outOfRange, plan.model.path);
            if (!diagnostics.outOfRangeExamples.has(plan.model.path)) diagnostics.outOfRangeExamples.set(plan.model.path, value);
            return false;
          }
        } else if (restricted.check(value) && this.assign(v, value, state)) return true;
      }
      // Not computable, or a rule in force says otherwise: the schema decides.
      table = plan.fallbackTable(restricted, false, value === undefined);
    } else {
      table = plan.tableFor(selection, restricted);
      if (table.fallback) gen.diagnostics.count(gen.diagnostics.overrides, plan.model.path);
    }
    if (table.entries.length === 0) return canBeAbsent && this.assign(v, undefined, state);

    rng.derive(base, plan.key, salt);
    let u = state.u[v]!;
    if (!(u >= 0)) u = rng.next();
    const truth = salt === 0 ? undefined : frame.vals[v];
    if (this.tryTable(v, plan, table, u, state, gen, base, salt, truth)) return true;
    // Whatever the distribution offers would leave another variable without a value:
    // the schema decides — substantive values first, then "not applicable", then "missing".
    for (const tier of TIERS) {
      const other = plan.tierTable(restricted, tier);
      if (other.entries.length === 0 || other.entries === table.entries) continue;
      rng.derive(base, plan.key, salt + 0x1000);
      if (this.tryTable(v, plan, other, rng.next(), state, gen, base, salt + 0x1000, truth)) return true;
    }
    return canBeAbsent && this.assign(v, undefined, state);
  }

  /** Draw from a table until a value is accepted or every option has been ruled out. */
  private tryTable(
    v: number,
    plan: ValuePlan,
    table: DrawTable,
    first: number,
    state: State,
    gen: Gen,
    base: State4,
    salt: number,
    truth: Json | undefined,
  ): boolean {
    const rng = gen.rng;
    let u = first;
    let excluded: number[] | undefined;
    let repeats = 0;
    for (let tries = 0; tries < MAX_TRIES; tries++) {
      const value = plan.draw(table, u, excluded ?? NO_EXCLUSIONS, gen, state.frame, base, truth);
      const entry = plan.lastEntry;
      if (entry < 0) return false;
      if (value !== FAILED && this.assign(v, value, state)) return true;
      // Rejected: a coded level is not tried again; a range, list or group gets a few more draws.
      if (table.entries[entry]!.kind === 'const' || ++repeats >= 6) {
        (excluded ??= []).push(entry);
        repeats = 0;
      }
      rng.derive(base, plan.key, salt + 1 + tries);
      u = rng.next();
    }
    return false;
  }

  /** Settle one variable while a complete record is reported again. */
  private report(v: number, state: State, gen: Gen, base: State4): boolean {
    const plan = this.plans[v]!;
    const variable = this.model.variables[v]!;
    const restricted = plan.restrict(state.narrow[v]!);
    const canBeAbsent = !variable.required && restricted.allowsAbsent;
    const canBePresent = restricted.any && !variable.forbidden;
    let truth = state.frame.vals[v];
    let masked = state.mask[v] === 1;
    const source = plan.source;
    if (source?.derived && source.select) {
      // A derived value follows what is reported: it cannot be computed from an input that went missing.
      const selection = source.select(state.view, gen);
      if (selection.kind === 'computed') {
        if (selection.value === undefined) {
          // Missing only if it could be computed before: an input has gone missing since.
          if (truth !== undefined && plan.kindOf(truth) === 'value') {
            const complete = source.select(state.frame, gen);
            if (complete.kind === 'computed' && complete.value !== undefined) masked = true;
          }
        } else {
          const value = plan.coerce(selection.value);
          if (value !== undefined && plan.model.check(value)) truth = value;
        }
      }
    }
    if (masked) {
      if (this.placeMissing(v, state, restricted, canBeAbsent, gen, base)) return true;
      gen.diagnostics.count(gen.diagnostics.unmasked, plan.model.path);
    }
    if (truth === undefined) {
      if (canBeAbsent && this.assign(v, undefined, state)) return true;
    } else if (canBePresent && restricted.check(truth)) {
      if (!this.nestedMissing[v] || truth === null || typeof truth !== 'object') {
        if (this.assign(v, truth, state)) return true;
      } else {
        const value = plan.rereport(restricted, truth, gen, state.frame, base);
        if (value !== FAILED && this.assign(v, value, state)) return true;
      }
    }
    // The complete-data value no longer fits what is reported around it (a gate went missing): draw again.
    return this.draw(v, state, gen, base, SALT_REDRAW);
  }

  /** Write a missing value: one of the variable's missing codes, else null, else leave the property out. */
  private placeMissing(v: number, state: State, restricted: Restricted, canBeAbsent: boolean, gen: Gen, base: State4): boolean {
    const plan = this.plans[v]!;
    const masker = plan.masker;
    const options: Array<{ value: Json | typeof OMIT; weight: number }> = [];
    if (masker?.as) {
      for (const option of masker.as) {
        if (!(option.weight > 0)) continue;
        if (option.value === OMIT ? canBeAbsent : restricted.check(option.value) && plan.model.check(option.value)) options.push(option);
      }
    } else {
      let hasNull = false;
      for (const cell of plan.cells) {
        if (cell.type !== 'const' || cell.cell.kind !== 'missing' || !restricted.cells[cell.cell.index]) continue;
        if (cell.cell.value === null) hasNull = true;
        else options.push({ value: cell.cell.value, weight: 1 });
      }
      if (options.length === 0 && hasNull) options.push({ value: null, weight: 1 });
      if (options.length === 0 && canBeAbsent) options.push({ value: OMIT, weight: 1 });
    }
    if (options.length === 0) return false;
    const rng = gen.rng;
    rng.derive(base, plan.key, SALT_CODE);
    while (options.length > 0) {
      let total = 0;
      for (const option of options) total += option.weight;
      let target = rng.next() * total;
      let index = 0;
      for (; index < options.length - 1; index++) {
        target -= options[index]!.weight;
        if (target < 0) break;
      }
      const option = options[index]!;
      if (this.assign(v, option.value === OMIT ? undefined : option.value, state)) return true;
      options.splice(index, 1);
    }
    return false;
  }

  /**
   * Give a variable its value (`undefined`: the property is left out) if no condition objects:
   * neither one that is now fully decided, nor one that would leave its last open variable
   * without any possible value. Returns false, changing nothing, when the value is rejected.
   */
  private assign(v: number, value: Json | undefined, state: State): boolean {
    const truth = state.truth;
    const pending = state.pending;
    const atoms = this.model.atoms;
    const mine = this.atomsByVariable[v]!;
    for (let i = 0; i < mine.length; i++) {
      const atom = atoms[mine[i]!]!;
      truth[atom.index] = atom.type === 'present' ? (value !== undefined ? T : F) : value === undefined || atom.check!(value) ? T : F;
    }
    const touched = this.constraintsByVariable[v]!;
    const variables = this.model.variables;
    let done = 0;
    let added = 0;
    let ok = true;
    for (; done < touched.length && ok; done++) {
      const c = touched[done]!;
      if (--pending[c]! !== 1) continue;
      const residual = this.residual(c, state);
      if (residual === true) continue;
      if (residual === false) {
        ok = false;
        continue;
      }
      const w = residual.variable;
      const list = state.narrow[w]!;
      list.push(residual.narrowing);
      state.undo.push(w);
      added++;
      const rest = this.plans[w]!.restrict(list);
      const target = variables[w]!;
      if (!(rest.any && !target.forbidden) && !(rest.allowsAbsent && !target.required)) ok = false;
    }
    if (ok) {
      state.out[v] = value;
      state.undo.length = 0;
      return true;
    }
    for (let i = 0; i < done; i++) pending[touched[i]!]!++;
    while (added-- > 0) state.narrow[state.undo.pop()!]!.pop();
    for (let i = 0; i < mine.length; i++) truth[mine[i]!] = U;
    return false;
  }

  /** What condition `c` demands of its one open variable, given the values of the others. */
  private residual(c: number, state: State): Residual {
    const constraint = this.model.constraints[c]!;
    const truth = state.truth;
    const atoms = constraint.atoms;
    let key: number | string;
    if (atoms.length <= 32) {
      let code = 0;
      for (let i = 0; i < atoms.length; i++) code = code * 3 + truth[atoms[i]!]!;
      key = code;
    } else {
      let text = '';
      for (let i = 0; i < atoms.length; i++) text += truth[atoms[i]!];
      key = text;
    }
    const memo = this.residuals[c]!;
    let residual = memo.get(key);
    if (residual === undefined) {
      const reduced = reduceCond(constraint.cond, (atom) => truth[atom] as Truth);
      if (reduced.op === 'const') {
        residual = reduced.value;
      } else {
        const open = atomsOf(reduced);
        residual = { variable: this.model.atoms[open[0]!]!.variable, narrowing: this.narrowing(reduced) };
      }
      if (memo.size > 20_000) memo.clear();
      memo.set(key, residual);
    }
    return residual;
  }

  /** A formula over the atoms of one variable, as a restriction on that variable. One object per distinct formula. */
  private narrowing(cond: Cond): Narrowing {
    const key = condKey(cond);
    let narrowing = this.narrowings.get(key);
    if (!narrowing) {
      const atoms = this.model.atoms;
      const domains = this.engine.model.domains;
      let domain: Domain | undefined;
      narrowing = {
        id: this.engine.nextId(),
        allowsAbsent: evaluateFor(cond, atoms, false, undefined),
        check: (value) => evaluateFor(cond, atoms, true, value),
        domain: () => (domain ??= domainFor(cond, atoms, domains)),
      };
      const literals = literalsOf(cond, atoms);
      if (literals) narrowing.literals = literals;
      this.narrowings.set(key, narrowing);
    }
    return narrowing;
  }

  /**
   * Restrictions placed on a whole group or entry from outside (a rule of the enclosing
   * record, a `contains` requirement of the list), handed down to the variables they name.
   * Whatever cannot be handed down is covered by the final test of the finished object.
   */
  private extraNarrowings(structured: Structured): Narrowing[][] {
    let extra = this.extras.get(structured.key);
    if (!extra) {
      extra = this.model.variables.map(() => []);
      for (const schema of structured.positive) {
        for (const part of this.engine.model.conjuncts(schema)) {
          const node = part.node as Record<string, unknown>;
          if (isObject(node.properties)) {
            for (const [name, sub] of Object.entries(node.properties)) {
              const v = this.model.byName.get(name);
              if (v === undefined || (typeof sub !== 'boolean' && !isObject(sub))) continue;
              extra[v]!.push(this.engine.schemaNarrowing({ node: sub, base: part.base }, true));
            }
          }
          if (Array.isArray(node.required)) {
            for (const name of node.required) {
              const v = typeof name === 'string' ? this.model.byName.get(name) : undefined;
              if (v !== undefined) extra[v]!.push(this.engine.presenceNarrowing());
            }
          }
        }
      }
      this.extras.set(structured.key, extra);
    }
    return extra;
  }

  /** Assemble the object and apply the conditions that need the whole of it. */
  private finish(state: State, structured: Structured | undefined): Drawn {
    const out = state.out;
    const names = this.names;
    const object: JsonObject = {};
    for (let v = 0; v < names.length; v++) {
      const value = out[v];
      if (value !== undefined) object[names[v]!] = value;
    }
    if (this.finalConstraints.length > 0) {
      const truth = state.truth;
      const opaques = this.model.opaques;
      for (const c of this.finalConstraints) {
        const reduced = reduceCond(
          this.model.constraints[c]!.cond,
          (atom) => truth[atom] as Truth,
          (id) => (opaques[id]!(object) ? T : F),
        );
        if (reduced.op !== 'const' || !reduced.value) return FAILED;
      }
    }
    if (structured && !structured.check(object)) return FAILED;
    return object;
  }

  /** For reports: a description of a value that is not valid, in the terms of this record. */
  describe(v: number, value: Json | undefined): string {
    return `${this.plans[v]!.model.path} = ${show(value)}`;
  }
}
