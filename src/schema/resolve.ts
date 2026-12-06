/**
 * A set of JSON Schema documents and `$ref` resolution between them.
 *
 * Schemify-style packages spread one table over an index file, category files and a shared
 * `common/defs.json`. Documents carry absolute `$id`s and point at each other with relative
 * `$ref`s. References are resolved the way JSON Schema 2020-12 prescribes — against the
 * `$id` in scope — and, when that fails (files moved, `$id`s missing, a browser upload that
 * only knows file names), against where the document was loaded from, and finally by
 * matching the trailing path segments. The last resort is reported as a warning.
 *
 * A folder may hold a file twice (a backup beside it, an archive of the whole package beside
 * the current one), so that two documents declare one `$id`. A reference to that `$id` then
 * leads to the copy that lies where the reference points from the file it is written in, or to
 * the copy nearest that file: each copy of a package keeps to itself.
 */
import { SchemaSimError } from '../errors.js';
import { isObject, type Json, type SchemaNode } from '../json.js';

/** One schema document handed to schemasim. */
export interface SchemaDocument {
  /** Where the document came from: a URL, a file path or any label such as "categories/diet.json". */
  uri: string;
  /** The parsed JSON Schema. */
  schema: unknown;
}

/** A schema node together with the base URI that its own relative `$ref`s resolve against. */
export interface Located {
  node: SchemaNode;
  base: string;
}

/** A schema that can serve as the entry point of a table. */
export interface RootCandidate {
  /** The document's label as it was given. */
  uri: string;
  /** Its `$id`, when it has one. */
  id?: string;
  title?: string;
  /** `table`: an array-of-records schema. `record`: an object schema describing one record. */
  kind: 'table' | 'record';
  /**
   * The shortest text that picks this schema with the `root` option: its file name, or as much
   * of its path as it takes to tell it from the other documents.
   */
  name: string;
  /** How many variables one record has, counted quickly: enough to tell the tables of a set apart. */
  variables: number;
}

/** Keywords whose value is one subschema. */
export const SCHEMA_KEYWORDS = [
  'items',
  'additionalProperties',
  'unevaluatedProperties',
  'unevaluatedItems',
  'contains',
  'propertyNames',
  'not',
  'if',
  'then',
  'else',
  'contentSchema',
] as const;
/** Keywords whose value is a list of subschemas. */
export const SCHEMA_LIST_KEYWORDS = ['allOf', 'anyOf', 'oneOf', 'prefixItems'] as const;
/** Keywords whose value maps names to subschemas. */
export const SCHEMA_MAP_KEYWORDS = ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'] as const;

const LOCAL_BASE = 'schemasim://local/';

/** Turn a document label into an absolute URI so that relative references can be resolved. */
export function toAbsoluteUri(uri: string): string {
  const text = uri.trim();
  // Windows drive paths ("C:\data\x.json") would otherwise parse as scheme "c:".
  const looksLikeDrive = /^[a-zA-Z]:[\\/]/.test(text);
  if (!looksLikeDrive && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text)) {
    try {
      return stripFragment(new URL(text).href);
    } catch {
      return text;
    }
  }
  const path = text.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  return stripFragment(new URL(path.split('/').map(encoded).join('/'), LOCAL_BASE).href);
}

