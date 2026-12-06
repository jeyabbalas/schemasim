/**
 * Ordinal (proportional odds) and multinomial models.
 *
 * Ordinal: `baseline` gives the probabilities of the levels, in order, in the reference group;
 * a term's odds ratio is that of being in a higher level and applies to every cut-point alike.
 * Multinomial: `baseline` gives the probabilities in the reference group; each level has its own
 * terms, whose odds ratios are against the reference level (the first, unless `reference` says).
 * A special code given a probability beside either model keeps that share of the records; the
 * baseline and the terms then speak about the records that answered.
 */
import { describe, expect, it } from 'vitest';
import {
  DK,
  DONT_KNOW,
  REFUSED,
  RF,
  coded,
  column,
  draw,
  expectNoIssues,
  expectShare,
  expectSpecError,
  expectValid,
  expectWithin,
  faulty,
  integer,
  logistic,
  logit,
  num,
  oddsRatioOf,
  table,
  yesNo,
} from './helpers.js';
import type { Row, SimulationSpec } from './helpers.js';

const N = 40_000;

const shifted = (p: number, ratio: number): number => {
  const o = (p / (1 - p)) * ratio;
  return o / (1 + o);
};

describe('ordinal model', () => {
  const survey = table({
    age: integer(20, 79),
    active: yesNo(),
    health: coded({ 1: 'Poor', 2: 'Fair', 3: 'Good', 4: 'Excellent' }),
  });
  const baseline = { Poor: 0.1, Fair: 0.3, Good: 0.4, Excellent: 0.2 };
  /** P(health above level k) in the reference group, for k = 1, 2, 3. */
  const above = [0.9, 0.6, 0.2];

  it('the baseline gives the probabilities of the levels in the reference group', () => {
    const spec: SimulationSpec = {
      variables: { health: { model: { type: 'ordinal', baseline, terms: [{ variable: 'active', level: 1, oddsRatio: 2.5 }] } } },
    };
    expectNoIssues(survey, spec);
    const rows = draw(survey, spec, N);
    expectValid(survey, rows);
    const reference = rows.filter((row) => row.active === 0);
    Object.values(baseline).forEach((p, index) => {
      expectShare(reference, (row) => row.health === index + 1, p, `level ${index + 1} in the reference group`);
    });
  });

  it('the odds ratio of being in a higher level is the same at every cut-point', () => {
    const spec: SimulationSpec = {
      variables: { health: { model: { type: 'ordinal', baseline, terms: [{ variable: 'active', level: 1, oddsRatio: 2.5 }] } } },
    };
    const rows = draw(survey, spec, N);
    const active = rows.filter((row) => row.active === 1);
    for (const cut of [1, 2, 3]) {
      const higher = (row: Row): boolean => num(row, 'health') > cut;
      const estimate = oddsRatioOf(rows, (row) => row.active === 1, (row) => row.active === 0, higher);
      expectWithin(estimate.estimate, Math.log(2.5), estimate.se, `log odds ratio of a level above ${cut}`);
      expectShare(active, higher, shifted(above[cut - 1]!, 2.5), `share above level ${cut} among the active`);
    }
  });

  it('with a numeric predictor, a logistic regression at each cut-point finds the same odds ratios', () => {
    const spec: SimulationSpec = {
      variables: {
        health: {
          model: {
            type: 'ordinal',
            baseline,
            terms: [
              { variable: 'age', per: 10, center: 50, oddsRatio: 0.8 },
              { variable: 'active', level: 1, oddsRatio: 2 },
            ],
          },
        },
      },
    };
    const rows = draw(survey, spec, N);
    const predictors = rows.map((row) => [(num(row, 'age') - 50) / 10, num(row, 'active')]);
    for (const cut of [1, 2, 3]) {
      const fit = logistic(predictors, rows.map((row) => (num(row, 'health') > cut ? 1 : 0)));
      expectWithin(fit.coef[0]!, logit(above[cut - 1]!), fit.se[0]!, `log-odds of a level above ${cut} in the reference group`);
      expectWithin(fit.coef[1]!, Math.log(0.8), fit.se[1]!, `log odds ratio per 10 years at cut-point ${cut}`);
      expectWithin(fit.coef[2]!, Math.log(2), fit.se[2]!, `log odds ratio of the active at cut-point ${cut}`);
    }
  });

  it('a positive term shifts towards the later levels of `baseline` as written, whatever their codes', () => {
    const schema = table({ treated: yesNo(), response: coded({ H: 'High', L: 'Low', M: 'Medium' }) });
    const spec: SimulationSpec = {
      variables: {
        response: { model: { type: 'ordinal', baseline: { Low: 0.5, Medium: 0.3, High: 0.2 }, terms: [{ variable: 'treated', level: 1, oddsRatio: 3 }] } },
      },
    };
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    const reference = rows.filter((row) => row.treated === 0);
    expectShare(reference, (row) => row.response === 'L', 0.5, 'Low in the reference group');
    expectShare(reference, (row) => row.response === 'M', 0.3, 'Medium in the reference group');
    expectShare(reference, (row) => row.response === 'H', 0.2, 'High in the reference group');
    const treated = rows.filter((row) => row.treated === 1);
    expectShare(treated, (row) => row.response === 'H', shifted(0.2, 3), 'High among the treated');
    expectShare(treated, (row) => row.response === 'L', 1 - shifted(0.5, 3), 'Low among the treated');
  });
});

