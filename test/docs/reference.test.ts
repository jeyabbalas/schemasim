// The reference pages name functions, options and commands. Each name must exist: an import
// that is not exported, or an option the command line does not know, is a defect of the page.
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as main from '../../src/index.js';
import * as node from '../../src/node.js';
import { runCli } from '../../src/node.js';

const ROOT = resolve(__dirname, '../..');
const PAGES = ['README.md', ...readdirSync(join(ROOT, 'docs')).map((name) => `docs/${name}`), 'examples/README.md', ...readdirSync(join(ROOT, 'examples')).map((name) => `examples/${name}/README.md`), 'site/index.html'];
const read = (file: string): string => {
  try {
    return readFileSync(join(ROOT, file), 'utf8');
  } catch {
    return '';
  }
};

const COMMANDS = ['simulate', 'check', 'init', 'describe'] as const;

async function help(command?: string): Promise<string> {
  let out = '';
  const streams = { stdout: { write: (text: string) => ((out += text), true) }, stderr: { write: (text: string) => ((out += text), true) } };
  const status = await runCli(command ? [command, '--help'] : ['--help'], streams as never);
  expect(status).toBe(0);
  return out;
}

/** The long options a help text declares: `--records`, `--no-validate`, … */
function declared(text: string): Set<string> {
  return new Set([...text.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map((match) => match[0]));
}

describe('imports shown in the documentation', () => {
  const found: Array<{ file: string; from: string; name: string }> = [];
  for (const file of PAGES) {
    for (const match of read(file).matchAll(/import\s*\{([^}]+)\}\s*from\s*'(schemasim(?:\/node|\/browser)?|https:\/\/jeyabbalas\.github\.io\/schemasim\/schemasim\.browser\.js|https:\/\/cdn\.jsdelivr\.net\/npm\/schemasim@[^/']+\/dist\/schemasim\.browser\.js)'/g)) {
      for (const part of match[1]!.split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0]!.replace(/^type\s+/, '');
        if (name) found.push({ file, from: match[2]!, name });
      }
    }
  }

  it('finds them', () => {
    expect(found.length).toBeGreaterThanOrEqual(20);
  });

  it.each(found.map((entry) => [`${entry.name} from '${entry.from}' (${entry.file})`, entry] as const))('%s is exported', (_label, entry) => {
    const exports: Record<string, unknown> = entry.from === 'schemasim/node' ? node : main;
    expect(exports[entry.name], `${entry.name} is not exported from ${entry.from}`).toBeDefined();
  });

  it('names only functions that the API reference can back: every function it mentions in code style is exported', () => {
    const page = read('docs/api.md');
    const missing: string[] = [];
    for (const match of page.matchAll(/`([a-z][A-Za-z]+)\(/g)) {
      const name = match[1]!;
      // Methods of a simulator, a writer or a sink, and callbacks, are not exports.
      if (['records', 'record', 'batches', 'encode', 'write', 'columns', 'isValid', 'explain', 'close', 'discard', 'onProgress', 'bytes'].includes(name)) continue;
      if (!(name in node)) missing.push(name);
    }
    expect(missing).toEqual([]);
  });
});

describe('the release the documentation points to', () => {
  const manifest = JSON.parse(read('package.json')) as { version: string; exports: Record<string, unknown> };
  const pinned = PAGES.flatMap((file) => [...read(file).matchAll(/(?:cdn\.jsdelivr\.net|unpkg\.com)\/npm\/schemasim@([^/\s'"`<)]+)(\/[^\s'"`<)]*)?/g)].map((match) => ({ file, version: match[1]!, path: match[2] ?? '' })));

  it('is named', () => {
    expect(pinned.length).toBeGreaterThanOrEqual(3);
  });

  it.each(pinned.map((entry) => [`${entry.file}: schemasim@${entry.version}${entry.path}`, entry] as const))('%s is the version in package.json, and a file the package holds', (_label, entry) => {
    expect(entry.version).toBe(manifest.version);
    if (entry.path) expect(Object.values(manifest.exports).map((target) => (typeof target === 'string' ? target : (target as { default: string }).default).replace(/^\./, ''))).toContain(entry.path);
  });
});

describe('members of a simulator named in the API reference', () => {
  it('exist', () => {
    const simulator = main.createSimulator({ schemas: [{ uri: 't.json', schema: { type: 'array', items: { type: 'object', required: ['x'], properties: { x: { type: 'integer', minimum: 1, maximum: 6 } }, additionalProperties: false } } }] });
    for (const member of ['records', 'record', 'batches', 'encode', 'write', 'columns', 'isValid', 'explain'] as const) {
      expect(typeof simulator[member], member).toBe('function');
    }
    expect(Array.isArray(simulator.issues)).toBe(true);
    expect(simulator.defaultRecords).toBe(100);
    expect(simulator.records(3, 5)).toEqual([simulator.record(5), simulator.record(6), simulator.record(7)]);
    expect(main.preferredFormat(main.LARGE_TABLE - 1)).toBe('json');
    expect(main.preferredFormat(main.LARGE_TABLE + 1)).toBe('parquet');
  });

  it('gives a report with the fields the reference lists', () => {
    const report = main.check({ schemas: [{ uri: 't.json', schema: { type: 'array', items: { type: 'object', required: ['x'], properties: { x: { type: 'integer', minimum: 1, maximum: 6 } }, additionalProperties: false } } }], records: 50 });
    for (const field of ['ok', 'counts', 'issues', 'variables', 'rules', 'correlations', 'order', 'generation', 'sample']) {
      expect(report, field).toHaveProperty(field);
    }
    expect(Object.keys(report.counts).sort()).toEqual(['errors', 'specified', 'variables', 'warnings']);
    expect(JSON.parse(JSON.stringify(report)).variables).toHaveLength(report.variables.length);
  });
});

describe('command-line options in the documentation', async () => {
  const helps = Object.fromEntries(await Promise.all(COMMANDS.map(async (command) => [command, declared(await help(command))] as const)));
  const everything = new Set(COMMANDS.flatMap((command) => [...helps[command]!]));

  it('documents every option of every command in the API reference, and no other', () => {
    const page = read('docs/api.md');
    for (const command of COMMANDS) {
      const start = page.indexOf(`### \`schemasim ${command}\``);
      expect(start, `section for ${command}`).toBeGreaterThan(-1);
      const next = page.indexOf('\n### ', start + 5);
      const section = page.slice(start, next < 0 ? undefined : next);
      const documented = declared(section);
      for (const option of helps[command]!) {
        if (option === '--help') continue;
        expect([...documented], `${command}: ${option} is in the help but not in docs/api.md`).toContain(option);
      }
      for (const option of documented) {
        // The simulate section explains what happens without --out and --format; both are its own options.
        expect([...helps[command]!], `${command}: docs/api.md names ${option}, which the command does not have`).toContain(option);
      }
    }
  });

  it('uses only existing commands and options in every command it shows', () => {
    const problems: string[] = [];
    for (const file of PAGES) {
      for (const line of read(file).split('\n')) {
        const at = line.search(/(?:^|[\s`>(])schemasim\s+(simulate|check|init|describe)\b/);
        if (at < 0) continue;
        const command = /schemasim\s+(simulate|check|init|describe)\b/.exec(line)![1]! as (typeof COMMANDS)[number];
        const rest = line.slice(line.indexOf(command, at)).split(/[`<]|&amp;&amp;|&&|\|/)[0]!;
        for (const option of declared(rest)) {
          if (!helps[command]!.has(option)) problems.push(`${file}: "${line.trim().slice(0, 90)}" uses ${option}, which "schemasim ${command}" does not have`);
        }
      }
    }
    expect(problems).toEqual([]);
    expect(everything.size).toBeGreaterThan(15);
  });
});

describe('sample output shown in the documentation', () => {
  // The figures of a pilot depend on the seed; the form of the report must not drift from what is shown.
  // Digits and bars are taken out of both sides, and every line shown must then be a line of the real report.
  const shape = (line: string): string =>
    line
      .replace(/[█▏▎▍▌▋▊▉▁▂▃▄▅▆▇]+/g, '▒')
      .replace(/\d[\d.,]*/g, '#')
      .replace(/\s+/g, ' ')
      .trim();

  const blockAfter = (file: string, lead: string): string[] => {
    const text = read(file);
    const at = text.indexOf(lead);
    expect(at, `${file} should hold "${lead}"`).toBeGreaterThanOrEqual(0);
    const start = text.indexOf('```text\n', at);
    const end = text.indexOf('\n```', start + 8);
    expect(start).toBeGreaterThan(at);
    return text.slice(start + 8, end).split('\n');
  };

  const report = async (): Promise<string[]> => {
    const folder = join(ROOT, 'examples/smoking-survey');
    const schemas = await node.loadSchemas(join(folder, 'smoking-survey.schema.json'));
    const spec = await node.loadSpec(join(folder, 'smoking-survey.spec.json'));
    return main.renderReportText(main.check({ schemas, spec })).split('\n').map((line) => line.trimEnd());
  };

  it('the check report in the README is the report of the survey example', async () => {
    const lines = await report();
    const real = new Set(lines.map(shape));
    const shown = blockAfter('README.md', 'sets it against what you asked for:').filter((line) => line.trim() !== '');
    expect(shown.length).toBeGreaterThan(10);
    for (const line of shown) expect(real.has(shape(line)), `README.md shows a line the report does not print: ${line}`).toBe(true);
    // What does not depend on the seed is shown word for word.
    const exact = new Set(lines);
    for (const line of shown.filter((item) => /^\S/.test(item) || item.startsWith('  specified'))) {
      expect(exact.has(line), `README.md: ${line}`).toBe(true);
    }
  });

  it('the list of tables quoted in the guide is what the command prints for the examples folder', async () => {
    const shown = blockAfter('docs/guide.md', 'it lists the tables').filter((line) => line.trim() !== '');
    let stderr = '';
    const streams = { stdout: { write: () => true }, stderr: { write: (text: string) => ((stderr += text), true) } };
    const status = await runCli(['describe', join(ROOT, 'examples')], streams as never);
    expect(status).toBe(1);
    expect(stderr.replace(/^schemasim: /, '').trimEnd().split('\n')).toEqual(shown);
  });

  it('the three ways the guide gives to name a table of that folder name the same table', async () => {
    const run = async (...args: string[]): Promise<string> => {
      let stdout = '';
      const streams = { stdout: { write: (chunk: string | Uint8Array) => ((stdout += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)), true) }, stderr: { write: () => true } };
      expect(await runCli(args, streams as never), args.join(' ')).toBe(0);
      return stdout;
    };
    const examples = join(ROOT, 'examples');
    const byRoot = await run('simulate', examples, '--root', 'cohort-followup.schema.json', '-n', '40');
    const byFile = await run('simulate', join(examples, 'cohort-followup', 'cohort-followup.schema.json'), '-n', '40');
    expect(JSON.parse(byRoot)).toHaveLength(40);
    expect(byFile).toBe(byRoot);
    const template = JSON.parse(await run('init', examples, '--root', 'cohort-followup.schema.json', '-n', '40')) as { root?: string };
    expect(template.root).toBe('cohort-followup.schema.json');
    // A specification that states the defaults draws its own numbers: the same table, not the same records.
    const bySpec = main.simulate({ schemas: await node.loadSchemas(examples), spec: template as never });
    expect(bySpec).toHaveLength(40);
    expect(Object.keys(bySpec[0]!)).toEqual(Object.keys((JSON.parse(byRoot) as object[])[0]!));
  });

  it('the fitted figure quoted in the guide is a line of that report', async () => {
    const real = new Set((await report()).map(shape));
    const shown = blockAfter('docs/guide.md', 'The check report prints the target and what was reached:').filter((line) => line.trim() !== '');
    expect(shown).toHaveLength(1);
    expect(real.has(shape(shown[0]!)), shown[0]).toBe(true);
  });
});
