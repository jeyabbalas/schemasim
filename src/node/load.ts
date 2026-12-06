/** Reading schema packages from disk (Node.js only). */
import { readFileSync } from 'node:fs';
import { open, readFile, readdir, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SchemaSimError } from '../errors.js';
import { isObject, type Json, type SchemaNode } from '../json.js';
import { PackageSorter, idsOf, looksLikeSchema, type IgnoredFile, type PackageFile, type SchemaPackage } from '../schema/package.js';
import { SchemaSet, type SchemaDocument } from '../schema/resolve.js';

export { looksLikeSchema };

/** Directories that never hold the schemas of a package: what was installed or built from something else. */
const SKIP_DIRECTORIES = new Set(['node_modules', 'dist', 'build', '__pycache__']);
/** No schema file is this large; a JSON file that is holds data. */
const MAX_SCHEMA_BYTES = 64 * 1024 * 1024;
/**
 * How far the search goes for a file that a reference names by its `$id`, around what was asked
 * for: so many directories entered, so many JSON files opened, so many bytes read, and no file
 * larger than a part of a schema package is.
 */
const AROUND = { directories: 4000, files: 4000, bytes: 256 * 1024 * 1024, fileBytes: 8 * 1024 * 1024 };

type Entry = { name: string; isDirectory(): boolean; isFile(): boolean };
const byName = (a: Entry, b: Entry): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const isJsonName = (name: string): boolean => extname(name).toLowerCase() === '.json';

/** The `.json` files below a directory, in a fixed order. Hidden entries are left alone. */
async function walk(directory: string, out: string[], depth = 0): Promise<void> {
  if (depth > 12) return;
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    // The directory that was named must be readable; one further down that is not is passed over.
    if (depth === 0) throw new SchemaSimError('io', `Cannot read ${directory}: ${(error as Error).message}`);
    return;
  }
  entries.sort(byName);
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRECTORIES.has(entry.name)) await walk(path, out, depth + 1);
    } else if (entry.isFile() && isJsonName(entry.name)) {
      out.push(path);
    }
  }
}

/**
 * The `.json` files below a directory, the nearest first: level by level, so that a large
 * directory further down does not keep the search from the files next to it. `skip` names the
 * directories that were searched already. The search stops where the budget ends.
 */
async function near(top: string, skip: ReadonlySet<string>, budget: { directories: number }): Promise<string[]> {
  const out: string[] = [];
  let level = [top];
  for (let depth = 0; depth <= 12 && level.length > 0; depth++) {
    const next: string[] = [];
    for (const directory of level) {
      if (budget.directories-- <= 0) return out;
      let entries;
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort(byName);
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const path = join(directory, entry.name);
        if (entry.isDirectory()) {
          if (!SKIP_DIRECTORIES.has(entry.name) && !skip.has(path)) next.push(path);
        } else if (entry.isFile() && isJsonName(entry.name)) {
          out.push(path);
        }
      }
    }
    level = next;
  }
  return out;
}

/**
 * What a JSON file starts with, without reading it whole: `[` opens a list (data, however large),
 * `{` an object. Nothing is returned for a file that cannot be read or holds neither.
 */
async function opensWith(path: string): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, 'r');
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096), 0, 4096, 0);
    const start = buffer.toString('utf8', 0, bytesRead).replace(/^﻿/, '').trimStart();
    return start === '' ? undefined : start[0];
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

/** One JSON file of a folder, as the sorter takes it. Data is never read in: its first character tells. */
async function fileOf(path: string): Promise<PackageFile> {
  const uri = pathToFileURL(path).href;
  const first = await opensWith(path);
  if (first === '[') return { uri, schema: [] };
  try {
    const { size } = await stat(path);
    if (size > MAX_SCHEMA_BYTES) return { uri, error: `${Math.round(size / 1024 / 1024)} MB is more than any schema file takes` };
    return { uri, text: await readFile(path, 'utf8') };
  } catch (error) {
    return { uri, error: (error as Error).message };
  }
}

