/**
 * A seeded generator of random table schemas in the schemify house style, for the
 * property-based tests in random-schemas.test.ts: coded questions and measures with special
 * codes, text, dates, tick-all lists, lists of entries with keys, groups, lookups, shared
 * definitions by `$ref` (in the same file or across files), and skip rules of the usual shapes,
 * chains included.
 *
 * Every schema it writes is satisfiable by construction:
 * - a variable is decided by at most one group of rules, and every branch of that group leaves
 *   the variable at least one allowed value, whatever the gates hold;
 * - the two conditions of a rule pair can never hold together;
 * - a rule reads variables that come earlier in a fixed order than the ones it decides, so the
 *   rules form no cycle.
 *
 * It avoids what Ajv, the judge, gets wrong: `unevaluatedItems` and `prefixItems`,
 * `dependentSchemas` beside `unevaluatedProperties`, and decimal steps that binary floating
 * point cannot represent (Ajv's `multipleOf` misjudges 0.1).
 */

import type { Json, JsonObject, SchemaDocument } from '../../src/index.js';

type Obj = JsonObject;

// ---------------------------------------------------------------------------------------------
// Random numbers (mulberry32), independent of the library under test
// ---------------------------------------------------------------------------------------------

export interface Prng {
  next(): number;
  /** A whole number from 0 to n - 1. */
  int(n: number): number;
  /** A whole number from lo to hi, both included. */
  between(lo: number, hi: number): number;
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
  /** Between `min` and `max` of the items, in their original order. */
  subset<T>(items: readonly T[], min: number, max: number): T[];
  shuffle<T>(items: readonly T[]): T[];
}

export function prng(seed: number): Prng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number): number => Math.floor(next() * n);
  const shuffle = <T>(items: readonly T[]): T[] => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(i + 1);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };
  return {
    next,
    int,
    between: (lo, hi) => lo + int(hi - lo + 1),
    chance: (p) => next() < p,
    pick: (items) => items[int(items.length)]!,
    subset: (items, min, max) => {
      const most = Math.min(max, items.length);
      const size = Math.min(items.length, min + int(Math.max(0, most - min) + 1));
      const chosen = new Set(shuffle(items.map((_, i) => i)).slice(0, size));
      return items.filter((_, i) => chosen.has(i));
    },
    shuffle,
  };
}

// ---------------------------------------------------------------------------------------------
// Variables
// ---------------------------------------------------------------------------------------------

export type Kind = 'coded' | 'integer' | 'number' | 'boolean' | 'identifier' | 'constant' | 'text' | 'date' | 'codelist' | 'entries' | 'group' | 'lookup';

/** What the generator knows about a variable it wrote: enough to write rules about it and to judge its values. */
export interface Field {
  name: string;
  kind: Kind;
  schema: Obj;
  optional: boolean;
  /** The ordinary answers of a coded question, or the options of a tick-all list. */
  values: Json[];
  /** The bounds of a measure. */
  range?: [number, number];
  /** The `multipleOf` of a measure that has one. */
  step?: number;
  /** Its "not applicable" code, when it has one. */
  na?: Json;
  /** Its missing codes (refused, don't know, unknown, null). */
  missing: Json[];
  /** Lists: the declared `minItems`. */
  minItems?: number;
  /** Groups and lists of entries: the fields inside. */
  fields?: Field[];
  /** The inner fields that a rule inside the group or entry reads or decides. */
  ruled?: Set<string>;
}

interface Context {
  rng: Prng;
  /** Write the shared special codes as `$ref`s into `$defs`, as schemify does. */
  refs: boolean;
  /** What a `$ref` to the shared definitions starts with ('' = the same document). */
  defsRef: string;
}

const SENTINEL = { 'x-value-kind': 'sentinel' } as const;

/** The shared definitions, the way a `common/defs.json` holds them. */
export const DEFS: Obj = {
  not_applicable: { const: -666, title: 'Not applicable (skipped by design)', ...SENTINEL },
  dont_know: { const: -888, title: "Don't know", ...SENTINEL },
  refused: { const: -999, title: 'Refused', ...SENTINEL },
  not_applicable_text: { const: 'NOT_APPLICABLE', title: 'Not applicable (skipped by design)', ...SENTINEL },
  unknown_text: { const: 'UNKNOWN', title: 'Unknown (not recorded)', ...SENTINEL },
  no: { const: 0, title: 'No' },
  yes: { const: 1, title: 'Yes' },
};

function shared(ctx: Context, name: string): Obj {
  return ctx.refs ? { $ref: `${ctx.defsRef}#/$defs/${name}` } : (structuredClone(DEFS[name]) as Obj);
}

/** The ways a data dictionary writes special codes. */
type CodeStyle =
  /** -666 / -888 / -999 with `x-value-kind: "sentinel"`. */
  | 'annotated'
  /** 97 / 98 / 99 told apart by their labels alone. */
  | 'labelled'
  /** 666 / 888 / 999 beside a measure, without labels. */
  | 'conventional'
  /** Text codes beside a number: ".n", ".d", ".r". */
  | 'dotted'
  /** `null` for a value that was not measured. */
  | 'null';

interface Codes {
  na?: Json;
  missing: Json[];
  branches: Obj[];
}

