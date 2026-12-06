/**
 * Special functions behind the probability distributions: the error function, the normal
 * distribution function and its inverse, the log-gamma function, and the regularized
 * incomplete gamma and beta functions with their inverses.
 *
 * Everything here is plain double-precision arithmetic with no dependencies, so it runs
 * unchanged in the browser and in Node. Accuracy targets are stated per function; as a
 * rule the results are good to a relative error of about 1e-13 or better, including in
 * the far tails, which is what inverse-CDF sampling from truncated distributions needs.
 *
 * Conventions: `NaN` in gives `NaN` out, and arguments outside a function's domain give
 * `NaN` rather than throwing (parameter validation with readable messages happens one
 * level up, in `distributions.ts`).
 */

/** 2^-53, the relative rounding error of a double: the convergence target of every series here. */
const EPS = 1.1102230246251565e-16;
/** Stands in for zero in the modified Lentz algorithm, so that a division never blows up. */
const TINY = 1e-300;
/** The smallest positive normal double. */
const DBL_MIN = 2.2250738585072014e-308;
const INV_SQRT_PI = 0.5641895835477563;
const SQRT_2PI = 2.5066282746310002;
/** ln(sqrt(2π)). */
const LN_SQRT_2PI = 0.9189385332046727;
/** 1 − γ, where γ is the Euler–Mascheroni constant. */
const ONE_MINUS_EULER = 0.42278433509846713;

// ---------------------------------------------------------------------------------------
// Error function
// ---------------------------------------------------------------------------------------

// W. J. Cody, "Rational Chebyshev approximations for the error function", Math. Comp. 23
// (1969) 631–637, as coded in the SPECFUN routine CALERF. Three ranges: |x| <= 0.46875
// (erf directly), 0.46875 < |x| <= 4 and |x| > 4 (erfc, scaled by exp(x²)).
const ERF_A = [3.1611237438705656, 113.864154151050156, 377.485237685302021, 3209.37758913846947, 0.185777706184603153];
const ERF_B = [23.6012909523441209, 244.024637934444173, 1282.61652607737228, 2844.23683343917062];
const ERF_C = [
  0.564188496988670089, 8.88314979438837594, 66.1191906371416295, 298.635138197400131, 881.95222124176909,
  1712.04761263407058, 2051.07837782607147, 1230.33935479799725, 2.15311535474403846e-8,
];
const ERF_D = [
  15.7449261107098347, 117.693950891312499, 537.181101862009858, 1621.38957456669019, 3290.79923573345963,
  4362.61909014324716, 3439.36767414372164, 1230.33935480374942,
];
const ERF_P = [
  0.305326634961232344, 0.360344899949804439, 0.125781726111229246, 0.0160837851487422766, 6.58749161529837803e-4,
  0.0163153871373020978,
];
const ERF_Q = [2.56852019228982242, 1.87295284992346725, 0.527905102951428412, 0.0605183413124413191, 0.00233520497626869185];

/** erf(x) for |x| <= 0.46875. */
function erfSmall(x: number): number {
  const y = Math.abs(x);
  const ysq = y > EPS ? y * y : 0;
  let num = ERF_A[4]! * ysq;
  let den = ysq;
  for (let i = 0; i < 3; i++) {
    num = (num + ERF_A[i]!) * ysq;
    den = (den + ERF_B[i]!) * ysq;
  }
  return (x * (num + ERF_A[3]!)) / (den + ERF_B[3]!);
}

/** erfc(y) · exp(y²) for y > 0.46875: the rational part of Cody's approximation, which varies slowly. */
function erfcScaled(y: number): number {
  if (y <= 4) {
    let num = ERF_C[8]! * y;
    let den = y;
    for (let i = 0; i < 7; i++) {
      num = (num + ERF_C[i]!) * y;
      den = (den + ERF_D[i]!) * y;
    }
    return (num + ERF_C[7]!) / (den + ERF_D[7]!);
  }
  const r = 1 / (y * y);
  let num = ERF_P[5]! * r;
  let den = r;
  for (let i = 0; i < 4; i++) {
    num = (num + ERF_P[i]!) * r;
    den = (den + ERF_Q[i]!) * r;
  }
  return (INV_SQRT_PI - (r * (num + ERF_P[4]!)) / (den + ERF_Q[4]!)) / y;
}

/**
 * exp(−scale · t²) for t >= 0, where scale is 1 or ½. Squaring t first would round the
 * exponent, an error the exponential then magnifies by t²: several digits in the far tail.
 * Instead t is split into a leading part with few enough bits for its square to be exact
 * and a small remainder (the device used in Cody's CALERF and in R's pnorm).
 */
