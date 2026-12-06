/** Simulating straight to files, in one piece or in parallel parts (Node.js only). */
import { existsSync } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { SchemaSimError } from '../errors.js';
import { FORMATS, fileExtension, formatFromPath, isFormat } from '../io/format.js';
import { createFileSink, type FileSink } from '../io/node.js';
import { XLSX_MAX_RECORDS } from '../io/xlsx.js';
import type { Format, WriterOptions } from '../io/types.js';
import type { SchemaDocument } from '../schema/resolve.js';
import type { TableTally } from '../schema/table.js';
import { Simulator, type SimulatorOptions } from '../simulate.js';
import type { Issue } from '../spec/issues.js';
import type { SimulationSpec } from '../spec/types.js';

/** Read a specification file (JSON). */
export async function loadSpec(path: string): Promise<SimulationSpec> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    throw new SchemaSimError('io', `Cannot read the specification ${path}: ${(error as Error).message}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    throw new SchemaSimError('spec', `${path} is not valid JSON: ${(error as Error).message}`);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new SchemaSimError('spec', `${path} must hold a JSON object (the specification).`);
  }
  return value as SimulationSpec;
}

export interface FileOptions extends SimulatorOptions {
  /** Where to write. The extension picks the format unless `format` is given. */
  output: string;
  format?: Format;
  /** How many records. Default: the specification's `records`, else 100. */
  records?: number;
  /** Number of the first record (0-based). Default 0. */
  start?: number;
  /** Called after each batch with the number of records written so far. */
  onProgress?: (written: number, total: number) => void;
  /** Options of the output format (JSON indent, sheet name, Parquet compression and row groups, metadata). */
  writer?: WriterOptions;
}

export interface FileResult {
  path: string;
  format: Format;
  records: number;
  /** Number of the first record in the file. */
  start: number;
  bytes: number;
  milliseconds: number;
  /** Records that needed more than one attempt. */
  retried: number;
  /** Remarks about the specification (warnings; errors would have thrown). */
  issues: Issue[];
  /**
   * The tally of the table check, when the file holds one part of the table: `simulateToParts`
   * adds the tallies of the parts up to check the table as a whole.
   * @internal
   */
  tally?: TableTally;
}

function formatOf(output: string, format: Format | undefined): Format {
  if (format !== undefined && !isFormat(format)) {
    throw new SchemaSimError('usage', `Unknown format ${JSON.stringify(format)}. Formats: ${FORMATS.join(', ')}.`);
  }
  const chosen = format ?? formatFromPath(output);
  if (!chosen) {
    throw new SchemaSimError('usage', `Cannot tell the format of ${output} from its name. Use one of .json, .ndjson, .csv, .tsv, .xlsx, .parquet, or name the format.`);
  }
  return chosen;
}

async function writeWith(
  simulator: Simulator,
  options: Pick<FileOptions, 'output' | 'records' | 'start' | 'onProgress' | 'writer'> & { total?: number },
  format: Format,
): Promise<FileResult> {
  const count = options.records ?? simulator.defaultRecords;
  const start = options.start ?? 0;
  simulator.checkCount(count, start, options.total);
  const started = performance.now();
  const before = simulator.diagnostics.retried;
  const writeOptions: Parameters<Simulator['write']>[2] = { ...options.writer, records: count, start };
  if (options.total !== undefined) writeOptions.total = options.total;
  if (options.onProgress) writeOptions.onProgress = options.onProgress;
  let tally: TableTally | undefined;
  writeOptions.onTally = (counted) => {
    tally = counted;
  };
  if (format === 'xlsx' && count > XLSX_MAX_RECORDS) {
    // Said before a million records are simulated for nothing, and before the file is touched.
    throw new SchemaSimError('usage', `Excel sheets hold at most ${XLSX_MAX_RECORDS.toLocaleString('en-US')} records and ${count.toLocaleString('en-US')} were asked for; use Parquet or CSV for larger datasets.`);
  }
  let written: number;
  let sink: FileSink | undefined;
  try {
    sink = createFileSink(options.output);
    written = await simulator.write(format, sink, writeOptions);
  } catch (error) {
    // A file that stops halfway would pass for the dataset: it is removed.
    await sink?.discard();
    if (error instanceof SchemaSimError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== undefined && /^E[A-Z]+$/.test(code)) throw new SchemaSimError('io', `Cannot write ${options.output}: ${(error as Error).message}`);
    // What a writer refuses (more rows than an Excel sheet holds, an option out of range) is a wrong call.
    if (error instanceof RangeError) throw new SchemaSimError('usage', error.message, undefined, { cause: error });
    throw error;
  }
  const info = await stat(options.output);
  const result: FileResult = {
    path: options.output,
    format,
    records: written,
    start,
    bytes: info.size,
    milliseconds: performance.now() - started,
    retried: simulator.diagnostics.retried - before,
    issues: simulator.issues,
  };
  if (tally !== undefined) result.tally = tally;
  return result;
}

/** Simulate records into one file. Memory stays bounded however many records are written. */
export async function simulateToFile(options: FileOptions): Promise<FileResult> {
  const { output, format, records, start, onProgress, writer, ...rest } = options;
  const chosen = formatOf(output, format);
  const simulator = new Simulator(rest);
  const pass: Parameters<typeof writeWith>[1] = { output };
  if (records !== undefined) pass.records = records;
  if (start !== undefined) pass.start = start;
  if (onProgress) pass.onProgress = onProgress;
  if (writer) pass.writer = writer;
  const result = await writeWith(simulator, pass, chosen);
  // A file of records from a later start is a part of a table, but nobody adds its tally to the others.
  delete result.tally;
  return result;
}

export interface PartsOptions extends Omit<FileOptions, 'schemas'> {
  /** The schema documents (plain data: they are handed to the workers). */
  schemas: readonly SchemaDocument[];
  /** Number of files to split the records over. */
  parts: number;
  /** Parallel workers. Default: the number of processors, at most `parts`. */
  workers?: number;
}

/** What a worker needs to write one part; everything in it can be passed between threads. */
export interface PartJob {
  options: Omit<SimulatorOptions, 'schemas'> & { schemas: readonly SchemaDocument[] };
  output: string;
  format: Format;
  records: number;
  start: number;
  /** The size of the dataset the part belongs to: the schema's limits on the number of rows are for the whole. */
  total?: number;
  writer?: WriterOptions;
}

/** Names of the part files for an output name: `cohort.parquet` → `cohort.part-0001-of-0008.parquet`. */
export function partPaths(output: string, parts: number, format?: Format): string[] {
  const extension = extname(output) || (format ? fileExtension(format) : '');
  const stem = join(dirname(output), basename(output, extname(output)));
  const width = Math.max(4, String(parts).length);
  const pad = (n: number): string => String(n).padStart(width, '0');
  return Array.from({ length: parts }, (_, i) => `${stem}.part-${pad(i + 1)}-of-${pad(parts)}${extension}`);
}

/** Write one part in this thread. */
export async function runPart(job: PartJob, onProgress?: (written: number) => void): Promise<FileResult> {
  const simulator = new Simulator(job.options);
  const pass: Parameters<typeof writeWith>[1] = { output: job.output, records: job.records, start: job.start };
  if (job.total !== undefined) pass.total = job.total;
  if (job.writer) pass.writer = job.writer;
  if (onProgress) pass.onProgress = (written) => onProgress(written);
  return writeWith(simulator, pass, job.format);
}

/** The compiled worker script, when this module runs from the built package. */
function workerScript(): string | undefined {
  try {
    const here = fileURLToPath(import.meta.url);
    if (!here.endsWith('.js')) return undefined;
    const candidate = join(dirname(here), 'worker.js');
    return existsSync(candidate) ? candidate : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Simulate records into several files at once. Record number k is the same record whichever
 * part it lands in, so the parts together are exactly the dataset that {@link simulateToFile}
 * would have written in one piece. Parts are written by parallel worker threads.
 */
export async function simulateToParts(options: PartsOptions): Promise<FileResult[]> {
  const { output, format, records, start = 0, onProgress, writer, parts, workers, ...rest } = options;
  if (!Number.isInteger(parts) || parts < 1) throw new SchemaSimError('usage', 'The number of parts must be a whole number, one or more.');
  const chosen = formatOf(output, format);
  // Building the simulator here reports specification errors once, before any worker starts.
  const probe = new Simulator(rest);
  const total = records ?? probe.defaultRecords;
  probe.checkCount(total, start);
  if (parts > Math.max(total, 1)) throw new SchemaSimError('usage', `${total} records cannot be split into ${parts} parts.`);
  const paths = partPaths(output, parts, chosen);
  const jobs: PartJob[] = [];
  const size = Math.floor(total / parts);
  const extra = total - size * parts;
  let next = start;
  for (let i = 0; i < parts; i++) {
    const count = size + (i < extra ? 1 : 0);
    const job: PartJob = { options: rest, output: paths[i]!, format: chosen, records: count, start: next, total: start + total };
    if (writer) job.writer = writer;
    jobs.push(job);
    next += count;
  }

  const progress = new Array<number>(parts).fill(0);
  const report = (part: number, written: number): void => {
    progress[part] = written;
    if (onProgress) onProgress(progress.reduce((sum, n) => sum + n, 0), total);
  };
  const results = new Array<FileResult>(parts);
  const script = workerScript();
  const lanes = Math.max(1, Math.min(workers ?? availableParallelism(), parts));
  let cursor = 0;
  const lane = async (): Promise<void> => {
    for (;;) {
      const part = cursor++;
      if (part >= parts) return;
      const job = jobs[part]!;
      if (!script || lanes === 1) {
        results[part] = await runPart(job, (written) => report(part, written));
        continue;
      }
      results[part] = await new Promise<FileResult>((resolve, reject) => {
        const worker = new Worker(script, { workerData: job });
        let settled = false;
        worker.on('message', (message: { type: 'progress'; written: number } | { type: 'done'; result: FileResult } | { type: 'error'; code: string; message: string }) => {
          if (message.type === 'progress') report(part, message.written);
          else if (message.type === 'done') {
            settled = true;
            resolve(message.result);
          } else {
            settled = true;
            reject(message.code === 'unknown' ? new Error(message.message) : new SchemaSimError(message.code as SchemaSimError['code'], message.message));
          }
        });
        worker.on('error', (error) => {
          settled = true;
          reject(error);
        });
        worker.on('exit', (code) => {
          if (!settled) reject(new Error(`A worker stopped unexpectedly (exit code ${code}) while writing ${job.output}.`));
        });
      });
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));

  // Each part counted its records against what the schema requires of the table as a whole; together they are the table.
  const tallies = results.flatMap((result) => (result.tally === undefined ? [] : [result.tally]));
  for (const result of results) delete result.tally;
  if (start === 0 && tallies.length === parts) {
    try {
      probe.settleTable(tallies);
    } catch (error) {
      // The parts would pass for a valid dataset: they are removed.
      await Promise.all(paths.map((path) => rm(path, { force: true })));
      throw error;
    }
  }
  return results;
}
