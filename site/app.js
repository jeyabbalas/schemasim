// The schemasim demo page. Everything happens in this browser tab: the library runs in a worker
// (worker.js), the table is shown with data-table, and nothing is sent anywhere.

const $ = (id) => document.getElementById(id);

/** Build an element: h('p', { class: 'sub' }, 'text', child…). Text is always set as text. */
function h(tag, attributes, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'class') element.className = value;
    else if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else element.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}

const number = new Intl.NumberFormat('en-US');
const plural = (count, word) => `${number.format(count)} ${word}${count === 1 ? '' : 's'}`;
const compact = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

function bytesText(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${compact.format(bytes / 1024)} kB`;
  return `${compact.format(bytes / 1024 / 1024)} MB`;
}

function secondsText(ms) {
  return ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${compact.format(ms / 1000)} s`;
}

// ---------------------------------------------------------------------------------------------
// The library, in a worker (or on the page where module workers are missing)
// ---------------------------------------------------------------------------------------------

class Engine {
  constructor() {
    this.pending = new Map();
    this.sequence = 0;
    this.local = null;
    this.spawn();
  }

  spawn() {
    this.worker = null;
    if (this.local) return;
    try {
      const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (event) => this.receive(event.data);
      worker.onerror = (event) => {
        event.preventDefault?.();
        this.fallBack();
      };
      this.worker = worker;
    } catch {
      this.fallBack();
    }
  }

  /** No module workers here, or the worker's script failed: run on the page instead. */
  fallBack() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
    this.local = import('./ops.js');
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const job of waiting) this.runLocal(job);
  }

  call(op, input, onProgress) {
    return new Promise((resolve, reject) => {
      const job = { id: ++this.sequence, op, input, onProgress, resolve, reject };
      if (this.local) {
        this.runLocal(job);
      } else {
        this.pending.set(job.id, job);
        this.worker.postMessage({ id: job.id, op, input });
      }
    });
  }

  async runLocal(job) {
    const module = await this.local;
    try {
      // Give the page a moment to paint its "working" state first.
      await new Promise((resolve) => setTimeout(resolve, 30));
      job.resolve(await module.ops[job.op](job.input, job.onProgress));
    } catch (error) {
      job.reject(module.plainError(error));
    }
  }

  receive(message) {
    if (message.ready) return;
    const job = this.pending.get(message.id);
    if (!job) return;
    if (message.progress) {
      job.onProgress?.(message.progress);
      return;
    }
    this.pending.delete(message.id);
    if (message.error) job.reject(message.error);
    else job.resolve(message.result);
  }

  get canCancel() {
    return this.worker !== null;
  }

  /** Stop whatever is running. Calls in flight reject with `{ cancelled: true }`. */
  cancel() {
    if (!this.worker) return;
    this.worker.terminate();
    const waiting = [...this.pending.values()];
    this.pending.clear();
    this.spawn();
    for (const job of waiting) job.reject({ cancelled: true, message: 'Stopped.' });
  }
}

const engine = new Engine();

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

const state = {
  examples: [],
  exampleId: null,
  /** The schema files: { uri, text }. */
  files: [],
  shown: 0,
  description: null,
  /** Bumped whenever the schema or the specification changes; stale answers are dropped. */
  revision: 0,
  reportHtml: null,
  reportRevision: -1,
  /** The last simulation: what was asked, and its Parquet bytes. */
  last: null,
};

const OWN = 'own';

function currentExample() {
  return state.examples.find((example) => example.id === state.exampleId);
}

/** Where in a JSON text a syntax error is, in words. */
function jsonProblem(text, error) {
  const message = String(error && error.message ? error.message : error);
  if (/line \d+ column \d+/.test(message)) return message;
  const at = /position (\d+)/.exec(message);
  if (!at) return message;
  const before = text.slice(0, Number(at[1]));
  const line = before.split('\n').length;
  const column = before.length - before.lastIndexOf('\n');
  return `${message} (line ${line}, column ${column})`;
}

function readSchemas() {
  if (state.files.length === 0) throw new Error('No schema is loaded yet.');
  return state.files.map((file) => {
    try {
      return { uri: file.uri, schema: JSON.parse(file.text) };
    } catch (error) {
      throw new Error(`${file.uri} is not valid JSON: ${jsonProblem(file.text, error)}`);
    }
  });
}

