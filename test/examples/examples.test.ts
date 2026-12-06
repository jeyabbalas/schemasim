/**
 * The three public examples (examples/): each is a schema with a worked specification, shown in
 * the README, the guide and the demo. This file holds them to what the documentation says:
 *
 * - the specification has the shape the format's JSON Schema describes, and checks clean;
 * - the simulated records are valid by an independent validator (Ajv);
 * - the data say, epidemiologically, what the specification's notes claim.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { check, createSimulator, specTemplate, type JsonObject, type SchemaDocument, type SimulationSpec } from '../../src/index.js';
import { loadSchemas } from '../../src/node/load.js';

const ROOT = resolve(__dirname, '../..');
const read = (path: string): unknown => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));

const EXAMPLES = [
  { id: 'smoking-survey', schemas: 'examples/smoking-survey/smoking-survey.schema.json', spec: 'examples/smoking-survey/smoking-survey.spec.json' },
  { id: 'cohort-followup', schemas: 'examples/cohort-followup/cohort-followup.schema.json', spec: 'examples/cohort-followup/cohort-followup.spec.json' },
  { id: 'juniper-ridge', schemas: 'examples/juniper-ridge/schemas', spec: 'examples/juniper-ridge/juniper-ridge.spec.json' },
] as const;

const specValidator = new Ajv2020({ strict: false, allErrors: true }).compile(read('schemas/spec.schema.json') as object);

function recordValidator(schemas: readonly SchemaDocument[]) {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  for (const document of schemas) ajv.addSchema(document.schema as object);
  const index = schemas.find((document) => (document.schema as { type?: unknown }).type === 'array');
  if (!index) throw new Error('No index schema.');
  const items = ajv.compile({ $ref: `${(index.schema as { $id: string }).$id}#/items` });
  return (record: unknown): string[] => (items(record) ? [] : (items.errors ?? []).map((error) => `${error.instancePath} ${error.message}`));
}

const day = (iso: unknown): number => Date.parse(`${String(iso)}T00:00:00Z`) / 86_400_000;
const share = (records: JsonObject[], test: (record: JsonObject) => boolean): number => records.filter(test).length / records.length;

describe.each(EXAMPLES)('example $id', ({ schemas: schemaPath, spec: specPath }) => {
  const spec = read(specPath) as SimulationSpec;
  const loaded = loadSchemas(join(ROOT, schemaPath));

  it('has a specification of the documented shape', () => {
    specValidator(spec);
    expect((specValidator.errors ?? []).map((error) => `${error.instancePath} ${error.message}`)).toEqual([]);
    expect(spec.$schema).toBe('https://jeyabbalas.github.io/schemasim/spec.schema.json');
  });

  it('checks without errors or warnings', async () => {
    const report = check({ schemas: await loaded, spec, records: 1500 });
    expect(report.issues.filter((issue) => issue.severity !== 'info').map((issue) => `${issue.code} ${issue.path}: ${issue.message}`)).toEqual([]);
    expect(report.variables.flatMap((variable) => variable.flags.filter((flag) => flag.severity !== 'info').map((flag) => `${variable.path}: ${flag.message}`))).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('still raises no remark when the pilot is ten times larger and small differences show', async () => {
    const report = check({ schemas: await loaded, spec, records: 15_000 });
    expect(report.variables.flatMap((variable) => variable.flags.filter((flag) => flag.severity !== 'info').map((flag) => `${variable.path}: ${flag.message}`))).toEqual([]);
    expect(report.generation?.deadEnds.map(([path]) => path).filter((path) => path !== 'ancestry_groups')).toEqual([]);
  });

  it('simulates records that an independent validator accepts', async () => {
    const schemas = await loaded;
    const errorsOf = recordValidator(schemas);
    const records = createSimulator({ schemas, spec }).records(1200);
    expect(records).toHaveLength(1200);
    const invalid = records.map((record, index) => ({ index, errors: errorsOf(record) })).filter((entry) => entry.errors.length > 0);
    expect(invalid.slice(0, 3)).toEqual([]);
  });

  it('simulates valid records with no specification at all', async () => {
    const schemas = await loaded;
    const errorsOf = recordValidator(schemas);
    const invalid = createSimulator({ schemas, seed: 3 })
      .records(600)
      .map((record) => errorsOf(record))
      .filter((errors) => errors.length > 0);
    expect(invalid.slice(0, 3)).toEqual([]);
  });

  it('gets a starting specification from "init" that has the documented shape and applies cleanly', async () => {
    const schemas = await loaded;
    const template = specTemplate({ schemas });
    specValidator(template);
    expect((specValidator.errors ?? []).slice(0, 5).map((error) => `${error.instancePath} ${error.message}`)).toEqual([]);
    const simulator = createSimulator({ schemas, spec: template });
    expect(simulator.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    expect(simulator.records(50)).toHaveLength(50);
  });

  it('gives the same data for the same seed, and other data for another', async () => {
    const schemas = await loaded;
    const a = createSimulator({ schemas, spec, seed: 5 }).records(40);
    const b = createSimulator({ schemas, spec, seed: 5 }).records(40);
    const c = createSimulator({ schemas, spec, seed: 6 }).records(40);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    // Record k does not depend on how many records are asked for or where a run starts.
    expect(createSimulator({ schemas, spec, seed: 5 }).records(10, 30)).toEqual(a.slice(30));
  });
});

describe('the smoking survey says what its specification claims', async () => {
  const schemas = await loadSchemas(join(ROOT, EXAMPLES[0].schemas));
  const records = createSimulator({ schemas, spec: read(EXAMPLES[0].spec) as SimulationSpec, seed: 21 }).records(30_000);
  const num = (record: JsonObject, key: string): number => record[key] as number;

  it('routes every respondent through the skip patterns', () => {
    for (const record of records) {
      const asked = record.ever_smoked === 1;
      for (const key of ['smoking_status', 'age_started', 'cigarettes_per_day']) expect(record[key] === -666).toBe(!asked);
      expect(record.years_since_quit === -666).toBe(record.smoking_status !== 2);
      if (record.ever_smoked === 0) expect(record.pack_years).toBe(0);
      if (record.ever_smoked === -999) expect(record.pack_years).toBe(-555);
    }
  });

  it('has about 41% ever-smokers, and about 1% who refuse', () => {
    expect(share(records, (record) => record.ever_smoked === 1)).toBeGreaterThan(0.39);
    expect(share(records, (record) => record.ever_smoked === 1)).toBeLessThan(0.43);
    expect(share(records, (record) => record.ever_smoked === -999)).toBeGreaterThan(0.006);
    expect(share(records, (record) => record.ever_smoked === -999)).toBeLessThan(0.015);
  });

  it('carries the odds ratios it was given', () => {
    const odds = (group: JsonObject[]): number => {
      const yes = group.filter((record) => record.ever_smoked === 1).length;
      const no = group.filter((record) => record.ever_smoked === 0).length;
      return yes / no;
    };
    // Sex and education are independent here, so the crude odds ratios are close to the adjusted ones.
    const men = odds(records.filter((record) => record.sex === 1)) / odds(records.filter((record) => record.sex === 2));
    const graduates = odds(records.filter((record) => record.education === 4)) / odds(records.filter((record) => record.education !== 4 && record.education !== -999));
    expect(men).toBeGreaterThan(1.35);
    expect(men).toBeLessThan(1.65);
    expect(graduates).toBeGreaterThan(0.48);
    expect(graduates).toBeLessThan(0.63);
  });

  it('has more former smokers among the old than among the young', () => {
    const formerShare = (group: JsonObject[]): number => share(group.filter((record) => record.smoking_status === 1 || record.smoking_status === 2), (record) => record.smoking_status === 2);
    const young = formerShare(records.filter((record) => num(record, 'age') <= 39));
    const old = formerShare(records.filter((record) => num(record, 'age') >= 60));
    expect(young).toBeGreaterThan(0.4);
    expect(young).toBeLessThan(0.49);
    expect(old).toBeGreaterThan(0.76);
    expect(old).toBeLessThan(0.83);
  });

  it('lets nobody start smoking after the age they have, or quit before they started', () => {
    for (const record of records) {
      const started = num(record, 'age_started');
      if (started >= 0) {
        expect(started).toBeLessThanOrEqual(num(record, 'age'));
        const quit = num(record, 'years_since_quit');
        if (quit >= 0) expect(started + quit).toBeLessThanOrEqual(num(record, 'age'));
      }
    }
  });

  it('derives pack-years from the values as reported', () => {
    let derived = 0;
    for (const record of records) {
      if (record.ever_smoked !== 1) continue;
      const cigarettes = num(record, 'cigarettes_per_day');
      const started = num(record, 'age_started');
      const quit = num(record, 'years_since_quit');
      const known = cigarettes > 0 && started >= 0 && quit !== -888;
      if (!known) {
        // An input is "don't know" or "refused": the derived value is "not available".
        expect(record.pack_years).toBe(-555);
        continue;
      }
      const years = num(record, 'age') - started - (quit >= 0 ? quit : 0);
      expect(Math.abs(num(record, 'pack_years') - (cigarettes / 20) * years)).toBeLessThanOrEqual(0.0501);
      derived++;
    }
    expect(derived).toBeGreaterThan(10_000);
  });

  it('makes about 2% of starting ages "don\'t know", among the people who were asked', () => {
    const asked = records.filter((record) => record.ever_smoked === 1);
    const unknown = share(asked, (record) => record.age_started === -888);
    expect(unknown).toBeGreaterThan(0.014);
    expect(unknown).toBeLessThan(0.027);
  });
});

describe('the cohort follow-up says what its specification claims', async () => {
  const schemas = await loadSchemas(join(ROOT, EXAMPLES[1].schemas));
  const records = createSimulator({ schemas, spec: read(EXAMPLES[1].spec) as SimulationSpec, seed: 22 }).records(30_000);
  const num = (record: JsonObject, key: string): number => record[key] as number;
  const END = day('2022-12-31');

  it('keeps entry, exit and follow-up time in agreement in every record', () => {
    for (const record of records) {
      const elapsed = day(record.exit_date) - day(record.entry_date);
      expect(elapsed).toBeGreaterThanOrEqual(0);
      // followup_years has two decimals and the exit date is a whole day.
      expect(Math.abs(elapsed - num(record, 'followup_years') * 365.25)).toBeLessThanOrEqual(2.5);
      expect(day(record.exit_date)).toBeLessThanOrEqual(END);
    }
  });

  it('ends follow-up at the end of the study for those with no event, and only for those', () => {
    for (const record of records) {
      if (record.exit_reason === 0) expect(END - day(record.exit_date)).toBeLessThanOrEqual(1);
    }
    const reasons = [0, 1, 2, 3].map((reason) => share(records, (record) => record.exit_reason === reason));
    // Most are still under follow-up at the end; a few per cent are diagnosed; deaths outnumber diagnoses.
    expect(reasons[0]).toBeGreaterThan(0.6);
    expect(reasons[1]).toBeGreaterThan(0.015);
    expect(reasons[1]).toBeLessThan(0.08);
    expect(reasons[2]).toBeGreaterThan(reasons[1]!);
    // About 1.2% a year are lost, over some eight years of follow-up, less those who exit earlier.
    expect(reasons[3]).toBeGreaterThan(0.06);
    expect(reasons[3]).toBeLessThan(0.11);
  });

  it('stages exactly those who were diagnosed', () => {
    for (const record of records) expect(record.stage === -666).toBe(record.exit_reason !== 1);
    const diagnosed = records.filter((record) => record.exit_reason === 1);
    const unstaged = share(diagnosed, (record) => record.stage === -555);
    expect(unstaged).toBeGreaterThan(0.02);
    expect(unstaged).toBeLessThan(0.09);
  });

  it('finds the hazard ratios again as ratios of incidence rates', () => {
    const rate = (group: JsonObject[], reason: number): number => group.filter((record) => record.exit_reason === reason).length / group.reduce((sum, record) => sum + num(record, 'followup_years'), 0);
    const men = records.filter((record) => record.sex === 1);
    const women = records.filter((record) => record.sex === 2);
    // Cancer: hazard ratio 1.35 for men, on top of more smoking among men (hazard ratio 1.3 for current smokers).
    const cancer = rate(men, 1) / rate(women, 1);
    expect(cancer).toBeGreaterThan(1.1);
    expect(cancer).toBeLessThan(1.8);
    // Death: hazard ratio 2.2 for current against never smokers, before the differences in sex are counted.
    const death = rate(records.filter((record) => record.smoking === 2), 2) / rate(records.filter((record) => record.smoking === 0), 2);
    expect(death).toBeGreaterThan(1.8);
    expect(death).toBeLessThan(2.9);
    // Older participants are diagnosed more often: 1.8 per ten years.
    const older = rate(records.filter((record) => num(record, 'age_at_entry') >= 65), 1) / rate(records.filter((record) => num(record, 'age_at_entry') < 55), 1);
    expect(older).toBeGreaterThan(1.8);
  });

  it('schedules a visit every two years of follow-up, in order', () => {
    for (const record of records) {
      const visits = record.visits as JsonObject[];
      expect(visits).toHaveLength(Math.min(5, Math.floor(num(record, 'followup_years') / 2)));
      visits.forEach((visit, index) => {
        expect(visit.visit_number).toBe(index + 1);
        const at = num(visit, 'years_since_entry');
        expect(at).toBeGreaterThan(index * 2 + 1.69);
        expect(at).toBeLessThanOrEqual(index * 2 + 2);
        expect(at).toBeLessThanOrEqual(num(record, 'followup_years'));
      });
    }
  });

  it('keeps a person\'s weight their own from visit to visit', () => {
    const baseline: number[] = [];
    const changes: number[] = [];
    for (const record of records) {
      if (typeof record.weight_kg !== 'number') continue;
      baseline.push(record.weight_kg);
      for (const visit of record.visits as JsonObject[]) if (typeof visit.weight_kg === 'number') changes.push(visit.weight_kg - record.weight_kg);
    }
    const sd = (values: number[]): number => {
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
      return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1));
    };
    // Between people weight differs by some 15 kg; within a person, by two or three.
    expect(sd(baseline)).toBeGreaterThan(11);
    expect(sd(changes)).toBeLessThan(3.2);
  });

  it('derives body mass index from weight and height, and loses it with the weight', () => {
    for (const record of records) {
      if (record.weight_kg === null) expect(record.bmi).toBeNull();
      else expect(Math.abs(num(record, 'bmi') - num(record, 'weight_kg') / (num(record, 'height_cm') / 100) ** 2)).toBeLessThanOrEqual(0.0501);
    }
    const missing = share(records, (record) => record.weight_kg === null);
    expect(missing).toBeGreaterThan(0.024);
    expect(missing).toBeLessThan(0.036);
  });

  it('loses visit weights more often when the participant smokes at that visit (missing at random)', () => {
    const visits = records.flatMap((record) => record.visits as JsonObject[]);
    const smoking = share(visits.filter((visit) => visit.current_smoker === 1), (visit) => visit.weight_kg === null);
    const others = share(visits.filter((visit) => visit.current_smoker === 0), (visit) => visit.weight_kg === null);
    expect(smoking).toBeGreaterThan(0.08);
    expect(smoking).toBeLessThan(0.12);
    expect(others).toBeGreaterThan(0.033);
    expect(others).toBeLessThan(0.047);
  });
});

describe('the Juniper Ridge follow-up is built the way it arises', async () => {
  const schemas = await loadSchemas(join(ROOT, EXAMPLES[2].schemas));
  const records = createSimulator({ schemas, spec: read(EXAMPLES[2].spec) as SimulationSpec, seed: 23 }).records(20_000);
  const num = (record: JsonObject, key: string): number => record[key] as number;
  const START = day('2013-01-01');
  const END = day('2023-12-31');
  const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

  it('makes follow-up time, diagnosis date and vital status agree in every record', () => {
    let dated = 0;
    for (const record of records) {
      const years = num(record, 'followup_years');
      expect(years).toBeGreaterThanOrEqual(0);
      expect(years).toBeLessThanOrEqual(11);
      if (record.cancer_diagnosis === 1) {
        if (isDate(record.cancer_diagnosis_date)) {
          // followup_years is (diagnosis date - 2013-01-01) / 365.25, to one decimal place.
          expect(Math.abs((day(record.cancer_diagnosis_date) - START) / 365.25 - years)).toBeLessThanOrEqual(0.052);
          expect(day(record.cancer_diagnosis_date)).toBeLessThanOrEqual(END);
          dated++;
        } else {
          expect(record.cancer_diagnosis_date).toBe('UNKNOWN');
        }
      } else {
        expect(record.cancer_diagnosis_date).toBe('NOT_APPLICABLE');
        // Neither diagnosed nor dead: followed to the end of 2023.
        if (record.vital_status === 1) expect(years).toBe(11);
      }
      expect(record.cause_of_death === -666).toBe(record.vital_status === 1);
    }
    expect(dated).toBeGreaterThan(1000);
  });

  it('has plausible numbers of diagnoses and deaths, and deaths that follow the diagnoses', () => {
    const diagnosed = records.filter((record) => record.cancer_diagnosis === 1);
    const others = records.filter((record) => record.cancer_diagnosis === 0);
    expect(diagnosed.length / records.length).toBeGreaterThan(0.05);
    expect(diagnosed.length / records.length).toBeLessThan(0.12);
    const died = (group: JsonObject[]): number => share(group, (record) => record.vital_status === 2);
    expect(died(records)).toBeGreaterThan(0.08);
    expect(died(records)).toBeLessThan(0.22);
    // A diagnosis shortens life, a late stage most of all.
    expect(died(diagnosed)).toBeGreaterThan(died(others) * 1.5);
    expect(died(diagnosed.filter((record) => record.cancer_stage === 4))).toBeGreaterThan(died(diagnosed.filter((record) => record.cancer_stage === 1)) + 0.25);
    // Death from cancer is recorded for the diagnosed only, and is their leading cause.
    for (const record of others) expect(record.cause_of_death).not.toBe(1);
    const deadDiagnosed = diagnosed.filter((record) => record.vital_status === 2);
    expect(share(deadDiagnosed, (record) => record.cause_of_death === 1)).toBeGreaterThan(0.5);
  });

  it('carries the hazard ratios of its latent times into the rates', () => {
    const rate = (group: JsonObject[]): number => group.filter((record) => record.cancer_diagnosis === 1).length / group.reduce((sum, record) => sum + num(record, 'followup_years'), 0);
    // Ever-smokers: hazard ratio 1.5.
    const smoking = rate(records.filter((record) => record.ever_smoked === 1)) / rate(records.filter((record) => record.ever_smoked === 0));
    expect(smoking).toBeGreaterThan(1.2);
    expect(smoking).toBeLessThan(1.9);
    // Age: 1.6 per ten years, so about 2.6 between people some twenty years apart.
    const age = rate(records.filter((record) => num(record, 'age_at_enrolment') >= 65)) / rate(records.filter((record) => num(record, 'age_at_enrolment') < 50));
    expect(age).toBeGreaterThan(1.9);
  });

  it('schedules visits once a year on the participant\'s own date, and none after death', () => {
    let withVisits = 0;
    for (const record of records) {
      const visits = record.followup_visits as JsonObject[];
      if (visits.length === 0) continue;
      withVisits++;
      const days = visits.map((visit) => day(visit.visit_date));
      expect(days[0]!).toBeGreaterThanOrEqual(START);
      expect(days[days.length - 1]!).toBeLessThanOrEqual(END);
      visits.forEach((visit, index) => {
        expect(visit.visit_number).toBe(index + 1);
        if (index > 0) {
          const gap = days[index]! - days[index - 1]!;
          expect(gap).toBeGreaterThanOrEqual(364);
          expect(gap).toBeLessThanOrEqual(367);
        }
      });
      // Someone who died without a cancer diagnosis stopped being followed at death.
      if (record.vital_status === 2 && record.cancer_diagnosis === 0) {
        expect((days[days.length - 1]! - START) / 365.25).toBeLessThanOrEqual(num(record, 'followup_years') + 0.051);
      }
    }
    expect(withVisits / records.length).toBeGreaterThan(0.85);
  });

  it('reports a new cancer once, at the first visit after the registry\'s date, with the registry\'s site', () => {
    let reported = 0;
    for (const record of records) {
      const visits = record.followup_visits as JsonObject[];
      const reporting = visits.filter((visit) => visit.new_cancer_diagnosis === 1);
      if (record.cancer_diagnosis !== 1) {
        expect(reporting).toHaveLength(0);
        continue;
      }
      expect(reporting.length).toBeLessThanOrEqual(1);
      for (const visit of visits) {
        if (visit.new_cancer_diagnosis === 1) {
          expect([record.cancer_site, -888]).toContain(visit.cancer_site);
          expect(visit.stage).not.toBe(-666);
          if (typeof visit.stage === 'number' && visit.stage > 0) expect(visit.stage).toBe(record.cancer_stage);
        } else {
          expect(visit.cancer_site).toBe(-666);
          expect(visit.stage).toBe(-666);
        }
      }
      if (!isDate(record.cancer_diagnosis_date)) continue;
      const diagnosis = day(record.cancer_diagnosis_date);
      const after = visits.filter((visit) => day(visit.visit_date) >= diagnosis + 1);
      const before = visits.filter((visit) => day(visit.visit_date) <= diagnosis - 1);
      for (const visit of before) expect(visit.new_cancer_diagnosis).toBe(0);
      if (after.length > 0 && reporting.length === 1) {
        // The reporting visit is the first one after the diagnosis (give or take the day itself).
        expect(day(reporting[0]!.visit_date)).toBeLessThanOrEqual(day(after[0]!.visit_date));
        reported++;
      }
    }
    expect(reported).toBeGreaterThan(300);
  });

  it('keeps a participant\'s weight and self-rated health their own over the years', () => {
    const changes: number[] = [];
    const baseline: number[] = [];
    let same = 0;
    let pairs = 0;
    for (const record of records) {
      const visits = record.followup_visits as JsonObject[];
      if (num(record, 'weight_kg') > 0) {
        baseline.push(num(record, 'weight_kg'));
        for (const visit of visits) if (num(visit, 'weight_kg') > 0) changes.push(num(visit, 'weight_kg') - num(record, 'weight_kg'));
      }
      for (let i = 1; i < visits.length; i++) {
        const a = num(visits[i - 1]!, 'self_rated_health');
        const b = num(visits[i]!, 'self_rated_health');
        if (a > 0 && b > 0) {
          pairs++;
          if (Math.abs(a - b) <= 1) same++;
        }
      }
    }
    const sd = (values: number[]): number => {
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
      return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1));
    };
    expect(sd(baseline)).toBeGreaterThan(10);
    expect(sd(changes)).toBeLessThan(3.5);
    // With independent answers about 67% of consecutive pairs would lie within one step; the shared frailty lifts that to about 81%.
    expect(same / pairs).toBeGreaterThan(0.77);
  });

  it('makes poor self-rated health at baseline a predictor of death, through the frailty behind both', () => {
    const died = (group: JsonObject[]): number => share(group, (record) => record.vital_status === 2);
    const good = records.filter((record) => record.self_rated_health === 1 || record.self_rated_health === 2);
    const poor = records.filter((record) => record.self_rated_health === 4 || record.self_rated_health === 5);
    expect(poor.length).toBeGreaterThan(2000);
    expect(died(poor)).toBeGreaterThan(died(good) * 1.4);
  });
});

describe('the files that go with the examples', () => {
  it('ship a specification schema that is up to date with its generator', () => {
    const output = execFileSync(process.execPath, [join(ROOT, 'scripts/build-spec-schema.mjs'), '--check'], { encoding: 'utf8' });
    expect(output).toContain('up to date');
  });
});
