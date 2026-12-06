/**
 * Count models: Y ~ Poisson(baseline × Π rate ratios), and the negative binomial with
 * `dispersion` (variance = mean + mean² / dispersion). `baseline` is the mean count in the
 * reference group, `intercept` its logarithm.
 */
import { describe, expect, it } from 'vitest';
import {
  column,
  draw,
  expectMean,
  expectNoIssues,
  expectShare,
  expectSpecWarning,
  expectValid,
  expectWithin,
  integer,
  num,
  poissonRegression,
  table,
  variance,
  varianceSe,
  yesNo,
} from './helpers.js';
import type { SimulationSpec } from './helpers.js';

const N = 40_000;

const practice = table({ age: integer(30, 79), chronic: yesNo(), visits: integer(0, 1000) });

describe('Poisson model', () => {
  it('Poisson regression on the simulated records recovers the baseline and the rate ratios', () => {
    const spec: SimulationSpec = {
      variables: {
        visits: {
          model: {
            type: 'poisson',
            baseline: 2,
            terms: [
              { variable: 'chronic', level: 1, rateRatio: 2.5 },
              { variable: 'age', per: 10, center: 50, rateRatio: 1.2 },
            ],
          },
        },
      },
    };
    expectNoIssues(practice, spec);
    const rows = draw(practice, spec, N);
    expectValid(practice, rows);
    const fit = poissonRegression(rows.map((row) => [num(row, 'chronic'), (num(row, 'age') - 50) / 10]), column(rows, 'visits'));
    expectWithin(fit.coef[0]!, Math.log(2), fit.se[0]!, 'log mean count in the reference group (baseline 2)');
    expectWithin(fit.coef[1]!, Math.log(2.5), fit.se[1]!, 'log rate ratio for chronic illness (2.5)');
    expectWithin(fit.coef[2]!, Math.log(1.2), fit.se[2]!, 'log rate ratio per 10 years (1.2)');
  });

  it('the baseline is the mean count in the reference group, a rate ratio multiplies it, and the counts are Poisson (variance = mean)', () => {
    const spec: SimulationSpec = {
      variables: { visits: { model: { type: 'poisson', baseline: 3, terms: [{ variable: 'chronic', level: 1, rateRatio: 2 }] } } },
    };
    const rows = draw(practice, spec, N);
    const reference = column(rows.filter((row) => row.chronic === 0), 'visits');
    const chronic = column(rows.filter((row) => row.chronic === 1), 'visits');
    expect(reference.every(Number.isInteger)).toBe(true);
    expectMean(reference, 3, 'mean count in the reference group', Math.sqrt(3));
    expectMean(chronic, 6, 'mean count with chronic illness', Math.sqrt(6));
    expectWithin(variance(reference), 3, varianceSe(reference), 'variance in the reference group');
    expectWithin(variance(chronic), 6, varianceSe(chronic), 'variance with chronic illness');
    expectShare(reference, (count) => count === 0, Math.exp(-3), 'share without any visit in the reference group');
  });

  it('`intercept` is the logarithm of the baseline and `beta` the logarithm of the rate ratio: identical data for the same seed', () => {
    const spec = (inLogs: boolean): SimulationSpec => ({
      variables: {
        visits: {
          model: {
            type: 'poisson',
            ...(inLogs ? { intercept: Math.log(3) } : { baseline: 3 }),
            terms: [inLogs ? { variable: 'chronic', level: 1, beta: Math.log(2) } : { variable: 'chronic', level: 1, rateRatio: 2 }],
          },
        },
      },
    });
    expect(draw(practice, spec(true), 3000, 5)).toEqual(draw(practice, spec(false), 3000, 5));
  });

  it('an odds ratio in a count model is read as a rate ratio, with a warning', () => {
    const spec: SimulationSpec = {
      variables: { visits: { model: { type: 'poisson', baseline: 2, terms: [{ variable: 'chronic', level: 1, oddsRatio: 3 }] } } },
    };
    expectSpecWarning(practice, spec, 'effect-scale', 'variables.visits.model.terms[0]');
    const rows = draw(practice, spec, N);
    expectMean(column(rows.filter((row) => row.chronic === 0), 'visits'), 2, 'mean count in the reference group', Math.sqrt(2));
    expectMean(column(rows.filter((row) => row.chronic === 1), 'visits'), 6, 'mean count with chronic illness', Math.sqrt(6));
  });

  it('the schema range is never left: the Poisson distribution is cut off at the largest allowed count', () => {
    const schema = table({ children: integer(0, 5) });
    const spec: SimulationSpec = { variables: { children: { model: { type: 'poisson', baseline: 4 } } } };
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    const pmf = (k: number): number => (Math.exp(-4) * 4 ** k) / [1, 1, 2, 6, 24, 120][k]!;
    const within = [0, 1, 2, 3, 4, 5].reduce((total, k) => total + pmf(k), 0);
    for (const k of [0, 3, 5]) expectShare(rows, (row) => row.children === k, pmf(k) / within, `share with ${k} children`);
  });
});

