/**
 * JSON and NDJSON writers.
 *
 * JSON output is a single array with one compact record per line:
 *
 *     [
 *     {"id":"P0001","age":61},
 *     {"id":"P0002","age":58}
 *     ]
 *
 * so even very large files can be streamed, diffed and inspected with line tools. NDJSON
 * is the same without the brackets and commas. Records are written exactly as given:
 * an absent key stays absent and `null` stays `null`.
 */

import type { Json, JsonObject } from '../json.js';
import { BaseWriter, ColumnNames, TextBuffer } from './shared.js';
import type { Column, Sink, TableWriter, WriterOptions } from './types.js';

class JsonWriter extends BaseWriter {
  private readonly out: TextBuffer;
  private readonly columns: ColumnNames;
  /** `"name":` for every column, ready to concatenate. */
  private readonly keyText: readonly string[];
  private readonly indent: number;
  private readonly pad: string;

  constructor(
    sink: Sink,
    columns: readonly Column[],
    options: WriterOptions,
    private readonly lines: boolean,
  ) {
    super(sink);
    this.out = new TextBuffer(sink);
    this.columns = new ColumnNames(columns);
    const indent = lines ? 0 : (options.indent ?? 0);
    if (!Number.isInteger(indent) || indent < 0 || indent > 10) {
      throw new RangeError(`indent must be an integer between 0 and 10, got ${indent}.`);
    }
    this.indent = indent;
    this.pad = ' '.repeat(indent);
    this.keyText = this.columns.names.map((name) => `${JSON.stringify(name)}:${indent > 0 ? ' ' : ''}`);
  }

  protected async append(rows: readonly JsonObject[]): Promise<void> {
    const { out, lines } = this;
    for (let i = 0; i < rows.length; i++) {
      let text: string;
      try {
        text = this.encode(rows[i]!);
      } catch (error) {
        // JSON.stringify refuses BigInt values and circular structures.
        const reason = error instanceof Error ? error.message : String(error);
        throw new TypeError(`Record ${this.rows + 1} cannot be written as JSON: ${reason}`, { cause: error });
      }
      if (lines) out.push(`${text}\n`);
      else out.push(`${this.rows === 0 ? '[\n' : ',\n'}${text}`);
      this.rows++;
      if (out.full) {
        const pending = out.flush();
        if (pending !== undefined) await pending;
      }
    }
  }

  protected finish(): void | Promise<void> {
    if (!this.lines) this.out.push(this.rows === 0 ? '[]\n' : '\n]\n');
    return this.out.flush();
  }

  /**
   * One record as JSON text with its keys in column order, then any other keys.
   * Records normally arrive in that order already, which `JSON.stringify` preserves; the
   * text is assembled key by key only when it does not (including integer-like keys,
   * which JavaScript always enumerates first, in numeric order).
   */
  private encode(row: JsonObject): string {
    const { indent, pad } = this;
    if (this.inColumnOrder(row)) {
      if (indent === 0) return JSON.stringify(row);
      return pad + JSON.stringify(row, null, indent).replace(/\n/g, `\n${pad}`);
    }
    const members: string[] = [];
    const add = (keyText: string, value: Json | undefined): void => {
      const text = indent === 0 ? JSON.stringify(value) : JSON.stringify(value, null, indent);
      // Like JSON.stringify, leave out what JSON cannot express (undefined).
      if (text === undefined) return;
      members.push(keyText + (indent === 0 ? text : text.replace(/\n/g, `\n${pad}${pad}`)));
    };
    const { names } = this.columns;
    for (let c = 0; c < names.length; c++) {
      const name = names[c]!;
      if (Object.prototype.hasOwnProperty.call(row, name)) add(this.keyText[c]!, row[name]);
    }
    for (const key of Object.keys(row)) {
      if (this.columns.position(key) === undefined) {
        add(`${JSON.stringify(key)}:${indent > 0 ? ' ' : ''}`, row[key]);
      }
    }
    if (indent === 0) return `{${members.join(',')}}`;
    if (members.length === 0) return `${pad}{}`;
    return `${pad}{\n${pad}${pad}${members.join(`,\n${pad}${pad}`)}\n${pad}}`;
  }

  /** True when the record's own key order is: columns in declared order, then extras. */
  private inColumnOrder(row: JsonObject): boolean {
    let last = -1;
    let extras = false;
    for (const key of Object.keys(row)) {
      const position = this.columns.position(key);
      if (position === undefined) {
        extras = true;
      } else {
        if (extras || position < last) return false;
        last = position;
      }
    }
    return true;
  }
}

/** A writer for one JSON array of records. */
export function createJsonWriter(sink: Sink, columns: readonly Column[], options: WriterOptions = {}): TableWriter {
  return new JsonWriter(sink, columns, options, false);
}

/** A writer for newline-delimited JSON: one compact record per line. */
export function createNdjsonWriter(sink: Sink, columns: readonly Column[], options: WriterOptions = {}): TableWriter {
  return new JsonWriter(sink, columns, options, true);
}
