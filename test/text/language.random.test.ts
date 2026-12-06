import { describe, expect, it } from 'vitest';
import { createRng } from '../../src/rng.js';
import type { Rng } from '../../src/rng.js';
import { compileLanguage, UnsupportedPatternError } from '../../src/text/language.js';
import type { LanguageOptions, StringLanguage } from '../../src/text/language.js';
import { bruteForce, enumerate, universeOf } from './helpers.js';

const ALPHABET = 'abc';
/** Longest strings tried against the real RegExp engine: 364 strings per expression. */
const HORIZON = 5;
const QUANTIFIERS = [
  ...['*', '+', '?', '{2}', '{1,3}', '{2,}', '*?', '+?', '??', '{0,2}', '{0}', '{1}', '{3,4}', '{0,}', '{5}'],
  // Bounds far beyond any length under test.
  ...['{1,900}', '{0,70000}', '{2,4000}'],
];
const ATOMS = [
  ...['a', 'b', 'c', '.', '[ab]', '[^a]', '[a-c]', '[^bc]', '\\w', '[^\\w]', '[]', '[^]', '[b-c]'],
  ...['\\S', '[\\wb]', '[^\\d]', '\\D', '\\x61', '\\u{62}', '[\\x61-\\x62]', '\\p{L}', '[^\\P{L}c]'],
];
const ASSERTIONS = ['^', '$', ''];

/**
 * A random, always well-formed expression over {a, b, c}: atoms, anchors in arbitrary
 * positions, concatenation, alternation and quantified groups.
 */
function randomPattern(rng: Rng, depth: number): string {
  const choice = rng.int(depth <= 0 ? 4 : 12);
  if (choice < 3) return ATOMS[rng.int(ATOMS.length)]!;
  if (choice === 3) return ASSERTIONS[rng.int(ASSERTIONS.length)]!;
  if (choice < 7) return randomPattern(rng, depth - 1) + randomPattern(rng, depth - 1);
  if (choice < 9) {
    const options = Array.from({ length: 2 + rng.int(2) }, () => randomPattern(rng, depth - 1));
    return rng.int(4) === 0 ? options.join('|') : `(${rng.int(2) === 0 ? '?:' : ''}${options.join('|')})`;
  }
  return `(?:${randomPattern(rng, depth - 1)})${QUANTIFIERS[rng.int(QUANTIFIERS.length)]!}`;
}

/** Compile, or return undefined when the pattern is refused as too complex. */
function compile(pattern: string, options: LanguageOptions): StringLanguage | undefined {
  try {
    return compileLanguage(pattern, { universe: universeOf(ALPHABET), ...options });
  } catch (error) {
    if (error instanceof UnsupportedPatternError && error.feature === 'too-complex') return undefined;
    throw error;
  }
}

function sameMembers(context: string, actual: string[], expected: string[]): void {
  if (actual.length !== expected.length || actual.some((member, i) => member !== expected[i])) {
    throw new Error(
      `${context}: expected ${JSON.stringify(expected.slice(0, 12))} (${expected.length}), ` +
        `got ${JSON.stringify(actual.slice(0, 12))} (${actual.length})`,
    );
  }
}

