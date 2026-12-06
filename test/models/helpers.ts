/**
 * Shared helpers for the tests of the specification layer (test/models): small schemas in the
 * house style, simulation and independent validation, and the handful of estimators a
 * biostatistician would reach for to find a specified effect again in simulated data
 * (stratified odds ratios, least squares, logistic / Poisson / Cox regression by Newton's method).
 *
 * Statistical claims are checked against a standard error that is derived from theory (or from
 * the fitted model's information matrix): a deviation of more than `Z` standard errors fails.
 */
import { Ajv2020 } from 'ajv/dist/2020.js';
import { expect } from 'vitest';
import { SchemaSimError, check, createSimulator } from '../../src/index.js';
import type { CheckReport, Issue, Json, JsonObject, SimulationSpec, Simulator, SimulatorOptions } from '../../src/index.js';

export { SchemaSimError, check, createSimulator };
export type { CheckReport, Issue, Json, JsonObject, SimulationSpec, Simulator };
export type Schema = Record<string, unknown>;
export type Row = JsonObject;

export const DRAFT = 'https://json-schema.org/draft/2020-12/schema';

/** Deviations beyond this many standard errors fail a statistical assertion. */
export const Z = 4.5;

// ---------------------------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------------------------

/** Special codes in the house style. */
export const NOT_APPLICABLE = { const: -666, title: 'Not applicable (skipped by design)', 'x-value-kind': 'sentinel' };
export const DONT_KNOW = { const: -888, title: "Don't know", 'x-value-kind': 'sentinel' };
export const REFUSED = { const: -999, title: 'Refused', 'x-value-kind': 'sentinel' };
export const NOT_RECORDED = { const: -555, title: 'Not recorded', 'x-value-kind': 'sentinel' };

export const NA = -666;
export const DK = -888;
export const RF = -999;
export const NR = -555;

/** A coded variable: `{ 1: 'Never', 2: 'Former' }` plus any special codes. */
export function coded(levels: Record<string, string>, ...codes: object[]): Schema {
  const oneOf: object[] = Object.entries(levels).map(([key, title]) => {
    const value: Json = key === 'true' ? true : key === 'false' ? false : key.trim() !== '' && Number.isFinite(Number(key)) ? Number(key) : key;
    return { const: value, title };
  });
  return { oneOf: [...oneOf, ...codes] };
}

/** 0 = No, 1 = Yes, plus any special codes. */
export function yesNo(...codes: object[]): Schema {
  return coded({ 0: 'No', 1: 'Yes' }, ...codes);
}

/** A whole-number measure, with any special codes beside it. */
export function integer(minimum: number, maximum: number, ...codes: object[]): Schema {
  const range = { type: 'integer', minimum, maximum };
  return codes.length > 0 ? { anyOf: [range, ...codes] } : range;
}

/** A continuous measure, with any special codes beside it. */
export function measure(minimum: number, maximum: number, ...codes: object[]): Schema {
  const range = { type: 'number', minimum, maximum };
  return codes.length > 0 ? { anyOf: [range, ...codes] } : range;
}

export interface RecordOptions {
  /** Properties that are not required. */
  optional?: string[];
  /** Entries of the record's `allOf` (skip patterns as `if`/`then`). */
  rules?: object[];
}

/** One record: every property required unless listed as optional, no others allowed. */
export function record(properties: Record<string, object>, options: RecordOptions = {}): Schema {
  const optional = new Set(options.optional ?? []);
  const schema: Schema = {
    type: 'object',
    properties,
    required: Object.keys(properties).filter((name) => !optional.has(name)),
    additionalProperties: false,
  };
  if (options.rules && options.rules.length > 0) schema.allOf = options.rules;
  return schema;
}

/** A table: an array of records. */
export function table(properties: Record<string, object>, options: RecordOptions = {}): Schema {
  return { $schema: DRAFT, type: 'array', items: record(properties, options) };
}

/** A list of records (visits, pregnancies…). */
export function list(properties: Record<string, object>, options: RecordOptions & { minItems?: number; maxItems?: number } = {}): Schema {
  const { minItems, maxItems, ...rest } = options;
  const schema: Schema = { type: 'array', items: record(properties, rest) };
  if (minItems !== undefined) schema.minItems = minItems;
  if (maxItems !== undefined) schema.maxItems = maxItems;
  return schema;
}

/**
 * A skip pattern in the canonical pair: when `gate` is one of `skipped`, `target` holds `code`
 * (the skip rule); when it is one of `asked`, `target` never holds `code` (applicability).
 */
