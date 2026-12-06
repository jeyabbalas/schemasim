// The documentation is part of the contract: a JSON example that does not work is a defect.
//
// Every ```json block in the documentation must parse and must be a specification (or a part of
// one) by the JSON Schema of the format. A block preceded by the comment
// <!-- check: <example> --> is, in addition, run through the specification check against that
// example's schema, and must come out without errors.
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { check, type SchemaDocument, type SimulationSpec } from '../../src/index.js';
import { loadSchemas } from '../../src/node/load.js';

const ROOT = resolve(__dirname, '../..');
const DOCUMENTS = ['README.md', 'docs/guide.md', 'docs/specification.md', ...readdirSync(join(ROOT, 'examples')).map((name) => `examples/${name}/README.md`)];
const EXAMPLES: Record<string, string> = {
  'smoking-survey': 'examples/smoking-survey/smoking-survey.schema.json',
  'cohort-followup': 'examples/cohort-followup/cohort-followup.schema.json',
  'juniper-ridge': 'examples/juniper-ridge/schemas',
};
const TOP_KEYS = new Set(['$schema', 'description', 'records', 'seed', 'decimals', 'root', 'variables', 'joint', 'correlations', 'latent', 'missing', 'kinds', 'order']);

interface Snippet {
  file: string;
  line: number;
  text: string;
  example?: string;
}

function snippets(file: string): Snippet[] {
  let source: string;
  try {
    source = readFileSync(join(ROOT, file), 'utf8');
  } catch {
    return [];
  }
  const lines = source.split('\n');
  const found: Snippet[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*```json\s*$/.test(lines[i]!)) continue;
    const start = i + 1;
    let end = start;
    while (end < lines.length && !/^\s*```\s*$/.test(lines[end]!)) end++;
    const marker = /<!--\s*check:\s*([a-z-]+)\s*-->/.exec(lines[i - 1] ?? '');
    const snippet: Snippet = { file, line: start + 1, text: lines.slice(start, end).join('\n') };
    if (marker) snippet.example = marker[1]!;
    found.push(snippet);
    i = end;
  }
  return found;
}

/** A block is a whole JSON value or the inside of an object ("key": …, "key": …). */
function parse(text: string): unknown {
  const trimmed = text.trim();
  return JSON.parse(trimmed.startsWith('{') || trimmed.startsWith('[') ? trimmed : `{${trimmed}}`);
}

/** A block holding top-level keys is a specification; anything else is the inside of "variables". */
function asSpec(value: unknown): SimulationSpec {
  const object = value as Record<string, unknown>;
  return Object.keys(object).every((key) => TOP_KEYS.has(key)) ? (object as SimulationSpec) : ({ variables: object } as SimulationSpec);
}

const all = DOCUMENTS.flatMap(snippets);

describe('JSON in the documentation', () => {
  it('finds the documents and their examples', () => {
    expect(all.length).toBeGreaterThanOrEqual(30);
    expect(all.filter((snippet) => snippet.example).length).toBeGreaterThanOrEqual(15);
  });

  // Blocks that sketch a shape with an ellipsis are not meant to be complete.
  const complete = all.filter((snippet) => !snippet.text.includes('…'));
  it.each(complete.map((snippet) => [`${snippet.file}:${snippet.line}`, snippet] as const))('%s parses', (_where, snippet) => {
    expect(() => parse(snippet.text)).not.toThrow();
  });

  const ajv = new Ajv2020({ strict: false, allErrors: true });
  const validate = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'schemas/spec.schema.json'), 'utf8')));
  it.each(complete.map((snippet) => [`${snippet.file}:${snippet.line}`, snippet] as const))('%s has the shape of a specification', (_where, snippet) => {
    validate(asSpec(parse(snippet.text)));
    expect((validate.errors ?? []).map((error) => `${error.instancePath} ${error.message}`)).toEqual([]);
  });

  const schemas = new Map<string, Promise<SchemaDocument[]>>();
  const schemasOf = (example: string): Promise<SchemaDocument[]> => {
    const path = EXAMPLES[example];
    if (!path) throw new Error(`Unknown example "${example}" in a check marker.`);
    if (!schemas.has(example)) schemas.set(example, loadSchemas(join(ROOT, path)));
    return schemas.get(example)!;
  };

  const checked = all.filter((snippet) => snippet.example);
  it.each(checked.map((snippet) => [`${snippet.file}:${snippet.line}`, snippet.example!, snippet] as const))('%s works against %s', async (_where, example, snippet) => {
    const report = check({ schemas: await schemasOf(example), spec: asSpec(parse(snippet.text)), records: 300, calibrationRecords: 1000 });
    const errors = report.issues.filter((issue) => issue.severity === 'error').map((issue) => `${issue.path}: ${issue.message}`);
    expect(errors).toEqual([]);
    expect(report.ok).toBe(true);
  });
});
