/**
 * Coded variables in a specification: `probabilities`, `weights`, `values` and `value`; naming
 * levels by value and by label; what happens to the probability that is not given; special
 * codes; and the errors for a level, key or variable that does not exist.
 */
import { describe, expect, it } from 'vitest';
import {
  DK,
  DONT_KNOW,
  NA,
  NOT_APPLICABLE,
  REFUSED,
  RF,
  coded,
  draw,
  expectAccepted,
  expectDistribution,
  expectShare,
  expectShares,
  expectSpecError,
  expectSpecWarning,
  measure,
  numbers,
  shares,
  special,
  table,
  whole,
} from './helpers.js';
import type { Row } from './helpers.js';
import { continuous, density, discrete, mass, rounded } from './theory.js';

const N = 20_000;

/** Smoking status: four answers, "not applicable" and "refused". */
const SMOKING = table({ status: coded({ 1: 'Never', 2: 'Former', 3: 'Current', 4: 'Occasional' }, NOT_APPLICABLE, REFUSED) });

/** Cigarettes per day: a count from 1 to 60, or 0 for "None", or a special code. */
const CIGARETTES = table({ cigarettes: { anyOf: [{ type: 'integer', minimum: 1, maximum: 60 }, { const: 0, title: 'None' }, NOT_APPLICABLE, REFUSED] } });

const smoking = (entry: Record<string, unknown>, n = N): Row[] => draw(SMOKING, { variables: { status: entry } }, n);

describe('a schema without a specification', () => {
  it('makes the substantive levels of a coded variable equally likely and never writes a special code', () => {
    expectShares(draw(SMOKING, {}, N), 'status', { '1': 0.25, '2': 0.25, '3': 0.25, '4': 0.25 });
  });

  it('spreads a whole-number measurement evenly over its range', () => {
    const rows = draw(table({ die: whole(1, 6) }), {}, N);
    expectShares(rows, 'die', { '1': 1 / 6, '2': 1 / 6, '3': 1 / 6, '4': 1 / 6, '5': 1 / 6, '6': 1 / 6 });
  });

  it('spreads a measurement with decimals evenly over its range', () => {
    const rows = draw(table({ score: measure(20, 80) }), {}, N);
    expectDistribution(numbers(rows, 'score'), continuous(density.uniform(20, 80), 20, 80), 0.1, 'score');
  });

  it('never writes the special codes of a measurement', () => {
    const rows = draw(table({ weight: measure(30, 200, DONT_KNOW, REFUSED) }), {}, N);
    expect(numbers(rows, 'weight').filter((x) => x < 30 || x > 200)).toEqual([]);
    expectDistribution(numbers(rows, 'weight'), continuous(density.uniform(30, 200), 30, 200), 0.1, 'weight');
  });

  it('makes true and false equally likely', () => {
    expectShares(draw(table({ fasting: { type: 'boolean' } }), {}, N), 'fasting', { true: 0.5, false: 0.5 });
  });
});

