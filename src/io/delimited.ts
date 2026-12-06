/**
 * CSV and TSV writers (RFC 4180 quoting, UTF-8, `\n` line endings, no byte-order mark).
 *
 * Each cell holds the JSON value it spells: numbers as JSON writes them, `true`/`false`,
 * strings as they are, arrays and objects as compact JSON text. `null` and an absent
 * property are both an empty cell — the "an empty cell is a missing value" convention that
 * schema-aware readers such as QuaC apply. An empty string is written as `""` so that
 * readers which honour quoting can still tell it from an empty cell.
 */

import type { JsonObject } from '../json.js';
import { BaseWriter, ColumnNames, TextBuffer, ownValue, preview } from './shared.js';
import type { Column, Sink, TableWriter } from './types.js';

class DelimitedWriter extends BaseWriter {
  private readonly out: TextBuffer;
  private readonly columns: ColumnNames;
  /** Matches a field that must be quoted. */
  private readonly needsQuotes: RegExp;

  constructor(
    sink: Sink,
    columns: readonly Column[],
    private readonly delimiter: ',' | '\t',
  ) {
    super(sink);
    this.out = new TextBuffer(sink);
    this.columns = new ColumnNames(columns);
    // The delimiter, a quote, a line break, or white space at either end (which many
    // readers would otherwise trim away).
    this.needsQuotes = delimiter === ',' ? /[",\r\n]|^[ \t]|[ \t]$/ : /["\t\r\n]|^ | $/;
    this.out.push(`${this.line(this.columns.names.map((name) => this.text(name)))}\n`);
  }

  protected async append(rows: readonly JsonObject[]): Promise<void> {
    const { out, delimiter } = this;
    const { names, inherited } = this.columns;
    const width = names.length;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      let line = '';
      let present = 0;
      for (let c = 0; c < width; c++) {
        if (c > 0) line += delimiter;
        const value = inherited[c] ? ownValue(row, names[c]!) : row[names[c]!];
        if (value === undefined) continue;
        present++;
        if (value === null) continue;
        switch (typeof value) {
          case 'string':
            line += this.text(value);
            break;
          case 'number':
            if (!Number.isFinite(value)) throw this.unwritable(names[c]!, value);
            line += String(value);
            break;
          case 'boolean':
            line += value ? 'true' : 'false';
            break;
          case 'object':
            line += this.text(JSON.stringify(value));
            break;
          default:
            throw this.unwritable(names[c]!, value);
        }
      }
      if (present !== Object.keys(row).length) this.columns.rejectExtraKeys(row, this.rows + 1);
      out.push(`${this.terminated(line)}\n`);
      this.rows++;
      if (out.full) {
        const pending = out.flush();
        if (pending !== undefined) await pending;
      }
    }
  }

  protected finish(): void | Promise<void> {
    return this.out.flush();
  }

  /** A string as one field: quoted when it has to be, `""` when empty. */
  private text(value: string): string {
    if (value === '') return '""';
    return this.needsQuotes.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  }

  private line(fields: readonly string[]): string {
    return this.terminated(fields.join(this.delimiter));
  }

  /**
   * A record that would be written as a completely empty line (a single empty column) is
   * written as `""` instead, so that readers do not mistake it for a blank line and skip
   * it — the same convention Python's csv module follows.
   */
  private terminated(line: string): string {
    return line === '' ? '""' : line;
  }

  private unwritable(column: string, value: unknown): TypeError {
    return new TypeError(
      `Record ${this.rows + 1}, column ${JSON.stringify(column)}: ${preview(value)} is not a JSON value and cannot be written.`,
    );
  }
}

/** A writer for comma-separated values. */
export function createCsvWriter(sink: Sink, columns: readonly Column[]): TableWriter {
  return new DelimitedWriter(sink, columns, ',');
}

/** A writer for tab-separated values. */
export function createTsvWriter(sink: Sink, columns: readonly Column[]): TableWriter {
  return new DelimitedWriter(sink, columns, '\t');
}
