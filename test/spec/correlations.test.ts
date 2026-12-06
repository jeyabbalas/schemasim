/**
 * `correlations`: blocks of variables tied together with a Gaussian copula. The achieved
 * correlation is compared with the one asked for, to within standard errors from theory
 * (Fisher's z for Pearson and Spearman, the asymptotic variance of Kendall's tau under a
 * normal copula); the marginal distributions must stay what the specification made them.
 */
import { describe, expect, it } from 'vitest';
import type { CorrelationSpec, VariableSpec } from '../../src/index.js';
import {
  REFUSED,
  RF,
  Z,
  coded,
  days,
  draw,
  expectAccepted,
  expectDistribution,
  expectShare,
  expectShares,
  expectSpecError,
  expectSpecWarning,
  measure,
  numbers,
  report,
  shares,
  table,
  whole,
  yesNo,
} from './helpers.js';
import type { Row, SimulationSpec } from './helpers.js';
import { continuous, density, kendall, mean, normalScores, pearson, rounded, spearman } from './theory.js';

const N = 40_000;

const BODY = table({
  height: measure(100, 250),
  weight: measure(20, 300),
  waist: measure(30, 250),
  pulse: measure(20, 220),
  triglycerides: measure(0, 1000),
  alcohol: measure(0, 500),
});

const MARGINALS: Record<string, VariableSpec> = {
  height: { mean: 170, sd: 9 },
  weight: { mean: 75, sd: 12 },
  waist: { mean: 90, sd: 11 },
  pulse: { mean: 70, sd: 10 },
  triglycerides: { dist: 'lognormal', meanlog: 3, sdlog: 0.7 },
  alcohol: { dist: 'gamma', mean: 20, sd: 10 },
};

/** Simulate the body measurements with the given correlation blocks (four decimals, so ties are rare). */
function body(correlations: CorrelationSpec[], n = N): Row[] {
  return draw(BODY, { decimals: 4, variables: MARGINALS, correlations }, n);
}

const values = (rows: Row[], name: string): number[] => rows.map((row) => row[name] as number);

type Method = 'spearman' | 'pearson' | 'kendall';

/** A sample correlation agrees with the expected one, to within `Z` standard errors. */
function expectCorrelation(observed: number, expected: number, n: number, method: Method, what: string): void {
  if (method === 'kendall') {
    // Under a normal copula with correlation rho, n · var(tau) → 4 (1/9 − (4/π²) asin²(rho / 2)).
    const rho = Math.sin((Math.PI * expected) / 2);
    const se = Math.sqrt((4 * (1 / 9 - (4 / Math.PI ** 2) * Math.asin(rho / 2) ** 2)) / n);
    expect(Math.abs(observed - expected), `${what}: Kendall's tau ${observed.toFixed(4)}, expected ${expected.toFixed(4)} ± ${(Z * se).toFixed(4)}`).toBeLessThanOrEqual(Z * se);
    return;
  }
  // Fisher's z: variance 1 / (n − 3) for Pearson, 1.06 / (n − 3) for Spearman (Fieller, Hartley and Pearson).
  const se = Math.sqrt((method === 'spearman' ? 1.06 : 1) / (n - 3));
  const deviation = Math.abs(Math.atanh(observed) - Math.atanh(expected));
  expect(deviation, `${what}: ${method} correlation ${observed.toFixed(4)}, expected ${expected.toFixed(4)} (${(deviation / se).toFixed(1)} standard errors away)`).toBeLessThanOrEqual(Z * se);
}

const rank = (rows: Row[], a: string, b: string): number => spearman(values(rows, a), values(rows, b));

