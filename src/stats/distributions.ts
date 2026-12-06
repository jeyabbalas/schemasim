/**
 * Probability distributions for inverse-CDF sampling.
 *
 * The simulator draws every numeric value as `quantile(u)` of a distribution truncated to
 * the interval the schema allows, where `u` is one uniform number (possibly produced by a
 * Gaussian copula, which is why samplers must be monotone in `u`). Each distribution
 * therefore exposes an accurate distribution function, survival function and both
 * inverses; working with the survival function in the upper tail is what keeps truncation
 * accurate far from the centre, where `1 - cdf(x)` would be all rounding error.
 *
 * Distributions are immutable plain objects created by the factory functions below.
 * Each factory checks its parameters and throws a `RangeError` whose message names the
 * family, the parameter and the offending value.
 */

import {
  betaInverse,
  betaPower,
  betaTail,
  binomialMass,
  deviance,
  expit,
  gammaInverse,
  gammaP,
  gammaQ,
  logBeta,
  logGamma1p,
  logit,
  normCdf,
  normPdf,
  normQuantile,
  normSf,
  poissonMass,
  stirlingError,
} from './special.js';

/** A univariate probability distribution. */
export interface Distribution {
  /** Family name, e.g. "normal". */
  readonly name: string;
  /** Canonical parameters, for display. */
  readonly params: Readonly<Record<string, number>>;
  /** True when the support is a set of integers. */
  readonly discrete: boolean;
  /** Support bounds (may be ±Infinity). */
  readonly min: number;
  readonly max: number;
  /** P(X <= x). */
  cdf(x: number): number;
  /** P(X > x), accurate in the upper tail. */
  sf(x: number): number;
  /** Smallest x with cdf(x) >= p; p in [0, 1]. */
  quantile(p: number): number;
  /** Inverse survival: the smallest x with sf(x) <= q, accurate for tiny q. */
  isf(q: number): number;
  /** Density (continuous) or probability mass (discrete) at x. */
  density(x: number): number;
  /** The mean; NaN when it does not exist. */
  readonly mean: number;
  /** The standard deviation; Infinity or NaN when it does not exist. */
  readonly sd: number;
}

// ---------------------------------------------------------------------------------------
// Parameter checks
// ---------------------------------------------------------------------------------------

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

function requireOrdered(family: string, lowName: string, low: number, highName: string, high: number): void {
  requireFinite(family, lowName, low);
  requireFinite(family, highName, high);
  if (!(low < high)) {
    throw new RangeError(`${family}: ${lowName} must be less than ${highName}, got ${lowName} = ${low} and ${highName} = ${high}`);
  }
}

function inUnitInterval(p: number): boolean {
  return p >= 0 && p <= 1;
}

// ---------------------------------------------------------------------------------------
// Continuous families with closed-form inverses
// ---------------------------------------------------------------------------------------

/** The normal (Gaussian) distribution with the given mean and standard deviation. */
export function normal(mean: number, sd: number): Distribution {
  requireFinite('normal', 'mean', mean);
  requirePositive('normal', 'sd', sd);
  return {
    name: 'normal',
    params: { mean, sd },
    discrete: false,
    min: -Infinity,
    max: Infinity,
    cdf: (x) => normCdf((x - mean) / sd),
    sf: (x) => normSf((x - mean) / sd),
    quantile: (p) => mean + sd * normQuantile(p),
    isf: (q) => mean - sd * normQuantile(q),
    density: (x) => normPdf((x - mean) / sd) / sd,
    mean,
    sd,
  };
}

/**
 * The lognormal distribution: exp of a normal variable with mean `meanlog` and standard
 * deviation `sdlog` (both on the log scale). Its median is exp(meanlog).
 */
export function lognormal(meanlog: number, sdlog: number): Distribution {
  requireFinite('lognormal', 'meanlog', meanlog);
  requirePositive('lognormal', 'sdlog', sdlog);
  const mean = Math.exp(meanlog + 0.5 * sdlog * sdlog);
  return {
    name: 'lognormal',
    params: { meanlog, sdlog },
    discrete: false,
    min: 0,
    max: Infinity,
    cdf: (x) => (x <= 0 ? 0 : normCdf((Math.log(x) - meanlog) / sdlog)),
    sf: (x) => (x <= 0 ? 1 : normSf((Math.log(x) - meanlog) / sdlog)),
    quantile: (p) => Math.exp(meanlog + sdlog * normQuantile(p)),
    isf: (q) => Math.exp(meanlog - sdlog * normQuantile(q)),
    density: (x) => (x <= 0 ? 0 : normPdf((Math.log(x) - meanlog) / sdlog) / (x * sdlog)),
    mean,
    sd: mean * Math.sqrt(Math.expm1(sdlog * sdlog)),
  };
}

/** The continuous uniform distribution on [min, max]. */
export function uniform(min: number, max: number): Distribution {
  requireOrdered('uniform', 'min', min, 'max', max);
  const width = max - min;
  return {
    name: 'uniform',
    params: { min, max },
    discrete: false,
    min,
    max,
    cdf: (x) => (x <= min ? 0 : x >= max ? 1 : (x - min) / width),
    sf: (x) => (x <= min ? 1 : x >= max ? 0 : (max - x) / width),
    quantile: (p) => (inUnitInterval(p) ? (p === 1 ? max : Math.min(max, min + p * width)) : NaN),
    isf: (q) => (inUnitInterval(q) ? (q === 1 ? min : Math.max(min, max - q * width)) : NaN),
    density: (x) => (Number.isNaN(x) ? NaN : x < min || x > max ? 0 : 1 / width),
    mean: 0.5 * (min + max),
    sd: width / Math.sqrt(12),
  };
}

