/**
 * Asking for the overall figure: `prevalence` (logistic) and `mean` (linear and count models).
 *
 * The contract (docs/specification.md, "Asking for the overall figure"): the intercept is found
 * on a pilot sample (4,000 records by default) from the linear predictors of the records to
 * which the question applies, so that the overall figure comes out; the effect sizes stay
 * exactly as given; models that depend on one another are fitted in the order they are drawn.
 *
 * Standard errors: the overall figure in n simulated records differs from the target by the
 * sampling error of the data, Var(Y) / n, plus the error of the pilot that fixed the intercept,
 * Var(E[Y | predictors]) / pilot size (delta method). The second part is estimated from the
 * fitted model.
 */
import { describe, expect, it } from 'vitest';
import {
  NA,
  NOT_APPLICABLE,
  REFUSED,
  RF,
  check,
  clusterMean,
  coded,
  column,
  documents,
  draw,
  entries,
  expectNoIssues,
  expectSpecError,
  expectSpecWarning,
  expectValid,
  expectWithin,
  expit,
  integer,
  linearPredictor,
  list,
  logistic,
  mean,
  measure,
  num,
  ols,
  poissonRegression,
  share,
  skip,
  table,
  variance,
  yesNo,
} from './helpers.js';
import type { Row, SimulationSpec } from './helpers.js';

const N = 60_000;
const PILOT = 4000;

const cohort = table({
  age: integer(30, 79),
  sex: coded({ 1: 'Male', 2: 'Female' }),
  hypertension: yesNo(),
  diabetes: yesNo(),
  bmi: measure(0, 200),
  crp: measure(0, 1000),
  visits: integer(0, 1000),
});

const age = { mean: 55, sd: 12 };
const ageAndSex = (row: Row): number[] => [(num(row, 'age') - 55) / 10, row.sex === 1 ? 1 : 0];

/** Standard error of an overall figure whose intercept was fitted on a pilot sample. */
const withPilot = (varianceOfOutcome: number, n: number, varianceOfExpectation: number, pilot: number): number =>
  Math.sqrt(varianceOfOutcome / n + varianceOfExpectation / pilot);

