/**
 * The Node.js additions: reading schema packages and specifications from disk, and simulating
 * straight into one file or into several parts.
 *
 * Run from the TypeScript sources there is no compiled worker script, so the parts are written
 * one after the other in this thread; the files must be the same either way.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FORMATS, SchemaSimError, Simulator, fileExtension, simulate, type Format, type JsonObject, type SchemaDocument, type SimulationSpec, type WriterOptions } from '../../src/index.js';
import { loadSchemas, loadSpec, looksLikeSchema, partPaths, simulateToFile, simulateToParts, type FileResult } from '../../src/node.js';
import {
  COHORT_SCHEMA,
  COHORT_SPEC,
  JUNIPER,
  JUNIPER_INDEX_FILE,
  JUNIPER_SCHEMAS,
  JUNIPER_SPEC_FILE,
  ajvValidator,
  decode,
  documents,
  juniperFiles,
  juniperSchemas,
  juniperSpec,
  juniperValidator,
  limited,
  parquetKeyValues,
  parquetRowCount,
  readTable,
  rejectionOf,
  temporaryDirectory,
} from './helpers.js';

const DRAFT = 'https://json-schema.org/draft/2020-12/schema';
const dir = temporaryDirectory();
let serial = 0;

/** A fresh directory below the temporary one. */
function fresh(name: string): string {
  const path = join(dir, `${++serial}-${name}`);
  mkdirSync(path, { recursive: true });
  return path;
}

/** Write a file (JSON unless text is given), making its directory. */
function put(path: string, value: unknown): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  return path;
}

/** The error an asynchronous call must fail with. */
async function failure(run: () => Promise<unknown>): Promise<SchemaSimError> {
  const error = await rejectionOf(run);
  expect(error).toBeInstanceOf(SchemaSimError);
  expect((error as SchemaSimError).name).toBe('SchemaSimError');
  return error as SchemaSimError;
}

const href = (file: string): string => pathToFileURL(file).href;
/** The eleven schema files of the example, as paths. */
const JUNIPER_PATHS = juniperFiles().map((file) => join(JUNIPER_SCHEMAS, file));
const bytesOf = (file: string): Uint8Array => new Uint8Array(readFileSync(file));

/** A one-table schema small enough to write by hand. */
function tableSchema(id: string, properties: Record<string, unknown>, more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    $schema: DRAFT,
    $id: id,
    type: 'array',
    ...more,
    items: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
  };
}

// ---------------------------------------------------------------------------------------------
// loadSchemas
// ---------------------------------------------------------------------------------------------

