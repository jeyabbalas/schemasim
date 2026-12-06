/**
 * Independent validation of what the simulator writes.
 *
 * "The schema always wins. Every record is valid against it, whatever the specification says."
 * Here that is not taken from the simulator's own validator: the records are written in every
 * format, read back with readers schemasim does not ship, and judged by Ajv (JSON Schema
 * 2020-12, the eleven files of the Juniper Ridge example) and by QuaC, the quality-control
 * tool the files are meant for.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runQuac, type QcFindings } from '@jeyabbalas/quac';
import { beforeAll, describe, expect, it } from 'vitest';
import { FORMATS, Simulator, fileExtension, simulate, type Format, type JsonObject, type SchemaDocument, type SimulationSpec } from '../../src/index.js';
import { createFileSink, simulateToFile } from '../../src/node.js';
import {
  JUNIPER_SCHEMAS,
  QUAC_SUPPORTED,
  SCALARS_SCHEMA,
  SCALARS_SPEC,
  SHAPES_SCHEMA,
  SHAPES_SPEC,
  VISITS_SCHEMA,
  VISITS_SPEC,
  ajvValidator,
  documents,
  juniperSchemas,
  juniperSpec,
  juniperValidator,
  readTable,
  temporaryDirectory,
  type Verdict,
} from './helpers.js';

/** The formats QuaC reads; it has no NDJSON input. */
const QUAC_FORMATS = ['json', 'csv', 'tsv', 'xlsx', 'parquet'] as const satisfies readonly Format[];
const VALID: Verdict = { valid: true, errors: '' };
const N = 300;

const dir = temporaryDirectory();

/** The failed schema checks as `variable[ at path]: keyword × failures`, sorted. */
function failedChecks(found: QcFindings): string[] {
  return found.schemaChecks.map((check) => `${check.variable}${check.path === null ? '' : ` at ${check.path}`}: ${check.keyword} × ${check.failures}`).sort();
}

/** Notes that say QuaC could not do its work (as opposed to remarks on the schema). */
function troubles(found: QcFindings): string[] {
  return found.notes.map((note) => note.kind).filter((kind) => kind !== 'no-rules' && kind !== 'schema-comment');
}

interface Example {
  name: string;
  spec?: SimulationSpec;
  seed: number | string;
}

const EXAMPLES: Example[] = [
  { name: 'schema only', seed: 20 },
  { name: 'with its specification', spec: juniperSpec(), seed: 2024 },
];

describe.each(EXAMPLES)('Juniper Ridge, $name', ({ name, spec, seed }) => {
  const validate = juniperValidator();
  let simulator: Simulator;
  let records: JsonObject[];

  beforeAll(() => {
    simulator = new Simulator(spec ? { schemas: juniperSchemas(), spec, seed } : { schemas: juniperSchemas(), seed });
    records = simulator.records(N);
  });

  it('simulates records that Ajv accepts as a table', () => {
    expect(records).toHaveLength(N);
    expect(validate(records)).toEqual(VALID);
  });

  it('simulates records that the simulator itself calls valid, one by one', () => {
    for (const record of records) {
      expect(simulator.isValid(record)).toBe(true);
      expect(simulator.explain(record)).toEqual([]);
    }
  });

  it.each(FORMATS)('writes %s that reads back as a valid table', async (format) => {
    const bytes = await simulator.encode(format, { records: N });
    const back = await readTable(format, bytes, simulator.columns());
    expect(back).toHaveLength(N);
    // Every variable of the example is required and its only empty value is a null the schema
    // allows, so the one empty state of the tabular formats loses nothing here.
    expect(validate(back)).toEqual(VALID);
  });

  it('gives every participant a different identifier of the documented form', () => {
    const identifiers = records.map((record) => record.participant_id as string);
    expect(new Set(identifiers).size).toBe(N);
    expect(identifiers.every((identifier) => /^JR[0-9]{6}$/.test(identifier))).toBe(true);
    // "The values come in a scrambled order, not 1, 2, 3."
    expect(identifiers.join()).not.toBe([...identifiers].sort().join());
  });

  it('stays valid for other seeds and other stretches of the record numbers', () => {
    // Fitting the models of the specification anew takes most of a second: one other seed is enough there.
    for (const other of spec ? [7] : [1, 7, 'a text seed']) {
      const options = spec ? { schemas: juniperSchemas(), spec, seed: other } : { schemas: juniperSchemas(), seed: other };
      expect(validate(simulate({ ...options, records: 120 })), String(other)).toEqual(VALID);
    }
    expect(validate(simulator.records(150, 100_000))).toEqual(VALID);
  });

  it('stays valid when the proof of each record is switched off', () => {
    // `validate: false` skips the check, not the rules: the records are built to be valid.
    const unproven = new Simulator(spec ? { schemas: juniperSchemas(), spec, seed, validate: false } : { schemas: juniperSchemas(), seed, validate: false });
    expect(validate(unproven.records(1000))).toEqual(VALID);
  });

  describe.skipIf(!QUAC_SUPPORTED)('by QuaC', () => {
    it.each(QUAC_FORMATS)('has nothing wrong in the %s file', async (format) => {
      const output = join(dir, `juniper-${name.replace(/\W+/g, '-')}${fileExtension(format)}`);
      expect(await simulator.write(format, createFileSink(output), { records: N })).toBe(N);
      const { findings } = await runQuac({ dataset: output, schema: [JUNIPER_SCHEMAS], report: false });
      expect(findings.dataset).toMatchObject({ format, records: N, variables: 60 });
      expect(failedChecks(findings)).toEqual([]);
      expect(findings.overview).toMatchObject({
        records: N,
        recordsWithErrors: 0,
        schemaChecksFailed: 0,
        missingVariables: { required: 0, optional: 0 },
        columnsNotInSchema: 0,
      });
      expect(troubles(findings)).toEqual([]);
    });
  });
});