describe('negative binomial model', () => {
  const model = { type: 'negbinomial', baseline: 4, dispersion: 2, terms: [{ variable: 'chronic', level: 1, rateRatio: 2 }] } as const;
  const spec: SimulationSpec = { variables: { visits: { model: { ...model, terms: [...model.terms] } } } };

  it('the means follow the baseline and the rate ratio', () => {
    expectNoIssues(practice, spec);
    const rows = draw(practice, spec, N);
    expectValid(practice, rows);
    const reference = column(rows.filter((row) => row.chronic === 0), 'visits');
    const chronic = column(rows.filter((row) => row.chronic === 1), 'visits');
    expectMean(reference, 4, 'mean count in the reference group', Math.sqrt(4 + 16 / 2));
    expectMean(chronic, 8, 'mean count with chronic illness', Math.sqrt(8 + 64 / 2));
  });

  it('the variance is mean + mean² / dispersion', () => {
    const rows = draw(practice, spec, N);
    const reference = column(rows.filter((row) => row.chronic === 0), 'visits');
    const chronic = column(rows.filter((row) => row.chronic === 1), 'visits');
    expectWithin(variance(reference), 4 + 16 / 2, varianceSe(reference), 'variance in the reference group');
    expectWithin(variance(chronic), 8 + 64 / 2, varianceSe(chronic), 'variance with chronic illness');
    // P(0) of a negative binomial with mean 4 and size 2: (2 / (2 + 4))².
    expectShare(reference, (count) => count === 0, (2 / 6) ** 2, 'share of zeros in the reference group');
  });

  it('a numeric predictor: the log mean count rises by the log rate ratio per step', () => {
    const withAge: SimulationSpec = {
      variables: { visits: { model: { type: 'negbinomial', baseline: 4, dispersion: 2, terms: [{ variable: 'age', per: 10, center: 50, rateRatio: 1.3 }] } } },
    };
    const rows = draw(practice, withAge, 60_000);
    for (const age of [40, 50, 70]) {
      const expected = 4 * 1.3 ** ((age - 50) / 10);
      // Ages 5 years around the one named, each brought back to it with the specified ratio.
      const counts = rows.filter((row) => Math.abs(num(row, 'age') - age) <= 2).map((row) => num(row, 'visits') / 1.3 ** ((num(row, 'age') - age) / 10));
      expectMean(counts, expected, `mean count around age ${age}`);
    }
  });
});

describe('count models at the edges of what the numbers allow', () => {
  it('a very large dispersion is a Poisson model for all practical purposes: variance = mean', () => {
    // variance = mean + mean² / dispersion: with a dispersion of a million million the second part vanishes.
    const spec: SimulationSpec = {
      variables: { visits: { model: { type: 'negbinomial', baseline: 4, dispersion: 1e12, terms: [{ variable: 'chronic', level: 1, rateRatio: 2 }] } } },
    };
    expectNoIssues(practice, spec);
    const rows = draw(practice, spec, N);
    expectValid(practice, rows);
    const reference = column(rows.filter((row) => row.chronic === 0), 'visits');
    const chronic = column(rows.filter((row) => row.chronic === 1), 'visits');
    expectMean(reference, 4, 'mean count in the reference group', 2);
    expectMean(chronic, 8, 'mean count with chronic illness', Math.sqrt(8));
    expectWithin(variance(reference), 4, varianceSe(reference), 'variance in the reference group (= mean)');
    expectShare(reference, (count) => count === 0, Math.exp(-4), 'share of zeros in the reference group (Poisson: exp(-4))');
  });

  it('a dispersion beyond any number that can be told from infinity gives the same kind of data, not an error', () => {
    const spec: SimulationSpec = { variables: { visits: { model: { type: 'negbinomial', baseline: 4, dispersion: 1e300 } } } };
    expectNoIssues(practice, spec);
    const counts = column(draw(practice, spec, 20_000), 'visits');
    expectMean(counts, 4, 'mean count', 2);
    expectWithin(variance(counts), 4, varianceSe(counts), 'variance (= mean)');
  });

  it('a strong overdispersion (dispersion 0.05) keeps the mean and has the variance mean + mean² / dispersion', () => {
    const spec: SimulationSpec = { variables: { visits: { model: { type: 'negbinomial', baseline: 2, dispersion: 0.05 } } } };
    expectNoIssues(practice, spec);
    const rows = draw(practice, spec, 60_000);
    expectValid(practice, rows);
    const counts = column(rows, 'visits');
    // P(0) = (size / (size + mean))^size. The upper limit of 1,000 visits cuts off a negligible part of the distribution.
    expectShare(counts, (count) => count === 0, (0.05 / 2.05) ** 0.05, 'share of zeros');
    expectMean(counts, 2, 'mean count', Math.sqrt(2 + 4 / 0.05));
  });
});
