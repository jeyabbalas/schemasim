/**
 * Round trip through the public API: what `Simulator.encode` and `Simulator.write` put in a
 * file of each format is, read back with an independent reader, exactly what
 * `Simulator.records` returns for the same seed — up to what the format can carry.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { FORMATS, MemorySink, SchemaSimError, Simulator, createSimulator, fileExtension, simulate, version } from '../../src/index.js';
import type { Format, Json, JsonObject, SimulatorOptions, Sink } from '../../src/index.js';
import { createFileSink } from '../../src/node.js';
import {
  SCALARS_SCHEMA,
  SCALARS_SPEC,
  SHAPES_SCHEMA,
  SHAPES_SPEC,
  VISITS_SCHEMA,
  VISITS_SPEC,
  decode,
  documents,
  eachNumber,
  juniperSchemas,
  juniperSpec,
  limited,
  parquetKeyValues,
  parquetRowCount,
  readTable,
  temporaryDirectory,
  thrownBy,
} from './helpers.js';

interface Fixture {
  name: string;
  options: () => SimulatorOptions;
  /** Records per file. */
  n: number;
}

const FIXTURES: Fixture[] = [
  { name: 'Juniper Ridge, schema only', options: () => ({ schemas: juniperSchemas() }), n: 60 },
  { name: 'Juniper Ridge with its specification', options: () => ({ schemas: juniperSchemas(), spec: juniperSpec() }), n: 60 },
  { name: 'visits: nested lists, a lookup and a variable mixing numbers and text codes', options: () => ({ schemas: documents(VISITS_SCHEMA), spec: VISITS_SPEC, seed: 11 }), n: 80 },
  { name: 'awkward scalars: delimiters, quotes, line breaks, empty strings, 64-bit integers', options: () => ({ schemas: documents(SCALARS_SCHEMA), spec: SCALARS_SPEC, seed: 'scalars' }), n: 80 },
  { name: 'nested shapes: lists of lists, mixed lists and groups, a group or null, a list or a code', options: () => ({ schemas: documents(SHAPES_SCHEMA), spec: SHAPES_SPEC, seed: 5 }), n: 80 },
];

interface Prepared {
  simulator: Simulator;
  /** A second simulator built from the same settings. */
  twin: Simulator;
  records: JsonObject[];
}

/** Simulators are built once per fixture: fitting the worked specification takes most of a second. */
const prepared = new Map<Fixture, Prepared>();
function prepare(fixture: Fixture): Prepared {
  let entry = prepared.get(fixture);
  if (!entry) {
    const simulator = new Simulator(fixture.options());
    entry = { simulator, twin: new Simulator(fixture.options()), records: simulator.records(fixture.n) };
    prepared.set(fixture, entry);
  }
  return entry;
}

function expectSameRecords(actual: readonly JsonObject[], expected: readonly JsonObject[], what: string): void {
  expect(actual.length, `${what}: number of records`).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) expect(actual[i], `${what}: record ${i}`).toEqual(expected[i]);
}

const dir = temporaryDirectory();

