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
  /** The table picked among those the files describe (the address of its index schema), or null: not picked. */
  root: null,
  /** The tables the files describe. */
  roots: [],
  /** What the last folder or selection of files held: { source, schemas, added, replaced, ignored, others, spec, otherSpecs }. */
  load: null,
  /** Bumped when another schema is chosen or everything is removed: what was still being loaded for the page as it was is dropped. */
  loading: 0,
  /**
   * The specification that came with a folder, or that the page wrote for the files (the template),
   * as it was put into step 2: not the user's own writing until it is changed, and gone with the files.
   */
  cameWith: null,
  /** The parts of the specification that the description depends on, as last described. */
  describedWith: '',
  description: null,
  /** Counts the readings of the schema, so that the answer to an earlier one is dropped. */
  describing: 0,
  /** The table that was last described (the address of its index schema). */
  describedRoot: undefined,
  /** Bumped whenever the schema or the specification changes; stale answers are dropped. */
  revision: 0,
  /** Counts the checks, and is bumped when the results are cleared: only the latest check writes its status. */
  checking: 0,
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
      const failure = new Error(`${file.uri} is not valid JSON: ${jsonProblem(file.text, error)}`);
      failure.uri = file.uri;
      throw failure;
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

/** A status line, with more below it when there is more: as it is, or folded under a heading (`fold`) when it is long. */
function setStatus(id, kind, text, detail, fold) {
  const box = $(id);
  box.replaceChildren();
  if (!text) return;
  box.append(h('span', { class: kind }, text));
  if (!detail) return;
  if (fold) box.append(h('details', null, h('summary', null, fold), h('pre', null, detail)));
  else box.append(h('pre', null, detail));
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
    { id: OWN, name: 'Your own schema', what: 'Load a folder of JSON Schema files, such as the output of schemify as it is, or paste a schema.', facts: 'Stays on this computer' },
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

/** Show an example, or the panel for a schema of one's own. `byLoad`: files that were chosen bring the panel up themselves. */
function chooseExample(id, byLoad = false) {
  if (id === state.exampleId) return;
  state.exampleId = id;
  renderExamples();
  const example = currentExample();
  $('own-panel').hidden = id !== OWN;
  $('spec-example').disabled = !example;
  state.root = null;
  state.roots = [];
  state.describedRoot = undefined;
  state.load = null;
  state.cameWith = null;
  // The list of tables was of the files that were here.
  renderTables();
  // Whatever was still being loaded was meant for the page as it was. Not so when the page for a
  // schema of one's own is asked for: that is where a load ends up.
  if (!byLoad && id !== OWN) supersedeLoads();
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
  $('clear-files').hidden = state.files.length === 0 || state.exampleId !== OWN;
}

/** A list in words, cut short: "a, b, c and 4 more". */
function someOf(names, limit = 4) {
  if (names.length <= limit) return names.join(', ');
  return `${names.slice(0, limit).join(', ')} and ${number.format(names.length - limit)} more`;
}

/** What the last folder held beside the schema files, said once below the status. */
function renderLoadNote() {
  const note = $('load-note');
  const load = state.load;
  note.hidden = !load || state.files.length === 0;
  if (note.hidden) return;
  const parts = [];
  if (load.schemas > 0) {
    const replaced = load.replaced ?? [];
    const from = load.source ? ` from \u201c${load.source}\u201d` : '';
    if (replaced.length === load.schemas) parts.push(`Replaced ${someOf(replaced)} with the ${replaced.length === 1 ? 'file' : 'files'} of that name.`);
    else if (replaced.length > 0) parts.push(`Added ${plural(load.schemas - replaced.length, 'schema file')}, and replaced ${someOf(replaced)} with the ${replaced.length === 1 ? 'file' : 'files'} of that name.`);
    else parts.push(`${load.added ? 'Added' : 'Read'} ${plural(load.schemas, 'schema file')}${from}.`);
  }
  const unread = load.ignored.filter((entry) => entry.reason === 'unread');
  const passed = load.ignored.filter((entry) => entry.reason !== 'unread');
  if (passed.length > 0) {
    const names = passed.map((entry) => (entry.reason === 'invalid' ? `${entry.name} (not valid JSON)` : entry.name));
    parts.push(`Passed over ${plural(passed.length, 'JSON file')} that ${passed.length === 1 ? 'is not a schema' : 'are not schemas'}: ${someOf(names)}.`);
  }
  if (unread.length > 0) {
    const names = unread.map((entry) => `${entry.name} (${entry.message.replace(/^not read: /, '')})`);
    parts.push(`${plural(unread.length, 'JSON file')} ${unread.length === 1 ? 'was' : 'were'} not read: ${someOf(names, 2)}.`);
  }
  if (load.others > 0) parts.push(`${plural(load.others, 'other file')} ${load.others === 1 ? 'was' : 'were'} not looked at.`);
  if (load.unreadable > 0) parts.push(`${plural(load.unreadable, 'folder')} could not be read.`);
  if (load.spec) parts.push(`The specification ${load.spec} was put into step 2.`);
  // A specification that was not taken: step 2 holds the user's own, or there were several to choose from.
  const kept = load.otherSpecs ?? [];
  if (kept.length === 1) parts.push(`${kept[0]} is a specification; step 2 keeps what is written there. To use it, choose that file by itself.`);
  else if (kept.length > 1) parts.push(`There are ${number.format(kept.length)} specifications here (${someOf(kept, 3)}): to use one, choose that file by itself.`);
  note.textContent = parts.join(' ');
  note.title = load.ignored.map((entry) => `${entry.name}: ${entry.message}`).join('\n');
}

/**
 * The tables the files describe, to choose from when there are several. `current`: the table that
 * is shown, or that was meant or tried; `how` it came to be that one; `asked`: the specification
 * names one ("root"), `named`: the table that is, `fits`: how many files its name fits when it
 * fits several; `failed`: the table could not be read.
 */
function renderTables({ current, how, named, asked = false, fits = 0, failed = false } = {}) {
  const box = $('table-pick');
  const count = state.roots.length;
  // With fewer than two tables there is nothing to choose, unless one was chosen that is not
  // among them any more: that choice must not be out of reach.
  box.hidden = state.files.length === 0 || (count < 2 && state.root === null);
  if (box.hidden) return;
  const select = $('table-select');
  const known = current !== undefined && state.roots.some((root) => root.uri === current);
  select.replaceChildren(
    // No table to show: the specification names one that is not among these.
    ...(current === undefined ? [h('option', { value: '', disabled: true }, 'Choose a table\u2026')] : []),
    ...state.roots.map((root) => h('option', { value: root.uri }, `${root.title ?? root.name} \u00b7 ${plural(root.variables, 'variable')} \u00b7 ${root.name}`)),
    ...(current !== undefined && !known ? [h('option', { value: current }, current)] : []),
  );
  select.value = current ?? '';
  const several = count === 0 ? 'These files describe no table.' : `These files describe ${plural(count, 'table')}.`;
  const fitting = `fits ${number.format(fits)} of the files`;
  let note = several;
  if (how === 'auto') note = failed ? `${several} The largest cannot be simulated as it is: choose another here.` : `${several} The largest is shown: choose another here.`;
  else if (how === 'spec' && named !== undefined) note = `${several} The specification names this one ("root").`;
  else if (how === 'spec' && fits > 1) note = `${several} The "root" of the specification ${fitting}: choose a table here, or give more of its path in step 2.`;
  else if (how === 'spec') note = `${several} The "root" of the specification names none of them: choose one here, or correct it in step 2.`;
  else if (how === 'picked' && !known) note = count === 0 ? several : `${several} What was chosen here is not ${count === 1 ? 'that table' : 'one of them'} any more: choose ${count === 1 ? 'it' : 'one'} here.`;
  else if (how === 'picked' && asked && named === undefined) note = `${several} The "root" of the specification ${fits > 1 ? fitting : 'names none of them'}; the one chosen here is used.`;
  else if (how === 'picked' && asked && named !== current) note = `${several} The specification names another one ("root"); the one chosen here is used.`;
  $('table-note').textContent = note;
}

let schemaTimer;
let specTimer;

/** The parts of a specification that change how the schema is read: which table, and which codes mean what. */
function descriptionKey(spec) {
  return JSON.stringify([spec?.root ?? null, spec?.kinds ?? null]);
}

/**
 * The schema changed: describe it again, then look at the specification again. With `again`, nothing
 * changed and the reading only starts over (it was stopped along with a simulation). With `counted`,
 * the change was counted where it was made (at the keystroke), and is not counted twice. `fromLoad`:
 * files were just loaded, and one that cannot be read is shown; `loaded`: they are all there is,
 * and the index schema of the table that is described is shown.
 */
function schemaChanged(options = {}) {
  clearTimeout(schemaTimer);
  if (!options.again && !options.counted) {
    state.revision++;
    markStale();
  }
  // The answer is to this reading of the schema; changes to the rest of the specification do not make it stale.
  const describing = ++state.describing;
  renderLoadNote();
  if (state.files.length === 0) {
    state.description = null;
    state.describedRoot = undefined;
    state.roots = [];
    renderDescription();
    renderTables();
    setStatus('schema-status', '', '');
    setStatus('spec-status', '', '');
    $('spec-issues').replaceChildren();
    return;
  }
  /** Nothing can be said of the schema: of other files than before, nothing is known of their tables either. */
  const unread = (text, detail) => {
    state.description = null;
    renderDescription();
    if (state.roots.length === 0) renderTables();
    setStatus('schema-status', 'bad', text, detail);
    // There is nothing to hold the specification against.
    lintSpec();
  };
  let spec = {};
  try {
    spec = readSpec();
  } catch {
    // The specification's own problems are reported beside its editor.
  }
  // Whatever comes of this reading, it is the one for this "root" and these "kinds": the
  // specification asks for another only when they change. (Set before anything can fail, or a
  // reading that failed would be asked for again without end.)
  state.describedWith = descriptionKey(spec);
  let schemas;
  try {
    schemas = readSchemas();
  } catch (error) {
    if ((options.fromLoad || options.loaded) && error.uri !== undefined) {
      // A file that came cut off or mistyped: show it, to be put right.
      const index = state.files.findIndex((file) => file.uri === error.uri);
      if (index >= 0 && index !== state.shown) {
        state.shown = index;
        renderFiles();
      }
      $('schema-files').open = true;
    }
    unread(error.message);
    return;
  }
  setStatus('schema-status', 'busy', 'Reading the schema\u2026');
  engine.call('describe', { schemas, spec, root: state.root ?? undefined }).then(
    ({ description, problem, roots, how, named, asked, fits, tried }) => {
      if (describing !== state.describing) return;
      state.roots = roots;
      if (!description && state.root !== null && roots.length === 0) {
        // What was chosen is no table any more, and there is none to choose in its place: the
        // files are read without the choice, to say what they are.
        state.root = null;
        schemaChanged({ ...options, again: true });
        return;
      }
      state.description = description;
      renderDescription();
      // The table that is described; failing that, the one that was meant or tried.
      renderTables({ current: description?.root ?? state.root ?? named ?? tried, how, named, asked, fits, failed: !description });
      if (!description) {
        const nowhere = how === 'spec' && named === undefined;
        setStatus(
          'schema-status',
          'bad',
          nowhere
            ? fits > 1
              ? 'The specification in step 2 names a table ("root") by a name that several of these files have. Give more of its path there.'
              : 'The specification in step 2 names a table ("root") that these files do not describe. Correct it there, or empty the specification.'
            : roots.length > 1
              ? 'This table cannot be simulated as it is.'
              : 'This schema cannot be simulated as it is.',
          problem.message,
        );
        lintSpec();
        return;
      }
      // Another table than before (the specification names it now): what was simulated is of the other one.
      if (state.describedRoot !== undefined && state.describedRoot !== description.root) clearResults();
      state.describedRoot = description.root;
      if (options.loaded) {
        // Show the index schema of the table that is described.
        const index = state.files.findIndex((file) => file.uri === description.root);
        if (index >= 0 && index !== state.shown) {
          state.shown = index;
          renderFiles();
        }
      }
      const nested = description.variables.length - description.variables.filter((variable) => variable.depth === 0).length;
      const top = description.variables.filter((variable) => variable.depth === 0 && variable.isVariable).length;
      setStatus(
        'schema-status',
        'ok',
        `${description.title ?? description.root}: ${number.format(top)} variable${top === 1 ? '' : 's'}${nested > 0 ? `, ${number.format(nested)} more inside nested values` : ''}, ${number.format(description.rules.length)} rule${description.rules.length === 1 ? '' : 's'}.`,
        description.warnings.length > 0 ? description.warnings.join('\n') : undefined,
        description.warnings.length > 3 ? `${number.format(description.warnings.length)} notes on this schema` : undefined,
      );
      lintSpec();
      if (options.thenCheck) runCheck();
    },
    (error) => {
      if (describing !== state.describing) return;
      // "Stop" was meant for the simulation that ran: the schema is still to be read.
      if (error.cancelled) schemaChanged({ ...options, again: true });
      else unread('This schema cannot be simulated as it is.', error.message);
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

// Folders that never hold the schemas of a package: what was installed or built from something else.
const PASSED_OVER = new Set(['node_modules', 'dist', 'build', '__pycache__']);
const PASSED_OVER_WORDS = 'hidden ones, node_modules, dist, build';
// No schema file is this large; a JSON file that is holds data.
const MAX_SCHEMA_BYTES = 64 * 1024 * 1024;
// How much JSON is read at once, lists (data) apart: of those, only the first characters are read.
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
// How long a dropped folder or file may take to answer before the walk goes on without it.
const WALK_PATIENCE = 20000;

/** Is this folder one to stay out of? Hidden ones (.git) and the ones above. The folder that was chosen itself never is. */
function passedOverFolder(name) {
  return name.startsWith('.') || PASSED_OVER.has(name);
}

/** Is the file at this path (folders and name, as chosen) one to leave alone without a look? */
function passedOver(path) {
  const segments = path.split('/');
  if (segments[segments.length - 1].startsWith('.')) return true;
  return segments.slice(1, -1).some(passedOverFolder);
}

/** Paths without the folders that all of them share, so that they read as they do inside the package. */
function sharedFolders(paths) {
  if (paths.length === 0) return '';
  let shared = paths[0].split('/').slice(0, -1);
  for (const path of paths) {
    const folders = path.split('/').slice(0, -1);
    let n = 0;
    while (n < shared.length && n < folders.length && shared[n] === folders[n]) n++;
    shared = shared.slice(0, n);
  }
  return shared.length > 0 ? `${shared.join('/')}/` : '';
}

/** `run` for every item, a few at a time, the answers in the order of the items. */
async function inBatches(items, size, run) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(run))));
  return out;
}