describe('correlations between continuous variables', () => {
  for (const asked of [0.8, 0.45, 0.2, -0.5]) {
    it(`achieves a Spearman correlation of ${asked}, the default method`, () => {
      const rows = body([{ pairs: [['height', 'weight', asked]] }]);
      expectCorrelation(rank(rows, 'height', 'weight'), asked, N, 'spearman', 'height and weight');
    });
  }

  it('achieves the Spearman correlation between variables that are far from normal', () => {
    const rows = body([{ pairs: [['triglycerides', 'alcohol', 0.7]], method: 'spearman' }]);
    expectCorrelation(rank(rows, 'triglycerides', 'alcohol'), 0.7, N, 'spearman', 'triglycerides and alcohol');
  });

  it('keeps the marginal distribution of every variable exactly as specified', () => {
    const rows = body([{ variables: ['height', 'triglycerides', 'alcohol'], matrix: [[1, 0.6, -0.5], [0.6, 1, 0.3], [-0.5, 0.3, 1]] }]);
    expectDistribution(values(rows, 'height'), continuous(density.normal(170, 9), 100, 250), 0.0001, 'height');
    expectDistribution(values(rows, 'triglycerides'), continuous(density.lognormal(3, 0.7), 0, 1000), 0.0001, 'triglycerides');
    expectDistribution(values(rows, 'alcohol'), continuous(density.gamma(4, 0.2), 0, 500), 0.0001, 'alcohol');
  });

  it('takes a matrix over the variables of a block', () => {
    const rows = body([{ variables: ['height', 'weight', 'waist'], matrix: [[1, 0.5, 0.3], [0.5, 1, -0.4], [0.3, -0.4, 1]] }]);
    expectCorrelation(rank(rows, 'height', 'weight'), 0.5, N, 'spearman', 'height and weight');
    expectCorrelation(rank(rows, 'height', 'waist'), 0.3, N, 'spearman', 'height and waist');
    expectCorrelation(rank(rows, 'weight', 'waist'), -0.4, N, 'spearman', 'weight and waist');
  });

  it('takes pairs, and leaves the pairs that are not mentioned uncorrelated', () => {
    const rows = body([{ pairs: [['height', 'weight', 0.45], ['weight', 'waist', 0.8]] }]);
    expectCorrelation(rank(rows, 'height', 'weight'), 0.45, N, 'spearman', 'height and weight');
    expectCorrelation(rank(rows, 'weight', 'waist'), 0.8, N, 'spearman', 'weight and waist');
    expectCorrelation(rank(rows, 'height', 'waist'), 0, N, 'spearman', 'height and waist');
  });

  it('gives the same data for pairs as for the matrix that says the same', () => {
    const pairs = body([{ pairs: [['height', 'weight', 0.5], ['height', 'waist', 0.3], ['weight', 'waist', -0.4]] }], 2_000);
    const matrix = body([{ variables: ['height', 'weight', 'waist'], matrix: [[1, 0.5, 0.3], [0.5, 1, -0.4], [0.3, -0.4, 1]] }], 2_000);
    expect(pairs).toEqual(matrix);
  });

  it('leaves variables outside a block uncorrelated with it', () => {
    const rows = body([{ pairs: [['height', 'weight', 0.8]] }]);
    expectCorrelation(rank(rows, 'height', 'pulse'), 0, N, 'spearman', 'height and pulse');
    expectCorrelation(rank(rows, 'weight', 'alcohol'), 0, N, 'spearman', 'weight and alcohol');
  });

  it('holds two blocks side by side, uncorrelated with each other', () => {
    const rows = body([{ pairs: [['height', 'weight', 0.6]] }, { pairs: [['triglycerides', 'alcohol', -0.4]] }]);
    expectCorrelation(rank(rows, 'height', 'weight'), 0.6, N, 'spearman', 'height and weight');
    expectCorrelation(rank(rows, 'triglycerides', 'alcohol'), -0.4, N, 'spearman', 'triglycerides and alcohol');
    expectCorrelation(rank(rows, 'height', 'alcohol'), 0, N, 'spearman', 'height and alcohol');
    expectCorrelation(rank(rows, 'weight', 'triglycerides'), 0, N, 'spearman', 'weight and triglycerides');
  });

  it('is absent without a correlations section', () => {
    const rows = body([]);
    expectCorrelation(rank(rows, 'height', 'weight'), 0, N, 'spearman', 'height and weight');
  });
});