describe('probabilities', () => {
  it('gives each listed level its probability, naming levels by value', () => {
    expectShares(smoking({ probabilities: { '1': 0.55, '2': 0.3, '3': 0.1, '4': 0.05 } }), 'status', { '1': 0.55, '2': 0.3, '3': 0.1, '4': 0.05 });
  });

  it('gives each listed level its probability, naming levels by label', () => {
    expectShares(smoking({ probabilities: { Never: 0.55, Former: 0.3, Current: 0.1, Occasional: 0.05 } }), 'status', { '1': 0.55, '2': 0.3, '3': 0.1, '4': 0.05 });
  });

  it('matches labels without regard to case', () => {
    expectShares(smoking({ probabilities: { never: 0.55, FORMER: 0.3, 'cUrReNt': 0.1, occasional: 0.05 } }), 'status', { '1': 0.55, '2': 0.3, '3': 0.1, '4': 0.05 });
  });

  it('accepts values and labels side by side', () => {
    expectShares(smoking({ probabilities: { '1': 0.55, Former: 0.3, '3': 0.1, Occasional: 0.05 } }), 'status', { '1': 0.55, '2': 0.3, '3': 0.1, '4': 0.05 });
  });

  it('shares what is left of 1 equally among the substantive levels that are not listed', () => {
    expectShares(smoking({ probabilities: { Never: 0.55 } }), 'status', { '1': 0.55, '2': 0.15, '3': 0.15, '4': 0.15 });
  });

  it('gives a special code a probability only when it is listed', () => {
    const rows = smoking({ probabilities: { Former: 0.7, Refused: 0.1 } });
    expectShares(rows, 'status', { '2': 0.7, [String(RF)]: 0.1, '1': 0.2 / 3, '3': 0.2 / 3, '4': 0.2 / 3 });
    expect(shares(rows, 'status')[String(NA)]).toBeUndefined();
  });

  it('takes a special code by its value and leaves the rest to the substantive levels, equally', () => {
    expectShares(smoking({ probabilities: { '-999': 0.02 } }), 'status', { [String(RF)]: 0.02, '1': 0.245, '2': 0.245, '3': 0.245, '4': 0.245 });
  });

  it('gives a number picked out of a range exactly its probability, and the rest of the range what is left', () => {
    // A loaded die: six comes up half the time, the other faces share the other half.
    const rows = draw(table({ die: whole(1, 6) }), { variables: { die: { probabilities: { '6': 0.5 } } } }, N);
    expectShares(rows, 'die', { '6': 0.5, '1': 0.1, '2': 0.1, '3': 0.1, '4': 0.1, '5': 0.1 });
  });

  it('with a distribution beside it, a number picked out of the range gets exactly its probability and the distribution describes the rest', () => {
    // docs/specification.md: "list the codes and give the distribution of the rest". Four in ten made no visit;
    // the others follow a Poisson distribution that starts at one visit.
    const rows = draw(table({ visits: whole(0, 30) }), { variables: { visits: { probabilities: { '0': 0.4 }, dist: 'poisson', mean: 3 } } }, N);
    expectShare(shares(rows, 'visits')['0'] ?? 0, 0.4, rows.length, 'share without a visit');
    expectDistribution(numbers(rows, 'visits').filter((x) => x > 0), discrete(mass.poisson(3), 1, 30), 1, 'visits of those with at least one');
  });

  it('a number picked out at the top of a range leaves the rest of the range below it', () => {
    // "99 or more" beside the counts below it.
    const rows = draw(table({ partners: whole(0, 99) }), { variables: { partners: { probabilities: { '99': 0.05 }, min: 0, max: 20 } } }, N);
    expectShare(shares(rows, 'partners')['99'] ?? 0, 0.05, rows.length, 'share with 99');
    expectDistribution(numbers(rows, 'partners').filter((x) => x !== 99), discrete(() => 1, 0, 20), 1, 'the others, evenly from 0 to 20');
  });

  it('lets "*" stand for everything else', () => {
    expectShares(smoking({ probabilities: { Never: 0.4, '*': 0.6 } }), 'status', { '1': 0.4, '2': 0.2, '3': 0.2, '4': 0.2 });
  });

  it('lets "*" share its probability among the substantive levels only', () => {
    expectShares(smoking({ probabilities: { Refused: 0.1, '*': 0.9 } }), 'status', { [String(RF)]: 0.1, '1': 0.225, '2': 0.225, '3': 0.225, '4': 0.225 });
  });

  it('rescales probabilities that cover every substantive level but add up to less than 1, with a warning', () => {
    const entry = { probabilities: { '1': 0.4, '2': 0.2, '3': 0.1, '4': 0.1 } };
    expectSpecWarning(SMOKING, { variables: { status: entry } }, 'probabilities-rescaled', 'variables.status');
    expectShares(smoking(entry), 'status', { '1': 0.5, '2': 0.25, '3': 0.125, '4': 0.125 });
  });

  it('accepts probabilities that add up to exactly 1 without remark', () => {
    expectAccepted(SMOKING, { variables: { status: { probabilities: { '1': 0.1, '2': 0.2, '3': 0.3, '4': 0.4 } } } });
    expectAccepted(SMOKING, { variables: { status: { probabilities: { '1': 0.1, '2': 0.2, '3': 0.3, '4': 0.3, '-999': 0.1 } } } });
  });

  it('names true, false and null as text', () => {
    expectShares(draw(table({ fasting: { type: 'boolean' } }), { variables: { fasting: { probabilities: { true: 0.7 } } } }, N), 'fasting', { true: 0.7, false: 0.3 });
    const scores = table({ score: { type: ['integer', 'null'], minimum: 0, maximum: 10 } });
    const rows = draw(scores, { variables: { score: { probabilities: { null: 0.25 } } } }, N);
    expectShare(shares(rows, 'score').null ?? 0, 0.25, N, 'share of null');
    expect(numbers(rows, 'score').every((x) => Number.isInteger(x) && x >= 0 && x <= 10)).toBe(true);
  });

  it('names text codes by their value or their label', () => {
    const schemas = table({ sample: coded({ S: 'Serum', P: 'Plasma', U: 'Urine' }, special('.m', 'Missing')) });
    const rows = draw(schemas, { variables: { sample: { probabilities: { S: 0.5, plasma: 0.2, '.m': 0.1 } } } }, N);
    expectShares(rows, 'sample', { '"S"': 0.5, '"P"': 0.2, '".m"': 0.1, '"U"': 0.2 });
  });

  describe('for a variable that holds a measurement and codes together', () => {
    it('gives the listed code its probability and spreads the rest along the distribution', () => {
      const rows = draw(CIGARETTES, { variables: { cigarettes: { probabilities: { '-999': 0.02, '0': 0.3 }, mean: 15, sd: 5 } } }, 40_000);
      expectShare(shares(rows, 'cigarettes')[String(RF)] ?? 0, 0.02, rows.length, 'share refused');
      expectShare(shares(rows, 'cigarettes')['0'] ?? 0, 0.3, rows.length, 'share with none');
      expect(shares(rows, 'cigarettes')[String(NA)]).toBeUndefined();
      const counts = numbers(rows, 'cigarettes', RF, 0);
      expectShare(counts.length / rows.length, 0.68, rows.length, 'share with a count');
      expectDistribution(counts, rounded(density.normal(15, 5), 1, 60), 1, 'cigarettes among smokers');
    });

    it('writes no special code when only a distribution is given', () => {
      const schemas = table({ weight: measure(30, 200, DONT_KNOW, REFUSED) });
      const rows = draw(schemas, { variables: { weight: { mean: 75, sd: 12 } } }, N);
      expect(shares(rows, 'weight')[String(RF)]).toBeUndefined();
      expect(shares(rows, 'weight')[String(DK)]).toBeUndefined();
      expectDistribution(numbers(rows, 'weight'), continuous(density.normal(75, 12), 30, 200), 0.1, 'weight');
    });

    it('spreads the rest evenly over the range when no distribution is given', () => {
      const schemas = table({ weight: measure(30, 200, DONT_KNOW, REFUSED) });
      const rows = draw(schemas, { variables: { weight: { probabilities: { Refused: 0.1 } } } }, N);
      expectShare(shares(rows, 'weight')[String(RF)] ?? 0, 0.1, N, 'share refused');
      expect(shares(rows, 'weight')[String(DK)]).toBeUndefined();
      expectDistribution(numbers(rows, 'weight', RF), continuous(density.uniform(30, 200), 30, 200), 0.1, 'weight');
    });

    it('lets "*" stand for the measurement', () => {
      const rows = draw(CIGARETTES, { variables: { cigarettes: { probabilities: { '0': 0.25, '*': 0.75 }, mean: 15, sd: 5 } } }, N);
      expectShare(shares(rows, 'cigarettes')['0'] ?? 0, 0.25, N, 'share with none');
      expectDistribution(numbers(rows, 'cigarettes', 0), rounded(density.normal(15, 5), 1, 60), 1, 'cigarettes among smokers');
    });
  });

  describe('errors', () => {
    it('reports a level that does not exist, and lists the levels that do', () => {
      const issue = expectSpecError(SMOKING, { variables: { status: { probabilities: { '7': 0.2 } } } }, 'unknown-level', 'variables.status.probabilities');
      const text = `${issue.message} ${issue.hint ?? ''}`;
      for (const label of ['Never', 'Former', 'Current', 'Occasional', 'Refused']) expect(text).toContain(label);
    });

    it('reports a label that does not exist', () => {
      expectSpecError(SMOKING, { variables: { status: { probabilities: { 'Ex-smoker': 0.2 } } } }, 'unknown-level', 'variables.status.probabilities');
    });

    it('reports probabilities that add up to more than 1', () => {
      expectSpecError(SMOKING, { variables: { status: { probabilities: { '1': 0.7, '2': 0.6 } } } }, 'probabilities-exceed-one', 'variables.status.probabilities');
    });

    it('reports a probability above 1', () => {
      expectSpecError(SMOKING, { variables: { status: { probabilities: { '1': 1.2 } } } }, 'bad-probability', 'variables.status.probabilities.1');
    });

    it('reports a negative probability', () => {
      expectSpecError(SMOKING, { variables: { status: { probabilities: { '1': -0.1 } } } }, 'bad-probability', 'variables.status.probabilities.1');
    });

    it('reports a probability that is not a number', () => {
      expectSpecError(SMOKING, { variables: { status: { probabilities: { '1': 'half' as unknown as number } } } }, 'bad-probability', 'variables.status.probabilities.1');
    });

    it('reports a level that is listed twice, once by value and once by label', () => {
      expectSpecError(SMOKING, { variables: { status: { probabilities: { '1': 0.3, Never: 0.3 } } } }, 'duplicate-level', 'variables.status.probabilities');
    });

    it('reports probabilities and weights given together', () => {
      expectSpecError(SMOKING, { variables: { status: { probabilities: { '1': 0.3 }, weights: { '2': 1 } } } }, 'conflict', 'variables.status');
    });
  });
});

