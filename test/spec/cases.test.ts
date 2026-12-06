/**
 * `cases` and the conditions they are chosen by: every form a condition can take, the order of
 * cases, the default case, what a case inherits from the keys written beside `cases`, and the
 * messages for cases and conditions that are malformed or can never apply.
 *
 * Conditions are checked exactly: a variable `flag` is 1 where the condition holds and 0
 * elsewhere, and every simulated record is judged again here from the values it holds.
 */
import { describe, expect, it } from 'vitest';
import type { Condition, VariableSpec } from '../../src/index.js';
import {
  DK,
  DONT_KNOW,
  NA,
  NOT_APPLICABLE,
  REFUSED,
  RF,
  Z,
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
  report,
  shares,
  table,
  whole,
  yesNo,
} from './helpers.js';
import type { Row, SimulationSpec } from './helpers.js';
import { continuous, density, rounded } from './theory.js';

// ---------------------------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------------------------

/** `flag` comes first: the variables it depends on come later in the schema. */
const PEOPLE = table(
  {
    flag: yesNo(),
    sex: coded({ 1: 'Male', 2: 'Female' }),
    site: coded({ 1: 'North', 2: 'South', 3: 'East', 4: 'West' }),
    status: coded({ 1: 'Never smoked', 2: 'Former smoker', 3: 'Current smoker' }, NOT_APPLICABLE, REFUSED),
    age: whole(18, 90),
    weight: measure(30, 200, DONT_KNOW, REFUSED),
    visit: { type: 'string', format: 'date' },
    fasting: { type: 'boolean' },
    score: { type: ['integer', 'null'], minimum: 0, maximum: 10 },
    nickname: { type: 'string', minLength: 1 },
    children: { type: 'array', maxItems: 4, items: { type: 'object', properties: { age: whole(0, 30) }, required: ['age'], additionalProperties: false } },
    address: { type: 'object', properties: { region: coded({ 1: 'Upland', 2: 'Coast' }) }, required: ['region'], additionalProperties: false },
  },
  { optional: ['nickname'] },
);

const INPUTS: Record<string, VariableSpec> = {
  status: { probabilities: { '1': 0.3, '2': 0.25, '3': 0.25, '-666': 0.1, '-999': 0.1 } },
  weight: { probabilities: { '-888': 0.1, '-999': 0.1 }, mean: 75, sd: 15 },
  visit: { dist: 'uniform', min: '2010-01-01', max: '2012-12-31' },
  score: { probabilities: { null: 0.3 } },
  nickname: { present: 0.5, values: ['Al', 'Bo', 'Cy'] },
};

const special = (value: unknown): boolean => value === NA || value === DK || value === RF;
const measured = (row: Row): boolean => typeof row.weight === 'number' && !special(row.weight);
const kids = (row: Row): number => (row.children as unknown[]).length;

/**
 * The condition holds for exactly the records for which `expected` says so. Unless stated
 * otherwise it must hold for some records and fail for others, or the comparison says nothing.
 */
function expectCondition(when: Condition, expected: (row: Row) => boolean, mix: 'mixed' | 'never' | 'always' = 'mixed'): void {
  const rows = draw(PEOPLE, { variables: { ...INPUTS, flag: { cases: [{ when, value: 1 }, { value: 0 }] } } }, 4_000);
  const wrong: Row[] = [];
  let holds = 0;
  for (const row of rows) {
    const should = expected(row);
    if (should) holds++;
    if ((row.flag === 1) !== should) wrong.push(row);
  }
  expect(wrong.slice(0, 2), `records for which ${JSON.stringify(when)} was judged wrongly (${wrong.length} of ${rows.length})`).toEqual([]);
  if (mix === 'never') expect(holds).toBe(0);
  else if (mix === 'always') expect(holds).toBe(rows.length);
  else {
    expect(holds, 'records for which the condition should hold').toBeGreaterThan(20);
    expect(rows.length - holds, 'records for which the condition should not hold').toBeGreaterThan(20);
  }
}

