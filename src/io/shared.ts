/** Plumbing shared by the format writers: sinks, buffering, call ordering, error text. */

import type { Json, JsonObject } from '../json.js';
import type { Column, Sink, TableWriter } from './types.js';

/** A sink that keeps everything in memory; `bytes()` returns the whole file. */
export class MemorySink implements Sink {
  private chunks: Uint8Array[] = [];
  private length = 0;

  write(chunk: Uint8Array): void {
    this.chunks.push(chunk);
    this.length += chunk.byteLength;
  }

  /** Everything written so far, as one array. */
  bytes(): Uint8Array {
    if (this.chunks.length === 1) return this.chunks[0]!;
    const all = new Uint8Array(this.length);
    let offset = 0;
    for (const chunk of this.chunks) {
      all.set(chunk, offset);
      offset += chunk.byteLength;
    }
    this.chunks = [all];
    return all;
  }
}

const encoder = new TextEncoder();

/** Characters buffered before a text chunk is handed to the sink. */
const TEXT_CHUNK = 1 << 18;

/**
 * Collects text and hands it to a sink as UTF-8 chunks of roughly {@link TEXT_CHUNK}
 * characters, so neither a giant string nor a flood of tiny writes is ever produced.
 */
export class TextBuffer {
  private text = '';

  constructor(private readonly sink: Sink) {}

  push(text: string): void {
    this.text += text;
  }

  /** True when enough text has accumulated to be worth a write. */
  get full(): boolean {
    return this.text.length >= TEXT_CHUNK;
  }

  /** Hand the buffered text to the sink. Returns the sink's promise, if it gave one. */
  flush(): void | Promise<void> {
    if (this.text === '') return;
    const bytes = encoder.encode(this.text);
    this.text = '';
    return this.sink.write(bytes);
  }
}

/**
 * The behaviour every writer shares: calls run strictly one after another even if the
 * caller does not await them, the first failure poisons the writer (a half-written file
 * must not be continued), and `close()` always releases the sink.
 */
export abstract class BaseWriter implements TableWriter {
  rows = 0;
  private tail: Promise<void> = Promise.resolve();
  private closed = false;
  private failed = false;
  private failure: unknown;

  protected constructor(protected readonly sink: Sink) {}

  write(rows: readonly JsonObject[]): Promise<void> {
    return this.enqueue(() => {
      if (this.failed) throw this.failure;
      if (this.closed) throw new Error('Cannot write: this writer is already closed.');
      return this.append(rows);
    });
  }

  close(): Promise<void> {
    return this.enqueue(async () => {
      if (this.closed) {
        if (this.failed) throw this.failure;
        return;
      }
      this.closed = true;
      try {
        if (!this.failed) await this.finish();
      } catch (error) {
        this.fail(error);
      }
      try {
        await this.sink.close?.();
      } catch (error) {
        this.fail(error);
      }
      if (this.failed) throw this.failure;
    });
  }

  /** Encode rows and pass full buffers to the sink. */
  protected abstract append(rows: readonly JsonObject[]): void | Promise<void>;
  /** Write whatever ends the file and flush every buffer. */
  protected abstract finish(): void | Promise<void>;

  private fail(error: unknown): void {
    if (!this.failed) {
      this.failed = true;
      this.failure = error;
    }
  }

  private enqueue(task: () => void | Promise<void>): Promise<void> {
    const run = this.tail.then(task);
    this.tail = run.catch((error: unknown) => this.fail(error));
    return run;
  }
}

/**
 * Whether every plain object already has a member of this name (`constructor`,
 * `toString`, `__proto__`, …). Reading such a property from a record that does not carry
 * it would return the inherited member instead of `undefined`, so those reads go through
 * {@link ownValue}.
 */
export function isInheritedName(name: string): boolean {
  return name in Object.prototype;
}

/** A record's own value for a property; `undefined` when the record itself does not have it. */
export function ownValue(record: { readonly [key: string]: Json | undefined }, name: string): Json | undefined {
  return Object.prototype.hasOwnProperty.call(record, name) ? record[name] : undefined;
}

/** Column names and their positions, checked for duplicates once. */
export class ColumnNames {
  readonly names: readonly string[];
  /** For each column, whether its name must be read with {@link ownValue}. */
  readonly inherited: readonly boolean[];
  private readonly positions = new Map<string, number>();

  constructor(columns: readonly Column[]) {
    this.names = columns.map((column) => column.name);
    this.inherited = this.names.map(isInheritedName);
    this.names.forEach((name, position) => {
      if (this.positions.has(name)) throw new Error(`Duplicate column name ${JSON.stringify(name)}.`);
      this.positions.set(name, position);
    });
  }

  /** The position of a column, or `undefined` for a name that is not a column. */
  position(name: string): number | undefined {
    return this.positions.get(name);
  }

  /**
   * Fail if a record has a property that is not a column: a table format has nowhere to
   * put it, and dropping it silently would lose data.
   */
  rejectExtraKeys(row: JsonObject, rowNumber: number): void {
    for (const key of Object.keys(row)) {
      if (!this.positions.has(key) && row[key] !== undefined) {
        throw new Error(
          `Record ${rowNumber} has a property ${JSON.stringify(key)} that is not among the declared columns.`,
        );
      }
    }
  }
}

/** A value shown in an error message: JSON text, shortened. */
export function preview(value: unknown): string {
  let text: string | undefined;
  if (typeof value === 'bigint') text = `${value}n`;
  else if (typeof value === 'number' || typeof value === 'undefined') text = String(value);
  else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = undefined;
    }
  }
  if (text === undefined) text = String(value);
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/** The JSON type of a value, for error messages (`integer` where it applies). */
export function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/** Narrowing helper: a non-null, non-array object. */
export function isRecord(value: unknown): value is Record<string, Json | undefined> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
