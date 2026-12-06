import { describe, expect, it } from 'vitest';
import { createRng } from '../../src/rng.js';
import {
  beta,
  binomial,
  discreteUniform,
  exponential,
  gamma,
  geometric,
  lognormal,
  normal,
  poisson,
  studentT,
  triangular,
  truncate,
  truncateRounded,
  uniform,
} from '../../src/stats/distributions.js';
import type { Distribution, Truncated } from '../../src/stats/distributions.js';
import { normCdf, normPdf, normQuantile, normSf } from '../../src/stats/special.js';
import { expectClose, moments, ulp } from './helpers.js';

/** The largest double below 1: the top of what a uniform generator on [0, 1) can return. */
const ALMOST_ONE = 1 - Number.EPSILON / 2;
/** Uniform numbers covering both ends and the middle. */
const U_GRID = [0, Number.EPSILON / 2, 1e-9, 0.001, 0.1, 0.3, 0.5, 0.7, 0.9, 0.999, 1 - 1e-9, ALMOST_ONE];

/** Proportion of each value among quantiles taken at n evenly spaced probabilities. */
function frequencies(truncated: Truncated, n: number): Map<number, number> {
  const counts = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const value = truncated.quantile((i + 0.5) / n);
    counts.set(value, (counts.get(value) ?? 0) + 1 / n);
  }
  return counts;
}

