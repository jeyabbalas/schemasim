/**
 * Validity, with no specification: for every kind of variable a data dictionary declares, the
 * simulated records satisfy the schema (Ajv is the judge) and the values are drawn the way the
 * documentation says: alternatives equally likely, numeric ranges uniform.
 *
 * - numbers: integers and decimals, exclusive bounds, steps (`multipleOf`);
 * - codes: `oneOf` of constants, `enum`, `const`, booleans, a number or a text code;
 * - text: patterns (identifiers, dates, numeric text), formats, length limits, free text;
 * - nesting: groups, lists of values, lists of entries, lookups, lists inside entries;
 * - composition: `$ref` into `$defs` and across files, category files joined by `allOf` and
 *   closed with `unevaluatedProperties: false`.
 */

import { describe, expect, it } from 'vitest';
import { NOT_APPLICABLE, REFUSED, coded, column, countWhere, draw, drawValid, expectAbout, expectEquallyLikely, expectEvenSpread, expectValid, integer, judge, rule, survey, table, tally, yesNo } from './helpers.js';
import type { Row } from './helpers.js';
import type { JsonObject, SchemaDocument } from '../../src/index.js';

describe('the judge (Ajv, with one correction)', () => {
  const schema = table({
    properties: { ticked: { type: 'array', items: { type: 'integer' } }, five_ticked: { enum: [0, 1] } },
    if: { properties: { ticked: { contains: { const: 5 } } } },
    then: { properties: { five_ticked: { const: 1 } } },
    else: { properties: { five_ticked: { const: 0 } } },
  });

  it('accepts a valid table in which an empty list follows a list that contains the value', () => {
    // Plain Ajv rejects this table: for the empty list it reuses the verdict of the list before.
    expect(judge(schema)([{ ticked: [5], five_ticked: 1 }, { ticked: [], five_ticked: 0 }])).toBeUndefined();
  });

  it('still rejects a table that breaks the rule', () => {
    expect(judge(schema)([{ ticked: [5], five_ticked: 1 }, { ticked: [], five_ticked: 1 }])).toMatch(/not valid at \/1/);
    expect(judge(schema)([{ ticked: [5], five_ticked: 0 }])).toMatch(/not valid at \/0/);
  });
});

describe('numbers', () => {
  const schema = survey({
    age: integer(18, 89),
    birth_year: { type: 'integer', minimum: 1990, maximum: 2020 },
    weight_kg: { type: 'number', minimum: 35, maximum: 200 },
    change_in_score: { type: 'number', minimum: -5, maximum: 5 },
    blood_ph: { type: 'number', exclusiveMinimum: 6.8, exclusiveMaximum: 7.8 },
    pain_score: { type: 'integer', exclusiveMinimum: 0, exclusiveMaximum: 11 },
    tablets_per_week: { type: 'integer', minimum: 0, maximum: 60, multipleOf: 5 },
    cups_per_day: { type: 'number', minimum: 0, maximum: 10, multipleOf: 0.5 },
    reference_value: { type: 'number', minimum: 2.5, maximum: 2.5 },
  });
  const rows = draw(schema, 4000);

  it('every record is valid', () => {
    expectValid(schema, rows);
  });

  it('integers are whole numbers and decimals are not all whole', () => {
    for (const row of rows) {
      expect(Number.isInteger(row.age)).toBe(true);
      expect(Number.isInteger(row.pain_score)).toBe(true);
    }
    expect(countWhere(rows, (row) => !Number.isInteger(row.weight_kg))).toBeGreaterThan(rows.length / 2);
  });

  it('exclusive bounds are never reached', () => {
    for (const row of rows) {
      expect(row.blood_ph as number).toBeGreaterThan(6.8);
      expect(row.blood_ph as number).toBeLessThan(7.8);
      expect(row.pain_score as number).toBeGreaterThanOrEqual(1);
      expect(row.pain_score as number).toBeLessThanOrEqual(10);
    }
  });

  it('a range with equal bounds gives that one value', () => {
    expect([...tally(column(rows, 'reference_value')).keys()]).toEqual(['2.5']);
  });

  it('every whole number of an integer range is equally likely', () => {
    expectEquallyLikely(column(rows, 'birth_year'), Array.from({ length: 31 }, (_, i) => 1990 + i), 'birth_year');
    expectEquallyLikely(column(rows, 'pain_score'), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'pain_score');
    expectEvenSpread(column(rows, 'age'), 18, 89, 'age', true);
  });

  it('a decimal range is covered evenly from end to end', () => {
    expectEvenSpread(column(rows, 'weight_kg'), 35, 200, 'weight_kg');
    expectEvenSpread(column(rows, 'change_in_score'), -5, 5, 'change_in_score');
    expectEvenSpread(column(rows, 'blood_ph'), 6.8, 7.8, 'blood_ph');
  });

  it('a measure recorded in steps stays on its steps', () => {
    for (const row of rows) {
      expect((row.tablets_per_week as number) % 5).toBe(0);
      expect(Number.isInteger((row.cups_per_day as number) * 2)).toBe(true);
    }
  });

  it('a whole-number measure recorded in steps takes each step equally often', () => {
    expectEquallyLikely(column(rows, 'tablets_per_week'), [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60], 'tablets_per_week');
  });

  it('a decimal measure recorded in steps takes each step equally often', () => {
    const quarters = survey({ dose_ml: { type: 'number', minimum: 1, maximum: 3, multipleOf: 0.25 } });
    expectEquallyLikely(column(drawValid(quarters, 4500), 'dose_ml'), [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3], 'dose_ml');
  });

  it('a whole-number measure recorded in coarse steps over a wide range is not given a missing code by default', () => {
    // 0, 250, ... 2000 mg are all allowed, so nothing calls for "Refused".
    const coarse = survey({ daily_dose_mg: { anyOf: [{ type: 'integer', minimum: 0, maximum: 2000, multipleOf: 250 }, REFUSED] } });
    const doses = column(drawValid(coarse, 2000), 'daily_dose_mg');
    expect(countWhere(doses, (dose) => dose === -999), 'records holding the Refused code').toBe(0);
    expectEquallyLikely(doses, [0, 250, 500, 750, 1000, 1250, 1500, 1750, 2000], 'daily_dose_mg');
  });
});

