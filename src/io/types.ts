/**
 * Shared types of the output writers.
 *
 * A table is a sequence of records (plain JSON objects). A missing key means "property
 * absent"; `null` is the JSON null. Text formats keep that distinction where they can
 * (JSON, NDJSON); columnar and cell-based formats (Parquet, CSV, TSV, Excel) have a single
 * empty state, so absent and null are both written as an empty cell / NULL.
 */

import type { JsonObject } from '../json.js';

/**
 * How a column is stored in formats that need a declared type (Parquet). Text formats
 * ignore it and write each value as the JSON value it is.
 */
export type ColumnType =
  | { type: 'boolean' | 'int32' | 'int64' | 'double' | 'string' }
  /** Mixed or irregular values (a code that is sometimes a number and sometimes text, a lookup object): stored as JSON text. */
  | { type: 'json' }
  | { type: 'list'; items: ColumnType }
  | { type: 'struct'; fields: ReadonlyArray<{ name: string; type: ColumnType }> };

/** One column of the table. Every column is nullable. */
export interface Column {
  name: string;
  type: ColumnType;
}

/** The output formats. */
export type Format = 'json' | 'ndjson' | 'csv' | 'tsv' | 'xlsx' | 'parquet';

/**
 * Where bytes go. A writer hands each chunk over exactly once and never touches it again,
 * so a sink may keep the array without copying. Returning a promise from `write` applies
 * back-pressure: the writer waits for it before producing more.
 */
export interface Sink {
  write(chunk: Uint8Array): void | Promise<void>;
  close?(): void | Promise<void>;
}

/** Options shared by all formats; each format reads the ones that apply to it. */
export interface WriterOptions {
  /** Parquet: rows per row group (default: chosen from the column count, between 1 000 and 100 000). */
  rowGroupSize?: number;
  /** Parquet compression. Default 'snappy'. */
  compression?: 'snappy' | 'none';
  /** Excel sheet name. Default 'data'. */
  sheetName?: string;
  /** JSON: pretty-print with this indent (default: one compact record per line). */
  indent?: number;
  /** Key-value metadata to embed where the format allows it (Parquet key-value metadata). */
  metadata?: Record<string, string>;
}

/** An open output file that records are appended to. */
export interface TableWriter {
  /**
   * Append records. Output is buffered and handed to the sink in chunks; the promise
   * resolves once the sink has accepted every chunk that became full, so awaiting each
   * call keeps memory bounded however many rows are written in total.
   */
  write(rows: readonly JsonObject[]): Promise<void>;
  /** Finish the file (footer, closing bracket, zip directory), flush, and close the sink. */
  close(): Promise<void>;
  /** Rows written so far. */
  readonly rows: number;
}
