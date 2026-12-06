/**
 * A labelled number beside a range (0 = "None" beside 1 to 100 drinks a week) under a model of
 * the number.
 *
 * - the labelled number is a number like those of the range: in each record it takes the
 *   probability that the record's own distribution gives it, as it does under a plain
 *   distribution;
 * - a number that is given a share of its own beside the model keeps that share whatever the
 *   terms say (docs/specification.md, "A number with a share of its own");
 * - rules that narrow what a record may hold leave the allowed numbers in the proportions the
 *   model gives them.
 */

import { describe, expect, it } from 'vitest';
import { createSimulator } from '../../src/index.js';
import type { CountModel, JsonObject, SimulationSpec, Term } from '../../src/index.js';
import { REFUSED, asDocuments, coded, countWhere, expectAbout, expectValid, rule, survey } from './helpers.js';
import type { Row } from './helpers.js';

const N = 30_000;
const NONE: JsonObject = { const: 0, title: 'None' };
const drinks = (...codes: JsonObject[]): JsonObject => ({ oneOf: [NONE, { type: 'integer', minimum: 1, maximum: 100 }, ...codes] });
const SEX = coded({ 1: 'Male', 2: 'Female' });
/** Women drink 3 a week on average, men twice that. */
const TERMS: Term[] = [{ variable: 'sex', level: 'Male', rateRatio: 2 }];
const MODEL: CountModel = { type: 'poisson', baseline: 3, terms: TERMS };

function records(schema: JsonObject, spec: SimulationSpec, seed = 1948): Row[] {
  const rows = createSimulator({ schemas: asDocuments(schema), spec, seed }).records(N) as Row[];
  expectValid(schema, rows);
  return rows;
}

function mean(rows: readonly Row[], name: string): number {
  let sum = 0;
  for (const row of rows) sum += row[name] as number;
  return sum / rows.length;
}

/** The mean of a count with the given expectation, within five standard errors. */
function expectMean(rows: readonly Row[], name: string, expected: number, what: string): void {
  const slack = 5 * Math.sqrt(expected / rows.length);
  expect(Math.abs(mean(rows, name) - expected), `${what}: ${mean(rows, name).toFixed(3)}, where ${expected} (give or take ${slack.toFixed(3)}) was expected`).toBeLessThanOrEqual(slack);
}

describe('a labelled number beside a range, under a model of the number', () => {
  const schema = survey({ sex: SEX, drinks: drinks() });

  it('takes in each record the probability the model gives it: few women drink nothing, hardly any man', () => {
    const rows = records(schema, { variables: { drinks: { model: MODEL } } });
    const men = rows.filter((row) => row.sex === 1);
    const women = rows.filter((row) => row.sex === 2);
    expectAbout(countWhere(women, (row) => row.drinks === 0), women.length, Math.exp(-3), 'women who drink nothing (a count with mean 3 is 0 in 5% of cases)');
    expectAbout(countWhere(men, (row) => row.drinks === 0), men.length, Math.exp(-6), 'men who drink nothing (a count with mean 6 is 0 in 0.25% of cases)');
    expectMean(women, 'drinks', 3, 'mean number of drinks of women, those who drink nothing included');
    expectMean(men, 'drinks', 6, 'mean number of drinks of men, those who drink nothing included');
  });

  it('holds the same share of zeros as under a plain distribution with the same mean', () => {
    const plain = records(schema, { variables: { drinks: { dist: 'poisson', mean: 3 } } });
    const modelled = records(schema, { variables: { drinks: { model: { type: 'poisson', baseline: 3 } } } });
    expectAbout(countWhere(plain, (row) => row.drinks === 0), N, Math.exp(-3), 'records with 0 under a plain distribution');
    expectAbout(countWhere(modelled, (row) => row.drinks === 0), N, Math.exp(-3), 'records with 0 under a model with no terms');
  });

  it('an overall mean is the mean of all the numbers, the zeros the model gives included', () => {
    const rows = records(schema, { variables: { drinks: { model: { type: 'poisson', mean: 4.5, terms: TERMS } } } });
    expect(Math.abs(mean(rows, 'drinks') - 4.5), `overall mean ${mean(rows, 'drinks').toFixed(3)}, where 4.5 was asked for`).toBeLessThan(0.15);
    expectAbout(countWhere(rows, (row) => row.drinks === 0), N, (Math.exp(-3) + Math.exp(-6)) / 2, 'records with 0');
  });

  it('keeps a share of its own when one is written beside the model, whatever the terms say', () => {
    const rows = records(schema, { variables: { drinks: { probabilities: { 0: 0.2 }, model: MODEL } } });
    for (const [sex, who] of [[1, 'men'], [2, 'women']] as const) {
      const group = rows.filter((row) => row.sex === sex);
      expectAbout(countWhere(group, (row) => row.drinks === 0), group.length, 0.2, `${who} who drink nothing (two in ten, as written)`);
    }
  });

  it('follows the model among those who answered when a special code has a share beside it', () => {
    const withRefusals = survey({ sex: SEX, drinks: drinks(REFUSED) });
    const rows = records(withRefusals, { variables: { drinks: { probabilities: { '-999': 0.1 }, model: MODEL } } });
    expectAbout(countWhere(rows, (row) => row.drinks === -999), N, 0.1, 'records that refused');
    const women = rows.filter((row) => row.sex === 2 && row.drinks !== -999);
    expectAbout(countWhere(women, (row) => row.drinks === 0), women.length, Math.exp(-3), 'women who answered and drink nothing');
  });

  it('keeps the proportions the model gives when a rule narrows what the record may hold', () => {
    // Children hold at most 2; drinkers at least 1.
    const ruled = survey({ group: coded({ 1: 'Child', 2: 'Adult', 3: 'Drinker' }), drinks: drinks() }, [
      rule({ group: { const: 1 } }, { drinks: { maximum: 2 } }),
      rule({ group: { const: 3 } }, { drinks: { minimum: 1 } }),
    ]);
    const rows = records(ruled, { variables: { drinks: { model: { type: 'poisson', baseline: 3 } } } });
    const children = rows.filter((row) => row.group === 1);
    // A count with mean 3 gives 0, 1 and 2 in the proportions 1 : 3 : 4.5.
    [1, 3, 4.5].forEach((weight, count) => {
      expectAbout(countWhere(children, (row) => row.drinks === count), children.length, weight / 8.5, `children with ${count}`);
    });
    const drinkers = rows.filter((row) => row.group === 3);
    expect(countWhere(drinkers, (row) => row.drinks === 0)).toBe(0);
    expectMean(drinkers, 'drinks', 3 / (1 - Math.exp(-3)), 'mean number of drinks of drinkers (a count with mean 3 that is not 0)');
  });

  it('gives the same data for the same seed', () => {
    const spec: SimulationSpec = { variables: { drinks: { model: MODEL } } };
    const once = createSimulator({ schemas: asDocuments(schema), spec, seed: 7 });
    const again = createSimulator({ schemas: asDocuments(schema), spec, seed: 7 });
    expect(again.records(500)).toEqual(once.records(500));
    expect(again.record(321)).toEqual(once.records(322)[321]);
  });
});
