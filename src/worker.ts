/** Worker thread of `simulateToParts`: writes one part file and reports progress. */
import { parentPort, workerData } from 'node:worker_threads';
import { SchemaSimError } from './errors.js';
import { runPart, type PartJob } from './node/files.js';

const port = parentPort;
if (port) {
  let last = 0;
  runPart(workerData as PartJob, (written) => {
    const now = Date.now();
    if (now - last < 150) return;
    last = now;
    port.postMessage({ type: 'progress', written });
  }).then(
    (result) => port.postMessage({ type: 'done', result: { ...result, issues: [] } }),
    (error: unknown) =>
      port.postMessage({
        type: 'error',
        code: error instanceof SchemaSimError ? error.code : 'unknown',
        message: error instanceof Error ? error.message : String(error),
      }),
  );
}
