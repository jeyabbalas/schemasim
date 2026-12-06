/**
 * Checking a specification before committing to a simulation.
 *
 * A check has two halves. The static half reads the specification against the schema and
 * lists what is wrong or doubtful (unknown variables and levels, probabilities that exceed
 * one, distributions that miss the schema's range, inconsistent correlations…). The dynamic
 * half simulates a small pilot sample and puts what was asked next to what came out, variable
 * by variable — because a specification can be valid and still not say what its author meant.
 */
import type { RecordPlan } from '../engine/record.js';
import { Diagnostics, type Choice, type Marginal } from '../engine/types.js';
import { LookupPlan, type ValuePlan } from '../engine/value.js';
import { SchemaSimError, asSchemaSimError } from '../errors.js';
import { isObject, valueKey, type Json, type JsonObject } from '../json.js';
import type { Cond } from '../schema/cond.js';
import type { ValueKind } from '../schema/kinds.js';
import { Simulator, type SimulatorOptions } from '../simulate.js';
import type { How, VariableNote } from '../spec/apply.js';
import type { Issue } from '../spec/issues.js';
import { truncate, truncateRounded, type Distribution, type Truncated } from '../stats/distributions.js';
import { spearmanToPearson } from '../stats/linalg.js';
import { histogramOf, spearman, summarize, type Histogram, type Summary } from './stats.js';

export interface CheckOptions {
  /** Size of the pilot sample. Default 2000. */
  records?: number;
  /** Records kept in the report as examples. Default 5. */
  sample?: number;
  /**
   * The number of records the real simulation will have. The time estimate is for it, and when
   * the table cannot have that many records the report says so as an error, in the words of
   * the error that simulating would throw. Without it the report answers for the
   * specification's `records`, else for the default number of records, and gives no estimate.
   */
  planned?: number;
}

export interface LevelReport {
  value: Json;
  label?: string;
  kind: ValueKind;
  count: number;
  /** Share of all observations of the variable. */
  share: number;
  /** Probability the specification gives the level, among the values it covers. */
  specified?: number;
  /** The simulated share on that same footing. */
  simulated?: number;
  /** The specified probability as a share of all observations: what `share` should be near. */
  expected?: number;
}

export interface NumericReport extends Summary {
  /** Dates are summarised as day numbers (days since 1970-01-01). */
  isDate: boolean;
  integers: boolean;
  histogram: Histogram;
  /** Expected counts per histogram bin under the specified distribution. */
  expected?: number[];
  /** What the specification asks of the numeric values, after cutting to the schema's range. */
  specified?: { label: string; mean: number; sd: number; coverage: number; meanAsGiven: number };
}

export interface Flag {
  severity: 'warning' | 'info';
  message: string;
}

export type VariableType = 'categorical' | 'number' | 'date' | 'text' | 'boolean' | 'list' | 'group' | 'lookup' | 'mixed';

export interface VariableReport {
  path: string;
  title?: string;
  description?: string;
  unit?: string;
  role?: string;
  group?: string;
  type: VariableType;
  /** A property of a record (as opposed to the elements of a list or the values of a lookup). */
  isVariable: boolean;
  required: boolean;
  /** Where the values come from. */
  how: How;
  /**
   * Whether the specification says anything about the variable. False when the schema alone
   * decides it, which includes identifiers and entry numbers that follow from their role.
   */
  mentioned: boolean;
  /** The specification in words. */
  specified: string[];
  /** Variables the entry reads. */
  reads: string[];
  missingSpecified?: string;
  correlated?: string[];
  countSpecified?: string;
  /** Observations: records, or entries of the enclosing list. */
  n: number;
  absent: number;
  kinds: { value: number; structural: number; missing: number };
  levels: LevelReport[];
  numeric?: NumericReport;
  text?: { distinct: number; capped: boolean; examples: string[] };
  /** Lists and lookups: the number of entries. */
  length?: { counts: Array<[size: number, count: number]>; mean: number; min: number; max: number };
  /** Share of applicable values that are missing, next to the rate asked for. */
  missing?: { simulated: number; specified?: number };
  /** A model fitted to an overall figure: the figure and what came out. */
  calibrated?: { describe: string; target: number; simulated: number };
  /** Times a rule forced a value the specification gave no probability to (per observation). */
  overridden: number;
  flags: Flag[];
}

export interface RuleReport {
  /** Path of the record the rule belongs to (`''` for the table's rows). */
  record: string;
  index: number;
  type: string;
  comment?: string;
  gates: string[];
  targets: string[];
  /** Records the rule could be judged on. */
  n: number;
  /** Share of those where its condition holds. */
  applies: number;
}

export interface CorrelationReport {
  a: string;
  b: string;
  method: string;
  specified: number;
  /** Spearman rank correlation in the pilot sample, over records where both have a value. */
  simulated: number;
  n: number;
}

