/**
 * Missing-data mechanisms (docs/specification.md, "missing: missing data").
 *
 * Missing values are produced in a second step: the complete data are simulated first, then
 * some values are replaced by a missing code. So simulating twice with the same seed, once with
 * and once without the `missing` section, gives the reported value and the true value of every
 * cell, and the mechanism can be estimated exactly as specified:
 *
 *   MCAR  the same chance for everyone
 *   MAR   the chance depends on other variables (`cases`, or a logistic `model`)
 *   MNAR  the chance depends on the value itself; the true value is used
 */
import { describe, expect, it } from 'vitest';
import {
  DK,
  DONT_KNOW,
  NOT_RECORDED,
  NR,
  REFUSED,
  RF,
  coded,
  column,
  correlation,
  draw,
  errorsOf,
  expectMean,
  expectNoIssues,
  expectShare,
  expectSpecError,
  expectValid,
  expectWithin,
  faulty,
  integer,
  logistic,
  logit,
  mean,
  measure,
  num,
  reportedAndComplete,
  sd,
  table,
  thrownBy,
  yesNo,
} from './helpers.js';
import type { Issue, Row, SimulationSpec } from './helpers.js';

const N = 40_000;

const survey = table({
  age: integer(18, 90),
  education: coded({ 1: 'Primary', 2: 'Secondary', 3: 'Tertiary' }, REFUSED),
  mode: coded({ 1: 'Paper', 2: 'Online' }),
  income: measure(0, 500, REFUSED),
  waist: measure(40, 200, NOT_RECORDED),
  alcohol: integer(0, 200, REFUSED, DONT_KNOW),
  pulse: integer(30, 200, NOT_RECORDED),
  outcome: yesNo(),
});

const variables: NonNullable<SimulationSpec['variables']> = {
  age: { mean: 55, sd: 12 },
  income: { mean: 60, sd: 20, decimals: 2 },
  waist: { mean: 95, sd: 12 },
  alcohol: { dist: 'negbinomial', mean: 12, size: 2 },
  pulse: { mean: 70, sd: 10 },
  outcome: {
    model: {
      type: 'logistic',
      baseline: 0.2,
      terms: [
        { variable: 'income', per: 20, center: 60, oddsRatio: 0.6 },
        { variable: 'education', level: 'Tertiary', oddsRatio: 0.5 },
      ],
    },
  },
};

const names = ['age', 'education', 'mode', 'income', 'waist', 'alcohol', 'pulse', 'outcome'];
const isMissing = (row: Row, name: string): boolean => row[name] === RF || row[name] === DK || row[name] === NR;

describe('nothing is missing unless you ask, and the complete data stay what they are', () => {
  it('without a `missing` section no value is a missing code', () => {
    const rows = draw(survey, { variables }, 5000);
    expectValid(survey, rows);
    expect(rows.some((row) => names.some((name) => isMissing(row, name)))).toBe(false);
  });

  it('every value that is not missing is the value of the complete data (same seed, no `missing`)', () => {
    const spec: SimulationSpec = { variables, missing: { rate: 0.2 } };
    const pairs = reportedAndComplete(survey, spec, 5000);
    expectValid(survey, pairs.map((pair) => pair.reported));
    let changed = 0;
    let missing = 0;
    for (const { reported, complete } of pairs) {
      for (const name of names) {
        if (isMissing(reported, name)) missing++;
        else if (reported[name] !== complete[name]) changed++;
      }
    }
    expect(missing).toBeGreaterThan(4000);
    expect(changed).toBe(0);
  });

  it('models elsewhere see the complete data: an outcome depends on the true income even where the income is reported missing', () => {
    const spec: SimulationSpec = { variables, missing: { variables: { income: 0.5 } } };
    const pairs = reportedAndComplete(survey, spec, N);
    expect(pairs.every((pair) => pair.reported.outcome === pair.complete.outcome)).toBe(true);
    const hidden = pairs.filter((pair) => pair.reported.income === RF);
    const fit = logistic(
      hidden.map((pair) => [(num(pair.complete, 'income') - 60) / 20, pair.complete.education === 3 ? 1 : 0]),
      hidden.map((pair) => num(pair.reported, 'outcome')),
    );
    expectWithin(fit.coef[0]!, logit(0.2), fit.se[0]!, 'log-odds of the outcome in the reference group, income unreported');
    expectWithin(fit.coef[1]!, Math.log(0.6), fit.se[1]!, 'log odds ratio per 20 units of the true income, income unreported');
  });
});