/** The triangular distribution on [min, max] with its peak at `mode`. */
export function triangular(min: number, mode: number, max: number): Distribution {
  requireOrdered('triangular', 'min', min, 'max', max);
  requireFinite('triangular', 'mode', mode);
  if (mode < min || mode > max) {
    throw new RangeError(`triangular: mode must lie between min and max, got mode = ${mode} with min = ${min} and max = ${max}`);
  }
  const width = max - min;
  const left = mode - min;
  const right = max - mode;
  // P(X <= mode) and P(X > mode). Beyond the mode each tail is written as its value at the
  // mode plus a non-negative increment, rather than as one minus the other tail, so that it
  // stays accurate when it is small (which happens when the mode sits at or near one end).
  const lowerSplit = left / width;
  const upperSplit = right / width;
  const cdf = (x: number): number => {
    if (x <= min) return 0;
    if (x >= max) return 1;
    return x <= mode ? ((x - min) * (x - min)) / (width * left) : lowerSplit + ((x - mode) * (right + (max - x))) / (width * right);
  };
  const sf = (x: number): number => {
    if (x <= min) return 1;
    if (x >= max) return 0;
    return x <= mode ? upperSplit + ((mode - x) * (left + (x - min))) / (width * left) : ((max - x) * (max - x)) / (width * right);
  };
  /**
   * The point with lower-tail probability p and upper-tail probability q = 1 − p. The
   * smaller of the two is the one known precisely, and the point is measured from the end
   * (or from the mode) that keeps that precision.
   */
  const invert = (p: number, q: number): number => {
    if (p <= lowerSplit) {
      const rise = Math.sqrt(p * width * left); // x − min
      return p <= q ? Math.min(mode, min + rise) : Math.max(min, mode - ((q - upperSplit) * width * left) / (left + rise));
    }
    const fall = Math.sqrt(q * width * right); // max − x
    return q <= p ? Math.max(mode, max - fall) : Math.min(max, mode + ((p - lowerSplit) * width * right) / (right + fall));
  };
  return {
    name: 'triangular',
    params: { min, mode, max },
    discrete: false,
    min,
    max,
    cdf,
    sf,
    quantile: (p) => (inUnitInterval(p) ? invert(p, 1 - p) : NaN),
    isf: (q) => (inUnitInterval(q) ? invert(1 - q, q) : NaN),
    density: (x) => {
      if (Number.isNaN(x)) return NaN;
      if (x < min || x > max) return 0;
      if (x < mode) return (2 * (x - min)) / (width * left);
      if (x > mode) return (2 * (max - x)) / (width * right);
      return 2 / width;
    },
    mean: (min + mode + max) / 3,
    sd: Math.sqrt((min * min + mode * mode + max * max - min * mode - min * max - mode * max) / 18),
  };
}

/** The exponential distribution with the given rate (mean 1 / rate). */
export function exponential(rate: number): Distribution {
  requirePositive('exponential', 'rate', rate);
  return {
    name: 'exponential',
    params: { rate },
    discrete: false,
    min: 0,
    max: Infinity,
    cdf: (x) => (x <= 0 ? 0 : -Math.expm1(-rate * x)),
    sf: (x) => (x <= 0 ? 1 : Math.exp(-rate * x)),
    quantile: (p) => (inUnitInterval(p) ? -Math.log1p(-p) / rate : NaN),
    // 0 − ln q rather than −ln q, so that q = 1 gives 0 and not −0.
    isf: (q) => (inUnitInterval(q) ? (0 - Math.log(q)) / rate : NaN),
    density: (x) => (x < 0 ? 0 : rate * Math.exp(-rate * x)),
    mean: 1 / rate,
    sd: 1 / rate,
  };
}

/**
 * The Weibull distribution with survival function exp(−(x / scale)^shape). Shape 1 is the
 * exponential distribution; shape above 1 gives a hazard that rises with time.
 */
export function weibull(shape: number, scale: number): Distribution {
  requirePositive('weibull', 'shape', shape);
  requirePositive('weibull', 'scale', scale);
  const g1 = Math.exp(logGamma1p(1 / shape));
  const g2 = Math.exp(logGamma1p(2 / shape));
  return {
    name: 'weibull',
    params: { shape, scale },
    discrete: false,
    min: 0,
    max: Infinity,
    cdf: (x) => (x <= 0 ? 0 : -Math.expm1(-Math.pow(x / scale, shape))),
    sf: (x) => (x <= 0 ? 1 : Math.exp(-Math.pow(x / scale, shape))),
    quantile: (p) => (inUnitInterval(p) ? scale * Math.pow(-Math.log1p(-p), 1 / shape) : NaN),
    isf: (q) => (inUnitInterval(q) ? scale * Math.pow(0 - Math.log(q), 1 / shape) : NaN),
    density: (x) => {
      if (Number.isNaN(x)) return NaN;
      if (x < 0) return 0;
      if (x === 0) return shape < 1 ? Infinity : shape === 1 ? 1 / scale : 0;
      const t = Math.pow(x / scale, shape);
      const survival = Math.exp(-t);
      // Far enough out the survival factor underflows; stop there rather than form Infinity · 0.
      return survival === 0 ? 0 : ((shape * t) / x) * survival;
    },
    mean: scale * g1,
    sd: scale * Math.sqrt(Math.max(0, g2 - g1 * g1)),
  };
}

/** The logistic distribution with the given location (its mean and median) and scale. */
export function logistic(location: number, scale: number): Distribution {
  requireFinite('logistic', 'location', location);
  requirePositive('logistic', 'scale', scale);
  return {
    name: 'logistic',
    params: { location, scale },
    discrete: false,
    min: -Infinity,
    max: Infinity,
    cdf: (x) => expit((x - location) / scale),
    sf: (x) => expit((location - x) / scale),
    quantile: (p) => location + scale * logit(p),
    isf: (q) => location - scale * logit(q),
    density: (x) => {
      const e = Math.exp(-Math.abs((x - location) / scale));
      return e / (scale * (1 + e) * (1 + e));
    },
    mean: location,
    sd: (scale * Math.PI) / Math.sqrt(3),
  };
}

// ---------------------------------------------------------------------------------------
// Gamma, beta and their relatives
// ---------------------------------------------------------------------------------------

