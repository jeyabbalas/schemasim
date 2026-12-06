/**
 * Applying a specification to an engine: every entry becomes a source (how a value is drawn),
 * a masker (when it goes missing), a latent variable or a copula block on the plans.
 */
import { SchemaSimError } from '../errors.js';
import { isObject, valueKey, type Json } from '../json.js';
import type { Engine } from '../engine/engine.js';
import type { RecordPlan } from '../engine/record.js';
import { OMIT, type Computed, type Dynamic, type Frame, type Gen, type Marginal, type Masker, type Selection, type Source } from '../engine/types.js';
import { LookupPlan, type ArrayPlan, type ValuePlan } from '../engine/value.js';
import { NumSet } from '../schema/numset.js';
import { lognormal, negativeBinomial, normal, poisson, truncate, truncateRounded, weibull, type Distribution, type Truncated } from '../stats/distributions.js';
import { cholesky, isCorrelationMatrix, kendallToPearson, minEigenvalue, nearestCorrelation, spearmanToPearson } from '../stats/linalg.js';
import { expit, logit } from '../stats/special.js';
import { compileCondition, compileTerms, describeCondition, refer, type Site, type Test } from './conditions.js';
import { buildDistribution, distributionKeys, hasDistribution } from './dist.js';
import { FormulaError, compileFormula } from './expr.js';
import { didYouMean, Issues } from './issues.js';
import { buildMarginal, copulaView, distContext, freeChoices, hasMarginal, numericCells, type CopulaView, type MarginalInput } from './marginal.js';
import { Registry, describeLevels, findLevel, kindReader, numericReader, reader, type Target } from './targets.js';
import type {
  CaseSpec,
  CorrelationSpec,
  CountSpec,
  DistributionSpec,
  JointSpec,
  LatentSpec,
  Level,
  MissingVariableSpec,
  ModelSpec,
  SimulationSpec,
  SurvivalModel,
  VariableSpec,
} from './types.js';

export type How = 'schema' | 'marginal' | 'fixed' | 'cases' | 'model' | 'formula' | 'joint' | 'identifier' | 'sequence';

/** What the specification says about one variable, in words (for the report). */
export interface VariableNote {
  path: string;
  how: How;
  summary: string[];
  /** Names the entry reads. */
  reads: string[];
  missing?: string;
  correlated?: string[];
  count?: string;
  /** The marginal distribution, when the entry states one that holds for every record. */
  marginal?: Marginal;
  /** The distribution of its numeric values in words, when one was given. */
  distribution?: string;
  /** Share of that distribution that lies on values the schema allows. */
  coverage?: number;
  /** The overall figure a model was fitted to (its intercept was found by simulation). */
  calibrated?: { describe: string; target: number; event?: Json };
  /** How often the value is meant to be missing, when that is one fixed rate. */
  missingRate?: number;
}

/** A model whose intercept is found by simulation so that an overall figure is matched. */
export interface Calibration {
  path: string;
  /** The figure to match, in words. */
  describe: string;
  target: number;
  /** Linear predictors of the records the model applied to; collected while not null. */
  samples: number[] | null;
  /** Set the intercept from the collected linear predictors; returns it. */
  solve(samples: number[]): number;
  /** The intercept in use. */
  intercept: number;
}

export interface AppliedSpec {
  registry: Registry;
  notes: Map<string, VariableNote>;
  calibrations: Calibration[];
}

type Selector = (frame: Frame, gen: Gen) => Selection;

/** A compiled formula. */
type Evaluate = ((frame: Frame) => number | string | boolean | undefined) & {
  /**
   * After a call that gave no value: whether an input it read holds a missing code, and none a "not applicable" code.
   * The derived value is then missing rather than not applicable.
   */
  missing(): boolean;
};

interface Compiled {
  select: Selector;
  how: How;
  summary: string[];
  derived?: boolean;
  observe?: (value: Json | undefined) => void;
  marginal?: Marginal;
  distribution?: string;
  coverage?: number;
  calibrated?: { describe: string; target: number; event?: Json };
}

type CountFn = (frame: Frame, gen: Gen, min: number, max: number) => number;

const TOP_KEYS = ['$schema', 'description', 'records', 'seed', 'decimals', 'root', 'variables', 'joint', 'correlations', 'latent', 'missing', 'kinds', 'order'];
const VALUE_KEYS = ['probabilities', 'weights', 'values', 'value', 'formula', 'model', 'cases', ...distributionKeys()];
const VARIABLE_KEYS = [...VALUE_KEYS, 'decimals', 'present', 'unique', 'sequence', 'ascending', 'count', 'include', 'note'];
const CASE_KEYS = [...VALUE_KEYS.filter((key) => key !== 'cases'), 'when', 'note'];
const COUNT_KEYS = ['probabilities', 'equals', 'formula', 'cases', 'when', ...distributionKeys()];
const LATENT_KEYS = ['probabilities', 'values', 'value', 'formula', 'model', 'cases', 'when', 'note', ...distributionKeys()];
const MISSING_KEYS = ['rate', 'cases', 'model', 'as', 'omit', 'note'];
const MODEL_TYPES = ['logistic', 'ordinal', 'multinomial', 'linear', 'poisson', 'negbinomial', 'survival'];
/** The smallest dispersion a negative binomial model takes: below it the variance (mean + mean² / dispersion) is beyond any count. */
const MIN_DISPERSION = 1e-9;

/** x kept between lo and hi (lo when it is not a number), so that a model never hands a distribution a parameter it cannot use. */
const within = (x: number, lo: number, hi: number): number => (x >= lo ? (x < hi ? x : hi) : lo);

/** The mean of a count model from its logarithm: between 1e-300 (the count is then always 0) and 1e12. */
const countMean = (log: number): number => within(Math.exp(log), 1e-300, 1e12);

/**
 * The distribution of a count with this mean: Poisson, or negative binomial with the given dispersion. A dispersion a
 * billion times the mean is the Poisson distribution to every digit that is kept, and is drawn as one; the probability
 * of the other parameterisation does not go below 1e-12, where counts would pass the largest whole number.
 */
const countDistribution = (mean: number, dispersion: number | undefined): Distribution =>
  dispersion === undefined || mean < 1e-9 * (dispersion + mean) ? poisson(mean) : negativeBinomial(dispersion, Math.max(dispersion / (dispersion + mean), 1e-12));

/** ln of the mean of exp(x) over the samples, without overflow. */
function logMeanExp(samples: readonly number[]): number {
  let top = -Infinity;
  for (const x of samples) if (x > top) top = x;
  let sum = 0;
  for (const x of samples) sum += Math.exp(x - top);
  return top + Math.log(sum / samples.length);
}

function checkKeys(value: object, allowed: readonly string[], where: string, issues: Issues): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      issues.error(where ? `${where}.${key}` : key, 'unknown-key', `Unknown key "${key}".`, didYouMean(key, allowed) || `Known keys: ${allowed.join(', ')}.`);
    }
  }
}

const percent = (p: number): string => `${Number((p * 100).toPrecision(3))}%`;
const isProbability = (p: unknown): p is number => typeof p === 'number' && p >= 0 && p <= 1;

class Applier {
  readonly registry: Registry;
  readonly notes = new Map<string, VariableNote>();
  readonly calibrations: Calibration[] = [];
  /** Variables whose value source is already taken (by a joint table…), with the reason. */
  private readonly taken = new Map<string, string>();

  constructor(
    readonly engine: Engine,
    readonly spec: SimulationSpec,
    readonly issues: Issues,
  ) {
    this.registry = new Registry(engine);
  }

  private note(path: string): VariableNote {
    let note = this.notes.get(path);
    if (!note) {
      note = { path, how: 'schema', summary: [], reads: [] };
      this.notes.set(path, note);
    }
    return note;
  }

  private site(target: Target, owner = target.owner): Site {
    return { registry: this.registry, issues: this.issues, scope: target.scope, owner, reads: new Set() };
  }

  run(): void {
    const { spec, issues } = this;
    checkKeys(spec, TOP_KEYS, '', issues);
    this.declareLatents();
    this.applyJoint();
    this.applyVariables();
    this.compileLatents();
    this.applyCorrelations();
    this.applyMissing();
    this.applyOrder();
    this.finishDependencies();
  }

  // -------------------------------------------------------------------------------------------
  // Variables
  // -------------------------------------------------------------------------------------------

  private applyVariables(): void {
    const { spec, issues } = this;
    if (spec.variables === undefined) return;
    if (!isObject(spec.variables as Json)) {
      issues.error('variables', 'malformed-entry', '"variables" maps variable paths to their specification: { "age": { "mean": 55, "sd": 8 } }.');
      return;
    }
    for (const [path, entry] of Object.entries(spec.variables)) {
      const where = `variables.${path}`;
      if (!isObject(entry as Json)) {
        issues.error(where, 'malformed-entry', 'A variable specification is an object, e.g. { "mean": 55, "sd": 8 }.');
        continue;
      }
      this.guarded(where, () => {
        const target = this.registry.target(path, where, issues);
        if (!target) return;
        checkKeys(entry, VARIABLE_KEYS, where, issues);
        this.applyVariable(target, entry, where);
      });
    }
  }

