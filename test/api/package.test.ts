/**
 * The package as a whole: its version, the small helpers about formats, and the promise that
 * the main entry runs in a browser ("Nothing in the main entry touches the file system").
 */

import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as api from '../../src/index.js';
import * as nodeApi from '../../src/node.js';
import { FORMATS, LARGE_TABLE, SchemaSimError, fileExtension, formatFromPath, formatIssue, isFormat, mimeType, preferredFormat, version, type Format } from '../../src/index.js';
import { REPOSITORY } from './helpers.js';

const manifest = JSON.parse(readFileSync(join(REPOSITORY, 'package.json'), 'utf8')) as {
  version: string;
  dependencies?: Record<string, string>;
  exports: Record<string, unknown>;
};

describe('the version', () => {
  it('is the version of package.json', () => {
    expect(version).toBe(manifest.version);
    expect(version).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
    expect(nodeApi.version).toBe(version);
  });
});

describe('the format helpers', () => {
  it('list the six formats in the order they are documented', () => {
    expect([...FORMATS]).toEqual(['json', 'ndjson', 'csv', 'tsv', 'xlsx', 'parquet']);
  });

  it('isFormat() says whether a string names a supported format', () => {
    for (const format of FORMATS) expect(isFormat(format), format).toBe(true);
    for (const other of ['', 'txt', 'xls', 'xml', 'excel', 'feather', 'json ', 'toString', 'constructor', '__proto__']) expect(isFormat(other), JSON.stringify(other)).toBe(false);
  });

  it('fileExtension() gives the conventional extension with its dot, and formatFromPath() reads it back', () => {
    expect(fileExtension('parquet')).toBe('.parquet');
    expect(FORMATS.map(fileExtension)).toEqual(['.json', '.ndjson', '.csv', '.tsv', '.xlsx', '.parquet']);
    for (const format of FORMATS) {
      expect(formatFromPath(`table${fileExtension(format)}`), format).toBe(format);
      expect(formatFromPath(`/some/dir.with.dots/table.v2${fileExtension(format)}`), format).toBe(format);
      expect(formatFromPath(`C:\\data\\table${fileExtension(format)}`), format).toBe(format);
      // "(case-insensitive)"
      expect(formatFromPath(`TABLE${fileExtension(format).toUpperCase()}`), format).toBe(format);
    }
  });

  it('formatFromPath() gives undefined when the extension is missing or not one that is written', () => {
    for (const path of ['table', 'table.', 'table.txt', 'table.xls', 'table.json.gz', 'table.csv.bak', 'archive.tar', '/dir.csv/table', 'C:\\dir.json\\table', '', 'json', 'csv']) {
      expect(formatFromPath(path), JSON.stringify(path)).toBeUndefined();
    }
  });

  it('mimeType() gives the registered media type of each format', () => {
    expect(mimeType('json')).toBe('application/json');
    expect(mimeType('ndjson')).toBe('application/x-ndjson');
    expect(mimeType('csv')).toBe('text/csv');
    expect(mimeType('tsv')).toBe('text/tab-separated-values');
    expect(mimeType('xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(mimeType('parquet')).toBe('application/vnd.apache.parquet');
    expect(new Set(FORMATS.map(mimeType)).size).toBe(FORMATS.length);
  });

  it('preferredFormat() prefers Parquet from LARGE_TABLE records on, and JSON below', () => {
    // "From this many records on, a table counts as large: Parquet is preferred and JSON is discouraged."
    // README: "From 100,000 records on, the command line writes Parquet unless you name another format."
    expect(LARGE_TABLE).toBe(100_000);
    for (const records of [0, 1, 100, 99_999]) expect(preferredFormat(records), String(records)).toBe('json');
    for (const records of [100_000, 100_001, 20_000_000]) expect(preferredFormat(records), String(records)).toBe('parquet');
    const formats: readonly Format[] = FORMATS;
    expect(formats).toContain(preferredFormat(5));
  });
});

describe('SchemaSimError and formatIssue()', () => {
  it('is an Error with a stable code, a message and optional details', () => {
    const error = new SchemaSimError('usage', 'Something was called wrongly.', { hint: 'x' });
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(SchemaSimError);
    expect(error.name).toBe('SchemaSimError');
    expect(error.code).toBe('usage');
    expect(error.message).toBe('Something was called wrongly.');
    expect(error.details).toEqual({ hint: 'x' });
    expect(String(error)).toContain('Something was called wrongly.');
    expect(typeof error.stack).toBe('string');
    expect(new SchemaSimError('io', 'x').details).toBeUndefined();
  });

  it('formatIssue() writes the severity, the place, the message and the hint on one line', () => {
    const line = formatIssue({ severity: 'error', code: 'unknown-variable', path: 'variables.agee', message: 'No variable "agee".', hint: 'Did you mean "age"?' });
    expect(line.startsWith('error')).toBe(true);
    for (const part of ['variables.agee', 'No variable "agee".', 'Did you mean "age"?']) expect(line).toContain(part);
    expect(line).not.toMatch(/\n/);
    const bare = formatIssue({ severity: 'warning', code: 'schema', path: '', message: 'Something to know.' });
    expect(bare.startsWith('warning')).toBe(true);
    expect(bare).toContain('Something to know.');
    expect(bare).not.toMatch(/undefined|: :/);
  });
});

describe('the two entries', () => {
  const PROMISED = [
    // README, "As a library" and "Other exports".
    'createSimulator',
    'check',
    'renderReportText',
    'renderReportHtml',
    'describe',
    'renderDescriptionText',
    'specTemplate',
    'createTableWriter',
    'encodeTable',
    'SchemaSet',
    'SchemaSimError',
    // The rest of the documented surface.
    'simulate',
    'Simulator',
    'checkSimulator',
    'describeSimulator',
    'formatIssue',
    'preferredFormat',
    'LARGE_TABLE',
    'SPEC_SCHEMA_URL',
    'FORMATS',
    'MemorySink',
    'inferColumns',
    'isFormat',
    'formatFromPath',
    'fileExtension',
    'mimeType',
    'version',
    'readSchemaPackage',
    'looksLikeSchema',
    'looksLikeSpec',
    'withoutSharedFolders',
  ];
  const NODE_ONLY = ['loadSchemas', 'loadSchemaPackage', 'loadSpec', 'simulateToFile', 'simulateToParts', 'partPaths', 'createFileSink', 'runCli'];

  it('the main entry exports what the documentation names', () => {
    const exported = api as Record<string, unknown>;
    for (const name of PROMISED) expect(exported[name], name).toBeDefined();
    for (const name of Object.keys(exported)) expect(exported[name], name).toBeDefined();
    // Nothing that needs Node.js is offered by the main entry.
    for (const name of NODE_ONLY) expect(exported[name], name).toBeUndefined();
  });

  it('the Node.js entry is the main entry plus reading from and writing to disk', () => {
    const main = api as Record<string, unknown>;
    const node = nodeApi as Record<string, unknown>;
    for (const name of Object.keys(main)) expect(node[name], name).toBe(main[name]);
    for (const name of NODE_ONLY) expect(typeof node[name], name).toBe('function');
    expect(Object.keys(node).sort()).toEqual([...Object.keys(main), ...NODE_ONLY].sort());
  });
});

// ---------------------------------------------------------------------------------------------
// The import graph of the sources
// ---------------------------------------------------------------------------------------------

/** Source text without comments, so that an import in an example does not count. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

const CLAUSE = String.raw`[^;'"\`]*?`;
const IMPORTS = new RegExp(
  [
    String.raw`\b(?:import|export)\s+(type\s+)?${CLAUSE}\bfrom\s*(['"])([^'"\n]+)\2`, // import … from '…', export … from '…'
    String.raw`\bimport\s*(['"])([^'"\n]+)\4`, // import '…'
    String.raw`\bimport\s*\(\s*(['"\`])([^'"\`\n]+)\6\s*\)`, // import('…')
    String.raw`\brequire\s*\(\s*(['"\`])([^'"\`\n]+)\8\s*\)`, // require('…')
  ].join('|'),
  'g',
);

/** What a module imports at run time: type-only imports are erased by the compiler. */
function importsOf(file: string): string[] {
  const out: string[] = [];
  for (const match of withoutComments(readFileSync(file, 'utf8')).matchAll(IMPORTS)) {
    if (match[3] !== undefined) {
      if (match[1] === undefined) out.push(match[3]);
    } else out.push((match[5] ?? match[7] ?? match[9])!);
  }
  return out;
}

/** The source file a relative specifier stands for (`./x.js` is written for `./x.ts`). */
function sourceOf(from: string, specifier: string): string | undefined {
  const target = resolve(dirname(from), specifier);
  const candidates = [target, target.replace(/\.js$/, '.ts'), target.replace(/\.js$/, '.tsx'), `${target}.ts`, join(target, 'index.ts')];
  return candidates.find((candidate) => existsSync(candidate) && /\.(ts|tsx|json)$/.test(candidate));
}

interface Graph {
  /** Every source file reachable from the entry, relative to the repository. */
  files: string[];
  /** Imports that are not files of the package, each with the file that makes it. */
  outside: Array<{ specifier: string; file: string }>;
  unresolved: Array<{ specifier: string; file: string }>;
}

function graphFrom(entry: string): Graph {
  const seen = new Set<string>();
  const graph: Graph = { files: [], outside: [], unresolved: [] };
  const queue = [join(REPOSITORY, entry)];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const name = relative(REPOSITORY, file).split('\\').join('/');
    graph.files.push(name);
    if (file.endsWith('.json')) continue;
    for (const specifier of importsOf(file)) {
      if (specifier.startsWith('.')) {
        const source = sourceOf(file, specifier);
        if (source) queue.push(source);
        else graph.unresolved.push({ specifier, file: name });
      } else graph.outside.push({ specifier, file: name });
    }
  }
  graph.files.sort();
  return graph;
}

/** `fflate` for `fflate/browser`, `@scope/name` for `@scope/name/deep`. */
function packageOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
}

