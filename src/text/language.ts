/**
 * The set of strings a regular expression admits, as something that can be counted,
 * sampled and enumerated.
 *
 * JSON Schema `pattern` keywords describe identifiers (`^P[0-9]{4}$`), dates, numeric text
 * and the like. A simulator needs three things from such a pattern:
 *
 * - random strings that match it;
 * - a way to turn an integer into a *distinct* matching string ("unranking"), so that
 *   unique identifiers can be handed out through a permutation of `[0, size)`;
 * - the number of strings it admits.
 *
 * All three follow from one table. The pattern is compiled to a deterministic automaton
 * (see `automaton.ts`), and for every state `q` and every number of remaining characters
 * `r` the table holds how many ways there are to finish an accepted string from `q` with
 * exactly `r` more characters. Walking the automaton while consulting the table yields
 * the string with a given rank, and a random rank yields a uniform random string.
 *
 * The language is the set of strings the pattern matches when treated as fully anchored
 * (`^(?:pattern)$`), restricted to a generation universe (see `regex-parse.ts`) and to the
 * requested lengths. JSON Schema patterns are unanchored searches, so every member is a
 * valid value; the language is a subset of everything the pattern would accept.
 */

import type { Rng } from '../rng.js';
import { buildDfa, loopLimits } from './automaton.js';
import type { Dfa } from './automaton.js';
import { MAX_CODE_POINT, normalize, withoutSurrogates } from './charset.js';
import type { CharSet, CodeRange } from './charset.js';
import { UnsupportedPatternError } from './errors.js';
import { parsePattern } from './regex-parse.js';
import type { RegexNode } from './regex-parse.js';

export { PatternSyntaxError, UnsupportedPatternError } from './errors.js';
export type { UnsupportedFeature } from './errors.js';

export interface LanguageOptions {
  /** Shortest string to produce, in code points. Default 0. */
  minLength?: number;
  /** Longest string to produce, in code points. */
  maxLength?: number;
  /**
   * Extra length allowed beyond the shortest string when the pattern admits arbitrarily
   * long strings (`*`, `+`, `{n,}`) and `maxLength` is absent. Default 8.
   */
  slack?: number;
  /** Ceiling on string length considered. Default 4096. */
  lengthCap?: number;
  /**
   * Code-point intervals that `.`, negated classes and class escapes may produce.
   * Default `[[0x20, 0x7e]]` (printable ASCII). Characters written explicitly in the
   * pattern are produced whether or not they are in the universe.
   */
  universe?: ReadonlyArray<readonly [number, number]>;
  /**
   * Upper bound on the size of the counting table, in entries of 8 bytes: the number of
   * automaton states times the number of lengths considered. When the table would be
   * larger, the longest length is lowered to fit. Default 2^20 (8 MB).
   */
  maxTableEntries?: number;
}

export interface StringLanguage {
  readonly pattern: string;
  /** Feasible lengths in code points (ascending). Empty for an empty language. */
  readonly lengths: readonly number[];
  /** Number of distinct strings of exactly `length` (saturates at `Number.MAX_SAFE_INTEGER`). */
  count(length: number): number;
  /** Number of distinct strings over all feasible lengths (saturating). */
  readonly size: number;
  /** True when `size` is exact (did not saturate). */
  readonly exactSize: boolean;
  /**
   * The index-th string in canonical order (shorter first, then by code point).
   * Requires `0 <= index < size`. Distinct indexes give distinct strings, also when the
   * counts saturate.
   */
  at(index: number): string;
  /**
   * A uniformly random string of exactly `length` (exactly uniform when `count(length)` is
   * not saturated, approximately otherwise).
   */
  sampleLength(length: number, rng: Rng): string;
  /**
   * A random member: uniform over all strings when `size <= 4096`, otherwise uniform over
   * the feasible lengths and then uniform within the chosen length.
   */
  sample(rng: Rng): string;
  /**
   * Union of the code-point intervals that occur in at least one member (sorted,
   * disjoint). Lets callers recognise, for instance, digit-only languages.
   */
  readonly alphabet: ReadonlyArray<readonly [number, number]>;
}

