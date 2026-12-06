/**
 * The simulation specification: what the user may say beyond the schema.
 *
 * Everything is optional. With no specification at all, every variable is drawn from the
 * values its schema allows, skip rules are honoured, and no value is missing. Each addition
 * buys a little more realism:
 *
 *   variables     marginal distributions; distributions that depend on other variables
 *                 (cases, regression models, formulas); list lengths
 *   joint         tables of value combinations with their probabilities
 *   correlations  rank correlations between variables (Gaussian copula)
 *   latent        helper variables that shape others but are not written out
 *   missing       which values go missing, how often, and depending on what
 *
 * Variables are named by their path in a record: `age`, `address.city` (a field of a group),
 * `pregnancies[].outcome` (a field of each entry of a list), `diagnoses[]` (each value of a
 * list of values), `labs.*` (each value of a lookup). Coded levels are named by their value
 * (`1`, `"-9"`, `".m"`) or by their label in the schema (`"Former"`).
 */
import type { Json } from '../json.js';

/** A JSON scalar used as a level or code. */
export type Level = string | number | boolean | null;

/** A number, or (for date variables) an ISO date such as `"2015-06-30"`. */
export type Quantity = number | string;

// ---------------------------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------------------------

/** A test on one variable's value. Several keys must all hold. */
export interface ValueTest {
  /** At least this (inclusive). Sentinel codes never satisfy a range. */
  min?: Quantity;
  /** At most this (inclusive). */
  max?: Quantity;
  /** Greater than this. */
  above?: Quantity;
  /** Less than this. */
  below?: Quantity;
  /** One of these levels. */
  in?: Level[];
  /** None of these levels (one level may be given without brackets). */
  not?: Level | Level[];
  /**
   * What sort of value: `"value"` (a substantive answer), `"structural"` (not applicable /
   * skipped by design), `"missing"` (a missing code), or `"absent"` (property left out).
   */
  kind?: 'value' | 'structural' | 'missing' | 'absent' | Array<'value' | 'structural' | 'missing' | 'absent'>;
  /** The property is present (true) or left out (false). */
  present?: boolean;
  /** For lists: a test on the number of entries. */
  count?: number | ValueTest;
}

/**
 * A condition on the record being generated. Each key names a variable; its value is a level
 * (equality), a list of levels (any of them), or a {@link ValueTest}. All keys must hold.
 * `any`, `all` and `not` combine conditions.
 *
 * @example { "sex": 2, "age": { "min": 50 } }
 * @example { "any": [{ "smk_status": "Current" }, { "pack_years": { "min": 20 } }] }
 */
export interface Condition {
  any?: Condition[];
  all?: Condition[];
  not?: Condition;
  [variable: string]: Level | Level[] | ValueTest | Condition | Condition[] | undefined;
}

// ---------------------------------------------------------------------------------------------
// Distributions
// ---------------------------------------------------------------------------------------------

export type DistributionName =
  | 'normal'
  | 'lognormal'
  | 'uniform'
  | 'triangular'
  | 'pert'
  | 'exponential'
  | 'gamma'
  | 'beta'
  | 'weibull'
  | 'logistic'
  | 't'
  | 'poisson'
  | 'binomial'
  | 'negbinomial'
  | 'geometric'
  | 'histogram'
  | 'quantiles';

/**
 * The distribution of a numeric (or date) variable. Give the family in `dist` with its
 * parameters, or just summary statistics and let the family be chosen:
 * `mean` + `sd` → normal; `median` + `iqr` → normal when symmetric, lognormal when right-skewed.
 *
 * Whatever the family, values outside the range the schema allows are never produced: the
 * distribution is truncated to that range (and to `min`/`max` when given).
 */
