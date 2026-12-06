/**
 * Logistic models: P(event) = expit(intercept + Σ terms).
 *
 * What the specification promises (docs/specification.md, "model: regression models"): the
 * baseline is the probability of the event in the reference group, each term multiplies the odds
 * by its odds ratio, `per` and `center` scale and shift a numeric predictor, a `when` term is an
 * indicator of a condition, a predictor that is not a number in some record counts as reference
 * there, and the other levels of the outcome share what the event leaves. A special code given a
 * probability beside the model keeps that share of the records whatever the terms say: the
 * baseline (or prevalence) is a probability among those who answered.
 */
import { describe, expect, it } from 'vitest';
import {
  NA,
  NOT_APPLICABLE,
  REFUSED,
  RF,
  coded,
  column,
  dayNumber,
  draw,
  expectNoIssues,
  expectShare,
  expectSpecError,
  expectSpecWarning,
  expectValid,
  expectWithin,
  expit,
  integer,
  logistic,
  logit,
  mean,
  measure,
  num,
  skip,
  table,
  yesNo,
} from './helpers.js';
import type { Row, SimulationSpec } from './helpers.js';

const N = 40_000;

const cohort = table({
  age: integer(30, 79),
  sex: coded({ 1: 'Male', 2: 'Female' }),
  smoking: coded({ 1: 'Never', 2: 'Former', 3: 'Current' }),
  asbestos: yesNo(),
  cancer: yesNo(),
});

const exposedMan = (row: Row): boolean => row.sex === 1 && row.asbestos === 1;
const odds = (p: number, ...ratios: number[]): number => {
  const o = ratios.reduce((product, ratio) => product * ratio, p / (1 - p));
  return o / (1 + o);
};

