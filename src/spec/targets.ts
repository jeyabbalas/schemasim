/**
 * Finding what a specification talks about: variables by path, names as seen from a variable
 * (its own record first, then the records around it), and coded levels by value or label.
 */
import { valueKey, type Json } from '../json.js';
import type { Engine } from '../engine/engine.js';
import type { RecordPlan } from '../engine/record.js';
import type { Frame } from '../engine/types.js';
import { LookupPlan, type ValuePlan } from '../engine/value.js';
import type { Cell } from '../schema/model.js';
import { didYouMean, type Issues } from './issues.js';
import type { Level } from './types.js';

/** Something a specification entry can configure. */
export interface Target {
  path: string;
  plan: ValuePlan;
  /** The record whose frame is current when the value is drawn. */
  scope: RecordPlan;
  /** The variable of `scope` this is, or (for list elements and lookup values) the variable that contains it. */
  owner: number;
  /** True for a variable of a record; false for the elements of a list and the values of a lookup. */
  isVariable: boolean;
}

/** A name resolved from some variable's point of view. */
export interface Ref {
  name: string;
  /** 0: the same record; 1: the record that contains it; … */
  depth: number;
  /** Variable index in that record, or latent index when `latent`. */
  index: number;
  latent: boolean;
  /** The variable's plan (absent for latent variables). */
  plan?: ValuePlan;
  /**
   * For a field inside a group (`residence.setting`): `index` is the group, these are the names
   * to follow inside its value, and `plan` is the field's.
   */
  fields?: string[];
}

export class Registry {
  readonly targets = new Map<string, Target>();
  /** For nested records: the record and variable that contain them. */
  readonly containers = new Map<RecordPlan, { record: RecordPlan; variable: number }>();
  /** Records by path (`''` for the table's row, `pregnancies[]`, `address`). */
  readonly records = new Map<string, RecordPlan>();
  /** Latent variables by record: name → index. */
  readonly latents = new Map<RecordPlan, Map<string, number>>();
  /** Order requirements gathered while compiling: record → node → nodes that must come first. */
  private readonly dependencies = new Map<RecordPlan, Map<number, Set<number>>>();

  constructor(readonly engine: Engine) {
    this.visitRecord(engine.root);
  }

  private visitRecord(record: RecordPlan): void {
    this.records.set(record.model.path, record);
    record.plans.forEach((plan, index) => {
      this.targets.set(plan.model.path, { path: plan.model.path, plan, scope: record, owner: index, isVariable: true });
      this.visitValue(plan, record, index);
    });
  }

  private visitValue(plan: ValuePlan, scope: RecordPlan, owner: number): void {
    for (const cell of plan.cells) {
      if (cell.type === 'array') {
        for (const element of [...cell.plan.prefix, ...(cell.plan.element ? [cell.plan.element] : [])]) {
          if (!this.targets.has(element.model.path)) {
            this.targets.set(element.model.path, { path: element.model.path, plan: element, scope, owner, isVariable: false });
          }
          this.visitValue(element, scope, owner);
        }
      } else if (cell.type === 'object') {
        if (cell.plan instanceof LookupPlan) {
          const value = cell.plan.value;
          this.targets.set(value.model.path, { path: value.model.path, plan: value, scope, owner, isVariable: false });
          this.visitValue(value, scope, owner);
        } else if (!this.containers.has(cell.plan) && cell.plan !== this.engine.root) {
          this.containers.set(cell.plan, { record: scope, variable: owner });
          this.visitRecord(cell.plan);
        }
      }
    }
  }

  /** Paths of everything that can be configured. */
  paths(): string[] {
    return [...this.targets.keys()];
  }

  /** The target at `path`, or undefined after reporting the problem. */
  target(path: string, where: string, issues: Issues): Target | undefined {
    const target = this.targets.get(path);
    if (target) return target;
    issues.error(where, 'unknown-variable', `The schema has no variable "${path}".`, didYouMean(path, this.targets.keys()) || undefined);
    return undefined;
  }

  /**
   * Resolve a name as seen from a variable of `scope`: nearest record first. Each leading
   * `../` starts the search one record further out (a field of a list entry that shares its
   * name with a variable of the participant hides it otherwise). `self` is the variable doing
   * the asking (for a latent variable, the number of variables plus its index): its own name
   * means the variable of that name further out, since nothing can depend on itself.
   *
   * A field inside a group is reached by its path, from the record that holds the group or
   * from the top level (`residence.setting`).
   */
  resolve(name: string, scope: RecordPlan, self = -1): Ref | undefined {
    let record: RecordPlan | undefined = scope;
    let depth = 0;
    const asked = name;
    /** The variable of `record` that holds the record searched before it: the group or list the asker lives in. */
    let inner = -1;
    while (name.startsWith('../') && record) {
      name = name.slice(3);
      inner = this.containers.get(record)?.variable ?? -1;
      record = this.containers.get(record)?.record;
      depth++;
    }
    for (; record; depth++) {
      const local = record.model.byName.get(name);
      if (local !== undefined && !(record === scope && local === self)) return { name: asked, depth, index: local, latent: false, plan: record.plans[local]! };
      const latent = this.latents.get(record)?.get(name);
      if (latent !== undefined && !(record === scope && record.model.variables.length + latent === self)) return { name: asked, depth, index: latent, latent: true };
      const target = this.targets.get(name);
      if (target && target.isVariable && target.scope === record && !(record === scope && target.owner === self)) {
        return { name: asked, depth, index: target.owner, latent: false, plan: target.plan };
      }
      // A field of a group of this record. (Not of the group the asker is in: its value is not there yet,
      // and its fields were found above, as variables of the asker's own record.)
      const field = name.includes('.') ? this.fieldOf(record, name) : undefined;
      if (field && field.index !== inner && !(record === scope && field.index === self)) {
        return { name: asked, depth, index: field.index, latent: false, plan: field.plan, fields: field.fields };
      }
      inner = this.containers.get(record)?.variable ?? -1;
      record = this.containers.get(record)?.record;
    }
    return undefined;
  }

