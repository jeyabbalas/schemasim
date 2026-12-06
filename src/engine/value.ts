/**
 * Value plans: everything needed to draw one value (a variable, a list element, a lookup value)
 * from its cells, under whatever restrictions are in force.
 *
 * Drawing is two-stage. First an option is chosen: a coded level, or one of the range/text/list
 * alternatives, with the weights of the active marginal distribution restricted to what is
 * still allowed and renormalised. Then, inside a range, the value itself is drawn by inverse
 * CDF from the (truncated) distribution. If the user's distribution puts no probability on
 * anything that is allowed, the schema decides: substantive values first, then "not
 * applicable" codes, then "missing" codes.
 */
import { SchemaSimError } from '../errors.js';
import { hashString32, type State4 } from '../rng.js';
import { isObject, valueKey, type Json, type JsonObject } from '../json.js';
import { TRI_NONE, type StrSet } from '../schema/domain.js';
import type { ValueKind } from '../schema/kinds.js';
import type { ArrayModel, Cell, LookupModel, ValueModel } from '../schema/model.js';
import { NumSet } from '../schema/numset.js';
import type { Located } from '../schema/resolve.js';
import { discreteUniform, type Distribution } from '../stats/distributions.js';
import type { Engine } from './engine.js';
import {
  NumberSampler,
  decimalsForScale,
  uniformSampler,
  type AnyNumberSampler,
  type NumberFormat,
  type RangeHint,
} from './numeric.js';
import type { RecordPlan } from './record.js';
import { defaultDateWindow, planText, type NumberBacking, type TextSampler } from './strings.js';
import {
  FAILED,
  type Choice,
  type Drawn,
  type Frame,
  type Gen,
  type Marginal,
  type Masker,
  type Narrowing,
  type Selection,
  type Source,
} from './types.js';

// ---------------------------------------------------------------------------------------------
// Cell plans
// ---------------------------------------------------------------------------------------------

export type CellPlan =
  | { type: 'const'; cell: Cell & { type: 'const' } }
  | {
      /** A numeric range, or a string alternative that is backed by numbers (dates, numeric text). */
      type: 'number';
      cell: Cell;
      /** Numbers that may be drawn. */
      set: NumSet;
      format: NumberFormat;
      hint: RangeHint;
      /** Present when the output is the number written as a string. */
      backing?: NumberBacking;
      /** Distribution used when none is given and the set is too large to list (dates: the default window). */
      fallback?: Distribution;
    }
  | { type: 'string'; cell: Cell & { type: 'string' }; text: TextSampler }
  | { type: 'array'; cell: Cell & { type: 'array' }; plan: ArrayPlan }
  | { type: 'object'; cell: Cell & { type: 'object' }; plan: RecordPlan | LookupPlan };

/** Plausible ranges suggested by units and titles, used only where the schema leaves a bound open. */
const RANGE_HINTS: ReadonlyArray<readonly [RegExp, readonly [number, number]]> = [
  [/days since (jan(uary)?\.? ?1,? ?)?1960|sas date/i, [10957, 23741]],
  [/\bage at (enrol|enroll|baseline|interview|entry|consent|recruit)/i, [18, 90]],
  [/\b(age|years old)\b/i, [0, 100]],
  [/\b(calendar )?year\b/i, [1950, 2024]],
  [/kg\/m\^?2|kg\/m²|\bbmi\b|body mass index/i, [15, 45]],
  [/\b(kg|kilograms?)\b/i, [40, 140]],
  [/\b(cm|centimet(?:er|re)s?)\b/i, [140, 200]],
  [/\b(lbs?|pounds?)\b/i, [90, 300]],
  [/\b(inches|inch)\b/i, [55, 78]],
  [/\bmmhg\b/i, [60, 180]],
  [/\b(percent|percentage|%)/i, [0, 100]],
  [/\bminutes?\b/i, [0, 240]],
  [/\bhours?\b/i, [0, 24]],
];

function rangeHint(model: ValueModel): RangeHint {
  const text = `${model.unit ?? ''} | ${model.title ?? ''}`;
  for (const [pattern, range] of RANGE_HINTS) if (pattern.test(text)) return { range };
  return {};
}

/** The restriction in force for one value, resolved against its cells. */
export interface Restricted {
  signature: string;
  narrowings: readonly Narrowing[];
  allowsAbsent: boolean;
  /** Do all restrictions accept this (present) value? */
  check: (value: Json) => boolean;
  /** Per cell: what remains of it, or null when nothing does. */
  cells: Array<RestrictedCell | null>;
  /** At least one cell remains. */
  any: boolean;
}

interface RestrictedCell {
  /** Numeric cells: the numbers that remain. */
  num?: NumSet;
  /** String cells: the strings that remain. */
  str?: StrSet;
  /** Draws must be confirmed with `check` (the algebra could not express the restriction exactly). */
  confirm: boolean;
  /** Lists and groups: what the restrictions demand, for the nested plan to build towards. */
  structured?: Structured;
}

/** Restrictions on a list or group. */
export interface Structured {
  key: string;
  /** Schemas the value must satisfy, as far as the restrictions could be decomposed into schemas. */
  positive: Located[];
  /** Schemas the value must violate. */
  negative: Located[];
  /** The exact test; the finished value is always confirmed with it. */
  check: (value: Json) => boolean;
}

