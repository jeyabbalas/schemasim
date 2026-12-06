/** Errors raised while turning a regular expression into a string generator. */

/** Regular-expression features the generator recognises but cannot model. */
export type UnsupportedFeature =
  | 'lookahead'
  | 'lookbehind'
  | 'backreference'
  | 'word-boundary'
  | 'unicode-property'
  | 'modifiers'
  | 'too-complex';

/** The pattern is not a well-formed regular expression. */
export class PatternSyntaxError extends Error {
  /** The pattern that failed to parse. */
  readonly pattern: string;
  /** Offset of the problem in the pattern, in UTF-16 code units (as in `String.prototype.slice`). */
  readonly offset: number;

  constructor(pattern: string, offset: number, reason: string) {
    super(`Invalid regular expression /${pattern}/: ${reason} (at offset ${offset})`);
    this.name = 'PatternSyntaxError';
    this.pattern = pattern;
    this.offset = offset;
  }
}

/**
 * The pattern is valid, but uses a feature that cannot be turned into an automaton
 * (lookaround, backreferences, word boundaries) or expands beyond the size limits.
 * Callers are expected to fall back to another strategy, for example sampling from a
 * simplified pattern and rejecting candidates with the real `RegExp`.
 */
export class UnsupportedPatternError extends Error {
  /** The pattern that could not be compiled. */
  readonly pattern: string;
  /** Which feature stood in the way. */
  readonly feature: UnsupportedFeature;

  constructor(pattern: string, feature: UnsupportedFeature, reason: string) {
    super(`Cannot generate strings for /${pattern}/: ${reason}`);
    this.name = 'UnsupportedPatternError';
    this.pattern = pattern;
    this.feature = feature;
  }
}