describe('truncate: continuous distributions', () => {
  it('keeps the shape of a normal distribution far out in its upper tail', () => {
    const tail = truncate(normal(0, 1), 8, 9);
    expectClose(tail.mass, 6.2198319858658314e-16, 4e-15, 'P(8 <= Z <= 9)');
    for (const u of U_GRID) {
      const x = tail.quantile(u);
      expect(x >= 8 && x <= 9, `quantile(${u}) = ${x} lies in [8, 9]`).toBe(true);
      // The round trip is limited by how finely doubles near 8 resolve the tail: one step of x (1.8e-15)
      // moves the conditional probability by about 1.4e-14.
      expectClose(tail.cdf(x), u, 1e-12, `cdf(quantile(${u}))`, 1e-13);
    }
    // Reference quantiles of the conditional distribution, computed in R from upper-tail probabilities.
    expectClose(tail.quantile(0.1), 8.012960571504209, 1e-13, '10th percentile');
    expectClose(tail.quantile(0.5), 8.084888899018166, 1e-13, 'median');
    expectClose(tail.quantile(0.9), 8.27860903701155, 1e-13, '90th percentile');
    expectClose(tail.quantile(0.999), 8.7919635866189, 1e-13, '99.9th percentile');
    expectClose(tail.quantile(0), 8, 1e-14, 'lower end');
    expect(tail.cdf(8)).toBe(0);
    expect(tail.cdf(7)).toBe(0);
    expect(tail.cdf(9)).toBe(1);
    expect(tail.cdf(10)).toBe(1);
    expectClose(tail.cdf(8.084888899018166), 0.5, 1e-12, 'cdf at the median');
    // The mean of the conditional distribution is (φ(8) − φ(9)) / mass.
    const n = 20000;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += tail.quantile((i + 0.5) / n);
    expectClose(sum / n, 8.121188992979796, 1e-6, 'mean of evenly spaced quantiles');
  });

  it('treats the lower tail as the mirror image of the upper tail', () => {
    const upper = truncate(normal(0, 1), 8, 9);
    const lower = truncate(normal(0, 1), -9, -8);
    expectClose(lower.mass, upper.mass, 1e-14, 'mass');
    for (const u of [0.001, 0.1, 0.5, 0.9, 0.999]) {
      const x = lower.quantile(u);
      expect(x >= -9 && x <= -8).toBe(true);
      expectClose(x, -upper.quantile(1 - u), 1e-13, `quantile(${u})`);
      expectClose(lower.cdf(x), u, 1e-12, `cdf(quantile(${u}))`);
    }
  });

  it('samples the far tail correctly with a seeded generator', () => {
    const tail = truncate(normal(0, 1), 8, 9);
    const rng = createRng('truncated tail');
    const n = 200_000;
    const sample = new Float64Array(n);
    for (let i = 0; i < n; i++) sample[i] = tail.quantile(rng.next());
    const { mean, sd } = moments(sample);
    // E[Z | 8 <= Z <= 9] = 8.12119, and the standard deviation (0.11895) follows from the same conditional density.
    const expectedSd = Math.sqrt(1 + (8 * normPdf(8) - 9 * normPdf(9)) / tail.mass - 8.121188992979796 ** 2);
    expect(Math.abs(mean - 8.121188992979796)).toBeLessThan((5 * expectedSd) / Math.sqrt(n));
    expect(Math.abs(sd / expectedSd - 1)).toBeLessThan(0.02);
    let below = 0;
    for (let i = 0; i < n; i++) if (sample[i]! < 8.084888899018166) below++;
    expect(Math.abs(below / n - 0.5)).toBeLessThan(0.006);
  });

  it('reports zero mass where the distribution has none left, and still returns values inside the interval', () => {
    const beyond = truncate(normal(0, 1), 40, 41);
    expect(beyond.mass).toBe(0);
    for (const u of U_GRID) {
      const x = beyond.quantile(u);
      expect(x >= 40 && x <= 41).toBe(true);
    }
    expect(beyond.quantile(0.25)).toBe(40.25);
    expect(beyond.cdf(40.5)).toBe(0.5);
    expect(beyond.cdf(39)).toBe(0);
    expect(beyond.cdf(42)).toBe(1);

    const halfOpen = truncate(normal(0, 1), 40, Infinity);
    expect(halfOpen.mass).toBe(0);
    expect(halfOpen.quantile(0.7)).toBe(40);
    const otherSide = truncate(normal(0, 1), -Infinity, -40);
    expect(otherSide.mass).toBe(0);
    expect(otherSide.quantile(0.7)).toBe(-40);

    // Intervals that miss the support altogether.
    const outside = truncate(uniform(0, 1), 2, 3);
    expect(outside.mass).toBe(0);
    expect(outside.quantile(0.5)).toBe(2.5);
    const negative = truncate(exponential(1), -5, -1);
    expect(negative.mass).toBe(0);
    expect(negative.quantile(0.5)).toBe(-3);
  });

  it('accepts infinite bounds', () => {
    const dist = normal(3, 2);
    const whole = truncate(dist, -Infinity, Infinity);
    expectClose(whole.mass, 1, 2e-16, 'mass of the whole line');
    for (const u of [1e-12, 0.01, 0.3, 0.5, 0.8, 0.999999]) {
      expectClose(whole.quantile(u), dist.quantile(u), 1e-13, `quantile(${u})`, 1e-14);
    }
    for (const x of [-9, 1, 3, 4.5, 20]) expectClose(whole.cdf(x), dist.cdf(x), 1e-13, `cdf(${x})`);
    expect(whole.quantile(0)).toBe(-Infinity);

    const halfNormal = truncate(normal(0, 1), 0, Infinity);
    expectClose(halfNormal.mass, 0.5, 2e-16, 'mass of the half-line');
    for (const u of [1e-9, 0.2, 0.5, 0.9, 1 - 1e-9]) {
      expectClose(halfNormal.quantile(u), -normQuantile((1 - u) / 2), 1e-13, `half-normal quantile(${u})`);
    }
    expect(halfNormal.quantile(0)).toBe(0);

    // The exponential distribution has no memory: beyond 5 it is 5 plus a fresh exponential.
    const later = truncate(exponential(1), 5, Infinity);
    expectClose(later.mass, Math.exp(-5), 1e-15, 'mass beyond 5');
    for (const u of [1e-9, 0.2, 0.5, 0.9, 1 - 1e-9]) expectClose(later.quantile(u), 5 - Math.log1p(-u), 1e-13, `quantile(${u})`);
    expect(later.quantile(1)).toBe(Infinity);

    const lowerTail = truncate(normal(0, 1), -Infinity, -3);
    expectClose(lowerTail.mass, normCdf(-3), 1e-15, 'mass below −3');
    for (const u of [1e-9, 0.2, 0.5, 0.9]) expectClose(lowerTail.quantile(u), normQuantile(u * normCdf(-3)), 1e-13, `quantile(${u})`);
    expect(lowerTail.quantile(ALMOST_ONE)).toBeLessThanOrEqual(-3);
  });

  it('handles an interval that straddles the median, measuring each end by its own tail', () => {
    const middle = truncate(normal(0, 1), -1, 2);
    const below = normCdf(-1);
    const above = normSf(2);
    expectClose(middle.mass, 1 - below - above, 4e-16, 'mass');
    for (const u of U_GRID) {
      const x = middle.quantile(u);
      expect(x >= -1 && x <= 2).toBe(true);
      const p = below + u * middle.mass;
      const expected = p <= 0.5 ? normQuantile(p) : -normQuantile(above + (1 - u) * middle.mass);
      expectClose(x, expected, 1e-13, `quantile(${u})`, 1e-15);
      expectClose(middle.cdf(x), u, 1e-13, `cdf(quantile(${u}))`, 1e-15);
    }
    for (const x of [-0.5, 0, 0.3, 1.9]) expectClose(middle.cdf(x), (normCdf(x) - below) / middle.mass, 1e-14, `cdf(${x})`);
    // Either side of the point where the arithmetic switches tails, the quantile is continuous.
    const switchPoint = (0.5 - below) / middle.mass;
    const justBelow = middle.quantile(switchPoint - 1e-12);
    const justAbove = middle.quantile(switchPoint + 1e-12);
    expect(justAbove).toBeGreaterThan(justBelow);
    expect(justAbove - justBelow).toBeLessThan(1e-11);
    expect(Math.abs(justBelow)).toBeLessThan(1e-11);
    // The mean of the truncated distribution is (φ(−1) − φ(2)) / mass.
    const n = 20000;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += middle.quantile((i + 0.5) / n);
    expectClose(sum / n, (normPdf(-1) - normPdf(2)) / middle.mass, 1e-6, 'mean of evenly spaced quantiles');
  });

  const cases: ReadonlyArray<readonly [string, Distribution, number, number]> = [
    ['gamma(2.5, 1) on [40, 60]', gamma(2.5, 1), 40, 60],
    ['gamma(2.5, 1) on [1, 6]', gamma(2.5, 1), 1, 6],
    ['gamma(0.3, 1) on [1e-30, 1e-20]', gamma(0.3, 1), 1e-30, 1e-20],
    ['beta(2, 5) on [0.9, 0.95]', beta(2, 5), 0.9, 0.95],
    ['beta(2, 5) on [0.1, 0.6]', beta(2, 5), 0.1, 0.6],
    ['beta(30, 12, -10, 40) on [-20, 5]', beta(30, 12, -10, 40), -20, 5],
    ['studentT(3) on [-1e6, -1e3]', studentT(3), -1e6, -1e3],
    ['studentT(3) on [-2, 5]', studentT(3), -2, 5],
    ['lognormal(0, 1) on [1e-9, 1e-7]', lognormal(0, 1), 1e-9, 1e-7],
    ['lognormal(0, 1) on [0.2, 9]', lognormal(0, 1), 0.2, 9],
    ['normal(100, 15) on [130, 131]', normal(100, 15), 130, 131],
    ['normal(100, 15) on [-Infinity, 60]', normal(100, 15), -Infinity, 60],
    ['triangular(0, 0, 4) on [3.9, 4]', triangular(0, 0, 4), 3.9, 4],
    ['exponential(0.01) on [2000, 2500]', exponential(0.01), 2000, 2500],
    ['uniform(0, 10) on [2, 30]', uniform(0, 10), 2, 30],
  ];

  it.each(cases)('%s: values stay inside, increase with u and invert the truncated cdf', (label, dist, lo, hi) => {
    const truncated = truncate(dist, lo, hi);
    const a = Math.max(lo, dist.min);
    const b = Math.min(hi, dist.max);
    expect(truncated.mass).toBeGreaterThan(0);
    expectClose(truncated.mass, dist.cdf(b) > 0.5 && dist.cdf(a) > 0.5 ? dist.sf(a) - dist.sf(b) : dist.cdf(b) - dist.cdf(a), 1e-9, `${label}: mass`);
    const rng = createRng(`truncate:${label}`);
    const us = [...U_GRID, ...Array.from({ length: 500 }, () => rng.next())].sort((x, y) => x - y);
    let previous = -Infinity;
    for (const u of us) {
      const x = truncated.quantile(u);
      expect(x >= lo && x <= hi, `${label}: quantile(${u}) = ${x}`).toBe(true);
      expect(x >= a && x <= b, `${label}: quantile(${u}) = ${x} lies in the support`).toBe(true);
      // Iterative inverses are monotone up to the last couple of digits.
      const slack = Number.isFinite(x) ? 4 * ulp(Math.max(Math.abs(x), Math.abs(dist.mean) || 0)) : 0;
      expect(x >= previous - slack, `${label}: quantile(${u}) = ${x} after ${previous}`).toBe(true);
      previous = x;
      if (Number.isFinite(x)) {
        // The truncated cdf either side of x must enclose u (x is a double; see distributions.test.ts).
        const step = (8 + Math.abs(Math.log(Math.abs(x) || 1))) * ulp(Math.max(Math.abs(x), Math.abs(dist.mean) || 0));
        expect(truncated.cdf(x - step), `${label}: cdf just below quantile(${u})`).toBeLessThanOrEqual(u * (1 + 1e-9) + 1e-15);
        expect(truncated.cdf(x + step), `${label}: cdf just above quantile(${u})`).toBeGreaterThanOrEqual(u * (1 - 1e-9) - 1e-15);
      }
    }
    expect(truncated.cdf(a - 1)).toBe(0);
    expect(truncated.cdf(b)).toBe(1);
    expect(truncated.cdf(NaN)).toBeNaN();
  });

  it('keeps values inside an interval only a few rounding steps wide', () => {
    const sliver = truncate(normal(0, 1), 1, 1 + 8 * Number.EPSILON);
    expect(sliver.mass).toBeGreaterThan(0);
    for (const u of U_GRID) {
      const x = sliver.quantile(u);
      expect(x >= 1 && x <= 1 + 8 * Number.EPSILON).toBe(true);
    }
    const point = truncate(normal(0, 1), 1.5, 1.5);
    expect(point.mass).toBe(0);
    expect(point.quantile(0.3)).toBe(1.5);
  });

  it('returns NaN for a u outside [0, 1] and for an empty interval', () => {
    const middle = truncate(normal(0, 1), -1, 2);
    for (const u of [-0.001, 1.001, NaN, Infinity]) expect(middle.quantile(u)).toBeNaN();
    expect(middle.cdf(NaN)).toBeNaN();
    for (const empty of [truncate(normal(0, 1), 2, 1), truncate(normal(0, 1), NaN, 1), truncate(normal(0, 1), 0, NaN)]) {
      expect(empty.mass).toBe(0);
      expect(empty.quantile(0.5)).toBeNaN();
      expect(empty.cdf(0)).toBeNaN();
    }
  });
});