type DrawEntry =
  | { kind: 'const'; cell: number; weight: number; value: Json }
  | {
      kind: 'number';
      cell: number;
      weight: number;
      sampler: AnyNumberSampler;
      encode?: (n: number) => string;
      confirm?: (value: Json) => boolean;
    }
  | { kind: 'string'; cell: number; weight: number; text: TextSampler; pool?: string[]; confirm?: (value: Json) => boolean }
  | { kind: 'array'; cell: number; weight: number; plan: ArrayPlan; structured: Structured | undefined }
  | { kind: 'object'; cell: number; weight: number; plan: RecordPlan | LookupPlan; structured: Structured | undefined };

export interface DrawTable {
  entries: DrawEntry[];
  /** Cumulative weights. */
  upper: Float64Array;
  total: number;
  /** The table had to be built from the schema's defaults because the marginal offered nothing allowed. */
  fallback: boolean;
}

const NO_NARROWINGS: readonly Narrowing[] = [];
const NO_EXCLUSIONS: readonly number[] = [];
/** For values that could not be computed because an input does not apply: "not applicable" first. */
const TIERS_NOT_APPLICABLE: readonly ValueKind[] = ['structural', 'missing', 'value'];
/** Caches are cleared when they grow past this many entries (pathological rule sets). */
const CACHE_LIMIT = 4096;
const EMPTY_TABLE: DrawTable = { entries: [], upper: new Float64Array(0), total: 0, fallback: false };

export function signatureOf(narrowings: readonly Narrowing[]): string {
  if (narrowings.length === 0) return '';
  if (narrowings.length === 1) return String(narrowings[0]!.id);
  return narrowings
    .map((n) => n.id)
    .sort((a, b) => a - b)
    .join(',');
}

// ---------------------------------------------------------------------------------------------
// Value plan
// ---------------------------------------------------------------------------------------------

export class ValuePlan {
  /** Selects this value's random stream; depends only on the path, so edits elsewhere do not disturb it. */
  readonly key: number;
  readonly cells: CellPlan[] = [];
  readonly unrestricted: Restricted;
  /** The marginal implied by the schema alone. */
  readonly defaultMarginal: Marginal;
  /** Problems met while planning (unsupported patterns…), for the check report. */
  readonly notes: string[] = [];
  /** How the value is produced when the specification says more than the schema. */
  source: Source | undefined;
  /** When and how the value goes missing (record variables only). */
  masker: Masker | undefined;
  /** Position of the option used by the last {@link draw}, or -1. */
  lastEntry = -1;
  private readonly constCells = new Map<string, number>();
  private readonly restrictions = new Map<string, Restricted>();
  private readonly tables = new Map<string, DrawTable>();
  private readonly baseMass = new Map<string, number>();

  constructor(
    readonly engine: Engine,
    readonly model: ValueModel,
  ) {
    this.key = hashString32(model.path);
    const hint = rangeHint(model);
    const hintText = `${model.title ?? ''} ${model.description ?? ''} ${model.unit ?? ''}`;
    for (const cell of model.cells) this.cells.push(this.planCell(cell, hint, hintText));
    this.unrestricted = {
      signature: '',
      narrowings: NO_NARROWINGS,
      allowsAbsent: true,
      check: () => true,
      cells: this.cells.map((plan) => this.wholeCell(plan)),
      any: this.cells.length > 0,
    };
    this.restrictions.set('', this.unrestricted);
    this.defaultMarginal = {
      id: engine.nextId(),
      isDefault: true,
      choices: model.cells.map((cell) => ({ cell: cell.index, weight: cell.kind === 'value' ? 1 : 0 })),
    };
  }

  private planCell(cell: Cell, hint: RangeHint, hintText: string): CellPlan {
    switch (cell.type) {
      case 'const':
        this.constCells.set(cell.key, cell.index);
        return { type: 'const', cell };
      case 'number': {
        const [lo, hi] = cell.set.hull;
        const scale = Number.isFinite(lo) && Number.isFinite(hi) ? hi - lo : hint.range ? hint.range[1] - hint.range[0] : 100;
        const format: NumberFormat = { decimals: this.engine.options.decimals ?? decimalsForScale(scale) };
        if (cell.multipleOf !== undefined) format.step = cell.multipleOf;
        return { type: 'number', cell, set: cell.set, format, hint };
      }
      case 'string': {
        let text: TextSampler;
        try {
          const hints: { text: string; format?: string } = { text: hintText };
          if (this.model.format !== undefined) hints.format = this.model.format;
          text = planText(cell.set, hints);
        } catch (error) {
          // The pattern cannot be turned into a generator: remember why, and fail only if this alternative is actually drawn.
          const reason = error instanceof Error ? error.message : String(error);
          this.notes.push(`${this.model.path}: ${reason}`);
          text = {
            kind: 'text',
            describe: `not generatable (${reason})`,
            size: 0,
            draw: () => {
              throw new SchemaSimError(
                'generation',
                `${this.model.path}: ${reason} List the allowed strings under "values" in the spec for this variable.`,
              );
            },
          };
        }
        if (text.backing) {
          const backing = text.backing;
          const plan: CellPlan = { type: 'number', cell, set: backing.set, format: { decimals: 0 }, hint, backing };
          if (backing.kind === 'date') {
            const [from, to] = defaultDateWindow(hintText, backing.set);
            plan.fallback = discreteUniform(from, to);
          }
          return plan;
        }
        return { type: 'string', cell, text };
      }
      case 'array':
        return { type: 'array', cell, plan: new ArrayPlan(this.engine, cell.model) };
      default:
        return {
          type: 'object',
          cell,
          plan: cell.model.type === 'record' ? this.engine.recordPlan(cell.model) : new LookupPlan(this.engine, cell.model),
        };
    }
  }

