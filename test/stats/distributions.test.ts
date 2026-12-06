import { describe, expect, it } from 'vitest';
import { createRng } from '../../src/rng.js';
import {
  beta,
  binomial,
  discreteUniform,
  exponential,
  fromQuantiles,
  gamma,
  geometric,
  histogram,
  logistic,
  lognormal,
  negativeBinomial,
  normal,
  pert,
  piecewiseLinear,
  poisson,
  studentT,
  triangular,
  uniform,
  weibull,
} from '../../src/stats/distributions.js';
import type { Distribution } from '../../src/stats/distributions.js';
import { betaInc, betaIncUpper, gammaP, gammaQ, normCdf, normQuantile } from '../../src/stats/special.js';
import { expectClose, integrate, moments, ulp } from './helpers.js';
import exact from './reference-exact.json';
import reference from './reference.json';

const EPS = Number.EPSILON;

interface Case {
  label: string;
  dist: Distribution;
}

function named(label: string, dist: Distribution): Case {
  return { label, dist };
}

/** Continuous distributions whose density has no jumps (a kink at `params.mode` is allowed). */
const smooth: Case[] = [
  named('normal(0, 1)', normal(0, 1)),
  named('normal(27.3, 5.1)', normal(27.3, 5.1)),
  named('lognormal(0, 1)', lognormal(0, 1)),
  named('lognormal(3.2, 0.45)', lognormal(3.2, 0.45)),
  named('uniform(-2, 5)', uniform(-2, 5)),
  named('triangular(1, 2, 6)', triangular(1, 2, 6)),
  named('triangular(0, 0, 4)', triangular(0, 0, 4)),
  named('triangular(-3, 1, 1)', triangular(-3, 1, 1)),
  named('pert(2, 5, 30)', pert(2, 5, 30)),
  named('pert(0, 9, 10, 8)', pert(0, 9, 10, 8)),
  named('exponential(0.037)', exponential(0.037)),
  named('gamma(0.3, 1)', gamma(0.3, 1)),
  named('gamma(2.5, 0.5)', gamma(2.5, 0.5)),
  named('gamma(120, 2)', gamma(120, 2)),
  named('gamma(5000, 10)', gamma(5000, 10)),
  named('gamma(1e6, 1)', gamma(1e6, 1)),
  named('beta(0.5, 0.5)', beta(0.5, 0.5)),
  named('beta(2.5, 6)', beta(2.5, 6)),
  named('beta(0.4, 5)', beta(0.4, 5)),
  named('beta(30, 12, -10, 40)', beta(30, 12, -10, 40)),
  named('beta(800, 1200)', beta(800, 1200)),
  named('weibull(0.7, 2)', weibull(0.7, 2)),
  named('weibull(1.8, 30)', weibull(1.8, 30)),
  named('weibull(12, 0.5)', weibull(12, 0.5)),
  named('logistic(5, 0.3)', logistic(5, 0.3)),
  named('studentT(0.5)', studentT(0.5)),
  named('studentT(1)', studentT(1)),
  named('studentT(3.7)', studentT(3.7)),
  named('studentT(30, 100, 15)', studentT(30, 100, 15)),
  named('studentT(1e6)', studentT(1e6)),
];

/** Continuous distributions with a piecewise-constant density. */
const stepped: Case[] = [
  named(
    'piecewiseLinear',
    piecewiseLinear([
      [0, 10],
      [0.25, 20],
      [0.5, 22],
      [0.875, 40],
      [1, 100],
    ]),
  ),
  named(
    'fromQuantiles',
    fromQuantiles(
      [
        [0.5, 1.2],
        [0.05, 0.4],
        [0.95, 3.5],
      ],
      0,
      10,
    ),
  ),
  named(
    'histogram',
    histogram([
      { min: 0, max: 1, weight: 2 },
      { min: 1, max: 2, weight: 4 },
      { min: 4, max: 6, weight: 2 },
    ]),
  ),
];

const continuous: Case[] = [...smooth, ...stepped];

const discrete: Case[] = [
  named('poisson(0.2)', poisson(0.2)),
  named('poisson(4.2)', poisson(4.2)),
  named('poisson(2500)', poisson(2500)),
  named('binomial(1, 0.3)', binomial(1, 0.3)),
  named('binomial(12, 0.5)', binomial(12, 0.5)),
  named('binomial(40, 0.07)', binomial(40, 0.07)),
  named('binomial(1000, 0.9)', binomial(1000, 0.9)),
  named('negativeBinomial(2.5, 0.2)', negativeBinomial(2.5, 0.2)),
  named('negativeBinomial(0.4, 0.05)', negativeBinomial(0.4, 0.05)),
  named('negativeBinomial(60, 0.8)', negativeBinomial(60, 0.8)),
  named('geometric(0.3)', geometric(0.3)),
  named('geometric(0.004)', geometric(0.004)),
  named('discreteUniform(-3, 8)', discreteUniform(-3, 8)),
];

/** Tail probabilities from the very small to one half. */
const TAILS = [1e-300, 1e-100, 1e-12, 1e-6, 0.001, 0.025, 0.2, 0.5];

/**
 * Check that x is, to within a few rounding steps, the point where a monotone function
 * reaches `target`. A quantile is a double, so the probability at it cannot match the
 * request more finely than its neighbours allow: asking that the target lie between the
 * function values just either side of x is the sharpest fair test. The allowance is a few
 * steps of x, plus |ln x| steps because quantiles formed as exp(…) or a power carry that
 * much rounding; `scale` covers distributions shifted away from zero.
 */
function expectSolves(f: (x: number) => number, x: number, target: number, scale: number, label: string, decreasing = false): void {
  const spread = x === 0 ? 4 * Number.MIN_VALUE : (4 + Math.abs(Math.log(Math.abs(x)))) * ulp(Math.max(Math.abs(x), scale));
  let below = f(x - spread);
  let above = f(x + spread);
  if (decreasing) [below, above] = [above, below];
  if (!(below <= target * (1 + 2e-12) && above >= target * (1 - 2e-12))) {
    expect.fail(`${label}: at x = ${x} the function is ${f(x)} (between ${below} and ${above} nearby), expected ${target}`);
  }
}

/** The magnitude of a distribution's location, for sizing rounding steps. */
function locationScale(dist: Distribution): number {
  let scale = 0;
  for (const value of [dist.mean, dist.min, dist.max, dist.params['location'] ?? 0]) {
    if (Number.isFinite(value)) scale = Math.max(scale, Math.abs(value));
  }
  return scale;
}

// ---------------------------------------------------------------------------------------
// Reference values
// ---------------------------------------------------------------------------------------

const factories: Record<string, (p: number[]) => Distribution> = {
  normal: (p) => normal(p[0]!, p[1]!),
  lognormal: (p) => lognormal(p[0]!, p[1]!),
  exponential: (p) => exponential(p[0]!),
  gamma: (p) => gamma(p[0]!, p[1]!),
  beta: (p) => beta(p[0]!, p[1]!),
  weibull: (p) => weibull(p[0]!, p[1]!),
  logistic: (p) => logistic(p[0]!, p[1]!),
  studentT: (p) => studentT(p[0]!),
  poisson: (p) => poisson(p[0]!),
  binomial: (p) => binomial(p[0]!, p[1]!),
  negativeBinomial: (p) => negativeBinomial(p[0]!, p[1]!),
  geometric: (p) => geometric(p[0]!),
};

describe('agreement with R', () => {
  it('covers every family that has an R counterpart', () => {
    const families = new Set(reference.distributions.map((entry) => entry.family));
    expect([...families].sort()).toEqual(Object.keys(factories).sort());
  });

  for (const entry of reference.distributions) {
    const label = `${entry.family}(${entry.params.join(', ')})`;
    it(`${label}: cdf, sf, density and quantiles`, () => {
      const dist = factories[entry.family]!(entry.params);
      expect(dist.name).toBe(entry.family);
      entry.x.forEach((x, i) => {
        // 5e-13 because R itself is only good to a few parts in 1e13 for large parameters: checked against exact
        // rational arithmetic, its dgamma with shape 5000 is off by up to 3.8e-13 and its dbeta(800, 1200) by 1e-13,
        // where the values computed here are off by about 2e-14.
        expectClose(dist.cdf(x), entry.cdf[i]!, 5e-13, `${label}.cdf(${x})`);
        expectClose(dist.sf(x), entry.sf[i]!, 5e-13, `${label}.sf(${x})`);
        expectClose(dist.density(x), entry.density[i]!, 5e-13, `${label}.density(${x})`);
      });
      entry.p.forEach((p, i) => {
        const expected = entry.quantile[i]!;
        // (R returns some zero quantiles as −0; adding 0 makes them plain zeros.)
        if (dist.discrete) expect(dist.quantile(p), `${label}.quantile(${p})`).toBe(expected + 0);
        // R's qt() iterates to about 1e-10 when df < 1 (checked against 60-digit arithmetic); elsewhere it is exact to rounding.
        else expectClose(dist.quantile(p), expected, entry.family === 'studentT' && entry.params[0]! < 1 ? 1e-9 : 1e-13, `${label}.quantile(${p})`, 1e-15);
      });
    });
  }
});