for (const fixture of FIXTURES) {
  describe(fixture.name, () => {
    let simulator: Simulator;
    let twin: Simulator;
    let records: JsonObject[];

    beforeAll(() => {
      ({ simulator, twin, records } = prepare(fixture));
    });

    it('simulates the same records again for the same seed, one by one and in a batch', () => {
      expect(records).toHaveLength(fixture.n);
      expect(twin.records(fixture.n)).toEqual(records);
      expect(simulator.records(fixture.n)).toEqual(records);
      for (const index of [0, 1, 17, fixture.n - 1]) expect(twin.record(index), `record ${index}`).toEqual(records[index]);
    });

    it('declares one column per property the records hold, in the order they hold them', () => {
      const names = simulator.columns().map((column) => column.name);
      expect(new Set(names).size).toBe(names.length);
      for (const [i, record] of records.entries()) {
        const keys = Object.keys(record);
        expect(keys.filter((key) => !names.includes(key)), `record ${i}`).toEqual([]);
        expect(keys, `record ${i}`).toEqual(names.filter((name) => Object.prototype.hasOwnProperty.call(record, name)));
      }
      // Every column is used by some record: none is declared for nothing.
      const used = new Set(records.flatMap((record) => Object.keys(record)));
      expect(names.filter((name) => !used.has(name))).toEqual([]);
    });

    it('never simulates a negative zero, which no text format could hand back', () => {
      let negativeZeros = 0;
      for (const record of records) eachNumber(record, (x) => (negativeZeros += Object.is(x, -0) ? 1 : 0));
      expect(negativeZeros).toBe(0);
    });

    for (const format of FORMATS) {
      it(`encode('${format}') holds exactly the simulated records`, async () => {
        const bytes = await simulator.encode(format, { records: fixture.n });
        expect(bytes).toBeInstanceOf(Uint8Array);
        const columns = simulator.columns();
        const back = await readTable(format, bytes, columns);
        expectSameRecords(back, limited(format, records, columns), format);
      });

      it(`write('${format}') to a MemorySink returns the count and the bytes encode() gives`, async () => {
        const sink = new MemorySink();
        const written = await simulator.write(format, sink, { records: fixture.n });
        expect(written).toBe(fixture.n);
        const encoded = await simulator.encode(format, { records: fixture.n });
        expect(Buffer.from(sink.bytes()).equals(Buffer.from(encoded))).toBe(true);
        // And a second simulator with the same settings writes the same file.
        const again = await twin.encode(format, { records: fixture.n });
        expect(Buffer.from(again).equals(Buffer.from(encoded))).toBe(true);
      });

      it(`write('${format}') streams the same file through createFileSink`, async () => {
        const path = join(dir, `${FIXTURES.indexOf(fixture)}-streamed${fileExtension(format)}`);
        const written = await simulator.write(format, createFileSink(path), { records: fixture.n, batchSize: 13 });
        expect(written).toBe(fixture.n);
        const onDisk = new Uint8Array(readFileSync(path));
        const encoded = await simulator.encode(format, { records: fixture.n });
        expect(Buffer.from(onDisk).equals(Buffer.from(encoded))).toBe(true);
        const columns = simulator.columns();
        expectSameRecords(await readTable(format, onDisk, columns), limited(format, records, columns), `${format} file`);
      });

      it(`write('${format}') with batchSize and start writes records start … start + n − 1`, async () => {
        const start = 21;
        const count = 17;
        const expected = simulator.records(count, start);
        expect(expected).toEqual(records.slice(start, start + count));
        const columns = simulator.columns();
        const whole = new MemorySink();
        await simulator.write(format, whole, { records: count, start });
        for (const batchSize of [1, 5, 1000]) {
          const sink = new MemorySink();
          expect(await simulator.write(format, sink, { records: count, start, batchSize })).toBe(count);
          expect(Buffer.from(sink.bytes()).equals(Buffer.from(whole.bytes())), `batchSize ${batchSize}`).toBe(true);
        }
        expectSameRecords(await readTable(format, whole.bytes(), columns), limited(format, expected, columns), `${format} from record ${start}`);
      });
    }
  });
}

