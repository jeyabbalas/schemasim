/**
 * Parser for the regular-expression dialect of JSON Schema `pattern` keywords: ECMAScript
 * syntax as accepted with the `u` flag, read one code point at a time.
 *
 * The parser produces a small tree that describes a *generation* language, not a matcher:
 *
 * - Characters and ranges written out in the pattern are kept exactly as written.
 * - "Broad" constructs — `.`, the class escapes `\d \D \w \W \s \S`, `\p{..}` / `\P{..}` and
 *   negated classes — are intersected with a caller-supplied universe of code points
 *   (printable ASCII by default), so `.` never produces a control character and `\s` only
 *   produces a space.
 * - UTF-16 surrogates are never produced.
 *
 * The result is therefore a subset of what the real expression matches, which is all a
 * generator needs.
 *
 * Leniency: a handful of constructs that the `u` flag rejects but legacy (Annex B) syntax
 * accepts are read with their legacy meaning — a `{` that does not start a quantifier, a
 * lone `}` or `]`, identity escapes of punctuation such as `\-` or `\:`, and a `-` between a
 * class escape and another class member. Everything else that is malformed raises
 * {@link PatternSyntaxError}.
 */

import type { CharSet, CodeRange } from './charset.js';
import { MAX_CODE_POINT, intersect, normalize, subtract, union, withoutSurrogates } from './charset.js';
import { PatternSyntaxError, UnsupportedPatternError } from './errors.js';
import type { UnsupportedFeature } from './errors.js';

/** A node of the parsed expression. */
export type RegexNode =
  /** Matches the empty string. */
  | { readonly type: 'empty' }
  /** Matches one code point from the set (an empty set matches nothing). */
  | { readonly type: 'chars'; readonly set: CharSet }
  | { readonly type: 'concat'; readonly parts: readonly RegexNode[] }
  | { readonly type: 'alt'; readonly options: readonly RegexNode[] }
  /** `max` is `Infinity` for an unbounded quantifier. */
  | { readonly type: 'repeat'; readonly body: RegexNode; readonly min: number; readonly max: number }
  /** `^`: holds only before the first character. */
  | { readonly type: 'start' }
  /** `$`: holds only after the last character. */
  | { readonly type: 'end' };

const EMPTY: RegexNode = { type: 'empty' };
const START: RegexNode = { type: 'start' };
const END: RegexNode = { type: 'end' };

const DIGITS: CharSet = [[0x30, 0x39]];
const WORD: CharSet = [
  [0x30, 0x39],
  [0x41, 0x5a],
  [0x5f, 0x5f],
  [0x61, 0x7a],
];
/** ECMAScript WhiteSpace and LineTerminator code points (`\s`). */
const WHITESPACE: CharSet = normalize([
  [0x09, 0x0d],
  [0x20, 0x20],
  [0xa0, 0xa0],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
  [0xfeff, 0xfeff],
]);
/** Code points that `.` does not match. */
const LINE_TERMINATORS: CharSet = [
  [0x0a, 0x0a],
  [0x0d, 0x0d],
  [0x2028, 0x2029],
];

/** Groups nested deeper than this are refused rather than risking a stack overflow. */
const MAX_GROUP_DEPTH = 200;
/**
 * Quantifier bounds are clamped here, which keeps them exact integers. No string that long
 * is ever generated, so a larger bound would mean the same.
 */
const MAX_BOUND = 1e9;

const DASH = 0x2d;

function hexValue(ch: string | undefined): number {
  if (ch === undefined || ch.length !== 1) return -1;
  const c = ch.charCodeAt(0);
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  return -1;
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch.length === 1 && ch >= '0' && ch <= '9';
}

function isAsciiLetter(ch: string | undefined): boolean {
  return ch !== undefined && ch.length === 1 && ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z'));
}

class Parser {
  /** The pattern, one entry per code point. */
  private readonly chars: string[];
  /** UTF-16 offset of each entry of `chars`, plus one entry for the end of the pattern. */
  private readonly offsets: number[] = [];
  private pos = 0;
  private depth = 0;
  private readonly dot: CharSet;
  private readonly properties = new Map<string, CharSet>();

  constructor(
    private readonly pattern: string,
    private readonly universe: CharSet,
  ) {
    this.chars = Array.from(pattern);
    let offset = 0;
    for (const ch of this.chars) {
      this.offsets.push(offset);
      offset += ch.length;
    }
    this.offsets.push(offset);
    this.dot = subtract(universe, LINE_TERMINATORS);
  }

  parse(): RegexNode {
    const node = this.parseDisjunction();
    if (this.pos < this.chars.length) throw this.syntax('unmatched ")"');
    return node;
  }

  private peek(ahead = 0): string | undefined {
    return this.chars[this.pos + ahead];
  }

