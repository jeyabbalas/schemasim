/**
 * The compiled model of a table: what the JSON Schemas say, reorganised for simulation.
 *
 * A record is a list of variables. Each variable has *cells*: the mutually exclusive
 * alternatives its schema offers — coded levels (`const`), numeric ranges, free or patterned
 * text, lists, groups — each labelled and classified as a substantive value or a sentinel.
 * Everything that links variables (skip rules and other record-level keywords) becomes a list
 * of constraints over atoms (see cond.ts). Lists and groups hold nested models of the same kind.
 */
import { SchemaSimError } from '../errors.js';
import { isObject, valueKey, type Json, type SchemaNode } from '../json.js';
import {
  COND_FALSE,
  COND_TRUE,
  andCond,
  atomCond,
  atomsOf,
  hasOpaque,
  notCond,
  oneCond,
  orCond,
  splitCond,
  type Atom,
  type Cond,
} from './cond.js';
import {
  DOMAIN_ALL,
  Domains,
  StrSet,
  TRI_ALL,
  TRI_NONE,
  domainTypes,
  domainIsEmpty,
  intersectDomains,
  patternRegExp,
  type Domain,
} from './domain.js';
import { classifyLevel, type KindSource, type ValueKind } from './kinds.js';
import { NumSet } from './numset.js';
import type { Located, RootCandidate, SchemaSet } from './resolve.js';
import { compileTableCheck, type TableCheck } from './table.js';
import { Validators, type ValidationIssue } from './validate.js';

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

interface CellBase {
  /** Position within `ValueModel.cells`. */
  index: number;
  kind: ValueKind;
  kindSource: KindSource;
  /** The alternative's title in the schema. */
  label?: string;
  description?: string;
  /** Name of the shared definition the alternative refers to (e.g. `not_applicable`). */
  ref?: string;
}
/** One exact value: a coded level, a sentinel code, `null`, `true`… */
export interface ConstCell extends CellBase {
  type: 'const';
  value: Json;
  /** `valueKey(value)`. */
  key: string;
}
/** A set of numbers (a measured range), excluding the values claimed by const cells. */
export interface NumberCell extends CellBase {
  type: 'number';
  set: NumSet;
  /** `multipleOf` in force, if any. */
  multipleOf?: number;
}
/** Free or patterned text. */
export interface StringCell extends CellBase {
  type: 'string';
  set: StrSet;
}
/** A list (of values or of entries). */
export interface ArrayCell extends CellBase {
  type: 'array';
  model: ArrayModel;
}
/** A group (fixed fields) or a lookup (free keys). */
export interface ObjectCell extends CellBase {
  type: 'object';
  model: RecordModel | LookupModel;
}
export type Cell = ConstCell | NumberCell | StringCell | ArrayCell | ObjectCell;

/** A compiled value schema: a variable, a list element or a lookup value. */
export interface ValueModel {
  /** Path from the record root, e.g. `age`, `pregnancies[]`, `pregnancies[].outcome`, `address.city`, `labs.*`. */
  path: string;
  /** The schemas that all apply to the value. */
  schemas: Located[];
  title?: string;
  description?: string;
  /** `x-unit`. */
  unit?: string;
  /** `x-role`, e.g. "primary key", "entity key". */
  role?: string;
  /** `format` annotation of the (string) value, if any. */
  format?: string;
  /** Other `x-*` annotations found on the declaration. */
  annotations: Record<string, Json>;
  cells: Cell[];
  /** Every value the schemas admit (see domain.ts for what "approximately" means). */
  domain: Domain;
  /** Exact membership test: the value satisfies every schema. */
  check: (value: Json) => boolean;
  /** The schemas place no constraint at all on the value. */
  unconstrained: boolean;
}

export interface VariableModel extends ValueModel {
  /** Position within `RecordModel.variables`. */
  index: number;
  /** Property name. */
  name: string;
  required: boolean;
  /** Declared unconditionally (not only inside a rule). Undeclared variables are left out unless a rule requires them. */
  declared: boolean;
  /** The schema forbids the property outright. */
  forbidden: boolean;
  /** `x-variable-group` (or title) of the category file that declares it. */
  group?: string;
}

export type RuleType =
  /** Pins the target to a sentinel code (skipped by design). */
  | 'skip'
  /** Forbids a sentinel code (the question applies). */
  | 'applicability'
  /** Narrows the target among substantive values (consistency between variables). */
  | 'narrow'
  /** Requires or forbids the presence of a property. */
  | 'presence'
  | 'other';

/** An `if`/`then`/`else` found in the always-applied part of a record schema. */
export interface RuleModel {
  index: number;
  /** The rule's `$comment`. */
  comment?: string;
  /** `x-provenance`, verbatim. */
  provenance?: Json;
  /** Variables the condition reads. */
  gates: number[];
  /** Variables the consequence constrains. */
  targets: number[];
  type: RuleType;
  /** Indexes into `RecordModel.constraints` (the `then` part and, if any, the `else` part). */
  constraints: number[];
  /** The rule's `if`, as a formula over the record's atoms. */
  condition: Cond;
  /** What must hold when the condition does (`then`). */
  consequence: Cond;
  /** What must hold when it does not (`else`); TRUE when the rule has none. */
  alternative: Cond;
}

export interface Constraint {
  index: number;
  cond: Cond;
  /** Distinct atoms used. */
  atoms: number[];
  /** Distinct variables involved (all variables when the formula holds an opaque predicate). */
  variables: number[];
  /** A short description for messages. */
  label: string;
  /** Index of the rule it came from, if any. */
  rule?: number;
}

/** A group of named fields: the record itself, a nested group, or one entry of a list. */
export interface RecordModel {
  type: 'record';
  path: string;
  variables: VariableModel[];
  byName: Map<string, number>;
  atoms: Atom[];
  constraints: Constraint[];
  rules: RuleModel[];
  /** Predicates over the complete record object, referenced by `opaque` formula nodes. */
  opaques: Array<(record: Json) => boolean>;
  /** Undeclared properties are forbidden (`unevaluatedProperties` / `additionalProperties: false`). */
  closed: boolean;
  /** The schemas that describe the object. */
  schemas: Located[];
}

