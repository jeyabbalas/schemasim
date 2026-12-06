/**
 * Sets of numbers, closed under union, intersection and complement.
 *
 * JSON Schema describes numeric values with ranges (`minimum`, `exclusiveMaximum`),
 * integrality (`type: integer`), single values (`const`, `enum`) and negation
 * (`not: { enum: [777, 888] }`). Skip rules add and remove pieces at simulation time. All of
 * these are finite combinations of intervals and of "integers only" / "non-integers only"
 * restrictions, so a set is stored as a step function over the real line:
 *
 *   breakpoints  b0 < b1 < … < b(k-1)
 *   open[i]      which numbers of the open interval (b(i-1), b(i)) belong (b(-1) = -∞, b(k) = +∞)
 *   at[i]        whether the breakpoint b(i) itself belongs
 *
 * `open[i]` is a two-bit mask: bit 1 = the integers in the interval, bit 2 = the non-integers.
 */

/** Interval membership masks. */
export const NONE = 0;
export const INTS = 1;
export const NONINTS = 2;
export const EVERY = 3;

/** A maximal run of members, as needed for sampling. */
export interface NumPiece {
  /**
   * `real`: every number between the bounds.
   * `int`: every integer between the (inclusive, integral or infinite) bounds.
   * `nonint`: every non-integer between the bounds.
   * `point`: one isolated non-integer value (`lo === hi`).
   */
  kind: 'real' | 'int' | 'nonint' | 'point';
  lo: number;
  hi: number;
  /** For `real` and `nonint` pieces: whether the bound itself is excluded. Always false for `int` and `point`. */
  loOpen: boolean;
  hiOpen: boolean;
}

export interface RangeSpec {
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
}

function memberMask(x: number): number {
  return Number.isInteger(x) ? INTS : NONINTS;
}

/** Does the open interval (a, b) contain an integer? */
function hasIntegerBetween(a: number, b: number): boolean {
  if (a === -Infinity || b === Infinity) return true;
  const first = Math.floor(a) + 1;
  return first < b;
}

export class NumSet {
  private constructor(
    private readonly points: readonly number[],
    private readonly at: readonly boolean[],
    private readonly open: readonly number[],
  ) {}

  private static readonly EMPTY = new NumSet([], [], [NONE]);
  private static readonly ALL = new NumSet([], [], [EVERY]);
  private static readonly INTEGERS = new NumSet([], [], [INTS]);

  /** The empty set. */
  static empty(): NumSet {
    return NumSet.EMPTY;
  }

  /** Every (finite) number. */
  static all(): NumSet {
    return NumSet.ALL;
  }

  /** Every integer. */
  static integers(): NumSet {
    return NumSet.INTEGERS;
  }

  /** The set holding exactly the given numbers. */
  static of(...values: number[]): NumSet {
    const sorted = [...new Set(values.filter((v) => Number.isFinite(v)).map((v) => (Object.is(v, -0) ? 0 : v)))].sort(
      (a, b) => a - b,
    );
    if (sorted.length === 0) return NumSet.EMPTY;
    return NumSet.normalized(
      sorted,
      sorted.map(() => true),
      new Array<number>(sorted.length + 1).fill(NONE),
    );
  }

  /** All real numbers within the given JSON-Schema-style bounds. */
  static range(spec: RangeSpec): NumSet {
    let lo = -Infinity;
    let loOpen = true;
    let hi = Infinity;
    let hiOpen = true;
    if (spec.minimum !== undefined) {
      lo = spec.minimum;
      loOpen = false;
    }
    if (spec.exclusiveMinimum !== undefined && spec.exclusiveMinimum >= lo) {
      lo = spec.exclusiveMinimum;
      loOpen = true;
    }
    if (spec.maximum !== undefined) {
      hi = spec.maximum;
      hiOpen = false;
    }
    if (spec.exclusiveMaximum !== undefined && spec.exclusiveMaximum <= hi) {
      hi = spec.exclusiveMaximum;
      hiOpen = true;
    }
    return NumSet.interval(lo, hi, loOpen, hiOpen);
  }

  /** The real interval between `lo` and `hi`; infinite bounds are always open. */
  static interval(lo: number, hi: number, loOpen = false, hiOpen = false): NumSet {
    if (Number.isNaN(lo) || Number.isNaN(hi) || lo > hi) return NumSet.EMPTY;
    if (lo === hi) return loOpen || hiOpen || !Number.isFinite(lo) ? NumSet.EMPTY : NumSet.of(lo);
    const points: number[] = [];
    const at: boolean[] = [];
    const open: number[] = [];
    if (lo !== -Infinity) {
      points.push(lo);
      at.push(!loOpen);
      open.push(NONE);
    }
    open.push(EVERY);
    if (hi !== Infinity) {
      points.push(hi);
      at.push(!hiOpen);
      open.push(NONE);
    }
    return NumSet.normalized(points, at, open);
  }

