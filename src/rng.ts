/**
 * Seedable pseudo-random numbers.
 *
 * Every random draw in schemasim comes from a stream that is a pure function of
 * `(seed, record index, attempt, variable key)`. That gives three properties the
 * rest of the library relies on:
 *
 * - **Reproducible**: the same seed always yields the same dataset.
 * - **Partition-independent**: record `i` is the same whether it is generated alone,
 *   in a batch of 10 or of 10 000, on one thread or on eight.
 * - **Stable under edits**: changing how one variable is simulated does not reshuffle
 *   the random numbers of unrelated variables.
 *
 * The generator is xoshiro128** (Blackman & Vigna), which needs only 32-bit integer
 * arithmetic and is therefore fast in JavaScript. It is a statistical generator, not a
 * cryptographic one: never use it for secrets.
 */

/** A source of uniform random numbers. */
export interface Rng {
  /** A uniform double in [0, 1), with 53 random bits. */
  next(): number;
  /** A uniform unsigned 32-bit integer. */
  uint32(): number;
  /** A uniform integer in [0, n). `n` must be an integer with 1 <= n <= 2^53. */
  int(n: number): number;
}

const TWO_POW_32 = 4294967296;
const TWO_POW_NEG_53 = 1.1102230246251565e-16;

/** MurmurHash3's 32-bit finalizer: a fast bijective mixer of 32-bit words. */
export function mix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** A 32-bit hash of a string (FNV-1a, then mixed). Stable across platforms. */
export function hashString32(text: string, salt = 0): number {
  let h = (0x811c9dc5 ^ salt) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return mix32(h);
}

/** Four 32-bit words of generator state. */
export type State4 = [number, number, number, number];

/**
 * Absorb a list of 32-bit words into a 128-bit state. Different word lists give
 * unrelated states; the same list always gives the same state.
 */
export function absorb(words: readonly number[], out: State4 = [0, 0, 0, 0]): State4 {
  let a = 0x9e3779b9;
  let b = 0x243f6a88;
  let c = 0xb7e15162;
  let d = 0x85a308d3;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]! >>> 0;
    a = mix32(a ^ w);
    b = mix32((b + a) ^ Math.imul(w, 0x9e3779b1));
    c = mix32(c ^ b ^ (w >>> 15) ^ (w << 17));
    d = mix32((d + c) ^ a);
  }
  // Two finishing rounds so that every output word depends on every input word.
  for (let r = 0; r < 2; r++) {
    a = mix32(a ^ d);
    b = mix32(b + a);
    c = mix32(c ^ b);
    d = mix32(d + c);
  }
  // xoshiro must never be seeded with the all-zero state.
  if ((a | b | c | d) === 0) a = 0x9e3779b9;
  out[0] = a;
  out[1] = b;
  out[2] = c;
  out[3] = d;
  return out;
}

/** Turn a user-facing seed (a number or a string) into two 32-bit words. */
export function seedWords(seed: number | string): [number, number] {
  if (typeof seed === 'number') {
    if (!Number.isFinite(seed)) throw new RangeError('seed must be a finite number or a string');
    if (Number.isInteger(seed) && Math.abs(seed) <= Number.MAX_SAFE_INTEGER) {
      const lo = seed >>> 0;
      const hi = Math.floor(Math.abs(seed) / TWO_POW_32) >>> 0;
      return [lo, (hi ^ (seed < 0 ? 0x80000000 : 0)) >>> 0];
    }
    seed = String(seed);
  }
  return [hashString32(seed, 0x51ed270b), hashString32(seed, 0x2545f491)];
}

/** xoshiro128** — a small, fast, well-tested 32-bit generator. */
export class Xoshiro128 implements Rng {
  private s0 = 0x9e3779b9;
  private s1 = 0x243f6a88;
  private s2 = 0xb7e15162;
  private s3 = 0x85a308d3;

  constructor(state?: readonly number[]) {
    if (state) this.setState(state);
  }

  /** Replace the state. The words are used as given; use {@link absorb} to derive them. */
  setState(state: readonly number[]): this {
    this.s0 = state[0]! >>> 0;
    this.s1 = state[1]! >>> 0;
    this.s2 = state[2]! >>> 0;
    this.s3 = state[3]! >>> 0;
    if ((this.s0 | this.s1 | this.s2 | this.s3) === 0) this.s0 = 0x9e3779b9;
    return this;
  }