  private wholeCell(plan: CellPlan): RestrictedCell {
    const approx = this.model.domain.approx;
    switch (plan.type) {
      case 'number':
        return { num: plan.set, confirm: approx };
      case 'string':
        return { str: plan.cell.set, confirm: false };
      default:
        return { confirm: false };
    }
  }

  /** Index of the cell a value belongs to, or -1. */
  cellOf(value: Json): number {
    if (value === null || typeof value !== 'object') {
      const index = this.constCells.get(valueKey(value));
      if (index !== undefined) return index;
    }
    for (const plan of this.cells) {
      switch (plan.type) {
        case 'const':
          if (typeof value === 'object' && value !== null && plan.cell.key === valueKey(value)) return plan.cell.index;
          break;
        case 'number':
          if (plan.backing) {
            if (typeof value === 'string' && plan.cell.type === 'string' && plan.cell.set.has(value)) return plan.cell.index;
          } else if (typeof value === 'number' && plan.set.has(value)) return plan.cell.index;
          break;
        case 'string':
          if (typeof value === 'string' && plan.cell.set.has(value)) return plan.cell.index;
          break;
        case 'array':
          if (Array.isArray(value)) return plan.cell.index;
          break;
        default:
          if (isObject(value)) return plan.cell.index;
      }
    }
    return -1;
  }

  /** Is the value substantive, a "not applicable" code or a "missing" code? `absent` when the property is left out. */
  kindOf(value: Json | undefined): ValueKind | 'absent' {
    if (value === undefined) return 'absent';
    const index = this.cellOf(value);
    return index < 0 ? 'value' : this.model.cells[index]!.kind;
  }

