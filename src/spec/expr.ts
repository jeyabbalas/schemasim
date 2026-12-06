/**
 * Formulas: a small, safe expression language for derived variables.
 *
 *   weight / (height / 100) ^ 2
 *   if(smk_status == 1, cigs_day * years_smoked / 20, 0)
 *   min(time_to_event, time_to_censoring)
 *   years(date_birth, date_enrolment)
 *
 * Variables are read as numbers: measures as they are, dates as day numbers, numeric text as
 * its number. A sentinel code ("not applicable", "don't know") or an absent value is *not a
 * number*: any arithmetic on it gives "no value", and the derived variable is then given its
 * own "not applicable" or missing code. To test for codes, compare the variable itself with a
 * literal (`smk_status == -6`) or use `isValue(x)`, `isMissing(x)`, `isNotApplicable(x)`.
 *
 * Nothing here is evaluated as code: formulas are parsed into a tree and interpreted.
 */
import type { Json } from '../json.js';

export type Value = number | string | boolean | undefined;

/** What a formula knows about a variable it mentions. */
export interface Reference {
  /** The value as a number (NaN for sentinels and absent values). */
  numeric: () => number;
  /** The value as stored. */
  raw: () => Json | undefined;
  /** `value`, `structural`, `missing` or `absent`. */
  kind: () => string;
}

export class FormulaError extends Error {
  constructor(
    message: string,
    readonly offset: number,
  ) {
    super(message);
    this.name = 'FormulaError';
  }
}

type Node =
  | { type: 'number'; value: number }
  | { type: 'string'; value: string }
  | { type: 'name'; name: string; offset: number }
  | { type: 'unary'; op: '-' | '!'; arg: Node }
  | { type: 'binary'; op: string; left: Node; right: Node }
  | { type: 'ternary'; test: Node; yes: Node; no: Node }
  | { type: 'call'; name: string; args: Node[]; offset: number };

interface Token {
  type: 'number' | 'string' | 'name' | 'op' | 'end';
  text: string;
  value?: number;
  offset: number;
}

const OPERATORS = ['<=', '>=', '==', '!=', '&&', '||', '<', '>', '=', '+', '-', '*', '/', '%', '^', '(', ')', ',', '?', ':', '!'];

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const numberMatch = /^(?:\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/.exec(source.slice(i));
    if (numberMatch) {
      tokens.push({ type: 'number', text: numberMatch[0], value: Number(numberMatch[0]), offset: i });
      i += numberMatch[0].length;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = source.indexOf(ch, i + 1);
      if (end < 0) throw new FormulaError('Unterminated text literal', i);
      tokens.push({ type: 'string', text: source.slice(i + 1, end), offset: i });
      i = end + 1;
      continue;
    }
    if (ch === '`') {
      const end = source.indexOf('`', i + 1);
      if (end < 0) throw new FormulaError('Unterminated quoted name', i);
      tokens.push({ type: 'name', text: source.slice(i + 1, end), offset: i });
      i = end + 1;
      continue;
    }
    // Names may be paths: letters, digits, _ $ and . [] * inside (pregnancies[].outcome, address.city).
    const nameMatch = /^[A-Za-z_$][A-Za-z0-9_$]*(?:(?:\[\])?\.[A-Za-z_$*][A-Za-z0-9_$]*|\[\])*/.exec(source.slice(i));
    if (nameMatch) {
      tokens.push({ type: 'name', text: nameMatch[0], offset: i });
      i += nameMatch[0].length;
      continue;
    }
    const op = OPERATORS.find((candidate) => source.startsWith(candidate, i));
    if (!op) throw new FormulaError(`Unexpected character "${ch}"`, i);
    tokens.push({ type: 'op', text: op, offset: i });
    i += op.length;
  }
  tokens.push({ type: 'end', text: '', offset: source.length });
  return tokens;
}

