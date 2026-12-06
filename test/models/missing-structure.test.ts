/**
 * Missing data and the structure of a record: derived variables, identifiers, and values inside
 * groups and list entries (docs/specification.md, "missing: missing data").
 *
 * "Derived variables follow their inputs. A variable computed by a formula is recomputed from
 * the data as reported, so it is missing exactly when an input is." The general rate applies to
 * "every variable that can hold a missing value, except identifiers and keys, and except
 * derived variables (which go missing through their inputs)".
 */
import { describe, expect, it } from 'vitest';
import {
  DK,
  DONT_KNOW,
  NA,
  NOT_APPLICABLE,
  NOT_RECORDED,
  NR,
  REFUSED,
  RF,
  clusterMean,
  draw,
  entries,
  expectNoIssues,
  expectShare,
  expectValid,
  expectWithin,
  integer,
  list,
  listOf,
  logistic,
  logit,
  measure,
  num,
  record,
  reportedAndComplete,
  table,
} from './helpers.js';
import type { Row, SimulationSpec } from './helpers.js';

const N = 20_000;

describe('derived variables follow their inputs', () => {
  const body = table({
    height: measure(140, 200, NOT_RECORDED),
    weight: measure(40, 150, REFUSED),
    bmi: measure(5, 100, NOT_RECORDED),
  });
  const variables: NonNullable<SimulationSpec['variables']> = {
    height: { mean: 170, sd: 9 },
    weight: { mean: 75, sd: 12 },
    bmi: { decimals: 2, formula: 'weight / (height / 100) ^ 2' },
  };
  const inputMissing = (row: Row): boolean => row.height === NR || row.weight === RF;
  const followsItsInputs = (pairs: Array<{ reported: Row; complete: Row }>): void => {
    for (const { reported, complete } of pairs) {
      if (inputMissing(reported)) {
        expect(reported.bmi, JSON.stringify(reported)).toBe(NR);
      } else {
        expect(reported.bmi, JSON.stringify(reported)).toBe(complete.bmi);
        expect(Math.abs(num(reported, 'bmi') - num(reported, 'weight') / (num(reported, 'height') / 100) ** 2)).toBeLessThanOrEqual(0.005 + 1e-9);
      }
    }
  };

  it('body mass index is missing exactly when height or weight is, and is the formula of the reported values otherwise', () => {
    const spec: SimulationSpec = { variables, missing: { variables: { weight: 0.2, height: 0.1 } } };
    expectNoIssues(body, spec);
    const pairs = reportedAndComplete(body, spec, N);
    expectValid(body, pairs.map((pair) => pair.reported));
    followsItsInputs(pairs);
    expectShare(pairs, (pair) => pair.reported.bmi === NR, 1 - 0.8 * 0.9, 'body mass index missing');
  });

  it('the general rate does not hit a derived variable directly: it goes missing through its inputs only', () => {
    const spec: SimulationSpec = { variables, missing: { rate: 0.2 } };
    const pairs = reportedAndComplete(body, spec, N);
    expectValid(body, pairs.map((pair) => pair.reported));
    followsItsInputs(pairs);
    expectShare(pairs, (pair) => pair.reported.bmi === NR, 1 - 0.8 * 0.8, 'body mass index missing');
  });

  describe('a derived variable whose only special code is "not applicable"', () => {
    const schema = table({
      height: measure(140, 200),
      weight: measure(40, 150, REFUSED),
      bmi: measure(5, 100, NOT_APPLICABLE),
    });

    it('in the complete data, a refused weight gives it that code (it has no value to compute)', () => {
      const spec: SimulationSpec = { variables: { ...variables, weight: { probabilities: { '-999': 0.3 }, mean: 75, sd: 12 } } };
      const rows = draw(schema, spec, 5000);
      expectValid(schema, rows);
      const refused = rows.filter((row) => row.weight === RF);
      expect(refused.length).toBeGreaterThan(1000);
      expect(refused.every((row) => row.bmi === NA)).toBe(true);
      expect(rows.filter((row) => row.weight !== RF).every((row) => num(row, 'bmi') > 0)).toBe(true);
    });

    it('when the weight goes missing under `missing`, it takes that code too instead of keeping the value computed from the unreported weight', () => {
      const spec: SimulationSpec = { variables, missing: { variables: { weight: 0.3 } } };
      const rows = draw(schema, spec, 5000);
      expectValid(schema, rows);
      const unreported = rows.filter((row) => row.weight === RF);
      expect(unreported.length).toBeGreaterThan(1000);
      const disclosed = unreported.filter((row) => row.bmi !== NA);
      expect(disclosed.length, `${disclosed.length} of ${unreported.length} records without a reported weight still hold a body mass index, e.g. ${JSON.stringify(disclosed[0])}`).toBe(0);
    });
  });

  it('with both a "not applicable" and a missing code, it is missing (not "not applicable") when an input goes missing', () => {
    // The weight was not reported: the body mass index is unknown. Nothing says it did not apply.
    const schema = table({
      height: measure(140, 200),
      weight: measure(40, 150, REFUSED),
      bmi: measure(5, 100, NOT_APPLICABLE, NOT_RECORDED),
    });
    const spec: SimulationSpec = { variables, missing: { variables: { weight: 0.3 } } };
    expectNoIssues(schema, spec);
    const pairs = reportedAndComplete(schema, spec, 5000);
    expectValid(schema, pairs.map((pair) => pair.reported));
    const unreported = pairs.filter((pair) => pair.reported.weight === RF);
    expect(unreported.length).toBeGreaterThan(1000);
    expect(unreported.every((pair) => pair.reported.bmi === NR)).toBe(true);
    expect(pairs.filter((pair) => pair.reported.weight !== RF).every((pair) => pair.reported.bmi === pair.complete.bmi && num(pair.reported, 'bmi') > 0)).toBe(true);
  });
});

