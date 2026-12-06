/**
 * Skip patterns, with no specification. For every usual way of writing a rule in a data
 * dictionary, three things are checked on a large simulated sample:
 *
 * - every record is valid (Ajv is the judge);
 * - the rule holds the way an epidemiologist reads it: "not applicable" is recorded exactly for
 *   the people the question was not asked of, and for nobody else;
 * - both sides of the rule occur, in the proportions the gate's answers imply. No branch is
 *   silently starved.
 */

import { describe, expect, it } from 'vitest';
import { DONT_KNOW, NOT_APPLICABLE, NOT_APPLICABLE_TEXT, REFUSED, coded, column, countWhere, drawValid, expectAbout, expectEquallyLikely, expectEvenSpread, integer, rule, survey, table, tally, yesNo } from './helpers.js';
import type { Row } from './helpers.js';
import type { Json, JsonObject } from '../../src/index.js';

const N = 4000;

/** Records in which "not applicable" and the skip condition disagree, in either direction. */
function disagreements(rows: readonly Row[], variable: string, skipped: (row: Row) => boolean, code: Json = -666): number {
  return countWhere(rows, (row) => (row[variable] === code) !== skipped(row));
}

describe('one gate', () => {
  it('a yes/no gate: never-smokers skip the follow-up questions, ever-smokers answer them', () => {
    const schema = survey(
      {
        ever_smoked: yesNo(REFUSED),
        cigarettes_per_day: integer(1, 80, NOT_APPLICABLE, DONT_KNOW, REFUSED),
        age_started: integer(8, 70, NOT_APPLICABLE, DONT_KNOW),
      },
      [
        // The house style: the skip pattern and its applicability half are two rules.
        rule({ ever_smoked: { enum: [0, -999] } }, { cigarettes_per_day: { const: -666 }, age_started: { const: -666 } }),
        rule({ ever_smoked: { const: 1 } }, { cigarettes_per_day: { not: { const: -666 } }, age_started: { not: { const: -666 } } }),
      ],
    );
    const rows = drawValid(schema, N);
    expectEquallyLikely(column(rows, 'ever_smoked'), [0, 1], 'ever_smoked');
    expect(disagreements(rows, 'cigarettes_per_day', (row) => row.ever_smoked === 0)).toBe(0);
    expect(disagreements(rows, 'age_started', (row) => row.ever_smoked === 0)).toBe(0);
    const smokers = rows.filter((row) => row.ever_smoked === 1);
    expectEvenSpread(column(smokers, 'cigarettes_per_day'), 1, 80, 'cigarettes_per_day of ever-smokers', true);
    expectEvenSpread(column(smokers, 'age_started'), 8, 70, 'age_started of ever-smokers', true);
  });

  it('a gate on a list of codes: only the employed report working hours', () => {
    const schema = survey(
      {
        employment: coded({ 1: 'Employed', 2: 'Self-employed', 3: 'Unemployed', 4: 'Retired', 5: 'Student' }),
        hours_per_week: integer(1, 80, NOT_APPLICABLE),
      },
      [rule({ employment: { enum: [3, 4, 5] } }, { hours_per_week: { const: -666 } }), rule({ employment: { enum: [1, 2] } }, { hours_per_week: { not: { const: -666 } } })],
    );
    const rows = drawValid(schema, N);
    expectEquallyLikely(column(rows, 'employment'), [1, 2, 3, 4, 5], 'employment');
    expect(disagreements(rows, 'hours_per_week', (row) => [3, 4, 5].includes(row.employment as number))).toBe(0);
    expectEvenSpread(column(rows.filter((row) => (row.employment as number) <= 2), 'hours_per_week'), 1, 80, 'hours of the employed', true);
  });

  it('a gate on an age range: screening is asked from age 50', () => {
    const schema = survey({ age: integer(18, 89), colonoscopy_ever: yesNo(NOT_APPLICABLE, DONT_KNOW) }, [
      rule({ age: { maximum: 49 } }, { colonoscopy_ever: { const: -666 } }),
      rule({ age: { minimum: 50 } }, { colonoscopy_ever: { not: { const: -666 } } }),
    ]);
    const rows = drawValid(schema, N);
    expectEvenSpread(column(rows, 'age'), 18, 89, 'age', true);
    expect(disagreements(rows, 'colonoscopy_ever', (row) => (row.age as number) < 50)).toBe(0);
    expectEquallyLikely(column(rows.filter((row) => (row.age as number) >= 50), 'colonoscopy_ever'), [0, 1], 'colonoscopy_ever from age 50');
  });

  it('a gate on a decimal measure: obesity class is recorded from a BMI of 30', () => {
    const schema = survey({ bmi: { type: 'number', minimum: 15, maximum: 45 }, obesity_class: coded({ 1: 'Class I', 2: 'Class II', 3: 'Class III' }, NOT_APPLICABLE) }, [
      rule({ bmi: { exclusiveMaximum: 30 } }, { obesity_class: { const: -666 } }),
      rule({ bmi: { minimum: 30 } }, { obesity_class: { not: { const: -666 } } }),
    ]);
    const rows = drawValid(schema, N);
    expect(disagreements(rows, 'obesity_class', (row) => (row.bmi as number) < 30)).toBe(0);
    expectAbout(countWhere(rows, (row) => (row.bmi as number) >= 30), N, 1 / 2, 'records with a BMI of 30 or more');
  });

  it('if / then / else in one rule: only women are asked about pregnancy', () => {
    const schema = survey({ sex: coded({ 1: 'Male', 2: 'Female' }), pregnant_now: yesNo(NOT_APPLICABLE) }, [
      rule({ sex: { const: 2 } }, { pregnant_now: { enum: [0, 1] } }, { pregnant_now: { const: -666 } }),
    ]);
    const rows = drawValid(schema, N);
    expect(disagreements(rows, 'pregnant_now', (row) => row.sex === 1)).toBe(0);
    expectEquallyLikely(column(rows, 'sex'), [1, 2], 'sex');
    expectEquallyLikely(column(rows.filter((row) => row.sex === 2), 'pregnant_now'), [0, 1], 'pregnant_now of women');
  });

  it('a condition written without "required" works the same for a variable that is always there', () => {
    const schema = survey({ employed: yesNo(), occupation: coded({ 1: 'Manual', 2: 'Clerical', 3: 'Professional' }, NOT_APPLICABLE) }, [
      { if: { properties: { employed: { const: 0 } } }, then: { properties: { occupation: { const: -666 } } }, else: { properties: { occupation: { not: { const: -666 } } } } },
    ]);
    const rows = drawValid(schema, N);
    expect(disagreements(rows, 'occupation', (row) => row.employed === 0)).toBe(0);
    expectEquallyLikely(column(rows, 'employed'), [0, 1], 'employed');
  });

  it('a gate that is a date: the era follows the year of diagnosis', () => {
    const schema = survey(
      {
        diagnosis_date: { type: 'string', pattern: '^20(0[0-9]|1[0-9])-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' },
        staging_edition: coded({ 6: 'Sixth edition', 7: 'Seventh edition' }),
      },
      [rule({ diagnosis_date: { pattern: '^200' } }, { staging_edition: { const: 6 } }), rule({ diagnosis_date: { pattern: '^201' } }, { staging_edition: { const: 7 } })],
    );
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => (row.staging_edition === 6) !== (row.diagnosis_date as string).startsWith('200'))).toBe(0);
    expectAbout(countWhere(rows, (row) => row.staging_edition === 6), N, 1 / 2, 'records staged with the sixth edition');
  });

  it('a gate that holds a text code: no cause of death without a date of death', () => {
    const schema = survey(
      {
        vital_status: coded({ 1: 'Alive', 2: 'Deceased' }),
        death_date: { anyOf: [{ type: 'string', format: 'date' }, NOT_APPLICABLE_TEXT] },
        cause_of_death: { anyOf: [{ type: 'string', pattern: '^[A-Z][0-9]{2}$' }, NOT_APPLICABLE_TEXT] },
      },
      [
        rule({ vital_status: { const: 1 } }, { death_date: { const: 'NOT_APPLICABLE' } }, { death_date: { not: { const: 'NOT_APPLICABLE' } } }),
        rule({ death_date: { const: 'NOT_APPLICABLE' } }, { cause_of_death: { const: 'NOT_APPLICABLE' } }, { cause_of_death: { not: { const: 'NOT_APPLICABLE' } } }),
      ],
    );
    const rows = drawValid(schema, N);
    expect(disagreements(rows, 'death_date', (row) => row.vital_status === 1, 'NOT_APPLICABLE')).toBe(0);
    expect(disagreements(rows, 'cause_of_death', (row) => row.vital_status === 1, 'NOT_APPLICABLE')).toBe(0);
    expectEquallyLikely(column(rows, 'vital_status'), [1, 2], 'vital_status');
  });
});