  /**
   * Compile one entry of the specification. Whatever goes wrong in it that no check foresaw (a
   * value of the wrong kind somewhere inside: text where a list is expected, a list where an
   * object is) is an error at that entry, like any other, and the other entries are still read.
   */
  private guarded<T>(where: string, compile: () => T): T | undefined {
    try {
      return compile();
    } catch (error) {
      if (error instanceof SchemaSimError) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      const key = /\(reading '([^']+)'\)/.exec(detail)?.[1];
      this.issues.error(
        where,
        'malformed-entry',
        `This entry could not be read: something in it is not of the kind its key takes${key !== undefined ? ` (where "${key}" is expected)` : ''}. [${detail}]`,
        'Compare the entry with the reference: an object where an object is expected, a list where a list is, numbers where numbers are.',
      );
      return undefined;
    }
  }

  private applyVariable(target: Target, entry: VariableSpec, where: string): void {
    const { issues, engine } = this;
    const plan = target.plan;
    const note = this.note(target.path);
    const site = this.site(target);

    if (entry.decimals !== undefined) {
      if (!Number.isInteger(entry.decimals) || entry.decimals < 0 || entry.decimals > 12) {
        issues.error(`${where}.decimals`, 'bad-decimals', 'decimals is a whole number from 0 to 12.');
      } else {
        for (const cell of plan.cells) if (cell.type === 'number' && !cell.backing) cell.format = { ...cell.format, decimals: entry.decimals };
      }
    }

    const source: Source = plan.source ?? { parents: [] };
    let hasSource = plan.source !== undefined;
    const wantsValue = VALUE_KEYS.some((key) => (entry as Record<string, unknown>)[key] !== undefined);
    // "unique": 1 or "sequence": "yes" must not be passed over in silence.
    for (const key of ['unique', 'sequence'] as const) {
      if (entry[key] !== undefined && typeof entry[key] !== 'boolean') issues.error(`${where}.${key}`, 'malformed-entry', `"${key}" is true or false.`);
    }
    const takenBy = this.taken.get(target.path);
    if (takenBy !== undefined) {
      const conflicting = [
        ...['probabilities', 'weights', 'values', 'value', 'formula', 'model', 'cases'].filter((key) => (entry as Record<string, unknown>)[key] !== undefined),
        ...(['unique', 'sequence'] as const).filter((key) => entry[key] === true),
      ];
      if (conflicting.length > 0) {
        issues.error(where, 'conflict', `${target.path} is already determined by ${takenBy}; "${conflicting.join('", "')}" cannot also apply.`, 'Keep only its distribution (used within ranges of the table), or remove it from the table.');
      }
    } else if (entry.unique === true || entry.sequence === true) {
      if (wantsValue) issues.error(where, 'conflict', `"${entry.unique ? 'unique' : 'sequence'}" generates the values itself; remove the other value keys.`);
      // Outside any list (and any lookup) there are no entries to number: "sequence" then numbers the records themselves.
      const repeated = entry.unique ? undefined : this.repeatedIn(target);
      const numbersRecords = !entry.unique && repeated === undefined;
      // Inside a list, the place of an entry is known to the fields of the entry only: not to the values of a list of
      // values, nor to the fields of a group within the entry. The values of a lookup have no order at all.
      const misplaced = !entry.unique && !numbersRecords && !(target.isVariable && engine.arraysOf(target.scope).length > 0);
      const made = misplaced ? undefined : entry.unique ? engine.uniqueSource(plan) : numbersRecords ? this.recordNumbers(plan) : engine.sequenceSource(plan);
      if (misplaced) {
        issues.error(
          where,
          'not-in-a-list',
          `"sequence" numbers the entries of a list through a field of the entries; ${target.path} is ${
            repeated === 'lookup' ? 'in a lookup, whose values have no order' : target.isVariable ? 'a field of a group inside them' : 'a value of a list, not a field of its entries'
          }.`,
          repeated === 'lookup' ? undefined : target.isVariable ? 'Number a field of the entries themselves.' : engine.arraysWithElement(plan).length > 0 ? 'For values that rise along the list, use "ascending".' : undefined,
        );
      } else if (!made) {
        issues.error(
          where,
          'not-enumerable',
          numbersRecords
            ? `"sequence" numbers the records 1, 2, 3 …, and ${target.path} has no range of numbers that holds 1.`
            : `The values of ${target.path} cannot be enumerated (it needs a pattern, a range of whole numbers or a list of codes).`,
          numbersRecords ? 'It needs a variable whose numbers start at 1 or below. For identifiers of another form, use "unique".' : undefined,
        );
      } else {
        Object.assign(source, made);
        hasSource = true;
        note.how = entry.unique ? 'identifier' : 'sequence';
        note.summary = [entry.unique ? 'a different value in every record' : numbersRecords ? 'numbers the records 1, 2, 3 …' : 'numbers the entries of the list in order'];
      }
    } else if (wantsValue) {
      const compiled = this.compileEntry(target, entry, where, site);
      if (compiled) {
        source.select = compiled.select;
        if (compiled.derived) source.derived = true;
        if (compiled.observe) source.observe = compiled.observe;
        hasSource = true;
        note.how = compiled.how;
        note.summary = compiled.summary;
        if (compiled.marginal) note.marginal = compiled.marginal;
        if (compiled.distribution !== undefined) note.distribution = compiled.distribution;
        if (compiled.coverage !== undefined) note.coverage = compiled.coverage;
        if (compiled.calibrated) note.calibrated = compiled.calibrated;
      }
    }

    if (entry.present !== undefined) {
      if (!isProbability(entry.present)) issues.error(`${where}.present`, 'bad-probability', 'present is a probability between 0 and 1.');
      else if (!target.isVariable) issues.error(`${where}.present`, 'not-a-property', '"present" applies to properties of a record.');
      else {
        const variable = target.scope.model.variables[target.owner]!;
        if (variable.required && entry.present < 1) {
          issues.warning(`${where}.present`, 'required-property', `${target.path} is required by the schema, so it is always present.`);
        } else {
          const p = entry.present;
          source.present = () => p;
          hasSource = true;
          note.summary.push(`present in ${percent(p)} of records`);
        }
      }
    }

    if (entry.ascending !== undefined) {
      const arrays = target.isVariable ? engine.arraysOf(target.scope) : engine.arraysWithElement(plan);
      if (typeof entry.ascending !== 'boolean') issues.error(`${where}.ascending`, 'bad-ascending', 'ascending is true or false.');
      else if (arrays.length === 0) issues.error(`${where}.ascending`, 'not-in-a-list', `"ascending" applies to the values of a list, or to a field of its entries; ${target.path} is neither.`);
      else {
        const field = target.isVariable ? target.scope.model.variables[target.owner]!.name : undefined;
        // Each field is decided for itself: making one rise leaves the others (a time key that rises by default) as they are.
        for (const array of arrays) array.rise(plan, field, entry.ascending);
        if (entry.ascending) note.summary.push('rises from one entry of the list to the next');
      }
    }

    if (entry.count !== undefined || entry.include !== undefined) {
      const arrays = plan.cells.filter((cell) => cell.type === 'array').map((cell) => (cell as Extract<typeof cell, { type: 'array' }>).plan);
      if (arrays.length === 0) {
        issues.error(where, 'not-a-list', `${target.path} is not a list, so "count" and "include" do not apply.`);
      } else {
        const array = arrays[0]!;
        if (entry.count !== undefined) {
          const asked = entry.count;
          const count = this.guarded(`${where}.count`, () => this.compileCount(array, asked, `${where}.count`, site));
          if (count) {
            array.count = count.fn;
            note.count = count.summary;
          }
        }
        if (entry.include !== undefined) this.applyInclude(array, entry.include, `${where}.include`, note);
      }
    }
    for (const name of site.reads) if (!note.reads.includes(name)) note.reads.push(name);
    if (hasSource) plan.source = source;
  }

  /** What a record holds several of the value in, looking outwards from the value: a list, a lookup, or neither (one value in a record). */
  private repeatedIn(target: Target): 'list' | 'lookup' | undefined {
    if (!target.isVariable) return this.inLookup(target.plan) ? 'lookup' : 'list';
    for (let record: RecordPlan | undefined = target.scope; record; record = this.registry.containers.get(record)?.record) {
      if (this.engine.arraysOf(record).length > 0) return 'list';
      if (this.inLookup(record)) return 'lookup';
    }
    return undefined;
  }

  /** Is this what the values of a lookup are: the value itself, or the group that each of them is? */
  private inLookup(what: ValuePlan | RecordPlan): boolean {
    for (const plan of this.engine.allValuePlans()) {
      for (const cell of plan.cells) {
        if (cell.type !== 'object' || !(cell.plan instanceof LookupPlan)) continue;
        const value = cell.plan.value;
        if (value === what || value.cells.some((inner) => inner.type === 'object' && inner.plan === what)) return true;
      }
    }
    return false;
  }

  /**
   * "sequence" for a variable that is in no list: record k of the dataset (counted from 0, so
   * also where a run starts further on or is made in parts) holds the number k + 1. As with an
   * identifier, the table can then have no more records than the variable has numbers for
   * them. Undefined when the variable cannot hold the number 1.
   */
  private recordNumbers(plan: ValuePlan): Source | undefined {
    for (const cell of numericCells(plan)) {
      if (cell.backing || !cell.set.has(1) || !plan.model.check(1)) continue;
      // 1, 2, 3 … as far as the run of allowed numbers that holds 1 goes.
      let last = 1;
      for (const piece of cell.set.pieces()) {
        if (piece.lo > 1 || piece.hi < 1 || (piece.kind !== 'int' && piece.kind !== 'real')) continue;
        last = piece.kind === 'real' && piece.hiOpen && Number.isInteger(piece.hi) ? piece.hi - 1 : Math.floor(piece.hi);
      }
      const out: Computed = { kind: 'computed', value: undefined };
      return {
        parents: [],
        capacity: last,
        select: (_frame, gen) => {
          // While a model is fitted to its overall figure, more records may be drawn than the table can have: they
          // stand for the population, and beyond the last number they hold any number the schema allows.
          out.value = gen.recordIndex < last || !gen.observing ? gen.recordIndex + 1 : undefined;
          return out;
        },
      };
    }
    return undefined;
  }

  private applyInclude(array: ArrayPlan, include: Record<string, number>, where: string, note: VariableNote): void {
    const { issues } = this;
    const element = array.element;
    if (!element || !isObject(include as Json)) {
      issues.error(where, 'bad-include', '"include" maps the codes of a list to the probability that each is included.');
      return;
    }
    const map = new Map<string, number>();
    const shown: string[] = [];
    for (const [key, p] of Object.entries(include)) {
      const found = findLevel(element, key);
      if (!found || found.value === undefined) {
        issues.error(`${where}.${key}`, 'unknown-level', `${element.model.path} has no level ${JSON.stringify(key)}.`, `Its levels: ${describeLevels(element)}.`);
        continue;
      }
      if (!isProbability(p)) {
        issues.error(`${where}.${key}`, 'bad-probability', 'A probability is a number between 0 and 1.');
        continue;
      }
      map.set(valueKey(found.value), p);
      shown.push(`${found.label} ${percent(p)}`);
    }
    array.include = map;
    note.count = `${note.count ? `${note.count}; ` : ''}each code included independently: ${shown.join(', ')}`;
  }

  /** Compile whatever an entry says about the value. */
  private compileEntry(target: Target, entry: VariableSpec | CaseSpec, where: string, site: Site): Compiled | undefined {
    const { issues, engine } = this;
    if ((entry as VariableSpec).cases !== undefined) return this.compileCases(target, entry as VariableSpec, where, site);
    const exclusive = (['formula', 'model', 'value'] as const).filter((key) => entry[key] !== undefined);
    if (exclusive.length > 1) {
      issues.error(where, 'conflict', `"${exclusive.join('" and "')}" cannot be combined.`);
      return undefined;
    }
    // A formula or a fixed value decides alone: levels or a distribution written beside it would be ignored, so say so.
    const decides = entry.formula !== undefined ? 'formula' : entry.value !== undefined ? 'value' : undefined;
    if (decides !== undefined) {
      const beside = ['probabilities', 'weights', 'values', ...distributionKeys()].filter((key) => (entry as Record<string, unknown>)[key] !== undefined);
      if (beside.length > 0) {
        issues.error(
          where,
          'conflict',
          `"${decides}" decides the value of ${target.path} by itself, so "${beside.join('", "')}" beside it would have no effect.`,
          decides === 'formula'
            ? `To let a share of records hold a missing code instead of the computed value, use "missing": { "variables": { "${target.path}": { "rate": 0.02 } } } (with "as" to choose the code); to compute it for some records only, use "cases".`
            : 'Remove one of them, or use "cases" to say which applies when.',
        );
        return undefined;
      }
    }
    if (entry.formula !== undefined) return this.compileFormulaEntry(target, entry.formula, `${where}.formula`, site);
    if (entry.model !== undefined) return this.compileModel(target, entry, entry.model, `${where}.model`, site);
    if (!hasMarginal(entry)) return undefined;
    const built = buildMarginal(engine, target.plan, entry as MarginalInput, where, issues);
    if (!built) return undefined;
    const marginal = built.marginal;
    const compiled: Compiled = { select: () => marginal, how: entry.value !== undefined ? 'fixed' : 'marginal', summary: built.summary, marginal, coverage: built.coverage };
    if (built.distribution !== undefined) compiled.distribution = built.distribution;
    return compiled;
  }

  private compileCases(target: Target, entry: VariableSpec, where: string, site: Site): Compiled | undefined {
    const { issues } = this;
    if (!Array.isArray(entry.cases) || entry.cases.length === 0) {
      issues.error(`${where}.cases`, 'bad-cases', '"cases" is a list of specifications, each with a "when".');
      return undefined;
    }
    // Keys given beside "cases" are the default, and each case inherits its distribution keys from them.
    const base: Record<string, unknown> = {};
    for (const key of VALUE_KEYS) {
      if (key !== 'cases' && (entry as Record<string, unknown>)[key] !== undefined) base[key] = (entry as Record<string, unknown>)[key];
    }
    const compiled: Array<{ test: Test | undefined; body: Compiled }> = [];
    const summary: string[] = [];
    let closed = false;
    /** Some case takes parameters of its distribution from the keys beside "cases". */
    let shared = false;
    entry.cases.forEach((item, i) => {
      const here = `${where}.cases[${i}]`;
      if (!isObject(item as Json)) {
        issues.error(here, 'bad-case', 'A case is an object with "when" and a specification.');
        return;
      }
      checkKeys(item, CASE_KEYS, here, issues);
      if (closed) {
        issues.warning(here, 'unreachable-case', 'This case is never reached: an earlier case has no "when" and so always applies.');
        return;
      }
      const { when, note: _note, ...own } = item as CaseSpec & { note?: string };
      void _note;
      const standalone = own.formula !== undefined || own.model !== undefined || own.value !== undefined;
      const inherited: Record<string, unknown> = {};
      if (!standalone) {
        // A case that lists its own levels or values replaces the default's, rather than adding to them.
        if (own.probabilities === undefined && own.weights === undefined && own.values === undefined) {
          for (const key of ['probabilities', 'weights', 'values']) if (base[key] !== undefined) inherited[key] = base[key];
        }
        // Of the distribution it takes what it does not give itself: an sd for its mean, the bounds, the family.
        const distribution = this.inheritedDistribution(target, base, own as Record<string, unknown>);
        Object.assign(inherited, distribution);
        if (Object.keys(distribution).some((key) => key !== 'min' && key !== 'max')) shared = true;
      }
      const merged = { ...inherited, ...own } as CaseSpec;
      const body = this.compileEntry(target, merged, here, site);
      if (!body) return;
      const test = when === undefined ? undefined : compileCondition(site, when, `${here}.when`);
      if (test === undefined) closed = true;
      compiled.push({ test, body });
      summary.push(`${when === undefined ? 'otherwise' : `when ${describeCondition(when)}`}: ${body.summary.join('; ')}`);
    });
    if (compiled.length === 0) return undefined;
    let otherwise: Selector;
    /** What is written beside "cases", as the specification of the records that no case covers. */
    let fallback: Compiled | undefined;
    const remaining = closed ? {} : this.fallbackOf(target, base, shared);
    if (closed) {
      otherwise = () => target.plan.defaultMarginal;
    } else if (Object.keys(remaining).length > 0) {
      fallback = this.compileEntry(target, remaining as CaseSpec, where, site);
      if (!fallback) return undefined;
      otherwise = fallback.select;
      summary.push(`otherwise: ${fallback.summary.join('; ')}`);
    } else {
      otherwise = () => target.plan.defaultMarginal;
      summary.push('otherwise: any value the schema allows');
    }
    // A model that is fitted to an overall figure learns from the records its own branch drew, and from no others:
    // the branch that drew the record at hand is remembered until the value is shown to it.
    const otherwiseObserve = fallback?.observe;
    let drew: Compiled['observe'];
    const result: Compiled = {
      how: 'cases',
      summary,
      derived: compiled.every((c) => c.body.derived === true) && closed,
      select: (frame, gen) => {
        for (const item of compiled) {
          if (!item.test || item.test(frame)) {
            drew = item.body.observe;
            return item.body.select(frame, gen);
          }
        }
        drew = otherwiseObserve;
        return otherwise(frame, gen);
      },
    };
    if (otherwiseObserve !== undefined || compiled.some((c) => c.body.observe !== undefined)) {
      result.observe = (value) => {
        const observe = drew;
        drew = undefined;
        if (observe) observe(value);
      };
    }
    const fitted = this.fittedFigure(target, compiled.map((c) => c.body), fallback, closed);
    if (fitted) result.calibrated = fitted;
    return result;
  }

  /**
   * The figure the models of a variable with cases were fitted to, for the check report, which
   * sets it beside the figure simulated among all the substantive values of the variable. That
   * comparison says something only when the fitted branches share one figure and no other
   * branch draws a substantive value (the other cases hold special codes); otherwise undefined.
   */
  private fittedFigure(target: Target, cases: Compiled[], fallback: Compiled | undefined, closed: boolean): Compiled['calibrated'] {
    const branches = fallback ? [...cases, fallback] : cases;
    const figure = branches.find((branch) => branch.calibrated !== undefined)?.calibrated;
    if (!figure) return undefined;
    // With neither a default case nor a fallback, the records no case covers get any value the schema allows.
    if (!closed && !fallback) return undefined;
    const kinds = target.plan.model.cells;
    const eventKey = figure.event === undefined ? undefined : valueKey(figure.event);
    for (const branch of branches) {
      const own = branch.calibrated;
      if (own) {
        if (own.target !== figure.target || own.describe !== figure.describe || (own.event === undefined ? undefined : valueKey(own.event)) !== eventKey) return undefined;
      } else if (!branch.marginal || branch.marginal.choices.some((choice) => choice.weight > 0 && kinds[choice.cell]!.kind === 'value')) {
        return undefined;
      }
    }
    return figure;
  }

  /**
   * The distribution keys a case takes from the keys written beside "cases": those it does not
   * give itself. Where they would leave one of the case's own parameters without effect (the
   * case gives median and iqr, the keys beside "cases" mean and sd), the case's own describe
   * the distribution and only the bounds and the family are taken.
   */
  private inheritedDistribution(target: Target, base: Record<string, unknown>, own: Record<string, unknown>): Record<string, unknown> {
    const keys = distributionKeys();
    const inherited: Record<string, unknown> = {};
    for (const key of keys) if (base[key] !== undefined && own[key] === undefined) inherited[key] = base[key];
    const parameters = keys.filter((key) => own[key] !== undefined && key !== 'min' && key !== 'max' && key !== 'dist');
    if (parameters.length === 0 || Object.keys(inherited).length === 0 || numericCells(target.plan).length === 0) return inherited;
    // Does every parameter of the case still count when all is put together? Leaving it out must change the distribution.
    const label = (spec: Record<string, unknown>): string | undefined => {
      try {
        return buildDistribution(spec as DistributionSpec, distContext(target.plan, '', new Issues()))?.label;
      } catch {
        return undefined;
      }
    };
    const full: Record<string, unknown> = { ...inherited };
    for (const key of keys) if (own[key] !== undefined) full[key] = own[key];
    const whole = label(full);
    const counts = (key: string): boolean => {
      const without: Record<string, unknown> = { ...full };
      delete without[key];
      return label(without) !== whole;
    };
    if (whole !== undefined && parameters.every(counts)) return inherited;
    const names = own.dist !== undefined || own.bins !== undefined || own.quantiles !== undefined;
    const kept: Record<string, unknown> = {};
    for (const key of names ? ['min', 'max'] : ['min', 'max', 'dist']) if (inherited[key] !== undefined) kept[key] = inherited[key];
    return kept;
  }

  /**
   * The keys beside "cases" as the specification of the records that no case covers. Parameters
   * that make no distribution by themselves and that the cases complete (an sd beside cases
   * that each give a mean) are there to be inherited: they are left out here, and those records
   * get any value the schema allows, within min and max and with the levels listed.
   */
  private fallbackOf(target: Target, base: Record<string, unknown>, shared: boolean): Record<string, unknown> {
    if (!shared || base.formula !== undefined || base.model !== undefined || base.value !== undefined || numericCells(target.plan).length === 0) return base;
    const keys = distributionKeys();
    const own: Record<string, unknown> = {};
    for (const key of keys) if (base[key] !== undefined) own[key] = base[key];
    const scratch = new Issues();
    let built: unknown;
    try {
      built = buildDistribution(own as DistributionSpec, distContext(target.plan, '', scratch));
    } catch {
      return base;
    }
    if (built !== undefined || scratch.errors.some((issue) => issue.code !== 'incomplete-distribution')) return base;
    const rest: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(base)) if (key === 'min' || key === 'max' || !keys.includes(key)) rest[key] = value;
    return rest;
  }

  /** A formula as a reader of the current frame. */
  private formula(source: string, where: string, site: Site): Evaluate | undefined {
    if (typeof source !== 'string' || source.trim() === '') {
      this.issues.error(where, 'bad-formula', 'A formula is text, e.g. "weight / (height / 100) ^ 2".');
      return undefined;
    }
    let current: Frame;
    /** While the formula is worked out: did it read, as a number, an input that holds a missing code, or one that did not apply? */
    let readMissing = false;
    let readStructural = false;
    /** The name of the variable being specified, when the formula reads it. */
    let own: string | undefined;
    try {
      const compiled = compileFormula(source, (name) => {
        const ref = this.registry.resolve(name, site.scope, site.owner);
        if (!ref) {
          if (own === undefined && this.registry.resolve(name, site.scope)) own = name;
          return undefined;
        }
        if (site.owner >= 0) this.registry.depend(site.scope, site.owner, ref);
        site.reads.add(name);
        const read = reader(ref);
        const numeric = numericReader(ref);
        const kind = kindReader(ref);
        return {
          numeric: () => {
            const x = numeric(current);
            if (x !== x) {
              // Not a number: a special code, or nothing at all. What kind decides the code of the result.
              const found = kind(current);
              if (found === 'missing') readMissing = true;
              else if (found === 'structural') readStructural = true;
            }
            return x;
          },
          raw: () => read(current),
          kind: () => kind(current),
        };
      });
      const evaluate = (frame: Frame): number | string | boolean | undefined => {
        current = frame;
        readMissing = readStructural = false;
        return compiled.evaluate();
      };
      return Object.assign(evaluate, { missing: () => readMissing && !readStructural });
    } catch (error) {
      if (error instanceof FormulaError) {
        const hint = /Unknown variable "(.+)"/.exec(error.message);
        if (hint && hint[1] === own) {
          this.issues.error(where, 'self-reference', `"${own}" is the variable being specified; it cannot depend on itself.`);
          return undefined;
        }
        this.issues.error(where, 'bad-formula', `${error.message} (position ${error.offset + 1} of the formula).`, hint ? didYouMean(hint[1]!, this.registry.visible(site.scope)) || undefined : undefined);
        return undefined;
      }
      throw error;
    }
  }

  private compileFormulaEntry(target: Target, source: string, where: string, site: Site): Compiled | undefined {
    if (typeof source !== 'string' || source.trim() === '') {
      this.issues.error(where, 'bad-formula', 'A formula is text, e.g. "weight / (height / 100) ^ 2".');
      return undefined;
    }
    const evaluate = this.formula(source, where, site);
    if (!evaluate) return undefined;
    const out: Computed = { kind: 'computed', value: undefined };
    return {
      how: 'formula',
      summary: [`= ${source}`],
      derived: true,
      select: (frame) => {
        out.value = evaluate(frame);
        out.missing = out.value === undefined && evaluate.missing();
        return out;
      },
    };
  }

  // -------------------------------------------------------------------------------------------
  // Models
  // -------------------------------------------------------------------------------------------

  /** The marginal that a model modifies: the entry's own levels and distribution, or the schema's default. */
  private baseMarginal(target: Target, entry: VariableSpec | CaseSpec, where: string): Marginal | undefined {
    const rest: Record<string, unknown> = {};
    for (const key of ['probabilities', 'weights', 'values', ...distributionKeys()]) {
      if ((entry as Record<string, unknown>)[key] !== undefined) rest[key] = (entry as Record<string, unknown>)[key];
    }
    if (Object.keys(rest).length === 0) return target.plan.defaultMarginal;
    return buildMarginal(this.engine, target.plan, rest as MarginalInput, where, this.issues)?.marginal;
  }

  private calibration(path: string, describe: string, target: number, initial: number, solve: (samples: number[]) => number): Calibration {
    const calibration: Calibration = { path, describe, target, samples: null, intercept: initial, solve };
    this.calibrations.push(calibration);
    return calibration;
  }

  /**
   * The special codes written beside a model that names its own levels (`"probabilities": { "-999": 0.02 }`
   * beside an ordinal or multinomial model). Each keeps its share of the records whatever the terms say, so it
   * is returned with that share and with its odds against the records that answered. Anything else beside
   * such a model would have no effect and is reported; undefined then.
   */
  private codesBeside(target: Target, entry: VariableSpec | CaseSpec, where: string): Array<{ choice: Marginal['choices'][number]; share: number; odds: number }> | undefined {
    const { issues } = this;
    const plan = target.plan;
    const cells = plan.model.cells;
    const given = entry as Record<string, unknown>;
    const idle = ['values', ...distributionKeys()].filter((key) => given[key] !== undefined);
    if (idle.length > 0) {
      issues.error(where, 'conflict', `The model gives the levels of ${target.path} with its "baseline", so "${idle.join('", "')}" beside it would have no effect.`, 'Beside this model, "probabilities" may give the share of special codes: { "-999": 0.02 }.');
      return undefined;
    }
    const tableKey = given.probabilities !== undefined ? 'probabilities' : 'weights';
    const table = given[tableKey];
    if (table === undefined) return [];
    const base = this.baseMarginal(target, entry, where);
    if (!base) return undefined;
    const substantive = Object.keys(table as object).filter((key) => {
      const found = key === '*' ? undefined : findLevel(plan, key);
      return found !== undefined && cells[found.cell]!.kind === 'value';
    });
    if (substantive.length > 0) {
      issues.error(
        `${where}.${tableKey}`,
        'conflict',
        `The model gives the probabilities of the substantive levels with its "baseline", so ${substantive.map((key) => JSON.stringify(key)).join(', ')} here would have no effect.`,
        'Keep only the special codes beside the model.',
      );
      return undefined;
    }
    let all = 0;
    let special = 0;
    for (const choice of base.choices) {
      all += choice.weight;
      if (cells[choice.cell]!.kind !== 'value') special += choice.weight;
    }
    if (!(special < all)) {
      issues.error(`${where}.${tableKey}`, 'bad-model', `The special codes beside the model take every record of ${target.path}; nothing is left for the model.`, tableKey === 'weights' ? 'Give the weight of the other records with "*".' : undefined);
      return undefined;
    }
    return base.choices.filter((choice) => choice.weight > 0 && cells[choice.cell]!.kind !== 'value').map((choice) => ({ choice, share: choice.weight / all, odds: choice.weight / (all - special) }));
  }

  private compileModel(target: Target, entry: VariableSpec | CaseSpec, model: ModelSpec, where: string, site: Site): Compiled | undefined {
    const { issues, engine } = this;
    const plan = target.plan;
    if (!isObject(model as unknown as Json) || !MODEL_TYPES.includes(model.type)) {
      issues.error(`${where}.type`, 'bad-model', `A model needs a "type": ${MODEL_TYPES.join(', ')}.`);
      return undefined;
    }
    const entryWhere = where.replace(/\.model$/, '');

    switch (model.type) {
      case 'logistic': {
        checkKeys(model, ['type', 'event', 'baseline', 'intercept', 'prevalence', 'terms'], where, issues);
        const base = this.baseMarginal(target, entry, entryWhere);
        if (!base) return undefined;
        let event = model.event !== undefined ? findLevel(plan, model.event) : undefined;
        if (model.event === undefined) {
          for (const candidate of [1, true, 'Yes', 'yes', 'Y'] as Level[]) {
            event = findLevel(plan, candidate);
            if (event && event.value !== undefined) break;
          }
        }
        if (!event || event.value === undefined) {
          issues.error(`${where}.event`, 'unknown-level', model.event !== undefined ? `${plan.model.path} has no level ${JSON.stringify(model.event)}.` : `Say which level the model predicts with "event".`, `Its levels: ${describeLevels(plan)}.`);
          return undefined;
        }
        const eventKey = valueKey(event.value);
        const choices = base.choices.map((choice) => ({ ...choice }));
        let e = choices.findIndex((choice) => (choice.value !== undefined ? valueKey(choice.value) === eventKey : choice.cell === event!.cell && plan.model.cells[choice.cell]!.type === 'const'));
        if (e < 0) {
          choices.push({ cell: event.cell, value: event.value, weight: 0 });
          e = choices.length - 1;
        }
        // The event may be one number of a range (0 and 1 declared as the whole numbers from 0 to 1):
        // the records without the event then take the other numbers of that range, not the event again.
        const home = plan.cells[event.cell]!;
        if (home.type === 'number') {
          const at = typeof event.value === 'number' ? event.value : home.backing && typeof event.value === 'string' ? home.backing.decode(event.value) : Number.NaN;
          const taken = NumSet.of(at);
          for (let i = 0; i < choices.length; i++) {
            const choice = choices[i]!;
            if (i === e || choice.cell !== event.cell || choice.value !== undefined) continue;
            const others = (choice.set ?? home.set).minus(taken);
            if (others.isEmpty) choice.weight = 0;
            else if (others.size === 1) {
              choice.value = home.backing ? home.backing.encode(others.hull[0]) : others.hull[0];
              delete choice.set;
            } else choice.set = others;
          }
        }
        // Special codes written beside the model keep their share of the records whatever the terms say. The model
        // decides among the substantive levels, so its probabilities are probabilities among those who answered.
        const kinds = plan.model.cells;
        let all = 0;
        let special = 0;
        let rest = 0;
        choices.forEach((choice, i) => {
          all += choice.weight;
          if (i === e) return;
          if (kinds[choice.cell]!.kind === 'value') rest += choice.weight;
          else special += choice.weight;
        });
        if (!(rest > 0)) {
          issues.error(
            where,
            'bad-model',
            `${plan.model.path} has no other substantive level for the records without the event.`,
            special > 0 ? 'Its special codes keep their own share of the records beside a model. If one of them stands for "no", reclassify it under "kinds".' : undefined,
          );
          return undefined;
        }
        const answered = 1 - special / all;
        const fixed = new Float64Array(choices.length);
        const share = new Float64Array(choices.length);
        choices.forEach((choice, i) => {
          if (i === e) return;
          if (kinds[choice.cell]!.kind === 'value') share[i] = (answered * choice.weight) / rest;
          else fixed[i] = choice.weight / all;
        });
        const marginal: Marginal = { id: engine.nextId(), choices: choices.map((choice) => ({ ...choice, weight: 1 })), isDefault: false };
        if (base.dist) marginal.dist = base.dist;
        const terms = compileTerms(site, model.terms, `${where}.terms`, 'oddsRatio');
        const given = (['baseline', 'intercept', 'prevalence'] as const).filter((key) => model[key] !== undefined);
        if (given.length !== 1) {
          issues.error(where, 'bad-model', 'A logistic model needs exactly one of "baseline" (probability in the reference group), "intercept" (log-odds) or "prevalence" (overall probability).');
          return undefined;
        }
        const level = given[0]!;
        const number = model[level]!;
        if (typeof number !== 'number' || !Number.isFinite(number) || (level !== 'intercept' && !(number > 0 && number < 1))) {
          issues.error(`${where}.${level}`, 'bad-model', level === 'intercept' ? 'intercept must be a number.' : `${level} must be a probability strictly between 0 and 1.`);
          return undefined;
        }
        const summary = [`logistic model for ${event.label}: ${level} ${number}`, ...terms.summary];
        if (special > 0) summary.push(`special codes beside the model keep ${percent(special / all)} of the records whatever the terms; the model decides among the others`);
        let holder: { intercept: number } = { intercept: level === 'intercept' ? number : logit(number) };
        let last = 0;
        let observe: Compiled['observe'];
        if (level === 'prevalence') {
          const calibration = this.calibration(target.path, `${percent(number)} with ${event.label}`, number, logit(number), (samples) => {
            // Find the intercept at which the average probability over the records equals the target.
            let lo = -40;
            let hi = 40;
            for (let i = 0; i < 80; i++) {
              const mid = (lo + hi) / 2;
              let sum = 0;
              for (const lp of samples) sum += expit(mid + lp);
              if (sum / samples.length < number) lo = mid;
              else hi = mid;
            }
            return (lo + hi) / 2;
          });
          holder = calibration;
          // The overall figure is a probability among those who answered: records that hold a substantive value (or the event itself).
          const eventKind = kinds[event.cell]!.kind;
          observe = (value) => {
            if (!calibration.samples || value === undefined) return;
            const kind = plan.kindOf(value);
            if (kind === 'value' || (kind === eventKind && valueKey(value) === eventKey)) calibration.samples.push(last);
          };
        }
        const weights = new Float64Array(choices.length);
        const out: Dynamic = { kind: 'dynamic', marginal, weights };
        const result: Compiled = {
          how: 'model',
          summary,
          select: (frame) => {
            last = terms.predictor(frame);
            const p = expit(holder.intercept + last);
            for (let i = 0; i < weights.length; i++) weights[i] = i === e ? answered * p : fixed[i]! + (1 - p) * share[i]!;
            return out;
          },
        };
        if (observe) {
          result.observe = observe;
          result.calibrated = { describe: `${percent(number)} with ${event.label}`, target: number, event: event.value };
        }
        return result;
      }

      case 'ordinal':
      case 'multinomial': {
        checkKeys(model, model.type === 'ordinal' ? ['type', 'baseline', 'terms'] : ['type', 'baseline', 'reference', 'levels'], where, issues);
        if (!isObject(model.baseline as Json) || Object.keys(model.baseline).length < 2) {
          issues.error(`${where}.baseline`, 'bad-model', '"baseline" gives the probabilities of the levels in the reference group: { "1": 0.5, "2": 0.3, "3": 0.2 }.');
          return undefined;
        }
        const levels: Array<{ key: string; cell: number; value: Json; p: number; label: string }> = [];
        let sum = 0;
        for (const [key, p] of Object.entries(model.baseline)) {
          const found = findLevel(plan, key);
          if (!found || found.value === undefined) {
            issues.error(`${where}.baseline.${key}`, 'unknown-level', `${plan.model.path} has no level ${JSON.stringify(key)}.`, `Its levels: ${describeLevels(plan)}.`);
            return undefined;
          }
          if (typeof p !== 'number' || !(p > 0) || !Number.isFinite(sum + p)) {
            issues.error(`${where}.baseline.${key}`, 'bad-probability', 'Baseline probabilities must be positive.');
            return undefined;
          }
          levels.push({ key, cell: found.cell, value: found.value, p, label: found.label });
          sum += p;
        }
        if (Math.abs(sum - 1) > 1e-6) issues.warning(`${where}.baseline`, 'probabilities-rescaled', `The baseline probabilities add up to ${Number(sum.toFixed(6))}, not 1; they are rescaled.`);
        for (const level of levels) level.p /= sum;
        // Special codes written beside the model come after the levels, each with its odds against the records that answered.
        const beside = this.codesBeside(target, entry, entryWhere);
        if (!beside) return undefined;
        const answering = levels.length;
        const marginal: Marginal = {
          id: engine.nextId(),
          choices: [...levels.map((level) => ({ cell: level.cell, value: level.value, weight: 1 })), ...beside.map((code) => ({ ...code.choice, weight: 1 }))],
          isDefault: false,
        };
        const weights = new Float64Array(answering + beside.length);
        const besideNote = beside.length > 0 ? [`special codes beside the model keep ${percent(beside.reduce((total, code) => total + code.share, 0))} of the records whatever the terms; the model decides among the others`] : [];
        const out: Dynamic = { kind: 'dynamic', marginal, weights };
        if (model.type === 'ordinal') {
          const terms = compileTerms(site, model.terms, `${where}.terms`, 'oddsRatio');
          const thresholds: number[] = [];
          let cumulative = 0;
          for (let j = 0; j < levels.length - 1; j++) {
            cumulative += levels[j]!.p;
            thresholds.push(logit(Math.min(Math.max(cumulative, 1e-12), 1 - 1e-12)));
          }
          // The probabilities of the levels add up to 1 in every record, so the odds of the codes beside them never change.
          beside.forEach((code, k) => {
            weights[answering + k] = code.odds;
          });
          return {
            how: 'model',
            summary: [`ordinal (proportional odds) model over ${levels.map((l) => l.label).join(' < ')}; reference ${levels.map((l) => percent(l.p)).join(', ')}`, ...terms.summary, ...besideNote],
            select: (frame) => {
              const lp = terms.predictor(frame);
              let previous = 0;
              for (let j = 0; j < answering; j++) {
                const upTo = j < thresholds.length ? expit(thresholds[j]! - lp) : 1;
                weights[j] = Math.max(upTo - previous, 0);
                previous = upTo;
              }
              return out;
            },
          };
        }
        const reference = model.reference !== undefined ? levels.findIndex((level) => valueKey(level.value) === valueKey(findLevel(plan, model.reference!)?.value ?? null)) : 0;
        if (reference < 0) {
          issues.error(`${where}.reference`, 'unknown-level', 'The reference level must be one of the baseline levels.');
          return undefined;
        }
        if (!isObject(model.levels as Json)) {
          issues.error(`${where}.levels`, 'bad-model', '"levels" gives the terms of each level other than the reference.');
          return undefined;
        }
        const predictors: Array<((frame: Frame) => number) | undefined> = levels.map(() => undefined);
        const summary = [`multinomial model; reference group ${levels.map((l) => `${l.label} ${percent(l.p)}`).join(', ')}; reference level ${levels[reference]!.label}`];
        for (const [key, list] of Object.entries(model.levels)) {
          const found = findLevel(plan, key);
          const index = found?.value !== undefined ? levels.findIndex((level) => valueKey(level.value) === valueKey(found.value!)) : -1;
          if (index < 0 || index === reference) {
            issues.error(`${where}.levels.${key}`, 'unknown-level', index === reference ? 'The reference level has no terms of its own.' : `"${key}" is not one of the baseline levels.`);
            continue;
          }
          const terms = compileTerms(site, list, `${where}.levels.${key}`, 'oddsRatio');
          predictors[index] = terms.predictor;
          summary.push(...terms.summary.map((line) => `${levels[index]!.label}: ${line}`));
        }
        summary.push(...besideNote);
        const odds = Float64Array.from(beside, (code) => code.odds);
        return {
          how: 'model',
          summary,
          select: (frame) => {
            let total = 0;
            for (let j = 0; j < answering; j++) {
              const predictor = predictors[j];
              // Beyond 700 the exponential is no longer a number; the level then takes practically every record anyway.
              const weight = levels[j]!.p * (predictor ? Math.exp(Math.min(predictor(frame), 700)) : 1);
              weights[j] = weight;
              total += weight;
            }
            for (let k = 0; k < odds.length; k++) weights[answering + k] = odds[k]! * total;
            return out;
          },
        };
      }

      default:
        break;
    }

    // Models of a number: the distribution of the numeric values changes from record to record.
    if (numericCells(plan).length === 0) {
      issues.error(where, 'not-numeric', `${plan.model.path} has no numeric values, so a ${model.type} model does not apply.`, `Its levels: ${describeLevels(plan)}.`);
      return undefined;
    }
    const beside = entry as Record<string, unknown>;
    const idle = distributionKeys().filter((key) => key !== 'min' && key !== 'max' && beside[key] !== undefined);
    if (idle.length > 0) {
      issues.error(
        entryWhere,
        'conflict',
        `The model gives the distribution of ${target.path}, so "${idle.join('", "')}" beside it would have no effect.`,
        'Beside a model of a number, "min" and "max" bound its values and "probabilities" gives the share of codes: { "-999": 0.02 }.',
      );
      return undefined;
    }
    const base = this.baseMarginal(target, entry, entryWhere);
    if (!base) return undefined;
    // The model draws the numbers of the ranges. A number with a share of its own beside the model (0 for "none",
    // a labelled code) keeps that share of the records whatever the terms say, and counts in an overall mean.
    // A labelled number that was given no share (0 for "none" beside 1 to 100) lies along the model's distribution like
    // the numbers of the ranges: in each record it takes the probability that the record's distribution gives it.
    const listedValues = new Set<string>();
    const listedCells = new Set<number>();
    for (const table of [beside.probabilities, beside.weights]) {
      if (table === undefined || !isObject(table as Json)) continue;
      for (const key of Object.keys(table as object)) {
        const found = key === '*' ? undefined : findLevel(plan, key);
        if (found?.value !== undefined) listedValues.add(valueKey(found.value));
        else if (found) listedCells.add(found.cell);
      }
    }
    /** The one value of a choice, if it has one (a labelled number, or a number singled out of a range). */
    const fixedOf = (choice: Marginal['choices'][number]): Json | undefined => {
      const cell = plan.cells[choice.cell]!;
      return choice.value !== undefined ? choice.value : cell.type === 'const' ? cell.cell.value : undefined;
    };
    const numberOf = (choice: Marginal['choices'][number], fixed: Json): number => {
      const cell = plan.cells[choice.cell]!;
      return typeof fixed === 'number' ? fixed : cell.type === 'number' && cell.backing && typeof fixed === 'string' ? cell.backing.decode(fixed) : Number.NaN;
    };
    const along = new Uint8Array(base.choices.length);
    let lying = 0;
    let ranges = 0;
    base.choices.forEach((choice, at) => {
      if (!(choice.weight > 0) || plan.model.cells[choice.cell]!.kind !== 'value') return;
      const fixed = fixedOf(choice);
      if (fixed === undefined) {
        if (plan.cells[choice.cell]!.type !== 'number' || listedCells.has(choice.cell)) return;
        ranges++;
      } else if (listedValues.has(valueKey(fixed)) || Number.isNaN(numberOf(choice, fixed))) return;
      along[at] = 1;
      lying++;
    });
    const shared = ranges > 0 && lying > 1;
    let drawn = 0;
    let held = 0;
    let heldSum = 0;
    base.choices.forEach((choice, at) => {
      if (!(choice.weight > 0) || plan.model.cells[choice.cell]!.kind !== 'value') return;
      const fixed = fixedOf(choice);
      if (fixed === undefined) {
        if (plan.cells[choice.cell]!.type === 'number') drawn += choice.weight;
        return;
      }
      const x = numberOf(choice, fixed);
      if (Number.isNaN(x)) return;
      if (shared && along[at]) {
        drawn += choice.weight;
        return;
      }
      held += choice.weight;
      heldSum += choice.weight * x;
    });
    if (!(drawn > 0)) {
      issues.error(entryWhere, 'conflict', `What is written beside the model decides every value of ${target.path}; nothing is left for the model to draw.`, 'Beside a model, list only the codes that keep a share of their own.');
      return undefined;
    }
    /** The mean that the model's own values need for all the numbers of the variable to have the mean `overall`. */
    const ownMean = (overall: number): number => (overall * (drawn + held) - heldSum) / drawn;
    const unreachable = (overall: number): string =>
      `The numbers that keep a share of their own beside the model give ${target.path} a mean of ${Number((heldSum / (drawn + held)).toPrecision(6))} already, so an overall mean of ${overall} cannot be reached with positive values.`;
    const heldNote = held > 0 ? [`numbers with a share of their own beside the model keep ${percent(held / (drawn + held))} of the substantive records whatever the terms; an overall mean counts them`] : [];
    const out: Dynamic = { kind: 'dynamic', marginal: base };
    if (shared) out.along = along;
    let last = 0;
    const observed = (calibration: Calibration): Compiled['observe'] => (value) => {
      if (calibration.samples && value !== undefined && plan.kindOf(value) === 'value') calibration.samples.push(last);
    };
    const positive = (key: string, value: unknown): value is number => {
      if (typeof value === 'number' && value > 0 && Number.isFinite(value)) return true;
      issues.error(`${where}.${key}`, 'bad-model', `${key} must be a positive number.`);
      return false;
    };

    if (model.type === 'linear') {
      checkKeys(model, ['type', 'intercept', 'baseline', 'mean', 'terms', 'sd', 'link'], where, issues);
      const log = model.link === 'log';
      if (model.link !== undefined && model.link !== 'identity' && model.link !== 'log') {
        issues.error(`${where}.link`, 'bad-model', 'link is "identity" or "log".');
        return undefined;
      }
      if (!positive('sd', model.sd)) return undefined;
      const sd = model.sd;
      const terms = compileTerms(site, model.terms, `${where}.terms`, log ? 'ratio' : 'beta');
      const given = (['intercept', 'baseline', 'mean'] as const).filter((key) => model[key] !== undefined);
      if (given.length !== 1 || typeof model[given[0]!] !== 'number' || !Number.isFinite(model[given[0]!])) {
        issues.error(where, 'bad-model', 'A linear model needs exactly one of "intercept" (value in the reference group) or "mean" (overall mean).');
        return undefined;
      }
      const level = given[0]!;
      const number = model[level]!;
      if (log && level !== 'intercept' && !(number > 0)) {
        issues.error(`${where}.${level}`, 'bad-model', `With a log link, ${level} must be positive.`);
        return undefined;
      }
      // An overall mean is the mean of all the numbers of the variable: the model's own values make up what the others leave.
      const own = level === 'mean' ? ownMean(number) : number;
      if (log && level === 'mean' && !(own > 0)) {
        issues.error(`${where}.mean`, 'bad-model', unreachable(number));
        return undefined;
      }
      let holder: { intercept: number } = { intercept: log && level !== 'intercept' ? Math.log(own) : own };
      const result: Compiled = {
        how: 'model',
        summary: [
          `linear model${log ? ' of the logarithm' : ''}: ${level === 'mean' ? 'overall mean' : log && level === 'baseline' ? 'median in the reference group' : 'intercept'} ${number}, residual sd ${sd}`,
          ...terms.summary,
          ...(level === 'mean' ? heldNote : []),
        ],
        select: (frame) => {
          last = terms.predictor(frame);
          const mu = within(holder.intercept + last, -Number.MAX_VALUE, Number.MAX_VALUE);
          out.dist = log ? lognormal(mu, sd) : normal(mu, sd);
          return out;
        },
      };
      if (level === 'mean') {
        const calibration = this.calibration(target.path, `mean ${number}`, number, holder.intercept, (samples) => {
          if (!log) return own - samples.reduce((a, b) => a + b, 0) / samples.length;
          return Math.log(own) - (sd * sd) / 2 - logMeanExp(samples);
        });
        holder = calibration;
        result.observe = observed(calibration);
        result.calibrated = { describe: `mean ${number}`, target: number };
      }
      return result;
    }

    if (model.type === 'poisson' || model.type === 'negbinomial') {
      checkKeys(model, ['type', 'baseline', 'intercept', 'mean', 'terms', 'dispersion'], where, issues);
      const terms = compileTerms(site, model.terms, `${where}.terms`, 'rateRatio');
      const given = (['baseline', 'intercept', 'mean'] as const).filter((key) => model[key] !== undefined);
      if (given.length !== 1 || typeof model[given[0]!] !== 'number' || !Number.isFinite(model[given[0]!])) {
        issues.error(where, 'bad-model', 'A count model needs exactly one of "baseline" (mean count in the reference group), "intercept" (its logarithm) or "mean" (overall mean).');
        return undefined;
      }
      const level = given[0]!;
      const number = model[level]!;
      if (level !== 'intercept' && !positive(level, number)) return undefined;
      let size: number | undefined;
      if (model.type === 'negbinomial') {
        if (!positive('dispersion', model.dispersion)) return undefined;
        if (model.dispersion < MIN_DISPERSION) {
          issues.error(`${where}.dispersion`, 'bad-model', `dispersion must be at least ${MIN_DISPERSION}: with ${model.dispersion} the variance (mean + mean² / dispersion) is beyond any count.`);
          return undefined;
        }
        size = model.dispersion;
      } else if (model.dispersion !== undefined) {
        // A key that would be ignored is an error, like any key that does not belong to the model.
        issues.error(`${where}.dispersion`, 'unknown-key', 'A Poisson model has no "dispersion": its variance is its mean.', 'For counts that vary more than that, use "type": "negbinomial".');
        return undefined;
      }
      // An overall mean is the mean of all the numbers of the variable: the model's own values make up what the others leave.
      const own = level === 'mean' ? ownMean(number) : number;
      if (level === 'mean' && !(own > 0)) {
        issues.error(`${where}.mean`, 'bad-model', unreachable(number));
        return undefined;
      }
      let holder: { intercept: number } = { intercept: level === 'intercept' ? number : Math.log(own) };
      const result: Compiled = {
        how: 'model',
        summary: [
          `${model.type === 'poisson' ? 'Poisson' : 'negative binomial'} model: ${level === 'mean' ? 'overall mean' : level === 'baseline' ? 'mean in the reference group' : 'log mean'} ${number}${size !== undefined ? `, dispersion ${size}` : ''}`,
          ...terms.summary,
          ...(level === 'mean' ? heldNote : []),
        ],
        select: (frame) => {
          last = terms.predictor(frame);
          out.dist = countDistribution(countMean(holder.intercept + last), size);
          return out;
        },
      };
      if (level === 'mean') {
        const calibration = this.calibration(target.path, `mean ${number}`, number, holder.intercept, (samples) => Math.log(own) - logMeanExp(samples));
        holder = calibration;
        result.observe = observed(calibration);
        result.calibrated = { describe: `mean ${number}`, target: number };
      }
      return result;
    }

    // Survival.
    const survival = model as SurvivalModel;
    checkKeys(survival, ['type', 'shape', 'median', 'scale', 'terms'], where, issues);
    const shape = survival.shape === undefined ? 1 : survival.shape;
    if (!positive('shape', shape)) return undefined;
    if ((survival.median === undefined) === (survival.scale === undefined)) {
      issues.error(where, 'bad-model', 'A survival model needs either "median" (median time in the reference group) or "scale".');
      return undefined;
    }
    const given = survival.scale !== undefined ? 'scale' : 'median';
    if (!positive(given, survival[given])) return undefined;
    const scale = survival.scale ?? survival.median! / Math.LN2 ** (1 / shape);
    if (!(scale > 0 && scale < Infinity)) {
      issues.error(`${where}.shape`, 'bad-model', `With shape ${shape} and median ${survival.median}, the scale of the Weibull distribution is beyond what a number can hold; give a larger shape.`);
      return undefined;
    }
    const terms = compileTerms(site, survival.terms, `${where}.terms`, 'hazardRatio');
    return {
      how: 'model',
      summary: [`time to event: Weibull baseline (shape ${shape}, median ${Number((scale * Math.LN2 ** (1 / shape)).toPrecision(4))} in the reference group), proportional hazards`, ...terms.summary],
      select: (frame) => {
        // Multiplying the hazard by exp(lp) divides the Weibull scale by exp(lp / shape).
        out.dist = weibull(shape, within(scale * Math.exp(-terms.predictor(frame) / shape), 1e-300, 1e300));
        return out;
      },
    };
  }

  // -------------------------------------------------------------------------------------------
  // List lengths
  // -------------------------------------------------------------------------------------------

  private compileCount(array: ArrayPlan, spec: number | CountSpec, where: string, site: Site): { fn: CountFn; summary: string } | undefined {
    const { issues } = this;
    if (typeof spec === 'number') {
      if (!Number.isInteger(spec) || spec < 0) {
        issues.error(where, 'bad-count', 'A count is a whole number, zero or more.');
        return undefined;
      }
      return { fn: () => spec, summary: `${spec} entr${spec === 1 ? 'y' : 'ies'}` };
    }
    if (!isObject(spec as Json)) {
      issues.error(where, 'bad-count', 'count is a number or an object such as { "dist": "poisson", "mean": 2 } or { "equals": "parity" }.');
      return undefined;
    }
    checkKeys(spec, COUNT_KEYS, where, issues);
    // "when" belongs to a case (a case is compiled without it): here it would be passed over in silence.
    if ((spec as { when?: unknown }).when !== undefined) {
      issues.error(`${where}.when`, 'bad-count', '"when" belongs to a case: { "cases": [{ "when": { … }, "mean": 3 }, { "mean": 1 }] }.');
    }
    if (spec.cases !== undefined) {
      if (!Array.isArray(spec.cases)) {
        issues.error(`${where}.cases`, 'bad-cases', '"cases" is a list.');
        return undefined;
      }
      // The cases of a count are complete in themselves: a key beside them would be passed over in silence, too.
      const beside = COUNT_KEYS.filter((key) => key !== 'cases' && key !== 'when' && (spec as Record<string, unknown>)[key] !== undefined);
      if (beside.length > 0) {
        issues.error(where, 'bad-count', `Beside "cases", "${beside.join('", "')}" would have no effect on the number of entries.`, 'Put it into the cases: a last case without "when" covers the records that no other case does.');
      }
      const compiled: Array<{ test: Test | undefined; fn: CountFn }> = [];
      const lines: string[] = [];
      spec.cases.forEach((item, i) => {
        if (!isObject(item as unknown as Json)) {
          issues.error(`${where}.cases[${i}]`, 'bad-case', 'A case is an object with "when" and a count, e.g. { "when": { "parity": 0 }, "equals": "parity" }.');
          return;
        }
        const { when, ...rest } = item;
        const inner = this.compileCount(array, rest, `${where}.cases[${i}]`, site);
        if (!inner) return;
        compiled.push({ test: when === undefined ? undefined : compileCondition(site, when, `${where}.cases[${i}].when`), fn: inner.fn });
        lines.push(`${when === undefined ? 'otherwise' : `when ${describeCondition(when)}`}: ${inner.summary}`);
      });
      return {
        summary: lines.join('; '),
        fn: (frame, gen, min, max) => {
          for (const item of compiled) if (!item.test || item.test(frame)) return item.fn(frame, gen, min, max);
          return Number.NaN;
        },
      };
    }
    if (spec.equals !== undefined) {
      const ref = typeof spec.equals === 'string' ? refer(site, spec.equals, `${where}.equals`) : undefined;
      if (!ref) {
        if (typeof spec.equals !== 'string') issues.error(`${where}.equals`, 'bad-count', '"equals" names a variable.');
        return undefined;
      }
      const numeric = numericReader(ref);
      return { fn: (frame) => numeric(frame), summary: `as many entries as ${spec.equals}` };
    }
    if (spec.formula !== undefined) {
      const evaluate = this.formula(spec.formula, `${where}.formula`, site);
      if (!evaluate) return undefined;
      return {
        summary: `= ${spec.formula}`,
        fn: (frame) => {
          const value = evaluate(frame);
          return typeof value === 'number' ? value : Number.NaN;
        },
      };
    }
    if (spec.probabilities !== undefined) {
      if (!isObject(spec.probabilities as unknown as Json)) {
        issues.error(`${where}.probabilities`, 'bad-count', 'Count probabilities map whole numbers to probabilities: { "0": 0.2, "1": 0.5, "2": 0.3 }.');
        return undefined;
      }
      const points: Array<[number, number]> = [];
      for (const [key, p] of Object.entries(spec.probabilities)) {
        const n = Number(key);
        if (!Number.isInteger(n) || n < 0 || typeof p !== 'number' || !(p >= 0)) {
          issues.error(`${where}.probabilities.${key}`, 'bad-count', 'Count probabilities map whole numbers to probabilities: { "0": 0.2, "1": 0.5, "2": 0.3 }.');
          return undefined;
        }
        points.push([n, p]);
      }
      points.sort((a, b) => a[0] - b[0]);
      return {
        summary: points.map(([n, p]) => `${n}: ${percent(p)}`).join(', '),
        fn: (_frame, gen, min, max) => {
          let total = 0;
          for (const [n, p] of points) if (n >= min && n <= max) total += p;
          if (!(total > 0)) return Number.NaN;
          let target = gen.rng.next() * total;
          for (const [n, p] of points) {
            if (n < min || n > max) continue;
            target -= p;
            if (target < 0) return n;
          }
          return points[points.length - 1]![0];
        },
      };
    }
    const built = buildDistribution(spec, { path: where, issues, integers: true, lo: array.model.minItems, hi: array.model.maxItems });
    if (!built) return undefined;
    const dist = built.dist;
    if (!dist) {
      const lo = built.min ?? 0;
      const hi = built.max ?? Infinity;
      return {
        summary: built.label,
        fn: (_frame, gen, min, max) => {
          const a = Math.max(min, Math.ceil(lo));
          const b = Math.min(max, Math.floor(hi));
          return Number.isFinite(b) && b >= a ? a + gen.rng.int(b - a + 1) : Number.NaN;
        },
      };
    }
    const cache = new Map<string, Truncated>();
    return {
      summary: built.label,
      fn: (_frame, gen, min, max) => {
        const lo = Math.max(min, Math.ceil(built.min ?? -Infinity));
        const hi = Math.min(max, Math.floor(built.max ?? Infinity));
        if (lo > hi) return Number.NaN;
        const key = `${lo}:${hi}`;
        let truncated = cache.get(key);
        if (!truncated) {
          truncated = dist.discrete ? truncate(dist, lo, hi) : truncateRounded(dist, lo, hi);
          if (cache.size > 256) cache.clear();
          cache.set(key, truncated);
        }
        return truncated.mass > 0 ? truncated.quantile(gen.rng.next()) : Number.NaN;
      },
    };
  }

  // -------------------------------------------------------------------------------------------
  // Latent variables
  // -------------------------------------------------------------------------------------------

  private readonly pendingLatents: Array<{ name: string; record: RecordPlan; index: number; spec: LatentSpec; where: string }> = [];

  /** Split `pregnancies[].frailty` into the record it belongs to and its own name. */
  private latentHome(full: string): { record: RecordPlan; name: string } | undefined {
    const cut = full.lastIndexOf('.');
    if (cut < 0) return { record: this.engine.root, name: full };
    const record = this.registry.records.get(full.slice(0, cut));
    return record ? { record, name: full.slice(cut + 1) } : undefined;
  }

  private declareLatents(): void {
    const { spec, issues } = this;
    if (spec.latent === undefined) return;
    if (!isObject(spec.latent as Json)) {
      issues.error('latent', 'bad-latent', '"latent" maps names of helper variables to their specification.');
      return;
    }
    for (const [full, entry] of Object.entries(spec.latent)) {
      const where = `latent.${full}`;
      const home = this.latentHome(full);
      if (!home || !isObject(entry as Json)) {
        issues.error(where, 'bad-latent', home ? 'A latent variable needs a specification, e.g. { "dist": "normal", "mean": 0, "sd": 1 }.' : `No list or group "${full.slice(0, full.lastIndexOf('.'))}" in the schema.`);
        continue;
      }
      if (home.record.model.byName.has(home.name)) {
        issues.error(where, 'name-clash', `"${home.name}" is already a variable of the schema; choose another name for the latent variable.`);
        continue;
      }
      checkKeys(entry, LATENT_KEYS.filter((key) => key !== 'when'), where, issues);
      const index = home.record.latents.length;
      home.record.latents.push({ name: home.name, parents: [], draw: () => undefined });
      let names = this.registry.latents.get(home.record);
      if (!names) this.registry.latents.set(home.record, (names = new Map()));
      names.set(home.name, index);
      this.pendingLatents.push({ name: home.name, record: home.record, index, spec: entry, where });
    }
  }

  private compileLatents(): void {
    for (const pending of this.pendingLatents) {
      const node = pending.record.model.variables.length + pending.index;
      const site: Site = { registry: this.registry, issues: this.issues, scope: pending.record, owner: node, reads: new Set() };
      const draw = this.guarded(pending.where, () => this.compileLatent(pending.spec, pending.where, site));
      if (draw) pending.record.latents[pending.index]!.draw = draw;
    }
  }

  private compileLatent(spec: LatentSpec, where: string, site: Site): ((frame: Frame, gen: Gen) => Json | undefined) | undefined {
    const { issues } = this;
    if (spec.cases !== undefined) {
      if (!Array.isArray(spec.cases)) {
        issues.error(`${where}.cases`, 'bad-cases', '"cases" is a list.');
        return undefined;
      }
      const compiled: Array<{ test: Test | undefined; draw: (frame: Frame, gen: Gen) => Json | undefined }> = [];
      spec.cases.forEach((item, i) => {
        if (!isObject(item as unknown as Json)) {
          issues.error(`${where}.cases[${i}]`, 'bad-case', 'A case is an object with "when" and a specification.');
          return;
        }
        const { when, ...rest } = item;
        const draw = this.compileLatent(rest, `${where}.cases[${i}]`, site);
        if (draw) compiled.push({ test: when === undefined ? undefined : compileCondition(site, when, `${where}.cases[${i}].when`), draw });
      });
      return (frame, gen) => {
        for (const item of compiled) if (!item.test || item.test(frame)) return item.draw(frame, gen);
        return undefined;
      };
    }
    if (spec.value !== undefined) {
      const value = spec.value;
      return () => value;
    }
    if (spec.formula !== undefined) {
      const evaluate = this.formula(spec.formula, `${where}.formula`, site);
      return evaluate ? (frame) => evaluate(frame) as Json | undefined : undefined;
    }
    if (spec.model !== undefined) return this.compileLatentModel(spec.model, `${where}.model`, site);
    const table = spec.values ?? spec.probabilities;
    if (table !== undefined) {
      const choices = freeChoices(table);
      if (!choices) {
        issues.error(where, 'bad-latent', 'Give values as a list, or as an object of values with weights.');
        return undefined;
      }
      const total = choices.reduce((sum, choice) => sum + choice.weight, 0);
      if (!(total > 0)) {
        issues.error(where, 'bad-latent', 'The weights of the values are all zero: nothing is left to draw.');
        return undefined;
      }
      return (_frame, gen) => {
        let target = gen.rng.next() * total;
        for (const choice of choices) {
          target -= choice.weight;
          if (target < 0) return choice.value;
        }
        return choices[choices.length - 1]!.value;
      };
    }
    const built = buildDistribution(spec, { path: where, issues, integers: false, lo: -Infinity, hi: Infinity });
    if (!built) return undefined;
    if (!built.dist) {
      issues.error(where, 'bad-latent', 'A latent variable needs a distribution, values, a formula or cases.');
      return undefined;
    }
    const truncated = truncate(built.dist, built.min ?? -Infinity, built.max ?? Infinity);
    if (!(truncated.mass > 0)) {
      issues.error(where, 'bad-latent', 'The distribution has no probability between min and max.');
      return undefined;
    }
    return (_frame, gen) => truncated.quantile(gen.rng.next());
  }

  /**
   * A model for a latent variable: an unobserved event time with hazard ratios, an unmeasured
   * trait that depends on measured ones. No schema bounds the value, so nothing is truncated;
   * and since nothing of it is written out, there is no overall figure to fit it to.
   */
  private compileLatentModel(model: ModelSpec, where: string, site: Site): ((frame: Frame, gen: Gen) => Json | undefined) | undefined {
    const { issues } = this;
    const types = ['logistic', 'linear', 'poisson', 'negbinomial', 'survival'];
    if (!isObject(model as unknown as Json) || !types.includes(model.type)) {
      issues.error(`${where}.type`, 'bad-model', `A model for a latent variable needs a "type": ${types.join(', ')}.`);
      return undefined;
    }
    const positive = (key: string, value: unknown): value is number => {
      if (typeof value === 'number' && value > 0 && Number.isFinite(value)) return true;
      issues.error(`${where}.${key}`, 'bad-model', `${key} must be a positive number.`);
      return false;
    };
    const start = (keys: readonly string[], what: string): { key: string; value: number } | undefined => {
      const record = model as unknown as Record<string, unknown>;
      if (record.prevalence !== undefined || record.mean !== undefined) {
        issues.error(where, 'bad-model', `An overall figure ("${record.prevalence !== undefined ? 'prevalence' : 'mean'}") cannot be asked of a latent variable; give ${what}.`);
        return undefined;
      }
      const given = keys.filter((key) => record[key] !== undefined);
      if (given.length !== 1 || typeof record[given[0]!] !== 'number' || !Number.isFinite(record[given[0]!] as number)) {
        issues.error(where, 'bad-model', `The model needs ${what}.`);
        return undefined;
      }
      return { key: given[0]!, value: record[given[0]!] as number };
    };

    if (model.type === 'logistic') {
      checkKeys(model, ['type', 'baseline', 'intercept', 'prevalence', 'terms'], where, issues);
      const from = start(['baseline', 'intercept'], '"baseline" (probability in the reference group) or "intercept"');
      if (!from) return undefined;
      if (from.key === 'baseline' && !(from.value > 0 && from.value < 1)) {
        issues.error(`${where}.baseline`, 'bad-model', 'baseline must be a probability strictly between 0 and 1.');
        return undefined;
      }
      const intercept = from.key === 'baseline' ? logit(from.value) : from.value;
      const terms = compileTerms(site, model.terms, `${where}.terms`, 'oddsRatio');
      return (frame, gen) => (gen.rng.next() < expit(intercept + terms.predictor(frame)) ? 1 : 0);
    }
    if (model.type === 'linear') {
      checkKeys(model, ['type', 'intercept', 'baseline', 'mean', 'terms', 'sd', 'link'], where, issues);
      if (model.link !== undefined && model.link !== 'identity' && model.link !== 'log') {
        issues.error(`${where}.link`, 'bad-model', 'link is "identity" or "log".');
        return undefined;
      }
      const log = model.link === 'log';
      if (!positive('sd', model.sd)) return undefined;
      const sd = model.sd;
      const from = start(['intercept', 'baseline'], '"intercept" (or, with a log link, "baseline": the median in the reference group)');
      if (!from) return undefined;
      if (log && from.key === 'baseline' && !(from.value > 0)) {
        issues.error(`${where}.baseline`, 'bad-model', 'With a log link, baseline must be positive.');
        return undefined;
      }
      const intercept = log && from.key === 'baseline' ? Math.log(from.value) : from.value;
      const terms = compileTerms(site, model.terms, `${where}.terms`, log ? 'ratio' : 'beta');
      return (frame, gen) => {
        const mu = within(intercept + terms.predictor(frame), -Number.MAX_VALUE, Number.MAX_VALUE);
        return (log ? lognormal(mu, sd) : normal(mu, sd)).quantile(gen.rng.next());
      };
    }
    if (model.type === 'poisson' || model.type === 'negbinomial') {
      checkKeys(model, ['type', 'baseline', 'intercept', 'mean', 'terms', 'dispersion'], where, issues);
      const from = start(['baseline', 'intercept'], '"baseline" (mean count in the reference group) or "intercept"');
      if (!from) return undefined;
      if (from.key === 'baseline' && !positive('baseline', from.value)) return undefined;
      let size: number | undefined;
      if (model.type === 'negbinomial') {
        if (!positive('dispersion', model.dispersion)) return undefined;
        if (model.dispersion < MIN_DISPERSION) {
          issues.error(`${where}.dispersion`, 'bad-model', `dispersion must be at least ${MIN_DISPERSION}: with ${model.dispersion} the variance (mean + mean² / dispersion) is beyond any count.`);
          return undefined;
        }
        size = model.dispersion;
      } else if (model.dispersion !== undefined) {
        issues.error(`${where}.dispersion`, 'unknown-key', 'A Poisson model has no "dispersion": its variance is its mean.', 'For counts that vary more than that, use "type": "negbinomial".');
        return undefined;
      }
      const intercept = from.key === 'baseline' ? Math.log(from.value) : from.value;
      const terms = compileTerms(site, model.terms, `${where}.terms`, 'rateRatio');
      return (frame, gen) => countDistribution(countMean(intercept + terms.predictor(frame)), size).quantile(gen.rng.next());
    }
    const survival = model as SurvivalModel;
    checkKeys(survival, ['type', 'shape', 'median', 'scale', 'terms'], where, issues);
    const shape = survival.shape === undefined ? 1 : survival.shape;
    if (!positive('shape', shape)) return undefined;
    if ((survival.median === undefined) === (survival.scale === undefined)) {
      issues.error(where, 'bad-model', 'A survival model needs either "median" (median time in the reference group) or "scale".');
      return undefined;
    }
    const given = survival.scale !== undefined ? 'scale' : 'median';
    if (!positive(given, survival[given])) return undefined;
    const scale = survival.scale ?? survival.median! / Math.LN2 ** (1 / shape);
    if (!(scale > 0 && scale < Infinity)) {
      issues.error(`${where}.shape`, 'bad-model', `With shape ${shape} and median ${survival.median}, the scale of the Weibull distribution is beyond what a number can hold; give a larger shape.`);
      return undefined;
    }
    const terms = compileTerms(site, survival.terms, `${where}.terms`, 'hazardRatio');
    // Multiplying the hazard by exp(lp) divides the Weibull scale by exp(lp / shape).
    return (frame, gen) => weibull(shape, within(scale * Math.exp(-terms.predictor(frame) / shape), 1e-300, 1e300)).quantile(gen.rng.next());
  }

  // -------------------------------------------------------------------------------------------
  // Joint tables
  // -------------------------------------------------------------------------------------------

  private applyJoint(): void {
    const { spec, issues, engine } = this;
    if (spec.joint === undefined) return;
    if (!Array.isArray(spec.joint)) {
      issues.error('joint', 'bad-joint', '"joint" is a list of tables.');
      return;
    }
    spec.joint.forEach((table: JointSpec, t) => this.guarded(`joint[${t}]`, () => {
      const where = `joint[${t}]`;
      if (!isObject(table as unknown as Json) || !Array.isArray(table.variables) || table.variables.length < 1) {
        issues.error(where, 'bad-joint', 'A joint table needs "variables" and "table" (or "rows").');
        return;
      }
      checkKeys(table, ['variables', 'table', 'rows', 'note'], where, issues);
      const targets: Target[] = [];
      for (const path of table.variables) {
        if (typeof path !== 'string') issues.error(`${where}.variables`, 'bad-joint', '"variables" lists the paths of the variables of the table, as text.');
        const target = typeof path === 'string' ? this.registry.target(path, `${where}.variables`, issues) : undefined;
        if (!target) return;
        if (!target.isVariable || (targets.length > 0 && target.scope !== targets[0]!.scope)) {
          issues.error(`${where}.variables`, 'bad-joint', 'The variables of a joint table must be variables of the same record (all at the top level, or all fields of the same list entry).');
          return;
        }
        if (this.taken.has(target.path)) {
          issues.error(`${where}.variables`, 'conflict', `${target.path} is already determined by ${this.taken.get(target.path)}.`);
          return;
        }
        if (targets.includes(target)) {
          issues.error(`${where}.variables`, 'bad-joint', `${target.path} is listed twice.`);
          return;
        }
        targets.push(target);
      }
      if (Array.isArray(table.table) && Array.isArray(table.rows)) {
        issues.error(where, 'bad-joint', 'Give the rows under "table" (as objects) or under "rows" (as arrays), not under both.');
        return;
      }
      // Rows as arrays of cells with a weight.
      const rows: Array<{ cells: unknown[]; weight: number }> = [];
      const weightOf = (value: unknown, here: string): number | undefined => {
        if (typeof value === 'number' && value >= 0 && Number.isFinite(value)) return value;
        issues.error(here, 'bad-joint', 'Each row needs a weight (a number, zero or more).');
        return undefined;
      };
      if (Array.isArray(table.table)) {
        table.table.forEach((row, r) => {
          const here = `${where}.table[${r}]`;
          if (!isObject(row as Json)) {
            issues.error(here, 'bad-joint', 'A row is an object: one key per variable, and the weight under "p".');
            return;
          }
          const weightKeys = ['p', 'weight', 'n', 'count', 'probability'].filter((key) => key in row && !table.variables.includes(key));
          const weightKey = weightKeys[0];
          // A key that is neither a variable of the table nor its weight would be a column the table does not have.
          const extra = Object.keys(row).filter((key) => !table.variables.includes(key) && !weightKeys.includes(key) && key !== 'note');
          if (extra.length > 0) {
            const hint = didYouMean(extra[0]!, table.variables) || `A row holds the variables of the table (${table.variables.join(', ')}) and its weight under "p", "weight", "n" or "count".`;
            issues.error(`${here}.${extra[0]}`, 'unknown-key', `Unknown key "${extra[0]}" in a row of the table.`, hint);
          }
          if (weightKeys.length > 1) issues.error(here, 'bad-joint', `The row gives its weight twice ("${weightKeys.join('" and "')}").`, 'Keep one of them.');
          const weight = weightOf(weightKey ? row[weightKey] : undefined, here);
          const missing = table.variables.filter((name) => !(name in row));
          if (missing.length > 0) issues.error(here, 'bad-joint', `The row has no value for ${missing.join(', ')}.`);
          if (weight === undefined || missing.length > 0 || extra.length > 0 || weightKeys.length > 1) return;
          rows.push({ cells: table.variables.map((name) => row[name]), weight });
        });
      } else if (Array.isArray(table.rows)) {
        table.rows.forEach((row, r) => {
          const here = `${where}.rows[${r}]`;
          if (!Array.isArray(row) || row.length !== targets.length + 1) {
            issues.error(here, 'bad-joint', `A row lists one value per variable and then the weight (${targets.length + 1} items).`);
            return;
          }
          const weight = weightOf(row[row.length - 1], here);
          if (weight !== undefined) rows.push({ cells: row.slice(0, -1), weight });
        });
      } else {
        issues.error(where, 'bad-joint', 'A joint table needs "table" (rows as objects) or "rows" (rows as arrays).');
        return;
      }
      const total = rows.reduce((sum, row) => sum + row.weight, 0);
      if (rows.length === 0 || !(total > 0)) {
        if (rows.length > 0) issues.error(where, 'bad-joint', 'The weights of the rows are all zero.');
        else if ((table.table ?? table.rows ?? []).length === 0) issues.error(where, 'bad-joint', 'The table has no rows.');
        return;
      }
      // One marginal per variable and row.
      const marginals: Marginal[][] = [];
      let failed = false;
      targets.forEach((target, k) => {
        const own = (spec.variables?.[target.path] ?? {}) as Record<string, unknown>;
        const ownDistribution: Record<string, unknown> = {};
        for (const key of distributionKeys()) if (own[key] !== undefined) ownDistribution[key] = own[key];
        const perRow: Marginal[] = [];
        rows.forEach((row, r) => {
          const cell = row.cells[k];
          const here = `${where}.${Array.isArray(table.table) ? 'table' : 'rows'}[${r}]`;
          let input: MarginalInput;
          let within: { min?: number | string; max?: number | string } | undefined;
          if (isObject(cell as Json)) {
            const range = cell as { min?: number | string; max?: number | string };
            if (range.min === undefined && range.max === undefined) {
              issues.error(here, 'bad-joint', `The cell for ${target.path} is neither a level nor a range ({ "min": …, "max": … }).`);
              failed = true;
              return;
            }
            // Within the range, along the variable's own distribution (whatever its family, its own min and max
            // included), which the range cuts; evenly when it has none.
            input = { ...(ownDistribution as MarginalInput) };
            within = {};
            if (range.min !== undefined) within.min = range.min;
            if (range.max !== undefined) within.max = range.max;
          } else {
            input = { value: cell as Level };
          }
          const built = buildMarginal(engine, target.plan, input, here, issues, within);
          if (!built) {
            failed = true;
            return;
          }
          perRow.push(built.marginal);
        });
        marginals.push(perRow);
      });
      if (failed) return;
      const record = targets[0]!.scope;
      const latentIndex = record.latents.length;
      const weights = rows.map((row) => row.weight);
      record.latents.push({
        name: `row of joint table ${t + 1}`,
        parents: [],
        draw: (_frame, gen) => {
          let target = gen.rng.next() * total;
          for (let r = 0; r < weights.length; r++) {
            target -= weights[r]!;
            if (target < 0) return r;
          }
          return weights.length - 1;
        },
      });
      const node = record.model.variables.length + latentIndex;
      targets.forEach((target, k) => {
        const perRow = marginals[k]!;
        const source: Source = target.plan.source ?? { parents: [] };
        source.parents = [...source.parents, node];
        source.select = (frame) => perRow[frame.latents[latentIndex] as number] ?? target.plan.defaultMarginal;
        target.plan.source = source;
        this.taken.set(target.path, `joint table ${t + 1}`);
        const note = this.note(target.path);
        note.how = 'joint';
        note.summary = [`joint table ${t + 1} with ${table.variables.filter((name) => name !== target.path).join(', ') || 'itself'} (${rows.length} rows)`];
      });
    }));
  }

  // -------------------------------------------------------------------------------------------
  // Correlations
  // -------------------------------------------------------------------------------------------

  private applyCorrelations(): void {
    const { spec, issues } = this;
    if (spec.correlations === undefined) return;
    if (!Array.isArray(spec.correlations)) {
      issues.error('correlations', 'bad-correlations', '"correlations" is a list of blocks.');
      return;
    }
    const used = new Map<string, number>();
    spec.correlations.forEach((block: CorrelationSpec, b) => this.guarded(`correlations[${b}]`, () => {
      const where = `correlations[${b}]`;
      if (!isObject(block as unknown as Json)) {
        issues.error(where, 'bad-correlations', 'A block is an object with "variables" and "matrix", or "pairs".');
        return;
      }
      checkKeys(block, ['variables', 'matrix', 'pairs', 'method', 'note'], where, issues);
      const method = block.method ?? 'spearman';
      if (!['spearman', 'kendall', 'pearson'].includes(method)) {
        issues.error(`${where}.method`, 'bad-correlations', 'method is "spearman", "kendall" or "pearson".');
        return;
      }
      let names: string[];
      let matrix: number[][];
      if (Array.isArray(block.pairs)) {
        if (block.variables !== undefined || block.matrix !== undefined) {
          issues.error(where, 'bad-correlations', 'Give "pairs", or "variables" with "matrix", not both in one block.');
          return;
        }
        names = [];
        for (const pair of block.pairs) {
          if (!Array.isArray(pair) || pair.length !== 3 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string' || typeof pair[2] !== 'number') {
            issues.error(`${where}.pairs`, 'bad-correlations', 'A pair is ["variable", "variable", correlation].');
            return;
          }
          for (const name of [pair[0], pair[1]]) if (!names.includes(name)) names.push(name);
        }
        matrix = names.map((_, i) => names.map((__, j) => (i === j ? 1 : 0)));
        const given = new Set<number>();
        for (const [a, c, r] of block.pairs) {
          const i = names.indexOf(a);
          const j = names.indexOf(c);
          if (i === j) {
            issues.error(`${where}.pairs`, 'bad-correlations', `A variable cannot be paired with itself (${a}).`);
            return;
          }
          if (!(r >= -1 && r <= 1)) {
            issues.error(`${where}.pairs`, 'bad-correlations', `The correlation of ${a} and ${c} must lie between -1 and 1, got ${r}.`);
            return;
          }
          const pairKey = Math.min(i, j) * names.length + Math.max(i, j);
          if (given.has(pairKey)) {
            issues.error(`${where}.pairs`, 'bad-correlations', `The correlation of ${a} and ${c} is given twice.`);
            return;
          }
          given.add(pairKey);
          matrix[i]![j] = r;
          matrix[j]![i] = r;
        }
      } else if (Array.isArray(block.variables) && Array.isArray(block.matrix)) {
        names = block.variables;
        matrix = block.matrix;
        if (matrix.length !== names.length || matrix.some((row) => !Array.isArray(row) || row.length !== names.length)) {
          issues.error(`${where}.matrix`, 'bad-correlations', `The matrix must have ${names.length} rows and ${names.length} columns, one per variable.`);
          return;
        }
      } else {
        issues.error(where, 'bad-correlations', 'A block needs "variables" with "matrix", or "pairs".');
        return;
      }
      if (names.length < 2) {
        issues.error(where, 'bad-correlations', 'A block needs at least two variables.');
        return;
      }
      const problems = isCorrelationMatrix(matrix, 1e-6).filter((problem) => !/positive/i.test(problem));
      if (problems.length > 0) {
        for (const problem of problems.slice(0, 4)) issues.error(`${where}.matrix`, 'bad-correlations', `Not a correlation matrix: ${problem}.`);
        return;
      }
      const targets: Target[] = [];
      for (const name of names) {
        if (typeof name !== 'string') issues.error(`${where}.variables`, 'bad-correlations', '"variables" lists the paths of the correlated variables, as text.');
        const target = typeof name === 'string' ? this.registry.target(name, `${where}.variables`, issues) : undefined;
        if (!target) return;
        if (!target.isVariable || (targets.length > 0 && target.scope !== targets[0]!.scope)) {
          issues.error(`${where}.variables`, 'bad-correlations', 'Correlated variables must be variables of the same record.');
          return;
        }
        if (used.has(target.path)) {
          issues.error(`${where}.variables`, 'conflict', `${target.path} is already in correlation block ${used.get(target.path)! + 1}; put all of its correlations in one block.`);
          return;
        }
        if (targets.includes(target)) {
          issues.error(`${where}.variables`, 'bad-correlations', `${target.path} is listed twice.`);
          return;
        }
        const note = this.notes.get(target.path);
        if (note && (note.how === 'formula' || note.how === 'fixed' || note.how === 'identifier' || note.how === 'sequence')) {
          issues.warning(`${where}.variables`, 'correlation-ignored', `${target.path} is ${note.how === 'formula' ? 'computed by a formula' : 'not drawn at random'}, so its correlations here have no effect.`);
        }
        targets.push(target);
      }
      // The copula works on normal scores: convert rank correlations to the correlation of the scores.
      const convert = method === 'spearman' ? spearmanToPearson : method === 'kendall' ? kendallToPearson : (r: number): number => r;
      let latent = matrix.map((row, i) => row.map((r, j) => (i === j ? 1 : convert(r))));
      let factor = cholesky(latent);
      if (!factor) {
        const repaired = nearestCorrelation(latent);
        issues.warning(
          `${where}.matrix`,
          'correlations-inconsistent',
          `These correlations cannot all hold together (the matrix is not positive definite; smallest eigenvalue ${Number(minEigenvalue(latent).toFixed(4))}). The nearest consistent matrix is used.`,
          'Correlations taken from different sources often conflict slightly; check the largest ones.',
        );
        latent = repaired;
        factor = cholesky(latent);
        if (!factor) {
          issues.error(`${where}.matrix`, 'bad-correlations', 'The correlation matrix could not be repaired.');
          return;
        }
      }
      const n = names.length;
      const flat = new Float64Array(n * n);
      for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) flat[i * n + j] = factor[i]![j]!;
      targets[0]!.scope.blocks.push({ members: targets.map((target) => target.owner), factor: flat });
      targets.forEach((target, i) => {
        used.set(target.path, b);
        const others = names.filter((_, j) => j !== i && Math.abs(matrix[i]![j]!) > 1e-12).map((name, _j, list) => {
          void list;
          return `${name} (${matrix[i]![names.indexOf(name)]})`;
        });
        this.note(target.path).correlated = [`${method} correlation with ${others.join(', ') || 'none'}`];
        this.orderForCopula(target);
      });
    }));
  }

  /**
   * Let a variable of a correlation block be drawn from the block's number as the correlation
   * means it (see {@link CopulaView}): its values in ascending order whatever order its entry
   * lists them in, and its special codes decided apart, by a number of the record's own.
   * Computed values and the per-record weights of a model for levels are left as they are.
   */
  private orderForCopula(target: Target): void {
    const plan = target.plan;
    const record = target.scope;
    const existing = plan.source;
    if (existing && (existing.derived || existing.sequence || existing.capacity !== undefined)) return;
    const inner = existing?.select;
    const engine = this.engine;
    const views = new Map<Marginal, CopulaView>();
    const viewOf = (marginal: Marginal): CopulaView => {
      let view = views.get(marginal);
      if (!view) {
        if (views.size > 1024) views.clear();
        views.set(marginal, (view = copulaView(engine, plan, marginal)));
      }
      return view;
    };
    // Left to the schema, and its levels are in order already: nothing to do.
    if (!inner && viewOf(plan.defaultMarginal).substantive === plan.defaultMarginal) return;
    const source: Source = existing ?? { parents: [] };
    // Special codes can only come from an entry that lists them: then the record gets a number to decide on them.
    let decides = -1;
    if (inner && plan.model.cells.some((cell) => cell.kind !== 'value')) {
      decides = record.latents.length;
      record.latents.push({ name: `special codes of ${target.path}`, parents: [], draw: (_frame, gen) => gen.rng.next(), internal: true });
      source.parents = [...source.parents, record.model.variables.length + decides];
    }
    const choose = (marginal: Marginal, frame: Frame): Marginal => {
      const view = viewOf(marginal);
      if (!(view.share > 0)) return view.substantive;
      const own = decides >= 0 ? frame.latents[decides] : undefined;
      if (!(typeof own === 'number' && own < view.share)) return view.substantive;
      const at = own / view.share;
      const upper = view.upper;
      let k = 0;
      while (k < upper.length - 1 && at >= upper[k]!) k++;
      return view.codes[k]!;
    };
    const dynamic: Dynamic = { kind: 'dynamic', marginal: plan.defaultMarginal };
    source.select = (frame, gen) => {
      const selection: Selection = inner ? inner(frame, gen) : plan.defaultMarginal;
      if (selection.kind === undefined) return choose(selection, frame);
      // A model that sets the distribution of the numbers for this record: the same, with that distribution.
      if (selection.kind !== 'dynamic' || selection.weights) return selection;
      const chosen = choose(selection.marginal, frame);
      if (chosen === selection.marginal) return selection;
      dynamic.marginal = chosen;
      if (selection.dist) dynamic.dist = selection.dist;
      else delete dynamic.dist;
      return dynamic;
    };
    plan.source = source;
  }

  // -------------------------------------------------------------------------------------------
  // Missing data
  // -------------------------------------------------------------------------------------------

  /** Can the schema represent a missing value for this variable at all? */
  private canBeMissing(target: Target): boolean {
    if (!target.isVariable) return false;
    const variable = target.scope.model.variables[target.owner]!;
    if (!variable.required) return true;
    return target.plan.cells.some((cell) => cell.type === 'const' && cell.cell.kind === 'missing');
  }

  private applyMissing(): void {
    const { spec, issues } = this;
    const missing = spec.missing;
    if (missing === undefined) return;
    if (!isObject(missing as Json)) {
      issues.error('missing', 'bad-missing', '"missing" is an object: { "rate": 0.05 } or { "variables": { … } }.');
      return;
    }
    checkKeys(missing, ['rate', 'except', 'variables'], 'missing', issues);
    const explicit = new Set<string>();
    if (missing.variables !== undefined) {
      if (!isObject(missing.variables as Json)) issues.error('missing.variables', 'bad-missing', '"variables" maps variable paths to a rate or a specification.');
      else {
        for (const [path, entry] of Object.entries(missing.variables)) {
          const where = `missing.variables.${path}`;
          const target = this.registry.target(path, where, issues);
          if (!target) continue;
          explicit.add(path);
          let masker: Masker | undefined;
          try {
            masker = this.compileMasker(target, typeof entry === 'number' ? { rate: entry } : entry, where);
          } catch (error) {
            // Whatever is written in an entry, the answer is a message at that entry, never a crash.
            if (error instanceof SchemaSimError) throw error;
            issues.error(where, 'malformed-entry', `This entry cannot be read (${error instanceof Error ? error.message : String(error)}).`, 'Give a rate, or an object with "rate", "cases" or "model", and optionally "as" or "omit".');
          }
          if (masker) target.plan.masker = masker;
        }
      }
    }
    const except = new Set<string>();
    if (missing.except !== undefined) {
      if (!Array.isArray(missing.except) || missing.except.some((path) => typeof path !== 'string')) {
        issues.error('missing.except', 'bad-missing', '"except" lists the paths of the variables that the general rate leaves alone: ["age", "sex"].');
      } else {
        for (const path of missing.except) if (this.registry.target(path, 'missing.except', issues)) except.add(path);
      }
    }
    if (missing.rate !== undefined) {
      if (!isProbability(missing.rate)) {
        issues.error('missing.rate', 'bad-probability', 'rate is a probability between 0 and 1.');
        return;
      }
      const rate = missing.rate;
      let applied = 0;
      /** Variables the rate would have reached, had they not been excluded or given an entry of their own. */
      let setAside = 0;
      for (const target of this.registry.targets.values()) {
        if (!target.isVariable || !this.canBeMissing(target)) continue;
        const role = (target.plan.model.role ?? '').toLowerCase();
        const source = target.plan.source;
        // Identifiers and keys are never missing; derived values go missing through their inputs.
        if (role.includes('key') || source?.capacity !== undefined || source?.sequence || source?.derived) continue;
        if (explicit.has(target.path) || except.has(target.path)) {
          setAside++;
          continue;
        }
        target.plan.masker = { probability: () => rate };
        this.note(target.path).missing = `${percent(rate)} missing completely at random (general rate)`;
        this.note(target.path).missingRate = rate;
        applied++;
      }
      if (applied === 0 && rate > 0) {
        issues.warning(
          'missing.rate',
          'nothing-can-be-missing',
          setAside > 0
            ? 'Every variable that can hold a missing value is listed under "except" or has an entry of its own under "variables", so the general rate has no effect.'
            : 'No variable of this schema can hold a missing value (no missing codes, no null, every property required), so the rate has no effect.',
        );
      }
    }
  }

  private compileMasker(target: Target, entry: MissingVariableSpec, where: string): Masker | undefined {
    const { issues } = this;
    const plan = target.plan;
    if (!isObject(entry as unknown as Json)) {
      issues.error(where, 'bad-missing', 'Give a rate (a probability) or an object such as { "rate": 0.1, "as": -9 }.');
      return undefined;
    }
    checkKeys(entry, MISSING_KEYS, where, issues);
    if (!target.isVariable) {
      issues.error(where, 'not-a-property', 'Only variables of a record (or fields of a list entry) can be missing.');
      return undefined;
    }
    // How a missing value is written.
    let as: Masker['as'];
    const variable = target.scope.model.variables[target.owner]!;
    if (entry.omit !== undefined && typeof entry.omit !== 'boolean') {
      issues.error(`${where}.omit`, 'bad-missing', '"omit" is true or false.');
      return undefined;
    }
    if (entry.omit === true && entry.as !== undefined) {
      issues.error(where, 'conflict', '"omit" leaves the property out and "as" writes a code in its place; give one of them, not both.');
      return undefined;
    }
    if (entry.omit === true) {
      if (variable.required) {
        issues.error(`${where}.omit`, 'required-property', `${target.path} is required by the schema, so it cannot be left out.`);
        return undefined;
      }
      as = [{ value: OMIT, weight: 1 }];
    } else if (entry.as !== undefined) {
      const list: Array<[Level, number]> = isObject(entry.as as Json)
        ? Object.entries(entry.as as Record<string, number>)
        : (Array.isArray(entry.as) ? entry.as : [entry.as]).map((level) => [level, 1] as [Level, number]);
      as = [];
      for (const [level, weight] of list) {
        const found = findLevel(plan, level);
        if (!found || found.value === undefined) {
          issues.error(`${where}.as`, 'unknown-level', `${target.path} has no level ${JSON.stringify(level)}.`, `Its levels: ${describeLevels(plan)}.`);
          return undefined;
        }
        if (typeof weight !== 'number' || !(weight >= 0) || weight === Infinity) {
          issues.error(`${where}.as`, 'bad-probability', 'Weights are numbers, zero or more.');
          return undefined;
        }
        as.push({ value: found.value, weight });
      }
      // With no code to write (an empty list, or weights that are all zero) nothing would ever go missing.
      if (!as.some((option) => option.weight > 0)) {
        issues.error(`${where}.as`, 'bad-missing', '"as" names the code to write: one code, a list of codes, or codes with weights of which one at least is above zero.');
        return undefined;
      }
    } else if (!this.canBeMissing(target)) {
      issues.warning(
        where,
        'cannot-be-missing',
        `The schema has no way to write a missing value for ${target.path}: no missing code, null is not allowed, and the property is required. It will not be missing.`,
        'Name the code to use with "as" if one of its levels means missing.',
      );
      return undefined;
    }
    // How often.
    const site: Site = { registry: this.registry, issues, scope: target.scope, owner: -1, reads: new Set() };
    const given = (['cases', 'model'] as const).filter((key) => entry[key] !== undefined);
    if (given.length > 1) {
      issues.error(where, 'conflict', 'Give either "cases" or "model" for missingness, not both.');
      return undefined;
    }
    if (entry.rate !== undefined && !isProbability(entry.rate)) {
      issues.error(`${where}.rate`, 'bad-probability', 'rate is a probability between 0 and 1.');
      return undefined;
    }
    let probability: Masker['probability'];
    let text: string;
    if (entry.model !== undefined) {
      const model = entry.model;
      if (!isObject(model as unknown as Json)) {
        issues.error(`${where}.model`, 'bad-model', 'A missingness model is { "baseline": 0.05, "terms": [ … ] }.');
        return undefined;
      }
      checkKeys(model, ['baseline', 'intercept', 'terms'], `${where}.model`, issues);
      if (entry.rate !== undefined && (model.baseline !== undefined || model.intercept !== undefined)) {
        issues.error(`${where}.rate`, 'conflict', `The model says how often with its "${model.baseline !== undefined ? 'baseline' : 'intercept'}", so "rate" beside it would have no effect.`);
        return undefined;
      }
      const baseline = model.baseline ?? entry.rate;
      if (
        (baseline === undefined) === (model.intercept === undefined) ||
        (baseline !== undefined && !(typeof baseline === 'number' && baseline > 0 && baseline < 1)) ||
        (model.intercept !== undefined && !(typeof model.intercept === 'number' && Number.isFinite(model.intercept)))
      ) {
        issues.error(`${where}.model`, 'bad-model', 'A missingness model needs "baseline" (a probability strictly between 0 and 1) or "intercept" (a number).');
        return undefined;
      }
      const intercept = model.intercept ?? logit(baseline!);
      const terms = compileTerms(site, model.terms, `${where}.model.terms`, 'oddsRatio');
      probability = (frame) => expit(intercept + terms.predictor(frame));
      const own = site.reads.has(variable.name) || site.reads.has(target.path);
      text = `${own ? 'missing not at random' : 'missing at random'}: logistic model, ${baseline !== undefined ? `${percent(baseline)} in the reference group` : `intercept ${intercept}`}; ${terms.summary.join('; ') || 'no terms'}`;
    } else if (entry.cases !== undefined) {
      if (!Array.isArray(entry.cases) || entry.cases.length === 0) {
        issues.error(`${where}.cases`, 'bad-cases', '"cases" is a list of { "when": …, "rate": … }.');
        return undefined;
      }
      const compiled: Array<{ test: Test; rate: number }> = [];
      const lines: string[] = [];
      entry.cases.forEach((item, i) => {
        const here = `${where}.cases[${i}]`;
        if (isObject(item as unknown as Json)) checkKeys(item, ['when', 'rate'], here, issues);
        if (!isObject(item as unknown as Json) || !isProbability(item.rate) || !isObject(item.when as Json)) {
          issues.error(here, 'bad-case', 'A case is { "when": { … }, "rate": probability }.');
          return;
        }
        compiled.push({ test: compileCondition(site, item.when, `${here}.when`), rate: item.rate });
        lines.push(`${percent(item.rate)} when ${describeCondition(item.when)}`);
      });
      const otherwise = entry.rate ?? 0;
      probability = (frame) => {
        for (const item of compiled) if (item.test(frame)) return item.rate;
        return otherwise;
      };
      const own = site.reads.has(variable.name) || site.reads.has(target.path);
      text = `${own ? 'missing not at random' : 'missing at random'}: ${lines.join('; ')}; otherwise ${percent(otherwise)}`;
    } else if (entry.rate !== undefined) {
      const rate = entry.rate;
      probability = () => rate;
      text = `${percent(rate)} missing completely at random`;
      this.note(target.path).missingRate = rate;
    } else {
      issues.error(where, 'bad-missing', 'Say how often: "rate", "cases" or "model".');
      return undefined;
    }
    const masker: Masker = { probability };
    if (as) {
      masker.as = as;
      text += `; written as ${as.map((option) => (option.value === OMIT ? 'an absent property' : JSON.stringify(option.value))).join(' or ')}`;
    }
    this.note(target.path).missing = text;
    return masker;
  }

  // -------------------------------------------------------------------------------------------
  // Order
  // -------------------------------------------------------------------------------------------

  private applyOrder(): void {
    const { spec, issues } = this;
    if (spec.order === undefined) return;
    if (!Array.isArray(spec.order) || spec.order.some((name) => typeof name !== 'string')) {
      issues.error('order', 'bad-order', '"order" is a list of variable paths.');
      return;
    }
    let previous: Target | undefined;
    for (const path of spec.order) {
      const target = this.registry.target(path, 'order', issues);
      if (!target) continue;
      if (!target.isVariable) {
        issues.error('order', 'bad-order', `${path} is not a variable of a record.`);
        continue;
      }
      if (previous && previous.scope === target.scope) {
        this.registry.depend(target.scope, target.owner, { name: previous.path, depth: 0, index: previous.owner, latent: false, plan: previous.plan });
      } else if (previous) {
        issues.warning('order', 'bad-order', `${path} and ${previous.path} belong to different records; their order is not affected.`);
      }
      previous = target;
    }
  }

  /** Hand the order requirements gathered while compiling to the plans. */
  private finishDependencies(): void {
    for (const record of this.engine.allRecordPlans()) {
      const count = record.model.variables.length;
      for (const [node, set] of this.registry.dependenciesOf(record)) {
        if (node < count) {
          const plan: ValuePlan = record.plans[node]!;
          const source: Source = plan.source ?? { parents: [] };
          source.parents = [...new Set([...source.parents, ...set])];
          plan.source = source;
        } else {
          const latent = record.latents[node - count];
          if (latent) latent.parents = [...new Set([...latent.parents, ...set])];
        }
      }
      this.breakCircles(record);
    }
  }

  /**
   * Variables specified in terms of each other cannot be put in an order. Each such circle is
   * reported here, as an issue like every other problem of a specification, and the requirement
   * that closes it is dropped, so that the rest can still be checked. (The engine walks the
   * requirements in the same order and would stop at the same one.)
   */
  private breakCircles(record: RecordPlan): void {
    const variables = record.model.variables;
    const count = variables.length;
    const total = count + record.latents.length;
    const next: Array<Set<number>> = Array.from({ length: total }, () => new Set<number>());
    const reaches = (from: number, to: number): boolean => {
      const seen = new Set<number>([from]);
      const stack = [from];
      while (stack.length > 0) {
        for (const node of next[stack.pop()!]!) {
          if (node === to) return true;
          if (!seen.has(node)) {
            seen.add(node);
            stack.push(node);
          }
        }
      }
      return false;
    };
    const label = (node: number): string => (node < count ? variables[node]!.path : `latent "${record.latents[node - count]!.name}"`);
    const where = (node: number): string =>
      node < count ? `variables.${variables[node]!.path}` : (this.pendingLatents.find((pending) => pending.record === record && pending.index === node - count)?.where ?? '');
    const settle = (parents: number[], node: number): number[] => {
      let dropped: Set<number> | undefined;
      for (const parent of parents) {
        if (parent === node || parent < 0 || parent >= total) continue;
        if (!reaches(node, parent)) {
          next[parent]!.add(node);
          continue;
        }
        this.issues.error(
          where(node),
          'circular-dependency',
          `Circular dependency: ${label(node)} is specified in terms of ${label(parent)}, which (directly or indirectly) depends on ${label(node)}.`,
          'One of them has to be specified without the other.',
        );
        (dropped ??= new Set()).add(parent);
      }
      const without = dropped;
      return without ? parents.filter((parent) => !without.has(parent)) : parents;
    };
    for (let v = 0; v < count; v++) {
      const source = record.plans[v]!.source;
      if (source) source.parents = settle(source.parents, v);
    }
    record.latents.forEach((latent, l) => {
      latent.parents = settle(latent.parents, count + l);
    });
  }
}

/** Apply a specification to an engine that has not been finalized yet. Problems go to `issues`. */
export function applySpec(engine: Engine, spec: SimulationSpec, issues: Issues): AppliedSpec {
  const applier = new Applier(engine, spec, issues);
  applier.run();
  return { registry: applier.registry, notes: applier.notes, calibrations: applier.calibrations };
}

