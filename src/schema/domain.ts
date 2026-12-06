/**
 * Value domains: which JSON values a schema admits, as a set that can be intersected, united
 * and complemented.
 *
 * A domain is kept per JSON type. Numbers and strings are modelled exactly for the keywords
 * that data dictionaries use (`const`, `enum`, bounds, `type: integer`, `pattern`, lengths and
 * every boolean combination of those). Arrays and objects are only tracked as "none / all /
 * some"; their detailed constraints are handled by the structured value plans. When a keyword
 * cannot be represented, the domain is flagged `approx`: it then OVER-approximates the schema,
 * and every candidate must be confirmed with the schema's validator. Nothing in the simulator
 * relies on a domain being exact for correctness, only for efficiency.
 */
import { isObject, type Json, type SchemaNode } from '../json.js';
import { NumSet } from './numset.js';
import type { SchemaSet } from './resolve.js';

// ---------------------------------------------------------------------------------------------
// Strings
// ---------------------------------------------------------------------------------------------

const regexCache = new Map<string, RegExp>();

/** Compile a JSON Schema `pattern` (ECMAScript, Unicode-aware when possible). Cached. */
export function patternRegExp(pattern: string): RegExp {
  let re = regexCache.get(pattern);
  if (!re) {
    try {
      re = new RegExp(pattern, 'u');
    } catch {
      re = new RegExp(pattern);
    }
    regexCache.set(pattern, re);
  }
  return re;
}

/** String length as JSON Schema counts it: in Unicode code points. */
export function codePoints(text: string): number {
  let n = text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n--;
        i++;
      }
    }
  }
  return n;
}

/** One conjunction of string constraints. */
export interface StrLang {
  /** Patterns that must all match (unanchored search, as in JSON Schema). */
  readonly patterns: readonly string[];
  /** Patterns that must not match. */
  readonly notPatterns: readonly string[];
  readonly minLength: number;
  /** `Infinity` when unbounded. */
  readonly maxLength: number;
  /** Individual strings that are excluded. */
  readonly except: ReadonlySet<string>;
  /** `format` annotations in force; hints for generation, not constraints. */
  readonly formats: readonly string[];
}

const NO_STRINGS: ReadonlySet<string> = new Set();
const ANY_LANG: StrLang = { patterns: [], notPatterns: [], minLength: 0, maxLength: Infinity, except: NO_STRINGS, formats: [] };

function langKey(lang: StrLang): string {
  return JSON.stringify([
    [...lang.patterns].sort(),
    [...lang.notPatterns].sort(),
    lang.minLength,
    lang.maxLength === Infinity ? null : lang.maxLength,
    [...lang.except].sort(),
    [...lang.formats].sort(),
  ]);
}

function langHas(lang: StrLang, text: string): boolean {
  if (lang.except.has(text)) return false;
  if (lang.minLength > 0 || lang.maxLength !== Infinity) {
    const n = codePoints(text);
    if (n < lang.minLength || n > lang.maxLength) return false;
  }
  for (const p of lang.patterns) if (!patternRegExp(p).test(text)) return false;
  for (const p of lang.notPatterns) if (patternRegExp(p).test(text)) return false;
  return true;
}

function langIsUnconstrained(lang: StrLang): boolean {
  return (
    lang.patterns.length === 0 &&
    lang.notPatterns.length === 0 &&
    lang.minLength <= 0 &&
    lang.maxLength === Infinity &&
    lang.except.size === 0
  );
}

function unionOfStrings<T>(a: Iterable<T>, b: Iterable<T>): T[] {
  return [...new Set([...a, ...b])];
}

