/**
 * The schema as the simulator reads it: every variable with the name a specification uses for
 * it, its levels with what each code was taken to mean (a value, "not applicable", missing),
 * its ranges, and the rules that link variables. Reading this listing before writing a
 * specification answers "what do I call this variable?" and "does the simulator know that
 * 888 means the question was skipped?".
 */
import { variableTypeOf, type VariableType } from './check/report.js';
import { numberText } from './check/text.js';
import { LookupPlan, type ValuePlan } from './engine/value.js';
import { isObject, type Json } from './json.js';
import type { StrSet } from './schema/domain.js';
import type { KindSource, ValueKind } from './schema/kinds.js';
import type { RuleType } from './schema/model.js';
import { Simulator, type SimulatorOptions } from './simulate.js';

export interface LevelDescription {
  value: Json;
  label?: string;
  kind: ValueKind;
  /** What the classification rests on (`annotation`, `label`, `code`, `spec`…). */
  because: KindSource;
}

export interface RangeDescription {
  /** Bounds, as ISO dates for date variables; null where the schema leaves the range open. */
  min: number | string | null;
  max: number | string | null;
  integers: boolean;
  /** `multipleOf`, when the schema sets one. */
  step?: number;
  kind: ValueKind;
  label?: string;
}

export interface VariableDescription {
  /** The name to use in a specification. */
  path: string;
  /** Nesting depth: 0 for a variable of the table. */
  depth: number;
  title?: string;
  description?: string;
  unit?: string;
  role?: string;
  group?: string;
  type: VariableType;
  /** False for the elements of a list and the values of a lookup, which are not properties themselves. */
  isVariable: boolean;
  required: boolean;
  levels: LevelDescription[];
  ranges: RangeDescription[];
  /** Text alternatives, described (a pattern, a date layout, free text). */
  text: string[];
  /** For lists: the allowed number of entries. */
  list?: { min: number; max: number | null; unique: boolean };
  /** For lookups: the allowed keys and how many. */
  lookup?: { keys: string; min: number; max: number | null };
  /** How the variable is simulated when the specification says nothing about it. */
  byDefault: string;
}

export interface RuleDescription {
  /** The record the rule belongs to: empty for the table's rows, else a path such as `pregnancies[]`. */
  record: string;
  type: RuleType;
  /** Variables the rule's condition reads. */
  when: string[];
  /** Variables it decides. */
  decides: string[];
  comment?: string;
}

export interface SchemaDescription {
  title?: string;
  description?: string;
  /** The index schema that was read. */
  root: string;
  rows: { min: number; max: number | null; unique: boolean };
  variables: VariableDescription[];
  rules: RuleDescription[];
  warnings: string[];
}

/** The allowed key names of a lookup, in words. */
function describeKeys(keys: StrSet): string {
  if (keys.isAll) return 'any name';
  const parts: string[] = [...keys.finite].slice(0, 12).map((name) => JSON.stringify(name));
  for (const lang of keys.langs) {
    if (lang.patterns.length > 0) parts.push(`names matching ${lang.patterns.join(' and ')}`);
    else parts.push(`names of ${lang.minLength} to ${Number.isFinite(lang.maxLength) ? lang.maxLength : 'any number of'} characters`);
  }
  return parts.join(', ') || 'any name';
}

function finite(x: number): number | null {
  return Number.isFinite(x) ? x : null;
}

