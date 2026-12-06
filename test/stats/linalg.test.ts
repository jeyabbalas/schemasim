import { describe, expect, it } from 'vitest';
import { createRng } from '../../src/rng.js';
import type { Rng } from '../../src/rng.js';
import {
  cholesky,
  correlatedNormals,
  isCorrelationMatrix,
  kendallToPearson,
  minEigenvalue,
  nearestCorrelation,
  pearsonToKendall,
  pearsonToSpearman,
  spearmanToPearson,
  symmetricEigen,
} from '../../src/stats/linalg.js';
import { normQuantile } from '../../src/stats/special.js';
import { expectClose } from './helpers.js';

type Matrix = number[][];

function multiply(a: Matrix, b: Matrix): Matrix {
  return a.map((row) => b[0]!.map((_, j) => row.reduce((sum, value, k) => sum + value * b[k]![j]!, 0)));
}

function transpose(a: Matrix): Matrix {
  return a[0]!.map((_, j) => a.map((row) => row[j]!));
}

/** The largest absolute difference between corresponding entries. */
function maxDifference(a: Matrix, b: Matrix): number {
  let worst = 0;
  a.forEach((row, i) => row.forEach((value, j) => (worst = Math.max(worst, Math.abs(value - b[i]![j]!)))));
  return worst;
}

function frobeniusDistance(a: Matrix, b: Matrix): number {
  let sum = 0;
  a.forEach((row, i) => row.forEach((value, j) => (sum += (value - b[i]![j]!) ** 2)));
  return Math.sqrt(sum);
}

/** A symmetric matrix with entries uniform in [−1, 1] and, optionally, a unit diagonal. */
function randomSymmetric(n: number, rng: Rng, unitDiagonal = false): Matrix {
  const m: Matrix = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      const value = i === j && unitDiagonal ? 1 : 2 * rng.next() - 1;
      m[i]![j] = value;
      m[j]![i] = value;
    }
  }
  return m;
}

function sampleCorrelation(x: ArrayLike<number>, y: ArrayLike<number>): number {
  const n = x.length;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += x[i]!;
    sy += y[i]!;
  }
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (x[i]! - mx) ** 2;
    syy += (y[i]! - my) ** 2;
    sxy += (x[i]! - mx) * (y[i]! - my);
  }
  return sxy / Math.sqrt(sxx * syy);
}

/** Ranks 0 … n − 1 of the values (no ties are expected in continuous samples). */
function ranks(values: ArrayLike<number>): Float64Array {
  const order = Array.from({ length: values.length }, (_, i) => i).sort((i, j) => values[i]! - values[j]!);
  const result = new Float64Array(values.length);
  order.forEach((index, rank) => (result[index] = rank));
  return result;
}

describe('cholesky', () => {
  it('factors a textbook matrix', () => {
    const factor = cholesky([
      [4, 12, -16],
      [12, 37, -43],
      [-16, -43, 98],
    ]);
    expect(factor).toEqual([
      [2, 0, 0],
      [6, 1, 0],
      [-8, 5, 3],
    ]);
  });

  it('returns a lower-triangular factor L with L Lᵀ equal to the matrix', () => {
    const rng = createRng('cholesky');
    for (const n of [1, 2, 5, 9]) {
      const a = randomSymmetric(n, rng);
      // AᵀA + I is symmetric positive definite.
      const m = multiply(transpose(a), a).map((row, i) => row.map((value, j) => value + (i === j ? 1 : 0)));
      const factor = cholesky(m);
      expect(factor).not.toBeNull();
      const l = factor!;
      for (let i = 0; i < n; i++) {
        expect(l[i]![i]).toBeGreaterThan(0);
        for (let j = i + 1; j < n; j++) expect(l[i]![j]).toBe(0);
      }
      expect(maxDifference(multiply(l, transpose(l)), m)).toBeLessThan(1e-13 * n);
    }
  });

  it('reads only the lower triangle', () => {
    const m = [
      [1, 99, 99],
      [0.6, 1, 99],
      [-0.3, 0.2, 1],
    ];
    const symmetric = [
      [1, 0.6, -0.3],
      [0.6, 1, 0.2],
      [-0.3, 0.2, 1],
    ];
    expect(cholesky(m)).toEqual(cholesky(symmetric));
  });

  it('returns null for a matrix that is not positive definite', () => {
    expect(
      cholesky([
        [1, 2],
        [2, 1],
      ]),
    ).toBeNull();
    // Singular: the second variable is an exact copy of the first.
    expect(
      cholesky([
        [1, 1],
        [1, 1],
      ]),
    ).toBeNull();
    expect(
      cholesky([
        [0, 0],
        [0, 0],
      ]),
    ).toBeNull();
    expect(cholesky([[-4]])).toBeNull();
    expect(cholesky([[1, 0], [0]])).toBeNull();
    // Inconsistent correlations: 1 with 2 and 1 with 3 strongly positive, yet 2 with 3 strongly negative.
    expect(
      cholesky([
        [1, 0.9, 0.9],
        [0.9, 1, -0.9],
        [0.9, -0.9, 1],
      ]),
    ).toBeNull();
  });

  it('handles the trivial sizes', () => {
    expect(cholesky([])).toEqual([]);
    expect(cholesky([[4]])).toEqual([[2]]);
    expect(
      cholesky([
        [1, 0],
        [0, 1],
      ]),
    ).toEqual([
      [1, 0],
      [0, 1],
    ]);
  });
});

