/**
 * A compiled JSON Schema validator (draft 2020-12).
 *
 * schemasim proves every record it generates against the schema with this validator, which
 * shares no logic with the generator, and it also uses it to evaluate rule conditions and to
 * filter candidate values. It therefore has to be both exact and fast.
 *
 * Each schema node is compiled once into a closure (`Check`). Keywords that apply to the same
 * instance are folded together, alternatives that only pin constants become one set lookup, and
 * `unevaluatedProperties` is resolved statically whenever the set of evaluated property names
 * can be known up front — which is the case for schemify-style record schemas that declare
 * their properties in `allOf` → `$ref` category files.
 *
 * `unevaluatedProperties` and `unevaluatedItems` depend on annotations: which properties and
 * items the neighbouring keywords looked at. Where static analysis cannot answer that, a node
 * is compiled a second time in "tracking" mode, in which every in-place applicator records what
 * it evaluated into an {@link Evaluated} collector. Tracking is only paid for where an
 * `unevaluated*` keyword is in dynamic scope.
 *
 * Not supported: `$dynamicRef`, `$dynamicAnchor`, `$recursiveRef`, `$recursiveAnchor` (compiling
 * a schema that uses them throws). `$vocabulary` and the content keywords are ignored, as are
 * unknown keywords and `x-*` annotations.
 */
import { SchemaSimError } from '../errors.js';
import { isObject, jsonEqual, pointerToken, show, type Json, type JsonObject, type SchemaNode } from '../json.js';
import { formatCheckers } from './formats.js';
import type { SchemaSet } from './resolve.js';

export interface ValidatorOptions {
  /** Treat `format` as an assertion for the formats in formats.ts (default false: annotation only, as 2020-12 specifies). */
  assertFormats?: boolean;
}

/** One reason a value is invalid. */
export interface ValidationIssue {
  /** Where in the value, as a path such as `` (root), `/3/age`, `/Pregnancies/0/R0_Preg_Num`. */
  instancePath: string;
  /** The keyword that failed, e.g. "const", "required", "unevaluatedProperties". */
  keyword: string;
  /** Human-readable explanation, e.g. `must be equal to -666`, `missing required property "age"`. */
  message: string;
  /** JSON Pointer-ish location of the failing keyword within the schema set (best effort). */
  schemaPath: string;
}

// ---------------------------------------------------------------------------------------------
// Helpers shared with the generator
// ---------------------------------------------------------------------------------------------

/** Does `value` have the JSON Schema type `type`? `integer` accepts any number with a zero fraction (1.0 is an integer). */
export function matchesType(value: Json, type: string): boolean {
  switch (type) {
    case 'null':
      return value === null;
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'string':
      return typeof value === 'string';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isObject(value);
    default:
      return false;
  }
}

/** Length of a string in Unicode code points, which is what `minLength`/`maxLength` count. */
export function codePointLength(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    // A high surrogate followed by a low surrogate is a single code point.
    if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    count++;
  }
  return count;
}

/** A number as `digits × 10^exponent`, read off its shortest decimal representation. */
function decimalParts(x: number): { digits: bigint; exponent: number } {
  const text = Math.abs(x).toString(); // e.g. "0.0075", "1.5e-7", "1e+21"
  const e = text.indexOf('e');
  const mantissa = e < 0 ? text : text.slice(0, e);
  let exponent = e < 0 ? 0 : Number(text.slice(e + 1));
  const dot = mantissa.indexOf('.');
  if (dot < 0) return { digits: BigInt(mantissa), exponent };
  exponent -= mantissa.length - dot - 1;
  return { digits: BigInt(mantissa.slice(0, dot) + mantissa.slice(dot + 1)), exponent };
}

/**
 * Is `value` an integer multiple of `divisor`?
 *
 * Integers use exact remainder arithmetic. Anything else is decided in decimal, on the digits
 * the numbers were written with, so that 0.0075 is a multiple of 0.0001 and 0.3 of 0.1 (binary
 * floating point says otherwise), and a huge value divided by a tiny divisor cannot overflow.
 */
export function isMultipleOf(value: number, divisor: number): boolean {
  if (!Number.isFinite(value) || !Number.isFinite(divisor) || divisor === 0) return false;
  if (value === 0) return true;
  if (Number.isInteger(value) && Number.isInteger(divisor)) return value % divisor === 0;
  const a = decimalParts(value);
  const b = decimalParts(divisor);
  const exponent = Math.min(a.exponent, b.exponent);
  const scaledValue = a.digits * 10n ** BigInt(a.exponent - exponent);
  const scaledDivisor = b.digits * 10n ** BigInt(b.exponent - exponent);
  return scaledValue % scaledDivisor === 0n;
}

const patternCache = new Map<string, RegExp>();

/**
 * Compile a JSON Schema `pattern`. Patterns are ECMAScript regular expressions in Unicode mode;
 * a pattern that only compiles without the `u` flag (legacy escapes) is accepted that way.
 */
export function compilePattern(pattern: string): RegExp {
  let compiled = patternCache.get(pattern);
  if (compiled === undefined) {
    try {
      compiled = new RegExp(pattern, 'u');
    } catch (unicodeError) {
      try {
        compiled = new RegExp(pattern);
      } catch {
        const reason = unicodeError instanceof Error ? unicodeError.message : String(unicodeError);
        throw new SchemaSimError('schema', `Invalid regular expression ${JSON.stringify(pattern)}: ${reason}`);
      }
    }
    patternCache.set(pattern, compiled);
  }
  return compiled;
}

// ---------------------------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------------------------

/**
 * What the in-place keywords of a schema evaluated on one instance. Only meaningful after the
 * check that filled it returned true: a failed check may leave partial entries behind, so whoever
 * creates a collector discards it on failure.
 */
class Evaluated {
  /** Property names that were evaluated individually. */
  props: Set<string> | null = null;
  /** Every property was evaluated (`additionalProperties`, `unevaluatedProperties`). */
  allProps = false;
  /** Items `[0, prefix)` were evaluated by `prefixItems`. */
  prefix = 0;
  /** Every item was evaluated (`items`, `unevaluatedItems`). */
  allItems = false;
  /** Item indexes that matched `contains`. */
  items: Set<number> | null = null;
}

/** Add everything in `from` to `into`. `from` must not be used afterwards (its sets may be adopted). */
function mergeEvaluated(from: Evaluated, into: Evaluated): void {
  if (from.allProps) into.allProps = true;
  if (from.props !== null) {
    if (into.props === null) into.props = from.props;
    else for (const name of from.props) into.props.add(name);
  }
  if (from.allItems) into.allItems = true;
  if (from.prefix > into.prefix) into.prefix = from.prefix;
  if (from.items !== null) {
    if (into.items === null) into.items = from.items;
    else for (const index of from.items) into.items.add(index);
  }
}

/**
 * A compiled schema. `ev` is present exactly when the check was compiled in tracking mode, in
 * which case it records what it evaluated there.
 */
type Check = (value: Json, ev?: Evaluated) => boolean;
type ObjectCheck = (object: JsonObject, ev?: Evaluated) => boolean;
type ArrayCheck = (array: Json[], ev?: Evaluated) => boolean;

const PASS: Check = () => true;
const FAIL: Check = () => false;

const hasOwn = Object.prototype.hasOwnProperty;

/** Names every object answers to through its prototype (`toString`, `constructor`, …): reading them needs an own-property check. */
function isInherited(name: string): boolean {
  return name in Object.prototype;
}

const T_NULL = 1;
const T_BOOLEAN = 2;
const T_NUMBER = 4;
const T_INTEGER = 8;
const T_STRING = 16;
const T_ARRAY = 32;
const T_OBJECT = 64;

const TYPE_BITS: Readonly<Record<string, number>> = {
  null: T_NULL,
  boolean: T_BOOLEAN,
  number: T_NUMBER,
  integer: T_INTEGER,
  string: T_STRING,
  array: T_ARRAY,
  object: T_OBJECT,
};

const UNSUPPORTED = ['$dynamicRef', '$dynamicAnchor', '$recursiveRef', '$recursiveAnchor'] as const;

/**
 * Keywords that can make a value invalid (or that must not be skipped silently). A schema whose
 * only such keywords are `const`/`enum`/`type` admits a finite set of values.
 */
const ASSERTING = new Set<string>([
  ...UNSUPPORTED,
  '$ref',
  'type',
  'const',
  'enum',
  'multipleOf',
  'maximum',
  'exclusiveMaximum',
  'minimum',
  'exclusiveMinimum',
  'maxLength',
  'minLength',
  'pattern',
  'format',
  'items',
  'additionalItems',
  'prefixItems',
  'contains',
  'minContains',
  'maxContains',
  'maxItems',
  'minItems',
  'uniqueItems',
  'unevaluatedItems',
  'properties',
  'patternProperties',
  'additionalProperties',
  'propertyNames',
  'required',
  'dependentRequired',
  'dependentSchemas',
  'dependencies',
  'maxProperties',
  'minProperties',
  'unevaluatedProperties',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
]);

