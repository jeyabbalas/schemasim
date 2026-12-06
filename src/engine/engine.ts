/**
 * The generation engine: plans for every value of a table model, and the loop that turns a
 * record number into a valid record.
 *
 * Every record is generated from its own random stream, derived from the seed and the record's
 * number. Record 1,234,567 is therefore the same whether the data are produced in one go, in
 * batches, in parallel workers or on another machine.
 */
import { SchemaSimError } from '../errors.js';
import { show, type Json, type JsonObject } from '../json.js';
import { Permutation, Xoshiro128, absorb, seedWords, type State4 } from '../rng.js';
import { DOMAIN_ALL, complementDomain, type Domain } from '../schema/domain.js';
import type { RecordModel, TableModel, ValueModel } from '../schema/model.js';
import type { NumSet } from '../schema/numset.js';
import type { Located } from '../schema/resolve.js';
import { RecordPlan } from './record.js';
import { Diagnostics, FAILED, type EngineOptions, type Gen, type Narrowing, type Source } from './types.js';
import { ValuePlan, type ArrayPlan } from './value.js';

/** Identifier spaces larger than this are treated as this large (plenty, and exact in a double). */
const MAX_IDENTIFIERS = 2 ** 52;

export interface RecordOptions {
  /** Prove every finished record valid against the schema with the independent validator. Default true. */
  validate?: boolean;
  /** Attempts per record before giving up. Default 200. */
  maxAttempts?: number;
}

/** The k-th member (ascending) of a set of integers. */
function integerIndexer(set: NumSet): { size: number; at(index: number): number } | undefined {
  if (!set.integersOnly) return undefined;
  const pieces = set.pieces();
  if (pieces.length === 0) return undefined;
  if (!Number.isFinite(pieces[0]!.lo)) return undefined;
  const starts: number[] = [];
  let size = 0;
  for (const piece of pieces) {
    starts.push(size);
    size += piece.hi - piece.lo + 1;
  }
  return {
    size,
    at(index) {
      let lo = 0;
      let hi = pieces.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1;
        if (starts[mid]! <= index) lo = mid;
        else hi = mid - 1;
      }
      return pieces[lo]!.lo + (index - starts[lo]!);
    },
  };
}

export class Engine {
  readonly root: RecordPlan;
  readonly seed: readonly [number, number];
  private ids = 0;
  private readonly valuePlans = new Map<ValueModel, ValuePlan>();
  private readonly recordPlans = new Map<RecordModel, RecordPlan>();
  private readonly schemaNarrowings = new WeakMap<object, [Narrowing | undefined, Narrowing | undefined]>();
  private required: Narrowing | undefined;
  private finalized = false;
  private missing = false;
  private readonly gen: Gen;
  private readonly base: State4 = [0, 0, 0, 0];
  private readonly words = [0, 0, 0, 0, 0];

  constructor(
    readonly model: TableModel,
    readonly options: EngineOptions,
  ) {
    this.seed = seedWords(options.seed);
    this.gen = { rng: new Xoshiro128(), recordIndex: 0, diagnostics: new Diagnostics(), observing: false, replaying: false };
    this.root = this.recordPlan(model.record);
  }

  nextId(): number {
    return ++this.ids;
  }

  valuePlan(model: ValueModel): ValuePlan {
    let plan = this.valuePlans.get(model);
    if (!plan) {
      plan = new ValuePlan(this, model);
      this.valuePlans.set(model, plan);
    }
    return plan;
  }

  recordPlan(model: RecordModel): RecordPlan {
    let plan = this.recordPlans.get(model);
    if (!plan) {
      plan = new RecordPlan(this, model);
      this.recordPlans.set(model, plan);
    }
    return plan;
  }

  /** Every value plan (variables at all levels, list elements, lookup values). */
  allValuePlans(): ValuePlan[] {
    return [...this.valuePlans.values()];
  }

  /** Every record plan: the table's row first, then nested groups and list entries. */
  allRecordPlans(): RecordPlan[] {
    return [...this.recordPlans.values()];
  }

  /** Does any variable go missing? (Set by {@link finalize}.) */
  get hasMissing(): boolean {
    return this.missing;
  }

  conjuncts(schema: Located): Located[] {
    return this.model.conjuncts(schema);
  }

  /** "The value satisfies this schema" (or violates it) as a restriction. One object per schema and polarity. */
  schemaNarrowing(schema: Located, positive: boolean): Narrowing {
    const node = schema.node;
    const holder: object = typeof node === 'boolean' ? (node ? TRUE_SCHEMA : FALSE_SCHEMA) : node;
    let pair = this.schemaNarrowings.get(holder);
    if (!pair) {
      pair = [undefined, undefined];
      this.schemaNarrowings.set(holder, pair);
    }
    const slot = positive ? 0 : 1;
    let narrowing = pair[slot];
    if (!narrowing) {
      const check = this.model.validators.compile(node, schema.base);
      const domains = this.model.domains;
      let domain: Domain | undefined;
      narrowing = positive
        ? {
            id: this.nextId(),
            allowsAbsent: true,
            check,
            domain: () => (domain ??= domains.of(node, schema.base)),
            literals: { positive: [schema], negative: [] },
          }
        : {
            id: this.nextId(),
            allowsAbsent: true,
            check: (value) => !check(value),
            domain: () => (domain ??= complementDomain(domains.of(node, schema.base))),
            literals: { positive: [], negative: [schema] },
          };
      pair[slot] = narrowing;
    }
    return narrowing;
  }

