/**
 * The top level of a specification: `seed`, `records`, `decimals`, the keys that are only
 * read by people, unknown keys, and how a faulty specification is reported — thrown by
 * `createSimulator` with the issues attached, listed by `check()` without throwing.
 */
import { describe, expect, it } from 'vitest';
import { SchemaSimError, check, createSimulator, simulate } from '../../src/index.js';
import { REFUSED, coded, expectAccepted, expectDecimals, expectSpecError, expectValid, measure, numbers, table, thrownBy, whole, yesNo } from './helpers.js';
import type { Issue, Row, Schema, SimulationSpec } from './helpers.js';

const COHORT = table({
  sex: coded({ 1: 'Male', 2: 'Female' }),
  smoker: yesNo(REFUSED),
  age: whole(18, 90),
  height: measure(120, 220),
  weight: measure(30, 200, REFUSED),
  bmi: measure(5, 100, REFUSED),
  site: coded({ 1: 'North', 2: 'South', 3: 'East' }),
  note: { type: 'string' },
  visits: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'object', properties: { pulse: whole(30, 200) }, required: ['pulse'], additionalProperties: false } },
});

/** A specification that uses every part of the format this directory tests. */
const RICH: SimulationSpec = {
  variables: {
    age: { mean: 55, sd: 12 },
    height: { cases: [{ when: { sex: 'Male' }, mean: 176, sd: 7 }, { mean: 163, sd: 6.5 }] },
    weight: { probabilities: { Refused: 0.05 }, mean: 75, sd: 12 },
    bmi: { formula: 'weight / (height / 100) ^ 2' },
    note: { values: ['none', 'call back', 'moved'] },
    'visits[].pulse': { formula: 'round(70 + 10 * fitness + 3 * jitter)' },
  },
  joint: [{ variables: ['sex', 'smoker'], rows: [['Male', 'Yes', 15], ['Male', 'No', 30], ['Female', 'Yes', 10], ['Female', 'No', 44], ['Female', 'Refused', 1]] }],
  correlations: [{ pairs: [['age', 'weight', 0.3]] }],
  latent: { fitness: { mean: 0, sd: 1 }, 'visits[].jitter': { mean: 0, sd: 1 } },
};

const records = (spec: SimulationSpec | undefined, seed: number | string | undefined, n = 300): Row[] =>
  createSimulator(seed === undefined ? { schemas: COHORT, spec } : { schemas: COHORT, spec, seed }).records(n);

describe('seed', () => {
  it('gives the same data, record for record, for the same seed', () => {
    const first = records(RICH, 2024);
    const second = records(RICH, 2024);
    expect(second).toEqual(first);
    expectValid(COHORT, first);
  });

  it('gives different data for a different seed', () => {
    const first = records(RICH, 2024);
    const second = records(RICH, 2025);
    expect(second).not.toEqual(first);
    const same = first.filter((row, i) => JSON.stringify(row) === JSON.stringify(second[i])).length;
    expect(same).toBeLessThan(5);
  });

  it('gives the same data without any specification, too', () => {
    expect(records(undefined, 7)).toEqual(records(undefined, 7));
    expect(records(undefined, 7)).not.toEqual(records(undefined, 8));
  });

  it('accepts text as a seed', () => {
    expect(records(RICH, 'juniper')).toEqual(records(RICH, 'juniper'));
    expect(records(RICH, 'juniper')).not.toEqual(records(RICH, 'ridge'));
  });

  it('is read from the specification when none is given on the call', () => {
    expect(records({ ...RICH, seed: 99 }, undefined)).toEqual(records(RICH, 99));
    expect(records({ ...RICH, seed: 'juniper' }, undefined)).toEqual(records(RICH, 'juniper'));
  });

  it('given on the call overrides the one in the specification', () => {
    expect(records({ ...RICH, seed: 99 }, 5)).toEqual(records(RICH, 5));
    expect(records({ ...RICH, seed: 99 }, 5)).not.toEqual(records(RICH, 99));
  });

  it('is 1 by default', () => {
    expect(records(RICH, undefined)).toEqual(records(RICH, 1));
  });

  it('fixes every record by its position: the first ten of a hundred are the ten of a shorter run', () => {
    const long = records(RICH, 31, 100);
    expect(records(RICH, 31, 10)).toEqual(long.slice(0, 10));
    expect(createSimulator({ schemas: COHORT, spec: RICH, seed: 31 }).records(5, 20)).toEqual(long.slice(20, 25));
    expect(createSimulator({ schemas: COHORT, spec: RICH, seed: 31 }).record(42)).toEqual(long[42]);
  });

  it('gives the same data again when one simulator is asked twice', () => {
    const sim = createSimulator({ schemas: COHORT, spec: RICH, seed: 31 });
    expect(sim.records(50)).toEqual(sim.records(50));
  });

  it('gives simulate() and check() the same data as a simulator', () => {
    const viaSimulate = simulate({ schemas: COHORT, spec: RICH, seed: 12, records: 40 });
    expect(viaSimulate).toEqual(records(RICH, 12, 40));
    const first = check({ schemas: COHORT, spec: RICH, seed: 12, records: 200 });
    const second = check({ schemas: COHORT, spec: RICH, seed: 12, records: 200 });
    expect(second.sample).toEqual(first.sample);
    expect(second.correlations).toEqual(first.correlations);
  });

  it('leaves the other variables as they were when one variable is specified differently', () => {
    // Every variable has its own stream of random numbers, so a change to one does not reshuffle the rest.
    const plain = records({ variables: { age: { mean: 55, sd: 12 } } }, 3);
    const changed = records({ variables: { age: { mean: 55, sd: 12 }, site: { probabilities: { North: 0.9 } } } }, 3);
    expect(changed.map((row) => row.age)).toEqual(plain.map((row) => row.age));
    expect(changed.map((row) => row.height)).toEqual(plain.map((row) => row.height));
    expect(changed.map((row) => row.site)).not.toEqual(plain.map((row) => row.site));
  });
});

