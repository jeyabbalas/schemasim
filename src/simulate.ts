/**
 * The simulator: schemas (and optionally a specification) in, valid records out.
 */
import { columnsOf } from './columns.js';
import { Engine, type RecordOptions } from './engine/engine.js';
import { Diagnostics } from './engine/types.js';
import { SchemaSimError, asSchemaSimError, type ErrorCode } from './errors.js';
import { MemorySink, createTableWriter } from './io/index.js';
import type { Column, Format, Sink, WriterOptions } from './io/types.js';
import { valueKey, type Json, type JsonObject } from './json.js';
import { hashString32 } from './rng.js';
import { compileModel, type RecordModel, type TableModel, type ValueModel } from './schema/model.js';
import { SchemaSet, type SchemaDocument } from './schema/resolve.js';
import type { TableTally } from './schema/table.js';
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
  /** Which table to simulate when the schemas describe several: the file name of its index schema, the end of its path, its `$id` or its title. */
  root?: string;
  /** Seed of the random numbers (overrides the specification's). The same seed gives the same data. */
  seed?: number | string;
  /**
   * Prove every record valid against the schema before it is returned, and a whole table
   * against what the schema requires of the table as a whole. Default true.
   */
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
  /**
   * The size of the whole dataset when these records are one part of it (see `simulateToParts`):
   * the schema's limits on the number of rows then apply to the whole, not to the part.
   * Default: `start` plus the number of records.
   */
  total?: number;
  /**
   * Receives the tally of the table check when these records are one part of the table rather
   * than all of it (see `total`, `start`): whoever makes the other parts adds the tallies up and
   * settles them with `Simulator.settleTable`.
   * @internal
   */
  onTally?: (tally: TableTally) => void;
}