const isBuiltin = (specifier: string): boolean => specifier.startsWith('node:') || builtinModules.includes(specifier) || builtinModules.includes(packageOf(specifier));

describe('the import graph of the sources', () => {
  const main = graphFrom('src/index.ts');
  const node = graphFrom('src/node.ts');

  it('is walked completely (the walk itself is sound)', () => {
    expect(main.unresolved).toEqual([]);
    expect(node.unresolved).toEqual([]);
    expect(main.files).toContain('src/simulate.ts');
    expect(main.files).toContain('src/check/html.ts');
    expect(main.files.length).toBeGreaterThan(20);
    // The walk does find Node.js built-ins where they are used.
    expect(node.outside.some((item) => isBuiltin(item.specifier))).toBe(true);
    expect(node.files).toContain('src/node/files.ts');
    for (const file of main.files) expect(node.files, file).toContain(file);
  });

  it('never reaches a Node.js built-in from the main entry', () => {
    expect(main.outside.filter((item) => isBuiltin(item.specifier))).toEqual([]);
    expect(main.files.filter((file) => file.startsWith('src/node/') || file === 'src/io/node.ts' || file === 'src/cli.ts' || file === 'src/worker.ts')).toEqual([]);
  });

  it('reaches only the declared runtime dependencies from either entry', () => {
    const declared = Object.keys(manifest.dependencies ?? {});
    const used = (graph: Graph): string[] => [...new Set(graph.outside.filter((item) => !isBuiltin(item.specifier)).map((item) => packageOf(item.specifier)))].sort();
    for (const name of used(main)) expect(declared, name).toContain(name);
    for (const name of used(node)) expect(declared, name).toContain(name);
  });

  it('uses no Node.js global in the modules of the main entry', () => {
    // A browser has no process, Buffer or __dirname. (require() is covered with the imports above.)
    const offenders: string[] = [];
    for (const file of main.files) {
      if (file.endsWith('.json')) continue;
      const code = withoutComments(readFileSync(join(REPOSITORY, file), 'utf8'))
        .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''")
        .replace(/`(?:[^`\\]|\\.)*`/g, '``');
      for (const match of code.matchAll(/(?<![.\w$])(process|Buffer|__dirname|__filename|setImmediate)\b(?!\s*:)/g)) {
        const line = code.slice(0, match.index).split('\n').length;
        const text = code.split('\n')[line - 1]!;
        // A guarded look ("typeof process !== 'undefined'") is how portable code asks.
        if (new RegExp(String.raw`typeof\s+${match[1]}\b`).test(text)) continue;
        offenders.push(`${file}:${line}: ${text.trim().slice(0, 120)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the package manifest offers the entries the documentation imports from', () => {
    for (const entry of ['.', './node', './browser', './spec.schema.json']) expect(manifest.exports[entry], entry).toBeDefined();
    expect(existsSync(join(REPOSITORY, 'schemas', 'spec.schema.json'))).toBe(true);
  });
});
