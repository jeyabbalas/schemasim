/**
 * The table as a whole: what an index schema requires of the array of records beyond each
 * record (`contains`, `prefixItems`, `anyOf`, `not`…) is checked once the table is complete,
 * however it is made (in one go, in batches, into a file, in parallel parts), and a table that
 * fails is never handed out. Tables that are handed out are judged by Ajv.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SchemaSimError, Simulator, check, simulate, type JsonObject, type SchemaDocument, type SimulationSpec } from '../../src/index.js';
import { simulateToFile, simulateToParts } from '../../src/node.js';
import { ajvValidator, juniperSchemas, temporaryDirectory, thrownBy } from './helpers.js';

const ID = 'https://example.org/study/study.schema.json';
const RECORD: JsonObject = {
  type: 'object',
  properties: {
    status: { enum: ['case', 'control'] },
    age: { type: 'integer', minimum: 18, maximum: 90 },
  },
  required: ['status', 'age'],
  additionalProperties: false,
};
const CASE: JsonObject = { properties: { status: { const: 'case' } }, required: ['status'] };

/** A study table with these conditions on the table as a whole. */
function study(conditions: JsonObject): SchemaDocument[] {
  return [{ uri: 'study.schema.json', schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: ID, type: 'array', items: RECORD, ...conditions } }];
}

const RARE: SimulationSpec = { variables: { status: { probabilities: { case: 0.0001, control: 0.9999 } } } };
const EVEN: SimulationSpec = { variables: { status: { probabilities: { case: 0.5, control: 0.5 } } } };
const SEED = 11;

function ajv(schemas: SchemaDocument[]): (table: unknown) => { valid: boolean; errors: string } {
  return ajvValidator(schemas.map((document) => document.schema), ID);
}

function generationError(run: () => unknown): SchemaSimError {
  const error = thrownBy(run);
  expect(error).toBeInstanceOf(SchemaSimError);
  expect((error as SchemaSimError).code).toBe('generation');
  return error as SchemaSimError;
}

function rejects(promise: Promise<unknown>): Promise<SchemaSimError> {
  return promise.then(
    () => expect.fail('expected the table to be rejected'),
    (error: unknown) => {
      expect(error).toBeInstanceOf(SchemaSimError);
      expect((error as SchemaSimError).code).toBe('generation');
      return error as SchemaSimError;
    },
  );
}

const dir = temporaryDirectory();

