/**
 * Survival models: time to event with a Weibull baseline and proportional hazards.
 *
 * `median` is the median time in the reference group (or `scale` the Weibull scale), `shape`
 * defaults to 1 (constant hazard), and a term multiplies the hazard by its hazard ratio, so the
 * survival curve of a group is that of the reference group raised to the hazard ratio:
 * S(t) = 0.5 ^ (HR × (t / median) ^ shape).
 *
 * Censoring follows the documented recipe: the event time is a latent variable, and the
 * follow-up time and the event indicator are formulas of it and a censoring time.
 */
import { describe, expect, it } from 'vitest';
import { coded, column, cox, draw, expectMean, expectNoIssues, expectShare, expectSpecWarning, expectValid, expectWithin, integer, measure, num, ols, table, yesNo } from './helpers.js';
import type { Row, SimulationSpec } from './helpers.js';

const N = 40_000;

const cohort = table({ age: integer(40, 79), smoker: coded({ 0: 'No', 1: 'Yes' }), years: measure(0, 100_000) });

/** P(T ≤ t) under the model. */
const failed = (t: number, median: number, shape: number, hazardRatio = 1): number => 1 - 0.5 ** (hazardRatio * (t / median) ** shape);

describe('survival model: the event time itself', () => {
  it('half of the reference group has had the event by the median, and a hazard ratio raises the survival curve to its power', () => {
    const spec: SimulationSpec = {
      variables: { years: { decimals: 4, model: { type: 'survival', median: 20, shape: 1.3, terms: [{ variable: 'smoker', level: 'Yes', hazardRatio: 2 }] } } },
    };
    expectNoIssues(cohort, spec);
    const rows = draw(cohort, spec, N);
    expectValid(cohort, rows);
    const reference = rows.filter((row) => row.smoker === 0);
    const smokers = rows.filter((row) => row.smoker === 1);
    for (const t of [5, 10, 20, 40]) {
      expectShare(reference, (row) => num(row, 'years') <= t, failed(t, 20, 1.3), `non-smokers with the event by ${t} years`);
      expectShare(smokers, (row) => num(row, 'years') <= t, failed(t, 20, 1.3, 2), `smokers with the event by ${t} years`);
    }
  });

  it('a Cox model fitted to the event times finds the hazard ratios again', () => {
    const spec: SimulationSpec = {
      variables: {
        years: {
          decimals: 4,
          model: {
            type: 'survival',
            median: 20,
            shape: 1.3,
            terms: [
              { variable: 'smoker', level: 'Yes', hazardRatio: 2 },
              { variable: 'age', per: 10, center: 60, hazardRatio: 1.5 },
            ],
          },
        },
      },
    };
    const rows = draw(cohort, spec, 20_000);
    const fit = cox(rows.map((row) => [num(row, 'smoker'), (num(row, 'age') - 60) / 10]), column(rows, 'years'), rows.map(() => 1));
    expectWithin(fit.coef[0]!, Math.log(2), fit.se[0]!, 'log hazard ratio for smokers (2)');
    expectWithin(fit.coef[1]!, Math.log(1.5), fit.se[1]!, 'log hazard ratio per 10 years of age (1.5)');
  });

  it('the baseline is Weibull: log time is linear in the predictors with slope −log(HR) / shape and the spread the shape implies', () => {
    const spec: SimulationSpec = {
      variables: {
        years: {
          decimals: 6,
          model: {
            type: 'survival',
            median: 20,
            shape: 1.3,
            terms: [
              { variable: 'smoker', level: 'Yes', hazardRatio: 2 },
              { variable: 'age', per: 10, center: 60, hazardRatio: 1.5 },
            ],
          },
        },
      },
    };
    const rows = draw(cohort, spec, N);
    const fit = ols(rows.map((row) => [num(row, 'smoker'), (num(row, 'age') - 60) / 10]), column(rows, 'years').map(Math.log));
    const shape = 1.3;
    const scale = 20 / Math.log(2) ** (1 / shape);
    const euler = 0.5772156649015329;
    expectWithin(fit.coef[0]!, Math.log(scale) - euler / shape, fit.se[0]!, 'mean log time in the reference group');
    expectWithin(fit.coef[1]!, -Math.log(2) / shape, fit.se[1]!, 'shift of log time for smokers');
    expectWithin(fit.coef[2]!, -Math.log(1.5) / shape, fit.se[2]!, 'shift of log time per 10 years of age');
    // The residual of log time is Gumbel with standard deviation π / (√6 × shape); its kurtosis is 5.4.
    const sigma = Math.PI / (Math.sqrt(6) * shape);
    expectWithin(fit.sigma!, sigma, sigma * Math.sqrt((5.4 - 1) / (4 * N)), 'spread of log time');
  });

  it('`shape` defaults to 1: a constant hazard, so the times are exponential', () => {
    const spec: SimulationSpec = { variables: { years: { decimals: 4, model: { type: 'survival', median: 10 } } } };
    const rows = draw(cohort, spec, N);
    const years = column(rows, 'years');
    for (const t of [5, 10, 20]) expectShare(years, (value) => value <= t, 1 - 0.5 ** (t / 10), `event by ${t} years`);
    expectMean(years, 10 / Math.LN2, 'mean time (median / ln 2)', 10 / Math.LN2);
  });

  it('`scale` gives the Weibull scale instead of the median: 63.2% have had the event by then', () => {
    const spec: SimulationSpec = { variables: { years: { decimals: 4, model: { type: 'survival', scale: 30, shape: 2 } } } };
    const rows = draw(cohort, spec, N);
    expectShare(rows, (row) => num(row, 'years') <= 30, 1 - Math.exp(-1), 'event by the scale');
    expectShare(rows, (row) => num(row, 'years') <= 30 * Math.sqrt(Math.LN2), 0.5, 'event by the implied median');
  });

  it('an odds ratio in a survival model is read as a hazard ratio, with a warning', () => {
    const spec: SimulationSpec = {
      variables: { years: { decimals: 4, model: { type: 'survival', median: 20, terms: [{ variable: 'smoker', level: 'Yes', oddsRatio: 3 }] } } },
    };
    expectSpecWarning(cohort, spec, 'effect-scale', 'variables.years.model.terms[0]');
    const rows = draw(cohort, spec, N);
    expectShare(rows.filter((row) => row.smoker === 1), (row) => num(row, 'years') <= 20, failed(20, 20, 1, 3), 'smokers with the event by the reference median');
  });

  it('the schema range is never left', () => {
    const schema = table({ months: measure(0, 10) });
    const spec: SimulationSpec = { variables: { months: { model: { type: 'survival', median: 8, shape: 1.2 } } } };
    const rows = draw(schema, spec, 10_000);
    expectValid(schema, rows);
    expect(Math.max(...column(rows, 'months'))).toBeLessThanOrEqual(10);
  });
});