  /** "The property must be present" as a restriction. */
  presenceNarrowing(): Narrowing {
    return (this.required ??= {
      id: this.nextId(),
      allowsAbsent: false,
      check: () => true,
      domain: () => DOMAIN_ALL,
    });
  }

  // -------------------------------------------------------------------------------------------
  // Default sources
  // -------------------------------------------------------------------------------------------

  /**
   * Distinct values for every record: a pattern's strings or a range's integers, visited in
   * a scrambled order (so identifiers look arbitrary, as study identifiers do). Undefined when
   * the variable's values cannot be enumerated.
   */
  uniqueSource(plan: ValuePlan): Source | undefined {
    const pick = this.enumerable(plan);
    if (!pick) return undefined;
    const size = Math.min(pick.size, MAX_IDENTIFIERS);
    if (!Number.isFinite(pick.size)) {
      return { parents: [], capacity: Infinity, select: (_frame, gen) => ({ kind: 'computed', value: pick.at(gen.recordIndex) }) };
    }
    const permutation = new Permutation(size, this.options.seed, plan.key);
    return {
      parents: [],
      capacity: size,
      select: (_frame, gen) => ({ kind: 'computed', value: gen.recordIndex < size ? pick.at(permutation.at(gen.recordIndex)) : undefined }),
    };
  }

  /** The entries of a list numbered in order: first value, second value… */
  sequenceSource(plan: ValuePlan): Source | undefined {
    const pick = this.enumerable(plan);
    if (!pick) return undefined;
    return {
      parents: [],
      sequence: true,
      capacity: pick.size,
      select: (frame) => ({ kind: 'computed', value: frame.index >= 1 && frame.index <= pick.size ? pick.at(frame.index - 1) : undefined }),
    };
  }

  /** The substantive values of a variable as an indexed sequence, when it has one. */
  private enumerable(plan: ValuePlan): { size: number; at(index: number): Json } | undefined {
    for (const cell of plan.cells) {
      if (cell.cell.kind !== 'value') continue;
      if (cell.type === 'string' && cell.text.at && cell.text.size > 1) {
        const at = cell.text.at.bind(cell.text);
        return { size: cell.text.size >= Number.MAX_SAFE_INTEGER ? Infinity : cell.text.size, at };
      }
      if (cell.type === 'number') {
        const indexer = integerIndexer(cell.set);
        if (!indexer || indexer.size < 2) continue;
        const encode = cell.backing?.encode;
        return { size: indexer.size, at: encode ? (index) => encode(indexer.at(index)) : (index) => indexer.at(index) };
      }
    }
    // A key written as a list of codes (`enum`, or `oneOf` of labelled constants): the codes, in the schema's order.
    const codes: Json[] = [];
    for (const cell of plan.cells) if (cell.type === 'const' && cell.cell.kind === 'value') codes.push(cell.cell.value);
    if (codes.length > 1) return { size: codes.length, at: (index) => codes[index]! };
    return undefined;
  }

  /** Sources that follow from the schema's own annotations, for variables the specification says nothing about. */
  private applyDefaultSources(): void {
    for (const record of this.allRecordPlans()) {
      const variables = record.model.variables;
      const roles = variables.map((variable) => (variable.role ?? '').toLowerCase());
      const isRoot = record === this.root;
      const isEntry = record.model.path.endsWith('[]');
      const hasTimeKey = roles.includes('time key');
      record.plans.forEach((plan, v) => {
        if (plan.source) return;
        const role = roles[v]!;
        let source: Source | undefined;
        if (isRoot && (role === 'primary key' || (role === 'entity key' && !hasTimeKey))) source = this.uniqueSource(plan);
        else if (isEntry && (role === 'primary key' || role === 'entity key')) source = this.sequenceSource(plan);
        if (source) plan.source = source;
      });
      // A time key inside a list (visit dates, ages at events) rises from one entry to the next,
      // unless a rule of the entry ties it to the other fields.
      if (!isEntry) continue;
      const time = roles.indexOf('time key');
      if (time < 0 || record.model.constraints.some((constraint) => constraint.variables.includes(time))) continue;
      const plan = record.plans[time]!;
      if (plan.source?.sequence || plan.source?.capacity !== undefined) continue;
      if (!plan.cells.some((cell) => cell.type === 'number' && cell.cell.kind === 'value')) continue;
      for (const array of this.arraysOf(record)) array.rise(plan, variables[time]!.name, true, true);
    }
  }

