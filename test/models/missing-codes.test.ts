/**
 * How a missing value is written, and which values can go missing at all
 * (docs/specification.md, "missing: missing data").
 *
 * "By default one of the variable's missing codes, picked at random when it has several; null
 * when it has no code but allows null; and for an optional property with neither, the property
 * is left out. `as` chooses … `omit: true` leaves the property out instead." Only substantive
 * values go missing; "not applicable" stays; the rules of the schema still hold.
 */
import { describe, expect, it } from 'vitest';
import {
  DK,
  DONT_KNOW,
  NA,
  NOT_APPLICABLE,
  REFUSED,
  RF,
  check,
  coded,
  documents,
  draw,
  expectNoIssues,
  expectShare,
  expectSpecError,
  expectSpecWarning,
  expectValid,
  faulty,
  integer,
  reportedAndComplete,
  skip,
  table,
  yesNo,
} from './helpers.js';
import type { MissingVariableSpec } from '../../src/index.js';
import type { Row, SimulationSpec } from './helpers.js';

const N = 20_000;

const forms = table(
  {
    two_codes: integer(0, 100, REFUSED, DONT_KNOW),
    beside_not_applicable: integer(0, 100, NOT_APPLICABLE, REFUSED),
    code_and_null: { anyOf: [{ type: 'integer', minimum: 0, maximum: 100 }, REFUSED, { type: 'null' }] },
    only_null: { type: ['number', 'null'], minimum: 0, maximum: 100 },
    optional_plain: integer(0, 100),
    optional_coded: integer(0, 100, REFUSED),
    required_plain: integer(0, 100),
  },
  { optional: ['optional_plain', 'optional_coded'] },
);

const hidden = (row: Row): boolean => row.two_codes === RF || row.two_codes === DK;

describe('which code is written by default', () => {
  const spec: SimulationSpec = {
    missing: { variables: { two_codes: 0.3, beside_not_applicable: 0.3, code_and_null: 0.3, only_null: 0.3, optional_plain: 0.3 } },
  };
  const rows = (): Row[] => {
    const drawn = draw(forms, spec, N);
    expectValid(forms, drawn);
    return drawn;
  };

  it('one of the missing codes of the variable, each about equally often when it has several', () => {
    expectNoIssues(forms, spec);
    const drawn = rows();
    expectShare(drawn, hidden, 0.3, 'missing values');
    expectShare(drawn.filter(hidden), (row) => row.two_codes === RF, 0.5, '"refused" among the missing values');
  });

  it('never the "not applicable" code', () => {
    const drawn = rows();
    expectShare(drawn, (row) => row.beside_not_applicable === RF, 0.3, 'missing values written as "refused"');
    expect(drawn.some((row) => row.beside_not_applicable === NA)).toBe(false);
  });

  it('a missing code rather than null when the variable has both; null when it has no code but allows null', () => {
    const drawn = rows();
    expectShare(drawn, (row) => row.code_and_null === RF, 0.3, 'missing values written as the code');
    expect(drawn.some((row) => row.code_and_null === null)).toBe(false);
    expectShare(drawn, (row) => row.only_null === null, 0.3, 'missing values written as null');
  });

  it('an optional property with neither is left out; a property that was not asked to be missing is always there', () => {
    const drawn = rows();
    expectShare(drawn, (row) => row.optional_plain === undefined, 0.3, 'optional property left out');
    expect(drawn.every((row) => typeof row.optional_coded === 'number' && row.optional_coded >= 0)).toBe(true);
  });
});

