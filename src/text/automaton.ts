/**
 * From a parsed regular expression to a deterministic automaton.
 *
 * The expression is first turned into a Thompson NFA, then determinised by subset
 * construction. Determinism is what makes counting exact: in a DFA every accepted string
 * is spelled by exactly one path, however ambiguous the expression was (`(a|a)`, `a*a*`).
 *
 * The automaton accepts the strings that the expression matches *as a whole*, i.e. as if
 * it were wrapped in `^(?: )$`. The assertions `^` and `$` may still appear anywhere inside
 * the expression: `^` can only be crossed before the first character has been read, and
 * after crossing `$` no further character may be read.
 *
 * Automata are built for a length limit and are only exact up to it (see {@link buildDfa}).
 */

import type { CharSet } from './charset.js';
import { normalize } from './charset.js';
import { UnsupportedPatternError } from './errors.js';
import type { RegexNode } from './regex-parse.js';

/**
 * Expressions that expand to more NFA states than this are refused. Must stay below 65 536:
 * `stateKey` spends one UTF-16 code unit per NFA state.
 */
const MAX_NFA_STATES = 20_000;
/** Expressions whose DFA needs more states than this are refused. */
const MAX_DFA_STATES = 5_000;
/** Budget for the subset construction, in NFA configurations visited. */
const MAX_WORK = 5_000_000;
/** `String.fromCharCode` is given at most this many arguments at a time. */
const KEY_CHUNK = 8192;

/**
 * A trimmed DFA: every state is reachable from the start state and can reach an accepting
 * state. State 0 is the start state.
 *
 * Transitions are stored as *arcs*: an arc `a` of state `q` consumes any one code point in
 * `[arcLo[a], arcHi[a]]` and leads to `arcNext[a]`. The arcs of `q` occupy the indexes
 * `arcStart[q] .. arcStart[q + 1] - 1`, are disjoint, and are sorted by code point.
 */
export interface Dfa {
  readonly stateCount: number;
  /** 1 for accepting states, 0 otherwise. */
  readonly accepting: Uint8Array;
  readonly arcStart: Int32Array;
  readonly arcLo: Int32Array;
  readonly arcHi: Int32Array;
  readonly arcNext: Int32Array;
  /** True when the automaton has a cycle, i.e. accepts arbitrarily long strings. */
  readonly cyclic: boolean;
  /**
   * True when the expression itself admits arbitrarily long strings: the automaton has a
   * cycle and the expression has an unbounded quantifier (`*`, `+`, `{n,}`) to explain it.
   * False for a cycle that only stands in for a bounded repetition (see {@link buildDfa}).
   * The one inaccuracy: an unbounded quantifier that can never iterate, as in `(?:^a)*`,
   * counts all the same.
   */
  readonly unbounded: boolean;
}

interface Fragment {
  readonly start: number;
  readonly end: number;
}

type EdgeTable = (number[] | undefined)[];

type RepeatNode = Extract<RegexNode, { type: 'repeat' }>;

const widths = new WeakMap<RegexNode, number>();

/** The length of the shortest string a node can match (anchors are ignored). */
function minWidth(node: RegexNode): number {
  let width = widths.get(node);
  if (width === undefined) {
    switch (node.type) {
      case 'chars':
        width = 1;
        break;
      case 'concat':
        width = node.parts.reduce((sum, part) => sum + minWidth(part), 0);
        break;
      case 'alt':
        width = node.options.reduce((least, option) => Math.min(least, minWidth(option)), Infinity);
        break;
      case 'repeat':
        // Not a bare product: the width of a deeply nested body can overflow to Infinity.
        width = node.min === 0 ? 0 : node.min * minWidth(node.body);
        break;
      default:
        width = 0;
    }
    widths.set(node, width);
  }
  return width;
}

/**
 * The longest length limit under which `body{min,max}` is built as a loop rather than
 * unrolled into `max` copies: `Infinity` for an unbounded quantifier, -1 for a repetition
 * that is never built as a loop.
 *
 * A bounded repetition can be a loop when no string within the limit can exhaust its
 * bound. An iteration that consumes anything consumes at least `w` characters (the body's
 * minimum width, or 1 if the body can match the empty string), and iterations that consume
 * nothing can be left out beyond the mandatory ones. So up to `max * w - 1` characters a
 * string never needs `max` iterations or more, and `body{min,}` accepts exactly the same
 * strings as `body{min,max}` does.
 *
 * Beyond the limit the loop accepts too much, but one thing stays true: `max` iterations
 * amount to more than the limit, so the loop yields a string longer than the limit only
 * where the bounded repetition has one as well (not necessarily the same one).
 */