describe('two gates', () => {
  const properties = { sex: coded({ 1: 'Male', 2: 'Female' }), age: integer(18, 89), mammogram_ever: yesNo(NOT_APPLICABLE) };
  const asked = (row: Row): boolean => row.sex === 2 && (row.age as number) >= 40;

  it.each<[string, JsonObject]>([
    ['one condition naming both variables', { required: ['sex', 'age'], properties: { sex: { const: 2 }, age: { minimum: 40 } } }],
    ['allOf', { allOf: [{ required: ['sex'], properties: { sex: { const: 2 } } }, { required: ['age'], properties: { age: { minimum: 40 } } }] }],
  ])('both must hold (%s): mammography is asked of women aged 40 or more', (_form, condition) => {
    const schema = survey(properties, [{ if: condition, then: { properties: { mammogram_ever: { not: { const: -666 } } } }, else: { properties: { mammogram_ever: { const: -666 } } } }]);
    const rows = drawValid(schema, N);
    expect(disagreements(rows, 'mammogram_ever', (row) => !asked(row))).toBe(0);
    expectAbout(countWhere(rows, asked), N, (1 / 2) * (50 / 72), 'women aged 40 or more');
    expectEquallyLikely(column(rows, 'sex'), [1, 2], 'sex');
    expectEvenSpread(column(rows, 'age'), 18, 89, 'age', true);
  });

  it('either may hold (anyOf): the medication review is for people with diabetes or hypertension', () => {
    const schema = survey({ diabetes: yesNo(), hypertension: yesNo(), medication_review: yesNo(NOT_APPLICABLE) }, [
      {
        if: { anyOf: [{ required: ['diabetes'], properties: { diabetes: { const: 1 } } }, { required: ['hypertension'], properties: { hypertension: { const: 1 } } }] },
        then: { properties: { medication_review: { not: { const: -666 } } } },
        else: { properties: { medication_review: { const: -666 } } },
      },
    ]);
    const rows = drawValid(schema, N);
    expect(disagreements(rows, 'medication_review', (row) => row.diabetes === 0 && row.hypertension === 0)).toBe(0);
    // All four combinations of the two gates occur, a quarter each.
    expectEquallyLikely(rows.map((row) => `${row.diabetes}${row.hypertension}`), ['00', '01', '10', '11'], 'diabetes and hypertension');
  });
});

