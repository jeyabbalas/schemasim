/**
 * Values that rise along a list: the visits of a participant in date order, the ages at
 * successive events.
 *
 * - a field of the entries with `x-role: "time key"` rises from one entry to the next without
 *   being asked; `"ascending": false` lets it fall where it may, and `"ascending": true` makes
 *   any other field rise — more than one field of a list may;
 * - putting the values in order never leaves an entry at odds with itself: whatever is worked
 *   out from a rising field (a formula, a model, a rule of the entry) agrees with the value the
 *   entry holds, and whatever has nothing to do with it is what it would be without the order;
 * - entries keep their numbers, special codes keep their place, every record stays valid, and
 *   the same seed gives the same data.
 *
 * The specifications used here are the smallest that say which field rises and what follows it.
 */

import { describe, expect, it } from 'vitest';
import { createSimulator, describeSimulator } from '../../src/index.js';
import type { JsonObject, SimulationSpec, Simulator } from '../../src/index.js';
import { NOT_APPLICABLE, asDocuments, coded, countWhere, expectAbout, expectValid, integer, rule, survey, yesNo } from './helpers.js';
import type { Row } from './helpers.js';

const DATE = '^20(1[3-9]|2[0-3])-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$';

/** A list whose entries hold the given fields, all required. */
function entriesOf(fields: JsonObject, bounds: JsonObject = {}, rules: JsonObject[] = []): JsonObject {
  const entry: JsonObject = { type: 'object', properties: fields, required: Object.keys(fields), additionalProperties: false };
  if (rules.length > 0) entry.allOf = rules;
  return { type: 'array', ...bounds, items: entry };
}

function simulate(schema: JsonObject, spec: SimulationSpec, seed: number | string = 1948): Simulator {
  return createSimulator({ schemas: asDocuments(schema), spec, seed });
}

/** Simulated records, confirmed valid by Ajv. */
function records(schema: JsonObject, spec: SimulationSpec, count: number, seed: number | string = 1948): Row[] {
  const rows = simulate(schema, spec, seed).records(count) as Row[];
  expectValid(schema, rows);
  return rows;
}

const listOf = (row: Row, name: string): Row[] => row[name] as Row[];
const entries = (rows: Row[], name: string): Row[] => rows.flatMap((row) => listOf(row, name));
const rises = (values: number[]): boolean => values.every((value, i) => i === 0 || value >= values[i - 1]!);
const dayOf = (date: unknown): number => Date.parse(`${String(date)}T00:00:00Z`) / 86_400_000;
const yearOf = (date: unknown): number => Number(String(date).slice(0, 4));
/** Lists in which the numbers picked from the entries go backwards somewhere. */
const backwards = (rows: Row[], name: string, pick: (entry: Row) => number | undefined): number =>
  countWhere(rows, (row) => !rises(listOf(row, name).map(pick).filter((value): value is number => value !== undefined)));

/** A straight line through the points, by least squares. */
function line(x: number[], y: number[]): { slope: number; residualSd: number } {
  const n = x.length;
  const mx = x.reduce((a, b) => a + b, 0) / n;
  const my = y.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (x[i]! - mx) ** 2;
    sxy += (x[i]! - mx) * (y[i]! - my);
  }
  const slope = sxy / sxx;
  let sse = 0;
  for (let i = 0; i < n; i++) sse += (y[i]! - my - slope * (x[i]! - mx)) ** 2;
  return { slope, residualSd: Math.sqrt(sse / (n - 2)) };
}

// A participant's clinic visits: numbered, dated, with a blood pressure reading.
const clinic = survey({
  participant: { type: 'string', pattern: '^C[0-9]{5}$', 'x-role': 'primary key' },
  visits: entriesOf(
    {
      visit_number: { type: 'integer', minimum: 1, maximum: 10, 'x-role': 'entity key' },
      visit_date: { type: 'string', pattern: DATE, 'x-role': 'time key' },
      visit_year: integer(2013, 2023),
      systolic: integer(90, 180),
    },
    { maxItems: 6 },
  ),
});
const YEAR_FOLLOWS: SimulationSpec = { variables: { 'visits[].visit_year': { formula: 'year(visit_date)' } } };