  /** The integers lo, lo+1, …, hi (bounds may be infinite). */
  static integerRange(lo: number, hi: number): NumSet {
    return NumSet.interval(lo, hi, false, false).intersect(NumSet.INTEGERS);
  }

  /**
   * Build the canonical form: drop every breakpoint that carries no information, and on intervals
   * that contain no integer make the (irrelevant) integer bit a copy of the non-integer bit. Equal
   * sets therefore always have identical representations.
   */
  private static normalized(points: readonly number[], at: readonly boolean[], open: readonly number[]): NumSet {
    const outPoints: number[] = [];
    const outAt: boolean[] = [];
    const outOpen: number[] = [open[0]!];
    let currentLo = -Infinity;
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!;
      const next = i + 1 < points.length ? points[i + 1]! : Infinity;
      const left = outOpen[outOpen.length - 1]!;
      const right = open[i + 1]!;
      const leftHasInt = hasIntegerBetween(currentLo, p);
      // The breakpoint can go when one mask describes the left interval, the point and the right interval.
      let mergeable = (left & NONINTS) === (right & NONINTS);
      let intBit = -1;
      const vote = (bit: number): void => {
        if (intBit === -1) intBit = bit;
        else if (intBit !== bit) mergeable = false;
      };
      if (leftHasInt) vote(left & INTS);
      if (hasIntegerBetween(p, next)) vote(right & INTS);
      if (Number.isInteger(p)) vote(at[i] ? INTS : NONE);
      else if (at[i] !== ((left & NONINTS) !== 0)) mergeable = false;
      const nonint = left & NONINTS;
      if (mergeable) {
        outOpen[outOpen.length - 1] = nonint | (intBit === -1 ? (nonint ? INTS : NONE) : intBit);
        continue;
      }
      if (!leftHasInt) outOpen[outOpen.length - 1] = nonint ? EVERY : NONE;
      outPoints.push(p);
      outAt.push(at[i]!);
      outOpen.push(right);
      currentLo = p;
    }
    if (outPoints.length === 0) {
      if (outOpen[0] === NONE) return NumSet.EMPTY;
      if (outOpen[0] === EVERY) return NumSet.ALL;
      if (outOpen[0] === INTS) return NumSet.INTEGERS;
    }
    return new NumSet(outPoints, outAt, outOpen);
  }

  /** Mask in force at x when x is not a breakpoint; `index` is the interval index. */
  private locate(x: number): { index: number; exact: boolean } {
    let lo = 0;
    let hi = this.points.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.points[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    return { index: lo, exact: lo < this.points.length && this.points[lo] === x };
  }

  /** Is the number a member? */
  has(x: number): boolean {
    if (!Number.isFinite(x)) return false;
    const { index, exact } = this.locate(x);
    if (exact) return this.at[index]!;
    return (this.open[index]! & memberMask(x)) !== 0;
  }

  get isEmpty(): boolean {
    return this === NumSet.EMPTY || (this.points.length === 0 && this.open[0] === NONE);
  }

  get isAll(): boolean {
    return this.points.length === 0 && this.open[0] === EVERY;
  }

  complement(): NumSet {
    return NumSet.normalized(
      this.points,
      this.at.map((v) => !v),
      this.open.map((m) => m ^ EVERY),
    );
  }

  private combine(other: NumSet, op: (a: number, b: number) => number): NumSet {
    const points: number[] = [];
    const at: boolean[] = [];
    const open: number[] = [];
    let i = 0;
    let j = 0;
    const a = this;
    const b = other;
    open.push(op(a.open[0]!, b.open[0]!));
    while (i < a.points.length || j < b.points.length) {
      const pa = i < a.points.length ? a.points[i]! : Infinity;
      const pb = j < b.points.length ? b.points[j]! : Infinity;
      const p = Math.min(pa, pb);
      const bit = memberMask(p);
      const inA = pa === p ? a.at[i]! : (a.open[i]! & bit) !== 0;
      const inB = pb === p ? b.at[j]! : (b.open[j]! & bit) !== 0;
      if (pa === p) i++;
      if (pb === p) j++;
      points.push(p);
      at.push(op(inA ? EVERY : NONE, inB ? EVERY : NONE) !== 0);
      open.push(op(a.open[i]!, b.open[j]!));
    }
    return NumSet.normalized(points, at, open);
  }

  intersect(other: NumSet): NumSet {
    if (this.isAll) return other;
    if (other.isAll) return this;
    if (this.isEmpty || other.isEmpty) return NumSet.EMPTY;
    return this.combine(other, (x, y) => x & y);
  }

  union(other: NumSet): NumSet {
    if (this.isEmpty) return other;
    if (other.isEmpty) return this;
    if (this.isAll || other.isAll) return NumSet.ALL;
    return this.combine(other, (x, y) => x | y);
  }

  minus(other: NumSet): NumSet {
    if (other.isEmpty || this.isEmpty) return this;
    return this.combine(other, (x, y) => x & ~y & EVERY);
  }

  equals(other: NumSet): boolean {
    if (this === other) return true;
    if (this.points.length !== other.points.length) return false;
    for (let i = 0; i < this.points.length; i++) {
      if (this.points[i] !== other.points[i] || this.at[i] !== other.at[i]) return false;
    }
    for (let i = 0; i < this.open.length; i++) if (this.open[i] !== other.open[i]) return false;
    return true;
  }

  /** A canonical text form, usable as a cache key. */
  key(): string {
    let text = String(this.open[0]);
    for (let i = 0; i < this.points.length; i++) {
      text += `|${this.points[i]}${this.at[i] ? '+' : '-'}${this.open[i + 1]}`;
    }
    return text;
  }

  /** Smallest and largest member (or the bounds they approach); `[NaN, NaN]` when empty. */
  get hull(): [number, number] {
    const pieces = this.pieces();
    if (pieces.length === 0) return [Number.NaN, Number.NaN];
    return [pieces[0]!.lo, pieces[pieces.length - 1]!.hi];
  }

  /** True when every member is an integer. */
  get integersOnly(): boolean {
    for (const m of this.open) if ((m & NONINTS) !== 0) return false;
    for (let i = 0; i < this.points.length; i++) if (this.at[i] && !Number.isInteger(this.points[i]!)) return false;
    return true;
  }

  /** How many members, when that is finite; otherwise Infinity. */
  get size(): number {
    let total = 0;
    for (const piece of this.pieces()) {
      if (piece.kind === 'point') total += 1;
      else if (piece.kind === 'int') total += piece.hi - piece.lo + 1;
      else return Infinity;
      if (!Number.isFinite(total)) return Infinity;
    }
    return total;
  }

  /** The members as maximal runs in ascending order. Pieces are disjoint and together cover the set exactly. */
  pieces(): NumPiece[] {
    const out: NumPiece[] = [];
    const last = (): NumPiece | undefined => out[out.length - 1];
    const pushInt = (lo: number, hi: number): void => {
      const top = last();
      if (top && top.kind === 'int' && top.hi + 1 === lo) top.hi = hi;
      else out.push({ kind: 'int', lo, hi, loOpen: false, hiOpen: false });
    };
    /** Append the open interval (a, b) to a run of `kind`, continuing the previous run when it was closed at `a`. */
    const pushRun = (kind: 'real' | 'nonint', a: number, b: number): void => {
      const top = last();
      if (top && top.kind === kind && top.hi === a && !top.hiOpen) {
        top.hi = b;
        top.hiOpen = true;
      } else {
        out.push({ kind, lo: a, hi: b, loOpen: true, hiOpen: true });
      }
    };
    const k = this.points.length;
    for (let i = 0; i <= k; i++) {
      const a = i === 0 ? -Infinity : this.points[i - 1]!;
      const b = i === k ? Infinity : this.points[i]!;
      const mask = this.open[i]!;
      if (mask === EVERY) {
        pushRun('real', a, b);
      } else if (mask === NONINTS) {
        pushRun('nonint', a, b);
      } else if (mask === INTS) {
        const lo = a === -Infinity ? -Infinity : Math.floor(a) + 1;
        const hi = b === Infinity ? Infinity : Math.ceil(b) - 1;
        if (lo <= hi) pushInt(lo, hi);
      }
      if (i === k || !this.at[i]) continue;
      // The breakpoint b is a member: attach it to a neighbouring run, or emit it on its own.
      const right = this.open[i + 1]!;
      const isInt = Number.isInteger(b);
      const top = last();
      const endsHere = top !== undefined && top.hi === b && top.hiOpen;
      if (mask === EVERY && endsHere) {
        top.hiOpen = false;
      } else if (right === EVERY) {
        out.push({ kind: 'real', lo: b, hi: b, loOpen: false, hiOpen: false });
      } else if (isInt) {
        pushInt(b, b);
      } else if (mask === NONINTS && endsHere) {
        top.hiOpen = false;
      } else if (right === NONINTS) {
        out.push({ kind: 'nonint', lo: b, hi: b, loOpen: false, hiOpen: false });
      } else {
        out.push({ kind: 'point', lo: b, hi: b, loOpen: false, hiOpen: false });
      }
    }
    return out;
  }

  /** A readable description, e.g. `[0, 120] ∪ {888}`. */
  toString(): string {
    const pieces = this.pieces();
    if (pieces.length === 0) return '∅';
    return pieces
      .map((p) => {
        if (p.kind === 'point' || (p.kind === 'int' && p.lo === p.hi)) return `{${p.lo}}`;
        const lo = p.lo === -Infinity ? '(-∞' : `${p.loOpen ? '(' : '['}${p.lo}`;
        const hi = p.hi === Infinity ? '∞)' : `${p.hi}${p.hiOpen ? ')' : ']'}`;
        const suffix = p.kind === 'int' ? ' integers' : p.kind === 'nonint' ? ' non-integers' : '';
        return `${lo}, ${hi}${suffix}`;
      })
      .join(' ∪ ');
  }
}