class Parser {
  private position = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.position]!;
  }

  private take(): Token {
    return this.tokens[this.position++]!;
  }

  private isOp(text: string): boolean {
    const token = this.peek();
    return token.type === 'op' && token.text === text;
  }

  private isWord(word: string): boolean {
    const token = this.peek();
    return token.type === 'name' && token.text.toLowerCase() === word;
  }

  private expect(text: string): void {
    const token = this.take();
    if (token.type !== 'op' || token.text !== text) {
      throw new FormulaError(`Expected "${text}"${token.type === 'end' ? ' before the end of the formula' : ` but found "${token.text}"`}`, token.offset);
    }
  }

  parse(): Node {
    const node = this.ternary();
    const rest = this.peek();
    if (rest.type !== 'end') throw new FormulaError(`Unexpected "${rest.text}"`, rest.offset);
    return node;
  }

  private ternary(): Node {
    const test = this.or();
    if (!this.isOp('?')) return test;
    this.take();
    const yes = this.ternary();
    this.expect(':');
    const no = this.ternary();
    return { type: 'ternary', test, yes, no };
  }

  private or(): Node {
    let left = this.and();
    while (this.isOp('||') || this.isWord('or')) {
      this.take();
      left = { type: 'binary', op: '||', left, right: this.and() };
    }
    return left;
  }

  private and(): Node {
    let left = this.not();
    while (this.isOp('&&') || this.isWord('and')) {
      this.take();
      left = { type: 'binary', op: '&&', left, right: this.not() };
    }
    return left;
  }

  private not(): Node {
    if (this.isOp('!') || this.isWord('not')) {
      this.take();
      return { type: 'unary', op: '!', arg: this.not() };
    }
    return this.comparison();
  }

  private comparison(): Node {
    const left = this.sum();
    const token = this.peek();
    if (token.type === 'op' && ['<', '<=', '>', '>=', '==', '=', '!='].includes(token.text)) {
      this.take();
      return { type: 'binary', op: token.text === '=' ? '==' : token.text, left, right: this.sum() };
    }
    return left;
  }

  private sum(): Node {
    let left = this.product();
    while (this.isOp('+') || this.isOp('-')) {
      const op = this.take().text;
      left = { type: 'binary', op, left, right: this.product() };
    }
    return left;
  }

  private product(): Node {
    let left = this.unary();
    while (this.isOp('*') || this.isOp('/') || this.isOp('%')) {
      const op = this.take().text;
      left = { type: 'binary', op, left, right: this.unary() };
    }
    return left;
  }

  private unary(): Node {
    if (this.isOp('-')) {
      this.take();
      return { type: 'unary', op: '-', arg: this.unary() };
    }
    if (this.isOp('+')) {
      this.take();
      return this.unary();
    }
    return this.power();
  }

  private power(): Node {
    const base = this.primary();
    if (!this.isOp('^')) return base;
    this.take();
    return { type: 'binary', op: '^', left: base, right: this.unary() };
  }

  private primary(): Node {
    const token = this.take();
    if (token.type === 'number') return { type: 'number', value: token.value! };
    if (token.type === 'string') return { type: 'string', value: token.text };
    if (token.type === 'name') {
      if (this.isOp('(')) {
        this.take();
        const args: Node[] = [];
        if (!this.isOp(')')) {
          do {
            args.push(this.ternary());
          } while (this.isOp(',') && this.take());
        }
        this.expect(')');
        return { type: 'call', name: token.text, args, offset: token.offset };
      }
      return { type: 'name', name: token.text, offset: token.offset };
    }
    if (token.type === 'op' && token.text === '(') {
      const inner = this.ternary();
      this.expect(')');
      return inner;
    }
    throw new FormulaError(token.type === 'end' ? 'The formula ends too early' : `Unexpected "${token.text}"`, token.offset);
  }
}

const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };

const truthy = (value: Value): boolean => value === true || (typeof value === 'number' && value !== 0 && !Number.isNaN(value)) || (typeof value === 'string' && value !== '');
const num = (value: Value): number => (typeof value === 'number' ? value : typeof value === 'boolean' ? (value ? 1 : 0) : Number.NaN);

