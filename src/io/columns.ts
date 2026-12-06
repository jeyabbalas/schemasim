/**
 * Column types inferred from the records themselves, for tables that come without a
 * schema-derived column list. Schema-derived columns are always preferable: inference
 * only sees the rows it is given.
 */

import type { Json, JsonObject } from '../json.js';
import type { Column, ColumnType } from './types.js';

/** A struct that keeps growing new fields is really a lookup (map); past this size it is stored as JSON. */
const MAX_STRUCT_FIELDS = 256;

/** What has been seen at one position so far. It only ever widens. */
type Seen =
  | { kind: 'none' | 'boolean' | 'int32' | 'int64' | 'double' | 'string' | 'json' }
  | { kind: 'list'; items: Seen }
  | { kind: 'struct'; fields: Map<string, Seen> };

const NONE: Seen = { kind: 'none' };
const MIXED: Seen = { kind: 'json' };
const NUMERIC_RANK = { int32: 0, int64: 1, double: 2 } as const;
type NumericKind = keyof typeof NUMERIC_RANK;

function numericKind(value: number): NumericKind {
  if (!Number.isSafeInteger(value)) return 'double';
  return value >= -2_147_483_648 && value <= 2_147_483_647 ? 'int32' : 'int64';
}

function isNumeric(kind: Seen['kind']): kind is NumericKind {
  return kind === 'int32' || kind === 'int64' || kind === 'double';
}

/** Widen what was seen so that it also covers `value`. */
function observe(seen: Seen, value: Json | undefined): Seen {
  if (value === null || value === undefined || seen.kind === 'json') return seen;
  switch (typeof value) {
    case 'boolean':
      return seen.kind === 'none' || seen.kind === 'boolean' ? { kind: 'boolean' } : MIXED;
    case 'string':
      return seen.kind === 'none' || seen.kind === 'string' ? { kind: 'string' } : MIXED;
    case 'number': {
      const kind = numericKind(value);
      if (seen.kind === 'none') return { kind };
      if (!isNumeric(seen.kind)) return MIXED;
      return NUMERIC_RANK[kind] > NUMERIC_RANK[seen.kind] ? { kind } : seen;
    }
    default:
      break;
  }
  if (Array.isArray(value)) {
    const list = seen.kind === 'none' ? { kind: 'list' as const, items: NONE } : seen;
    if (list.kind !== 'list') return MIXED;
    for (const item of value) list.items = observe(list.items, item);
    return list;
  }
  const struct = seen.kind === 'none' ? { kind: 'struct' as const, fields: new Map<string, Seen>() } : seen;
  if (struct.kind !== 'struct') return MIXED;
  const object = value as JsonObject;
  for (const key of Object.keys(object)) {
    struct.fields.set(key, observe(struct.fields.get(key) ?? NONE, object[key]));
  }
  return struct.fields.size > MAX_STRUCT_FIELDS ? MIXED : struct;
}

function columnType(seen: Seen): ColumnType {
  switch (seen.kind) {
    // Nothing but nulls: any type would do; text is the least surprising.
    case 'none':
      return { type: 'string' };
    case 'list':
      return { type: 'list', items: columnType(seen.items) };
    case 'struct':
      if (seen.fields.size === 0) return { type: 'json' };
      return { type: 'struct', fields: [...seen.fields].map(([name, field]) => ({ name, type: columnType(field) })) };
    default:
      return { type: seen.kind };
  }
}

/**
 * Infer columns from records: one column per key, in order of first appearance, typed by
 * the values found in all the rows given. Integers become `int32` or `int64`, any
 * fraction makes the column `double`, arrays become lists and objects structs
 * (recursively), and a position whose values disagree in kind becomes `json`.
 */
export function inferColumns(rows: readonly JsonObject[]): Column[] {
  const seen = new Map<string, Seen>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      seen.set(key, observe(seen.get(key) ?? NONE, row[key]));
    }
  }
  return [...seen].map(([name, kind]) => ({ name, type: columnType(kind) }));
}
