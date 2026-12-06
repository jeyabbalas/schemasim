/**
 * `check()` and the report it returns, held to what the documentation promises:
 *
 * - "Never throws for a faulty specification — the problems are in the report" (`check`);
 * - "Throws a `SchemaSimError` when the schema or the specification is unusable" (`createSimulator`);
 * - "No errors: the specification can be simulated" (`CheckReport.ok`);
 * - the codes of docs/specification.md, "Messages";
 * - the fields of the report as their doc comments define them, recomputed here from the
 *   specification and from records simulated independently of the report.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SchemaSimError,
  check,
  checkSimulator,
  createSimulator,
  describe as describeSchema,
  simulate,
  specTemplate,
  type CheckReport,
  type Issue,
  type Json,
  type SchemaDocument,
  type SimulationSpec,
  type SimulatorOptions,
  type VariableReport,
  SchemaSet,
} from '../../src/index.js';
import { COHORT_SCHEMA, COHORT_SPEC, REPOSITORY, VISITS_SCHEMA, VISITS_SPEC, ajvValidator, documents, juniperSchemas, juniperSpec, juniperValidator, thrownBy, withinTime } from './helpers.js';

const cohort = (): SchemaDocument[] => documents(COHORT_SCHEMA, 'cohort.schema.json');
const validCohort = ajvValidator([COHORT_SCHEMA], COHORT_SCHEMA.$id);

/** A call that has not come back after this long is taken to hang. */
const PATIENCE = 10_000;

/** `check` with a small pilot. It must come back whatever it is given. */
function checked(spec: unknown, schemas: readonly SchemaDocument[] = cohort()): CheckReport {
  return withinTime(PATIENCE, () => check({ schemas, spec: spec as SimulationSpec, records: 60, calibrationRecords: 200 }));
}

function errorsOf(report: CheckReport): Issue[] {
  return report.issues.filter((issue) => issue.severity === 'error');
}

function warningsOf(report: CheckReport): Issue[] {
  return report.issues.filter((issue) => issue.severity === 'warning');
}

/** How an error presents itself, for messages. */
function nameOf(error: unknown): string {
  if (error === undefined) return 'nothing thrown';
  if (error instanceof SchemaSimError) return `SchemaSimError[${error.code}]`;
  return error instanceof Error ? `${error.constructor.name}: ${error.message.split('\n')[0]}` : String(error);
}

// ---------------------------------------------------------------------------------------------
// Faulty specifications
// ---------------------------------------------------------------------------------------------

interface FaultySpec {
  name: string;
  spec: unknown;
  /** Codes of docs/specification.md, one of which the report must use for an error. */
  codes?: string[];
}

const linear = (terms: unknown[]): unknown => ({ type: 'linear', intercept: 25, sd: 4, terms });

/** docs/specification.md lists these together: "a distribution that cannot be built". */
const DISTRIBUTION = ['incomplete-distribution', 'unknown-distribution', 'bad-distribution', 'bad-number', 'bad-date', 'bad-range', 'bad-iqr', 'bad-bin', 'bad-quantile'];

/** One mistake each. Every one of them must come back as a report with `ok: false`. */
const FAULTY: FaultySpec[] = [
  // Misspellings and things that do not exist
  { name: 'a misspelt top-level key', spec: { variabels: { age: { mean: 50, sd: 5 } } }, codes: ['unknown-key'] },
  { name: 'a misspelt key of an entry', spec: { variables: { age: { meen: 50, sd: 5 } } }, codes: ['unknown-key'] },
  { name: 'a variable the schema does not have', spec: { variables: { agee: { mean: 50, sd: 5 } } }, codes: ['unknown-variable'] },
  { name: 'a level the variable does not have', spec: { variables: { sex: { probabilities: { Other: 0.5 } } } }, codes: ['unknown-level'] },
  { name: 'an unknown variable in "order"', spec: { order: ['age', 'nope'] }, codes: ['unknown-variable'] },
  // Probabilities
  { name: 'probabilities that add up to more than one', spec: { variables: { sex: { probabilities: { Male: 0.7, Female: 0.6 } } } }, codes: ['probabilities-exceed-one'] },
  { name: 'a negative probability', spec: { variables: { sex: { probabilities: { Male: -0.1 } } } }, codes: ['bad-probability'] },
  { name: 'a probability that is text', spec: { variables: { sex: { probabilities: { Male: 'half' } } } }, codes: ['bad-probability'] },
  { name: 'a level named twice, by label and by code', spec: { variables: { sex: { probabilities: { Male: 0.3, '1': 0.3 } } } }, codes: ['duplicate-level'] },
  // Distributions
  { name: 'a standard deviation without a mean', spec: { variables: { bmi: { sd: 4 } } }, codes: ['incomplete-distribution'] },
  { name: 'an unknown family', spec: { variables: { bmi: { dist: 'cauchy', mean: 25 } } }, codes: ['unknown-distribution'] },
  { name: 'a negative standard deviation', spec: { variables: { bmi: { mean: 25, sd: -4 } } }, codes: DISTRIBUTION },
  { name: 'a mean that is text', spec: { variables: { bmi: { mean: 'high', sd: 4 } } }, codes: DISTRIBUTION },
  { name: 'a distribution that lies wholly outside the range', spec: { variables: { age: { mean: 500, sd: 1 } } }, codes: ['distribution-outside-schema'] },
  { name: 'a distribution for a variable without numbers', spec: { variables: { id: { mean: 5, sd: 1 } } }, codes: ['not-numeric'] },
  { name: 'a value the schema does not allow', spec: { variables: { age: { values: [17] } } }, codes: ['invalid-value'] },
  { name: 'a date that is not a date', spec: { variables: { enrolled: { dist: 'uniform', min: 'yesterday', max: '2019-12-31' } } }, codes: DISTRIBUTION },
  { name: 'quartiles in the wrong order', spec: { variables: { bmi: { median: 25, iqr: [30, 20] } } }, codes: DISTRIBUTION },
  { name: 'a bin whose edges are in the wrong order', spec: { variables: { bmi: { bins: [{ min: 30, max: 20, weight: 1 }] } } }, codes: DISTRIBUTION },
  { name: 'quantiles that decrease', spec: { variables: { bmi: { quantiles: { '0.1': 30, '0.5': 25, '0.9': 20 } } } }, codes: DISTRIBUTION },
  { name: 'a minimum above the maximum', spec: { variables: { bmi: { dist: 'uniform', min: 40, max: 20 } } }, codes: DISTRIBUTION },
  // Formulas and dependencies
  { name: 'a formula that does not parse', spec: { variables: { bmi: { formula: 'age +* 2' } } }, codes: ['bad-formula'] },
  { name: 'a formula naming an unknown variable', spec: { variables: { bmi: { formula: 'heihgt / 4' } } }, codes: ['bad-formula'] },
  { name: 'a formula that is not text', spec: { variables: { bmi: { formula: 5 } } }, codes: ['bad-formula'] },
  // "`self-reference`, `circular-dependency`: a variable depends on itself, directly or through others"
  { name: 'a formula that reads its own variable', spec: { variables: { bmi: { formula: 'bmi + 1' } } }, codes: ['self-reference', 'circular-dependency'] },
  { name: 'a model term on its own variable', spec: { variables: { smoker: { model: { type: 'logistic', baseline: 0.2, terms: [{ variable: 'smoker', level: 1, oddsRatio: 2 }] } } } }, codes: ['self-reference'] },
  { name: 'a case that tests its own variable', spec: { variables: { bmi: { cases: [{ when: { bmi: { above: 30 } }, mean: 25, sd: 3 }] } } }, codes: ['self-reference'] },
  { name: 'two formulas that read each other', spec: { variables: { bmi: { formula: 'survival + 10' }, survival: { formula: 'bmi / 2' } } }, codes: ['circular-dependency'] },
  { name: 'a formula together with a model', spec: { variables: { bmi: { formula: 'age / 2', model: linear([]) } } }, codes: ['conflict'] },
  // Models
  { name: 'a logistic model without a starting point', spec: { variables: { smoker: { model: { type: 'logistic' } } } }, codes: ['bad-model'] },
  { name: 'an unknown type of model', spec: { variables: { smoker: { model: { type: 'probit', baseline: 0.2 } } } }, codes: ['bad-model'] },
  { name: 'a term without an effect size', spec: { variables: { smoker: { model: { type: 'logistic', baseline: 0.2, terms: [{ variable: 'age' }] } } } }, codes: ['bad-term'] },
  { name: 'a term on an unknown variable', spec: { variables: { smoker: { model: { type: 'logistic', baseline: 0.2, terms: [{ variable: 'agee', oddsRatio: 2 }] } } } }, codes: ['unknown-variable', 'bad-term'] },
  { name: 'terms that are not a list', spec: { variables: { smoker: { model: { type: 'logistic', baseline: 0.2, terms: 'age' } } } }, codes: ['bad-terms'] },
  // Cases and conditions
  { name: 'cases that are not a list', spec: { variables: { bmi: { cases: 5 } } }, codes: ['bad-cases'] },
  { name: 'a case that is not an object', spec: { variables: { bmi: { cases: [5] } } }, codes: ['bad-case', 'bad-cases'] },
  { name: 'a condition that is not an object', spec: { variables: { bmi: { cases: [{ when: 5, mean: 25, sd: 3 }] } } }, codes: ['bad-condition'] },
  { name: 'a condition on an unknown variable', spec: { variables: { bmi: { cases: [{ when: { agee: 3 }, mean: 25, sd: 3 }] } } }, codes: ['unknown-variable', 'bad-condition'] },
  // Sections of the wrong shape
  { name: '"variables" that is a list', spec: { variables: [] } },
  { name: 'an entry that is a number', spec: { variables: { age: 5 } } },
  { name: '"joint" that is an object', spec: { joint: {} }, codes: ['bad-joint'] },
  { name: '"correlations" that is an object', spec: { correlations: {} }, codes: ['bad-correlations'] },
  { name: 'a correlation above one', spec: { correlations: [{ pairs: [['age', 'survival', 1.5]] }] }, codes: ['bad-correlations'] },
  { name: 'a correlation pair that names null', spec: { correlations: [{ pairs: [[null, 'survival', 0.3]] }] }, codes: ['bad-correlations'] },
  { name: '"latent" that is a list', spec: { latent: [] }, codes: ['bad-latent'] },
  { name: 'a latent variable named like a variable of the schema', spec: { latent: { age: { mean: 0, sd: 1 } } }, codes: ['name-clash'] },
  { name: '"missing" that is a number', spec: { missing: 0.1 }, codes: ['bad-missing'] },
  { name: 'a missing rate above one', spec: { missing: { variables: { bmi: 1.5 } } }, codes: ['bad-missing', 'bad-probability'] },
  { name: '"kinds" that is a number', spec: { kinds: 5 }, codes: ['bad-kinds'] },
  { name: 'a kind that does not exist', spec: { kinds: { smoker: { '-9': 'unknown' } } }, codes: ['bad-kind'] },
  { name: 'the kinds of a variable given as a list', spec: { kinds: { smoker: ['missing'] } }, codes: ['bad-kinds'] },
  { name: 'the kinds of a variable given as null', spec: { kinds: { smoker: null } }, codes: ['bad-kinds'] },
  { name: 'the kinds of a variable given as text', spec: { kinds: { smoker: 'missing' } }, codes: ['bad-kinds'] },
  { name: '"order" that is text', spec: { order: 'age' }, codes: ['bad-order'] },
  // Options where they do not apply
  { name: 'a count for a variable that is not a list', spec: { variables: { age: { count: 3 } } }, codes: ['not-a-list'] },
  { name: 'a count that is text', spec: { variables: { visits: { count: 'many' } } }, codes: ['bad-count'] },
  { name: '"include" for a list whose entries are not codes', spec: { variables: { visits: { include: { a: 0.5 } } } }, codes: ['bad-include', 'not-enumerable', 'unknown-level'] },
  { name: '"ascending" outside a list', spec: { variables: { age: { ascending: true } } }, codes: ['not-in-a-list', 'bad-ascending'] },
  { name: 'decimals out of range', spec: { decimals: 99 }, codes: ['bad-decimals'] },
  { name: 'a negative number of records', spec: { records: -5 }, codes: ['bad-records'] },
  { name: 'a number of records that is text', spec: { records: 'many' }, codes: ['bad-records'] },
  { name: 'a seed that is an object', spec: { seed: {} }, codes: ['bad-seed'] },
  { name: 'a specification that is a list', spec: [], codes: ['bad-spec'] },
  { name: 'a specification that is text', spec: 'mean 5', codes: ['bad-spec'] },
  { name: '"root" that is a number', spec: { root: 5 }, codes: ['bad-root'] },
  { name: '"root" that is null', spec: { root: null }, codes: ['bad-root'] },
  { name: '"missing.except" that is a number', spec: { missing: { rate: 0.1, except: 0 } }, codes: ['bad-missing'] },
  { name: '"missing.except" that is an object', spec: { missing: { rate: 0.1, except: {} } }, codes: ['bad-missing'] },
  { name: '"missing.except" that lists a number', spec: { missing: { rate: 0.1, except: [1] } }, codes: ['bad-missing', 'unknown-variable'] },
  { name: '"missing.except" that lists null', spec: { missing: { rate: 0.1, except: [null] } }, codes: ['bad-missing', 'unknown-variable'] },
  { name: 'a list length with "probabilities": null', spec: { variables: { visits: { count: { probabilities: null } } } }, codes: ['malformed-entry', 'bad-count', 'bad-probability'] },
  { name: 'a list length with a case that is null', spec: { variables: { visits: { count: { cases: [null] } } } }, codes: ['malformed-entry', 'bad-count', 'bad-case', 'bad-cases'] },
  { name: 'a list length with "formula": null', spec: { variables: { visits: { count: { formula: null } } } }, codes: ['malformed-entry', 'bad-count', 'bad-formula'] },
  { name: 'a list length with a formula that is a list', spec: { variables: { visits: { count: { formula: [null] } } } }, codes: ['malformed-entry', 'bad-count', 'bad-formula'] },
  { name: 'a latent variable with "probabilities": null', spec: { latent: { u: { probabilities: null } } }, codes: ['malformed-entry', 'bad-latent', 'bad-probability'] },
  { name: 'a latent variable with a case that is null', spec: { latent: { u: { cases: [null] } } }, codes: ['malformed-entry', 'bad-latent', 'bad-case', 'bad-cases'] },
  { name: 'a latent variable with "formula": null', spec: { latent: { u: { formula: null } } }, codes: ['malformed-entry', 'bad-latent', 'bad-formula'] },
  { name: 'a slope of 1e308 in a linear model', spec: { variables: { 'visits[].sbp': { model: { type: 'linear', intercept: 130, sd: 12, terms: [{ variable: 'age', beta: 1e308 }] } } } } },
  { name: 'a term "per" 5e-324 in a linear model', spec: { variables: { bmi: { model: linear([{ variable: 'age', per: 5e-324, beta: 1 }]) } } } },
  { name: 'a survival model with shape 5e-324', spec: { variables: { survival: { model: { type: 'survival', shape: 5e-324, median: 8 } } } } },
  { name: 'a negative binomial model with dispersion 5e-324', spec: { variables: { events: { model: { type: 'negbinomial', baseline: 3, dispersion: 5e-324 } } } } },
];

