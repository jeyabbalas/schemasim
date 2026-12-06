/** From the distribution keys of a specification to a distribution object. */
import {
  beta,
  binomial,
  exponential,
  fromQuantiles,
  gamma,
  geometric,
  histogram,
  logistic,
  lognormal,
  negativeBinomial,
  normal,
  pert,
  poisson,
  studentT,
  triangular,
  uniform,
  weibull,
  type Distribution,
} from '../stats/distributions.js';
import {
  betaFromMeanSd,
  gammaFromMeanSd,
  lognormalFromMeanSd,
  lognormalFromMedianIqr,
  negativeBinomialFromMeanSd,
  normalFromMedianIqr,
  weibullFromMeanSd,
} from '../stats/fit.js';
import type { Issues } from './issues.js';
import type { DistributionSpec, Quantity } from './types.js';

const DISTRIBUTION_KEYS = [
  'dist',
  'mean',
  'sd',
  'median',
  'iqr',
  'min',
  'max',
  'mode',
  'meanlog',
  'sdlog',
  'shape',
  'scale',
  'rate',
  'alpha',
  'beta',
  'size',
  'prob',
  'df',
  'bins',
  'quantiles',
] as const;

export const DISTRIBUTION_NAMES = [
  'normal',
  'lognormal',
  'uniform',
  'triangular',
  'pert',
  'exponential',
  'gamma',
  'beta',
  'weibull',
  'logistic',
  't',
  'poisson',
  'binomial',
  'negbinomial',
  'geometric',
  'histogram',
  'quantiles',
] as const;

/** Does the specification say anything about a distribution? (`min`/`max` alone count: they bound the default.) */
export function hasDistribution(spec: object): boolean {
  return DISTRIBUTION_KEYS.some((key) => (spec as Record<string, unknown>)[key] !== undefined);
}

export function distributionKeys(): readonly string[] {
  return DISTRIBUTION_KEYS;
}

export interface DistContext {
  /** Where the specification is, for messages. */
  path: string;
  issues: Issues;
  /** Convert an ISO date to the variable's number (date variables); undefined otherwise. */
  date?: (text: string) => number;
  /** The values are whole numbers. */
  integers: boolean;
  /** The range the schema allows (may be infinite on either side). */
  lo: number;
  hi: number;
}

export interface BuiltDistribution {
  /** Undefined when only bounds were given: the default (uniform) applies between them. */
  dist?: Distribution;
  /** Truncation bounds asked for (where `min`/`max` are not parameters of the family). */
  min?: number;
  max?: number;
  /** For the report, e.g. `normal (mean 55, sd 8)`. */
  label: string;
}

const round = (x: number): string => (Number.isInteger(x) ? String(x) : String(Number(x.toPrecision(4))));

/**
 * Build the distribution a specification describes. Problems are reported to `ctx.issues`
 * and make the result undefined.
 */
