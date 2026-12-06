/** JSON value types and small helpers shared across the library. */

export type JsonPrimitive = null | boolean | number | string;
export type JsonArray = Json[];
export interface JsonObject {
  [key: string]: Json;
}
export type Json = JsonPrimitive | JsonArray | JsonObject;

/** A JSON Schema node: an object of keywords, or a boolean schema. */
export type SchemaNode = JsonObject | boolean;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The JSON Schema type name of a value (`integer` is reported as `number`). */
export function jsonType(value: Json): 'null' | 'boolean' | 'number' | 'string' | 'array' | 'object' {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const t = typeof value;
  if (t === 'boolean' || t === 'number' || t === 'string') return t;
  return 'object';
}

/**
 * A string that identifies a JSON value: equal values (in the JSON Schema sense, where
 * object key order does not matter and 1 equals 1.0) get equal keys, and values of
 * different types never collide (`1` and `"1"` differ).
 */
export function valueKey(value: Json | undefined): string {
  if (value === undefined) return 'u';
  if (value === null) return 'z';
  switch (typeof value) {
    case 'number':
      return `n${Object.is(value, -0) ? 0 : value}`;
    case 'string':
      return `s${value}`;
    case 'boolean':
      return value ? 't' : 'f';
    default:
      break;
  }
  if (Array.isArray(value)) return `a[${value.map(nestedKey).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `o{${keys.map((k) => `${JSON.stringify(k)}:${nestedKey((value as JsonObject)[k])}`).join(',')}}`;
}

/** Inside a list or an object a string is quoted, so that `["a,sb"]` and `["a", "b"]` get different keys. */
function nestedKey(value: Json | undefined): string {
  return typeof value === 'string' ? JSON.stringify(value) : valueKey(value);
}

/** Deep equality in the JSON Schema sense. */
export function jsonEqual(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return false;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!jsonEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!jsonEqual(a[k], (b as JsonObject)[k])) return false;
  }
  return true;
}

/** Show a JSON value compactly for messages: strings quoted, long values truncated. */
export function show(value: Json | undefined, max = 60): string {
  if (value === undefined) return 'absent';
  const text = JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Escape one reference token of a JSON Pointer (RFC 6901). */
export function pointerToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** Resolve a JSON Pointer (RFC 6901, already URI-decoded) against a document. */
export function resolvePointer(doc: Json, pointer: string): Json | undefined {
  if (pointer === '' || pointer === '#') return doc;
  if (pointer.startsWith('#')) pointer = pointer.slice(1);
  if (!pointer.startsWith('/')) return undefined;
  let node: Json | undefined = doc;
  for (const raw of pointer.slice(1).split('/')) {
    const token = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(node)) {
      if (!/^(0|[1-9][0-9]*)$/.test(token)) return undefined;
      node = node[Number(token)];
    } else if (isObject(node)) {
      if (!Object.prototype.hasOwnProperty.call(node, token)) return undefined;
      node = node[token];
    } else {
      return undefined;
    }
    if (node === undefined) return undefined;
  }
  return node;
}
