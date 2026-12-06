/**
 * Faulty model definitions.
 *
 * The contract (docs/specification.md, "Messages"): every problem has a severity, a stable code
 * and the path of the entry concerned; `createSimulator` throws a `SchemaSimError` with code
 * `spec` whose `details.issues` list them, and `check()` reports them instead of throwing.
 * "An unknown key is an error with a 'did you mean' suggestion, so a misspelt key cannot be
 * silently ignored."
 */
import { describe, expect, it } from 'vitest';
import {
  REFUSED,
  check,
  coded,
  documents,
  draw,
  errorsOf,
  expectRejected,
  expectSpecError,
  expectValid,
  faulty,
  integer,
  issuesOf,
  listIssues,
  measure,
  table,
  thrownBy,
  yesNo,
} from './helpers.js';
import type { Issue } from './helpers.js';

const schema = table({
  age: integer(30, 79),
  sex: coded({ 1: 'Male', 2: 'Female' }),
  y: yesNo(REFUSED),
  letter: coded({ A: 'Alpha', B: 'Beta' }),
  grade: coded({ 1: 'Low', 2: 'Medium', 3: 'High' }),
  weight: measure(0, 500),
  visits: integer(0, 500),
  time: measure(0, 10_000),
});

const model = (variable: string, definition: object): ReturnType<typeof faulty> => faulty({ variables: { [variable]: { model: definition } } });
const term = (definition: object): ReturnType<typeof faulty> => model('y', { type: 'logistic', baseline: 0.1, terms: [definition] });

describe('a model that is incomplete or malformed is an error (bad-model)', () => {
  const cases: Array<[string, string, object]> = [
    ['an unknown model type', 'y', { type: 'probit', baseline: 0.2 }],
    ['a logistic model without baseline, intercept or prevalence', 'y', { type: 'logistic', terms: [{ variable: 'sex', level: 1, oddsRatio: 2 }] }],
    ['a logistic model with two starting points', 'y', { type: 'logistic', baseline: 0.2, prevalence: 0.3 }],
    ['a baseline probability of 0', 'y', { type: 'logistic', baseline: 0 }],
    ['a baseline probability above 1', 'y', { type: 'logistic', baseline: 1.2 }],
    ['a linear model without intercept or mean', 'weight', { type: 'linear', sd: 10 }],
    ['a linear model without a standard deviation', 'weight', { type: 'linear', intercept: 70 }],
    ['a linear model with a negative standard deviation', 'weight', { type: 'linear', intercept: 70, sd: -3 }],
    ['a linear model with an unknown link', 'weight', { type: 'linear', intercept: 70, sd: 10, link: 'logit' }],
    ['a Poisson model without baseline, intercept or mean', 'visits', { type: 'poisson', terms: [] }],
    ['a Poisson model with a negative baseline count', 'visits', { type: 'poisson', baseline: -2 }],
    ['a negative binomial model without dispersion', 'visits', { type: 'negbinomial', baseline: 3 }],
    ['a survival model without median or scale', 'time', { type: 'survival', shape: 1.2 }],
    ['a survival model with both median and scale', 'time', { type: 'survival', median: 5, scale: 7 }],
    ['a survival model with a shape of zero', 'time', { type: 'survival', median: 5, shape: 0 }],
    ['a survival model with a shape of null (not the same as leaving it out)', 'time', { type: 'survival', median: 5, shape: null }],
    ['an ordinal model whose baseline has a single level', 'grade', { type: 'ordinal', baseline: { Low: 1 } }],
    ['a multinomial model without terms by level', 'grade', { type: 'multinomial', baseline: { Low: 0.5, Medium: 0.3, High: 0.2 } }],
  ];
  it.each(cases)('%s', (_title, variable, definition) => {
    expectSpecError(schema, model(variable, definition), 'bad-model', `variables.${variable}.model`);
  });

  it('an overall figure asked of a latent variable, which is never observed', () => {
    expectSpecError(schema, faulty({ latent: { hidden: { model: { type: 'logistic', prevalence: 0.2 } } } }), 'bad-model', 'latent.hidden.model');
    expectSpecError(schema, faulty({ latent: { hidden: { model: { type: 'linear', mean: 5, sd: 1 } } } }), 'bad-model', 'latent.hidden.model');
  });

  it('an ordinal model for a latent variable (only survival, linear, count and logistic models are allowed there)', () => {
    expectSpecError(schema, faulty({ latent: { hidden: { model: { type: 'ordinal', baseline: { a: 0.5, b: 0.5 } } } } }), 'bad-model', 'latent.hidden.model');
  });
});