describe('survival model: censored follow-up, as a dataset holds it', () => {
  const followed = table({
    age: integer(40, 79),
    smoker: coded({ 0: 'No', 1: 'Yes' }),
    followup_years: measure(0, 12),
    event: yesNo(),
  });
  const censored = (terms: NonNullable<SimulationSpec['latent']>[string]['model']): SimulationSpec => ({
    latent: {
      event_time: { model: terms },
      censoring_time: { dist: 'uniform', min: 6, max: 12 },
    },
    variables: {
      followup_years: { decimals: 4, formula: 'min(event_time, censoring_time)' },
      event: { formula: 'event_time <= censoring_time ? 1 : 0' },
    },
  });
  const documented = censored({
    type: 'survival',
    shape: 1.3,
    median: 20,
    terms: [
      { variable: 'smoker', level: 'Yes', hazardRatio: 2.0 },
      { variable: 'age', per: 10, center: 60, hazardRatio: 1.5 },
    ],
  });

  it('the latent event time is not written out; follow-up ends at the event or at censoring, whichever comes first', () => {
    expectNoIssues(followed, documented);
    const rows = draw(followed, documented, 20_000);
    expectValid(followed, rows);
    expect(Object.keys(rows[0]!)).toEqual(['age', 'smoker', 'followup_years', 'event']);
    const events = rows.filter((row) => row.event === 1);
    const censoredRows = rows.filter((row) => row.event === 0);
    expect(events.length).toBeGreaterThan(2000);
    expect(censoredRows.length).toBeGreaterThan(2000);
    // Censoring times lie between 6 and 12 years: nobody is censored earlier, nobody is followed longer.
    expect(censoredRows.every((row) => num(row, 'followup_years') >= 6)).toBe(true);
    expect(rows.every((row) => num(row, 'followup_years') <= 12)).toBe(true);
  });

  it('a Cox model fitted to follow-up time and event indicator finds the hazard ratios again', () => {
    const rows = draw(followed, documented, N);
    const fit = cox(rows.map((row) => [num(row, 'smoker'), (num(row, 'age') - 60) / 10]), column(rows, 'followup_years'), column(rows, 'event'));
    expectWithin(fit.coef[0]!, Math.log(2), fit.se[0]!, 'log hazard ratio for smokers (2)');
    expectWithin(fit.coef[1]!, Math.log(1.5), fit.se[1]!, 'log hazard ratio per 10 years of age (1.5)');
  });

  it('before any censoring can happen, the observed events follow the specified survival curve', () => {
    const spec = censored({ type: 'survival', shape: 1.3, median: 20, terms: [{ variable: 'smoker', level: 'Yes', hazardRatio: 2 }] });
    const rows = draw(followed, spec, N);
    const eventBy = (t: number) => (row: Row): boolean => row.event === 1 && num(row, 'followup_years') <= t;
    for (const t of [2, 5]) {
      expectShare(rows.filter((row) => row.smoker === 0), eventBy(t), failed(t, 20, 1.3), `non-smokers with an observed event by ${t} years`);
      expectShare(rows.filter((row) => row.smoker === 1), eventBy(t), failed(t, 20, 1.3, 2), `smokers with an observed event by ${t} years`);
    }
  });

  it('competing risks: with two latent event times, each cause takes its share of the hazard', () => {
    const schema = table({ followup_years: measure(0, 100_000), cause: coded({ 1: 'Cancer', 2: 'Other causes' }) });
    const spec: SimulationSpec = {
      latent: {
        cancer_time: { model: { type: 'survival', median: 10 } },
        other_time: { model: { type: 'survival', median: 15 } },
      },
      variables: {
        followup_years: { decimals: 4, formula: 'min(cancer_time, other_time)' },
        cause: { formula: 'cancer_time <= other_time ? 1 : 2' },
      },
    };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    // Constant hazards ln 2 / 10 and ln 2 / 15: cancer comes first with probability 0.6, and the first event has median 6.
    expectShare(rows, (row) => row.cause === 1, 0.6, 'share of cancer as the first event');
    expectShare(rows, (row) => num(row, 'followup_years') <= 6, 0.5, 'first event by 6 years');
    expectShare(rows.filter((row) => row.cause === 1), (row) => num(row, 'followup_years') <= 6, 0.5, 'first event by 6 years, when it is cancer');
  });
});