/**
 * The chosen JSON files as the library takes them. Of a list (data, however large) only the first
 * characters are read: enough to know that it is no schema. The rest is read whole, the smallest
 * first, for schema files are small and there is a limit to what is read at once.
 */
async function readFiles(json) {
  const peeked = await inBatches(json, 48, async (entry) => {
    try {
      const opening = (await entry.file.slice(0, 4096).text()).replace(/^﻿/, '').trimStart();
      return { ...entry, list: opening.startsWith('[') };
    } catch (error) {
      return { ...entry, error: String(error?.message ?? error) };
    }
  });
  let total = 0;
  const plan = peeked
    .slice()
    .sort((a, b) => a.file.size - b.file.size)
    .map((entry) => {
      if (entry.list || entry.error !== undefined) return entry;
      if (entry.file.size > MAX_SCHEMA_BYTES) return { ...entry, error: `${bytesText(entry.file.size)} is more than any schema file takes` };
      if (total + entry.file.size > MAX_TOTAL_BYTES) return { ...entry, error: 'there is more JSON here than this page reads at once' };
      total += entry.file.size;
      return entry;
    });
  return inBatches(plan, 24, async ({ path, file, list, error }) => {
    if (list) return { uri: path, schema: [] };
    if (error !== undefined) return { uri: path, error };
    try {
      return { uri: path, text: await file.text() };
    } catch (failure) {
      return { uri: path, error: String(failure?.message ?? failure) };
    }
  });
}

