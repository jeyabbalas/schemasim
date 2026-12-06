import { describe, expect, it } from 'vitest';
import { createRng } from '../../src/rng.js';
import { compileLanguage, PatternSyntaxError, UnsupportedPatternError } from '../../src/text/language.js';
import type { LanguageOptions, StringLanguage } from '../../src/text/language.js';
import {
  bruteForce,
  canonicalCompare,
  chiSquareUniform,
  codePointLength,
  enumerate,
  tally,
  universeOf,
} from './helpers.js';

/** Patterns of the kinds found in study schemas, with the options they are compiled under. */
const CORPUS: Array<[pattern: string, options?: LanguageOptions]> = [
  ['^P[0-9]{4}$'],
  ['^[0-9]{6}$'],
  ['^JRCS[0-9]{7}$'],
  ['^[0-9]+$'],
  ['^[0-9]+$', { minLength: 3, maxLength: 5 }],
  ['^0*(?:[1-9]|[12][0-9]|30)$'],
  ['^0*[0-9]{1,2}$'],
  ['^0*(?:[1-9]|1[01])$'],
  ['^0*[1-9][0-9]?$'],
  ['^0*[1-9][0-9]{0,2}$'],
  ['^0*(?:[1-9][0-9]{0,2})$'],
  ['^0*(?:[1-9][0-9]?)$', { maxLength: 4 }],
  ['^(0[1-9]|[12][0-9]|3[01])/(0[1-9]|1[0-2])/[0-9]{4}$'],
  ['^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'],
  ['^[A-Z]{2}[0-9]{3,5}$'],
  ['^(yes|no|maybe)$'],
  ['[a-f0-9]{8}'],
  ['^\\d{3}-\\d{2}-\\d{4}$'],
  ['^[^,;]+$'],
  ['^[^,;]+$', { minLength: 20, maxLength: 60 }],
  ['^\\w+@\\w+\\.(com|org)$'],
  ['^.{0,20}$'],
  ['^[à-ÿ]{2}$'],
  ['^(?<y>\\d{4})W(?:0[1-9]|[1-4]\\d|5[0-3])$'],
  ['^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'],
  ['^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$'],
  ['^\\.[mnxVr]?$|^-?[0-9]{1,3}$'],
  ['^(?:19|20)\\d\\d$'],
  ['^[+-]?(?:0|[1-9]\\d*)(?:\\.\\d+)?$'],
  ['^\\S+\\s\\S+$'],
  ['^[A-Z][a-z]+(?: [A-Z][a-z]+)*$', { maxLength: 30 }],
  ['^\\p{Lu}\\p{Ll}+$'],
  ['^[^\\p{L}\\d]{3}$'],
  ['^a\u{1f600}[\u{1f601}-\u{1f603}]?$'],
  ['^(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?$'],
  ['^[ACGT]{50,60}$'],
  ['^.*$', { maxLength: 300 }],
  ['^$'],
  ['', { maxLength: 0 }],
  ['^(a|b)*?c{2,}?$'],
  ['^\\$[1-9]\\d{0,2}(,\\d{3})*\\.\\d\\d$'],
  ['^[\\w .,\'"()-]{1,80}$'],
  ['a{'],
  ['^x{,5}$'],
];

describe('compileLanguage: corpus', () => {
  it.each(CORPUS)('every generated string matches %s', (pattern, options) => {
    const language = compileLanguage(pattern, options);
    // Members are valid for the pattern as JSON Schema applies it: an unanchored search.
    let real: RegExp;
    try {
      real = new RegExp(pattern, 'u');
    } catch {
      real = new RegExp(pattern); // legacy syntax that the parser accepts leniently
    }
    const min = options?.minLength ?? 0;
    const max = options?.maxLength ?? Infinity;
    const rng = createRng(`corpus:${pattern}`);
    expect(language.pattern).toBe(pattern);
    expect(language.size).toBeGreaterThan(0);
    expect(language.lengths.length).toBeGreaterThan(0);
    expect([...language.lengths]).toEqual([...language.lengths].sort((a, b) => a - b));
    expect(language.lengths[0]).toBeGreaterThanOrEqual(min);
    expect(language.lengths[language.lengths.length - 1]).toBeLessThanOrEqual(max);

    const check = (text: string, expectedLength?: number): void => {
      if (!real.test(text)) throw new Error(`${JSON.stringify(text)} does not match /${pattern}/`);
      const length = codePointLength(text);
      if (!language.lengths.includes(length)) throw new Error(`${JSON.stringify(text)} has an infeasible length`);
      if (expectedLength !== undefined) expect(length).toBe(expectedLength);
    };

    for (let i = 0; i < 300; i++) check(language.sample(rng));

    const indexes = new Set<number>();
    for (let i = 0; i < Math.min(language.size, 200); i++) indexes.add(i);
    for (const index of [language.size - 1, Math.floor(language.size / 2), Math.floor(language.size / 3)]) {
      indexes.add(index);
    }
    for (let i = 0; i < 100; i++) indexes.add(rng.int(language.size));
    const ranked = new Set<string>();
    for (const index of indexes) {
      const text = language.at(index);
      check(text);
      ranked.add(text);
    }
    expect(ranked.size).toBe(indexes.size);

    let total = 0;
    for (const length of language.lengths) {
      const count = language.count(length);
      expect(count).toBeGreaterThan(0);
      total = Math.min(total + count, Number.MAX_SAFE_INTEGER);
      for (let i = 0; i < 5; i++) check(language.sampleLength(length, rng), length);
    }
    expect(language.size).toBe(total);
    expect(language.exactSize).toBe(total < Number.MAX_SAFE_INTEGER);

    for (const [lo, hi] of language.alphabet) expect(lo).toBeLessThanOrEqual(hi);
  });

  it('compiles the whole corpus quickly', () => {
    const started = performance.now();
    for (let round = 0; round < 5; round++) for (const [pattern, options] of CORPUS) compileLanguage(pattern, options);
    expect((performance.now() - started) / 5).toBeLessThan(500);
  });

  it('is deterministic for a given random stream', () => {
    const language = compileLanguage('^[A-Z]{2}[0-9]{3,5}$');
    const draw = (seed: number): string[] => {
      const rng = createRng(seed);
      return Array.from({ length: 20 }, () => language.sample(rng));
    };
    expect(draw(5)).toEqual(draw(5));
    expect(draw(5)).not.toEqual(draw(6));
  });
});