describe('prevalence: the overall probability of a logistic model', () => {
  const spec: SimulationSpec = {
    variables: {
      age,
      hypertension: {
        model: {
          type: 'logistic',
          prevalence: 0.3,
          terms: [
            { variable: 'age', per: 10, center: 55, oddsRatio: 1.7 },
            { variable: 'sex', level: 'Male', oddsRatio: 1.5 },
          ],
        },
      },
    },
  };

  it('the population has the prevalence asked for, and the odds ratios stay as given', () => {
    expectNoIssues(cohort, spec);
    const rows = draw(cohort, spec, N);
    expectValid(cohort, rows);
    const predictors = rows.map(ageAndSex);
    const fit = logistic(predictors, column(rows, 'hypertension'));
    expectWithin(fit.coef[1]!, Math.log(1.7), fit.se[1]!, 'log odds ratio per 10 years (1.7)');
    expectWithin(fit.coef[2]!, Math.log(1.5), fit.se[2]!, 'log odds ratio for men (1.5)');
    const fitted = linearPredictor(fit, predictors).map(expit);
    expectWithin(mean(column(rows, 'hypertension')), 0.3, withPilot(0.3 * 0.7, N, variance(fitted), PILOT), 'overall prevalence (0.3)');
  });

  it('the check report shows the figure asked for next to the one that came out', () => {
    const report = check({ schemas: documents(cohort), spec, records: 4000, seed: 3 });
    const calibrated = report.variables.find((variable) => variable.path === 'hypertension')?.calibrated;
    expect(calibrated?.target).toBe(0.3);
    expectWithin(calibrated!.simulated, 0.3, Math.sqrt(0.3 * 0.7 * (1 / 4000 + 1 / PILOT)), 'prevalence in the check report');
  });

  it('models that depend on one another are fitted in the order they are drawn: each has its own prevalence', () => {
    const chained: SimulationSpec = {
      variables: {
        ...spec.variables,
        diabetes: {
          model: {
            type: 'logistic',
            prevalence: 0.1,
            terms: [
              { variable: 'hypertension', level: 1, oddsRatio: 2.5 },
              { variable: 'age', per: 10, center: 55, oddsRatio: 1.4 },
            ],
          },
        },
      },
    };
    expectNoIssues(cohort, chained);
    const rows = draw(cohort, chained, N);
    const predictors = rows.map((row) => [num(row, 'hypertension'), (num(row, 'age') - 55) / 10]);
    const fit = logistic(predictors, column(rows, 'diabetes'));
    expectWithin(fit.coef[1]!, Math.log(2.5), fit.se[1]!, 'log odds ratio of diabetes with hypertension (2.5)');
    expectWithin(fit.coef[2]!, Math.log(1.4), fit.se[2]!, 'log odds ratio of diabetes per 10 years (1.4)');
    const fitted = linearPredictor(fit, predictors).map(expit);
    expectWithin(mean(column(rows, 'diabetes')), 0.1, withPilot(0.1 * 0.9, N, variance(fitted), PILOT), 'prevalence of diabetes (0.1)');
    const first = logistic(rows.map(ageAndSex), column(rows, 'hypertension'));
    const firstFitted = linearPredictor(first, rows.map(ageAndSex)).map(expit);
    expectWithin(mean(column(rows, 'hypertension')), 0.3, withPilot(0.3 * 0.7, N, variance(firstFitted), PILOT), 'prevalence of hypertension (0.3)');
  });

  describe('with a special code given a probability beside the model', () => {
    // 30% refuse. The prevalence is a probability among those who answered.
    const schema = table({ age: integer(18, 90), smoker: yesNo(REFUSED) });
    const refusing: SimulationSpec = {
      variables: {
        age,
        smoker: {
          probabilities: { '-999': 0.3 },
          model: { type: 'logistic', prevalence: 0.3, terms: [{ variable: 'age', per: 10, center: 55, oddsRatio: 3 }] },
        },
      },
    };
    const pilot = 40_000;
    const decades = (row: Row): number[] => [(num(row, 'age') - 55) / 10];

    it('the prevalence is the share among those who answered, and the odds ratio holds among them', () => {
      expectNoIssues(schema, refusing);
      const rows = draw(schema, refusing, N, 20240611, { calibrationRecords: pilot });
      expectValid(schema, rows);
      const answered = rows.filter((row) => row.smoker !== RF);
      const predictors = answered.map(decades);
      const fit = logistic(predictors, column(answered, 'smoker'));
      expectWithin(fit.coef[1]!, Math.log(3), fit.se[1]!, 'log odds ratio of smoking per 10 years among those who answered (3)');
      const fitted = linearPredictor(fit, predictors).map(expit);
      const amongAnswered = mean(column(answered, 'smoker'));
      const amongAll = share(rows, (row) => row.smoker === 1).p;
      expectWithin(
        amongAnswered,
        0.3,
        withPilot(0.3 * 0.7, answered.length, variance(fitted), pilot * 0.7),
        `prevalence among those who answered (0.3; among all records, the refusals included, it is ${amongAll.toFixed(3)})`,
      );
    });

    it('the code keeps its own share of the records, whatever the predictors of the model', () => {
      const rows = draw(schema, refusing, N, 20240611, { calibrationRecords: pilot });
      const refused = rows.map((row) => (row.smoker === RF ? 1 : 0));
      expectWithin(mean(refused), 0.3, Math.sqrt((0.3 * 0.7) / N), 'share who refused (0.3)');
      const fit = logistic(rows.map(decades), refused);
      expectWithin(fit.coef[1]!, 0, fit.se[1]!, 'log odds ratio of refusing per 10 years of age (none: 0)');
    });

    it('the check report compares on the same basis: the figure that came out is the share among those who answered', () => {
      const records = 20_000;
      const report = check({ schemas: documents(schema), spec: refusing, records, seed: 5, calibrationRecords: pilot });
      const smoker = report.variables.find((variable) => variable.path === 'smoker')!;
      expect(smoker.calibrated?.target).toBe(0.3);
      expectWithin(smoker.calibrated!.simulated, 0.3, Math.sqrt(0.3 * 0.7 * (1 / (records * 0.7) + 1 / (pilot * 0.7))), 'prevalence in the check report');
      // No remark that the model missed its figure.
      expect(smoker.flags.map((flag) => flag.message)).toEqual([]);
    });
  });
});

