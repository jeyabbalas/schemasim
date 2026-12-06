/**
 * `kinds` (saying what a code means), `order` (forcing an order of drawing) and `present`
 * (optional properties), as docs/specification.md describes them.
 *
 * Kinds: a `value` is simulated by default, a `structural` code only when a rule of the schema
 * calls for it, a `missing` code only when asked (in `probabilities`, or under `missing`).
 */
import { describe, expect, it } from 'vitest';
import {
  REFUSED,
  check,
  coded,
  column,
  documents,
  draw,
  entries,
  errorsOf,
  expectMean,
  expectNoIssues,
  expectShare,
  expectSpecError,
  expectSpecWarning,
  expectValid,
  faulty,
  integer,
  list,
  measure,
  table,
  yesNo,
} from './helpers.js';
import type { Row, Schema, SimulationSpec } from './helpers.js';

const N = 20_000;
const odds = (p: number, ratio: number): number => {
  const o = (p / (1 - p)) * ratio;
  return o / (1 + o);
};

describe('`kinds`: reclassifying codes', () => {
  const schema = table({
    marital: coded({ 1: 'Single', 2: 'Married', 9: 'Code nine' }),
    grade: coded({ 0: 'G0', 1: 'G1', 2: 'G2', 99: 'Unknown' }),
    lonely: yesNo(),
    visits: list({ status: coded({ 1: 'Attended', 2: 'Postponed', 9: 'Code nine' }) }, { minItems: 1, maxItems: 3 }),
  });

  it('as the schema stands, the 9 of marital status is an answer like any other and "Unknown" is read as a missing code', () => {
    const rows = draw(schema, {}, N);
    expectValid(schema, rows);
    expectShare(rows, (row) => row.marital === 9, 1 / 3, 'marital status 9');
    expect(rows.some((row) => row.grade === 99)).toBe(false);
    expectShare(rows, (row) => row.grade === 0, 1 / 3, 'grade 0');
  });

  it('a code reclassified as missing is no longer simulated by default', () => {
    const spec: SimulationSpec = { kinds: { marital: { 9: 'missing' } } };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    expect(rows.some((row) => row.marital === 9)).toBe(false);
    expectShare(rows, (row) => row.marital === 1, 0.5, 'single');
  });

  it('… it is the code written when the variable goes missing, and it can be given a probability', () => {
    const missing: SimulationSpec = { kinds: { marital: { 9: 'missing' } }, missing: { variables: { marital: 0.2 } } };
    expectNoIssues(schema, missing);
    const rows = draw(schema, missing, N);
    expectValid(schema, rows);
    expectShare(rows, (row) => row.marital === 9, 0.2, 'marital status missing, written as 9');
    const listed: SimulationSpec = { kinds: { marital: { 9: 'missing' } }, variables: { marital: { probabilities: { 9: 0.1 } } } };
    const direct = draw(schema, listed, N);
    expectShare(direct, (row) => row.marital === 9, 0.1, 'marital status 9 with its own probability');
    expectShare(direct, (row) => row.marital === 1, 0.45, 'single (half of the rest)');
  });

  it('… and conditions see it as missing: an indicator of `kind: "missing"` holds for it', () => {
    const spec: SimulationSpec = {
      kinds: { marital: { 'Code nine': 'missing' } },
      variables: {
        marital: { probabilities: { 9: 0.3 } },
        lonely: { model: { type: 'logistic', baseline: 0.1, terms: [{ when: { marital: { kind: 'missing' } }, oddsRatio: 5 }] } },
      },
    };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, N);
    expectShare(rows.filter((row) => row.marital === 9), (row) => row.lonely === 1, odds(0.1, 5), 'outcome where marital status is missing');
    expectShare(rows.filter((row) => row.marital !== 9), (row) => row.lonely === 1, 0.1, 'outcome where marital status is known');
  });

  it('a code read as missing can be made a value (named by its label): it is then simulated like the other levels', () => {
    const spec: SimulationSpec = { kinds: { grade: { Unknown: 'value' } } };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    for (const level of [0, 1, 2, 99]) expectShare(rows, (row) => row.grade === level, 0.25, `grade ${level}`);
  });

  it('a code made structural appears only where a rule of the schema calls for it', () => {
    const tumours = table(
      { tumour: yesNo(), grade: coded({ 0: 'Tier zero', 1: 'G1', 2: 'G2', 3: 'G3' }) },
      { rules: [{ if: { required: ['tumour'], properties: { tumour: { const: 0 } } }, then: { properties: { grade: { const: 0 } } } }] },
    );
    const asItStands = draw(tumours, {}, N);
    expectShare(asItStands.filter((row) => row.tumour === 1), (row) => row.grade === 0, 0.25, 'grade 0 among tumours, as the schema stands');
    const spec: SimulationSpec = { kinds: { grade: { 0: 'structural' } } };
    expectNoIssues(tumours, spec);
    const rows = draw(tumours, spec, N);
    expectValid(tumours, rows);
    expect(rows.filter((row) => row.tumour === 1).some((row) => row.grade === 0)).toBe(false);
    expect(rows.filter((row) => row.tumour === 0).every((row) => row.grade === 0)).toBe(true);
    expectShare(rows, (row) => row.tumour === 1, 0.5, 'tumours (the gate is not disturbed)');
  });

  it('works for a field of list entries', () => {
    const spec: SimulationSpec = { kinds: { 'visits[].status': { 9: 'missing' } } };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, 5000);
    expectValid(schema, rows);
    expect(entries(rows, 'visits').some(({ entry }) => entry.status === 9)).toBe(false);
  });

  const cases: Array<[string, unknown, string, string]> = [
    ['a variable that does not exist', { martial: { 9: 'missing' } }, 'unknown-variable', 'kinds.martial'],
    ['a level the variable does not have', { marital: { 7: 'missing' } }, 'unknown-level', 'kinds.marital'],
    ['a kind that does not exist', { marital: { 9: 'absent' } }, 'bad-kind', 'kinds.marital'],
    ['something other than an object', 'missing', 'bad-kinds', 'kinds'],
  ];
  it.each(cases)('error: %s', (_title, kinds, code, at) => {
    expectSpecError(schema, faulty({ kinds }), code, at);
  });
});