describe('symmetricEigen', () => {
  it('finds known eigenvalues', () => {
    const two = symmetricEigen([
      [2, 1],
      [1, 2],
    ]);
    expectClose(two.values[0]!, 1, 1e-15, 'smaller eigenvalue');
    expectClose(two.values[1]!, 3, 1e-15, 'larger eigenvalue');
    expectClose(Math.abs(two.vectors[0]![0]!), Math.SQRT1_2, 1e-15, 'eigenvector component');
    expectClose(two.vectors[0]![0]! * two.vectors[0]![1]!, -0.5, 1e-15, 'the eigenvector for 1 is (1, −1) / √2');
    expectClose(two.vectors[1]![0]! * two.vectors[1]![1]!, 0.5, 1e-15, 'the eigenvector for 3 is (1, 1) / √2');

    const three = symmetricEigen([
      [2, -1, 0],
      [-1, 2, -1],
      [0, -1, 2],
    ]);
    expectClose(three.values[0]!, 2 - Math.SQRT2, 1e-14, 'first eigenvalue');
    expectClose(three.values[1]!, 2, 1e-14, 'second eigenvalue');
    expectClose(three.values[2]!, 2 + Math.SQRT2, 1e-14, 'third eigenvalue');
  });

  it('returns ascending eigenvalues with orthonormal eigenvectors that satisfy A v = λ v', () => {
    const rng = createRng('eigen');
    for (const n of [1, 2, 4, 7, 12]) {
      const a = randomSymmetric(n, rng);
      const { values, vectors } = symmetricEigen(a);
      expect(values).toHaveLength(n);
      expect(vectors).toHaveLength(n);
      let trace = 0;
      for (let i = 0; i < n; i++) trace += a[i]![i]!;
      expect(Math.abs(values.reduce((sum, value) => sum + value, 0) - trace)).toBeLessThan(1e-12 * n);
      for (let k = 0; k < n; k++) {
        if (k > 0) expect(values[k]).toBeGreaterThanOrEqual(values[k - 1]!);
        const v = vectors[k]!;
        for (let i = 0; i < n; i++) {
          let av = 0;
          for (let j = 0; j < n; j++) av += a[i]![j]! * v[j]!;
          expect(Math.abs(av - values[k]! * v[i]!)).toBeLessThan(1e-12 * n);
        }
        for (let other = 0; other <= k; other++) {
          const dot = v.reduce((sum, value, i) => sum + value * vectors[other]![i]!, 0);
          expect(Math.abs(dot - (other === k ? 1 : 0))).toBeLessThan(1e-13 * n);
        }
      }
    }
  });

  it('handles diagonal matrices, repeated eigenvalues, slight asymmetry and empty input', () => {
    expect(
      symmetricEigen([
        [3, 0, 0],
        [0, -1, 0],
        [0, 0, 2],
      ]).values,
    ).toEqual([-1, 2, 3]);
    const identity = symmetricEigen([
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]);
    expect(identity.values).toEqual([1, 1, 1]);
    // The two off-diagonal entries are averaged.
    const lopsided = symmetricEigen([
      [1, 0.4],
      [0.6, 1],
    ]);
    expectClose(lopsided.values[0]!, 0.5, 1e-15, 'smaller eigenvalue');
    expectClose(lopsided.values[1]!, 1.5, 1e-15, 'larger eigenvalue');
    expect(symmetricEigen([])).toEqual({ values: [], vectors: [] });
    expect(symmetricEigen([[7]])).toEqual({ values: [7], vectors: [[1]] });
  });

  it('minEigenvalue is negative exactly when the matrix is not positive semidefinite', () => {
    expectClose(
      minEigenvalue([
        [1, 0.9],
        [0.9, 1],
      ]),
      0.1,
      1e-14,
      'smallest eigenvalue',
    );
    // Eigenvalues of this inconsistent matrix are −0.8, 1.9 and 1.9.
    expectClose(
      minEigenvalue([
        [1, 0.9, 0.9],
        [0.9, 1, -0.9],
        [0.9, -0.9, 1],
      ]),
      -0.8,
      1e-14,
      'smallest eigenvalue of an inconsistent matrix',
    );
    expect(minEigenvalue([])).toBeNaN();
  });
});