describe('missing completely at random', () => {
  const spec: SimulationSpec = { variables, missing: { variables: { pulse: 0.04, income: { rate: 0.1 } } } };

  it('a number, or `rate`, is the share of values that go missing', () => {
    expectNoIssues(survey, spec);
    const rows = draw(survey, spec, N);
    expectValid(survey, rows);
    expectShare(rows, (row) => row.pulse === NR, 0.04, 'pulse not recorded');
    expectShare(rows, (row) => row.income === RF, 0.1, 'income refused');
    for (const name of ['age', 'education', 'mode', 'waist', 'alcohol', 'outcome']) {
      expect(rows.some((row) => isMissing(row, name)), `${name} was not asked to be missing`).toBe(false);
    }
  });

  it('the chance is the same for everyone: unrelated to the value itself, to other variables and to other missing values', () => {
    const pairs = reportedAndComplete(survey, spec, N);
    const mask = pairs.map((pair) => (pair.reported.income === RF ? 1 : 0));
    const fit = logistic(
      pairs.map((pair) => [(num(pair.complete, 'income') - 60) / 20, (num(pair.complete, 'age') - 55) / 10, pair.complete.mode === 2 ? 1 : 0]),
      mask,
    );
    expectWithin(fit.coef[0]!, logit(0.1), fit.se[0]!, 'log-odds of a missing income');
    expectWithin(fit.coef[1]!, 0, fit.se[1]!, 'dependence on the true income');
    expectWithin(fit.coef[2]!, 0, fit.se[2]!, 'dependence on age');
    expectWithin(fit.coef[3]!, 0, fit.se[3]!, 'dependence on the questionnaire mode');
    const other = pairs.map((pair) => (pair.reported.pulse === NR ? 1 : 0));
    expectWithin(correlation(mask, other), 0, 1 / Math.sqrt(N), 'correlation of the two missingness indicators');
  });
});

describe('the general rate', () => {
  it('applies to every variable that can hold a missing value, except those listed; entries under `variables` take precedence', () => {
    const spec: SimulationSpec = { variables, missing: { rate: 0.05, except: ['waist'], variables: { pulse: 0.3, alcohol: 0 } } };
    expectNoIssues(survey, spec);
    const rows = draw(survey, spec, N);
    expectValid(survey, rows);
    expectShare(rows, (row) => row.education === RF, 0.05, 'education at the general rate');
    expectShare(rows, (row) => row.income === RF, 0.05, 'income at the general rate');
    expectShare(rows, (row) => row.pulse === NR, 0.3, 'pulse at its own rate');
    expect(rows.some((row) => isMissing(row, 'waist')), 'waist is excepted').toBe(false);
    expect(rows.some((row) => isMissing(row, 'alcohol')), 'alcohol has its own rate of 0').toBe(false);
    // age, mode and outcome have no missing code and are required: they cannot be missing.
    expect(rows.every((row) => Number.isInteger(row.age) && (row.mode === 1 || row.mode === 2) && (row.outcome === 0 || row.outcome === 1))).toBe(true);
  });
});

