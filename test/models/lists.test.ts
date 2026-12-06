/**
 * Lists: how many entries (`count`), which codes are ticked (`include`), values that rise along
 * the list (`ascending`), numbered entries (`sequence`) and identifiers (`unique`)
 * (docs/specification.md, "Lists, identifiers and optional properties").
 */
import { describe, expect, it } from 'vitest';
import {
  DK,
  DONT_KNOW,
  NA,
  NOT_APPLICABLE,
  REFUSED,
  RF,
  SchemaSimError,
  coded,
  column,
  dayNumber,
  draw,
  entries,
  expectMean,
  expectNoIssues,
  expectRejected,
  expectShare,
  expectSpecError,
  expectValid,
  expectWithin,
  faulty,
  integer,
  issuesOf,
  list,
  listOf,
  measure,
  num,
  ols,
  rises,
  simulator,
  skip,
  table,
  tally,
  variance,
  varianceSe,
  yesNo,
} from './helpers.js';
import type { Json, Row, SimulationSpec } from './helpers.js';

const N = 20_000;
const DATE = '^20(1[3-9]|2[0-3])-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$';
const UNKNOWN = { const: 'UNKNOWN', title: 'Unknown', 'x-value-kind': 'sentinel' };

const lengths = (rows: Row[], name: string): number[] => rows.map((row) => listOf(row, name).length);
const item = { code: integer(1, 50) };

describe('`count`: the number of entries of a list', () => {
  const household = table({
    group: coded({ 1: 'a', 2: 'b', 3: 'c' }),
    parity: integer(0, 12),
    age: integer(20, 80),
    fixed: list(item, { maxItems: 10 }),
    above_max: list(item, { maxItems: 5 }),
    below_min: list(item, { minItems: 2, maxItems: 5 }),
    poisson: list(item, { maxItems: 30 }),
    poisson_bounded: list(item, { minItems: 1, maxItems: 3 }),
    binomial: list(item, { maxItems: 10 }),
    tabled: list(item, { maxItems: 10 }),
    equal: list(item, { maxItems: 12 }),
    equal_bounded: list(item, { maxItems: 3 }),
    computed: list(item, { maxItems: 10 }),
    by_group: list(item, { maxItems: 10 }),
  });
  const spec: SimulationSpec = {
    variables: {
      parity: { dist: 'poisson', mean: 2 },
      fixed: { count: 3 },
      above_max: { count: 7 },
      below_min: { count: 0 },
      poisson: { count: { dist: 'poisson', mean: 2.4 } },
      poisson_bounded: { count: { dist: 'poisson', mean: 2.4 } },
      binomial: { count: { dist: 'binomial', size: 10, prob: 0.6 } },
      tabled: { count: { probabilities: { 0: 0.2, 1: 0.5, 2: 0.3 } } },
      equal: { count: { equals: 'parity' } },
      equal_bounded: { count: { equals: 'parity' } },
      computed: { count: { formula: 'floor(age / 10)' } },
      by_group: { count: { cases: [{ when: { group: 1 }, dist: 'poisson', mean: 3 }, { when: { group: 2 }, probabilities: { 2: 1 } }, { mean: 1 }] } },
    },
  };
  let cache: Row[] | undefined;
  const rows = (): Row[] => (cache ??= draw(household, spec, N));

  it('every form is accepted and gives valid records', () => {
    expectNoIssues(household, spec);
    expectValid(household, rows());
  });

  it('a number: always that many entries', () => {
    expect(new Set(lengths(rows(), 'fixed'))).toEqual(new Set([3]));
  });

  it('the count is kept within minItems and maxItems', () => {
    expect(new Set(lengths(rows(), 'above_max'))).toEqual(new Set([5]));
    expect(new Set(lengths(rows(), 'below_min'))).toEqual(new Set([2]));
    expect(new Set(lengths(rows(), 'poisson_bounded'))).toEqual(new Set([1, 2, 3]));
  });

  it('probabilities: a distribution over lengths', () => {
    const drawn = lengths(rows(), 'tabled');
    expectShare(drawn, (length) => length === 0, 0.2, 'empty lists');
    expectShare(drawn, (length) => length === 1, 0.5, 'lists of one');
    expectShare(drawn, (length) => length === 2, 0.3, 'lists of two');
  });

  it('a distribution: Poisson and binomial lengths have the mean and the variance of their family', () => {
    const poisson = lengths(rows(), 'poisson');
    expectMean(poisson, 2.4, 'mean length (Poisson 2.4)', Math.sqrt(2.4));
    expectWithin(variance(poisson), 2.4, varianceSe(poisson), 'variance of the length (Poisson 2.4)');
    const binomial = lengths(rows(), 'binomial');
    expectMean(binomial, 6, 'mean length (binomial 10, 0.6)', Math.sqrt(2.4));
    expectWithin(variance(binomial), 2.4, varianceSe(binomial), 'variance of the length (binomial 10, 0.6)');
  });

  it('equals: as many entries as another variable says, up to the most the schema allows', () => {
    expect(rows().every((row) => listOf(row, 'equal').length === row.parity)).toBe(true);
    expect(rows().every((row) => listOf(row, 'equal_bounded').length === Math.min(num(row, 'parity'), 3))).toBe(true);
    expect(rows().some((row) => num(row, 'parity') > 3)).toBe(true);
  });

  it('formula: computed from other variables', () => {
    expect(rows().every((row) => listOf(row, 'computed').length === Math.floor(num(row, 'age') / 10))).toBe(true);
  });

  it('cases: a different count for different groups, the case without `when` for the rest', () => {
    const of = (group: number): number[] => lengths(rows().filter((row) => row.group === group), 'by_group');
    expectMean(of(1), 3, 'mean length in the first group (Poisson 3)', Math.sqrt(3));
    expect(new Set(of(2))).toEqual(new Set([2]));
    expectMean(of(3), 1, 'mean length in the other group (Poisson 1)', 1);
  });
});