  /**
   * The value as a number for conditions, models and formulas: measures as they are, dates as
   * day numbers, numeric text as its number, booleans as 0/1. Sentinel codes and absent values
   * are NaN — a "don't know" coded 888 is not 888 of anything.
   */
  numeric(value: Json | undefined): number {
    if (value === undefined || value === null) return Number.NaN;
    const index = this.cellOf(value);
    if (index >= 0 && this.model.cells[index]!.kind !== 'value') return Number.NaN;
    if (typeof value === 'number') return value;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'string') {
      const plan = index >= 0 ? this.cells[index]! : undefined;
      if (plan?.type === 'number' && plan.backing) return plan.backing.decode(value);
      return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
    }
    if (Array.isArray(value)) return value.length;
    return Number.NaN;
  }

  // -------------------------------------------------------------------------------------------
  // Restrictions
  // -------------------------------------------------------------------------------------------

  restrict(narrowings: readonly Narrowing[]): Restricted {
    if (narrowings.length === 0) return this.unrestricted;
    const signature = signatureOf(narrowings);
    let restricted = this.restrictions.get(signature);
    if (!restricted) {
      restricted = this.buildRestriction(signature, [...narrowings]);
      if (this.restrictions.size > CACHE_LIMIT) {
        this.restrictions.clear();
        this.restrictions.set('', this.unrestricted);
        this.tables.clear();
      }
      this.restrictions.set(signature, restricted);
    }
    return restricted;
  }

  private buildRestriction(signature: string, narrowings: Narrowing[]): Restricted {
    const check =
      narrowings.length === 1
        ? narrowings[0]!.check
        : (value: Json): boolean => {
            for (const n of narrowings) if (!n.check(value)) return false;
            return true;
          };
    const domains = narrowings.map((n) => n.domain());
    const approx = this.model.domain.approx || domains.some((d) => d.approx);
    let structured: Structured | undefined;
    const structure = (): Structured => {
      if (!structured) {
        const positive: Located[] = [];
        const negative: Located[] = [];
        for (const n of narrowings) {
          if (!n.literals) continue;
          positive.push(...n.literals.positive);
          negative.push(...n.literals.negative);
        }
        structured = { key: signature, positive, negative, check };
      }
      return structured;
    };
    const cells = this.cells.map((plan): RestrictedCell | null => {
      switch (plan.type) {
        case 'const':
          return check(plan.cell.value) ? { confirm: false } : null;
        case 'number': {
          if (plan.backing) {
            // Dates and numeric text: the restriction speaks about strings. A short list of strings is translated; otherwise draws are confirmed.
            let str = (plan.cell as Cell & { type: 'string' }).set;
            for (const d of domains) str = str.intersect(d.str);
            if (str.isEmpty) return null;
            if (!str.isFinite) return { num: plan.set, confirm: true };
            const numbers = [...str.finite].map((text) => plan.backing!.decode(text)).filter((n) => !Number.isNaN(n) && plan.set.has(n));
            return numbers.length > 0 ? { num: NumSet.of(...numbers), confirm: true } : null;
          }
          let set = plan.set;
          for (const d of domains) set = set.intersect(d.num);
          return set.isEmpty ? null : { num: set, confirm: approx };
        }
        case 'string': {
          let set = plan.cell.set;
          for (const d of domains) set = set.intersect(d.str);
          return set.isEmpty ? null : { str: set, confirm: true };
        }
        case 'array':
          return domains.some((d) => d.arr === TRI_NONE) ? null : { confirm: false, structured: structure() };
        default:
          return domains.some((d) => d.obj === TRI_NONE) ? null : { confirm: false, structured: structure() };
      }
    });
    return {
      signature,
      narrowings,
      allowsAbsent: narrowings.every((n) => n.allowsAbsent),
      check,
      cells,
      any: cells.some((c) => c !== null),
    };
  }

  // -------------------------------------------------------------------------------------------
  // Draw tables
  // -------------------------------------------------------------------------------------------

  /** The options of `marginal` that survive `restricted`, with renormalised weights. Cached. */
  table(marginal: Marginal, restricted: Restricted): DrawTable {
    const key = `${marginal.id}|${restricted.signature}`;
    let table = this.tables.get(key);
    if (!table) {
      table = this.buildTable(marginal, restricted, marginal.dist);
      if (this.tables.size > CACHE_LIMIT) this.tables.clear();
      this.tables.set(key, table);
    }
    return table;
  }

  /** The table for whatever a source selected (not for computed values). */
  tableFor(selection: Marginal | Extract<Selection, { kind: 'dynamic' }>, restricted: Restricted): DrawTable {
    if (selection.kind === 'dynamic') {
      return this.buildTable(selection.marginal, restricted, selection.dist ?? selection.marginal.dist, selection.weights);
    }
    return this.table(selection, restricted);
  }

  private buildTable(marginal: Marginal, restricted: Restricted, dist: Distribution | undefined, weights?: Float64Array): DrawTable {
    const entries: DrawEntry[] = [];
    marginal.choices.forEach((choice, i) => {
      const weight = weights ? weights[i]! : choice.weight;
      if (!(weight > 0)) return;
      const entry = this.entry(choice, weight, restricted, dist, marginal);
      if (entry) entries.push(entry);
    });
    if (entries.length > 0) return finishTable(entries, false);
    return this.fallbackTable(restricted, !marginal.isDefault);
  }

  /** Every allowed alternative of one kind (substantive, "not applicable", "missing"), equally weighted. Cached. */
  tierTable(restricted: Restricted, tier: ValueKind): DrawTable {
    const key = `tier:${tier}|${restricted.signature}`;
    let table = this.tables.get(key);
    if (!table) {
      const entries: DrawEntry[] = [];
      for (const cell of this.model.cells) {
        if (cell.kind !== tier) continue;
        const entry = this.entry({ cell: cell.index, weight: 1 }, 1, restricted, undefined, this.defaultMarginal);
        if (entry) entries.push(entry);
      }
      table = finishTable(entries, false);
      this.tables.set(key, table);
    }
    return table;
  }

  /**
   * Schema defaults among what is allowed: substantive values, else "not applicable" codes,
   * else "missing" codes — or "not applicable" first when `notApplicable` is set.
   * `counted` marks the table as a departure from what the user asked for.
   */
  fallbackTable(restricted: Restricted, counted: boolean, notApplicable = false): DrawTable {
    for (const tier of notApplicable ? TIERS_NOT_APPLICABLE : TIERS) {
      const table = this.tierTable(restricted, tier);
      if (table.entries.length > 0) return counted ? { ...table, fallback: true } : table;
    }
    return EMPTY_TABLE;
  }

  private entry(choice: Choice, weight: number, restricted: Restricted, dist: Distribution | undefined, marginal: Marginal): DrawEntry | undefined {
    const plan = this.cells[choice.cell]!;
    if (choice.value !== undefined) {
      if (!restricted.check(choice.value)) return undefined;
      return { kind: 'const', cell: choice.cell, weight, value: choice.value };
    }
    const rest = restricted.cells[choice.cell];
    if (!rest) return undefined;
    switch (plan.type) {
      case 'const':
        return { kind: 'const', cell: choice.cell, weight, value: plan.cell.value };
      case 'number': {
        const set = choice.set ? choice.set.intersect(rest.num!) : rest.num!;
        if (set.isEmpty) return undefined;
        let sampler: AnyNumberSampler;
        const active = dist ?? (set.size > 4096 ? plan.fallback : undefined);
        if (active) {
          sampler = new NumberSampler(set, active, plan.format);
          if (!(sampler.mass > 0)) return undefined;
          if (dist && restricted.signature !== '') {
            // Conditioning on the restriction: the option keeps only the share of its probability that is still allowed.
            const whole = this.wholeMass(choice, dist, plan, marginal);
            if (whole > 0) weight *= Math.min(1, sampler.mass / whole);
          }
        } else {
          sampler = uniformSampler(set, plan.format, plan.hint);
          if (!(sampler.mass > 0)) return undefined;
        }
        const entry: DrawEntry = { kind: 'number', cell: choice.cell, weight, sampler };
        if (plan.backing) entry.encode = plan.backing.encode;
        if (rest.confirm) {
          const base = this.model.check;
          const narrow = restricted.check;
          entry.confirm = restricted.signature === '' ? base : (value) => narrow(value) && base(value);
        }
        return entry;
      }
      case 'string': {
        const set = rest.str!;
        const entry: DrawEntry = { kind: 'string', cell: choice.cell, weight, text: plan.text };
        if (restricted.signature !== '') {
          if (set.isFinite) entry.pool = [...set.finite];
          else entry.confirm = restricted.check;
        }
        return entry;
      }
      case 'array':
        return { kind: 'array', cell: choice.cell, weight, plan: plan.plan, structured: rest.structured };
      default:
        return { kind: 'object', cell: choice.cell, weight, plan: plan.plan, structured: rest.structured };
    }
  }

  /** Probability a distribution gives to an option before any restriction. */
  private wholeMass(choice: Choice, dist: Distribution, plan: CellPlan & { type: 'number' }, marginal: Marginal): number {
    if (marginal.dist !== dist) return new NumberSampler(choice.set ?? plan.set, dist, plan.format).mass;
    const key = `${marginal.id}|${choice.cell}|${choice.set ? choice.set.key() : ''}`;
    let mass = this.baseMass.get(key);
    if (mass === undefined) {
      mass = new NumberSampler(choice.set ?? plan.set, dist, plan.format).mass;
      this.baseMass.set(key, mass);
    }
    return mass;
  }

  // -------------------------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------------------------

  /**
   * Draw from a table. `u` selects the option and, inside a numeric range, the quantile.
   * `excluded` lists entries (by position) that were already tried and rejected.
   * Returns the value or FAILED, and leaves the option's position in {@link lastEntry}
   * (-1 when no option is left).
   */
  draw(table: DrawTable, u: number, excluded: readonly number[], gen: Gen, frame: Frame, base: State4, truth: Json | undefined): Drawn {
    const entries = table.entries;
    let index = -1;
    let within = 0;
    if (excluded.length === 0) {
      if (entries.length === 1) {
        index = 0;
        within = u;
      } else if (entries.length > 1) {
        const target = u * table.total;
        let lo = 0;
        let hi = entries.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (table.upper[mid]! > target) hi = mid;
          else lo = mid + 1;
        }
        index = lo;
        const weight = entries[lo]!.weight;
        within = Math.min(Math.max((target - (table.upper[lo]! - weight)) / weight, 0), 1 - 1e-16);
      }
    } else {
      let total = 0;
      for (let i = 0; i < entries.length; i++) if (!excluded.includes(i)) total += entries[i]!.weight;
      if (total > 0) {
        let target = u * total;
        for (let i = 0; i < entries.length; i++) {
          if (excluded.includes(i)) continue;
          const weight = entries[i]!.weight;
          index = i;
          within = Math.min(Math.max(target / weight, 0), 1 - 1e-16);
          if (target < weight) break;
          target -= weight;
        }
      }
    }
    this.lastEntry = index;
    if (index < 0) return FAILED;
    return this.drawEntry(entries[index]!, within, gen, frame, base, truth);
  }

  /**
   * Report a list or group again, entry by entry, starting from its complete-data value
   * (missing values are applied inside it). FAILED when the value has no list/group alternative.
   */
  rereport(restricted: Restricted, truth: Json, gen: Gen, frame: Frame, base: State4): Drawn {
    const index = this.cellOf(truth);
    const plan = index >= 0 ? this.cells[index]! : undefined;
    const rest = index >= 0 ? restricted.cells[index] : undefined;
    if (!plan || !rest) return FAILED;
    if (plan.type === 'array' && Array.isArray(truth)) return plan.plan.generate(gen, frame, base, rest.structured, truth);
    if (plan.type === 'object' && isObject(truth)) {
      if (plan.plan instanceof LookupPlan) return plan.plan.generate(gen, frame, base, rest.structured, truth);
      return plan.plan.runNested(gen, frame, 0, base, rest.structured, truth);
    }
    return FAILED;
  }

  /** Does a list or group alternative of this value contain variables that can go missing? */
  get nestedMissing(): boolean {
    for (const cell of this.cells) {
      if (cell.type === 'array' && cell.plan.hasMissing) return true;
      if (cell.type === 'object' && cell.plan.hasMissing) return true;
    }
    return false;
  }

  /**
   * Fit a computed value to the variable: a number becomes the coded level it equals, or is
   * rounded to the precision of the range it falls in, or written as text (dates, numeric
   * text) where the variable is a string. Undefined when it is not a finite value.
   */
  coerce(value: Json): Json | undefined {
    if (typeof value === 'boolean' && !this.constCells.has(valueKey(value))) value = value ? 1 : 0;
    if (typeof value !== 'number') return value;
    if (!Number.isFinite(value)) return undefined;
    if (this.constCells.has(valueKey(value))) return value;
    let fallback: Json = value;
    for (const cell of this.cells) {
      if (cell.type !== 'number') continue;
      if (cell.backing) {
        const n = Math.round(value);
        if (cell.set.has(n)) return cell.backing.encode(n);
        continue;
      }
      const scale = 10 ** cell.format.decimals;
      const rounded = cell.set.integersOnly ? Math.round(value) : Math.round(value * scale) / scale;
      if (cell.set.has(rounded)) return rounded;
      if (this.constCells.has(valueKey(rounded))) return rounded;
      fallback = rounded;
    }
    return fallback;
  }

  private drawEntry(entry: DrawEntry, within: number, gen: Gen, frame: Frame, base: State4, truth: Json | undefined): Drawn {
    switch (entry.kind) {
      case 'const':
        return entry.value;
      case 'number': {
        let x = entry.sampler.quantile(within);
        let out: Json = entry.encode ? entry.encode(x) : x;
        if (entry.confirm && !entry.confirm(out)) {
          for (let tries = 0; ; tries++) {
            if (tries === 32) return FAILED;
            x = entry.sampler.quantile(gen.rng.next());
            out = entry.encode ? entry.encode(x) : x;
            if (entry.confirm(out)) break;
          }
        }
        return out;
      }
      case 'string': {
        if (entry.pool) return entry.pool[Math.min(Math.floor(within * entry.pool.length), entry.pool.length - 1)]!;
        for (let tries = 0; tries < 64; tries++) {
          const text = entry.text.draw(gen.rng);
          if (!entry.confirm || entry.confirm(text)) return text;
        }
        return FAILED;
      }
      case 'array':
        return entry.plan.generate(gen, frame, base, entry.structured, Array.isArray(truth) ? truth : undefined);
      default: {
        const preferred = isObject(truth) ? truth : undefined;
        if (entry.plan instanceof LookupPlan) return entry.plan.generate(gen, frame, base, entry.structured, preferred);
        return entry.plan.runNested(gen, frame, 0, base, entry.structured, preferred);
      }
    }
  }
}

