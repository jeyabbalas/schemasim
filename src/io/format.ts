/** Names, file extensions and media types of the output formats. */

import type { Format } from './types.js';

/** Every supported format, in the order they are documented. */
export const FORMATS: readonly Format[] = ['json', 'ndjson', 'csv', 'tsv', 'xlsx', 'parquet'];

const BY_EXTENSION: Readonly<Record<string, Format>> = {
  json: 'json',
  ndjson: 'ndjson',
  jsonl: 'ndjson',
  csv: 'csv',
  tsv: 'tsv',
  tab: 'tsv',
  xlsx: 'xlsx',
  parquet: 'parquet',
  pq: 'parquet',
};

const EXTENSION: Readonly<Record<Format, string>> = {
  json: '.json',
  ndjson: '.ndjson',
  csv: '.csv',
  tsv: '.tsv',
  xlsx: '.xlsx',
  parquet: '.parquet',
};

const MIME: Readonly<Record<Format, string>> = {
  json: 'application/json',
  ndjson: 'application/x-ndjson',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  parquet: 'application/vnd.apache.parquet',
};

/** Whether a string names a supported format. */
export function isFormat(value: string): value is Format {
  return (FORMATS as readonly string[]).includes(value);
}

/**
 * The format a file name or path implies by its extension (case-insensitive), or
 * `undefined` when the extension is missing or not one we write.
 */
export function formatFromPath(path: string): Format | undefined {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  if (dot < 0) return undefined;
  const extension = name.slice(dot + 1).toLowerCase();
  return Object.prototype.hasOwnProperty.call(BY_EXTENSION, extension) ? BY_EXTENSION[extension] : undefined;
}

/** The media type to serve or download a file of this format with. */
export function mimeType(format: Format): string {
  return MIME[format];
}

/** The conventional file extension of a format, with its leading dot (`.parquet`). */
export function fileExtension(format: Format): string {
  return EXTENSION[format];
}