describe('weights', () => {
  it('rescales relative weights to probabilities; levels that are not listed get none', () => {
    expectShares(smoking({ weights: { '1': 320, Former: 110, Current: 120 } }), 'status', { '1': 320 / 550, '2': 110 / 550, '3': 120 / 550 });
  });

  it('gives a special code its weight when it is listed', () => {
    expectShares(smoking({ weights: { Never: 6, Refused: 2, 'Not applicable': 2 } }), 'status', { '1': 0.6, [String(RF)]: 0.2, [String(NA)]: 0.2 });
  });

  it('lets "*" share its weight among the substantive levels that are not listed', () => {
    expectShares(smoking({ weights: { Never: 3, '*': 1 } }), 'status', { '1': 0.75, '2': 0.25 / 3, '3': 0.25 / 3, '4': 0.25 / 3 });
  });

  it('reports a level that does not exist', () => {
    expectSpecError(SMOKING, { variables: { status: { weights: { '1': 3, Sometimes: 1 } } } }, 'unknown-level', 'variables.status.weights');
  });

  it('reports a negative weight', () => {
    expectSpecError(SMOKING, { variables: { status: { weights: { '1': 3, '2': -1 } } } }, 'bad-probability', 'variables.status.weights.2');
  });

  it('reports weights that leave nothing to draw', () => {
    expectSpecError(SMOKING, { variables: { status: { weights: { '1': 0, '2': 0 } } } }, 'nothing-to-draw', 'variables.status');
  });
});