function readSpec() {
  const text = $('spec-text').value;
  if (text.trim() === '') return {};
  let spec;
  try {
    spec = JSON.parse(text);
  } catch (error) {
    throw new Error(`The specification is not valid JSON: ${jsonProblem(text, error)}`);
  }
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('The specification must be a JSON object: { … }.');
  return spec;
}

function readSeed() {
  const text = $('sim-seed').value.trim();
  if (text === '') return undefined;
  return /^-?\d+$/.test(text) ? Number(text) : text;
}

/** JSON with short objects and lists kept on one line, the way specifications are written by hand. */
function tidy(value, level = 0) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const inline = (item) => {
    if (item === null || typeof item !== 'object') return JSON.stringify(item);
    if (Array.isArray(item)) return `[${item.map(inline).join(', ')}]`;
    const parts = Object.entries(item).map(([key, child]) => `${JSON.stringify(key)}: ${inline(child)}`);
    return parts.length > 0 ? `{ ${parts.join(', ')} }` : '{}';
  };
  const pad = '  '.repeat(level);
  const flat = inline(value);
  if (level >= 2 && flat.length + pad.length <= 118) return flat;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return `[\n${value.map((item) => `${pad}  ${tidy(item, level + 1)}`).join(',\n')}\n${pad}]`;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return '{}';
  return `{\n${entries.map(([key, child]) => `${pad}  ${JSON.stringify(key)}: ${tidy(child, level + 1)}`).join(',\n')}\n${pad}}`;
}

function setStatus(id, kind, text, detail) {
  const box = $(id);
  box.replaceChildren();
  if (!text) return;
  box.append(h('span', { class: kind }, text));
  if (detail) box.append(h('pre', null, detail));
}

function issueItem(issue) {
  return h(
    'li',
    { class: 'issue' },
    h('span', { class: `badge ${issue.severity}` }, issue.severity),
    h('div', null, issue.path ? h('div', { class: 'where' }, issue.path) : null, h('div', null, issue.message)),
    issue.hint ? h('div', { class: 'hint' }, issue.hint) : null,
  );
}

// ---------------------------------------------------------------------------------------------
// Step 1: the schema
// ---------------------------------------------------------------------------------------------

function renderExamples() {
  const box = $('examples');
  box.replaceChildren();
  const cards = [
    ...state.examples.map((example) => ({ id: example.id, name: example.title, what: example.summary, facts: example.facts })),
    { id: OWN, name: 'Your own schema', what: 'Load the files of a JSON Schema package, or paste a schema.', facts: 'Stays on this computer' },
  ];
  for (const card of cards) {
    box.append(
      h(
        'button',
        {
          class: 'example',
          type: 'button',
          role: 'radio',
          'aria-checked': String(card.id === state.exampleId),
          onclick: () => chooseExample(card.id),
        },
        h('span', { class: 'name' }, card.name),
        h('span', { class: 'what' }, card.what),
        h('span', { class: 'facts' }, card.facts),
      ),
    );
  }
}

function chooseExample(id) {
  if (id === state.exampleId) return;
  state.exampleId = id;
  renderExamples();
  const example = currentExample();
  $('own-panel').hidden = id !== OWN;
  $('spec-example').disabled = !example;
  if (example) {
    state.files = example.files.map((file) => ({ ...file }));
    state.shown = Math.max(0, state.files.findIndex((file) => file.uri === example.index));
    $('spec-text').value = example.spec;
    $('spec-text').scrollTop = 0;
    const records = safeRecords(example.spec);
    $('sim-records').value = String(records ?? 1000);
  } else {
    state.files = [];
    state.shown = 0;
    $('spec-text').value = '{}';
    $('schema-files').open = false;
  }
  $('sim-seed').value = '';
  clearResults();
  renderFiles();
  schemaChanged({ thenCheck: Boolean(example) });
  const url = new URL(location.href);
  url.searchParams.set('example', id);
  history.replaceState(null, '', url);
}

function safeRecords(specText) {
  try {
    const records = JSON.parse(specText).records;
    return Number.isInteger(records) && records > 0 ? Math.min(records, 200000) : undefined;
  } catch {
    return undefined;
  }
}

