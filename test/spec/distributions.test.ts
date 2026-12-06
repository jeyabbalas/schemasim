/**
 * Distributions of numbers and dates: every family against its theoretical distribution after
 * truncation to the values the schema allows; whole-number and decimal variables; `decimals`;
 * dates; the shortcuts from summary statistics; and the errors for parameters that are
 * incomplete or impossible.
 *
 * The theoretical moments and distribution functions come from test/spec/theory.ts, which
 * integrates the textbook densities numerically and shares no code with the library.
 */
import { describe, expect, it } from 'vitest';
import type { VariableSpec } from '../../src/index.js';
import {
  REFUSED,
  RF,
  days,
  draw,
  expectAccepted,
  expectDecimals,
  expectDistribution,
  expectShare,
  expectShareOf,
  expectShares,
  expectSpecError,
  expectSpecWarning,
  measure,
  numbers,
  shares,
  special,
  table,
  whole,
} from './helpers.js';
import type { Row, Schema } from './helpers.js';
import { continuous, dayNumber, density, discrete, isoDate, logGamma, mass, mean, rounded, sd, shareAtOrBelow } from './theory.js';
import type { Density, Mass, Theory } from './theory.js';

const N = 30_000;

/** The interquartile range of a normal distribution, in standard deviations. */
const IQR_SDS = 2 * 0.6744897501960817;

/** One decimal variable `x` with the given entry, written with two decimals; returns its values. */
function decimalValues(range: [number, number], entry: VariableSpec, n = N): number[] {
  const rows = draw(table({ x: measure(range[0], range[1]) }), { decimals: 2, variables: { x: entry } }, n);
  return numbers(rows, 'x');
}

/** One whole-number variable `x` with the given entry; returns its values. */
function wholeValues(range: [number, number], entry: VariableSpec, n = N): number[] {
  const rows = draw(table({ x: whole(range[0], range[1]) }), { variables: { x: entry } }, n);
  const values = numbers(rows, 'x');
  expect(values.every((value) => Number.isInteger(value))).toBe(true);
  return values;
}

interface ContinuousCase {
  name: string;
  /** The range the schema allows. */
  range: [number, number];
  entry: VariableSpec;
  density: Density;
  /** Where the distribution lives within the schema's range, when that is narrower. */
  support?: [number, number];
}

const lognormalOf = (m: number, s: number): Density => {
  const variance = Math.log(1 + (s / m) ** 2);
  return density.lognormal(Math.log(m) - variance / 2, Math.sqrt(variance));
};
const gammaOf = (m: number, s: number): Density => density.gamma((m / s) ** 2, m / s ** 2);
const betaOf = (m: number, s: number): Density => {
  const nu = (m * (1 - m)) / s ** 2 - 1;
  return density.beta(m * nu, (1 - m) * nu);
};
const weibullMean = (shape: number, scale: number): number => scale * Math.exp(logGamma(1 + 1 / shape));
const weibullSd = (shape: number, scale: number): number => scale * Math.sqrt(Math.exp(logGamma(1 + 2 / shape)) - Math.exp(logGamma(1 + 1 / shape)) ** 2);

const HISTOGRAM_BINS = [
  { min: 0, max: 10, weight: 1 },
  { min: 10, max: 20, weight: 3 },
  { min: 30, max: 50, weight: 2 },
];
const QUANTILE_POINTS: Array<[number, number]> = [
  [0, 15],
  [0.1, 19.5],
  [0.5, 26],
  [0.9, 35],
  [1, 60],
];

const CONTINUOUS: ContinuousCase[] = [
  { name: 'normal from mean and sd', range: [0, 100], entry: { dist: 'normal', mean: 50, sd: 10 }, density: density.normal(50, 10) },
  { name: 'normal from median and quartiles', range: [0, 100], entry: { dist: 'normal', median: 50, iqr: [43, 57] }, density: density.normal(50, 14 / IQR_SDS) },
  { name: 'lognormal from the mean and sd of the logarithm', range: [0, 500], entry: { dist: 'lognormal', meanlog: 3, sdlog: 0.5 }, density: density.lognormal(3, 0.5) },
  { name: 'lognormal from the mean and sd of the variable itself', range: [0, 500], entry: { dist: 'lognormal', mean: 30, sd: 12 }, density: lognormalOf(30, 12) },
  { name: 'lognormal from median and quartiles', range: [0, 1000], entry: { dist: 'lognormal', median: 20, iqr: [10, 40] }, density: density.lognormal(Math.log(20), Math.log(4) / IQR_SDS) },
  { name: 'lognormal from the median and the sd of the logarithm', range: [0, 1000], entry: { dist: 'lognormal', median: 40, sdlog: 0.6 }, density: density.lognormal(Math.log(40), 0.6) },
  { name: 'uniform between min and max', range: [0, 100], entry: { dist: 'uniform', min: 20, max: 60 }, density: density.uniform(20, 60), support: [20, 60] },
  { name: "uniform over the schema's range when min and max are not given", range: [10, 30], entry: { dist: 'uniform' }, density: density.uniform(10, 30) },
  { name: 'triangular from min, mode and max', range: [0, 100], entry: { dist: 'triangular', min: 10, mode: 30, max: 90 }, density: density.triangular(10, 30, 90), support: [10, 90] },
  { name: "triangular over the schema's range", range: [0, 100], entry: { dist: 'triangular', mode: 80 }, density: density.triangular(0, 80, 100) },
  { name: 'pert from min, mode and max', range: [0, 100], entry: { dist: 'pert', min: 10, mode: 30, max: 90 }, density: density.pert(10, 30, 90), support: [10, 90] },
  { name: 'exponential from mean', range: [0, 200], entry: { dist: 'exponential', mean: 12 }, density: density.exponential(12) },
  { name: 'exponential from rate', range: [0, 200], entry: { dist: 'exponential', rate: 0.25 }, density: density.exponential(4) },
  { name: 'exponential from median', range: [0, 200], entry: { dist: 'exponential', median: 5 }, density: density.exponential(5 / Math.LN2) },
  { name: 'gamma from mean and sd', range: [0, 200], entry: { dist: 'gamma', mean: 20, sd: 10 }, density: gammaOf(20, 10) },
  { name: 'gamma from shape and rate', range: [0, 200], entry: { dist: 'gamma', shape: 3, rate: 0.5 }, density: density.gamma(3, 0.5) },
  { name: 'gamma from shape and scale', range: [0, 200], entry: { dist: 'gamma', shape: 3, scale: 4 }, density: density.gamma(3, 0.25) },
  { name: 'beta from alpha and beta, on min to max', range: [0, 100], entry: { dist: 'beta', alpha: 2, beta: 5, min: 10, max: 60 }, density: density.beta(2, 5, 10, 60), support: [10, 60] },
  { name: 'beta from mean and sd', range: [0, 1], entry: { dist: 'beta', mean: 0.3, sd: 0.1, decimals: 4 }, density: betaOf(0.3, 0.1) },
  { name: 'weibull from shape and scale', range: [0, 200], entry: { dist: 'weibull', shape: 1.3, scale: 9 }, density: density.weibull(1.3, 9) },
  { name: 'weibull from shape and median', range: [0, 200], entry: { dist: 'weibull', shape: 2, median: 10 }, density: density.weibull(2, 10 / Math.sqrt(Math.LN2)) },
  { name: 'weibull from mean and sd', range: [0, 400], entry: { dist: 'weibull', mean: weibullMean(1.5, 20), sd: weibullSd(1.5, 20) }, density: density.weibull(1.5, 20) },
  { name: 'logistic from mean and sd', range: [0, 100], entry: { dist: 'logistic', mean: 50, sd: 8 }, density: density.logistic(50, (8 * Math.sqrt(3)) / Math.PI) },
  { name: 'logistic from mean and scale', range: [0, 100], entry: { dist: 'logistic', mean: 50, scale: 4 }, density: density.logistic(50, 4) },
  { name: 't from degrees of freedom, mean and scale', range: [0, 100], entry: { dist: 't', df: 10, mean: 50, scale: 4 }, density: density.studentT(10, 50, 4) },
  { name: 'histogram from bins with relative weights', range: [0, 100], entry: { dist: 'histogram', bins: HISTOGRAM_BINS }, density: density.histogram(HISTOGRAM_BINS), support: [0, 50] },
  {
    name: 'quantiles, joined by straight lines, from min to max',
    range: [0, 100],
    entry: { dist: 'quantiles', quantiles: { '0.1': 19.5, '0.5': 26, '0.9': 35 }, min: 15, max: 60 },
    density: density.quantiles(QUANTILE_POINTS),
    support: [15, 60],
  },
  {
    name: "quantiles that end at the schema's range when min and max are not given",
    range: [15, 60],
    entry: { dist: 'quantiles', quantiles: { '0.1': 19.5, '0.5': 26, '0.9': 35 } },
    density: density.quantiles(QUANTILE_POINTS),
  },
  {
    name: 'quantiles with percentages as keys',
    range: [15, 60],
    entry: { dist: 'quantiles', quantiles: { '10%': 19.5, '50%': 26, '90%': 35 } },
    density: density.quantiles(QUANTILE_POINTS),
  },
];

