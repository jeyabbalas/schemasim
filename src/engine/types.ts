/** Shared types of the generation engine. */
import type { Json } from '../json.js';
import type { Xoshiro128 } from '../rng.js';
import type { Domain } from '../schema/domain.js';
import type { NumSet } from '../schema/numset.js';
import type { Located } from '../schema/resolve.js';
import type { ValidationIssue } from '../schema/validate.js';
import type { Distribution } from '../stats/distributions.js';

/** Returned by a draw when no acceptable value could be produced. */
export const FAILED: unique symbol = Symbol('schemasim.failed');
export type Drawn = Json | typeof FAILED;

/**
 * The values available to conditions, models and formulas while a record is generated:
 * the complete-data ("true") values of the current record level, and the enclosing levels.
 */
export interface Frame {
  /** By variable index. `undefined` means absent, or not drawn yet. */
  vals: Array<Json | undefined>;
  /** The record that contains the list or group this frame belongs to. */
  parent: Frame | null;
  /** 1-based position within the enclosing list; 0 for the root record and for groups. */
  index: number;
  /** Values of this level's latent (helper) variables. */
  latents: Array<Json | undefined>;
}

/**
 * A restriction placed on one value by something outside its own schema: a skip rule that
 * fired, a cell of a joint table, a constraint pushed into a nested value.
 */
export interface Narrowing {
  /** Unique within an engine; used in cache keys. */
  id: number;
  /** May the property be left out under this restriction? */
  allowsAbsent: boolean;
  /** Exact test for a (present) value. */
  check: (value: Json) => boolean;
  /** The allowed values as a domain (may over-approximate; `check` is the ground truth). */
  domain: () => Domain;
  /** When the restriction is "satisfy these schemas and violate those", the schemas. */
  literals?: { positive: Located[]; negative: Located[] };
}

/** One option of a marginal distribution: a single value, or (part of) one of the variable's cells. */
export interface Choice {
  /** Index of the cell the option belongs to. */
  cell: number;
  /** A single exact value (a coded level, or one number/string singled out by the user). */
  value?: Json;
  /** For numeric cells: the numbers this option covers when that is less than the whole cell. */
  set?: NumSet;
  /** Probability weight (relative). */
  weight: number;
}

/** How to pick a value for a variable when nothing restricts it. */
export interface Marginal {
  /** Unique within an engine; used in cache keys. */
  id: number;
  choices: Choice[];
  /** Distribution of the numeric options. Undefined: every allowed number equally likely. */
  dist?: Distribution;
  /** Built from the schema alone (no user input). */
  isDefault: boolean;
  kind?: undefined;
}

/** A draw whose distribution or weights were computed for this record (regression models). */
export interface Dynamic {
  kind: 'dynamic';
  marginal: Marginal;
  /** Replaces the marginal's distribution. */
  dist?: Distribution;
  /** Replaces the weights of the marginal's choices (same order). */
  weights?: Float64Array;
  /**
   * Marks the choices (same order) that lie along the record's distribution: the numbers of a range, and a
   * labelled number beside it that was given no share of its own (0 for "none"). Together they keep the weight
   * they have, and share it as the distribution says.
   */
  along?: Uint8Array;
}

/** A value computed from other values (formulas, identifiers, sequence numbers). */
export interface Computed {
  kind: 'computed';
  /** `undefined`: could not be computed for this record (an input is not a substantive value). */
  value: Json | undefined;
  /**
   * With no value: an input holds a missing code and none a "not applicable" code, so the value is missing
   * rather than not applicable. Unset, a value that cannot be computed takes a "not applicable" code first.
   */
  missing?: boolean;
}

export type Selection = Marginal | Dynamic | Computed;

/** How one value is produced, when the user's specification says more than the schema does. */
export interface Source {
  /**
   * Variables of the same record that must be drawn first. Indexes below the number of
   * variables are variables; higher ones are latent variables (index minus that number).
   */
  parents: number[];
  /** What to draw from for this record. Absent: the schema's default. */
  select?(frame: Frame, gen: Gen): Selection;
  /** For an optional property: the probability that it is present. Absent: declared properties are always present. */
  present?(frame: Frame): number;
  /** The value follows from other values (a formula): recomputed from the reported values when those go missing. */
  derived?: boolean;
  /** Distinct in every record (identifiers); `capacity` is the number of distinct values available. */
  capacity?: number;
  /** Numbers the entries of a list (1, 2, 3…): `capacity` then bounds the list's length. */
  sequence?: boolean;
  /** Told the value that was settled, while a pilot run is observing (calibration of models). */
  observe?(value: Json | undefined): void;
}

/** A helper variable that is drawn but not written to the output. */
export interface Latent {
  name: string;
  parents: number[];
  draw(frame: Frame, gen: Gen): Json | undefined;
  /** A helper the specification did not ask for by name; left out of the order of drawing that is shown. */
  internal?: boolean;
}

/** Marks a value to be left out of the record instead of coded. */
export const OMIT: unique symbol = Symbol('schemasim.omit');

/** When and how a variable's value goes missing. */
export interface Masker {
  /** Probability that the value is reported missing, given the complete record. */
  probability(frame: Frame): number;
  /** How a missing value is written: codes (or OMIT to leave the property out) with weights. Absent: the schema's missing codes. */
  as?: Array<{ value: Json | typeof OMIT; weight: number }>;
}

/** Variables tied together by a Gaussian copula. */
export interface CopulaBlock {
  /** Variable indexes within the record. */
  members: number[];
  /** Lower-triangular Cholesky factor of the correlation matrix, row-major, `members.length` squared. */
  factor: Float64Array;
}

/** Counters describing how a simulation went. */
export class Diagnostics {
  /** Records produced. */
  records = 0;
  /** Record attempts, including the successful ones. */
  attempts = 0;
  /** Records that needed more than one attempt. */
  retried = 0;
  /** Attempts abandoned because a variable had no allowed value left, by variable path. */
  deadEnds = new Map<string, number>();
  /** Draws where the requested distribution had no allowed value and the schema default was used, by variable path. */
  overrides = new Map<string, number>();
  /** Requested missing values that could not be represented under the rules in force, by variable path. */
  unmasked = new Map<string, number>();
  /** Finished records rejected by the final validation. */
  validationFailures = 0;
  /** Reasons for the first few validation failures. */
  validationSamples: ValidationIssue[][] = [];
  /** Finished records rejected because the table requires distinct rows. */
  duplicateRows = 0;
  /** Computed values (formulas) that fell outside what the schema allows, by variable path, with an example. */
  outOfRange = new Map<string, number>();
  outOfRangeExamples = new Map<string, Json>();

  count(map: Map<string, number>, key: string): void {
    map.set(key, (map.get(key) ?? 0) + 1);
  }

  /** Attempts that did not yield a record. One record may account for several: see `retried` for the records. */
  get retries(): number {
    return this.attempts - this.records;
  }
}

/** Mutable state of one generation run. */
export interface Gen {
  rng: Xoshiro128;
  /** Index of the record within the dataset (drives identifiers). */
  recordIndex: number;
  diagnostics: Diagnostics;
  /** A pilot run is in progress: sources are told the values that were settled. */
  observing: boolean;
  /** The entries of a list are being drawn a second time, its rising values held in order: what the first time counted is not counted again. */
  replaying: boolean;
}

export interface EngineOptions {
  /** Decimal places for non-integer measures when neither the schema nor the spec says otherwise. Default: chosen per variable. */
  decimals?: number;
  /** Seed for everything random. */
  seed: number | string;
}
