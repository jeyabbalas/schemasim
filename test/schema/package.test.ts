/**
 * Sorting what a folder holds. People hand over the whole output of schemify, a repository or
 * a workspace, and only some of its JSON files are schemas: the rest is toy data, ledgers,
 * project state. Nothing of it may be taken for a schema, and nothing of it may stop the
 * schemas from being read.
 */

import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  SchemaSet,
  SchemaSimError,
  createSimulator,
  describe as describeSchema,
  looksLikeSchema,
  looksLikeSpec,
  readSchemaPackage,
  simulate,
  specTemplate,
  withoutSharedFolders,
  type JsonObject,
  type PackageFile,
  type SchemaDocument,
} from '../../src/index.js';
import { notSchemaBecause } from '../../src/schema/package.js';
import { MARLOW_BASE, MARLOW_SPEC, asChosenFolder, marlowSchemas, schemifyOutput } from '../api/schemify-output.js';

const DRAFT = 'https://json-schema.org/draft/2020-12/schema';

/** The schema files alone, the way they would be handed over by somebody who picked them out. */
function schemasOnly(tables: Parameters<typeof marlowSchemas>[0] = ['baseline']): SchemaDocument[] {
  return Object.entries(marlowSchemas(tables)).map(([uri, schema]) => ({ uri, schema }));
}

/** Records that an independent validator accepts against the table schema. */
function expectValid(documents: readonly SchemaDocument[], root: string, records: unknown): void {
  const ajv = new Ajv2020({ strict: false });
  for (const document of documents) ajv.addSchema(document.schema as JsonObject);
  const validate = ajv.getSchema(root)!;
  expect(validate, root).toBeDefined();
  validate(records);
  expect(validate.errors ?? []).toEqual([]);
}