function specialCodes(ctx: Context, wantNa: boolean, missingCount: number, styles: readonly CodeStyle[]): Codes {
  const { rng } = ctx;
  const style = rng.pick(styles);
  const out: Codes = { missing: [], branches: [] };
  const add = (code: Json, branch: Obj, structural = false): void => {
    if (structural) out.na = code;
    else out.missing.push(code);
    out.branches.push(branch);
  };
  if (style === 'annotated' || style === 'null') {
    if (wantNa) add(-666, shared(ctx, 'not_applicable'), true);
    if (style === 'null') {
      if (missingCount > 0) add(null, { type: 'null', title: 'Missing (not measured)' });
    } else {
      for (const name of rng.subset(['dont_know', 'refused'], missingCount, missingCount)) add((DEFS[name] as Obj).const!, shared(ctx, name));
    }
  } else if (style === 'labelled') {
    if (wantNa) add(97, { const: 97, title: rng.pick(['Not applicable', 'Not asked (legitimate skip)', 'N/A']) }, true);
    const labelled: Array<[number, string]> = [
      [98, rng.pick(["Don't know", 'Not sure', 'Unknown'])],
      [99, rng.pick(['Refused', 'Prefer not to answer', 'Missing'])],
    ];
    for (const [code, title] of rng.subset(labelled, missingCount, missingCount)) add(code, { const: code, title });
  } else if (style === 'conventional') {
    if (wantNa) add(666, { const: 666 }, true);
    for (const code of rng.subset([888, 999], missingCount, missingCount)) add(code, { const: code });
  } else {
    if (wantNa) add('.n', { const: '.n', title: 'Not applicable' }, true);
    const dotted: Array<[string, string]> = [
      ['.d', "Don't know"],
      ['.r', 'Refused'],
    ];
    for (const [code, title] of rng.subset(dotted, missingCount, missingCount)) add(code, { const: code, title });
  }
  return out;
}

const LEVEL_NAMES = ['Low', 'Medium', 'High', 'Very high', 'Extreme', 'Other'];

function codedField(ctx: Context, name: string, wantNa: boolean): Field {
  const { rng } = ctx;
  const count = rng.between(2, 6);
  const textual = rng.chance(0.2);
  const yesNo = !textual && count === 2 && rng.chance(0.6);
  const values: Json[] = textual ? ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, count) : yesNo ? [0, 1] : Array.from({ length: count }, (_, i) => i + 1);
  const levels: Obj[] = yesNo ? [shared(ctx, 'no'), shared(ctx, 'yes')] : values.map((value, i) => ({ const: value, title: LEVEL_NAMES[i]! }));
  let codes: Codes = { missing: [], branches: [] };
  if (!textual) codes = specialCodes(ctx, wantNa, rng.pick([0, 0, 1, 2]), ['annotated', 'annotated', 'labelled']);
  else if (wantNa) codes = { na: 'NOT_APPLICABLE', missing: [], branches: [shared(ctx, 'not_applicable_text')] };
  const field: Field = { name, kind: 'coded', schema: {}, optional: false, values, missing: codes.missing };
  if (codes.na !== undefined) field.na = codes.na;
  const plainList = codes.branches.length === 0 && rng.chance(0.3);
  field.schema = plainList ? { title: `Coded ${name}`, enum: values } : { title: `Coded ${name}`, oneOf: [...levels, ...codes.branches] };
  return field;
}

/** Whole-number measures recorded in coarse steps over a wide range: income in hundreds, a dose in 250 mg tablets. */
const WIDE_STEPS: ReadonlyArray<[number, number, number]> = [
  [0, 1000, 100],
  [0, 2000, 250],
  [0, 3000, 500],
];

function measureField(ctx: Context, name: string, wantNa: boolean): Field {
  const { rng } = ctx;
  const integer = rng.chance(0.6);
  let lo = rng.pick([0, 0, 1, 18, 30]);
  let hi = lo + rng.pick([4, 9, 20, 49, 80, 120]);
  const typed: Obj = { type: integer ? 'integer' : 'number' };
  let step: number | undefined;
  let styles: CodeStyle[] = ['annotated', 'annotated', 'labelled', 'conventional', 'dotted', 'null'];
  const bounds = rng.next();
  if (bounds < 0.15) {
    step = integer ? rng.pick([2, 5]) : rng.pick([0.5, 0.25]);
  } else if (bounds < 0.2 && integer) {
    [lo, hi, step] = rng.pick(WIDE_STEPS);
    styles = ['annotated', 'dotted', 'null'];
  }
  const codes = specialCodes(ctx, wantNa, rng.pick([0, 1, 1, 2]), styles);
  // The labelled codes 97 to 99 lie outside the range of the measure.
  if (hi > 90 && [codes.na, ...codes.missing].some((code) => typeof code === 'number' && code > 0 && code < 100)) hi = 90;
  typed.minimum = lo;
  typed.maximum = hi;
  if (step !== undefined) {
    typed.multipleOf = step;
  } else if (!integer && bounds < 0.4) {
    // A decimal measure with one or both bounds excluded.
    if (bounds < 0.32) {
      delete typed.minimum;
      typed.exclusiveMinimum = lo;
    }
    if (bounds >= 0.28) {
      delete typed.maximum;
      typed.exclusiveMaximum = hi;
    }
  }
  const field: Field = { name, kind: integer ? 'integer' : 'number', schema: {}, optional: false, values: [], range: [lo, hi], missing: codes.missing };
  if (step !== undefined) field.step = step;
  if (codes.na !== undefined) field.na = codes.na;
  const notes: Obj = { title: `Measure ${name}`, 'x-unit': rng.pick(['units', 'mg/dL', 'score']) };
  field.schema = codes.branches.length === 0 ? { ...notes, ...typed } : { ...notes, anyOf: [typed, ...codes.branches] };
  return field;
}