function renderFiles() {
  const select = $('file-select');
  select.replaceChildren(...state.files.map((file, index) => h('option', { value: index }, file.uri)));
  select.value = String(state.shown);
  $('file-count').textContent = state.files.length === 0 ? '' : state.files.length === 1 ? '1 file' : `${state.files.length} files`;
  $('schema-text').value = state.files[state.shown]?.text ?? '';
  $('schema-text').scrollTop = 0;
  $('schema-text').disabled = state.files.length === 0;
}

let schemaTimer;
let specTimer;

/** The schema changed: describe it again, then look at the specification again. */
function schemaChanged(options = {}) {
  clearTimeout(schemaTimer);
  const revision = ++state.revision;
  markStale();
  if (state.files.length === 0) {
    state.description = null;
    renderDescription();
    setStatus('schema-status', '', '');
    setStatus('spec-status', '', '');
    $('spec-issues').replaceChildren();
    return;
  }
  let schemas;
  try {
    schemas = readSchemas();
  } catch (error) {
    state.description = null;
    renderDescription();
    setStatus('schema-status', 'bad', error.message);
    return;
  }
  let spec = {};
  try {
    spec = readSpec();
  } catch {
    // The specification's own problems are reported beside its editor.
  }
  setStatus('schema-status', 'busy', 'Reading the schema…');
  engine.call('describe', { schemas, spec }).then(
    (description) => {
      if (revision !== state.revision) return;
      state.description = description;
      renderDescription();
      const nested = description.variables.length - description.variables.filter((variable) => variable.depth === 0).length;
      const top = description.variables.filter((variable) => variable.depth === 0 && variable.isVariable).length;
      setStatus(
        'schema-status',
        'ok',
        `${description.title ?? description.root}: ${number.format(top)} variable${top === 1 ? '' : 's'}${nested > 0 ? `, ${number.format(nested)} more inside nested values` : ''}, ${number.format(description.rules.length)} rule${description.rules.length === 1 ? '' : 's'}.`,
        description.warnings.length > 0 ? description.warnings.join('\n') : undefined,
      );
      lintSpec();
      if (options.thenCheck) runCheck();
    },
    (error) => {
      if (error.cancelled || revision !== state.revision) return;
      state.description = null;
      renderDescription();
      setStatus('schema-status', 'bad', 'This schema cannot be simulated as it is.', error.message);
    },
  );
}

function levelChip(level) {
  return h(
    'span',
    { class: 'lv', title: level.kind === 'value' ? 'An answer or measurement' : level.kind === 'structural' ? 'Not applicable' : 'Missing' },
    h('i', { class: `sw ${level.kind}` }),
    h('code', null, JSON.stringify(level.value)),
    level.label ?? '',
  );
}

function rangeText(range) {
  // Dates come as text (2012-01-01); numbers as numbers.
  const dates = typeof range.min === 'string' || typeof range.max === 'string';
  const bounds =
    range.min !== null && range.max !== null
      ? `${range.min} to ${range.max}`
      : range.min !== null
        ? `${range.min} or ${dates ? 'later' : 'more'}`
        : range.max !== null
          ? `up to ${range.max}`
          : dates
            ? 'any date'
            : 'any number';
  if (dates) return bounds;
  return `${bounds}${range.integers ? ', whole numbers' : range.step ? `, in steps of ${range.step}` : ''}`;
}