describe('what the fixtures put the formats through', () => {
  it('visits: absent properties, nulls, text codes beside numbers, empty lists and lookups', () => {
    const simulator = new Simulator({ schemas: documents(VISITS_SCHEMA), spec: VISITS_SPEC, seed: 11 });
    const records = simulator.records(80);
    const some = (test: (record: JsonObject) => boolean): boolean => records.some(test);
    expect(some((record) => !('nickname' in record))).toBe(true);
    expect(some((record) => 'nickname' in record)).toBe(true);
    expect(some((record) => !('address' in record))).toBe(true);
    expect(some((record) => !('labs' in record))).toBe(true);
    expect(some((record) => record.note === null)).toBe(true);
    expect(some((record) => typeof record.note === 'string')).toBe(true);
    expect(some((record) => record.score === '.m')).toBe(true);
    expect(some((record) => record.score === '.n')).toBe(true);
    expect(some((record) => typeof record.score === 'number')).toBe(true);
    expect(some((record) => (record.tags as Json[]).length === 0)).toBe(true);
    expect(some((record) => (record.readings as Json[]).length === 0)).toBe(true);
    expect(some((record) => (record.readings as JsonObject[]).some((reading) => !('codes' in reading)))).toBe(true);
    expect(some((record) => (record.readings as JsonObject[]).some((reading) => Array.isArray(reading.codes) && reading.codes.length > 1))).toBe(true);
    expect(some((record) => record.address !== undefined && !('zip' in (record.address as JsonObject)))).toBe(true);
    // The mixed variable is what the Parquet writer must store as JSON text.
    expect(simulator.columns().find((column) => column.name === 'score')!.type).toEqual({ type: 'json' });
    expect(simulator.columns().find((column) => column.name === 'labs')!.type).toEqual({ type: 'json' });
    expect(simulator.columns().find((column) => column.name === 'readings')!.type).toMatchObject({ type: 'list', items: { type: 'struct' } });
  });

  it('scalars: every awkward text, the empty string, nulls and integers beyond 32 bits', () => {
    const simulator = new Simulator({ schemas: documents(SCALARS_SCHEMA), spec: SCALARS_SPEC, seed: 'scalars' });
    const records = simulator.records(80);
    const awkward = new Set(records.map((record) => record.awkward));
    for (const text of SCALARS_SCHEMA.items.properties.awkward.enum) expect(awkward.has(text), JSON.stringify(text)).toBe(true);
    expect(records.some((record) => record.blank === '')).toBe(true);
    expect(records.some((record) => record.maybe === null)).toBe(true);
    expect(records.some((record) => typeof record.maybe === 'number')).toBe(true);
    expect(records.every((record) => typeof record.big === 'number' && record.big > 2 ** 31 && Number.isSafeInteger(record.big))).toBe(true);
    expect(simulator.columns().find((column) => column.name === 'big')!.type).toEqual({ type: 'int64' });
    expect(simulator.columns().find((column) => column.name === 'digits')!.type).toEqual({ type: 'string' });
  });

  it('shapes: null groups, codes in place of lists, text beside numbers inside lists and groups', () => {
    const { simulator, records } = prepare(FIXTURES[4]!);
    const some = (test: (record: JsonObject) => boolean): boolean => records.some(test);
    expect(some((record) => record['group "or" null'] === null)).toBe(true);
    expect(some((record) => record['group "or" null'] !== null)).toBe(true);
    expect(some((record) => record.list_or_code === -9)).toBe(true);
    expect(some((record) => Array.isArray(record.list_or_code) && record.list_or_code.length > 0)).toBe(true);
    expect(some((record) => (record['mixed list'] as Json[]).includes('NA') && (record['mixed list'] as Json[]).some((item) => typeof item === 'number'))).toBe(true);
    expect(some((record) => (record.grid as Json[][]).some((row) => row.length > 1))).toBe(true);
    expect(some((record) => (record.list_of_lookups as JsonObject[]).some((lookup) => Object.keys(lookup).length > 0))).toBe(true);
    expect(new Set(records.map((record) => typeof record.any_of_these))).toEqual(new Set(['number', 'string', 'boolean']));
    const type = (name: string): unknown => simulator.columns().find((column) => column.name === name)!.type;
    expect(type('grid')).toEqual({ type: 'list', items: { type: 'list', items: { type: 'int32' } } });
    expect(type('mixed list')).toEqual({ type: 'list', items: { type: 'json' } });
    expect(type('list_or_code')).toEqual({ type: 'json' });
    expect(type('any_of_these')).toEqual({ type: 'json' });
  });

  it('Juniper Ridge with its specification: a null cell and every nested shape', () => {
    const { records } = prepare(FIXTURES[1]!);
    expect(records.some((record) => record.resting_pulse_bpm === null)).toBe(true);
    expect(records.some((record) => (record.pregnancies as Json[]).length > 0)).toBe(true);
    expect(records.some((record) => (record.followup_visits as Json[]).length > 0)).toBe(true);
    expect(records.some((record) => Object.keys(record.biomarkers as JsonObject).length > 0)).toBe(true);
    expect(records.every((record) => Object.keys(record).length === 60)).toBe(true);
  });
});