  /**
   * A field inside a group of `record`, by its path from that record or from the top level:
   * the group, the names to follow inside its value, and the field's plan. Lists are not
   * entered: a list has many entries, so its fields have no one value to read.
   */
  private fieldOf(record: RecordPlan, name: string): { index: number; plan: ValuePlan; fields: string[] } | undefined {
    const prefix = record.model.path === '' ? '' : `${record.model.path}.`;
    if (prefix !== '' && name.startsWith(prefix)) name = name.slice(prefix.length);
    for (let cut = name.indexOf('.'); cut > 0; cut = name.indexOf('.', cut + 1)) {
      const index = record.model.byName.get(name.slice(0, cut));
      if (index === undefined) continue;
      const rest = name.slice(cut + 1);
      for (const cell of record.plans[index]!.cells) {
        if (cell.type !== 'object' || cell.plan instanceof LookupPlan) continue;
        const group = cell.plan;
        const direct = group.model.byName.get(rest);
        if (direct !== undefined) return { index, plan: group.plans[direct]!, fields: [rest] };
        const deeper = this.fieldOf(group, rest);
        if (deeper) return { index, plan: deeper.plan, fields: [group.model.variables[deeper.index]!.name, ...deeper.fields] };
      }
    }
    return undefined;
  }

  /** Names visible from a variable of `scope` (for suggestions). */
  visible(scope: RecordPlan): string[] {
    const names: string[] = [];
    let record: RecordPlan | undefined = scope;
    while (record) {
      for (const variable of record.model.variables) names.push(record === scope ? variable.name : variable.path);
      for (const name of this.latents.get(record)?.keys() ?? []) names.push(name);
      record = this.containers.get(record)?.record;
    }
    return names;
  }

  /**
   * Note that the node `owner` of `scope` (a variable index, or the number of variables plus
   * a latent index) reads `ref`, so that `ref` is settled first. A reference to an enclosing
   * record makes the variable that contains `scope` wait instead.
   */
  depend(scope: RecordPlan, owner: number, ref: Ref): void {
    let record = scope;
    let node = owner;
    for (let d = 0; d < ref.depth; d++) {
      const container = this.containers.get(record);
      if (!container) return;
      record = container.record;
      node = container.variable;
    }
    const target = ref.latent ? record.model.variables.length + ref.index : ref.index;
    if (target === node) return;
    let byNode = this.dependencies.get(record);
    if (!byNode) this.dependencies.set(record, (byNode = new Map()));
    let set = byNode.get(node);
    if (!set) byNode.set(node, (set = new Set()));
    set.add(target);
  }

  /** The order requirements gathered for a record: node → nodes that come first. */
  dependenciesOf(record: RecordPlan): Map<number, Set<number>> {
    return this.dependencies.get(record) ?? new Map();
  }
}

/** Read a resolved name from the frame of the variable that mentions it. */
export function reader(ref: Ref): (frame: Frame) => Json | undefined {
  const { depth, index, latent } = ref;
  const fields = ref.fields;
  if (fields) {
    // A field of a group: the group's value, then the names inside it (nothing when the group holds a code or is absent).
    const group = reader({ name: ref.name, depth, index, latent });
    return (frame) => {
      let value = group(frame);
      for (const field of fields) {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
        value = value[field];
      }
      return value;
    };
  }
  if (depth === 0) return latent ? (frame) => frame.latents[index] : (frame) => frame.vals[index];
  return (frame) => {
    let f: Frame | null = frame;
    for (let d = 0; d < depth && f; d++) f = f.parent;
    if (!f) return undefined;
    return latent ? f.latents[index] : f.vals[index];
  };
}

/** The value of a resolved name as a number (NaN for codes, absent values, text). */
export function numericReader(ref: Ref): (frame: Frame) => number {
  const read = reader(ref);
  const plan = ref.plan;
  if (plan) return (frame) => plan.numeric(read(frame));
  return (frame) => {
    const value = read(frame);
    return typeof value === 'number' ? value : typeof value === 'boolean' ? Number(value) : Number.NaN;
  };
}