function malformed(path: string, keyword: string, expected: string): SchemaSimError {
  return new SchemaSimError('schema', `${path}: "${keyword}" must be ${expected}.`);
}

function asSchema(value: unknown, path: string, keyword: string): SchemaNode {
  if (typeof value === 'boolean' || isObject(value)) return value;
  throw malformed(path, keyword, 'a schema (an object or a boolean)');
}

function schemaList(value: unknown, path: string, keyword: string): SchemaNode[] {
  if (!Array.isArray(value)) throw malformed(path, keyword, 'an array of schemas');
  return value.map((member, i) => {
    if (typeof member === 'boolean' || isObject(member)) return member;
    throw malformed(path, keyword, `an array of schemas (objects or booleans); entry ${i + 1} is ${JSON.stringify(member) ?? typeof member}`);
  });
}

function schemaMap(value: unknown, path: string, keyword: string): Array<[string, SchemaNode]> {
  if (!isObject(value)) throw malformed(path, keyword, 'an object whose values are schemas');
  return Object.keys(value).map((name) => [name, asSchema(value[name], path, keyword)]);
}

function stringList(value: unknown, path: string, keyword: string): string[] {
  if (!Array.isArray(value) || value.some((member) => typeof member !== 'string')) {
    throw malformed(path, keyword, 'an array of strings');
  }
  return value as string[];
}

function count(value: unknown, path: string, keyword: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw malformed(path, keyword, 'a non-negative integer');
  }
  return value;
}

/** Resolve a `$id` against the base URI in scope, the same way `SchemaSet` indexes resources. */
function resolveId(id: string, base: string): string {
  try {
    const href = new URL(id, base).href;
    const hash = href.indexOf('#');
    return hash < 0 ? href : href.slice(0, hash);
  } catch {
    return base;
  }
}

/** The base URI in effect inside `node`: its own `$id`, when it has one, resolved against the enclosing schema's base. */
export function ownBase(node: SchemaNode, enclosingBase: string): string {
  return isObject(node) && typeof node.$id === 'string' ? resolveId(node.$id, enclosingBase) : enclosingBase;
}

/** The schema path to report for the target of a `$ref`. */
export function referencePath(ref: string, base: string): string {
  let href = ref;
  try {
    href = new URL(ref, base).href;
  } catch {
    // Keep the reference as written.
  }
  return href.includes('#') ? href : `${href}#`;
}

function typeMask(type: unknown, path: string): number {
  const names = Array.isArray(type) ? type : [type];
  let mask = 0;
  for (const name of names) {
    const bit = typeof name === 'string' && hasOwn.call(TYPE_BITS, name) ? TYPE_BITS[name] : undefined;
    if (bit === undefined) {
      throw new SchemaSimError(
        'schema',
        `${path}: ${JSON.stringify(name)} is not a JSON Schema type (expected null, boolean, number, integer, string, array or object).`,
      );
    }
    mask |= bit;
  }
  return mask;
}

function typeCheck(mask: number): Check {
  switch (mask) {
    case T_STRING:
      return (v) => typeof v === 'string';
    case T_INTEGER:
      return (v) => typeof v === 'number' && Number.isInteger(v);
    case T_NUMBER:
    case T_NUMBER | T_INTEGER:
      return (v) => typeof v === 'number';
    case T_BOOLEAN:
      return (v) => typeof v === 'boolean';
    case T_NULL:
      return (v) => v === null;
    case T_ARRAY:
      return (v) => Array.isArray(v);
    case T_OBJECT:
      return (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
    default:
      break;
  }
  const anyNumber = (mask & T_NUMBER) !== 0;
  const integer = (mask & T_INTEGER) !== 0;
  const string = (mask & T_STRING) !== 0;
  const boolean = (mask & T_BOOLEAN) !== 0;
  const nul = (mask & T_NULL) !== 0;
  const array = (mask & T_ARRAY) !== 0;
  const object = (mask & T_OBJECT) !== 0;
  return (v) => {
    switch (typeof v) {
      case 'string':
        return string;
      case 'number':
        return anyNumber || (integer && Number.isInteger(v));
      case 'boolean':
        return boolean;
      default:
        return v === null ? nul : Array.isArray(v) ? array : object;
    }
  };
}

function isPrimitive(value: Json): value is null | boolean | number | string {
  return value === null || typeof value !== 'object';
}

function constCheck(expected: Json): Check {
  // `===` is JSON Schema equality for primitives: 1 equals 1.0, and -0 equals 0.
  if (isPrimitive(expected)) return (v) => v === expected;
  return (v) => jsonEqual(v, expected);
}

/** A predicate for "equals one of these values" (JSON Schema equality), keyed by type for speed. */
function membership(values: readonly Json[]): (value: Json) => boolean {
  const strings = new Set<string>();
  const numbers = new Set<number>();
  let hasNull = false;
  let hasTrue = false;
  let hasFalse = false;
  const structured: Json[] = [];
  for (const value of values) {
    if (typeof value === 'string') strings.add(value);
    else if (typeof value === 'number') numbers.add(value);
    else if (value === null) hasNull = true;
    else if (value === true) hasTrue = true;
    else if (value === false) hasFalse = true;
    else structured.push(value);
  }
  return (v) => {
    switch (typeof v) {
      case 'string':
        return strings.has(v);
      case 'number':
        return numbers.has(v);
      case 'boolean':
        return v ? hasTrue : hasFalse;
      default:
        if (v === null) return hasNull;
        for (let i = 0; i < structured.length; i++) if (jsonEqual(v, structured[i])) return true;
        return false;
    }
  };
}

/** A canonical text for a JSON value: equal values (JSON Schema equality) get equal text and unequal values differ. */
function canonicalKey(value: Json): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'number':
      return String(value === 0 ? 0 : value);
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    default:
      break;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalKey).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalKey(value[key]!)}`).join(',')}}`;
}

/** Remove duplicates (JSON Schema equality), keeping first occurrences. */
function distinct(values: readonly Json[]): Json[] {
  const seen = new Set<string>();
  const out: Json[] = [];
  for (const value of values) {
    const key = canonicalKey(value);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(value);
    }
  }
  return out;
}