describe('values', () => {
  it('draws the listed values and no others, equally often', () => {
    expectShares(smoking({ values: [1, 3] }), 'status', { '1': 0.5, '3': 0.5 });
  });

  it('accepts labels in the list', () => {
    expectShares(smoking({ values: ['Never', 'Current', 'Occasional'] }), 'status', { '1': 1 / 3, '3': 1 / 3, '4': 1 / 3 });
  });

  it('draws values with weights when given as an object', () => {
    expectShares(smoking({ values: { '1': 5, Former: 3, Current: 2 } }), 'status', { '1': 0.5, '2': 0.3, '3': 0.2 });
  });

  it('draws a special code that is listed', () => {
    expectShares(smoking({ values: [1, -999] }), 'status', { '1': 0.5, [String(RF)]: 0.5 });
  });

  it('gives free text plausible content', () => {
    const schemas = table({ occupation: { type: 'string', minLength: 1 } });
    expectShares(draw(schemas, { variables: { occupation: { values: ['teacher', 'nurse', 'farm worker', 'driver'] } } }, N), 'occupation', {
      '"teacher"': 0.25,
      '"nurse"': 0.25,
      '"farm worker"': 0.25,
      '"driver"': 0.25,
    });
    expectShares(draw(schemas, { variables: { occupation: { values: { Alder: 5, Birch: 3, Cedar: 2 } } } }, N), 'occupation', { '"Alder"': 0.5, '"Birch"': 0.3, '"Cedar"': 0.2 });
  });

  it('picks single numbers out of a range', () => {
    const rows = draw(table({ dose: whole(0, 100) }), { variables: { dose: { values: [10, 25, 50] } } }, N);
    expectShares(rows, 'dose', { '10': 1 / 3, '25': 1 / 3, '50': 1 / 3 });
  });

  it('reports a value the schema does not allow', () => {
    expectSpecError(SMOKING, { variables: { status: { values: [1, 9] } } }, 'invalid-value', 'variables.status.values');
    expectSpecError(table({ dose: whole(0, 100) }), { variables: { dose: { values: [10, 250] } } }, 'invalid-value', 'variables.dose.values');
    expectSpecError(table({ id: { type: 'string', pattern: '^[A-Z]{3}$' } }), { variables: { id: { values: ['ABC', 'abcd'] } } }, 'invalid-value', 'variables.id.values');
  });

  it('reports an empty list, and weights that are all zero: nothing is left to draw', () => {
    const error = expectSpecError(SMOKING, { variables: { status: { values: [] } } }, 'nothing-to-draw', 'variables.status.values');
    expect(error.severity).toBe('error');
    expectSpecError(SMOKING, { variables: { status: { values: { '1': 0, '2': 0 } } } }, 'nothing-to-draw', 'variables.status.values');
  });

  it('reports "values" that is neither a list nor values with weights', () => {
    expectSpecError(SMOKING, { variables: { status: { values: 3 as never } } }, 'malformed-entry', 'variables.status.values');
    expectSpecError(SMOKING, { variables: { status: { values: null as never } } }, 'malformed-entry', 'variables.status.values');
  });
});

