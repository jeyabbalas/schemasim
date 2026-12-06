/**
 * Acceptance by QuaC (@jeyabbalas/quac), the schema-driven quality-control tool the
 * written files are meant to pass: a table that is valid against its JSON Schema must be
 * read back as valid from every format QuaC ingests, and a table with known defects must
 * have exactly those defects reported from every format — which is what makes "no
 * findings" meaningful.
 *
 * The fixture is a small schemify-style schema set (an index file composing category
 * files, shared sentinel codes, nested values) with hand-written records.
 */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runQuac, type QcFindings } from '@jeyabbalas/quac';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { encodeTable, fileExtension, type Column, type ColumnType, type Format } from '../../src/io/index.js';
import type { JsonObject } from '../../src/json.js';
import { columns, records } from './fixtures/records.js';
import { decode, temporaryDirectory } from './helpers.js';

const SCHEMAS = fileURLToPath(new URL('./fixtures/schemas', import.meta.url));
const INDEX = 'https://example.org/schemasim-io/participants/participants.schema.json';

/** The formats QuaC reads. It has no NDJSON input; that format is checked against the records directly. */
const QUAC_FORMATS = ['json', 'csv', 'tsv', 'xlsx', 'parquet'] as const satisfies readonly Format[];

/** QuaC runs on Node 24 or newer. */
const supported = Number(process.versions.node.split('.')[0]) >= 24;

const dir = temporaryDirectory();

/** Write the table in one format and return what QuaC finds in the file. */
async function findings(
  name: string,
  format: Format,
  rows: JsonObject[],
  tableColumns: Column[] = columns,
  schema: string = SCHEMAS,
): Promise<QcFindings> {
  const dataset = join(dir, `${name}${fileExtension(format)}`);
  writeFileSync(dataset, await encodeTable(format, rows, tableColumns));
  const result = await runQuac({ dataset, schema: [schema], report: false });
  return result.findings;
}

/** The failed schema checks as `variable[ at path]: keyword × failures`, sorted. */
function failedChecks(found: QcFindings): string[] {
  return found.schemaChecks
    .map((check) => `${check.variable}${check.path === null ? '' : ` at ${check.path}`}: ${check.keyword} × ${check.failures}`)
    .sort();
}

/** A deep copy of the fixture records with one change applied to each of seven records. */
function defectiveRecords(): JsonObject[] {
  const copy = structuredClone(records);
  const record = (id: string): JsonObject => copy.find((candidate) => candidate.participant_id === id)!;
  record('P0001').site_code = '003'; // not one of the site codes
  record('P0002').consented = null; // a required boolean left empty
  record('P0003').household_size_text = 'three'; // does not match the pattern
  record('P0004').education = 2; // not one of the codes
  (record('P0001').visits as JsonObject[])[0]!.systolic_bp = 20; // below the range and not a sentinel
  record('P0005').conditions = [1, 1]; // repeated item
  (record('P0006').address as JsonObject).postal_code = '123'; // does not match the pattern
  return copy;
}

function withType(name: string, type: ColumnType): Column[] {
  return columns.map((column) => (column.name === name ? { name, type } : column));
}

describe('the fixture', () => {
  it('holds twenty records that are valid against the schema', () => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    const files = readdirSync(SCHEMAS, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.json'));
    expect(files).toHaveLength(5);
    for (const file of files) ajv.addSchema(JSON.parse(readFileSync(join(SCHEMAS, file), 'utf8')) as object);
    const validate = ajv.getSchema(INDEX)!;
    expect(validate(records), JSON.stringify(validate.errors)).toBe(true);
    expect(records).toHaveLength(20);
    expect(validate(defectiveRecords())).toBe(false);
    expect(new Set(records.flatMap((record) => Object.keys(record)))).toEqual(new Set(columns.map((column) => column.name)));
  });

  it('survives NDJSON unchanged, line by line', async () => {
    const lines = decode(await encodeTable('ndjson', records, columns)).split('\n');
    expect(lines.pop()).toBe('');
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual(records);
  });
});

