/**
 * Generators for string values.
 *
 * A string alternative of a variable is one of:
 * - a calendar date in some text format (detected from `format` or from what the pattern accepts),
 * - a number written as text (questionnaire exports often deliver counts as strings),
 * - a string with a well-known `format` (e-mail, UUID, URI…),
 * - any string matching a `pattern` (identifiers and codes),
 * - free text.
 * Dates and numeric text are "number-backed": the simulator draws a number (so distributions,
 * ranges and conditions work on them) and formats it.
 */
import type { Rng } from '../rng.js';
import type { StrLang, StrSet } from '../schema/domain.js';
import { NumSet } from '../schema/numset.js';
import { SchemaSimError } from '../errors.js';
import { compileLanguage, type StringLanguage } from '../text/language.js';

// ---------------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------------

const MS_PER_DAY = 86_400_000;

/** Days since 1970-01-01 for a calendar date. */
export function dayNumber(year: number, month: number, day: number): number {
  return Math.round(Date.UTC(year, month - 1, day) / MS_PER_DAY);
}

export function dayToYmd(day: number): [number, number, number] {
  const date = new Date(day * MS_PER_DAY);
  return [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
}

/** Parse an ISO date (`YYYY-MM-DD`) into a day number; NaN when it is not a real date. */
export function parseIsoDate(text: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return Number.NaN;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const day = dayNumber(y, mo, d);
  const [yy, mm, dd] = dayToYmd(day);
  return yy === y && mm === mo && dd === d ? day : Number.NaN;
}

const pad = (n: number, width: number): string => String(n).padStart(width, '0');
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export interface DateFormat {
  name: string;
  render(year: number, month: number, day: number): string;
  /** Regular expression with groups, and the group order, used to read a date back. */
  parse(text: string): number;
  /** Resolution in days: 1 for full dates, ~30 for year-month. */
  precision: 'day' | 'month';
}

function simpleFormat(name: string, order: Array<'Y' | 'M' | 'D'>, separator: string): DateFormat {
  const widths = { Y: 4, M: 2, D: 2 };
  const re = new RegExp(`^${order.map((part) => `(\\d{${widths[part]}})`).join(separator.replace(/[.\\/]/g, '\\$&'))}$`);
  return {
    name,
    precision: order.includes('D') ? 'day' : 'month',
    render: (y, m, d) => order.map((part) => pad(part === 'Y' ? y : part === 'M' ? m : d, widths[part])).join(separator),
    parse: (text) => {
      const match = re.exec(text);
      if (!match) return Number.NaN;
      let y = 1970;
      let m = 1;
      let d = 1;
      order.forEach((part, i) => {
        const n = Number(match[i + 1]);
        if (part === 'Y') y = n;
        else if (part === 'M') m = n;
        else d = n;
      });
      const day = dayNumber(y, m, d);
      const [yy, mm, dd] = dayToYmd(day);
      return yy === y && mm === m && dd === d ? day : Number.NaN;
    },
  };
}

/** Date layouts that are recognised, most specific first. */
export const DATE_FORMATS: readonly DateFormat[] = [
  simpleFormat('YYYY-MM-DD', ['Y', 'M', 'D'], '-'),
  simpleFormat('DD/MM/YYYY', ['D', 'M', 'Y'], '/'),
  simpleFormat('MM/DD/YYYY', ['M', 'D', 'Y'], '/'),
  simpleFormat('YYYY/MM/DD', ['Y', 'M', 'D'], '/'),
  simpleFormat('DD-MM-YYYY', ['D', 'M', 'Y'], '-'),
  simpleFormat('MM-DD-YYYY', ['M', 'D', 'Y'], '-'),
  simpleFormat('DD.MM.YYYY', ['D', 'M', 'Y'], '.'),
  simpleFormat('YYYYMMDD', ['Y', 'M', 'D'], ''),
  {
    name: 'DDMMMYYYY',
    precision: 'day',
    render: (y, m, d) => `${pad(d, 2)}${MONTHS[m - 1]}${pad(y, 4)}`,
    parse: (text) => {
      const match = /^(\d{2})([A-Za-z]{3})(\d{4})$/.exec(text);
      if (!match) return Number.NaN;
      const month = MONTHS.indexOf(match[2]!.toUpperCase());
      return month < 0 ? Number.NaN : dayNumber(Number(match[3]), month + 1, Number(match[1]));
    },
  },
  simpleFormat('YYYY-MM', ['Y', 'M'], '-'),
  simpleFormat('MM/YYYY', ['M', 'Y'], '/'),
];

/** Probe days (month, day) chosen so that day > 12 and month > 9 occur, which separates DD/MM from MM/DD. */
const PROBE_DAYS: ReadonlyArray<readonly [number, number]> = [
  [3, 25],
  [11, 30],
  [12, 31],
  [1, 1],
  [10, 13],
  [2, 28],
];

/** Strings no date pattern accepts. A set that accepts one of them is not "dates", whatever else it accepts. */
const NOT_DATES = ['A', 'abc', 'Hello world', 'ID-000123', 'x9', '12345', '7', 'abcd-ef-gh', 'ab/cd/efgh', '2001-03-25T10:00:00Z x'];

const FIRST_YEAR = 1800;
const LAST_YEAR = 2199;

export interface DetectedDates {
  format: DateFormat;
  /** Day numbers of the dates the set accepts: whole years, as far as the pattern limits the period. */
  set: NumSet;
}

/**
 * Which date layout do the set's strings follow, if any, and which years does it accept?
 * A pattern may bound the period (`^201[0-2]-…` for an enrolment window): the years it takes
 * are found by trying each one.
 */
export function detectDates(accepts: (text: string) => boolean, hintText = ''): DetectedDates | undefined {
  if (NOT_DATES.some(accepts)) return undefined;
  const says = /\b(date|dob|day)\b/i.test(hintText);
  const matches: DetectedDates[] = [];
  for (const format of DATE_FORMATS) {
    let set = NumSet.empty();
    let start = -1;
    let example = -1;
    for (let year = FIRST_YEAR; year <= LAST_YEAR + 1; year++) {
      const ok = year <= LAST_YEAR && accepts(format.render(year, 7, 4)) && PROBE_DAYS.every(([m, d]) => accepts(format.render(year, m, d)));
      if (ok) {
        if (start < 0) start = year;
        example = year;
      } else if (start >= 0) {
        set = set.union(NumSet.integerRange(dayNumber(start, 1, 1), dayNumber(year - 1, 12, 31)));
        start = -1;
      }
    }
    if (example < 0) continue;
    // Eight digits could be any number or identifier: the documentation must speak of a date,
    // or the pattern must know that there is no month 13.
    if (format.name === 'YYYYMMDD' && !says && accepts(`${example}1325`)) continue;
    matches.push({ format, set });
  }
  if (matches.length === 0) return undefined;
  if (matches.length === 1) return matches[0];
  // Ambiguous (e.g. ^\d{2}/\d{2}/\d{4}$): let the documentation decide, otherwise take the first.
  const hint = hintText.toUpperCase();
  return matches.find((match) => hint.includes(match.format.name)) ?? matches[0];
}

/** Which date layout do all of the set's strings follow, if any? */
export function detectDateFormat(accepts: (text: string) => boolean, hintText = ''): DateFormat | undefined {
  return detectDates(accepts, hintText)?.format;
}

// ---------------------------------------------------------------------------------------------
// Text samplers
// ---------------------------------------------------------------------------------------------

/** A number-backed string alternative. */
export interface NumberBacking {
  /** Which numbers are valid (day numbers for dates, integers for numeric text). */
  set: NumSet;
  encode(n: number): string;
  /** NaN when the text is not of this form. */
  decode(text: string): number;
  /** `date`: day numbers. `number`: integers written as text. */
  kind: 'date' | 'number';
}

export interface TextSampler {
  kind: 'pattern' | 'date' | 'numeric' | 'format' | 'text' | 'pool';
  /** One line for the plan summary. */
  describe: string;
  /** Draw a string. */
  draw(rng: Rng): string;
  /** Number of distinct strings (saturating), when known. */
  size: number;
  /** The index-th distinct string, when the generator can enumerate. */
  at?(index: number): string;
  backing?: NumberBacking;
}

const WORDS = [
  'amber', 'birch', 'cedar', 'delta', 'ember', 'fern', 'grove', 'harbor', 'iris', 'juniper', 'kestrel', 'lumen',
  'maple', 'north', 'oak', 'pine', 'quartz', 'river', 'sage', 'tide', 'umber', 'vale', 'willow', 'yarrow', 'zephyr',
];

function freeText(rng: Rng, minLength: number, maxLength: number): string {
  const target = Math.min(maxLength, Math.max(minLength, 6 + rng.int(18)));
  let text = '';
  while (text.length < target) {
    const word = WORDS[rng.int(WORDS.length)]!;
    text = text.length === 0 ? word : `${text} ${word}`;
  }
  if (text.length > maxLength) text = text.slice(0, maxLength).replace(/\s+$/, '');
  while (text.length < minLength) text += 'x';
  return text;
}

const ALPHANUMERIC: ReadonlyArray<readonly [number, number]> = [
  [0x30, 0x39],
  [0x41, 0x5a],
  [0x61, 0x7a],
];
const HEX = '0123456789abcdef';
function hex(rng: Rng, n: number): string {
  let out = '';
  for (let i = 0; i < n; i++) out += HEX[rng.int(16)];
  return out;
}

const FORMAT_GENERATORS: Record<string, (rng: Rng) => string> = {
  email: (rng) => `${WORDS[rng.int(WORDS.length)]}.${WORDS[rng.int(WORDS.length)]}${rng.int(100)}@example.org`,
  'idn-email': (rng) => `${WORDS[rng.int(WORDS.length)]}${rng.int(1000)}@example.org`,
  uuid: (rng) => `${hex(rng, 8)}-${hex(rng, 4)}-4${hex(rng, 3)}-${'89ab'[rng.int(4)]}${hex(rng, 3)}-${hex(rng, 12)}`,
  uri: (rng) => `https://example.org/${WORDS[rng.int(WORDS.length)]}/${rng.int(10000)}`,
  'uri-reference': (rng) => `/${WORDS[rng.int(WORDS.length)]}/${rng.int(10000)}`,
  iri: (rng) => `https://example.org/${WORDS[rng.int(WORDS.length)]}/${rng.int(10000)}`,
  hostname: (rng) => `${WORDS[rng.int(WORDS.length)]}${rng.int(100)}.example.org`,
  ipv4: (rng) => `192.0.2.${rng.int(256)}`,
  ipv6: (rng) => `2001:db8::${hex(rng, 4)}`,
  time: (rng) => `${pad(rng.int(24), 2)}:${pad(rng.int(60), 2)}:${pad(rng.int(60), 2)}Z`,
  duration: (rng) => `P${1 + rng.int(30)}D`,
  'json-pointer': (rng) => `/${WORDS[rng.int(WORDS.length)]}/${rng.int(10)}`,
  regex: () => '^[a-z]+$',
};

/** An e-mail address of at most `room` characters: a shorter name, then a shorter domain. */
function compactEmail(rng: Rng, room: number): string {
  const domain = room >= 17 ? 'example.org' : room >= 9 ? 'ex.org' : 'x.io';
  const name = `${WORDS[rng.int(WORDS.length)]}${rng.int(100)}`;
  return `${name.slice(0, Math.max(1, room - domain.length - 1))}@${domain}`;
}

/** Shorter spellings, for when the usual example of a format does not fit the schema's `maxLength`. */
const COMPACT_FORMATS: Record<string, (rng: Rng, room: number) => string> = {
  email: compactEmail,
  'idn-email': compactEmail,
  hostname: (rng, room) => `${WORDS[rng.int(WORDS.length)]!.slice(0, Math.max(1, room - 3))}.io`,
  uri: (rng, room) => `urn:x:${rng.int(10 ** Math.max(1, Math.min(6, room - 6)))}`,
  iri: (rng, room) => `urn:x:${rng.int(10 ** Math.max(1, Math.min(6, room - 6)))}`,
  'uri-reference': (rng, room) => `/${rng.int(10 ** Math.max(1, Math.min(6, room - 1)))}`,
  'json-pointer': (rng, room) => `/${rng.int(10 ** Math.max(1, Math.min(6, room - 1)))}`,
};

export interface TextHints {
  /** Title, description and unit of the variable, used to resolve ambiguous date layouts and plausible ranges. */
  text: string;
  /** `format` annotation in force. */
  format?: string;
}

/** First and last day of the default window for dates. */
export function defaultDateWindow(hintText: string, allowed?: NumSet): [number, number] {
  const window: [number, number] = /\b(birth|born|dob)\b/i.test(hintText) ? [dayNumber(1935, 1, 1), dayNumber(2005, 12, 31)] : [dayNumber(1990, 1, 1), dayNumber(2024, 12, 31)];
  if (!allowed || allowed.isEmpty) return window;
  // Where the schema bounds the period, the window is the part of it that is allowed — or, failing that, the period itself.
  const [lo, hi] = allowed.hull;
  const from = Math.max(window[0], lo);
  const to = Math.min(window[1], hi);
  if (from <= to && !allowed.intersect(NumSet.integerRange(from, to)).isEmpty) return [from, to];
  const span = 40 * 365;
  return hi - lo <= span ? [lo, hi] : [hi - span, hi];
}

const detectedDates = new Map<string, DetectedDates | null>();

/** Date detection tries a few thousand strings; packages reuse one date definition for many variables. */
function detectDatesCached(lang: StrLang, accepts: (text: string) => boolean, hintText: string): DetectedDates | undefined {
  const says = /\b(date|dob|day)\b/i.test(hintText);
  const named = DATE_FORMATS.filter((format) => hintText.toUpperCase().includes(format.name)).map((format) => format.name).join(',');
  const key = JSON.stringify([lang.patterns, lang.notPatterns, [...lang.except], lang.formats, lang.minLength, lang.maxLength, says, named]);
  let found = detectedDates.get(key);
  if (found === undefined) {
    found = detectDates(accepts, hintText) ?? null;
    if (detectedDates.size > 2000) detectedDates.clear();
    detectedDates.set(key, found);
  }
  return found ?? undefined;
}

function langAccepts(lang: StrLang, set: StrSet): (text: string) => boolean {
  void lang;
  return (text) => set.has(text);
}

/**
 * Build the generator for one string alternative. Throws `UnsupportedPatternError` /
 * `PatternSyntaxError` (from the text module) when a pattern cannot be modelled.
 */
export function planText(set: StrSet, hints: TextHints): TextSampler {
  const lang: StrLang | undefined = set.langs[0];
  if (!lang) {
    const values = [...set.finite];
    return {
      kind: 'pool',
      describe: `one of ${values.length} listed strings`,
      size: values.length,
      draw: (rng) => values[rng.int(values.length)]!,
      at: (index) => values[index]!,
    };
  }
  const accepts = langAccepts(lang, set);
  const format = hints.format ?? lang.formats[0];
  const pattern = lang.patterns[0];

  // Dates: by declared format, or because the pattern accepts exactly one date layout.
  const detected = pattern !== undefined ? detectDatesCached(lang, accepts, hints.text) : undefined;
  if (format === 'date' || detected) {
    const layout = detected?.format ?? DATE_FORMATS[0]!;
    const allowed = detected?.set ?? NumSet.integerRange(dayNumber(FIRST_YEAR, 1, 1), dayNumber(LAST_YEAR, 12, 31));
    const window = defaultDateWindow(hints.text, allowed);
    const backing: NumberBacking = {
      kind: 'date',
      set: allowed,
      encode: (n) => {
        const [y, m, d] = dayToYmd(n);
        return layout.render(y, m, d);
      },
      decode: (text) => layout.parse(text),
    };
    return {
      kind: 'date',
      describe: `dates written ${layout.name}`,
      size: backing.set.size,
      draw: (rng) => backing.encode(window[0] + rng.int(window[1] - window[0] + 1)),
      backing,
    };
  }
  if (format === 'date-time' && pattern === undefined) {
    const window = defaultDateWindow(hints.text);
    return {
      kind: 'format',
      describe: 'ISO 8601 date-times',
      size: Infinity,
      draw: (rng) => {
        const [y, m, d] = dayToYmd(window[0] + rng.int(window[1] - window[0] + 1));
        return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}T${pad(rng.int(24), 2)}:${pad(rng.int(60), 2)}:${pad(rng.int(60), 2)}Z`;
      },
    };
  }

  if (pattern !== undefined) {
    const options: { minLength?: number; maxLength?: number } = {};
    if (lang.minLength > 0) options.minLength = lang.minLength;
    if (lang.maxLength !== Infinity) options.maxLength = lang.maxLength;
    // Where the pattern leaves the characters open (`.`, `[^,]`), letters and digits are used; other characters
    // only where the pattern asks for them.
    // Short strings first: a pattern such as `^.{0,2000}$` allows long text but does not ask for it.
    const attempt = (extra: { universe?: typeof ALPHANUMERIC; lengthCap?: number }): StringLanguage | undefined => {
      try {
        const compiled = compileLanguage(pattern, { ...options, ...extra });
        return compiled.size > 0 ? compiled : undefined;
      } catch {
        return undefined;
      }
    };
    const language = attempt({ universe: ALPHANUMERIC, lengthCap: 48 }) ?? attempt({ universe: ALPHANUMERIC }) ?? compileLanguage(pattern, options);
    if (language.size === 0) {
      throw new SchemaSimError('generation', `No string satisfies the pattern ${pattern} within the schema's length limits.`);
    }
    const numeric = numericBacking(language, accepts);
    if (numeric) {
      return {
        kind: 'numeric',
        describe: `numbers written as text (${numeric.set.toString()})`,
        size: numeric.set.size,
        draw: (rng) => language.sample(rng),
        backing: numeric,
      };
    }
    // Other constraints of the alternative (a second pattern, excluded strings) are met by redrawing.
    const simple = lang.patterns.length === 1 && lang.notPatterns.length === 0 && lang.except.size === 0 && set.langs.length === 1;
    return {
      kind: 'pattern',
      describe: `strings matching ${pattern}${language.exactSize ? ` (${language.size.toLocaleString('en-US')} possible)` : ''}`,
      size: language.size,
      draw: simple ? (rng) => language.sample(rng) : (rng) => redraw(() => language.sample(rng), accepts, pattern),
      at: (index) => language.at(index),
    };
  }

  const generator = format !== undefined ? FORMAT_GENERATORS[format] : undefined;
  if (generator) {
    // Where the schema caps the length below the usual example, a shorter spelling of the format is used.
    const compact = lang.maxLength !== Infinity ? COMPACT_FORMATS[format!] : undefined;
    const room = lang.maxLength;
    const fitted = compact
      ? (rng: Rng): string => {
          const text = generator(rng);
          return text.length <= room ? text : compact(rng, room);
        }
      : generator;
    return { kind: 'format', describe: `${format} strings`, size: Infinity, draw: (rng) => redraw(() => fitted(rng), accepts, format!) };
  }
  // Free text has at least one character, unless the schema allows only the empty string (maxLength 0).
  const minLength = Math.max(lang.minLength, Math.min(1, lang.maxLength));
  const maxLength = Math.max(minLength, Math.min(lang.maxLength, 40));
  return {
    kind: 'text',
    describe: 'free text (placeholder words)',
    size: Infinity,
    draw: (rng) => redraw(() => freeText(rng, minLength, maxLength), accepts, 'free text'),
    at: (index) => {
      const text = `text-${String(index + 1).padStart(Math.max(1, minLength - 5), '0')}`;
      return text.length > lang.maxLength ? String(index + 1) : text;
    },
  };
}

function redraw(draw: () => string, accepts: (text: string) => boolean, what: string): string {
  for (let attempt = 0; attempt < 200; attempt++) {
    const text = draw();
    if (accepts(text)) return text;
  }
  throw new SchemaSimError('generation', `Could not generate a string for ${what} that satisfies all of the schema's constraints.`);
}

/**
 * Is the language "integers written as text"? True when its strings use digits only, it is not
 * a fixed-width code, and the plain decimal spelling of some integers belongs to it.
 */
function numericBacking(language: StringLanguage, accepts: (text: string) => boolean): NumberBacking | undefined {
  const digitsOnly = language.alphabet.length > 0 && language.alphabet.every(([lo, hi]) => lo >= 0x30 && hi <= 0x39);
  if (!digitsOnly) return undefined;
  if (language.lengths.length < 2 && !accepts('7') && !accepts('1') && !accepts('0')) return undefined; // fixed-width code
  const LIMIT = 10_000;
  const matches: number[] = [];
  for (let n = 0; n < LIMIT; n++) if (accepts(String(n))) matches.push(n);
  if (matches.length < 2) return undefined;
  let set = NumSet.of(...matches);
  // Everything near the probe limit matched: the pattern does not bound the number.
  let openEnded = true;
  for (let n = LIMIT - 10; n < LIMIT; n++) if (!accepts(String(n))) openEnded = false;
  if (openEnded && accepts(String(LIMIT * 37 + 1))) set = set.union(NumSet.integerRange(LIMIT, Infinity));
  return {
    kind: 'number',
    set,
    encode: (n) => String(n),
    decode: (text) => (/^\d+$/.test(text) ? Number(text) : Number.NaN),
  };
}
