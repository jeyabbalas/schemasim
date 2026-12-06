/**
 * Helpers shared by the API and command-line integration tests.
 *
 * Everything here is independent of the code under test: files are read back with readers
 * that schemasim does not ship (JSON.parse, the strict RFC 4180 parser of the writer tests,
 * exceljs, hyparquet) and records are validated with Ajv and QuaC.
 */

import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script, createContext } from 'node:vm';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { parquetMetadata, parquetReadObjects } from 'hyparquet';
import { afterAll } from 'vitest';
import type { Column, ColumnType, Format, Json, JsonObject, SchemaDocument, SimulationSpec } from '../../src/index.js';
import { decode, parseDelimited, readXlsx, toArrayBuffer } from '../io/helpers.js';

export { decode, toArrayBuffer };

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

/** The repository root. */
export const REPOSITORY = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
/** The public fictional example package. */
export const JUNIPER = join(REPOSITORY, 'examples', 'juniper-ridge');
export const JUNIPER_SCHEMAS = join(JUNIPER, 'schemas');
export const JUNIPER_INDEX_FILE = join(JUNIPER_SCHEMAS, 'baseline', 'baseline.schema.json');
export const JUNIPER_SPEC_FILE = join(JUNIPER, 'juniper-ridge.spec.json');
export const JUNIPER_INDEX_ID = 'https://example.org/juniper-ridge/schemas/baseline/baseline.schema.json';

/** Paths of the schema files of the example, below `schemas/`, with forward slashes. */
export function juniperFiles(): string[] {
  return readdirSync(JUNIPER_SCHEMAS, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.split(sep).join('/'))
    .sort();
}

/**
 * The example's schema documents the way a browser would hand them over: parsed JSON with the
 * relative file name as the label (no file system paths, no `loadSchemas`).
 */
export function juniperSchemas(): SchemaDocument[] {
  return juniperFiles().map((file) => ({ uri: file, schema: JSON.parse(readFileSync(join(JUNIPER_SCHEMAS, file), 'utf8')) as unknown }));
}

/** The worked specification of the example. */
export function juniperSpec(): SimulationSpec {
  return JSON.parse(readFileSync(JUNIPER_SPEC_FILE, 'utf8')) as SimulationSpec;
}

const DRAFT = 'https://json-schema.org/draft/2020-12/schema';

/**
 * A small table with everything that is awkward to write to a flat file: a variable mixing
 * numbers with text codes, a list of values, a list of entries that themselves hold a list, a
 * group, a lookup, a nullable text, optional properties and an identifier.
 */
export const VISITS_SCHEMA = {
  $schema: DRAFT,
  $id: 'https://example.org/schemasim-api/visits.schema.json',
  title: 'Clinic visits',
  description: 'One row is one visit.',
  type: 'array',
  items: {
    type: 'object',
    properties: {
      visit_id: { title: 'Visit identifier', type: 'string', pattern: '^V[0-9]{4}$', 'x-role': 'primary key' },
      score: {
        title: 'Symptom score',
        oneOf: [
          { type: 'integer', minimum: 0, maximum: 10 },
          { const: '.m', title: 'Missing', 'x-value-kind': 'sentinel' },
          { const: '.n', title: 'Not applicable (skipped by design)', 'x-value-kind': 'sentinel' },
        ],
      },
      tags: { title: 'Tags', type: 'array', items: { enum: ['a', 'b', 'c'] }, maxItems: 3, uniqueItems: true },
      readings: {
        title: 'Readings',
        type: 'array',
        maxItems: 4,
        items: {
          type: 'object',
          properties: {
            n: { type: 'integer', minimum: 1, maximum: 4 },
            value: { type: 'number', minimum: 0, maximum: 100 },
            codes: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 5 }, maxItems: 3 },
          },
          required: ['n', 'value'],
          additionalProperties: false,
        },
      },
      address: {
        title: 'Address',
        type: 'object',
        properties: { city: { enum: ['Ashby', 'Brill', 'Corfe'] }, zip: { type: 'string', pattern: '^[0-9]{5}$' } },
        required: ['city'],
        additionalProperties: false,
      },
      labs: {
        title: 'Laboratory values',
        type: 'object',
        propertyNames: { pattern: '^L[0-9]{2}$' },
        additionalProperties: { type: 'number', minimum: 0, maximum: 10 },
        maxProperties: 3,
      },
      note: { title: 'Free-text note', type: ['string', 'null'], maxLength: 12 },
      weight: { title: 'Weight', type: 'number', minimum: 30, maximum: 200, 'x-unit': 'kg' },
      smoker: { title: 'Smoker', type: 'boolean' },
      nickname: { title: 'Nickname', type: 'string', maxLength: 6 },
    },
    required: ['visit_id', 'score', 'tags', 'readings'],
    additionalProperties: false,
  },
} as const;