  private syntax(reason: string, at = this.pos): PatternSyntaxError {
    return new PatternSyntaxError(this.pattern, this.offsets[Math.min(at, this.chars.length)]!, reason);
  }

  private unsupported(feature: UnsupportedFeature, reason: string): UnsupportedPatternError {
    return new UnsupportedPatternError(this.pattern, feature, reason);
  }

  private parseDisjunction(): RegexNode {
    const options = [this.parseAlternative()];
    while (this.peek() === '|') {
      this.pos++;
      options.push(this.parseAlternative());
    }
    return options.length === 1 ? options[0]! : { type: 'alt', options };
  }

  private parseAlternative(): RegexNode {
    const parts: RegexNode[] = [];
    for (let ch = this.peek(); ch !== undefined && ch !== '|' && ch !== ')'; ch = this.peek()) {
      const term = this.parseTerm();
      if (term.type !== 'empty') parts.push(term);
    }
    if (parts.length === 0) return EMPTY;
    return parts.length === 1 ? parts[0]! : { type: 'concat', parts };
  }

  private parseTerm(): RegexNode {
    const ch = this.peek();
    if (ch === '^' || ch === '$') {
      this.pos++;
      if (this.startsQuantifier()) throw this.syntax('nothing to repeat');
      return ch === '^' ? START : END;
    }
    if (this.startsQuantifier()) throw this.syntax('nothing to repeat');
    return this.parseQuantifier(this.parseAtom());
  }

  /** Whether a quantifier begins at the current position (a stray `{` does not count). */
  private startsQuantifier(): boolean {
    const ch = this.peek();
    return ch === '*' || ch === '+' || ch === '?' || (ch === '{' && this.readBounds(false) !== undefined);
  }

  private parseAtom(): RegexNode {
    const ch = this.chars[this.pos++]!;
    switch (ch) {
      case '.':
        return { type: 'chars', set: this.dot };
      case '(':
        return this.parseGroup();
      case '[':
        return { type: 'chars', set: this.parseClass() };
      case '\\':
        return this.parseEscape();
      default:
        return this.literal(ch.codePointAt(0)!);
    }
  }

  private literal(codePoint: number): RegexNode {
    return { type: 'chars', set: withoutSurrogates([[codePoint, codePoint]]) };
  }

  private parseQuantifier(atom: RegexNode): RegexNode {
    let min: number;
    let max: number;
    const ch = this.peek();
    if (ch === '*' || ch === '+' || ch === '?') {
      this.pos++;
      min = ch === '+' ? 1 : 0;
      max = ch === '?' ? 1 : Infinity;
    } else if (ch === '{') {
      const bounds = this.readBounds(true);
      if (bounds === undefined) return atom;
      [min, max] = bounds;
    } else {
      return atom;
    }
    // A lazy quantifier matches the same strings as its greedy twin.
    if (this.peek() === '?') this.pos++;
    if (this.startsQuantifier()) throw this.syntax('nothing to repeat');
    if (max === 0) return EMPTY;
    if (min === 1 && max === 1) return atom;
    return { type: 'repeat', body: atom, min, max };
  }

  /**
   * Read `{n}`, `{n,}` or `{n,m}` at the current position. Returns undefined, without
   * moving, when the text is not a quantifier (the `{` is then an ordinary character).
   */
  private readBounds(consume: boolean): [number, number] | undefined {
    let i = this.pos + 1;
    const readNumber = (): number | undefined => {
      if (!isDigit(this.chars[i])) return undefined;
      let value = 0;
      for (; isDigit(this.chars[i]); i++) value = Math.min(value * 10 + Number(this.chars[i]), MAX_BOUND);
      return value;
    };
    const min = readNumber();
    if (min === undefined) return undefined;
    let max: number | undefined = min;
    if (this.chars[i] === ',') {
      i++;
      max = this.chars[i] === '}' ? Infinity : readNumber();
      if (max === undefined) return undefined;
    }
    if (this.chars[i] !== '}') return undefined;
    if (max < min) throw this.syntax('numbers out of order in {} quantifier');
    if (consume) this.pos = i + 1;
    return [min, max];
  }

