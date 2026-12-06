import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { createTableWriter, encodeTable, type Column, type Sink } from '../../src/io/index.js';
import type { JsonObject } from '../../src/json.js';
import { RecordingSink, readXlsx } from './helpers.js';

const cols = (...names: string[]): Column[] => names.map((name) => ({ name, type: { type: 'json' } }));

/** The XML of one part of the workbook archive. */
function part(bytes: Uint8Array, path: string): string {
  const entry = unzipSync(bytes)[path];
  if (!entry) throw new Error(`no ${path} in the archive`);
  return strFromU8(entry);
}

/** exceljs leaves SpreadsheetML's `_xHHHH_` escapes undecoded; Excel, LibreOffice and SheetJS decode them. */
function decodeEscapes(text: string): string {
  return text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

describe('XLSX writer', () => {
  it('produces a workbook with the parts Excel needs', async () => {
    const bytes = await encodeTable('xlsx', [{ id: 'P0001' }], cols('id'));
    expect(Array.from(bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(Object.keys(unzipSync(bytes))).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
    ]);
    expect(part(bytes, '[Content_Types].xml')).toContain('/xl/worksheets/sheet1.xml');
    expect(part(bytes, 'xl/workbook.xml')).toContain('<sheet name="data" sheetId="1" r:id="rId1"/>');
    expect(part(bytes, 'xl/worksheets/sheet1.xml')).not.toContain('<dimension');
    expect(Object.keys(unzipSync(bytes)).some((name) => name.includes('sharedStrings'))).toBe(false);
  });

  it('keeps each value in a cell of its own type', async () => {
    const rows: JsonObject[] = [
      { id: '007', n: 42, x: -1.5, flag: true, list: [1, { a: 'x' }], obj: { k: null }, empty: '', none: null },
      { id: 'P0002', n: 0, x: 1e-7, flag: false, list: [], obj: {} },
    ];
    const bytes = await encodeTable('xlsx', rows, cols('id', 'n', 'x', 'flag', 'list', 'obj', 'empty', 'none'));
    const { rows: cells, sheet } = await readXlsx(bytes);
    expect(sheet.name).toBe('data');
    expect(cells).toEqual([
      ['id', 'n', 'x', 'flag', 'list', 'obj', 'empty', 'none'],
      ['007', 42, -1.5, true, '[1,{"a":"x"}]', '{"k":null}', null, null],
      ['P0002', 0, 1e-7, false, '[]', '{}', null, null],
    ]);
    const xml = part(bytes, 'xl/worksheets/sheet1.xml');
    expect(xml).toContain('<c r="A2" s="2" t="inlineStr"><is><t>007</t></is></c>');
    expect(xml).toContain('<c r="B2"><v>42</v></c>');
    expect(xml).toContain('<c r="D2" t="b"><v>1</v></c>');
    // An empty string is still a (text) cell; null and absent are no cell at all.
    expect(xml).toContain('<c r="G2" s="2" t="inlineStr"><is><t></t></is></c>');
    expect(xml).not.toContain('r="H2"');
    expect(xml).not.toContain('r="G3"');
  });

  it('writes numbers so that they read back exactly', async () => {
    const numbers = [0, -0, 1, -1, 0.1, 0.1 + 0.2, 1e21, 1e-7, 2 ** 31, 2 ** 53 - 1, -(2 ** 53 - 1), 123456789.123, 5e-324, 1.7976931348623157e308];
    const { rows: cells } = await readXlsx(await encodeTable('xlsx', numbers.map((n) => ({ n })), cols('n')));
    expect(cells.slice(1).map((row) => row[0])).toEqual(numbers.map((n) => (Object.is(n, -0) ? 0 : n)));
  });

  it('round-trips awkward text', async () => {
    const values = [
      'He said "hi" & left <early>',
      'line\nbreak',
      'carriage\r\nreturn and lone \r one',
      'tab\tinside',
      '  leading and trailing  ',
      'two  inner spaces',
      'Zoë — 日本語 👍',
      "O'Neil; =SUM(A1)",
      '&amp; already escaped &#13; lookalikes',
      ']]> cdata end',
    ];
    const bytes = await encodeTable('xlsx', values.map((value) => ({ value })), cols('value'));
    const { rows: cells } = await readXlsx(bytes);
    expect(cells.slice(1).map((row) => row[0])).toEqual(values);
  });

  it('escapes what XML cannot hold the way SpreadsheetML prescribes', async () => {
    const values = ['bell\u0007 and escape\u001b', 'literal _x000D_ text', 'lone \ud83d surrogate', `edge ${String.fromCharCode(0xffff)}`];
    const bytes = await encodeTable('xlsx', values.map((value) => ({ value })), cols('value'));
    const xml = part(bytes, 'xl/worksheets/sheet1.xml');
    expect(xml).toContain('<t>bell_x0007_ and escape_x001B_</t>');
    expect(xml).toContain('<t>literal _x005F_x000D_ text</t>');
    expect(xml).toContain('<t>lone _xD83D_ surrogate</t>');
    expect(xml).toContain('<t>edge _xFFFF_</t>');
    // No raw control characters reach the XML.
    expect(xml).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
    const { rows: cells } = await readXlsx(bytes);
    expect(cells.slice(1).map((row) => decodeEscapes(row[0] as string))).toEqual(values);
  });

  it('formats the header bold, freezes it, and marks text cells as text', async () => {
    const bytes = await encodeTable('xlsx', [{ id: '007', n: 1 }], cols('id', 'n'));
    const { sheet } = await readXlsx(bytes);
    expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 1, topLeftCell: 'A2' });
    expect(sheet.getCell('A1').font?.bold).toBe(true);
    expect(sheet.getCell('A2').font?.bold).toBeFalsy();
    expect(sheet.getCell('A2').numFmt).toBe('@');
    expect(sheet.getCell('B2').numFmt ?? 'General').toBe('General');
  });

  it('addresses columns beyond Z correctly', async () => {
    const names = Array.from({ length: 705 }, (_, i) => `c${i}`);
    const row = Object.fromEntries(names.map((name, i) => [name, i]));
    const bytes = await encodeTable('xlsx', [row], cols(...names));
    const { sheet } = await readXlsx(bytes);
    for (const [address, value] of Object.entries({ A2: 0, Z2: 25, AA2: 26, AZ2: 51, BA2: 52, ZZ2: 701, AAA2: 702, AAC2: 704 })) {
      expect(sheet.getCell(address).value, address).toBe(value);
    }
  });

  it('writes only a header for a table without rows', async () => {
    const { rows: cells } = await readXlsx(await encodeTable('xlsx', [], cols('a', 'b')));
    expect(cells).toEqual([['a', 'b']]);
  });

  it('accepts a sheet name and rejects ones Excel would refuse', async () => {
    for (const sheetName of ['Cohort & "pilot" <1>', 'wave_x0041_1', "it's — 日本語", 'a'.repeat(31)]) {
      const bytes = await encodeTable('xlsx', [{ a: 1 }], cols('a'), { sheetName });
      expect((await readXlsx(bytes)).sheet.name).toBe(sheetName);
    }
    const refused = ['', 'a'.repeat(32), 'a/b', 'a:b', 'what?', 'x[1]', "'quoted'", 'back\\slash', 'star*', 'tab\there', 'History'];
    for (const sheetName of refused) {
      expect(() => createTableWriter('xlsx', new RecordingSink(), cols('a'), { sheetName }), sheetName).toThrow(
        /Invalid Excel sheet name/,
      );
    }
  });

  it('gives byte-identical files for identical tables', async () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ id: `P${i}`, n: i, t: i % 2 === 0 }));
    const first = await encodeTable('xlsx', rows, cols('id', 'n', 't'));
    await new Promise((resolve) => setTimeout(resolve, 2100)); // ZIP timestamps have 2-second resolution
    const second = await encodeTable('xlsx', rows, cols('id', 'n', 't'));
    expect(second).toEqual(first);
  });

  it('streams a larger sheet in several chunks', async () => {
    const rows = Array.from({ length: 30_000 }, (_, i) => ({ id: `P${String(i).padStart(6, '0')}`, n: i, note: 'x'.repeat(i % 50) }));
    const sink = new RecordingSink();
    const writer = createTableWriter('xlsx', sink, cols('id', 'n', 'note'));
    for (let i = 0; i < rows.length; i += 5000) await writer.write(rows.slice(i, i + 5000));
    await writer.close();
    expect(sink.chunks.length).toBeGreaterThan(5);
    const { rows: cells } = await readXlsx(sink.bytes());
    expect(cells).toHaveLength(30_001);
    expect(cells[30_000]).toEqual(['P029999', 29_999, 'x'.repeat(49)]);
    expect(cells[1]).toEqual(['P000000', 0, null]);
  });

  it('refuses more columns than a sheet has', () => {
    const names = Array.from({ length: 16_385 }, (_, i) => `c${i}`);
    expect(() => createTableWriter('xlsx', new RecordingSink(), cols(...names))).toThrow(
      'Excel sheets hold at most 16,384 columns and this table has 16,385; use Parquet or CSV instead.',
    );
    expect(() => createTableWriter('xlsx', new RecordingSink(), cols(...names.slice(0, 16_384)))).not.toThrow();
  });

  it('refuses a cell longer than Excel allows', async () => {
    const ok = await encodeTable('xlsx', [{ a: 'x'.repeat(32_767) }], cols('a'));
    expect(((await readXlsx(ok)).rows[1]![0] as string).length).toBe(32_767);
    const writer = createTableWriter('xlsx', new RecordingSink(), cols('id', 'a'));
    await expect(writer.write([{ id: 1, a: 'ok' }, { id: 2, a: 'x'.repeat(32_768) }])).rejects.toThrow(
      'Record 2, column "a" has 32,768 characters; an Excel cell holds at most 32,767. Use Parquet, JSON or CSV for this table.',
    );
    const lists = createTableWriter('xlsx', new RecordingSink(), cols('a'));
    await expect(lists.write([{ a: Array.from({ length: 20_000 }, (_, i) => i) }])).rejects.toThrow(/Record 1, column "a" has/);
  });

  it('refuses more rows than a sheet has', async () => {
    const discard: Sink = { write() {} };
    const writer = createTableWriter('xlsx', discard, cols('a'));
    const batch: JsonObject[] = Array.from({ length: 65_536 }, () => ({}));
    for (let written = 0; written < 1_048_575; ) {
      const take = Math.min(batch.length, 1_048_575 - written);
      await writer.write(take === batch.length ? batch : batch.slice(0, take));
      written += take;
    }
    expect(writer.rows).toBe(1_048_575);
    await expect(writer.write([{ a: 1 }])).rejects.toThrow(
      'Excel sheets hold at most 1,048,575 data rows; use Parquet or CSV for larger datasets.',
    );
  });

  it('rejects stray properties and values that are not JSON', async () => {
    const stray = createTableWriter('xlsx', new RecordingSink(), cols('a'));
    await expect(stray.write([{ a: 1, b: 2 }])).rejects.toThrow('Record 1 has a property "b" that is not among the declared columns.');
    const nan = createTableWriter('xlsx', new RecordingSink(), cols('a'));
    await expect(nan.write([{ a: Number.NaN }])).rejects.toThrow('Record 1, column "a": NaN is not a JSON value and cannot be written.');
  });
});
