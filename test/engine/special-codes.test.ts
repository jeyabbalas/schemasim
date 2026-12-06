/**
 * Special codes, with no specification. A data dictionary gives a variable two kinds of special
 * code: structural ones ("not applicable": the question was not asked) and missing ones
 * (refused, don't know, unknown, not measured). The documented default is:
 *
 * - a missing code is never used unless a rule of the schema requires one: by default nobody
 *   refuses and nothing is unknown;
 * - "not applicable" is used exactly where a rule calls for it, and nowhere else;
 * - where a rule leaves a variable no ordinary answer, a special code is used: the structural
 *   one if it is allowed, a missing one otherwise.
 *
 * The codes are written in every way dictionaries write them: with `x-value-kind`, by label
 * alone, as bare conventional numbers beside a measure, as `null`, as text.
 */

import { describe, expect, it } from 'vitest';
import { describe as describeSchema } from '../../src/index.js';
import type { JsonObject, ValueKind } from '../../src/index.js';
import { DONT_KNOW, NOT_APPLICABLE, REFUSED, SENTINEL, UNKNOWN_TEXT, coded, column, countWhere, drawValid, expectEquallyLikely, expectEvenSpread, integer, rule, survey, table, tally, yesNo } from './helpers.js';
import type { Row } from './helpers.js';

const N = 4000;

/** The kind `describe` reports for each code of a variable, keyed by the code's JSON text. */
function kinds(schema: JsonObject, path: string): Record<string, ValueKind> {
  const variable = describeSchema({ schemas: [{ uri: 'test.schema.json', schema }] }).variables.find((candidate) => candidate.path === path);
  if (!variable) throw new Error(`describe() reports no variable ${path}`);
  return Object.fromEntries(variable.levels.map((level) => [JSON.stringify(level.value), level.kind]));
}

describe('with no rules, no special code is used', () => {
  const visit = {
    type: 'object',
    properties: { weight_kg: { anyOf: [{ type: 'number', minimum: 35, maximum: 200 }, NOT_APPLICABLE, DONT_KNOW] }, fasting: yesNo(REFUSED) },
    required: ['weight_kg', 'fasting'],
    additionalProperties: false,
  };
  const schema = survey({
    // Codes marked with x-value-kind.
    education: coded({ 1: 'Primary', 2: 'Secondary', 3: 'Tertiary' }, DONT_KNOW, REFUSED),
    smoking: coded({ 0: 'Never', 1: 'Former', 2: 'Current' }, NOT_APPLICABLE, REFUSED),
    packs_per_day: integer(0, 5, NOT_APPLICABLE),
    // Codes told apart by their labels alone.
    income_band: coded({ 1: 'Low', 2: 'Middle', 3: 'High', 7: 'Not applicable', 8: "Don't know", 9: 'Refused' }),
    marital_status: coded({ 1: 'Single', 2: 'Married', 3: 'Widowed', 99: 'Unknown' }),
    // Bare conventional codes beside a measure.
    height_cm: { anyOf: [{ type: 'number', minimum: 120, maximum: 210 }, { const: 666 }, { const: 888 }, { const: 999 }] },
    // null for "not measured", written both ways.
    weight_kg: { anyOf: [{ type: 'number', minimum: 35, maximum: 200 }, { type: 'null', title: 'Missing (not measured)' }] },
    pulse: { type: ['integer', 'null'], minimum: 40, maximum: 180 },
    // Text codes beside a number and beside text.
    pain_score: { anyOf: [{ type: 'integer', minimum: 0, maximum: 10 }, { const: '.' }, { const: '.r', title: 'Refused' }] },
    diagnosis_date: { anyOf: [{ type: 'string', format: 'date' }, UNKNOWN_TEXT] },
    occupation: { anyOf: [{ type: 'string', minLength: 3, maxLength: 30 }, { const: 'REFUSED', title: 'Refused', ...SENTINEL }] },
    // Inside lists.
    ancestry: { type: 'array', uniqueItems: true, minItems: 1, items: { oneOf: [{ const: 1, title: 'African' }, { const: 2, title: 'Asian' }, { const: 3, title: 'European' }, REFUSED] } },
    visits: { type: 'array', minItems: 1, maxItems: 3, items: visit },
  });
  const rows = drawValid(schema, N);
  const visits = rows.flatMap((row) => row.visits as Row[]);

  it.each([
    ['education', [-888, -999]],
    ['smoking', [-999]],
    ['income_band', [8, 9]],
    ['marital_status', [99]],
    ['height_cm', [888, 999]],
    ['weight_kg', [null]],
    ['pulse', [null]],
    ['pain_score', ['.', '.r']],
    ['diagnosis_date', ['UNKNOWN']],
    ['occupation', ['REFUSED']],
  ])('%s never holds a missing code', (name, codes) => {
    expect(countWhere(rows, (row) => (codes as unknown[]).includes(row[name]))).toBe(0);
  });

  it.each([
    ['smoking', -666],
    ['packs_per_day', -666],
    ['income_band', 7],
    ['height_cm', 666],
  ])('%s never holds its "not applicable" code', (name, code) => {
    expect(countWhere(rows, (row) => row[name] === code)).toBe(0);
  });

  it('no special code appears inside a list either', () => {
    expect(countWhere(rows, (row) => (row.ancestry as number[]).includes(-999)), 'records with Refused ticked').toBe(0);
    expect(countWhere(visits, (visit) => typeof visit.weight_kg !== 'number' || visit.weight_kg < 0), 'visits without a weight').toBe(0);
    expect(countWhere(visits, (visit) => visit.fasting === -999), 'visits with fasting refused').toBe(0);
  });

  it('the ordinary answers stay equally likely', () => {
    expectEquallyLikely(column(rows, 'education'), [1, 2, 3], 'education');
    expectEquallyLikely(column(rows, 'smoking'), [0, 1, 2], 'smoking');
    expectEquallyLikely(column(rows, 'income_band'), [1, 2, 3], 'income_band');
    expectEquallyLikely(column(rows, 'marital_status'), [1, 2, 3], 'marital_status');
    expectEquallyLikely(column(rows, 'pain_score'), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'pain_score');
    expectEvenSpread(column(rows, 'height_cm'), 120, 210, 'height_cm');
    expectEvenSpread(column(rows, 'pulse'), 40, 180, 'pulse', true);
  });

  it('a code the dictionary marks as an ordinary value is drawn like one', () => {
    const site: JsonObject = { oneOf: [{ const: 1, title: 'Colon' }, { const: 2, title: 'Rectum' }, { const: 99, title: 'Other or unspecified site', 'x-value-kind': 'value' }] };
    expectEquallyLikely(column(drawValid(survey({ site }), N), 'site'), [1, 2, 99], 'site');
  });

  it('an optional answer is given all the same: nothing is missing by default', () => {
    const schema = table({ properties: { surname: { type: 'string', pattern: '^[A-Z][a-z]{2,9}$' }, middle_initial: { type: 'string', pattern: '^[A-Z]$' }, age: integer(18, 89) }, required: ['surname'], additionalProperties: false });
    for (const row of drawValid(schema, 1000)) expect(Object.keys(row).sort()).toEqual(['age', 'middle_initial', 'surname']);
  });
});