/** The kinds of alternatives in the order the schema's defaults prefer them. */
export const TIERS: readonly ValueKind[] = ['value', 'structural', 'missing'];

function finishTable(entries: DrawEntry[], fallback: boolean): DrawTable {
  const upper = new Float64Array(entries.length);
  let total = 0;
  entries.forEach((entry, i) => {
    total += entry.weight;
    upper[i] = total;
  });
  return { entries, upper, total, fallback };
}

// ---------------------------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------------------------

interface ListRestriction {
  min: number;
  max: number;
  /** Restrictions every element must meet. */
  element: Narrowing[];
  /** `contains` requirements: at least `min` and at most `max` elements satisfy `schema`. */
  contains: Array<{ require: Narrowing; forbid: Narrowing; check: (value: Json) => boolean; min: number; max: number }>;
  /** A literal list the value must equal (`const`). */
  literal?: Json[];
  unique: boolean;
}

/** How list lengths are chosen by default: every allowed length equally likely, over at most this many. */
const DEFAULT_LENGTH_SPREAD = 5;
const FULL_RANGE_LIMIT = 12;

export class ArrayPlan {
  readonly key: number;
  readonly element: ValuePlan | undefined;
  readonly prefix: ValuePlan[];
  /** Position (within the entry record) of the variable that numbers the entries, if any. */
  private readonly restrictions = new Map<string, ListRestriction>();
  private readonly base: State4 = [0, 0, 0, 0];
  /** Set by the spec: how many entries to produce, given the frame and the allowed range; NaN to use the default. */
  count: ((frame: Frame, gen: Gen, min: number, max: number) => number) | undefined;
  /** Set by the spec, for choose-many lists: probability of including each option, by value key. */
  include: Map<string, number> | undefined;
  /**
   * Values that rise along the list (visit dates, ages at successive events): the elements
   * themselves, or one field of the entries. Sentinel codes keep their place.
   */
  ascending: { field?: string; plan: ValuePlan } | undefined;
  /** The specification decided about `ascending`; the schema's default no longer applies. */
  ascendingDecided = false;