function renderDescription() {
  const description = state.description;
  const filter = $('variable-filter').value.trim().toLowerCase();
  const variablesBox = $('variables');
  const rulesBox = $('rules');
  if (!description) {
    variablesBox.replaceChildren();
    rulesBox.replaceChildren();
    $('variable-count').textContent = '';
    $('rules-title').textContent = '';
    return;
  }
  const shown = description.variables.filter(
    (variable) => filter === '' || variable.path.toLowerCase().includes(filter) || (variable.title ?? '').toLowerCase().includes(filter),
  );
  $('variable-count').textContent = `${plural(description.variables.length, 'variable')}${description.variables.some((variable) => variable.depth > 0) ? ' and fields' : ''}, ${plural(description.rules.length, 'rule')}`;
  const body = h('tbody');
  for (const variable of shown) {
    const values = h('td');
    for (const range of variable.ranges) {
      values.append(h('span', { class: 'lv' }, h('i', { class: `sw ${range.kind}` }), rangeText(range)));
    }
    for (const text of variable.text) values.append(h('span', { class: 'lv' }, h('i', { class: 'sw value' }), text));
    if (variable.list) {
      values.append(
        h('span', { class: 'lv' }, `${variable.list.min} to ${variable.list.max ?? 'any number of'} entries${variable.list.unique ? ', no two alike' : ''}`),
      );
    }
    if (variable.lookup) values.append(h('span', { class: 'lv' }, `keys: ${variable.lookup.keys}`));
    for (const level of variable.levels.slice(0, 16)) values.append(levelChip(level));
    if (variable.levels.length > 16) values.append(h('span', { class: 'lv' }, `… ${variable.levels.length - 16} more`));
    body.append(
      h(
        'tr',
        null,
        h('td', { class: 'path' }, variable.path),
        h(
          'td',
          null,
          variable.title ?? '',
          h('span', { class: 'tag' }, variable.type),
          variable.unit ? h('span', { class: 'tag' }, variable.unit) : null,
          variable.role ? h('span', { class: 'tag' }, variable.role) : null,
        ),
        values,
        h('td', { class: 'title' }, variable.byDefault),
      ),
    );
  }
  variablesBox.replaceChildren(
    h(
      'table',
      { class: 'plain' },
      h('thead', null, h('tr', null, h('th', null, 'Name in a specification'), h('th', null, 'What it is'), h('th', null, 'Values'), h('th', null, 'With no specification'))),
      body,
    ),
  );
  $('rules-title').textContent = description.rules.length > 0 ? 'Rules of the schema (always honoured)' : '';
  if (description.rules.length === 0) {
    rulesBox.replaceChildren();
    rulesBox.hidden = true;
    return;
  }
  rulesBox.hidden = false;
  const rules = h('tbody');
  for (const rule of description.rules) {
    rules.append(
      h(
        'tr',
        null,
        h('td', null, h('span', { class: 'tag' }, rule.type)),
        h('td', { class: 'path' }, `${rule.when.join(', ') || '—'} → ${rule.decides.join(', ') || '—'}`),
        h('td', { class: 'title' }, rule.comment ?? ''),
      ),
    );
  }
  rulesBox.replaceChildren(
    h('table', { class: 'plain' }, h('thead', null, h('tr', null, h('th', null, 'Kind'), h('th', null, 'Reads → decides'), h('th', null, 'As the schema puts it'))), rules),
  );
}

async function addFiles(fileList) {
  const picked = [...fileList].filter((file) => /\.json$/i.test(file.name));
  if (picked.length === 0) {
    setStatus('schema-status', 'bad', 'No .json files were found in what you chose.');
    return;
  }
  const loaded = await Promise.all(picked.map(async (file) => ({ uri: file.webkitRelativePath || file.name, text: await file.text() })));
  // A folder's files share its name as a prefix: drop it, so that paths read as in the package.
  const first = loaded[0].uri.split('/')[0];
  const shared = loaded.every((file) => file.uri.startsWith(`${first}/`)) ? first.length + 1 : 0;
  for (const file of loaded) {
    const uri = file.uri.slice(shared);
    const existing = state.files.findIndex((known) => known.uri === uri);
    if (existing >= 0) state.files[existing] = { uri, text: file.text };
    else state.files.push({ uri, text: file.text });
  }
  state.files.sort((a, b) => a.uri.localeCompare(b.uri));
  state.shown = 0;
  renderFiles();
  schemaChanged();
}

// ---------------------------------------------------------------------------------------------
// Step 2: the specification
// ---------------------------------------------------------------------------------------------

function specChanged() {
  clearTimeout(specTimer);
  state.revision++;
  markStale();
  specTimer = setTimeout(lintSpec, 350);
}