/** Patterns over the letters a, b, c whose languages are small enough to enumerate by brute force. */
const SMALL = [
  '(a|a)',
  '(a|ab)(c|bc)',
  'a*a*',
  '(a|b)*abb',
  'a?b?c?',
  '(ab|a)(bc|c)?',
  '[^a]*',
  '.{2,4}',
  'a{2,3}b*',
  '(a*)*',
  '(a?)*b',
  '(a|b|c){0,5}',
  'a.c',
  '\\w+',
  '[a-c]{2}[^c]',
  '(?:a|b)+?c',
  'a{0}b',
  '()',
  '(?<x>ab)+',
  '(|a)(|a)',
  '[ab]{3}|c+',
  '(a|ab|abc)*',
  '(a+)+b',
  '((a|b)(a|c))*',
  'a{2,}',
  '(ab){1,2}c?',
  '[^ab]|[^bc]',
  '(a*b*)*c',
  '[]',
  'a[]|b',
  '[^]{1,2}',
  '(a{2}){2}',
  '(a|b){2}|(b|c){2}',
  // Bounds far beyond the six characters under test.
  'a{0,500}b?',
  '(?:ab|c){0,300}',
  '(a|bc){2,1000}',
  '(?:a{0,100}b){0,100}c',
  '(?:a{0,9}){0,9}',
  '(a|b{2,7000})*c',
  '(?:(?:ab){1,400}|c{3,90}){1,50}',
  // Bounds on either side of what six characters can exhaust.
  'a{0,6}',
  'a{0,7}',
  'a{2,7}b?',
  '(?:ab){0,3}',
  '(?:ab){0,4}',
  '(?:ab){1,4}c{0,7}',
  '(?:a?){0,6}',
  '(?:a?){0,7}',
  '(?:a|bb){3,7}',
  '(?:(?:a|b){0,7}c){0,7}',
  '(?:[ab]{1,12}c?){1,100}',
];

/** The same, with anchors in ordinary and unusual positions. */
const ANCHORED = [
  '^a$',
  '^a$|^b$',
  '(^a|b)c$',
  'a^b',
  '$a',
  'a$b',
  '^^a$$',
  'a$|b',
  '(a$)?b',
  '(a$)?',
  '^$',
  '$^',
  'a$^',
  '^',
  '$',
  '(^|a)b',
  'a(b|$)',
  'a($|b)c',
  '(^a)*b',
  '(a$)*',
  '(^)*a',
  '(a|^)(b|$)',
  '(a{0,9}$)?b{0,9}',
  '(?:a{0,9}^)?b{0,2}',
  '(?:b|^a{0,9}){0,9}',
  '(?:a{0,7}$|b){0,7}',
  '^(a|b)*$',
  '(?:^a|^b)+c',
  'a*$b*',
  'b*^a*',
  '(a|$)(b|^)',
  '^a|b$|c',
];

