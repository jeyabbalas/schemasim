import { describe, expect, it } from 'vitest';
import {
  betaInc,
  betaIncInv,
  betaIncUpper,
  betaInverse,
  betaPower,
  betaTail,
  binomialMass,
  deviance,
  erf,
  erfc,
  expit,
  gammaInverse,
  gammaP,
  gammaPInv,
  gammaQ,
  gammaQInv,
  logBeta,
  logChoose,
  logGamma,
  logGamma1p,
  logit,
  normCdf,
  normPdf,
  normQuantile,
  normSf,
  poissonMass,
  stirlingError,
} from '../../src/stats/special.js';
import { expectClose } from './helpers.js';
import exact from './reference-exact.json';
import reference from './reference.json';

const EPS = Number.EPSILON;

describe('erf and erfc', () => {
  // Reference values from the C library's erf and erfc, which are correct to an ulp or so.
  const erfValues: ReadonlyArray<readonly [number, number]> = [
    [1e-10, 1.1283791670955125e-10],
    [0.1, 0.1124629160182849],
    [0.3, 0.32862675945912734],
    [0.46875, 0.4926134732179379],
    [0.5, 0.5204998778130465],
    [1, 0.8427007929497148],
    [2, 0.9953222650189527],
    [3.5, 0.9999992569016276],
    [4, 0.9999999845827421],
    [4.5, 0.9999999998033839],
    [6, 1],
  ];
  const erfcValues: ReadonlyArray<readonly [number, number]> = [
    [0.1, 0.8875370839817152],
    [0.46875, 0.5073865267820621],
    [0.5, 0.4795001221869535],
    [1, 0.15729920705028516],
    [2, 0.0046777349810472645],
    [4, 1.541725790028002e-8],
    [4.0000001, 1.541724520205039e-8],
    [5, 1.537459794428035e-12],
    [10, 2.0884875837625446e-45],
    [20, 5.395865611607901e-176],
    [26, 5.663192408856143e-296],
    [-1, 1.8427007929497148],
    [-5, 1.9999999999984626],
  ];

  it('matches reference values in all three ranges of the approximation', () => {
    for (const [x, value] of erfValues) expectClose(erf(x), value, 1e-15, `erf(${x})`);
    for (const [x, value] of erfcValues) expectClose(erfc(x), value, 1e-15, `erfc(${x})`);
  });

  it('is odd, and erfc is its complement', () => {
    for (const x of [1e-300, 1e-8, 0.2, 0.46875, 0.47, 1.3, 3.99, 4, 4.01, 7, 30]) {
      expect(erf(-x)).toBe(-erf(x));
      expect(erfc(-x)).toBe(2 - erfc(x));
      expectClose(erf(x) + erfc(x), 1, 3 * EPS, `erf + erfc at ${x}`);
    }
  });

  it('never decreases (erf) or increases (erfc), including across the range boundaries', () => {
    let previousErf = -1;
    let previousErfc = 2;
    for (let i = -6000; i <= 6000; i++) {
      const x = i / 1000;
      const e = erf(x);
      const c = erfc(x);
      expect(e - previousErf).toBeGreaterThanOrEqual(-4 * EPS);
      expect(previousErfc - c).toBeGreaterThanOrEqual(-4 * EPS * previousErfc);
      previousErf = e;
      previousErfc = c;
    }
  });

  it('handles the ends of the line and NaN', () => {
    expect(erf(0)).toBe(0);
    expect(erfc(0)).toBe(1);
    expect(erf(Infinity)).toBe(1);
    expect(erf(-Infinity)).toBe(-1);
    expect(erfc(Infinity)).toBe(0);
    expect(erfc(-Infinity)).toBe(2);
    expect(erfc(28)).toBe(0);
    expect(erf(NaN)).toBeNaN();
    expect(erfc(NaN)).toBeNaN();
  });
});

