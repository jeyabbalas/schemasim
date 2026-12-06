/**
 * Tests for the check of a table as a whole (src/schema/table.ts). Random table schemas and
 * random tables are judged three ways: by the check, with the table counted in one stretch and
 * in parts that are added up in any order; by schemasim's validator applied to the whole array
 * (itself held to Ajv and the official test suite); and by Ajv where it can judge.
 */
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { SchemaSimError } from '../../src/errors.js';
import type { Json, JsonObject, SchemaNode } from '../../src/json.js';
import { createRng, type Rng } from '../../src/rng.js';
import { SchemaSet } from '../../src/schema/resolve.js';
import { compileTableCheck, type TableCheck, type TableTally } from '../../src/schema/table.js';
import { Validators, type ValidationIssue } from '../../src/schema/validate.js';

interface Prepared {
  check: TableCheck | undefined;
  /** schemasim's validator, applied to the whole array. */
  whole: (table: Json) => boolean;
}

function prepare(schema: JsonObject, proven: (root: JsonObject) => SchemaNode[] = () => []): Prepared {
  const set = new SchemaSet([{ uri: 'table.json', schema }]);
  const root = set.document('table.json')!;
  const validators = new Validators(set);
  return { check: compileTableCheck(set, validators, root, new Set(proven(root.node as JsonObject))), whole: validators.compile(root.node, root.base) };
}

/** Count `table` against the check in the stretches between `cuts`, add the tallies up in a scrambled order and settle them. */
function settle(check: TableCheck | undefined, table: readonly Json[], cuts: readonly number[] = [], scramble = 0): ValidationIssue[] {
  if (check === undefined) return [];
  const bounds = [0, ...cuts, table.length];
  const tallies: TableTally[] = [];
  for (let p = 0; p + 1 < bounds.length; p++) {
    const run = check.start(bounds[p]);
    for (let i = bounds[p]!; i < bounds[p + 1]!; i++) run.add(table[i]!);
    tallies.push(run.tally());
  }
  for (let i = 0; i < scramble % tallies.length; i++) tallies.push(tallies.shift()!);
  return check.settle(check.merge(tallies.reverse()));
}

// ---------------------------------------------------------------------------------------------
// Random schemas and tables. Records are small integers; the conditions on the table are built
// from every keyword that applies to an array.
// ---------------------------------------------------------------------------------------------

function recordSchema(rng: Rng): SchemaNode {
  switch (rng.int(9)) {
    case 0:
      return true;
    case 1:
      return rng.int(3) === 0 ? false : { const: rng.int(6) };
    case 2:
      return { const: rng.int(6) };
    case 3:
      return { enum: [rng.int(6), rng.int(6)] };
    case 4:
      return { minimum: rng.int(6) };
    case 5:
      return { maximum: rng.int(6) };
    case 6:
      return { multipleOf: 2 };
    case 7:
      return { not: { const: rng.int(6) } };
    default:
      return { type: 'integer', exclusiveMaximum: 1 + rng.int(6) };
  }
}

function randomTable(rng: Rng, longest = 8): number[] {
  return Array.from({ length: rng.int(longest + 1) }, () => rng.int(6));
}

interface Shape {
  /** Uses spellings or keywords that Ajv cannot judge here (legacy tuples, unevaluatedItems). */
  ajvCannotJudge: boolean;
}

/**
 * A random schema applied to the table. Where it always applies (`always`), it leaves out
 * `minItems`/`maxItems`, which the simulator enforces before anything is made; `uniqueItems`
 * is left out everywhere (tested on its own).
 */
