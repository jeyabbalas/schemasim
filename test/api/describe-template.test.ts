/**
 * `describe` — "every variable with the name a specification uses for it, its levels with what
 * each code was taken to mean, its ranges, and the rules that link variables" — and
 * `specTemplate` — "one entry per variable that spells out what the simulator would do anyway,
 * ready to be edited".
 *
 * The description is compared with simulated records (what paths exist in the data?) and with
 * the schemas as written here; the template is checked, simulated, validated with Ajv, and
 * held against the published JSON Schema of the specification format.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { beforeAll, describe as suite, expect, it } from 'vitest';
import {
  SPEC_SCHEMA_URL,
  SchemaSimError,
  check,
  createSimulator,
  describe,
  describeSimulator,
  renderDescriptionText,
  simulate,
  specTemplate,
  type Json,
  type JsonObject,
  type SchemaDescription,
  type SchemaDocument,
  type SimulationSpec,
  type VariableDescription,
} from '../../src/index.js';
import {
  COHORT_SCHEMA,
  COHORT_SPEC,
  REPOSITORY,
  SCALARS_SCHEMA,
  SHAPES_SCHEMA,
  VISITS_SCHEMA,
  VISITS_SPEC,
  ajvValidator,
  documents,
  juniperSchemas,
  juniperSpec,
  juniperValidator,
  thrownBy,
  type Verdict,
} from './helpers.js';

const VALID: Verdict = { valid: true, errors: '' };

function nameOf(error: unknown): string {
  if (error === undefined) return 'nothing thrown';
  if (error instanceof SchemaSimError) return `SchemaSimError[${error.code}]`;
  return error instanceof Error ? `${error.constructor.name}: ${error.message.split('\n')[0]}` : String(error);
}

/**
 * The paths of everything found in simulated records, spelt as the documentation spells them:
 * `group.field`, `list[]`, `list[].field`. A lookup's keys cannot be told from a group's fields
 * in the data, so both come out as `parent.key`.
 */
function pathsIn(records: readonly JsonObject[]): Set<string> {
  const paths = new Set<string>();
  const visit = (value: Json | undefined, path: string): void => {
    if (Array.isArray(value)) {
      if (value.length > 0) paths.add(`${path}[]`);
      for (const item of value) visit(item, `${path}[]`);
    } else if (value !== null && typeof value === 'object') {
      for (const key of Object.keys(value)) {
        const child = path === '' ? key : `${path}.${key}`;
        paths.add(child);
        visit(value[key], child);
      }
    }
  };
  for (const record of records) visit(record, '');
  return paths;
}

/** Is a path seen in the data covered by the description (literally, or as a value of a lookup)? */
function covers(description: SchemaDescription, path: string): boolean {
  const listed = new Set(description.variables.map((variable) => variable.path));
  if (listed.has(path)) return true;
  // `biomarkers.JRL012` is a value of the lookup `biomarkers.*`; so is what lies below it.
  const parts = path.split('.');
  for (let i = parts.length - 1; i > 0; i--) {
    const tail = parts.slice(i).join('.');
    const rest = tail.includes('[]') ? tail.slice(tail.indexOf('[]')) : '';
    if (listed.has(`${parts.slice(0, i).join('.')}.*${rest}`)) return true;
  }
  return false;
}

const byPath = (description: SchemaDescription): ((path: string) => VariableDescription) => {
  const map = new Map(description.variables.map((variable) => [variable.path, variable]));
  return (path) => {
    const variable = map.get(path);
    if (!variable) throw new Error(`no variable ${path} among ${[...map.keys()].join(', ')}`);
    return variable;
  };
};

// ---------------------------------------------------------------------------------------------
// describe
// ---------------------------------------------------------------------------------------------

