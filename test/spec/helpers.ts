/**
 * Shared helpers for the tests of the specification layer (test/spec): small schemas in the
 * house style, simulation with independent validation, and assertions that compare a simulated
 * sample with what theory says, to within a number of standard errors computed from theory.
 */
import { Ajv2020 } from 'ajv/dist/2020.js';
import { expect } from 'vitest';
import { SchemaSimError, check, createSimulator } from '../../src/index.js';
import type { CheckReport, Issue, Json, JsonObject, SimulationSpec, Simulator, SimulatorOptions } from '../../src/index.js';
import { dayNumber, mean, sd, shareAtOrBelow } from './theory.js';
import type { Theory } from './theory.js';

export type { CheckReport, Issue, Json, JsonObject, SimulationSpec, Simulator };
export type Schema = Record<string, unknown>;
export type Schemas = Array<{ uri: string; schema: Schema }>;
export type Row = JsonObject;

export const DRAFT = 'https://json-schema.org/draft/2020-12/schema';

/** A statistical assertion fails when the sample is further than this many standard errors from theory. */
export const Z = 4.5;

/**
 * The seed of every simulation that does not say otherwise. Fixed, so the tests are
 * deterministic; SCHEMASIM_TEST_SEED replaces it for a run that asks whether a result
 * depends on the luck of one seed.
 */
export const SEED: number = Number(process.env.SCHEMASIM_TEST_SEED ?? 4711);

// ---------------------------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------------------------

/** A special code in the house style. */
export function special(value: Json, title: string): Schema {
  return { const: value, title, 'x-value-kind': 'sentinel' };
}

export const NA = -666;
export const DK = -888;
export const RF = -999;
export const NOT_APPLICABLE = special(NA, 'Not applicable');
export const DONT_KNOW = special(DK, "Don't know");
export const REFUSED = special(RF, 'Refused');

/** A coded variable: `{ 1: 'Never', 2: 'Former' }`, plus any special codes. Keys that are numbers become numbers. */
export function coded(levels: Record<string, string>, ...codes: Schema[]): Schema {
  const oneOf: Schema[] = Object.entries(levels).map(([key, title]) => {
    const value: Json = key === 'true' ? true : key === 'false' ? false : key.trim() !== '' && Number.isFinite(Number(key)) ? Number(key) : key;
    return { const: value, title };
  });
  return { oneOf: [...oneOf, ...codes] };
}

/** 0 = No, 1 = Yes, plus any special codes. */
export function yesNo(...codes: Schema[]): Schema {
  return coded({ 0: 'No', 1: 'Yes' }, ...codes);
}

/** A whole-number measurement, with any special codes beside it. */
export function whole(minimum: number, maximum: number, ...codes: Schema[]): Schema {
  const range = { type: 'integer', minimum, maximum };
  return codes.length > 0 ? { anyOf: [range, ...codes] } : range;
}

/** A measurement with decimals, with any special codes beside it. */
export function measure(minimum: number, maximum: number, ...codes: Schema[]): Schema {
  const range = { type: 'number', minimum, maximum };
  return codes.length > 0 ? { anyOf: [range, ...codes] } : range;
}

export interface TableOptions {
  /** Properties that are not required. */
  optional?: string[];
  /** Entries of the record's `allOf` (rules written as `if`/`then`). */
  rules?: Schema[];
}

/** A table (an array of records): every property required unless listed as optional, no others allowed. */
export function table(properties: Record<string, Schema>, options: TableOptions = {}): Schemas {
  const optional = new Set(options.optional ?? []);
  const items: Schema = {
    type: 'object',
    properties,
    required: Object.keys(properties).filter((name) => !optional.has(name)),
    additionalProperties: false,
  };
  if (options.rules && options.rules.length > 0) items.allOf = options.rules;
  return [{ uri: 'toy.schema.json', schema: { $schema: DRAFT, type: 'array', items } }];
}

// ---------------------------------------------------------------------------------------------
// Simulating
// ---------------------------------------------------------------------------------------------

/** Is the text a date of the calendar, written YYYY-MM-DD? */
export function isCalendarDate(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3]);
}

/** The values of a date variable as day numbers (days since 1970-01-01); fails on anything that is not a date. */
export function days(rows: Row[], name: string, ...codes: Json[]): number[] {
  const out: number[] = [];
  for (const row of rows) {
    const value = row[name] as Json;
    if (codes.includes(value)) continue;
    if (typeof value !== 'string' || !isCalendarDate(value)) return expect.fail(`${name} holds ${JSON.stringify(value)}, which is not a date`);
    out.push(dayNumber(value));
  }
  return out;
}

const validators = new WeakMap<Schema, (data: unknown) => string | undefined>();