function tableSchema(rng: Rng, depth: number, always: boolean, defs: readonly string[], shape: Shape): JsonObject {
  const schema: JsonObject = {};
  const sub = (conditional: boolean): JsonObject => tableSchema(rng, depth + 1, always && !conditional, defs, shape);
  const keywords = 1 + rng.int(3);
  for (let k = 0; k < keywords; k++) {
    switch (rng.int(depth >= 2 ? 10 : 16)) {
      case 0:
        schema.prefixItems = Array.from({ length: 1 + rng.int(3) }, () => recordSchema(rng));
        break;
      case 1:
        schema.items = recordSchema(rng);
        break;
      case 2:
        schema.contains = recordSchema(rng);
        if (rng.int(2) === 0) schema.minContains = rng.int(4);
        if (rng.int(2) === 0) schema.maxContains = rng.int(5);
        break;
      case 3:
        schema.unevaluatedItems = recordSchema(rng);
        shape.ajvCannotJudge = true;
        break;
      case 4:
        if (always) schema.type = rng.int(5) === 0 ? 'object' : ['array', 'null'];
        else schema.minItems = rng.int(6);
        break;
      case 5:
        if (always) schema.type = 'array';
        else schema.maxItems = rng.int(8);
        break;
      case 6:
        schema.const = randomTable(rng, 2);
        break;
      case 7:
        schema.enum = [randomTable(rng, 2), randomTable(rng, 3), 3];
        break;
      case 8:
        if (defs.length > 0) schema.$ref = `#/$defs/${defs[rng.int(defs.length)]!}`;
        else schema.contains = recordSchema(rng);
        break;
      case 9:
        schema.items = [recordSchema(rng), recordSchema(rng)];
        if (rng.int(2) === 0) schema.additionalItems = recordSchema(rng);
        shape.ajvCannotJudge = true;
        break;
      case 10:
      case 11:
        schema.allOf = [sub(false), sub(false)];
        break;
      case 12:
        schema.anyOf = [sub(true), sub(true)];
        break;
      case 13:
        schema.oneOf = [sub(true), sub(true)];
        break;
      case 14:
        schema.not = sub(true);
        break;
      default:
        schema.if = sub(true);
        if (rng.int(3) !== 0) schema.then = sub(true);
        if (rng.int(3) !== 0) schema.else = sub(true);
        break;
    }
  }
  return schema;
}

/**
 * The schema as Ajv is given it. Ajv skips `contains` when an array is shorter than the first
 * non-trivial `prefixItems` entry beside it (`[]` passes `{ prefixItems: [{ type: 'string' }],
 * contains: true }`; see `forAjv` in validate.test.ts), so `contains` moves into an `allOf`
 * branch, which means the same.
 */
function forAjv(schema: Json): Json {
  if (Array.isArray(schema)) return schema.map(forAjv);
  if (schema === null || typeof schema !== 'object') return schema;
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(schema)) out[key] = key === 'const' || key === 'enum' ? value : forAjv(value);
  if (out.prefixItems !== undefined && out.contains !== undefined) {
    const { contains, minContains, maxContains, allOf, ...rest } = out;
    const moved: JsonObject = { contains };
    if (minContains !== undefined) moved.minContains = minContains;
    if (maxContains !== undefined) moved.maxContains = maxContains;
    return { ...rest, allOf: [...(Array.isArray(allOf) ? allOf : []), moved] };
  }
  return out;
}

function randomRoot(rng: Rng, shape: Shape): JsonObject {
  // Definitions refer to nothing, so that no schema refers back to itself.
  const defs: Record<string, Json> = {};
  const names = Array.from({ length: rng.int(3) }, (_, i) => `d${i}`);
  for (const name of names) defs[name] = tableSchema(rng, 1, true, [], shape);
  const schema = tableSchema(rng, 0, true, names, shape);
  return names.length > 0 ? { $defs: defs, ...schema } : schema;
}

describe('differential fuzzing against the whole-array validator and Ajv', () => {
  it('agrees on random table schemas, counted whole and in parts', () => {
    const rng = createRng('table-check');
    let decided = 0;
    let invalid = 0;
    const seen = new Map<string, number>();
    for (let s = 0; s < 1500; s++) {
      const shape: Shape = { ajvCannotJudge: false };
      const schema = randomRoot(rng, shape);
      const { check, whole } = prepare(schema);
      for (const keyword of check?.keywords ?? []) seen.set(keyword, (seen.get(keyword) ?? 0) + 1);
      const ajv = shape.ajvCannotJudge ? undefined : new Ajv2020({ strict: false }).compile(forAjv(schema) as JsonObject);
      for (let t = 0; t < 24; t++) {
        const table = randomTable(rng);
        const expected = whole(table);
        if (ajv !== undefined) expect(ajv(table), `Ajv and schemasim's validator disagree on ${JSON.stringify(table)} for ${JSON.stringify(schema)}`).toBe(expected);
        const cuts = [...new Set(Array.from({ length: rng.int(4) }, () => rng.int(table.length + 1)))].sort((a, b) => a - b);
        for (const issues of [settle(check, table), settle(check, table, cuts, rng.int(5))]) {
          if ((issues.length === 0) !== expected) {
            throw new Error(`The table check says ${issues.length === 0 ? 'valid' : `invalid (${JSON.stringify(issues)})`}, the validator ${expected ? 'valid' : 'invalid'}, for ${JSON.stringify(table)} cut at ${JSON.stringify(cuts)} in ${JSON.stringify(schema)}`);
          }
        }
        decided++;
        if (!expected) invalid++;
      }
    }
    // Both outcomes are common enough for the comparison to mean something.
    expect(invalid / decided).toBeGreaterThan(0.2);
    expect(invalid / decided).toBeLessThan(0.8);
    // Every kind of condition on the table came up often.
    for (const keyword of ['type', 'const', 'enum', 'minItems', 'maxItems', 'prefixItems', 'items', 'additionalItems', 'contains', 'anyOf', 'oneOf', 'not', 'if', 'unevaluatedItems']) {
      expect(seen.get(keyword) ?? 0, keyword).toBeGreaterThan(40);
    }
  });
});

