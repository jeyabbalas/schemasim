import { describe, expect, it } from 'vitest';
import { createTableWriter, encodeTable, type Column } from '../../src/io/index.js';
import type { JsonObject } from '../../src/json.js';
import { RecordingSink, decode } from './helpers.js';

const string = { type: 'string' } as const;
const cols = (...names: string[]): Column[] => names.map((name) => ({ name, type: string }));

/** Values that are easy to damage: unicode, quoting, numeric edge cases, nesting. */
const awkward: JsonObject[] = [
  {
    text: 'He said "hi", then\nleft\ttab \\ backslash',
    unicode: 'Zoë — 日本語 👍 \u2028 line separator',
    zero: '007',
    empty: '',
    nothing: null,
    big: 2 ** 53 - 1,
    beyond: 2 ** 31,
    huge: 1e21,
    tiny: 1e-7,
    fraction: 0.1 + 0.2,
    negative: -12.5,
    flag: false,
    nested: { list: [1, [2, [3, { deep: [null, true, 'x'] }]]], map: { 'key with space': 1, '': 2 } },
    list: [],
    object: {},
  },
  { text: 'only one key' },
];
const awkwardColumns = cols(...Object.keys(awkward[0]!));

describe('JSON writer', () => {
  it('writes one compact record per line inside a single array', async () => {
    const rows: JsonObject[] = [{ id: 'P0001', age: 61 }, { id: 'P0002', age: null }, { id: 'P0003' }];
    const text = decode(await encodeTable('json', rows, cols('id', 'age')));
    expect(text).toBe('[\n{"id":"P0001","age":61},\n{"id":"P0002","age":null},\n{"id":"P0003"}\n]\n');
  });

  it('writes [] for a table without rows', async () => {
    expect(decode(await encodeTable('json', [], cols('id')))).toBe('[]\n');
  });

  it('keeps an absent key absent and null as null', async () => {
    const rows: JsonObject[] = [{ a: null }, {}, { a: 1 }];
    const back = JSON.parse(decode(await encodeTable('json', rows, cols('a')))) as JsonObject[];
    expect(back).toEqual(rows);
    expect('a' in back[0]!).toBe(true);
    expect('a' in back[1]!).toBe(false);
  });

  it('round-trips awkward values exactly', async () => {
    const text = decode(await encodeTable('json', awkward, awkwardColumns));
    expect(JSON.parse(text)).toEqual(awkward);
    expect(text.split('\n')).toHaveLength(awkward.length + 3); // "[", one line per record, "]", ""
  });

  it('writes negative zero as 0, as JSON does', async () => {
    expect(decode(await encodeTable('json', [{ n: -0 }], cols('n')))).toBe('[\n{"n":0}\n]\n');
  });

  it('writes keys in column order, then keys that are not columns', async () => {
    const rows: JsonObject[] = [
      { b: 2, a: 1 },
      { extra: 'x', a: 1, b: 2, more: [1] },
      { a: 1, b: 2 },
    ];
    const text = decode(await encodeTable('json', rows, cols('a', 'b')));
    expect(text).toBe('[\n{"a":1,"b":2},\n{"a":1,"b":2,"extra":"x","more":[1]},\n{"a":1,"b":2}\n]\n');
  });

  it('keeps column order even for integer-like names, which JavaScript reorders', async () => {
    // Object.keys gives "7", "10", "name" whatever the insertion order was.
    const row: JsonObject = { name: 'x', '10': 'ten', '7': 'seven' };
    expect(Object.keys(row)).toEqual(['7', '10', 'name']);
    const text = decode(await encodeTable('json', [row], cols('name', '10', '7')));
    expect(text).toBe('[\n{"name":"x","10":"ten","7":"seven"}\n]\n');
    expect(JSON.parse(text)).toEqual([row]);
  });

  it('handles a column called __proto__ without touching prototypes', async () => {
    const row = JSON.parse('{"b": 1, "__proto__": {"x": 1}}') as JsonObject;
    const text = decode(await encodeTable('json', [row], cols('__proto__', 'b')));
    expect(text).toBe('[\n{"__proto__":{"x":1},"b":1}\n]\n');
  });

  it('pretty-prints exactly like JSON.stringify when an indent is given', async () => {
    const text = decode(await encodeTable('json', awkward, awkwardColumns, { indent: 2 }));
    expect(text).toBe(`${JSON.stringify(awkward, null, 2)}\n`);
    expect(decode(await encodeTable('json', [], awkwardColumns, { indent: 2 }))).toBe('[]\n');
  });

  it('pretty-prints reordered records consistently', async () => {
    const rows: JsonObject[] = [{ b: { c: [1, { d: 2 }] }, a: 1, extra: {} }, {}];
    const expected = [{ a: 1, b: { c: [1, { d: 2 }] }, extra: {} }, {}];
    const text = decode(await encodeTable('json', rows, cols('a', 'b'), { indent: 3 }));
    expect(text).toBe(`${JSON.stringify(expected, null, 3)}\n`);
  });

  it('says which record cannot be written as JSON', async () => {
    const circular: Record<string, unknown> = { id: 'P0002' };
    circular.self = circular;
    for (const bad of [{ id: 'P0002', n: 10n }, circular] as unknown as JsonObject[]) {
      const writer = createTableWriter('json', new RecordingSink(), cols('id'));
      await expect(writer.write([{ id: 'P0001' }, bad])).rejects.toThrow(/^Record 2 cannot be written as JSON: /);
    }
  });

  it('rejects an indent it cannot honour', () => {
    expect(() => createTableWriter('json', new RecordingSink(), cols('a'), { indent: -1 })).toThrow(/indent/);
    expect(() => createTableWriter('json', new RecordingSink(), cols('a'), { indent: 2.5 })).toThrow(/indent/);
  });

  it('gives the same bytes however the rows are batched', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ id: `P${i}`, value: i / 7 }));
    const columns = cols('id', 'value');
    const whole = await encodeTable('json', rows, columns);
    const sink = new RecordingSink();
    const writer = createTableWriter('json', sink, columns);
    for (let i = 0; i < rows.length; i += 37) await writer.write(rows.slice(i, i + 37));
    await writer.close();
    expect(decode(sink.bytes())).toBe(decode(whole));
    expect(writer.rows).toBe(1000);
  });

  it('hands large output to the sink in bounded chunks', async () => {
    const rows = Array.from({ length: 60_000 }, (_, i) => ({ id: i, text: 'x'.repeat(40) }));
    const sink = new RecordingSink();
    const writer = createTableWriter('json', sink, cols('id', 'text'));
    await writer.write(rows);
    await writer.close();
    expect(sink.chunks.length).toBeGreaterThan(8);
    expect(Math.max(...sink.chunks.map((chunk) => chunk.byteLength))).toBeLessThan(1 << 20);
    expect((JSON.parse(decode(sink.bytes())) as unknown[]).length).toBe(60_000);
  });
});

describe('NDJSON writer', () => {
  it('writes one compact record per line and nothing else', async () => {
    const rows: JsonObject[] = [{ id: 'P0001', v: [1, 2] }, { id: 'P0002', v: null }, {}];
    const text = decode(await encodeTable('ndjson', rows, cols('id', 'v')));
    expect(text).toBe('{"id":"P0001","v":[1,2]}\n{"id":"P0002","v":null}\n{}\n');
  });

  it('writes an empty file for a table without rows', async () => {
    expect((await encodeTable('ndjson', [], cols('id'))).byteLength).toBe(0);
  });

  it('holds the same records as the JSON output, ignoring any indent option', async () => {
    const lines = decode(await encodeTable('ndjson', awkward, awkwardColumns, { indent: 2 })).split('\n');
    expect(lines.pop()).toBe('');
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual(awkward);
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual(
      JSON.parse(decode(await encodeTable('json', awkward, awkwardColumns))),
    );
  });

  it('applies column order', async () => {
    const text = decode(await encodeTable('ndjson', [{ b: 2, a: 1, z: 0 }], cols('a', 'b')));
    expect(text).toBe('{"a":1,"b":2,"z":0}\n');
  });
});