describe('a model that does not fit its variable is an error', () => {
  it('a linear model for a coded variable (not-numeric)', () => {
    expectSpecError(schema, model('letter', { type: 'linear', intercept: 1, sd: 1 }), 'not-numeric', 'variables.letter');
  });

  it('a Poisson model for a coded variable (not-numeric)', () => {
    expectSpecError(schema, model('letter', { type: 'poisson', baseline: 2 }), 'not-numeric', 'variables.letter');
  });

  it('an event that is not a level of the variable (unknown-level)', () => {
    expectSpecError(schema, model('y', { type: 'logistic', event: 'Maybe', baseline: 0.2 }), 'unknown-level', 'variables.y.model.event');
  });

  it('no `event`, and no level 1, true or "Yes" to take by default', () => {
    expectRejected(schema, model('letter', { type: 'logistic', baseline: 0.2 }), 'variables.letter.model');
  });

  it('an ordinal baseline naming a level the variable does not have (unknown-level)', () => {
    expectSpecError(schema, model('grade', { type: 'ordinal', baseline: { Low: 0.5, Medium: 0.3, Highest: 0.2 } }), 'unknown-level', 'variables.grade.model.baseline');
  });

  it('multinomial terms for the reference level', () => {
    const definition = { type: 'multinomial', baseline: { Low: 0.5, Medium: 0.3, High: 0.2 }, levels: { Low: [{ variable: 'sex', level: 1, oddsRatio: 2 }] } };
    expectRejected(schema, model('grade', definition), 'variables.grade.model.levels');
  });

  it('a distribution beside a model of a number would have no effect (conflict); `min` and `max` may stand there', () => {
    const linear = { type: 'linear', intercept: 70, sd: 10 } as const;
    expectSpecError(schema, faulty({ variables: { weight: { mean: 80, sd: 5, model: linear } } }), 'conflict', 'variables.weight');
    expectSpecError(schema, faulty({ variables: { visits: { dist: 'poisson', mean: 4, model: { type: 'poisson', baseline: 3 } } } }), 'conflict', 'variables.visits');
    expectSpecError(schema, faulty({ variables: { time: { median: 5, iqr: [2, 9], model: { type: 'survival', median: 8 } } } }), 'conflict', 'variables.time');
    const bounded = draw(schema, { variables: { weight: { min: 60, max: 80, model: linear } } }, 2000);
    expectValid(schema, bounded);
    expect(bounded.every((row) => (row.weight as number) >= 60 && (row.weight as number) <= 80)).toBe(true);
  });

  it('values beside a model of a number that leave it nothing to draw (conflict)', () => {
    expectSpecError(schema, faulty({ variables: { weight: { values: [60, 70, 80], model: { type: 'linear', intercept: 70, sd: 10 } } } }), 'conflict', 'variables.weight');
    expectSpecError(schema, faulty({ variables: { visits: { probabilities: { 0: 0.4, 1: 0.6 }, model: { type: 'poisson', baseline: 3 } } } }), 'conflict', 'variables.visits');
  });

  it('a formula and a model for the same variable (conflict)', () => {
    expectSpecError(schema, faulty({ variables: { weight: { formula: 'age * 2', model: { type: 'linear', intercept: 70, sd: 10 } } } }), 'conflict', 'variables.weight');
  });
});