describe('`as` chooses the code, `omit` leaves the property out', () => {
  const withAs = (as: MissingVariableSpec['as']): Row[] => {
    const spec: SimulationSpec = { missing: { variables: { two_codes: { rate: 0.3, as } } } };
    expectNoIssues(forms, spec);
    const drawn = draw(forms, spec, N);
    expectValid(forms, drawn);
    expectShare(drawn, hidden, 0.3, 'missing values');
    return drawn.filter(hidden);
  };

  it('one code: every missing value is written with it', () => {
    expect(withAs(-888).every((row) => row.two_codes === DK)).toBe(true);
  });

  it('several codes: equally likely', () => {
    expectShare(withAs([-999, -888]), (row) => row.two_codes === RF, 0.5, '"refused" among the missing values');
  });

  it('codes with weights: in those proportions', () => {
    expectShare(withAs({ '-999': 3, '-888': 1 }), (row) => row.two_codes === RF, 0.75, '"refused" among the missing values (weights 3 : 1)');
  });

  it('`as: null` writes null where the variable allows it, even when it has a code', () => {
    const spec: SimulationSpec = { missing: { variables: { code_and_null: { rate: 0.3, as: null } } } };
    const drawn = draw(forms, spec, N);
    expectValid(forms, drawn);
    expectShare(drawn, (row) => row.code_and_null === null, 0.3, 'missing values written as null');
    expect(drawn.some((row) => row.code_and_null === RF)).toBe(false);
  });

  it('a level that means "missing" in a variable without special codes can be named with `as`', () => {
    const schema = table({ marital: coded({ 1: 'Single', 2: 'Married', 9: 'Code nine' }) });
    const spec: SimulationSpec = {
      variables: { marital: { probabilities: { Single: 0.5, Married: 0.5 } } },
      missing: { variables: { marital: { rate: 0.2, as: 9 } } },
    };
    expectNoIssues(schema, spec);
    const drawn = draw(schema, spec, N);
    expectValid(schema, drawn);
    expectShare(drawn, (row) => row.marital === 9, 0.2, 'marital status written as code 9');
  });

  it('`omit: true` leaves an optional property out instead of writing its code', () => {
    const spec: SimulationSpec = { missing: { variables: { optional_coded: { rate: 0.3, omit: true } } } };
    expectNoIssues(forms, spec);
    const drawn = draw(forms, spec, N);
    expectValid(forms, drawn);
    expectShare(drawn, (row) => row.optional_coded === undefined, 0.3, 'optional property left out');
    expect(drawn.some((row) => row.optional_coded === RF)).toBe(false);
  });

  it('`omit` for a property the schema requires is an error (required-property)', () => {
    expectSpecError(forms, faulty({ missing: { variables: { two_codes: { rate: 0.3, omit: true } } } }), 'required-property', 'missing.variables.two_codes');
  });
});

describe('a variable that cannot be missing', () => {
  it('required, without a missing code or null: a warning (cannot-be-missing), and the values stay', () => {
    const spec: SimulationSpec = { missing: { variables: { required_plain: 0.3 } } };
    expectSpecWarning(forms, spec, 'cannot-be-missing', 'missing.variables.required_plain');
    const pairs = reportedAndComplete(forms, spec, 3000);
    expectValid(forms, pairs.map((pair) => pair.reported));
    expect(pairs.every((pair) => pair.reported.required_plain === pair.complete.required_plain)).toBe(true);
  });

  it('a general rate where no variable can be missing: a warning (nothing-can-be-missing)', () => {
    const schema = table({ age: integer(18, 90), sex: coded({ 1: 'Male', 2: 'Female' }) });
    expectSpecWarning(schema, { missing: { rate: 0.1 } }, 'nothing-can-be-missing', 'missing');
  });

  it('a general rate where every variable that could be missing was set aside: the warning says so', () => {
    const schema = table({ age: integer(18, 90), smoker: coded({ 0: 'No', 1: 'Yes' }, REFUSED), drinker: coded({ 0: 'No', 1: 'Yes' }, DONT_KNOW) });
    const warning = expectSpecWarning(schema, { missing: { rate: 0.1, except: ['smoker'], variables: { drinker: 0.02 } } }, 'nothing-can-be-missing', 'missing');
    expect(warning.message).toMatch(/"except"/);
    expect(warning.message).not.toMatch(/No variable of this schema/);
    // One of them left to the general rate: no warning.
    expect(check({ schemas: documents(schema), spec: { missing: { rate: 0.1, except: ['smoker'] } }, records: 10 }).issues.filter((issue) => issue.code === 'nothing-can-be-missing')).toEqual([]);
    // And where nothing could be missing in the first place, the old words stand.
    expect(expectSpecWarning(table({ age: integer(18, 90) }), { missing: { rate: 0.1 } }, 'nothing-can-be-missing', 'missing').message).toMatch(/No variable of this schema/);
  });
});