describe('multinomial model', () => {
  const travel = table({
    age: integer(20, 69),
    urban: yesNo(),
    transport: coded({ 1: 'Car', 2: 'Bus', 3: 'Bicycle' }),
  });
  const baseline = { Car: 0.6, Bus: 0.3, Bicycle: 0.1 };
  const sharesOf = (rows: Row[], expected: number[], group: string): void => {
    ['Car', 'Bus', 'Bicycle'].forEach((label, index) => {
      expectShare(rows, (row) => row.transport === index + 1, expected[index]!, `${label} ${group}`);
    });
  };

  it('the baseline holds in the reference group, and each level gains its own odds ratio against the reference level', () => {
    const spec: SimulationSpec = {
      variables: {
        transport: {
          model: {
            type: 'multinomial',
            baseline,
            levels: {
              Bus: [{ variable: 'urban', level: 1, oddsRatio: 3 }],
              Bicycle: [{ variable: 'urban', level: 1, oddsRatio: 2 }],
            },
          },
        },
      },
    };
    expectNoIssues(travel, spec);
    const rows = draw(travel, spec, N);
    expectValid(travel, rows);
    sharesOf(rows.filter((row) => row.urban === 0), [0.6, 0.3, 0.1], 'outside towns (reference)');
    // In towns the weights are 0.6 : 0.3 × 3 : 0.1 × 2.
    sharesOf(rows.filter((row) => row.urban === 1), [0.6 / 1.7, 0.9 / 1.7, 0.2 / 1.7], 'in towns');
  });

  it('a level without terms keeps its baseline odds against the reference level', () => {
    const spec: SimulationSpec = {
      variables: { transport: { model: { type: 'multinomial', baseline, levels: { Bus: [{ variable: 'urban', level: 1, oddsRatio: 3 }] } } } },
    };
    const rows = draw(travel, spec, N);
    sharesOf(rows.filter((row) => row.urban === 1), [0.6 / 1.6, 0.9 / 1.6, 0.1 / 1.6], 'in towns');
  });

  it('`reference` names another reference level: the same model written against "Bicycle" gives the same shares', () => {
    const spec: SimulationSpec = {
      variables: {
        transport: {
          model: {
            type: 'multinomial',
            baseline,
            reference: 'Bicycle',
            levels: {
              Car: [{ variable: 'urban', level: 1, oddsRatio: 0.5 }],
              Bus: [{ variable: 'urban', level: 1, oddsRatio: 1.5 }],
            },
          },
        },
      },
    };
    expectNoIssues(travel, spec);
    const rows = draw(travel, spec, N);
    sharesOf(rows.filter((row) => row.urban === 0), [0.6, 0.3, 0.1], 'outside towns (reference)');
    // Weights in towns: 0.6 × 0.5 : 0.3 × 1.5 : 0.1 — the ratios 3 and 2 against "Car" again.
    sharesOf(rows.filter((row) => row.urban === 1), [0.3 / 0.85, 0.45 / 0.85, 0.1 / 0.85], 'in towns');
  });

  it('a logistic regression of each level against the reference level finds its odds ratios again', () => {
    const spec: SimulationSpec = {
      variables: {
        transport: {
          model: {
            type: 'multinomial',
            baseline,
            levels: {
              Bus: [
                { variable: 'urban', level: 1, oddsRatio: 3 },
                { variable: 'age', per: 10, center: 40, oddsRatio: 0.8 },
              ],
              Bicycle: [
                { variable: 'urban', level: 1, oddsRatio: 2 },
                { variable: 'age', per: 10, center: 40, oddsRatio: 0.6 },
              ],
            },
          },
        },
      },
    };
    const rows = draw(travel, spec, 60_000);
    const against = (level: number, label: string, start: number, urban: number, age: number): void => {
      const pair = rows.filter((row) => row.transport === 1 || row.transport === level);
      const fit = logistic(
        pair.map((row) => [num(row, 'urban'), (num(row, 'age') - 40) / 10]),
        column(pair, 'transport').map((value) => (value === level ? 1 : 0)),
      );
      expectWithin(fit.coef[0]!, Math.log(start), fit.se[0]!, `${label} against Car: log baseline odds`);
      expectWithin(fit.coef[1]!, Math.log(urban), fit.se[1]!, `${label} against Car: log odds ratio of living in a town`);
      expectWithin(fit.coef[2]!, Math.log(age), fit.se[2]!, `${label} against Car: log odds ratio per 10 years`);
    };
    against(2, 'Bus', 0.3 / 0.6, 3, 0.8);
    against(3, 'Bicycle', 0.1 / 0.6, 2, 0.6);
  });
});

