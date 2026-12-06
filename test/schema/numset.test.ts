import { describe, expect, it } from 'vitest';
import { NumSet } from '../../src/schema/numset.js';
import { createRng } from '../../src/rng.js';

/** Probe points: integers, halves and quarters over a small window, so every boundary case is hit. */
const PROBES: number[] = [];
for (let x = -4; x <= 12; x += 0.25) PROBES.push(x);
PROBES.push(-1e9, 1e9, -1e9 + 0.5, 1e9 + 0.5);

function members(set: NumSet): boolean[] {
  return PROBES.map((x) => set.has(x));
}

function randomSet(rng: ReturnType<typeof createRng>, depth = 0): NumSet {
  const pick = rng.int(depth > 2 ? 6 : 9);
  const grid = (): number => -3 + rng.int(25) * 0.5;
  switch (pick) {
    case 0:
      return NumSet.all();
    case 1:
      return NumSet.integers();
    case 2:
      return NumSet.of(grid(), grid(), grid());
    case 3: {
      const a = grid();
      const b = grid();
      return NumSet.interval(Math.min(a, b), Math.max(a, b), rng.int(2) === 0, rng.int(2) === 0);
    }
    case 4:
      return NumSet.range(rng.int(2) === 0 ? { minimum: grid() } : { exclusiveMaximum: grid() });
    case 5: {
      const a = Math.round(grid());
      return NumSet.integerRange(a, a + rng.int(6));
    }
    case 6:
      return randomSet(rng, depth + 1).union(randomSet(rng, depth + 1));
    case 7:
      return randomSet(rng, depth + 1).intersect(randomSet(rng, depth + 1));
    default:
      return randomSet(rng, depth + 1).complement();
  }
}