function loopLimit(node: RepeatNode): number {
  // A loop saves nothing over the mandatory copies alone, or over a single optional copy.
  if (node.max <= Math.max(node.min, 1)) return -1;
  return node.max * Math.max(minWidth(node.body), 1) - 1;
}

/**
 * The length limits at which the automaton of an expression gets smaller, longest first:
 * from each of them down, one more bounded repetition is built as a loop (see
 * {@link buildDfa}).
 */
export function loopLimits(root: RegexNode): number[] {
  const limits = new Set<number>();
  const visit = (node: RegexNode): void => {
    if (node.type === 'repeat') {
      const limit = loopLimit(node);
      if (limit >= 0 && limit !== Infinity) limits.add(limit);
      visit(node.body);
    } else if (node.type === 'concat') {
      node.parts.forEach(visit);
    } else if (node.type === 'alt') {
      node.options.forEach(visit);
    }
  };
  visit(root);
  return [...limits].sort((a, b) => b - a);
}

/** How an expression expands into NFA states under a length limit. */
class Expansion {
  private readonly sizes = new Map<RegexNode, number>();

  constructor(private readonly lengthLimit: number) {}

  /**
   * The number of copies of its body that `body{min,max}` is unrolled into, or `Infinity`
   * when it is built as a loop after its `min` mandatory copies.
   */
  copies(node: RepeatNode): number {
    return this.lengthLimit <= loopLimit(node) ? Infinity : node.max;
  }

  /**
   * The number of NFA states {@link NfaBuilder.build} creates for a node (`Infinity` when
   * nested repetitions multiply beyond what a double can hold).
   */
  size(node: RegexNode): number {
    let size = this.sizes.get(node);
    if (size === undefined) {
      switch (node.type) {
        case 'empty':
          size = 1;
          break;
        case 'concat':
          size = node.parts.reduce((sum, part) => sum + this.size(part), 0);
          break;
        case 'alt':
          size = node.options.reduce((sum, option) => sum + this.size(option), 2);
          break;
        case 'repeat': {
          const copies = this.copies(node);
          // A loop goes round its last mandatory copy, or round a copy of its own.
          size = 2 + (copies === Infinity ? Math.max(node.min, 1) : copies) * this.size(node.body);
          break;
        }
        default:
          size = 2;
      }
      this.sizes.set(node, size);
    }
    return size;
  }
}

/** Thompson construction. A state has at most one character transition. */
class NfaBuilder {
  /** Unconditional epsilon transitions. */
  readonly eps: EdgeTable = [];
  /** Epsilon transitions guarded by `^`. */
  readonly caret: EdgeTable = [];
  /** Epsilon transitions guarded by `$`. */
  readonly dollar: EdgeTable = [];
  /** The set consumed by a state's character transition, if it has one. */
  readonly charSet: (CharSet | undefined)[] = [];
  /** Target of a state's character transition, or -1. */
  readonly charTo: number[] = [];

  constructor(private readonly expansion: Expansion) {}

  build(node: RegexNode): Fragment {
    switch (node.type) {
      case 'empty': {
        const state = this.state();
        return { start: state, end: state };
      }
      case 'chars': {
        const start = this.state();
        const end = this.state();
        this.charSet[start] = node.set;
        this.charTo[start] = end;
        return { start, end };
      }
      case 'start':
      case 'end': {
        const start = this.state();
        const end = this.state();
        link(node.type === 'start' ? this.caret : this.dollar, start, end);
        return { start, end };
      }
      case 'concat': {
        const first = this.build(node.parts[0]!);
        let end = first.end;
        for (let i = 1; i < node.parts.length; i++) {
          const next = this.build(node.parts[i]!);
          link(this.eps, end, next.start);
          end = next.end;
        }
        return { start: first.start, end };
      }
      case 'alt': {
        const start = this.state();
        const end = this.state();
        for (const option of node.options) {
          const branch = this.build(option);
          link(this.eps, start, branch.start);
          link(this.eps, branch.end, end);
        }
        return { start, end };
      }
      case 'repeat':
        return this.buildRepeat(node);
    }
  }