function lintSpec() {
  clearTimeout(specTimer);
  const revision = state.revision;
  const list = $('spec-issues');
  if (state.files.length === 0 || !state.description) {
    list.replaceChildren();
    setStatus('spec-status', '', '');
    return;
  }
  let spec;
  let schemas;
  try {
    schemas = readSchemas();
    spec = readSpec();
  } catch (error) {
    list.replaceChildren();
    setStatus('spec-status', 'bad', error.message);
    return;
  }
  engine.call('lint', { schemas, spec }).then(
    ({ issues, mentioned, total }) => {
      if (revision !== state.revision) return;
      const errors = issues.filter((issue) => issue.severity === 'error');
      const warnings = issues.filter((issue) => issue.severity === 'warning');
      list.replaceChildren(...[...errors, ...warnings].slice(0, 40).map(issueItem));
      if (errors.length > 0) {
        setStatus('spec-status', 'bad', `${errors.length} error${errors.length === 1 ? '' : 's'} to fix before this can be simulated${warnings.length > 0 ? `, and ${warnings.length} warning${warnings.length === 1 ? '' : 's'}` : ''}.`);
      } else if (warnings.length > 0) {
        setStatus('spec-status', 'warn', `Usable, with ${warnings.length} warning${warnings.length === 1 ? '' : 's'}.`);
      } else if (mentioned === 0 && !spec.missing && !spec.joint && !spec.correlations) {
        setStatus('spec-status', 'ok', 'No specification: every value is drawn evenly from what the schema allows.');
      } else {
        setStatus('spec-status', 'ok', `The specification fits the schema (${mentioned} of ${total} variables specified). Check it below to see what it does.`);
      }
    },
    (error) => {
      if (error.cancelled || revision !== state.revision) return;
      list.replaceChildren(...(error.issues ?? []).filter((issue) => issue.severity === 'error').slice(0, 40).map(issueItem));
      setStatus('spec-status', 'bad', 'The specification cannot be used.', error.issues ? undefined : error.message);
    },
  );
}

function setSpecText(text) {
  $('spec-text').value = text;
  $('spec-text').scrollTop = 0;
  specChanged();
  lintSpec();
}

// ---------------------------------------------------------------------------------------------
// Step 3: the check
// ---------------------------------------------------------------------------------------------

function markStale() {
  if (state.reportHtml && state.reportRevision !== state.revision && !$('report').hidden) {
    setStatus('check-status', 'warn', 'The schema or the specification changed since this report was made. Check again to bring it up to date.');
  }
}

function clearResults() {
  state.reportHtml = null;
  state.last = null;
  $('report').hidden = true;
  $('report').removeAttribute('srcdoc');
  $('open-report').hidden = true;
  $('save-report').hidden = true;
  $('result').hidden = true;
  setStatus('check-status', '', '');
  setStatus('sim-status', '', '');
}

function runCheck() {
  let schemas;
  let spec;
  try {
    schemas = readSchemas();
    spec = readSpec();
  } catch (error) {
    setStatus('check-status', 'bad', error.message);
    return;
  }
  const revision = state.revision;
  const records = Math.min(Math.max(Number($('pilot-records').value) || 2000, 100), 50000);
  const planned = Number($('sim-records').value) || undefined;
  const button = $('run-check');
  button.disabled = true;
  setStatus('check-status', 'busy', `Simulating a pilot of ${number.format(records)} records…`);
  const started = performance.now();
  engine
    .call('check', { schemas, spec, seed: readSeed(), records, planned, title: state.description?.title })
    .then(
      (report) => {
        if (revision !== state.revision) return;
        state.reportHtml = report.html;
        state.reportRevision = revision;
        const frame = $('report');
        frame.srcdoc = report.html;
        frame.hidden = false;
        $('open-report').hidden = false;
        $('save-report').hidden = false;
        const { errors, warnings, specified, variables } = report.counts;
        const summary = `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}; ${specified} of ${variables} variables specified. Checked in ${secondsText(performance.now() - started)}.`;
        setStatus('check-status', report.ok ? (warnings > 0 ? 'warn' : 'ok') : 'bad', report.ok ? `The specification can be simulated: ${summary}` : `Not yet: ${summary}`);
      },
      (error) => {
        if (error.cancelled || revision !== state.revision) return;
        setStatus('check-status', 'bad', 'The check could not run.', error.message);
      },
    )
    .finally(() => {
      button.disabled = false;
    });
}