function expNegSquare(t: number, scale: number): number {
  // Beyond 64 the result has long since underflowed (and the split would not survive an infinite t).
  if (!(t < 64)) return Math.exp(-scale * t * t);
  const head = Math.trunc(t * 16) / 16;
  const del = (t - head) * (t + head);
  return Math.exp(-scale * head * head) * Math.exp(-scale * del);
}

/** Beyond this, erfc is below the smallest subnormal double. */
const ERFC_UNDERFLOW = 27.3;

/** erfc(y) for y > 0.46875. */
function erfcLarge(y: number): number {
  return y > ERFC_UNDERFLOW ? 0 : expNegSquare(y, 1) * erfcScaled(y);
}

/** The error function, erf(x) = (2/√π) ∫₀ˣ exp(−t²) dt. Relative error about 1e-16 (Cody 1969). */
export function erf(x: number): number {
  if (Number.isNaN(x)) return NaN;
  const y = Math.abs(x);
  if (y <= 0.46875) return erfSmall(x);
  const v = 0.5 - erfcLarge(y) + 0.5;
  return x < 0 ? -v : v;
}

/** The complementary error function, erfc(x) = 1 − erf(x), accurate in the upper tail (Cody 1969). */
export function erfc(x: number): number {
  if (Number.isNaN(x)) return NaN;
  const y = Math.abs(x);
  if (y <= 0.46875) return 1 - erfSmall(x);
  const r = erfcLarge(y);
  return x < 0 ? 2 - r : r;
}

// ---------------------------------------------------------------------------------------
// Standard normal distribution
// ---------------------------------------------------------------------------------------

/**
 * P(Z > t) for a standard normal Z and t >= 0: half of erfc(t / √2), with the exponential
 * taken from t itself so that the rounding of t / √2 is not magnified in the far tail.
 */
function normTail(t: number): number {
  const y = t * Math.SQRT1_2;
  if (y <= 0.46875) return 0.5 - 0.5 * erfSmall(y);
  return y > ERFC_UNDERFLOW ? 0 : 0.5 * expNegSquare(t, 0.5) * erfcScaled(y);
}

/** Φ(z) = P(Z <= z) for a standard normal Z. Keeps full relative accuracy in the lower tail. */
export function normCdf(z: number): number {
  if (Number.isNaN(z)) return NaN;
  return z <= 0 ? normTail(-z) : 1 - normTail(z);
}

/** 1 − Φ(z) = P(Z > z), with full relative accuracy in the upper tail. */
export function normSf(z: number): number {
  if (Number.isNaN(z)) return NaN;
  return z >= 0 ? normTail(z) : 1 - normTail(-z);
}

/** The standard normal density, accurate to rounding however far out. */
export function normPdf(z: number): number {
  return expNegSquare(Math.abs(z), 0.5) / SQRT_2PI;
}

// Wichura, "Algorithm AS 241: The percentage points of the normal distribution", Applied
// Statistics 37 (1988) 477–484, routine PPND16 (relative accuracy about 1e-16).
const PPND_A = [
  3.387132872796366608, 133.14166789178437745, 1971.5909503065514427, 13731.693765509461125, 45921.953931549871457,
  67265.770927008700853, 33430.575583588128105, 2509.0809287301226727,
];
const PPND_B = [
  1, 42.313330701600911252, 687.1870074920579083, 5394.1960214247511077, 21213.794301586595867, 39307.89580009271061,
  28729.085735721942674, 5226.495278852854561,
];
const PPND_C = [
  1.42343711074968357734, 4.6303378461565452959, 5.7694972214606914055, 3.64784832476320460504, 1.27045825245236838258,
  0.24178072517745061177, 0.0227238449892691845833, 7.7454501427834140764e-4,
];
const PPND_D = [
  1, 2.05319162663775882187, 1.6763848301838038494, 0.68976733498510000455, 0.14810397642748007459,
  0.0151986665636164571966, 5.475938084995344946e-4, 1.05075007164441684324e-9,
];
const PPND_E = [
  6.6579046435011037772, 5.4637849111641143699, 1.7848265399172913358, 0.29656057182850489123, 0.026532189526576123093,
  0.0012426609473880784386, 2.71155556874348757815e-5, 2.01033439929228813265e-7,
];
const PPND_F = [
  1, 0.59983220655588793769, 0.13692988092273580531, 0.0148753612908506148525, 7.868691311456132591e-4,
  1.8463183175100546818e-5, 1.4215117583164458887e-7, 2.04426310338993978564e-15,
];

