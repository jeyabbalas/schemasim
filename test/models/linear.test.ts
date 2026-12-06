/**
 * Linear models: Y ~ Normal(intercept + Σ terms, sd), and with `link: "log"` the same for log Y.
 *
 * Identity link: `intercept` (alias `baseline`) is the mean in the reference group, `beta` is in
 * the units of Y. Log link: `baseline` is the median in the reference group, `intercept` its
 * logarithm, `ratio` the ratio of medians, `sd` the spread of log Y.
 */
import { describe, expect, it } from 'vitest';
import {
  REFUSED,
  RF,
  coded,
  column,
  draw,
  expectMean,
  expectNoIssues,
  expectShare,
  expectSpecWarning,
  expectValid,
  expectWithin,
  integer,
  mean,
  measure,
  num,
  ols,
  sd,
  table,
  variance,
  varianceSe,
  yesNo,
} from './helpers.js';
import type { Row, SimulationSpec } from './helpers.js';

const N = 40_000;

const clinic = table({
  age: integer(30, 79),
  sex: coded({ 1: 'Male', 2: 'Female' }),
  smoker: yesNo(),
  sbp: measure(0, 400),
});

describe('linear model (identity link)', () => {
  it('least squares on the simulated records recovers the intercept, every slope and the residual standard deviation', () => {
    const spec: SimulationSpec = {
      variables: {
        sbp: {
          decimals: 3,
          model: {
            type: 'linear',
            intercept: 120,
            sd: 12,
            terms: [
              { variable: 'age', per: 10, center: 50, beta: 4 },
              { variable: 'sex', level: 'Male', beta: 6 },
              { when: { smoker: 1, age: { min: 60 } }, beta: 5 },
            ],
          },
        },
      },
    };
    expectNoIssues(clinic, spec);
    const rows = draw(clinic, spec, N);
    expectValid(clinic, rows);
    const olderSmoker = (row: Row): boolean => row.smoker === 1 && num(row, 'age') >= 60;
    const fit = ols(
      rows.map((row) => [(num(row, 'age') - 50) / 10, row.sex === 1 ? 1 : 0, olderSmoker(row) ? 1 : 0]),
      column(rows, 'sbp'),
    );
    expectWithin(fit.coef[0]!, 120, fit.se[0]!, 'mean in the reference group (intercept 120)');
    expectWithin(fit.coef[1]!, 4, fit.se[1]!, 'slope per 10 years of age (4)');
    expectWithin(fit.coef[2]!, 6, fit.se[2]!, 'difference for men (6)');
    expectWithin(fit.coef[3]!, 5, fit.se[3]!, 'difference for smokers aged 60 or more (5)');
    expectWithin(fit.sigma!, 12, 12 / Math.sqrt(2 * N), 'residual standard deviation (12)');
  });

  it('the intercept is the mean in the reference group, a beta shifts the mean, and the spread within a group is `sd`', () => {
    const spec: SimulationSpec = {
      variables: { sbp: { decimals: 3, model: { type: 'linear', intercept: 120, sd: 12, terms: [{ variable: 'sex', level: 'Male', beta: 6 }] } } },
    };
    const rows = draw(clinic, spec, N);
    const women = column(rows.filter((row) => row.sex === 2), 'sbp');
    const men = column(rows.filter((row) => row.sex === 1), 'sbp');
    expectMean(women, 120, 'mean among women (reference)', 12);
    expectMean(men, 126, 'mean among men', 12);
    expectWithin(variance(women), 144, varianceSe(women), 'variance among women');
    expectWithin(variance(men), 144, varianceSe(men), 'variance among men');
  });

  it('`baseline` is another name for `intercept`: identical data for the same seed', () => {
    const variables = (start: { intercept: number } | { baseline: number }): SimulationSpec => ({
      variables: { sbp: { decimals: 3, model: { type: 'linear', ...start, sd: 12, terms: [{ variable: 'age', per: 10, center: 50, beta: 4 }] } } },
    });
    expect(draw(clinic, variables({ baseline: 120 }), 3000, 5)).toEqual(draw(clinic, variables({ intercept: 120 }), 3000, 5));
  });

  it('special codes written beside the model keep their probability, and the model describes the other records', () => {
    const schema = table({ sex: coded({ 1: 'Male', 2: 'Female' }), weight: measure(0, 500, REFUSED) });
    const spec: SimulationSpec = {
      variables: {
        weight: {
          decimals: 3,
          probabilities: { '-999': 0.1 },
          model: { type: 'linear', intercept: 70, sd: 10, terms: [{ variable: 'sex', level: 'Male', beta: 12 }] },
        },
      },
    };
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    expectShare(rows, (row) => row.weight === RF, 0.1, 'refused');
    expectShare(rows.filter((row) => row.sex === 1), (row) => row.weight === RF, 0.1, 'refused among men');
    const answered = rows.filter((row) => row.weight !== RF);
    const fit = ols(answered.map((row) => [row.sex === 1 ? 1 : 0]), column(answered, 'weight'));
    expectWithin(fit.coef[0]!, 70, fit.se[0]!, 'mean among women who answered');
    expectWithin(fit.coef[1]!, 12, fit.se[1]!, 'difference for men');
    expectWithin(fit.sigma!, 10, 10 / Math.sqrt(2 * answered.length), 'residual standard deviation');
  });

  it('a whole-number outcome gets whole numbers and keeps its slope', () => {
    const schema = table({ trained: yesNo(), score: integer(0, 300) });
    const spec: SimulationSpec = {
      variables: { score: { model: { type: 'linear', intercept: 100, sd: 15, terms: [{ variable: 'trained', level: 1, beta: 10 }] } } },
    };
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    expect(column(rows, 'score').every(Number.isInteger)).toBe(true);
    const fit = ols(rows.map((row) => [num(row, 'trained')]), column(rows, 'score'));
    expectWithin(fit.coef[0]!, 100, fit.se[0]!, 'mean score of the untrained');
    expectWithin(fit.coef[1]!, 10, fit.se[1]!, 'difference for the trained');
  });

  it('the schema range is never left: the normal curve is cut off at the bound, without a pile-up there', () => {
    const schema = table({ percent: measure(0, 100) });
    const spec: SimulationSpec = { variables: { percent: { decimals: 2, model: { type: 'linear', intercept: 95, sd: 10 } } } };
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    const values = column(rows, 'percent');
    expect(Math.max(...values)).toBeLessThanOrEqual(100);
    // Normal(95, 10) cut off at 100 (half a standard deviation above the mean): φ(0.5) / Φ(0.5) = 0.50916.
    const ratio = 0.35206533 / 0.69146246;
    expectWithin(mean(values), 95 - 10 * ratio, sd(values) / Math.sqrt(N), 'mean of the truncated distribution');
    // Clamping to the bound instead would put 31% of the records at exactly 100.
    expect(values.filter((value) => value >= 99.95).length / N).toBeLessThan(0.02);
  });
});