export interface DistributionSpec {
  dist?: DistributionName;
  /** Mean. With `sd`: normal, lognormal (of the variable itself), gamma, beta, weibull, negbinomial. Alone: poisson, exponential. */
  mean?: Quantity;
  /** Standard deviation (in days for dates). */
  sd?: number;
  /** Median. */
  median?: Quantity;
  /** Lower and upper quartile. */
  iqr?: [Quantity, Quantity];
  /** Lowest value. A parameter of `uniform`, `triangular`, `pert`, `beta`, `quantiles`; a truncation bound for the others. */
  min?: Quantity;
  /** Highest value. See `min`. */
  max?: Quantity;
  /** Most likely value (`triangular`, `pert`). */
  mode?: Quantity;
  /** `lognormal`: mean and standard deviation of the logarithm. */
  meanlog?: number;
  sdlog?: number;
  /** `gamma`, `weibull`, `beta` (as `alpha`/`beta`), `negbinomial` (`size`). */
  shape?: number;
  scale?: number;
  rate?: number;
  alpha?: number;
  beta?: number;
  /** `binomial`: number of trials; `negbinomial`: dispersion (smaller is more spread out). */
  size?: number;
  /** `binomial`, `geometric`, `negbinomial`: success probability. */
  prob?: number;
  /** `t`: degrees of freedom (with `mean` and `scale`). */
  df?: number;
  /** `histogram`: bins with relative weights. */
  bins?: Array<{ min: Quantity; max: Quantity; weight: number }>;
  /** `quantiles`: values at cumulative probabilities, e.g. `{ "0.1": 19.5, "0.5": 26, "0.9": 35 }`. */
  quantiles?: Record<string, Quantity>;
}

// ---------------------------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------------------------

/** One term of a regression model. Exactly one way of saying what it multiplies, and one effect size. */
export interface Term {
  /** The predictor. With `level`: an indicator of that level. Otherwise its numeric value. */
  variable?: string;
  /** Indicator: the predictor equals this level (or one of these). */
  level?: Level | Level[];
  /** Indicator: this condition holds. */
  when?: Condition;
  /** For a numeric predictor: the effect is per this many units. Default 1. */
  per?: number;
  /** For a numeric predictor: the value at which the term is zero (the reference). Default 0. */
  center?: Quantity;
  /** Coefficient on the model's scale (log-odds, log-rate, log-hazard, or the outcome's own units). */
  beta?: number;
  /** exp(beta) for logistic and ordinal models. */
  oddsRatio?: number;
  /** exp(beta) for count models. */
  rateRatio?: number;
  /** exp(beta) for survival models. */
  hazardRatio?: number;
  /** exp(beta) for linear models with a log link (ratio of means). */
  ratio?: number;
}

/** P(event) = expit(intercept + Σ terms). The other levels share the rest in their usual proportions. */
export interface LogisticModel {
  type: 'logistic';
  /** The level whose probability is modelled. Default: `1`, `true` or the level labelled "Yes". */
  event?: Level;
  /** Probability of the event when every term is zero (the reference group). */
  baseline?: number;
  /** The same on the log-odds scale. */
  intercept?: number;
  /**
   * Overall probability of the event among the records the question applies to. The
   * intercept is then found by simulation so that the population matches this figure.
   */
  prevalence?: number;
  terms?: Term[];
}

/** Proportional-odds model for ordered levels: a positive term shifts towards the later levels. */
export interface OrdinalModel {
  type: 'ordinal';
  /** Probabilities of the levels in order, in the reference group. */
  baseline: Record<string, number>;
  terms?: Term[];
}

/** Multinomial logit: each level has its own terms, relative to the reference level. */
export interface MultinomialModel {
  type: 'multinomial';
  /** Probabilities of the levels in the reference group. The first is the reference level unless `reference` is given. */
  baseline: Record<string, number>;
  reference?: Level;
  /** Terms by level (`oddsRatio` here is a relative-risk ratio against the reference level). */
  levels: Record<string, Term[]>;
}

/** Y ~ Normal(intercept + Σ terms, sd), or log Y when `link` is `"log"`. */
export interface LinearModel {
  type: 'linear';
  /** Mean in the reference group. */
  intercept?: number;
  /** Alias of `intercept` (for `link: "log"`: the median in the reference group). */
  baseline?: number;
  /** Overall mean among the records the question applies to; the intercept is found by simulation. */
  mean?: number;
  terms?: Term[];
  /** Residual standard deviation (of log Y when `link` is `"log"`). */
  sd: number;
  link?: 'identity' | 'log';
}