describe('standard normal distribution', () => {
  it('agrees with R for the distribution function, the survival function and the quantile', () => {
    const { z, cdf, sf, p, quantile } = reference.normal;
    z.forEach((value, i) => {
      expectClose(normCdf(value), cdf[i]!, 2e-15, `normCdf(${value})`);
      expectClose(normSf(value), sf[i]!, 2e-15, `normSf(${value})`);
    });
    p.forEach((value, i) => expectClose(normQuantile(value), quantile[i]!, 1e-15, `normQuantile(${value})`, 1e-300));
  });

  it('matches 1000-digit reference values to rounding, out to tails of 1e-300', () => {
    const { z, upper, density } = exact.normal;
    z.forEach((value, i) => {
      expectClose(normSf(value), upper[i]!, 2e-15, `normSf(${value})`);
      expectClose(normCdf(-value), upper[i]!, 2e-15, `normCdf(${-value})`);
      expectClose(normCdf(value), 1 - upper[i]!, 4 * EPS, `normCdf(${value})`);
      expectClose(normPdf(value), density[i]!, 2e-15, `normPdf(${value})`);
      expectClose(normPdf(-value), density[i]!, 2e-15, `normPdf(${-value})`);
    });
  });

  it('reproduces well-known constants', () => {
    expectClose(normQuantile(0.975), 1.9599639845400534, 1e-15, 'the 97.5th percentile');
    expectClose(normCdf(-6), 9.865876450376981e-10, 1e-14, 'Φ(−6)');
    expectClose(normCdf(1.96), 0.9750021048517796, 1e-15, 'Φ(1.96)');
    expectClose(normCdf(-1), 0.15865525393145705, 2e-15, 'Φ(−1)');
    expectClose(normCdf(-8), 6.220960574271785e-16, 1e-14, 'Φ(−8)');
    expect(normCdf(0)).toBe(0.5);
    expect(normSf(0)).toBe(0.5);
    expectClose(normPdf(0), 0.3989422804014327, 2e-16, 'φ(0)');
    expectClose(normPdf(2.5), Math.exp(-3.125) / Math.sqrt(2 * Math.PI), 4e-16, 'φ(2.5)');
    expect(normPdf(-1.3)).toBe(normPdf(1.3));
  });

  it('has mirror-image tails', () => {
    for (const z of [0, 0.1, 1, 2.5, 6, 12, 30, 37.5]) {
      expect(normCdf(-z)).toBe(normSf(z));
      expectClose(normCdf(z) + normSf(z), 1, 2 * EPS, `Φ + (1 − Φ) at ${z}`);
    }
    expect(normQuantile(0.25)).toBe(-normQuantile(0.75));
  });

  it('round-trips probabilities from 1e-300 to one half, in both tails', () => {
    for (const p of [1e-300, 1e-200, 1e-100, 1e-50, 1e-20, 1e-12, 1.4e-11, 1e-6, 0.001, 0.025, 0.075, 0.0751, 0.2, 0.5]) {
      const z = normQuantile(p);
      // The quantile is a double, good to a few units in its last place, and far out a relative change δ in z
      // changes the probability by a relative z²δ: that, not the distribution function, limits the round trip.
      const resolution = (8 * Math.abs(z) * EPS * normPdf(z)) / p;
      expectClose(normCdf(z), p, 4e-15 + resolution, `normCdf(normQuantile(${p}))`);
      expectClose(normSf(-z), p, 4e-15 + resolution, `normSf(−normQuantile(${p}))`);
    }
  });

  it('has a strictly increasing quantile function, including across the three ranges of AS 241', () => {
    let previous = -Infinity;
    for (let i = 0; i <= 30000; i++) {
      const p = 10 ** (-300 + i / 100);
      if (p > 0.5) break;
      const z = normQuantile(p);
      expect(z).toBeGreaterThan(previous);
      previous = z;
    }
    for (let i = 1; i < 2000; i++) {
      const lower = normQuantile(i / 2000);
      const upper = normQuantile((i + 1) / 2000);
      expect(upper).toBeGreaterThan(lower);
    }
  });

  it('returns infinities at 0 and 1 and NaN outside [0, 1]', () => {
    expect(normQuantile(0)).toBe(-Infinity);
    expect(normQuantile(1)).toBe(Infinity);
    expect(normQuantile(0.5)).toBe(0);
    expect(normQuantile(-0.1)).toBeNaN();
    expect(normQuantile(1.0000001)).toBeNaN();
    expect(normQuantile(NaN)).toBeNaN();
    expect(normCdf(NaN)).toBeNaN();
    expect(normSf(NaN)).toBeNaN();
    expect(normCdf(-Infinity)).toBe(0);
    expect(normCdf(Infinity)).toBe(1);
    expect(normSf(Infinity)).toBe(0);
    expect(normSf(-Infinity)).toBe(1);
    expect(normCdf(-40)).toBe(0);
    expect(normSf(40)).toBe(0);
    // Just short of underflow the tail is a subnormal number, small but still positive.
    expect(normCdf(-38.4)).toBeGreaterThan(0);
    expect(normCdf(-38.4)).toBeLessThan(1e-320);
    expect(normPdf(Infinity)).toBe(0);
    expect(normPdf(-1e200)).toBe(0);
    expect(normPdf(NaN)).toBeNaN();
  });
});

describe('expit and logit', () => {
  it('reproduces known values', () => {
    expect(expit(0)).toBe(0.5);
    expect(logit(0.5)).toBe(0);
    expectClose(logit(0.75), Math.log(3), 1e-15, 'logit(0.75)');
    expectClose(logit(0.25), -Math.log(3), 1e-15, 'logit(0.25)');
    expectClose(logit(0.9), Math.log(9), 1e-15, 'logit(0.9)');
    expectClose(logit(1e-10), -23.02585092984046, 1e-15, 'logit(1e-10)');
    expectClose(expit(2), 0.8807970779778823, 1e-15, 'expit(2)');
    expectClose(expit(-2), 0.11920292202211755, 1e-15, 'expit(−2)');
  });

  it('keeps full accuracy for probabilities just off one half', () => {
    for (const offset of [1e-15, 1e-10, 1e-5, 0.01, 0.2]) {
      for (const p of [0.5 + offset, 0.5 - offset]) {
        expectClose(logit(p), 2 * Math.atanh(2 * (p - 0.5)), 2e-15, `logit(${p})`);
      }
    }
  });

  it('are inverses of each other', () => {
    for (const x of [-700, -300, -36.5, -10, -1, -1e-3, -1e-12]) {
      // Near one half a probability is only known to an absolute 1e-16, hence the absolute allowance.
      expectClose(logit(expit(x)), x, 2e-15, `logit(expit(${x}))`, 5e-16);
    }
    for (const p of [1e-300, 1e-17, 1e-5, 0.01, 0.3, 0.5, 0.62, 0.99, 1 - 1e-12]) {
      // A log-odds of −690 is a double with 1e-13 between neighbours, which is all the probability can keep.
      expectClose(expit(logit(p)), p, 4e-16 * (1 + Math.abs(logit(p))), `expit(logit(${p}))`);
    }
    for (const x of [0.5, 3, 12]) expectClose(expit(x) + expit(-x), 1, 2 * EPS, `expit(${x}) + expit(−${x})`);
  });

  it('saturates without overflow and rejects values outside [0, 1]', () => {
    expect(expit(-Infinity)).toBe(0);
    expect(expit(Infinity)).toBe(1);
    expect(expit(-800)).toBe(0);
    expect(expit(800)).toBe(1);
    expect(expit(NaN)).toBeNaN();
    expect(logit(0)).toBe(-Infinity);
    expect(logit(1)).toBe(Infinity);
    expect(logit(-0.1)).toBeNaN();
    expect(logit(1.1)).toBeNaN();
    expect(logit(NaN)).toBeNaN();
  });
});