  constructor(
    readonly engine: Engine,
    readonly model: ArrayModel,
  ) {
    this.key = hashString32(`${model.path}[#]`);
    this.element = model.element ? engine.valuePlan(model.element) : undefined;
    this.prefix = model.prefix.map((m) => engine.valuePlan(m));
  }

  /** Can anything inside the list go missing? */
  get hasMissing(): boolean {
    for (const plan of [...this.prefix, ...(this.element ? [this.element] : [])]) if (plan.nestedMissing) return true;
    return false;
  }

  /** The record plan of the entries, when the elements are groups. */
  get entryRecord(): RecordPlan | undefined {
    for (const cell of this.element?.cells ?? []) {
      if (cell.type === 'object' && !(cell.plan instanceof LookupPlan)) return cell.plan;
    }
    return undefined;
  }

  /** How many distinct elements exist, when that is a small finite number (choose-many lists). */
  private distinctElements(): number {
    const element = this.element;
    if (!element) return Infinity;
    let total = 0;
    for (const cell of element.cells) {
      if (cell.type === 'const') total += 1;
      else if (cell.type === 'number') total += cell.set.size;
      else return Infinity;
    }
    return total;
  }

  restriction(structured: Structured | undefined): ListRestriction {
    const key = structured?.key ?? '';
    let restriction = this.restrictions.get(key);
    if (restriction) return restriction;
    const model = this.model;
    restriction = { min: model.minItems, max: model.maxItems, element: [], contains: [], unique: model.uniqueItems };
    const addContains = (schema: Located, min: number, max: number): void => {
      const require = this.engine.schemaNarrowing(schema, true);
      restriction!.contains.push({ require, forbid: this.engine.schemaNarrowing(schema, false), check: require.check, min, max });
    };
    for (const c of model.contains) addContains(c.schema, c.min, c.max);
    if (structured) {
      for (const schema of structured.positive) {
        for (const part of this.engine.conjuncts(schema)) {
          const node = part.node as Record<string, unknown>;
          if (typeof node.minItems === 'number') restriction.min = Math.max(restriction.min, node.minItems);
          if (typeof node.maxItems === 'number') restriction.max = Math.min(restriction.max, node.maxItems);
          if (node.uniqueItems === true) restriction.unique = true;
          if (Array.isArray(node.const)) restriction.literal = node.const as Json[];
          if (typeof node.items === 'boolean' || isObject(node.items)) {
            restriction.element.push(this.engine.schemaNarrowing({ node: node.items, base: part.base }, true));
          }
          if (typeof node.contains === 'boolean' || isObject(node.contains)) {
            addContains(
              { node: node.contains, base: part.base },
              typeof node.minContains === 'number' ? node.minContains : 1,
              typeof node.maxContains === 'number' ? node.maxContains : Infinity,
            );
          }
        }
      }
      for (const schema of structured.negative) {
        // The common negations: "not empty", "not longer than", "contains none of".
        const node = schema.node as Record<string, unknown>;
        if (!isObject(node)) continue;
        const keys = Object.keys(node).filter((k) => k !== 'type' && k !== '$comment' && k !== 'title');
        if (keys.length !== 1) continue;
        if (typeof node.maxItems === 'number') restriction.min = Math.max(restriction.min, node.maxItems + 1);
        else if (typeof node.minItems === 'number') restriction.max = Math.min(restriction.max, node.minItems - 1);
        else if (isObject(node.contains) || typeof node.contains === 'boolean') {
          restriction.element.push(this.engine.schemaNarrowing({ node: node.contains as Json as never, base: schema.base }, false));
        }
      }
    }
    for (const c of restriction.contains) restriction.min = Math.max(restriction.min, c.min);
    if (restriction.unique) restriction.max = Math.min(restriction.max, this.distinctElements());
    const entry = this.entryRecord;
    if (entry) restriction.max = Math.min(restriction.max, entry.sequenceCapacity());
    if (!this.element && this.prefix.length === 0 && restriction.min === 0) restriction.max = 0;
    this.restrictions.set(key, restriction);
    return restriction;
  }

