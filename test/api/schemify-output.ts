/**
 * A made-up study as schemify hands it over: the schema files of its tables in the middle of
 * everything else such a folder holds. Two layouts are written, the ones found in the wild:
 *
 * - `package`: the schema package itself (schemify 1.x). Tables and `common/` at the top, beside
 *   `examples/` of toy data, web pages, vendored scripts, Markdown, CSV and Python tools.
 * - `workspace`: a whole workspace (schemify 2.x). The package sits in `package/`, its schemas in
 *   `package/schemas/`, beside project state, an inbox, source extracts and a website.
 *
 * Nothing here is taken from a real study. What matters is the JSON that is *not* a schema:
 * lists of toy records, ledgers, project state, and files that use the words of JSON Schema
 * for other things (an inbox with `items`, a project file with `"type": "study"`).
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { JsonObject, PackageFile } from '../../src/index.js';

const DRAFT = 'https://json-schema.org/draft/2020-12/schema';
export const MARLOW_BASE = 'https://schemas.example.org/marlow-vale';

/** The tables of the study: its baseline questionnaire, and a visit table that is optional. */
export type MarlowTable = 'baseline' | 'visits';

const defs: JsonObject = {
  $schema: DRAFT,
  $id: `${MARLOW_BASE}/common/defs.json`,
  title: 'Marlow Vale Health Study — shared definitions',
  $defs: {
    participant_id: { type: 'string', pattern: '^MV-[0-9]{5}$' },
    not_applicable: { const: -6, title: 'Not applicable (skipped by design)', 'x-value-kind': 'sentinel' },
    refused: { const: -9, title: 'Refused', 'x-value-kind': 'sentinel' },
    no: { const: 0, title: 'No' },
    yes: { const: 1, title: 'Yes' },
  },
};

const baseline: JsonObject = {
  $schema: DRAFT,
  $id: `${MARLOW_BASE}/baseline/baseline.schema.json`,
  title: 'Marlow Vale — Baseline',
  description: 'Array of baseline records. One element is one participant.',
  type: 'array',
  minItems: 1,
  items: {
    type: 'object',
    allOf: [{ $ref: 'categories/about_you.json' }, { $ref: 'categories/smoking.json' }],
    unevaluatedProperties: false,
  },
};

const aboutYou: JsonObject = {
  $schema: DRAFT,
  $id: `${MARLOW_BASE}/baseline/categories/about_you.json`,
  title: 'About you',
  type: 'object',
  'x-variable-group': 'about_you',
  properties: {
    participant_id: { title: 'Participant identifier', 'x-role': 'primary key', $ref: '../../common/defs.json#/$defs/participant_id' },
    age: { title: 'Age at enrolment', 'x-unit': 'years', type: 'integer', minimum: 40, maximum: 79 },
    sex: { title: 'Sex', oneOf: [{ const: 1, title: 'Female' }, { const: 2, title: 'Male' }] },
  },
  required: ['participant_id', 'age', 'sex'],
};

const smoking: JsonObject = {
  $schema: DRAFT,
  $id: `${MARLOW_BASE}/baseline/categories/smoking.json`,
  title: 'Smoking',
  type: 'object',
  'x-variable-group': 'smoking',
  properties: {
    ever_smoked: {
      title: 'Ever smoked',
      oneOf: [{ $ref: '../../common/defs.json#/$defs/no' }, { $ref: '../../common/defs.json#/$defs/yes' }, { $ref: '../../common/defs.json#/$defs/refused' }],
    },
    cigarettes_per_day: {
      title: 'Cigarettes per day',
      oneOf: [{ type: 'integer', minimum: 1, maximum: 60 }, { $ref: '../../common/defs.json#/$defs/not_applicable' }],
    },
  },
  required: ['ever_smoked', 'cigarettes_per_day'],
  allOf: [
    {
      $comment: 'Skip pattern: those who never smoked, or would not say, were not asked how much.',
      if: { required: ['ever_smoked'], properties: { ever_smoked: { enum: [0, -9] } } },
      then: { properties: { cigarettes_per_day: { const: -6 } } },
    },
    {
      $comment: 'Applicability: ever-smokers were asked, so their answer is never "not applicable".',
      if: { required: ['ever_smoked'], properties: { ever_smoked: { const: 1 } } },
      then: { properties: { cigarettes_per_day: { not: { const: -6 } } } },
    },
  ],
};

const visits: JsonObject = {
  $schema: DRAFT,
  $id: `${MARLOW_BASE}/visits/visits.schema.json`,
  title: 'Marlow Vale — Clinic visits',
  description: 'Array of visit records. One element is one clinic visit of one participant.',
  type: 'array',
  minItems: 1,
  items: {
    type: 'object',
    allOf: [{ $ref: 'categories/visit.json' }],
    unevaluatedProperties: false,
  },
};