describe('logGamma', () => {
  it('matches 90-digit reference values from 1e-10 to 1e15', () => {
    const { x, value } = exact.logGamma;
    x.forEach((arg, i) => expectClose(logGamma(arg), value[i]!, 4e-15, `logGamma(${arg})`));
  });

  it('gives the logarithms of factorials', () => {
    expect(logGamma(1)).toBe(0);
    expect(logGamma(2)).toBe(0);
    let factorial = 1;
    for (let n = 2; n <= 25; n++) {
      factorial *= n;
      expectClose(logGamma(n + 1), Math.log(factorial), 2e-15, `logGamma(${n + 1})`);
    }
  });

  it('satisfies the recurrence across the boundaries between its methods', () => {
    for (const x of [0.01, 0.3, 0.49, 0.5, 0.51, 1.49, 1.5, 1.51, 2.49, 2.5, 2.51, 5.5, 10.99, 11, 11.01, 11.999, 12, 30.3, 5000.25]) {
      const upper = logGamma(x + 1);
      const scale = Math.max(1, Math.abs(upper), Math.abs(Math.log(x)));
      expect(Math.abs(upper - logGamma(x) - Math.log(x))).toBeLessThan(2e-15 * scale);
    }
  });

  it('satisfies the duplication formula', () => {
    for (const x of [0.2, 0.7, 1.3, 4.4, 25, 300.5, 1e5]) {
      const direct = logGamma(2 * x);
      const viaHalves = logGamma(x) + logGamma(x + 0.5) + (2 * x - 1) * Math.LN2 - 0.5 * Math.log(Math.PI);
      expectClose(viaHalves, direct, 2e-15, `duplication at ${x}`, 2e-15);
    }
  });

  it('uses the reflection formula for negative arguments and reports the poles', () => {
    expectClose(logGamma(-0.5), 1.265512123484645, 1e-14, 'logGamma(−0.5)');
    expectClose(logGamma(-1.5), 0.8600470153764812, 1e-14, 'logGamma(−1.5)');
    expectClose(logGamma(-2.5), -0.05624371649767457, 1e-13, 'logGamma(−2.5)');
    expectClose(logGamma(-100.3), -363.7662061826763, 1e-14, 'logGamma(−100.3)');
    expect(logGamma(0)).toBe(Infinity);
    expect(logGamma(-1)).toBe(Infinity);
    expect(logGamma(-17)).toBe(Infinity);
    expect(logGamma(Infinity)).toBe(Infinity);
    expect(logGamma(NaN)).toBeNaN();
  });

  it('stays finite and accurate at the extremes of the double range', () => {
    expectClose(logGamma(1e-300), -Math.log(1e-300), 1e-15, 'logGamma(1e-300)');
    expectClose(logGamma(1e300), 1e300 * (Math.log(1e300) - 1), 1e-15, 'logGamma(1e300)');
  });

  it('logGamma1p keeps relative accuracy near zero', () => {
    // ln Γ(1 + z) = −γ z + (π²/12) z² − …
    expectClose(logGamma1p(1e-10), -5.772156648192862e-11, 1e-15, 'logGamma1p(1e-10)');
    expectClose(logGamma1p(-1e-10), 5.772156649837796e-11, 1e-15, 'logGamma1p(−1e-10)');
    expect(logGamma1p(0)).toBe(0);
    expect(logGamma1p(1)).toBe(0);
    for (const z of [-0.9, -0.4, 0.3, 0.5, 0.75, 3, 100]) {
      expectClose(logGamma1p(z), logGamma(1 + z), 4e-15, `logGamma1p(${z})`, 1e-16);
    }
  });
});

describe('saddle-point building blocks', () => {
  it('stirlingError matches 90-digit reference values', () => {
    const { n, value } = exact.stirlingError;
    // Below 12 the value is a difference of larger terms, so its error is absolute rather than relative.
    n.forEach((arg, i) => expectClose(stirlingError(arg), value[i]!, 4e-16, `stirlingError(${arg})`, 2e-14));
  });

  it('deviance matches 90-digit reference values on both sides of its series threshold', () => {
    const { x, m, value } = exact.deviance;
    x.forEach((arg, i) => expectClose(deviance(arg, m[i]!), value[i]!, 1e-14, `deviance(${arg}, ${m[i]!})`));
    expect(deviance(3.7, 3.7)).toBe(0);
    expect(deviance(0, 2.5)).toBe(2.5);
  });

  it('poissonMass is the Poisson probability and sums to one', () => {
    expectClose(poissonMass(3, 2), (Math.exp(-2) * 8) / 6, 2e-15, 'poissonMass(3, 2)');
    expectClose(poissonMass(0, 4.5), Math.exp(-4.5), 2e-15, 'poissonMass(0, 4.5)');
    // Non-integer counts interpolate smoothly: exp(−m) m^x / Γ(x + 1).
    expectClose(poissonMass(2.5, 4), Math.exp(-4 + 2.5 * Math.log(4) - logGamma(3.5)), 1e-14, 'poissonMass(2.5, 4)');
    for (const mean of [0.3, 7.5, 180, 25000]) {
      let total = 0;
      const top = Math.ceil(mean + 40 * Math.sqrt(mean) + 60);
      for (let k = 0; k <= top; k++) total += poissonMass(k, mean);
      expectClose(total, 1, 2e-13, `sum of Poisson probabilities, mean ${mean}`);
    }
    expect(poissonMass(0, 0)).toBe(1);
    expect(poissonMass(2, 0)).toBe(0);
    expect(poissonMass(-1, 3)).toBe(0);
    expect(poissonMass(Infinity, 3)).toBe(0);
    expect(poissonMass(3, -1)).toBeNaN();
    expect(poissonMass(NaN, 3)).toBeNaN();
  });

  it('binomialMass is the binomial probability and sums to one', () => {
    expectClose(binomialMass(3, 10, 0.3, 0.7), 120 * 0.3 ** 3 * 0.7 ** 7, 1e-14, 'binomialMass(3, 10, 0.3)');
    expectClose(binomialMass(0, 10, 0.3, 0.7), 0.7 ** 10, 1e-14, 'binomialMass(0, 10, 0.3)');
    expectClose(binomialMass(10, 10, 0.3, 0.7), 0.3 ** 10, 1e-14, 'binomialMass(10, 10, 0.3)');
    for (const [n, p] of [
      [1, 0.3],
      [12, 0.5],
      [40, 0.07],
      [1000, 0.9],
      [30000, 0.0004],
    ] as const) {
      let total = 0;
      for (let k = 0; k <= n; k++) {
        const mass = binomialMass(k, n, p, 1 - p);
        total += mass;
        // A probability formed through its logarithm is good to about |ln p| rounding errors.
        const allowance = 4 * EPS * (2 + Math.abs(Math.log(mass)));
        expectClose(binomialMass(n - k, n, 1 - p, p), mass, allowance, `mirror image at k = ${k}, n = ${n}`);
      }
      expectClose(total, 1, 2e-13, `sum of binomial(${n}, ${p}) probabilities`);
    }
    expect(binomialMass(0, 5, 0, 1)).toBe(1);
    expect(binomialMass(2, 5, 0, 1)).toBe(0);
    expect(binomialMass(5, 5, 1, 0)).toBe(1);
    expect(binomialMass(4, 5, 1, 0)).toBe(0);
    expect(binomialMass(0, 0, 0.3, 0.7)).toBe(1);
    expect(binomialMass(-1, 5, 0.3, 0.7)).toBe(0);
    expect(binomialMass(6, 5, 0.3, 0.7)).toBe(0);
    expect(binomialMass(NaN, 5, 0.3, 0.7)).toBeNaN();
  });
});