/** The `$id` that the text of a schema declares, where that can be told. */
function idOf(text) {
  try {
    const id = JSON.parse(text).$id;
    return typeof id === 'string' ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The loaded file whose place a single file takes: the one of the same name. A file that declares
 * another `$id` than the loaded one is another schema and is added; of several loaded files of
 * the name, the one with the same `$id` is meant.
 */
function placeOf(file) {
  if (state.files.some((known) => known.uri === file.uri)) return file.uri;
  const same = state.files.filter((known) => known.uri.split('/').pop() === file.uri);
  if (same.length === 0) return undefined;
  const id = typeof file.text === 'string' ? idOf(file.text) : undefined;
  const twins = id === undefined ? [] : same.filter((known) => idOf(known.text) === id);
  if (twins.length === 1) return twins[0].uri;
  if (same.length > 1) return undefined;
  const other = idOf(same[0].text);
  return id === undefined || other === undefined || id === other ? same[0].uri : undefined;
}

/** Loads are taken one after another, in the order they were asked for: none overtakes another. */
let loads = Promise.resolve();

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Settled when what is being loaded is not wanted any more. */
let superseded = deferred();

/**
 * Whatever is still being loaded was meant for the page as it was (an example was chosen since, or
 * everything removed): it is dropped, and does not keep the next load waiting.
 */
function supersedeLoads() {
  state.loading++;
  superseded.resolve();
  superseded = deferred();
}

/**
 * Take what was chosen or dropped, once whatever is still being taken is done. `gather` hands
 * over the files: { entries, others, skipped, unreadable }. They are meant for the page as it was
 * when they were chosen: when an example is chosen or everything removed in the meantime, they
 * are dropped.
 */
function load(gather) {
  const epoch = state.loading;
  const current = () => epoch === state.loading;
  const gone = superseded.promise;
  const work = async () => {
    if (!current()) return;
    const { entries, ...rest } = await gather();
    if (current()) await takeFiles(entries, rest, current);
  };
  loads = loads
    // A load that is not wanted any more is not waited for.
    .then(() => Promise.race([work(), gone]))
    .catch((error) => {
      if (current()) setStatus('schema-status', 'bad', 'The files could not be read.', String(error?.message ?? error));
    });
  return loads;
}

/**
 * Take the files: [{ path, file }], where a path with folders in it comes from a folder. A folder
 * replaces what is loaded; single files are added to it, or take the place of the loaded file of
 * their name. The schema files are picked out, and whatever else a folder holds (toy data, project
 * state, pages, tools) is passed over. `others` counts the files that were not handed over, and
 * `skipped` the folders that were not entered, and `unreadable` those that could not be read.
 * Nothing changes on the page unless there is something to take.
 */
async function takeFiles(entries, { others = 0, skipped = 0, unreadable = 0 } = {}, current = () => true) {
  // The same path twice (files of one name from two places, dropped together): the last one stands.
  const all = [...new Map(entries.map((entry) => [entry.path, entry])).values()];
  const allJson = all.filter((entry) => /\.json$/i.test(entry.path));
  const json = allJson.filter((entry) => !passedOver(entry.path));
  const unlooked = all.length - json.length + others;
  // A load that brings no schema leaves what is here as it is.
  const still = state.files.length > 0 ? ' What was loaded before is still here.' : '';
  const notRead = unreadable > 0 ? `${plural(unreadable, 'folder')} could not be read.` : '';
  if (json.length === 0) {
    const files = all.length + others;
    // Left alone for its own name (a hidden file), or for a folder it lies in.
    const inFolders = allJson.filter((entry) => entry.path.split('/').slice(1, -1).some(passedOverFolder)).length;
    let said;
    if (allJson.length > 0 && inFolders === 0) {
      said = `${allJson.length === 1 ? 'The only JSON file here is a hidden file (its name starts' : 'The only JSON files here are hidden files (their names start'} with a dot), and hidden files are passed over.`;
    } else if (allJson.length > 0) {
      said = `The JSON files you chose are all in folders that are passed over (${PASSED_OVER_WORDS})${inFolders < allJson.length ? ', or are hidden files themselves' : ''}. Choose the folder of the schemas itself.`;
    } else if (files === 0 && skipped === 0) {
      said = unreadable > 0 ? `${unreadable === 1 ? 'The folder' : 'The folders'} you chose could not be read.` : 'Nothing could be read from what you chose.';
    } else {
      said = `No .json files among the ${plural(files, 'file')} you chose${skipped > 0 ? `; ${plural(skipped, 'folder')} ${skipped === 1 ? 'was' : 'were'} not entered (${PASSED_OVER_WORDS})` : ''}. A schema package is made of JSON Schema files.${notRead === '' ? '' : ` ${notRead}`}`;
    }
    setStatus('schema-status', 'bad', said + still);
    return;
  }
  setStatus('schema-status', 'busy', `Reading ${plural(json.length, 'JSON file')}…`);
  const read = await readFiles(json);
  if (!current()) return;

  const own = state.exampleId === OWN;
  const fromFolder = json.some((entry) => entry.path.includes('/'));
  // Single files are added to what is loaded, and are sorted together with it: a file that reads
  // like nothing by itself is a schema when a loaded one refers to it.
  const adding = own && !fromFolder && state.files.length > 0;
  const files = adding ? read.map((file) => ({ ...file, uri: placeOf(file) ?? file.uri })) : read;
  const fresh = new Set(files.map((file) => file.uri));
  const beside = adding ? state.files.filter((known) => !fresh.has(known.uri)).map((known) => ({ uri: known.uri, text: known.text })) : [];
  let sorted;
  for (let attempt = 0; sorted === undefined; attempt++) {
    try {
      sorted = await engine.call('sort', { files: [...beside, ...files] });
    } catch (error) {
      if (!current()) return;
      // "Stop" was meant for the simulation that ran: the files are still to be sorted.
      if (error.cancelled && attempt < 2) continue;
      setStatus('schema-status', 'bad', `The files could not be sorted.${still}`, error.message);
      return;
    }
  }
  if (!current()) return;

  const texts = new Map(files.map((file) => [file.uri, file.text]));
  // A schema file that is not valid JSON is kept, to be put right in the editor below.
  const broken = sorted.ignored.filter((entry) => fresh.has(entry.uri) && entry.reason === 'invalid' && entry.wanted && typeof texts.get(entry.uri) === 'string');
  const taken = [...sorted.schemas.filter((uri) => fresh.has(uri)), ...broken.map((entry) => entry.uri)].sort();
  const left = sorted.ignored.filter((entry) => fresh.has(entry.uri) && !broken.includes(entry));
  const specs = sorted.specs.filter((uri) => fresh.has(uri));
  const shared = fromFolder ? sharedFolders(taken.length > 0 ? taken : json.map((entry) => entry.path)) : '';
  // The folder that was chosen, when it was one folder.
  const top = json[0].path.split('/')[0];
  const source = fromFolder && json.every((entry) => entry.path.startsWith(`${top}/`)) ? top : '';
  // Schema files are named as inside their package; whatever else, as inside the folder that was chosen.
  const short = (path) => (shared !== '' && path.startsWith(shared) ? path.slice(shared.length) : source !== '' ? path.slice(source.length + 1) : path);

  // A specification among the files goes to step 2 when it was chosen by itself, or when nothing of
  // the user's own is written there: nothing at all, what an example brought, or what came with the
  // folder that was loaded before.
  const written = own ? $('spec-text').value : '';
  const nothingWritten = written.trim() === '' || written.trim() === '{}' || written === state.cameWith;
  const alone = !fromFolder && json.length === 1;
  const spec = specs.length === 1 && (alone || nothingWritten) ? specs[0] : undefined;
  const ignored = left.filter((entry) => entry.reason !== 'spec').map((entry) => ({ name: short(entry.uri), reason: entry.reason, message: entry.message }));

  if (taken.length === 0 && spec === undefined) {
    const said = left.map((entry) => `${short(entry.uri)}: ${entry.message}`);
    // Not read (too large, or the browser would not hand it over) is another thing than read and found to be no schema.
    const unread = left.filter((entry) => entry.reason === 'unread').length;
    let what;
    if (unread === json.length) what = json.length === 1 ? 'That JSON file was not read' : `None of the ${number.format(json.length)} JSON files was read`;
    else what = json.length === 1 ? 'That JSON file is not a JSON Schema' : `None of the ${number.format(json.length)} JSON files is a JSON Schema${unread > 0 ? ` (${number.format(unread)} of them ${unread === 1 ? 'was' : 'were'} not read)` : ''}`;
    setStatus(
      'schema-status',
      'bad',
      `${what}.${specs.length === 1 ? ` To use the specification ${short(specs[0])}, choose that file by itself.` : ''}${still}`,
      said.slice(0, 8).join('\n') + (said.length > 8 ? `\n… and ${number.format(said.length - 8)} more` : ''),
    );
    return;
  }

  // There is something to take: from here on the page is the user's own.
  if (!own) chooseExample(OWN, true);
  let specName;
  if (spec !== undefined) {
    $('spec-text').value = texts.get(spec) ?? '';
    $('spec-text').scrollTop = 0;
    // As the editor holds it (its line ends are the editor's), and only as long as it is the
    // folder's: a specification that was chosen by itself is the user's own.
    state.cameWith = taken.length > 0 ? $('spec-text').value : null;
    const records = safeRecords($('spec-text').value);
    if (records !== undefined) $('sim-records').value = String(records);
    specName = short(spec);
  } else if (fromFolder && taken.length > 0 && state.cameWith !== null && written === state.cameWith && written.trim() !== '') {
    // The specification of the folder that is being replaced goes with it.
    state.cameWith = null;
    $('spec-text').value = '{}';
  }
  const otherSpecs = specs.filter((uri) => uri !== spec).map(short);

  if (taken.length === 0) {
    specChanged();
    if (state.files.length === 0) {
      setStatus('schema-status', 'warn', `${specName} is a specification: it was put into step 2. Now load the schema it is for.`);
      return;
    }
    // Said in the note on what was loaded, which the reading of the schema does not write over.
    state.load = { ...(state.load ?? { source: '', schemas: 0, ignored: [], others: 0 }), spec: specName, otherSpecs: [] };
    schemaChanged();
    return;
  }

  const loaded = taken.map((uri) => ({ uri: short(uri), text: texts.get(uri) ?? '' }));
  const replaced = [];
  if (adding) {
    for (const file of loaded) {
      const existing = state.files.findIndex((known) => known.uri === file.uri);
      if (existing >= 0) {
        state.files[existing] = file;
        replaced.push(file.uri);
      } else {
        state.files.push(file);
      }
    }
    state.files.sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));
    // The table that was picked stays picked.
    if (!state.files.some((file) => file.uri === state.root)) state.root = null;
    state.shown = Math.max(0, state.files.findIndex((file) => file.uri === loaded[0].uri));
  } else {
    state.files = loaded;
    state.root = null;
    state.roots = [];
    state.describedRoot = undefined;
    state.shown = 0;
    // The list of tables was of the files that were here.
    renderTables();
  }
  state.load = { source, schemas: loaded.length, added: adding, replaced, ignored, others: unlooked, unreadable, spec: specName, otherSpecs };
  clearResults();
  renderFiles();
  schemaChanged({ fromLoad: true, loaded: !adding });
}

