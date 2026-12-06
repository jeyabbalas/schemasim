/**
 * Reproducibility, with no specification:
 *
 * - the same schema and seed give the same records, on every run and from every simulator;
 * - a record depends only on the seed and its position: record(k), the k-th of records(n), the
 *   k-th through batches of any size and the k-th of a table made in parts are the same record;
 * - a different seed gives different data, and the default seed is 1;
 * - editing the schema somewhere else does not disturb a variable: adding, removing or moving
 *   an unrelated variable leaves the values of the others as they were.
 */

import { describe, expect, it } from 'vitest';
import { createSimulator } from '../../src/index.js';
import type { JsonObject } from '../../src/index.js';
import { DONT_KNOW, NOT_APPLICABLE, REFUSED, asDocuments, coded, countWhere, draw, expectValid, integer, rule, simulator, survey, yesNo } from './helpers.js';
import type { Row } from './helpers.js';

const visit: JsonObject = {
  type: 'object',
  properties: {
    visit_number: { type: 'integer', minimum: 1, maximum: 4, 'x-role': 'entity key' },
    visit_date: { type: 'string', format: 'date', 'x-role': 'time key' },
    systolic: integer(90, 180),
  },
  required: ['visit_number', 'visit_date', 'systolic'],
  additionalProperties: false,
};

const properties: JsonObject = {
  person_id: { type: 'string', pattern: '^P[0-9]{6}$', 'x-role': 'primary key' },
  age: integer(18, 89),
  sex: coded({ 1: 'Male', 2: 'Female' }),
  ever_smoked: yesNo(REFUSED),
  cigarettes_per_day: integer(1, 80, NOT_APPLICABLE, DONT_KNOW),
  weight_kg: { type: 'number', minimum: 35, maximum: 200 },
  conditions: { type: 'array', uniqueItems: true, items: { enum: ['asthma', 'diabetes', 'hypertension', 'arthritis'] } },
  enrolment_date: { type: 'string', pattern: '^201[0-9]-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' },
  visits: { type: 'array', maxItems: 4, items: visit },
};

const rules = [
  rule({ ever_smoked: { enum: [0, -999] } }, { cigarettes_per_day: { const: -666 } }),
  rule({ ever_smoked: { const: 1 } }, { cigarettes_per_day: { not: { const: -666 } } }),
];

const schema = survey(properties, rules);
const SEED = 4711;
const COUNT = 300;
const reference = draw(schema, COUNT, SEED);

describe('the same schema and seed give the same records', () => {
  it('the reference table is valid', () => {
    expectValid(schema, reference);
  });

  it('a second simulator reproduces the table exactly', () => {
    expect(draw(schema, COUNT, SEED)).toEqual(reference);
  });

  it('asking the same simulator again gives the same table again', () => {
    const sim = simulator(schema, SEED);
    expect(sim.records(COUNT)).toEqual(reference);
    expect(sim.records(COUNT)).toEqual(reference);
  });

  it('record(k) is the k-th record of the table, whatever was asked for before', () => {
    const sim = simulator(schema, SEED);
    expect(sim.record(250)).toEqual(reference[250]);
    expect(sim.record(3)).toEqual(reference[3]);
    for (let k = 0; k < COUNT; k++) expect(sim.record(k), `record ${k}`).toEqual(reference[k]);
  });

  it.each([1, 7, 64, 1000])('batches of %i give the same records in the same order', (batchSize) => {
    const batches = [...simulator(schema, SEED).batches(COUNT, { batchSize })];
    expect(batches.every((batch) => batch.length <= batchSize)).toBe(true);
    expect(batches.flat()).toEqual(reference);
  });

  it('a table made in parts is the same table', () => {
    const sim = simulator(schema, SEED);
    expect([...sim.records(100), ...sim.records(120, 100), ...sim.records(80, 220)]).toEqual(reference);
    expect(simulator(schema, SEED).records(50, 250)).toEqual(reference.slice(250));
    expect([...simulator(schema, SEED).batches(200, { batchSize: 33, start: 100 })].flat()).toEqual(reference.slice(100));
  });
});