/** A path segment as part of an address. Half a surrogate pair, which no address can carry, is replaced. */
function encoded(segment: string): string {
  try {
    return encodeURIComponent(segment);
  } catch {
    return encodeURIComponent(segment.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd'));
  }
}

function stripFragment(uri: string): string {
  const hash = uri.indexOf('#');
  return hash < 0 ? uri : uri.slice(0, hash);
}

function resolveUri(ref: string, base: string): string | undefined {
  try {
    return new URL(ref, base).href;
  } catch {
    return undefined;
  }
}

function pathSegments(uri: string): string[] {
  const noQuery = stripFragment(uri).split('?')[0]!;
  return noQuery.split('/').filter((s) => s.length > 0);
}

/** A path segment as a person would type it: percent-escapes undone where they are sound. */
function readable(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The directories and the file name of an absolute URI, readable: `["baseline", "categories", "diet.json"]`. */
function pathOf(uri: string): string[] {
  let path = stripFragment(uri).split('?')[0]!;
  try {
    path = new URL(uri).pathname;
  } catch {
    // not an address: its own text is the path
  }
  return path.split('/').filter((s) => s.length > 0).map(readable);
}

/** What a selector written as a path asks for: its segments, without a leading `./`. */
function selectorSegments(selector: string): string[] {
  return selector
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s.length > 0 && s !== '.');
}

/** In words, what a document holds when it is not a schema. */
function holds(value: unknown): string {
  if (Array.isArray(value)) return 'a list';
  if (value === null) return 'null';
  if (value === undefined) return 'nothing';
  return typeof value === 'string' ? 'text' : `a ${typeof value}`;
}

interface Resource {
  node: SchemaNode;
  base: string;
  doc: LoadedDocument;
}

interface LoadedDocument {
  /** Label as given by the caller. */
  label: string;
  /** Absolute URI the document was loaded from. */
  retrieval: string;
  /** Base URI of the document root (`$id` when present, else the retrieval URI). */
  base: string;
  schema: SchemaNode;
  /** The `$id` it declares, when an earlier document has that address already: this one is known by where it lies. */
  repeats?: string;
}

function isSchemaNode(value: unknown): value is SchemaNode {
  return typeof value === 'boolean' || isObject(value);
}

/** How many folders two paths have in common from the top. */
function sharedFolders(a: readonly string[], b: readonly string[]): number {
  let n = 0;
  while (n < a.length - 1 && n < b.length - 1 && a[n] === b[n]) n++;
  return n;
}

export class SchemaSet {
  private readonly docs: LoadedDocument[] = [];
  private readonly resources = new Map<string, Resource>();
  /** Every address that is declared with `$id`, with the resources that declare it: more than one when a file lies here twice. */
  private readonly declarers = new Map<string, Resource[]>();
  private readonly anchors = new Map<string, Located>();
  private readonly refCache = new Map<string, Located>();
  /** Non-fatal problems found while loading or resolving (e.g. a reference matched by file name only). */
  readonly warnings: string[] = [];

  constructor(documents: readonly SchemaDocument[]) {
    if (documents.length === 0) throw new SchemaSimError('schema', 'No JSON Schema documents were provided.');
    const lists: string[] = [];
    /** The first document that declares each `$id`, and the documents that declare one again. */
    const declared = new Map<string, LoadedDocument>();
    const repeated: Array<[LoadedDocument, LoadedDocument]> = [];
    for (const doc of documents) {
      if (Array.isArray(doc.schema)) {
        // A list is data (the toy records kept beside the schemas of a package, say), never a schema:
        // a whole folder may be handed over, and what is not a schema in it is left out.
        lists.push(doc.uri);
        continue;
      }
      if (!isSchemaNode(doc.schema)) {
        throw new SchemaSimError(
          'schema',
          `${doc.uri} is not a JSON Schema: it holds ${holds(doc.schema)}, and a JSON Schema is an object (or true or false).` +
            (typeof doc.schema === 'string' ? ' If this is the text of a schema, parse it first (JSON.parse).' : ''),
        );
      }
      const retrieval = toAbsoluteUri(doc.uri);
      const loaded: LoadedDocument = { label: doc.uri, retrieval, base: retrieval, schema: doc.schema };
      if (isObject(doc.schema) && typeof doc.schema.$id === 'string') {
        const id = stripFragment(resolveUri(doc.schema.$id, retrieval) ?? doc.schema.$id);
        const first = declared.get(id);
        if (first && first.retrieval !== retrieval) {
          // A second copy of a file (an archive, another version of the package kept beside this one).
          // The address belongs to the first; this one is known by where it lies, so that what it
          // refers to, in itself and beside itself, is found there and not in the other copy.
          loaded.schema = { ...doc.schema, $id: retrieval };
          loaded.repeats = id;
          repeated.push([first, loaded]);
        } else {
          loaded.base = id;
          declared.set(id, loaded);
        }
      }
      this.docs.push(loaded);
      if (!this.resources.has(retrieval)) this.resources.set(retrieval, { node: loaded.schema, base: loaded.base, doc: loaded });
    }
    if (this.docs.length === 0) {
      throw new SchemaSimError(
        'schema',
        `No JSON Schema among the documents: ${lists.slice(0, 5).join(', ')}${lists.length > 5 ? ', …' : ''} ${lists.length === 1 ? 'holds a list' : 'hold lists'} (data), and a JSON Schema is an object.`,
      );
    }
    if (lists.length > 0) {
      this.warnings.push(
        `${lists.length === 1 ? `${lists[0]} holds a list (data), not a JSON Schema, and was` : `${lists.length} documents hold lists (data), not JSON Schemas, and were`} left out` +
          (lists.length > 1 ? `: ${lists.slice(0, 5).join(', ')}${lists.length > 5 ? ', …' : ''}.` : '.'),
      );
    }
    if (repeated.length > 0) {
      const [first, second] = repeated[0]!;
      this.warnings.push(
        (repeated.length === 1
          ? `Two documents declare the same $id ${second.repeats}: ${this.shown(first)} and ${this.shown(second)}.`
          : `${repeated.length} documents declare an $id that another document has already: ${repeated
              .slice(0, 3)
              .map(([a, b]) => `${this.shown(b)} (as ${this.shown(a)})`)
              .join(', ')}${repeated.length > 3 ? ', …' : ''}.`) +
          ` Each is read where it lies: a reference to such an $id leads to the copy beside the file it is written in.`,
      );
    }
    // `$id`s take precedence over retrieval URIs, so register them in a second pass.
    for (const doc of this.docs) this.index(doc.schema, doc.retrieval, doc, true);
    // A second copy answers to the address it declares too, for the files that lie beside it.
    for (const [, second] of repeated) {
      const copies = this.declarers.get(second.repeats!);
      if (copies) copies.push({ node: second.schema, base: second.base, doc: second });
    }
  }

  /** Labels of the loaded documents. */
  get uris(): string[] {
    return this.docs.map((d) => d.label);
  }

  /** The root schema of a document, with its base URI. */
  document(uri: string): Located | undefined {
    const found = this.matching(uri);
    return found.length === 1 ? { node: found[0]!.schema, base: found[0]!.base } : undefined;
  }

  /**
   * The documents a selector names. Tried in turn, the first way that finds any decides: the label
   * as it was given, the address or the `$id`; the end of the path (`baseline/baseline.schema.json`,
   * or more of it); the file name, with or without its extensions, or the title.
   */
  private matching(selector: string): LoadedDocument[] {
    const absolute = toAbsoluteUri(selector);
    // An `$id` that two documents declare names them both: which one is meant has to be said.
    const exact = this.docs.filter(
      (d) => d.label === selector || d.retrieval === absolute || d.base === selector || d.base === absolute || d.repeats === selector || d.repeats === absolute,
    );
    if (exact.length > 0) return exact;
    const want = selectorSegments(selector);
    if (want.length > 0 && !want.includes('..') && this.docs.length > 1) {
      // The whole path of one document below the folder that all of them share: that one is meant,
      // whatever else ends the same way (a copy of it kept in a folder further down).
      const whole = this.docs.filter((d) => {
        const path = this.shortPath(d);
        return path.length === want.length && path.every((segment, i) => segment === want[i]);
      });
      if (whole.length > 0) return whole;
    }
    // A path, as it is written beside the files: the document whose own path ends the same way.
    if (want.length > 1 && !want.includes('..')) {
      for (const same of [(a: string, b: string): boolean => a === b, (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()]) {
        const ends = (path: string[]): boolean => path.length >= want.length && want.every((segment, i) => same(path[path.length - want.length + i]!, segment));
        // Where a document lies says more than the path in its `$id`, which a copy of it elsewhere has too.
        const lying = this.docs.filter((d) => ends(pathOf(d.retrieval)));
        if (lying.length > 0) return lying;
        const declared = this.docs.filter((d) => ends(pathOf(d.repeats ?? d.base)));
        if (declared.length > 0) return declared;
      }
      // More of the path than is known here (the documents were named below the folders they share):
      // the document whose whole path is the end of what was asked for, the longest such path.
      const within = (path: string[]): number =>
        path.length > 0 && path.length < want.length && path.every((segment, i) => segment.toLowerCase() === want[want.length - path.length + i]!.toLowerCase()) ? path.length : 0;
      const depth = (d: LoadedDocument): number => within(pathOf(d.retrieval).slice(this.rootDepth(d)));
      const deepest = Math.max(0, ...this.docs.map(depth));
      if (deepest > 0) return this.docs.filter((d) => depth(d) === deepest);
    }
    // Otherwise the file name, with or without extensions, or the title.
    const title = selector.toLowerCase();
    const loose = (want.length === 1 ? want[0]! : selector).toLowerCase();
    return this.docs.filter((d) => {
      const names = [d.retrieval, d.base].map((u) => (pathOf(u).pop() ?? '').toLowerCase());
      const stems = names.flatMap((n) => [n, n.replace(/\.json$/, ''), n.replace(/(\.schema)?\.json$/, '')]);
      return stems.includes(loose) || (isObject(d.schema) && typeof d.schema.title === 'string' && d.schema.title.toLowerCase() === title);
    });
  }

  /** Where the path of a label that is a bare path begins: such a path is all there is, an address has more in front. */
  private rootDepth(doc: LoadedDocument): number {
    return doc.retrieval.startsWith(LOCAL_BASE) ? 0 : Infinity;
  }

  private findDocument(selector: string): LoadedDocument | undefined {
    const found = this.matching(selector);
    return found.length === 1 ? found[0] : undefined;
  }

  /** How many leading directories the paths of all documents share (labels are shown without them). */
  private sharedDepth: number | undefined;

  /** A document's path below the directory that all documents share: `baseline/categories/diet.json`. */
  private shortPath(doc: LoadedDocument): string[] {
    if (this.sharedDepth === undefined) {
      const origin = (uri: string): string => /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*/.exec(uri)?.[0] ?? '';
      const first = this.docs[0]!;
      let shared = pathOf(first.retrieval).slice(0, -1);
      for (const other of this.docs) {
        // Documents from different places share nothing: every path is then shown in full.
        if (origin(other.retrieval) !== origin(first.retrieval)) shared = [];
        const path = pathOf(other.retrieval).slice(0, -1);
        let n = 0;
        while (n < shared.length && n < path.length && shared[n] === path[n]) n++;
        shared = shared.slice(0, n);
      }
      this.sharedDepth = shared.length;
    }
    return pathOf(doc.retrieval).slice(this.sharedDepth);
  }

  /** A document as it is named in a message: by its path below the folder that all documents share. */
  private shown(doc: LoadedDocument): string {
    return this.docs.length > 1 ? this.shortPath(doc).join('/') || doc.label : doc.label;
  }

  /** The shortest text that names this document and no other: its file name, or as much of its path as it takes. */
  private shortestName(doc: LoadedDocument): string {
    const path = this.shortPath(doc);
    for (let take = 1; take <= path.length; take++) {
      const name = path.slice(path.length - take).join('/');
      const found = this.matching(name);
      if (found.length === 1 && found[0] === doc) return name;
    }
    return doc.label;
  }

  /** Register every `$id` and `$anchor` below `node`. */
  private index(node: SchemaNode, base: string, doc: LoadedDocument, isRoot = false): void {
    if (!isObject(node)) return;
    if (typeof node.$id === 'string') {
      const id = resolveUri(node.$id, base);
      if (id !== undefined) {
        base = stripFragment(id);
        const resource: Resource = { node, base, doc };
        const declared = this.declarers.get(base);
        if (!declared) {
          // An `$id` takes the address from a document that merely lies there.
          this.declarers.set(base, [resource]);
          this.resources.set(base, resource);
        } else if (declared.every((known) => known.doc !== doc)) {
          // Declared in another document already (a part with an `$id` of its own, in a file that
          // lies here twice). The first stands; a reference is answered by the one nearest to it.
          declared.push(resource);
          // Said once for a file that lies here twice (above); here for a part that two different files declare.
          if (declared.length === 2 && doc.repeats === undefined) {
            this.warnings.push(`Two documents declare the same $id ${base}: ${this.shown(declared[0]!.doc)} and ${this.shown(doc)}. A reference to it leads to the one nearest the file it is written in.`);
          }
        }
      }
    } else if (isRoot) {
      base = doc.retrieval;
    }
    for (const key of ['$anchor', '$dynamicAnchor'] as const) {
      const anchor = node[key];
      if (typeof anchor === 'string' && !this.anchors.has(`${base}#${anchor}`)) this.anchors.set(`${base}#${anchor}`, { node, base });
    }
    for (const key of SCHEMA_KEYWORDS) {
      const child = node[key];
      if (isSchemaNode(child)) this.index(child, base, doc);
    }
    for (const key of SCHEMA_LIST_KEYWORDS) {
      const list = node[key];
      if (Array.isArray(list)) for (const child of list) if (isSchemaNode(child)) this.index(child, base, doc);
    }
    for (const key of SCHEMA_MAP_KEYWORDS) {
      const map = node[key];
      if (isObject(map)) for (const child of Object.values(map)) if (isSchemaNode(child)) this.index(child, base, doc);
    }
  }

  /**
   * Follow a `$ref` that appears in a schema whose base URI is `base`.
   * Throws a `SchemaSimError` when the target cannot be found.
   */
  resolve(ref: string, base: string): Located {
    const cacheKey = `${base}\u0000${ref}`;
    const cached = this.refCache.get(cacheKey);
    if (cached) return cached;
    const found = this.find(ref, base, false);
    const located = found?.located;
    if (!located) {
      const from = `Cannot resolve $ref "${ref}" (from ${this.describe(base)}): `;
      if (found) {
        // The document is here: the mistake is in what the reference points at inside it.
        const hash = ref.indexOf('#');
        const part = ref.slice(hash + 1);
        const where = hash === 0 ? 'this document' : this.shown(found.resource.doc);
        throw new SchemaSimError('schema', `${from}${where} has ${part.startsWith('/') ? `nothing at "${part}"` : `no anchor "${part}"`}.`);
      }
      const shown = this.docs.slice(0, 8).map((doc) => this.shown(doc));
      throw new SchemaSimError(
        'schema',
        `${from}the file it names is not among the schema documents (${shown.join(', ')}${this.docs.length > shown.length ? `, … ${this.docs.length} in all` : ''}).`,
      );
    }
    this.refCache.set(cacheKey, located);
    return located;
  }

  /** Like {@link resolve} but returns undefined instead of throwing. */
  tryResolve(ref: string, base: string): Located | undefined {
    try {
      return this.resolve(ref, base);
    } catch {
      return undefined;
    }
  }

  private describe(base: string): string {
    const resource = this.resources.get(base);
    return resource ? this.shown(resource.doc) : base;
  }

  private lookup(ref: string, base: string, exact = false): Located | undefined {
    return this.find(ref, base, exact)?.located;
  }

  /**
   * The document (or part with an `$id`) that a reference names, and what the reference points at
   * in it: nothing when the document is found and the part is not.
   */
  private find(ref: string, base: string, exact: boolean): { resource: Resource; located?: Located } | undefined {
    const hash = ref.indexOf('#');
    const refPath = hash < 0 ? ref : ref.slice(0, hash);
    const fragment = hash < 0 ? '' : ref.slice(hash + 1);
    let resource: Resource | undefined;
    if (refPath === '') {
      resource = this.resources.get(base);
    } else {
      const from = this.resources.get(base)?.doc;
      // Read against the `$id` in scope. When that leads nowhere: against where the referring file
      // was loaded from, and, for a second copy of a file, against the `$id` it declares.
      const tried = new Set<string>();
      for (const scope of [base, from?.retrieval, from?.repeats]) {
        if (scope === undefined || tried.has(scope)) continue;
        tried.add(scope);
        const target = resolveUri(refPath, scope);
        if (target !== undefined) resource = this.answering(stripFragment(target), refPath, from);
        if (resource) break;
      }
      if (!resource && !exact) resource = this.matchBySuffix(resolveUri(refPath, base) ?? refPath, ref);
    }
    if (!resource) return undefined;
    if (fragment === '') return { resource, located: { node: resource.node, base: resource.base } };
    let decoded = fragment;
    try {
      decoded = decodeURIComponent(fragment);
    } catch {
      // keep the raw fragment
    }
    const located = decoded.startsWith('/') ? this.walkPointer(resource, decoded) : this.anchors.get(`${resource.base}#${decoded}`);
    return located ? { resource, located } : { resource };
  }

  /**
   * What answers to an address. When several documents declare it, the one that lies where the
   * reference points from the file it is written in; failing that, the one that shares the most
   * folders with that file; and the first of them when none is nearer than another.
   */
  private answering(address: string, refPath: string, from: LoadedDocument | undefined): Resource | undefined {
    const copies = this.declarers.get(address);
    if (!copies || copies.length < 2 || !from) return this.resources.get(address);
    const there = resolveUri(refPath, from.retrieval);
    if (there !== undefined) {
      const lying = copies.find((copy) => copy.doc.retrieval === stripFragment(there));
      if (lying) return lying;
    }
    const origin = pathOf(from.retrieval);
    let best = copies[0]!;
    let most = -1;
    for (const copy of copies) {
      const shared = copy.doc === from ? Infinity : sharedFolders(pathOf(copy.doc.retrieval), origin);
      if (shared > most) {
        best = copy;
        most = shared;
      }
    }
    return best;
  }

  /** Last resort: the document whose path shares the longest trailing run of segments with the wanted URI. */
  private matchBySuffix(wanted: string, ref: string): Resource | undefined {
    const want = pathSegments(wanted);
    if (want.length === 0) return undefined;
    let best: Resource | undefined;
    let bestLength = 0;
    let ties = 0;
    const seen = new Set<Resource>();
    for (const resource of this.resources.values()) {
      if (seen.has(resource) || resource.node !== resource.doc.schema) continue;
      seen.add(resource);
      let longest = 0;
      for (const candidate of [resource.doc.retrieval, resource.doc.base]) {
        const have = pathSegments(candidate);
        let n = 0;
        while (n < want.length && n < have.length && want[want.length - 1 - n] === have[have.length - 1 - n]) n++;
        longest = Math.max(longest, n);
      }
      if (longest > bestLength) {
        best = resource;
        bestLength = longest;
        ties = 1;
      } else if (longest === bestLength && longest > 0 && resource.doc !== best?.doc) {
        ties++;
      }
    }
    if (!best || bestLength === 0 || ties > 1) return undefined;
    const note = `$ref "${ref}" was matched to ${this.shown(best.doc)} by file name; its $id or location does not match exactly.`;
    if (!this.warnings.includes(note)) this.warnings.push(note);
    return best;
  }

  private walkPointer(resource: Resource, pointer: string): Located | undefined {
    let node: Json | undefined = resource.node as Json;
    let base = resource.base;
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
      if (isObject(node) && typeof node.$id === 'string') {
        const id = resolveUri(node.$id, base);
        if (id !== undefined) base = stripFragment(id);
      }
    }
    return isSchemaNode(node) ? { node, base } : undefined;
  }

  /** Call `visit` for every `$ref` string in the set, with the base URI in scope. */
  private forEachRef(visit: (ref: string, base: string, doc: LoadedDocument) => void): void {
    const walk = (node: SchemaNode, base: string, doc: LoadedDocument): void => {
      if (!isObject(node)) return;
      if (typeof node.$id === 'string') {
        const id = resolveUri(node.$id, base);
        if (id !== undefined) base = stripFragment(id);
      }
      if (typeof node.$ref === 'string') visit(node.$ref, base, doc);
      for (const key of SCHEMA_KEYWORDS) {
        const child = node[key];
        if (isSchemaNode(child)) walk(child, base, doc);
      }
      for (const key of SCHEMA_LIST_KEYWORDS) {
        const list = node[key];
        if (Array.isArray(list)) for (const child of list) if (isSchemaNode(child)) walk(child, base, doc);
      }
      for (const key of SCHEMA_MAP_KEYWORDS) {
        const map = node[key];
        if (isObject(map)) for (const child of Object.values(map)) if (isSchemaNode(child)) walk(child, base, doc);
      }
    };
    for (const doc of this.docs) walk(doc.schema, doc.retrieval, doc);
  }

  /**
   * Every `$ref` that leads nowhere in this set: the reference, the document it is written in
   * (its label), the base URI in scope there, which is what a relative reference is read against,
   * and what is `missing`: the `document` that the reference names, or only the `part` of it that
   * the reference points at (a definition that is not there).
   *
   * With `exact`, a reference that is answered only by the last resort (a document whose file name
   * or trailing path happens to fit) counts as leading nowhere: the file it names is not here.
   */
  unresolvedRefs(options: { exact?: boolean } = {}): Array<{ ref: string; from: string; base: string; missing: 'document' | 'part' }> {
    const out: Array<{ ref: string; from: string; base: string; missing: 'document' | 'part' }> = [];
    const seen = new Set<string>();
    this.forEachRef((ref, base, doc) => {
      const key = `${doc.label}\u0000${base}\u0000${ref}`;
      if (seen.has(key)) return;
      seen.add(key);
      let found: { located?: Located } | undefined;
      try {
        found = this.find(ref, base, options.exact === true);
      } catch {
        // counted as leading nowhere
      }
      if (!found?.located) out.push({ ref, from: doc.label, base, missing: found ? 'part' : 'document' });
    });
    return out;
  }

  /**
   * Schemas that can be the entry point of a table: array-of-records schemas (or, failing
   * that, object schemas) that no other document refers to. The one with the most variables
   * comes first.
   */
  findRoots(): RootCandidate[] {
    const referenced = new Set<LoadedDocument>();
    this.forEachRef((ref, base, doc) => {
      const target = this.tryResolve(ref, base);
      if (!target) return;
      for (const other of this.docs) {
        if (other !== doc && other.schema === target.node) referenced.add(other);
      }
    });
    const ranked = (docs: LoadedDocument[], kind: 'table' | 'record'): RootCandidate[] => {
      const all = docs
        .map((doc) => this.candidate(doc, kind))
        .sort((a, b) => b.variables - a.variables || (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));
      // A document that declares no variable is no table to choose from beside one that does: a
      // settings file with "type": "array" in it, or a schema of something else. It can still be named.
      const described = all.filter((candidate) => candidate.variables > 0);
      return described.length > 0 ? described : all;
    };
    const free = this.docs.filter((d) => !referenced.has(d));
    const tables = free.filter((d) => this.shapeOf(d) === 'table');
    if (tables.length > 0) return ranked(tables, 'table');
    const referencedTables = this.docs.filter((d) => this.shapeOf(d) === 'table');
    if (referencedTables.length > 0) return ranked(referencedTables, 'table');
    return ranked(
      free.filter((d) => this.shapeOf(d) === 'record'),
      'record',
    );
  }

  private candidate(doc: LoadedDocument, kind: 'table' | 'record'): RootCandidate {
    const candidate: RootCandidate = { uri: doc.label, kind, name: this.shortestName(doc), variables: this.countVariables(doc, kind) };
    if (isObject(doc.schema)) {
      // The `$id` as the document declares it (a second copy of a file is kept under where it lies).
      if (typeof doc.schema.$id === 'string') candidate.id = doc.repeats ?? doc.base;
      if (typeof doc.schema.title === 'string') candidate.title = doc.schema.title;
    }
    return candidate;
  }

  /**
   * A schema together with everything that holds along with it, the way the compiler reads it:
   * what it refers to, and the members of its `allOf`, and theirs.
   */
  private conjuncts(node: SchemaNode, base: string, out: Located[] = [], seen = new Set<object>()): Located[] {
    if (!isObject(node) || seen.has(node) || out.length >= 256) return out;
    seen.add(node);
    if (typeof node.$id === 'string') {
      const id = resolveUri(node.$id, base);
      if (id !== undefined) base = stripFragment(id);
    }
    out.push({ node, base });
    if (typeof node.$ref === 'string') {
      const target = this.tryResolve(node.$ref, base);
      if (target) this.conjuncts(target.node, target.base, out, seen);
    }
    if (Array.isArray(node.allOf)) for (const part of node.allOf) if (isSchemaNode(part)) this.conjuncts(part, base, out, seen);
    return out;
  }

  /**
   * The properties one record can have, counted without compiling anything: those named where
   * the record is described (under `properties` or as `required`), in what it refers to, and in
   * the branches it is put together from.
   */
  private countVariables(doc: LoadedDocument, kind: 'table' | 'record'): number {
    const names = new Set<string>();
    const seen = new Set<SchemaNode>();
    const visit = (node: SchemaNode, base: string, depth: number): void => {
      if (!isObject(node) || depth > 24 || seen.has(node)) return;
      seen.add(node);
      if (typeof node.$id === 'string') {
        const id = resolveUri(node.$id, base);
        if (id !== undefined) base = stripFragment(id);
      }
      if (isObject(node.properties)) for (const name of Object.keys(node.properties)) names.add(name);
      if (Array.isArray(node.required)) for (const name of node.required) if (typeof name === 'string') names.add(name);
      if (typeof node.$ref === 'string') {
        const target = this.tryResolve(node.$ref, base);
        if (target) visit(target.node, target.base, depth + 1);
      }
      for (const key of ['allOf', 'anyOf', 'oneOf'] as const) {
        const list = node[key];
        if (Array.isArray(list)) for (const branch of list) if (isSchemaNode(branch)) visit(branch, base, depth + 1);
      }
      for (const key of ['if', 'then', 'else'] as const) {
        const branch = node[key];
        if (isSchemaNode(branch)) visit(branch, base, depth + 1);
      }
      if (isObject(node.dependentSchemas)) for (const branch of Object.values(node.dependentSchemas)) if (isSchemaNode(branch)) visit(branch, base, depth + 1);
    };
    if (kind === 'record') {
      visit(doc.schema, doc.base, 0);
      return names.size;
    }
    // The records of a table are described by its "items", wherever the parts of the index schema put them.
    for (const part of this.conjuncts(doc.schema, doc.base)) {
      if (isObject(part.node) && isSchemaNode(part.node.items)) visit(part.node.items, part.base, 0);
    }
    return names.size;
  }

  private shapeOf(doc: LoadedDocument): 'table' | 'record' | undefined {
    // The document with what it refers to at the top and the members of its allOf: a table may be
    // written as another table with something added.
    const parts = this.conjuncts(doc.schema, doc.base)
      .map((part) => part.node)
      .filter(isObject);
    if (parts.length === 0) return undefined;
    const types = parts.flatMap((part) => (part.type === undefined ? [] : Array.isArray(part.type) ? part.type : [part.type]));
    // "items" that is itself a list is not a schema keyword of 2020-12: such a document is data that happens to use the word.
    if (types.includes('array') || (types.length === 0 && parts.some((part) => isSchemaNode(part.items)))) return 'table';
    if (types.includes('object') || parts.some((part) => isObject(part.properties)) || (types.length === 0 && parts.some((part) => Array.isArray(part.allOf)))) {
      return 'record';
    }
    return undefined;
  }

  /**
   * Pick the entry-point schema. With `selector` (a file name, the end of a path, `$id` or title)
   * that document is used; otherwise there must be exactly one candidate.
   */
  selectRoot(selector?: string): { located: Located; candidate: RootCandidate } {
    const candidates = this.findRoots();
    const listed = (list: readonly RootCandidate[]): string => {
      const width = Math.min(48, Math.max(...list.map((c) => c.name.length)));
      return list
        .map((c) => `  ${c.name.padEnd(width)}  ${c.title ? `${c.title}, ` : ''}${c.variables === 1 ? '1 variable' : `${c.variables} variables`}`)
        .join('\n');
    };
    if (selector !== undefined) {
      if (typeof selector !== 'string') {
        throw new SchemaSimError('schema', `"root" must be text (a file name, $id or title of the table schema), not ${JSON.stringify(selector)}.`, { candidates });
      }
      const found = this.matching(selector);
      if (found.length > 1) {
        throw new SchemaSimError(
          'schema',
          `"${selector}" names ${found.length} schema documents: ${found.map((d) => this.shortPath(d).join('/') || d.label).join(', ')}. Give more of the path of the one you mean.`,
          { candidates, matches: found.map((d) => d.label) },
        );
      }
      const doc = found[0];
      if (!doc) {
        const tables = candidates.length > 0 ? ` The ${candidates.length === 1 ? 'table' : 'tables'} of this schema set:\n${listed(candidates)}` : ` Available: ${this.uris.join(', ')}.`;
        throw new SchemaSimError('schema', `No schema document matches "${selector}".${tables}`, { candidates });
      }
      const kind = this.shapeOf(doc);
      if (!kind) {
        throw new SchemaSimError('schema', `${doc.label} does not describe a table (an array of objects) or a record (an object).`);
      }
      return { located: { node: doc.schema, base: doc.base }, candidate: this.candidate(doc, kind) };
    }
    if (candidates.length === 0) {
      throw new SchemaSimError(
        'schema',
        'None of the schema documents describes a table. Expected an index schema with "type": "array" whose "items" describe one record.',
      );
    }
    if (candidates.length > 1) {
      throw new SchemaSimError(
        'schema',
        `These schema files describe ${candidates.length} tables. Say which one to simulate with the option "root" (--root on the command line), by any of these names:\n${listed(candidates)}`,
        { candidates },
      );
    }
    const candidate = candidates[0]!;
    const doc = this.docs.find((d) => d.label === candidate.uri)!;
    return { located: { node: doc.schema, base: doc.base }, candidate };
  }
}