/** Missing values, "not applicable" codes and left-out properties for {@link VISITS_SCHEMA}. */
export const VISITS_SPEC: SimulationSpec = {
  description: 'Visits with missing scores and notes, and optional properties left out.',
  variables: {
    score: { mean: 5, sd: 2, probabilities: { '.n': 0.15 } },
    weight: { mean: 80, sd: 15, present: 0.7 },
    nickname: { present: 0.5 },
    address: { present: 0.8 },
    'address.zip': { present: 0.5 },
    labs: { present: 0.6 },
    'readings[].codes': { present: 0.5 },
  },
  missing: { variables: { score: 0.2, note: 0.3 } },
};

/**
 * A flat table of scalars chosen to stress the text formats: text holding delimiters, quotes,
 * line breaks and outer white space, an empty string that is a real level, text that spells
 * numbers, integers beyond 32 bits, a date, and a property name every object inherits.
 */
export const SCALARS_SCHEMA = {
  $schema: DRAFT,
  $id: 'https://example.org/schemasim-api/scalars.schema.json',
  title: 'Awkward scalars',
  type: 'array',
  items: {
    type: 'object',
    properties: {
      row: { type: 'integer', minimum: 1, maximum: 100000, 'x-role': 'primary key' },
      awkward: { enum: ['plain', 'a,b', 'say "hi"', 'line\nbreak', 'tab\there', ' padded ', 'ünï — 日本 👍', "it's", 'a;b|c', '=1+1'] },
      blank: { enum: ['', 'filled'] },
      digits: { enum: ['007', '1e3', '0', 'true', 'null'] },
      big: { type: 'integer', minimum: 4000000000, maximum: 9000000000000000 },
      ratio: { type: 'number', minimum: -1, maximum: 1 },
      flag: { type: 'boolean' },
      seen_on: { type: 'string', format: 'date' },
      toString: { enum: ['x', 'y'] },
      maybe: { type: ['integer', 'null'], minimum: 0, maximum: 3 },
    },
    required: ['row', 'awkward', 'blank', 'digits', 'big', 'ratio', 'flag', 'seen_on', 'toString', 'maybe'],
    additionalProperties: false,
  },
} as const;

export const SCALARS_SPEC: SimulationSpec = { missing: { variables: { maybe: 0.4 } } };

/**
 * Nested shapes that a columnar file must either store natively or fall back to JSON text
 * for: lists of lists, fixed-position lists, lists and groups holding mixed values, a group
 * that may be null, a variable that is a list or a code, lookups inside lists and lists inside
 * lookups — under column names that need quoting.
 */