describe('agreement with 90-digit reference values', () => {
  it('Student t tail probabilities by the closed form for even degrees of freedom, up to a million', () => {
    const { df, t, cdf, sf } = exact.studentT;
    df.forEach((nu, i) => {
      const dist = studentT(nu);
      expectClose(dist.cdf(t[i]!), cdf[i]!, 2e-13, `studentT(${nu}).cdf(${t[i]!})`);
      expectClose(dist.sf(t[i]!), sf[i]!, 2e-13, `studentT(${nu}).sf(${t[i]!})`);
    });
  });

  it('gamma densities and Poisson and binomial probabilities with large parameters', () => {
    const g = exact.gammaDensity;
    g.shape.forEach((shape, i) => {
      expectClose(gamma(shape, g.rate[i]!).density(g.x[i]!), g.value[i]!, 2e-13, `gamma(${shape}, ${g.rate[i]!}).density(${g.x[i]!})`);
    });
    const p = exact.poissonMass;
    p.rate.forEach((rate, i) => {
      expectClose(poisson(rate).density(p.k[i]!), p.value[i]!, 2e-13, `poisson(${rate}).density(${p.k[i]!})`);
    });
    const b = exact.binomialMass;
    b.size.forEach((size, i) => {
      expectClose(binomial(size, b.prob[i]!).density(b.k[i]!), b.value[i]!, 2e-13, `binomial(${size}, ${b.prob[i]!}).density(${b.k[i]!})`);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Properties every continuous distribution must have
// ---------------------------------------------------------------------------------------

describe.each(continuous)('continuous distribution $label', ({ label, dist }) => {
  const scale = locationScale(dist);

  it('inverts its distribution function in the lower tail, down to p = 1e-300', () => {
    for (const p of TAILS) {
      const x = dist.quantile(p);
      if (x === -Infinity) {
        // Only acceptable when the true quantile is beyond the largest double.
        expect(dist.cdf(-Number.MAX_VALUE), `${label}.quantile(${p}) overflowed`).toBeGreaterThan(p);
        continue;
      }
      expect(x >= dist.min && x <= dist.max, `${label}.quantile(${p}) = ${x} lies in the support`).toBe(true);
      expectSolves(dist.cdf, x, p, scale, `${label}: cdf(quantile(${p}))`);
    }
  });

  it('inverts its survival function in the upper tail, down to q = 1e-300', () => {
    for (const q of TAILS) {
      const x = dist.isf(q);
      if (x === Infinity) {
        expect(dist.sf(Number.MAX_VALUE), `${label}.isf(${q}) overflowed`).toBeGreaterThan(q);
        continue;
      }
      expect(x >= dist.min && x <= dist.max, `${label}.isf(${q}) = ${x} lies in the support`).toBe(true);
      expectSolves(dist.sf, x, q, scale, `${label}: sf(isf(${q}))`, true);
    }
  });

  it('has matching quantile and inverse-survival functions', () => {
    for (const p of [0.125, 0.25, 0.5, 0.75, 0.875]) {
      const viaLower = dist.quantile(p);
      const viaUpper = dist.isf(1 - p);
      expect(Math.abs(viaLower - viaUpper)).toBeLessThanOrEqual(1e-13 * Math.abs(viaLower) + 8 * ulp(scale));
    }
  });

  it('has a non-decreasing quantile function and complementary cdf and sf along it', () => {
    let previousX = -Infinity;
    let previousCdf = 0;
    for (let i = 1; i < 400; i++) {
      const p = i / 400;
      const x = dist.quantile(p);
      // Iterative inverses are monotone up to the last couple of digits.
      expect(x - previousX, `${label}: quantile(${p}) against quantile(${(i - 1) / 400})`).toBeGreaterThanOrEqual(
        -4 * ulp(Math.max(Math.abs(x), scale)),
      );
      const below = dist.cdf(x);
      expect(Math.abs(below + dist.sf(x) - 1)).toBeLessThanOrEqual(4 * EPS);
      expect(below - previousCdf).toBeGreaterThanOrEqual(-1e-12);
      expect(dist.density(x)).toBeGreaterThanOrEqual(0);
      previousX = x;
      previousCdf = below;
    }
  });

  it('pins the ends of the probability scale to the ends of the support and rejects everything outside it', () => {
    expect(dist.quantile(0)).toBe(dist.min);
    expect(dist.quantile(1)).toBe(dist.max);
    expect(dist.isf(1)).toBe(dist.min);
    expect(dist.isf(0)).toBe(dist.max);
    expect(dist.cdf(-Infinity)).toBe(0);
    expect(dist.cdf(Infinity)).toBe(1);
    expect(dist.sf(-Infinity)).toBe(1);
    expect(dist.sf(Infinity)).toBe(0);
    expect(dist.density(-Infinity)).toBe(0);
    expect(dist.density(Infinity)).toBe(0);
    if (Number.isFinite(dist.min)) {
      expect(dist.cdf(dist.min)).toBe(0);
      expect(dist.sf(dist.min)).toBe(1);
      expect(dist.density(dist.min - 1)).toBe(0);
    }
    if (Number.isFinite(dist.max)) {
      expect(dist.cdf(dist.max)).toBe(1);
      expect(dist.sf(dist.max)).toBe(0);
      expect(dist.density(dist.max + 1)).toBe(0);
    }
    for (const bad of [NaN, -0.001, 1.001, Infinity]) {
      expect(dist.quantile(bad)).toBeNaN();
      expect(dist.isf(bad)).toBeNaN();
    }
    expect(dist.cdf(NaN)).toBeNaN();
    expect(dist.sf(NaN)).toBeNaN();
    expect(dist.density(NaN)).toBeNaN();
    expect(dist.discrete).toBe(false);
  });
});

describe.each(smooth)('density of $label', ({ label, dist }) => {
  it('integrates to the distribution function', () => {
    const points = [0.02, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9, 0.98].map((p) => dist.quantile(p));
    // A triangular density has a corner at its mode; quadrature panels must not straddle it.
    const mode = dist.params['mode'];
    if (mode !== undefined && mode > points[0]! && mode < points[points.length - 1]!) points.push(mode);
    points.sort((a, b) => a - b);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      if (!(b > a)) continue;
      // On the positive half-line integrate in ln x, where power-law behaviour near zero is smooth.
      const area =
        dist.min >= 0 && a > 0
          ? integrate((t) => Math.exp(t) * dist.density(Math.exp(t)), Math.log(a), Math.log(b), 16)
          : integrate(dist.density, a, b, 16);
      expectClose(area, dist.cdf(b) - dist.cdf(a), 1e-9, `${label}: area under the density from ${a} to ${b}`);
    }
  });
});

// ---------------------------------------------------------------------------------------
// Properties every discrete distribution must have
// ---------------------------------------------------------------------------------------

describe.each(discrete)('discrete distribution $label', ({ label, dist }) => {
  it('has probabilities that add up to its distribution and survival functions', () => {
    const top = Math.min(dist.max, dist.isf(1e-15));
    expect(top - dist.min).toBeLessThan(20000);
    const masses: number[] = [];
    let running = 0;
    for (let k = dist.min; k <= top; k++) {
      const mass = dist.density(k);
      expect(mass).toBeGreaterThanOrEqual(0);
      masses.push(mass);
      running += mass;
      // (The absolute allowance covers subnormal values, which carry only a few digits.)
      expectClose(dist.cdf(k), running, 2e-12, `${label}.cdf(${k}) against the sum of probabilities`, 1e-300);
      expect(Math.abs(dist.cdf(k) + dist.sf(k) - 1)).toBeLessThanOrEqual(4 * EPS);
    }
    expectClose(running, 1, 1e-12, `${label}: total probability`);
    // Upper tails are summed from so far out (a tail of 1e-300) that nothing is left over, which checks even the
    // smallest of them to full relative precision: every one up to `top`, and a sample of those beyond it.
    const far = Math.min(dist.max, dist.isf(1e-300));
    expect(far - top).toBeLessThan(400000);
    const stride = Math.max(1, Math.ceil((far - top) / 60));
    let above = 0;
    for (let k = far; k > dist.min; k--) {
      above += k <= top ? masses[k - dist.min]! : dist.density(k);
      if (above > 1e-280 && (k <= top || (far - k) % stride === 0)) {
        expectClose(dist.sf(k - 1), above, 2e-12, `${label}.sf(${k - 1}) against the sum of probabilities`);
      }
    }
  });

  it('returns the smallest value whose cumulative probability reaches p', () => {
    for (const tail of TAILS) {
      // Lower-tail request p = tail, decided on the distribution function.
      const low = dist.quantile(tail);
      expect(Number.isInteger(low)).toBe(true);
      expect(dist.cdf(low)).toBeGreaterThanOrEqual(tail * (1 - 1e-13));
      if (low > dist.min) expect(dist.cdf(low - 1)).toBeLessThan(tail);
      // Upper-tail request q = tail, decided on the survival function.
      const high = dist.isf(tail);
      if (high === Infinity) throw new Error(`${label}.isf(${tail}) is infinite`);
      expect(Number.isInteger(high)).toBe(true);
      expect(dist.sf(high)).toBeLessThanOrEqual(tail * (1 + 1e-13));
      if (high > dist.min) expect(dist.sf(high - 1)).toBeGreaterThan(tail);
    }
    for (const p of [0.125, 0.25, 0.5, 0.75, 0.875]) expect(dist.isf(1 - p)).toBe(dist.quantile(p));
  });

  it('lands exactly on a step when given that step of the distribution function', () => {
    const from = dist.quantile(1e-6);
    const to = Math.min(dist.isf(1e-6), from + 3000);
    for (let k = from; k <= to; k++) {
      const below = dist.cdf(k);
      const above = dist.sf(k);
      // A probability near 1 cannot hold a step exactly, so each tail is tested where it is the small one.
      if (below <= 0.5) expect(dist.quantile(below), `${label}.quantile(cdf(${k}))`).toBe(k);
      if (above <= 0.5 && above > 0) expect(dist.isf(above), `${label}.isf(sf(${k}))`).toBe(k);
    }
  });

  it('gives the same quantiles from a long-lived object (which remembers tail probabilities) as from fresh ones', () => {
    const rng = createRng(`memo:${label}`);
    const fresh = (): Distribution => {
      const { name, params } = dist;
      if (name === 'poisson') return poisson(params['rate']!);
      if (name === 'binomial') return binomial(params['size']!, params['prob']!);
      if (name === 'negativeBinomial') return negativeBinomial(params['size']!, params['prob']!);
      if (name === 'geometric') return geometric(params['prob']!);
      return discreteUniform(params['min']!, params['max']!);
    };
    const longLived = fresh();
    for (let i = 0; i < 2000; i++) {
      const u = rng.next();
      expect(longLived.quantile(u)).toBe(fresh().quantile(u));
      expect(longLived.isf(u)).toBe(fresh().isf(u));
    }
  });

  it('treats non-integers and the ends of the support correctly', () => {
    const k = dist.quantile(0.5);
    expect(dist.cdf(k + 0.7)).toBe(dist.cdf(k));
    expect(dist.sf(k + 0.7)).toBe(dist.sf(k));
    expect(dist.density(k + 0.5)).toBe(0);
    expect(dist.density(dist.min - 1)).toBe(0);
    expect(dist.cdf(dist.min - 0.5)).toBe(0);
    expect(dist.sf(dist.min - 0.5)).toBe(1);
    expect(dist.quantile(0)).toBe(dist.min);
    expect(dist.isf(1)).toBe(dist.min);
    expect(dist.quantile(1)).toBe(dist.max);
    expect(dist.isf(0)).toBe(dist.max);
    if (Number.isFinite(dist.max)) {
      expect(dist.cdf(dist.max)).toBe(1);
      expect(dist.sf(dist.max)).toBe(0);
      expect(dist.density(dist.max + 1)).toBe(0);
    }
    expect(dist.cdf(Infinity)).toBe(1);
    expect(dist.sf(Infinity)).toBe(0);
    for (const bad of [NaN, -0.001, 1.001]) {
      expect(dist.quantile(bad)).toBeNaN();
      expect(dist.isf(bad)).toBeNaN();
    }
    expect(dist.cdf(NaN)).toBeNaN();
    expect(dist.sf(NaN)).toBeNaN();
    expect(dist.density(NaN)).toBeNaN();
    expect(dist.discrete).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------
// Moments, by sampling through the quantile function
// ---------------------------------------------------------------------------------------

/** Distributions whose fourth moment is small enough for a sample standard deviation to settle. */
const withMoments: Case[] = [...continuous, ...discrete].filter(
  ({ label }) => !['lognormal(0, 1)', 'studentT(0.5)', 'studentT(1)', 'studentT(3.7)', 'weibull(0.7, 2)', 'gamma(1e6, 1)'].includes(label),
);

describe.each(withMoments)('moments of $label', ({ label, dist }) => {
  it('reports the mean and standard deviation that samples drawn by inverse CDF have', () => {
    const rng = createRng(`moments:${label}`);
    const n = 100_000;
    const sample = new Float64Array(n);
    for (let i = 0; i < n; i++) sample[i] = dist.quantile(rng.next());
    const { mean, sd } = moments(sample);
    // Five standard errors for the mean; 4% for the standard deviation (five standard errors
    // for a kurtosis up to about 25, which covers every case here).
    expect(Math.abs(mean - dist.mean)).toBeLessThan((5 * dist.sd) / Math.sqrt(n));
    expect(Math.abs(sd / dist.sd - 1)).toBeLessThan(0.04);
  });
});

// ---------------------------------------------------------------------------------------
// Family by family: closed forms and identities
// ---------------------------------------------------------------------------------------

describe('normal and lognormal', () => {
  it('normal: centre, spread and symmetry', () => {
    const dist = normal(27.3, 5.1);
    expect(dist.cdf(27.3)).toBe(0.5);
    expect(dist.quantile(0.5)).toBe(27.3);
    expectClose(dist.quantile(0.975), 27.3 + 5.1 * 1.9599639845400534, 1e-15, '97.5th percentile');
    expectClose(dist.density(27.3), 1 / (5.1 * Math.sqrt(2 * Math.PI)), 1e-15, 'peak density');
    for (const d of [0.4, 3, 11, 60]) {
      expectClose(dist.cdf(27.3 - d), dist.sf(27.3 + d), 1e-12, `tails ±${d}`);
      expectClose(dist.density(27.3 - d), dist.density(27.3 + d), 1e-12, `density ±${d}`);
    }
    expect(dist.params).toEqual({ mean: 27.3, sd: 5.1 });
    expect([dist.mean, dist.sd, dist.min, dist.max]).toEqual([27.3, 5.1, -Infinity, Infinity]);
  });

  it('lognormal is the exponential of a normal variable', () => {
    const dist = lognormal(-1, 1.7);
    const base = normal(-1, 1.7);
    for (const x of [1e-30, 0.003, 0.2, 1, 4.5, 3000, 1e40]) {
      expect(dist.cdf(x)).toBe(base.cdf(Math.log(x)));
      expect(dist.sf(x)).toBe(base.sf(Math.log(x)));
      expectClose(dist.density(x) * x, base.density(Math.log(x)), 1e-14, `density at ${x}`);
    }
    expectClose(dist.quantile(0.5), Math.exp(-1), 1e-15, 'median');
    const standard = lognormal(0, 1);
    expectClose(standard.mean, Math.exp(0.5), 1e-15, 'mean');
    expectClose(standard.sd, Math.sqrt((Math.E - 1) * Math.E), 1e-15, 'sd');
    expect(dist.cdf(0)).toBe(0);
    expect(dist.cdf(-3)).toBe(0);
    expect(dist.density(0)).toBe(0);
    expect(dist.density(-3)).toBe(0);
  });
});

describe('uniform, triangular and PERT', () => {
  it('uniform has closed forms', () => {
    const dist = uniform(-2, 5);
    expectClose(dist.cdf(1.5), 0.5, 1e-16, 'cdf at the middle');
    expectClose(dist.sf(4.3), 0.1, 1e-14, 'sf');
    expect(dist.quantile(0.25)).toBe(-0.25);
    expect(dist.isf(0.25)).toBe(3.25);
    expect(dist.density(-2)).toBe(1 / 7);
    expect(dist.density(5)).toBe(1 / 7);
    expect(dist.density(5.0001)).toBe(0);
    expect(dist.mean).toBe(1.5);
    expectClose(dist.sd, 7 / Math.sqrt(12), 1e-15, 'sd');
    // The inverse never leaves the interval, even when min + (max − min) rounds past max.
    const awkward = uniform(0.1, 0.7);
    for (const u of [0, 0.5, 1 - EPS / 2, 1]) {
      expect(awkward.quantile(u)).toBeGreaterThanOrEqual(0.1);
      expect(awkward.quantile(u)).toBeLessThanOrEqual(0.7);
    }
  });

  it('triangular has closed forms, with the mode anywhere from one end to the other', () => {
    const dist = triangular(1, 2, 6);
    expectClose(dist.cdf(2), 0.2, 1e-15, 'cdf at the mode');
    expectClose(dist.quantile(0.2), 2, 1e-15, 'quantile at the mode probability');
    expectClose(dist.cdf(1.5), 0.05, 1e-15, 'left branch');
    expectClose(dist.sf(4), 0.2, 1e-15, 'right branch');
    expectClose(dist.quantile(0.8), 4, 1e-15, 'right-branch quantile');
    expect(dist.density(2)).toBe(0.4);
    expectClose(dist.density(1.5), 0.2, 1e-15, 'density on the way up');
    expectClose(dist.density(4), 0.2, 1e-15, 'density on the way down');
    expect(dist.density(1)).toBe(0);
    expect(dist.density(6)).toBe(0);
    expect(dist.mean).toBe(3);
    expectClose(dist.sd, Math.sqrt((1 + 4 + 36 - 2 - 6 - 12) / 18), 1e-15, 'sd');

    const leftEdge = triangular(0, 0, 4);
    expect(leftEdge.density(0)).toBe(0.5);
    expectClose(leftEdge.cdf(1), 1 - 9 / 16, 1e-15, 'mode at the minimum');
    expectClose(leftEdge.quantile(1 - 9 / 16), 1, 1e-15, 'mode at the minimum, inverse');
    const rightEdge = triangular(-3, 1, 1);
    expect(rightEdge.density(1)).toBe(0.5);
    expectClose(rightEdge.cdf(-1), 0.25, 1e-15, 'mode at the maximum');
    expectClose(rightEdge.quantile(0.25), -1, 1e-15, 'mode at the maximum, inverse');
    expect(rightEdge.quantile(1)).toBe(1);

    const symmetric = triangular(10, 15, 20);
    expectClose(symmetric.quantile(0.5), 15, 1e-15, 'median of a symmetric triangle');
  });

  it('PERT is a beta distribution with its mean at (min + λ·mode + max) / (λ + 2)', () => {
    const dist = pert(2, 5, 30);
    const same = beta(1 + (4 * 3) / 28, 1 + (4 * 25) / 28, 2, 30);
    for (const x of [2.5, 4, 5, 9, 17, 29]) {
      expect(dist.cdf(x)).toBe(same.cdf(x));
      expect(dist.density(x)).toBe(same.density(x));
    }
    for (const p of [0.01, 0.3, 0.5, 0.95]) expect(dist.quantile(p)).toBe(same.quantile(p));
    expect(dist.name).toBe('pert');
    expect(dist.params).toEqual({ min: 2, mode: 5, max: 30, lambda: 4 });
    expectClose(dist.mean, (2 + 4 * 5 + 30) / 6, 1e-15, 'mean');
    expectClose(dist.sd, Math.sqrt(((dist.mean - 2) * (30 - dist.mean)) / 7), 1e-14, 'sd');
    // The density peaks at the mode.
    expect(dist.density(5)).toBeGreaterThan(dist.density(4.9));
    expect(dist.density(5)).toBeGreaterThan(dist.density(5.1));
    // A larger lambda concentrates the distribution around the mode.
    const tight = pert(2, 5, 30, 40);
    expectClose(tight.mean, (2 + 40 * 5 + 30) / 42, 1e-15, 'mean with lambda = 40');
    expect(tight.sd).toBeLessThan(dist.sd / 2);
    // The mode may sit on a bound.
    expect(pert(0, 0, 10).density(0)).toBeGreaterThan(0);
    expect(pert(0, 10, 10).density(10)).toBeGreaterThan(0);
  });
});

describe('exponential, Weibull and logistic', () => {
  it('exponential has closed forms and no memory', () => {
    const dist = exponential(0.25);
    expectClose(dist.cdf(4), 1 - Math.exp(-1), 1e-15, 'cdf');
    expectClose(dist.sf(40), Math.exp(-10), 1e-15, 'sf');
    expectClose(dist.quantile(0.5), 4 * Math.LN2, 1e-15, 'median');
    expectClose(dist.isf(1e-30), 4 * 30 * Math.LN10, 1e-15, 'far upper quantile');
    expectClose(dist.cdf(1e-20), 2.5e-21, 1e-15, 'tiny argument');
    expectClose(dist.sf(3) * dist.sf(5.5), dist.sf(8.5), 1e-15, 'memorylessness');
    expect(dist.density(0)).toBe(0.25);
    expect(dist.density(-1)).toBe(0);
    expect([dist.mean, dist.sd]).toEqual([4, 4]);
    expect(Object.is(dist.isf(1), 0)).toBe(true);
    expect(Object.is(dist.quantile(0), 0)).toBe(true);
  });

  it('exponential is gamma with shape 1 and Weibull with shape 1', () => {
    const dist = exponential(0.25);
    const asGamma = gamma(1, 0.25);
    const asWeibull = weibull(1, 4);
    for (const x of [1e-9, 0.3, 4, 19, 250]) {
      for (const other of [asGamma, asWeibull]) {
        expectClose(other.cdf(x), dist.cdf(x), 1e-13, `${other.name}.cdf(${x})`);
        expectClose(other.sf(x), dist.sf(x), 1e-13, `${other.name}.sf(${x})`);
        expectClose(other.density(x), dist.density(x), 1e-13, `${other.name}.density(${x})`);
      }
    }
    for (const p of [1e-12, 0.01, 0.5, 0.99]) {
      expectClose(asGamma.quantile(p), dist.quantile(p), 1e-13, `gamma quantile at ${p}`);
      expectClose(asWeibull.quantile(p), dist.quantile(p), 1e-13, `Weibull quantile at ${p}`);
      expectClose(asGamma.isf(p), dist.isf(p), 1e-13, `gamma isf at ${p}`);
    }
  });

  it('Weibull has closed forms and a density that behaves at zero and far out', () => {
    const dist = weibull(1.8, 30);
    expectClose(dist.mean, 26.678601973566387, 1e-14, 'mean');
    expectClose(dist.sd, 15.336803628467822, 1e-13, 'sd');
    expectClose(dist.quantile(0.5), 30 * Math.pow(Math.LN2, 1 / 1.8), 1e-15, 'median');
    expectClose(dist.sf(30), Math.exp(-1), 1e-15, 'sf at the scale');
    expectClose(dist.cdf(30), 1 - Math.exp(-1), 1e-15, 'cdf at the scale');
    expect(weibull(0.7, 2).density(0)).toBe(Infinity);
    expect(weibull(1, 2).density(0)).toBe(0.5);
    expect(weibull(1.8, 30).density(0)).toBe(0);
    expect(weibull(12, 0.5).density(1e30)).toBe(0);
    expect(weibull(12, 0.5).density(-1)).toBe(0);
    for (const shape of [0.2, 1 / 3, 1, 5]) expect(Object.is(weibull(shape, 2).isf(1), 0)).toBe(true);
  });

  it('logistic has closed forms and symmetric tails', () => {
    const dist = logistic(5, 0.3);
    expectClose(dist.cdf(5.3), 1 / (1 + Math.exp(-1)), 1e-15, 'cdf');
    expectClose(dist.quantile(0.9), 5 + 0.3 * Math.log(9), 1e-15, 'quantile');
    expectClose(dist.isf(1e-40), 5 + 0.3 * 40 * Math.LN10, 1e-15, 'far upper quantile');
    expectClose(dist.density(5), 1 / (4 * 0.3), 1e-15, 'peak density');
    expectClose(dist.sd, (0.3 * Math.PI) / Math.sqrt(3), 1e-15, 'sd');
    expect(dist.mean).toBe(5);
    for (const d of [0.1, 1, 7, 100]) {
      expectClose(dist.cdf(5 - d), dist.sf(5 + d), 1e-14, `tails ±${d}`);
      expectClose(dist.density(5 - d), dist.density(5 + d), 1e-14, `density ±${d}`);
    }
    expect(dist.quantile(0.5)).toBe(5);
  });
});

describe('gamma and beta', () => {
  it('gamma: chi-square probabilities, the Erlang closed form, scaling and the density at zero', () => {
    // A chi-square variable with k degrees of freedom is gamma(k/2, 1/2).
    expectClose(gamma(0.5, 0.5).quantile(0.95), 3.8414588206941263, 1e-14, 'chi-square 95th percentile, 1 df');
    expectClose(gamma(1, 0.5).quantile(0.95), 5.99146454710798, 1e-14, 'chi-square 95th percentile, 2 df');
    expectClose(gamma(5, 0.5).isf(0.05), 18.307038053275146, 1e-14, 'chi-square 95th percentile, 10 df');
    expectClose(gamma(50, 0.5).isf(0.05), 124.34211340400407, 1e-14, 'chi-square 95th percentile, 100 df');
    expectClose(gamma(2, 0.5).cdf(3), 0.4421745996289254, 1e-14, 'P(χ²₄ <= 3)');
    // Shape 2: F(x) = 1 − exp(−x)(1 + x).
    const erlang = gamma(2, 1);
    for (const x of [0.01, 0.8, 3, 11, 60]) {
      expectClose(erlang.sf(x), Math.exp(-x) * (1 + x), 1e-13, `Erlang sf(${x})`);
      expectClose(erlang.density(x), x * Math.exp(-x), 1e-13, `Erlang density(${x})`);
    }
    const scaled = gamma(3.3, 40);
    const unit = gamma(3.3, 1);
    for (const x of [0.001, 0.05, 0.2, 1]) {
      expect(scaled.cdf(x)).toBe(unit.cdf(x * 40));
      expectClose(scaled.density(x), 40 * unit.density(x * 40), 1e-15, `density scaling at ${x}`);
    }
    expectClose(scaled.quantile(0.3), unit.quantile(0.3) / 40, 1e-15, 'quantile scaling');
    expect([scaled.mean, scaled.sd]).toEqual([3.3 / 40, Math.sqrt(3.3) / 40]);
    expect(gamma(0.3, 2).density(0)).toBe(Infinity);
    expect(gamma(1, 2).density(0)).toBe(2);
    expect(gamma(2.5, 2).density(0)).toBe(0);
    expect(gamma(2.5, 2).density(-1)).toBe(0);
    expect(gamma(2.5, 2).cdf(-1)).toBe(0);
  });

  it('beta: uniform and power-law special cases, the arcsine law, reflection and rescaling', () => {
    const flat = beta(1, 1);
    for (const x of [0.001, 0.2, 0.5, 0.83]) {
      expectClose(flat.cdf(x), x, 1e-14, `beta(1, 1).cdf(${x})`);
      expectClose(flat.density(x), 1, 1e-14, `beta(1, 1).density(${x})`);
      expectClose(flat.quantile(x), x, 1e-14, `beta(1, 1).quantile(${x})`);
      expectClose(beta(3.5, 1).cdf(x), Math.pow(x, 3.5), 1e-13, `beta(3.5, 1).cdf(${x})`);
      expectClose(beta(1, 3.5).sf(x), Math.pow(1 - x, 3.5), 1e-13, `beta(1, 3.5).sf(${x})`);
    }
    const arcsine = beta(0.5, 0.5);
    for (const p of [1e-8, 0.1, 0.5, 0.9]) {
      expectClose(arcsine.quantile(p), Math.sin((Math.PI * p) / 2) ** 2, 1e-13, `arcsine quantile at ${p}`);
    }
    expectClose(arcsine.density(0.3), 1 / (Math.PI * Math.sqrt(0.3 * 0.7)), 1e-14, 'arcsine density');
    const dist = beta(2.5, 6);
    const mirror = beta(6, 2.5);
    for (const x of [0.0625, 0.25, 0.5, 0.875]) {
      expectClose(dist.cdf(x), mirror.sf(1 - x), 1e-13, `reflection at ${x}`);
      expectClose(dist.density(x), mirror.density(1 - x), 1e-13, `density reflection at ${x}`);
    }
    expectClose(dist.quantile(0.3), 1 - mirror.isf(0.3), 1e-13, 'quantile reflection');
    const stretched = beta(2.5, 6, -10, 40);
    for (const x of [0.01, 0.2, 0.5, 0.9]) {
      expectClose(stretched.cdf(-10 + 50 * x), dist.cdf(x), 1e-13, `rescaled cdf at ${x}`);
      expectClose(stretched.density(-10 + 50 * x), dist.density(x) / 50, 1e-13, `rescaled density at ${x}`);
    }
    expectClose(stretched.quantile(0.3), -10 + 50 * dist.quantile(0.3), 1e-14, 'rescaled quantile');
    expectClose(stretched.mean, -10 + (50 * 2.5) / 8.5, 1e-15, 'mean');
    expectClose(stretched.sd, (50 * Math.sqrt((2.5 * 6) / 9.5)) / 8.5, 1e-15, 'sd');
    expect(stretched.params).toEqual({ alpha: 2.5, beta: 6, min: -10, max: 40 });
    expect(beta(0.5, 2).density(0)).toBe(Infinity);
    expect(beta(1, 3, 0, 2).density(0)).toBe(1.5);
    expect(beta(2, 3).density(0)).toBe(0);
    expect(beta(2, 0.5).density(1)).toBe(Infinity);
    expect(beta(3, 1, 0, 2).density(2)).toBe(1.5);
    expect(beta(2, 3).density(1)).toBe(0);
  });

  it('beta keeps the upper end precise by measuring from the nearer bound', () => {
    // The 1 − 1e-9 quantile of beta(1, 2) is 1 − sqrt(1e-9) on [0, 1], so 1e6·sqrt(1e-9) below the top of [0, 1e6].
    const dist = beta(1, 2, 0, 1e6);
    expectClose(1e6 - dist.isf(1e-9), 1e6 * Math.sqrt(1e-9), 1e-9, 'distance from the maximum');
    // With the maximum at zero the distance from it is the value itself, and nothing is lost.
    const belowZero = beta(1, 2, -1, 0);
    // (A tail of 1e-30 is itself only good to |ln 1e-30| rounding units, about 1e-14.)
    expectClose(belowZero.isf(1e-30), -1e-15, 5e-14, 'isf(1e-30) on [−1, 0]');
    expectClose(belowZero.sf(belowZero.isf(1e-30)), 1e-30, 1e-13, 'sf(isf(1e-30)) on [−1, 0]');
    const aboveZero = beta(2, 1);
    expectClose(aboveZero.quantile(1e-30), 1e-15, 5e-14, 'quantile(1e-30) on [0, 1]');
  });
});

describe('Student t', () => {
  it('is the Cauchy distribution for one degree of freedom', () => {
    const dist = studentT(1);
    for (const x of [-250, -3, -0.4, 0, 0.7, 12, 1e6]) {
      // The angle form of 1/2 + atan(x) / π, which does not cancel in the lower tail.
      expectClose(dist.cdf(x), Math.atan2(1, -x) / Math.PI, 2e-14, `cdf(${x})`);
      expectClose(dist.sf(x), Math.atan2(1, x) / Math.PI, 2e-14, `sf(${x})`);
      expectClose(dist.density(x), 1 / (Math.PI * (1 + x * x)), 1e-14, `density(${x})`);
    }
    for (const p of [1e-10, 0.01, 0.2, 0.4]) expectClose(dist.quantile(p), -1 / Math.tan(Math.PI * p), 1e-13, `quantile(${p})`);
    // Tails far beyond the square root of the largest double.
    expectClose(dist.sf(1e200), 1 / (Math.PI * 1e200), 1e-12, 'sf(1e200)');
    expectClose(dist.cdf(-1e300), 1 / (Math.PI * 1e300), 1e-12, 'cdf(−1e300)');
    expectClose(dist.isf(1e-200), 1 / (Math.PI * 1e-200), 1e-12, 'isf(1e-200)');
    expect(dist.mean).toBeNaN();
    expect(dist.sd).toBeNaN();
  });

  it('has the closed form for two degrees of freedom', () => {
    const dist = studentT(2);
    for (const x of [-4000, -40, -1.3, 0.2, 6]) {
      // P(T > |x|) = 1 / (s (s + |x|)) with s = sqrt(2 + x²): the textbook 1/2 − x / (2s), without its cancellation.
      const root = Math.sqrt(2 + x * x);
      const tail = 1 / (root * (root + Math.abs(x)));
      expectClose(dist.cdf(x), x < 0 ? tail : 1 - tail, 1e-14, `cdf(${x})`);
      expectClose(dist.sf(-x), x < 0 ? tail : 1 - tail, 1e-14, `sf(${-x})`);
    }
    for (const p of [0.001, 0.1, 0.35]) {
      expectClose(dist.quantile(p), (2 * p - 1) / Math.sqrt(2 * p * (1 - p)), 1e-13, `quantile(${p})`);
    }
    expect(dist.mean).toBe(0);
    expect(dist.sd).toBe(Infinity);
  });

  it('reproduces critical values and probabilities from tables', () => {
    const critical: ReadonlyArray<readonly [number, number]> = [
      [1, 12.706204736174692],
      [2, 4.302652729749462],
      [5, 2.570581835636314],
      [10, 2.2281388519862735],
      [30, 2.0422724563012378],
    ];
    for (const [df, value] of critical) {
      expectClose(studentT(df).quantile(0.975), value, 1e-13, `97.5th percentile, ${df} df`);
      expectClose(studentT(df).isf(0.025), value, 1e-13, `upper 2.5% point, ${df} df`);
      expectClose(studentT(df).quantile(0.025), -value, 1e-13, `2.5th percentile, ${df} df`);
    }
    expectClose(studentT(5).cdf(2), 0.9490302605850709, 1e-14, 'P(T₅ <= 2)');
    expectClose(studentT(3).cdf(-1.5), 0.11529193262241141, 1e-14, 'P(T₃ <= −1.5)');
    expectClose(studentT(0.5).cdf(0.001), 0.5 + 0.0002696761657561275, 1e-15, 'just above the centre, df = 0.5');
  });

  it('is symmetric, shifts and scales, and approaches the normal distribution', () => {
    const dist = studentT(3.7);
    for (const x of [0.01, 1, 4.5, 1e5]) {
      expect(dist.cdf(-x)).toBe(dist.sf(x));
      expect(dist.density(-x)).toBe(dist.density(x));
      expect(dist.quantile(0.2)).toBe(-dist.isf(0.2));
    }
    expect(dist.quantile(0.5)).toBe(0);
    const moved = studentT(3.7, 100, 15);
    for (const x of [40, 99, 100, 131, 400]) {
      expect(moved.cdf(x)).toBe(dist.cdf((x - 100) / 15));
      expectClose(moved.density(x), dist.density((x - 100) / 15) / 15, 1e-15, `density at ${x}`);
    }
    expectClose(moved.quantile(0.9), 100 + 15 * dist.quantile(0.9), 1e-15, 'quantile');
    expect(moved.mean).toBe(100);
    expectClose(moved.sd, 15 * Math.sqrt(3.7 / 1.7), 1e-15, 'sd');
    // The relative difference from the normal distribution is of the order x⁴ / (4 df).
    const nearlyNormal = studentT(1e15);
    for (const x of [-6, -1.2, 0.3, 2.5]) expectClose(nearlyNormal.cdf(x), normCdf(x), 1e-11, `cdf(${x}) with 1e15 df`);
    expectClose(nearlyNormal.quantile(0.01), normQuantile(0.01), 1e-11, 'quantile with 1e15 df');
    expectClose(nearlyNormal.density(1.1), Math.exp(-0.605) / Math.sqrt(2 * Math.PI), 1e-11, 'density with 1e15 df');
  });
});

describe('piecewise-linear and histogram distributions', () => {
  const points: ReadonlyArray<readonly [number, number]> = [
    [0, 10],
    [0.25, 20],
    [0.5, 22],
    [0.875, 40],
    [1, 100],
  ];

  it('piecewiseLinear passes through its points and is linear between them', () => {
    const dist = piecewiseLinear(points);
    for (const [p, x] of points) {
      expect(dist.cdf(x)).toBe(p);
      expect(dist.quantile(p)).toBe(x);
      expect(dist.sf(x)).toBe(1 - p);
      expect(dist.isf(1 - p)).toBe(x);
    }
    expect(dist.cdf(15)).toBe(0.125);
    expect(dist.quantile(0.125)).toBe(15);
    expect(dist.cdf(21)).toBe(0.375);
    expect(dist.sf(70)).toBe(0.0625);
    expect(dist.isf(0.0625)).toBe(70);
    expect(dist.density(15)).toBe(0.025);
    expect(dist.density(21)).toBe(0.125);
    expect(dist.density(50)).toBe(0.125 / 60);
    expect(dist.density(9.99)).toBe(0);
    expect(dist.density(100.01)).toBe(0);
    expect([dist.min, dist.max]).toEqual([10, 100]);
    expectClose(dist.mean, 0.25 * 15 + 0.25 * 21 + 0.375 * 31 + 0.125 * 70, 1e-15, 'mean');
    const second = 0.25 * (100 + 200 + 400) + 0.25 * (400 + 440 + 484) + 0.375 * (484 + 880 + 1600) + 0.125 * (1600 + 4000 + 10000);
    expectClose(dist.sd, Math.sqrt(second / 3 - dist.mean ** 2), 1e-13, 'sd');
    expect(dist.name).toBe('piecewiseLinear');
  });

  it('keeps tiny probabilities in either tail apart', () => {
    const dist = piecewiseLinear([
      [0, 0],
      [1e-20, 1],
      [1 - 1e-12, 2],
      [1, 3],
    ]);
    expectClose(dist.cdf(0.5), 5e-21, 1e-15, 'lower tail');
    expectClose(dist.quantile(5e-21), 0.5, 1e-15, 'lower-tail quantile');
    const upper = dist.sf(2.5);
    expect(upper).toBeGreaterThan(0);
    expectClose(dist.isf(upper), 2.5, 1e-15, 'upper-tail quantile');
  });

  it('fromQuantiles sorts the points and closes the ends with min and max', () => {
    const dist = fromQuantiles(
      [
        [0.5, 1.2],
        [0.05, 0.4],
        [0.95, 3.5],
      ],
      0,
      10,
    );
    expect([dist.min, dist.max]).toEqual([0, 10]);
    expect(dist.quantile(0.05)).toBe(0.4);
    expect(dist.quantile(0.5)).toBe(1.2);
    expectClose(dist.quantile(0.95), 3.5, 1e-15, '95th percentile');
    expectClose(dist.cdf(0.2), 0.025, 1e-15, 'below the first quantile');
    expectClose(dist.sf(6.75), 0.025, 1e-14, 'above the last quantile');
    // Points at p = 0 and p = 1 take precedence over min and max.
    const closed = fromQuantiles(
      [
        [0, 3],
        [0.5, 4],
        [1, 9],
      ],
      -100,
      100,
    );
    expect([closed.min, closed.max]).toEqual([3, 9]);
    expect(closed.quantile(0.75)).toBe(6.5);
  });

  it('histogram spreads values evenly within bins and skips the gaps between them', () => {
    const dist = histogram([
      { min: 4, max: 6, weight: 2 },
      { min: 0, max: 1, weight: 2 },
      { min: 1, max: 2, weight: 4 },
    ]);
    expect([dist.min, dist.max]).toEqual([0, 6]);
    expect(dist.cdf(0.5)).toBe(0.125);
    expect(dist.cdf(1.5)).toBe(0.5);
    expect(dist.cdf(2)).toBe(0.75);
    expect(dist.cdf(3)).toBe(0.75);
    expect(dist.sf(3)).toBe(0.25);
    expect(dist.cdf(5)).toBe(0.875);
    expect(dist.density(0.5)).toBe(0.25);
    expect(dist.density(1.5)).toBe(0.5);
    expect(dist.density(3)).toBe(0);
    expect(dist.density(5)).toBe(0.125);
    expect(dist.quantile(0.75)).toBe(2);
    expect(dist.isf(0.25)).toBe(2);
    expect(dist.quantile(0.875)).toBe(5);
    expect(dist.quantile(0.75 + 1e-12)).toBeGreaterThan(4);
    expect(dist.isf(0.25 - 1e-12)).toBeGreaterThan(4);
    expectClose(dist.mean, 0.25 * 0.5 + 0.5 * 1.5 + 0.25 * 5, 1e-15, 'mean');
    const rng = createRng('histogram gaps');
    for (let i = 0; i < 5000; i++) {
      const x = dist.quantile(rng.next());
      expect(x >= 0 && x <= 6 && !(x > 2 && x < 4)).toBe(true);
    }
  });

  it('histogram ignores empty bins and normalises the weights', () => {
    const dist = histogram([
      { min: -5, max: 0, weight: 0 },
      { min: 0, max: 10, weight: 30 },
      { min: 10, max: 20, weight: 90 },
      { min: 20, max: 90, weight: 0 },
    ]);
    expect([dist.min, dist.max]).toEqual([0, 20]);
    expect(dist.cdf(10)).toBe(0.25);
    expect(dist.quantile(0.625)).toBe(15);
    expect(dist.params['bins']).toBe(4);
  });
});

describe('discrete families', () => {
  it('finds quantiles beyond 2^53, where not every whole number is a number, without searching for ever', () => {
    // Medians of the order of 1e12 to 1e24 and beyond: the bracket of the search stops shrinking
    // once its ends are neighbouring numbers.
    const cases: Distribution[] = [negativeBinomial(1e-12, 1e-24), negativeBinomial(3, 1e-18), geometric(1e-17), geometric(1e-20), poisson(1e17), poisson(4e18)];
    const started = performance.now();
    for (const dist of cases) {
      let previous = -Infinity;
      for (const p of [1e-9, 0.01, 0.25, 0.5, 0.75, 0.99, 1 - 1e-9]) {
        const k = dist.quantile(p);
        expect(Number.isFinite(k), `${dist.name} quantile(${p})`).toBe(true);
        expect(k).toBeGreaterThanOrEqual(previous);
        // The answer is the first number at which the distribution function reaches p (up to the slack of a step).
        expect(dist.cdf(k)).toBeGreaterThanOrEqual(p * (1 - 1e-9));
        previous = k;
      }
      expect(Number.isFinite(dist.isf(0.5))).toBe(true);
    }
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('Poisson: probabilities, tails and its link to the gamma distribution', () => {
    const dist = poisson(3);
    const masses = [
      0.049787068367863944, 0.14936120510359185, 0.22404180765538773, 0.22404180765538778, 0.16803135574154082, 0.10081881344492449,
      0.050409406722462247,
    ];
    masses.forEach((mass, k) => expectClose(dist.density(k), mass, 1e-14, `P(X = ${k})`));
    expectClose(dist.cdf(1), 0.19914827347145581, 1e-14, 'P(X <= 1)');
    expectClose(dist.cdf(5), 0.9160820579686966, 1e-14, 'P(X <= 5)');
    expectClose(dist.sf(19), 8.314423588191698e-11, 1e-13, 'P(X > 19)');
    expectClose(dist.sf(30), 4.1254051981139436e-21, 1e-13, 'P(X > 30)');
    for (const k of [0, 2, 7, 15]) {
      expectClose(dist.cdf(k), gamma(k + 1, 1).sf(3), 1e-14, `P(X <= ${k}) as a gamma tail`);
      expectClose(dist.cdf(k), gammaQ(k + 1, 3), 1e-15, `P(X <= ${k}) as an incomplete gamma function`);
      expectClose(dist.sf(k), gammaP(k + 1, 3), 1e-15, `P(X > ${k}) as an incomplete gamma function`);
    }
    expect([dist.mean, dist.sd, dist.min, dist.max]).toEqual([3, Math.sqrt(3), 0, Infinity]);
    // The median of a Poisson with a large whole-number mean is that mean, at any size.
    for (const mean of [1e6, 1e9, 1e12, 1e15]) expect(poisson(mean).quantile(0.5)).toBe(mean);
  });

  it('binomial: probabilities, symmetry, its link to the beta function and the degenerate cases', () => {
    const dist = binomial(10, 0.3);
    expectClose(dist.density(8), 0.0014467005000000008, 1e-14, 'P(X = 8)');
    expectClose(dist.density(9), 0.00013778099999999991, 1e-14, 'P(X = 9)');
    expectClose(dist.density(10), 5.9048999999999975e-6, 1e-14, 'P(X = 10)');
    expectClose(dist.density(0), 0.7 ** 10, 1e-14, 'P(X = 0)');
    for (let k = 0; k < 10; k++) {
      expectClose(dist.cdf(k), betaIncUpper(k + 1, 10 - k, 0.3), 1e-15, `P(X <= ${k}) as an incomplete beta function`);
      expectClose(dist.cdf(k), betaInc(10 - k, k + 1, 0.7), 1e-13, `P(X <= ${k}) by reflection`);
      // Counting failures instead of successes mirrors the distribution.
      expectClose(dist.cdf(k), binomial(10, 0.7).sf(9 - k), 1e-13, `mirror image at ${k}`);
    }
    const fair = binomial(12, 0.5);
    for (let k = 0; k <= 12; k++) expectClose(fair.density(k), fair.density(12 - k), 1e-14, `fair coin symmetry at ${k}`);
    expect(fair.quantile(0.5)).toBe(6);
    // When n p is a whole number it is the median, however large n is.
    for (const n of [1e6, 1e9, 1e12, 1e15]) {
      expect(binomial(n, 0.5).quantile(0.5)).toBe(n / 2);
      expect(binomial(n, 0.25).quantile(0.5)).toBe(n / 4);
    }
    expect([dist.mean, dist.min, dist.max]).toEqual([3, 0, 10]);
    expectClose(dist.sd, Math.sqrt(2.1), 1e-15, 'sd');

    const never = binomial(5, 0);
    const always = binomial(5, 1);
    const noTrials = binomial(0, 0.3);
    for (const u of [0, 1e-9, 0.5, 0.999, 1]) {
      expect(never.quantile(u)).toBe(u === 1 ? 5 : 0);
      expect(always.quantile(u)).toBe(u === 0 ? 0 : 5);
      expect(noTrials.quantile(u)).toBe(0);
    }
    expect(never.density(0)).toBe(1);
    expect(never.cdf(0)).toBe(1);
    expect(always.density(5)).toBe(1);
    expect(always.cdf(4)).toBe(0);
    expect(always.sf(4)).toBe(1);
    expect(noTrials.density(0)).toBe(1);
  });

  it('negative binomial: probabilities, moments, R quantiles and the geometric special case', () => {
    const dist = negativeBinomial(3, 0.4);
    // P(X = k) = C(k + r − 1, k) p^r (1 − p)^k for whole r.
    const choose = [1, 3, 6, 10, 15, 21];
    choose.forEach((c, k) => expectClose(dist.density(k), c * 0.4 ** 3 * 0.6 ** k, 1e-14, `P(X = ${k})`));
    expectClose(dist.mean, (3 * 0.6) / 0.4, 1e-15, 'mean');
    expectClose(dist.sd, Math.sqrt((3 * 0.6) / 0.16), 1e-15, 'sd');
    const overdispersed = negativeBinomial(2.5, 0.2);
    expect([0.1, 0.5, 0.9].map((p) => overdispersed.quantile(p))).toEqual([2, 9, 19]);
    const single = negativeBinomial(1, 0.3);
    const asGeometric = geometric(0.3);
    for (let k = 0; k < 40; k++) {
      expectClose(single.density(k), asGeometric.density(k), 1e-13, `P(X = ${k})`);
      expectClose(single.cdf(k), asGeometric.cdf(k), 1e-13, `P(X <= ${k})`);
      expectClose(single.sf(k), asGeometric.sf(k), 1e-13, `P(X > ${k})`);
    }
    const certain = negativeBinomial(2, 1);
    expect(certain.density(0)).toBe(1);
    expect(certain.density(1)).toBe(0);
    expect(certain.quantile(0.999)).toBe(0);
  });

  it('geometric: closed forms, far tails and the certain case', () => {
    const dist = geometric(0.3);
    for (const k of [0, 1, 4, 30, 400]) {
      expectClose(dist.density(k), 0.3 * 0.7 ** k, 1e-13, `P(X = ${k})`);
      expectClose(dist.sf(k), 0.7 ** (k + 1), 1e-13, `P(X > ${k})`);
      expectClose(dist.cdf(k), 1 - 0.7 ** (k + 1), 1e-14, `P(X <= ${k})`);
    }
    expect(dist.quantile(0.3)).toBe(0);
    expect(dist.quantile(0.51)).toBe(1);
    expect(dist.quantile(0.5100000001)).toBe(2);
    expect(dist.isf(1e-200)).toBe(Math.ceil(Math.log(1e-200) / Math.log(0.7) - 1));
    expectClose(dist.mean, 0.7 / 0.3, 1e-15, 'mean');
    expectClose(dist.sd, Math.sqrt(0.7) / 0.3, 1e-15, 'sd');
    const rare = geometric(1e-9);
    expectClose(rare.cdf(1e9), 1 - Math.exp(-1), 1e-8, 'a rare event over many trials');
    const certain = geometric(1);
    expect([certain.min, certain.max, certain.mean, certain.sd]).toEqual([0, 0, 0, 0]);
    expect(certain.density(0)).toBe(1);
    expect(certain.quantile(0.7)).toBe(0);
    expect(certain.cdf(0)).toBe(1);
  });

  it('discrete uniform: equal probabilities and exact steps', () => {
    const dist = discreteUniform(-3, 8);
    for (let k = -3; k <= 8; k++) {
      expect(dist.density(k)).toBe(1 / 12);
      expect(dist.cdf(k)).toBe((k + 4) / 12);
      expect(dist.quantile((k + 4) / 12)).toBe(k);
    }
    expect(dist.quantile(1e-300)).toBe(-3);
    expect(dist.quantile(1 / 12 + 1e-9)).toBe(-2);
    expect(dist.mean).toBe(2.5);
    expectClose(dist.sd, Math.sqrt(143 / 12), 1e-15, 'sd');
    const single = discreteUniform(5, 5);
    expect([single.quantile(0), single.quantile(0.4), single.quantile(1)]).toEqual([5, 5, 5]);
    expect(single.density(5)).toBe(1);
    expect(single.sd).toBe(0);
    const die = discreteUniform(1, 6);
    const counts = new Array<number>(7).fill(0);
    for (let i = 0; i < 6000; i++) counts[die.quantile((i + 0.5) / 6000)]! += 1;
    expect(counts.slice(1)).toEqual([1000, 1000, 1000, 1000, 1000, 1000]);
  });
});

// ---------------------------------------------------------------------------------------
// Parameter validation
// ---------------------------------------------------------------------------------------

describe('parameter validation', () => {
  const bad = (build: () => unknown, message: RegExp): void => {
    expect(build).toThrow(RangeError);
    expect(build).toThrow(message);
  };

  it('names the family, the parameter and the offending value', () => {
    bad(() => normal(0, -1), /^normal: sd must be a positive number, got -1$/);
    bad(() => normal(0, 0), /^normal: sd must be a positive number, got 0$/);
    bad(() => normal(NaN, 1), /^normal: mean must be a finite number, got NaN$/);
    bad(() => normal(0, Infinity), /^normal: sd must be a positive number, got Infinity$/);
    bad(() => normal('3' as unknown as number, 1), /^normal: mean must be a finite number, got 3$/);
    bad(() => lognormal(0, 0), /^lognormal: sdlog must be a positive number, got 0$/);
    bad(() => lognormal(Infinity, 1), /^lognormal: meanlog must be a finite number, got Infinity$/);
    bad(() => exponential(0), /^exponential: rate must be a positive number, got 0$/);
    bad(() => exponential(-2), /^exponential: rate must be a positive number, got -2$/);
    bad(() => gamma(0, 1), /^gamma: shape must be a positive number, got 0$/);
    bad(() => gamma(1, -1), /^gamma: rate must be a positive number, got -1$/);
    bad(() => beta(0, 1), /^beta: alpha must be a positive number, got 0$/);
    bad(() => beta(1, NaN), /^beta: beta must be a positive number, got NaN$/);
    bad(() => weibull(-1, 1), /^weibull: shape must be a positive number, got -1$/);
    bad(() => weibull(1, 0), /^weibull: scale must be a positive number, got 0$/);
    bad(() => logistic(0, 0), /^logistic: scale must be a positive number, got 0$/);
    bad(() => logistic(NaN, 1), /^logistic: location must be a finite number, got NaN$/);
    bad(() => studentT(0), /^studentT: df must be a positive number, got 0$/);
    bad(() => studentT(3, NaN), /^studentT: location must be a finite number, got NaN$/);
    bad(() => studentT(3, 0, -1), /^studentT: scale must be a positive number, got -1$/);
    bad(() => poisson(0), /^poisson: rate must be a positive number, got 0$/);
    bad(() => poisson(Infinity), /^poisson: rate must be a positive number, got Infinity$/);
  });

  it('explains what is wrong with a range', () => {
    bad(() => uniform(1, 1), /^uniform: min must be less than max, got min = 1 and max = 1$/);
    bad(() => uniform(2, 1), /^uniform: min must be less than max, got min = 2 and max = 1$/);
    bad(() => uniform(NaN, 1), /^uniform: min must be a finite number, got NaN$/);
    bad(() => uniform(0, Infinity), /^uniform: max must be a finite number, got Infinity$/);
    bad(() => triangular(3, 3, 3), /^triangular: min must be less than max, got min = 3 and max = 3$/);
    bad(() => triangular(0, 5, 4), /^triangular: mode must lie between min and max, got mode = 5 with min = 0 and max = 4$/);
    bad(() => triangular(0, NaN, 4), /^triangular: mode must be a finite number, got NaN$/);
    bad(() => pert(0, 11, 10), /^pert: mode must lie between min and max, got mode = 11 with min = 0 and max = 10$/);
    bad(() => pert(0, 5, 10, 0), /^pert: lambda must be a positive number, got 0$/);
    bad(() => pert(10, 5, 0), /^pert: min must be less than max, got min = 10 and max = 0$/);
    bad(() => beta(1, 1, 5, 5), /^beta: min must be less than max, got min = 5 and max = 5$/);
  });

  it('checks the parameters of the discrete families', () => {
    bad(() => binomial(2.5, 0.5), /^binomial: size must be a whole number of trials \(0 or more\), got 2\.5$/);
    bad(() => binomial(-1, 0.5), /^binomial: size must be a whole number of trials \(0 or more\), got -1$/);
    bad(() => binomial(10, 1.5), /^binomial: prob must be a probability between 0 and 1, got 1\.5$/);
    bad(() => binomial(10, NaN), /^binomial: prob must be a probability between 0 and 1, got NaN$/);
    bad(() => negativeBinomial(0, 0.5), /^negativeBinomial: size must be a positive number, got 0$/);
    bad(() => negativeBinomial(2, 0), /^negativeBinomial: prob must be a probability above 0 and at most 1, got 0$/);
    bad(() => negativeBinomial(2, 1.2), /^negativeBinomial: prob must be a probability above 0 and at most 1, got 1\.2$/);
    bad(() => geometric(0), /^geometric: prob must be a probability above 0 and at most 1, got 0$/);
    bad(() => geometric(1.5), /^geometric: prob must be a probability above 0 and at most 1, got 1\.5$/);
    bad(() => discreteUniform(1.5, 3), /^discreteUniform: min and max must be whole numbers, got min = 1\.5 and max = 3$/);
    bad(() => discreteUniform(5, 2), /^discreteUniform: min must not exceed max, got min = 5 and max = 2$/);
  });

  it('checks quantile points', () => {
    bad(() => piecewiseLinear([[0, 1]]), /^piecewiseLinear: at least two \[probability, value\] points are needed$/);
    bad(
      () =>
        piecewiseLinear([
          [0.1, 1],
          [1, 2],
        ]),
      /^piecewiseLinear: the first point must have probability 0 \(it is the minimum\), got 0\.1$/,
    );
    bad(
      () =>
        piecewiseLinear([
          [0, 1],
          [0.9, 2],
        ]),
      /^piecewiseLinear: the last point must have probability 1 \(it is the maximum\), got 0\.9$/,
    );
    bad(
      () =>
        piecewiseLinear([
          [0, 1],
          [0.6, 2],
          [0.6, 3],
          [1, 4],
        ]),
      /^piecewiseLinear: probabilities must increase from one point to the next, got 0\.6 then 0\.6$/,
    );
    bad(
      () =>
        piecewiseLinear([
          [0, 1],
          [0.5, 2],
          [0.8, 2],
          [1, 4],
        ]),
      /^piecewiseLinear: values must increase from one point to the next, got 2 \(at probability 0\.5\) then 2 \(at probability 0\.8\); two quantiles with the same value mean a spike/,
    );
    bad(
      () =>
        piecewiseLinear([
          [0, 1],
          [1, NaN],
        ]),
      /^piecewiseLinear: the value of point 2 must be a finite number, got NaN$/,
    );
    bad(() => piecewiseLinear([[0, 1], [1]] as unknown as Array<[number, number]>), /^piecewiseLinear: point 2 must be a \[probability, value\] pair$/);
    bad(() => fromQuantiles([], 0, 1), /^quantiles: at least one \[probability, value\] point is needed$/);
    bad(() => fromQuantiles([[0.5, 3]], 3, 10), /^quantiles: the minimum \(3\) must be below the lowest quantile \(3\)$/);
    bad(() => fromQuantiles([[0.5, 3]], 0, 2), /^quantiles: the maximum \(2\) must be above the highest quantile \(3\)$/);
    bad(() => fromQuantiles([[0.5, 3]], NaN, 10), /^quantiles: a finite minimum is needed to close the lower end, got NaN$/);
    bad(() => fromQuantiles([[0.5, 3]], 0, Infinity), /^quantiles: a finite maximum is needed to close the upper end, got Infinity$/);
    bad(() => fromQuantiles([[1.5, 3]], 0, 10), /^quantiles: probabilities must lie between 0 and 1, got 1\.5$/);
    bad(() => fromQuantiles([[0.5, Infinity]], 0, 10), /^quantiles: the value of point 1 must be a finite number, got Infinity$/);
  });

  it('checks histogram bins', () => {
    bad(() => histogram([]), /^histogram: at least one bin is needed$/);
    bad(() => histogram([{ min: 0, max: 1, weight: 0 }]), /^histogram: at least one bin must have a positive weight$/);
    bad(() => histogram([{ min: 0, max: 1, weight: -1 }]), /^histogram: the weight of bin 1 must be a non-negative number, got -1$/);
    bad(() => histogram([{ min: 1, max: 1, weight: 1 }]), /^histogram: the min of bin 1 must be less than the max of bin 1, got/);
    bad(
      () =>
        histogram([
          { min: 0, max: 2, weight: 1 },
          { min: 1, max: 3, weight: 1 },
        ]),
      /^histogram: bins must not overlap, but \[0, 2\] and \[1, 3\] do$/,
    );
    bad(() => histogram([null] as unknown as Array<{ min: number; max: number; weight: number }>), /^histogram: bin 1 must be an object with min, max and weight$/);
  });
});
