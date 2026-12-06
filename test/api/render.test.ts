/**
 * The renderers of the check report.
 *
 * `renderReportText`: "Render a check report for the terminal", with `all` to "show every
 * variable, not only those the specification mentions or that raised a remark".
 *
 * `renderReportHtml`: "one self-contained HTML document: no external scripts, styles, fonts or
 * images, so it can be saved, mailed, or shown in a frame". A page that is mailed around is
 * built from schemas and specifications written by others, so every text in it must be
 * escaped. That is checked here with a tokenizer of our own rather than with the renderer's
 * idea of escaping.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { check, renderReportHtml, renderReportText, type CheckReport, type SchemaDocument, type SimulationSpec } from '../../src/index.js';
import { COHORT_SCHEMA, COHORT_SPEC, documents, juniperSchemas, juniperSpec } from './helpers.js';

// ---------------------------------------------------------------------------------------------
// A small HTML tokenizer
// ---------------------------------------------------------------------------------------------

interface Tag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attributes: Map<string, string>;
}

interface Page {
  tags: Tag[];
  /** The text of the page outside tags, scripts and styles, still escaped. */
  text: string;
  scripts: string[];
  styles: string[];
  /** The text of every element of the given name, unescaped. */
  textOf(name: string): string[];
}

const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/y;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const VOID = new Set(['meta', 'br', 'hr', 'input', 'img', 'link', 'wbr', 'col', 'source', 'base', 'area', 'embed', 'track']);

function unescape(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&');
}

/** The escaping an HTML text or attribute needs, written independently of the renderer. */
function escaped(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Split a document into tags and text the way a browser does for well-formed markup. A "<"
 * that does not open a tag is an error: in a page whose texts are escaped there is none.
 */
function tokenize(html: string): Page {
  const tags: Tag[] = [];
  const scripts: string[] = [];
  const styles: string[] = [];
  const pieces: Array<{ tag?: Tag; text?: string }> = [];
  let text = '';
  let at = 0;
  const open: string[] = [];
  while (at < html.length) {
    const lt = html.indexOf('<', at);
    if (lt < 0) {
      text += html.slice(at);
      pieces.push({ text: html.slice(at) });
      break;
    }
    if (lt > at) {
      text += html.slice(at, lt);
      pieces.push({ text: html.slice(at, lt) });
    }
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end < 0) throw new Error('a comment that does not end');
      at = end + 3;
      continue;
    }
    if (/^<!doctype html>/i.test(html.slice(lt, lt + 15))) {
      at = lt + 15;
      continue;
    }
    TAG.lastIndex = lt;
    const match = TAG.exec(html);
    if (!match) throw new Error(`a "<" that does not open a tag at offset ${lt}: ${JSON.stringify(html.slice(lt, lt + 80))}`);
    const tag: Tag = { name: match[2]!.toLowerCase(), closing: match[1] === '/', selfClosing: match[4] === '/', attributes: new Map() };
    for (const attribute of match[3]!.matchAll(ATTRIBUTE)) tag.attributes.set(attribute[1]!.toLowerCase(), attribute[2] ?? attribute[3] ?? attribute[4] ?? '');
    tags.push(tag);
    pieces.push({ tag });
    at = lt + match[0].length;
    if (tag.closing) {
      const expected = open.pop();
      if (expected !== tag.name) throw new Error(`</${tag.name}> closes <${expected ?? 'nothing'}> at offset ${lt}`);
    } else if (!tag.selfClosing && !VOID.has(tag.name)) {
      open.push(tag.name);
      if (tag.name === 'script' || tag.name === 'style') {
        // Raw text: everything up to the closing tag, whatever it holds.
        const end = html.toLowerCase().indexOf(`</${tag.name}`, at);
        if (end < 0) throw new Error(`<${tag.name}> is not closed`);
        (tag.name === 'script' ? scripts : styles).push(html.slice(at, end));
        at = end;
      }
    }
  }
  if (open.length > 0) throw new Error(`not closed: ${open.join(', ')}`);
  return {
    tags,
    text,
    scripts,
    styles,
    textOf(name) {
      const out: string[] = [];
      let depth = 0;
      let current = '';
      for (const piece of pieces) {
        if (piece.tag?.name === name) {
          if (piece.tag.closing) {
            if (--depth === 0) out.push(unescape(current));
          } else if (depth++ === 0) current = '';
        } else if (depth > 0 && piece.text !== undefined) current += piece.text;
      }
      return out;
    },
  };
}

