/**
 * `joint`: tables of value combinations. The simulated frequency of every cell matches the
 * table, combinations that are not listed never occur, values of range cells stay within the
 * range, and a variable of a table cannot be specified a second way.
 */
import { describe, expect, it } from 'vitest';
import type { JointSpec } from '../../src/index.js';
import {
  REFUSED,
  RF,
  coded,
  days,
  draw,
  expectAccepted,
  expectDistribution,
  expectShare,
  expectShares,
  expectSpecError,
  measure,
  numbers,
  table,
  whole,
} from './helpers.js';
import type { Row, SimulationSpec } from './helpers.js';
import { continuous, dayNumber, density, discrete, rounded } from './theory.js';

const N = 40_000;

const SURVEY = table({
  sex: coded({ 1: 'Male', 2: 'Female' }),
  status: coded({ 1: 'Never', 2: 'Former', 3: 'Current' }, REFUSED),
  site: coded({ 1: 'North', 2: 'South' }),
  age: whole(18, 90),
  weight: measure(30, 200, REFUSED),
  visit: { type: 'string', format: 'date' },
});

/**
 * The combinations of the given variables occur with the expected probabilities (keyed like
 * `1|3`: the values of the variables in order), and no other combination occurs.
 */
function expectCells(rows: Row[], names: string[], expected: Record<string, number>): void {
  const combined = rows.map((row) => ({ cell: names.map((name) => String(row[name])).join('|') }));
  expectShares(combined, 'cell', Object.fromEntries(Object.entries(expected).map(([cell, p]) => [JSON.stringify(cell), p])));
}

const SEX_BY_STATUS: Record<string, number> = { '1|1': 0.2, '1|2': 0.16, '1|3': 0.09, '2|1': 0.34, '2|2': 0.14, '2|3': 0.07 };