describe('value', () => {
  it('always writes the one value, named by value or by label', () => {
    expectShares(smoking({ value: 2 }, 500), 'status', { '2': 1 });
    expectShares(smoking({ value: 'Current' }, 500), 'status', { '3': 1 });
  });

  it('can be a special code', () => {
    expectShares(smoking({ value: 'Refused' }, 500), 'status', { [String(RF)]: 1 });
    expectShares(smoking({ value: -666 }, 500), 'status', { [String(NA)]: 1 });
  });

  it('can be a number within a range, a text, true or null', () => {
    const schemas = table({ wave: whole(1, 9), site: { type: 'string' }, consent: { type: 'boolean' }, score: { type: ['number', 'null'], minimum: 0, maximum: 1 } });
    const rows = draw(schemas, { variables: { wave: { value: 3 }, site: { value: 'Alder Clinic' }, consent: { value: true }, score: { value: null } } }, 200);
    for (const row of rows) expect(row).toEqual({ wave: 3, site: 'Alder Clinic', consent: true, score: null });
  });

  it('reports a value the schema does not allow', () => {
    expectSpecError(SMOKING, { variables: { status: { value: 9 } } }, 'unknown-level', 'variables.status.value');
    expectSpecError(table({ wave: whole(1, 9) }), { variables: { wave: { value: 12 } } }, 'unknown-level', 'variables.wave.value');
  });
});

