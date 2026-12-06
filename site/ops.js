// What the page asks of the library. These run in a worker (worker.js) so that the page stays
// responsive while records are simulated, or on the page itself where module workers are missing.
import * as S from './schemasim.browser.js';

export const version = S.version;

/** The last simulator, kept so that downloading the same data in another format does not start over. */
let cached = { key: '', simulator: null };

/**
 * The table to work on, among those the schema files describe: the one picked on the page; else
 * the one the specification names ("root", when that is text: anything else there is reported as
 * a mistake in the specification and decides nothing); else, when the files describe several, the
 * largest. Every operation decides this the same way, so that what is described is what is simulated.
 */
function tableOf(input, set) {
  if (typeof input.root === 'string' && input.root !== '') return input.root;
  if (input.spec && typeof input.spec === 'object' && typeof input.spec.root === 'string') return undefined;
  const roots = set.findRoots();
  return roots.length > 1 ? roots[0].uri : undefined;
}

function options(input) {
  const set = new S.SchemaSet(input.schemas);
  const out = { schemas: set, spec: input.spec ?? {} };
  const root = tableOf(input, set);
  if (root !== undefined) out.root = root;
  if (input.seed !== undefined && input.seed !== null && input.seed !== '') out.seed = input.seed;
  return out;
}

function simulatorFor(input) {
  const key = JSON.stringify([input.schemas, input.spec ?? {}, input.seed ?? null, input.root ?? null]);
  if (cached.key !== key) {
    cached = { key: '', simulator: null };
    cached = { key, simulator: S.createSimulator(options(input)) };
  }
  return cached.simulator;
}

export const ops = {
  /**
   * Sort the JSON files of a folder: which are schema files, which hold a specification, and what
   * was passed over (toy data, project state…) with the reason. Nothing here fails on a file.
   */
  sort(input) {
    const sorted = S.readSchemaPackage(input.files);
    return {
      schemas: sorted.documents.map((document) => document.uri),
      specs: sorted.specs.map((spec) => spec.uri),
      ignored: sorted.ignored,
    };
  },

  /**
   * What the schema says: variables, their codes and what kind each is, rules. With it, the tables
   * the files describe (`roots`) and how the one described came to be it (`how`): picked on the
   * page, named by the specification (`asked`: it names one; `named`: the table that is; `fits`:
   * how many documents the name fits when it fits several), the largest of several (`auto`), or
   * the only one. `tried` is the table that was read, where one was chosen for the reading. A
   * table that cannot be read comes back as a `problem`, so that another can still be chosen.
   */
  describe(input) {
    const spec = {};
    if (input.spec && typeof input.spec === 'object') {
      if (input.spec.kinds !== undefined) spec.kinds = input.spec.kinds;
      // Only text names a table; anything else under "root" is for the specification's own report.
      if (typeof input.spec.root === 'string') spec.root = input.spec.root;
    }
    const set = new S.SchemaSet(input.schemas);
    const roots = set.findRoots();
    const picked = typeof input.root === 'string' && input.root !== '';
    const asked = spec.root !== undefined;
    const how = picked ? 'picked' : asked ? 'spec' : roots.length > 1 ? 'auto' : 'only';
    const root = tableOf({ root: input.root, spec }, set);
    // The table the specification names, to say so when another one was picked on the page.
    let named;
    let fits = 0;
    if (asked) {
      try {
        named = set.selectRoot(spec.root).candidate.uri;
      } catch (error) {
        // A "root" that names nothing, or several documents at once, is said beside the list of tables.
        const matches = error?.details?.matches;
        if (Array.isArray(matches)) fits = matches.length;
      }
    }
    const about = { roots, how, named, asked, fits, tried: root };
    try {
      return { description: S.describe(root === undefined ? { schemas: set, spec } : { schemas: set, spec, root }), ...about };
    } catch (error) {
      return { description: null, problem: plainError(error), ...about };
    }
  },

  /** A specification that spells out every default. */
  template(input) {
    return S.specTemplate({ ...options({ schemas: input.schemas, root: input.root }), records: input.records ?? 1000 });
  },

  /** Problems that can be seen without simulating anything. */
  lint(input) {
    const simulator = new S.Simulator({ ...options(input), lenient: true, calibrationRecords: 0 });
    // The variables the specification says something about, wherever it says it (variables, missing, joint,
    // correlations): the same count the check report gives as "specified".
    const notes = simulator.applied.notes;
    let mentioned = 0;
    let total = 0;
    for (const target of simulator.applied.registry.targets.values()) {
      const variable = target.isVariable ? target.scope.model.variables[target.owner] : undefined;
      if (variable?.forbidden) continue;
      total++;
      if (notes.has(target.path)) mentioned++;
    }
    return { issues: simulator.issues, mentioned, total };
  },

  /** The pilot simulation and its report. */
  check(input) {
    const report = S.check({ ...options(input), records: input.records ?? 2000, planned: input.planned });
    return {
      ok: report.ok,
      counts: report.counts,
      issues: report.issues,
      generation: report.generation,
      html: S.renderReportHtml(report, { title: input.title }),
    };
  },

  /** Simulate and encode as a file. */
  async simulate(input, progress) {
    const started = performance.now();
    const simulator = simulatorFor(input);
    const prepared = performance.now();
    const retriedBefore = simulator.diagnostics.retried;
    const bytes = await simulator.encode(input.format, {
      records: input.records,
      onProgress: (written, total) => progress?.({ written, total }),
    });
    const finished = performance.now();
    return {
      bytes,
      format: input.format,
      records: input.records,
      columns: simulator.columns().map((column) => column.name),
      seed: simulator.seed,
      retried: simulator.diagnostics.retried - retriedBefore,
      prepareMs: prepared - started,
      writeMs: finished - prepared,
    };
  },
};

/** An error as plain data, so that it survives the trip out of a worker. */
export function plainError(error) {
  const out = { message: error instanceof Error ? error.message : String(error) };
  if (error && typeof error === 'object') {
    if (typeof error.code === 'string') out.code = error.code;
    const issues = error.details && Array.isArray(error.details.issues) ? error.details.issues : undefined;
    if (issues) out.issues = issues;
  }
  return out;
}