describe('a time key rises along the list, and what is worked out from it follows', () => {
  const rows = records(clinic, YEAR_FOLLOWS, 3000);

  it('a formula on a rising date agrees with the date in every entry: the year of each visit is the year of its date', () => {
    expect(backwards(rows, 'visits', (visit) => dayOf(visit.visit_date)), 'participants whose visit dates go backwards').toBe(0);
    const visits = entries(rows, 'visits');
    const wrong = visits.filter((visit) => visit.visit_year !== yearOf(visit.visit_date));
    expect(wrong.length, `${wrong.length} of ${visits.length} visits hold a year that is not the year of their date, e.g. ${JSON.stringify(wrong[0])}`).toBe(0);
  });

  it('the visits keep their numbers 1, 2, 3 ... and most participants have visits on different dates', () => {
    for (const row of rows) expect(listOf(row, 'visits').map((visit) => visit.visit_number)).toEqual(listOf(row, 'visits').map((_, i) => i + 1));
    const several = rows.filter((row) => listOf(row, 'visits').length > 1);
    expect(countWhere(several, (row) => listOf(row, 'visits')[0]!.visit_date !== listOf(row, 'visits').at(-1)!.visit_date)).toBeGreaterThan(several.length * 0.9);
  });

  it('`ascending: false` on the time key lets the dates fall where they may', () => {
    const free = records(clinic, { variables: { ...YEAR_FOLLOWS.variables, 'visits[].visit_date': { ascending: false } } }, 3000);
    const several = free.filter((row) => listOf(row, 'visits').length > 1);
    // Two to five dates drawn independently are in order by chance in about a quarter of the lists.
    expect(backwards(several, 'visits', (visit) => dayOf(visit.visit_date))).toBeGreaterThan(several.length / 2);
    expect(countWhere(entries(free, 'visits'), (visit) => visit.visit_year !== yearOf(visit.visit_date))).toBe(0);
  });

  it('the order changes nothing else: the same dates, and the other answers of each visit as they are without it', () => {
    const free = records(clinic, { variables: { ...YEAR_FOLLOWS.variables, 'visits[].visit_date': { ascending: false } } }, 3000);
    rows.forEach((row, i) => {
      const ordered = listOf(row, 'visits');
      const plain = listOf(free[i]!, 'visits');
      expect(ordered.map((visit) => visit.visit_date)).toEqual(plain.map((visit) => visit.visit_date as string).sort());
      expect(ordered.map((visit) => visit.systolic)).toEqual(plain.map((visit) => visit.systolic));
      expect(row.participant).toBe(free[i]!.participant);
    });
  });

  it('with nothing to follow it, the time key rises just the same (no specification at all)', () => {
    const alone = records(clinic, {}, 3000);
    expect(backwards(alone, 'visits', (visit) => dayOf(visit.visit_date))).toBe(0);
    const free = records(clinic, { variables: { 'visits[].visit_date': { ascending: false } } }, 3000);
    alone.forEach((row, i) => {
      const plain = listOf(free[i]!, 'visits');
      expect(listOf(row, 'visits').map((visit) => visit.visit_date)).toEqual(plain.map((visit) => visit.visit_date as string).sort());
      expect(listOf(row, 'visits').map((visit) => [visit.visit_year, visit.systolic])).toEqual(plain.map((visit) => [visit.visit_year, visit.systolic]));
    });
  });
});

