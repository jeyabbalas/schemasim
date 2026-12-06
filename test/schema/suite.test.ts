/**
 * Runs schemasim's validator against the official JSON Schema Test Suite (vendored under
 * test/fixtures/json-schema-test-suite, see the README there) for the 2020-12 dialect.
 *
 * Every case that is compatible with 2020-12 runs unless it is on the explicit skip-list below.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { Json, SchemaNode } from '../../src/json.js';
import { formatCheckers } from '../../src/schema/formats.js';
import { SchemaSet } from '../../src/schema/resolve.js';
import { Validators } from '../../src/schema/validate.js';

const DIALECT = 2020;
const TESTS_DIR = fileURLToPath(new URL('../fixtures/json-schema-test-suite/tests/', import.meta.url));

interface SuiteTest {
  description: string;
  data: Json;
  valid: boolean;
}
interface SuiteCase {
  description: string;
  schema: SchemaNode;
  tests: SuiteTest[];
  compatibility?: string;
  tags?: string[];
  externalSchemas?: Record<string, SchemaNode>;
}

/** The compatibility algorithm from the suite's README, verbatim. */
function isCompatible(compatibility: string | undefined, versionUnderTest: number): boolean {
  if (compatibility === undefined) return true;
  let isValid = true;
  for (const raw of compatibility.split(',')) {
    const constraint = raw.trim();
    const operator = constraint.startsWith('<=') ? '<=' : constraint.startsWith('=') ? '=' : '';
    const version = Number(constraint.slice(operator.length));
    if (operator === '') isValid = versionUnderTest >= version;
    else if (operator === '<=') isValid = versionUnderTest <= version;
    else isValid = versionUnderTest === version;
    if (versionUnderTest <= version) break;
  }
  return isValid;
}

/** Whole files that exercise features schemasim deliberately does not implement. */
const SKIPPED_FILES: Record<string, string> = {
  'dynamicRef.json': '$dynamicRef / $dynamicAnchor are not supported',
  'optional/dynamicRef.json': '$dynamicRef / $dynamicAnchor are not supported',
  'optional/cross-draft.json': 'switches dialect through $schema; only 2020-12 is implemented',
  'optional/format-assertion.json':
    'turns format assertion on through a custom metaschema ($vocabulary); schemasim has the assertFormats option instead',
};

/** Individual cases (by file and case description). */
const SKIPPED_CASES: Record<string, string> = {
  'unevaluatedItems.json :: unevaluatedItems with $dynamicRef (2020-12)': '$dynamicRef is not supported',
  'unevaluatedProperties.json :: unevaluatedProperties with $dynamicRef (2020)': '$dynamicRef is not supported',
  'vocabulary.json :: schema that uses custom metaschema with no validation vocabulary':
    'switches the validation vocabulary off through a custom metaschema ($vocabulary); every keyword is always on',
  'format-hostname.json :: validation of A-label (punycode) host names':
    'needs the IDNA 2008 code point tables (RFC 5890-5893); xn-- labels are only checked syntactically',
};

/**
 * Individual tests (by file, case and test description). JavaScript reads JSON numbers as IEEE-754
 * doubles, so numbers that differ only beyond double precision are already equal when the validator
 * sees them. These optional "bignum" tests need arbitrary-precision numbers.
 */
const DOUBLE_PRECISION = 'needs arbitrary-precision numbers; JSON.parse yields IEEE-754 doubles';
const SKIPPED_TESTS: Record<string, string> = Object.fromEntries(
  [
    'maximum integer comparison :: just above the maximum is invalid',
    'float comparison with high precision :: below the exclusive maximum is valid',
    'minimum integer comparison :: just below the minimum is invalid',
    'float comparison with high precision on negative numbers :: above the exclusive minimum is valid',
    'enum comparison with high precision :: a slightly smaller decimal is invalid',
    'enum comparison with high precision :: a slightly larger decimal is invalid',
    'const comparison with high precision :: a slightly smaller decimal is invalid',
    'const comparison with high precision :: a slightly larger decimal is invalid',
    'uniqueItems comparison with high precision :: distinct high-precision decimals are unique',
    'uniqueItems comparison with high precision :: arrays containing distinct decimals are unique',
    'uniqueItems comparison with high precision :: objects containing distinct decimals are unique',
  ].map((test) => [`optional/bignum.json :: ${test}`, DOUBLE_PRECISION]),
);