export const SHAPES_SCHEMA = {
  $schema: DRAFT,
  $id: 'https://example.org/schemasim-api/shapes.schema.json',
  title: 'Nested shapes',
  type: 'array',
  items: {
    type: 'object',
    properties: {
      key: { type: 'integer', minimum: 1, maximum: 99999, 'x-role': 'primary key' },
      grid: { type: 'array', maxItems: 2, items: { type: 'array', maxItems: 3, items: { type: 'integer', minimum: 0, maximum: 9 } } },
      pair: { type: 'array', prefixItems: [{ type: 'integer', minimum: 0, maximum: 3 }, { enum: ['a', 'b'] }], items: false, minItems: 2 },
      'mixed list': { type: 'array', maxItems: 3, items: { oneOf: [{ type: 'integer', minimum: 0, maximum: 5 }, { const: 'NA' }] } },
      'mixed,group': {
        type: 'object',
        properties: { v: { oneOf: [{ type: 'number', minimum: 0, maximum: 1 }, { const: 'NA' }] }, w: { type: 'integer', minimum: 0, maximum: 2 } },
        required: ['v'],
        additionalProperties: false,
      },
      'group "or" null': {
        oneOf: [{ type: 'object', properties: { a: { type: 'integer', minimum: 0, maximum: 2 } }, required: ['a'], additionalProperties: false }, { type: 'null' }],
      },
      list_or_code: { oneOf: [{ type: 'array', items: { type: 'integer', minimum: 0, maximum: 2 }, maxItems: 2 }, { const: -9, title: 'Missing', 'x-value-kind': 'sentinel' }] },
      any_of_these: { enum: [1, 'a', true, 2.5] },
      lookup_of_lists: { type: 'object', propertyNames: { enum: ['k1', 'k2'] }, additionalProperties: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 1 }, maxItems: 2 } },
      list_of_lookups: { type: 'array', maxItems: 2, items: { type: 'object', propertyNames: { pattern: '^[a-c]$' }, additionalProperties: { type: 'integer', minimum: 0, maximum: 3 }, maxProperties: 2 } },
      deep: {
        type: 'object',
        properties: {
          l1: {
            type: 'object',
            properties: { l2: { type: 'array', maxItems: 2, items: { type: 'object', properties: { l3: { type: 'array', maxItems: 2, items: { type: 'string', maxLength: 2 } } }, additionalProperties: false } } },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      ünï: { type: 'integer', minimum: 0, maximum: 1 },
      constructor: { type: 'integer', minimum: 0, maximum: 1 },
    },
    required: ['key', 'grid', 'pair', 'mixed list', 'mixed,group', 'group "or" null', 'list_or_code', 'any_of_these', 'lookup_of_lists', 'list_of_lookups', 'deep', 'ünï', 'constructor'],
    additionalProperties: false,
  },
} as const;

/** Paths are spelt as `describe` lists them: a name that is not a plain word is bracketed and quoted. */
export const SHAPES_SPEC: SimulationSpec = { missing: { variables: { list_or_code: 0.3, '["group \\"or\\" null"]': 0.3 } } };

/**
 * A small cohort for the check report: an identifier, coded variables with labels and special
 * codes, measurements, a date, a list of visits, and a skip rule with its counterpart.
 */
export const COHORT_SCHEMA = {
  $schema: DRAFT,
  $id: 'https://example.org/schemasim-api/cohort.schema.json',
  title: 'Cohort',
  description: 'One row is one participant.',
  type: 'array',
  items: {
    type: 'object',
    properties: {
      id: { title: 'Participant', type: 'string', pattern: '^C[0-9]{4}$', 'x-role': 'primary key' },
      sex: { title: 'Sex', oneOf: [{ const: 1, title: 'Male' }, { const: 2, title: 'Female' }] },
      age: { title: 'Age', type: 'integer', minimum: 18, maximum: 90, 'x-unit': 'years' },
      bmi: { title: 'Body mass index', anyOf: [{ type: 'number', minimum: 10, maximum: 60 }, { const: -9, title: 'Missing', 'x-value-kind': 'sentinel' }] },
      smoker: { title: 'Current smoker', oneOf: [{ const: 0, title: 'No' }, { const: 1, title: 'Yes' }, { const: -9, title: 'Unknown', 'x-value-kind': 'sentinel' }] },
      cigarettes: {
        title: 'Cigarettes per day',
        oneOf: [{ type: 'integer', minimum: 1, maximum: 60 }, { const: -6, title: 'Not applicable (skipped by design)', 'x-value-kind': 'sentinel' }],
      },
      enrolled: { title: 'Enrolment date', type: 'string', format: 'date' },
      survival: { title: 'Years of follow-up', type: 'number', minimum: 0, maximum: 30 },
      events: { title: 'Events', type: 'integer', minimum: 0, maximum: 50 },
      visits: {
        title: 'Visits',
        type: 'array',
        maxItems: 5,
        items: {
          type: 'object',
          properties: { n: { title: 'Visit number', type: 'integer', minimum: 1, maximum: 5, 'x-role': 'entity key' }, sbp: { title: 'Systolic blood pressure', type: 'integer', minimum: 80, maximum: 220 } },
          required: ['n', 'sbp'],
          additionalProperties: false,
        },
      },
    },
    required: ['id', 'sex', 'age', 'bmi', 'smoker', 'cigarettes', 'enrolled', 'survival', 'events', 'visits'],
    additionalProperties: false,
    allOf: [
      {
        $comment: 'Skip pattern: someone who does not smoke has no number of cigarettes.',
        if: { properties: { smoker: { const: 0 } }, required: ['smoker'] },
        then: { properties: { cigarettes: { const: -6 } } },
      },
      {
        $comment: 'Applicability: a smoker was asked the number of cigarettes.',
        if: { properties: { smoker: { const: 1 } }, required: ['smoker'] },
        then: { properties: { cigarettes: { not: { const: -6 } } } },
      },
    ],
  },
} as const;

/** A specification for {@link COHORT_SCHEMA} that uses one of each kind of entry and has nothing wrong with it. */
export const COHORT_SPEC: SimulationSpec = {
  description: 'A small cohort: marginals, a model fitted to a prevalence, a list length, a correlation and missing answers.',
  records: 250,
  seed: 42,
  variables: {
    sex: { probabilities: { Male: 0.45, Female: 0.55 } },
    age: { mean: 55, sd: 10 },
    bmi: { probabilities: { '-9': 0.05 }, mean: 27, sd: 4 },
    smoker: {
      model: {
        type: 'logistic',
        prevalence: 0.3,
        terms: [
          { variable: 'sex', level: 'Male', oddsRatio: 1.5 },
          { variable: 'age', per: 10, center: 55, oddsRatio: 0.9 },
        ],
      },
    },
    cigarettes: { mean: 14, sd: 6 },
    enrolled: { dist: 'uniform', min: '2015-01-01', max: '2019-12-31' },
    survival: { dist: 'weibull', shape: 1.3, scale: 9 },
    events: { model: { type: 'poisson', baseline: 2, terms: [{ variable: 'frailty', rateRatio: 1.3 }] } },
    visits: { count: { probabilities: { '0': 0.2, '1': 0.3, '2': 0.5 } } },
    'visits[].sbp': { model: { type: 'linear', intercept: 125, sd: 12, terms: [{ variable: 'age', per: 10, center: 55, beta: 4 }] } },
  },
  latent: { frailty: { dist: 'normal', mean: 0, sd: 1 } },
  correlations: [{ pairs: [['age', 'survival', -0.3]] }],
  missing: { variables: { smoker: 0.04 } },
};

/** Wrap one inline schema as the documents of a table. */
export function documents(schema: unknown, uri = 'table.schema.json'): SchemaDocument[] {
  return [{ uri, schema: structuredClone(schema) }];
}

// ---------------------------------------------------------------------------------------------
// Calls that must come back
// ---------------------------------------------------------------------------------------------

const sandbox = createContext({ run: undefined as unknown });
const CALL = new Script('run()');

/**
 * Run a synchronous call and give up on it after `milliseconds`: the watchdog of `node:vm`
 * interrupts a loop that would otherwise never give the test runner its turn again. A call that
 * returns or throws in time behaves as if it had been made directly.
 */
export function withinTime<T>(milliseconds: number, run: () => T): T {
  sandbox.run = run;
  try {
    return CALL.runInContext(sandbox, { timeout: milliseconds }) as T;
  } finally {
    sandbox.run = undefined;
  }
}

/** What a call throws, or `undefined` when it returns. */
export function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error ?? new Error('threw a nullish value');
  }
  return undefined;
}

