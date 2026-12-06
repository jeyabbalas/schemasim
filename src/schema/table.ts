/**
 * Validation of a table as a whole.
 *
 * The engine proves every record valid against the record schema (the `items` of the index
 * schema) as it makes it. An index schema can also set conditions on the table as a whole: how
 * many records match a schema (`contains`), what the first records are (`prefixItems`),
 * alternatives and conditions over the whole array (`anyOf`, `oneOf`, `not`, `if`/`then`/`else`),
 * `unevaluatedItems`, `const` and `enum`. Records are not steered towards those, so the table is
 * checked once it is complete, and a table that fails them is never handed out.
 *
 * Tables are made in batches, written as they are made and split over parallel workers, so the
 * check never holds the table. Every condition on the table comes down to tests of one record at
 * a time (this record against `prefixItems/3`, against the `contains` schema), of which only a
 * number is kept: the first record that failed the test, or how many records passed it. A
 * {@link TableTally} holds those numbers for a stretch of records. The tallies of adjacent
 * stretches add up ({@link TableCheck.merge}), and the tally of the whole table settles every
 * keyword ({@link TableCheck.settle}).
 *
 * Left to other parts of schemasim: `minItems` and `maxItems` where they always apply (a number
 * of records outside them is refused before anything is simulated), the `items` that the rows
 * are proven against, and `uniqueItems` where it always applies (the generator makes rows
 * distinct). A `uniqueItems` that applies only under a condition (`anyOf`, `oneOf`, `not`, `if`,
 * `then`, `else`) is not supported: deciding it would mean keeping every row.
 */
import { SchemaSimError } from '../errors.js';
import { isObject, jsonEqual, type Json, type JsonObject, type SchemaNode } from '../json.js';
import type { Located, SchemaSet } from './resolve.js';
import { ownBase, referencePath, type ValidationIssue, type Validators } from './validate.js';

/** The counts of the table check for the records `from` to `to - 1`. Plain data, so that it can cross worker threads. */
export interface TableTally {
  from: number;
  to: number;
  /** Per test of a record: the first record that failed it (-1 for none), or for a counting test the number of records that passed. */
  tests: number[];
  /** Why the first record that failed a test failed it, when the test is a schema. */
  reasons: Array<ValidationIssue[] | null>;
  /**
   * Per `unevaluatedItems` keyword, the records that fail its schema as `[mask, first record]`
   * pairs, where the mask has a bit for every keyword that evaluated the record.
   */
  unevaluated: Array<Array<[number, number]>>;
}

/** A test applied to each record whose number is in `[from, to)`. */
interface RecordTest {
  from: number;
  to: number;
  /** `every`: the first record that fails it is kept; `count`: the records that pass it are counted. */
  mode: 'every' | 'count';
  test: (record: Json, index: number) => boolean;
  /** The schema the record is held to, for saying why it fails. */
  schema?: Located;
}

/** A keyword that evaluates records, as `unevaluatedItems` beside it needs to know. */
interface Contributor {
  evaluates: (record: Json, index: number) => boolean;
  /** It evaluates every record (`items`, `additionalItems`, a nested `unevaluatedItems`). */
  all: boolean;
  /** Its evaluation counts only when these subschemas came out as given (a passing `anyOf` branch, a `then` whose `if` held…). */
  gates: Array<{ node: TableNode; passes: boolean }>;
}

interface UnevaluatedSlot {
  test: (record: Json) => boolean;
  contributors: Contributor[];
}

/** A schema applied to the table: passes when all its checks hold. */
interface TableNode {
  path: string;
  checks: TableCheckItem[];
}

type TableCheckItem =
  | { kind: 'never'; keyword: string; message: string }
  | { kind: 'length'; keyword: 'minItems' | 'maxItems'; limit: number }
  | { kind: 'every'; keyword: string; test: number; path: string }
  | { kind: 'contains'; test: number; min: number; max: number }
  | { kind: 'equal'; keyword: 'const' | 'enum'; options: Array<{ test: number; length: number }> }
  | { kind: 'ref'; node: TableNode }
  | { kind: 'allOf'; nodes: TableNode[] }
  | { kind: 'anyOf' | 'oneOf'; nodes: TableNode[] }
  | { kind: 'not'; node: TableNode }
  | { kind: 'if'; condition: TableNode; then: TableNode | undefined; else: TableNode | undefined }
  | { kind: 'unevaluated'; slot: number };