describe('loadSchemas()', () => {
  it('reads every schema file below a directory, each under its file: address', async () => {
    const loaded = await loadSchemas(JUNIPER_SCHEMAS);
    const files = JUNIPER_PATHS;
    expect(files).toHaveLength(11);
    expect(loaded.map((document) => document.uri).sort()).toEqual(files.map(href).sort());
    for (const file of files) {
      const document = loaded.find((candidate) => candidate.uri === href(file))!;
      expect(document.schema).toEqual(JSON.parse(readFileSync(file, 'utf8')));
    }
    // What was read from disk simulates the same table as the same documents held in memory.
    expect(simulate({ schemas: loaded, records: 25, seed: 3 })).toEqual(simulate({ schemas: juniperSchemas(), records: 25, seed: 3 }));
  });

  it('gives the same documents in the same order however the directory is written', async () => {
    const plain = await loadSchemas(JUNIPER_SCHEMAS);
    expect(await loadSchemas(`${JUNIPER_SCHEMAS}/`)).toEqual(plain);
    expect(await loadSchemas(relative(process.cwd(), JUNIPER_SCHEMAS))).toEqual(plain);
    expect(await loadSchemas(JUNIPER_SCHEMAS)).toEqual(plain);
  });

  it('given the index schema file, finds the files it refers to and puts the named file first', async () => {
    const loaded = await loadSchemas(JUNIPER_INDEX_FILE);
    expect(loaded[0]!.uri).toBe(href(JUNIPER_INDEX_FILE));
    expect(loaded.map((document) => document.uri).sort()).toEqual(JUNIPER_PATHS.map(href).sort());
    expect(simulate({ schemas: loaded, records: 25, seed: 3 })).toEqual(simulate({ schemas: juniperSchemas(), records: 25, seed: 3 }));
  });

  it('given a file, reads what it refers to directly or indirectly and nothing else', async () => {
    const root = fresh('package');
    const index = put(
      join(root, 'table.schema.json'),
      tableSchema('https://example.org/schemasim-load/table.schema.json', {
        id: { type: 'string', pattern: '^P[0-9]{3}$' },
        answer: { $ref: 'parts/answers.json#/$defs/yes_no' },
      }),
    );
    const answers = put(join(root, 'parts', 'answers.json'), {
      $schema: DRAFT,
      $id: 'https://example.org/schemasim-load/parts/answers.json',
      $defs: { yes_no: { oneOf: [{ $ref: '../shared/codes.json#/$defs/no' }, { $ref: '../shared/codes.json#/$defs/yes' }] } },
    });
    const codes = put(join(root, 'shared', 'codes.json'), {
      $schema: DRAFT,
      $id: 'https://example.org/schemasim-load/shared/codes.json',
      $defs: { no: { const: 0, title: 'No' }, yes: { const: 1, title: 'Yes' } },
    });
    // Neighbours that the named file does not refer to: another table, data, and a file that is not JSON.
    put(join(root, 'other.schema.json'), tableSchema('https://example.org/schemasim-load/other.schema.json', { x: { type: 'integer', minimum: 0, maximum: 9 } }));
    put(join(root, 'rows.json'), [{ id: 'P001', answer: 1 }]);
    put(join(root, 'notes.txt'), 'not JSON at all {');

    const loaded = await loadSchemas(index);
    expect(loaded.map((document) => document.uri)).toEqual([href(index), href(answers), href(codes)]);
    const records = simulate({ schemas: loaded, records: 40, seed: 1 });
    expect(new Set(records.map((record) => record.answer))).toEqual(new Set([0, 1]));
  });

  it('given a file whose references are addresses, finds them by $id and still simulates the named table', async () => {
    // schemasim simulate --help: "its index schema file (the files it refers to are found automatically)"
    const root = fresh('by-id');
    const index = put(
      join(root, 'pkg', 'a', 'a.schema.json'),
      tableSchema('https://example.org/schemasim-ids/a/a.schema.json', {
        id: { type: 'string', pattern: '^A[0-9]{3}$' },
        answer: { $ref: 'https://example.org/schemasim-ids/a/defs.json#/$defs/yes_no' },
      }),
    );
    const defs = put(join(root, 'pkg', 'a', 'defs.json'), {
      $schema: DRAFT,
      $id: 'https://example.org/schemasim-ids/a/defs.json',
      $defs: { yes_no: { oneOf: [{ const: 0, title: 'No' }, { const: 1, title: 'Yes' }] } },
    });
    // Other tables live near by; they are none of the named file's business.
    put(join(root, 'pkg', 'b', 'b.schema.json'), tableSchema('https://example.org/schemasim-ids/b/b.schema.json', { x: { type: 'integer', minimum: 0, maximum: 9 } }));
    put(join(root, 'unrelated.schema.json'), tableSchema('https://example.org/elsewhere/unrelated.schema.json', { y: { type: 'integer', minimum: 0, maximum: 9 } }));

    const loaded = await loadSchemas(index);
    expect(loaded[0]!.uri).toBe(href(index));
    expect(loaded.map((document) => document.uri)).toContain(href(defs));
    // The file that was named is the one to simulate.
    const error = await rejectionOf(async () => simulate({ schemas: loaded, records: 30, seed: 1 }));
    expect(error).toBeUndefined();
    const records = simulate({ schemas: loaded, records: 30, seed: 1 });
    expect(Object.keys(records[0]!)).toEqual(['id', 'answer']);
    // A single schema file "together with the files it refers to, directly or indirectly".
    expect(loaded.map((document) => document.uri).sort()).toEqual([href(index), href(defs)].sort());
  });

  it('leaves out JSON files that are not schemas: data, configuration and a specification kept beside the schemas', async () => {
    const root = fresh('mixed');
    const schema = put(join(root, 'table.schema.json'), tableSchema('https://example.org/schemasim-mixed/table.schema.json', { n: { type: 'integer', minimum: 1, maximum: 6 } }));
    put(join(root, 'rows.json'), [{ n: 1 }, { n: 2 }]);
    put(join(root, 'settings.json'), { name: 'study', version: 3, private: true });
    put(join(root, 'readme.txt'), 'plain text');
    // What "schemasim init" writes: a specification that points editors at its own JSON Schema.
    put(join(root, 'study.spec.json'), { $schema: 'https://jeyabbalas.github.io/schemasim/spec.schema.json', records: 10, variables: { n: { mean: 3, sd: 1 } } });
    const loaded = await loadSchemas(root);
    expect(loaded.map((document) => document.uri)).toEqual([href(schema)]);
  });

  it('reads a file that starts with a byte-order mark', async () => {
    const root = fresh('bom');
    const schema = tableSchema('https://example.org/schemasim-bom/table.schema.json', { n: { type: 'integer', minimum: 1, maximum: 6 } });
    const file = put(join(root, 'table.schema.json'), `﻿${JSON.stringify(schema)}`);
    expect(await loadSchemas(file)).toEqual([{ uri: href(file), schema }]);
    expect(await loadSchemas(root)).toEqual([{ uri: href(file), schema }]);
  });

  it('fails with an "io" error that names the path when there is nothing there', async () => {
    const missing = join(dir, 'no-such-folder', 'table.schema.json');
    const error = await failure(() => loadSchemas(missing));
    expect(error.code).toBe('io');
    expect(error.message).toContain(missing);
  });

  it('fails with a "schema" error that names the file when the file is not a schema', async () => {
    const root = fresh('not-a-schema');
    for (const [name, value] of [
      ['rows.json', [{ a: 1 }]],
      ['settings.json', { name: 'study', version: 3 }],
      ['number.json', 12],
    ] as const) {
      const file = put(join(root, name), value);
      const error = await failure(() => loadSchemas(file));
      expect(error.code, name).toBe('schema');
      expect(error.message, name).toContain(file);
    }
  });

  it('fails with a "schema" error that names the file when the file is not valid JSON', async () => {
    const root = fresh('broken');
    const file = put(join(root, 'table.schema.json'), '{ "type": "array", ');
    const error = await failure(() => loadSchemas(file));
    expect(error.code).toBe('schema');
    expect(error.message).toContain(file);
    expect(error.message).toMatch(/JSON/);
    // The same file inside a directory that is loaded as a whole.
    const inDirectory = await failure(() => loadSchemas(root));
    expect(inDirectory.code).toBe('schema');
    expect(inDirectory.message).toContain(file);
  });

  it('fails with a "schema" error for a directory without a single schema', async () => {
    const empty = fresh('empty');
    const error = await failure(() => loadSchemas(empty));
    expect(error.code).toBe('schema');
    expect(error.message).toContain(empty);
    const dataOnly = fresh('data-only');
    put(join(dataOnly, 'rows.json'), [{ a: 1 }]);
    expect((await failure(() => loadSchemas(dataOnly))).code).toBe('schema');
  });
});