describe('names that do not exist', () => {
  it('reports an unknown variable and suggests the one that was meant', () => {
    const issue = expectSpecError(SMOKING, { variables: { statu: { probabilities: { '1': 0.5 } } } }, 'unknown-variable', 'variables.statu');
    expect(issue.hint ?? issue.message).toContain('status');
  });

  it('reports an unknown key of a variable and suggests the one that was meant', () => {
    const issue = expectSpecError(SMOKING, { variables: { status: { probabilites: { '1': 0.5 } } as never } }, 'unknown-key', 'variables.status.probabilites');
    expect(issue.hint ?? issue.message).toMatch(/did you mean/i);
    expect(issue.hint ?? issue.message).toContain('"probabilities"');
  });

  it('reports an entry that is not an object', () => {
    expectSpecError(SMOKING, { variables: { status: 0.5 as never } }, 'malformed-entry', 'variables.status');
    expectSpecError(SMOKING, { variables: { status: null as never } }, 'malformed-entry', 'variables.status');
    expectSpecError(SMOKING, { variables: 'status' as never }, 'malformed-entry', 'variables');
  });

  it('reports a table of probabilities that is not a table', () => {
    expectSpecError(SMOKING, { variables: { status: { probabilities: null as never } } }, 'bad-probability', 'variables.status.probabilities');
    expectSpecError(SMOKING, { variables: { status: { weights: [1, 2] as never } } }, 'bad-probability', 'variables.status.weights');
  });
});

describe('naming variables by path', () => {
  const NESTED = table({
    address: { type: 'object', properties: { region: coded({ 1: 'North', 2: 'South', 3: 'East' }) }, required: ['region'], additionalProperties: false },
    visits: {
      type: 'array',
      minItems: 2,
      maxItems: 2,
      items: { type: 'object', properties: { weight: measure(30, 200, REFUSED) }, required: ['weight'], additionalProperties: false },
    },
    symptoms: { type: 'array', minItems: 2, maxItems: 2, items: coded({ 1: 'Cough', 2: 'Fever', 3: 'Fatigue', 4: 'Headache' }) },
    labs: { type: 'object', propertyNames: { pattern: '^LAB[0-9]{2}$' }, minProperties: 2, maxProperties: 2, additionalProperties: measure(0, 500) },
  });

  it('reaches a variable inside a group with a dot', () => {
    const rows = draw(NESTED, { variables: { 'address.region': { probabilities: { North: 0.7, South: 0.2, East: 0.1 } } } }, 10_000);
    const regions = rows.map((row) => ({ region: (row.address as Row).region as number }));
    expectShares(regions, 'region', { '1': 0.7, '2': 0.2, '3': 0.1 });
  });

  it('reaches a variable of every entry of a list with []', () => {
    const rows = draw(NESTED, { variables: { 'visits[].weight': { probabilities: { Refused: 0.1 }, mean: 80, sd: 10 } } }, 10_000);
    const weights = rows.flatMap((row) => (row.visits as Row[]).map((visit) => ({ weight: visit.weight as number })));
    expect(weights).toHaveLength(20_000);
    expectShare(shares(weights, 'weight')[String(RF)] ?? 0, 0.1, weights.length, 'share refused');
    expectDistribution(numbers(weights, 'weight', RF), continuous(density.normal(80, 10), 30, 200), 0.1, 'visit weight');
  });

  it('reaches the entries of a list of codes with []', () => {
    const rows = draw(NESTED, { variables: { 'symptoms[]': { values: ['Cough', 'Fever'] } } }, 2_000);
    for (const row of rows) for (const symptom of row.symptoms as number[]) expect([1, 2]).toContain(symptom);
  });

  it('reaches every value of a lookup with .*', () => {
    const rows = draw(NESTED, { variables: { 'labs.*': { mean: 40, sd: 5 } } }, 10_000);
    const results = rows.flatMap((row) => Object.values(row.labs as Record<string, number>));
    expect(results).toHaveLength(20_000);
    expectDistribution(results, continuous(density.normal(40, 5), 0, 500), 0.1, 'lab result');
  });

  it('suggests the full path when only the last part of a nested name is given', () => {
    const issue = expectSpecError(NESTED, { variables: { region: { probabilities: { North: 0.7 } } } }, 'unknown-variable', 'variables.region');
    expect(issue.hint ?? issue.message).toContain('address.region');
  });
});