  /** Build a list. `truth` is the complete-data list when values are being re-reported with missingness. */
  generate(gen: Gen, frame: Frame, base: State4, structured: Structured | undefined, truth: Json[] | undefined): Drawn {
    const restriction = this.restriction(structured);
    if (restriction.literal) return restriction.literal;
    if (restriction.min > restriction.max) return FAILED;
    const rng = gen.rng;

    let count: number;
    if (truth && truth.length >= restriction.min && truth.length <= restriction.max) {
      count = truth.length;
    } else {
      const top = Number.isFinite(restriction.max) && restriction.max - restriction.min <= FULL_RANGE_LIMIT
        ? restriction.max
        : Math.min(restriction.max, restriction.min + DEFAULT_LENGTH_SPREAD);
      rng.derive(base, this.key, 0);
      let wanted = this.count ? this.count(frame, gen, restriction.min, restriction.max) : Number.NaN;
      if (Number.isNaN(wanted)) wanted = restriction.min + rng.int(top - restriction.min + 1);
      count = Math.min(Math.max(Math.round(wanted), restriction.min), restriction.max);
      if (!Number.isFinite(count)) count = restriction.min;
    }

    const out: Json[] = [];
    const seen = restriction.unique ? new Set<string>() : undefined;
    const include = !truth ? this.inclusion(restriction, gen, base) : undefined;
    if (include) return include;
    const entryBase: State4 = [0, 0, 0, 0];
    for (let position = 0; position < count; position++) {
      const plan = position < this.prefix.length ? this.prefix[position]! : this.element;
      if (!plan) {
        out.push(null);
        continue;
      }
      // Leading positions carry the `contains` requirements; the rest must not add matches beyond the maximum.
      let narrowings = restriction.element;
      for (const c of restriction.contains) {
        if (position < c.min) narrowings = [...narrowings, c.require];
        else if (c.max <= c.min) narrowings = [...narrowings, c.forbid];
      }
      const restricted = plan.restrict(narrowings);
      const preferred = truth ? truth[position] : undefined;
      let value: Drawn = FAILED;
      for (let attempt = 0; attempt < 24 && value === FAILED; attempt++) {
        deriveEntryBase(base, this.key, position + 1, attempt, entryBase);
        value = drawElement(plan, restricted, gen, frame, entryBase, position + 1, preferred);
        if (value !== FAILED && seen) {
          const key = valueKey(value);
          if (seen.has(key)) value = FAILED;
          else seen.add(key);
        }
      }
      if (value === FAILED) {
        if (out.length >= restriction.min) break;
        return FAILED;
      }
      out.push(value);
    }
    if (this.ascending && !truth && out.length > 1) this.sortAscending(out);
    for (const c of restriction.contains) {
      if (Number.isFinite(c.max)) {
        let matches = 0;
        for (const item of out) if (c.check(item)) matches++;
        if (matches > c.max) return FAILED;
      }
    }
    if (structured && !structured.check(out)) return FAILED;
    return out;
  }

  /** Hand the substantive values of the ascending field out again in rising order. */
  private sortAscending(out: Json[]): void {
    const { field, plan } = this.ascending!;
    const slots: number[] = [];
    const values: Array<{ key: number; value: Json }> = [];
    for (let i = 0; i < out.length; i++) {
      const item = out[i]!;
      const value = field === undefined ? item : isObject(item) ? item[field] : undefined;
      const key = plan.numeric(value);
      if (Number.isNaN(key)) continue;
      slots.push(i);
      values.push({ key, value: value as Json });
    }
    if (values.length < 2) return;
    values.sort((a, b) => a.key - b.key);
    for (let k = 0; k < slots.length; k++) {
      if (field === undefined) out[slots[k]!] = values[k]!.value;
      else (out[slots[k]!] as JsonObject)[field] = values[k]!.value;
    }
  }

  /** Choose-many lists with per-option inclusion probabilities from the spec. */
  private inclusion(restriction: ListRestriction, gen: Gen, base: State4): Json[] | undefined {
    const include = this.include;
    const element = this.element;
    if (!include || !element) return undefined;
    const rng = gen.rng;
    rng.derive(base, this.key, 7);
    const restricted = element.restrict(restriction.element);
    const chosen: Json[] = [];
    const rest: Array<{ value: Json; p: number }> = [];
    for (const cell of element.cells) {
      if (cell.type !== 'const' || !restricted.cells[cell.cell.index]) continue;
      const p = include.get(cell.cell.key) ?? 0;
      if (rng.next() < p) chosen.push(cell.cell.value);
      else rest.push({ value: cell.cell.value, p });
    }
    // Respect the allowed length: add the likeliest remaining options, or drop options at random.
    rest.sort((a, b) => b.p - a.p);
    while (chosen.length < restriction.min && rest.length > 0) chosen.push(rest.shift()!.value);
    while (chosen.length > restriction.max) chosen.splice(rng.int(chosen.length), 1);
    return chosen.length >= restriction.min ? chosen : undefined;
  }
}