const SPECIFICATION_DOC = join(REPOSITORY, 'docs', 'specification.md');

/** The codes listed under "Messages" in docs/specification.md. */
function documentedCodes(): { errors: Set<string>; warnings: Set<string> } {
  const text = readFileSync(SPECIFICATION_DOC, 'utf8');
  const messages = text.slice(text.indexOf('\n## Messages'));
  const [errorsPart = '', warningsPart = ''] = messages.split('\nWarnings —');
  const codes = (part: string): Set<string> => new Set([...part.matchAll(/^\| ([^|]+) \|/gm)].flatMap((row) => [...row[1]!.matchAll(/`([a-z][a-z-]*)`/g)].map((match) => match[1]!)));
  return { errors: codes(errorsPart), warnings: codes(warningsPart) };
}

describe('check() on a faulty specification', () => {
  it.each(FAULTY)('reports $name instead of throwing', ({ spec, codes }) => {
    const report = checked(spec);
    expect(report.ok).toBe(false);
    const errors = errorsOf(report);
    expect(errors.length).toBeGreaterThan(0);
    expect(report.counts.errors).toBe(errors.length);
    for (const issue of errors) {
      expect(issue.code).toMatch(/^[a-z][a-z-]*$/);
      expect(typeof issue.path).toBe('string');
      expect(issue.message.length).toBeGreaterThan(0);
    }
    if (codes) expect(errors.map((issue) => issue.code).filter((code) => codes.includes(code)), `one of ${codes.join(', ')} among ${errors.map((issue) => issue.code).join(', ')}`).not.toEqual([]);
  });

  it.each(FAULTY)('createSimulator() refuses $name with a SchemaSimError', ({ spec }) => {
    // "Throws a `SchemaSimError` when the schema or the specification is unusable." A mistake
    // that only shows when records are drawn must surface as a SchemaSimError there.
    const error = thrownBy(() => withinTime(PATIENCE, () => createSimulator({ schemas: cohort(), spec: spec as SimulationSpec, calibrationRecords: 200 }).records(5)));
    expect(nameOf(error)).toMatch(/^SchemaSimError\[(spec|generation|schema)\]$/);
  });

  it('gives the issues of the error the simulator throws: the same as in the report', () => {
    const spec = { variabels: {}, variables: { agee: { mean: 50, sd: 5 }, sex: { probabilities: { Other: 0.5 } } } };
    const report = checked(spec);
    const error = thrownBy(() => createSimulator({ schemas: cohort(), spec: spec as SimulationSpec }));
    expect(error).toBeInstanceOf(SchemaSimError);
    const thrown = error as SchemaSimError;
    expect(thrown.code).toBe('spec');
    expect(thrown.name).toBe('SchemaSimError');
    // docs/specification.md: "in the API they are `report.issues` and `SchemaSimError.details.issues`".
    const details = thrown.details as { issues: Issue[] };
    expect(details.issues.filter((issue) => issue.severity === 'error')).toEqual(errorsOf(report));
    expect(errorsOf(report).map((issue) => issue.code).sort()).toEqual(['unknown-key', 'unknown-level', 'unknown-variable']);
    for (const issue of errorsOf(report)) expect(thrown.message).toContain(issue.message);
  });

  it('lists what is wrong with the specification as a whole like any other mistake, in the report and in the error', () => {
    // docs/api.md: `spec` | the specification has errors | `{ issues }`: every problem with its path, message and hint.
    const cases: Array<{ spec: unknown; code: string; path: string }> = [
      { spec: [], code: 'bad-spec', path: '' },
      { spec: 'mean 5', code: 'bad-spec', path: '' },
      { spec: { seed: {} }, code: 'bad-seed', path: 'seed' },
      { spec: { root: 5 }, code: 'bad-root', path: 'root' },
    ];
    for (const { spec, code, path } of cases) {
      const report = checked(spec);
      expect(errorsOf(report).map((issue) => ({ code: issue.code, path: issue.path })), JSON.stringify(spec)).toEqual([{ code, path }]);
      expect(report.counts.errors).toBe(1);
      const thrown = thrownBy(() => createSimulator({ schemas: cohort(), spec: spec as SimulationSpec })) as SchemaSimError;
      expect(thrown, JSON.stringify(spec)).toBeInstanceOf(SchemaSimError);
      expect(thrown.code).toBe('spec');
      expect((thrown.details as { issues: Issue[] }).issues.filter((issue) => issue.severity === 'error')).toEqual(errorsOf(report));
    }
    // A seed or a root given as an option is held to the same.
    expect(errorsOf(check({ schemas: cohort(), seed: {} as never, records: 20 })).map((issue) => issue.code)).toEqual(['bad-seed']);
    expect(errorsOf(check({ schemas: cohort(), root: 5 as never, records: 20 })).map((issue) => issue.code)).toEqual(['bad-root']);
    // The option decides which table; a "root" that is written down wrongly in the specification is a mistake all the same.
    const index = new SchemaSet(cohort()).findRoots()[0]!.name;
    expect(errorsOf(check({ schemas: cohort(), root: index, spec: { root: 5 } as never, records: 20 })).map((issue) => issue.code)).toEqual(['bad-root']);
    expect(errorsOf(check({ schemas: cohort(), root: index, spec: { root: index }, records: 20 }))).toEqual([]);
    // With the rest of the specification still read: both mistakes are listed.
    expect(errorsOf(checked({ seed: {}, variables: { agee: { mean: 50, sd: 5 } } })).map((issue) => issue.code).sort()).toEqual(['bad-seed', 'unknown-variable']);
  });

  it('suggests the nearest name for a misspelt key, variable or level', () => {
    const key = errorsOf(checked({ variabels: {} }))[0]!;
    expect(key.path).toBe('variabels');
    expect(key.hint).toContain('variables');
    const variable = errorsOf(checked({ variables: { agee: { mean: 50, sd: 5 } } }))[0]!;
    expect(variable.path).toBe('variables.agee');
    expect(`${variable.message} ${variable.hint ?? ''}`).toContain('"age"');
    // "A level that does not exist is an error, and the message lists the levels that do."
    const level = errorsOf(checked({ variables: { sex: { probabilities: { Other: 0.5 } } } }))[0]!;
    expect(`${level.message} ${level.hint ?? ''}`).toMatch(/Male/);
    expect(`${level.message} ${level.hint ?? ''}`).toMatch(/Female/);
  });

  it('lists every mistake of a specification, not only the first', () => {
    const report = checked({
      variables: { agee: { mean: 50, sd: 5 }, sex: { probabilities: { Male: 0.7, Female: 0.6 } }, bmi: { formula: 'age +* 2' } },
      missing: { variables: { nope: 0.1 } },
    });
    expect(errorsOf(report).length).toBeGreaterThanOrEqual(4);
    expect(new Set(errorsOf(report).map((issue) => issue.path.split('.').slice(0, 2).join('.')))).toEqual(new Set(['variables.agee', 'variables.sex', 'variables.bmi', 'missing.variables']));
  });

  it('carries on past the mistakes when asked to be lenient, and lists them', () => {
    const spec: SimulationSpec = { variables: { agee: { mean: 50, sd: 5 }, age: { mean: 30, sd: 2 } } };
    const simulator = createSimulator({ schemas: cohort(), spec, lenient: true });
    expect(simulator.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)).toEqual(['unknown-variable']);
    const records = simulator.records(200);
    expect(validCohort(records)).toEqual({ valid: true, errors: '' });
    // The entry that is right is still used.
    const mean = records.reduce((sum, record) => sum + (record.age as number), 0) / records.length;
    expect(Math.abs(mean - 30)).toBeLessThan(1);
  });

  it.skipIf(!existsSync(SPECIFICATION_DOC))('uses only codes that docs/specification.md lists', () => {
    const documented = documentedCodes();
    expect(documented.errors.size).toBeGreaterThan(30);
    const unknown = new Set<string>();
    for (const { spec } of FAULTY) {
      let report: CheckReport;
      try {
        report = checked(spec);
      } catch {
        continue; // counted by the tests above
      }
      for (const issue of report.issues) {
        const listed = issue.severity === 'error' ? documented.errors : issue.severity === 'warning' ? documented.warnings : undefined;
        if (listed && !listed.has(issue.code)) unknown.add(`${issue.severity} ${issue.code}`);
      }
    }
    expect([...unknown].sort()).toEqual([]);
  });

  it('turns what nobody foresaw into an error of the report, and into a SchemaSimError that keeps the cause', () => {
    // docs/api.md: "`check()` reports problems in its return value; it is the function to call on input you do not trust."
    // An object that throws whenever it is read stands for every mistake that no check is written for.
    const boom = new RangeError('boom');
    const trap = (): never => new Proxy({}, { get: () => { throw boom; }, has: () => { throw boom; }, ownKeys: () => { throw boom; }, getOwnPropertyDescriptor: () => { throw boom; } }) as never;
    const cases: Array<{ name: string; options: SimulatorOptions; code: 'schema' | 'spec'; cause?: unknown }> = [
      { name: 'a schema that cannot be read', options: { schemas: [{ uri: 'trap.schema.json', schema: trap() }] }, code: 'schema', cause: boom },
      { name: 'schema documents that are not a list', options: { schemas: 5 as never }, code: 'schema' },
      { name: 'a schema document that is null', options: { schemas: [null] as never }, code: 'schema' },
      { name: '"variables" that cannot be read', options: { schemas: cohort(), spec: { variables: trap() } }, code: 'spec', cause: boom },
      { name: '"kinds" that cannot be read', options: { schemas: cohort(), spec: { kinds: trap() } }, code: 'spec', cause: boom },
    ];
    for (const { name, options, code, cause } of cases) {
      const report = check({ ...options, records: 20 });
      expect(report.ok, name).toBe(false);
      expect(errorsOf(report).map((issue) => issue.code), name).toEqual([code]);
      expect(report.counts.errors, name).toBe(1);
      const thrown = thrownBy(() => createSimulator(options)) as SchemaSimError;
      expect(thrown, name).toBeInstanceOf(SchemaSimError);
      expect(thrown.code, name).toBe(code);
      // The report says what the error says, and the error keeps what was thrown underneath.
      expect(errorsOf(report)[0]!.message, name).toBe(thrown.message);
      expect(thrown.cause, name).toBeInstanceOf(Error);
      expect(thrown.message, name).toContain((thrown.cause as Error).message);
      if (cause !== undefined) expect(thrown.cause, name).toBe(cause);
      // describe() and specTemplate() fail the same way, not with the bare exception.
      for (const run of [() => describeSchema(options), () => specTemplate(options)]) {
        const other = thrownBy(run);
        if (other !== undefined) expect(other, name).toBeInstanceOf(SchemaSimError);
      }
    }
  });

  it('never throws, whatever is put in the place of any part of a specification', () => {
    const replacements: unknown[] = [null, 0, -1, 'x', true, [], {}, [null], 1e308];
    const failures: string[] = [];
    let tried = 0;
    const visit = (node: unknown, path: Array<string | number>): void => {
      for (const replacement of replacements) {
        if (JSON.stringify(replacement) === JSON.stringify(node)) continue;
        const mutated = structuredClone(COHORT_SPEC) as unknown;
        let spec = mutated;
        if (path.length === 0) spec = replacement;
        else {
          let parent = mutated as Record<string | number, unknown>;
          for (const key of path.slice(0, -1)) parent = parent[key] as Record<string | number, unknown>;
          parent[path[path.length - 1]!] = replacement;
        }
        tried++;
        const error = thrownBy(() => withinTime(PATIENCE, () => check({ schemas: cohort(), spec: spec as SimulationSpec, records: 20, calibrationRecords: 40 })));
        if (error !== undefined) failures.push(`${path.join('/') || '(the specification)'} := ${JSON.stringify(replacement)} → ${nameOf(error)}`);
      }
      if (Array.isArray(node)) node.forEach((item, i) => visit(item, [...path, i]));
      else if (typeof node === 'object' && node !== null) for (const key of Object.keys(node)) visit((node as Record<string, unknown>)[key], [...path, key]);
    };
    visit(COHORT_SPEC, []);
    expect(tried).toBeGreaterThan(500);
    expect(failures.slice(0, 12).join('\n') + (failures.length > 12 ? `\n… ${failures.length} of ${tried} replacements in all` : '')).toBe('');
  });
});

