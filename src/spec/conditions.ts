/** Conditions (`when`) and regression terms, compiled against the variables a specification entry can see. */
import { isObject, type Json } from '../json.js';
import type { RecordPlan } from '../engine/record.js';
import type { Frame } from '../engine/types.js';
import { parseIsoDate } from '../engine/strings.js';
import type { ValuePlan } from '../engine/value.js';
import { didYouMean, type Issues } from './issues.js';
import { kindReader, levelMatcher, numericReader, reader, type Ref, type Registry } from './targets.js';
import type { Condition, Level, Quantity, Term, ValueTest } from './types.js';

export type Test = (frame: Frame) => boolean;

/** Where a specification entry sits: what it can see, and who must wait for what it reads. */
export interface Site {
  registry: Registry;
  issues: Issues;
  /** The record whose frame is current. */
  scope: RecordPlan;
  /** The node (variable or latent) that reads; -1 when reading creates no order requirement (missingness). */
  owner: number;
  /** Names read, for the report. */
  reads: Set<string>;
}

const TEST_KEYS = new Set(['min', 'max', 'above', 'below', 'in', 'not', 'kind', 'present', 'count']);
const KINDS = new Set(['value', 'structural', 'missing', 'absent']);

/** Resolve a name, noting the dependency; reports and returns undefined when unknown. */
export function refer(site: Site, name: string, where: string): Ref | undefined {
  const ref = site.registry.resolve(name, site.scope, site.owner);
  if (!ref) {
    if (site.registry.resolve(name, site.scope)) {
      site.issues.error(where, 'self-reference', `"${name}" is the variable being specified; it cannot depend on itself.`);
    } else {
      site.issues.error(where, 'unknown-variable', `Unknown variable "${name}".`, didYouMean(name, site.registry.visible(site.scope)) || undefined);
    }
    return undefined;
  }
  if (site.owner >= 0) site.registry.depend(site.scope, site.owner, ref);
  site.reads.add(name);
  return ref;
}

/** Convert a number or date given in a specification to the number a variable is compared as. */
export function quantityFor(plan: ValuePlan | undefined, value: Quantity, where: string, issues: Issues): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const dated = plan?.cells.find((cell) => cell.type === 'number' && cell.backing?.kind === 'date');
    if (dated && dated.type === 'number') {
      const iso = parseIsoDate(value);
      const day = Number.isNaN(iso) ? dated.backing!.decode(value) : iso;
      if (!Number.isNaN(day)) return day;
    }
    if (value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  }
  issues.error(where, 'bad-number', `Expected a number${plan ? ' (or a date for a date variable)' : ''}, not ${JSON.stringify(value)}.`);
  return undefined;
}