/** Attributes through which a page loads or sends something. */
const LOADING = ['src', 'href', 'xlink:href', 'srcset', 'action', 'formaction', 'data', 'poster', 'background', 'ping', 'manifest'];

/** The promises of a self-contained page that runs nothing it was not written with. */
function expectSelfContained(html: string): Page {
  expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
  expect(html.trimEnd().endsWith('</html>')).toBe(true);
  const page = tokenize(html);
  const names = page.tags.filter((tag) => !tag.closing).map((tag) => tag.name);
  for (const required of ['html', 'head', 'body']) expect(names.filter((name) => name === required), required).toHaveLength(1);
  // The title of the document is the one in the head (drawings carry titles of their own, as tooltips).
  const firstTitle = page.tags.findIndex((tag) => tag.name === 'title');
  expect(firstTitle).toBeGreaterThan(page.tags.findIndex((tag) => tag.name === 'head'));
  expect(firstTitle).toBeLessThan(page.tags.findIndex((tag) => tag.name === 'head' && tag.closing));
  expect(page.tags.find((tag) => tag.name === 'meta' && tag.attributes.has('charset'))?.attributes.get('charset')?.toLowerCase()).toBe('utf-8');
  expect(page.textOf('title')[0]!.trim().length).toBeGreaterThan(0);
  // Nothing is fetched: no element that loads, and no address in an attribute that would.
  for (const forbidden of ['link', 'img', 'iframe', 'frame', 'object', 'embed', 'base', 'audio', 'video', 'source', 'form', 'image', 'use', 'feimage']) expect(names, forbidden).not.toContain(forbidden);
  for (const tag of page.tags) {
    for (const [attribute, value] of tag.attributes) {
      expect(attribute.startsWith('on'), `<${tag.name} ${attribute}>`).toBe(false);
      if (LOADING.includes(attribute)) expect(value, `<${tag.name} ${attribute}="${value}">`).toMatch(/^#/);
      expect(/^\s*(javascript|vbscript|data):/i.test(value), `<${tag.name} ${attribute}="${value.slice(0, 40)}">`).toBe(false);
      if (attribute === 'style') expect(/url\s*\(|@import|expression\s*\(/i.test(value), `<${tag.name} style="${value}">`).toBe(false);
    }
    if (tag.name === 'meta') expect(tag.attributes.has('http-equiv')).toBe(false);
  }
  // One inline script and inline styles, neither reaching out.
  const scriptTags = page.tags.filter((tag) => tag.name === 'script' && !tag.closing);
  expect(scriptTags.length).toBeLessThanOrEqual(1);
  for (const tag of scriptTags) expect([...tag.attributes.keys()]).toEqual([]);
  for (const script of page.scripts) expect(script).not.toMatch(/https?:\/\/(?!www\.w3\.org\/)|\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|\bimport\s*\(|importScripts|document\.write|\beval\s*\(|innerHTML|outerHTML|insertAdjacentHTML|\.src\s*=|location\s*[.=]/);
  for (const style of page.styles) {
    expect(style).not.toMatch(/@import/i);
    expect(style).not.toMatch(/url\s*\(\s*['"]?(?!data:|#)/i);
    expect(style).not.toMatch(/https?:\/\//i);
  }
  return page;
}

/** The paths of the variable cards of a page, in order: each card is headed by its path. */
function cards(page: Page): string[] {
  return page.textOf('h3');
}

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

function mentionedBy(spec: SimulationSpec): Set<string> {
  const mentioned = new Set([...Object.keys(spec.variables ?? {}), ...Object.keys(spec.missing?.variables ?? {})]);
  for (const block of spec.correlations ?? []) {
    for (const [a, b] of block.pairs ?? []) mentioned.add(a).add(b);
    for (const name of block.variables ?? []) mentioned.add(name);
  }
  for (const block of spec.joint ?? []) for (const name of block.variables ?? []) mentioned.add(name);
  return mentioned;
}

const XSS = ['<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', '</script>'] as const;
const HOSTILE = XSS.join(' ');
const NAMED_LIKE_A_TAG = '<script>alert(1)</script>';
const NAMED_LIKE_AN_ATTRIBUTE = `name ${XSS[1]}`;

/** Every text a schema can carry into the report holds the three payloads. */
const HOSTILE_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://example.org/schemasim-api/hostile.schema.json',
  title: `Table ${HOSTILE}`,
  description: `Description ${HOSTILE}`,
  type: 'array',
  items: {
    type: 'object',
    properties: {
      key: { title: `Key ${HOSTILE}`, type: 'integer', minimum: 1, maximum: 99999, 'x-role': 'primary key' },
      choice: {
        title: `Choice ${HOSTILE}`,
        description: `About ${HOSTILE}`,
        oneOf: [
          { const: 1, title: `One ${XSS[0]}` },
          { const: 2, title: `Two ${XSS[1]}` },
          { const: 3, title: `Three ${XSS[2]}` },
          { const: -9, title: `Missing ${HOSTILE}`, 'x-value-kind': 'sentinel' },
        ],
      },
      codes: { title: 'Codes that are markup themselves', enum: [...XSS, 'plain'] },
      amount: { title: `Amount ${HOSTILE}`, type: 'number', minimum: 0, maximum: 10, 'x-unit': `unit ${HOSTILE}` },
      free: { title: 'Free text', type: 'string', maxLength: 60 },
      [NAMED_LIKE_AN_ATTRIBUTE]: { title: 'A property named like an attribute break-out', type: 'boolean' },
      [NAMED_LIKE_A_TAG]: { title: 'A property named like a tag', enum: ['x', 'y'] },
      entries: {
        title: `Entries ${HOSTILE}`,
        type: 'array',
        maxItems: 2,
        items: { type: 'object', properties: { [`field ${XSS[2]}`]: { title: `Field ${HOSTILE}`, enum: [XSS[0], 'ok'] } }, required: [`field ${XSS[2]}`], additionalProperties: false },
      },
    },
    required: ['key', 'choice', 'codes', 'amount', 'free', NAMED_LIKE_AN_ATTRIBUTE, NAMED_LIKE_A_TAG, 'entries'],
    additionalProperties: false,
    allOf: [{ $comment: `Rule ${HOSTILE}`, if: { properties: { choice: { const: 1 } }, required: ['choice'] }, then: { properties: { amount: { maximum: 5 } } } }],
  },
} as const;

const HOSTILE_SPEC: SimulationSpec = {
  description: `Specification ${HOSTILE}`,
  variables: {
    choice: { probabilities: { '1': 0.3, '2': 0.3, '-9': 0.1 }, note: HOSTILE },
    codes: { probabilities: { [XSS[0]]: 0.4, [XSS[1]]: 0.3, [XSS[2]]: 0.2 } },
    free: { values: [...XSS, 'harmless'] },
    amount: { mean: 5, sd: 2 },
  },
};

/** The same, with mistakes whose messages quote the payloads back. */
const HOSTILE_FAULTY_SPEC = {
  description: `Specification ${HOSTILE}`,
  [XSS[1]]: 1,
  variables: {
    [`nope ${XSS[0]}`]: { mean: 1, sd: 1 },
    choice: { probabilities: { [XSS[1]]: 0.5, [XSS[2]]: 0.2 } },
    amount: { formula: `${XSS[0]} + 1` },
    free: { dist: XSS[1] },
  },
} as unknown as SimulationSpec;

const hostileSchemas = (): SchemaDocument[] => documents(HOSTILE_SCHEMA, `hostile ${XSS[1]}.schema.json`);

/** Everything a hostile text could do if it reached the page unescaped. */
function expectInert(html: string): Page {
  // The tokenizer throws on a "<" that is not markup of the page, and on unbalanced markup.
  const page = expectSelfContained(html);
  // The payloads are shown as text…
  expect(page.text).toContain(escaped(XSS[0]));
  expect(unescape(page.text)).toContain(XSS[1]);
  // …and none of them made it into the markup.
  for (const payload of XSS) expect(html.split(payload).length - 1, payload).toBe(payload === '</script>' ? 1 : 0);
  expect(html).not.toContain('<img');
  expect(html.toLowerCase().split('<script').length - 1).toBe(1);
  expect(html.toLowerCase().split('</script').length - 1).toBe(1);
  expect(page.tags.some((tag) => tag.name === 'img' || tag.attributes.has('onerror') || tag.attributes.has('src'))).toBe(false);
  // Nothing from the schema or the specification inside the script or the styles.
  for (const raw of [...page.scripts, ...page.styles]) {
    expect(raw).not.toContain('alert(1)');
    expect(raw).not.toContain('onerror');
    expect(raw).not.toContain('Table ');
  }
  return page;
}

// ---------------------------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------------------------

describe('renderReportText', () => {
  let report: CheckReport;
  let text: string;
  const spec = juniperSpec();

  beforeAll(() => {
    report = check({ schemas: juniperSchemas(), spec, planned: 5000 });
    text = renderReportText(report);
  });

  const headed = (rendered: string, path: string): boolean => rendered.split('\n').some((line) => line.startsWith(`${path}  `));

  it('starts with the titles and the figures of the pilot', () => {
    const lines = text.split('\n');
    expect(lines[0]).toContain('Juniper Ridge');
    expect(text).toContain(spec.description!);
    expect(text).toContain('2000 records');
    expect(text).toContain('seed 2024');
    expect(text).toContain('0 errors, 0 warnings');
    expect(text).toMatch(/5,000 records/);
  });

  it('mentions every variable the specification mentions', () => {
    const missing = [...mentionedBy(spec)].filter((path) => !headed(text, path));
    expect(missing).toEqual([]);
  });

  it('leaves out the variables it has nothing to say about, unless asked for all', () => {
    const mentioned = mentionedBy(spec);
    const quiet = report.variables.filter((variable) => !mentioned.has(variable.path) && variable.flags.length === 0 && variable.how === 'schema').map((variable) => variable.path);
    expect(quiet.length).toBeGreaterThan(20);
    expect(quiet.filter((path) => headed(text, path))).toEqual([]);
    const all = renderReportText(report, { all: true });
    expect(report.variables.map((variable) => variable.path).filter((path) => !headed(all, path))).toEqual([]);
    expect(all.length).toBeGreaterThan(text.length);
  });

  it('puts what was asked next to what was simulated', () => {
    // Levels with their probabilities, numbers with their means, and the correlations.
    expect(text).toMatch(/asked 45(\.0)?%/);
    expect(text).toMatch(/asked 55(\.0)?%/);
    for (const item of report.correlations) {
      expect(text).toContain(`${item.a} ~ ${item.b}`);
      expect(text).toContain(item.simulated.toFixed(3));
    }
    expect(text).toMatch(/Rules: 45\b/);
  });

  it('ends with the verdict', () => {
    expect(text.split('\n').at(-1)).toMatch(/^OK\b/);
    const failing = check({ schemas: juniperSchemas(), spec: { variables: { nope: { mean: 1, sd: 1 }, sex_at_birth: { probabilities: { Other: 1 } } } }, records: 50 });
    expect(failing.ok).toBe(false);
    const rendered = renderReportText(failing);
    expect(rendered.split('\n').at(-1)).toMatch(/^NOT OK\b/);
    for (const issue of failing.issues) expect(rendered).toContain(issue.message.split('\n')[0]!);
    expect(rendered).toMatch(/2 errors/);
    expect(rendered).toContain('variables.nope');
  });

  it('renders a report without a pilot: a schema that cannot be read', () => {
    const failing = check({ schemas: [{ uri: 'a.json', schema: { type: 'string' } }] });
    const rendered = renderReportText(failing);
    expect(rendered).toContain(failing.issues[0]!.message.split('\n')[0]!);
    expect(rendered.split('\n').at(-1)).toMatch(/^NOT OK\b/);
    expect(rendered).not.toMatch(/undefined|NaN|\[object/);
  });

  it('draws bars no wider than asked', () => {
    const longest = (rendered: string): number => Math.max(...[...rendered.matchAll(/█+/g)].map((match) => match[0].length));
    expect(longest(text)).toBeLessThanOrEqual(24);
    expect(longest(text)).toBeGreaterThan(10);
    expect(longest(renderReportText(report, { barWidth: 10 }))).toBeLessThanOrEqual(10);
    expect(longest(renderReportText(report, { barWidth: 40 }))).toBeGreaterThan(24);
  });

  it('is plain text: no markup, no escape sequences, nothing left unformatted', () => {
    const all = renderReportText(report, { all: true });
    // eslint-disable-next-line no-control-regex
    expect(all).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f]/);
    expect(all).not.toMatch(/undefined|NaN|\[object Object\]|Infinity/);
    expect(all).not.toMatch(/<\/?[a-z]+>/);
  });

  it('renders the same from a report read back from JSON, as "check --json" writes it', () => {
    const copy = JSON.parse(JSON.stringify(report)) as CheckReport;
    expect(renderReportText(copy)).toBe(text);
    expect(renderReportText(copy, { all: true })).toBe(renderReportText(report, { all: true }));
  });
});

// ---------------------------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------------------------

describe('renderReportHtml', () => {
  let report: CheckReport;
  let html: string;
  let page: Page;
  const spec = juniperSpec();

  beforeAll(() => {
    report = check({ schemas: juniperSchemas(), spec, planned: 5000 });
    html = renderReportHtml(report);
    page = expectSelfContained(html);
  });

  it('is one complete, well-formed document that loads nothing', () => {
    expect(page.tags.length).toBeGreaterThan(1000);
    expect(page.tags.find((tag) => tag.name === 'html')?.attributes.get('lang')).toBe('en');
    expect(page.textOf('title')[0]).toContain('Juniper Ridge');
    expect(page.scripts).toHaveLength(1);
    expect(page.styles.length).toBeGreaterThanOrEqual(1);
  });

  it('has a card for every variable, headed by its path', () => {
    expect(cards(page)).toEqual(report.variables.map((variable) => variable.path));
    for (const variable of report.variables) expect(html, variable.path).toContain(escaped(variable.path));
  });

  it('shows the verdict, the titles, the figures of the pilot and every section of the report', () => {
    const text = unescape(page.text);
    expect(text).toContain('The specification can be simulated');
    expect(text).toContain(spec.description!);
    expect(text).toContain('seed 2024');
    expect(text).toContain('5,000 records');
    for (const item of report.correlations) expect(text).toContain(`${item.a} and ${item.b}`);
    for (const rule of report.rules) expect(text, rule.comment).toContain(rule.comment!.slice(0, 60));
    expect(text).toContain(report.order.join(' → '));
    for (const record of report.sample) expect(text).toContain(JSON.stringify(record));
    for (const variable of report.variables) {
      if (variable.title) expect(text, variable.path).toContain(variable.title);
      for (const line of variable.specified) expect(text, variable.path).toContain(line);
      for (const flag of variable.flags) expect(text, variable.path).toContain(flag.message);
    }
  });

  it('takes a title', () => {
    const titled = expectSelfContained(renderReportHtml(report, { title: 'Pilot of 5 December <draft> & "final"' }));
    expect(titled.textOf('title')[0]).toBe('Pilot of 5 December <draft> & "final"');
  });

  it('leaves out, with specifiedOnly, exactly the variables the specification does not mention', () => {
    const only = cards(expectSelfContained(renderReportHtml(report, { specifiedOnly: true })));
    const mentioned = mentionedBy(spec);
    const remarked = new Set(report.variables.filter((variable) => variable.flags.length > 0).map((variable) => variable.path));
    // Every variable named under "variables", "missing" or "correlations" keeps its card…
    expect([...mentioned].filter((path) => !only.includes(path))).toEqual([]);
    // …and a variable the specification says nothing about (and that raised no remark) has none.
    expect(only.filter((path) => !mentioned.has(path) && !remarked.has(path))).toEqual([]);
    expect(only.length).toBeLessThan(report.variables.length);
  });

  it('renders the same from a report read back from JSON, as "check --json" writes it', () => {
    expect(renderReportHtml(JSON.parse(JSON.stringify(report)) as CheckReport)).toBe(html);
  });

  it('renders a small report with every kind of entry, and with specifiedOnly', () => {
    const cohort = check({ schemas: documents(COHORT_SCHEMA), spec: COHORT_SPEC, records: 400 });
    const whole = expectSelfContained(renderReportHtml(cohort));
    expect(cards(whole)).toEqual(cohort.variables.map((variable) => variable.path));
    const only = cards(expectSelfContained(renderReportHtml(cohort, { specifiedOnly: true })));
    // The specification has an entry for ten variables; the identifier and the visit number are not among them.
    expect(only).toEqual(cohort.variables.map((variable) => variable.path).filter((path) => mentionedBy(COHORT_SPEC).has(path)));
  });

  it('renders a report with nothing specified', () => {
    const plain = check({ schemas: documents(COHORT_SCHEMA), records: 100 });
    const rendered = expectSelfContained(renderReportHtml(plain));
    expect(cards(rendered)).toEqual(plain.variables.map((variable) => variable.path));
    expect(cards(expectSelfContained(renderReportHtml(plain, { specifiedOnly: true })))).toEqual([]);
  });

  it('renders a failing report: the errors of the specification', () => {
    const failing = check({ schemas: juniperSchemas(), spec: { variables: { nope: { mean: 1, sd: 1 }, sex_at_birth: { probabilities: { Other: 1 } } } }, records: 50 });
    expect(failing.ok).toBe(false);
    const rendered = expectSelfContained(renderReportHtml(failing));
    const text = unescape(rendered.text);
    expect(text).toContain('cannot be simulated');
    expect(text).not.toContain('The specification can be simulated');
    for (const issue of failing.issues) {
      expect(text).toContain(issue.message.split('\n')[0]!);
      if (issue.path) expect(text).toContain(issue.path);
      if (issue.hint) expect(text).toContain(issue.hint);
    }
    expect(text).not.toMatch(/undefined|NaN/);
  });

  it('renders a failing report without a pilot: a schema that cannot be read', () => {
    const failing = check({ schemas: [{ uri: 'a.json', schema: { type: 'array', items: { $ref: 'missing.json' } } }] });
    expect(failing.ok).toBe(false);
    expect(failing.generation).toBeUndefined();
    const rendered = expectSelfContained(renderReportHtml(failing, { specifiedOnly: true }));
    const text = unescape(rendered.text);
    expect(text).toContain('cannot be simulated');
    expect(text).toContain(failing.issues[0]!.message.split('\n')[0]!);
    expect(cards(rendered)).toEqual([]);
    expect(text).not.toMatch(/undefined|NaN/);
  });

  it('renders a pilot of no records', () => {
    const empty = check({ schemas: documents(COHORT_SCHEMA), spec: COHORT_SPEC, records: 0 });
    const text = unescape(expectSelfContained(renderReportHtml(empty)).text);
    expect(text).not.toMatch(/undefined|NaN|Infinity/);
    expect(renderReportText(empty)).not.toMatch(/undefined|NaN|Infinity/);
  });
});

describe('renderReportHtml with hostile text in the schema and the specification', () => {
  it('escapes titles, labels, descriptions, units, codes, values, property names, rule comments and the description of the specification', () => {
    const report = check({ schemas: hostileSchemas(), spec: HOSTILE_SPEC, records: 300, seed: 1 });
    expect(report.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    // The fixture does carry the payloads into every part of the report.
    expect(report.title).toContain(XSS[0]);
    expect(report.specDescription).toContain(XSS[1]);
    expect(report.variables.map((variable) => variable.path).join(' ')).toContain('onerror');
    expect(JSON.stringify(report.sample)).toContain('alert(1)');
    expect(report.rules[0]!.comment).toContain(XSS[2]);
    for (const options of [{}, { specifiedOnly: true }, { title: HOSTILE }]) {
      const page = expectInert(renderReportHtml(report, options));
      const text = unescape(page.text);
      expect(text).toContain(`Specification ${HOSTILE}`);
      expect(text).toContain(`Choice ${HOSTILE}`);
      expect(text).toContain(`Missing ${HOSTILE}`);
      expect(text).toContain(`Rule ${HOSTILE}`);
      expect(page.textOf('title')[0]).toContain(XSS[0]);
    }
    // Every card is there, under its own name, however that name is spelt.
    const page = expectInert(renderReportHtml(report));
    expect(cards(page)).toEqual(report.variables.map((variable) => variable.path));
    // Tooltips and search keys live in attributes: the payloads are in there, as text.
    const attributeText = page.tags.flatMap((tag) => [...tag.attributes.values()]).map(unescape).join('\n');
    expect(attributeText).toContain(XSS[1]);
    expect(attributeText).toContain(XSS[0]);
  });

  it('escapes the messages of a failing report, which quote the specification back', () => {
    const report = check({ schemas: hostileSchemas(), spec: HOSTILE_FAULTY_SPEC, records: 50 });
    expect(report.ok).toBe(false);
    const messages = report.issues.map((issue) => `${issue.path} ${issue.message} ${issue.hint ?? ''}`).join('\n');
    for (const payload of XSS) expect(messages).toContain(payload);
    const page = expectInert(renderReportHtml(report));
    const text = unescape(page.text);
    for (const issue of report.issues) expect(text).toContain(issue.message.split('\n')[0]!);
  });

  it('escapes the name of the schema file in a report that has nothing else', () => {
    const report = check({ schemas: [{ uri: `${XSS[0]} ${XSS[1]}.json`, schema: { title: HOSTILE, type: 'array', items: { $ref: `${XSS[1]}${XSS[0]}.json` } } }] });
    expect(report.ok).toBe(false);
    expect(report.issues[0]!.message).toContain('<script>');
    const html = renderReportHtml(report, { title: HOSTILE });
    const page = expectSelfContained(html);
    expect(html.toLowerCase().split('<script').length - 1).toBe(1);
    expect(html).not.toContain('<img');
    expect(unescape(page.text)).toContain(report.issues[0]!.message.split('\n')[0]!);
  });

  it('keeps the text report to one line per title, whatever the titles hold', () => {
    const report = check({ schemas: hostileSchemas(), spec: HOSTILE_SPEC, records: 100, seed: 1 });
    const text = renderReportText(report);
    expect(text).toContain(`Specification ${HOSTILE}`);
    expect(text.split('\n').at(-1)).toMatch(/^OK\b/);
  });
});