suite('describe() of an inline schema with nested values', () => {
  const description = describe({ schemas: documents(VISITS_SCHEMA, 'visits.schema.json') });
  const variable = byPath(description);

  it('carries the titles, the index schema that was read and the rows allowed', () => {
    expect(description.title).toBe('Clinic visits');
    expect(description.description).toBe('One row is one visit.');
    expect(description.root).toContain('visits.schema.json');
    expect(description.rows).toEqual({ min: 0, max: null, unique: false });
    expect(description.rules).toEqual([]);
    expect(description.warnings).toEqual([]);
  });

  it('lists every variable under the name a specification uses, nested ones included', () => {
    expect(description.variables.map((item) => item.path)).toEqual([
      'visit_id',
      'score',
      'tags',
      'tags[]',
      'readings',
      'readings[]',
      'readings[].n',
      'readings[].value',
      'readings[].codes',
      'readings[].codes[]',
      'address',
      'address.city',
      'address.zip',
      'labs',
      'labs.*',
      'note',
      'weight',
      'smoker',
      'nickname',
    ]);
  });

  it('says what kind of variable each is', () => {
    expect(Object.fromEntries(description.variables.map((item) => [item.path, item.type]))).toEqual({
      visit_id: 'text',
      score: 'number',
      tags: 'list',
      'tags[]': 'categorical',
      readings: 'list',
      'readings[]': 'group',
      'readings[].n': 'number',
      'readings[].value': 'number',
      'readings[].codes': 'list',
      'readings[].codes[]': 'number',
      address: 'group',
      'address.city': 'categorical',
      'address.zip': 'text',
      labs: 'lookup',
      'labs.*': 'number',
      note: 'text',
      weight: 'number',
      smoker: 'boolean',
      nickname: 'text',
    });
  });

  it('tells properties from the elements of a list and the values of a lookup, and gives the nesting depth', () => {
    expect(description.variables.filter((item) => !item.isVariable).map((item) => item.path)).toEqual(['tags[]', 'readings[]', 'readings[].codes[]', 'labs.*']);
    expect(Object.fromEntries(description.variables.map((item) => [item.path, item.depth]))).toMatchObject({
      visit_id: 0,
      tags: 0,
      'tags[]': 1,
      'readings[]': 1,
      'readings[].n': 2,
      'readings[].codes': 2,
      'readings[].codes[]': 3,
      address: 0,
      'address.city': 1,
      'labs.*': 1,
    });
  });

  it('says which properties are required', () => {
    const required = description.variables.filter((item) => item.isVariable && item.required).map((item) => item.path);
    expect(required).toEqual(['visit_id', 'score', 'tags', 'readings', 'readings[].n', 'readings[].value', 'address.city']);
  });

  it('gives the levels with what each code was taken to mean, and why', () => {
    expect(variable('score').levels).toEqual([
      { value: '.m', label: 'Missing', kind: 'missing', because: 'annotation' },
      { value: '.n', label: 'Not applicable (skipped by design)', kind: 'structural', because: 'annotation' },
    ]);
    expect(variable('address.city').levels.map((level) => [level.value, level.kind])).toEqual([
      ['Ashby', 'value'],
      ['Brill', 'value'],
      ['Corfe', 'value'],
    ]);
    expect(variable('smoker').levels.map((level) => level.value)).toEqual([false, true]);
    // A null the schema allows is a way of being missing.
    expect(variable('note').levels).toEqual([{ value: null, kind: 'missing', because: 'null' }]);
  });

  it('gives the ranges, lists, lookups, units and roles', () => {
    expect(variable('score').ranges).toEqual([{ min: 0, max: 10, integers: true, kind: 'value' }]);
    expect(variable('weight').ranges).toEqual([{ min: 30, max: 200, integers: false, kind: 'value' }]);
    expect(variable('weight').unit).toBe('kg');
    expect(variable('visit_id').role).toBe('primary key');
    expect(variable('visit_id').title).toBe('Visit identifier');
    expect(variable('tags').list).toEqual({ min: 0, max: 3, unique: true });
    expect(variable('readings').list).toEqual({ min: 0, max: 4, unique: false });
    expect(variable('labs').lookup).toMatchObject({ min: 0, max: 3 });
    expect(variable('labs').lookup!.keys).toContain('^L[0-9]{2}$');
    expect(variable('visit_id').text.join(' ')).toContain('^V[0-9]{4}$');
    for (const item of description.variables) expect(item.byDefault.length, item.path).toBeGreaterThan(0);
  });

  it('reclassifies codes as the "kinds" of a specification says, and uses nothing else of it', () => {
    const reclassified = describe({ schemas: documents(VISITS_SCHEMA, 'visits.schema.json'), spec: { kinds: { score: { '.n': 'missing' } } } });
    expect(byPath(reclassified)('score').levels.find((level) => level.value === '.n')).toMatchObject({ kind: 'missing', because: 'spec' });
    expect(byPath(reclassified)('score').levels.find((level) => level.value === '.m')).toMatchObject({ kind: 'missing', because: 'annotation' });
    // "nothing else of it is used, and its errors do not matter here"
    const faulty = { ...VISITS_SPEC, variabels: 1, variables: { nope: { mean: 1 }, score: { probabilities: { nope: 2 } } }, records: -1 } as unknown as SimulationSpec;
    expect(describe({ schemas: documents(VISITS_SCHEMA, 'visits.schema.json'), spec: faulty })).toEqual(description);
    expect(describe({ schemas: documents(VISITS_SCHEMA, 'visits.schema.json'), spec: VISITS_SPEC })).toEqual(description);
  });

  it('is the description of a simulator that was built', () => {
    expect(describeSimulator(createSimulator({ schemas: documents(VISITS_SCHEMA, 'visits.schema.json') }))).toEqual(description);
  });

  it('is plain data: it survives JSON unchanged', () => {
    expect(JSON.parse(JSON.stringify(description))).toEqual(description);
  });

  it('renders as text: every path with its kind, levels with what they mean, ranges and defaults', () => {
    const text = renderDescriptionText(description);
    const lines = text.split('\n');
    expect(lines[0]).toBe('Clinic visits');
    expect(text).toMatch(/10 variables \(19 counting the fields of nested values\)/);
    for (const item of description.variables) {
      const line = lines.find((candidate) => candidate.trimStart().startsWith(`${item.path}  `));
      expect(line, item.path).toBeDefined();
      expect(line, item.path).toContain(item.type);
      if (item.title) expect(line, item.path).toContain(item.title);
      // Nested values are indented below what holds them.
      expect(line!.length - line!.trimStart().length, item.path).toBe(2 * item.depth);
    }
    expect(text).toMatch(/"\.n".*Not applicable \(skipped by design\).*not applicable/);
    expect(text).toMatch(/"\.m".*Missing.*missing/);
    expect(text).toContain('primary key');
    expect(text).toContain('optional');
    expect(text).toContain('0 to 10');
  });
});

