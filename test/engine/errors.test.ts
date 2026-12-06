/**
 * What happens when records cannot be produced. Every failure is a SchemaSimError whose code
 * says whose problem it is:
 *
 * - "schema": the schema cannot be used at all;
 * - "generation": the schema is usable but no valid record exists;
 * - "usage": the request itself is impossible (a number of records the table cannot have).
 *
 * The library never answers an impossible request with invalid records.
 */

import { describe, expect, it } from 'vitest';
import { SchemaSimError, createSimulator } from '../../src/index.js';
import type { JsonObject, SchemaDocument } from '../../src/index.js';
import { NOT_APPLICABLE, integer, rule, simulator, survey, table, thrownBy, yesNo } from './helpers.js';

/** The error of creating a simulator for the documents and asking it for five records. */
function failure(schemas: SchemaDocument[], count = 5): SchemaSimError {
  const error = thrownBy(() => createSimulator({ schemas, seed: 3 }).records(count));
  expect(error, 'the call returned records instead of failing').toBeInstanceOf(SchemaSimError);
  expect(error).toBeInstanceOf(Error);
  expect((error as SchemaSimError).message.length).toBeGreaterThan(10);
  return error as SchemaSimError;
}

const one = (schema: unknown): SchemaDocument[] => [{ uri: 'test.schema.json', schema }];
const people: JsonObject = { type: 'array', items: { type: 'object', properties: { age: integer(18, 89) }, required: ['age'] } };

describe('a schema that cannot be used (code "schema")', () => {
  it.each<[string, SchemaDocument[]]>([
    ['no schema at all', []],
    ['a schema that is not an object', one('age: integer')],
    ['a schema that describes a single value, not records', one({ type: 'string' })],
    ['a table that does not say what its records are', one({ type: 'array' })],
    ['a $ref to a definition that does not exist', one(table({ properties: { age: { $ref: '#/$defs/age' } }, required: ['age'] }))],
    ['a $ref to a file that was not given', one(table({ properties: { age: { $ref: 'common/defs.json#/$defs/age' } }, required: ['age'] }))],
    ['two tables and no word on which is meant', [{ uri: 'people.schema.json', schema: { $id: 'https://example.org/t/people.schema.json', ...people } }, { uri: 'visits.schema.json', schema: { $id: 'https://example.org/t/visits.schema.json', ...people } }]],
  ])('%s', (_name, schemas) => {
    expect(failure(schemas).code).toBe('schema');
  });

  it('with two tables, naming the root picks one', () => {
    const schemas = [
      { uri: 'people.schema.json', schema: { $id: 'https://example.org/t/people.schema.json', ...people } },
      { uri: 'visits.schema.json', schema: { $id: 'https://example.org/t/visits.schema.json', ...table({ properties: { visit: integer(1, 9) }, required: ['visit'] }) } },
    ];
    const rows = createSimulator({ schemas, root: 'https://example.org/t/visits.schema.json', seed: 3 }).records(5);
    expect(rows.every((row) => Object.keys(row).join() === 'visit')).toBe(true);
  });
});

describe('a schema that no record can satisfy (code "generation")', () => {
  it.each<[string, JsonObject]>([
    ['a range that is empty', survey({ age: { type: 'integer', minimum: 90, maximum: 18 } })],
    ['two requirements that exclude each other', survey({ sex: { allOf: [{ const: 1 }, { const: 2 }] } })],
    ['a list of codes none of which is in range', survey({ grade: { type: 'integer', enum: [1, 2, 3], minimum: 10 } })],
    ['a required variable that is declared impossible', table({ properties: { age: false }, required: ['age'] })],
    ['a list that must be longer than it may be', survey({ visits: { type: 'array', minItems: 3, maxItems: 2, items: integer(1, 9) } })],
    [
      'two rules that contradict each other for everybody',
      survey({ smoker: { const: 1 }, cigarettes_per_day: integer(1, 60, NOT_APPLICABLE) }, [
        rule({ smoker: { const: 1 } }, { cigarettes_per_day: { const: -666 } }),
        rule({ smoker: { const: 1 } }, { cigarettes_per_day: { not: { const: -666 } } }),
      ]),
    ],
  ])('%s', (_name, schema) => {
    expect(failure(one(schema)).code).toBe('generation');
  });

  it('a rule that is impossible for some people only leaves them out, and the table is still valid', () => {
    // Nothing is allowed for smokers, so every simulated person is a non-smoker.
    const schema = survey({ smoker: yesNo(), cigarettes_per_day: integer(1, 60, NOT_APPLICABLE) }, [
      rule({ smoker: { const: 1 } }, { cigarettes_per_day: false }),
      rule({ smoker: { const: 0 } }, { cigarettes_per_day: { const: -666 } }),
    ]);
    const rows = simulator(schema).records(200);
    expect(rows.every((row) => row.smoker === 0 && row.cigarettes_per_day === -666)).toBe(true);
  });
});

describe('a request the table cannot meet (code "usage")', () => {
  const schema = survey({ age: integer(18, 89) });

  it.each([-1, 2.5, Number.NaN, Number.POSITIVE_INFINITY])('%d records', (count) => {
    expect(failure(one(schema), count).code).toBe('usage');
  });

  it('more records than the table may hold (maxItems)', () => {
    const error = failure(one({ ...schema, maxItems: 3 }), 4);
    expect(error.code).toBe('usage');
    expect(error.message).toMatch(/\b3\b.*\b4\b/s);
  });

  it('fewer records than the table must hold (minItems)', () => {
    const error = failure(one({ ...schema, minItems: 3 }), 2);
    expect(error.code).toBe('usage');
    expect(error.message).toMatch(/\b3\b.*\b2\b/s);
  });

  it('no records is a fair request: an empty table', () => {
    expect(simulator(schema).records(0)).toEqual([]);
  });

  it('with no count given, 100 records are simulated', () => {
    expect(simulator(schema).records()).toHaveLength(100);
  });
});