export interface GenerationReport {
  records: number;
  seed: number | string;
  milliseconds: number;
  recordsPerSecond: number;
  attempts: number;
  /** Attempts that did not yield a record (one record may account for several). */
  retries: number;
  /** Records that needed more than one attempt. */
  retried: number;
  deadEnds: Array<[path: string, count: number]>;
  outOfRange: Array<{ path: string; count: number; example: Json }>;
  unmasked: Array<[path: string, count: number]>;
  duplicateRows: number;
  /** Set when the pilot stopped early. */
  failure?: string;
  /** Estimated seconds for `planned` records, when given. */
  plannedSeconds?: number;
  planned?: number;
}

export interface CheckReport {
  /** No errors: the specification can be simulated. */
  ok: boolean;
  title?: string;
  description?: string;
  specDescription?: string;
  issues: Issue[];
  generation?: GenerationReport;
  variables: VariableReport[];
  rules: RuleReport[];
  correlations: CorrelationReport[];
  /** The order in which the top-level variables are drawn. */
  order: string[];
  /** A few simulated records. */
  sample: JsonObject[];
  counts: { variables: number; specified: number; errors: number; warnings: number };
}

const VALUE_CAP = 200_000;
const TEXT_CAP = 200;

class Collector {
  n = 0;
  absent = 0;
  unknown = 0;
  readonly cells: Float64Array;
  readonly numbers: number[] = [];
  private seen = 0;
  readonly texts = new Map<string, number>();
  textOverflow = false;
  readonly lengths = new Map<number, number>();

  constructor(readonly plan: ValuePlan) {
    this.cells = new Float64Array(plan.cells.length);
  }

  number(x: number): void {
    if (!Number.isFinite(x)) return;
    this.seen++;
    if (this.numbers.length < VALUE_CAP) this.numbers.push(x);
    else {
      // Reservoir sampling keeps a uniform subsample when a pilot is very large.
      const j = Math.floor(Math.random() * this.seen);
      if (j < VALUE_CAP) this.numbers[j] = x;
    }
  }

  text(value: string): void {
    const count = this.texts.get(value);
    if (count !== undefined) this.texts.set(value, count + 1);
    else if (this.texts.size < TEXT_CAP) this.texts.set(value, 1);
    else this.textOverflow = true;
  }
}

class RuleCounter {
  n = 0;
  applies = 0;
}

/** Evaluate a formula over the atoms of a finished record; undefined when it has an opaque part. */
function holds(cond: Cond, truths: Uint8Array): boolean | undefined {
  switch (cond.op) {
    case 'const':
      return cond.value;
    case 'atom':
      return truths[cond.atom] === 1;
    case 'not': {
      const inner = holds(cond.arg, truths);
      return inner === undefined ? undefined : !inner;
    }
    case 'opaque':
      return undefined;
    default: {
      let count = 0;
      let unknown = false;
      for (const arg of cond.args) {
        const value = holds(arg, truths);
        if (value === undefined) unknown = true;
        else if (value) count++;
      }
      if (cond.op === 'and') return count === cond.args.length ? true : unknown ? undefined : false;
      if (cond.op === 'or') return count > 0 ? true : unknown ? undefined : false;
      return unknown ? undefined : count === 1;
    }
  }
}

class Walker {
  readonly collectors = new Map<ValuePlan, Collector>();
  readonly rules = new Map<RecordPlan, RuleCounter[]>();
  private readonly truths = new Map<RecordPlan, Uint8Array>();

  collector(plan: ValuePlan): Collector {
    let collector = this.collectors.get(plan);
    if (!collector) this.collectors.set(plan, (collector = new Collector(plan)));
    return collector;
  }

  record(plan: RecordPlan, record: JsonObject): void {
    const model = plan.model;
    for (let v = 0; v < plan.plans.length; v++) this.value(plan.plans[v]!, record[model.variables[v]!.name]);
    if (model.rules.length === 0) return;
    let truths = this.truths.get(plan);
    if (!truths) this.truths.set(plan, (truths = new Uint8Array(model.atoms.length)));
    for (const atom of model.atoms) {
      const value = record[model.variables[atom.variable]!.name];
      truths[atom.index] = atom.type === 'present' ? (value !== undefined ? 1 : 0) : value === undefined || atom.check!(value) ? 1 : 0;
    }
    let counters = this.rules.get(plan);
    if (!counters) this.rules.set(plan, (counters = model.rules.map(() => new RuleCounter())));
    for (const rule of model.rules) {
      const applies = holds(rule.condition, truths);
      if (applies === undefined) continue;
      const counter = counters[rule.index]!;
      counter.n++;
      if (applies) counter.applies++;
    }
  }

