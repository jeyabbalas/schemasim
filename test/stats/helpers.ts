/**
 * Shared helpers for the stats tests: tolerant comparisons with readable failures, the
 * spacing of doubles, and Gauss–Legendre quadrature for checking densities against
 * distribution functions.
 */

import { expect } from 'vitest';

/** |actual − expected| relative to |expected| (absolute when expected is 0). */
export function relativeError(actual: number, expected: number): number {
  if (actual === expected) return 0;
  if (expected === 0) return Math.abs(actual);
  return Math.abs(actual - expected) / Math.abs(expected);
}

/**
 * Fail unless `actual` is within `relTol` (relative) plus `absTol` (absolute) of
 * `expected`. Equal values always pass, including infinities.
 */
export function expectClose(actual: number, expected: number, relTol: number, label: string, absTol = 0): void {
  if (actual === expected) return;
  const diff = Math.abs(actual - expected);
  if (!(diff <= relTol * Math.abs(expected) + absTol)) {
    expect.fail(`${label}: got ${actual}, expected ${expected} (relative error ${relativeError(actual, expected).toExponential(2)})`);
  }
}

/** The gap between |x| and the next larger double. */
export function ulp(x: number): number {
  const a = Math.abs(x);
  if (!(a > 0)) return Number.MIN_VALUE;
  if (!Number.isFinite(a)) return NaN;
  return Math.max(Number.MIN_VALUE, 2 ** (Math.floor(Math.log2(a)) - 52));
}

const ruleCache = new Map<number, { nodes: number[]; weights: number[] }>();

/** Nodes and weights of the n-point Gauss–Legendre rule on [−1, 1]. */
function gaussLegendre(n: number): { nodes: number[]; weights: number[] } {
  const cached = ruleCache.get(n);
  if (cached) return cached;
  const nodes = new Array<number>(n);
  const weights = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    // Newton's method on the Legendre polynomial, from the usual cosine starting value.
    let x = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5));
    let derivative = 1;
    for (let iter = 0; iter < 100; iter++) {
      let p0 = 1;
      let p1 = x;
      for (let k = 2; k <= n; k++) {
        const p2 = ((2 * k - 1) * x * p1 - (k - 1) * p0) / k;
        p0 = p1;
        p1 = p2;
      }
      derivative = (n * (x * p1 - p0)) / (x * x - 1);
      const step = p1 / derivative;
      x -= step;
      if (Math.abs(step) < 1e-16) break;
    }
    nodes[i] = x;
    weights[i] = 2 / ((1 - x * x) * derivative * derivative);
  }
  const rule = { nodes, weights };
  ruleCache.set(n, rule);
  return rule;
}

/** ∫ₐᵇ f by a 24-point Gauss–Legendre rule on each of `panels` equal sub-intervals. */
export function integrate(f: (x: number) => number, a: number, b: number, panels = 1): number {
  const { nodes, weights } = gaussLegendre(24);
  const h = (b - a) / panels;
  let total = 0;
  for (let panel = 0; panel < panels; panel++) {
    const mid = a + (panel + 0.5) * h;
    let sum = 0;
    for (let i = 0; i < nodes.length; i++) sum += weights[i]! * f(mid + 0.5 * h * nodes[i]!);
    total += 0.5 * h * sum;
  }
  return total;
}

/** Mean and standard deviation of a sample. */
export function moments(values: ArrayLike<number>): { mean: number; sd: number } {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i]!;
  const mean = sum / values.length;
  let squares = 0;
  for (let i = 0; i < values.length; i++) squares += (values[i]! - mean) * (values[i]! - mean);
  return { mean, sd: Math.sqrt(squares / (values.length - 1)) };
}