describe('codes', () => {
  const schema = survey({
    sex: coded({ 1: 'Male', 2: 'Female' }),
    tumour_site: { enum: ['colon', 'rectum', 'anus'] },
    grade: { enum: [1, 2, 3, 4] },
    study: { const: 'JRCS' },
    wave: { const: 2 },
    consented: { type: 'boolean' },
    stage: coded({ I: 'Stage I', II: 'Stage II', III: 'Stage III', IV: 'Stage IV' }),
    temperature: { anyOf: [{ type: 'number', minimum: 34, maximum: 42 }, { enum: ['low', 'high'] }] },
    lab_result: { type: ['integer', 'string'], minimum: 0, maximum: 30, pattern: '^(trace|positive)$' },
  });
  const rows = draw(schema, 4000);

  it('every record is valid', () => {
    expectValid(schema, rows);
  });

  it('the answers of a coded question are equally likely', () => {
    expectEquallyLikely(column(rows, 'sex'), [1, 2], 'sex');
    expectEquallyLikely(column(rows, 'tumour_site'), ['colon', 'rectum', 'anus'], 'tumour_site');
    expectEquallyLikely(column(rows, 'grade'), [1, 2, 3, 4], 'grade');
    expectEquallyLikely(column(rows, 'stage'), ['I', 'II', 'III', 'IV'], 'stage');
  });

  it('a constant is the same in every record', () => {
    expect([...tally(column(rows, 'study')).keys()]).toEqual(['"JRCS"']);
    expect([...tally(column(rows, 'wave')).keys()]).toEqual(['2']);
  });

  it('a yes/no flag (boolean) is true in about half of the records', () => {
    expectEquallyLikely(column(rows, 'consented'), [false, true], 'consented');
  });

  it('a variable that is a number or a text code takes both forms', () => {
    for (const name of ['temperature', 'lab_result']) {
      const numbers = countWhere(rows, (row) => typeof row[name] === 'number');
      const texts = countWhere(rows, (row) => typeof row[name] === 'string');
      expect(numbers + texts, name).toBe(rows.length);
      expect(numbers, `${name} as a number`).toBeGreaterThan(rows.length / 10);
      expect(texts, `${name} as text`).toBeGreaterThan(rows.length / 10);
    }
  });
});