// ---------------------------------------------------------------------------------------------
// Specifications that work, with remarks
// ---------------------------------------------------------------------------------------------

interface Remarkable {
  name: string;
  spec: SimulationSpec;
  code: string;
}

const REMARKABLE: Remarkable[] = [
  { name: 'probabilities of every level that add up to less than one', spec: { variables: { sex: { probabilities: { Male: 0.4, Female: 0.4 } } } }, code: 'probabilities-rescaled' },
  { name: 'a distribution that lies mostly outside the range', spec: { variables: { age: { mean: 8, sd: 10 } } }, code: 'distribution-mostly-outside-schema' },
  { name: 'a hazard ratio in a logistic model', spec: { variables: { smoker: { model: { type: 'logistic', baseline: 0.2, terms: [{ variable: 'sex', level: 'Male', hazardRatio: 2 }] } } } }, code: 'effect-scale' },
  { name: 'a case after one that always applies', spec: { variables: { bmi: { cases: [{ mean: 25, sd: 3 }, { when: { sex: 'Male' }, mean: 27, sd: 3 }] } } }, code: 'unreachable-case' },
  { name: 'a condition on a level the variable does not have', spec: { variables: { bmi: { cases: [{ when: { sex: 'Other' }, mean: 25, sd: 3 }, { mean: 26, sd: 3 }] } } }, code: 'unknown-level' },
  { name: 'missing values asked of a variable that cannot hold one', spec: { missing: { variables: { age: 0.1 } } }, code: 'cannot-be-missing' },
  { name: 'a correlation for a variable that is computed', spec: { variables: { bmi: { formula: 'age / 2' } }, correlations: [{ pairs: [['bmi', 'survival', 0.3]] }] }, code: 'correlation-ignored' },
  {
    name: 'correlations that cannot hold together',
    spec: {
      correlations: [
        {
          variables: ['age', 'survival', 'events'],
          matrix: [
            [1, 0.9, -0.9],
            [0.9, 1, 0.9],
            [-0.9, 0.9, 1],
          ],
        },
      ],
    },
    code: 'correlations-inconsistent',
  },
];

