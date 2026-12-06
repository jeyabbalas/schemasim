import { parquetRead } from 'hyparquet';
import { describe, expect, it } from 'vitest';
import {
  FORMATS,
  MemorySink,
  createTableWriter,
  encodeTable,
  fileExtension,
  formatFromPath,
  isFormat,
  mimeType,
  type Column,
  type Format,
  type Sink,
} from '../../src/io/index.js';
import type { JsonObject } from '../../src/json.js';
import { RecordingSink, decode, readXlsx, toArrayBuffer } from './helpers.js';

const columns: Column[] = [
  { name: 'id', type: { type: 'string' } },
  { name: 'n', type: { type: 'int32' } },
];
const rows = (from: number, to: number): JsonObject[] =>
  Array.from({ length: to - from }, (_, i) => ({ id: `P${String(from + i).padStart(6, '0')}`, n: from + i }));

describe('format helpers', () => {
  it('lists the six formats', () => {
    expect(FORMATS).toEqual(['json', 'ndjson', 'csv', 'tsv', 'xlsx', 'parquet']);
    for (const format of FORMATS) expect(isFormat(format)).toBe(true);
    expect(isFormat('xls')).toBe(false);
  });

  it('recognises a format by file extension', () => {
    const cases: Record<string, Format | undefined> = {
      'out.json': 'json',
      'out.ndjson': 'ndjson',
      'out.jsonl': 'ndjson',
      'out.csv': 'csv',
      'out.tsv': 'tsv',
      'out.tab': 'tsv',
      'out.xlsx': 'xlsx',
      'out.parquet': 'parquet',
      'out.pq': 'parquet',
      '/data/run.1/cohort.PARQUET': 'parquet',
      'C:\\data\\cohort.Csv': 'csv',
      'archive.tar.gz': undefined,
      'no-extension': undefined,
      'dir.csv/file': undefined,
      'out.constructor': undefined,
      '.csv': 'csv',
    };
    for (const [path, format] of Object.entries(cases)) expect(formatFromPath(path), path).toBe(format);
  });

  it('round-trips every format through its extension and has a media type', () => {
    for (const format of FORMATS) {
      expect(fileExtension(format)).toMatch(/^\.[a-z]+$/);
      expect(formatFromPath(`simulated${fileExtension(format)}`)).toBe(format);
      expect(mimeType(format)).toMatch(/^[a-z]+\/[a-z0-9.+-]+$/);
    }
    expect(mimeType('csv')).toBe('text/csv');
    expect(mimeType('json')).toBe('application/json');
  });
});

describe('MemorySink', () => {
  it('concatenates chunks in order', () => {
    const sink = new MemorySink();
    expect(sink.bytes()).toEqual(new Uint8Array(0));
    sink.write(new Uint8Array([1, 2]));
    sink.write(new Uint8Array([]));
    sink.write(new Uint8Array([3]));
    expect(sink.bytes()).toEqual(new Uint8Array([1, 2, 3]));
    sink.write(new Uint8Array([4]));
    expect(sink.bytes()).toEqual(new Uint8Array([1, 2, 3, 4]));
  });
});

