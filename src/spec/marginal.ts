/**
 * Marginal distributions: from `probabilities`, `weights`, `values`, `value` and the
 * distribution keys of a specification entry to the weighted options the engine draws from.
 *
 * The rules, in the terms of a questionnaire:
 * - Listed levels get the probability given.
 * - What is left of 1 goes to the substantive answers that were not listed: equally, or —
 *   when a distribution is given — along that distribution over the numeric values.
 * - "Not applicable" and "missing" codes get a probability only when listed. Skip rules put
 *   them where they belong, and the missing-data settings decide what goes missing.
 * The probabilities describe the records the question applies to.
 */
import { valueKey, type Json } from '../json.js';
import type { Engine } from '../engine/engine.js';
import { NumberSampler } from '../engine/numeric.js';
import { parseIsoDate } from '../engine/strings.js';
import type { Choice, Marginal } from '../engine/types.js';
import type { CellPlan, ValuePlan } from '../engine/value.js';
import { NumSet } from '../schema/numset.js';
import type { Distribution } from '../stats/distributions.js';
import { buildDistribution, hasDistribution, type BuiltDistribution, type DistContext } from './dist.js';
import type { Issues } from './issues.js';
import { describeLevels, findLevel } from './targets.js';
import type { DistributionSpec, Level } from './types.js';

export interface MarginalInput extends DistributionSpec {
  probabilities?: Record<string, number>;
  weights?: Record<string, number>;
  values?: Level[] | Record<string, number>;
  value?: Level;
}

export interface BuiltMarginal {
  marginal: Marginal;
  /** In words, for the report. */
  summary: string[];
  /** Share of the given distribution that lies on values the schema allows (1 when no distribution). */
  coverage: number;
  /** The distribution of the numeric values in words, when one was given. */
  distribution?: string;
}

type NumberPlan = Extract<CellPlan, { type: 'number' }>;

/** The numeric alternatives of a variable that hold substantive values. */
export function numericCells(plan: ValuePlan): NumberPlan[] {
  return plan.cells.filter((cell): cell is NumberPlan => cell.type === 'number' && cell.cell.kind === 'value');
}

/** What a distribution for this variable must know about it. */
export function distContext(plan: ValuePlan, path: string, issues: Issues): DistContext {
  const cells = numericCells(plan);
  let lo = Infinity;
  let hi = -Infinity;
  let integers = cells.length > 0;
  for (const cell of cells) {
    const [a, b] = cell.set.hull;
    lo = Math.min(lo, a);
    hi = Math.max(hi, b);
    if (!cell.set.integersOnly) integers = false;
  }
  // Numeric codes that are substantive (0 = "none" beside a range 1–60) belong to the same scale.
  for (const cell of plan.model.cells) {
    if (cell.type === 'const' && cell.kind === 'value' && typeof cell.value === 'number' && cells.length > 0) {
      lo = Math.min(lo, cell.value);
      hi = Math.max(hi, cell.value);
      if (!Number.isInteger(cell.value)) integers = false;
    }
  }
  const context: DistContext = { path, issues, integers, lo: cells.length > 0 ? lo : -Infinity, hi: cells.length > 0 ? hi : Infinity };
  const dated = cells.find((cell) => cell.backing?.kind === 'date');
  if (dated) {
    context.date = (text) => {
      const iso = parseIsoDate(text);
      return Number.isNaN(iso) ? dated.backing!.decode(text) : iso;
    };
    // Where the schema allows the whole calendar, a side left open ends where dates are drawn by default.
    if (dated.fallback) context.window = [dated.fallback.min, dated.fallback.max];
  }
  return context;
}

const percent = (p: number): string => `${Number((p * 100).toPrecision(3))}%`;

/** Does the entry say anything about the marginal distribution? */
export function hasMarginal(spec: object): boolean {
  const s = spec as MarginalInput;
  return s.probabilities !== undefined || s.weights !== undefined || s.values !== undefined || s.value !== undefined || hasDistribution(spec);
}

/**
 * Build the marginal distribution an entry describes for a variable. Returns undefined
 * (after reporting why) when it cannot be built. `within` is a range of the variable's numbers
 * that the values are kept to (the cell of a joint table): the entry's distribution is cut to it.
 */