function langIntersect(a: StrLang, b: StrLang): StrLang | undefined {
  const minLength = Math.max(a.minLength, b.minLength);
  const maxLength = Math.min(a.maxLength, b.maxLength);
  if (minLength > maxLength) return undefined;
  const patterns = unionOfStrings(a.patterns, b.patterns);
  const notPatterns = unionOfStrings(a.notPatterns, b.notPatterns);
  // A pattern that is both required and forbidden admits nothing.
  for (const p of patterns) if (notPatterns.includes(p)) return undefined;
  return {
    patterns,
    notPatterns,
    minLength,
    maxLength,
    except: a.except.size === 0 ? b.except : b.except.size === 0 ? a.except : new Set([...a.except, ...b.except]),
    formats: unionOfStrings(a.formats, b.formats),
  };
}

/** A set of strings: explicit literals plus a union of constrained "languages". */
export class StrSet {
  private constructor(
    /** Literal members. */
    readonly finite: ReadonlySet<string>,
    /** Further members: any string satisfying one of these constraint sets. */
    readonly langs: readonly StrLang[],
  ) {}

  private static readonly NONE = new StrSet(NO_STRINGS, []);
  private static readonly ALL = new StrSet(NO_STRINGS, [ANY_LANG]);

  static none(): StrSet {
    return StrSet.NONE;
  }

  static all(): StrSet {
    return StrSet.ALL;
  }

  static of(...values: string[]): StrSet {
    return values.length === 0 ? StrSet.NONE : new StrSet(new Set(values), []);
  }

  /** Strings satisfying the given constraints. */
  static lang(constraints: Partial<StrLang>): StrSet {
    const lang: StrLang = { ...ANY_LANG, ...constraints };
    if (lang.minLength > lang.maxLength) return StrSet.NONE;
    return StrSet.build(NO_STRINGS, [lang]);
  }

  private static build(finite: ReadonlySet<string>, langs: readonly StrLang[]): StrSet {
    const seen = new Set<string>();
    const kept: StrLang[] = [];
    for (const lang of langs) {
      if (langIsUnconstrained(lang) && lang.formats.length === 0) return StrSet.ALL;
      const key = langKey(lang);
      if (seen.has(key)) continue;
      seen.add(key);
      kept.push(lang);
    }
    let literals = finite;
    if (kept.length > 0 && finite.size > 0) {
      // Literals already covered by a language are redundant.
      const extra = [...finite].filter((text) => !kept.some((lang) => langHas(lang, text)));
      if (extra.length !== finite.size) literals = new Set(extra);
    }
    if (literals.size === 0 && kept.length === 0) return StrSet.NONE;
    return new StrSet(literals, kept);
  }

  has(text: string): boolean {
    if (this.finite.has(text)) return true;
    for (const lang of this.langs) if (langHas(lang, text)) return true;
    return false;
  }

  /** True when the set certainly has no members. (A language part is assumed non-empty.) */
  get isEmpty(): boolean {
    return this.finite.size === 0 && this.langs.length === 0;
  }

  /** True when the set is just a list of literals. */
  get isFinite(): boolean {
    return this.langs.length === 0;
  }

  get isAll(): boolean {
    return this === StrSet.ALL;
  }

  intersect(other: StrSet): StrSet {
    if (this.isAll) return other;
    if (other.isAll) return this;
    if (this.isEmpty || other.isEmpty) return StrSet.NONE;
    const finite = new Set<string>();
    for (const text of this.finite) if (other.has(text)) finite.add(text);
    for (const text of other.finite) if (this.has(text)) finite.add(text);
    const langs: StrLang[] = [];
    for (const a of this.langs) {
      for (const b of other.langs) {
        const both = langIntersect(a, b);
        if (both) langs.push(both);
      }
    }
    return StrSet.build(finite, langs);
  }

  union(other: StrSet): StrSet {
    if (this.isEmpty) return other;
    if (other.isEmpty) return this;
    if (this.isAll || other.isAll) return StrSet.ALL;
    return StrSet.build(new Set([...this.finite, ...other.finite]), [...this.langs, ...other.langs]);
  }