/** Evaluate a degree-7 polynomial with coefficients in ascending order. */
function poly7(c: readonly number[], r: number): number {
  return ((((((c[7]! * r + c[6]!) * r + c[5]!) * r + c[4]!) * r + c[3]!) * r + c[2]!) * r + c[1]!) * r + c[0]!;
}

/**
 * Φ⁻¹(p): the standard normal quantile. Returns −Infinity at 0 and +Infinity at 1.
 * For an upper-tail probability q, use `-normQuantile(q)`, which keeps full accuracy
 * where `normQuantile(1 - q)` cannot.
 */
export function normQuantile(p: number): number {
  if (!(p >= 0 && p <= 1)) return NaN;
  if (p === 0) return -Infinity;
  if (p === 1) return Infinity;
  const q = p - 0.5;
  if (Math.abs(q) <= 0.425) {
    const r = 0.180625 - q * q;
    return (q * poly7(PPND_A, r)) / poly7(PPND_B, r);
  }
  let r = Math.sqrt(-Math.log(q < 0 ? p : 1 - p));
  let value: number;
  if (r <= 5) {
    r -= 1.6;
    value = poly7(PPND_C, r) / poly7(PPND_D, r);
  } else {
    r -= 5;
    value = poly7(PPND_E, r) / poly7(PPND_F, r);
  }
  return q < 0 ? -value : value;
}

// ---------------------------------------------------------------------------------------
// Logistic helpers
// ---------------------------------------------------------------------------------------

/** The logistic function 1 / (1 + exp(−x)), without overflow at either end. */
export function expit(x: number): number {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

/** The log-odds ln(p / (1 − p)); −Infinity at 0, +Infinity at 1. */
export function logit(p: number): number {
  if (!(p >= 0 && p <= 1)) return NaN;
  // Near one half the two logarithms nearly cancel; 2p − 1 is exact there.
  if (p >= 0.25 && p <= 0.75) return Math.log1p((2 * p - 1) / (1 - p));
  return Math.log(p) - Math.log1p(-p);
}

// ---------------------------------------------------------------------------------------
// Log-gamma
// ---------------------------------------------------------------------------------------

/**
 * (ζ(k) − 1) / k for k = 2 … 31: the coefficients of
 *   ln Γ(2 + z) = z (1 − γ) + Σ_{k>=2} (ζ(k) − 1) (−z)^k / k,   |z| < 2,
 * which converges like (z/2)^k (Abramowitz & Stegun 6.1.33, rearranged).
 */
const LGAMMA2_SERIES = [
  3.22467033424113203e-1, 6.7352301053198102e-2, 2.05808084277845464e-2, 7.38555102867398568e-3, 2.89051033074152336e-3,
  1.19275391170326102e-3, 5.0966952474304245e-4, 2.23154758453579386e-4, 9.9457512781808531e-5, 4.4926236738133142e-5,
  2.05072127756706911e-5, 9.43948827526839672e-6, 4.37486678990748817e-6, 2.03921575380136619e-6, 9.55141213040741935e-7,
  4.49246919876456619e-7, 2.12071848055546646e-7, 1.00432248239680991e-7, 4.7698101693639804e-8, 2.27110946089431635e-8,
  1.08386592148969546e-8, 5.18347504197004664e-9, 2.48367454380247848e-9, 1.19214014058609115e-9, 5.73136724167886225e-10,
  2.75952288512423336e-10, 1.33047643742444888e-10, 6.4229645638380996e-11, 3.10442477473222756e-11, 1.50213840807541417e-11,
];

/** Coefficients B₂ₖ / (2k (2k − 1)) of the Stirling series for ln Γ. */
const STIRLING = [1 / 12, -1 / 360, 1 / 1260, -1 / 1680, 1 / 1188, -691 / 360360, 1 / 156];

/** ln Γ(2 + z) for |z| <= 0.5, by the zeta series. Exactly zero at z = 0. */
function logGamma2p(z: number): number {
  const w = -z;
  let s = 0;
  for (let i = LGAMMA2_SERIES.length - 1; i >= 0; i--) s = s * w + LGAMMA2_SERIES[i]!;
  return z * ONE_MINUS_EULER + s * w * w;
}

/** The Stirling correction 1/(12x) − 1/(360x³) + … , accurate to full precision for x >= 12. */
function stirlingSeries(x: number): number {
  const r = 1 / (x * x);
  return (
    (STIRLING[0]! +
      r * (STIRLING[1]! + r * (STIRLING[2]! + r * (STIRLING[3]! + r * (STIRLING[4]! + r * (STIRLING[5]! + r * STIRLING[6]!)))))) /
    x
  );
}

/**
 * ln |Γ(x)|. Positive arguments use the zeta series on [0, 2.5] (so the zeros at 1 and 2
 * keep full relative accuracy), the Stirling series from 12 upwards, and in between the
 * recurrence Γ(x) = (x − 1) Γ(x − 1) down into the series interval, which only ever adds
 * terms of the same sign. Negative non-integers use the reflection formula; the poles at
 * 0, −1, −2, … return +Infinity. Relative error about 4e-15 or better.
 */
export function logGamma(x: number): number {
  if (Number.isNaN(x)) return NaN;
  if (x <= 0) {
    if (x === Math.floor(x)) return Infinity;
    const t = x - Math.round(x);
    return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * t))) - logGamma(1 - x);
  }
  if (x < 0.5) return logGamma2p(x) - Math.log1p(x) - Math.log(x);
  if (x <= 1.5) return logGamma2p(x - 1) - Math.log1p(x - 1);
  if (x <= 2.5) return logGamma2p(x - 2);
  if (x < 12) {
    // Γ(x) = (x − 1)(x − 2) … (x − k) Γ(x − k), with x − k in [1.5, 2.5].
    const k = Math.round(x - 2);
    let product = 1;
    for (let i = 1; i <= k; i++) product *= x - i;
    return logGamma2p(x - k - 2) + Math.log(product);
  }
  if (x === Infinity) return Infinity;
  return (x - 0.5) * Math.log(x) - x + LN_SQRT_2PI + stirlingSeries(x);
}