export function buildMarginal(
  engine: Engine,
  plan: ValuePlan,
  spec: MarginalInput,
  path: string,
  issues: Issues,
  within?: NonNullable<DistContext['within']>,
): BuiltMarginal | undefined {
  const summary: string[] = [];
  const model = plan.model;
  const unknownLevel = (where: string, key: Level): void => {
    issues.error(where, 'unknown-level', `${model.path} has no level ${JSON.stringify(key)}.`, `Its levels: ${describeLevels(plan)}.`);
  };

  // A fixed value.
  if (spec.value !== undefined) {
    const found = findLevel(plan, spec.value);
    if (!found || found.value === undefined) {
      unknownLevel(`${path}.value`, spec.value);
      return undefined;
    }
    summary.push(`always ${found.label}`);
    return { marginal: { id: engine.nextId(), choices: [{ cell: found.cell, value: found.value, weight: 1 }], isDefault: false }, summary, coverage: 1 };
  }

  if (spec.probabilities !== undefined && spec.weights !== undefined) {
    issues.error(path, 'conflict', 'Give either "probabilities" or "weights", not both.');
    return undefined;
  }
  const relative = spec.weights !== undefined;
  const table = relative ? spec.weights : spec.probabilities;
  const tableKey = relative ? 'weights' : 'probabilities';
  const choices: Choice[] = [];
  const listedValues = new Set<string>();
  const listedCells = new Set<number>();
  /** Numbers singled out of a range (by cell): they get the probability given, and the rest of the range does without them. */
  const picked = new Map<number, number[]>();
  let total = 0;
  let star: number | undefined;
  let failed = false;
  if (table !== undefined) {
    if (table === null || typeof table !== 'object' || Array.isArray(table)) {
      issues.error(`${path}.${tableKey}`, 'bad-probability', `"${tableKey}" maps levels to numbers: { "1": 0.4, "2": 0.6 }.`);
      return undefined;
    }
    for (const [key, p] of Object.entries(table)) {
      const where = `${path}.${tableKey}.${key}`;
      if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || (!relative && p > 1 + 1e-9)) {
        issues.error(where, 'bad-probability', relative ? 'A weight is a number, zero or more.' : 'A probability is a number between 0 and 1.');
        failed = true;
        continue;
      }
      if (key === '*') {
        star = p;
        continue;
      }
      const found = findLevel(plan, key);
      if (!found) {
        unknownLevel(where, key);
        failed = true;
        continue;
      }
      const id = found.value !== undefined ? `v${valueKey(found.value)}` : `c${found.cell}`;
      if (listedValues.has(id)) {
        issues.error(where, 'duplicate-level', `${found.label} is listed twice (once by value and once by label?).`);
        failed = true;
        continue;
      }
      listedValues.add(id);
      const choice: Choice = { cell: found.cell, weight: p };
      if (found.value !== undefined) choice.value = found.value;
      else listedCells.add(found.cell);
      if (model.cells[found.cell]!.type === 'const') listedCells.add(found.cell);
      else if (found.value !== undefined) {
        const cell = plan.cells[found.cell];
        const number = cell?.type === 'number' ? (cell.backing ? cell.backing.decode(String(found.value)) : found.value) : undefined;
        if (typeof number === 'number' && !Number.isNaN(number)) picked.set(found.cell, [...(picked.get(found.cell) ?? []), number]);
      }
      choices.push(choice);
      total += p;
    }
  }
  if (failed) return undefined;
  if (!relative && total > 1 + 1e-6) {
    issues.error(`${path}.probabilities`, 'probabilities-exceed-one', `The probabilities add up to ${Number(total.toFixed(6))}, which is more than 1.`);
    return undefined;
  }
  let remainder = relative ? (star ?? 0) : (star ?? Math.max(0, 1 - total));
  if (!relative && star !== undefined && Math.abs(total + star - 1) > 1e-6) {
    issues.warning(`${path}.probabilities`, 'probabilities-rescaled', `The probabilities add up to ${Number((total + star).toFixed(6))}, not 1; they are rescaled.`);
  }
  if (remainder < 1e-12) remainder = 0;

  // The distribution of the numeric values.
  let built: BuiltDistribution | undefined;
  let dist: Distribution | undefined;
  const numbers = numericCells(plan);
  if (hasDistribution(spec) || within) {
    if (numbers.length === 0) {
      issues.error(
        path,
        'not-numeric',
        `${model.path} has no numeric values, so ${within ? 'a range' : 'a distribution'} does not apply.`,
        `Its levels: ${describeLevels(plan)}.${within ? '' : ' Use "probabilities".'}`,
      );
      return undefined;
    }
    const context = distContext(plan, path, issues);
    if (within) context.within = within;
    built = buildDistribution(spec, context);
    if (!built) return undefined;
    dist = built.dist;
  }
  const bounds = built && (built.min !== undefined || built.max !== undefined) ? NumSet.range({ minimum: built.min ?? -Infinity, maximum: built.max ?? Infinity }) : undefined;
  /** What is left of a range for the rest of the probability: inside min and max, without the numbers singled out. */
  const rest = (cell: NumberPlan): NumSet | undefined => {
    const taken = picked.get(cell.cell.index);
    if (!bounds && !taken) return undefined;
    const inside = bounds ? cell.set.intersect(bounds) : cell.set;
    return taken ? inside.minus(NumSet.of(...taken)) : inside;
  };

  // Where the rest of the probability goes.
  let coverage = 1;
  if (spec.values !== undefined) {
    if (spec.values === null || typeof spec.values !== 'object') {
      issues.error(`${path}.values`, 'malformed-entry', '"values" is a list of values, or values with weights: ["a", "b"] or { "a": 3, "b": 1 }.');
      return undefined;
    }
    const entries: Array<[Level, number]> = Array.isArray(spec.values) ? spec.values.map((value) => [value, 1]) : Object.entries(spec.values);
    if (entries.length === 0) {
      issues.error(`${path}.values`, 'nothing-to-draw', `"values" is empty: nothing is left to draw for ${model.path}.`);
      return undefined;
    }
    let sum = 0;
    const pool: Choice[] = [];
    for (const [value, weight] of entries) {
      const where = `${path}.values`;
      if (typeof weight !== 'number' || !(weight >= 0)) {
        issues.error(where, 'bad-probability', 'A weight is a number, zero or more.');
        return undefined;
      }
      const found = findLevel(plan, value);
      if (!found || found.value === undefined || !model.check(found.value)) {
        issues.error(where, 'invalid-value', `${JSON.stringify(value)} is not a value the schema allows for ${model.path}.`, `It allows: ${describeLevels(plan)}.`);
        return undefined;
      }
      pool.push({ cell: found.cell, value: found.value, weight });
      sum += weight;
    }
    if (!(sum > 0)) {
      issues.error(`${path}.values`, 'nothing-to-draw', `The weights of "values" are all zero: nothing is left to draw for ${model.path}.`);
      return undefined;
    }
    if (table === undefined) remainder = 1;
    for (const choice of pool) if (choice.weight > 0) choices.push({ ...choice, weight: (remainder * choice.weight) / sum });
    remainder = 0;
  } else if (dist) {
    // Along the distribution: over the numeric ranges, and over substantive numeric codes that were not listed.
    const parts: Array<{ choice: Choice; mass: number }> = [];
    for (const cell of numbers) {
      if (listedCells.has(cell.cell.index)) continue;
      const narrowed = rest(cell);
      const set = narrowed ?? cell.set;
      if (set.isEmpty) continue;
      const mass = new NumberSampler(set, dist, cell.format).mass;
      const choice: Choice = { cell: cell.cell.index, weight: 0 };
      if (narrowed) choice.set = set;
      parts.push({ choice, mass });
    }
    const format = numbers[0]!.format;
    for (const cell of model.cells) {
      if (cell.type !== 'const' || cell.kind !== 'value' || typeof cell.value !== 'number' || listedCells.has(cell.index)) continue;
      if (bounds && !bounds.has(cell.value)) continue;
      const mass = new NumberSampler(NumSet.of(cell.value), dist, format).mass;
      if (mass > 0) parts.push({ choice: { cell: cell.index, value: cell.value, weight: 0 }, mass });
    }
    let mass = 0;
    for (const part of parts) mass += part.mass;
    coverage = mass;
    if (!(mass > 0)) {
      const context = distContext(plan, path, issues);
      issues.error(
        path,
        'distribution-outside-schema',
        `The distribution (${built!.label}) puts no probability on the values the schema allows for ${model.path} (${describeLevels(plan, 4)}).`,
        'Check the units and the parameters.',
      );
      void context;
      return undefined;
    }
    // (Not for a range the values are meant to be cut to: that most of the distribution lies outside it is the point.)
    if (mass < 0.5 && !within) {
      issues.warning(
        path,
        'distribution-mostly-outside-schema',
        `Only ${percent(mass)} of the distribution (${built!.label}) lies on values the schema allows for ${model.path}; values are drawn from that part, so their mean and spread will differ from what was asked.`,
        'Check the units and the parameters.',
      );
    }
    if (table === undefined) remainder = 1;
    for (const part of parts) if (part.mass > 0) choices.push({ ...part.choice, weight: (remainder * part.mass) / mass });
    remainder = 0;
  } else {
    // Equally over the substantive alternatives that were not listed.
    const open: Choice[] = [];
    for (const cell of model.cells) {
      if (cell.kind !== 'value' || listedCells.has(cell.index)) continue;
      const choice: Choice = { cell: cell.index, weight: 0 };
      // min and max bound every number the variable can hold: a range (of numeric text too) keeps the part
      // inside them, and a substantive numeric code outside them (0 for "none" beside 1 to 60) is left out.
      const numeric = plan.cells[cell.index];
      if (numeric?.type === 'number' && numeric.cell.kind === 'value') {
        const set = rest(numeric);
        if (set?.isEmpty) continue;
        if (set) choice.set = set;
      } else if (bounds && cell.type === 'const' && typeof cell.value === 'number' && numbers.length > 0 && !bounds.has(cell.value)) continue;
      open.push(choice);
    }
    if (table === undefined) remainder = 1;
    if (remainder > 0 && open.length > 0) {
      for (const choice of open) choices.push({ ...choice, weight: remainder / open.length });
      remainder = 0;
    }
  }
  if (remainder > 1e-6 && !relative) {
    issues.warning(
      `${path}.probabilities`,
      'probabilities-rescaled',
      `The probabilities add up to ${Number(total.toFixed(6))}, not 1, and no other substantive level is left to take the rest; they are rescaled.`,
    );
  }
  const positive = choices.filter((choice) => choice.weight > 0);
  if (positive.length === 0) {
    issues.error(path, 'nothing-to-draw', `Nothing is left to draw for ${model.path}: every probability is zero.`);
    return undefined;
  }
  const marginal: Marginal = { id: engine.nextId(), choices: positive, isDefault: false };
  if (dist) marginal.dist = dist;
  summary.push(...describeChoices(plan, positive, built?.label));
  const result: BuiltMarginal = { marginal, summary, coverage };
  if (built) result.distribution = built.label;
  return result;
}