  /** Parse the remainder of a group; the opening parenthesis has been consumed. */
  private parseGroup(): RegexNode {
    const open = this.pos - 1;
    if (this.peek() === '?') {
      const next = this.peek(1);
      if (next === ':') {
        this.pos += 2;
      } else if (next === '=' || next === '!') {
        throw this.unsupported('lookahead', 'lookahead assertions are not supported');
      } else if (next === '<' && (this.peek(2) === '=' || this.peek(2) === '!')) {
        throw this.unsupported('lookbehind', 'lookbehind assertions are not supported');
      } else if (next === '<') {
        this.pos += 2;
        const nameStart = this.pos;
        while (this.peek() !== undefined && this.peek() !== '>') this.pos++;
        if (this.peek() !== '>' || this.pos === nameStart) throw this.syntax('invalid capture group name', nameStart);
        this.pos++;
      } else {
        let i = this.pos + 1;
        while (isAsciiLetter(this.chars[i]) || this.chars[i] === '-') i++;
        if (i > this.pos + 1 && this.chars[i] === ':') {
          throw this.unsupported('modifiers', 'inline modifiers such as (?i:...) are not supported');
        }
        throw this.syntax('invalid group', open);
      }
    }
    if (++this.depth > MAX_GROUP_DEPTH) {
      throw this.unsupported('too-complex', `groups are nested more than ${MAX_GROUP_DEPTH} deep`);
    }
    const node = this.parseDisjunction();
    this.depth--;
    if (this.peek() !== ')') throw this.syntax('unterminated group', open);
    this.pos++;
    return node;
  }

  /** Parse an escape outside a character class; the backslash has been consumed. */
  private parseEscape(): RegexNode {
    const ch = this.peek();
    const escaped = ch === undefined ? undefined : this.classEscape(ch);
    if (escaped !== undefined) return { type: 'chars', set: escaped };
    if (ch === 'b' || ch === 'B') {
      throw this.unsupported('word-boundary', 'word-boundary assertions (\\b, \\B) are not supported');
    }
    if (ch === 'k' && this.peek(1) === '<') {
      throw this.unsupported('backreference', 'backreferences are not supported');
    }
    if (ch !== undefined && ch >= '1' && ch <= '9') {
      throw this.unsupported('backreference', 'backreferences are not supported');
    }
    return this.literal(this.parseCharacterEscape());
  }

  /**
   * If `letter` starts a class escape (`\d`, `\W`, `\p{..}`, ...), consume it and return the
   * set it generates; otherwise return undefined without moving.
   */
  private classEscape(letter: string): CharSet | undefined {
    switch (letter) {
      case 'd':
      case 'D':
        this.pos++;
        return this.broad(DIGITS, letter === 'D');
      case 'w':
      case 'W':
        this.pos++;
        return this.broad(WORD, letter === 'W');
      case 's':
      case 'S':
        this.pos++;
        return this.broad(WHITESPACE, letter === 'S');
      case 'p':
      case 'P':
        this.pos++;
        return this.parseProperty(letter === 'P');
      default:
        return undefined;
    }
  }

  /** A broad set (or its complement), limited to the generation universe. */
  private broad(set: CharSet, negated: boolean): CharSet {
    return negated ? subtract(this.universe, set) : intersect(set, this.universe);
  }

  /**
   * Parse the `{Name}` or `{Name=Value}` of a Unicode property escape. The members are found
   * by asking the host's own `RegExp` about every code point of the universe, so any
   * property the JavaScript engine knows is available without shipping Unicode tables.
   */
  private parseProperty(negated: boolean): CharSet {
    const at = this.pos - 2;
    if (this.peek() !== '{') throw this.syntax('invalid property name', at);
    let i = this.pos + 1;
    while (this.chars[i] !== undefined && this.chars[i] !== '}') i++;
    const body = this.chars.slice(this.pos + 1, i).join('');
    if (this.chars[i] !== '}' || !/^[A-Za-z0-9_]+(?:=[A-Za-z0-9_]+)?$/.test(body)) {
      throw this.syntax('invalid property name', at);
    }
    this.pos = i + 1;
    let members = this.properties.get(body);
    if (members === undefined) {
      let probe: RegExp;
      try {
        probe = new RegExp(`^\\p{${body}}$`, 'u');
      } catch {
        throw this.unsupported('unicode-property', `Unicode property \\p{${body}} is not known to this JavaScript engine`);
      }
      const ranges: CodeRange[] = [];
      for (const [lo, hi] of this.universe) {
        for (let cp = lo; cp <= hi; cp++) {
          if (probe.test(String.fromCodePoint(cp))) ranges.push([cp, cp]);
        }
      }
      members = normalize(ranges);
      this.properties.set(body, members);
    }
    return negated ? subtract(this.universe, members) : members;
  }