/** The gamma distribution with the given shape and rate (mean shape / rate). */
export function gamma(shape: number, rate: number): Distribution {
  requirePositive('gamma', 'shape', shape);
  requirePositive('gamma', 'rate', rate);
  return {
    name: 'gamma',
    params: { shape, rate },
    discrete: false,
    min: 0,
    max: Infinity,
    cdf: (x) => (x <= 0 ? 0 : gammaP(shape, x * rate)),
    sf: (x) => (x <= 0 ? 1 : gammaQ(shape, x * rate)),
    quantile: (p) => (inUnitInterval(p) ? gammaInverse(shape, p, 1 - p) / rate : NaN),
    isf: (q) => (inUnitInterval(q) ? gammaInverse(shape, 1 - q, q) / rate : NaN),
    density: (x) => {
      if (Number.isNaN(x)) return NaN;
      if (x < 0) return 0;
      const t = x * rate;
      if (t === 0) return shape < 1 ? Infinity : shape === 1 ? rate : 0;
      // Both forms equal t^(shape−1) e^(−t) / Γ(shape); each avoids a non-positive first argument.
      return rate * (shape < 1 ? (poissonMass(shape, t) * shape) / t : poissonMass(shape - 1, t));
    },
    mean: shape / rate,
    sd: Math.sqrt(shape) / rate,
  };
}

/**
 * The beta distribution with shape parameters `alpha` and `beta`, stretched from [0, 1]
 * to [min, max].
 */
export function beta(alpha: number, betaShape: number, min = 0, max = 1): Distribution {
  requirePositive('beta', 'alpha', alpha);
  requirePositive('beta', 'beta', betaShape);
  requireOrdered('beta', 'min', min, 'max', max);
  const width = max - min;
  const total = alpha + betaShape;
  /** Map the unit-interval solution (x, y = 1 − x) back to [min, max] from whichever end is nearer. */
  const scaled = ([x, y]: [number, number]): number => (x <= 0.5 ? min + width * x : max - width * y);
  return {
    name: 'beta',
    params: { alpha, beta: betaShape, min, max },
    discrete: false,
    min,
    max,
    cdf: (x) => (x <= min ? 0 : x >= max ? 1 : betaTail(alpha, betaShape, (x - min) / width, (max - x) / width, false)),
    sf: (x) => (x <= min ? 1 : x >= max ? 0 : betaTail(alpha, betaShape, (x - min) / width, (max - x) / width, true)),
    quantile: (p) => (inUnitInterval(p) ? scaled(betaInverse(alpha, betaShape, p, 1 - p)) : NaN),
    isf: (q) => (inUnitInterval(q) ? scaled(betaInverse(alpha, betaShape, 1 - q, q)) : NaN),
    density: (x) => {
      if (Number.isNaN(x)) return NaN;
      if (x < min || x > max) return 0;
      const t = (x - min) / width;
      const u = (max - x) / width;
      if (t <= 0) return alpha < 1 ? Infinity : alpha === 1 ? betaShape / width : 0;
      if (u <= 0) return betaShape < 1 ? Infinity : betaShape === 1 ? alpha / width : 0;
      return betaPower(alpha, betaShape, t, u) / (t * u * width);
    },
    mean: min + (width * alpha) / total,
    sd: (width * Math.sqrt((alpha * betaShape) / (total + 1))) / total,
  };
}

/**
 * The PERT distribution: a smooth, bounded alternative to the triangular distribution,
 * defined by a minimum, a most likely value and a maximum. It is a beta distribution on
 * [min, max] whose mean is (min + lambda·mode + max) / (lambda + 2); the conventional
 * lambda is 4. Larger lambda concentrates more of the probability near the mode.
 */
export function pert(min: number, mode: number, max: number, lambda = 4): Distribution {
  requireOrdered('pert', 'min', min, 'max', max);
  requireFinite('pert', 'mode', mode);
  requirePositive('pert', 'lambda', lambda);
  if (mode < min || mode > max) {
    throw new RangeError(`pert: mode must lie between min and max, got mode = ${mode} with min = ${min} and max = ${max}`);
  }
  const width = max - min;
  const base = beta(1 + (lambda * (mode - min)) / width, 1 + (lambda * (max - mode)) / width, min, max);
  return { ...base, name: 'pert', params: { min, mode, max, lambda } };
}

/**
 * Student's t distribution with `df` degrees of freedom, shifted by `location` and
 * stretched by `scale`. The mean exists for df > 1 and the standard deviation for df > 2.
 */
