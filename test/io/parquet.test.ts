import { parquetMetadata, parquetReadObjects } from 'hyparquet';
import { describe, expect, it } from 'vitest';
import { createTableWriter, encodeTable, type Column, type ColumnType, type WriterOptions } from '../../src/io/index.js';
import type { Json, JsonObject } from '../../src/json.js';
import { RecordingSink, toArrayBuffer } from './helpers.js';

const boolean: ColumnType = { type: 'boolean' };
const int32: ColumnType = { type: 'int32' };
const int64: ColumnType = { type: 'int64' };
const double: ColumnType = { type: 'double' };
const string: ColumnType = { type: 'string' };
const json: ColumnType = { type: 'json' };
const list = (items: ColumnType): ColumnType => ({ type: 'list', items });
const struct = (fields: Record<string, ColumnType>): ColumnType => ({
  type: 'struct',
  fields: Object.entries(fields).map(([name, type]) => ({ name, type })),
});
const col = (name: string, type: ColumnType): Column => ({ name, type });

/** Read a Parquet file back with hyparquet; int64 values come back as BigInt. */
async function read(bytes: Uint8Array): Promise<Record<string, unknown>[]> {
  return parquetReadObjects({ file: toArrayBuffer(bytes) });
}

async function roundTrip(rows: JsonObject[], columns: Column[], options?: WriterOptions): Promise<Record<string, unknown>[]> {
  return read(await encodeTable('parquet', rows, columns, options));
}

function metadata(bytes: Uint8Array): ReturnType<typeof parquetMetadata> {
  return parquetMetadata(toArrayBuffer(bytes));
}

async function failure(rows: JsonObject[], columns: Column[]): Promise<string> {
  const writer = createTableWriter('parquet', new RecordingSink(), columns);
  try {
    await writer.write(rows);
    await writer.close();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return (error as Error).message;
  }
  throw new Error('expected the write to fail');
}