/** ln Γ(1 + z), accurate for small |z| where forming 1 + z would lose digits. Needs z > −1. */
export function logGamma1p(z: number): number {
  if (Math.abs(z) <= 0.5) return logGamma2p(z) - Math.log1p(z);
  return logGamma(1 + z);
}

// ---------------------------------------------------------------------------------------
// Saddle-point building blocks
// ---------------------------------------------------------------------------------------
//
// C. Loader, "Fast and accurate computation of binomial probabilities" (2000). Writing
// probabilities as exp(−Stirling error − deviance) keeps full relative accuracy for
// parameters in the millions, where the textbook exp(ln Γ(…) − ln Γ(…) − …) loses most of
// its digits to cancellation.

/**
 * The Stirling error (see {@link stirlingError}) at n = 0.5, 1, 1.5, …, 11.5, to full
 * precision. Below 12 the defining formula subtracts numbers hundreds of times larger than
 * the result, and whole-number counts are exactly where probabilities are wanted most
 * often, so these are tabulated (as in R's stirlerr).
 */
const STIRLING_ERROR_HALVES = [
  0.15342640972002736, 0.081061466795327261, 0.054814121051917651, 0.041340695955409297, 0.033162873519936291,
  0.027677925684998338, 0.023746163656297496, 0.020790672103765093, 0.018488450532673187, 0.016644691189821193,
  0.015134973221917378, 0.013876128823070748, 0.012810465242920227, 0.01189670994589177, 0.011104559758206917,
  0.010411265261972096, 0.0097994161261588039, 0.0092554621827127329, 0.0087687001341393862, 0.0083305634333628708,
  0.0079341145643140199, 0.0075736754879518406, 0.007244554301320383,
];

/** The error of Stirling's formula: ln Γ(n + 1) − [(n + ½) ln n − n + ln √(2π)], for n > 0. */
export function stirlingError(n: number): number {
  if (n >= 12) return stirlingSeries(n);
  const twice = n + n;
  if (twice >= 1 && twice === Math.floor(twice)) return STIRLING_ERROR_HALVES[twice - 1]!;
  return logGamma1p(n) - (n + 0.5) * Math.log(n) + n - LN_SQRT_2PI;
}

/**
 * The deviance term x ln(x / m) + m − x, without cancellation when x and m are close
 * (Loader's `bd0`, with the series used whenever x / m lies between 1/3 and 3).
 */
export function deviance(x: number, m: number): number {
  if (x === 0) return m;
  if (Math.abs(x - m) < 0.5 * (x + m)) {
    let v = (x - m) / (x + m);
    let s = (x - m) * v;
    if (Math.abs(s) < DBL_MIN) return s;
    let ej = 2 * x * v;
    v *= v;
    for (let j = 1; j < 1000; j++) {
      ej *= v;
      const next = s + ej / (2 * j + 1);
      if (next === s) return next;
      s = next;
    }
    return s;
  }
  const ratio = x / m;
  const logRatio = ratio > 0 && ratio < Infinity ? Math.log(ratio) : Math.log(x) - Math.log(m);
  return x * logRatio + m - x;
}