/** The files of an <input type="file">, each with its path inside the folder that was chosen (if one was). */
function chosen(fileList) {
  return [...fileList].map((file) => ({ path: file.webkitRelativePath || file.name, file }));
}

/**
 * The JSON files of a dropped folder, however deep: people drop the root of a repository, not the
 * folder of the schemas. Hidden folders and node_modules are not entered (`walk.skipped` counts
 * them). Of whatever else the folder holds the count is enough (`walk.others`), as it is of what
 * the browser would not hand over; a folder that cannot be read is counted too (`walk.unreadable`).
 */
function walkEntry(entry, prefix, walk) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return false;
      done = true;
      resolve();
      return true;
    };
    const other = () => {
      if (finish()) walk.others++;
    };
    const unreadable = () => {
      if (finish()) walk.unreadable++;
    };
    // A reader that never answers (a folder on a drive that went away) does not hold the load up for good.
    const within = (lost) => {
      const timer = setTimeout(lost, WALK_PATIENCE);
      return () => clearTimeout(timer);
    };
    if (entry.isFile) {
      if (!/\.json$/i.test(entry.name) || entry.name.startsWith('.')) other();
      else {
        const answered = within(other);
        entry.file(
          (file) => {
            answered();
            if (finish()) walk.files.push({ path: prefix + entry.name, file });
          },
          () => {
            answered();
            other();
          },
        );
      }
    } else if (entry.isDirectory && prefix !== '' && passedOverFolder(entry.name)) {
      walk.skipped++;
      resolve();
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const next = () => {
        // A folder is read a batch at a time, until a batch comes back empty.
        const answered = within(unreadable);
        reader.readEntries(
          (batch) => {
            answered();
            if (done) return;
            if (batch.length === 0) finish();
            else Promise.all(batch.map((child) => walkEntry(child, `${prefix}${entry.name}/`, walk))).then(next);
          },
          () => {
            answered();
            unreadable();
          },
        );
      };
      next();
    } else {
      resolve();
    }
  });
}

