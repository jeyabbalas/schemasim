/**
 * A starting specification for a schema: one entry per variable that spells out what the
 * simulator would do anyway, ready to be edited. Changing a number is easier than writing an
 * entry from nothing, and the notes say which code is which.
 */
import { variableTypeOf } from './check/report.js';
import { numberText } from './check/text.js';
import { boundedHull } from './engine/numeric.js';
import { DEFAULT_LENGTH_SPREAD, LookupPlan, type ValuePlan } from './engine/value.js';
import { SchemaSet } from './schema/resolve.js';
import { Simulator, type SimulatorOptions } from './simulate.js';
import type { SimulationSpec, VariableSpec } from './spec/types.js';

export interface TemplateOptions {
  /** Number of records to put in the template. Default 1000. */
  records?: number;
  /** Leave out the notes that explain the codes. Default false. */
  bare?: boolean;
  /** The address of the specification's JSON Schema, for editors that complete and check as you type. */
  schemaUrl?: string;
}

/** Where the published JSON Schema of the specification format lives. */
export const SPEC_SCHEMA_URL = 'https://jeyabbalas.github.io/schemasim/spec.schema.json';

/** Equal shares that add up to exactly 1 when written with four decimals. */
function equalShares(count: number): number[] {
  const base = Math.floor(10_000 / count);
  const extra = 10_000 - base * count;
  return Array.from({ length: count }, (_, i) => (base + (i < extra ? 1 : 0)) / 10_000);
}

function round(x: number): number {
  return Number(x.toPrecision(6));
}

/**
 * The entry for one variable. `ruled` says that a rule of the schema, gated by another
 * variable, decides this one for some records.
 */
function entryFor(plan: ValuePlan, bare: boolean, ruled: boolean): VariableSpec | undefined {
  const model = plan.model;
  const source = plan.source;
  // Identifiers and entry numbers are decided by their role.
  if (source?.sequence || source?.capacity !== undefined) return undefined;
  const type = variableTypeOf(plan);
  const entry: VariableSpec = {};
  const notes: string[] = [];
  const unit = model.unit && !(model.title ?? '').toLowerCase().includes(model.unit.toLowerCase()) ? `(${model.unit})` : '';
  const title = [model.title, unit].filter(Boolean).join(' ');

  const levels = plan.cells.filter((cell) => cell.type === 'const');
  const substantive = levels.filter((cell) => cell.cell.kind === 'value');
  const codes = levels.filter((cell) => cell.cell.kind !== 'value');
  const ranges = plan.cells.filter((cell) => cell.type === 'number' && cell.cell.kind === 'value');
  const derivation = model.annotations['x-derivation'];

  if (type === 'group') return undefined;
  if (type === 'list' || type === 'lookup') {
    for (const cell of plan.cells) {
      if (cell.type !== 'array' || cell.cell.kind !== 'value') continue;
      if (ruled) {
        // Where a rule narrows the lengths (none for some records, at least one for others), the
        // default is every length allowed for the record at hand, equally likely. No single
        // "count" says that: one that is fixed for all records would be cut to fit each of them.
        notes.push('number of entries: by default, from the fewest the rules of the schema allow for the record to five more (or the most they allow), each equally likely; give "count" to say otherwise');
        continue;
      }
      // The lengths the list can have: the schema's limits, the number of different entries
      // when they must differ, the numbers its entries can be given.
      const { min: minItems, max: maxItems } = cell.plan.restriction(undefined);
      // The default (ArrayPlan.generate in engine/value.ts): every allowed length from the
      // minimum up to five more, equally likely.
      const top = Math.min(maxItems, minItems + DEFAULT_LENGTH_SPREAD);
      if (top === minItems) return undefined;
      const shares = equalShares(top - minItems + 1);
      const probabilities: Record<string, number> = {};
      shares.forEach((share, i) => (probabilities[String(minItems + i)] = share));
      entry.count = { probabilities };
      notes.push('number of entries');
    }
    if (entry.count === undefined && notes.length === 0) return undefined;
  } else if (typeof derivation === 'string' && derivation.trim() !== '') {
    // A derived variable is better computed than drawn; the derivation is quoted for whoever writes the formula.
    notes.push(`derived: ${derivation.trim()}`, 'replace this note with a "formula" over the variables it is derived from');
  } else if (ranges.length > 0) {
    const cell = ranges[0]!;
    if (cell.type !== 'number') return undefined;
    const isDate = cell.backing?.kind === 'date';
    if (isDate) {
      const [lo, hi] = cell.set.hull;
      entry.dist = 'uniform';
      // A period the schema leaves wide open is not drawn from evenly by default but from a
      // recent window (the engine does so for more than 4096 possible days): state that window.
      if (cell.fallback && (cell.set.size > 4096 || !Number.isFinite(lo) || !Number.isFinite(hi))) {
        entry.min = numberText(cell.fallback.quantile(0), true);
        entry.max = numberText(cell.fallback.quantile(1), true);
      } else if (Number.isFinite(lo) && Number.isFinite(hi)) {
        entry.min = numberText(lo, true);
        entry.max = numberText(hi, true);
      }
    } else {
      const [lo, hi] = boundedHull(cell.set, cell.hint);
      entry.dist = 'uniform';
      entry.min = round(lo);
      entry.max = round(hi);
    }
    notes.push(isDate ? 'or give e.g. "median" and "iqr" as dates' : 'or give e.g. "mean" and "sd", or "median" and "iqr"');
    if (substantive.length > 0) {
      // Codes that carry meaning beside the measure (0 = none) keep their share explicitly.
      const probabilities: Record<string, number> = {};
      const shares = equalShares(substantive.length + ranges.length);
      substantive.forEach((level, i) => {
        if (level.type === 'const') probabilities[String(level.cell.value)] = shares[shares.length - 1 - i]!;
      });
      entry.probabilities = probabilities;
    }
  } else if (substantive.length > 0 && type !== 'text' && type !== 'mixed') {
    const shares = equalShares(substantive.length);
    const probabilities: Record<string, number> = {};
    substantive.forEach((level, i) => {
      if (level.type === 'const') probabilities[String(level.cell.value)] = shares[i]!;
    });
    entry.probabilities = probabilities;
  } else {
    return undefined;
  }

  if (!bare) {
    const labelled = levels.filter((cell) => cell.cell.label !== undefined);
    const key = (shown: typeof labelled): string =>
      shown
        .slice(0, 14)
        .map((cell) => (cell.type === 'const' ? `${String(cell.cell.value)} = ${cell.cell.label}` : ''))
        .join('; ') + (shown.length > 14 ? '; …' : '');
    const text: string[] = [];
    if (title) text.push(title);
    const values = labelled.filter((cell) => cell.cell.kind === 'value');
    if (values.length > 0 && entry.probabilities) text.push(key(values));
    if (codes.length > 0) {
      const missing = codes.filter((cell) => cell.cell.kind === 'missing');
      if (missing.length > 0) text.push(`missing codes (see "missing"): ${missing.map((cell) => (cell.type === 'const' ? `${String(cell.cell.value)}${cell.cell.label ? ` = ${cell.cell.label}` : ''}` : '')).join('; ')}`);
      const structural = codes.filter((cell) => cell.cell.kind === 'structural');
      if (structural.length > 0) {
        text.push(`"not applicable" codes (given where a rule of the schema says so, not here): ${structural.map((cell) => (cell.type === 'const' ? `${String(cell.cell.value)}${cell.cell.label ? ` = ${cell.cell.label}` : ''}` : '')).join('; ')}`);
      }
    }
    text.push(...notes);
    if (text.length > 0) entry.note = text.join('. ');
  }
  return entry;
}