  value(plan: ValuePlan, value: Json | undefined): void {
    const collector = this.collector(plan);
    collector.n++;
    if (value === undefined) {
      collector.absent++;
      return;
    }
    const index = plan.cellOf(value);
    if (index < 0) {
      collector.unknown++;
      return;
    }
    collector.cells[index]!++;
    const cell = plan.cells[index]!;
    switch (cell.type) {
      case 'const':
        if (cell.cell.kind === 'value' && typeof cell.cell.value === 'number') collector.number(cell.cell.value);
        break;
      case 'number':
        collector.number(cell.backing ? cell.backing.decode(value as string) : (value as number));
        break;
      case 'string':
        collector.text(value as string);
        break;
      case 'array': {
        const items = value as Json[];
        collector.lengths.set(items.length, (collector.lengths.get(items.length) ?? 0) + 1);
        for (let i = 0; i < items.length; i++) {
          const element = cell.plan.prefix[i] ?? cell.plan.element;
          if (element) this.value(element, items[i]);
        }
        break;
      }
      default: {
        const object = value as JsonObject;
        if (cell.plan instanceof LookupPlan) {
          const keys = Object.keys(object);
          collector.lengths.set(keys.length, (collector.lengths.get(keys.length) ?? 0) + 1);
          for (const key of keys) this.value(cell.plan.value, object[key]);
        } else {
          this.record(cell.plan, object);
        }
      }
    }
  }
}

/** What sort of variable the substantive alternatives make it. */
export function variableTypeOf(plan: ValuePlan): VariableType {
  const kinds = new Set<string>();
  for (const cell of plan.cells) {
    if (cell.cell.kind !== 'value') continue;
    if (cell.type === 'const') kinds.add(typeof cell.cell.value === 'boolean' ? 'boolean' : 'categorical');
    else if (cell.type === 'number') kinds.add(cell.backing?.kind === 'date' ? 'date' : 'number');
    else if (cell.type === 'string') kinds.add('text');
    else if (cell.type === 'array') kinds.add('list');
    else kinds.add(cell.plan instanceof LookupPlan ? 'lookup' : 'group');
  }
  if (kinds.size === 0) return 'categorical';
  if (kinds.size === 1) return [...kinds][0] as VariableType;
  // A few substantive codes beside a range (0 = "none") are still a number.
  if (kinds.has('number') && kinds.has('categorical') && kinds.size === 2) return 'number';
  return 'mixed';
}

const percent = (p: number): string => `${Number((p * 100).toPrecision(3))}%`;

/** What the marginal asks of the numeric values: one truncated distribution per range, with its share. */
function numericParts(plan: ValuePlan, marginal: Marginal): Array<{ share: number; truncated?: Truncated; point?: number; lo: number; hi: number; integers: boolean }> {
  const parts: Array<{ share: number; truncated?: Truncated; point?: number; lo: number; hi: number; integers: boolean }> = [];
  for (const choice of marginal.choices) {
    const cell = plan.cells[choice.cell]!;
    if (cell.cell.kind !== 'value') continue;
    if (cell.type === 'const') {
      if (typeof cell.cell.value === 'number') parts.push({ share: choice.weight, point: cell.cell.value, lo: cell.cell.value, hi: cell.cell.value, integers: true });
      continue;
    }
    if (cell.type !== 'number') continue;
    if (choice.value !== undefined) {
      const x = cell.backing ? cell.backing.decode(choice.value as string) : (choice.value as number);
      parts.push({ share: choice.weight, point: x, lo: x, hi: x, integers: true });
      continue;
    }
    const set = choice.set ?? cell.set;
    const dist: Distribution | undefined = marginal.dist ?? cell.fallback;
    const integers = set.integersOnly || cell.backing !== undefined;
    // Each piece of the set separately would be exact; the hull is close enough for a picture.
    const [lo, hi] = set.hull;
    if (!dist || !Number.isFinite(lo) || !Number.isFinite(hi)) {
      if (!dist) return [];
    }
    const truncated = integers ? truncateRounded(dist!, lo, hi) : truncate(dist!, lo, hi);
    if (!(truncated.mass > 0)) continue;
    parts.push({ share: choice.weight, truncated, lo, hi, integers });
  }
  return parts;
}