describe('correlations: what the numbers are', () => {
  it('pearson: is the Pearson correlation of normal variables', () => {
    const rows = body([{ pairs: [['height', 'weight', 0.6]], method: 'pearson' }]);
    expectCorrelation(pearson(values(rows, 'height'), values(rows, 'weight')), 0.6, N, 'pearson', 'height and weight');
  });

  it('pearson: is the correlation of the underlying normal scores whatever the marginal distributions', () => {
    const rows = body([{ pairs: [['triglycerides', 'alcohol', 0.6]], method: 'pearson' }]);
    const scores = pearson(normalScores(values(rows, 'triglycerides')), normalScores(values(rows, 'alcohol')));
    expectCorrelation(scores, 0.6, N, 'pearson', 'normal scores of triglycerides and alcohol');
  });

  it('pearson: gives the Spearman correlation (6/π) asin(r/2)', () => {
    const rows = body([{ pairs: [['height', 'weight', 0.8]], method: 'pearson' }]);
    expectCorrelation(rank(rows, 'height', 'weight'), (6 / Math.PI) * Math.asin(0.4), N, 'spearman', 'height and weight');
  });

  it('spearman: gives normal variables the Pearson correlation 2 sin(π ρ / 6)', () => {
    const rows = body([{ pairs: [['height', 'weight', 0.8]] }]);
    expectCorrelation(pearson(values(rows, 'height'), values(rows, 'weight')), 2 * Math.sin((Math.PI * 0.8) / 6), N, 'pearson', 'height and weight');
  });

  it("kendall: achieves Kendall's tau", () => {
    const n = 8_000;
    const rows = body([{ pairs: [['height', 'weight', 0.5], ['triglycerides', 'alcohol', -0.3]], method: 'kendall' }], n);
    expectCorrelation(kendall(values(rows, 'height'), values(rows, 'weight')), 0.5, n, 'kendall', 'height and weight');
    expectCorrelation(kendall(values(rows, 'triglycerides'), values(rows, 'alcohol')), -0.3, n, 'kendall', 'triglycerides and alcohol');
  });

  it('kendall: gives the Spearman correlation of a normal copula with correlation sin(π τ / 2)', () => {
    const rows = body([{ pairs: [['height', 'weight', 0.5]], method: 'kendall' }]);
    expectCorrelation(rank(rows, 'height', 'weight'), (6 / Math.PI) * Math.asin(Math.sin(Math.PI / 4) / 2), N, 'spearman', 'height and weight');
  });

  it('the method applies to its own block only', () => {
    const rows = body([{ pairs: [['height', 'weight', 0.6]], method: 'pearson' }, { pairs: [['triglycerides', 'alcohol', 0.6]] }]);
    expectCorrelation(rank(rows, 'height', 'weight'), (6 / Math.PI) * Math.asin(0.3), N, 'spearman', 'height and weight');
    expectCorrelation(rank(rows, 'triglycerides', 'alcohol'), 0.6, N, 'spearman', 'triglycerides and alcohol');
  });
});