interface CountCase {
  name: string;
  range: [number, number];
  entry: VariableSpec;
  mass: Mass;
}

const COUNTS: CountCase[] = [
  { name: 'poisson from mean', range: [0, 50], entry: { dist: 'poisson', mean: 2.6 }, mass: mass.poisson(2.6) },
  { name: 'binomial from size and prob', range: [0, 10], entry: { dist: 'binomial', size: 10, prob: 0.6 }, mass: mass.binomial(10, 0.6) },
  { name: 'negative binomial from size and prob', range: [0, 200], entry: { dist: 'negbinomial', size: 3, prob: 0.25 }, mass: mass.negbinomial(3, 0.25) },
  { name: 'negative binomial from mean and size (variance = mean + mean² / size)', range: [0, 200], entry: { dist: 'negbinomial', mean: 14, size: 3 }, mass: mass.negbinomial(3, 3 / 17) },
  { name: 'negative binomial from mean and sd', range: [0, 200], entry: { dist: 'negbinomial', mean: 6, sd: 4 }, mass: mass.negbinomial(3.6, 0.375) },
  { name: 'geometric from prob (failures before the first success)', range: [0, 200], entry: { dist: 'geometric', prob: 0.2 }, mass: mass.geometric(0.2) },
  { name: 'geometric from mean', range: [0, 200], entry: { dist: 'geometric', mean: 4 }, mass: mass.geometric(0.2) },
];

const ROUNDED: ContinuousCase[] = [
  { name: 'normal', range: [18, 90], entry: { mean: 55, sd: 10 }, density: density.normal(55, 10) },
  { name: 'lognormal', range: [0, 400], entry: { dist: 'lognormal', median: 40, sdlog: 0.6 }, density: density.lognormal(Math.log(40), 0.6) },
  { name: 'gamma', range: [0, 200], entry: { dist: 'gamma', mean: 12, sd: 6 }, density: gammaOf(12, 6) },
  { name: 'weibull', range: [0, 200], entry: { dist: 'weibull', shape: 1.3, scale: 9 }, density: density.weibull(1.3, 9) },
  { name: 'logistic', range: [0, 100], entry: { dist: 'logistic', mean: 50, sd: 8 }, density: density.logistic(50, (8 * Math.sqrt(3)) / Math.PI) },
  { name: 'exponential', range: [0, 200], entry: { dist: 'exponential', mean: 12 }, density: density.exponential(12) },
];