describe('logistic model: the specified effect sizes are found again in the data', () => {
  it('logistic regression on the simulated records recovers the baseline and every odds ratio', () => {
    const spec: SimulationSpec = {
      variables: {
        cancer: {
          model: {
            type: 'logistic',
            baseline: 0.05,
            terms: [
              { variable: 'age', per: 10, center: 60, oddsRatio: 1.8 },
              { variable: 'smoking', level: 'Current', oddsRatio: 6 },
              { variable: 'smoking', level: 'Former', oddsRatio: 2.5 },
              { when: { sex: 'Male', asbestos: 1 }, oddsRatio: 2.5 },
            ],
          },
        },
      },
    };
    expectNoIssues(cohort, spec);
    const rows = draw(cohort, spec, N);
    expectValid(cohort, rows);
    const fit = logistic(
      rows.map((row) => [(num(row, 'age') - 60) / 10, row.smoking === 3 ? 1 : 0, row.smoking === 2 ? 1 : 0, exposedMan(row) ? 1 : 0]),
      column(rows, 'cancer'),
    );
    const specified: Array<[string, number]> = [
      ['log-odds in the reference group (baseline 0.05)', logit(0.05)],
      ['log odds ratio per 10 years of age (1.8)', Math.log(1.8)],
      ['log odds ratio of current smokers (6)', Math.log(6)],
      ['log odds ratio of former smokers (2.5)', Math.log(2.5)],
      ['log odds ratio of men exposed to asbestos (2.5)', Math.log(2.5)],
    ];
    specified.forEach(([what, value], j) => expectWithin(fit.coef[j]!, value, fit.se[j]!, what));
  });

  it('the baseline is the probability in the reference group and each odds ratio multiplies the odds', () => {
    const spec: SimulationSpec = {
      variables: {
        cancer: {
          model: {
            type: 'logistic',
            baseline: 0.2,
            terms: [
              { variable: 'smoking', level: 'Current', oddsRatio: 3 },
              { when: { sex: 'Male', asbestos: 1 }, oddsRatio: 2 },
            ],
          },
        },
      },
    };
    const rows = draw(cohort, spec, N);
    const event = (row: Row): boolean => row.cancer === 1;
    expectShare(rows.filter((row) => row.smoking !== 3 && !exposedMan(row)), event, 0.2, 'reference group');
    expectShare(rows.filter((row) => row.smoking === 3 && !exposedMan(row)), event, odds(0.2, 3), 'current smokers');
    expectShare(rows.filter((row) => row.smoking !== 3 && exposedMan(row)), event, odds(0.2, 2), 'men exposed to asbestos');
    expectShare(rows.filter((row) => row.smoking === 3 && exposedMan(row)), event, odds(0.2, 3, 2), 'current smokers who are men exposed to asbestos');
  });

  it('a `when` term applies only where the whole condition holds (men without asbestos and exposed women are reference)', () => {
    const spec: SimulationSpec = {
      variables: { cancer: { model: { type: 'logistic', baseline: 0.1, terms: [{ when: { sex: 'Male', asbestos: 1 }, oddsRatio: 4 }] } } },
    };
    const rows = draw(cohort, spec, N);
    const event = (row: Row): boolean => row.cancer === 1;
    expectShare(rows.filter((row) => row.sex === 1 && row.asbestos === 0), event, 0.1, 'men not exposed');
    expectShare(rows.filter((row) => row.sex === 2 && row.asbestos === 1), event, 0.1, 'exposed women');
    expectShare(rows.filter((row) => row.sex === 2 && row.asbestos === 0), event, 0.1, 'women not exposed');
    expectShare(rows.filter(exposedMan), event, odds(0.1, 4), 'exposed men');
  });

  it('a term with a list of levels is one indicator for any of them', () => {
    const spec: SimulationSpec = {
      variables: { cancer: { model: { type: 'logistic', baseline: 0.1, terms: [{ variable: 'smoking', level: ['Former', 3], oddsRatio: 3 }] } } },
    };
    const rows = draw(cohort, spec, N);
    const event = (row: Row): boolean => row.cancer === 1;
    expectShare(rows.filter((row) => row.smoking === 1), event, 0.1, 'never smokers');
    expectShare(rows.filter((row) => row.smoking === 2), event, odds(0.1, 3), 'former smokers');
    expectShare(rows.filter((row) => row.smoking === 3), event, odds(0.1, 3), 'current smokers');
  });

  it('`per` and `center`: the baseline describes a person at the centre, and the odds ratio is per so many units', () => {
    const spec: SimulationSpec = {
      variables: { cancer: { model: { type: 'logistic', baseline: 0.2, terms: [{ variable: 'age', per: 10, center: 60, oddsRatio: 2 }] } } },
    };
    const rows = draw(cohort, spec, 60_000);
    const event = (row: Row): boolean => row.cancer === 1;
    expectShare(rows.filter((row) => row.age === 60), event, 0.2, 'people aged 60 (the centre)');
    expectShare(rows.filter((row) => row.age === 70), event, odds(0.2, 2), 'people aged 70 (one step of 10 years)');
    expectShare(rows.filter((row) => row.age === 50), event, odds(0.2, 0.5), 'people aged 50');
    expectShare(rows.filter((row) => row.age === 65), event, odds(0.2, Math.SQRT2), 'people aged 65 (half a step)');
  });

  it('without `per` and `center` the odds ratio is per unit and the reference is zero', () => {
    const schema = table({ drinks: integer(0, 6), flushed: yesNo() });
    const spec: SimulationSpec = {
      variables: { flushed: { model: { type: 'logistic', baseline: 0.05, terms: [{ variable: 'drinks', oddsRatio: 1.5 }] } } },
    };
    const rows = draw(schema, spec, N);
    for (const drinks of [0, 2, 5]) {
      expectShare(rows.filter((row) => row.drinks === drinks), (row) => row.flushed === 1, odds(0.05, 1.5 ** drinks), `people with ${drinks} drinks`);
    }
  });

  it('`intercept` and `beta` say the same on the log-odds scale: identical data for the same seed', () => {
    const terms = (asRatio: boolean): NonNullable<SimulationSpec['variables']> => ({
      cancer: {
        model: {
          type: 'logistic',
          ...(asRatio ? { baseline: 0.2 } : { intercept: logit(0.2) }),
          terms: [
            asRatio ? { variable: 'age', per: 10, center: 60, oddsRatio: 1.5 } : { variable: 'age', per: 10, center: 60, beta: Math.log(1.5) },
            asRatio ? { variable: 'smoking', level: 3, oddsRatio: 4 } : { variable: 'smoking', level: 3, beta: Math.log(4) },
          ],
        },
      },
    });
    const withRatios = draw(cohort, { variables: terms(true) }, 5000, 99);
    const withBetas = draw(cohort, { variables: terms(false) }, 5000, 99);
    expect(withBetas).toEqual(withRatios);
  });
});

