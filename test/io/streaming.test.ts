/**
 * Streaming: a table much larger than any buffer is written to disk through
 * `createFileSink` while the writer holds on to a bounded amount of memory — a chunk of
 * text for the text formats, one row group for Parquet — however many rows go through.
 */

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import { unzipSync } from 'fflate';
import { parquetMetadata, parquetReadObjects } from 'hyparquet';
import { describe, expect, it } from 'vitest';
import { createTableWriter, encodeTable, fileExtension, type Column, type Format, type Sink } from '../../src/io/index.js';
import { createFileSink } from '../../src/io/node.js';
import type { JsonObject } from '../../src/json.js';
import { decode, temporaryDirectory, toArrayBuffer } from './helpers.js';

const TOTAL = 300_000;
const BATCH = 2_000;
const MB = 1 << 20;

/** Twelve columns of the kinds a cohort table has, three of them nested. */
const columns: Column[] = [
  { name: 'participant_id', type: { type: 'string' } },
  { name: 'site_code', type: { type: 'string' } },
  { name: 'enrolled', type: { type: 'boolean' } },
  { name: 'age', type: { type: 'int32' } },
  { name: 'bmi', type: { type: 'double' } },
  { name: 'smoking_status', type: { type: 'int32' } },
  { name: 'record_number', type: { type: 'int64' } },
  { name: 'education', type: { type: 'json' } },
  { name: 'notes', type: { type: 'string' } },
  { name: 'visit_dates', type: { type: 'list', items: { type: 'string' } } },
  { name: 'conditions', type: { type: 'list', items: { type: 'int32' } } },
  {
    name: 'address',
    type: {
      type: 'struct',
      fields: [
        { name: 'city', type: { type: 'string' } },
        { name: 'postal_code', type: { type: 'string' } },
      ],
    },
  },
];

const SITES = ['001', '002', '007', '010', '011', '020', '021', '030'];
const CITIES = ['Port Ellery', 'São Lourenço', 'Kirkwall', 'Ålesund', 'Dunmore', 'Tres Ríos'];
const EDUCATION = [0, 1, '.', '.m'];
const NOTES = ['Arrived early.', 'Asked to reschedule, then "confirmed"', 'Proxy respondent; spouse answered', 'n/a'];

/** Row `i` of the table: the same every time, varied enough to exercise every column. */
function row(i: number): JsonObject {
  const h = Math.imul(i + 1, 2654435761) >>> 0;
  const record: JsonObject = {
    participant_id: `P${String(i).padStart(7, '0')}`,
    site_code: SITES[h % 8]!,
    enrolled: (h & 16) === 0,
    age: h % 50 === 0 ? -888 : 18 + (h % 80),
    bmi: 15 + (h % 30_000) / 1000,
    smoking_status: h % 23 === 0 ? -999 : h % 3,
    record_number: 8_589_934_592 + i,
    education: EDUCATION[(h >>> 8) % 4]!,
    visit_dates: Array.from({ length: (h >>> 4) % 4 }, (_, v) => `20${10 + ((h >>> 6) % 13)}-0${1 + v}-1${v}`),
    conditions: h % 5 === 0 ? [] : [1 + (h % 4)],
    address: { city: CITIES[(h >>> 12) % 6]!, postal_code: String(10_000 + (h % 89_999)) },
  };
  if (h % 4 === 0) record.notes = NOTES[(h >>> 3) % 4]!;
  return record;
}

/** V8's collector, so that heap readings count live objects only. */
function exposeGc(): () => void {
  v8.setFlagsFromString('--expose-gc');
  return vm.runInNewContext('gc') as () => void;
}

interface Run {
  path: string;
  /** Number of chunks the sink received, and the size of the largest. */
  chunks: number;
  largestChunk: number;
  /** Most the live heap grew over its size before the first row, in bytes. */
  heapGrowth: number;
  /** Writes started while an earlier one was still pending (must be none). */
  overlaps: number;
}

/** Write the whole table to a file, batch by batch, watching the sink and the heap. */
async function stream(format: Format, dir: string): Promise<Run> {
  const run: Run = { path: join(dir, `table${fileExtension(format)}`), chunks: 0, largestChunk: 0, heapGrowth: 0, overlaps: 0 };
  const file = createFileSink(run.path);
  let pending = 0;
  const sink: Sink = {
    async write(chunk) {
      if (pending > 0) run.overlaps++;
      run.chunks++;
      run.largestChunk = Math.max(run.largestChunk, chunk.byteLength);
      pending++;
      try {
        await file.write(chunk);
      } finally {
        pending--;
      }
    },
    close: () => file.close?.(),
  };
  const gc = exposeGc();
  gc();
  const before = process.memoryUsage().heapUsed;
  const writer = createTableWriter(format, sink, columns);
  for (let start = 0; start < TOTAL; start += BATCH) {
    const batch: JsonObject[] = [];
    for (let i = start; i < start + BATCH; i++) batch.push(row(i));
    await writer.write(batch);
    if ((start / BATCH) % 10 === 9) {
      gc();
      run.heapGrowth = Math.max(run.heapGrowth, process.memoryUsage().heapUsed - before);
    }
  }
  await writer.close();
  expect(writer.rows).toBe(TOTAL);
  return run;
}