export function studentT(df: number, location = 0, scale = 1): Distribution {
  requirePositive('studentT', 'df', df);
  requireFinite('studentT', 'location', location);
  requirePositive('studentT', 'scale', scale);
  const half = 0.5 * df;
  // With x = df / (df + t²), P(T > |t|) is half of I_x(df/2, 1/2). Once x is too small for a
  // double to hold accurately (|t| beyond about 1e145, which heavy tails do reach when df is
  // small) the first term of its expansion is exact to rounding and is used in logarithms:
  //   I_x(a, 1/2) → x^a / (a B(a, 1/2)),   ln x = ln df − 2 ln |t|.
  const X_FLOOR = 1e-290;
  const logTailScale = Math.log(half) + logBeta(half, 0.5);
  /** P(T > |t|) for the standard t. */
  const tail = (t: number): number => {
    const t2 = t * t;
    const denom = df + t2;
    const x = df / denom;
    if (x >= X_FLOOR) return 0.5 * betaTail(half, 0.5, x, t2 / denom, false);
    if (Math.abs(t) === Infinity) return 0;
    return 0.5 * Math.exp(half * (Math.log(df) - 2 * Math.log(Math.abs(t))) - logTailScale);
  };
  /** The |t| at which P(T > |t|) = tailProb. */
  const magnitude = (tailProb: number): number => {
    const [x, y] = betaInverse(half, 0.5, 2 * tailProb, 1 - 2 * tailProb);
    if (x >= X_FLOOR) return Math.sqrt((df * y) / x);
    if (tailProb === 0) return Infinity;
    return Math.exp(0.5 * (Math.log(df) - (Math.log(2 * tailProb) + logTailScale) / half));
  };
  // Loader's formulation of the density, as in R's dt(): accurate for very large df.
  const logNorm = -deviance(half, half + 0.5) + stirlingError(half + 0.5) - stirlingError(half);
  const standardDensity = (t: number): number => {
    const t2 = t * t;
    const ratio = t2 / df;
    let logRoot: number;
    let u: number;
    if (ratio > 1 / Number.EPSILON) {
      logRoot = Math.log(Math.abs(t)) - 0.5 * Math.log(df);
      u = df * logRoot;
    } else if (ratio > 0.2) {
      logRoot = 0.5 * Math.log(1 + ratio);
      u = df * logRoot;
    } else {
      logRoot = 0.5 * Math.log1p(ratio);
      u = -deviance(half, 0.5 * (df + t2)) + 0.5 * t2;
    }
    return Math.exp(logNorm - u - logRoot) / Math.sqrt(2 * Math.PI);
  };
  const standardize = (x: number): number => (x - location) / scale;
  return {
    name: 'studentT',
    params: { df, location, scale },
    discrete: false,
    min: -Infinity,
    max: Infinity,
    cdf: (x) => {
      const t = standardize(x);
      return t <= 0 ? tail(t) : 1 - tail(t);
    },
    sf: (x) => {
      const t = standardize(x);
      return t >= 0 ? tail(t) : 1 - tail(t);
    },
    quantile: (p) => {
      if (!inUnitInterval(p)) return NaN;
      return p <= 0.5 ? location - scale * magnitude(p) : location + scale * magnitude(1 - p);
    },
    isf: (q) => {
      if (!inUnitInterval(q)) return NaN;
      return q <= 0.5 ? location + scale * magnitude(q) : location - scale * magnitude(1 - q);
    },
    density: (x) => {
      const t = standardize(x);
      if (Number.isNaN(t)) return NaN;
      return Math.abs(t) === Infinity ? 0 : standardDensity(t) / scale;
    },
    mean: df > 1 ? location : NaN,
    sd: df > 2 ? scale * Math.sqrt(df / (df - 2)) : df > 1 ? Infinity : NaN,
  };
}

// ---------------------------------------------------------------------------------------
// Piecewise-uniform densities: quantile points and histograms
// ---------------------------------------------------------------------------------------

/** The index of the first element of an ascending array that is >= value (array.length if none). */
function lowerBound(sorted: ArrayLike<number>, value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * A density that is constant on each of a list of non-overlapping intervals (given in
 * ascending order, with positive weights that sum to 1) and zero elsewhere.
 */
function piecewiseUniform(
  name: string,
  params: Record<string, number>,
  lows: readonly number[],
  highs: readonly number[],
  weights: readonly number[],
): Distribution {
  const n = lows.length;
  /** below[i] = P(X < lows[i]); above[i] = P(X > highs[i]). Each is summed from its own end to stay accurate in its tail. */
  const below = new Float64Array(n);
  const above = new Float64Array(n);
  /** P(X <= highs[i]), ascending; and the same survival probabilities negated so that they ascend too. */
  const upTo = new Float64Array(n);
  const negAbove = new Float64Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    below[i] = acc;
    acc += weights[i]!;
    upTo[i] = i === n - 1 ? 1 : acc;
  }
  acc = 0;
  for (let i = n - 1; i >= 0; i--) {
    above[i] = acc;
    negAbove[i] = -acc;
    acc += weights[i]!;
  }
  const lo = lows[0]!;
  const hi = highs[n - 1]!;
  /** The last interval that starts at or before x (x must be >= lo). */
  const locate = (x: number): number => {
    let a = 0;
    let b = n - 1;
    while (a < b) {
      const mid = (a + b + 1) >>> 1;
      if (lows[mid]! <= x) a = mid;
      else b = mid - 1;
    }
    return a;
  };
  let mean = 0;
  let second = 0;
  for (let i = 0; i < n; i++) {
    const a = lows[i]!;
    const b = highs[i]!;
    mean += weights[i]! * 0.5 * (a + b);
    second += (weights[i]! * (a * a + a * b + b * b)) / 3;
  }
  return {
    name,
    params,
    discrete: false,
    min: lo,
    max: hi,
    cdf: (x) => {
      if (Number.isNaN(x)) return NaN;
      if (x <= lo) return 0;
      if (x >= hi) return 1;
      const i = locate(x);
      if (x >= highs[i]!) return upTo[i]!;
      return below[i]! + (weights[i]! * (x - lows[i]!)) / (highs[i]! - lows[i]!);
    },
    sf: (x) => {
      if (Number.isNaN(x)) return NaN;
      if (x <= lo) return 1;
      if (x >= hi) return 0;
      const i = locate(x);
      if (x >= highs[i]!) return above[i]!;
      return above[i]! + (weights[i]! * (highs[i]! - x)) / (highs[i]! - lows[i]!);
    },
    quantile: (p) => {
      if (!inUnitInterval(p)) return NaN;
      if (p === 0) return lo;
      if (p === 1) return hi;
      const i = Math.min(n - 1, lowerBound(upTo, p));
      const x = lows[i]! + ((p - below[i]!) / weights[i]!) * (highs[i]! - lows[i]!);
      return Math.min(highs[i]!, Math.max(lows[i]!, x));
    },
    isf: (q) => {
      if (!inUnitInterval(q)) return NaN;
      if (q === 1) return lo;
      if (q === 0) return hi;
      // The first interval whose upper end has survival probability <= q.
      const i = Math.min(n - 1, lowerBound(negAbove, -q));
      const x = highs[i]! - ((q - above[i]!) / weights[i]!) * (highs[i]! - lows[i]!);
      return Math.min(highs[i]!, Math.max(lows[i]!, x));
    },
    density: (x) => {
      if (Number.isNaN(x)) return NaN;
      if (x < lo || x > hi) return 0;
      const i = locate(x);
      return x < highs[i]! || i === n - 1 ? weights[i]! / (highs[i]! - lows[i]!) : 0;
    },
    mean,
    sd: Math.sqrt(Math.max(0, second - mean * mean)),
  };
}

