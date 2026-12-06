/** The command line: simulate, check, init, describe. */
import { existsSync, realpathSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { renderReportHtml } from '../check/html.js';
import { check } from '../check/report.js';
import { renderReportText } from '../check/text.js';
import { describe, renderDescriptionText } from '../describe.js';
import { SchemaSimError } from '../errors.js';
import { FORMATS, fileExtension, formatFromPath, isFormat } from '../io/format.js';
import type { Format, Sink, WriterOptions } from '../io/types.js';
import type { SchemaDocument } from '../schema/resolve.js';
import { LARGE_TABLE, Simulator, type SimulatorOptions } from '../simulate.js';
import { formatIssue } from '../spec/issues.js';
import type { SimulationSpec } from '../spec/types.js';
import { specTemplate } from '../template.js';
import { version } from '../version.js';
import { loadSpec, simulateToFile, simulateToParts, type FileResult } from './files.js';
import { loadSchemaPackage } from './load.js';

/** Where the command line reads its surroundings from; replaceable in tests. */
export interface CliStreams {
  stdout: { write(chunk: string | Uint8Array): boolean; isTTY?: boolean; once?(event: 'drain', listener: () => void): unknown };
  stderr: { write(chunk: string): boolean; isTTY?: boolean };
}

const HELP = `schemasim ${version} — simulate valid tabular datasets from a JSON Schema

Usage: schemasim <command> <schema> [options]

  <schema>  The directory of a dataset's JSON Schema files, or its index schema
            file (the files it refers to are found automatically). The directory
            may hold anything else too, as the whole output of schemify does: toy
            data, web pages and tools are passed over. When it describes several
            tables, name the index schema file of one, or add --root.

Commands:
  simulate   Simulate records that are valid against the schema
  check      Check a specification before simulating: its errors, then a pilot
             sample compared with what was asked
  init       Write a starting specification to edit
  describe   List the variables, codes and rules as the simulator reads them

Run "schemasim <command> --help" for the options of a command.
`;

const HELP_SIMULATE = `Usage: schemasim simulate <schema> [options]

Simulate records that are valid against the schema. With no specification, every
variable is drawn from the values its schema allows, skip rules are honoured and
nothing is missing.

  -s, --spec <file>        Specification: what is known beyond the schema (JSON)
  -n, --records <number>   How many records (default: the specification's
                           "records", else 100)
  -o, --out <file>         Output file; its extension picks the format:
                           .json .ndjson .csv .tsv .xlsx .parquet
  -f, --format <format>    Format, when no file name tells it
                           (${FORMATS.join(', ')})
      --seed <seed>        Seed of the random numbers; the same seed gives the
                           same data (default: the specification's, else 1)
      --root <name>        Which table, when the directory describes several:
                           the file name, path or title of its index schema
      --start <number>     Number of the first record, to produce one dataset in
                           several runs (default 0)
      --parts <number>     Split the output over this many files, written in
                           parallel
      --workers <number>   Parallel workers for --parts (default: one per processor)
      --pretty             Indent JSON output
      --no-validate        Do not prove each record valid before writing it (faster)
      --assert-formats     Treat "format" (date, email…) as a constraint
  -q, --quiet              No progress, notes or summary on standard error
  -h, --help

Without --out, records go to standard output as JSON. From ${LARGE_TABLE.toLocaleString('en-US')} records on,
Parquet is the format to prefer: with neither --out nor --format, the records are
then written to a .parquet file in the current directory.

Examples:
  schemasim simulate schemas/ -n 500 -o cohort.csv
  schemasim simulate schemas/ --spec cohort.spec.json -n 2000000 -o cohort.parquet
  schemasim simulate schemas/ -s cohort.spec.json -n 20000000 -o cohort.parquet --parts 8
`;

const HELP_CHECK = `Usage: schemasim check <schema> [options]

Check a specification against the schema before simulating. Lists what is wrong
with it, then simulates a pilot sample and compares it, variable by variable,
with what was asked.

  -s, --spec <file>        Specification to check (without one: the schema's defaults)
  -n, --records <number>   Size of the pilot sample (default 2000)
      --plan <number>      Records you intend to simulate, for a time estimate
      --html <file>        Write the report as a self-contained web page
      --json <file>        Write the report as JSON
      --all                List every variable, not only those the specification
                           mentions or that raised a remark
      --seed <seed>        Seed of the pilot
      --root <name>        Which table, when the directory describes several:
                           the file name, path or title of its index schema
      --assert-formats     Treat "format" (date, email…) as a constraint
  -q, --quiet              Print only errors and warnings
  -h, --help

Exit status: 0 when the specification can be simulated, 1 when it has errors.

Example:
  schemasim check schemas/ --spec cohort.spec.json --html check.html
`;

const HELP_INIT = `Usage: schemasim init <schema> [options]

Write a starting specification: one entry per variable stating what the
simulator does by default, with notes on what each code means. Edit the numbers,
delete what you do not care about, then run "schemasim check".

  -o, --out <file>         Where to write it (default: standard output)
  -n, --records <number>   The number of records to put in it (default 1000)
      --bare               Without the explanatory notes
      --force              Overwrite an existing file
      --root <name>        Which table, when the directory describes several:
                           the file name, path or title of its index schema
  -h, --help
`;

const HELP_DESCRIBE = `Usage: schemasim describe <schema> [options]

List the variables with the names a specification uses for them, their levels
and what each code was taken to mean (a value, "not applicable", missing), their
ranges, and the rules that link variables.

  -s, --spec <file>        A specification whose "kinds" (reclassified codes) apply
      --json               As JSON
      --root <name>        Which table, when the directory describes several:
                           the file name, path or title of its index schema
  -h, --help
`;

type Options = NonNullable<ParseArgsConfig['options']>;

const COMMON: Options = {
  help: { type: 'boolean', short: 'h' },
  root: { type: 'string' },
  spec: { type: 'string', short: 's' },
};

function parse(args: string[], options: Options): { values: Record<string, string | boolean | undefined>; schema: string } {
  let parsed;
  try {
    parsed = parseArgs({ args, options: { ...COMMON, ...options }, allowPositionals: true, strict: true, allowNegative: true });
  } catch (error) {
    // Node's message goes on to explain positional arguments; the first sentence says it all.
    throw new SchemaSimError('usage', (error as Error).message.split(/(?<=\.)\s/)[0]!);
  }
  const values = parsed.values as Record<string, string | boolean | undefined>;
  if (values.help) return { values, schema: '' };
  if (parsed.positionals.length === 0) throw new SchemaSimError('usage', 'Name the schema: a directory of JSON Schema files, or the index schema file.');
  if (parsed.positionals.length > 1) throw new SchemaSimError('usage', `Expected one schema path, got ${parsed.positionals.length}: ${parsed.positionals.join(', ')}.`);
  return { values, schema: parsed.positionals[0]! };
}

function wholeNumber(value: string | boolean | undefined, name: string, min = 0): number | undefined {
  if (value === undefined) return undefined;
  const text = String(value).replace(/[_,]/g, '');
  const n = Number(text);
  if (text.trim() === '' || !Number.isInteger(n) || n < min) throw new SchemaSimError('usage', `--${name} takes a whole number${min > 0 ? `, ${min} or more` : ''}; got "${String(value)}".`);
  return n;
}

function seedOf(value: string | boolean | undefined): number | string | undefined {
  if (value === undefined) return undefined;
  const text = String(value);
  return /^-?\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : text;
}

/** Is there a file at this path? */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The schema document that a path on disk is, when the path is one of the files that were loaded:
 * under the same spelling, or as the same file reached another way (a link, another letter case).
 */
function loadedAs(path: string, schemas: readonly SchemaDocument[]): string | undefined {
  if (!isFile(path)) return undefined;
  const href = pathToFileURL(resolve(path)).href;
  if (schemas.some((document) => document.uri === href)) return href;
  try {
    const real = realpathSync.native(resolve(path));
    for (const document of schemas) {
      if (document.uri.startsWith('file:') && realpathSync.native(fileURLToPath(document.uri)) === real) return document.uri;
    }
  } catch {
    // not to be found that way
  }
  return undefined;
}

async function inputs(schema: string, values: Record<string, string | boolean | undefined>): Promise<{ schemas: SchemaDocument[]; spec?: SimulationSpec; base: SimulatorOptions }> {
  const { documents: schemas, roots } = await loadSchemaPackage(schema);
  const base: SimulatorOptions = { schemas };
  let spec: SimulationSpec | undefined;
  if (typeof values.spec === 'string') {
    spec = await loadSpec(values.spec);
    base.spec = spec;
  }
  if (typeof values.root === 'string') {
    // The index schema may be named the way a shell completes it, as the path of the file. Only a
    // path to one of the schema files is read that way: any other file of that name is a coincidence.
    base.root = loadedAs(values.root, schemas) ?? values.root;
  } else if ((spec as { root?: unknown } | undefined)?.root === undefined) {
    // A schema file that is named is the table to simulate, whatever tables its references bring
    // along. (A file of definitions describes none: then the usual choice applies.)
    const own = loadedAs(schema, schemas);
    if (own !== undefined && roots[0]?.uri === own) base.root = own;
  }
  const seed = seedOf(values.seed);
  if (seed !== undefined) base.seed = seed;
  if (values['assert-formats'] === true) base.assertFormats = true;
  const out: { schemas: SchemaDocument[]; spec?: SimulationSpec; base: SimulatorOptions } = { schemas, base };
  if (spec) out.spec = spec;
  return out;
}

function duration(milliseconds: number): string {
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;
  const seconds = milliseconds / 1000;
  if (seconds < 90) return `${seconds.toFixed(1)} s`;
  return `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['kB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

/** Progress on one line of a terminal, redrawn a few times a second. */
function progressLine(streams: CliStreams, enabled: boolean): { update(written: number, total: number): void; clear(): void } {
  if (!enabled || !streams.stderr.isTTY) return { update: () => undefined, clear: () => undefined };
  const started = Date.now();
  let last = 0;
  let shown = false;
  return {
    update(written, total) {
      const now = Date.now();
      if (now - last < 200 && written < total) return;
      last = now;
      const rate = written / Math.max((now - started) / 1000, 0.001);
      const left = rate > 0 ? (total - written) / rate : 0;
      streams.stderr.write(`\r\x1b[K${written.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} records (${Math.round(rate).toLocaleString('en-US')}/s${written < total ? `, about ${duration(left * 1000)} left` : ''})`);
      shown = true;
    },
    clear() {
      if (shown) streams.stderr.write('\r\x1b[K');
    },
  };
}

function stdoutSink(streams: CliStreams): Sink {
  return {
    write(chunk) {
      if (streams.stdout.write(chunk)) return;
      if (!streams.stdout.once) return;
      return new Promise<void>((done) => {
        streams.stdout.once!('drain', done);
      });
    },
  };
}

async function simulateCommand(args: string[], streams: CliStreams): Promise<number> {
  const { values, schema } = parse(args, {
    records: { type: 'string', short: 'n' },
    out: { type: 'string', short: 'o' },
    format: { type: 'string', short: 'f' },
    seed: { type: 'string' },
    start: { type: 'string' },
    parts: { type: 'string' },
    workers: { type: 'string' },
    pretty: { type: 'boolean' },
    validate: { type: 'boolean' },
    'assert-formats': { type: 'boolean' },
    quiet: { type: 'boolean', short: 'q' },
  });
  if (values.help) {
    streams.stdout.write(HELP_SIMULATE);
    return 0;
  }
  const quiet = values.quiet === true;
  const note = (text: string): void => {
    if (!quiet) streams.stderr.write(`${text}\n`);
  };
  const { schemas, base } = await inputs(schema, values);
  if (values.validate === false) base.validate = false;
  const records = wholeNumber(values.records, 'records');
  const start = wholeNumber(values.start, 'start');
  const parts = wholeNumber(values.parts, 'parts', 1);
  const workers = wholeNumber(values.workers, 'workers', 1);
  let format: Format | undefined;
  if (typeof values.format === 'string') {
    const name = values.format.toLowerCase();
    if (!isFormat(name)) throw new SchemaSimError('usage', `Unknown format "${values.format}". Formats: ${FORMATS.join(', ')}.`);
    format = name;
  }
  let output = typeof values.out === 'string' ? values.out : undefined;
  if (output !== undefined && format === undefined) {
    format = formatFromPath(output);
    if (!format) throw new SchemaSimError('usage', `Cannot tell the format of ${output} from its name. Use an extension such as .csv or .parquet, or add --format.`);
  }
  const writer: WriterOptions = {};
  if (values.pretty === true) writer.indent = 2;

  // The simulator is built once here so that specification errors surface before anything is written.
  const simulator = new Simulator(base);
  // What the schema files left open: a reference answered by a file whose name merely fits, a file that lies there twice.
  for (const warning of simulator.model.set.warnings) note(`Note: ${warning}`);
  for (const issue of simulator.issues) if (issue.severity === 'warning') note(formatIssue(issue));
  const count = records ?? simulator.defaultRecords;
  simulator.checkCount(count, start ?? 0);

  if (output === undefined && (parts !== undefined || format === 'xlsx' || format === 'parquet' || (format === undefined && count >= LARGE_TABLE))) {
    // Binary and large outputs need a file; large ones default to Parquet.
    const chosen: Format = format ?? 'parquet';
    output = `schemasim-${count}${fileExtension(chosen)}`;
    if (existsSync(output)) throw new SchemaSimError('usage', `${output} already exists; name the output file with --out.`);
    if (format === undefined) note(`${count.toLocaleString('en-US')} records is a large table: writing Parquet to ${output} (choose otherwise with --out or --format).`);
    format = chosen;
  }
  format ??= 'json';
  if (count >= LARGE_TABLE && (format === 'json' || format === 'xlsx')) {
    note(`Note: ${format === 'json' ? 'JSON' : 'Excel'} is a heavy format for ${count.toLocaleString('en-US')} records; Parquet (-o file.parquet) is smaller and faster to read.`);
  }

  const progress = progressLine(streams, !quiet);
  const summary = (results: FileResult[], milliseconds: number): void => {
    progress.clear();
    const total = results.reduce((sum, result) => sum + result.records, 0);
    const bytes = results.reduce((sum, result) => sum + result.bytes, 0);
    const retried = results.reduce((sum, result) => sum + result.retried, 0);
    const where = results.length === 1 ? results[0]!.path : `${results.length} files (${results[0]!.path} …)`;
    // One file: the time splits into preparing (reading the schema, fitting the models of the specification)
    // and writing. A small run is mostly preparing, and its records per second say nothing about a large one.
    const writing = results.length === 1 ? Math.min(results[0]!.milliseconds, milliseconds) : milliseconds;
    const preparing = milliseconds - writing;
    const rate = (over: number): string => `${Math.round((total / Math.max(over, 1)) * 1000).toLocaleString('en-US')} records/s`;
    const timing = preparing >= 100 && preparing > 0.2 * milliseconds ? `${duration(preparing)} preparing, then ${rate(writing)}` : rate(milliseconds);
    note(
      `Wrote ${total.toLocaleString('en-US')} simulated records to ${where}: ${size(bytes)} in ${duration(milliseconds)} (${timing})` +
        (retried > 0 ? `; ${retried === 1 ? '1 record' : `${retried.toLocaleString('en-US')} records`} needed a second attempt` : ''),
    );
  };

  const started = performance.now();
  if (output === undefined) {
    const writeOptions: Parameters<Simulator['write']>[2] = { ...writer, records: count };
    if (start !== undefined) writeOptions.start = start;
    await simulator.write(format, stdoutSink(streams), writeOptions);
    if (format === 'json') streams.stdout.write('\n');
    return 0;
  }
  if (parts !== undefined && parts > 1) {
    const partsOptions: Parameters<typeof simulateToParts>[0] = { ...base, schemas, output, format, records: count, parts, writer, onProgress: progress.update };
    if (start !== undefined) partsOptions.start = start;
    if (workers !== undefined) partsOptions.workers = workers;
    const results = await simulateToParts(partsOptions);
    summary(results, performance.now() - started);
    return 0;
  }
  const fileOptions: Parameters<typeof simulateToFile>[0] = { ...base, output, format, records: count, writer, onProgress: progress.update };
  if (start !== undefined) fileOptions.start = start;
  const result = await simulateToFile(fileOptions);
  summary([result], performance.now() - started);
  return 0;
}

async function writeText(path: string, text: string): Promise<void> {
  try {
    await mkdir(dirname(resolve(path)), { recursive: true });
    await writeFile(path, text);
  } catch (error) {
    throw new SchemaSimError('io', `Cannot write ${path}: ${(error as Error).message}`);
  }
}

async function checkCommand(args: string[], streams: CliStreams): Promise<number> {
  const { values, schema } = parse(args, {
    records: { type: 'string', short: 'n' },
    plan: { type: 'string' },
    html: { type: 'string' },
    json: { type: 'string' },
    all: { type: 'boolean' },
    seed: { type: 'string' },
    'assert-formats': { type: 'boolean' },
    quiet: { type: 'boolean', short: 'q' },
  });
  if (values.help) {
    streams.stdout.write(HELP_CHECK);
    return 0;
  }
  const { base } = await inputs(schema, values);
  const options: Parameters<typeof check>[0] = { ...base };
  const records = wholeNumber(values.records, 'records');
  if (records !== undefined) options.records = records;
  const planned = wholeNumber(values.plan, 'plan') ?? base.spec?.records;
  // A number of records that is none (the specification's, when it is wrong) is reported as such, not planned for.
  if (planned !== undefined && Number.isInteger(planned) && planned >= 0) options.planned = planned;
  const report = check(options);
  if (typeof values.html === 'string') await writeText(values.html, renderReportHtml(report));
  if (typeof values.json === 'string') await writeText(values.json, `${JSON.stringify(report, null, 2)}\n`);
  if (values.quiet === true) {
    const lines = report.issues.filter((issue) => issue.severity !== 'info').map(formatIssue);
    for (const variable of report.variables) for (const flag of variable.flags) if (flag.severity === 'warning') lines.push(`warning: ${variable.path}: ${flag.message}`);
    if (lines.length > 0) streams.stdout.write(`${lines.join('\n')}\n`);
  } else {
    streams.stdout.write(`${renderReportText(report, { all: values.all === true })}\n`);
    if (typeof values.html === 'string') streams.stderr.write(`Report written to ${values.html}\n`);
  }
  return report.ok ? 0 : 1;
}

async function initCommand(args: string[], streams: CliStreams): Promise<number> {
  const { values, schema } = parse(args, {
    out: { type: 'string', short: 'o' },
    records: { type: 'string', short: 'n' },
    bare: { type: 'boolean' },
    force: { type: 'boolean' },
  });
  if (values.help) {
    streams.stdout.write(HELP_INIT);
    return 0;
  }
  const { base } = await inputs(schema, values);
  const options: Parameters<typeof specTemplate>[0] = { ...base };
  const records = wholeNumber(values.records, 'records');
  if (records !== undefined) options.records = records;
  if (values.bare === true) options.bare = true;
  const text = `${JSON.stringify(specTemplate(options), null, 2)}\n`;
  if (typeof values.out === 'string') {
    if (existsSync(values.out) && values.force !== true) throw new SchemaSimError('usage', `${values.out} already exists; use --force to overwrite it.`);
    await writeText(values.out, text);
    streams.stderr.write(`Specification written to ${values.out}. Edit it, then run: schemasim check ${schema} --spec ${values.out}\n`);
  } else {
    streams.stdout.write(text);
  }
  return 0;
}

async function describeCommand(args: string[], streams: CliStreams): Promise<number> {
  const { values, schema } = parse(args, { json: { type: 'boolean' } });
  if (values.help) {
    streams.stdout.write(HELP_DESCRIBE);
    return 0;
  }
  const { base } = await inputs(schema, values);
  const description = describe(base);
  streams.stdout.write(values.json === true ? `${JSON.stringify(description, null, 2)}\n` : `${renderDescriptionText(description)}\n`);
  return 0;
}

/**
 * Run the command line with the given arguments (without the program name). Resolves to the
 * exit status: 0 success, 1 the schema or specification is unusable (or a check found
 * errors), 2 the command was called wrongly.
 */
export async function main(args: string[], streams: CliStreams = process): Promise<number> {
  const [command, ...rest] = args;
  try {
    switch (command) {
      case 'simulate':
        return await simulateCommand(rest, streams);
      case 'check':
        return await checkCommand(rest, streams);
      case 'init':
        return await initCommand(rest, streams);
      case 'describe':
        return await describeCommand(rest, streams);
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        streams.stdout.write(HELP);
        return command === undefined ? 2 : 0;
      case '--version':
      case '-v':
      case 'version':
        streams.stdout.write(`${version}\n`);
        return 0;
      default:
        throw new SchemaSimError('usage', `Unknown command "${command}". Commands: simulate, check, init, describe.`);
    }
  } catch (error) {
    if (error instanceof SchemaSimError) {
      streams.stderr.write(`schemasim: ${error.message}\n`);
      if (error.code === 'usage') {
        streams.stderr.write(`Run "schemasim ${command && ['simulate', 'check', 'init', 'describe'].includes(command) ? `${command} ` : ''}--help" for usage.\n`);
        return 2;
      }
      return 1;
    }
    if ((error as NodeJS.ErrnoException)?.code === 'EPIPE') return 0;
    throw error;
  }
}