function booleanField(name: string): Field {
  return { name, kind: 'boolean', schema: { title: `Flag ${name}`, type: 'boolean' }, optional: false, values: [false, true], missing: [] };
}

function constantField(ctx: Context, name: string): Field {
  const schema = ctx.rng.pick<Obj>([{ const: 'WAVE-1' }, { const: 3 }, { enum: ['baseline'] }]);
  return { name, kind: 'constant', schema: { title: `Constant ${name}`, ...schema }, optional: false, values: [], missing: [] };
}

function stringField(ctx: Context, name: string, kind: 'text' | 'date', typed: Obj, wantNa: boolean): Field {
  const field: Field = { name, kind, schema: {}, optional: false, values: [], missing: [] };
  const branches: Obj[] = [];
  if (wantNa) {
    field.na = 'NOT_APPLICABLE';
    branches.push(shared(ctx, 'not_applicable_text'));
  }
  if (ctx.rng.chance(0.3)) {
    field.missing.push('UNKNOWN');
    branches.push(shared(ctx, 'unknown_text'));
  }
  const title = kind === 'date' ? `Date ${name}` : `Text ${name}`;
  field.schema = branches.length === 0 ? { title, ...typed } : { title, anyOf: [typed, ...branches] };
  return field;
}

function textField(ctx: Context, name: string, wantNa: boolean): Field {
  const typed = ctx.rng.pick<Obj>([
    { type: 'string', pattern: '^[A-Z]{2}[0-9]{3}$' },
    { type: 'string', pattern: '^C[0-9]{2}(\\.[0-9])?$' },
    { type: 'string', pattern: '^[0-9]{1,3}$' },
    { type: 'string', maxLength: 24 },
    { type: 'string', minLength: 3, maxLength: 12 },
    { type: 'string', format: 'date-time' },
    { type: 'string', format: 'email' },
    { type: 'string', format: 'uuid' },
  ]);
  // A format says what the text looks like, so "NOT_APPLICABLE" can only stand beside it as an alternative.
  return stringField(ctx, name, 'text', typed, wantNa);
}

function dateField(ctx: Context, name: string, wantNa: boolean): Field {
  const typed = ctx.rng.pick<Obj>([
    { type: 'string', format: 'date' },
    { type: 'string', pattern: '^20(0[0-9]|1[0-9])-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' },
    { type: 'string', pattern: '^(19[89][0-9]|20[01][0-9])-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' },
  ]);
  return stringField(ctx, name, 'date', typed, wantNa);
}

function identifierField(ctx: Context, name: string): Field {
  const schema = ctx.rng.pick<Obj>([
    { type: 'string', pattern: '^P[0-9]{5}$' },
    { type: 'string', pattern: '^[A-Z]{3}-[0-9]{4}$' },
    { type: 'integer', minimum: 1, maximum: 99999 },
  ]);
  return { name, kind: 'identifier', schema: { title: 'Identifier', 'x-role': 'primary key', ...schema }, optional: false, values: [], missing: [] };
}

function codelistField(ctx: Context, name: string): Field {
  const { rng } = ctx;
  const count = rng.between(3, 7);
  const textual = rng.chance(0.4);
  const values: Json[] = textual ? ['aspirin', 'statin', 'metformin', 'insulin', 'warfarin', 'other', 'none'].slice(0, count) : Array.from({ length: count }, (_, i) => i + 1);
  const minItems = rng.pick([0, 0, 1]);
  const schema: Obj = { title: `Tick all that apply ${name}`, type: 'array', uniqueItems: true };
  if (minItems > 0) schema.minItems = minItems;
  if (rng.chance(0.4)) schema.maxItems = rng.between(Math.max(1, minItems), count);
  const refusal = !textual && rng.chance(0.25);
  schema.items = refusal ? { oneOf: [...values.map((value, i) => ({ const: value, title: `Option ${i + 1}` })), shared(ctx, 'refused')] } : { enum: values };
  return { name, kind: 'codelist', schema, optional: false, values, missing: refusal ? [-999] : [], minItems };
}

function lookupField(ctx: Context, name: string): Field {
  const { rng } = ctx;
  const value = measureField(ctx, 'value', false).schema;
  const schema: Obj = { title: `Results ${name}`, type: 'object', propertyNames: { pattern: rng.pick(['^LAB[0-9]{2}$', '^[a-z]{3}_[0-9]$']) }, additionalProperties: value };
  if (rng.chance(0.3)) schema.minProperties = 1;
  if (rng.chance(0.3)) schema.maxProperties = rng.between(1, 3);
  return { name, kind: 'lookup', schema, optional: false, values: [], missing: [] };
}