const visit: JsonObject = {
  $schema: DRAFT,
  $id: `${MARLOW_BASE}/visits/categories/visit.json`,
  title: 'Visit',
  type: 'object',
  'x-variable-group': 'visit',
  properties: {
    participant_id: { title: 'Participant identifier', $ref: '../../common/defs.json#/$defs/participant_id' },
    visit_number: { title: 'Visit number', type: 'integer', minimum: 1, maximum: 8 },
    systolic_bp: { title: 'Systolic blood pressure', 'x-unit': 'mmHg', oneOf: [{ type: 'integer', minimum: 80, maximum: 220 }, { $ref: '../../common/defs.json#/$defs/refused' }] },
    attended: { title: 'Attended', oneOf: [{ $ref: '../../common/defs.json#/$defs/no' }, { $ref: '../../common/defs.json#/$defs/yes' }] },
  },
  required: ['participant_id', 'visit_number', 'systolic_bp', 'attended'],
};

/** The schema files, by their path inside the folder of the schemas. */
export function marlowSchemas(tables: readonly MarlowTable[] = ['baseline']): Record<string, JsonObject> {
  const files: Record<string, JsonObject> = { 'common/defs.json': defs };
  if (tables.includes('baseline')) {
    files['baseline/baseline.schema.json'] = baseline;
    files['baseline/categories/about_you.json'] = aboutYou;
    files['baseline/categories/smoking.json'] = smoking;
  }
  if (tables.includes('visits')) {
    files['visits/visits.schema.json'] = visits;
    files['visits/categories/visit.json'] = visit;
  }
  return files;
}

const toyValid = [
  { participant_id: 'MV-00001', age: 52, sex: 1, ever_smoked: 0, cigarettes_per_day: -6 },
  { participant_id: 'MV-00002', age: 67, sex: 2, ever_smoked: 1, cigarettes_per_day: 15 },
];
const toyInvalid = [{ participant_id: 'MV-1', age: 12, sex: 3, ever_smoked: 0, cigarettes_per_day: 20 }];

/** A specification written for the baseline table, the way `schemasim init` starts one. */
export const MARLOW_SPEC: JsonObject = {
  $schema: 'https://jeyabbalas.github.io/schemasim/spec.schema.json',
  records: 40,
  seed: 11,
  variables: { age: { mean: 58, sd: 8 }, ever_smoked: { probabilities: { '1': 0.4, '0': 0.55 } } },
};

export interface OutputOptions {
  tables?: readonly MarlowTable[];
  /** Also keep a specification beside the schemas. */
  spec?: boolean;
}

/**
 * Every file of the folder, by its path below the folder: an object or a list is written as
 * JSON, text as it is. `schemas` says where the schema files are below the folder.
 */