describe('looksLikeSchema()', () => {
  it.each<[string, unknown]>([
    ['a table that names its dialect', { $schema: DRAFT, type: 'array', items: {} }],
    ['a dialect and nothing else', { $schema: 'http://json-schema.org/draft-07/schema#' }],
    ['properties', { type: 'object', properties: { age: { type: 'integer' } } }],
    ['properties that only carry annotations', { properties: { age: { title: 'Age', description: 'In years.' } } }],
    ['shared definitions', { $defs: { yes: { const: 1 } } }],
    ['draft-07 definitions', { definitions: { yes: { const: 1 } } }],
    ['a list of codes', { title: 'Yes or no', enum: [0, 1] }],
    ['a type with a range', { type: 'integer', minimum: 0, maximum: 9 }],
    ['several types', { type: ['string', 'null'] }],
    ['a bare reference', { $ref: 'common/defs.json#/$defs/yes' }],
    ['branches', { oneOf: [{ const: 0 }, { const: 1 }] }],
    ['a rule', { if: { properties: { a: { const: 1 } } }, then: { required: ['b'] } }],
    ['items that accept anything', { items: {} }],
    ['items as a draft-07 tuple', { items: [{ type: 'string' }, { type: 'integer' }] }],
    ['items with an extension keyword only', { items: { 'x-unit': 'kg' } }],
  ])('a schema: %s', (_name, value) => {
    expect(notSchemaBecause(value)).toBeUndefined();
    expect(looksLikeSchema(value)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['a list of records', [{ id: 'A', age: 51 }]],
    ['an empty list', []],
    ['a number', 12],
    ['text', 'type: array'],
    ['null', null],
    ['true', true],
    ['nothing', undefined],
    ['an empty object', {}],
    ['a title and nothing that describes values', { $id: 'https://example.org/x', title: 'A page', description: 'Words.' }],
    ['settings', { name: 'study', version: 3, private: true }],
    ['a ledger of deliberate errors', { $comment: 'ground truth', rowIndexBase: 0, violations: [{ row: 0, column: 'age' }] }],
    ['an inbox whose items are answers', { inbox: 1, items: [{ kind: 'answer', answer: 'yes' }] }],
    ['an inbox with no items yet', { inbox: 1, items: [] }],
    ['items that are plain values', { items: [1, 2, 3] }],
    ['items that is an object of data', { items: { first: 1, second: 2 } }],
    ['a package manifest of Node.js', { name: 'pkg', type: 'module', dependencies: {} }],
    ['a GeoJSON feature', { type: 'Feature', properties: { name: 'Marlow Vale' }, geometry: null }],
    ['a codebook in another format', { properties: { age: 'Age in years', sex: 'Sex at birth' } }],
    ['project state that uses the words of JSON Schema', { type: 'study', required: true, tables: [] }],
    ['a rule set in another format', { if: 'age > 18', then: 'adult' }],
    ['a list of codes that is not a list', { enum: { yes: 1, no: 0 } }],
    ['another format that names its own schema', { $schema: 'https://vega.github.io/schema/vega-lite/v5.json', mark: 'bar', data: { values: [] } }],
  ])('not a schema: %s', (_name, value) => {
    expect(looksLikeSchema(value)).toBe(false);
    // The reason is given in words, for the person who expected the file to be read.
    expect(notSchemaBecause(value)).toMatch(/^its? /);
  });

  it('says what is wrong with a file that almost is one', () => {
    expect(notSchemaBecause([1, 2])).toMatch(/list/);
    expect(notSchemaBecause({ type: 'module' })).toContain('"type"');
    expect(notSchemaBecause({ items: [{ id: 1 }] })).toContain('"items"');
    expect(notSchemaBecause({ note: 'x' })).toMatch(/no keyword/);
  });

  it('takes the word of a file that names a JSON Schema dialect, whatever else it holds', () => {
    expect(looksLikeSchema({ $schema: DRAFT, type: 'Array' })).toBe(true);
    expect(looksLikeSchema({ $schema: 'https://json-schema.org/draft/2019-09/schema', title: 'Anything' })).toBe(true);
  });

  it('does not take a specification for a schema, and knows one when it sees one', () => {
    expect(looksLikeSchema(MARLOW_SPEC)).toBe(false);
    expect(notSchemaBecause(MARLOW_SPEC)).toMatch(/specification/);
    expect(looksLikeSpec(MARLOW_SPEC)).toBe(true);
    // Without the pointer to its format: the parts of a specification, and nothing else.
    expect(looksLikeSpec({ records: 100, variables: { age: { mean: 50, sd: 9 } } })).toBe(true);
    expect(looksLikeSpec({ missing: { rate: 0.05 } })).toBe(true);
    expect(looksLikeSpec({ correlations: [{ pairs: [['height', 'weight', 0.45]] }] })).toBe(true);
    expect(looksLikeSpec({ joint: [{ variables: ['sex', 'smoker'], rows: [[1, 1, 0.2], [1, 2, 0.8]] }] })).toBe(true);
    expect(looksLikeSpec({ latent: { frailty: { dist: 'normal', mean: 0, sd: 1 } } })).toBe(true);
    expect(looksLikeSpec({ kinds: { smoker: { '-9': 'missing' } } })).toBe(true);
    for (const other of [
      { records: 100 },
      { variables: 3 },
      { variables: {}, colour: 'red' },
      {},
      [],
      null,
      'spec',
      { type: 'object', properties: {} },
      // Other files keep things under "variables" too: a list of them, a codebook.
      { variables: [{ name: 'age' }] },
      { description: 'Codebook', variables: { age: { label: 'Age in years' }, sex: { label: 'Sex' } } },
      { missing: 'see the notes' },
      { correlations: [{ between: ['a', 'b'], r: 0.3 }] },
    ]) {
      expect(looksLikeSpec(other), JSON.stringify(other)).toBe(false);
    }
  });
});

describe('readSchemaPackage()', () => {
  for (const layout of ['package', 'workspace'] as const) {
    describe(`the whole ${layout === 'package' ? 'schema package (schemify 1.x)' : 'workspace (schemify 2.x)'}`, () => {
      const { files, schemas } = schemifyOutput(layout);
      const chosen = asChosenFolder('marlow', files);
      const sorted = readSchemaPackage(chosen);

      it('picks out the schema files and nothing else', () => {
        const expected = Object.keys(marlowSchemas()).map((path) => `marlow/${schemas}${path}`).sort();
        expect(sorted.documents.map((document) => document.uri)).toEqual(expected);
        for (const document of sorted.documents) expect(looksLikeSchema(document.schema), document.uri).toBe(true);
      });

      it('reports every other JSON file, with the reason', () => {
        const json = chosen.map((file) => file.uri);
        expect([...sorted.documents.map((document) => document.uri), ...sorted.ignored.map((entry) => entry.uri)].sort()).toEqual([...json].sort());
        expect(sorted.ignored.length).toBeGreaterThanOrEqual(3);
        for (const entry of sorted.ignored) {
          expect(['data', 'other'], entry.uri).toContain(entry.reason);
          expect(entry.message, entry.uri).toMatch(/^not a JSON Schema: its? /);
          expect(entry.wanted, entry.uri).toBeUndefined();
        }
        // Lists are data; objects are something else.
        const reasons = new Map(sorted.ignored.map((entry) => [entry.uri.split('/').pop()!, entry.reason]));
        expect(reasons.get(layout === 'package' ? 'toy_valid.json' : 'valid.json')).toBe('data');
        expect(reasons.get(layout === 'package' ? 'toy_invalid_ledger.json' : 'invalid-ledger.json')).toBe('other');
        expect(reasons.get(layout === 'package' ? 'manifest.json' : 'project.json')).toBe('other');
      });

      it('finds the one table, by a name that picks it', () => {
        expect(sorted.roots).toHaveLength(1);
        const [root] = sorted.roots;
        expect(root).toMatchObject({ kind: 'table', title: 'Marlow Vale — Baseline', name: 'baseline.schema.json', variables: 5, id: `${MARLOW_BASE}/baseline/baseline.schema.json` });
        expect(root!.uri).toBe(`marlow/${schemas}baseline/baseline.schema.json`);
      });

      it('gives documents that simulate the same records as the schema files alone', () => {
        const records = simulate({ schemas: sorted.documents, records: 60, seed: 5 });
        expect(records).toEqual(simulate({ schemas: schemasOnly(), records: 60, seed: 5 }));
        expectValid(sorted.documents, `${MARLOW_BASE}/baseline/baseline.schema.json`, records);
        // The skip pattern is honoured: who never smoked was not asked how much.
        for (const record of records) expect(record.cigarettes_per_day === -6).toBe(record.ever_smoked !== 1);
      });

      it('is the same whether the files come as text or parsed', () => {
        const parsed: PackageFile[] = chosen.map((file) => ({ uri: file.uri, schema: JSON.parse(file.text!) as unknown }));
        const again = readSchemaPackage(parsed);
        expect(again.documents).toEqual(sorted.documents);
        expect(again.ignored).toEqual(sorted.ignored);
        expect(again.roots).toEqual(sorted.roots);
      });
    });
  }

  it('does not depend on the order in which the files come', () => {
    const chosen = asChosenFolder('marlow', schemifyOutput('workspace', { tables: ['baseline', 'visits'], spec: true }).files);
    const forward = readSchemaPackage(chosen);
    const backward = readSchemaPackage([...chosen].reverse());
    expect(backward).toEqual(forward);
    expect(forward.documents.map((document) => document.uri)).toEqual([...forward.documents.map((document) => document.uri)].sort());
  });

  it('finds every table of a folder that describes several, the largest first', () => {
    const { files } = schemifyOutput('package', { tables: ['baseline', 'visits'] });
    const sorted = readSchemaPackage(asChosenFolder('marlow', files));
    expect(sorted.roots.map((root) => [root.name, root.title, root.variables, root.kind])).toEqual([
      ['baseline.schema.json', 'Marlow Vale — Baseline', 5, 'table'],
      ['visits.schema.json', 'Marlow Vale — Clinic visits', 4, 'table'],
    ]);
    // Each can be simulated by its name, by its place in the folder, by its address or by its title.
    for (const root of sorted.roots) {
      const expected = Object.keys(simulate({ schemas: sorted.documents, root: root.uri, records: 1, seed: 1 })[0]!);
      for (const selector of [root.name, root.name.replace('.schema.json', ''), root.uri, root.id!, root.title!, `${root.name.replace('.schema.json', '')}/${root.name}`]) {
        const records = simulate({ schemas: sorted.documents, root: selector, records: 30, seed: 2 });
        expect(Object.keys(records[0]!), selector).toEqual(expected);
        expectValid(sorted.documents, root.id!, records);
      }
    }
    // Without a word on which one is meant, the error names them.
    const error = (() => {
      try {
        createSimulator({ schemas: sorted.documents });
      } catch (thrown) {
        return thrown as SchemaSimError;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(SchemaSimError);
    expect(error!.code).toBe('schema');
    expect(error!.message).toContain('2 tables');
    expect(error!.message).toContain('baseline.schema.json');
    expect(error!.message).toContain('visits.schema.json');
    expect(error!.message).toContain('"root"');
    expect((error!.details as { candidates: unknown[] }).candidates).toEqual(sorted.roots);
  });

  it('reports a specification kept in the folder, and leaves it out of the schema set', () => {
    const { files } = schemifyOutput('package', { spec: true });
    const sorted = readSchemaPackage(asChosenFolder('marlow', files));
    expect(sorted.specs).toEqual([{ uri: 'marlow/marlow-vale.spec.json', spec: MARLOW_SPEC }]);
    expect(sorted.ignored.find((entry) => entry.uri === 'marlow/marlow-vale.spec.json')).toMatchObject({ reason: 'spec' });
    expect(sorted.documents.some((document) => document.uri.endsWith('.spec.json'))).toBe(false);
    // The pair simulates as it is.
    const records = simulate({ schemas: sorted.documents, spec: sorted.specs[0]!.spec, records: 40 });
    expect(records).toHaveLength(40);
  });

  it('takes an object that reads like nothing when a schema refers to it, or when its name says it is a schema', () => {
    const table = (ref: string): JsonObject => ({ $schema: DRAFT, type: 'array', items: { type: 'object', properties: { note: { $ref: ref }, n: { type: 'integer', minimum: 1, maximum: 3 } }, required: ['note', 'n'] } });
    // "Anything goes" written as a file of its own: no keyword that describes values.
    const anything = { title: 'Free text or whatever was written', description: 'Not constrained.' };
    const referred = readSchemaPackage([
      { uri: 'study/table.schema.json', schema: table('parts/anything.json') },
      { uri: 'study/parts/anything.json', schema: anything },
      { uri: 'study/notes/anything.json', schema: { title: 'A page of notes with the same name' } },
      { uri: 'study/settings.json', schema: { title: 'Settings', theme: 'dark' } },
    ]);
    expect(referred.documents.map((document) => document.uri)).toEqual(['study/parts/anything.json', 'study/table.schema.json']);
    expect(referred.ignored.map((entry) => entry.uri)).toEqual(['study/notes/anything.json', 'study/settings.json']);
    expect(simulate({ schemas: referred.documents, records: 5, seed: 1 })).toHaveLength(5);

    // Files picked one by one have no folders: the name of the file is all there is to go by.
    const loose = readSchemaPackage([
      { uri: 'table.schema.json', schema: table('parts/anything.json') },
      { uri: 'anything.json', schema: anything },
    ]);
    expect(loose.documents.map((document) => document.uri)).toEqual(['anything.json', 'table.schema.json']);

    const named = readSchemaPackage([{ uri: 'study/empty.schema.json', schema: { title: 'To be written' } }]);
    expect(named.documents.map((document) => document.uri)).toEqual(['study/empty.schema.json']);
    expect(named.ignored).toEqual([]);
  });

  it('passes over a file that is not valid JSON, and says when it was wanted', () => {
    const { files } = schemifyOutput('package');
    const chosen = asChosenFolder('marlow', files);
    const stray = readSchemaPackage([...chosen, { uri: 'marlow/notes/draft.json', text: '{ "half": ' }]);
    const draft = stray.ignored.find((entry) => entry.uri === 'marlow/notes/draft.json')!;
    expect(draft).toMatchObject({ reason: 'invalid' });
    expect(draft.message).toMatch(/^not valid JSON: /);
    expect(draft.wanted).toBeUndefined();
    expect(stray.roots).toHaveLength(1);

    // A schema file that a schema refers to: its absence is what breaks the reference.
    const broken = readSchemaPackage(chosen.map((file) => (file.uri.endsWith('categories/smoking.json') ? { uri: file.uri, text: `${file.text!.slice(0, 80)}` } : file)));
    expect(broken.ignored.find((entry) => entry.uri.endsWith('categories/smoking.json'))).toMatchObject({ reason: 'invalid', wanted: true });
    expect(broken.documents.some((document) => document.uri.endsWith('categories/smoking.json'))).toBe(false);

    // A file whose name says it is a schema.
    const index = readSchemaPackage([{ uri: 'marlow/table.schema.json', text: '{ "type": "array", ' }]);
    expect(index.documents).toEqual([]);
    expect(index.roots).toEqual([]);
    expect(index.ignored).toEqual([expect.objectContaining({ uri: 'marlow/table.schema.json', reason: 'invalid', wanted: true })]);

    // A file that could not be read at all is reported as that, and wanted on the same grounds.
    const unread = readSchemaPackage([...chosen, { uri: 'marlow/locked.schema.json', error: 'permission denied' }, { uri: 'marlow/export.json', error: '120 MB is more than any schema file takes' }]);
    expect(unread.ignored.find((entry) => entry.uri === 'marlow/locked.schema.json')).toEqual({ uri: 'marlow/locked.schema.json', reason: 'unread', message: 'not read: permission denied', wanted: true });
    expect(unread.ignored.find((entry) => entry.uri === 'marlow/export.json')).toEqual({ uri: 'marlow/export.json', reason: 'unread', message: 'not read: 120 MB is more than any schema file takes' });
    expect(unread.roots).toHaveLength(1);
  });

  it('takes a specification by the name of its file when its content does not tell', () => {
    const sorted = readSchemaPackage([
      { uri: 'study/table.schema.json', schema: { type: 'array', items: { type: 'object', properties: { n: { type: 'integer' } } } } },
      { uri: 'study/study.spec.json', schema: { records: 250, seed: 4 } },
      { uri: 'study/settings.json', schema: { records: 250, seed: 4 } },
      { uri: 'study/codebook.spec.json', schema: { variables: { n: { mean: 3, sd: 1 } }, author: 'somebody' } },
    ]);
    expect(sorted.specs).toEqual([{ uri: 'study/study.spec.json', spec: { records: 250, seed: 4 } }]);
    expect(sorted.ignored.map((entry) => [entry.uri, entry.reason])).toEqual([
      ['study/codebook.spec.json', 'other'],
      ['study/settings.json', 'other'],
      ['study/study.spec.json', 'spec'],
    ]);
  });

  describe('a file that reads like nothing, and that a schema refers to', () => {
    const yes = { title: 'Yes', const: 1 };
    const tableOf = (ref: string, id?: string): JsonObject => ({
      $schema: DRAFT,
      ...(id ? { $id: id } : {}),
      type: 'array',
      items: { type: 'object', properties: { answer: { $ref: ref }, n: { type: 'integer', minimum: 1, maximum: 3 } }, required: ['answer', 'n'] },
    });

    it('is taken by the address it declares, wherever it lies and whatever it is called', () => {
      const sorted = readSchemaPackage([
        { uri: 'study/table.schema.json', schema: tableOf('https://example.org/s/codes/yes') },
        { uri: 'study/lists/affirmative.json', schema: { $id: 'https://example.org/s/codes/yes', ...yes } },
        { uri: 'study/lists/other.json', schema: { $id: 'https://example.org/s/codes/no', title: 'No', const: 0 } },
      ]);
      expect(sorted.documents.map((document) => document.uri)).toEqual(['study/lists/affirmative.json', 'study/table.schema.json']);
      expect(sorted.ignored.map((entry) => entry.uri)).toEqual(['study/lists/other.json']);
      expect(simulate({ schemas: sorted.documents, records: 6, seed: 1 }).every((record) => record.answer === 1)).toBe(true);
    });

    it('is taken by an address that is written relative to the $id of the schema', () => {
      const sorted = readSchemaPackage([
        { uri: 'study/tables/table.schema.json', schema: tableOf('../formats/day', 'https://example.org/s/tables/table.schema.json') },
        { uri: 'study/anywhere/day-format.json', schema: { $id: 'https://example.org/s/formats/day', format: 'date' } },
      ]);
      expect(sorted.documents.map((document) => document.uri)).toEqual(['study/anywhere/day-format.json', 'study/tables/table.schema.json']);
      expect(sorted.ignored).toEqual([]);
    });

    it('is taken for each of two tables that have a file of that name, each its own', () => {
      const files: PackageFile[] = [
        { uri: 'study/first/first.schema.json', schema: tableOf('https://example.org/s/first/codes/yes') },
        { uri: 'study/first/codes/yes.json', schema: { $id: 'https://example.org/s/first/codes/yes', title: 'Yes', const: 1 } },
        { uri: 'study/second/second.schema.json', schema: tableOf('https://example.org/s/second/codes/yes') },
        { uri: 'study/second/codes/yes.json', schema: { $id: 'https://example.org/s/second/codes/yes', title: 'Ja', const: 'J' } },
      ];
      const sorted = readSchemaPackage(files);
      expect(sorted.documents).toHaveLength(4);
      expect(simulate({ schemas: sorted.documents, root: 'first.schema.json', records: 4, seed: 1 }).map((record) => record.answer)).toEqual([1, 1, 1, 1]);
      expect(simulate({ schemas: sorted.documents, root: 'second.schema.json', records: 4, seed: 1 }).map((record) => record.answer)).toEqual(['J', 'J', 'J', 'J']);
    });

    it('is taken from its text too, which is read a second time for it', () => {
      const asText = (uri: string, value: unknown): PackageFile => ({ uri, text: `\ufeff${JSON.stringify(value, null, 2)}` });
      const sorted = readSchemaPackage([
        asText('study/table.schema.json', tableOf('https://example.org/s/codes/yes')),
        asText('study/lists/affirmative.json', { $id: 'https://example.org/s/codes/yes', ...yes }),
        asText('study/lists/other.json', { $id: 'https://example.org/s/codes/no', title: 'No', const: 0 }),
        asText('study/exports/rows.json', { generated: '2026-01-01', rows: [{ a: 1 }, { a: 2 }] }),
      ]);
      expect(sorted.documents.map((document) => document.uri)).toEqual(['study/lists/affirmative.json', 'study/table.schema.json']);
      expect(sorted.documents[0]!.schema).toEqual({ $id: 'https://example.org/s/codes/yes', ...yes });
      expect(sorted.ignored.map((entry) => [entry.uri, entry.reason])).toEqual([
        ['study/exports/rows.json', 'other'],
        ['study/lists/other.json', 'other'],
      ]);
      expect(simulate({ schemas: sorted.documents, records: 4, seed: 1 }).every((record) => record.answer === 1)).toBe(true);
    });

    it('is taken when it is nothing but "true"', () => {
      const sorted = readSchemaPackage([
        { uri: 'study/table.schema.json', schema: tableOf('parts/anything.json') },
        { uri: 'study/parts/anything.json', text: 'true' },
        { uri: 'study/parts/flag.json', text: 'true' },
      ]);
      expect(sorted.documents.map((document) => document.uri)).toEqual(['study/parts/anything.json', 'study/table.schema.json']);
      expect(sorted.ignored.map((entry) => [entry.uri, entry.reason])).toEqual([['study/parts/flag.json', 'data']]);
    });

    it('is not replaced by the file of that name which belongs to another table', () => {
      // Two tables, each with categories/about.json. One of the two files is cut off.
      const about = (name: string): JsonObject => ({ type: 'object', properties: { [name]: { type: 'integer', minimum: 1, maximum: 5 } }, required: [name] });
      const index = (title: string): JsonObject => ({ $schema: DRAFT, title, type: 'array', items: { type: 'object', allOf: [{ $ref: 'categories/about.json' }] } });
      const files: PackageFile[] = [
        { uri: 'study/baseline/baseline.schema.json', schema: index('Baseline') },
        { uri: 'study/baseline/categories/about.json', text: JSON.stringify(about('age')).slice(0, 40) },
        { uri: 'study/visits/visits.schema.json', schema: index('Visits') },
        { uri: 'study/visits/categories/about.json', schema: about('visit_number') },
      ];
      const sorted = readSchemaPackage(files);
      // The file that baseline refers to is the broken one, and that is said: it is not quietly
      // answered by the file of the other table.
      expect(sorted.ignored).toEqual([expect.objectContaining({ uri: 'study/baseline/categories/about.json', reason: 'invalid', wanted: true })]);

      // The same when the file is whole but reads like nothing: it is the one that is taken.
      const plain = readSchemaPackage([...files.slice(0, 1), { uri: 'study/baseline/categories/about.json', schema: { title: 'About you', description: 'Anything goes.' } }, ...files.slice(2)]);
      expect(plain.documents.map((document) => document.uri)).toContain('study/baseline/categories/about.json');
      expect(plain.ignored).toEqual([]);
      const set = new SchemaSet(plain.documents);
      expect(set.unresolvedRefs({ exact: true })).toEqual([]);
      expect(set.warnings).toEqual([]);
    });
  });

  describe('a schema file that is missing', () => {
    const index: JsonObject = {
      $schema: DRAFT,
      $id: 'https://example.org/curlew/baseline/baseline.schema.json',
      type: 'array',
      items: { type: 'object', allOf: [{ $ref: 'categories/age.json' }, { $ref: 'categories/diet.json' }], unevaluatedProperties: false },
    };
    const age: JsonObject = { $schema: DRAFT, $id: 'https://example.org/curlew/baseline/categories/age.json', type: 'object', properties: { age: { type: 'integer', minimum: 18, maximum: 90 } }, required: ['age'] };
    // Notes about the variables of the diet: an object, and no schema.
    const notes: JsonObject = { fruit: 'servings a day', fish: 'servings a week' };

    it.each([
      ['notes kept in another folder', 'curlew/alignment/diet.json'],
      ['a ledger among the toy data', 'curlew/package/toy-data/baseline/diet.json'],
      ['a file of that name one folder up', 'curlew/package/schemas/diet.json'],
    ])('is not replaced by %s', (_what, stray) => {
      const sorted = readSchemaPackage([
        { uri: 'curlew/package/schemas/baseline/baseline.schema.json', schema: index },
        { uri: 'curlew/package/schemas/baseline/categories/age.json', schema: age },
        { uri: stray, schema: notes },
      ]);
      expect(sorted.documents.map((document) => document.uri)).toEqual(['curlew/package/schemas/baseline/baseline.schema.json', 'curlew/package/schemas/baseline/categories/age.json']);
      // Passed over as what it is, and not as a file that a schema is waiting for.
      expect(sorted.ignored).toEqual([{ uri: stray, reason: 'other', message: expect.stringMatching(/^not a JSON Schema/) }]);
      // The table is not simulated with a column less: the missing file is said.
      expect(() => simulate({ schemas: sorted.documents, records: 1 })).toThrow(
        'Cannot resolve $ref "categories/diet.json" (from baseline.schema.json): the file it names is not among the schema documents (baseline.schema.json, categories/age.json).',
      );
    });

    it('is still known by its name where files come without their folders, or lie in a folder of the right name', () => {
      // Chosen one by one in a browser: names are all there is.
      const diet: JsonObject = { title: 'Diet', description: 'Anything goes.' };
      const loose = readSchemaPackage([
        { uri: 'baseline.schema.json', schema: index },
        { uri: 'age.json', schema: age },
        { uri: 'diet.json', schema: diet },
      ]);
      expect(loose.documents.map((document) => document.uri)).toEqual(['age.json', 'baseline.schema.json', 'diet.json']);
      expect(loose.ignored).toEqual([]);
      // A package whose folders are not those of its addresses: "categories/diet.json" lies in a folder "categories".
      const moved = readSchemaPackage([
        { uri: 'curlew/tables/baseline.schema.json', schema: index },
        { uri: 'curlew/categories/age.json', schema: age },
        { uri: 'curlew/categories/diet.json', schema: diet },
      ]);
      expect(moved.documents.map((document) => document.uri)).toEqual(['curlew/categories/age.json', 'curlew/categories/diet.json', 'curlew/tables/baseline.schema.json']);
    });
  });

  it('takes "true" and "false" for schemas in a file whose name says that it is one', () => {
    const sorted = readSchemaPackage([
      { uri: 's/table.schema.json', schema: { $schema: DRAFT, type: 'array', items: { type: 'object', properties: { n: { type: 'integer' } } } } },
      { uri: 's/anything.schema.json', text: 'true' },
      { uri: 's/nothing.schema.json', schema: false },
      { uri: 's/flag.json', text: 'true' },
    ]);
    expect(sorted.documents.map((document) => [document.uri, document.schema])).toEqual([
      ['s/anything.schema.json', true],
      ['s/nothing.schema.json', false],
      ['s/table.schema.json', expect.any(Object)],
    ]);
    expect(sorted.ignored.map((entry) => [entry.uri, entry.reason])).toEqual([['s/flag.json', 'data']]);
    expect(sorted.roots.map((root) => root.name)).toEqual(['table.schema.json']);
  });

  it('is not stopped by a name that no address can carry', () => {
    // Half a surrogate pair, as a file system may hand it out.
    const odd = 'study/notes\ud83d.json';
    const table: JsonObject = { $schema: DRAFT, type: 'array', items: { type: 'object', properties: { n: { type: 'integer', minimum: 1, maximum: 3 }, more: { $ref: 'parts/more.json' } }, required: ['n'] } };
    const passed = readSchemaPackage([
      { uri: 'study/table.schema.json', schema: table },
      { uri: odd, schema: { anything: 'at all' } },
    ]);
    expect(passed.documents.map((document) => document.uri)).toEqual(['study/table.schema.json']);
    expect(passed.ignored.map((entry) => entry.uri)).toEqual([odd]);
    // The same name on a schema: it is a table like any other.
    const named = readSchemaPackage([{ uri: odd.replace('.json', '.schema.json'), schema: { ...table, items: { type: 'object', properties: { n: { type: 'integer', minimum: 1, maximum: 3 } }, required: ['n'] } } }]);
    expect(named.roots).toHaveLength(1);
    expect(simulate({ schemas: named.documents, records: 2, seed: 1 })).toHaveLength(2);
  });

  it('keeps one order for the documents, whether they are named by path or by address', () => {
    // "é" sorts after "~" as it is written, and before it once it is percent-encoded.
    const one = (title: string): JsonObject => ({ $schema: DRAFT, title, type: 'array', items: { type: 'object', properties: { n: { type: 'integer' } } } });
    const paths = ['w/common/a.schema.json', 'w/études/a.schema.json', 'w/~old/a.schema.json'];
    const byPath = readSchemaPackage(paths.map((path) => ({ uri: path, schema: one(path) })));
    const byAddress = readSchemaPackage(paths.map((path) => ({ uri: `file:///${encodeURI(path)}`, schema: one(path) })).reverse());
    expect(byAddress.documents.map((document) => (document.schema as JsonObject).title)).toEqual(byPath.documents.map((document) => (document.schema as JsonObject).title));
  });

  it('reads a file that starts with a byte-order mark', () => {
    const sorted = readSchemaPackage([{ uri: 'table.schema.json', text: `﻿${JSON.stringify({ $schema: DRAFT, type: 'array', items: { type: 'object', properties: { n: { type: 'integer' } } } })}` }]);
    expect(sorted.documents).toHaveLength(1);
    expect(sorted.roots.map((root) => root.name)).toEqual(['table.schema.json']);
  });

  it('never fails, whatever it is given', () => {
    expect(readSchemaPackage([])).toEqual({ documents: [], roots: [], specs: [], ignored: [] });
    const junk: PackageFile[] = [
      { uri: 'a.json', text: '' },
      { uri: 'b.json', text: 'null' },
      { uri: 'c.json', text: '"text"' },
      { uri: 'd.json', text: '[[[' },
      { uri: 'e.json', schema: 7 },
      { uri: 'f.json' },
      { uri: 'g.json', schema: [{ $ref: 'nowhere.json' }] },
    ];
    const sorted = readSchemaPackage(junk);
    expect(sorted.documents).toEqual([]);
    expect(sorted.roots).toEqual([]);
    expect(sorted.ignored.map((entry) => [entry.uri, entry.reason])).toEqual([
      ['a.json', 'invalid'],
      ['b.json', 'data'],
      ['c.json', 'data'],
      ['d.json', 'invalid'],
      ['e.json', 'data'],
      ['f.json', 'data'],
      ['g.json', 'data'],
    ]);
    // Schemas that do not hang together are still handed back: what is wrong is said when they are used.
    const dangling = readSchemaPackage([{ uri: 't.schema.json', schema: { type: 'array', items: { $ref: 'missing.json' } } }]);
    expect(dangling.documents).toHaveLength(1);
  });
});

describe('withoutSharedFolders()', () => {
  it('drops the folders that every path shares, and only those', () => {
    expect(withoutSharedFolders(['study/package/schemas/common/defs.json', 'study/package/schemas/baseline/baseline.schema.json'])).toEqual(['common/defs.json', 'baseline/baseline.schema.json']);
    expect(withoutSharedFolders(['a/b/x.json', 'a/b/y.json'])).toEqual(['x.json', 'y.json']);
    expect(withoutSharedFolders(['a/x.json', 'b/y.json'])).toEqual(['a/x.json', 'b/y.json']);
    expect(withoutSharedFolders(['deep/in/a/folder/x.json'])).toEqual(['x.json']);
    expect(withoutSharedFolders(['x.json', 'folder/y.json'])).toEqual(['x.json', 'folder/y.json']);
    // A folder is shared by its whole name, not by the letters it starts with.
    expect(withoutSharedFolders(['data1/x.json', 'data2/y.json'])).toEqual(['data1/x.json', 'data2/y.json']);
    expect(withoutSharedFolders(['a\\b\\x.json', 'a\\c\\y.json'])).toEqual(['b/x.json', 'c/y.json']);
    expect(withoutSharedFolders([])).toEqual([]);
  });

  it('leaves the references between the files of a package working', () => {
    const { files } = schemifyOutput('workspace', { tables: ['baseline', 'visits'] });
    const sorted = readSchemaPackage(asChosenFolder('marlow', files));
    const short = withoutSharedFolders(sorted.documents.map((document) => document.uri));
    expect(short).toEqual(Object.keys(marlowSchemas(['baseline', 'visits'])).sort());
    const renamed = sorted.documents.map((document, i) => ({ uri: short[i]!, schema: document.schema }));
    expect(simulate({ schemas: renamed, root: 'visits.schema.json', records: 20, seed: 4 })).toEqual(simulate({ schemas: sorted.documents, root: 'visits.schema.json', records: 20, seed: 4 }));
  });
});

describe('a schema set that was handed more than schemas', () => {
  const table: JsonObject = { $schema: DRAFT, $id: 'https://example.org/sets/table.schema.json', title: 'Table', type: 'array', items: { type: 'object', properties: { n: { type: 'integer', minimum: 1, maximum: 6 } }, required: ['n'] } };

  it('leaves out a list (data) with a warning, and simulates the rest', () => {
    const schemas: SchemaDocument[] = [
      { uri: 'examples/toy_invalid.json', schema: [{ n: 99 }] },
      { uri: 'table.schema.json', schema: table },
      { uri: 'examples/toy_valid.json', schema: [{ n: 1 }] },
    ];
    const set = new SchemaSet(schemas);
    expect(set.uris).toEqual(['table.schema.json']);
    expect(set.warnings.join(' ')).toMatch(/2 documents hold lists \(data\)/);
    expect(set.warnings.join(' ')).toContain('examples/toy_invalid.json');
    expect(simulate({ schemas, records: 12, seed: 1 })).toEqual(simulate({ schemas: [schemas[1]!], records: 12, seed: 1 }));
    // The description says what was left out.
    expect(describeSchema({ schemas }).warnings.join(' ')).toContain('toy_valid.json');
    expect(new SchemaSet([schemas[0]!, schemas[1]!]).warnings.join(' ')).toMatch(/examples\/toy_invalid\.json holds a list \(data\), not a JSON Schema, and was left out\./);
  });

  it('fails in words when nothing in it is a schema', () => {
    for (const [schemas, expected] of [
      [[{ uri: 'rows.json', schema: [{ n: 1 }] }], /rows\.json holds a list \(data\)/],
      [[{ uri: 'a.json', schema: [] }, { uri: 'b.json', schema: [1] }], /a\.json, b\.json hold lists/],
      [[{ uri: 'text.json', schema: '{"type":"array"}' }], /text\.json is not a JSON Schema: it holds text.*JSON\.parse/],
      [[{ uri: 'n.json', schema: 4 }], /n\.json is not a JSON Schema: it holds a number/],
      [[{ uri: 'null.json', schema: null }], /null\.json is not a JSON Schema: it holds null/],
      [[{ uri: 'none.json', schema: undefined }], /none\.json is not a JSON Schema: it holds nothing/],
    ] as Array<[SchemaDocument[], RegExp]>) {
      let error: unknown;
      try {
        new SchemaSet(schemas);
      } catch (thrown) {
        error = thrown;
      }
      expect(error, String(expected)).toBeInstanceOf(SchemaSimError);
      expect((error as SchemaSimError).code).toBe('schema');
      expect((error as SchemaSimError).message).toMatch(expected);
    }
  });

  it('does not take a document for a table because it has "items" that are a list', () => {
    const inbox = { $id: 'https://example.org/sets/inbox.json', items: [{ kind: 'answer' }] };
    const set = new SchemaSet([
      { uri: 'inbox.json', schema: inbox },
      { uri: 'table.schema.json', schema: table },
    ]);
    expect(set.findRoots().map((root) => root.uri)).toEqual(['table.schema.json']);
  });
});

describe('naming the table of a set that describes several', () => {
  const column = (name: string): JsonObject => ({ type: 'object', properties: { [name]: { type: 'integer', minimum: 1, maximum: 9 } }, required: [name] });
  const tableOf = (id: string, title: string, ...names: string[]): JsonObject => ({
    $schema: DRAFT,
    $id: `https://example.org/naming/${id}`,
    title,
    type: 'array',
    items: { type: 'object', allOf: names.map(column), unevaluatedProperties: false },
  });
  // Two tables whose index schemas have the same file name, and a third.
  const schemas: SchemaDocument[] = [
    { uri: 'study/wave1/table.schema.json', schema: tableOf('wave1/table.schema.json', 'Wave 1', 'a', 'b', 'c') },
    { uri: 'study/wave2/table.schema.json', schema: tableOf('wave2/table.schema.json', 'Wave 2', 'd', 'e') },
    { uri: 'study/deaths/deaths.schema.json', schema: tableOf('deaths/deaths.schema.json', 'Deaths', 'f') },
  ];
  const set = new SchemaSet(schemas);
  const columns = (root: string): string[] => Object.keys(simulate({ schemas, root, records: 1, seed: 1 })[0]!);

  it('lists the tables with the most variables first, each under the shortest name that is its own', () => {
    expect(set.findRoots().map((root) => [root.name, root.variables, root.title])).toEqual([
      ['wave1/table.schema.json', 3, 'Wave 1'],
      ['wave2/table.schema.json', 2, 'Wave 2'],
      ['deaths.schema.json', 1, 'Deaths'],
    ]);
    for (const root of set.findRoots()) expect(set.selectRoot(root.name).candidate).toEqual(root);
  });

  it('takes a file name, the end of a path, an address, a $id or a title', () => {
    expect(columns('deaths.schema.json')).toEqual(['f']);
    expect(columns('deaths')).toEqual(['f']);
    expect(columns('Deaths')).toEqual(['f']);
    expect(columns('wave2/table.schema.json')).toEqual(['d', 'e']);
    expect(columns('./study/wave2/table.schema.json')).toEqual(['d', 'e']);
    expect(columns('study\\wave1\\table.schema.json')).toEqual(['a', 'b', 'c']);
    expect(columns('study/wave1/table.schema.json')).toEqual(['a', 'b', 'c']);
    expect(columns('https://example.org/naming/wave1/table.schema.json')).toEqual(['a', 'b', 'c']);
    expect(columns('Wave 2')).toEqual(['d', 'e']);
  });

  it('takes a name written with "./", a path in another letter case, and more of the path than the documents have', () => {
    expect(columns('./deaths.schema.json')).toEqual(['f']);
    expect(columns('./deaths')).toEqual(['f']);
    expect(columns('Study/Wave2/table.schema.json')).toEqual(['d', 'e']);
    expect(columns('WAVE1/TABLE.SCHEMA.JSON')).toEqual(['a', 'b', 'c']);
    // Written as the file lies on a disk, where these documents are known from "study" down.
    expect(columns('repository/data/study/wave2/table.schema.json')).toEqual(['d', 'e']);
    expect(columns('/home/somebody/repository/study/deaths/deaths.schema.json')).toEqual(['f']);
    // The exact spelling decides before the forgiving one.
    const twins: SchemaDocument[] = [
      { uri: 'a/Table.schema.json', schema: tableOf('upper', 'Upper', 'u') },
      { uri: 'b/table.schema.json', schema: tableOf('lower', 'Lower', 'l') },
      { uri: 'c/x/table.schema.json', schema: tableOf('deep', 'Deep', 'p') },
    ];
    const of = (root: string): string[] => Object.keys(simulate({ schemas: twins, root, records: 1, seed: 1 })[0]!);
    expect(of('b/table.schema.json')).toEqual(['l']);
    expect(of('B/table.schema.json')).toEqual(['l']);
    expect(of('a/Table.schema.json')).toEqual(['u']);
    // Of the documents whose path ends what was asked for, the one that has the most of it.
    expect(of('repo/c/x/table.schema.json')).toEqual(['p']);
    expect(() => simulate({ schemas: twins, root: 'elsewhere/x/table.schema.json', records: 1 })).toThrow(/No schema document matches/);
  });

  it('says so when a name fits several documents, or none', () => {
    const failure = (root: string): SchemaSimError => {
      try {
        createSimulator({ schemas, root });
      } catch (thrown) {
        return thrown as SchemaSimError;
      }
      throw new Error(`"${root}" was accepted`);
    };
    const twice = failure('table.schema.json');
    expect(twice.code).toBe('schema');
    expect(twice.message).toContain('names 2 schema documents');
    expect(twice.message).toContain('wave1/table.schema.json');
    expect(twice.message).toContain('wave2/table.schema.json');
    const none = failure('wave3/table.schema.json');
    expect(none.message).toContain('No schema document matches "wave3/table.schema.json"');
    // The tables there are, to choose from.
    expect(none.message).toContain('deaths.schema.json');
    expect(none.message).toContain('Wave 1, 3 variables');
    // Part of a folder's name is not the folder.
    expect(failure('ave1/table.schema.json').message).toContain('No schema document matches');
  });

  it('writes the table into a starting specification, which then needs no further word', () => {
    const template = specTemplate({ schemas, root: 'Wave 2', records: 10 });
    expect(template.root).toBe('wave2/table.schema.json');
    expect(Object.keys(template.variables!)).toEqual(['d', 'e']);
    expect(Object.keys(simulate({ schemas, spec: template })[0]!)).toEqual(['d', 'e']);
    // The table that was asked for is the one written, whatever a specification that came along says.
    expect(specTemplate({ schemas, root: 'Wave 2', spec: { root: 'deaths' } }).root).toBe('wave2/table.schema.json');
    expect(Object.keys(specTemplate({ schemas, root: 'Wave 2', spec: { root: 'deaths' } }).variables!)).toEqual(['d', 'e']);
    // A specification's own word is kept as it was written.
    expect(specTemplate({ schemas, spec: { root: 'deaths' } }).root).toBe('deaths');
    // A table that is a part of another table is not the one simulated when nothing is said: it is written too.
    const nested: SchemaDocument[] = [
      { uri: 'person.schema.json', schema: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer', minimum: 1, maximum: 99 }, visits: { $ref: 'visits.schema.json' } }, required: ['id', 'visits'] } } },
      { uri: 'visits.schema.json', schema: { type: 'array', maxItems: 3, items: { type: 'object', properties: { bp: { type: 'integer', minimum: 80, maximum: 200 } }, required: ['bp'] } } },
    ];
    expect(new SchemaSet(nested).findRoots().map((root) => root.name)).toEqual(['person.schema.json']);
    expect(specTemplate({ schemas: nested }).root).toBeUndefined();
    const part = specTemplate({ schemas: nested, root: 'visits.schema.json' });
    expect(part.root).toBe('visits.schema.json');
    expect(Object.keys(simulate({ schemas: nested, spec: part })[0]!)).toEqual(['bp']);
    // With one table there is nothing to say.
    expect(specTemplate({ schemas: [schemas[2]!] }).root).toBeUndefined();
    expect(specTemplate({ schemas: [schemas[2]!], root: 'deaths' }).root).toBeUndefined();
  });
});

describe('JSON beside the schemas that happens to pass for one', () => {
  const table: JsonObject = { $schema: DRAFT, title: 'Table', type: 'array', items: { type: 'object', properties: { n: { type: 'integer', minimum: 1, maximum: 6 } }, required: ['n'] } };

  it.each<[string, JsonObject]>([
    ['a form field that is an array', { name: 'tags', type: 'array', label: 'Tags' }],
    ['a catalogue of texts with an entry called "items"', { app: { title: 'Study' }, items: { title: 'Items', empty: 'Nothing here yet.' } }],
    ['a page of results', { page: 1, items: {} }],
  ])('%s is not offered as a second table', (_name, other) => {
    const schemas: SchemaDocument[] = [
      { uri: 'study/table.schema.json', schema: table },
      { uri: 'study/app/other.json', schema: other },
    ];
    const sorted = readSchemaPackage(schemas);
    expect(sorted.roots.map((root) => [root.name, root.variables])).toEqual([['table.schema.json', 1]]);
    expect(simulate({ schemas: sorted.documents, records: 5, seed: 1 })).toHaveLength(5);
  });

  it('a table that declares no variable is still the table when there is no other', () => {
    const open: JsonObject = { type: 'array', items: { type: 'object', additionalProperties: { type: 'integer' } } };
    expect(new SchemaSet([{ uri: 'open.schema.json', schema: open }]).findRoots().map((root) => [root.name, root.variables])).toEqual([['open.schema.json', 0]]);
    // And it can be named beside one that does.
    const both = new SchemaSet([
      { uri: 'open.schema.json', schema: open },
      { uri: 'table.schema.json', schema: table },
    ]);
    expect(both.findRoots().map((root) => root.name)).toEqual(['table.schema.json']);
    expect(both.selectRoot('open.schema.json').candidate).toMatchObject({ name: 'open.schema.json', kind: 'table', variables: 0 });
  });
});

describe('two copies of a schema package in one folder', () => {
  // The same files twice, as an archive beside the current version: every $id occurs twice.
  const copy = (grades: string[]): Record<string, JsonObject> => ({
    'gadgets.schema.json': {
      $schema: DRAFT,
      $id: 'https://example.org/gadgets/gadgets.schema.json',
      title: 'Gadgets',
      type: 'array',
      items: { type: 'object', properties: { grade: { $ref: '#/$defs/grade' }, colour: { $ref: 'parts/colour.json' }, size: { $ref: 'https://example.org/gadgets/parts/size.json' } }, required: ['grade', 'colour', 'size'] },
      $defs: { grade: { enum: grades } },
    },
    'parts/colour.json': { $schema: DRAFT, $id: 'https://example.org/gadgets/parts/colour.json', enum: grades.map((grade) => `${grade}-coloured`) },
    'parts/size.json': { $schema: DRAFT, $id: 'https://example.org/gadgets/parts/size.json', enum: grades.map((grade) => `${grade}-sized`) },
  });
  const schemas: SchemaDocument[] = [
    ...Object.entries(copy(['old'])).map(([path, schema]) => ({ uri: `repo/archive/${path}`, schema })),
    ...Object.entries(copy(['new'])).map(([path, schema]) => ({ uri: `repo/current/${path}`, schema })),
  ];

  it('are two tables, told apart by where they lie', () => {
    const roots = new SchemaSet(schemas).findRoots();
    expect(roots.map((root) => [root.name, root.title, root.id])).toEqual([
      ['archive/gadgets.schema.json', 'Gadgets', 'https://example.org/gadgets/gadgets.schema.json'],
      ['current/gadgets.schema.json', 'Gadgets', 'https://example.org/gadgets/gadgets.schema.json'],
    ]);
  });

  it('each keeps to itself: what a copy refers to, in itself or beside itself, is its own', () => {
    const of = (root: string): JsonObject => simulate({ schemas, root, records: 1, seed: 1 })[0]!;
    expect(of('archive/gadgets.schema.json')).toEqual({ grade: 'old', colour: 'old-coloured', size: 'old-sized' });
    // Written into itself, as a path and as an address: all three lead into the copy they are written in.
    expect(of('current/gadgets.schema.json')).toEqual({ grade: 'new', colour: 'new-coloured', size: 'new-sized' });
    // The address they share names them both: which one is meant has to be said.
    expect(() => of('https://example.org/gadgets/gadgets.schema.json')).toThrow('"https://example.org/gadgets/gadgets.schema.json" names 2 schema documents: archive/gadgets.schema.json, current/gadgets.schema.json. Give more of the path of the one you mean.');
  });

  it('are reported, once', () => {
    const { warnings } = new SchemaSet(schemas);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^3 documents declare an \$id that another document has already: current\/gadgets\.schema\.json \(as archive\/gadgets\.schema\.json\)/);
    expect(warnings[0]).toMatch(/Each is read where it lies: a reference to such an \$id leads to the copy beside the file it is written in\.$/);
    const two = new SchemaSet([schemas[0]!, schemas[3]!]).warnings;
    expect(two).toEqual(['Two documents declare the same $id https://example.org/gadgets/gadgets.schema.json: archive/gadgets.schema.json and current/gadgets.schema.json. Each is read where it lies: a reference to such an $id leads to the copy beside the file it is written in.']);
  });

  it('leave the documents that were handed in as they are', () => {
    const before = JSON.stringify(schemas);
    new SchemaSet(schemas).findRoots();
    simulate({ schemas, root: 'current/gadgets.schema.json', records: 2 });
    expect(JSON.stringify(schemas)).toBe(before);
  });

  it('a table that only the current version has reads the current files, not the archived ones', () => {
    // "orders" was added after the archive was made: it is no copy of anything, and what it refers to is.
    const orders: JsonObject = {
      $schema: DRAFT,
      $id: 'https://example.org/gadgets/orders.schema.json',
      title: 'Orders',
      type: 'array',
      items: { type: 'object', properties: { colour: { $ref: 'parts/colour.json' }, size: { $ref: 'https://example.org/gadgets/parts/size.json' } }, required: ['colour', 'size'] },
    };
    const withOrders = [...schemas, { uri: 'repo/current/orders.schema.json', schema: orders }];
    expect(simulate({ schemas: withOrders, root: 'orders.schema.json', records: 1, seed: 1 })[0]).toEqual({ colour: 'new-coloured', size: 'new-sized' });
    // Whichever of the two folders comes first.
    const renamed = withOrders.map((document) => ({ ...document, uri: document.uri.replace('repo/archive/', 'repo/zz-archive/') }));
    expect(simulate({ schemas: renamed, root: 'orders.schema.json', records: 1, seed: 1 })[0]).toEqual({ colour: 'new-coloured', size: 'new-sized' });
  });
});

describe('a stray copy of one file', () => {
  // The duplicate that a file manager makes, a backup, a file moved aside: same content once, then edited.
  const table: JsonObject = {
    $schema: DRAFT,
    $id: 'https://example.org/tarn/intake/intake.schema.json',
    type: 'array',
    items: { type: 'object', properties: { status: { $ref: '../common/defs.json#/$defs/status' } }, required: ['status'] },
  };
  const defs = (value: string): JsonObject => ({ $schema: DRAFT, $id: 'https://example.org/tarn/common/defs.json', $defs: { status: { const: value } } });

  it.each(['common/defs copy.json', 'common/defs.backup.json', 'common-old/defs.json', 'archive/defs.json', 'zz-old/defs.json'])('at %s does not take the place of the file that the references name', (stray) => {
    const schemas: SchemaDocument[] = [
      { uri: 'tarn/intake/intake.schema.json', schema: table },
      { uri: 'tarn/common/defs.json', schema: defs('current') },
      { uri: `tarn/${stray}`, schema: defs('stale') },
    ];
    for (const documents of [schemas, [...schemas].reverse()]) {
      expect(simulate({ schemas: documents, records: 2, seed: 1 })).toEqual([{ status: 'current' }, { status: 'current' }]);
      expect(readSchemaPackage(documents).roots.map((root) => root.name)).toEqual(['intake.schema.json']);
    }
    expect(new SchemaSet(schemas).warnings).toHaveLength(1);
  });
});

describe('two copies of a package whose addresses are not laid out like its files', () => {
  // The $id of the table says "tables/", the file lies in "schemas/": references are written for the $id.
  const copy = (value: string): Record<string, JsonObject> => ({
    'schemas/intake.schema.json': {
      $schema: DRAFT,
      $id: 'https://example.org/fell/tables/intake.schema.json',
      type: 'array',
      items: { type: 'object', properties: { status: { $ref: '../shared/defs.json#/$defs/status' }, grade: { $ref: '../shared/grade' } }, required: ['status', 'grade'] },
    },
    'defs.json': {
      $schema: DRAFT,
      $id: 'https://example.org/fell/shared/defs.json',
      $defs: { status: { const: value }, grade: { $id: 'https://example.org/fell/shared/grade', const: `${value} grade` } },
    },
  });
  const once: SchemaDocument[] = Object.entries(copy('only')).map(([path, schema]) => ({ uri: `fell/${path}`, schema }));
  const twice: SchemaDocument[] = [
    ...Object.entries(copy('archive')).map(([path, schema]) => ({ uri: `fell/archive/${path}`, schema })),
    ...Object.entries(copy('current')).map(([path, schema]) => ({ uri: `fell/current/${path}`, schema })),
  ];

  it('once, the references are read by the addresses', () => {
    expect(simulate({ schemas: once, records: 1, seed: 1 })[0]).toEqual({ status: 'only', grade: 'only grade' });
    expect(new SchemaSet(once).warnings).toEqual([]);
  });

  it('twice, each copy still reads its own files, also a part that has an $id of its own', () => {
    const of = (root: string): JsonObject => simulate({ schemas: twice, root, records: 1, seed: 1 })[0]!;
    expect(of('archive/schemas/intake.schema.json')).toEqual({ status: 'archive', grade: 'archive grade' });
    expect(of('current/schemas/intake.schema.json')).toEqual({ status: 'current', grade: 'current grade' });
    const set = new SchemaSet(twice);
    expect(set.unresolvedRefs({ exact: true })).toEqual([]);
    // Nothing was matched by a name that merely fits.
    describeSchema({ schemas: set, root: 'current/schemas/intake.schema.json' });
    expect(set.warnings.filter((warning) => /by file name/.test(warning))).toEqual([]);
  });
});

describe('a copy of the package kept inside the package', () => {
  // The archived copy has the addresses of the current one.
  const index = (title: string, name: string, path: string): JsonObject => ({
    $schema: DRAFT,
    $id: `https://example.org/wren/${path}`,
    title,
    type: 'array',
    items: { type: 'object', properties: { [name]: { type: 'integer', minimum: 1, maximum: 4 } }, required: [name] },
  });

  it('leaves every table a short name, and the path of the current one names it', () => {
    const schemas: SchemaDocument[] = [
      { uri: 'file:///work/wren/baseline/baseline.schema.json', schema: index('Baseline', 'now', 'baseline/baseline.schema.json') },
      { uri: 'file:///work/wren/archive/baseline/baseline.schema.json', schema: index('Baseline', 'then', 'baseline/baseline.schema.json') },
      { uri: 'file:///work/wren/visits.schema.json', schema: index('Visits', 'visit', 'visits.schema.json') },
      { uri: 'file:///work/wren/archive/visits.schema.json', schema: index('Visits', 'old_visit', 'visits.schema.json') },
    ];
    const set = new SchemaSet(schemas);
    expect(set.findRoots().map((root) => root.name).sort()).toEqual(['archive/baseline/baseline.schema.json', 'archive/visits.schema.json', 'baseline/baseline.schema.json', 'visits.schema.json']);
    const of = (root: string): string[] => Object.keys(simulate({ schemas, root, records: 1, seed: 1 })[0]!);
    expect(of('baseline/baseline.schema.json')).toEqual(['now']);
    expect(of('./baseline/baseline.schema.json')).toEqual(['now']);
    expect(of('archive/baseline/baseline.schema.json')).toEqual(['then']);
    expect(of('visits.schema.json')).toEqual(['visit']);
    expect(of('archive/visits.schema.json')).toEqual(['old_visit']);
    // With the folder of the package in front, as the path reads on a disk: the file that lies there.
    expect(of('wren/baseline/baseline.schema.json')).toEqual(['now']);
    expect(of('/work/wren/baseline/baseline.schema.json')).toEqual(['now']);
    // A name that is the whole path of none of them is still asked about.
    expect(() => simulate({ schemas, root: 'baseline.schema.json', records: 1 })).toThrow(/names 2 schema documents/);
    // The name that a template writes down finds the table again.
    expect(specTemplate({ schemas, root: 'baseline/baseline.schema.json' }).root).toBe('baseline/baseline.schema.json');
  });
});

describe('a table that is written in parts', () => {
  const base: JsonObject = { $schema: DRAFT, type: 'array', items: { type: 'object', properties: { g1: { type: 'integer', minimum: 1, maximum: 9 }, g2: { type: 'integer', minimum: 1, maximum: 9 } }, required: ['g1', 'g2'] } };
  const alpha: SchemaDocument = { uri: 'study/alpha.schema.json', schema: { $schema: DRAFT, type: 'array', items: { type: 'object', properties: { a: { type: 'integer', minimum: 1, maximum: 9 } }, required: ['a'] } } };

  it.each<[string, SchemaDocument[]]>([
    ['another table with something added', [{ uri: 'study/gamma.schema.json', schema: { $schema: DRAFT, type: 'array', allOf: [{ $ref: 'gamma-base.json' }], minItems: 2 } }, { uri: 'study/gamma-base.json', schema: base }]],
    ['the same without saying that it is an array', [{ uri: 'study/gamma.schema.json', schema: { $schema: DRAFT, allOf: [{ $ref: 'gamma-base.json' }], minItems: 2 } }, { uri: 'study/gamma-base.json', schema: base }]],
    ['its records under allOf', [{ uri: 'study/gamma.schema.json', schema: { $schema: DRAFT, allOf: [{ items: base.items as JsonObject }], minItems: 2 } }]],
    ['records known by their required names only', [{ uri: 'study/gamma.schema.json', schema: { $schema: DRAFT, type: 'array', minItems: 2, items: { type: 'object', required: ['g1', 'g2'] } } }]],
  ])('as %s, is listed with its variables and can be simulated', (_name, gamma) => {
    const schemas = [alpha, ...gamma];
    const roots = new SchemaSet(schemas).findRoots();
    expect(roots.map((root) => [root.name, root.kind, root.variables])).toEqual([
      ['gamma.schema.json', 'table', 2],
      ['alpha.schema.json', 'table', 1],
    ]);
    // Two tables: none is simulated without a word.
    expect(() => simulate({ schemas, records: 2 })).toThrow(/describe 2 tables/);
    const records = simulate({ schemas, root: 'gamma.schema.json', records: 2, seed: 1 });
    expect(Object.keys(records[0]!).sort()).toEqual(['g1', 'g2']);
    // What the table says about itself holds: it has at least two records.
    expect(() => simulate({ schemas, root: 'gamma.schema.json', records: 1 })).toThrow(/at least 2 records/);
  });
});