/**
 * A distribution defined by points on its quantile function: `[p, x]` pairs meaning
 * "a fraction p of values lie at or below x". Between consecutive points the distribution
 * function is a straight line (values are spread evenly). The points must start at p = 0
 * (the minimum) and end at p = 1 (the maximum), and must increase strictly in both p and
 * x. Use {@link fromQuantiles} to add the two end points to a list of interior quantiles.
 */
export function piecewiseLinear(points: ReadonlyArray<readonly [p: number, x: number]>): Distribution {
  const family = 'piecewiseLinear';
  if (!Array.isArray(points) || points.length < 2) {
    throw new RangeError(`${family}: at least two [probability, value] points are needed`);
  }
  for (const [i, point] of points.entries()) {
    const pair: unknown = point;
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new RangeError(`${family}: point ${i + 1} must be a [probability, value] pair`);
    }
    requireFinite(family, `the probability of point ${i + 1}`, point[0]);
    requireFinite(family, `the value of point ${i + 1}`, point[1]);
  }
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (first[0] !== 0) {
    throw new RangeError(`${family}: the first point must have probability 0 (it is the minimum), got ${first[0]}`);
  }
  if (last[0] !== 1) {
    throw new RangeError(`${family}: the last point must have probability 1 (it is the maximum), got ${last[0]}`);
  }
  const lows: number[] = [];
  const highs: number[] = [];
  const weights: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const [p0, x0] = points[i - 1]!;
    const [p1, x1] = points[i]!;
    if (!(p1 > p0)) {
      throw new RangeError(`${family}: probabilities must increase from one point to the next, got ${p0} then ${p1}`);
    }
    if (!(x1 > x0)) {
      throw new RangeError(
        `${family}: values must increase from one point to the next, got ${x0} (at probability ${p0}) then ${x1} (at probability ${p1}); ` +
          'two quantiles with the same value mean a spike at that value, which needs a separate category rather than a continuous distribution',
      );
    }
    lows.push(x0);
    highs.push(x1);
    weights.push(p1 - p0);
  }
  return piecewiseUniform(family, { points: points.length, min: first[1], max: last[1] }, lows, highs, weights);
}

/**
 * Build a {@link piecewiseLinear} distribution from quantiles, adding the end points: `min`
 * is used as the p = 0 point and `max` as the p = 1 point unless the list already
 * contains them. Points may be given in any order.
 */
export function fromQuantiles(points: ReadonlyArray<readonly [p: number, x: number]>, min: number, max: number): Distribution {
  const family = 'quantiles';
  if (!Array.isArray(points) || points.length === 0) {
    throw new RangeError(`${family}: at least one [probability, value] point is needed`);
  }
  const sorted = points.map((point, i): [number, number] => {
    const pair: unknown = point;
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new RangeError(`${family}: point ${i + 1} must be a [probability, value] pair`);
    }
    const [p, x] = point;
    requireFinite(family, `the value of point ${i + 1}`, x);
    if (typeof p !== 'number' || !(p >= 0 && p <= 1)) {
      throw new RangeError(`${family}: probabilities must lie between 0 and 1, got ${String(p)}`);
    }
    return [p, x];
  });
  sorted.sort((a, b) => a[0] - b[0]);
  if (sorted[0]![0] > 0) {
    if (typeof min !== 'number' || !Number.isFinite(min)) {
      throw new RangeError(`${family}: a finite minimum is needed to close the lower end, got ${String(min)}`);
    }
    if (!(min < sorted[0]![1])) {
      throw new RangeError(`${family}: the minimum (${min}) must be below the lowest quantile (${sorted[0]![1]})`);
    }
    sorted.unshift([0, min]);
  }
  const top = sorted[sorted.length - 1]!;
  if (top[0] < 1) {
    if (typeof max !== 'number' || !Number.isFinite(max)) {
      throw new RangeError(`${family}: a finite maximum is needed to close the upper end, got ${String(max)}`);
    }
    if (!(max > top[1])) {
      throw new RangeError(`${family}: the maximum (${max}) must be above the highest quantile (${top[1]})`);
    }
    sorted.push([1, max]);
  }
  return piecewiseLinear(sorted);
}

/**
 * A histogram distribution: values fall in bin i with probability proportional to its
 * weight and are spread evenly within the bin. Bins may leave gaps but must not overlap;
 * weights need not sum to 1.
 */
export function histogram(bins: ReadonlyArray<{ min: number; max: number; weight: number }>): Distribution {
  const family = 'histogram';
  if (!Array.isArray(bins) || bins.length === 0) throw new RangeError(`${family}: at least one bin is needed`);
  let total = 0;
  for (const [i, bin] of bins.entries()) {
    if (typeof bin !== 'object' || bin === null) throw new RangeError(`${family}: bin ${i + 1} must be an object with min, max and weight`);
    requireOrdered(family, `the min of bin ${i + 1}`, bin.min, `the max of bin ${i + 1}`, bin.max);
    if (typeof bin.weight !== 'number' || !Number.isFinite(bin.weight) || bin.weight < 0) {
      throw new RangeError(`${family}: the weight of bin ${i + 1} must be a non-negative number, got ${String(bin.weight)}`);
    }
    total += bin.weight;
  }
  if (!(total > 0)) throw new RangeError(`${family}: at least one bin must have a positive weight`);
  const sorted = [...bins].sort((a, b) => a.min - b.min);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const next = sorted[i]!;
    if (next.min < prev.max) {
      throw new RangeError(`${family}: bins must not overlap, but [${prev.min}, ${prev.max}] and [${next.min}, ${next.max}] do`);
    }
  }
  const used = sorted.filter((bin) => bin.weight > 0);
  return piecewiseUniform(
    family,
    { bins: bins.length, min: used[0]!.min, max: used[used.length - 1]!.max },
    used.map((bin) => bin.min),
    used.map((bin) => bin.max),
    used.map((bin) => bin.weight / total),
  );
}

