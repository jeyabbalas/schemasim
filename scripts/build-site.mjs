// Assembles the demo site into site/dist: the page, the browser build of the library, the
// examples (as one JSON file), the JSON Schema of the specification format, and a check
// report per example. Run `npm run site` (which builds the library first).
//
//   SCHEMASIM_DIST=tmp/dist node scripts/build-site.mjs   use another build of the library
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, process.env.SCHEMASIM_DIST ?? 'dist');
const out = resolve(root, process.env.SCHEMASIM_SITE ?? 'site/dist');

if (!existsSync(join(dist, 'schemasim.browser.js'))) {
  console.error(`No browser build in ${relative(root, dist)}: run "npm run build" first.`);
  process.exit(1);
}

/** The examples of the demo, in the order they are offered. */
const EXAMPLES = [
  {
    id: 'smoking-survey',
    title: 'Smoking survey',
    summary: 'Start here. Ten variables, two stacked skip patterns, and codes for not applicable, don\u2019t know and refused.',
    dir: 'examples/smoking-survey',
    schemas: 'smoking-survey.schema.json',
    index: 'smoking-survey.schema.json',
    spec: 'smoking-survey.spec.json',
  },
  {
    id: 'cohort-followup',
    title: 'Cohort follow-up',
    summary: 'Time to event. Competing risks with hazard ratios, censoring, and repeated visits that hang together within a person.',
    dir: 'examples/cohort-followup',
    schemas: 'cohort-followup.schema.json',
    index: 'cohort-followup.schema.json',
    spec: 'cohort-followup.spec.json',
  },
  {
    id: 'juniper-ridge',
    title: 'Juniper Ridge cohort',
    summary: 'A whole schema package in eleven files: stacked skip patterns, ten special codes, lists, a group and a lookup.',
    dir: 'examples/juniper-ridge',
    schemas: 'schemas',
    index: 'baseline/baseline.schema.json',
    spec: 'juniper-ridge.spec.json',
  },
];

function jsonFiles(path, base = path) {
  if (statSync(path).isFile()) return [{ uri: relative(dirname(base), path), text: readFileSync(path, 'utf8') }];
  const found = [];
  for (const name of readdirSync(path).sort()) {
    const full = join(path, name);
    if (statSync(full).isDirectory()) found.push(...jsonFiles(full, base).map((file) => ({ ...file })));
    else if (name.endsWith('.json')) found.push({ uri: relative(base, full).split('\\').join('/'), text: readFileSync(full, 'utf8') });
  }
  return found;
}

const library = await import(pathToFileURL(join(dist, 'index.js')).href);

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'reports'), { recursive: true });

for (const name of ['index.html', 'styles.css', 'logo.svg', 'app.js', 'ops.js', 'worker.js']) cpSync(join(root, 'site', name), join(out, name));
cpSync(join(dist, 'schemasim.browser.js'), join(out, 'schemasim.browser.js'));
cpSync(join(root, 'schemas', 'spec.schema.json'), join(out, 'spec.schema.json'));
// GitHub Pages: serve the files as they are.
writeFileSync(join(out, '.nojekyll'), '');

const examples = [];
for (const example of EXAMPLES) {
  const dir = join(root, example.dir);
  const files = jsonFiles(join(dir, example.schemas));
  const specText = readFileSync(join(dir, example.spec), 'utf8');
  const schemas = files.map((file) => ({ uri: file.uri, schema: JSON.parse(file.text) }));
  const spec = JSON.parse(specText);

  const description = library.describe({ schemas });
  const variables = description.variables.filter((variable) => variable.depth === 0 && variable.isVariable).length;
  const facts = `${variables} variables \u00b7 ${description.rules.length} rules \u00b7 ${files.length} file${files.length === 1 ? '' : 's'}`;

  // The example must be in working order: a page that opens on an error teaches nothing.
  const report = library.check({ schemas, spec, records: 2000 });
  if (!report.ok) {
    console.error(`${example.id}: the example specification has errors:\n${library.renderReportText(report).split('\n').slice(0, 30).join('\n')}`);
    process.exit(1);
  }
  writeFileSync(join(out, 'reports', `${example.id}.html`), library.renderReportHtml(report, { title: example.title }));

  examples.push({ id: example.id, title: example.title, summary: example.summary, facts, index: example.index, files, spec: specText });
  console.log(`${example.id}: ${facts}; check: ${report.counts.errors} errors, ${report.counts.warnings} warnings`);
}
writeFileSync(join(out, 'examples.json'), JSON.stringify({ version: library.version, examples }));

const size = (name) => `${(statSync(join(out, name)).size / 1024).toFixed(0)} kB`;
console.log(`${relative(root, out)} ready: schemasim.browser.js ${size('schemasim.browser.js')}, examples.json ${size('examples.json')}`);
