import { describe, expect, it } from 'vitest';
import { beta, gamma, lognormal, negativeBinomial, normal, poisson, weibull } from '../../src/stats/distributions.js';
import {
  betaFromMeanSd,
  gammaFromMeanSd,
  lognormalFromMeanSd,
  lognormalFromMedianIqr,
  lognormalFromQuantiles,
  negativeBinomialFromMeanSd,
  normalFromMedianIqr,
  normalFromQuantiles,
  poissonFromMean,
  weibullFromMeanSd,
} from '../../src/stats/fit.js';
import { expectClose } from './helpers.js';

/** Assert that a fitter rejects its input with a RangeError carrying the given message. */
function rejects(build: () => unknown, message: RegExp): void {
  expect(build).toThrow(RangeError);
  expect(build).toThrow(message);
}

describe('normal fitters', () => {
  it('normalFromMedianIqr reproduces the median and the quartiles', () => {
    const fit = normalFromMedianIqr(50, 40, 60);
    expect(fit.mean).toBe(50);
    expectClose(fit.sd, 20 / 1.3489795003921634, 1e-15, 'sd = IQR / 1.349');
    const dist = normal(fit.mean, fit.sd);
    expectClose(dist.quantile(0.25), 40, 1e-14, 'lower quartile');
    expectClose(dist.quantile(0.75), 60, 1e-14, 'upper quartile');
    // Quartiles that are not symmetric about the median: the median is kept, and so is the width.
    const skewed = normalFromMedianIqr(50, 45, 65);
    expect(skewed.mean).toBe(50);
    const fitted = normal(skewed.mean, skewed.sd);
    expectClose(fitted.quantile(0.75) - fitted.quantile(0.25), 20, 1e-14, 'interquartile range');
  });

  it('normalFromQuantiles passes through both points, in either order', () => {
    const fit = normalFromQuantiles(0.05, 10, 0.95, 30);
    expectClose(fit.mean, 20, 1e-15, 'mean');
    expectClose(fit.sd, 10 / 1.6448536269514722, 1e-15, 'sd');
    const reversed = normalFromQuantiles(0.95, 30, 0.05, 10);
    expectClose(reversed.mean, fit.mean, 1e-15, 'mean with the points swapped');
    expectClose(reversed.sd, fit.sd, 1e-15, 'sd with the points swapped');
    for (const [p1, x1, p2, x2] of [
      [0.1, 5, 0.5, 9],
      [0.001, -3, 0.002, -2.5],
      [0.6, 1e6, 0.99, 1.5e6],
    ] as const) {
      const params = normalFromQuantiles(p1, x1, p2, x2);
      const dist = normal(params.mean, params.sd);
      expectClose(dist.quantile(p1), x1, 1e-12, `quantile(${p1})`);
      expectClose(dist.quantile(p2), x2, 1e-12, `quantile(${p2})`);
    }
  });

  it('reject impossible summaries', () => {
    rejects(() => normalFromMedianIqr(50, 60, 40), /^normal: the lower quartile must be below the upper quartile, got 60 and 40$/);
    rejects(() => normalFromMedianIqr(50, 40, 40), /^normal: the lower quartile must be below the upper quartile, got 40 and 40$/);
    rejects(() => normalFromMedianIqr(50, 55, 60), /^normal: the median \(50\) must lie between the quartiles \(55 and 60\)$/);
    rejects(() => normalFromMedianIqr(NaN, 40, 60), /^normal: median must be a finite number, got NaN$/);
    rejects(() => normalFromMedianIqr(50, 40, Infinity), /^normal: the upper quartile must be a finite number, got Infinity$/);
    rejects(() => normalFromQuantiles(0, 1, 0.5, 2), /^normal: the first probability must lie strictly between 0 and 1, got 0$/);
    rejects(() => normalFromQuantiles(0.5, 1, 1, 2), /^normal: the second probability must lie strictly between 0 and 1, got 1$/);
    rejects(() => normalFromQuantiles(0.5, 1, 0.5, 2), /^normal: the two quantiles must be at different probabilities, got 0\.5 twice$/);
    rejects(
      () => normalFromQuantiles(0.2, 5, 0.8, 3),
      /^normal: the quantile at the higher probability must have the higher value, got 5 at 0\.2 and 3 at 0\.8$/,
    );
    rejects(
      () => normalFromQuantiles(0.2, 3, 0.8, 3),
      /^normal: the quantile at the higher probability must have the higher value, got 3 at 0\.2 and 3 at 0\.8$/,
    );
    rejects(() => normalFromQuantiles(0.2, NaN, 0.8, 3), /^normal: the first value must be a finite number, got NaN$/);
  });
});