/**
 * exp(−m) m^x / Γ(x + 1) for real x >= 0 and m >= 0: the Poisson probability of x under
 * mean m, extended to non-integer x.
 */
export function poissonMass(x: number, m: number): number {
  if (Number.isNaN(x) || Number.isNaN(m) || m < 0) return NaN;
  if (x < 0 || x === Infinity || m === Infinity) return 0;
  if (m === 0) return x === 0 ? 1 : 0;
  if (x <= m * DBL_MIN) return Math.exp(-m);
  if (m < x * DBL_MIN) return Math.exp(-m + x * Math.log(m) - logGamma1p(x));
  return Math.exp(-stirlingError(x) - deviance(x, m)) / Math.sqrt(2 * Math.PI * x);
}

/**
 * Γ(n + 1) / (Γ(x + 1) Γ(n − x + 1)) · p^x q^(n − x) for real 0 <= x <= n and q = 1 − p:
 * the binomial probability, extended to non-integer x and n.
 */
export function binomialMass(x: number, n: number, p: number, q: number): number {
  if (Number.isNaN(x) || Number.isNaN(n) || Number.isNaN(p) || Number.isNaN(q)) return NaN;
  if (x < 0 || x > n) return 0;
  if (p === 0) return x === 0 ? 1 : 0;
  if (q === 0) return x === n ? 1 : 0;
  if (x === 0) {
    if (n === 0) return 1;
    return Math.exp(p < 0.1 ? -deviance(n, n * q) - n * p : n * Math.log(q));
  }
  if (x === n) return Math.exp(q < 0.1 ? -deviance(n, n * p) - n * q : n * Math.log(p));
  const lc = stirlingError(n) - stirlingError(x) - stirlingError(n - x) - deviance(x, n * p) - deviance(n - x, n * q);
  return Math.exp(lc) * Math.sqrt(n / (2 * Math.PI * x * (n - x)));
}

// ---------------------------------------------------------------------------------------
// Incomplete gamma function
// ---------------------------------------------------------------------------------------

/**
 * A safety net against endless loops. The series and continued fractions below need on
 * the order of 10·sqrt(a) terms in the worst case (argument near the mean), so this
 * covers shape parameters up to about 1e12.
 */
const MAX_ITERATIONS = 20_000_000;

/** P(a, x) by its power series; converges quickly for x < a + 1. */
function gammaSeries(a: number, x: number): number {
  let term = 1;
  let sum = 1;
  let denom = a;
  for (let n = 0; n < MAX_ITERATIONS; n++) {
    denom += 1;
    term *= x / denom;
    sum += term;
    if (term <= sum * EPS) break;
  }
  return poissonMass(a, x) * sum;
}

/** Q(a, x) by Legendre's continued fraction (modified Lentz method); converges quickly for x >= a + 1. */
function gammaFraction(a: number, x: number): number {
  let b = x + 1 - a;
  let c = 1 / TINY;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < MAX_ITERATIONS; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < TINY) d = TINY;
    c = b + an / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) <= 2 * EPS) break;
  }
  return a * poissonMass(a, x) * h;
}

/**
 * The regularized lower incomplete gamma function P(a, x) = γ(a, x) / Γ(a), for a > 0 and
 * x >= 0. Small values (the lower tail) keep their relative accuracy: about 1e-13, checked
 * against 90-digit references down to probabilities of 1e-290.
 */
export function gammaP(a: number, x: number): number {
  if (!(a > 0 && a < Infinity) || !(x >= 0)) return NaN;
  if (x === 0) return 0;
  if (x === Infinity) return 1;
  if (x < a + 1) return Math.min(1, gammaSeries(a, x));
  return Math.max(0, 1 - gammaFraction(a, x));
}

/**
 * The regularized upper incomplete gamma function Q(a, x) = 1 − P(a, x). Small values
 * (the upper tail) keep their relative accuracy, with one exception: for x < a + 1 the
 * result is the complement of the series for P, so when a is far below 1 (where Q is
 * small even there) it is only good to an absolute 1e-16.
 */
export function gammaQ(a: number, x: number): number {
  if (!(a > 0 && a < Infinity) || !(x >= 0)) return NaN;
  if (x === 0) return 1;
  if (x === Infinity) return 0;
  if (x < a + 1) return Math.max(0, 1 - gammaSeries(a, x));
  return Math.min(1, gammaFraction(a, x));
}

