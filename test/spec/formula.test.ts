/**
 * `formula`: derived variables. Operators and functions are checked record by record against
 * the same calculation done here; then special codes, references to other variables, the order
 * of drawing, circular references, and results the schema does not allow.
 */
import { describe, expect, it } from 'vitest';
import { SchemaSimError, check, createSimulator } from '../../src/index.js';
import {
  NA,
  NOT_APPLICABLE,
  REFUSED,
  RF,
  coded,
  draw,
  expectAccepted,
  expectSpecError,
  measure,
  report,
  simulator,
  table,
  whole,
  yesNo,
} from './helpers.js';
import type { Issue, Row, Schema, SimulationSpec } from './helpers.js';
import { dayNumber, isoDate } from './theory.js';

// ---------------------------------------------------------------------------------------------
// Operators and functions
// ---------------------------------------------------------------------------------------------

/** `out` comes first in the schema, so every formula refers to variables that come later. */
const CALC = table({ out: { type: 'number', minimum: -1e9, maximum: 1e9 }, a: whole(1, 20), b: whole(1, 20), x: measure(0.5, 50) });

type Calc = (a: number, b: number, x: number) => number;

/** `out` holds the result of the formula in every record (to the six decimals it is written with). */
function expectFormula(formula: string, expected: Calc): void {
  const rows = draw(CALC, { variables: { out: { formula, decimals: 6 }, x: { decimals: 2 } } }, 300);
  for (const row of rows) {
    const want = expected(row.a as number, row.b as number, row.x as number);
    const got = row.out as number;
    if (!(Math.abs(got - want) <= 1e-6 * Math.max(1, Math.abs(want)))) {
      expect.fail(`${formula} with a = ${row.a}, b = ${row.b}, x = ${row.x}: got ${got}, expected ${want}`);
    }
  }
}

const one = (test: boolean): number => (test ? 1 : 0);

describe('formula: arithmetic', () => {
  const cases: Array<[string, Calc]> = [
    ['a + b', (a, b) => a + b],
    ['a - b', (a, b) => a - b],
    ['a * x', (a, _b, x) => a * x],
    ['a / b', (a, b) => a / b],
    ['a % b', (a, b) => a % b],
    ['a ^ 2', (a) => a ** 2],
    ['2 ^ a', (a) => 2 ** a],
    ['x ^ 0.5', (_a, _b, x) => Math.sqrt(x)],
    ['a + b * x', (a, b, x) => a + b * x],
    ['(a + b) * x', (a, b, x) => (a + b) * x],
    ['a - b - 3', (a, b) => a - b - 3],
    ['a / b / 2', (a, b) => a / b / 2],
    ['a * b ^ 2', (a, b) => a * b ** 2],
    ['-a + b', (a, b) => -a + b],
    ['a * -b', (a, b) => a * -b],
    ['2 * (a - (b + x))', (a, b, x) => 2 * (a - (b + x))],
    ['x / (a / 10) ^ 2', (a, _b, x) => x / (a / 10) ** 2],
    ['1.5e2 + a', (a) => 150 + a],
  ];
  for (const [formula, expected] of cases) it(formula, () => expectFormula(formula, expected));
});

describe('formula: comparison and logic', () => {
  const cases: Array<[string, Calc]> = [
    ['a == b ? 1 : 0', (a, b) => one(a === b)],
    ['a != b ? 1 : 0', (a, b) => one(a !== b)],
    ['a < b ? 1 : 0', (a, b) => one(a < b)],
    ['a <= b ? 1 : 0', (a, b) => one(a <= b)],
    ['a > b ? 1 : 0', (a, b) => one(a > b)],
    ['a >= b ? 1 : 0', (a, b) => one(a >= b)],
    ['a > 5 && b > 5 ? 1 : 0', (a, b) => one(a > 5 && b > 5)],
    ['a > 15 || b > 15 ? 1 : 0', (a, b) => one(a > 15 || b > 15)],
    ['!(a > 10) ? 1 : 0', (a) => one(!(a > 10))],
    ['a > 5 && (b > 15 || x < 10) ? 1 : 0', (a, b, x) => one(a > 5 && (b > 15 || x < 10))],
    ['a < 5 ? 1 : a < 10 ? 2 : 3', (a) => (a < 5 ? 1 : a < 10 ? 2 : 3)],
    ['a + b > 20 ? x : -x', (a, b, x) => (a + b > 20 ? x : -x)],
    ['(a > b ? a : b) * 2', (a, b) => Math.max(a, b) * 2],
    ['a == 7 ? 100 : a', (a) => (a === 7 ? 100 : a)],
  ];
  for (const [formula, expected] of cases) it(formula, () => expectFormula(formula, expected));
});