/** Counts: Y ~ Poisson(baseline × Π rate ratios), or negative binomial when `dispersion` is given. */
export interface CountModel {
  type: 'poisson' | 'negbinomial';
  /** Mean count in the reference group. */
  baseline?: number;
  /** The same on the log scale. */
  intercept?: number;
  /** Overall mean among the records the question applies to; the intercept is found by simulation. */
  mean?: number;
  terms?: Term[];
  /** Negative binomial size: variance = mean + mean² / dispersion. */
  dispersion?: number;
}

/**
 * Time to event with proportional hazards: a Weibull (or, with `shape` 1, exponential)
 * baseline and hazard ratios. Censoring is expressed with a formula on another variable.
 */
export interface SurvivalModel {
  type: 'survival';
  /** Weibull shape of the baseline hazard: 1 constant, above 1 rising with time. Default 1. */
  shape?: number;
  /** Median time to event in the reference group. */
  median?: number;
  /** Alternatively the Weibull scale of the reference group. */
  scale?: number;
  terms?: Term[];
}

export type ModelSpec = LogisticModel | OrdinalModel | MultinomialModel | LinearModel | CountModel | SurvivalModel;

// ---------------------------------------------------------------------------------------------
// Variables
// ---------------------------------------------------------------------------------------------

/** How one variable is simulated. */
export interface VariableSpec extends DistributionSpec {
  /**
   * Probabilities of coded levels, by value or label: `{ "1": 0.3, "Former": 0.2 }`. What
   * is left of 1 is shared by the substantive alternatives not listed — equally, or along the
   * distribution when one is given. The key `"*"` stands for "everything else".
   * Sentinel codes get a probability only when listed here (or forced by a rule).
   */
  probabilities?: Record<string, number>;
  /** Like `probabilities` but relative (they are rescaled to sum to 1); levels not listed get none. */
  weights?: Record<string, number>;
  /** Draw from these values only: a list (equally likely) or values with weights. Useful for free text. */
  values?: Level[] | Record<string, number>;
  /** Always this value. */
  value?: Level;
  /** Computed from other variables, e.g. `"weight / (height / 100) ^ 2"`. */
  formula?: string;
  /** A regression model on other variables. */
  model?: ModelSpec;
  /** Different specifications for different records: the first case whose `when` holds is used; a case without `when` is the default. */
  cases?: CaseSpec[];
  /** Decimal places of non-integer values. */
  decimals?: number;
  /** For optional properties: probability that the property is present. */
  present?: number;
  /** Every record gets a different value (identifiers). Default for variables with `x-role: "primary key"`. */
  unique?: boolean;
  /** In a list entry: number the entries 1, 2, 3… (or first, second… allowed value). */
  sequence?: boolean;
  /**
   * In a list: the values rise from one entry to the next (visit dates, ages at successive
   * events). Default for a field with `x-role: "time key"`; `false` switches that off.
   */
  ascending?: boolean;
  /** For lists: the number of entries — a number, a distribution, a formula, or cases. */
  count?: number | CountSpec;
  /** For lists of codes (choose all that apply): the probability that each code is included. */
  include?: Record<string, number>;
  /** A note for readers of the specification; ignored. */
  note?: string;
}

export interface CaseSpec extends Omit<VariableSpec, 'cases' | 'unique' | 'sequence' | 'ascending' | 'present' | 'decimals' | 'count' | 'include'> {
  /** The records this case applies to. Omit on the last case to make it the default. */
  when?: Condition;
}

export interface CountSpec extends DistributionSpec {
  probabilities?: Record<string, number>;
  /** The same number as another variable (e.g. the list `pregnancies` has `parity` entries). */
  equals?: string;
  formula?: string;
  cases?: Array<CountSpec & { when?: Condition }>;
}

// ---------------------------------------------------------------------------------------------
// Joint tables, correlations, missing data
// ---------------------------------------------------------------------------------------------

/**
 * A joint distribution over a few variables: one row per combination, with its probability.
 * A cell is a level, or `{ "min": …, "max": … }` for a range of a numeric variable (values are
 * then drawn within the range, along the variable's own distribution if it has one).
 */