describe('isCorrelationMatrix', () => {
  it('accepts valid correlation matrices', () => {
    expect(isCorrelationMatrix([[1]])).toEqual([]);
    expect(
      isCorrelationMatrix([
        [1, 0.6, -0.3],
        [0.6, 1, 0.2],
        [-0.3, 0.2, 1],
      ]),
    ).toEqual([]);
    // Perfectly correlated variables are still a valid (if singular) correlation matrix.
    expect(
      isCorrelationMatrix([
        [1, 1],
        [1, 1],
      ]),
    ).toEqual([]);
    // Differences within the tolerance are ignored.
    expect(
      isCorrelationMatrix([
        [1 + 1e-10, 0.5],
        [0.5 + 1e-10, 1],
      ]),
    ).toEqual([]);
  });

  it('describes each kind of problem, numbering rows and columns from 1', () => {
    expect(isCorrelationMatrix([])).toEqual(['the matrix is empty']);
    expect(isCorrelationMatrix([[1, 0.5], [0.5]])).toEqual(['the matrix must be square: there are 2 rows but row 2 has 1 entries']);
    expect(
      isCorrelationMatrix([
        [1, NaN],
        [0.5, 1],
      ]),
    ).toEqual(['entry (1, 2) must be a finite number, got NaN']);
    expect(
      isCorrelationMatrix([
        [1, 0.5],
        [0.5, 0.9],
      ]),
    ).toEqual(['diagonal entry (2, 2) must be 1, got 0.9']);
    expect(
      isCorrelationMatrix([
        [1, 0.5],
        [0.4, 1],
      ]),
    ).toEqual(['the matrix must be symmetric, but entry (1, 2) is 0.5 and entry (2, 1) is 0.4']);
    expect(
      isCorrelationMatrix([
        [1, 1.5],
        [1.5, 1],
      ]),
    ).toEqual(['entry (1, 2) must lie between -1 and 1, got 1.5', 'entry (2, 1) must lie between -1 and 1, got 1.5']);
    const inconsistent = isCorrelationMatrix([
      [1, 0.9, 0.9],
      [0.9, 1, -0.9],
      [0.9, -0.9, 1],
    ]);
    expect(inconsistent).toEqual([
      'the correlations cannot all hold at once (the matrix is not positive semidefinite; its smallest eigenvalue is -0.800)',
    ]);
  });

  it('reports several problems together and honours a custom tolerance', () => {
    const problems = isCorrelationMatrix([
      [2, 0.5, 0],
      [0.4, 1, 0],
      [0, 0, 1],
    ]);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^diagonal entry \(1, 1\) must be 1, got 2$/);
    expect(problems[1]).toMatch(/^the matrix must be symmetric/);
    const nearly = [
      [1, 0.5],
      [0.5001, 1],
    ];
    expect(isCorrelationMatrix(nearly)).toHaveLength(1);
    expect(isCorrelationMatrix(nearly, 1e-3)).toEqual([]);
  });
});

