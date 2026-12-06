import { describe, expect, it } from 'vitest';
import { intersect, normalize, subtract, union, withoutSurrogates } from '../../src/text/charset.js';
import type { CharSet } from '../../src/text/charset.js';
import { createRng } from '../../src/rng.js';

/** Reference implementation on plain sets of small integers. */
function members(set: CharSet): Set<number> {
  const out = new Set<number>();
  for (const [lo, hi] of set) for (let cp = lo; cp <= hi; cp++) out.add(cp);
  return out;
}

function isNormalised(set: CharSet): boolean {
  for (let i = 0; i < set.length; i++) {
    if (set[i]![0] > set[i]![1]) return false;
    if (i > 0 && set[i]![0] <= set[i - 1]![1] + 1) return false;
  }
  return true;
}

describe('charset', () => {
  it('normalises overlapping, adjacent, unsorted and empty intervals', () => {
    expect(
      normalize([
        [10, 12],
        [1, 3],
        [4, 5],
        [11, 20],
        [9, 2],
        [30, 30],
      ]),
    ).toEqual([
      [1, 5],
      [10, 20],
      [30, 30],
    ]);
    expect(normalize([])).toEqual([]);
  });

  it('agrees with set arithmetic on random interval sets', () => {
    const rng = createRng('charset');
    const random = (): CharSet =>
      normalize(
        Array.from({ length: rng.int(5) }, () => {
          const lo = rng.int(40);
          return [lo, lo + rng.int(8)] as [number, number];
        }),
      );
    for (let trial = 0; trial < 500; trial++) {
      const a = random();
      const b = random();
      const sa = members(a);
      const sb = members(b);
      const u = union(a, b);
      const i = intersect(a, b);
      const d = subtract(a, b);
      for (const result of [u, i, d]) expect(isNormalised(result)).toBe(true);
      expect([...members(u)].sort((x, y) => x - y)).toEqual([...new Set([...sa, ...sb])].sort((x, y) => x - y));
      expect([...members(i)]).toEqual([...sa].filter((x) => sb.has(x)).sort((x, y) => x - y));
      expect([...members(d)]).toEqual([...sa].filter((x) => !sb.has(x)).sort((x, y) => x - y));
    }
  });

  it('removes surrogates', () => {
    expect(withoutSurrogates([[0xd000, 0xe000]])).toEqual([
      [0xd000, 0xd7ff],
      [0xe000, 0xe000],
    ]);
    expect(withoutSurrogates([[0xd800, 0xd800]])).toEqual([]);
    expect(withoutSurrogates([[0x41, 0x5a]])).toEqual([[0x41, 0x5a]]);
  });
});