describe('special codes beside an ordinal or multinomial model', () => {
  // The baseline names the substantive levels. A special code given a probability beside the
  // model keeps that share of the records, whatever the terms say; the model decides among the
  // records that answered.
  const survey = table({
    active: yesNo(),
    health: coded({ 1: 'Poor', 2: 'Fair', 3: 'Good', 4: 'Excellent' }, REFUSED),
    transport: coded({ 1: 'Car', 2: 'Bus', 3: 'Bicycle' }, DONT_KNOW),
  });
  const health: NonNullable<SimulationSpec['variables']>[string] = {
    model: { type: 'ordinal', baseline: { Poor: 0.1, Fair: 0.3, Good: 0.4, Excellent: 0.2 }, terms: [{ variable: 'active', level: 1, oddsRatio: 2.5 }] },
  };
  const transport: NonNullable<SimulationSpec['variables']>[string] = {
    model: {
      type: 'multinomial',
      baseline: { Car: 0.6, Bus: 0.3, Bicycle: 0.1 },
      levels: { Bus: [{ variable: 'active', level: 1, oddsRatio: 3 }], Bicycle: [{ variable: 'active', level: 1, oddsRatio: 2 }] },
    },
  };
  /** P(health above level k) in the reference group, for k = 1, 2, 3. */
  const above = [0.9, 0.6, 0.2];

  it('without probabilities beside the model, no record holds a special code', () => {
    const rows = draw(survey, { variables: { health, transport } }, 5000);
    expectValid(survey, rows);
    expect(rows.some((row) => row.health === RF || row.transport === DK)).toBe(false);
  });

  it('a code given a probability keeps that share whatever the terms say; the baseline and the odds ratios hold among those who answered', () => {
    const spec: SimulationSpec = {
      variables: { health: { probabilities: { '-999': 0.05 }, ...health }, transport: { probabilities: { '-888': 0.2 }, ...transport } },
    };
    expectNoIssues(survey, spec);
    const rows = draw(survey, spec, N);
    expectValid(survey, rows);
    for (const active of [0, 1]) {
      const group = rows.filter((row) => row.active === active);
      const who = active === 1 ? 'the active' : 'the reference group';
      expectShare(group, (row) => row.health === RF, 0.05, `health refused in ${who}`);
      expectShare(group, (row) => row.transport === DK, 0.2, `transport not known in ${who}`);
      const rated = group.filter((row) => row.health !== RF);
      for (const cut of [1, 2, 3]) {
        const expected = active === 1 ? shifted(above[cut - 1]!, 2.5) : above[cut - 1]!;
        expectShare(rated, (row) => num(row, 'health') > cut, expected, `health above level ${cut} among those of ${who} who answered`);
      }
      const travelling = group.filter((row) => row.transport !== DK);
      const expected = active === 1 ? [0.6 / 1.7, 0.9 / 1.7, 0.2 / 1.7] : [0.6, 0.3, 0.1];
      ['Car', 'Bus', 'Bicycle'].forEach((label, index) => {
        expectShare(travelling, (row) => row.transport === index + 1, expected[index]!, `${label} among those of ${who} who answered`);
      });
    }
  });

  it('probabilities of substantive levels beside such a model would have no effect: that is an error (conflict)', () => {
    expectSpecError(survey, { variables: { health: { probabilities: { Poor: 0.5, '-999': 0.05 }, ...health } } }, 'conflict', 'variables.health');
    expectSpecError(survey, { variables: { transport: { weights: { Car: 2, Bus: 1 }, ...transport } } }, 'conflict', 'variables.transport');
  });

  it('`values` beside such a model would have no effect either (conflict)', () => {
    expectSpecError(survey, faulty({ variables: { health: { values: [1, 2], ...health } } }), 'conflict', 'variables.health');
  });

  it('special codes that take every record leave nothing for the model: an error', () => {
    expectSpecError(survey, { variables: { health: { probabilities: { '-999': 1 }, ...health } } }, 'bad-model', 'variables.health');
  });
});