describe('the table check', () => {
  it('has nothing to check for a typical index schema', () => {
    const items = { type: 'object', properties: { id: { type: 'integer' } } };
    const proven = (root: JsonObject): SchemaNode[] => [root.items as SchemaNode];
    expect(prepare({ type: 'array', minItems: 1, uniqueItems: true, items }, proven).check).toBeUndefined();
    expect(prepare({ allOf: [{ type: 'array', maxItems: 9 }], items, unevaluatedItems: false }, proven).check).toBeUndefined();
    // The rows are not proven against these items: they are checked here.
    expect(prepare({ type: 'array', items }).check).toBeDefined();
  });

  it('leaves the rows to the record schema they are proven against', () => {
    const schema: JsonObject = { items: { const: 1 }, contains: { const: 2 } };
    const { check, whole } = prepare(schema, (root) => [root.items as SchemaNode]);
    expect(check!.keywords).toEqual(['contains']);
    expect(settle(check, [2, 3])).toEqual([]);
    expect(whole([2, 3])).toBe(false);
  });

  it('says why a table fails, record by record where it can', () => {
    const { check } = prepare({ prefixItems: [{ const: 1 }], contains: { const: 5 }, maxContains: 1, anyOf: [{ maxItems: 2 }, { minItems: 9 }] });
    const issues = settle(check, [1, 5, 5, 0], [2]);
    expect(issues.map((issue) => [issue.instancePath, issue.keyword])).toEqual([
      ['', 'contains'],
      ['', 'anyOf'],
      ['', 'maxItems'],
      ['', 'minItems'],
    ]);
    expect(issues[0]!.message).toBe('must contain at most 1 record matching the "contains" schema (found 2 of 4)');
    expect(issues[0]!.schemaPath).toMatch(/table\.json#\/contains$/);

    const first = settle(check, [3, 5]);
    expect(first[0]).toMatchObject({ instancePath: '/0', keyword: 'prefixItems' });
    expect(first[1]).toMatchObject({ instancePath: '/0', keyword: 'const' });

    const { check: unevaluated } = prepare({ prefixItems: [true], anyOf: [{ contains: { const: 4 } }, true], unevaluatedItems: false });
    expect(settle(unevaluated, [0, 4, 4])).toEqual([]);
    expect(settle(unevaluated, [0, 4, 2])).toEqual([expect.objectContaining({ instancePath: '/2', keyword: 'unevaluatedItems' })]);
  });

  it('adds up tallies of adjacent stretches only, and settles only a whole table', () => {
    const { check } = prepare({ contains: { const: 1 }, minContains: 2 });
    const a = check!.start(0);
    a.add(1);
    const b = check!.start(2);
    b.add(1);
    expect(() => check!.merge([a.tally(), b.tally()])).toThrow(/not adjacent/);
    expect(() => check!.settle(b.tally())).toThrow(/whole table/);
    const c = check!.start(1);
    c.add(0);
    expect(check!.settle(check!.merge([b.tally(), c.tally(), a.tally()]))).toEqual([]);
    // Tallies are plain data: they survive being sent to another thread.
    expect(check!.settle(structuredClone(check!.merge([a.tally(), c.tally()])))).toHaveLength(1);
  });

  it('refuses what it cannot check, before anything is simulated', () => {
    const refused = (schema: JsonObject): unknown => {
      try {
        prepare(schema);
      } catch (error) {
        return error;
      }
      return undefined;
    };
    const conditional = refused({ type: 'array', items: true, anyOf: [{ uniqueItems: true }, { maxItems: 3 }] });
    expect(conditional).toBeInstanceOf(SchemaSimError);
    expect((conditional as SchemaSimError).code).toBe('schema');
    expect((conditional as Error).message).toMatch(/"uniqueItems" applies to the table only under a condition/);
    expect((refused({ anyOf: [{ $ref: '#' }, { maxItems: 1 }] }) as Error).message).toMatch(/refers back to itself/);
    expect((refused({ contains: true, minContains: -1 }) as Error).message).toMatch(/"minContains" must be a non-negative integer/);
    expect((refused({ type: 'list' }) as Error).message).toMatch(/not a JSON Schema type/);
  });
});