describe('lognormal fitters', () => {
  it('lognormalFromMeanSd reproduces the mean and standard deviation on the natural scale', () => {
    for (const [mean, sd] of [
      [10, 5],
      [0.001, 2],
      [1e6, 1],
      [3.5, 3.5],
    ] as const) {
      const fit = lognormalFromMeanSd(mean, sd);
      const dist = lognormal(fit.meanlog, fit.sdlog);
      expectClose(dist.mean, mean, 1e-13, `mean of lognormal fitted to (${mean}, ${sd})`);
      expectClose(dist.sd, sd, 1e-9, `sd of lognormal fitted to (${mean}, ${sd})`);
    }
    // A tiny coefficient of variation must not be lost to rounding: sdlog ≈ sd / mean.
    expectClose(lognormalFromMeanSd(1e6, 1).sdlog, 1e-6, 1e-11, 'sdlog for a narrow distribution');
  });

  it('lognormalFromMedianIqr honours the median and takes the spread from the quartile ratio', () => {
    const fit = lognormalFromMedianIqr(8, 5, 12.8);
    const dist = lognormal(fit.meanlog, fit.sdlog);
    expectClose(dist.quantile(0.25), 5, 1e-13, 'lower quartile');
    expectClose(dist.quantile(0.5), 8, 1e-14, 'median');
    expectClose(dist.quantile(0.75), 12.8, 1e-13, 'upper quartile');
    const lopsided = lognormalFromMedianIqr(8, 5, 14);
    const fitted = lognormal(lopsided.meanlog, lopsided.sdlog);
    expectClose(fitted.quantile(0.5), 8, 1e-14, 'median');
    expectClose(fitted.quantile(0.75) / fitted.quantile(0.25), 14 / 5, 1e-13, 'quartile ratio');
  });

  it('lognormalFromQuantiles passes through both points', () => {
    for (const [p1, x1, p2, x2] of [
      [0.1, 2, 0.9, 30],
      [0.95, 400, 0.5, 120],
      [0.01, 1e-6, 0.02, 2e-6],
    ] as const) {
      const fit = lognormalFromQuantiles(p1, x1, p2, x2);
      const dist = lognormal(fit.meanlog, fit.sdlog);
      expectClose(dist.quantile(p1), x1, 1e-12, `quantile(${p1})`);
      expectClose(dist.quantile(p2), x2, 1e-12, `quantile(${p2})`);
    }
  });

  it('reject impossible summaries', () => {
    rejects(() => lognormalFromMeanSd(0, 1), /^lognormal: mean must be a positive number, got 0$/);
    rejects(() => lognormalFromMeanSd(-3, 1), /^lognormal: mean must be a positive number, got -3$/);
    rejects(() => lognormalFromMeanSd(1, 0), /^lognormal: sd must be a positive number, got 0$/);
    rejects(() => lognormalFromMedianIqr(8, 0, 12), /^lognormal: the lower quartile must be a positive number, got 0$/);
    rejects(() => lognormalFromMedianIqr(8, -1, 12), /^lognormal: the lower quartile must be a positive number, got -1$/);
    rejects(() => lognormalFromMedianIqr(8, 9, 12), /^lognormal: the median \(8\) must lie between the quartiles \(9 and 12\)$/);
    rejects(() => lognormalFromQuantiles(0.1, -2, 0.9, 30), /^lognormal: the first value must be a positive number, got -2$/);
    rejects(() => lognormalFromQuantiles(0.1, 2, 0.9, 0), /^lognormal: the quantile at the higher probability must have the higher value/);
    rejects(() => lognormalFromQuantiles(0.1, 2, 1.5, 30), /^lognormal: the second probability must lie strictly between 0 and 1, got 1\.5$/);
  });
});