describe('text', () => {
  const DATE_PATTERN = '^(19[89][0-9]|20[01][0-9])-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$';
  const patterns: Record<string, string> = {
    specimen_id: '^SP[0-9]{6}$',
    icd10: '^C[0-9]{2}(\\.[0-9])?$',
    diagnosis_date: DATE_PATTERN,
    postcode: '^[0-9]{5}$',
    tablets_text: '^(0|[1-9][0-9]{0,2})$',
    month: '^(0[1-9]|1[0-2])/20[0-9]{2}$',
  };
  const schema = survey({
    ...Object.fromEntries(Object.entries(patterns).map(([name, pattern]) => [name, { type: 'string', pattern }])),
    interview_date: { type: 'string', format: 'date' },
    recorded_at: { type: 'string', format: 'date-time' },
    contact_email: { type: 'string', format: 'email' },
    sample_uuid: { type: 'string', format: 'uuid' },
    clinic_url: { type: 'string', format: 'uri' },
    initials: { type: 'string', minLength: 2, maxLength: 3 },
    comment: { type: 'string', maxLength: 40 },
    free_text: { type: 'string' },
  });
  const rows = draw(schema, 2000);

  it('every record is valid, formats included', () => {
    expectValid(schema, rows);
  });

  it('text follows its pattern', () => {
    for (const [name, pattern] of Object.entries(patterns)) {
      const expression = new RegExp(pattern);
      expect(countWhere(rows, (row) => typeof row[name] !== 'string' || !expression.test(row[name] as string)), name).toBe(0);
    }
  });

  it('text respects its length limits', () => {
    for (const row of rows) {
      expect((row.initials as string).length).toBeGreaterThanOrEqual(2);
      expect((row.initials as string).length).toBeLessThanOrEqual(3);
      expect((row.comment as string).length).toBeLessThanOrEqual(40);
      expect(typeof row.free_text).toBe('string');
    }
  });

  it('a date is a day that exists, whether it is declared by format or by pattern', () => {
    const exists = (text: string): boolean => {
      const [year, month, day] = text.split('-').map(Number) as [number, number, number];
      const date = new Date(Date.UTC(year, month - 1, day));
      return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
    };
    for (const name of ['interview_date', 'diagnosis_date']) {
      const impossible = rows.map((row) => row[name] as string).filter((text) => !exists(text));
      expect(impossible, `${name}: days that do not exist`).toEqual([]);
    }
  });

  it('identifiers and dates vary from record to record', () => {
    expect(new Set(column(rows, 'specimen_id')).size).toBeGreaterThan(1950);
    expect(new Set(column(rows, 'diagnosis_date')).size).toBeGreaterThan(1500);
    expect(new Set(column(rows, 'postcode')).size).toBeGreaterThan(1900);
  });

  it.each([
    ['text that must be empty (maxLength 0)', { type: 'string', maxLength: 0 }],
    ['an e-mail address of at most 20 characters', { type: 'string', format: 'email', maxLength: 20 }],
  ])('%s can be simulated', (_name, text) => {
    const rows = drawValid(survey({ value: text as JsonObject }), 50);
    expect(rows).toHaveLength(50);
  });
});