describe('formats and their documented limits, through the simulator', () => {
  let simulator: Simulator;
  let records: JsonObject[];
  beforeAll(() => {
    simulator = new Simulator({ schemas: documents(VISITS_SCHEMA), spec: VISITS_SPEC, seed: 11 });
    records = simulator.records(80);
  });

  it('JSON and NDJSON keep an absent property absent and a null null', async () => {
    for (const format of ['json', 'ndjson'] as const) {
      const back = await readTable(format, await simulator.encode(format, { records: 80 }), simulator.columns());
      for (const [i, record] of records.entries()) {
        expect(Object.keys(back[i]!), `${format} record ${i}`).toEqual(Object.keys(record));
        expect(back[i]!.note === null, `${format} record ${i}`).toBe(record.note === null);
      }
    }
  });

  it('JSON is one array with a record per line; NDJSON is one record per line', async () => {
    const json = decode(await simulator.encode('json', { records: 5 }));
    expect(json.startsWith('[\n')).toBe(true);
    expect(json.endsWith('\n]\n')).toBe(true);
    expect(json.split('\n')).toHaveLength(8);
    const ndjson = decode(await simulator.encode('ndjson', { records: 5 }));
    expect(ndjson.endsWith('\n')).toBe(true);
    expect(ndjson.trimEnd().split('\n').map((line) => JSON.parse(line) as unknown)).toEqual(records.slice(0, 5));
  });

  it('CSV, TSV and Excel write nested values as JSON text and have one empty state', async () => {
    const columns = simulator.columns();
    for (const format of ['csv', 'tsv', 'xlsx'] as const) {
      const back = await readTable(format, await simulator.encode(format, { records: 80 }), columns);
      for (const [i, record] of records.entries()) {
        const row = back[i]!;
        expect(Object.keys(row), `${format} record ${i}`).toEqual(columns.map((column) => column.name));
        expect(row.readings, `${format} record ${i}`).toEqual(record.readings);
        expect(row.tags, `${format} record ${i}`).toEqual(record.tags);
        expect(row.labs ?? null, `${format} record ${i}`).toEqual(record.labs ?? null);
        expect(row.nickname, `${format} record ${i}`).toBe(record.nickname ?? null);
        expect(row.note, `${format} record ${i}`).toBe(record.note ?? null);
      }
    }
  });

  it('Parquet stores lists and groups natively, mixed columns as JSON, and absent as NULL', async () => {
    const columns = simulator.columns();
    const bytes = await simulator.encode('parquet', { records: 80 });
    expect(parquetRowCount(bytes)).toBe(80);
    const back = await readTable('parquet', bytes, columns);
    for (const [i, record] of records.entries()) {
      const row = back[i]!;
      expect(row.score, `record ${i}`).toStrictEqual(record.score);
      expect(row.tags, `record ${i}`).toEqual(record.tags);
      expect(row.labs, `record ${i}`).toEqual(record.labs ?? null);
      expect(row.nickname, `record ${i}`).toBe(record.nickname ?? null);
      const readings = record.readings as JsonObject[];
      expect(row.readings, `record ${i}`).toEqual(readings.map((reading) => ({ n: reading.n, value: reading.value, codes: reading.codes ?? null })));
    }
  });

  it('a table without records is still a readable file in every format', async () => {
    for (const format of FORMATS) {
      const bytes = await simulator.encode(format, { records: 0 });
      expect(await readTable(format, bytes, simulator.columns()), format).toEqual([]);
    }
  });

  it('passes the writer options through: indent, sheet name, compression and metadata', async () => {
    const pretty = decode(await simulator.encode('json', { records: 3, indent: 2 }));
    expect(JSON.parse(pretty)).toEqual(records.slice(0, 3));
    expect(pretty).toContain('\n    "visit_id": ');
    expect(pretty.split('\n').length).toBeGreaterThan(20);

    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    const xlsx = await simulator.encode('xlsx', { records: 3, sheetName: 'visits' });
    await workbook.xlsx.load(xlsx.buffer.slice(xlsx.byteOffset, xlsx.byteOffset + xlsx.byteLength) as ArrayBuffer);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['visits']);
    const defaultWorkbook = new ExcelJS.Workbook();
    const plain = await simulator.encode('xlsx', { records: 3 });
    await defaultWorkbook.xlsx.load(plain.buffer.slice(plain.byteOffset, plain.byteOffset + plain.byteLength) as ArrayBuffer);
    expect(defaultWorkbook.worksheets.map((sheet) => sheet.name)).toEqual(['data']);

    const snappy = await simulator.encode('parquet', { records: 80 });
    const uncompressed = await simulator.encode('parquet', { records: 80, compression: 'none' });
    expect(uncompressed.byteLength).toBeGreaterThan(snappy.byteLength);
    expect(await readTable('parquet', uncompressed, simulator.columns())).toEqual(await readTable('parquet', snappy, simulator.columns()));

    const tagged = parquetKeyValues(await simulator.encode('parquet', { records: 3, metadata: { study: 'visits pilot' } }));
    expect(tagged.study).toBe('visits pilot');
    expect(JSON.parse(tagged.schemasim!)).toMatchObject({ simulated: true });
  });
});