/** What was dropped on the page: folders are walked, files taken as they are. */
function takeDrop(event) {
  const transfer = event.dataTransfer;
  if (!transfer) return;
  // The entries must be asked for while the drop is being handled.
  const entries = [...(transfer.items ?? [])].map((item) => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null)).filter(Boolean);
  if (entries.length > 0) {
    load(async () => {
      // What was dropped may be the root of a repository: say that it is being looked through.
      setStatus('schema-status', 'busy', 'Looking through what you dropped…');
      const walk = { files: [], others: 0, skipped: 0, unreadable: 0 };
      await Promise.all(entries.map((entry) => walkEntry(entry, '', walk)));
      return { entries: walk.files, others: walk.others, skipped: walk.skipped, unreadable: walk.unreadable };
    });
  } else if (transfer.files?.length) {
    const files = chosen(transfer.files);
    load(async () => ({ entries: files }));
  }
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
  if (state.files.length === 0) {
    list.replaceChildren();
    setStatus('spec-status', '', '');
    return;
  }
  let spec;
  try {
    spec = readSpec();
  } catch (error) {
    list.replaceChildren();
    setStatus('spec-status', 'bad', error.message);
    return;
  }
  if (descriptionKey(spec) !== state.describedWith) {
    // The specification now names another table, or gives codes another meaning: read the schema
    // again first. Also when the last reading came to nothing: the table it named may be right now.
    // (The change itself was counted when it was made.)
    schemaChanged({ counted: true });
    return;
  }
  if (!state.description) {
    // There is nothing to hold the specification against.
    list.replaceChildren();
    setStatus('spec-status', '', '');
    return;
  }
  let schemas;
  try {
    schemas = readSchemas();
  } catch (error) {
    list.replaceChildren();
    setStatus('spec-status', 'bad', error.message);
    return;
  }
  engine.call('lint', { schemas, spec, root: state.root ?? undefined }).then(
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
      if (revision !== state.revision) return;
      if (error.cancelled) {
        // "Stop" was meant for the simulation that ran.
        lintSpec();
        return;
      }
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
  // A check that is still running was of what was here: its answer is not shown.
  state.checking++;
  $('report').hidden = true;
  $('report').removeAttribute('srcdoc');
  $('open-report').hidden = true;
  $('save-report').hidden = true;
  $('result').hidden = true;
  setStatus('check-status', '', '');
  setStatus('sim-status', '', '');
}