describe('a malformed term is an error', () => {
  const cases: Array<[string, object, string]> = [
    ['two effect sizes in one term', { variable: 'age', oddsRatio: 2, beta: 0.5 }, 'bad-term'],
    ['no effect size', { variable: 'age', per: 10 }, 'bad-term'],
    ['neither `variable` nor `when`', { oddsRatio: 2 }, 'bad-term'],
    ['`per` of zero', { variable: 'age', per: 0, oddsRatio: 2 }, 'bad-term'],
    ['`per` of null (not the same as leaving it out)', { variable: 'age', per: null, oddsRatio: 2 }, 'bad-term'],
    ['an odds ratio of zero', { variable: 'sex', level: 1, oddsRatio: 0 }, 'bad-term'],
    ['a negative odds ratio', { variable: 'sex', level: 1, oddsRatio: -2 }, 'bad-term'],
    ['a predictor that does not exist', { variable: 'ages', per: 10, oddsRatio: 2 }, 'unknown-variable'],
    ['the outcome as its own predictor', { variable: 'y', level: 1, oddsRatio: 2 }, 'self-reference'],
    ['a `center` that is not a number', { variable: 'age', center: 'sixty', oddsRatio: 2 }, 'bad-number'],
  ];
  it.each(cases)('%s', (_title, definition, code) => {
    expectSpecError(schema, term(definition), code, 'variables.y.model.terms[0]');
  });

  it('`terms` that is not a list (bad-terms)', () => {
    expectSpecError(schema, model('y', { type: 'logistic', baseline: 0.1, terms: { variable: 'age', oddsRatio: 2 } }), 'bad-terms', 'variables.y.model.terms');
  });

  it('a level the predictor does not have is an error that lists its levels (the term would silently never apply)', () => {
    const spec = term({ variable: 'sex', level: 'Other', oddsRatio: 2 });
    expectSpecError(schema, spec, 'unknown-level', 'variables.y.model.terms[0]');
    const issues = issuesOf(schema, spec);
    expect(issues.filter((issue) => issue.code === 'unknown-level' && issue.path.includes('variables.y.model.terms[0]')), listIssues(issues)).toHaveLength(1);
    expect(errorsOf(issues).find((issue) => issue.code === 'unknown-level')?.hint ?? '').toMatch(/Male.*Female/);
  });

  it('one unknown level in a list of levels is the same error', () => {
    expectSpecError(schema, term({ variable: 'grade', level: ['High', 'Highest'], oddsRatio: 2 }), 'unknown-level', 'variables.y.model.terms[0]');
  });

  it('an empty list of levels', () => {
    expectSpecError(schema, term({ variable: 'grade', level: [], oddsRatio: 2 }), 'bad-term', 'variables.y.model.terms[0]');
  });
});

describe('a term is one of three forms; a key of another form beside it would be ignored, so it is an error (bad-term)', () => {
  const cases: Array<[string, object]> = [
    ['`when` together with `variable`', { when: { sex: 1 }, variable: 'age', oddsRatio: 2 }],
    ['`when` together with `level`', { when: { sex: 1 }, level: 1, oddsRatio: 2 }],
    ['`when` together with `per`', { when: { sex: 1 }, per: 10, oddsRatio: 2 }],
    ['`level` together with `per`', { variable: 'grade', level: 3, per: 2, oddsRatio: 2 }],
    ['`level` together with `center`', { variable: 'grade', level: 3, center: 2, oddsRatio: 2 }],
  ];
  it.each(cases)('%s', (_title, definition) => {
    expectSpecError(schema, term(definition), 'bad-term', 'variables.y.model.terms[0]');
  });
});