/** The fields of a group, or of the entries of a list, with rules among them. */
function innerRecord(ctx: Context, depth: number, keys: boolean): { schema: Obj; fields: Field[]; ruled: Set<string> } {
  const { rng } = ctx;
  const fields: Field[] = [];
  const key = (name: string, schema: Obj): Field => ({ name, kind: 'identifier', schema, optional: false, values: [], missing: [] });
  if (keys && rng.chance(0.6)) {
    fields.push(key('entry_number', { title: 'Entry number', 'x-role': 'entity key', type: 'integer', minimum: 1, maximum: 8 }));
  }
  if (keys && rng.chance(0.4)) {
    const byDate = rng.chance(0.5);
    fields.push(
      key(
        'entry_time',
        byDate
          ? { title: 'Date of the entry', 'x-role': 'time key', type: 'string', format: 'date' }
          : { title: 'Age at the entry', 'x-role': 'time key', 'x-unit': 'years', type: 'integer', minimum: 18, maximum: 90 },
      ),
    );
  }
  const count = rng.between(2, 4);
  for (let i = 0; i < count; i++) fields.push(randomField(ctx, `f${i + 1}`, depth + 1));
  const { rules, ruled } = ruleGroups(ctx, fields, depth + 1);
  const schema: Obj = {
    type: 'object',
    properties: Object.fromEntries(fields.map((field) => [field.name, field.schema])),
    required: fields.map((field) => field.name),
    additionalProperties: false,
  };
  if (rules.length > 0) schema.allOf = rules;
  return { schema, fields, ruled };
}

function groupField(ctx: Context, name: string, depth: number): Field {
  const inner = innerRecord(ctx, depth, false);
  return { name, kind: 'group', schema: { title: `Group ${name}`, ...inner.schema }, optional: false, values: [], missing: [], fields: inner.fields, ruled: inner.ruled };
}

function entriesField(ctx: Context, name: string, depth: number): Field {
  const { rng } = ctx;
  const inner = innerRecord(ctx, depth, true);
  const minItems = rng.pick([0, 0, 0, 1]);
  const schema: Obj = { title: `Entries ${name}`, type: 'array', maxItems: rng.between(Math.max(1, minItems), 6), items: inner.schema };
  if (minItems > 0) schema.minItems = minItems;
  return { name, kind: 'entries', schema, optional: false, values: [], missing: [], minItems, fields: inner.fields, ruled: inner.ruled };
}

/** A random variable. Lists of entries and groups nest two levels deep at most. */
function randomField(ctx: Context, name: string, depth: number): Field {
  const { rng } = ctx;
  const wantNa = rng.chance(0.6);
  const roll = rng.next();
  if (roll < 0.28) return codedField(ctx, name, wantNa);
  if (roll < 0.54) return measureField(ctx, name, wantNa);
  if (roll < 0.6) return booleanField(name);
  if (roll < 0.68) return textField(ctx, name, wantNa);
  if (roll < 0.76) return dateField(ctx, name, wantNa);
  if (roll < 0.78) return constantField(ctx, name);
  if (roll < 0.86) return codelistField(ctx, name);
  if (depth >= 2) return codedField(ctx, name, wantNa);
  if (roll < 0.93) return entriesField(ctx, name, depth);
  if (roll < 0.97) return groupField(ctx, name, depth);
  return lookupField(ctx, name);
}

// ---------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------

/** A test on a gate, and a second test that can never hold together with it. */
interface Test {
  when: Obj;
  otherwise: Obj;
}

function gateTest(rng: Prng, gate: Field): Test | undefined {
  switch (gate.kind) {
    case 'coded': {
      const codes = [...(gate.na !== undefined ? [gate.na] : []), ...gate.missing];
      // The condition names some answers, and sometimes the gate's own special codes with them.
      const chosen = [...rng.subset(gate.values, 1, gate.values.length - 1), ...(rng.chance(0.4) ? rng.subset(codes, 0, 2) : [])];
      const rest = [...gate.values, ...codes].filter((value) => !chosen.includes(value));
      const list = (items: Json[]): Obj => (items.length === 1 && rng.chance(0.7) ? { const: items[0]! } : { enum: items });
      const when = rng.chance(0.15) ? { not: { enum: rest } } : list(chosen);
      return { when, otherwise: list(rng.subset(rest, 1, rest.length)) };
    }
    case 'integer':
    case 'number': {
      const [lo, hi] = gate.range!;
      const cut = rng.between(lo + 1, hi - 1);
      // "An answer in this range": the typed form leaves every special code out. A bare bound is
      // also true of text and null, so a gate with such codes always gets the typed form.
      const typed = rng.chance(0.4) || [gate.na, ...gate.missing].some((code) => code !== undefined && typeof code !== 'number');
      const low: Obj = typed ? { type: 'number', minimum: lo, maximum: cut } : { maximum: cut };
      const high: Obj = gate.kind === 'integer' ? { minimum: cut + 1 } : { exclusiveMinimum: cut };
      if (typed) Object.assign(high, { type: 'number', maximum: hi });
      return rng.chance(0.5) ? { when: low, otherwise: high } : { when: high, otherwise: low };
    }
    case 'boolean': {
      const value = rng.chance(0.5);
      return { when: { const: value }, otherwise: { const: !value } };
    }
    case 'date':
    case 'text':
      if (gate.na !== undefined) return { when: { const: gate.na }, otherwise: { not: { const: gate.na } } };
      if (gate.kind === 'date') return { when: { pattern: '^200' }, otherwise: { pattern: '^201' } };
      return undefined;
    case 'codelist': {
      if (gate.minItems === 0 && rng.chance(0.5)) return { when: { maxItems: 0 }, otherwise: { minItems: 1 } };
      const value = rng.pick(gate.values);
      return { when: { contains: { const: value } }, otherwise: { not: { contains: { const: value } } } };
    }
    case 'entries':
      if (gate.minItems !== 0) return undefined;
      return rng.chance(0.5) ? { when: { maxItems: 0 }, otherwise: { minItems: 1 } } : { when: { minItems: 1 }, otherwise: { maxItems: 0 } };
    default:
      return undefined;
  }
}