describe('looksLikeSchema()', () => {
  it('tells a JSON Schema from data and configuration', () => {
    expect(looksLikeSchema({ $schema: DRAFT, type: 'array', items: {} })).toBe(true);
    expect(looksLikeSchema({ $schema: 'http://json-schema.org/draft-07/schema#' })).toBe(true);
    expect(looksLikeSchema({ type: 'object', properties: { a: { type: 'string' } } })).toBe(true);
    expect(looksLikeSchema({ $defs: { a: { const: 1 } } })).toBe(true);
    for (const file of JUNIPER_PATHS) expect(looksLikeSchema(JSON.parse(readFileSync(file, 'utf8'))), file).toBe(true);
    for (const value of [null, 12, 'text', true, [], [{ a: 1 }], { name: 'study', version: 3 }, { rows: [{ a: 1 }] }]) {
      expect(looksLikeSchema(value), JSON.stringify(value)).toBe(false);
    }
  });

  it('does not take a specification for a schema', () => {
    expect(looksLikeSchema(JSON.parse(readFileSync(JUNIPER_SPEC_FILE, 'utf8')))).toBe(false);
    expect(looksLikeSchema({ $schema: 'https://jeyabbalas.github.io/schemasim/spec.schema.json', variables: {} })).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// loadSpec
// ---------------------------------------------------------------------------------------------

describe('loadSpec()', () => {
  it('reads a specification file as it is', async () => {
    expect(await loadSpec(JUNIPER_SPEC_FILE)).toEqual(JSON.parse(readFileSync(JUNIPER_SPEC_FILE, 'utf8')));
    expect(await loadSpec(relative(process.cwd(), JUNIPER_SPEC_FILE))).toEqual(juniperSpec());
    const withMark = put(join(fresh('spec'), 'bom.spec.json'), `﻿${JSON.stringify({ records: 3 })}`);
    expect(await loadSpec(withMark)).toEqual({ records: 3 });
  });

  it('fails with an "io" error that names the path when the file cannot be read', async () => {
    const missing = join(dir, 'no-such.spec.json');
    const error = await failure(() => loadSpec(missing));
    expect(error.code).toBe('io');
    expect(error.message).toContain(missing);
    // A directory is not a file either.
    const directory = await failure(() => loadSpec(JUNIPER));
    expect(directory.code).toBe('io');
    expect(directory.message).toContain(JUNIPER);
  });

  it('fails with a "spec" error that names the file when it is not valid JSON', async () => {
    const file = put(join(fresh('spec'), 'broken.spec.json'), '{ "records": 10, }');
    const error = await failure(() => loadSpec(file));
    expect(error.code).toBe('spec');
    expect(error.message).toContain(file);
    expect(error.message).toMatch(/JSON/);
  });

  it.each([
    ['a list', '[]'],
    ['null', 'null'],
    ['a number', '12'],
    ['text', '"records"'],
  ])('fails with a "spec" error when the file holds %s', async (_name, text) => {
    const file = put(join(fresh('spec'), 'wrong.spec.json'), text);
    const error = await failure(() => loadSpec(file));
    expect(error.code).toBe('spec');
    expect(error.message).toContain(file);
  });
});

// ---------------------------------------------------------------------------------------------
// simulateToFile
// ---------------------------------------------------------------------------------------------

const cohort = (): SchemaDocument[] => documents(COHORT_SCHEMA, 'cohort.schema.json');
const COHORT_SEED = 42;
const N = 60;

describe('simulateToFile()', () => {
  const expected = simulate({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED, records: N });
  const columns = new Simulator({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED }).columns();

  it.each([
    ['cohort.json', 'json'],
    ['cohort.ndjson', 'ndjson'],
    ['cohort.jsonl', 'ndjson'],
    ['cohort.csv', 'csv'],
    ['cohort.tsv', 'tsv'],
    ['cohort.tab', 'tsv'],
    ['cohort.xlsx', 'xlsx'],
    ['cohort.parquet', 'parquet'],
    ['cohort.pq', 'parquet'],
    ['COHORT.CSV', 'csv'],
    ['cohort.v2.Parquet', 'parquet'],
  ] as const)('writes %s in the format its extension names (%s)', async (name, format) => {
    const output = join(fresh('extension'), name);
    const result = await simulateToFile({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED, records: N, output });
    expect(result).toMatchObject({ path: output, format, records: N, start: 0 });
    expect(result.bytes).toBe(statSync(output).size);
    expect(result.bytes).toBeGreaterThan(0);
    expect(result.milliseconds).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(result.retried) && result.retried >= 0).toBe(true);
    expect(Array.isArray(result.issues)).toBe(true);
    // The file holds the records that simulate() gives for the same settings.
    expect(await readTable(format, bytesOf(output), columns)).toEqual(limited(format, expected, columns));
  });

  it('writes the format that is named, whatever the extension', async () => {
    const root = fresh('named-format');
    const asCsv = await simulateToFile({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED, records: N, output: join(root, 'cohort.txt'), format: 'csv' });
    expect(asCsv.format).toBe('csv');
    expect(await readTable('csv', bytesOf(asCsv.path), columns)).toEqual(limited('csv', expected, columns));
    const asLines = await simulateToFile({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED, records: N, output: join(root, 'cohort.json'), format: 'ndjson' });
    expect(asLines.format).toBe('ndjson');
    expect(decode(bytesOf(asLines.path)).trimEnd().split('\n').map((line) => JSON.parse(line) as JsonObject)).toEqual(expected);
    const bare = await simulateToFile({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED, records: N, output: join(root, 'cohort'), format: 'parquet' });
    expect(bare.format).toBe('parquet');
    expect(parquetRowCount(bytesOf(bare.path))).toBe(N);
  });

  it.each(['cohort.txt', 'cohort', 'cohort.json.bak', 'cohort.xls'])('refuses %s, whose name does not tell the format, as a usage error', async (name) => {
    const output = join(fresh('unknown-extension'), name);
    const error = await failure(() => simulateToFile({ schemas: cohort(), records: 5, output }));
    expect(error.code).toBe('usage');
    expect(error.message).toContain(output);
    for (const format of FORMATS) expect(error.message).toContain(fileExtension(format));
    expect(existsSync(output)).toBe(false);
  });

  it('refuses a format that does not exist as a usage error', async () => {
    const output = join(fresh('unknown-format'), 'cohort.json');
    const error = await failure(() => simulateToFile({ schemas: cohort(), records: 5, output, format: 'xml' as Format }));
    expect(error.code).toBe('usage');
    expect(error.message).toContain('xml');
    expect(existsSync(output)).toBe(false);
  });

  it('refuses an option that the format does not take as a usage error, with the writer\'s own words', async () => {
    // docs/api.md: "Everything schemasim throws on purpose is a `SchemaSimError`"; `usage`: "an argument is wrong".
    const root = fresh('writer-options');
    const cases: Array<{ file: string; writer: WriterOptions; says: RegExp }> = [
      { file: 'a.json', writer: { indent: 99 }, says: /indent/ },
      { file: 'b.parquet', writer: { compression: 'zip' as never }, says: /compression/i },
      { file: 'c.parquet', writer: { rowGroupSize: 0 }, says: /rowGroupSize/ },
      { file: 'd.xlsx', writer: { sheetName: 'a/b' }, says: /sheet name/i },
    ];
    for (const { file, writer, says } of cases) {
      const error = await failure(() => simulateToFile({ schemas: cohort(), records: 5, output: join(root, file), writer }));
      expect(error.code, file).toBe('usage');
      expect(error.message, file).toMatch(says);
    }
  });

  it('refuses more records than an Excel sheet holds as a usage error', async () => {
    // docs/api.md: "An Excel sheet holds at most 1,048,575 records under its header row; asking for more is an error."
    const narrow: SchemaDocument[] = [
      {
        uri: 'narrow.schema.json',
        schema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          $id: 'https://example.org/schemasim-api/narrow.schema.json',
          type: 'array',
          items: { type: 'object', properties: { v: { enum: [0, 1] } }, required: ['v'], additionalProperties: false },
        },
      },
    ];
    const output = join(fresh('excel-limit'), 'big.xlsx');
    const started = performance.now();
    const error = await failure(() => simulateToFile({ schemas: narrow, records: 1_048_576, output, validate: false }));
    expect(error.code).toBe('usage');
    expect(error.message).toMatch(/1,048,575/);
    // Said before anything is simulated or written.
    expect(performance.now() - started).toBeLessThan(1500);
    expect(existsSync(output)).toBe(false);
  });

  it('leaves no half-written file behind when a table cannot be finished', async () => {
    // Three possible rows that must all differ: the fourth record cannot be drawn, after the first three were written.
    const three: SchemaDocument[] = [
      {
        uri: 'three.schema.json',
        schema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'array',
          uniqueItems: true,
          items: { type: 'object', properties: { v: { enum: [1, 2, 3] } }, required: ['v'], additionalProperties: false },
        },
      },
    ];
    const root = fresh('unfinished');
    for (const format of ['csv', 'ndjson', 'json', 'parquet', 'xlsx'] as const) {
      const output = join(root, `rows.${format}`);
      const error = await failure(() => simulateToFile({ schemas: three, records: 10, output }));
      expect(error.code, format).toBe('generation');
      expect(existsSync(output), `${format}: the unfinished file is removed`).toBe(false);
    }
    // A table that can be finished is written as before, and an existing file is replaced.
    const output = join(root, 'rows.csv');
    writeFileSync(output, 'old content');
    const result = await simulateToFile({ schemas: three, records: 3, output });
    expect(result.records).toBe(3);
    expect(readFileSync(output, 'utf8').trim().split('\n')).toHaveLength(4);
  });

  it('does not remove a file it could not open', async () => {
    const root = fresh('not-opened');
    const folder = join(root, 'taken.csv');
    mkdirSync(folder);
    writeFileSync(join(folder, 'inside.txt'), 'kept');
    const error = await failure(() => simulateToFile({ schemas: cohort(), records: 5, output: folder }));
    expect(error.code).toBe('io');
    expect(readFileSync(join(folder, 'inside.txt'), 'utf8')).toBe('kept');
  });

  it('writes as many records as the specification says, else 100', async () => {
    const root = fresh('default-records');
    const fromSpec = await simulateToFile({ schemas: cohort(), spec: COHORT_SPEC, output: join(root, 'spec.ndjson') });
    expect(fromSpec.records).toBe(COHORT_SPEC.records);
    expect(decode(bytesOf(fromSpec.path)).trimEnd().split('\n')).toHaveLength(COHORT_SPEC.records!);
    const plain = await simulateToFile({ schemas: cohort(), output: join(root, 'plain.ndjson') });
    expect(plain.records).toBe(100);
    // An explicit number beats the specification's.
    expect((await simulateToFile({ schemas: cohort(), spec: COHORT_SPEC, records: 7, output: join(root, 'seven.ndjson') })).records).toBe(7);
  });

  it('starts at the record that is asked for, so that several runs make one dataset', async () => {
    const root = fresh('start');
    const first = await simulateToFile({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED, records: 40, output: join(root, 'first.json') });
    const second = await simulateToFile({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED, records: N - 40, start: 40, output: join(root, 'second.json') });
    expect(first).toMatchObject({ start: 0, records: 40 });
    expect(second).toMatchObject({ start: 40, records: N - 40 });
    const together = [...(JSON.parse(readFileSync(first.path, 'utf8')) as JsonObject[]), ...(JSON.parse(readFileSync(second.path, 'utf8')) as JsonObject[])];
    expect(together).toEqual(expected);
  });

  it('passes the options of the format on to the writer', async () => {
    const root = fresh('writer');
    const pretty = await simulateToFile({ schemas: cohort(), seed: 1, records: 3, output: join(root, 'pretty.json'), writer: { indent: 2 } });
    const text = readFileSync(pretty.path, 'utf8');
    expect(JSON.parse(text)).toEqual(simulate({ schemas: cohort(), seed: 1, records: 3 }));
    expect(text).toMatch(/\n {2,}"id": /);
    const tagged = await simulateToFile({ schemas: cohort(), seed: 1, records: 3, output: join(root, 'tagged.parquet'), writer: { metadata: { study: 'pilot' } } });
    expect(parquetKeyValues(bytesOf(tagged.path)).study).toBe('pilot');
  });

  it('says in a Parquet file that the data are simulated, with the seed and the records it holds', async () => {
    const output = join(fresh('provenance'), 'cohort.parquet');
    await simulateToFile({ schemas: cohort(), spec: COHORT_SPEC, seed: 'a text seed', records: 12, start: 30, output });
    const note = JSON.parse(parquetKeyValues(bytesOf(output)).schemasim!) as Record<string, unknown>;
    expect(note).toMatchObject({ simulated: true, seed: 'a text seed', firstRecord: 30, records: 12 });
    expect(String(note.generator)).toMatch(/schemasim \d+\.\d+\.\d+/);
  });

  it('reports progress up to the number of records', async () => {
    const calls: Array<[number, number]> = [];
    const output = join(fresh('progress'), 'cohort.csv');
    await simulateToFile({ schemas: cohort(), seed: 1, records: 5000, validate: false, output, onProgress: (written, total) => calls.push([written, total]) });
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.every(([, total]) => total === 5000)).toBe(true);
    expect(calls.map(([written]) => written)).toEqual([...calls.map(([written]) => written)].sort((a, b) => a - b));
    expect(calls.at(-1)).toEqual([5000, 5000]);
  });

  it('hands back the remarks about the specification', async () => {
    const output = join(fresh('remarks'), 'cohort.json');
    const spec: SimulationSpec = { variables: { sex: { probabilities: { Male: 0.2, Female: 0.2 } } } };
    const result = await simulateToFile({ schemas: cohort(), spec, records: 5, output });
    expect(result.issues.map((issue) => `${issue.severity} ${issue.code}`)).toEqual(['warning probabilities-rescaled']);
  });

  it('fails with a "spec" error that carries the issues, and writes nothing, for a specification with errors', async () => {
    const output = join(fresh('faulty'), 'cohort.csv');
    const spec = { variables: { agee: { mean: 50, sd: 10 } } } as SimulationSpec;
    const error = await failure(() => simulateToFile({ schemas: cohort(), spec, records: 5, output }));
    expect(error.code).toBe('spec');
    expect(error.message).toContain('agee');
    expect((error.details as { issues: Array<{ code: string }> }).issues.map((issue) => issue.code)).toContain('unknown-variable');
    expect(existsSync(output)).toBe(false);
  });

  it('fails with a usage error for a number of records the table cannot have', async () => {
    const root = fresh('counts');
    for (const records of [-1, 2.5, Number.NaN]) {
      const error = await failure(() => simulateToFile({ schemas: cohort(), records, output: join(root, 'cohort.json') }));
      expect(error.code, String(records)).toBe('usage');
    }
    // Ten thousand identifiers of the form C0000 exist.
    const tooMany = await failure(() => simulateToFile({ schemas: cohort(), records: 10_001, output: join(root, 'cohort.json') }));
    expect(tooMany.code).toBe('usage');
    expect(tooMany.message).toMatch(/10,000/);
    expect(existsSync(join(root, 'cohort.json'))).toBe(false);
  });

  it('fails with an "io" error that names the path when the file cannot be written', async () => {
    const root = fresh('unwritable');
    mkdirSync(join(root, 'taken.json'));
    const error = await failure(() => simulateToFile({ schemas: cohort(), records: 5, output: join(root, 'taken.json') }));
    expect(error.code).toBe('io');
    expect(error.message).toContain(join(root, 'taken.json'));
  });
});