/** Run one step of preparing a simulator: whatever it throws comes out as a `SchemaSimError`. */
function guarded<T>(code: ErrorCode, doing: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw asSchemaSimError(error, code, doing);
  }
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
    if (table === null || typeof table !== 'object' || Array.isArray(table)) {
      // Not read as if it were a table: a list would have its positions taken for codes.
      issues.error(`kinds.${path}`, 'bad-kinds', `The kinds of a variable map its codes to "value", "structural" or "missing": { "9": "missing" }.`);
      continue;
    }
    for (const [code, kind] of Object.entries(table)) {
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
  /** Rows must differ (`uniqueItems`) and no identifier guarantees it: repeats have to be replaced. */
  private readonly dedupe: boolean;
  /** The rows of records 0 to `cursor - 1`, for telling a repeat; filled only when `dedupe`. */
  private readonly seen = new Set<string>();
  private cursor = 0;
  /** Counters for records that are drawn again only to know the rows before a later one. */
  private replayed: Diagnostics | undefined;
  private rowBits: number | undefined;
  /** The most records the table can have: its `maxItems`, and the values its identifiers can take. */
  private readonly most: number;

  constructor(options: SimulatorOptions) {
    const spec = options.spec ?? {};
    if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
      // Listed like every other problem of a specification, although nothing more can be said about this one.
      const message = 'The specification must be a JSON object.';
      throw new SchemaSimError('spec', message, { issues: [{ severity: 'error', code: 'bad-spec', path: '', message }] satisfies Issue[] });
    }
    this.spec = spec;
    const issues = new Issues();
    const schemas = options.schemas;
    const set = schemas instanceof SchemaSet ? schemas : guarded('schema', 'The schema documents could not be read', () => new SchemaSet(schemas));
    const compileOptions: { root?: string; assertFormats?: boolean } = {};
    const root: unknown = options.root ?? spec.root;
    if (typeof root === 'string') compileOptions.root = root;
    // The specification's own "root" is held to this too when the option decides: it is written down wrongly all the same.
    if ((root !== undefined && typeof root !== 'string') || (spec.root !== undefined && typeof spec.root !== 'string')) {
      issues.error('root', 'bad-root', 'root is text: the file name, the end of the path, the $id or the title of the index schema of the table to simulate.');
    }
    if (options.assertFormats) compileOptions.assertFormats = true;
    // A fresh model per simulator: the specification may reclassify its codes.
    this.model = guarded('schema', 'The schema could not be read', () => compileModel(set, compileOptions));
    guarded('spec', 'The "kinds" of the specification could not be applied', () => applyKinds(this.model, spec.kinds, issues));

    const seed: unknown = options.seed ?? spec.seed ?? 1;
    if (typeof seed === 'number' || typeof seed === 'string') this.seed = seed;
    else {
      issues.error('seed', 'bad-seed', 'seed must be a number or a string.');
      this.seed = 1;
    }
    const engineOptions: { seed: number | string; decimals?: number } = { seed: this.seed };
    if (spec.decimals !== undefined) {
      if (Number.isInteger(spec.decimals) && spec.decimals >= 0 && spec.decimals <= 12) engineOptions.decimals = spec.decimals;
      else issues.error('decimals', 'bad-decimals', 'decimals is a whole number from 0 to 12.');
    }
    if (spec.records !== undefined && (!Number.isInteger(spec.records) || spec.records < 0)) {
      issues.error('records', 'bad-records', 'records is a whole number, zero or more.');
    }
    this.engine = guarded('schema', 'The schema could not be prepared for simulation', () => new Engine(this.model, engineOptions));
    this.applied = guarded('spec', 'The specification could not be applied', () => applySpec(this.engine, spec, issues));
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
      if (!(error instanceof SchemaSimError) || !options.lenient) throw asSchemaSimError(error, 'spec', 'The specification could not be applied');
      issues.error('', 'circular-dependency', error.message);
    }
    this.recordOptions = {};
    if (options.validate === false) this.recordOptions.validate = false;
    if (options.maxAttempts !== undefined) this.recordOptions.maxAttempts = options.maxAttempts;
    this.dedupe = this.model.uniqueItems && this.engine.capacity === Infinity;
    this.most = Math.min(this.model.maxItems, this.engine.capacity);
    guarded('spec', 'The models of the specification could not be fitted', () => this.calibrate(options.calibrationRecords ?? 4000, issues));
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
      const intercept = calibration.solve(samples);
      if (!Number.isFinite(intercept)) {
        // Terms so extreme that no intercept can balance them: keep the starting value rather than hand the model a non-number.
        issues.warning(
          `variables.${calibration.path}.model`,
          'calibration-skipped',
          `The model of ${calibration.path} cannot be fitted to ${calibration.describe}: with these terms no intercept gives that figure. The figure is used as the reference-group value instead.`,
        );
        continue;
      }
      calibration.intercept = intercept;
    }
  }

  /** The columns of the table, typed for the output writers. */
  columns(): Column[] {
    return columnsOf(this.model);
  }

  /**
   * The number of records to simulate when none is given: the specification's, else 100, or
   * as close to 100 as the table can be (its `minItems` and `maxItems`, and the number of
   * different values its identifier can take).
   */
  get defaultRecords(): number {
    return this.spec.records ?? Math.min(Math.max(100, this.model.minItems), this.model.maxItems, this.engine.capacity);
  }

  /**
   * Throws when the table cannot have `count` records. With `start`, the records are the next
   * ones of a dataset that already has `start`; with `total`, they are one part of a dataset of
   * that size, and the schema's limits on the number of rows are judged on the whole.
   */
  checkCount(count: number, start = 0, total = start + count): void {
    if (!Number.isInteger(count) || count < 0 || !Number.isInteger(start) || start < 0 || !Number.isInteger(total) || total < start + count) {
      throw new SchemaSimError('usage', 'The number of records must be a whole number, zero or more.');
    }
    if (total < this.model.minItems || total > this.model.maxItems) {
      throw new SchemaSimError(
        'usage',
        `The schema requires ${this.model.maxItems === Infinity ? `at least ${this.model.minItems}` : `between ${this.model.minItems} and ${this.model.maxItems}`} records; ${total} were requested.`,
      );
    }
    if (total > this.engine.capacity) {
      const limits = this.engine.capacityLimits().sort((a, b) => a.capacity - b.capacity);
      const tightest = limits[0]!;
      throw new SchemaSimError(
        'usage',
        `${total} distinct records were requested, but ${tightest.path} can only take ${tightest.capacity.toLocaleString('en-US')} different values (it must be different in every record).`,
      );
    }
  }

  /**
   * Record number `index` (0-based). The same simulator settings always give the same record,
   * and it is the record that {@link records} and {@link batches} give under that number.
   */
  record(index: number): JsonObject {
    if (!(index >= 0 && index < this.most) || !Number.isInteger(index)) throw this.noSuchRecord(index);
    try {
      if (this.dedupe && !this.rowsAreDistinctByChance(index + 1)) return this.distinctRecord(index, this.diagnostics);
      return this.engine.record(index, this.diagnostics, this.recordOptions);
    } catch (error) {
      throw asSchemaSimError(error, 'generation', `Record ${index} could not be simulated`);
    }
  }

  /** Why the table has no record number `index`: the error {@link record} throws for it. */
  private noSuchRecord(index: number): SchemaSimError {
    if (!Number.isInteger(index) || index < 0) return new SchemaSimError('usage', 'The number of a record must be a whole number, zero or more.');
    if (index >= this.engine.capacity) {
      const tightest = this.engine.capacityLimits().sort((a, b) => a.capacity - b.capacity)[0]!;
      return new SchemaSimError(
        'usage',
        `There is no record ${index}: ${tightest.path} can only take ${tightest.capacity.toLocaleString('en-US')} different values (it must be different in every record).`,
      );
    }
    return new SchemaSimError('usage', `There is no record ${index}: the schema allows at most ${this.model.maxItems} records.`);
  }

  /** Is the space of possible rows so large that two equal rows will not occur by chance? */
  private rowsAreDistinctByChance(count: number): boolean {
    let bits = this.rowBits;
    if (bits === undefined) {
      bits = 0;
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
      this.rowBits = bits;
    }
    return bits > 2 * Math.log2(Math.max(count, 2)) + 40;
  }

  private distinct(record: JsonObject, index: number, diagnostics: Diagnostics): JsonObject {
    // Rows must differ (uniqueItems) and no identifier guarantees it: replace repeats.
    for (let shift = 1; ; shift++) {
      const text = JSON.stringify(record);
      const key = `${hashString32(text)}:${hashString32(text, 0x9e3779b9)}:${text.length}`;
      if (!this.seen.has(key)) {
        this.seen.add(key);
        return record;
      }
      diagnostics.duplicateRows++;
      if (shift > 60) {
        throw new SchemaSimError(
          'generation',
          `The schema requires every record to be different, but no more than ${this.seen.size} distinct records could be produced.`,
          { distinctRecords: this.seen.size },
        );
      }
      record = this.engine.record(index, diagnostics, this.recordOptions, shift);
    }
  }

  /**
   * Record `index` of a table whose rows must all differ. Whether a row is a repeat depends on
   * the rows before it, so those are known first: records that were not asked for are drawn
   * (once, in order) only to register their rows. Record k is then the same record whether it
   * is asked for alone, from a later start, or in another part of a split run.
   */
  private distinctRecord(index: number, diagnostics: Diagnostics): JsonObject {
    if (index < this.cursor) {
      this.seen.clear();
      this.cursor = 0;
    }
    if (this.cursor < index) {
      const replayed = (this.replayed ??= new Diagnostics());
      for (; this.cursor < index; this.cursor++) this.distinct(this.engine.record(this.cursor, replayed, this.recordOptions), this.cursor, replayed);
    }
    const record = this.distinct(this.engine.record(index, diagnostics, this.recordOptions), index, diagnostics);
    this.cursor = index + 1;
    return record;
  }

  /**
   * Record number `index` of a dataset of `total` records, as {@link batches} gives it, with
   * the counters going to `diagnostics` instead of the simulator's own. For the pilot of a
   * check, which is not held to the table's limits on the number of rows.
   * @internal
   */
  pilotRecord(index: number, total: number, diagnostics: Diagnostics): JsonObject {
    if (this.comparesRows(total)) return this.distinctRecord(index, diagnostics);
    return this.engine.record(index, diagnostics);
  }

  /**
   * Whether the rows of a dataset of `total` records are compared with one another to keep
   * them different: then, and only then, a table can run out of rows while it is simulated.
   * @internal
   */
  comparesRows(total: number): boolean {
    return this.dedupe && !this.rowsAreDistinctByChance(total);
  }

  /** Simulate `count` records (default: the specification's `records`, else 100), starting at record `start`. */
  records(count = this.defaultRecords, start = 0): JsonObject[] {
    const out: JsonObject[] = [];
    for (const batch of this.batches(count, { batchSize: Math.max(count, 1), start })) for (const record of batch) out.push(record);
    return out;
  }

  /**
   * Simulate `count` records in batches, for output that is written as it is produced. When the
   * batches make up the whole table (from record 0, and no larger `total`), the table is checked
   * against what the schema requires of the table as a whole once the last batch has been taken:
   * the generator throws then if the table fails.
   */
  *batches(count = this.defaultRecords, options: BatchOptions = {}): Generator<JsonObject[]> {
    const start = options.start ?? 0;
    const batchSize = Math.max(1, Math.floor(options.batchSize ?? 1000));
    this.checkCount(count, start, options.total);
    const dedupe = this.dedupe && !this.rowsAreDistinctByChance(options.total ?? start + count);
    const table = this.recordOptions.validate === false ? undefined : this.model.tableCheck?.start(start);
    for (let done = 0; done < count; ) {
      const size = Math.min(batchSize, count - done);
      const batch = new Array<JsonObject>(size);
      let index = start + done;
      try {
        for (let i = 0; i < size; i++, index++) {
          const record = dedupe ? this.distinctRecord(index, this.diagnostics) : this.engine.record(index, this.diagnostics, this.recordOptions);
          table?.add(record);
          batch[i] = record;
        }
      } catch (error) {
        // The last resort: something no check foresaw (a number no distribution can take, say).
        throw asSchemaSimError(error, 'generation', `Record ${index} could not be simulated`);
      }
      done += size;
      yield batch;
    }
    if (table !== undefined) {
      if (start === 0 && (options.total ?? count) === count) this.settleTable([table.tally()]);
      else options.onTally?.(table.tally());
    }
  }

  /**
   * Check a whole table against what the schema requires of the table as a whole, from the
   * tallies of its parts (see `BatchOptions.onTally`). Throws a `SchemaSimError` when it fails.
   * @internal
   */
  settleTable(tallies: readonly TableTally[]): void {
    const check = this.model.tableCheck;
    if (check === undefined || tallies.length === 0) return;
    const tally = check.merge(tallies);
    const issues = check.settle(tally);
    if (issues.length === 0) return;
    const root = this.model.root;
    const schema = root.title === undefined ? root.name : `${root.name}, "${root.title}"`;
    throw new SchemaSimError(
      'generation',
      [
        `The simulated table of ${tally.to} record${tally.to === 1 ? '' : 's'} is not valid against the table schema (${schema}):`,
        ...issues.slice(0, 8).map((issue) => `  ${issue.instancePath === '' ? '(table)' : issue.instancePath}: ${issue.message}`),
        `Records are made one at a time, and what the schema requires of the table as a whole (${check.keywords.join(', ')}) is checked once the table is complete. Change the specification, or the number of records, so that the table meets it.`,
      ].join('\n'),
      { issues },
    );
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
    this.checkCount(count, options.start ?? 0, options.total);
    const { records: _records, onProgress, batchSize, start, total, onTally, ...writerOptions } = options;
    void _records;
    if (format === 'parquet') {
      // Formats that can carry a note say what the file is: nobody should mistake it for real data.
      const provenance = { simulated: true, generator: `schemasim ${version}`, seed: this.seed, firstRecord: start ?? 0, records: count, schema: this.model.title ?? this.model.root.uri };
      writerOptions.metadata = { schemasim: JSON.stringify(provenance), ...writerOptions.metadata };
    }
    let finished = false;
    try {
      const writer = createTableWriter(format, sink, this.columns(), writerOptions);
      const batchOptions: BatchOptions = { batchSize: batchSize ?? 2000 };
      if (start !== undefined) batchOptions.start = start;
      if (total !== undefined) batchOptions.total = total;
      if (onTally !== undefined) batchOptions.onTally = onTally;
      for (const batch of this.batches(count, batchOptions)) {
        await writer.write(batch);
        onProgress?.(writer.rows, count);
      }
      await writer.close();
      finished = true;
      return writer.rows;
    } finally {
      // A table that could not be finished must not keep its sink (a file handle) open.
      if (!finished) {
        try {
          await sink.close?.();
        } catch {
          /* the failure that brought us here is the one to report */
        }
      }
    }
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
  return records >= LARGE_TABLE ? 'parquet' : 'json';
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