describe('incomplete gamma function', () => {
  it('matches 90-digit reference values in both tails, down to probabilities of 1e-290', () => {
    const { a, x, lower, upper } = exact.gamma;
    a.forEach((shape, i) => {
      expectClose(gammaP(shape, x[i]!), lower[i]!, 5e-13, `gammaP(${shape}, ${x[i]!})`);
      expectClose(gammaQ(shape, x[i]!), upper[i]!, 5e-13, `gammaQ(${shape}, ${x[i]!})`);
    });
  });

  it('agrees with R, for shapes from 0.001 to 1e7', () => {
    const { a, x, lower, upper } = reference.gamma;
    a.forEach((shape, i) => {
      expectClose(gammaP(shape, x[i]!), lower[i]!, 2e-12, `gammaP(${shape}, ${x[i]!})`);
      expectClose(gammaQ(shape, x[i]!), upper[i]!, 2e-12, `gammaQ(${shape}, ${x[i]!})`);
    });
  });

  it('matches exact reference values for shapes up to 1e8, where an asymptotic expansion takes over near the mean', () => {
    const { a, x, lower, upper } = exact.gammaLargeShape;
    a.forEach((shape, i) => {
      // The expansion is held to rounding error: a tail is formed through an exponential,
      // which magnifies the rounding of its argument by |ln p|. Just below a shape of 1e5,
      // and further than a tenth of the shape from it, the series and the continued
      // fraction are still at work, with thousands of terms each adding its own rounding.
      const expansion = shape >= 1e5 && Math.abs(x[i]! - shape) <= 0.1 * shape;
      const tolerance = expansion ? 3e-15 * Math.max(1, -Math.log(Math.min(lower[i]!, upper[i]!))) : 5e-13;
      expectClose(gammaP(shape, x[i]!), lower[i]!, tolerance, `gammaP(${shape}, ${x[i]!})`);
      expectClose(gammaQ(shape, x[i]!), upper[i]!, tolerance, `gammaQ(${shape}, ${x[i]!})`);
    });
  });

  it('follows the Edgeworth expansion of the gamma distribution, to rounding error for shapes from 1e10 to 1e18', () => {
    // A gamma variable has skewness 2/√a and excess kurtosis 6/a. Two correction terms to
    // the normal approximation leave an error of order a^(−3/2), which the smaller shapes
    // confirm; from 1e10 on that is below rounding error, which makes this an independent
    // check where exact arithmetic is out of reach.
    for (const a of [1e5, 1e6, 1e8, 1e10, 1e12, 1e15, 1e18]) {
      for (const target of [-3, -1, -0.2, 0, 0.4, 1.7, 3]) {
        const x = a + target * Math.sqrt(a);
        const z = (x - a) / Math.sqrt(a);
        const first = (z * z - 1) / 3;
        const second = (z ** 3 - 3 * z) / 4 + (z ** 5 - 10 * z ** 3 + 15 * z) / 18;
        const expected = normCdf(z) - normPdf(z) * (first / Math.sqrt(a) + second / a);
        const allowed = 0.1 * a ** -1.5 + 1e-15;
        expectClose(gammaP(a, x), expected, 0, `gammaP(${a}, a + ${target} sd)`, allowed);
        expectClose(gammaQ(a, x), 1 - expected, 0, `gammaQ(${a}, a + ${target} sd)`, allowed);
      }
    }
  });

  it('reduces to closed forms for shape 1, shape 1/2 and whole-number shapes', () => {
    for (const x of [1e-12, 0.01, 0.4, 1, 1.9, 2.1, 7, 30, 300]) {
      expectClose(gammaP(1, x), -Math.expm1(-x), 1e-14, `P(1, ${x})`);
      expectClose(gammaQ(1, x), Math.exp(-x), 1e-13, `Q(1, ${x})`);
      expectClose(gammaP(0.5, x), erf(Math.sqrt(x)), 1e-14, `P(1/2, ${x})`);
      expectClose(gammaQ(0.5, x), erfc(Math.sqrt(x)), 1e-13, `Q(1/2, ${x})`);
    }
    // Q(n, x) = P(Poisson(x) < n) = exp(−x) Σ_{k<n} x^k / k!
    for (const [n, x] of [
      [3, 0.7],
      [3, 12],
      [8, 5],
      [20, 31.5],
    ] as const) {
      let term = Math.exp(-x);
      let sum = 0;
      for (let k = 0; k < n; k++) {
        sum += term;
        term *= x / (k + 1);
      }
      expectClose(gammaQ(n, x), sum, 1e-14, `Q(${n}, ${x})`);
    }
  });

  it('gives chi-square probabilities (a chi-square variable with k degrees of freedom is gamma(k/2, 1/2))', () => {
    expectClose(gammaP(0.5, 3.8414588206941263 / 2), 0.95, 1e-14, '95th percentile, 1 df');
    expectClose(gammaP(1, 5.99146454710798 / 2), 0.95, 1e-14, '95th percentile, 2 df');
    expectClose(gammaP(5, 18.307038053275146 / 2), 0.95, 1e-14, '95th percentile, 10 df');
    expectClose(gammaP(50, 124.34211340400407 / 2), 0.95, 1e-14, '95th percentile, 100 df');
    expectClose(gammaP(2, 0.25), 0.026499021160743916, 1e-14, 'P(χ²₄ <= 0.5)');
    expectClose(gammaP(2, 1.5), 0.4421745996289254, 1e-14, 'P(χ²₄ <= 3)');
    expectClose(gammaQ(2, 10), 1 - 0.9995006007726127, 1e-12, 'P(χ²₄ > 20)');
  });

  it('has complementary tails that never run backwards', () => {
    for (const a of [0.02, 0.5, 3, 50, 4000]) {
      let previous = 0;
      for (let i = 1; i <= 400; i++) {
        // The grid crosses x = a + 1, where the method changes from series to continued fraction.
        const x = ((a + 1) * i) / 200;
        const p = gammaP(a, x);
        const q = gammaQ(a, x);
        expectClose(p + q, 1, 4 * EPS, `P + Q at a = ${a}, x = ${x}`);
        expect(p - previous).toBeGreaterThanOrEqual(-8 * EPS);
        previous = p;
      }
    }
  });

  it('handles the ends of the range and invalid arguments', () => {
    expect(gammaP(2.5, 0)).toBe(0);
    expect(gammaQ(2.5, 0)).toBe(1);
    expect(gammaP(2.5, Infinity)).toBe(1);
    expect(gammaQ(2.5, Infinity)).toBe(0);
    expect(gammaQ(2.5, 1e6)).toBe(0);
    expect(gammaP(2.5, 1e-200)).toBe(0);
    for (const f of [gammaP, gammaQ]) {
      expect(f(0, 1)).toBeNaN();
      expect(f(-1, 1)).toBeNaN();
      expect(f(Infinity, 1)).toBeNaN();
      expect(f(2, -0.5)).toBeNaN();
      expect(f(NaN, 1)).toBeNaN();
      expect(f(2, NaN)).toBeNaN();
    }
  });

  const shapes = [0.01, 0.3, 1, 2.5, 10, 100, 1e4, 1e6];
  const tails = [1e-300, 1e-100, 1e-12, 1e-6, 0.001, 0.025, 0.2, 0.5];

  it('inverts the lower tail: P(a, gammaPInv(a, p)) = p', () => {
    for (const a of shapes) {
      for (const p of tails) {
        const x = gammaPInv(a, p);
        if (x === 0) {
          // The answer is below the smallest double: even that already has more than p beneath it.
          expect(gammaP(a, Number.MIN_VALUE)).toBeGreaterThan(p);
          continue;
        }
        expect(x).toBeGreaterThan(0);
        const back = gammaP(a, x);
        // d ln P / d ln x = a · poissonMass(a, x) / P: how far one rounding step of x moves the probability.
        const resolution = (8 * EPS * a * poissonMass(a, x)) / p;
        expectClose(back, p, 1e-12 + resolution, `P(${a}, gammaPInv(${a}, ${p}))`);
      }
    }
  });

  it('inverts the upper tail: Q(a, gammaQInv(a, q)) = q', () => {
    for (const a of shapes) {
      for (const q of tails) {
        const x = gammaQInv(a, q);
        expect(x).toBeGreaterThan(0);
        expect(Number.isFinite(x)).toBe(true);
        const resolution = (8 * EPS * a * poissonMass(a, x)) / q;
        expectClose(gammaQ(a, x), q, 1e-12 + resolution, `Q(${a}, gammaQInv(${a}, ${q}))`);
      }
    }
  });

  it('inverse functions agree with each other, increase with p, and handle the ends', () => {
    for (const a of [0.3, 4, 250]) {
      expectClose(gammaPInv(a, 0.75), gammaQInv(a, 0.25), 1e-14, `the upper quartile for shape ${a}`);
      // Both tail probabilities are passed, and the smaller one decides.
      expectClose(gammaInverse(a, 1, 1e-200), gammaQInv(a, 1e-200), 1e-15, `far upper tail for shape ${a}`);
      let previous = 0;
      for (let i = 1; i < 200; i++) {
        const x = gammaPInv(a, i / 200);
        expect(x).toBeGreaterThan(previous);
        previous = x;
      }
      expect(gammaPInv(a, 0)).toBe(0);
      expect(gammaPInv(a, 1)).toBe(Infinity);
      expect(gammaQInv(a, 0)).toBe(Infinity);
      expect(gammaQInv(a, 1)).toBe(0);
      expect(gammaPInv(a, -0.01)).toBeNaN();
      expect(gammaPInv(a, 1.01)).toBeNaN();
      expect(gammaQInv(a, NaN)).toBeNaN();
    }
    expect(gammaPInv(0, 0.5)).toBeNaN();
    expect(gammaPInv(-2, 0.5)).toBeNaN();
    // Known medians: ln 2 for the exponential, and Φ⁻¹(0.75)² / 2 for shape 1/2.
    expectClose(gammaPInv(1, 0.5), Math.LN2, 4e-15, 'median for shape 1');
    expectClose(gammaPInv(0.5, 0.5), 0.6744897501960817 ** 2 / 2, 4e-15, 'median for shape 1/2');
  });
});

