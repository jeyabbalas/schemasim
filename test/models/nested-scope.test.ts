/**
 * Groups and list entries: where names are looked up (docs/specification.md, "Where names are
 * looked up", "Longitudinal values" and "latent: helper variables").
 *
 * "A condition, formula or model for `pregnancies[].outcome` sees the fields of its own entry
 * first, then the variables of the record that contains the list. … When an entry has a field
 * with the same name as an outer variable, `../weight_kg` reaches the outer one." A latent
 * variable with a path prefix "belongs to the entries of that list and is drawn anew for each
 * entry"; a person-level latent variable makes repeated measurements hang together.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  clusterMean,
  coded,
  column,
  covariance,
  createSimulator,
  draw,
  entries,
  expectMean,
  expectNoIssues,
  expectShare,
  expectSpecError,
  expectValid,
  expectWithin,
  faulty,
  integer,
  list,
  listOf,
  logistic,
  logit,
  measure,
  num,
  ols,
  record,
  table,
  variance,
  varianceSe,
  yesNo,
} from './helpers.js';
import type { Row, SimulationSpec } from './helpers.js';

const N = 10_000;

const study = table({
  age: integer(20, 80),
  sex: coded({ 1: 'Male', 2: 'Female' }),
  weight: measure(0, 400),
  height: measure(140, 200),
  residence: record({ setting: coded({ 1: 'Urban', 2: 'Rural' }), years: integer(0, 200) }),
  frequent: yesNo(),
  readmitted: yesNo(),
  admissions: list({ ward: coded({ 1: 'Medical', 2: 'Surgical' }) }, { maxItems: 3 }),
  visits: list(
    {
      visit: { type: 'integer', minimum: 1, maximum: 4, 'x-role': 'entity key' },
      weight: measure(0, 400),
      change: measure(-400, 400),
      bmi: measure(0, 400),
      sbp: measure(0, 400),
      dbp: measure(0, 400),
      pregnant: yesNo(),
      vitals: record({ pulse: measure(0, 400), check: measure(0, 800) }),
    },
    { minItems: 4, maxItems: 4 },
  ),
});

const spec: SimulationSpec = {
  latent: {
    usual_weight: { mean: 76, sd: 14 },
    'visits[].noise': { mean: 0, sd: 3 },
  },
  variables: {
    weight: { decimals: 4, formula: 'usual_weight' },
    'residence.years': { model: { type: 'poisson', baseline: 10, terms: [{ variable: 'sex', level: 'Female', rateRatio: 2 }] } },
    frequent: { model: { type: 'logistic', baseline: 0.1, terms: [{ variable: 'admissions', oddsRatio: 3 }] } },
    readmitted: { model: { type: 'logistic', baseline: 0.1, terms: [{ when: { admissions: { count: { min: 2 } } }, oddsRatio: 6 }] } },
    'visits[].weight': {
      decimals: 4,
      model: {
        type: 'linear',
        intercept: 0,
        sd: 2.5,
        terms: [
          { variable: 'usual_weight', beta: 1 },
          { variable: 'visit', beta: 0.3 },
        ],
      },
    },
    'visits[].change': { decimals: 4, formula: 'weight - `../weight`' },
    'visits[].bmi': { decimals: 4, formula: 'weight / (height / 100) ^ 2' },
    'visits[].sbp': {
      decimals: 4,
      model: {
        type: 'linear',
        intercept: 120,
        sd: 4,
        terms: [
          { variable: 'noise', beta: 1 },
          { variable: 'age', center: 50, beta: 0.5 },
        ],
      },
    },
    'visits[].dbp': { decimals: 4, model: { type: 'linear', intercept: 80, sd: 4, terms: [{ variable: 'noise', beta: 1 }] } },
    'visits[].pregnant': { model: { type: 'logistic', baseline: 0.01, terms: [{ when: { '../sex': 'Female' }, oddsRatio: 50 }] } },
    'visits[].vitals.pulse': {
      decimals: 4,
      model: {
        type: 'linear',
        intercept: 70,
        sd: 5,
        terms: [
          { variable: 'sbp', center: 120, beta: 0.5 },
          { variable: 'age', center: 50, beta: -0.2 },
        ],
      },
    },
    'visits[].vitals.check': { decimals: 4, formula: 'weight + `../../weight` / 1000' },
  },
};

let cache: Row[] | undefined;
const rows = (): Row[] => (cache ??= draw(study, spec, N));
const visitsOf = (row: Row): Row[] => listOf(row, 'visits') as Row[];
const odds = (p: number, ratio: number): number => {
  const o = (p / (1 - p)) * ratio;
  return o / (1 + o);
};

describe('fields of list entries and the person they belong to', () => {
  it('the specification is accepted, the records are valid, and latent variables are not written out', () => {
    expectNoIssues(study, spec);
    expectValid(study, rows());
    expect(Object.keys(rows()[0]!)).not.toContain('usual_weight');
    expect(Object.keys(visitsOf(rows()[0]!)[0]!)).toEqual(['visit', 'weight', 'change', 'bmi', 'sbp', 'dbp', 'pregnant', 'vitals']);
  });

  it("an entry field can depend on a variable of the person: blood pressure at each visit rises with the person's age", () => {
    const all = entries(rows(), 'visits');
    const fit = ols(all.map(({ parent }) => [num(parent, 'age') - 50]), all.map(({ entry }) => num(entry, 'sbp')));
    expectWithin(fit.coef[0]!, 120, fit.se[0]!, 'mean blood pressure at age 50');
    expectWithin(fit.coef[1]!, 0.5, fit.se[1]!, 'slope per year of age (0.5)');
    expectWithin(fit.sigma!, 5, 5 / Math.sqrt(2 * all.length), 'residual standard deviation (noise 3 and error 4 together: 5)');
  });

  it("a random intercept: every visit scatters around the person's own level, with the drift per visit", () => {
    const all = entries(rows(), 'visits');
    const fit = ols(all.map(({ entry, parent }) => [num(parent, 'weight'), num(entry, 'visit')]), all.map(({ entry }) => num(entry, 'weight')));
    expectWithin(fit.coef[0]!, 0, fit.se[0]!, 'intercept (0)');
    expectWithin(fit.coef[1]!, 1, fit.se[1]!, "slope on the person's usual weight (1)");
    expectWithin(fit.coef[2]!, 0.3, fit.se[2]!, 'drift per visit (0.3 kg)');
    expectWithin(fit.sigma!, 2.5, 2.5 / Math.sqrt(2 * all.length), 'scatter around the own level (2.5)');
  });

  it('repeated measurements hang together within a person: the covariance of two visits is the variance between persons', () => {
    const first = rows().map((row) => num(visitsOf(row)[0]!, 'weight'));
    const third = rows().map((row) => num(visitsOf(row)[2]!, 'weight'));
    const between = 14 ** 2;
    const total = between + 2.5 ** 2;
    expectWithin(variance(first), total, varianceSe(first), 'variance of a single visit (196 + 6.25)');
    expectWithin(covariance(first, third), between, Math.sqrt((total * total + between * between) / N), 'covariance of the first and third visit (196)');
  });

  it('an entry sees its own field first, and `../` reaches the variable of the person with the same name', () => {
    for (const { entry, parent } of entries(rows(), 'visits')) {
      // change = the visit's weight minus the person's weight; bmi = the visit's weight over the person's height.
      expect(Math.abs(num(entry, 'change') - (num(entry, 'weight') - num(parent, 'weight')))).toBeLessThan(1.5e-4);
      expect(Math.abs(num(entry, 'bmi') - num(entry, 'weight') / (num(parent, 'height') / 100) ** 2)).toBeLessThan(1e-3);
    }
  });

  it("a condition inside an entry can name the person's variable with `../`", () => {
    const share = (sex: number): { estimate: number; se: number } =>
      clusterMean(rows().filter((row) => row.sex === sex).map((row) => visitsOf(row).map((visit) => num(visit, 'pregnant'))));
    const women = share(2);
    const men = share(1);
    expectWithin(women.estimate, odds(0.01, 50), women.se, 'visits of women with a pregnancy');
    expectWithin(men.estimate, 0.01, men.se, 'visits of men with a pregnancy (baseline)');
  });

  it('a latent variable of the entries is drawn anew for each entry: it ties two fields of one visit, not those of different visits', () => {
    const all = entries(rows(), 'visits');
    const sbp = all.map(({ entry, parent }) => num(entry, 'sbp') - 0.5 * (num(parent, 'age') - 50));
    const dbp = all.map(({ entry }) => num(entry, 'dbp'));
    // Both have variance 9 + 16; they share the noise (variance 9).
    expectWithin(covariance(sbp, dbp), 9, Math.sqrt((25 * 25 + 9 * 9) / all.length), 'covariance of the two pressures at the same visit (9)');
    const first = rows().map((row) => num(visitsOf(row)[0]!, 'sbp') - 0.5 * (num(row, 'age') - 50));
    const second = rows().map((row) => num(visitsOf(row)[1]!, 'dbp'));
    expectWithin(covariance(first, second), 0, Math.sqrt((25 * 25) / N), 'covariance of the pressures of different visits (0)');
  });

  it('a group inside an entry sees the entry, and the person beyond it', () => {
    const all = entries(rows(), 'visits');
    const fit = ols(
      all.map(({ entry, parent }) => [num(entry, 'sbp') - 120, num(parent, 'age') - 50]),
      all.map(({ entry }) => num(entry.vitals as Row, 'pulse')),
    );
    expectWithin(fit.coef[0]!, 70, fit.se[0]!, 'mean pulse in the reference group');
    expectWithin(fit.coef[1]!, 0.5, fit.se[1]!, "slope on the visit's blood pressure (0.5)");
    expectWithin(fit.coef[2]!, -0.2, fit.se[2]!, "slope on the person's age (−0.2)");
    // `weight` is the visit's (one level out), `../../weight` the person's (two levels out).
    for (const { entry, parent } of all) {
      expect(Math.abs(num(entry.vitals as Row, 'check') - (num(entry, 'weight') + num(parent, 'weight') / 1000))).toBeLessThan(1.5e-4);
    }
  });
});

describe('groups and lists seen from the person', () => {
  it('a field of a group can depend on a variable of the person', () => {
    const years = (sex: number): number[] => rows().filter((row) => row.sex === sex).map((row) => num(row.residence as Row, 'years'));
    expectMean(years(1), 10, 'mean years at the address among men', Math.sqrt(10));
    expectMean(years(2), 20, 'mean years at the address among women', Math.sqrt(20));
  });

  it('the name of a list stands for its number of entries: as a numeric predictor and in a `count` condition', () => {
    for (const count of [0, 1, 2, 3]) {
      const group = rows().filter((row) => listOf(row, 'admissions').length === count);
      expectShare(group, (row) => row.frequent === 1, odds(0.1, 3 ** count), `"frequent" with ${count} admissions (odds ratio 3 per admission)`);
      expectShare(group, (row) => row.readmitted === 1, count >= 2 ? odds(0.1, 6) : 0.1, `"readmitted" with ${count} admissions (odds ratio 6 from two)`);
    }
  });

  it('a variable of the person can depend on a field of a group, named by its path', () => {
    const outcome: SimulationSpec = {
      variables: { frequent: { model: { type: 'logistic', baseline: 0.1, terms: [{ variable: 'residence.setting', level: 'Rural', oddsRatio: 3 }] } } },
    };
    expectNoIssues(study, outcome);
    const drawn = draw(study, outcome, N);
    const rural = (row: Row): boolean => (row.residence as Row).setting === 2;
    expectShare(drawn.filter((row) => !rural(row)), (row) => row.frequent === 1, 0.1, 'urban residents');
    expectShare(drawn.filter(rural), (row) => row.frequent === 1, odds(0.1, 3), 'rural residents');
  });
});

describe('names that cannot be reached are errors', () => {
  const cases: Array<[string, object, string, string]> = [
    [
      'a latent variable of the entries, read from the person',
      { latent: { 'visits[].noise': { mean: 0, sd: 1 } }, variables: { frequent: { model: { type: 'logistic', baseline: 0.1, terms: [{ variable: 'noise', oddsRatio: 2 }] } } } },
      'unknown-variable',
      'variables.frequent.model.terms[0]',
    ],
    [
      'a field of the entries, read from the person',
      { variables: { frequent: { model: { type: 'logistic', baseline: 0.1, terms: [{ variable: 'sbp', oddsRatio: 2 }] } } } },
      'unknown-variable',
      'variables.frequent.model.terms[0]',
    ],
    ['`../` beyond the outermost record', { variables: { 'visits[].change': { formula: 'weight - `../../weight`' } } }, 'bad-formula', 'variables.visits[].change'],
    ['a latent variable named like a variable of the schema', { latent: { sex: { mean: 0, sd: 1 } } }, 'name-clash', 'latent.sex'],
    ['a latent variable of the entries named like one of their fields', { latent: { 'visits[].sbp': { mean: 0, sd: 1 } } }, 'name-clash', 'latent.visits[].sbp'],
    ['a latent variable for the entries of a list that does not exist', { latent: { 'visit[].noise': { mean: 0, sd: 1 } } }, 'bad-latent', 'latent.visit[].noise'],
  ];
  it.each(cases)('%s', (_title, definition, code, at) => {
    expectSpecError(study, faulty(definition), code, at);
  });
});

describe('the documented longitudinal example on the Juniper Ridge package', () => {
  const root = fileURLToPath(new URL('../../examples/juniper-ridge/schemas', import.meta.url));
  const schemas = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.json'))
    .map((file) => ({ uri: file, schema: JSON.parse(readFileSync(join(root, file), 'utf8')) as Record<string, unknown> }));

  it("follow-up weights scatter around the person's usual weight with a drift of 0.3 kg per visit", () => {
    const documented: SimulationSpec = {
      latent: { usual_weight: { mean: 76, sd: 14 } },
      variables: {
        weight_kg: { formula: 'usual_weight' },
        'followup_visits[].weight_kg': {
          model: {
            type: 'linear',
            intercept: 0,
            sd: 2.5,
            terms: [
              { variable: 'usual_weight', beta: 1 },
              { variable: 'visit_number', beta: 0.3 },
            ],
          },
        },
      },
    };
    const sim = createSimulator({ schemas, spec: documented, seed: 11 });
    expect(sim.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    const drawn = sim.records(6000);
    const all = entries(drawn, 'followup_visits');
    expect(all.length).toBeGreaterThan(5000);
    const fit = ols(all.map(({ entry, parent }) => [num(parent, 'weight_kg'), num(entry, 'visit_number')]), all.map(({ entry }) => num(entry, 'weight_kg')));
    expectWithin(fit.coef[1]!, 1, fit.se[1]!, "slope on the person's usual weight (1)");
    expectWithin(fit.coef[2]!, 0.3, fit.se[2]!, 'drift per visit (0.3 kg)');
    // Both weights are written with one decimal: rounding adds a little to the scatter of 2.5.
    expect(Math.abs(fit.sigma! - 2.5)).toBeLessThan(0.1);
    expect(column(drawn, 'weight_kg').length).toBe(6000);
  });
});
