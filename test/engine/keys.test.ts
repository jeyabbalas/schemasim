/**
 * Identifiers and keys, with no specification:
 *
 * - a variable of the table with `x-role: "primary key"` is different in every record, and
 *   asking for more records than it has values is a usage error that says so;
 * - inside the entries of a list, an `x-role: "entity key"` numbers the entries 1, 2, 3 ... and
 *   an `x-role: "time key"` never goes backwards along the list;
 * - a table declared with `uniqueItems` has no two equal records.
 */

import { describe, expect, it } from 'vitest';
import { SchemaSimError } from '../../src/index.js';
import type { JsonObject } from '../../src/index.js';
import { coded, column, countWhere, draw, drawValid, integer, simulator, survey, thrownBy, yesNo } from './helpers.js';
import type { Row } from './helpers.js';

const PRIMARY = { 'x-role': 'primary key' } as const;

describe('a primary key is different in every record', () => {
  it('an identifier written as a pattern: 20,000 participants, 20,000 identifiers', () => {
    const schema = survey({ participant_id: { type: 'string', pattern: '^JR[0-9]{6}$', ...PRIMARY }, sex: coded({ 1: 'Male', 2: 'Female' }) });
    const ids = column(drawValid(schema, 20_000), 'participant_id') as string[];
    expect(new Set(ids).size).toBe(20_000);
    expect(ids.every((id) => /^JR[0-9]{6}$/.test(id))).toBe(true);
  });

  it('a whole-number identifier: asking for as many records as it has values uses each value once', () => {
    const schema = survey({ household: { type: 'integer', minimum: 1, maximum: 500, ...PRIMARY }, size: integer(1, 8) });
    const ids = column(drawValid(schema, 500), 'household') as number[];
    expect([...ids].sort((a, b) => a - b)).toEqual(Array.from({ length: 500 }, (_, i) => i + 1));
  });

  it('an identifier of digits held as text: all 10,000 four-digit codes can be used', () => {
    const schema = survey({ sample_code: { type: 'string', pattern: '^[0-9]{4}$', ...PRIMARY } });
    expect(new Set(column(draw(schema, 10_000), 'sample_code')).size).toBe(10_000);
  });

  it('an identifier declared through $ref, with the role beside the $ref or in the definition', () => {
    const schema: JsonObject = {
      ...survey({ person: { $ref: '#/$defs/person_id', ...PRIMARY }, visit_count: integer(0, 9) }),
      $defs: { person_id: { type: 'string', pattern: '^[A-Z]{2}[0-9]{3}$' } },
    };
    expect(new Set(column(drawValid(schema, 3000), 'person')).size).toBe(3000);
    const inDefinition: JsonObject = {
      ...survey({ person: { $ref: '#/$defs/person_id' }, visit_count: integer(0, 9) }),
      $defs: { person_id: { type: 'string', pattern: '^[A-Z]{2}[0-9]{3}$', ...PRIMARY } },
    };
    expect(new Set(column(drawValid(inDefinition, 3000), 'person')).size).toBe(3000);
  });

  it('an entity key of a table that has no time key identifies the record too', () => {
    const schema = survey({ person: { type: 'integer', minimum: 1, maximum: 5000, 'x-role': 'entity key' }, treated: yesNo() });
    expect(new Set(column(drawValid(schema, 4000), 'person')).size).toBe(4000);
  });

  it('asking for more records than the key has values is a usage error that names the key and the numbers', () => {
    const schema = survey({ bed: { type: 'integer', minimum: 1, maximum: 5, ...PRIMARY }, occupied: yesNo() });
    expect(simulator(schema).records(5)).toHaveLength(5);
    const error = thrownBy(() => simulator(schema).records(6));
    expect(error).toBeInstanceOf(SchemaSimError);
    expect((error as SchemaSimError).code).toBe('usage');
    expect((error as SchemaSimError).message).toMatch(/\b6\b.*\bbed\b.*\b5\b/s);
  });

  it('asking for the one record after the last key value is a usage error, not a repeated key', () => {
    const schema = survey({ bed: { type: 'integer', minimum: 1, maximum: 5, ...PRIMARY }, occupied: yesNo() });
    // Records 0 to 4 use up the five beds; there is no record 5.
    const error = thrownBy(() => simulator(schema).record(5));
    expect(error, 'record(5) returned a record').toBeInstanceOf(SchemaSimError);
    expect((error as SchemaSimError).code).toBe('usage');
  });

  const SITES = Array.from({ length: 20 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);

  it.each([
    ['enum', { enum: SITES, ...PRIMARY }],
    ['oneOf of labelled constants', { oneOf: SITES.map((site, i) => ({ const: site, title: `Study site ${i + 1}` })), ...PRIMARY }],
  ])('a primary key written as a list of codes (%s) is different in every record', (_form, site) => {
    // One record per study site: 20 sites, 20 records.
    const rows = drawValid(survey({ site, beds: integer(10, 900) }), 20);
    expect(new Set(column(rows, 'site')).size).toBe(20);
  });

  it('asking for more records than a coded key has codes is a usage error', () => {
    const schema = survey({ site: { enum: SITES, ...PRIMARY }, beds: integer(10, 900) });
    const error = thrownBy(() => simulator(schema).records(21));
    expect(error, 'records(21) returned a table').toBeInstanceOf(SchemaSimError);
    expect((error as SchemaSimError).code).toBe('usage');
  });
});

describe('keys inside the entries of a list', () => {
  const visit = (extra: JsonObject = {}): JsonObject => ({
    type: 'object',
    properties: {
      visit_number: { type: 'integer', minimum: 1, maximum: 10, 'x-role': 'entity key' },
      visit_date: { type: 'string', format: 'date', 'x-role': 'time key' },
      systolic: integer(90, 180),
      ...extra,
    },
    required: ['visit_number', 'visit_date', 'systolic', ...Object.keys(extra)],
    additionalProperties: false,
  });
  const schema = survey({ participant_id: { type: 'string', pattern: '^P[0-9]{5}$', ...PRIMARY }, visits: { type: 'array', maxItems: 6, items: visit() } });
  const rows = drawValid(schema, 3000);
  const visits = (row: Row): Row[] => row.visits as Row[];

  it('an entity key numbers the entries 1, 2, 3 ... in every record', () => {
    for (const row of rows) expect(visits(row).map((entry) => entry.visit_number)).toEqual(visits(row).map((_, i) => i + 1));
    // By default a list gets from its minimum up to five more entries: here none to five visits.
    expect(Math.max(...rows.map((row) => visits(row).length))).toBe(5);
  });

  it('a time key never goes backwards along the list', () => {
    const backwards = countWhere(rows, (row) => visits(row).some((entry, i, all) => i > 0 && (entry.visit_date as string) < (all[i - 1]!.visit_date as string)));
    expect(backwards).toBe(0);
    // The dates are not all the same: the lists do move forward in time.
    expect(countWhere(rows, (row) => visits(row).length > 1 && visits(row)[0]!.visit_date !== visits(row).at(-1)!.visit_date)).toBeGreaterThan(rows.length / 2);
  });

  it('a time key held as a number (age at the event) never goes backwards either', () => {
    const event = { type: 'object', properties: { age_at_event: { type: 'integer', minimum: 40, maximum: 90, 'x-role': 'time key' }, kind: { enum: ['mi', 'stroke', 'fracture'] } }, required: ['age_at_event', 'kind'], additionalProperties: false };
    const sample = drawValid(survey({ events: { type: 'array', minItems: 2, maxItems: 5, items: event } }), 3000);
    const ages = sample.map((row) => (row.events as Row[]).map((entry) => entry.age_at_event as number));
    expect(countWhere(ages, (list) => list.some((age, i) => i > 0 && age < list[i - 1]!))).toBe(0);
    expect(countWhere(ages, (list) => list[0]! < list.at(-1)!)).toBeGreaterThan(sample.length / 2);
  });

  it('a list is never longer than its entity key can number', () => {
    const short = { ...visit(), properties: { ...(visit().properties as JsonObject), visit_number: { type: 'integer', minimum: 1, maximum: 3, 'x-role': 'entity key' } } };
    const sample = drawValid(survey({ visits: { type: 'array', maxItems: 8, items: short } }), 2000);
    for (const row of sample) expect(visits(row).map((entry) => entry.visit_number)).toEqual(visits(row).map((_, i) => i + 1));
    expect(Math.max(...sample.map((row) => visits(row).length))).toBe(3);
  });

  it('an entity key written as a list of codes takes its codes in order, one per entry', () => {
    const wave = { type: 'object', properties: { wave: { enum: ['W1', 'W2', 'W3'], 'x-role': 'entity key' }, score: integer(0, 10) }, required: ['wave', 'score'], additionalProperties: false };
    const sample = drawValid(survey({ waves: { type: 'array', minItems: 3, maxItems: 3, items: wave } }), 2000);
    const repeated = countWhere(sample, (row) => new Set((row.waves as Row[]).map((entry) => entry.wave)).size < 3);
    expect(repeated, 'participants with the same wave listed twice').toBe(0);
    for (const row of sample) expect((row.waves as Row[]).map((entry) => entry.wave)).toEqual(['W1', 'W2', 'W3']);
  });
});

describe('a table whose records must all be different (uniqueItems)', () => {
  // 4 x 5 x 2 = 40 different records exist.
  const record = { region: { enum: ['north', 'south', 'east', 'west'] }, age_band: integer(1, 5), sex: coded({ 1: 'Male', 2: 'Female' }) };
  const schema = { ...survey(record), uniqueItems: true };

  it('no two records are equal, even when most of the possible records are asked for', () => {
    const rows = drawValid(schema, 36);
    expect(new Set(rows.map((row) => JSON.stringify(row))).size).toBe(36);
  });

  it('without uniqueItems the same small table does repeat records', () => {
    const rows = drawValid(survey(record), 36);
    expect(new Set(rows.map((row) => JSON.stringify(row))).size).toBeLessThan(36);
  });

  it('asking for more different records than exist is an error that says so', () => {
    const error = thrownBy(() => simulator(schema).records(41));
    expect(error).toBeInstanceOf(SchemaSimError);
    expect((error as SchemaSimError).code).toBe('generation');
    expect((error as SchemaSimError).message).toMatch(/different|distinct|unique/i);
  });

  it('a table with a primary key and uniqueItems is simply a table with a primary key', () => {
    const keyed = { ...survey({ person_id: { type: 'string', pattern: '^P[0-9]{5}$', ...PRIMARY }, ...record }), uniqueItems: true };
    const rows = drawValid(keyed, 5000);
    expect(new Set(column(rows, 'person_id')).size).toBe(5000);
  });
});