describe('missing at random', () => {
  it('`cases`: the first case that holds gives the rate, `rate` is the rate otherwise', () => {
    const spec: SimulationSpec = {
      variables,
      missing: {
        variables: {
          income: {
            rate: 0.05,
            cases: [
              { when: { education: 'Primary' }, rate: 0.4 },
              { when: { age: { min: 70 } }, rate: 0.2 },
            ],
          },
        },
      },
    };
    expectNoIssues(survey, spec);
    const rows = draw(survey, spec, N);
    expectValid(survey, rows);
    const refused = (row: Row): boolean => row.income === RF;
    const old = (row: Row): boolean => num(row, 'age') >= 70;
    expectShare(rows.filter((row) => row.education === 1 && !old(row)), refused, 0.4, 'primary education, under 70');
    expectShare(rows.filter((row) => row.education === 1 && old(row)), refused, 0.4, 'primary education, 70 or older (the first case wins)');
    expectShare(rows.filter((row) => row.education !== 1 && old(row)), refused, 0.2, 'other education, 70 or older');
    expectShare(rows.filter((row) => row.education !== 1 && !old(row)), refused, 0.05, 'everyone else');
  });

  it('a condition reads the true value of a variable that is itself reported missing', () => {
    const spec: SimulationSpec = {
      variables,
      missing: { variables: { education: 0.4, income: { rate: 0.05, cases: [{ when: { education: 'Primary' }, rate: 0.4 }] } } },
    };
    const pairs = reportedAndComplete(survey, spec, N);
    expectShare(pairs, (pair) => pair.reported.education === RF, 0.4, 'education refused');
    const unreported = pairs.filter((pair) => pair.reported.education === RF);
    expectShare(unreported.filter((pair) => pair.complete.education === 1), (pair) => pair.reported.income === RF, 0.4, 'income refused, education truly primary but unreported');
    expectShare(unreported.filter((pair) => pair.complete.education !== 1), (pair) => pair.reported.income === RF, 0.05, 'income refused, education truly higher but unreported');
  });

  it('`model`: a logistic regression of the missingness indicator finds the baseline and the odds ratios again', () => {
    const spec: SimulationSpec = {
      variables,
      missing: {
        variables: {
          waist: {
            model: {
              baseline: 0.1,
              terms: [
                { variable: 'age', per: 10, center: 55, oddsRatio: 1.6 },
                { variable: 'education', level: 'Tertiary', oddsRatio: 0.4 },
                { variable: 'mode', level: 'Online', oddsRatio: 3 },
              ],
            },
          },
        },
      },
    };
    expectNoIssues(survey, spec);
    const rows = draw(survey, spec, N);
    expectValid(survey, rows);
    const fit = logistic(
      rows.map((row) => [(num(row, 'age') - 55) / 10, row.education === 3 ? 1 : 0, row.mode === 2 ? 1 : 0]),
      rows.map((row) => (row.waist === NR ? 1 : 0)),
    );
    expectWithin(fit.coef[0]!, logit(0.1), fit.se[0]!, 'log-odds of a missing waist in the reference group (baseline 0.1)');
    expectWithin(fit.coef[1]!, Math.log(1.6), fit.se[1]!, 'log odds ratio of missingness per 10 years (1.6)');
    expectWithin(fit.coef[2]!, Math.log(0.4), fit.se[2]!, 'log odds ratio of missingness with tertiary education (0.4)');
    expectWithin(fit.coef[3]!, Math.log(3), fit.se[3]!, 'log odds ratio of missingness online (3)');
  });
});