function reportBlob() {
  return new Blob([state.reportHtml], { type: 'text/html' });
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function slug() {
  const example = currentExample();
  if (example) return example.id;
  const title = state.description?.title ?? 'schema';
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'schema';
}

// ---------------------------------------------------------------------------------------------
// Step 4: simulate
// ---------------------------------------------------------------------------------------------

const EXTENSION = { json: 'json', csv: 'csv', tsv: 'tsv', xlsx: 'xlsx', parquet: 'parquet' };
const MIME = {
  json: 'application/json',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  parquet: 'application/vnd.apache.parquet',
};

function setBusy(busy) {
  $('run-sim').disabled = busy;
  $('cancel').hidden = !busy || !engine.canCancel;
  $('progress').hidden = !busy;
  if (!busy) $('progress-fill').style.width = '0';
  for (const button of document.querySelectorAll('.downloads .btn')) button.disabled = busy;
}

function showProgress({ written, total }) {
  $('progress-fill').style.width = `${total > 0 ? Math.round((written / total) * 100) : 0}%`;
  setStatus('sim-status', 'busy', `${number.format(written)} of ${number.format(total)} records…`);
}

function runSimulation() {
  let schemas;
  let spec;
  try {
    schemas = readSchemas();
    spec = readSpec();
  } catch (error) {
    setStatus('sim-status', 'bad', error.message);
    return;
  }
  const records = Math.floor(Number($('sim-records').value));
  if (!(records >= 1 && records <= 200000)) {
    setStatus('sim-status', 'bad', 'Give a number of records from 1 to 200,000. For more, use the command line: it writes Parquet without holding the table in memory.');
    return;
  }
  const input = { schemas, spec, seed: readSeed(), records };
  const revision = state.revision;
  setBusy(true);
  setStatus('sim-status', 'busy', 'Preparing…');
  engine.call('simulate', { ...input, format: 'parquet' }, showProgress).then(
    async (result) => {
      setBusy(false);
      if (revision !== state.revision) {
        setStatus('sim-status', 'warn', 'The schema or the specification changed while this ran. Simulate again.');
        return;
      }
      state.last = { input, bytes: result.bytes, result };
      renderTiles(result);
      $('result').hidden = false;
      $('download-note').textContent = '';
      setStatus('sim-status', 'ok', `${number.format(result.records)} valid records, seed ${result.seed}. Showing them below…`);
      await showGrid(result);
      if (state.last?.result === result) setStatus('sim-status', 'ok', `${number.format(result.records)} valid records, seed ${result.seed}.`);
    },
    (error) => {
      setBusy(false);
      if (error.cancelled) {
        setStatus('sim-status', 'warn', 'Stopped.');
        return;
      }
      setStatus('sim-status', 'bad', 'The simulation could not run.', error.message);
    },
  );
}

function renderTiles(result) {
  const total = result.prepareMs + result.writeMs;
  const tile = (label, value, note) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), note ? h('div', { class: 'note' }, note) : null);
  $('tiles').replaceChildren(
    tile('Records', number.format(result.records), 'each one valid against the schema'),
    tile('Columns', number.format(result.columns.length), 'nested values count as one'),
    tile('Time', secondsText(total), result.prepareMs > 150 ? `${secondsText(result.prepareMs)} of it preparing` : undefined),
    tile('Speed', `${number.format(Math.round((result.records / Math.max(result.writeMs, 1)) * 1000))}/s`, 'records per second'),
    tile('Second attempts', number.format(result.retried), result.retried === 0 ? 'every record right at once' : result.retried === 1 ? 'record drawn again' : 'records drawn again'),
    tile('As Parquet', bytesText(result.bytes.byteLength), 'the compact format for large tables'),
  );
}

function downloadFormat(format) {
  const last = state.last;
  if (!last) return;
  const name = `${slug()}-simulated.${EXTENSION[format]}`;
  if (format === 'parquet') {
    download(new Blob([last.bytes], { type: MIME.parquet }), name);
    $('download-note').textContent = `${name} · ${bytesText(last.bytes.byteLength)}`;
    return;
  }
  setBusy(true);
  $('download-note').textContent = `Writing ${format.toUpperCase()}…`;
  engine.call('simulate', { ...last.input, format }, showProgress).then(
    (result) => {
      setBusy(false);
      setStatus('sim-status', 'ok', `${number.format(last.result.records)} valid records, seed ${last.result.seed}.`);
      download(new Blob([result.bytes], { type: MIME[format] }), name);
      $('download-note').textContent = `${name} · ${bytesText(result.bytes.byteLength)}`;
    },
    (error) => {
      setBusy(false);
      $('download-note').textContent = error.cancelled ? 'Stopped.' : `Could not write ${format.toUpperCase()}: ${error.message}`;
      setStatus('sim-status', 'ok', `${number.format(last.result.records)} valid records, seed ${last.result.seed}.`);
    },
  );
}