/** What a rule does to its target: one or two schemas for it, each of which leaves it a value. */
interface Effect {
  then: Obj;
  else?: Obj;
}

function targetEffect(rng: Prng, target: Field): Effect | undefined {
  const options: Array<() => Effect | undefined> = [];
  const skip = (): Effect => {
    const pinned: Obj = { const: target.na! };
    const freed: Obj = { not: { const: target.na! } };
    return rng.chance(0.75) ? { then: pinned, else: freed } : { then: freed, else: pinned };
  };
  const forcedMissing = (): Effect => ({ then: target.missing.length === 1 ? { const: target.missing[0]! } : { enum: target.missing } });
  const emptyOrNot = (): Effect => (rng.chance(0.7) ? { then: { maxItems: 0 }, else: { minItems: 1 } } : { then: { minItems: 1 }, else: { maxItems: 0 } });
  const inside = (wrap: (name: string, schema: Obj) => Obj) => (): Effect | undefined => {
    const inner = reach(rng, target);
    if (!inner) return undefined;
    const effect: Effect = { then: wrap(inner.name, inner.effect.then) };
    if (inner.effect.else) effect.else = wrap(inner.name, inner.effect.else);
    return effect;
  };
  switch (target.kind) {
    case 'coded': {
      if (target.na !== undefined) options.push(skip, skip, skip);
      if (target.values.length >= 2) {
        options.push(() => {
          // Like "no prostate cancer in women": a shorter list of answers, sometimes with the special codes kept in it.
          const kept = rng.subset(target.values, 1, target.values.length - 1);
          const others = target.values.filter((value) => !kept.includes(value));
          const withCodes = rng.chance(0.4) ? [...kept, ...(target.na !== undefined ? [target.na] : []), ...target.missing] : kept;
          const then: Obj = rng.chance(0.3) ? { not: { enum: others } } : withCodes.length === 1 ? { const: withCodes[0]! } : { enum: withCodes };
          const effect: Effect = { then };
          if (rng.chance(0.5)) effect.else = rng.chance(0.5) ? { enum: others } : { not: { enum: kept } };
          return effect;
        });
      }
      if (target.missing.length > 0) options.push(forcedMissing);
      break;
    }
    case 'integer':
    case 'number': {
      if (target.na !== undefined) options.push(skip, skip, skip);
      if (target.step === undefined) {
        options.push(() => {
          // A narrower range in each branch; the two overlap at the cut.
          const [lo, hi] = target.range!;
          const cut = rng.between(lo + 1, hi - 1);
          const type = target.kind === 'integer' ? 'integer' : 'number';
          const wrap = (range: Obj): Obj => (target.missing.length > 0 && rng.chance(0.5) ? { anyOf: [range, { const: target.missing[0]! }] } : range);
          const effect: Effect = { then: wrap({ type, minimum: lo, maximum: cut }) };
          if (rng.chance(0.6)) effect.else = wrap({ type, minimum: cut, maximum: hi });
          return effect;
        });
      }
      if (target.missing.length > 0) options.push(forcedMissing);
      break;
    }
    case 'boolean': {
      const value = rng.chance(0.5);
      options.push(() => (rng.chance(0.5) ? { then: { const: value }, else: { const: !value } } : { then: { const: value } }));
      break;
    }
    case 'date':
    case 'text':
      if (target.na !== undefined) options.push(skip);
      else if (target.missing.length > 0) options.push(forcedMissing);
      break;
    case 'codelist': {
      if (target.minItems === 0) options.push(emptyOrNot);
      if (target.missing.length === 0) {
        options.push(() => {
          const value = rng.pick(target.values);
          return { then: { contains: { const: value } }, else: { not: { contains: { const: value } } } };
        });
      }
      break;
    }
    case 'entries':
      if (target.minItems === 0) options.push(emptyOrNot);
      options.push(inside((name, schema) => ({ items: { properties: { [name]: schema } } })));
      break;
    case 'group':
      options.push(inside((name, schema) => ({ properties: { [name]: schema } })));
      break;
    default:
      break;
  }
  return options.length === 0 ? undefined : rng.pick(options)();
}