function deriveEntryBase(base: State4, key: number, position: number, attempt: number, out: State4): void {
  // A cheap, well-mixed child state: one generator step per word.
  let a = (base[0] ^ Math.imul(key, 0x9e3779b1)) >>> 0;
  let b = (base[1] ^ Math.imul(position, 0x85ebca6b)) >>> 0;
  let c = (base[2] ^ Math.imul(attempt + 1, 0xc2b2ae35)) >>> 0;
  let d = (base[3] ^ key ^ (position << 16)) >>> 0;
  for (let round = 0; round < 2; round++) {
    a = Math.imul(a ^ (d >>> 15), 0x2c1b3c6d) >>> 0;
    b = Math.imul(b ^ (a >>> 13), 0x297a2d39) >>> 0;
    c = Math.imul(c ^ (b >>> 16), 0x85ebca6b) >>> 0;
    d = Math.imul(d ^ (c >>> 14), 0xc2b2ae35) >>> 0;
  }
  out[0] = a ^ (b >>> 7);
  out[1] = b ^ (c >>> 9);
  out[2] = c ^ (d >>> 11);
  out[3] = (d ^ (a >>> 5)) | 1;
}

/** Draw one list element or lookup value. */
function drawElement(
  plan: ValuePlan,
  restricted: Restricted,
  gen: Gen,
  frame: Frame,
  base: State4,
  position: number,
  truth: Json | undefined,
): Drawn {
  if (!restricted.any) return FAILED;
  const record = plan.cells.length === 1 && plan.cells[0]!.type === 'object' ? plan.cells[0]!.plan : undefined;
  if (record && !(record instanceof LookupPlan)) {
    // Entries of a list of groups: the entry's own record plan does everything, including its position-based key.
    return record.runNested(gen, frame, position, base, restricted.cells[0]!.structured, isObject(truth) ? truth : undefined);
  }
  if (truth !== undefined && (truth === null || typeof truth !== 'object') && restricted.check(truth) && plan.model.check(truth)) {
    return truth; // scalar elements are kept as they were
  }
  const selection: Selection = plan.source?.select ? plan.source.select(frame, gen) : plan.defaultMarginal;
  let table: DrawTable;
  if (selection.kind === 'computed') {
    const value = selection.value === undefined ? undefined : plan.coerce(selection.value);
    if (value !== undefined && restricted.check(value) && plan.model.check(value)) return value;
    table = plan.fallbackTable(restricted, true, value === undefined);
  } else {
    table = plan.tableFor(selection, restricted);
  }
  if (table.entries.length === 0) return FAILED;
  gen.rng.derive(base, plan.key, 0);
  const u = gen.rng.next();
  return plan.draw(table, u, NO_EXCLUSIONS, gen, frame, base, truth);
}

// ---------------------------------------------------------------------------------------------
// Lookups (objects with free keys)
// ---------------------------------------------------------------------------------------------

export class LookupPlan {
  readonly key: number;
  readonly value: ValuePlan;
  private keyText: TextSampler | undefined;

  get hasMissing(): boolean {
    return this.value.nestedMissing;
  }

  constructor(
    readonly engine: Engine,
    readonly model: LookupModel,
  ) {
    this.key = hashString32(`${model.path}{#}`);
    this.value = engine.valuePlan(model.value);
  }

  generate(gen: Gen, frame: Frame, base: State4, structured: Structured | undefined, truth: JsonObject | undefined): Drawn {
    const model = this.model;
    const rng = gen.rng;
    const out: JsonObject = {};
    const entryBase: State4 = [0, 0, 0, 0];
    let keys: string[];
    if (truth) {
      keys = Object.keys(truth);
    } else {
      rng.derive(base, this.key, 0);
      const available = model.keyValues ? model.keyValues.length : Infinity;
      const max = Math.min(model.maxProperties, available, Math.max(model.minProperties, 4));
      const min = Math.min(model.minProperties, max);
      const count = min + rng.int(max - min + 1);
      if (model.keyValues) {
        // A random subset, kept in the schema's order.
        const picked = new Set<number>();
        while (picked.size < count) picked.add(rng.int(model.keyValues.length));
        keys = model.keyValues.filter((_, i) => picked.has(i));
      } else {
        this.keyText ??= planText(model.keySet, { text: '' });
        const unique = new Set<string>();
        for (let tries = 0; unique.size < count && tries < count * 20 + 20; tries++) {
          const name = this.keyText.draw(rng);
          if (model.keySet.has(name)) unique.add(name);
        }
        if (unique.size < min) return FAILED;
        keys = [...unique];
      }
    }
    keys.forEach((name, i) => {
      deriveEntryBase(base, this.key, i + 1, 0, entryBase);
      const value = drawElement(this.value, this.value.unrestricted, gen, frame, entryBase, 0, truth ? truth[name] : undefined);
      if (value !== FAILED) out[name] = value;
    });
    if (Object.keys(out).length < model.minProperties) return FAILED;
    if (structured && !structured.check(out)) return FAILED;
    return out;
  }
}

