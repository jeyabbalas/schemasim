/**
 * Reference mathematics for the specification tests, written independently of the library:
 * densities and probability functions of the distribution families, the moments and the
 * distribution function of a distribution cut to an interval (by numerical integration), and
 * the sample statistics the tests compare them with.
 *
 * Nothing here imports from `src/`: a test that used the library's own distributions to say
 * what the library should produce would prove nothing.
 */

// ---------------------------------------------------------------------------------------------
// Special functions
// ---------------------------------------------------------------------------------------------

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

/** ln Γ(x) for x > 0 (Lanczos, g = 7). */
export function logGamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  const y = x - 1;
  let sum = LANCZOS[0]!;
  for (let i = 1; i < LANCZOS.length; i++) sum += LANCZOS[i]! / (y + i);
  const t = y + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (y + 0.5) * Math.log(t) - t + Math.log(sum);
}

// ---------------------------------------------------------------------------------------------
// Densities (up to a constant factor) and probability functions
// ---------------------------------------------------------------------------------------------

export type Density = (x: number) => number;

/** Densities of the continuous families. Constant factors are left out: they cancel when a density is cut to an interval. */
export const density = {
  normal:
    (mean: number, sd: number): Density =>
    (x) =>
      Math.exp(-0.5 * ((x - mean) / sd) ** 2),
  /** exp of a normal variable with the given mean and standard deviation of the logarithm. */
  lognormal:
    (meanlog: number, sdlog: number): Density =>
    (x) =>
      x <= 0 ? 0 : Math.exp(-0.5 * ((Math.log(x) - meanlog) / sdlog) ** 2) / x,
  uniform:
    (min: number, max: number): Density =>
    (x) =>
      x >= min && x <= max ? 1 : 0,
  triangular:
    (min: number, mode: number, max: number): Density =>
    (x) => {
      if (x < min || x > max) return 0;
      if (x <= mode) return mode === min ? 1 : (x - min) / (mode - min);
      return (max - x) / (max - mode);
    },
  beta:
    (alpha: number, beta: number, min = 0, max = 1): Density =>
    (x) => {
      const t = (x - min) / (max - min);
      return t <= 0 || t >= 1 ? 0 : Math.exp((alpha - 1) * Math.log(t) + (beta - 1) * Math.log(1 - t));
    },
  /** The PERT distribution with the conventional weight of 4 on the mode. */
  pert: (min: number, mode: number, max: number): Density => density.beta(1 + (4 * (mode - min)) / (max - min), 1 + (4 * (max - mode)) / (max - min), min, max),
  exponential:
    (mean: number): Density =>
    (x) =>
      x < 0 ? 0 : Math.exp(-x / mean),
  gamma:
    (shape: number, rate: number): Density =>
    (x) =>
      x <= 0 ? 0 : Math.exp((shape - 1) * Math.log(x) - rate * x),
  weibull:
    (shape: number, scale: number): Density =>
    (x) =>
      x <= 0 ? 0 : Math.exp((shape - 1) * Math.log(x / scale) - (x / scale) ** shape),
  logistic:
    (location: number, scale: number): Density =>
    (x) => {
      const e = Math.exp(-Math.abs((x - location) / scale));
      return e / (1 + e) ** 2;
    },
  studentT:
    (df: number, location: number, scale: number): Density =>
    (x) =>
      (1 + ((x - location) / scale) ** 2 / df) ** (-(df + 1) / 2),
  /** Constant within each bin, in proportion to the bin's weight; zero between bins. */
  histogram:
    (bins: ReadonlyArray<{ min: number; max: number; weight: number }>): Density =>
    (x) => {
      for (const bin of bins) if (x >= bin.min && x < bin.max) return bin.weight / (bin.max - bin.min);
      return 0;
    },
  /** The distribution function is a straight line between consecutive [probability, value] points. */
  quantiles: (points: ReadonlyArray<readonly [p: number, x: number]>): Density => {
    const bins: Array<{ min: number; max: number; weight: number }> = [];
    for (let i = 1; i < points.length; i++) bins.push({ min: points[i - 1]![1], max: points[i]![1], weight: points[i]![0] - points[i - 1]![0] });
    return density.histogram(bins);
  },
};

export type Mass = (k: number) => number;