describe('compileLanguage: exactness against brute force', () => {
  const alphabet = 'abc';
  const maxLength = 6;

  it.each([...SMALL, ...ANCHORED])('counts and enumerates %s exactly', (pattern) => {
    const expected = bruteForce(pattern, alphabet, maxLength);
    const language = compileLanguage(pattern, { universe: universeOf(alphabet), maxLength });
    expect(language.exactSize).toBe(true);
    expect(language.size).toBe(expected.length);
    expect(enumerate(language)).toEqual(expected);
    for (let length = 0; length <= maxLength + 1; length++) {
      expect(language.count(length)).toBe(expected.filter((text) => text.length === length).length);
    }
    expect([...language.lengths]).toEqual([...new Set(expected.map((text) => text.length))]);
    const letters = new Set(expected.join(''));
    expect(language.alphabet.flatMap(([lo, hi]) => Array.from({ length: hi - lo + 1 }, (_, i) => String.fromCodePoint(lo + i))))
      .toEqual([...letters].sort());
  });

  it('honours minLength and maxLength', () => {
    for (const pattern of ['(a|b)*abb', 'a*a*', '[^a]*', '(a|ab|abc)*', 'a?b?c?', '^a|b$|c']) {
      for (const [min, max] of [
        [0, 3],
        [2, 4],
        [3, 3],
        [5, 6],
        [4, 2],
      ] as const) {
        const expected = bruteForce(pattern, alphabet, max, min);
        const language = compileLanguage(pattern, { universe: universeOf(alphabet), minLength: min, maxLength: max });
        expect(language.size, `${pattern} [${min}, ${max}]`).toBe(expected.length);
        expect(enumerate(language)).toEqual(expected);
        expect(language.count(min - 1)).toBe(0);
        expect(language.count(max + 1)).toBe(0);
      }
    }
  });

  it('counts numeric-text patterns exactly', () => {
    const digits = '0123';
    for (const pattern of ['0*(?:[1-3]|[12][0-3]|30)', '0*[0-3]{1,2}', '0*[1-3][0-3]?', '[0-3]+', '(?:0|[1-3][0-3]*)(?:\\.[0-3]+)?']) {
      const expected = bruteForce(pattern, `${digits}.`, 5);
      const language = compileLanguage(`^${pattern}$`, { maxLength: 5 });
      expect(language.size, pattern).toBe(expected.length);
      expect(enumerate(language)).toEqual(expected);
    }
  });

  it('knows closed forms', () => {
    const cases: Array<[string, number, LanguageOptions?]> = [
      ['^P[0-9]{4}$', 10_000],
      ['^[0-9]{6}$', 1_000_000],
      ['^JRCS[0-9]{7}$', 10_000_000],
      ['^[0-9]{1,3}$', 1110],
      ['^(0[1-9]|[12][0-9]|3[01])/(0[1-9]|1[0-2])/[0-9]{4}$', 31 * 12 * 10_000],
      ['^[A-Z]{2}[0-9]{3,5}$', 676 * 111_000],
      ['^0*(?:[1-9]|[12][0-9]|30)$', 9 + 8 * 30],
      ['[a-f0-9]{8}', 16 ** 8],
      ['^[0-9]+$', 1_111_111_110],
      ['^[0-9]+$', 111_000, { minLength: 3, maxLength: 5 }],
      ['^[0-9]*$', 111_111_111],
      ['^.{2}$', 95 * 95],
      ['^[A-Za-z0-9]{8}$', 62 ** 8],
      ['^[01]{52}$', 2 ** 52],
    ];
    for (const [pattern, size, options] of cases) {
      const language = compileLanguage(pattern, options);
      expect(language.size, pattern).toBe(size);
      expect(language.exactSize).toBe(true);
    }
  });
});

describe('compileLanguage: ranking', () => {
  it('orders strings by length and then by code point', () => {
    const language = compileLanguage('^[A-Z]{2}[0-9]{3,5}$');
    expect(language.at(0)).toBe('AA000');
    expect(language.at(1)).toBe('AA001');
    expect(language.at(999)).toBe('AA999');
    expect(language.at(1000)).toBe('AB000');
    expect(language.at(675_999)).toBe('ZZ999');
    expect(language.at(676_000)).toBe('AA0000');
    expect(language.at(language.size - 1)).toBe('ZZ99999');
    const rng = createRng('order');
    for (let trial = 0; trial < 300; trial++) {
      const i = rng.int(language.size - 1);
      const j = i + 1 + rng.int(language.size - 1 - i);
      expect(canonicalCompare(language.at(i), language.at(j))).toBeLessThan(0);
    }
  });

  it('is a bijection between [0, size) and the language', () => {
    for (const pattern of ['^P[0-9]{4}$', '^(yes|no|maybe)$', '^0*(?:[1-9]|[12][0-9]|30)$', '^[ab]{0,9}c?$']) {
      const language = compileLanguage(pattern);
      const real = new RegExp(pattern, 'u');
      const members = enumerate(language);
      expect(new Set(members).size).toBe(language.size);
      for (const member of members) expect(real.test(member)).toBe(true);
      expect([...members].sort(canonicalCompare)).toEqual(members);
    }
  });

  it('ranks by code point even beyond the Basic Multilingual Plane', () => {
    const language = compileLanguage('^[\u{1f600}￮\u{10000}a]$');
    expect(enumerate(language)).toEqual(['a', '￮', '\u{10000}', '\u{1f600}']);
    const pairs = compileLanguage('^[\u{1f600}-\u{1f602}]{2}$');
    expect(pairs.lengths).toEqual([2]);
    expect(pairs.size).toBe(9);
    expect(pairs.at(4)).toBe('\u{1f601}\u{1f601}');
    expect(pairs.at(4).length).toBe(4);
  });

  it('stays injective and correct when counts saturate', () => {
    const pattern = '^[A-Za-z0-9]{40}$';
    const language = compileLanguage(pattern);
    const real = new RegExp(pattern, 'u');
    expect(language.size).toBe(Number.MAX_SAFE_INTEGER);
    expect(language.exactSize).toBe(false);
    expect(language.count(40)).toBe(Number.MAX_SAFE_INTEGER);
    expect(language.lengths).toEqual([40]);
    expect(language.at(0)).toBe('0'.repeat(40));
    expect(language.at(1)).toBe(`${'0'.repeat(39)}1`);
    expect(language.at(61)).toBe(`${'0'.repeat(39)}z`);
    expect(language.at(62)).toBe(`${'0'.repeat(38)}10`);
    // Ranks are base-62 numbers written with the digits 0-9A-Za-z.
    const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
    const base62 = (value: bigint): string => {
      let out = '';
      for (let v = value; v > 0n; v /= 62n) out = digits[Number(v % 62n)] + out;
      return out.padStart(40, '0');
    };
    const rng = createRng('saturated');
    const indexes = new Set<number>([0, 1, 2, 2 ** 52, 2 ** 53 - 3, Number.MAX_SAFE_INTEGER - 1, 62 ** 8, 62 ** 8 - 1]);
    for (let i = 0; i < 2000; i++) indexes.add(rng.int(Number.MAX_SAFE_INTEGER));
    for (let i = 0; i < 2000; i++) indexes.add(Number.MAX_SAFE_INTEGER - 1 - i);
    const seen = new Set<string>();
    for (const index of indexes) {
      const text = language.at(index);
      expect(text).toBe(base62(BigInt(index)));
      expect(real.test(text)).toBe(true);
      seen.add(text);
    }
    expect(seen.size).toBe(indexes.size);
    expect(() => language.at(Number.MAX_SAFE_INTEGER)).toThrow(RangeError);
  });

  it('ranks across lengths when only the longer lengths saturate', () => {
    const language = compileLanguage('^[0-9]{1,30}$');
    expect(language.exactSize).toBe(false);
    expect(language.count(15)).toBe(10 ** 15);
    expect(language.count(16)).toBe(Number.MAX_SAFE_INTEGER);
    expect(language.at(0)).toBe('0');
    expect(language.at(10)).toBe('00');
    expect(language.at(109)).toBe('99');
    expect(language.at(110)).toBe('000');
    // Lengths 1..15 hold 10 + 100 + ... + 10^15 strings; the next rank starts length 16.
    const shorter = (10 ** 16 - 10) / 9;
    expect(language.at(shorter - 1)).toBe('9'.repeat(15));
    expect(language.at(shorter)).toBe('0'.repeat(16));
    expect(language.at(shorter + 12345)).toBe('12345'.padStart(16, '0'));
    expect(language.at(Number.MAX_SAFE_INTEGER - 1)).toBe(String(Number.MAX_SAFE_INTEGER - 1 - shorter).padStart(16, '0'));
  });

  it('rejects indexes outside [0, size)', () => {
    const language = compileLanguage('^[ab]{2}$');
    for (const index of [-1, 4, 1.5, Number.NaN, Infinity]) expect(() => language.at(index)).toThrow(RangeError);
  });
});

