/**
 * schemasim — simulate valid tabular datasets from a JSON Schema and, optionally, summary
 * statistics.
 *
 * Everything exported here runs in the browser and in Node.js. Reading schema packages from
 * disk, writing to files and the command line live in `schemasim/node`.
 *
 * @example
 * import { simulate, check, renderReportText } from 'schemasim';
 *
 * const schemas = [{ uri: 'cohort.schema.json', schema }];
 * const spec = { variables: { age: { mean: 56, sd: 11 }, sex: { probabilities: { 1: 0.45, 2: 0.55 } } } };
 * console.log(renderReportText(check({ schemas, spec })));   // look before you simulate
 * const records = simulate({ schemas, spec, records: 500, seed: 7 });
 */

export { version } from './version.js';

// Simulating
export { LARGE_TABLE, Simulator, createSimulator, preferredFormat, simulate } from './simulate.js';
export type { BatchOptions, SimulatorOptions } from './simulate.js';

// Checking a specification before simulating
export { buildReport as checkSimulator, check } from './check/report.js';
export type {
  CheckOptions,
  CheckReport,
  CorrelationReport,
  Flag,
  GenerationReport,
  LevelReport,
  NumericReport,
  RuleReport,
  VariableReport,
  VariableType,
} from './check/report.js';
export { renderReportText } from './check/text.js';
export type { TextOptions } from './check/text.js';
export { renderReportHtml } from './check/html.js';
export type { HtmlOptions } from './check/html.js';

// Reading a schema the way the simulator does, and starting a specification from it
export { describe, describeSimulator, renderDescriptionText } from './describe.js';
export type { LevelDescription, RangeDescription, RuleDescription, SchemaDescription, VariableDescription } from './describe.js';
export { SPEC_SCHEMA_URL, specTemplate } from './template.js';
export type { TemplateOptions } from './template.js';

// The specification format
export type {
  CaseSpec,
  Condition,
  CorrelationSpec,
  CountModel,
  CountSpec,
  DistributionName,
  DistributionSpec,
  JointSpec,
  LatentSpec,
  Level,
  LinearModel,
  LogisticModel,
  MissingModel,
  MissingSpec,
  MissingVariableSpec,
  ModelSpec,
  MultinomialModel,
  OrdinalModel,
  Quantity,
  SimulationSpec,
  SurvivalModel,
  Term,
  ValueTest,
  VariableSpec,
} from './spec/types.js';
export { formatIssue } from './spec/issues.js';
export type { Issue, Severity } from './spec/issues.js';

// Output
export { FORMATS, MemorySink, createTableWriter, encodeTable, fileExtension, formatFromPath, inferColumns, isFormat, mimeType } from './io/index.js';
export type { Column, ColumnType, Format, Sink, TableWriter, WriterOptions } from './io/index.js';

// Schemas, values and errors
export { SchemaSet } from './schema/resolve.js';
export type { RootCandidate, SchemaDocument } from './schema/resolve.js';
// Sorting the files of a folder into the schema set and the rest
export { looksLikeSchema, looksLikeSpec, readSchemaPackage, withoutSharedFolders } from './schema/package.js';
export type { IgnoredFile, PackageFile, SchemaPackage } from './schema/package.js';
export type { ValidationIssue } from './schema/validate.js';
export type { ValueKind } from './schema/kinds.js';
export type { Json, JsonObject, SchemaNode } from './json.js';
export { SchemaSimError } from './errors.js';
export type { ErrorCode } from './errors.js';