describe('incomplete beta function', () => {
  it('matches 90-digit reference values in both tails, down to probabilities of 1e-290', () => {
    const { a, b, x, lower, upper } = exact.beta;
    a.forEach((shape, i) => {
      expectClose(betaInc(shape, b[i]!, x[i]!), lower[i]!, 5e-13, `betaInc(${shape}, ${b[i]!}, ${x[i]!})`);
      expectClose(betaIncUpper(shape, b[i]!, x[i]!), upper[i]!, 5e-13, `betaIncUpper(${shape}, ${b[i]!}, ${x[i]!})`);
    });
  });

  it('agrees with R, for shapes from 0.05 to 2e5', () => {
    const { a, b, x, lower, upper } = reference.beta;
    a.forEach((shape, i) => {
      expectClose(betaInc(shape, b[i]!, x[i]!), lower[i]!, 2e-12, `betaInc(${shape}, ${b[i]!}, ${x[i]!})`);
      expectClose(betaIncUpper(shape, b[i]!, x[i]!), upper[i]!, 2e-12, `betaIncUpper(${shape}, ${b[i]!}, ${x[i]!})`);
    });
  });

  it('matches exact reference values near the mean for parameters up to 1e9, where an asymptotic expansion takes over', () => {
    // Parameters adding up to a power of two, so that (a + b) x is formed without rounding
    // and nothing but the method is being measured. The expansion, used once both parameters
    // reach 1e4, is held to rounding error (times |ln p| in the tails); the continued
    // fraction below that takes a hundred steps here and is allowed a few times more.
    const { a, b, x, lower, upper } = exact.betaLargeExact;
    a.forEach((shape, i) => {
      const rounding = Math.min(shape, b[i]!) >= 1e4 ? 3e-15 : 2e-14;
      const tolerance = rounding * Math.max(1, -Math.log(Math.min(lower[i]!, upper[i]!)));
      expectClose(betaInc(shape, b[i]!, x[i]!), lower[i]!, tolerance, `betaInc(${shape}, ${b[i]!}, ${x[i]!})`);
      expectClose(betaIncUpper(shape, b[i]!, x[i]!), upper[i]!, tolerance, `betaIncUpper(${shape}, ${b[i]!}, ${x[i]!})`);
    });
  });

  it('is as accurate as a rounded argument allows when the parameters are large', () => {
    // With decimal parameters (a + b) x and (a + b) y are rounded, each by up to 2^-53 of
    // itself: for the result, a step of up to 2^-53 · sqrt(ab / (a + b)) standard deviations,
    // as if the argument were one rounding error away. A tail z standard deviations out
    // changes by about 1 + |z| times such a step, relative to itself; four are allowed for.
    const { a, b, x, lower, upper } = exact.betaLargeRounded;
    a.forEach((shape, i) => {
      const other = b[i]!;
      const n = shape + other;
      const sd = Math.sqrt((shape * other) / n);
      const z = (shape - n * x[i]!) / sd;
      const small = Math.min(lower[i]!, upper[i]!);
      const conditioning = 4 * 2 ** -53 * (1 + Math.abs(z)) * sd;
      const tolerance = 4e-15 * Math.max(1, -Math.log(small)) + conditioning;
      // The larger tail is the complement of the smaller, so it inherits that absolute error.
      const absolute = tolerance * small;
      expectClose(betaInc(shape, other, x[i]!), lower[i]!, 2e-16, `betaInc(${shape}, ${other}, ${x[i]!})`, absolute);
      expectClose(betaIncUpper(shape, other, x[i]!), upper[i]!, 2e-16, `betaIncUpper(${shape}, ${other}, ${x[i]!})`, absolute);
    });
  });

  it('stays exact at the mean for parameters of any size, up to 1e300', () => {
    for (const a of [1e4, 1e6, 1e9, 1e12, 1e15, 1e20, 1e30, 1e100, 1e300]) {
      // Symmetric: the mean is the median.
      expectClose(betaInc(a, a, 0.5), 0.5, 4e-16, `I_1/2(${a}, ${a})`);
      expectClose(betaIncUpper(a, a, 0.5), 0.5, 4e-16, `1 − I_1/2(${a}, ${a})`);
      // Skewed: I at the mean x₀ exceeds one half by (1 − 2x₀) / (3 sqrt(2π (a + b) x₀ (1 − x₀))),
      // the leading term of the uniform expansion (DLMF §8.18(ii)), up to a relative 1/(a + b).
      const excess = 0.5 / (3 * Math.sqrt(2 * Math.PI * 4 * a * 0.1875));
      expectClose(betaInc(a, 3 * a, 0.25) - 0.5, excess, 2 / a, `I_1/4(${a}, ${3 * a}) − 1/2`, 4e-16);
      expectClose(betaInc(3 * a, a, 0.75) - 0.5, -excess, 2 / a, `I_3/4(${3 * a}, ${a}) − 1/2`, 4e-16);
    }
    // One double either side of the mean of a distribution this narrow is far out in a tail.
    expect(betaInc(1e300, 1e300, 0.5 - 2 ** -54)).toBe(0);
    expect(betaInc(1e300, 1e300, 0.5 + 2 ** -53)).toBe(1);
  });

  it('tends to the incomplete gamma function when one parameter dwarfs the other: I_x(a, b) → P(a, b x)', () => {
    // Two unrelated routes to the same number: for a >= 1e4 this side is the expansion in
    // a and b, the other the series, continued fraction or expansion of the gamma function.
    const b = 1e300;
    for (const a of [50, 9999, 1e4, 1e6, 1e9]) {
      for (const z of [-30, -8, -3, -1, -0.01, 0, 0.5, 2, 3, 8, 30]) {
        const m = a + z * Math.sqrt(a);
        const small = Math.min(gammaP(a, m), gammaQ(a, m));
        if (!(m > 0) || small < 1e-290) continue;
        // m / b and then b x are each rounded: two steps of 2^-53 · sqrt(a) standard deviations.
        const tolerance = 2e-14 * Math.max(1, -Math.log(small)) + 2 * 2 ** -53 * (1 + Math.abs(z)) * Math.sqrt(a);
        expectClose(betaInc(a, b, m / b), gammaP(a, m), 2e-16, `I(${a}, b) at ${z} sd`, tolerance * small);
        expectClose(betaIncUpper(a, b, m / b), gammaQ(a, m), 2e-16, `1 − I(${a}, b) at ${z} sd`, tolerance * small);
      }
    }
  });

  it('reduces to closed forms when a shape is 1 or both are 1/2', () => {
    for (const x of [1e-9, 0.02, 0.25, 0.5, 0.7, 0.96, 0.999999]) {
      for (const shape of [0.3, 1, 2, 7.5, 40]) {
        expectClose(betaInc(shape, 1, x), Math.pow(x, shape), 1e-13, `I_${x}(${shape}, 1)`);
        expectClose(betaInc(1, shape, x), -Math.expm1(shape * Math.log1p(-x)), 1e-13, `I_${x}(1, ${shape})`);
        expectClose(betaIncUpper(1, shape, x), Math.pow(1 - x, shape), 1e-13, `1 − I_${x}(1, ${shape})`);
      }
      expectClose(betaInc(0.5, 0.5, x), (2 / Math.PI) * Math.asin(Math.sqrt(x)), 1e-13, `I_${x}(1/2, 1/2)`);
    }
    expectClose(betaInc(1, 1, 0.3), 0.3, 2e-15, 'I_0.3(1, 1)');
    for (const shape of [0.2, 1, 6, 3000]) expectClose(betaInc(shape, shape, 0.5), 0.5, 1e-14, `I_0.5(${shape}, ${shape})`);
  });

  it('satisfies I_x(a, b) = 1 − I_{1−x}(b, a) and the recurrence in a', () => {
    for (const [a, b] of [
      [0.4, 5],
      [2.5, 6],
      [30, 12],
      [800, 1200],
    ] as const) {
      for (const x of [0.125, 0.25, 0.5, 0.625, 0.875]) {
        // The two sides add the same logarithms in a different order, so they agree to a few rounding units of ln I.
        const lower = betaInc(a, b, x);
        expectClose(lower, betaIncUpper(b, a, 1 - x), 1e-14 + 4 * EPS * Math.abs(Math.log(lower)), `reflection at (${a}, ${b}, ${x})`);
        expectClose(betaInc(a, b, x) + betaIncUpper(a, b, x), 1, 4 * EPS, `complement at (${a}, ${b}, ${x})`);
        // I_x(a, b) − I_x(a + 1, b) = x^a (1 − x)^b / (a B(a, b))
        const step = betaPower(a, b, x, 1 - x) / a;
        const difference = betaInc(a, b, x) - betaInc(a + 1, b, x);
        expect(Math.abs(difference - step)).toBeLessThan(1e-13 * step + 4 * EPS);
      }
    }
  });

  it('gives binomial tail probabilities: P(X >= k) = I_p(k, n − k + 1)', () => {
    const n = 12;
    const p = 0.3;
    const choose = (k: number): number => {
      let c = 1;
      for (let i = 1; i <= k; i++) c = (c * (n - k + i)) / i;
      return c;
    };
    for (let k = 1; k <= n; k++) {
      let tail = 0;
      for (let j = k; j <= n; j++) tail += choose(j) * p ** j * (1 - p) ** (n - j);
      expectClose(betaInc(k, n - k + 1, p), tail, 1e-13, `P(X >= ${k})`);
    }
  });

  it('uses a separately supplied y = 1 − x when x is within rounding distance of 1', () => {
    // 1 − I_x(2, 3) = y³ (4 − 3y); with y = 1e-20 the argument x is exactly 1 as a double.
    // (A probability formed through its logarithm is good to about |ln p| rounding errors.)
    expectClose(betaTail(2, 3, 1, 1e-20, true), 4e-60, 1e-13, 'upper tail at y = 1e-20');
    expectClose(betaTail(3, 2, 1e-20, 1, false), 4e-60, 1e-13, 'lower tail at x = 1e-20');
    // Half of I_x(ν/2, 1/2) is the tail of a t distribution; with ν = 1e6 the precision lives in y.
    const df = 1e6;
    const t = 3;
    const tail = 0.5 * betaTail(df / 2, 0.5, df / (df + t * t), (t * t) / (df + t * t), false);
    expectClose(tail, 0.0013499312707108985, 1e-13, 'P(T > 3) with a million degrees of freedom');
  });

  it('handles the ends of the range and invalid arguments', () => {
    expect(betaInc(2, 3, 0)).toBe(0);
    expect(betaInc(2, 3, 1)).toBe(1);
    expect(betaIncUpper(2, 3, 0)).toBe(1);
    expect(betaIncUpper(2, 3, 1)).toBe(0);
    expect(betaInc(2, 3, -0.5)).toBe(0);
    expect(betaInc(2, 3, 1.5)).toBe(1);
    expect(betaInc(5000, 5000, 0.01)).toBe(0);
    expect(betaIncUpper(5000, 5000, 0.01)).toBe(1);
    for (const f of [betaInc, betaIncUpper]) {
      expect(f(0, 3, 0.5)).toBeNaN();
      expect(f(2, -1, 0.5)).toBeNaN();
      expect(f(Infinity, 3, 0.5)).toBeNaN();
      expect(f(NaN, 3, 0.5)).toBeNaN();
      expect(f(2, 3, NaN)).toBeNaN();
      // Parameters whose sum overflows.
      expect(f(1e308, 1e308, 0.5)).toBeNaN();
    }
  });

  const shapePairs: ReadonlyArray<readonly [number, number]> = [
    [0.05, 0.05],
    [0.5, 0.5],
    [1, 3],
    [2.5, 6],
    [0.4, 5],
    [30, 12],
    [800, 1200],
    [5e5, 0.5],
    [0.5, 5e5],
    [3, 1e6],
  ];
  const tails = [1e-300, 1e-100, 1e-12, 1e-6, 0.001, 0.025, 0.2, 0.5];

  it('inverts both tails, returning x and 1 − x with whichever is small kept precise', () => {
    for (const [a, b] of shapePairs) {
      for (const tail of tails) {
        for (const upper of [false, true]) {
          const [x, y] = upper ? betaInverse(a, b, 1 - tail, tail) : betaInverse(a, b, tail, 1 - tail);
          const label = `betaInverse(${a}, ${b}) at ${upper ? 'upper' : 'lower'} tail ${tail}`;
          expect(x + y, label).toBeCloseTo(1, 15);
          if (x === 0 || y === 0) {
            // The answer is closer to the end than the smallest double: one step in already overshoots.
            const oneStepIn = upper ? betaTail(a, b, 1, Number.MIN_VALUE, true) : betaTail(a, b, Number.MIN_VALUE, 1, false);
            expect(oneStepIn, label).toBeGreaterThan(tail);
            continue;
          }
          // One rounding step of the smaller of x and y moves ln(tail) by at most this much.
          const resolution = (16 * EPS * betaPower(a, b, x, y)) / tail;
          expectClose(betaTail(a, b, x, y, upper), tail, 1e-12 + resolution, label);
        }
      }
    }
  });

  it('decides the side of one half by the smaller tail', () => {
    // I_0.5(800, 1200) rounds to 1, yet an upper tail of 1e-300 lies far above one half.
    const [x, y] = betaInverse(800, 1200, 1, 1e-300);
    expect(x).toBeGreaterThan(0.6);
    expect(y).toBeLessThan(0.4);
    expectClose(betaTail(800, 1200, x, y, true), 1e-300, 1e-10, 'upper tail 1e-300 of beta(800, 1200)');
  });

  it('has an increasing inverse with known values and well-defined ends', () => {
    expectClose(betaIncInv(2, 3, 0.5), 0.3857275681323895, 1e-14, 'median of beta(2, 3)');
    expectClose(betaIncInv(0.5, 0.5, 0.1), 0.024471741852423217, 1e-14, 'first decile of beta(1/2, 1/2)');
    expectClose(betaIncInv(1, 1, 0.37), 0.37, 1e-15, 'beta(1, 1) is uniform');
    expectClose(betaIncInv(3, 1, 0.2), Math.cbrt(0.2), 1e-15, 'beta(3, 1)');
    for (const [a, b] of [
      [0.4, 5],
      [2.5, 6],
      [30, 12],
    ] as const) {
      let previous = 0;
      for (let i = 1; i < 200; i++) {
        const x = betaIncInv(a, b, i / 200);
        expect(x).toBeGreaterThan(previous);
        previous = x;
      }
      expect(betaIncInv(a, b, 0)).toBe(0);
      expect(betaIncInv(a, b, 1)).toBe(1);
      expect(betaIncInv(a, b, -0.1)).toBeNaN();
      expect(betaIncInv(a, b, 1.1)).toBeNaN();
      expect(betaIncInv(a, b, NaN)).toBeNaN();
    }
    expect(betaIncInv(0, 2, 0.5)).toBeNaN();
    expect(betaInverse(2, -1, 0.5, 0.5)).toEqual([NaN, NaN]);
  });
});

