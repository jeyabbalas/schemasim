/**
 * The public example package (examples/juniper-ridge: a fictional cancer-epidemiology cohort,
 * 11 schema files, 60 variables, 45 rules) simulated with no specification.
 *
 * - 2,000 participants are simulated and Ajv, loaded with all 11 files, finds the table valid.
 * - Every rule goes both ways in the sample: it applies to some participants and not to others.
 *   The only exceptions are the rules about missing codes, which cannot apply when nobody
 *   refuses and nothing is unknown.
 * - Special codes are where an epidemiologist expects them: no missing code anywhere, and
 *   "not applicable" only in records where the schema allows nothing else.
 * - Identifiers are unique, list entries are numbered, visit dates run forward.
 * - `describe` reports each special code with the right kind.
 * - The cohort is reproducible, and simulating it stays fast.
 */

import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { createSimulator, describe as describeSchema } from '../../src/index.js';
import type { Json, JsonObject, ValueKind } from '../../src/index.js';
import { loadSchemas } from '../../src/node.js';
import { column, countWhere, expectEquallyLikely, forAjv, judge } from './helpers.js';
import type { Row } from './helpers.js';

const DIRECTORY = fileURLToPath(new URL('../../examples/juniper-ridge/schemas', import.meta.url));
const INDEX = 'https://example.org/juniper-ridge/schemas/baseline/baseline.schema.json';
const COUNT = 2000;
const SEED = 2024;

const documents = await loadSchemas(DIRECTORY);
const rows = createSimulator({ schemas: documents, seed: SEED }).records(COUNT) as Row[];
const verdict = judge(documents, INDEX);

// The special codes of the package, as its README lists them.
const STRUCTURAL: Json[] = [-666, -777, 'NOT_APPLICABLE'];
const MISSING: Json[] = [-555, -888, -999, 'UNKNOWN', 'REFUSED', null];
/** Missing codes that are ordinary numbers elsewhere: 9 = "Prefer not to say", 999 = "Don't know". */
const MISSING_IN: Record<string, Json> = { household_income_band: 9, moderate_activity_minutes_per_week: 999 };
const isStructural = (value: Json | undefined): boolean => STRUCTURAL.some((code) => code === value);

// ---------------------------------------------------------------------------------------------
// The rules, read from the schema files
// ---------------------------------------------------------------------------------------------

interface Rule {
  /** "Skip pattern R009", "Applicability R009", "Smoking routing R011" ... */
  label: string;
  /** The list whose entries the rule is about, for a rule inside list entries. */
  list?: string;
  condition: JsonObject;
}

function rulesIn(entries: Json | undefined, list?: string): Rule[] {
  if (!Array.isArray(entries)) return [];
  return (entries as JsonObject[])
    .filter((entry) => entry.if !== undefined)
    .map((entry) => ({ label: `${list === undefined ? '' : `${list}[]: `}${String(entry.$comment).split(':')[0]}`, condition: entry.if as JsonObject, ...(list === undefined ? {} : { list }) }));
}

const index = documents.find((document) => (document.schema as JsonObject).$id === INDEX)!.schema as JsonObject;
const rules: Rule[] = [
  ...rulesIn((index.items as JsonObject).allOf),
  ...documents.flatMap((document) =>
    Object.entries(((document.schema as JsonObject).properties ?? {}) as Record<string, JsonObject>).flatMap(([name, property]) => rulesIn((property.items as JsonObject | undefined)?.allOf, name)),
  ),
];

/**
 * Rules whose condition is about missing codes only. By default nobody refuses and nothing is
 * unknown or unmeasured, so these cannot go both ways.
 */
const ABOUT_MISSING_CODES: Record<string, 'never applies' | 'always applies'> = {
  'Demographics routing R001': 'never applies', // "Refused" is ticked among the ancestry groups
  'Anthropometry routing R002': 'never applies', // height or weight was not measured
  'Anthropometry routing R003': 'always applies', // height and weight were both measured
  'Anthropometry routing R008': 'never applies', // bmi is not available
  'Smoking routing R012': 'never applies', // the smoking question was refused
  'Alcohol routing R014': 'never applies', // the drinking question was refused
};

