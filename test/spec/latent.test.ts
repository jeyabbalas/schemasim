/**
 * `latent`: helper variables that shape others but are never written out. They take a
 * distribution, values or probabilities, a fixed value, a formula or cases; they can be read
 * by conditions and formulas; and their names must not clash with the schema's variables.
 */
import { describe, expect, it } from 'vitest';
import type { LatentSpec } from '../../src/index.js';
import { coded, draw, expectDistribution, expectShares, expectSpecError, measure, numbers, report, table, yesNo } from './helpers.js';
import type { Row, SimulationSpec } from './helpers.js';
import { continuous, density, pearson, sd } from './theory.js';

const N = 30_000;

const CLINIC = table({
  sex: coded({ 1: 'Male', 2: 'Female' }),
  systolic: measure(0, 400),
  diastolic: measure(0, 400),
  carrier: yesNo(),
  dose: coded({ 1: 'Low', 2: 'Medium', 3: 'High' }),
  visits: {
    type: 'array',
    minItems: 2,
    maxItems: 2,
    items: { type: 'object', properties: { systolic: measure(0, 400) }, required: ['systolic'], additionalProperties: false },
  },
});

const PROPERTIES = ['sex', 'systolic', 'diastolic', 'carrier', 'dose', 'visits'];

const clinic = (spec: SimulationSpec, n = N): Row[] => draw(CLINIC, { decimals: 3, ...spec }, n);
const values = (rows: Row[], name: string): number[] => rows.map((row) => row[name] as number);