describe('Parquet provenance', () => {
  it('says the file is simulated, by which version, from which seed and which records', async () => {
    const simulator = new Simulator({ schemas: juniperSchemas(), seed: 314 });
    const note = JSON.parse(parquetKeyValues(await simulator.encode('parquet', { records: 12 })).schemasim!) as Record<string, unknown>;
    expect(note.simulated).toBe(true);
    expect(note.generator).toBe(`schemasim ${version}`);
    expect(note.seed).toBe(314);
    expect(note.firstRecord).toBe(0);
    expect(note.records).toBe(12);

    const later = JSON.parse(parquetKeyValues(await simulator.encode('parquet', { records: 7, start: 40 })).schemasim!) as Record<string, unknown>;
    expect(later).toMatchObject({ simulated: true, seed: 314, firstRecord: 40, records: 7 });

    const named = new Simulator({ schemas: documents(VISITS_SCHEMA), seed: 'a text seed' });
    const text = JSON.parse(parquetKeyValues(await named.encode('parquet', { records: 2 })).schemasim!) as Record<string, unknown>;
    expect(text).toMatchObject({ simulated: true, seed: 'a text seed', firstRecord: 0, records: 2 });
  });

  it('is written by write() and by a file sink alike', async () => {
    const simulator = new Simulator({ schemas: documents(VISITS_SCHEMA), spec: VISITS_SPEC, seed: 3 });
    const sink = new MemorySink();
    await simulator.write('parquet', sink, { records: 9, start: 2 });
    expect(JSON.parse(parquetKeyValues(sink.bytes()).schemasim!)).toMatchObject({ simulated: true, seed: 3, firstRecord: 2, records: 9 });
    const path = join(dir, 'provenance.parquet');
    await simulator.write('parquet', createFileSink(path), { records: 9, start: 2 });
    expect(JSON.parse(parquetKeyValues(new Uint8Array(readFileSync(path))).schemasim!)).toMatchObject({ simulated: true, seed: 3, firstRecord: 2, records: 9 });
  });
});

describe('Simulator.write', () => {
  let simulator: Simulator;
  beforeAll(() => {
    simulator = new Simulator({ schemas: documents(VISITS_SCHEMA), spec: VISITS_SPEC, seed: 11 });
  });

  it('reports progress after every batch, ending at the total', async () => {
    for (const format of FORMATS) {
      const calls: Array<[number, number]> = [];
      const written = await simulator.write(format, new MemorySink(), { records: 25, batchSize: 10, onProgress: (done, total) => calls.push([done, total]) });
      expect(written).toBe(25);
      expect(calls, format).toEqual([
        [10, 25],
        [20, 25],
        [25, 25],
      ]);
    }
  });

  it('reports progress from encode() too', async () => {
    const calls: Array<[number, number]> = [];
    await simulator.encode('csv', { records: 9, batchSize: 4, onProgress: (done, total) => calls.push([done, total]) });
    expect(calls).toEqual([
      [4, 9],
      [8, 9],
      [9, 9],
    ]);
  });

  it('writes the default number of records when none is given: 100, or the specification\'s', async () => {
    expect(simulator.defaultRecords).toBe(100);
    const sink = new MemorySink();
    expect(await simulator.write('ndjson', sink)).toBe(100);
    expect(await readTable('ndjson', sink.bytes(), simulator.columns())).toEqual(simulator.records());
    expect(simulator.records()).toHaveLength(100);

    const planned = new Simulator({ schemas: documents(VISITS_SCHEMA), spec: { ...VISITS_SPEC, records: 37 }, seed: 11 });
    expect(planned.defaultRecords).toBe(37);
    expect(planned.records()).toHaveLength(37);
    expect(await planned.write('csv', new MemorySink())).toBe(37);
    expect(await readTable('json', await planned.encode('json'), planned.columns())).toHaveLength(37);
    expect(simulate({ schemas: documents(VISITS_SCHEMA), spec: { ...VISITS_SPEC, records: 37 } })).toHaveLength(37);
    expect(simulate({ schemas: documents(VISITS_SCHEMA), spec: { ...VISITS_SPEC, records: 37 }, records: 4 })).toHaveLength(4);
  });

  it('hands every chunk to the sink before closing it, once', async () => {
    for (const format of FORMATS) {
      const events: string[] = [];
      let bytes = 0;
      const sink: Sink = {
        write(chunk) {
          events.push('write');
          bytes += chunk.byteLength;
        },
        close() {
          events.push('close');
        },
      };
      await simulator.write(format, sink, { records: 30 });
      expect(events.filter((event) => event === 'close'), format).toHaveLength(1);
      expect(events[events.length - 1], format).toBe('close');
      expect(bytes, format).toBe((await simulator.encode(format, { records: 30 })).byteLength);
    }
  });

  it('waits for a slow sink (back-pressure) and still writes the same file', async () => {
    for (const format of FORMATS) {
      const chunks: Uint8Array[] = [];
      let pending = 0;
      let overlapping = false;
      const sink: Sink = {
        async write(chunk) {
          if (pending > 0) overlapping = true;
          pending++;
          await new Promise((resolve) => setTimeout(resolve, 1));
          chunks.push(chunk);
          pending--;
        },
      };
      await simulator.write(format, sink, { records: 40, batchSize: 8 });
      expect(overlapping, format).toBe(false);
      expect(Buffer.concat(chunks).equals(Buffer.from(await simulator.encode(format, { records: 40 }))), format).toBe(true);
    }
  });

  it('rejects when the sink fails, with the sink\'s error', async () => {
    const failing: Sink = {
      write() {
        throw new Error('disk full');
      },
    };
    await expect(simulator.write('csv', failing, { records: 5 })).rejects.toThrow('disk full');
  });
});