/** An effect on a field inside a group or entry: only on fields that no inner rule reads or decides. */
function reach(rng: Prng, parent: Field): { name: string; effect: Effect } | undefined {
  const free = (parent.fields ?? []).filter((field) => !parent.ruled?.has(field.name) && ['coded', 'integer', 'number', 'boolean'].includes(field.kind));
  for (const field of rng.shuffle(free)) {
    const effect = targetEffect(rng, field);
    if (effect) return { name: field.name, effect };
  }
  return undefined;
}

/** A condition on one gate. `required` may be left out for a property that is always there. */
function clause(rng: Prng, gate: Field, test: Obj): Obj {
  return gate.optional || rng.chance(0.75) ? { required: [gate.name], properties: { [gate.name]: test } } : { properties: { [gate.name]: test } };
}

/**
 * Rules among the given fields. The fields are put in a random order; a rule reads fields that
 * come earlier in it and decides fields that no other rule group decides.
 */
function ruleGroups(ctx: Context, fields: Field[], depth: number): { rules: Obj[]; ruled: Set<string> } {
  const { rng } = ctx;
  const rules: Obj[] = [];
  const ruled = new Set<string>();
  const decided = new Set<string>();
  const order = rng.shuffle(fields.filter((field) => !['identifier', 'constant', 'lookup'].includes(field.kind)));
  const wanted = depth === 0 ? rng.between(0, 5) : rng.between(0, 2);
  let made = 0;
  for (let attempt = 0; attempt < wanted * 3 && made < wanted; attempt++) {
    const position = rng.between(1, Math.max(1, order.length - 1));
    const target = order[position];
    if (!target || decided.has(target.name)) continue;
    const gates = rng.shuffle(order.slice(0, position)).slice(0, rng.chance(0.25) ? 2 : 1);
    const tests = gates.map((gate) => gateTest(rng, gate));
    if (tests.length === 0 || tests.some((test) => test === undefined)) continue;
    const label = `R${String(made + 1).padStart(3, '0')}`;

    // One rule per answer of the gate, each with its own list of answers for the target.
    if (gates.length === 1 && gates[0]!.kind === 'coded' && target.kind === 'coded' && rng.chance(0.25)) {
      const gate = gates[0]!;
      for (const value of gate.values) {
        const allowed = target.na !== undefined && rng.chance(0.3) ? [target.na] : rng.subset(target.values, 1, target.values.length);
        rules.push({
          $comment: `Routing ${label}: when ${gate.name} is ${JSON.stringify(value)}, ${target.name} is one of ${JSON.stringify(allowed)}`,
          if: clause(rng, gate, { const: value }),
          then: { properties: { [target.name]: allowed.length === 1 ? { const: allowed[0]! } : { enum: allowed } } },
        });
      }
      decided.add(target.name);
      ruled.add(target.name).add(gate.name);
      made++;
      continue;
    }

    // One condition deciding one variable, or two (as when a whole section is skipped).
    const targets = [target];
    if (rng.chance(0.3)) {
      const more = order.slice(position + 1).find((field) => !decided.has(field.name));
      if (more) targets.push(more);
    }
    const effects = targets.map((field) => targetEffect(rng, field));
    if (effects[0] === undefined) continue;
    const thenProperties: Obj = {};
    const elseProperties: Obj = {};
    targets.forEach((field, i) => {
      const effect = effects[i];
      if (!effect) return;
      decided.add(field.name);
      ruled.add(field.name);
      thenProperties[field.name] = effect.then;
      if (effect.else) elseProperties[field.name] = effect.else;
    });
    for (const gate of gates) ruled.add(gate.name);
    made++;
    const hasElse = Object.keys(elseProperties).length > 0;
    const comment = `Skip pattern ${label}: ${gates.map((gate) => gate.name).join(' and ')} decides ${Object.keys(thenProperties).join(', ')}`;
    if (gates.length === 2) {
      const both = [clause(rng, gates[0]!, tests[0]!.when), clause(rng, gates[1]!, tests[1]!.when)];
      const rule: Obj = { $comment: comment, if: rng.chance(0.5) ? { allOf: both } : { anyOf: both }, then: { properties: thenProperties } };
      if (hasElse) rule.else = { properties: elseProperties };
      rules.push(rule);
    } else if (hasElse && rng.chance(0.5)) {
      // The house style: a skip pattern and its applicability half, as two rules.
      rules.push({ $comment: comment, if: clause(rng, gates[0]!, tests[0]!.when), then: { properties: thenProperties } });
      rules.push({ $comment: `Applicability ${label}`, if: clause(rng, gates[0]!, tests[0]!.otherwise), then: { properties: elseProperties } });
    } else {
      const rule: Obj = { $comment: comment, if: clause(rng, gates[0]!, tests[0]!.when), then: { properties: thenProperties } };
      if (hasElse) rule.else = { properties: elseProperties };
      rules.push(rule);
    }
  }
  return { rules, ruled };
}

// ---------------------------------------------------------------------------------------------
// Whole schemas
// ---------------------------------------------------------------------------------------------