describe('joint tables of coded variables', () => {
  it('simulates every combination with the probability the table gives it', () => {
    const joint: JointSpec[] = [
      {
        variables: ['sex', 'status'],
        table: [
          { sex: 'Male', status: 'Never', p: 0.2 },
          { sex: 'Male', status: 'Former', p: 0.16 },
          { sex: 'Male', status: 'Current', p: 0.09 },
          { sex: 'Female', status: 'Never', p: 0.34 },
          { sex: 'Female', status: 'Former', p: 0.14 },
          { sex: 'Female', status: 'Current', p: 0.07 },
        ],
      },
    ];
    const rows = draw(SURVEY, { joint }, N);
    expectCells(rows, ['sex', 'status'], SEX_BY_STATUS);
    // The margins follow from the table.
    expectShares(rows, 'sex', { '1': 0.45, '2': 0.55 });
    expectShares(rows, 'status', { '1': 0.54, '2': 0.3, '3': 0.16 });
  });

  for (const key of ['weight', 'n', 'count'] as const) {
    it(`takes the weight of a row under "${key}" and rescales the weights, so counts work as they are`, () => {
      const counts: Array<[number, number, number]> = [[1, 1, 200], [1, 2, 160], [1, 3, 90], [2, 1, 340], [2, 2, 140], [2, 3, 70]];
      const joint: JointSpec[] = [{ variables: ['sex', 'status'], table: counts.map(([sex, status, count]) => ({ sex, status, [key]: count })) }];
      expectCells(draw(SURVEY, { joint }, N), ['sex', 'status'], SEX_BY_STATUS);
    });
  }

  it('takes rows in compact form: one value per variable, then the weight', () => {
    const joint: JointSpec[] = [
      { variables: ['sex', 'status'], rows: [['Male', 'Never', 0.2], ['Male', 'Former', 0.16], ['Male', 'Current', 0.09], ['Female', 'Never', 0.34], ['Female', 'Former', 0.14], [2, 3, 0.07]] },
    ];
    expectCells(draw(SURVEY, { joint }, N), ['sex', 'status'], SEX_BY_STATUS);
  });

  it('never simulates a combination that the table does not list', () => {
    const joint: JointSpec[] = [{ variables: ['sex', 'status'], table: [{ sex: 1, status: 1, p: 0.5 }, { sex: 2, status: 3, p: 0.5 }] }];
    expectCells(draw(SURVEY, { joint }, N), ['sex', 'status'], { '1|1': 0.5, '2|3': 0.5 });
  });

  it('takes a special code as a cell', () => {
    const joint: JointSpec[] = [
      { variables: ['sex', 'status'], table: [{ sex: 'Male', status: 'Never', n: 6 }, { sex: 'Male', status: 'Refused', n: 1 }, { sex: 'Female', status: -999, n: 3 }] },
    ];
    expectCells(draw(SURVEY, { joint }, N), ['sex', 'status'], { '1|1': 0.6, [`1|${RF}`]: 0.1, [`2|${RF}`]: 0.3 });
  });

  it('adds up the weights of rows that give the same combination', () => {
    const joint: JointSpec[] = [{ variables: ['sex', 'status'], table: [{ sex: 1, status: 1, n: 1 }, { sex: 1, status: 1, n: 2 }, { sex: 2, status: 2, n: 1 }] }];
    expectCells(draw(SURVEY, { joint }, N), ['sex', 'status'], { '1|1': 0.75, '2|2': 0.25 });
  });

  it('spans three variables', () => {
    const table3: Array<[number, number, number, number]> = [[1, 1, 1, 10], [1, 1, 2, 5], [1, 3, 1, 20], [2, 2, 2, 25], [2, 3, 1, 30], [2, 3, 2, 10]];
    const joint: JointSpec[] = [{ variables: ['sex', 'status', 'site'], rows: table3 }];
    const expected = Object.fromEntries(table3.map(([sex, status, site, n]) => [`${sex}|${status}|${site}`, n / 100]));
    expectCells(draw(SURVEY, { joint }, N), ['sex', 'status', 'site'], expected);
  });

  it('leaves variables outside the table as they were', () => {
    const joint: JointSpec[] = [{ variables: ['sex', 'status'], table: [{ sex: 1, status: 1, p: 0.5 }, { sex: 2, status: 3, p: 0.5 }] }];
    const rows = draw(SURVEY, { joint, variables: { site: { probabilities: { North: 0.8 } } } }, N);
    expectShares(rows, 'site', { '1': 0.8, '2': 0.2 });
    expectShares(rows.filter((row) => row.sex === 1), 'site', { '1': 0.8, '2': 0.2 });
  });

  it('holds two tables over different variables side by side', () => {
    const joint: JointSpec[] = [
      { variables: ['sex', 'status'], table: [{ sex: 1, status: 1, p: 0.5 }, { sex: 2, status: 3, p: 0.5 }] },
      { variables: ['site', 'age'], table: [{ site: 1, age: { max: 39 }, p: 0.3 }, { site: 2, age: { min: 40 }, p: 0.7 }] },
    ];
    const rows = draw(SURVEY, { joint }, N);
    expectCells(rows, ['sex', 'status'], { '1|1': 0.5, '2|3': 0.5 });
    expectShare(rows.filter((row) => row.site === 1 && (row.age as number) <= 39).length / N, 0.3, N, 'North and under 40');
    expectShare(rows.filter((row) => row.site === 2 && (row.age as number) >= 40).length / N, 0.7, N, 'South and 40 or over');
  });

  it('lets other variables depend on the variables of a table', () => {
    const joint: JointSpec[] = [{ variables: ['sex', 'status'], table: [{ sex: 1, status: 1, p: 0.25 }, { sex: 1, status: 3, p: 0.25 }, { sex: 2, status: 3, p: 0.5 }] }];
    const spec: SimulationSpec = { joint, variables: { site: { cases: [{ when: { sex: 'Male', status: 'Current' }, value: 'South' }, { value: 'North' }] } } };
    for (const row of draw(SURVEY, spec, 2_000)) expect(row.site).toBe(row.sex === 1 && row.status === 3 ? 2 : 1);
  });

  it('applies to the fields of the entries of a list', () => {
    const schemas = table({
      visits: {
        type: 'array',
        minItems: 3,
        maxItems: 3,
        items: { type: 'object', properties: { fasting: coded({ 0: 'No', 1: 'Yes' }), sample: coded({ 1: 'Blood', 2: 'Urine' }) }, required: ['fasting', 'sample'], additionalProperties: false },
      },
    });
    const joint: JointSpec[] = [{ variables: ['visits[].fasting', 'visits[].sample'], rows: [['Yes', 'Blood', 6], ['No', 'Blood', 1], ['No', 'Urine', 3]] }];
    const visits = draw(schemas, { joint }, 10_000).flatMap((row) => row.visits as Row[]);
    expectCells(visits, ['fasting', 'sample'], { '1|1': 0.6, '0|1': 0.1, '0|2': 0.3 });
  });
});