describe('gates in a chain', () => {
  const schema = survey(
    {
      ever_drank: yesNo(),
      current_drinker: yesNo(NOT_APPLICABLE, REFUSED),
      drinks_per_week: integer(1, 60, NOT_APPLICABLE, DONT_KNOW),
      counselling_offered: yesNo(NOT_APPLICABLE),
    },
    [
      rule({ ever_drank: { const: 0 } }, { current_drinker: { const: -666 } }, { current_drinker: { not: { const: -666 } } }),
      rule({ current_drinker: { enum: [0, -666, -999] } }, { drinks_per_week: { const: -666 } }),
      rule({ current_drinker: { const: 1 } }, { drinks_per_week: { not: { const: -666 } } }),
      // Heavy drinkers only. A skipped drinks_per_week (-666) is below 15 as well.
      rule({ drinks_per_week: { minimum: 15 } }, { counselling_offered: { not: { const: -666 } } }, { counselling_offered: { const: -666 } }),
    ],
  );
  const rows = drawValid(schema, 6000);

  it('"not applicable" cascades down the chain and appears nowhere else', () => {
    expect(disagreements(rows, 'current_drinker', (row) => row.ever_drank === 0)).toBe(0);
    expect(disagreements(rows, 'drinks_per_week', (row) => row.current_drinker !== 1)).toBe(0);
    expect(disagreements(rows, 'counselling_offered', (row) => (row.drinks_per_week as number) < 15)).toBe(0);
  });

  it('every path through the chain occurs, in the proportions the answers imply', () => {
    expectAbout(countWhere(rows, (row) => row.ever_drank === 0), rows.length, 1 / 2, 'never drank');
    expectAbout(countWhere(rows, (row) => row.current_drinker === 0), rows.length, 1 / 4, 'former drinkers');
    expectAbout(countWhere(rows, (row) => row.current_drinker === 1), rows.length, 1 / 4, 'current drinkers');
    expectAbout(countWhere(rows, (row) => (row.drinks_per_week as number) >= 15), rows.length, (1 / 4) * (46 / 60), 'heavy drinkers');
    expectAbout(countWhere(rows, (row) => row.counselling_offered === 1), rows.length, (1 / 4) * (46 / 60) * (1 / 2), 'heavy drinkers offered counselling');
  });

  it('no missing code is used anywhere along the chain', () => {
    for (const name of ['current_drinker', 'drinks_per_week', 'counselling_offered']) {
      expect(countWhere(rows, (row) => row[name] === -888 || row[name] === -999), name).toBe(0);
    }
  });
});