/** Every code and bound a condition names: the members of `const` and `enum`, and the words for ranges and types. */
function named(condition: Json, found: Json[] = []): Json[] {
  if (Array.isArray(condition)) {
    for (const part of condition) named(part, found);
  } else if (condition !== null && typeof condition === 'object') {
    for (const [keyword, value] of Object.entries(condition)) {
      if (keyword === 'const') found.push(value);
      else if (keyword === 'enum') found.push(...(value as Json[]));
      else if (['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'type', 'pattern', 'minItems', 'maxItems'].includes(keyword)) found.push(keyword);
      else if (keyword !== 'required') named(value, found);
    }
  }
  return found;
}

/** How many of the rule's subjects (participants, or entries of its list) meet its condition, and how many do not. */
function outcomes(rule: Rule): { applies: number; not: number } {
  const holds = new Ajv2020({ strict: false }).compile(forAjv(rule.condition) as JsonObject);
  const subjects = rule.list === undefined ? rows : rows.flatMap((row) => row[rule.list!] as Row[]);
  const applies = countWhere(subjects, (subject) => holds(subject));
  return { applies, not: subjects.length - applies };
}

// ---------------------------------------------------------------------------------------------

describe('Juniper Ridge, simulated from its schema alone', () => {
  it('the package is the one these tests were written for: 11 files and 45 rules', () => {
    expect(documents).toHaveLength(11);
    expect(rules).toHaveLength(45);
    expect(new Set(rules.map((rule) => rule.label)).size).toBe(45);
    expect(rules.filter((rule) => rule.list !== undefined).map((rule) => rule.label).sort()).toEqual([
      'followup_visits[]: Applicability R032',
      'followup_visits[]: Skip pattern R032',
      'pregnancies[]: Applicability R020',
      'pregnancies[]: Skip pattern R020',
    ]);
  });

  it(`${COUNT} participants are simulated and the whole table is valid`, () => {
    expect(rows).toHaveLength(COUNT);
    const problem = verdict(rows);
    expect(problem, problem).toBeUndefined();
    for (const row of rows.slice(0, 50)) expect(Object.keys(row)).toHaveLength(60);
  });

  it('every participant has a different identifier', () => {
    const ids = column(rows, 'participant_id') as string[];
    expect(new Set(ids).size).toBe(COUNT);
    expect(ids.every((id) => /^JR[0-9]{6}$/.test(id))).toBe(true);
  });

  it('the first questions are answered evenly: sex, smoking, drinking', () => {
    expectEquallyLikely(column(rows, 'sex_at_birth'), [1, 2], 'sex_at_birth');
    expectEquallyLikely(column(rows, 'ever_smoked'), [0, 1], 'ever_smoked');
    expectEquallyLikely(column(rows, 'current_drinker'), [0, 1], 'current_drinker');
  });
});

describe('Juniper Ridge: every rule goes both ways', () => {
  it.each(rules.filter((rule) => !(rule.label in ABOUT_MISSING_CODES)))('$label applies to some and not to others', (rule) => {
    const { applies, not } = outcomes(rule);
    // At least one subject in fifty on each side; the rarest side in practice is one in fourteen.
    expect(applies, `${rule.label}: subjects it applies to`).toBeGreaterThanOrEqual((applies + not) / 50);
    expect(not, `${rule.label}: subjects it does not apply to`).toBeGreaterThanOrEqual((applies + not) / 50);
  });

  it.each(Object.entries(ABOUT_MISSING_CODES))('%s is about missing codes only, so by default it %s', (label, expected) => {
    const rule = rules.find((candidate) => candidate.label === label);
    expect(rule, `no rule is labelled ${label}`).toBeDefined();
    const { applies, not } = outcomes(rule!);
    expect(expected === 'never applies' ? applies : not).toBe(0);
  });

  it('the rules about missing codes are exactly the ones whose condition names nothing but missing codes', () => {
    const onlyMissingCodes = rules.filter((rule) => named(rule.condition).every((code) => [-555, -888, -999].includes(code as number))).map((rule) => rule.label);
    expect(onlyMissingCodes.sort()).toEqual(Object.keys(ABOUT_MISSING_CODES).sort());
  });
});

describe('Juniper Ridge: special codes', () => {
  it('no missing code appears anywhere: nobody refuses, nothing is unknown, nothing is unmeasured', () => {
    const found: string[] = [];
    const scan = (value: Json, path: string): void => {
      if (Array.isArray(value)) value.forEach((item) => scan(item, `${path}[]`));
      else if (value !== null && typeof value === 'object') for (const [name, inner] of Object.entries(value)) scan(inner, path === '' ? name : `${path}.${name}`);
      else if (MISSING.some((code) => code === value) || (path in MISSING_IN && MISSING_IN[path] === value)) found.push(`${path} = ${JSON.stringify(value)}`);
    };
    for (const row of rows) scan(row, '');
    expect([...new Set(found)]).toEqual([]);
  });

  it('"not applicable" is recorded only where the schema allows no ordinary answer', () => {
    // For each skipped answer, put ordinary answers of other participants in its place: the record must become invalid.
    const sample = rows.slice(0, 600);
    const needless: string[] = [];
    const ordinary = (values: Array<Json | undefined>): Json[] => [...new Map(values.filter((value) => value !== undefined && !isStructural(value)).map((value) => [JSON.stringify(value), value as Json])).values()].slice(0, 4);
    const names = Object.keys(rows[0]!);
    for (const name of names) {
      const answers = ordinary(column(rows, name));
      for (const row of sample) {
        if (!isStructural(row[name])) continue;
        const better = answers.find((answer) => verdict([{ ...row, [name]: answer }]) === undefined);
        if (better !== undefined) needless.push(`${name} = ${JSON.stringify(row[name])} for ${row.participant_id}, although ${JSON.stringify(better)} would be valid`);
      }
    }
    for (const list of ['pregnancies', 'followup_visits', 'family_cancers']) {
      const entries = rows.flatMap((row) => row[list] as Row[]);
      for (const field of Object.keys(entries[0] ?? {})) {
        const answers = ordinary(column(entries, field));
        for (const row of sample) {
          (row[list] as Row[]).forEach((entry, position) => {
            if (!isStructural(entry[field])) return;
            const replaced = (answer: Json): Row => ({ ...row, [list]: (row[list] as Row[]).map((other, i) => (i === position ? { ...other, [field]: answer } : other)) });
            const better = answers.find((answer) => verdict([replaced(answer)]) === undefined);
            if (better !== undefined) needless.push(`${list}[${position}].${field} = ${JSON.stringify(entry[field])} for ${row.participant_id}, although ${JSON.stringify(better)} would be valid`);
          });
        }
      }
    }
    expect(needless.slice(0, 5)).toEqual([]);
    // The check did look at something: most participants skip some question.
    expect(countWhere(sample, (row) => names.some((name) => isStructural(row[name])))).toBeGreaterThan(sample.length / 2);
  });

  it('describe() reports each special code with the right kind', () => {
    const description = describeSchema({ schemas: documents });
    const expected = (path: string, value: Json): ValueKind => {
      if (STRUCTURAL.some((code) => code === value)) return 'structural';
      if (MISSING.some((code) => code === value) || MISSING_IN[path] === value) return 'missing';
      return 'value';
    };
    const wrong: string[] = [];
    const seen = new Set<string>();
    for (const variable of description.variables) {
      for (const level of variable.levels) {
        seen.add(JSON.stringify(level.value));
        if (level.kind !== expected(variable.path, level.value)) wrong.push(`${variable.path}: ${JSON.stringify(level.value)} (${level.label ?? 'no label'}) is reported as ${level.kind}`);
      }
    }
    expect(wrong).toEqual([]);
    for (const code of [...STRUCTURAL, ...MISSING]) expect(seen, `no variable is reported with the code ${JSON.stringify(code)}`).toContain(JSON.stringify(code));
    const nonDrinker = description.variables.find((variable) => variable.path === 'drinks_per_week')?.levels.find((level) => level.value === -777);
    expect(nonDrinker?.kind).toBe('structural');
    expect(nonDrinker?.label).toMatch(/^Non-drinker/);
    const otherSite = description.variables.find((variable) => variable.path === 'cancer_site')?.levels.find((level) => level.value === 99);
    expect(otherSite?.kind).toBe('value');
  });

  it('describe() finds the 60 variables of the record and the 45 rules', () => {
    const description = describeSchema({ schemas: documents });
    expect(description.variables.filter((variable) => variable.depth === 0)).toHaveLength(60);
    expect(description.rules).toHaveLength(45);
    expect(description.warnings).toEqual([]);
  });
});

describe('Juniper Ridge: keys inside lists', () => {
  it('pregnancies and follow-up visits are numbered 1, 2, 3 ...', () => {
    for (const row of rows) {
      const pregnancies = row.pregnancies as Row[];
      const visits = row.followup_visits as Row[];
      expect(pregnancies.map((entry) => entry.pregnancy_number)).toEqual(pregnancies.map((_, i) => i + 1));
      expect(visits.map((entry) => entry.visit_number)).toEqual(visits.map((_, i) => i + 1));
    }
  });

  it('visit dates never go backwards', () => {
    const dates = rows.map((row) => (row.followup_visits as Row[]).map((entry) => entry.visit_date as string));
    expect(countWhere(dates, (list) => list.some((date, i) => i > 0 && date < list[i - 1]!))).toBe(0);
    expect(countWhere(dates, (list) => list.length > 1 && list[0]! < list.at(-1)!)).toBeGreaterThan(COUNT / 2);
  });
});

describe('Juniper Ridge: reproducible and fast', () => {
  it('the same seed gives the same cohort: as a table, record by record, in batches and in parts', () => {
    const again = createSimulator({ schemas: documents, seed: SEED });
    expect(again.records(300)).toEqual(rows.slice(0, 300));
    for (const k of [0, 1, 299, 1234, COUNT - 1]) expect(again.record(k), `record ${k}`).toEqual(rows[k]);
    expect([...again.batches(COUNT, { batchSize: 333 })].flat()).toEqual(rows);
    expect(again.records(500, 1500)).toEqual(rows.slice(1500));
  });

  it('a different seed gives a different cohort that is just as valid', () => {
    const other = createSimulator({ schemas: documents, seed: SEED + 1 }).records(500) as Row[];
    const problem = verdict(other);
    expect(problem, problem).toBeUndefined();
    expect(countWhere(other, (row) => JSON.stringify(row) === JSON.stringify(rows[other.indexOf(row)]))).toBe(0);
  });

  it('at least 2,000 participants a second are simulated', () => {
    const sim = createSimulator({ schemas: documents, seed: 99 });
    sim.records(300);
    let best = 0;
    for (let round = 0; round < 3; round++) {
      const started = performance.now();
      sim.records(2000, 300 + round * 2000);
      best = Math.max(best, 2000 / ((performance.now() - started) / 1000));
    }
    expect(best).toBeGreaterThan(2000);
  });
});
