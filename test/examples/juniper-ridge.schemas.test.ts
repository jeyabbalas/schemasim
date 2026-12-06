/**
 * The Juniper Ridge example package (examples/juniper-ridge): a fictional cancer-epidemiology
 * cohort written in the schemify house style. It is the public fixture for the tests, the
 * documentation and the demo, so this file holds it to what it promises:
 *
 * - the schema files compile, and hand-written valid records are accepted — by Ajv and by QuaC;
 * - every rule fires on some valid record and can be broken on its own: one hand-written
 *   invalid record per rule, and more for the constraints that are not rules;
 * - the files follow the house style (complete `required` lists, resolving relative `$ref`s,
 *   rules in the canonical four-key form with a kind and an id);
 * - the rule set is consistent: every combination of gate values leaves every target a value;
 * - the README's tables of category files and rules say what the files say.
 */

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runQuac } from '@jeyabbalas/quac';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterAll, describe, expect, it } from 'vitest';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Obj = { [key: string]: Json };

const isObj = (value: Json | undefined): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);

// ---------------------------------------------------------------------------------------------
// The package
// ---------------------------------------------------------------------------------------------

const ROOT = fileURLToPath(new URL('../../examples/juniper-ridge', import.meta.url));
const SCHEMAS = join(ROOT, 'schemas');
const BASE = 'https://example.org/juniper-ridge/schemas/';
const INDEX = `${BASE}baseline/baseline.schema.json`;
const DRAFT = 'https://json-schema.org/draft/2020-12/schema';

interface Doc {
  /** Path below `schemas/`, with forward slashes. */
  file: string;
  id: string;
  schema: Obj;
}

