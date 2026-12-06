/**
 * The command as it is shipped: the package is built (with its own build configuration) into
 * a temporary directory and `cli.js` is run as a separate process. This is where the things
 * that only exist in the built package are tested: the exit status of the process, the worker
 * threads of `--parts`, and a reader that closes the pipe early.
 *
 * The build goes to a temporary directory, never to `dist/`. Without the build tool the tests
 * are skipped.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { simulate, version, type Column, type JsonObject, type SchemaDocument } from '../../src/index.js';
import { Simulator } from '../../src/index.js';
import { loadSchemas, partPaths } from '../../src/node.js';
import { COHORT_SCHEMA, COHORT_SPEC, JUNIPER_SCHEMAS, REPOSITORY, limited, parquetKeyValues, parquetRowCount, readTable, temporaryDirectory } from '../api/helpers.js';
import { put } from './helpers.js';

/** The build tool's own command-line script, when it is installed. */
function buildTool(): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(REPOSITORY, 'node_modules', 'tsup', 'package.json'), 'utf8')) as { bin?: string | Record<string, string> };
    const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.tsup;
    const script = bin === undefined ? undefined : join(REPOSITORY, 'node_modules', 'tsup', bin);
    return script !== undefined && existsSync(script) ? script : undefined;
  } catch {
    return undefined;
  }
}

const TSUP = buildTool();
if (!TSUP) console.warn('test/cli/binary.test.ts: skipped, the build tool (tsup) is not installed, so the command cannot be built.');

const dir = temporaryDirectory();
const BUILD = join(dir, 'package');
const DIST = join(BUILD, 'dist');
const CLI = join(DIST, 'cli.js');
let serial = 0;
/** A fresh directory below the temporary one. */
function fresh(): string {
  const folder = join(dir, `run-${++serial}`);
  mkdirSync(folder, { recursive: true });
  return folder;
}

const SCHEMA = put(join(dir, 'cohort', 'cohort.schema.json'), COHORT_SCHEMA);
const SPEC = put(join(dir, 'specs', 'cohort.spec.json'), COHORT_SPEC);
const FAULTY_SPEC = put(join(dir, 'specs', 'faulty.spec.json'), { variables: { agee: { mean: 50, sd: 10 } } });
/** A table of one small column: quick to simulate in large numbers. */
const TINY = put(join(dir, 'tiny', 'tiny.schema.json'), {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://example.org/schemasim-cli/tiny.schema.json',
  type: 'array',
  items: { type: 'object', properties: { n: { type: 'integer', minimum: 0, maximum: 9 } }, required: ['n'], additionalProperties: false },
});

interface Outcome {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Run the built command as a process of its own. */
function schemasim(args: string[], cwd = dir): Outcome {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 60_000 });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const bytesOf = (file: string): Uint8Array => new Uint8Array(readFileSync(file));
const lines = (text: string): string[] => text.split('\n').filter((line) => line !== '');

