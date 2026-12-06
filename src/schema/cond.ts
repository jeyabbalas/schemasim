/**
 * Record-level conditions.
 *
 * Everything a record schema demands beyond "property X has a value from its own domain" —
 * skip rules (`if`/`then`/`else`), `dependentRequired`, at-least-one-of groups — is compiled into
 * boolean formulas over two kinds of atoms:
 *
 *   present(v)        the property v is present in the record
 *   test(v, S)        v is absent, or its value satisfies the schema S   (JSON Schema `properties` semantics)
 *
 * While a record is being generated only some variables have values. A formula is then
 * *reduced* under what is known; when a single variable is left undetermined the residue says
 * exactly which values that variable may still take, and that is how skip rules steer sampling.
 */
import type { Json } from '../json.js';
import {
  DOMAIN_ALL,
  DOMAIN_NONE,
  complementDomain,
  intersectDomains,
  uniteDomains,
  type Domain,
  type Domains,
} from './domain.js';
import type { Located } from './resolve.js';

/** Truth values during partial evaluation. */
export const F = 0;
export const T = 1;
export const U = 2;
export type Truth = 0 | 1 | 2;

export interface Atom {
  index: number;
  /** Index of the variable (within its record) the atom talks about. */
  variable: number;
  type: 'present' | 'test';
  /** For `test` atoms: the schema the value must satisfy. */
  schema?: Located;
  /** For `test` atoms: compiled validator of `schema`. */
  check?: (value: Json) => boolean;
}

export type Cond =
  | { readonly op: 'const'; readonly value: boolean }
  | { readonly op: 'atom'; readonly atom: number }
  | { readonly op: 'not'; readonly arg: Cond }
  | { readonly op: 'and' | 'or' | 'one'; readonly args: readonly Cond[] }
  /** A predicate over the whole record that the formula language cannot express (index into the record's opaque list). */
  | { readonly op: 'opaque'; readonly id: number };

export const COND_TRUE: Cond = { op: 'const', value: true };
export const COND_FALSE: Cond = { op: 'const', value: false };

export function atomCond(atom: number): Cond {
  return { op: 'atom', atom };
}

export function notCond(arg: Cond): Cond {
  if (arg.op === 'const') return arg.value ? COND_FALSE : COND_TRUE;
  if (arg.op === 'not') return arg.arg;
  return { op: 'not', arg };
}

export function andCond(args: readonly Cond[]): Cond {
  const out: Cond[] = [];
  for (const arg of args) {
    if (arg.op === 'const') {
      if (!arg.value) return COND_FALSE;
      continue;
    }
    if (arg.op === 'and') out.push(...arg.args);
    else out.push(arg);
  }
  if (out.length === 0) return COND_TRUE;
  if (out.length === 1) return out[0]!;
  return { op: 'and', args: out };
}

export function orCond(args: readonly Cond[]): Cond {
  const out: Cond[] = [];
  for (const arg of args) {
    if (arg.op === 'const') {
      if (arg.value) return COND_TRUE;
      continue;
    }
    if (arg.op === 'or') out.push(...arg.args);
    else out.push(arg);
  }
  if (out.length === 0) return COND_FALSE;
  if (out.length === 1) return out[0]!;
  return { op: 'or', args: out };
}

/** Exactly one of the arguments holds (`oneOf`). */
export function oneCond(args: readonly Cond[]): Cond {
  const open: Cond[] = [];
  let trues = 0;
  for (const arg of args) {
    if (arg.op === 'const') {
      if (arg.value) trues++;
      continue;
    }
    open.push(arg);
  }
  if (trues > 1) return COND_FALSE;
  if (trues === 1) return andCond(open.map(notCond));
  if (open.length === 0) return COND_FALSE;
  if (open.length === 1) return open[0]!;
  return { op: 'one', args: open };
}

function pushNegation(cond: Cond): Cond {
  if (cond.op !== 'not') return cond;
  const arg = cond.arg;
  if (arg.op === 'and') return orCond(arg.args.map(notCond));
  if (arg.op === 'or') return andCond(arg.args.map(notCond));
  return cond;
}

/**
 * Split a formula into parts that must all hold, each as small as possible:
 * `if G then (A and B)` becomes `if G then A` and `if G then B`. A part that mentions fewer
 * variables can steer sampling earlier — as soon as G is known, A's variable is restricted,
 * whatever B's variable is doing. Equivalent to the input; stops distributing once `limit`
 * parts exist.
 */
export function splitCond(cond: Cond, limit = 64): Cond[] {
  const out: Cond[] = [];
  const visit = (input: Cond): void => {
    const c = pushNegation(input);
    if (c.op === 'const') {
      if (!c.value) out.push(c);
      return;
    }
    if (c.op === 'and') {
      for (const arg of c.args) visit(arg);
      return;
    }
    if (c.op === 'or') {
      const args = c.args.map(pushNegation);
      const index = args.findIndex((arg) => arg.op === 'and');
      if (index >= 0) {
        const inner = args[index] as Extract<Cond, { op: 'and' | 'or' | 'one' }>;
        if (out.length + inner.args.length <= limit) {
          const rest = args.filter((_, i) => i !== index);
          for (const part of inner.args) visit(orCond([...rest, part]));
          return;
        }
      }
      out.push(orCond(args));
      return;
    }
    out.push(c);
  };
  visit(cond);
  return out;
}

/** Atom indexes used by a formula (distinct, in first-use order). */
export function atomsOf(cond: Cond, out: number[] = []): number[] {
  switch (cond.op) {
    case 'atom':
      if (!out.includes(cond.atom)) out.push(cond.atom);
      break;
    case 'not':
      atomsOf(cond.arg, out);
      break;
    case 'and':
    case 'or':
    case 'one':
      for (const arg of cond.args) atomsOf(arg, out);
      break;
    default:
      break;
  }
  return out;
}