/** Every record is valid against the schema: judged by Ajv, not by the library's own validator. */
export function expectValid(schemas: Schemas, rows: Row[]): void {
  const schema = schemas[0]!.schema;
  let validate = validators.get(schema);
  if (!validate) {
    const compiled = new Ajv2020({ strict: false, allErrors: false, formats: { date: isCalendarDate } }).compile(schema);
    validate = (data) => (compiled(data) ? undefined : JSON.stringify(compiled.errors?.slice(0, 3)));
    validators.set(schema, validate);
  }
  const problem = validate(rows);
  if (problem !== undefined) expect.fail(`Simulated records are not valid against the schema: ${problem}`);
}

export function simulator(schemas: Schemas, spec: SimulationSpec = {}, seed: number | string = SEED, options: Partial<SimulatorOptions> = {}): Simulator {
  return createSimulator({ schemas, spec, seed, ...options });
}

/** Simulate `n` records, and make sure every one of them is valid against the schema. */
export function draw(schemas: Schemas, spec: SimulationSpec, n: number, seed: number | string = SEED): Row[] {
  const rows = simulator(schemas, spec, seed).records(n);
  expect(rows).toHaveLength(n);
  expectValid(schemas, rows);
  return rows;
}

/** The values of one variable. */
export function column(rows: Row[], name: string): Json[] {
  return rows.map((row) => row[name] as Json);
}

/** The values of one variable that are numbers and not among the given special codes. */
export function numbers(rows: Row[], name: string, ...codes: number[]): number[] {
  const out: number[] = [];
  for (const row of rows) {
    const value = row[name];
    if (typeof value === 'number' && !codes.includes(value)) out.push(value);
  }
  return out;
}

/** How often each value of a variable occurs, as shares of the records; keys are the values as JSON text. */
export function shares(rows: Row[], name: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const key = row[name] === undefined ? 'absent' : JSON.stringify(row[name]);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  for (const key of Object.keys(counts)) counts[key] = counts[key]! / rows.length;
  return counts;
}

// ---------------------------------------------------------------------------------------------
// Comparing a sample with theory
// ---------------------------------------------------------------------------------------------

/** A share observed in `n` records is within `Z` standard errors of the probability `p`. */
export function expectShare(observed: number, p: number, n: number, what: string): void {
  if (p <= 0 || p >= 1) {
    expect(observed, `${what}: expected exactly ${p}`).toBe(p <= 0 ? 0 : 1);
    return;
  }
  const tolerance = Z * Math.sqrt((p * (1 - p)) / n);
  expect(Math.abs(observed - p), `${what}: observed ${observed.toFixed(4)}, expected ${p.toFixed(4)} ± ${tolerance.toFixed(4)} (n = ${n})`).toBeLessThanOrEqual(tolerance);
}

/**
 * The values of a variable occur with the given probabilities (keys are the values as JSON
 * text, e.g. `'1'`, `'-999'`, `'"teacher"'`, `'null'`), and no other value occurs at all.
 */
export function expectShares(rows: Row[], name: string, expected: Record<string, number>): void {
  const observed = shares(rows, name);
  for (const [key, p] of Object.entries(expected)) expectShare(observed[key] ?? 0, p, rows.length, `share of ${name} = ${key}`);
  const unexpected = Object.keys(observed).filter((key) => !(key in expected));
  expect(unexpected, `values of ${name} that should not occur`).toEqual([]);
}

/** The share of records for which `test` holds is within `Z` standard errors of `p`. */
export function expectShareOf(rows: Row[], test: (row: Row) => boolean, p: number, what: string): void {
  let count = 0;
  for (const row of rows) if (test(row)) count++;
  expectShare(count / rows.length, p, rows.length, what);
}

/** The sample mean and standard deviation agree with theory (standard errors from the theoretical moments). */
export function expectMoments(xs: number[], theory: Theory, what: string): void {
  const n = xs.length;
  const seMean = theory.sd / Math.sqrt(n);
  const seSd = Math.sqrt(Math.max(theory.m4 - theory.sd ** 4, 0) / n) / (2 * theory.sd);
  const m = mean(xs);
  const s = sd(xs);
  expect(Math.abs(m - theory.mean), `${what}: mean ${m.toFixed(4)}, expected ${theory.mean.toFixed(4)} ± ${(Z * seMean).toFixed(4)}`).toBeLessThanOrEqual(Z * seMean);
  expect(Math.abs(s - theory.sd), `${what}: standard deviation ${s.toFixed(4)}, expected ${theory.sd.toFixed(4)} ± ${(Z * seSd).toFixed(4)}`).toBeLessThanOrEqual(Z * seSd);
}

/**
 * The sample follows the theoretical distribution: every value lies in the distribution's
 * range, the mean and standard deviation agree, and so does the share of the sample below the
 * distribution's 2nd, 10th, 25th, 50th, 75th, 90th and 98th percentiles.
 *
 * `step` is the grid the values are written on (1 for whole numbers, 0.1 for one decimal): the
 * shares are compared at points half-way between grid values, where rounding makes no difference.
 */