describe('logistic model: predictors of other kinds', () => {
  it('a predictor that is "not applicable", refused or left out counts as the reference group', () => {
    const schema = table(
      {
        smoker: yesNo(),
        cigarettes: integer(1, 60, NOT_APPLICABLE),
        income: measure(0, 500, REFUSED),
        waist: measure(50, 150),
        cough: yesNo(),
        insured: yesNo(),
        apnoea: yesNo(),
      },
      { optional: ['waist'], rules: skip('smoker', [0], [1], 'cigarettes') },
    );
    const spec: SimulationSpec = {
      variables: {
        cigarettes: { mean: 15, sd: 8 },
        income: { probabilities: { '-999': 0.3 }, mean: 60, sd: 20 },
        waist: { present: 0.5, mean: 95, sd: 12 },
        cough: { model: { type: 'logistic', baseline: 0.1, terms: [{ variable: 'cigarettes', per: 10, oddsRatio: 2 }] } },
        insured: { model: { type: 'logistic', baseline: 0.3, terms: [{ variable: 'income', per: 20, center: 60, oddsRatio: 2 }] } },
        apnoea: { model: { type: 'logistic', baseline: 0.2, terms: [{ variable: 'waist', per: 10, center: 95, oddsRatio: 1.8 }] } },
      },
    };
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);

    const never = rows.filter((row) => row.smoker === 0);
    expect(never.every((row) => row.cigarettes === NA)).toBe(true);
    expectShare(never, (row) => row.cough === 1, 0.1, 'cough among never-smokers (cigarettes not applicable)');
    expectShare(rows.filter((row) => row.income === RF), (row) => row.insured === 1, 0.3, 'insured among people who refused their income');
    expectShare(rows.filter((row) => row.waist === undefined), (row) => row.apnoea === 1, 0.2, 'apnoea among people without a waist measurement');

    // Where the predictor is a number, the term is at work.
    const smokers = rows.filter((row) => row.smoker === 1);
    const cough = logistic(smokers.map((row) => [num(row, 'cigarettes') / 10]), column(smokers, 'cough'));
    expectWithin(cough.coef[0]!, logit(0.1), cough.se[0]!, 'log-odds of cough at zero cigarettes');
    expectWithin(cough.coef[1]!, Math.log(2), cough.se[1]!, 'log odds ratio of cough per 10 cigarettes');
    const answered = rows.filter((row) => row.income !== RF);
    const insured = logistic(answered.map((row) => [(num(row, 'income') - 60) / 20]), column(answered, 'insured'));
    expectWithin(insured.coef[1]!, Math.log(2), insured.se[1]!, 'log odds ratio of being insured per 20 units of income');
    const measured = rows.filter((row) => row.waist !== undefined);
    const apnoea = logistic(measured.map((row) => [(num(row, 'waist') - 95) / 10]), column(measured, 'apnoea'));
    expectWithin(apnoea.coef[1]!, Math.log(1.8), apnoea.se[1]!, 'log odds ratio of apnoea per 10 cm of waist');
  });

  it('a date predictor: `per` in days and `center` as an ISO date', () => {
    const schema = table({
      enrolled: { type: 'string', pattern: '^201[0-2]-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' },
      online: yesNo(),
    });
    const spec: SimulationSpec = {
      variables: {
        enrolled: { dist: 'uniform', min: '2010-01-01', max: '2012-12-31' },
        online: { model: { type: 'logistic', baseline: 0.2, terms: [{ variable: 'enrolled', per: 365.25, center: '2011-07-01', oddsRatio: 1.6 }] } },
      },
    };
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    const centre = dayNumber('2011-07-01');
    const fit = logistic(rows.map((row) => [(dayNumber(row.enrolled) - centre) / 365.25]), column(rows, 'online'));
    expectWithin(fit.coef[0]!, logit(0.2), fit.se[0]!, 'log-odds for someone enrolled on 2011-07-01');
    expectWithin(fit.coef[1]!, Math.log(1.6), fit.se[1]!, 'log odds ratio per year of enrolment date');
  });

  it('a true/false predictor and a coded predictor read as a number (trend per level)', () => {
    const schema = table({ fasting: { type: 'boolean' }, dose: coded({ 0: 'None', 1: 'Low', 2: 'High' }), response: yesNo() });
    const spec: SimulationSpec = {
      variables: {
        response: {
          model: {
            type: 'logistic',
            baseline: 0.1,
            terms: [
              { variable: 'dose', oddsRatio: 1.8 },
              { variable: 'fasting', level: true, oddsRatio: 0.5 },
            ],
          },
        },
      },
    };
    const rows = draw(schema, spec, N);
    const fit = logistic(rows.map((row) => [num(row, 'dose'), row.fasting === true ? 1 : 0]), column(rows, 'response'));
    expectWithin(fit.coef[0]!, logit(0.1), fit.se[0]!, 'log-odds at dose "None", not fasting');
    expectWithin(fit.coef[1]!, Math.log(1.8), fit.se[1]!, 'log odds ratio per dose level');
    expectWithin(fit.coef[2]!, Math.log(0.5), fit.se[2]!, 'log odds ratio of fasting');
  });

  it('a latent predictor: the odds ratio per unit of an unobserved score is found again through its written copy', () => {
    const schema = table({ frailty_score: measure(-10, 10), fall: yesNo() });
    const spec: SimulationSpec = {
      latent: { frailty: { mean: 0, sd: 1 } },
      variables: {
        frailty_score: { decimals: 4, formula: 'frailty' },
        fall: { model: { type: 'logistic', baseline: 0.15, terms: [{ variable: 'frailty', oddsRatio: 2 }] } },
      },
    };
    const rows = draw(schema, spec, N);
    expect(Object.keys(rows[0]!)).toEqual(['frailty_score', 'fall']);
    const fit = logistic(rows.map((row) => [num(row, 'frailty_score')]), column(rows, 'fall'));
    expectWithin(fit.coef[0]!, logit(0.15), fit.se[0]!, 'log-odds of a fall at frailty 0');
    expectWithin(fit.coef[1]!, Math.log(2), fit.se[1]!, 'log odds ratio of a fall per unit of frailty');
  });
});