describe('distribution families on a variable with decimals', () => {
  for (const item of CONTINUOUS) {
    it(`${item.name}: mean, spread and percentiles follow the theoretical distribution`, () => {
      const [lo, hi] = item.support ?? item.range;
      const step = item.entry.decimals !== undefined ? 10 ** -item.entry.decimals : 0.01;
      expectDistribution(decimalValues(item.range, item.entry), continuous(item.density, lo, hi), step, item.name);
    });
  }

  it('t: `sd` is the standard deviation of the variable, as for every other family', () => {
    // A t distribution with 10 degrees of freedom and scale s has standard deviation s √(10/8).
    const values = decimalValues([0, 100], { dist: 't', df: 10, mean: 50, sd: 4 });
    expectDistribution(values, continuous(density.studentT(10, 50, 4 / Math.sqrt(10 / 8)), 0, 100), 0.01, 't with sd 4');
  });

  it('t: with two degrees of freedom or fewer there is no standard deviation, so `sd` is refused and `scale` asked for', () => {
    const schemas = table({ x: measure(0, 100) });
    for (const df of [1, 2]) {
      const issue = expectSpecError(schemas, { variables: { x: { dist: 't', df, mean: 50, sd: 4 } } }, 'bad-distribution', 'variables.x');
      expect(`${issue.message} ${issue.hint ?? ''}`).toContain('"scale"');
    }
    expectAccepted(schemas, { variables: { x: { dist: 't', df: 2, mean: 50, scale: 4 } } });
    expectAccepted(schemas, { variables: { x: { dist: 't', df: 2.5, mean: 50, sd: 4 } } });
  });

  it('t: `scale` wins when both `scale` and `sd` are given', () => {
    const values = decimalValues([0, 100], { dist: 't', df: 10, mean: 50, scale: 4, sd: 9 });
    expectDistribution(values, continuous(density.studentT(10, 50, 4), 0, 100), 0.01, 't with scale 4');
  });

  it('beta: lies on 0 to 1 unless min and max say otherwise', () => {
    // docs/specification.md: "beta | alpha, beta · mean, sd; on min to max (default 0 to 1)"
    const values = decimalValues([0, 100], { dist: 'beta', alpha: 2, beta: 5, decimals: 4 });
    expectDistribution(values, continuous(density.beta(2, 5), 0, 1), 0.0001, 'beta(2, 5)');
  });

  it('beta: a mean and sd in the units of another range need that range as min and max', () => {
    // A percentage: mean 30, sd 10 on 0 to 100 is beta(6, 14) stretched to that range.
    const schemas = table({ x: measure(0, 100) });
    const issue = expectSpecError(schemas, { variables: { x: { dist: 'beta', mean: 30, sd: 10 } } }, 'bad-distribution', 'variables.x');
    expect(`${issue.message} ${issue.hint ?? ''}`).toMatch(/"min" and "max"/);
    const values = decimalValues([0, 100], { dist: 'beta', mean: 30, sd: 10, min: 0, max: 100 });
    expectDistribution(values, continuous(density.beta(6, 14, 0, 100), 0, 100), 0.01, 'beta with mean 30 and sd 10 on 0 to 100');
  });

  it('beta: one of min and max alone moves that end only', () => {
    const values = decimalValues([0, 100], { dist: 'beta', alpha: 2, beta: 5, max: 50 });
    expectDistribution(values, continuous(density.beta(2, 5, 0, 50), 0, 50), 0.01, 'beta(2, 5) on 0 to 50');
  });

  it('beta from alpha and beta on a variable that runs from 0 to 1', () => {
    const rows = draw(table({ x: measure(0, 1) }), { variables: { x: { dist: 'beta', alpha: 2, beta: 5, decimals: 4 } } }, N);
    expectDistribution(numbers(rows, 'x'), continuous(density.beta(2, 5), 0, 1), 0.0001, 'beta(2, 5)');
  });

  it('quantiles: the simulated values have the quantiles that were given', () => {
    const values = decimalValues([0, 100], { quantiles: { '0.1': 19.5, '0.25': 22, '0.5': 26, '0.75': 30, '0.9': 35 } });
    for (const [p, x] of [[0.1, 19.5], [0.25, 22], [0.5, 26], [0.75, 30], [0.9, 35]] as const) {
      expectShare(shareAtOrBelow(values, x + 0.005), p, values.length, `share at or below ${x}`);
    }
  });

  it('histogram: each bin receives its share of the weights, and values are spread evenly within a bin', () => {
    const values = decimalValues([0, 100], { bins: HISTOGRAM_BINS });
    expectShare(shareAtOrBelow(values, 9.995), 1 / 6, values.length, 'share in the bin 0 to 10');
    expectShare(shareAtOrBelow(values, 19.995) - shareAtOrBelow(values, 9.995), 3 / 6, values.length, 'share in the bin 10 to 20');
    expectShare(values.filter((x) => x > 20 && x < 30).length / values.length, 0, values.length, 'share between the bins');
    expectShare(shareAtOrBelow(values, 14.995) - shareAtOrBelow(values, 9.995), 1.5 / 6, values.length, 'share in the lower half of the bin 10 to 20');
  });
});

describe('count families on a whole-number variable', () => {
  for (const item of COUNTS) {
    it(`${item.name}: mean, spread and percentiles follow the theoretical distribution`, () => {
      expectDistribution(wholeValues(item.range, item.entry), discrete(item.mass, item.range[0], item.range[1]), 1, item.name);
    });
  }

  it('binomial cut to a narrower range keeps the relative frequencies of the values that remain', () => {
    const values = wholeValues([3, 8], { dist: 'binomial', size: 10, prob: 0.6 });
    const theory = discrete(mass.binomial(10, 0.6), 3, 8);
    expectDistribution(values, theory, 1, 'binomial on 3 to 8');
    const rows = values.map((x) => ({ x }));
    const total = [3, 4, 5, 6, 7, 8].reduce((sum, k) => sum + mass.binomial(10, 0.6)(k), 0);
    expectShares(rows, 'x', Object.fromEntries([3, 4, 5, 6, 7, 8].map((k) => [String(k), mass.binomial(10, 0.6)(k) / total])));
  });
});

describe('continuous families on a whole-number variable', () => {
  for (const item of ROUNDED) {
    it(`${item.name}: whole numbers whose frequencies follow the distribution`, () => {
      expectDistribution(wholeValues(item.range, item.entry), rounded(item.density, item.range[0], item.range[1]), 1, item.name);
    });
  }

  it('uniform: every whole number from min to max is equally likely', () => {
    const range = wholeValues([1, 6], { dist: 'uniform', min: 2, max: 5 }).map((x) => ({ x }));
    expectShares(range, 'x', { '2': 0.25, '3': 0.25, '4': 0.25, '5': 0.25 });
    const die = wholeValues([1, 6], { dist: 'uniform' }).map((x) => ({ x }));
    expectShares(die, 'x', { '1': 1 / 6, '2': 1 / 6, '3': 1 / 6, '4': 1 / 6, '5': 1 / 6, '6': 1 / 6 });
  });

  it('histogram with bands of whole numbers: each band receives its share of the weights', () => {
    const values = wholeValues([0, 19], {
      bins: [
        { min: 0, max: 4, weight: 1 },
        { min: 5, max: 9, weight: 3 },
        { min: 10, max: 19, weight: 2 },
      ],
    });
    expectShare(values.filter((x) => x <= 4).length / values.length, 1 / 6, values.length, 'share from 0 to 4');
    expectShare(values.filter((x) => x >= 5 && x <= 9).length / values.length, 3 / 6, values.length, 'share from 5 to 9');
    expectShare(values.filter((x) => x >= 10).length / values.length, 2 / 6, values.length, 'share from 10 to 19');
  });
});