describe('correlations with other kinds of variable', () => {
  it('ties whole-number variables with a wide range together as asked', () => {
    const schemas = table({ age: whole(18, 110), systolic: whole(60, 260) });
    const rows = draw(schemas, { variables: { age: { mean: 55, sd: 11 }, systolic: { mean: 130, sd: 18 } }, correlations: [{ pairs: [['age', 'systolic', 0.5]] }] }, N);
    expectCorrelation(rank(rows, 'age', 'systolic'), 0.5, N, 'spearman', 'age and systolic pressure');
    expectDistribution(numbers(rows, 'age'), rounded(density.normal(55, 11), 18, 110), 1, 'age');
  });

  it('ties a date and a measurement together', () => {
    const schemas = table({ enrolled: { type: 'string', format: 'date' }, age: measure(18, 110) });
    const spec: SimulationSpec = {
      decimals: 4,
      variables: { enrolled: { dist: 'uniform', min: '2005-01-01', max: '2014-12-31' }, age: { mean: 55, sd: 11 } },
      correlations: [{ pairs: [['enrolled', 'age', 0.4]] }],
    };
    const rows = draw(schemas, spec, N);
    expectCorrelation(spearman(days(rows, 'enrolled'), values(rows, 'age')), 0.4, N, 'spearman', 'date of enrolment and age');
  });

  it('ties variables of the entries of a list together', () => {
    const schemas = table({
      visits: {
        type: 'array',
        minItems: 2,
        maxItems: 2,
        items: { type: 'object', properties: { systolic: measure(60, 260), diastolic: measure(30, 160) }, required: ['systolic', 'diastolic'], additionalProperties: false },
      },
    });
    const spec: SimulationSpec = {
      decimals: 4,
      variables: { 'visits[].systolic': { mean: 130, sd: 18 }, 'visits[].diastolic': { mean: 80, sd: 11 } },
      correlations: [{ pairs: [['visits[].systolic', 'visits[].diastolic', 0.7]] }],
    };
    const visits = draw(schemas, spec, 20_000).flatMap((row) => row.visits as Row[]);
    expectCorrelation(rank(visits, 'systolic', 'diastolic'), 0.7, visits.length, 'spearman', 'systolic and diastolic pressure');
  });

  describe('coded variables', () => {
    const SCHEMAS = table({
      pulse: measure(20, 220),
      smoker: yesNo(),
      grade: coded({ 1: 'I', 2: 'II', 3: 'III', 4: 'IV' }),
      cigarettes: { anyOf: [{ type: 'integer', minimum: 1, maximum: 60 }, { const: 0, title: 'None' }] },
    });
    const coded_ = (variables: Record<string, VariableSpec>, other: string): Row[] =>
      draw(SCHEMAS, { decimals: 4, variables: { pulse: { mean: 70, sd: 10 }, ...variables }, correlations: [{ pairs: [['pulse', other, 0.5]] }] }, N);

    it('a positive correlation raises the higher codes, if less strongly than asked', () => {
      const rows = coded_({ grade: { probabilities: { '1': 0.4, '2': 0.3, '3': 0.2, '4': 0.1 } } }, 'grade');
      const achieved = rank(rows, 'pulse', 'grade');
      expect(achieved).toBeGreaterThan(0.3);
      expect(achieved).toBeLessThan(0.5);
      expectShares(rows, 'grade', { '1': 0.4, '2': 0.3, '3': 0.2, '4': 0.1 });
    });

    it('the direction does not depend on which level of a yes/no variable is given a probability', () => {
      // { "Yes": 0.3 } and { "No": 0.7 } say the same thing.
      const no = rank(coded_({ smoker: { probabilities: { No: 0.7 } } }, 'smoker'), 'pulse', 'smoker');
      const yes = rank(coded_({ smoker: { probabilities: { Yes: 0.3 } } }, 'smoker'), 'pulse', 'smoker');
      expect(no).toBeGreaterThan(0.25);
      expect(yes).toBeGreaterThan(0.25);
    });

    it('the direction does not depend on which level of an ordered variable is given a probability', () => {
      const rows = coded_({ grade: { probabilities: { III: 0.5 } } }, 'grade');
      expectShares(rows, 'grade', { '3': 0.5, '1': 0.5 / 3, '2': 0.5 / 3, '4': 0.5 / 3 });
      expect(rank(rows, 'pulse', 'grade')).toBeGreaterThan(0.25);
    });

    it('a substantive code beside a range takes its place by value: 0 for "None" ranks below 1 to 60', () => {
      const rows = coded_({ cigarettes: { dist: 'poisson', mean: 3 } }, 'cigarettes');
      // A Poisson count with mean 3 has few enough ties for most of the correlation to survive.
      expect(rank(rows, 'pulse', 'cigarettes')).toBeGreaterThan(0.4);
    });
  });

  describe('special codes', () => {
    const SCHEMAS = table({ height: measure(100, 250), weight: measure(20, 300, REFUSED) });
    const spec: SimulationSpec = {
      decimals: 4,
      variables: { height: { mean: 170, sd: 9 }, weight: { probabilities: { Refused: 0.1 }, mean: 75, sd: 12 } },
      correlations: [{ pairs: [['height', 'weight', 0.6]] }],
    };

    it('keeps the probability of a special code and the distribution of the measurements', () => {
      const rows = draw(SCHEMAS, spec, N);
      expectShare(shares(rows, 'weight')[String(RF)] ?? 0, 0.1, N, 'share refused');
      expectDistribution(numbers(rows, 'weight', RF), continuous(density.normal(75, 12), 20, 300), 0.0001, 'weight');
      expectDistribution(values(rows, 'height'), continuous(density.normal(170, 9), 100, 250), 0.0001, 'height');
    });

    it('does not tie a special code to the other variable: those who refused their weight are as tall as the others', () => {
      const rows = draw(SCHEMAS, spec, N);
      const refused = rows.filter((row) => row.weight === RF);
      const tolerance = (Z * 9) / Math.sqrt(refused.length);
      const observed = mean(values(refused, 'height'));
      expect(Math.abs(observed - 170), `mean height of those who refused: ${observed.toFixed(2)}, expected 170 ± ${tolerance.toFixed(2)}`).toBeLessThanOrEqual(tolerance);
    });

    it('achieves the correlation among the records that hold a measurement', () => {
      const rows = draw(SCHEMAS, spec, N).filter((row) => row.weight !== RF);
      expectCorrelation(rank(rows, 'height', 'weight'), 0.6, rows.length, 'spearman', 'height and measured weight');
    });

    it('achieves a negative correlation among the records that hold a measurement', () => {
      const negative: SimulationSpec = { ...spec, correlations: [{ pairs: [['height', 'weight', -0.6]] }] };
      const rows = draw(SCHEMAS, negative, N);
      expectShare(shares(rows, 'weight')[String(RF)] ?? 0, 0.1, N, 'share refused');
      const measured = rows.filter((row) => row.weight !== RF);
      expectCorrelation(rank(measured, 'height', 'weight'), -0.6, measured.length, 'spearman', 'height and measured weight');
    });

    it('the check report compares the correlation asked for with the one among the records that hold a measurement', () => {
      const checked = report(SCHEMAS, spec, 8_000);
      expect(checked.issues.filter((issue) => issue.severity !== 'info')).toEqual([]);
      const [entry] = checked.correlations;
      expect(entry?.specified).toBe(0.6);
      expect(entry?.n).toBeLessThan(8_000 * 0.95);
      expect(entry?.n).toBeGreaterThan(8_000 * 0.85);
      expectCorrelation(entry?.simulated ?? Number.NaN, 0.6, entry?.n ?? 0, 'spearman', 'height and measured weight in the report');
    });

    describe('with cases', () => {
      const BY_SEX = table({ sex: coded({ 1: 'Male', 2: 'Female' }), height: measure(100, 250), weight: measure(20, 300, REFUSED) });
      const bySex: SimulationSpec = {
        decimals: 4,
        variables: {
          height: { mean: 170, sd: 9 },
          weight: {
            probabilities: { Refused: 0.1 },
            sd: 12,
            cases: [
              { when: { sex: 'Male' }, mean: 85 },
              { when: { sex: 'Female' }, mean: 70, probabilities: { Refused: 0.3 } },
            ],
          },
        },
        correlations: [{ pairs: [['height', 'weight', 0.6]] }],
      };

      it('every group keeps its own share of the special code, and those who refused are as tall as the others', () => {
        const rows = draw(BY_SEX, bySex, N);
        const men = rows.filter((row) => row.sex === 1);
        const women = rows.filter((row) => row.sex === 2);
        expectShare(shares(men, 'weight')[String(RF)] ?? 0, 0.1, men.length, 'share of men who refused');
        expectShare(shares(women, 'weight')[String(RF)] ?? 0, 0.3, women.length, 'share of women who refused');
        const refused = rows.filter((row) => row.weight === RF);
        const tolerance = (Z * 9) / Math.sqrt(refused.length);
        expect(Math.abs(mean(values(refused, 'height')) - 170)).toBeLessThanOrEqual(tolerance);
      });

      it('the correlation holds within each group, around the mean of the group', () => {
        const rows = draw(BY_SEX, bySex, N).filter((row) => row.weight !== RF);
        for (const [sex, name, centre] of [[1, 'men', 85], [2, 'women', 70]] as const) {
          const group = rows.filter((row) => row.sex === sex);
          expectCorrelation(rank(group, 'height', 'weight'), 0.6, group.length, 'spearman', `height and measured weight of ${name}`);
          expectDistribution(values(group, 'weight'), continuous(density.normal(centre, 12), 20, 300), 0.0001, `weight of ${name}`);
        }
      });
    });

    it('a measurement that follows a regression model: the code stays independent, and the scatter around the model carries the correlation', () => {
      const schemas = table({ sex: coded({ 1: 'Male', 2: 'Female' }), height: measure(100, 250), weight: measure(20, 300, REFUSED) });
      const modelled: SimulationSpec = {
        decimals: 4,
        variables: {
          height: { mean: 170, sd: 9 },
          weight: { probabilities: { Refused: 0.1 }, model: { type: 'linear', intercept: 85, sd: 12, terms: [{ variable: 'sex', level: 'Female', beta: -15 }] } },
        },
        correlations: [{ pairs: [['height', 'weight', 0.6]] }],
      };
      const rows = draw(schemas, modelled, N);
      expectShare(shares(rows, 'weight')[String(RF)] ?? 0, 0.1, N, 'share refused');
      const refused = rows.filter((row) => row.weight === RF);
      const tolerance = (Z * 9) / Math.sqrt(refused.length);
      expect(Math.abs(mean(values(refused, 'height')) - 170)).toBeLessThanOrEqual(tolerance);
      // Within a sex the model adds a constant, so the correlation is the one asked for.
      for (const sex of [1, 2]) {
        const group = rows.filter((row) => row.sex === sex && row.weight !== RF);
        expectCorrelation(rank(group, 'height', 'weight'), 0.6, group.length, 'spearman', `height and measured weight, sex ${sex}`);
      }
    });
  });
});