/**
 * The inverse functions stop when a Newton step changes the answer by less than this
 * fraction. Convergence is quadratic, so the error left after such a step is of the order
 * of the square of this number: far below rounding error.
 */
const NEWTON_TOLERANCE = 1e-10;

/** A starting value for the inverse incomplete gamma function. */
function gammaGuess(a: number, p: number, q: number, lower: boolean): number {
  if (a > 1) {
    // Wilson–Hilferty: the cube root of a gamma variable is nearly normal.
    const z = lower ? normQuantile(p) : -normQuantile(q);
    const w = 1 - 1 / (9 * a) + z / (3 * Math.sqrt(a));
    if (w > 0.1) return a * w * w * w;
    // Far lower tail: P(a, x) ≈ x^a / Γ(a + 1).
    return Math.exp((Math.log(p) + logGamma1p(a)) / a);
  }
  // Numerical Recipes (3rd ed., §6.2.1) starting values for a <= 1.
  const t = 1 - a * (0.253 + a * 0.12);
  if (p < t) return Math.pow(p / t, 1 / a);
  return 1 - Math.log(q / (1 - t));
}

/**
 * Solve P(a, x) = p — equivalently Q(a, x) = q — for x. Both tail probabilities are
 * passed (p + q = 1) so that the smaller one carries the precision.
 *
 * Newton's method on the logarithm of the smaller tail: in ln x for the lower tail
 * (where P behaves like a power of x) and in x for the upper tail (where Q decays
 * exponentially). In those coordinates the function is close to linear, so three or four
 * steps reach full precision; a bracket with bisection guards the rare bad step.
 */
export function gammaInverse(a: number, p: number, q: number): number {
  if (!(a > 0 && a < Infinity) || !(p >= 0 && q >= 0)) return NaN;
  if (p === 0) return 0;
  if (q === 0) return Infinity;
  const lower = p <= q;
  const target = lower ? p : q;
  let x = gammaGuess(a, p, q, lower);
  // The guess underflows only when the answer itself is below the smallest double.
  if (!(x > 0)) return 0;
  let lo = 0;
  let hi = Infinity;
  for (let iter = 0; iter < 200; iter++) {
    const tail = lower ? gammaP(a, x) : gammaQ(a, x);
    if (tail === target) return x;
    if (lower ? tail > target : tail < target) hi = x;
    else lo = x;
    const density = (a * poissonMass(a, x)) / x;
    const step = (Math.log(tail / target) * tail) / density;
    let next = lower ? x * Math.exp(-step / x) : x + step;
    if (next >= lo && next <= hi) {
      // Newton converges quadratically here, so a step this small leaves an error far below rounding.
      if (Math.abs(next - x) <= NEWTON_TOLERANCE * next) return next;
    } else {
      if (hi === Infinity) next = 2 * lo;
      else if (lo > 0) next = Math.sqrt(lo) * Math.sqrt(hi);
      else next = Math.min(hi / 10, hi * hi);
      if (!(next > 0)) return 0;
      if (next === lo || next === hi) return next;
    }
    x = next;
  }
  return x;
}

/** The x with P(a, x) = p: the inverse of the regularized lower incomplete gamma function. */
export function gammaPInv(a: number, p: number): number {
  if (!(p >= 0 && p <= 1)) return NaN;
  return gammaInverse(a, p, 1 - p);
}

/** The x with Q(a, x) = q; unlike `gammaPInv(a, 1 - q)` it stays accurate for tiny q. */
export function gammaQInv(a: number, q: number): number {
  if (!(q >= 0 && q <= 1)) return NaN;
  return gammaInverse(a, 1 - q, q);
}

// ---------------------------------------------------------------------------------------
// Incomplete beta function
// ---------------------------------------------------------------------------------------

/** x^a y^b / B(a, b) with y = 1 − x, by the saddle-point expansion. Needs a, b > 0 and x, y in (0, 1). */
export function betaPower(a: number, b: number, x: number, y: number): number {
  const n = a + b;
  // So close to an end that n·x would be a subnormal number with few digits left: take the
  // logarithm of x itself. (The result is non-zero there only when the exponent is tiny.)
  if (n * x < DBL_MIN) return Math.exp(a * Math.log(x) + b * Math.log1p(-x) - logBeta(a, b));
  if (n * y < DBL_MIN) return Math.exp(b * Math.log(y) + a * Math.log1p(-y) - logBeta(a, b));
  const lc = stirlingError(n) - stirlingError(a) - stirlingError(b) - deviance(a, n * x) - deviance(b, n * y);
  return Math.exp(lc) * Math.sqrt((a * b) / (2 * Math.PI * n));
}