describe('missing not at random', () => {
  it('a model on the variable itself uses the true value: its odds ratio is found again, and the observed mean is biased', () => {
    const spec: SimulationSpec = {
      variables,
      missing: {
        variables: { alcohol: { model: { baseline: 0.05, terms: [{ variable: 'alcohol', per: 10, oddsRatio: 1.5 }] }, as: { '-999': 3, '-888': 1 } } },
      },
    };
    expectNoIssues(survey, spec);
    const pairs = reportedAndComplete(survey, spec, N);
    expectValid(survey, pairs.map((pair) => pair.reported));
    const hidden = (pair: { reported: Row }): boolean => pair.reported.alcohol === RF || pair.reported.alcohol === DK;
    const fit = logistic(pairs.map((pair) => [num(pair.complete, 'alcohol') / 10]), pairs.map((pair) => (hidden(pair) ? 1 : 0)));
    expectWithin(fit.coef[0]!, logit(0.05), fit.se[0]!, 'log-odds of missingness for a true value of 0 (baseline 0.05)');
    expectWithin(fit.coef[1]!, Math.log(1.5), fit.se[1]!, 'log odds ratio of missingness per 10 units of the true value (1.5)');

    // The complete data are as specified (negative binomial, mean 12, size 2) …
    const complete = pairs.map((pair) => num(pair.complete, 'alcohol'));
    expectMean(complete, 12, 'mean of the complete data', Math.sqrt(12 + 144 / 2));
    // … the values that are reported are the true ones, and heavy drinkers are under-represented among them.
    const reported = pairs.filter((pair) => !hidden(pair));
    expect(reported.every((pair) => pair.reported.alcohol === pair.complete.alcohol)).toBe(true);
    const observed = reported.map((pair) => num(pair.reported, 'alcohol'));
    const seOfDifference = sd(complete) * Math.sqrt(1 / observed.length - 1 / complete.length);
    expect((mean(complete) - mean(observed)) / seOfDifference, 'observed mean below the complete mean, in standard errors').toBeGreaterThan(4);
    expectShare(pairs.filter(hidden), (pair) => pair.reported.alcohol === RF, 0.75, 'missing values written as "refused" (weights 3 : 1)');
  });

  it('`cases` on the variable itself: high incomes go missing, lower ones never do', () => {
    const spec: SimulationSpec = { variables, missing: { variables: { income: { cases: [{ when: { income: { min: 80 } }, rate: 0.5 }] } } } };
    expectNoIssues(survey, spec);
    const pairs = reportedAndComplete(survey, spec, N);
    const high = pairs.filter((pair) => num(pair.complete, 'income') >= 80);
    const lower = pairs.filter((pair) => num(pair.complete, 'income') < 80);
    expectShare(high, (pair) => pair.reported.income === RF, 0.5, 'incomes of 80 or more that are refused');
    expect(lower.some((pair) => pair.reported.income === RF)).toBe(false);
    const complete = pairs.map((pair) => num(pair.complete, 'income'));
    const observed = pairs.filter((pair) => pair.reported.income !== RF).map((pair) => num(pair.reported, 'income'));
    const seOfDifference = sd(complete) * Math.sqrt(1 / observed.length - 1 / complete.length);
    expect((mean(complete) - mean(observed)) / seOfDifference, 'observed mean below the complete mean, in standard errors').toBeGreaterThan(4);
  });
});