describe('mean: the overall mean of linear and count models', () => {
  it('linear: the population has the mean asked for, and the slopes stay as given', () => {
    const spec: SimulationSpec = {
      variables: {
        age,
        bmi: {
          decimals: 3,
          model: {
            type: 'linear',
            mean: 27,
            sd: 4,
            terms: [
              { variable: 'age', per: 10, center: 55, beta: 0.8 },
              { variable: 'sex', level: 'Male', beta: 1.5 },
            ],
          },
        },
      },
    };
    expectNoIssues(cohort, spec);
    const rows = draw(cohort, spec, N);
    expectValid(cohort, rows);
    const predictors = rows.map(ageAndSex);
    const bmi = column(rows, 'bmi');
    const fit = ols(predictors, bmi);
    expectWithin(fit.coef[1]!, 0.8, fit.se[1]!, 'slope per 10 years (0.8)');
    expectWithin(fit.coef[2]!, 1.5, fit.se[2]!, 'difference for men (1.5)');
    expectWithin(fit.sigma!, 4, 4 / Math.sqrt(2 * N), 'residual standard deviation (4)');
    expectWithin(mean(bmi), 27, withPilot(variance(bmi), N, variance(linearPredictor(fit, predictors)), PILOT), 'overall mean (27)');
  });

  it('log link: `mean` is the arithmetic mean of Y (not its median), and the ratios stay as given', () => {
    const spec: SimulationSpec = {
      variables: {
        age,
        crp: {
          decimals: 6,
          model: {
            type: 'linear',
            link: 'log',
            mean: 3,
            sd: 0.5,
            terms: [
              { variable: 'sex', level: 'Male', ratio: 1.4 },
              { variable: 'age', per: 10, center: 55, ratio: 1.15 },
            ],
          },
        },
      },
    };
    expectNoIssues(cohort, spec);
    const rows = draw(cohort, spec, N);
    const predictors = rows.map((row) => [row.sex === 1 ? 1 : 0, (num(row, 'age') - 55) / 10]);
    const crp = column(rows, 'crp');
    const fit = ols(predictors, crp.map(Math.log));
    expectWithin(fit.coef[1]!, Math.log(1.4), fit.se[1]!, 'log ratio for men (1.4)');
    expectWithin(fit.coef[2]!, Math.log(1.15), fit.se[2]!, 'log ratio per 10 years (1.15)');
    expectWithin(fit.sigma!, 0.5, 0.5 / Math.sqrt(2 * N), 'standard deviation of log Y (0.5)');
    const expectation = linearPredictor(fit, predictors).map((eta) => Math.exp(eta + 0.5 ** 2 / 2));
    expectWithin(mean(crp), 3, withPilot(variance(crp), N, variance(expectation), PILOT), 'overall mean (3)');
  });

  it('Poisson: the population has the mean count asked for, and the rate ratios stay as given', () => {
    const spec: SimulationSpec = {
      variables: {
        age,
        visits: {
          model: {
            type: 'poisson',
            mean: 2.5,
            terms: [
              { variable: 'age', per: 10, center: 55, rateRatio: 1.3 },
              { variable: 'sex', level: 'Male', rateRatio: 1.5 },
            ],
          },
        },
      },
    };
    expectNoIssues(cohort, spec);
    const rows = draw(cohort, spec, N);
    const predictors = rows.map(ageAndSex);
    const visits = column(rows, 'visits');
    const fit = poissonRegression(predictors, visits);
    expectWithin(fit.coef[1]!, Math.log(1.3), fit.se[1]!, 'log rate ratio per 10 years (1.3)');
    expectWithin(fit.coef[2]!, Math.log(1.5), fit.se[2]!, 'log rate ratio for men (1.5)');
    const expectation = linearPredictor(fit, predictors).map(Math.exp);
    expectWithin(mean(visits), 2.5, withPilot(variance(visits), N, variance(expectation), PILOT), 'overall mean count (2.5)');
  });

  it('negative binomial: the population has the mean count asked for, with the variance its dispersion implies', () => {
    const spec: SimulationSpec = {
      variables: { visits: { model: { type: 'negbinomial', mean: 2.5, dispersion: 1.5, terms: [{ variable: 'sex', level: 'Male', rateRatio: 2 }] } } },
    };
    expectNoIssues(cohort, spec);
    const rows = draw(cohort, spec, N);
    const visits = column(rows, 'visits');
    const men = column(rows.filter((row) => row.sex === 1), 'visits');
    const women = column(rows.filter((row) => row.sex === 2), 'visits');
    const [meanOfMen, meanOfWomen] = [mean(men), mean(women)];
    const groupMeans = rows.map((row) => (row.sex === 1 ? meanOfMen : meanOfWomen));
    expectWithin(mean(visits), 2.5, withPilot(variance(visits), N, variance(groupMeans), PILOT), 'overall mean count (2.5)');
    const seOfLogRatio = Math.sqrt(variance(men) / men.length / meanOfMen ** 2 + variance(women) / women.length / meanOfWomen ** 2);
    expectWithin(Math.log(meanOfMen / meanOfWomen), Math.log(2), seOfLogRatio, 'log rate ratio for men (2)');
    // Half men, half women: the women's mean is 2.5 / 1.5 and its variance mean + mean² / 1.5.
    const m = 2.5 / 1.5;
    expect(Math.abs(variance(women) - (m + m ** 2 / 1.5)) / (m + m ** 2 / 1.5)).toBeLessThan(0.1);
  });

  describe('with a special code given a probability beside the model', () => {
    const schema = table({
      age: integer(30, 79),
      sex: coded({ 1: 'Male', 2: 'Female' }),
      weight: measure(0, 500, REFUSED),
      drinks: integer(0, 1000, REFUSED),
    });
    const spec: SimulationSpec = {
      variables: {
        age,
        weight: {
          decimals: 3,
          probabilities: { '-999': 0.2 },
          model: {
            type: 'linear',
            mean: 80,
            sd: 10,
            terms: [
              { variable: 'age', per: 10, center: 55, beta: -2 },
              { variable: 'sex', level: 'Male', beta: 12 },
            ],
          },
        },
        drinks: {
          probabilities: { '-999': 0.25 },
          model: {
            type: 'poisson',
            mean: 6,
            terms: [
              { variable: 'age', per: 10, center: 55, rateRatio: 0.8 },
              { variable: 'sex', level: 'Male', rateRatio: 2 },
            ],
          },
        },
      },
    };
    const simulate = (): Row[] => {
      const rows = draw(schema, spec, N);
      expectValid(schema, rows);
      return rows;
    };
    /** The code is held by the share of records asked for, men and women, young and old alike. */
    const expectUnrelated = (rows: Row[], variable: string, expected: number): void => {
      const refused = rows.map((row) => (row[variable] === RF ? 1 : 0));
      expectWithin(mean(refused), expected, Math.sqrt((expected * (1 - expected)) / rows.length), `share of ${variable} refused (${expected})`);
      const fit = logistic(rows.map(ageAndSex), refused);
      expectWithin(fit.coef[1]!, 0, fit.se[1]!, `log odds ratio of a refused ${variable} per 10 years (none: 0)`);
      expectWithin(fit.coef[2]!, 0, fit.se[2]!, `log odds ratio of a refused ${variable} for men (none: 0)`);
    };

    it('linear: `mean` is the mean of those who hold a value, the slopes stay as given, and the code keeps its share', () => {
      expectNoIssues(schema, spec);
      const rows = simulate();
      expectUnrelated(rows, 'weight', 0.2);
      const weighed = rows.filter((row) => row.weight !== RF);
      const predictors = weighed.map(ageAndSex);
      const weight = column(weighed, 'weight');
      const fit = ols(predictors, weight);
      expectWithin(fit.coef[1]!, -2, fit.se[1]!, 'slope per 10 years (-2)');
      expectWithin(fit.coef[2]!, 12, fit.se[2]!, 'difference for men (12)');
      expectWithin(mean(weight), 80, withPilot(variance(weight), weighed.length, variance(linearPredictor(fit, predictors)), PILOT * 0.8), 'mean weight of those weighed (80)');
    });

    it('Poisson: `mean` is the mean count of those who hold a value, the rate ratios stay as given, and the code keeps its share', () => {
      const rows = simulate();
      expectUnrelated(rows, 'drinks', 0.25);
      const answered = rows.filter((row) => row.drinks !== RF);
      const predictors = answered.map(ageAndSex);
      const drinks = column(answered, 'drinks');
      const fit = poissonRegression(predictors, drinks);
      expectWithin(fit.coef[1]!, Math.log(0.8), fit.se[1]!, 'log rate ratio per 10 years (0.8)');
      expectWithin(fit.coef[2]!, Math.log(2), fit.se[2]!, 'log rate ratio for men (2)');
      const expectation = linearPredictor(fit, predictors).map(Math.exp);
      expectWithin(mean(drinks), 6, withPilot(variance(drinks), answered.length, variance(expectation), PILOT * 0.75), 'mean number of drinks of those who answered (6)');
    });
  });

  describe('with a number given a share of its own beside the model (four in ten drink nothing)', () => {
    // The zeros are answers like any other: the overall mean is the mean of the column, zeros included.
    const schema = table({ sex: coded({ 1: 'Male', 2: 'Female' }), drinks: integer(0, 1000) });
    const spec: SimulationSpec = {
      variables: { drinks: { probabilities: { 0: 0.4 }, model: { type: 'poisson', mean: 12, terms: [{ variable: 'sex', level: 'Male', rateRatio: 2 }] } } },
    };

    it('`mean` is the mean of all the answers, the rate ratio holds among the others, and the share of zeros stays as given', () => {
      expectNoIssues(schema, spec);
      const rows = draw(schema, spec, N);
      expectValid(schema, rows);
      const men = rows.filter((row) => row.sex === 1);
      const women = rows.filter((row) => row.sex === 2);
      for (const [group, who] of [[men, 'men'], [women, 'women']] as const) {
        const zeros = share(group, (row) => row.drinks === 0);
        expectWithin(zeros.p, 0.4, Math.sqrt((0.4 * 0.6) / zeros.n), `share of ${who} who drink nothing (0.4)`);
      }
      const drinks = column(rows, 'drinks');
      const [meanOfMen, meanOfWomen] = [mean(column(men, 'drinks')), mean(column(women, 'drinks'))];
      const groupMeans = rows.map((row) => (row.sex === 1 ? meanOfMen : meanOfWomen));
      expectWithin(mean(drinks), 12, withPilot(variance(drinks), N, variance(groupMeans), PILOT), 'mean number of drinks, those who drink nothing included (12)');
      const drinking = (group: Row[]): number[] => column(group, 'drinks').filter((count) => count > 0);
      const [m, w] = [drinking(men), drinking(women)];
      const seOfLogRatio = Math.sqrt(variance(m) / m.length / mean(m) ** 2 + variance(w) / w.length / mean(w) ** 2);
      expectWithin(Math.log(mean(m) / mean(w)), Math.log(2), seOfLogRatio, 'log rate ratio for men among those who drink (2)');
    });

    it('the check report finds the mean it was asked for, with no remark', () => {
      const report = check({ schemas: documents(schema), spec, records: 20_000, seed: 5 });
      const drinks = report.variables.find((variable) => variable.path === 'drinks')!;
      expect(drinks.calibrated?.target).toBe(12);
      expect(Math.abs(drinks.calibrated!.simulated - 12)).toBeLessThan(0.6);
      expect(drinks.flags.map((flag) => flag.message)).toEqual([]);
    });

    it('an overall mean that the fixed numbers alone exceed cannot be reached: an error', () => {
      const topCoded = table({ nights: { anyOf: [{ type: 'integer', minimum: 0, maximum: 30 }, { const: 99, title: '31 or more' }] } });
      const impossible: SimulationSpec = { variables: { nights: { probabilities: { 99: 0.5 }, model: { type: 'poisson', mean: 20 } } } };
      expectSpecError(topCoded, impossible, 'bad-model', 'variables.nights.model');
    });
  });
});

