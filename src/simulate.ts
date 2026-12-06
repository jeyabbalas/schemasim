/**
 * The simulator: schemas (and optionally a specification) in, valid records out.
 */
import { columnsOf } from './columns.js';
import { Engine, type RecordOptions } from './engine/engine.js';
import { Diagnostics } from './engine/types.js';
import { SchemaSimError } from './errors.js';
import { MemorySink, createTableWriter } from './io/index.js';
import type { Column, Format, Sink, WriterOptions } from './io/types.js';
import { valueKey, type Json, type JsonObject } from './json.js';
import { hashString32 } from './rng.js';
import { compileModel, type RecordModel, type TableModel, type ValueModel } from './schema/model.js';
import { SchemaSet, type SchemaDocument } from './schema/resolve.js';
import type { ValidationIssue } from './schema/validate.js';
import { applySpec, type AppliedSpec } from './spec/apply.js';
import { Issues, didYouMean, formatIssue, type Issue } from './spec/issues.js';
import type { SimulationSpec } from './spec/types.js';
import { version } from './version.js';

export interface SimulatorOptions {
  /** The JSON Schema documents of the table: the index schema and everything it refers to. */
  schemas: readonly SchemaDocument[] | SchemaSet;
  /** What is known about the data beyond the schema. */
  spec?: SimulationSpec;
  /** Which index schema to simulate when the set has several: a file name, `$id` or title. */
  root?: string;
  /** Seed of the random numbers (overrides the specification's). The same seed gives the same data. */
  seed?: number | string;
  /** Prove every record valid against the schema before it is returned. Default true. */
  validate?: boolean;
  /** Treat `format` (date, email…) as a constraint when validating. Default false, as in JSON Schema 2020-12. */
  assertFormats?: boolean;
  /**
   * Carry on when the specification has errors, ignoring the entries concerned (they are
   * listed in `issues`). Default false: errors throw.
   */
  lenient?: boolean;
  /** Attempts per record before giving up. Default 200. */
  maxAttempts?: number;
  /** Records simulated to fit models that are given an overall figure (`prevalence`, `mean`). Default 4000. */
  calibrationRecords?: number;
}

export interface BatchOptions {
  /** Records per batch. Default 1000. */
  batchSize?: number;
  /** Number of the first record (0-based). Default 0. */
  start?: number;
}

/** Walk every value model of a table: variables at all levels, list elements, lookup values. */
export function* valueModels(model: TableModel): Generator<ValueModel> {
  const seen = new Set<object>();
  function* visitValue(value: ValueModel): Generator<ValueModel> {
    if (seen.has(value)) return;
    seen.add(value);
    yield value;
    for (const cell of value.cells) {
      if (cell.type === 'array') {
        for (const item of cell.model.prefix) yield* visitValue(item);
        if (cell.model.element) yield* visitValue(cell.model.element);
      } else if (cell.type === 'object') {
        if (cell.model.type === 'record') yield* visitRecord(cell.model);
        else yield* visitValue(cell.model.value);
      }
    }
  }
  function* visitRecord(record: RecordModel): Generator<ValueModel> {
    for (const variable of record.variables) yield* visitValue(variable);
  }
  yield* visitRecord(model.record);
}

/** Reclassify codes as the specification's `kinds` says. Must run before plans are made. */
function applyKinds(model: TableModel, kinds: SimulationSpec['kinds'], issues: Issues): void {
  if (kinds === undefined) return;
  if (kinds === null || typeof kinds !== 'object' || Array.isArray(kinds)) {
    issues.error('kinds', 'bad-kinds', '"kinds" maps variables to { code: kind }.');
    return;
  }
  const byPath = new Map<string, ValueModel>();
  for (const value of valueModels(model)) if (!byPath.has(value.path)) byPath.set(value.path, value);
  for (const [path, table] of Object.entries(kinds)) {
    const value = byPath.get(path);
    if (!value) {
      issues.error(`kinds.${path}`, 'unknown-variable', `The schema has no variable "${path}".`, didYouMean(path, byPath.keys()) || undefined);
      continue;
    }
    for (const [code, kind] of Object.entries(table ?? {})) {
      const where = `kinds.${path}.${code}`;
      if (kind !== 'value' && kind !== 'structural' && kind !== 'missing') {
        issues.error(where, 'bad-kind', 'A kind is "value", "structural" or "missing".');
        continue;
      }
      const cell =
        value.cells.find((c) => c.type === 'const' && (c.key === valueKey(code) || String(c.value) === code)) ??
        value.cells.find((c) => c.label !== undefined && c.label.trim().toLowerCase() === code.trim().toLowerCase());
      if (!cell) {
        issues.error(where, 'unknown-level', `${path} has no level ${JSON.stringify(code)}.`);
        continue;
      }
      cell.kind = kind;
      cell.kindSource = 'spec';
    }
  }
}

