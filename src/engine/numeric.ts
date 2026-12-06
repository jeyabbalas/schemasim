/**
 * Drawing numbers from a distribution restricted to a set.
 *
 * Every numeric value is produced by inverse-CDF sampling from a distribution truncated to
 * the numbers the schema (and any rule in force) allows. One uniform number goes in, one value
 * comes out, and the mapping is monotone — which is what lets a Gaussian copula induce rank
 * correlation between variables, and what makes "restrict, then renormalise" exact.
 */
import type { NumPiece, NumSet } from '../schema/numset.js';
import { discreteUniform, truncate, truncateRounded, uniform, type Distribution, type Truncated } from '../stats/distributions.js';

export interface NumberFormat {
  /** Decimal places kept for non-integer values. */
  decimals: number;
  /** Grid the values must lie on (`multipleOf`), if any. */
  step?: number;
}

/** Sets with at most this many members are sampled by listing them. */
export const ENUMERATION_LIMIT = 4096;

function decimalsOf(step: number): number {
  const text = String(step);
  if (text.includes('e-')) return Number(text.split('e-')[1]);
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : text.length - dot - 1;
}

function roundTo(x: number, decimals: number): number {
  if (decimals >= 15) return x;
  const scale = 10 ** decimals;
  const rounded = Math.round(x * scale) / scale;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Is x inside the piece? */
export function pieceHas(piece: NumPiece, x: number): boolean {
  if (x < piece.lo || x > piece.hi) return false;
  if ((piece.loOpen && x === piece.lo) || (piece.hiOpen && x === piece.hi)) return false;
  if (piece.kind === 'int') return Number.isInteger(x);
  if (piece.kind === 'nonint') return !Number.isInteger(x);
  return true;
}

/** Round a raw draw to the output precision without leaving the piece. */
function settle(x: number, piece: NumPiece, format: NumberFormat): number {
  const step = format.step ?? 10 ** -format.decimals;
  const places = format.step !== undefined ? decimalsOf(format.step) : format.decimals;
  const snap = (v: number): number => roundTo(Math.round(v / step) * step, Math.max(places, 0));
  let value = snap(x);
  if (pieceHas(piece, value)) return value;
  // Rounding crossed a bound (or hit an excluded integer): move one grid step back inside.
  for (const direction of value <= piece.lo || (piece.kind === 'nonint' && value < x) ? [1, -1] : [-1, 1]) {
    for (let k = 1; k <= 2; k++) {
      const candidate = snap(value + direction * k * step);
      if (pieceHas(piece, candidate)) return candidate;
    }
  }
  // The piece is narrower than the grid: keep the unrounded value if it is a member.
  value = x;
  if (pieceHas(piece, value)) return value;
  if (piece.lo === piece.hi) return piece.lo;
  const lo = Number.isFinite(piece.lo) ? piece.lo : piece.hi - 1;
  const hi = Number.isFinite(piece.hi) ? piece.hi : piece.lo + 1;
  return lo + (hi - lo) / 2;
}

interface Part {
  piece: NumPiece;
  /** Cumulative mass up to and including this part. */
  upper: number;
  mass: number;
  truncated: Truncated;
  /** Values come out of `truncated` as integers (or on the step grid) and need no rounding. */
  integral: boolean;
}

/** Is x a multiple of the step (within floating-point error)? */
function onGrid(x: number, step: number): boolean {
  const steps = x / step;
  return Math.abs(steps - Math.round(steps)) <= 1e-9 * Math.max(1, Math.abs(steps));
}

/**
 * A uniform distribution on a stepped variable: the multiples `k0 * step` to `k1 * step` are
 * equally likely, the two ends included. `share` is the probability the unrestricted
 * distribution gives to them. No search is involved, so the count may exceed 2^53.
 */
function evenSteps(k0: number, k1: number, step: number, share: number): Truncated {
  const count = k1 - k0 + 1;
  const places = Number.isInteger(step) ? 0 : decimalsOf(step);
  return {
    mass: share,
    quantile: (u) => {
      const k = k0 + Math.min(Math.floor(u * count), count - 1);
      return places > 0 ? roundTo(k * step, places) : k * step;
    },
    cdf: (x) => Math.min(1, Math.max(0, (Math.floor(x / step + 1e-9) - k0 + 1) / count)),
  };
}

/**
 * The first and last multiple of `step` in [lo, hi] (as multipliers), and how many multiples the
 * interval [min, max] of the distribution holds; undefined when [lo, hi] holds none.
 */
function stepRange(lo: number, hi: number, loOpen: boolean, hiOpen: boolean, step: number, min: number, max: number): [number, number, number] | undefined {
  const first = Math.ceil(min / step - 1e-9);
  const last = Math.floor(max / step + 1e-9);
  let k0 = Math.max(first, Math.ceil(lo / step - 1e-9));
  let k1 = Math.min(last, Math.floor(hi / step + 1e-9));
  if (loOpen && onGrid(lo, step) && k0 === Math.round(lo / step)) k0++;
  if (hiOpen && onGrid(hi, step) && k1 === Math.round(hi / step)) k1--;
  return k0 <= k1 ? [k0, k1, last - first + 1] : undefined;
}

/** Inclusive integer bounds of the integers inside a piece. */
function integerBounds(piece: NumPiece): [number, number] {
  if (piece.kind === 'int') return [piece.lo, piece.hi];
  let lo = Math.ceil(piece.lo);
  let hi = Math.floor(piece.hi);
  if (piece.loOpen && lo === piece.lo) lo++;
  if (piece.hiOpen && hi === piece.hi) hi--;
  return [lo, hi];
}

/** A distribution restricted to a set of numbers. */
export class NumberSampler {
  /** Probability the unrestricted distribution gives to the set. Zero means: use another strategy. */
  readonly mass: number;
  private readonly parts: Part[] = [];

  constructor(
    set: NumSet,
    dist: Distribution,
    private readonly format: NumberFormat,
  ) {
    let total = 0;
    const step = format.step;
    // A uniform distribution on a stepped variable (whole numbers, or multiples of a step) is
    // uniform over the steps, the two ends included. Other families are rounded to the steps.
    const even = dist.name === 'uniform' || dist.name === 'discreteUniform';
    for (const piece of set.pieces()) {
      let truncated: Truncated | undefined;
      let integral = false;
      if (piece.kind === 'int' || (dist.discrete && piece.kind === 'real')) {
        let [lo, hi] = integerBounds(piece);
        const whole = step !== undefined && Number.isInteger(step) && step > 1 ? step : 1;
        if (whole > 1) {
          // Only multiples of the step: sample the multiplier instead.
          lo = Math.ceil(lo / whole) * whole;
          hi = Math.floor(hi / whole) * whole;
        }
        if (lo > hi) continue;
        if (even) {
          const range = stepRange(lo, hi, false, false, whole, dist.min, dist.max);
          if (!range) continue;
          truncated = evenSteps(range[0], range[1], whole, (range[1] - range[0] + 1) / range[2]);
        } else {
          truncated = dist.discrete ? truncate(dist, lo, hi) : truncateRounded(dist, lo, hi);
        }
        integral = true;
      } else if (piece.kind === 'point' || dist.discrete) {
        continue; // a single non-integer value carries no mass under a continuous or integer distribution
      } else if (even && step !== undefined && piece.kind === 'real') {
        const range = stepRange(piece.lo, piece.hi, piece.loOpen, piece.hiOpen, step, dist.min, dist.max);
        if (!range) continue;
        truncated = evenSteps(range[0], range[1], step, (range[1] - range[0] + 1) / range[2]);
        integral = true;
      } else {
        truncated = truncate(dist, piece.lo, piece.hi);
      }
      const mass = truncated.mass;
      if (!(mass > 0)) continue;
      total += mass;
      this.parts.push({ piece, upper: total, mass, truncated, integral });
    }
    this.mass = total;
  }

  /** The value at quantile `u` (0 ≤ u < 1) of the restricted distribution. Requires `mass > 0`. */
  quantile(u: number): number {
    const parts = this.parts;
    const target = u * this.mass;
    let index = 0;
    if (parts.length > 1) {
      let lo = 0;
      let hi = parts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (parts[mid]!.upper > target) hi = mid;
        else lo = mid + 1;
      }
      index = lo;
    }
    const part = parts[index]!;
    const within = Math.min(Math.max((target - (part.upper - part.mass)) / part.mass, 0), 1 - 1e-16);
    const raw = part.truncated.quantile(within);
    if (part.integral) {
      const step = this.format.step;
      if (step !== undefined && Number.isInteger(step) && step > 1) {
        const snapped = Math.round(raw / step) * step;
        const [lo, hi] = integerBounds(part.piece);
        return Math.min(Math.max(snapped, Math.ceil(lo / step) * step), Math.floor(hi / step) * step);
      }
      return raw;
    }
    return settle(raw, part.piece, this.format);
  }

  /** Share of the restricted distribution that lies at or below x (for reports). */
  cdf(x: number): number {
    let below = 0;
    for (const part of this.parts) {
      if (x >= part.piece.hi) below += part.mass;
      else if (x >= part.piece.lo) below += part.mass * part.truncated.cdf(x);
    }
    return this.mass > 0 ? below / this.mass : 0;
  }
}