  /**
   * Parse an escape that denotes a single code point; the backslash has been consumed and
   * the current position is the character after it.
   */
  private parseCharacterEscape(): number {
    const at = this.pos - 1;
    const ch = this.chars[this.pos++];
    switch (ch) {
      case undefined:
        throw this.syntax('\\ at end of pattern', at);
      case 't':
        return 0x09;
      case 'n':
        return 0x0a;
      case 'v':
        return 0x0b;
      case 'f':
        return 0x0c;
      case 'r':
        return 0x0d;
      case '0':
        if (isDigit(this.peek())) throw this.syntax('invalid decimal escape', at);
        return 0;
      case 'c': {
        const letter = this.chars[this.pos++];
        if (!isAsciiLetter(letter)) throw this.syntax('invalid control escape', at);
        return letter!.charCodeAt(0) % 32;
      }
      case 'x': {
        const value = this.readHex(2);
        if (value === undefined) throw this.syntax('invalid hexadecimal escape', at);
        return value;
      }
      case 'u':
        return this.parseUnicodeEscape(at);
      default:
        // Letters and digits without a meaning are errors under the `u` flag; punctuation
        // escapes itself.
        if (isAsciiLetter(ch) || isDigit(ch)) throw this.syntax(`invalid escape \\${ch}`, at);
        return ch.codePointAt(0)!;
    }
  }

  /** Parse `XXXX`, a surrogate pair `XXXX\uXXXX`, or `{X...}` after `\u`. */
  private parseUnicodeEscape(at: number): number {
    if (this.peek() === '{') {
      let i = this.pos + 1;
      let value = 0;
      for (let digit = hexValue(this.chars[i]); digit >= 0; digit = hexValue(this.chars[++i])) {
        value = value * 16 + digit;
        if (value > MAX_CODE_POINT) throw this.syntax('Unicode escape out of range', at);
      }
      if (i === this.pos + 1 || this.chars[i] !== '}') throw this.syntax('invalid Unicode escape', at);
      this.pos = i + 1;
      return value;
    }
    const lead = this.readHex(4);
    if (lead === undefined) throw this.syntax('invalid Unicode escape', at);
    if (lead >= 0xd800 && lead <= 0xdbff && this.peek() === '\\' && this.peek(1) === 'u') {
      const rewind = this.pos;
      this.pos += 2;
      const trail = this.readHex(4);
      if (trail !== undefined && trail >= 0xdc00 && trail <= 0xdfff) {
        return 0x10000 + (lead - 0xd800) * 0x400 + (trail - 0xdc00);
      }
      this.pos = rewind;
    }
    return lead;
  }

  private readHex(digits: number): number | undefined {
    let value = 0;
    for (let i = 0; i < digits; i++) {
      const digit = hexValue(this.chars[this.pos + i]);
      if (digit < 0) return undefined;
      value = value * 16 + digit;
    }
    this.pos += digits;
    return value;
  }

  /** Parse the remainder of a character class; the opening bracket has been consumed. */
  private parseClass(): CharSet {
    const open = this.pos - 1;
    const negated = this.peek() === '^';
    if (negated) this.pos++;
    const explicit: CodeRange[] = [];
    let broad: CharSet = [];
    const add = (member: number | CharSet): void => {
      if (typeof member === 'number') explicit.push([member, member]);
      else broad = union(broad, member);
    };
    for (;;) {
      if (this.peek() === undefined) throw this.syntax('unterminated character class', open);
      if (this.peek() === ']') {
        this.pos++;
        break;
      }
      const first = this.parseClassMember();
      if (this.peek() !== '-' || this.peek(1) === undefined || this.peek(1) === ']') {
        add(first);
        continue;
      }
      const dashAt = this.pos++;
      const second = this.parseClassMember();
      if (typeof first === 'number' && typeof second === 'number') {
        if (first > second) throw this.syntax('range out of order in character class', dashAt);
        explicit.push([first, second]);
      } else {
        // `[\d-x]`: with a class escape on either side the dash stands for itself.
        add(first);
        add(DASH);
        add(second);
      }
    }
    const written = normalize(explicit);
    // Broad members are already limited to the universe, so removing them from the universe
    // is the same as removing their full, unrestricted meaning.
    return negated ? subtract(subtract(this.universe, written), broad) : union(withoutSurrogates(written), broad);
  }

  /** One member of a character class: a code point, or the set of a class escape. */
  private parseClassMember(): number | CharSet {
    const ch = this.chars[this.pos++]!;
    if (ch !== '\\') return ch.codePointAt(0)!;
    const next = this.peek();
    const escaped = next === undefined ? undefined : this.classEscape(next);
    if (escaped !== undefined) return escaped;
    if (next === 'b') {
      this.pos++;
      return 0x08;
    }
    return this.parseCharacterEscape();
  }
}

/**
 * Parse `pattern` into a tree. `universe` is the normalised, surrogate-free set of code
 * points that broad constructs may generate.
 *
 * @throws PatternSyntaxError when the pattern is malformed.
 * @throws UnsupportedPatternError for lookaround, backreferences, word boundaries, inline
 *   modifiers and unknown Unicode properties.
 */
export function parsePattern(pattern: string, universe: CharSet): RegexNode {
  return new Parser(pattern, universe).parse();
}
