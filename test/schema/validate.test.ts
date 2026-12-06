/**
 * Tests for schemasim's JSON Schema validator (src/schema/validate.ts and formats.ts): the helpers it exports, the
 * keywords one by one, a schemify-style schema set spread over files, the diagnostics of `explain`, differential
 * fuzzing against a reference evaluator and Ajv, and a throughput check. The official JSON Schema Test Suite runs
 * in suite.test.ts.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { SchemaSimError } from '../../src/errors.js';
import { isObject, type Json, type JsonObject, type SchemaNode } from '../../src/json.js';
import { createRng, type Rng } from '../../src/rng.js';
import { formatCheckers } from '../../src/schema/formats.js';
import {
  SCHEMA_KEYWORDS,
  SCHEMA_LIST_KEYWORDS,
  SCHEMA_MAP_KEYWORDS,
  SchemaSet,
  type SchemaDocument,
} from '../../src/schema/resolve.js';
import { Validators, codePointLength, compilePattern, isMultipleOf, matchesType } from '../../src/schema/validate.js';

/** Compile one in-memory schema. */
function compile(schema: SchemaNode, options?: { assertFormats?: boolean }): (value: Json) => boolean {
  const set = new SchemaSet([{ uri: 'test.json', schema }]);
  const root = set.document('test.json')!;
  return new Validators(set, options).compile(root.node, root.base);
}

function explain(schema: SchemaNode, value: Json, limit?: number) {
  const set = new SchemaSet([{ uri: 'test.json', schema }]);
  const root = set.document('test.json')!;
  return new Validators(set).explain(root.node, root.base, value, limit);
}

describe('helpers', () => {
  it('matchesType follows JSON Schema type names', () => {
    expect(matchesType(1, 'integer')).toBe(true);
    expect(matchesType(1.0, 'integer')).toBe(true);
    expect(matchesType(1.5, 'integer')).toBe(false);
    expect(matchesType(1.5, 'number')).toBe(true);
    expect(matchesType('1', 'number')).toBe(false);
    expect(matchesType(null, 'null')).toBe(true);
    expect(matchesType(null, 'object')).toBe(false);
    expect(matchesType([], 'array')).toBe(true);
    expect(matchesType([], 'object')).toBe(false);
    expect(matchesType({}, 'object')).toBe(true);
    expect(matchesType(true, 'boolean')).toBe(true);
    expect(matchesType('x', 'string')).toBe(true);
    expect(matchesType('x', 'text')).toBe(false);
  });

  it('codePointLength counts code points, not UTF-16 units', () => {
    expect(codePointLength('')).toBe(0);
    expect(codePointLength('abc')).toBe(3);
    expect(codePointLength('💩')).toBe(1);
    expect(codePointLength('a💩b')).toBe(3);
    expect(codePointLength('\ud83d')).toBe(1); // lone surrogate
    expect(codePointLength('é')).toBe(1);
  });

  it('isMultipleOf is exact for integers and decimal for fractions', () => {
    expect(isMultipleOf(10, 5)).toBe(true);
    expect(isMultipleOf(7, 2)).toBe(false);
    expect(isMultipleOf(0, 3)).toBe(true);
    expect(isMultipleOf(-9, 3)).toBe(true);
    expect(isMultipleOf(4.5, 1.5)).toBe(true);
    expect(isMultipleOf(35, 1.5)).toBe(false);
    expect(isMultipleOf(0.0075, 0.0001)).toBe(true);
    expect(isMultipleOf(0.00751, 0.0001)).toBe(false);
    expect(isMultipleOf(0.3, 0.1)).toBe(true);
    expect(isMultipleOf(1.15, 0.01)).toBe(true);
    expect(isMultipleOf(1.155, 0.01)).toBe(false);
    expect(isMultipleOf(12391239123, 1e-8)).toBe(true);
    expect(isMultipleOf(1e308, 0.123456789)).toBe(false);
    expect(isMultipleOf(1e21, 1e3)).toBe(true);
    expect(isMultipleOf(1.5e-7, 5e-8)).toBe(true);
    expect(isMultipleOf(1, 0)).toBe(false);
    expect(isMultipleOf(Number.NaN, 1)).toBe(false);
  });

  it('compilePattern uses Unicode mode, falls back, caches and reports bad patterns', () => {
    expect(compilePattern('^\\p{L}+$').test('été')).toBe(true);
    expect(compilePattern('^.$').test('💩')).toBe(true);
    expect(compilePattern('^a').flags).toBe('u');
    // "\-" outside a class is only legal without the u flag.
    const legacy = compilePattern('^a\\-b$');
    expect(legacy.flags).toBe('');
    expect(legacy.test('a-b')).toBe(true);
    expect(compilePattern('^a')).toBe(compilePattern('^a'));
    expect(() => compilePattern('(')).toThrow(SchemaSimError);
  });

  it('format checkers accept and reject representative values', () => {
    const cases: Array<[string, string, boolean]> = [
      ['date', '2024-02-29', true],
      ['date', '2023-02-29', false],
      ['date', '2024-2-9', false],
      ['time', '23:59:60Z', true],
      ['time', '12:00:00', false],
      ['date-time', '2024-06-01T12:30:00+02:00', true],
      ['date-time', '2024-06-01 12:30:00Z', false],
      ['duration', 'P1Y2M3DT4H5M6S', true],
      ['duration', 'P1Y2D', false],
      ['email', 'someone@example.org', true],
      ['email', 'someone@', false],
      ['hostname', 'data.example.org', true],
      ['hostname', '-bad.example.org', false],
      ['ipv4', '192.168.0.1', true],
      ['ipv4', '192.168.0.01', false],
      ['ipv6', '2001:db8::1', true],
      ['ipv6', '2001:db8:::1', false],
      ['uri', 'https://example.org/a?b=c#d', true],
      ['uri', '/relative', false],
      ['uri-reference', '/relative', true],
      ['uri-reference', 'a b', false],
      ['uuid', '2eb8aa08-aa98-11ea-b4aa-73b441d16380', true],
      ['uuid', '2eb8aa08aa9811eab4aa73b441d16380', false],
      ['json-pointer', '/a/b~1c', true],
      ['json-pointer', 'a/b', false],
      ['regex', '^[a-z]+$', true],
      ['regex', '^(abc]', false],
    ];
    for (const [format, text, expected] of cases) {
      expect(formatCheckers[format]!(text), `${format}: ${text}`).toBe(expected);
    }
  });
});