describe('shortcuts from summary statistics', () => {
  it('mean and sd give a normal distribution', () => {
    expectDistribution(decimalValues([0, 200], { mean: 56, sd: 11 }), continuous(density.normal(56, 11), 0, 200), 0.01, 'mean 56, sd 11');
  });

  it('a median with quartiles at equal distances gives a normal distribution', () => {
    const values = decimalValues([0, 200], { median: 60, iqr: [52, 68] });
    expectDistribution(values, continuous(density.normal(60, 16 / IQR_SDS), 0, 200), 0.01, 'median 60, quartiles 52 and 68');
    expectShare(shareAtOrBelow(values, 52), 0.25, values.length, 'share at or below the lower quartile');
    expectShare(shareAtOrBelow(values, 68), 0.75, values.length, 'share at or below the upper quartile');
  });

  it('a median with the upper quartile further away gives a lognormal distribution', () => {
    const values = decimalValues([0, 2000], { median: 20, iqr: [10, 40] });
    expectDistribution(values, continuous(density.lognormal(Math.log(20), Math.log(4) / IQR_SDS), 0, 2000), 0.01, 'median 20, quartiles 10 and 40');
    expectShare(shareAtOrBelow(values, 10), 0.25, values.length, 'share at or below the lower quartile');
    expectShare(shareAtOrBelow(values, 20), 0.5, values.length, 'share at or below the median');
    expectShare(shareAtOrBelow(values, 40), 0.75, values.length, 'share at or below the upper quartile');
  });

  it('a skewed median and quartiles keep the median where it was put', () => {
    const values = decimalValues([0, 100], { median: 1.4, iqr: [1.0, 2.1] });
    expectShare(shareAtOrBelow(values, 1.4), 0.5, values.length, 'share at or below the median');
    expect(mean(values)).toBeGreaterThan(1.5);
  });

  it("a mode alone gives a PERT distribution over the schema's range", () => {
    expectDistribution(decimalValues([0, 100], { mode: 30 }), continuous(density.pert(0, 30, 100), 0, 100), 0.01, 'mode 30');
  });

  it('a mode with min and max gives a PERT distribution between them', () => {
    expectDistribution(decimalValues([0, 100], { min: 10, mode: 30, max: 90 }), continuous(density.pert(10, 30, 90), 10, 90), 0.01, 'mode 30 between 10 and 90');
  });

  it('a mean alone gives a Poisson distribution for a whole-number variable', () => {
    expectDistribution(wholeValues([0, 50], { mean: 2.6 }), discrete(mass.poisson(2.6), 0, 50), 1, 'mean 2.6');
  });

  it('a mean alone is not enough for a variable with decimals', () => {
    expectSpecError(table({ x: measure(0, 100) }), { variables: { x: { mean: 50 } } }, 'incomplete-distribution', 'variables.x');
  });

  it('bins alone give a histogram, quantiles alone a distribution through the quantiles', () => {
    expectDistribution(decimalValues([0, 100], { bins: HISTOGRAM_BINS }), continuous(density.histogram(HISTOGRAM_BINS), 0, 50), 0.01, 'bins');
    expectDistribution(decimalValues([15, 60], { quantiles: { '0.1': 19.5, '0.5': 26, '0.9': 35 } }), continuous(density.quantiles(QUANTILE_POINTS), 15, 60), 0.01, 'quantiles');
  });

  describe('only min and max', () => {
    it('spreads a variable with decimals evenly between them', () => {
      expectDistribution(decimalValues([0, 100], { min: 20, max: 30 }), continuous(density.uniform(20, 30), 20, 30), 0.01, 'between 20 and 30');
    });

    it('makes every whole number between them equally likely', () => {
      const rows = wholeValues([1, 6], { min: 2, max: 5 }).map((x) => ({ x }));
      expectShares(rows, 'x', { '2': 0.25, '3': 0.25, '4': 0.25, '5': 0.25 });
    });

    it('bound the substantive codes of a measurement too: with min 10, no record holds 0 for "None"', () => {
      const schemas = table({ cigarettes: { anyOf: [{ type: 'integer', minimum: 1, maximum: 60 }, { const: 0, title: 'None' }] } });
      const rows = draw(schemas, { variables: { cigarettes: { min: 10, max: 20 } } }, N);
      expectDistribution(numbers(rows, 'cigarettes'), discrete(() => 1, 10, 20), 1, 'cigarettes between 10 and 20');
    });

    it('accepts min alone or max alone', () => {
      expectDistribution(decimalValues([0, 100], { min: 80 }), continuous(density.uniform(80, 100), 80, 100), 0.01, 'at least 80');
      expectDistribution(decimalValues([0, 100], { max: 40 }), continuous(density.uniform(0, 40), 0, 40), 0.01, 'at most 40');
    });
  });
});