/** A random table schema in a form that can be shrunk: rules and variables can be dropped one at a time. */
export interface Blueprint {
  seed: number;
  fields: Field[];
  /** Skip rules and routing rules among the variables of the record. */
  rules: Obj[];
  /** Rules that say when an optional property is given. */
  presence: Obj[];
  dependentRequired: Record<string, string[]>;
  dependentSchemas: Obj;
  /** How the record forbids undeclared properties. */
  closed: 'additionalProperties' | 'unevaluatedProperties' | 'open';
  /** Spread over an index file, two category files and a shared definitions file. */
  files: boolean;
  /** Every `$ref` to a shared definition replaced by the definition (used when shrinking). */
  inline: boolean;
  /** The table says its records are all different. */
  unique: boolean;
}

export function randomBlueprint(seed: number): Blueprint {
  const rng = prng(seed);
  const files = rng.chance(0.25);
  const ctx: Context = { rng, refs: files || rng.chance(0.5), defsRef: files ? '../../common/defs.json' : '' };
  const fields: Field[] = [];
  const hasKey = rng.chance(0.4);
  if (hasKey) fields.push(identifierField(ctx, 'record_id'));
  const count = rng.between(3, 9);
  for (let i = 0; i < count; i++) fields.push(randomField(ctx, `v${i + 1}`, 0));
  const { rules } = ruleGroups(ctx, fields, 0);

  // Optional properties: some simply optional, some given only when a rule says so.
  const presence: Obj[] = [];
  const dependentRequired: Record<string, string[]> = {};
  const dependentSchemas: Obj = {};
  const inRules = JSON.stringify(rules);
  const free = fields.filter((field) => field.kind !== 'identifier' && !inRules.includes(`"${field.name}"`));
  const taken = new Set<string>();
  for (const field of free) {
    if (taken.has(field.name) || !rng.chance(0.3)) continue;
    field.optional = true;
    taken.add(field.name);
    const gates = fields.filter((gate) => gate !== field && !gate.optional && ['coded', 'boolean', 'integer'].includes(gate.kind));
    const roll = rng.next();
    if (roll < 0.4 && gates.length > 0) {
      const gate = rng.pick(gates);
      const test = gateTest(rng, gate)!;
      const rule: Obj = { $comment: `Presence: ${gate.name} decides whether ${field.name} is given`, if: clause(rng, gate, test.when), then: { required: [field.name] } };
      if (rng.chance(0.6)) rule.else = rng.chance(0.5) ? { properties: { [field.name]: false } } : { not: { required: [field.name] } };
      presence.push(rule);
    } else if (roll < 0.55) {
      // "If this is given, that is given too", between two properties nothing else decides.
      const other = free.find((candidate) => !taken.has(candidate.name));
      if (other) {
        other.optional = true;
        taken.add(other.name);
        dependentRequired[field.name] = [other.name];
      }
    } else if (roll < 0.7) {
      // "If this is given, that other variable is narrowed."
      const other = free.find((candidate) => !taken.has(candidate.name));
      const effect = other ? targetEffect(rng, other) : undefined;
      if (other && effect) {
        taken.add(other.name);
        dependentSchemas[field.name] = { properties: { [other.name]: effect.then } };
      }
    }
  }
  let closed = rng.pick(['additionalProperties', 'unevaluatedProperties', 'open'] as const);
  // Ajv forgets the evaluated properties after `dependentSchemas`, so the two never go together here.
  if (Object.keys(dependentSchemas).length > 0 && (files || closed === 'unevaluatedProperties')) closed = files ? 'open' : 'additionalProperties';
  return { seed, fields, rules, presence, dependentRequired, dependentSchemas, closed, files, inline: false, unique: hasKey && rng.chance(0.5) };
}

const DRAFT = 'https://json-schema.org/draft/2020-12/schema';

/** Every `$ref` to a shared definition replaced by the definition itself. */
function inlined(node: Json): Json {
  if (Array.isArray(node)) return node.map(inlined);
  if (node === null || typeof node !== 'object') return node;
  const name = typeof node.$ref === 'string' ? /#\/\$defs\/([a-z_]+)$/.exec(node.$ref)?.[1] : undefined;
  if (name !== undefined && DEFS[name] !== undefined) return structuredClone(DEFS[name]);
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, inlined(value)]));
}