  private state(): number {
    const id = this.charTo.length;
    this.charTo.push(-1);
    this.charSet.push(undefined);
    this.eps.push(undefined);
    this.caret.push(undefined);
    this.dollar.push(undefined);
    return id;
  }

  /** `body{min,max}`: `min` mandatory copies, then optional copies or a loop. */
  private buildRepeat(node: RepeatNode): Fragment {
    const { body, min } = node;
    const copies = this.expansion.copies(node);
    const start = this.state();
    const end = this.state();
    let current = start;
    let last: Fragment | undefined;
    for (let i = 0; i < min; i++) {
      last = this.build(body);
      link(this.eps, current, last.start);
      current = last.end;
    }
    if (copies === Infinity && last !== undefined) {
      // `x{n,}` with n >= 1 loops on its last mandatory copy.
      link(this.eps, last.end, last.start);
      link(this.eps, last.end, end);
    } else if (copies === Infinity) {
      const loop = this.build(body);
      link(this.eps, start, loop.start);
      link(this.eps, loop.end, loop.start);
      link(this.eps, start, end);
      link(this.eps, loop.end, end);
    } else {
      for (let i = min; i < copies; i++) {
        const optional = this.build(body);
        link(this.eps, current, optional.start);
        link(this.eps, current, end);
        current = optional.end;
      }
      link(this.eps, current, end);
    }
    return { start, end };
  }
}

/**
 * The identity of a DFA state as a string: one UTF-16 code unit that tells whether it
 * accepts, then its kernel, one code unit per NFA state in ascending order. Equal states
 * give equal strings.
 */
function stateKey(accepting: boolean, kernel: number[]): string {
  const sorted = Uint16Array.from(kernel).sort();
  let key = accepting ? 'A' : 'N';
  for (let i = 0; i < sorted.length; i += KEY_CHUNK) {
    key += String.fromCharCode(...sorted.subarray(i, i + KEY_CHUNK));
  }
  return key;
}

function link(table: EdgeTable, from: number, to: number): void {
  const targets = table[from];
  if (targets === undefined) table[from] = [to];
  else targets.push(to);
}

/**
 * Partition of the code points an automaton can read into classes that no transition
 * tells apart. Classes are disjoint intervals in ascending order.
 */
interface Alphabet {
  readonly lo: number[];
  readonly hi: number[];
  /** For each distinct transition set: the classes it covers, as flat `[first, last]` index pairs. */
  readonly classesOf: Map<CharSet, number[]>;
}