/** Uniform choice among the members of a small finite set. */
export class FiniteNumberSampler {
  readonly members: number[];

  /** With a `step` (`multipleOf`), only the members that are multiples of it are listed. */
  constructor(set: NumSet, step?: number) {
    const members: number[] = [];
    for (const piece of set.pieces()) {
      if (piece.kind === 'point') {
        if (step === undefined || onGrid(piece.lo, step)) members.push(piece.lo);
      } else if (piece.kind === 'int') {
        const stride = step !== undefined && Number.isInteger(step) && step > 1 ? step : 1;
        for (let x = Math.ceil(piece.lo / stride) * stride; x <= piece.hi; x += stride) {
          if (step === undefined || stride > 1 || onGrid(x, step)) members.push(x);
        }
      }
    }
    this.members = members;
  }

  get mass(): number {
    return this.members.length > 0 ? 1 : 0;
  }

  quantile(u: number): number {
    return this.members[Math.min(Math.floor(u * this.members.length), this.members.length - 1)]!;
  }
}

export interface RangeHint {
  /** A plausible range suggested by the variable's unit or title. */
  range?: readonly [number, number];
  /** Width to assume when only one bound is known. */
  span?: number;
}

/**
 * A bounded interval to sample from when the schema leaves a side open. Stays inside the set's
 * own bounds, prefers the hinted range where the two overlap, and otherwise assumes `span`
 * (default 100) from the known bound — or 0…100 when nothing at all is known.
 */