  /** The lists whose entries are this record. */
  arraysOf(record: RecordPlan): ArrayPlan[] {
    const found: ArrayPlan[] = [];
    for (const plan of this.valuePlans.values()) {
      for (const cell of plan.cells) if (cell.type === 'array' && cell.plan.entryRecord === record) found.push(cell.plan);
    }
    return found;
  }

  /** The lists whose elements are this value. */
  arraysWithElement(element: ValuePlan): ArrayPlan[] {
    const found: ArrayPlan[] = [];
    for (const plan of this.valuePlans.values()) {
      for (const cell of plan.cells) if (cell.type === 'array' && cell.plan.element === element) found.push(cell.plan);
    }
    return found;
  }

  /** Call once, after the specification has been applied to the plans. */
  finalize(): void {
    if (this.finalized) return;
    this.finalized = true;
    this.applyDefaultSources();
    // Nested plans are created while their parents are; finalizing may not create more.
    for (const record of this.allRecordPlans()) record.finalize();
    this.missing = this.root.hasMissing;
  }

  /** Switch observation on or off: while on, sources are told the complete-data values that were settled. */
  observe(on: boolean): void {
    this.gen.observing = on;
  }

  /**
   * How many distinct records the table can hold, as far as identifiers limit it. A value that
   * differs from record to record limits the table wherever it sits: in the record itself, in
   * a group of it, or (the same for all of them) in the entries of one of its lists.
   */
  get capacity(): number {
    let capacity = Infinity;
    for (const plan of this.valuePlans.values()) {
      const source = plan.source;
      if (source && !source.sequence && source.capacity !== undefined) capacity = Math.min(capacity, source.capacity);
    }
    return capacity;
  }

  /** Paths of the variables that limit {@link capacity}. */
  capacityLimits(): Array<{ path: string; capacity: number }> {
    const limits: Array<{ path: string; capacity: number }> = [];
    for (const plan of this.valuePlans.values()) {
      const source = plan.source;
      if (source && !source.sequence && source.capacity !== undefined && Number.isFinite(source.capacity)) {
        limits.push({ path: plan.model.path, capacity: source.capacity });
      }
    }
    return limits;
  }

  // -------------------------------------------------------------------------------------------
  // Records
  // -------------------------------------------------------------------------------------------

  /**
   * Generate record number `index` (0-based). `shift` selects an alternative version of the
   * same record, used when a finished record must be replaced (duplicate rows).
   */
  record(index: number, diagnostics: Diagnostics, options: RecordOptions = {}, shift = 0): JsonObject {
    if (!this.finalized) this.finalize();
    const gen = this.gen;
    gen.recordIndex = index;
    gen.diagnostics = diagnostics;
    gen.replaying = false;
    const maxAttempts = options.maxAttempts ?? 200;
    const validate = options.validate !== false;
    const words = this.words;
    words[0] = this.seed[0];
    words[1] = this.seed[1];
    words[2] = index >>> 0;
    words[3] = Math.floor(index / 4294967296) >>> 0;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      words[4] = (attempt + shift * 65_536) >>> 0;
      absorb(words, this.base);
      diagnostics.attempts++;
      const record = this.root.runRoot(gen, this.base);
      if (record === FAILED) continue;
      if (validate && !this.model.validateRecord(record)) {
        diagnostics.validationFailures++;
        if (diagnostics.validationSamples.length < 5) diagnostics.validationSamples.push(this.model.explainRecord(record, 5));
        continue;
      }
      diagnostics.records++;
      if (attempt > 0) diagnostics.retried++;
      return record;
    }
    throw new SchemaSimError('generation', this.failureMessage(index, maxAttempts, diagnostics), { diagnostics });
  }

  private failureMessage(index: number, attempts: number, diagnostics: Diagnostics): string {
    const lines = [`Could not generate a valid record (record ${index + 1}) in ${attempts} attempts.`];
    const top = (map: Map<string, number>): Array<[string, number]> => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    if (diagnostics.outOfRange.size > 0) {
      lines.push('Computed values outside what the schema allows:');
      for (const [path, count] of top(diagnostics.outOfRange)) {
        lines.push(`  ${path}: ${count} time(s), e.g. ${show(diagnostics.outOfRangeExamples.get(path))}`);
      }
    }
    if (diagnostics.deadEnds.size > 0) {
      lines.push('Variables left without any allowed value (the rules and the values drawn before them rule everything out):');
      for (const [path, count] of top(diagnostics.deadEnds)) lines.push(`  ${path}: ${count} time(s)`);
    }
    if (diagnostics.validationSamples.length > 0) {
      lines.push('Finished records that the schema rejected, for example:');
      for (const issue of diagnostics.validationSamples[0]!.slice(0, 5)) {
        lines.push(`  ${issue.instancePath || '(record)'}: ${issue.message}`);
      }
    }
    lines.push('Run a check of the specification for details, or relax the distributions that conflict with the schema.');
    return lines.join('\n');
  }
}

const TRUE_SCHEMA = {};
const FALSE_SCHEMA = {};