describe('check() on a specification that works but deserves a remark', () => {
  it.each(REMARKABLE)('is ok with a warning for $name', ({ spec, code }) => {
    const report = checked(spec);
    expect(errorsOf(report)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(warningsOf(report).map((issue) => issue.code)).toContain(code);
    expect(report.counts.warnings).toBeGreaterThanOrEqual(1);
    expect(report.generation?.records).toBe(60);
    // A warning does not stand in the way of simulating, and the data are valid.
    const simulator = createSimulator({ schemas: cohort(), spec, calibrationRecords: 200 });
    expect(simulator.issues.filter((issue) => issue.severity === 'warning').map((issue) => issue.code)).toContain(code);
    expect(validCohort(simulator.records(40))).toEqual({ valid: true, errors: '' });
  });

  it('says that a required property is always present', () => {
    // docs/specification.md: "A property the schema requires is always present."
    const report = checked({ variables: { age: { mean: 50, sd: 5, present: 0.5 } } });
    expect(report.issues.map((issue) => issue.code)).toContain('required-property');
  });

  it('is ok without a single remark for no specification at all', () => {
    const report = check({ schemas: cohort(), records: 100 });
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.counts).toMatchObject({ specified: 0, errors: 0, warnings: 0 });
    expect(report.variables.some((variable) => variable.mentioned)).toBe(false);
    expect(report.specDescription).toBeUndefined();
    expect(report.variables.every((variable) => variable.how === 'schema' || variable.how === 'identifier' || variable.how === 'sequence')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Schemas that cannot be used
// ---------------------------------------------------------------------------------------------

const row = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}): unknown => ({ type: 'array', items: { type: 'object', properties, required: Object.keys(properties), ...extra } });
const table = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}): SchemaDocument[] => [{ uri: 'a.schema.json', schema: row(properties, extra) }];
const count = { type: 'integer', minimum: 0, maximum: 3 };

interface Unusable {
  name: string;
  schemas: readonly SchemaDocument[];
}

const UNUSABLE: Unusable[] = [
  { name: 'no documents at all', schemas: [] },
  { name: 'a schema of a single text, not of a table', schemas: [{ uri: 'a.json', schema: { type: 'string' } }] },
  { name: 'a document that is a number', schemas: [{ uri: 'a.json', schema: 5 }] },
  { name: 'a document that is null', schemas: [{ uri: 'a.json', schema: null }] },
  { name: 'a table of plain text values', schemas: [{ uri: 'a.json', schema: { type: 'array', items: { type: 'string' } } }] },
  { name: 'a reference to a file that is not there', schemas: [{ uri: 'a.json', schema: { type: 'array', items: { $ref: 'missing.json' } } }] },
  { name: 'a reference to a definition that is not there', schemas: table({ a: { $ref: '#/$defs/nope' } }) },
  { name: 'a pattern that is not a regular expression', schemas: table({ a: { type: 'string', pattern: '[' } }) },
  { name: 'a type that does not exist', schemas: table({ a: { type: 'float' } }) },
  { name: '"enum" that is not a list', schemas: table({ a: { enum: 5 } }) },
  { name: '"required" that is text', schemas: [{ uri: 'a.json', schema: { type: 'array', items: { type: 'object', properties: { a: count }, required: 'a' } } }] },
  { name: 'a property whose schema is a number', schemas: table({ a: 5 }) },
  { name: 'a required variable that nothing satisfies (minimum above maximum)', schemas: table({ a: { type: 'integer', minimum: 5, maximum: 1 } }) },
  { name: 'a required variable with an empty "enum"', schemas: table({ a: { enum: [] } }) },
  { name: 'a required variable whose schema is false', schemas: table({ a: false }) },
  {
    name: 'rules that leave no value',
    schemas: table({ a: { enum: [1, 2] } }, { allOf: [{ if: { properties: { a: { const: 1 } } }, then: false }, { if: { properties: { a: { const: 2 } } }, then: false }] }),
  },
  {
    name: 'two tables and no word on which to simulate',
    schemas: [
      { uri: 'a.schema.json', schema: row({ a: count }) },
      { uri: 'b.schema.json', schema: row({ b: count }) },
    ],
  },
  // Entries that are not schemas inside a composition are thrown as a TypeError instead.
  { name: '"oneOf" that holds a number', schemas: table({ a: { oneOf: [1] } }) },
  { name: '"anyOf" that holds null', schemas: table({ a: { anyOf: [null] } }) },
  { name: '"allOf" that holds text', schemas: table({ a: { allOf: ['x'] } }) },
];

describe('check() on a schema that cannot be used', () => {
  it.each(UNUSABLE)('reports $name with ok: false instead of throwing', ({ schemas }) => {
    const report = withinTime(PATIENCE, () => check({ schemas, records: 20 }));
    expect(report.ok).toBe(false);
    const errors = errorsOf(report);
    expect(errors.length).toBeGreaterThan(0);
    expect(report.counts.errors).toBe(errors.length);
    expect(errors.every((issue) => issue.message.length > 0)).toBe(true);
    expect(report.sample).toEqual([]);
  });

  it.each(UNUSABLE)('createSimulator() refuses $name with a SchemaSimError', ({ schemas }) => {
    const error = thrownBy(() => withinTime(PATIENCE, () => createSimulator({ schemas }).records(1)));
    expect(nameOf(error)).toMatch(/^SchemaSimError\[(schema|generation)\]$/);
  });

  it('names the table to choose when the schema set holds several, and takes the choice', () => {
    const schemas: SchemaDocument[] = [
      { uri: 'a.schema.json', schema: { ...(row({ a: count }) as object), title: 'Table A' } },
      { uri: 'b.schema.json', schema: { ...(row({ b: count }) as object), title: 'Table B', $id: 'https://example.org/b' } },
    ];
    const undecided = check({ schemas, records: 10 });
    expect(undecided.ok).toBe(false);
    expect(undecided.issues[0]!.message).toContain('a.schema.json');
    expect(undecided.issues[0]!.message).toContain('b.schema.json');
    // "a file name, `$id` or title", as an option or in the specification.
    for (const root of ['b.schema.json', 'https://example.org/b', 'Table B']) {
      expect(simulate({ schemas, root, records: 3 }).every((record) => Object.keys(record).join() === 'b'), root).toBe(true);
      expect(simulate({ schemas, spec: { root }, records: 3 }).every((record) => Object.keys(record).join() === 'b'), root).toBe(true);
      expect(check({ schemas, root, records: 10 }).ok, root).toBe(true);
    }
    expect(check({ schemas, root: 'Table A', records: 10 }).variables.map((variable) => variable.path)).toEqual(['a']);
    const unknown = check({ schemas, root: 'Table C', records: 10 });
    expect(unknown.ok).toBe(false);
    expect(unknown.issues[0]!.message).toContain('Table C');
  });
});

describe('whole numbers beyond 2^53', () => {
  it('are simulated without hanging', () => {
    const schemas = table({ n: { type: 'integer', minimum: 0, maximum: 1e16 } });
    // `maximum: 9007199254740991` takes milliseconds; with 1e16 the call does not come back.
    const records = withinTime(5000, () => simulate({ schemas, records: 3 }));
    expect(records).toHaveLength(3);
    for (const record of records) {
      expect(Number.isInteger(record.n)).toBe(true);
      expect(record.n as number).toBeGreaterThanOrEqual(0);
      expect(record.n as number).toBeLessThanOrEqual(1e16);
    }
  });

  it('are simulated up to the largest safe integer', () => {
    const records = withinTime(5000, () => simulate({ schemas: table({ n: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } }), records: 50 }));
    expect(records.every((record) => Number.isSafeInteger(record.n))).toBe(true);
    expect(new Set(records.map((record) => record.n)).size).toBeGreaterThan(45);
  });
});

// ---------------------------------------------------------------------------------------------
// "ok" means that the specification can be simulated
// ---------------------------------------------------------------------------------------------