suite('describe() of the Juniper Ridge example', () => {
  let description: SchemaDescription;
  let variable: (path: string) => VariableDescription;
  let records: JsonObject[];

  beforeAll(() => {
    description = describe({ schemas: juniperSchemas() });
    variable = byPath(description);
    records = simulate({ schemas: juniperSchemas(), spec: juniperSpec(), records: 400, seed: 3 });
  });

  it('reads the index schema and its table', () => {
    expect(description.root).toContain('baseline/baseline.schema.json');
    expect(description.title).toContain('Juniper Ridge');
    expect(description.rows).toEqual({ min: 1, max: null, unique: true });
    expect(description.warnings).toEqual([]);
  });

  it('lists the 60 variables of the table in the order of the columns', () => {
    const top = description.variables.filter((item) => item.depth === 0);
    expect(top).toHaveLength(60);
    expect(top.map((item) => item.path)).toEqual(
      createSimulator({ schemas: juniperSchemas() })
        .columns()
        .map((column) => column.name),
    );
    expect(top.every((item) => item.isVariable && item.required)).toBe(true);
    expect(new Set(description.variables.map((item) => item.path)).size).toBe(description.variables.length);
  });

  it('names nested values the way the documentation says', () => {
    // docs/specification.md, "Naming variables and levels"
    expect(variable('residence.region')).toMatchObject({ depth: 1, isVariable: true });
    expect(variable('pregnancies')).toMatchObject({ type: 'list', depth: 0 });
    expect(variable('pregnancies[].outcome')).toMatchObject({ depth: 2, isVariable: true, type: 'categorical' });
    expect(variable('ancestry_groups[]')).toMatchObject({ depth: 1, isVariable: false });
    expect(variable('biomarkers')).toMatchObject({ type: 'lookup' });
    expect(variable('biomarkers.*')).toMatchObject({ depth: 1, isVariable: false, type: 'number' });
    expect(variable('followup_visits[].visit_date').type).toBe('date');
    expect(variable('participant_id')).toMatchObject({ type: 'text', role: 'primary key' });
  });

  it('covers everything found in simulated records, and lists nothing that the data never show', () => {
    const seen = pathsIn(records);
    expect([...seen].filter((path) => !covers(description, path))).toEqual([]);
    // Conversely: a listed path that is not a lookup value occurs in 400 records.
    const unseen = description.variables.map((item) => item.path).filter((path) => !path.includes('.*') && !seen.has(path));
    expect(unseen).toEqual([]);
    expect([...seen].some((path) => /^biomarkers\.JRL[0-9]{3}$/.test(path))).toBe(true);
  });

  it('takes every special code for what its label says', () => {
    let structural = 0;
    let missing = 0;
    for (const item of description.variables) {
      for (const level of item.levels) {
        expect(['value', 'structural', 'missing'], item.path).toContain(level.kind);
        expect(level.because.length, item.path).toBeGreaterThan(0);
        if (level.label?.startsWith('Not applicable')) {
          expect(level.kind, `${item.path} ${String(level.value)}`).toBe('structural');
          structural++;
        }
        if (level.label !== undefined && /^(Refused|Don't know|Unknown|Not available|Missing)/.test(level.label)) {
          expect(level.kind, `${item.path} ${String(level.value)}`).toBe('missing');
          missing++;
        }
      }
      for (const range of item.ranges) expect(range.kind, item.path).toBe('value');
    }
    expect(structural).toBeGreaterThan(15);
    expect(missing).toBeGreaterThan(15);
    expect(variable('smoking_status').levels.map((level) => [level.value, level.kind])).toEqual([
      [1, 'value'],
      [2, 'value'],
      [-666, 'structural'],
      [-999, 'missing'],
    ]);
    // The one variable that may be null.
    expect(variable('resting_pulse_bpm').levels.find((level) => level.value === null)).toMatchObject({ kind: 'missing' });
  });

  it('lists the 45 rules with the variables they read and decide', () => {
    expect(description.rules).toHaveLength(45);
    const paths = new Set(description.variables.map((item) => item.path));
    for (const rule of description.rules) {
      expect(rule.when.length, rule.comment).toBeGreaterThan(0);
      expect(rule.decides.length, rule.comment).toBeGreaterThan(0);
      for (const path of [...rule.when, ...rule.decides]) expect(paths.has(path), path).toBe(true);
      if (rule.record !== '') expect(paths.has(rule.record), rule.record).toBe(true);
      expect(rule.type.length).toBeGreaterThan(0);
    }
    expect(description.rules.filter((rule) => rule.record === 'pregnancies[]')).toHaveLength(2);
    // The rules of the description are those the check report counts.
    const report = check({ schemas: juniperSchemas(), records: 50 });
    expect(report.rules.map((rule) => [rule.record, rule.type, rule.gates, rule.targets])).toEqual(description.rules.map((rule) => [rule.record, rule.type, rule.when, rule.decides]));
    expect(report.variables.map((item) => item.path)).toEqual(description.variables.map((item) => item.path));
  });

  it('reclassifies a code under "kinds" by value or by label', () => {
    const byValue = describe({ schemas: juniperSchemas(), spec: { kinds: { smoking_status: { '-999': 'value' } } } });
    expect(byPath(byValue)('smoking_status').levels.find((level) => level.value === -999)).toMatchObject({ kind: 'value', because: 'spec' });
    const byLabel = describe({ schemas: juniperSchemas(), spec: { kinds: { smoking_status: { refused: 'structural' } } } });
    expect(byPath(byLabel)('smoking_status').levels.find((level) => level.value === -999)).toMatchObject({ kind: 'structural', because: 'spec' });
    expect(variable('smoking_status').levels.find((level) => level.value === -999)).toMatchObject({ kind: 'missing', because: 'annotation' });
  });

  it('renders as text with every path, and survives JSON', () => {
    const text = renderDescriptionText(description);
    const lines = text.split('\n').map((line) => line.trimStart());
    for (const item of description.variables) expect(lines.some((line) => line.startsWith(`${item.path}  `)), item.path).toBe(true);
    expect(text).toMatch(/60 variables/);
    expect(text).toMatch(/45 rules/);
    expect(text).toContain('not applicable');
    expect(JSON.parse(JSON.stringify(description))).toEqual(description);
  });
});

suite('describe() names every variable so that a specification can use the name', () => {
  const FIXTURES: Array<{ name: string; schemas: () => SchemaDocument[] }> = [
    { name: 'visits', schemas: () => documents(VISITS_SCHEMA) },
    { name: 'scalars', schemas: () => documents(SCALARS_SCHEMA) },
    { name: 'shapes', schemas: () => documents(SHAPES_SCHEMA) },
    { name: 'cohort', schemas: () => documents(COHORT_SCHEMA) },
    { name: 'Juniper Ridge', schemas: juniperSchemas },
  ];

  it.each(FIXTURES)('$name: every path is known where a specification names variables', ({ schemas }) => {
    // "path: The name to use in a specification." Where a specification lists variables
    // (`missing.except`), none of the described names may be reported as unknown.
    const description = describe({ schemas: schemas() });
    const unknown: string[] = [];
    for (const item of description.variables) {
      const report = check({ schemas: schemas(), spec: { missing: { rate: 0, except: [item.path] } }, records: 1 });
      if (report.issues.some((issue) => issue.code === 'unknown-variable')) unknown.push(item.path);
    }
    expect(unknown).toEqual([]);
  });

  it('names that are not plain words are quoted, and a specification can use them as given', () => {
    const description = describe({ schemas: documents(SHAPES_SCHEMA) });
    const paths = description.variables.map((item) => item.path);
    expect(paths).toContain('["group \\"or\\" null"].a');
    expect(paths).toContain('grid[][]');
    expect(paths).toContain('lookup_of_lists.*[]');
    expect(paths).toContain('list_of_lookups[].*');
    expect(paths).toContain('deep.l1.l2[].l3[]');
    expect(paths).toContain('ünï');
    expect(paths).toContain('constructor');
    const spec: SimulationSpec = { variables: { '["group \\"or\\" null"].a': { value: 2 }, 'deep.l1.l2[].l3[]': { values: ['zz'] }, 'grid[][]': { value: 7 }, constructor: { value: 1 } } };
    const report = check({ schemas: documents(SHAPES_SCHEMA), spec, records: 50 });
    expect(report.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    const records = simulate({ schemas: documents(SHAPES_SCHEMA), spec, records: 50 });
    for (const record of records) {
      const group = record['group "or" null'] as JsonObject | null;
      if (group !== null) expect(group.a).toBe(2);
      expect((record.grid as number[][]).flat().every((cell) => cell === 7)).toBe(true);
      expect(record.constructor).toBe(1);
    }
  });

  it('gives the positions of a fixed-position list the depth of what is inside a list', () => {
    // "depth: Nesting depth: 0 for a variable of the table."
    const description = describe({ schemas: documents(SHAPES_SCHEMA) });
    const variable = byPath(description);
    expect(variable('pair').depth).toBe(0);
    expect(variable('grid[]').depth).toBe(1);
    expect(description.variables.filter((item) => item.path.startsWith('pair[')).map((item) => [item.path, item.depth])).toEqual(
      description.variables.filter((item) => item.path.startsWith('pair[')).map((item) => [item.path, 1]),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// What describe and specTemplate may throw
// ---------------------------------------------------------------------------------------------

suite('describe() and specTemplate() on input that is wrong', () => {
  const schemas = (): SchemaDocument[] => documents(VISITS_SCHEMA);
  const SPECS: Array<{ name: string; spec: unknown }> = [
    { name: 'a specification that is a list', spec: [] },
    { name: 'a specification that is text', spec: 'x' },
    { name: 'a specification with "kinds" that is a number', spec: { kinds: 5 } },
    { name: 'a specification with "kinds" for an unknown variable', spec: { kinds: { nope: { '1': 'missing' } } } },
    { name: 'a specification with a kind that is null', spec: { kinds: { score: null } } },
    { name: 'a specification with errors everywhere else', spec: { variables: 5, missing: 'x', joint: {}, latent: [], correlations: 1, order: 2, records: 'many', seed: {} } },
    { name: 'a specification that names a table the schema set does not have', spec: { root: 'another table' } },
    // Thrown as a TypeError instead:
    { name: 'a specification that is null', spec: null },
    { name: 'a specification whose "root" is a number', spec: { root: 5 } },
    { name: 'a specification whose "root" is null', spec: { root: null } },
  ];

  it.each(SPECS)('describe() returns or throws a SchemaSimError for $name', ({ spec }) => {
    const error = thrownBy(() => describe({ schemas: schemas(), spec: spec as SimulationSpec }));
    expect(nameOf(error)).toMatch(/^(nothing thrown|SchemaSimError\[(spec|schema)\])$/);
  });

  it.each(SPECS)('specTemplate() returns or throws a SchemaSimError for $name', ({ spec }) => {
    const error = thrownBy(() => specTemplate({ schemas: schemas(), spec: spec as SimulationSpec }));
    expect(nameOf(error)).toMatch(/^(nothing thrown|SchemaSimError\[(spec|schema)\])$/);
  });

  const row = (properties: Record<string, unknown>): SchemaDocument[] => [{ uri: 'a.schema.json', schema: { type: 'array', items: { type: 'object', properties, required: Object.keys(properties) } } }];
  const SCHEMAS: Array<{ name: string; schemas: readonly SchemaDocument[] }> = [
    { name: 'no documents', schemas: [] },
    { name: 'a schema that is not of a table', schemas: [{ uri: 'a.json', schema: { type: 'string' } }] },
    { name: 'a reference that cannot be resolved', schemas: row({ a: { $ref: 'missing.json#/$defs/a' } }) },
    { name: 'a pattern that is not a regular expression', schemas: row({ a: { type: 'string', pattern: '[' } }) },
    // Thrown as a TypeError instead:
    { name: '"oneOf" that holds a number', schemas: row({ a: { oneOf: [1] } }) },
  ];

  it.each(SCHEMAS)('both refuse $name with a SchemaSimError', ({ schemas: unusable }) => {
    expect(nameOf(thrownBy(() => describe({ schemas: unusable })))).toMatch(/^SchemaSimError\[schema\]$/);
    expect(nameOf(thrownBy(() => specTemplate({ schemas: unusable })))).toMatch(/^SchemaSimError\[schema\]$/);
  });
});

// ---------------------------------------------------------------------------------------------
// specTemplate
// ---------------------------------------------------------------------------------------------

/** Every `note` of a template, with the path of the entry it sits in. */
function notesIn(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((item, i) => notesIn(item, `${path}[${i}]`));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => (key === 'note' ? [path] : notesIn(child, path === '' ? key : `${path}.${key}`)));
}

function withoutNotes<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutNotes) as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'note')
      .map(([key, child]) => [key, withoutNotes(child)]),
  ) as T;
}

interface TemplateFixture {
  name: string;
  schemas: () => SchemaDocument[];
  validate: (table: unknown) => Verdict;
  /** Variables whose values are decided by their role: no entry. */
  byRole: string[];
}

const TEMPLATES: TemplateFixture[] = [
  { name: 'Juniper Ridge', schemas: juniperSchemas, validate: juniperValidator(), byRole: ['participant_id', 'pregnancies[].pregnancy_number', 'followup_visits[].visit_number'] },
  { name: 'visits', schemas: () => documents(VISITS_SCHEMA), validate: ajvValidator([VISITS_SCHEMA], VISITS_SCHEMA.$id), byRole: ['visit_id'] },
  { name: 'scalars', schemas: () => documents(SCALARS_SCHEMA), validate: ajvValidator([SCALARS_SCHEMA], SCALARS_SCHEMA.$id), byRole: ['row'] },
  { name: 'shapes', schemas: () => documents(SHAPES_SCHEMA), validate: ajvValidator([SHAPES_SCHEMA], SHAPES_SCHEMA.$id), byRole: ['key'] },
  { name: 'cohort', schemas: () => documents(COHORT_SCHEMA), validate: ajvValidator([COHORT_SCHEMA], COHORT_SCHEMA.$id), byRole: ['id', 'visits[].n'] },
];

/** The published JSON Schema of the specification format, as an editor would apply it. */
function specificationSchema(): (spec: unknown) => Verdict {
  const schema = JSON.parse(readFileSync(join(REPOSITORY, 'schemas', 'spec.schema.json'), 'utf8')) as { $id: string };
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  const validate = ajv.compile(schema);
  return (spec) => {
    const valid = validate(spec);
    return { valid, errors: valid ? '' : JSON.stringify(validate.errors?.slice(0, 4)) };
  };
}

suite.each(TEMPLATES)('specTemplate() for $name', ({ schemas, validate, byRole }) => {
  let template: SimulationSpec;
  let description: SchemaDescription;

  beforeAll(() => {
    template = specTemplate({ schemas: schemas() });
    description = describe({ schemas: schemas() });
  });

  it('is a specification with the documented frame', () => {
    expect((template as { $schema?: string }).$schema).toBe(SPEC_SCHEMA_URL);
    expect(template.records).toBe(1000);
    expect(template.seed).toBe(1);
    expect(template.description).toBeTypeOf('string');
    expect(template.description).toMatch(/check/);
  });

  it('is plain JSON: it serialises and parses back identically', () => {
    const text = JSON.stringify(template, null, 2);
    expect(JSON.parse(text)).toEqual(template);
    expect(JSON.stringify(JSON.parse(text), null, 2)).toBe(text);
    // Nothing that JSON would drop or change.
    const odd: string[] = [];
    const visit = (value: unknown, path: string): void => {
      if (value === undefined || typeof value === 'function' || (typeof value === 'number' && !Number.isFinite(value))) odd.push(path);
      else if (Array.isArray(value)) value.forEach((item, i) => visit(item, `${path}[${i}]`));
      else if (value !== null && typeof value === 'object') for (const [key, child] of Object.entries(value)) visit(child, `${path}.${key}`);
    };
    visit(template, 'template');
    expect(odd).toEqual([]);
  });

  it('is the same every time', () => {
    expect(specTemplate({ schemas: schemas() })).toEqual(template);
  });

  it('has entries only under names the description lists, and none for identifiers and entry numbers', () => {
    const paths = new Set(description.variables.map((item) => item.path));
    const entries = Object.keys(template.variables ?? {});
    expect(entries.filter((path) => !paths.has(path))).toEqual([]);
    expect(entries.filter((path) => byRole.includes(path))).toEqual([]);
    for (const path of byRole) expect(paths.has(path), path).toBe(true);
    // Described order: the template reads like the schema.
    const order = description.variables.map((item) => item.path).filter((path) => entries.includes(path));
    expect(entries).toEqual(order);
  });

  it('has an entry for every coded variable, number, date and list', () => {
    const entries = template.variables ?? {};
    const missing: string[] = [];
    for (const item of description.variables) {
      if (byRole.includes(item.path)) continue;
      const substantive = item.levels.some((level) => level.kind === 'value') || item.ranges.length > 0;
      if ((item.type === 'categorical' || item.type === 'boolean' || item.type === 'number' || item.type === 'date') && substantive && !(item.path in entries)) missing.push(item.path);
      if (item.type === 'list' && item.isVariable && !(item.path in entries)) missing.push(item.path);
    }
    expect(missing).toEqual([]);
    for (const item of description.variables) {
      if (item.type !== 'list' || !item.isVariable) continue;
      // Where a rule gated by another variable decides the list, the default follows the rule
      // record by record, and no fixed "count" says the same: the entry states it in words.
      const ruled = description.rules.some((rule) => rule.decides.includes(item.path) && rule.when.some((gate) => gate !== item.path));
      if (ruled) {
        expect(entries[item.path]!.count, item.path).toBeUndefined();
        expect(entries[item.path]!.note, item.path).toMatch(/number of entries.*"count"/);
      } else expect(entries[item.path]!.count, item.path).toBeDefined();
    }
  });

  it('passes check without errors or warnings', () => {
    const report = check({ schemas: schemas(), spec: template, records: 300 });
    expect(report.issues.filter((issue) => issue.severity !== 'info')).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.counts.errors).toBe(0);
  });

  it('simulates valid data', () => {
    const records = simulate({ schemas: schemas(), spec: template, records: 300 });
    expect(records).toHaveLength(300);
    expect(validate(records)).toEqual(VALID);
  });

  it('is accepted by the published JSON Schema of the specification format', () => {
    // "$schema … lets editors such as VS Code complete keys and flag mistakes as you type":
    // the file `schemasim init` writes must not be flagged.
    expect(specificationSchema()(template)).toEqual(VALID);
  });

  it('loses its notes and its description when bare, and nothing else', () => {
    const bare = specTemplate({ schemas: schemas(), bare: true });
    expect(notesIn(bare)).toEqual([]);
    expect(bare.description).toBeUndefined();
    expect('description' in bare).toBe(false);
    const { description: _description, ...rest } = template;
    expect(bare).toEqual(withoutNotes(rest));
    expect(check({ schemas: schemas(), spec: bare, records: 100 }).ok).toBe(true);
    expect(specificationSchema()(bare)).toEqual(VALID);
  });

  it('takes the number of records and the address of the schema', () => {
    const sized = specTemplate({ schemas: schemas(), records: 250, schemaUrl: './spec.schema.json' });
    expect(sized.records).toBe(250);
    expect((sized as { $schema?: string }).$schema).toBe('./spec.schema.json');
    expect({ ...sized, records: 1000, $schema: SPEC_SCHEMA_URL }).toEqual(template);
    // With the records of the template, a simulation has that many.
    expect(simulate({ schemas: schemas(), spec: sized })).toHaveLength(250);
  });
});

suite('specTemplate() states the defaults', () => {
  it('has notes that say which code is which', () => {
    const template = specTemplate({ schemas: documents(COHORT_SCHEMA) });
    expect(notesIn(template).length).toBeGreaterThan(3);
    const notes = JSON.stringify(Object.fromEntries(Object.entries(template.variables ?? {}).map(([path, entry]) => [path, entry.note])));
    // The levels of a coded variable and the missing codes, with their labels.
    expect(template.variables!.sex!.note).toMatch(/1 = Male/);
    expect(template.variables!.sex!.note).toMatch(/2 = Female/);
    expect(template.variables!.smoker!.note).toMatch(/-9 = Unknown/);
    expect(template.variables!.bmi!.note).toMatch(/-9 = Missing/);
    expect(notes).toMatch(/missing/i);
    // Nothing is missing unless asked for, and the template says so.
    expect(template.missing).toEqual({ rate: 0 });
  });

  it('has notes on what each code means, the "not applicable" codes included', () => {
    // schemasim init --help: "with notes on what each code means".
    const template = specTemplate({ schemas: documents(COHORT_SCHEMA) });
    expect(template.variables!.cigarettes!.note).toMatch(/-6/);
    expect(template.variables!.cigarettes!.note).toMatch(/not applicable/i);
  });

  it('spells out equal probabilities that add up to one, for the substantive levels only', () => {
    const template = specTemplate({ schemas: documents(COHORT_SCHEMA), bare: true });
    expect(template.variables!.sex).toEqual({ probabilities: { '1': 0.5, '2': 0.5 } });
    const smoker = template.variables!.smoker!.probabilities as Record<string, number>;
    expect(Object.values(smoker).reduce((sum, p) => sum + p, 0)).toBeCloseTo(1, 10);
    // "No" and "Yes"; the code for "unknown" gets nothing by default.
    expect(Object.keys(smoker)).toEqual(['0', '1']);
    const thirds = specTemplate({ schemas: documents(VISITS_SCHEMA), bare: true }).variables!['tags[]']!.probabilities as Record<string, number>;
    expect(Object.values(thirds).reduce((sum, p) => sum + p, 0)).toBeCloseTo(1, 12);
  });

  it.each([
    { name: 'cohort', schemas: () => documents(COHORT_SCHEMA) },
    { name: 'scalars', schemas: () => documents(SCALARS_SCHEMA) },
    { name: 'Juniper Ridge', schemas: juniperSchemas },
  ])('changes nothing about the simulation of $name: the same shares and means as without a specification', ({ schemas }) => {
    // "one entry per variable that spells out what the simulator would do anyway"
    const plain = check({ schemas: schemas(), records: 4000, seed: 5 });
    const stated = check({ schemas: schemas(), spec: specTemplate({ schemas: schemas() }), records: 4000, seed: 6 });
    expect(stated.ok).toBe(true);
    const other = new Map(stated.variables.map((item) => [item.path, item]));
    const differences: string[] = [];
    const text = (x: number, isDate: boolean): string => (isDate ? new Date(Math.round(x) * 86_400_000).toISOString().slice(0, 10) : String(Number(x.toPrecision(4))));
    for (const item of plain.variables) {
      const twin = other.get(item.path)!;
      if (Math.abs(twin.kinds.missing / Math.max(twin.n, 1) - item.kinds.missing / Math.max(item.n, 1)) > 0.03) differences.push(`${item.path}: missing ${item.kinds.missing} of ${item.n}, with the template ${twin.kinds.missing} of ${twin.n}`);
      if (Math.abs(twin.kinds.structural / Math.max(twin.n, 1) - item.kinds.structural / Math.max(item.n, 1)) > 0.05) differences.push(`${item.path}: not applicable ${item.kinds.structural} of ${item.n}, with the template ${twin.kinds.structural} of ${twin.n}`);
      for (const level of item.levels) {
        const same = twin.levels.find((candidate) => candidate.value === level.value);
        if (!same || Math.abs(same.share - level.share) > 0.05) differences.push(`${item.path} = ${JSON.stringify(level.value)}: share ${level.share.toFixed(3)}, with the template ${same?.share.toFixed(3)}`);
      }
      if (item.numeric && twin.numeric && item.numeric.n > 200 && twin.numeric.n > 200) {
        const spread = Math.max(item.numeric.sd, 1e-9);
        if (Math.abs(twin.numeric.mean - item.numeric.mean) / spread > 0.2 || Math.abs(twin.numeric.sd - item.numeric.sd) / spread > 0.2) {
          const isDate = item.numeric.isDate;
          differences.push(
            `${item.path}: ${text(item.numeric.min, isDate)} to ${text(item.numeric.max, isDate)} (mean ${text(item.numeric.mean, isDate)}), with the template ${text(twin.numeric.min, isDate)} to ${text(twin.numeric.max, isDate)} (mean ${text(twin.numeric.mean, isDate)})`,
          );
        }
      }
      if (item.length && twin.length && Math.abs(twin.length.mean - item.length.mean) > 0.25) differences.push(`${item.path}: ${item.length.mean.toFixed(2)} entries on average, with the template ${twin.length.mean.toFixed(2)}`);
    }
    expect(differences).toEqual([]);
  });

  it('can be simulated as it is, also for a table that allows few rows', () => {
    // At most ten rows: the template asks for ten.
    const capped: SchemaDocument[] = [{ uri: 'a.schema.json', schema: { type: 'array', maxItems: 10, items: { type: 'object', properties: { v: { enum: ['a', 'b'] } }, required: ['v'] } } }];
    expect(specTemplate({ schemas: capped }).records).toBe(10);
    expect(simulate({ schemas: capped, spec: specTemplate({ schemas: capped }) })).toHaveLength(10);
    // Seven possible identifiers: the template must not ask for a thousand records.
    const identified: SchemaDocument[] = [
      { uri: 'a.schema.json', schema: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer', minimum: 1, maximum: 7, 'x-role': 'primary key' }, v: { enum: ['a', 'b'] } }, required: ['id', 'v'] } } },
    ];
    const template = specTemplate({ schemas: identified });
    expect(nameOf(thrownBy(() => simulate({ schemas: identified, spec: template })))).toBe('nothing thrown');
  });
});

suite('the published JSON Schema of the specification format', () => {
  const accepts = specificationSchema();

  it('has the address the templates point to', () => {
    const schema = JSON.parse(readFileSync(join(REPOSITORY, 'schemas', 'spec.schema.json'), 'utf8')) as { $id: string };
    expect(schema.$id).toBe(SPEC_SCHEMA_URL);
  });

  it('accepts the specifications that check accepts', () => {
    expect(accepts(juniperSpec())).toEqual(VALID);
    expect(accepts(COHORT_SPEC)).toEqual(VALID);
    expect(accepts(VISITS_SPEC)).toEqual(VALID);
    expect(accepts({})).toEqual(VALID);
  });

  it('flags a misspelt key, as check does', () => {
    expect(accepts({ variabels: {} }).valid).toBe(false);
    expect(accepts({ variables: { age: { meen: 5 } } }).valid).toBe(false);
    expect(accepts({ records: 'many' }).valid).toBe(false);
  });
});