// ---------------------------------------------------------------------------------------
// Discrete families
// ---------------------------------------------------------------------------------------

interface DiscreteCore {
  name: string;
  params: Record<string, number>;
  /** Support bounds: integers, or +Infinity for the upper bound. */
  min: number;
  max: number;
  mean: number;
  sd: number;
  /** Probability of the integer k, for min <= k <= max. */
  mass(k: number): number;
  /** P(X <= k) and P(X > k) for an integer k with min <= k < max. */
  cdf(k: number): number;
  sf(k: number): number;
  /** A starting value for the search for the quantile with lower tail p and upper tail q. */
  guess(p: number, q: number): number;
}

/** A normal-approximation starting value with a skewness correction (Cornish–Fisher). */
function cornishFisher(mean: number, sd: number, skewness: number, p: number, q: number): number {
  if (!(sd > 0)) return mean;
  const z = p <= q ? normQuantile(p) : -normQuantile(q);
  return mean + sd * (z + (skewness * (z * z - 1)) / 6);
}

/** Relative slack when comparing a probability with a step of a discrete distribution function (as in R's quantile functions). */
const STEP_SLACK = 64 * Number.EPSILON;
/** Quantile calls on one distribution before it starts remembering the tail probabilities it has computed. */
const MEMO_AFTER_CALLS = 8;
/** The largest window of integers, around the mean, whose tail probabilities are remembered. */
const MEMO_MAX_SIZE = 65536;

/** Wrap a discrete family's integer-argument functions into a {@link Distribution}. */
function discreteDistribution(core: DiscreteCore): Distribution {
  const { min, max } = core;

  // Inverse-CDF sampling calls quantile() over and over on the same distribution, and each
  // call needs the tail probability at two or three integers near the answer. Remembering
  // those values (exactly as computed, so results do not change) makes repeated sampling
  // about as cheap as a table lookup.
  let calls = 0;
  let memoStart = 0;
  let cdfMemo: Float64Array | null = null;
  let sfMemo: Float64Array | null = null;
  const startMemo = (): void => {
    const start = Math.max(min, Math.floor(core.mean - 8 * core.sd) - 8);
    const end = Math.min(max, Math.ceil(core.mean + 8 * core.sd) + 8);
    const size = end - start + 1;
    if (!(size >= 1 && size <= MEMO_MAX_SIZE)) return;
    memoStart = start;
    cdfMemo = new Float64Array(size).fill(NaN);
    sfMemo = new Float64Array(size).fill(NaN);
  };
  const cdfAt = (k: number): number => {
    if (k >= max) return 1;
    const i = k - memoStart;
    if (cdfMemo === null || i < 0 || i >= cdfMemo.length) return core.cdf(k);
    let value = cdfMemo[i]!;
    if (value !== value) {
      value = core.cdf(k);
      cdfMemo[i] = value;
    }
    return value;
  };
  const sfAt = (k: number): number => {
    if (k >= max) return 0;
    const i = k - memoStart;
    if (sfMemo === null || i < 0 || i >= sfMemo.length) return core.sf(k);
    let value = sfMemo[i]!;
    if (value !== value) {
      value = core.sf(k);
      sfMemo[i] = value;
    }
    return value;
  };

  /** The smallest integer k with cdf(k) >= p, equivalently sf(k) <= q (p + q = 1, both positive). */
  const search = (p: number, q: number): number => {
    if (calls < MEMO_AFTER_CALLS && ++calls === MEMO_AFTER_CALLS) startMemo();
    // Decide on the smaller tail, which is the one known to full relative precision. The
    // slack makes a probability that is exactly a step of the distribution function (the
    // median of a fair coin, say) land on that step despite rounding in its last digits.
    const reached =
      p <= q
        ? (k: number): boolean => cdfAt(k) >= p * (1 - STEP_SLACK)
        : (k: number): boolean => sfAt(k) <= q * (1 + STEP_SLACK);
    // Adding 0 turns the −0 that rounding a small negative guess gives into a plain 0.
    let k = Math.round(core.guess(p, q)) + 0;
    if (!(k >= min)) k = min;
    if (k > max) k = max;
    if (k > Number.MAX_SAFE_INTEGER) k = Number.MAX_SAFE_INTEGER;
    let low: number; // an integer below the answer (or min − 1)
    let high: number; // an integer at or above the answer
    if (reached(k)) {
      high = k;
      low = min - 1;
      for (let step = 1; high > min; step *= 2) {
        const probe = Math.max(min, high - step);
        if (reached(probe)) {
          high = probe;
        } else {
          low = probe;
          break;
        }
      }
      if (low < min) return high;
    } else {
      low = k;
      high = max;
      for (let step = 1; ; step *= 2) {
        const probe = Math.min(max, low + step);
        if (probe >= max || reached(probe)) {
          high = probe;
          break;
        }
        low = probe;
      }
      if (high === Infinity) return high;
    }
    while (high - low > 1) {
      const mid = low + Math.floor((high - low) / 2);
      // Beyond 2^53 not every integer is a number: once the midpoint is one of the ends, they are neighbours.
      if (mid <= low || mid >= high) break;
      if (reached(mid)) high = mid;
      else low = mid;
    }
    return high;
  };

  return {
    name: core.name,
    params: core.params,
    discrete: true,
    min,
    max,
    cdf: (x) => {
      if (Number.isNaN(x)) return NaN;
      if (x < min) return 0;
      if (x >= max) return 1;
      return core.cdf(Math.floor(x));
    },
    sf: (x) => {
      if (Number.isNaN(x)) return NaN;
      if (x < min) return 1;
      if (x >= max) return 0;
      return core.sf(Math.floor(x));
    },
    quantile: (p) => {
      if (!inUnitInterval(p)) return NaN;
      if (p === 0) return min;
      if (p === 1) return max;
      return search(p, 1 - p);
    },
    isf: (q) => {
      if (!inUnitInterval(q)) return NaN;
      if (q === 0) return max;
      if (q === 1) return min;
      return search(1 - q, q);
    },
    density: (x) => {
      if (Number.isNaN(x)) return NaN;
      return Number.isInteger(x) && x >= min && x <= max ? core.mass(x) : 0;
    },
    mean: core.mean,
    sd: core.sd,
  };
}