/** How many checks are running: the button waits for the last of them. */
let checksRunning = 0;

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
  const checking = ++state.checking;
  const changed = 'The schema or the specification changed while this was checked. Check again.';
  const records = Math.min(Math.max(Number($('pilot-records').value) || 2000, 100), 50000);
  const planned = Number($('sim-records').value) || undefined;
  const button = $('run-check');
  checksRunning++;
  button.disabled = true;
  setStatus('check-status', 'busy', `Simulating a pilot of ${number.format(records)} records…`);
  const started = performance.now();
  engine
    .call('check', { schemas, spec, root: state.root ?? undefined, seed: readSeed(), records, planned, title: state.description?.title })
    .then(
      (report) => {
        // Only the latest check has the word, and it always ends with one.
        if (checking !== state.checking) return;
        if (revision !== state.revision) {
          setStatus('check-status', 'warn', changed);
          return;
        }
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
        if (checking !== state.checking) return;
        if (error.cancelled) setStatus('check-status', 'warn', 'Stopped.');
        else if (revision !== state.revision) setStatus('check-status', 'warn', changed);
        else setStatus('check-status', 'bad', 'The check could not run.', error.message);
      },
    )
    .finally(() => {
      if (--checksRunning === 0) button.disabled = false;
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
  const input = { schemas, spec, root: state.root ?? undefined, seed: readSeed(), records };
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
      // Named now for what it holds: the page may show another table by the time it is downloaded.
      state.last = { input, bytes: result.bytes, result, name: slug() };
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
  const name = `${last.name}-simulated.${EXTENSION[format]}`;
  if (format === 'parquet') {
    download(new Blob([last.bytes], { type: MIME.parquet }), name);
    $('download-note').textContent = `${name} · ${bytesText(last.bytes.byteLength)}`;
    return;
  }
  setBusy(true);
  $('download-note').textContent = `Writing ${format.toUpperCase()}…`;
  // Once the records are cleared away (another schema, another table), nothing more is said of them.
  const progress = (written) => {
    if (state.last === last) showProgress(written);
  };
  engine.call('simulate', { ...last.input, format }, progress).then(
    (result) => {
      setBusy(false);
      // The records were cleared away meanwhile (another schema, another table): nothing to hand over.
      if (state.last !== last) return;
      setStatus('sim-status', 'ok', `${number.format(last.result.records)} valid records, seed ${last.result.seed}.`);
      download(new Blob([result.bytes], { type: MIME[format] }), name);
      $('download-note').textContent = `${name} · ${bytesText(result.bytes.byteLength)}`;
    },
    (error) => {
      setBusy(false);
      if (state.last !== last) return;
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
    // The change counts from the keystroke; the reading that follows it does not count it again.
    state.revision++;
    markStale();
    schemaTimer = setTimeout(() => schemaChanged({ counted: true }), 500);
  });
  $('variable-filter').addEventListener('input', renderDescription);

  for (const id of ['pick-files', 'pick-folder']) {
    $(id).addEventListener('change', (event) => {
      const entries = chosen(event.target.files);
      // Emptied, so that choosing the same files again is a change again.
      event.target.value = '';
      load(async () => ({ entries }));
    });
  }
  $('clear-files').addEventListener('click', () => {
    state.files = [];
    state.shown = 0;
    state.root = null;
    state.load = null;
    supersedeLoads();
    // The specification that came with the folder goes with it; what was written here stays.
    if (state.cameWith !== null && $('spec-text').value === state.cameWith) $('spec-text').value = '{}';
    state.cameWith = null;
    $('schema-files').open = false;
    clearResults();
    renderFiles();
    schemaChanged();
  });
  $('table-select').addEventListener('change', (event) => {
    state.root = event.target.value;
    const index = state.files.findIndex((file) => file.uri === state.root);
    if (index >= 0) state.shown = index;
    clearResults();
    renderFiles();
    schemaChanged();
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
  // Files and folders can be dropped anywhere on the page: a veil shows that they will be taken.
  const veil = $('drop-veil');
  const drop = $('drop');
  const carriesFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
  window.addEventListener('dragenter', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    veil.hidden = false;
    drop.classList.add('over');
  });
  window.addEventListener('dragover', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  const lift = () => {
    veil.hidden = true;
    drop.classList.remove('over');
  };
  veil.addEventListener('dragleave', (event) => {
    if (event.target === veil) lift();
  });
  // Whatever becomes of the drag, the veil does not stay.
  veil.addEventListener('click', lift);
  window.addEventListener('dragend', lift);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') lift();
  });
  window.addEventListener('drop', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    lift();
    takeDrop(event);
  });

  $('spec-text').addEventListener('input', specChanged);
  $('spec-example').addEventListener('click', () => {
    const example = currentExample();
    if (example) setSpecText(example.spec);
  });
  $('spec-empty').addEventListener('click', () => setSpecText('{}'));
  const writeTemplate = () => {
    let schemas;
    try {
      schemas = readSchemas();
    } catch (error) {
      setStatus('spec-status', 'bad', error.message);
      return;
    }
    setStatus('spec-status', 'busy', 'Writing the template…');
    const describing = state.describing;
    engine.call('template', { schemas, root: state.root ?? state.description?.root, records: Number($('sim-records').value) || 1000 }).then(
      (template) => {
        // Written for the schema as it was: for another one by now, it is not put into the editor.
        if (describing === state.describing) {
          setSpecText(tidy(template));
          // It is of these files (it names their table): unless it is changed, it goes when they go.
          if (state.exampleId === OWN) state.cameWith = $('spec-text').value;
        } else setStatus('spec-status', 'warn', 'The schema changed while the template was written. Ask for it again.');
      },
      (error) => {
        // "Stop" was meant for the simulation that ran: the template is still wanted, for the schema as it is.
        if (error.cancelled && describing === state.describing) writeTemplate();
        else if (error.cancelled) lintSpec();
        else setStatus('spec-status', 'bad', 'No template could be written for this schema.', error.message);
      },
    );
  };
  $('spec-template').addEventListener('click', writeTemplate);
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
  // Files that were dropped while the examples were fetched are still taken: they bring up the
  // page for a schema of one's own when they are read.
  chooseExample(first, true);
}

start();