describe('joint tables with ranges of a numeric variable', () => {
  const AGE_BY_SEX: JointSpec[] = [
    {
      variables: ['sex', 'age'],
      table: [
        { sex: 'Male', age: { max: 49 }, n: 100 },
        { sex: 'Male', age: { min: 50, max: 59 }, n: 400 },
        { sex: 'Female', age: { min: 50, max: 69 }, n: 300 },
        { sex: 'Female', age: { min: 70 }, n: 200 },
      ],
    },
  ];
  const band = (row: Row): string => {
    const age = row.age as number;
    return `${row.sex}|${age <= 49 ? 'under 50' : age <= 59 ? '50-59' : age <= 69 ? '60-69' : '70+'}`;
  };

  it('gives every cell its share and keeps the values within the range of the cell', () => {
    const rows = draw(SURVEY, { joint: AGE_BY_SEX }, N);
    const male = rows.filter((row) => row.sex === 1);
    const female = rows.filter((row) => row.sex === 2);
    expectShare(male.filter((row) => (row.age as number) <= 49).length / N, 0.1, N, 'men under 50');
    expectShare(male.filter((row) => (row.age as number) >= 50 && (row.age as number) <= 59).length / N, 0.4, N, 'men of 50 to 59');
    expectShare(female.filter((row) => (row.age as number) >= 50 && (row.age as number) <= 69).length / N, 0.3, N, 'women of 50 to 69');
    expectShare(female.filter((row) => (row.age as number) >= 70).length / N, 0.2, N, 'women of 70 or over');
    expect(new Set(rows.map(band))).toEqual(new Set(['1|under 50', '1|50-59', '2|50-59', '2|60-69', '2|70+']));
    expect(male.every((row) => (row.age as number) <= 59)).toBe(true);
    expect(female.every((row) => (row.age as number) >= 50)).toBe(true);
  });

  it('spreads the values evenly within the range when the variable has no distribution of its own', () => {
    const rows = draw(SURVEY, { joint: AGE_BY_SEX }, N);
    const fifties = rows.filter((row) => row.sex === 1 && (row.age as number) >= 50);
    expectShares(fifties, 'age', Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(50 + i), 0.1])));
    const open = numbers(rows.filter((row) => row.sex === 2 && (row.age as number) >= 70), 'age');
    expectDistribution(open, discrete(() => 1, 70, 90), 1, 'ages of women of 70 or over');
  });

  it("draws the values within the range along the variable's own distribution when it has one", () => {
    const rows = draw(SURVEY, { variables: { age: { mean: 55, sd: 10 } }, joint: AGE_BY_SEX }, N);
    // The table still decides how many records fall in each cell …
    expectShare(rows.filter((row) => row.sex === 1 && (row.age as number) <= 49).length / N, 0.1, N, 'men under 50');
    expectShare(rows.filter((row) => row.sex === 2 && (row.age as number) >= 70).length / N, 0.2, N, 'women of 70 or over');
    // … and the distribution decides where in the cell they fall.
    const sixties = numbers(rows.filter((row) => row.sex === 2 && (row.age as number) <= 69), 'age');
    expectDistribution(sixties, rounded(density.normal(55, 10), 50, 69), 1, 'ages of women of 50 to 69');
    const young = numbers(rows.filter((row) => row.sex === 1 && (row.age as number) <= 49), 'age');
    expectDistribution(young, rounded(density.normal(55, 10), 18, 49), 1, 'ages of men under 50');
  });

  it('takes ranges of a measurement with decimals, and special codes beside them', () => {
    const joint: JointSpec[] = [
      {
        variables: ['sex', 'weight'],
        table: [
          { sex: 'Male', weight: { min: 80, max: 90 }, n: 400 },
          { sex: 'Male', weight: 'Refused', n: 100 },
          { sex: 'Female', weight: { min: 50, max: 60 }, n: 500 },
        ],
      },
    ];
    const rows = draw(SURVEY, { decimals: 2, joint }, N);
    expectShare(rows.filter((row) => row.sex === 1 && row.weight === RF).length / N, 0.1, N, 'men who refused');
    expectDistribution(numbers(rows.filter((row) => row.sex === 1), 'weight', RF), continuous(density.uniform(80, 90), 80, 90), 0.01, 'weight of men');
    expectDistribution(numbers(rows.filter((row) => row.sex === 2), 'weight', RF), continuous(density.uniform(50, 60), 50, 60), 0.01, 'weight of women');
  });

  it('takes ranges of dates', () => {
    // src/spec/types.ts: a cell is a level or { min?: Quantity; max?: Quantity }, and a Quantity is "a number, or (for date variables) an ISO date".
    const joint: JointSpec[] = [
      {
        variables: ['sex', 'visit'],
        table: [
          { sex: 'Male', visit: { min: '2001-01-01', max: '2001-12-31' }, n: 1 },
          { sex: 'Female', visit: { min: '2005-01-01', max: '2005-12-31' }, n: 3 },
        ],
      },
    ];
    const rows = draw(SURVEY, { joint }, 10_000);
    expectShares(rows, 'sex', { '1': 0.25, '2': 0.75 });
    const male = days(rows.filter((row) => row.sex === 1), 'visit');
    const female = days(rows.filter((row) => row.sex === 2), 'visit');
    expect(Math.min(...male)).toBeGreaterThanOrEqual(dayNumber('2001-01-01'));
    expect(Math.max(...male)).toBeLessThanOrEqual(dayNumber('2001-12-31'));
    expect(Math.min(...female)).toBeGreaterThanOrEqual(dayNumber('2005-01-01'));
    expect(Math.max(...female)).toBeLessThanOrEqual(dayNumber('2005-12-31'));
  });

  it('spreads dates evenly within the range of a cell, and along the distribution of the variable when it has one', () => {
    const joint: JointSpec[] = [
      {
        variables: ['sex', 'visit'],
        table: [
          { sex: 'Male', visit: { min: '2001-01-01', max: '2001-12-31' }, n: 1 },
          { sex: 'Female', visit: { min: '2002-01-01', max: '2002-12-31' }, n: 1 },
        ],
      },
    ];
    const even = draw(SURVEY, { joint }, N);
    expectDistribution(days(even.filter((row) => row.sex === 1), 'visit'), discrete(() => 1, dayNumber('2001-01-01'), dayNumber('2001-12-31')), 1, 'visits of men');
    // Visits pile up around the turn of the year: late in 2001 for men, early in 2002 for women.
    const peaked = draw(SURVEY, { variables: { visit: { mean: '2002-01-01', sd: 120 } }, joint }, N);
    const around = density.normal(dayNumber('2002-01-01'), 120);
    expectShares(peaked, 'sex', { '1': 0.5, '2': 0.5 });
    expectDistribution(days(peaked.filter((row) => row.sex === 1), 'visit'), rounded(around, dayNumber('2001-01-01'), dayNumber('2001-12-31')), 1, 'visits of men');
    expectDistribution(days(peaked.filter((row) => row.sex === 2), 'visit'), rounded(around, dayNumber('2002-01-01'), dayNumber('2002-12-31')), 1, 'visits of women');
  });

  describe("the variable's own distribution within the range of a cell", () => {
    const WEIGHT_BY_SEX: JointSpec[] = [
      {
        variables: ['sex', 'weight'],
        table: [
          { sex: 'Male', weight: { min: 80, max: 120 }, n: 3 },
          { sex: 'Female', weight: { max: 75 }, n: 1 },
        ],
      },
    ];
    const weights = (rows: Row[], sex: number): number[] => numbers(rows.filter((row) => row.sex === sex), 'weight', RF);

    it('is cut to the range whatever its family: a PERT distribution keeps its own min, mode and max', () => {
      const spec: SimulationSpec = { decimals: 2, variables: { weight: { dist: 'pert', min: 40, mode: 70, max: 150 } }, joint: WEIGHT_BY_SEX };
      const rows = draw(SURVEY, spec, N);
      expectShares(rows, 'sex', { '1': 0.75, '2': 0.25 });
      expectDistribution(weights(rows, 1), continuous(density.pert(40, 70, 150), 80, 120), 0.01, 'weight of men');
      expectDistribution(weights(rows, 2), continuous(density.pert(40, 70, 150), 40, 75), 0.01, 'weight of women');
    });

    it('is cut to the range when it is a histogram', () => {
      const bins = [
        { min: 40, max: 70, weight: 2 },
        { min: 70, max: 100, weight: 5 },
        { min: 100, max: 160, weight: 1 },
      ];
      const rows = draw(SURVEY, { decimals: 2, variables: { weight: { bins } }, joint: WEIGHT_BY_SEX }, N);
      expectDistribution(weights(rows, 1), continuous(density.histogram(bins), 80, 120), 0.01, 'weight of men');
      expectDistribution(weights(rows, 2), continuous(density.histogram(bins), 40, 75), 0.01, 'weight of women');
    });

    it('keeps its own min and max where the cell leaves a side open', () => {
      const rows = draw(SURVEY, { decimals: 2, variables: { weight: { min: 50, max: 110 } }, joint: WEIGHT_BY_SEX }, N);
      expectDistribution(weights(rows, 1), continuous(density.uniform(80, 110), 80, 110), 0.01, 'weight of men');
      expectDistribution(weights(rows, 2), continuous(density.uniform(50, 75), 50, 75), 0.01, 'weight of women');
    });

    it("is cut to the range and to the variable's own min and max together", () => {
      const spec: SimulationSpec = { decimals: 2, variables: { weight: { mean: 78, sd: 14, min: 60, max: 100 } }, joint: WEIGHT_BY_SEX };
      const rows = draw(SURVEY, spec, N);
      expectDistribution(weights(rows, 1), continuous(density.normal(78, 14), 80, 100), 0.01, 'weight of men');
      expectDistribution(weights(rows, 2), continuous(density.normal(78, 14), 60, 75), 0.01, 'weight of women');
    });

    it('raises no warning when most of the distribution lies outside a cell: that is what a cell is for', () => {
      const joint: JointSpec[] = [{ variables: ['sex', 'age'], table: [{ sex: 'Male', age: { min: 80 }, n: 1 }, { sex: 'Female', age: { max: 25 }, n: 1 }] }];
      expectAccepted(SURVEY, { variables: { age: { mean: 55, sd: 10 } }, joint });
    });

    it('reports a cell on which the distribution puts nothing', () => {
      const joint: JointSpec[] = [{ variables: ['sex', 'age'], table: [{ sex: 'Male', age: { min: 85 }, n: 1 }, { sex: 'Female', age: { max: 40 }, n: 1 }] }];
      expectSpecError(SURVEY, { variables: { age: { mean: 30, sd: 1 } }, joint }, 'distribution-outside-schema', 'joint[0].table[0]');
    });

    it("reports a cell that lies outside the variable's own min and max", () => {
      const joint: JointSpec[] = [{ variables: ['sex', 'age'], table: [{ sex: 'Male', age: { min: 70 }, n: 1 }, { sex: 'Female', age: { max: 49 }, n: 1 }] }];
      const issue = expectSpecError(SURVEY, { variables: { age: { min: 30, max: 60 } }, joint }, 'bad-range', 'joint[0].table[0]');
      expect(issue.message).toContain('70');
    });
  });

  it('takes a single number of a range as a cell', () => {
    const joint: JointSpec[] = [{ variables: ['sex', 'age'], table: [{ sex: 'Male', age: 40, n: 1 }, { sex: 'Female', age: { min: 50, max: 51 }, n: 3 }] }];
    const rows = draw(SURVEY, { joint }, 10_000);
    expectCells(rows, ['sex', 'age'], { '1|40': 0.25, '2|50': 0.375, '2|51': 0.375 });
  });
});