describe('records', () => {
  it('is the number of records simulate() returns', () => {
    expect(simulate({ schemas: COHORT, spec: { records: 37 } })).toHaveLength(37);
    expect(createSimulator({ schemas: COHORT, spec: { records: 37 } }).records()).toHaveLength(37);
  });

  it('is overridden by the number said when simulating', () => {
    expect(simulate({ schemas: COHORT, spec: { records: 37 }, records: 5 })).toHaveLength(5);
    expect(createSimulator({ schemas: COHORT, spec: { records: 37 } }).records(12)).toHaveLength(12);
  });

  it('is 100 by default', () => {
    expect(simulate({ schemas: COHORT })).toHaveLength(100);
    expect(simulate({ schemas: COHORT, spec: {} })).toHaveLength(100);
  });

  it('may be zero', () => {
    expect(simulate({ schemas: COHORT, spec: { records: 0 } })).toEqual([]);
  });

  for (const [what, value] of [['negative', -1], ['fractional', 2.5], ['text', 'many']] as const) {
    it(`reports a ${what} number of records`, () => {
      expectSpecError(COHORT, { records: value as never }, 'bad-records', 'records');
    });
  }
});

describe('decimals', () => {
  it('sets the decimal places of numbers with decimals that have no better indication', () => {
    const rows = simulate({ schemas: COHORT, spec: { decimals: 3, variables: { height: { mean: 170, sd: 9 } } }, records: 2_000, seed: 1 });
    const heights = numbers(rows, 'height');
    expectDecimals(heights, 3, 'height');
    expect(heights.filter((x) => Math.abs(x * 100 - Math.round(x * 100)) > 1e-7).length / heights.length).toBeGreaterThan(0.8);
    expect(numbers(rows, 'age').every((x) => Number.isInteger(x))).toBe(true);
  });

  it('accepts 0 and 12', () => {
    expectAccepted(COHORT, { decimals: 0 });
    expectAccepted(COHORT, { decimals: 12 });
    expectDecimals(numbers(simulate({ schemas: COHORT, spec: { decimals: 0 }, records: 500 }), 'height'), 0, 'height');
  });

  for (const value of [-1, 13, 1.5, 'two']) {
    it(`reports decimals of ${JSON.stringify(value)}`, () => {
      expectSpecError(COHORT, { decimals: value as never }, 'bad-decimals', 'decimals');
    });
  }
});