describe('`order`: the order of drawing', () => {
  const schema = table({ outcome: yesNo(), a: yesNo(), b: yesNo(), c: yesNo(), d: yesNo() });
  const orderOf = (target: Schema, spec: SimulationSpec): string[] => {
    const report = check({ schemas: documents(target), spec, records: 20, seed: 1 });
    expect(errorsOf(report.issues)).toEqual([]);
    return report.order;
  };
  const before = (order: string[], first: string, second: string): boolean => order.indexOf(first) >= 0 && order.indexOf(first) < order.indexOf(second);

  it('without a specification the check report prints the variables in the order of the schema', () => {
    expect(orderOf(schema, {})).toEqual(['outcome', 'a', 'b', 'c', 'd']);
  });

  it('predictors are drawn before the outcome, wherever they stand in the schema', () => {
    const spec: SimulationSpec = {
      variables: { outcome: { model: { type: 'logistic', baseline: 0.1, terms: [{ variable: 'c', level: 1, oddsRatio: 4 }] } } },
    };
    const order = orderOf(schema, spec);
    expect(before(order, 'c', 'outcome'), order.join(', ')).toBe(true);
    const rows = draw(schema, spec, N);
    expectShare(rows.filter((row) => row.c === 1), (row) => row.outcome === 1, odds(0.1, 4), 'outcome among the exposed');
  });

  it('a gate is drawn before what it gates, even when the schema lists it later', () => {
    const gated = table(
      { cigarettes: integer(1, 60, { const: -666, title: 'Not applicable', 'x-value-kind': 'sentinel' }), smoker: yesNo() },
      {
        rules: [
          { if: { required: ['smoker'], properties: { smoker: { const: 0 } } }, then: { properties: { cigarettes: { const: -666 } } } },
          { if: { required: ['smoker'], properties: { smoker: { const: 1 } } }, then: { properties: { cigarettes: { not: { const: -666 } } } } },
        ],
      },
    );
    const order = orderOf(gated, {});
    expect(before(order, 'smoker', 'cigarettes'), order.join(', ')).toBe(true);
  });

  it('`order` adds that each listed variable comes after the previous one', () => {
    const two = orderOf(schema, { order: ['d', 'b'] });
    expect(before(two, 'd', 'b'), two.join(', ')).toBe(true);
    expect([...two].sort()).toEqual(['a', 'b', 'c', 'd', 'outcome']);
    expect(orderOf(schema, { order: ['d', 'c', 'b', 'a', 'outcome'] })).toEqual(['d', 'c', 'b', 'a', 'outcome']);
  });

  it('the records are valid whatever the order', () => {
    const rows = draw(schema, { order: ['d', 'c', 'b', 'a', 'outcome'] }, 2000);
    expectValid(schema, rows);
  });

  it('error: a variable that does not exist, or something other than a list', () => {
    expectSpecError(schema, faulty({ order: ['a', 'bb'] }), 'unknown-variable', 'order');
    expectSpecError(schema, faulty({ order: 'a' }), 'bad-order', 'order');
  });
});

