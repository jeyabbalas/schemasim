/**
 * Parquet writer, built on hyparquet-writer.
 *
 * Records are buffered into column arrays and written one row group at a time; each
 * finished row group is handed to the sink before the next is started, so memory is
 * bounded by the row-group size however long the table is.
 *
 * Every column is OPTIONAL: `null` and an absent property are both stored as NULL.
 * Lists use the standard three-level LIST layout and structs are plain groups, so
 * DuckDB, Arrow, Spark and friends read them as native nested types. A `json` column is a
 * BYTE_ARRAY annotated as JSON, holding each value's JSON text — the representation for
 * values whose type varies from row to row.
 */

import { ByteWriter } from 'hyparquet-writer/src/bytewriter.js';
import { ParquetWriter } from 'hyparquet-writer/src/parquet-writer.js';
import type { Json, JsonObject } from '../json.js';
import { BaseWriter, ColumnNames, isInheritedName, isRecord, ownValue, preview, typeName } from './shared.js';
import type { Column, ColumnType, Sink, TableWriter, WriterOptions } from './types.js';

type SchemaElement = ConstructorParameters<typeof ParquetWriter>[0]['schema'][number];

/** Cells a row group aims for when no size is given; keeps wide tables from buffering too much. */
const TARGET_CELLS_PER_GROUP = 2_000_000;
const MIN_GROUP_ROWS = 1_000;
const MAX_GROUP_ROWS = 100_000;

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
/** 2^63: int64 holds integers from −2^63 up to, but not including, this. */
const INT64_LIMIT = 9_223_372_036_854_775_808;

/**
 * hyparquet-writer's byte buffer, drained into a {@link Sink}. ParquetWriter calls
 * `flush()` after every row group and waits for the promise it returns, which is what
 * carries the sink's back-pressure into the encoder.
 */
class SinkByteWriter extends ByteWriter {
  constructor(private readonly sink: Sink) {
    super(1 << 16);
  }

  flush(): void | Promise<void> {
    if (this.index === 0) return;
    const chunk = new Uint8Array(this.buffer.slice(0, this.index));
    // `offset` (the position in the file) keeps counting; only the buffer starts over.
    this.index = 0;
    return this.sink.write(chunk);
  }

  override finish(): void | Promise<void> {
    return this.flush();
  }
}

/** A struct without fields cannot be a Parquet group; such values are stored as JSON. */
function storable(type: ColumnType): ColumnType {
  if (type.type === 'list') return { type: 'list', items: storable(type.items) };
  if (type.type === 'struct') {
    if (type.fields.length === 0) return { type: 'json' };
    return { type: 'struct', fields: type.fields.map((field) => ({ name: field.name, type: storable(field.type) })) };
  }
  return type;
}

/** The schema elements of one column, in the flat pre-order Parquet uses. */
function schemaElements(name: string, type: ColumnType): SchemaElement[] {
  const repetition_type = 'OPTIONAL';
  switch (type.type) {
    case 'boolean':
      return [{ name, type: 'BOOLEAN', repetition_type }];
    case 'int32':
      return [{ name, type: 'INT32', repetition_type }];
    case 'int64':
      return [{ name, type: 'INT64', repetition_type }];
    case 'double':
      return [{ name, type: 'DOUBLE', repetition_type }];
    case 'string':
      return [{ name, type: 'BYTE_ARRAY', converted_type: 'UTF8', logical_type: { type: 'STRING' }, repetition_type }];
    case 'json':
      return [{ name, type: 'BYTE_ARRAY', converted_type: 'JSON', logical_type: { type: 'JSON' }, repetition_type }];
    case 'list':
      return [
        { name, converted_type: 'LIST', logical_type: { type: 'LIST' }, repetition_type, num_children: 1 },
        { name: 'list', repetition_type: 'REPEATED', num_children: 1 },
        ...schemaElements('element', type.items),
      ];
    case 'struct':
      return [
        { name, repetition_type, num_children: type.fields.length },
        ...type.fields.flatMap((field) => schemaElements(field.name, field.type)),
      ];
  }
}

