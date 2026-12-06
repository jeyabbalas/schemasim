import type { Rng } from '../../src/rng.js';
import type { StringLanguage } from '../../src/text/language.js';

/** Number of code points in a string. */
export function codePointLength(text: string): number {
  let length = 0;
  for (const _ of text) length++;
  return length;
}

/** Canonical order of a language: shorter first, then by code point. */
export function canonicalCompare(a: string, b: string): number {
  const ca = Array.from(a, (ch) => ch.codePointAt(0)!);
  const cb = Array.from(b, (ch) => ch.codePointAt(0)!);
  if (ca.length !== cb.length) return ca.length - cb.length;
  for (let i = 0; i < ca.length; i++) if (ca[i] !== cb[i]) return ca[i]! - cb[i]!;
  return 0;
}

/**
 * Every string over `alphabet` of at most `maxLength` characters that the pattern matches
 * as a whole, found by trying them all against the real RegExp engine. In canonical order.
 */
export function bruteForce(pattern: string, alphabet: string, maxLength: number, minLength = 0): string[] {
  const whole = new RegExp(`^(?:${pattern})$`, 'u');
  const letters = Array.from(alphabet);
  const found: string[] = [];
  const walk = (prefix: string, length: number): void => {
    if (length >= minLength && whole.test(prefix)) found.push(prefix);
    if (length < maxLength) for (const letter of letters) walk(prefix + letter, length + 1);
  };
  walk('', 0);
  return found.sort(canonicalCompare);
}

/** The universe option that corresponds to an alphabet string. */
export function universeOf(alphabet: string): [number, number][] {
  return Array.from(alphabet, (ch) => [ch.codePointAt(0)!, ch.codePointAt(0)!] as [number, number]);
}

/** All members of a (small) language, in rank order. */
export function enumerate(language: StringLanguage): string[] {
  if (!language.exactSize) throw new Error('language is too large to enumerate');
  return Array.from({ length: language.size }, (_, index) => language.at(index));
}

/** Pearson chi-square statistic of observed counts against equal expected counts. */
export function chiSquareUniform(counts: Iterable<number>, cells: number, draws: number): number {
  const expected = draws / cells;
  let statistic = 0;
  let seen = 0;
  for (const observed of counts) {
    statistic += (observed - expected) ** 2 / expected;
    seen++;
  }
  // Cells that were never drawn contribute their full expectation.
  return statistic + (cells - seen) * expected;
}

/** Draw `draws` strings and count how often each occurs. */
export function tally(draw: (rng: Rng) => string, rng: Rng, draws: number): Map<string, number> {
  const counts = new Map<string, number>();
  for (let i = 0; i < draws; i++) {
    const text = draw(rng);
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return counts;
}