/** `uniqueItems`: are all elements pairwise different? */
function allUnique(array: Json[]): boolean {
  const n = array.length;
  if (n < 2) return true;
  if (n <= 8) {
    for (let i = 1; i < n; i++) {
      const item = array[i]!;
      for (let j = 0; j < i; j++) {
        const other = array[j]!;
        if (item === other || (typeof item === 'object' && typeof other === 'object' && jsonEqual(item, other))) return false;
      }
    }
    return true;
  }
  const seen = new Set<string>();
  for (let i = 0; i < n; i++) {
    const key = canonicalKey(array[i]!);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function conjunction(checks: Check[]): Check {
  switch (checks.length) {
    case 0:
      return PASS;
    case 1:
      return checks[0]!;
    case 2: {
      const [a, b] = checks as [Check, Check];
      return (v, ev) => a(v, ev) && b(v, ev);
    }
    case 3: {
      const [a, b, c] = checks as [Check, Check, Check];
      return (v, ev) => a(v, ev) && b(v, ev) && c(v, ev);
    }
    default: {
      const n = checks.length;
      return (v, ev) => {
        for (let i = 0; i < n; i++) if (!checks[i]!(v, ev)) return false;
        return true;
      };
    }
  }
}

/** Run object-only keyword checks; anything that is not an object passes. */
function objectGuard(checks: ObjectCheck[]): Check {
  if (checks.length === 1) {
    const only = checks[0]!;
    return (v, ev) => typeof v !== 'object' || v === null || Array.isArray(v) || only(v, ev);
  }
  if (checks.length === 2) {
    const [a, b] = checks as [ObjectCheck, ObjectCheck];
    return (v, ev) => typeof v !== 'object' || v === null || Array.isArray(v) || (a(v, ev) && b(v, ev));
  }
  const n = checks.length;
  return (v, ev) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return true;
    for (let i = 0; i < n; i++) if (!checks[i]!(v, ev)) return false;
    return true;
  };
}

/** Run array-only keyword checks; anything that is not an array passes. */
function arrayGuard(checks: ArrayCheck[]): Check {
  const n = checks.length;
  return (v, ev) => {
    if (!Array.isArray(v)) return true;
    for (let i = 0; i < n; i++) if (!checks[i]!(v, ev)) return false;
    return true;
  };
}

interface NumericBounds {
  minimum: number;
  maximum: number;
  exclusiveMinimum: number;
  exclusiveMaximum: number;
  multipleOf: number | undefined;
}

/** Read the numeric keywords of a schema, or undefined when it has none. */
function numericBounds(node: JsonObject, path: string): NumericBounds | undefined {
  const bounds: NumericBounds = {
    minimum: -Infinity,
    maximum: Infinity,
    exclusiveMinimum: -Infinity,
    exclusiveMaximum: Infinity,
    multipleOf: undefined,
  };
  let any = false;
  for (const keyword of ['minimum', 'maximum'] as const) {
    const value = node[keyword];
    if (value === undefined) continue;
    if (typeof value !== 'number') throw malformed(path, keyword, 'a number');
    bounds[keyword] = value;
    any = true;
  }
  for (const [keyword, limit] of [
    ['exclusiveMinimum', 'minimum'],
    ['exclusiveMaximum', 'maximum'],
  ] as const) {
    const value = node[keyword];
    if (value === undefined) continue;
    if (typeof value === 'number') {
      bounds[keyword] = value;
      any = true;
    } else if (typeof value === 'boolean') {
      // Draft-04 spelling: a flag that makes the neighbouring minimum/maximum exclusive.
      const neighbour = node[limit];
      if (value && typeof neighbour === 'number') {
        bounds[keyword] = neighbour;
        any = true;
      }
    } else {
      throw malformed(path, keyword, 'a number');
    }
  }
  const divisor = node.multipleOf;
  if (divisor !== undefined) {
    if (typeof divisor !== 'number' || !(divisor > 0)) throw malformed(path, 'multipleOf', 'a number greater than 0');
    bounds.multipleOf = divisor;
    any = true;
  }
  return any ? bounds : undefined;
}

function numberCheck(bounds: NumericBounds): Check {
  const { minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf } = bounds;
  if (multipleOf === undefined) {
    return (v) =>
      typeof v !== 'number' || (v >= minimum && v <= maximum && v > exclusiveMinimum && v < exclusiveMaximum);
  }
  return (v) =>
    typeof v !== 'number' ||
    (v >= minimum && v <= maximum && v > exclusiveMinimum && v < exclusiveMaximum && isMultipleOf(v, multipleOf));
}

function lengthCheck(min: number, max: number): (text: string) => boolean {
  return (text) => {
    const units = text.length; // UTF-16 code units: at least the number of code points, at most twice it
    if (units < min) return false;
    if (units <= max && units >= 2 * min) return true;
    const points = codePointLength(text);
    return points >= min && points <= max;
  };
}

function requiredCheck(names: string[]): ObjectCheck {
  const guarded = names.map(isInherited);
  if (names.length === 1 && !guarded[0]) {
    const name = names[0]!;
    return (o) => o[name] !== undefined;
  }
  const n = names.length;
  return (o) => {
    for (let i = 0; i < n; i++) {
      const name = names[i]!;
      if (o[name] === undefined || (guarded[i] && !hasOwn.call(o, name))) return false;
    }
    return true;
  };
}

function propertiesCheck(names: string[], checks: Check[], tracking: boolean): ObjectCheck {
  const n = names.length;
  const guarded = names.map(isInherited);
  if (!tracking && !guarded.includes(true)) {
    if (n === 1) {
      const name = names[0]!;
      const check = checks[0]!;
      return (o) => {
        const value = o[name];
        return value === undefined || check(value);
      };
    }
    return (o) => {
      for (let i = 0; i < n; i++) {
        const value = o[names[i]!];
        if (value !== undefined && !checks[i]!(value)) return false;
      }
      return true;
    };
  }
  return (o, ev) => {
    for (let i = 0; i < n; i++) {
      const name = names[i]!;
      const value = o[name];
      if (value === undefined || (guarded[i] && !hasOwn.call(o, name))) continue;
      if (!checks[i]!(value)) return false;
      if (ev !== undefined) (ev.props ??= new Set()).add(name);
    }
    return true;
  };
}

function isPresent(object: JsonObject, name: string, guarded: boolean): boolean {
  return object[name] !== undefined && (!guarded || hasOwn.call(object, name));
}

/** The number of properties of an object, leaving out those whose value is `undefined` (they count as absent). */
function countProperties(object: JsonObject): number {
  let n = 0;
  for (const key in object) if (hasOwn.call(object, key) && object[key] !== undefined) n++;
  return n;
}

function unevaluatedPropertiesPass(value: Json, ev: Evaluated, check: Check): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || ev.allProps) return true;
  const seen = ev.props;
  for (const key in value) {
    if (!hasOwn.call(value, key) || (seen !== null && seen.has(key))) continue;
    const member = value[key];
    if (member !== undefined && !check(member)) return false;
  }
  return true;
}

function unevaluatedItemsPass(value: Json, ev: Evaluated, check: Check): boolean {
  if (!Array.isArray(value) || ev.allItems) return true;
  const seen = ev.items;
  for (let i = ev.prefix; i < value.length; i++) {
    if (seen !== null && seen.has(i)) continue;
    if (!check(value[i]!)) return false;
  }
  return true;
}

/**
 * Which property names a schema evaluates on the instance it is applied to, as far as that can
 * be told without looking at the instance.
 */
interface Coverage {
  /** Names evaluated whenever the schema passes (and the property is present). */
  names: Set<string>;
  /** `patternProperties` sources applied whenever the schema passes. */
  patterns: Set<string>;
  /** Every property is evaluated whenever the schema passes. */
  all: boolean;
  /** Names that a conditional part (anyOf/oneOf branch, if/then/else, dependentSchemas) may evaluate. */
  maybeNames: Set<string>;
  maybePatterns: Set<string>;
  maybeAll: boolean;
  /** The analysis ran into a reference cycle and cannot be trusted. */
  uncertain: boolean;
}

function absorbAlways(into: Coverage, from: Coverage): void {
  for (const name of from.names) into.names.add(name);
  for (const pattern of from.patterns) into.patterns.add(pattern);
  into.all ||= from.all;
  for (const name of from.maybeNames) into.maybeNames.add(name);
  for (const pattern of from.maybePatterns) into.maybePatterns.add(pattern);
  into.maybeAll ||= from.maybeAll;
  into.uncertain ||= from.uncertain;
}

function absorbMaybe(into: Coverage, from: Coverage): void {
  for (const name of from.names) into.maybeNames.add(name);
  for (const name of from.maybeNames) into.maybeNames.add(name);
  for (const pattern of from.patterns) into.maybePatterns.add(pattern);
  for (const pattern of from.maybePatterns) into.maybePatterns.add(pattern);
  into.maybeAll ||= from.all || from.maybeAll;
  into.uncertain ||= from.uncertain;
}

/** Can a conditional part evaluate a property that the unconditional parts do not cover? */
function hasConditionalCoverage(coverage: Coverage): boolean {
  if (coverage.maybeAll) return true;
  for (const pattern of coverage.maybePatterns) if (!coverage.patterns.has(pattern)) return true;
  const always = [...coverage.patterns].map(compilePattern);
  for (const name of coverage.maybeNames) {
    if (!coverage.names.has(name) && !always.some((re) => re.test(name))) return true;
  }
  return false;
}

/** `unevaluatedProperties` when the evaluated names are known statically: it behaves like `additionalProperties`. */
function staticUnevaluatedProperties(coverage: Coverage, check: Check): Check {
  const names = coverage.names;
  const patterns = [...coverage.patterns].map(compilePattern);
  return (v) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return true;
    scan: for (const key in v) {
      if (names.has(key) || !hasOwn.call(v, key)) continue;
      for (let i = 0; i < patterns.length; i++) if (patterns[i]!.test(key)) continue scan;
      const member = v[key];
      if (member !== undefined && !check(member)) return false;
    }
    return true;
  };
}

const markAllProperties: Check = (_value, ev) => {
  if (ev !== undefined) ev.allProps = true;
  return true;
};

const markAllItems: Check = (_value, ev) => {
  if (ev !== undefined) ev.allItems = true;
  return true;
};

interface IssueSink {
  issues: ValidationIssue[];
  limit: number;
}