/** Does the formula contain an opaque predicate? */
export function hasOpaque(cond: Cond): boolean {
  switch (cond.op) {
    case 'opaque':
      return true;
    case 'not':
      return hasOpaque(cond.arg);
    case 'and':
    case 'or':
    case 'one':
      return cond.args.some(hasOpaque);
    default:
      return false;
  }
}

/**
 * Partially evaluate a formula. `truth` gives the value of an atom (or `U` when its variable is
 * still open); `opaque` likewise for opaque predicates. The result mentions only open atoms.
 */
export function reduceCond(cond: Cond, truth: (atom: number) => Truth, opaque: (id: number) => Truth = () => U): Cond {
  switch (cond.op) {
    case 'const':
      return cond;
    case 'atom': {
      const t = truth(cond.atom);
      return t === U ? cond : t === T ? COND_TRUE : COND_FALSE;
    }
    case 'opaque': {
      const t = opaque(cond.id);
      return t === U ? cond : t === T ? COND_TRUE : COND_FALSE;
    }
    case 'not':
      return notCond(reduceCond(cond.arg, truth, opaque));
    case 'and':
      return andCond(cond.args.map((arg) => reduceCond(arg, truth, opaque)));
    case 'or':
      return orCond(cond.args.map((arg) => reduceCond(arg, truth, opaque)));
    default:
      return oneCond(cond.args.map((arg) => reduceCond(arg, truth, opaque)));
  }
}

/** A canonical text form (cache key). */
export function condKey(cond: Cond): string {
  switch (cond.op) {
    case 'const':
      return cond.value ? 'T' : 'F';
    case 'atom':
      return `a${cond.atom}`;
    case 'opaque':
      return `q${cond.id}`;
    case 'not':
      return `!${condKey(cond.arg)}`;
    default:
      return `${cond.op === 'and' ? '&' : cond.op === 'or' ? '|' : '^'}(${cond.args.map(condKey).join(',')})`;
  }
}

/**
 * Evaluate a formula whose atoms all concern one variable, for a concrete state of that
 * variable: absent (`present = false`) or present with `value`.
 */
export function evaluateFor(cond: Cond, atoms: readonly Atom[], present: boolean, value: Json | undefined): boolean {
  switch (cond.op) {
    case 'const':
      return cond.value;
    case 'atom': {
      const atom = atoms[cond.atom]!;
      if (atom.type === 'present') return present;
      return !present || atom.check!(value as Json);
    }
    case 'opaque':
      return true; // cannot be decided for a single variable; checked on the complete record
    case 'not':
      return !evaluateFor(cond.arg, atoms, present, value);
    case 'and':
      for (const arg of cond.args) if (!evaluateFor(arg, atoms, present, value)) return false;
      return true;
    case 'or':
      for (const arg of cond.args) if (evaluateFor(arg, atoms, present, value)) return true;
      return false;
    default: {
      let count = 0;
      for (const arg of cond.args) if (evaluateFor(arg, atoms, present, value) && ++count > 1) return false;
      return count === 1;
    }
  }
}

/**
 * The values a (present) variable may take under a single-variable formula, as a domain.
 * Over-approximates when the formula contains opaque predicates.
 */
export function domainFor(cond: Cond, atoms: readonly Atom[], domains: Domains): Domain {
  switch (cond.op) {
    case 'const':
      return cond.value ? DOMAIN_ALL : DOMAIN_NONE;
    case 'atom': {
      const atom = atoms[cond.atom]!;
      if (atom.type === 'present') return DOMAIN_ALL;
      return domains.of(atom.schema!.node, atom.schema!.base);
    }
    case 'opaque':
      return { ...DOMAIN_ALL, approx: true };
    case 'not':
      return complementDomain(domainFor(cond.arg, atoms, domains));
    case 'and': {
      let d = DOMAIN_ALL;
      for (const arg of cond.args) d = intersectDomains(d, domainFor(arg, atoms, domains));
      return d;
    }
    case 'or': {
      let d = DOMAIN_NONE;
      for (const arg of cond.args) d = uniteDomains(d, domainFor(arg, atoms, domains));
      return d;
    }
    default: {
      let seen = DOMAIN_NONE;
      let repeated = DOMAIN_NONE;
      let approx = false;
      for (const arg of cond.args) {
        const d = domainFor(arg, atoms, domains);
        approx = approx || d.approx;
        repeated = uniteDomains(repeated, intersectDomains(seen, d));
        seen = uniteDomains(seen, d);
      }
      return approx ? { ...seen, approx: true } : intersectDomains(seen, complementDomain(repeated));
    }
  }
}

/**
 * When a single-variable formula is a plain conjunction of schema tests and negated schema
 * tests, return them; structured values (lists, groups) can then be built to satisfy the
 * positive schemas directly instead of by trial and error. Otherwise undefined.
 */
export function literalsOf(cond: Cond, atoms: readonly Atom[]): { positive: Located[]; negative: Located[] } | undefined {
  const positive: Located[] = [];
  const negative: Located[] = [];
  const visit = (c: Cond, negated: boolean): boolean => {
    if (c.op === 'const') return c.value !== negated;
    if (c.op === 'atom') {
      const atom = atoms[c.atom]!;
      if (atom.type === 'present') return true; // presence is handled separately
      (negated ? negative : positive).push(atom.schema!);
      return true;
    }
    if (c.op === 'not') return visit(c.arg, !negated);
    if (c.op === 'and' && !negated) return c.args.every((arg) => visit(arg, false));
    if (c.op === 'or' && negated) return c.args.every((arg) => visit(arg, true));
    return false;
  };
  return visit(cond, false) ? { positive, negative } : undefined;
}
