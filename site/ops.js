// What the page asks of the library. These run in a worker (worker.js) so that the page stays
// responsive while records are simulated, or on the page itself where module workers are missing.
import * as S from './schemasim.browser.js';

export const version = S.version;

/** The last simulator, kept so that downloading the same data in another format does not start over. */
let cached = { key: '', simulator: null };

function options(input) {
  const out = { schemas: input.schemas, spec: input.spec ?? {} };
  if (input.seed !== undefined && input.seed !== null && input.seed !== '') out.seed = input.seed;
  return out;
}

function simulatorFor(input) {
  const key = JSON.stringify([input.schemas, input.spec ?? {}, input.seed ?? null]);
  if (cached.key !== key) {
    cached = { key: '', simulator: null };
    cached = { key, simulator: S.createSimulator(options(input)) };
  }
  return cached.simulator;
}

export const ops = {
  /** What the schema says: variables, their codes and what kind each is, rules. */
  describe(input) {
    const spec = {};
    if (input.spec && typeof input.spec === 'object') {
      if (input.spec.kinds !== undefined) spec.kinds = input.spec.kinds;
      if (input.spec.root !== undefined) spec.root = input.spec.root;
    }
    return S.describe({ schemas: input.schemas, spec });
  },

  /** A specification that spells out every default. */
  template(input) {
    return S.specTemplate({ schemas: input.schemas, records: input.records ?? 1000 });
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