export function skip(gate: string, skipped: Json[], asked: Json[], target: string, code: Json = NA): object[] {
  return [
    { if: { required: [gate], properties: { [gate]: { enum: skipped } } }, then: { properties: { [target]: { const: code } } } },
    { if: { required: [gate], properties: { [gate]: { enum: asked } } }, then: { properties: { [target]: { not: { const: code } } } } },
  ];
}

// ---------------------------------------------------------------------------------------------
// Simulating and validating
// ---------------------------------------------------------------------------------------------

export function documents(schema: Schema): Array<{ uri: string; schema: Schema }> {
  return [{ uri: 'toy.schema.json', schema }];
}

export function simulator(schema: Schema, spec: SimulationSpec = {}, seed: number | string = 20240611, options: Partial<SimulatorOptions> = {}): Simulator {
  return createSimulator({ schemas: documents(schema), spec, seed, ...options });
}

/** Simulate `n` records. */
export function draw(schema: Schema, spec: SimulationSpec, n: number, seed: number | string = 20240611, options: Partial<SimulatorOptions> = {}): Row[] {
  return simulator(schema, spec, seed, options).records(n);
}

const validators = new WeakMap<Schema, (data: unknown) => boolean>();

/** Every record is valid against the schema — judged by Ajv, not by the library's own validator. */
export function expectValid(schema: Schema, rows: Row[]): void {
  let validate = validators.get(schema);
  if (!validate) {
    const ajv = new Ajv2020({ strict: false, allErrors: false });
    const compiled = ajv.compile(schema);
    validate = (data) => {
      const ok = compiled(data);
      if (!ok) lastErrors = JSON.stringify(compiled.errors?.slice(0, 3));
      return ok;
    };
    validators.set(schema, validate);
  }
  const ok = validate(rows);
  if (!ok) expect.fail(`Simulated records are not valid against the schema: ${lastErrors}`);
}
let lastErrors = '';

// ---------------------------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------------------------

/** The issues `check()` reports for a specification (a small pilot: only the static half matters). */
export function issuesOf(schema: Schema, spec: SimulationSpec, records = 20): Issue[] {
  return check({ schemas: documents(schema), spec, records, seed: 1 }).issues;
}

export const errorsOf = (issues: Issue[]): Issue[] => issues.filter((issue) => issue.severity === 'error');
export const warningsOf = (issues: Issue[]): Issue[] => issues.filter((issue) => issue.severity === 'warning');
export const codesOf = (issues: Issue[]): string[] => issues.map((issue) => issue.code);

/** The error `createSimulator` throws for a faulty specification. Fails when it does not throw. */
export function thrownBy(schema: Schema, spec: SimulationSpec): SchemaSimError {
  try {
    createSimulator({ schemas: documents(schema), spec, seed: 1 });
  } catch (error) {
    if (error instanceof SchemaSimError) return error;
    throw error;
  }
  return expect.fail('The specification was accepted, but an error was expected.');
}

/**
 * A faulty specification, as the contract describes it: `createSimulator` throws a
 * `SchemaSimError` with code `spec` whose `details.issues` hold an error with the given code
 * (at a path that contains `at`), and `check()` reports the same error instead of throwing.
 */
export function expectSpecError(schema: Schema, spec: SimulationSpec, code: string, at = ''): void {
  const error = thrownBy(schema, spec);
  expect(error.code, error.message).toBe('spec');
  const details = error.details as { issues?: Issue[] } | undefined;
  const thrown = errorsOf(details?.issues ?? []);
  const describeIssues = (issues: Issue[]): string => issues.map((issue) => `${issue.code} at ${issue.path || '(no path)'}`).join('; ') || 'none';
  expect(
    thrown.some((issue) => issue.code === code && issue.path.includes(at)),
    `details.issues should hold an error "${code}"${at ? ` at …${at}…` : ''}; it holds: ${describeIssues(thrown)}`,
  ).toBe(true);
  const report = check({ schemas: documents(schema), spec, records: 10, seed: 1 });
  expect(report.ok).toBe(false);
  const reported = errorsOf(report.issues);
  expect(
    reported.some((issue) => issue.code === code && issue.path.includes(at)),
    `check() should report an error "${code}"${at ? ` at …${at}…` : ''}; it reports: ${describeIssues(reported)}`,
  ).toBe(true);
}