/** A marginal distribution in words: its coded levels with their shares, then where the numbers come from. */
export function describeChoices(plan: ValuePlan, choices: readonly Choice[], distribution?: string): string[] {
  const cells = plan.model.cells;
  let total = 0;
  for (const choice of choices) total += choice.weight;
  const ordered = [...choices].sort((a, b) => a.cell - b.cell);
  const levels: string[] = [];
  const open: Array<{ share: number; text: string }> = [];
  for (const choice of ordered) {
    const cell = cells[choice.cell]!;
    const share = choice.weight / total;
    if (choice.value !== undefined || cell.type === 'const') {
      const label = cell.type === 'const' ? (cell.label !== undefined ? `${JSON.stringify(cell.value)} (${cell.label})` : JSON.stringify(cell.value)) : JSON.stringify(choice.value);
      levels.push(`${label} ${percent(share)}`);
    } else if (cell.type === 'number') {
      const range = (choice.set ?? cell.set).toString();
      open.push({ share, text: distribution !== undefined ? distribution : `any allowed number (${range}), evenly` });
    } else if (cell.type === 'string' && plan.cells.some((c) => c.type === 'number' && c.backing !== undefined && c.cell.index === cell.index)) {
      // Dates and numeric text are drawn as numbers: they follow the distribution too.
      const backed = plan.cells.find((c) => c.type === 'number' && c.cell.index === cell.index);
      const dates = backed?.type === 'number' && backed.backing?.kind === 'date';
      open.push({ share, text: distribution !== undefined ? distribution : `any allowed ${dates ? 'date' : 'value'}, evenly` });
    } else {
      open.push({ share, text: cell.type === 'string' ? (cell.label ?? 'text') : cell.type === 'array' ? 'a list' : 'a group' });
    }
  }
  const lines: string[] = [];
  if (levels.length > 0) lines.push(levels.length <= 12 ? levels.join(', ') : `${levels.slice(0, 12).join(', ')}, … (${levels.length} levels)`);
  // Several ranges of one variable that follow the same distribution read as one.
  const merged = new Map<string, number>();
  for (const item of open) merged.set(item.text, (merged.get(item.text) ?? 0) + item.share);
  for (const [text, share] of merged) lines.push(levels.length === 0 && merged.size === 1 ? text : `${text} ${percent(share)}`);
  return lines;
}