describe('gamma, beta and Weibull fitters', () => {
  it('gammaFromMeanSd reproduces the mean and standard deviation', () => {
    expect(gammaFromMeanSd(12, 4)).toEqual({ shape: 9, rate: 0.75 });
    for (const [mean, sd] of [
      [12, 4],
      [0.02, 0.5],
      [1e5, 3],
    ] as const) {
      const fit = gammaFromMeanSd(mean, sd);
      const dist = gamma(fit.shape, fit.rate);
      expectClose(dist.mean, mean, 1e-14, `mean of gamma fitted to (${mean}, ${sd})`);
      expectClose(dist.sd, sd, 1e-14, `sd of gamma fitted to (${mean}, ${sd})`);
    }
    rejects(() => gammaFromMeanSd(0, 1), /^gamma: mean must be a positive number, got 0$/);
    rejects(() => gammaFromMeanSd(1, 0), /^gamma: sd must be a positive number, got 0$/);
    rejects(() => gammaFromMeanSd(1, Infinity), /^gamma: sd must be a positive number, got Infinity$/);
  });

  it('betaFromMeanSd reproduces the mean and standard deviation on any interval', () => {
    const unit = betaFromMeanSd(0.3, 0.1);
    expectClose(unit.alpha, 6, 1e-13, 'alpha');
    expectClose(unit.beta, 14, 1e-13, 'beta');
    expect([unit.min, unit.max]).toEqual([0, 1]);
    for (const [mean, sd, min, max] of [
      [25, 10, 0, 100],
      [-2, 1, -5, 5],
      [0.5, 0.49, 0, 1],
      [1e-3, 1e-4, 0, 1],
    ] as const) {
      const fit = betaFromMeanSd(mean, sd, min, max);
      const dist = beta(fit.alpha, fit.beta, fit.min, fit.max);
      expectClose(dist.mean, mean, 1e-12, `mean of beta fitted to (${mean}, ${sd}) on [${min}, ${max}]`);
      expectClose(dist.sd, sd, 1e-11, `sd of beta fitted to (${mean}, ${sd}) on [${min}, ${max}]`);
    }
  });

  it('betaFromMeanSd explains what a bounded variable cannot do', () => {
    rejects(() => betaFromMeanSd(0.3, 0.5), /^beta: sd = 0\.5 is too large for a mean of 0\.3 on \[0, 1\]; it must be below 0\.458257569495584$/);
    rejects(() => betaFromMeanSd(0.5, 0.5), /^beta: sd = 0\.5 is too large for a mean of 0\.5 on \[0, 1\]; it must be below 0\.5$/);
    rejects(() => betaFromMeanSd(50, 60, 0, 100), /^beta: sd = 60 is too large for a mean of 50 on \[0, 100\]; it must be below 50$/);
    rejects(() => betaFromMeanSd(1.2, 0.1), /^beta: mean must lie strictly between min and max, got mean = 1\.2 with min = 0 and max = 1$/);
    rejects(() => betaFromMeanSd(0, 0.1), /^beta: mean must lie strictly between min and max, got mean = 0 with min = 0 and max = 1$/);
    rejects(() => betaFromMeanSd(0.5, 0.1, 1, 1), /^beta: min must be less than max, got min = 1 and max = 1$/);
    rejects(() => betaFromMeanSd(0.5, 0), /^beta: sd must be a positive number, got 0$/);
    rejects(() => betaFromMeanSd(NaN, 0.1), /^beta: mean must be a finite number, got NaN$/);
  });

  it('weibullFromMeanSd solves for the shape and reproduces both moments', () => {
    // The mean and sd of a Weibull with shape 1.8 and scale 30.
    const known = weibullFromMeanSd(26.678601973566387, 15.336803628467822);
    expectClose(known.shape, 1.8, 1e-12, 'shape');
    expectClose(known.scale, 30, 1e-12, 'scale');
    // Mean equal to sd is the exponential distribution.
    const exponentialLike = weibullFromMeanSd(7, 7);
    expectClose(exponentialLike.shape, 1, 1e-12, 'shape when sd equals the mean');
    expectClose(exponentialLike.scale, 7, 1e-12, 'scale when sd equals the mean');
    for (const cv of [0.01, 0.05, 0.3, 1, 2.5, 10, 1000]) {
      const fit = weibullFromMeanSd(40, 40 * cv);
      const dist = weibull(fit.shape, fit.scale);
      expectClose(dist.mean, 40, 1e-11, `mean for a coefficient of variation of ${cv}`);
      expectClose(dist.sd, 40 * cv, 1e-9, `sd for a coefficient of variation of ${cv}`);
    }
    rejects(() => weibullFromMeanSd(1, 1e-12), /^weibull: cannot match mean = 1 with sd = 1e-12; the ratio sd \/ mean \(1e-12\) is outside the range/);
    rejects(() => weibullFromMeanSd(1, 1e16), /^weibull: cannot match mean = 1 with sd = 10000000000000000;/);
    rejects(() => weibullFromMeanSd(0, 1), /^weibull: mean must be a positive number, got 0$/);
    rejects(() => weibullFromMeanSd(1, -1), /^weibull: sd must be a positive number, got -1$/);
  });
});