describe('"not applicable" appears exactly where a rule calls for it', () => {
  it('skipped questions hold the code, asked questions never do, and no missing code steps in', () => {
    const schema = survey(
      {
        ever_pregnant: yesNo(REFUSED),
        number_of_births: integer(0, 12, NOT_APPLICABLE, DONT_KNOW),
        age_at_first_birth: integer(12, 50, NOT_APPLICABLE, DONT_KNOW, REFUSED),
      },
      [
        rule({ ever_pregnant: { enum: [0, -999] } }, { number_of_births: { const: -666 }, age_at_first_birth: { const: -666 } }),
        rule({ ever_pregnant: { const: 1 } }, { number_of_births: { not: { const: -666 } } }),
        rule({ number_of_births: { minimum: 1 } }, { age_at_first_birth: { not: { const: -666 } } }, { age_at_first_birth: { const: -666 } }),
      ],
    );
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => (row.number_of_births === -666) !== (row.ever_pregnant === 0))).toBe(0);
    expect(countWhere(rows, (row) => (row.age_at_first_birth === -666) !== ((row.number_of_births as number) < 1))).toBe(0);
    for (const name of ['ever_pregnant', 'number_of_births', 'age_at_first_birth']) {
      expect(countWhere(rows, (row) => row[name] === -888 || row[name] === -999), `${name}: missing codes`).toBe(0);
    }
    // Women with no births (number_of_births = 0) are skipped too: the code is not only for the first gate.
    expect(countWhere(rows, (row) => row.number_of_births === 0 && row.age_at_first_birth === -666)).toBeGreaterThan(0);
  });
});