describe('only substantive values go missing', () => {
  const smoking = table(
    {
      smoker: yesNo(REFUSED),
      cigarettes: integer(1, 60, NOT_APPLICABLE, REFUSED, DONT_KNOW),
      years: integer(1, 70, NOT_APPLICABLE, REFUSED),
    },
    { rules: [...skip('smoker', [0], [1], 'cigarettes'), ...skip('smoker', [0], [1], 'years')] },
  );
  const lost = (row: Row, name: string): boolean => row[name] === RF || row[name] === DK;

  it('"not applicable" stays: never-smokers have no number of cigarettes to refuse, smokers lose theirs at the rate', () => {
    const spec: SimulationSpec = { missing: { variables: { cigarettes: 0.5 } } };
    expectNoIssues(smoking, spec);
    const rows = draw(smoking, spec, N);
    expectValid(smoking, rows);
    const never = rows.filter((row) => row.smoker === 0);
    expect(never.length).toBeGreaterThan(5000);
    expect(never.every((row) => row.cigarettes === NA && row.years === NA)).toBe(true);
    expectShare(rows.filter((row) => row.smoker === 1), (row) => lost(row, 'cigarettes'), 0.5, 'cigarettes missing among smokers');
  });

  it('under a general rate, too, "not applicable" is never turned into a missing code', () => {
    const pairs = reportedAndComplete(smoking, { missing: { rate: 0.3 } }, N);
    expectValid(smoking, pairs.map((pair) => pair.reported));
    const skipped = pairs.filter((pair) => pair.complete.cigarettes === NA);
    expect(skipped.length).toBeGreaterThan(5000);
    expect(skipped.every((pair) => pair.reported.cigarettes === NA && pair.reported.years === NA)).toBe(true);
    const asked = pairs.filter((pair) => pair.complete.cigarettes !== NA);
    expectShare(asked, (pair) => lost(pair.reported, 'cigarettes'), 0.3, 'cigarettes missing among those asked');
    expectShare(asked, (pair) => lost(pair.reported, 'years'), 0.3, 'years missing among those asked');
  });

  it('when the gate question goes missing, the follow-up questions keep their complete-data answers and the record stays valid', () => {
    const pairs = reportedAndComplete(smoking, { missing: { variables: { smoker: 0.3 } } }, N);
    expectValid(smoking, pairs.map((pair) => pair.reported));
    expectShare(pairs, (pair) => pair.reported.smoker === RF, 0.3, 'gate refused');
    expect(pairs.every((pair) => pair.reported.cigarettes === pair.complete.cigarettes && pair.reported.years === pair.complete.years)).toBe(true);
  });
});

describe('the rules of the schema still hold', () => {
  const family = table(
    { has_children: yesNo(), n_children: integer(0, 12, REFUSED) },
    { rules: [{ if: { required: ['has_children'], properties: { has_children: { const: 1 } } }, then: { properties: { n_children: { minimum: 1 } } } }] },
  );
  const spec: SimulationSpec = { missing: { variables: { n_children: 0.5 } } };

  it('where a rule requires a substantive value, the value is kept; elsewhere it goes missing at the rate', () => {
    const rows = draw(family, spec, N);
    expectValid(family, rows);
    const parents = rows.filter((row) => row.has_children === 1);
    expect(parents.length).toBeGreaterThan(5000);
    expect(parents.every((row) => typeof row.n_children === 'number' && row.n_children >= 1)).toBe(true);
    expectShare(rows.filter((row) => row.has_children === 0), (row) => row.n_children === RF, 0.5, 'number of children missing where no rule requires it');
  });

  it('the check report counts the values that were kept', () => {
    const report = check({ schemas: documents(family), spec, records: 2000, seed: 2 });
    const kept = report.generation?.unmasked.find(([path]) => path === 'n_children');
    expect(kept?.[1] ?? 0).toBeGreaterThan(100);
  });
});