/** Number of primitive (leaf) columns a type expands to. */
function leafCount(type: ColumnType): number {
  if (type.type === 'list') return leafCount(type.items);
  if (type.type === 'struct') return type.fields.reduce((sum, field) => sum + leafCount(field.type), 0);
  return 1;
}

/** Raised by a converter; the writer adds the record and column to the message. */
class Mismatch {
  /** Where inside the column's value the problem is, innermost last (`[3]`, `.date`). */
  readonly path: string[] = [];

  constructor(
    readonly problem: string,
    readonly value: unknown,
  ) {}
}

/** Checks a value against its column type and returns what hyparquet-writer should store. */
type Convert = (value: Json | undefined) => unknown;

function mismatch(expected: string, value: unknown): Mismatch {
  return new Mismatch(`expected ${expected}, got ${typeName(value)} ${preview(value)}`, value);
}

function converter(type: ColumnType): Convert {
  switch (type.type) {
    case 'boolean':
      return (value) => {
        if (value === null || value === undefined) return null;
        if (typeof value === 'boolean') return value;
        throw mismatch('true or false (boolean column)', value);
      };
    case 'int32':
      return (value) => {
        if (value === null || value === undefined) return null;
        if (typeof value === 'number' && Number.isInteger(value) && value >= INT32_MIN && value <= INT32_MAX) return value;
        throw mismatch('an integer within ±2,147,483,647 (int32 column)', value);
      };
    case 'int64':
      return (value) => {
        if (value === null || value === undefined) return null;
        if (typeof value === 'number' && Number.isInteger(value) && value >= -INT64_LIMIT && value < INT64_LIMIT) {
          return BigInt(value);
        }
        throw mismatch('an integer (int64 column)', value);
      };
    case 'double':
      return (value) => {
        if (value === null || value === undefined) return null;
        if (typeof value === 'number' && Number.isFinite(value)) return value;
        throw mismatch('a number (double column)', value);
      };
    case 'string':
      return (value) => {
        if (value === null || value === undefined) return null;
        if (typeof value === 'string') return value;
        throw mismatch('a string (string column)', value);
      };
    case 'json':
      return (value) => {
        if (value === null || value === undefined) return null;
        const kind = typeof value;
        if (kind === 'string' || kind === 'boolean' || kind === 'object') return value;
        if (kind === 'number' && Number.isFinite(value)) return value;
        throw mismatch('a JSON value (json column)', value);
      };
    case 'list': {
      const item = converter(type.items);
      return (value) => {
        if (value === null || value === undefined) return null;
        if (!Array.isArray(value)) throw mismatch('an array (list column)', value);
        const out = new Array<unknown>(value.length);
        for (let i = 0; i < value.length; i++) {
          try {
            out[i] = item(value[i]);
          } catch (error) {
            if (error instanceof Mismatch) error.path.unshift(`[${i + 1}]`);
            throw error;
          }
        }
        return out;
      };
    }
    case 'struct': {
      const names = type.fields.map((field) => field.name);
      const known = new Set(names);
      if (known.size !== names.length) {
        throw new Error(`A struct column declares the same field twice: ${names.map((n) => JSON.stringify(n)).join(', ')}.`);
      }
      const fields = type.fields.map((field) => converter(field.type));
      const inherited = names.map(isInheritedName);
      // A plain object would treat a field called "__proto__" as its prototype.
      const bare = known.has('__proto__');
      return (value) => {
        if (value === null || value === undefined) return null;
        if (!isRecord(value)) throw mismatch('an object (struct column)', value);
        const out: Record<string, unknown> = bare ? Object.create(null) : {};
        let present = 0;
        for (let f = 0; f < names.length; f++) {
          const name = names[f]!;
          const fieldValue = inherited[f] ? ownValue(value, name) : value[name];
          if (fieldValue !== undefined) present++;
          try {
            out[name] = fields[f]!(fieldValue);
          } catch (error) {
            if (error instanceof Mismatch) error.path.unshift(`.${name}`);
            throw error;
          }
        }
        if (present !== Object.keys(value).length) {
          for (const key of Object.keys(value)) {
            if (!known.has(key) && value[key] !== undefined) {
              throw new Mismatch(`the property ${JSON.stringify(key)} is not a declared field of this struct column`, value);
            }
          }
        }
        return out;
      };
    }
  }
}