  complement(): StrSet {
    if (this.isEmpty) return StrSet.ALL;
    if (this.isAll) return StrSet.NONE;
    let result = this.finite.size === 0 ? StrSet.ALL : StrSet.build(NO_STRINGS, [{ ...ANY_LANG, except: this.finite }]);
    for (const lang of this.langs) {
      // not (p1 and p2 and length in [a, b] and not in E)  =  not p1 | not p2 | too short | too long | in E
      const parts: StrLang[] = [];
      for (const p of lang.patterns) parts.push({ ...ANY_LANG, notPatterns: [p] });
      for (const p of lang.notPatterns) parts.push({ ...ANY_LANG, patterns: [p] });
      if (lang.minLength > 0) parts.push({ ...ANY_LANG, maxLength: lang.minLength - 1 });
      if (lang.maxLength !== Infinity) parts.push({ ...ANY_LANG, minLength: lang.maxLength + 1 });
      result = result.intersect(StrSet.build(lang.except, parts));
      if (result.isEmpty) break;
    }
    return result;
  }

  key(): string {
    return `${JSON.stringify([...this.finite].sort())}${this.langs.map(langKey).sort().join('')}`;
  }
}

// ---------------------------------------------------------------------------------------------
// Domains
// ---------------------------------------------------------------------------------------------

/** How much of a structured type (arrays, objects) a domain admits. */
export const TRI_NONE = 0;
export const TRI_ALL = 1;
/** Some, subject to constraints this module does not model. */
export const TRI_SOME = 2;
export type Tri = 0 | 1 | 2;

export interface Domain {
  /** `null` is a member. */
  readonly nul: boolean;
  /** Bit 1: `false` is a member. Bit 2: `true` is a member. */
  readonly bool: number;
  readonly num: NumSet;
  readonly str: StrSet;
  readonly arr: Tri;
  readonly obj: Tri;
  /** The true set may be smaller than what is represented; confirm candidates with a validator. */
  readonly approx: boolean;
  /** `multipleOf` values in force (sampling hints; also the reason for `approx`). */
  readonly multipleOf: readonly number[];
}

const EMPTY_LIST: readonly number[] = [];

export const DOMAIN_ALL: Domain = {
  nul: true,
  bool: 3,
  num: NumSet.all(),
  str: StrSet.all(),
  arr: TRI_ALL,
  obj: TRI_ALL,
  approx: false,
  multipleOf: EMPTY_LIST,
};

export const DOMAIN_NONE: Domain = {
  nul: false,
  bool: 0,
  num: NumSet.empty(),
  str: StrSet.none(),
  arr: TRI_NONE,
  obj: TRI_NONE,
  approx: false,
  multipleOf: EMPTY_LIST,
};

function triAnd(a: Tri, b: Tri): Tri {
  if (a === TRI_NONE || b === TRI_NONE) return TRI_NONE;
  if (a === TRI_ALL) return b;
  if (b === TRI_ALL) return a;
  return TRI_SOME;
}

function triOr(a: Tri, b: Tri): Tri {
  if (a === TRI_ALL || b === TRI_ALL) return TRI_ALL;
  if (a === TRI_NONE) return b;
  if (b === TRI_NONE) return a;
  return TRI_SOME;
}

function triNot(a: Tri): Tri {
  return a === TRI_NONE ? TRI_ALL : a === TRI_ALL ? TRI_NONE : TRI_SOME;
}

function mergeMultiples(a: readonly number[], b: readonly number[]): readonly number[] {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  return [...new Set([...a, ...b])];
}

export function intersectDomains(a: Domain, b: Domain): Domain {
  if (a === DOMAIN_ALL) return b;
  if (b === DOMAIN_ALL) return a;
  return {
    nul: a.nul && b.nul,
    bool: a.bool & b.bool,
    num: a.num.intersect(b.num),
    str: a.str.intersect(b.str),
    arr: triAnd(a.arr, b.arr),
    obj: triAnd(a.obj, b.obj),
    approx: a.approx || b.approx,
    multipleOf: mergeMultiples(a.multipleOf, b.multipleOf),
  };
}