describe('keywords', () => {
  it('validates the basic assertion keywords', () => {
    const integer = compile({ type: 'integer', minimum: 0, maximum: 960, not: { enum: [888] } });
    expect(integer(0)).toBe(true);
    expect(integer(960)).toBe(true);
    expect(integer(961)).toBe(false);
    expect(integer(888)).toBe(false);
    expect(integer(1.5)).toBe(false);
    expect(integer('5')).toBe(false);

    const text = compile({ type: 'string', minLength: 2, maxLength: 3, pattern: '^[a-z💩]+$' });
    expect(text('ab')).toBe(true);
    expect(text('a')).toBe(false);
    expect(text('abcd')).toBe(false);
    expect(text('a💩b')).toBe(true); // three code points, four UTF-16 units
    expect(text('💩')).toBe(false); // one code point, two UTF-16 units
    expect(text('AB')).toBe(false);

    const exclusive = compile({ exclusiveMinimum: 0, exclusiveMaximum: 1, multipleOf: 0.25 });
    expect(exclusive(0.5)).toBe(true);
    expect(exclusive(0)).toBe(false);
    expect(exclusive(1)).toBe(false);
    expect(exclusive(0.3)).toBe(false);
    expect(exclusive('not a number')).toBe(true);
  });

  it('uses JSON Schema equality for const, enum and uniqueItems', () => {
    expect(compile({ const: 1 })(1.0)).toBe(true);
    expect(compile({ const: 0 })(-0)).toBe(true);
    expect(compile({ const: 1 })('1')).toBe(false);
    expect(compile({ const: { a: [1, 2], b: null } })({ b: null, a: [1, 2] })).toBe(true);
    expect(compile({ const: { a: [1, 2] } })({ a: [2, 1] })).toBe(false);
    const mixed = compile({ enum: [0, '0', null, false, [1], { k: 'v' }] });
    for (const member of [0, '0', null, false, [1], { k: 'v' }] as Json[]) expect(mixed(member)).toBe(true);
    for (const other of [1, '', true, [], [1, 1], {}, { k: 'w' }] as Json[]) expect(mixed(other)).toBe(false);

    const unique = compile({ uniqueItems: true });
    expect(unique([1, '1', true, null, [1], { a: 1 }])).toBe(true);
    expect(unique([1, 1.0])).toBe(false);
    expect(unique([{ a: 1, b: 2 }, { b: 2, a: 1 }])).toBe(false);
    // Strings that would collide under a naive join-based key.
    expect(unique([['a,b'], ['a', 'b']])).toBe(true);
    expect(unique([['a', 'b'], ['a', 'b']])).toBe(false);
    // Beyond a few items uniqueness is decided on canonical text, which has to keep types apart too.
    const long = Array.from({ length: 50 }, (_, i) => ({ id: i, tags: [`t${i}`] })) as Json[];
    expect(unique(long)).toBe(true);
    expect(unique([...long, { tags: ['t7'], id: 7 }])).toBe(false);
    const lookalikes: Json[] = [1, '1', true, 'true', null, 'null', [1], '[1]', { a: 1 }, '{"a":1}', 0, '0'];
    expect(unique(lookalikes)).toBe(true);
    expect(unique([...lookalikes, -0])).toBe(false);
  });

  it('collapses constant-only alternatives without changing oneOf/anyOf semantics', () => {
    const coded = compile({
      oneOf: [{ const: 0, title: 'No' }, { const: 1, title: 'Yes' }, { $ref: '#/$defs/dk', title: "Don't know" }],
      $defs: { dk: { const: -888, 'x-value-kind': 'sentinel' } },
    });
    expect(coded(0)).toBe(true);
    expect(coded(-888)).toBe(true);
    expect(coded(2)).toBe(false);
    expect(coded('0')).toBe(false);

    // A value listed by two alternatives matches twice, which oneOf forbids and anyOf allows.
    const alternatives: SchemaNode[] = [{ enum: [1, 2] }, { enum: [2, 3] }, { type: 'string' }];
    expect(compile({ oneOf: alternatives })(1)).toBe(true);
    expect(compile({ oneOf: alternatives })(2)).toBe(false);
    expect(compile({ oneOf: alternatives })('x')).toBe(true);
    expect(compile({ anyOf: alternatives })(2)).toBe(true);
    // The same holds when constants are all there is.
    const overlapping = compile({ oneOf: [{ enum: [1, 2] }, { enum: [2, 3] }] });
    expect([1, 2, 3, 4].map(overlapping)).toEqual([true, false, true, false]);
    // A constant that also satisfies a typed alternative.
    const both = compile({ oneOf: [{ const: 5 }, { type: 'integer', minimum: 0 }] });
    expect(both(5)).toBe(false);
    expect(both(6)).toBe(true);
    // A value pinned by two alternatives is a double match, whatever a third alternative thinks of it.
    const triple = compile({ oneOf: [{ const: 5 }, { enum: [5, 6] }, { type: 'integer' }] });
    expect(triple(5)).toBe(false);
    expect(triple(6)).toBe(false);
    expect(triple(7)).toBe(true);
    // `type` next to `const` can make an alternative unsatisfiable.
    const typed = compile({ anyOf: [{ type: 'string', const: 1 }, { type: 'integer', enum: [2, 'x'] }] });
    expect(typed(1)).toBe(false);
    expect(typed(2)).toBe(true);
    expect(typed('x')).toBe(false);
    // `enum` next to `const` admits only what both allow.
    const narrowed = compile({ anyOf: [{ enum: [1, 2], const: 2 }, { const: 'x' }] });
    expect(narrowed(1)).toBe(false);
    expect(narrowed(2)).toBe(true);
  });

  it('applies object keywords to own properties only', () => {
    const schema = compile({
      properties: { toString: { type: 'number' }, constructor: { type: 'number' }, a: { type: 'integer' } },
      required: ['toString', 'a'],
    });
    expect(schema({ a: 1 })).toBe(false); // the inherited toString does not count
    expect(schema({ a: 1, toString: 1 })).toBe(true);
    expect(schema({ a: 1, toString: 'x' })).toBe(false);
    expect(schema({ a: 1, toString: 1, constructor: 'x' })).toBe(false);
    // JSON.parse makes "__proto__" an ordinary own property, in schemas and in data alike.
    const proto = compile(JSON.parse('{"properties": {"__proto__": {"type": "number"}}, "additionalProperties": false}') as SchemaNode);
    expect(proto(JSON.parse('{"__proto__": 1}') as Json)).toBe(true);
    expect(proto(JSON.parse('{"__proto__": "x"}') as Json)).toBe(false);
  });

  it('handles recursive schemas', () => {
    const tree = compile({
      $id: 'https://example.org/tree',
      type: 'object',
      properties: { value: { type: 'integer' }, children: { type: 'array', items: { $ref: '#' } } },
      required: ['value'],
      unevaluatedProperties: false,
    });
    expect(tree({ value: 1, children: [{ value: 2, children: [{ value: 3 }] }] })).toBe(true);
    expect(tree({ value: 1, children: [{ value: 2, children: [{ value: 'x' }] }] })).toBe(false);
    expect(tree({ value: 1, children: [{ value: 2, extra: true }] })).toBe(false);
  });

  it('tracks evaluated properties through conditional subschemas', () => {
    const schema = compile({
      type: 'object',
      properties: { kind: { enum: ['a', 'b'] } },
      if: { properties: { kind: { const: 'a' } }, required: ['kind'] },
      then: { properties: { alpha: { type: 'integer' } } },
      else: { properties: { beta: { type: 'string' } } },
      unevaluatedProperties: false,
    });
    expect(schema({ kind: 'a', alpha: 1 })).toBe(true);
    expect(schema({ kind: 'a', beta: 'x' })).toBe(false);
    expect(schema({ kind: 'b', beta: 'x' })).toBe(true);
    expect(schema({ kind: 'b', alpha: 1 })).toBe(false);
    // A cousin's properties are invisible to unevaluatedProperties.
    const cousins = compile({ allOf: [{ properties: { a: true } }, { unevaluatedProperties: false }] });
    expect(cousins({ a: 1 })).toBe(false);
    expect(cousins({})).toBe(true);
  });

  it('counts what an in-place subschema evaluated if and only if it passed', () => {
    // A failed `if` evaluated nothing, even if it looked at a property before failing; one that passes counts even
    // without `then` or `else`.
    const failedIf = compile({
      if: { allOf: [{ properties: { c: true } }, { required: ['b'] }] },
      then: false,
      unevaluatedProperties: false,
    });
    expect(failedIf({ c: 1 })).toBe(false);
    expect(failedIf({ b: 1, c: 1 })).toBe(false);
    expect(failedIf({})).toBe(true);
    expect(compile({ if: { properties: { c: true } }, unevaluatedProperties: false })({ c: 1 })).toBe(true);
    // A branch with `additionalProperties` evaluates every property, but only when it is a branch that passes.
    const open = compile({ anyOf: [{ required: ['open'], additionalProperties: true }, { maxProperties: 1 }], unevaluatedProperties: false });
    expect(open({ open: 1, x: 2 })).toBe(true);
    expect(open({ x: 2 })).toBe(false);
    const viaThen = compile({
      properties: { kind: true },
      if: { properties: { kind: { const: 'open' } }, required: ['kind'] },
      then: { properties: { kind: true }, additionalProperties: { type: 'number' } },
      unevaluatedProperties: false,
    });
    expect(viaThen({ kind: 'open', x: 1 })).toBe(true);
    expect(viaThen({ kind: 'open', x: 'a' })).toBe(false);
    expect(viaThen({ kind: 'closed', x: 1 })).toBe(false);
    // A nested `unevaluatedProperties` that passes has evaluated everything, for the enclosing schema too...
    const nested = compile({
      anyOf: [{ anyOf: [{ properties: { a: true } }], unevaluatedProperties: { type: 'number' } }],
      unevaluatedProperties: false,
    });
    expect(nested({ a: 'x', b: 1 })).toBe(true);
    expect(nested({ a: 'x', b: 'y' })).toBe(false);
    // ...and it passes on what its subschemas learnt about items.
    const mixed = compile({
      anyOf: [{ prefixItems: [true], anyOf: [{ properties: { a: true } }], unevaluatedProperties: false }],
      unevaluatedItems: false,
    });
    expect(mixed([1])).toBe(true);
    expect(mixed([1, 2])).toBe(false);
    // oneOf and anyOf keep their meaning while annotations are collected.
    const exclusive = compile({
      oneOf: [{ properties: { a: true } }, { properties: { a: { type: 'number' } } }],
      unevaluatedProperties: false,
    });
    expect(exclusive({ a: 'x' })).toBe(true);
    expect(exclusive({ a: 1 })).toBe(false);
    const coded = compile({ anyOf: [{ const: 1 }, { type: 'object', properties: { a: true } }], unevaluatedProperties: false });
    expect(coded(1)).toBe(true);
    expect(coded({ a: 1 })).toBe(true);
    expect(coded({ b: 1 })).toBe(false);
  });

  it('tracks evaluated items through in-place subschemas', () => {
    // The longest prefix wins, whichever subschema reports it first.
    const longerOutside = compile({ prefixItems: [true, true], allOf: [{ prefixItems: [true] }], unevaluatedItems: false });
    expect(longerOutside([1, 2])).toBe(true);
    expect(longerOutside([1, 2, 3])).toBe(false);
    const longerInside = compile({ prefixItems: [true], allOf: [{ prefixItems: [true, true] }], unevaluatedItems: false });
    expect(longerInside([1, 2])).toBe(true);
    expect(longerInside([1, 2, 3])).toBe(false);
    // Only the items that matched `contains` count as evaluated.
    const contains = compile({ contains: { type: 'string' }, unevaluatedItems: { type: 'number' } });
    expect(contains(['a', 1, 'b'])).toBe(true);
    expect(contains(['a', true])).toBe(false);
    // A branch that fails contributes nothing; one that passes may cover everything.
    const branches = compile({ anyOf: [{ prefixItems: [{ type: 'string' }] }, true], unevaluatedItems: false });
    expect(branches(['a'])).toBe(true);
    expect(branches([1])).toBe(false);
    expect(compile({ anyOf: [{ items: true }], unevaluatedItems: false })([1, 2])).toBe(true);
  });

  it('returns predicates that are safe to use as callbacks', () => {
    // Array methods pass an index and the array as extra arguments; the predicate must ignore them.
    const record = compile({ anyOf: [{ properties: { a: { type: 'integer' } } }], unevaluatedProperties: false });
    const records: Json[] = [{ a: 1 }, { a: 2 }, {}, { b: 3 }];
    expect(records.slice(0, 3).every(record)).toBe(true);
    expect(records.map(record)).toEqual([true, true, true, false]);
  });

  it('asserts formats only when asked to', () => {
    const schema = { type: 'string', format: 'date' } as const;
    expect(compile(schema)('not a date')).toBe(true);
    expect(compile(schema, { assertFormats: true })('not a date')).toBe(false);
    expect(compile(schema, { assertFormats: true })('2024-05-17')).toBe(true);
    expect(compile({ format: 'no-such-format' }, { assertFormats: true })('anything')).toBe(true);
  });

  it('ignores annotations and never descends into x-* keywords', () => {
    const schema = compile({
      title: 'Age',
      description: 'years',
      default: 'not even valid',
      examples: [1],
      $comment: 'note',
      'x-provenance': { default: 'S01', type: 'skip', properties: 5, $ref: '#/nowhere' },
      'x-soft-checks': [{ if: 1 }],
      type: 'integer',
    });
    expect(schema(3)).toBe(true);
    expect(schema('3')).toBe(false);
  });

  it('rejects schemas it cannot honour, naming the problem', () => {
    for (const keyword of ['$dynamicRef', '$dynamicAnchor', '$recursiveRef', '$recursiveAnchor']) {
      const attempt = (): unknown => compile({ properties: { a: { [keyword]: keyword === '$dynamicRef' ? '#x' : 'x' } } });
      expect(attempt).toThrow(SchemaSimError);
      expect(attempt).toThrow(keyword);
    }
    expect(() => compile({ type: 'int' })).toThrow(/"int" is not a JSON Schema type/);
    expect(() => compile({ required: 'age' } as unknown as SchemaNode)).toThrow(/"required" must be an array of strings/);
    expect(() => compile({ properties: { a: 5 } } as unknown as SchemaNode)).toThrow(/"properties" must be/);
    expect(() => compile({ multipleOf: 0 })).toThrow(/"multipleOf" must be a number greater than 0/);
    expect(() => compile({ minLength: -1 })).toThrow(/"minLength" must be a non-negative integer/);
    expect(() => compile({ anyOf: [] })).toThrow(/"anyOf" must be a non-empty array/);
    expect(() => compile({ pattern: '(' })).toThrow(/Invalid regular expression/);
    expect(() => compile({ $ref: '#/$defs/missing' })).toThrow(/Cannot resolve \$ref/);
    let thrown: unknown;
    try {
      compile({ type: 'int' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SchemaSimError);
    expect((thrown as SchemaSimError).code).toBe('schema');
  });

  it('keeps reporting a broken schema through the subschemas that refer back to it', () => {
    const schema = { properties: { child: { $ref: '#' }, broken: { type: 'int' } } };
    const set = new SchemaSet([{ uri: 'test.json', schema }]);
    const root = set.document('test.json')!;
    const validators = new Validators(set);
    expect(() => validators.compile(root.node, root.base)).toThrow(/"int" is not a JSON Schema type/);
    // The child compiled before the problem was found; it must not pretend that all is well.
    expect(() => validators.compile(schema.properties.child, root.base)({ child: {} })).toThrow(/"int" is not a JSON Schema type/);
    expect(() => validators.compile(root.node, root.base)).toThrow(/"int" is not a JSON Schema type/);
  });

  it('accepts the legacy spellings of tuples, dependencies and exclusive bounds', () => {
    const tuple = compile({ items: [{ type: 'integer' }, { type: 'string' }], additionalItems: false } as unknown as SchemaNode);
    expect(tuple([1, 'a'])).toBe(true);
    expect(tuple([1, 'a', 2])).toBe(false);
    expect(tuple(['a'])).toBe(false);
    const dependencies = compile({ dependencies: { a: ['b'], c: { required: ['d'] } } });
    expect(dependencies({ a: 1, b: 2 })).toBe(true);
    expect(dependencies({ a: 1 })).toBe(false);
    expect(dependencies({ c: 1 })).toBe(false);
    expect(dependencies({ c: 1, d: 2 })).toBe(true);
    const draft4 = compile({ maximum: 10, exclusiveMaximum: true } as unknown as SchemaNode);
    expect(draft4(9)).toBe(true);
    expect(draft4(10)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// The schemify house style, across files
// ---------------------------------------------------------------------------------------------

const HOUSE = fileURLToPath(new URL('./fixtures/house/', import.meta.url));

function readTree(dir: string): Array<{ path: string; schema: JsonObject }> {
  const out: Array<{ path: string; schema: JsonObject }> = [];
  const walk = (current: string): void => {
    for (const name of readdirSync(current).sort()) {
      const full = join(current, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.json')) out.push({ path: relative(dir, full), schema: JSON.parse(readFileSync(full, 'utf8')) as JsonObject });
    }
  };
  walk(dir);
  return out;
}

const houseFiles = readTree(HOUSE);

function goodParticipant(): JsonObject {
  return {
    participant_id: 'P0001',
    sex: 1,
    age: 54,
    sleep_minutes: 420,
    nap_yesterday: 1,
    nap_minutes: 30,
    bedtime: '22:45',
    lives_alone: 0,
    household: [
      { member_number: 1, relation: 'partner', age: 56 },
      { member_number: 2, relation: 'child', age: -888 },
    ],
    address: { city: 'Springfield', region: 'north' },
  };
}

/** Deep-copy a record and apply a change to it. */
function altered(change: (record: JsonObject) => void): JsonObject {
  const record = JSON.parse(JSON.stringify(goodParticipant())) as JsonObject;
  change(record);
  return record;
}

const BAD_PARTICIPANTS: Array<[string, JsonObject]> = [
  ['skipped field holds a value', altered((r) => Object.assign(r, { nap_yesterday: 0 }))],
  ['applicable field holds the skip code', altered((r) => Object.assign(r, { nap_minutes: -666 }))],
  ['a required property is missing', altered((r) => delete r.age)],
  ['an undeclared property is present', altered((r) => Object.assign(r, { shoe_size: 42 }))],
  ['a code is not in the list', altered((r) => Object.assign(r, { sex: 3 }))],
  ['a code has the wrong type', altered((r) => Object.assign(r, { sex: '1' }))],
  ['a measure is out of range', altered((r) => Object.assign(r, { sleep_minutes: 961 }))],
  ['the identifier does not match its pattern', altered((r) => Object.assign(r, { participant_id: 'P001' }))],
  ['a pattern-constrained string is malformed', altered((r) => Object.assign(r, { bedtime: '24:00' }))],
  ['a list entry holds an invalid value', altered((r) => ((r.household as JsonObject[])[1]!.age = -5))],
  ['a list entry has an extra field', altered((r) => ((r.household as JsonObject[])[0]!.nickname = 'Sam'))],
  ['a list entry misses a field', altered((r) => delete (r.household as JsonObject[])[0]!.relation)],
  ['the list is forbidden by a rule', altered((r) => Object.assign(r, { lives_alone: 1 }))],
  ['the list is required by a rule', altered((r) => Object.assign(r, { household: [] }))],
  ['a group field is wrong', altered((r) => ((r.address as JsonObject).region = 'centre'))],
  ['a group has an extra field', altered((r) => ((r.address as JsonObject).zip = '12345'))],
];

const OTHER_GOOD: JsonObject[] = [
  altered((r) => Object.assign(r, { participant_id: 'P0002', nap_yesterday: 0, nap_minutes: -666, bedtime: null })),
  altered((r) => Object.assign(r, { participant_id: 'P0003', nap_yesterday: -888, nap_minutes: -888, sex: -555, age: -888 })),
  altered((r) => Object.assign(r, { participant_id: 'P0004', lives_alone: 1, household: [] })),
];

function houseValidators(documents: SchemaDocument[]) {
  const set = new SchemaSet(documents);
  const { located } = set.selectRoot();
  const validators = new Validators(set);
  return { set, located, validators, validate: validators.compile(located.node, located.base) };
}

describe('schemify house style across files', () => {
  const layouts: Array<[string, SchemaDocument[]]> = [
    ['files in their directories', houseFiles.map(({ path, schema }) => ({ uri: path, schema }))],
    // Flat: every file sits in one folder, so references only resolve through the absolute $ids.
    ['files flattened into one folder', houseFiles.map(({ path, schema }) => ({ uri: path.split(/[\\/]/).pop()!, schema }))],
    [
      // Without $ids: references resolve through the file locations alone.
      'files without $id',
      houseFiles.map(({ path, schema }) => {
        const { $id: _dropped, ...rest } = schema;
        return { uri: path, schema: rest };
      }),
    ],
  ];

  for (const [name, documents] of layouts) {
    it(`validates good and bad records: ${name}`, () => {
      const { set, validate } = houseValidators(documents);
      expect(set.warnings).toEqual([]);
      expect(validate([goodParticipant(), ...OTHER_GOOD])).toBe(true);
      for (const [reason, record] of BAD_PARTICIPANTS) {
        expect(validate([record]), reason).toBe(false);
        expect(validate([goodParticipant(), record]), reason).toBe(false);
      }
      expect(validate([])).toBe(false); // minItems
      expect(validate([goodParticipant(), goodParticipant()])).toBe(false); // uniqueItems
      expect(validate(goodParticipant())).toBe(false); // the table is an array
    });
  }

  it('compiles the record schema on its own and reuses compiled nodes', () => {
    const { located, validators } = houseValidators(houseFiles.map(({ path, schema }) => ({ uri: path, schema })));
    const items = (located.node as JsonObject).items as SchemaNode;
    const record = validators.compile(items, located.base);
    expect(record(goodParticipant())).toBe(true);
    for (const [reason, bad] of BAD_PARTICIPANTS) expect(record(bad), reason).toBe(false);
    // A second compile of the same node gives an equivalent predicate without recompiling.
    expect(validators.compile(items, located.base)(goodParticipant())).toBe(true);
  });
});

describe('explain', () => {
  const { located, validators } = houseValidators(houseFiles.map(({ path, schema }) => ({ uri: path, schema })));
  const why = (records: Json, limit?: number) => validators.explain(located.node, located.base, records, limit);

  it('returns nothing for valid data', () => {
    expect(why([goodParticipant(), ...OTHER_GOOD])).toEqual([]);
  });

  it('points at the value a fired rule pins, and names the rule', () => {
    const issues = why([goodParticipant(), altered((r) => Object.assign(r, { participant_id: 'P0009', nap_yesterday: 0 }))]);
    expect(issues).toHaveLength(1);
    const [issue] = issues;
    expect(issue!.instancePath).toBe('/1/nap_minutes');
    expect(issue!.keyword).toBe('const');
    expect(issue!.message).toContain('must be equal to -666');
    expect(issue!.message).toContain('got 30');
    expect(issue!.message).toContain('Skip pattern R001');
    expect(issue!.schemaPath).toBe(
      'https://schemas.example.org/dreamland/sleep/sleep.schema.json#/items/allOf/3/then/properties/nap_minutes/const',
    );
  });

  it('reports the applicability half of a skip pair', () => {
    const [issue] = why([altered((r) => Object.assign(r, { nap_minutes: -666 }))]);
    expect(issue!.instancePath).toBe('/0/nap_minutes');
    expect(issue!.keyword).toBe('not');
    expect(issue!.message).toContain('must not be -666');
    expect(issue!.message).toContain('Applicability R001');
  });

  it('reports a missing required property on the record', () => {
    const [issue] = why([altered((r) => delete r.age)]);
    expect(issue).toMatchObject({ instancePath: '/0', keyword: 'required' });
    expect(issue!.message).toBe('is missing the required property "age"');
    expect(issue!.schemaPath).toBe('https://schemas.example.org/dreamland/sleep/categories/identity.json#/required');
  });

  it('reports an undeclared property', () => {
    const [issue] = why([altered((r) => Object.assign(r, { shoe_size: 42 }))]);
    expect(issue).toMatchObject({ instancePath: '/0', keyword: 'unevaluatedProperties' });
    expect(issue!.message).toContain('"shoe_size"');
  });

  it('describes the alternatives a coded or measured value may take', () => {
    const [code] = why([altered((r) => Object.assign(r, { sex: 3 }))]);
    expect(code).toMatchObject({ instancePath: '/0/sex', keyword: 'oneOf' });
    expect(code!.message).toBe('must be 1, 2 or -555 (got 3)');
    const [measure] = why([altered((r) => Object.assign(r, { sleep_minutes: 961 }))]);
    expect(measure).toMatchObject({ instancePath: '/0/sleep_minutes', keyword: 'anyOf' });
    expect(measure!.message).toBe('must be an integer >= 0 and <= 960 or -888 (got 961)');
  });

  it('locates problems inside list entries and groups', () => {
    const [entry] = why([altered((r) => ((r.household as JsonObject[])[1]!.age = -5))]);
    expect(entry).toMatchObject({ instancePath: '/0/household/1/age', keyword: 'anyOf' });
    expect(entry!.message).toBe('must be an integer >= 0 and <= 120 or -888 (got -5)');
    const [extra] = why([altered((r) => ((r.household as JsonObject[])[0]!.nickname = 'Sam'))]);
    expect(extra).toMatchObject({ instancePath: '/0/household/0', keyword: 'additionalProperties' });
    expect(extra!.message).toContain('"nickname"');
    const [group] = why([altered((r) => ((r.address as JsonObject).region = 'centre'))]);
    expect(group).toMatchObject({ instancePath: '/0/address/region', keyword: 'enum' });
    const [rule] = why([altered((r) => Object.assign(r, { lives_alone: 1 }))]);
    expect(rule).toMatchObject({ instancePath: '/0/household', keyword: 'maxItems' });
    expect(rule!.message).toContain('Rule R002');
  });

  it('reports table-level problems and respects the limit', () => {
    expect(why([])[0]).toMatchObject({ instancePath: '', keyword: 'minItems' });
    const duplicate = why([goodParticipant(), goodParticipant()]);
    expect(duplicate[0]).toMatchObject({ instancePath: '', keyword: 'uniqueItems' });
    expect(duplicate[0]!.message).toContain('items 0 and 1 are equal');
    const many = Array.from({ length: 30 }, (_, i) => altered((r) => Object.assign(r, { participant_id: `bad${i}` })));
    expect(why(many)).toHaveLength(20);
    expect(why(many, 3)).toHaveLength(3);
    expect(why(many, 3).map((issue) => issue.instancePath)).toEqual(['/0/participant_id', '/1/participant_id', '/2/participant_id']);
  });

  it('explains the remaining keyword families', () => {
    expect(explain({ type: ['integer', 'null'] }, 'x')[0]!.message).toBe('must be integer or null (got string)');
    expect(explain({ oneOf: [{ type: 'integer' }, { minimum: 0 }] }, 3)[0]!.message).toContain('matches 2');
    expect(explain({ not: { type: 'string' } }, 'x')[0]).toMatchObject({ keyword: 'not' });
    expect(explain({ contains: { const: 1 }, minContains: 2 }, [1, 2])[0]!.message).toBe('must contain at least 2 matching items (found 1)');
    expect(explain({ prefixItems: [{ type: 'string' }], items: false }, ['a', 1])[0]).toMatchObject({ instancePath: '/1', keyword: 'false schema' });
    expect(explain({ dependentRequired: { a: ['b'] } }, { a: 1 })[0]!.message).toBe('must have the property "b" when "a" is present');
    expect(explain({ propertyNames: { maxLength: 1 } }, { ab: 1 })[0]!.message).toContain('"ab"');
    expect(explain({ patternProperties: { '^n_': { type: 'number' } } }, { n_x: 'a' })[0]).toMatchObject({ instancePath: '/n_x', keyword: 'type' });
    expect(explain({ maxProperties: 1 }, { a: 1, b: 2 })[0]).toMatchObject({ keyword: 'maxProperties' });
    expect(explain({ multipleOf: 0.5 }, 0.3)[0]).toMatchObject({ keyword: 'multipleOf' });
    expect(explain({ minLength: 3 }, 'ab')[0]!.message).toBe('must have at least 3 characters (has 2)');
    expect(explain({ pattern: '^a' }, 'b')[0]).toMatchObject({ keyword: 'pattern' });
    expect(explain({ prefixItems: [true], unevaluatedItems: false }, [1, 2])[0]).toMatchObject({ keyword: 'unevaluatedItems' });
    const paths = explain({ properties: { 'a/b': { properties: { 'c~d': { const: 1 } } } } }, { 'a/b': { 'c~d': 2 } });
    expect(paths[0]!.instancePath).toBe('/a~1b/c~0d');
    expect(explain(false, 1)[0]).toMatchObject({ instancePath: '', keyword: 'false schema' });
  });
});

// ---------------------------------------------------------------------------------------------
// Differential fuzzing
// ---------------------------------------------------------------------------------------------

const VALUES: Json[] = [null, true, false, 0, 1, 2, 3, -1, 1.5, 2.5, 'a', 'b', 'ab', '', 'ba'];
const NAMES = ['a', 'b', 'c'];
const TYPES = ['null', 'boolean', 'number', 'integer', 'string', 'array', 'object'];
const PATTERNS = ['^a', 'b$', '^[ab]+$', 'a|b', '^$', '^.{2}$'];

interface FuzzContext {
  /** Names under `$defs` that may be referenced. */
  defs: string[];
  /** Whether `unevaluatedProperties` and `unevaluatedItems` may appear. Ajv is no oracle for them (see `forAjv`). */
  unevaluated: boolean;
  /**
   * Favour the keywords that produce and consume annotations (`properties`, `items`, in-place applicators,
   * `unevaluated*`) over plain assertions, to exercise the bookkeeping behind `unevaluatedProperties`/`unevaluatedItems`.
   */
  annotations: boolean;
}

const pick = <T>(rng: Rng, items: readonly T[]): T => items[rng.int(items.length)]!;
const chance = (rng: Rng, probability: number): boolean => rng.next() < probability;
const some = <T>(rng: Rng, items: readonly T[], probability = 0.5): T[] => items.filter(() => chance(rng, probability));

/** A random instance; with `structured`, an array or an object rather than a scalar. */
function randomValue(rng: Rng, depth: number, structured = false): Json {
  const roll = structured ? 0.55 + 0.45 * rng.next() : rng.next();
  if (depth <= 0 || roll < 0.55) return pick(rng, VALUES);
  if (roll < 0.75) return Array.from({ length: rng.int(5) }, () => randomValue(rng, depth - 1));
  const object: JsonObject = {};
  for (const name of [...NAMES, 'ab']) if (chance(rng, 0.45)) object[name] = randomValue(rng, depth - 1);
  return object;
}

/**
 * Alternatives for `anyOf` or `oneOf`. Now and then most of them only pin constants, like the choices of a coded
 * variable, and they may overlap: the validator folds such alternatives into set lookups.
 */
function alternatives(rng: Rng, sub: () => SchemaNode): SchemaNode[] {
  if (chance(rng, 0.75)) return Array.from({ length: 1 + rng.int(3) }, sub);
  return Array.from({ length: 2 + rng.int(3) }, (): SchemaNode => {
    const roll = rng.next();
    if (roll < 0.4) return { const: pick(rng, VALUES) };
    if (roll < 0.7) return { enum: [...new Set([pick(rng, VALUES), pick(rng, VALUES), pick(rng, VALUES)])] };
    if (roll < 0.8) return { type: pick(rng, TYPES), const: pick(rng, VALUES) };
    if (roll < 0.88) return { enum: [...new Set([pick(rng, VALUES), pick(rng, VALUES)])], const: pick(rng, VALUES) };
    return sub();
  });
}

/** Add one family of keywords to `schema`. */
function addKeywords(rng: Rng, schema: JsonObject, depth: number, context: FuzzContext): void {
  const leaf = ['type', 'const', 'enum', 'numeric', 'string'];
  const nested = context.annotations
    ? ['object', 'object', 'object', 'array', 'array', 'allOf', 'anyOf', 'anyOf', 'oneOf', 'if', 'if', 'if', 'ref', 'not', 'type', 'const']
    : ['object', 'object', 'array', 'array', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'ref', ...leaf];
  const sub = (): SchemaNode => randomSchema(rng, depth - 1, context);
  switch (pick(rng, depth > 0 ? nested : leaf)) {
    case 'type':
      schema.type = chance(rng, 0.7) ? pick(rng, TYPES) : [...new Set([pick(rng, TYPES), pick(rng, TYPES), pick(rng, TYPES)])];
      break;
    case 'const':
      schema.const = chance(rng, 0.85) ? pick(rng, VALUES) : pick(rng, [[1], { a: 1 }, [], {}] as Json[]);
      break;
    case 'enum':
      schema.enum = [...new Set(Array.from({ length: 1 + rng.int(4) }, () => pick(rng, VALUES)))];
      break;
    case 'numeric':
      for (const keyword of some(rng, ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'], 0.4)) {
        schema[keyword] = pick(rng, [-1, 0, 1, 2, 3]);
      }
      // Divisors that divide exactly in binary: Ajv divides in floating point, schemasim in decimal.
      if (chance(rng, 0.4)) schema.multipleOf = pick(rng, [1, 2, 3, 0.5]);
      break;
    case 'string':
      if (chance(rng, 0.5)) schema.minLength = rng.int(3);
      if (chance(rng, 0.5)) schema.maxLength = rng.int(4);
      if (chance(rng, 0.6)) schema.pattern = pick(rng, PATTERNS);
      break;
    case 'object': {
      const keywords = ['properties', 'required', 'additionalProperties', 'patternProperties', 'propertyNames', 'size', 'dependentRequired', 'dependentSchemas'];
      if (context.unevaluated) keywords.push('unevaluatedProperties');
      for (const keyword of some(rng, keywords, context.annotations ? 0.4 : 0.3)) {
        if (keyword === 'properties') schema.properties = Object.fromEntries(some(rng, NAMES, 0.6).map((name) => [name, sub()]));
        else if (keyword === 'required') schema.required = some(rng, NAMES, 0.4);
        else if (keyword === 'additionalProperties') schema.additionalProperties = sub();
        else if (keyword === 'patternProperties') schema.patternProperties = { [pick(rng, ['^a', 'b$', '^c$'])]: sub() };
        else if (keyword === 'propertyNames') {
          schema.propertyNames = pick(rng, [{ pattern: '^[ab]' }, { maxLength: 1 }, { enum: ['a', 'b'] }, { const: 'a' }] as JsonObject[]);
        } else if (keyword === 'size') schema[chance(rng, 0.5) ? 'minProperties' : 'maxProperties'] = rng.int(3);
        else if (keyword === 'dependentRequired') schema.dependentRequired = { [pick(rng, NAMES)]: some(rng, NAMES, 0.5) };
        else if (keyword === 'dependentSchemas') schema.dependentSchemas = { [pick(rng, NAMES)]: sub() };
        else schema.unevaluatedProperties = chance(rng, 0.6) ? false : sub();
      }
      break;
    }
    case 'array': {
      const keywords = ['items', 'prefixItems', 'contains', 'size', 'uniqueItems'];
      if (context.unevaluated) keywords.push('unevaluatedItems');
      for (const keyword of some(rng, keywords, 0.35)) {
        if (keyword === 'items') schema.items = sub();
        else if (keyword === 'prefixItems') schema.prefixItems = Array.from({ length: 1 + rng.int(3) }, sub);
        else if (keyword === 'contains') {
          schema.contains = sub();
          if (chance(rng, 0.4)) schema.minContains = rng.int(3);
          if (chance(rng, 0.4)) schema.maxContains = 1 + rng.int(2);
        } else if (keyword === 'size') schema[chance(rng, 0.5) ? 'minItems' : 'maxItems'] = rng.int(3);
        else if (keyword === 'uniqueItems') schema.uniqueItems = true;
        else schema.unevaluatedItems = chance(rng, 0.6) ? false : sub();
      }
      break;
    }
    case 'allOf':
      schema.allOf = Array.from({ length: 1 + rng.int(3) }, sub);
      break;
    case 'anyOf':
      schema.anyOf = alternatives(rng, sub);
      break;
    case 'oneOf':
      schema.oneOf = alternatives(rng, sub);
      break;
    case 'not':
      schema.not = sub();
      break;
    case 'if':
      schema.if = sub();
      if (chance(rng, 0.85)) schema.then = sub();
      if (chance(rng, 0.5)) schema.else = sub();
      break;
    default:
      if (context.defs.length > 0) schema.$ref = `#/$defs/${pick(rng, context.defs)}`;
  }
}

function randomSchema(rng: Rng, depth: number, context: FuzzContext): SchemaNode {
  if (chance(rng, 0.04)) return chance(rng, 0.7);
  const schema: JsonObject = {};
  const families = 1 + rng.int(depth > 0 ? 3 : 2);
  for (let i = 0; i < families; i++) addKeywords(rng, schema, depth, context);
  return schema;
}

/** A random schema over every keyword, with two `$defs` to refer to. */
function randomDocument(rng: Rng, annotations: boolean): SchemaNode {
  // Without the annotation focus, half of the schemas leave `unevaluated*` out, which keeps Ajv in play for them.
  const context: FuzzContext = { defs: [], unevaluated: annotations || chance(rng, 0.5), annotations };
  const defs: JsonObject = {};
  for (const name of ['d1', 'd2']) defs[name] = randomSchema(rng, 1, context);
  const main = randomSchema(rng, 3, { ...context, defs: ['d1', 'd2'] });
  if (typeof main === 'boolean') return main;
  if (annotations) {
    // An `unevaluated*` keyword at the root sees everything the in-place subschemas below it evaluated.
    if (chance(rng, 0.7)) main.unevaluatedProperties = chance(rng, 0.7) ? false : randomSchema(rng, 0, context);
    if (chance(rng, 0.5)) main.unevaluatedItems = chance(rng, 0.7) ? false : randomSchema(rng, 0, context);
  }
  return { ...main, $defs: defs };
}

const FIELDS = ['a', 'b', 'c', 'ab'];
/** Mostly 1, which most variable schemas below accept, so that a fair share of the records is valid. */
const FIELD_VALUES: Json[] = [1, 1, 1, 1, 0, 2, 1.5, 'a', null];

/**
 * A random record schema shaped like schemify's output: variables declared in category schemas (here under
 * `$defs`) that the record pulls in through `allOf` → `$ref`, coded and measured variables that share a sentinel
 * through `$ref`, `if`/`then` rules between variables, sometimes a choice between two groups of variables, and
 * `unevaluatedProperties` on the record. Rules and groups may mention a variable that no category declares, which
 * makes the set of evaluated properties depend on the record.
 */
function houseStyleSchema(rng: Rng): SchemaNode {
  const variable = (): SchemaNode =>
    pick<SchemaNode>(rng, [
      true,
      { type: 'number' },
      { type: ['integer', 'null'] },
      { enum: [0, 1, 'a'] },
      { const: 1 },
      { not: { const: 0 } },
      { oneOf: [{ const: 0, title: 'No' }, { const: 1, title: 'Yes' }, { $ref: '#/$defs/unknown' }] },
      { anyOf: [{ type: 'integer', minimum: 1 }, { $ref: '#/$defs/unknown' }] },
    ]);
  const declare = (names: string[]): JsonObject => ({
    type: 'object',
    properties: Object.fromEntries(names.map((name) => [name, variable()])),
    required: some(rng, names, 0.25),
  });
  const members: SchemaNode[] = [{ $ref: '#/$defs/d1' }];
  if (chance(rng, 0.6)) members.push({ $ref: '#/$defs/d2' });
  for (let rules = rng.int(4); rules > 0; rules--) {
    const gate = pick(rng, FIELDS);
    const condition: JsonObject = { properties: { [gate]: variable() } };
    if (chance(rng, 0.7)) condition.required = [gate];
    const rule: JsonObject = { if: condition, then: { properties: { [pick(rng, FIELDS)]: variable() } } };
    if (chance(rng, 0.3)) rule.else = { properties: { [pick(rng, FIELDS)]: variable() } };
    members.push(rule);
  }
  const schema: JsonObject = { type: 'object', allOf: members, unevaluatedProperties: chance(rng, 0.8) ? false : variable() };
  if (chance(rng, 0.3)) schema.properties = { [pick(rng, FIELDS)]: variable() };
  if (chance(rng, 0.3)) schema[chance(rng, 0.5) ? 'anyOf' : 'oneOf'] = [declare(some(rng, FIELDS, 0.4)), declare(some(rng, FIELDS, 0.4))];
  schema.$defs = {
    d1: declare(some(rng, FIELDS, 0.85)),
    d2: declare(some(rng, FIELDS, 0.5)),
    unknown: { const: 'a', title: "Don't know" },
  };
  return schema;
}

function randomRecord(rng: Rng): Json {
  const record: JsonObject = {};
  for (const name of FIELDS) if (chance(rng, 0.55)) record[name] = pick(rng, FIELD_VALUES);
  return record;
}

/** What a schema evaluated in an instance: the annotations `unevaluatedProperties` and `unevaluatedItems` consult. */
interface Evaluation {
  properties: Set<string>;
  items: Set<number>;
}

/**
 * A deliberately naive evaluator for the keywords the fuzzer emits, written straight from the specification with
 * none of the validator's shortcuts (no compilation, no static analysis, annotations always collected). It returns
 * what the schema evaluated in `value`, or `undefined` when `value` is invalid. `root` is the document, for `$ref`.
 */
function evaluate(schema: SchemaNode, value: Json, root: SchemaNode): Evaluation | undefined {
  const seen: Evaluation = { properties: new Set(), items: new Set() };
  if (typeof schema === 'boolean') return schema ? seen : undefined;
  const valid = (sub: Json | undefined, instance: Json): boolean => evaluate(sub as SchemaNode, instance, root) !== undefined;
  /** Apply a subschema to the same instance; when it passes, what it evaluated counts for this schema too. */
  const inPlace = (sub: Json | undefined): boolean => {
    const result = evaluate(sub as SchemaNode, value, root);
    if (result === undefined) return false;
    for (const name of result.properties) seen.properties.add(name);
    for (const index of result.items) seen.items.add(index);
    return true;
  };
  const list = (keyword: string): Json[] => (schema[keyword] as Json[] | undefined) ?? [];
  const map = (keyword: string): JsonObject => (schema[keyword] as JsonObject | undefined) ?? {};
  const limit = (keyword: string, fallback: number): number => (schema[keyword] as number | undefined) ?? fallback;

  if (schema.type !== undefined) {
    const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    const accepts = (type: Json): boolean => type === kind || (type === 'integer' && Number.isInteger(value));
    if (![schema.type].flat().some(accepts)) return undefined;
  }
  if ('const' in schema && !isDeepStrictEqual(schema.const, value)) return undefined;
  if (schema.enum !== undefined && !list('enum').some((member) => isDeepStrictEqual(member, value))) return undefined;

  if (typeof value === 'number') {
    if (value < limit('minimum', -Infinity) || value > limit('maximum', Infinity)) return undefined;
    if (value <= limit('exclusiveMinimum', -Infinity) || value >= limit('exclusiveMaximum', Infinity)) return undefined;
    if (schema.multipleOf !== undefined && !Number.isInteger(value / (schema.multipleOf as number))) return undefined;
  }
  if (typeof value === 'string') {
    const length = [...value].length;
    if (length < limit('minLength', 0) || length > limit('maxLength', Infinity)) return undefined;
    if (schema.pattern !== undefined && !new RegExp(schema.pattern as string, 'u').test(value)) return undefined;
  }
  if (Array.isArray(value)) {
    if (value.length < limit('minItems', 0) || value.length > limit('maxItems', Infinity)) return undefined;
    const repeats = (item: Json, index: number): boolean => value.slice(0, index).some((earlier) => isDeepStrictEqual(earlier, item));
    if (schema.uniqueItems === true && value.some(repeats)) return undefined;
    const prefix = list('prefixItems');
    for (let i = 0; i < value.length; i++) {
      const sub = i < prefix.length ? prefix[i] : schema.items;
      if (sub === undefined) continue;
      if (!valid(sub, value[i]!)) return undefined;
      seen.items.add(i);
    }
    if (schema.contains !== undefined) {
      const matches = value.map((_, i) => i).filter((i) => valid(schema.contains, value[i]!));
      if (matches.length < limit('minContains', 1) || matches.length > limit('maxContains', Infinity)) return undefined;
      for (const i of matches) seen.items.add(i);
    }
  }
  if (isObject(value)) {
    const names = Object.keys(value);
    if (names.length < limit('minProperties', 0) || names.length > limit('maxProperties', Infinity)) return undefined;
    if (list('required').some((name) => !names.includes(name as string))) return undefined;
    for (const [name, needed] of Object.entries(map('dependentRequired'))) {
      if (names.includes(name) && (needed as string[]).some((other) => !names.includes(other))) return undefined;
    }
    for (const name of names) {
      const subs: Json[] = [];
      if (Object.hasOwn(map('properties'), name)) subs.push(map('properties')[name]!);
      for (const [pattern, sub] of Object.entries(map('patternProperties'))) {
        if (new RegExp(pattern, 'u').test(name)) subs.push(sub);
      }
      if (subs.length === 0 && schema.additionalProperties !== undefined) subs.push(schema.additionalProperties);
      if (subs.some((sub) => !valid(sub, value[name]!))) return undefined;
      if (subs.length > 0) seen.properties.add(name);
      if (schema.propertyNames !== undefined && !valid(schema.propertyNames, name)) return undefined;
      if (Object.hasOwn(map('dependentSchemas'), name) && !inPlace(map('dependentSchemas')[name])) return undefined;
    }
  }

  if (typeof schema.$ref === 'string') {
    const target = ((root as JsonObject).$defs as JsonObject)[schema.$ref.replace('#/$defs/', '')];
    if (!inPlace(target)) return undefined;
  }
  if (!list('allOf').every(inPlace)) return undefined;
  // Every alternative is tried: each one that passes contributes what it evaluated.
  if (schema.anyOf !== undefined && list('anyOf').filter(inPlace).length === 0) return undefined;
  if (schema.oneOf !== undefined) {
    const passing = list('oneOf').filter((sub) => valid(sub, value));
    if (passing.length !== 1 || !inPlace(passing[0])) return undefined;
  }
  if (schema.not !== undefined && valid(schema.not, value)) return undefined;
  if (schema.if !== undefined) {
    const branch = inPlace(schema.if) ? schema.then : schema.else;
    if (branch !== undefined && !inPlace(branch)) return undefined;
  }

  if (schema.unevaluatedProperties !== undefined && isObject(value)) {
    for (const name of Object.keys(value)) {
      if (!seen.properties.has(name) && !valid(schema.unevaluatedProperties, value[name]!)) return undefined;
      seen.properties.add(name);
    }
  }
  if (schema.unevaluatedItems !== undefined && Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!seen.items.has(i) && !valid(schema.unevaluatedItems, value[i]!)) return undefined;
      seen.items.add(i);
    }
  }
  return seen;
}

/** Apply `rewrite` to every subschema of `schema`, innermost first, without touching the original. */
function mapSchemas(schema: SchemaNode, rewrite: (node: JsonObject) => JsonObject): SchemaNode {
  if (typeof schema === 'boolean') return schema;
  const out: JsonObject = { ...schema };
  for (const keyword of SCHEMA_KEYWORDS) {
    if (out[keyword] !== undefined) out[keyword] = mapSchemas(out[keyword] as SchemaNode, rewrite);
  }
  for (const keyword of SCHEMA_LIST_KEYWORDS) {
    const children = out[keyword];
    if (Array.isArray(children)) out[keyword] = children.map((child) => mapSchemas(child as SchemaNode, rewrite));
  }
  for (const keyword of SCHEMA_MAP_KEYWORDS) {
    const children = out[keyword];
    if (isObject(children)) {
      out[keyword] = Object.fromEntries(Object.entries(children).map(([name, child]) => [name, mapSchemas(child as SchemaNode, rewrite)]));
    }
  }
  return rewrite(out);
}

const usesUnevaluated = (schema: SchemaNode): boolean => JSON.stringify(schema).includes('"unevaluated');

/**
 * Ajv 8.20 is the second oracle, where its verdict can be trusted. Its bookkeeping of evaluated properties and
 * items cannot be, in general (every example here was checked against it):
 *
 * - `unevaluatedItems` compares the array length with a count that is `undefined` or `true` when it depends on
 *   which branch passed, and `contains` counts as evaluating every item: `[1]` passes
 *   `{ anyOf: [{ prefixItems: [{ type: 'string' }] }, true], unevaluatedItems: false }`, `[1, 2]` fails
 *   `{ anyOf: [{ items: true }], unevaluatedItems: false }`, `['a', 1]` passes
 *   `{ contains: { type: 'string' }, unevaluatedItems: false }`.
 * - What a subschema evaluated can still count after that subschema failed: `{ c: 1 }` passes
 *   `{ anyOf: [{}, { patternProperties: { '^c': false } }], unevaluatedProperties: false }`, and `{ a: 1, b: 1 }` passes
 *   `{ anyOf: [{ type: 'boolean', anyOf: [{ properties: { a: true } }] }, { properties: { b: true } }], unevaluatedProperties: false }`.
 * - With `dependentSchemas`, an absent trigger makes Ajv forget what the schema's own `properties` evaluated:
 *   `{ c: 1 }` fails `{ properties: { c: true }, dependentSchemas: { a: { properties: { b: true } } }, unevaluatedProperties: false }`.
 *
 * So Ajv is consulted on schemas without `unevaluated*` keywords and on house-style record schemas, whose shape
 * stays clear of the above. Two more defects are phrased around: Ajv compiles the equivalent schema returned here,
 * while schemasim always validates the original.
 *
 * 1. When an array is shorter than the first non-trivial `prefixItems` entry, the flag guarding the array keywords
 *    generated after it is never assigned and an adjacent `contains` is skipped: `[]` passes
 *    `{ prefixItems: [{ type: 'string' }], contains: true }`. So `contains` moves into an `allOf` branch.
 * 2. What an `if` evaluated counts even when it fails, and not at all when there is neither `then` nor `else`:
 *    `{ c: 1 }` passes `{ if: { properties: { c: true }, required: ['b'] }, then: false, unevaluatedProperties: false }`
 *    and fails `{ if: { properties: { c: true } }, unevaluatedProperties: false }`. So next to `unevaluatedProperties`,
 *    `if`/`then`/`else` become `anyOf: [{ allOf: [if, then] }, { allOf: [{ not: if }, else] }]`, which is valid for
 *    the same instances and evaluates the same properties.
 */
function forAjv(schema: SchemaNode): SchemaNode {
  const tracksProperties = usesUnevaluated(schema);
  return mapSchemas(schema, (node) => {
    const extra: SchemaNode[] = [];
    const { allOf, ...withoutAllOf } = node;
    let rest: JsonObject = withoutAllOf;
    if (rest.prefixItems !== undefined && rest.contains !== undefined) {
      const { contains, minContains, maxContains, ...others } = rest;
      const moved: JsonObject = { contains };
      if (minContains !== undefined) moved.minContains = minContains;
      if (maxContains !== undefined) moved.maxContains = maxContains;
      extra.push(moved);
      rest = others;
    }
    if (tracksProperties && rest.if !== undefined) {
      const { if: condition, then: consequent = true, else: alternative = true, ...others } = rest;
      extra.push({ anyOf: [{ allOf: [condition, consequent] }, { allOf: [{ not: condition }, alternative] }] });
      rest = others;
    }
    if (extra.length === 0) return node;
    return { ...rest, allOf: [...(Array.isArray(allOf) ? allOf : []), ...extra] };
  });
}

const newAjv = (): Ajv2020 => new Ajv2020({ strict: false, allErrors: false, validateFormats: false, logger: false });

const ALWAYS: SchemaNode = { type: TYPES };

/**
 * The schema again, behind a wrapper whose `unevaluated*` keywords accept anything: the verdict cannot change, but
 * every in-place subschema is now compiled in annotation-tracking mode.
 */
function tracking(schema: SchemaNode): SchemaNode {
  if (typeof schema === 'boolean') return { anyOf: [schema], unevaluatedProperties: ALWAYS, unevaluatedItems: ALWAYS };
  const { $defs, ...rest } = schema;
  return { $defs: $defs ?? {}, anyOf: [rest], unevaluatedProperties: ALWAYS, unevaluatedItems: ALWAYS };
}

/** Verdicts on one value. They must all be the same. */
interface Verdicts {
  reference: boolean;
  /** `Validators.compile`. */
  compiled: boolean;
  /** `Validators.explain`, which walks the schema on its own, found no keyword that the value violates. */
  explained: boolean;
  /** `Validators.compile` in annotation-tracking mode. */
  tracked: boolean;
  /** Absent when Ajv was not consulted, refused the schema, or its generated code crashed on the value. */
  ajv?: boolean;
}

const schemasimAgrees = (v: Verdicts): boolean => v.compiled === v.reference && v.explained === v.reference && v.tracked === v.reference;
const unanimous = (v: Verdicts): boolean => schemasimAgrees(v) && (v.ajv === undefined || v.ajv === v.reference);

/** Compile `schema` every way and return a function that collects the verdicts on a value. */
function judge(schema: SchemaNode, ajv: Ajv2020 | undefined): (value: Json) => Verdicts {
  let oracle: ((value: unknown) => boolean) | undefined;
  try {
    oracle = ajv?.compile(forAjv(schema)) as typeof oracle;
  } catch {
    // Ajv refuses the schema: no second opinion.
  }
  const set = new SchemaSet([{ uri: 'fuzz.json', schema }]);
  const root = set.document('fuzz.json')!;
  const validators = new Validators(set);
  const compiled = validators.compile(root.node, root.base);
  const tracked = compile(tracking(schema));
  return (value) => {
    let byAjv: boolean | undefined;
    try {
      byAjv = oracle?.(value);
    } catch {
      // Ajv's generated code crashed: no second opinion.
    }
    return {
      reference: evaluate(schema, value, schema) !== undefined,
      compiled: compiled(value),
      // The catch-all issue (keyword "schema") means the walk found nothing wrong, whatever the compiled check said.
      explained: validators.explain(root.node, root.base, value).every((issue) => issue.keyword === 'schema'),
      tracked: tracked(value),
      ajv: byAjv,
    };
  };
}

/** Every value obtained from `value` by dropping one member or replacing one object by `true` or `false`. */
function* simplifications(value: Json): Generator<Json> {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      yield value.filter((_, j) => j !== i);
      for (const inner of simplifications(value[i]!)) yield value.map((item, j) => (j === i ? inner : item));
    }
  } else if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      const { [key]: _dropped, ...rest } = value;
      yield rest;
      if (isObject(child)) {
        yield { ...value, [key]: true };
        yield { ...value, [key]: false };
      }
      for (const inner of simplifications(child)) yield { ...value, [key]: inner };
    }
  }
}

/** Greedily simplify a schema for as long as `disagrees` holds, so that a failure is short enough to read. */
function shrink(schema: SchemaNode, disagrees: (candidate: SchemaNode) => boolean): SchemaNode {
  const keeps = (candidate: Json): candidate is SchemaNode => {
    if (typeof candidate !== 'boolean' && !isObject(candidate)) return false;
    try {
      return disagrees(candidate);
    } catch {
      return false; // no longer a schema that compiles
    }
  };
  let current = schema;
  for (let progress = true; progress; ) {
    progress = false;
    for (const candidate of simplifications(current)) {
      if (keeps(candidate)) {
        current = candidate;
        progress = true;
        break;
      }
    }
  }
  return current;
}

/**
 * Every run draws the same schemas, so that a failure can be reproduced. To look further, draw more of them or
 * different ones: `FUZZ_SCALE=10 FUZZ_SEED=2 npx vitest run test/schema/validate.test.ts -t fuzzing`.
 */
const FUZZ_SCALE = Number(process.env.FUZZ_SCALE) || 1;
const FUZZ_SEED = process.env.FUZZ_SEED ?? '';
const FUZZ_OPTIONS = { timeout: 60_000 * Math.max(1, FUZZ_SCALE) };

interface Profile {
  /** Names the run and, with `FUZZ_SEED`, seeds its random numbers. */
  name: string;
  /** How many schemas to draw when `FUZZ_SCALE` is 1. */
  schemas: number;
  instancesPerSchema: number;
  schema(rng: Rng): SchemaNode;
  value(rng: Rng): Json;
  /** Can Ajv's verdict on this schema be trusted? See `forAjv`. */
  trustsAjv(schema: SchemaNode): boolean;
  /** The least share of verdicts Ajv must have been consulted on, so that a generator change cannot sideline it unnoticed. */
  ajvShare: number;
}

/** Compare every verdict on random schemas and values. Prints one summary line and returns the disagreements, shrunk. */
function fuzz(profile: Profile): string[] {
  const rng = createRng(`${profile.name}${FUZZ_SEED}`);
  const schemas = Math.round(profile.schemas * FUZZ_SCALE);
  let ajv = newAjv();
  const disagreements: string[] = [];
  let compared = 0;
  let valid = 0;
  let withAjv = 0;
  for (let s = 0; s < schemas; s++) {
    if (s % 250 === 249) ajv = newAjv(); // Ajv keeps every schema it compiled; start afresh now and then
    const schema = profile.schema(rng);
    const verdictsOf = judge(schema, profile.trustsAjv(schema) ? ajv : undefined);
    for (let i = 0; i < profile.instancesPerSchema; i++) {
      const value = profile.value(rng);
      const verdicts = verdictsOf(value);
      compared++;
      if (verdicts.reference) valid++;
      if (verdicts.ajv !== undefined) withAjv++;
      if (!unanimous(verdicts) && disagreements.length < 5) {
        // Shrink against the party that disagrees: schemasim itself, or else Ajv alone.
        const ajvAlone = schemasimAgrees(verdicts);
        const small = ajvAlone
          ? shrink(schema, (candidate) => !unanimous(judge(candidate, newAjv())(value)))
          : shrink(schema, (candidate) => !schemasimAgrees(judge(candidate, undefined)(value)));
        const shrunk = judge(small, ajvAlone ? newAjv() : undefined)(value);
        disagreements.push(
          `${ajvAlone ? 'only Ajv disagrees (forAjv lists its known defects)' : 'schemasim disagrees'}: ` +
            `schema ${JSON.stringify(small)} value ${JSON.stringify(value)} verdicts ${JSON.stringify(shrunk)}`,
        );
      }
    }
  }
  process.stdout.write(
    `fuzz, ${profile.name}: ${schemas} schemas, ${compared} verdicts checked against the reference evaluator ` +
      `(${Math.round((100 * valid) / compared)}% valid), ${withAjv} of them also against Ajv; ${disagreements.length} disagreements\n`,
  );
  // The comparison only means something if both verdicts are common and Ajv has its say where it should.
  expect(valid / compared).toBeGreaterThan(0.1);
  expect(valid / compared).toBeLessThan(0.9);
  expect(withAjv / compared).toBeGreaterThanOrEqual(profile.ajvShare);
  return disagreements;
}

describe('differential fuzzing against a reference evaluator and Ajv', () => {
  it('agrees on random schemas over every keyword', FUZZ_OPTIONS, () => {
    const disagreements = fuzz({
      name: 'every keyword',
      schemas: 2500,
      instancesPerSchema: 12,
      schema: (rng) => randomDocument(rng, false),
      value: (rng) => randomValue(rng, 3),
      trustsAjv: (schema) => !usesUnevaluated(schema),
      ajvShare: 0.5,
    });
    expect(disagreements).toEqual([]);
  });

  it('agrees on random schemas built around unevaluatedProperties and unevaluatedItems', FUZZ_OPTIONS, () => {
    const disagreements = fuzz({
      name: 'annotations',
      schemas: 2500,
      instancesPerSchema: 12,
      schema: (rng) => randomDocument(rng, true),
      value: (rng) => randomValue(rng, 3, true),
      trustsAjv: (schema) => !usesUnevaluated(schema),
      ajvShare: 0,
    });
    expect(disagreements).toEqual([]);
  });

  it('agrees on random record schemas in the schemify house style', FUZZ_OPTIONS, () => {
    const disagreements = fuzz({
      name: 'house style',
      schemas: 2500,
      instancesPerSchema: 12,
      schema: houseStyleSchema,
      value: randomRecord,
      trustsAjv: () => true,
      ajvShare: 0.99,
    });
    expect(disagreements).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Performance
// ---------------------------------------------------------------------------------------------

/** A house-style schema set with `propertyCount` variables in ten categories and `ruleCount` skip rules. */
function wideSchema(propertyCount: number, ruleCount: number): { documents: SchemaDocument[]; record: (i: number) => JsonObject } {
  const root = 'https://schemas.example.org/wide/';
  const defs = {
    $id: `${root}common/defs.json`,
    $defs: {
      not_applicable: { const: -666, title: 'Not applicable', 'x-value-kind': 'sentinel' },
      dont_know: { const: -888, title: "Don't know", 'x-value-kind': 'sentinel' },
    },
  };
  const categories = 10;
  const perCategory = propertyCount / categories;
  const documents: SchemaDocument[] = [{ uri: 'common/defs.json', schema: defs }];
  const kinds: string[] = [];
  for (let c = 0; c < categories; c++) {
    const properties: JsonObject = {};
    for (let p = 0; p < perCategory; p++) {
      const index = c * perCategory + p;
      const name = `v${index}`;
      const kind = ['code', 'code', 'measure', 'code', 'measure', 'text', 'code', 'measure', 'number', 'code'][index % 10]!;
      kinds.push(kind);
      if (kind === 'code') {
        properties[name] = {
          title: `Variable ${index}`,
          oneOf: [
            { const: 0, title: 'No' },
            { const: 1, title: 'Yes' },
            { const: 2, title: 'Sometimes' },
            { $ref: '../../common/defs.json#/$defs/not_applicable' },
            { $ref: '../../common/defs.json#/$defs/dont_know' },
          ],
        };
      } else if (kind === 'measure') {
        properties[name] = {
          title: `Variable ${index}`,
          'x-unit': 'units',
          anyOf: [
            { type: 'integer', minimum: 0, maximum: 500 },
            { $ref: '../../common/defs.json#/$defs/not_applicable' },
            { $ref: '../../common/defs.json#/$defs/dont_know' },
          ],
        };
      } else if (kind === 'text') {
        properties[name] = { title: `Variable ${index}`, type: 'string', pattern: '^[A-Z][0-9]{3}$' };
      } else {
        properties[name] = { title: `Variable ${index}`, type: 'number', minimum: 0, maximum: 100 };
      }
    }
    documents.push({
      uri: `table/categories/c${c}.json`,
      schema: {
        $id: `${root}table/categories/c${c}.json`,
        type: 'object',
        'x-variable-group': `Category ${c}`,
        properties,
        required: Object.keys(properties),
      },
    });
  }
  // Rule r: when gate (a code) is 0, target (the next measure) holds the skip code.
  const gates = kinds.map((kind, i) => (kind === 'code' ? i : -1)).filter((i) => i >= 0);
  const targets = kinds.map((kind, i) => (kind === 'measure' ? i : -1)).filter((i) => i >= 0);
  const rules: JsonObject[] = [];
  for (let r = 0; r < ruleCount; r++) {
    const gate = `v${gates[r % gates.length]!}`;
    const target = `v${targets[r % targets.length]!}`;
    rules.push({
      $comment: `Skip pattern R${r}: ${target} is skipped when ${gate} = 0`,
      'x-provenance': { default: `row ${r}` },
      if: { required: [gate], properties: { [gate]: { const: 0 } } },
      then: { properties: { [target]: { const: -666 } } },
    });
  }
  documents.push({
    uri: 'table/table.schema.json',
    schema: {
      $id: `${root}table/table.schema.json`,
      type: 'array',
      items: {
        type: 'object',
        allOf: [...Array.from({ length: categories }, (_, c) => ({ $ref: `categories/c${c}.json` })), ...rules],
        unevaluatedProperties: false,
      },
    },
  });
  const record = (i: number): JsonObject => {
    const out: JsonObject = {};
    kinds.forEach((kind, index) => {
      const name = `v${index}`;
      if (kind === 'code') out[name] = 1 + ((i + index) % 2);
      else if (kind === 'measure') out[name] = (i * 7 + index * 13) % 501;
      else if (kind === 'text') out[name] = `${'ABCDEFGH'[(i + index) % 8]!}${100 + ((i + index) % 900)}`;
      else out[name] = ((i + index) % 1000) / 10;
    });
    // Fire a handful of rules in a consistent way.
    for (let r = i % 7; r < ruleCount; r += 11) {
      out[`v${gates[r % gates.length]!}`] = 0;
    }
    for (let r = 0; r < ruleCount; r++) {
      if (out[`v${gates[r % gates.length]!}`] === 0) out[`v${targets[r % targets.length]!}`] = -666;
    }
    return out;
  };
  return { documents, record };
}

describe('performance', () => {
  it('validates wide rule-heavy records quickly', () => {
    const { documents, record } = wideSchema(400, 150);
    const set = new SchemaSet(documents);
    const { located } = set.selectRoot();
    const validators = new Validators(set);
    const validateRecord = validators.compile((located.node as JsonObject).items as SchemaNode, located.base);
    const validateTable = validators.compile(located.node, located.base);
    const records = Array.from({ length: 256 }, (_, i) => record(i));
    expect(records.every((r) => Object.keys(r).length === 400)).toBe(true);
    expect(validateTable(records)).toBe(true);
    // Each kind of violation is caught: a broken rule, a bad code, an undeclared property.
    const brokenRule = { ...records[0]!, v0: 0, v2: 5 };
    expect(validateRecord(brokenRule)).toBe(false);
    expect(validateRecord({ ...records[1]!, v1: 7 })).toBe(false);
    expect(validateRecord({ ...records[2]!, extra: 1 })).toBe(false);
    expect(validators.explain((located.node as JsonObject).items as SchemaNode, located.base, brokenRule)[0]).toMatchObject({
      instancePath: '/v2',
      keyword: 'const',
    });

    for (let i = 0; i < 3000; i++) validateRecord(records[i & 255]!); // warm-up
    const rounds = 20_000;
    const start = performance.now();
    let valid = 0;
    for (let i = 0; i < rounds; i++) if (validateRecord(records[i & 255]!)) valid++;
    const seconds = (performance.now() - start) / 1000;
    const rate = rounds / seconds;
    process.stdout.write(`validator throughput: ${Math.round(rate).toLocaleString('en-US')} records/s (400 properties, 150 if/then rules)\n`);
    expect(valid).toBe(rounds);
    expect(rate).toBeGreaterThan(5000);
  });
});
