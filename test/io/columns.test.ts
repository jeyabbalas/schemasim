import { parquetReadObjects } from 'hyparquet';
import { describe, expect, it } from 'vitest';
import { encodeTable, inferColumns, type ColumnType } from '../../src/io/index.js';
import type { Json, JsonObject } from '../../src/json.js';
import { toArrayBuffer } from './helpers.js';

/** The type inferred for a column holding these values, one per row. */
function inferred(...values: Json[]): ColumnType {
  return inferColumns(values.map((value) => ({ value })))[0]!.type;
}

describe('inferColumns', () => {
  it('lists every key once, in order of first appearance', () => {
    const rows: JsonObject[] = [{ b: 1, a: 'x' }, { c: true, a: 'y' }, { d: null }];
    expect(inferColumns(rows).map((column) => column.name)).toEqual(['b', 'a', 'c', 'd']);
    expect(inferColumns([])).toEqual([]);
  });

  it('types scalars by the values seen', () => {
    expect(inferred(true, false)).toEqual({ type: 'boolean' });
    expect(inferred('a', '')).toEqual({ type: 'string' });
    expect(inferred(1, -5, 0)).toEqual({ type: 'int32' });
    expect(inferred(2_147_483_647, -2_147_483_648)).toEqual({ type: 'int32' });
    expect(inferred(1, 2_147_483_648)).toEqual({ type: 'int64' });
    expect(inferred(2 ** 53 - 1, -(2 ** 53 - 1))).toEqual({ type: 'int64' });
    expect(inferred(1, 2.5)).toEqual({ type: 'double' });
    expect(inferred(2 ** 40, 0.5, 3)).toEqual({ type: 'double' });
    // Beyond 2^53 a number no longer identifies one integer, so it is not stored as one.
    expect(inferred(2 ** 53)).toEqual({ type: 'double' });
    expect(inferred(1e21)).toEqual({ type: 'double' });
  });

  it('ignores nulls and falls back to text when there is nothing else', () => {
    expect(inferred(null, 3, null)).toEqual({ type: 'int32' });
    expect(inferred(null, null)).toEqual({ type: 'string' });
    expect(inferColumns([{ a: null }, {}])).toEqual([{ name: 'a', type: { type: 'string' } }]);
  });

  it('uses json where the kind of value varies', () => {
    expect(inferred(0, 1, '.', '.m')).toEqual({ type: 'json' });
    expect(inferred(true, 1)).toEqual({ type: 'json' });
    expect(inferred('a', ['a'])).toEqual({ type: 'json' });
    expect(inferred({ a: 1 }, [1])).toEqual({ type: 'json' });
    expect(inferred('007', 7, null)).toEqual({ type: 'json' });
  });

  it('types lists by their items, across rows', () => {
    expect(inferred([1, 2], [], [3])).toEqual({ type: 'list', items: { type: 'int32' } });
    expect(inferred([1], [2.5])).toEqual({ type: 'list', items: { type: 'double' } });
    expect(inferred([], [null])).toEqual({ type: 'list', items: { type: 'string' } });
    expect(inferred([1, 'a'])).toEqual({ type: 'list', items: { type: 'json' } });
    expect(inferred([[1], [2, 3]], [[]])).toEqual({ type: 'list', items: { type: 'list', items: { type: 'int32' } } });
  });

  it('types objects as structs with the union of their fields', () => {
    expect(inferred({ city: 'Oslo' }, { city: 'Rome', rural: false }, { geo: { lat: 1.5 } })).toEqual({
      type: 'struct',
      fields: [
        { name: 'city', type: { type: 'string' } },
        { name: 'rural', type: { type: 'boolean' } },
        { name: 'geo', type: { type: 'struct', fields: [{ name: 'lat', type: { type: 'double' } }] } },
      ],
    });
    expect(inferred([{ n: 1 }, { n: 2, date: '2020-01-01' }])).toEqual({
      type: 'list',
      items: {
        type: 'struct',
        fields: [
          { name: 'n', type: { type: 'int32' } },
          { name: 'date', type: { type: 'string' } },
        ],
      },
    });
    // A field whose values disagree is json; the struct around it stays a struct.
    expect(inferred({ code: 1 }, { code: '.m' })).toEqual({ type: 'struct', fields: [{ name: 'code', type: { type: 'json' } }] });
  });

  it('stores objects without a stable set of fields as json', () => {
    expect(inferred({}, {})).toEqual({ type: 'json' });
    const lookups = Array.from({ length: 300 }, (_, i) => ({ [`key${i}`]: i }));
    expect(inferred(...lookups)).toEqual({ type: 'json' });
    expect(inferred(...lookups.slice(0, 256)).type).toBe('struct');
  });

  it('does not let rows that follow change a decision already forced', () => {
    expect(inferred(1, 'a', 2, 3)).toEqual({ type: 'json' });
    expect(inferred(1.5, 2, 3)).toEqual({ type: 'double' });
  });

  it('gives columns every format can write the same rows with', async () => {
    const rows: JsonObject[] = [
      { id: '007', n: 1, big: 2 ** 40, x: 0.5, flag: true, mixed: 0, tags: ['a'], visits: [{ n: 1, date: '2020-01-01' }], place: { city: 'Oslo' } },
      { id: 'P2', n: -3, big: 5, x: 2, flag: null, mixed: '.m', tags: [], visits: [{ n: 2 }], place: { city: 'Rome', rural: true }, late: 'only here' },
    ];
    const columns = inferColumns(rows);
    for (const format of ['json', 'ndjson', 'csv', 'tsv', 'xlsx'] as const) {
      expect((await encodeTable(format, rows, columns)).byteLength).toBeGreaterThan(0);
    }
    const back = await parquetReadObjects({ file: toArrayBuffer(await encodeTable('parquet', rows, columns)) });
    expect(back).toEqual([
      {
        id: '007', n: 1, big: 1099511627776n, x: 0.5, flag: true, mixed: 0, tags: ['a'],
        visits: [{ n: 1, date: '2020-01-01' }], place: { city: 'Oslo', rural: null }, late: null,
      },
      {
        id: 'P2', n: -3, big: 5n, x: 2, flag: null, mixed: '.m', tags: [],
        visits: [{ n: 2, date: null }], place: { city: 'Rome', rural: true }, late: 'only here',
      },
    ]);
  });
});