describe('nearestCorrelation', () => {
  it("reproduces the example from Higham's paper", () => {
    const nearest = nearestCorrelation([
      [1, 1, 0],
      [1, 1, 1],
      [0, 1, 1],
    ]);
    const published = [
      [1, 0.7607, 0.1573],
      [0.7607, 1, 0.7607],
      [0.1573, 0.7607, 1],
    ];
    expect(maxDifference(nearest, published)).toBeLessThan(5e-5);
  });

  it('repairs inconsistent correlations into a matrix that can be factored', () => {
    const rng = createRng('nearest correlation');
    const inputs: Matrix[] = [
      [
        [1, 0.9, 0.9],
        [0.9, 1, -0.9],
        [0.9, -0.9, 1],
      ],
      [
        [1, 0.95, -0.6, 0.3],
        [0.95, 1, 0.7, 0.3],
        [-0.6, 0.7, 1, -0.9],
        [0.3, 0.3, -0.9, 1],
      ],
      randomSymmetric(8, rng, true),
      randomSymmetric(15, rng, true),
    ];
    for (const input of inputs) {
      expect(minEigenvalue(input)).toBeLessThan(0);
      const repaired = nearestCorrelation(input);
      const n = input.length;
      expect(isCorrelationMatrix(repaired)).toEqual([]);
      for (let i = 0; i < n; i++) {
        expect(repaired[i]![i]).toBe(1);
        for (let j = 0; j < i; j++) expect(repaired[i]![j]).toBe(repaired[j]![i]);
      }
      expect(minEigenvalue(repaired)).toBeGreaterThan(0);
      expect(cholesky(repaired)).not.toBeNull();

      // It is at least as close to the input as the obvious repair: clip the negative eigenvalues, then rescale.
      const { values, vectors } = symmetricEigen(input);
      const clipped: Matrix = Array.from({ length: n }, () => new Array<number>(n).fill(0));
      values.forEach((value, k) => {
        if (value <= 0) return;
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) clipped[i]![j] = clipped[i]![j]! + value * vectors[k]![i]! * vectors[k]![j]!;
      });
      const naive = clipped.map((row, i) => row.map((value, j) => value / Math.sqrt(clipped[i]![i]! * clipped[j]![j]!)));
      expect(frobeniusDistance(repaired, input)).toBeLessThanOrEqual(frobeniusDistance(naive, input) + 1e-6);
    }
  });

  it('returns a valid matrix unchanged, as a copy', () => {
    const valid = [
      [1, 0.6, -0.3],
      [0.6, 1, 0.2],
      [-0.3, 0.2, 1],
    ];
    const result = nearestCorrelation(valid);
    expect(result).toEqual(valid);
    expect(result).not.toBe(valid);
    expect(result[0]).not.toBe(valid[0]);
  });

  it('symmetrises the input and forces a unit diagonal', () => {
    expect(
      nearestCorrelation([
        [2, 0.3],
        [0.5, 2],
      ]),
    ).toEqual([
      [1, 0.4],
      [0.4, 1],
    ]);
  });

  it('lifts a singular matrix just inside the positive-definite cone, by the requested margin', () => {
    const copies = [
      [1, 1],
      [1, 1],
    ];
    const lifted = nearestCorrelation(copies);
    expect(lifted[0]![1]).toBeLessThan(1);
    expect(lifted[0]![1]).toBeGreaterThan(1 - 1e-6);
    expect(cholesky(lifted)).not.toBeNull();
    const wider = nearestCorrelation(copies, 1e-3);
    expect(minEigenvalue(wider)).toBeGreaterThanOrEqual(0.99e-3);
    expect(wider[0]![1]).toBeGreaterThan(0.99);
    const inconsistent = nearestCorrelation(
      [
        [1, 0.9, 0.9],
        [0.9, 1, -0.9],
        [0.9, -0.9, 1],
      ],
      1e-4,
    );
    expect(minEigenvalue(inconsistent)).toBeGreaterThanOrEqual(0.99e-4);
  });
});

describe('rank correlations and the Gaussian copula', () => {
  it('converts between Pearson, Spearman and Kendall correlations', () => {
    expectClose(spearmanToPearson(0.5), (Math.sqrt(6) - Math.sqrt(2)) / 2, 1e-15, 'Spearman 0.5');
    expectClose(spearmanToPearson(1), 1, 2e-16, 'Spearman 1');
    expectClose(spearmanToPearson(-1), -1, 2e-16, 'Spearman −1');
    expectClose(kendallToPearson(1 / 3), 0.5, 4e-16, 'Kendall 1/3');
    expectClose(kendallToPearson(0.5), Math.SQRT1_2, 2e-16, 'Kendall 1/2');
    expect(kendallToPearson(1)).toBe(1);
    expect(kendallToPearson(-1)).toBe(-1);
    for (const f of [spearmanToPearson, kendallToPearson, pearsonToSpearman, pearsonToKendall]) {
      expect(f(0)).toBe(0);
      expect(f(-0.37)).toBe(-f(0.37));
      expect(Math.abs(f(0.999))).toBeLessThanOrEqual(1);
    }
    for (const r of [-0.95, -0.4, 0.1, 0.6, 0.99]) {
      expectClose(spearmanToPearson(pearsonToSpearman(r)), r, 1e-14, `Spearman round trip at ${r}`);
      expectClose(kendallToPearson(pearsonToKendall(r)), r, 1e-14, `Kendall round trip at ${r}`);
      // For jointly normal variables the rank correlations are smaller in size than the Pearson correlation.
      expect(Math.abs(pearsonToSpearman(r))).toBeLessThan(Math.abs(r));
      expect(Math.abs(pearsonToKendall(r))).toBeLessThan(Math.abs(r));
    }
  });

  it('predicts the rank correlations of correlated normal samples', () => {
    const r = 0.6;
    const factor = cholesky([
      [1, r],
      [r, 1],
    ])!;
    const rng = createRng('rank correlations');
    const n = 40_000;
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    const pair = [0, 0];
    for (let i = 0; i < n; i++) {
      correlatedNormals(factor, rng, pair);
      x[i] = pair[0]!;
      y[i] = pair[1]!;
    }
    expect(Math.abs(sampleCorrelation(ranks(x), ranks(y)) - pearsonToSpearman(r))).toBeLessThan(0.02);
    // Kendall's tau from the first 3000 pairs: concordant minus discordant, over all pairs.
    const m = 3000;
    let balance = 0;
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < i; j++) balance += Math.sign((x[i]! - x[j]!) * (y[i]! - y[j]!));
    }
    expect(Math.abs(balance / ((m * (m - 1)) / 2) - pearsonToKendall(r))).toBeLessThan(0.04);
  });
});