describe('linear model with a log link', () => {
  const lab = table({ age: integer(30, 79), obese: yesNo(), crp: measure(0, 1000) });
  const logs = (rows: Row[]): number[] => column(rows, 'crp').map(Math.log);

  it('least squares on log Y recovers the log median, the log ratios and the spread of log Y', () => {
    const spec: SimulationSpec = {
      variables: {
        crp: {
          decimals: 6,
          model: {
            type: 'linear',
            link: 'log',
            baseline: 2,
            sd: 0.6,
            terms: [
              { variable: 'obese', level: 1, ratio: 1.8 },
              { variable: 'age', per: 10, center: 50, ratio: 1.1 },
            ],
          },
        },
      },
    };
    expectNoIssues(lab, spec);
    const rows = draw(lab, spec, N);
    expectValid(lab, rows);
    expect(column(rows, 'crp').every((value) => value > 0)).toBe(true);
    const fit = ols(rows.map((row) => [num(row, 'obese'), (num(row, 'age') - 50) / 10]), logs(rows));
    expectWithin(fit.coef[0]!, Math.log(2), fit.se[0]!, 'log of the median in the reference group (baseline 2)');
    expectWithin(fit.coef[1]!, Math.log(1.8), fit.se[1]!, 'log ratio for the obese (1.8)');
    expectWithin(fit.coef[2]!, Math.log(1.1), fit.se[2]!, 'log ratio per 10 years (1.1)');
    expectWithin(fit.sigma!, 0.6, 0.6 / Math.sqrt(2 * N), 'standard deviation of log Y (0.6)');
  });

  it('the baseline is the median in the reference group, and a ratio multiplies the median', () => {
    const spec: SimulationSpec = {
      variables: { crp: { decimals: 6, model: { type: 'linear', link: 'log', baseline: 2, sd: 0.6, terms: [{ variable: 'obese', level: 1, ratio: 1.8 }] } } },
    };
    const rows = draw(lab, spec, N);
    expectShare(rows.filter((row) => row.obese === 0), (row) => num(row, 'crp') <= 2, 0.5, 'reference group at or below 2');
    expectShare(rows.filter((row) => row.obese === 1), (row) => num(row, 'crp') <= 3.6, 0.5, 'obese group at or below 2 × 1.8');
    expectShare(rows.filter((row) => row.obese === 1), (row) => num(row, 'crp') <= 2, 0.5 - 0.3364, 'obese group at or below 2');
  });

  it('`intercept` is the logarithm of the baseline and `beta` the logarithm of the ratio: identical data for the same seed', () => {
    const spec = (inLogs: boolean): SimulationSpec => ({
      variables: {
        crp: {
          decimals: 6,
          model: {
            type: 'linear',
            link: 'log',
            ...(inLogs ? { intercept: Math.log(2) } : { baseline: 2 }),
            sd: 0.6,
            terms: [inLogs ? { variable: 'obese', level: 1, beta: Math.log(1.8) } : { variable: 'obese', level: 1, ratio: 1.8 }],
          },
        },
      },
    });
    expect(draw(lab, spec(true), 3000, 5)).toEqual(draw(lab, spec(false), 3000, 5));
  });

  it('a rate ratio in a log-linear model is read as its ratio, with a warning', () => {
    const spec: SimulationSpec = {
      variables: { crp: { decimals: 6, model: { type: 'linear', link: 'log', baseline: 2, sd: 0.6, terms: [{ variable: 'obese', level: 1, rateRatio: 1.8 }] } } },
    };
    expectSpecWarning(lab, spec, 'effect-scale', 'variables.crp.model.terms[0]');
    const rows = draw(lab, spec, N);
    const fit = ols(rows.map((row) => [num(row, 'obese')]), logs(rows));
    expectWithin(fit.coef[1]!, Math.log(1.8), fit.se[1]!, 'log ratio for the obese');
  });
});