/** The line a text format writes for one row (without the header). */
async function line(format: 'csv' | 'tsv' | 'ndjson', i: number): Promise<string> {
  const lines = decode(await encodeTable(format, [row(i)], columns)).split('\n');
  return lines[format === 'ndjson' ? 0 : 1]!;
}

function countLines(bytes: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10) count++;
  return count;
}

/** The text of the last `length` bytes (a character cut in two at the start decodes to U+FFFD). */
function tail(bytes: Uint8Array, length: number): string {
  return new TextDecoder().decode(bytes.subarray(bytes.length - length));
}

describe(`streaming ${TOTAL.toLocaleString('en-US')} rows × ${columns.length} columns to a file`, () => {
  const dir = temporaryDirectory();

  for (const format of ['csv', 'tsv', 'ndjson'] as const) {
    it(`${format}: flat memory, many small chunks, every row present`, async () => {
      const run = await stream(format, dir);
      expect(run.overlaps).toBe(0);
      expect(run.chunks).toBeGreaterThan(100);
      expect(run.largestChunk).toBeLessThan(MB);
      expect(run.heapGrowth).toBeLessThan(24 * MB);

      const bytes = readFileSync(run.path);
      const header = format === 'ndjson' ? 0 : 1;
      expect(countLines(bytes)).toBe(TOTAL + header);
      const first = decode(bytes.subarray(0, 4096)).split('\n');
      if (header === 1) expect(first[0]).toBe(columns.map((column) => column.name).join(format === 'csv' ? ',' : '\t'));
      expect(first[header]).toBe(await line(format, 0));
      expect(first[header + 1]).toBe(await line(format, 1));
      expect(tail(bytes, 1024).split('\n').slice(-2)).toEqual([await line(format, TOTAL - 1), '']);
    });
  }

  it('json: flat memory, many small chunks, one array of every row', async () => {
    const run = await stream('json', dir);
    expect(run.overlaps).toBe(0);
    expect(run.chunks).toBeGreaterThan(100);
    expect(run.largestChunk).toBeLessThan(MB);
    expect(run.heapGrowth).toBeLessThan(24 * MB);

    const bytes = readFileSync(run.path);
    expect(countLines(bytes)).toBe(TOTAL + 2); // "[", the rows, "]"
    expect(decode(bytes.subarray(0, 2))).toBe('[\n');
    const lastLines = tail(bytes, 1024).split('\n').slice(-4);
    expect(lastLines).toEqual([`${await line('ndjson', TOTAL - 2)},`, await line('ndjson', TOTAL - 1), ']', '']);
  });

  it('xlsx: flat memory, many small chunks, a complete archive', async () => {
    const run = await stream('xlsx', dir);
    expect(run.overlaps).toBe(0);
    expect(run.chunks).toBeGreaterThan(100);
    expect(run.largestChunk).toBeLessThan(MB);
    expect(run.heapGrowth).toBeLessThan(24 * MB);

    // Read the archive's directory without inflating the (large) worksheet.
    const sizes = new Map<string, number>();
    unzipSync(readFileSync(run.path), {
      filter: (entry) => {
        sizes.set(entry.name, entry.originalSize);
        return false;
      },
    });
    expect([...sizes.keys()]).toContain('xl/worksheets/sheet1.xml');
    expect(sizes.get('xl/worksheets/sheet1.xml')).toBeGreaterThan(100 * MB);
    expect(statSync(run.path).size).toBeLessThan(40 * MB);
  });

  it('parquet: memory bounded by one row group, one chunk per row group, every row present', async () => {
    const run = await stream('parquet', dir);
    expect(run.overlaps).toBe(0);
    expect(run.chunks).toBe(4); // three row groups and the footer
    expect(run.largestChunk).toBeLessThan(8 * MB);
    // A row group of 100 000 rows is buffered as values before it is encoded.
    expect(run.heapGrowth).toBeLessThan(96 * MB);

    const file = toArrayBuffer(readFileSync(run.path));
    const metadata = parquetMetadata(file);
    expect(metadata.num_rows).toBe(BigInt(TOTAL));
    expect(metadata.row_groups.map((group) => Number(group.num_rows))).toEqual([100_000, 100_000, 100_000]);
    for (const i of [0, 99_999, 100_000, 234_567, TOTAL - 1]) {
      const [back] = await parquetReadObjects({ file, rowStart: i, rowEnd: i + 1 });
      const expected = row(i);
      expect(back, `row ${i}`).toEqual({ ...expected, record_number: BigInt(expected.record_number as number), notes: expected.notes ?? null });
    }
  });
});