describe('check() and simulate() agree on what can be simulated', () => {
  const identified = table({ id: { type: 'integer', minimum: 1, maximum: 7, 'x-role': 'primary key' }, v: { enum: ['a', 'b'] } });
  const capped: SchemaDocument[] = [{ uri: 'a.schema.json', schema: { ...(row({ v: { type: 'integer', minimum: 0, maximum: 100000 } }) as object), maxItems: 10 } }];
  const distinct: SchemaDocument[] = [{ uri: 'a.schema.json', schema: { ...(row({ a: { enum: [1, 2] }, b: { type: 'boolean' } }) as object), uniqueItems: true } }];
  const impossible: SchemaDocument[] = [{ uri: 'a.schema.json', schema: { ...(row({ a: count }) as object), minItems: 5, maxItems: 2 } }];
  // Fifteen levels three times: 3,375 rows, more than the 2,000 records of a pilot.
  const fifteen = Array.from({ length: 15 }, (_, i) => i + 1);
  const cube: SchemaDocument[] = [{ uri: 'a.schema.json', schema: { ...(row({ a: { enum: fifteen }, b: { enum: fifteen }, c: { enum: fifteen } }) as object), uniqueItems: true } }];

  const CASES: Array<{ name: string; schemas: SchemaDocument[]; spec?: SimulationSpec }> = [
    { name: 'seven possible identifiers, twenty records asked for', schemas: identified, spec: { records: 20 } },
    { name: 'at most ten rows allowed, fifty records asked for', schemas: capped, spec: { records: 50 } },
    { name: 'four distinct rows possible in a table without duplicates, fifty records asked for', schemas: distinct, spec: { records: 50 } },
    { name: 'a table that needs at least five rows and allows at most two', schemas: impossible },
    { name: 'rows that run out after the pilot has ended: 3,375 distinct rows possible, 3,376 asked for', schemas: cube, spec: { records: 3376 } },
    { name: '3,375 distinct rows possible, 2,500 asked for', schemas: cube, spec: { records: 2500 } },
    { name: 'seven possible identifiers, five records asked for', schemas: identified, spec: { records: 5 } },
    { name: 'at most ten rows allowed, ten records asked for', schemas: capped, spec: { records: 10 } },
    { name: 'four distinct rows possible, four records asked for', schemas: distinct, spec: { records: 4 } },
  ];

  it.each(CASES)('$name', ({ schemas, spec }) => {
    // The very same options: what `check` calls ok, `simulate` must be able to do.
    const options = spec ? { schemas, spec } : { schemas };
    const error = thrownBy(() => simulate(options));
    const report = check(options);
    expect({ ok: report.ok, simulate: nameOf(error) }).toEqual(error === undefined ? { ok: true, simulate: 'nothing thrown' } : { ok: false, simulate: nameOf(error) });
    if (error === undefined) return;
    expect(error).toBeInstanceOf(SchemaSimError);
    // The report says what simulate() says: the same code and the same message.
    const { code, message } = error as SchemaSimError;
    expect(errorsOf(report).map((issue) => ({ code: issue.code, message: issue.message }))).toContainEqual({ code, message });
    // The pilot is as large as the table can be, so the rest of the report is still there.
    expect(report.variables.length).toBeGreaterThan(0);
    expect(report.generation!.plannedSeconds).toBeUndefined();
  });

  it('answers for the planned run when one is given, else for the records of the specification', () => {
    // Seven identifiers. Five records are fine, whatever the size of the pilot.
    const fine = check({ schemas: identified, spec: { records: 5 }, records: 2000 });
    expect(fine).toMatchObject({ ok: true, generation: { records: 7 } });
    // Twenty planned records are not, although the specification asks for five.
    const planned = check({ schemas: identified, spec: { records: 5 }, planned: 20 });
    const thrown = thrownBy(() => simulate({ schemas: identified, records: 20 })) as SchemaSimError;
    expect(planned.ok).toBe(false);
    expect(errorsOf(planned).map((issue) => issue.message)).toEqual([thrown.message]);
    expect(errorsOf(planned)[0]!.code).toBe(thrown.code);
    // And five planned records are fine although the specification asks for twenty.
    expect(check({ schemas: identified, spec: { records: 20 }, planned: 5 }).ok).toBe(true);
    // The error of the specification's own number is at "records".
    expect(errorsOf(check({ schemas: identified, spec: { records: 20 } })).map((issue) => issue.path)).toEqual(['records']);
  });

  it('caps the pilot of a table without duplicates at the rows there are', () => {
    // Four distinct rows exist. Four are asked for: the pilot of 2000 stops at four, without an error.
    const four = check({ schemas: distinct, spec: { records: 4 } });
    expect(four).toMatchObject({ ok: true, generation: { records: 4 } });
    expect(new Set(four.sample.map((row) => JSON.stringify(row))).size).toBe(four.sample.length);
    expect(simulate({ schemas: distinct, spec: { records: 4 } })).toHaveLength(4);
  });

  it('does not estimate the time of a simulation that cannot be run', () => {
    // Seven identifiers: a million records cannot be made.
    const report = check({ schemas: identified, planned: 1_000_000 });
    expect(thrownBy(() => simulate({ schemas: identified, records: 1_000_000 }))).toBeInstanceOf(SchemaSimError);
    expect({ ok: report.ok, plannedSeconds: report.generation?.plannedSeconds }).toEqual({ ok: false, plannedSeconds: undefined });
  });
});

// ---------------------------------------------------------------------------------------------
// The report, field by field, for a small cohort
// ---------------------------------------------------------------------------------------------

/** Tolerance for a simulated share: five standard errors and a little. */
function shareTolerance(p: number, n: number): number {
  return 5 * Math.sqrt((Math.max(p, 0.001) * (1 - Math.min(p, 0.999))) / Math.max(n, 1)) + 0.005;
}