describe('joint tables: what cannot be combined', () => {
  const TWO: JointSpec = { variables: ['sex', 'status'], table: [{ sex: 'Male', status: 'Never', p: 0.5 }, { sex: 'Female', status: 'Current', p: 0.5 }] };

  it('reports a variable that is in two tables', () => {
    expectSpecError(SURVEY, { joint: [TWO, { variables: ['sex', 'site'], table: [{ sex: 1, site: 1, p: 1 }] }] }, 'conflict', 'joint[1]');
  });

  for (const [what, entry] of [
    ['probabilities', { probabilities: { Male: 0.5 } }],
    ['a formula', { formula: 'site' }],
    ['a model', { model: { type: 'logistic', baseline: 0.3, terms: [{ variable: 'site', level: 1, oddsRatio: 2 }] } }],
  ] as const) {
    it(`reports a variable of a table that also has ${what}`, () => {
      expectSpecError(SURVEY, { variables: { sex: entry as never }, joint: [TWO] }, 'conflict', 'variables.sex');
    });
  }

  it('accepts a distribution for a numeric variable of a table', () => {
    const spec: SimulationSpec = { variables: { age: { mean: 55, sd: 10 } }, joint: [{ variables: ['sex', 'age'], table: [{ sex: 1, age: { max: 49 }, p: 0.5 }, { sex: 2, age: { min: 50 }, p: 0.5 }] }] };
    expect(() => draw(SURVEY, spec, 100)).not.toThrow();
  });
});

