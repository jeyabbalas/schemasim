/** Descriptive statistics for the check report. */

export interface Summary {
  n: number;
  mean: number;
  sd: number;
  min: number;
  p5: number;
  p25: number;
  median: number;
  p75: number;
  p95: number;
  max: number;
}

/** The p-quantile of sorted values, with linear interpolation between neighbours. */
export function quantileOf(sorted: Float64Array, p: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  const h = (n - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, n - 1);
  return sorted[lo]! + (h - lo) * (sorted[hi]! - sorted[lo]!);
}

/** Summarise values that are already sorted ascending. */
export function summarize(sorted: Float64Array): Summary {
  const n = sorted.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += sorted[i]!;
  const mean = n > 0 ? sum / n : Number.NaN;
  let squares = 0;
  for (let i = 0; i < n; i++) squares += (sorted[i]! - mean) ** 2;
  return {
    n,
    mean,
    sd: n > 1 ? Math.sqrt(squares / (n - 1)) : 0,
    min: n > 0 ? sorted[0]! : Number.NaN,
    p5: quantileOf(sorted, 0.05),
    p25: quantileOf(sorted, 0.25),
    median: quantileOf(sorted, 0.5),
    p75: quantileOf(sorted, 0.75),
    p95: quantileOf(sorted, 0.95),
    max: n > 0 ? sorted[n - 1]! : Number.NaN,
  };
}

export interface Histogram {
  /** Bin edges: bin i covers [edges[i], edges[i + 1]), the last bin including its upper edge. */
  edges: number[];
  counts: number[];
  /** Values below the first edge or above the last were counted in the end bins. */
  clamped: boolean;
  /** The bin a value falls in (end bins take the tails), or -1 for NaN. */
  binOf(x: number): number;
}

/** A step of the form 1, 2 or 5 × 10^k that is at least `raw`. */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power;
}

/**
 * A histogram of sorted values with round bin edges. The bins span the 0.5th to the 99.5th
 * percentile, so that one extreme value does not squeeze everything else into a single bar;
 * what lies beyond is counted in the end bins. Whole numbers get bins of whole width, one
 * per value when there are few.
 */
export function histogramOf(sorted: Float64Array, integers: boolean, target = 24): Histogram {
  const n = sorted.length;
  let lo = n > 0 ? quantileOf(sorted, 0.005) : 0;
  let hi = n > 0 ? quantileOf(sorted, 0.995) : 1;
  if (integers) {
    lo = Math.floor(lo);
    hi = Math.ceil(hi);
  }
  let step: number;
  let start: number;
  let bins: number;
  if (integers) {
    step = Math.max(1, niceStep((hi - lo + 1) / target));
    start = Math.floor(lo / step) * step - 0.5;
    bins = Math.max(1, Math.ceil((hi + 0.5 - start) / step));
  } else if (!(hi > lo)) {
    step = 1;
    start = lo - 0.5;
    bins = 1;
  } else {
    step = niceStep((hi - lo) / target);
    start = Math.floor(lo / step) * step;
    bins = Math.max(1, Math.ceil((hi - start) / step - 1e-9));
  }
  const edges: number[] = [];
  for (let i = 0; i <= bins; i++) edges.push(Number((start + i * step).toPrecision(12)));
  const binOf = (x: number): number => {
    if (Number.isNaN(x)) return -1;
    const index = Math.floor((x - start) / step);
    return index < 0 ? 0 : index >= bins ? bins - 1 : index;
  };
  const counts = new Array<number>(bins).fill(0);
  for (let i = 0; i < n; i++) counts[binOf(sorted[i]!)]!++;
  const clamped = n > 0 && (sorted[0]! < edges[0]! || sorted[n - 1]! > edges[bins]!);
  const histogram = { edges, counts, clamped } as Histogram;
  // A helper, not data: left out of listings and copies, so that a report that holds the
  // histogram stays plain data (structuredClone, postMessage).
  Object.defineProperty(histogram, 'binOf', { value: binOf });
  return histogram;
}

/** Average ranks (ties share the mean of their positions). */
function ranks(values: Float64Array): Float64Array {
  const n = values.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => values[a]! - values[b]!);
  const out = new Float64Array(n);
  for (let i = 0; i < n; ) {
    let j = i;
    while (j + 1 < n && values[order[j + 1]!] === values[order[i]!]) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k]!] = rank;
    i = j + 1;
  }
  return out;
}

/** Spearman's rank correlation over the pairs where both values are numbers (NaN marks "no value"). */
export function spearman(x: Float64Array, y: Float64Array): { rho: number; n: number } {
  const keep: number[] = [];
  for (let i = 0; i < x.length; i++) if (!Number.isNaN(x[i]!) && !Number.isNaN(y[i]!)) keep.push(i);
  const n = keep.length;
  if (n < 3) return { rho: Number.NaN, n };
  const a = ranks(Float64Array.from(keep, (i) => x[i]!));
  const b = ranks(Float64Array.from(keep, (i) => y[i]!));
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a[i]!;
    meanB += b[i]!;
  }
  meanA /= n;
  meanB /= n;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i]! - meanA;
    const db = b[i]! - meanB;
    ab += da * db;
    aa += da * da;
    bb += db * db;
  }
  return { rho: aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : Number.NaN, n };
}