describe('numbers that no model can work with are errors, never an exception or a record with a value that is not a number', () => {
  const linear = (terms: object[]): object => ({ type: 'linear', intercept: 70, sd: 10, terms });
  const cases: Array<[string, string, object, string, string]> = [
    ['a slope of 1e308: one more unit of the predictor is beyond any number', 'weight', linear([{ variable: 'age', beta: 1e308 }]), 'bad-term', 'variables.weight.model.terms[0]'],
    ['a negative slope of the same size', 'weight', linear([{ variable: 'age', beta: -1e308 }]), 'bad-term', 'variables.weight.model.terms[0]'],
    ['`per` so small (5e-324) that the slope per unit is not a number', 'weight', linear([{ variable: 'age', per: 5e-324, beta: 1 }]), 'bad-term', 'variables.weight.model.terms[0]'],
    ['`per` so large that the slope per unit is zero', 'weight', linear([{ variable: 'age', per: 1e308, beta: 1e-300 }]), 'bad-term', 'variables.weight.model.terms[0]'],
    ['a log odds ratio of 800: the odds ratio exp(800) is not a number', 'y', { type: 'logistic', baseline: 0.1, terms: [{ variable: 'sex', level: 1, beta: 800 }] }, 'bad-term', 'variables.y.model.terms[0]'],
    ['a log rate ratio of -800: the rate ratio exp(-800) is zero', 'visits', { type: 'poisson', baseline: 3, terms: [{ variable: 'sex', level: 1, beta: -800 }] }, 'bad-term', 'variables.visits.model.terms[0]'],
    ['an odds ratio that is infinite', 'y', { type: 'logistic', baseline: 0.1, terms: [{ variable: 'sex', level: 1, oddsRatio: Number.POSITIVE_INFINITY }] }, 'bad-term', 'variables.y.model.terms[0]'],
    ['a coefficient that is not a number at all', 'y', { type: 'logistic', baseline: 0.1, terms: [{ variable: 'sex', level: 1, beta: Number.NaN }] }, 'bad-term', 'variables.y.model.terms[0]'],
    ['an intercept that is infinite', 'weight', { type: 'linear', intercept: Number.POSITIVE_INFINITY, sd: 10 }, 'bad-model', 'variables.weight.model'],
    ['a logistic intercept that is not a number', 'y', { type: 'logistic', intercept: Number.NaN }, 'bad-model', 'variables.y.model'],
    ['a mean count that is infinite', 'visits', { type: 'poisson', mean: Number.POSITIVE_INFINITY }, 'bad-model', 'variables.visits.model'],
    ['a standard deviation that is infinite', 'weight', { type: 'linear', intercept: 70, sd: Number.POSITIVE_INFINITY }, 'bad-model', 'variables.weight.model'],
    ['a dispersion of practically zero (5e-324): the variance would be beyond any count', 'visits', { type: 'negbinomial', baseline: 3, dispersion: 5e-324 }, 'bad-model', 'variables.visits.model'],
    ['a survival shape of practically zero (5e-324): the time scale is not a number', 'time', { type: 'survival', shape: 5e-324, median: 8 }, 'bad-model', 'variables.time.model'],
    ['an ordinal baseline with a probability that is infinite', 'grade', { type: 'ordinal', baseline: { Low: Number.POSITIVE_INFINITY, Medium: 0.3, High: 0.2 } }, 'bad-probability', 'variables.grade.model.baseline'],
  ];
  it.each(cases)('%s', (_title, variable, definition, code, at) => {
    expectSpecError(schema, model(variable, definition), code, at);
  });

  it('the same in a latent model and in a missingness model', () => {
    expectSpecError(schema, faulty({ latent: { frailty: { model: linear([{ variable: 'age', beta: 1e308 }]) } } }), 'bad-term', 'latent.frailty.model.terms[0]');
    expectSpecError(schema, faulty({ latent: { wait: { model: { type: 'survival', shape: 5e-324, median: 8 } } } }), 'bad-model', 'latent.wait.model');
    expectSpecError(schema, faulty({ latent: { falls: { model: { type: 'negbinomial', baseline: 3, dispersion: 5e-324 } } } }), 'bad-model', 'latent.falls.model');
    expectSpecError(schema, faulty({ missing: { variables: { y: { model: { baseline: 0.1, terms: [{ variable: 'age', beta: 1e308 }] } } } } }), 'bad-term', 'missing.variables.y.model.terms[0]');
  });

  it('the message of a ratio that cannot be a number says what the coefficient stands for', () => {
    const issues = errorsOf(issuesOf(schema, model('y', { type: 'logistic', baseline: 0.1, terms: [{ variable: 'sex', level: 1, beta: 800 }] })));
    expect(issues.map((issue) => `${issue.message} ${issue.hint ?? ''}`).join(' ')).toMatch(/exp\(800\)|logarithm|log of/i);
  });
});