export function uniteDomains(a: Domain, b: Domain): Domain {
  if (a === DOMAIN_NONE) return b;
  if (b === DOMAIN_NONE) return a;
  return {
    nul: a.nul || b.nul,
    bool: a.bool | b.bool,
    num: a.num.union(b.num),
    str: a.str.union(b.str),
    arr: triOr(a.arr, b.arr),
    obj: triOr(a.obj, b.obj),
    approx: a.approx || b.approx,
    // A grid only survives a union when both sides share it.
    multipleOf: a.multipleOf.length > 0 && b.multipleOf.length > 0 ? mergeMultiples(a.multipleOf, b.multipleOf) : EMPTY_LIST,
  };
}

/**
 * The complement. For an approximate domain the complement of an over-approximation would be an
 * under-approximation, so the result is "anything, to be confirmed by validation".
 */
export function complementDomain(a: Domain): Domain {
  if (a.approx) return { ...DOMAIN_ALL, approx: true };
  return {
    nul: !a.nul,
    bool: a.bool ^ 3,
    num: a.num.complement(),
    str: a.str.complement(),
    arr: triNot(a.arr),
    obj: triNot(a.obj),
    approx: false,
    multipleOf: EMPTY_LIST,
  };
}

/** The domain holding exactly one JSON value (arrays and objects are tracked only as "some"). */
export function domainOfValue(value: Json): Domain {
  if (value === null) return { ...DOMAIN_NONE, nul: true };
  switch (typeof value) {
    case 'boolean':
      return { ...DOMAIN_NONE, bool: value ? 2 : 1 };
    case 'number':
      return { ...DOMAIN_NONE, num: NumSet.of(value) };
    case 'string':
      return { ...DOMAIN_NONE, str: StrSet.of(value) };
    default:
      return Array.isArray(value) ? { ...DOMAIN_NONE, arr: TRI_SOME } : { ...DOMAIN_NONE, obj: TRI_SOME };
  }
}

/** Is the domain certainly empty? */
export function domainIsEmpty(d: Domain): boolean {
  return !d.nul && d.bool === 0 && d.num.isEmpty && d.str.isEmpty && d.arr === TRI_NONE && d.obj === TRI_NONE;
}

/**
 * Membership as far as the domain can tell: exact for null, booleans, numbers and strings of a
 * non-approximate domain; "possibly" for arrays and objects.
 */
export function domainHas(d: Domain, value: Json): boolean {
  if (value === null) return d.nul;
  switch (typeof value) {
    case 'boolean':
      return (d.bool & (value ? 2 : 1)) !== 0;
    case 'number':
      return d.num.has(value);
    case 'string':
      return d.str.has(value);
    default:
      return (Array.isArray(value) ? d.arr : d.obj) !== TRI_NONE;
  }
}

/** The JSON types that have at least one (possible) member. */
export function domainTypes(d: Domain): Array<'null' | 'boolean' | 'number' | 'string' | 'array' | 'object'> {
  const types: Array<'null' | 'boolean' | 'number' | 'string' | 'array' | 'object'> = [];
  if (d.nul) types.push('null');
  if (d.bool !== 0) types.push('boolean');
  if (!d.num.isEmpty) types.push('number');
  if (!d.str.isEmpty) types.push('string');
  if (d.arr !== TRI_NONE) types.push('array');
  if (d.obj !== TRI_NONE) types.push('object');
  return types;
}

const TYPE_DOMAINS: Record<string, Domain> = {
  null: { ...DOMAIN_NONE, nul: true },
  boolean: { ...DOMAIN_NONE, bool: 3 },
  number: { ...DOMAIN_NONE, num: NumSet.all() },
  integer: { ...DOMAIN_NONE, num: NumSet.integers() },
  string: { ...DOMAIN_NONE, str: StrSet.all() },
  array: { ...DOMAIN_NONE, arr: TRI_ALL },
  object: { ...DOMAIN_NONE, obj: TRI_ALL },
};