describe('`ascending: true` makes other fields rise', () => {
  it('a model on a rising field keeps its slope: blood pressure goes up by 1 mmHg per year of age at the visit', () => {
    const schema = survey({ visits: entriesOf({ age: integer(20, 90), systolic: { type: 'number', minimum: 0, maximum: 400 } }, { minItems: 2, maxItems: 6 }) });
    const spec: SimulationSpec = {
      variables: {
        'visits[].age': { mean: 50, sd: 10, ascending: true },
        'visits[].systolic': { decimals: 2, model: { type: 'linear', intercept: 120, sd: 5, terms: [{ variable: 'age', center: 50, beta: 1 }] } },
      },
    };
    const rows = records(schema, spec, 4000);
    expect(backwards(rows, 'visits', (visit) => visit.age as number), 'participants whose ages go backwards').toBe(0);
    const visits = entries(rows, 'visits');
    const fit = line(visits.map((visit) => (visit.age as number) - 50), visits.map((visit) => visit.systolic as number));
    // 16,000 visits: the slope is known to about 0.004, the scatter around the line to about 0.03.
    expect(Math.abs(fit.slope - 1), `slope of blood pressure on age: ${fit.slope.toFixed(3)}, where 1 was asked for`).toBeLessThan(0.025);
    expect(Math.abs(fit.residualSd - 5), `scatter around the line: ${fit.residualSd.toFixed(3)}, where 5 was asked for`).toBeLessThan(0.15);
  });

  it('two fields of the same list both rise', () => {
    const schema = survey({ pregnancies: entriesOf({ age_at_end: integer(15, 50), year: integer(1960, 2020), outcome: coded({ 1: 'Live birth', 2: 'Other' }) }, { minItems: 2, maxItems: 6 }) });
    const spec: SimulationSpec = { variables: { 'pregnancies[].age_at_end': { ascending: true }, 'pregnancies[].year': { ascending: true } } };
    const rows = records(schema, spec, 3000);
    expect(backwards(rows, 'pregnancies', (entry) => entry.age_at_end as number), 'women whose ages go backwards').toBe(0);
    expect(backwards(rows, 'pregnancies', (entry) => entry.year as number), 'women whose years go backwards').toBe(0);
    // The values are those drawn without the order: each of the two fields spreads over its whole range.
    const plain = records(schema, {}, 3000);
    rows.forEach((row, i) => {
      for (const field of ['age_at_end', 'year']) {
        expect(listOf(row, 'pregnancies').map((entry) => entry[field])).toEqual(listOf(plain[i]!, 'pregnancies').map((entry) => entry[field] as number).sort((a, b) => a - b));
      }
      expect(listOf(row, 'pregnancies').map((entry) => entry.outcome)).toEqual(listOf(plain[i]!, 'pregnancies').map((entry) => entry.outcome));
    });
  });

  it('on another field it leaves the time key rising', () => {
    const schema = survey({ visits: entriesOf({ visit_date: { type: 'string', pattern: DATE, 'x-role': 'time key' }, age: integer(20, 90), weight: integer(40, 140) }, { minItems: 2, maxItems: 6 }) });
    const rows = records(schema, { variables: { 'visits[].age': { ascending: true } } }, 3000);
    expect(backwards(rows, 'visits', (visit) => visit.age as number), 'participants whose ages go backwards').toBe(0);
    expect(backwards(rows, 'visits', (visit) => dayOf(visit.visit_date)), 'participants whose dates go backwards').toBe(0);
  });

  it('the description of the schema names every field that rises, with the specification taken into account', () => {
    const schema = survey({ visits: entriesOf({ visit_date: { type: 'string', pattern: DATE, 'x-role': 'time key' }, age: integer(20, 90), weight: integer(40, 140) }, { minItems: 2, maxItems: 6 }) });
    const rising = (spec: SimulationSpec): string[] =>
      describeSimulator(simulate(schema, spec))
        .variables.filter((variable) => variable.byDefault.startsWith('rises from one entry of the list to the next'))
        .map((variable) => variable.path)
        .sort();
    expect(rising({})).toEqual(['visits[].visit_date']);
    expect(rising({ variables: { 'visits[].age': { ascending: true } } })).toEqual(['visits[].age', 'visits[].visit_date']);
    expect(rising({ variables: { 'visits[].visit_date': { ascending: false } } })).toEqual([]);
    expect(rising({ variables: { 'visits[].visit_date': { ascending: false }, 'visits[].weight': { ascending: true } } })).toEqual(['visits[].weight']);
  });

  it('a rule of the entry that asks about the rising value holds in every entry: a pension only from the age of 65', () => {
    const schema = survey({
      interviews: entriesOf({ age: integer(40, 90), pension: integer(0, 5000, NOT_APPLICABLE) }, { minItems: 2, maxItems: 6 }, [
        rule({ age: { maximum: 64 } }, { pension: { const: -666 } }, { pension: { minimum: 0 } }),
      ]),
    });
    const sim = simulate(schema, { variables: { 'interviews[].age': { ascending: true } } });
    const rows = sim.records(3000) as Row[];
    expectValid(schema, rows);
    expect(backwards(rows, 'interviews', (entry) => entry.age as number)).toBe(0);
    const all = entries(rows, 'interviews');
    expect(countWhere(all, (entry) => ((entry.age as number) <= 64) !== (entry.pension === -666)), 'interviews with a pension before 65, or none from 65').toBe(0);
    expect(sim.diagnostics.attempts, 'every record at the first attempt').toBe(3000);
  });

  it('special codes keep their place: an event that did not happen has no age, and the ages of the others rise around it', () => {
    const schema = survey({
      events: entriesOf({ happened: yesNo(), age: integer(40, 90, NOT_APPLICABLE), decade: integer(4, 9, NOT_APPLICABLE) }, { minItems: 2, maxItems: 6 }, [
        rule({ happened: { const: 0 } }, { age: { const: -666 } }, { age: { minimum: 0 } }),
      ]),
    });
    const spec: SimulationSpec = { variables: { 'events[].age': { ascending: true }, 'events[].decade': { formula: 'floor(age / 10)' } } };
    const rows = records(schema, spec, 3000);
    const all = entries(rows, 'events');
    expect(countWhere(all, (event) => (event.happened === 0) !== (event.age === -666))).toBe(0);
    expectAbout(countWhere(all, (event) => event.happened === 0), all.length, 0.5, 'events that did not happen');
    expect(backwards(rows, 'events', (event) => (event.age === -666 ? undefined : (event.age as number)))).toBe(0);
    // The decade follows the age the event holds, and does not apply where there is no age.
    expect(countWhere(all, (event) => event.decade !== (event.age === -666 ? -666 : Math.floor((event.age as number) / 10)))).toBe(0);
  });
});