/** Probability functions of the count families. */
export const mass = {
  poisson:
    (mean: number): Mass =>
    (k) =>
      k < 0 ? 0 : Math.exp(k * Math.log(mean) - mean - logGamma(k + 1)),
  binomial:
    (size: number, prob: number): Mass =>
    (k) =>
      k < 0 || k > size ? 0 : Math.exp(logGamma(size + 1) - logGamma(k + 1) - logGamma(size - k + 1) + k * Math.log(prob) + (size - k) * Math.log(1 - prob)),
  /** Failures before the `size`-th success; mean size (1 - prob) / prob. */
  negbinomial:
    (size: number, prob: number): Mass =>
    (k) =>
      k < 0 ? 0 : Math.exp(logGamma(k + size) - logGamma(size) - logGamma(k + 1) + size * Math.log(prob) + k * Math.log(1 - prob)),
  /** Failures before the first success; mean (1 - prob) / prob. */
  geometric:
    (prob: number): Mass =>
    (k) =>
      k < 0 ? 0 : prob * (1 - prob) ** k,
};

// ---------------------------------------------------------------------------------------------
// A distribution cut to an interval
// ---------------------------------------------------------------------------------------------

/** What theory says about a variable: the tests compare a simulated sample with this. */
export interface Theory {
  mean: number;
  sd: number;
  /** Fourth central moment: gives the standard error of a sample standard deviation. */
  m4: number;
  /** P(X ≤ x). */
  cdf(x: number): number;
  /** The smallest x with cdf(x) ≥ p. */
  quantile(p: number): number;
  lo: number;
  hi: number;
}

/** A continuous density cut to [lo, hi] and renormalised (midpoint rule on a fine grid). */
export function continuous(f: Density, lo: number, hi: number, panels = 40_000): Theory {
  const h = (hi - lo) / panels;
  const cumulative = new Float64Array(panels + 1);
  let total = 0;
  let first = 0;
  for (let i = 0; i < panels; i++) {
    const x = lo + (i + 0.5) * h;
    const w = f(x);
    total += w;
    first += w * x;
    cumulative[i + 1] = total;
  }
  const mean = first / total;
  let second = 0;
  let fourth = 0;
  for (let i = 0; i < panels; i++) {
    const d = lo + (i + 0.5) * h - mean;
    const w = cumulative[i + 1]! - cumulative[i]!;
    second += w * d * d;
    fourth += w * d ** 4;
  }
  const cdf = (x: number): number => {
    if (x <= lo) return 0;
    if (x >= hi) return 1;
    const position = (x - lo) / h;
    const i = Math.min(Math.floor(position), panels - 1);
    return (cumulative[i]! + (position - i) * (cumulative[i + 1]! - cumulative[i]!)) / total;
  };
  const quantile = (p: number): number => {
    const target = p * total;
    let a = 0;
    let b = panels;
    while (b - a > 1) {
      const mid = (a + b) >>> 1;
      if (cumulative[mid]! < target) a = mid;
      else b = mid;
    }
    const step = cumulative[b]! - cumulative[a]!;
    return lo + (a + (step > 0 ? (target - cumulative[a]!) / step : 0)) * h;
  };
  return { mean, sd: Math.sqrt(second / total), m4: fourth / total, cdf, quantile, lo, hi };
}

/** A probability function on the whole numbers lo … hi, renormalised. */
export function discrete(p: Mass, lo: number, hi: number): Theory {
  const first = Math.ceil(lo);
  const last = Math.floor(hi);
  const weights: number[] = [];
  let total = 0;
  for (let k = first; k <= last; k++) {
    const w = p(k);
    weights.push(w);
    total += w;
  }
  let mean = 0;
  weights.forEach((w, i) => (mean += (w / total) * (first + i)));
  let second = 0;
  let fourth = 0;
  weights.forEach((w, i) => {
    const d = first + i - mean;
    second += (w / total) * d * d;
    fourth += (w / total) * d ** 4;
  });
  const cdf = (x: number): number => {
    let sum = 0;
    for (let k = first; k <= Math.min(Math.floor(x), last); k++) sum += weights[k - first]!;
    return sum / total;
  };
  const quantile = (q: number): number => {
    let sum = 0;
    for (let k = first; k <= last; k++) {
      sum += weights[k - first]! / total;
      if (sum >= q - 1e-12) return k;
    }
    return last;
  };
  return { mean, sd: Math.sqrt(second), m4: fourth, cdf, quantile, lo: first, hi: last };
}

/**
 * Whole numbers obtained by rounding a continuous variable: the probability of k is the
 * probability that the continuous variable lies within half a unit of k, over the whole
 * numbers lo … hi.
 */