/** What must hold for every variable of every report, by the doc comments of the report's fields. */
function expectConsistent(variable: VariableReport, records: number): void {
  const where = variable.path;
  expect(Number.isInteger(variable.n) && variable.n >= 0, where).toBe(true);
  if (variable.isVariable && !/[[*]/.test(variable.path) && !variable.path.includes('.')) expect(variable.n, where).toBe(records);
  // Every observation is a value, a "not applicable", a missing value, or left out.
  expect(variable.kinds.value + variable.kinds.structural + variable.kinds.missing + variable.absent, where).toBe(variable.n);
  let counted = 0;
  let specifiedTotal = 0;
  for (const level of variable.levels) {
    counted += level.count;
    expect(['value', 'structural', 'missing'], where).toContain(level.kind);
    // "Share of all observations of the variable."
    expect(level.share, `${where} ${JSON.stringify(level.value)}`).toBeCloseTo(variable.n === 0 ? 0 : level.count / variable.n, 10);
    if (level.specified !== undefined) {
      specifiedTotal += level.specified;
      expect(level.specified >= 0 && level.specified <= 1, where).toBe(true);
    }
  }
  expect(counted, where).toBeLessThanOrEqual(variable.n);
  expect(specifiedTotal, where).toBeLessThanOrEqual(1 + 1e-9);
  if (variable.numeric) {
    const numeric = variable.numeric;
    expect(numeric.n, where).toBeLessThanOrEqual(variable.n);
    if (numeric.n > 0) {
      expect(numeric.min <= numeric.p25 && numeric.p25 <= numeric.median && numeric.median <= numeric.p75 && numeric.p75 <= numeric.max, where).toBe(true);
      expect(numeric.mean >= numeric.min && numeric.mean <= numeric.max, where).toBe(true);
      expect(
        numeric.histogram.counts.reduce((sum, bin) => sum + bin, 0),
        where,
      ).toBe(numeric.n);
      expect(numeric.histogram.edges, where).toHaveLength(numeric.histogram.counts.length + 1);
    }
    if (numeric.specified) expect(numeric.specified.coverage > 0 && numeric.specified.coverage <= 1 + 1e-9, where).toBe(true);
  }
  if (variable.length) {
    const total = variable.length.counts.reduce((sum, [, entries]) => sum + entries, 0);
    const mean = variable.length.counts.reduce((sum, [size, entries]) => sum + size * entries, 0) / Math.max(total, 1);
    expect(variable.length.mean, where).toBeCloseTo(mean, 8);
    expect(Math.min(...variable.length.counts.map(([size]) => size)), where).toBe(variable.length.min);
    expect(Math.max(...variable.length.counts.map(([size]) => size)), where).toBe(variable.length.max);
  }
  if (variable.missing) expect(variable.missing.simulated >= 0 && variable.missing.simulated <= 1, where).toBe(true);
  for (const flag of variable.flags) expect(['warning', 'info'], where).toContain(flag.severity);
}

/**
 * The statistical promises of the levels: what was asked, what came out among the values the
 * specification covers, and what that makes of the share of all observations.
 */
function expectLevelsNearSpecified(variable: VariableReport): void {
  const covered = variable.kinds.value + variable.kinds.missing;
  for (const level of variable.levels) {
    if (level.specified === undefined) continue;
    const where = `${variable.path} ${JSON.stringify(level.value)}`;
    expect(level.simulated, where).toBeTypeOf('number');
    expect(level.expected, where).toBeTypeOf('number');
    expect(Math.abs(level.simulated! - level.specified), `${where}: asked ${level.specified}, simulated ${level.simulated} among ${covered}`).toBeLessThan(shareTolerance(level.specified, covered));
    // "The specified probability as a share of all observations: what `share` should be near."
    expect(Math.abs(level.expected! - (level.specified * covered) / variable.n), where).toBeLessThan(0.02);
    expect(Math.abs(level.share - level.expected!), `${where}: share ${level.share}, expected ${level.expected}`).toBeLessThan(shareTolerance(level.expected!, variable.n));
  }
}

function byPath(report: CheckReport): (path: string) => VariableReport {
  const map = new Map(report.variables.map((variable) => [variable.path, variable]));
  return (path) => {
    const variable = map.get(path);
    if (!variable) throw new Error(`the report has no variable ${path}; it has ${[...map.keys()].join(', ')}`);
    return variable;
  };
}

describe('the report for a small cohort', () => {
  let report: CheckReport;
  let variable: (path: string) => VariableReport;
  /** The same simulation, made without the report. */
  let records: ReturnType<typeof simulate>;

  beforeAll(() => {
    report = check({ schemas: cohort(), spec: COHORT_SPEC });
    variable = byPath(report);
    records = simulate({ schemas: cohort(), spec: COHORT_SPEC, records: 2000 });
  });

  it('is ok, without errors or warnings', () => {
    expect(report.issues.filter((issue) => issue.severity !== 'info')).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.counts).toMatchObject({ errors: 0, warnings: 0 });
  });

  it('carries the titles of the schema and the description of the specification', () => {
    expect(report.title).toBe('Cohort');
    expect(report.description).toBe('One row is one participant.');
    expect(report.specDescription).toBe(COHORT_SPEC.description);
  });

  it('describes a pilot of 2000 records drawn with the seed of the specification', () => {
    const generation = report.generation!;
    expect(generation.records).toBe(2000);
    expect(generation.seed).toBe(42);
    expect(generation.failure).toBeUndefined();
    expect(generation.attempts).toBe(generation.records + generation.retries);
    expect(generation.retries).toBeGreaterThanOrEqual(0);
    expect(generation.milliseconds).toBeGreaterThan(0);
    expect(generation.recordsPerSecond).toBeCloseTo(generation.records / (generation.milliseconds / 1000), 3);
    expect(generation.planned).toBeUndefined();
    expect(generation.plannedSeconds).toBeUndefined();
    expect(generation.duplicateRows).toBe(0);
    for (const list of [generation.deadEnds, generation.outOfRange, generation.unmasked]) expect(Array.isArray(list)).toBe(true);
  });

  it('lists every variable once, nested ones included, each consistent in itself', () => {
    expect(report.variables.map((item) => item.path)).toEqual(['id', 'sex', 'age', 'bmi', 'smoker', 'cigarettes', 'enrolled', 'survival', 'events', 'visits', 'visits[]', 'visits[].n', 'visits[].sbp']);
    expect(report.counts.variables).toBe(report.variables.length);
    for (const item of report.variables) expectConsistent(item, 2000);
    expect(report.variables.filter((item) => !item.isVariable).map((item) => item.path)).toEqual(['visits[]']);
    expect(report.variables.every((item) => item.required)).toBe(true);
  });

  it('counts the variables the specification mentions', () => {
    // Ten entries under "variables"; "smoker" under "missing" and the correlated pair are among them.
    expect(report.counts.specified).toBe(10);
    // Each variable says whether it is one of them: the identifier and the entry numbers are what they are by their role.
    expect(report.variables.filter((item) => item.mentioned).map((item) => item.path).sort()).toEqual(Object.keys(COHORT_SPEC.variables!).sort());
    expect(report.variables.filter((item) => !item.mentioned).map((item) => `${item.path}: ${item.how}`)).toEqual(['id: identifier', 'visits[]: schema', 'visits[].n: sequence']);
  });

  it('counts a variable that only a correlation, a joint table or a missing rate names', () => {
    const only = (spec: SimulationSpec): string[] => check({ schemas: cohort(), spec, records: 200 }).variables.filter((item) => item.mentioned).map((item) => item.path);
    expect(only({ correlations: [{ pairs: [['age', 'bmi', 0.3]] }] })).toEqual(['age', 'bmi']);
    expect(only({ missing: { variables: { smoker: 0.1 } } })).toEqual(['smoker']);
    expect(only({ variables: { visits: { count: 2 } } })).toEqual(['visits']);
    expect(only({})).toEqual([]);
  });

  it('types the variables and says where their values come from', () => {
    const facts = Object.fromEntries(report.variables.map((item) => [item.path, `${item.type} from ${item.how}`]));
    expect(facts).toEqual({
      id: 'text from identifier',
      sex: 'categorical from marginal',
      age: 'number from marginal',
      bmi: 'number from marginal',
      smoker: 'categorical from model',
      cigarettes: 'number from marginal',
      enrolled: 'date from marginal',
      survival: 'number from marginal',
      events: 'number from model',
      visits: 'list from schema',
      'visits[]': 'group from schema',
      'visits[].n': 'number from sequence',
      'visits[].sbp': 'number from model',
    });
    expect(variable('age').unit).toBe('years');
    expect(variable('id').role).toBe('primary key');
    expect(variable('sex').title).toBe('Sex');
    expect(variable('visits').countSpecified).toBeTypeOf('string');
    expect(variable('smoker').missingSpecified).toBeTypeOf('string');
    expect(variable('age').correlated?.join(' ')).toContain('survival');
    expect(variable('survival').correlated?.join(' ')).toContain('age');
    // "Variables the entry reads."
    expect(variable('smoker').reads.sort()).toEqual(['age', 'sex']);
    expect(variable('events').reads).toEqual(['frailty']);
    expect(variable('visits[].sbp').reads).toEqual(['age']);
    for (const item of report.variables) if (item.how !== 'schema') expect(item.specified.join(' ').length, item.path).toBeGreaterThan(0);
  });

  it('puts the probabilities asked next to the shares simulated', () => {
    const sex = variable('sex');
    expect(sex.levels.map((level) => [level.value, level.label, level.kind, level.specified])).toEqual([
      [1, 'Male', 'value', 0.45],
      [2, 'Female', 'value', 0.55],
    ]);
    expect(sex.levels.reduce((sum, level) => sum + level.count, 0)).toBe(2000);
    expectLevelsNearSpecified(sex);
    // The question applies to everyone: both views are the same.
    for (const level of sex.levels) {
      expect(level.simulated).toBeCloseTo(level.share, 10);
      expect(level.expected).toBeCloseTo(level.specified!, 10);
    }
  });

  it('agrees with records simulated from the same specification', () => {
    // The pilot is a simulation with the specification's seed: its counts are those of the data.
    const n = records.length;
    expect(variable('sex').levels.map((level) => level.count)).toEqual([1, 2].map((code) => records.filter((record) => record.sex === code).length));
    expect(variable('smoker').levels.map((level) => [level.value, level.count])).toEqual([0, 1, -9].map((code) => [code, records.filter((record) => record.smoker === code).length]));
    const ages = records.map((record) => record.age as number);
    expect(variable('age').numeric!.mean).toBeCloseTo(ages.reduce((sum, age) => sum + age, 0) / n, 8);
    expect(variable('age').numeric!.min).toBe(Math.min(...ages));
    expect(variable('age').numeric!.max).toBe(Math.max(...ages));
    const visits = records.map((record) => (record.visits as Json[]).length);
    expect(variable('visits').length!.mean).toBeCloseTo(visits.reduce((sum, size) => sum + size, 0) / n, 8);
    expect(variable('visits[]').n).toBe(visits.reduce((sum, size) => sum + size, 0));
    expect(variable('cigarettes').kinds.structural).toBe(records.filter((record) => record.cigarettes === -6).length);
    expect(report.sample).toEqual(records.slice(0, 5));
  });

  it('reports a special code that was given a probability', () => {
    const bmi = variable('bmi');
    const code = bmi.levels.find((level) => level.value === -9)!;
    expect(code).toMatchObject({ label: 'Missing', kind: 'missing', specified: 0.05 });
    expect(bmi.kinds.missing).toBe(code.count);
    expect(bmi.kinds.value).toBe(2000 - code.count);
    expectLevelsNearSpecified(bmi);
    expect(bmi.numeric!.n).toBe(bmi.kinds.value);
    expect(bmi.missing!.simulated).toBeCloseTo(code.count / 2000, 10);
  });

  it('compares the numbers asked with the numbers simulated', () => {
    for (const [path, mean, sd] of [
      ['age', 55, 10],
      ['bmi', 27, 4],
      ['cigarettes', 14, 6],
    ] as const) {
      const numeric = variable(path).numeric!;
      const specified = numeric.specified!;
      expect(specified.meanAsGiven, path).toBe(mean);
      // The range of the schema cuts off little of these: the mean and spread stay close to what was given.
      expect(specified.coverage, path).toBeGreaterThan(0.97);
      expect(Math.abs(specified.mean - mean), path).toBeLessThan(0.35);
      expect(Math.abs(specified.sd - sd), path).toBeLessThan(0.6);
      expect(Math.abs(numeric.mean - specified.mean), `${path}: asked ${specified.mean}, simulated ${numeric.mean}`).toBeLessThan((5 * specified.sd) / Math.sqrt(numeric.n));
      expect(Math.abs(numeric.sd - specified.sd) / specified.sd, path).toBeLessThan(0.12);
      expect(numeric.isDate, path).toBe(false);
      expect(specified.label.length, path).toBeGreaterThan(0);
    }
    expect(variable('age').numeric!.integers).toBe(true);
    expect(variable('bmi').numeric!.integers).toBe(false);
    expect(variable('age').numeric!.min).toBeGreaterThanOrEqual(18);
    expect(variable('age').numeric!.max).toBeLessThanOrEqual(90);
    expect(variable('cigarettes').numeric!.n).toBe(variable('cigarettes').kinds.value);
  });

  it('summarises a date as day numbers', () => {
    const enrolled = variable('enrolled');
    const numeric = enrolled.numeric!;
    expect(numeric.isDate).toBe(true);
    const day = (iso: string): number => Date.parse(iso) / 86_400_000;
    expect(numeric.min).toBeGreaterThanOrEqual(day('2015-01-01'));
    expect(numeric.max).toBeLessThanOrEqual(day('2019-12-31'));
    expect(Math.abs(numeric.mean - (day('2015-01-01') + day('2019-12-31')) / 2)).toBeLessThan(60);
  });

  it('shows the prevalence a model was fitted to next to the one that came out', () => {
    const smoker = variable('smoker');
    expect(smoker.calibrated!.target).toBe(0.3);
    expect(Math.abs(smoker.calibrated!.simulated - 0.3)).toBeLessThan(0.05);
    expect(smoker.calibrated!.describe.length).toBeGreaterThan(0);
    // Missing answers were asked for 4% of smokers and non-smokers alike.
    expect(smoker.missing!.specified).toBe(0.04);
    expect(Math.abs(smoker.missing!.simulated - 0.04)).toBeLessThan(shareTolerance(0.04, 2000));
    expect(smoker.kinds.missing).toBe(smoker.levels.find((level) => level.value === -9)!.count);
  });

  it('reports the lengths of a list whose count was specified', () => {
    const visits = variable('visits');
    expect(visits.length!.counts.map(([size]) => size)).toEqual([0, 1, 2]);
    const share = (size: number): number => visits.length!.counts.find(([s]) => s === size)![1] / 2000;
    expect(Math.abs(share(0) - 0.2)).toBeLessThan(shareTolerance(0.2, 2000));
    expect(Math.abs(share(1) - 0.3)).toBeLessThan(shareTolerance(0.3, 2000));
    expect(Math.abs(share(2) - 0.5)).toBeLessThan(shareTolerance(0.5, 2000));
    expect(variable('visits[].n').numeric!.min).toBe(1);
    expect(variable('visits[].n').numeric!.max).toBe(2);
  });

  it('reports how often each rule of the schema applied', () => {
    expect(report.rules).toHaveLength(2);
    const smoker = variable('smoker');
    const share = (code: number): number => smoker.levels.find((level) => level.value === code)!.share;
    for (const rule of report.rules) {
      expect(rule.record).toBe('');
      expect(rule.gates).toEqual(['smoker']);
      expect(rule.targets).toEqual(['cigarettes']);
      expect(rule.n).toBe(2000);
      expect(rule.applies >= 0 && rule.applies <= 1).toBe(true);
      expect(rule.type.length).toBeGreaterThan(0);
    }
    expect(report.rules.map((rule) => rule.index)).toEqual([0, 1]);
    expect(report.rules[0]!.comment).toContain('Skip pattern');
    // The skip applies to those who do not smoke, the other rule to those who do.
    expect(Math.abs(report.rules[0]!.applies - share(0))).toBeLessThan(0.05);
    expect(Math.abs(report.rules[1]!.applies - share(1))).toBeLessThan(0.05);
    expect(report.rules[0]!.applies + report.rules[1]!.applies).toBeLessThanOrEqual(1 + 1e-9);
    // Every non-smoker has the "not applicable" code and no smoker has it.
    expect(variable('cigarettes').kinds.structural).toBeGreaterThanOrEqual(smoker.levels.find((level) => level.value === 0)!.count);
  });

  it('reports the correlation asked next to the one simulated', () => {
    expect(report.correlations).toHaveLength(1);
    const item = report.correlations[0]!;
    expect(item).toMatchObject({ a: 'age', b: 'survival', method: 'spearman', specified: -0.3, n: 2000 });
    expect(Math.abs(item.simulated - -0.3)).toBeLessThan(0.08);
  });

  it('prints an order of drawing that respects rules and dependencies', () => {
    const top = report.variables.filter((item) => item.isVariable && !item.path.includes('.') && !item.path.includes('[')).map((item) => item.path);
    for (const path of top) expect(report.order.filter((name) => name === path), path).toHaveLength(1);
    // A latent variable is listed in parentheses.
    const at = (name: string): number => Math.max(report.order.indexOf(name), report.order.indexOf(`(${name})`));
    expect(at('sex')).toBeLessThan(at('smoker'));
    expect(at('age')).toBeLessThan(at('smoker'));
    expect(at('smoker')).toBeLessThan(at('cigarettes'));
    expect(at('frailty')).toBeGreaterThanOrEqual(0);
    expect(at('frailty')).toBeLessThan(at('events'));
  });

  it('keeps five sample records, valid ones, without the latent variable', () => {
    expect(report.sample).toHaveLength(5);
    expect(validCohort(report.sample)).toEqual({ valid: true, errors: '' });
    for (const record of report.sample) expect(Object.keys(record)).not.toContain('frailty');
  });

  it('is plain data: it survives JSON unchanged', () => {
    const copy = JSON.parse(JSON.stringify(report)) as CheckReport;
    expect(copy).toEqual(JSON.parse(JSON.stringify(copy)));
    // Plain enough to be handed from a worker to a page: nothing in it that cannot be copied.
    expect(structuredClone(report)).toEqual(copy);
    expect(copy.variables.map((item) => item.path)).toEqual(report.variables.map((item) => item.path));
    expect(copy.counts).toEqual(report.counts);
    // No number of the report is NaN or infinite (JSON would turn it into null).
    const nulls: string[] = [];
    const walk = (value: unknown, original: unknown, path: string): void => {
      if (value === null && original !== null) nulls.push(path);
      else if (Array.isArray(value)) value.forEach((item, i) => walk(item, (original as unknown[])[i], `${path}[${i}]`));
      else if (typeof value === 'object' && value !== null) for (const key of Object.keys(value)) walk((value as Record<string, unknown>)[key], (original as Record<string, unknown>)[key], `${path}.${key}`);
    };
    walk(copy, report, 'report');
    expect(nulls).toEqual([]);
  });
});