describe('the range the schema allows is never left', () => {
  it("cuts a normal distribution to the schema's range and keeps its shape within", () => {
    expectDistribution(decimalValues([40, 70], { mean: 50, sd: 10 }), continuous(density.normal(50, 10), 40, 70), 0.01, 'normal on 40 to 70');
  });

  it('cuts a distribution to whole numbers within a narrow range', () => {
    expectDistribution(wholeValues([50, 62], { mean: 55, sd: 10 }), rounded(density.normal(55, 10), 50, 62), 1, 'normal on 50 to 62');
  });

  it('cuts a count distribution to the range', () => {
    expectDistribution(wholeValues([1, 4], { dist: 'poisson', mean: 2.6 }), discrete(mass.poisson(2.6), 1, 4), 1, 'poisson on 1 to 4');
  });

  it('honours exclusive bounds, also after rounding', () => {
    const schemas = table({ x: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 2 } });
    const rows = draw(schemas, { variables: { x: { dist: 'exponential', mean: 0.2, decimals: 1 } } }, N);
    const values = numbers(rows, 'x');
    expect(Math.min(...values)).toBeGreaterThan(0);
    expect(Math.max(...values)).toBeLessThan(2);
    expectDecimals(values, 1, 'x');
  });

  it('follows the multipleOf of the schema', () => {
    const schemas = table({ x: { type: 'number', minimum: 0, maximum: 100, multipleOf: 0.5 } });
    const values = numbers(draw(schemas, { variables: { x: { mean: 50, sd: 10 } } }, N), 'x');
    expect(values.every((x) => Number.isInteger(x * 2))).toBe(true);
    expectDistribution(values, continuous(density.normal(50, 10), 0, 100), 0.5, 'normal in steps of 0.5');
  });

  it('follows a multipleOf of 5 on a whole-number variable', () => {
    const schemas = table({ x: { type: 'integer', minimum: 0, maximum: 100, multipleOf: 5 } });
    const values = numbers(draw(schemas, { variables: { x: { mean: 50, sd: 10 } } }, N), 'x');
    expect(values.every((x) => x % 5 === 0)).toBe(true);
    expectDistribution(values.map((x) => x / 5), rounded(density.normal(10, 2), 0, 20), 1, 'normal in steps of 5');
  });

  describe('min and max cut a family that does not take them as parameters', () => {
    it('normal', () => {
      expectDistribution(decimalValues([0, 100], { mean: 50, sd: 10, min: 45, max: 70 }), continuous(density.normal(50, 10), 45, 70), 0.01, 'normal kept to 45 to 70');
    });

    it('lognormal, with max alone', () => {
      expectDistribution(decimalValues([0, 500], { dist: 'lognormal', meanlog: 3, sdlog: 0.5, max: 30 }), continuous(density.lognormal(3, 0.5), 0, 30), 0.01, 'lognormal kept at or below 30');
    });

    it('gamma, with min alone', () => {
      expectDistribution(decimalValues([0, 200], { dist: 'gamma', mean: 20, sd: 10, min: 15 }), continuous(gammaOf(20, 10), 15, 200), 0.01, 'gamma kept at or above 15');
    });

    it('poisson', () => {
      expectDistribution(wholeValues([0, 50], { dist: 'poisson', mean: 2.6, max: 4 }), discrete(mass.poisson(2.6), 0, 4), 1, 'poisson kept at or below 4');
    });

    it('normal on a whole-number variable', () => {
      expectDistribution(wholeValues([0, 120], { mean: 18, sd: 4, max: 21 }), rounded(density.normal(18, 4), 0, 21), 1, 'normal kept at or below 21');
    });

    it('histogram', () => {
      // docs/specification.md: "truncated … to your min and max when they are not parameters of the family".
      const values = decimalValues([0, 100], { dist: 'histogram', bins: HISTOGRAM_BINS, max: 15 });
      expectDistribution(values, continuous(density.histogram(HISTOGRAM_BINS), 0, 15), 0.01, 'histogram kept at or below 15');
      const both = decimalValues([0, 100], { bins: HISTOGRAM_BINS, min: 5, max: 40 });
      expectDistribution(both, continuous(density.histogram(HISTOGRAM_BINS), 5, 40), 0.01, 'histogram kept to 5 to 40');
    });

    it('quantiles, where min and max lie inside the outer quantiles and so cannot close the ends', () => {
      // 10% below 19.5, half below 26, 90% below 35; kept to 22 to 30: what lies between, in the same proportions.
      const values = decimalValues([15, 60], { quantiles: { '0.1': 19.5, '0.5': 26, '0.9': 35 }, min: 22, max: 30 });
      expectDistribution(values, continuous(density.quantiles(QUANTILE_POINTS), 22, 30), 0.01, 'quantiles kept to 22 to 30');
    });
  });

  it('warns when less than half of the distribution lies on allowed values, and draws from that part', () => {
    const schemas = table({ x: measure(0, 100) });
    expectSpecWarning(schemas, { variables: { x: { mean: 120, sd: 20 } } }, 'distribution-mostly-outside-schema', 'variables.x');
    expectDistribution(decimalValues([0, 100], { mean: 120, sd: 20 }), continuous(density.normal(120, 20), 0, 100), 0.01, 'normal(120, 20) on 0 to 100');
  });

  it('does not warn when most of the distribution lies on allowed values', () => {
    expectAccepted(table({ x: measure(0, 100) }), { variables: { x: { mean: 90, sd: 20 } } });
  });

  it('reports a distribution that puts nothing on allowed values', () => {
    expectSpecError(table({ x: measure(0, 100) }), { variables: { x: { mean: 500, sd: 1 } } }, 'distribution-outside-schema', 'variables.x');
    expectSpecError(table({ x: whole(0, 10) }), { variables: { x: { dist: 'uniform', min: 20, max: 30 } } }, 'distribution-outside-schema', 'variables.x');
  });
});

describe('decimals', () => {
  const SCHEMAS = table({ a: measure(0, 100), b: measure(0, 100), half: { type: 'number', minimum: 0, maximum: 100, multipleOf: 0.5 }, count: whole(0, 100) });
  /** The share of values that need exactly `places` decimals. */
  const using = (values: number[], places: number): number => values.filter((x) => Math.abs(x * 10 ** (places - 1) - Math.round(x * 10 ** (places - 1))) > 1e-7).length / values.length;

  it("writes the number of decimals the variable's entry asks for", () => {
    const rows = draw(SCHEMAS, { variables: { a: { mean: 50, sd: 10, decimals: 3 }, b: { decimals: 0 } } }, 5_000);
    expectDecimals(numbers(rows, 'a'), 3, 'a');
    expect(using(numbers(rows, 'a'), 3)).toBeGreaterThan(0.8);
    expectDecimals(numbers(rows, 'b'), 0, 'b');
  });

  it('applies the top-level decimals to variables that do not give their own', () => {
    const rows = draw(SCHEMAS, { decimals: 4, variables: { b: { decimals: 1 } } }, 5_000);
    expectDecimals(numbers(rows, 'a'), 4, 'a');
    expect(using(numbers(rows, 'a'), 4)).toBeGreaterThan(0.8);
    expectDecimals(numbers(rows, 'b'), 1, 'b');
    expect(using(numbers(rows, 'b'), 1)).toBeGreaterThan(0.8);
  });

  it("lets the schema's multipleOf decide, whatever the specification says", () => {
    const rows = draw(SCHEMAS, { decimals: 4, variables: { half: { decimals: 3 } } }, 5_000);
    expect(numbers(rows, 'half').every((x) => Number.isInteger(x * 2))).toBe(true);
  });

  it('keeps whole-number variables whole', () => {
    const rows = draw(SCHEMAS, { decimals: 4, variables: { count: { mean: 50, sd: 10, decimals: 2 } } }, 5_000);
    expect(numbers(rows, 'count').every((x) => Number.isInteger(x))).toBe(true);
  });

  it('chooses a number of places that suits the range when nothing is said', () => {
    const schemas = table({ percent: measure(0, 100), fraction: measure(0, 1), income: measure(0, 100_000) });
    const rows = draw(schemas, {}, 5_000);
    // No more than a handful of places, and enough of them to tell values apart.
    expectDecimals(numbers(rows, 'percent'), 3, 'percent');
    expectDecimals(numbers(rows, 'fraction'), 4, 'fraction');
    expectDecimals(numbers(rows, 'income'), 2, 'income');
    expect(new Set(numbers(rows, 'fraction')).size).toBeGreaterThan(50);
    expect(new Set(numbers(rows, 'percent')).size).toBeGreaterThan(50);
  });

  it('with no decimals, rounds a continuous distribution to whole numbers that keep its shape', () => {
    const rows = draw(table({ drinks: measure(0, 200) }), { variables: { drinks: { dist: 'gamma', mean: 6, sd: 6, decimals: 0 } } }, N);
    const values = numbers(rows, 'drinks');
    expectDecimals(values, 0, 'drinks');
    expectDistribution(values, rounded(gammaOf(6, 6), 0, 200), 1, 'gamma(mean 6, sd 6) in whole numbers');
  });

  it('reports decimals that are not a whole number from 0 to 12', () => {
    expectSpecError(SCHEMAS, { variables: { a: { decimals: -1 } } }, 'bad-decimals', 'variables.a.decimals');
    expectSpecError(SCHEMAS, { variables: { a: { decimals: 1.5 } } }, 'bad-decimals', 'variables.a.decimals');
    expectSpecError(SCHEMAS, { variables: { a: { decimals: 13 } } }, 'bad-decimals', 'variables.a.decimals');
  });
});

