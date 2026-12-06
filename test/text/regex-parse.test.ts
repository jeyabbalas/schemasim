import { describe, expect, it } from 'vitest';
import { PatternSyntaxError, UnsupportedPatternError } from '../../src/text/errors.js';
import { parsePattern } from '../../src/text/regex-parse.js';
import type { RegexNode } from '../../src/text/regex-parse.js';
import type { CharSet } from '../../src/text/charset.js';

const ASCII: CharSet = [[0x20, 0x7e]];
const parse = (pattern: string, universe: CharSet = ASCII): RegexNode => parsePattern(pattern, universe);
const set = (pattern: string, universe: CharSet = ASCII): CharSet => {
  const node = parse(pattern, universe);
  if (node.type !== 'chars') throw new Error(`expected a single character set, got ${node.type}`);
  return node.set;
};
const cp = (ch: string): number => ch.codePointAt(0)!;
const one = (ch: string): CharSet => [[cp(ch), cp(ch)]];

describe('parsePattern: structure', () => {
  it('parses literals, concatenation, alternation and groups', () => {
    expect(parse('')).toEqual({ type: 'empty' });
    expect(parse('a')).toEqual({ type: 'chars', set: one('a') });
    expect(parse('ab')).toEqual({ type: 'concat', parts: [parse('a'), parse('b')] });
    expect(parse('a|b|')).toEqual({ type: 'alt', options: [parse('a'), parse('b'), { type: 'empty' }] });
    expect(parse('(a)')).toEqual(parse('a'));
    expect(parse('(?:a)')).toEqual(parse('a'));
    expect(parse('(?<name>a)')).toEqual(parse('a'));
    expect(parse('()')).toEqual({ type: 'empty' });
    expect(parse('a(b|c)')).toEqual({
      type: 'concat',
      parts: [parse('a'), { type: 'alt', options: [parse('b'), parse('c')] }],
    });
  });

  it('parses anchors', () => {
    expect(parse('^a$')).toEqual({ type: 'concat', parts: [{ type: 'start' }, parse('a'), { type: 'end' }] });
  });

  it('parses quantifiers, greedy and lazy alike', () => {
    const a = parse('a');
    expect(parse('a*')).toEqual({ type: 'repeat', body: a, min: 0, max: Infinity });
    expect(parse('a+')).toEqual({ type: 'repeat', body: a, min: 1, max: Infinity });
    expect(parse('a?')).toEqual({ type: 'repeat', body: a, min: 0, max: 1 });
    expect(parse('a{3}')).toEqual({ type: 'repeat', body: a, min: 3, max: 3 });
    expect(parse('a{2,}')).toEqual({ type: 'repeat', body: a, min: 2, max: Infinity });
    expect(parse('a{2,5}')).toEqual({ type: 'repeat', body: a, min: 2, max: 5 });
    for (const lazy of ['a*?', 'a+?', 'a??', 'a{2,5}?']) expect(parse(lazy)).toEqual(parse(lazy.slice(0, -1)));
    expect(parse('a{1}')).toEqual(a);
    expect(parse('a{0}')).toEqual({ type: 'empty' });
    expect(parse('a{0,0}b')).toEqual(parse('b'));
  });

  it('reads legacy stray braces and brackets as literals', () => {
    expect(parse('a{')).toEqual({ type: 'concat', parts: [parse('a'), { type: 'chars', set: one('{') }] });
    expect(parse('{,5}')).toEqual({
      type: 'concat',
      parts: ['{', ',', '5', '}'].map((ch) => ({ type: 'chars', set: one(ch) })),
    });
    expect(parse('}')).toEqual({ type: 'chars', set: one('}') });
    expect(parse(']')).toEqual({ type: 'chars', set: one(']') });
  });
});