describe('lists', () => {
  it('a rule makes a list empty or not: only parents list their children', () => {
    const schema = survey({ has_children: yesNo(), children_birth_years: { type: 'array', maxItems: 5, items: { type: 'integer', minimum: 1970, maximum: 2020 } } }, [
      rule({ has_children: { const: 0 } }, { children_birth_years: { maxItems: 0 } }, { children_birth_years: { minItems: 1 } }),
    ]);
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => ((row.children_birth_years as number[]).length === 0) !== (row.has_children === 0))).toBe(0);
    expectEquallyLikely(column(rows, 'has_children'), [0, 1], 'has_children');
    const families = rows.filter((row) => row.has_children === 1).map((row) => (row.children_birth_years as number[]).length);
    expectEquallyLikely(families, [1, 2, 3, 4, 5], 'number of children of parents');
  });

  it('a list is the gate: nights in hospital are counted only when a stay is listed', () => {
    const stay = { type: 'object', properties: { ward: { enum: ['medical', 'surgical'] } }, required: ['ward'], additionalProperties: false };
    const schema = survey({ hospital_stays: { type: 'array', maxItems: 3, items: stay }, total_nights: integer(1, 60, NOT_APPLICABLE) }, [
      rule({ hospital_stays: { maxItems: 0 } }, { total_nights: { const: -666 } }, { total_nights: { not: { const: -666 } } }),
    ]);
    const rows = drawValid(schema, N);
    expect(disagreements(rows, 'total_nights', (row) => (row.hospital_stays as Row[]).length === 0)).toBe(0);
    expectEquallyLikely(rows.map((row) => (row.hospital_stays as Row[]).length), [0, 1, 2, 3], 'number of hospital stays');
  });

  it('a ticked option is the gate (contains): the type of diabetes is asked when diabetes is ticked', () => {
    const schema = survey(
      {
        conditions: { type: 'array', uniqueItems: true, items: { enum: ['asthma', 'diabetes', 'hypertension', 'arthritis'] } },
        diabetes_type: coded({ 1: 'Type 1', 2: 'Type 2' }, NOT_APPLICABLE, DONT_KNOW),
      },
      [rule({ conditions: { contains: { const: 'diabetes' } } }, { diabetes_type: { not: { const: -666 } } }, { diabetes_type: { const: -666 } })],
    );
    const rows = drawValid(schema, N);
    const ticked = (row: Row): boolean => (row.conditions as string[]).includes('diabetes');
    expect(disagreements(rows, 'diabetes_type', (row) => !ticked(row))).toBe(0);
    expect(countWhere(rows, ticked)).toBeGreaterThan(N / 5);
    expect(countWhere(rows, (row) => !ticked(row))).toBeGreaterThan(N / 5);
    expectEquallyLikely(column(rows.filter(ticked), 'diabetes_type'), [1, 2], 'diabetes_type when diabetes is ticked');
  });

  it('a rule inside the entries of a list: birth weight is recorded for live births only', () => {
    const pregnancy = {
      type: 'object',
      properties: { outcome: coded({ 1: 'Live birth', 2: 'Stillbirth', 3: 'Miscarriage' }), birth_weight_g: integer(500, 5500, NOT_APPLICABLE, DONT_KNOW) },
      required: ['outcome', 'birth_weight_g'],
      additionalProperties: false,
      allOf: [rule({ outcome: { const: 1 } }, { birth_weight_g: { not: { const: -666 } } }, { birth_weight_g: { const: -666 } })],
    };
    const schema = survey({ pregnancies: { type: 'array', maxItems: 4, items: pregnancy } });
    const rows = drawValid(schema, N);
    const entries = rows.flatMap((row) => row.pregnancies as Row[]);
    expect(disagreements(entries, 'birth_weight_g', (entry) => entry.outcome !== 1)).toBe(0);
    expectEquallyLikely(column(entries, 'outcome'), [1, 2, 3], 'pregnancies[].outcome');
    expectEvenSpread(column(entries.filter((entry) => entry.outcome === 1), 'birth_weight_g'), 500, 5500, 'birth weight of live births', true);
    // The rule is applied entry by entry: one woman can have both kinds of pregnancy.
    expect(countWhere(rows, (row) => new Set((row.pregnancies as Row[]).map((entry) => entry.birth_weight_g === -666)).size === 2)).toBeGreaterThan(N / 10);
  });

  it('a rule of the record that reaches into every entry of a list: the placebo arm gets no dose', () => {
    const visit = { type: 'object', properties: { dose_mg: integer(0, 100) }, required: ['dose_mg'], additionalProperties: false };
    const schema = survey({ arm: coded({ 1: 'Placebo', 2: 'Active' }), visits: { type: 'array', minItems: 1, maxItems: 4, items: visit } }, [
      rule({ arm: { const: 1 } }, { visits: { items: { properties: { dose_mg: { const: 0 } } } } }),
    ]);
    const rows = drawValid(schema, N);
    const doses = (row: Row): number[] => (row.visits as Row[]).map((visit) => visit.dose_mg as number);
    expect(countWhere(rows, (row) => row.arm === 1 && doses(row).some((dose) => dose !== 0))).toBe(0);
    expectEquallyLikely(column(rows, 'arm'), [1, 2], 'arm');
    expectEvenSpread(rows.filter((row) => row.arm === 2).flatMap(doses), 0, 100, 'doses in the active arm', true);
  });

  it('a rule of the record that reaches into a group: people without a job have no job details', () => {
    const job = {
      type: 'object',
      properties: { sector: coded({ 1: 'Public', 2: 'Private', 3: 'Voluntary' }, NOT_APPLICABLE), hours_per_week: integer(1, 80, NOT_APPLICABLE) },
      required: ['sector', 'hours_per_week'],
      additionalProperties: false,
    };
    const schema = survey({ employed: yesNo(), job }, [
      rule(
        { employed: { const: 0 } },
        { job: { properties: { sector: { const: -666 }, hours_per_week: { const: -666 } } } },
        { job: { properties: { sector: { not: { const: -666 } }, hours_per_week: { not: { const: -666 } } } } },
      ),
    ]);
    const rows = drawValid(schema, N);
    const jobs = rows.map((row) => ({ employed: row.employed, ...(row.job as Row) }) as Row);
    expect(disagreements(jobs, 'sector', (row) => row.employed === 0)).toBe(0);
    expect(disagreements(jobs, 'hours_per_week', (row) => row.employed === 0)).toBe(0);
    expectEquallyLikely(column(rows, 'employed'), [0, 1], 'employed');
  });
});