function isLevel(value: unknown): value is Level {
  return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function compileValueTest(site: Site, ref: Ref, test: ValueTest, where: string): Test {
  const { issues } = site;
  const read = reader(ref);
  const numeric = numericReader(ref);
  const parts: Test[] = [];
  for (const key of Object.keys(test)) {
    if (!TEST_KEYS.has(key)) {
      issues.error(`${where}.${key}`, 'unknown-key', `Unknown test "${key}".`, `Tests: ${[...TEST_KEYS].join(', ')}.`);
    }
  }
  const bound = (key: 'min' | 'max' | 'above' | 'below', compare: (x: number, limit: number) => boolean): void => {
    const raw = test[key];
    if (raw === undefined) return;
    const limit = quantityFor(ref.plan, raw, `${where}.${key}`, issues);
    if (limit === undefined) return;
    parts.push((frame) => compare(numeric(frame), limit));
  };
  bound('min', (x, limit) => x >= limit);
  bound('max', (x, limit) => x <= limit);
  bound('above', (x, limit) => x > limit);
  bound('below', (x, limit) => x < limit);
  if (test.in !== undefined) {
    if (!Array.isArray(test.in) || !test.in.every(isLevel)) issues.error(`${where}.in`, 'bad-levels', '"in" takes a list of levels.');
    else {
      const match = levelMatcher(ref.plan, test.in, `${where}.in`, issues);
      parts.push((frame) => match(read(frame)));
    }
  }
  if (test.not !== undefined) {
    const levels = Array.isArray(test.not) ? test.not : [test.not];
    if (!levels.every(isLevel)) issues.error(`${where}.not`, 'bad-levels', '"not" takes a level or a list of levels.');
    else {
      const match = levelMatcher(ref.plan, levels, `${where}.not`, issues);
      parts.push((frame) => !match(read(frame)));
    }
  }
  if (test.kind !== undefined) {
    const kinds = Array.isArray(test.kind) ? test.kind : [test.kind];
    const bad = kinds.find((kind) => !KINDS.has(kind));
    if (bad !== undefined) issues.error(`${where}.kind`, 'bad-kind', `Unknown kind "${String(bad)}".`, 'Kinds: value, structural, missing, absent.');
    else {
      const kindOf = kindReader(ref);
      parts.push((frame) => (kinds as string[]).includes(kindOf(frame)));
    }
  }
  if (test.present !== undefined) {
    const wanted = test.present === true;
    parts.push((frame) => (read(frame) !== undefined) === wanted);
  }
  if (test.count !== undefined) {
    const length = (frame: Frame): number => {
      const value = read(frame);
      return Array.isArray(value) ? value.length : Number.NaN;
    };
    if (typeof test.count === 'number') {
      const n = test.count;
      parts.push((frame) => length(frame) === n);
    } else if (isObject(test.count)) {
      const inner = test.count as ValueTest;
      const limits: Array<(n: number) => boolean> = [];
      if (typeof inner.min === 'number') limits.push((n) => n >= (inner.min as number));
      if (typeof inner.max === 'number') limits.push((n) => n <= (inner.max as number));
      if (typeof inner.above === 'number') limits.push((n) => n > (inner.above as number));
      if (typeof inner.below === 'number') limits.push((n) => n < (inner.below as number));
      if (limits.length === 0) issues.error(`${where}.count`, 'bad-count', 'A count test needs min, max, above or below.');
      parts.push((frame) => {
        const n = length(frame);
        return limits.every((limit) => limit(n));
      });
    } else {
      issues.error(`${where}.count`, 'bad-count', 'count takes a number or { "min": …, "max": … }.');
    }
  }
  if (parts.length === 0) {
    issues.error(where, 'empty-test', 'This test is empty.', `Use one of: ${[...TEST_KEYS].join(', ')}.`);
    return () => false;
  }
  if (parts.length === 1) return parts[0]!;
  return (frame) => {
    for (const part of parts) if (!part(frame)) return false;
    return true;
  };
}

/** Compile a condition. Problems are reported; a broken condition never holds. */
export function compileCondition(site: Site, condition: Condition, where: string): Test {
  const { issues } = site;
  if (!isObject(condition as unknown as Json)) {
    issues.error(where, 'bad-condition', 'A condition is an object: { "variable": level, … }.');
    return () => false;
  }
  const parts: Test[] = [];
  for (const [key, value] of Object.entries(condition)) {
    const here = `${where}.${key}`;
    if ((key === 'any' || key === 'all') && Array.isArray(value) && value.every((item) => isObject(item as Json))) {
      const tests = (value as Condition[]).map((item, i) => compileCondition(site, item, `${here}[${i}]`));
      parts.push(key === 'any' ? (frame) => tests.some((test) => test(frame)) : (frame) => tests.every((test) => test(frame)));
      continue;
    }
    if (key === 'not' && isObject(value as Json) && !site.registry.resolve('not', site.scope)) {
      const inner = compileCondition(site, value as Condition, here);
      parts.push((frame) => !inner(frame));
      continue;
    }
    const ref = refer(site, key, here);
    if (!ref) continue;
    if (isLevel(value)) {
      const match = levelMatcher(ref.plan, [value], here, issues);
      const read = reader(ref);
      parts.push((frame) => match(read(frame)));
    } else if (Array.isArray(value)) {
      if (!value.every(isLevel)) {
        issues.error(here, 'bad-levels', 'A list in a condition is a list of levels (any of them).');
        continue;
      }
      const match = levelMatcher(ref.plan, value as Level[], here, issues);
      const read = reader(ref);
      parts.push((frame) => match(read(frame)));
    } else if (isObject(value as Json)) {
      parts.push(compileValueTest(site, ref, value as ValueTest, here));
    } else {
      issues.error(here, 'bad-condition', 'Expected a level, a list of levels, or a test such as { "min": 50 }.');
    }
  }
  if (parts.length === 0) return () => true;
  if (parts.length === 1) return parts[0]!;
  return (frame) => {
    for (const part of parts) if (!part(frame)) return false;
    return true;
  };
}

/** A condition in words, for the report. */
export function describeCondition(condition: Condition): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(condition ?? {})) {
    if ((key === 'any' || key === 'all') && Array.isArray(value)) {
      parts.push(`(${(value as Condition[]).map(describeCondition).join(key === 'any' ? ' or ' : ' and ')})`);
    } else if (key === 'not' && isObject(value as Json)) {
      parts.push(`not (${describeCondition(value as Condition)})`);
    } else if (isLevel(value)) {
      parts.push(`${key} = ${JSON.stringify(value)}`);
    } else if (Array.isArray(value)) {
      parts.push(`${key} in ${JSON.stringify(value)}`);
    } else if (isObject(value as Json)) {
      const test = value as ValueTest;
      const bits: string[] = [];
      if (test.min !== undefined) bits.push(`${key} ≥ ${test.min}`);
      if (test.above !== undefined) bits.push(`${key} > ${test.above}`);
      if (test.max !== undefined) bits.push(`${key} ≤ ${test.max}`);
      if (test.below !== undefined) bits.push(`${key} < ${test.below}`);
      if (test.in !== undefined) bits.push(`${key} in ${JSON.stringify(test.in)}`);
      if (test.not !== undefined) bits.push(`${key} not ${JSON.stringify(test.not)}`);
      if (test.kind !== undefined) bits.push(`${key} is ${Array.isArray(test.kind) ? test.kind.join('/') : test.kind}`);
      if (test.present !== undefined) bits.push(`${key} ${test.present ? 'present' : 'absent'}`);
      if (test.count !== undefined) bits.push(`number of ${key} ${typeof test.count === 'number' ? `= ${test.count}` : JSON.stringify(test.count)}`);
      parts.push(bits.join(' and '));
    }
  }
  return parts.join(' and ') || 'always';
}

