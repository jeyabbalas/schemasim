/**
 * Shared tools for the engine tests: builders for small inline schemas (invented variables in
 * the schemify house style), an independent judge of validity (Ajv), and counting helpers.
 *
 * The tests in this directory hold the library to its central promise without looking at how
 * it works: they read the simulated records the way a data manager would, and they ask Ajv,
 * not the library, whether a record is valid.
 */

import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { expect } from 'vitest';
import { createSimulator } from '../../src/index.js';
import type { Json, JsonObject, SchemaDocument, Simulator } from '../../src/index.js';

export type Row = JsonObject;

// ---------------------------------------------------------------------------------------------
// Schema fragments and builders
// ---------------------------------------------------------------------------------------------

const DRAFT = 'https://json-schema.org/draft/2020-12/schema';

export const SENTINEL = { 'x-value-kind': 'sentinel' } as const;
/** The three special codes of the house style. */
export const NOT_APPLICABLE: JsonObject = { const: -666, title: 'Not applicable (skipped by design)', ...SENTINEL };
export const DONT_KNOW: JsonObject = { const: -888, title: "Don't know", ...SENTINEL };
export const REFUSED: JsonObject = { const: -999, title: 'Refused', ...SENTINEL };
export const NOT_APPLICABLE_TEXT: JsonObject = { const: 'NOT_APPLICABLE', title: 'Not applicable (skipped by design)', ...SENTINEL };
export const UNKNOWN_TEXT: JsonObject = { const: 'UNKNOWN', title: 'Unknown (not recorded)', ...SENTINEL };

/** A yes/no question (0 = No, 1 = Yes), with any special codes given. */
export function yesNo(...codes: JsonObject[]): JsonObject {
  return { oneOf: [{ const: 0, title: 'No' }, { const: 1, title: 'Yes' }, ...codes] };
}

/** A coded question: `{ 1: 'Never', 2: 'Former' }` becomes labelled constants, special codes after them. */
export function coded(levels: Record<string, string>, ...codes: JsonObject[]): JsonObject {
  const numeric = Object.keys(levels).every((key) => /^-?[0-9]+$/.test(key));
  return { oneOf: [...Object.entries(levels).map(([value, title]) => ({ const: numeric ? Number(value) : value, title })), ...codes] };
}

/** A whole-number measure between two bounds, with any special codes given. */
export function integer(minimum: number, maximum: number, ...codes: JsonObject[]): JsonObject {
  const typed: JsonObject = { type: 'integer', minimum, maximum };
  return codes.length === 0 ? typed : { anyOf: [typed, ...codes] };
}

/** A table schema (an array of records) around the given record keywords. */
export function table(record: JsonObject, extra: JsonObject = {}): JsonObject {
  return { $schema: DRAFT, type: 'array', items: { type: 'object', ...record }, ...extra };
}

/** A table in which every declared variable is required, nothing else is allowed, and the rules hold. */
export function survey(properties: JsonObject, rules: JsonObject[] = [], record: JsonObject = {}): JsonObject {
  const body: JsonObject = { properties, required: Object.keys(properties), additionalProperties: false, ...record };
  if (rules.length > 0) body.allOf = rules;
  return table(body);
}

/** A rule: `if` the named variables pass their tests, `then` (and `else`) other variables are constrained. */
export function rule(conditions: JsonObject, then: JsonObject, otherwise?: JsonObject): JsonObject {
  const out: JsonObject = { if: { required: Object.keys(conditions), properties: conditions }, then: { properties: then } };
  if (otherwise) out.else = { properties: otherwise };
  return out;
}

// ---------------------------------------------------------------------------------------------
// Simulating
// ---------------------------------------------------------------------------------------------

export type Schemas = JsonObject | SchemaDocument[];

export function asDocuments(schema: Schemas): SchemaDocument[] {
  return Array.isArray(schema) ? schema : [{ uri: 'test.schema.json', schema }];
}

/** A simulator for the schema alone: no specification. */
export function simulator(schema: Schemas, seed: number | string = 20240229): Simulator {
  return createSimulator({ schemas: asDocuments(schema), seed });
}

/** `count` simulated records for the schema alone. */
export function draw(schema: Schemas, count: number, seed: number | string = 20240229): Row[] {
  return simulator(schema, seed).records(count) as Row[];
}

/** What a call throws (undefined when it returns normally). */
export function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// The independent judge
// ---------------------------------------------------------------------------------------------

const ONE_SCHEMA = ['items', 'contains', 'additionalProperties', 'unevaluatedProperties', 'propertyNames', 'if', 'then', 'else', 'not'];
const MANY_SCHEMAS = ['allOf', 'anyOf', 'oneOf'];
const NAMED_SCHEMAS = ['properties', 'patternProperties', '$defs', 'dependentSchemas'];

/**
 * The same schema, written so that Ajv judges it correctly. Ajv 8 gives a stale verdict for
 * `contains` on an empty list (it reuses the verdict of the list it looked at before, see the
 * self-check in validity.test.ts). A `maxContains` no list can reach changes nothing in meaning
 * and takes Ajv down a code path without that fault.
 */