describe.skipIf(!TSUP)('the built command', () => {
  let schemas: SchemaDocument[];
  let columns: Column[];

  beforeAll(async () => {
    const built = spawnSync(process.execPath, [TSUP!, '--out-dir', DIST, '--silent'], { cwd: REPOSITORY, encoding: 'utf8', timeout: 120_000 });
    if (built.status !== 0) throw new Error(`The package could not be built:\n${built.stdout}\n${built.stderr}`);
    // The package's dependencies are found from where the built files are.
    symlinkSync(join(REPOSITORY, 'node_modules'), join(BUILD, 'node_modules'), 'dir');
    schemas = await loadSchemas(SCHEMA);
    columns = new Simulator({ schemas }).columns();
  }, 120_000);

  it('is built with its worker script beside it', () => {
    for (const file of ['cli.js', 'worker.js', 'index.js', 'node.js', 'schemasim.browser.js']) expect(existsSync(join(DIST, file)), file).toBe(true);
    expect(readFileSync(CLI, 'utf8').startsWith('#!/usr/bin/env node')).toBe(true);
  });

  it('prints its version and exits with 0', () => {
    expect(schemasim(['--version'])).toEqual({ status: 0, stdout: `${version}\n`, stderr: '' });
  });

  it('prints the help and exits with 2 without arguments, with 0 when asked for it', () => {
    const none = schemasim([]);
    expect(none.status).toBe(2);
    expect(none.stdout).toContain('Usage: schemasim <command> <schema> [options]');
    expect(schemasim(['--help'])).toEqual({ status: 0, stdout: none.stdout, stderr: '' });
  });

  it('exits with 2 for a command that does not exist, with 1 for a schema that is not there', () => {
    const unknown = schemasim(['simulat', SCHEMA]);
    expect(unknown.status).toBe(2);
    expect(unknown.stdout).toBe('');
    expect(unknown.stderr).toContain('simulat');
    const missing = schemasim(['simulate', join(dir, 'no-such-schema.json')]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain(join(dir, 'no-such-schema.json'));
    expect(missing.stderr).not.toMatch(/unexpected failure|\n\s+at /);
  });

  it('exits with 1 and prints the errors of a specification that has errors', () => {
    const run = schemasim(['simulate', SCHEMA, '-s', FAULTY_SPEC]);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('variables.agee');
    const checked = schemasim(['check', SCHEMA, '-s', FAULTY_SPEC]);
    expect(checked.status).toBe(1);
    expect(checked.stdout).toContain('variables.agee');
    expect(lines(checked.stdout).at(-1)).toMatch(/^NOT OK\b/);
  });

  it('simulates to standard output what the library simulates', async () => {
    const run = schemasim(['simulate', SCHEMA, '-s', SPEC, '-n', '60']);
    expect(run.status).toBe(0);
    expect(run.stderr).toBe('');
    expect(JSON.parse(run.stdout)).toEqual(simulate({ schemas, spec: COHORT_SPEC, records: 60 }));
    const juniper = schemasim(['simulate', JUNIPER_SCHEMAS, '-n', '15', '--seed', '5', '--format', 'ndjson']);
    expect(juniper.status).toBe(0);
    expect(lines(juniper.stdout).map((line) => JSON.parse(line) as JsonObject)).toEqual(simulate({ schemas: await loadSchemas(JUNIPER_SCHEMAS), records: 15, seed: 5 }));
  });

  it('runs the steps of the README: describe, init, check with a page, simulate', () => {
    const folder = fresh();
    const described = schemasim(['describe', SCHEMA]);
    expect(described.status).toBe(0);
    expect(described.stdout).toMatch(/^\s*smoker  /m);
    expect(schemasim(['init', SCHEMA, '-n', '80', '-o', join(folder, 'cohort.spec.json')]).status).toBe(0);
    const checked = schemasim(['check', SCHEMA, '-s', join(folder, 'cohort.spec.json'), '-n', '400', '--html', join(folder, 'check.html')]);
    expect(checked.status).toBe(0);
    expect(lines(checked.stdout).at(-1)).toMatch(/^OK\b/);
    expect(readFileSync(join(folder, 'check.html'), 'utf8')).toMatch(/^<!doctype html>/i);
    const simulated = schemasim(['simulate', SCHEMA, '-s', join(folder, 'cohort.spec.json'), '-o', join(folder, 'cohort.csv')]);
    expect(simulated.status).toBe(0);
    expect(simulated.stdout).toBe('');
    expect(simulated.stderr).toMatch(/Wrote 80 simulated records/);
    expect(lines(readFileSync(join(folder, 'cohort.csv'), 'utf8'))).toHaveLength(81);
  });

  it('--parts writes the parts with worker threads, and together they are the dataset of one run', async () => {
    const folder = fresh();
    const output = join(folder, 'cohort.parquet');
    const run = schemasim(['simulate', SCHEMA, '-s', SPEC, '-n', '3000', '-o', output, '--parts', '3']);
    expect(run.stderr).toMatch(/Wrote 3,000 simulated records to 3 files/);
    expect(run).toMatchObject({ status: 0, stdout: '' });
    const names = partPaths(output, 3);
    expect(readdirSync(folder).sort()).toEqual(names.map((name) => name.slice(folder.length + 1)));
    expect(names.map((name) => parquetRowCount(bytesOf(name)))).toEqual([1000, 1000, 1000]);
    // Each part says which records it holds.
    expect(names.map((name) => (JSON.parse(parquetKeyValues(bytesOf(name)).schemasim!) as { firstRecord: number }).firstRecord)).toEqual([0, 1000, 2000]);
    const expected = simulate({ schemas, spec: COHORT_SPEC, records: 3000 });
    const together: JsonObject[] = [];
    for (const name of names) together.push(...(await readTable('parquet', bytesOf(name), columns)));
    expect(together).toEqual(limited('parquet', expected, columns));
    // The same records as one run writes into one file.
    const single = join(folder, 'single', 'cohort.parquet');
    expect(schemasim(['simulate', SCHEMA, '-s', SPEC, '-n', '3000', '-o', single, '--quiet'])).toEqual({ status: 0, stdout: '', stderr: '' });
    expect(await readTable('parquet', bytesOf(single), columns)).toEqual(together);
  });

  it('--parts in a text format, with a start and a fixed number of workers', () => {
    const folder = fresh();
    const output = join(folder, 'cohort.ndjson');
    const run = schemasim(['simulate', SCHEMA, '-s', SPEC, '-n', '500', '--start', '250', '-o', output, '--parts', '4', '--workers', '2', '--quiet']);
    expect(run).toEqual({ status: 0, stdout: '', stderr: '' });
    const together = partPaths(output, 4).flatMap((name) => lines(readFileSync(name, 'utf8')).map((line) => JSON.parse(line) as JsonObject));
    expect(together).toEqual(simulate({ schemas, spec: COHORT_SPEC, records: 750 }).slice(250));
  });

  it('--parts reports what goes wrong in a worker as the command would: a message and status 1', () => {
    const folder = fresh();
    // A file stands where the directory of the output should be.
    put(join(folder, 'taken'), 'a file, not a directory');
    const run = schemasim(['simulate', SCHEMA, '-n', '100', '-o', join(folder, 'taken', 'cohort.csv'), '--parts', '2']);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toMatch(/^schemasim: /);
    expect(run.stderr).toContain(join(folder, 'taken'));
    expect(run.stderr).not.toMatch(/unexpected failure|\n\s+at /);
  });

  it('writes a large table to a Parquet file in the current directory when nothing else is said', () => {
    // "From 100,000 records on, Parquet is the format to prefer: with neither --out nor
    // --format, the records are then written to a .parquet file in the current directory."
    const folder = fresh();
    const run = schemasim(['simulate', TINY, '-n', '100000', '--no-validate'], folder);
    expect(run.status).toBe(0);
    expect(run.stdout).toBe('');
    const written = readdirSync(folder);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(/\.parquet$/);
    expect(parquetRowCount(bytesOf(join(folder, written[0]!)))).toBe(100_000);
    expect(run.stderr).toContain(written[0]);
    // Just below, the records go to standard output as JSON; and a format that is named is used.
    const below = schemasim(['simulate', TINY, '-n', '99999', '--no-validate'], folder);
    expect(below.status).toBe(0);
    expect((JSON.parse(below.stdout) as unknown[]).length).toBe(99_999);
    const named = schemasim(['simulate', TINY, '-n', '100000', '--no-validate', '--format', 'ndjson', '--quiet'], folder);
    expect(named.status).toBe(0);
    expect(lines(named.stdout)).toHaveLength(100_000);
    expect(readdirSync(folder)).toEqual(written);
  });

  it.skipIf(process.platform === 'win32')('ends cleanly when the reader of its output closes early', () => {
    // schemasim simulate … | head
    const folder = fresh();
    const script = `{ "${process.execPath}" "${CLI}" simulate "${TINY}" -n 400000 --format ndjson --no-validate 2> "${join(folder, 'stderr')}"; echo $? > "${join(folder, 'status')}"; } | head -c 100`;
    const result = spawnSync('sh', ['-c', script], { cwd: folder, encoding: 'utf8', timeout: 60_000 });
    expect(result.status).toBe(0);
    expect(result.stdout).toHaveLength(100);
    expect(result.stdout.startsWith('{"n":')).toBe(true);
    expect(readFileSync(join(folder, 'status'), 'utf8').trim()).toBe('0');
    expect(readFileSync(join(folder, 'stderr'), 'utf8')).toBe('');
  });

  it('the browser build simulates without anything of Node.js', () => {
    const bundle = readFileSync(join(DIST, 'schemasim.browser.js'), 'utf8');
    // One self-contained file: nothing is imported.
    expect(bundle).not.toMatch(/(^|[;}\n])\s*import\s*(?:[{*\w$][^;'"]*\bfrom\s*)?["']/);
    expect(bundle).not.toMatch(/\bimport\s*\(\s*["']|\brequire\s*\(\s*["']node:/);
    const program = `
      const api = await import(${JSON.stringify(pathToFileURL(join(DIST, 'schemasim.browser.js')).href)});
      const schema = JSON.parse(process.argv[1]);
      const records = api.simulate({ schemas: [{ uri: 'cohort.schema.json', schema }], records: 5, seed: 3 });
      console.log(JSON.stringify({ version: api.version, records, csv: new TextDecoder().decode(await api.createSimulator({ schemas: [{ uri: 'cohort.schema.json', schema }], seed: 3 }).encode('csv', { records: 2 })) }));
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', program, JSON.stringify(COHORT_SCHEMA)], { encoding: 'utf8', timeout: 60_000 });
    expect(result.stderr).toBe('');
    const out = JSON.parse(result.stdout) as { version: string; records: JsonObject[]; csv: string };
    expect(out.version).toBe(version);
    expect(out.records).toEqual(simulate({ schemas: [{ uri: 'cohort.schema.json', schema: COHORT_SCHEMA }], records: 5, seed: 3 }));
    expect(lines(out.csv)).toHaveLength(3);
  });
});