/** Days since 1970-01-01 of an ISO date, or NaN. */
function isoDay(text: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return Number.NaN;
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

type Fn = (args: Value[]) => Value;

const FUNCTIONS: Record<string, { arity: [number, number]; fn: Fn }> = {
  min: { arity: [1, Infinity], fn: (a) => Math.min(...a.map(num)) },
  max: { arity: [1, Infinity], fn: (a) => Math.max(...a.map(num)) },
  abs: { arity: [1, 1], fn: (a) => Math.abs(num(a[0])) },
  sqrt: { arity: [1, 1], fn: (a) => Math.sqrt(num(a[0])) },
  exp: { arity: [1, 1], fn: (a) => Math.exp(num(a[0])) },
  log: { arity: [1, 1], fn: (a) => Math.log(num(a[0])) },
  ln: { arity: [1, 1], fn: (a) => Math.log(num(a[0])) },
  log10: { arity: [1, 1], fn: (a) => Math.log10(num(a[0])) },
  log2: { arity: [1, 1], fn: (a) => Math.log2(num(a[0])) },
  floor: { arity: [1, 1], fn: (a) => Math.floor(num(a[0])) },
  ceil: { arity: [1, 1], fn: (a) => Math.ceil(num(a[0])) },
  round: {
    arity: [1, 2],
    fn: (a) => {
      const scale = 10 ** (a.length > 1 ? num(a[1]) : 0);
      return Math.round(num(a[0]) * scale) / scale;
    },
  },
  clamp: { arity: [3, 3], fn: (a) => Math.min(Math.max(num(a[0]), num(a[1])), num(a[2])) },
  /** Whole and fractional years between two dates (day numbers). */
  years: { arity: [2, 2], fn: (a) => (num(a[1]) - num(a[0])) / 365.25 },
  days: { arity: [2, 2], fn: (a) => num(a[1]) - num(a[0]) },
  /** The day number of an ISO date, for comparison with date variables. */
  date: { arity: [1, 1], fn: (a) => (typeof a[0] === 'string' ? isoDay(a[0]) : Number.NaN) },
  /** The calendar year of a date. */
  year: { arity: [1, 1], fn: (a) => (Number.isFinite(num(a[0])) ? new Date(num(a[0]) * 86_400_000).getUTCFullYear() : Number.NaN) },
};

/** Names of the functions a formula may call. */
export const FORMULA_FUNCTIONS = [...Object.keys(FUNCTIONS), 'if', 'isValue', 'isMissing', 'isNotApplicable', 'isPresent', 'coalesce'];

export interface CompiledFormula {
  /** The names the formula mentions (variables). */
  names: string[];
  /** Evaluate for the current record; `undefined` when the result is not a value. */
  evaluate(): number | string | boolean | undefined;
}

/**
 * Parse a formula. `resolve` is called once per distinct name and returns how to read it, or
 * undefined for an unknown name (which is then reported as a `FormulaError`).
 */
export function compileFormula(source: string, resolve: (name: string) => Reference | undefined): CompiledFormula {
  const tree = new Parser(tokenize(source)).parse();
  const references = new Map<string, Reference>();
  const lookup = (name: string, offset: number): Reference => {
    let reference = references.get(name);
    if (!reference) {
      reference = resolve(name);
      if (!reference) throw new FormulaError(`Unknown variable "${name}"`, offset);
      references.set(name, reference);
    }
    return reference;
  };

  type Thunk = () => Value;
  const build = (node: Node): Thunk => {
    switch (node.type) {
      case 'number': {
        const value = node.value;
        return () => value;
      }
      case 'string': {
        const value = node.value;
        return () => value;
      }
      case 'name': {
        const constant = CONSTANTS[node.name.toLowerCase()];
        if (constant !== undefined && !resolve(node.name)) return () => constant;
        if (node.name === 'true' || node.name === 'false') {
          const value = node.name === 'true';
          return () => value;
        }
        const reference = lookup(node.name, node.offset);
        return () => reference.numeric();
      }
      case 'unary': {
        const arg = build(node.arg);
        return node.op === '-' ? () => -num(arg()) : () => !truthy(arg());
      }
      case 'ternary': {
        const test = build(node.test);
        const yes = build(node.yes);
        const no = build(node.no);
        return () => (truthy(test()) ? yes() : no());
      }
      case 'binary': {
        if (node.op === '==' || node.op === '!=') {
          // A variable compared with a literal is compared as stored, so that codes can be tested.
          const equal = equality(node.left, node.right) ?? equality(node.right, node.left);
          if (equal) return node.op === '==' ? equal : () => !equal();
        }
        const left = build(node.left);
        const right = build(node.right);
        switch (node.op) {
          case '+':
            return () => num(left()) + num(right());
          case '-':
            return () => num(left()) - num(right());
          case '*':
            return () => num(left()) * num(right());
          case '/':
            return () => num(left()) / num(right());
          case '%':
            return () => num(left()) % num(right());
          case '^':
            return () => num(left()) ** num(right());
          case '<':
            return () => num(left()) < num(right());
          case '<=':
            return () => num(left()) <= num(right());
          case '>':
            return () => num(left()) > num(right());
          case '>=':
            return () => num(left()) >= num(right());
          case '==':
            return () => {
              const a = left();
              const b = right();
              return typeof a === 'string' || typeof b === 'string' ? a === b : num(a) === num(b);
            };
          case '!=':
            return () => {
              const a = left();
              const b = right();
              return typeof a === 'string' || typeof b === 'string' ? a !== b : num(a) !== num(b);
            };
          case '&&':
            return () => truthy(left()) && truthy(right());
          default:
            return () => truthy(left()) || truthy(right());
        }
      }
      default:
        return call(node);
    }
  };

  const equality = (side: Node, other: Node): (() => boolean) | undefined => {
    if (side.type !== 'name' || resolve(side.name) === undefined) return undefined;
    let literal: Json;
    if (other.type === 'number') literal = other.value;
    else if (other.type === 'string') literal = other.value;
    else if (other.type === 'unary' && other.op === '-' && other.arg.type === 'number') literal = -other.arg.value;
    else return undefined;
    const reference = lookup(side.name, side.offset);
    return () => {
      const raw = reference.raw();
      if (raw === literal) return true;
      // Numeric text against a number, a date against its ISO text.
      if (typeof literal === 'number' && typeof raw === 'string') return reference.numeric() === literal;
      return false;
    };
  };

  const call = (node: Extract<Node, { type: 'call' }>): Thunk => {
    const name = node.name;
    const lower = name.toLowerCase();
    const count = node.args.length;
    const want = (min: number, max = min): void => {
      if (count < min || count > max) {
        throw new FormulaError(`${name}() takes ${min === max ? min : `${min} to ${max}`} argument${max === 1 ? '' : 's'}, not ${count}`, node.offset);
      }
    };
    if (lower === 'if') {
      want(3);
      const [test, yes, no] = node.args.map(build) as [Thunk, Thunk, Thunk];
      return () => (truthy(test()) ? yes() : no());
    }
    if (lower === 'coalesce') {
      want(1, Infinity);
      const args = node.args.map(build);
      return () => {
        for (const arg of args) {
          const value = arg();
          if (value !== undefined && !(typeof value === 'number' && Number.isNaN(value))) return value;
        }
        return undefined;
      };
    }
    if (lower === 'isvalue' || lower === 'ismissing' || lower === 'isnotapplicable' || lower === 'ispresent') {
      want(1);
      const arg = node.args[0]!;
      if (arg.type !== 'name') throw new FormulaError(`${name}() takes a variable name`, node.offset);
      const reference = lookup(arg.name, arg.offset);
      if (lower === 'isvalue') return () => reference.kind() === 'value';
      if (lower === 'ismissing') return () => reference.kind() === 'missing' || reference.kind() === 'absent';
      if (lower === 'isnotapplicable') return () => reference.kind() === 'structural';
      return () => reference.kind() !== 'absent';
    }
    const known = FUNCTIONS[lower];
    if (!known) throw new FormulaError(`Unknown function "${name}"`, node.offset);
    want(known.arity[0], known.arity[1]);
    const args = node.args.map(build);
    const fn = known.fn;
    const buffer: Value[] = new Array<Value>(args.length);
    return () => {
      for (let i = 0; i < args.length; i++) buffer[i] = args[i]!();
      return fn(buffer);
    };
  };

  const thunk = build(tree);
  return {
    names: [...references.keys()],
    evaluate: () => {
      const value = thunk();
      if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
      return value;
    },
  };
}