/** The Poisson distribution: counts of independent events with the given mean (`rate`). */
export function poisson(rate: number): Distribution {
  requirePositive('poisson', 'rate', rate);
  const sd = Math.sqrt(rate);
  return discreteDistribution({
    name: 'poisson',
    params: { rate },
    min: 0,
    max: Infinity,
    mean: rate,
    sd,
    mass: (k) => poissonMass(k, rate),
    cdf: (k) => gammaQ(k + 1, rate),
    sf: (k) => gammaP(k + 1, rate),
    guess: (p, q) => cornishFisher(rate, sd, 1 / sd, p, q),
  });
}

/** The binomial distribution: the number of successes in `size` independent trials, each succeeding with probability `prob`. */
export function binomial(size: number, prob: number): Distribution {
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 0) {
    throw new RangeError(`binomial: size must be a whole number of trials (0 or more), got ${String(size)}`);
  }
  if (typeof prob !== 'number' || !(prob >= 0 && prob <= 1)) {
    throw new RangeError(`binomial: prob must be a probability between 0 and 1, got ${String(prob)}`);
  }
  const fail = 1 - prob;
  const mean = size * prob;
  const sd = Math.sqrt(mean * fail);
  return discreteDistribution({
    name: 'binomial',
    params: { size, prob },
    min: 0,
    max: size,
    mean,
    sd,
    mass: (k) => binomialMass(k, size, prob, fail),
    cdf: (k) => betaTail(k + 1, size - k, prob, fail, true),
    sf: (k) => betaTail(k + 1, size - k, prob, fail, false),
    guess: (p, q) => cornishFisher(mean, sd, (fail - prob) / sd, p, q),
  });
}

/**
 * The negative binomial distribution: the number of failures before the `size`-th
 * success, each trial succeeding with probability `prob`. `size` need not be whole, which
 * makes this the usual model for overdispersed counts: mean size·(1 − prob)/prob and
 * variance mean/prob.
 */
export function negativeBinomial(size: number, prob: number): Distribution {
  requirePositive('negativeBinomial', 'size', size);
  if (typeof prob !== 'number' || !(prob > 0 && prob <= 1)) {
    throw new RangeError(`negativeBinomial: prob must be a probability above 0 and at most 1, got ${String(prob)}`);
  }
  const fail = 1 - prob;
  const mean = (size * fail) / prob;
  const sd = Math.sqrt(mean / prob);
  return discreteDistribution({
    name: 'negativeBinomial',
    params: { size, prob },
    min: 0,
    max: Infinity,
    mean,
    sd,
    mass: (k) => (binomialMass(size, k + size, prob, fail) * size) / (size + k),
    cdf: (k) => betaTail(size, k + 1, prob, fail, false),
    sf: (k) => betaTail(size, k + 1, prob, fail, true),
    guess: (p, q) => cornishFisher(mean, sd, (2 - prob) / Math.sqrt(size * fail), p, q),
  });
}

/** The geometric distribution: the number of failures before the first success, each trial succeeding with probability `prob`. */
export function geometric(prob: number): Distribution {
  if (typeof prob !== 'number' || !(prob > 0 && prob <= 1)) {
    throw new RangeError(`geometric: prob must be a probability above 0 and at most 1, got ${String(prob)}`);
  }
  /** ln(1 − prob): the log-probability of one more failure. */
  const logFail = Math.log1p(-prob);
  const certain = prob === 1;
  return discreteDistribution({
    name: 'geometric',
    params: { prob },
    min: 0,
    max: certain ? 0 : Infinity,
    mean: (1 - prob) / prob,
    sd: Math.sqrt(1 - prob) / prob,
    mass: (k) => (certain ? 1 : prob * Math.exp(k * logFail)),
    cdf: (k) => -Math.expm1((k + 1) * logFail),
    sf: (k) => Math.exp((k + 1) * logFail),
    guess: (p, q) => Math.ceil((p <= q ? Math.log1p(-p) : Math.log(q)) / logFail - 1),
  });
}

/** The discrete uniform distribution on the integers from `min` to `max`, inclusive. */
export function discreteUniform(min: number, max: number): Distribution {
  if (typeof min !== 'number' || !Number.isInteger(min) || typeof max !== 'number' || !Number.isInteger(max)) {
    throw new RangeError(`discreteUniform: min and max must be whole numbers, got min = ${String(min)} and max = ${String(max)}`);
  }
  if (min > max) throw new RangeError(`discreteUniform: min must not exceed max, got min = ${min} and max = ${max}`);
  const count = max - min + 1;
  return discreteDistribution({
    name: 'discreteUniform',
    params: { min, max },
    min,
    max,
    mean: 0.5 * (min + max),
    sd: Math.sqrt((count * count - 1) / 12),
    mass: () => 1 / count,
    cdf: (k) => (k - min + 1) / count,
    sf: (k) => (max - k) / count,
    guess: (p, q) => (p <= q ? min + Math.ceil(p * count) - 1 : max - Math.floor(q * count)),
  });
}

// ---------------------------------------------------------------------------------------
// Truncation
// ---------------------------------------------------------------------------------------

/** A distribution restricted to an interval and renormalised. */
export interface Truncated {
  /** P(lo <= X <= hi) under the untruncated distribution (0 when the interval carries no mass). */
  readonly mass: number;
  /**
   * Inverse CDF of the truncated distribution: monotone non-decreasing in u ∈ [0, 1), and
   * the result always lies in [lo, hi]. When `mass` is 0 there is no distribution to
   * invert: the value is then spread evenly over [lo, hi] (or pinned to its finite end),
   * and NaN if the interval is empty, so callers should check `mass` first.
   */
  quantile(u: number): number;
  /** CDF of the truncated distribution at x. */
  cdf(x: number): number;
}