describe('latent variables', () => {
  it('are never written to the output', () => {
    const rows = clinic({ latent: { frailty: { dist: 'normal', mean: 0, sd: 1 }, level: { mean: 130, sd: 15 }, 'visits[].noise': { mean: 0, sd: 1 } }, variables: { systolic: { formula: '120 + 15 * frailty' } } }, 500);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual([...PROPERTIES].sort());
      for (const visit of row.visits as Row[]) expect(Object.keys(visit)).toEqual(['systolic']);
    }
  });

  it('are not listed among the variables of the check report', () => {
    const checked = report(CLINIC, { latent: { frailty: { mean: 0, sd: 1 } }, variables: { systolic: { formula: '120 + 15 * frailty' } } }, 50);
    expect(checked.ok).toBe(true);
    expect(checked.sample.every((row) => !('frailty' in row))).toBe(true);
  });

  it('shape a variable through a formula: 120 + 15 × a standard normal value has mean 120 and sd 15', () => {
    const rows = clinic({ latent: { z: { dist: 'normal', mean: 0, sd: 1 } }, variables: { systolic: { formula: '120 + 15 * z' } } });
    expectDistribution(values(rows, 'systolic'), continuous(density.normal(120, 15), 0, 400), 0.001, 'systolic pressure');
  });

  it('hold one value per record, shared by every variable that reads it', () => {
    const rows = clinic({ latent: { z: { mean: 0, sd: 1 } }, variables: { systolic: { formula: '120 + 15 * z' }, diastolic: { formula: '80 + 10 * z' } } }, 2_000);
    for (const row of rows) {
      const z = ((row.systolic as number) - 120) / 15;
      expect(Math.abs((row.diastolic as number) - (80 + 10 * z))).toBeLessThan(0.002);
    }
    expect(sd(values(rows, 'systolic'))).toBeGreaterThan(10);
  });

  it('act as an unmeasured common cause: two variables that share half their variance correlate at 0.5', () => {
    const rows = clinic({
      latent: { shared: { mean: 0, sd: 1 }, own_a: { mean: 0, sd: 1 }, own_b: { mean: 0, sd: 1 } },
      variables: { systolic: { formula: '200 + 10 * (shared + own_a)' }, diastolic: { formula: '200 + 10 * (shared + own_b)' } },
    });
    const r = pearson(values(rows, 'systolic'), values(rows, 'diastolic'));
    expect(Math.abs(Math.atanh(r) - Math.atanh(0.5))).toBeLessThanOrEqual(4.5 / Math.sqrt(N - 3));
  });

  it('are independent of each other and of the other variables unless something ties them', () => {
    const rows = clinic({ latent: { a: { mean: 0, sd: 1 }, b: { mean: 0, sd: 1 } }, variables: { systolic: { formula: '200 + 10 * a' }, diastolic: { formula: '200 + 10 * b' } } });
    expect(Math.abs(Math.atanh(pearson(values(rows, 'systolic'), values(rows, 'diastolic'))))).toBeLessThanOrEqual(4.5 / Math.sqrt(N - 3));
  });

  describe('what a latent variable takes', () => {
    it('any distribution, cut to min and max', () => {
      const gamma = clinic({ latent: { wait: { dist: 'gamma', mean: 20, sd: 10 } }, variables: { systolic: { formula: 'wait' } } });
      expectDistribution(values(gamma, 'systolic'), continuous(density.gamma(4, 0.2), 0, 400), 0.001, 'gamma latent');
      const half = clinic({ latent: { z: { dist: 'normal', mean: 0, sd: 1, min: 0 } }, variables: { systolic: { formula: '100 * z' } } });
      expectDistribution(values(half, 'systolic'), continuous(density.normal(0, 100), 0, 400), 0.001, 'half-normal latent');
      const uniform = clinic({ latent: { u: { dist: 'uniform', min: 10, max: 30 } }, variables: { systolic: { formula: 'u' } } });
      expectDistribution(values(uniform, 'systolic'), continuous(density.uniform(10, 30), 10, 30), 0.001, 'uniform latent');
    });

    it('values with weights, which conditions name', () => {
      const rows = clinic({
        latent: { exposure: { values: { low: 6, medium: 3, high: 1 } } },
        variables: { dose: { cases: [{ when: { exposure: 'high' }, value: 'High' }, { when: { exposure: 'medium' }, value: 'Medium' }, { value: 'Low' }] } },
      });
      expectShares(rows, 'dose', { '1': 0.6, '2': 0.3, '3': 0.1 });
    });

    it('a list of values, equally likely', () => {
      const rows = clinic({ latent: { step: { values: [10, 20, 30, 40] } }, variables: { systolic: { formula: 'step' } } });
      expectShares(rows, 'systolic', { '10': 0.25, '20': 0.25, '30': 0.25, '40': 0.25 });
    });

    it('probabilities', () => {
      const rows = clinic({ latent: { gene: { probabilities: { '1': 0.3, '0': 0.7 } } }, variables: { carrier: { formula: 'gene' } } });
      expectShares(rows, 'carrier', { '1': 0.3, '0': 0.7 });
    });

    it('a fixed value', () => {
      const rows = clinic({ latent: { offset: { value: 5 } }, variables: { systolic: { formula: 'offset * 2' } } }, 200);
      for (const row of rows) expect(row.systolic).toBe(10);
    });

    it('a formula on other variables and other latent variables', () => {
      const rows = clinic({
        latent: { z: { mean: 0, sd: 1 }, level: { formula: '100 + 10 * z + (sex == 1 ? 20 : 0)' } },
        variables: { systolic: { formula: 'level' }, diastolic: { formula: 'level - 40' } },
      });
      expectDistribution(values(rows.filter((row) => row.sex === 1), 'systolic'), continuous(density.normal(120, 10), 0, 400), 0.001, 'men');
      expectDistribution(values(rows.filter((row) => row.sex === 2), 'systolic'), continuous(density.normal(100, 10), 0, 400), 0.001, 'women');
      for (const row of rows.slice(0, 500)) expect(Math.abs((row.systolic as number) - (row.diastolic as number) - 40)).toBeLessThan(0.002);
    });

    it('cases on other variables', () => {
      const rows = clinic({
        latent: { risk: { cases: [{ when: { sex: 'Male' }, mean: 200, sd: 5 }, { mean: 100, sd: 5 }] } },
        variables: { systolic: { formula: 'risk' } },
      });
      expectDistribution(values(rows.filter((row) => row.sex === 1), 'systolic'), continuous(density.normal(200, 5), 0, 400), 0.001, 'men');
      expectDistribution(values(rows.filter((row) => row.sex === 2), 'systolic'), continuous(density.normal(100, 5), 0, 400), 0.001, 'women');
    });
  });

  describe('where a latent variable can be used', () => {
    it('in the condition of a case, with a range test', () => {
      const rows = clinic({
        latent: { z: { mean: 0, sd: 1 } },
        variables: { carrier: { cases: [{ when: { z: { above: 0 } }, value: 1 }, { value: 0 }] }, systolic: { formula: '200 + 10 * z' } },
      }, 3_000);
      for (const row of rows) {
        // Half a thousandth around 200 is lost to rounding.
        if (Math.abs((row.systolic as number) - 200) > 0.001) expect(row.carrier).toBe((row.systolic as number) > 200 ? 1 : 0);
      }
      expectShares(rows, 'carrier', { '0': 0.5, '1': 0.5 });
    });

    it('in a condition and a formula at once', () => {
      const rows = clinic({
        latent: { exposure: { values: { 1: 1, 2: 1 } }, noise: { mean: 0, sd: 1 } },
        variables: { dose: { cases: [{ when: { exposure: 2 }, value: 'High' }, { value: 'Low' }] }, systolic: { formula: '100 * exposure + noise' } },
      });
      expectDistribution(values(rows.filter((row) => row.dose === 3), 'systolic'), continuous(density.normal(200, 1), 0, 400), 0.001, 'exposed');
      expectDistribution(values(rows.filter((row) => row.dose === 1), 'systolic'), continuous(density.normal(100, 1), 0, 400), 0.001, 'unexposed');
    });
  });

  describe('with a path prefix', () => {
    const spec: SimulationSpec = {
      latent: { level: { mean: 130, sd: 15 }, 'visits[].noise': { mean: 0, sd: 5 } },
      variables: { 'visits[].systolic': { formula: 'level + noise' }, systolic: { formula: 'level' } },
    };

    it('belong to the entries of the list and are drawn anew for each entry', () => {
      const rows = clinic(spec);
      const first = rows.map((row) => (row.visits as Row[])[0]!.systolic as number);
      const second = rows.map((row) => (row.visits as Row[])[1]!.systolic as number);
      const noise = first.map((x, i) => x - second[i]!);
      // The difference between two visits is the difference of two independent noises: sd 5 √2.
      expectDistribution(noise.map((x) => x + 200), continuous(density.normal(200, 5 * Math.SQRT2), 0, 400), 0.001, 'difference between visits');
    });

    it('leave the person-level latent variable the same in every entry', () => {
      const rows = clinic(spec);
      const first = rows.map((row) => (row.visits as Row[])[0]!.systolic as number);
      const second = rows.map((row) => (row.visits as Row[])[1]!.systolic as number);
      // Each visit is the person's level (sd 15) plus noise (sd 5): the visits correlate at 225 / 250.
      expect(Math.abs(Math.atanh(pearson(first, second)) - Math.atanh(0.9))).toBeLessThanOrEqual(4.5 / Math.sqrt(N - 3));
      const person = numbers(rows, 'systolic');
      expect(Math.abs(Math.atanh(pearson(first, person)) - Math.atanh(15 / Math.sqrt(250)))).toBeLessThanOrEqual(4.5 / Math.sqrt(N - 3));
    });
  });

  describe('messages', () => {
    it('reports a name that is already a variable of the schema', () => {
      expectSpecError(CLINIC, { latent: { systolic: { mean: 0, sd: 1 } } }, 'name-clash', 'latent.systolic');
    });

    it('reports a name that is already a field of the list entries it belongs to', () => {
      expectSpecError(CLINIC, { latent: { 'visits[].systolic': { mean: 0, sd: 1 } } }, 'name-clash', 'latent.visits[].systolic');
    });

    const faulty: Array<[name: string, latent: unknown, code: string, at: string]> = [
      ['a latent variable without a specification', { z: {} }, 'bad-latent', 'latent.z'],
      ['a latent variable that is not an object', { z: 5 }, 'bad-latent', 'latent.z'],
      ['a latent section that is not an object', [], 'bad-latent', 'latent'],
      ['a path prefix that is not a list or group of the schema', { 'tests[].noise': { mean: 0, sd: 1 } }, 'bad-latent', 'latent.tests[].noise'],
      ['an incomplete distribution', { z: { mean: 0 } }, 'incomplete-distribution', 'latent.z'],
      ['an impossible distribution', { z: { mean: 0, sd: -1 } }, 'bad-distribution', 'latent.z'],
      ['a formula with an unknown variable', { z: { formula: 'height + 1' } }, 'bad-formula', 'latent.z.formula'],
    ];
    for (const [name, latent, code, at] of faulty) {
      it(`reports ${name}`, () => {
        expectSpecError(CLINIC, { latent: latent as Record<string, LatentSpec> }, code, at);
      });
    }

    it('reports an unknown key and lists the keys a latent variable takes', () => {
      const issue = expectSpecError(CLINIC, { latent: { z: { mean: 0, sd: 1, decimals: 2 } as never } }, 'unknown-key', 'latent.z');
      expect(issue.hint ?? issue.message).toContain('formula');
    });

    it('reports a circular reference between a latent variable and a variable', () => {
      const checked = report(CLINIC, { latent: { z: { formula: 'systolic + 1' } }, variables: { systolic: { formula: 'z + 1' } } }, 10);
      expect(checked.ok).toBe(false);
      expect(checked.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)).toContain('circular-dependency');
    });

    it('reports a latent variable that refers to itself', () => {
      expectSpecError(CLINIC, { latent: { z: { formula: 'z + 1' } }, variables: { systolic: { formula: 'z' } } }, 'self-reference', 'latent.z');
    });

    it('reports a variable entry for a latent variable: it is specified under latent only', () => {
      expectSpecError(CLINIC, { latent: { z: { mean: 0, sd: 1 } }, variables: { z: { mean: 1, sd: 1 } } }, 'unknown-variable', 'variables.z');
    });
  });
});