describe('what the schema requires of the table as a whole', () => {
  it('needs no check for a typical index schema', () => {
    expect(new Simulator({ schemas: juniperSchemas() }).model.tableCheck).toBeUndefined();
    expect(new Simulator({ schemas: study({ minItems: 1, uniqueItems: true }) }).model.tableCheck).toBeUndefined();
  });

  it('is announced as a warning before anything is simulated', () => {
    const simulator = new Simulator({ schemas: study({ contains: CASE }), spec: RARE });
    expect(simulator.model.warnings).toContainEqual(expect.stringMatching(/conditions on the table as a whole \(contains\)\. Records are not made to meet them/));
  });

  it('rejects a table that misses "contains", saying why, where Ajv rejects it too', () => {
    const schemas = study({ contains: CASE });
    const error = generationError(() => simulate({ schemas, spec: RARE, seed: SEED, records: 20 }));
    expect(error.message).toMatch(/^The simulated table of 20 records is not valid against the table schema/);
    expect(error.message).toMatch(/\(table\): must contain at least 1 record matching the "contains" schema \(found 0 of 20\)/);
    expect((error.details as { issues: unknown[] }).issues).toEqual([expect.objectContaining({ instancePath: '', keyword: 'contains' })]);

    // The same records without the proof: Ajv finds the same fault.
    const unproven = simulate({ schemas, spec: RARE, seed: SEED, records: 20, validate: false });
    expect(ajv(schemas)(unproven)).toMatchObject({ valid: false });
    expect(ajv(schemas)(unproven).errors).toMatch(/contains/);
  });

  it('hands out tables that meet the conditions, and Ajv accepts them', () => {
    const cases: Array<[JsonObject, SimulationSpec, number]> = [
      [{ contains: CASE }, EVEN, 50],
      [{ contains: CASE, minContains: 10, maxContains: 40 }, EVEN, 50],
      [{ anyOf: [{ maxItems: 5 }, { contains: CASE }] }, RARE, 5],
      [{ not: { contains: CASE } }, RARE, 30],
      [{ if: { minItems: 10 }, then: { contains: CASE } }, RARE, 9],
    ];
    for (const [conditions, spec, records] of cases) {
      const schemas = study(conditions);
      const rows = simulate({ schemas, spec, seed: SEED, records });
      expect(rows).toHaveLength(records);
      expect(ajv(schemas)(rows), JSON.stringify(conditions)).toEqual({ valid: true, errors: '' });
    }
  });

  it('rejects tables that fail other conditions on the whole array', () => {
    const notCases = generationError(() => simulate({ schemas: study({ not: { contains: CASE } }), spec: EVEN, seed: SEED, records: 30 }));
    expect(notCases.message).toMatch(/\(table\): must not match the schema under "not"/);
    const either = generationError(() => simulate({ schemas: study({ anyOf: [{ maxItems: 5 }, { contains: CASE }] }), spec: RARE, seed: SEED, records: 20 }));
    expect(either.message).toMatch(/must match at least one alternative of "anyOf" \(matches none\)/);
    expect(either.message).toMatch(/must have at most 5 records \(has 20\)/);
    const tooMany = generationError(() => simulate({ schemas: study({ contains: CASE, maxContains: 3 }), spec: EVEN, seed: SEED, records: 30 }));
    expect(tooMany.message).toMatch(/must contain at most 3 records matching the "contains" schema/);
    // The first record is held to prefixItems/0, and the message says which of its values is wrong.
    const first = generationError(() => simulate({ schemas: study({ prefixItems: [{ properties: { age: { const: 18 } } }] }), seed: SEED, records: 10 }));
    expect(first.message).toMatch(/\/0: record 0 does not match the schema at .*#\/prefixItems\/0/);
    expect(first.message).toMatch(/\/0\/age: must be equal to 18/);
  });

  it('is switched off with the proof of each record', () => {
    expect(simulate({ schemas: study({ contains: CASE }), spec: RARE, seed: SEED, records: 20, validate: false })).toHaveLength(20);
  });

  it('judges batches once the last is taken, and a stretch of records not on its own', () => {
    const simulator = new Simulator({ schemas: study({ contains: CASE }), spec: RARE, seed: SEED });
    let taken = 0;
    const error = generationError(() => {
      for (const batch of simulator.batches(20, { batchSize: 7 })) taken += batch.length;
    });
    expect(taken).toBe(20);
    expect(error.message).toMatch(/found 0 of 20/);
    // Records from a later start, or a part of a larger table, are not a table.
    expect(simulator.records(20, 5)).toHaveLength(20);
    expect([...simulator.batches(10, { total: 20 })].flat()).toHaveLength(10);
    // Record by record, nothing is wrong.
    expect(simulator.record(3)).toMatchObject({ status: 'control' });
  });

  it('leaves no file behind for a table that fails', async () => {
    const simulator = new Simulator({ schemas: study({ contains: CASE }), spec: RARE, seed: SEED });
    await rejects(simulator.encode('csv', { records: 20 }));
    const output = join(dir, 'rare.csv');
    const error = await rejects(simulateToFile({ schemas: study({ contains: CASE }), spec: RARE, seed: SEED, records: 20, output }));
    expect(error.message).toMatch(/found 0 of 20/);
    expect(existsSync(output)).toBe(false);
  });

  it('adds up the parts of a table written in parallel', async () => {
    const schemas = study({ contains: CASE });
    const cases = simulate({ schemas, spec: EVEN, seed: SEED, records: 40, validate: false }).filter((row) => row.status === 'case').length;
    const read = (path: string): JsonObject[] =>
      readFileSync(path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as JsonObject);

    // Enough cases in the table as a whole, though in none of its parts alone.
    const enough = study({ contains: CASE, minContains: cases });
    const results = await simulateToParts({ schemas: enough, spec: EVEN, seed: SEED, records: 40, output: join(dir, 'enough.ndjson'), parts: 4 });
    expect(results.every((result) => !('tally' in result))).toBe(true);
    const parts = results.map((result) => read(result.path));
    for (const part of parts) expect(part.filter((row) => row.status === 'case').length).toBeLessThan(cases);
    expect(ajv(enough)(parts.flat())).toEqual({ valid: true, errors: '' });

    // One case short: rejected, and none of the parts is left behind.
    const output = join(dir, 'short.ndjson');
    const error = await rejects(simulateToParts({ schemas: study({ contains: CASE, minContains: cases + 1 }), spec: EVEN, seed: SEED, records: 40, output, parts: 4 }));
    expect(error.message).toContain(`found ${cases} of 40`);
    expect(results.map((result) => existsSync(result.path.replace('enough', 'short')))).toEqual([false, false, false, false]);
  });

  it('is foreseen by the check of a specification', () => {
    const schemas = study({ contains: CASE });
    // The pilot makes the run's records: the table of the run fails, and the run would stop.
    const run = check({ schemas, spec: { ...RARE, records: 20 }, seed: SEED, records: 200 });
    expect(run.ok).toBe(false);
    expect(run.issues).toContainEqual(expect.objectContaining({ severity: 'error', code: 'table', message: expect.stringMatching(/found 0 of 20/) }));
    // A pilot shorter than the run can only hint at it.
    const hint = check({ schemas, spec: RARE, seed: SEED, records: 50, planned: 100_000 });
    expect(hint.ok).toBe(true);
    expect(hint.issues).toContainEqual(expect.objectContaining({ severity: 'warning', code: 'table', message: expect.stringMatching(/the 50 records of the pilot fail .*The table of 100000 records is checked once it is complete/) }));
    expect(check({ schemas, spec: { ...EVEN, records: 50 }, seed: SEED, records: 200 }).issues.filter((issue) => issue.code === 'table')).toEqual([]);
  });

  it('refuses a condition it cannot check', () => {
    const error = thrownBy(() => new Simulator({ schemas: study({ anyOf: [{ uniqueItems: true }, { maxItems: 3 }] }) }));
    expect(error).toBeInstanceOf(SchemaSimError);
    expect((error as SchemaSimError).code).toBe('schema');
    expect((error as Error).message).toMatch(/"uniqueItems" applies to the table only under a condition/);
  });
});