describe('compileLanguage: sampling', () => {
  // With k cells, a chi-square statistic above roughly k + 5 * sqrt(2k) has p < 1e-5.
  const limit = (cells: number): number => cells + 5 * Math.sqrt(2 * cells) + 5;

  it('samples small languages uniformly over their strings', () => {
    for (const pattern of ['^(yes|no|maybe)$', '^[ab]{0,3}$', '^0*(?:[1-9]|[12][0-9]|30)$', '^(a|ab)(c|bc)$']) {
      const language = compileLanguage(pattern);
      const draws = language.size * 400;
      const counts = tally((rng) => language.sample(rng), createRng(`uniform:${pattern}`), draws);
      expect(counts.size, pattern).toBe(language.size);
      expect(chiSquareUniform(counts.values(), language.size, draws), pattern).toBeLessThan(limit(language.size));
    }
  });

  it('samples a given length uniformly', () => {
    const cases: Array<[string, number]> = [
      ['^[ab]{3}$', 3],
      ['^[0-9]{1,4}$', 2],
      ['^(a|b)*abb$', 6],
      ['^(0[1-9]|1[0-2])$', 2],
      ['^[a-c]+x?$', 4],
    ];
    for (const [pattern, length] of cases) {
      const language = compileLanguage(pattern);
      const cells = language.count(length);
      const draws = cells * 300;
      const counts = tally((rng) => language.sampleLength(length, rng), createRng(`length:${pattern}`), draws);
      expect(counts.size, pattern).toBe(cells);
      for (const text of counts.keys()) expect(text.length).toBe(length);
      expect(chiSquareUniform(counts.values(), cells, draws), pattern).toBeLessThan(limit(cells));
    }
  });

  it('samples large languages uniformly over lengths, then within the length', () => {
    const language = compileLanguage('^[0-9]{1,6}$');
    expect(language.size).toBe(1_111_110);
    const rng = createRng('lengths');
    const draws = 60_000;
    const byLength = new Map<number, number>();
    const firstDigit = new Map<string, number>();
    for (let i = 0; i < draws; i++) {
      const text = language.sample(rng);
      byLength.set(text.length, (byLength.get(text.length) ?? 0) + 1);
      firstDigit.set(text[0]!, (firstDigit.get(text[0]!) ?? 0) + 1);
    }
    expect(chiSquareUniform(byLength.values(), 6, draws)).toBeLessThan(limit(6));
    expect(chiSquareUniform(firstDigit.values(), 10, draws)).toBeLessThan(limit(10));
  });

  it('samples saturated languages with every position close to uniform', () => {
    const language = compileLanguage('^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
    expect(language.exactSize).toBe(false);
    const rng = createRng('uuid');
    const draws = 32_000;
    const positions = [0, 7, 9, 20, 24, 35];
    const counts = positions.map(() => new Map<string, number>());
    const variant = new Map<string, number>();
    for (let i = 0; i < draws; i++) {
      const text = language.sampleLength(36, rng);
      positions.forEach((position, k) => counts[k]!.set(text[position]!, (counts[k]!.get(text[position]!) ?? 0) + 1));
      variant.set(text[19]!, (variant.get(text[19]!) ?? 0) + 1);
      expect(text[14]).toBe('4');
    }
    for (const count of counts) expect(chiSquareUniform(count.values(), 16, draws)).toBeLessThan(limit(16));
    expect(chiSquareUniform(variant.values(), 4, draws)).toBeLessThan(limit(4));
  });

  it('weights branches by how many strings lie behind them when counts saturate', () => {
    // Behind "a" lie 62^20 strings, behind "b" 62^21: "b" should be drawn 62 times as often.
    const language = compileLanguage('^(?:a[A-Za-z0-9]{20}!|b[A-Za-z0-9]{21})$');
    const rng = createRng('weights');
    let a = 0;
    const draws = 63_000;
    for (let i = 0; i < draws; i++) if (language.sampleLength(22, rng)[0] === 'a') a++;
    expect(a).toBeGreaterThan(800);
    expect(a).toBeLessThan(1200);
  });

  it('handles very long strings', () => {
    const language = compileLanguage('^[a-z]*$', { minLength: 4000, maxLength: 4000 });
    expect(language.lengths).toEqual([4000]);
    expect(language.count(4000)).toBe(Number.MAX_SAFE_INTEGER);
    const rng = createRng('long');
    const text = language.sample(rng);
    expect(text.length).toBe(4000);
    expect(/^[a-z]{4000}$/.test(text)).toBe(true);
    expect(new Set(text).size).toBe(26);
    expect(language.at(25)).toBe(`${'a'.repeat(3999)}z`);
    // Longer than one String.fromCharCode batch.
    const longer = compileLanguage('^x*$', { minLength: 20_000, maxLength: 20_000, lengthCap: 20_000 });
    expect(longer.at(0)).toBe('x'.repeat(20_000));
    expect(longer.sample(rng)).toBe('x'.repeat(20_000));
    const astral = compileLanguage('^\u{1f600}*$', { minLength: 9000, maxLength: 9000, lengthCap: 9000 });
    expect(astral.at(0)).toBe('\u{1f600}'.repeat(9000));
  });

  it('rejects infeasible lengths', () => {
    const language = compileLanguage('^(?:ab)+$', { maxLength: 6 });
    expect(language.lengths).toEqual([2, 4, 6]);
    const rng = createRng(1);
    for (const length of [0, 1, 3, 8, -2, 2.5]) expect(() => language.sampleLength(length, rng)).toThrow(RangeError);
    expect(language.sampleLength(4, rng)).toBe('abab');
  });

  it('draws at least 200 000 fixed-length strings per second', () => {
    const language = compileLanguage('^[0-9]{8}$');
    const rng = createRng('speed');
    for (let i = 0; i < 20_000; i++) language.sampleLength(8, rng); // warm up
    const draws = 200_000;
    const started = performance.now();
    let checksum = 0;
    for (let i = 0; i < draws; i++) checksum += language.sampleLength(8, rng).length;
    const elapsed = performance.now() - started;
    expect(checksum).toBe(draws * 8);
    expect(elapsed).toBeLessThan(1000);
  });
});

describe('compileLanguage: length bounds', () => {
  it('limits unbounded patterns to the shortest length plus slack', () => {
    expect(compileLanguage('^[0-9]+$').lengths).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(compileLanguage('^[0-9]+$', { slack: 2 }).lengths).toEqual([1, 2, 3]);
    expect(compileLanguage('^[0-9]+$', { slack: 0 }).lengths).toEqual([1]);
    expect(compileLanguage('^[0-9]*$', { slack: 1 }).lengths).toEqual([0, 1]);
    expect(compileLanguage('^ID-[0-9]{2,}$').lengths).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13]);
    // The slack counts from the shortest string that satisfies minLength.
    expect(compileLanguage('^[0-9]+$', { minLength: 5, slack: 2 }).lengths).toEqual([5, 6, 7]);
    expect(compileLanguage('^(?:abc)+$', { minLength: 4, slack: 4 }).lengths).toEqual([6, 9]);
  });

  it('uses maxLength in full when it is given', () => {
    expect(compileLanguage('^[0-9]+$', { maxLength: 12 }).lengths).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(compileLanguage('^(?:ab)*$', { maxLength: 7 }).lengths).toEqual([0, 2, 4, 6]);
  });

  it('keeps every length of a finite language', () => {
    expect(compileLanguage('^[A-Z]{2}[0-9]{3,5}$').lengths).toEqual([5, 6, 7]);
    expect(compileLanguage('^a{0,40}$').lengths.length).toBe(41);
    expect(compileLanguage('^a{0,40}$', { slack: 1 }).lengths.length).toBe(41);
    expect(compileLanguage('^a{0,40}$', { minLength: 38 }).lengths).toEqual([38, 39, 40]);
  });

  it('never exceeds the length cap', () => {
    expect(compileLanguage('^a*$', { maxLength: 10_000 }).lengths.length).toBe(4097);
    expect(compileLanguage('^a*$', { maxLength: 50, lengthCap: 20 }).lengths.length).toBe(21);
    expect(compileLanguage('^a{0,40}$', { lengthCap: 20 }).lengths.length).toBe(21);
    expect(compileLanguage('^a*$', { lengthCap: 0 }).lengths).toEqual([0]);
  });

  it('builds bounded repetitions that no admissible string can exhaust as loops', () => {
    // One state rather than 65 536: every length up to the cap fits the counting table.
    const free = compileLanguage('^.{0,65535}$');
    expect(free.lengths.length).toBe(4097);
    expect(free.count(2)).toBe(95 * 95);
    expect(free.count(4097)).toBe(0);
    // The language is still a finite one, to which the slack does not apply...
    expect(compileLanguage('^[a-z]{1,100000}$').lengths.length).toBe(4096);
    // ...unlike a pattern with an unbounded quantifier of its own.
    expect(compileLanguage('^[a-z]{1,100000}!*$').lengths).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // Without the loop the automaton would have to keep track of the number of words.
    const spaced = compileLanguage('^(?:[a-z]{1,12} ?){1,100}$', { maxLength: 60 });
    expect(spaced.lengths).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    expect(spaced.count(2)).toBe(26 * 26 + 26);
    const short = compileLanguage('^[a-z]{1,100000}$', { maxLength: 20 });
    expect(short.lengths).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(short.count(3)).toBe(26 ** 3);
    expect(compileLanguage('^(?:ab){0,90000}$', { maxLength: 9 }).lengths).toEqual([0, 2, 4, 6, 8]);
    const words = compileLanguage('^(?:[a-z]{1,50000} ){0,50000}[a-z]{1,50000}$', { maxLength: 12 });
    expect(words.lengths).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(words.count(3)).toBe(26 ** 3 + 26 * 26);
    const rng = createRng('words');
    for (let i = 0; i < 200; i++) expect(/^(?:[a-z]+ )*[a-z]+$/.test(words.sample(rng))).toBe(true);
  });

  it('falls back to shorter strings when the automaton for the full range is too large', () => {
    // Up to 500 words of up to 500 letters: far too many states for strings of 4096 characters.
    // Under 1000 characters there is no room for 500 words, so they need not be counted.
    const pattern = '^(?:[a-z]{1,500} ){0,500}[a-z]{1,500}$';
    const words = compileLanguage(pattern);
    const longest = words.lengths[words.lengths.length - 1]!;
    expect(longest).toBe(999);
    expect(words.lengths).toEqual(Array.from({ length: longest }, (_, i) => i + 1));
    // Nothing is missing among the lengths that remain.
    expect(words.count(1)).toBe(26);
    expect(words.count(3)).toBe(26 ** 3 + 26 ** 2);
    expect(words.count(5)).toBe(26 ** 5 + 3 * 26 ** 4 + 26 ** 3);
    expect(words.count(longest + 1)).toBe(0);
    const rng = createRng('fallback');
    const whole = new RegExp(pattern);
    for (let i = 0; i < 200; i++) expect(whole.test(words.sample(rng))).toBe(true);

    // The shorter range still starts at minLength, and is not tried when it lies below it.
    const longer = compileLanguage(pattern, { minLength: 40 });
    expect(longer.lengths[0]).toBe(40);
    expect(longer.lengths[longer.lengths.length - 1]).toBe(longest);
    expect(() => compileLanguage(pattern, { minLength: 2000 })).toThrow(UnsupportedPatternError);
    // A maxLength that needs no fallback is honoured in full.
    expect(compileLanguage(pattern, { maxLength: 12 }).lengths).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));

    const blocks = '^(?:[ab]{1,500}c){0,500}[ab]{1,500}$';
    const language = compileLanguage(blocks, { universe: universeOf('abc') });
    const expected = bruteForce(blocks, 'abc', 7);
    for (let length = 0; length <= 7; length++) {
      expect(language.count(length)).toBe(expected.filter((text) => text.length === length).length);
    }
    expected.forEach((text, index) => expect(language.at(index)).toBe(text));
  });

  it('tells a pattern with no admissible string from one whose strings are all too long', () => {
    // Up to four blocks of 100 letters: nothing reaches 450 characters.
    const none = compileLanguage('^(?:[a-z]{100}){0,4}$', { minLength: 450, lengthCap: 400 });
    expect(none.size).toBe(0);
    // Up to a hundred blocks: 500 characters would do, but that is beyond the cap.
    expect(() => compileLanguage('^(?:[a-z]{100}){0,100}$', { minLength: 450, lengthCap: 400 })).toThrow(
      UnsupportedPatternError,
    );
    expect(compileLanguage('^(?:[a-z]{100}){0,100}$', { minLength: 450, lengthCap: 500 }).lengths).toEqual([500]);
    expect(compileLanguage('^(?:[a-z]{100}){0,100}$', { minLength: 450, maxLength: 480 }).size).toBe(0);
    expect(() => compileLanguage('^[a-z]{0,20000}$', { minLength: 4500 })).toThrow(UnsupportedPatternError);
    expect(compileLanguage('^[a-z]{0,20000}$', { minLength: 4090 }).lengths).toEqual([
      4090, 4091, 4092, 4093, 4094, 4095, 4096,
    ]);
    // A repetition that strings within the cap can exhaust is not mistaken for an endless one.
    expect(compileLanguage('^(?:a{0,3}^)?b{0,2}$', { minLength: 3, lengthCap: 5 }).size).toBe(0);
    expect(compileLanguage('^a{0,3}b{0,2}$', { minLength: 6, lengthCap: 5 }).size).toBe(0);
    expect(() => compileLanguage('^a{0,4}b{0,2}$', { minLength: 6, lengthCap: 5 })).toThrow(UnsupportedPatternError);
    expect(() => compileLanguage('^a{0,9}b{0,2}$', { minLength: 6, lengthCap: 5 })).toThrow(UnsupportedPatternError);
  });

  it('returns an empty language when the bounds exclude every match', () => {
    const empties: Array<[string, LanguageOptions?]> = [
      ['a^b'],
      ['$a'],
      ['[]'],
      ['a[]b'],
      ['\\ud800'],
      ['^\\p{Script=Greek}+$'],
      ['^[0-9]{2}$', { minLength: 3 }],
      ['^[0-9]{4}$', { maxLength: 3 }],
      ['^[0-9]+$', { minLength: 5, maxLength: 4 }],
      ['^(?:ab)+$', { minLength: 3, maxLength: 3 }],
      ['^a{3}$', { minLength: 5000 }],
      ['^a+$', { minLength: 30, maxLength: 20, lengthCap: 10 }],
    ];
    const rng = createRng(1);
    for (const [pattern, options] of empties) {
      const language = compileLanguage(pattern, options);
      expect(language.size, pattern).toBe(0);
      expect(language.exactSize).toBe(true);
      expect(language.lengths).toEqual([]);
      expect(language.alphabet).toEqual([]);
      expect(language.count(0)).toBe(0);
      expect(language.count(3)).toBe(0);
      expect(() => language.sample(rng)).toThrow(/admits no string/);
      expect(() => language.sampleLength(3, rng)).toThrow(RangeError);
      expect(() => language.at(0)).toThrow(RangeError);
    }
  });

  it('validates options', () => {
    for (const options of [
      { minLength: -1 },
      { maxLength: 1.5 },
      { slack: -1 },
      { lengthCap: Number.NaN },
      { universe: [[5, 2]] },
      { universe: [[0, 0x110000]] },
      { universe: [[1.5, 3]] },
    ] as LanguageOptions[]) {
      expect(() => compileLanguage('a', options)).toThrow(RangeError);
    }
  });
});