/** A specification that works but earns a warning with the given code (at a path containing `at`). */
export function expectSpecWarning(schema: Schema, spec: SimulationSpec, code: string, at = ''): Issue {
  const sim = createSimulator({ schemas: documents(schema), spec, seed: 1 });
  const found = sim.issues.find((issue) => issue.severity === 'warning' && issue.code === code && issue.path.includes(at));
  if (!found) {
    return expect.fail(`Expected a warning "${code}"${at ? ` at …${at}…` : ''}; got: ${sim.issues.map((issue) => `${issue.severity} ${issue.code} at ${issue.path}`).join('; ') || 'no issues'}`);
  }
  const report = check({ schemas: documents(schema), spec, records: 10, seed: 1 });
  expect(report.issues.some((issue) => issue.severity === 'warning' && issue.code === code && issue.path.includes(at))).toBe(true);
  return found;
}

/** A specification that is wrong on purpose, which the type checker would otherwise refuse before the library can. */
export function faulty(spec: unknown): SimulationSpec {
  return spec as SimulationSpec;
}

/**
 * A faulty specification whose error code the contract does not pin down: `createSimulator`
 * throws a `SchemaSimError` with code `spec`, and both it and `check()` name an error at a path
 * that contains `at`.
 */
export function expectRejected(schema: Schema, spec: SimulationSpec, at: string): void {
  const error = thrownBy(schema, spec);
  expect(error.code, error.message).toBe('spec');
  const details = error.details as { issues?: Issue[] } | undefined;
  const thrown = errorsOf(details?.issues ?? []);
  expect(thrown.some((issue) => issue.path.includes(at)), `details.issues should hold an error at …${at}…; it holds: ${listIssues(thrown)}`).toBe(true);
  const report = check({ schemas: documents(schema), spec, records: 10, seed: 1 });
  expect(report.ok).toBe(false);
  const reported = errorsOf(report.issues);
  expect(reported.some((issue) => issue.path.includes(at)), `check() should report an error at …${at}…; it reports: ${listIssues(reported)}`).toBe(true);
}

export function listIssues(issues: Issue[]): string {
  return issues.map((issue) => `${issue.severity} ${issue.code} at ${issue.path || '(no path)'}`).join('; ') || 'none';
}

/** A specification without errors or warnings. */
export function expectNoIssues(schema: Schema, spec: SimulationSpec): void {
  const issues = createSimulator({ schemas: documents(schema), spec, seed: 1 }).issues.filter((issue) => issue.severity !== 'info');
  expect(issues.map((issue) => `${issue.severity} ${issue.code} at ${issue.path}: ${issue.message}`)).toEqual([]);
}

// ---------------------------------------------------------------------------------------------
// Reading simulated records
// ---------------------------------------------------------------------------------------------

/** The value of a field as a number (fails the test when it is not one). */
export function num(row: Row, name: string): number {
  const value = row[name];
  if (typeof value !== 'number') return expect.fail(`${name} should be a number, got ${JSON.stringify(value)}`);
  return value;
}

export function column(rows: Row[], name: string): number[] {
  return rows.map((row) => num(row, name));
}

/** The entries of a list of records, each with the record that holds it and its position (from 0). */
export function entries(rows: Row[], name: string): Array<{ entry: Row; parent: Row; position: number; length: number }> {
  const out: Array<{ entry: Row; parent: Row; position: number; length: number }> = [];
  for (const parent of rows) {
    const items = parent[name];
    if (!Array.isArray(items)) return expect.fail(`${name} should be a list, got ${JSON.stringify(items)}`);
    items.forEach((entry, position) => out.push({ entry: entry as Row, parent, position, length: items.length }));
  }
  return out;
}

export function listOf(row: Row, name: string): Json[] {
  const items = row[name];
  if (!Array.isArray(items)) return expect.fail(`${name} should be a list, got ${JSON.stringify(items)}`);
  return items;
}

/** The same records simulated twice with one seed: as reported (with missing data) and complete. */
export function reportedAndComplete(schema: Schema, spec: SimulationSpec, n: number, seed: number | string = 20240611): Array<{ reported: Row; complete: Row }> {
  const { missing: _missing, ...withoutMissing } = spec;
  const reported = draw(schema, spec, n, seed);
  const complete = draw(schema, withoutMissing, n, seed);
  return reported.map((row, i) => ({ reported: row, complete: complete[i]! }));
}

