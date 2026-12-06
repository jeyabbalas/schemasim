/**
 * Robustness, property-based: a few hundred random table schemas in the schemify house style
 * (see random-schemas.ts: every one is satisfiable by construction), each simulated with no
 * specification and judged by Ajv.
 *
 * - The library must simulate every schema without error, and every record must be valid.
 * - No variable may hold a special code in a record where one of its ordinary answers would
 *   have been valid too: special codes are for where a rule calls for them.
 *
 * A schema that fails is shrunk (rules and variables are dropped while the failure remains) and
 * printed in the failure message with its generator seed, so `randomBlueprint(seed)` gives it back.
 */

import { describe, expect, it } from 'vitest';
import { SchemaSimError, createSimulator } from '../../src/index.js';
import type { Json } from '../../src/index.js';
import { judge } from './helpers.js';
import type { Row, Verdict } from './helpers.js';
import { buildDocuments, census, randomBlueprint, shrink } from './random-schemas.js';
import type { Blueprint, Field } from './random-schemas.js';

const SCHEMAS = 300;
const RECORDS = 50;
const SEED = 3;

interface Outcome {
  /** The library threw, or a record is not valid. */
  broken?: string;
  /** A special code was used where an ordinary answer would have been valid. */
  needless?: string;
}

/** Ordinary answers to try in place of a special code: the coded answers, points across the range, values seen in other records. */
function ordinaryAnswers(field: Field, rows: readonly Row[], isCode: (value: Json | undefined) => boolean): Json[] {
  const answers = new Map<string, Json>(field.values.map((value) => [JSON.stringify(value), value]));
  if (field.range) {
    const [lo, hi] = field.range;
    for (let i = 0; i <= 12; i++) {
      let point = lo + ((hi - lo) * i) / 12;
      if (field.kind === 'integer') point = Math.round(point);
      if (field.step !== undefined) point = Math.round(point / field.step) * field.step;
      answers.set(JSON.stringify(point), point);
    }
  }
  for (const row of rows) {
    const value = row[field.name];
    if (answers.size >= 30) break;
    if (value !== undefined && !isCode(value)) answers.set(JSON.stringify(value), value);
  }
  return [...answers.values()];
}

/** The first special code found in a record where an ordinary answer (or, for a missing code, "not applicable") would be valid. */
function needlessCode(blueprint: Blueprint, rows: readonly Row[], verdict: Verdict): string | undefined {
  for (const field of blueprint.fields) {
    if (!['coded', 'integer', 'number', 'text', 'date'].includes(field.kind)) continue;
    const codes = [...(field.na !== undefined ? [field.na] : []), ...field.missing];
    if (codes.length === 0) continue;
    const isCode = (value: Json | undefined): boolean => codes.some((code) => code === value);
    const answers = ordinaryAnswers(field, rows, isCode);
    for (const row of rows) {
      const value = row[field.name];
      if (value === undefined || !isCode(value)) continue;
      const better = answers.find((answer) => verdict([{ ...row, [field.name]: answer }]) === undefined);
      if (better !== undefined) {
        return `${field.name} holds the special code ${JSON.stringify(value)} in a record where the ordinary answer ${JSON.stringify(better)} would be valid: ${JSON.stringify(row)}`;
      }
      if (field.na !== undefined && value !== field.na && verdict([{ ...row, [field.name]: field.na }]) === undefined) {
        return `${field.name} holds the missing code ${JSON.stringify(value)} in a record where "not applicable" (${JSON.stringify(field.na)}) would be valid: ${JSON.stringify(row)}`;
      }
    }
  }
  return undefined;
}

function examine(blueprint: Blueprint): Outcome {
  const documents = buildDocuments(blueprint);
  let rows: Row[];
  try {
    rows = createSimulator({ schemas: documents, seed: SEED }).records(RECORDS) as Row[];
  } catch (error) {
    const kind = error instanceof SchemaSimError ? `a SchemaSimError with code "${error.code}"` : 'an unexpected error';
    return { broken: `the library threw ${kind}: ${(error as Error).message.split('\n')[0]}` };
  }
  const verdict = judge(documents);
  const problem = verdict(rows);
  if (problem !== undefined) return { broken: `a simulated record is ${problem}` };
  const needless = needlessCode(blueprint, rows, verdict);
  return needless === undefined ? {} : { needless };
}