describe('seeds', () => {
  it('a different seed gives different data', () => {
    const other = draw(schema, COUNT, SEED + 1);
    expectValid(schema, other);
    expect(countWhere(other, (row) => JSON.stringify(row) === JSON.stringify(reference[other.indexOf(row)]))).toBe(0);
    for (const name of ['age', 'sex', 'weight_kg', 'enrolment_date']) {
      expect(countWhere(other, (row) => row[name] !== reference[other.indexOf(row)]![name]), name).toBeGreaterThan(COUNT / 4);
    }
  });

  it('with no seed given, the seed is 1', () => {
    expect(createSimulator({ schemas: asDocuments(schema) }).records(50)).toEqual(draw(schema, 50, 1));
  });

  it('any number or text can be a seed, and each gives its own valid, reproducible table', () => {
    const seeds = [0, -7, 3.5, 2 ** 40, 'pilot-run', 'pilot-run-2'];
    const tables = seeds.map((seed) => draw(schema, 40, seed));
    seeds.forEach((seed, i) => {
      expectValid(schema, tables[i]!);
      expect(draw(schema, 40, seed), `seed ${JSON.stringify(seed)}`).toEqual(tables[i]);
    });
    expect(new Set(tables.map((rows) => JSON.stringify(rows))).size).toBe(seeds.length);
  });
});

describe('editing the schema elsewhere does not disturb a variable', () => {
  /** How many records differ in any of the named variables. */
  const changed = (rows: readonly Row[], names: string[]): number => countWhere(rows, (row) => names.some((name) => JSON.stringify(row[name]) !== JSON.stringify(reference[rows.indexOf(row)]![name])));
  const names = Object.keys(properties);

  it('adding an unrelated variable leaves the others as they were', () => {
    const entries = Object.entries(properties);
    const wider = Object.fromEntries([...entries.slice(0, 3), ['height_cm', { type: 'number', minimum: 140, maximum: 205 }], ...entries.slice(3), ['region', { enum: ['north', 'south'] }]]);
    const rows = draw(survey(wider, rules), COUNT, SEED);
    expect(rows.every((row) => typeof row.height_cm === 'number')).toBe(true);
    expect(changed(rows, names)).toBe(0);
  });

  it('adding a gated pair of questions and their rule leaves the others as they were', () => {
    const wider = { ...properties, ever_drank: yesNo(), drinks_per_week: integer(1, 60, NOT_APPLICABLE) };
    const rows = draw(survey(wider, [...rules, rule({ ever_drank: { const: 0 } }, { drinks_per_week: { const: -666 } }, { drinks_per_week: { not: { const: -666 } } })]), COUNT, SEED);
    expect(changed(rows, names)).toBe(0);
  });

  it('removing a variable leaves the others as they were', () => {
    const { weight_kg: _weight, conditions: _conditions, ...narrower } = properties;
    const rows = draw(survey(narrower, rules), COUNT, SEED);
    expect(changed(rows, Object.keys(narrower))).toBe(0);
  });

  it('declaring the variables in another order gives every variable the same values', () => {
    const reversed = Object.fromEntries(Object.entries(properties).reverse());
    const rows = draw(survey(reversed, [...rules].reverse()), COUNT, SEED);
    expect(changed(rows, names)).toBe(0);
  });

  it('adding a field to the entries of a list leaves the other fields of the entries as they were', () => {
    const widerVisit = { ...visit, properties: { ...(visit.properties as JsonObject), fasting: yesNo() }, required: ['visit_number', 'visit_date', 'systolic', 'fasting'] };
    const rows = draw(survey({ ...properties, visits: { type: 'array', maxItems: 4, items: widerVisit } }, rules), COUNT, SEED);
    const withoutFasting = rows.map((row) => ({ ...row, visits: (row.visits as Row[]).map(({ fasting: _fasting, ...rest }) => rest) }));
    expect(withoutFasting).toEqual(reference);
  });
});

describe('a table whose records must all be different (uniqueItems), without a key', () => {
  // 10 x 10 x 2 = 200 different records exist; 150 are asked for.
  const small = { ...survey({ ward: integer(1, 10), bed: integer(1, 10), occupied: yesNo() }), uniqueItems: true };
  const whole = draw(small, 150, 5);

  it('the whole table is valid and reproducible', () => {
    expectValid(small, whole);
    expect(draw(small, 150, 5)).toEqual(whole);
    expect([...simulator(small, 5).batches(150, { batchSize: 40 })].flat()).toEqual(whole);
  });

  it('record(k) is still the k-th record of the table', () => {
    const sim = simulator(small, 5);
    const different = countWhere(whole, (row) => JSON.stringify(sim.record(whole.indexOf(row))) !== JSON.stringify(row));
    expect(different, 'positions where record(k) is not the k-th record of records(150)').toBe(0);
  });

  it('a table made in two parts is the same table, with no record repeated', () => {
    const parts = [...simulator(small, 5).records(100), ...simulator(small, 5).records(50, 100)];
    expect(new Set(parts.map((row) => JSON.stringify(row))).size, 'different records among the 150').toBe(150);
    expect(parts).toEqual(whole);
  });
});
