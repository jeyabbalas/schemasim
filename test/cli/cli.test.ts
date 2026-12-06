/**
 * The command line, run in this process: `main(args, streams)` with stand-in streams.
 *
 * What is tested is what the help texts promise: the exit status ("0 success, 1 the schema or
 * specification is unusable (or a check found errors), 2 the command was called wrongly"),
 * every option each help lists, and that the command writes what the library gives for the
 * same input.
 *
 * Nothing here writes into the current directory: every run that produces a file names it.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  FORMATS,
  check,
  describe as describeSchema,
  fileExtension,
  renderDescriptionText,
  simulate,
  specTemplate,
  version,
  type CheckReport,
  type Column,
  type Format,
  type JsonObject,
  type SchemaDocument,
  type SimulationSpec,
} from '../../src/index.js';
import { Simulator } from '../../src/index.js';
import { loadSchemas, partPaths, runCli } from '../../src/node.js';
import { COHORT_SCHEMA, COHORT_SPEC, JUNIPER_INDEX_FILE, JUNIPER_SCHEMAS, JUNIPER_SPEC_FILE, limited, parquetKeyValues, readTable, temporaryDirectory } from '../api/helpers.js';
import { MARLOW_SPEC, marlowSchemas, schemifyOutput, writeOutput } from '../api/schemify-output.js';
import { cli, documentedOptions, put, type Streams } from './helpers.js';

const dir = temporaryDirectory();
let serial = 0;
/** A path in a fresh directory below the temporary one. */
function fresh(name: string): string {
  const folder = join(dir, `run-${++serial}`);
  mkdirSync(folder, { recursive: true });
  return join(folder, name);
}

const DRAFT = 'https://json-schema.org/draft/2020-12/schema';
const SCHEMA = put(join(dir, 'cohort', 'cohort.schema.json'), COHORT_SCHEMA);
const SCHEMA_DIR = join(dir, 'cohort');
const SPEC = put(join(dir, 'specs', 'cohort.spec.json'), COHORT_SPEC);
/** A specification with two errors: a misspelt variable and a level that does not exist. */
const FAULTY: SimulationSpec = { variables: { agee: { mean: 50, sd: 10 }, sex: { probabilities: { Male: 0.4, Femail: 0.6 } } } } as SimulationSpec;
const FAULTY_SPEC = put(join(dir, 'specs', 'faulty.spec.json'), FAULTY);
/** A specification that works but deserves a remark: probabilities that do not add up to 1. */
const REMARKED: SimulationSpec = { variables: { sex: { probabilities: { Male: 0.2, Female: 0.2 } } } };
const REMARKED_SPEC = put(join(dir, 'specs', 'remarked.spec.json'), REMARKED);

let schemas: SchemaDocument[];
let columns: Column[];
beforeAll(async () => {
  schemas = await loadSchemas(SCHEMA);
  columns = new Simulator({ schemas }).columns();
});

const bytesOf = (file: string): Uint8Array => new Uint8Array(readFileSync(file));
const parsed = (text: string): JsonObject[] => JSON.parse(text) as JsonObject[];
const lines = (text: string): string[] => text.split('\n').filter((line) => line !== '');

// ---------------------------------------------------------------------------------------------
// The command as a whole
// ---------------------------------------------------------------------------------------------

