/**
 * Small dense linear algebra for Gaussian copulas: checking and repairing correlation
 * matrices, factorising them, and drawing correlated normal variables.
 *
 * Matrices are arrays of rows. Everything here is meant for the handful of variables a
 * person can sensibly correlate by hand, so clarity is preferred over blocked algorithms.
 */

import type { Rng } from '../rng.js';
import { normQuantile } from './special.js';

type ReadonlyMatrix = ReadonlyArray<ReadonlyArray<number>>;

/** The symmetric part (m + mᵀ) / 2, as a fresh matrix. */
function symmetrized(m: ReadonlyMatrix): number[][] {
  const n = m.length;
  const out: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row = new Array<number>(n);
    for (let j = 0; j < n; j++) row[j] = 0.5 * (m[i]![j]! + m[j]![i]!);
    out.push(row);
  }
  return out;
}

/**
 * The Cholesky factor of a symmetric positive-definite matrix: the lower-triangular L with
 * L Lᵀ = m. Only the lower triangle of `m` is read. Returns `null` when the matrix is not
 * (numerically) positive definite, which for a correlation matrix means the correlations
 * are inconsistent or one variable is an exact combination of the others.
 */
export function cholesky(m: ReadonlyMatrix): number[][] | null {
  const n = m.length;
  const l: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (m[i]!.length !== n) return null;
    const row = new Array<number>(n).fill(0);
    for (let j = 0; j <= i; j++) {
      let sum = m[i]![j]!;
      // Row i is still being built, so on the diagonal the other factor is this row itself.
      const other = j < i ? l[j]! : row;
      for (let k = 0; k < j; k++) sum -= row[k]! * other[k]!;
      if (j < i) {
        row[j] = sum / l[j]![j]!;
      } else {
        // A pivot at rounding level is a zero pivot: dividing by it would only amplify noise.
        if (!(sum > 1e-12 * Math.abs(m[i]![i]!))) return null;
        row[j] = Math.sqrt(sum);
      }
    }
    l.push(row);
  }
  return l;
}

/** Eigenvalues (ascending) and matching unit eigenvectors of a symmetric matrix. */
export interface Eigen {
  values: number[];
  /** `vectors[k]` is the eigenvector for `values[k]`. */
  vectors: number[][];
}

/**
 * Eigen-decomposition of a symmetric matrix by cyclic Jacobi rotations (Golub & Van Loan,
 * §8.5): slow for big matrices but simple, and accurate to rounding error for small ones.
 * The input is symmetrised first, so a slightly asymmetric matrix is accepted.
 */
export function symmetricEigen(m: ReadonlyMatrix): Eigen {
  const n = m.length;
  const a = symmetrized(m);
  const v: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row = new Array<number>(n).fill(0);
    row[i] = 1;
    v.push(row);
  }
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    let diag = 0;
    for (let i = 0; i < n; i++) {
      diag += a[i]![i]! * a[i]![i]!;
      for (let j = i + 1; j < n; j++) off += a[i]![j]! * a[i]![j]!;
    }
    if (off <= 1e-32 * (diag + off)) break;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p]![q]!;
        if (apq === 0) continue;
        const theta = (a[q]![q]! - a[p]![p]!) / (2 * apq);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        // a ← Jᵀ a J and v ← v J, for the rotation J in the (p, q) plane.
        for (let k = 0; k < n; k++) {
          const akp = a[k]![p]!;
          const akq = a[k]![q]!;
          a[k]![p] = c * akp - s * akq;
          a[k]![q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p]![k]!;
          const aqk = a[q]![k]!;
          a[p]![k] = c * apk - s * aqk;
          a[q]![k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k]![p]!;
          const vkq = v[k]![q]!;
          v[k]![p] = c * vkp - s * vkq;
          v[k]![q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => a[i]![i]! - a[j]![j]!);
  return {
    values: order.map((i) => a[i]![i]!),
    vectors: order.map((i) => v.map((row) => row[i]!)),
  };
}

/** The smallest eigenvalue of a symmetric matrix; negative when the matrix is not positive semidefinite. */
export function minEigenvalue(m: ReadonlyMatrix): number {
  return m.length === 0 ? NaN : symmetricEigen(m).values[0]!;
}

/** Rebuild a symmetric matrix from an eigen-decomposition, with every eigenvalue raised to at least `floor`. */
function rebuildClipped(eigen: Eigen, floor: number): number[][] {
  const n = eigen.values.length;
  const out: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let k = 0; k < n; k++) {
    const value = Math.max(eigen.values[k]!, floor);
    if (value === 0) continue;
    const vector = eigen.vectors[k]!;
    for (let i = 0; i < n; i++) {
      const row = out[i]!;
      const scaled = value * vector[i]!;
      for (let j = 0; j < n; j++) row[j] = row[j]! + scaled * vector[j]!;
    }
  }
  return out;
}

/**
 * Describe everything that stops `m` from being a correlation matrix; an empty list means
 * it is valid. Entries are compared with tolerance `tol`. Messages number rows and
 * columns from 1.
 */