// ---------------------------------------------------------------------------------------------
// The table: data-table (DuckDB-WASM in a worker), loaded from jsDelivr the first time it is needed
// ---------------------------------------------------------------------------------------------

// The worker's file name is fixed per version of data-table: both are pinned together.
const DT = { version: '0.10.1', worker: 'assets/worker-BpxbYHX2.js', loading: null, table: null, failed: null };
DT.base = `https://cdn.jsdelivr.net/npm/@jeyabbalas/data-table@${DT.version}/dist/`;

/** A browser starts no worker from another origin's script; a blob: URL belongs to this page. */
function startTableWorker() {
  const code = `import ${JSON.stringify(DT.base + DT.worker)};`;
  return new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })), { type: 'module' });
}

function loadTableLibrary() {
  if (!DT.loading) {
    document.head.append(h('link', { rel: 'stylesheet', href: `${DT.base}data-table.css` }));
    DT.loading = import(`${DT.base}data-table.js`);
  }
  return DT.loading;
}

function headerTooltip(variable) {
  const items = [{ label: 'Name', value: variable.path }, { label: 'Type', value: variable.type }];
  if (variable.unit) items.push({ label: 'Unit', value: variable.unit });
  if (variable.role) items.push({ label: 'Role', value: variable.role });
  const codes = variable.levels.slice(0, 24).map((level) => `${JSON.stringify(level.value)}${level.label ? ` = ${level.label}` : ''}`);
  if (codes.length > 0) items.push({ label: 'Codes', value: codes });
  const ranges = variable.ranges.map(rangeText);
  if (ranges.length > 0) items.push({ label: 'Range', value: ranges.join('; ') });
  return { title: variable.title ?? variable.path, description: variable.description ?? '', items };
}

async function showGrid(result) {
  const host = $('grid-host');
  const note = $('grid-note');
  const file = new File([result.bytes], 'simulated.parquet', { type: MIME.parquet });
  try {
    if (DT.failed) throw DT.failed;
    host.classList.remove('fallback');
    if (!DT.table) {
      note.textContent = 'Loading the interactive table. The first time takes a few seconds.';
      const library = await loadTableLibrary();
      DT.table = await library.createDataTable({
        container: $('grid'),
        source: file,
        sourceFormat: 'parquet',
        tableName: 'simulated',
        persistence: false,
        presets: false,
        expressionFilter: false,
        derivedColumns: false,
        bridgeOptions: { workerFactory: startTableWorker },
      });
    } else {
      await DT.table.loadData(file, { tableName: 'simulated', sourceFormat: 'parquet' });
    }
    for (const variable of state.description?.variables ?? []) {
      if (variable.depth !== 0 || !result.columns.includes(variable.path)) continue;
      try {
        DT.table.actions.setColumnHeaderTooltip(variable.path, headerTooltip(variable));
      } catch {
        // A tooltip is a nicety: the table works without it.
      }
    }
    note.textContent = 'Sort, filter and chart the columns from their headers; hover a header for the variable’s description. Nested values open in an inspector (double-click the cell).';
  } catch (error) {
    DT.failed = error;
    console.warn('schemasim demo: the interactive table could not load; showing a plain table.', error);
    await showPlainTable(result, note);
  }
}

/** Without data-table (offline, a blocked CDN, an old browser): the first records in a plain table. */
async function showPlainTable(result, note) {
  const host = $('grid-host');
  host.classList.add('fallback');
  const limit = Math.min(result.records, 200);
  try {
    const json = await engine.call('simulate', { ...state.last.input, records: limit, format: 'json' });
    const rows = JSON.parse(new TextDecoder().decode(json.bytes));
    const columns = result.columns;
    const body = h('tbody');
    rows.forEach((row, index) => {
      body.append(
        h(
          'tr',
          null,
          h('td', { class: 'title' }, index + 1),
          columns.map((column) => {
            const value = row[column];
            return h('td', null, value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));
          }),
        ),
      );
    });
    $('grid').replaceChildren(h('table', { class: 'plain' }, h('thead', null, h('tr', null, h('th', null, '#'), columns.map((column) => h('th', null, column)))), body));
    note.textContent = `The interactive table could not be loaded (it comes from a CDN), so the first ${number.format(limit)} records are shown plainly. The downloads hold all of them.`;
  } catch (error) {
    note.textContent = `The records could not be shown here (${error.message}); the downloads still work.`;
  }
}

