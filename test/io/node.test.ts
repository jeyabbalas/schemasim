import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FORMATS, createTableWriter, encodeTable, fileExtension, type Column } from '../../src/io/index.js';
import { createFileSink } from '../../src/io/node.js';
import type { JsonObject } from '../../src/json.js';
import { temporaryDirectory } from './helpers.js';

const dir = temporaryDirectory();

const columns: Column[] = [
  { name: 'id', type: { type: 'string' } },
  { name: 'n', type: { type: 'int32' } },
  { name: 'tags', type: { type: 'list', items: { type: 'string' } } },
];
const rows: JsonObject[] = Array.from({ length: 5000 }, (_, i) => ({
  id: `P${String(i).padStart(5, '0')}`,
  n: i,
  tags: i % 3 === 0 ? [] : ['a', `tag ${i}`],
}));

describe('createFileSink', () => {
  it('writes the bytes it is given, creating missing directories', async () => {
    const path = join(dir, 'new', 'nested', 'out.bin');
    const sink = createFileSink(path);
    await sink.write(new Uint8Array([1, 2, 3]));
    await sink.write(new Uint8Array(0));
    await sink.write(new Uint8Array([4]));
    await sink.close?.();
    expect(Array.from(readFileSync(path))).toEqual([1, 2, 3, 4]);
  });

  it('replaces an existing file', async () => {
    const path = join(dir, 'replace.txt');
    writeFileSync(path, 'a much longer earlier content');
    const sink = createFileSink(path);
    await sink.write(new TextEncoder().encode('new'));
    await sink.close?.();
    expect(readFileSync(path, 'utf8')).toBe('new');
  });

  it('creates an empty file when nothing is written', async () => {
    const path = join(dir, 'empty.bin');
    await createFileSink(path).close?.();
    expect(statSync(path).size).toBe(0);
  });

  it('applies back-pressure: write returns a promise once the stream buffer is full', async () => {
    const path = join(dir, 'pressure.bin');
    const sink = createFileSink(path);
    const chunk = new Uint8Array(1 << 20).fill(7);
    let waited = 0;
    for (let i = 0; i < 24; i++) {
      const pending = sink.write(chunk);
      if (pending !== undefined) {
        waited++;
        await pending;
      }
    }
    await sink.close?.();
    expect(waited).toBeGreaterThan(0);
    expect(statSync(path).size).toBe(24 << 20);
  });

  it('reports a file that cannot be written', async () => {
    const blocked = join(dir, 'is-a-directory');
    mkdirSync(blocked);
    const sink = createFileSink(blocked);
    const outcome = (async () => {
      await sink.write(new Uint8Array([1]));
      await sink.close?.();
    })();
    await expect(outcome).rejects.toThrow(/EISDIR|EPERM|EACCES/);
    // A parent that is a file fails straight away.
    const file = join(dir, 'plain-file');
    writeFileSync(file, 'x');
    expect(() => createFileSink(join(file, 'child.csv'))).toThrow();
  });

  for (const format of FORMATS) {
    it(`gives the same ${format} file as encoding in memory`, async () => {
      const path = join(dir, 'formats', `table${fileExtension(format)}`);
      const writer = createTableWriter(format, createFileSink(path), columns, { rowGroupSize: 1500 });
      for (let i = 0; i < rows.length; i += 800) await writer.write(rows.slice(i, i + 800));
      await writer.close();
      const expected = await encodeTable(format, rows, columns, { rowGroupSize: 1500 });
      expect(new Uint8Array(readFileSync(path))).toEqual(expected);
    });
  }

  it('closes the file even when the table could not be written', async () => {
    const path = join(dir, 'failed.csv');
    const writer = createTableWriter('csv', createFileSink(path), columns);
    await expect(writer.write([{ id: 'P1', surprise: 1 }])).rejects.toThrow(/not among the declared columns/);
    await expect(writer.close()).rejects.toThrow(/not among the declared columns/);
    expect(existsSync(path)).toBe(true);
  });
});