describe('compileLanguage: alphabet', () => {
  const letters = (language: StringLanguage): string =>
    language.alphabet
      .flatMap(([lo, hi]) => Array.from({ length: hi - lo + 1 }, (_, i) => String.fromCodePoint(lo + i)))
      .join('');

  it('reports the characters that occur in members', () => {
    expect(compileLanguage('^[0-9]+$').alphabet).toEqual([[48, 57]]);
    expect(compileLanguage('^P[0-9]{4}$').alphabet).toEqual([
      [48, 57],
      [80, 80],
    ]);
    expect(letters(compileLanguage('^(yes|no)$'))).toBe('enosy');
    expect(letters(compileLanguage('^0*(?:[1-9]|[12][0-9]|30)$'))).toBe('0123456789');
    expect(letters(compileLanguage('^-?[0-9]+(\\.[0-9]+)?$'))).toBe('-.0123456789');
  });

  it('only counts characters of members within the length bounds', () => {
    expect(letters(compileLanguage('^[0-9]{1,3}(abc)?$', { maxLength: 3 }))).toBe('0123456789');
    expect(letters(compileLanguage('^[0-9]{1,3}(abc)?$'))).toBe('0123456789abc');
    expect(letters(compileLanguage('^(?:x|yy|zzz)$', { minLength: 2, maxLength: 2 }))).toBe('y');
    expect(letters(compileLanguage('^(?:x|yy|zzz)$', { minLength: 2 }))).toBe('yz');
    expect(letters(compileLanguage('^a(?:bb)*c?$', { minLength: 4, maxLength: 5 }))).toBe('abc');
    expect(letters(compileLanguage('^a(?:bb)*c?$', { minLength: 5, maxLength: 5 }))).toBe('ab');
    expect(letters(compileLanguage('^(?:a|b[0-9]{3}|c[x-z]{5})$', { maxLength: 4 }))).toBe('0123456789ab');
  });

  it('returns the same array on every access', () => {
    const language = compileLanguage('^[a-f]+$');
    expect(language.alphabet).toBe(language.alphabet);
  });
});