/**
 * The continued fraction of the incomplete beta function in the form of DiDonato & Morris
 * ("Algorithm 708: Significant digit computation of the incomplete beta function ratios",
 * ACM Trans. Math. Software 18 (1992), routine BFRAC), evaluated by the modified Lentz
 * method. It returns K in
 *   I_x(a, b) = K · x^a y^b / B(a, b),   K = 1 / (β₁ + α₂ / (β₂ + α₃ / (β₃ + …))),
 * and converges quickly for x < (a + 1) / (a + b + 2).
 *
 * This is the even part of the textbook fraction (two of its terms per step) with the
 * cancellations worked out by hand: they collapse into λ = a − (a + b) x = (a + b) y − b,
 * which is taken from whichever of x and y is small. That keeps full accuracy when x is
 * within rounding distance of 1 while a is large, as for a t distribution with a huge
 * number of degrees of freedom, where the textbook form loses several digits.
 */
function betaFraction(a: number, b: number, x: number, y: number): number {
  const lambda = x <= y ? a - (a + b) * x : (a + b) * y - b;
  let f = (a * (1 + lambda)) / (a + 1);
  if (Math.abs(f) < TINY) f = TINY;
  let c = f;
  let d = 0;
  for (let n = 1; n < MAX_ITERATIONS; n++) {
    const s = a + 2 * n - 1;
    const w = n * (b - n) * x;
    const alpha = ((a + n - 1) / s) * ((a + b + n - 1) / s) * w * x;
    const beta = n + w / s + ((a + n) / (s + 2)) * (1 + lambda + n * (1 + y));
    d = beta + alpha * d;
    if (Math.abs(d) < TINY) d = TINY;
    c = beta + alpha / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const delta = c * d;
    f *= delta;
    if (Math.abs(delta - 1) <= 2 * EPS) break;
  }
  return 1 / f;
}

/**
 * The regularized incomplete beta function I_x(a, b) (`upper = false`) or its complement
 * 1 − I_x(a, b) (`upper = true`), given both x and y = 1 − x. Passing y separately lets a
 * caller that knows it exactly (for instance as t² / (ν + t²)) keep full precision when x
 * is within rounding distance of 1.
 *
 * The tail on the far side of the mean from x is computed directly and keeps its relative
 * accuracy (about 1e-13, checked against 90-digit references down to probabilities of
 * 1e-290); the other tail is its complement. The direct tail is the small one except when
 * a shape parameter is far below 1, so a tiny tail of such a distribution is only good to
 * an absolute 1e-16.
 */
export function betaTail(a: number, b: number, x: number, y: number, upper: boolean): number {
  if (!(a > 0 && a < Infinity) || !(b > 0 && b < Infinity) || Number.isNaN(x) || Number.isNaN(y)) return NaN;
  if (x <= 0) return upper ? 1 : 0;
  if (y <= 0) return upper ? 0 : 1;
  // The fraction converges on the side of the mean where the tail is the small one.
  const isUpper = !(x < (a + 1) / (a + b + 2));
  const power = betaPower(a, b, x, y);
  let value = 0;
  if (power > 0) {
    value = power * (isUpper ? betaFraction(b, a, y, x) : betaFraction(a, b, x, y));
    if (value > 1) value = 1;
  }
  return isUpper === upper ? value : 1 - value;
}

/** The regularized incomplete beta function I_x(a, b), for a, b > 0 and 0 <= x <= 1. */
export function betaInc(a: number, b: number, x: number): number {
  return betaTail(a, b, x, 1 - x, false);
}

/** 1 − I_x(a, b), accurate when it is small. */
export function betaIncUpper(a: number, b: number, x: number): number {
  return betaTail(a, b, x, 1 - x, true);
}

/** ln B(a, b) = ln Γ(a) + ln Γ(b) − ln Γ(a + b), without cancellation for large arguments. */
export function logBeta(a: number, b: number): number {
  if (!(a > 0) || !(b > 0)) return NaN;
  const n = a + b;
  if (n < 30) return logGamma(a) + logGamma(b) - logGamma(n);
  const small = Math.min(a, b);
  const large = Math.max(a, b);
  // ln(large / n) = log1p(−small / n) stays accurate when small << large.
  return (
    (small - 0.5) * Math.log(small / n) +
    (large - 0.5) * Math.log1p(-small / n) -
    0.5 * Math.log(n) +
    LN_SQRT_2PI +
    stirlingError(a) +
    stirlingError(b) -
    stirlingError(n)
  );
}

