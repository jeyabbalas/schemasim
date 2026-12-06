/**
 * Sorting what a folder holds.
 *
 * People hand over a whole folder: the output of schemify, a repository, a workspace. Beside
 * the schema files it holds toy data, ledgers of deliberate errors, project state, web pages
 * and scripts, and some of those are JSON too. This module tells the JSON Schema files from
 * the rest, so that nothing else is taken for a schema, and finds the tables they describe.
 * It runs in the browser and in Node.js alike; reading the files is the caller's business.
 */
import { isObject, type JsonObject, type SchemaNode } from '../json.js';
import { SchemaSet, toAbsoluteUri, type RootCandidate, type SchemaDocument } from './resolve.js';

const TYPE_NAMES = new Set(['array', 'boolean', 'integer', 'null', 'number', 'object', 'string']);

/** Every keyword of JSON Schema (2020-12 and draft-07), annotations included. */
const KEYWORDS = new Set(
  (
    '$schema $id $ref $anchor $dynamicRef $dynamicAnchor $defs $comment $vocabulary $recursiveRef $recursiveAnchor definitions ' +
    'type enum const multipleOf maximum exclusiveMaximum minimum exclusiveMinimum maxLength minLength pattern ' +
    'maxItems minItems uniqueItems maxContains minContains maxProperties minProperties required dependentRequired ' +
    'allOf anyOf oneOf not if then else dependentSchemas dependencies prefixItems items contains additionalItems ' +
    'properties patternProperties additionalProperties propertyNames unevaluatedItems unevaluatedProperties ' +
    'format contentEncoding contentMediaType contentSchema title description default deprecated readOnly writeOnly examples'
  ).split(' '),
);

const isText = (value: unknown): boolean => typeof value === 'string';
const isSchemaValue = (value: unknown): boolean => typeof value === 'boolean' || isObject(value);
const isSchemaMap = (value: unknown): boolean => isObject(value) && Object.values(value).every(isSchemaValue);
const isSchemaList = (value: unknown): boolean => Array.isArray(value) && value.length > 0 && value.every(isSchemaValue);
/** A schema as it stands under a keyword: true, false, `{}`, or an object that uses some keyword of JSON Schema. */
const isSubschema = (value: unknown): boolean =>
  typeof value === 'boolean' || (isObject(value) && (Object.keys(value).length === 0 || Object.keys(value).some((key) => KEYWORDS.has(key) || key.startsWith('x-'))));

/**
 * The keywords that tell a schema from other JSON, each with the shape its value must have.
 * `items` is held to more than the others: it is the word that data uses too (a list of things).
 */
const TELLING: Record<string, (value: unknown) => boolean> = {
  $ref: isText,
  $dynamicRef: isText,
  $defs: isSchemaMap,
  definitions: isSchemaMap,
  properties: isSchemaMap,
  patternProperties: isSchemaMap,
  dependentSchemas: isSchemaMap,
  type: (value) => (typeof value === 'string' ? TYPE_NAMES.has(value) : Array.isArray(value) && value.length > 0 && value.every((name) => typeof name === 'string' && TYPE_NAMES.has(name))),
  items: (value) => isSubschema(value) || (Array.isArray(value) && value.length > 0 && value.every(isSubschema)),
  prefixItems: isSchemaList,
  allOf: isSchemaList,
  anyOf: isSchemaList,
  oneOf: isSchemaList,
  additionalProperties: isSchemaValue,
  unevaluatedProperties: isSchemaValue,
  additionalItems: isSchemaValue,
  unevaluatedItems: isSchemaValue,
  contains: isSchemaValue,
  propertyNames: isSchemaValue,
  not: isSchemaValue,
  if: isSchemaValue,
  then: isSchemaValue,
  else: isSchemaValue,
  enum: (value) => Array.isArray(value),
  required: (value) => Array.isArray(value) && value.every(isText),
};