  /**
   * Re-seed from a base state and a key, with non-linear mixing so that streams with
   * neighbouring keys are unrelated. Allocation-free: this is called once per variable
   * per record.
   */
  derive(base: readonly number[], keyA: number, keyB = 0): this {
    const a = mix32(base[0]! ^ keyA);
    const b = mix32(base[1]! ^ Math.imul(keyA, 0x9e3779b1) ^ keyB);
    const c = mix32(base[2]! ^ a ^ Math.imul(keyB, 0x85ebca6b));
    const d = mix32(base[3]! ^ b ^ (keyA >>> 16) ^ (keyB << 16));
    this.s0 = mix32(a ^ d);
    this.s1 = mix32(b + this.s0);
    this.s2 = mix32(c ^ this.s1);
    this.s3 = mix32(d + this.s2);
    if ((this.s0 | this.s1 | this.s2 | this.s3) === 0) this.s0 = 0x9e3779b9;
    return this;
  }

  uint32(): number {
    const s1 = this.s1;
    const m = Math.imul(s1, 5);
    const result = Math.imul((m << 7) | (m >>> 25), 9) >>> 0;
    const t = s1 << 9;
    let s2 = this.s2 ^ this.s0;
    let s3 = this.s3 ^ s1;
    this.s1 = s1 ^ s2;
    this.s0 ^= s3;
    s2 ^= t;
    s3 = (s3 << 11) | (s3 >>> 21);
    this.s2 = s2;
    this.s3 = s3;
    return result;
  }

  next(): number {
    const hi = this.uint32() >>> 5; // 27 bits
    const lo = this.uint32() >>> 6; // 26 bits
    return (hi * 67108864 + lo) * TWO_POW_NEG_53;
  }

  int(n: number): number {
    if (!(n >= 1) || !Number.isInteger(n)) throw new RangeError(`int(n) needs a positive integer, got ${n}`);
    if (n <= TWO_POW_32) {
      // Lemire-style rejection keeps the result exactly uniform.
      const limit = TWO_POW_32 - (TWO_POW_32 % n);
      let x = this.uint32();
      while (x >= limit) x = this.uint32();
      return x % n;
    }
    // Wider ranges: 53 random bits are enough for any safe integer.
    const limit = 9007199254740992 - (9007199254740992 % n);
    let x = Math.floor(this.next() * 9007199254740992);
    while (x >= limit) x = Math.floor(this.next() * 9007199254740992);
    return x % n;
  }
}

/** Convenience constructor: an independent generator for a seed (and optional stream number). */
export function createRng(seed: number | string, stream = 0): Xoshiro128 {
  const [a, b] = seedWords(seed);
  const lo = stream >>> 0;
  const hi = Math.floor(stream / TWO_POW_32) >>> 0;
  return new Xoshiro128(absorb([a, b, lo, hi]));
}

/**
 * A pseudo-random permutation of the integers [0, size), computed one element at a time
 * without storing the permutation. A four-round Feistel network over the smallest
 * even-width bit block that covers `size`, with cycle-walking to stay inside the range.
 * Used to hand out unique identifiers in a scrambled order.
 */
export class Permutation {
  private readonly halfBits: number;
  private readonly halfMask: number;
  private readonly keys: number[];

  constructor(
    readonly size: number,
    seed: number | string,
    salt = 0,
  ) {
    if (!Number.isInteger(size) || size < 1 || size > 2 ** 52) {
      throw new RangeError(`Permutation size must be an integer between 1 and 2^52, got ${size}`);
    }
    let bits = 2;
    while (2 ** bits < size) bits += 2;
    this.halfBits = bits / 2;
    this.halfMask = 2 ** this.halfBits - 1;
    const [a, b] = seedWords(seed);
    const state = absorb([a, b, salt >>> 0, 0x7065726d]);
    const gen = new Xoshiro128(state);
    this.keys = [gen.uint32(), gen.uint32(), gen.uint32(), gen.uint32(), gen.uint32(), gen.uint32()];
  }

  /** The image of `index` under the permutation. */
  at(index: number): number {
    if (!(index >= 0 && index < this.size)) throw new RangeError(`index ${index} is outside [0, ${this.size})`);
    let x = index;
    do {
      x = this.round(x);
    } while (x >= this.size);
    return x;
  }

  private round(x: number): number {
    // size <= 2^52, so each half has at most 26 bits and 32-bit integer operations are exact.
    const mask = this.halfMask;
    const scale = 2 ** this.halfBits;
    let left = Math.floor(x / scale);
    let right = x % scale;
    for (let r = 0; r < this.keys.length; r++) {
      // The round function only needs to be pseudo-random, not invertible.
      const f = mix32(Math.imul(right ^ this.keys[r]!, 0x9e3779b1) + r) & mask;
      const next = (left ^ f) >>> 0;
      left = right;
      right = next;
    }
    return left * scale + right;
  }
}