/**
 * Write a starting specification for a schema. Simulating it gives the same kind of data as
 * simulating with no specification at all: every entry states a default, to be replaced by
 * what is known.
 */
export function specTemplate(options: SimulatorOptions & TemplateOptions): SimulationSpec {
  const { records, bare, schemaUrl, ...rest } = options;
  const kinds = rest.spec?.kinds;
  const root = rest.spec?.root;
  const reduced: SimulatorOptions = { ...rest, lenient: true, calibrationRecords: 0, spec: {} };
  if (kinds !== undefined) reduced.spec!.kinds = kinds;
  if (root !== undefined) reduced.spec!.root = root;
  const simulator = new Simulator(reduced);
  const { model } = simulator;

  const variables: Record<string, VariableSpec> = {};
  let canBeMissing = 0;
  for (const target of simulator.applied.registry.targets.values()) {
    const variable = target.isVariable ? target.scope.model.variables[target.owner]! : undefined;
    if (variable?.forbidden) continue;
    if (variable && !variable.declared && !variable.required) continue;
    if (target.plan.cells.some((cell) => cell.cell.kind === 'missing') && target.plan.cells.some((cell) => cell.cell.kind === 'value')) canBeMissing++;
    // The contents of a lookup are named once, under `name.*`.
    if (target.plan.cells.some((cell) => cell.type === 'object' && cell.plan instanceof LookupPlan) && !target.plan.cells.some((cell) => cell.type === 'array')) continue;
    const owner = target.owner;
    const ruled = target.isVariable && target.scope.model.rules.some((rule) => rule.targets.includes(owner) && rule.gates.some((gate) => gate !== owner));
    const entry = entryFor(target.plan, bare === true, ruled);
    if (entry) variables[target.path] = entry;
  }

  const spec: SimulationSpec = { $schema: schemaUrl ?? SPEC_SCHEMA_URL };
  if (!bare) {
    spec.description = `Starting specification for ${model.title ?? 'the schema'}. Every entry states what happens by default; replace the numbers with what is known and delete what you do not care about. Check the result with "schemasim check" before simulating.`;
  }
  // As many as asked, within what the table can have: its limits on rows and the values of its identifier.
  spec.records = Math.min(Math.max(records ?? 1000, model.minItems), model.maxItems, simulator.engine.capacity);
  spec.seed = 1;
  // The specification says which table it is for, unless that is the table simulated anyway when
  // nothing is said: it does not fit another. The table named with the option is the one described
  // here, whatever a specification that came along says.
  if (rest.root === undefined && root !== undefined) spec.root = root;
  else {
    const roots = (rest.schemas instanceof SchemaSet ? rest.schemas : new SchemaSet(rest.schemas)).findRoots();
    if (!(roots.length === 1 && roots[0]!.uri === model.root.uri)) spec.root = model.root.name;
  }
  if (kinds !== undefined) spec.kinds = kinds;
  spec.variables = variables;
  // Nothing is missing unless asked: a rate of zero is the place to change that.
  if (canBeMissing > 0) spec.missing = { rate: 0 };
  return spec;
}