describe('dates', () => {
  const DATE: Schema = { type: 'string', format: 'date' };
  const dated = (entry: VariableSpec, n = N, variable: Schema = DATE): Row[] => draw(table({ d: variable }), { variables: { d: entry } }, n);
  /** A distribution of day numbers: a density over days, cut to the dates from `from` to `to`. */
  const onDays = (f: Density, from: string, to: string): Theory => rounded(f, dayNumber(from), dayNumber(to));

  it('takes the mean as a date and the sd in days', () => {
    const values = days(dated({ mean: '2015-06-30', sd: 30 }), 'd');
    expectDistribution(values, onDays(density.normal(dayNumber('2015-06-30'), 30), '2014-06-30', '2016-06-30'), 1, 'dates around 30 June 2015');
    expect(isoDate(Math.round(mean(values)))).toBe('2015-06-30');
    expect(Math.abs(sd(values) - 30)).toBeLessThan(1);
  });

  it('takes the median and the quartiles as dates', () => {
    const values = days(dated({ median: '2000-01-01', iqr: ['1999-12-01', '2000-02-01'] }), 'd');
    expectDistribution(values, onDays(density.normal(dayNumber('2000-01-01'), 62 / IQR_SDS), '1999-01-01', '2001-01-01'), 1, 'dates around 1 January 2000');
    expectShare(shareAtOrBelow(values, dayNumber('1999-12-01')), 0.25, values.length, 'share on or before the lower quartile');
    expectShare(shareAtOrBelow(values, dayNumber('2000-02-01')), 0.75, values.length, 'share on or before the upper quartile');
  });

  it('spreads dates evenly between the min and max of a uniform distribution', () => {
    const values = days(dated({ dist: 'uniform', min: '2015-01-01', max: '2018-12-31' }), 'd');
    expectDistribution(values, discrete(() => 1, dayNumber('2015-01-01'), dayNumber('2018-12-31')), 1, 'dates from 2015 to 2018');
  });

  it('cuts a distribution to the min and max dates', () => {
    const values = days(dated({ mean: '2015-06-30', sd: 30, min: '2015-06-15', max: '2015-07-10' }), 'd');
    expectDistribution(values, onDays(density.normal(dayNumber('2015-06-30'), 30), '2015-06-15', '2015-07-10'), 1, 'dates kept to 15 June to 10 July 2015');
  });

  it('with only min and max, spreads dates evenly between them', () => {
    const values = days(dated({ min: '2001-01-01', max: '2001-12-31' }), 'd');
    expectDistribution(values, discrete(() => 1, dayNumber('2001-01-01'), dayNumber('2001-12-31')), 1, 'dates in 2001');
  });

  it('takes the mode of a triangular distribution as a date', () => {
    const values = days(dated({ dist: 'triangular', min: '2015-01-01', mode: '2015-03-01', max: '2015-12-31' }), 'd');
    const theory = onDays(density.triangular(dayNumber('2015-01-01'), dayNumber('2015-03-01'), dayNumber('2015-12-31')), '2015-01-01', '2015-12-31');
    expectDistribution(values, theory, 1, 'dates in 2015, most often around 1 March');
  });

  it('takes the edges of histogram bins as dates', () => {
    const values = days(
      dated({
        bins: [
          { min: '2010-01-01', max: '2010-12-31', weight: 1 },
          { min: '2012-01-01', max: '2012-12-31', weight: 3 },
        ],
      }),
      'd',
    );
    expectShareOf(values.map((x) => ({ year: isoDate(x).slice(0, 4) })), (row) => row.year === '2010', 0.25, 'share of dates in 2010');
    expectShareOf(values.map((x) => ({ year: isoDate(x).slice(0, 4) })), (row) => row.year === '2012', 0.75, 'share of dates in 2012');
  });

  it('takes quantiles as dates', () => {
    const values = days(dated({ quantiles: { '0.25': '2005-01-01', '0.5': '2006-01-01', '0.75': '2008-01-01' }, min: '2004-01-01', max: '2010-01-01' }), 'd');
    expect(Math.min(...values)).toBeGreaterThanOrEqual(dayNumber('2004-01-01'));
    expect(Math.max(...values)).toBeLessThanOrEqual(dayNumber('2010-01-01'));
    expectShare(shareAtOrBelow(values, dayNumber('2005-01-01')), 0.25, values.length, 'share on or before the lower quartile');
    expectShare(shareAtOrBelow(values, dayNumber('2006-01-01')), 0.5, values.length, 'share on or before the median');
    expectShare(shareAtOrBelow(values, dayNumber('2008-01-01')), 0.75, values.length, 'share on or before the upper quartile');
  });

  it('never leaves the dates a pattern allows', () => {
    const bounded: Schema = { type: 'string', pattern: '^201[0-2]-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' };
    const values = days(dated({ mean: '2012-12-20', sd: 30 }, N, bounded), 'd');
    expect(isoDate(Math.max(...values))).toBe('2012-12-31');
    expectDistribution(values, onDays(density.normal(dayNumber('2012-12-20'), 30), '2010-01-01', '2012-12-31'), 1, 'dates up to the end of 2012');
  });

  it('keeps special codes beside the dates', () => {
    const variable: Schema = { anyOf: [DATE, special('UNKNOWN', 'Unknown')] };
    const rows = dated({ probabilities: { Unknown: 0.2 }, mean: '2015-06-30', sd: 30 }, N, variable);
    expectShare(shares(rows, 'd')['"UNKNOWN"'] ?? 0, 0.2, rows.length, 'share unknown');
    expectDistribution(days(rows, 'd', 'UNKNOWN'), onDays(density.normal(dayNumber('2015-06-30'), 30), '2014-06-30', '2016-06-30'), 1, 'known dates');
  });

  it('a mean alone is not enough for a date: a Poisson distribution of day numbers means nothing', () => {
    expectSpecError(table({ d: DATE }), { variables: { d: { mean: '2015-06-30' } } }, 'incomplete-distribution', 'variables.d');
  });

  it('with only min or only max, the side left open ends where dates are drawn when nothing is said, not at the end of the calendar', () => {
    const usual = days(draw(table({ d: DATE }), {}, N), 'd');
    const first = Math.min(...usual);
    const last = Math.max(...usual);
    const middle = Math.round((first + last) / 2);
    expectDistribution(days(dated({ min: isoDate(middle) }), 'd'), discrete(() => 1, middle, last), 1, 'dates from the middle of the usual period on');
    expectDistribution(days(dated({ max: isoDate(middle) }), 'd'), discrete(() => 1, first, middle), 1, 'dates up to the middle of the usual period');
    expectDistribution(days(dated({ dist: 'uniform', min: isoDate(middle) }), 'd'), discrete(() => 1, middle, last), 1, 'uniform dates with min alone');
  });

  it('a max before the usual period, or a min after it, moves the period: the dates stay near the bound', () => {
    const old = days(dated({ max: '1899-12-31' }), 'd');
    expect(isoDate(Math.max(...old)).slice(0, 4)).toBe('1899');
    expect(Math.min(...old)).toBeGreaterThan(dayNumber('1850-01-01'));
    expect(new Set(old.map((day) => isoDate(day).slice(0, 4))).size).toBeGreaterThan(10);
    const future = days(dated({ min: '2100-01-01' }), 'd');
    expect(isoDate(Math.min(...future)).slice(0, 4)).toBe('2100');
    expect(Math.max(...future)).toBeLessThan(dayNumber('2150-01-01'));
    expect(new Set(future.map((day) => isoDate(day).slice(0, 4))).size).toBeGreaterThan(10);
  });

  it('quantiles of dates end a little beyond the outer quantiles when min and max are not given, not at the ends of the calendar', () => {
    const values = days(dated({ quantiles: { '0.25': '2005-01-01', '0.5': '2006-01-01', '0.75': '2008-01-01' } }), 'd');
    expect(Math.min(...values)).toBeGreaterThan(dayNumber('2002-01-01'));
    expect(Math.max(...values)).toBeLessThan(dayNumber('2011-01-01'));
    expectShare(shareAtOrBelow(values, dayNumber('2005-01-01')), 0.25, values.length, 'share on or before the lower quartile');
    expectShare(shareAtOrBelow(values, dayNumber('2006-01-01')), 0.5, values.length, 'share on or before the median');
    expectShare(shareAtOrBelow(values, dayNumber('2008-01-01')), 0.75, values.length, 'share on or before the upper quartile');
  });

  it('a most likely date outside the usual period needs min and max around it', () => {
    const issue = expectSpecError(table({ d: DATE }), { variables: { d: { mode: '1950-06-30' } } }, 'incomplete-distribution', 'variables.d');
    expect(issue.message).toContain('1950-06-30');
    const values = days(dated({ mode: '1950-06-30', min: '1940-01-01', max: '1960-12-31' }), 'd');
    expect(Math.min(...values)).toBeGreaterThanOrEqual(dayNumber('1940-01-01'));
    expect(Math.max(...values)).toBeLessThanOrEqual(dayNumber('1960-12-31'));
  });

  it('cuts a histogram of dates at min and max', () => {
    const values = days(
      dated({
        bins: [
          { min: '2010-01-01', max: '2010-12-31', weight: 1 },
          { min: '2012-01-01', max: '2012-12-31', weight: 1 },
        ],
        min: '2010-07-01',
      }),
      'd',
    );
    expect(Math.min(...values)).toBeGreaterThanOrEqual(dayNumber('2010-07-01'));
    // The two years weigh the same; the second half of 2010 is left of the first: one part in three.
    const left = (dayNumber('2010-12-31') - dayNumber('2010-07-01')) / (dayNumber('2010-12-31') - dayNumber('2010-01-01'));
    expectShareOf(values.map((day) => ({ year: isoDate(day).slice(0, 4) })), (row) => row.year === '2010', left / (left + 1), 'share of dates in 2010');
  });

  it('reports a date that is not written as YYYY-MM-DD', () => {
    expectSpecError(table({ d: DATE }), { variables: { d: { mean: '30/06/2015', sd: 30 } } }, 'bad-date', 'variables.d.mean');
    expectSpecError(table({ d: DATE }), { variables: { d: { dist: 'uniform', min: '2015-01-01', max: 'end of 2018' } } }, 'bad-date', 'variables.d.max');
  });
});