const ARRAY_KEYWORDS = ['items', 'prefixItems', 'contains', 'minItems', 'maxItems', 'uniqueItems', 'minContains', 'maxContains', 'unevaluatedItems'];
const OBJECT_KEYWORDS = [
  'properties',
  'required',
  'additionalProperties',
  'patternProperties',
  'propertyNames',
  'minProperties',
  'maxProperties',
  'dependentRequired',
  'dependentSchemas',
  'unevaluatedProperties',
  'dependencies',
];

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Computes (and caches) the domain of schema nodes within one schema set. */
export class Domains {
  private readonly cache = new WeakMap<object, Domain>();
  private readonly inProgress = new WeakSet<object>();

  constructor(private readonly set: SchemaSet) {}

  /** The values admitted by `node`, whose relative `$ref`s resolve against `base`. */
  of(node: SchemaNode, base: string): Domain {
    if (node === true) return DOMAIN_ALL;
    if (node === false) return DOMAIN_NONE;
    const cached = this.cache.get(node);
    if (cached) return cached;
    if (this.inProgress.has(node)) return { ...DOMAIN_ALL, approx: true }; // recursive schema
    this.inProgress.add(node);
    try {
      const domain = this.compute(node, base);
      this.cache.set(node, domain);
      return domain;
    } finally {
      this.inProgress.delete(node);
    }
  }