describe('correlations: messages', () => {
  it('replaces a matrix that cannot hold by the nearest valid one, with a warning', () => {
    const impossible: CorrelationSpec[] = [{ variables: ['height', 'weight', 'waist'], matrix: [[1, 0.9, -0.9], [0.9, 1, 0.9], [-0.9, 0.9, 1]] }];
    expectSpecWarning(BODY, { variables: MARGINALS, correlations: impossible }, 'correlations-inconsistent', 'correlations[0]');
    const rows = body(impossible);
    // The nearest valid matrix keeps the direction of every pair.
    expect(rank(rows, 'height', 'weight')).toBeGreaterThan(0.3);
    expect(rank(rows, 'weight', 'waist')).toBeGreaterThan(0.3);
    expect(rank(rows, 'height', 'waist')).toBeLessThan(-0.3);
  });

  it('warns about pairs that cannot hold together', () => {
    const impossible: CorrelationSpec[] = [{ pairs: [['height', 'weight', 0.95], ['weight', 'waist', 0.95], ['height', 'waist', -0.95]] }];
    expectSpecWarning(BODY, { variables: MARGINALS, correlations: impossible }, 'correlations-inconsistent', 'correlations[0]');
  });

  it('raises nothing for a matrix that can hold', () => {
    expectAccepted(BODY, { variables: MARGINALS, correlations: [{ variables: ['height', 'weight', 'waist'], matrix: [[1, 0.5, 0.3], [0.5, 1, 0.4], [0.3, 0.4, 1]] }] });
  });

  it('reports a variable that is in two blocks', () => {
    expectSpecError(BODY, { variables: MARGINALS, correlations: [{ pairs: [['height', 'weight', 0.5]] }, { pairs: [['height', 'waist', 0.5]] }] }, 'conflict', 'correlations[1]');
  });

  it('reports a variable that does not exist and suggests the one that was meant', () => {
    const issue = expectSpecError(BODY, { correlations: [{ pairs: [['height', 'wieght', 0.5]] }] }, 'unknown-variable', 'correlations[0]');
    expect(issue.hint ?? issue.message).toContain('weight');
  });

  it('warns that a correlation has no effect on a variable that is computed or fixed', () => {
    const computed: SimulationSpec = { variables: { ...MARGINALS, waist: { formula: 'weight + 10' } }, correlations: [{ pairs: [['height', 'waist', 0.5]] }] };
    expectSpecWarning(BODY, computed, 'correlation-ignored', 'correlations[0]');
    const fixed: SimulationSpec = { variables: { ...MARGINALS, waist: { value: 90 } }, correlations: [{ pairs: [['height', 'waist', 0.5]] }] };
    expectSpecWarning(BODY, fixed, 'correlation-ignored', 'correlations[0]');
  });

  const faulty: Array<[name: string, correlations: unknown]> = [
    ['a correlation above 1', [{ pairs: [['height', 'weight', 1.5]] }]],
    ['a correlation that is not a number', [{ pairs: [['height', 'weight', 'strong']] }]],
    ['a pair without a correlation', [{ pairs: [['height', 'weight']] }]],
    ['a variable paired with itself', [{ pairs: [['height', 'height', 0.5]] }]],
    ['a matrix that is not symmetric', [{ variables: ['height', 'weight'], matrix: [[1, 0.5], [0.3, 1]] }]],
    ['a matrix whose diagonal is not 1', [{ variables: ['height', 'weight'], matrix: [[2, 0.5], [0.5, 1]] }]],
    ['a matrix of the wrong size', [{ variables: ['height', 'weight', 'waist'], matrix: [[1, 0.5], [0.5, 1]] }]],
    ['a matrix without variables', [{ matrix: [[1, 0.5], [0.5, 1]] }]],
    ['a method that does not exist', [{ pairs: [['height', 'weight', 0.5]], method: 'kendal' }]],
    ['a block without pairs or matrix', [{}]],
    ['a correlations section that is not a list', { pairs: [['height', 'weight', 0.5]] }],
    ['a block that is not an object', [null]],
    ['pairs that are not a list of pairs', [{ pairs: [null] }]],
    ['a variable given as a number', [{ variables: ['height', 7], matrix: [[1, 0.5], [0.5, 1]] }]],
    ['a variable listed twice in a block with a matrix', [{ variables: ['height', 'height'], matrix: [[1, 0.5], [0.5, 1]] }]],
    ['a correlation given twice for the same pair', [{ pairs: [['height', 'weight', 0.5], ['weight', 'height', 0.3]] }]],
    ['pairs and a matrix in one block', [{ pairs: [['height', 'weight', 0.5]], variables: ['height', 'weight'], matrix: [[1, 0.5], [0.5, 1]] }]],
    ['a matrix whose rows are not lists', [{ variables: ['height', 'weight'], matrix: [1, 0.5] }]],
  ];
  for (const [name, correlations] of faulty) {
    it(`reports ${name}`, () => {
      expectSpecError(BODY, { variables: MARGINALS, correlations: correlations as CorrelationSpec[] }, 'bad-correlations', 'correlations');
    });
  }

  it('says which pair holds a correlation that is not between -1 and 1', () => {
    const issue = expectSpecError(BODY, { variables: MARGINALS, correlations: [{ pairs: [['height', 'weight', 0.5], ['weight', 'waist', -1.2]] }] }, 'bad-correlations', 'correlations[0].pairs');
    expect(issue.message).toContain('weight');
    expect(issue.message).toContain('waist');
    expect(issue.message).toContain('-1.2');
  });

  it('reports an unknown key of a block and suggests the one that was meant', () => {
    const issue = expectSpecError(BODY, { correlations: [{ pair: [['height', 'weight', 0.5]] } as never] }, 'unknown-key', 'correlations[0]');
    expect(issue.hint ?? issue.message).toContain('"pairs"');
  });

  it('reports variables that do not belong to the same record', () => {
    const schemas = table({
      height: measure(100, 250),
      visits: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'object', properties: { weight: measure(20, 300) }, required: ['weight'], additionalProperties: false } },
    });
    expectSpecError(schemas, { correlations: [{ pairs: [['height', 'visits[].weight', 0.5]] }] }, 'bad-correlations', 'correlations[0]');
  });

  it('shows asked against simulated for every pair in the check report', () => {
    const checked = report(BODY, { decimals: 4, variables: MARGINALS, correlations: [{ pairs: [['height', 'weight', 0.6], ['weight', 'waist', -0.3]] }] }, 5_000);
    expect(checked.ok).toBe(true);
    const pairs = checked.correlations.map((entry) => ({ pair: [entry.a, entry.b].sort().join(' and '), ...entry }));
    const first = pairs.find((entry) => entry.pair === 'height and weight');
    const second = pairs.find((entry) => entry.pair === 'waist and weight');
    expect(first?.specified).toBe(0.6);
    expect(second?.specified).toBe(-0.3);
    expect(first?.method).toBe('spearman');
    expectCorrelation(first?.simulated ?? Number.NaN, 0.6, first?.n ?? 0, 'spearman', 'height and weight in the report');
    expectCorrelation(second?.simulated ?? Number.NaN, -0.3, second?.n ?? 0, 'spearman', 'weight and waist in the report');
  });

  it('lists the variables in the order of drawing, and none of the numbers it draws for itself', () => {
    // Special codes beside a correlated measurement are decided by a number of the record's own: that is not a variable.
    const schemas = table({ height: measure(120, 220, REFUSED), weight: measure(30, 200, REFUSED) });
    const spec: SimulationSpec = {
      variables: { height: { probabilities: { '-999': 0.1 }, mean: 170, sd: 9 }, weight: { probabilities: { '-999': 0.1 }, mean: 75, sd: 12 } },
      correlations: [{ pairs: [['height', 'weight', 0.5]] }],
    };
    const checked = report(schemas, spec, 2_000);
    expect(checked.ok).toBe(true);
    expect([...checked.order].sort()).toEqual(['height', 'weight']);
    // The codes are there all the same, in the shares asked for.
    const rows = draw(schemas, spec, 4_000);
    expectShare(rows.filter((row) => row.height === RF).length / rows.length, 0.1, rows.length, 'height refused');
    expectShare(rows.filter((row) => row.weight === RF).length / rows.length, 0.1, rows.length, 'weight refused');
  });
});
