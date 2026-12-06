import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import type { Json, JsonObject } from '../../src/json.js';
import { createRng, type Rng } from '../../src/rng.js';
import {
  DOMAIN_ALL,
  Domains,
  StrSet,
  TRI_ALL,
  TRI_NONE,
  TRI_SOME,
  codePoints,
  complementDomain,
  domainHas,
  domainIsEmpty,
  domainTypes,
  intersectDomains,
  uniteDomains,
} from '../../src/schema/domain.js';
import { SchemaSet } from '../../src/schema/resolve.js';

function domainOf(schema: JsonObject | boolean, extra: Array<{ uri: string; schema: JsonObject }> = []) {
  const set = new SchemaSet([{ uri: 'https://example.org/t/root.json', schema }, ...extra]);
  const root = set.document('https://example.org/t/root.json')!;
  return new Domains(set).of(root.node, root.base);
}

const PROBES: Json[] = [
  null, true, false,
  -666, -1, -0.5, 0, 0.5, 1, 1.5, 2, 3, 4, 5, 7, 10, 10.5, 11, 50, 99, 100, 777, 888, 999, 1000,
  '', '0', '1', '7', '07', '007', '12', '30', '31', '.', '.m', 'a', 'A', 'ab', 'abc', 'abcd', 'MISSING', 'P0001', 'P12', 'yes', 'no', 'é', '😀',
];

describe('StrSet', () => {
  it('combines literals and pattern languages', () => {
    const codes = StrSet.of('.', '.m', 'MISSING');
    const digits = StrSet.lang({ patterns: ['^[0-9]+$'] });
    const both = codes.union(digits);
    expect(both.has('.m')).toBe(true);
    expect(both.has('42')).toBe(true);
    expect(both.has('x')).toBe(false);
    expect(both.intersect(StrSet.of('42', '.', 'zz')).has('zz')).toBe(false);
    expect([...both.intersect(StrSet.of('42', '.', 'zz')).finite].sort()).toEqual(['.', '42']);
    const notCodes = codes.complement();
    expect(notCodes.has('.')).toBe(false);
    expect(notCodes.has('anything')).toBe(true);
    expect(digits.complement().has('12')).toBe(false);
    expect(digits.complement().has('1a')).toBe(true);
    expect(both.complement().has('.m')).toBe(false);
    expect(both.complement().has('7')).toBe(false);
    expect(both.complement().has('x')).toBe(true);
    expect(StrSet.all().complement().isEmpty).toBe(true);
    expect(StrSet.none().complement().isAll).toBe(true);
    expect(StrSet.lang({ minLength: 3, maxLength: 2 }).isEmpty).toBe(true);
    expect(StrSet.lang({ patterns: ['^a'] }).intersect(StrSet.lang({ notPatterns: ['^a'] })).isEmpty).toBe(true);
  });

  it('counts length in code points', () => {
    expect(codePoints('😀')).toBe(1);
    expect(codePoints('a😀b')).toBe(3);
    const two = StrSet.lang({ minLength: 2, maxLength: 2 });
    expect(two.has('😀😀')).toBe(true);
    expect(two.has('😀')).toBe(false);
    const notTwo = two.complement();
    expect(notTwo.has('a')).toBe(true);
    expect(notTwo.has('abc')).toBe(true);
    expect(notTwo.has('ab')).toBe(false);
  });
});