describe('parsePattern: character sets', () => {
  it('parses classes with ranges, literals and negation', () => {
    expect(set('[abc]')).toEqual([[cp('a'), cp('c')]]);
    expect(set('[a-cx-z0]')).toEqual([
      [cp('0'), cp('0')],
      [cp('a'), cp('c')],
      [cp('x'), cp('z')],
    ]);
    expect(set('[-a]')).toEqual([[cp('-'), cp('-')], one('a')[0]]);
    expect(set('[a-]')).toEqual([[cp('-'), cp('-')], one('a')[0]]);
    expect(set('[+--]')).toEqual([[cp('+'), cp('-')]]);
    expect(set('[\\--a]')).toEqual([[cp('-'), cp('a')]]);
    expect(set('[.^$*+?()[{}|]')).toEqual(
      [...'.^$*+?()[{}|'].map(cp).sort((a, b) => a - b).reduce<[number, number][]>((acc, c) => {
        const last = acc[acc.length - 1];
        if (last && last[1] + 1 === c) last[1] = c;
        else acc.push([c, c]);
        return acc;
      }, []),
    );
    expect(set('[^a]')).toEqual([
      [0x20, cp('a') - 1],
      [cp('a') + 1, 0x7e],
    ]);
    expect(set('[]')).toEqual([]);
    expect(set('[^]')).toEqual(ASCII);
  });

  it('limits broad constructs to the universe', () => {
    expect(set('.')).toEqual(ASCII);
    expect(set('\\d')).toEqual([[0x30, 0x39]]);
    expect(set('\\s')).toEqual([[0x20, 0x20]]);
    expect(set('\\S')).toEqual([[0x21, 0x7e]]);
    expect(set('\\w')).toEqual([
      [0x30, 0x39],
      [0x41, 0x5a],
      [0x5f, 0x5f],
      [0x61, 0x7a],
    ]);
    expect(set('\\D')).toEqual([
      [0x20, 0x2f],
      [0x3a, 0x7e],
    ]);
    expect(set('[^\\S]')).toEqual([[0x20, 0x20]]);
    expect(set('[^\\d\\D]')).toEqual([]);
    expect(set('[\\d_]')).toEqual([
      [0x30, 0x39],
      [0x5f, 0x5f],
    ]);
    // A different universe changes what the broad constructs mean.
    expect(set('.', [[0x61, 0x63]])).toEqual([[0x61, 0x63]]);
    expect(set('[^a]', [[0x61, 0x63]])).toEqual([[0x62, 0x63]]);
    expect(set('\\s', [[0x61, 0x63]])).toEqual([]);
    expect(set('.', [[0x00, 0x7f]])).toEqual([
      [0x00, 0x09],
      [0x0b, 0x0c],
      [0x0e, 0x7f],
    ]);
  });

  it('keeps explicitly written characters outside the universe', () => {
    expect(set('é')).toEqual(one('é'));
    expect(set('[à-ÿ]')).toEqual([[0xe0, 0xff]]);
    expect(set('\\t')).toEqual([[9, 9]]);
    expect(set('[\\t\\n ]')).toEqual([
      [9, 10],
      [0x20, 0x20],
    ]);
    expect(set('😀')).toEqual([[0x1f600, 0x1f600]]);
    expect(set('[😀-😃]')).toEqual([[0x1f600, 0x1f603]]);
  });

  it('never generates surrogates', () => {
    expect(set('\\ud800')).toEqual([]);
    expect(set('[\\u0000-\\uffff]')).toEqual([
      [0, 0xd7ff],
      [0xe000, 0xffff],
    ]);
  });

  it('treats a dash next to a class escape as a literal', () => {
    expect(set('[\\d-z]')).toEqual([[cp('-'), cp('-')], [0x30, 0x39], one('z')[0]]);
    expect(set('[a-\\d]')).toEqual([[cp('-'), cp('-')], [0x30, 0x39], one('a')[0]]);
  });

  it('resolves Unicode property escapes inside the universe', () => {
    expect(set('\\p{Lu}')).toEqual([[0x41, 0x5a]]);
    expect(set('\\p{L}')).toEqual([
      [0x41, 0x5a],
      [0x61, 0x7a],
    ]);
    expect(set('\\p{Nd}')).toEqual([[0x30, 0x39]]);
    expect(set('\\p{N}')).toEqual([[0x30, 0x39]]);
    expect(set('\\P{L}')).toEqual([
      [0x20, 0x40],
      [0x5b, 0x60],
      [0x7b, 0x7e],
    ]);
    expect(set('[^\\p{L}\\d]')).toEqual([
      [0x20, 0x2f],
      [0x3a, 0x40],
      [0x5b, 0x60],
      [0x7b, 0x7e],
    ]);
    expect(set('[\\p{Lu}_]')).toEqual([
      [0x41, 0x5a],
      [0x5f, 0x5f],
    ]);
    expect(set('\\p{Script=Greek}')).toEqual([]);
    const greek = set('\\p{Script=Greek}', [[0x370, 0x3ff]]);
    expect(greek.length).toBeGreaterThan(0);
    const probe = /^\p{Script=Greek}$/u;
    for (let c = 0x370; c <= 0x3ff; c++) {
      expect(greek.some(([lo, hi]) => c >= lo && c <= hi)).toBe(probe.test(String.fromCodePoint(c)));
    }
  });
});