/** What an asynchronous call rejects with, or `undefined` when it resolves. */
export async function rejectionOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error ?? new Error('rejected with a nullish value');
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Temporary files
// ---------------------------------------------------------------------------------------------

/** A fresh temporary directory, removed when the test file finishes. */
export function temporaryDirectory(): string {
  const dir = mkdtempSync(join(tmpdir(), 'schemasim-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---------------------------------------------------------------------------------------------
// Reading files back
// ---------------------------------------------------------------------------------------------

const TEXT_FORMATS: readonly Format[] = ['csv', 'tsv', 'xlsx'];
const JSON_NUMBER = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own(record: JsonObject, name: string): Json | undefined {
  return Object.prototype.hasOwnProperty.call(record, name) ? record[name] : undefined;
}

/** A record under construction that treats `__proto__`, `toString` and friends as plain keys. */
function emptyRecord(): JsonObject {
  return {};
}

function put(record: JsonObject, name: string, value: Json): void {
  Object.defineProperty(record, name, { value, enumerable: true, writable: true, configurable: true });
}

/** The value a cell of a delimited file spells, read by the declared type of its column. */
function fromCellText(text: string, type: ColumnType, where: string): Json {
  if (text === '') return null;
  switch (type.type) {
    case 'boolean':
      if (text !== 'true' && text !== 'false') throw new Error(`${where}: ${JSON.stringify(text)} is not true or false`);
      return text === 'true';
    case 'int32':
    case 'int64':
    case 'double': {
      if (!JSON_NUMBER.test(text)) throw new Error(`${where}: ${JSON.stringify(text)} is not a JSON number`);
      const value = Number(text);
      if (type.type !== 'double' && !Number.isInteger(value)) throw new Error(`${where}: ${text} is not a whole number`);
      return value;
    }
    case 'string':
      return text;
    case 'list': {
      const value = JSON.parse(text) as Json;
      if (!Array.isArray(value)) throw new Error(`${where}: ${text} is not a JSON array`);
      return value;
    }
    case 'struct': {
      const value = JSON.parse(text) as Json;
      if (!isPlainObject(value)) throw new Error(`${where}: ${text} is not a JSON object`);
      return value;
    }
    case 'json':
      // A mixed column: nested values are JSON text; a scalar is its own text, and a text file
      // cannot say whether `0` was the number or the string.
      return text.startsWith('{') || text.startsWith('[') ? (JSON.parse(text) as Json) : text;
  }
}

function readDelimited(bytes: Uint8Array, delimiter: ',' | '\t', columns: readonly Column[]): JsonObject[] {
  const rows = parseDelimited(decode(bytes), delimiter);
  const header = rows.shift();
  if (!header) throw new Error('the file has no header line');
  const names = header.map((field) => field.text);
  const expected = columns.map((column) => column.name);
  if (JSON.stringify(names) !== JSON.stringify(expected)) throw new Error(`header ${JSON.stringify(names)} is not the columns ${JSON.stringify(expected)}`);
  return rows.map((fields, r) => {
    if (fields.length !== columns.length) throw new Error(`line ${r + 2} has ${fields.length} fields, expected ${columns.length}`);
    const record = emptyRecord();
    columns.forEach((column, c) => put(record, column.name, fromCellText(fields[c]!.text, column.type, `line ${r + 2}, column ${column.name}`)));
    return record;
  });
}

function fromXlsxCell(value: unknown, type: ColumnType, where: string): Json {
  if (value === null || value === undefined || value === '') return null;
  const wrong = (expected: string): Error => new Error(`${where}: expected ${expected}, the cell holds ${typeof value} ${JSON.stringify(value)}`);
  switch (type.type) {
    case 'boolean':
      if (typeof value !== 'boolean') throw wrong('a boolean cell');
      return value;
    case 'int32':
    case 'int64':
    case 'double':
      if (typeof value !== 'number') throw wrong('a numeric cell');
      return value;
    case 'string':
      if (typeof value !== 'string') throw wrong('a text cell');
      return value;
    case 'list':
    case 'struct': {
      if (typeof value !== 'string') throw wrong('JSON text');
      const parsed = JSON.parse(value) as Json;
      if (type.type === 'list' ? !Array.isArray(parsed) : !isPlainObject(parsed)) throw wrong(type.type === 'list' ? 'a JSON array' : 'a JSON object');
      return parsed;
    }
    case 'json':
      if (typeof value === 'number' || typeof value === 'boolean') return value;
      if (typeof value !== 'string') throw wrong('a number, boolean or text cell');
      return value.startsWith('{') || value.startsWith('[') ? (JSON.parse(value) as Json) : value;
  }
}

async function readWorkbook(bytes: Uint8Array, columns: readonly Column[]): Promise<JsonObject[]> {
  const { rows } = await readXlsx(bytes);
  const header = rows.shift();
  if (!header) throw new Error('the sheet has no header row');
  const expected = columns.map((column) => column.name);
  if (JSON.stringify(header) !== JSON.stringify(expected)) throw new Error(`header ${JSON.stringify(header)} is not the columns ${JSON.stringify(expected)}`);
  return rows.map((cells, r) => {
    const record = emptyRecord();
    columns.forEach((column, c) => put(record, column.name, fromXlsxCell(cells[c], column.type, `row ${r + 2}, column ${column.name}`)));
    return record;
  });
}

/** hyparquet returns int64 as BigInt; everything else is already JSON. */
function fromParquet(value: unknown): Json {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') {
    const number = Number(value);
    if (BigInt(number) !== value) throw new Error(`${value} does not fit a JavaScript number`);
    return number;
  }
  if (Array.isArray(value)) return value.map(fromParquet);
  if (isPlainObject(value)) {
    const record = emptyRecord();
    for (const key of Object.keys(value)) put(record, key, fromParquet(value[key]));
    return record;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  throw new Error(`unexpected ${typeof value} in a Parquet file`);
}

async function readParquet(bytes: Uint8Array, columns: readonly Column[]): Promise<JsonObject[]> {
  const rows = (await parquetReadObjects({ file: toArrayBuffer(bytes) })) as Record<string, unknown>[];
  const expected = columns.map((column) => column.name);
  return rows.map((row) => {
    const names = Object.keys(row);
    if (JSON.stringify(names) !== JSON.stringify(expected)) throw new Error(`columns ${JSON.stringify(names)} are not ${JSON.stringify(expected)}`);
    return fromParquet(row) as JsonObject;
  });
}

/**
 * Read a table back from the bytes of a file. JSON and NDJSON give the records as written.
 * The tabular formats give one value per column, `null` for an empty cell or NULL, typed by
 * the column declaration.
 */
export async function readTable(format: Format, bytes: Uint8Array, columns: readonly Column[]): Promise<JsonObject[]> {
  switch (format) {
    case 'json': {
      const value = JSON.parse(decode(bytes)) as unknown;
      if (!Array.isArray(value)) throw new Error('a JSON table must be an array of records');
      return value as JsonObject[];
    }
    case 'ndjson': {
      const text = decode(bytes);
      if (text === '') return [];
      if (!text.endsWith('\n')) throw new Error('the last NDJSON line is not terminated');
      return text
        .slice(0, -1)
        .split('\n')
        .map((line) => JSON.parse(line) as JsonObject);
    }
    case 'csv':
      return readDelimited(bytes, ',', columns);
    case 'tsv':
      return readDelimited(bytes, '\t', columns);
    case 'xlsx':
      return readWorkbook(bytes, columns);
    case 'parquet':
      return readParquet(bytes, columns);
  }
}

/** The key-value metadata of a Parquet file, as an object. */
export function parquetKeyValues(bytes: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { key, value } of parquetMetadata(toArrayBuffer(bytes)).key_value_metadata ?? []) out[key] = value ?? '';
  return out;
}

/** Number of rows a Parquet file declares in its footer. */
export function parquetRowCount(bytes: Uint8Array): number {
  return Number(parquetMetadata(toArrayBuffer(bytes)).num_rows);
}

// ---------------------------------------------------------------------------------------------
// What each format can carry
// ---------------------------------------------------------------------------------------------

/** A nested value as Parquet stores it: every declared field of a struct, NULL where absent. */
function asParquet(value: Json | undefined, type: ColumnType): Json {
  if (value === undefined || value === null) return null;
  switch (type.type) {
    case 'list':
      return Array.isArray(value) ? value.map((item) => asParquet(item, type.items)) : value;
    case 'struct': {
      if (!isPlainObject(value)) return value;
      const record = emptyRecord();
      for (const field of type.fields) put(record, field.name, asParquet(own(value as JsonObject, field.name), field.type));
      return record;
    }
    default:
      return value;
  }
}

/**
 * The records as a file of the given format can hand them back — the documented limits of the
 * format applied to what was simulated, and nothing else:
 *
 * - JSON and NDJSON: the records themselves;
 * - CSV, TSV, Excel: one value per column, `null` for an absent property, a null and an empty
 *   string alike; nested values intact (they are JSON text); in CSV and TSV the scalars of a
 *   mixed (`json`) column are their text;
 * - Parquet: one value per column and per declared field of a struct, `null` where absent.
 */
export function limited(format: Format, records: readonly JsonObject[], columns: readonly Column[]): JsonObject[] {
  if (format === 'json' || format === 'ndjson') return records.map((record) => structuredClone(record));
  return records.map((record) => {
    const out = emptyRecord();
    for (const column of columns) {
      const value = own(record, column.name);
      let limitedValue: Json;
      if (format === 'parquet') limitedValue = asParquet(value, column.type);
      else if (value === undefined || value === null || value === '') limitedValue = null;
      else if (column.type.type === 'json' && format !== 'xlsx' && typeof value !== 'object') limitedValue = String(value);
      else limitedValue = structuredClone(value);
      put(out, column.name, limitedValue);
    }
    const extra = Object.keys(record).filter((key) => !columns.some((column) => column.name === key));
    if (extra.length > 0) throw new Error(`a record has properties that are not columns: ${extra.join(', ')}`);
    return out;
  });
}

/** Does the format keep "absent" apart from null? */
export function keepsAbsent(format: Format): boolean {
  return !TEXT_FORMATS.includes(format) && format !== 'parquet';
}

// ---------------------------------------------------------------------------------------------
// Independent validation
// ---------------------------------------------------------------------------------------------

export interface Verdict {
  valid: boolean;
  errors: string;
}

/** Compile a set of schema documents with Ajv (draft 2020-12) and return a validator of whole tables. */
export function ajvValidator(schemas: readonly unknown[], rootId: string, options: { formats?: boolean } = {}): (table: unknown) => Verdict {
  const ajv = new Ajv2020({ strict: false, allErrors: false, validateFormats: options.formats === true });
  for (const schema of schemas) ajv.addSchema(schema as object);
  const validate = ajv.getSchema(rootId);
  if (!validate) throw new Error(`Ajv has no schema ${rootId}`);
  return (table) => {
    const valid = validate(table) === true;
    return { valid, errors: valid ? '' : JSON.stringify(validate.errors?.slice(0, 5)) };
  };
}

/** Ajv over the eleven files of the example, validating against its index schema. */
export function juniperValidator(): (table: unknown) => Verdict {
  return ajvValidator(
    juniperSchemas().map((document) => document.schema),
    JUNIPER_INDEX_ID,
  );
}

/** QuaC runs on Node 24 or newer. */
export const QUAC_SUPPORTED = Number(process.versions.node.split('.')[0]) >= 24;

/** Walk a JSON value, calling `visit` on every number in it. */
export function eachNumber(value: Json | undefined, visit: (x: number) => void): void {
  if (typeof value === 'number') visit(value);
  else if (Array.isArray(value)) for (const item of value) eachNumber(item, visit);
  else if (value !== null && typeof value === 'object') for (const key of Object.keys(value)) eachNumber(value[key], visit);
}
