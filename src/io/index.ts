/**
 * Output writers: simulated records to JSON, NDJSON, CSV, TSV, Excel and Parquet.
 *
 * Everything exported here is browser-safe. Writers stream: records go in through
 * {@link TableWriter.write} in batches of any size, bytes come out through a {@link Sink},
 * and memory stays bounded. Node-only helpers (a file sink) live in `./node.js`.
 */

import type { JsonObject } from '../json.js';
import { createCsvWriter, createTsvWriter } from './delimited.js';
import { FORMATS } from './format.js';
import { createJsonWriter, createNdjsonWriter } from './json.js';
import { createParquetWriter } from './parquet.js';
import { MemorySink } from './shared.js';
import type { Column, Format, Sink, TableWriter, WriterOptions } from './types.js';
import { createXlsxWriter } from './xlsx.js';

export { inferColumns } from './columns.js';
export { FORMATS, fileExtension, formatFromPath, isFormat, mimeType } from './format.js';
export { MemorySink } from './shared.js';
export type { Column, ColumnType, Format, Sink, TableWriter, WriterOptions } from './types.js';

/**
 * Open a writer for one table in the given format.
 *
 * `columns` fixes the column order (and, for Parquet, the storage types). JSON and NDJSON
 * also write properties that are not listed, after the listed ones; the tabular formats
 * reject them, because they have nowhere to put them.
 */
export function createTableWriter(
  format: Format,
  sink: Sink,
  columns: readonly Column[],
  options: WriterOptions = {},
): TableWriter {
  switch (format) {
    case 'json':
      return createJsonWriter(sink, columns, options);
    case 'ndjson':
      return createNdjsonWriter(sink, columns, options);
    case 'csv':
      return createCsvWriter(sink, columns);
    case 'tsv':
      return createTsvWriter(sink, columns);
    case 'xlsx':
      return createXlsxWriter(sink, columns, options);
    case 'parquet':
      return createParquetWriter(sink, columns, options);
    default:
      throw new RangeError(`Unknown format ${JSON.stringify(format)}; expected one of ${FORMATS.join(', ')}.`);
  }
}

/** Encode a whole table in memory and return the file's bytes. Meant for small tables (the browser). */
export async function encodeTable(
  format: Format,
  rows: readonly JsonObject[],
  columns: readonly Column[],
  options: WriterOptions = {},
): Promise<Uint8Array> {
  const sink = new MemorySink();
  const writer = createTableWriter(format, sink, columns, options);
  await writer.write(rows);
  await writer.close();
  return sink.bytes();
}
