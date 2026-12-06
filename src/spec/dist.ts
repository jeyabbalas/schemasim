/** From the distribution keys of a specification to a distribution object. */
import {
  beta,
  binomial,
  discreteUniform,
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

/** Parameters that mean something only once a family is named with `dist`. */
const ORPHAN_KEYS = ['shape', 'scale', 'rate', 'alpha', 'beta', 'size', 'prob', 'df'] as const;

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
  /** Dates: the period they are drawn from by default, which is where a side left open ends (not at the calendar's). */
  window?: readonly [number, number];
  /** A range the values are kept within whatever the family (the cell of a joint table): it cuts the distribution, and narrows the entry's own min and max. */
  within?: { min?: Quantity; max?: Quantity };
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
  let min = quantity('min', spec.min);
  let max = quantity('max', spec.max);
  let withinMin = quantity('min', ctx.within?.min);
  let withinMax = quantity('max', ctx.within?.max);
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
  if (withinMin !== undefined && withinMax !== undefined && !(withinMin <= withinMax)) {
    issues.error(path, 'bad-range', `min (${ctx.within?.min}) must not lie above max (${ctx.within?.max}).`);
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
    // A count of something; not a date, whose day number is a whole number only in the way it is stored.
    else if (mean !== undefined && ctx.integers && !ctx.date) family = 'poisson';
    else if (mean !== undefined || median !== undefined || sd !== undefined || q1 !== undefined || ORPHAN_KEYS.some((key) => spec[key] !== undefined)) {
      // Half a pair, or parameters of a family that nobody named ("shape" and "scale" without "dist").
      const orphans = ORPHAN_KEYS.filter((key) => spec[key] !== undefined);
      issues.error(
        path,
        'incomplete-distribution',
        'Not enough to choose a distribution.',
        orphans.length > 0
          ? `Name the family that "${orphans.join('", "')}" belong${orphans.length === 1 ? 's' : ''} to with "dist".`
          : 'Give mean and sd, or median and iqr, or name a family with "dist".',
      );
      return undefined;
    } else {
      // Only bounds. With no distribution of its own to cut, the range of a joint table's cell is the range itself.
      let lowText = spec.min;
      let highText = spec.max;
      if (withinMin !== undefined && (min === undefined || withinMin > min)) {
        min = withinMin;
        lowText = ctx.within?.min;
      }
      if (withinMax !== undefined && (max === undefined || withinMax < max)) {
        max = withinMax;
        highText = ctx.within?.max;
      }
      withinMin = withinMax = undefined;
      if (min !== undefined && max !== undefined && min > max) {
        issues.error(path, 'bad-range', `The range ${ctx.within?.min ?? '…'} to ${ctx.within?.max ?? '…'} lies outside the variable's own min and max (${spec.min ?? '…'} to ${spec.max ?? '…'}).`);
        return undefined;
      }
      if (ctx.date) {
        // For a date: every day between them is equally likely.
        family = 'uniform';
      } else {
        // The default distribution, between them.
        const built: BuiltDistribution = {
          label: lowText !== undefined && highText !== undefined ? `uniform between ${lowText} and ${highText}` : `uniform between ${lowText ?? 'the lowest'} and ${highText ?? 'the highest'} allowed value`,
        };
        if (min !== undefined) built.min = min;
        if (max !== undefined) built.max = max;
        return built;
      }
    }
  }

  const need = (what: string): undefined => {
    issues.error(path, 'incomplete-distribution', `A ${family} distribution needs ${what}.`);
    return undefined;
  };
  // A side the entry leaves open, where the family needs the range: what the schema allows. For a date that is
  // the calendar, so the period dates are drawn from by default takes its place — or, when the bound that is
  // given lies beyond that period, one of the same length that ends (or starts) at the bound.
  const open = (side: 'low' | 'high', other: number | undefined): number | undefined => {
    const window = ctx.window;
    if (!window) {
      const bound = side === 'low' ? ctx.lo : ctx.hi;
      return Number.isFinite(bound) ? bound : undefined;
    }
    const length = window[1] - window[0];
    if (side === 'low') return other === undefined || other > window[0] ? window[0] : Math.max(ctx.lo, other - length);
    return other === undefined || other < window[1] ? window[1] : Math.min(ctx.hi, other + length);
  };
  const lower = min ?? open('low', max);
  const upper = max ?? open('high', min);
  let dist: Distribution;
  let label: string;
  let boundsAreParameters = false;
  // Bounds that could not serve as parameters after all (quantiles: a bound inside the outer points) cut instead.
  let cutsAtMin = false;
  let cutsAtMax = false;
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
        if (ctx.integers) {
          // Whole numbers (and days): every one of them from min to max is equally likely, the two ends included.
          const first = Math.ceil(lower);
          const last = Math.floor(upper);
          if (first > last) {
            issues.error(path, 'bad-range', `No whole number lies between min (${round(lower)}) and max (${round(upper)}).`);
            return undefined;
          }
          dist = discreteUniform(first, last);
        } else dist = uniform(lower, upper);
        label = `uniform (${at(lower)} to ${at(upper)})`;
        boundsAreParameters = true;
        break;
      }
      case 'triangular':
      case 'pert': {
        if (lower === undefined || upper === undefined) return need('min and max (the schema leaves the range open)');
        const peak = mode ?? mean ?? median;
        if (peak === undefined) return need('mode (the most likely value)');
        // A most likely date outside the period dates are drawn from by default: the period has to be given.
        if (ctx.window && (min === undefined || max === undefined) && !(peak >= lower && peak <= upper)) {
          return need(`min and max around the most likely date (${at(peak)} lies outside ${at(lower)} to ${at(upper)}, the period used when none is given)`);
        }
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
        // On 0 to 1 unless the entry says otherwise: the range of the schema cuts the distribution, it does not stretch it.
        const from = min ?? 0;
        const to = max ?? 1;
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
        let scale = number('scale');
        if (failed) return undefined;
        if (scale === undefined && sd !== undefined) {
          // sd is the standard deviation of the variable, as for every other family: scale * sqrt(df / (df - 2)).
          if (!(df > 2)) {
            issues.error(
              path,
              'bad-distribution',
              `A t distribution with ${round(df)} degrees of freedom has no standard deviation, so "sd" cannot set its spread.`,
              'Give "scale" instead of "sd" (or more than 2 degrees of freedom).',
            );
            return undefined;
          }
          scale = sd * Math.sqrt((df - 2) / df);
        }
        const centre = mean ?? median ?? 0;
        dist = studentT(df, centre, scale ?? 1);
        label = `t (${round(df)} degrees of freedom, centre ${at(centre)}, scale ${round(scale ?? 1)}${days})`;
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
        // The bins say where the values lie: min and max beside them cut the histogram (below).
        dist = histogram(bins);
        label = `histogram (${bins.length} bins, ${at(dist.min)} to ${at(dist.max)})`;
        break;
      }
      default: {
        const table = spec.quantiles;
        if (table === undefined || table === null || typeof table !== 'object' || Array.isArray(table) || Object.keys(table).length === 0) {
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
        // Close the ends: the given bounds, else the schema's, else a little beyond the outer quantiles. For a date
        // the schema's range is the calendar, which says nothing: a little beyond the outer quantiles, inside it.
        const first = points[0]!;
        const last = points[points.length - 1]!;
        const spread = Math.max(last[1] - first[1], ctx.date ? 1 : Math.abs(last[1]) * 0.1, 1e-9);
        const beyondLow = first[1] - spread * (first[0] > 0 ? Math.max(first[0] * 2, 0.1) : 0);
        const beyondHigh = last[1] + spread * (last[0] < 1 ? Math.max((1 - last[0]) * 2, 0.1) : 0);
        const schemaLow = ctx.date ? Math.max(ctx.lo, beyondLow) : ctx.lo;
        const schemaHigh = ctx.date ? Math.min(ctx.hi, beyondHigh) : ctx.hi;
        const closeLow = min !== undefined && min < first[1] ? min : Number.isFinite(schemaLow) && schemaLow < first[1] ? schemaLow : beyondLow;
        const closeHigh = max !== undefined && max > last[1] ? max : Number.isFinite(schemaHigh) && schemaHigh > last[1] ? schemaHigh : beyondHigh;
        dist = fromQuantiles(points, closeLow, closeHigh);
        label = `quantiles (${points.length} points, ${at(dist.min)} to ${at(dist.max)})`;
        boundsAreParameters = true;
        // A bound that lies inside the outer quantiles cannot close an end: it cuts the distribution there.
        cutsAtMin = min !== undefined && !(min < first[1]);
        cutsAtMax = max !== undefined && !(max > last[1]);
        break;
      }
    }
  } catch (error) {
    issues.error(
      path,
      'bad-distribution',
      (error as Error).message.replace(/^[A-Za-z]+: /, (m) => m),
      family === 'beta' && (min === undefined || max === undefined) ? 'A beta distribution lies between 0 and 1 unless you give "min" and "max".' : undefined,
    );
    return undefined;
  }
  const built: BuiltDistribution = { dist, label: label + note };
  // Bounds that are not parameters of the family cut it; so does the range of a joint table's cell, whatever the family.
  let low = min !== undefined && (!boundsAreParameters || cutsAtMin) ? min : undefined;
  let high = max !== undefined && (!boundsAreParameters || cutsAtMax) ? max : undefined;
  let lowText = spec.min;
  let highText = spec.max;
  if (withinMin !== undefined && (low === undefined || withinMin > low)) {
    low = withinMin;
    lowText = ctx.within?.min;
  }
  if (withinMax !== undefined && (high === undefined || withinMax < high)) {
    high = withinMax;
    highText = ctx.within?.max;
  }
  if (low !== undefined) built.min = low;
  if (high !== undefined) built.max = high;
  if (low !== undefined || high !== undefined) {
    built.label += `, kept ${low !== undefined ? `at or above ${lowText}` : ''}${low !== undefined && high !== undefined ? ' and ' : ''}${high !== undefined ? `at or below ${highText}` : ''}`;
  }
  return built;
}