describe('compileLanguage: universe', () => {
  it('defaults broad constructs to printable ASCII', () => {
    const rng = createRng('ascii');
    for (const pattern of ['^.{30}$', '^[^a-z]{30}$', '^\\S{30}$', '^\\W{30}$', '^\\D{30}$']) {
      const language = compileLanguage(pattern);
      for (let i = 0; i < 50; i++) expect(/^[\x20-\x7e]{30}$/.test(language.sample(rng))).toBe(true);
    }
    expect(compileLanguage('^\\s$').at(0)).toBe(' ');
    expect(compileLanguage('^\\s$').size).toBe(1);
  });

  it('accepts a wider universe', () => {
    const greek = compileLanguage('^\\p{Script=Greek}{3}$', { universe: [[0x370, 0x3ff]] });
    const rng = createRng('greek');
    for (let i = 0; i < 100; i++) expect(/^\p{Script=Greek}{3}$/u.test(greek.sample(rng))).toBe(true);
    const latin1 = compileLanguage('^[^\\x00-\\x9f]$', { universe: [[0, 0xff]] });
    expect(latin1.size).toBe(0x60);
    expect(latin1.at(0)).toBe(' ');
    expect(compileLanguage('^.$', { universe: [[0x1f600, 0x1f64f], [0x41, 0x42]] }).size).toBe(82);
    expect(compileLanguage('^.$', { universe: [[0xd700, 0xe000]] }).size).toBe(0x100 + 1);
  });

  it('keeps explicitly written characters whatever the universe', () => {
    const language = compileLanguage('^[à-ÿ]{2}$');
    expect(language.size).toBe(32 * 32);
    expect(compileLanguage('^a\\tb$').at(0)).toBe('a\tb');
    expect(compileLanguage('^café$', { universe: [[0x30, 0x39]] }).at(0)).toBe('café');
  });
});