  private compute(node: Record<string, unknown>, base: string): Domain {
    if (typeof node.$id === 'string') {
      try {
        base = new URL(node.$id, base).href.split('#')[0]!;
      } catch {
        // keep the current base
      }
    }
    let d: Domain = DOMAIN_ALL;
    const and = (other: Domain): void => {
      d = intersectDomains(d, other);
    };

    if (typeof node.$ref === 'string') {
      const target = this.set.resolve(node.$ref, base);
      and(this.of(target.node, target.base));
    }
    if (typeof node.$dynamicRef === 'string' || typeof node.$recursiveRef === 'string') {
      and({ ...DOMAIN_ALL, approx: true });
    }

    if (node.type !== undefined) {
      const names = Array.isArray(node.type) ? node.type : [node.type];
      let allowed: Domain = DOMAIN_NONE;
      for (const name of names) {
        const t = typeof name === 'string' ? TYPE_DOMAINS[name] : undefined;
        if (t) allowed = uniteDomains(allowed, t);
      }
      and(allowed);
    }
    if (Object.prototype.hasOwnProperty.call(node, 'const')) and(domainOfValue(node.const as Json));
    if (Array.isArray(node.enum)) {
      let allowed: Domain = DOMAIN_NONE;
      for (const value of node.enum) allowed = uniteDomains(allowed, domainOfValue(value as Json));
      and(allowed);
    }

    // Numeric keywords constrain numbers only; values of other types pass.
    const minimum = finiteNumber(node.minimum);
    const maximum = finiteNumber(node.maximum);
    const exclusiveMinimum = finiteNumber(node.exclusiveMinimum);
    const exclusiveMaximum = finiteNumber(node.exclusiveMaximum);
    if (minimum !== undefined || maximum !== undefined || exclusiveMinimum !== undefined || exclusiveMaximum !== undefined) {
      const spec: { minimum?: number; maximum?: number; exclusiveMinimum?: number; exclusiveMaximum?: number } = {};
      if (minimum !== undefined) spec.minimum = minimum;
      if (maximum !== undefined) spec.maximum = maximum;
      if (exclusiveMinimum !== undefined) spec.exclusiveMinimum = exclusiveMinimum;
      if (exclusiveMaximum !== undefined) spec.exclusiveMaximum = exclusiveMaximum;
      and({ ...DOMAIN_ALL, num: NumSet.range(spec) });
    }
    const multipleOf = finiteNumber(node.multipleOf);
    if (multipleOf !== undefined && multipleOf > 0) {
      if (multipleOf === 1) {
        and({ ...DOMAIN_ALL, num: NumSet.integers() });
      } else {
        and({
          ...DOMAIN_ALL,
          num: Number.isInteger(multipleOf) ? NumSet.integers() : NumSet.all(),
          approx: true,
          multipleOf: [multipleOf],
        });
      }
    }

    // String keywords constrain strings only.
    const minLength = finiteNumber(node.minLength);
    const maxLength = finiteNumber(node.maxLength);
    const pattern = typeof node.pattern === 'string' ? node.pattern : undefined;
    const format = typeof node.format === 'string' ? node.format : undefined;
    if (minLength !== undefined || maxLength !== undefined || pattern !== undefined || format !== undefined) {
      const lang: { -readonly [K in keyof StrLang]?: StrLang[K] } = {};
      if (minLength !== undefined) lang.minLength = Math.max(0, minLength);
      if (maxLength !== undefined) lang.maxLength = maxLength;
      if (pattern !== undefined) lang.patterns = [pattern];
      if (format !== undefined) lang.formats = [format];
      and({ ...DOMAIN_ALL, str: StrSet.lang(lang) });
    }

    // Arrays and objects: remember only that constraints exist.
    if (ARRAY_KEYWORDS.some((k) => node[k] !== undefined)) and({ ...DOMAIN_ALL, arr: TRI_SOME });
    if (OBJECT_KEYWORDS.some((k) => node[k] !== undefined)) and({ ...DOMAIN_ALL, obj: TRI_SOME });

    // An entry that is not a schema (a number, text, null) is left to the validator compiler,
    // which refuses it with a message that names the keyword and where it is.
    if (Array.isArray(node.allOf)) {
      for (const sub of node.allOf) if (isSchemaNode(sub)) and(this.of(sub, base));
    }
    if (Array.isArray(node.anyOf)) {
      let any: Domain = DOMAIN_NONE;
      for (const sub of node.anyOf) if (isSchemaNode(sub)) any = uniteDomains(any, this.of(sub, base));
      and(any);
    }
    if (Array.isArray(node.oneOf)) {
      and(this.exactlyOne(node.oneOf.filter(isSchemaNode).map((sub) => this.of(sub, base))));
    }
    if (isSchemaNode(node.not)) and(complementDomain(this.of(node.not, base)));
    if (isSchemaNode(node.if) && (node.then !== undefined || node.else !== undefined)) {
      const condition = this.of(node.if, base);
      const thenDomain = isSchemaNode(node.then) ? this.of(node.then, base) : DOMAIN_ALL;
      const elseDomain = isSchemaNode(node.else) ? this.of(node.else, base) : DOMAIN_ALL;
      and(
        uniteDomains(
          intersectDomains(condition, thenDomain),
          intersectDomains(complementDomain(condition), elseDomain),
        ),
      );
    }
    return d;
  }

  /** Values that belong to exactly one of the given domains (`oneOf`). */
  private exactlyOne(branches: readonly Domain[]): Domain {
    let seen: Domain = DOMAIN_NONE;
    let repeated: Domain = DOMAIN_NONE;
    let approx = false;
    for (const branch of branches) {
      approx = approx || branch.approx;
      repeated = uniteDomains(repeated, intersectDomains(seen, branch));
      seen = uniteDomains(seen, branch);
    }
    if (approx) return { ...seen, approx: true };
    return intersectDomains(seen, complementDomain(repeated));
  }
}

/** Is this a schema at all: an object of keywords, or a boolean? */
function isSchemaNode(node: unknown): node is SchemaNode {
  return typeof node === 'boolean' || isObject(node);
}

/** Is this a (non-boolean) schema object? */
export function isSchemaObject(node: unknown): node is Record<string, unknown> {
  return isObject(node);
}