describe('`count` and the rules of the schema', () => {
  const reproductive = table(
    {
      ever_pregnant: yesNo(),
      n_pregnancies: integer(1, 10, NOT_APPLICABLE, DONT_KNOW),
      pregnancies: list(
        { number: { type: 'integer', minimum: 1, maximum: 10, 'x-role': 'entity key' }, outcome: coded({ 1: 'Live birth', 2: 'Other' }) },
        { maxItems: 10 },
      ),
    },
    {
      rules: [
        ...skip('ever_pregnant', [0], [1], 'n_pregnancies'),
        { if: { required: ['ever_pregnant'], properties: { ever_pregnant: { const: 0 } } }, then: { properties: { pregnancies: { maxItems: 0 } } } },
        { if: { required: ['ever_pregnant'], properties: { ever_pregnant: { const: 1 } } }, then: { properties: { pregnancies: { minItems: 1 } } } },
      ],
    },
  );
  const gate = { probabilities: { 1: 0.7, 0: 0.3 } };

  it('equals: the list is empty for those never pregnant and has as many entries as the number says for the others', () => {
    const spec: SimulationSpec = {
      variables: {
        ever_pregnant: gate,
        n_pregnancies: { probabilities: { '-888': 0.05 }, dist: 'poisson', mean: 2.5 },
        pregnancies: { count: { equals: 'n_pregnancies' } },
      },
    };
    expectNoIssues(reproductive, spec);
    const rows = draw(reproductive, spec, N);
    expectValid(reproductive, rows);
    const never = rows.filter((row) => row.ever_pregnant === 0);
    expect(never.length).toBeGreaterThan(5000);
    expect(never.every((row) => row.n_pregnancies === NA && listOf(row, 'pregnancies').length === 0)).toBe(true);
    const counted = rows.filter((row) => row.ever_pregnant === 1 && row.n_pregnancies !== DK);
    expect(counted.every((row) => listOf(row, 'pregnancies').length === row.n_pregnancies)).toBe(true);
    // The number is not known: the rule still asks for at least one entry.
    const unknown = rows.filter((row) => row.n_pregnancies === DK);
    expect(unknown.length).toBeGreaterThan(300);
    expect(unknown.every((row) => listOf(row, 'pregnancies').length >= 1)).toBe(true);
    expect(entries(rows, 'pregnancies').every(({ entry, position }) => entry.number === position + 1)).toBe(true);
  });

  it('a fixed count gives way where a rule requires an empty list', () => {
    const spec: SimulationSpec = { variables: { ever_pregnant: gate, pregnancies: { count: 3 } } };
    const rows = draw(reproductive, spec, 5000);
    expectValid(reproductive, rows);
    expect(rows.filter((row) => row.ever_pregnant === 0).every((row) => listOf(row, 'pregnancies').length === 0)).toBe(true);
    expect(rows.filter((row) => row.ever_pregnant === 1).every((row) => listOf(row, 'pregnancies').length === 3)).toBe(true);
  });
});

