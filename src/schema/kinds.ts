/**
 * Telling substantive values from sentinel codes.
 *
 * Epidemiological datasets reserve codes for "there is no measurement here", and the reason
 * matters for simulation:
 *
 * - `structural`: the question did not apply (skipped by design, not applicable). These are
 *   determined by other answers, so the simulator only emits them when a skip rule says so.
 * - `missing`: the value exists but was not obtained (refused, don't know, not recorded,
 *   blank). These are what a missing-data mechanism (MCAR / MAR / MNAR) produces.
 * - `value`: an ordinary, substantive value.
 *
 * Schemify marks sentinels with `x-value-kind: "sentinel"`; older schemas do not, so wording
 * and conventional codes are used as a fallback. Every decision records its source and can be
 * overridden in the simulation spec.
 */
import type { Json } from '../json.js';

export type ValueKind = 'value' | 'structural' | 'missing';

/** What a classification was based on, from most to least authoritative. */
export type KindSource =
  /** Set explicitly in the simulation spec. */
  | 'spec'
  /** The schema's `x-value-kind` annotation. */
  | 'annotation'
  /** The wording of the level's title. */
  | 'label'
  /** The name of the shared definition it refers to (e.g. `#/$defs/not_applicable`). */
  | 'definition'
  /** Skip rules pin or exclude this code. */
  | 'rule'
  /** A conventional code such as 888 or a SAS special missing value. */
  | 'code'
  /** `null`, which in data means "no value". */
  | 'null'
  /** Nothing suggested otherwise. */
  | 'default';

export interface KindVerdict {
  kind: ValueKind;
  source: KindSource;
}

export interface LevelEvidence {
  /** The constant value, when the alternative is a single value. */
  value?: Json;
  /** Whether the alternative is a single constant. */
  isConst: boolean;
  label?: string;
  /** Last segment of the `$ref` the alternative came from. */
  ref?: string;
  /** The `x-value-kind` annotation, if any. */
  annotation?: string;
  /** The variable also has a typed (range / free text) alternative, i.e. it is a measure with codes. */
  besideMeasure: boolean;
}

const STRUCTURAL_WORDS =
  /\b(not applicable|n\/a|inapplicable|skip(?:ped)?|not asked|does not apply|did not apply|doesn'?t apply|not relevant|legitimate(?:ly)? skip|valid skip|not eligible|ineligible|logical skip)\b/i;

/** Context-dependent "does not apply" wording, trusted only for conventional sentinel codes. */
const STRUCTURAL_CONTEXT_WORDS =
  /\b(non-?drinkers?|non-?smokers?|non-?users?|never (?:smoked|smoker|drank|drinker|used|user|pregnant)|abstainers?|nulliparous|premenopausal|not (?:pregnant|married|employed|diagnosed|a (?:drinker|smoker|user)))\b/i;

const MISSING_WORDS =
  /\b(missing|unknown|unk|refused?|declined?|don'?t know|do not know|doesn'?t know|not sure|unsure|uncertain|prefer(?:red)? not(?: to (?:answer|say))?|no answer|no response|not reported|not stated|not available|unavailable|not recorded|not ascertained|unascertained|not collected|not provided|not specified|unspecified|not done|blank|don'?t remember|do not remember|can'?t recall|cannot recall|can'?t remember|cannot remember|dk|rf|nr)\b/i;

/** Codes that conventionally mean "no value": 666/777/888/999 and repeated-digit variants, either sign. */
function isConventionalNumber(value: number): boolean {
  const magnitude = Math.abs(value);
  if (!Number.isInteger(magnitude)) return false;
  return /^(6{3,}|7{3,}|8{3,}|9{3,})$/.test(String(magnitude));
}

/** SAS/Stata style special missing values: ".", ".a" … ".z", "._". */
function isSpecialMissingString(value: string): boolean {
  return /^\.[A-Za-z_]?$/.test(value);
}

function wordsOf(text: string): string {
  return text.replace(/[_-]+/g, ' ');
}

/** Classify one alternative of a variable. */
export function classifyLevel(evidence: LevelEvidence): KindVerdict {
  const label = evidence.label ?? '';
  const ref = evidence.ref !== undefined ? wordsOf(evidence.ref) : '';
  const annotation = evidence.annotation?.toLowerCase();

  if (annotation === 'value') return { kind: 'value', source: 'annotation' };

  const structuralByWords = STRUCTURAL_WORDS.test(label) || STRUCTURAL_WORDS.test(ref);
  const conventional =
    evidence.isConst &&
    ((typeof evidence.value === 'number' && isConventionalNumber(evidence.value)) ||
      (typeof evidence.value === 'string' && isSpecialMissingString(evidence.value)));

  if (annotation === 'sentinel') {
    const structural = structuralByWords || STRUCTURAL_CONTEXT_WORDS.test(label);
    return { kind: structural ? 'structural' : 'missing', source: 'annotation' };
  }
  if (!evidence.isConst) return { kind: 'value', source: 'default' };

  if (STRUCTURAL_WORDS.test(label)) return { kind: 'structural', source: 'label' };
  if (MISSING_WORDS.test(label)) return { kind: 'missing', source: 'label' };
  if (STRUCTURAL_WORDS.test(ref)) return { kind: 'structural', source: 'definition' };
  if (MISSING_WORDS.test(ref)) return { kind: 'missing', source: 'definition' };

  if (conventional) {
    if (STRUCTURAL_CONTEXT_WORDS.test(label)) return { kind: 'structural', source: 'label' };
    // An unlabelled conventional code next to a measure, or one whose label says nothing substantive.
    if (evidence.besideMeasure || label === '') {
      const structural = typeof evidence.value === 'number' && /^6+$/.test(String(Math.abs(evidence.value)));
      return { kind: structural ? 'structural' : 'missing', source: 'code' };
    }
  }
  if (evidence.value === null) return { kind: 'missing', source: 'null' };
  return { kind: 'value', source: 'default' };
}
