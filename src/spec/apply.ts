/**
 * Applying a specification to an engine: every entry becomes a source (how a value is drawn),
 * a masker (when it goes missing), a latent variable or a copula block on the plans.
 */
import { isObject, valueKey, type Json } from '../json.js';
import type { Engine } from '../engine/engine.js';
import type { RecordPlan } from '../engine/record.js';
import { OMIT, type Computed, type Dynamic, type Frame, type Gen, type Marginal, type Masker, type Selection, type Source } from '../engine/types.js';
import type { ArrayPlan, ValuePlan } from '../engine/value.js';
import { lognormal, negativeBinomial, normal, poisson, truncate, truncateRounded, weibull, type Distribution, type Truncated } from '../stats/distributions.js';
import { cholesky, isCorrelationMatrix, kendallToPearson, minEigenvalue, nearestCorrelation, spearmanToPearson } from '../stats/linalg.js';
import { expit, logit } from '../stats/special.js';
import { compileCondition, compileTerms, describeCondition, refer, type Site, type Test } from './conditions.js';
import { buildDistribution, distributionKeys, hasDistribution } from './dist.js';
import { FormulaError, compileFormula } from './expr.js';
import { didYouMean, type Issues } from './issues.js';
import { buildMarginal, freeChoices, hasMarginal, numericCells, type MarginalInput } from './marginal.js';
import { Registry, describeLevels, findLevel, kindReader, numericReader, reader, type Target } from './targets.js';
import type {
  CaseSpec,
  CorrelationSpec,
  CountSpec,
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
      issues.error('variables', 'bad-variables', '"variables" maps variable paths to their specification.');
      return;
    }
    for (const [path, entry] of Object.entries(spec.variables)) {
      const where = `variables.${path}`;
      if (!isObject(entry as Json)) {
        issues.error(where, 'bad-entry', 'A variable specification is an object, e.g. { "mean": 55, "sd": 8 }.');
        continue;
      }
      const target = this.registry.target(path, where, issues);
      if (!target) continue;
      checkKeys(entry, VARIABLE_KEYS, where, issues);
      this.applyVariable(target, entry, where);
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
    const takenBy = this.taken.get(target.path);
    if (takenBy !== undefined) {
      const conflicting = ['probabilities', 'weights', 'values', 'value', 'formula', 'model', 'cases'].filter((key) => (entry as Record<string, unknown>)[key] !== undefined);
      if (conflicting.length > 0) {
        issues.error(where, 'conflict', `${target.path} is already determined by ${takenBy}; "${conflicting.join('", "')}" cannot also apply.`, 'Keep only its distribution (used within ranges of the table), or remove it from the table.');
      }
    } else if (entry.unique === true || entry.sequence === true) {
      if (wantsValue) issues.error(where, 'conflict', `"${entry.unique ? 'unique' : 'sequence'}" generates the values itself; remove the other value keys.`);
      const made = entry.unique ? engine.uniqueSource(plan) : engine.sequenceSource(plan);
      if (!made) {
        issues.error(where, 'not-enumerable', `The values of ${target.path} cannot be enumerated (it needs a pattern or a range of whole numbers).`);
      } else {
        Object.assign(source, made);
        hasSource = true;
        note.how = entry.unique ? 'identifier' : 'sequence';
        note.summary = [entry.unique ? 'a different value in every record' : 'numbers the entries of the list in order'];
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
        for (const array of arrays) {
          array.ascending = entry.ascending ? (field === undefined ? { plan } : { field, plan }) : undefined;
          array.ascendingDecided = true;
        }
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
          const count = this.compileCount(array, entry.count, `${where}.count`, site);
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
        for (const [key, value] of Object.entries(base)) if (key !== 'formula' && key !== 'model' && key !== 'value') inherited[key] = value;
        // A case that lists its own levels or values replaces the default's, rather than adding to them.
        if (own.probabilities !== undefined || own.weights !== undefined || own.values !== undefined) {
          delete inherited.probabilities;
          delete inherited.weights;
          delete inherited.values;
        }
        if (hasDistribution(own)) for (const key of distributionKeys()) delete inherited[key];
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
    if (closed) {
      otherwise = () => target.plan.defaultMarginal;
    } else if (Object.keys(base).length > 0) {
      const fallback = this.compileEntry(target, base as CaseSpec, where, site);
      if (!fallback) return undefined;
      otherwise = fallback.select;
      summary.push(`otherwise: ${fallback.summary.join('; ')}`);
    } else {
      otherwise = () => target.plan.defaultMarginal;
      summary.push('otherwise: any value the schema allows');
    }
    const observers = compiled.map((c) => c.body.observe).filter((f): f is NonNullable<typeof f> => f !== undefined);
    const result: Compiled = {
      how: 'cases',
      summary,
      derived: compiled.every((c) => c.body.derived === true) && closed,
      select: (frame, gen) => {
        for (const item of compiled) if (!item.test || item.test(frame)) return item.body.select(frame, gen);
        return otherwise(frame, gen);
      },
    };
    if (observers.length > 0) result.observe = (value) => observers.forEach((observe) => observe(value));
    return result;
  }

  /** A formula as a reader of the current frame. */
  private formula(source: string, where: string, site: Site): ((frame: Frame) => number | string | boolean | undefined) | undefined {
    let current: Frame;
    try {
      const compiled = compileFormula(source, (name) => {
        const ref = this.registry.resolve(name, site.scope, site.owner);
        if (!ref) return undefined;
        if (site.owner >= 0) this.registry.depend(site.scope, site.owner, ref);
        site.reads.add(name);
        const read = reader(ref);
        const numeric = numericReader(ref);
        const kind = kindReader(ref);
        return { numeric: () => numeric(current), raw: () => read(current), kind: () => kind(current) };
      });
      return (frame) => {
        current = frame;
        return compiled.evaluate();
      };
    } catch (error) {
      if (error instanceof FormulaError) {
        const hint = /Unknown variable "(.+)"/.exec(error.message);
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
        let rest = 0;
        choices.forEach((choice, i) => {
          if (i !== e) rest += choice.weight;
        });
        if (!(rest > 0)) {
          issues.error(where, 'bad-model', `${plan.model.path} has no other level for the records without the event.`);
          return undefined;
        }
        const share = choices.map((choice, i) => (i === e ? 0 : choice.weight / rest));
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
          observe = (value) => {
            if (calibration.samples && value !== undefined && plan.kindOf(value) === 'value') calibration.samples.push(last);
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
            for (let i = 0; i < weights.length; i++) weights[i] = i === e ? p : (1 - p) * share[i]!;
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
          if (typeof p !== 'number' || !(p > 0)) {
            issues.error(`${where}.baseline.${key}`, 'bad-probability', 'Baseline probabilities must be positive.');
            return undefined;
          }
          levels.push({ key, cell: found.cell, value: found.value, p, label: found.label });
          sum += p;
        }
        if (Math.abs(sum - 1) > 1e-6) issues.warning(`${where}.baseline`, 'probabilities-rescaled', `The baseline probabilities add up to ${Number(sum.toFixed(6))}, not 1; they are rescaled.`);
        for (const level of levels) level.p /= sum;
        const marginal: Marginal = { id: engine.nextId(), choices: levels.map((level) => ({ cell: level.cell, value: level.value, weight: 1 })), isDefault: false };
        const weights = new Float64Array(levels.length);
        const out: Dynamic = { kind: 'dynamic', marginal, weights };
        if (model.type === 'ordinal') {
          const terms = compileTerms(site, model.terms, `${where}.terms`, 'oddsRatio');
          const thresholds: number[] = [];
          let cumulative = 0;
          for (let j = 0; j < levels.length - 1; j++) {
            cumulative += levels[j]!.p;
            thresholds.push(logit(Math.min(Math.max(cumulative, 1e-12), 1 - 1e-12)));
          }
          return {
            how: 'model',
            summary: [`ordinal (proportional odds) model over ${levels.map((l) => l.label).join(' < ')}; reference ${levels.map((l) => percent(l.p)).join(', ')}`, ...terms.summary],
            select: (frame) => {
              const lp = terms.predictor(frame);
              let previous = 0;
              for (let j = 0; j < weights.length; j++) {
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
        return {
          how: 'model',
          summary,
          select: (frame) => {
            for (let j = 0; j < weights.length; j++) {
              const predictor = predictors[j];
              weights[j] = levels[j]!.p * (predictor ? Math.exp(predictor(frame)) : 1);
            }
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
    const base = this.baseMarginal(target, entry, entryWhere);
    if (!base) return undefined;
    const out: Dynamic = { kind: 'dynamic', marginal: base };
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
      if (given.length !== 1 || typeof model[given[0]!] !== 'number') {
        issues.error(where, 'bad-model', 'A linear model needs exactly one of "intercept" (value in the reference group) or "mean" (overall mean).');
        return undefined;
      }
      const level = given[0]!;
      const number = model[level]!;
      if (log && level !== 'intercept' && !(number > 0)) {
        issues.error(`${where}.${level}`, 'bad-model', `With a log link, ${level} must be positive.`);
        return undefined;
      }
      let holder: { intercept: number } = { intercept: log && level !== 'intercept' ? Math.log(number) : number };
      const result: Compiled = {
        how: 'model',
        summary: [`linear model${log ? ' of the logarithm' : ''}: ${level === 'mean' ? 'overall mean' : log && level === 'baseline' ? 'median in the reference group' : 'intercept'} ${number}, residual sd ${sd}`, ...terms.summary],
        select: (frame) => {
          last = terms.predictor(frame);
          const mu = holder.intercept + last;
          out.dist = log ? lognormal(mu, sd) : normal(mu, sd);
          return out;
        },
      };
      if (level === 'mean') {
        const calibration = this.calibration(target.path, `mean ${number}`, number, holder.intercept, (samples) => {
          if (!log) return number - samples.reduce((a, b) => a + b, 0) / samples.length;
          return Math.log(number) - (sd * sd) / 2 - Math.log(samples.reduce((a, b) => a + Math.exp(b), 0) / samples.length);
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
      if (given.length !== 1 || typeof model[given[0]!] !== 'number') {
        issues.error(where, 'bad-model', 'A count model needs exactly one of "baseline" (mean count in the reference group), "intercept" (its logarithm) or "mean" (overall mean).');
        return undefined;
      }
      const level = given[0]!;
      const number = model[level]!;
      if (level !== 'intercept' && !positive(level, number)) return undefined;
      let size: number | undefined;
      if (model.type === 'negbinomial') {
        if (!positive('dispersion', model.dispersion)) return undefined;
        size = model.dispersion;
      } else if (model.dispersion !== undefined) {
        issues.warning(`${where}.dispersion`, 'unused', 'dispersion applies to "negbinomial" models; it is ignored here.');
      }
      let holder: { intercept: number } = { intercept: level === 'intercept' ? number : Math.log(number) };
      const result: Compiled = {
        how: 'model',
        summary: [`${model.type === 'poisson' ? 'Poisson' : 'negative binomial'} model: ${level === 'mean' ? 'overall mean' : level === 'baseline' ? 'mean in the reference group' : 'log mean'} ${number}${size !== undefined ? `, dispersion ${size}` : ''}`, ...terms.summary],
        select: (frame) => {
          last = terms.predictor(frame);
          const mu = Math.min(Math.exp(holder.intercept + last), 1e12);
          out.dist = size === undefined ? poisson(mu) : negativeBinomial(size, size / (size + mu));
          return out;
        },
      };
      if (level === 'mean') {
        const calibration = this.calibration(target.path, `mean ${number}`, number, holder.intercept, (samples) => Math.log(number) - Math.log(samples.reduce((a, b) => a + Math.exp(b), 0) / samples.length));
        holder = calibration;
        result.observe = observed(calibration);
        result.calibrated = { describe: `mean ${number}`, target: number };
      }
      return result;
    }

    // Survival.
    const survival = model as SurvivalModel;
    checkKeys(survival, ['type', 'shape', 'median', 'scale', 'terms'], where, issues);
    const shape = survival.shape ?? 1;
    if (!positive('shape', shape)) return undefined;
    if ((survival.median === undefined) === (survival.scale === undefined)) {
      issues.error(where, 'bad-model', 'A survival model needs either "median" (median time in the reference group) or "scale".');
      return undefined;
    }
    const given = survival.scale !== undefined ? 'scale' : 'median';
    if (!positive(given, survival[given])) return undefined;
    const scale = survival.scale ?? survival.median! / Math.LN2 ** (1 / shape);
    const terms = compileTerms(site, survival.terms, `${where}.terms`, 'hazardRatio');
    return {
      how: 'model',
      summary: [`time to event: Weibull baseline (shape ${shape}, median ${Number((scale * Math.LN2 ** (1 / shape)).toPrecision(4))} in the reference group), proportional hazards`, ...terms.summary],
      select: (frame) => {
        // Multiplying the hazard by exp(lp) divides the Weibull scale by exp(lp / shape).
        out.dist = weibull(shape, scale * Math.exp(-terms.predictor(frame) / shape));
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
    if (spec.cases !== undefined) {
      if (!Array.isArray(spec.cases)) {
        issues.error(`${where}.cases`, 'bad-cases', '"cases" is a list.');
        return undefined;
      }
      const compiled: Array<{ test: Test | undefined; fn: CountFn }> = [];
      const lines: string[] = [];
      spec.cases.forEach((item, i) => {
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
      const draw = this.compileLatent(pending.spec, pending.where, site);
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
        const mu = intercept + terms.predictor(frame);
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
        size = model.dispersion;
      }
      const intercept = from.key === 'baseline' ? Math.log(from.value) : from.value;
      const terms = compileTerms(site, model.terms, `${where}.terms`, 'rateRatio');
      return (frame, gen) => {
        const mu = Math.min(Math.exp(intercept + terms.predictor(frame)), 1e12);
        return (size === undefined ? poisson(mu) : negativeBinomial(size, size / (size + mu))).quantile(gen.rng.next());
      };
    }
    const survival = model as SurvivalModel;
    checkKeys(survival, ['type', 'shape', 'median', 'scale', 'terms'], where, issues);
    const shape = survival.shape ?? 1;
    if (!positive('shape', shape)) return undefined;
    if ((survival.median === undefined) === (survival.scale === undefined)) {
      issues.error(where, 'bad-model', 'A survival model needs either "median" (median time in the reference group) or "scale".');
      return undefined;
    }
    const given = survival.scale !== undefined ? 'scale' : 'median';
    if (!positive(given, survival[given])) return undefined;
    const scale = survival.scale ?? survival.median! / Math.LN2 ** (1 / shape);
    const terms = compileTerms(site, survival.terms, `${where}.terms`, 'hazardRatio');
    // Multiplying the hazard by exp(lp) divides the Weibull scale by exp(lp / shape).
    return (frame, gen) => weibull(shape, scale * Math.exp(-terms.predictor(frame) / shape)).quantile(gen.rng.next());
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
    spec.joint.forEach((table: JointSpec, t) => {
      const where = `joint[${t}]`;
      if (!isObject(table as unknown as Json) || !Array.isArray(table.variables) || table.variables.length < 1) {
        issues.error(where, 'bad-joint', 'A joint table needs "variables" and "table" (or "rows").');
        return;
      }
      checkKeys(table, ['variables', 'table', 'rows', 'note'], where, issues);
      const targets: Target[] = [];
      for (const path of table.variables) {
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
        targets.push(target);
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
          const weightKey = ['p', 'weight', 'n', 'count', 'probability'].find((key) => key in row && !table.variables.includes(key));
          const weight = weightOf(weightKey ? row[weightKey] : undefined, here);
          const missing = table.variables.filter((name) => !(name in row));
          if (missing.length > 0) issues.error(here, 'bad-joint', `The row has no value for ${missing.join(', ')}.`);
          if (weight === undefined || missing.length > 0) return;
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
        return;
      }
      // One marginal per variable and row.
      const marginals: Marginal[][] = [];
      let failed = false;
      targets.forEach((target, k) => {
        const own = (spec.variables?.[target.path] ?? {}) as Record<string, unknown>;
        const ownDistribution: Record<string, unknown> = {};
        for (const key of distributionKeys()) if (own[key] !== undefined && key !== 'min' && key !== 'max') ownDistribution[key] = own[key];
        const perRow: Marginal[] = [];
        rows.forEach((row, r) => {
          const cell = row.cells[k];
          const here = `${where}.${Array.isArray(table.table) ? 'table' : 'rows'}[${r}]`;
          let input: MarginalInput;
          if (isObject(cell as Json)) {
            const range = cell as { min?: number | string; max?: number | string };
            if (range.min === undefined && range.max === undefined) {
              issues.error(here, 'bad-joint', `The cell for ${target.path} is neither a level nor a range ({ "min": …, "max": … }).`);
              failed = true;
              return;
            }
            input = { ...(ownDistribution as MarginalInput) };
            if (range.min !== undefined) input.min = range.min;
            if (range.max !== undefined) input.max = range.max;
            // A named family with its own bounds cannot be cut to the range: draw evenly within the range instead.
            if (['uniform', 'triangular', 'pert', 'beta', 'histogram', 'quantiles'].includes(String(input.dist))) input = { min: input.min!, max: input.max! };
          } else {
            input = { value: cell as Level };
          }
          const built = buildMarginal(engine, target.plan, input, here, issues);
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
    });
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
    spec.correlations.forEach((block: CorrelationSpec, b) => {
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
        names = [];
        for (const pair of block.pairs) {
          if (!Array.isArray(pair) || pair.length !== 3 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string' || typeof pair[2] !== 'number') {
            issues.error(`${where}.pairs`, 'bad-correlations', 'A pair is ["variable", "variable", correlation].');
            return;
          }
          for (const name of [pair[0], pair[1]]) if (!names.includes(name)) names.push(name);
        }
        matrix = names.map((_, i) => names.map((__, j) => (i === j ? 1 : 0)));
        for (const [a, c, r] of block.pairs) {
          const i = names.indexOf(a);
          const j = names.indexOf(c);
          if (i === j) {
            issues.error(`${where}.pairs`, 'bad-correlations', `A variable cannot be paired with itself (${a}).`);
            return;
          }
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
      });
    });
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
          const masker = this.compileMasker(target, typeof entry === 'number' ? { rate: entry } : entry, where);
          if (masker) target.plan.masker = masker;
        }
      }
    }
    if (missing.rate !== undefined) {
      if (!isProbability(missing.rate)) {
        issues.error('missing.rate', 'bad-probability', 'rate is a probability between 0 and 1.');
        return;
      }
      const except = new Set<string>();
      for (const path of missing.except ?? []) {
        if (this.registry.target(path, 'missing.except', issues)) except.add(path);
      }
      const rate = missing.rate;
      let applied = 0;
      for (const target of this.registry.targets.values()) {
        if (!target.isVariable || explicit.has(target.path) || except.has(target.path) || !this.canBeMissing(target)) continue;
        const role = (target.plan.model.role ?? '').toLowerCase();
        const source = target.plan.source;
        // Identifiers and keys are never missing; derived values go missing through their inputs.
        if (role.includes('key') || source?.capacity !== undefined || source?.sequence || source?.derived) continue;
        target.plan.masker = { probability: () => rate };
        this.note(target.path).missing = `${percent(rate)} missing completely at random (general rate)`;
        this.note(target.path).missingRate = rate;
        applied++;
      }
      if (applied === 0 && rate > 0) {
        issues.warning('missing.rate', 'nothing-can-be-missing', 'No variable of this schema can hold a missing value (no missing codes, no null, every property required), so the rate has no effect.');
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
        if (typeof weight !== 'number' || !(weight >= 0)) {
          issues.error(`${where}.as`, 'bad-probability', 'Weights are numbers, zero or more.');
          return undefined;
        }
        as.push({ value: found.value, weight });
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
      const baseline = model.baseline ?? entry.rate;
      if ((baseline === undefined) === (model.intercept === undefined) || (baseline !== undefined && !(baseline > 0 && baseline < 1))) {
        issues.error(`${where}.model`, 'bad-model', 'A missingness model needs "baseline" (a probability strictly between 0 and 1) or "intercept".');
        return undefined;
      }
      const intercept = model.intercept ?? logit(baseline!);
      const terms = compileTerms(site, model.terms, `${where}.model.terms`, 'oddsRatio');
      probability = (frame) => expit(intercept + terms.predictor(frame));
      const own = site.reads.has(variable.name) || site.reads.has(target.path);
      text = `${own ? 'missing not at random' : 'missing at random'}: logistic model, ${baseline !== undefined ? `${percent(baseline)} in the reference group` : `intercept ${intercept}`}; ${terms.summary.join('; ') || 'no terms'}`;
    } else if (entry.cases !== undefined) {
      if (!Array.isArray(entry.cases)) {
        issues.error(`${where}.cases`, 'bad-cases', '"cases" is a list of { "when": …, "rate": … }.');
        return undefined;
      }
      const compiled: Array<{ test: Test; rate: number }> = [];
      const lines: string[] = [];
      entry.cases.forEach((item, i) => {
        const here = `${where}.cases[${i}]`;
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
    }
  }
}

/** Apply a specification to an engine that has not been finalized yet. Problems go to `issues`. */
export function applySpec(engine: Engine, spec: SimulationSpec, issues: Issues): AppliedSpec {
  const applier = new Applier(engine, spec, issues);
  applier.run();
  return { registry: applier.registry, notes: applier.notes, calibrations: applier.calibrations };
}