export class Simulator {
  readonly model: TableModel;
  readonly engine: Engine;
  readonly spec: SimulationSpec;
  readonly seed: number | string;
  /** Problems and remarks about the specification. */
  readonly issues: Issue[];
  /** What the specification does to each variable, in words. */
  readonly applied: AppliedSpec;
  /** Counters of how generation went; they accumulate over the life of the simulator. */
  readonly diagnostics = new Diagnostics();
  private readonly recordOptions: RecordOptions;
  private readonly seen = new Set<string>();
  private readonly dedupe: boolean;

  constructor(options: SimulatorOptions) {
    const spec = options.spec ?? {};
    if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new SchemaSimError('spec', 'The specification must be a JSON object.');
    }
    this.spec = spec;
    const issues = new Issues();
    const set = options.schemas instanceof SchemaSet ? options.schemas : new SchemaSet(options.schemas);
    const compileOptions: { root?: string; assertFormats?: boolean } = {};
    const root = options.root ?? spec.root;
    if (root !== undefined) compileOptions.root = root;
    if (options.assertFormats) compileOptions.assertFormats = true;
    // A fresh model per simulator: the specification may reclassify its codes.
    this.model = compileModel(set, compileOptions);
    applyKinds(this.model, spec.kinds, issues);

    this.seed = options.seed ?? spec.seed ?? 1;
    if (typeof this.seed !== 'number' && typeof this.seed !== 'string') {
      throw new SchemaSimError('spec', 'seed must be a number or a string.');
    }
    const engineOptions: { seed: number | string; decimals?: number } = { seed: this.seed };
    if (spec.decimals !== undefined) {
      if (Number.isInteger(spec.decimals) && spec.decimals >= 0 && spec.decimals <= 12) engineOptions.decimals = spec.decimals;
      else issues.error('decimals', 'bad-decimals', 'decimals is a whole number from 0 to 12.');
    }
    if (spec.records !== undefined && (!Number.isInteger(spec.records) || spec.records < 0)) {
      issues.error('records', 'bad-records', 'records is a whole number, zero or more.');
    }
    this.engine = new Engine(this.model, engineOptions);
    this.applied = applySpec(this.engine, spec, issues);
    if (issues.hasErrors && !options.lenient) {
      const errors = issues.errors;
      throw new SchemaSimError(
        'spec',
        `The specification has ${errors.length} error${errors.length === 1 ? '' : 's'}:\n${errors.slice(0, 20).map((issue) => `  ${formatIssue(issue)}`).join('\n')}${errors.length > 20 ? `\n  … and ${errors.length - 20} more` : ''}`,
        { issues: issues.list },
      );
    }
    try {
      this.engine.finalize();
    } catch (error) {
      if (!(error instanceof SchemaSimError) || !options.lenient) throw error;
      issues.error('', 'circular-dependency', error.message);
    }
    this.recordOptions = {};
    if (options.validate === false) this.recordOptions.validate = false;
    if (options.maxAttempts !== undefined) this.recordOptions.maxAttempts = options.maxAttempts;
    this.dedupe = this.model.uniqueItems && this.engine.capacity === Infinity;
    this.calibrate(options.calibrationRecords ?? 4000, issues);
    this.issues = issues.list;
  }

  /** Fit the intercepts of models that were given an overall figure, one after the other in drawing order. */
  private calibrate(records: number, issues: Issues): void {
    const calibrations = this.applied.calibrations;
    if (calibrations.length === 0 || records <= 0) return;
    const position = new Map<string, number>();
    this.engine.root.order.forEach((node, i) => {
      const plan = this.engine.root.plans[node];
      if (plan) position.set(plan.model.path, i);
    });
    const rank = (path: string): number => {
      // Fields of nested entries wait for the top-level variable that contains them.
      const top = path.split(/[.[]/)[0]!;
      return (position.get(path) ?? position.get(top) ?? 0) + (position.has(path) ? 0 : 0.5);
    };
    const ordered = [...calibrations].sort((a, b) => rank(a.path) - rank(b.path));
    const scratch = new Diagnostics();
    for (const calibration of ordered) {
      calibration.samples = [];
      this.engine.observe(true);
      try {
        for (let i = 0; i < records; i++) this.engine.record(i, scratch, { validate: false, maxAttempts: 20 });
      } catch {
        // A record that cannot be generated is reported when the data are simulated; fit on what was seen.
      } finally {
        this.engine.observe(false);
      }
      const samples = calibration.samples;
      calibration.samples = null;
      if (samples.length < 30) {
        issues.warning(
          `variables.${calibration.path}.model`,
          'calibration-skipped',
          `Too few records (${samples.length} of ${records}) have a substantive value of ${calibration.path} to fit the model to ${calibration.describe}; the figure is used as the reference-group value instead.`,
        );
        continue;
      }
      calibration.intercept = calibration.solve(samples);
    }
  }

  /** The columns of the table, typed for the output writers. */
  columns(): Column[] {
    return columnsOf(this.model);
  }

  /** The number of records to simulate when none is given: the specification's, else 100. */
  get defaultRecords(): number {
    return this.spec.records ?? Math.min(Math.max(100, this.model.minItems), this.model.maxItems);
  }

  /** Throws when the table cannot have `count` records. */
  checkCount(count: number, start = 0): void {
    if (!Number.isInteger(count) || count < 0 || !Number.isInteger(start) || start < 0) {
      throw new SchemaSimError('usage', 'The number of records must be a whole number, zero or more.');
    }
    if (count < this.model.minItems || count > this.model.maxItems) {
      throw new SchemaSimError(
        'usage',
        `The schema requires ${this.model.maxItems === Infinity ? `at least ${this.model.minItems}` : `between ${this.model.minItems} and ${this.model.maxItems}`} records; ${count} were requested.`,
      );
    }
    if (start + count > this.engine.capacity) {
      const limits = this.engine.capacityLimits().sort((a, b) => a.capacity - b.capacity);
      const tightest = limits[0]!;
      throw new SchemaSimError(
        'usage',
        `${start + count} distinct records were requested, but ${tightest.path} can only take ${tightest.capacity.toLocaleString('en-US')} different values (it must be different in every record).`,
      );
    }
  }

  /** Record number `index` (0-based). The same simulator settings always give the same record. */
  record(index: number): JsonObject {
    return this.engine.record(index, this.diagnostics, this.recordOptions);
  }

  /** Is the space of possible rows so large that two equal rows will not occur by chance? */
  private rowsAreDistinctByChance(count: number): boolean {
    let bits = 0;
    for (const plan of this.engine.root.plans) {
      let size = 0;
      for (const cell of plan.cells) {
        if (cell.cell.kind !== 'value') continue;
        if (cell.type === 'const') size += 1;
        else if (cell.type === 'number') size += Math.min(cell.set.size, 2 ** 20);
        else if (cell.type === 'string') size += Math.min(cell.text.size, 2 ** 20);
        else size += 2 ** 10;
      }
      bits += Math.log2(Math.max(size, 1));
    }
    return bits > 2 * Math.log2(Math.max(count, 2)) + 40;
  }

  private distinct(record: JsonObject, index: number): JsonObject {
    // Rows must differ (uniqueItems) and no identifier guarantees it: replace repeats.
    for (let shift = 1; ; shift++) {
      const text = JSON.stringify(record);
      const key = `${hashString32(text)}:${hashString32(text, 0x9e3779b9)}:${text.length}`;
      if (!this.seen.has(key)) {
        this.seen.add(key);
        return record;
      }
      this.diagnostics.duplicateRows++;
      if (shift > 60) {
        throw new SchemaSimError(
          'generation',
          `The schema requires every record to be different, but no more than ${this.seen.size} distinct records could be produced.`,
        );
      }
      record = this.engine.record(index, this.diagnostics, this.recordOptions, shift);
    }
  }

  /** Simulate `count` records (default: the specification's `records`, else 100), starting at record `start`. */
  records(count = this.defaultRecords, start = 0): JsonObject[] {
    const out: JsonObject[] = [];
    for (const batch of this.batches(count, { batchSize: Math.max(count, 1), start })) for (const record of batch) out.push(record);
    return out;
  }

  /** Simulate `count` records in batches, for output that is written as it is produced. */
  *batches(count = this.defaultRecords, options: BatchOptions = {}): Generator<JsonObject[]> {
    const start = options.start ?? 0;
    const batchSize = Math.max(1, Math.floor(options.batchSize ?? 1000));
    this.checkCount(count, start);
    const dedupe = this.dedupe && !this.rowsAreDistinctByChance(count);
    if (dedupe) this.seen.clear();
    for (let done = 0; done < count; ) {
      const size = Math.min(batchSize, count - done);
      const batch = new Array<JsonObject>(size);
      for (let i = 0; i < size; i++) {
        const index = start + done + i;
        const record = this.engine.record(index, this.diagnostics, this.recordOptions);
        batch[i] = dedupe ? this.distinct(record, index) : record;
      }
      done += size;
      yield batch;
    }
  }

  /**
   * Simulate `count` records straight into a sink, in the given format. Memory stays bounded
   * however many records are written. Returns the number written.
   */
  async write(
    format: Format,
    sink: Sink,
    options: BatchOptions & WriterOptions & { records?: number; onProgress?: (written: number, total: number) => void } = {},
  ): Promise<number> {
    const count = options.records ?? this.defaultRecords;
    this.checkCount(count, options.start ?? 0);
    const { records: _records, onProgress, batchSize, start, ...writerOptions } = options;
    void _records;
    if (format === 'parquet') {
      // Formats that can carry a note say what the file is: nobody should mistake it for real data.
      const provenance = { simulated: true, generator: `schemasim ${version}`, seed: this.seed, firstRecord: start ?? 0, records: count, schema: this.model.title ?? this.model.root.uri };
      writerOptions.metadata = { schemasim: JSON.stringify(provenance), ...writerOptions.metadata };
    }
    const writer = createTableWriter(format, sink, this.columns(), writerOptions);
    const batchOptions: BatchOptions = { batchSize: batchSize ?? 2000 };
    if (start !== undefined) batchOptions.start = start;
    for (const batch of this.batches(count, batchOptions)) {
      await writer.write(batch);
      onProgress?.(writer.rows, count);
    }
    await writer.close();
    return writer.rows;
  }

  /**
   * Simulate `records` records and return them as the bytes of a file in the given format.
   * Everything is held in memory: meant for small tables (the browser). For large ones use
   * {@link write} with a sink that goes to disk.
   */
  async encode(
    format: Format,
    options: BatchOptions & WriterOptions & { records?: number; onProgress?: (written: number, total: number) => void } = {},
  ): Promise<Uint8Array> {
    const sink = new MemorySink();
    await this.write(format, sink, options);
    return sink.bytes();
  }

  /** Why a record is not valid against the schema: an empty list when it is valid. */
  explain(record: Json, limit = 20): ValidationIssue[] {
    return this.model.explainRecord(record, limit);
  }

  /** Is this record valid against the schema? Works for any record, not only simulated ones. */
  isValid(record: Json): boolean {
    return this.model.validateRecord(record);
  }
}

/** The format to prefer for a table of this many records: Parquet once it is large. */
export function preferredFormat(records: number): Format {
  return records > LARGE_TABLE ? 'parquet' : 'json';
}

/** From this many records on, a table counts as large: Parquet is preferred and JSON is discouraged. */
export const LARGE_TABLE = 100_000;

/** Prepare a simulation. Throws a `SchemaSimError` when the schema or the specification is unusable. */
export function createSimulator(options: SimulatorOptions): Simulator {
  return new Simulator(options);
}

/** Simulate records in one call. */
export function simulate(options: SimulatorOptions & { records?: number }): JsonObject[] {
  const { records, ...rest } = options;
  const simulator = new Simulator(rest);
  return simulator.records(records ?? simulator.defaultRecords);
}