describe('identifiers and keys are not touched by the general rate', () => {
  const DATE = '^20(1[0-9]|2[0-3])-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$';
  const registry = table({
    person: { 'x-role': 'primary key', anyOf: [{ type: 'integer', minimum: 1, maximum: 999_999 }, REFUSED] },
    wave_date: { 'x-role': 'time key', anyOf: [{ type: 'string', pattern: DATE }, { const: 'UNKNOWN', title: 'Unknown', 'x-value-kind': 'sentinel' }] },
    barcode: integer(1, 999_999, REFUSED),
    age: integer(18, 90, REFUSED),
  });

  it('a primary key, a time key and a variable made `unique` keep every value, although each has a missing code', () => {
    const spec: SimulationSpec = { variables: { barcode: { unique: true } }, missing: { rate: 0.5 } };
    const rows = draw(registry, spec, 5000);
    expectValid(registry, rows);
    expect(rows.some((row) => row.person === RF)).toBe(false);
    expect(rows.some((row) => row.wave_date === 'UNKNOWN')).toBe(false);
    expect(rows.some((row) => row.barcode === RF)).toBe(false);
    expect(new Set(rows.map((row) => row.person)).size).toBe(rows.length);
    expect(new Set(rows.map((row) => row.barcode)).size).toBe(rows.length);
    expectShare(rows, (row) => row.age === RF, 0.5, 'an ordinary variable at the general rate');
  });
});