describe('simulate() and createSimulator()', () => {
  it('give the records a Simulator gives', () => {
    for (const fixture of [FIXTURES[2]!, FIXTURES[3]!, FIXTURES[4]!]) {
      const { records } = prepare(fixture);
      expect(simulate({ ...fixture.options(), records: fixture.n }), fixture.name).toEqual(records);
      expect(createSimulator(fixture.options()).records(fixture.n), fixture.name).toEqual(records);
      expect(createSimulator(fixture.options())).toBeInstanceOf(Simulator);
    }
  });
});

describe('seeds', () => {
  it('a different seed gives different data; the option overrides the specification', () => {
    const schemas = documents(VISITS_SCHEMA);
    const one = simulate({ schemas, seed: 1, records: 20 });
    const two = simulate({ schemas, seed: 2, records: 20 });
    expect(two).not.toEqual(one);
    expect(simulate({ schemas, records: 20 })).toEqual(one); // the default seed is 1
    expect(simulate({ schemas, spec: { seed: 2 }, records: 20 })).toEqual(two);
    expect(simulate({ schemas, spec: { seed: 2 }, seed: 1, records: 20 })).toEqual(one);
    expect(new Simulator({ schemas, spec: { seed: 2 } }).seed).toBe(2);
    expect(new Simulator({ schemas, spec: { seed: 2 }, seed: 'x' }).seed).toBe('x');
    expect(new Simulator({ schemas }).seed).toBe(1);
  });

  it('accepts text seeds, and tells them apart', () => {
    const schemas = documents(VISITS_SCHEMA);
    const a = simulate({ schemas, seed: 'alpha', records: 10 });
    expect(simulate({ schemas, seed: 'alpha', records: 10 })).toEqual(a);
    expect(simulate({ schemas, seed: 'beta', records: 10 })).not.toEqual(a);
  });
});