// ---------------------------------------------------------------------------------------------
// partPaths and simulateToParts
// ---------------------------------------------------------------------------------------------

describe('partPaths()', () => {
  it('names the parts after the output, numbered from one', () => {
    // The example of its documentation.
    expect(partPaths('cohort.parquet', 8)[0]).toBe('cohort.part-0001-of-0008.parquet');
    expect(partPaths('cohort.parquet', 8)).toHaveLength(8);
    expect(partPaths('cohort.parquet', 8).at(-1)).toBe('cohort.part-0008-of-0008.parquet');
    expect(partPaths(join('out', 'dir', 'cohort.csv'), 3)).toEqual([
      join('out', 'dir', 'cohort.part-0001-of-0003.csv'),
      join('out', 'dir', 'cohort.part-0002-of-0003.csv'),
      join('out', 'dir', 'cohort.part-0003-of-0003.csv'),
    ]);
    expect(partPaths('a.b.c.tsv', 2)).toEqual(['a.b.c.part-0001-of-0002.tsv', 'a.b.c.part-0002-of-0002.tsv']);
    expect(partPaths('cohort', 2, 'json')).toEqual(['cohort.part-0001-of-0002.json', 'cohort.part-0002-of-0002.json']);
  });

  it('gives names that sort in the order of the parts, however many there are', () => {
    for (const parts of [1, 9, 10, 99, 100, 12_345]) {
      const names = partPaths(join(dir, 'x.json'), parts);
      expect(names).toHaveLength(parts);
      expect(new Set(names).size).toBe(parts);
      expect([...names].sort()).toEqual(names);
    }
  });
});