/**
 * A marginal as a correlation block draws from it. The block hands each of its variables a
 * uniform number that rises and falls with the other variables', and the engine reads that
 * number along the options of the marginal in the order they are listed: low numbers give the
 * first option, high numbers the last. So:
 * - the substantive options are put in the order of their values (codes, single numbers and
 *   ranges alike; levels that are not numbers keep the schema's order), whatever order the
 *   specification listed them in;
 * - special codes are taken out of that order. Whether a record holds one, and which, is
 *   decided by a number of its own (`share`, `upper`), so that the records with a "refused"
 *   are like the others in everything else, and the block's number is spent entirely on the
 *   substantive values: the correlation holds among the records that have one.
 */
export interface CopulaView {
  /** The substantive options, lowest first. (The special codes follow with next to no weight, in case a rule of the schema leaves nothing else.) */
  substantive: Marginal;
  /** The probability of a special code. */
  share: number;
  /** For each special code with a probability: a marginal that gives that code (and anything else only where a rule forbids it). */
  codes: Marginal[];
  /** Running totals of the codes' parts of `share` (the last is 1), for choosing among them. */
  upper: Float64Array;
}

const NEXT_TO_NOTHING = 1e-12;

/** Where an option lies on the scale of the variable's numbers; NaN when it is not a number. */
function placeOf(plan: ValuePlan, choice: Choice): number {
  const cell = plan.cells[choice.cell]!;
  const value = choice.value !== undefined ? choice.value : cell.type === 'const' ? cell.cell.value : undefined;
  if (value === undefined) return cell.type === 'number' ? (choice.set ?? cell.set).hull[0] : Number.NaN;
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value !== 'string') return Number.NaN;
  if (cell.type === 'number' && cell.backing) return cell.backing.decode(value);
  return value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : Number.NaN;
}