/** What sort of value a resolved name holds: `value`, `structural`, `missing`, `absent`. */
export function kindReader(ref: Ref): (frame: Frame) => string {
  const read = reader(ref);
  const plan = ref.plan;
  if (plan) return (frame) => plan.kindOf(read(frame));
  return (frame) => (read(frame) === undefined ? 'absent' : 'value');
}

// ---------------------------------------------------------------------------------------------
// Levels
// ---------------------------------------------------------------------------------------------

export interface FoundLevel {
  /** The cell the level belongs to. */
  cell: number;
  /** The exact value; absent when the key names a whole typed alternative (by its label). */
  value?: Json;
  /** For messages. */
  label: string;
}

const norm = (text: string): string => text.trim().toLowerCase().replace(/\s+/g, ' ');

function cellLabel(cell: Cell): string {
  if (cell.type === 'const') return cell.label !== undefined ? `${JSON.stringify(cell.value)} (${cell.label})` : JSON.stringify(cell.value);
  return cell.label ?? (cell.type === 'number' ? `numbers ${cell.set.toString()}` : cell.type === 'string' ? 'text' : cell.type === 'array' ? 'a list' : 'a group');
}

/** The levels of a variable, for messages. */
export function describeLevels(plan: ValuePlan, limit = 12): string {
  const labels = plan.model.cells.map(cellLabel);
  return labels.length > limit ? `${labels.slice(0, limit).join(', ')}, … (${labels.length} in all)` : labels.join(', ');
}

/**
 * Find the level a key names: by exact value, by the text of its value (`"1"` for 1, `"null"`
 * for null), by its label in the schema, or — for ranges and text — any single allowed value.
 */
export function findLevel(plan: ValuePlan, key: Level): FoundLevel | undefined {
  const cells = plan.model.cells;
  // 1. The exact value of a coded level.
  const exact = valueKey(key);
  for (const cell of cells) if (cell.type === 'const' && cell.key === exact) return { cell: cell.index, value: cell.value, label: cellLabel(cell) };
  if (typeof key === 'string') {
    // 2. The value written as text (object keys are always text).
    for (const cell of cells) {
      if (cell.type === 'const' && typeof cell.value !== 'string' && String(cell.value) === key) {
        return { cell: cell.index, value: cell.value, label: cellLabel(cell) };
      }
    }
    // 3. The label.
    const wanted = norm(key);
    const byLabel = cells.filter((cell) => cell.label !== undefined && norm(cell.label) === wanted);
    if (byLabel.length === 1) {
      const cell = byLabel[0]!;
      return cell.type === 'const' ? { cell: cell.index, value: cell.value, label: cellLabel(cell) } : { cell: cell.index, label: cellLabel(cell) };
    }
    // 4. A number written as text, inside a numeric range.
    if (key.trim() !== '' && Number.isFinite(Number(key))) {
      const n = Number(key);
      for (const cell of plan.cells) {
        if (cell.type === 'number' && !cell.backing && cell.set.has(n)) return { cell: cell.cell.index, value: n, label: String(n) };
      }
    }
    // 5. One allowed string (free text, patterns, dates).
    for (const cell of cells) if (cell.type === 'string' && cell.set.has(key)) return { cell: cell.index, value: key, label: JSON.stringify(key) };
  } else if (typeof key === 'number') {
    for (const cell of plan.cells) {
      if (cell.type === 'number' && !cell.backing && cell.set.has(key)) return { cell: cell.cell.index, value: key, label: String(key) };
    }
    // A number where the variable holds numeric text.
    for (const cell of plan.cells) {
      if (cell.type === 'number' && cell.backing?.kind === 'number' && cell.set.has(key)) {
        return { cell: cell.cell.index, value: cell.backing.encode(key), label: String(key) };
      }
    }
    for (const cell of cells) if (cell.type === 'const' && typeof cell.value === 'string' && cell.value === String(key)) return { cell: cell.index, value: cell.value, label: cellLabel(cell) };
  }
  return undefined;
}

/**
 * A test "the value is this level" for conditions. Levels that the schema does not know are
 * compared literally (and reported, since such a condition can never hold).
 */
export function levelMatcher(plan: ValuePlan | undefined, levels: readonly Level[], where: string, issues: Issues): (value: Json | undefined) => boolean {
  const keys = new Set<string>();
  const wholeCells: number[] = [];
  for (const level of levels) {
    const found = plan ? findLevel(plan, level) : undefined;
    if (found) {
      if (found.value !== undefined) keys.add(valueKey(found.value));
      else wholeCells.push(found.cell);
    } else {
      if (plan) {
        issues.warning(
          where,
          'unknown-level',
          `${plan.model.path} has no level ${JSON.stringify(level)}, so this never holds.`,
          `Its levels: ${describeLevels(plan)}.`,
        );
      }
      keys.add(valueKey(level));
    }
  }
  if (wholeCells.length === 0) {
    if (keys.size === 1) {
      const only = [...keys][0]!;
      return (value) => value !== undefined && valueKey(value) === only;
    }
    return (value) => value !== undefined && keys.has(valueKey(value));
  }
  return (value) => value !== undefined && (keys.has(valueKey(value)) || wholeCells.includes(plan!.cellOf(value)));
}