describe('extreme values of a predictor give extreme, but valid, records', () => {
  // A latent helper with an absurd spread drives every kind of model far beyond its usual range:
  // the linear predictor is then huge in either direction. Whatever comes out must be a finite
  // number inside the range the schema allows.
  const wide = table({
    smoker: yesNo(),
    grade: coded({ 1: 'Low', 2: 'Medium', 3: 'High' }),
    transport: coded({ 1: 'Car', 2: 'Bus', 3: 'Bicycle' }),
    weight: measure(0, 500),
    crp: measure(0, 1000),
    visits: integer(0, 500),
    falls: integer(0, 500),
    time: measure(0, 10_000),
    unbounded: { type: 'number' },
  });
  const push = [{ variable: 'u', beta: 10 }];
  const spec = faulty({
    latent: { u: { mean: 0, sd: 1e306 } },
    variables: {
      smoker: { model: { type: 'logistic', baseline: 0.2, terms: push } },
      grade: { model: { type: 'ordinal', baseline: { Low: 0.5, Medium: 0.3, High: 0.2 }, terms: push } },
      transport: { model: { type: 'multinomial', baseline: { Car: 0.5, Bus: 0.3, Bicycle: 0.2 }, levels: { Bus: push, Bicycle: [{ variable: 'u', beta: -10 }] } } },
      weight: { model: { type: 'linear', intercept: 70, sd: 10, terms: push } },
      crp: { model: { type: 'linear', link: 'log', baseline: 3, sd: 0.5, terms: push } },
      visits: { model: { type: 'poisson', baseline: 3, terms: push } },
      falls: { model: { type: 'negbinomial', baseline: 3, dispersion: 1.5, terms: push } },
      time: { model: { type: 'survival', median: 8, shape: 1.3, terms: push } },
      unbounded: { model: { type: 'linear', intercept: 0, sd: 1, terms: push } },
    },
  });

  it('every record is valid against the schema and holds finite numbers only', () => {
    const rows = draw(wide, spec, 2000);
    expectValid(wide, rows);
    for (const row of rows) {
      for (const [name, value] of Object.entries(row)) {
        if (typeof value === 'number') expect(Number.isFinite(value), `${name} = ${value}`).toBe(true);
      }
    }
    // Half the records are pushed one way and half the other: both ends of each range occur.
    expect(new Set(rows.map((row) => row.smoker)).size).toBe(2);
    expect(rows.some((row) => row.visits === 0) && rows.some((row) => row.visits === 500)).toBe(true);
  });

  it('check() reports on such a specification without throwing', () => {
    const report = check({ schemas: documents(wide), spec, records: 500, seed: 2 });
    expect(errorsOf(report.issues).map((issue) => `${issue.code} at ${issue.path}: ${issue.message}`)).toEqual([]);
  });

  it('asking for an overall figure that no intercept can give is a warning, not an exception', () => {
    const asked = faulty({
      latent: { u: { mean: 0, sd: 1e306 } },
      variables: {
        visits: { model: { type: 'poisson', mean: 3, terms: push } },
        weight: { model: { type: 'linear', mean: 70, sd: 10, terms: push } },
        smoker: { model: { type: 'logistic', prevalence: 0.2, terms: push } },
      },
    });
    const rows = draw(wide, asked, 500);
    expectValid(wide, rows);
    const issues = issuesOf(wide, asked);
    expect(errorsOf(issues).map((issue) => `${issue.code} at ${issue.path}`)).toEqual([]);
  });
});