/** An object with free keys (`propertyNames` + `additionalProperties`). */
export interface LookupModel {
  type: 'lookup';
  path: string;
  /** Allowed key names when they are enumerated. */
  keyValues?: string[];
  /** Otherwise: the set of allowed key strings. */
  keySet: StrSet;
  value: ValueModel;
  minProperties: number;
  maxProperties: number;
  schemas: Located[];
}

export interface ArrayModel {
  path: string;
  /** Element model for positions beyond `prefix`. Undefined when the schema says nothing about elements. */
  element?: ValueModel;
  /** Models of leading positions (`prefixItems`). */
  prefix: ValueModel[];
  minItems: number;
  maxItems: number;
  uniqueItems: boolean;
  /** `contains` requirements. */
  contains: Array<{ schema: Located; min: number; max: number }>;
  schemas: Located[];
}

export interface TableModel {
  set: SchemaSet;
  validators: Validators;
  domains: Domains;
  /** The index schema that was selected. */
  root: RootCandidate;
  title?: string;
  description?: string;
  record: RecordModel;
  /** Row-count bounds of the table (`minItems` / `maxItems` of the index schema). */
  minItems: number;
  maxItems: number;
  /** Rows must be pairwise distinct (`uniqueItems`). */
  uniqueItems: boolean;
  /** Proves one record valid against the record schema. Independent of the generator. */
  validateRecord: (record: Json) => boolean;
  /** Why a record is invalid (empty when valid). */
  explainRecord: (record: Json, limit?: number) => ValidationIssue[];
  /**
   * What the index schema requires of the table as a whole beyond its rows and their number
   * (`contains`, `prefixItems`, conditions over the whole array…). Records are not steered
   * towards it: a finished table is checked against it. Undefined when there is nothing to check.
   */
  tableCheck?: TableCheck;
  /** The schema objects that all apply wherever the given one applies (itself, `$ref` targets, `allOf` members). */
  conjuncts: (schema: Located) => Located[];
  /** Things the user should know about the schema (unconstrained variables, unresolved conveniences…). */
  warnings: string[];
}