describe('missing values inside groups and list entries', () => {
  const study = table({
    age: integer(18, 90),
    address: record({
      city: { anyOf: [{ enum: ['Alder', 'Birch', 'Cedar'] }, { const: 'UNKNOWN', title: 'Unknown', 'x-value-kind': 'sentinel' }] },
      years: integer(0, 80, DONT_KNOW),
    }),
    visits: list(
      {
        visit: { 'x-role': 'entity key', anyOf: [{ type: 'integer', minimum: 1, maximum: 8 }, DONT_KNOW] },
        weight: measure(30, 250, NOT_RECORDED),
        sbp: integer(60, 260, NOT_RECORDED),
        note: { type: 'string', enum: ['ok', 'late'] },
      },
      { minItems: 1, maxItems: 8, optional: ['note'] },
    ),
  });
  const variables: NonNullable<SimulationSpec['variables']> = {
    'visits[].weight': { mean: 80, sd: 15 },
    'visits[].sbp': { mean: 130, sd: 15 },
  };
  /** The share of entries for which the test holds, judged with a standard error that allows for clustering within a person. */
  const expectEntryShare = (rows: Row[], test: (entry: Row) => boolean, expected: number, what: string): void => {
    const estimate = clusterMean(rows.map((row) => (listOf(row, 'visits') as Row[]).map((entry) => (test(entry) ? 1 : 0))));
    expectWithin(estimate.estimate, expected, estimate.se, what);
  };

  it('a field of a list entry goes missing entry by entry; the list, its numbering and the other values stay', () => {
    const spec: SimulationSpec = { variables, missing: { variables: { 'visits[].weight': 0.15 } } };
    expectNoIssues(study, spec);
    const pairs = reportedAndComplete(study, spec, N);
    const reported = pairs.map((pair) => pair.reported);
    expectValid(study, reported);
    expectEntryShare(reported, (entry) => entry.weight === NR, 0.15, 'entries without a recorded weight');
    for (const pair of pairs) {
      const now = listOf(pair.reported, 'visits') as Row[];
      const before = listOf(pair.complete, 'visits') as Row[];
      expect(now.length).toBe(before.length);
      now.forEach((entry, i) => {
        expect(entry.visit).toBe(i + 1);
        expect(entry.sbp).toBe(before[i]!.sbp);
        if (entry.weight !== NR) expect(entry.weight).toBe(before[i]!.weight);
      });
    }
    // One visit's weight being missing says nothing about the next one's.
    const firstMissing = reported.map((row) => listOf(row, 'visits') as Row[]).filter((visits) => visits.length >= 2 && visits[0]!.weight === NR);
    expectShare(firstMissing, (visits) => visits[1]!.weight === NR, 0.15, 'second weight missing when the first is');
  });

  it('a field of a group goes missing with its own code', () => {
    const spec: SimulationSpec = { variables, missing: { variables: { 'address.city': 0.25 } } };
    expectNoIssues(study, spec);
    const rows = draw(study, spec, N);
    expectValid(study, rows);
    expectShare(rows, (row) => (row.address as Row).city === 'UNKNOWN', 0.25, 'city unknown');
    expect(rows.some((row) => (row.address as Row).years === DK)).toBe(false);
  });

  it('an optional field of a list entry without a missing code is left out', () => {
    const spec: SimulationSpec = { variables, missing: { variables: { 'visits[].note': 0.3 } } };
    expectNoIssues(study, spec);
    const rows = draw(study, spec, N);
    expectValid(study, rows);
    expectEntryShare(rows, (entry) => entry.note === undefined, 0.3, 'entries without a note');
  });

  it('the general rate reaches the fields of groups and list entries, but not the number of the entry', () => {
    const rows = draw(study, { variables, missing: { rate: 0.1 } }, N);
    expectValid(study, rows);
    expectEntryShare(rows, (entry) => entry.weight === NR, 0.1, 'entries without a recorded weight');
    expectEntryShare(rows, (entry) => entry.sbp === NR, 0.1, 'entries without a recorded blood pressure');
    expectShare(rows, (row) => (row.address as Row).city === 'UNKNOWN', 0.1, 'city unknown');
    expectShare(rows, (row) => (row.address as Row).years === DK, 0.1, 'years at the address unknown');
    expect(entries(rows, 'visits').every(({ entry, position }) => entry.visit === position + 1)).toBe(true);
  });

  it('a missingness model for an entry field can use the person and the true value of the entry itself', () => {
    const spec: SimulationSpec = {
      variables,
      missing: {
        variables: {
          'visits[].sbp': {
            model: {
              baseline: 0.05,
              terms: [
                { variable: 'age', per: 10, center: 50, oddsRatio: 1.5 },
                { variable: 'sbp', per: 10, center: 130, oddsRatio: 1.3 },
              ],
            },
          },
        },
      },
    };
    expectNoIssues(study, spec);
    const pairs = reportedAndComplete(study, spec, N);
    expectValid(study, pairs.map((pair) => pair.reported));
    const reported = entries(pairs.map((pair) => pair.reported), 'visits');
    const complete = entries(pairs.map((pair) => pair.complete), 'visits');
    expect(reported.length).toBe(complete.length);
    const fit = logistic(
      complete.map(({ entry, parent }) => [(num(parent, 'age') - 50) / 10, (num(entry, 'sbp') - 130) / 10]),
      reported.map(({ entry }) => (entry.sbp === NR ? 1 : 0)),
    );
    expectWithin(fit.coef[0]!, logit(0.05), fit.se[0]!, 'log-odds of a missing blood pressure in the reference group (baseline 0.05)');
    expectWithin(fit.coef[1]!, Math.log(1.5), fit.se[1]!, "log odds ratio per 10 years of the person's age (1.5)");
    expectWithin(fit.coef[2]!, Math.log(1.3), fit.se[2]!, 'log odds ratio per 10 mmHg of the true value (1.3)');
  });
});