describe('logBeta and logChoose', () => {
  it('logBeta matches 90-digit reference values, including arguments of very different sizes', () => {
    const { a, b, value } = exact.logBeta;
    a.forEach((first, i) => {
      expectClose(logBeta(first, b[i]!), value[i]!, 4e-15, `logBeta(${first}, ${b[i]!})`);
      expectClose(logBeta(b[i]!, first), value[i]!, 4e-15, `logBeta(${b[i]!}, ${first})`);
    });
    expect(logBeta(1, 1)).toBe(0);
    expectClose(logBeta(4.5, 1), -Math.log(4.5), 4e-15, 'logBeta(a, 1) = −ln a');
    expect(logBeta(0, 1)).toBeNaN();
    expect(logBeta(1, -2)).toBeNaN();
    expect(logBeta(NaN, 1)).toBeNaN();
  });

  it('logChoose gives the logarithm of binomial coefficients', () => {
    expectClose(logChoose(10, 3), Math.log(120), 1e-14, 'C(10, 3)');
    expectClose(logChoose(52, 5), Math.log(2598960), 1e-14, 'C(52, 5)');
    expectClose(logChoose(1000, 500), 689.4672615678511, 1e-14, 'C(1000, 500)');
    expectClose(logChoose(5.5, 2), Math.log((5.5 * 4.5) / 2), 4e-15, 'a non-integer n');
    expectClose(logChoose(40, 12), logChoose(40, 28), 1e-15, 'symmetry');
    expect(logChoose(7, 0)).toBe(0);
    expect(logChoose(7, 7)).toBe(0);
    expect(logChoose(7, 8)).toBe(-Infinity);
    expect(logChoose(7, -1)).toBe(-Infinity);
    expect(logChoose(NaN, 2)).toBeNaN();
  });
});