export function copulaView(engine: Engine, plan: ValuePlan, marginal: Marginal): CopulaView {
  const cells = plan.model.cells;
  const substantive: Choice[] = [];
  const special: Choice[] = [];
  let total = 0;
  let codes = 0;
  for (const choice of marginal.choices) {
    if (!(choice.weight > 0)) continue;
    total += choice.weight;
    if (cells[choice.cell]!.kind === 'value') substantive.push(choice);
    else {
      special.push(choice);
      codes += choice.weight;
    }
  }
  const places = substantive.map((choice) => placeOf(plan, choice));
  const numbers = places.every((place) => !Number.isNaN(place));
  const order = substantive
    .map((_, i) => i)
    .sort((a, b) =>
      numbers
        ? places[a]! - places[b]! || a - b
        : substantive[a]!.cell - substantive[b]!.cell || (Number.isNaN(places[a]!) || Number.isNaN(places[b]!) ? 0 : places[a]! - places[b]!) || a - b,
    );
  if (special.length === 0 && order.every((i, k) => i === k)) return { substantive: marginal, share: 0, codes: [], upper: new Float64Array(0) };
  const ordered = order.map((i) => substantive[i]!);
  const make = (choices: Choice[]): Marginal => {
    const made: Marginal = { id: engine.nextId(), choices, isDefault: marginal.isDefault };
    if (marginal.dist) made.dist = marginal.dist;
    return made;
  };
  const faint = (choice: Choice): Choice => ({ ...choice, weight: (choice.weight / total) * NEXT_TO_NOTHING });
  const upper = new Float64Array(special.length);
  let sum = 0;
  special.forEach((choice, k) => {
    sum += choice.weight;
    upper[k] = k === special.length - 1 ? 1 : sum / codes;
  });
  return {
    substantive: ordered.length === 0 ? marginal : make([...ordered, ...special.map(faint)]),
    share: special.length === 0 ? 0 : codes / total,
    codes: special.map((code, k) => make([{ ...code, weight: 1 }, ...ordered.map(faint), ...special.filter((_, j) => j !== k).map(faint)])),
    upper,
  };
}

/** A fixed set of JSON values with weights, for latent variables (which have no schema). */
export function freeChoices(values: Level[] | Record<string, number>): Array<{ value: Json; weight: number }> | undefined {
  if (values === null || typeof values !== 'object') return undefined;
  const entries: Array<[Json, number]> = Array.isArray(values)
    ? values.map((value) => [value, 1])
    : Object.entries(values).map(([key, weight]) => [key.trim() !== '' && Number.isFinite(Number(key)) ? Number(key) : key, weight]);
  if (entries.length === 0 || entries.some(([, weight]) => typeof weight !== 'number' || !(weight >= 0))) return undefined;
  return entries.map(([value, weight]) => ({ value, weight }));
}