describe('an overall figure behind a skip rule holds among the records the question applies to', () => {
  const smoking = table(
    {
      age: integer(30, 79),
      sex: coded({ 1: 'Male', 2: 'Female' }),
      ever_smoked: yesNo(),
      quit: yesNo(NOT_APPLICABLE),
      cigarettes: integer(1, 200, NOT_APPLICABLE),
    },
    { rules: [...skip('ever_smoked', [0], [1], 'quit'), ...skip('ever_smoked', [0], [1], 'cigarettes')] },
  );
  const pilot = 20_000;
  // Men smoke more often and quit less often: fitting the intercept on all records instead of
  // the ever-smokers would give a clearly lower share of quitters among them.
  const spec: SimulationSpec = {
    variables: {
      age,
      ever_smoked: {
        model: {
          type: 'logistic',
          baseline: 0.25,
          terms: [
            { variable: 'sex', level: 'Male', oddsRatio: 3 },
            { variable: 'age', per: 10, center: 55, oddsRatio: 1.4 },
          ],
        },
      },
      quit: {
        model: {
          type: 'logistic',
          prevalence: 0.6,
          terms: [
            { variable: 'sex', level: 'Male', oddsRatio: 0.4 },
            { variable: 'age', per: 10, center: 55, oddsRatio: 1.8 },
          ],
        },
      },
      cigarettes: { model: { type: 'poisson', mean: 14, terms: [{ variable: 'sex', level: 'Male', rateRatio: 1.5 }] } },
    },
  };
  const simulate = (): { never: Row[]; ever: Row[] } => {
    const rows = draw(smoking, spec, N, 20240611, { calibrationRecords: pilot });
    expectValid(smoking, rows);
    return { never: rows.filter((row) => row.ever_smoked === 0), ever: rows.filter((row) => row.ever_smoked === 1) };
  };

  it('a prevalence: the share among those asked, with the odds ratios as given; the others hold "not applicable"', () => {
    expectNoIssues(smoking, spec);
    const { never, ever } = simulate();
    expect(never.every((row) => row.quit === NA && row.cigarettes === NA)).toBe(true);
    expect(ever.some((row) => row.quit === NA || row.cigarettes === NA)).toBe(false);
    const predictors = ever.map((row) => [row.sex === 1 ? 1 : 0, (num(row, 'age') - 55) / 10]);
    const fit = logistic(predictors, column(ever, 'quit'));
    expectWithin(fit.coef[1]!, Math.log(0.4), fit.se[1]!, 'log odds ratio of quitting for men (0.4)');
    expectWithin(fit.coef[2]!, Math.log(1.8), fit.se[2]!, 'log odds ratio of quitting per 10 years (1.8)');
    const fitted = linearPredictor(fit, predictors).map(expit);
    const pilotAsked = (pilot * ever.length) / N;
    expectWithin(mean(column(ever, 'quit')), 0.6, withPilot(0.6 * 0.4, ever.length, variance(fitted), pilotAsked), 'share of quitters among ever-smokers (0.6)');
  });

  it('a mean count: the mean among those asked', () => {
    const { ever } = simulate();
    const cigarettes = column(ever, 'cigarettes');
    const men = column(ever.filter((row) => row.sex === 1), 'cigarettes');
    const women = column(ever.filter((row) => row.sex === 2), 'cigarettes');
    const [meanOfMen, meanOfWomen] = [mean(men), mean(women)];
    const groupMeans = ever.map((row) => (row.sex === 1 ? meanOfMen : meanOfWomen));
    const pilotAsked = (pilot * ever.length) / N;
    expectWithin(mean(cigarettes), 14, withPilot(variance(cigarettes), ever.length, variance(groupMeans), pilotAsked), 'mean number of cigarettes among ever-smokers (14)');
  });

  it('when hardly any pilot record is asked the question, a warning says the figure was not fitted (calibration-skipped)', () => {
    const rare: SimulationSpec = {
      variables: { ever_smoked: { probabilities: { 1: 0.001, 0: 0.999 } }, quit: { model: { type: 'logistic', prevalence: 0.6 } } },
    };
    expectSpecWarning(smoking, rare, 'calibration-skipped', 'variables.quit');
  });
});