describe('every writer', () => {
  it('rejects an unknown format and duplicate column names', () => {
    expect(() => createTableWriter('xls' as Format, new MemorySink(), columns)).toThrow(/Unknown format "xls"/);
    for (const format of FORMATS) {
      expect(() => createTableWriter(format, new MemorySink(), [...columns, columns[0]!]), format).toThrow(
        'Duplicate column name "id".',
      );
    }
  });

  for (const format of FORMATS) {
    describe(format, () => {
      it('counts rows, closes the sink once, and refuses writes after close', async () => {
        const sink = new RecordingSink();
        const writer = createTableWriter(format, sink, columns);
        expect(writer.rows).toBe(0);
        await writer.write(rows(0, 3));
        await writer.write([]);
        await writer.write(rows(3, 5));
        expect(writer.rows).toBe(5);
        expect(sink.closed).toBe(0);
        await writer.close();
        await writer.close();
        expect(sink.closed).toBe(1);
        await expect(writer.write(rows(5, 6))).rejects.toThrow(/already closed/);
        expect(writer.rows).toBe(5);
      });

      it('keeps the order of calls that are not awaited', async () => {
        const expected = await encodeTable(format, rows(0, 40), columns);
        const sink = new RecordingSink();
        const writer = createTableWriter(format, sink, columns);
        const pending = [writer.write(rows(0, 10)), writer.write(rows(10, 25)), writer.write(rows(25, 40)), writer.close()];
        await Promise.all(pending);
        expect(sink.bytes()).toEqual(expected);
      });

      it('never overlaps writes to a slow sink and waits for it', async () => {
        let active = 0;
        let overlaps = 0;
        let received = 0;
        const slow: Sink = {
          async write(chunk) {
            if (active > 0) overlaps++;
            active++;
            await new Promise((resolve) => setTimeout(resolve, 1));
            received += chunk.byteLength;
            active--;
          },
          async close() {
            await new Promise((resolve) => setTimeout(resolve, 1));
            if (active > 0) overlaps++;
          },
        };
        const writer = createTableWriter(format, slow, columns, { rowGroupSize: 500 });
        for (let i = 0; i < 4; i++) await writer.write(rows(i * 10_000, (i + 1) * 10_000));
        await writer.close();
        expect(overlaps).toBe(0);
        const expected = await encodeTable(format, rows(0, 40_000), columns, { rowGroupSize: 500 });
        expect(received).toBe(expected.byteLength);
      });

      it('stops for good after a failure but still releases the sink', async () => {
        const sink = new RecordingSink();
        const writer = createTableWriter(format, sink, columns);
        await writer.write(rows(0, 2));
        const bad = { id: 'P9', n: 10n } as unknown as JsonObject; // a BigInt is not a JSON value
        const failure = await writer.write([bad]).then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(failure).toBeInstanceOf(Error);
        await expect(writer.write(rows(2, 3))).rejects.toBe(failure);
        await expect(writer.close()).rejects.toBe(failure);
        expect(sink.closed).toBe(1);
        await expect(writer.close()).rejects.toBe(failure);
        expect(sink.closed).toBe(1);
      });

      it('reports a failing sink', async () => {
        let calls = 0;
        const failing: Sink = {
          write() {
            calls++;
            throw new Error('disk full');
          },
        };
        const writer = createTableWriter(format, failing, columns);
        const outcome = (async () => {
          await writer.write(rows(0, 10));
          await writer.close();
        })();
        await expect(outcome).rejects.toThrow('disk full');
        expect(calls).toBe(1);
      });
    });
  }
});

describe('column names that every object inherits', () => {
  // A record without such a property must not pick up Object.prototype's member.
  const names = ['constructor', 'toString', '__proto__', 'valueOf', 'hasOwnProperty'];
  const inherited: Column[] = names.map((name) => ({ name, type: { type: 'string' } }));
  const full = JSON.parse('{"constructor":"a","toString":"b","__proto__":"c","valueOf":"d","hasOwnProperty":"e"}') as JsonObject;
  const partial = JSON.parse('{"__proto__":"only"}') as JsonObject;
  const table: JsonObject[] = [full, {}, partial];

  it('are written like any other name by the JSON writers', async () => {
    const lines = ['{"constructor":"a","toString":"b","__proto__":"c","valueOf":"d","hasOwnProperty":"e"}', '{}', '{"__proto__":"only"}'];
    expect(decode(await encodeTable('json', table, inherited))).toBe(`[\n${lines.join(',\n')}\n]\n`);
    expect(decode(await encodeTable('ndjson', table, inherited))).toBe(`${lines.join('\n')}\n`);
    // Also when the keys have to be put in column order first.
    const shuffled = JSON.parse('{"valueOf":"d","__proto__":"c","constructor":"a"}') as JsonObject;
    expect(decode(await encodeTable('ndjson', [shuffled], inherited))).toBe('{"constructor":"a","__proto__":"c","valueOf":"d"}\n');
  });

  it('are written like any other name by the delimited writers', async () => {
    expect(decode(await encodeTable('csv', table, inherited))).toBe(`${names.join(',')}\na,b,c,d,e\n,,,,\n,,only,,\n`);
    expect(decode(await encodeTable('tsv', table, inherited))).toBe(`${names.join('\t')}\na\tb\tc\td\te\n\t\t\t\t\n\t\tonly\t\t\n`);
  });

  it('are written like any other name by the Excel writer', async () => {
    const { rows: cells } = await readXlsx(await encodeTable('xlsx', table, inherited));
    expect(cells).toEqual([names, ['a', 'b', 'c', 'd', 'e'], [null, null, null, null, null], [null, null, 'only', null, null]]);
  });

  it('are written like any other name by the Parquet writer', async () => {
    const bytes = await encodeTable('parquet', table, inherited);
    let cells: unknown[][] = [];
    await parquetRead({
      file: toArrayBuffer(bytes),
      onComplete: (data) => {
        cells = data;
      },
    });
    expect(cells).toEqual([['a', 'b', 'c', 'd', 'e'], [null, null, null, null, null], [null, null, 'only', null, null]]);
  });

  it('are still rejected when they are not columns', async () => {
    const writer = createTableWriter('csv', new RecordingSink(), columns);
    await expect(writer.write([JSON.parse('{"id":"P1","n":1,"__proto__":"x"}') as JsonObject])).rejects.toThrow(
      'Record 1 has a property "__proto__" that is not among the declared columns.',
    );
  });
});