describe('joint tables: errors', () => {
  const faulty: Array<[name: string, joint: unknown, code: string, at: string]> = [
    ['a variable that does not exist', [{ variables: ['sex', 'statu'], table: [{ sex: 1, statu: 1, p: 1 }] }], 'unknown-variable', 'joint[0]'],
    ['a level that does not exist', [{ variables: ['sex', 'status'], table: [{ sex: 'Male', status: 'Sometimes', p: 1 }] }], 'unknown-level', 'joint[0].table[0]'],
    ['a row without a value for one of the variables', [{ variables: ['sex', 'status'], table: [{ sex: 'Male', p: 1 }] }], 'bad-joint', 'joint[0].table[0]'],
    ['a row without a weight', [{ variables: ['sex', 'status'], table: [{ sex: 'Male', status: 1 }] }], 'bad-joint', 'joint[0].table[0]'],
    ['a row with a negative weight', [{ variables: ['sex', 'status'], table: [{ sex: 'Male', status: 1, p: -1 }] }], 'bad-joint', 'joint[0].table[0]'],
    ['weights that are all zero', [{ variables: ['sex', 'status'], table: [{ sex: 'Male', status: 1, p: 0 }] }], 'bad-joint', 'joint[0]'],
    ['a table without rows', [{ variables: ['sex', 'status'] }], 'bad-joint', 'joint[0]'],
    ['a compact row of the wrong length', [{ variables: ['sex', 'status'], rows: [[1, 0.5]] }], 'bad-joint', 'joint[0].rows[0]'],
    ['a joint section that is not a list', { variables: ['sex', 'status'], table: [{ sex: 1, status: 1, p: 1 }] }, 'bad-joint', 'joint'],
    ['a range for a variable that has only coded levels', [{ variables: ['sex', 'status'], table: [{ sex: { min: 1, max: 2 }, status: 1, p: 1 }] }], 'not-numeric', 'joint[0].table[0]'],
    ['a range whose min lies above its max', [{ variables: ['sex', 'age'], table: [{ sex: 1, age: { min: 60, max: 50 }, p: 1 }] }], 'bad-range', 'joint[0].table[0]'],
    ['a range whose limit is not a number', [{ variables: ['sex', 'age'], table: [{ sex: 1, age: { min: 'fifty' }, p: 1 }] }], 'bad-number', 'joint[0].table[0]'],
    ['a cell that is neither a level nor a range', [{ variables: ['sex', 'age'], table: [{ sex: 1, age: { above: 50 }, p: 1 }] }], 'bad-joint', 'joint[0].table[0]'],
    ['a table that is not an object', [null], 'bad-joint', 'joint[0]'],
    ['variables that are not a list of names', [{ variables: 'sex', table: [{ sex: 1, p: 1 }] }], 'bad-joint', 'joint[0]'],
    ['a variable given as a number', [{ variables: ['sex', 3], table: [{ sex: 1, p: 1 }] }], 'bad-joint', 'joint[0].variables'],
    ['a variable listed twice', [{ variables: ['sex', 'sex'], table: [{ sex: 1, p: 1 }] }], 'bad-joint', 'joint[0].variables'],
    ['rows that are not a list', [{ variables: ['sex', 'status'], table: 'see the appendix' }], 'bad-joint', 'joint[0]'],
    ['an empty list of rows', [{ variables: ['sex', 'status'], table: [] }], 'bad-joint', 'joint[0]'],
    ['a row that is not an object', [{ variables: ['sex', 'status'], table: [null] }], 'bad-joint', 'joint[0].table[0]'],
    ['a weight that is not a number', [{ variables: ['sex', 'status'], table: [{ sex: 1, status: 1, p: 'half' }] }], 'bad-joint', 'joint[0].table[0]'],
    ['a row with a column the table does not have', [{ variables: ['sex', 'status'], table: [{ sex: 1, status: 1, site: 2, p: 1 }] }], 'unknown-key', 'joint[0].table[0].site'],
    ['a row that gives its weight twice', [{ variables: ['sex', 'status'], table: [{ sex: 1, status: 1, n: 40, p: 0.4 }] }], 'bad-joint', 'joint[0].table[0]'],
    ['rows given both as objects and in compact form', [{ variables: ['sex', 'status'], table: [{ sex: 1, status: 1, p: 1 }], rows: [[1, 1, 1]] }], 'bad-joint', 'joint[0]'],
  ];
  for (const [name, joint, code, at] of faulty) {
    it(`reports ${name}`, () => {
      expectSpecError(SURVEY, { joint: joint as JointSpec[] }, code, at);
    });
  }

  it('reports a range that lies outside what the schema allows', () => {
    const checked = expectSpecError(SURVEY, { joint: [{ variables: ['sex', 'age'], table: [{ sex: 1, age: { min: 100, max: 120 }, p: 1 }] }] }, 'nothing-to-draw', 'joint[0].table[0]');
    expect(checked.severity).toBe('error');
  });

  it('reports an unknown key of a table and suggests the one that was meant', () => {
    const issue = expectSpecError(SURVEY, { joint: [{ variables: ['sex', 'status'], tabel: [{ sex: 1, status: 1, p: 1 }] } as never] }, 'unknown-key', 'joint[0]');
    expect(issue.hint ?? issue.message).toContain('"table"');
  });

  it('reports variables that do not belong to the same record', () => {
    const schemas = table({
      sex: coded({ 1: 'Male', 2: 'Female' }),
      visits: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'object', properties: { fasting: coded({ 0: 'No', 1: 'Yes' }) }, required: ['fasting'], additionalProperties: false } },
    });
    expectSpecError(schemas, { joint: [{ variables: ['sex', 'visits[].fasting'], table: [{ sex: 1, 'visits[].fasting': 1, p: 1 }] }] }, 'bad-joint', 'joint[0]');
  });
});