// ---------------------------------------------------------------------------------------------
// Regression terms
// ---------------------------------------------------------------------------------------------

export type EffectKey = 'beta' | 'oddsRatio' | 'rateRatio' | 'hazardRatio' | 'ratio';

export interface CompiledTerms {
  /** The linear predictor without the intercept. */
  predictor: (frame: Frame) => number;
  /** One line per term, for the report. */
  summary: string[];
}

const EFFECTS: EffectKey[] = ['beta', 'oddsRatio', 'rateRatio', 'hazardRatio', 'ratio'];

/**
 * Compile the terms of a model. `ratioName` is the ratio the model's scale calls for (it is
 * accepted along with `beta`; the others are reported as probably mistaken).
 */
export function compileTerms(site: Site, terms: Term[] | undefined, where: string, ratioName: EffectKey): CompiledTerms {
  const { issues } = site;
  const parts: Array<(frame: Frame) => number> = [];
  const summary: string[] = [];
  if (terms !== undefined && !Array.isArray(terms)) {
    issues.error(where, 'bad-terms', '"terms" is a list of terms.');
    terms = undefined;
  }
  (terms ?? []).forEach((term, i) => {
    const here = `${where}[${i}]`;
    if (!isObject(term as unknown as Json)) {
      issues.error(here, 'bad-term', 'A term is an object such as { "variable": "age", "per": 10, "oddsRatio": 1.5 }.');
      return;
    }
    const given = EFFECTS.filter((key) => term[key] !== undefined);
    if (given.length !== 1) {
      issues.error(here, 'bad-term', `A term needs exactly one effect size: beta or ${ratioName}.`);
      return;
    }
    const effect = given[0]!;
    const size = term[effect];
    if (typeof size !== 'number' || !Number.isFinite(size) || (effect !== 'beta' && !(size > 0))) {
      issues.error(`${here}.${effect}`, 'bad-term', effect === 'beta' ? 'beta must be a number.' : `${effect} must be a positive number.`);
      return;
    }
    if (effect !== 'beta' && effect !== ratioName) {
      issues.warning(`${here}.${effect}`, 'effect-scale', `This model's effects are ${ratioName === 'ratio' ? 'ratios of means' : `${ratioName}s`}; "${effect}" is read as one.`);
    }
    const beta = effect === 'beta' ? size : Math.log(size);
    const shown = effect === 'beta' ? `beta ${size}` : `${ratioName} ${size}`;
    if (term.when !== undefined) {
      const test = compileCondition(site, term.when, `${here}.when`);
      parts.push((frame) => (test(frame) ? beta : 0));
      summary.push(`${shown} when ${describeCondition(term.when)}`);
      return;
    }
    if (typeof term.variable !== 'string') {
      issues.error(here, 'bad-term', 'A term needs "variable" (with "level" for a category) or "when".');
      return;
    }
    const ref = refer(site, term.variable, `${here}.variable`);
    if (!ref) return;
    if (term.level !== undefined) {
      const levels = Array.isArray(term.level) ? term.level : [term.level];
      const match = levelMatcher(ref.plan, levels, `${here}.level`, issues);
      const read = reader(ref);
      parts.push((frame) => (match(read(frame)) ? beta : 0));
      summary.push(`${shown} for ${term.variable} = ${levels.map((level) => JSON.stringify(level)).join(' or ')}`);
      return;
    }
    const per = term.per ?? 1;
    if (typeof per !== 'number' || !(per > 0)) {
      issues.error(`${here}.per`, 'bad-term', '"per" must be a positive number.');
      return;
    }
    const center = term.center === undefined ? 0 : quantityFor(ref.plan, term.center, `${here}.center`, issues);
    if (center === undefined) return;
    const numeric = numericReader(ref);
    const slope = beta / per;
    // A predictor that is not a number for this record (not applicable, missing) contributes nothing: the record counts as reference.
    parts.push((frame) => {
      const x = numeric(frame);
      return Number.isNaN(x) ? 0 : slope * (x - center);
    });
    summary.push(`${shown} per ${per === 1 ? 'unit' : per} of ${term.variable}${term.center !== undefined ? ` (reference ${term.center})` : ''}`);
  });
  const predictor =
    parts.length === 0
      ? (): number => 0
      : parts.length === 1
        ? parts[0]!
        : (frame: Frame): number => {
            let sum = 0;
            for (const part of parts) sum += part(frame);
            return sum;
          };
  return { predictor, summary };
}