export interface JointSpec {
  variables: string[];
  /** Rows as objects: `{ "sex": 1, "smoker": 2, "p": 0.31 }`. The weight is under `p` (or `weight`, `n`, `count`). */
  table?: Array<Record<string, Level | { min?: Quantity; max?: Quantity } | number>>;
  /** Rows as arrays, in the order of `variables`, with the weight last: `[1, 2, 0.31]`. */
  rows?: Array<Array<Level | { min?: Quantity; max?: Quantity }>>;
  note?: string;
}

/** Correlations between variables of the same record, induced with a Gaussian copula. */
export interface CorrelationSpec {
  /** Variables, in the order of the matrix. */
  variables?: string[];
  /** Symmetric matrix with ones on the diagonal. */
  matrix?: number[][];
  /** Alternatively: pairs with their correlation, `["height", "weight", 0.45]`; pairs not listed are uncorrelated. */
  pairs?: Array<[string, string, number]>;
  /** What the numbers are. Default `"spearman"` (rank correlation), which is what a copula controls. */
  method?: 'spearman' | 'kendall' | 'pearson';
  note?: string;
}

/** A model for the probability that a value is missing. */
export interface MissingModel {
  /** Probability of being missing in the reference group. */
  baseline?: number;
  intercept?: number;
  terms?: Term[];
}

export interface MissingVariableSpec {
  /** Probability that the value is missing (missing completely at random). */
  rate?: number;
  /** Rates that depend on other variables (missing at random): the first case that holds applies; otherwise `rate`. */
  cases?: Array<{ when: Condition; rate: number }>;
  /** A logistic model of missingness. Terms on the variable itself make it missing not at random. */
  model?: MissingModel;
  /** The code(s) written for a missing value: one code, several, or codes with weights. Default: the schema's missing codes, else null. */
  as?: Level | Level[] | Record<string, number>;
  /** Leave the property out instead of writing a code (only where the schema allows that). */
  omit?: boolean;
  /** A note for readers; ignored. */
  note?: string;
}

export interface MissingSpec {
  /** A rate applied to every variable that can be missing and is not an identifier. */
  rate?: number;
  /** Variables the general `rate` does not apply to. */
  except?: string[];
  variables?: Record<string, number | MissingVariableSpec>;
}

/** A helper variable: drawn like any other, usable in conditions, models and formulas, not written out. */
export interface LatentSpec extends DistributionSpec {
  probabilities?: Record<string, number>;
  values?: Level[] | Record<string, number>;
  value?: Level;
  formula?: string;
  /**
   * A regression model on other variables: `survival` (an event time with hazard ratios,
   * before censoring), `linear`, `poisson`, `negbinomial` or `logistic` (giving 1 or 0).
   * Start it with `baseline`, `intercept`, or `median`/`scale`; an overall figure
   * (`prevalence`, `mean`) cannot be asked of a variable that is never observed.
   */
  model?: LogisticModel | LinearModel | CountModel | SurvivalModel;
  cases?: Array<LatentSpec & { when?: Condition }>;
  note?: string;
}

/** The whole specification. */
export interface SimulationSpec {
  $schema?: string;
  /** Free text. */
  description?: string;
  /** Number of records, unless given when simulating. */
  records?: number;
  /** Seed of the random numbers: the same seed gives the same data. */
  seed?: number | string;
  /** Decimal places of non-integer values that have no better indication. */
  decimals?: number;
  /** The table to simulate, when the schemas describe several: the file name of its index schema, the end of its path, its `$id` or its title. */
  root?: string;
  variables?: Record<string, VariableSpec>;
  joint?: JointSpec[];
  correlations?: CorrelationSpec[];
  latent?: Record<string, LatentSpec>;
  missing?: MissingSpec;
  /** Reclassify codes: `{ "smk_status": { "-9": "missing" } }`. Kinds: `value`, `structural`, `missing`. */
  kinds?: Record<string, Record<string, 'value' | 'structural' | 'missing'>>;
  /** Variables to draw in this order (each after the previous). Rarely needed. */
  order?: string[];
}

export type { Json };