describe('NumSet', () => {
  it('builds ranges with JSON Schema bound semantics', () => {
    const r = NumSet.range({ minimum: 0, exclusiveMaximum: 10 });
    expect(r.has(0)).toBe(true);
    expect(r.has(9.999)).toBe(true);
    expect(r.has(10)).toBe(false);
    expect(r.has(-0.001)).toBe(false);
    expect(NumSet.range({ minimum: 5, exclusiveMinimum: 5 }).has(5)).toBe(false);
    expect(NumSet.range({ minimum: 5, exclusiveMinimum: 3 }).has(5)).toBe(true);
    expect(NumSet.range({ maximum: 5, exclusiveMaximum: 7 }).has(5)).toBe(true);
    expect(NumSet.range({ minimum: 3, maximum: 2 }).isEmpty).toBe(true);
    expect(NumSet.range({ minimum: 3, maximum: 3 }).size).toBe(1);
    expect(NumSet.range({}).isAll).toBe(true);
    expect(NumSet.all().has(Infinity)).toBe(false);
    expect(NumSet.all().has(Number.NaN)).toBe(false);
  });

  it('models a measure with sentinel codes carved out', () => {
    // { type: number, minimum: 0, not: { enum: [777, 888] } }
    const measured = NumSet.range({ minimum: 0 }).minus(NumSet.of(777, 888));
    expect(measured.has(776.5)).toBe(true);
    expect(measured.has(777)).toBe(false);
    expect(measured.has(888)).toBe(false);
    expect(measured.pieces()).toEqual([
      { kind: 'real', lo: 0, hi: 777, loOpen: false, hiOpen: true },
      { kind: 'real', lo: 777, hi: 888, loOpen: true, hiOpen: true },
      { kind: 'real', lo: 888, hi: Infinity, loOpen: true, hiOpen: true },
    ]);
    const all = measured.union(NumSet.of(777)).union(NumSet.of(888));
    expect(all.equals(NumSet.range({ minimum: 0 }))).toBe(true);
    expect(all.pieces()).toEqual([{ kind: 'real', lo: 0, hi: Infinity, loOpen: false, hiOpen: true }]);
  });

  it('handles integer ranges and their pieces', () => {
    const ints = NumSet.integerRange(0, 960).minus(NumSet.of(888));
    expect(ints.size).toBe(960);
    expect(ints.integersOnly).toBe(true);
    expect(ints.pieces()).toEqual([
      { kind: 'int', lo: 0, hi: 887, loOpen: false, hiOpen: false },
      { kind: 'int', lo: 889, hi: 960, loOpen: false, hiOpen: false },
    ]);
    expect(NumSet.integerRange(1, Infinity).pieces()).toEqual([
      { kind: 'int', lo: 1, hi: Infinity, loOpen: false, hiOpen: false },
    ]);
    expect(NumSet.integers().intersect(NumSet.range({ exclusiveMinimum: 0.2, exclusiveMaximum: 0.8 })).isEmpty).toBe(true);
    expect(NumSet.integers().intersect(NumSet.range({ exclusiveMinimum: 0, exclusiveMaximum: 2 })).pieces()).toEqual([
      { kind: 'int', lo: 1, hi: 1, loOpen: false, hiOpen: false },
    ]);
    expect(NumSet.of(3, 1, 2, 2).pieces()).toEqual([{ kind: 'int', lo: 1, hi: 3, loOpen: false, hiOpen: false }]);
    expect(NumSet.of(1.5).pieces()).toEqual([{ kind: 'point', lo: 1.5, hi: 1.5, loOpen: false, hiOpen: false }]);
    expect(NumSet.of(-0).has(0)).toBe(true);
  });

  it('describes complements such as "not an integer" and gaps', () => {
    const nonInt = NumSet.integers().complement();
    expect(nonInt.has(1.5)).toBe(true);
    expect(nonInt.has(2)).toBe(false);
    expect(nonInt.pieces()).toEqual([{ kind: 'nonint', lo: -Infinity, hi: Infinity, loOpen: true, hiOpen: true }]);
    // then: { anyOf: [{ exclusiveMaximum: 52 }, { exclusiveMinimum: 189 }] }
    const outside = NumSet.range({ exclusiveMaximum: 52 }).union(NumSet.range({ exclusiveMinimum: 189 }));
    expect(outside.complement().pieces()).toEqual([{ kind: 'real', lo: 52, hi: 189, loOpen: false, hiOpen: false }]);
    expect(outside.hull).toEqual([-Infinity, Infinity]);
    expect(NumSet.empty().hull.every(Number.isNaN)).toBe(true);
    expect(NumSet.range({ minimum: 0, maximum: 5 }).toString()).toBe('[0, 5]');
    expect(NumSet.integerRange(0, 3).union(NumSet.of(888)).toString()).toBe('[0, 3] integers ∪ {888}');
  });

  it('agrees with pointwise set logic on random expressions', () => {
    const rng = createRng('numset');
    for (let trial = 0; trial < 3000; trial++) {
      const a = randomSet(rng);
      const b = randomSet(rng);
      const ma = members(a);
      const mb = members(b);
      expect(members(a.union(b))).toEqual(ma.map((v, i) => v || mb[i]!));
      expect(members(a.intersect(b))).toEqual(ma.map((v, i) => v && mb[i]!));
      expect(members(a.minus(b))).toEqual(ma.map((v, i) => v && !mb[i]!));
      expect(members(a.complement())).toEqual(ma.map((v) => !v));
      expect(a.complement().complement().equals(a)).toBe(true);
      expect(a.union(b).equals(b.union(a))).toBe(true);
      expect(a.intersect(a.complement()).isEmpty).toBe(true);
      expect(a.union(a.complement()).isAll).toBe(true);
      expect(a.key() === b.key()).toBe(a.equals(b));
    }
  });

  it('partitions the set into disjoint ordered pieces that cover it exactly', () => {
    const rng = createRng('pieces');
    for (let trial = 0; trial < 3000; trial++) {
      const set = randomSet(rng);
      const pieces = set.pieces();
      const inPieces = (x: number): number =>
        pieces.filter((p) => {
          if (p.kind === 'point') return x === p.lo;
          if (x < p.lo || x > p.hi) return false;
          if ((p.loOpen && x === p.lo) || (p.hiOpen && x === p.hi)) return false;
          if (p.kind === 'int') return Number.isInteger(x);
          if (p.kind === 'nonint') return !Number.isInteger(x);
          return true;
        }).length;
      for (const x of PROBES) expect(inPieces(x)).toBe(set.has(x) ? 1 : 0);
      for (let i = 1; i < pieces.length; i++) expect(pieces[i]!.lo).toBeGreaterThanOrEqual(pieces[i - 1]!.hi);
      for (const p of pieces) {
        expect(p.lo <= p.hi).toBe(true);
        if (p.kind === 'int') expect(Number.isInteger(p.lo) || p.lo === -Infinity).toBe(true);
        if (p.lo === -Infinity) expect(p.kind === 'int' || p.loOpen).toBe(true);
      }
      expect(set.isEmpty).toBe(pieces.length === 0);
    }
  });
});
