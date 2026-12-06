/**
 * From summary statistics to distribution parameters.
 *
 * People rarely know the shape and rate of a gamma distribution, but they often know a
 * mean and a standard deviation, or a median and quartiles, from a published table. Each
 * function here turns such a summary into the parameters of one family (to be passed to
 * the matching constructor in `distributions.ts`), by matching moments or quantiles. Each
 * throws a `RangeError` explaining what is wrong when the summary is impossible for the
 * family, such as a standard deviation too large for a bounded variable.
 */

import { logGamma1p, normQuantile } from './special.js';

export interface NormalParams {
  mean: number;
  sd: number;
}
export interface LognormalParams {
  meanlog: number;
  sdlog: number;
}
export interface GammaParams {
  shape: number;
  rate: number;
}
export interface BetaParams {
  alpha: number;
  beta: number;
  min: number;
  max: number;
}
export interface WeibullParams {
  shape: number;
  scale: number;
}
export interface NegativeBinomialParams {
  size: number;
  prob: number;
}
export interface PoissonParams {
  rate: number;
}

/** Φ⁻¹(0.75): the quartiles of a normal distribution sit this many standard deviations from its mean. */
const Z_QUARTILE = 0.6744897501960817;

function requireFinite(family: string, name: string, value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${family}: ${name} must be a finite number, got ${String(value)}`);
  }
}

function requirePositive(family: string, name: string, value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || !(value > 0)) {
    throw new RangeError(`${family}: ${name} must be a positive number, got ${String(value)}`);
  }
}

/** Check a median with its lower and upper quartiles. */
function requireQuartiles(family: string, median: number, q1: number, q3: number): void {
  requireFinite(family, 'median', median);
  requireFinite(family, 'the lower quartile', q1);
  requireFinite(family, 'the upper quartile', q3);
  if (!(q1 < q3)) {
    throw new RangeError(`${family}: the lower quartile must be below the upper quartile, got ${q1} and ${q3}`);
  }
  if (median < q1 || median > q3) {
    throw new RangeError(`${family}: the median (${median}) must lie between the quartiles (${q1} and ${q3})`);
  }
}

/** Check two quantile points and return their normal scores. */
function quantileScores(family: string, p1: number, x1: number, p2: number, x2: number): [z1: number, z2: number] {
  for (const [name, p] of [
    ['the first probability', p1],
    ['the second probability', p2],
  ] as const) {
    if (typeof p !== 'number' || !(p > 0 && p < 1)) {
      throw new RangeError(`${family}: ${name} must lie strictly between 0 and 1, got ${String(p)}`);
    }
  }
  requireFinite(family, 'the first value', x1);
  requireFinite(family, 'the second value', x2);
  if (p1 === p2) throw new RangeError(`${family}: the two quantiles must be at different probabilities, got ${p1} twice`);
  if (x1 === x2 || (p1 < p2) !== (x1 < x2)) {
    throw new RangeError(
      `${family}: the quantile at the higher probability must have the higher value, got ${x1} at ${p1} and ${x2} at ${p2}`,
    );
  }
  return [normQuantile(p1), normQuantile(p2)];
}

/** A normal distribution from its median and quartiles: sd = IQR / 1.349. */
export function normalFromMedianIqr(median: number, q1: number, q3: number): NormalParams {
  requireQuartiles('normal', median, q1, q3);
  return { mean: median, sd: (q3 - q1) / (2 * Z_QUARTILE) };
}

/** The normal distribution that passes through two quantiles: P(X <= x1) = p1 and P(X <= x2) = p2. */
export function normalFromQuantiles(p1: number, x1: number, p2: number, x2: number): NormalParams {
  const [z1, z2] = quantileScores('normal', p1, x1, p2, x2);
  const sd = (x2 - x1) / (z2 - z1);
  return { mean: x1 - sd * z1, sd };
}

/** A lognormal distribution with the given mean and standard deviation (on the natural scale, not the log scale). */
export function lognormalFromMeanSd(mean: number, sd: number): LognormalParams {
  requirePositive('lognormal', 'mean', mean);
  requirePositive('lognormal', 'sd', sd);
  const cv = sd / mean;
  const variance = Math.log1p(cv * cv);
  return { meanlog: Math.log(mean) - 0.5 * variance, sdlog: Math.sqrt(variance) };
}

/**
 * A lognormal distribution from its median and quartiles. The median fixes the centre
 * and the ratio of the quartiles fixes the spread (a lognormal's quartiles are placed
 * symmetrically around the median on the log scale; if the three numbers are not, the
 * median is honoured and the spread is taken from the quartile ratio).
 */
export function lognormalFromMedianIqr(median: number, q1: number, q3: number): LognormalParams {
  requireQuartiles('lognormal', median, q1, q3);
  requirePositive('lognormal', 'the lower quartile', q1);
  return { meanlog: Math.log(median), sdlog: (Math.log(q3) - Math.log(q1)) / (2 * Z_QUARTILE) };
}

/** The lognormal distribution that passes through two quantiles: P(X <= x1) = p1 and P(X <= x2) = p2. */
export function lognormalFromQuantiles(p1: number, x1: number, p2: number, x2: number): LognormalParams {
  const [z1, z2] = quantileScores('lognormal', p1, x1, p2, x2);
  requirePositive('lognormal', 'the first value', x1);
  requirePositive('lognormal', 'the second value', x2);
  const sdlog = (Math.log(x2) - Math.log(x1)) / (z2 - z1);
  return { meanlog: Math.log(x1) - sdlog * z1, sdlog };
}

/** A gamma distribution with the given mean and standard deviation. */
export function gammaFromMeanSd(mean: number, sd: number): GammaParams {
  requirePositive('gamma', 'mean', mean);
  requirePositive('gamma', 'sd', sd);
  const ratio = mean / sd;
  return { shape: ratio * ratio, rate: ratio / sd };
}

/**
 * A beta distribution on [min, max] with the given mean and standard deviation. A bounded
 * variable cannot be arbitrarily spread out: the standard deviation must be below
 * sqrt((mean − min)(max − mean)).
 */
export function betaFromMeanSd(mean: number, sd: number, min = 0, max = 1): BetaParams {
  requireFinite('beta', 'min', min);
  requireFinite('beta', 'max', max);
  if (!(min < max)) throw new RangeError(`beta: min must be less than max, got min = ${min} and max = ${max}`);
  requireFinite('beta', 'mean', mean);
  requirePositive('beta', 'sd', sd);
  if (!(mean > min && mean < max)) {
    throw new RangeError(`beta: mean must lie strictly between min and max, got mean = ${mean} with min = ${min} and max = ${max}`);
  }
  const width = max - min;
  const m = (mean - min) / width;
  const limit = m * (1 - m);
  const v = (sd / width) * (sd / width);
  if (!(v < limit)) {
    throw new RangeError(
      `beta: sd = ${sd} is too large for a mean of ${mean} on [${min}, ${max}]; it must be below ${width * Math.sqrt(limit)}`,
    );
  }
  const concentration = limit / v - 1;
  return { alpha: m * concentration, beta: (1 - m) * concentration, min, max };
}

/**
 * A Weibull distribution with the given mean and standard deviation. The shape is the
 * root of Γ(1 + 2/k) / Γ(1 + 1/k)² = 1 + (sd / mean)², found by bisection on ln k.
 */
export function weibullFromMeanSd(mean: number, sd: number): WeibullParams {
  requirePositive('weibull', 'mean', mean);
  requirePositive('weibull', 'sd', sd);
  const cv = sd / mean;
  const target = Math.log1p(cv * cv);
  /** ln(1 + CV²) of a Weibull with shape exp(logShape); decreases as the shape grows. */
  const spread = (logShape: number): number => {
    const z = Math.exp(-logShape);
    return logGamma1p(2 * z) - 2 * logGamma1p(z);
  };
  let lo = Math.log(0.02);
  let hi = Math.log(1e9);
  if (!(spread(lo) > target && spread(hi) < target)) {
    throw new RangeError(
      `weibull: cannot match mean = ${mean} with sd = ${sd}; the ratio sd / mean (${cv}) is outside the range a Weibull distribution can take here`,
    );
  }
  for (let i = 0; i < 200 && hi - lo > 1e-15 * Math.abs(hi); i++) {
    const mid = 0.5 * (lo + hi);
    if (spread(mid) > target) lo = mid;
    else hi = mid;
  }
  const shape = Math.exp(0.5 * (lo + hi));
  return { shape, scale: mean * Math.exp(-logGamma1p(1 / shape)) };
}

/** A Poisson distribution with the given mean. Its variance equals its mean. */
export function poissonFromMean(mean: number): PoissonParams {
  requirePositive('poisson', 'mean', mean);
  return { rate: mean };
}

/**
 * A negative binomial distribution with the given mean and standard deviation, for counts
 * that vary more than a Poisson allows: the variance (sd²) must exceed the mean.
 */
export function negativeBinomialFromMeanSd(mean: number, sd: number): NegativeBinomialParams {
  requirePositive('negativeBinomial', 'mean', mean);
  requirePositive('negativeBinomial', 'sd', sd);
  const variance = sd * sd;
  if (!(variance > mean)) {
    throw new RangeError(
      `negativeBinomial: the variance (sd² = ${variance}) must be greater than the mean (${mean}); ` +
        'when they are equal use a Poisson distribution, and a count less variable than that needs a binomial',
    );
  }
  const prob = mean / variance;
  return { size: (mean * prob) / (1 - prob), prob };
}