describe('formula: functions and constants', () => {
  const cases: Array<[string, Calc]> = [
    ['min(a, b)', (a, b) => Math.min(a, b)],
    ['max(a, b)', (a, b) => Math.max(a, b)],
    ['min(a, b, 7)', (a, b) => Math.min(a, b, 7)],
    ['max(a, b, x)', (a, b, x) => Math.max(a, b, x)],
    ['abs(a - b)', (a, b) => Math.abs(a - b)],
    ['sqrt(x)', (_a, _b, x) => Math.sqrt(x)],
    ['exp(x / 10)', (_a, _b, x) => Math.exp(x / 10)],
    ['log(x)', (_a, _b, x) => Math.log(x)],
    ['ln(x)', (_a, _b, x) => Math.log(x)],
    ['log10(x)', (_a, _b, x) => Math.log10(x)],
    ['log2(x)', (_a, _b, x) => Math.log2(x)],
    ['floor(x)', (_a, _b, x) => Math.floor(x)],
    ['ceil(x)', (_a, _b, x) => Math.ceil(x)],
    ['floor(a / b)', (a, b) => Math.floor(a / b)],
    ['clamp(x, 10, 20)', (_a, _b, x) => Math.min(Math.max(x, 10), 20)],
    ['if(a > b, a, b)', (a, b) => (a > b ? a : b)],
    ['if(a > b, a - b, 0) + 1', (a, b) => (a > b ? a - b : 0) + 1],
    ['coalesce(a, b)', (a) => a],
    ['pi * a', (a) => Math.PI * a],
    ['e * a', (a) => Math.E * a],
    ['log(e ^ a)', (a) => a],
    ['max(min(a, b), abs(x - 25))', (a, b, x) => Math.max(Math.min(a, b), Math.abs(x - 25))],
  ];
  for (const [formula, expected] of cases) it(formula, () => expectFormula(formula, expected));

  it('round(x) gives the nearest whole number', () => {
    const rows = draw(CALC, { variables: { out: { formula: 'round(x)', decimals: 6 }, x: { decimals: 2 } } }, 500);
    for (const row of rows) {
      expect(Number.isInteger(row.out)).toBe(true);
      expect(Math.abs((row.out as number) - (row.x as number))).toBeLessThanOrEqual(0.5);
    }
  });

  it('round(x, places) rounds to that many decimals', () => {
    const rows = draw(CALC, { variables: { out: { formula: 'round(x, 1)', decimals: 6 }, x: { decimals: 2 } } }, 500);
    for (const row of rows) {
      const tenths = (row.out as number) * 10;
      expect(Math.abs(tenths - Math.round(tenths))).toBeLessThan(1e-6);
      expect(Math.abs((row.out as number) - (row.x as number))).toBeLessThanOrEqual(0.05 + 1e-9);
    }
  });
});

describe('formula: dates', () => {
  const DATE: Schema = { type: 'string', format: 'date' };
  const VISITS = table({ age: measure(0, 150), gap: whole(0, 60_000), late: yesNo(), calendar_year: whole(1900, 2100), due: DATE, born: DATE, seen: DATE });
  const rows = (): Row[] =>
    draw(
      VISITS,
      {
        variables: {
          born: { dist: 'uniform', min: '1950-01-01', max: '1990-12-31' },
          seen: { dist: 'uniform', min: '2010-01-01', max: '2012-12-31' },
          age: { formula: 'years(born, seen)', decimals: 3 },
          gap: { formula: 'days(born, seen)' },
          late: { formula: 'seen >= date("2011-07-01") ? 1 : 0' },
          calendar_year: { formula: 'year(seen)' },
          due: { formula: 'seen + 30' },
        },
      },
      500,
    );

  it('days(from, to) is the number of days between two dates', () => {
    for (const row of rows()) expect(row.gap).toBe(dayNumber(row.seen as string) - dayNumber(row.born as string));
  });

  it('years(from, to) is the time between two dates in years', () => {
    for (const row of rows()) {
      const elapsed = (dayNumber(row.seen as string) - dayNumber(row.born as string)) / 365.25;
      expect(Math.abs((row.age as number) - elapsed)).toBeLessThan(0.01);
    }
  });

  it('date("…") turns ISO text into a date that variables compare with', () => {
    for (const row of rows()) expect(row.late).toBe((row.seen as string) >= '2011-07-01' ? 1 : 0);
  });

  it('year(d) is the calendar year of a date', () => {
    for (const row of rows()) expect(row.calendar_year).toBe(Number((row.seen as string).slice(0, 4)));
  });

  it('a date plus a number of days is written as a date', () => {
    for (const row of rows()) expect(row.due).toBe(isoDate(dayNumber(row.seen as string) + 30));
  });
});

// ---------------------------------------------------------------------------------------------
// How variables are read
// ---------------------------------------------------------------------------------------------