describe('misspelt keys are errors with a suggestion (unknown-key), not silently ignored', () => {
  const hintOf = (issues: Issue[], at: string): string => errorsOf(issues).find((issue) => issue.code === 'unknown-key' && issue.path.includes(at))?.hint ?? '';

  it('in a model: `term` for `terms`, with the hint naming `terms`', () => {
    const spec = model('y', { type: 'logistic', baseline: 0.1, term: [{ variable: 'age', oddsRatio: 2 }] });
    expectSpecError(schema, spec, 'unknown-key', 'variables.y.model.term');
    expect(hintOf(issuesOf(schema, spec), 'variables.y.model.term')).toContain('terms');
  });

  it('`prevalence` in a linear model and `mean` in a logistic model', () => {
    expectSpecError(schema, model('weight', { type: 'linear', prevalence: 0.3, sd: 10 }), 'unknown-key', 'variables.weight.model.prevalence');
    expectSpecError(schema, model('y', { type: 'logistic', mean: 0.3 }), 'unknown-key', 'variables.y.model.mean');
  });

  it('`dispersion` in a Poisson model, which has none: the hint names the negative binomial model', () => {
    const spec = model('visits', { type: 'poisson', baseline: 3, dispersion: 2 });
    expectSpecError(schema, spec, 'unknown-key', 'variables.visits.model.dispersion');
    expect(hintOf(issuesOf(schema, spec), 'variables.visits.model.dispersion')).toContain('negbinomial');
    expectSpecError(schema, faulty({ latent: { falls: { model: { type: 'poisson', baseline: 3, dispersion: 2 } } } }), 'unknown-key', 'latent.falls.model.dispersion');
  });

  it('in a term: `centre` for `center` (the reference would silently move to zero)', () => {
    const spec = term({ variable: 'age', per: 10, centre: 60, oddsRatio: 1.8 });
    expectSpecError(schema, spec, 'unknown-key', 'variables.y.model.terms[0]');
    expect(hintOf(issuesOf(schema, spec), 'variables.y.model.terms[0]')).toContain('"center"');
  });

  it('in a term: `levels` for `level` (the indicator would silently become a numeric trend)', () => {
    const spec = term({ variable: 'sex', levels: [2], oddsRatio: 1.8 });
    expectSpecError(schema, spec, 'unknown-key', 'variables.y.model.terms[0]');
    expect(hintOf(issuesOf(schema, spec), 'variables.y.model.terms[0]')).toContain('"level"');
  });

  it('in a term: `oddsratio` for `oddsRatio`', () => {
    const spec = term({ variable: 'sex', level: 1, oddsratio: 1.8 });
    expectSpecError(schema, spec, 'unknown-key', 'variables.y.model.terms[0]');
    expect(hintOf(issuesOf(schema, spec), 'variables.y.model.terms[0]')).toContain('"oddsRatio"');
  });

  it('in the terms of a level of a multinomial model, and in a term of a latent model', () => {
    const multinomial = { type: 'multinomial', baseline: { Low: 0.5, Medium: 0.3, High: 0.2 }, levels: { High: [{ variable: 'age', pre: 10, oddsRatio: 2 }] } };
    expectSpecError(schema, model('grade', multinomial), 'unknown-key', 'variables.grade.model.levels.High[0]');
    const latent = faulty({ latent: { frailty: { model: { type: 'linear', intercept: 0, sd: 1, terms: [{ variable: 'age', centre: 50, beta: 0.1 }] } } } });
    expectSpecError(schema, latent, 'unknown-key', 'latent.frailty.model.terms[0]');
  });

  it('in a term of a missingness model: `pre` for `per`', () => {
    const spec = faulty({ missing: { variables: { y: { model: { baseline: 0.1, terms: [{ variable: 'age', pre: 10, oddsRatio: 2 }] } } } } });
    expectSpecError(schema, spec, 'unknown-key', 'missing.variables.y.model.terms[0]');
    expect(hintOf(issuesOf(schema, spec), 'missing.variables.y.model.terms[0]')).toContain('"per"');
  });

  it('in a case of a missingness rate: `rat` beside `rate`', () => {
    const spec = faulty({ missing: { variables: { y: { rate: 0.1, cases: [{ when: { sex: 1 }, rate: 0.2, rat: 0.5 }] } } } });
    expectSpecError(schema, spec, 'unknown-key', 'missing.variables.y.cases[0]');
    expect(hintOf(issuesOf(schema, spec), 'missing.variables.y.cases[0]')).toContain('"rate"');
  });
});

describe('circular dependencies', () => {
  const eachOnTheOther = faulty({
    variables: {
      y: { model: { type: 'logistic', baseline: 0.2, terms: [{ variable: 'grade', level: 3, oddsRatio: 2 }] } },
      grade: { model: { type: 'ordinal', baseline: { Low: 0.5, Medium: 0.3, High: 0.2 }, terms: [{ variable: 'y', level: 1, oddsRatio: 2 }] } },
    },
  });

  it('check() reports two models that depend on each other as a circular dependency, without throwing', () => {
    const issues = issuesOf(schema, eachOnTheOther);
    expect(errorsOf(issues).map((issue) => issue.code)).toContain('circular-dependency');
  });

  it('createSimulator refuses them with a specification error', () => {
    const error = thrownBy(schema, eachOnTheOther);
    expect(error.code).toBe('spec');
    expect(error.message).toMatch(/circular/i);
  });

  it('the error thrown by createSimulator lists the circular dependency in details.issues, like every other problem', () => {
    expectSpecError(schema, eachOnTheOther, 'circular-dependency');
  });

  it('an `order` that puts an outcome before its predictor is the same error', () => {
    const spec = faulty({
      order: ['y', 'sex'],
      variables: { y: { model: { type: 'logistic', baseline: 0.2, terms: [{ variable: 'sex', level: 1, oddsRatio: 2 }] } } },
    });
    expect(errorsOf(issuesOf(schema, spec)).map((issue) => issue.code)).toContain('circular-dependency');
    expect(thrownBy(schema, spec).code).toBe('spec');
  });
});
