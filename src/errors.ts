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
    /** `cause`: the error this one was made from, when something failed that schemasim did not foresee. */
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/**
 * The last resort for input that breaks something schemasim did not foresee: whatever was
 * thrown comes out as a `SchemaSimError` that says what was being done, with the original as
 * its `cause`. A `SchemaSimError` passes through unchanged.
 */
export function asSchemaSimError(error: unknown, code: ErrorCode, doing: string): SchemaSimError {
  if (error instanceof SchemaSimError) return error;
  const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return new SchemaSimError(code, `${doing}: ${reason}`, undefined, { cause: error });
}