describe('rules that narrow the ordinary answers', () => {
  const schema = survey(
    {
      sex: coded({ 1: 'Male', 2: 'Female' }),
      cancer_site: coded({ 1: 'Breast', 2: 'Prostate', 3: 'Cervix', 4: 'Colon', 5: 'Lung', 6: 'Testis' }),
    },
    [rule({ sex: { const: 1 } }, { cancer_site: { enum: [1, 2, 4, 5, 6] } }), rule({ sex: { const: 2 } }, { cancer_site: { not: { enum: [2, 6] } } })],
  );
  const rows = drawValid(schema, 6000);

  it('no impossible combination occurs: no cervical cancer in men, no prostate or testicular cancer in women', () => {
    expect(countWhere(rows, (row) => row.sex === 1 && row.cancer_site === 3)).toBe(0);
    expect(countWhere(rows, (row) => row.sex === 2 && (row.cancer_site === 2 || row.cancer_site === 6))).toBe(0);
  });

  it('within each sex the sites that remain are equally likely, and the sexes stay balanced', () => {
    expectEquallyLikely(column(rows, 'sex'), [1, 2], 'sex');
    expectEquallyLikely(column(rows.filter((row) => row.sex === 1), 'cancer_site'), [1, 2, 4, 5, 6], 'cancer_site of men');
    expectEquallyLikely(column(rows.filter((row) => row.sex === 2), 'cancer_site'), [1, 3, 4, 5], 'cancer_site of women');
  });

  it('a rule narrows a measure: children have a lower maximum dose', () => {
    const doses = survey({ age_group: coded({ 1: 'Child', 2: 'Adult' }), dose_mg: integer(1, 400) }, [rule({ age_group: { const: 1 } }, { dose_mg: { maximum: 100 } })]);
    const sample = drawValid(doses, N);
    expectEvenSpread(column(sample.filter((row) => row.age_group === 1), 'dose_mg'), 1, 100, 'dose of children', true);
    expectEvenSpread(column(sample.filter((row) => row.age_group === 2), 'dose_mg'), 1, 400, 'dose of adults', true);
    expectEquallyLikely(column(sample, 'age_group'), [1, 2], 'age_group');
  });
});