describe('formula: how variables are read', () => {
  it('reads coded levels as their code', () => {
    const schemas = table({ cell: whole(0, 99), sex: coded({ 1: 'Male', 2: 'Female' }), site: coded({ 1: 'North', 2: 'South', 3: 'East' }) });
    for (const row of draw(schemas, { variables: { cell: { formula: 'sex * 10 + site' } } }, 300)) expect(row.cell).toBe((row.sex as number) * 10 + (row.site as number));
  });

  it('compares text values with text', () => {
    const schemas = table({ active: yesNo(), state: { type: 'string' }, tube: coded({ S: 'Serum', P: 'Plasma' }) , serum: yesNo() });
    const rows = draw(
      schemas,
      { variables: { state: { values: ['active', 'lapsed', 'left'] }, active: { formula: 'state == "active" ? 1 : 0' }, serum: { formula: 'tube != "S" ? 0 : 1' } } },
      600,
    );
    for (const row of rows) {
      expect(row.active).toBe(row.state === 'active' ? 1 : 0);
      expect(row.serum).toBe(row.tube === 'S' ? 1 : 0);
    }
    expect(new Set(rows.map((row) => row.active)).size).toBe(2);
  });

  it('writes a whole number where the variable is a whole number and decimals where it has decimals', () => {
    const schemas = table({ share: measure(0, 1), a: whole(1, 20), b: whole(21, 40) });
    for (const row of draw(schemas, { variables: { share: { formula: 'a / b', decimals: 4 } } }, 300)) {
      expect(Math.abs((row.share as number) - (row.a as number) / (row.b as number))).toBeLessThanOrEqual(0.00005 + 1e-9);
    }
  });

  it('quotes a name with punctuation in backticks', () => {
    const schemas = table({ total: whole(0, 40), 'score-1': whole(1, 20), 'score.2': whole(1, 20) });
    const rows = draw(schemas, { variables: { total: { formula: '`score-1` + `score.2`' } } }, 300);
    for (const row of rows) expect(row.total).toBe((row['score-1'] as number) + (row['score.2'] as number));
  });

  it('reads a field of a group by its path', () => {
    const schemas = table({
      far: yesNo(),
      home: { type: 'object', properties: { distance_km: whole(0, 100) }, required: ['distance_km'], additionalProperties: false },
    });
    const rows = draw(schemas, { variables: { far: { formula: '`home.distance_km` > 50 ? 1 : 0' } } }, 300);
    for (const row of rows) expect(row.far).toBe(((row.home as Row).distance_km as number) > 50 ? 1 : 0);
  });

  describe('fields of groups, named by their path from the top of the record', () => {
    const group = (properties: Record<string, Schema>): Schema => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
    const TRAVEL = table({
      total: whole(0, 400),
      home: group({ distance_km: whole(0, 100), place: group({ floor: whole(0, 30) }), stairs: whole(0, 60) }),
      work: group({ distance_km: whole(0, 100), further: yesNo() }),
      trips: { type: 'array', minItems: 1, maxItems: 3, items: group({ km: whole(0, 50), stay: group({ nights: whole(0, 5) }), cost: whole(0, 1000), away: whole(0, 200) }) },
    });
    const home = (row: Row): Row => row.home as Row;
    const work = (row: Row): Row => row.work as Row;

    it('the path needs no backticks: the language has no other use for a dot between names', () => {
      const bare = draw(TRAVEL, { variables: { total: { formula: 'home.distance_km + work.distance_km' } } }, 300);
      for (const row of bare) expect(row.total).toBe((home(row).distance_km as number) + (work(row).distance_km as number));
      const quoted = draw(TRAVEL, { variables: { total: { formula: '`home.distance_km` + `work.distance_km`' } } }, 300);
      expect(quoted).toEqual(bare);
    });

    it('reaches a field of a group inside a group', () => {
      const rows = draw(TRAVEL, { variables: { total: { formula: 'home.place.floor * 10' } } }, 300);
      for (const row of rows) expect(row.total).toBe(((home(row).place as Row).floor as number) * 10);
    });

    it('a field of a group reads its neighbours, a group inside its own group and the fields of another group', () => {
      const spec: SimulationSpec = {
        variables: {
          'home.stairs': { formula: 'place.floor * 2' },
          'work.further': { formula: 'distance_km > home.distance_km ? 1 : 0' },
        },
      };
      for (const row of draw(TRAVEL, spec, 300)) {
        expect(home(row).stairs).toBe(((home(row).place as Row).floor as number) * 2);
        expect(work(row).further).toBe((work(row).distance_km as number) > (home(row).distance_km as number) ? 1 : 0);
      }
    });

    it('an entry of a list reads a field of a group of the record around the list, and of a group of its own', () => {
      const spec: SimulationSpec = { variables: { 'trips[].away': { formula: 'home.distance_km + km' }, 'trips[].cost': { formula: 'stay.nights * 100 + km' } } };
      for (const row of draw(TRAVEL, spec, 300)) {
        for (const trip of row.trips as Row[]) {
          expect(trip.away).toBe((home(row).distance_km as number) + (trip.km as number));
          expect(trip.cost).toBe(((trip.stay as Row).nights as number) * 100 + (trip.km as number));
        }
      }
    });

    it('a list is not entered: the record cannot read a field of its entries', () => {
      expectSpecError(TRAVEL, { variables: { total: { formula: 'trips.km * 2' } } }, 'bad-formula', 'variables.total.formula');
      expectSpecError(TRAVEL, { variables: { total: { formula: '`trips[].km` * 2' } } }, 'bad-formula', 'variables.total.formula');
    });

    it('reports a field the group does not have, and a field that reads itself by its full path', () => {
      const issue = expectSpecError(TRAVEL, { variables: { total: { formula: 'home.distance * 2' } } }, 'bad-formula', 'variables.total.formula');
      expect(issue.message).toContain('home.distance');
      expectSpecError(TRAVEL, { variables: { 'home.stairs': { formula: 'home.stairs + 1' } } }, 'self-reference', 'variables.home.stairs');
    });

    it('reports a circle that runs through a group', () => {
      const spec: SimulationSpec = { variables: { total: { formula: 'home.stairs + 1' }, 'home.stairs': { formula: 'total + 1' } } };
      expectSpecError(TRAVEL, spec, 'circular-dependency');
    });
  });

  it('lets a field of a group read its sibling fields and the variables of the record around the group', () => {
    const schemas = table({
      age: whole(18, 90),
      residence: {
        type: 'object',
        properties: { moved_at_age: whole(0, 90), years_here: whole(0, 90) },
        required: ['moved_at_age', 'years_here'],
        additionalProperties: false,
      },
    });
    const spec: SimulationSpec = { variables: { 'residence.moved_at_age': { min: 0, max: 18 }, 'residence.years_here': { formula: 'age - moved_at_age' } } };
    for (const row of draw(schemas, spec, 300)) {
      const residence = row.residence as Row;
      expect(residence.years_here).toBe((row.age as number) - (residence.moved_at_age as number));
    }
  });

  describe('inside the entries of a list', () => {
    const VISITS = table({
      baseline: whole(50, 100),
      weight: whole(50, 100),
      visits: {
        type: 'array',
        minItems: 2,
        maxItems: 3,
        items: {
          type: 'object',
          properties: { weight: whole(50, 100), gain: whole(-50, 50), versus_today: whole(-50, 50) },
          required: ['weight', 'gain', 'versus_today'],
          additionalProperties: false,
        },
      },
    });

    it("sees the fields of its own entry first, then the variables of the record around the list", () => {
      const rows = draw(VISITS, { variables: { 'visits[].gain': { formula: 'weight - baseline' } } }, 300);
      for (const row of rows) for (const visit of row.visits as Row[]) expect(visit.gain).toBe((visit.weight as number) - (row.baseline as number));
    });

    it('reaches an outer variable of the same name with ../', () => {
      const rows = draw(VISITS, { variables: { 'visits[].versus_today': { formula: 'weight - `../weight`' } } }, 300);
      for (const row of rows) for (const visit of row.visits as Row[]) expect(visit.versus_today).toBe((visit.weight as number) - (row.weight as number));
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Special codes
// ---------------------------------------------------------------------------------------------

describe('formula: special codes are not numbers', () => {
  const BMI = 'weight / (height / 100) ^ 2';
  const INPUTS: SimulationSpec['variables'] = {
    weight: { probabilities: { '-999': 0.2 }, mean: 75, sd: 10 },
    height: { probabilities: { '-999': 0.1 }, mean: 170, sd: 8 },
  };
  const body = (bmi: Schema, extra: Record<string, Schema> = {}): ReturnType<typeof table> => table({ bmi, ...extra, weight: measure(30, 200, REFUSED), height: measure(120, 220, REFUSED) });
  const known = (row: Row): boolean => row.weight !== RF && row.height !== RF;
  const computed = (row: Row): number => (row.weight as number) / ((row.height as number) / 100) ** 2;

  /** Records with both inputs known hold the computed value; the others hold `code`. */
  function expectDerived(schemas: ReturnType<typeof table>, code: unknown): void {
    const rows = draw(schemas, { variables: { ...INPUTS, bmi: { formula: BMI, decimals: 2 } } }, 3_000);
    let unknown = 0;
    for (const row of rows) {
      if (known(row)) expect(Math.abs((row.bmi as number) - computed(row))).toBeLessThanOrEqual(0.005 + 1e-9);
      else {
        unknown++;
        expect(row.bmi).toBe(code);
      }
    }
    expect(unknown).toBeGreaterThan(500);
  }

  it('gives the derived variable a missing code when an input is missing, also beside a "not applicable" code', () => {
    expectDerived(body(measure(5, 100, NOT_APPLICABLE, REFUSED)), RF);
  });

  it('gives the derived variable a missing code when it has no "not applicable" code', () => {
    expectDerived(body(measure(5, 100, REFUSED)), RF);
  });

  it('gives it its "not applicable" code when that is the only code it has', () => {
    expectDerived(body(measure(5, 100, NOT_APPLICABLE)), NA);
  });

  describe('the code follows the reason there is no value', () => {
    /** Pack-years: nobody is asked the questions who never smoked; some smokers do not answer them. */
    const SMOKING = (pack_years: Schema, options: { optional?: string[]; rules?: Schema[] } = {}): ReturnType<typeof table> =>
      table(
        {
          pack_years,
          smoker: yesNo(),
          per_day: whole(1, 60, NOT_APPLICABLE, REFUSED),
          years: whole(1, 60, NOT_APPLICABLE, REFUSED),
        },
        options,
      );
    const SPEC: SimulationSpec = {
      variables: {
        smoker: { probabilities: { '1': 0.5 } },
        per_day: { cases: [{ when: { smoker: 0 }, value: NA }, { probabilities: { '-999': 0.25 }, mean: 15, sd: 6 }] },
        years: { cases: [{ when: { smoker: 0 }, value: NA }, { probabilities: { '-999': 0.25 }, mean: 25, sd: 9 }] },
        pack_years: { formula: 'per_day * years / 20', decimals: 2 },
      },
    };
    const packYears = (row: Row): number => ((row.per_day as number) * (row.years as number)) / 20;

    it('"not applicable" where an input did not apply, missing where one is missing', () => {
      const rows = draw(SMOKING(measure(0, 200, NOT_APPLICABLE, REFUSED)), SPEC, 4_000);
      const seen = { never: 0, refused: 0, known: 0 };
      for (const row of rows) {
        if (row.smoker === 0) {
          seen.never++;
          expect(row.pack_years).toBe(NA);
        } else if (row.per_day === RF || row.years === RF) {
          seen.refused++;
          expect(row.pack_years).toBe(RF);
        } else {
          seen.known++;
          expect(Math.abs((row.pack_years as number) - packYears(row))).toBeLessThanOrEqual(0.005 + 1e-9);
        }
      }
      expect(seen.never).toBeGreaterThan(1_500);
      expect(seen.refused).toBeGreaterThan(500);
      expect(seen.known).toBeGreaterThan(800);
    });

    it('"not applicable" wins when one input did not apply and another is missing', () => {
      // The two questions are answered independently of each other here, so the two reasons meet.
      const spec: SimulationSpec = {
        variables: {
          per_day: { probabilities: { '-666': 0.3, '-999': 0.3 }, mean: 15, sd: 6 },
          years: { probabilities: { '-666': 0.3, '-999': 0.3 }, mean: 25, sd: 9 },
          pack_years: { formula: 'per_day * years / 20', decimals: 2 },
        },
      };
      const rows = draw(SMOKING(measure(0, 200, NOT_APPLICABLE, REFUSED)), spec, 4_000);
      let both = 0;
      for (const row of rows) {
        const notApplicable = row.per_day === NA || row.years === NA;
        const refused = row.per_day === RF || row.years === RF;
        if (notApplicable && refused) both++;
        if (notApplicable) expect(row.pack_years).toBe(NA);
        else if (refused) expect(row.pack_years).toBe(RF);
        else expect(typeof row.pack_years === 'number' && row.pack_years >= 0).toBe(true);
      }
      expect(both).toBeGreaterThan(400);
    });

    it('only the inputs the formula reads count: a branch that is not taken gives no reason', () => {
      const spec: SimulationSpec = {
        variables: {
          ...SPEC.variables,
          // Never-smokers have 0 pack-years here; their "not applicable" inputs are never read.
          pack_years: { formula: 'smoker == 1 ? per_day * years / 20 : 0', decimals: 2 },
        },
      };
      const rows = draw(SMOKING(measure(0, 200, NOT_APPLICABLE, REFUSED)), spec, 3_000);
      for (const row of rows) {
        if (row.smoker === 0) expect(row.pack_years).toBe(0);
        else if (row.per_day === RF || row.years === RF) expect(row.pack_years).toBe(RF);
        else expect(Math.abs((row.pack_years as number) - packYears(row))).toBeLessThanOrEqual(0.005 + 1e-9);
      }
    });

    it('a variable with one kind of code takes it for either reason', () => {
      for (const [codes, code] of [
        [[NOT_APPLICABLE], NA],
        [[REFUSED], RF],
      ] as const) {
        const rows = draw(SMOKING(measure(0, 200, ...codes)), SPEC, 2_000);
        for (const row of rows) {
          const known = row.smoker === 1 && row.per_day !== RF && row.years !== RF;
          if (!known) expect(row.pack_years).toBe(code);
        }
      }
    });

    it('with no code to take, an optional answer is left out rather than made up', () => {
      const rows = draw(SMOKING(measure(0, 200), { optional: ['pack_years'] }), SPEC, 3_000);
      let left = 0;
      for (const row of rows) {
        const known = row.smoker === 1 && row.per_day !== RF && row.years !== RF;
        expect('pack_years' in row).toBe(known);
        if (!known) left++;
        else expect(Math.abs((row.pack_years as number) - packYears(row))).toBeLessThanOrEqual(0.005 + 1e-9);
      }
      expect(left).toBeGreaterThan(1_500);
    });

    it('but where a rule of the schema leaves one value only, that is the value, optional or not', () => {
      // Never-smokers have 0 pack-years by a rule of the schema; their skipped answers give the formula nothing to compute.
      const never = { if: { properties: { smoker: { const: 0 } }, required: ['smoker'] }, then: { properties: { pack_years: { const: 0 } } } };
      for (const optional of [[], ['pack_years']]) {
        const rows = draw(SMOKING(measure(0, 200, REFUSED), { optional, rules: [never] }), SPEC, 3_000);
        let never_smokers = 0;
        for (const row of rows) {
          if (row.smoker === 0) {
            never_smokers++;
            expect(row.pack_years).toBe(0);
          } else if (row.per_day === RF || row.years === RF) expect(row.pack_years).toBe(RF);
          else expect(Math.abs((row.pack_years as number) - packYears(row))).toBeLessThanOrEqual(0.005 + 1e-9);
        }
        expect(never_smokers).toBeGreaterThan(1_000);
      }
    });

    it('and a required one without a code holds a value the schema allows (the record stays valid)', () => {
      const rows = draw(SMOKING(measure(0, 200)), SPEC, 1_000);
      for (const row of rows) {
        expect(typeof row.pack_years).toBe('number');
        expect(row.pack_years as number).toBeGreaterThanOrEqual(0);
        expect(row.pack_years as number).toBeLessThanOrEqual(200);
      }
    });
  });

  it('gives the derived variable null when that is its only way to hold no value', () => {
    expectDerived(body({ type: ['number', 'null'], minimum: 5, maximum: 100 }), null);
  });

  it('min and max of a special code have no value either', () => {
    const schemas = table({ capped: whole(0, 300, NOT_APPLICABLE), weight: whole(30, 200, REFUSED) });
    const rows = draw(schemas, { variables: { weight: { probabilities: { Refused: 0.3 } }, capped: { formula: 'min(weight, 100) + max(weight, 100)' } } }, 1_000);
    for (const row of rows) expect(row.capped).toBe(row.weight === RF ? NA : Math.min(row.weight as number, 100) + Math.max(row.weight as number, 100));
  });

  it('a code can be tested by comparing the variable with it directly', () => {
    const schemas = body(measure(5, 100, NOT_APPLICABLE), { refused: yesNo(), answered: yesNo() });
    const rows = draw(schemas, { variables: { ...INPUTS, refused: { formula: 'weight == -999 ? 1 : 0' }, answered: { formula: 'weight != -999 && height != -999 ? 1 : 0' } } }, 1_000);
    for (const row of rows) {
      expect(row.refused).toBe(row.weight === RF ? 1 : 0);
      expect(row.answered).toBe(known(row) ? 1 : 0);
    }
  });

  it('coalesce takes the first argument that has a value', () => {
    const schemas = table({ filled: measure(0, 300), weight: measure(30, 200, REFUSED) });
    const rows = draw(schemas, { variables: { weight: { probabilities: { Refused: 0.3 }, decimals: 1 }, filled: { formula: 'coalesce(weight, 250)', decimals: 1 } } }, 1_000);
    for (const row of rows) expect(row.filled).toBe(row.weight === RF ? 250 : row.weight);
  });

  describe('functions that tell the kind of a value', () => {
    const KINDS = table(
      {
        is_value: yesNo(),
        is_missing: yesNo(),
        is_not_applicable: yesNo(),
        is_present: yesNo(),
        nickname_missing: yesNo(),
        status: coded({ 1: 'Never', 2: 'Former', 3: 'Current' }, NOT_APPLICABLE, REFUSED),
        nickname: { type: 'string', minLength: 1 },
      },
      { optional: ['nickname'] },
    );
    const rows = (): Row[] =>
      draw(
        KINDS,
        {
          variables: {
            status: { probabilities: { '1': 0.3, '2': 0.2, '3': 0.2, '-666': 0.15, '-999': 0.15 } },
            nickname: { present: 0.5 },
            is_value: { formula: 'isValue(status) ? 1 : 0' },
            is_missing: { formula: 'isMissing(status) ? 1 : 0' },
            is_not_applicable: { formula: 'isNotApplicable(status) ? 1 : 0' },
            is_present: { formula: 'isPresent(nickname) ? 1 : 0' },
            nickname_missing: { formula: 'isMissing(nickname) ? 1 : 0' },
          },
        },
        1_500,
      );

    it('isValue holds for a substantive value', () => {
      for (const row of rows()) expect(row.is_value).toBe([1, 2, 3].includes(row.status as number) ? 1 : 0);
    });

    it('isMissing holds for a missing code', () => {
      for (const row of rows()) expect(row.is_missing).toBe(row.status === RF ? 1 : 0);
    });

    it('isNotApplicable holds for a "not applicable" code', () => {
      for (const row of rows()) expect(row.is_not_applicable).toBe(row.status === NA ? 1 : 0);
    });

    it('isPresent holds when an optional property is there', () => {
      const all = rows();
      for (const row of all) expect(row.is_present).toBe(row.nickname !== undefined ? 1 : 0);
      expect(new Set(all.map((row) => row.is_present)).size).toBe(2);
    });

    it('isMissing holds for a property that was left out', () => {
      for (const row of rows()) expect(row.nickname_missing).toBe(row.nickname === undefined ? 1 : 0);
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Order of drawing
// ---------------------------------------------------------------------------------------------

describe('formula: references and the order of drawing', () => {
  it('may refer to variables that come later in the schema', () => {
    const schemas = table({ bmi: measure(5, 100), weight: measure(30, 200), height: measure(120, 220) });
    const rows = draw(schemas, { variables: { bmi: { formula: 'weight / (height / 100) ^ 2', decimals: 2 }, weight: { mean: 75, sd: 10 }, height: { mean: 170, sd: 8 } } }, 500);
    for (const row of rows) expect(Math.abs((row.bmi as number) - (row.weight as number) / ((row.height as number) / 100) ** 2)).toBeLessThanOrEqual(0.005 + 1e-9);
  });

  it('follows a chain of formulas whatever the order of the schema', () => {
    const schemas = table({ c: whole(0, 500), b: whole(0, 200), a: whole(0, 100) });
    for (const row of draw(schemas, { variables: { c: { formula: 'b * 2' }, b: { formula: 'a + 1' } } }, 300)) {
      expect(row.b).toBe((row.a as number) + 1);
      expect(row.c).toBe((row.b as number) * 2);
    }
  });

  it('may refer to a variable that has cases, and cases may test a variable that has a formula', () => {
    const schemas = table({ label: coded({ 1: 'Low', 2: 'High' }), double: whole(0, 200), score: whole(0, 100), sex: coded({ 1: 'Male', 2: 'Female' }) });
    const spec: SimulationSpec = {
      variables: {
        label: { cases: [{ when: { double: { min: 100 } }, value: 'High' }, { value: 'Low' }] },
        double: { formula: 'score * 2' },
        score: { cases: [{ when: { sex: 1 }, min: 0, max: 40 }, { min: 60, max: 100 }] },
      },
    };
    for (const row of draw(schemas, spec, 500)) {
      expect(row.sex === 1 ? (row.score as number) <= 40 : (row.score as number) >= 60).toBe(true);
      expect(row.double).toBe((row.score as number) * 2);
      expect(row.label).toBe((row.double as number) >= 100 ? 2 : 1);
    }
  });

  describe('circular references', () => {
    const LOOP = table({ a: whole(0, 100), b: whole(0, 100), c: whole(0, 100) });
    const circular: SimulationSpec = { variables: { a: { formula: 'b + 1' }, b: { formula: 'c + 1' }, c: { formula: 'a + 1' } } };

    it('check() reports a circular reference as an error', () => {
      const checked = report(LOOP, circular, 10);
      expect(checked.ok).toBe(false);
      expect(checked.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)).toContain('circular-dependency');
    });

    it('createSimulator refuses a circular reference', () => {
      let thrown: unknown;
      try {
        createSimulator({ schemas: LOOP, spec: circular });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(SchemaSimError);
      expect((thrown as SchemaSimError).code).toBe('spec');
    });

    it('the error thrown for a circular reference lists the issue in details.issues, like every other faulty specification', () => {
      expectSpecError(LOOP, circular, 'circular-dependency');
    });

    it('the issue is listed at one of the variables of the circle and names two of them', () => {
      const issue = expectSpecError(LOOP, circular, 'circular-dependency', 'variables.');
      expect(['variables.a', 'variables.b', 'variables.c']).toContain(issue.path);
      expect(issue.message).toMatch(/\b[abc]\b.*\b[abc]\b/);
    });

    it('a circle does not hide the other mistakes of a specification: all are listed together', () => {
      const spec: SimulationSpec = { variables: { a: { formula: 'b + 1' }, b: { formula: 'a + 1' }, c: { sd: 5 } } };
      expectSpecError(LOOP, spec, 'circular-dependency', 'variables.');
      expectSpecError(LOOP, spec, 'incomplete-distribution', 'variables.c');
    });

    it('reports a circular reference between a formula and the cases of another variable', () => {
      const spec: SimulationSpec = { variables: { a: { formula: 'b + 1' }, b: { cases: [{ when: { a: { min: 50 } }, value: 1 }, { value: 2 }] } } };
      const checked = report(LOOP, spec, 10);
      expect(checked.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)).toContain('circular-dependency');
    });

    it('reports a formula that refers to its own variable as a self-reference', () => {
      // docs/specification.md, Messages: "self-reference, circular-dependency: a variable depends on itself, directly or through others".
      expectSpecError(LOOP, { variables: { a: { formula: 'a + 1' } } }, 'self-reference', 'variables.a');
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Results the schema does not allow
// ---------------------------------------------------------------------------------------------

describe('formula: a result the schema does not allow', () => {
  const DOUBLE = table({ double: whole(0, 100), a: whole(0, 100) });

  it('makes the record be drawn again, so every record is valid and consistent', () => {
    const rows = draw(DOUBLE, { variables: { double: { formula: 'a * 2' } } }, 2_000);
    for (const row of rows) {
      expect(row.double).toBe((row.a as number) * 2);
      expect(row.a as number).toBeLessThanOrEqual(50);
    }
  });

  it('is told in the check report when it happens often', () => {
    const checked = check({ schemas: DOUBLE, spec: { variables: { double: { formula: 'a * 2' } } }, records: 500, seed: 1 });
    expect(checked.ok).toBe(true);
    const warning = checked.issues.find((issue: Issue) => issue.code === 'formula-out-of-range');
    expect(warning?.severity).toBe('warning');
    expect(warning?.path).toContain('variables.double');
  });

  it('counts the records that were drawn again, not the attempts they took', () => {
    // About one record in six is right at once here, so most need several attempts.
    const spec: SimulationSpec = { variables: { double: { formula: 'a * 6' } } };
    const checked = check({ schemas: DOUBLE, spec, records: 1_000, seed: 1 });
    const generation = checked.generation!;
    expect(generation.records).toBe(1_000);
    expect(generation.attempts).toBe(generation.records + generation.retries);
    // More attempts were thrown away than there are records, and yet no more records than there are needed a second one.
    expect(generation.retries).toBeGreaterThan(generation.records);
    expect(generation.retried).toBeLessThanOrEqual(generation.records);
    expect(generation.retried / generation.records).toBeGreaterThan(0.7);
    expect(generation.retried / generation.records).toBeLessThan(0.95);
    const warning = checked.issues.find((issue: Issue) => issue.code === 'retries');
    expect(warning?.severity).toBe('warning');
    const share = Number(/^([\d.]+)% of records needed more than one attempt/.exec(warning?.message ?? '')?.[1]);
    expect(share).toBeGreaterThan(70);
    expect(share).toBeLessThan(95);
    // The simulator keeps the same count.
    const sim = simulator(DOUBLE, spec, 1);
    sim.records(1_000);
    expect(sim.diagnostics.retried).toBe(generation.retried);
    expect(sim.diagnostics.retries).toBe(generation.retries);
  });

  it('is not reported when the formula keeps to the range', () => {
    expectAccepted(DOUBLE, { variables: { double: { formula: 'clamp(a * 2, 0, 100)' } } });
    const checked = check({ schemas: DOUBLE, spec: { variables: { double: { formula: 'clamp(a * 2, 0, 100)' } } }, records: 500, seed: 1 });
    expect(checked.issues.filter((issue) => issue.severity !== 'info')).toEqual([]);
    const rows = draw(DOUBLE, { variables: { double: { formula: 'clamp(a * 2, 0, 100)' } } }, 2_000);
    expect(Math.max(...rows.map((row) => row.a as number))).toBeGreaterThan(90);
  });

  it('is an error when no record can be produced at all', () => {
    const spec: SimulationSpec = { variables: { double: { formula: 'a + 1000' } } };
    const checked = report(DOUBLE, spec, 10);
    expect(checked.ok).toBe(false);
    expect(checked.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)).toContain('generation');
    let thrown: unknown;
    try {
      simulator(DOUBLE, spec).records(5);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SchemaSimError);
    expect((thrown as SchemaSimError).code).toBe('generation');
  });
});

// ---------------------------------------------------------------------------------------------
// Formulas that cannot be used
// ---------------------------------------------------------------------------------------------

describe('formula: errors', () => {
  const ABC = table({ a: whole(0, 100), b: whole(0, 100), c: whole(0, 100) });
  const faulty: Array<[name: string, entry: Record<string, unknown>, code: string]> = [
    ['a formula that ends too early', { formula: 'b +' }, 'bad-formula'],
    ['unbalanced parentheses', { formula: '(b + 1' }, 'bad-formula'],
    ['a character that means nothing', { formula: 'b # 2' }, 'bad-formula'],
    ['a function that does not exist', { formula: 'squareroot(b)' }, 'bad-formula'],
    ['a function with too few arguments', { formula: 'clamp(b, 1)' }, 'bad-formula'],
    ['a function with too many arguments', { formula: 'sqrt(b, 2)' }, 'bad-formula'],
    ['a formula that is not text', { formula: 42 }, 'bad-formula'],
    ['an empty formula', { formula: '' }, 'bad-formula'],
    ['a formula beside a fixed value', { formula: 'b + 1', value: 3 }, 'conflict'],
    ['a formula beside probabilities', { formula: 'b + 1', probabilities: { '5': 0.5 } }, 'conflict'],
    ['a formula beside a distribution', { formula: 'b + 1', mean: 5, sd: 1 }, 'conflict'],
    ['a formula beside a model', { formula: 'b + 1', model: { type: 'linear', intercept: 10, sd: 1, terms: [{ variable: 'c', beta: 1 }] } }, 'conflict'],
  ];
  for (const [name, entry, code] of faulty) {
    it(`reports ${name}`, () => {
      expectSpecError(ABC, { variables: { a: entry as never } }, code, 'variables.a');
    });
  }

  it('reports a variable that does not exist and suggests the one that was meant', () => {
    const schemas = table({ bmi: measure(5, 100), weight_kg: measure(30, 200), height_cm: measure(120, 220) });
    const issue = expectSpecError(schemas, { variables: { bmi: { formula: 'weight / (height_cm / 100) ^ 2' } } }, 'bad-formula', 'variables.bmi.formula');
    expect(issue.message).toContain('weight');
    expect(issue.hint ?? '').toContain('weight_kg');
  });
});