describe('the default number of entries: every allowed length from the minimum up to five more, equally likely', () => {
  const expectUniform = (drawn: number[], from: number, to: number, what: string): void => {
    const allowed = Array.from({ length: to - from + 1 }, (_, i) => from + i);
    expect([...new Set(drawn)].sort((a, b) => a - b), `lengths of ${what}`).toEqual(allowed);
    for (const length of allowed) expectShare(drawn, (value) => value === length, 1 / allowed.length, `${what} of length ${length}`);
  };

  it('without bounds 0 to 5; from a minimum of 2, 2 to 7; within 2 to 4, all three; up to 20 allowed, still 0 to 5', () => {
    const schema = table({
      open: list(item),
      from_two: list(item, { minItems: 2 }),
      narrow: list(item, { minItems: 2, maxItems: 4 }),
      wide: list(item, { maxItems: 20 }),
    });
    const rows = draw(schema, {}, N);
    expectValid(schema, rows);
    expectUniform(lengths(rows, 'open'), 0, 5, 'a list without bounds');
    expectUniform(lengths(rows, 'from_two'), 2, 7, 'a list of at least two');
    expectUniform(lengths(rows, 'narrow'), 2, 4, 'a list of two to four');
    expectUniform(lengths(rows, 'wide'), 0, 5, 'a list of up to twenty');
  });

  it('a list that may hold up to ten entries gets 0 to 5 as well', () => {
    const schema = table({ up_to_ten: list(item, { maxItems: 10 }) });
    const rows = draw(schema, {}, N);
    expectValid(schema, rows);
    expectUniform(lengths(rows, 'up_to_ten'), 0, 5, 'a list of up to ten');
  });
});

describe('`include`: tick all that apply', () => {
  const ticked = { type: 'array', uniqueItems: true, items: coded({ 1: 'Cough', 2: 'Fever', 3: 'Fatigue', 4: 'Rash' }, REFUSED) };
  const schema = table({ symptoms: ticked, at_least_one: { ...ticked, minItems: 1 } });
  const has = (name: string, ...codes: number[]) => (row: Row): boolean => codes.every((code) => listOf(row, name).includes(code));

  it('each code is ticked with its own probability, independently of the others; codes not listed are never ticked', () => {
    const spec: SimulationSpec = { variables: { symptoms: { include: { Cough: 0.4, 2: 0.25, Fatigue: 0.6 } } } };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, N);
    expectValid(schema, rows);
    expectShare(rows, has('symptoms', 1), 0.4, 'cough');
    expectShare(rows, has('symptoms', 2), 0.25, 'fever');
    expectShare(rows, has('symptoms', 3), 0.6, 'fatigue');
    expectShare(rows, has('symptoms', 1, 3), 0.4 * 0.6, 'cough and fatigue together');
    expectShare(rows, has('symptoms', 1, 2), 0.4 * 0.25, 'cough and fever together');
    expectShare(rows, has('symptoms', 1, 2, 3), 0.4 * 0.25 * 0.6, 'all three together');
    expectShare(rows, (row) => listOf(row, 'symptoms').length === 0, 0.6 * 0.75 * 0.4, 'nothing ticked');
    expect(rows.some(has('symptoms', 4))).toBe(false);
    expect(rows.some(has('symptoms', RF))).toBe(false);
  });

  it('the schema still wins: a list that must not be empty never is', () => {
    const spec: SimulationSpec = { variables: { at_least_one: { include: { Cough: 0.4, Fever: 0.25, Fatigue: 0.6 } } } };
    const rows = draw(schema, spec, 5000);
    expectValid(schema, rows);
    expect(rows.every((row) => listOf(row, 'at_least_one').length >= 1)).toBe(true);
  });

  it('a probability above 1, a code the list does not have, and `include` for something that is not a list are errors', () => {
    expectSpecError(schema, faulty({ variables: { symptoms: { include: { Cough: 1.4 } } } }), 'bad-probability', 'variables.symptoms.include');
    expectSpecError(schema, faulty({ variables: { symptoms: { include: { Cold: 0.4 } } } }), 'unknown-level', 'variables.symptoms.include');
    expectRejected(table({ smoker: yesNo() }), faulty({ variables: { smoker: { include: { Yes: 0.4 } } } }), 'variables.smoker');
  });
});