describe('conditions', () => {
  describe('on a level', () => {
    it('holds when the variable equals the level, given by value', () => {
      expectCondition({ sex: 2 }, (row) => row.sex === 2);
    });

    it('holds when the variable equals the level, given by label', () => {
      expectCondition({ sex: 'Female' }, (row) => row.sex === 2);
      expectCondition({ status: 'Current smoker' }, (row) => row.status === 3);
    });

    it('matches labels without regard to case', () => {
      expectCondition({ status: 'former SMOKER' }, (row) => row.status === 2);
    });

    it('takes a special code as a level, by value or by label', () => {
      expectCondition({ status: -999 }, (row) => row.status === RF);
      expectCondition({ status: 'Refused' }, (row) => row.status === RF);
      expectCondition({ weight: "Don't know" }, (row) => row.weight === DK);
    });

    it('takes true, false and null as levels', () => {
      expectCondition({ fasting: true }, (row) => row.fasting === true);
      expectCondition({ fasting: false }, (row) => row.fasting === false);
      expectCondition({ score: null }, (row) => row.score === null);
    });

    it('takes a text value as a level', () => {
      expectCondition({ nickname: 'Bo' }, (row) => row.nickname === 'Bo');
    });

    it('takes a number within a range as a level', () => {
      expectCondition({ age: 40 }, (row) => row.age === 40);
    });

    it('holds when the variable equals any level of a list', () => {
      expectCondition({ site: [1, 2, 3] }, (row) => row.site !== 4);
      expectCondition({ site: ['North', 'West'] }, (row) => row.site === 1 || row.site === 4);
      expectCondition({ status: [3, 'Refused'] }, (row) => row.status === 3 || row.status === RF);
    });

    it('reaches a variable inside a group by its path', () => {
      expectCondition({ 'address.region': 'Coast' }, (row) => (row.address as Row).region === 2);
    });
  });

  describe('on a range', () => {
    it('min and max include their limits', () => {
      expectCondition({ age: { min: 50, max: 69 } }, (row) => (row.age as number) >= 50 && (row.age as number) <= 69);
      expectCondition({ age: { min: 50 } }, (row) => (row.age as number) >= 50);
      expectCondition({ age: { max: 44 } }, (row) => (row.age as number) <= 44);
    });

    it('above and below exclude their limits', () => {
      expectCondition({ age: { above: 30 } }, (row) => (row.age as number) > 30);
      expectCondition({ age: { below: 50 } }, (row) => (row.age as number) < 50);
      expectCondition({ age: { above: 30, below: 32 } }, (row) => row.age === 31);
    });

    it('applies to measurements with decimals', () => {
      expectCondition({ weight: { min: 70, below: 80 } }, (row) => measured(row) && (row.weight as number) >= 70 && (row.weight as number) < 80);
    });

    it('is never satisfied by a special code: a weight of -999 is not "below 50"', () => {
      expectCondition({ weight: { below: 60 } }, (row) => measured(row) && (row.weight as number) < 60);
      expectCondition({ weight: { max: 0 } }, () => false, 'never');
      expectCondition({ weight: { above: -1000 } }, (row) => measured(row));
      expectCondition({ status: { max: 0 } }, () => false, 'never');
      expectCondition({ status: { min: -999, max: 2 } }, (row) => row.status === 1 || row.status === 2);
    });

    it('is never satisfied by null', () => {
      expectCondition({ score: { max: 5 } }, (row) => typeof row.score === 'number' && row.score <= 5);
      expectCondition({ score: { min: 0 } }, (row) => typeof row.score === 'number');
    });

    it('takes dates as ISO text', () => {
      expectCondition({ visit: { min: '2011-01-01' } }, (row) => (row.visit as string) >= '2011-01-01');
      expectCondition({ visit: { min: '2011-01-01', max: '2011-06-30' } }, (row) => (row.visit as string) >= '2011-01-01' && (row.visit as string) <= '2011-06-30');
      expectCondition({ visit: { below: '2011-01-01' } }, (row) => (row.visit as string) < '2011-01-01');
      expectCondition({ visit: { above: '2011-12-31' } }, (row) => (row.visit as string) > '2011-12-31');
    });
  });

  describe('in and not', () => {
    it('in holds for one of the levels', () => {
      expectCondition({ status: { in: [1, 2] } }, (row) => row.status === 1 || row.status === 2);
      expectCondition({ status: { in: ['Never smoked', 'Refused'] } }, (row) => row.status === 1 || row.status === RF);
    });

    it('not holds for none of the levels', () => {
      expectCondition({ status: { not: 3 } }, (row) => row.status !== 3);
      expectCondition({ status: { not: [1, 2] } }, (row) => row.status !== 1 && row.status !== 2);
      expectCondition({ status: { not: 'Current smoker' } }, (row) => row.status !== 3);
    });
  });

  describe('on the kind of value', () => {
    it('tells substantive values, "not applicable" codes and missing codes apart', () => {
      expectCondition({ status: { kind: 'value' } }, (row) => [1, 2, 3].includes(row.status as number));
      expectCondition({ status: { kind: 'structural' } }, (row) => row.status === NA);
      expectCondition({ status: { kind: 'missing' } }, (row) => row.status === RF);
      expectCondition({ weight: { kind: 'missing' } }, (row) => row.weight === DK || row.weight === RF);
      expectCondition({ weight: { kind: 'value' } }, (row) => measured(row));
    });

    it('counts null as missing', () => {
      expectCondition({ score: { kind: 'missing' } }, (row) => row.score === null);
    });

    it('takes a list of kinds: any of them', () => {
      expectCondition({ status: { kind: ['structural', 'missing'] } }, (row) => row.status === NA || row.status === RF);
    });

    it('knows a property that was left out as absent', () => {
      expectCondition({ nickname: { kind: 'absent' } }, (row) => row.nickname === undefined);
      expectCondition({ nickname: { kind: 'value' } }, (row) => row.nickname !== undefined);
    });
  });

  describe('on presence', () => {
    it('present: false holds when the property is left out, present: true when it is there', () => {
      expectCondition({ nickname: { present: false } }, (row) => row.nickname === undefined);
      expectCondition({ nickname: { present: true } }, (row) => row.nickname !== undefined);
    });
  });

  describe('on the number of entries of a list', () => {
    it('count takes a number', () => {
      expectCondition({ children: { count: 2 } }, (row) => kids(row) === 2);
      expectCondition({ children: { count: 0 } }, (row) => kids(row) === 0);
    });

    it('count takes min, max, above and below', () => {
      expectCondition({ children: { count: { min: 1 } } }, (row) => kids(row) >= 1);
      expectCondition({ children: { count: { max: 1 } } }, (row) => kids(row) <= 1);
      expectCondition({ children: { count: { above: 2 } } }, (row) => kids(row) > 2);
      expectCondition({ children: { count: { below: 2 } } }, (row) => kids(row) < 2);
      expectCondition({ children: { count: { min: 1, max: 3 } } }, (row) => kids(row) >= 1 && kids(row) <= 3);
    });
  });

  describe('combined', () => {
    it('every key of a condition must hold', () => {
      expectCondition({ sex: 2, age: { min: 50 } }, (row) => row.sex === 2 && (row.age as number) >= 50);
      expectCondition({ sex: 2, age: { min: 50 }, status: [1, 2] }, (row) => row.sex === 2 && (row.age as number) >= 50 && (row.status === 1 || row.status === 2));
    });

    it('several tests on one variable must all hold', () => {
      expectCondition({ status: { kind: 'value', not: 3 } }, (row) => row.status === 1 || row.status === 2);
    });

    it('any holds when at least one condition inside holds', () => {
      expectCondition({ any: [{ status: 'Current smoker' }, { age: { min: 70 } }] }, (row) => row.status === 3 || (row.age as number) >= 70);
    });

    it('all holds when every condition inside holds', () => {
      expectCondition({ all: [{ status: 'Current smoker' }, { age: { min: 40 } }] }, (row) => row.status === 3 && (row.age as number) >= 40);
    });

    it('not holds when the condition inside does not', () => {
      expectCondition({ not: { sex: 2 } }, (row) => row.sex !== 2);
      expectCondition({ not: { sex: 2, age: { min: 50 } } }, (row) => !(row.sex === 2 && (row.age as number) >= 50));
    });

    it('any, all and not nest, and stand beside other keys', () => {
      expectCondition(
        { sex: 1, any: [{ all: [{ age: { below: 40 } }, { site: [1, 2] }] }, { not: { status: { kind: 'value' } } }] },
        (row) => row.sex === 1 && (((row.age as number) < 40 && (row.site === 1 || row.site === 2)) || ![1, 2, 3].includes(row.status as number)),
      );
    });

    it('a negated range holds for special codes, which satisfy no range', () => {
      expectCondition({ not: { weight: { min: 60 } } }, (row) => !(measured(row) && (row.weight as number) >= 60));
    });
  });

  describe('messages', () => {
    const withFlag = (when: unknown): SimulationSpec => ({ variables: { ...INPUTS, flag: { cases: [{ when: when as Condition, value: 1 }, { value: 0 }] } } });

    it('reports a variable that does not exist and suggests the one that was meant', () => {
      const issue = expectSpecError(PEOPLE, withFlag({ sexe: 2 }), 'unknown-variable', 'variables.flag.cases[0].when');
      expect(issue.hint ?? issue.message).toContain('sex');
    });

    it('warns about a level the variable does not have: the condition never holds', () => {
      expectSpecWarning(PEOPLE, withFlag({ sex: 'Femal' }), 'unknown-level', 'variables.flag.cases[0].when');
      expectShares(draw(PEOPLE, withFlag({ sex: 'Femal' }), 500), 'flag', { '0': 1 });
      expectSpecWarning(PEOPLE, withFlag({ status: { in: [1, 7] } }), 'unknown-level', 'variables.flag.cases[0].when');
    });

    it('reports a test that does not exist', () => {
      expectSpecError(PEOPLE, withFlag({ age: { atLeast: 50 } }), 'unknown-key', 'variables.flag.cases[0].when.age');
    });

    it('reports an empty test', () => {
      expectSpecError(PEOPLE, withFlag({ age: {} }), 'empty-test', 'variables.flag.cases[0].when.age');
    });

    it('reports a kind that does not exist', () => {
      expectSpecError(PEOPLE, withFlag({ status: { kind: 'refused' } }), 'bad-kind', 'variables.flag.cases[0].when.status');
    });

    it('reports a count test without a limit', () => {
      expectSpecError(PEOPLE, withFlag({ children: { count: {} } }), 'bad-count', 'variables.flag.cases[0].when.children');
      expectSpecError(PEOPLE, withFlag({ children: { count: 'two' } }), 'bad-count', 'variables.flag.cases[0].when.children');
    });

    it('reports a list of levels that holds something else', () => {
      expectSpecError(PEOPLE, withFlag({ site: [1, { min: 2 }] }), 'bad-levels', 'variables.flag.cases[0].when.site');
      expectSpecError(PEOPLE, withFlag({ site: { in: 3 } }), 'bad-levels', 'variables.flag.cases[0].when.site');
    });

    it('reports a condition that is not an object', () => {
      expectSpecError(PEOPLE, withFlag('sex == 2'), 'bad-condition', 'variables.flag.cases[0].when');
    });

    it('reports a limit that is neither a number nor a date', () => {
      expectSpecError(PEOPLE, withFlag({ age: { min: 'fifty' } }), 'bad-number', 'variables.flag.cases[0].when.age');
      expectSpecError(PEOPLE, withFlag({ visit: { min: 'last year' } }), 'bad-number', 'variables.flag.cases[0].when.visit');
    });

    it('reports a variable whose own value decides its case', () => {
      expectSpecError(PEOPLE, withFlag({ flag: 1 }), 'self-reference', 'variables.flag.cases[0].when');
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

const N = 40_000;

const COHORT = table({
  sex: coded({ 1: 'Male', 2: 'Female' }),
  age: whole(18, 90),
  height: measure(120, 220, REFUSED),
  menopause: coded({ 1: 'Pre', 2: 'Post', 3: 'Peri' }, DONT_KNOW),
  band: coded({ 1: 'Young', 2: 'Middle', 3: 'Old' }),
  doubled: whole(0, 200),
});

const male = (row: Row): boolean => row.sex === 1;
const female = (row: Row): boolean => row.sex === 2;
const heights = (rows: Row[]): number[] => numbers(rows, 'height', RF);
const cohort = (variables: Record<string, VariableSpec>, n = N): Row[] => draw(COHORT, { decimals: 2, variables }, n);

describe('cases', () => {
  it('draws each group of records from its own probabilities', () => {
    const rows = cohort({
      menopause: {
        cases: [
          { when: { age: { max: 44 } }, probabilities: { Pre: 0.93, Post: 0.07 } },
          { when: { age: { min: 45, max: 54 } }, probabilities: { Pre: 0.42, Post: 0.56, '-888': 0.02 } },
          { probabilities: { Pre: 0.02, Post: 0.98 } },
        ],
      },
    });
    expectShares(rows.filter((row) => (row.age as number) <= 44), 'menopause', { '1': 0.93, '2': 0.07 });
    expectShares(rows.filter((row) => (row.age as number) >= 45 && (row.age as number) <= 54), 'menopause', { '1': 0.42, '2': 0.56, [String(DK)]: 0.02 });
    expectShares(rows.filter((row) => (row.age as number) >= 55), 'menopause', { '1': 0.02, '2': 0.98 });
  });

  it('draws each group of records from its own distribution', () => {
    const rows = cohort({
      height: {
        cases: [
          { when: { sex: 'Male' }, mean: 176, sd: 7 },
          { when: { sex: 'Female' }, mean: 163, sd: 6.5 },
        ],
      },
    });
    expectDistribution(heights(rows.filter(male)), continuous(density.normal(176, 7), 120, 220), 0.01, 'height of men');
    expectDistribution(heights(rows.filter(female)), continuous(density.normal(163, 6.5), 120, 220), 0.01, 'height of women');
  });

  it('uses the first case whose condition holds', () => {
    const rows = cohort(
      {
        band: {
          cases: [
            { when: { age: { min: 65 } }, value: 'Old' },
            { when: { age: { min: 40 } }, value: 'Middle' },
            { when: { age: { min: 18 } }, value: 'Young' },
          ],
        },
      },
      5_000,
    );
    for (const row of rows) expect(row.band).toBe((row.age as number) >= 65 ? 3 : (row.age as number) >= 40 ? 2 : 1);
  });

  it('uses a case without a condition for the records no earlier case covers', () => {
    const rows = cohort({ band: { cases: [{ when: { age: { min: 65 } }, value: 3 }, { value: 1 }] } }, 5_000);
    for (const row of rows) expect(row.band).toBe((row.age as number) >= 65 ? 3 : 1);
  });

  it('uses the keys written beside cases for the records no case covers', () => {
    const rows = cohort({ height: { mean: 150, sd: 5, cases: [{ when: { sex: 'Male' }, mean: 176, sd: 7 }] } });
    expectDistribution(heights(rows.filter(male)), continuous(density.normal(176, 7), 120, 220), 0.01, 'height of men');
    expectDistribution(heights(rows.filter(female)), continuous(density.normal(150, 5), 120, 220), 0.01, 'height of women');
  });

  it('gives the remaining records any value the schema allows when there is no fallback and no default case', () => {
    const rows = cohort({ menopause: { cases: [{ when: { sex: 'Male' }, value: 'Peri' }] } });
    expectShares(rows.filter(male), 'menopause', { '3': 1 });
    expectShares(rows.filter(female), 'menopause', { '1': 1 / 3, '2': 1 / 3, '3': 1 / 3 });
  });

  describe('inheritance from the keys written beside cases', () => {
    it('every case inherits the special codes', () => {
      const rows = cohort({
        height: {
          probabilities: { '-999': 0.05 },
          cases: [
            { when: { sex: 'Male' }, mean: 176, sd: 7 },
            { when: { sex: 'Female' }, mean: 163, sd: 6.5 },
          ],
        },
      });
      for (const [group, name, mean, sd] of [[rows.filter(male), 'men', 176, 7], [rows.filter(female), 'women', 163, 6.5]] as const) {
        expectShare(shares(group, 'height')[String(RF)] ?? 0, 0.05, group.length, `share of ${name} who refused`);
        expectDistribution(heights(group), continuous(density.normal(mean, sd), 120, 220), 0.01, `height of ${name}`);
      }
    });

    it('a case that gives only probabilities inherits the distribution', () => {
      const rows = cohort({ height: { mean: 170, sd: 8, cases: [{ when: { sex: 'Male' }, probabilities: { Refused: 0.3 } }] } });
      expectShare(shares(rows.filter(male), 'height')[String(RF)] ?? 0, 0.3, rows.filter(male).length, 'share of men who refused');
      expect(shares(rows.filter(female), 'height')[String(RF)]).toBeUndefined();
      expectDistribution(heights(rows.filter(male)), continuous(density.normal(170, 8), 120, 220), 0.01, 'height of men');
      expectDistribution(heights(rows.filter(female)), continuous(density.normal(170, 8), 120, 220), 0.01, 'height of women');
    });

    it('a case that gives its own probabilities does not inherit the ones beside cases', () => {
      const rows = cohort({
        menopause: { probabilities: { Pre: 0.5, Post: 0.4, '-888': 0.1 }, cases: [{ when: { sex: 'Male' }, probabilities: { Peri: 1 } }] },
      });
      expectShares(rows.filter(male), 'menopause', { '3': 1 });
      expectShares(rows.filter(female), 'menopause', { '1': 0.5, '2': 0.4, [String(DK)]: 0.1 });
    });

    it('a case that gives only a mean inherits the sd', () => {
      // docs/specification.md: "each case inherits from them what it does not give itself".
      const rows = cohort({
        height: {
          sd: 7,
          cases: [
            { when: { sex: 'Male' }, mean: 176 },
            { when: { sex: 'Female' }, mean: 163 },
          ],
        },
      });
      expectDistribution(heights(rows.filter(male)), continuous(density.normal(176, 7), 120, 220), 0.01, 'height of men');
      expectDistribution(heights(rows.filter(female)), continuous(density.normal(163, 7), 120, 220), 0.01, 'height of women');
    });

    it('a case that gives only a mean inherits the truncation bounds', () => {
      const rows = cohort({
        height: {
          min: 150,
          max: 200,
          cases: [
            { when: { sex: 'Male' }, mean: 176, sd: 7 },
            { when: { sex: 'Female' }, mean: 163, sd: 6.5 },
          ],
        },
      });
      expectDistribution(heights(rows.filter(male)), continuous(density.normal(176, 7), 150, 200), 0.01, 'height of men');
      expectDistribution(heights(rows.filter(female)), continuous(density.normal(163, 6.5), 150, 200), 0.01, 'height of women');
    });

    it('a case that gives a median and quartiles keeps them: the mean and sd beside cases describe the other records', () => {
      const rows = cohort({ height: { mean: 165, sd: 5, cases: [{ when: { sex: 'Male' }, median: 176, iqr: [170, 182] }] } });
      // Quartiles 6 below and 6 above the median: a normal distribution whose interquartile range is 12.
      expectDistribution(heights(rows.filter(male)), continuous(density.normal(176, 12 / (2 * 0.6744897501960817)), 120, 220), 0.01, 'height of men');
      expectDistribution(heights(rows.filter(female)), continuous(density.normal(165, 5), 120, 220), 0.01, 'height of women');
    });

    it('a family named beside cases is the family of every case', () => {
      const schemas = table({ sex: coded({ 1: 'Male', 2: 'Female' }), income: measure(0, 2000) });
      const spec: SimulationSpec = { decimals: 2, variables: { income: { dist: 'lognormal', cases: [{ when: { sex: 'Male' }, mean: 60, sd: 40 }, { mean: 30, sd: 20 }] } } };
      const lognormal = (m: number, s: number) => {
        const variance = Math.log(1 + (s / m) ** 2);
        return density.lognormal(Math.log(m) - variance / 2, Math.sqrt(variance));
      };
      const rows = draw(schemas, spec, N);
      expectDistribution(numbers(rows.filter(male), 'income'), continuous(lognormal(60, 40), 0, 2000), 0.01, 'income of men');
      expectDistribution(numbers(rows.filter(female), 'income'), continuous(lognormal(30, 20), 0, 2000), 0.01, 'income of women');
    });

    it('a case that names another family takes the bounds beside cases and nothing else', () => {
      const schemas = table({ sex: coded({ 1: 'Male', 2: 'Female' }), wait: measure(0, 500) });
      const spec: SimulationSpec = { decimals: 2, variables: { wait: { mean: 60, sd: 15, max: 100, cases: [{ when: { sex: 'Male' }, dist: 'exponential', mean: 20 }] } } };
      const rows = draw(schemas, spec, N);
      expectDistribution(numbers(rows.filter(male), 'wait'), continuous(density.exponential(20), 0, 100), 0.01, 'waiting time of men');
      expectDistribution(numbers(rows.filter(female), 'wait'), continuous(density.normal(60, 15), 0, 100), 0.01, 'waiting time of women');
    });

    it('on a whole-number variable, a case that gives only a mean takes the sd beside cases instead of becoming a Poisson count', () => {
      const rows = cohort({ age: { sd: 10, cases: [{ when: { sex: 'Male' }, mean: 45 }, { when: { sex: 'Female' }, mean: 60 }] } });
      expectDistribution(numbers(rows.filter(male), 'age'), rounded(density.normal(45, 10), 18, 90), 1, 'age of men');
      expectDistribution(numbers(rows.filter(female), 'age'), rounded(density.normal(60, 10), 18, 90), 1, 'age of women');
    });

    it('an sd beside cases that only completes the cases is no distribution for the other records: they get any value the schema allows', () => {
      const rows = cohort({ height: { sd: 7, cases: [{ when: { sex: 'Male' }, mean: 176 }] } });
      expectDistribution(heights(rows.filter(male)), continuous(density.normal(176, 7), 120, 220), 0.01, 'height of men');
      expectDistribution(heights(rows.filter(female)), continuous(density.uniform(120, 220), 120, 220), 0.01, 'height of women');
    });

    it('... within the min and max written beside cases, and with the special codes written there', () => {
      const rows = cohort({ height: { probabilities: { Refused: 0.1 }, sd: 7, min: 150, max: 200, cases: [{ when: { sex: 'Male' }, mean: 176 }] } });
      expectShare(shares(rows.filter(female), 'height')[String(RF)] ?? 0, 0.1, rows.filter(female).length, 'share of women who refused');
      expectDistribution(heights(rows.filter(female)), continuous(density.uniform(150, 200), 150, 200), 0.01, 'height of women');
    });

    it('reports half a distribution beside cases that no case completes', () => {
      expectSpecError(COHORT, { variables: { height: { mean: 170, cases: [{ when: { sex: 'Male' }, value: 180 }] } } }, 'incomplete-distribution', 'variables.height');
      expectSpecError(COHORT, { variables: { height: { sd: 7, cases: [{ when: { sex: 'Male' }, mean: 176, sd: 5 }] } } }, 'incomplete-distribution', 'variables.height');
    });

    it('reports a case that stays incomplete with what is written beside cases', () => {
      const spec: SimulationSpec = { variables: { height: { dist: 'gamma', mean: 170, sd: 7, cases: [{ when: { sex: 'Male' }, shape: 600 }] } } };
      expectSpecError(COHORT, spec, 'incomplete-distribution', 'variables.height.cases[0]');
    });
  });

  describe('what a case can hold', () => {
    it('a value, by label', () => {
      const rows = cohort({ band: { cases: [{ when: { sex: 1 }, value: 'Old' }, { value: 'Young' }] } }, 2_000);
      for (const row of rows) expect(row.band).toBe(row.sex === 1 ? 3 : 1);
    });

    it('weights, or a list of values', () => {
      const rows = cohort({ band: { cases: [{ when: { sex: 1 }, weights: { Young: 3, Old: 1 } }, { values: ['Middle', 'Old'] }] } });
      expectShares(rows.filter(male), 'band', { '1': 0.75, '3': 0.25 });
      expectShares(rows.filter(female), 'band', { '2': 0.5, '3': 0.5 });
    });

    it('a formula', () => {
      const rows = cohort({ doubled: { cases: [{ when: { sex: 1 }, formula: 'age * 2' }, { value: 0 }] } }, 2_000);
      for (const row of rows) expect(row.doubled).toBe(row.sex === 1 ? (row.age as number) * 2 : 0);
    });

    it('a distribution in one case and a fixed value in another', () => {
      const rows = cohort({ doubled: { cases: [{ when: { sex: 1 }, dist: 'poisson', mean: 3 }, { value: 100 }] } });
      expectShares(rows.filter(female), 'doubled', { '100': 1 });
      const counts = numbers(rows.filter(male), 'doubled');
      expect(Math.abs(counts.reduce((sum, x) => sum + x, 0) / counts.length - 3)).toBeLessThan(0.1);
    });
  });

  it('chains: a variable with cases can decide the cases of another', () => {
    const schemas = table({ sex: coded({ 1: 'Male', 2: 'Female' }), smoker: yesNo(), cough: yesNo() });
    const spec: SimulationSpec = {
      variables: {
        sex: { probabilities: { Male: 0.4, Female: 0.6 } },
        smoker: { cases: [{ when: { sex: 'Male' }, probabilities: { Yes: 0.5 } }, { probabilities: { Yes: 0.2 } }] },
        cough: { cases: [{ when: { smoker: 'Yes' }, probabilities: { Yes: 0.6 } }, { probabilities: { Yes: 0.1 } }] },
      },
    };
    const rows = draw(schemas, spec, N);
    expectShares(rows, 'sex', { '1': 0.4, '2': 0.6 });
    expectShares(rows.filter(male), 'smoker', { '1': 0.5, '0': 0.5 });
    expectShares(rows.filter(female), 'smoker', { '1': 0.2, '0': 0.8 });
    expectShares(rows.filter((row) => row.smoker === 1), 'cough', { '1': 0.6, '0': 0.4 });
    expectShares(rows.filter((row) => row.smoker === 0), 'cough', { '1': 0.1, '0': 0.9 });
    // Cough depends on sex only through smoking.
    expectShares(rows.filter((row) => row.smoker === 1 && row.sex === 1), 'cough', { '1': 0.6, '0': 0.4 });
    expectShares(rows.filter((row) => row.smoker === 1 && row.sex === 2), 'cough', { '1': 0.6, '0': 0.4 });
    const smokers = 0.4 * 0.5 + 0.6 * 0.2;
    expectShares(rows, 'cough', { '1': smokers * 0.6 + (1 - smokers) * 0.1, '0': smokers * 0.4 + (1 - smokers) * 0.9 });
  });

  it('inside the entries of a list, tests the fields of the entry and the variables of the record around the list', () => {
    const schemas = table({
      sex: coded({ 1: 'Male', 2: 'Female' }),
      visits: {
        type: 'array',
        minItems: 2,
        maxItems: 3,
        items: { type: 'object', properties: { weight: whole(40, 120), flag: coded({ 0: 'Neither', 1: 'Heavy', 2: 'Heavy man' }) }, required: ['weight', 'flag'], additionalProperties: false },
      },
    });
    const spec: SimulationSpec = {
      variables: { 'visits[].flag': { cases: [{ when: { weight: { min: 80 }, sex: 'Male' }, value: 2 }, { when: { weight: { min: 80 } }, value: 1 }, { value: 0 }] } },
    };
    let heavyMen = 0;
    for (const row of draw(schemas, spec, 1_000)) {
      for (const visit of row.visits as Row[]) {
        const heavy = (visit.weight as number) >= 80;
        expect(visit.flag).toBe(heavy ? (row.sex === 1 ? 2 : 1) : 0);
        if (heavy && row.sex === 1) heavyMen++;
      }
    }
    expect(heavyMen).toBeGreaterThan(100);
  });

  describe('models that are given an overall figure, inside cases and beside them', () => {
    // The intercept of such a model is fitted on a pilot of 4,000 records, of which about half fall in each group.
    const PILOT = 2_000;
    const CLINIC = table({
      sex: coded({ 1: 'Male', 2: 'Female' }),
      age: whole(20, 80),
      ever_smoked: yesNo(),
      cough: yesNo(NOT_APPLICABLE),
      visits: { anyOf: [{ type: 'integer', minimum: 0, maximum: 200 }, NOT_APPLICABLE] },
      score: measure(0, 300),
    });
    const older = [{ variable: 'age', per: 10, oddsRatio: 1.8 }];
    const younger = [{ variable: 'age', per: 10, oddsRatio: 0.5 }];
    const coughs = (rows: Row[]): number => rows.filter((row) => row.cough === 1).length / rows.length;

    /**
     * The figure among `n` new records agrees with the one the model was fitted to on `m` records of the pilot:
     * both are samples, so they differ by the sampling error of both (`sd` is that of a single record).
     */
    function expectFitted(observed: number, asked: number, sd: number, n: number, m: number, what: string): void {
      const tolerance = Z * sd * Math.sqrt(1 / n + 1 / m);
      expect(Math.abs(observed - asked), `${what}: ${observed.toFixed(4)}, asked for ${asked} ± ${tolerance.toFixed(4)}`).toBeLessThanOrEqual(tolerance);
    }
    const binary = (p: number): number => Math.sqrt(p * (1 - p));

    it('a logistic model with a prevalence in each of two cases reaches its own prevalence within each group', () => {
      const spec: SimulationSpec = {
        variables: {
          cough: {
            cases: [
              { when: { sex: 'Male' }, model: { type: 'logistic', prevalence: 0.3, terms: older } },
              { when: { sex: 'Female' }, model: { type: 'logistic', prevalence: 0.1, terms: younger } },
            ],
          },
        },
      };
      expectAccepted(CLINIC, spec);
      const rows = draw(CLINIC, spec, N);
      const men = rows.filter(male);
      const women = rows.filter(female);
      expectFitted(coughs(men), 0.3, binary(0.3), men.length, PILOT, 'share of men with a cough');
      expectFitted(coughs(women), 0.1, binary(0.1), women.length, PILOT, 'share of women with a cough');
      // The terms of each case are its own: cough rises with age among men and falls among women.
      const old = (row: Row): boolean => (row.age as number) >= 50;
      expect(coughs(men.filter(old))).toBeGreaterThan(coughs(men.filter((row) => !old(row))) + 0.1);
      expect(coughs(women.filter(old))).toBeLessThan(coughs(women.filter((row) => !old(row))) - 0.05);
    });

    it('a linear model with a mean in each of two cases reaches its own mean within each group', () => {
      const spec: SimulationSpec = {
        decimals: 2,
        variables: {
          score: {
            cases: [
              { when: { sex: 'Male' }, model: { type: 'linear', mean: 120, sd: 10, terms: [{ variable: 'age', beta: 0.5 }] } },
              { when: { sex: 'Female' }, model: { type: 'linear', mean: 60, sd: 10, terms: [{ variable: 'age', beta: -0.3 }] } },
            ],
          },
        },
      };
      expectAccepted(CLINIC, spec);
      const rows = draw(CLINIC, spec, N);
      // Ages run evenly from 20 to 80 (sd 17.6), so a score scatters by sd √(10² + (slope × 17.6)²) around its mean.
      for (const [group, name, asked, slope] of [[rows.filter(male), 'men', 120, 0.5], [rows.filter(female), 'women', 60, -0.3]] as const) {
        const scores = numbers(group, 'score');
        const observed = scores.reduce((sum, x) => sum + x, 0) / scores.length;
        expectFitted(observed, asked, Math.hypot(10, slope * 17.6), scores.length, PILOT, `mean score of ${name}`);
      }
    });

    it('a model written beside cases is fitted on the records that no case covers', () => {
      const spec: SimulationSpec = {
        variables: {
          cough: { model: { type: 'logistic', prevalence: 0.3, terms: older }, cases: [{ when: { ever_smoked: 'No' }, value: 'No' }] },
          visits: { model: { type: 'poisson', mean: 4, terms: [{ variable: 'age', per: 10, rateRatio: 1.3 }] }, cases: [{ when: { ever_smoked: 'No' }, value: 'Not applicable' }] },
        },
      };
      expectAccepted(CLINIC, spec);
      const rows = draw(CLINIC, spec, N);
      const smokers = rows.filter((row) => row.ever_smoked === 1);
      const others = rows.filter((row) => row.ever_smoked === 0);
      expect(coughs(others)).toBe(0);
      expectShares(others, 'visits', { [String(NA)]: 1 });
      expectFitted(coughs(smokers), 0.3, binary(0.3), smokers.length, PILOT, 'share of ever-smokers with a cough');
      const visits = numbers(smokers, 'visits');
      const observed = visits.reduce((sum, x) => sum + x, 0) / visits.length;
      // A Poisson count whose mean varies with age (by a factor 1.3 per ten years) around 4: its sd stays below 3.
      expectFitted(observed, 4, 3, visits.length, PILOT, 'mean number of visits of ever-smokers');
    });

    it('a model in one case leaves the records of the other cases out of its figure', () => {
      const spec: SimulationSpec = { variables: { cough: { cases: [{ when: { sex: 'Male' }, model: { type: 'logistic', prevalence: 0.3, terms: older } }, { value: 'No' }] } } };
      expectAccepted(CLINIC, spec);
      const rows = draw(CLINIC, spec, N);
      expect(coughs(rows.filter(female))).toBe(0);
      expectFitted(coughs(rows.filter(male)), 0.3, binary(0.3), rows.filter(male).length, PILOT, 'share of men with a cough');
    });

    it('the check report shows the figure a model beside cases was fitted to and the one simulated, when the cases hold special codes', () => {
      const spec: SimulationSpec = { variables: { cough: { model: { type: 'logistic', prevalence: 0.3, terms: older }, cases: [{ when: { ever_smoked: 'No' }, value: 'Not applicable' }] } } };
      const checked = report(CLINIC, spec, 4_000);
      expect(checked.issues.filter((issue) => issue.severity !== 'info')).toEqual([]);
      const cough = checked.variables.find((variable) => variable.path === 'cough');
      expect(cough?.calibrated?.target).toBe(0.3);
      expect(cough?.calibrated?.describe).toContain('30%');
      // Among those who were asked: the share with a cough of the records that hold a substantive value.
      expectFitted(cough?.calibrated?.simulated ?? Number.NaN, 0.3, binary(0.3), cough?.kinds.value ?? 0, PILOT, 'share with a cough in the report');
      expect(cough?.flags).toEqual([]);
    });

    it('the check report shows no single fitted figure where the cases would mix into it, and raises no false alarm', () => {
      // 30% of men and 10% of women: neither figure is the share of all records, which is all the report could set beside it.
      const spec: SimulationSpec = {
        variables: {
          cough: {
            cases: [
              { when: { sex: 'Male' }, model: { type: 'logistic', prevalence: 0.3, terms: older } },
              { model: { type: 'logistic', prevalence: 0.1, terms: younger } },
            ],
          },
        },
      };
      const checked = report(CLINIC, spec, 4_000);
      expect(checked.issues.filter((issue) => issue.severity !== 'info')).toEqual([]);
      const cough = checked.variables.find((variable) => variable.path === 'cough');
      expect(cough?.calibrated).toBeUndefined();
      expect(cough?.flags).toEqual([]);
    });
  });

  describe('fields of groups, named by their path from the top of the record', () => {
    const group = (properties: Record<string, unknown>): Record<string, unknown> => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
    const HOUSEHOLD = table({
      flag: yesNo(),
      home: group({ setting: coded({ 1: 'Urban', 2: 'Rural' }), lift: yesNo(), place: group({ coast: yesNo() }) }),
      work: group({ remote: yesNo(), outdoors: yesNo() }),
      trips: { type: 'array', minItems: 1, maxItems: 3, items: group({ far: yesNo(), stay: group({ nights: whole(0, 3) }), long: yesNo() }) },
    });
    const household = (variables: Record<string, VariableSpec>): Row[] => draw(HOUSEHOLD, { variables }, 1_500);
    const flagged = (when: Condition): VariableSpec => ({ cases: [{ when, value: 1 }, { value: 0 }] });
    const home = (row: Row): Row => row.home as Row;
    const work = (row: Row): Row => row.work as Row;
    /** Both answers must occur, or the comparison says nothing. */
    const expectBoth = (values: unknown[]): void => expect(new Set(values).size).toBe(2);

    it('a condition reaches a field of a group inside a group', () => {
      const rows = household({ flag: flagged({ 'home.place.coast': 'Yes' }) });
      for (const row of rows) expect(row.flag).toBe((home(row).place as Row).coast);
      expectBoth(rows.map((row) => row.flag));
    });

    it('a field of a group names its neighbours by their short name or by their full path', () => {
      const short = household({ 'home.lift': flagged({ setting: 'Urban' }) });
      for (const row of short) expect(home(row).lift).toBe(home(row).setting === 1 ? 1 : 0);
      const full = household({ 'home.lift': flagged({ 'home.setting': 'Urban' }) });
      for (const row of full) expect(home(row).lift).toBe(home(row).setting === 1 ? 1 : 0);
      expectBoth(full.map((row) => home(row).lift));
      expect(full).toEqual(short);
    });

    it('a field of one group tests a field of another group', () => {
      const rows = household({ 'work.remote': flagged({ 'home.setting': 'Rural', 'home.place.coast': 'Yes' }) });
      for (const row of rows) expect(work(row).remote).toBe(home(row).setting === 2 && (home(row).place as Row).coast === 1 ? 1 : 0);
      expectBoth(rows.map((row) => work(row).remote));
    });

    it('an entry of a list tests a field of a group of the record around the list, and of a group of its own', () => {
      const rows = household({ 'trips[].far': flagged({ 'home.setting': 'Rural' }), 'trips[].long': flagged({ 'stay.nights': { min: 2 } }) });
      for (const row of rows) {
        for (const trip of row.trips as Row[]) {
          expect(trip.far).toBe(home(row).setting === 2 ? 1 : 0);
          expect(trip.long).toBe(((trip.stay as Row).nights as number) >= 2 ? 1 : 0);
        }
      }
      expectBoth(rows.flatMap((row) => (row.trips as Row[]).map((trip) => trip.long)));
    });

    it('a list is not entered: the record cannot test a field of its entries', () => {
      expectSpecError(HOUSEHOLD, { variables: { flag: flagged({ 'trips.far': 'Yes' }) } }, 'unknown-variable', 'variables.flag.cases[0].when');
      expectSpecError(HOUSEHOLD, { variables: { flag: flagged({ 'trips[].far': 'Yes' }) } }, 'unknown-variable', 'variables.flag.cases[0].when');
    });

    it('reports a field the group does not have', () => {
      expectSpecError(HOUSEHOLD, { variables: { flag: flagged({ 'home.seting': 'Rural' }) } }, 'unknown-variable', 'variables.flag.cases[0].when');
    });

    it('reports a field of a group whose own value decides its case, also when it is named by its full path', () => {
      expectSpecError(HOUSEHOLD, { variables: { 'home.lift': flagged({ 'home.lift': 'Yes' }) } }, 'self-reference', 'variables.home.lift.cases[0].when');
    });
  });

  describe('messages', () => {
    it('warns about a case after one that always applies', () => {
      const spec: SimulationSpec = { variables: { band: { cases: [{ value: 1 }, { when: { sex: 1 }, value: 3 }] } } };
      expectSpecWarning(COHORT, spec, 'unreachable-case', 'variables.band.cases');
    });

    it('raises nothing for cases that end with a default', () => {
      expectAccepted(COHORT, { variables: { band: { cases: [{ when: { sex: 1 }, value: 3 }, { value: 1 }] } } });
    });

    it('reports cases that are not a list', () => {
      expectSpecError(COHORT, { variables: { band: { cases: { when: { sex: 1 }, value: 3 } as never } } }, 'bad-cases', 'variables.band.cases');
    });

    it('reports a case that is not an object', () => {
      expectSpecError(COHORT, { variables: { band: { cases: [3 as never] } } }, 'bad-case', 'variables.band.cases[0]');
    });

    it('reports an unknown key in a case and suggests the one that was meant', () => {
      const issue = expectSpecError(COHORT, { variables: { band: { cases: [{ wen: { sex: 1 }, value: 3 } as never] } } }, 'unknown-key', 'variables.band.cases[0]');
      expect(issue.hint ?? issue.message).toContain('"when"');
    });

    it('reports a level that does not exist in the probabilities of a case', () => {
      expectSpecError(COHORT, { variables: { band: { cases: [{ when: { sex: 1 }, probabilities: { Ancient: 0.5 } }] } } }, 'unknown-level', 'variables.band.cases[0].probabilities');
    });

    it('reports an incomplete distribution in a case', () => {
      expectSpecError(COHORT, { variables: { height: { cases: [{ when: { sex: 1 }, dist: 'normal', mean: 176 }] } } }, 'incomplete-distribution', 'variables.height.cases[0]');
    });
  });

  describe('for the number of entries of a list (`count`)', () => {
    const lengths = (rows: Row[], keep: (row: Row) => boolean): number[] => rows.filter(keep).map((row) => (row.children as unknown[]).length);
    const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

    it('gives each group its own number of entries, and the case without `when` the rest', () => {
      const spec: SimulationSpec = { variables: { children: { count: { cases: [{ when: { sex: 'Male' }, probabilities: { 0: 0.5, 2: 0.5 } }, { probabilities: { 4: 1 } }] } } } };
      expectAccepted(PEOPLE, spec);
      const rows = draw(PEOPLE, spec, 4_000);
      const men = lengths(rows, (row) => row.sex === 1);
      expect(new Set(men)).toEqual(new Set([0, 2]));
      // Half of the men have none: a share of 0.5 among about 2,000, within Z standard errors.
      expect(Math.abs(men.filter((n) => n === 0).length / men.length - 0.5)).toBeLessThan(Z * Math.sqrt(0.25 / men.length));
      expect(new Set(lengths(rows, (row) => row.sex === 2))).toEqual(new Set([4]));
    });

    it('leaves the records that no case covers to the default number of entries', () => {
      const rows = draw(PEOPLE, { variables: { children: { count: { cases: [{ when: { sex: 'Male' }, probabilities: { 3: 1 } }] } } } }, 4_000);
      expect(new Set(lengths(rows, (row) => row.sex === 1))).toEqual(new Set([3]));
      // "By default a list gets a few entries: every allowed length from the minimum up to five more, equally likely" (here 0 to 4, the most the schema allows).
      const women = lengths(rows, (row) => row.sex === 2);
      expect(new Set(women)).toEqual(new Set([0, 1, 2, 3, 4]));
      expect(Math.abs(mean(women) - 2)).toBeLessThan(Z * Math.sqrt(2 / women.length));
    });

    it('reports a key written beside the cases of a count: it would have no effect, the cases are complete in themselves', () => {
      const issue = expectSpecError(PEOPLE, { variables: { children: { count: { mean: 3, cases: [{ when: { sex: 'Male' }, probabilities: { 1: 1 } }] } } } }, 'bad-count', 'variables.children.count');
      expect(issue.message).toContain('"mean"');
      expect(`${issue.hint ?? ''}`).toContain('"when"');
    });

    it('reports `when` written directly under `count`: it belongs to a case', () => {
      expectSpecError(PEOPLE, { variables: { children: { count: { when: { sex: 'Male' }, mean: 2 } as never } } }, 'bad-count', 'variables.children.count.when');
    });

    it('suggests "when" for a misspelt key of a case', () => {
      const issue = expectSpecError(PEOPLE, { variables: { children: { count: { cases: [{ whn: { sex: 'Male' }, mean: 2 } as never, { mean: 1 }] } } } }, 'unknown-key', 'variables.children.count.cases[0].whn');
      expect(issue.hint ?? issue.message).toContain('"when"');
    });
  });
});