function typeName(value: Json): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function joinOr(parts: string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]!}`;
}

function showList(values: readonly Json[], max = 12): string {
  const shown = values.slice(0, max).map((value) => show(value, 40));
  return values.length > max ? `${shown.join(', ')}, … (${values.length} values)` : shown.join(', ');
}

// ---------------------------------------------------------------------------------------------
// The validator
// ---------------------------------------------------------------------------------------------

/**
 * Compiles schemas from a {@link SchemaSet} into predicates. One instance caches everything it
 * compiles, so create it once per schema set and reuse it.
 *
 * Values are expected to be plain JSON. A property whose value is `undefined` is treated as absent.
 */
export class Validators {
  private readonly plain = new WeakMap<object, Check>();
  private readonly tracked = new WeakMap<object, Check>();
  private readonly assertFormats: boolean;

  constructor(
    private readonly set: SchemaSet,
    options: ValidatorOptions = {},
  ) {
    this.assertFormats = options.assertFormats === true;
  }

  /**
   * A compiled predicate for the schema `node`. `base` is the base URI in effect inside the node,
   * against which its relative `$ref`s resolve: what `SchemaSet` hands out as `Located.base`. It
   * already accounts for the node's own `$id`, so for a subschema picked out of a located schema
   * by hand it is the parent's base unless that subschema carries an `$id` of its own.
   *
   * Compilation is cached per node object, whatever the base: compile nodes of the schema set
   * rather than copies of them. The predicate looks at its first argument only, so it can be
   * handed to `Array.prototype.every` and the like.
   */
  compile(node: SchemaNode, base: string): (value: Json) => boolean {
    const check = this.compileNode(node, base, `${base}#`, false);
    return (value) => check(value);
  }

  /**
   * Slow path for diagnostics: why is `value` invalid? Returns [] when it is valid, and otherwise
   * up to `limit` issues in the order the schema is walked. `node` and `base` are as for
   * {@link compile}.
   */
  explain(node: SchemaNode, base: string, value: Json, limit = 20): ValidationIssue[] {
    const where = `${base}#`;
    if (this.compileNode(node, base, where, false)(value)) return [];
    const sink: IssueSink = { issues: [], limit: Math.max(1, limit) };
    this.collect(node, base, value, '', where, undefined, sink);
    if (sink.issues.length === 0) {
      sink.issues.push({ instancePath: '', keyword: 'schema', message: 'does not match the schema', schemaPath: where });
    }
    return sink.issues;
  }

  // ----- compilation -------------------------------------------------------------------------

  /** Compile a subschema found inside a schema whose base URI is `enclosingBase`. */
  private descend(node: SchemaNode, enclosingBase: string, path: string, tracking: boolean): Check {
    return this.compileNode(node, ownBase(node, enclosingBase), path, tracking);
  }

  /**
   * Compile `node`. As with `SchemaSet`'s `Located`, `base` is the base URI in effect inside the
   * node, i.e. it already accounts for the node's own `$id`.
   */
  private compileNode(node: SchemaNode, base: string, path: string, tracking: boolean): Check {
    if (node === true) return PASS;
    if (node === false) return FAIL;
    const cache = tracking ? this.tracked : this.plain;
    const cached = cache.get(node);
    if (cached !== undefined) return cached;
    // A schema may refer to itself: hand out a forwarder until the real check exists.
    let target: Check | undefined;
    const forward: Check = (value, ev) => target!(value, ev);
    cache.set(node, forward);
    try {
      target = this.build(node, base, path, tracking);
    } catch (error) {
      cache.delete(node);
      // Subschemas that refer back to this node are compiled and cached already, and they hold the forwarder.
      // Should a caller go on to use one of them, it reports the same problem.
      target = () => {
        throw error;
      };
      throw error;
    }
    cache.set(node, target);
    return target;
  }

  private build(node: JsonObject, base: string, path: string, tracking: boolean): Check {
    for (const keyword of UNSUPPORTED) {
      if (hasOwn.call(node, keyword)) {
        throw new SchemaSimError(
          'schema',
          `${path}: the keyword "${keyword}" is not supported. schemasim validates JSON Schema 2020-12 without dynamic references.`,
        );
      }
    }

    let propertiesMode: 'none' | 'covered' | 'static' | 'dynamic' = 'none';
    let coverage: Coverage | undefined;
    let unevaluatedProperties: Check | undefined;
    if (node.unevaluatedProperties !== undefined) {
      unevaluatedProperties = this.descend(
        asSchema(node.unevaluatedProperties, path, 'unevaluatedProperties'),
        base,
        `${path}/unevaluatedProperties`,
        false,
      );
      coverage = this.coverage(node, base, new Set(), true);
      // Nothing to check when the keyword accepts anything or a neighbour already evaluates every property.
      if (unevaluatedProperties === PASS) propertiesMode = 'covered';
      else if (coverage.uncertain) propertiesMode = 'dynamic';
      else if (coverage.all) propertiesMode = 'covered';
      else propertiesMode = hasConditionalCoverage(coverage) ? 'dynamic' : 'static';
    }

    let itemsMode: 'none' | 'covered' | 'dynamic' = 'none';
    let unevaluatedItems: Check | undefined;
    if (node.unevaluatedItems !== undefined) {
      unevaluatedItems = this.descend(
        asSchema(node.unevaluatedItems, path, 'unevaluatedItems'),
        base,
        `${path}/unevaluatedItems`,
        false,
      );
      // An adjacent `items` schema evaluates every item, leaving nothing unevaluated.
      const coversAll = node.items !== undefined && !Array.isArray(node.items);
      itemsMode = coversAll || unevaluatedItems === PASS ? 'covered' : 'dynamic';
    }

    const needsCollector = propertiesMode === 'dynamic' || itemsMode === 'dynamic';
    const checks = this.keywordChecks(node, base, path, tracking || needsCollector);

    if (!needsCollector) {
      if (propertiesMode === 'static') checks.push(staticUnevaluatedProperties(coverage!, unevaluatedProperties!));
      if (tracking) {
        // A passing `unevaluated*` keyword has itself evaluated whatever was left.
        if (propertiesMode !== 'none') checks.push(markAllProperties);
        if (itemsMode !== 'none') checks.push(markAllItems);
      }
      return conjunction(checks);
    }

    const body = conjunction(checks);
    const staticProperties =
      propertiesMode === 'static' ? staticUnevaluatedProperties(coverage!, unevaluatedProperties!) : undefined;
    const dynamicProperties = propertiesMode === 'dynamic' ? unevaluatedProperties : undefined;
    const dynamicItems = itemsMode === 'dynamic' ? unevaluatedItems : undefined;
    const marksProperties = propertiesMode !== 'none';
    const marksItems = itemsMode !== 'none';
    return (value, ev) => {
      // The keyword only sees what this schema and its in-place subschemas evaluated, hence a private collector.
      const local = new Evaluated();
      if (!body(value, local)) return false;
      if (staticProperties !== undefined && !staticProperties(value)) return false;
      if (dynamicProperties !== undefined && !unevaluatedPropertiesPass(value, local, dynamicProperties)) return false;
      if (dynamicItems !== undefined && !unevaluatedItemsPass(value, local, dynamicItems)) return false;
      if (ev !== undefined) {
        mergeEvaluated(local, ev);
        if (marksProperties) ev.allProps = true;
        if (marksItems) ev.allItems = true;
      }
      return true;
    };
  }

  /** Checks for every keyword of `node` except `unevaluatedProperties`/`unevaluatedItems`. */
  private keywordChecks(node: JsonObject, base: string, path: string, tracking: boolean): Check[] {
    const checks: Check[] = [];

    // Cheap assertions first: they reject most wrong values before any applicator runs.
    if (node.type !== undefined) checks.push(typeCheck(typeMask(node.type, path)));
    if (hasOwn.call(node, 'const')) checks.push(constCheck(node.const!));
    if (node.enum !== undefined) {
      if (!Array.isArray(node.enum)) throw malformed(path, 'enum', 'an array');
      checks.push(membership(node.enum));
    }
    const bounds = numericBounds(node, path);
    if (bounds !== undefined) checks.push(numberCheck(bounds));
    const text = this.stringCheck(node, path);
    if (text !== undefined) checks.push(text);

    const objectChecks = this.objectChecks(node, base, path, tracking);
    if (objectChecks.length > 0) checks.push(objectGuard(objectChecks));
    const arrayChecks = this.arrayChecks(node, base, path, tracking);
    if (arrayChecks.length > 0) checks.push(arrayGuard(arrayChecks));

    if (node.$ref !== undefined) {
      if (typeof node.$ref !== 'string') throw malformed(path, '$ref', 'a string');
      const target = this.set.resolve(node.$ref, base);
      checks.push(this.compileNode(target.node, target.base, referencePath(node.$ref, base), tracking));
    }
    if (node.allOf !== undefined) {
      schemaList(node.allOf, path, 'allOf').forEach((member, i) => {
        const check = this.descend(member, base, `${path}/allOf/${i}`, tracking);
        if (check !== PASS) checks.push(check);
      });
    }
    if (node.anyOf !== undefined) checks.push(this.anyOf(schemaList(node.anyOf, path, 'anyOf'), base, path, tracking));
    if (node.oneOf !== undefined) checks.push(this.oneOf(schemaList(node.oneOf, path, 'oneOf'), base, path, tracking));
    if (node.not !== undefined) {
      const inner = this.descend(asSchema(node.not, path, 'not'), base, `${path}/not`, false);
      checks.push((v) => !inner(v));
    }
    if (node.if !== undefined) {
      const conditional = this.conditional(node, base, path, tracking);
      if (conditional !== undefined) checks.push(conditional);
    }
    return checks;
  }

  private stringCheck(node: JsonObject, path: string): Check | undefined {
    const tests: Array<(text: string) => boolean> = [];
    if (node.minLength !== undefined || node.maxLength !== undefined) {
      const min = node.minLength === undefined ? 0 : count(node.minLength, path, 'minLength');
      const max = node.maxLength === undefined ? Infinity : count(node.maxLength, path, 'maxLength');
      tests.push(lengthCheck(min, max));
    }
    if (node.pattern !== undefined) {
      if (typeof node.pattern !== 'string') throw malformed(path, 'pattern', 'a string');
      const pattern = compilePattern(node.pattern);
      tests.push((text) => pattern.test(text));
    }
    if (this.assertFormats && typeof node.format === 'string' && hasOwn.call(formatCheckers, node.format)) {
      tests.push(formatCheckers[node.format]!);
    }
    if (tests.length === 0) return undefined;
    if (tests.length === 1) {
      const only = tests[0]!;
      return (v) => typeof v !== 'string' || only(v);
    }
    return (v) => {
      if (typeof v !== 'string') return true;
      for (let i = 0; i < tests.length; i++) if (!tests[i]!(v)) return false;
      return true;
    };
  }

  private objectChecks(node: JsonObject, base: string, path: string, tracking: boolean): ObjectCheck[] {
    const out: ObjectCheck[] = [];

    if (node.required !== undefined) {
      const names = stringList(node.required, path, 'required');
      if (names.length > 0) out.push(requiredCheck(names));
    }

    const declared = node.properties === undefined ? [] : schemaMap(node.properties, path, 'properties');
    if (declared.length > 0) {
      const names: string[] = [];
      const checks: Check[] = [];
      for (const [name, schema] of declared) {
        const check = this.descend(schema, base, `${path}/properties/${pointerToken(name)}`, false);
        // A property that accepts anything needs no check, but in tracking mode it still counts as evaluated.
        if (check === PASS && !tracking) continue;
        names.push(name);
        checks.push(check);
      }
      if (names.length > 0) out.push(propertiesCheck(names, checks, tracking));
    }

    const patterns =
      node.patternProperties === undefined ? [] : schemaMap(node.patternProperties, path, 'patternProperties');
    const additional =
      node.additionalProperties === undefined
        ? undefined
        : this.descend(
            asSchema(node.additionalProperties, path, 'additionalProperties'),
            base,
            `${path}/additionalProperties`,
            false,
          );
    if (patterns.length > 0 || (additional !== undefined && (additional !== PASS || tracking))) {
      const expressions = patterns.map(([source]) => compilePattern(source));
      const patternChecks = patterns.map(([source, schema]) =>
        this.descend(schema, base, `${path}/patternProperties/${pointerToken(source)}`, false),
      );
      const declaredNames = new Set(declared.map(([name]) => name));
      const patternCount = expressions.length;
      out.push((o, ev) => {
        for (const key in o) {
          if (!hasOwn.call(o, key)) continue;
          const value = o[key];
          if (value === undefined) continue;
          let matched = false;
          for (let i = 0; i < patternCount; i++) {
            if (expressions[i]!.test(key)) {
              matched = true;
              if (!patternChecks[i]!(value)) return false;
            }
          }
          if (matched) {
            if (ev !== undefined) (ev.props ??= new Set()).add(key);
          } else if (additional !== undefined && !declaredNames.has(key) && !additional(value)) {
            return false;
          }
        }
        // Declared, pattern-matched and additional properties together are all of them.
        if (ev !== undefined && additional !== undefined) ev.allProps = true;
        return true;
      });
    }

    if (node.propertyNames !== undefined) {
      const check = this.descend(asSchema(node.propertyNames, path, 'propertyNames'), base, `${path}/propertyNames`, false);
      if (check !== PASS) {
        out.push((o) => {
          for (const key in o) if (hasOwn.call(o, key) && o[key] !== undefined && !check(key)) return false;
          return true;
        });
      }
    }

    // `dependentRequired` / `dependentSchemas`, plus the pre-2019 `dependencies` that mixed both.
    const requiredBy: Array<[string, string[]]> = [];
    const schemaBy: Array<[string, SchemaNode, string]> = [];
    if (node.dependentRequired !== undefined) {
      if (!isObject(node.dependentRequired)) throw malformed(path, 'dependentRequired', 'an object');
      for (const [trigger, names] of Object.entries(node.dependentRequired)) {
        requiredBy.push([trigger, stringList(names, path, 'dependentRequired')]);
      }
    }
    if (node.dependentSchemas !== undefined) {
      for (const [trigger, schema] of schemaMap(node.dependentSchemas, path, 'dependentSchemas')) {
        schemaBy.push([trigger, schema, `${path}/dependentSchemas/${pointerToken(trigger)}`]);
      }
    }
    if (node.dependencies !== undefined) {
      if (!isObject(node.dependencies)) throw malformed(path, 'dependencies', 'an object');
      for (const [trigger, dependency] of Object.entries(node.dependencies)) {
        if (Array.isArray(dependency)) requiredBy.push([trigger, stringList(dependency, path, 'dependencies')]);
        else schemaBy.push([trigger, asSchema(dependency, path, 'dependencies'), `${path}/dependencies/${pointerToken(trigger)}`]);
      }
    }
    for (const [trigger, names] of requiredBy) {
      if (names.length === 0) continue;
      const guarded = isInherited(trigger);
      const required = requiredCheck(names);
      out.push((o) => !isPresent(o, trigger, guarded) || required(o));
    }
    for (const [trigger, schema, where] of schemaBy) {
      const check = this.descend(schema, base, where, tracking);
      if (check === PASS) continue;
      const guarded = isInherited(trigger);
      out.push((o, ev) => !isPresent(o, trigger, guarded) || check(o, ev));
    }

    if (node.minProperties !== undefined || node.maxProperties !== undefined) {
      const min = node.minProperties === undefined ? 0 : count(node.minProperties, path, 'minProperties');
      const max = node.maxProperties === undefined ? Infinity : count(node.maxProperties, path, 'maxProperties');
      out.push((o) => {
        const n = countProperties(o);
        return n >= min && n <= max;
      });
    }
    return out;
  }

  private arrayChecks(node: JsonObject, base: string, path: string, tracking: boolean): ArrayCheck[] {
    const out: ArrayCheck[] = [];

    if (node.minItems !== undefined || node.maxItems !== undefined) {
      const min = node.minItems === undefined ? 0 : count(node.minItems, path, 'minItems');
      const max = node.maxItems === undefined ? Infinity : count(node.maxItems, path, 'maxItems');
      out.push((a) => a.length >= min && a.length <= max);
    }

    // `prefixItems` + `items`; the pre-2020 spelling was an array-valued `items` + `additionalItems`.
    const legacyTuple = Array.isArray(node.items);
    const prefixNodes = node.prefixItems !== undefined ? node.prefixItems : legacyTuple ? node.items : undefined;
    const restNode = legacyTuple ? node.additionalItems : node.items;
    const prefix =
      prefixNodes === undefined
        ? []
        : schemaList(prefixNodes, path, 'prefixItems').map((schema, i) =>
            this.descend(schema, base, `${path}/prefixItems/${i}`, false),
          );
    const rest =
      restNode === undefined ? undefined : this.descend(asSchema(restNode, path, 'items'), base, `${path}/items`, false);
    const prefixMatters = prefix.some((check) => check !== PASS);
    const restMatters = rest !== undefined && rest !== PASS;
    if (prefixMatters || restMatters || (tracking && (prefix.length > 0 || rest !== undefined))) {
      const prefixLength = prefix.length;
      out.push((a, ev) => {
        const n = a.length;
        const k = n < prefixLength ? n : prefixLength;
        for (let i = 0; i < k; i++) if (!prefix[i]!(a[i]!)) return false;
        if (rest !== undefined) {
          for (let i = prefixLength; i < n; i++) if (!rest(a[i]!)) return false;
        }
        if (ev !== undefined) {
          if (rest !== undefined) ev.allItems = true;
          else if (k > ev.prefix) ev.prefix = k;
        }
        return true;
      });
    }

    if (node.contains !== undefined) {
      const check = this.descend(asSchema(node.contains, path, 'contains'), base, `${path}/contains`, false);
      const min = node.minContains === undefined ? 1 : count(node.minContains, path, 'minContains');
      const max = node.maxContains === undefined ? Infinity : count(node.maxContains, path, 'maxContains');
      if (tracking) {
        out.push((a, ev) => {
          let matches = 0;
          for (let i = 0; i < a.length; i++) {
            if (check(a[i]!)) {
              matches++;
              if (ev !== undefined) (ev.items ??= new Set()).add(i);
            }
          }
          return matches >= min && matches <= max;
        });
      } else if (min > 0 || max !== Infinity) {
        out.push((a) => {
          let matches = 0;
          for (let i = 0; i < a.length; i++) {
            if (check(a[i]!)) {
              matches++;
              if (matches > max) return false;
              if (matches >= min && max === Infinity) return true;
            }
          }
          return matches >= min;
        });
      }
    }

    if (node.uniqueItems !== undefined) {
      if (typeof node.uniqueItems !== 'boolean') throw malformed(path, 'uniqueItems', 'a boolean');
      if (node.uniqueItems) out.push(allUnique);
    }
    return out;
  }

  /**
   * The finite set of values a schema admits when all it does is pin them: `const` or `enum`,
   * optionally narrowed by `type`, possibly behind a chain of bare `$ref`s. Undefined otherwise.
   */
  private constantSet(node: SchemaNode, base: string, depth = 0): Json[] | undefined {
    if (!isObject(node) || depth > 8) return undefined;
    const keywords = Object.keys(node).filter((key) => ASSERTING.has(key));
    if (keywords.length === 0) return undefined;
    if (keywords.length === 1 && keywords[0] === '$ref') {
      if (typeof node.$ref !== 'string') return undefined;
      const target = this.set.tryResolve(node.$ref, base);
      return target === undefined ? undefined : this.constantSet(target.node, target.base, depth + 1);
    }
    const pinsValues = hasOwn.call(node, 'const') || node.enum !== undefined;
    if (!pinsValues || keywords.some((key) => key !== 'const' && key !== 'enum' && key !== 'type')) return undefined;
    if (node.enum !== undefined && !Array.isArray(node.enum)) return undefined;
    let values: Json[] = node.enum !== undefined ? (node.enum as Json[]) : [node.const!];
    if (node.enum !== undefined && hasOwn.call(node, 'const')) values = values.filter((value) => jsonEqual(value, node.const));
    if (node.type !== undefined) {
      const types = Array.isArray(node.type) ? node.type : [node.type];
      if (types.some((type) => typeof type !== 'string' || !hasOwn.call(TYPE_BITS, type))) return undefined;
      values = values.filter((value) => types.some((type) => matchesType(value, type as string)));
    }
    return distinct(values);
  }

  private anyOf(branches: SchemaNode[], base: string, path: string, tracking: boolean): Check {
    if (branches.length === 0) throw malformed(path, 'anyOf', 'a non-empty array of schemas');
    // Alternatives that only pin constants collapse into one set lookup.
    const constants: Json[] = [];
    const others: Check[] = [];
    branches.forEach((branch, i) => {
      const values = this.constantSet(branch, ownBase(branch, base));
      if (values !== undefined) constants.push(...values);
      else others.push(this.descend(branch, base, `${path}/anyOf/${i}`, tracking));
    });
    const isConstant = constants.length > 0 || others.length === 0 ? membership(constants) : undefined;
    const n = others.length;
    if (tracking) {
      // Every passing alternative contributes annotations, so none can be skipped.
      return (v, ev) => {
        let passed = isConstant !== undefined && isConstant(v);
        for (let i = 0; i < n; i++) {
          const local = new Evaluated();
          if (others[i]!(v, local)) {
            passed = true;
            if (ev !== undefined) mergeEvaluated(local, ev);
          }
        }
        return passed;
      };
    }
    if (n === 0) return isConstant!;
    if (isConstant === undefined) {
      if (n === 1) return others[0]!;
      return (v) => {
        for (let i = 0; i < n; i++) if (others[i]!(v)) return true;
        return false;
      };
    }
    if (n === 1) {
      const other = others[0]!;
      return (v) => isConstant(v) || other(v);
    }
    return (v) => {
      if (isConstant(v)) return true;
      for (let i = 0; i < n; i++) if (others[i]!(v)) return true;
      return false;
    };
  }

  private oneOf(branches: SchemaNode[], base: string, path: string, tracking: boolean): Check {
    if (branches.length === 0) throw malformed(path, 'oneOf', 'a non-empty array of schemas');
    // How many constant-only alternatives admit each value.
    const constantCounts = new Map<string, { value: Json; count: number }>();
    const others: Check[] = [];
    branches.forEach((branch, i) => {
      const values = this.constantSet(branch, ownBase(branch, base));
      if (values === undefined) {
        others.push(this.descend(branch, base, `${path}/oneOf/${i}`, tracking));
        return;
      }
      for (const value of values) {
        const key = canonicalKey(value);
        const entry = constantCounts.get(key);
        if (entry === undefined) constantCounts.set(key, { value, count: 1 });
        else entry.count++;
      }
    });
    const entries = [...constantCounts.values()];
    const once = membership(entries.filter((entry) => entry.count === 1).map((entry) => entry.value));
    const n = others.length;
    if (n === 0) return once;
    const repeated = entries.filter((entry) => entry.count > 1).map((entry) => entry.value);
    const isRepeated = repeated.length > 0 ? membership(repeated) : undefined;
    if (tracking) {
      return (v, ev) => {
        if (isRepeated !== undefined && isRepeated(v)) return false;
        let matches = once(v) ? 1 : 0;
        let kept: Evaluated | undefined;
        for (let i = 0; i < n; i++) {
          const local = new Evaluated();
          if (others[i]!(v, local)) {
            matches++;
            kept = local;
          }
        }
        if (matches !== 1) return false;
        if (kept !== undefined && ev !== undefined) mergeEvaluated(kept, ev);
        return true;
      };
    }
    return (v) => {
      if (isRepeated !== undefined && isRepeated(v)) return false;
      let matches = once(v) ? 1 : 0;
      for (let i = 0; i < n; i++) {
        if (others[i]!(v) && ++matches > 1) return false;
      }
      return matches === 1;
    };
  }

  private conditional(node: JsonObject, base: string, path: string, tracking: boolean): Check | undefined {
    const condition = this.descend(asSchema(node.if, path, 'if'), base, `${path}/if`, tracking);
    const consequent =
      node.then === undefined ? undefined : this.descend(asSchema(node.then, path, 'then'), base, `${path}/then`, tracking);
    const alternative =
      node.else === undefined ? undefined : this.descend(asSchema(node.else, path, 'else'), base, `${path}/else`, tracking);
    if (tracking) {
      // The annotations of `if` count only when it passes, and it is evaluated even without then/else.
      return (v, ev) => {
        const local = new Evaluated();
        if (condition(v, local)) {
          if (ev !== undefined) mergeEvaluated(local, ev);
          return consequent === undefined || consequent(v, ev);
        }
        return alternative === undefined || alternative(v, ev);
      };
    }
    const then = consequent === PASS ? undefined : consequent;
    const otherwise = alternative === PASS ? undefined : alternative;
    if (then === undefined && otherwise === undefined) return undefined;
    if (otherwise === undefined) return (v) => !condition(v) || then!(v);
    if (then === undefined) return (v) => condition(v) || otherwise(v);
    return (v) => (condition(v) ? then(v) : otherwise(v));
  }

  /**
   * Static analysis for `unevaluatedProperties`: which property names do the keywords of `node`
   * (and the subschemas applied to the same instance) evaluate? With `skipOwnUnevaluated` the
   * node's own `unevaluatedProperties` is left out, which is what that keyword itself needs to know.
   */
  private coverage(node: SchemaNode, base: string, stack: Set<object>, skipOwnUnevaluated: boolean): Coverage {
    const result: Coverage = {
      names: new Set(),
      patterns: new Set(),
      all: false,
      maybeNames: new Set(),
      maybePatterns: new Set(),
      maybeAll: false,
      uncertain: false,
    };
    if (!isObject(node)) return result;
    if (stack.has(node)) {
      result.uncertain = true;
      return result;
    }
    stack.add(node);
    if (isObject(node.properties)) for (const name of Object.keys(node.properties)) result.names.add(name);
    if (isObject(node.patternProperties)) for (const source of Object.keys(node.patternProperties)) result.patterns.add(source);
    if (node.additionalProperties !== undefined) result.all = true;
    if (!skipOwnUnevaluated && node.unevaluatedProperties !== undefined) result.all = true;

    // Subschemas that must pass whenever this schema passes.
    const always: Array<[SchemaNode, string]> = [];
    if (Array.isArray(node.allOf)) {
      for (const member of node.allOf) always.push([member as SchemaNode, ownBase(member as SchemaNode, base)]);
    }
    if (typeof node.$ref === 'string') {
      const target = this.set.tryResolve(node.$ref, base);
      if (target === undefined) result.uncertain = true;
      else always.push([target.node, target.base]);
    }
    for (const [schema, schemaBase] of always) absorbAlways(result, this.coverage(schema, schemaBase, stack, false));

    // Subschemas that apply only to some instances.
    const sometimes: SchemaNode[] = [];
    for (const keyword of ['anyOf', 'oneOf'] as const) {
      const list = node[keyword];
      if (Array.isArray(list)) for (const member of list) sometimes.push(member as SchemaNode);
    }
    for (const keyword of ['if', 'then', 'else'] as const) {
      const schema = node[keyword];
      if (schema !== undefined) sometimes.push(schema as SchemaNode);
    }
    for (const keyword of ['dependentSchemas', 'dependencies'] as const) {
      const map = node[keyword];
      if (isObject(map)) for (const schema of Object.values(map)) if (!Array.isArray(schema)) sometimes.push(schema as SchemaNode);
    }
    for (const schema of sometimes) absorbMaybe(result, this.coverage(schema, ownBase(schema, base), stack, false));

    stack.delete(node);
    return result;
  }

  // ----- diagnostics -------------------------------------------------------------------------

  /** Does `value` satisfy the subschema `node` found inside a schema whose base URI is `enclosingBase`? */
  private passes(node: SchemaNode, enclosingBase: string, value: Json): boolean {
    const base = ownBase(node, enclosingBase);
    return this.compileNode(node, base, `${base}#`, false)(value);
  }

  /** {@link collect} for a subschema found inside a schema whose base URI is `enclosingBase`. */
  private collectChild(
    node: SchemaNode,
    enclosingBase: string,
    value: Json,
    at: string,
    where: string,
    rule: string | undefined,
    sink: IssueSink,
  ): void {
    this.collect(node, ownBase(node, enclosingBase), value, at, where, rule, sink);
  }

  /** Describe a simple schema in a few words ("an integer between 0 and 960", "-666"), or undefined when it is not simple. */
  private summarize(node: SchemaNode, base: string, depth = 0): string | undefined {
    if (!isObject(node) || depth > 8) return undefined;
    const constants = this.constantSet(node, base);
    if (constants !== undefined) return constants.length === 0 ? undefined : showList(constants);
    const keywords = Object.keys(node).filter((key) => ASSERTING.has(key));
    if (keywords.length === 1 && keywords[0] === '$ref' && typeof node.$ref === 'string') {
      const target = this.set.tryResolve(node.$ref, base);
      return target === undefined ? undefined : this.summarize(target.node, target.base, depth + 1);
    }
    if (typeof node.type !== 'string') return undefined;
    const numeric = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'];
    const textual = ['minLength', 'maxLength', 'pattern', 'format'];
    const rest = keywords.filter((key) => key !== 'type' && key !== 'not');
    let excluded = '';
    if (node.not !== undefined) {
      const forbidden = this.constantSet(node.not as SchemaNode, ownBase(node.not as SchemaNode, base));
      if (forbidden === undefined || forbidden.length === 0) return undefined;
      excluded = ` other than ${showList(forbidden)}`;
    }
    if (node.type === 'integer' || node.type === 'number') {
      if (rest.some((key) => !numeric.includes(key))) return undefined;
      const parts: string[] = [];
      if (typeof node.minimum === 'number') parts.push(`>= ${node.minimum}`);
      if (typeof node.exclusiveMinimum === 'number') parts.push(`> ${node.exclusiveMinimum}`);
      if (typeof node.maximum === 'number') parts.push(`<= ${node.maximum}`);
      if (typeof node.exclusiveMaximum === 'number') parts.push(`< ${node.exclusiveMaximum}`);
      if (typeof node.multipleOf === 'number') parts.push(`a multiple of ${node.multipleOf}`);
      const noun = node.type === 'integer' ? 'an integer' : 'a number';
      return `${noun}${parts.length > 0 ? ` ${parts.join(' and ')}` : ''}${excluded}`;
    }
    if (node.type === 'string') {
      if (rest.some((key) => !textual.includes(key))) return undefined;
      const parts: string[] = [];
      if (typeof node.pattern === 'string') parts.push(`matching ${JSON.stringify(node.pattern)}`);
      if (typeof node.minLength === 'number') parts.push(`of at least ${node.minLength} characters`);
      if (typeof node.maxLength === 'number') parts.push(`of at most ${node.maxLength} characters`);
      if (typeof node.format === 'string') parts.push(`in ${node.format} format`);
      return `a string${parts.length > 0 ? ` ${parts.join(' and ')}` : ''}${excluded}`;
    }
    if (rest.length > 0) return undefined;
    switch (node.type) {
      case 'null':
        return 'null';
      case 'boolean':
        return `a boolean${excluded}`;
      case 'array':
        return `an array${excluded}`;
      case 'object':
        return `an object${excluded}`;
      default:
        return undefined;
    }
  }

  /** Append an issue for every keyword of `node` (whose own base URI is `base`) that `value` violates. */
  private collect(
    node: SchemaNode,
    base: string,
    value: Json,
    at: string,
    where: string,
    rule: string | undefined,
    sink: IssueSink,
  ): void {
    if (sink.issues.length >= sink.limit || node === true) return;
    const add = (keyword: string, message: string): void => {
      if (sink.issues.length >= sink.limit) return;
      sink.issues.push({
        instancePath: at,
        keyword,
        message: rule === undefined ? message : `${message} (rule: ${rule})`,
        schemaPath: `${where}/${keyword}`,
      });
    };
    if (node === false) {
      if (sink.issues.length < sink.limit) {
        sink.issues.push({
          instancePath: at,
          keyword: 'false schema',
          message: rule === undefined ? 'is not allowed here' : `is not allowed here (rule: ${rule})`,
          schemaPath: where,
        });
      }
      return;
    }
    const got = `got ${show(value, 40)}`;

    if (node.type !== undefined && !typeCheck(typeMask(node.type, where))(value)) {
      const types = Array.isArray(node.type) ? (node.type as string[]) : [node.type as string];
      add('type', `must be ${joinOr(types)} (got ${typeName(value)})`);
    }
    if (hasOwn.call(node, 'const') && !jsonEqual(value, node.const)) add('const', `must be equal to ${show(node.const, 60)} (${got})`);
    if (Array.isArray(node.enum) && !membership(node.enum)(value)) add('enum', `must be one of ${showList(node.enum)} (${got})`);

    if (typeof value === 'number') {
      const bounds = numericBounds(node, where);
      if (bounds !== undefined) {
        if (value < bounds.minimum) add('minimum', `must be >= ${bounds.minimum} (${got})`);
        if (value > bounds.maximum) add('maximum', `must be <= ${bounds.maximum} (${got})`);
        if (value <= bounds.exclusiveMinimum) add('exclusiveMinimum', `must be > ${bounds.exclusiveMinimum} (${got})`);
        if (value >= bounds.exclusiveMaximum) add('exclusiveMaximum', `must be < ${bounds.exclusiveMaximum} (${got})`);
        if (bounds.multipleOf !== undefined && !isMultipleOf(value, bounds.multipleOf)) {
          add('multipleOf', `must be a multiple of ${bounds.multipleOf} (${got})`);
        }
      }
    } else if (typeof value === 'string') {
      const length = codePointLength(value);
      if (typeof node.minLength === 'number' && length < node.minLength) {
        add('minLength', `must have at least ${node.minLength} characters (has ${length})`);
      }
      if (typeof node.maxLength === 'number' && length > node.maxLength) {
        add('maxLength', `must have at most ${node.maxLength} characters (has ${length})`);
      }
      if (typeof node.pattern === 'string' && !compilePattern(node.pattern).test(value)) {
        add('pattern', `must match the pattern ${JSON.stringify(node.pattern)} (${got})`);
      }
      if (this.assertFormats && typeof node.format === 'string' && hasOwn.call(formatCheckers, node.format)) {
        if (!formatCheckers[node.format]!(value)) add('format', `must be a valid ${node.format} (${got})`);
      }
    } else if (Array.isArray(value)) {
      this.collectArray(node, base, value, at, where, rule, sink, add);
    } else if (value !== null && typeof value === 'object') {
      this.collectObject(node, base, value, at, where, rule, sink, add);
    }

    if (typeof node.$ref === 'string') {
      const target = this.set.resolve(node.$ref, base);
      const where = referencePath(node.$ref, base);
      if (!this.compileNode(target.node, target.base, where, false)(value)) {
        this.collect(target.node, target.base, value, at, where, rule, sink);
      }
    }
    if (Array.isArray(node.allOf)) {
      node.allOf.forEach((member, i) => {
        const schema = member as SchemaNode;
        if (!this.passes(schema, base, value)) this.collectChild(schema, base, value, at, `${where}/allOf/${i}`, rule, sink);
      });
    }
    for (const keyword of ['anyOf', 'oneOf'] as const) {
      const list = node[keyword];
      if (!Array.isArray(list)) continue;
      const branches = list as SchemaNode[];
      const matching = branches.filter((branch) => this.passes(branch, base, value)).length;
      if (matching > 1 && keyword === 'oneOf') {
        add('oneOf', `must match exactly one alternative, but matches ${matching} (${got})`);
      } else if (matching === 0) {
        const summaries = branches.map((branch) => this.summarize(branch, ownBase(branch, base)));
        if (summaries.every((summary) => summary !== undefined)) {
          add(keyword, `must be ${joinOr(summaries as string[])} (${got})`);
        } else {
          add(keyword, `must match ${keyword === 'anyOf' ? 'at least one alternative' : 'exactly one alternative'} (${got})`);
          // When a single alternative is meant for this type of value, say what is wrong with it.
          const sameType = branches
            .map((branch, i) => ({ branch, i }))
            .filter(({ branch }) => isObject(branch) && branch.type !== undefined && typeCheck(typeMask(branch.type, where))(value));
          if (sameType.length === 1) {
            const { branch, i } = sameType[0]!;
            this.collectChild(branch, base, value, at, `${where}/${keyword}/${i}`, rule, sink);
          }
        }
      }
    }
    if (node.not !== undefined && this.passes(node.not as SchemaNode, base, value)) {
      const summary = this.summarize(node.not as SchemaNode, ownBase(node.not as SchemaNode, base));
      add('not', summary === undefined ? 'must not match the schema under "not"' : `must not be ${summary} (${got})`);
    }
    if (node.if !== undefined) {
      const holds = this.passes(node.if as SchemaNode, base, value);
      const keyword = holds ? 'then' : 'else';
      const branch = node[keyword];
      if (branch !== undefined && !this.passes(branch as SchemaNode, base, value)) {
        const comment = typeof node.$comment === 'string' ? node.$comment : undefined;
        const label = comment === undefined ? rule : comment.length > 200 ? `${comment.slice(0, 199)}…` : comment;
        this.collectChild(branch as SchemaNode, base, value, at, `${where}/${keyword}`, label, sink);
      }
    }
    if (node.unevaluatedProperties !== undefined || node.unevaluatedItems !== undefined) {
      this.collectUnevaluated(node, base, value, at, where, rule, sink, add);
    }
  }

  private collectObject(
    node: JsonObject,
    base: string,
    value: JsonObject,
    at: string,
    where: string,
    rule: string | undefined,
    sink: IssueSink,
    add: (keyword: string, message: string) => void,
  ): void {
    const present = (name: string): boolean => isPresent(value, name, isInherited(name));
    const child = (name: string): string => `${at}/${pointerToken(name)}`;
    if (Array.isArray(node.required)) {
      for (const name of node.required) {
        if (typeof name === 'string' && !present(name)) add('required', `is missing the required property ${JSON.stringify(name)}`);
      }
    }
    const declared = isObject(node.properties) ? node.properties : {};
    for (const name of Object.keys(declared)) {
      const schema = declared[name] as SchemaNode;
      if (present(name) && !this.passes(schema, base, value[name]!)) {
        this.collectChild(schema, base, value[name]!, child(name), `${where}/properties/${pointerToken(name)}`, rule, sink);
      }
    }
    const patterns = isObject(node.patternProperties) ? node.patternProperties : {};
    const sources = Object.keys(patterns);
    const keys = Object.keys(value).filter((key) => value[key] !== undefined);
    for (const key of keys) {
      const member = value[key]!;
      let matched = false;
      for (const source of sources) {
        if (!compilePattern(source).test(key)) continue;
        matched = true;
        const schema = patterns[source] as SchemaNode;
        if (!this.passes(schema, base, member)) {
          this.collectChild(schema, base, member, child(key), `${where}/patternProperties/${pointerToken(source)}`, rule, sink);
        }
      }
      if (matched || node.additionalProperties === undefined || hasOwn.call(declared, key)) continue;
      const schema = node.additionalProperties as SchemaNode;
      if (schema === false) add('additionalProperties', `has a property that is not allowed: ${JSON.stringify(key)}`);
      else if (!this.passes(schema, base, member)) this.collectChild(schema, base, member, child(key), `${where}/additionalProperties`, rule, sink);
    }
    if (node.propertyNames !== undefined) {
      for (const key of keys) {
        if (!this.passes(node.propertyNames as SchemaNode, base, key)) add('propertyNames', `has an invalid property name: ${JSON.stringify(key)}`);
      }
    }
    for (const keyword of ['dependentRequired', 'dependentSchemas', 'dependencies'] as const) {
      const map = node[keyword];
      if (!isObject(map)) continue;
      for (const trigger of Object.keys(map)) {
        if (!present(trigger)) continue;
        const dependency = map[trigger]!;
        if (Array.isArray(dependency)) {
          for (const name of dependency) {
            if (typeof name === 'string' && !present(name)) {
              add(keyword, `must have the property ${JSON.stringify(name)} when ${JSON.stringify(trigger)} is present`);
            }
          }
        } else if (!this.passes(dependency as SchemaNode, base, value)) {
          this.collectChild(dependency as SchemaNode, base, value, at, `${where}/${keyword}/${pointerToken(trigger)}`, rule, sink);
        }
      }
    }
    const size = countProperties(value);
    if (typeof node.minProperties === 'number' && size < node.minProperties) {
      add('minProperties', `must have at least ${node.minProperties} properties (has ${size})`);
    }
    if (typeof node.maxProperties === 'number' && size > node.maxProperties) {
      add('maxProperties', `must have at most ${node.maxProperties} properties (has ${size})`);
    }
  }

  private collectArray(
    node: JsonObject,
    base: string,
    value: Json[],
    at: string,
    where: string,
    rule: string | undefined,
    sink: IssueSink,
    add: (keyword: string, message: string) => void,
  ): void {
    if (typeof node.minItems === 'number' && value.length < node.minItems) {
      add('minItems', `must have at least ${node.minItems} items (has ${value.length})`);
    }
    if (typeof node.maxItems === 'number' && value.length > node.maxItems) {
      add('maxItems', `must have at most ${node.maxItems} items (has ${value.length})`);
    }
    const legacyTuple = Array.isArray(node.items);
    const prefixNodes = Array.isArray(node.prefixItems) ? node.prefixItems : legacyTuple ? (node.items as Json[]) : [];
    const restNode = legacyTuple ? node.additionalItems : node.items;
    const prefixKeyword = Array.isArray(node.prefixItems) ? 'prefixItems' : 'items';
    value.forEach((item, i) => {
      if (i < prefixNodes.length) {
        const schema = prefixNodes[i] as SchemaNode;
        if (!this.passes(schema, base, item)) this.collectChild(schema, base, item, `${at}/${i}`, `${where}/${prefixKeyword}/${i}`, rule, sink);
      } else if (restNode !== undefined && !this.passes(restNode as SchemaNode, base, item)) {
        const keyword = legacyTuple ? 'additionalItems' : 'items';
        this.collectChild(restNode as SchemaNode, base, item, `${at}/${i}`, `${where}/${keyword}`, rule, sink);
      }
    });
    if (node.contains !== undefined) {
      const matches = value.filter((item) => this.passes(node.contains as SchemaNode, base, item)).length;
      const min = typeof node.minContains === 'number' ? node.minContains : 1;
      if (matches < min) add('contains', `must contain at least ${min} matching item${min === 1 ? '' : 's'} (found ${matches})`);
      if (typeof node.maxContains === 'number' && matches > node.maxContains) {
        add('contains', `must contain at most ${node.maxContains} matching item${node.maxContains === 1 ? '' : 's'} (found ${matches})`);
      }
    }
    if (node.uniqueItems === true && !allUnique(value)) {
      const first = new Map<string, number>();
      for (let i = 0; i < value.length; i++) {
        const key = canonicalKey(value[i]!);
        const earlier = first.get(key);
        if (earlier !== undefined) {
          add('uniqueItems', `must not contain duplicates (items ${earlier} and ${i} are equal)`);
          break;
        }
        first.set(key, i);
      }
    }
  }

  private collectUnevaluated(
    node: JsonObject,
    base: string,
    value: Json,
    at: string,
    where: string,
    rule: string | undefined,
    sink: IssueSink,
    add: (keyword: string, message: string) => void,
  ): void {
    // Re-run the schema without its `unevaluated*` keywords, in tracking mode, to learn what they would see.
    const { unevaluatedProperties, unevaluatedItems, ...rest } = node;
    const evaluated = new Evaluated();
    if (!this.compileNode(rest, base, where, true)(value, evaluated)) return; // other keywords fail and are reported on their own
    if (unevaluatedProperties !== undefined && isObject(value) && !evaluated.allProps) {
      const schema = unevaluatedProperties as SchemaNode;
      for (const key of Object.keys(value)) {
        if (evaluated.props?.has(key) || value[key] === undefined || this.passes(schema, base, value[key]!)) continue;
        if (schema === false) {
          add('unevaluatedProperties', `has a property that the schema does not declare: ${JSON.stringify(key)}`);
        } else {
          this.collectChild(schema, base, value[key]!, `${at}/${pointerToken(key)}`, `${where}/unevaluatedProperties`, rule, sink);
        }
      }
    }
    if (unevaluatedItems !== undefined && Array.isArray(value) && !evaluated.allItems) {
      const schema = unevaluatedItems as SchemaNode;
      for (let i = evaluated.prefix; i < value.length; i++) {
        if (evaluated.items?.has(i) || this.passes(schema, base, value[i]!)) continue;
        if (schema === false) add('unevaluatedItems', `has an item that the schema does not allow: item ${i}`);
        else this.collectChild(schema, base, value[i]!, `${at}/${i}`, `${where}/unevaluatedItems`, rule, sink);
      }
    }
  }
}