describe('groups, lists and lookups', () => {
  const schema = survey({
    address: {
      type: 'object',
      properties: { region: { enum: ['north', 'south', 'east', 'west'] }, years_there: integer(0, 40) },
      required: ['region', 'years_there'],
      additionalProperties: false,
    },
    medications: { type: 'array', uniqueItems: true, maxItems: 4, items: { enum: ['aspirin', 'statin', 'metformin', 'insulin', 'other'] } },
    all_symptoms: { type: 'array', uniqueItems: true, minItems: 4, items: { enum: ['cough', 'fever', 'fatigue', 'pain'] } },
    systolic_readings: { type: 'array', minItems: 2, maxItems: 5, items: { type: 'number', minimum: 90, maximum: 180 } },
    pregnancies: {
      type: 'array',
      maxItems: 4,
      items: {
        type: 'object',
        properties: {
          outcome: coded({ 1: 'Live birth', 2: 'Stillbirth', 3: 'Miscarriage' }),
          weeks: integer(4, 42),
          complications: { type: 'array', uniqueItems: true, maxItems: 2, items: { enum: ['hypertension', 'diabetes', 'bleeding'] } },
        },
        required: ['outcome', 'weeks', 'complications'],
        additionalProperties: false,
      },
    },
    lab_results: { type: 'object', propertyNames: { pattern: '^[A-Z]{3}[0-9]$' }, additionalProperties: { type: 'number', minimum: 0, maximum: 500 }, minProperties: 1, maxProperties: 4 },
    doses_by_time: { type: 'object', propertyNames: { enum: ['morning', 'noon', 'night'] }, additionalProperties: integer(0, 3) },
    household: {
      type: 'object',
      properties: {
        members: {
          type: 'array',
          maxItems: 3,
          items: {
            type: 'object',
            properties: { age: integer(0, 99), conditions: { type: 'array', uniqueItems: true, maxItems: 2, items: { enum: ['asthma', 'diabetes', 'none'] } } },
            required: ['age', 'conditions'],
            additionalProperties: false,
          },
        },
      },
      required: ['members'],
      additionalProperties: false,
    },
  });
  const rows = draw(schema, 3000);
  const lengths = (name: string): number[] => rows.map((row) => (row[name] as unknown[]).length);

  it('every record is valid at every depth', () => {
    expectValid(schema, rows);
  });

  it('a group holds each of its variables, drawn like any other', () => {
    expectEquallyLikely(rows.map((row) => (row.address as Row).region), ['north', 'south', 'east', 'west'], 'address.region');
    expectEvenSpread(rows.map((row) => (row.address as Row).years_there), 0, 40, 'address.years_there', true);
  });

  it('a tick-all list never repeats an option, and every allowed number of ticks is equally likely', () => {
    for (const row of rows) {
      const ticked = row.medications as string[];
      expect(new Set(ticked).size).toBe(ticked.length);
    }
    expectEquallyLikely(lengths('medications'), [0, 1, 2, 3, 4], 'number of medications');
    const options = tally(rows.flatMap((row) => row.medications as string[]));
    expect([...options.keys()].sort()).toEqual(['"aspirin"', '"insulin"', '"metformin"', '"other"', '"statin"']);
  });

  it('a list that must hold every option holds each exactly once', () => {
    for (const row of rows) expect([...(row.all_symptoms as string[])].sort()).toEqual(['cough', 'fatigue', 'fever', 'pain']);
  });

  it('a list of measurements has every allowed length equally often', () => {
    expectEquallyLikely(lengths('systolic_readings'), [2, 3, 4, 5], 'number of readings');
    expectEvenSpread(rows.flatMap((row) => row.systolic_readings as number[]), 90, 180, 'systolic readings');
  });

  it('a list of entries has every allowed length, from none to the maximum', () => {
    expectEquallyLikely(lengths('pregnancies'), [0, 1, 2, 3, 4], 'number of pregnancies');
    const entries = rows.flatMap((row) => row.pregnancies as Row[]);
    expectEquallyLikely(column(entries, 'outcome'), [1, 2, 3], 'pregnancies[].outcome');
    expectEvenSpread(column(entries, 'weeks'), 4, 42, 'pregnancies[].weeks', true);
  });

  it('a lookup uses only the names and values it allows', () => {
    for (const row of rows) {
      const labs = row.lab_results as Record<string, number>;
      expect(Object.keys(labs).length).toBeGreaterThanOrEqual(1);
      expect(Object.keys(labs).length).toBeLessThanOrEqual(4);
      for (const [name, value] of Object.entries(labs)) {
        expect(name).toMatch(/^[A-Z]{3}[0-9]$/);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(500);
      }
      for (const name of Object.keys(row.doses_by_time as Row)) expect(['morning', 'noon', 'night']).toContain(name);
    }
    expect(countWhere(rows, (row) => Object.keys(row.doses_by_time as Row).length > 0)).toBeGreaterThan(rows.length / 2);
  });

  it('lists inside the entries of a list inside a group are filled too', () => {
    const members = rows.flatMap((row) => (row.household as Row).members as Row[]);
    expect(members.length).toBeGreaterThan(rows.length);
    expect(countWhere(members, (member) => (member.conditions as string[]).length === 2)).toBeGreaterThan(0);
    expect(countWhere(members, (member) => (member.conditions as string[]).length === 0)).toBeGreaterThan(0);
  });

  it('a long or open-ended list gets a few entries: from its minimum up to five more, equally often', () => {
    const reading = integer(90, 180);
    const sample = draw(
      survey({
        open: { type: 'array', items: reading },
        up_to_ten: { type: 'array', maxItems: 10, items: reading },
        at_least_two: { type: 'array', minItems: 2, items: reading },
        three_to_twenty: { type: 'array', minItems: 3, maxItems: 20, items: reading },
      }),
      3000,
    );
    const counts = (name: string): number[] => sample.map((row) => (row[name] as unknown[]).length);
    expectEquallyLikely(counts('open'), [0, 1, 2, 3, 4, 5], 'entries of an open-ended list');
    expectEquallyLikely(counts('up_to_ten'), [0, 1, 2, 3, 4, 5], 'entries of a list of up to ten');
    expectEquallyLikely(counts('at_least_two'), [2, 3, 4, 5, 6, 7], 'entries of a list of at least two');
    expectEquallyLikely(counts('three_to_twenty'), [3, 4, 5, 6, 7, 8], 'entries of a list of three to twenty');
  });
});