/** A date as a day number. */
export function dayNumber(iso: Json | undefined): number {
  if (typeof iso !== 'string') return expect.fail(`expected an ISO date, got ${JSON.stringify(iso)}`);
  const time = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(time)) return expect.fail(`expected an ISO date, got ${JSON.stringify(iso)}`);
  return time / 86_400_000;
}

/** Do the numbers never fall from one to the next? */
export function rises(xs: number[]): boolean {
  for (let i = 1; i < xs.length; i++) if (xs[i]! < xs[i - 1]!) return false;
  return true;
}

/** How often each value occurs. */
export function tally(values: Json[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = JSON.stringify(value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

// ---------------------------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------------------------

export const logit = (p: number): number => Math.log(p / (1 - p));
export const expit = (x: number): number => 1 / (1 + Math.exp(-x));

export function sum(xs: number[]): number {
  let total = 0;
  for (const x of xs) total += x;
  return total;
}

export function mean(xs: number[]): number {
  return sum(xs) / xs.length;
}

/** Sample variance (divisor n − 1). */
export function variance(xs: number[]): number {
  const m = mean(xs);
  let ss = 0;
  for (const x of xs) ss += (x - m) ** 2;
  return ss / (xs.length - 1);
}

export const sd = (xs: number[]): number => Math.sqrt(variance(xs));

/** Standard error of the sample variance by the large-sample formula sqrt((m4 − s⁴) / n). */
export function varianceSe(xs: number[]): number {
  const m = mean(xs);
  const s2 = variance(xs);
  let m4 = 0;
  for (const x of xs) m4 += (x - m) ** 4;
  m4 /= xs.length;
  return Math.sqrt((m4 - s2 * s2) / xs.length);
}

export function covariance(xs: number[], ys: number[]): number {
  const mx = mean(xs);
  const my = mean(ys);
  let s = 0;
  for (let i = 0; i < xs.length; i++) s += (xs[i]! - mx) * (ys[i]! - my);
  return s / (xs.length - 1);
}

export function correlation(xs: number[], ys: number[]): number {
  return covariance(xs, ys) / Math.sqrt(variance(xs) * variance(ys));
}

/** Empirical quantile (type 7). */
export function quantile(xs: number[], p: number): number {
  const sorted = [...xs].sort((a, b) => a - b);
  const h = (sorted.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo]! + (h - lo) * (sorted[hi]! - sorted[lo]!);
}

/** Fail unless `actual` is within `z` standard errors of `expected`. */
export function expectWithin(actual: number, expected: number, se: number, what: string, z = Z): void {
  if (!Number.isFinite(actual) || !Number.isFinite(se) || !(se > 0)) {
    expect.fail(`${what}: cannot compare (estimate ${actual}, standard error ${se})`);
  }
  const deviation = Math.abs(actual - expected) / se;
  if (!(deviation <= z)) {
    expect.fail(`${what}: simulated ${Number(actual.toPrecision(5))}, specified ${Number(expected.toPrecision(5))} — ${deviation.toFixed(1)} standard errors apart (SE ${Number(se.toPrecision(3))})`);
  }
}

/** A share of records with its count; `expectShare` compares it with a probability using the binomial standard error. */
export function share<T>(items: T[], test: (item: T) => boolean): { p: number; n: number; k: number } {
  let k = 0;
  for (const item of items) if (test(item)) k++;
  return { p: k / items.length, n: items.length, k };
}

export function expectShare<T>(items: T[], test: (item: T) => boolean, expected: number, what: string, z = Z): void {
  const observed = share(items, test);
  if (observed.n < 100) expect.fail(`${what}: only ${observed.n} records to judge by`);
  expectWithin(observed.p, expected, Math.sqrt((expected * (1 - expected)) / observed.n), what, z);
}

/** Mean of a sample against an expected value, with the standard error taken from the sample's own spread (or a given sd). */
export function expectMean(xs: number[], expected: number, what: string, knownSd?: number, z = Z): void {
  if (xs.length < 100) expect.fail(`${what}: only ${xs.length} values to judge by`);
  expectWithin(mean(xs), expected, (knownSd ?? sd(xs)) / Math.sqrt(xs.length), what, z);
}

/**
 * Mean over the members of clusters (entries of each person's list), with a standard error that
 * allows the members of a cluster to hang together (ratio estimator, linearised).
 */
export function clusterMean(clusters: number[][]): { estimate: number; se: number; members: number } {
  let total = 0;
  let members = 0;
  for (const cluster of clusters) {
    members += cluster.length;
    for (const x of cluster) total += x;
  }
  const estimate = total / members;
  let ss = 0;
  let used = 0;
  for (const cluster of clusters) {
    if (cluster.length === 0) continue;
    used++;
    let residual = 0;
    for (const x of cluster) residual += x - estimate;
    ss += residual * residual;
  }
  return { estimate, se: (Math.sqrt(ss) / members) * Math.sqrt(used / (used - 1)), members };
}

export function expectClusterMean(clusters: number[][], expected: number, what: string, z = Z): void {
  const { estimate, se, members } = clusterMean(clusters);
  if (members < 100) expect.fail(`${what}: only ${members} values to judge by`);
  expectWithin(estimate, expected, se, what, z);
}

/** Log odds ratio from a 2×2 table with its standard error (Woolf): rows exposed/unexposed, columns event/no event. */
export function logOddsRatio(exposedEvents: number, exposedOthers: number, referenceEvents: number, referenceOthers: number): { estimate: number; se: number } {
  return {
    estimate: Math.log((exposedEvents * referenceOthers) / (exposedOthers * referenceEvents)),
    se: Math.sqrt(1 / exposedEvents + 1 / exposedOthers + 1 / referenceEvents + 1 / referenceOthers),
  };
}

/** The log odds ratio of `event` for `exposed` against `reference` records. */
export function oddsRatioOf<T>(items: T[], exposed: (item: T) => boolean, reference: (item: T) => boolean, event: (item: T) => boolean): { estimate: number; se: number } {
  let a = 0;
  let b = 0;
  let c = 0;
  let d = 0;
  for (const item of items) {
    const isEvent = event(item);
    if (exposed(item)) {
      if (isEvent) a++;
      else b++;
    } else if (reference(item)) {
      if (isEvent) c++;
      else d++;
    }
  }
  return logOddsRatio(a, b, c, d);
}

// --- Linear algebra for small regressions ------------------------------------------------------

/** Inverse of a small symmetric positive-definite matrix (Gauss–Jordan with partial pivoting). */
export function invert(matrix: number[][]): number[][] {
  const n = matrix.length;
  const a = matrix.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    if (Math.abs(a[pivot]![col]!) < 1e-300) throw new Error('singular matrix in a test regression');
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    const p = a[col]![col]!;
    for (let j = 0; j < 2 * n; j++) a[col]![j]! /= p;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r]![col]!;
      if (f === 0) continue;
      for (let j = 0; j < 2 * n; j++) a[r]![j]! -= f * a[col]![j]!;
    }
  }
  return a.map((row) => row.slice(n));
}