/** The `$schema` of a specification of schemasim: it points at the JSON Schema of that format. */
const SPEC_SCHEMA = /spec\.schema\.json(?:[?#].*)?$/i;
/** The `$schema` of a JSON Schema: one of the dialects published at json-schema.org. */
const DIALECT = /^https?:\/\/json-schema\.org\//i;

/**
 * Why a parsed JSON value does not read like a JSON Schema, in a few words; `undefined` when it
 * does. A schema declares a JSON Schema dialect in `$schema`, or uses at least one keyword that
 * describes values (`type`, `properties`, `items`, `$ref`, `allOf`, `enum`…), each with a value
 * of the shape the keyword takes.
 */
export function notSchemaBecause(value: unknown): string | undefined {
  if (Array.isArray(value)) return 'it holds a list (data), and a schema is an object';
  if (!isObject(value)) {
    const what = value === null ? 'null' : value === undefined ? 'nothing' : typeof value === 'string' ? 'text' : `a ${typeof value}`;
    return `it holds ${what}, and a schema is an object`;
  }
  if (typeof value.$schema === 'string') {
    // A specification points at the JSON Schema of its own format; that does not make it a schema.
    if (SPEC_SCHEMA.test(value.$schema)) return 'it is a specification of schemasim';
    if (DIALECT.test(value.$schema)) return undefined;
  }
  let telling = 0;
  for (const [keyword, wellFormed] of Object.entries(TELLING)) {
    if (!(keyword in value)) continue;
    // Another format that uses the same word: "type": "module", "items": [{ "id": 1 }, …].
    if (!wellFormed(value[keyword])) return `its "${keyword}" is not what a JSON Schema has there`;
    telling++;
  }
  return telling > 0 ? undefined : 'it has no keyword of JSON Schema that describes values';
}

/** Does a parsed JSON value read like a JSON Schema (rather than data or configuration)? */
export function looksLikeSchema(value: unknown): value is SchemaNode {
  return notSchemaBecause(value) === undefined;
}

const SPEC_KEYS = new Set(['$schema', 'description', 'records', 'seed', 'decimals', 'root', 'variables', 'joint', 'correlations', 'latent', 'missing', 'kinds', 'order']);
/** What the entry of a variable is written with, in a specification. */
const ENTRY_KEYS = new Set(
  (
    'probabilities weights values value formula model cases when dist mean sd median iqr min max mode meanlog sdlog shape scale rate alpha beta size prob df bins quantiles ' +
    'decimals present unique sequence ascending count include note'
  ).split(' '),
);
const hasEntries = (value: unknown): boolean => isObject(value) && Object.values(value).some((entry) => isObject(entry) && Object.keys(entry).some((key) => ENTRY_KEYS.has(key)));
const hasRows = (value: unknown, ...lists: string[]): boolean => Array.isArray(value) && value.some((row) => isObject(row) && lists.some((key) => Array.isArray(row[key])));
/** The parts of a specification that say something about variables, each with what shows that it is one. */
const SPEC_PARTS: Record<string, (value: unknown) => boolean> = {
  variables: hasEntries,
  latent: hasEntries,
  joint: (value) => hasRows(value, 'table', 'rows'),
  correlations: (value) => hasRows(value, 'pairs', 'matrix'),
  missing: (value) => isObject(value) && (typeof value.rate === 'number' || isObject(value.variables) || Array.isArray(value.except)),
  kinds: (value) => isObject(value) && Object.values(value).some((codes) => isObject(codes) && Object.values(codes).some((kind) => kind === 'value' || kind === 'structural' || kind === 'missing')),
};

/** Nothing but the keys of a specification: enough for a file whose name says it is one (`study.spec.json`). */
const hasOnlySpecKeys = (value: unknown): value is JsonObject => isObject(value) && Object.keys(value).every((key) => SPEC_KEYS.has(key));

/**
 * Does a parsed JSON value read like a specification of schemasim? It says so itself (`$schema`
 * names the specification format, as in what `schemasim init` writes), or it holds nothing but
 * the keys of a specification and at least one part that is written the way a specification
 * writes it: variables with distributions, a table of combinations, a rate of missing data.
 * A codebook that also keeps its entries under "variables" is not one.
 */
export function looksLikeSpec(value: unknown): value is JsonObject {
  if (!isObject(value)) return false;
  if (typeof value.$schema === 'string' && SPEC_SCHEMA.test(value.$schema)) return true;
  return hasOnlySpecKeys(value) && Object.entries(SPEC_PARTS).some(([key, reads]) => reads(value[key]));
}

/** One file of a folder, as handed to {@link readSchemaPackage}. */
export interface PackageFile {
  /** Where the file is: its path in the folder (`schemas/common/defs.json`), an address, or any label. */
  uri: string;
  /** The text of the file… */
  text?: string;
  /** …or what it holds, already parsed (whatever that is: a schema, data, anything)… */
  schema?: unknown;
  /** …or why it was not read, in a few words: "permission denied", "larger than any schema file". */
  error?: string;
}

/** A file that is not part of the schema set. */
export interface IgnoredFile {
  uri: string;
  /**
   * `invalid`: not valid JSON. `unread`: it could not be read, or was not because of its size.
   * `data`: a list, a number, text. `other`: an object that is not a JSON Schema (project state,
   * a ledger, configuration). `spec`: a specification of schemasim.
   */
  reason: 'invalid' | 'unread' | 'data' | 'other' | 'spec';
  /** The same, in words. */
  message: string;
  /**
   * The file is wanted all the same: a schema refers to it, or its name ends in `.schema.json`.
   * Only a file that is not valid JSON, or was not read, is left out in spite of that, and the
   * caller should say so.
   */
  wanted?: boolean;
}

/** What a folder holds, sorted. */
export interface SchemaPackage {
  /** The JSON Schema files, in the order of their paths. */
  documents: SchemaDocument[];
  /** The tables they describe: the index schemas, the one with the most variables first. */
  roots: RootCandidate[];
  /** Specifications of schemasim found among the files. */
  specs: Array<{ uri: string; spec: JsonObject }>;
  /** The files that are not part of the schema set, and why. */
  ignored: IgnoredFile[];
}

/** The file name at the end of a path or of the path of a reference. */
function fileName(path: string): string {
  const plain = path.split('#')[0]!.split('?')[0]!.replace(/\\/g, '/');
  const name = plain.slice(plain.lastIndexOf('/') + 1);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function parse(text: string): { value: unknown } | { error: string } {
  try {
    return { value: JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** The addresses a schema document answers to: its own `$id` and those further down in it, without fragments. */
export function idsOf(node: unknown, base: string | undefined, out: Set<string> = new Set(), depth = 0): Set<string> {
  if (depth > 200 || node === null || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) idsOf(item, base, out, depth + 1);
    return out;
  }
  let scope = base;
  const id = (node as Record<string, unknown>).$id;
  if (typeof id === 'string') {
    try {
      scope = (scope === undefined ? new URL(id) : new URL(id, scope)).href.split('#')[0]!;
      out.add(scope);
    } catch {
      // a relative $id with nothing to be relative to
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'const' || key === 'enum' || key === 'examples' || key === 'default' || key.startsWith('x-')) continue;
    idsOf(value, scope, out, depth + 1);
  }
  return out;
}

/** A file that was left out and may be wanted after all, when a schema turns out to refer to it. */
interface Waiting {
  entry: IgnoredFile;
  /** It can be taken: it holds an object or a boolean. A file that is not valid JSON can only be reported. */
  takeable: boolean;
  /** What it holds, when that is kept; otherwise the file is read again when it is wanted. */
  value?: unknown;
  /** The addresses it declares for itself (`$id`). */
  ids: string[];
}

/** A label as it reads: a `file:` address and a bare path of the same file sort alike. */
function readable(uri: string): string {
  try {
    return decodeURI(uri);
  } catch {
    return uri;
  }
}
const byUri = (a: { uri: string }, b: { uri: string }): number => {
  const [x, y] = [readable(a.uri), readable(b.uri)];
  return x < y ? -1 : x > y ? 1 : a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0;
};
const withoutFragment = (uri: string): string => uri.split('#')[0]!;

/** The folders and the file name of an address, as they read. */
function segmentsOf(uri: string): string[] {
  let path = uri;
  try {
    path = new URL(uri).pathname;
  } catch {
    // a bare path
  }
  return path
    .split('/')
    .filter((segment) => segment !== '')
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
}

/** How many folders two paths have in common from the top. */
function sharedFolders(a: readonly string[], b: readonly string[]): number {
  let n = 0;
  while (n < a.length - 1 && n < b.length - 1 && a[n] === b[n]) n++;
  return n;
}

/** How many segments two paths have in common at their ends. */
function sameEnding(a: readonly string[], b: readonly string[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

/**
 * Sorts the JSON files of a folder, one file at a time: {@link readSchemaPackage} is `add` for
 * every file and then `finish`. Given a way to read a file again, the sorter does not keep what
 * the files that are no schema hold (of those that were handed over as text), so a folder with
 * much other JSON in it costs no memory; the few of them that a schema turns out to refer to are
 * read a second time.
 */
export class PackageSorter {
  private readonly documents: SchemaDocument[] = [];
  private readonly specs: SchemaPackage['specs'] = [];
  private readonly ignored: IgnoredFile[] = [];
  private readonly waiting: Waiting[] = [];

  constructor(private readonly reread?: (uri: string) => unknown) {}

  add(file: PackageFile): void {
    const named = /\.schema\.json$/i.test(fileName(file.uri));
    const left = (entry: IgnoredFile, waiting?: Omit<Waiting, 'entry'>): void => {
      this.ignored.push(entry);
      if (waiting) this.waiting.push({ entry, ...waiting });
    };
    let value = file.schema;
    if (file.schema === undefined && (typeof file.text === 'string' || typeof file.error === 'string')) {
      const parsed = typeof file.error === 'string' ? undefined : parse(file.text!);
      if (parsed === undefined || 'error' in parsed) {
        const entry: IgnoredFile = parsed === undefined ? { uri: file.uri, reason: 'unread', message: `not read: ${file.error}` } : { uri: file.uri, reason: 'invalid', message: `not valid JSON: ${parsed.error}` };
        // Its name says it is a schema: the set is not whole without it.
        if (named) entry.wanted = true;
        left(entry, { takeable: false, ids: [] });
        return;
      }
      value = parsed.value;
    }
    const why = notSchemaBecause(value);
    if (why === undefined) {
      this.documents.push({ uri: file.uri, schema: value });
    } else if (looksLikeSpec(value) || (hasOnlySpecKeys(value) && /\.spec\.json$/i.test(fileName(file.uri)))) {
      this.specs.push({ uri: file.uri, spec: value });
      left({ uri: file.uri, reason: 'spec', message: 'a specification of schemasim, not a schema' });
    } else if (typeof value === 'boolean') {
      // "true" and "false" are schemas, and nothing tells them from data but the name of the file or a reference to it.
      if (named) this.documents.push({ uri: file.uri, schema: value });
      else left({ uri: file.uri, reason: 'data', message: `not a JSON Schema: ${why}` }, { takeable: true, value, ids: [] });
    } else if (!isObject(value)) {
      left({ uri: file.uri, reason: 'data', message: `not a JSON Schema: ${why}` });
    } else if (named) {
      // Its name says what it is; whatever is odd about it is for the schema compiler to report.
      this.documents.push({ uri: file.uri, schema: value });
    } else {
      let ids: string[] = [];
      try {
        ids = [...idsOf(value, toAbsoluteUri(file.uri))];
      } catch {
        // no address to go by
      }
      const waiting: Omit<Waiting, 'entry'> = { takeable: true, ids };
      // What came as text can be had from there again; what came parsed is all there is of it.
      if (!this.reread || file.schema !== undefined) waiting.value = value;
      left({ uri: file.uri, reason: 'other', message: `not a JSON Schema: ${why}` }, waiting);
    }
  }

  /**
   * A reference that nothing answers may be meant for a file that was left out: an object that
   * does not read like a schema is one all the same when a schema refers to it, and a file that
   * is not valid JSON is then the reason why the reference fails.
   */
  private rescue(): void {
    const { documents, ignored, waiting } = this;
    if (documents.length === 0 || waiting.length === 0) return;
    waiting.sort((a, b) => byUri(a.entry, b.entry));
    const byLocation = new Map<string, Waiting>();
    const byId = new Map<string, Waiting[]>();
    const byName = new Map<string, Waiting[]>();
    const listed = (map: Map<string, Waiting[]>, key: string, item: Waiting): void => {
      const list = map.get(key);
      if (list) list.push(item);
      else map.set(key, [item]);
    };
    const located = (uri: string): string | undefined => {
      try {
        return toAbsoluteUri(uri);
      } catch {
        return undefined;
      }
    };
    for (const item of waiting) {
      const location = located(item.entry.uri);
      if (location !== undefined) byLocation.set(location, item);
      for (const id of item.ids) listed(byId, id, item);
      listed(byName, fileName(item.entry.uri), item);
    }
    for (let round = 0; round < 8; round++) {
      let taken = false;
      let set: SchemaSet;
      try {
        set = new SchemaSet(documents);
      } catch {
        break;
      }
      const key = (open: { ref: string; from: string; base: string }): string => `${open.from}\u0000${open.base}\u0000${open.ref}`;
      // What no document answers at all, not even one whose name merely fits.
      const nowhere = new Set(set.unresolvedRefs().map(key));
      for (const open of set.unresolvedRefs({ exact: true })) {
        // A reference into a document that is here is not helped by another file: its mistake is in the pointer.
        if (open.missing !== 'document') continue;
        const path = withoutFragment(open.ref);
        if (path === '') continue;
        const origin = located(open.from);
        let wanted: string | undefined;
        let found: Waiting | undefined;
        try {
          // Where the reference leads from the place of the file it is written in…
          if (origin !== undefined) wanted = withoutFragment(new URL(path, origin).href);
          if (wanted !== undefined) found = byLocation.get(wanted);
          // …or the address it gives, which a file declares as its `$id`: of several, the one that
          // shares the most folders with the referring file.
          if (!found) {
            const declaring = byId.get(withoutFragment(new URL(path, open.base).href)) ?? [];
            const here = segmentsOf(origin ?? open.from);
            found = declaring.reduce<Waiting | undefined>((best, item) => (best && sharedFolders(segmentsOf(best.entry.uri), here) >= sharedFolders(segmentsOf(item.entry.uri), here) ? best : item), undefined);
          }
        } catch {
          // not a path: the file name may still tell
        }
        if (!found && nowhere.has(key(open))) {
          // Files that came without their folders (chosen one by one) are known by name only. The
          // one file of that name is meant, unless its folders say that it is another file: it
          // has none, or it lies in a folder of the name the reference asks for.
          const sameName = byName.get(fileName(path)) ?? [];
          const have = sameName.length === 1 ? segmentsOf(sameName[0]!.entry.uri) : [];
          if (have.length === 1 || (have.length > 1 && wanted !== undefined && sameEnding(have, segmentsOf(wanted)) >= 2)) found = sameName[0];
        }
        if (!found || found.entry.wanted) continue;
        found.entry.wanted = true;
        if (!found.takeable) continue;
        let value = found.value;
        if (!('value' in found)) {
          try {
            value = this.reread!(found.entry.uri);
          } catch {
            continue;
          }
        }
        documents.push({ uri: found.entry.uri, schema: value });
        ignored.splice(ignored.indexOf(found.entry), 1);
        taken = true;
      }
      // What was just taken may refer to more.
      if (!taken) break;
      documents.sort(byUri);
    }
  }

  finish(): SchemaPackage {
    const { documents, specs, ignored } = this;
    // The order in which the files came decides nothing.
    documents.sort(byUri);
    this.rescue();
    documents.sort(byUri);
    ignored.sort(byUri);
    specs.sort(byUri);
    let roots: RootCandidate[] = [];
    if (documents.length > 0) {
      try {
        roots = new SchemaSet(documents).findRoots();
      } catch {
        // Whatever is wrong with these documents is reported when they are used.
      }
    }
    return { documents, roots, specs, ignored };
  }
}

/**
 * Sort the JSON files of a folder into the schema set and the rest.
 *
 * Give every `.json` file of the folder, as text or parsed: nothing here fails on a file that
 * is not a schema. A file counts as a schema when it reads like one ({@link looksLikeSchema});
 * an object that does not is still taken when a schema refers to it (by its place or by its
 * `$id`) or when its name ends in `.schema.json`. Lists (toy data), other JSON and
 * specifications are reported in `ignored`.
 *
 * @example
 * const { documents, roots } = readSchemaPackage(files);          // files: [{ uri, text }, …]
 * const simulator = createSimulator({ schemas: documents, root: roots[0].name });
 */
export function readSchemaPackage(files: readonly PackageFile[]): SchemaPackage {
  // The texts are the caller's. What a file that is no schema holds is not kept beside them: it is
  // parsed again in the rare case that a schema turns out to refer to it.
  const texts = new Map<string, string>();
  for (const file of files) if (file.schema === undefined && typeof file.text === 'string') texts.set(file.uri, file.text);
  const sorter = new PackageSorter((uri) => {
    const parsed = parse(texts.get(uri) ?? '');
    if ('error' in parsed) throw new Error(parsed.error);
    return parsed.value;
  });
  for (const file of files) sorter.add(file);
  return sorter.finish();
}

/**
 * The paths of a folder's files without the directories that all of them share, so that they
 * read as they do inside the schema package: of `study/package/schemas/common/defs.json` and
 * `study/package/schemas/baseline/baseline.schema.json`, `common/defs.json` and
 * `baseline/baseline.schema.json` are left. A single file keeps its name.
 */
export function withoutSharedFolders(paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  const split = paths.map((path) => path.replace(/\\/g, '/').split('/'));
  let shared = split[0]!.slice(0, -1);
  for (const segments of split) {
    const folders = segments.slice(0, -1);
    let n = 0;
    while (n < shared.length && n < folders.length && shared[n] === folders[n]) n++;
    shared = shared.slice(0, n);
  }
  return split.map((segments) => segments.slice(shared.length).join('/'));
}