describe('correlatedNormals', () => {
  const target = [
    [1, 0.6, -0.3],
    [0.6, 1, 0.2],
    [-0.3, 0.2, 1],
  ];

  it('draws standard normal variables with the target correlations', () => {
    const factor = cholesky(target)!;
    const rng = createRng('correlated normals');
    const n = 200_000;
    const columns = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
    const draw = new Float64Array(3);
    for (let i = 0; i < n; i++) {
      correlatedNormals(factor, rng, draw);
      for (let k = 0; k < 3; k++) columns[k]![i] = draw[k]!;
    }
    for (let k = 0; k < 3; k++) {
      const column = columns[k]!;
      let sum = 0;
      let squares = 0;
      let below = 0;
      for (let i = 0; i < n; i++) {
        sum += column[i]!;
        squares += column[i]! * column[i]!;
        if (column[i]! < 1.959963984540054) below++;
      }
      // Five standard errors in each case.
      expect(Math.abs(sum / n)).toBeLessThan(5 / Math.sqrt(n));
      expect(Math.abs(squares / n - 1)).toBeLessThan(5 * Math.sqrt(2 / n));
      expect(Math.abs(below / n - 0.975)).toBeLessThan(5 * Math.sqrt((0.975 * 0.025) / n));
      for (let other = 0; other < k; other++) {
        const expected = target[k]![other]!;
        expect(Math.abs(sampleCorrelation(column, columns[other]!) - expected)).toBeLessThan((5 * (1 - expected * expected)) / Math.sqrt(n));
      }
    }
  });

  it('fills and returns the array it is given, using one draw per variable', () => {
    const factor = cholesky(target)!;
    const plain = [9, 9, 9];
    expect(correlatedNormals(factor, createRng(7), plain)).toBe(plain);
    const typed = new Float64Array(3);
    expect(correlatedNormals(factor, createRng(7), typed)).toBe(typed);
    expect(Array.from(typed)).toEqual(plain);
    // The same seed gives the same draw, and exactly three uniforms are consumed.
    const used = createRng(7);
    correlatedNormals(factor, used, [0, 0, 0]);
    const fresh = createRng(7);
    const uniforms = [fresh.next(), fresh.next(), fresh.next()];
    expect(used.next()).toBe(fresh.next());
    // out = L z with z the normal scores of the three uniforms.
    const z = uniforms.map((u) => normQuantile(u));
    factor.forEach((row, i) => {
      const expected = row.reduce((sum, value, j) => sum + value * z[j]!, 0);
      expectClose(plain[i]!, expected, 1e-14, `component ${i + 1}`, 1e-15);
    });
  });

  it('returns independent normal scores for an identity factor and stays finite when a draw is exactly zero', () => {
    const identity = [
      [1, 0],
      [0, 1],
    ];
    const rng = createRng('identity');
    const twin = createRng('identity');
    const out = correlatedNormals(identity, rng, [0, 0]);
    expect(out).toEqual([normQuantile(twin.next()), normQuantile(twin.next())]);
    const zeros: Rng = { next: () => 0, uint32: () => 0, int: () => 0 };
    const extreme = correlatedNormals(identity, zeros, [0, 0]);
    for (const value of extreme) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeLessThan(-8);
    }
  });
});