/** The schema documents of a blueprint, the table schema first. */
export function buildDocuments(blueprint: Blueprint): SchemaDocument[] {
  const { fields } = blueprint;
  const required = (list: Field[]): string[] => list.filter((field) => !field.optional).map((field) => field.name);
  const properties = (list: Field[]): Obj => Object.fromEntries(list.map((field) => [field.name, field.schema]));
  const allOf: Obj[] = [...blueprint.rules, ...blueprint.presence];
  const extras: Obj = {};
  if (Object.keys(blueprint.dependentRequired).length > 0) extras.dependentRequired = blueprint.dependentRequired;
  if (Object.keys(blueprint.dependentSchemas).length > 0) extras.dependentSchemas = blueprint.dependentSchemas;
  const table = (record: Obj): Obj => {
    const schema: Obj = { $schema: DRAFT, title: `Random table ${blueprint.seed}`, type: 'array', minItems: 1, items: record };
    if (blueprint.unique) schema.uniqueItems = true;
    return schema;
  };

  if (!blueprint.files || blueprint.inline) {
    const record: Obj = { type: 'object', properties: properties(fields), required: required(fields), ...extras };
    if (blueprint.closed === 'additionalProperties') record.additionalProperties = false;
    if (blueprint.closed === 'unevaluatedProperties') record.unevaluatedProperties = false;
    if (allOf.length > 0) record.allOf = allOf;
    if (blueprint.inline) return [{ uri: 'random.schema.json', schema: inlined(table(record)) }];
    return [{ uri: 'random.schema.json', schema: { ...table(record), $defs: structuredClone(DEFS) } }];
  }

  // The house layout: an index that composes category files, which share one definitions file.
  const base = `https://example.org/random/${blueprint.seed}/schemas/`;
  const half = Math.ceil(fields.length / 2);
  const categories = [fields.slice(0, half), fields.slice(half)].filter((list) => list.length > 0);
  const record: Obj = { type: 'object', allOf: [...categories.map((_, i) => ({ $ref: `categories/part${i + 1}.json` })), ...allOf], ...extras };
  if (blueprint.closed !== 'open') record.unevaluatedProperties = false;
  const documents: SchemaDocument[] = [{ uri: 'table/index.schema.json', schema: { $id: `${base}table/index.schema.json`, ...table(record) } }];
  categories.forEach((list, i) => {
    const schema: Obj = { $schema: DRAFT, $id: `${base}table/categories/part${i + 1}.json`, title: `Part ${i + 1}`, type: 'object', 'x-variable-group': `part${i + 1}`, properties: properties(list), required: required(list) };
    documents.push({ uri: `table/categories/part${i + 1}.json`, schema });
  });
  documents.push({ uri: 'common/defs.json', schema: { $schema: DRAFT, $id: `${base}common/defs.json`, title: 'Shared definitions', $defs: structuredClone(DEFS) } });
  return documents;
}

/** Smaller blueprints to try when one fails: a rule dropped, a variable dropped, a simpler layout. */
export function* simplifications(blueprint: Blueprint): Generator<Blueprint> {
  for (let i = 0; i < blueprint.rules.length; i++) yield { ...blueprint, rules: blueprint.rules.filter((_, j) => j !== i) };
  for (let i = 0; i < blueprint.presence.length; i++) yield { ...blueprint, presence: blueprint.presence.filter((_, j) => j !== i) };
  if (Object.keys(blueprint.dependentRequired).length > 0) yield { ...blueprint, dependentRequired: {} };
  if (Object.keys(blueprint.dependentSchemas).length > 0) yield { ...blueprint, dependentSchemas: {} };
  const mentioned = JSON.stringify([blueprint.rules, blueprint.presence, blueprint.dependentRequired, blueprint.dependentSchemas]);
  for (const field of blueprint.fields) {
    if (blueprint.fields.length > 1 && !mentioned.includes(`"${field.name}"`)) yield { ...blueprint, fields: blueprint.fields.filter((other) => other !== field) };
  }
  if (blueprint.unique) yield { ...blueprint, unique: false };
  if (blueprint.closed !== 'open') yield { ...blueprint, closed: 'open' };
  if (!blueprint.inline) yield { ...blueprint, inline: true };
}

/** Shrinks a failing blueprint: takes any simplification that still fails, until none does. */
export function shrink(blueprint: Blueprint, fails: (candidate: Blueprint) => boolean, budget = 300): Blueprint {
  let current = blueprint;
  for (let progress = true; progress && budget > 0; ) {
    progress = false;
    for (const candidate of simplifications(current)) {
      if (budget-- <= 0) break;
      if (fails(candidate)) {
        current = candidate;
        progress = true;
        break;
      }
    }
  }
  return current;
}

/** What a set of blueprints contains, to show that the random schemas are as varied as claimed. */
export function census(blueprints: readonly Blueprint[]): Record<string, number> {
  const counts: Record<string, number> = {};
  const add = (key: string, by = 1): void => {
    counts[key] = (counts[key] ?? 0) + by;
  };
  const visit = (fields: readonly Field[], nested: boolean): void => {
    for (const field of fields) {
      add(field.kind);
      if (nested && (field.kind === 'entries' || field.kind === 'group')) add('nested twice');
      if (field.fields) visit(field.fields, true);
    }
  };
  for (const blueprint of blueprints) {
    visit(blueprint.fields, false);
    const text = JSON.stringify(buildDocuments(blueprint));
    add('rules', blueprint.rules.length);
    add('presence rules', blueprint.presence.length);
    if (blueprint.files) add('several files');
    if (blueprint.unique) add('unique tables');
    for (const keyword of ['"else"', '"anyOf":[{"required"', '"allOf":[{"required"', '"not"', '"contains"', '"maxItems":0', '"dependentRequired"', '"dependentSchemas"', '"multipleOf"', '"exclusiveMinimum"', '"exclusiveMaximum"', '"$ref"', '"unevaluatedProperties"', '"type":"null"', '"format"', '"entity key"', '"time key"', '"items":{"properties"']) {
      if (text.includes(keyword)) add(keyword);
    }
  }
  return counts;
}