describe('Domains', () => {
  it('reads a measure with sentinel codes (anyOf)', () => {
    const d = domainOf({
      title: 'Total sleep last night (minutes)',
      anyOf: [
        { type: 'integer', minimum: 0, maximum: 960 },
        { $ref: '../common/defs.json#/$defs/not_applicable' },
        { $ref: '../common/defs.json#/$defs/dont_know', title: 'DK' },
      ],
    }, [{ uri: 'x', schema: { $id: 'https://example.org/common/defs.json', $defs: { not_applicable: { const: -666 }, dont_know: { const: -888 } } } }]);
    expect(d.num.toString()).toBe('{-888} ∪ {-666} ∪ [0, 960] integers');
    expect(domainTypes(d)).toEqual(['number']);
    expect(d.approx).toBe(false);
  });

  it('keeps numeric keywords from constraining other types', () => {
    const d = domainOf({ exclusiveMinimum: 0, maximum: 325 });
    expect(domainHas(d, '.')).toBe(true);
    expect(domainHas(d, null)).toBe(true);
    expect(domainHas(d, 0)).toBe(false);
    expect(domainHas(d, 325)).toBe(true);
    expect(d.arr).toBe(TRI_ALL);
  });

  it('excludes values matched by two oneOf branches', () => {
    const d = domainOf({ oneOf: [{ type: 'integer', minimum: 0, maximum: 999 }, { const: 888 }, { const: -1 }] });
    expect(domainHas(d, 888)).toBe(false);
    expect(domainHas(d, 887)).toBe(true);
    expect(domainHas(d, -1)).toBe(true);
    const guarded = domainOf({ oneOf: [{ type: 'integer', minimum: 0, not: { const: 888 } }, { const: 888 }] });
    expect(domainHas(guarded, 888)).toBe(true);
  });

  it('tracks arrays and objects coarsely', () => {
    expect(domainOf({ type: 'array', maxItems: 0 }).arr).toBe(TRI_SOME);
    expect(domainOf({ type: 'array' }).arr).toBe(TRI_ALL);
    expect(domainOf({ type: 'string' }).arr).toBe(TRI_NONE);
    expect(domainOf({ not: { type: 'array' } }).arr).toBe(TRI_NONE);
    expect(domainOf({ not: { type: 'array', maxItems: 0 } }).arr).toBe(TRI_SOME);
    expect(domainOf({ const: [] }).arr).toBe(TRI_SOME);
    expect(domainTypes(domainOf({ properties: { a: {} } }))).toEqual(['null', 'boolean', 'number', 'string', 'array', 'object']);
    expect(domainIsEmpty(domainOf(false))).toBe(true);
    expect(domainOf(true)).toBe(DOMAIN_ALL);
    expect(domainIsEmpty(domainOf({ allOf: [{ type: 'string' }, { type: 'number' }] }))).toBe(true);
  });

  it('flags what it cannot model', () => {
    const d = domainOf({ type: 'number', multipleOf: 0.5, minimum: 0, maximum: 10 });
    expect(d.approx).toBe(true);
    expect(d.multipleOf).toEqual([0.5]);
    expect(domainOf({ type: 'integer', multipleOf: 1 }).approx).toBe(false);
    const five = domainOf({ multipleOf: 5 });
    expect(five.approx).toBe(true);
    expect(domainHas(five, 2.5)).toBe(false);
    const negated = complementDomain(d);
    expect(negated.approx).toBe(true);
    expect(domainHas(negated, 3)).toBe(true);
  });

  it('survives recursive references', () => {
    const d = domainOf({ $defs: { node: { anyOf: [{ type: 'integer' }, { $ref: '#/$defs/node' }] } }, $ref: '#/$defs/node' });
    expect(domainHas(d, 3)).toBe(true);
    expect(d.approx).toBe(true);
  });

  it('agrees with Ajv on scalar membership for random schemas', () => {
    const ajv = new Ajv2020({ strict: false, allErrors: false, validateFormats: false });
    const rng = createRng('domains');
    const pick = <T,>(items: readonly T[]): T => items[rng.int(items.length)]!;
    const num = (): number => pick([-1, 0, 0.5, 1, 2, 3, 5, 10, 100, 888]);
    const leaf = (r: Rng): JsonObject => {
      switch (r.int(14)) {
        case 0: return { type: pick(['integer', 'number', 'string', 'null', 'boolean']) };
        case 1: return { type: [pick(['integer', 'number']), pick(['null', 'boolean', 'string'])] };
        case 2: return { const: pick(PROBES) };
        case 3: return { enum: [pick(PROBES), pick(PROBES), pick(PROBES)] };
        case 4: return { minimum: num() };
        case 5: return { maximum: num() };
        case 6: return { exclusiveMinimum: num(), exclusiveMaximum: num() };
        case 7: return { type: 'integer', minimum: num(), maximum: num() };
        case 8: return { type: 'string', pattern: pick(['^[0-9]+$', '^0*[1-9][0-9]?$', '^\\.', '^P[0-9]{4}$', 'a', '^.{2,3}$']) };
        case 9: return { minLength: r.int(4) };
        case 10: return { maxLength: r.int(4) };
        case 11: return { type: 'number', multipleOf: pick([1, 0.5, 5]) };
        case 12: return { type: 'string', minLength: r.int(3), maxLength: 1 + r.int(4) };
        default: return {};
      }
    };
    const gen = (depth: number): JsonObject => {
      if (depth >= 3 || rng.int(3) === 0) return leaf(rng);
      switch (rng.int(7)) {
        case 0: return { anyOf: [gen(depth + 1), gen(depth + 1), gen(depth + 1)] };
        case 1: return { oneOf: [gen(depth + 1), gen(depth + 1)] };
        case 2: return { allOf: [gen(depth + 1), gen(depth + 1)] };
        case 3: return { not: gen(depth + 1) };
        case 4: return { if: gen(depth + 1), then: gen(depth + 1), else: gen(depth + 1) };
        case 5: return { ...leaf(rng), anyOf: [gen(depth + 1), gen(depth + 1)] };
        default: return { if: gen(depth + 1), then: gen(depth + 1) };
      }
    };
    let exactCount = 0;
    for (let trial = 0; trial < 2500; trial++) {
      const schema = gen(0);
      const validate = ajv.compile(schema);
      const d = domainOf(schema);
      if (!d.approx) exactCount++;
      for (const value of PROBES) {
        const truth = validate(value) as boolean;
        const claimed = domainHas(d, value);
        if (d.approx) {
          if (truth && !claimed) throw new Error(`approximate domain misses ${JSON.stringify(value)} for ${JSON.stringify(schema)}`);
        } else if (truth !== claimed) {
          throw new Error(`domain says ${claimed}, Ajv says ${truth} for ${JSON.stringify(value)} in ${JSON.stringify(schema)}`);
        }
      }
    }
    expect(exactCount).toBeGreaterThan(1500);
  });

  it('obeys set identities', () => {
    const a = domainOf({ anyOf: [{ type: 'integer', minimum: 0, maximum: 10 }, { const: 'x' }, { type: 'null' }] });
    const b = domainOf({ anyOf: [{ type: 'number', minimum: 5 }, { type: 'string', pattern: '^x' }] });
    for (const v of PROBES) {
      expect(domainHas(intersectDomains(a, b), v)).toBe(domainHas(a, v) && domainHas(b, v));
      expect(domainHas(uniteDomains(a, b), v)).toBe(domainHas(a, v) || domainHas(b, v));
      expect(domainHas(complementDomain(a), v)).toBe(!domainHas(a, v));
    }
    expect(domainIsEmpty(intersectDomains(a, complementDomain(a)))).toBe(true);
  });
});