describe('count fitters', () => {
  it('poissonFromMean uses the mean as the rate', () => {
    expect(poissonFromMean(4.2)).toEqual({ rate: 4.2 });
    expect(poisson(poissonFromMean(4.2).rate).mean).toBe(4.2);
    rejects(() => poissonFromMean(0), /^poisson: mean must be a positive number, got 0$/);
    rejects(() => poissonFromMean(-1), /^poisson: mean must be a positive number, got -1$/);
    rejects(() => poissonFromMean(NaN), /^poisson: mean must be a positive number, got NaN$/);
  });

  it('negativeBinomialFromMeanSd reproduces the mean and standard deviation of an overdispersed count', () => {
    const fit = negativeBinomialFromMeanSd(10, 5);
    expectClose(fit.prob, 0.4, 1e-15, 'prob');
    expectClose(fit.size, 20 / 3, 1e-14, 'size');
    for (const [mean, sd] of [
      [10, 5],
      [0.3, 2],
      [2500, 51],
      [4, 2.0001],
    ] as const) {
      const params = negativeBinomialFromMeanSd(mean, sd);
      const dist = negativeBinomial(params.size, params.prob);
      expectClose(dist.mean, mean, 1e-10, `mean of negative binomial fitted to (${mean}, ${sd})`);
      expectClose(dist.sd, sd, 1e-12, `sd of negative binomial fitted to (${mean}, ${sd})`);
    }
  });

  it('negativeBinomialFromMeanSd requires more variance than a Poisson has', () => {
    rejects(() => negativeBinomialFromMeanSd(10, 3), /^negativeBinomial: the variance \(sd² = 9\) must be greater than the mean \(10\); when they are equal use a Poisson/);
    rejects(() => negativeBinomialFromMeanSd(4, 2), /^negativeBinomial: the variance \(sd² = 4\) must be greater than the mean \(4\)/);
    rejects(() => negativeBinomialFromMeanSd(0, 2), /^negativeBinomial: mean must be a positive number, got 0$/);
    rejects(() => negativeBinomialFromMeanSd(4, 0), /^negativeBinomial: sd must be a positive number, got 0$/);
  });
});