describe('parsePattern: escapes', () => {
  it('parses character escapes', () => {
    const cases: Array<[string, number]> = [
      ['\\t', 9],
      ['\\n', 10],
      ['\\v', 11],
      ['\\f', 12],
      ['\\r', 13],
      ['\\0', 0],
      ['\\x41', 0x41],
      ['\\u0041', 0x41],
      ['\\u{41}', 0x41],
      ['\\u{1F600}', 0x1f600],
      ['\\ud83d\\ude00', 0x1f600],
      ['\\cJ', 10],
      ['\\cj', 10],
      ['\\.', cp('.')],
      ['\\\\', cp('\\')],
      ['\\/', cp('/')],
      ['\\-', cp('-')],
      ['\\$', cp('$')],
      ['\\(', cp('(')],
      ['\\:', cp(':')],
      ['\\ ', cp(' ')],
    ];
    for (const [pattern, code] of cases) expect(set(pattern), pattern).toEqual([[code, code]]);
    expect(set('[\\b]')).toEqual([[8, 8]]);
    expect(set('[\\]]')).toEqual(one(']'));
    expect(set('[\\x41-\\x43]')).toEqual([[0x41, 0x43]]);
  });

  it('agrees with the RegExp engine on single-character escapes', () => {
    for (const pattern of ['\\x7e', '\\u00e9', '\\u{e9}', '\\cA', '\\^', '\\|', '\\?', '\\*', '\\+', '\\[', '\\{']) {
      const [[lo, hi]] = set(pattern) as [[number, number]];
      expect(lo).toBe(hi);
      expect(new RegExp(`^${pattern}$`, 'u').test(String.fromCodePoint(lo)), pattern).toBe(true);
    }
  });
});

describe('parsePattern: errors', () => {
  it('reports syntax errors with an offset', () => {
    const cases: Array<[string, number]> = [
      ['(', 0],
      ['a(b', 1],
      [')', 0],
      ['ab)', 2],
      ['[a', 0],
      ['a[bc', 1],
      ['*a', 0],
      ['+', 0],
      ['?', 0],
      ['a**', 2],
      ['a{1}{2}', 4],
      ['a+*', 2],
      ['a+??', 3],
      ['^*', 1],
      ['$+', 1],
      ['{2}', 0],
      ['a|*', 2],
      ['a{2,1}', 1],
      ['[z-a]', 2],
      ['\\', 0],
      ['a\\', 1],
      ['\\q', 0],
      ['\\e', 0],
      ['\\x1', 0],
      ['\\xg0', 0],
      ['\\u12', 0],
      ['\\u{}', 0],
      ['\\u{110000}', 0],
      ['\\u{12', 0],
      ['\\c1', 0],
      ['\\01', 0],
      ['\\k', 0],
      ['[\\B]', 1],
      ['[\\1]', 1],
      ['(?<n', 3],
      ['(?<>a)', 3],
      ['(?a)', 0],
      ['(?', 0],
      ['\\p', 0],
      ['\\p{', 0],
      ['\\p{L', 0],
      ['\\p{L u}', 0],
      ['😀(', 2],
    ];
    for (const [pattern, offset] of cases) {
      let error: unknown;
      try {
        parse(pattern);
      } catch (caught) {
        error = caught;
      }
      expect(error, pattern).toBeInstanceOf(PatternSyntaxError);
      expect((error as PatternSyntaxError).offset, pattern).toBe(offset);
      expect((error as PatternSyntaxError).pattern).toBe(pattern);
      expect((error as PatternSyntaxError).message).toContain(pattern);
    }
  });

  it('reports unsupported features', () => {
    const cases: Array<[string, string]> = [
      ['(?=a)b', 'lookahead'],
      ['a(?!b)', 'lookahead'],
      ['(?<=a)b', 'lookbehind'],
      ['(?<!a)b', 'lookbehind'],
      ['(a)\\1', 'backreference'],
      ['(?<n>a)\\k<n>', 'backreference'],
      ['\\bfoo\\b', 'word-boundary'],
      ['\\Bfoo', 'word-boundary'],
      ['\\p{NotAProperty}', 'unicode-property'],
      ['[\\p{Script=Nowhere}]', 'unicode-property'],
      ['(?i:a)', 'modifiers'],
      ['(?-i:a)', 'modifiers'],
      ['('.repeat(300) + 'a' + ')'.repeat(300), 'too-complex'],
    ];
    for (const [pattern, feature] of cases) {
      let error: unknown;
      try {
        parse(pattern);
      } catch (caught) {
        error = caught;
      }
      expect(error, pattern).toBeInstanceOf(UnsupportedPatternError);
      expect((error as UnsupportedPatternError).feature, pattern).toBe(feature);
    }
  });
});