/** ln of the binomial coefficient "n choose k", for real 0 <= k <= n. */
export function logChoose(n: number, k: number): number {
  if (Number.isNaN(n) || Number.isNaN(k)) return NaN;
  if (k < 0 || k > n) return -Infinity;
  if (k === 0 || k === n) return 0;
  return -Math.log(n + 1) - logBeta(n - k + 1, k + 1);
}

/** A starting value for the inverse incomplete beta function (after AS 109 and Numerical Recipes §6.4). */
function betaGuess(a: number, b: number, p: number, q: number): number {
  if (a >= 1 && b >= 1) {
    const z = p <= q ? -normQuantile(p) : normQuantile(q);
    const al = (z * z - 3) / 6;
    const h = 2 / (1 / (2 * a - 1) + 1 / (2 * b - 1));
    const w = (z * Math.sqrt(al + h)) / h - (1 / (2 * b - 1) - 1 / (2 * a - 1)) * (al + 5 / 6 - 2 / (3 * h));
    return a / (a + b * Math.exp(2 * w));
  }
  const lna = Math.log(a / (a + b));
  const lnb = Math.log(b / (a + b));
  const t = Math.exp(a * lna) / a;
  const u = Math.exp(b * lnb) / b;
  const w = t + u;
  if (p < t / w) return Math.pow(a * w * p, 1 / a);
  return 1 - Math.pow(b * w * q, 1 / b);
}

/**
 * Solve I_x(a, b) = p for an x known to lie in (0, 1/2], with q = 1 − p. Same scheme as
 * `gammaInverse`: Newton on the log of the smaller tail, in ln x for the lower tail.
 */
function betaSolveLowerHalf(a: number, b: number, p: number, q: number): number {
  const lower = p <= q;
  const target = lower ? p : q;
  let x = betaGuess(a, b, p, q);
  if (!(x > 0 && x < 0.5)) x = x >= 0.5 ? 0.4 : Math.exp((Math.log(p) + Math.log(a) + logBeta(a, b)) / a);
  if (!(x > 0)) return 0;
  if (x >= 0.5) x = 0.4;
  let lo = 0;
  let hi = 0.5;
  for (let iter = 0; iter < 200; iter++) {
    const y = 1 - x;
    const tail = betaTail(a, b, x, y, !lower);
    if (tail === target) return x;
    if (lower ? tail > target : tail < target) hi = x;
    else lo = x;
    const density = betaPower(a, b, x, y) / (x * y);
    const step = (Math.log(tail / target) * tail) / density;
    let next = lower ? x * Math.exp(-step / x) : x + step;
    if (next >= lo && next <= hi) {
      if (Math.abs(next - x) <= NEWTON_TOLERANCE * next) return next;
    } else {
      next = lo > 0 ? Math.sqrt(lo) * Math.sqrt(hi) : Math.min(hi / 10, hi * hi);
      if (!(next > 0)) return 0;
      if (next === lo || next === hi) return next;
    }
    x = next;
  }
  return x;
}

/**
 * Solve I_x(a, b) = p — equivalently 1 − I_x(a, b) = q — and return both x and y = 1 − x,
 * so that a solution within rounding distance of either end keeps its precision.
 */
export function betaInverse(a: number, b: number, p: number, q: number): [x: number, y: number] {
  if (!(a > 0 && a < Infinity) || !(b > 0 && b < Infinity) || !(p >= 0 && q >= 0)) return [NaN, NaN];
  if (p === 0) return [0, 1];
  if (q === 0) return [1, 0];
  // Solve on whichever side of one half the answer lies, so that the unknown is the small
  // one of x and y. The side is decided by the smaller tail, which is the precise one.
  const inLowerHalf = p <= q ? p <= betaTail(a, b, 0.5, 0.5, false) : q >= betaTail(a, b, 0.5, 0.5, true);
  if (inLowerHalf) {
    const x = betaSolveLowerHalf(a, b, p, q);
    return [x, 1 - x];
  }
  const y = betaSolveLowerHalf(b, a, q, p);
  return [1 - y, y];
}

/** The x with I_x(a, b) = p: the inverse of the regularized incomplete beta function. */
export function betaIncInv(a: number, b: number, p: number): number {
  if (!(p >= 0 && p <= 1)) return NaN;
  return betaInverse(a, b, p, 1 - p)[0];
}