function partitionAlphabet(sets: Iterable<CharSet>): Alphabet {
  const distinct = new Set<CharSet>(sets);
  const cuts = new Set<number>();
  const all: [number, number][] = [];
  for (const set of distinct) {
    for (const [lo, hi] of set) {
      cuts.add(lo);
      cuts.add(hi + 1);
      all.push([lo, hi]);
    }
  }
  const sortedCuts = [...cuts].sort((a, b) => a - b);
  const lo: number[] = [];
  const hi: number[] = [];
  let c = 0;
  for (const [first, last] of normalize(all)) {
    // Every interval of the union starts on a cut and ends just before one.
    while (sortedCuts[c]! < first) c++;
    for (; sortedCuts[c]! <= last; c++) {
      lo.push(sortedCuts[c]!);
      hi.push(sortedCuts[c + 1]! - 1);
    }
  }
  const indexOf = (values: number[], value: number): number => {
    let low = 0;
    let high = values.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (values[mid]! < value) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const classesOf = new Map<CharSet, number[]>();
  for (const set of distinct) {
    const pairs: number[] = [];
    for (const [first, last] of set) pairs.push(indexOf(lo, first), indexOf(hi, last));
    classesOf.set(set, pairs);
  }
  return { lo, hi, classesOf };
}

/** Whether an expression contains an unbounded quantifier: `*`, `+` or `{n,}`. */
function hasUnboundedQuantifier(node: RegexNode): boolean {
  switch (node.type) {
    case 'repeat':
      return node.max === Infinity || hasUnboundedQuantifier(node.body);
    case 'concat':
      return node.parts.some(hasUnboundedQuantifier);
    case 'alt':
      return node.options.some(hasUnboundedQuantifier);
    default:
      return false;
  }
}

/**
 * Build the trimmed DFA of an expression, or `null` when it matches no string at all.
 *
 * The automaton is exact for strings of at most `lengthLimit` characters: it accepts
 * precisely those the expression matches. Callers must not trust it beyond the limit,
 * where it may accept strings the expression does not match, because bounded repetitions
 * that only longer strings could exhaust are built as loops (see {@link loopLimit}). That
 * is what keeps `.{0,65535}` down to one state. Two things do hold beyond the limit: every
 * longer match of the expression is accepted, and the automaton accepts some string longer
 * than the limit only if the expression matches one. An automaton without a cycle is exact
 * for all lengths.
 *
 * @param pattern only used in error messages.
 * @throws UnsupportedPatternError (`too-complex`) when a size limit is exceeded.
 */
export function buildDfa(root: RegexNode, pattern: string, lengthLimit: number): Dfa | null {
  const tooComplex = (reason: string): UnsupportedPatternError =>
    new UnsupportedPatternError(pattern, 'too-complex', reason);

  const expansion = new Expansion(lengthLimit);
  const expected = expansion.size(root);
  if (expected > MAX_NFA_STATES) {
    throw tooComplex(`the expression expands to more than ${MAX_NFA_STATES} automaton states`);
  }
  const nfa = new NfaBuilder(expansion);
  const whole = nfa.build(root);
  if (nfa.charTo.length !== expected) {
    throw new Error(`internal error: /${pattern}/ expanded to ${nfa.charTo.length} states, expected ${expected}`);
  }
  const { eps, caret, dollar, charSet, charTo } = nfa;
  const accept = whole.end;
  const alphabet = partitionAlphabet(charSet.filter((set): set is CharSet => set !== undefined));
  const classCount = alphabet.lo.length;

  // --- Subset construction -------------------------------------------------------------
  //
  // A configuration is an NFA state plus an "ended" bit that is set once `$` has been
  // crossed (encoded as state * 2 + ended). A DFA state is identified by the part of a
  // closed configuration set that can still influence the future: its kernel, i.e. the
  // states that can read a character (and have not ended), and whether the accepting
  // state was reached. Both are packed into one string per DFA state (see `stateKey`),
  // the most compact form there is: large automata have millions of kernel entries.
  const keys: string[] = [];
  const acceptFlags: boolean[] = [];
  const ids = new Map<string, number>();
  const stamp = new Int32Array(charTo.length * 2);
  const stack: number[] = [];
  let generation = 0;
  let work = 0;

  /** Close a set of configurations under epsilon moves and return its DFA state, or -1 if it is dead. */
  const close = (seeds: readonly number[], atStart: boolean): number => {
    generation++;
    const kernel: number[] = [];
    let accepting = false;
    const visit = (config: number): void => {
      if (stamp[config] !== generation) {
        stamp[config] = generation;
        stack.push(config);
      }
    };
    for (const seed of seeds) visit(seed);
    while (stack.length > 0) {
      const config = stack.pop()!;
      const state = config >> 1;
      const ended = config & 1;
      work++;
      if (state === accept) accepting = true;
      if (ended === 0 && charTo[state]! >= 0) kernel.push(state);
      const free = eps[state];
      if (free !== undefined) for (const target of free) visit(target * 2 + ended);
      if (atStart) {
        const guarded = caret[state];
        if (guarded !== undefined) for (const target of guarded) visit(target * 2 + ended);
      }
      const ending = dollar[state];
      if (ending !== undefined) for (const target of ending) visit(target * 2 + 1);
    }
    if (work > MAX_WORK) throw tooComplex('determinising the expression takes too many steps');
    if (kernel.length === 0 && !accepting) return -1;
    const key = stateKey(accepting, kernel);
    let id = ids.get(key);
    if (id === undefined) {
      id = keys.length;
      if (id >= MAX_DFA_STATES) {
        throw tooComplex(`its deterministic automaton needs more than ${MAX_DFA_STATES} states`);
      }
      ids.set(key, id);
      keys.push(key);
      acceptFlags.push(accepting);
    }
    return id;
  };

  if (close([whole.start * 2], true) < 0) return null;

  // Transitions of each DFA state as parallel lists of (class, next state), ascending by class.
  const moveClasses: number[][] = [];
  const moveNexts: number[][] = [];
  const bucket: (number[] | undefined)[] = new Array(classCount);
  for (let q = 0; q < keys.length; q++) {
    const key = keys[q]!;
    const touched: number[] = [];
    // The kernel follows the accepting flag.
    for (let k = 1; k < key.length; k++) {
      const state = key.charCodeAt(k);
      const pairs = alphabet.classesOf.get(charSet[state]!)!;
      const target = charTo[state]! * 2;
      for (let p = 0; p < pairs.length; p += 2) {
        for (let cls = pairs[p]!; cls <= pairs[p + 1]!; cls++) {
          const targets = bucket[cls];
          if (targets === undefined) {
            bucket[cls] = [target];
            touched.push(cls);
          } else {
            targets.push(target);
          }
          work++;
        }
      }
    }
    touched.sort((a, b) => a - b);
    const classes: number[] = [];
    const nexts: number[] = [];
    for (const cls of touched) {
      const next = close(bucket[cls]!, false);
      bucket[cls] = undefined;
      if (next >= 0) {
        classes.push(cls);
        nexts.push(next);
      }
    }
    moveClasses.push(classes);
    moveNexts.push(nexts);
  }

  // --- Trim: keep only states that can reach acceptance --------------------------------
  const total = keys.length;
  const predecessors: number[][] = Array.from({ length: total }, () => []);
  for (let q = 0; q < total; q++) for (const next of moveNexts[q]!) predecessors[next]!.push(q);
  const alive = new Uint8Array(total);
  const pending: number[] = [];
  for (let q = 0; q < total; q++) {
    if (acceptFlags[q]) {
      alive[q] = 1;
      pending.push(q);
    }
  }
  while (pending.length > 0) {
    for (const previous of predecessors[pending.pop()!]!) {
      if (alive[previous] === 0) {
        alive[previous] = 1;
        pending.push(previous);
      }
    }
  }
  if (alive[0] === 0) return null;

  const renumber = new Int32Array(total).fill(-1);
  let stateCount = 0;
  for (let q = 0; q < total; q++) if (alive[q] === 1) renumber[q] = stateCount++;

  // --- Arcs: merge neighbouring classes that lead to the same state ---------------------
  const accepting = new Uint8Array(stateCount);
  const arcStart = new Int32Array(stateCount + 1);
  const arcLo: number[] = [];
  const arcHi: number[] = [];
  const arcNext: number[] = [];
  for (let q = 0; q < total; q++) {
    const id = renumber[q]!;
    if (id < 0) continue;
    accepting[id] = acceptFlags[q] ? 1 : 0;
    const first = arcLo.length;
    const classes = moveClasses[q]!;
    const nexts = moveNexts[q]!;
    for (let m = 0; m < classes.length; m++) {
      const next = renumber[nexts[m]!]!;
      if (next < 0) continue;
      const lo = alphabet.lo[classes[m]!]!;
      const hi = alphabet.hi[classes[m]!]!;
      const previous = arcLo.length - 1;
      if (previous >= first && arcNext[previous] === next && arcHi[previous]! + 1 === lo) arcHi[previous] = hi;
      else {
        arcLo.push(lo);
        arcHi.push(hi);
        arcNext.push(next);
      }
    }
    arcStart[id + 1] = arcLo.length;
  }

  const next = Int32Array.from(arcNext);
  const cyclic = hasCycle(stateCount, arcStart, next);
  return {
    stateCount,
    accepting,
    arcStart,
    arcLo: Int32Array.from(arcLo),
    arcHi: Int32Array.from(arcHi),
    arcNext: next,
    cyclic,
    unbounded: cyclic && hasUnboundedQuantifier(root),
  };
}

/** Depth-first search for a back edge. */
function hasCycle(stateCount: number, arcStart: Int32Array, arcNext: Int32Array): boolean {
  const OPEN = 1;
  const DONE = 2;
  const colour = new Uint8Array(stateCount);
  const path: number[] = [];
  const cursor: number[] = [];
  for (let root = 0; root < stateCount; root++) {
    if (colour[root] !== 0) continue;
    colour[root] = OPEN;
    path.push(root);
    cursor.push(arcStart[root]!);
    while (path.length > 0) {
      const top = path.length - 1;
      const state = path[top]!;
      const arc = cursor[top]!;
      if (arc === arcStart[state + 1]) {
        colour[state] = DONE;
        path.pop();
        cursor.pop();
        continue;
      }
      cursor[top] = arc + 1;
      const next = arcNext[arc]!;
      if (colour[next] === OPEN) return true;
      if (colour[next] === 0) {
        colour[next] = OPEN;
        path.push(next);
        cursor.push(arcStart[next]!);
      }
    }
  }
  return false;
}