/** The failing schemas: how many, and a report with the first three shrunk to the smallest schema that still fails. */
function report(blueprints: readonly Blueprint[], outcomes: readonly Outcome[], kind: keyof Outcome): { failing: number; text: string } {
  const failing = blueprints.filter((_, i) => outcomes[i]![kind] !== undefined);
  if (failing.length === 0) return { failing: 0, text: '' };
  const lines = [`${failing.length} of ${blueprints.length} random schemas fail (generator seeds ${failing.map((blueprint) => blueprint.seed).join(', ')}).`];
  for (const blueprint of failing.slice(0, 3)) {
    const smallest = shrink(blueprint, (candidate) => examine(candidate)[kind] !== undefined);
    const documents = buildDocuments(smallest);
    const schemas = documents.length === 1 ? documents[0]!.schema : documents;
    lines.push(`Generator seed ${blueprint.seed}: ${examine(smallest)[kind]}`, `Smallest schema that still shows it: ${JSON.stringify(schemas).slice(0, 4000)}`);
  }
  return { failing: failing.length, text: lines.join('\n\n') };
}

describe(`${SCHEMAS} random schemas, ${RECORDS} records each, no specification`, () => {
  const blueprints = Array.from({ length: SCHEMAS }, (_, i) => randomBlueprint(i + 1));
  const outcomes = blueprints.map(examine);

  it('the random schemas contain every kind of variable and every shape of rule', () => {
    const counts = census(blueprints);
    for (const kind of ['coded', 'integer', 'number', 'boolean', 'identifier', 'constant', 'text', 'date', 'codelist', 'entries', 'group', 'lookup', 'nested twice']) {
      expect(counts[kind] ?? 0, `variables of kind "${kind}"`).toBeGreaterThanOrEqual(20);
    }
    expect(counts.rules).toBeGreaterThanOrEqual(2 * SCHEMAS);
    expect(counts['presence rules']).toBeGreaterThanOrEqual(SCHEMAS / 10);
    for (const feature of ['several files', 'unique tables', '"else"', '"anyOf":[{"required"', '"allOf":[{"required"', '"not"', '"contains"', '"maxItems":0', '"dependentRequired"', '"dependentSchemas"', '"multipleOf"', '"exclusiveMinimum"', '"exclusiveMaximum"', '"$ref"', '"unevaluatedProperties"', '"type":"null"', '"format"', '"entity key"', '"time key"', '"items":{"properties"']) {
      expect(counts[feature] ?? 0, `schemas with ${feature}`).toBeGreaterThanOrEqual(10);
    }
  });

  it('every schema is simulated without error, and every record is valid', () => {
    const { failing, text } = report(blueprints, outcomes, 'broken');
    expect(failing, text).toBe(0);
  });

  it('no variable holds a special code in a record where an ordinary answer would have been valid', () => {
    const { failing, text } = report(blueprints, outcomes, 'needless');
    expect(failing, text).toBe(0);
  });

  it('every schema gives the same table again, record by record and in batches', () => {
    for (const blueprint of blueprints.slice(0, 100)) {
      if (outcomes[blueprint.seed - 1]!.broken !== undefined) continue;
      const documents = buildDocuments(blueprint);
      const table = createSimulator({ schemas: documents, seed: SEED }).records(RECORDS);
      const again = createSimulator({ schemas: documents, seed: SEED });
      expect([...again.batches(RECORDS, { batchSize: 7 })].flat(), `generator seed ${blueprint.seed}, in batches of 7`).toEqual(table);
      for (const k of [0, 17, RECORDS - 1]) expect(again.record(k), `generator seed ${blueprint.seed}, record ${k}`).toEqual(table[k]);
    }
  });
});