export interface CompileOptions {
  /** Which index schema to use when the set has several: a file name, `$id` or title. */
  root?: string;
  /** Treat `format` as a constraint when validating. Default false (annotation, as in JSON Schema 2020-12). */
  assertFormats?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

type Node = Record<string, unknown>;

function asNode(value: unknown): Node | undefined {
  return isObject(value) ? (value as Node) : undefined;
}

function isSchema(value: unknown): value is SchemaNode {
  return typeof value === 'boolean' || isObject(value);
}

/** Append a property name to a path. */
export function childPath(parent: string, name: string): string {
  const simple = /^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(name);
  if (parent === '') return simple || !/[.[\]*"]/.test(name) ? name : `[${JSON.stringify(name)}]`;
  return simple ? `${parent}.${name}` : `${parent}[${JSON.stringify(name)}]`;
}

function rebase(node: Node, base: string): string {
  if (typeof node.$id === 'string') {
    try {
      return new URL(node.$id, base).href.split('#')[0]!;
    } catch {
      return base;
    }
  }
  return base;
}

interface Annotations {
  title?: string;
  description?: string;
  kind?: string;
  ref?: string;
  unit?: string;
  role?: string;
  format?: string;
  extra: Record<string, Json>;
}

/** One alternative of a value schema. */
interface Branch {
  leaf: Located;
  /** Alternatives between the declaration and the leaf whose other keywords also apply. */
  wrappers: Located[];
  label?: string;
  description?: string;
  annotation?: string;
  ref?: string;
}

interface RecordContext {
  path: string;
  names: string[];
  byName: Map<string, number>;
  atoms: Atom[];
  atomIndex: Map<string, number>;
  opaques: Array<(record: Json) => boolean>;
  declarations: Located[][];
  required: Set<number>;
  forbidden: Set<number>;
  groups: Map<number, string>;
  closed: boolean;
  /** Union keyword arrays that were expanded into cells and must not be compiled again as conditions. */
  descended: Set<unknown>;
  pending: Array<{ cond: Cond; label: string; rule?: number }>;
  rules: Array<{ comment?: string; provenance?: Json; condition: Cond; consequence: Cond; alternative: Cond; constraints: number[] }>;
}

const MAX_DEPTH = 24;

// ---------------------------------------------------------------------------------------------
// Compiler
// ---------------------------------------------------------------------------------------------

class ModelCompiler {
  readonly warnings: string[] = [];
  private readonly active = new Set<object>();
  private readonly unfolding = new Set<object>();

  constructor(
    readonly set: SchemaSet,
    readonly validators: Validators,
    readonly domains: Domains,
  ) {}

  private resolve(ref: string, base: string): Located {
    return this.set.resolve(ref, base);
  }

  /** The schema objects that all apply wherever `loc` applies: itself, `$ref` targets and `allOf` members, recursively. */
  conjuncts(loc: Located, out: Located[] = [], seen = new Set<object>()): Located[] {
    const node = asNode(loc.node);
    if (!node || seen.has(node)) return out;
    seen.add(node);
    const base = rebase(node, loc.base);
    out.push({ node: node as SchemaNode, base });
    if (typeof node.$ref === 'string') this.conjuncts(this.resolve(node.$ref, base), out, seen);
    if (Array.isArray(node.allOf)) {
      for (const sub of node.allOf) if (isSchema(sub)) this.conjuncts({ node: sub, base }, out, seen);
    }
    return out;
  }

  /** Annotations of a schema: its own, completed from the `$ref` chain (siblings of `$ref` win over the target). */
  annotations(loc: Located): Annotations {
    const result: Annotations = { extra: {} };
    let current: Located | undefined = loc;
    for (let hops = 0; current && hops < 16; hops++) {
      const node = asNode(current.node);
      if (!node) break;
      const base = rebase(node, current.base);
      if (result.title === undefined && typeof node.title === 'string') result.title = node.title;
      if (result.description === undefined && typeof node.description === 'string') result.description = node.description;
      if (result.kind === undefined && typeof node['x-value-kind'] === 'string') result.kind = node['x-value-kind'];
      if (result.unit === undefined && typeof node['x-unit'] === 'string') result.unit = node['x-unit'];
      if (result.role === undefined && typeof node['x-role'] === 'string') result.role = node['x-role'];
      if (result.format === undefined && typeof node.format === 'string') result.format = node.format;
      for (const [key, value] of Object.entries(node)) {
        if (key.startsWith('x-') && !(key in result.extra)) result.extra[key] = value as Json;
      }
      if (typeof node.$ref !== 'string') break;
      if (result.ref === undefined) {
        const segment = node.$ref.split('#').pop()?.split('/').pop();
        if (segment) result.ref = decodeURIComponent(segment).replace(/~1/g, '/').replace(/~0/g, '~');
      }
      const next = this.set.tryResolve(node.$ref, base);
      current = next;
    }
    return result;
  }

  /** The first `anyOf` / `oneOf` reachable through `$ref` and `allOf`. */
  private unionSite(loc: Located, seen = new Set<object>()): { loc: Located; key: 'anyOf' | 'oneOf' } | undefined {
    const node = asNode(loc.node);
    if (!node || seen.has(node)) return undefined;
    seen.add(node);
    const base = rebase(node, loc.base);
    if (Array.isArray(node.anyOf)) return { loc: { node: node as SchemaNode, base }, key: 'anyOf' };
    if (Array.isArray(node.oneOf)) return { loc: { node: node as SchemaNode, base }, key: 'oneOf' };
    if (typeof node.$ref === 'string') {
      const found = this.unionSite(this.resolve(node.$ref, base), seen);
      if (found) return found;
    }
    if (Array.isArray(node.allOf)) {
      for (const sub of node.allOf) {
        if (!isSchema(sub)) continue;
        const found = this.unionSite({ node: sub, base }, seen);
        if (found) return found;
      }
    }
    return undefined;
  }

  /** Expand a declaration into its alternatives. */
  private branches(declaration: Located, descended: Set<unknown>): Branch[] {
    const out: Branch[] = [];
    const expand = (loc: Located, wrappers: Located[], inherited: Partial<Branch>, depth: number): void => {
      if (loc.node === false) return;
      const site = depth < 8 ? this.unionSite(loc) : undefined;
      const own = depth === 0 ? undefined : this.annotations(loc);
      const info: Partial<Branch> = {
        label: own?.title ?? inherited.label,
        description: own?.description ?? inherited.description,
        annotation: own?.kind ?? inherited.annotation,
        ref: own?.ref ?? inherited.ref,
      };
      if (site) {
        const list = (site.loc.node as Node)[site.key] as unknown[];
        descended.add(list);
        for (const sub of list) {
          if (isSchema(sub)) expand({ node: sub, base: site.loc.base }, [...wrappers, loc], info, depth + 1);
        }
        return;
      }
      const branch: Branch = { leaf: loc, wrappers };
      if (info.label !== undefined) branch.label = info.label;
      if (info.description !== undefined) branch.description = info.description;
      if (info.annotation !== undefined) branch.annotation = info.annotation;
      if (info.ref !== undefined) branch.ref = info.ref;
      out.push(branch);
    };
    expand(declaration, [], {}, 0);
    return out;
  }

  /** The constant values an alternative lists (`const` or `enum`), searching its conjuncts; undefined for a typed alternative. */
  private constantsOf(leaf: Located): Json[] | undefined {
    for (const part of this.conjuncts(leaf)) {
      const node = part.node as Node;
      if (Object.prototype.hasOwnProperty.call(node, 'const')) return [node.const as Json];
      if (Array.isArray(node.enum)) return node.enum as Json[];
    }
    return undefined;
  }

  /** Compile a value schema (given as a conjunction of schemas). */
  valueModel(path: string, schemas: Located[], candidates: Json[] = [], depth = 0): ValueModel {
    let domain: Domain = DOMAIN_ALL;
    const checks: Array<(value: Json) => boolean> = [];
    for (const schema of schemas) {
      domain = intersectDomains(domain, this.domains.of(schema.node, schema.base));
      if (schema.node !== true) {
        try {
          checks.push(this.validators.compile(schema.node, schema.base));
        } catch (error) {
          // A malformed keyword: say which variable's schema holds it.
          if (error instanceof SchemaSimError && error.code === 'schema' && path !== '') throw new SchemaSimError('schema', `${path}: ${error.message}`);
          throw error;
        }
      }
    }
    const check =
      checks.length === 0
        ? (): boolean => true
        : checks.length === 1
          ? checks[0]!
          : (value: Json): boolean => {
              for (const c of checks) if (!c(value)) return false;
              return true;
            };
    const first = schemas[0];
    const notes: Annotations = first ? this.annotations(first) : { extra: {} };
    const model: ValueModel = {
      path,
      schemas,
      annotations: notes.extra,
      cells: [],
      domain,
      check,
      unconstrained: false,
    };
    if (notes.title !== undefined) model.title = notes.title;
    if (notes.description !== undefined) model.description = notes.description;
    if (notes.unit !== undefined) model.unit = notes.unit;
    if (notes.role !== undefined) model.role = notes.role;
    if (notes.format !== undefined) model.format = notes.format;

    const unconstrained =
      domain === DOMAIN_ALL ||
      (domain.nul && domain.bool === 3 && domain.num.isAll && domain.str.isAll && domain.arr === TRI_ALL && domain.obj === TRI_ALL && !domain.approx);
    if (unconstrained) {
      // Nothing to go on but the constants that rules mention. `null` stands for "no value".
      model.unconstrained = true;
      const seen = new Set<string>();
      for (const value of [...candidates, null]) {
        const key = valueKey(value);
        if (seen.has(key)) continue;
        seen.add(key);
        model.cells.push({ type: 'const', index: model.cells.length, value, key, kind: 'value', kindSource: 'default' });
      }
      return model;
    }

    const descended = new Set<unknown>();
    const branches = first ? this.branches(first, descended) : [];
    // Pass 1: constants claim their values first, so that ranges can be carved around them.
    const constKeys = new Set<string>();
    const constNumbers: number[] = [];
    const constStrings: string[] = [];
    const branchConstants = branches.map((branch) => this.constantsOf(branch.leaf));
    const besideMeasure = branchConstants.some((c) => c === undefined);
    type Draft = Omit<ConstCell, 'index'> | Omit<NumberCell, 'index'> | Omit<StringCell, 'index'> | Omit<ArrayCell, 'index'> | Omit<ObjectCell, 'index'>;
    const drafts: Draft[][] = branches.map(() => []);
    const addConst = (slot: Draft[], value: Json, branch: Branch): void => {
      const key = valueKey(value);
      if (constKeys.has(key) || !check(value)) return;
      constKeys.add(key);
      if (typeof value === 'number') constNumbers.push(value);
      if (typeof value === 'string') constStrings.push(value);
      const evidence: Parameters<typeof classifyLevel>[0] = { value, isConst: true, besideMeasure };
      if (branch.label !== undefined) evidence.label = branch.label;
      if (branch.ref !== undefined) evidence.ref = branch.ref;
      if (branch.annotation !== undefined) evidence.annotation = branch.annotation;
      const verdict = classifyLevel(evidence);
      const cell: Draft = { type: 'const', value, key, kind: verdict.kind, kindSource: verdict.source };
      if (branch.label !== undefined) cell.label = branch.label;
      if (branch.description !== undefined) cell.description = branch.description;
      if (branch.ref !== undefined) cell.ref = branch.ref;
      slot.push(cell);
    };
    branches.forEach((branch, i) => {
      const constants = branchConstants[i];
      if (constants) for (const value of constants) addConst(drafts[i]!, value, branch);
    });

    // Pass 2: typed alternatives, per JSON type, minus what constants and earlier alternatives already cover.
    let coveredNumbers = NumSet.of(...constNumbers);
    let coveredStrings = StrSet.of(...constStrings);
    let coveredNull = constKeys.has(valueKey(null));
    let coveredBool = (constKeys.has(valueKey(false)) ? 1 : 0) | (constKeys.has(valueKey(true)) ? 2 : 0);
    let hasArray = false;
    let hasObject = false;
    branches.forEach((branch, i) => {
      if (branchConstants[i]) return;
      const leafDomain = intersectDomains(this.domains.of(branch.leaf.node, branch.leaf.base), domain);
      const slot = drafts[i]!;
      const evidence: Parameters<typeof classifyLevel>[0] = { isConst: false, besideMeasure };
      if (branch.label !== undefined) evidence.label = branch.label;
      if (branch.ref !== undefined) evidence.ref = branch.ref;
      if (branch.annotation !== undefined) evidence.annotation = branch.annotation;
      const verdict = classifyLevel(evidence);
      const common: { kind: ValueKind; kindSource: KindSource; label?: string; description?: string; ref?: string } = {
        kind: verdict.kind,
        kindSource: verdict.source,
      };
      if (branch.label !== undefined) common.label = branch.label;
      if (branch.description !== undefined) common.description = branch.description;
      if (branch.ref !== undefined) common.ref = branch.ref;

      // A title on an alternative that admits several JSON types describes the measure, not its null/boolean pieces.
      const piece: Branch = domainTypes(leafDomain).length <= 1 ? branch : { leaf: branch.leaf, wrappers: branch.wrappers };
      if (leafDomain.nul && !coveredNull) {
        coveredNull = true;
        addConst(slot, null, piece);
      }
      for (const [bit, value] of [
        [1, false],
        [2, true],
      ] as const) {
        if ((leafDomain.bool & bit) !== 0 && (coveredBool & bit) === 0) {
          coveredBool |= bit;
          addConst(slot, value, piece);
        }
      }
      const numbers = leafDomain.num.minus(coveredNumbers);
      if (!numbers.isEmpty) {
        coveredNumbers = coveredNumbers.union(numbers);
        const cell: Draft = { type: 'number', set: numbers, ...common };
        if (leafDomain.multipleOf.length > 0) cell.multipleOf = leafDomain.multipleOf[0]!;
        slot.push(cell);
      }
      const strings = leafDomain.str.intersect(coveredStrings.complement());
      if (!strings.isEmpty) {
        coveredStrings = coveredStrings.union(strings);
        if (strings.isFinite) {
          for (const text of strings.finite) addConst(slot, text, branch);
        } else {
          slot.push({ type: 'string', set: strings, ...common });
        }
      }
      const sources = (): Located[] => {
        const list: Located[] = [];
        const seen = new Set<object>();
        for (const schema of schemas) this.conjuncts(schema, list, seen);
        for (const wrapper of branch.wrappers) this.conjuncts(wrapper, list, seen);
        this.conjuncts(branch.leaf, list, seen);
        return list;
      };
      if (leafDomain.arr !== TRI_NONE && !hasArray && depth < MAX_DEPTH) {
        hasArray = true;
        slot.push({ type: 'array', model: this.arrayModel(path, sources(), depth + 1), ...common });
      }
      if (leafDomain.obj !== TRI_NONE && !hasObject && depth < MAX_DEPTH) {
        const built = this.objectModel(path, sources(), descended, depth + 1);
        if (built) {
          hasObject = true;
          slot.push({ type: 'object', model: built, ...common });
        }
      }
    });
    for (const slot of drafts) {
      for (const draft of slot) model.cells.push({ ...draft, index: model.cells.length } as Cell);
    }
    if (model.cells.length === 0 && !domainIsEmpty(domain)) {
      this.warnings.push(`${path || '(record)'}: could not derive any value from the schema; it will be left out or fail validation.`);
    }
    return model;
  }

  private arrayModel(path: string, sources: Located[], depth: number): ArrayModel {
    let minItems = 0;
    let maxItems = Infinity;
    let uniqueItems = false;
    const itemSchemas: Located[] = [];
    let prefix: ValueModel[] = [];
    const contains: ArrayModel['contains'] = [];
    for (const source of sources) {
      const node = source.node as Node;
      if (typeof node.minItems === 'number') minItems = Math.max(minItems, node.minItems);
      if (typeof node.maxItems === 'number') maxItems = Math.min(maxItems, node.maxItems);
      if (node.uniqueItems === true) uniqueItems = true;
      if (isSchema(node.items)) itemSchemas.push({ node: node.items, base: source.base });
      if (Array.isArray(node.prefixItems) && prefix.length === 0) {
        prefix = node.prefixItems
          .filter(isSchema)
          .map((sub, i) => this.valueModel(`${path}[${i + 1}]`, [{ node: sub, base: source.base }], [], depth));
      }
      if (isSchema(node.contains)) {
        const min = typeof node.minContains === 'number' ? node.minContains : 1;
        const max = typeof node.maxContains === 'number' ? node.maxContains : Infinity;
        contains.push({ schema: { node: node.contains, base: source.base }, min, max });
      }
    }
    const model: ArrayModel = { path, prefix, minItems, maxItems, uniqueItems, contains, schemas: sources };
    if (itemSchemas.length > 0) model.element = this.valueModel(`${path}[]`, itemSchemas, [], depth);
    return model;
  }

  private objectModel(path: string, sources: Located[], descended: Set<unknown>, depth: number): RecordModel | LookupModel | undefined {
    const nodes = sources.map((s) => s.node as Node);
    if (nodes.some((n) => this.active.has(n))) {
      this.warnings.push(`${path}: the schema is recursive here; nested values are not generated beyond this point.`);
      return undefined;
    }
    const declaresProperties = nodes.some((n) => isObject(n.properties) && Object.keys(n.properties).length > 0);
    const lookupSource = sources.find((s) => {
      const n = s.node as Node;
      return isObject(n.additionalProperties) || isObject(n.patternProperties) || (isObject(n.unevaluatedProperties) && !declaresProperties);
    });
    if (!declaresProperties && lookupSource) return this.lookupModel(path, sources, depth);
    for (const n of nodes) this.active.add(n);
    try {
      return this.recordModel(path, sources, descended, depth);
    } finally {
      for (const n of nodes) this.active.delete(n);
    }
  }

  private lookupModel(path: string, sources: Located[], depth: number): LookupModel {
    let minProperties = 0;
    let maxProperties = Infinity;
    let keySet = StrSet.all();
    let keyValues: string[] | undefined;
    const valueSchemas: Located[] = [];
    for (const source of sources) {
      const node = source.node as Node;
      if (typeof node.minProperties === 'number') minProperties = Math.max(minProperties, node.minProperties);
      if (typeof node.maxProperties === 'number') maxProperties = Math.min(maxProperties, node.maxProperties);
      if (isSchema(node.propertyNames)) {
        const names = this.domains.of(node.propertyNames, source.base).str;
        keySet = keySet.intersect(names);
      }
      if (isObject(node.additionalProperties)) valueSchemas.push({ node: node.additionalProperties as SchemaNode, base: source.base });
      else if (isObject(node.unevaluatedProperties)) valueSchemas.push({ node: node.unevaluatedProperties as SchemaNode, base: source.base });
      if (isObject(node.patternProperties)) {
        const entries = Object.entries(node.patternProperties);
        if (entries.length > 0) {
          const [pattern, sub] = entries[0]!;
          keySet = keySet.intersect(StrSet.lang({ patterns: [pattern] }));
          if (isSchema(sub) && !isObject(node.additionalProperties)) valueSchemas.push({ node: sub, base: source.base });
        }
      }
    }
    if (keySet.isFinite) keyValues = [...keySet.finite];
    const model: LookupModel = {
      type: 'lookup',
      path,
      keySet,
      value: this.valueModel(`${path}.*`, valueSchemas, [], depth),
      minProperties,
      maxProperties,
      schemas: sources,
    };
    if (keyValues) model.keyValues = keyValues;
    return model;
  }

  // -------------------------------------------------------------------------------------------
  // Records
  // -------------------------------------------------------------------------------------------

  recordModel(path: string, sources: Located[], descended: Set<unknown>, depth: number): RecordModel {
    const ctx: RecordContext = {
      path,
      names: [],
      byName: new Map(),
      atoms: [],
      atomIndex: new Map(),
      opaques: [],
      declarations: [],
      required: new Set(),
      forbidden: new Set(),
      groups: new Map(),
      closed: false,
      descended,
      pending: [],
      rules: [],
    };
    // Pass 1: property names, in declaration order (category by category).
    const seen = new Set<object>();
    for (const source of sources) this.discover(source.node, source.base, ctx, seen);
    // Pass 2: conditions. `sources` is already a closure over $ref/allOf, so do not follow those again.
    const done = new Set<object>();
    for (const source of sources) {
      const cond = this.compileObject(source.node, source.base, ctx, true, undefined, done, false);
      if (cond.op !== 'const' || !cond.value) ctx.pending.push({ cond, label: 'record schema' });
    }

    const record: RecordModel = {
      type: 'record',
      path,
      variables: [],
      byName: ctx.byName,
      atoms: ctx.atoms,
      constraints: [],
      rules: [],
      opaques: ctx.opaques,
      closed: ctx.closed,
      schemas: sources,
    };
    const everyVariable = ctx.names.map((_, i) => i);
    for (const item of ctx.pending) {
      // "if G then A and B" is tracked as "if G then A" and "if G then B": each part binds as soon as its own variables allow.
      for (const cond of splitCond(item.cond)) {
        const atoms = atomsOf(cond);
        const variables = hasOpaque(cond) ? everyVariable : [...new Set(atoms.map((a) => ctx.atoms[a]!.variable))];
        const constraint: Constraint = { index: record.constraints.length, cond, atoms, variables, label: item.label };
        if (item.rule !== undefined) {
          constraint.rule = item.rule;
          ctx.rules[item.rule]!.constraints.push(constraint.index);
        }
        record.constraints.push(constraint);
      }
    }

    // Constants that rules compare a variable with: the only clue for variables the schema leaves unconstrained.
    const candidates: Json[][] = ctx.names.map(() => []);
    for (const atom of ctx.atoms) {
      if (atom.type !== 'test' || !atom.schema) continue;
      collectConstants(atom.schema.node, candidates[atom.variable]!, 0);
    }

    ctx.names.forEach((name, index) => {
      const declarations = ctx.declarations[index]!;
      const value = this.valueModel(childPath(path, name), declarations, candidates[index], depth);
      const variable: VariableModel = {
        ...value,
        index,
        name,
        required: ctx.required.has(index),
        declared: declarations.length > 0,
        forbidden: ctx.forbidden.has(index),
      };
      const group = ctx.groups.get(index);
      if (group !== undefined) variable.group = group;
      if (variable.unconstrained && variable.declared) {
        const values = variable.cells.map((c) => (c.type === 'const' ? JSON.stringify(c.value) : '?')).join(', ');
        this.warnings.push(
          `${variable.path}: the schema does not constrain this variable. It will be simulated from the values that rules mention (${values}); give "values" in the spec for something more realistic.`,
        );
      }
      record.variables.push(variable);
    });

    this.refineKinds(record, ctx.rules.map((rule) => andCond([rule.consequence, rule.alternative])));
    ctx.rules.forEach((rule, index) => {
      const both = andCond([rule.consequence, rule.alternative]);
      const gates = [...new Set(atomsOf(rule.condition).map((a) => ctx.atoms[a]!.variable))];
      const targets = [...new Set(atomsOf(both).map((a) => ctx.atoms[a]!.variable))];
      const model: RuleModel = {
        index,
        gates,
        targets,
        type: this.ruleType(record, both),
        constraints: rule.constraints,
        condition: rule.condition,
        consequence: rule.consequence,
        alternative: rule.alternative,
      };
      if (rule.comment !== undefined) model.comment = rule.comment;
      if (rule.provenance !== undefined) model.provenance = rule.provenance;
      record.rules.push(model);
    });
    return record;
  }

  private variable(ctx: RecordContext, name: string): number {
    let index = ctx.byName.get(name);
    if (index === undefined) {
      index = ctx.names.length;
      ctx.names.push(name);
      ctx.byName.set(name, index);
      ctx.declarations.push([]);
    }
    return index;
  }

  /** Register property names in the order a reader of the schema would meet them. */
  private discover(node: SchemaNode, base: string, ctx: RecordContext, seen: Set<object>): void {
    const n = asNode(node);
    if (!n || seen.has(n)) return;
    seen.add(n);
    base = rebase(n, base);
    if (isObject(n.properties)) for (const name of Object.keys(n.properties)) this.variable(ctx, name);
    if (typeof n.$ref === 'string') {
      const target = this.resolve(n.$ref, base);
      this.discover(target.node, target.base, ctx, seen);
    }
    if (Array.isArray(n.allOf)) for (const sub of n.allOf) if (isSchema(sub)) this.discover(sub, base, ctx, seen);
    if (Array.isArray(n.required)) for (const name of n.required) if (typeof name === 'string') this.variable(ctx, name);
    for (const key of ['if', 'then', 'else', 'not'] as const) {
      if (isSchema(n[key])) this.discover(n[key] as SchemaNode, base, ctx, seen);
    }
    for (const key of ['anyOf', 'oneOf'] as const) {
      const list = n[key];
      if (Array.isArray(list) && !ctx.descended.has(list)) for (const sub of list) if (isSchema(sub)) this.discover(sub, base, ctx, seen);
    }
    for (const key of ['dependentSchemas', 'dependentRequired', 'dependencies'] as const) {
      const map = n[key];
      if (!isObject(map)) continue;
      for (const [name, sub] of Object.entries(map)) {
        this.variable(ctx, name);
        if (Array.isArray(sub)) {
          for (const other of sub) if (typeof other === 'string') this.variable(ctx, other);
        } else if (isSchema(sub)) {
          this.discover(sub, base, ctx, seen);
        }
      }
    }
  }

  private testAtom(ctx: RecordContext, variable: number, schema: Located): Cond {
    if (schema.node === true) return COND_TRUE;
    if (schema.node === false) return notCond(this.presentAtom(ctx, variable));
    if (isObject(schema.node) && Object.keys(schema.node).every((k) => k === 'title' || k === 'description' || k === '$comment' || k.startsWith('x-'))) {
      return COND_TRUE;
    }
    const key = `t${variable}|${schema.base}|${valueKey(schema.node as Json)}`;
    let index = ctx.atomIndex.get(key);
    if (index === undefined) {
      index = ctx.atoms.length;
      ctx.atoms.push({ index, variable, type: 'test', schema, check: this.validators.compile(schema.node, schema.base) });
      ctx.atomIndex.set(key, index);
    }
    return atomCond(index);
  }

  private presentAtom(ctx: RecordContext, variable: number): Cond {
    const key = `p${variable}`;
    let index = ctx.atomIndex.get(key);
    if (index === undefined) {
      index = ctx.atoms.length;
      ctx.atoms.push({ index, variable, type: 'present' });
      ctx.atomIndex.set(key, index);
    }
    return atomCond(index);
  }

  private opaque(ctx: RecordContext, predicate: (record: Json) => boolean): Cond {
    ctx.opaques.push(predicate);
    return { op: 'opaque', id: ctx.opaques.length - 1 };
  }

  /**
   * Compile an object schema into a condition over the record's variables.
   *
   * In `always` mode the schema applies unconditionally: property declarations, `required`
   * and rules are recorded in the context (and contribute TRUE to the formula). Otherwise
   * everything becomes part of the returned formula.
   */
  private compileObject(
    node: SchemaNode,
    base: string,
    ctx: RecordContext,
    always: boolean,
    group: string | undefined,
    done: Set<object>,
    follow = true,
  ): Cond {
    if (node === true) return COND_TRUE;
    if (node === false) return COND_FALSE;
    const n = node as Node;
    if (always) {
      if (done.has(n)) return COND_TRUE;
      done.add(n);
    } else {
      // A schema that refers back to itself cannot be unfolded into a finite condition; the final validation covers it.
      if (this.unfolding.has(n)) return COND_TRUE;
      this.unfolding.add(n);
      try {
        return this.compileObjectBody(n, base, ctx, always, group, done, follow);
      } finally {
        this.unfolding.delete(n);
      }
    }
    return this.compileObjectBody(n, base, ctx, always, group, done, follow);
  }

  private compileObjectBody(
    n: Node,
    base: string,
    ctx: RecordContext,
    always: boolean,
    group: string | undefined,
    done: Set<object>,
    follow: boolean,
  ): Cond {
    base = rebase(n, base);
    const parts: Cond[] = [];
    if (always && typeof n['x-variable-group'] === 'string') group = n['x-variable-group'];

    if (n.type !== undefined) {
      const types = Array.isArray(n.type) ? n.type : [n.type];
      if (!types.includes('object')) return COND_FALSE;
    }
    if (follow && typeof n.$ref === 'string') {
      const target = this.resolve(n.$ref, base);
      parts.push(this.compileObject(target.node, target.base, ctx, always, group, done));
    }
    if (follow && Array.isArray(n.allOf)) {
      for (const sub of n.allOf) if (isSchema(sub)) parts.push(this.compileObject(sub, base, ctx, always, group, done));
    }

    if (isObject(n.properties)) {
      for (const [name, sub] of Object.entries(n.properties)) {
        if (!isSchema(sub)) continue;
        const variable = this.variable(ctx, name);
        if (always) {
          if (sub === false) ctx.forbidden.add(variable);
          else ctx.declarations[variable]!.push({ node: sub, base });
          if (group !== undefined && !ctx.groups.has(variable)) ctx.groups.set(variable, group);
        } else {
          parts.push(this.testAtom(ctx, variable, { node: sub, base }));
        }
      }
    }
    if (isObject(n.patternProperties)) {
      for (const [pattern, sub] of Object.entries(n.patternProperties)) {
        if (!isSchema(sub)) continue;
        const re = patternRegExp(pattern);
        ctx.names.forEach((name, variable) => {
          if (!re.test(name)) return;
          if (always && sub !== false) ctx.declarations[variable]!.push({ node: sub, base });
          else if (always) ctx.forbidden.add(variable);
          else parts.push(this.testAtom(ctx, variable, { node: sub, base }));
        });
      }
    }
    if (isSchema(n.propertyNames) && n.propertyNames !== true) {
      const allowed = this.validators.compile(n.propertyNames, base);
      ctx.names.forEach((name, variable) => {
        if (allowed(name)) return;
        if (always) ctx.forbidden.add(variable);
        else parts.push(notCond(this.presentAtom(ctx, variable)));
      });
    }
    if (Array.isArray(n.required)) {
      for (const name of n.required) {
        if (typeof name !== 'string') continue;
        const variable = this.variable(ctx, name);
        if (always) ctx.required.add(variable);
        else parts.push(this.presentAtom(ctx, variable));
      }
    }
    if (always && (n.unevaluatedProperties === false || n.additionalProperties === false)) ctx.closed = true;

    const dependent = (map: unknown): void => {
      if (!isObject(map)) return;
      for (const [name, sub] of Object.entries(map)) {
        const trigger = notCond(this.presentAtom(ctx, this.variable(ctx, name)));
        if (Array.isArray(sub)) {
          const needs = sub.filter((s): s is string => typeof s === 'string').map((s) => this.presentAtom(ctx, this.variable(ctx, s)));
          parts.push(orCond([trigger, andCond(needs)]));
        } else if (isSchema(sub)) {
          parts.push(orCond([trigger, this.compileObject(sub, base, ctx, false, group, done)]));
        }
      }
    };
    dependent(n.dependentRequired);
    dependent(n.dependentSchemas);
    dependent(n.dependencies);

    if (Array.isArray(n.anyOf) && !ctx.descended.has(n.anyOf)) {
      parts.push(orCond(n.anyOf.filter(isSchema).map((sub) => this.compileObject(sub, base, ctx, false, group, done))));
    }
    if (Array.isArray(n.oneOf) && !ctx.descended.has(n.oneOf)) {
      parts.push(oneCond(n.oneOf.filter(isSchema).map((sub) => this.compileObject(sub, base, ctx, false, group, done))));
    }
    if (isSchema(n.not)) parts.push(notCond(this.compileObject(n.not, base, ctx, false, group, done)));

    if (isSchema(n.if) && (isSchema(n.then) || isSchema(n.else))) {
      const condition = this.compileObject(n.if, base, ctx, false, group, done);
      const consequence = isSchema(n.then) ? this.compileObject(n.then, base, ctx, false, group, done) : COND_TRUE;
      const alternative = isSchema(n.else) ? this.compileObject(n.else, base, ctx, false, group, done) : COND_TRUE;
      const thenPart = orCond([notCond(condition), consequence]);
      const elsePart = orCond([condition, alternative]);
      if (always) {
        const comment = typeof n.$comment === 'string' ? n.$comment : undefined;
        const rule: RecordContext['rules'][number] = { condition, consequence, alternative, constraints: [] };
        if (comment !== undefined) rule.comment = comment;
        if (n['x-provenance'] !== undefined) rule.provenance = n['x-provenance'] as Json;
        const ruleIndex = ctx.rules.length;
        ctx.rules.push(rule);
        const label = comment ?? `rule ${ruleIndex + 1}`;
        if (thenPart.op !== 'const' || !thenPart.value) ctx.pending.push({ cond: thenPart, label, rule: ruleIndex });
        if (elsePart.op !== 'const' || !elsePart.value) ctx.pending.push({ cond: elsePart, label: `${label} (else)`, rule: ruleIndex });
      } else {
        parts.push(thenPart, elsePart);
      }
    }

    // Keywords that need the whole object.
    const whole: Node = {};
    for (const key of ['minProperties', 'maxProperties', 'const', 'enum'] as const) {
      if (n[key] !== undefined) whole[key] = n[key];
    }
    if (typeof whole.minProperties === 'number' && whole.minProperties <= 0) delete whole.minProperties;
    if (Object.keys(whole).length > 0) {
      parts.push(this.opaque(ctx, this.validators.compile(whole as SchemaNode, base)));
    }
    return andCond(parts);
  }

  /**
   * Second look at sentinel codes once the rules are known: when a variable has several
   * sentinel codes and rules pin or forbid only some of them, those are the "skipped by
   * design" codes; the others stay available for item missingness.
   */
  private refineKinds(record: RecordModel, consequences: readonly Cond[]): void {
    const mentioned: Array<Set<string>> = record.variables.map(() => new Set());
    const consequenceAtoms = new Set<number>();
    for (const consequence of consequences) for (const atom of atomsOf(consequence)) consequenceAtoms.add(atom);
    for (const index of consequenceAtoms) {
      const atom = record.atoms[index]!;
      if (atom.type !== 'test' || !atom.schema) continue;
      const constants: Json[] = [];
      collectConstants(atom.schema.node, constants, 0);
      for (const value of constants) mentioned[atom.variable]!.add(valueKey(value));
    }
    for (const variable of record.variables) {
      const sentinels = variable.cells.filter((c): c is ConstCell => c.type === 'const' && c.kind !== 'value');
      if (sentinels.length < 2) continue;
      const used = sentinels.filter((c) => mentioned[variable.index]!.has(c.key));
      if (used.length === 0 || used.length === sentinels.length) continue;
      for (const cell of used) {
        if (cell.kind === 'missing' && (cell.kindSource === 'code' || cell.kindSource === 'null' || cell.kindSource === 'annotation')) {
          cell.kind = 'structural';
          cell.kindSource = 'rule';
        }
      }
    }
  }

  /** What a rule's consequence does to its targets. */
  private ruleType(record: RecordModel, consequence: Cond): RuleType {
    let result: RuleType = 'other';
    const rank: Record<RuleType, number> = { other: 0, presence: 1, narrow: 2, applicability: 3, skip: 4 };
    const consider = (type: RuleType): void => {
      if (rank[type] > rank[result]) result = type;
    };
    const visit = (cond: Cond): void => {
      if (cond.op === 'and') {
        cond.args.forEach(visit);
        return;
      }
      const inner = cond.op === 'not' ? cond.arg : cond;
      if (inner.op !== 'atom') return;
      const atom = record.atoms[inner.atom]!;
      if (atom.type === 'present') {
        consider('presence');
        return;
      }
      if (cond.op === 'not') return;
      const variable = record.variables[atom.variable]!;
      let valuesKept = 0;
      let valuesLost = 0;
      let sentinelsKept = 0;
      let sentinelsLost = 0;
      const allowed = this.domains.of(atom.schema!.node, atom.schema!.base);
      for (const cell of variable.cells) {
        let kept: boolean;
        let whole = true;
        if (cell.type === 'const') {
          kept = atom.check!(cell.value);
        } else if (cell.type === 'number') {
          const rest = cell.set.intersect(allowed.num);
          kept = !rest.isEmpty;
          whole = rest.equals(cell.set);
        } else if (cell.type === 'string') {
          const rest = cell.set.intersect(allowed.str);
          kept = !rest.isEmpty;
          whole = rest.key() === cell.set.key();
        } else {
          kept = (cell.type === 'array' ? allowed.arr : allowed.obj) !== TRI_NONE;
          whole = (cell.type === 'array' ? allowed.arr : allowed.obj) === TRI_ALL;
        }
        if (cell.kind === 'value') {
          // A partly kept alternative counts on both sides.
          if (kept) valuesKept++;
          if (!kept || !whole) valuesLost++;
        } else if (kept) sentinelsKept++;
        else sentinelsLost++;
      }
      if (valuesKept === 0 && sentinelsKept > 0) consider('skip');
      else if (valuesLost === 0 && sentinelsLost > 0) consider('applicability');
      else if (valuesLost > 0) consider('narrow');
    };
    visit(consequence);
    return result;
  }
}

/** Scalar constants a schema compares against (through `not` and unions, a few levels deep). */
function collectConstants(node: SchemaNode | unknown, out: Json[], depth: number): void {
  if (!isObject(node) || depth > 4) return;
  const push = (value: unknown): void => {
    if (value === null || typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
      if (!out.some((v) => valueKey(v) === valueKey(value))) out.push(value);
    }
  };
  if (Object.prototype.hasOwnProperty.call(node, 'const')) push(node.const);
  if (Array.isArray(node.enum)) node.enum.forEach(push);
  if (node.not !== undefined) collectConstants(node.not, out, depth + 1);
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    const list = node[key];
    if (Array.isArray(list)) for (const sub of list) collectConstants(sub, out, depth + 1);
  }
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

/** Compile a schema set into the model of one table. */
export function compileModel(set: SchemaSet, options: CompileOptions = {}): TableModel {
  const validators = new Validators(set, options.assertFormats ? { assertFormats: true } : {});
  const domains = new Domains(set);
  const compiler = new ModelCompiler(set, validators, domains);
  const { located, candidate } = set.selectRoot(options.root);

  let recordSchemas: Located[];
  let minItems = 0;
  let maxItems = Infinity;
  let uniqueItems = false;
  const rootNotes = compiler.annotations(located);
  if (candidate.kind === 'table') {
    recordSchemas = [];
    for (const part of compiler.conjuncts(located)) {
      const node = part.node as Node;
      if (typeof node.minItems === 'number') minItems = Math.max(minItems, node.minItems);
      if (typeof node.maxItems === 'number') maxItems = Math.min(maxItems, node.maxItems);
      if (node.uniqueItems === true) uniqueItems = true;
      if (isSchema(node.items)) recordSchemas.push({ node: node.items, base: part.base });
    }
    if (recordSchemas.length === 0) {
      throw new SchemaSimError('schema', `${candidate.uri}: the index schema has no "items" describing a record.`);
    }
  } else {
    recordSchemas = [located];
  }

  const sources: Located[] = [];
  const seen = new Set<object>();
  for (const schema of recordSchemas) compiler.conjuncts(schema, sources, seen);
  const record = compiler.recordModel('', sources, new Set(), 0);
  if (record.variables.length === 0) {
    throw new SchemaSimError('schema', `${candidate.uri}: the record schema declares no properties, so there is nothing to simulate.`);
  }

  const recordChecks = recordSchemas.map((s) => validators.compile(s.node, s.base));
  const validateRecord =
    recordChecks.length === 1
      ? recordChecks[0]!
      : (value: Json): boolean => {
          for (const check of recordChecks) if (!check(value)) return false;
          return true;
        };
  const explainRecord = (value: Json, limit = 20): ValidationIssue[] => {
    const issues: ValidationIssue[] = [];
    for (const schema of recordSchemas) {
      if (issues.length >= limit) break;
      issues.push(...validators.explain(schema.node, schema.base, value, limit - issues.length));
    }
    return issues;
  };

  // Rows are proven against the record schemas as they are made; the table check sees to the rest of the index schema.
  const tableCheck = candidate.kind === 'table' ? compileTableCheck(set, validators, located, new Set(recordSchemas.map((s) => s.node))) : undefined;
  const tableWarnings =
    tableCheck === undefined
      ? []
      : [
          `The table schema sets conditions on the table as a whole (${tableCheck.keywords.join(', ')}). Records are not made to meet them: the finished table is checked, and rejected if it fails.`,
        ];

  const model: TableModel = {
    set,
    validators,
    domains,
    root: candidate,
    record,
    minItems,
    maxItems,
    uniqueItems,
    validateRecord,
    explainRecord,
    conjuncts: (schema) => compiler.conjuncts(schema),
    warnings: [...set.warnings, ...compiler.warnings, ...tableWarnings],
  };
  if (tableCheck !== undefined) model.tableCheck = tableCheck;
  if (rootNotes.title !== undefined) model.title = rootNotes.title;
  if (rootNotes.description !== undefined) model.description = rootNotes.description;
  return model;
}