/**
 * The stand-in returned when an interval carries no probability: values are spread evenly
 * over the interval (over its whole numbers when `whole` is set).
 */
function massless(lo: number, hi: number, whole: boolean): Truncated {
  const empty = !(lo <= hi);
  const bounded = Number.isFinite(lo) && Number.isFinite(hi);
  return {
    mass: 0,
    quantile: (u) => {
      if (empty || !inUnitInterval(u)) return NaN;
      if (!bounded) return Number.isFinite(lo) ? lo : Number.isFinite(hi) ? hi : NaN;
      return Math.min(hi, whole ? lo + Math.floor(u * (hi - lo + 1)) : lo + u * (hi - lo));
    },
    cdf: (x) => {
      if (empty || Number.isNaN(x)) return NaN;
      if (x < lo) return 0;
      if (x >= hi) return 1;
      if (!bounded) return Number.isFinite(lo) ? 1 : 0;
      return whole ? (Math.floor(x) - lo + 1) / (hi - lo + 1) : (x - lo) / (hi - lo);
    },
  };
}

/** The stand-in for an interval that contains no values at all. */
const EMPTY: Truncated = massless(NaN, NaN, false);

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * Truncate a distribution to the closed interval [lo, hi]; either bound may be infinite.
 * For discrete distributions the bounds are inclusive and are first moved inward to whole
 * numbers.
 *
 * The arithmetic is done on whichever of the distribution function and the survival
 * function is small over the interval, so an interval far out in either tail keeps its
 * shape: `truncate(normal(0, 1), 8, 9)` has mass 6.2e-16 and still samples correctly.
 */
export function truncate(dist: Distribution, lo: number, hi: number): Truncated {
  const whole = dist.discrete;
  if (whole) {
    lo = Math.ceil(lo);
    hi = Math.floor(hi);
  }
  if (!(lo <= hi)) return EMPTY;
  const a = Math.max(lo, dist.min);
  const b = Math.min(hi, dist.max);
  if (!(a <= b)) return massless(lo, hi, whole);
  // For a discrete distribution the interval starts just below its first integer.
  const start = whole ? a - 1 : a;
  const lowerAtStart = dist.cdf(start);

  if (lowerAtStart > 0.5) {
    // Entirely in the upper half: work with survival probabilities.
    const upperAtStart = dist.sf(start);
    const upperAtEnd = dist.sf(b);
    const mass = upperAtStart - upperAtEnd;
    if (!(mass > 0)) return massless(lo, hi, whole);
    return {
      mass,
      // Built up from the far end as a sum of non-negative terms, so u close to 1 loses nothing.
      quantile: (u) => (inUnitInterval(u) ? clamp(dist.isf(upperAtEnd + (1 - u) * mass), a, b) : NaN),
      cdf: (x) => (Number.isNaN(x) ? NaN : x < a ? 0 : x >= b ? 1 : clamp((upperAtStart - dist.sf(x)) / mass, 0, 1)),
    };
  }

  const lowerAtEnd = dist.cdf(b);
  if (lowerAtEnd <= 0.5) {
    // Entirely in the lower half: work with distribution-function values.
    const mass = lowerAtEnd - lowerAtStart;
    if (!(mass > 0)) return massless(lo, hi, whole);
    return {
      mass,
      quantile: (u) => (inUnitInterval(u) ? clamp(dist.quantile(lowerAtStart + u * mass), a, b) : NaN),
      cdf: (x) => (Number.isNaN(x) ? NaN : x < a ? 0 : x >= b ? 1 : clamp((dist.cdf(x) - lowerAtStart) / mass, 0, 1)),
    };
  }

  // The interval straddles the median: each end is measured by its own (small) tail.
  const upperAtEnd = dist.sf(b);
  const mass = 0.5 - lowerAtStart + (0.5 - upperAtEnd);
  if (!(mass > 0)) return massless(lo, hi, whole);
  return {
    mass,
    quantile: (u) => {
      if (!inUnitInterval(u)) return NaN;
      const p = lowerAtStart + u * mass;
      return clamp(p <= 0.5 ? dist.quantile(p) : dist.isf(upperAtEnd + (1 - u) * mass), a, b);
    },
    cdf: (x) => {
      if (Number.isNaN(x)) return NaN;
      if (x < a) return 0;
      if (x >= b) return 1;
      const below = dist.cdf(x);
      return clamp(below <= 0.5 ? (below - lowerAtStart) / mass : 1 - (dist.sf(x) - upperAtEnd) / mass, 0, 1);
    },
  };
}

/**
 * Integer-valued sampling from a continuous distribution by rounding to the nearest whole
 * number: P(k) = F(k + 0.5) − F(k − 0.5), restricted to the integers in [loInt, hiInt] and
 * renormalised. `quantile(u)` returns an integer in that range. A distribution that is
 * already discrete is simply truncated.
 */
export function truncateRounded(dist: Distribution, loInt: number, hiInt: number): Truncated {
  if (dist.discrete) return truncate(dist, loInt, hiInt);
  const lo = Math.ceil(loInt);
  const hi = Math.floor(hiInt);
  if (!(lo <= hi)) return EMPTY;
  const inner = truncate(dist, lo - 0.5, hi + 0.5);
  if (!(inner.mass > 0)) return massless(lo, hi, true);
  return {
    mass: inner.mass,
    // Adding 0 turns the −0 that Math.round gives for values in [−0.5, 0) into a plain 0.
    quantile: (u) => (inUnitInterval(u) ? clamp(Math.round(inner.quantile(u)) + 0, lo, hi) : NaN),
    cdf: (x) => (Number.isNaN(x) ? NaN : x < lo ? 0 : x >= hi ? 1 : inner.cdf(Math.floor(x) + 0.5)),
  };
}