describe('when a rule leaves no ordinary answer', () => {
  it('"not applicable" is used rather than a missing code, when both are allowed', () => {
    const schema = survey({ consented_to_bloods: yesNo(), cholesterol: { anyOf: [{ type: 'number', minimum: 2, maximum: 10 }, NOT_APPLICABLE, DONT_KNOW, REFUSED] } }, [
      rule({ consented_to_bloods: { const: 0 } }, { cholesterol: { enum: [-666, -888, -999] } }),
    ]);
    const rows = drawValid(schema, N);
    expect([...tally(column(rows.filter((row) => row.consented_to_bloods === 0), 'cholesterol')).keys()]).toEqual(['-666']);
    expect(countWhere(rows, (row) => row.consented_to_bloods === 1 && (row.cholesterol as number) < 0)).toBe(0);
  });

  it('a missing code is used when the rule allows nothing else, and only then', () => {
    const schema = survey({ interviewed_in_person: yesNo(), observed_gait: coded({ 1: 'Normal', 2: 'Impaired' }, DONT_KNOW, REFUSED) }, [
      rule({ interviewed_in_person: { const: 0 } }, { observed_gait: { enum: [-888, -999] } }),
    ]);
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => ((row.observed_gait as number) < 0) !== (row.interviewed_in_person === 0))).toBe(0);
    const codes = tally(column(rows.filter((row) => row.interviewed_in_person === 0), 'observed_gait'));
    expect([...codes.keys()].sort()).toEqual(['-888', '-999']);
  });

  it('a rule that names one missing code gets exactly that code', () => {
    const schema = survey({ respondent: coded({ 1: 'Self', 2: 'Proxy' }), self_rated_health: coded({ 1: 'Good', 2: 'Fair', 3: 'Poor' }, NOT_APPLICABLE, DONT_KNOW, REFUSED) }, [
      rule({ respondent: { const: 2 } }, { self_rated_health: { const: -888 } }),
    ]);
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => (row.self_rated_health === -888) !== (row.respondent === 2))).toBe(0);
    expectEquallyLikely(column(rows.filter((row) => row.respondent === 1), 'self_rated_health'), [1, 2, 3], 'self_rated_health of self-respondents');
  });

  it('a variable with nothing but special codes takes the structural one', () => {
    const rows = drawValid(survey({ retired_question: { oneOf: [NOT_APPLICABLE, DONT_KNOW, REFUSED] }, legacy_item: { enum: [-666, -888, -999] } }), 500);
    expect([...tally(column(rows, 'retired_question')).keys()]).toEqual(['-666']);
    expect([...tally(column(rows, 'legacy_item')).keys()]).toEqual(['-666']);
  });
});

describe('what describe() says each code is', () => {
  it('codes marked x-value-kind "sentinel": -666 is structural, -888 and -999 are missing', () => {
    const schema = survey({ smoking: coded({ 0: 'Never', 1: 'Ever' }, NOT_APPLICABLE, DONT_KNOW, REFUSED) });
    expect(kinds(schema, 'smoking')).toEqual({ '0': 'value', '1': 'value', '-666': 'structural', '-888': 'missing', '-999': 'missing' });
  });

  it('codes told apart by label alone', () => {
    const schema = survey({ income_band: coded({ 1: 'Low', 2: 'High', 6: 'Not asked (legitimate skip)', 7: 'Not applicable', 8: "Don't know", 9: 'Refused', 98: 'Unknown', 99: 'Prefer not to answer' }) });
    expect(kinds(schema, 'income_band')).toEqual({ '1': 'value', '2': 'value', '6': 'structural', '7': 'structural', '8': 'missing', '9': 'missing', '98': 'missing', '99': 'missing' });
  });

  it('bare conventional codes beside a measure: 666 is structural, 888 and 999 are missing', () => {
    const schema = survey({ height_cm: { anyOf: [{ type: 'number', minimum: 120, maximum: 210 }, { const: 666 }, { const: 888 }, { const: 999 }] } });
    expect(kinds(schema, 'height_cm')).toEqual({ '666': 'structural', '888': 'missing', '999': 'missing' });
  });

  it('null and text codes are missing codes', () => {
    const schema = survey({
      weight_kg: { anyOf: [{ type: 'number', minimum: 35, maximum: 200 }, { type: 'null', title: 'Missing (not measured)' }] },
      diagnosis_date: { anyOf: [{ type: 'string', format: 'date' }, UNKNOWN_TEXT, { const: 'NOT_APPLICABLE', title: 'Not applicable', ...SENTINEL }] },
    });
    expect(kinds(schema, 'weight_kg')).toEqual({ null: 'missing' });
    expect(kinds(schema, 'diagnosis_date')).toEqual({ '"UNKNOWN"': 'missing', '"NOT_APPLICABLE"': 'structural' });
  });

  it('a code marked x-value-kind "value" is an ordinary value whatever its number', () => {
    const schema = survey({ site: { oneOf: [{ const: 1, title: 'Colon' }, { const: 99, title: 'Other or unspecified site', 'x-value-kind': 'value' }] } });
    expect(kinds(schema, 'site')).toEqual({ '1': 'value', '99': 'value' });
  });

  it('an unlabelled code that a skip rule assigns is the structural one, and is simulated as such', () => {
    const schema = survey({ fasting: yesNo(), glucose: { anyOf: [{ type: 'number', minimum: 3, maximum: 20 }, { const: 888 }, { const: 999 }] } }, [
      rule({ fasting: { const: 0 } }, { glucose: { const: 888 } }, { glucose: { not: { const: 888 } } }),
    ]);
    expect(kinds(schema, 'glucose')).toEqual({ '888': 'structural', '999': 'missing' });
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => (row.glucose === 888) !== (row.fasting === 0))).toBe(0);
    expect(countWhere(rows, (row) => row.glucose === 999)).toBe(0);
  });
});