function buildVariable(
  path: string,
  plan: ValuePlan,
  collector: Collector | undefined,
  note: VariableNote | undefined,
  isVariable: boolean,
  required: boolean,
  group: string | undefined,
  overrides: number,
): VariableReport {
  const model = plan.model;
  const n = collector?.n ?? 0;
  const report: VariableReport = {
    path,
    type: variableTypeOf(plan),
    isVariable,
    required,
    how: note?.how ?? (plan.source?.sequence ? 'sequence' : plan.source?.capacity !== undefined ? 'identifier' : 'schema'),
    mentioned: note !== undefined,
    specified: note?.summary ?? [],
    reads: note?.reads ?? [],
    n,
    absent: collector?.absent ?? 0,
    kinds: { value: 0, structural: 0, missing: 0 },
    levels: [],
    overridden: n > 0 ? overrides / n : 0,
    flags: [],
  };
  if (model.title !== undefined) report.title = model.title;
  if (model.description !== undefined) report.description = model.description;
  if (model.unit !== undefined) report.unit = model.unit;
  if (model.role !== undefined) report.role = model.role;
  if (group !== undefined) report.group = group;
  if (note?.missing !== undefined) report.missingSpecified = note.missing;
  if (note?.correlated) report.correlated = note.correlated;
  if (note?.count !== undefined) report.countSpecified = note.count;
  if (report.how === 'identifier' && report.specified.length === 0) report.specified = ['a different value in every record'];
  if (report.how === 'sequence' && report.specified.length === 0) report.specified = ['numbers the entries of the list in order'];
  for (const text of plan.notes) report.flags.push({ severity: 'warning', message: text });
  if (!collector || n === 0) return report;

  // Levels and kinds.
  const marginal = note?.marginal;
  const specifiedByCell = new Map<number, number>();
  const specifiedByValue = new Map<string, number>();
  let specifiedTotal = 0;
  if (marginal) {
    for (const choice of marginal.choices) {
      specifiedTotal += choice.weight;
      if (choice.value !== undefined && plan.cells[choice.cell]!.type !== 'const') specifiedByValue.set(valueKey(choice.value), choice.weight);
      else specifiedByCell.set(choice.cell, (specifiedByCell.get(choice.cell) ?? 0) + choice.weight);
    }
  }
  let covered = 0;
  for (const cell of plan.cells) {
    const count = collector.cells[cell.cell.index]!;
    report.kinds[cell.cell.kind] += count;
    if (specifiedByCell.has(cell.cell.index)) covered += count;
  }
  for (const [key, count] of collector.texts) if (specifiedByValue.has(valueKey(key))) covered += count;
  for (const cell of plan.cells) {
    if (cell.type !== 'const') continue;
    const count = collector.cells[cell.cell.index]!;
    const level: LevelReport = { value: cell.cell.value, kind: cell.cell.kind, count, share: count / n };
    if (cell.cell.label !== undefined) level.label = cell.cell.label;
    const specified = specifiedByCell.get(cell.cell.index);
    if (marginal && specifiedTotal > 0 && covered > 0) {
      if (specified !== undefined) {
        level.specified = specified / specifiedTotal;
        level.simulated = count / covered;
        level.expected = (level.specified * covered) / n;
      } else if (cell.cell.kind === 'value') {
        level.specified = 0;
        level.simulated = count / covered;
        level.expected = 0;
      }
    }
    report.levels.push(level);
  }

  // Numbers and dates.
  const numbers = plan.cells.filter((cell) => cell.type === 'number' && cell.cell.kind === 'value');
  if (numbers.length > 0 && collector.numbers.length > 0) {
    const isDate = numbers.some((cell) => cell.type === 'number' && cell.backing?.kind === 'date');
    const integers = numbers.every((cell) => cell.type === 'number' && (cell.set.integersOnly || cell.backing !== undefined));
    const sorted = Float64Array.from(collector.numbers).sort();
    const histogram = histogramOf(sorted, integers);
    const numeric: NumericReport = { ...summarize(sorted), isDate, integers, histogram };
    if (marginal && (marginal.dist || isDate) && note?.how === 'marginal') {
      const parts = numericParts(plan, marginal);
      let total = 0;
      for (const part of parts) total += part.share;
      if (parts.length > 0 && total > 0) {
        // Expected counts per bin, and the mean and spread, by walking each part's quantiles.
        const expected = new Array<number>(histogram.counts.length).fill(0);
        let mean = 0;
        let second = 0;
        const steps = 400;
        for (const part of parts) {
          const share = part.share / total;
          if (part.point !== undefined) {
            mean += share * part.point;
            second += share * part.point * part.point;
            const bin = histogram.binOf(part.point);
            if (bin >= 0) expected[bin]! += share * sorted.length;
            continue;
          }
          for (let i = 0; i < steps; i++) {
            const x = part.truncated!.quantile((i + 0.5) / steps);
            mean += (share * x) / steps;
            second += (share * x * x) / steps;
            const bin = histogram.binOf(x);
            if (bin >= 0) expected[bin]! += (share * sorted.length) / steps;
          }
        }
        numeric.expected = expected;
        if (note.distribution !== undefined && marginal.dist) {
          numeric.specified = {
            label: note.distribution,
            mean,
            sd: Math.sqrt(Math.max(second - mean * mean, 0)),
            coverage: note.coverage ?? 1,
            meanAsGiven: marginal.dist.mean,
          };
        }
      }
    }
    report.numeric = numeric;
  }

  // Free text.
  if (collector.texts.size > 0) {
    const top = [...collector.texts].sort((a, b) => b[1] - a[1]);
    report.text = { distinct: collector.texts.size, capped: collector.textOverflow, examples: top.slice(0, 8).map(([text]) => text) };
    // A short list of allowed strings reads better as levels.
    if (!collector.textOverflow && collector.texts.size <= 24) {
      let textCount = 0;
      for (const [, count] of collector.texts) textCount += count;
      if (textCount / collector.texts.size >= 3) {
        for (const [text, count] of top) {
          const level: LevelReport = { value: text, kind: 'value', count, share: count / n };
          const specified = specifiedByValue.get(valueKey(text));
          if (specified !== undefined && specifiedTotal > 0 && covered > 0) {
            level.specified = specified / specifiedTotal;
            level.simulated = count / covered;
            level.expected = (level.specified * covered) / n;
          }
          report.levels.push(level);
        }
      }
    }
  }

  // List and lookup sizes.
  if (collector.lengths.size > 0) {
    const counts = [...collector.lengths].sort((a, b) => a[0] - b[0]);
    let total = 0;
    let sum = 0;
    for (const [size, count] of counts) {
      total += count;
      sum += size * count;
    }
    report.length = { counts, mean: sum / total, min: counts[0]![0], max: counts[counts.length - 1]![0] };
  }

  // Missing values.
  const applicable = report.kinds.value + report.kinds.missing;
  if (plan.masker || report.kinds.missing > 0) {
    const missing: { simulated: number; specified?: number } = { simulated: applicable > 0 ? report.kinds.missing / applicable : 0 };
    if (note?.missingRate !== undefined) missing.specified = note.missingRate;
    report.missing = missing;
  }

  // Automatic remarks.
  const flags = report.flags;
  if (marginal && covered > 0) {
    let worst: LevelReport | undefined;
    let gap = 0;
    for (const level of report.levels) {
      if (level.specified === undefined || level.simulated === undefined) continue;
      const se = Math.sqrt(Math.max(level.specified * (1 - level.specified), 1e-6) / covered);
      const difference = Math.abs(level.simulated - level.specified);
      if (difference > Math.max(0.03, 4 * se) && difference > gap) {
        gap = difference;
        worst = level;
      }
    }
    if (worst) {
      flags.push({
        severity: 'warning',
        message: `Simulated shares differ from the specification (${JSON.stringify(worst.value)}: asked ${percent(worst.specified!)}, got ${percent(worst.simulated!)}). A rule of the schema restricts this variable for some records, so the remaining levels take up the difference.`,
      });
    }
  }
  const specifiedNumeric = report.numeric?.specified;
  if (report.numeric && specifiedNumeric) {
    const numeric = report.numeric;
    if (specifiedNumeric.coverage < 0.95) {
      flags.push({
        severity: specifiedNumeric.coverage < 0.5 ? 'warning' : 'info',
        message: `${percent(1 - specifiedNumeric.coverage)} of the specified distribution (${specifiedNumeric.label}) lies outside the values the schema allows; it is cut to the allowed range, which moves the mean from ${format(specifiedNumeric.meanAsGiven, numeric.isDate)} to about ${format(specifiedNumeric.mean, numeric.isDate)}.`,
      });
    }
    const se = specifiedNumeric.sd / Math.sqrt(Math.max(numeric.n, 1));
    const difference = Math.abs(numeric.mean - specifiedNumeric.mean);
    if (difference > 4 * se && difference > 0.1 * Math.max(specifiedNumeric.sd, 1e-9)) {
      flags.push({
        severity: 'warning',
        message: `The simulated mean (${format(numeric.mean, numeric.isDate)}) differs from the specified one (${format(specifiedNumeric.mean, numeric.isDate)}). A rule of the schema, a correlation or forward checking restricts this variable for some records.`,
      });
    }
  }
  if (report.missing?.specified !== undefined && applicable > 0) {
    const { specified, simulated } = report.missing;
    const se = Math.sqrt(Math.max(specified * (1 - specified), 1e-6) / applicable);
    if (Math.abs(simulated - specified) > Math.max(0.02, 4 * se)) {
      // A derived value is recomputed from the data as reported: it has more missing values than its own rate by design.
      const because =
        report.how === 'formula' && simulated > specified
          ? 'A value computed by a formula is also missing wherever one of its inputs is.'
          : 'Rules of the schema decide some of them (a value that a rule requires cannot go missing; a missing gate can leave a dependent question unanswerable).';
      flags.push({
        severity: 'warning',
        message: `${percent(simulated)} of applicable values are missing, against the ${percent(specified)} asked for. ${because}`,
      });
    }
  }
  if (report.overridden > 0 && report.how !== 'schema' && report.kinds.value === 0) {
    flags.push({ severity: 'warning', message: 'No substantive value was simulated: in every record a rule of the schema decided the value. Check the variables that gate this one.' });
  }
  return report;
}

