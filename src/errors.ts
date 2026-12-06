/** Error types thrown by schemasim. Every message is written for the person running the simulation. */

/** What went wrong, coarsely: lets callers (and the CLI) react without parsing messages. */
export type ErrorCode =
  /** The JSON Schemas could not be loaded, resolved or understood. */
  | 'schema'
  /** The simulation spec (summary statistics) is invalid. */
  | 'spec'
  /** Records satisfying the schema could not be produced. */
  | 'generation'
  /** A file could not be read or written. */
  | 'io'
  /** The API or CLI was called with invalid arguments. */
  | 'usage';

export class SchemaSimError extends Error {
  override readonly name = 'SchemaSimError';
  constructor(
    readonly code: ErrorCode,
    message: string,
    /** Structured context, e.g. the list of candidate index schemas or spec issues. */
    readonly details?: unknown,
  ) {
    super(message);
  }
}