export function boundedHull(set: NumSet, hint: RangeHint = {}): [number, number] {
  const [lo, hi] = set.hull;
  if (Number.isFinite(lo) && Number.isFinite(hi)) return [lo, hi];
  const span = hint.span ?? 100;
  const range = hint.range;
  if (range) {
    const a = Math.max(lo, range[0]);
    const b = Math.min(hi, range[1]);
    if (a < b) return [a, b];
  }
  if (Number.isFinite(lo)) return [lo, lo + span];
  if (Number.isFinite(hi)) return [hi - span, hi];
  return [0, span];
}

export type AnyNumberSampler = NumberSampler | FiniteNumberSampler;

/**
 * The default way to draw from a set: every member equally likely. Small finite sets are
 * listed; otherwise a uniform distribution over a bounded hull is used (integers when the set
 * holds only integers).
 */
export function uniformSampler(set: NumSet, format: NumberFormat, hint: RangeHint = {}): AnyNumberSampler {
  if (set.size <= ENUMERATION_LIMIT) return new FiniteNumberSampler(set, format.step);
  const [lo, hi] = boundedHull(set, hint);
  const integers = set.integersOnly;
  const build = (a: number, b: number): NumberSampler =>
    new NumberSampler(set, integers ? discreteUniform(Math.ceil(a), Math.floor(b)) : uniform(a, b), format);
  let sampler = build(lo, hi);
  if (sampler.mass > 0) return sampler;
  // The assumed hull missed the set (it has a gap there): fall back to its first bounded stretch.
  for (const piece of set.pieces()) {
    const a = Number.isFinite(piece.lo) ? piece.lo : piece.hi - (hint.span ?? 100);
    const b = Number.isFinite(piece.hi) ? piece.hi : piece.lo + (hint.span ?? 100);
    if (!(a < b) && piece.kind !== 'int') continue;
    sampler = build(a, b);
    if (sampler.mass > 0) return sampler;
  }
  return new FiniteNumberSampler(set);
}

/** A sensible number of decimals for values spread over `scale` units: about three significant steps. */
export function decimalsForScale(scale: number): number {
  if (!(scale > 0) || !Number.isFinite(scale)) return 2;
  const decimals = Math.ceil(2 - Math.log10(scale));
  return Math.min(6, Math.max(scale < 1000 ? 1 : 0, decimals));
}