export function schemifyOutput(layout: 'package' | 'workspace', options: OutputOptions = {}): { files: Record<string, unknown>; schemas: string } {
  const tables = options.tables ?? ['baseline'];
  const files: Record<string, unknown> = {};
  const schemas = layout === 'package' ? '' : 'package/schemas/';
  for (const [path, schema] of Object.entries(marlowSchemas(tables))) files[`${schemas}${path}`] = schema;

  if (layout === 'package') {
    Object.assign(files, {
      'README.md': '# Marlow Vale Health Study\n\nThe schema package of a made-up study.\n',
      'DECISIONS.md': '# Decisions\n\n- D001: ages are whole years.\n',
      'PROGRESS.md': '# Progress\n\n2 of 2 sections converted.\n',
      'SOURCES.md': '# Sources\n\n- S01: the data dictionary.\n',
      'VARIABLES.csv': 'variable,section\nparticipant_id,about_you\nage,about_you\n',
      'dictionary.html': '<!doctype html><title>Data dictionary</title><script src="assets/json-schema-data-dictionary.global.js"></script>\n',
      'playground.html': '<!doctype html><title>Playground</title>\n',
      'assets/VERSION': '1.4.0\n',
      'assets/embed-worker.js': 'self.onmessage = () => {};\n',
      'assets/json-schema-data-dictionary.global.js': 'var DataDictionary = { "type": "not JSON at all" };\n',
      'assets/schema-pages.css': 'body { margin: 0; }\n',
      'assets/vendor/MANIFEST.sha256': '0000  ajv-2020.mjs\n',
      'assets/vendor/ajv-2020.mjs': 'export default {};\n',
      'tools/validate.py': 'print("ok")\n',
      'tools/requirements.txt': 'jsonschema>=4.18\n',
      // What a package lists about itself: an object that describes nothing.
      'manifest.json': { package: 'marlow-vale', study: 'Marlow Vale Health Study', generated: '2026-01-05', tables, sentinels: [-6, -9], entrypoints: tables.map((table) => `${table}/${table}.schema.json`) },
      '.DS_Store': '\u0000\u0000\u0000\u0001Bud1',
    });
    const toy = tables.length > 1 ? (table: string) => `examples/${table}/` : () => 'examples/';
    for (const table of tables) {
      files[`${toy(table)}toy_valid.json`] = table === 'baseline' ? toyValid : [{ participant_id: 'MV-00001', visit_number: 1, systolic_bp: 128, attended: 1 }];
      files[`${toy(table)}toy_invalid.json`] = table === 'baseline' ? toyInvalid : [{ participant_id: 'MV-00001', visit_number: 0, systolic_bp: 20, attended: 4 }];
      files[`${toy(table)}toy_invalid_ledger.json`] = { $comment: 'What is wrong in toy_invalid.json, row by row.', rowIndexBase: 0, violations: [{ row: 0, column: 'age' }] };
    }
  } else {
    Object.assign(files, {
      'index.html': '<!doctype html><title>Marlow Vale — schemify</title>\n',
      'START-HERE.md': '# Start here\n',
      '.gitignore': 'state/server.log\n',
      // Hidden folders are never entered, whatever they hold.
      '.git/config': '[core]\n',
      '.git/description.json': { type: 'array', items: { type: 'object' } },
      'site/app.js': 'window.app = {};\n',
      'site/schemify.css': 'body { margin: 0; }\n',
      'site/data/state.js': 'window.STATE = { "tables": [] };\n',
      // Project state: objects that use everyday words, some of them words of JSON Schema.
      'state/project.json': { version: 2, type: 'study', study: 'Marlow Vale Health Study', slug: 'marlow-vale', idBase: MARLOW_BASE, tables: tables.map((table) => ({ id: table, title: table })), required: true },
      'state/checks.json': { ok: true, headline: 'All checks pass.', counts: { errors: 0, warnings: 0 }, rules: [], fixtures: [] },
      'state/toy-checks.json': { a1b2c3: { ok: true }, d4e5f6: { ok: true } },
      'state/ledger.jsonl': '{"type":"session","event":"open"}\n{"type":"session","event":"close"}\n',
      'state/variables.csv': 'variable,topic\nage,about_you\n',
      // What the website sent back: "items" is a list of answers here, not a schema.
      'inbox/done/20260105T101500Z-0a1b2c.json': { inbox: 1, study: 'Marlow Vale Health Study', submittedAt: '2026-01-05T10:15:00Z', items: [{ kind: 'answer', question: 'Q1', answer: 'yes' }, { kind: 'comment', text: 'Looks right.' }] },
      'inbox/done/20260106T090000Z-3d4e5f.json': { inbox: 1, study: 'Marlow Vale Health Study', submittedAt: '2026-01-06T09:00:00Z', items: [] },
      'alignment/A01.json': { containsData: false, generatedAt: '2026-01-07', overview: { records: 0 }, rules: [] },
      'sources/marlow_dictionary.xlsx': 'PK\u0003\u0004 not really a workbook',
      'sources/S01/DIGEST.md': '# Digest\n',
      'sources/S01/extract/manifest.json': { ok: true, source: 'marlow_dictionary.xlsx', id: 'S01', kind: 'xlsx', files: ['sheet-01-variables.csv'] },
      'sources/S01/extract/sheets.json': [{ name: 'Variables', rows: 12 }],
      'tools/serve.py': 'print("serving")\n',
      'package/README.md': '# Marlow Vale Health Study — schema package\n',
      'package/PROVENANCE.md': '# Provenance\n',
      'package/provenance.json': { study: 'Marlow Vale Health Study', generatedAt: '2026-01-07', sources: [{ id: 'S01' }], decisions: [] },
      'package/dictionary.html': '<!doctype html><title>Data dictionary</title>\n',
      'package/assets/embed-worker.js': 'self.onmessage = () => {};\n',
      'package/assets/schemify.css': 'body { margin: 0; }\n',
      'package/tools/validate.py': 'print("ok")\n',
      'package/tools/requirements.txt': 'jsonschema>=4.18\n',
    });
    for (const table of tables) {
      files[`package/toy-data/${table}/valid.json`] = table === 'baseline' ? toyValid : [{ participant_id: 'MV-00001', visit_number: 1, systolic_bp: 128, attended: 1 }];
      files[`package/toy-data/${table}/invalid.json`] = table === 'baseline' ? toyInvalid : [{ participant_id: 'MV-00001', visit_number: 0, systolic_bp: 20, attended: 4 }];
      files[`package/toy-data/${table}/invalid-ledger.json`] = { violations: [{ row: 0, column: 'age' }] };
      files[`package/toy-data/${table}/valid.csv`] = 'participant_id,age\nMV-00001,52\n';
    }
  }
  if (options.spec) files['marlow-vale.spec.json'] = MARLOW_SPEC;
  return { files, schemas };
}

/** The text a file is written with. */
function textOf(content: unknown): string {
  return typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`;
}

/** Write the folder to disk; returns the directory. */
export function writeOutput(directory: string, files: Record<string, unknown>): string {
  for (const [path, content] of Object.entries(files)) {
    const file = join(directory, ...path.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, textOf(content));
  }
  return directory;
}

/**
 * The folder the way a browser hands it over after "Choose a folder…": every file with its
 * path, the name of the chosen folder first, and its text. The page reads `.json` files only
 * and stays out of hidden folders; so does this.
 */
export function asChosenFolder(folder: string, files: Record<string, unknown>): PackageFile[] {
  return Object.entries(files)
    .filter(([path]) => /\.json$/i.test(path) && !path.split('/').some((segment) => segment.startsWith('.')))
    .map(([path, content]) => ({ uri: `${folder}/${path}`, text: textOf(content) }));
}
