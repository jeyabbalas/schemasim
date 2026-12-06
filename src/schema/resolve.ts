/**
 * A set of JSON Schema documents and `$ref` resolution between them.
 *
 * Schemify-style packages spread one table over an index file, category files and a shared
 * `common/defs.json`. Documents carry absolute `$id`s and point at each other with relative
 * `$ref`s. References are resolved the way JSON Schema 2020-12 prescribes — against the
 * `$id` in scope — and, when that fails (files moved, `$id`s missing, a browser upload that
 * only knows file names), against where the document was loaded from, and finally by
 * matching the trailing path segments. The last resort is reported as a warning.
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
  return stripFragment(new URL(path.split('/').map(encodeURIComponent).join('/'), LOCAL_BASE).href);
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
}

function isSchemaNode(value: unknown): value is SchemaNode {
  return typeof value === 'boolean' || isObject(value);
}

export class SchemaSet {
  private readonly docs: LoadedDocument[] = [];
  private readonly resources = new Map<string, Resource>();
  private readonly anchors = new Map<string, Located>();
  private readonly refCache = new Map<string, Located>();
  /** Non-fatal problems found while loading or resolving (e.g. a reference matched by file name only). */
  readonly warnings: string[] = [];

  constructor(documents: readonly SchemaDocument[]) {
    if (documents.length === 0) throw new SchemaSimError('schema', 'No JSON Schema documents were provided.');
    for (const doc of documents) {
      if (!isSchemaNode(doc.schema)) {
        throw new SchemaSimError('schema', `${doc.uri}: a JSON Schema must be an object or a boolean.`);
      }
      const retrieval = toAbsoluteUri(doc.uri);
      const loaded: LoadedDocument = { label: doc.uri, retrieval, base: retrieval, schema: doc.schema };
      if (isObject(doc.schema) && typeof doc.schema.$id === 'string') {
        loaded.base = stripFragment(resolveUri(doc.schema.$id, retrieval) ?? doc.schema.$id);
      }
      this.docs.push(loaded);
      if (!this.resources.has(retrieval)) this.resources.set(retrieval, { node: doc.schema, base: loaded.base, doc: loaded });
    }
    // `$id`s take precedence over retrieval URIs, so register them in a second pass.
    for (const doc of this.docs) this.index(doc.schema, doc.retrieval, doc, true);
  }

  /** Labels of the loaded documents. */
  get uris(): string[] {
    return this.docs.map((d) => d.label);
  }

  /** The root schema of a document, with its base URI. */
  document(uri: string): Located | undefined {
    const doc = this.findDocument(uri);
    return doc ? { node: doc.schema, base: doc.base } : undefined;
  }

  private findDocument(selector: string): LoadedDocument | undefined {
    const absolute = toAbsoluteUri(selector);
    const exact = this.docs.filter(
      (d) => d.label === selector || d.retrieval === absolute || d.base === selector || d.base === absolute,
    );
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return undefined;
    // Otherwise match on the file name, with or without extensions, or on the title.
    const want = selector.toLowerCase();
    const loose = this.docs.filter((d) => {
      const names = [d.retrieval, d.base].map((u) => decodeURIComponent(pathSegments(u).pop() ?? '').toLowerCase());
      const stems = names.flatMap((n) => [n, n.replace(/\.json$/, ''), n.replace(/(\.schema)?\.json$/, '')]);
      const title = isObject(d.schema) && typeof d.schema.title === 'string' ? d.schema.title.toLowerCase() : undefined;
      return stems.includes(want) || title === want;
    });
    return loose.length === 1 ? loose[0] : undefined;
  }

  /** Register every `$id` and `$anchor` below `node`. */
  private index(node: SchemaNode, base: string, doc: LoadedDocument, isRoot = false): void {
    if (!isObject(node)) return;
    if (typeof node.$id === 'string') {
      const id = resolveUri(node.$id, base);
      if (id !== undefined) {
        base = stripFragment(id);
        const existing = this.resources.get(base);
        if (existing && existing.node !== node && existing.doc !== doc && existing.doc.base === base) {
          this.warnings.push(`Two documents declare the same $id ${base}: ${existing.doc.label} and ${doc.label}. Using the first.`);
        } else {
          this.resources.set(base, { node, base, doc });
        }
      }
    } else if (isRoot) {
      base = doc.retrieval;
    }
    for (const key of ['$anchor', '$dynamicAnchor'] as const) {
      const anchor = node[key];
      if (typeof anchor === 'string') this.anchors.set(`${base}#${anchor}`, { node, base });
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
    const located = this.lookup(ref, base);
    if (!located) {
      throw new SchemaSimError(
        'schema',
        `Cannot resolve $ref "${ref}" (from ${this.describe(base)}). ` +
          `Make sure the referenced file is part of the schema set; loaded documents: ${this.uris.join(', ')}.`,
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
    return resource ? resource.doc.label : base;
  }

  private lookup(ref: string, base: string): Located | undefined {
    const hash = ref.indexOf('#');
    const refPath = hash < 0 ? ref : ref.slice(0, hash);
    const fragment = hash < 0 ? '' : ref.slice(hash + 1);
    let resource: Resource | undefined;
    if (refPath === '') {
      resource = this.resources.get(base);
    } else {
      const target = resolveUri(refPath, base);
      if (target !== undefined) resource = this.resources.get(stripFragment(target));
      if (!resource) {
        // The `$id` in scope did not lead anywhere: try relative to where the referring file was loaded from.
        const from = this.resources.get(base)?.doc;
        if (from && from.retrieval !== base) {
          const viaFile = resolveUri(refPath, from.retrieval);
          if (viaFile !== undefined) resource = this.resources.get(stripFragment(viaFile));
        }
      }
      if (!resource) resource = this.matchBySuffix(target ?? refPath, ref);
    }
    if (!resource) return undefined;
    if (fragment === '') return { node: resource.node, base: resource.base };
    let decoded = fragment;
    try {
      decoded = decodeURIComponent(fragment);
    } catch {
      // keep the raw fragment
    }
    if (decoded.startsWith('/')) return this.walkPointer(resource, decoded);
    return this.anchors.get(`${resource.base}#${decoded}`);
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
    const note = `$ref "${ref}" was matched to ${best.doc.label} by file name; its $id or location does not match exactly.`;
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
   * Schemas that can be the entry point of a table: array-of-records schemas (or, failing
   * that, object schemas) that no other document refers to.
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
    const describe = (doc: LoadedDocument, kind: 'table' | 'record'): RootCandidate => {
      const candidate: RootCandidate = { uri: doc.label, kind };
      if (isObject(doc.schema)) {
        if (typeof doc.schema.$id === 'string') candidate.id = doc.base;
        if (typeof doc.schema.title === 'string') candidate.title = doc.schema.title;
      }
      return candidate;
    };
    const free = this.docs.filter((d) => !referenced.has(d));
    const tables = free.filter((d) => this.shapeOf(d) === 'table');
    if (tables.length > 0) return tables.map((d) => describe(d, 'table'));
    const referencedTables = this.docs.filter((d) => this.shapeOf(d) === 'table');
    if (referencedTables.length > 0) return referencedTables.map((d) => describe(d, 'table'));
    return free.filter((d) => this.shapeOf(d) === 'record').map((d) => describe(d, 'record'));
  }

  private shapeOf(doc: LoadedDocument): 'table' | 'record' | undefined {
    let node: SchemaNode = doc.schema;
    let base = doc.base;
    // Look through a bare top-level $ref.
    for (let hops = 0; hops < 8 && isObject(node) && typeof node.$ref === 'string'; hops++) {
      const next = this.tryResolve(node.$ref, base);
      if (!next) break;
      if (node.type !== undefined || node.items !== undefined || node.properties !== undefined) break;
      node = next.node;
      base = next.base;
    }
    if (!isObject(node)) return undefined;
    const types = Array.isArray(node.type) ? node.type : [node.type];
    if (types.includes('array') || (node.type === undefined && node.items !== undefined)) return 'table';
    if (types.includes('object') || node.properties !== undefined || (node.type === undefined && Array.isArray(node.allOf))) {
      return 'record';
    }
    return undefined;
  }

  /**
   * Pick the entry-point schema. With `selector` (a file name, `$id` or title) that document is
   * used; otherwise there must be exactly one candidate.
   */
  selectRoot(selector?: string): { located: Located; candidate: RootCandidate } {
    const candidates = this.findRoots();
    if (selector !== undefined) {
      if (typeof selector !== 'string') {
        throw new SchemaSimError('schema', `"root" must be text (a file name, $id or title of the table schema), not ${JSON.stringify(selector)}.`, { candidates });
      }
      const doc = this.findDocument(selector);
      if (!doc) {
        throw new SchemaSimError(
          'schema',
          `No schema document matches "${selector}". Available: ${this.uris.join(', ')}.`,
          { candidates },
        );
      }
      const kind = this.shapeOf(doc);
      if (!kind) {
        throw new SchemaSimError('schema', `${doc.label} does not describe a table (an array of objects) or a record (an object).`);
      }
      const candidate: RootCandidate = { uri: doc.label, kind };
      if (isObject(doc.schema) && typeof doc.schema.$id === 'string') candidate.id = doc.base;
      if (isObject(doc.schema) && typeof doc.schema.title === 'string') candidate.title = doc.schema.title;
      return { located: { node: doc.schema, base: doc.base }, candidate };
    }
    if (candidates.length === 0) {
      throw new SchemaSimError(
        'schema',
        'None of the schema documents describes a table. Expected an index schema with "type": "array" whose "items" describe one record.',
      );
    }
    if (candidates.length > 1) {
      const list = candidates.map((c) => `  - ${c.uri}${c.title ? ` ("${c.title}")` : ''}`).join('\n');
      throw new SchemaSimError(
        'schema',
        `The schema set contains ${candidates.length} index schemas; choose the table to simulate (option "root" / --root):\n${list}`,
        { candidates },
      );
    }
    const candidate = candidates[0]!;
    const doc = this.findDocument(candidate.uri) ?? this.docs.find((d) => d.label === candidate.uri)!;
    return { located: { node: doc.schema, base: doc.base }, candidate };
  }
}
