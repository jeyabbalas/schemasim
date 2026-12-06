/** Helpers shared by the writer tests: readers that are independent of the code under test. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { afterAll } from 'vitest';
import type { Sink } from '../../src/io/index.js';

export function decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/** A standalone ArrayBuffer holding exactly these bytes. */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export interface Field {
  text: string;
  quoted: boolean;
}

/** A strict RFC 4180 parser that also reports whether each field was quoted. */
export function parseDelimited(text: string, delimiter: ',' | '\t'): Field[][] {
  const rows: Field[][] = [];
  let row: Field[] = [];
  let i = 0;
  while (i < text.length) {
    let value = '';
    let quoted = false;
    if (text[i] === '"') {
      quoted = true;
      i++;
      for (;;) {
        if (i >= text.length) throw new Error('unterminated quoted field');
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            value += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          value += text[i++];
        }
      }
      if (i < text.length && text[i] !== delimiter && text[i] !== '\n') {
        throw new Error(`unexpected character after a closing quote at offset ${i}`);
      }
    } else {
      while (i < text.length && text[i] !== delimiter && text[i] !== '\n') {
        if (text[i] === '"' || text[i] === '\r') throw new Error(`bare ${JSON.stringify(text[i])} in an unquoted field at offset ${i}`);
        value += text[i++];
      }
    }
    row.push({ text: value, quoted });
    if (i >= text.length) throw new Error('the last line is not terminated');
    if (text[i] === '\n') {
      rows.push(row);
      row = [];
    }
    i++;
  }
  if (row.length > 0) throw new Error('the last line is not terminated');
  return rows;
}

/**
 * Cell values of the first worksheet, read by exceljs: `null` for an empty cell, otherwise
 * the number, boolean or string the cell holds. Row 0 is the header.
 */
export async function readXlsx(bytes: Uint8Array): Promise<{ sheet: ExcelJS.Worksheet; rows: unknown[][] }> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(toArrayBuffer(bytes));
  const sheet = workbook.worksheets[0]!;
  const width = sheet.columnCount;
  const rows: unknown[][] = [];
  for (let r = 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const cells: unknown[] = [];
    for (let c = 1; c <= width; c++) cells.push(row.getCell(c).value);
    rows.push(cells);
  }
  return { sheet, rows };
}

/** A sink that records what it is given. */
export class RecordingSink implements Sink {
  chunks: Uint8Array[] = [];
  closed = 0;

  write(chunk: Uint8Array): void {
    this.chunks.push(chunk);
  }

  close(): void {
    this.closed++;
  }

  get byteLength(): number {
    return this.chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  }

  bytes(): Uint8Array {
    const all = new Uint8Array(this.byteLength);
    let offset = 0;
    for (const chunk of this.chunks) {
      all.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return all;
  }
}

/** A fresh temporary directory, removed when the test file finishes. */
export function temporaryDirectory(): string {
  const dir = mkdtempSync(join(tmpdir(), 'schemasim-io-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