/** The records of part files, read back and joined in the order of the parts. */
async function joined(results: readonly FileResult[], columns: ReturnType<Simulator['columns']>): Promise<JsonObject[]> {
  const out: JsonObject[] = [];
  for (const result of results) out.push(...(await readTable(result.format, bytesOf(result.path), columns)));
  return out;
}

describe('simulateToParts()', () => {
  const columns = new Simulator({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED }).columns();
  const expected = simulate({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED, records: N });

  it.each(FORMATS)('writes %s parts that, joined in order, are the dataset of a single file', async (format) => {
    const root = fresh(`parts-${format}`);
    const output = join(root, `cohort${fileExtension(format)}`);
    const results = await simulateToParts({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED, records: N, output, parts: 4 });
    // The files are the ones partPaths() names, and no others.
    expect(results.map((result) => result.path)).toEqual(partPaths(output, 4));
    expect(readdirSync(root).sort()).toEqual(partPaths(`cohort${fileExtension(format)}`, 4));
    // The record counts add up, and each part starts where the one before it stopped.
    expect(results.reduce((sum, result) => sum + result.records, 0)).toBe(N);
    let next = 0;
    for (const result of results) {
      expect(result).toMatchObject({ format, start: next, bytes: statSync(result.path).size });
      expect(result.records).toBe(N / 4);
      next += result.records;
    }
    const single = await simulateToFile({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED, records: N, output: join(root, `single${fileExtension(format)}`) });
    const whole = await readTable(format, bytesOf(single.path), columns);
    expect(await joined(results, columns)).toEqual(whole);
    expect(whole).toEqual(limited(format, expected, columns));
  });

  it('splits a number of records that does not divide evenly, and counts on from "start"', async () => {
    const root = fresh('uneven');
    const results = await simulateToParts({ schemas: cohort(), spec: COHORT_SPEC, seed: COHORT_SEED, records: 10, start: 50, output: join(root, 'cohort.ndjson'), parts: 3 });
    expect(results.map((result) => result.records).sort()).toEqual([3, 3, 4]);
    expect(results.reduce((sum, result) => sum + result.records, 0)).toBe(10);
    expect(results[0]!.start).toBe(50);
    for (let i = 1; i < results.length; i++) expect(results[i]!.start).toBe(results[i - 1]!.start + results[i - 1]!.records);
    expect(await joined(results, columns)).toEqual(expected.slice(50, 60));
  });

  it('takes the number of records from the specification, else 100', async () => {
    const root = fresh('default-parts');
    const fromSpec = await simulateToParts({ schemas: cohort(), spec: COHORT_SPEC, output: join(root, 'spec.ndjson'), parts: 2 });
    expect(fromSpec.reduce((sum, result) => sum + result.records, 0)).toBe(COHORT_SPEC.records);
    const plain = await simulateToParts({ schemas: cohort(), output: join(root, 'plain.ndjson'), parts: 3 });
    expect(plain.reduce((sum, result) => sum + result.records, 0)).toBe(100);
    expect(await joined(plain, columns)).toEqual(simulate({ schemas: cohort() }));
  });

  it('writes one part as a part file too, and the same files with one worker as with many', async () => {
    const root = fresh('workers');
    const one = await simulateToParts({ schemas: cohort(), seed: 3, records: 9, output: join(root, 'one.csv'), parts: 1 });
    expect(one.map((result) => result.path)).toEqual(partPaths(join(root, 'one.csv'), 1));
    const few = await simulateToParts({ schemas: cohort(), seed: 3, records: 30, output: join(root, 'few.csv'), parts: 3, workers: 1 });
    const many = await simulateToParts({ schemas: cohort(), seed: 3, records: 30, output: join(root, 'many.csv'), parts: 3, workers: 3 });
    expect(few.map((result) => readFileSync(result.path, 'utf8'))).toEqual(many.map((result) => readFileSync(result.path, 'utf8')));
  });

  it('names the format of the parts when the output has no extension', async () => {
    const root = fresh('named');
    const results = await simulateToParts({ schemas: cohort(), seed: 3, records: 6, output: join(root, 'cohort'), format: 'tsv', parts: 2 });
    expect(results.map((result) => result.path)).toEqual(partPaths(join(root, 'cohort'), 2, 'tsv'));
    expect(results.every((result) => result.format === 'tsv' && result.path.endsWith('.tsv'))).toBe(true);
  });

  it('says in each Parquet part which records it holds', async () => {
    const root = fresh('parquet-parts');
    const results = await simulateToParts({ schemas: cohort(), seed: 9, records: 25, output: join(root, 'cohort.parquet'), parts: 2 });
    for (const result of results) {
      const note = JSON.parse(parquetKeyValues(bytesOf(result.path)).schemasim!) as Record<string, unknown>;
      expect(note).toMatchObject({ simulated: true, seed: 9, firstRecord: result.start, records: result.records });
      expect(parquetRowCount(bytesOf(result.path))).toBe(result.records);
    }
  });

  it('reports progress over all parts together', async () => {
    const calls: Array<[number, number]> = [];
    await simulateToParts({
      schemas: cohort(),
      seed: 1,
      records: 9000,
      validate: false,
      output: join(fresh('parts-progress'), 'cohort.csv'),
      parts: 3,
      onProgress: (written, total) => calls.push([written, total]),
    });
    expect(calls.every(([, total]) => total === 9000)).toBe(true);
    expect(calls.every(([written]) => written >= 0 && written <= 9000)).toBe(true);
    expect(calls.at(-1)).toEqual([9000, 9000]);
  });

  it('writes the Juniper Ridge example in parts that are valid and equal to the whole', async () => {
    const root = fresh('juniper');
    const schemas = await loadSchemas(JUNIPER_INDEX_FILE);
    const spec = await loadSpec(JUNIPER_SPEC_FILE);
    const results = await simulateToParts({ schemas, spec, seed: 8, records: 90, output: join(root, 'juniper.json'), parts: 3 });
    const together = results.flatMap((result) => JSON.parse(readFileSync(result.path, 'utf8')) as JsonObject[]);
    expect(together).toEqual(simulate({ schemas, spec, seed: 8, records: 90 }));
    expect(juniperValidator()(together)).toEqual({ valid: true, errors: '' });
    expect(new Set(together.map((record) => record.participant_id)).size).toBe(90);
  });

  it('keeps the rows of a table without duplicates different across the parts', async () => {
    // "Record number k is the same record whichever part it lands in, so the parts together are
    // exactly the dataset that simulateToFile would have written in one piece."
    const schema = tableSchema(
      'https://example.org/schemasim-parts/distinct.schema.json',
      { a: { type: 'integer', minimum: 1, maximum: 20 }, b: { type: 'integer', minimum: 1, maximum: 20 } },
      { uniqueItems: true },
    );
    const schemas = (): SchemaDocument[] => documents(schema, 'distinct.schema.json');
    const root = fresh('distinct');
    const results = await simulateToParts({ schemas: schemas(), seed: 1, records: 100, output: join(root, 'rows.json'), parts: 4 });
    const together = results.flatMap((result) => JSON.parse(readFileSync(result.path, 'utf8')) as JsonObject[]);
    const single = await simulateToFile({ schemas: schemas(), seed: 1, records: 100, output: join(root, 'single.json') });
    const whole = JSON.parse(readFileSync(single.path, 'utf8')) as JsonObject[];
    expect(new Set(whole.map((row) => JSON.stringify(row))).size).toBe(100);
    expect(new Set(together.map((row) => JSON.stringify(row))).size).toBe(100);
    expect(ajvValidator([schema], schema.$id as string)(together)).toEqual({ valid: true, errors: '' });
    expect(together).toEqual(whole);
  });

  it('keeps the rows of a table without duplicates different from one run to the next ("start")', async () => {
    // schemasim simulate --help, --start: "to produce one dataset in several runs"
    const schema = tableSchema(
      'https://example.org/schemasim-parts/distinct.schema.json',
      { a: { type: 'integer', minimum: 1, maximum: 20 }, b: { type: 'integer', minimum: 1, maximum: 20 } },
      { uniqueItems: true },
    );
    const simulator = new Simulator({ schemas: documents(schema, 'distinct.schema.json'), seed: 1 });
    const whole = simulator.records(100);
    expect(simulator.records(50, 50)).toEqual(whole.slice(50));
    expect(whole.map((_, k) => simulator.record(k))).toEqual(whole);
  });

  it('splits a table that needs a minimum number of rows', async () => {
    const schema = tableSchema('https://example.org/schemasim-parts/minimum.schema.json', { n: { type: 'integer', minimum: 1, maximum: 1000 } }, { minItems: 10 });
    const schemas = (): SchemaDocument[] => documents(schema, 'minimum.schema.json');
    const root = fresh('minimum');
    // Twelve rows are enough for the table; no part of four has to be a table by itself.
    const results = await simulateToParts({ schemas: schemas(), seed: 1, records: 12, output: join(root, 'rows.json'), parts: 3 });
    const together = results.flatMap((result) => JSON.parse(readFileSync(result.path, 'utf8')) as JsonObject[]);
    expect(together).toEqual(simulate({ schemas: schemas(), seed: 1, records: 12 }));
    // Fewer than the table needs is refused for the whole, before anything is written.
    const error = await failure(() => simulateToParts({ schemas: schemas(), seed: 1, records: 6, output: join(root, 'few.json'), parts: 2 }));
    expect(error.code).toBe('usage');
    expect(readdirSync(root).filter((name) => name.startsWith('few'))).toEqual([]);
  });

  it.each([0, -1, 2.5, Number.NaN])('refuses %s parts as a usage error', async (parts) => {
    const root = fresh('bad-parts');
    const error = await failure(() => simulateToParts({ schemas: cohort(), records: 10, output: join(root, 'cohort.csv'), parts }));
    expect(error.code).toBe('usage');
    expect(readdirSync(root)).toEqual([]);
  });

  it('refuses more parts than records, a name without a format, and a specification with errors, before writing anything', async () => {
    const root = fresh('refused');
    const tooMany = await failure(() => simulateToParts({ schemas: cohort(), records: 3, output: join(root, 'cohort.csv'), parts: 5 }));
    expect(tooMany.code).toBe('usage');
    expect(tooMany.message).toMatch(/3/);
    expect(tooMany.message).toMatch(/5/);
    const noFormat = await failure(() => simulateToParts({ schemas: cohort(), records: 10, output: join(root, 'cohort.dat'), parts: 2 }));
    expect(noFormat.code).toBe('usage');
    const faulty = await failure(() => simulateToParts({ schemas: cohort(), spec: { variables: { agee: { mean: 1, sd: 1 } } } as SimulationSpec, records: 10, output: join(root, 'cohort.csv'), parts: 2 }));
    expect(faulty.code).toBe('spec');
    expect(readdirSync(root)).toEqual([]);
  });
});
