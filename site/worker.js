// The worker of the demo page: runs the library off the main thread.
import { ops, plainError } from './ops.js';

self.onmessage = async (event) => {
  const { id, op, input } = event.data;
  try {
    const run = ops[op];
    if (!run) throw new Error(`Unknown operation "${op}".`);
    const result = await run(input, (progress) => self.postMessage({ id, progress }));
    const transfer = result && result.bytes instanceof Uint8Array ? [result.bytes.buffer] : [];
    self.postMessage({ id, result }, transfer);
  } catch (error) {
    self.postMessage({ id, error: plainError(error) });
  }
};

self.postMessage({ ready: true });