describe('`ascending`: values that rise from one entry to the next', () => {
  const diary = table({
    doses: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'number', minimum: 0, maximum: 100 } },
    dates: { type: 'array', minItems: 2, maxItems: 6, items: { anyOf: [{ type: 'string', pattern: DATE }, UNKNOWN] } },
    visits: list({ age: integer(20, 90, DONT_KNOW), marker: measure(0, 100) }, { minItems: 2, maxItems: 6 }),
  });
  const plain: NonNullable<SimulationSpec['variables']> = {
    'dates[]': { probabilities: { UNKNOWN: 0.2 }, dist: 'uniform', min: '2015-01-01', max: '2018-12-31' },
    'visits[].age': { probabilities: { '-888': 0.2 }, mean: 50, sd: 10 },
  };
  const rising: NonNullable<SimulationSpec['variables']> = {
    'doses[]': { ascending: true },
    'dates[]': { ...plain['dates[]'], ascending: true },
    'visits[].age': { ...plain['visits[].age'], ascending: true },
  };
  const sorted = (values: Json[]): string => JSON.stringify([...values].map((value) => JSON.stringify(value)).sort());
  let cache: { rising: Row[]; plain: Row[] } | undefined;
  const both = (): { rising: Row[]; plain: Row[] } => (cache ??= { rising: draw(diary, { variables: rising }, 5000), plain: draw(diary, { variables: plain }, 5000) });

  it('numbers in a list of values rise; they are the values drawn without `ascending`, sorted', () => {
    expectNoIssues(diary, { variables: rising });
    expectValid(diary, both().rising);
    expect(both().rising.every((row) => rises(listOf(row, 'doses') as number[]))).toBe(true);
    expect(both().plain.some((row) => !rises(listOf(row, 'doses') as number[]))).toBe(true);
    both().rising.forEach((row, i) => expect(sorted(listOf(row, 'doses'))).toBe(sorted(listOf(both().plain[i]!, 'doses'))));
  });

  it('dates rise, and entries holding a special code keep their place', () => {
    const { rising: asc, plain: unsorted } = both();
    expect(asc.some((row) => listOf(row, 'dates').includes('UNKNOWN'))).toBe(true);
    asc.forEach((row, i) => {
      const dates = listOf(row, 'dates');
      const before = listOf(unsorted[i]!, 'dates');
      expect(rises(dates.filter((date) => date !== 'UNKNOWN').map(dayNumber)), JSON.stringify(dates)).toBe(true);
      expect(dates.map((date) => date === 'UNKNOWN')).toEqual(before.map((date) => date === 'UNKNOWN'));
      expect(sorted(dates)).toBe(sorted(before));
    });
  });

  it('a field of list entries rises; special codes keep their place and the other fields of the entries are untouched', () => {
    const { rising: asc, plain: unsorted } = both();
    asc.forEach((row, i) => {
      const visits = listOf(row, 'visits') as Row[];
      const before = listOf(unsorted[i]!, 'visits') as Row[];
      const ages = visits.map((visit) => visit.age);
      expect(rises(ages.filter((age) => age !== DK) as number[]), JSON.stringify(ages)).toBe(true);
      expect(ages.map((age) => age === DK)).toEqual(before.map((visit) => visit.age === DK));
      expect(sorted(ages as Json[])).toBe(sorted(before.map((visit) => visit.age as Json)));
      expect(visits.map((visit) => visit.marker)).toEqual(before.map((visit) => visit.marker));
    });
  });

  const calendar = table({
    visits: list(
      { visit_date: { type: 'string', pattern: DATE, 'x-role': 'time key' }, visit_year: integer(2013, 2023), age: integer(20, 90), sbp: measure(0, 400) },
      { minItems: 2, maxItems: 6 },
    ),
  });
  const datesRise = (row: Row): boolean => rises((listOf(row, 'visits') as Row[]).map((visit) => dayNumber(visit.visit_date)));
  const agesRise = (row: Row): boolean => rises((listOf(row, 'visits') as Row[]).map((visit) => num(visit, 'age')));

  it('a field with the role "time key" rises by default; `false` switches that off', () => {
    const byDefault = draw(calendar, {}, 3000);
    expectValid(calendar, byDefault);
    expect(byDefault.every(datesRise)).toBe(true);
    const switchedOff = draw(calendar, { variables: { 'visits[].visit_date': { ascending: false } } }, 3000);
    expectValid(calendar, switchedOff);
    expect(switchedOff.filter(datesRise).length).toBeLessThan(1500);
  });

  it('a field computed from a rising field still matches it: the year of each visit is the year of its date', () => {
    const spec: SimulationSpec = { variables: { 'visits[].visit_year': { formula: 'year(visit_date)' } } };
    expectNoIssues(calendar, spec);
    const rows = draw(calendar, spec, 3000);
    expectValid(calendar, rows);
    expect(rows.every(datesRise)).toBe(true);
    const all = entries(rows, 'visits');
    const mismatched = all.filter(({ entry }) => entry.visit_year !== Number(String(entry.visit_date).slice(0, 4)));
    expect(mismatched.length, `${mismatched.length} of ${all.length} visits hold a year that is not the year of their date, e.g. ${JSON.stringify(mismatched[0]?.entry)}`).toBe(0);
  });

  it('a model on a rising field keeps its slope: blood pressure rises by 1 per year of the age at the visit', () => {
    const schema = table({ visits: list({ age: integer(20, 90), sbp: measure(0, 400) }, { minItems: 2, maxItems: 6 }) });
    const spec: SimulationSpec = {
      variables: {
        'visits[].age': { mean: 50, sd: 10, ascending: true },
        'visits[].sbp': { decimals: 2, model: { type: 'linear', intercept: 120, sd: 5, terms: [{ variable: 'age', center: 50, beta: 1 }] } },
      },
    };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, 5000);
    expectValid(schema, rows);
    expect(rows.every(agesRise)).toBe(true);
    const all = entries(rows, 'visits');
    const fit = ols(all.map(({ entry }) => [num(entry, 'age') - 50]), all.map(({ entry }) => num(entry, 'sbp')));
    expectWithin(fit.coef[1]!, 1, fit.se[1]!, 'slope of blood pressure on the age at the visit');
    expectWithin(fit.sigma!, 5, 5 / Math.sqrt(2 * all.length), 'residual standard deviation');
  });

  it('two fields of the same list can both rise', () => {
    const schema = table({ pregnancies: list({ age_at_end: integer(15, 50), year: integer(1960, 2020) }, { minItems: 2, maxItems: 6 }) });
    const spec: SimulationSpec = { variables: { 'pregnancies[].age_at_end': { ascending: true }, 'pregnancies[].year': { ascending: true } } };
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, 3000);
    expectValid(schema, rows);
    const of = (field: string) => (row: Row): boolean => rises((listOf(row, 'pregnancies') as Row[]).map((entry) => num(entry, field)));
    const share = (field: string): number => rows.filter(of(field)).length / rows.length;
    expect({ age_at_end: share('age_at_end'), year: share('year') }).toEqual({ age_at_end: 1, year: 1 });
  });

  it('making another field rise does not stop the time key from rising', () => {
    const spec: SimulationSpec = { variables: { 'visits[].age': { ascending: true } } };
    const rows = draw(calendar, spec, 3000);
    expectValid(calendar, rows);
    const share = (test: (row: Row) => boolean): number => rows.filter(test).length / rows.length;
    expect({ age: share(agesRise), visit_date: share(datesRise) }).toEqual({ age: 1, visit_date: 1 });
  });

  it('`ascending` outside a list, or with something other than true or false, is an error', () => {
    const schema = table({ height: integer(100, 220), scores: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 9 } } });
    expectSpecError(schema, faulty({ variables: { height: { ascending: true } } }), 'not-in-a-list', 'variables.height');
    expectSpecError(schema, faulty({ variables: { 'scores[]': { ascending: 'yes' } } }), 'bad-ascending', 'variables.scores[]');
  });
});

