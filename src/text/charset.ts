/**
 * Sets of Unicode code points, stored as sorted, disjoint, non-adjacent closed intervals.
 *
 * Every function expects normalised sets (as produced by {@link normalize}) unless it says
 * otherwise, returns a new normalised set, and never mutates its arguments.
 */

/** A closed interval of code points, `[first, last]`. */
export type CodeRange = readonly [number, number];

/** A normalised set of code points. */
export type CharSet = readonly CodeRange[];

export const MAX_CODE_POINT = 0x10ffff;

/** UTF-16 surrogates are not characters: a string made of one would not survive UTF-8 encoding. */
const SURROGATES: CharSet = [[0xd800, 0xdfff]];

/** Sort and merge arbitrary intervals into a normalised set. Empty intervals are dropped. */
export function normalize(ranges: Iterable<CodeRange>): CharSet {
  const sorted = [...ranges].filter(([lo, hi]) => lo <= hi).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: [number, number][] = [];
  for (const [lo, hi] of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && lo <= last[1] + 1) {
      if (hi > last[1]) last[1] = hi;
    } else {
      out.push([lo, hi]);
    }
  }
  return out;
}

export function union(a: CharSet, b: CharSet): CharSet {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  return normalize([...a, ...b]);
}

export function intersect(a: CharSet, b: CharSet): CharSet {
  const out: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i]![0], b[j]![0]);
    const hi = Math.min(a[i]![1], b[j]![1]);
    if (lo <= hi) out.push([lo, hi]);
    if (a[i]![1] < b[j]![1]) i++;
    else j++;
  }
  return out;
}

/** The members of `a` that are not in `b`. */
export function subtract(a: CharSet, b: CharSet): CharSet {
  if (b.length === 0) return a;
  const out: [number, number][] = [];
  let j = 0;
  for (const [first, last] of a) {
    let lo = first;
    while (j < b.length && b[j]![1] < lo) j++;
    for (let k = j; k < b.length && b[k]![0] <= last && lo <= last; k++) {
      if (b[k]![0] > lo) out.push([lo, b[k]![0] - 1]);
      lo = Math.max(lo, b[k]![1] + 1);
    }
    if (lo <= last) out.push([lo, last]);
  }
  return out;
}

export function withoutSurrogates(set: CharSet): CharSet {
  return subtract(set, SURROGATES);
}