export function rounded(f: Density, lo: number, hi: number): Theory {
  const steps = 200;
  return discrete(
    (k) => {
      let sum = 0;
      for (let i = 0; i < steps; i++) sum += f(k - 0.5 + (i + 0.5) / steps);
      return sum / steps;
    },
    lo,
    hi,
  );
}

// ---------------------------------------------------------------------------------------------
// Sample statistics
// ---------------------------------------------------------------------------------------------

export function mean(xs: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < xs.length; i++) sum += xs[i]!;
  return sum / xs.length;
}

/** Sample standard deviation (divisor n − 1). */
export function sd(xs: ArrayLike<number>): number {
  const m = mean(xs);
  let sum = 0;
  for (let i = 0; i < xs.length; i++) sum += (xs[i]! - m) ** 2;
  return Math.sqrt(sum / (xs.length - 1));
}

/** Share of the sample at or below x. */
export function shareAtOrBelow(xs: ArrayLike<number>, x: number): number {
  let count = 0;
  for (let i = 0; i < xs.length; i++) if (xs[i]! <= x) count++;
  return count / xs.length;
}

/** The sample quantile (the value at position ⌈pn⌉ of the sorted sample). */
export function sampleQuantile(xs: ArrayLike<number>, p: number): number {
  const sorted = Float64Array.from(xs).sort();
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

export function pearson(x: ArrayLike<number>, y: ArrayLike<number>): number {
  const mx = mean(x);
  const my = mean(y);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < x.length; i++) {
    const dx = x[i]! - mx;
    const dy = y[i]! - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return sxy / Math.sqrt(sxx * syy);
}

/** Ranks 1 … n, tied values sharing the average of their ranks. */
export function ranks(xs: ArrayLike<number>): Float64Array {
  const order = Array.from({ length: xs.length }, (_, i) => i).sort((a, b) => xs[a]! - xs[b]!);
  const out = new Float64Array(xs.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && xs[order[j + 1]!] === xs[order[i]!]) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k]!] = rank;
    i = j + 1;
  }
  return out;
}

/** Spearman's rank correlation. */
export function spearman(x: ArrayLike<number>, y: ArrayLike<number>): number {
  return pearson(ranks(x), ranks(y));
}

/** Kendall's tau-b, by comparing every pair (keep the sample to a few thousand). */
export function kendall(x: ArrayLike<number>, y: ArrayLike<number>): number {
  let concordant = 0;
  let discordant = 0;
  let tiedX = 0;
  let tiedY = 0;
  for (let i = 0; i < x.length; i++) {
    for (let j = i + 1; j < x.length; j++) {
      const dx = Math.sign(x[i]! - x[j]!);
      const dy = Math.sign(y[i]! - y[j]!);
      if (dx === 0 && dy === 0) continue;
      if (dx === 0) tiedX++;
      else if (dy === 0) tiedY++;
      else if (dx === dy) concordant++;
      else discordant++;
    }
  }
  return (concordant - discordant) / Math.sqrt((concordant + discordant + tiedX) * (concordant + discordant + tiedY));
}

/** The standard normal quantile function (Acklam's rational approximation; relative error below 2e-9). */
export function normalQuantile(p: number): number {
  const [a0, a1, a2, a3, a4, a5] = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const [b0, b1, b2, b3, b4] = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const [c0, c1, c2, c3, c4, c5] = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const [d0, d1, d2, d3] = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const tail = (q: number): number => (((((c0 * q + c1) * q + c2) * q + c3) * q + c4) * q + c5) / ((((d0 * q + d1) * q + d2) * q + d3) * q + 1);
  if (p < 0.02425) return tail(Math.sqrt(-2 * Math.log(p)));
  if (p > 1 - 0.02425) return -tail(Math.sqrt(-2 * Math.log(1 - p)));
  const q = p - 0.5;
  const r = q * q;
  return ((((((a0 * r + a1) * r + a2) * r + a3) * r + a4) * r + a5) * q) / (((((b0 * r + b1) * r + b2) * r + b3) * r + b4) * r + 1);
}

/** Normal scores: the standard normal quantile of each value's rank (van der Waerden). */
export function normalScores(xs: ArrayLike<number>): Float64Array {
  const r = ranks(xs);
  const out = new Float64Array(r.length);
  for (let i = 0; i < r.length; i++) out[i] = normalQuantile((r[i]! - 0.5) / r.length);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------------

/** Days since 1970-01-01 of an ISO date. */
export function dayNumber(iso: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(`Not an ISO date: ${iso}`);
  return Math.round(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86_400_000);
}

/** The ISO date of a day number. */
export function isoDate(day: number): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}