describe.skipIf(!supported)('QuaC', () => {
  for (const format of QUAC_FORMATS) {
    it(`finds nothing wrong with the valid table written as ${format}`, async () => {
      const found = await findings('valid', format, records);
      expect(found.dataset).toMatchObject({ format, records: 20, variables: 13 });
      expect(failedChecks(found)).toEqual([]);
      expect(found.overview).toMatchObject({
        records: 20,
        recordsWithErrors: 0,
        recordsWithWarnings: 0,
        schemaChecksFailed: 0,
        missingVariables: { required: 0, optional: 0 },
        columnsNotInSchema: 0,
      });
      // The only remark is that no QC rules were given: nothing was skipped or left unchecked.
      expect(found.notes.map((note) => note.kind)).toEqual(['no-rules']);
    });

    it(`reports each of seven planted defects in the table written as ${format}`, async () => {
      const found = await findings('defective', format, defectiveRecords());
      expect(failedChecks(found)).toEqual([
        'address at address.postal_code: pattern × 1',
        'conditions: uniqueItems × 1',
        // An empty cell is a missing value; only JSON can hold a null that is of the wrong type.
        `consented: ${format === 'json' ? 'type' : 'required'} × 1`,
        'education: oneOf × 1',
        'household_size_text: pattern × 1',
        'site_code: oneOf × 1',
        'visits at visits[].systolic_bp: anyOf × 1',
      ]);
      expect(found.overview.recordsWithErrors).toBe(6);
    });
  }

  describe('cells in CSV, TSV and Excel', () => {
    it('are typed by what the schema allows, not by how the cell was written', async () => {
      // A number where the schema wants text, and text where it wants a number: both are
      // read as the schema's type. (JSON and Parquet carry real types and are held to them.)
      const swapped = records.map((record) => ({
        ...record,
        household_size_text: Number(record.household_size_text),
        age: String(record.age),
      }));
      const swappedColumns = withType('household_size_text', { type: 'int32' }).map((column) =>
        column.name === 'age' ? { name: 'age', type: { type: 'string' as const } } : column,
      );
      for (const format of ['csv', 'tsv', 'xlsx'] as const) {
        expect(failedChecks(await findings('swapped', format, swapped, swappedColumns)), format).toEqual([]);
      }
      expect(failedChecks(await findings('swapped', 'json', swapped, swappedColumns))).toEqual([
        'age: anyOf × 20',
        'household_size_text: type × 20',
      ]);
    });

    it('cannot hold an empty string: it reads as a missing value', async () => {
      const schema = join(dir, 'labels-schema');
      mkdirSync(schema);
      writeFileSync(
        join(schema, 'labels.schema.json'),
        JSON.stringify({
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          $id: 'https://example.org/schemasim-io/labels.schema.json',
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, label: { type: 'string' } },
            required: ['id', 'label'],
            additionalProperties: false,
          },
        }),
      );
      const rows: JsonObject[] = [{ id: 'a', label: '' }, { id: 'b', label: 'text' }];
      const labelColumns: Column[] = [
        { name: 'id', type: { type: 'string' } },
        { name: 'label', type: { type: 'string' } },
      ];
      for (const format of QUAC_FORMATS) {
        const found = await findings('labels', format, rows, labelColumns, schema);
        const expected = format === 'json' || format === 'parquet' ? [] : ['label: required × 1'];
        expect(failedChecks(found), format).toEqual(expected);
      }
    });
  });

  describe('Parquet column types', () => {
    it('needs a json column where numbers and text share a variable', async () => {
      // As text, the codes 0 and 1 come back as "0" and "1", which the schema does not allow.
      const asText = records.map((record) => ({ ...record, education: String(record.education) }));
      const found = await findings('mixed-as-text', 'parquet', asText, withType('education', { type: 'string' }));
      expect(failedChecks(found)).toEqual(['education: oneOf × 13']);
    });

    it('needs a string column for text that spells a number', async () => {
      const asNumbers = records.map((record) => ({ ...record, household_size_text: Number(record.household_size_text) }));
      const found = await findings('text-as-number', 'parquet', asNumbers, withType('household_size_text', { type: 'int32' }));
      expect(failedChecks(found)).toEqual(['household_size_text: type × 20']);
    });

    it('accepts integers stored as int64 or double', async () => {
      for (const type of ['int64', 'double'] as const) {
        const integers = columns.map((column) => (column.type.type === 'int32' ? { name: column.name, type: { type } } : column));
        expect(failedChecks(await findings(`integers-as-${type}`, 'parquet', records, integers))).toEqual([]);
      }
    });

    it('accepts every column stored as json', async () => {
      const allJson = columns.map((column) => ({ name: column.name, type: { type: 'json' as const } }));
      expect(failedChecks(await findings('all-json', 'parquet', records, allJson))).toEqual([]);
    });
  });
});