describe('`sequence`: numbered entries', () => {
  const schema = table({
    visits: list(
      {
        number: { type: 'integer', minimum: 1, maximum: 20 },
        from_zero: { type: 'integer', minimum: 0, maximum: 20 },
        label: { type: 'string', pattern: '^V[1-9]$' },
        other: yesNo(),
      },
      { minItems: 1, maxItems: 6 },
    ),
  });
  const spec: SimulationSpec = {
    variables: { 'visits[].number': { sequence: true }, 'visits[].from_zero': { sequence: true }, 'visits[].label': { sequence: true } },
  };

  it('numbers the entries 1, 2, 3 …, or with the first, second … allowed value', () => {
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, 2000);
    expectValid(schema, rows);
    for (const { entry, position } of entries(rows, 'visits')) {
      expect(entry.number).toBe(position + 1);
      expect(entry.from_zero).toBe(position);
      expect(entry.label).toBe(`V${position + 1}`);
    }
  });

  it('is the default for a field of a list entry with the role "entity key" or "primary key"', () => {
    const roles = table({
      visits: list(
        {
          visit: { type: 'integer', minimum: 1, maximum: 9, 'x-role': 'entity key' },
          sample_id: { type: 'string', pattern: '^S[1-9]$', 'x-role': 'primary key' },
          plain: { type: 'integer', minimum: 1, maximum: 9 },
        },
        { minItems: 2, maxItems: 6 },
      ),
    });
    const rows = draw(roles, {}, 2000);
    expectValid(roles, rows);
    const all = entries(rows, 'visits');
    expect(all.every(({ entry, position }) => entry.visit === position + 1 && entry.sample_id === `S${position + 1}`)).toBe(true);
    expect(all.some(({ entry, position }) => entry.plain !== position + 1)).toBe(true);
  });

  it('a list never gets more entries than there are numbers for them', () => {
    const short = table({ visits: list({ visit: { type: 'integer', minimum: 1, maximum: 3, 'x-role': 'entity key' } }, { maxItems: 10 }) });
    const rows = draw(short, { variables: { visits: { count: 8 } } }, 2000);
    expectValid(short, rows);
    expect(Math.max(...lengths(rows, 'visits'))).toBe(3);
  });

  it('for a variable whose values cannot be put in order (a measurement), `sequence` is an error (not-enumerable)', () => {
    const measured = table({ visits: list({ weight: measure(30, 200) }, { maxItems: 5 }) });
    expectSpecError(measured, faulty({ variables: { 'visits[].weight': { sequence: true } } }), 'not-enumerable', 'variables.visits[].weight');
  });

  it('for a variable that is not in a list, `sequence` is not silently ignored: it is reported (as `ascending` is) or the records are numbered', () => {
    const flat = table({ record_number: { type: 'integer', minimum: 1, maximum: 100_000 } });
    const spec: SimulationSpec = { variables: { record_number: { sequence: true } } };
    const reported = issuesOf(flat, spec).filter((issue) => issue.path.includes('variables.record_number'));
    const numbered = reported.length > 0 ? [] : column(draw(flat, spec, 20), 'record_number');
    const honoured = numbered.length > 0 && numbered.every((value, i) => value === i + 1);
    expect(reported.length > 0 || honoured, `no issue was reported, and the first records are numbered ${JSON.stringify(numbered.slice(0, 5))}`).toBe(true);
  });
});