// ---------------------------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------------------------

function wire() {
  $('file-select').addEventListener('change', (event) => {
    state.shown = Number(event.target.value);
    $('schema-text').value = state.files[state.shown]?.text ?? '';
    $('schema-text').scrollTop = 0;
  });
  $('schema-text').addEventListener('input', (event) => {
    const file = state.files[state.shown];
    if (!file) return;
    file.text = event.target.value;
    clearTimeout(schemaTimer);
    state.revision++;
    schemaTimer = setTimeout(() => schemaChanged(), 500);
  });
  $('variable-filter').addEventListener('input', renderDescription);

  $('pick-files').addEventListener('change', (event) => {
    addFiles(event.target.files);
    event.target.value = '';
  });
  $('pick-folder').addEventListener('change', (event) => {
    addFiles(event.target.files);
    event.target.value = '';
  });
  $('paste-new').addEventListener('click', () => {
    let name = 'schema.json';
    for (let i = 2; state.files.some((file) => file.uri === name); i++) name = `schema-${i}.json`;
    state.files.push({ uri: name, text: '' });
    state.shown = state.files.length - 1;
    renderFiles();
    $('schema-files').open = true;
    $('schema-text').focus();
    setStatus('schema-status', '', '');
  });
  const drop = $('drop');
  for (const type of ['dragenter', 'dragover']) {
    drop.addEventListener(type, (event) => {
      event.preventDefault();
      drop.classList.add('over');
    });
  }
  for (const type of ['dragleave', 'drop']) drop.addEventListener(type, () => drop.classList.remove('over'));
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    if (event.dataTransfer?.files?.length) addFiles(event.dataTransfer.files);
  });

  $('spec-text').addEventListener('input', specChanged);
  $('spec-example').addEventListener('click', () => {
    const example = currentExample();
    if (example) setSpecText(example.spec);
  });
  $('spec-empty').addEventListener('click', () => setSpecText('{}'));
  $('spec-template').addEventListener('click', () => {
    let schemas;
    try {
      schemas = readSchemas();
    } catch (error) {
      setStatus('spec-status', 'bad', error.message);
      return;
    }
    setStatus('spec-status', 'busy', 'Writing the template…');
    engine.call('template', { schemas, records: Number($('sim-records').value) || 1000 }).then(
      (template) => setSpecText(tidy(template)),
      (error) => {
        if (!error.cancelled) setStatus('spec-status', 'bad', 'No template could be written for this schema.', error.message);
      },
    );
  });
  $('spec-format').addEventListener('click', () => {
    try {
      setSpecText(tidy(readSpec()));
    } catch (error) {
      setStatus('spec-status', 'bad', error.message);
    }
  });

  $('run-check').addEventListener('click', runCheck);
  $('open-report').addEventListener('click', () => {
    if (state.reportHtml) window.open(URL.createObjectURL(reportBlob()), '_blank', 'noopener');
  });
  $('save-report').addEventListener('click', () => {
    if (state.reportHtml) download(reportBlob(), `${slug()}-check.html`);
  });

  $('run-sim').addEventListener('click', runSimulation);
  $('cancel').addEventListener('click', () => engine.cancel());
  for (const button of document.querySelectorAll('.downloads .btn')) {
    button.addEventListener('click', () => downloadFormat(button.dataset.format));
  }
}

async function start() {
  wire();
  try {
    const response = await fetch('examples.json');
    if (!response.ok) throw new Error(`examples.json: ${response.status}`);
    state.examples = (await response.json()).examples;
  } catch (error) {
    setStatus('schema-status', 'bad', 'The examples could not be loaded. You can still load your own schema.', String(error.message ?? error));
  }
  const asked = new URL(location.href).searchParams.get('example');
  const first = state.examples.find((example) => example.id === asked)?.id ?? (asked === OWN ? OWN : state.examples[0]?.id ?? OWN);
  renderExamples();
  chooseExample(first);
}

start();