describe('compileLanguage: random expressions against brute force', () => {
  const rng = createRng('random-regex');
  const patterns = Array.from({ length: 1500 }, () => randomPattern(rng, 2 + rng.int(4)));
  /** Every member of up to HORIZON characters, in canonical order. */
  const known = new Map<string, string[]>();
  const membersOf = (pattern: string): string[] => {
    let members = known.get(pattern);
    if (members === undefined) known.set(pattern, (members = bruteForce(pattern, ALPHABET, HORIZON)));
    return members;
  };
  const within = (members: string[], min: number, max: number): string[] =>
    members.filter((text) => text.length >= min && text.length <= max);

  it('generates a varied set of expressions', () => {
    expect(new Set(patterns).size).toBeGreaterThan(1000);
    for (const fragment of ['^', '$', '{2,}', '{0,70000}', '[^', '|', '\\p{L}']) {
      expect(patterns.some((pattern) => pattern.includes(fragment))).toBe(true);
    }
  });

  it('counts, enumerates and samples every one of them exactly', () => {
    let nonEmpty = 0;
    for (const pattern of patterns) {
      const maxLength = 3 + rng.int(3);
      const minLength = rng.int(3) === 0 ? rng.int(4) : 0;
      const expected = within(membersOf(pattern), minLength, maxLength);
      const language = compile(pattern, { minLength, maxLength });
      if (language === undefined) throw new Error(`/${pattern}/ is refused for strings of ${maxLength} characters`);
      sameMembers(pattern, enumerate(language), expected);
      for (let length = 0; length <= maxLength + 1; length++) {
        expect(language.count(length), pattern).toBe(expected.filter((text) => text.length === length).length);
      }
      const letters = [...new Set(expected.join(''))].sort().join('');
      const alphabet = language.alphabet
        .flatMap(([lo, hi]) => Array.from({ length: hi - lo + 1 }, (_, i) => String.fromCodePoint(lo + i)))
        .join('');
      expect(alphabet, pattern).toBe(letters);
      if (expected.length === 0) continue;
      nonEmpty++;
      const set = new Set(expected);
      for (let i = 0; i < 10; i++) expect(set.has(language.sample(rng)), pattern).toBe(true);
      const length = language.lengths[rng.int(language.lengths.length)]!;
      const drawn = language.sampleLength(length, rng);
      expect(set.has(drawn) && drawn.length === length, pattern).toBe(true);
    }
    expect(nonEmpty).toBeGreaterThan(1000);
  });

  it('cuts languages without maxLength at their shortest length plus the slack', () => {
    // Under the default length cap far fewer repetitions can be built as loops, which makes
    // these automata larger and slower to build: a sample of the expressions will do.
    const slack = 2;
    let cut = 0;
    let whole = 0;
    for (const pattern of patterns.slice(0, 300)) {
      const minLength = rng.int(3);
      const members = within(membersOf(pattern), minLength, HORIZON);
      if (members.length === 0 || members[0]!.length + slack > HORIZON) continue;
      const longest = members[0]!.length + slack;
      const language = compile(pattern, { minLength, slack });
      // A finite language keeps all its lengths, also those beyond the slack.
      if (language === undefined || language.lengths[language.lengths.length - 1]! > longest) continue;
      const expected = within(members, minLength, longest);
      sameMembers(pattern, enumerate(language), expected);
      if (expected.length < members.length) cut++;
      else whole++;
    }
    expect(cut).toBeGreaterThan(40);
    expect(whole).toBeGreaterThan(40);
  });

  it('is complete within the lengths it reports, whatever the bounds, cap and table budget', () => {
    let nonEmpty = 0;
    let shortened = 0;
    for (const pattern of patterns) {
      const options: LanguageOptions = {};
      if (rng.int(2) === 0) options.minLength = rng.int(4);
      if (rng.int(3) > 0) options.maxLength = 2 + rng.int(rng.int(2) === 0 ? 6 : 40);
      if (rng.int(2) === 0) options.slack = rng.int(7);
      if (rng.int(3) > 0) options.lengthCap = 3 + rng.int(rng.int(2) === 0 ? 48 : 250);
      if (rng.int(3) === 0) options.maxTableEntries = 50 + rng.int(5000);
      const context = `/${pattern}/ ${JSON.stringify(options)}`;
      const min = options.minLength ?? 0;
      const upper = Math.min(options.maxLength ?? Infinity, options.lengthCap ?? 4096);
      const language = compile(pattern, options);
      if (language === undefined) continue;
      const lengths = language.lengths;
      if (lengths.length === 0) {
        sameMembers(context, [], within(membersOf(pattern), min, upper));
        continue;
      }
      nonEmpty++;
      const longest = lengths[lengths.length - 1]!;
      expect(lengths[0], context).toBeGreaterThanOrEqual(min);
      expect(longest, context).toBeLessThanOrEqual(upper);
      if (longest < Math.min(upper, HORIZON)) shortened++;
      // Every member up to the longest reported length, in rank order, and nothing else.
      const expected = within(membersOf(pattern), min, longest);
      for (let length = 0; length <= HORIZON; length++) {
        expect(language.count(length), context).toBe(expected.filter((text) => text.length === length).length);
      }
      if (longest > HORIZON && !language.exactSize) continue;
      const head = Array.from({ length: Math.min(expected.length, language.size) }, (_, index) => language.at(index));
      sameMembers(context, head, longest > HORIZON ? expected : expected.slice(0, head.length));
      if (longest <= HORIZON) expect(language.size, context).toBe(expected.length);
    }
    expect(nonEmpty).toBeGreaterThan(900);
    expect(shortened).toBeGreaterThan(100);
  });

  it('tells an empty language from one whose strings all exceed the length cap', () => {
    let empty = 0;
    let beyond = 0;
    for (const pattern of patterns) {
      const lengthCap = rng.int(4);
      const minLength = rng.int(5);
      const maxLength = rng.int(2) === 0 ? rng.int(HORIZON + 2) : undefined;
      const context = `/${pattern}/ ${JSON.stringify({ lengthCap, minLength, maxLength })}`;
      const members = membersOf(pattern);
      const wanted = within(members, minLength, Math.min(maxLength ?? Infinity, lengthCap));
      const tooLong = within(members, Math.max(minLength, lengthCap + 1), maxLength ?? Infinity);
      const language = compile(pattern, { lengthCap, minLength, maxLength });
      if (wanted.length > 0) {
        expect(language?.lengths.length, context).toBeGreaterThan(0);
      } else if (tooLong.length > 0) {
        // Admissible strings exist, but none within the cap: that is not an empty language.
        expect(language, context).toBeUndefined();
        beyond++;
      } else if (maxLength !== undefined && maxLength <= lengthCap) {
        // Everything up to maxLength was tried: there is no such string.
        expect(language?.size, context).toBe(0);
        empty++;
      } else {
        // Longer strings than brute force can try may or may not exist.
        expect(language === undefined || language.size === 0, context).toBe(true);
      }
    }
    expect(empty).toBeGreaterThan(100);
    expect(beyond).toBeGreaterThan(100);
  });
});