describe('the validators used here', () => {
  // "No findings" means something only if findings are made when there is something to find.
  const validate = juniperValidator();
  let simulator: Simulator;
  let spoilt: JsonObject[];

  beforeAll(() => {
    simulator = new Simulator({ schemas: juniperSchemas(), seed: 20 });
    spoilt = simulator.records(50);
    spoilt[0]!.enrolment_site = 99; // not one of the site codes
    const neverSmoked = spoilt.find((record, i) => i > 0 && record.smoking_status === -666);
    expect(neverSmoked).toBeDefined();
    neverSmoked!.smoking_status = 1; // a skip rule says "not applicable" here
  });

  it('Ajv rejects a table with two planted defects, and the simulator points at the same records', () => {
    expect(validate(spoilt).valid).toBe(false);
    const invalid = spoilt.filter((record) => !validate([record]).valid);
    expect(invalid).toHaveLength(2);
    expect(spoilt.filter((record) => !simulator.isValid(record))).toEqual(invalid);
    for (const record of invalid) expect(simulator.explain(record).length).toBeGreaterThan(0);
    expect(simulator.explain(spoilt[0]!)[0]).toMatchObject({ message: expect.stringMatching(/./) as unknown });
  });

  it.skipIf(!QUAC_SUPPORTED)('QuaC reports both planted defects', async () => {
    const dataset = join(dir, 'spoilt.json');
    writeFileSync(dataset, JSON.stringify(spoilt));
    const { findings } = await runQuac({ dataset, schema: [JUNIPER_SCHEMAS], report: false });
    expect(findings.overview.recordsWithErrors).toBe(2);
    expect(failedChecks(findings).length).toBeGreaterThanOrEqual(2);
  });
});

// ---------------------------------------------------------------------------------------------
// Inline schemas: nested lists, mixed number and text codes, awkward text
// ---------------------------------------------------------------------------------------------

interface Inline {
  name: string;
  schema: { $id: string };
  spec: SimulationSpec;
  seed: number | string;
  /** Failed checks QuaC must report for the formats with one empty state, given the records. */
  emptyState?: (records: JsonObject[]) => string[];
}

const INLINE: Inline[] = [
  { name: 'visits', schema: VISITS_SCHEMA, spec: VISITS_SPEC, seed: 11 },
  {
    name: 'scalars',
    schema: SCALARS_SCHEMA,
    spec: SCALARS_SPEC,
    seed: 'scalars',
    // An empty string is a level of "blank"; CSV, TSV and Excel cannot tell it from no value,
    // and the variable is required. This is the documented limit of those formats.
    emptyState: (records) => [`blank: required × ${records.filter((record) => record.blank === '').length}`],
  },
  { name: 'shapes', schema: SHAPES_SCHEMA, spec: SHAPES_SPEC, seed: 5 },
];

describe.each(INLINE)('an inline schema: $name', ({ name, schema, spec, seed, emptyState }) => {
  const schemas = (): SchemaDocument[] => documents(schema, `${name}.schema.json`);
  const validate = ajvValidator([schema], schema.$id);
  let simulator: Simulator;
  let records: JsonObject[];
  let schemaDirectory: string;

  beforeAll(() => {
    simulator = new Simulator({ schemas: schemas(), spec, seed });
    records = simulator.records(N);
    schemaDirectory = join(dir, `${name}-schema`);
    mkdirSync(schemaDirectory, { recursive: true });
    writeFileSync(join(schemaDirectory, `${name}.schema.json`), JSON.stringify(schema));
  });

  it('simulates records that Ajv accepts as a table', () => {
    expect(validate(records)).toEqual(VALID);
    for (const record of records) expect(simulator.isValid(record)).toBe(true);
  });

  it.each(['json', 'ndjson'] as const)('writes %s that reads back as a valid table', async (format) => {
    // These two keep "absent" apart from null, so the file must validate as it is.
    const output = join(dir, `${name}${fileExtension(format)}`);
    await simulateToFile({ schemas: schemas(), spec, seed, records: N, output });
    const back = await readTable(format, new Uint8Array(readFileSync(output)), simulator.columns());
    expect(back).toEqual(records);
    expect(validate(back)).toEqual(VALID);
  });

  describe.skipIf(!QUAC_SUPPORTED)('by QuaC', () => {
    it.each(QUAC_FORMATS)('has nothing wrong in the %s file beyond what the format cannot hold', async (format) => {
      const output = join(dir, `${name}-quac${fileExtension(format)}`);
      await simulateToFile({ schemas: schemas(), spec, seed, records: N, output });
      const { findings } = await runQuac({ dataset: output, schema: [schemaDirectory], report: false });
      expect(findings.dataset).toMatchObject({ format, records: N });
      const oneEmptyState = format === 'csv' || format === 'tsv' || format === 'xlsx';
      expect(failedChecks(findings)).toEqual(oneEmptyState && emptyState ? emptyState(records) : []);
      expect(findings.overview.columnsNotInSchema).toBe(0);
      expect(findings.overview.missingVariables.required).toBe(0);
      expect(troubles(findings)).toEqual([]);
    });
  });
});