const parseJson = (text: string): Json => JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as Json;

async function readJson(path: string): Promise<Json> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    throw new SchemaSimError('io', `Cannot read ${path}: ${(error as Error).message}`);
  }
  try {
    return parseJson(text);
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

/** A reference that is an address of its own (`https://…`, `urn:…`) rather than a path. */
const ABSOLUTE = /^[a-z][a-z0-9+.-]*:/i;

/** A path as written in a reference, with its percent-escapes undone where they are sound. */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** The path of a document that was read from disk. */
function pathOf(uri: string): string {
  try {
    return fileURLToPath(uri);
  } catch {
    return uri;
  }
}

/** The path segments of an address, as they read, for comparing how paths end. */
function segmentsOf(address: string): string[] {
  let path = address.split('#')[0]!.split('?')[0]!;
  try {
    path = new URL(address).pathname;
  } catch {
    // not an address: its own text is the path
  }
  return path.split('/').filter((segment) => segment !== '').map(decoded);
}

/** The folders and the name of a file on disk. A folder may be called anything: "wave #2", "really?". */
function segmentsOfFile(file: string): string[] {
  return file.split(/[\\/]/).filter((segment) => segment !== '');
}

/** How many segments two paths have in common at their ends. */
function sameEnding(a: readonly string[], b: readonly string[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

/**
 * Add what the loaded schema files refer to and that is not loaded yet: the files at the paths
 * their references give, then, for the references that are still open, the files near by that
 * answer to them by `$id`. Nothing else is added: other tables kept in the same place are none
 * of the business of the files that were asked for.
 *
 * `origin` is the directory to search from; when everything below it is loaded already
 * (`originIsLoaded`), the search starts one level up. With `bySuffix`, a reference that no `$id`
 * answers is given the one file near by whose path ends like it, as a last resort.
 */
async function complete(loaded: Map<string, SchemaNode>, origin: string, originIsLoaded: boolean, bySuffix: boolean): Promise<void> {
  // By path. A file that a schema refers to is read whatever it looks like.
  const byPath = async (from: readonly string[]): Promise<void> => {
    const queue = [...from];
    while (queue.length > 0) {
      const file = queue.shift()!;
      for (const ref of collectRefs(loaded.get(file), new Set())) {
        const target = ref.split('#')[0]!;
        if (target === '' || ABSOLUTE.test(target)) continue;
        const candidate = resolve(dirname(file), decoded(target));
        if (loaded.has(candidate) || !(await isFile(candidate))) continue;
        const value = await readJson(candidate);
        if (!isObject(value) && typeof value !== 'boolean') continue;
        loaded.set(candidate, value);
        queue.push(candidate);
      }
    }
  };
  await byPath([...loaded.keys()]);

  // The references that nothing answers, each with the address it asks for. With `exact`, those
  // too that only a file whose name happens to fit answers: the file that is meant may lie near by.
  const open = (exact: boolean): string[] => {
    try {
      const set = new SchemaSet([...loaded].map(([file, schema]) => ({ uri: pathToFileURL(file).href, schema })));
      const targets = new Set<string>();
      for (const { ref, base, missing } of set.unresolvedRefs({ exact })) {
        // A pointer that leads nowhere in a file that is here is a mistake in the pointer: no other file helps.
        if (missing !== 'document') continue;
        const plain = ref.split('#')[0]!;
        if (plain === '') continue;
        try {
          targets.add(new URL(plain, base).href.split('#')[0]!);
        } catch {
          // not an address
        }
      }
      return [...targets];
    } catch {
      return [];
    }
  };
  let unresolved = open(true);
  if (unresolved.length === 0) return;

  /** Read a file that a reference asks for; what it refers to by path comes with it. */
  const take = async (file: string): Promise<boolean> => {
    let value: Json;
    try {
      value = await readJson(file);
    } catch {
      return false;
    }
    if (!isObject(value) && typeof value !== 'boolean') return false;
    loaded.set(file, value);
    await byPath([file]);
    return true;
  };

  // By `$id`: the directory itself first, then one and two levels up, as far as it takes. The
  // files are not kept: what they declare as their address is, and the one that is asked for is
  // read again.
  const byId = new Map<string, string[]>();
  const around: string[] = [];
  const budget = { directories: AROUND.directories, files: AROUND.files, bytes: AROUND.bytes };
  const walked = new Set<string>();
  let ring = origin;
  if (originIsLoaded) {
    // Everything below the directory that was named has been read already.
    walked.add(origin);
    ring = dirname(origin);
  }
  for (let level = originIsLoaded ? 1 : 0; level < 3 && unresolved.length > 0 && budget.directories > 0 && !walked.has(ring); level++) {
    const files = await near(ring, walked, budget);
    walked.add(ring);
    for (const file of files) {
      if (loaded.has(file)) continue;
      around.push(file);
      if (budget.files <= 0 || budget.bytes <= 0) continue;
      // Opening a file counts, whatever it turns out to hold.
      budget.files--;
      if ((await opensWith(file)) !== '{') continue;
      try {
        const { size } = await stat(file);
        if (size > AROUND.fileBytes) continue;
        budget.bytes -= size;
        const text = await readFile(file, 'utf8');
        // Parsing is the costly part, and most JSON that lies around declares no address.
        if (!text.includes('$id')) continue;
        for (const id of idsOf(parseJson(text), pathToFileURL(file).href)) byId.set(id, [...(byId.get(id) ?? []), file]);
      } catch {
        continue;
      }
    }
    // Take what the open references name, and what those refer to in turn.
    for (let round = 0; round < 64 && unresolved.length > 0; round++) {
      let taken = false;
      for (const target of unresolved) {
        const declaring = (byId.get(target) ?? []).filter((file) => !loaded.has(file));
        if (declaring.length === 0) continue;
        // Of several copies, the one whose place fits the address best; then the nearest, which came first.
        const want = segmentsOf(target);
        const best = declaring.reduce((a, b) => (sameEnding(segmentsOfFile(b), want) > sameEnding(segmentsOfFile(a), want) ? b : a));
        if (await take(best)) taken = true;
      }
      if (!taken) break;
      unresolved = open(true);
    }
    const parent = dirname(ring);
    if (parent === ring) break;
    ring = parent;
  }

  // Last resort, for a schema file that was named by itself: the one file near by whose path ends
  // like the reference. The schema set then matches the two by that ending, and says so.
  if (!bySuffix) return;
  for (let round = 0; round < 64; round++) {
    let taken = false;
    for (const target of open(false)) {
      const want = segmentsOf(target);
      let best: string | undefined;
      let length = 0;
      let ties = 0;
      for (const file of around) {
        if (loaded.has(file)) continue;
        const n = sameEnding(segmentsOfFile(file), want);
        if (n > length) {
          best = file;
          length = n;
          ties = 1;
        } else if (n === length && n > 0) {
          ties++;
        }
      }
      if (best !== undefined && ties === 1 && (await opensWith(best)) !== '[' && (await take(best))) taken = true;
    }
    if (!taken) break;
  }
}

/**
 * Load a schema package from disk and say what was found: the schema documents, the tables they
 * describe, and the JSON files that were left out.
 *
 * Given a **directory**, every JSON Schema file below it is read, however much else the directory
 * holds: toy data, project state, web pages and scripts are passed over, so the whole output of
 * schemify, a repository or a workspace can be named. Given a **file**, that schema is read
 * together with the files it refers to, directly or indirectly, and comes first: among the
 * documents, and among the `roots` when it describes a table or a record.
 *
 * Either way, a reference that leads out of what was named is followed: to the file at the path
 * it gives, or, when it is an address, to the schema file near by (up to two directory levels
 * above) that answers to it by `$id`.
 */
export async function loadSchemaPackage(path: string): Promise<SchemaPackage> {
  const absolute = resolve(path);
  let info;
  try {
    info = await stat(absolute);
  } catch {
    throw new SchemaSimError('io', `No such file or directory: ${path}`);
  }
  const loaded = new Map<string, SchemaNode>();
  let ignored: IgnoredFile[] = [];
  let specs: SchemaPackage['specs'] = [];
  if (info.isDirectory()) {
    const paths: string[] = [];
    await walk(absolute, paths);
    // One file at a time: what is no schema is not kept, however much of it there is.
    const sorter = new PackageSorter((uri) => parseJson(readFileSync(pathOf(uri), 'utf8')));
    for (const file of paths) sorter.add(await fileOf(file));
    const sorted = sorter.finish();
    // A schema file that cannot be read is an error, not something to pass over.
    const broken = sorted.ignored.find((entry) => entry.wanted && (entry.reason === 'invalid' || entry.reason === 'unread'));
    if (broken) {
      throw broken.reason === 'unread'
        ? new SchemaSimError('io', `Cannot read ${pathOf(broken.uri)}: ${broken.message.replace(/^not read: /, '')}`)
        : new SchemaSimError('schema', `${pathOf(broken.uri)} is ${broken.message}`);
    }
    if (sorted.documents.length === 0) {
      const other = sorted.ignored.length;
      throw new SchemaSimError(
        'schema',
        `No JSON Schema files found in ${path}.` + (other > 0 ? ` Its ${other === 1 ? 'one JSON file is' : `${other} JSON files are`} something else: ${sorted.ignored.slice(0, 3).map((entry) => `${pathOf(entry.uri)} (${entry.message})`).join('; ')}${other > 3 ? '; …' : ''}.` : ''),
        { ignored: sorted.ignored },
      );
    }
    for (const document of sorted.documents) loaded.set(pathOf(document.uri), document.schema as SchemaNode);
    ({ ignored, specs } = sorted);
    await complete(loaded, absolute, true, false);
    // What a reference led to after all is no longer left out.
    ignored = ignored.filter((entry) => !loaded.has(pathOf(entry.uri)));
  } else {
    const value = await readJson(absolute);
    if (!looksLikeSchema(value)) throw new SchemaSimError('schema', `${path} does not look like a JSON Schema.`);
    // The file that was named is the one to simulate: it goes first.
    loaded.set(absolute, value);
    await complete(loaded, dirname(absolute), false, true);
  }
  const documents: SchemaDocument[] = [...loaded].map(([file, schema]) => ({ uri: pathToFileURL(file).href, schema }));
  let roots: SchemaPackage['roots'] = [];
  try {
    const set = new SchemaSet(documents);
    roots = set.findRoots();
    if (!info.isDirectory()) {
      // The file that was named is the table that is meant, whatever tables its references bring
      // along: it comes first, also where it would not be listed (another table embeds it).
      try {
        const own = set.selectRoot(pathToFileURL(absolute).href).candidate;
        roots = [own, ...roots.filter((candidate) => candidate.uri !== own.uri)];
      } catch {
        // It describes no table and no record: a file of definitions.
      }
    }
  } catch {
    // Whatever is wrong with these documents is reported when they are used.
  }
  return { documents, roots, specs, ignored };
}

/**
 * Load the schema documents of a package: a directory (every JSON Schema file below it, whatever
 * else it holds), or a single schema file together with the files it refers to, directly or
 * indirectly, with the named file first. See {@link loadSchemaPackage}, which also reports the
 * tables found and the files that were left out.
 */
export async function loadSchemas(path: string): Promise<SchemaDocument[]> {
  return (await loadSchemaPackage(path)).documents;
}
