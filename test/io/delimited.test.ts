import { describe, expect, it } from 'vitest';
import { createTableWriter, encodeTable, type Column } from '../../src/io/index.js';
import type { JsonObject } from '../../src/json.js';
import { RecordingSink, decode, parseDelimited } from './helpers.js';

const cols = (...names: string[]): Column[] => names.map((name) => ({ name, type: { type: 'json' } }));

async function csv(rows: JsonObject[], columns: Column[]): Promise<string> {
  return decode(await encodeTable('csv', rows, columns));
}

async function tsv(rows: JsonObject[], columns: Column[]): Promise<string> {
  return decode(await encodeTable('tsv', rows, columns));
}

describe('CSV writer', () => {
  it('writes a header and one line per record, with \\n endings and no BOM', async () => {
    const bytes = await encodeTable('csv', [{ id: 'P0001', age: 61 }, { id: 'P0002', age: 58 }], cols('id', 'age'));
    expect(decode(bytes)).toBe('id,age\nP0001,61\nP0002,58\n');
    expect(bytes[0]).toBe('i'.charCodeAt(0));
  });

  it('writes only the header for a table without rows', async () => {
    expect(await csv([], cols('id', 'age'))).toBe('id,age\n');
  });

  it('writes each value as the JSON value it spells', async () => {
    const rows: JsonObject[] = [
      { n: 42, x: -0.5, big: 2 ** 53 - 1, huge: 1e21, tiny: 1e-7, t: true, f: false, code: '007', list: [1, 'a'], obj: { k: null } },
    ];
    const text = await csv(rows, cols('n', 'x', 'big', 'huge', 'tiny', 't', 'f', 'code', 'list', 'obj'));
    expect(text).toBe(
      'n,x,big,huge,tiny,t,f,code,list,obj\n' +
        '42,-0.5,9007199254740991,1e+21,1e-7,true,false,007,"[1,""a""]","{""k"":null}"\n',
    );
    // Every number is in JSON's own grammar, so a JSON-aware reader gets the same number back.
    const numbers = parseDelimited(text, ',')[1]!.slice(0, 5).map((field) => field.text);
    for (const number of numbers) expect(number).toMatch(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/);
    expect(numbers.map(Number)).toEqual([42, -0.5, 2 ** 53 - 1, 1e21, 1e-7]);
  });

  it('writes negative zero as 0', async () => {
    expect(await csv([{ n: -0 }, { n: 0 }], cols('n'))).toBe('n\n0\n0\n');
  });

  it('writes null and absent as an empty field, and an empty string as ""', async () => {
    const rows: JsonObject[] = [{ a: null, b: '', c: 'x' }, { c: '' }, { a: 0, b: false, c: null }];
    const text = await csv(rows, cols('a', 'b', 'c'));
    expect(text).toBe('a,b,c\n,"",x\n,,""\n0,false,\n');
    const fields = parseDelimited(text, ',');
    expect(fields[1]![0]).toEqual({ text: '', quoted: false });
    expect(fields[1]![1]).toEqual({ text: '', quoted: true });
  });

  it('quotes exactly the fields that need it and round-trips them', async () => {
    const values = [
      'plain',
      'comma, inside',
      'quote " inside',
      '"fully quoted"',
      'line\nbreak',
      'carriage\r\nreturn',
      ' leading space',
      'trailing space ',
      '\tleading tab',
      'inner  spaces and\ttab',
      'Zoë — 日本語 👍',
      "it's; fine",
      '=SUM(A1)',
      '-1',
      '',
    ];
    const rows = values.map((value, i) => ({ i, value }));
    const text = await csv(rows, cols('i', 'value'));
    const parsed = parseDelimited(text, ',').slice(1);
    expect(parsed.map((row) => row[1]!.text)).toEqual(values);
    const quoted = parsed.filter((row) => row[1]!.quoted).map((row) => row[1]!.text);
    expect(quoted).toEqual([
      'comma, inside',
      'quote " inside',
      '"fully quoted"',
      'line\nbreak',
      'carriage\r\nreturn',
      ' leading space',
      'trailing space ',
      '\tleading tab',
      '',
    ]);
  });

  it('quotes header names when needed', async () => {
    const text = await csv([{ 'a,b': 1, 'say "x"': 2, plain: 3 }], cols('a,b', 'say "x"', 'plain'));
    expect(text).toBe('"a,b","say ""x""",plain\n1,2,3\n');
  });

  it('never writes a completely empty line for a record', async () => {
    const text = await csv([{ only: null }, { only: 'x' }, {}], cols('only'));
    expect(text).toBe('only\n""\nx\n""\n');
    expect(parseDelimited(text, ',')).toHaveLength(4);
  });

  it('rejects a property that is not a column instead of dropping it', async () => {
    const writer = createTableWriter('csv', new RecordingSink(), cols('a'));
    await expect(writer.write([{ a: 1 }, { a: 2, stray: 3 }])).rejects.toThrow(
      'Record 2 has a property "stray" that is not among the declared columns.',
    );
  });

  it('ignores properties whose value is undefined', async () => {
    const row = { a: 1, b: undefined } as unknown as JsonObject;
    expect(await csv([row, { ...row, stray: undefined } as unknown as JsonObject], cols('a', 'b'))).toBe('a,b\n1,\n1,\n');
  });

  it('refuses values that are not JSON', async () => {
    const bad = [{ a: Number.NaN }, { a: Number.POSITIVE_INFINITY }, { a: 10n }, { a: () => 1 }] as unknown as JsonObject[];
    for (const row of bad) {
      const writer = createTableWriter('csv', new RecordingSink(), cols('a'));
      await expect(writer.write([{ a: 1 }, row])).rejects.toThrow(/Record 2, column "a": .* is not a JSON value/);
    }
  });

  it('gives the same bytes however the rows are batched', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({ id: `P${i}`, note: i % 3 === 0 ? 'a, b' : null, n: i / 3 }));
    const columns = cols('id', 'note', 'n');
    const sink = new RecordingSink();
    const writer = createTableWriter('csv', sink, columns);
    for (let i = 0; i < rows.length; i += 111) await writer.write(rows.slice(i, i + 111));
    await writer.close();
    expect(decode(sink.bytes())).toBe(await csv(rows, columns));
    expect(writer.rows).toBe(2500);
  });
});

describe('TSV writer', () => {
  it('separates fields with tabs and leaves commas alone', async () => {
    const text = await tsv([{ id: 'P0001', note: 'a, b', n: 1.5 }], cols('id', 'note', 'n'));
    expect(text).toBe('id\tnote\tn\nP0001\ta, b\t1.5\n');
  });

  it('quotes fields containing tabs, quotes or line breaks, and round-trips them', async () => {
    const values = ['tab\tinside', 'quote " inside', 'line\nbreak', ' padded ', 'plain, text', '', '[1,2]'];
    const text = await tsv(values.map((value) => ({ value, list: [1, 'two\t2'] })), cols('value', 'list'));
    const parsed = parseDelimited(text, '\t').slice(1);
    expect(parsed.map((row) => row[0]!.text)).toEqual(values);
    expect(parsed.map((row) => row[0]!.quoted)).toEqual([true, true, true, true, false, true, false]);
    expect(parsed.map((row) => JSON.parse(row[1]!.text) as unknown)).toEqual(values.map(() => [1, 'two\t2']));
  });

  it('writes null, absent and empty strings like CSV does', async () => {
    expect(await tsv([{ a: null, b: '' }, { b: 0 }], cols('a', 'b'))).toBe('a\tb\n\t""\n\t0\n');
  });
});