export function forAjv(schema: Json): Json {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  const out: JsonObject = { ...schema };
  for (const key of ONE_SCHEMA) if (key in out) out[key] = forAjv(out[key]!);
  for (const key of MANY_SCHEMAS) {
    const list = out[key];
    if (Array.isArray(list)) out[key] = list.map(forAjv);
  }
  for (const key of NAMED_SCHEMAS) {
    const map = out[key];
    if (map !== null && typeof map === 'object' && !Array.isArray(map)) {
      out[key] = Object.fromEntries(Object.entries(map).map(([name, sub]) => [name, forAjv(sub)]));
    }
  }
  if ('contains' in out && !('maxContains' in out)) out.maxContains = Number.MAX_SAFE_INTEGER;
  return out;
}

/** What Ajv says about a value: undefined when it is valid, otherwise the first reason it is not. */
export type Verdict = (value: Json) => string | undefined;

/**
 * Ajv's verdict on whole tables. With several documents, all are loaded and the table schema is
 * the one whose `$id` is `root` (by default the first document).
 */
export function judge(schema: Schemas, root?: string): Verdict {
  const documents = asDocuments(schema);
  const ajv = new Ajv2020({ strict: false, allErrors: false });
  addFormats(ajv);
  const index = root === undefined ? documents[0]! : documents.find((document) => (document.schema as JsonObject).$id === root);
  if (!index) throw new Error(`No document has the $id ${root}`);
  for (const document of documents) if (document !== index) ajv.addSchema(forAjv(document.schema as Json) as JsonObject);
  const validate = ajv.compile(forAjv(index.schema as Json) as JsonObject);
  return (value) => {
    if (validate(value)) return undefined;
    const error = validate.errors?.[0];
    const path = error?.instancePath ?? '';
    const row = Array.isArray(value) ? value[Number(path.split('/')[1])] : value;
    return `not valid at ${path || '(the table)'}: ${error?.message ?? 'unknown reason'} [${error?.schemaPath ?? ''}]; record: ${JSON.stringify(row)?.slice(0, 700)}`;
  };
}

/** Fails, with Ajv's reason, unless the table is valid against the schema. */
export function expectValid(schema: Schemas, rows: Row[], root?: string): void {
  const problem = judge(schema, root)(rows);
  expect(problem, problem).toBeUndefined();
}

/** Simulates `count` records for the schema alone and has Ajv confirm the whole table. */
export function drawValid(schema: Schemas, count: number, seed: number | string = 20240229): Row[] {
  const rows = draw(schema, count, seed);
  expectValid(schema, rows);
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Counting
// ---------------------------------------------------------------------------------------------

/** How often each value occurs, keyed by its JSON text (absent values under "undefined"). */
export function tally(values: Iterable<Json | undefined>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = value === undefined ? 'undefined' : JSON.stringify(value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function countWhere<T>(items: readonly T[], test: (item: T) => boolean): number {
  let count = 0;
  for (const item of items) if (test(item)) count++;
  return count;
}

/** The values of one variable, in record order. */
export function column(rows: readonly Row[], name: string): Array<Json | undefined> {
  return rows.map((row) => row[name]);
}

/**
 * `observed` out of `total` is what a true share of `share` would give: within five standard
 * deviations of the binomial count. Loose enough that any fixed seed passes, tight enough that
 * a real skew does not.
 */
export function expectAbout(observed: number, total: number, share: number, what: string): void {
  const expected = total * share;
  const slack = 5 * Math.sqrt(total * share * (1 - share)) + 1;
  expect(Math.abs(observed - expected), `${what}: ${observed} of ${total}, where about ${Math.round(expected)} (give or take ${Math.round(slack)}) were expected`).toBeLessThanOrEqual(slack);
}

/** Each of the given answers is taken equally often, and no other value is taken. */
export function expectEquallyLikely(values: ReadonlyArray<Json | undefined>, answers: readonly Json[], what: string): void {
  const counts = tally(values);
  const expected = new Set(answers.map((answer) => JSON.stringify(answer)));
  const strangers = [...counts.keys()].filter((key) => !expected.has(key));
  expect(strangers, `${what}: values other than the expected answers`).toEqual([]);
  for (const answer of answers) {
    expectAbout(counts.get(JSON.stringify(answer)) ?? 0, values.length, 1 / answers.length, `${what} = ${JSON.stringify(answer)}`);
  }
}

/**
 * The numbers lie in [lo, hi] and spread evenly over it: each fifth of the range holds its fair
 * share. For whole numbers the fair share of a fifth is the share of whole numbers it holds.
 */
export function expectEvenSpread(values: ReadonlyArray<Json | undefined>, lo: number, hi: number, what: string, wholeNumbers = false): void {
  const parts = 5;
  const width = wholeNumbers ? hi - lo + 1 : hi - lo;
  const part = (value: number): number => Math.min(parts - 1, Math.floor(((value - lo) * parts) / width));
  const fair = new Array<number>(parts).fill(1 / parts);
  if (wholeNumbers && width <= 100_000) {
    fair.fill(0);
    for (let value = lo; value <= hi; value++) fair[part(value)]! += 1 / width;
  }
  const counts = new Array<number>(parts).fill(0);
  for (const value of values) {
    expect(typeof value === 'number' && value >= lo && value <= hi && (!wholeNumbers || Number.isInteger(value)), `${what}: ${JSON.stringify(value)} is not a ${wholeNumbers ? 'whole ' : ''}number between ${lo} and ${hi}`).toBe(true);
    counts[part(value as number)]!++;
  }
  counts.forEach((count, i) => expectAbout(count, values.length, fair[i]!, `${what}, fifth ${i + 1} of the range ${lo} to ${hi}`));
}