describe('`unique`: a different value in every record', () => {
  const schema = table({
    person: { type: 'string', pattern: '^P[0-9]{4}$', 'x-role': 'primary key' },
    ticket: { type: 'integer', minimum: 1, maximum: 50 },
    locker: { type: 'integer', minimum: 1, maximum: 50 },
  });
  const spec: SimulationSpec = { variables: { ticket: { unique: true } } };

  it('every record gets a different value, in a scrambled order', () => {
    expectNoIssues(schema, spec);
    const rows = draw(schema, spec, 50);
    expectValid(schema, rows);
    const tickets = column(rows, 'ticket');
    expect([...tickets].sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(rises(tickets)).toBe(false);
    // A variable that was not made unique repeats itself among 50 records from 50 values.
    expect(new Set(column(rows, 'locker')).size).toBeLessThan(50);
  });

  it('is the default for a variable of the table with the role "primary key"', () => {
    const rows = draw(schema, {}, 5000);
    expectValid(schema, rows);
    expect(new Set(rows.map((row) => row.person)).size).toBe(5000);
  });

  it('batches of one simulator continue the same series: no value comes twice', () => {
    const sim = simulator(schema, spec);
    const rows = [...sim.records(25, 0), ...sim.records(25, 25)];
    expect(new Set(column(rows, 'ticket')).size).toBe(50);
    expect(new Set(rows.map((row) => row.person)).size).toBe(50);
  });

  it('asking for more records than there are distinct values is an error that names the variable', () => {
    for (const request of [() => draw(schema, spec, 51), () => simulator(schema, spec).records(20, 40)]) {
      let thrown: unknown;
      try {
        request();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(SchemaSimError);
      expect((thrown as SchemaSimError).message).toContain('ticket');
    }
  });

  it('an "entity key" of the table is unique when the table has no time key, and may repeat when it has one', () => {
    const person = { type: 'integer', minimum: 1, maximum: 100, 'x-role': 'entity key' };
    const crossSection = table({ person, answer: yesNo() });
    const all = draw(crossSection, {}, 100);
    expect(new Set(column(all, 'person')).size).toBe(100);
    expect(() => draw(crossSection, {}, 101)).toThrow(SchemaSimError);
    const longitudinal = table({ person, wave: { type: 'integer', minimum: 1, maximum: 5, 'x-role': 'time key' }, answer: yesNo() });
    const waves = draw(longitudinal, {}, 500);
    expectValid(longitudinal, waves);
    expect(new Set(column(waves, 'person')).size).toBeLessThanOrEqual(100);
  });

  it('for a variable whose values cannot be listed (a measurement), `unique` is an error (not-enumerable)', () => {
    const measured = table({ weight: measure(30, 200) });
    expectSpecError(measured, faulty({ variables: { weight: { unique: true } } }), 'not-enumerable', 'variables.weight');
  });
});

describe('options for lists used where they do not apply are errors', () => {
  const schema = table({ age: integer(20, 80), visits: list(item, { maxItems: 5 }) });
  const cases: Array<[string, object, string, string]> = [
    ['a negative count', { visits: { count: -1 } }, 'bad-count', 'variables.visits.count'],
    ['a count that is not a whole number', { visits: { count: 1.5 } }, 'bad-count', 'variables.visits.count'],
    ['a count given as text', { visits: { count: 'two' } }, 'bad-count', 'variables.visits.count'],
    ['a count equal to a variable that does not exist', { visits: { count: { equals: 'n_visits' } } }, 'unknown-variable', 'variables.visits.count'],
    ['a count for a variable that is not a list', { age: { count: 2 } }, 'not-a-list', 'variables.age'],
  ];
  it.each(cases)('%s', (_title, variables, code, at) => {
    expectSpecError(schema, faulty({ variables }), code, at);
  });
});