const hasOwn = Object.prototype.hasOwnProperty;
const TYPES = new Set(['null', 'boolean', 'number', 'integer', 'string', 'array', 'object']);
/** `unevaluatedItems` of the table keeps a bit per keyword that evaluates records. */
const MAX_CONTRIBUTORS = 30;

function malformed(path: string, keyword: string, expected: string): SchemaSimError {
  return new SchemaSimError('schema', `${path}: "${keyword}" must be ${expected}.`);
}

function asSchema(value: unknown, path: string, keyword: string): SchemaNode {
  if (typeof value === 'boolean' || isObject(value)) return value;
  throw malformed(path, keyword, 'a schema (an object or a boolean)');
}

function schemaList(value: unknown, path: string, keyword: string): SchemaNode[] {
  if (!Array.isArray(value)) throw malformed(path, keyword, 'an array of schemas');
  return value.map((member) => asSchema(member, path, keyword));
}

function count(value: unknown, path: string, keyword: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw malformed(path, keyword, 'a non-negative integer');
  return value;
}

function joinOr(parts: readonly string[]): string {
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]!}`;
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

class Compiler {
  readonly tests: RecordTest[] = [];
  readonly slots: UnevaluatedSlot[] = [];
  /** The keywords that set conditions on the table, for telling the user. */
  readonly keywords = new Set<string>();
  /** Compiled nodes, for schemas that always apply to the table and for those that apply under a condition. */
  private readonly always = new Map<object, TableNode>();
  private readonly sometimes = new Map<object, TableNode>();
  private readonly stack = new Set<object>();

  constructor(
    private readonly set: SchemaSet,
    private readonly validators: Validators,
    /** The `items` schemas that every row is proven against as it is made. */
    private readonly proven: ReadonlySet<SchemaNode>,
  ) {}

  /**
   * Compile `schema` as applied to the table. `base` is the base URI in effect inside it. With
   * `always`, the schema applies whenever the table schema does (it is reached through `$ref`
   * and `allOf` only), and what other parts of schemasim guarantee is left out.
   */
  node(schema: SchemaNode, base: string, path: string, always: boolean): TableNode {
    if (schema === true) return { path, checks: [] };
    if (schema === false) return { path, checks: [{ kind: 'never', keyword: 'false schema', message: 'is not allowed (the schema is false)' }] };
    const cache = always ? this.always : this.sometimes;
    const cached = cache.get(schema);
    if (cached !== undefined) return cached;
    if (this.stack.has(schema)) {
      throw new SchemaSimError('schema', `${path}: the table schema refers back to itself without going into the records, so it can never be decided.`);
    }
    this.stack.add(schema);
    const node: TableNode = { path, checks: [] };
    try {
      this.fill(node, schema, base, path, always);
    } finally {
      this.stack.delete(schema);
    }
    cache.set(schema, node);
    return node;
  }

  private test(test: RecordTest): number {
    return this.tests.push(test) - 1;
  }

  private located(schema: SchemaNode, enclosingBase: string): Located {
    return { node: schema, base: ownBase(schema, enclosingBase) };
  }

  private fill(node: TableNode, schema: JsonObject, base: string, path: string, always: boolean): void {
    const checks = node.checks;
    const push = (keyword: string, check: TableCheckItem): void => {
      checks.push(check);
      this.keywords.add(keyword);
    };
    // Keywords for other kinds of value (properties, minimum, pattern…) do not apply to an array.

    if (schema.type !== undefined) {
      const types = Array.isArray(schema.type) ? schema.type : [schema.type];
      for (const type of types) {
        if (typeof type !== 'string' || !TYPES.has(type)) {
          throw new SchemaSimError('schema', `${path}: ${JSON.stringify(type)} is not a JSON Schema type (expected null, boolean, number, integer, string, array or object).`);
        }
      }
      if (!types.includes('array')) push('type', { kind: 'never', keyword: 'type', message: `must be ${joinOr(types as string[])} (got array)` });
    }
    if (hasOwn.call(schema, 'const')) push('const', this.equal('const', [schema.const!]));
    if (schema.enum !== undefined) {
      if (!Array.isArray(schema.enum)) throw malformed(path, 'enum', 'an array');
      push('enum', this.equal('enum', schema.enum));
    }

    if (!always) {
      if (schema.minItems !== undefined) push('minItems', { kind: 'length', keyword: 'minItems', limit: count(schema.minItems, path, 'minItems') });
      if (schema.maxItems !== undefined) push('maxItems', { kind: 'length', keyword: 'maxItems', limit: count(schema.maxItems, path, 'maxItems') });
    }
    if (schema.uniqueItems !== undefined) {
      if (typeof schema.uniqueItems !== 'boolean') throw malformed(path, 'uniqueItems', 'a boolean');
      if (schema.uniqueItems && !always) {
        throw new SchemaSimError(
          'schema',
          `${path}: "uniqueItems" applies to the table only under a condition (anyOf, oneOf, not, if, then or else). schemasim cannot check that without keeping every row: put "uniqueItems" where it always applies, or leave it out.`,
        );
      }
    }

    // `prefixItems` + `items`; the pre-2020 spelling was an array-valued `items` + `additionalItems`.
    const legacyTuple = Array.isArray(schema.items);
    const prefixKeyword = schema.prefixItems !== undefined ? 'prefixItems' : 'items';
    const prefix =
      schema.prefixItems !== undefined ? schemaList(schema.prefixItems, path, 'prefixItems') : legacyTuple ? schemaList(schema.items, path, 'items') : [];
    prefix.forEach((member, k) => {
      if (member === true) return;
      const located = this.located(member, base);
      const test = this.test({ from: k, to: k + 1, mode: 'every', test: this.validators.compile(located.node, located.base), schema: located });
      push(prefixKeyword, { kind: 'every', keyword: prefixKeyword, test, path: `${path}/${prefixKeyword}/${k}` });
    });
    const restKeyword = legacyTuple ? 'additionalItems' : 'items';
    const restNode = legacyTuple ? schema.additionalItems : schema.items;
    if (restNode !== undefined) {
      const rest = asSchema(restNode, path, restKeyword);
      // Rows are proven against the record schema as they are made.
      const proven = always && !legacyTuple && this.proven.has(rest);
      if (rest !== true && !proven) {
        const located = this.located(rest, base);
        const test = this.test({ from: prefix.length, to: Infinity, mode: 'every', test: this.validators.compile(located.node, located.base), schema: located });
        push(restKeyword, { kind: 'every', keyword: restKeyword, test, path: `${path}/${restKeyword}` });
      }
    }

    if (schema.contains !== undefined) {
      const contains = asSchema(schema.contains, path, 'contains');
      const min = schema.minContains === undefined ? 1 : count(schema.minContains, path, 'minContains');
      const max = schema.maxContains === undefined ? Infinity : count(schema.maxContains, path, 'maxContains');
      if (min > 0 || max < Infinity) {
        const located = this.located(contains, base);
        const test = this.test({ from: 0, to: Infinity, mode: 'count', test: this.validators.compile(located.node, located.base) });
        push('contains', { kind: 'contains', test, min, max });
      }
    }

    if (schema.$ref !== undefined) {
      if (typeof schema.$ref !== 'string') throw malformed(path, '$ref', 'a string');
      const target = this.set.resolve(schema.$ref, base);
      const child = this.node(target.node, target.base, referencePath(schema.$ref, base), always);
      if (child.checks.length > 0) checks.push({ kind: 'ref', node: child });
    }
    if (schema.allOf !== undefined) {
      const nodes = schemaList(schema.allOf, path, 'allOf')
        .map((member, i) => this.node(member, ownBase(member, base), `${path}/allOf/${i}`, always))
        .filter((child) => child.checks.length > 0);
      if (nodes.length > 0) checks.push({ kind: 'allOf', nodes });
    }
    for (const keyword of ['anyOf', 'oneOf'] as const) {
      if (schema[keyword] === undefined) continue;
      const members = schemaList(schema[keyword], path, keyword);
      if (members.length === 0) throw malformed(path, keyword, 'a non-empty array of schemas');
      const nodes = members.map((member, i) => this.node(member, ownBase(member, base), `${path}/${keyword}/${i}`, false));
      // An alternative without conditions on the table always matches.
      if (keyword === 'oneOf' || nodes.every((child) => child.checks.length > 0)) push(keyword, { kind: keyword, nodes });
    }
    if (schema.not !== undefined) {
      const negated = asSchema(schema.not, path, 'not');
      push('not', { kind: 'not', node: this.node(negated, ownBase(negated, base), `${path}/not`, false) });
    }
    if (schema.if !== undefined) {
      const branch = (keyword: 'if' | 'then' | 'else'): TableNode | undefined => {
        if (schema[keyword] === undefined) return undefined;
        const member = asSchema(schema[keyword], path, keyword);
        return this.node(member, ownBase(member, base), `${path}/${keyword}`, false);
      };
      const condition = branch('if')!;
      const then = branch('then');
      const otherwise = branch('else');
      const thenMatters = then !== undefined && then.checks.length > 0;
      const elseMatters = otherwise !== undefined && otherwise.checks.length > 0;
      if (thenMatters || elseMatters) {
        push('if', { kind: 'if', condition, then: thenMatters ? then : undefined, else: elseMatters ? otherwise : undefined });
      }
    }

    if (schema.unevaluatedItems !== undefined) {
      const unevaluated = asSchema(schema.unevaluatedItems, path, 'unevaluatedItems');
      if (unevaluated !== true) {
        const contributors: Contributor[] = [];
        this.contributors(schema, base, path, [], contributors, true, new Set());
        // A keyword that evaluates every record whenever the schema passes leaves nothing unevaluated.
        if (!contributors.some((contributor) => contributor.all && contributor.gates.length === 0)) {
          if (contributors.length > MAX_CONTRIBUTORS) {
            throw new SchemaSimError(
              'schema',
              `${path}: "unevaluatedItems" of the table depends on ${contributors.length} keywords that evaluate records; schemasim follows at most ${MAX_CONTRIBUTORS} at the level of the table.`,
            );
          }
          const located = this.located(unevaluated, base);
          const slot = this.slots.push({ test: this.validators.compile(located.node, located.base), contributors }) - 1;
          push('unevaluatedItems', { kind: 'unevaluated', slot });
        }
      }
    }
  }

  /** `const` or `enum` of the table: it equals one of the listed arrays, record by record. */
  private equal(keyword: 'const' | 'enum', candidates: readonly Json[]): TableCheckItem {
    const options = candidates.filter((candidate): candidate is Json[] => Array.isArray(candidate)).map((rows) => ({
      test: this.test({ from: 0, to: Infinity, mode: 'every', test: (record, index) => index < rows.length && jsonEqual(record, rows[index]) }),
      length: rows.length,
    }));
    return { kind: 'equal', keyword, options };
  }

  /**
   * The keywords that evaluate records for an `unevaluatedItems` in `schema` (the holder): its
   * own `prefixItems`, `items` and `contains`, and those of the subschemas applied to the table
   * in place, each with the outcomes it depends on. A subschema reached through `$ref` or
   * `allOf` adds no condition: if it fails, so does the holder.
   */
  private contributors(
    schema: SchemaNode,
    base: string,
    path: string,
    gates: Contributor['gates'],
    out: Contributor[],
    holder: boolean,
    visiting: Set<object>,
  ): void {
    if (!isObject(schema)) return;
    if (visiting.has(schema)) {
      throw new SchemaSimError('schema', `${path}: the table schema refers back to itself without going into the records, so it can never be decided.`);
    }
    visiting.add(schema);
    const legacyTuple = Array.isArray(schema.items);
    const prefix = Array.isArray(schema.prefixItems) ? schema.prefixItems.length : legacyTuple ? (schema.items as Json[]).length : 0;
    if (prefix > 0) out.push({ evaluates: (_record, index) => index < prefix, all: false, gates });
    if ((legacyTuple ? schema.additionalItems : schema.items) !== undefined) out.push({ evaluates: () => true, all: true, gates });
    if (schema.contains !== undefined) {
      const located = this.located(asSchema(schema.contains, path, 'contains'), base);
      out.push({ evaluates: this.validators.compile(located.node, located.base), all: false, gates });
    }
    if (!holder && schema.unevaluatedItems !== undefined) out.push({ evaluates: () => true, all: true, gates });

    const visit = (member: SchemaNode, memberBase: string, memberPath: string, more: Contributor['gates']): void =>
      this.contributors(member, memberBase, memberPath, more.length === 0 ? gates : [...gates, ...more], out, false, visiting);
    const conditional = (member: SchemaNode, memberPath: string): TableNode => this.node(member, ownBase(member, base), memberPath, false);
    if (typeof schema.$ref === 'string') {
      const target = this.set.resolve(schema.$ref, base);
      visit(target.node, target.base, referencePath(schema.$ref, base), []);
    }
    if (Array.isArray(schema.allOf)) {
      schema.allOf.forEach((member, i) => visit(member as SchemaNode, ownBase(member as SchemaNode, base), `${path}/allOf/${i}`, []));
    }
    for (const keyword of ['anyOf', 'oneOf'] as const) {
      const members = schema[keyword];
      if (!Array.isArray(members)) continue;
      members.forEach((member, i) => {
        const where = `${path}/${keyword}/${i}`;
        visit(member as SchemaNode, ownBase(member as SchemaNode, base), where, [{ node: conditional(member as SchemaNode, where), passes: true }]);
      });
    }
    if (schema.if !== undefined) {
      const condition = conditional(schema.if as SchemaNode, `${path}/if`);
      visit(schema.if as SchemaNode, ownBase(schema.if as SchemaNode, base), `${path}/if`, [{ node: condition, passes: true }]);
      for (const [keyword, holds] of [['then', true], ['else', false]] as const) {
        const member = schema[keyword] as SchemaNode | undefined;
        if (member === undefined) continue;
        const where = `${path}/${keyword}`;
        visit(member, ownBase(member, base), where, [{ node: condition, passes: holds }, { node: conditional(member, where), passes: true }]);
      }
    }
    // `not` passes only when its subschema fails, and a failing subschema evaluates nothing.
    visiting.delete(schema);
  }
}

/** What settling a tally works from: the tally, the length of the table and the outcomes found so far. */
interface Settling {
  tally: TableTally;
  length: number;
  outcomes: Map<TableNode, boolean>;
}

/** Counts records against a table check as they are made. */
export class TableRun {
  private next: number;
  private readonly counts: number[];
  private readonly reasons: Array<ValidationIssue[] | null>;
  private readonly failing: Array<Map<number, number>>;

  constructor(
    private readonly tests: readonly RecordTest[],
    private readonly slots: readonly UnevaluatedSlot[],
    private readonly validators: Validators,
    /** Number of the first record. */
    readonly from: number,
  ) {
    this.next = from;
    this.counts = tests.map((test) => (test.mode === 'every' ? -1 : 0));
    this.reasons = tests.map(() => null);
    this.failing = slots.map(() => new Map());
  }

  /** Count the next record (records are added in order, from record number `from` on). */
  add(record: Json): void {
    const index = this.next++;
    const tests = this.tests;
    for (let t = 0; t < tests.length; t++) {
      const test = tests[t]!;
      if (index < test.from || index >= test.to) continue;
      if (test.mode === 'count') {
        if (test.test(record, index)) this.counts[t]!++;
      } else if (this.counts[t]! < 0 && !test.test(record, index)) {
        this.counts[t] = index;
        if (test.schema !== undefined) {
          this.reasons[t] = this.validators
            .explain(test.schema.node, test.schema.base, record, 3)
            .map((issue) => ({ ...issue, instancePath: `/${index}${issue.instancePath}` }));
        }
      }
    }
    for (let s = 0; s < this.slots.length; s++) {
      const slot = this.slots[s]!;
      if (slot.test(record)) continue;
      let mask = 0;
      slot.contributors.forEach((contributor, bit) => {
        if (contributor.evaluates(record, index)) mask |= 1 << bit;
      });
      const failing = this.failing[s]!;
      if (!failing.has(mask)) failing.set(mask, index);
    }
  }

  /** The counts so far. */
  tally(): TableTally {
    return {
      from: this.from,
      to: this.next,
      tests: [...this.counts],
      reasons: [...this.reasons],
      unevaluated: this.failing.map((failing) => [...failing.entries()]),
    };
  }
}

/** The conditions that an index schema sets on the table as a whole. */
export class TableCheck {
  constructor(
    private readonly root: TableNode,
    private readonly tests: readonly RecordTest[],
    private readonly slots: readonly UnevaluatedSlot[],
    private readonly validators: Validators,
    /** The keywords that set the conditions, e.g. `["contains"]`. */
    readonly keywords: readonly string[],
  ) {}

  /** Start counting the records from number `from` on. */
  start(from = 0): TableRun {
    return new TableRun(this.tests, this.slots, this.validators, from);
  }

  /** Add up the tallies of adjacent stretches of records (in any order) into the tally of the stretch they make together. */
  merge(tallies: readonly TableTally[]): TableTally {
    if (tallies.length === 0) throw new Error('No tallies to merge.');
    // Empty stretches go before the stretch that starts where they are.
    const sorted = [...tallies].sort((a, b) => a.from - b.from || a.to - b.to);
    const merged: TableTally = {
      from: sorted[0]!.from,
      to: sorted[0]!.to,
      tests: [...sorted[0]!.tests],
      reasons: [...sorted[0]!.reasons],
      unevaluated: sorted[0]!.unevaluated.map((pairs) => pairs.map(([mask, index]): [number, number] => [mask, index])),
    };
    for (const tally of sorted.slice(1)) {
      if (tally.from !== merged.to) throw new Error(`Tallies of records ${merged.from}–${merged.to - 1} and ${tally.from}–${tally.to - 1} are not adjacent.`);
      merged.to = tally.to;
      this.tests.forEach((test, t) => {
        if (test.mode === 'count') merged.tests[t]! += tally.tests[t]!;
        else if (merged.tests[t]! < 0 && tally.tests[t]! >= 0) {
          merged.tests[t] = tally.tests[t]!;
          merged.reasons[t] = tally.reasons[t] ?? null;
        }
      });
      tally.unevaluated.forEach((pairs, s) => {
        const known = new Set(merged.unevaluated[s]!.map(([mask]) => mask));
        for (const [mask, index] of pairs) if (!known.has(mask)) merged.unevaluated[s]!.push([mask, index]);
      });
    }
    return merged;
  }

  /** Settle the tally of a whole table: an empty list when the table is valid, otherwise up to `limit` reasons why it is not. */
  settle(tally: TableTally, limit = 20): ValidationIssue[] {
    if (tally.from !== 0) throw new Error(`The tally starts at record ${tally.from}: only the tally of a whole table can be settled.`);
    const settling: Settling = { tally, length: tally.to, outcomes: new Map() };
    if (this.passes(this.root, settling)) return [];
    const issues: ValidationIssue[] = [];
    this.explain(this.root, settling, issues, Math.max(1, limit));
    if (issues.length === 0) issues.push({ instancePath: '', keyword: 'schema', message: 'does not match the table schema', schemaPath: this.root.path });
    return issues;
  }

  private passes(node: TableNode, settling: Settling): boolean {
    const known = settling.outcomes.get(node);
    if (known !== undefined) return known;
    const outcome = node.checks.every((check) => this.holds(check, settling));
    settling.outcomes.set(node, outcome);
    return outcome;
  }

  private holds(check: TableCheckItem, settling: Settling): boolean {
    const { tally, length } = settling;
    switch (check.kind) {
      case 'never':
        return false;
      case 'length':
        return check.keyword === 'minItems' ? length >= check.limit : length <= check.limit;
      case 'every':
        return tally.tests[check.test]! < 0;
      case 'contains': {
        const found = tally.tests[check.test]!;
        return found >= check.min && found <= check.max;
      }
      case 'equal':
        return check.options.some((option) => tally.tests[option.test]! < 0 && length === option.length);
      case 'ref':
        return this.passes(check.node, settling);
      case 'allOf':
        return check.nodes.every((node) => this.passes(node, settling));
      case 'anyOf':
        return check.nodes.some((node) => this.passes(node, settling));
      case 'oneOf':
        return check.nodes.filter((node) => this.passes(node, settling)).length === 1;
      case 'not':
        return !this.passes(check.node, settling);
      case 'if': {
        const branch = this.passes(check.condition, settling) ? check.then : check.else;
        return branch === undefined || this.passes(branch, settling);
      }
      case 'unevaluated':
        return this.firstUnevaluated(check.slot, settling) === undefined;
    }
  }

  /** The first record that no counting keyword evaluated and that fails `unevaluatedItems`, if any. */
  private firstUnevaluated(slot: number, settling: Settling): number | undefined {
    let counted = 0;
    this.slots[slot]!.contributors.forEach((contributor, bit) => {
      if (contributor.gates.every((gate) => this.passes(gate.node, settling) === gate.passes)) counted |= 1 << bit;
    });
    let first: number | undefined;
    for (const [mask, index] of settling.tally.unevaluated[slot]!) {
      if ((mask & counted) === 0 && (first === undefined || index < first)) first = index;
    }
    return first;
  }

  private explain(node: TableNode, settling: Settling, issues: ValidationIssue[], limit: number): void {
    const add = (instancePath: string, keyword: string, message: string, schemaPath = `${node.path}/${keyword}`): void => {
      if (issues.length < limit) issues.push({ instancePath, keyword, message, schemaPath });
    };
    const { tally, length } = settling;
    for (const check of node.checks) {
      if (issues.length >= limit) return;
      if (this.holds(check, settling)) continue;
      switch (check.kind) {
        case 'never':
          add('', check.keyword, check.message, check.keyword === 'false schema' ? node.path : undefined);
          break;
        case 'length':
          add('', check.keyword, `must have ${check.keyword === 'minItems' ? 'at least' : 'at most'} ${plural(check.limit, 'record')} (has ${length})`);
          break;
        case 'every': {
          const index = tally.tests[check.test]!;
          add(`/${index}`, check.keyword, `record ${index} does not match the schema at ${check.path}`, check.path);
          for (const reason of tally.reasons[check.test] ?? []) if (issues.length < limit) issues.push(reason);
          break;
        }
        case 'contains': {
          const found = tally.tests[check.test]!;
          const [bound, limitOf] = found < check.min ? ['at least', check.min] : ['at most', check.max];
          add('', 'contains', `must contain ${bound} ${plural(limitOf, 'record')} matching the "contains" schema (found ${found} of ${length})`);
          break;
        }
        case 'equal':
          add('', check.keyword, check.keyword === 'const' ? 'must be equal to the table given in "const"' : 'must be one of the tables listed in "enum"');
          break;
        case 'ref':
          this.explain(check.node, settling, issues, limit);
          break;
        case 'allOf':
          for (const child of check.nodes) if (!this.passes(child, settling)) this.explain(child, settling, issues, limit);
          break;
        case 'anyOf':
        case 'oneOf': {
          const matching = check.nodes.filter((child) => this.passes(child, settling)).length;
          if (matching > 1) {
            add('', 'oneOf', `must match exactly one alternative of "oneOf", but matches ${matching}`);
          } else {
            add('', check.kind, `must match ${check.kind === 'anyOf' ? 'at least one alternative' : 'exactly one alternative'} of "${check.kind}" (matches none)`);
            for (const child of check.nodes) this.explain(child, settling, issues, limit);
          }
          break;
        }
        case 'not':
          add('', 'not', 'must not match the schema under "not"');
          break;
        case 'if': {
          const branch = this.passes(check.condition, settling) ? check.then : check.else;
          if (branch !== undefined) this.explain(branch, settling, issues, limit);
          break;
        }
        case 'unevaluated': {
          const index = this.firstUnevaluated(check.slot, settling)!;
          add(`/${index}`, 'unevaluatedItems', `record ${index} is not evaluated by prefixItems, items or contains, and does not match "unevaluatedItems"`);
          break;
        }
      }
    }
  }
}

/**
 * The conditions that the index schema `root` sets on the table as a whole, or undefined when
 * it sets none beyond what is enforced elsewhere. `proven` holds the `items` schemas that every
 * row is proven against as it is made. Throws a `SchemaSimError` for conditions that cannot be
 * checked.
 */
export function compileTableCheck(set: SchemaSet, validators: Validators, root: Located, proven: ReadonlySet<SchemaNode>): TableCheck | undefined {
  const compiler = new Compiler(set, validators, proven);
  const node = compiler.node(root.node, root.base, `${root.base}#`, true);
  if (node.checks.length === 0) return undefined;
  return new TableCheck(node, compiler.tests, compiler.slots, validators, [...compiler.keywords]);
}