describe('putting a list in order keeps it valid and reproducible', () => {
  it('same seed, same data; a record is the same alone, in a batch or in the whole table', () => {
    const whole = records(clinic, YEAR_FOLLOWS, 1500, 31);
    expect(records(clinic, YEAR_FOLLOWS, 1500, 31)).toEqual(whole);
    const sim = simulate(clinic, YEAR_FOLLOWS, 31);
    expect(sim.records(25, 800)).toEqual(whole.slice(800, 825));
    expect(sim.record(1234)).toEqual(whole[1234]);
    expect(records(clinic, YEAR_FOLLOWS, 50, 32)).not.toEqual(whole.slice(0, 50));
  });

  it('entries that must all differ still do', () => {
    const schema = survey({ steps: { ...entriesOf({ level: integer(1, 4), double: integer(2, 8) }, { minItems: 2, maxItems: 4 }), uniqueItems: true } });
    const rows = records(schema, { variables: { 'steps[].level': { ascending: true }, 'steps[].double': { formula: 'level * 2' } } }, 3000);
    expect(backwards(rows, 'steps', (step) => step.level as number)).toBe(0);
    expect(countWhere(entries(rows, 'steps'), (step) => step.double !== (step.level as number) * 2)).toBe(0);
    expect(countWhere(rows, (row) => new Set(listOf(row, 'steps').map((step) => JSON.stringify(step))).size < listOf(row, 'steps').length), 'lists with two equal entries').toBe(0);
  });

  it('a list that must contain an entry of some kind still does, also when the kind is told by the rising value', () => {
    const fields = { age: integer(40, 90), decade: integer(4, 9), kind: coded({ a: 'Admission', b: 'Check-up', c: 'Discharge' }) };
    const spec: SimulationSpec = { variables: { 'events[].age': { ascending: true }, 'events[].decade': { formula: 'floor(age / 10)' } } };
    const admitted = survey({ events: { ...entriesOf(fields, { minItems: 2, maxItems: 6 }), contains: { properties: { kind: { const: 'a' } }, required: ['kind'] } } });
    const old = survey({ events: { ...entriesOf(fields, { minItems: 2, maxItems: 6 }), contains: { properties: { age: { minimum: 80 } }, required: ['age'] } } });
    for (const schema of [admitted, old]) {
      const sim = simulate(schema, spec);
      const rows = sim.records(2000) as Row[];
      expectValid(schema, rows);
      expect(backwards(rows, 'events', (event) => event.age as number)).toBe(0);
      expect(countWhere(entries(rows, 'events'), (event) => event.decade !== Math.floor((event.age as number) / 10))).toBe(0);
      expect(sim.diagnostics.attempts, 'every record at the first attempt').toBe(2000);
    }
  });

  it('entries that may be missing as a whole (null) keep their place', () => {
    const entry = { type: 'object', properties: { age: integer(40, 90), decade: integer(4, 9) }, required: ['age', 'decade'], additionalProperties: false };
    const schema = survey({ visits: { type: 'array', minItems: 2, maxItems: 6, items: { anyOf: [entry, { type: 'null', title: 'Missing (visit not held)' }] } } });
    const spec: SimulationSpec = {
      variables: { 'visits[]': { probabilities: { null: 0.25 } }, 'visits[].age': { ascending: true }, 'visits[].decade': { formula: 'floor(age / 10)' } },
    };
    const rows = records(schema, spec, 3000);
    const held = (row: Row): Row[] => (row.visits as Array<Row | null>).filter((visit): visit is Row => visit !== null);
    expect(countWhere(rows, (row) => !rises(held(row).map((visit) => visit.age as number)))).toBe(0);
    const all = rows.flatMap(held);
    expect(countWhere(all, (visit) => visit.decade !== Math.floor((visit.age as number) / 10))).toBe(0);
    expectAbout(rows.flatMap((row) => row.visits as Array<Row | null>).length - all.length, rows.flatMap((row) => row.visits as Array<Row | null>).length, 0.25, 'visits not held');
  });

  it('a list inside the entries of a list: both can rise, and each entry still agrees with itself and with the entry around it', () => {
    const schema = survey({
      courses: entriesOf(
        {
          start: integer(2000, 2020),
          start_decade: integer(200, 202),
          doses: entriesOf({ day: integer(1, 60), week: integer(0, 9), course_start: integer(2000, 2020) }, { minItems: 1, maxItems: 4 }),
        },
        { minItems: 2, maxItems: 4 },
      ),
    });
    const spec: SimulationSpec = {
      variables: {
        'courses[].start': { ascending: true },
        'courses[].start_decade': { formula: 'floor(start / 10)' },
        'courses[].doses[].day': { ascending: true },
        'courses[].doses[].week': { formula: 'floor(day / 7)' },
        'courses[].doses[].course_start': { formula: '`../start`' },
      },
    };
    const rows = records(schema, spec, 2000);
    expect(backwards(rows, 'courses', (course) => course.start as number)).toBe(0);
    const courses = entries(rows, 'courses');
    expect(countWhere(courses, (course) => course.start_decade !== Math.floor((course.start as number) / 10))).toBe(0);
    expect(backwards(courses, 'doses', (dose) => dose.day as number)).toBe(0);
    for (const course of courses) {
      for (const dose of listOf(course, 'doses')) {
        expect(dose.week).toBe(Math.floor((dose.day as number) / 7));
        expect(dose.course_start).toBe(course.start);
      }
    }
  });

  it('a model that is fitted to an overall figure still meets it when it reads a rising value: 30% ill over all visits', () => {
    const schema = survey({
      visits: entriesOf({ visit_number: { type: 'integer', minimum: 1, maximum: 6, 'x-role': 'entity key' }, year: { type: 'integer', minimum: 2000, maximum: 2020, 'x-role': 'time key' }, ill: yesNo() }, { minItems: 2, maxItems: 6 }),
    });
    const spec: SimulationSpec = {
      variables: {
        'visits[].ill': {
          model: { type: 'logistic', prevalence: 0.3, terms: [{ variable: 'year', center: 2010, per: 5, oddsRatio: 2 }, { variable: 'visit_number', center: 3, oddsRatio: 1.3 }] },
        },
      },
    };
    const rows = records(schema, spec, 10_000);
    expect(backwards(rows, 'visits', (visit) => visit.year as number)).toBe(0);
    const visits = entries(rows, 'visits');
    const ill = (list: Row[]): number => countWhere(list, (visit) => visit.ill === 1) / list.length;
    // About 40,000 visits: the share is known to 0.0023; the model was fitted on a pilot of 4,000 participants.
    expect(Math.abs(ill(visits) - 0.3), `ill at ${(100 * ill(visits)).toFixed(1)}% of visits, where 30% was asked for`).toBeLessThan(0.02);
    // The later the visit, the more often ill: the model reads the year the visit ended up with.
    expect(ill(visits.filter((visit) => (visit.year as number) >= 2015))).toBeGreaterThan(3 * ill(visits.filter((visit) => (visit.year as number) < 2005)));
  });
});