describe('truncate: discrete distributions', () => {
  // dpois(2:5, 3)
  const masses = [0.22404180765538773, 0.22404180765538778, 0.16803135574154082, 0.10081881344492449];
  const total = masses.reduce((sum, mass) => sum + mass, 0);

  it('includes both bounds', () => {
    const truncated = truncate(poisson(3), 2, 5);
    expectClose(truncated.mass, total, 1e-14, 'P(2 <= X <= 5)');
    let cumulative = 0;
    masses.forEach((mass, i) => {
      const k = 2 + i;
      const before = cumulative / total;
      cumulative += mass;
      const after = cumulative / total;
      expectClose(truncated.cdf(k), after, 1e-14, `cdf(${k})`);
      expectClose(truncated.cdf(k + 0.5), after, 1e-14, `cdf(${k + 0.5})`);
      // Everything between the two cumulative probabilities maps to k.
      expect(truncated.quantile(before + 1e-9)).toBe(k);
      expect(truncated.quantile(0.5 * (before + after))).toBe(k);
      expect(truncated.quantile(after - 1e-9)).toBe(k);
    });
    expect(truncated.quantile(0)).toBe(2);
    expect(truncated.quantile(ALMOST_ONE)).toBe(5);
    expect(truncated.quantile(1)).toBe(5);
    expect(truncated.cdf(1.99)).toBe(0);
    expect(truncated.cdf(5)).toBe(1);
    const observed = frequencies(truncated, 100_000);
    expect([...observed.keys()].sort()).toEqual([2, 3, 4, 5]);
    masses.forEach((mass, i) => expect(Math.abs(observed.get(2 + i)! - mass / total)).toBeLessThan(2e-5));
  });

  it('moves fractional bounds inward to whole numbers', () => {
    const exact = truncate(poisson(3), 2, 5);
    const loose = truncate(poisson(3), 1.2, 5.9);
    expect(loose.mass).toBe(exact.mass);
    for (const u of U_GRID) expect(loose.quantile(u)).toBe(exact.quantile(u));
    const nothing = truncate(poisson(3), 2.2, 2.8);
    expect(nothing.mass).toBe(0);
    expect(nothing.quantile(0.5)).toBeNaN();
  });

  it('handles a single point and bounds beyond the support', () => {
    const point = truncate(binomial(10, 0.3), 4, 4);
    expectClose(point.mass, binomial(10, 0.3).density(4), 1e-14, 'P(X = 4)');
    for (const u of U_GRID) expect(point.quantile(u)).toBe(4);

    const low = truncate(poisson(3), -5, 2);
    expectClose(low.mass, poisson(3).cdf(2), 1e-15, 'P(X <= 2)');
    expect(low.quantile(0)).toBe(0);
    expect(low.quantile(ALMOST_ONE)).toBe(2);
    expect([...frequencies(low, 1000).keys()].sort()).toEqual([0, 1, 2]);

    // dbinom(8:10, 10, 0.3)
    const top = truncate(binomial(10, 0.3), 8, 15);
    expectClose(top.mass, 0.0014467005000000008 + 0.00013778099999999991 + 5.9048999999999975e-6, 1e-13, 'P(X >= 8)');
    expect(top.quantile(0)).toBe(8);
    expect(top.quantile(ALMOST_ONE)).toBe(10);
    expectClose(top.cdf(8), 0.0014467005000000008 / top.mass, 1e-13, 'P(X = 8 | X >= 8)');

    const beyond = truncate(binomial(10, 0.3), 11, 20);
    expect(beyond.mass).toBe(0);
    for (const u of U_GRID) {
      const k = beyond.quantile(u);
      expect(Number.isInteger(k) && k >= 11 && k <= 20).toBe(true);
    }

    const certain = truncate(geometric(1), 0, 5);
    expect(certain.mass).toBe(1);
    for (const u of U_GRID) expect(certain.quantile(u)).toBe(0);
  });

  it('keeps the proportions of an interval far out in either tail', () => {
    const dist = poisson(3);
    const upper = truncate(dist, 20, 30);
    // ppois(c(19, 30), 3, lower.tail = FALSE)
    expectClose(upper.mass, 8.314423588191698e-11 - 4.1254051981139436e-21, 1e-12, 'P(20 <= X <= 30)');
    let cumulative = 0;
    for (let k = 20; k <= 30; k++) {
      const before = cumulative;
      cumulative += dist.density(k) / upper.mass;
      expect(upper.quantile(0.5 * (before + Math.min(1, cumulative)))).toBe(k);
      expectClose(upper.cdf(k), Math.min(1, cumulative), 1e-11, `cdf(${k})`);
    }
    expect(upper.quantile(0)).toBe(20);
    expect(upper.quantile(ALMOST_ONE)).toBe(30);

    const big = poisson(2500);
    const lower = truncate(big, 2000, 2100);
    expect(lower.mass).toBeGreaterThan(0);
    expect(lower.mass).toBeLessThan(1e-15);
    cumulative = 0;
    for (let k = 2000; k <= 2100; k++) {
      const before = cumulative;
      cumulative += big.density(k) / lower.mass;
      if (cumulative - before > 1e-9) expect(lower.quantile(0.5 * (before + Math.min(1, cumulative)))).toBe(k);
    }
    expectClose(cumulative, 1, 1e-11, 'probabilities inside the interval add up to the mass');
    expect(lower.quantile(0)).toBeGreaterThanOrEqual(2000);
    expect(lower.quantile(ALMOST_ONE)).toBe(2100);
  });

  it('spreads values over the whole numbers of an interval that carries no mass', () => {
    const none = truncate(poisson(3), 500, 510);
    expect(none.mass).toBe(0);
    expect(none.quantile(0)).toBe(500);
    expect(none.quantile(ALMOST_ONE)).toBe(510);
    const observed = frequencies(none, 11_000);
    expect(observed.size).toBe(11);
    for (const [k, share] of observed) {
      expect(Number.isInteger(k) && k >= 500 && k <= 510).toBe(true);
      expect(Math.abs(share - 1 / 11)).toBeLessThan(1e-3);
    }
    expect(none.cdf(504)).toBe(5 / 11);
    expect(none.cdf(504.9)).toBe(5 / 11);
  });

  it('gives each remaining value of a discrete uniform the same share', () => {
    const middle = truncate(discreteUniform(1, 6), 2, 4);
    expectClose(middle.mass, 0.5, 1e-15, 'mass');
    expect(middle.quantile(1 / 3 - 1e-9)).toBe(2);
    expect(middle.quantile(1 / 3 + 1e-9)).toBe(3);
    expect(middle.quantile(2 / 3 + 1e-9)).toBe(4);
    const observed = frequencies(middle, 30_000);
    expect([...observed.keys()].sort()).toEqual([2, 3, 4]);
    for (const share of observed.values()) expect(Math.abs(share - 1 / 3)).toBeLessThan(1e-4);
  });
});