describe('shared definitions and category files', () => {
  it('a variable declared by $ref into $defs is simulated like one written out', () => {
    const schema: JsonObject = {
      ...survey(
        {
          ever_smoked: { $ref: '#/$defs/yes_no', title: 'Ever smoked' },
          age_started: { anyOf: [{ $ref: '#/$defs/age' }, { $ref: '#/$defs/not_applicable' }] },
        },
        [rule({ ever_smoked: { const: 0 } }, { age_started: { const: -666 } }, { age_started: { not: { const: -666 } } })],
      ),
      $defs: { yes_no: yesNo(), age: integer(8, 70), not_applicable: NOT_APPLICABLE, unused: { $ref: '#/$defs/age' } },
    };
    const rows = drawValid(schema, 3000);
    expectEquallyLikely(column(rows, 'ever_smoked'), [0, 1], 'ever_smoked');
    expect(countWhere(rows, (row) => (row.age_started === -666) !== (row.ever_smoked === 0)), 'records where "not applicable" and the gate disagree').toBe(0);
    expectEvenSpread(column(rows.filter((row) => row.ever_smoked === 1), 'age_started'), 8, 70, 'age_started of smokers', true);
  });

  const BASE = 'https://example.org/engine-test/schemas/';
  const documents: SchemaDocument[] = [
    {
      uri: 'survey/survey.schema.json',
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        $id: `${BASE}survey/survey.schema.json`,
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          allOf: [
            { $ref: 'categories/demographics.json' },
            { $ref: 'categories/smoking.json' },
            {
              $comment: 'Skip pattern R001: never-smokers are not asked how much they smoke.',
              if: { required: ['ever_smoked'], properties: { ever_smoked: { const: 0 } } },
              then: { properties: { cigarettes_per_day: { const: -666 } } },
            },
            {
              $comment: 'Applicability R001: ever-smokers are asked.',
              if: { required: ['ever_smoked'], properties: { ever_smoked: { const: 1 } } },
              then: { properties: { cigarettes_per_day: { not: { const: -666 } } } },
            },
          ],
          unevaluatedProperties: false,
        },
      },
    },
    {
      uri: 'survey/categories/demographics.json',
      schema: {
        $id: `${BASE}survey/categories/demographics.json`,
        type: 'object',
        properties: { person_id: { type: 'string', pattern: '^E[0-9]{5}$', 'x-role': 'primary key' }, age: { type: 'integer', minimum: 18, maximum: 89 }, sex: { $ref: '../../common/defs.json#/$defs/sex' } },
        required: ['person_id', 'age', 'sex'],
      },
    },
    {
      uri: 'survey/categories/smoking.json',
      schema: {
        $id: `${BASE}survey/categories/smoking.json`,
        type: 'object',
        properties: {
          ever_smoked: { $ref: '../../common/defs.json#/$defs/yes_no' },
          cigarettes_per_day: { anyOf: [{ type: 'integer', minimum: 1, maximum: 80 }, { $ref: '../../common/defs.json#/$defs/not_applicable' }, { $ref: '../../common/defs.json#/$defs/refused' }] },
        },
        required: ['ever_smoked', 'cigarettes_per_day'],
      },
    },
    {
      uri: 'common/defs.json',
      schema: { $id: `${BASE}common/defs.json`, $defs: { sex: coded({ 1: 'Male', 2: 'Female' }), yes_no: yesNo(), not_applicable: NOT_APPLICABLE, refused: REFUSED } },
    },
  ];

  it('category files joined by allOf and closed with unevaluatedProperties make one record', () => {
    const rows = drawValid(documents, 2000);
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(['age', 'cigarettes_per_day', 'ever_smoked', 'person_id', 'sex']);
    expect(new Set(column(rows, 'person_id')).size).toBe(rows.length);
    expectEquallyLikely(column(rows, 'sex'), [1, 2], 'sex');
  });

  it('a rule in the index file governs variables declared in a category file', () => {
    const rows = drawValid(documents, 2000);
    expect(countWhere(rows, (row) => (row.cigarettes_per_day === -666) !== (row.ever_smoked === 0))).toBe(0);
    expectAbout(countWhere(rows, (row) => row.ever_smoked === 0), rows.length, 1 / 2, 'never-smokers');
    expect(countWhere(rows, (row) => row.cigarettes_per_day === -999), 'records holding the Refused code').toBe(0);
  });

  it('the order in which the files are given does not matter', () => {
    const reversed = [...documents].reverse();
    expect(draw(reversed, 50)).toEqual(draw(documents, 50));
  });

  it('a record that allows undeclared properties gets only the declared ones', () => {
    const open = table({ properties: { age: integer(18, 89), sex: coded({ 1: 'Male', 2: 'Female' }) }, required: ['age'] });
    for (const row of drawValid(open, 500)) expect(Object.keys(row).sort()).toEqual(['age', 'sex']);
  });
});