function format(value: number, isDate: boolean): string {
  if (isDate) return new Date(Math.round(value) * 86_400_000).toISOString().slice(0, 10);
  return String(Number(value.toPrecision(4)));
}

function top(map: Map<string, number>, limit = 12): Array<[string, number]> {
  return [...map].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

/**
 * How far past the pilot records are drawn to see whether a table whose rows must differ runs
 * out of rows before the intended run is complete. Beyond it the check cannot tell.
 */
const DISTINCT_ROWS_PROBE = 100_000;

/** Run the pilot and assemble the report for a simulator that was built. */
export function buildReport(simulator: Simulator, options: CheckOptions = {}): CheckReport {
  const { engine, model } = simulator;
  const registry = simulator.applied.registry;
  const notes = simulator.applied.notes;
  const issues: Issue[] = [...simulator.issues];
  for (const warning of model.warnings) issues.push({ severity: 'warning', code: 'schema', path: '', message: warning });

  // The run that counts: the one that is planned, else the specification's, else the default.
  // What simulate() would refuse for it is an error here too, in the same words.
  const specRecords = simulator.spec.records;
  const ownRecords = typeof specRecords === 'number' && Number.isInteger(specRecords) && specRecords >= 0 ? specRecords : undefined;
  const intended = options.planned ?? ownRecords ?? (specRecords === undefined ? simulator.defaultRecords : undefined);
  let feasible = true;
  if (intended !== undefined) {
    try {
      simulator.checkCount(intended);
    } catch (error) {
      if (!(error instanceof SchemaSimError)) throw error;
      feasible = false;
      // At "records" when the number is the specification's own.
      const fromSpec = ownRecords !== undefined && (options.planned === undefined || options.planned === ownRecords);
      issues.push({ severity: 'error', code: error.code, path: fromSpec ? 'records' : '', message: error.message });
    }
  }

  // The pilot is as large as asked, or as large as the table can be.
  const wanted = options.records ?? 2000;
  const count = Math.max(Math.min(wanted, model.maxItems, engine.capacity), 0);
  const total = Math.max(count, feasible && intended !== undefined ? intended : 0);
  const walker = new Walker();
  const diagnostics = new Diagnostics();
  const sample: JsonObject[] = [];
  const keep = options.sample ?? 5;
  let failure: string | undefined;
  let done = 0;
  const started = performance.now();
  const hasErrors = issues.some((issue) => issue.severity === 'error');
  // What the schema requires of the table as a whole. The run makes the pilot's records, record
  // for record, so a pilot that reaches the size of the run tells whether its table passes.
  const tableCheck = model.tableCheck;
  const table = tableCheck?.start(0);
  let runTally = table !== undefined && feasible && intended === 0 ? table.tally() : undefined;
  try {
    for (; done < count; done++) {
      const record = simulator.pilotRecord(done, total, diagnostics);
      if (sample.length < keep) sample.push(record);
      walker.record(engine.root, record);
      if (table !== undefined) {
        table.add(record);
        if (feasible && done + 1 === intended) runTally = table.tally();
      }
    }
  } catch (error) {
    // A table whose rows must differ can run out of rows: that ends the pilot, and it is an
    // error only when the intended run needs more of them than there are.
    const exhausted = error instanceof SchemaSimError && isObject(error.details) && typeof error.details.distinctRecords === 'number';
    if (!exhausted || !feasible || intended === undefined || done < intended) {
      // Anything else that stops the pilot would stop the simulation: it is reported, never thrown.
      failure = asSchemaSimError(error, 'generation', `Record ${done} could not be simulated`).message;
      issues.push({ severity: 'error', code: 'generation', path: '', message: failure });
    }
  }
  const milliseconds = performance.now() - started;

  if (failure === undefined && tableCheck !== undefined && table !== undefined) {
    if (runTally !== undefined) {
      try {
        simulator.settleTable([runTally]);
      } catch (error) {
        failure = asSchemaSimError(error, 'generation', 'The table could not be checked').message;
        issues.push({ severity: 'error', code: 'table', path: '', message: failure });
      }
    } else if (done > 0) {
      // A pilot shorter than the run: a hint, since more records can still meet what the table needs, or fail it.
      const reasons = tableCheck.settle(table.tally(), 3);
      if (reasons.length > 0) {
        issues.push({
          severity: 'warning',
          code: 'table',
          path: '',
          message: `Taken as a table, the ${done} records of the pilot fail what the schema requires of the table as a whole: ${reasons.map((reason) => `${reason.instancePath === '' ? '' : `${reason.instancePath}: `}${reason.message}`).join('; ')}. ${intended === undefined ? 'The simulated table' : `The table of ${intended} records`} is checked once it is complete, and rejected if it fails.`,
        });
      }
    }
  }

  // Rows that must differ can also run out after the pilot has ended. Only drawing on to the
  // size of the intended run tells whether it can be had; those records are not looked at.
  if (failure === undefined && feasible && intended !== undefined && done === count && intended > count && simulator.comparesRows(total)) {
    const unseen = new Diagnostics();
    const end = Math.min(intended, DISTINCT_ROWS_PROBE);
    let next = count;
    try {
      for (; next < end; next++) simulator.pilotRecord(next, total, unseen);
    } catch (error) {
      failure = asSchemaSimError(error, 'generation', `Record ${next} could not be simulated`).message;
      issues.push({ severity: 'error', code: 'generation', path: '', message: failure });
    }
  }

  // Variables, in schema order with nested ones after their container.
  const variables: VariableReport[] = [];
  for (const target of registry.targets.values()) {
    const variable = target.isVariable ? target.scope.model.variables[target.owner]! : undefined;
    if (variable?.forbidden) continue;
    variables.push(
      buildVariable(
        target.path,
        target.plan,
        walker.collectors.get(target.plan),
        notes.get(target.path),
        target.isVariable,
        variable?.required ?? true,
        variable?.group,
        diagnostics.overrides.get(target.path) ?? 0,
      ),
    );
  }
  // Calibrated models: the overall figure asked for, next to what came out.
  for (const report of variables) {
    const calibrated = notes.get(report.path)?.calibrated;
    if (!calibrated) continue;
    let simulated = Number.NaN;
    if (calibrated.event !== undefined) {
      const key = valueKey(calibrated.event);
      const level = report.levels.find((item) => valueKey(item.value) === key);
      if (level && report.kinds.value > 0) simulated = level.count / report.kinds.value;
    } else if (report.numeric) simulated = report.numeric.mean;
    if (Number.isNaN(simulated)) continue;
    report.calibrated = { describe: calibrated.describe, target: calibrated.target, simulated };
    const basis = calibrated.event !== undefined ? report.kinds.value : report.numeric!.n;
    const se = calibrated.event !== undefined ? Math.sqrt((calibrated.target * (1 - calibrated.target)) / Math.max(basis, 1)) : report.numeric!.sd / Math.sqrt(Math.max(basis, 1));
    if (Math.abs(simulated - calibrated.target) > 4 * se + 1e-9) {
      report.flags.push({
        severity: 'warning',
        message: `The model was fitted to ${calibrated.describe}, but the pilot gives ${calibrated.event !== undefined ? percent(simulated) : format(simulated, false)}. A rule of the schema or the range it allows decides some values.`,
      });
    }
  }

  // Rules.
  const rules: RuleReport[] = [];
  for (const record of engine.allRecordPlans()) {
    const counters = walker.rules.get(record);
    for (const rule of record.model.rules) {
      const counter = counters?.[rule.index];
      const item: RuleReport = {
        record: record.model.path,
        index: rule.index,
        type: rule.type,
        gates: rule.gates.map((v) => record.model.variables[v]!.path),
        targets: rule.targets.map((v) => record.model.variables[v]!.path),
        n: counter?.n ?? 0,
        applies: counter && counter.n > 0 ? counter.applies / counter.n : 0,
      };
      if (rule.comment !== undefined) item.comment = rule.comment;
      rules.push(item);
    }
  }

  // Correlations: what each block asks, pair by pair, against the pilot.
  const correlations: CorrelationReport[] = [];
  const spec = simulator.spec;
  if (Array.isArray(spec.correlations) && done > 2) {
    const columns = new Map<string, Float64Array>();
    const column = (path: string): Float64Array | undefined => {
      let values = columns.get(path);
      if (values) return values;
      const target = registry.targets.get(path);
      if (!target || !target.isVariable || target.scope !== engine.root) return undefined;
      values = new Float64Array(done);
      columns.set(path, values);
      return values;
    };
    const pairs: Array<[string, string, number, string]> = [];
    for (const block of spec.correlations) {
      const method = block?.method ?? 'spearman';
      if (Array.isArray(block?.pairs)) {
        for (const pair of block.pairs) if (Array.isArray(pair) && pair.length === 3) pairs.push([pair[0], pair[1], pair[2], method]);
      } else if (Array.isArray(block?.variables) && Array.isArray(block.matrix)) {
        for (let i = 0; i < block.variables.length; i++) {
          for (let j = i + 1; j < block.variables.length; j++) {
            const r = block.matrix[i]?.[j];
            if (typeof r === 'number') pairs.push([block.variables[i]!, block.variables[j]!, r, method]);
          }
        }
      }
    }
    const needed = new Set<string>();
    for (const [a, b] of pairs) {
      if (column(a) && column(b)) {
        needed.add(a);
        needed.add(b);
      }
    }
    if (needed.size > 0) {
      // A second pass over the same records (they are reproducible) fills the columns.
      const scratch = new Diagnostics();
      const readers = [...needed].map((path) => {
        const target = registry.targets.get(path)!;
        return { values: columns.get(path)!, plan: target.plan, name: target.scope.model.variables[target.owner]!.name };
      });
      try {
        for (let i = 0; i < done; i++) {
          const record = engine.record(i, scratch, { validate: false });
          for (const reader of readers) reader.values[i] = reader.plan.numeric(record[reader.name]);
        }
        for (const [a, b, specified, method] of pairs) {
          const x = columns.get(a);
          const y = columns.get(b);
          if (!x || !y) continue;
          const result = spearman(x, y);
          if (result.n < 3) continue;
          correlations.push({ a, b, method, specified, simulated: result.rho, n: result.n });
        }
      } catch {
        // The pilot made these records once already; if they cannot be made again there is nothing to compare.
      }
    }
  }
  for (const item of correlations) {
    // Compare on the rank scale whatever scale the user gave.
    const expected = item.method === 'pearson' ? item.specified : item.method === 'kendall' ? Math.sin((Math.PI * item.specified) / 2) : item.specified;
    void spearmanToPearson;
    if (Math.abs(item.simulated - expected) > Math.max(0.08, 4 / Math.sqrt(Math.max(item.n, 4)))) {
      const report = variables.find((variable) => variable.path === item.a);
      report?.flags.push({
        severity: 'warning',
        message: `The correlation with ${item.b} came out as ${item.simulated.toFixed(2)} (Spearman) against ${item.specified} asked for. Coded or heavily tied values, rules of the schema and models that set a variable's distribution record by record all weaken a correlation.`,
      });
    }
  }

  const generation: GenerationReport = {
    records: done,
    seed: simulator.seed,
    milliseconds,
    recordsPerSecond: milliseconds > 0 ? (done / milliseconds) * 1000 : 0,
    attempts: diagnostics.attempts,
    retries: diagnostics.retries,
    retried: diagnostics.retried,
    deadEnds: top(diagnostics.deadEnds),
    outOfRange: top(diagnostics.outOfRange).map(([path, n]) => ({ path, count: n, example: diagnostics.outOfRangeExamples.get(path) ?? null })),
    unmasked: top(diagnostics.unmasked),
    duplicateRows: diagnostics.duplicateRows,
  };
  if (failure !== undefined) generation.failure = failure;
  // No estimate for a run that cannot be made.
  if (options.planned !== undefined && feasible && failure === undefined && generation.recordsPerSecond > 0) {
    generation.planned = options.planned;
    generation.plannedSeconds = options.planned / generation.recordsPerSecond;
  }
  if (done > 0 && diagnostics.retried / done > 0.05) {
    issues.push({
      severity: 'warning',
      code: 'retries',
      path: '',
      message: `${percent(diagnostics.retried / done)} of records needed more than one attempt (${generation.deadEnds.map(([path, n]) => `${path}: ${n}`).join(', ') || 'see the details'}). The data are still valid, but generation is slower and the retried records are not a random subset.`,
      hint: 'A variable was left without an allowed value after others were drawn; look for specified values that contradict a rule.',
    });
  }
  for (const item of generation.outOfRange) {
    issues.push({
      severity: 'warning',
      code: 'formula-out-of-range',
      path: `variables.${item.path}`,
      message: `The formula for ${item.path} gave a value the schema does not allow in ${item.count} of ${diagnostics.attempts} attempts (for example ${JSON.stringify(item.example)}); those records were drawn again, which shifts the distribution of its inputs.`,
      hint: 'Keep the inputs in a range where the result is allowed, or clamp the formula with min() and max().',
    });
  }

  const order: string[] = [];
  for (const node of engine.root.order) {
    const plan = engine.root.plans[node];
    if (plan) order.push(plan.model.path);
    else {
      const latent = engine.root.latents[node - engine.root.plans.length];
      if (!latent?.internal) order.push(`(${latent?.name ?? 'latent'})`);
    }
  }
  const report: CheckReport = {
    ok: !hasErrors && failure === undefined,
    issues,
    generation,
    variables,
    rules,
    correlations,
    order,
    sample,
    counts: {
      variables: variables.length,
      specified: variables.filter((variable) => variable.mentioned).length,
      errors: issues.filter((issue) => issue.severity === 'error').length,
      warnings: issues.filter((issue) => issue.severity === 'warning').length + variables.reduce((sum, variable) => sum + variable.flags.filter((flag) => flag.severity === 'warning').length, 0),
    },
  };
  if (model.title !== undefined) report.title = model.title;
  if (model.description !== undefined) report.description = model.description;
  if (typeof spec.description === 'string') report.specDescription = spec.description;
  return report;
}

/**
 * Check a specification against a schema: list what is wrong with it and, when it can be
 * simulated at all, simulate a pilot sample and compare it with what was asked. Never throws,
 * whatever the specification or the schema: the problems are in the report, and `ok` is false
 * whenever simulating with the same options would throw.
 */
export function check(options: SimulatorOptions & CheckOptions): CheckReport {
  const { records, sample, planned, ...rest } = options;
  const checkOptions: CheckOptions = {};
  if (records !== undefined) checkOptions.records = records;
  if (sample !== undefined) checkOptions.sample = sample;
  if (planned !== undefined) checkOptions.planned = planned;
  // Whatever goes wrong, with the schema, the specification or anything they lead to, is an
  // error of the report: this is the function to call on input that is not trusted.
  const failed = (error: unknown, doing: string): CheckReport => {
    const known = asSchemaSimError(error, 'spec', doing);
    // An error that lists its problems is reported problem by problem, as it would be thrown.
    const details = known.details as { issues?: unknown } | null | undefined;
    const listed = Array.isArray(details?.issues) ? (details.issues as Issue[]) : [];
    const issues: Issue[] = listed.some((issue) => issue.severity === 'error') ? listed : [{ severity: 'error', code: known.code, path: '', message: known.message }];
    const count = (severity: Issue['severity']): number => issues.filter((issue) => issue.severity === severity).length;
    return { ok: false, issues, variables: [], rules: [], correlations: [], order: [], sample: [], counts: { variables: 0, specified: 0, errors: count('error'), warnings: count('warning') } };
  };
  let simulator: Simulator;
  try {
    simulator = new Simulator({ ...rest, lenient: true });
  } catch (error) {
    return failed(error, 'The specification could not be checked');
  }
  try {
    return buildReport(simulator, checkOptions);
  } catch (error) {
    return failed(error, 'The report of the check could not be made');
  }
}

export type { Choice };
