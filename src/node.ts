/**
 * schemasim for Node.js: everything in `schemasim`, plus reading schema packages from disk and
 * simulating straight to files.
 *
 * @example
 * import { loadSchemas, loadSpec, simulateToFile } from 'schemasim/node';
 *
 * await simulateToFile({
 *   schemas: await loadSchemas('schemas/'),
 *   spec: await loadSpec('cohort.spec.json'),
 *   records: 1_000_000,
 *   output: 'cohort.parquet',
 * });
 */
export * from './index.js';
export { createFileSink } from './io/node.js';
export type { FileSink } from './io/node.js';
export { loadSchemaPackage, loadSchemas } from './node/load.js';
export { loadSpec, partPaths, simulateToFile, simulateToParts } from './node/files.js';
export type { FileOptions, FileResult, PartsOptions } from './node/files.js';
export { main as runCli } from './node/cli.js';
export type { CliStreams } from './node/cli.js';