/** `format` values without a checker in src/schema/formats.ts: their assertion cases cannot run. */
function isUnsupportedFormatAssertion(testCase: SuiteCase): boolean {
  if (!testCase.tags?.includes('format-assertion')) return false;
  const format = typeof testCase.schema === 'object' ? testCase.schema.format : undefined;
  return typeof format !== 'string' || !Object.prototype.hasOwnProperty.call(formatCheckers, format);
}

function listFiles(): string[] {
  const top = readdirSync(TESTS_DIR).filter((name) => name.endsWith('.json'));
  const optional = readdirSync(`${TESTS_DIR}optional`).filter((name) => name.endsWith('.json'));
  return [...top.sort(), ...optional.sort().map((name) => `optional/${name}`)];
}

const totals = { ran: 0, passed: 0, skipped: 0, notApplicable: 0 };
const skippedFormats = new Set<string>();

describe('JSON Schema Test Suite, dialect 2020-12', () => {
  /** Every file, case and test the skip-lists could name. */
  const known = new Set<string>();

  for (const file of listFiles()) {
    const suite = JSON.parse(readFileSync(`${TESTS_DIR}${file}`, 'utf8')) as { tests: SuiteCase[] };
    const applicable = suite.tests.filter((testCase) => isCompatible(testCase.compatibility, DIALECT));
    totals.notApplicable += suite.tests.length - applicable.length;
    if (applicable.length === 0) continue;
    known.add(file);
    for (const testCase of applicable) {
      known.add(`${file} :: ${testCase.description}`);
      for (const test of testCase.tests) known.add(`${file} :: ${testCase.description} :: ${test.description}`);
    }

    it(file, () => {
      const failures: string[] = [];
      applicable.forEach((testCase, caseIndex) => {
        const skipReason = SKIPPED_FILES[file] ?? SKIPPED_CASES[`${file} :: ${testCase.description}`];
        if (skipReason !== undefined) {
          totals.skipped += testCase.tests.length;
          return;
        }
        if (isUnsupportedFormatAssertion(testCase)) {
          totals.skipped += testCase.tests.length;
          skippedFormats.add(String((testCase.schema as { format?: unknown }).format));
          return;
        }
        let validate: ((value: Json) => boolean) | undefined;
        let compileError: unknown;
        try {
          // External schemas are scoped to their case: the same URI may mean something else in the next one.
          const documents = Object.entries(testCase.externalSchemas ?? {}).map(([uri, schema]) => ({ uri, schema }));
          const uri = `https://schemasim.invalid/suite/${file}/${caseIndex}.json`;
          const set = new SchemaSet([...documents, { uri, schema: testCase.schema }]);
          const root = set.document(uri)!;
          const validators = new Validators(set, { assertFormats: testCase.tags?.includes('format-assertion') === true });
          validate = validators.compile(root.node, root.base);
        } catch (error) {
          compileError = error;
        }
        for (const test of testCase.tests) {
          if (SKIPPED_TESTS[`${file} :: ${testCase.description} :: ${test.description}`] !== undefined) {
            totals.skipped++;
            continue;
          }
          totals.ran++;
          let outcome: string;
          if (validate === undefined) {
            outcome = `could not compile: ${compileError instanceof Error ? compileError.message : String(compileError)}`;
          } else {
            let actual: boolean | string;
            try {
              actual = validate(test.data);
            } catch (error) {
              actual = `threw ${error instanceof Error ? error.message : String(error)}`;
            }
            if (actual === test.valid) {
              totals.passed++;
              continue;
            }
            outcome = `expected ${test.valid ? 'valid' : 'invalid'}, got ${actual === true ? 'valid' : actual === false ? 'invalid' : actual}`;
          }
          failures.push(`${testCase.description} :: ${test.description} — ${outcome}`);
        }
      });
      expect(failures).toEqual([]);
    });
  }

  it('has no stale entries in its skip-lists', () => {
    const entries = [...Object.keys(SKIPPED_FILES), ...Object.keys(SKIPPED_CASES), ...Object.keys(SKIPPED_TESTS)];
    expect(entries.filter((entry) => !known.has(entry))).toEqual([]);
  });

  afterAll(() => {
    const formats = skippedFormats.size > 0 ? ` (unsupported formats: ${[...skippedFormats].sort().join(', ')})` : '';
    // Written straight to stdout so the line shows up whatever reporter is in use.
    process.stdout.write(
      `JSON Schema Test Suite 2020-12: ran ${totals.ran}, passed ${totals.passed}, failed ${totals.ran - totals.passed}, ` +
        `skipped ${totals.skipped}${formats}; ${totals.notApplicable} cases belong to other dialects.\n`,
    );
  });
});