describe('`present`: optional properties', () => {
  const schema = table(
    {
      middle_initial: { type: 'string', enum: ['A', 'B', 'C'] },
      waist: measure(40, 200),
      height: measure(100, 220),
      apnoea: yesNo(),
      snoring: yesNo(),
      visits: list({ note: { type: 'string', enum: ['ok', 'late'] }, number: integer(1, 9) }, { minItems: 1, maxItems: 3, optional: ['note'] }),
    },
    { optional: ['middle_initial', 'waist'] },
  );
  const present = (name: string) => (row: Row): boolean => row[name] !== undefined;

  it('without `present`, an optional property is always there', () => {
    const rows = draw(schema, {}, 5000);
    expectValid(schema, rows);
    expect(rows.every((row) => present('middle_initial')(row) && present('waist')(row))).toBe(true);
    expect(entries(rows, 'visits').every(({ entry }) => entry.note !== undefined)).toBe(true);
  });

  it('`present` is the probability that the property is there; the values of those present are as specified', () => {
    const spec: SimulationSpec = {
      variables: { middle_initial: { present: 0.6 }, waist: { present: 0.25, mean: 95, sd: 10 }, 'visits[].note': { present: 0.4 } },
    };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    expectShare(rows, present('middle_initial'), 0.6, 'records with a middle initial');
    expectShare(rows, present('waist'), 0.25, 'records with a waist measurement');
    expectMean(column(rows.filter(present('waist')), 'waist'), 95, 'mean of the waist measurements that are there', 10);
    expectShare(entries(rows, 'visits'), ({ entry }) => entry.note !== undefined, 0.4, 'visits with a note');
    // Presence of one property says nothing about the other.
    expectShare(rows.filter(present('waist')), present('middle_initial'), 0.6, 'middle initial among those with a waist measurement');
  });

  it('0 means never, 1 means always', () => {
    const rows = draw(schema, { variables: { middle_initial: { present: 0 }, waist: { present: 1 } } }, 3000);
    expectValid(schema, rows);
    expect(rows.some(present('middle_initial'))).toBe(false);
    expect(rows.every(present('waist'))).toBe(true);
  });

  it('a property the schema requires is always present: asking otherwise earns a warning (required-property)', () => {
    const spec: SimulationSpec = { variables: { height: { present: 0.5 } } };
    expectSpecWarning(schema, spec, 'required-property', 'variables.height');
    const rows = draw(schema, spec, 3000);
    expectValid(schema, rows);
    expect(rows.every(present('height'))).toBe(true);
  });

  it('conditions can ask for it: `present: false` and `kind: "absent"` hold where the property is left out', () => {
    const spec: SimulationSpec = {
      variables: {
        waist: { present: 0.5 },
        apnoea: { model: { type: 'logistic', baseline: 0.1, terms: [{ when: { waist: { present: false } }, oddsRatio: 4 }] } },
        snoring: { model: { type: 'logistic', baseline: 0.1, terms: [{ when: { waist: { kind: 'absent' } }, oddsRatio: 4 }] } },
      },
    };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, N);
    const without = rows.filter((row) => !present('waist')(row));
    const withWaist = rows.filter(present('waist'));
    expectShare(without, (row) => row.apnoea === 1, odds(0.1, 4), 'apnoea without a waist measurement');
    expectShare(withWaist, (row) => row.apnoea === 1, 0.1, 'apnoea with a waist measurement');
    expectShare(without, (row) => row.snoring === 1, odds(0.1, 4), 'snoring without a waist measurement');
    expectShare(withWaist, (row) => row.snoring === 1, 0.1, 'snoring with a waist measurement');
  });

  it('error: a probability above 1, and `present` for the values of a list (which are not properties)', () => {
    expectSpecError(schema, faulty({ variables: { waist: { present: 1.5 } } }), 'bad-probability', 'variables.waist');
    const tags = table({ tags: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 9 } }, answer: yesNo(REFUSED) });
    expectSpecError(tags, faulty({ variables: { 'tags[]': { present: 0.5 } } }), 'not-a-property', 'variables.tags[]');
  });
});
