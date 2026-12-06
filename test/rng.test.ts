import { describe, expect, it } from 'vitest';
import { Permutation, Xoshiro128, absorb, createRng, hashString32, seedWords } from '../src/rng.js';

describe('rng', () => {
  it('is reproducible for the same seed and differs across seeds and streams', () => {
    const a = createRng(42);
    const b = createRng(42);
    const c = createRng(43);
    const d = createRng(42, 1);
    const xs = Array.from({ length: 5 }, () => a.next());
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(xs);
    expect(Array.from({ length: 5 }, () => c.next())).not.toEqual(xs);
    expect(Array.from({ length: 5 }, () => d.next())).not.toEqual(xs);
    for (const x of xs) expect(x >= 0 && x < 1).toBe(true);
  });

  it('accepts string and numeric seeds', () => {
    expect(seedWords('harbor')).toEqual(seedWords('harbor'));
    expect(seedWords('harbor')).not.toEqual(seedWords('harbour'));
    expect(seedWords(1)).not.toEqual(seedWords(-1));
    expect(seedWords(2 ** 40)).not.toEqual(seedWords(0));
    expect(() => seedWords(Number.NaN)).toThrow();
  });

  it('produces uniform doubles (mean, variance, chi-square over 20 bins)', () => {
    const rng = createRng('uniformity');
    const n = 200_000;
    const bins = new Array<number>(20).fill(0);
    let sum = 0;
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const x = rng.next();
      sum += x;
      sumSq += x * x;
      bins[Math.floor(x * 20)]!++;
    }
    const mean = sum / n;
    expect(Math.abs(mean - 0.5)).toBeLessThan(0.005);
    expect(Math.abs(sumSq / n - mean * mean - 1 / 12)).toBeLessThan(0.002);
    const expected = n / 20;
    const chi2 = bins.reduce((acc, o) => acc + (o - expected) ** 2 / expected, 0);
    expect(chi2).toBeLessThan(50); // 19 df: p < 1e-4 beyond ~50
  });

  it('draws exactly uniform integers', () => {
    const rng = createRng(7);
    const counts = new Array<number>(6).fill(0);
    for (let i = 0; i < 60_000; i++) counts[rng.int(6)]!++;
    for (const c of counts) expect(Math.abs(c - 10_000)).toBeLessThan(500);
    expect(rng.int(1)).toBe(0);
    const big = rng.int(2 ** 40);
    expect(Number.isInteger(big) && big >= 0 && big < 2 ** 40).toBe(true);
    expect(() => rng.int(0)).toThrow();
    expect(() => rng.int(1.5)).toThrow();
  });

  it('derives unrelated streams for neighbouring keys', () => {
    const base = absorb([1, 2, 3, 4]);
    const g = new Xoshiro128();
    const n = 20_000;
    const xs: number[] = [];
    const ys: number[] = [];
    for (let key = 0; key < n; key++) {
      xs.push(g.derive(base, key).next());
      ys.push(g.derive(base, key + 1).next());
    }
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    for (let i = 0; i < n; i++) {
      sxy += (xs[i]! - mx) * (ys[i]! - my);
      sxx += (xs[i]! - mx) ** 2;
      syy += (ys[i]! - my) ** 2;
    }
    expect(Math.abs(sxy / Math.sqrt(sxx * syy))).toBeLessThan(0.03);
    expect(Math.abs(mx - 0.5)).toBeLessThan(0.01);
    // Same key, same stream.
    expect(g.derive(base, 5, 9).next()).toBe(g.derive(base, 5, 9).next());
    expect(g.derive(base, 5, 9).next()).not.toBe(g.derive(base, 5, 10).next());
  });

  it('hashes strings stably', () => {
    expect(hashString32('age')).toBe(hashString32('age'));
    expect(hashString32('age')).not.toBe(hashString32('agf'));
    expect(hashString32('age', 1)).not.toBe(hashString32('age', 2));
  });
});

describe('Permutation', () => {
  it('is a bijection on [0, size) for awkward sizes', () => {
    for (const size of [1, 2, 3, 10, 97, 1000, 4096, 5000]) {
      const p = new Permutation(size, 'ids');
      const seen = new Set<number>();
      for (let i = 0; i < size; i++) {
        const v = p.at(i);
        expect(v >= 0 && v < size && Number.isInteger(v)).toBe(true);
        seen.add(v);
      }
      expect(seen.size).toBe(size);
    }
  });

  it('is deterministic per seed and scrambles the order', () => {
    const a = new Permutation(1_000_000, 1);
    const b = new Permutation(1_000_000, 1);
    const c = new Permutation(1_000_000, 2);
    const va = Array.from({ length: 50 }, (_, i) => a.at(i));
    expect(Array.from({ length: 50 }, (_, i) => b.at(i))).toEqual(va);
    expect(Array.from({ length: 50 }, (_, i) => c.at(i))).not.toEqual(va);
    expect(va).not.toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(new Set(va).size).toBe(50);
  });

  it('handles very large domains without collisions in a sample', () => {
    const p = new Permutation(2 ** 50, 'big');
    const seen = new Set<number>();
    for (let i = 0; i < 20_000; i++) seen.add(p.at(i));
    expect(seen.size).toBe(20_000);
    expect(() => p.at(-1)).toThrow();
    expect(() => new Permutation(0, 1)).toThrow();
  });
});