export function isCorrelationMatrix(m: ReadonlyMatrix, tol = 1e-8): string[] {
  const problems: string[] = [];
  if (!Array.isArray(m) || m.length === 0) return ['the matrix is empty'];
  const n = m.length;
  for (let i = 0; i < n; i++) {
    const row: unknown = m[i];
    if (!Array.isArray(row) || row.length !== n) {
      problems.push(
        `the matrix must be square: there are ${n} rows but row ${i + 1} has ${Array.isArray(row) ? row.length : 'no'} entries`,
      );
    }
  }
  if (problems.length > 0) return problems;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const value: unknown = m[i]![j];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        problems.push(`entry (${i + 1}, ${j + 1}) must be a finite number, got ${String(value)}`);
      }
    }
  }
  if (problems.length > 0) return problems;
  for (let i = 0; i < n; i++) {
    if (Math.abs(m[i]![i]! - 1) > tol) problems.push(`diagonal entry (${i + 1}, ${i + 1}) must be 1, got ${m[i]![i]!}`);
    for (let j = i + 1; j < n; j++) {
      const upper = m[i]![j]!;
      const lower = m[j]![i]!;
      if (Math.abs(upper - lower) > tol) {
        problems.push(`the matrix must be symmetric, but entry (${i + 1}, ${j + 1}) is ${upper} and entry (${j + 1}, ${i + 1}) is ${lower}`);
      }
      for (const [row, col, value] of [
        [i, j, upper],
        [j, i, lower],
      ] as const) {
        if (Math.abs(value) > 1 + tol) problems.push(`entry (${row + 1}, ${col + 1}) must lie between -1 and 1, got ${value}`);
      }
    }
  }
  if (problems.length > 0) return problems;
  const smallest = minEigenvalue(m);
  if (smallest < -tol) {
    problems.push(
      `the correlations cannot all hold at once (the matrix is not positive semidefinite; its smallest eigenvalue is ${smallest.toPrecision(3)})`,
    );
  }
  return problems;
}

/**
 * The nearest valid correlation matrix to a symmetric matrix that is not one — typically a
 * table of pairwise correlations collected from different sources that cannot all hold at
 * once. Higham's alternating projections ("Computing the nearest correlation matrix",
 * IMA J. Numer. Anal. 22, 2002) find the closest matrix in the Frobenius norm; a final
 * step lifts every eigenvalue to at least `floor` and restores the unit diagonal, so the
 * result is strictly positive definite and has a Cholesky factor. A matrix that is
 * already valid is returned unchanged (as a copy).
 */
export function nearestCorrelation(m: ReadonlyMatrix, floor = 1e-8): number[][] {
  const n = m.length;
  let y = symmetrized(m);
  for (let i = 0; i < n; i++) y[i]![i] = 1;
  if (symmetricEigen(y).values[0]! >= floor) return y;

  // Alternate between the positive-semidefinite cone and the unit-diagonal matrices, with
  // Dykstra's correction so that the limit is the nearest point of their intersection.
  const correction: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let iter = 0; iter < 500; iter++) {
    const r = y.map((row, i) => row.map((value, j) => value - correction[i]![j]!));
    const x = rebuildClipped(symmetricEigen(r), 0);
    let change = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        correction[i]![j] = x[i]![j]! - r[i]![j]!;
        const next = i === j ? 1 : x[i]![j]!;
        change = Math.max(change, Math.abs(next - y[i]![j]!));
        y[i]![j] = next;
      }
    }
    if (change < 1e-12) break;
  }

  // The limit sits on the boundary of the cone: lift it just inside and rescale to unit diagonal.
  for (let pass = 0; pass < 10; pass++) {
    const eigen = symmetricEigen(y);
    if (eigen.values[0]! >= floor) break;
    const lifted = rebuildClipped(eigen, 2 * floor);
    const scale = lifted.map((row, i) => 1 / Math.sqrt(row[i]!));
    y = lifted.map((row, i) => row.map((value, j) => value * scale[i]! * scale[j]!));
  }
  y = symmetrized(y);
  for (let i = 0; i < n; i++) y[i]![i] = 1;
  return y;
}

/**
 * The Pearson correlation of two jointly normal variables whose Spearman (rank)
 * correlation is `rho`. A Gaussian copula is parameterised by Pearson correlations of the
 * underlying normals, while the rank correlation is what survives the transformation to
 * the variables' own distributions, so targets given as Spearman correlations are
 * converted with this before use.
 */
export function spearmanToPearson(rho: number): number {
  return 2 * Math.sin((Math.PI * rho) / 6);
}

/** The Pearson correlation of two jointly normal variables whose Kendall's tau is `tau`. */
export function kendallToPearson(tau: number): number {
  return Math.sin((Math.PI * tau) / 2);
}

/** The Spearman correlation implied by a Pearson correlation `r` between jointly normal variables. */
export function pearsonToSpearman(r: number): number {
  return (6 / Math.PI) * Math.asin(r / 2);
}

/** The Kendall's tau implied by a Pearson correlation `r` between jointly normal variables. */
export function pearsonToKendall(r: number): number {
  return (2 / Math.PI) * Math.asin(r);
}

/**
 * Fill `out` with standard normal variables whose correlation matrix is L Lᵀ, where
 * `chol` is the lower-triangular factor L from {@link cholesky}. Uses one uniform draw
 * per variable (by inverse CDF), so the result is a reproducible function of the stream.
 */
export function correlatedNormals<T extends number[] | Float64Array>(chol: ReadonlyMatrix, rng: Rng, out: T): T {
  const n = chol.length;
  for (let i = 0; i < n; i++) {
    // A draw of exactly 0 would map to −Infinity; nudge it to the smallest probability step instead.
    const u = rng.next();
    out[i] = normQuantile(u > 0 ? u : Number.EPSILON / 4);
  }
  // Row i of L only involves the independent draws 0 … i, so filling from the bottom up needs no scratch space.
  for (let i = n - 1; i >= 0; i--) {
    const row = chol[i]!;
    let sum = 0;
    for (let j = 0; j <= i; j++) sum += row[j]! * out[j]!;
    out[i] = sum;
  }
  return out;
}