function multiply(matrix: number[][], vector: number[]): number[] {
  return matrix.map((row) => row.reduce((total, value, j) => total + value * vector[j]!, 0));
}

export interface Fit {
  /** Coefficients: the intercept first (when the model has one), then one per predictor. */
  coef: number[];
  /** Their standard errors. */
  se: number[];
  /** Residual standard deviation (least squares only). */
  sigma?: number;
}

/** The fitted linear predictor of every record: intercept + Σ coefficient × predictor. */
export function linearPredictor(fit: Fit, predictors: number[][]): number[] {
  return predictors.map((x) => x.reduce((total, value, j) => total + fit.coef[j + 1]! * value, fit.coef[0]!));
}

/** Ordinary least squares of y on the predictors (an intercept is added). */
export function ols(predictors: number[][], y: number[]): Fit {
  const n = y.length;
  const p = (predictors[0]?.length ?? 0) + 1;
  const xtx = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const xty = new Array<number>(p).fill(0);
  const x = new Array<number>(p);
  for (let i = 0; i < n; i++) {
    x[0] = 1;
    for (let j = 1; j < p; j++) x[j] = predictors[i]![j - 1]!;
    for (let j = 0; j < p; j++) {
      xty[j]! += x[j]! * y[i]!;
      for (let k = 0; k < p; k++) xtx[j]![k]! += x[j]! * x[k]!;
    }
  }
  const inverse = invert(xtx);
  const coef = multiply(inverse, xty);
  let rss = 0;
  for (let i = 0; i < n; i++) {
    let fitted = coef[0]!;
    for (let j = 1; j < p; j++) fitted += coef[j]! * predictors[i]![j - 1]!;
    rss += (y[i]! - fitted) ** 2;
  }
  const sigma2 = rss / (n - p);
  return { coef, se: inverse.map((row, j) => Math.sqrt(sigma2 * row[j]!)), sigma: Math.sqrt(sigma2) };
}