describe('the remark on a share of missing values that differs from what was asked', () => {
  const missing = { const: -9, title: 'Missing', 'x-value-kind': 'sentinel' };
  const schemas: SchemaDocument[] = [
    {
      uri: 'measures.schema.json',
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        $id: 'https://example.org/schemasim-api/measures.schema.json',
        type: 'array',
        items: {
          type: 'object',
          properties: {
            weight: { anyOf: [{ type: 'number', minimum: 40, maximum: 150 }, missing] },
            height: { anyOf: [{ type: 'number', minimum: 140, maximum: 200 }, missing] },
            bmi: { anyOf: [{ type: 'number', minimum: 5, maximum: 100 }, missing] },
            gate: { enum: [0, 1] },
            answer: { oneOf: [{ const: 1, title: 'One' }, { const: 2, title: 'Two' }, missing] },
          },
          required: ['weight', 'height', 'bmi', 'gate', 'answer'],
          additionalProperties: false,
          // Whoever passed the gate gave an answer.
          allOf: [{ if: { properties: { gate: { const: 1 } }, required: ['gate'] }, then: { properties: { answer: { not: { const: -9 } } } } }],
        },
      },
    },
  ];
  const spec: SimulationSpec = {
    variables: { weight: { mean: 75, sd: 12 }, height: { mean: 170, sd: 9 }, bmi: { formula: 'weight / (height / 100) ^ 2' } },
    missing: { variables: { weight: 0.3, height: 0.3, bmi: 0.05, answer: 0.4 } },
  };
  const report = check({ schemas, spec, records: 2000 });
  const find = byPath(report);
  const flagsOf = (path: string): string[] => find(path).flags.filter((flag) => flag.severity === 'warning').map((flag) => flag.message);

  it('names the inputs as the cause for a variable computed by a formula', () => {
    expect(report.ok).toBe(true);
    const bmi = find('bmi');
    expect(bmi.how).toBe('formula');
    // Missing wherever weight or height is, and in 5% of the rest: far more than the 5% asked for.
    expect(bmi.missing!.specified).toBe(0.05);
    expect(bmi.missing!.simulated).toBeGreaterThan(0.45);
    const remarks = flagsOf('bmi').filter((message) => /asked for/.test(message));
    expect(remarks).toHaveLength(1);
    expect(remarks[0]).toMatch(/^[\d.]+% of applicable values are missing, against the 5% asked for\. /);
    expect(remarks[0]!.endsWith('A value computed by a formula is also missing wherever one of its inputs is.')).toBe(true);
    expect(remarks[0]).not.toMatch(/Rules of the schema/);
  });

  it('keeps pointing at the rules of the schema for any other variable', () => {
    const answer = find('answer');
    // Half of the records passed the gate and cannot be missing: about 20% instead of 40%.
    expect(answer.missing!.specified).toBe(0.4);
    expect(answer.missing!.simulated).toBeLessThan(0.3);
    const remarks = flagsOf('answer').filter((message) => /asked for/.test(message));
    expect(remarks).toHaveLength(1);
    expect(remarks[0]).toMatch(/Rules of the schema decide some of them/);
    expect(remarks[0]).not.toMatch(/formula/);
    // Where asked and simulated agree, nothing is remarked.
    expect(flagsOf('weight')).toEqual([]);
    expect(flagsOf('height')).toEqual([]);
  });
});

describe('the options of check()', () => {
  it('simulates a pilot of the size asked for', () => {
    const report = check({ schemas: cohort(), spec: COHORT_SPEC, records: 300 });
    expect(report.generation!.records).toBe(300);
    for (const path of ['id', 'sex', 'age', 'visits']) expect(byPath(report)(path).n, path).toBe(300);
    expect(report.rules.every((rule) => rule.n === 300)).toBe(true);
    for (const item of report.variables) expectConsistent(item, 300);
  });

  it('keeps as many sample records as asked for', () => {
    expect(check({ schemas: cohort(), records: 50, sample: 2 }).sample).toHaveLength(2);
    expect(check({ schemas: cohort(), records: 50, sample: 0 }).sample).toHaveLength(0);
    expect(check({ schemas: cohort(), records: 3, sample: 10 }).sample).toHaveLength(3);
    expect(check({ schemas: cohort(), records: 50 }).sample).toHaveLength(5);
  });

  it('estimates the time of the planned simulation from the speed of the pilot', () => {
    // The cohort has ten thousand identifiers: eight thousand records can be made.
    const report = check({ schemas: cohort(), spec: COHORT_SPEC, records: 400, planned: 8000 });
    expect(report.ok).toBe(true);
    const generation = report.generation!;
    expect(generation.planned).toBe(8000);
    expect(generation.plannedSeconds).toBeGreaterThan(0);
    expect(Number.isFinite(generation.plannedSeconds)).toBe(true);
    // Eight thousand records at the measured speed.
    expect(generation.plannedSeconds! / (8000 / generation.recordsPerSecond)).toBeGreaterThan(0.5);
    expect(generation.plannedSeconds! / (8000 / generation.recordsPerSecond)).toBeLessThan(2);
    expect(check({ schemas: cohort(), records: 50 }).generation!.plannedSeconds).toBeUndefined();
  });

  it('takes the seed given over the one of the specification, and is reproducible', () => {
    const strip = (report: CheckReport): unknown => {
      const copy = JSON.parse(JSON.stringify(report)) as CheckReport;
      if (copy.generation) Object.assign(copy.generation, { milliseconds: 0, recordsPerSecond: 0 });
      return copy;
    };
    const first = check({ schemas: cohort(), spec: COHORT_SPEC, records: 150 });
    const again = check({ schemas: cohort(), spec: COHORT_SPEC, records: 150 });
    const other = check({ schemas: cohort(), spec: COHORT_SPEC, records: 150, seed: 'another seed' });
    expect(strip(again)).toEqual(strip(first));
    expect(other.generation!.seed).toBe('another seed');
    expect(other.sample).not.toEqual(first.sample);
    expect(other.sample).toEqual(simulate({ schemas: cohort(), spec: COHORT_SPEC, seed: 'another seed', records: 5 }));
  });

  it('checks a simulator that was already built', () => {
    const simulator = createSimulator({ schemas: cohort(), spec: COHORT_SPEC });
    const built = checkSimulator(simulator, { records: 120, sample: 1 });
    const direct = check({ schemas: cohort(), spec: COHORT_SPEC, records: 120, sample: 1 });
    expect(built.ok).toBe(true);
    expect(built.sample).toEqual(direct.sample);
    expect(built.variables.map((item) => [item.path, item.n, item.kinds])).toEqual(direct.variables.map((item) => [item.path, item.n, item.kinds]));
    expect(built.counts).toEqual(direct.counts);
  });

  it('counts absent optional properties apart from values', () => {
    const report = check({ schemas: documents(VISITS_SCHEMA), spec: VISITS_SPEC, seed: 3, records: 1000 });
    expect(report.ok).toBe(true);
    const variable = byPath(report);
    for (const item of report.variables) expectConsistent(item, 1000);
    expect(Math.abs(variable('weight').absent / 1000 - 0.3)).toBeLessThan(shareTolerance(0.3, 1000));
    expect(Math.abs(variable('nickname').absent / 1000 - 0.5)).toBeLessThan(shareTolerance(0.5, 1000));
    expect(variable('visit_id').absent).toBe(0);
    expect(variable('weight').required).toBe(false);
    expect(variable('visit_id').required).toBe(true);
    // Text codes among numbers: "not applicable" was given 15%, missing was asked for 20% of the rest.
    const score = variable('score');
    expect(score.levels.find((level) => level.value === '.n')).toMatchObject({ kind: 'structural', label: 'Not applicable (skipped by design)' });
    expect(score.levels.find((level) => level.value === '.m')).toMatchObject({ kind: 'missing', label: 'Missing' });
    expect(Math.abs(score.kinds.structural / 1000 - 0.15)).toBeLessThan(shareTolerance(0.15, 1000));
    expect(score.missing!.specified).toBe(0.2);
    expect(Math.abs(score.missing!.simulated - 0.2)).toBeLessThan(shareTolerance(0.2, 850));
    expect(variable('labs.*').isVariable).toBe(false);
    expect(variable('labs').type).toBe('lookup');
    expect(variable('note').kinds.missing).toBeGreaterThan(200);
  });
});