function describeVariable(plan: ValuePlan, path: string, isVariable: boolean, required: boolean, group: string | undefined): VariableDescription {
  const model = plan.model;
  const out: VariableDescription = {
    path,
    // One step per part of the name after the first: `.field`, `["an odd name"]`, `[]`, `[2]`, `.*`.
    depth: Math.max((path.match(/\["(?:[^"\\]|\\.)*"\]|\[\d*\]|\.\*|\.[^.[]+|^[^.[]+/g) ?? []).length - 1, 0),
    type: variableTypeOf(plan),
    isVariable,
    required,
    levels: [],
    ranges: [],
    text: [],
    byDefault: '',
  };
  if (model.title !== undefined) out.title = model.title;
  if (model.description !== undefined) out.description = model.description;
  if (model.unit !== undefined) out.unit = model.unit;
  if (model.role !== undefined) out.role = model.role;
  if (group !== undefined) out.group = group;

  let substantive = 0;
  for (const cell of plan.cells) {
    if (cell.cell.kind === 'value') substantive++;
    switch (cell.type) {
      case 'const': {
        const level: LevelDescription = { value: cell.cell.value, kind: cell.cell.kind, because: cell.cell.kindSource };
        if (cell.cell.label !== undefined) level.label = cell.cell.label;
        out.levels.push(level);
        break;
      }
      case 'number': {
        const isDate = cell.backing?.kind === 'date';
        const [lo, hi] = cell.set.hull;
        const bound = (x: number): number | string | null => (Number.isFinite(x) ? (isDate ? numberText(x, true) : x) : null);
        const range: RangeDescription = { min: bound(lo), max: bound(hi), integers: cell.set.integersOnly || cell.backing !== undefined, kind: cell.cell.kind };
        if (cell.format.step !== undefined) range.step = cell.format.step;
        if (cell.cell.label !== undefined) range.label = cell.cell.label;
        out.ranges.push(range);
        break;
      }
      case 'string':
        out.text.push(cell.text.describe);
        break;
      case 'array':
        out.list = { min: cell.plan.model.minItems, max: finite(cell.plan.model.maxItems), unique: cell.plan.model.uniqueItems };
        break;
      default:
        if (cell.plan instanceof LookupPlan) {
          const lookup = cell.plan.model;
          out.lookup = {
            keys: lookup.keyValues ? lookup.keyValues.join(', ') : describeKeys(lookup.keySet),
            min: lookup.minProperties,
            max: finite(lookup.maxProperties),
          };
        }
    }
  }

  // What happens with no specification.
  const source = plan.source;
  if (source?.sequence) out.byDefault = 'numbers the entries of its list: 1, 2, 3…';
  else if (source?.capacity !== undefined) out.byDefault = 'a different value in every record';
  else if (out.type === 'list') out.byDefault = 'a few entries (every allowed length from the minimum up to five more, equally likely)';
  else if (out.type === 'group') out.byDefault = 'its fields, each by its own default';
  else if (out.type === 'lookup') out.byDefault = 'a few keys, each with a value';
  else if (substantive === 0) out.byDefault = 'no substantive value is allowed: always a code';
  else if (out.levels.some((level) => level.kind === 'value') && out.ranges.length === 0 && out.text.length === 0) out.byDefault = 'every substantive level equally likely';
  else if (out.type === 'date') out.byDefault = 'any allowed date, equally likely (a recent window when the schema sets no period)';
  else if (out.ranges.length > 0) out.byDefault = 'any allowed value, equally likely (a plausible range where the schema leaves it open)';
  else out.byDefault = 'any allowed text';
  if (out.levels.some((level) => level.kind !== 'value') && substantive > 0) out.byDefault += '; codes for "not applicable" or missing only where a rule or the specification puts them';
  return out;
}

/** Describe the schema behind a simulator. */
export function describeSimulator(simulator: Simulator): SchemaDescription {
  const { model, engine } = simulator;
  const variables: VariableDescription[] = [];
  for (const target of simulator.applied.registry.targets.values()) {
    const variable = target.isVariable ? target.scope.model.variables[target.owner]! : undefined;
    if (variable?.forbidden) continue;
    variables.push(describeVariable(target.plan, target.path, target.isVariable, variable?.required ?? true, variable?.group));
  }
  // Rising fields are decided on the list, not on the field's own plan; a list may have several.
  const rises = new Set<string>();
  for (const plan of engine.allValuePlans()) {
    for (const cell of plan.cells) {
      if (cell.type !== 'array') continue;
      for (const rising of cell.plan.rising) rises.add(rising.plan.model.path);
    }
  }
  for (const described of variables) {
    if (rises.has(described.path)) described.byDefault = `rises from one entry of the list to the next; ${described.byDefault}`;
  }
  const rules: RuleDescription[] = [];
  for (const record of engine.allRecordPlans()) {
    for (const rule of record.model.rules) {
      const item: RuleDescription = {
        record: record.model.path,
        type: rule.type,
        when: rule.gates.map((v) => record.model.variables[v]!.path),
        decides: rule.targets.map((v) => record.model.variables[v]!.path),
      };
      if (rule.comment !== undefined) item.comment = rule.comment;
      rules.push(item);
    }
  }
  const out: SchemaDescription = {
    root: model.root.uri,
    rows: { min: model.minItems, max: finite(model.maxItems), unique: model.uniqueItems },
    variables,
    rules,
    warnings: [...model.warnings],
  };
  if (model.title !== undefined) out.title = model.title;
  if (model.description !== undefined) out.description = model.description;
  return out;
}

/**
 * Describe a schema as the simulator reads it. A specification may be passed for its `kinds`
 * (reclassified codes) and `root`; nothing else of it is used, and its errors do not matter here.
 */
export function describe(options: SimulatorOptions): SchemaDescription {
  const spec: unknown = options.spec;
  const reduced: SimulatorOptions = { ...options, lenient: true, calibrationRecords: 0, spec: {} };
  // Whatever else the specification holds, or is, does not matter here.
  if (isObject(spec)) {
    if (spec.kinds !== undefined) reduced.spec!.kinds = spec.kinds as NonNullable<SimulatorOptions['spec']>['kinds'];
    if (spec.root !== undefined) reduced.spec!.root = spec.root as string;
  }
  return describeSimulator(new Simulator(reduced));
}

const KIND_TEXT: Record<ValueKind, string> = { value: '', structural: 'not applicable', missing: 'missing' };

/** The description as plain text, for the terminal. */
export function renderDescriptionText(description: SchemaDescription): string {
  const lines: string[] = [];
  lines.push(description.title ?? 'Schema');
  if (description.description) lines.push(description.description);
  const { rows } = description;
  const top = description.variables.filter((variable) => variable.depth === 0 && variable.isVariable).length;
  lines.push(
    `${top} variable${top === 1 ? '' : 's'}${description.variables.length > top ? ` (${description.variables.length} counting the fields of nested values)` : ''}, ${description.rules.length} rule${description.rules.length === 1 ? '' : 's'}` +
      (rows.min > 0 || rows.max !== null ? `; rows: ${rows.min} to ${rows.max ?? 'any number'}` : '') +
      (rows.unique ? '; rows must differ' : ''),
  );
  let group: string | undefined;
  for (const variable of description.variables) {
    if (variable.depth === 0 && variable.group !== group) {
      group = variable.group;
      lines.push('', group ? `== ${group} ==` : '==');
    }
    const indent = '  '.repeat(variable.depth);
    const tags = [variable.type, variable.unit, variable.role ? `[${variable.role}]` : '', variable.isVariable && !variable.required ? 'optional' : ''].filter(Boolean).join(', ');
    lines.push(`${indent}${variable.path}  (${tags})${variable.title ? `  ${variable.title}` : ''}`);
    for (const range of variable.ranges) {
      const kind = KIND_TEXT[range.kind];
      lines.push(`${indent}    ${range.min ?? '…'} to ${range.max ?? '…'}${range.integers && variable.type !== 'date' ? ', whole numbers' : ''}${range.step !== undefined ? `, in steps of ${range.step}` : ''}${range.label ? `  ${range.label}` : ''}${kind ? `  <${kind}>` : ''}`);
    }
    for (const text of variable.text) lines.push(`${indent}    ${text}`);
    const shown = variable.levels.length > 40 ? [...variable.levels.slice(0, 30), ...variable.levels.filter((level, i) => i >= 30 && level.kind !== 'value')] : variable.levels;
    for (const level of shown) {
      const kind = KIND_TEXT[level.kind];
      lines.push(`${indent}    ${JSON.stringify(level.value)}${level.label ? `  ${level.label}` : ''}${kind ? `  <${kind}: by ${level.because}>` : ''}`);
    }
    if (shown.length < variable.levels.length) lines.push(`${indent}    … ${variable.levels.length - shown.length} more levels`);
    if (variable.list) lines.push(`${indent}    list of ${variable.list.min} to ${variable.list.max ?? 'any number of'} entries${variable.list.unique ? ', all different' : ''}`);
    if (variable.lookup) lines.push(`${indent}    lookup with ${variable.lookup.min} to ${variable.lookup.max ?? 'any number of'} keys: ${variable.lookup.keys}`);
    lines.push(`${indent}    by default: ${variable.byDefault}`);
  }
  if (description.rules.length > 0) {
    lines.push('', '== Rules ==');
    for (const rule of description.rules) {
      const where = rule.record ? `[in ${rule.record}] ` : '';
      lines.push(`  ${where}${rule.type}: ${rule.when.join(', ') || '(always)'} → ${rule.decides.join(', ') || '(the record)'}${rule.comment ? `  — ${rule.comment.slice(0, 200)}` : ''}`);
    }
  }
  if (description.warnings.length > 0) {
    lines.push('', '== Remarks ==');
    for (const warning of description.warnings) lines.push(`  ${warning}`);
  }
  return lines.join('\n');
}
