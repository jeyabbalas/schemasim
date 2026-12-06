#!/usr/bin/env node
/** The `schemasim` command. */
import { main } from './node/cli.js';

// A reader that stops early (`schemasim simulate … | head`) is not an error.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

main(process.argv.slice(2)).then(
  (status) => {
    process.exitCode = status;
  },
  (error: unknown) => {
    process.stderr.write(`schemasim: unexpected failure: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\nPlease report this at https://github.com/jeyabbalas/schemasim/issues\n`);
    process.exitCode = 70;
  },
);