describe('measurements with special codes', () => {
  it('draws the measurement from the distribution and the code with its probability', () => {
    const rows = draw(table({ weight: measure(30, 200, REFUSED) }), { decimals: 2, variables: { weight: { probabilities: { '-999': 0.05 }, median: 70, iqr: [60, 82] } } }, N);
    expectShare(shares(rows, 'weight')[String(RF)] ?? 0, 0.05, rows.length, 'share refused');
    const values = numbers(rows, 'weight', RF);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(30);
    expectShare(shareAtOrBelow(values, 70), 0.5, values.length, 'share of measured weights at or below the median');
  });
});

describe('parameters that are incomplete or impossible', () => {
  const SCHEMAS = table({ x: measure(0, 100), k: whole(0, 20), level: { oneOf: [{ const: 1, title: 'A' }, { const: 2, title: 'B' }] }, open: { type: 'number' } });
  const faulty: Array<[name: string, variable: string, entry: Record<string, unknown>, code: string]> = [
    ['a normal distribution without sd', 'x', { dist: 'normal', mean: 50 }, 'incomplete-distribution'],
    ['an sd alone', 'x', { sd: 5 }, 'incomplete-distribution'],
    ['a shape and a scale without the family they belong to', 'x', { shape: 2, scale: 9 }, 'incomplete-distribution'],
    ['degrees of freedom without a family', 'x', { df: 5 }, 'incomplete-distribution'],
    ['a uniform distribution on whole numbers with no whole number between min and max', 'k', { dist: 'uniform', min: 2.2, max: 2.8 }, 'bad-range'],
    ['quantiles that are not a table', 'x', { quantiles: null }, 'incomplete-distribution'],
    ['a median alone', 'x', { median: 50 }, 'incomplete-distribution'],
    ['a lognormal distribution without parameters', 'x', { dist: 'lognormal' }, 'incomplete-distribution'],
    ['a gamma distribution with shape alone', 'x', { dist: 'gamma', shape: 2 }, 'incomplete-distribution'],
    ['a weibull distribution without parameters', 'x', { dist: 'weibull' }, 'incomplete-distribution'],
    ['an exponential distribution without parameters', 'x', { dist: 'exponential' }, 'incomplete-distribution'],
    ['a beta distribution with alpha alone', 'x', { dist: 'beta', alpha: 2 }, 'incomplete-distribution'],
    ['a logistic distribution without spread', 'x', { dist: 'logistic', mean: 50 }, 'incomplete-distribution'],
    ['a t distribution without degrees of freedom', 'x', { dist: 't', mean: 50, scale: 4 }, 'incomplete-distribution'],
    ['a pert distribution without mode', 'x', { dist: 'pert' }, 'incomplete-distribution'],
    ['a triangular distribution without mode', 'x', { dist: 'triangular', min: 0, max: 10 }, 'incomplete-distribution'],
    ['a poisson distribution without mean', 'k', { dist: 'poisson' }, 'incomplete-distribution'],
    ['a binomial distribution without prob', 'k', { dist: 'binomial', size: 10 }, 'incomplete-distribution'],
    ['a negative binomial distribution with mean alone', 'k', { dist: 'negbinomial', mean: 5 }, 'incomplete-distribution'],
    ['a geometric distribution without parameters', 'k', { dist: 'geometric' }, 'incomplete-distribution'],
    ['a histogram without bins', 'x', { dist: 'histogram' }, 'incomplete-distribution'],
    ['a quantiles distribution without quantiles', 'x', { dist: 'quantiles' }, 'incomplete-distribution'],
    ['a uniform distribution where neither the schema nor the entry gives a range', 'open', { dist: 'uniform' }, 'incomplete-distribution'],
    ['a family that does not exist', 'x', { dist: 'gaussian', mean: 50, sd: 10 }, 'unknown-distribution'],
    ['a negative sd', 'x', { mean: 50, sd: -1 }, 'bad-distribution'],
    ['an sd of zero', 'x', { mean: 50, sd: 0 }, 'bad-distribution'],
    ['an sd that is not a number', 'x', { mean: 50, sd: 'ten' }, 'bad-number'],
    ['a mean that is not a number', 'x', { mean: 'fifty', sd: 10 }, 'bad-number'],
    ['min above max', 'x', { mean: 50, sd: 10, min: 60, max: 40 }, 'bad-range'],
    ['quartiles in the wrong order', 'x', { median: 50, iqr: [60, 40] }, 'bad-distribution'],
    ['a median outside its quartiles', 'x', { median: 50, iqr: [60, 70] }, 'bad-distribution'],
    ['an iqr that is not two quartiles', 'x', { median: 50, iqr: [14] }, 'bad-iqr'],
    ['a lognormal distribution with a negative mean', 'x', { dist: 'lognormal', mean: -5, sd: 1 }, 'bad-distribution'],
    ['a gamma distribution with a negative shape', 'x', { dist: 'gamma', shape: -2, rate: 1 }, 'bad-distribution'],
    ['a beta distribution whose sd is impossible for its mean', 'x', { dist: 'beta', mean: 0.5, sd: 0.9, min: 0, max: 1 }, 'bad-distribution'],
    ['a triangular distribution whose mode lies outside min and max', 'x', { dist: 'triangular', min: 10, mode: 5, max: 20 }, 'bad-distribution'],
    ['a poisson distribution with a negative mean', 'k', { dist: 'poisson', mean: -2 }, 'bad-distribution'],
    ['a binomial distribution with a probability above 1', 'k', { dist: 'binomial', size: 10, prob: 1.5 }, 'bad-distribution'],
    ['a binomial distribution with a fractional number of trials', 'k', { dist: 'binomial', size: 2.5, prob: 0.5 }, 'bad-distribution'],
    ['a negative binomial distribution whose variance is below its mean', 'k', { dist: 'negbinomial', mean: 5, sd: 1 }, 'bad-distribution'],
    ['a geometric distribution with probability 0', 'k', { dist: 'geometric', prob: 0 }, 'bad-distribution'],
    ['a t distribution with zero degrees of freedom', 'x', { dist: 't', df: 0, mean: 50, scale: 4 }, 'bad-distribution'],
    ['histogram bins that overlap', 'x', { bins: [{ min: 0, max: 10, weight: 1 }, { min: 5, max: 20, weight: 1 }] }, 'bad-distribution'],
    ['a histogram bin with a negative weight', 'x', { bins: [{ min: 0, max: 10, weight: -1 }] }, 'bad-distribution'],
    ['a histogram bin without a weight', 'x', { bins: [{ min: 0, max: 10 }] }, 'bad-bin'],
    ['quantiles that decrease', 'x', { quantiles: { '0.25': 30, '0.5': 20 } }, 'bad-distribution'],
    ['a quantile key that is not a probability', 'x', { quantiles: { low: 30, '0.5': 40 } }, 'bad-quantile'],
    ['a distribution for a variable that has only coded levels', 'level', { mean: 1.5, sd: 1 }, 'not-numeric'],
  ];

  for (const [name, variable, entry, code] of faulty) {
    it(`reports ${name}`, () => {
      expectSpecError(SCHEMAS, { variables: { [variable]: entry as VariableSpec } }, code, `variables.${variable}`);
    });
  }

  it('says which family is not known and lists the ones that are', () => {
    const issue = expectSpecError(SCHEMAS, { variables: { x: { dist: 'gaussian' as never, mean: 50, sd: 10 } } }, 'unknown-distribution', 'variables.x.dist');
    expect(`${issue.message} ${issue.hint ?? ''}`).toContain('normal');
  });
});