describe('truncateRounded', () => {
  it('returns whole numbers with the probabilities of rounding to the nearest integer', () => {
    const dist = normal(10, 3);
    const rounded = truncateRounded(dist, 5, 15);
    const mass = dist.cdf(15.5) - dist.cdf(4.5);
    expectClose(rounded.mass, mass, 1e-14, 'P(4.5 <= X <= 15.5)');
    const observed = frequencies(rounded, 220_000);
    expect([...observed.keys()].sort((a, b) => a - b)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    let cumulative = 0;
    for (let k = 5; k <= 15; k++) {
      const share = (dist.cdf(k + 0.5) - dist.cdf(k - 0.5)) / mass;
      const before = cumulative;
      cumulative += share;
      expect(Math.abs(observed.get(k)! - share)).toBeLessThan(1e-5);
      expectClose(rounded.cdf(k), Math.min(1, cumulative), 1e-13, `cdf(${k})`);
      expectClose(rounded.cdf(k + 0.3), Math.min(1, cumulative), 1e-13, `cdf(${k + 0.3})`);
      expect(rounded.quantile(before + 1e-9)).toBe(k);
      expect(rounded.quantile(Math.min(1, cumulative) - 1e-9)).toBe(k);
    }
    expect(rounded.cdf(4.9)).toBe(0);
    expect(rounded.cdf(15)).toBe(1);
    expect(rounded.quantile(0)).toBe(5);
    expect(rounded.quantile(ALMOST_ONE)).toBe(15);
    expect(rounded.quantile(1)).toBe(15);
  });

  it('works far out in a tail', () => {
    const rounded = truncateRounded(normal(0, 1), 8, 9);
    // pnorm(c(-7.5, -8.5, -9.5))
    const from = 3.1908916729108963e-14;
    const middle = 9.479534822203319e-18;
    const to = 1.0494515075362608e-21;
    expectClose(rounded.mass, from - to, 1e-13, 'P(7.5 <= Z <= 9.5)');
    const shareOfEight = (from - middle) / (from - to);
    expectClose(rounded.cdf(8), shareOfEight, 1e-12, 'P(8)');
    expect(rounded.quantile(0)).toBe(8);
    expect(rounded.quantile(shareOfEight - 1e-9)).toBe(8);
    expect(rounded.quantile(shareOfEight + 1e-9)).toBe(9);
    expect(rounded.quantile(ALMOST_ONE)).toBe(9);
  });

  it('never returns a negative zero and includes zero for a positive variable', () => {
    const symmetric = truncateRounded(normal(0, 1), -1.5, 1.5);
    const values = new Set<number>();
    for (let i = 0; i < 3000; i++) {
      const value = symmetric.quantile((i + 0.5) / 3000);
      expect(Object.is(value, -0)).toBe(false);
      values.add(value);
    }
    expect([...values].sort((a, b) => a - b)).toEqual([-1, 0, 1]);

    const dist = lognormal(0, 1);
    const counts = truncateRounded(dist, 0, 200);
    expectClose(counts.mass, dist.cdf(200.5), 1e-14, 'P(X <= 200.5)');
    expectClose(counts.cdf(0), dist.cdf(0.5) / counts.mass, 1e-13, 'P(0)');
    expect(counts.quantile(0)).toBe(0);
    expect(counts.quantile(counts.cdf(0) - 1e-9)).toBe(0);
    expect(counts.quantile(counts.cdf(0) + 1e-9)).toBe(1);
    expect(counts.quantile(ALMOST_ONE)).toBe(200);
  });

  it('falls back to an even spread over whole numbers where there is no mass, and to NaN for an empty interval', () => {
    const none = truncateRounded(normal(0, 1), 40, 45);
    expect(none.mass).toBe(0);
    expect(none.quantile(0)).toBe(40);
    expect(none.quantile(0.99)).toBe(45);
    for (const u of U_GRID) {
      const k = none.quantile(u);
      expect(Number.isInteger(k) && k >= 40 && k <= 45).toBe(true);
    }
    const empty = truncateRounded(normal(0, 1), 0.2, 0.8);
    expect(empty.mass).toBe(0);
    expect(empty.quantile(0.5)).toBeNaN();
    for (const u of [-0.1, 1.1, NaN]) expect(truncateRounded(normal(10, 3), 5, 15).quantile(u)).toBeNaN();
    expect(truncateRounded(normal(10, 3), 5, 15).cdf(NaN)).toBeNaN();
  });

  it('simply truncates a distribution that is already discrete', () => {
    const viaRounded = truncateRounded(poisson(3), 2, 5);
    const direct = truncate(poisson(3), 2, 5);
    expect(viaRounded.mass).toBe(direct.mass);
    for (const u of U_GRID) expect(viaRounded.quantile(u)).toBe(direct.quantile(u));
  });

  it('increases with u for skewed and bounded distributions alike', () => {
    for (const rounded of [truncateRounded(gamma(2.5, 0.2), 0, 60), truncateRounded(beta(2, 5, 0, 100), 10, 90), truncateRounded(studentT(3, 50, 10), 0, 100)]) {
      let previous = -Infinity;
      for (let i = 0; i <= 2000; i++) {
        const value = rounded.quantile(Math.min(ALMOST_ONE, i / 2000));
        expect(Number.isInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(previous);
        previous = value;
      }
    }
  });
});