describe('compileLanguage: errors', () => {
  it('throws PatternSyntaxError for malformed patterns', () => {
    for (const pattern of ['(', ')', '[a', 'a**', '*a', 'a{2,1}', '[z-a]', '\\', '\\q', '(?<n', '^*', '\\x1', '\\u{110000}']) {
      expect(() => compileLanguage(pattern), pattern).toThrow(PatternSyntaxError);
    }
    try {
      compileLanguage('ab[cd');
      throw new Error('expected a syntax error');
    } catch (error) {
      expect(error).toBeInstanceOf(PatternSyntaxError);
      expect((error as PatternSyntaxError).offset).toBe(2);
      expect((error as Error).name).toBe('PatternSyntaxError');
    }
  });

  it('throws UnsupportedPatternError naming the feature', () => {
    // Forty nested repetitions: more copies than a double can count.
    const tower = Array.from({ length: 40 }).reduce<string>((body) => `(?:${body}){999999999}`, 'a');
    const cases: Array<[string, string, LanguageOptions?]> = [
      ['^(?=.*[0-9])[a-z0-9]+$', 'lookahead'],
      ['^(?!0+$)[0-9]+$', 'lookahead'],
      ['(?<=a)b', 'lookbehind'],
      ['(?<!a)b', 'lookbehind'],
      ['^(a|b)\\1$', 'backreference'],
      ['^(?<q>a)\\k<q>$', 'backreference'],
      ['\\bword\\b', 'word-boundary'],
      ['a\\Bb', 'word-boundary'],
      ['^\\p{Bogus}$', 'unicode-property'],
      ['(?i:abc)', 'modifiers'],
      ['^a{50000}$', 'too-complex'],
      ['^(?:[a-z]{100}){300}$', 'too-complex'],
      ['^(a|b)*a(a|b){20}$', 'too-complex'],
      ['^(?:a{1,70}b{1,70}){70}$', 'too-complex'],
      ['^[a-z]{4500}$', 'too-complex'],
      ['^[a-z]{3000}$', 'too-complex'],
      ['^a+$', 'too-complex', { minLength: 5000 }],
      ['^a{10}$', 'too-complex', { lengthCap: 5 }],
      ['^a{10,}$', 'too-complex', { lengthCap: 5 }],
      [tower, 'too-complex'],
      [`^(?:${tower}){0,5}$`, 'too-complex'],
      ['(?:){1000000000}', 'too-complex'],
    ];
    for (const [pattern, feature, options] of cases) {
      let error: unknown;
      try {
        compileLanguage(pattern, options);
      } catch (caught) {
        error = caught;
      }
      expect(error, pattern).toBeInstanceOf(UnsupportedPatternError);
      expect((error as UnsupportedPatternError).feature, pattern).toBe(feature);
      expect((error as UnsupportedPatternError).pattern).toBe(pattern);
      expect((error as Error).name).toBe('UnsupportedPatternError');
    }
  });

  it('stays fast when it has to give up', () => {
    const started = performance.now();
    const patterns = [
      ...['^(a|b)*a(a|b){20}$', '^a{50000}$', '^(?:(?:a|b)*c){400}$', '^(.*,){60}.*x(.*,){60}$'],
      // These fail again for every shorter range of lengths that is tried.
      ...['^(?:(?:a|b)*a(?:a|b){12}){0,300}$', '^(?:(?:a|b)*a(?:a|b){12}[xy]{0,5}){0,300}$'],
    ];
    for (const pattern of patterns) {
      try {
        compileLanguage(pattern);
      } catch (error) {
        expect(error).toBeInstanceOf(UnsupportedPatternError);
      }
    }
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('lets the table budget be raised', () => {
    // 2001 states for strings of 2000 letters: four million entries.
    expect(() => compileLanguage('^[ACGT]{2000}$')).toThrow(/maxTableEntries/);
    const language = compileLanguage('^[ACGT]{2000}$', { maxTableEntries: 1 << 23 });
    expect(language.lengths).toEqual([2000]);
    expect(/^[ACGT]{2000}$/.test(language.sample(createRng('dna')))).toBe(true);
    expect(compileLanguage('^[ACGT]{1000}$').lengths).toEqual([1000]);
    expect(compileLanguage('^[0-9]+$', { maxLength: 50, maxTableEntries: 40 }).lengths).toEqual(
      Array.from({ length: 19 }, (_, i) => i + 1),
    );
    expect(() => compileLanguage('^[0-9]{5}$', { maxTableEntries: 30 })).toThrow(UnsupportedPatternError);
    expect(() => compileLanguage('a', { maxTableEntries: -1 })).toThrow(RangeError);
  });

  it('shortens the longest length rather than build an oversized table', () => {
    const last = (language: StringLanguage): number => language.lengths[language.lengths.length - 1]!;
    // 3001 states to tell 3000 letters from 3001, so nine million table entries for every
    // length. Without the last length, one state will do.
    const language = compileLanguage('^[ab]{0,3000}$', { minLength: 5 });
    expect(language.lengths[0]).toBe(5);
    expect(last(language)).toBe(2999);
    expect(language.lengths.length).toBe(2995);
    const rng = createRng('budget');
    for (let i = 0; i < 20; i++) expect(/^[ab]{5,3000}$/.test(language.sample(rng))).toBe(true);
    expect(language.at(0)).toBe('aaaaa');
    expect(compileLanguage('^[a-z]{0,4000}$', { minLength: 3990 }).lengths).toEqual(
      Array.from({ length: 10 }, (_, i) => 3990 + i),
    );
    expect(compileLanguage('^[ACGT]{50,3000}$').lengths.length).toBe(2950);
    expect(compileLanguage('^(?:[ACGT]{700}){1,3}$').lengths).toEqual([700, 1400]);

    // Here the automaton only shrinks for strings under 80 characters: better to keep it
    // and give up the rows that do not fit.
    const lines = compileLanguage('^(?:[a-z]{1,30} ){0,40}[a-z]{1,30}$');
    expect(last(lines)).toBeGreaterThan(500);
    expect(last(lines)).toBeLessThan(1270);
    expect(lines.lengths.length).toBe(last(lines));
  });
});