// ---------------------------------------------------------------------------------------------
// The worked example
// ---------------------------------------------------------------------------------------------

describe('the report for the Juniper Ridge specification', () => {
  let report: CheckReport;
  let variable: (path: string) => VariableReport;
  const spec = juniperSpec();

  beforeAll(() => {
    report = check({ schemas: juniperSchemas(), spec, planned: 5000 });
    variable = byPath(report);
  });

  it('is ok, without errors or warnings', () => {
    expect(report.issues.filter((issue) => issue.severity !== 'info')).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.counts.errors).toBe(0);
    expect(report.counts.warnings).toBe(0);
    expect(report.specDescription).toBe(spec.description);
    expect(report.title).toContain('Juniper Ridge');
  });

  it('describes the pilot: 2000 records with the seed of the specification, and a time for the 5000 planned', () => {
    const generation = report.generation!;
    expect(generation.records).toBe(2000);
    expect(generation.seed).toBe(2024);
    expect(generation.attempts).toBe(generation.records + generation.retries);
    expect(generation.deadEnds.reduce((sum, [, times]) => sum + times, 0)).toBeLessThanOrEqual(generation.retries);
    for (const [path] of generation.deadEnds) expect(() => variable(path)).not.toThrow();
    expect(generation.outOfRange).toEqual([]);
    expect(generation.failure).toBeUndefined();
    expect(generation.planned).toBe(5000);
    expect(generation.plannedSeconds).toBeGreaterThan(0);
    expect(generation.plannedSeconds).toBeLessThan(60);
    // Second attempts are rare in the worked example.
    expect(generation.retries / generation.records).toBeLessThan(0.02);
  });

  it('lists the 60 variables of the table and their nested fields, each consistent in itself', () => {
    const top = report.variables.filter((item) => item.isVariable && !/[.[]/.test(item.path));
    expect(top).toHaveLength(60);
    expect(report.counts.variables).toBe(report.variables.length);
    expect(new Set(report.variables.map((item) => item.path)).size).toBe(report.variables.length);
    for (const item of report.variables) expectConsistent(item, 2000);
    for (const path of ['residence.region', 'pregnancies', 'pregnancies[].outcome', 'ancestry_groups[]', 'biomarkers.*']) expect(() => variable(path)).not.toThrow();
  });

  it('marks every variable the specification gives a way of producing', () => {
    const ways = ['probabilities', 'weights', 'values', 'value', 'dist', 'mean', 'median', 'mode', 'bins', 'quantiles', 'cases', 'formula', 'model'];
    for (const [path, entry] of Object.entries(spec.variables ?? {})) {
      const item = variable(path);
      if (ways.some((key) => key in entry)) {
        expect(item.how, path).not.toBe('schema');
        expect(item.specified.join(' ').length, path).toBeGreaterThan(0);
      }
      if ('count' in entry) expect(item.countSpecified, path).toBeTypeOf('string');
      if ('formula' in entry) expect(item.how, path).toBe('formula');
      if ('model' in entry) expect(item.how, path).toBe('model');
    }
    for (const path of Object.keys(spec.missing?.variables ?? {})) expect(variable(path).missingSpecified, path).toBeTypeOf('string');
    for (const block of spec.correlations ?? []) for (const [a, b] of block.pairs ?? []) for (const path of [a, b]) expect(variable(path).correlated, path).toBeDefined();
  });

  it('counts the variables the specification mentions', () => {
    const mentioned = new Set([...Object.keys(spec.variables ?? {}), ...Object.keys(spec.missing?.variables ?? {})]);
    for (const block of spec.correlations ?? []) for (const [a, b] of block.pairs ?? []) mentioned.add(a).add(b);
    expect(report.counts.specified).toBe(mentioned.size);
  });

  it('simulated the specified probabilities, among the records each question applies to', () => {
    let levels = 0;
    for (const item of report.variables) {
      expectLevelsNearSpecified(item);
      levels += item.levels.filter((level) => level.specified !== undefined).length;
    }
    expect(levels).toBeGreaterThan(40);
    // A question behind a skip rule: the shares asked are those among the people it was put to.
    const status = variable('smoking_status');
    expect(status.kinds.structural).toBeGreaterThan(900);
    const current = status.levels.find((level) => level.specified === 0.35)!;
    expect(current.expected!).toBeLessThan(0.2);
    expect(current.simulated!).toBeGreaterThan(0.3);
  });

  it('simulated the specified means, after the cut to the range of the schema', () => {
    let compared = 0;
    for (const item of report.variables) {
      const numeric = item.numeric;
      if (!numeric?.specified || numeric.n < 30) continue;
      compared++;
      const tolerance = (5 * numeric.specified.sd) / Math.sqrt(numeric.n) + 1e-6;
      expect(Math.abs(numeric.mean - numeric.specified.mean), `${item.path}: asked ${numeric.specified.mean}, simulated ${numeric.mean} (n ${numeric.n})`).toBeLessThan(tolerance);
    }
    expect(compared).toBeGreaterThanOrEqual(8);
    // Given as mean 56, sd 11; the schema allows 30 to 79.
    const age = variable('age_at_enrolment').numeric!;
    expect(age.min).toBeGreaterThanOrEqual(30);
    expect(age.max).toBeLessThanOrEqual(79);
    expect(age.specified!.coverage).toBeLessThan(1);
  });

  it('reports the 45 rules of the schema with application rates between 0 and 1', () => {
    expect(report.rules).toHaveLength(45);
    const paths = new Set(report.variables.map((item) => item.path));
    for (const rule of report.rules) {
      expect(rule.applies >= 0 && rule.applies <= 1, rule.comment).toBe(true);
      expect(rule.n).toBeGreaterThan(0);
      expect(rule.gates.length).toBeGreaterThan(0);
      expect(rule.targets.length).toBeGreaterThan(0);
      for (const path of [...rule.gates, ...rule.targets]) expect(paths.has(path), path).toBe(true);
      if (rule.record !== '') expect(paths.has(rule.record), rule.record).toBe(true);
      expect(rule.n).toBe(rule.record === '' ? 2000 : variable(rule.record).n);
    }
    // A skip pattern and its counterpart split the records between them.
    const pregnancy = report.rules.filter((rule) => rule.record === 'pregnancies[]');
    expect(pregnancy).toHaveLength(2);
    expect(pregnancy[0]!.applies + pregnancy[1]!.applies).toBeCloseTo(1, 10);
  });

  it('reports both correlations asked for, near what was asked', () => {
    expect(report.correlations.map((item) => [item.a, item.b, item.method, item.specified])).toEqual([
      ['fruit_veg_servings_per_day', 'moderate_activity_minutes_per_week', 'spearman', 0.25],
      ['red_meat_servings_per_week', 'fruit_veg_servings_per_day', 'spearman', -0.2],
    ]);
    for (const item of report.correlations) {
      expect(item.n).toBe(2000);
      expect(Math.abs(item.simulated - item.specified), `${item.a} ~ ${item.b}`).toBeLessThan(0.08);
    }
  });

  it('shows the figures models were fitted to next to what came out', () => {
    const fitted = report.variables.filter((item) => item.calibrated);
    // The models the specification gives an overall figure to ("prevalence").
    const asked = Object.entries(spec.variables ?? {}).flatMap(([path, entry]) => {
      const prevalence = (entry.model as { prevalence?: unknown } | undefined)?.prevalence;
      return typeof prevalence === 'number' ? [{ path, prevalence }] : [];
    });
    expect(asked.length).toBeGreaterThan(0);
    expect(fitted.map((item) => item.path).sort()).toEqual(asked.map((item) => item.path).sort());
    for (const item of fitted) expect(Math.abs(item.calibrated!.simulated - item.calibrated!.target), item.path).toBeLessThan(shareTolerance(item.calibrated!.target, 2000));
    for (const { path, prevalence } of asked) expect(variable(path).calibrated!.target, path).toBe(prevalence);
    // A plain rate of missing values, next to what came out.
    const rate = spec.missing!.variables!.resting_pulse_bpm;
    expect(typeof rate).toBe('number');
    expect(variable('resting_pulse_bpm').missing).toMatchObject({ specified: rate });
    expect(Math.abs(variable('resting_pulse_bpm').missing!.simulated - (rate as number))).toBeLessThan(shareTolerance(rate as number, 2000));
  });

  it('prints the order of drawing: every variable once, and the latent ones', () => {
    const top = report.variables.filter((item) => item.isVariable && !/[.[]/.test(item.path)).map((item) => item.path);
    expect(report.order.map((name) => name.replace(/^\((.*)\)$/, '$1')).sort()).toEqual([...top, ...Object.keys(spec.latent ?? {})].sort());
    const at = (name: string): number => report.order.indexOf(name);
    expect(at('ever_smoked')).toBeLessThan(at('smoking_status'));
    expect(at('weight_kg')).toBeLessThan(at('bmi'));
    expect(at('height_cm')).toBeLessThan(at('bmi'));
  });

  it('keeps sample records that are valid against the schema', () => {
    expect(report.sample).toHaveLength(5);
    expect(juniperValidator()(report.sample)).toEqual({ valid: true, errors: '' });
  });
});