describe('rules written with "not"', () => {
  const properties = { smoker: yesNo(), cigarettes_per_day: integer(1, 60, NOT_APPLICABLE) };
  const skip = { properties: { cigarettes_per_day: { const: -666 } } };
  const asked = { properties: { cigarettes_per_day: { not: { const: -666 } } } };

  it.each([
    ['the answer is negated in the condition', { if: { required: ['smoker'], properties: { smoker: { not: { const: 0 } } } }, then: asked, else: skip }],
    ['the whole condition is negated', { if: { not: { required: ['smoker'], properties: { smoker: { const: 1 } } } }, then: skip, else: asked }],
    ['the consequence is a negated condition', { if: { required: ['smoker'], properties: { smoker: { const: 1 } } }, then: { not: { required: ['cigarettes_per_day'], properties: { cigarettes_per_day: { const: -666 } } } }, else: skip }],
  ])('%s', (_form, written) => {
    const rows = drawValid(survey(properties, [written]), N);
    expect(disagreements(rows, 'cigarettes_per_day', (row) => row.smoker === 0)).toBe(0);
    expectEquallyLikely(column(rows, 'smoker'), [0, 1], 'smoker');
    expectEvenSpread(column(rows.filter((row) => row.smoker === 1), 'cigarettes_per_day'), 1, 60, 'cigarettes_per_day of smokers', true);
  });
});