class ParquetTableWriter extends BaseWriter {
  private readonly columns: ColumnNames;
  private readonly convert: readonly Convert[];
  private readonly parquet: ParquetWriter;
  private readonly groupSize: number;
  /** One array per column for the row group being filled. */
  private data: unknown[][];
  /** Rows in the row group being filled. */
  private filled = 0;

  constructor(sink: Sink, columns: readonly Column[], options: WriterOptions) {
    super(sink);
    this.columns = new ColumnNames(columns);
    if (columns.length === 0) throw new Error('A Parquet file needs at least one column.');
    const types = columns.map((column) => storable(column.type));
    this.convert = types.map(converter);

    const compression = options.compression ?? 'snappy';
    if (compression !== 'snappy' && compression !== 'none') {
      throw new RangeError(`Unknown Parquet compression ${JSON.stringify(compression)}; use 'snappy' or 'none'.`);
    }
    const leaves = types.reduce((sum, type) => sum + leafCount(type), 0);
    const groupSize =
      options.rowGroupSize ??
      Math.min(MAX_GROUP_ROWS, Math.max(MIN_GROUP_ROWS, Math.floor(TARGET_CELLS_PER_GROUP / leaves)));
    if (!Number.isInteger(groupSize) || groupSize < 1) {
      throw new RangeError(`rowGroupSize must be a positive integer, got ${groupSize}.`);
    }
    this.groupSize = groupSize;
    this.data = columns.map(() => []);

    const metadata = Object.entries(options.metadata ?? {}).map(([key, value]) => ({ key, value }));
    this.parquet = new ParquetWriter({
      writer: new SinkByteWriter(sink),
      schema: [
        { name: 'root', num_children: columns.length },
        ...columns.flatMap((column, c) => schemaElements(column.name, types[c]!)),
      ],
      codec: compression === 'snappy' ? 'SNAPPY' : 'UNCOMPRESSED',
      kvMetadata: metadata.length > 0 ? metadata : undefined,
      createdBy: 'schemasim',
    });
  }

  protected async append(rows: readonly JsonObject[]): Promise<void> {
    const { names, inherited } = this.columns;
    const { convert } = this;
    const width = names.length;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const at = this.filled;
      let present = 0;
      let c = 0;
      try {
        for (; c < width; c++) {
          const value = inherited[c] ? ownValue(row, names[c]!) : row[names[c]!];
          if (value !== undefined) present++;
          this.data[c]![at] = convert[c]!(value);
        }
      } catch (error) {
        if (!(error instanceof Mismatch)) throw error;
        const name = names[c]!;
        const inside = error.path.length > 0 ? ` (at ${name}${error.path.join('')})` : '';
        throw new TypeError(`Record ${this.rows + 1}, column ${JSON.stringify(name)}${inside}: ${error.problem}.`);
      }
      if (present !== Object.keys(row).length) this.columns.rejectExtraKeys(row, this.rows + 1);
      this.filled++;
      this.rows++;
      if (this.filled === this.groupSize) await this.writeGroup();
    }
  }

  protected async finish(): Promise<void> {
    if (this.filled > 0) await this.writeGroup();
    const done = this.parquet.finish();
    if (done !== undefined) await done;
  }

  /** Encode the buffered rows as one row group and pass it to the sink. */
  private async writeGroup(): Promise<void> {
    const rows = this.filled;
    const columnData = this.columns.names.map((name, c) => ({ name, data: this.data[c]! }));
    this.data = columnData.map(() => []);
    this.filled = 0;
    const written = this.parquet.write({ columnData, rowGroupSize: rows });
    if (written !== undefined) await written;
  }
}

/** A writer for an Apache Parquet file. */
export function createParquetWriter(sink: Sink, columns: readonly Column[], options: WriterOptions = {}): TableWriter {
  return new ParquetTableWriter(sink, columns, options);
}