describe('schemasim', () => {
  it('prints the help and exits with 2 when it is given nothing to do', async () => {
    const run = await cli();
    expect(run.status).toBe(2);
    expect(run.stdout).toMatch(/^schemasim \d+\.\d+\.\d+/);
    expect(run.stdout).toContain('Usage: schemasim <command> <schema> [options]');
    for (const command of ['simulate', 'check', 'init', 'describe']) expect(run.stdout).toMatch(new RegExp(`^  ${command}\\b`, 'm'));
    expect(run.stderr).toBe('');
  });

  it.each(['--help', '-h', 'help'])('prints the same help and exits with 0 for "%s"', async (argument) => {
    const run = await cli(argument);
    expect(run.status).toBe(0);
    expect(run.stdout).toBe((await cli()).stdout);
    expect(run.stdout).toContain(version);
    expect(run.stderr).toBe('');
  });

  it.each(['--version', '-v', 'version'])('prints the version for "%s"', async (argument) => {
    const run = await cli(argument);
    expect(run).toMatchObject({ status: 0, stdout: `${version}\n`, stderr: '' });
  });

  it('refuses an unknown command with status 2 and says which commands exist', async () => {
    const run = await cli('simulat', SCHEMA);
    expect(run.status).toBe(2);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('simulat');
    for (const command of ['simulate', 'check', 'init', 'describe']) expect(run.stderr).toContain(command);
    expect(run.stderr).toContain('--help');
  });

  it.each(['simulate', 'check', 'init', 'describe'])('"%s --help" prints the usage of the command and exits with 0', async (command) => {
    const long = await cli(command, '--help');
    expect(long.status).toBe(0);
    expect(long.stdout.startsWith(`Usage: schemasim ${command} <schema> [options]\n`)).toBe(true);
    expect(long.stderr).toBe('');
    expect(await cli(command, '-h')).toEqual(long);
    // Help is given whatever else is on the line, and nothing is read or written for it.
    expect(await cli(command, join(dir, 'no-such-schema'), '--help')).toEqual(long);
  });

  it.each(['simulate', 'check', 'init', 'describe'])('"%s" without a schema, or with two, is called wrongly: status 2', async (command) => {
    const none = await cli(command);
    expect(none.status).toBe(2);
    expect(none.stdout).toBe('');
    expect(none.stderr).toMatch(/schema/i);
    expect(none.stderr).toContain(`schemasim ${command} --help`);
    const two = await cli(command, SCHEMA, SCHEMA_DIR);
    expect(two.status).toBe(2);
    expect(two.stdout).toBe('');
  });

  it.each(['simulate', 'check', 'init', 'describe'])('"%s" with an option it does not have is called wrongly: status 2', async (command) => {
    const run = await cli(command, SCHEMA, '--no-such-option');
    expect(run.status).toBe(2);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('--no-such-option');
    expect(run.stderr).toContain(`schemasim ${command} --help`);
  });

  it.each(['simulate', 'check', 'init', 'describe'])('"%s" fails with status 1 and names the path when the schema is not there', async (command) => {
    const missing = join(dir, 'no-such-folder', 'table.schema.json');
    const run = await cli(command, missing);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain(missing);
    expect(run.stderr.startsWith('schemasim: ')).toBe(true);
  });

  it.each(['simulate', 'check', 'init', 'describe'])('"%s" fails with status 1 for a file that is not a schema or not JSON', async (command) => {
    const data = put(fresh('rows.json'), [{ a: 1 }]);
    const broken = put(fresh('broken.schema.json'), '{ "type": "array", ');
    for (const file of [data, broken]) {
      const run = await cli(command, file);
      expect(run.status, file).toBe(1);
      expect(run.stdout).toBe('');
      expect(run.stderr).toContain(file);
    }
  });

  it.each(['simulate', 'check', 'describe'])('"%s" fails with status 1 for a specification file that is missing or not JSON', async (command) => {
    const missing = join(dir, 'no-such.spec.json');
    const broken = put(fresh('broken.spec.json'), '{ "records": 10, }');
    const list = put(fresh('list.spec.json'), '[]');
    for (const file of [missing, broken, list]) {
      const run = await cli(command, SCHEMA, '--spec', file);
      expect(run.status, file).toBe(1);
      expect(run.stdout).toBe('');
      expect(run.stderr).toContain(file);
    }
  });

  it('accepts every option its help texts list', async () => {
    const samples: Record<string, Record<string, string[]>> = {
      simulate: {
        spec: ['--spec', SPEC],
        records: ['--records', '5'],
        out: [],
        format: ['--format', 'csv'],
        seed: ['--seed', '3'],
        root: ['--root', 'cohort.schema.json'],
        start: ['--start', '2'],
        parts: ['--parts', '2'],
        workers: ['--parts', '2', '--workers', '1'],
        pretty: ['--pretty'],
        'no-validate': ['--no-validate'],
        'assert-formats': ['--assert-formats'],
        quiet: ['--quiet'],
        help: ['--help'],
      },
      check: {
        spec: ['--spec', SPEC],
        records: ['--records', '50'],
        plan: ['--plan', '1000'],
        html: ['--html', fresh('report.html')],
        json: ['--json', fresh('report.json')],
        all: ['--all'],
        seed: ['--seed', '3'],
        root: ['--root', 'cohort.schema.json'],
        'assert-formats': ['--assert-formats'],
        quiet: ['--quiet'],
        help: ['--help'],
      },
      init: {
        out: ['--out', fresh('made.spec.json')],
        records: ['--records', '50'],
        bare: ['--bare'],
        force: ['--force'],
        root: ['--root', 'cohort.schema.json'],
        help: ['--help'],
      },
      describe: {
        spec: ['--spec', SPEC],
        json: ['--json'],
        root: ['--root', 'cohort.schema.json'],
        help: ['--help'],
      },
    };
    for (const [command, options] of Object.entries(samples)) {
      const help = (await cli(command, '--help')).stdout;
      expect(documentedOptions(help).sort(), command).toEqual(Object.keys(options).sort());
      for (const [name, sample] of Object.entries(options)) {
        // "simulate" writes to a named file so that nothing lands in the current directory.
        const output = command === 'simulate' ? ['--out', fresh('out.json')] : [];
        const run = await cli(command, SCHEMA, ...output, ...sample);
        expect(run.stderr, `${command} --${name}`).not.toMatch(/Unknown option|--help" for usage/);
        expect(run.status, `${command} --${name}: ${run.stderr}`).toBe(0);
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------
// simulate
// ---------------------------------------------------------------------------------------------

describe('schemasim simulate', () => {
  it('writes JSON to standard output: 100 records with seed 1 when nothing else is said', async () => {
    const run = await cli('simulate', SCHEMA);
    expect(run.status).toBe(0);
    const records = parsed(run.stdout);
    expect(records).toHaveLength(100);
    expect(records).toEqual(simulate({ schemas }));
    expect(records).toEqual(simulate({ schemas, seed: 1, records: 100 }));
    expect(run.stdout.endsWith('\n')).toBe(true);
    // The summary is for files; with the records on standard output there is nothing to add.
    expect(run.stderr).toBe('');
  });

  it('reads a directory of schema files as well as the index file', async () => {
    expect((await cli('simulate', SCHEMA_DIR, '-n', '9')).stdout).toBe((await cli('simulate', SCHEMA, '-n', '9')).stdout);
    const fromIndex = await cli('simulate', JUNIPER_INDEX_FILE, '-n', '12', '--seed', '5');
    const fromDirectory = await cli('simulate', JUNIPER_SCHEMAS, '-n', '12', '--seed', '5');
    expect(fromIndex.status).toBe(0);
    expect(fromIndex.stdout).toBe(fromDirectory.stdout);
    expect(parsed(fromIndex.stdout)).toEqual(simulate({ schemas: await loadSchemas(JUNIPER_SCHEMAS), records: 12, seed: 5 }));
  });

  it('follows the specification: its records, its seed and what it says about the variables', async () => {
    const run = await cli('simulate', SCHEMA, '--spec', SPEC);
    expect(run.status).toBe(0);
    const records = parsed(run.stdout);
    expect(records).toHaveLength(COHORT_SPEC.records!);
    expect(records).toEqual(simulate({ schemas, spec: COHORT_SPEC }));
    expect((await cli('simulate', SCHEMA, '-s', SPEC)).stdout).toBe(run.stdout);
    // "default: the specification's, else 1"
    expect((await cli('simulate', SCHEMA, '-s', SPEC, '--seed', String(COHORT_SPEC.seed))).stdout).toBe(run.stdout);
    expect((await cli('simulate', SCHEMA, '-s', SPEC, '--seed', '1')).stdout).not.toBe(run.stdout);
  });

  it('-n and --records set the number of records, also over the specification', async () => {
    expect(parsed((await cli('simulate', SCHEMA, '-n', '7')).stdout)).toHaveLength(7);
    expect(parsed((await cli('simulate', SCHEMA, '--records', '7')).stdout)).toEqual(simulate({ schemas, records: 7 }));
    expect(parsed((await cli('simulate', SCHEMA, '-s', SPEC, '-n', '12')).stdout)).toEqual(simulate({ schemas, spec: COHORT_SPEC, records: 12 }));
    expect(parsed((await cli('simulate', SCHEMA, '-n', '0')).stdout)).toEqual([]);
  });

  it.each([
    ['--records', 'many'],
    ['--records', '-5'],
    ['--records', '2.5'],
    ['--records', ''],
    ['--start', 'x'],
    ['--start', '-1'],
    ['--parts', '0'],
    ['--parts', 'two'],
    ['--workers', '0'],
  ])('refuses "%s %s" with status 2', async (option, value) => {
    const run = await cli('simulate', SCHEMA, '--out', fresh('out.csv'), option, value);
    expect(run.status).toBe(2);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain(option);
    expect(run.stderr).toContain('schemasim simulate --help');
  });

  it('--seed: the same seed gives the same data, another seed other data', async () => {
    const first = await cli('simulate', SCHEMA, '-n', '40', '--seed', '2024');
    const again = await cli('simulate', SCHEMA, '-n', '40', '--seed', '2024');
    const other = await cli('simulate', SCHEMA, '-n', '40', '--seed', '2025');
    expect(again.stdout).toBe(first.stdout);
    expect(other.stdout).not.toBe(first.stdout);
    expect(parsed(first.stdout)).toEqual(simulate({ schemas, records: 40, seed: 2024 }));
    // "default: … else 1"
    expect((await cli('simulate', SCHEMA, '-n', '40', '--seed', '1')).stdout).toBe((await cli('simulate', SCHEMA, '-n', '40')).stdout);
    // A seed may be any text.
    const text = await cli('simulate', SCHEMA, '-n', '40', '--seed', 'pilot study');
    expect(text.status).toBe(0);
    expect(parsed(text.stdout)).toEqual(simulate({ schemas, records: 40, seed: 'pilot study' }));
  });

  it('--pretty indents the JSON without changing the data', async () => {
    const plain = await cli('simulate', SCHEMA, '-n', '6');
    const pretty = await cli('simulate', SCHEMA, '-n', '6', '--pretty');
    expect(parsed(pretty.stdout)).toEqual(parsed(plain.stdout));
    expect(pretty.stdout).toMatch(/\n +"id": "/);
    expect(pretty.stdout.split('\n').length).toBeGreaterThan(plain.stdout.split('\n').length);
  });

  it.each(['json', 'ndjson', 'csv', 'tsv'] as const)('--format %s writes that format to standard output', async (format) => {
    const run = await cli('simulate', SCHEMA, '-s', SPEC, '-n', '30', '--format', format);
    expect(run.status).toBe(0);
    const expected = simulate({ schemas, spec: COHORT_SPEC, records: 30 });
    expect(await readTable(format, run.bytes, columns)).toEqual(limited(format, expected, columns));
    if (format === 'ndjson') expect(lines(run.stdout).map((line) => JSON.parse(line) as JsonObject)).toEqual(expected);
    if (format === 'csv') expect(run.stdout.split('\n')[0]).toBe(columns.map((column) => column.name).join(','));
    expect((await cli('simulate', SCHEMA, '-s', SPEC, '-n', '30', '-f', format)).stdout).toBe(run.stdout);
  });

  it('refuses a format that does not exist with status 2 and lists the formats', async () => {
    for (const args of [['--format', 'xml'], ['-f', 'excel'], ['--format', 'xml', '--out', fresh('out.xml')]]) {
      const run = await cli('simulate', SCHEMA, ...args);
      expect(run.status).toBe(2);
      expect(run.stdout).toBe('');
      expect(run.stderr).toContain(args[1]);
      for (const format of FORMATS) expect(run.stderr).toContain(format);
    }
  });

  it.each(FORMATS)('-o writes a %s file when the extension says so', async (format) => {
    const output = fresh(`cohort${fileExtension(format)}`);
    const run = await cli('simulate', SCHEMA, '-s', SPEC, '-n', '45', '-o', output);
    expect(run.status).toBe(0);
    expect(run.stdout).toBe('');
    const expected = simulate({ schemas, spec: COHORT_SPEC, records: 45 });
    expect(await readTable(format, bytesOf(output), columns)).toEqual(limited(format, expected, columns));
    // The summary goes to standard error and names the file and the number of records.
    expect(run.stderr).toContain(output);
    expect(run.stderr).toMatch(/\b45\b/);
    if (format === 'parquet') {
      const note = JSON.parse(parquetKeyValues(bytesOf(output)).schemasim!) as Record<string, unknown>;
      expect(note).toMatchObject({ simulated: true, seed: COHORT_SPEC.seed, records: 45, firstRecord: 0 });
    }
  });

  it('--out is the long form of -o', async () => {
    const short = fresh('cohort.csv');
    const long = fresh('cohort.csv');
    await cli('simulate', SCHEMA, '-n', '8', '-o', short);
    await cli('simulate', SCHEMA, '-n', '8', '--out', long);
    expect(readFileSync(long, 'utf8')).toBe(readFileSync(short, 'utf8'));
  });

  it('--format names the format when the file name does not, and wins when it does', async () => {
    const expected = simulate({ schemas, records: 10 });
    const unnamed = fresh('cohort.dat');
    expect((await cli('simulate', SCHEMA, '-n', '10', '-o', unnamed, '--format', 'tsv')).status).toBe(0);
    expect(await readTable('tsv', bytesOf(unnamed), columns)).toEqual(limited('tsv', expected, columns));
    const renamed = fresh('cohort.json');
    expect((await cli('simulate', SCHEMA, '-n', '10', '-o', renamed, '--format', 'ndjson')).status).toBe(0);
    expect(lines(readFileSync(renamed, 'utf8')).map((line) => JSON.parse(line) as JsonObject)).toEqual(expected);
  });

  it('refuses an output file whose name does not tell the format, with status 2, and writes nothing', async () => {
    for (const name of ['cohort.dat', 'cohort', 'cohort.xls']) {
      const output = fresh(name);
      const run = await cli('simulate', SCHEMA, '-n', '5', '-o', output);
      expect(run.status, name).toBe(2);
      expect(run.stderr).toContain(output);
      expect(run.stderr).toContain('--format');
      expect(existsSync(output)).toBe(false);
    }
  });

  it('--start gives the records from that number on, so that runs join into one dataset', async () => {
    const whole = parsed((await cli('simulate', SCHEMA, '-s', SPEC, '-n', '50')).stdout);
    const first = parsed((await cli('simulate', SCHEMA, '-s', SPEC, '-n', '30')).stdout);
    const second = parsed((await cli('simulate', SCHEMA, '-s', SPEC, '-n', '20', '--start', '30')).stdout);
    expect([...first, ...second]).toEqual(whole);
    expect(parsed((await cli('simulate', SCHEMA, '-s', SPEC, '-n', '50', '--start', '0')).stdout)).toEqual(whole);
    const output = fresh('second.ndjson');
    expect((await cli('simulate', SCHEMA, '-s', SPEC, '-n', '20', '--start', '30', '-o', output)).status).toBe(0);
    expect(lines(readFileSync(output, 'utf8')).map((line) => JSON.parse(line) as JsonObject)).toEqual(whole.slice(30));
  });

  it('--no-validate skips the proof, not the rules: the same valid records', async () => {
    const proven = await cli('simulate', SCHEMA, '-s', SPEC, '-n', '200');
    const unproven = await cli('simulate', SCHEMA, '-s', SPEC, '-n', '200', '--no-validate');
    expect(unproven.status).toBe(0);
    expect(unproven.stdout).toBe(proven.stdout);
    const simulator = new Simulator({ schemas });
    for (const record of parsed(unproven.stdout)) expect(simulator.isValid(record)).toBe(true);
  });

  it('prints the remarks about the specification on standard error, and --quiet silences them', async () => {
    const run = await cli('simulate', SCHEMA, '-s', REMARKED_SPEC, '-n', '5');
    expect(run.status).toBe(0);
    expect(parsed(run.stdout)).toHaveLength(5);
    expect(run.stderr).toMatch(/^warning\b.*sex/m);
    const quiet = await cli('simulate', SCHEMA, '-s', REMARKED_SPEC, '-n', '5', '--quiet');
    expect(quiet).toMatchObject({ status: 0, stdout: run.stdout, stderr: '' });
    expect((await cli('simulate', SCHEMA, '-s', REMARKED_SPEC, '-n', '5', '-q')).stderr).toBe('');
  });

  it('--quiet leaves standard error empty when a file is written, and the file is the same', async () => {
    const loud = fresh('cohort.csv');
    const silent = fresh('cohort.csv');
    const withSummary = await cli('simulate', SCHEMA, '-n', '25', '-o', loud);
    const quiet = await cli('simulate', SCHEMA, '-n', '25', '-o', silent, '--quiet');
    expect(withSummary.stderr).toMatch(/Wrote 25 simulated records/);
    // The time, and the speed: of the whole run, or of the writing alone where preparing took a good part of it.
    expect(withSummary.stderr).toMatch(/ in [\d.]+ (ms|s) \((?:[\d.]+ (?:ms|s) preparing, then )?[\d,]+ records\/s\)/);
    expect(quiet).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(readFileSync(silent, 'utf8')).toBe(readFileSync(loud, 'utf8'));
  });

  it('still reports errors with --quiet', async () => {
    const run = await cli('simulate', SCHEMA, '-s', FAULTY_SPEC, '--quiet');
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('agee');
  });

  it('fails with status 1 and prints every error of a specification that has errors, writing nothing', async () => {
    const output = fresh('cohort.csv');
    for (const args of [[], ['-o', output], ['-o', output, '--parts', '2']]) {
      const run = await cli('simulate', SCHEMA, '-s', FAULTY_SPEC, ...args);
      expect(run.status).toBe(1);
      expect(run.stdout).toBe('');
      // Both errors, each with its place, and the suggestion for the misspelt name.
      expect(run.stderr).toContain('variables.agee');
      expect(run.stderr).toContain('"age"');
      expect(run.stderr).toContain('Femail');
      expect(run.stderr).toMatch(/2 errors/);
    }
    expect(readdirSync(join(output, '..'))).toEqual([]);
  });

  it('fails with status 1, not with an exception, for a specification the library cannot digest', async () => {
    // Exit status: "1 the schema or specification is unusable".
    for (const spec of [{ missing: { rate: 0.1, except: 0 } }, { root: 5 }, { variables: { visits: { count: { probabilities: null } } } }]) {
      const file = put(fresh('odd.spec.json'), spec);
      for (const command of ['simulate', 'check']) {
        let run;
        try {
          run = await cli(command, SCHEMA, '-s', file, '-n', '5');
        } catch (error) {
          expect.fail(`schemasim ${command} threw for ${JSON.stringify(spec)}: ${String(error)}`);
        }
        expect(run.status, `${command} ${JSON.stringify(spec)}`).toBe(1);
        expect(`${run.stderr}${command === 'check' ? run.stdout : ''}`).toMatch(/error|schemasim: /);
      }
    }
  });

  it('fails with status 2 when more records are asked for than the table can have', async () => {
    // Ten thousand identifiers of the form C0000 exist.
    const run = await cli('simulate', SCHEMA, '-n', '10,001', '--format', 'ndjson');
    expect(run.status).toBe(2);
    expect(run.stdout).toBe('');
    expect(run.stderr).toMatch(/10,000/);
  });

  it('--parts splits the output over files that together are the dataset of one run', async () => {
    const output = fresh('cohort.csv');
    const run = await cli('simulate', SCHEMA, '-s', SPEC, '-n', '100', '-o', output, '--parts', '3');
    expect(run.status).toBe(0);
    expect(run.stdout).toBe('');
    const names = partPaths(output, 3);
    expect(readdirSync(join(output, '..')).sort()).toEqual(names.map((name) => name.slice(join(output, '..').length + 1)));
    const expected = simulate({ schemas, spec: COHORT_SPEC, records: 100 });
    const read: JsonObject[][] = [];
    for (const name of names) read.push(await readTable('csv', bytesOf(name), columns));
    expect(read.map((part) => part.length).sort()).toEqual([33, 33, 34]);
    expect(read.flat()).toEqual(limited('csv', expected, columns));
    // The summary counts all records and says how many files there are.
    expect(run.stderr).toMatch(/Wrote 100 simulated records to 3 files/);
    // With --workers and --start, and silently.
    const second = fresh('cohort.ndjson');
    const more = await cli('simulate', SCHEMA, '-s', SPEC, '-n', '40', '--start', '60', '-o', second, '--parts', '2', '--workers', '1', '--quiet');
    expect(more).toMatchObject({ status: 0, stdout: '', stderr: '' });
    const joined = partPaths(second, 2).flatMap((name) => lines(readFileSync(name, 'utf8')).map((line) => JSON.parse(line) as JsonObject));
    expect(joined).toEqual(expected.slice(60));
  });

  it('refuses more parts than records with status 2', async () => {
    const output = fresh('cohort.csv');
    const run = await cli('simulate', SCHEMA, '-n', '3', '-o', output, '--parts', '5');
    expect(run.status).toBe(2);
    expect(readdirSync(join(output, '..'))).toEqual([]);
  });

  it('--root chooses the table when a directory holds several, and the error says so when it is needed', async () => {
    const folder = join(fresh('two'), '..');
    const table = (id: string, name: string): unknown => ({
      $schema: DRAFT,
      $id: `https://example.org/schemasim-cli/${id}`,
      title: name,
      type: 'array',
      items: { type: 'object', properties: { [name]: { type: 'integer', minimum: 1, maximum: 9 } }, required: [name], additionalProperties: false },
    });
    put(join(folder, 'first.schema.json'), table('first.schema.json', 'alpha'));
    put(join(folder, 'second.schema.json'), table('second.schema.json', 'beta'));
    const undecided = await cli('simulate', folder, '-n', '3');
    expect(undecided.status).toBe(1);
    expect(undecided.stdout).toBe('');
    expect(undecided.stderr).toContain('--root');
    expect(undecided.stderr).toContain('first.schema.json');
    expect(undecided.stderr).toContain('second.schema.json');
    const second = await cli('simulate', folder, '-n', '3', '--root', 'second.schema.json');
    expect(second.status).toBe(0);
    expect(parsed(second.stdout).map((record) => Object.keys(record))).toEqual([['beta'], ['beta'], ['beta']]);
    const first = await cli('simulate', folder, '-n', '3', '--root', 'https://example.org/schemasim-cli/first.schema.json');
    expect(parsed(first.stdout).map((record) => Object.keys(record))).toEqual([['alpha'], ['alpha'], ['alpha']]);
    const unknown = await cli('simulate', folder, '-n', '3', '--root', 'third.schema.json');
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('third.schema.json');
    // Naming the file itself is naming the table.
    const named = await cli('simulate', join(folder, 'second.schema.json'), '-n', '3');
    expect(named.status).toBe(0);
    expect(parsed(named.stdout).map((record) => Object.keys(record))).toEqual([['beta'], ['beta'], ['beta']]);
  });

  it('simulates the file that is named, also when a file it refers to is a table of its own', async () => {
    // "<schema> … its index schema file (the files it refers to are found automatically)."
    const folder = join(fresh('nested'), '..');
    put(join(folder, 'visits.schema.json'), {
      $schema: DRAFT,
      $id: 'https://example.org/schemasim-cli/nested/visits.schema.json',
      type: 'array',
      maxItems: 3,
      items: { type: 'object', properties: { n: { type: 'integer', minimum: 1, maximum: 3 } }, required: ['n'], additionalProperties: false },
    });
    const people = put(join(folder, 'people.schema.json'), {
      $schema: DRAFT,
      $id: 'https://example.org/schemasim-cli/nested/people.schema.json',
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string', pattern: '^P[0-9]{3}$' }, visits: { $ref: 'visits.schema.json' } },
        required: ['id', 'visits'],
        additionalProperties: false,
      },
    });
    const run = await cli('simulate', people, '-n', '4');
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(parsed(run.stdout).map((record) => Object.keys(record))).toEqual([['id', 'visits'], ['id', 'visits'], ['id', 'visits'], ['id', 'visits']]);
  });

  it('waits for a slow reader of standard output', async () => {
    // A stream that reports it is full after every chunk and drains a moment later.
    const chunks: string[] = [];
    let waiting = 0;
    const decoder = new TextDecoder();
    const streams: Streams = {
      stdout: {
        write(chunk) {
          chunks.push(typeof chunk === 'string' ? chunk : decoder.decode(chunk));
          return false;
        },
        once(_event, listener) {
          waiting++;
          setTimeout(() => {
            waiting--;
            listener();
          }, 1);
          return undefined;
        },
      },
      stderr: { write: () => true },
    };
    const status = await runCli(['simulate', SCHEMA, '-n', '5000', '--format', 'ndjson', '--no-validate'], streams);
    expect(status).toBe(0);
    expect(waiting).toBe(0);
    expect(chunks.length).toBeGreaterThan(1);
    expect(lines(chunks.join('')).map((line) => JSON.parse(line) as JsonObject)).toEqual(simulate({ schemas, records: 5000, validate: false }));
  });

  it('ends quietly with status 0 when the reader of standard output has gone away', async () => {
    // "A reader that stops early (`schemasim simulate … | head`) is not an error."
    let written = 0;
    let stderr = '';
    const streams: Streams = {
      stdout: {
        write() {
          if (++written > 2) throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
          return true;
        },
      },
      stderr: {
        write(chunk) {
          stderr += chunk;
          return true;
        },
      },
    };
    const status = await runCli(['simulate', SCHEMA, '-n', '5000', '--format', 'ndjson', '--no-validate'], streams);
    expect(status).toBe(0);
    expect(stderr).toBe('');
  });
});

// ---------------------------------------------------------------------------------------------
// check
// ---------------------------------------------------------------------------------------------

/** A report without the figures that depend on the clock. */
function timeless(report: CheckReport): unknown {
  const copy = JSON.parse(JSON.stringify(report)) as { generation?: Record<string, unknown> };
  for (const key of ['milliseconds', 'recordsPerSecond', 'plannedSeconds']) delete copy.generation?.[key];
  return copy;
}

describe('schemasim check', () => {
  it('prints the report and exits with 0 for a specification that can be simulated', async () => {
    const run = await cli('check', SCHEMA, '--spec', SPEC);
    expect(run.status).toBe(0);
    expect(run.stderr).toBe('');
    expect(lines(run.stdout).at(-1)).toMatch(/^OK\b/);
    // Every variable the specification mentions has its line.
    for (const path of Object.keys(COHORT_SPEC.variables!)) expect(run.stdout, path).toMatch(new RegExp(`^${path.replace(/[[\]]/g, '\\$&')}  `, 'm'));
    expect(run.stdout).not.toMatch(/^id  /m);
  });

  it('exits with 0 without a specification: the defaults of the schema can be simulated', async () => {
    const run = await cli('check', SCHEMA);
    expect(run.status).toBe(0);
    expect(lines(run.stdout).at(-1)).toMatch(/^OK\b/);
    const juniper = await cli('check', JUNIPER_SCHEMAS, '-s', JUNIPER_SPEC_FILE, '-n', '300');
    expect(juniper.status).toBe(0);
    expect(lines(juniper.stdout).at(-1)).toMatch(/^OK\b/);
  });

  it('exits with 1 and lists the errors for a specification that has errors', async () => {
    const run = await cli('check', SCHEMA, '--spec', FAULTY_SPEC);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('variables.agee');
    expect(run.stdout).toContain('"age"');
    expect(run.stdout).toContain('Femail');
    expect(lines(run.stdout).at(-1)).toMatch(/^NOT OK\b/);
  });

  it('exits with 0 for a specification that only deserves remarks', async () => {
    const run = await cli('check', SCHEMA, '--spec', REMARKED_SPEC);
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/warning/);
    expect(lines(run.stdout).at(-1)).toMatch(/^OK\b/);
  });

  it('--all lists every variable, not only those the specification mentions', async () => {
    const some = await cli('check', SCHEMA, '--spec', REMARKED_SPEC);
    const all = await cli('check', SCHEMA, '--spec', REMARKED_SPEC, '--all');
    expect(all.status).toBe(0);
    const titled = (text: string): string[] => lines(text).filter((line) => /^\S+  —  /.test(line)).map((line) => line.split('  ')[0]!);
    expect(titled(some.stdout)).toEqual(['sex']);
    expect(titled(all.stdout)).toEqual(check({ schemas, spec: REMARKED }).variables.map((variable) => variable.path));
    for (const path of ['id', 'sex', 'age', 'bmi', 'smoker', 'cigarettes', 'enrolled', 'survival', 'events', 'visits', 'visits[].n', 'visits[].sbp']) expect(titled(all.stdout), path).toContain(path);
  });

  it('--json writes the report that check() gives, as JSON', async () => {
    const file = fresh('report.json');
    const run = await cli('check', SCHEMA, '--spec', SPEC, '--json', file);
    expect(run.status).toBe(0);
    const text = readFileSync(file, 'utf8');
    const report = JSON.parse(text) as CheckReport;
    expect(report.ok).toBe(true);
    expect(report.generation).toMatchObject({ records: 2000, seed: COHORT_SPEC.seed });
    // The time estimate is for the number of records the specification asks for.
    expect(report.generation).toMatchObject({ planned: COHORT_SPEC.records });
    expect(timeless(report)).toEqual(timeless(check({ schemas, spec: COHORT_SPEC, planned: COHORT_SPEC.records! })));
    expect(text.endsWith('\n')).toBe(true);
    // The text report is printed all the same.
    expect(lines(run.stdout).at(-1)).toMatch(/^OK\b/);
  });

  it('--json and --html are written for a specification with errors too', async () => {
    const json = fresh('report.json');
    const html = fresh('report.html');
    const run = await cli('check', SCHEMA, '--spec', FAULTY_SPEC, '--json', json, '--html', html);
    expect(run.status).toBe(1);
    const report = JSON.parse(readFileSync(json, 'utf8')) as CheckReport;
    expect(report.ok).toBe(false);
    expect(report.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code).sort()).toEqual(['unknown-level', 'unknown-variable']);
    expect(report.counts.errors).toBe(2);
    expect(readFileSync(html, 'utf8')).toContain('Femail');
  });

  it('--html writes the report as one self-contained page and says where', async () => {
    const file = join(fresh('nested'), 'deeper', 'report.html');
    const run = await cli('check', SCHEMA, '--spec', SPEC, '--html', file);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain(file);
    const page = readFileSync(file, 'utf8');
    expect(page).toMatch(/^<!doctype html>/i);
    expect(page.match(/<html[\s>]/gi)).toHaveLength(1);
    expect(page.trimEnd().endsWith('</html>')).toBe(true);
    expect(page.match(/<\/body>/gi)).toHaveLength(1);
    expect(page.indexOf('<title>')).toBeLessThan(page.indexOf('</head>'));
    // Self-contained: no script, style sheet, image or font is fetched.
    expect(page).not.toMatch(/<(script|img|iframe|link|source)\b[^>]*\s(src|href)\s*=/i);
    expect(page).not.toMatch(/@import|url\(\s*["']?https?:/i);
    // A card for each variable the specification mentions.
    for (const path of Object.keys(COHORT_SPEC.variables!)) expect(page, path).toContain(`<h3>${path}</h3>`);
    expect(page).toContain(COHORT_SPEC.description!);
  });

  it('-n sets the size of the pilot sample and --seed its seed', async () => {
    const file = fresh('report.json');
    expect((await cli('check', SCHEMA, '-n', '300', '--seed', '77', '--json', file)).status).toBe(0);
    const report = JSON.parse(readFileSync(file, 'utf8')) as CheckReport;
    expect(report.generation).toMatchObject({ records: 300, seed: 77 });
    for (const variable of report.variables.filter((item) => !/[.[]/.test(item.path))) expect(variable.n, variable.path).toBe(300);
    expect(timeless(report)).toEqual(timeless(check({ schemas, records: 300, seed: 77 })));
  });

  it('--plan gives an estimate of the time for that many records', async () => {
    const file = fresh('report.json');
    const run = await cli('check', SCHEMA, '--spec', SPEC, '--plan', '5000', '-n', '500', '--json', file);
    expect(run.status).toBe(0);
    const report = JSON.parse(readFileSync(file, 'utf8')) as CheckReport;
    expect(report.generation!.planned).toBe(5000);
    expect(report.generation!.plannedSeconds).toBeGreaterThan(0);
    expect(report.generation!.plannedSeconds!).toBeCloseTo(5000 / report.generation!.recordsPerSecond, 6);
    expect(run.stdout).toMatch(/5,000 records/);
  });

  it('--quiet prints only errors and warnings', async () => {
    // Nothing to say: nothing is printed.
    const clean = await cli('check', SCHEMA, '--quiet');
    expect(check({ schemas }).counts).toMatchObject({ errors: 0, warnings: 0 });
    expect(clean).toMatchObject({ status: 0, stdout: '', stderr: '' });
    // A remark.
    const remarked = await cli('check', SCHEMA, '--spec', REMARKED_SPEC, '-q');
    expect(remarked.status).toBe(0);
    expect(lines(remarked.stdout).length).toBeGreaterThan(0);
    for (const line of lines(remarked.stdout)) expect(line).toMatch(/^warning: /);
    expect(remarked.stdout).toContain('sex');
    // Errors.
    const faulty = await cli('check', SCHEMA, '--spec', FAULTY_SPEC, '--quiet');
    expect(faulty.status).toBe(1);
    const printed = lines(faulty.stdout);
    expect(printed.filter((line) => line.startsWith('error: '))).toHaveLength(2);
    for (const line of printed) expect(line).toMatch(/^(error|warning): /);
    expect(faulty.stdout).toContain('variables.agee');
  });

  it('says that a specification cannot be simulated when it asks for more records than the table can have', async () => {
    // Exit status: "0 when the specification can be simulated, 1 when it has errors."
    const tooMany = put(fresh('many.spec.json'), { records: 20_000 });
    const viaCheck = await cli('check', SCHEMA, '-s', tooMany, '-n', '200');
    const viaSimulate = await cli('simulate', SCHEMA, '-s', tooMany, '-o', fresh('cohort.ndjson'));
    expect(viaSimulate.status).not.toBe(0);
    expect(viaCheck.status).toBe(1);
    expect(lines(viaCheck.stdout).at(-1)).toMatch(/^NOT OK\b/);
    expect(viaCheck.stdout).toMatch(/10,000/);
    // The same for the number given with --plan.
    const planned = await cli('check', SCHEMA, '--plan', '20000', '-n', '200');
    expect(planned.status).toBe(1);
    // The mistake is the specification's "records": the message is the one simulate ends with, at that entry.
    const said = lines(viaCheck.stdout).filter((line) => /^\s*error: /.test(line));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/error: records: /);
    expect(viaSimulate.stderr).toContain(said[0]!.replace(/^\s*error: records: /, ''));
  });

  it('reports a number of records that is none once, as a mistake of the specification', async () => {
    const negative = put(fresh('negative.spec.json'), { records: -5 });
    const run = await cli('check', SCHEMA, '-s', negative, '-n', '50');
    expect(run.status).toBe(1);
    const said = lines(run.stdout).filter((line) => /^\s*error: /.test(line));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/error: records: /);
  });

  it('refuses a pilot size or a plan that is not a whole number with status 2', async () => {
    for (const args of [['-n', 'x'], ['--plan', '1.5'], ['--plan', '-3']]) {
      const run = await cli('check', SCHEMA, ...args);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('schemasim check --help');
    }
  });
});

// ---------------------------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------------------------

describe('schemasim init', () => {
  it('prints a specification as JSON: what specTemplate() gives', async () => {
    const run = await cli('init', SCHEMA);
    expect(run.status).toBe(0);
    expect(run.stderr).toBe('');
    const spec = JSON.parse(run.stdout) as SimulationSpec;
    expect(spec).toEqual(JSON.parse(JSON.stringify(specTemplate({ schemas }))));
    // "The number of records to put in it (default 1000)"
    expect(spec.records).toBe(1000);
    expect(Object.keys(spec.variables!)).toEqual(expect.arrayContaining(['sex', 'age', 'bmi', 'smoker', 'visits']));
    // "with notes on what each code means"
    expect(spec.variables!.sex!.note).toMatch(/1 = Male/);
    expect(run.stdout.endsWith('}\n')).toBe(true);
    expect(run.stdout).toMatch(/\n {2}"variables": \{\n/);
  });

  it('-n sets the number of records, --bare leaves out the notes', async () => {
    expect((JSON.parse((await cli('init', SCHEMA, '-n', '250')).stdout) as SimulationSpec).records).toBe(250);
    expect((JSON.parse((await cli('init', SCHEMA, '--records', '250')).stdout) as SimulationSpec).records).toBe(250);
    const bare = await cli('init', SCHEMA, '--bare');
    const spec = JSON.parse(bare.stdout) as SimulationSpec;
    expect(spec).toEqual(JSON.parse(JSON.stringify(specTemplate({ schemas, bare: true }))));
    expect(bare.stdout).not.toContain('"note"');
    expect(spec.description).toBeUndefined();
    // The entries themselves are the same.
    const full = JSON.parse((await cli('init', SCHEMA)).stdout) as SimulationSpec;
    for (const [path, entry] of Object.entries(spec.variables!)) expect({ ...full.variables![path], note: undefined }, path).toEqual({ ...entry, note: undefined });
    expect((await cli('init', SCHEMA, '-n', 'lots')).status).toBe(2);
  });

  it('-o writes the file, says what to do next, and prints nothing', async () => {
    const file = join(fresh('nested'), 'cohort.spec.json');
    const run = await cli('init', SCHEMA, '-o', file);
    expect(run.status).toBe(0);
    expect(run.stdout).toBe('');
    expect(readFileSync(file, 'utf8')).toBe((await cli('init', SCHEMA)).stdout);
    expect(run.stderr).toContain(file);
    expect(run.stderr).toContain('schemasim check');
  });

  it('refuses to overwrite a file unless --force is given', async () => {
    const file = put(fresh('mine.spec.json'), '{"records": 3}');
    const refused = await cli('init', SCHEMA, '--out', file);
    expect(refused.status).toBe(2);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toContain(file);
    expect(refused.stderr).toContain('--force');
    expect(readFileSync(file, 'utf8')).toBe('{"records": 3}');
    const forced = await cli('init', SCHEMA, '--out', file, '--force');
    expect(forced.status).toBe(0);
    expect((JSON.parse(readFileSync(file, 'utf8')) as SimulationSpec).records).toBe(1000);
  });

  it('writes a specification that check accepts and simulate follows, as it is', async () => {
    // The steps of the README: init, check, simulate.
    const spec = fresh('made.spec.json');
    const data = fresh('made.ndjson');
    expect((await cli('init', JUNIPER_SCHEMAS, '-n', '150', '-o', spec)).status).toBe(0);
    const checked = await cli('check', JUNIPER_SCHEMAS, '-s', spec, '-n', '300', '--quiet');
    expect(checked.stdout).not.toMatch(/^error/m);
    expect(checked.status).toBe(0);
    const simulated = await cli('simulate', JUNIPER_SCHEMAS, '-s', spec, '-o', data, '--quiet');
    expect(simulated).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(lines(readFileSync(data, 'utf8'))).toHaveLength(150);
  });
});

// ---------------------------------------------------------------------------------------------
// describe
// ---------------------------------------------------------------------------------------------

describe('schemasim describe', () => {
  it('prints what renderDescriptionText() gives for the schema', async () => {
    const run = await cli('describe', SCHEMA);
    expect(run.status).toBe(0);
    expect(run.stderr).toBe('');
    expect(run.stdout).toBe(`${renderDescriptionText(describeSchema({ schemas }))}\n`);
    // Names a specification can use, levels with what each code was taken to mean, ranges, rules.
    for (const name of ['id', 'sex', 'age', 'bmi', 'smoker', 'cigarettes', 'visits', 'visits[].sbp']) expect(run.stdout).toMatch(new RegExp(`^\\s*${name.replace(/[[\]]/g, '\\$&')}  `, 'm'));
    expect(run.stdout).toContain('Male');
    expect(run.stdout).toMatch(/not applicable/i);
    expect(run.stdout).toMatch(/missing/i);
    expect(run.stdout).toMatch(/2 rules/);
  });

  it('--json prints the description that describe() gives', async () => {
    const run = await cli('describe', SCHEMA, '--json');
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(JSON.parse(JSON.stringify(describeSchema({ schemas }))));
    expect(run.stdout.endsWith('}\n')).toBe(true);
  });

  it('--spec applies the "kinds" of a specification', async () => {
    const kinds = put(fresh('kinds.spec.json'), { kinds: { smoker: { '-9': 'value' } } });
    const plain = JSON.parse((await cli('describe', SCHEMA, '--json')).stdout) as { variables: Array<{ path: string; levels: Array<{ value: unknown; kind: string }> }> };
    const applied = JSON.parse((await cli('describe', SCHEMA, '--json', '-s', kinds)).stdout) as typeof plain;
    const kindOf = (description: typeof plain): string => description.variables.find((variable) => variable.path === 'smoker')!.levels.find((level) => level.value === -9)!.kind;
    expect(kindOf(plain)).toBe('missing');
    expect(kindOf(applied)).toBe('value');
  });

  it('describes the Juniper Ridge example from its directory and from its index file alike', async () => {
    const fromDirectory = await cli('describe', JUNIPER_SCHEMAS);
    const fromIndex = await cli('describe', JUNIPER_INDEX_FILE);
    expect(fromDirectory.status).toBe(0);
    expect(fromIndex.stdout).toBe(fromDirectory.stdout);
    expect(fromDirectory.stdout).toMatch(/60 variables/);
    expect(fromDirectory.stdout).toMatch(/45 rules/);
  });
});

// ---------------------------------------------------------------------------------------------
// A whole folder, as schemify hands it over
// ---------------------------------------------------------------------------------------------

describe('schemasim <command> <a whole folder>', () => {
  // "The directory may hold anything else too, as the whole output of schemify does: toy data,
  //  web pages and tools are passed over."
  /** The schema files of the made-up study alone. */
  const alone = (tables: Parameters<typeof marlowSchemas>[0] = ['baseline']): SchemaDocument[] => Object.entries(marlowSchemas(tables)).map(([uri, schema]) => ({ uri, schema }));

  for (const layout of ['package', 'workspace'] as const) {
    it(`every command takes the whole ${layout === 'package' ? 'schema package (schemify 1.x)' : 'workspace (schemify 2.x)'}`, async () => {
      const folder = writeOutput(join(fresh('study'), '..', 'marlow'), schemifyOutput(layout, { spec: true }).files);
      const spec = join(folder, 'marlow-vale.spec.json');

      const described = await cli('describe', folder);
      expect(described.stderr).toBe('');
      expect(described.status).toBe(0);
      expect(described.stdout).toMatch(/^Marlow Vale — Baseline\n/);
      expect(described.stdout).toMatch(/5 variables, 2 rules/);

      const simulated = await cli('simulate', folder, '-n', '25', '--seed', '3');
      expect(simulated.stderr).toBe('');
      expect(simulated.status).toBe(0);
      expect(parsed(simulated.stdout)).toEqual(simulate({ schemas: alone(), records: 25, seed: 3 }));

      const specified = await cli('simulate', folder, '--spec', spec);
      expect(specified.status).toBe(0);
      expect(parsed(specified.stdout)).toEqual(simulate({ schemas: alone(), spec: MARLOW_SPEC as SimulationSpec }));
      expect(parsed(specified.stdout)).toHaveLength(40);

      const checked = await cli('check', folder, '--spec', spec, '-n', '300');
      expect(checked.status).toBe(0);
      expect(checked.stdout).toContain('Marlow Vale — Baseline');

      const started = await cli('init', folder);
      expect(started.status).toBe(0);
      const template = JSON.parse(started.stdout) as SimulationSpec;
      // The variables a specification can say something about: the identifier is not one of them.
      expect(Object.keys(template.variables!)).toEqual(['age', 'sex', 'ever_smoked', 'cigarettes_per_day']);
      // One table: the specification need not say which.
      expect(template.root).toBeUndefined();
    });
  }

  it('says which tables a folder describes, and takes the one named with --root or by its index schema file', async () => {
    const folder = writeOutput(join(fresh('study'), '..', 'marlow'), schemifyOutput('workspace', { tables: ['baseline', 'visits'] }).files);
    const visits = simulate({ schemas: alone(['visits']), records: 6, seed: 2 });
    const baseline = simulate({ schemas: alone(['baseline']), records: 6, seed: 2 });

    for (const command of ['describe', 'simulate', 'check', 'init']) {
      const undecided = await cli(command, folder);
      expect(undecided.status, command).toBe(1);
      // "check" says it in its report, the others on standard error.
      const said = command === 'check' ? undecided.stdout : undecided.stderr;
      if (command !== 'check') expect(undecided.stdout, command).toBe('');
      expect(said, command).toContain('describe 2 tables');
      expect(said, command).toContain('--root');
      // Each table by the name to give, with what tells them apart.
      expect(said, command).toMatch(/^ {2}baseline\.schema\.json {2}Marlow Vale — Baseline, 5 variables$/m);
      expect(said, command).toMatch(/^ {2}visits\.schema\.json {4}Marlow Vale — Clinic visits, 4 variables$/m);
      // No path of this computer in the message.
      expect(said, command).not.toContain(folder);
    }

    const index = join(folder, 'package', 'schemas', 'visits', 'visits.schema.json');
    for (const root of ['visits.schema.json', 'visits', 'visits/visits.schema.json', 'schemas/visits/visits.schema.json', 'Marlow Vale — Clinic visits', index]) {
      const run = await cli('simulate', folder, '-n', '6', '--seed', '2', '--root', root);
      expect(run.stderr, root).toBe('');
      expect(run.status, root).toBe(0);
      expect(parsed(run.stdout), root).toEqual(visits);
    }
    expect(parsed((await cli('simulate', folder, '-n', '6', '--seed', '2', '--root', 'baseline.schema.json')).stdout)).toEqual(baseline);

    // The index schema file instead of the folder: the table it describes, and no other.
    const named = await cli('simulate', index, '-n', '6', '--seed', '2');
    expect(named.stderr).toBe('');
    expect(parsed(named.stdout)).toEqual(visits);

    const unknown = await cli('describe', folder, '--root', 'deaths.schema.json');
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('No schema document matches "deaths.schema.json"');
    expect(unknown.stderr).toContain('visits.schema.json');
  });

  it('reads --root as a file only when it is one of the schema files: another file of that name is a coincidence', async () => {
    const folder = writeOutput(join(fresh('study'), '..', 'marlow'), schemifyOutput('package', { tables: ['baseline', 'visits'] }).files);
    const elsewhere = join(fresh('elsewhere'), '..');
    // Files that happen to be called like a table, in the directory the command is run from.
    put(join(elsewhere, 'visits.schema.json'), { note: 'not a schema of that study' });
    put(join(elsewhere, 'visits'), 'last week');
    const expected = simulate({ schemas: alone(['visits']), records: 5, seed: 2 });
    const before = process.cwd();
    process.chdir(elsewhere);
    try {
      for (const root of ['visits.schema.json', 'visits', './visits.schema.json']) {
        const run = await cli('simulate', folder, '-n', '5', '--seed', '2', '--root', root);
        expect(run.stderr, root).toBe('');
        expect(parsed(run.stdout), root).toEqual(expected);
      }
      // The output of an earlier run, named like the table it holds, does not get in the way of the next.
      const first = await cli('simulate', folder, '-n', '5', '--seed', '2', '--root', 'baseline.schema.json', '-o', 'baseline.schema.json');
      expect(first.status).toBe(0);
      const second = await cli('simulate', folder, '-n', '5', '--seed', '2', '--root', 'baseline.schema.json', '-o', 'baseline.schema.json');
      expect(second.stderr).not.toMatch(/No schema document/);
      expect(second.status).toBe(0);
    } finally {
      process.chdir(before);
    }
    // The same file by another spelling of its path is still that file.
    const index = join(folder, 'visits', 'visits.schema.json');
    const roundabout = join(folder, 'baseline', '..', 'visits', 'visits.schema.json');
    expect(parsed((await cli('simulate', folder, '-n', '5', '--seed', '2', '--root', roundabout)).stdout)).toEqual(expected);
    expect(parsed((await cli('simulate', folder, '-n', '5', '--seed', '2', '--root', index)).stdout)).toEqual(expected);
  });

  it('a schema file that is named decides between tables, and is left alone where there is nothing to decide', async () => {
    const folder = join(fresh('named'), '..');
    const columnsOf = (run: { stdout: string }): string[] => Object.keys(parsed(run.stdout)[0]!);
    // Two tables that refer to each other: neither is the one that nothing refers to.
    const one = put(join(folder, 'pair', 'one.schema.json'), {
      $schema: DRAFT,
      type: 'array',
      items: { type: 'object', properties: { a: { type: 'integer', minimum: 1, maximum: 9 }, twos: { $ref: 'two.schema.json' } }, required: ['a'], additionalProperties: false },
    });
    const two = put(join(folder, 'pair', 'two.schema.json'), {
      $schema: DRAFT,
      type: 'array',
      maxItems: 2,
      items: { type: 'object', properties: { b: { type: 'integer', minimum: 1, maximum: 9 }, ones: { $ref: 'one.schema.json' } }, required: ['b'], additionalProperties: false },
    });
    const undecided = await cli('simulate', join(folder, 'pair'), '-n', '2');
    expect(undecided.status).toBe(1);
    expect(undecided.stderr).toContain('describe 2 tables');
    expect(columnsOf(await cli('simulate', one, '-n', '2'))[0]).toBe('a');
    expect(columnsOf(await cli('simulate', two, '-n', '2'))[0]).toBe('b');

    // A file that only adds to a table defined elsewhere is that table with what it adds.
    const base = put(join(folder, 'extended', 'base.schema.json'), {
      $schema: DRAFT,
      type: 'array',
      items: { type: 'object', properties: { n: { type: 'integer', minimum: 1, maximum: 9 } }, required: ['n'], additionalProperties: false },
    });
    const extended = put(join(folder, 'extended', 'extended.schema.json'), { $schema: DRAFT, allOf: [{ $ref: 'base.schema.json' }], minItems: 2 });
    const run = await cli('simulate', extended, '-n', '3');
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(columnsOf(run)).toEqual(['n']);
    // What it adds holds: two records at least. The table it builds on has no such rule.
    const short = await cli('simulate', extended, '-n', '1');
    expect(short.status).toBe(2);
    expect(short.stderr).toContain('The schema requires at least 2 records; 1 were requested.');
    expect((await cli('simulate', base, '-n', '1')).status).toBe(0);
    expect(parsed((await cli('simulate', join(folder, 'extended'), '-n', '2', '--seed', '4')).stdout)).toEqual(parsed((await cli('simulate', extended, '-n', '2', '--seed', '4')).stdout));
  });

  it('a schema file that is named is the table that is simulated, also when another table embeds it', async () => {
    const folder = join(fresh('embedded'), '..', 'embedding');
    // Each person has visits, and a visit borrows the definition of the identifier from the persons' file.
    put(join(folder, 'person.schema.json'), {
      $schema: DRAFT,
      title: 'Persons',
      type: 'array',
      items: { type: 'object', properties: { person_id: { $ref: '#/$defs/id' }, visits: { $ref: 'visits.schema.json' } }, required: ['person_id', 'visits'], additionalProperties: false },
      $defs: { id: { type: 'integer', minimum: 1, maximum: 99 } },
    });
    const visits = put(join(folder, 'visits.schema.json'), {
      $schema: DRAFT,
      title: 'Visits',
      type: 'array',
      maxItems: 3,
      items: { type: 'object', properties: { person_id: { $ref: 'person.schema.json#/$defs/id' }, bp: { type: 'integer', minimum: 90, maximum: 180 } }, required: ['person_id', 'bp'], additionalProperties: false },
    });
    // The folder: the table that nothing embeds.
    expect(Object.keys(parsed((await cli('simulate', folder, '-n', '1')).stdout)[0]!)).toEqual(['person_id', 'visits']);
    // The file of the visits: the visits, though reading it brings the persons along.
    const run = await cli('simulate', visits, '-n', '2');
    expect(run.stderr).toBe('');
    expect(Object.keys(parsed(run.stdout)[0]!)).toEqual(['person_id', 'bp']);
    expect((await cli('describe', visits)).stdout.split('\n')[0]).toBe('Visits');
    const template = await cli('init', visits);
    expect((JSON.parse(template.stdout) as SimulationSpec).root).toBe('visits.schema.json');
    // --root and the specification still have the last word.
    expect(Object.keys(parsed((await cli('simulate', visits, '-n', '1', '--root', 'person')).stdout)[0]!)).toEqual(['person_id', 'visits']);
    const spec = put(fresh('persons.spec.json'), { root: 'person.schema.json' });
    expect(Object.keys(parsed((await cli('simulate', visits, '-n', '1', '--spec', spec)).stdout)[0]!)).toEqual(['person_id', 'visits']);
  });

  it('simulate says what the schema files left open, as describe and check do', async () => {
    const folder = join(fresh('open'), '..', 'left-open');
    // The reference names a file that is not there; a file of that name in another folder is all there is.
    const index = put(join(folder, 'linnet', 'intake', 'intake.schema.json'), {
      $schema: DRAFT,
      type: 'array',
      items: { type: 'object', properties: { status: { $ref: '../common/defs.json#/$defs/status' } }, required: ['status'], additionalProperties: false },
    });
    put(join(folder, 'other', 'common', 'defs.json'), { $schema: DRAFT, $defs: { status: { const: 'borrowed' } } });
    const note = 'Note: $ref "../common/defs.json#/$defs/status" was matched to other/common/defs.json by file name; its $id or location does not match exactly.\n';
    const run = await cli('simulate', index, '-n', '1');
    expect(run.status).toBe(0);
    expect(parsed(run.stdout)).toEqual([{ status: 'borrowed' }]);
    expect(run.stderr).toBe(note);
    const out = fresh('open.csv');
    expect((await cli('simulate', index, '-n', '1', '-o', out)).stderr.startsWith(note)).toBe(true);
    expect((await cli('simulate', index, '-n', '1', '--quiet')).stderr).toBe('');
    expect((await cli('describe', index)).stdout).toContain('was matched to other/common/defs.json by file name');
  });

  it('init writes the table into the specification, which then finds it in the folder by itself', async () => {
    const folder = writeOutput(join(fresh('study'), '..', 'marlow'), schemifyOutput('package', { tables: ['baseline', 'visits'] }).files);
    const spec = fresh('visits.spec.json');
    const started = await cli('init', folder, '--root', join(folder, 'visits', 'visits.schema.json'), '-o', spec, '-n', '30');
    expect(started.status).toBe(0);
    const written = JSON.parse(readFileSync(spec, 'utf8')) as SimulationSpec;
    // By its name, not by where the folder is on this computer.
    expect(written.root).toBe('visits.schema.json');
    expect(Object.keys(written.variables!)).toEqual(['visit_number', 'systolic_bp', 'attended']);

    const checked = await cli('check', folder, '--spec', spec, '-n', '200');
    expect(checked.stderr).toBe('');
    expect(checked.status).toBe(0);
    expect(checked.stdout).toContain('Marlow Vale — Clinic visits');
    const simulated = await cli('simulate', folder, '--spec', spec);
    expect(simulated.status).toBe(0);
    expect(parsed(simulated.stdout)).toHaveLength(30);
    expect(Object.keys(parsed(simulated.stdout)[0]!)).toEqual(['participant_id', 'visit_number', 'systolic_bp', 'attended']);
    // --root still has the last word.
    const other = await cli('simulate', folder, '--spec', put(fresh('plain.spec.json'), { root: 'visits' }), '--root', 'baseline', '-n', '3');
    expect(other.status).toBe(0);
    expect(Object.keys(parsed(other.stdout)[0]!)).toContain('ever_smoked');
  });
});