export function expectDistribution(xs: number[], theory: Theory, step: number, what: string): void {
  expect(xs.length, `${what}: number of values`).toBeGreaterThan(1000);
  let lowest = Infinity;
  let highest = -Infinity;
  for (const x of xs) {
    if (x < lowest) lowest = x;
    if (x > highest) highest = x;
  }
  expect(lowest, `${what}: lowest value`).toBeGreaterThanOrEqual(theory.lo - 1e-9);
  expect(highest, `${what}: highest value`).toBeLessThanOrEqual(theory.hi + 1e-9);
  expectMoments(xs, theory, what);
  for (const p of [0.02, 0.1, 0.25, 0.5, 0.75, 0.9, 0.98]) {
    const threshold = (Math.floor(theory.quantile(p) / step + 1e-9) + 0.5) * step;
    const expected = theory.cdf(threshold);
    if (expected <= 0.001 || expected >= 0.999) continue;
    expectShare(shareAtOrBelow(xs, threshold), expected, xs.length, `${what}: share at or below ${Number(threshold.toFixed(6))}`);
  }
}

/** Every value is written with at most `places` decimals. */
export function expectDecimals(xs: number[], places: number, what: string): void {
  const scale = 10 ** places;
  const offenders = xs.filter((x) => Math.abs(x * scale - Math.round(x * scale)) > 1e-6 * Math.max(1, Math.abs(x * scale)));
  expect(offenders.slice(0, 5), `${what}: values with more than ${places} decimal(s)`).toEqual([]);
}

// ---------------------------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------------------------

/** The check report of a specification (a small pilot). */
export function report(schemas: Schemas, spec: SimulationSpec, records = 50): CheckReport {
  return check({ schemas, spec, records, seed: 1 });
}

const listed = (issues: Issue[]): string => issues.map((issue) => `${issue.severity} ${issue.code} at ${issue.path || '(no path)'}`).join('; ') || 'no issues';

/** The error `createSimulator` throws for a faulty specification. Fails when it does not throw. */
export function thrownBy(schemas: Schemas, spec: SimulationSpec): SchemaSimError {
  try {
    createSimulator({ schemas, spec, seed: 1 });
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
 * Returns the issue as `check()` reports it.
 */
export function expectSpecError(schemas: Schemas, spec: SimulationSpec, code: string, at = ''): Issue {
  const error = thrownBy(schemas, spec);
  expect(error.code, error.message).toBe('spec');
  const details = error.details as { issues?: Issue[] } | undefined;
  const thrown = (details?.issues ?? []).filter((issue) => issue.severity === 'error');
  expect(
    thrown.some((issue) => issue.code === code && issue.path.includes(at)),
    `details.issues of the thrown error should hold an error "${code}"${at ? ` at …${at}…` : ''}; they hold: ${listed(thrown)}`,
  ).toBe(true);
  const checked = report(schemas, spec, 10);
  expect(checked.ok, 'check() should say the specification is not ok').toBe(false);
  const found = checked.issues.find((issue) => issue.severity === 'error' && issue.code === code && issue.path.includes(at));
  if (!found) return expect.fail(`check() should report an error "${code}"${at ? ` at …${at}…` : ''}; it reports: ${listed(checked.issues)}`);
  expect(found.message.length, 'an issue carries a message').toBeGreaterThan(0);
  return found;
}

/** A specification that works but earns a warning with the given code (at a path containing `at`), from the simulator and from `check()`. */
export function expectSpecWarning(schemas: Schemas, spec: SimulationSpec, code: string, at = ''): Issue {
  const sim = createSimulator({ schemas, spec, seed: 1 });
  const found = sim.issues.find((issue) => issue.severity === 'warning' && issue.code === code && issue.path.includes(at));
  if (!found) return expect.fail(`Expected a warning "${code}"${at ? ` at …${at}…` : ''} from the simulator; got: ${listed(sim.issues)}`);
  const checked = report(schemas, spec, 10);
  expect(
    checked.issues.some((issue) => issue.severity === 'warning' && issue.code === code && issue.path.includes(at)),
    `check() should report the warning "${code}" too; it reports: ${listed(checked.issues)}`,
  ).toBe(true);
  return found;
}

/** A specification the library accepts without any error or warning. */
export function expectAccepted(schemas: Schemas, spec: SimulationSpec): void {
  const sim = createSimulator({ schemas, spec, seed: 1 });
  const problems = sim.issues.filter((issue) => issue.severity !== 'info');
  expect(problems, `the specification should raise no issue; it raises: ${listed(problems)}`).toEqual([]);
}