describe('logistic model: which level is the event, and what happens to the others', () => {
  const status = table({ exposed: yesNo(), status: coded({ 1: 'Never', 2: 'Former', 3: 'Current' }, REFUSED) });
  const model = { type: 'logistic', event: 'Current', baseline: 0.4, terms: [{ variable: 'exposed', level: 1, oddsRatio: 3 }] } as const;

  it('`event` names the modelled level; the other levels share the rest equally', () => {
    const rows = draw(status, { variables: { status: { model: { ...model, terms: [...model.terms] } } } }, N);
    expectValid(status, rows);
    const reference = rows.filter((row) => row.exposed === 0);
    expectShare(reference, (row) => row.status === 3, 0.4, 'current smokers in the reference group');
    expectShare(reference, (row) => row.status === 1, 0.3, 'never smokers in the reference group');
    expectShare(reference, (row) => row.status === 2, 0.3, 'former smokers in the reference group');
    expect(rows.some((row) => row.status === RF)).toBe(false);
    const exposed = rows.filter((row) => row.exposed === 1);
    const p = odds(0.4, 3);
    expectShare(exposed, (row) => row.status === 3, p, 'current smokers among the exposed');
    expectShare(exposed, (row) => row.status === 1, (1 - p) / 2, 'never smokers among the exposed');
  });

  it('with `probabilities` beside the model, the other levels share the rest in those proportions', () => {
    const spec: SimulationSpec = {
      variables: { status: { probabilities: { Never: 0.5, Former: 0.3, Current: 0.2 }, model: { ...model, terms: [...model.terms] } } },
    };
    const reference = draw(status, spec, N).filter((row) => row.exposed === 0);
    expectShare(reference, (row) => row.status === 3, 0.4, 'current smokers');
    expectShare(reference, (row) => row.status === 1, (0.6 * 0.5) / 0.8, 'never smokers');
    expectShare(reference, (row) => row.status === 2, (0.6 * 0.3) / 0.8, 'former smokers');
  });

  it('a special code listed in `probabilities` beside the model keeps its share whatever the terms say; the model decides among those who answered', () => {
    const spec: SimulationSpec = { variables: { status: { probabilities: { '-999': 0.1 }, model: { ...model, terms: [...model.terms] } } } };
    expectNoIssues(status, spec);
    const rows = draw(status, spec, N);
    expectValid(status, rows);
    for (const exposed of [0, 1]) {
      const group = rows.filter((row) => row.exposed === exposed);
      const who = exposed === 1 ? 'the exposed' : 'the reference group';
      // One in ten refuses, exposed or not.
      expectShare(group, (row) => row.status === RF, 0.1, `refused in ${who}`);
      // Among those who answered, the baseline and the odds ratio are those of the model.
      const answered = group.filter((row) => row.status !== RF);
      const p = exposed === 1 ? odds(0.4, 3) : 0.4;
      expectShare(answered, (row) => row.status === 3, p, `current smokers among those of ${who} who answered`);
      expectShare(answered, (row) => row.status === 1, (1 - p) / 2, `never smokers among those of ${who} who answered`);
      expectShare(answered, (row) => row.status === 2, (1 - p) / 2, `former smokers among those of ${who} who answered`);
    }
  });

  it('the same with `weights`: a code with weight 1 beside 9 for the rest is one record in ten', () => {
    const spec: SimulationSpec = { variables: { status: { weights: { '-999': 1, '*': 9 }, model: { ...model, terms: [...model.terms] } } } };
    expectNoIssues(status, spec);
    const rows = draw(status, spec, N);
    expectShare(rows, (row) => row.status === RF, 0.1, 'refused');
    const reference = rows.filter((row) => row.exposed === 0 && row.status !== RF);
    expectShare(reference, (row) => row.status === 3, 0.4, 'current smokers among those of the reference group who answered');
  });

  it('a variable whose only other levels are special codes has nobody left for "no event": that is an error', () => {
    const ticked = table({ exposed: yesNo(), ticked: { anyOf: [{ const: 1, title: 'Yes' }, REFUSED] } });
    const spec: SimulationSpec = { variables: { ticked: { probabilities: { '-999': 0.5 }, model: { type: 'logistic', baseline: 0.4 } } } };
    expectSpecError(ticked, spec, 'bad-model', 'variables.ticked.model');
  });

  it('by default the event is the level 1, the value true, or the level labelled "Yes"', () => {
    const schema = table({ zero_one: yesNo(), flag: { type: 'boolean' }, letter: coded({ N: 'No', Y: 'Yes' }) });
    const start = { type: 'logistic', baseline: 0.15 } as const;
    const spec: SimulationSpec = { variables: { zero_one: { model: start }, flag: { model: start }, letter: { model: start } } };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, 20_000);
    expectValid(schema, rows);
    expectShare(rows, (row) => row.zero_one === 1, 0.15, 'level 1 of a 0/1 variable');
    expectShare(rows, (row) => row.flag === true, 0.15, 'true of a true/false variable');
    expectShare(rows, (row) => row.letter === 'Y', 0.15, 'the level labelled "Yes"');
  });

  it('a 0/1 variable declared as a whole-number range gets the event with the specified probability', () => {
    // The same variable written as { enum: [0, 1] } or as two labelled constants behaves as specified.
    const schema = table({ exposed: yesNo(), as_range: { type: 'integer', minimum: 0, maximum: 1 }, as_enum: { enum: [0, 1] } });
    const model = { type: 'logistic', baseline: 0.15, terms: [{ variable: 'exposed', level: 1, oddsRatio: 3 }] } as const;
    const spec: SimulationSpec = { variables: { as_enum: { model: { ...model, terms: [...model.terms] } }, as_range: { model: { ...model, terms: [...model.terms] } } } };
    const reference = draw(schema, spec, 20_000).filter((row) => row.exposed === 0);
    expectShare(reference, (row) => row.as_enum === 1, 0.15, 'P(1) in the reference group, variable declared as enum [0, 1]');
    expectShare(reference, (row) => row.as_range === 1, 0.15, 'P(1) in the reference group, variable declared as integer 0..1');
  });

  it('an event inside a wider range of whole numbers: the other numbers of the range share what the event leaves', () => {
    // "No visit at all" modelled on a count from 0 to 4: the event is the number 0.
    const schema = table({ exposed: yesNo(), visits: { type: 'integer', minimum: 0, maximum: 4 } });
    const spec: SimulationSpec = {
      variables: { visits: { model: { type: 'logistic', event: 0, baseline: 0.6, terms: [{ variable: 'exposed', level: 1, oddsRatio: 0.5 }] } } },
    };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    const reference = rows.filter((row) => row.exposed === 0);
    expectShare(reference, (row) => row.visits === 0, 0.6, 'no visit in the reference group');
    for (const visits of [1, 2, 3, 4]) expectShare(reference, (row) => row.visits === visits, 0.1, `${visits} visits in the reference group`);
    expectShare(rows.filter((row) => row.exposed === 1), (row) => row.visits === 0, odds(0.6, 0.5), 'no visit among the exposed');
  });

  it('with a distribution beside the model, the other numbers follow it: a hurdle model for a count with many zeros', () => {
    // P(no drink) comes from the model alone; those who drink follow the Poisson distribution without its zero.
    const schema = table({ exposed: yesNo(), drinks: { type: 'integer', minimum: 0, maximum: 100 } });
    const spec: SimulationSpec = {
      variables: { drinks: { dist: 'poisson', mean: 3, model: { type: 'logistic', event: 0, baseline: 0.5, terms: [{ variable: 'exposed', level: 1, oddsRatio: 0.25 }] } } },
    };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    expectShare(rows.filter((row) => row.exposed === 0), (row) => row.drinks === 0, 0.5, 'no drink in the reference group');
    expectShare(rows.filter((row) => row.exposed === 1), (row) => row.drinks === 0, odds(0.5, 0.25), 'no drink among the exposed');
    const drinking = column(rows, 'drinks').filter((count) => count > 0);
    // Zero-truncated Poisson(3): mean 3 / (1 − e⁻³), variance mean × (1 + 3 − mean).
    const truncatedMean = 3 / (1 - Math.exp(-3));
    expectWithin(mean(drinking), truncatedMean, Math.sqrt((truncatedMean * (4 - truncatedMean)) / drinking.length), 'mean number of drinks of those who drink');
  });
});

describe('logistic model: an effect size named for another kind of model', () => {
  it('a hazard ratio in a logistic model is read as an odds ratio, with a warning', () => {
    const spec: SimulationSpec = {
      variables: { cancer: { model: { type: 'logistic', baseline: 0.1, terms: [{ variable: 'asbestos', level: 1, hazardRatio: 3 }] } } },
    };
    const warning = expectSpecWarning(cohort, spec, 'effect-scale', 'variables.cancer.model.terms[0]');
    expect(warning.message).toMatch(/hazardRatio|hazard/i);
    const rows = draw(cohort, spec, N);
    expectShare(rows.filter((row) => row.asbestos === 0), (row) => row.cancer === 1, 0.1, 'reference group');
    expectShare(rows.filter((row) => row.asbestos === 1), (row) => row.cancer === 1, expit(logit(0.1) + Math.log(3)), 'exposed group');
  });
});