export function buildDistribution(spec: DistributionSpec, ctx: DistContext): BuiltDistribution | undefined {
  const { issues, path } = ctx;
  let failed = false;
  const quantity = (key: string, value: Quantity | undefined): number | undefined => {
    if (value === undefined) return undefined;
    if (typeof value === 'number') {
      if (Number.isFinite(value)) return value;
    } else if (typeof value === 'string') {
      if (ctx.date) {
        const day = ctx.date(value);
        if (!Number.isNaN(day)) return day;
        issues.error(`${path}.${key}`, 'bad-date', `"${value}" is not a date this variable can hold.`, 'Write dates as YYYY-MM-DD.');
        failed = true;
        return undefined;
      }
      if (value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
    }
    issues.error(`${path}.${key}`, 'bad-number', `${key} must be a number${ctx.date ? ' or a date' : ''}, not ${JSON.stringify(value)}.`);
    failed = true;
    return undefined;
  };
  const number = (key: keyof DistributionSpec): number | undefined => {
    const value = spec[key];
    if (value === undefined) return undefined;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    issues.error(`${path}.${key}`, 'bad-number', `${key} must be a number, not ${JSON.stringify(value)}.`);
    failed = true;
    return undefined;
  };

  const mean = quantity('mean', spec.mean);
  const median = quantity('median', spec.median);
  const mode = quantity('mode', spec.mode);
  const min = quantity('min', spec.min);
  const max = quantity('max', spec.max);
  const sd = number('sd');
  let q1: number | undefined;
  let q3: number | undefined;
  if (spec.iqr !== undefined) {
    if (!Array.isArray(spec.iqr) || spec.iqr.length !== 2) {
      issues.error(`${path}.iqr`, 'bad-iqr', 'iqr must be the two quartiles: [lower, upper].');
      failed = true;
    } else {
      q1 = quantity('iqr', spec.iqr[0]);
      q3 = quantity('iqr', spec.iqr[1]);
    }
  }
  if (failed) return undefined;
  if (min !== undefined && max !== undefined && !(min < max)) {
    issues.error(path, 'bad-range', `min (${spec.min}) must be below max (${spec.max}).`);
    return undefined;
  }

  // Which family?
  let family = spec.dist;
  if (family !== undefined && !(DISTRIBUTION_NAMES as readonly string[]).includes(family)) {
    issues.error(`${path}.dist`, 'unknown-distribution', `Unknown distribution "${String(family)}".`, `Known: ${DISTRIBUTION_NAMES.join(', ')}.`);
    return undefined;
  }
  let note = '';
  if (family === undefined) {
    if (spec.bins !== undefined) family = 'histogram';
    else if (spec.quantiles !== undefined) family = 'quantiles';
    else if (mean !== undefined && sd !== undefined) family = 'normal';
    else if (median !== undefined && q1 !== undefined && q3 !== undefined) {
      // Quartiles at equal distances from the median: symmetric. A longer upper side: right-skewed.
      const lower = median - q1;
      const upper = q3 - median;
      const skewed = upper > lower * 1.15 && q1 > 0;
      family = skewed ? 'lognormal' : 'normal';
      note = skewed ? ' (chosen because the upper quartile lies further from the median than the lower)' : '';
    } else if (spec.meanlog !== undefined || spec.sdlog !== undefined) family = 'lognormal';
    else if (mode !== undefined) family = 'pert';
    else if (mean !== undefined && ctx.integers) family = 'poisson';
    else if (mean !== undefined || median !== undefined || sd !== undefined || q1 !== undefined) {
      issues.error(
        path,
        'incomplete-distribution',
        'Not enough to choose a distribution.',
        'Give mean and sd, or median and iqr, or name a family with "dist".',
      );
      return undefined;
    } else {
      // Only bounds: the default distribution, between them.
      const built: BuiltDistribution = { label: `uniform between ${spec.min ?? 'the lowest'} and ${spec.max ?? 'the highest'} allowed value` };
      if (min !== undefined) built.min = min;
      if (max !== undefined) built.max = max;
      return built;
    }
  }

  const need = (what: string): undefined => {
    issues.error(path, 'incomplete-distribution', `A ${family} distribution needs ${what}.`);
    return undefined;
  };
  const lower = min ?? (Number.isFinite(ctx.lo) ? ctx.lo : undefined);
  const upper = max ?? (Number.isFinite(ctx.hi) ? ctx.hi : undefined);
  let dist: Distribution;
  let label: string;
  let boundsAreParameters = false;
  // In labels, a place on the scale of a date variable reads as a date; a spread reads in days.
  const at = (x: number): string => (ctx.date && Number.isFinite(x) ? new Date(Math.round(x) * 86_400_000).toISOString().slice(0, 10) : round(x));
  const days = ctx.date ? ' days' : '';
  try {
    switch (family) {
      case 'normal': {
        if (mean !== undefined && sd !== undefined) {
          dist = normal(mean, sd);
        } else if (median !== undefined && q1 !== undefined && q3 !== undefined) {
          const p = normalFromMedianIqr(median, q1, q3);
          dist = normal(p.mean, p.sd);
        } else if (median !== undefined && sd !== undefined) {
          dist = normal(median, sd);
        } else return need('mean and sd, or median and iqr');
        label = `normal (mean ${at(dist.mean)}, sd ${round(dist.sd)}${days})`;
        break;
      }
      case 'lognormal': {
        const meanlog = number('meanlog');
        const sdlog = number('sdlog');
        if (meanlog !== undefined && sdlog !== undefined) dist = lognormal(meanlog, sdlog);
        else if (median !== undefined && q1 !== undefined && q3 !== undefined) {
          const p = lognormalFromMedianIqr(median, q1, q3);
          dist = lognormal(p.meanlog, p.sdlog);
        } else if (mean !== undefined && sd !== undefined) {
          const p = lognormalFromMeanSd(mean, sd);
          dist = lognormal(p.meanlog, p.sdlog);
        } else if (median !== undefined && sdlog !== undefined) dist = lognormal(Math.log(median), sdlog);
        else return need('mean and sd, or median and iqr, or meanlog and sdlog');
        label = `lognormal (median ${round(dist.quantile(0.5))}, mean ${round(dist.mean)}, sd ${round(dist.sd)})`;
        break;
      }
      case 'uniform': {
        if (lower === undefined || upper === undefined) return need('min and max (the schema leaves the range open)');
        dist = uniform(lower, upper);
        label = `uniform (${at(lower)} to ${at(upper)})`;
        boundsAreParameters = true;
        break;
      }
      case 'triangular':
      case 'pert': {
        if (lower === undefined || upper === undefined) return need('min and max (the schema leaves the range open)');
        const peak = mode ?? mean ?? median;
        if (peak === undefined) return need('mode (the most likely value)');
        dist = family === 'pert' ? pert(lower, peak, upper) : triangular(lower, peak, upper);
        label = `${family} (${at(lower)} to ${at(upper)}, most likely ${at(peak)})`;
        boundsAreParameters = true;
        break;
      }
      case 'exponential': {
        const rate = number('rate');
        if (rate !== undefined) dist = exponential(rate);
        else if (mean !== undefined) dist = exponential(1 / mean);
        else if (median !== undefined) dist = exponential(Math.LN2 / median);
        else return need('mean (or rate, or median)');
        label = `exponential (mean ${round(dist.mean)})`;
        break;
      }
      case 'gamma': {
        const shape = number('shape');
        const rate = number('rate');
        const scale = number('scale');
        if (shape !== undefined && (rate !== undefined || scale !== undefined)) dist = gamma(shape, rate ?? 1 / scale!);
        else if (mean !== undefined && sd !== undefined) {
          const p = gammaFromMeanSd(mean, sd);
          dist = gamma(p.shape, p.rate);
        } else return need('mean and sd, or shape and rate (or scale)');
        label = `gamma (mean ${round(dist.mean)}, sd ${round(dist.sd)})`;
        break;
      }
      case 'beta': {
        const a = number('alpha');
        const b = number('beta');
        const from = lower ?? 0;
        const to = upper ?? 1;
        if (a !== undefined && b !== undefined) dist = beta(a, b, from, to);
        else if (mean !== undefined && sd !== undefined) {
          const p = betaFromMeanSd(mean, sd, from, to);
          dist = beta(p.alpha, p.beta, p.min, p.max);
        } else return need('alpha and beta, or mean and sd');
        label = `beta on ${at(from)} to ${at(to)} (mean ${at(dist.mean)}, sd ${round(dist.sd)}${days})`;
        boundsAreParameters = true;
        break;
      }
      case 'weibull': {
        const shape = number('shape');
        const scale = number('scale');
        if (shape !== undefined && scale !== undefined) dist = weibull(shape, scale);
        else if (shape !== undefined && median !== undefined) dist = weibull(shape, median / Math.LN2 ** (1 / shape));
        else if (mean !== undefined && sd !== undefined) {
          const p = weibullFromMeanSd(mean, sd);
          dist = weibull(p.shape, p.scale);
        } else return need('shape and scale (or shape and median, or mean and sd)');
        label = `weibull (shape ${round(dist.params.shape ?? Number.NaN)}, median ${round(dist.quantile(0.5))})`;
        break;
      }
      case 'logistic': {
        const scale = number('scale') ?? (sd !== undefined ? (sd * Math.sqrt(3)) / Math.PI : undefined);
        const location = mean ?? median;
        if (location === undefined || scale === undefined) return need('mean and sd (or scale)');
        dist = logistic(location, scale);
        label = `logistic (mean ${at(dist.mean)}, sd ${round(dist.sd)}${days})`;
        break;
      }
      case 't': {
        const df = number('df');
        if (df === undefined) return need('df (degrees of freedom)');
        dist = studentT(df, mean ?? median ?? 0, number('scale') ?? sd ?? 1);
        label = `t (${round(df)} degrees of freedom, centre ${at(mean ?? median ?? 0)})`;
        break;
      }
      case 'poisson': {
        const rate = number('rate') ?? mean;
        if (rate === undefined) return need('mean');
        dist = poisson(rate);
        label = `poisson (mean ${round(rate)})`;
        break;
      }
      case 'binomial': {
        const size = number('size');
        const prob = number('prob');
        if (size === undefined || prob === undefined) return need('size (number of trials) and prob');
        dist = binomial(size, prob);
        label = `binomial (${round(size)} trials, probability ${round(prob)})`;
        break;
      }
      case 'negbinomial': {
        const size = number('size');
        const prob = number('prob');
        if (size !== undefined && prob !== undefined) dist = negativeBinomial(size, prob);
        else if (size !== undefined && mean !== undefined) dist = negativeBinomial(size, size / (size + mean));
        else if (mean !== undefined && sd !== undefined) {
          const p = negativeBinomialFromMeanSd(mean, sd);
          dist = negativeBinomial(p.size, p.prob);
        } else return need('mean and sd, or mean and size, or size and prob');
        label = `negative binomial (mean ${round(dist.mean)}, sd ${round(dist.sd)})`;
        break;
      }
      case 'geometric': {
        const prob = number('prob') ?? (mean !== undefined ? 1 / (1 + mean) : undefined);
        if (prob === undefined) return need('prob (or mean)');
        dist = geometric(prob);
        label = `geometric (mean ${round(dist.mean)})`;
        break;
      }
      case 'histogram': {
        if (!Array.isArray(spec.bins) || spec.bins.length === 0) return need('bins: [{ "min": …, "max": …, "weight": … }, …]');
        const bins: Array<{ min: number; max: number; weight: number }> = [];
        spec.bins.forEach((bin, i) => {
          const from = quantity(`bins[${i}].min`, bin?.min);
          const to = quantity(`bins[${i}].max`, bin?.max);
          if (from === undefined || to === undefined || typeof bin.weight !== 'number') {
            if (!failed) issues.error(`${path}.bins[${i}]`, 'bad-bin', 'Each bin needs min, max and weight.');
            failed = true;
            return;
          }
          bins.push({ min: from, max: to, weight: bin.weight });
        });
        if (failed) return undefined;
        dist = histogram(bins);
        label = `histogram (${bins.length} bins, ${at(dist.min)} to ${at(dist.max)})`;
        boundsAreParameters = true;
        break;
      }
      default: {
        const table = spec.quantiles;
        if (table === undefined || typeof table !== 'object' || Object.keys(table).length === 0) {
          return need('quantiles: { "0.25": …, "0.5": …, "0.75": … }');
        }
        const points: Array<[number, number]> = [];
        for (const [key, value] of Object.entries(table)) {
          let p = Number(key.endsWith('%') ? key.slice(0, -1) : key);
          if (key.endsWith('%') || p > 1) p /= 100;
          const x = quantity(`quantiles.${key}`, value);
          if (!(p >= 0 && p <= 1) || x === undefined) {
            if (!failed) issues.error(`${path}.quantiles.${key}`, 'bad-quantile', 'Quantile keys are probabilities between 0 and 1 (or percentages).');
            failed = true;
            continue;
          }
          points.push([p, x]);
        }
        if (failed) return undefined;
        points.sort((a, b) => a[0] - b[0]);
        // Close the ends: the given bounds, else the schema's, else a little beyond the outer quantiles.
        const first = points[0]!;
        const last = points[points.length - 1]!;
        const spread = Math.max(last[1] - first[1], Math.abs(last[1]) * 0.1, 1e-9);
        const closeLow = lower !== undefined && lower < first[1] ? lower : first[1] - spread * (first[0] > 0 ? Math.max(first[0] * 2, 0.1) : 0);
        const closeHigh = upper !== undefined && upper > last[1] ? upper : last[1] + spread * (last[0] < 1 ? Math.max((1 - last[0]) * 2, 0.1) : 0);
        dist = fromQuantiles(points, closeLow, closeHigh);
        label = `quantiles (${points.length} points, ${at(dist.min)} to ${at(dist.max)})`;
        boundsAreParameters = true;
        break;
      }
    }
  } catch (error) {
    issues.error(path, 'bad-distribution', (error as Error).message.replace(/^[A-Za-z]+: /, (m) => m));
    return undefined;
  }
  const built: BuiltDistribution = { dist, label: label + note };
  if (!boundsAreParameters) {
    if (min !== undefined) built.min = min;
    if (max !== undefined) built.max = max;
    if (min !== undefined || max !== undefined) {
      built.label += `, kept ${min !== undefined ? `at or above ${spec.min}` : ''}${min !== undefined && max !== undefined ? ' and ' : ''}${max !== undefined ? `at or below ${spec.max}` : ''}`;
    }
  }
  return built;
}