describe('Parquet writer', () => {
  it('round-trips every scalar type, storing null and absent as NULL', async () => {
    const columns = [col('id', string), col('n', int32), col('big', int64), col('x', double), col('flag', boolean)];
    const rows: JsonObject[] = [
      { id: 'P0001', n: 1, big: 2 ** 40, x: 1.5, flag: true },
      { id: '007', n: -2_147_483_648, big: -(2 ** 53 - 1), x: -0, flag: false },
      { id: '', n: 2_147_483_647, big: 2 ** 53 - 1, x: 1e21, flag: null },
      { id: null, n: null, big: null, x: null },
      {},
      { id: 'Zoë — 日本語 👍\n"quoted"', n: 0, big: 0, x: 5e-324, flag: true },
      { id: ' padded ', n: -0, big: -0, x: 1e-7, flag: false },
    ];
    const back = await roundTrip(rows, columns);
    expect(back).toEqual([
      { id: 'P0001', n: 1, big: 1099511627776n, x: 1.5, flag: true },
      { id: '007', n: -2_147_483_648, big: -9007199254740991n, x: -0, flag: false },
      { id: '', n: 2_147_483_647, big: 9007199254740991n, x: 1e21, flag: null },
      { id: null, n: null, big: null, x: null, flag: null },
      { id: null, n: null, big: null, x: null, flag: null },
      { id: 'Zoë — 日本語 👍\n"quoted"', n: 0, big: 0n, x: 5e-324, flag: true },
      { id: ' padded ', n: 0, big: 0n, x: 1e-7, flag: false },
    ]);
    expect(Object.is(back[1]!.x, -0)).toBe(true);
  });

  it('stores int64 values across the whole 64-bit range a number can name', async () => {
    const values = [2 ** 31, -(2 ** 31) - 1, 2 ** 60, -(2 ** 63), 2 ** 63 - 1024];
    const back = await roundTrip(values.map((big) => ({ big })), [col('big', int64)]);
    expect(back.map((row) => row.big)).toEqual(values.map((value) => BigInt(value)));
    // 2^63 is the first integer that no longer fits.
    expect(await failure([{ big: 2 ** 63 }], [col('big', int64)])).toBe(
      `Record 1, column "big": expected an integer (int64 column), got integer ${String(2 ** 63)}.`,
    );
  });

  it('accepts whole numbers in a double column', async () => {
    const back = await roundTrip([{ x: 30 }, { x: 0.5 }, { x: -7 }], [col('x', double)]);
    expect(back.map((row) => row.x)).toEqual([30, 0.5, -7]);
  });

  it('round-trips lists, telling null, empty and null items apart', async () => {
    const columns = [col('tags', list(int32)), col('names', list(string)), col('grid', list(list(double)))];
    const rows: JsonObject[] = [
      { tags: [1, 2, 3], names: ['a', 'b'], grid: [[1, 2], [3]] },
      { tags: [], names: [], grid: [] },
      { tags: null, names: null, grid: null },
      { tags: [null, 4], names: ['', null, 'ü'], grid: [[], null, [null, 0.5]] },
      {},
    ];
    expect(await roundTrip(rows, columns)).toEqual([
      { tags: [1, 2, 3], names: ['a', 'b'], grid: [[1, 2], [3]] },
      { tags: [], names: [], grid: [] },
      { tags: null, names: null, grid: null },
      { tags: [null, 4], names: ['', null, 'ü'], grid: [[], null, [null, 0.5]] },
      { tags: null, names: null, grid: null },
    ]);
  });

  it('round-trips structs and lists of structs', async () => {
    const columns = [
      col('address', struct({ city: string, postal_code: string, geo: struct({ lat: double, lon: double }) })),
      col('visits', list(struct({ number: int32, date: string, readings: list(struct({ sbp: int32, device: string })) }))),
    ];
    const rows: JsonObject[] = [
      {
        address: { city: 'Oslo', postal_code: '0150', geo: { lat: 59.9, lon: 10.7 } },
        visits: [
          { number: 1, date: '2020-01-01', readings: [{ sbp: 120, device: 'A' }, { sbp: 118, device: 'B' }] },
          { number: 2, date: '2021-01-01', readings: [] },
        ],
      },
      { address: { city: 'Rome' }, visits: [] },
      { address: null, visits: null },
      { address: { geo: { lat: 1 } }, visits: [null, { number: 3 }, { number: 4, readings: [{ device: 'C' }, null] }] },
    ];
    expect(await roundTrip(rows, columns)).toEqual([
      {
        address: { city: 'Oslo', postal_code: '0150', geo: { lat: 59.9, lon: 10.7 } },
        visits: [
          { number: 1, date: '2020-01-01', readings: [{ sbp: 120, device: 'A' }, { sbp: 118, device: 'B' }] },
          { number: 2, date: '2021-01-01', readings: [] },
        ],
      },
      { address: { city: 'Rome', postal_code: null, geo: null }, visits: [] },
      { address: null, visits: null },
      {
        address: { city: null, postal_code: null, geo: { lat: 1, lon: null } },
        visits: [
          null,
          { number: 3, date: null, readings: null },
          { number: 4, date: null, readings: [{ sbp: null, device: 'C' }, null] },
        ],
      },
    ]);
  });

  it('stores values of varying type as JSON text', async () => {
    const mixed: Json[] = [0, 1, '.', '.m', 2.5, true, 'text with "quotes"', [1, 'two', null], { a: { b: [1] } }, '007', '', '1'];
    const rows = mixed.map((value) => ({ value, inside: { value }, items: [value] }));
    const columns = [col('value', json), col('inside', struct({ value: json })), col('items', list(json))];
    const bytes = await encodeTable('parquet', [...rows, { value: null }, {}], columns);
    const back = await read(bytes);
    expect(back.slice(0, mixed.length)).toEqual(rows);
    expect(back.slice(mixed.length)).toEqual([
      { value: null, inside: null, items: null },
      { value: null, inside: null, items: null },
    ]);
    const element = metadata(bytes).schema.find((e) => e.name === 'value')!;
    expect(element).toMatchObject({ type: 'BYTE_ARRAY', converted_type: 'JSON', repetition_type: 'OPTIONAL' });
  });

  it('declares standard Parquet types: optional leaves, 3-level lists, groups for structs', async () => {
    const columns = [
      col('s', string),
      col('i', int32),
      col('l', int64),
      col('d', double),
      col('b', boolean),
      col('tags', list(int32)),
      col('pair', struct({ a: string, b: list(double) })),
    ];
    const { schema } = metadata(await encodeTable('parquet', [], columns));
    expect(schema.map((e) => [e.name, e.type ?? null, e.repetition_type ?? null, e.converted_type ?? null, e.num_children ?? null])).toEqual([
      ['root', null, null, null, 7],
      ['s', 'BYTE_ARRAY', 'OPTIONAL', 'UTF8', null],
      ['i', 'INT32', 'OPTIONAL', null, null],
      ['l', 'INT64', 'OPTIONAL', null, null],
      ['d', 'DOUBLE', 'OPTIONAL', null, null],
      ['b', 'BOOLEAN', 'OPTIONAL', null, null],
      ['tags', null, 'OPTIONAL', 'LIST', 1],
      ['list', null, 'REPEATED', null, 1],
      ['element', 'INT32', 'OPTIONAL', null, null],
      ['pair', null, 'OPTIONAL', null, 2],
      ['a', 'BYTE_ARRAY', 'OPTIONAL', 'UTF8', null],
      ['b', null, 'OPTIONAL', 'LIST', 1],
      ['list', null, 'REPEATED', null, 1],
      ['element', 'DOUBLE', 'OPTIONAL', null, null],
    ]);
  });

  it('writes a valid file for a table without rows', async () => {
    const bytes = await encodeTable('parquet', [], [col('id', string), col('visits', list(struct({ n: int32 })))]);
    expect(metadata(bytes).num_rows).toBe(0n);
    expect(metadata(bytes).row_groups).toHaveLength(0);
    expect(await read(bytes)).toEqual([]);
  });

  it('splits the rows into row groups of the requested size, one sink chunk each', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({ id: `P${i}`, n: i }));
    const sink = new RecordingSink();
    const writer = createTableWriter('parquet', sink, [col('id', string), col('n', int32)], { rowGroupSize: 1000 });
    for (let i = 0; i < rows.length; i += 700) await writer.write(rows.slice(i, i + 700));
    await writer.close();
    const bytes = sink.bytes();
    expect(metadata(bytes).row_groups.map((group) => Number(group.num_rows))).toEqual([1000, 1000, 500]);
    expect(metadata(bytes).num_rows).toBe(2500n);
    expect(sink.chunks).toHaveLength(4); // three row groups, then the footer
    const back = await read(bytes);
    expect(back).toHaveLength(2500);
    expect(back[1700]).toEqual({ id: 'P1700', n: 1700 });
    expect(bytes).toEqual(await encodeTable('parquet', rows, [col('id', string), col('n', int32)], { rowGroupSize: 1000 }));
  });

  it('chooses a default row-group size from the number of leaf columns', async () => {
    const groups = async (columns: Column[], count: number): Promise<number[]> => {
      const sink = new RecordingSink();
      const writer = createTableWriter('parquet', sink, columns);
      const batch: JsonObject[] = Array.from({ length: 1000 }, () => ({}));
      for (let written = 0; written < count; written += batch.length) {
        await writer.write(count - written >= batch.length ? batch : batch.slice(0, count - written));
      }
      await writer.close();
      return metadata(sink.bytes()).row_groups.map((group) => Number(group.num_rows));
    };
    const wide = (leaves: number): ColumnType => struct(Object.fromEntries(Array.from({ length: leaves }, (_, i) => [`f${i}`, int32])));
    // One leaf: capped at 100 000 rows per group.
    expect(await groups([col('n', int32)], 100_001)).toEqual([100_000, 1]);
    // 200 leaves: about two million cells per group.
    expect(await groups(Array.from({ length: 20 }, (_, i) => col(`s${i}`, list(wide(10)))), 10_001)).toEqual([10_000, 1]);
    // 4 000 leaves: never fewer than 1 000 rows per group.
    expect(await groups(Array.from({ length: 40 }, (_, i) => col(`s${i}`, wide(100))), 1_001)).toEqual([1_000, 1]);
  });

  it('embeds key-value metadata and names its creator', async () => {
    const bytes = await encodeTable('parquet', [{ a: 1 }], [col('a', int32)], { metadata: { seed: '42', 'schemasim.schema': 'https://example.org/x' } });
    expect(metadata(bytes).key_value_metadata).toEqual([
      { key: 'seed', value: '42' },
      { key: 'schemasim.schema', value: 'https://example.org/x' },
    ]);
    expect(metadata(bytes).created_by).toBe('schemasim');
    expect(metadata(await encodeTable('parquet', [{ a: 1 }], [col('a', int32)])).key_value_metadata).toBeUndefined();
  });

  it('compresses with Snappy unless told not to', async () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({ text: `participant ${i % 10} repeated text repeated text` }));
    const codec = (bytes: Uint8Array): unknown => metadata(bytes).row_groups[0]!.columns[0]!.meta_data!.codec;
    const snappy = await encodeTable('parquet', rows, [col('text', string)]);
    const plain = await encodeTable('parquet', rows, [col('text', string)], { compression: 'none' });
    expect(codec(snappy)).toBe('SNAPPY');
    expect(codec(plain)).toBe('UNCOMPRESSED');
    expect(await read(plain)).toEqual(await read(snappy));
    expect(() => createTableWriter('parquet', new RecordingSink(), [col('a', int32)], { compression: 'zstd' as 'none' })).toThrow(
      /Unknown Parquet compression "zstd"/,
    );
  });

  it('names the record, the column and the place when a value does not fit its type', async () => {
    const visits = col('visits', list(struct({ date: string, sbp: int32 })));
    const expectations: Array<[JsonObject[], Column[], string]> = [
      [[{ n: 1 }, { n: 'abc' }], [col('n', int32)], 'Record 2, column "n": expected an integer within ±2,147,483,647 (int32 column), got string "abc".'],
      [[{ n: 1.5 }], [col('n', int32)], 'Record 1, column "n": expected an integer within ±2,147,483,647 (int32 column), got number 1.5.'],
      [[{ n: 2 ** 31 }], [col('n', int32)], 'Record 1, column "n": expected an integer within ±2,147,483,647 (int32 column), got integer 2147483648.'],
      [[{ n: 0.5 }], [col('n', int64)], 'Record 1, column "n": expected an integer (int64 column), got number 0.5.'],
      [[{ x: '1.5' }], [col('x', double)], 'Record 1, column "x": expected a number (double column), got string "1.5".'],
      [[{ s: 7 }], [col('s', string)], 'Record 1, column "s": expected a string (string column), got integer 7.'],
      [[{ b: 1 }], [col('b', boolean)], 'Record 1, column "b": expected true or false (boolean column), got integer 1.'],
      [[{ l: 'x' }], [col('l', list(int32))], 'Record 1, column "l": expected an array (list column), got string "x".'],
      [[{ o: [1] }], [col('o', struct({ a: int32 }))], 'Record 1, column "o": expected an object (struct column), got array [1].'],
      [
        [{ visits: [] }, { visits: [{ date: 'd', sbp: 1 }] }, { visits: [{ date: 'd', sbp: 1 }, { date: 'e', sbp: 'high' }] }],
        [visits],
        'Record 3, column "visits" (at visits[2].sbp): expected an integer within ±2,147,483,647 (int32 column), got string "high".',
      ],
      [
        [{ visits: [{ date: 'd', sbp: 1, device: 'cuff' }] }],
        [visits],
        'Record 1, column "visits" (at visits[1]): the property "device" is not a declared field of this struct column.',
      ],
      [[{ j: Number.NaN }], [col('j', json)], 'Record 1, column "j": expected a JSON value (json column), got number NaN.'],
    ];
    for (const [rows, columns, message] of expectations) expect(await failure(rows, columns)).toBe(message);
  });

  it('rejects a property that is not a column', async () => {
    expect(await failure([{ a: 1 }, { a: 2, b: 3 }], [col('a', int32)])).toBe(
      'Record 2 has a property "b" that is not among the declared columns.',
    );
  });

  it('stores a struct without fields as JSON, since Parquet has no empty groups', async () => {
    const bytes = await encodeTable('parquet', [{ o: {} }, { o: { any: [1] } }, { o: null }], [col('o', struct({}))]);
    expect(await read(bytes)).toEqual([{ o: {} }, { o: { any: [1] } }, { o: null }]);
    expect(metadata(bytes).schema[1]).toMatchObject({ name: 'o', converted_type: 'JSON' });
  });

  it('stores a struct field called __proto__ like any other field', async () => {
    const row = JSON.parse('{"o": {"__proto__": 5, "b": 1}}') as JsonObject;
    const fields = [
      { name: '__proto__', type: int32 },
      { name: 'b', type: int32 },
    ];
    const bytes = await encodeTable('parquet', [row, { o: { b: 2 } }], [col('o', { type: 'struct', fields })]);
    // hyparquet assembles structs by assignment, which drops a key called __proto__, so
    // look at the column chunks themselves.
    const chunks = metadata(bytes).row_groups[0]!.columns.map((chunk) => chunk.meta_data!);
    expect(chunks.map((chunk) => chunk.path_in_schema)).toEqual([
      ['o', '__proto__'],
      ['o', 'b'],
    ]);
    expect(chunks[0]!.statistics).toMatchObject({ min_value: 5, max_value: 5, null_count: 1n });
    expect(chunks[1]!.statistics).toMatchObject({ min_value: 1, max_value: 2, null_count: 0n });
    expect(Object.getPrototypeOf(row.o)).toBe(Object.prototype);
  });

  it('refuses configurations it cannot write', () => {
    expect(() => createTableWriter('parquet', new RecordingSink(), [])).toThrow('A Parquet file needs at least one column.');
    for (const rowGroupSize of [0, -5, 2.5, Number.NaN]) {
      expect(() => createTableWriter('parquet', new RecordingSink(), [col('a', int32)], { rowGroupSize })).toThrow(/rowGroupSize/);
    }
    const twice: ColumnType = {
      type: 'struct',
      fields: [
        { name: 'x', type: int32 },
        { name: 'x', type: string },
      ],
    };
    expect(() => createTableWriter('parquet', new RecordingSink(), [col('o', struct({ a: int32 })), col('p', twice)])).toThrow(
      /declares the same field twice/,
    );
  });
});
