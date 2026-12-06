/** Reading schema packages from disk (Node.js only). */
import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SchemaSimError } from '../errors.js';
import { isObject, type Json, type SchemaNode } from '../json.js';
import type { SchemaDocument } from '../schema/resolve.js';

const SKIP_DIRECTORIES = new Set(['node_modules', 'dist', 'build', 'toy-data', 'tools', 'assets']);
const SCHEMA_HINTS = ['$schema', '$id', '$defs', 'definitions', 'properties', 'allOf', 'anyOf', 'oneOf', 'items'];

/** Does a parsed JSON file look like a JSON Schema (rather than data or configuration)? */
export function looksLikeSchema(value: unknown): value is SchemaNode {
  if (!isObject(value)) return false;
  if (typeof value.$schema === 'string') return /json-schema\.org|\/schema/i.test(value.$schema);
  return SCHEMA_HINTS.some((key) => key in value);
}

async function walk(directory: string, out: string[], depth: number): Promise<void> {
  if (depth > 12) return;
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRECTORIES.has(entry.name)) await walk(path, out, depth + 1);
    } else if (entry.isFile() && extname(entry.name).toLowerCase() === '.json') {
      out.push(path);
    }
  }
}

async function readJson(path: string): Promise<Json> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    throw new SchemaSimError('io', `Cannot read ${path}: ${(error as Error).message}`);
  }
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as Json;
  } catch (error) {
    throw new SchemaSimError('schema', `${path} is not valid JSON: ${(error as Error).message}`);
  }
}

/** `$ref` targets mentioned in a schema document (data keywords and annotations are not searched). */
function collectRefs(node: unknown, out: Set<string>, depth = 0): Set<string> {
  if (depth > 200 || node === null || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, out, depth + 1);
    return out;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === '$ref' && typeof value === 'string') out.add(value);
    else if (key === 'const' || key === 'enum' || key === 'examples' || key === 'default' || key.startsWith('x-')) continue;
    else collectRefs(value, out, depth + 1);
  }
  return out;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Load a schema package: a directory (every JSON Schema file below it), or a single schema
 * file together with the files it refers to, directly or indirectly. References that are not
 * relative file paths (they resolve by `$id`) make the loader also read the schema files
 * around the named one, up to two directory levels above it.
 */
export async function loadSchemas(path: string): Promise<SchemaDocument[]> {
  const absolute = resolve(path);
  let info;
  try {
    info = await stat(absolute);
  } catch {
    throw new SchemaSimError('io', `No such file or directory: ${path}`);
  }
  const documents: SchemaDocument[] = [];
  if (info.isDirectory()) {
    const files: string[] = [];
    await walk(absolute, files, 0);
    for (const file of files) {
      const value = await readJson(file);
      if (looksLikeSchema(value)) documents.push({ uri: pathToFileURL(file).href, schema: value });
    }
    if (documents.length === 0) throw new SchemaSimError('schema', `No JSON Schema files found in ${path}.`);
    return documents;
  }

  const loaded = new Map<string, Json>();
  const queue = [absolute];
  let lookAround = false;
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (loaded.has(file)) continue;
    const value = await readJson(file);
    if (!looksLikeSchema(value)) {
      if (file === absolute) throw new SchemaSimError('schema', `${path} does not look like a JSON Schema.`);
      continue;
    }
    loaded.set(file, value);
    for (const ref of collectRefs(value, new Set())) {
      const target = ref.split('#')[0]!;
      if (target === '') continue;
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
        lookAround = true; // an absolute URI: found by $id, if at all
        continue;
      }
      const candidate = resolve(dirname(file), decodeURIComponent(target));
      if (await isFile(candidate)) queue.push(candidate);
      else lookAround = true;
    }
  }
  if (lookAround) {
    const files: string[] = [];
    await walk(resolve(absolute, '..', '..', '..'), files, 0);
    if (files.length > 5000) {
      files.length = 0;
      await walk(dirname(absolute), files, 0);
    }
    for (const file of files) {
      if (loaded.has(file)) continue;
      const value = await readJson(file).catch(() => undefined);
      if (value !== undefined && looksLikeSchema(value)) loaded.set(file, value);
    }
  }
  // The file that was named is the one to simulate: it goes first.
  for (const [file, value] of loaded) documents.push({ uri: pathToFileURL(file).href, schema: value as SchemaNode });
  return documents;
}