describe('optional answers', () => {
  const properties = { vital_status: coded({ 1: 'Alive', 2: 'Deceased' }), death_year: integer(2000, 2020) };

  it.each([
    ['the property is forbidden otherwise', { properties: { death_year: false } }],
    ['"not required" otherwise', { not: { required: ['death_year'] } }],
  ])('a rule decides whether an answer is given (%s): a year of death for the deceased only', (_form, otherwise) => {
    const schema = table({
      properties,
      required: ['vital_status'],
      additionalProperties: false,
      allOf: [{ if: { required: ['vital_status'], properties: { vital_status: { const: 2 } } }, then: { required: ['death_year'] }, else: otherwise }],
    });
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => ('death_year' in row) !== (row.vital_status === 2))).toBe(0);
    expectEquallyLikely(column(rows, 'vital_status'), [1, 2], 'vital_status');
    expectEvenSpread(column(rows.filter((row) => row.vital_status === 2), 'death_year'), 2000, 2020, 'death_year of the deceased', true);
  });

  it('dependentRequired holds in every record: a proxy is never named without the relationship', () => {
    const schema = table({
      properties: { respondent: coded({ 1: 'Self', 2: 'Proxy' }), proxy_name: { type: 'string', pattern: '^[A-Z][a-z]{3,8}$' }, proxy_relationship: { enum: ['spouse', 'child', 'other'] } },
      required: ['respondent'],
      additionalProperties: false,
      dependentRequired: { proxy_name: ['proxy_relationship'] },
    });
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => 'proxy_name' in row && !('proxy_relationship' in row))).toBe(0);
  });

  it('dependentSchemas holds in every record: a date of death is given for the deceased only', () => {
    const schema = table({
      properties: { vital_status: coded({ 1: 'Alive', 2: 'Deceased' }), death_date: { type: 'string', format: 'date' } },
      required: ['vital_status'],
      additionalProperties: false,
      dependentSchemas: { death_date: { properties: { vital_status: { const: 2 } } } },
    });
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => 'death_date' in row && row.vital_status !== 2)).toBe(0);
    // Both kinds of record occur: the date is left out for the living.
    expectEquallyLikely(column(rows, 'vital_status'), [1, 2], 'vital_status');
    expect(countWhere(rows, (row) => 'death_date' in row)).toBeGreaterThan(N / 4);
  });

  it('a rule that asks whether an optional answer was given produces records of both kinds', () => {
    // "A spouse's age is given for the married, and only for them."
    const schema = table({
      properties: { married: yesNo(), spouse_age: integer(18, 90) },
      required: ['married'],
      additionalProperties: false,
      allOf: [{ if: { required: ['spouse_age'] }, then: { properties: { married: { const: 1 } } }, else: { properties: { married: { const: 0 } } } }],
    });
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => ('spouse_age' in row) !== (row.married === 1))).toBe(0);
    expect(countWhere(rows, (row) => row.married === 1), 'married people').toBeGreaterThan(0);
    expect(countWhere(rows, (row) => row.married === 0), 'unmarried people').toBeGreaterThan(0);
  });

  it('a record limited to three of its four optional answers can be simulated', () => {
    const schema = table({ properties: { asthma: yesNo(), diabetes: yesNo(), stroke: yesNo(), cancer: yesNo() }, additionalProperties: false, minProperties: 2, maxProperties: 3 });
    const rows = drawValid(schema, 500);
    expect(rows).toHaveLength(500);
  });

  it('which optional answers a limited record leaves out differs from record to record', () => {
    const conditions = ['asthma', 'diabetes', 'stroke', 'cancer'];
    const schema = table({ properties: Object.fromEntries(conditions.map((name) => [name, yesNo()])), additionalProperties: false, maxProperties: 3 });
    const rows = drawValid(schema, N);
    // As many answers as the limit allows, and every one of the four is the one left out equally often.
    expect(countWhere(rows, (row) => Object.keys(row).length !== 3), 'records without exactly three answers').toBe(0);
    expectEquallyLikely(rows.map((row) => conditions.find((name) => !(name in row))!), conditions, 'the answer that is left out');
  });

  it('an answer that a rule requires keeps its place within the limit, and the gate stays evenly split', () => {
    // "At most two entries per record; whoever had surgery gives its year."
    const schema = table({
      properties: { had_surgery: yesNo(), surgery_year: integer(1990, 2020), referral: yesNo(), second_opinion: yesNo() },
      required: ['had_surgery'],
      additionalProperties: false,
      maxProperties: 2,
      allOf: [{ if: { required: ['had_surgery'], properties: { had_surgery: { const: 1 } } }, then: { required: ['surgery_year'] } }],
    });
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => row.had_surgery === 1 && !('surgery_year' in row)), 'operated people without a year of surgery').toBe(0);
    expectEquallyLikely(column(rows, 'had_surgery'), [0, 1], 'had_surgery');
    // The others share the one remaining place equally.
    const others = rows.filter((row) => row.had_surgery === 0).map((row) => Object.keys(row).find((name) => name !== 'had_surgery')!);
    expectEquallyLikely(others, ['surgery_year', 'referral', 'second_opinion'], 'the second answer of people without surgery');
  });
});