describe('an overall figure for a field of list entries', () => {
  it('the share over all entries is the prevalence asked for, with a person-level odds ratio as given', () => {
    const schema = table({
      age: integer(30, 79),
      visits: list({ number: { type: 'integer', minimum: 1, maximum: 4, 'x-role': 'entity key' }, attended: yesNo() }, { minItems: 1, maxItems: 4 }),
    });
    const spec: SimulationSpec = {
      variables: {
        age,
        'visits[].attended': { model: { type: 'logistic', prevalence: 0.8, terms: [{ variable: 'age', per: 10, center: 55, oddsRatio: 1.5 }] } },
      },
    };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, 20_000);
    expectValid(schema, rows);
    const overall = clusterMean(rows.map((row) => (row.visits as Row[]).map((visit) => num(visit, 'attended'))));
    // The pilot holds at least 4,000 entries; Var(p_i) ≤ p (1 − p).
    expectWithin(overall.estimate, 0.8, Math.sqrt(overall.se ** 2 + (0.8 * 0.2) / PILOT), 'share of attended visits (0.8)');
    const all = entries(rows, 'visits');
    const fit = logistic(all.map(({ parent }) => [(num(parent, 'age') - 55) / 10]), all.map(({ entry }) => num(entry, 'attended')));
    expectWithin(fit.coef[1]!, Math.log(1.5), fit.se[1]!, 'log odds ratio of attending per 10 years of age (1.5)');
  });
});