const docs: Doc[] = readdirSync(SCHEMAS, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.json'))
  .map((file) => {
    const schema = JSON.parse(readFileSync(join(SCHEMAS, file), 'utf8')) as Obj;
    return { file: file.split(sep).join('/'), id: String(schema.$id), schema };
  })
  .sort((a, b) => a.file.localeCompare(b.file));

const byId = new Map(docs.map((doc) => [doc.id, doc]));
const mother = byId.get(INDEX)!.schema;
const motherItems = mother.items as Obj;
const motherAllOf = motherItems.allOf as Obj[];
const categories = docs.filter((doc) => doc.file.startsWith('baseline/categories/'));
/** The category files in the order the mother schema composes them. */
const composed = motherAllOf.filter((entry) => typeof entry.$ref === 'string').map((entry) => byId.get(new URL(entry.$ref as string, INDEX).href)!);

const ajv = new Ajv2020({ strict: false, allErrors: true });
for (const doc of docs) ajv.addSchema(doc.schema);
const validate = ajv.getSchema(INDEX)!;

/** The same package without its rules: what each variable may hold on its own. */
const SHAPE_BASE = 'https://example.org/juniper-ridge-shape/schemas/';
function withoutRules(node: Json): void {
  if (Array.isArray(node)) {
    node.forEach(withoutRules);
  } else if (isObj(node)) {
    if (Array.isArray(node.allOf)) {
      node.allOf = node.allOf.filter((entry) => !(isObj(entry) && 'if' in entry));
      if (node.allOf.length === 0) delete node.allOf;
    }
    Object.values(node).forEach(withoutRules);
  }
}
for (const doc of docs) {
  const copy = structuredClone(doc.schema);
  copy.$id = doc.id.replace(BASE, SHAPE_BASE);
  withoutRules(copy);
  ajv.addSchema(copy);
}
const validateShape = ajv.getSchema(INDEX.replace(BASE, SHAPE_BASE))!;

// ---------------------------------------------------------------------------------------------
// Variables and rules, read from the files
// ---------------------------------------------------------------------------------------------

interface Variable {
  name: string;
  schema: Obj;
  /** `$id` of the file that declares it: the base its `$ref`s resolve against. */
  home: string;
}

interface Rule {
  /** `Skip pattern`, `Applicability` or `<Domain> routing`. */
  kind: string;
  id: string;
  /** Name of the list whose entries the rule governs; '' for a rule on the record. */
  list: string;
  node: Obj;
  gates: string[];
  targets: string[];
  /** The condition holds for this record (or entry). */
  fires: (value: Json) => boolean;
  /** The record (or entry) satisfies the rule. */
  holds: (value: Json) => boolean;
}

/** Where rules live: the record, or the entries of one list. */
interface Scope {
  list: string;
  variables: Map<string, Variable>;
  rules: Rule[];
}

let compiled = 0;
function compileAt(schema: Obj, home: string): (value: Json) => boolean {
  return ajv.compile({ $id: new URL(`__compiled_${compiled++}.json`, home).href, ...schema }) as (value: Json) => boolean;
}

const RULE_COMMENT = /^(Skip pattern|Applicability|[A-Z][A-Za-z ]* routing) (R[0-9]{3}): \S/;

function readRule(node: Obj, list: string, home: string): Rule {
  const match = RULE_COMMENT.exec(String(node.$comment));
  if (!match) throw new Error(`rule without a kind and an id: ${String(node.$comment)}`);
  const when = node.if as Obj;
  const then = node.then as Obj;
  const clauses = Array.isArray(when.anyOf) ? (when.anyOf as Obj[]) : [when];
  return {
    kind: match[1]!,
    id: match[2]!,
    list,
    node,
    gates: [...new Set(clauses.flatMap((clause) => Object.keys(clause.properties as Obj)))],
    targets: Object.keys(then.properties as Obj),
    fires: compileAt(when, home),
    holds: compileAt({ if: when, then }, home),
  };
}

const record: Scope = { list: '', variables: new Map(), rules: [] };
const scopes: Scope[] = [record];
for (const doc of composed) {
  for (const [name, schema] of Object.entries(doc.schema.properties as Record<string, Obj>)) {
    record.variables.set(name, { name, schema, home: doc.id });
    const items = schema.items;
    if (isObj(items) && isObj(items.properties)) {
      const scope: Scope = { list: name, variables: new Map(), rules: [] };
      for (const [field, fieldSchema] of Object.entries(items.properties as Record<string, Obj>)) {
        scope.variables.set(field, { name: field, schema: fieldSchema, home: doc.id });
      }
      scope.rules = ((items.allOf ?? []) as Obj[]).map((node) => readRule(node, name, doc.id));
      scopes.push(scope);
    }
  }
}
record.rules = motherAllOf.filter((entry) => 'if' in entry).map((node) => readRule(node, '', INDEX));
const rules = scopes.flatMap((scope) => scope.rules);

const label = (rule: Rule): string => `${rule.kind} ${rule.id}`;

/** The rules a record breaks, as `Kind Rnnn`, with ` at list[position]` for a rule inside a list (positions count from 1). */
function brokenRules(candidate: Obj): string[] {
  const out: string[] = [];
  for (const rule of rules) {
    if (rule.list === '') {
      if (!rule.holds(candidate)) out.push(label(rule));
      continue;
    }
    const entries = candidate[rule.list];
    if (!Array.isArray(entries)) continue;
    entries.forEach((entry, i) => {
      if (!rule.holds(entry)) out.push(`${label(rule)} at ${rule.list}[${i + 1}]`);
    });
  }
  return out;
}

/** Where a record fails once the rules are set aside: `path: keyword`, the path counted from the record. */
function brokenConstraints(candidate: Obj): string[] {
  if (validateShape([candidate])) return [];
  return [...new Set((validateShape.errors ?? []).map((error) => `${error.instancePath.replace(/^\/0/, '') || '/'}: ${error.keyword}`))].sort();
}

// ---------------------------------------------------------------------------------------------
// Valid records
// ---------------------------------------------------------------------------------------------

/** A visit at which no new cancer was reported. */
const visit = (visit_number: number, visit_date: string, weight_kg: number, self_rated_health: number): Obj => ({
  visit_number, visit_date, weight_kg, self_rated_health, new_cancer_diagnosis: 0, cancer_site: -666, stage: -666,
});

const valid = {
  // Male, 45: never smoked, does not drink, no family history, no follow-up visits, no cancer.
  // Section E is skipped (-666) and so are both screening blocks (younger than 50).
  maleNeverSmoker45: {
    participant_id: 'JR000001', enrolment_site: 1, enrolment_date: '2010-03-15', questionnaire_mode: 1, recontact_consent: true,
    age_at_enrolment: 45, sex_at_birth: 1, education_level: 3, ancestry_groups: [3], marital_status: 2, household_income_band: 3,
    employment_status: 1, longest_occupation: 'Bus driver', residence: { region: 1, setting: 1, years_at_address: 12 },
    height_cm: 178.2, weight_kg: 74.5, waist_cm: 88, bmi: 23.5, bmi_category: 2,
    ever_smoked: 0, smoking_status: -666, age_started_smoking: -666, cigarettes_per_day: -666, years_since_quit: -666, pack_years: 0,
    current_drinker: 0, drinks_per_week: -777, fruit_veg_servings_per_day: 4, red_meat_servings_per_week: 3, moderate_activity_minutes_per_week: 150,
    age_at_menarche: -666, ever_pregnant: -666, number_of_pregnancies: -666, pregnancies: [],
    oral_contraceptive_ever: -666, menopausal_status: -666, age_at_menopause: -666, hormone_therapy_ever: -666,
    family_history_cancer: 0, family_cancers: [],
    self_rated_health: 2, hypertension_ever: 0, diabetes_ever: 0, aspirin_regular_use: 0,
    colorectal_screening_ever: -666, colorectal_screening_method: -666, years_since_colorectal_screening: -666, lung_ct_screening_ever: -666,
    resting_pulse_bpm: 64, fasting_sample: true, hours_since_last_meal: 11, biomarkers: { JRL014: 5.2, JRL120: 138 },
    followup_visits: [],
    vital_status: 1, cause_of_death: -666, followup_years: 11,
    cancer_diagnosis: 0, cancer_diagnosis_date: 'NOT_APPLICABLE', cancer_site: -666, cancer_stage: -666,
  },

  // Female, 62: current smoker and drinker, postmenopausal, three pregnancies (two live births
  // and a miscarriage), two relatives with cancer, screened, three visits, breast cancer in
  // follow-up, died of cancer.
  femaleCurrentSmoker62: {
    participant_id: 'JR000002', enrolment_site: 2, enrolment_date: '2010-11-02', questionnaire_mode: 3, recontact_consent: true,
    age_at_enrolment: 62, sex_at_birth: 2, education_level: 2, ancestry_groups: [3], marital_status: 4, household_income_band: 2,
    employment_status: 4, longest_occupation: 'Primary school teacher', residence: { region: 2, setting: 2, years_at_address: 31 },
    height_cm: 162, weight_kg: 68.4, waist_cm: 91.5, bmi: 26.1, bmi_category: 3,
    ever_smoked: 1, smoking_status: 1, age_started_smoking: 17, cigarettes_per_day: 15, years_since_quit: -666, pack_years: 33.8,
    current_drinker: 1, drinks_per_week: 6.5, fruit_veg_servings_per_day: 3, red_meat_servings_per_week: 5, moderate_activity_minutes_per_week: 60,
    age_at_menarche: 13, ever_pregnant: 1, number_of_pregnancies: 3,
    pregnancies: [
      { pregnancy_number: 1, outcome: 1, age_at_end: 24, breastfeeding_months: 9 },
      { pregnancy_number: 2, outcome: 3, age_at_end: 27, breastfeeding_months: -666 },
      { pregnancy_number: 3, outcome: 1, age_at_end: 29, breastfeeding_months: -888 },
    ],
    oral_contraceptive_ever: 1, menopausal_status: 2, age_at_menopause: 51, hormone_therapy_ever: 1,
    family_history_cancer: 1,
    family_cancers: [
      { relative: 1, cancer_site: 1, age_at_diagnosis: 58 },
      { relative: 2, cancer_site: 2, age_at_diagnosis: -888 },
    ],
    self_rated_health: 3, hypertension_ever: 1, diabetes_ever: 0, aspirin_regular_use: 1,
    colorectal_screening_ever: 1, colorectal_screening_method: 3, years_since_colorectal_screening: 3, lung_ct_screening_ever: 1,
    resting_pulse_bpm: 78, fasting_sample: false, hours_since_last_meal: 2, biomarkers: { JRL014: 8.9, JRL120: 141, JRL305: 0.42 },
    followup_visits: [
      visit(1, '2013-06-11', 68.9, 3),
      visit(2, '2014-06-17', 67.2, 3),
      { visit_number: 3, visit_date: '2019-07-02', weight_kg: 61, self_rated_health: 4, new_cancer_diagnosis: 1, cancer_site: 1, stage: 2 },
    ],
    vital_status: 2, cause_of_death: 1, followup_years: 6.4,
    cancer_diagnosis: 1, cancer_diagnosis_date: '2019-05-21', cancer_site: 1, cancer_stage: 2,
  },

  // Male, 58: former smoker (quit 12 years ago), never screened for colorectal cancer, asked
  // about lung screening, did not know his family history, two visits. BMI exactly 30.
  maleFormerSmoker58: {
    participant_id: 'JR000003', enrolment_site: 3, enrolment_date: '2011-04-19', questionnaire_mode: 2, recontact_consent: true,
    age_at_enrolment: 58, sex_at_birth: 1, education_level: 5, ancestry_groups: [3, 4], marital_status: 2, household_income_band: 5,
    employment_status: 2, longest_occupation: 'Electrician', residence: { region: 3, setting: 3, years_at_address: 22 },
    height_cm: 175, weight_kg: 91.9, waist_cm: 104.5, bmi: 30, bmi_category: 4,
    ever_smoked: 1, smoking_status: 2, age_started_smoking: 19, cigarettes_per_day: 20, years_since_quit: 12, pack_years: 27,
    current_drinker: 1, drinks_per_week: 14, fruit_veg_servings_per_day: 2, red_meat_servings_per_week: 7, moderate_activity_minutes_per_week: 0,
    age_at_menarche: -666, ever_pregnant: -666, number_of_pregnancies: -666, pregnancies: [],
    oral_contraceptive_ever: -666, menopausal_status: -666, age_at_menopause: -666, hormone_therapy_ever: -666,
    family_history_cancer: -888, family_cancers: [],
    self_rated_health: 3, hypertension_ever: 1, diabetes_ever: 1, aspirin_regular_use: 1,
    colorectal_screening_ever: 0, colorectal_screening_method: -666, years_since_colorectal_screening: -666, lung_ct_screening_ever: 0,
    resting_pulse_bpm: 72, fasting_sample: true, hours_since_last_meal: 10, biomarkers: { JRL014: 31.6 },
    followup_visits: [visit(1, '2013-09-03', 92.4, 3), visit(2, '2014-09-09', 90.8, 2)],
    vital_status: 1, cause_of_death: -666, followup_years: 11,
    cancer_diagnosis: 0, cancer_diagnosis_date: 'NOT_APPLICABLE', cancer_site: -666, cancer_stage: -666,
  },

  // Female, 34: never pregnant, premenopausal, never smoked, a sister with breast cancer.
  femaleNeverPregnant34: {
    participant_id: 'JR000004', enrolment_site: 1, enrolment_date: '2012-08-27', questionnaire_mode: 2, recontact_consent: false,
    age_at_enrolment: 34, sex_at_birth: 2, education_level: 6, ancestry_groups: [2, 7], marital_status: 1, household_income_band: 4,
    employment_status: 1, longest_occupation: 'Software tester', residence: { region: 1, setting: 1, years_at_address: 3 },
    height_cm: 165.5, weight_kg: 60, waist_cm: 71, bmi: 21.9, bmi_category: 2,
    ever_smoked: 0, smoking_status: -666, age_started_smoking: -666, cigarettes_per_day: -666, years_since_quit: -666, pack_years: 0,
    current_drinker: 1, drinks_per_week: 2, fruit_veg_servings_per_day: 6, red_meat_servings_per_week: 1, moderate_activity_minutes_per_week: 240,
    age_at_menarche: 12, ever_pregnant: 0, number_of_pregnancies: -666, pregnancies: [],
    oral_contraceptive_ever: 1, menopausal_status: 1, age_at_menopause: -666, hormone_therapy_ever: -666,
    family_history_cancer: 1, family_cancers: [{ relative: 3, cancer_site: 1, age_at_diagnosis: 41 }],
    self_rated_health: 1, hypertension_ever: 0, diabetes_ever: 0, aspirin_regular_use: 0,
    colorectal_screening_ever: -666, colorectal_screening_method: -666, years_since_colorectal_screening: -666, lung_ct_screening_ever: -666,
    resting_pulse_bpm: 58, fasting_sample: true, hours_since_last_meal: 24, biomarkers: {},
    followup_visits: [],
    vital_status: 1, cause_of_death: -666, followup_years: 11,
    cancer_diagnosis: 0, cancer_diagnosis_date: 'NOT_APPLICABLE', cancer_site: -666, cancer_stage: -666,
  },

  // Female, 51: an item-missing code wherever one is allowed — refused, don't know, not
  // available, the text codes, the blank pulse, 9 for income and 999 for activity. Refused
  // gates route like No; the cancer found in follow-up has no usable date and no stage.
  femaleMissingCodes51: {
    participant_id: 'JR000005', enrolment_site: 4, enrolment_date: '2011-12-05', questionnaire_mode: 1, recontact_consent: false,
    age_at_enrolment: 51, sex_at_birth: 2, education_level: -999, ancestry_groups: [-999], marital_status: -999, household_income_band: 9,
    employment_status: -999, longest_occupation: 'REFUSED', residence: { region: 5, setting: 3, years_at_address: -888 },
    height_cm: -555, weight_kg: -999, waist_cm: -555, bmi: -555, bmi_category: -555,
    ever_smoked: -999, smoking_status: -666, age_started_smoking: -666, cigarettes_per_day: -666, years_since_quit: -666, pack_years: -555,
    current_drinker: -999, drinks_per_week: -999, fruit_veg_servings_per_day: -888, red_meat_servings_per_week: -888, moderate_activity_minutes_per_week: 999,
    age_at_menarche: -888, ever_pregnant: -999, number_of_pregnancies: -666, pregnancies: [],
    oral_contraceptive_ever: -888, menopausal_status: -888, age_at_menopause: -666, hormone_therapy_ever: -666,
    family_history_cancer: -888, family_cancers: [],
    self_rated_health: -999, hypertension_ever: -888, diabetes_ever: -888, aspirin_regular_use: -888,
    colorectal_screening_ever: -888, colorectal_screening_method: -666, years_since_colorectal_screening: -666, lung_ct_screening_ever: -666,
    resting_pulse_bpm: null, fasting_sample: false, hours_since_last_meal: -888, biomarkers: { JRL014: -555 },
    followup_visits: [
      { visit_number: 1, visit_date: '2015-02-24', weight_kg: -555, self_rated_health: -999, new_cancer_diagnosis: 1, cancer_site: -888, stage: -888 },
    ],
    vital_status: 2, cause_of_death: -555, followup_years: 3.2,
    cancer_diagnosis: 1, cancer_diagnosis_date: 'UNKNOWN', cancer_site: 99, cancer_stage: -555,
  },

  // Female, 47: former smoker who does not know when she quit, one pregnancy that was
  // terminated, surgical menopause, underweight. An ever-smoker too young for lung screening.
  femaleFormerSmoker47: {
    participant_id: 'JR000006', enrolment_site: 2, enrolment_date: '2010-07-13', questionnaire_mode: 1, recontact_consent: true,
    age_at_enrolment: 47, sex_at_birth: 2, education_level: 4, ancestry_groups: [5], marital_status: 3, household_income_band: 1,
    employment_status: 3, longest_occupation: 'Hairdresser', residence: { region: 4, setting: 3, years_at_address: 0 },
    height_cm: 170, weight_kg: 50, waist_cm: 63.5, bmi: 17.3, bmi_category: 1,
    ever_smoked: 1, smoking_status: 2, age_started_smoking: 16, cigarettes_per_day: -888, years_since_quit: -888, pack_years: -555,
    current_drinker: 1, drinks_per_week: -888, fruit_veg_servings_per_day: 1, red_meat_servings_per_week: 9, moderate_activity_minutes_per_week: 30,
    age_at_menarche: 11, ever_pregnant: 1, number_of_pregnancies: 1,
    pregnancies: [{ pregnancy_number: 1, outcome: 4, age_at_end: 22, breastfeeding_months: -666 }],
    oral_contraceptive_ever: 0, menopausal_status: 3, age_at_menopause: 44, hormone_therapy_ever: -888,
    family_history_cancer: 0, family_cancers: [],
    self_rated_health: 5, hypertension_ever: 0, diabetes_ever: -888, aspirin_regular_use: 0,
    colorectal_screening_ever: -666, colorectal_screening_method: -666, years_since_colorectal_screening: -666, lung_ct_screening_ever: -666,
    resting_pulse_bpm: 96, fasting_sample: true, hours_since_last_meal: 14, biomarkers: { JRL014: 12.4, JRL077: 3.1 },
    followup_visits: [],
    vital_status: 1, cause_of_death: -666, followup_years: 11,
    cancer_diagnosis: 0, cancer_diagnosis_date: 'NOT_APPLICABLE', cancer_site: -666, cancer_stage: -666,
  },

  // Male, 70: ever-smoker who refused to say whether he smokes now, screened by stool test,
  // four visits, prostate cancer in follow-up, a brother and the father with cancer. BMI exactly 25.
  maleProstateCancer70: {
    participant_id: 'JR000007', enrolment_site: 3, enrolment_date: '2012-01-30', questionnaire_mode: 3, recontact_consent: true,
    age_at_enrolment: 70, sex_at_birth: 1, education_level: 1, ancestry_groups: [4], marital_status: 2, household_income_band: 2,
    employment_status: 4, longest_occupation: 'Sheep farmer', residence: { region: 4, setting: 3, years_at_address: 44 },
    height_cm: 168, weight_kg: 70.6, waist_cm: 97, bmi: 25, bmi_category: 3,
    ever_smoked: 1, smoking_status: -999, age_started_smoking: -888, cigarettes_per_day: -999, years_since_quit: -666, pack_years: -555,
    current_drinker: 1, drinks_per_week: 0, fruit_veg_servings_per_day: 5, red_meat_servings_per_week: 4, moderate_activity_minutes_per_week: 420,
    age_at_menarche: -666, ever_pregnant: -666, number_of_pregnancies: -666, pregnancies: [],
    oral_contraceptive_ever: -666, menopausal_status: -666, age_at_menopause: -666, hormone_therapy_ever: -666,
    family_history_cancer: 1,
    family_cancers: [
      { relative: 4, cancer_site: 4, age_at_diagnosis: 66 },
      { relative: 2, cancer_site: 3, age_at_diagnosis: 71 },
    ],
    self_rated_health: 4, hypertension_ever: 1, diabetes_ever: 0, aspirin_regular_use: 1,
    colorectal_screening_ever: 1, colorectal_screening_method: 1, years_since_colorectal_screening: 1, lung_ct_screening_ever: -888,
    resting_pulse_bpm: 61, fasting_sample: false, hours_since_last_meal: 5, biomarkers: { JRL014: 4.4, JRL210: 6.8 },
    followup_visits: [
      visit(1, '2013-03-05', 71.4, 3),
      visit(2, '2014-03-11', 70.8, 3),
      visit(3, '2015-03-17', 70.1, 3),
      { visit_number: 4, visit_date: '2017-03-21', weight_kg: 66.3, self_rated_health: 4, new_cancer_diagnosis: 1, cancer_site: 4, stage: 1 },
    ],
    vital_status: 1, cause_of_death: -666, followup_years: 3.8,
    cancer_diagnosis: 1, cancer_diagnosis_date: '2016-11-03', cancer_site: 4, cancer_stage: 1,
  },

  // Female, 55: never smoked (so no lung screening question although she is over 50), does not
  // drink, postmenopausal, two pregnancies (a stillbirth and a live birth), died of heart disease.
  femaleNeverSmoker55: {
    participant_id: 'JR000008', enrolment_site: 1, enrolment_date: '2011-09-14', questionnaire_mode: 2, recontact_consent: true,
    age_at_enrolment: 55, sex_at_birth: 2, education_level: 3, ancestry_groups: [6, 3], marital_status: 2, household_income_band: 6,
    employment_status: 5, longest_occupation: 'Pharmacy assistant', residence: { region: 1, setting: 2, years_at_address: 17 },
    height_cm: 158.4, weight_kg: 66, waist_cm: 84, bmi: 26.3, bmi_category: 3,
    ever_smoked: 0, smoking_status: -666, age_started_smoking: -666, cigarettes_per_day: -666, years_since_quit: -666, pack_years: 0,
    current_drinker: 0, drinks_per_week: -777, fruit_veg_servings_per_day: 5, red_meat_servings_per_week: 2, moderate_activity_minutes_per_week: 180,
    age_at_menarche: 14, ever_pregnant: 1, number_of_pregnancies: 2,
    pregnancies: [
      { pregnancy_number: 1, outcome: 2, age_at_end: 30, breastfeeding_months: -666 },
      { pregnancy_number: 2, outcome: 1, age_at_end: 32, breastfeeding_months: 0 },
    ],
    oral_contraceptive_ever: 0, menopausal_status: 2, age_at_menopause: 50, hormone_therapy_ever: 0,
    family_history_cancer: 0, family_cancers: [],
    self_rated_health: 2, hypertension_ever: 0, diabetes_ever: 0, aspirin_regular_use: -888,
    colorectal_screening_ever: 1, colorectal_screening_method: 2, years_since_colorectal_screening: 6, lung_ct_screening_ever: -666,
    resting_pulse_bpm: 69, fasting_sample: true, hours_since_last_meal: 9, biomarkers: { JRL120: 136 },
    followup_visits: [visit(1, '2013-10-08', 66.5, 2), visit(2, '2016-10-04', 64.9, 3)],
    vital_status: 2, cause_of_death: 2, followup_years: 8.7,
    cancer_diagnosis: 0, cancer_diagnosis_date: 'NOT_APPLICABLE', cancer_site: -666, cancer_stage: -666,
  },

  // Male, exactly 50: current smoker, so both screening blocks apply. BMI exactly 18.5, and 998
  // minutes of activity — one short of the code 999.
  maleCurrentSmoker50: {
    participant_id: 'JR000009', enrolment_site: 4, enrolment_date: '2012-05-22', questionnaire_mode: 3, recontact_consent: false,
    age_at_enrolment: 50, sex_at_birth: 1, education_level: 2, ancestry_groups: [1, 5, 8], marital_status: 1, household_income_band: 1,
    employment_status: 6, longest_occupation: 'Warehouse packer', residence: { region: 5, setting: 2, years_at_address: 1 },
    height_cm: 180, weight_kg: 59.9, waist_cm: 74.5, bmi: 18.5, bmi_category: 2,
    ever_smoked: 1, smoking_status: 1, age_started_smoking: 14, cigarettes_per_day: 30, years_since_quit: -666, pack_years: 54,
    current_drinker: 1, drinks_per_week: 21.5, fruit_veg_servings_per_day: 0, red_meat_servings_per_week: 10, moderate_activity_minutes_per_week: 998,
    age_at_menarche: -666, ever_pregnant: -666, number_of_pregnancies: -666, pregnancies: [],
    oral_contraceptive_ever: -666, menopausal_status: -666, age_at_menopause: -666, hormone_therapy_ever: -666,
    family_history_cancer: 1, family_cancers: [{ relative: 6, cancer_site: 9, age_at_diagnosis: 12 }],
    self_rated_health: 4, hypertension_ever: -888, diabetes_ever: 0, aspirin_regular_use: 0,
    colorectal_screening_ever: 1, colorectal_screening_method: 4, years_since_colorectal_screening: 0, lung_ct_screening_ever: 1,
    resting_pulse_bpm: 88, fasting_sample: false, hours_since_last_meal: 0, biomarkers: { JRL014: 22.7, JRL120: 133, JRL305: 1.05, JRL412: 0 },
    followup_visits: [visit(1, '2013-05-14', 60.3, 4)],
    vital_status: 1, cause_of_death: -666, followup_years: 11,
    cancer_diagnosis: 0, cancer_diagnosis_date: 'NOT_APPLICABLE', cancer_site: -666, cancer_stage: -666,
  },
} satisfies Record<string, Obj>;

type ValidName = keyof typeof valid;
const validRecords: Obj[] = Object.values(valid);

// ---------------------------------------------------------------------------------------------
// Invalid records: a valid record with one thing wrong
// ---------------------------------------------------------------------------------------------

interface Defect {
  /** What is wrong, in words. */
  name: string;
  from: ValidName;
  change: (record: Obj) => void;
  /** The one rule it breaks (as `brokenRules` names it), or the one place and keyword of the constraint it breaks. */
  breaks: string | { at: string; keyword: string };
}

/** An entry of a list, by its position counted from 1. */
function entry(candidate: Obj, list: string, position: number): Obj {
  return (candidate[list] as Obj[])[position - 1]!;
}

const aPregnancy: Obj = { pregnancy_number: 1, outcome: 1, age_at_end: 26, breastfeeding_months: 6 };
const aFamilyCancer: Obj = { relative: 1, cancer_site: 2, age_at_diagnosis: 70 };

/** One record per rule and half — and a second one where a rule has two ways in. */
const ruleBreaks: Defect[] = [
  { name: 'a refusal listed beside an ancestry group', from: 'maleNeverSmoker45', change: (r) => { r.ancestry_groups = [-999, 3]; }, breaks: 'Demographics routing R001' },
  { name: 'a BMI although height was not measured', from: 'maleNeverSmoker45', change: (r) => { r.height_cm = -555; }, breaks: 'Anthropometry routing R002' },
  { name: 'a BMI although weight was refused', from: 'femaleCurrentSmoker62', change: (r) => { r.weight_kg = -999; }, breaks: 'Anthropometry routing R002' },
  { name: 'no BMI although height and weight were measured', from: 'maleNeverSmoker45', change: (r) => { r.bmi = -555; r.bmi_category = -555; }, breaks: 'Anthropometry routing R003' },
  { name: 'a BMI of 17.3 filed as healthy weight', from: 'femaleFormerSmoker47', change: (r) => { r.bmi_category = 2; }, breaks: 'Anthropometry routing R004' },
  { name: 'a BMI of 23.5 filed as overweight', from: 'maleNeverSmoker45', change: (r) => { r.bmi_category = 3; }, breaks: 'Anthropometry routing R005' },
  { name: 'a BMI of 25.0 filed as healthy weight', from: 'maleProstateCancer70', change: (r) => { r.bmi_category = 2; }, breaks: 'Anthropometry routing R006' },
  { name: 'a BMI of 30.0 filed as overweight', from: 'maleFormerSmoker58', change: (r) => { r.bmi_category = 3; }, breaks: 'Anthropometry routing R007' },
  { name: 'a BMI category without a BMI', from: 'femaleMissingCodes51', change: (r) => { r.bmi_category = 2; }, breaks: 'Anthropometry routing R008' },
  { name: 'a never-smoker with cigarettes per day', from: 'maleNeverSmoker45', change: (r) => { r.cigarettes_per_day = 20; }, breaks: 'Skip pattern R009' },
  { name: 'a refusal at C1 with an age started smoking', from: 'femaleMissingCodes51', change: (r) => { r.age_started_smoking = 18; }, breaks: 'Skip pattern R009' },
  { name: 'an ever-smoker whose age started smoking was skipped', from: 'femaleCurrentSmoker62', change: (r) => { r.age_started_smoking = -666; }, breaks: 'Applicability R009' },
  { name: 'a current smoker with years since quitting', from: 'femaleCurrentSmoker62', change: (r) => { r.years_since_quit = 5; }, breaks: 'Skip pattern R010' },
  { name: 'a former smoker whose years since quitting were skipped', from: 'maleFormerSmoker58', change: (r) => { r.years_since_quit = -666; }, breaks: 'Applicability R010' },
  { name: 'a never-smoker with pack-years', from: 'maleNeverSmoker45', change: (r) => { r.pack_years = 12.5; }, breaks: 'Smoking routing R011' },
  { name: 'pack-years although the smoking question was refused', from: 'femaleMissingCodes51', change: (r) => { r.pack_years = 0; }, breaks: 'Smoking routing R012' },
  { name: 'a non-drinker with drinks per week', from: 'maleNeverSmoker45', change: (r) => { r.drinks_per_week = 3; }, breaks: 'Skip pattern R013' },
  { name: 'a drinker coded Non-drinker', from: 'femaleCurrentSmoker62', change: (r) => { r.drinks_per_week = -777; }, breaks: 'Applicability R013' },
  { name: 'drinks per week although the drinking question was refused', from: 'femaleMissingCodes51', change: (r) => { r.drinks_per_week = 4; }, breaks: 'Alcohol routing R014' },
  { name: 'a man with an age at first period', from: 'maleNeverSmoker45', change: (r) => { r.age_at_menarche = 13; }, breaks: 'Skip pattern R015' },
  { name: 'a woman whose contraceptive question was skipped', from: 'femaleNeverPregnant34', change: (r) => { r.oral_contraceptive_ever = -666; }, breaks: 'Applicability R015' },
  { name: 'a never-pregnant woman with a number of pregnancies', from: 'femaleNeverPregnant34', change: (r) => { r.number_of_pregnancies = 2; }, breaks: 'Skip pattern R016' },
  { name: 'an ever-pregnant woman whose number of pregnancies was skipped', from: 'femaleCurrentSmoker62', change: (r) => { r.number_of_pregnancies = -666; }, breaks: 'Applicability R016' },
  { name: 'a never-pregnant woman with a pregnancy listed', from: 'femaleNeverPregnant34', change: (r) => { r.pregnancies = [aPregnancy]; }, breaks: 'Reproductive routing R017' },
  { name: 'a man with a pregnancy listed', from: 'maleNeverSmoker45', change: (r) => { r.pregnancies = [aPregnancy]; }, breaks: 'Reproductive routing R017' },
  { name: 'an ever-pregnant woman with no pregnancy listed', from: 'femaleCurrentSmoker62', change: (r) => { r.pregnancies = []; }, breaks: 'Reproductive routing R018' },
  { name: 'a premenopausal woman with an age at menopause', from: 'femaleNeverPregnant34', change: (r) => { r.age_at_menopause = 49; }, breaks: 'Skip pattern R019' },
  { name: 'a postmenopausal woman whose hormone therapy question was skipped', from: 'femaleCurrentSmoker62', change: (r) => { r.hormone_therapy_ever = -666; }, breaks: 'Applicability R019' },
  { name: 'breastfeeding after a miscarriage', from: 'femaleCurrentSmoker62', change: (r) => { entry(r, 'pregnancies', 2).breastfeeding_months = 4; }, breaks: 'Skip pattern R020 at pregnancies[2]' },
  { name: 'a live birth whose breastfeeding question was skipped', from: 'femaleCurrentSmoker62', change: (r) => { entry(r, 'pregnancies', 1).breastfeeding_months = -666; }, breaks: 'Applicability R020 at pregnancies[1]' },
  { name: 'a cancer listed although no relative had cancer', from: 'maleNeverSmoker45', change: (r) => { r.family_cancers = [aFamilyCancer]; }, breaks: 'Family history routing R021' },
  { name: 'no cancer listed although a relative had cancer', from: 'femaleNeverPregnant34', change: (r) => { r.family_cancers = []; }, breaks: 'Family history routing R022' },
  { name: 'a 45-year-old asked about colorectal screening', from: 'maleNeverSmoker45', change: (r) => { r.colorectal_screening_ever = 0; }, breaks: 'Skip pattern R023' },
  { name: 'a 58-year-old whose colorectal screening question was skipped', from: 'maleFormerSmoker58', change: (r) => { r.colorectal_screening_ever = -666; }, breaks: 'Applicability R023' },
  { name: 'a screening test named by someone never screened', from: 'maleFormerSmoker58', change: (r) => { r.colorectal_screening_method = 3; }, breaks: 'Skip pattern R024' },
  { name: 'a screened participant whose years since the test were skipped', from: 'femaleCurrentSmoker62', change: (r) => { r.years_since_colorectal_screening = -666; }, breaks: 'Applicability R024' },
  { name: 'a never-smoker asked about lung screening', from: 'femaleNeverSmoker55', change: (r) => { r.lung_ct_screening_ever = 0; }, breaks: 'Skip pattern R025' },
  { name: 'a 47-year-old ever-smoker asked about lung screening', from: 'femaleFormerSmoker47', change: (r) => { r.lung_ct_screening_ever = 1; }, breaks: 'Skip pattern R025' },
  { name: 'an ever-smoker over 50 whose lung screening question was skipped', from: 'femaleCurrentSmoker62', change: (r) => { r.lung_ct_screening_ever = -666; }, breaks: 'Applicability R025' },
  { name: 'a fasting sample three hours after a meal', from: 'maleNeverSmoker45', change: (r) => { r.hours_since_last_meal = 3; }, breaks: 'Clinical routing R026' },
  { name: 'a non-fasting sample twelve hours after a meal', from: 'femaleCurrentSmoker62', change: (r) => { r.hours_since_last_meal = 12; }, breaks: 'Clinical routing R027' },
  { name: 'a diagnosis date without a cancer diagnosis', from: 'maleNeverSmoker45', change: (r) => { r.cancer_diagnosis_date = '2015-02-10'; }, breaks: 'Skip pattern R028' },
  { name: 'a cancer diagnosis whose date is not applicable', from: 'femaleCurrentSmoker62', change: (r) => { r.cancer_diagnosis_date = 'NOT_APPLICABLE'; }, breaks: 'Applicability R028' },
  { name: 'a man with cancer of the ovary', from: 'maleProstateCancer70', change: (r) => { r.cancer_site = 5; }, breaks: 'Outcome routing R029' },
  { name: 'a woman with prostate cancer', from: 'femaleCurrentSmoker62', change: (r) => { r.cancer_site = 4; }, breaks: 'Outcome routing R030' },
  { name: 'a cause of death for someone alive', from: 'maleNeverSmoker45', change: (r) => { r.cause_of_death = 2; }, breaks: 'Skip pattern R031' },
  { name: 'a death whose cause is not applicable', from: 'femaleNeverSmoker55', change: (r) => { r.cause_of_death = -666; }, breaks: 'Applicability R031' },
  { name: 'a stage at a visit with no new cancer', from: 'maleFormerSmoker58', change: (r) => { entry(r, 'followup_visits', 1).stage = 2; }, breaks: 'Skip pattern R032 at followup_visits[1]' },
  { name: 'a new cancer at a visit whose site was skipped', from: 'femaleCurrentSmoker62', change: (r) => { entry(r, 'followup_visits', 3).cancer_site = -666; }, breaks: 'Applicability R032 at followup_visits[3]' },
];

/** Constraints that are not rules: a type, a range, a pattern, a code list, a closed shape. */
const constraintBreaks: Defect[] = [
  { name: 'an identifier with five digits', from: 'maleNeverSmoker45', change: (r) => { r.participant_id = 'JR12345'; }, breaks: { at: '/participant_id', keyword: 'pattern' } },
  { name: 'an enrolment date in month 13', from: 'maleNeverSmoker45', change: (r) => { r.enrolment_date = '2010-13-01'; }, breaks: { at: '/enrolment_date', keyword: 'pattern' } },
  { name: 'an enrolment date after enrolment closed', from: 'maleNeverSmoker45', change: (r) => { r.enrolment_date = '2013-01-15'; }, breaks: { at: '/enrolment_date', keyword: 'pattern' } },
  { name: 'an age below the eligible range', from: 'maleNeverSmoker45', change: (r) => { r.age_at_enrolment = 29; }, breaks: { at: '/age_at_enrolment', keyword: 'minimum' } },
  { name: 'an age with decimals', from: 'maleNeverSmoker45', change: (r) => { r.age_at_enrolment = 45.5; }, breaks: { at: '/age_at_enrolment', keyword: 'type' } },
  { name: 'an education code that does not exist', from: 'maleNeverSmoker45', change: (r) => { r.education_level = 7; }, breaks: { at: '/education_level', keyword: 'oneOf' } },
  { name: 'an ancestry group listed twice', from: 'maleFormerSmoker58', change: (r) => { r.ancestry_groups = [3, 3]; }, breaks: { at: '/ancestry_groups', keyword: 'uniqueItems' } },
  { name: 'an empty ancestry list', from: 'maleNeverSmoker45', change: (r) => { r.ancestry_groups = []; }, breaks: { at: '/ancestry_groups', keyword: 'minItems' } },
  { name: 'the general refusal code where income uses 9', from: 'maleNeverSmoker45', change: (r) => { r.household_income_band = -999; }, breaks: { at: '/household_income_band', keyword: 'oneOf' } },
  { name: 'a missing variable', from: 'maleNeverSmoker45', change: (r) => { delete r.marital_status; }, breaks: { at: '/', keyword: 'required' } },
  { name: 'a variable the schema does not declare', from: 'maleNeverSmoker45', change: (r) => { r.favourite_colour = 'blue'; }, breaks: { at: '/', keyword: 'unevaluatedProperties' } },
  { name: 'an occupation longer than 80 characters', from: 'maleNeverSmoker45', change: (r) => { r.longest_occupation = 'x'.repeat(81); }, breaks: { at: '/longest_occupation', keyword: 'anyOf' } },
  { name: 'a home area without its years at the address', from: 'maleNeverSmoker45', change: (r) => { r.residence = { region: 1, setting: 1 }; }, breaks: { at: '/residence', keyword: 'required' } },
  { name: 'a home area with a field of its own', from: 'maleNeverSmoker45', change: (r) => { (r.residence as Obj).postcode = '0412'; }, breaks: { at: '/residence', keyword: 'additionalProperties' } },
  { name: 'a height written as text', from: 'maleNeverSmoker45', change: (r) => { r.height_cm = '178.2'; }, breaks: { at: '/height_cm', keyword: 'anyOf' } },
  { name: "a weight coded don't know, which a measurement cannot be", from: 'femaleNeverSmoker55', change: (r) => { r.weight_kg = -888; }, breaks: { at: '/weight_kg', keyword: 'anyOf' } },
  { name: 'the general not-applicable code where drinks per week uses -777', from: 'femaleCurrentSmoker62', change: (r) => { r.drinks_per_week = -666; }, breaks: { at: '/drinks_per_week', keyword: 'anyOf' } },
  { name: 'more activity minutes than the form allows', from: 'maleNeverSmoker45', change: (r) => { r.moderate_activity_minutes_per_week = 2600; }, breaks: { at: '/moderate_activity_minutes_per_week', keyword: 'anyOf' } },
  { name: 'a pulse coded -888 where the missing code is a blank', from: 'maleNeverSmoker45', change: (r) => { r.resting_pulse_bpm = -888; }, breaks: { at: '/resting_pulse_bpm', keyword: 'anyOf' } },
  { name: 'a fasting flag coded 1 instead of true', from: 'maleNeverSmoker45', change: (r) => { r.fasting_sample = 1; }, breaks: { at: '/fasting_sample', keyword: 'type' } },
  { name: 'a biomarker under a name that is not an analyte code', from: 'maleNeverSmoker45', change: (r) => { r.biomarkers = { crp: 2.1 }; }, breaks: { at: '/biomarkers', keyword: 'propertyNames' } },
  { name: 'a negative biomarker concentration', from: 'maleNeverSmoker45', change: (r) => { (r.biomarkers as Obj).JRL014 = -1; }, breaks: { at: '/biomarkers/JRL014', keyword: 'anyOf' } },
  { name: 'a pregnancy numbered 0', from: 'femaleCurrentSmoker62', change: (r) => { entry(r, 'pregnancies', 1).pregnancy_number = 0; }, breaks: { at: '/pregnancies/0/pregnancy_number', keyword: 'minimum' } },
  { name: 'a pregnancy without its age', from: 'femaleCurrentSmoker62', change: (r) => { delete entry(r, 'pregnancies', 1).age_at_end; }, breaks: { at: '/pregnancies/0', keyword: 'required' } },
  { name: "a relative's cancer without a site code", from: 'femaleCurrentSmoker62', change: (r) => { entry(r, 'family_cancers', 2).cancer_site = 10; }, breaks: { at: '/family_cancers/1/cancer_site', keyword: 'oneOf' } },
  { name: 'a visit dated before follow-up began', from: 'maleFormerSmoker58', change: (r) => { entry(r, 'followup_visits', 1).visit_date = '2012-06-01'; }, breaks: { at: '/followup_visits/0/visit_date', keyword: 'pattern' } },
  { name: 'a vital status code that does not exist', from: 'maleNeverSmoker45', change: (r) => { r.vital_status = 3; }, breaks: { at: '/vital_status', keyword: 'oneOf' } },
  { name: 'more follow-up than the study has had', from: 'maleNeverSmoker45', change: (r) => { r.followup_years = 11.5; }, breaks: { at: '/followup_years', keyword: 'maximum' } },
];

function apply(defect: Defect): Obj {
  const candidate = structuredClone(valid[defect.from]) as Obj;
  defect.change(candidate);
  return candidate;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe('the schema files', () => {
  it('are the index, nine category files and the shared definitions', () => {
    expect(docs.map((doc) => doc.file)).toEqual([
      'baseline/baseline.schema.json',
      'baseline/categories/anthropometry.json',
      'baseline/categories/demographics.json',
      'baseline/categories/family_history.json',
      'baseline/categories/followup.json',
      'baseline/categories/health_screening.json',
      'baseline/categories/identification.json',
      'baseline/categories/lifestyle.json',
      'baseline/categories/reproductive_history.json',
      'baseline/categories/tobacco.json',
      'common/defs.json',
    ]);
    for (const doc of docs) {
      expect(doc.schema.$schema, doc.file).toBe(DRAFT);
      expect(doc.id, doc.file).toBe(BASE + doc.file);
    }
  });

  it('compile with Ajv 2020', () => {
    expect(typeof validate).toBe('function');
    expect(typeof validateShape).toBe('function');
  });

  it('hold the size the package promises', () => {
    expect(record.variables.size).toBe(60);
    expect(rules).toHaveLength(45);
    expect(new Set(rules.map((rule) => rule.id)).size).toBe(32);
    expect(scopes.filter((scope) => scope.list !== '').map((scope) => `${scope.list}[]: ${scope.variables.size} fields, ${scope.rules.length} rules`)).toEqual([
      'pregnancies[]: 4 fields, 2 rules',
      'family_cancers[]: 3 fields, 0 rules',
      'followup_visits[]: 7 fields, 2 rules',
    ]);
  });

  it('are indexed by the README: the sizes, every category file and every rule', () => {
    const lines = readFileSync(join(ROOT, 'README.md'), 'utf8').split('\n');
    const code = (names: string[]): string => names.map((name) => `\`${name}\``).join(', ');

    // Fields inside nested values: those of a group, those of a list's entries, and one for the values of a lookup.
    const nestedFields = [...record.variables.values()].reduce((count, { schema }) => {
      const items = schema.items;
      return (
        count +
        (isObj(schema.properties) ? Object.keys(schema.properties).length : 0) +
        (isObj(items) && isObj(items.properties) ? Object.keys(items.properties).length : 0) +
        (isObj(schema.additionalProperties) ? 1 : 0)
      );
    }, 0);
    const sizes = `| ${composed.length} | ${record.variables.size} | ${nestedFields} | ${rules.length} \`if\`/\`then\` rules under ${new Set(rules.map((rule) => rule.id)).size} ids |`;
    expect(lines.filter((line) => line.endsWith(sizes)), sizes).toHaveLength(1);

    // One row per category file, in the order the index composes them.
    const categoryRows = composed.map((doc) => {
      const names = Object.keys(doc.schema.properties as Obj);
      return `| \`${doc.file.replace('baseline/', '')}\` | ${String(doc.schema.title)} | ${names.length} | ${code(names)} |`;
    });
    const categoryAt = categoryRows.map((row) => lines.indexOf(row));
    expect(categoryRows.filter((_, i) => categoryAt[i]! < 0)).toEqual([]);
    expect(categoryAt).toEqual([...categoryAt].sort((a, b) => a - b));

    // One row per rule, in id order: its kind, gates and targets as the files have them, and the reading its $comment opens with.
    const ruleRows = lines.filter((line) => /^\| R[0-9]{3} \|/.test(line));
    expect(ruleRows).toHaveLength(rules.length);
    const rowIds = ruleRows.map((row) => row.slice(2, 6));
    expect(rowIds).toEqual([...rowIds].sort());
    for (const rule of rules) {
      const path = (name: string): string => (rule.list === '' ? name : `${rule.list}[].${name}`);
      const start = `| ${rule.id} | ${rule.kind} | ${code(rule.gates.map(path))} | ${code(rule.targets.map(path))} | `;
      const rows = ruleRows.filter((line) => line.startsWith(start));
      expect(rows, start).toHaveLength(1);
      const reading = rows[0]!.slice(start.length, -' |'.length);
      const comment = String(rule.node.$comment).slice(`${label(rule)}: `.length);
      expect(reading.endsWith('.'), rows[0]).toBe(true);
      expect((comment[0]!.toUpperCase() + comment.slice(1)).startsWith(reading), rows[0]).toBe(true);
    }
  });
});

describe('valid records', () => {
  it('are accepted one by one and as a dataset', () => {
    for (const [name, candidate] of Object.entries(valid)) {
      expect(validate([candidate]), `${name}: ${JSON.stringify(validate.errors)}`).toBe(true);
      expect(brokenRules(candidate), name).toEqual([]);
      expect(brokenConstraints(candidate), name).toEqual([]);
    }
    expect(validRecords.length).toBeGreaterThanOrEqual(8);
    expect(validate(validRecords), JSON.stringify(validate.errors)).toBe(true);
  });

  it('fire every rule at least once', () => {
    const idle = rules
      .filter((rule) => {
        const subjects = rule.list === '' ? validRecords : validRecords.flatMap((candidate) => candidate[rule.list] as Obj[]);
        return !subjects.some((subject) => rule.fires(subject));
      })
      .map(label);
    expect(idle).toEqual([]);
  });

  it('cover both sides of the main gates and every special code', () => {
    const column = (name: string): Json[] => validRecords.map((candidate) => candidate[name]!);
    const entries = (list: string, field: string): Json[] => validRecords.flatMap((candidate) => (candidate[list] as Obj[]).map((item) => item[field]!));
    expect(new Set(column('ever_smoked'))).toEqual(new Set([0, 1, -999]));
    expect(new Set(column('smoking_status'))).toEqual(new Set([1, 2, -666, -999]));
    expect(new Set(column('sex_at_birth'))).toEqual(new Set([1, 2]));
    expect(new Set(column('ever_pregnant'))).toEqual(new Set([0, 1, -666, -999]));
    expect(new Set(column('menopausal_status'))).toEqual(new Set([1, 2, 3, -666, -888]));
    expect(new Set(column('current_drinker'))).toEqual(new Set([0, 1, -999]));
    expect(new Set(column('family_history_cancer'))).toEqual(new Set([0, 1, -888]));
    expect(new Set(column('colorectal_screening_ever'))).toEqual(new Set([0, 1, -666, -888]));
    expect(new Set(column('bmi_category'))).toEqual(new Set([1, 2, 3, 4, -555]));
    expect(new Set(column('fasting_sample'))).toEqual(new Set([true, false]));
    expect(new Set(column('cancer_diagnosis'))).toEqual(new Set([0, 1]));
    expect(new Set(column('vital_status'))).toEqual(new Set([1, 2]));
    expect(column('age_at_enrolment').some((age) => (age as number) < 50)).toBe(true);
    expect(column('age_at_enrolment').some((age) => (age as number) >= 50)).toBe(true);
    expect(column('pregnancies').map((list) => (list as Json[]).length).sort()).toEqual([0, 0, 0, 0, 0, 0, 1, 2, 3]);
    expect(column('followup_visits').map((list) => (list as Json[]).length).sort()).toEqual([0, 0, 0, 1, 1, 2, 2, 3, 4]);
    expect(new Set(entries('pregnancies', 'outcome'))).toEqual(new Set([1, 2, 3, 4]));
    expect(new Set(entries('followup_visits', 'new_cancer_diagnosis'))).toEqual(new Set([0, 1]));
    // Every special code of the package appears somewhere in the valid records.
    const text = JSON.stringify(validRecords);
    for (const code of ['-555', '-666', '-777', '-888', '-999', '"NOT_APPLICABLE"', '"UNKNOWN"', '"REFUSED"', 'null', ':999,', ':9,']) {
      expect(text, code).toContain(code);
    }
  });
});

describe('invalid records', () => {
  it('number at least twelve, and break every rule', () => {
    expect(ruleBreaks.length + constraintBreaks.length).toBeGreaterThanOrEqual(12);
    const broken = new Set(ruleBreaks.map((defect) => (defect.breaks as string).replace(/ at .*$/, '')));
    expect(rules.map(label).filter((name) => !broken.has(name))).toEqual([]);
  });

  it.each(ruleBreaks)('$name: rejected for $breaks alone', (defect) => {
    const candidate = apply(defect);
    expect(validate([candidate])).toBe(false);
    expect(brokenRules(candidate)).toEqual([defect.breaks]);
    expect(brokenConstraints(candidate)).toEqual([]);
  });

  it.each(constraintBreaks)('$name: rejected at $breaks.at alone', (defect) => {
    const candidate = apply(defect);
    const { at, keyword } = defect.breaks as { at: string; keyword: string };
    expect(validate([candidate])).toBe(false);
    expect(brokenRules(candidate)).toEqual([]);
    const found = brokenConstraints(candidate);
    expect(found).toContain(`${at}: ${keyword}`);
    // Nothing fails anywhere else: every error is at that place.
    expect(found.filter((failure) => !failure.startsWith(`${at}: `))).toEqual([]);
  });

  it('are rejected at the dataset level too: no records, and the same record twice', () => {
    expect(validate([])).toBe(false);
    expect(validate.errors?.map((error) => error.keyword)).toEqual(['minItems']);
    expect(validate([valid.maleNeverSmoker45, valid.maleNeverSmoker45])).toBe(false);
    expect(validate.errors?.map((error) => error.keyword)).toEqual(['uniqueItems']);
  });
});

// ---------------------------------------------------------------------------------------------
// House style
// ---------------------------------------------------------------------------------------------

/** Every schema object in a document, with the JSON Pointer that leads to it. */
function* schemaObjects(node: Json, pointer = ''): Generator<{ node: Obj; pointer: string }> {
  if (Array.isArray(node)) {
    for (const [i, item] of node.entries()) yield* schemaObjects(item, `${pointer}/${i}`);
  } else if (isObj(node)) {
    yield { node, pointer };
    for (const [key, value] of Object.entries(node)) yield* schemaObjects(value, `${pointer}/${key}`);
  }
}

function resolvePointer(root: Json, pointer: string): Json | undefined {
  let current: Json | undefined = root;
  for (const segment of pointer.split('/').slice(1)) {
    const key = decodeURIComponent(segment).replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(current)) current = current[Number(key)];
    else if (isObj(current)) current = current[key];
    else return undefined;
  }
  return current;
}

/** What a `$ref` written in the file `home` points at. */
function resolveRef(ref: string, home: string): Json | undefined {
  const url = new URL(ref, home);
  const target = byId.get(url.origin + url.pathname);
  return target === undefined ? undefined : resolvePointer(target.schema, url.hash.slice(1));
}

/** The alternatives of a value schema, `$ref`s followed and nested unions flattened. */
function branches(schema: Obj, home: string): Obj[] {
  if (typeof schema.$ref === 'string') {
    const target = resolveRef(schema.$ref, home) as Obj;
    const { $ref: _ref, ...siblings } = schema;
    return branches({ ...target, ...siblings }, new URL(schema.$ref, home).href);
  }
  const union = (schema.oneOf ?? schema.anyOf) as Obj[] | undefined;
  return union ? union.flatMap((branch) => branches(branch, home)) : [schema];
}

describe('house style', () => {
  it('lists every property in required, in order, and closes every nested object', () => {
    for (const doc of categories) {
      const schema = doc.schema;
      expect(schema.type, doc.file).toBe('object');
      expect(typeof schema['x-variable-group'], doc.file).toBe('string');
      expect(schema.required, doc.file).toEqual(Object.keys(schema.properties as Obj));
      for (const key of ['additionalProperties', 'unevaluatedProperties', 'allOf', 'anyOf', 'oneOf', 'if', 'then', 'else']) {
        expect(key in schema, `${doc.file} has ${key} at its top level`).toBe(false);
      }
      // Groups and list entries: every field required, nothing else allowed.
      for (const { node, pointer } of schemaObjects(schema.properties as Obj)) {
        if (!isObj(node.properties) || /\/(if|then)(\/|$)/.test(pointer)) continue;
        expect(node.type, `${doc.file} ${pointer}`).toBe('object');
        expect(node.required, `${doc.file} ${pointer}`).toEqual(Object.keys(node.properties));
        expect(node.additionalProperties, `${doc.file} ${pointer}`).toBe(false);
      }
    }
    // No variable is declared by two category files.
    const names = categories.flatMap((doc) => Object.keys(doc.schema.properties as Obj));
    expect(new Set(names).size).toBe(names.length);
  });

  it('composes the record in the index: category files first, then rules, and nothing undeclared', () => {
    expect(mother.type).toBe('array');
    expect(mother.minItems).toBe(1);
    expect(mother.uniqueItems).toBe(true);
    expect(String(mother.$comment)).toMatch(/Not enforceable/);
    expect(Object.keys(motherItems)).toEqual(['type', 'title', 'allOf', 'unevaluatedProperties']);
    expect(motherItems.type).toBe('object');
    expect(motherItems.unevaluatedProperties).toBe(false);
    const kinds = motherAllOf.map((entry) => ('$ref' in entry ? 'category' : 'rule'));
    expect(kinds.lastIndexOf('category')).toBe(kinds.indexOf('rule') - 1);
    expect(composed.map((doc) => doc.file).sort()).toEqual(categories.map((doc) => doc.file).sort());
    for (const entry of motherAllOf.filter((item) => '$ref' in item)) expect(Object.keys(entry)).toEqual(['$ref']);
  });

  it('writes every $ref relative, and every one resolves', () => {
    let count = 0;
    for (const doc of docs) {
      for (const { node, pointer } of schemaObjects(doc.schema)) {
        if (typeof node.$ref !== 'string') continue;
        count++;
        expect(node.$ref, `${doc.file} ${pointer}`).not.toMatch(/^[a-z][a-z0-9+.-]*:/i);
        expect(isObj(resolveRef(node.$ref, doc.id)), `${doc.file} ${pointer}: ${node.$ref}`).toBe(true);
      }
    }
    expect(count).toBeGreaterThan(100);
    // Every shared definition is used.
    const used = new Set<string>();
    for (const doc of docs) {
      for (const { node } of schemaObjects(doc.schema)) {
        if (typeof node.$ref === 'string') used.add(new URL(node.$ref, doc.id).href);
      }
    }
    const defs = byId.get(`${BASE}common/defs.json`)!;
    for (const name of Object.keys(defs.schema.$defs as Obj)) expect(used.has(`${defs.id}#/$defs/${name}`), name).toBe(true);
  });

  it('gives every variable and nested field a title and a source, and every code a label', () => {
    for (const scope of scopes) {
      for (const variable of scope.variables.values()) {
        const where = scope.list === '' ? variable.name : `${scope.list}[].${variable.name}`;
        expect(typeof variable.schema.title, where).toBe('string');
        expect(isObj(variable.schema['x-provenance']), where).toBe(true);
        for (const branch of branches(variable.schema, variable.home)) {
          if (!('const' in branch)) {
            // The typed branch: it alone carries a type, and it is not a bare list of codes.
            expect(typeof branch.type, where).toBe('string');
            expect('enum' in branch, where).toBe(false);
            continue;
          }
          expect(typeof branch.title, `${where} = ${JSON.stringify(branch.const)}`).toBe('string');
          expect((branch.title as string).length, `${where} = ${JSON.stringify(branch.const)}`).toBeLessThanOrEqual(60);
        }
      }
    }
  });

  it('marks every special code as a sentinel, and no answer as one', () => {
    const special = new Set<Json>([-555, -666, -777, -888, -999, 'NOT_APPLICABLE', 'UNKNOWN', 'REFUSED', null]);
    const seen = new Set<Json>();
    for (const scope of scopes) {
      for (const variable of scope.variables.values()) {
        // A lookup's values and a list of values carry their codes one level down.
        const inner = isObj(variable.schema.additionalProperties) ? variable.schema.additionalProperties : isObj(variable.schema.items) && !isObj(variable.schema.items.properties) ? variable.schema.items : undefined;
        for (const branch of [...branches(variable.schema, variable.home), ...(inner ? branches(inner, variable.home) : [])]) {
          if (!('const' in branch)) continue;
          const where = `${scope.list}/${variable.name} = ${JSON.stringify(branch.const)}`;
          const isSentinel = branch['x-value-kind'] === 'sentinel';
          if (isSentinel) seen.add(branch.const!);
          // 9 (income) and 999 (activity) are codes of one variable each; everywhere else the shared codes decide.
          if (special.has(branch.const!)) expect(isSentinel, where).toBe(true);
          else if (!isSentinel) expect(typeof branch.const === 'number' || typeof branch.const === 'string', where).toBe(true);
        }
      }
    }
    expect(seen).toEqual(new Set<Json>([...special, 9, 999]));
  });

  it('writes every rule in the canonical form, with a kind and an id', () => {
    for (const rule of rules) {
      const where = `${label(rule)}${rule.list && ` in ${rule.list}[]`}`;
      expect(Object.keys(rule.node), where).toEqual(['$comment', 'x-provenance', 'if', 'then']);
      expect(isObj(rule.node['x-provenance']), where).toBe(true);
      const when = rule.node.if as Obj;
      const clauses = Array.isArray(when.anyOf) ? (when.anyOf as Obj[]) : [when];
      if (Array.isArray(when.anyOf)) expect(Object.keys(when), where).toEqual(['anyOf']);
      for (const clause of clauses) {
        expect(Object.keys(clause), where).toEqual(['required', 'properties']);
        expect(clause.required, where).toEqual(Object.keys(clause.properties as Obj));
      }
      expect(Object.keys(rule.node.then as Obj), where).toEqual(['properties']);
      // Gates and targets are variables of the rule's own scope.
      const scope = scopes.find((candidate) => candidate.list === rule.list)!;
      for (const name of [...rule.gates, ...rule.targets]) expect(scope.variables.has(name), `${where}: ${name}`).toBe(true);
      // The kind says what the effects do.
      const effects = Object.values((rule.node.then as Obj).properties as Record<string, Obj>);
      const structural = (value: Json | undefined): boolean => value === -666 || value === -777 || value === 'NOT_APPLICABLE';
      if (rule.kind === 'Skip pattern') expect(effects.every((effect) => structural(effect.const)), where).toBe(true);
      else if (rule.kind === 'Applicability') expect(effects.every((effect) => isObj(effect.not) && structural(effect.not.const)), where).toBe(true);
      else expect(effects.some((effect) => structural(effect.const) || (isObj(effect.not) && structural(effect.not.const))), where).toBe(false);
    }
  });

  it('gives each rule its own id, shared only by the two halves of a skip pair', () => {
    const groups = new Map<string, Rule[]>();
    for (const rule of rules) groups.set(rule.id, [...(groups.get(rule.id) ?? []), rule]);
    for (const [id, group] of groups) {
      const kinds = group.map((rule) => rule.kind);
      if (group.length === 1) {
        expect(kinds[0], id).toMatch(/ routing$/);
        continue;
      }
      expect(kinds, id).toEqual(['Skip pattern', 'Applicability']);
      // The two halves stand side by side, read the same gates, and the second forbids what the first pins.
      const [skip, applicability] = group as [Rule, Rule];
      expect(applicability.list, id).toBe(skip.list);
      expect(applicability.gates, id).toEqual(skip.gates);
      for (const target of applicability.targets) expect(skip.targets, `${id}: ${target}`).toContain(target);
      const scope = scopes.find((candidate) => candidate.list === skip.list)!;
      expect(scope.rules.indexOf(applicability), id).toBe(scope.rules.indexOf(skip) + 1);
    }
    // Ids run R001, R002, … without gaps.
    expect([...groups.keys()].sort()).toEqual(Array.from({ length: groups.size }, (_, i) => `R${String(i + 1).padStart(3, '0')}`));
  });

  it('makes every variable that can hold a structural code the target of a skip rule', () => {
    const structural = new Set<Json>([-666, -777, 'NOT_APPLICABLE']);
    for (const scope of scopes) {
      const pinned = new Set(scope.rules.filter((rule) => rule.kind === 'Skip pattern').flatMap((rule) => rule.targets));
      for (const variable of scope.variables.values()) {
        const holds = branches(variable.schema, variable.home).some((branch) => 'const' in branch && structural.has(branch.const!));
        expect(pinned.has(variable.name), `${scope.list}/${variable.name}`).toBe(holds);
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Consistency of the rule set
// ---------------------------------------------------------------------------------------------

/** Values to try for a variable: every code, the ends of its range, and every number a rule mentions (and its neighbours). */
function candidatesOf(variable: Variable, scope: Scope): Json[] {
  const allowed = compileAt(variable.schema, variable.home);
  const mentioned: number[] = [];
  for (const rule of scope.rules) {
    const clauses = Array.isArray((rule.node.if as Obj).anyOf) ? ((rule.node.if as Obj).anyOf as Obj[]) : [rule.node.if as Obj];
    const sites = [...clauses.map((clause) => (clause.properties as Obj)[variable.name]), ((rule.node.then as Obj).properties as Obj)[variable.name]];
    for (const site of sites) {
      if (site === undefined) continue;
      for (const { node } of schemaObjects(site)) {
        for (const value of [node.const, node.minimum, node.maximum, node.exclusiveMinimum, node.exclusiveMaximum, ...(Array.isArray(node.enum) ? node.enum : [])]) {
          if (typeof value === 'number') mentioned.push(value);
        }
      }
    }
  }
  const out: Json[] = [true, false, '2016-11-03', 'free text', [], LIST_SAMPLES[variable.name] ?? []];
  for (const branch of branches(variable.schema, variable.home)) {
    if ('const' in branch) out.push(branch.const!);
    for (const bound of [branch.minimum, branch.maximum]) if (typeof bound === 'number') out.push(bound);
  }
  const step = branches(variable.schema, variable.home).some((branch) => branch.type === 'number') ? 0.1 : 1;
  for (const value of mentioned) out.push(value, Math.round((value - step) * 10) / 10, Math.round((value + step) * 10) / 10);
  const seen = new Set<string>();
  return out.filter((value) => {
    const key = JSON.stringify(value);
    if (seen.has(key) || !allowed(value)) return false;
    seen.add(key);
    return true;
  });
}

/** A one-entry list for each list a rule can empty or require. */
const LIST_SAMPLES: Record<string, Json> = {
  pregnancies: [aPregnancy],
  family_cancers: [aFamilyCancer],
};

function* combinations(names: string[], values: Map<string, Json[]>, index = 0, current: Obj = {}): Generator<Obj> {
  if (index === names.length) {
    yield { ...current };
    return;
  }
  const name = names[index]!;
  for (const value of values.get(name)!) {
    current[name] = value;
    yield* combinations(names, values, index + 1, current);
  }
  delete current[name];
}

describe('the rule set', () => {
  it.each(scopes.filter((scope) => scope.rules.length > 0).map((scope) => ({ scope, where: scope.list === '' ? 'the record' : `${scope.list}[]` })))(
    'leaves every target a value for every combination of gate values, in $where',
    ({ scope }) => {
      // A rule whose gate is its own target (a refusal stands alone in its list) narrows one variable; it links nothing.
      const linking = scope.rules.filter((rule) => !rule.gates.some((gate) => rule.targets.includes(gate)));
      const gates = new Set(linking.flatMap((rule) => rule.gates));
      const targets = new Set(linking.flatMap((rule) => rule.targets));
      const values = new Map([...gates, ...targets].map((name) => [name, candidatesOf(scope.variables.get(name)!, scope)]));
      for (const [name, list] of values) expect(list.length, name).toBeGreaterThan(0);
      const satisfied = (partial: Obj): boolean => linking.every((rule) => rule.holds(partial));

      // Variables that share a rule are decided together; the others are independent.
      const group = new Map<string, string>([...values.keys()].map((name) => [name, name]));
      const find = (name: string): string => (group.get(name) === name ? name : find(group.get(name)!));
      for (const rule of linking) for (const name of [...rule.gates, ...rule.targets]) group.set(find(name), find(rule.gates[0]!));

      let combinationsTried = 0;
      for (const leader of new Set([...gates].map(find))) {
        const members = [...gates].filter((name) => find(name) === leader);
        const roots = members.filter((name) => !targets.has(name));
        const reachable = new Set<string>();
        for (const assignment of combinations(members, values)) {
          combinationsTried++;
          // Gate values that contradict each other (a never-smoker who is a former smoker) are what the rules exclude.
          if (!satisfied(assignment)) continue;
          reachable.add(JSON.stringify(roots.map((name) => assignment[name])));
          for (const target of targets) {
            if (gates.has(target) || find(target) !== leader) continue;
            const open = values.get(target)!.filter((value) => satisfied({ ...assignment, [target]: value }));
            expect(open.length, `${target} has no value left when ${JSON.stringify(assignment)}`).toBeGreaterThan(0);
          }
        }
        // Every combination of the outermost gates can be completed: an inner gate always has a value left.
        for (const assignment of combinations(roots, values)) {
          expect(reachable.has(JSON.stringify(roots.map((name) => assignment[name]))), `no inner gate values fit ${JSON.stringify(assignment)}`).toBe(true);
        }
      }
      expect(combinationsTried).toBeGreaterThan(0);
    },
  );

  it('pins every inner gate when its outer gate is off', () => {
    const offAt = (gates: Obj, inner: string): Json[] => {
      const scope = record;
      return candidatesOf(scope.variables.get(inner)!, scope).filter((value) => scope.rules.every((rule) => rule.holds({ ...gates, [inner]: value })));
    };
    expect(offAt({ ever_smoked: 0 }, 'smoking_status')).toEqual([-666]);
    expect(offAt({ ever_smoked: -999 }, 'smoking_status')).toEqual([-666]);
    expect(offAt({ sex_at_birth: 1 }, 'ever_pregnant')).toEqual([-666]);
    expect(offAt({ sex_at_birth: 1 }, 'menopausal_status')).toEqual([-666]);
    expect(offAt({ age_at_enrolment: 49 }, 'colorectal_screening_ever')).toEqual([-666]);
    expect(offAt({ height_cm: -555, weight_kg: 70 }, 'bmi')).toEqual([-555]);
    // …and frees it when the outer gate is on.
    expect(offAt({ ever_smoked: 1 }, 'smoking_status')).toEqual([1, 2, -999]);
    expect(offAt({ sex_at_birth: 2 }, 'ever_pregnant')).toEqual([0, 1, -999]);
    expect(offAt({ age_at_enrolment: 50 }, 'colorectal_screening_ever')).toEqual([0, 1, -888]);
  });
});

// ---------------------------------------------------------------------------------------------
// QuaC
// ---------------------------------------------------------------------------------------------

/** QuaC runs on Node 24 or newer. */
const quacRuns = Number(process.versions.node.split('.')[0]) >= 24;

describe.skipIf(!quacRuns)('QuaC', () => {
  const dir = mkdtempSync(join(tmpdir(), 'juniper-ridge-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('finds nothing in the valid records', async () => {
    const dataset = join(dir, 'valid.json');
    writeFileSync(dataset, JSON.stringify(validRecords, null, 2));
    const { findings } = await runQuac({ dataset, schema: [SCHEMAS], report: false });
    expect(findings.inputs.schema?.root).toBe('baseline/baseline.schema.json');
    expect(findings.inputs.schema?.files).toHaveLength(docs.length);
    expect(findings.schemaChecks).toEqual([]);
    expect(findings.overview).toMatchObject({
      records: validRecords.length,
      recordsWithErrors: 0,
      recordsWithWarnings: 0,
      schemaChecksFailed: 0,
      missingVariables: { required: 0, optional: 0 },
      columnsNotInSchema: 0,
    });
    expect(findings.dataset.variables).toBe(record.variables.size);
    // Nothing in the schemas was left unchecked or failed to load.
    expect(findings.notes.filter((note) => note.kind === 'schema-load' || note.kind === 'not-checked' || note.kind === 'stage-error')).toEqual([]);
  });

  it('finds every record that breaks a rule', async () => {
    // One record per broken rule, each under its own identifier, after the valid ones.
    const defective = ruleBreaks.map((defect, i) => ({ ...apply(defect), participant_id: `JR9${String(i).padStart(5, '0')}` }));
    const dataset = join(dir, 'invalid.json');
    writeFileSync(dataset, JSON.stringify([...validRecords, ...defective]));
    const { findings } = await runQuac({ dataset, schema: [SCHEMAS], report: false });
    expect(findings.overview.records).toBe(validRecords.length + defective.length);
    expect(findings.overview.recordsWithErrors).toBe(defective.length);
  });
});