describe('`sequence` on a variable outside any list: the records are numbered', () => {
  const group = (properties: Record<string, unknown>): Record<string, unknown> => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  const NUMBERED = table({ record_number: whole(1, 100_000), age: whole(18, 90) });
  const spec: SimulationSpec = { variables: { record_number: { sequence: true } } };
  const column = (rows: Row[], name: string): unknown[] => rows.map((row) => row[name]);
  const upTo = (n: number, from = 1): number[] => Array.from({ length: n }, (_, i) => from + i);

  it('numbers the records 1, 2, 3 …', () => {
    expectAccepted(NUMBERED, spec);
    const rows = createSimulator({ schemas: NUMBERED, spec }).records(200);
    expectValid(NUMBERED, rows);
    expect(column(rows, 'record_number')).toEqual(upTo(200));
  });

  it('gives record k (counted from 0) the number k + 1, whichever records are asked for', () => {
    const simulator = createSimulator({ schemas: NUMBERED, spec });
    expect(simulator.record(41).record_number).toBe(42);
    // The second part of a dataset that is written in parts, or a run that starts further on.
    expect(column(simulator.records(5, 1_000), 'record_number')).toEqual(upTo(5, 1_001));
    const batches = [...simulator.batches(6, { batchSize: 4, start: 10 })];
    expect(batches.flat().map((row) => row.record_number)).toEqual(upTo(6, 11));
  });

  it('does not depend on the seed, and leaves the other variables as they are without it', () => {
    const first = createSimulator({ schemas: NUMBERED, spec, seed: 5 }).records(50);
    const second = createSimulator({ schemas: NUMBERED, spec, seed: 6 }).records(50);
    expect(column(first, 'record_number')).toEqual(upTo(50));
    expect(column(second, 'record_number')).toEqual(upTo(50));
    expect(column(first, 'age')).not.toEqual(column(second, 'age'));
    expect(column(first, 'age')).toEqual(column(createSimulator({ schemas: NUMBERED, seed: 5 }).records(50), 'age'));
  });

  it('starts at 1 also where the schema would allow 0, and skips nothing', () => {
    const schemas = table({ n: whole(0, 500) });
    expect(column(createSimulator({ schemas, spec: { variables: { n: { sequence: true } } } }).records(4), 'n')).toEqual([1, 2, 3, 4]);
  });

  it('numbers through a variable that also has special codes, a variable with decimals, and a field of a group', () => {
    const schemas = table({ coded: whole(1, 1_000, REFUSED), measured: measure(0.5, 500), home: group({ household: whole(1, 1_000) }) });
    const numbered: SimulationSpec = { variables: { coded: { sequence: true }, measured: { sequence: true }, 'home.household': { sequence: true } } };
    expectAccepted(schemas, numbered);
    const rows = createSimulator({ schemas, spec: numbered }).records(30);
    expectValid(schemas, rows);
    expect(column(rows, 'coded')).toEqual(upTo(30));
    expect(column(rows, 'measured')).toEqual(upTo(30));
    expect(rows.map((row) => (row.home as Row).household)).toEqual(upTo(30));
  });

  it('is shown in the check report as a sequence', () => {
    const checked = check({ schemas: NUMBERED, spec, records: 50 });
    expect(checked.issues.filter((issue) => issue.severity !== 'info')).toEqual([]);
    expect(checked.variables.find((variable) => variable.path === 'record_number')?.how).toBe('sequence');
  });

  describe('a table cannot have more records than the variable has numbers for them', () => {
    const SHORT = table({ n: whole(1, 5) });
    const short: SimulationSpec = { variables: { n: { sequence: true } } };

    it('simulates as many records as there are numbers', () => {
      expect(column(createSimulator({ schemas: SHORT, spec: short }).records(5), 'n')).toEqual([1, 2, 3, 4, 5]);
    });

    it('refuses more, and says which variable sets the limit', () => {
      const simulator = createSimulator({ schemas: SHORT, spec: short });
      for (const ask of [() => simulator.records(6), () => simulator.record(5), () => simulator.records(2, 4)]) {
        let thrown: unknown;
        try {
          ask();
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(SchemaSimError);
        expect((thrown as SchemaSimError).code).toBe('usage');
        expect((thrown as SchemaSimError).message).toMatch(/\bn\b.*\b5\b/);
      }
    });

    it('check() reports a planned number of records that is too large, without throwing', () => {
      const checked = check({ schemas: SHORT, spec: { ...short, records: 20 } });
      expect(checked.ok).toBe(false);
      const issue = checked.issues.find((item) => item.severity === 'error');
      expect(issue?.code).toBe('usage');
      expect(issue?.path).toBe('records');
    });

    it('simulates by default as many records as the numbers allow', () => {
      expect(simulate({ schemas: SHORT, spec: short })).toHaveLength(5);
    });

    it('holds for a record number or an identifier inside a group of the record just the same', () => {
      const HOME = (household: Schema): ReturnType<typeof table> =>
        table({ age: whole(18, 90), home: { type: 'object', properties: { household }, required: ['household'], additionalProperties: false } });
      for (const [schemas, entry] of [
        [HOME(whole(1, 5)), { sequence: true }],
        [HOME(whole(1, 5)), { unique: true }],
        [HOME({ type: 'string', pattern: '^H[1-5]$' }), { unique: true }],
      ] as const) {
        const grouped: SimulationSpec = { variables: { 'home.household': entry } };
        const simulator = createSimulator({ schemas, spec: grouped });
        const rows = simulator.records(5);
        expect(new Set(rows.map((row) => (row.home as Row).household)).size).toBe(5);
        expect(simulate({ schemas, spec: grouped })).toHaveLength(5);
        for (const ask of [() => simulator.records(6), () => simulator.record(5)]) {
          let thrown: unknown;
          try {
            ask();
          } catch (error) {
            thrown = error;
          }
          expect(thrown).toBeInstanceOf(SchemaSimError);
          expect((thrown as SchemaSimError).code).toBe('usage');
          expect((thrown as SchemaSimError).message).toMatch(/home\.household.*\b5\b/);
        }
        const checked = check({ schemas, spec: { ...grouped, records: 20 } });
        expect(checked.ok).toBe(false);
        expect(checked.issues.find((item) => item.severity === 'error')?.code).toBe('usage');
      }
    });

    it('does not get in the way of a model that is fitted to an overall figure: the model is fitted as it is without the numbering', () => {
      // Fitting draws more records than this table can have; the record number must not stop it short.
      const schemas = table({ n: whole(1, 300), sex: coded({ 1: 'Male', 2: 'Female' }), smoker: yesNo() });
      const smoker: NonNullable<SimulationSpec['variables']>[string] = { model: { type: 'logistic', prevalence: 0.3, terms: [{ variable: 'sex', level: 'Male', oddsRatio: 2 }] } };
      const numbered: SimulationSpec = { variables: { n: { sequence: true }, smoker } };
      expectAccepted(schemas, numbered);
      const rows = createSimulator({ schemas, spec: numbered, seed: 11 }).records(300);
      expect(column(rows, 'n')).toEqual(upTo(300));
      const plain = createSimulator({ schemas, spec: { variables: { smoker } }, seed: 11 }).records(300);
      expect(column(rows, 'smoker')).toEqual(column(plain, 'smoker'));
    });
  });

  describe('where it does not apply', () => {
    for (const [what, variable] of [
      ['whose numbers start above 1', whole(1_000, 5_000)],
      ['that holds text', { type: 'string', pattern: '^R[0-9]{3}$' }],
      ['that has only coded levels', coded({ 1: 'First', 2: 'Second' })],
      ['that holds dates', { type: 'string', format: 'date' }],
    ] as const) {
      it(`reports a variable ${what}: the records cannot be numbered 1, 2, 3 … with it`, () => {
        const issue = expectSpecError(table({ n: variable }), { variables: { n: { sequence: true } } }, 'not-enumerable', 'variables.n');
        expect(`${issue.message} ${issue.hint ?? ''}`).toContain('"unique"');
      });
    }

    it('reports `sequence` beside keys that would draw the value another way', () => {
      expectSpecError(NUMBERED, { variables: { record_number: { sequence: true, mean: 50, sd: 5 } } }, 'conflict', 'variables.record_number');
    });

    it('inside a list it numbers the entries, through a field of the entries: the values of a list and the fields of a group in an entry are reported', () => {
      const schemas = table({
        scores: { type: 'array', minItems: 3, maxItems: 3, items: whole(1, 9) },
        visits: { type: 'array', minItems: 2, maxItems: 4, items: group({ number: whole(1, 9), place: group({ room: whole(1, 9) }) }) },
      });
      const rows = createSimulator({ schemas, spec: { variables: { 'visits[].number': { sequence: true } } } }).records(50);
      for (const row of rows) expect((row.visits as Row[]).map((visit) => visit.number)).toEqual(upTo((row.visits as Row[]).length));
      expectSpecError(schemas, { variables: { 'scores[]': { sequence: true } } }, 'not-in-a-list', 'variables.scores[]');
      expectSpecError(schemas, { variables: { 'visits[].place.room': { sequence: true } } }, 'not-in-a-list', 'variables.visits[].place.room');
    });

    it('reports it inside a lookup, whose values have no order: neither the values nor the records are numbered', () => {
      const schemas = table({
        marks: { type: 'object', minProperties: 2, maxProperties: 3, additionalProperties: whole(1, 9) },
        tests: { type: 'object', minProperties: 2, maxProperties: 3, additionalProperties: group({ score: whole(1, 9) }) },
      });
      expectSpecError(schemas, { variables: { 'marks.*': { sequence: true } } }, 'not-in-a-list', 'variables.marks.*');
      expectSpecError(schemas, { variables: { 'tests.*.score': { sequence: true } } }, 'not-in-a-list', 'variables.tests.*.score');
    });

    it('reports it on a variable that a joint table already determines (and `unique` likewise)', () => {
      const schemas = table({ sex: coded({ 1: 'Male', 2: 'Female' }), n: whole(1, 100) });
      const joint: SimulationSpec['joint'] = [{ variables: ['sex', 'n'], table: [{ sex: 'Male', n: { min: 1, max: 50 }, p: 0.5 }, { sex: 'Female', n: { min: 51, max: 100 }, p: 0.5 }] }];
      for (const key of ['sequence', 'unique'] as const) {
        const issue = expectSpecError(schemas, { joint, variables: { n: { [key]: true } } }, 'conflict', 'variables.n');
        expect(issue.message).toContain(`"${key}"`);
      }
    });

    for (const [key, value] of [['sequence', 'yes'], ['sequence', 1], ['unique', 'true'], ['unique', null]] as const) {
      it(`reports "${key}": ${JSON.stringify(value)} (it is true or false) instead of passing over it`, () => {
        expectSpecError(NUMBERED, { variables: { record_number: { [key]: value } } } as never, 'malformed-entry', `variables.record_number.${key}`);
      });
    }

    it('`sequence: false` asks for nothing: the variable is drawn as the schema allows', () => {
      const off: SimulationSpec = { variables: { record_number: { sequence: false } } };
      expectAccepted(NUMBERED, off);
      expect(createSimulator({ schemas: NUMBERED, spec: off, seed: 3 }).records(40)).toEqual(createSimulator({ schemas: NUMBERED, seed: 3 }).records(40));
    });
  });
});

describe('keys for people', () => {
  it('accepts $schema and description at the top and a note on an entry, and ignores them', () => {
    const plain: SimulationSpec = { variables: { age: { mean: 55, sd: 12 } }, joint: RICH.joint!, correlations: [{ pairs: [['height', 'weight', 0.4]] }], latent: { fitness: { mean: 0, sd: 1 } } };
    const annotated: SimulationSpec = {
      $schema: 'https://example.org/spec.schema.json',
      description: 'A cohort of adults.',
      variables: { age: { mean: 55, sd: 12, note: 'From Table 1.' } },
      joint: [{ ...RICH.joint![0]!, note: 'From Table 2.' }],
      correlations: [{ pairs: [['height', 'weight', 0.4]], note: 'From the methods section.' }],
      latent: { fitness: { mean: 0, sd: 1, note: 'Not measured.' } },
    };
    expectAccepted(COHORT, annotated);
    expect(records(annotated, 4)).toEqual(records(plain, 4));
  });
});

describe('unknown keys', () => {
  it('reports an unknown top-level key and suggests the one that was meant', () => {
    const issue = expectSpecError(COHORT, { variable: { age: { mean: 55, sd: 12 } } } as never, 'unknown-key', 'variable');
    expect(issue.hint ?? issue.message).toMatch(/did you mean/i);
    expect(issue.hint ?? issue.message).toContain('"variables"');
  });

  for (const [wrong, right] of [['corelations', 'correlations'], ['latents', 'latent'], ['seeds', 'seed'], ['joints', 'joint'], ['record', 'records']] as const) {
    it(`suggests "${right}" for "${wrong}"`, () => {
      const issue = expectSpecError(COHORT, { [wrong]: right === 'seed' || right === 'records' ? 1 : [] } as never, 'unknown-key', wrong);
      expect(issue.hint ?? issue.message).toContain(`"${right}"`);
    });
  }

  it('lists the known keys when nothing is close', () => {
    const issue = expectSpecError(COHORT, { zzz: 1 } as never, 'unknown-key', 'zzz');
    for (const key of ['variables', 'joint', 'correlations', 'latent', 'missing', 'seed', 'records', 'decimals']) expect(issue.hint ?? issue.message).toContain(key);
  });
});

describe('a faulty specification', () => {
  const FAULTY: SimulationSpec = {
    variables: {
      age: { mean: 55, sd: -1 },
      hieght: { mean: 170, sd: 9 },
      site: { probabilities: { North: 0.7, South: 0.6 } },
    },
    correlations: [{ pairs: [['age', 'height', 2]] }],
  };

  it('makes createSimulator throw a SchemaSimError with code "spec" and the issues in details', () => {
    const error = thrownBy(COHORT, FAULTY);
    expect(error).toBeInstanceOf(SchemaSimError);
    expect(error.code).toBe('spec');
    const issues = (error.details as { issues: Issue[] }).issues;
    expect(issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(['bad-distribution', 'unknown-variable', 'probabilities-exceed-one', 'bad-correlations']));
    expect(error.message).toContain('hieght');
  });

  it('is reported by check() without throwing, every problem at once', () => {
    const checked = check({ schemas: COHORT, spec: FAULTY, records: 20 });
    expect(checked.ok).toBe(false);
    const errors = checked.issues.filter((issue) => issue.severity === 'error');
    expect(errors.map((issue) => `${issue.code} at ${issue.path}`)).toEqual(
      expect.arrayContaining(['bad-distribution at variables.age', 'unknown-variable at variables.hieght', 'probabilities-exceed-one at variables.site.probabilities']),
    );
    expect(errors.some((issue) => issue.code === 'bad-correlations' && issue.path.startsWith('correlations[0]'))).toBe(true);
  });

  it('gives every issue a severity, a code, a path and a message', () => {
    for (const issue of check({ schemas: COHORT, spec: FAULTY, records: 20 }).issues) {
      expect(['error', 'warning', 'info']).toContain(issue.severity);
      expect(issue.code).toMatch(/^[a-z][a-z-]*$/);
      expect(typeof issue.path).toBe('string');
      expect(issue.message.length).toBeGreaterThan(5);
      if (issue.hint !== undefined) expect(issue.hint.length).toBeGreaterThan(5);
    }
  });

  it('reports the same errors from check() as createSimulator throws', () => {
    const thrown = ((thrownBy(COHORT, FAULTY).details as { issues: Issue[] }).issues ?? []).filter((issue) => issue.severity === 'error');
    const checked = check({ schemas: COHORT, spec: FAULTY, records: 20 }).issues.filter((issue) => issue.severity === 'error');
    const key = (issue: Issue): string => `${issue.code} at ${issue.path}`;
    expect(new Set(checked.map(key))).toEqual(new Set(thrown.map(key)));
  });

  it('does not throw for a specification that only earns warnings; the simulator holds them', () => {
    const spec: SimulationSpec = { variables: { site: { probabilities: { North: 0.2, South: 0.2, East: 0.2 } } } };
    const sim = createSimulator({ schemas: COHORT, spec });
    expect(sim.issues.map((issue) => `${issue.severity} ${issue.code}`)).toContain('warning probabilities-rescaled');
    const checked = check({ schemas: COHORT, spec, records: 20 });
    expect(checked.ok).toBe(true);
    expect(checked.issues.map((issue) => `${issue.severity} ${issue.code}`)).toContain('warning probabilities-rescaled');
  });

  it('raises no issue for no specification, an empty one, or sections that are empty', () => {
    expect(createSimulator({ schemas: COHORT }).issues).toEqual([]);
    expectAccepted(COHORT, {});
    expectAccepted(COHORT, { variables: {}, joint: [], correlations: [], latent: {} });
    expect(check({ schemas: COHORT }).ok).toBe(true);
  });

  for (const [what, section] of [['variables', []], ['variables', 'age'], ['latent', []], ['joint', {}], ['correlations', {}]] as const) {
    it(`reports a "${what}" section of the wrong type (${JSON.stringify(section)})`, () => {
      const error = thrownBy(COHORT, { [what]: section } as never);
      expect(error.code).toBe('spec');
      const issues = (error.details as { issues?: Issue[] } | undefined)?.issues ?? [];
      expect(issues.some((issue) => issue.severity === 'error' && issue.path === what)).toBe(true);
    });
  }

  describe('with a value of the wrong kind somewhere inside: an error at that place, never a crash', () => {
    const malformed: Array<[what: string, spec: unknown, code: string, at: string]> = [
      ['an entry that is null', { variables: { age: null } }, 'malformed-entry', 'variables.age'],
      ['an entry that is a number', { variables: { age: 55 } }, 'malformed-entry', 'variables.age'],
      ['probabilities that are null', { variables: { site: { probabilities: null } } }, 'bad-probability', 'variables.site.probabilities'],
      ['probabilities that are a list', { variables: { site: { probabilities: [0.5, 0.5] } } }, 'bad-probability', 'variables.site.probabilities'],
      ['weights that are text', { variables: { site: { weights: 'North' } } }, 'bad-probability', 'variables.site.weights'],
      ['values that are a number', { variables: { note: { values: 3 } } }, 'malformed-entry', 'variables.note.values'],
      ['a formula that is null', { variables: { bmi: { formula: null } } }, 'bad-formula', 'variables.bmi.formula'],
      ['cases that are null', { variables: { height: { cases: null } } }, 'bad-cases', 'variables.height.cases'],
      ['a case that is null', { variables: { height: { cases: [null] } } }, 'bad-case', 'variables.height.cases[0]'],
      ['a condition that is a list', { variables: { height: { cases: [{ when: ['sex', 1], mean: 170, sd: 8 }] } } }, 'bad-condition', 'variables.height.cases[0].when'],
      ['bins that are null', { variables: { age: { bins: null } } }, 'incomplete-distribution', 'variables.age'],
      ['a bin that is null', { variables: { age: { bins: [null] } } }, 'bad-bin', 'variables.age.bins[0]'],
      ['quantiles that are a list', { variables: { age: { quantiles: [20, 50] } } }, 'incomplete-distribution', 'variables.age'],
      ['an iqr that is null', { variables: { age: { median: 50, iqr: null } } }, 'bad-iqr', 'variables.age.iqr'],
      ['a mean that is an object', { variables: { age: { mean: {}, sd: 3 } } }, 'bad-number', 'variables.age.mean'],
      ['a family that is a number', { variables: { age: { dist: 3 } } }, 'unknown-distribution', 'variables.age.dist'],
      ['decimals that are null', { variables: { height: { decimals: null } } }, 'bad-decimals', 'variables.height.decimals'],
      ['a count that is null', { variables: { visits: { count: null } } }, 'bad-count', 'variables.visits.count'],
      ['count cases that are null', { variables: { visits: { count: { cases: null } } } }, 'bad-cases', 'variables.visits.count.cases'],
      ['a count case that is null', { variables: { visits: { count: { cases: [null] } } } }, 'bad-case', 'variables.visits.count.cases[0]'],
      ['count probabilities that are a list', { variables: { visits: { count: { probabilities: [0.5, 0.5] } } } }, 'bad-count', 'variables.visits.count.probabilities'],
      ['a count formula that is null', { variables: { visits: { count: { formula: null } } } }, 'bad-formula', 'variables.visits.count.formula'],
      ['a count that equals a number instead of a variable', { variables: { visits: { count: { equals: 2 } } } }, 'bad-count', 'variables.visits.count.equals'],
      ['a latent variable that is null', { latent: { fitness: null } }, 'bad-latent', 'latent.fitness'],
      ['a latent variable that is a number', { latent: { fitness: 1 } }, 'bad-latent', 'latent.fitness'],
      ['a latent variable without a specification', { latent: { fitness: {} } }, 'bad-latent', 'latent.fitness'],
      ['latent cases that are null', { latent: { fitness: { cases: null } } }, 'bad-cases', 'latent.fitness.cases'],
      ['a latent case that is null', { latent: { fitness: { cases: [null] } } }, 'bad-case', 'latent.fitness.cases[0]'],
      ['a latent formula that is null', { latent: { fitness: { formula: null } } }, 'bad-formula', 'latent.fitness.formula'],
      ['latent values that are null', { latent: { fitness: { values: null } } }, 'bad-latent', 'latent.fitness'],
      ['a joint table that is null', { joint: [null] }, 'bad-joint', 'joint[0]'],
      ['a joint row that is null', { joint: [{ variables: ['sex', 'site'], table: [null] }] }, 'bad-joint', 'joint[0].table[0]'],
      ['a compact joint row that is null', { joint: [{ variables: ['sex', 'site'], rows: [null] }] }, 'bad-joint', 'joint[0].rows[0]'],
      ['a correlation block that is null', { correlations: [null] }, 'bad-correlations', 'correlations[0]'],
      ['a pair that is null', { correlations: [{ pairs: [null] }] }, 'bad-correlations', 'correlations[0].pairs'],
      ['a matrix that is null', { correlations: [{ variables: ['age', 'height'], matrix: null }] }, 'bad-correlations', 'correlations[0]'],
    ];
    for (const [what, spec, code, at] of malformed) {
      it(`reports ${what}`, () => {
        const issue = expectSpecError(COHORT, spec as SimulationSpec, code, at);
        expect(issue.path).toBe(at);
        expect(issue.message).not.toMatch(/TypeError|Cannot read|undefined is not|is not a function|is not iterable/);
      });
    }

    describe('whatever else goes wrong while an entry is read (here: a key that fails when it is looked at)', () => {
      /** An object whose key `key` throws the error a mistake nobody foresaw would throw. */
      const failing = (key: string, rest: Record<string, unknown> = {}): Record<string, unknown> =>
        Object.defineProperty({ ...rest }, key, {
          enumerable: true,
          get() {
            throw new TypeError(`Cannot read properties of undefined (reading '${key}')`);
          },
        });
      const unforeseen: Array<[where: string, spec: () => unknown, at: string]> = [
        ['an entry of variables', () => ({ variables: { age: failing('mean', { sd: 3 }) } }), 'variables.age'],
        ['a case of an entry', () => ({ variables: { age: { cases: [failing('mean', { sd: 3 })] } } }), 'variables.age'],
        ['the count of a list', () => ({ variables: { visits: { count: failing('mean') } } }), 'variables.visits.count'],
        ['a latent variable', () => ({ latent: { fitness: failing('sd', { mean: 0 }) } }), 'latent.fitness'],
        ['a joint table', () => ({ joint: [failing('table', { variables: ['sex', 'site'] })] }), 'joint[0]'],
        ['a correlation block', () => ({ correlations: [failing('pairs')] }), 'correlations[0]'],
      ];
      for (const [where, spec, at] of unforeseen) {
        it(`in ${where}: an error "malformed-entry" at ${at}, the other entries are still read, and check() does not throw`, () => {
          const faulty = { ...(spec() as SimulationSpec), description: 'x' };
          const withAnother = { ...faulty, variables: { ...(faulty.variables ?? {}), height: { mean: 170, sd: -1 } } } as SimulationSpec;
          const issues = ((thrownBy(COHORT, withAnother).details as { issues: Issue[] }).issues ?? []).filter((issue) => issue.severity === 'error');
          const found = issues.find((issue) => issue.code === 'malformed-entry');
          expect(found?.path).toBe(at);
          expect(issues.some((issue) => issue.code === 'bad-distribution' && issue.path.startsWith('variables.height'))).toBe(true);
          const checked = check({ schemas: COHORT, spec: withAnother, records: 10 });
          expect(checked.ok).toBe(false);
        });
      }
    });

    it('still reads the other entries: every mistake is listed, each at its place', () => {
      const spec = { variables: { age: null, height: { cases: [null] }, site: { probabilities: { North: 2 } } }, latent: { fitness: 1 }, joint: [null], correlations: [{ pairs: [null] }] };
      const issues = ((thrownBy(COHORT, spec as never).details as { issues: Issue[] }).issues ?? []).filter((issue) => issue.severity === 'error');
      expect(issues.map((issue) => issue.path)).toEqual(
        expect.arrayContaining(['variables.age', 'variables.height.cases[0]', 'variables.site.probabilities.North', 'latent.fitness', 'joint[0]', 'correlations[0].pairs']),
      );
    });
  });

  describe('that is not even an object, or whose seed is neither a number nor text', () => {
    const cases = [
      ['a specification that is a list', { spec: [] as never }],
      ['a specification that is text', { spec: 'age: mean 55' as never }],
      ['a seed that is an object', { spec: { seed: { value: 1 } as never } }],
    ] as const;
    const thrownFor = (options: (typeof cases)[number][1]): unknown => {
      try {
        createSimulator({ schemas: COHORT, ...options });
      } catch (error) {
        return error;
      }
      return undefined;
    };

    for (const [what, options] of cases) {
      it(`${what}: createSimulator throws with code "spec", and check() reports an error without throwing`, () => {
        const thrown = thrownFor(options);
        expect(thrown).toBeInstanceOf(SchemaSimError);
        expect((thrown as SchemaSimError).code).toBe('spec');
        const checked = check({ schemas: COHORT, ...options, records: 10 });
        expect(checked.ok).toBe(false);
        expect(checked.issues.some((issue) => issue.severity === 'error')).toBe(true);
      });
    }

    it('the thrown error lists the issue in details.issues, like every other faulty specification', () => {
      const without = cases.filter(([, options]) => {
        const issues = ((thrownFor(options) as SchemaSimError).details as { issues?: Issue[] } | undefined)?.issues;
        return !(Array.isArray(issues) && issues.length > 0);
      });
      expect(without.map(([what]) => what), 'faulty specifications whose error carries no details.issues').toEqual([]);
    });
  });
});