describe('rules that could starve one side', () => {
  it('a skip rule written from the follow-up question\'s side still produces both groups', () => {
    // The same skip pattern as in the first test, read the other way round:
    // "if cigarettes per day is not applicable, the person does not smoke; otherwise they do".
    const schema = survey({ smoker: yesNo(), cigarettes_per_day: integer(1, 60, NOT_APPLICABLE) }, [
      rule({ cigarettes_per_day: { const: -666 } }, { smoker: { const: 0 } }, { smoker: { const: 1 } }),
    ]);
    const rows = drawValid(schema, N);
    expect(disagreements(rows, 'cigarettes_per_day', (row) => row.smoker === 0)).toBe(0);
    expect(countWhere(rows, (row) => row.smoker === 1), 'smokers').toBeGreaterThan(0);
    expect(countWhere(rows, (row) => row.smoker === 0), 'non-smokers').toBeGreaterThan(0);
  });

  it('read from the follow-up question\'s side, the answers of the question that comes first are still equally likely', () => {
    const schema = survey({ smoking: coded({ 0: 'Never', 1: 'Current', 2: 'Former' }), cigarettes_per_day: integer(1, 60, NOT_APPLICABLE, REFUSED) }, [
      rule({ cigarettes_per_day: { const: -666 } }, { smoking: { enum: [0, 2] } }, { smoking: { const: 1 } }),
    ]);
    const rows = drawValid(schema, N);
    expectEquallyLikely(column(rows, 'smoking'), [0, 1, 2], 'smoking');
    expect(disagreements(rows, 'cigarettes_per_day', (row) => row.smoking !== 1)).toBe(0);
    expect(countWhere(rows, (row) => row.cigarettes_per_day === -999), 'refusals').toBe(0);
  });

  it('a rule that asks whether a number was given: those it sends elsewhere get "not applicable", never a missing code', () => {
    // "Whoever has an age at diagnosis was diagnosed (confirmed or suspected); everybody else was not."
    const schema = survey({ age_at_diagnosis: integer(0, 99, NOT_APPLICABLE, DONT_KNOW, REFUSED), diagnosis: coded({ 1: 'Confirmed', 2: 'Suspected', 3: 'None' }) }, [
      rule({ age_at_diagnosis: { minimum: 0 } }, { diagnosis: { enum: [1, 2] } }, { diagnosis: { const: 3 } }),
    ]);
    const rows = drawValid(schema, N);
    expectEquallyLikely(column(rows, 'diagnosis'), [1, 2, 3], 'diagnosis');
    expect(disagreements(rows, 'age_at_diagnosis', (row) => row.diagnosis === 3)).toBe(0);
    expect(countWhere(rows, (row) => row.age_at_diagnosis === -888 || row.age_at_diagnosis === -999), 'missing codes').toBe(0);
  });

  it('a rule that asks for a missing code from the follow-up side changes nothing: nobody refuses by default', () => {
    const schema = survey({ smoker: yesNo(), cigarettes_per_day: integer(1, 60, REFUSED) }, [
      rule({ cigarettes_per_day: { const: -999 } }, { smoker: { const: 0 } }, { smoker: { const: 1 } }),
    ]);
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => row.cigarettes_per_day === -999), 'refusals').toBe(0);
    expect(countWhere(rows, (row) => row.smoker !== 1), 'records the rule does not allow without a refusal').toBe(0);
  });

  it('a yes/no gate stays evenly split when its rule asks a tick-all list to contain an option', () => {
    const schema = survey({ takes_aspirin: yesNo(), medications: { type: 'array', uniqueItems: true, maxItems: 4, items: { enum: ['aspirin', 'statin', 'metformin', 'insulin', 'other'] } } }, [
      rule({ takes_aspirin: { const: 1 } }, { medications: { contains: { const: 'aspirin' } } }, { medications: { not: { contains: { const: 'aspirin' } } } }),
    ]);
    const rows = drawValid(schema, N);
    expect(countWhere(rows, (row) => (row.medications as string[]).includes('aspirin') !== (row.takes_aspirin === 1))).toBe(0);
    expectEquallyLikely(column(rows, 'takes_aspirin'), [0, 1], 'takes_aspirin');
  });

  it('a rule whose condition names a missing code changes nothing by default: nobody refuses', () => {
    const schema = survey({ ever_smoked: yesNo(REFUSED), pack_years: { anyOf: [{ type: 'number', minimum: 0, maximum: 150 }, { const: -555, title: 'Not available (an input is missing)', 'x-value-kind': 'sentinel' }] } }, [
      rule({ ever_smoked: { const: -999 } }, { pack_years: { const: -555 } }),
      rule({ ever_smoked: { const: 0 } }, { pack_years: { const: 0 } }),
    ]);
    const rows = drawValid(schema, N);
    expect([...tally(column(rows, 'ever_smoked')).keys()].sort()).toEqual(['0', '1']);
    expect(countWhere(rows, (row) => row.pack_years === -555)).toBe(0);
    expect(countWhere(rows, (row) => row.ever_smoked === 0 && row.pack_years !== 0)).toBe(0);
  });
});