describe('a faulty `missing` section is an error', () => {
  const cases: Array<[string, object, string, string]> = [
    ['a variable that does not exist', { variables: { incom: 0.1 } }, 'unknown-variable', 'missing.variables.incom'],
    ['an exception that does not exist', { rate: 0.1, except: ['incom'] }, 'unknown-variable', 'missing.except'],
    ['a general rate above 1', { rate: 1.5 }, 'bad-probability', 'missing.rate'],
    ['a rate above 1', { variables: { income: { rate: 1.5 } } }, 'bad-probability', 'missing.variables.income'],
    ['an entry that is neither a rate nor an object', { variables: { income: 'often' } }, 'bad-missing', 'missing.variables.income'],
    ['a model without a baseline', { variables: { income: { model: { terms: [{ variable: 'age', oddsRatio: 2 }] } } } }, 'bad-model', 'missing.variables.income.model'],
    ['a model term on a variable that does not exist', { variables: { income: { model: { baseline: 0.1, terms: [{ variable: 'ages', oddsRatio: 2 }] } } } }, 'unknown-variable', 'missing.variables.income.model.terms[0]'],
    ['a code that the variable does not have', { variables: { income: { rate: 0.1, as: -777 } } }, 'unknown-level', 'missing.variables.income.as'],
    ['exceptions that are a number instead of a list of names', { rate: 0.1, except: 0 }, 'bad-missing', 'missing.except'],
    ['exceptions that are an object instead of a list of names', { rate: 0.1, except: { age: true } }, 'bad-missing', 'missing.except'],
    ['exceptions that list something other than names', { rate: 0.1, except: ['age', 1, null] }, 'bad-missing', 'missing.except'],
    ['a misspelt key in an entry: `rat` for `rate`', { variables: { income: { rat: 0.1 } } }, 'unknown-key', 'missing.variables.income.rat'],
    ['a misspelt key in a model: `baselin` for `baseline`', { variables: { income: { model: { baselin: 0.1 } } } }, 'unknown-key', 'missing.variables.income.model.baselin'],
    ['an entry that says how to write a missing value but not how often', { variables: { income: { as: -999 } } }, 'bad-missing', 'missing.variables.income'],
    ['`cases` and `model` together', { variables: { income: { cases: [{ when: { mode: 2 }, rate: 0.2 }], model: { baseline: 0.1 } } } }, 'conflict', 'missing.variables.income'],
    ['an empty list of cases', { variables: { income: { cases: [] } } }, 'bad-cases', 'missing.variables.income.cases'],
    ['a case that is a number', { variables: { income: { cases: [0.2] } } }, 'bad-case', 'missing.variables.income.cases[0]'],
    ['a case without a rate', { variables: { income: { cases: [{ when: { mode: 2 } }] } } }, 'bad-case', 'missing.variables.income.cases[0]'],
    ['a model intercept that is text', { variables: { income: { model: { intercept: 'low' } } } }, 'bad-model', 'missing.variables.income.model'],
    ['a model baseline that is a list', { variables: { income: { model: { baseline: [0.1] } } } }, 'bad-model', 'missing.variables.income.model'],
    ['a `rate` beside a model that has its own baseline', { variables: { income: { rate: 0.2, model: { baseline: 0.1 } } } }, 'conflict', 'missing.variables.income.rate'],
    ['`omit` that is neither true nor false', { variables: { income: { rate: 0.1, omit: 'yes' } } }, 'bad-missing', 'missing.variables.income.omit'],
    ['`as` together with `omit`', { variables: { income: { rate: 0.1, as: -999, omit: true } } }, 'conflict', 'missing.variables.income'],
    ['an empty list of codes to write', { variables: { income: { rate: 0.1, as: [] } } }, 'bad-missing', 'missing.variables.income.as'],
    ['codes to write whose weights are all zero', { variables: { alcohol: { rate: 0.1, as: { '-999': 0, '-888': 0 } } } }, 'bad-missing', 'missing.variables.alcohol.as'],
    ['a model term with a slope no number can hold', { variables: { income: { model: { baseline: 0.1, terms: [{ variable: 'age', per: 5e-324, oddsRatio: 2 }] } } } }, 'bad-term', 'missing.variables.income.model.terms[0]'],
  ];
  it.each(cases)('%s', (_title, missing, code, at) => {
    expectSpecError(survey, faulty({ missing }), code, at);
  });

  it('whatever stands in the place of an entry, the answer is an error at that entry, never a crash', () => {
    const odd: unknown[] = [null, true, 'x', [], [0.1], { rate: null }, { rate: '0.1' }, { cases: 'x' }, { cases: [null] }, { cases: [{ when: 5, rate: 0.1 }] }, { model: [] }, { model: { baseline: 0.1, terms: [null] } }, { model: { baseline: 0.1, terms: [{ variable: 5, oddsRatio: 2 }] } }, { rate: 0.1, as: [{}] }, { rate: 0.1, as: { '-999': '3' } }, { rate: 0.1, as: null }];
    for (const entry of odd) {
      const error = thrownBy(survey, faulty({ missing: { variables: { income: entry } } }));
      const issues = errorsOf((error.details as { issues?: Issue[] } | undefined)?.issues ?? []);
      expect(error.code, `${JSON.stringify(entry)} → ${error.message}`).toBe('spec');
      expect(issues.some((issue) => issue.path.startsWith('missing.variables.income')), `${JSON.stringify(entry)} → ${issues.map((issue) => `${issue.code} at ${issue.path}`).join('; ') || 'no issue'}`).toBe(true);
    }
  });
});