describe('batches', () => {
  it('yields the records in batches of the size asked for', () => {
    const simulator = new Simulator({ schemas: documents(VISITS_SCHEMA), seed: 11 });
    const all = simulator.records(23);
    const sizes: number[] = [];
    const joined: JsonObject[] = [];
    for (const batch of simulator.batches(23, { batchSize: 5 })) {
      sizes.push(batch.length);
      joined.push(...batch);
    }
    expect(sizes).toEqual([5, 5, 5, 5, 3]);
    expect(joined).toEqual(all);
    const tail = [...simulator.batches(6, { batchSize: 4, start: 17 })];
    expect(tail.map((batch) => batch.length)).toEqual([4, 2]);
    expect(tail.flat()).toEqual(all.slice(17));
    expect([...simulator.batches(0)]).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The records a table can have: record k exists only where a dataset could hold it
// ---------------------------------------------------------------------------------------------

describe('the records a table can have', () => {
  const D = 'https://json-schema.org/draft/2020-12/schema';
  const table = (limits: Record<string, Json>, properties: Record<string, Json>): SimulatorOptions => ({
    schemas: documents({
      $schema: D,
      $id: 'https://example.org/schemasim-api/limits.schema.json',
      type: 'array',
      ...limits,
      items: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
    }),
    seed: 5,
  });
  const usage = (run: () => unknown): string => {
    const error = thrownBy(run);
    expect(error).toBeInstanceOf(SchemaSimError);
    expect((error as SchemaSimError).code).toBe('usage');
    return (error as SchemaSimError).message;
  };
  // Five beds, each in one record.
  const beds = table({}, { bed: { type: 'integer', minimum: 1, maximum: 5, 'x-role': 'primary key' }, occupied: { enum: [0, 1] } });
  const short = table({ maxItems: 3 }, { score: { type: 'integer', minimum: 0, maximum: 1000 } });
  const long = table({ minItems: 10 }, { score: { type: 'integer', minimum: 0, maximum: 1000 } });

  it('simulates as many records as the table can have when none are asked for and 100 are too many or too few', () => {
    expect(simulate(beds)).toHaveLength(5);
    expect(new Simulator(beds).defaultRecords).toBe(5);
    expect(simulate(short)).toHaveLength(3);
    expect(simulate(table({ minItems: 150 }, { score: { type: 'integer' } }))).toHaveLength(150);
    expect(simulate(long)).toHaveLength(100);
    // What the specification asks for is not bent: it is refused where it cannot be had.
    expect(usage(() => simulate({ ...beds, spec: { records: 6 } }))).toMatch(/\b6\b.*\bbed\b.*\b5\b/s);
  });

  it('has no record after the last value of its identifier', () => {
    const simulator = new Simulator(beds);
    const all = simulator.records(5);
    expect(new Set(all.map((record) => record.bed)).size).toBe(5);
    for (let k = 0; k < 5; k++) expect(simulator.record(k), `record ${k}`).toEqual(all[k]);
    expect(usage(() => simulator.record(5))).toMatch(/\b5\b.*\bbed\b/s);
    expect(usage(() => simulator.records(1, 5))).toMatch(/\bbed\b/);
    expect(usage(() => simulator.records(6))).toMatch(/\b6\b.*\bbed\b.*\b5\b/s);
  });

  it('has no record beyond the most rows the schema allows', () => {
    const simulator = new Simulator(short);
    const all = simulator.records(3);
    expect(simulator.record(2)).toEqual(all[2]);
    expect(usage(() => simulator.record(3))).toMatch(/\b3\b/);
    expect(usage(() => simulator.records(1, 3))).toMatch(/\b3\b/);
    expect(usage(() => simulator.records(4))).toMatch(/\b4\b/);
  });

  it('refuses a record number that is not a whole number, zero or more', () => {
    const simulator = new Simulator(long);
    for (const index of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '3' as unknown as number]) usage(() => simulator.record(index));
    expect(simulator.record(0)).toEqual(simulator.records(10)[0]);
  });

  it('judges the least rows a schema asks for on the whole dataset, not on the piece that is drawn', () => {
    const simulator = new Simulator(long);
    const all = simulator.records(12);
    // Four records alone are too few for this table...
    expect(usage(() => simulator.records(4))).toMatch(/at least 10\b.*\b4\b/s);
    // ...but the next four of a dataset that already has eight are fine,
    expect(simulator.records(4, 8)).toEqual(all.slice(8));
    // and so is any piece of a dataset whose size is given.
    expect([...simulator.batches(4, { total: 12 })].flat()).toEqual(all.slice(0, 4));
    expect([...simulator.batches(4, { start: 4, total: 12 })].flat()).toEqual(all.slice(4, 8));
    // A whole that is smaller than its piece is no dataset.
    usage(() => [...simulator.batches(4, { start: 4, total: 6 })]);
    usage(() => [...simulator.batches(4, { total: 9 })]);
  });
});