/** 2^53: counts below it are exact integers, counts at or above it are treated as saturated. */
const TWO_53 = 9007199254740992;
/**
 * Table entries are clamped here so that sums of products can never overflow to Infinity.
 * Beyond 2^53 the entries only serve as sampling weights, where ratios are what matters.
 */
const WEIGHT_CAP = 1e290;
/** Languages up to this size are sampled uniformly over their strings rather than by length. */
const ENUMERABLE_SIZE = 4096;
/** `String.fromCharCode.apply` is fed at most this many arguments at a time. */
const TEXT_CHUNK = 8192;

const DEFAULT_UNIVERSE: CharSet = [[0x20, 0x7e]];
const DEFAULT_SLACK = 8;
const DEFAULT_LENGTH_CAP = 4096;
const DEFAULT_TABLE_ENTRIES = 1 << 20;
/** How many lower length caps are tried when a pattern is too large to compile for the full range. */
const MAX_RETRIES = 8;

interface Bounds {
  readonly minLength: number;
  readonly maxLength: number | undefined;
  readonly slack: number;
  readonly lengthCap: number;
  readonly universe: CharSet;
  readonly maxTableEntries: number;
}

function countOption(name: string, value: number | undefined, fallback: number): number;
function countOption(name: string, value: number | undefined, fallback: undefined): number | undefined;
function countOption(name: string, value: number | undefined, fallback: number | undefined): number | undefined {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${value}`);
  }
  return value;
}

function readOptions(options: LanguageOptions): Bounds {
  let universe = DEFAULT_UNIVERSE;
  if (options.universe !== undefined) {
    for (const range of options.universe) {
      const [lo, hi] = range;
      if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 0 || hi > MAX_CODE_POINT || lo > hi) {
        throw new RangeError(`universe intervals must be [first, last] code points, got [${lo}, ${hi}]`);
      }
    }
    universe = withoutSurrogates(normalize(options.universe));
  }
  return {
    minLength: countOption('minLength', options.minLength, 0),
    maxLength: countOption('maxLength', options.maxLength, undefined),
    slack: countOption('slack', options.slack, DEFAULT_SLACK),
    lengthCap: countOption('lengthCap', options.lengthCap, DEFAULT_LENGTH_CAP),
    universe,
    maxTableEntries: countOption('maxTableEntries', options.maxTableEntries, DEFAULT_TABLE_ENTRIES),
  };
}

/**
 * Decide which lengths the counting table has to cover: from the shortest feasible length
 * that respects `minLength` to the longest one worth considering. Returns `null` when no
 * string satisfies the caller's bounds.
 *
 * Works on the set of states reachable after exactly `j` characters, so it needs no table.
 */
function planLengths(dfa: Dfa, bounds: Bounds, pattern: string): { shortest: number; longest: number } | null {
  const { stateCount, accepting, arcStart, arcNext } = dfa;
  const { minLength, maxLength, lengthCap } = bounds;
  // An automaton without a cycle has no string longer than its number of states, so it
  // can be searched completely; one with a cycle is searched up to the cap.
  const searchLimit = Math.min(maxLength ?? Infinity, dfa.cyclic ? lengthCap : stateCount - 1);
  const openEnded = dfa.unbounded && maxLength === undefined;

  // States reachable after exactly `length` characters, as a list without duplicates.
  let frontier: number[] = [0];
  const reached = new Int32Array(stateCount).fill(-1);
  let shortest = -1;
  let longest = -1;
  let exhausted = false;
  for (let length = 0; ; length++) {
    if (length >= minLength && frontier.some((q) => accepting[q] === 1)) {
      if (shortest < 0) shortest = length;
      if (length <= lengthCap) longest = length;
    }
    if (length >= searchLimit) break;
    if (shortest >= 0 && (length >= lengthCap || (openEnded && length >= shortest + bounds.slack))) break;
    const next: number[] = [];
    for (const q of frontier) {
      for (let a = arcStart[q]!; a < arcStart[q + 1]!; a++) {
        const target = arcNext[a]!;
        if (reached[target] !== length) {
          reached[target] = length;
          next.push(target);
        }
      }
    }
    if (next.length === 0) {
      exhausted = true;
      break;
    }
    frontier = next;
  }

  const beyondCap = (): UnsupportedPatternError =>
    new UnsupportedPatternError(
      pattern,
      'too-complex',
      `its shortest admissible string is longer than the length cap of ${lengthCap} characters`,
    );
  // Beyond the cap the automaton may no longer be exact, but it still vouches for the
  // existence of a longer match (see `buildDfa`), which is all the two checks below need.
  if (shortest < 0) {
    // Nothing found. That is a genuinely empty language unless the search was cut short by
    // the cap while longer strings were still possible.
    const cutByCap = dfa.cyclic && !exhausted && (maxLength === undefined || maxLength > lengthCap);
    if (cutByCap) throw beyondCap();
    return null;
  }
  if (shortest > lengthCap) throw beyondCap();
  return { shortest, longest };
}

/**
 * The counting table: entry `r * stateCount + q` is the number of ways to complete an
 * accepted string from state `q` with exactly `r` more characters.
 *
 * Entries below 2^53 are exact. Larger entries are floating-point approximations, clamped
 * at {@link WEIGHT_CAP}; an entry is at least 2^53 exactly when the true count is.
 */
function buildTable(dfa: Dfa, maxLength: number): Float64Array {
  const { stateCount, accepting, arcStart, arcLo, arcHi, arcNext } = dfa;
  const table = new Float64Array((maxLength + 1) * stateCount);
  for (let q = 0; q < stateCount; q++) table[q] = accepting[q]!;
  for (let r = 1; r <= maxLength; r++) {
    const row = r * stateCount;
    const previous = row - stateCount;
    for (let q = 0; q < stateCount; q++) {
      let total = 0;
      for (let a = arcStart[q]!; a < arcStart[q + 1]!; a++) {
        const completions = table[previous + arcNext[a]!]!;
        if (completions !== 0) total += (arcHi[a]! - arcLo[a]! + 1) * completions;
      }
      table[row + q] = total > WEIGHT_CAP ? WEIGHT_CAP : total;
    }
  }
  return table;
}

function emptyLanguageError(pattern: string): Error {
  return new Error(`Pattern /${pattern}/ admits no string within the requested length bounds`);
}

/** A language with no members: the pattern cannot match, or the length bounds exclude every match. */
class EmptyLanguage implements StringLanguage {
  readonly lengths: readonly number[] = [];
  readonly size = 0;
  readonly exactSize = true;
  readonly alphabet: CharSet = [];

  constructor(readonly pattern: string) {}

  count(): number {
    return 0;
  }

  at(index: number): string {
    throw new RangeError(`index ${index} is out of range: pattern /${this.pattern}/ admits no strings`);
  }

  sampleLength(length: number): string {
    throw new RangeError(`Pattern /${this.pattern}/ admits no string of length ${length}`);
  }

  sample(): string {
    throw emptyLanguageError(this.pattern);
  }
}

class DfaLanguage implements StringLanguage {
  readonly lengths: readonly number[];
  readonly size: number;
  readonly exactSize: boolean;
  private readonly stateCount: number;
  /** True when no arc reaches beyond the Basic Multilingual Plane. */
  private readonly bmpOnly: boolean;
  private alphabetCache: CharSet | undefined;

  constructor(
    readonly pattern: string,
    private readonly dfa: Dfa,
    private readonly table: Float64Array,
    private readonly minLength: number,
    private readonly maxLength: number,
  ) {
    this.stateCount = dfa.stateCount;
    this.bmpOnly = dfa.arcHi.every((hi) => hi <= 0xffff);
    const lengths: number[] = [];
    let size = 0;
    for (let length = minLength; length <= maxLength; length++) {
      const count = table[length * this.stateCount]!;
      if (count === 0) continue;
      lengths.push(length);
      // Both operands are exact below 2^53, and rounding cannot pull a sum back below it.
      if (size < TWO_53) size += count;
    }
    this.lengths = lengths;
    this.exactSize = size < TWO_53;
    this.size = this.exactSize ? size : Number.MAX_SAFE_INTEGER;
  }

  count(length: number): number {
    return Math.min(this.completions(length), Number.MAX_SAFE_INTEGER);
  }

  at(index: number): string {
    if (!Number.isInteger(index) || index < 0 || index >= this.size) {
      throw new RangeError(`index ${index} is out of range [0, ${this.size}) for pattern /${this.pattern}/`);
    }
    let rank = index;
    for (const length of this.lengths) {
      // A saturated count is at least 2^53, which no valid index reaches.
      const count = this.table[length * this.stateCount]!;
      if (rank < count) {
        const codes = new Array<number>(length);
        this.unrank(codes, 0, 0, length, rank);
        return this.text(codes);
      }
      rank -= count;
    }
    throw new Error(`internal error: rank ${index} not found in /${this.pattern}/`);
  }

  sampleLength(length: number, rng: Rng): string {
    if (this.completions(length) === 0) {
      throw new RangeError(`Pattern /${this.pattern}/ admits no string of length ${length}`);
    }
    const { arcStart, arcLo, arcHi, arcNext } = this.dfa;
    const table = this.table;
    const stateCount = this.stateCount;
    const codes = new Array<number>(length);
    let state = 0;
    for (let remaining = length; remaining > 0; remaining--) {
      const count = table[remaining * stateCount + state]!;
      if (count < TWO_53) {
        // Few enough completions to pick one of them exactly uniformly.
        this.unrank(codes, length - remaining, state, remaining, rng.int(count));
        break;
      }
      // Too many completions to rank: choose the next character with probability
      // proportional to the (approximate) number of completions behind it.
      const below = (remaining - 1) * stateCount;
      const first = arcStart[state]!;
      const end = arcStart[state + 1]!;
      let total = 0;
      for (let a = first; a < end; a++) total += (arcHi[a]! - arcLo[a]! + 1) * table[below + arcNext[a]!]!;
      let pick = rng.next() * total;
      let chosen = -1;
      for (let a = first; a < end; a++) {
        const weight = (arcHi[a]! - arcLo[a]! + 1) * table[below + arcNext[a]!]!;
        if (weight === 0) continue;
        chosen = a;
        if (pick < weight) break;
        pick -= weight;
      }
      codes[length - remaining] = arcLo[chosen]! + rng.int(arcHi[chosen]! - arcLo[chosen]! + 1);
      state = arcNext[chosen]!;
    }
    return this.text(codes);
  }

  sample(rng: Rng): string {
    if (this.exactSize && this.size <= ENUMERABLE_SIZE) return this.at(rng.int(this.size));
    return this.sampleLength(this.lengths[rng.int(this.lengths.length)]!, rng);
  }

  get alphabet(): CharSet {
    this.alphabetCache ??= this.computeAlphabet();
    return this.alphabetCache;
  }

  /** The raw table entry for whole strings of `length`, or 0 outside the language's lengths. */
  private completions(length: number): number {
    if (!Number.isInteger(length) || length < this.minLength || length > this.maxLength) return 0;
    return this.table[length * this.stateCount]!;
  }

  /**
   * Write into `codes[offset ..]` the `rank`-th way (in code-point order) to complete an
   * accepted string from `state` with exactly `remaining` more characters.
   *
   * `rank` must be below the number of completions and below 2^53. All arithmetic on it is
   * exact: a block that is saturated or too large to represent necessarily contains the
   * rank, so only exact blocks are ever subtracted.
   */
  private unrank(codes: number[], offset: number, state: number, remaining: number, rank: number): void {
    const { arcStart, arcLo, arcHi, arcNext } = this.dfa;
    const table = this.table;
    const stateCount = this.stateCount;
    for (let r = remaining; r > 0; r--) {
      const below = (r - 1) * stateCount;
      const end = arcStart[state + 1]!;
      let a = arcStart[state]!;
      for (; a < end; a++) {
        const next = arcNext[a]!;
        const completions = table[below + next]!;
        if (completions === 0) continue;
        if (completions >= TWO_53) {
          // Every character of this arc is followed by more strings than any rank can count.
          codes[offset++] = arcLo[a]!;
          state = next;
          break;
        }
        const block = (arcHi[a]! - arcLo[a]! + 1) * completions;
        if (rank < block) {
          const within = rank % completions;
          codes[offset++] = arcLo[a]! + (rank - within) / completions;
          rank = within;
          state = next;
          break;
        }
        rank -= block;
      }
      if (a === end) throw new Error(`internal error: rank out of range while generating /${this.pattern}/`);
    }
  }

  private text(codes: number[]): string {
    const build = this.bmpOnly ? String.fromCharCode : String.fromCodePoint;
    if (codes.length <= TEXT_CHUNK) return build.apply(null, codes);
    let out = '';
    for (let i = 0; i < codes.length; i += TEXT_CHUNK) out += build.apply(null, codes.slice(i, i + TEXT_CHUNK));
    return out;
  }

  /**
   * An arc `q -> n` contributes its characters when some member uses it: `q` is reachable
   * after `j` characters and `n` can finish in `r` more, with `j + 1 + r` an allowed length.
   */
  private computeAlphabet(): CharSet {
    const { arcStart, arcLo, arcHi, arcNext } = this.dfa;
    const { table, stateCount, minLength, maxLength } = this;
    // finishes[(r + 1) * stateCount + q]: number of r' <= r such that q can finish in r' characters.
    const finishes =
      maxLength + 1 <= 0xffff
        ? new Uint16Array((maxLength + 2) * stateCount)
        : new Uint32Array((maxLength + 2) * stateCount);
    for (let r = 0; r <= maxLength; r++) {
      for (let q = 0; q < stateCount; q++) {
        finishes[(r + 1) * stateCount + q] = finishes[r * stateCount + q]! + (table[r * stateCount + q]! > 0 ? 1 : 0);
      }
    }
    const used: CodeRange[] = [];
    const seen = new Uint8Array(arcLo.length);
    let frontier = new Uint8Array(stateCount);
    let next = new Uint8Array(stateCount);
    frontier[0] = 1;
    for (let j = 0; j < maxLength; j++) {
      // After this character, between `least` and `most` characters may follow.
      const most = (maxLength - j) * stateCount;
      const least = Math.max(0, minLength - j - 1) * stateCount;
      next.fill(0);
      let any = false;
      for (let q = 0; q < stateCount; q++) {
        if (frontier[q] === 0) continue;
        for (let a = arcStart[q]!; a < arcStart[q + 1]!; a++) {
          const target = arcNext[a]!;
          if (finishes[most + target]! === 0) continue;
          next[target] = 1;
          any = true;
          if (seen[a] === 0 && finishes[most + target]! > finishes[least + target]!) {
            seen[a] = 1;
            used.push([arcLo[a]!, arcHi[a]!]);
          }
        }
      }
      if (!any) break;
      [frontier, next] = [next, frontier];
    }
    return normalize(used);
  }
}

/**
 * The length up to which the automaton has to be exact: the longest length that can be
 * asked of it, and at least `minLength`, so that a pattern whose only admissible strings
 * exceed the cap is told apart from one that has none.
 */
function exactLimit(bounds: Bounds): number {
  return Math.max(Math.min(bounds.maxLength ?? Infinity, bounds.lengthCap), bounds.minLength);
}

/** {@link buildDfa}, with a refusal for size returned rather than thrown. */
function automaton(tree: RegexNode, pattern: string, lengthLimit: number): Dfa | null | UnsupportedPatternError {
  try {
    return buildDfa(tree, pattern, lengthLimit);
  } catch (error) {
    if (error instanceof UnsupportedPatternError) return error;
    throw error;
  }
}

/**
 * One attempt to compile a parsed pattern under the given bounds.
 *
 * Returns the error, rather than throwing it, when the automaton or its counting table is
 * too large: those are the failures a lower length cap can cure. Throws when the pattern's
 * shortest admissible string lies beyond the cap, which a lower cap cannot.
 *
 * @param limits the pattern's {@link loopLimits}.
 */
function compileWithin(
  pattern: string,
  tree: RegexNode,
  limits: readonly number[],
  bounds: Bounds,
): StringLanguage | UnsupportedPatternError {
  const { minLength, maxTableEntries } = bounds;
  const built = automaton(tree, pattern, exactLimit(bounds));
  if (built === null) return new EmptyLanguage(pattern);
  if (built instanceof UnsupportedPatternError) return built;
  const plan = planLengths(built, bounds, pattern);
  if (plan === null) return new EmptyLanguage(pattern);

  let dfa = built;
  let longest = plan.longest;
  if (dfa.stateCount * (longest + 1) > maxTableEntries) {
    // The table is too large. Leaving out the longest lengths always helps. A lower length
    // limit can help more: where it turns another bounded repetition into a loop, the
    // automaton itself shrinks. Take whichever keeps more lengths.
    const longestThatFits = (states: number): number => Math.floor(maxTableEntries / states) - 1;
    let fits = longestThatFits(dfa.stateCount);
    const lower = limits.find((limit) => limit < longest);
    if (lower !== undefined && lower > fits && lower >= plan.shortest) {
      const smaller = automaton(tree, pattern, lower);
      if (smaller !== null && !(smaller instanceof UnsupportedPatternError)) {
        // Exact up to `lower` only, so that is as far as it can serve.
        const smallerFits = Math.min(lower, longestThatFits(smaller.stateCount));
        if (smallerFits > fits) {
          dfa = smaller;
          fits = smallerFits;
        }
      }
    }
    if (fits < plan.shortest) {
      return new UnsupportedPatternError(
        pattern,
        'too-complex',
        `counting its strings of ${plan.shortest} characters needs a table of more than ${maxTableEntries} entries (see the maxTableEntries option)`,
      );
    }
    longest = Math.min(longest, fits);
  }
  return new DfaLanguage(pattern, dfa, buildTable(dfa, longest), minLength, longest);
}

/**
 * Compile a regular expression into the language of strings it admits.
 *
 * Supported syntax: literals and escapes, character classes, `.`, `\d \w \s` and their
 * negations, Unicode property escapes, groups (capturing, non-capturing, named),
 * alternation, greedy and lazy quantifiers, and the anchors `^` and `$` in any position.
 *
 * Length bounds: `minLength` / `maxLength` restrict the language. Without `maxLength`, a
 * pattern that admits arbitrarily long strings is limited to its shortest admissible
 * length plus `slack`. No string longer than `lengthCap` is ever considered. A pattern
 * whose automaton or counting table would be too large for that range is compiled for
 * shorter strings only: the longest range that fits. `lengths` always tells which lengths
 * are actually produced, and within those lengths the language is complete: `count(length)`
 * is the number of all matching strings of that length.
 *
 * Memory: 8 bytes per automaton state per length. Identifier-like patterns need a few
 * kilobytes; pass a modest `maxLength` for free-text patterns to keep it that way.
 *
 * @throws PatternSyntaxError when the pattern is malformed.
 * @throws UnsupportedPatternError for lookaround, backreferences, word boundaries, inline
 *   modifiers, unknown Unicode properties, and patterns too large to compile (`feature`
 *   says which).
 * @throws RangeError when an option is not a non-negative integer or the universe is malformed.
 */
export function compileLanguage(pattern: string, options: LanguageOptions = {}): StringLanguage {
  const bounds = readOptions(options);
  const tree = parsePattern(pattern, bounds.universe);
  if (bounds.maxLength !== undefined && bounds.minLength > bounds.maxLength) return new EmptyLanguage(pattern);

  const limits = loopLimits(tree);
  const result = compileWithin(pattern, tree, limits, bounds);
  if (!(result instanceof UnsupportedPatternError)) return result;
  // Too large for the full range of lengths. Under a lower cap, more of the bounded
  // repetitions can be built as loops, which makes for a smaller automaton: retry with the
  // caps at which that happens, longest first.
  const fullRange = Math.min(bounds.maxLength ?? Infinity, bounds.lengthCap);
  const caps = limits.filter((limit) => limit < fullRange && limit >= bounds.minLength);
  for (const lengthCap of caps.slice(0, MAX_RETRIES)) {
    let retry: StringLanguage | UnsupportedPatternError;
    try {
      retry = compileWithin(pattern, tree, limits, { ...bounds, lengthCap });
    } catch (error) {
      // The shortest admissible string is longer than this cap, and so than any lower one.
      if (error instanceof UnsupportedPatternError) break;
      throw error;
    }
    if (!(retry instanceof UnsupportedPatternError)) return retry;
  }
  throw result;
}