/** A generalised linear model with canonical link, fitted by Newton's method (an intercept is added). */
function glm(predictors: number[][], y: number[], meanOf: (eta: number) => number, varianceOf: (mu: number) => number, start: number): Fit {
  const n = y.length;
  const p = (predictors[0]?.length ?? 0) + 1;
  let coef = new Array<number>(p).fill(0);
  coef[0] = start;
  let inverse: number[][] = [];
  const x = new Array<number>(p);
  for (let iteration = 0; iteration < 50; iteration++) {
    const score = new Array<number>(p).fill(0);
    const information = Array.from({ length: p }, () => new Array<number>(p).fill(0));
    for (let i = 0; i < n; i++) {
      x[0] = 1;
      let eta = coef[0]!;
      for (let j = 1; j < p; j++) {
        x[j] = predictors[i]![j - 1]!;
        eta += coef[j]! * x[j]!;
      }
      const mu = meanOf(eta);
      const w = varianceOf(mu);
      for (let j = 0; j < p; j++) {
        score[j]! += x[j]! * (y[i]! - mu);
        for (let k = 0; k < p; k++) information[j]![k]! += w * x[j]! * x[k]!;
      }
    }
    inverse = invert(information);
    const step = multiply(inverse, score);
    coef = coef.map((c, j) => c + step[j]!);
    if (Math.max(...step.map(Math.abs)) < 1e-10) break;
  }
  return { coef, se: inverse.map((row, j) => Math.sqrt(row[j]!)) };
}

/** Logistic regression of a 0/1 outcome (maximum likelihood). */
export function logistic(predictors: number[][], y: number[]): Fit {
  const p = Math.min(Math.max(mean(y), 1e-6), 1 - 1e-6);
  return glm(predictors, y, expit, (mu) => mu * (1 - mu), logit(p));
}

/** Poisson regression of a count (maximum likelihood, log link). */
export function poissonRegression(predictors: number[][], y: number[]): Fit {
  return glm(predictors, y, Math.exp, (mu) => mu, Math.log(Math.max(mean(y), 1e-9)));
}

/**
 * Cox proportional-hazards regression (Breslow's partial likelihood, Newton's method):
 * log hazard ratios and their standard errors from follow-up times and event indicators.
 */
export function cox(predictors: number[][], time: number[], event: number[]): Fit {
  const n = time.length;
  const p = predictors[0]?.length ?? 0;
  // Decreasing time: the risk set of a subject is everyone before it in this order, and ties.
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => time[b]! - time[a]!);
  let coef = new Array<number>(p).fill(0);
  let inverse: number[][] = [];
  for (let iteration = 0; iteration < 50; iteration++) {
    const score = new Array<number>(p).fill(0);
    const information = Array.from({ length: p }, () => new Array<number>(p).fill(0));
    let s0 = 0;
    const s1 = new Array<number>(p).fill(0);
    const s2 = Array.from({ length: p }, () => new Array<number>(p).fill(0));
    let at = 0;
    while (at < n) {
      // Everyone with this time enters the risk set before its events are counted.
      let end = at;
      const t = time[order[at]!]!;
      while (end < n && time[order[end]!]! === t) {
        const i = order[end]!;
        let eta = 0;
        for (let j = 0; j < p; j++) eta += coef[j]! * predictors[i]![j]!;
        const r = Math.exp(eta);
        s0 += r;
        for (let j = 0; j < p; j++) {
          s1[j]! += r * predictors[i]![j]!;
          for (let k = 0; k < p; k++) s2[j]![k]! += r * predictors[i]![j]! * predictors[i]![k]!;
        }
        end++;
      }
      for (let m = at; m < end; m++) {
        const i = order[m]!;
        if (event[i] !== 1) continue;
        for (let j = 0; j < p; j++) {
          score[j]! += predictors[i]![j]! - s1[j]! / s0;
          for (let k = 0; k < p; k++) information[j]![k]! += s2[j]![k]! / s0 - (s1[j]! * s1[k]!) / (s0 * s0);
        }
      }
      at = end;
    }
    inverse = invert(information);
    const step = multiply(inverse, score);
    coef = coef.map((c, j) => c + step[j]!);
    if (Math.max(...step.map(Math.abs)) < 1e-10) break;
  }
  return { coef, se: inverse.map((row, j) => Math.sqrt(row[j]!)) };
}
