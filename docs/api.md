# API and command-line reference

- [Entry points](#entry-points)
- [Simulating](#simulating)
- [Checking a specification](#checking-a-specification)
- [Describing a schema and starting a specification](#describing-a-schema-and-starting-a-specification)
- [Writing files](#writing-files)
- [Node.js: schema packages and files on disk](#nodejs-schema-packages-and-files-on-disk)
- [Errors](#errors)
- [Command line](#command-line)

Types ship with the package; this page names the pieces and says what they are for. The format of a specification has [its own reference](specification.md).

## Entry points

| Import | Contains | Runs in |
|---|---|---|
| `schemasim` | everything on this page except the Node.js section | browsers, Node.js, workers |
| `schemasim/node` | the above, plus reading schema packages and writing files | Node.js 22 or later |
| `schemasim/browser` | the main entry as one self-contained, minified file | browsers without a build step |
| `schemasim/spec.schema.json` | the JSON Schema of the specification format | |

The main entry does not touch the file system or the network. Schemas go in as parsed JSON:

```ts
interface SchemaDocument {
  uri: string;      // where it came from: a file path, a URL, any label such as "categories/diet.json"
  schema: unknown;  // the parsed JSON Schema
}
```

Give every file of the package: the index schema (the one with `"type": "array"`) and each file it refers to. A `$ref` is resolved against the `$id` of the file it is in, or against its `uri` when it has no `$id`. When the set holds more than one index schema, `root` says which to simulate.

## Simulating

```ts
import { createSimulator, simulate } from 'schemasim';

const records = simulate({ schemas, spec, records: 500 });   // one call

const simulator = createSimulator({ schemas, spec, seed: 7 });
simulator.records(1000);          // an array of 1,000 records
simulator.records(1000, 5000);    // records 5000 to 5999 of the same dataset
simulator.record(41);             // record number 41 alone
```

### `createSimulator(options)` and `new Simulator(options)`

| Option | Default | Meaning |
|---|---|---|
| `schemas` | required | the schema documents, or a `SchemaSet` |
| `spec` | none | the [specification](specification.md) |
| `root` | the only index schema | which index schema: a file name, `$id` or title |
| `seed` | the specification's, else 1 | number or text; the same seed gives the same data. A number and the same digits as text are different seeds (`5` and `"5"`) |
| `validate` | `true` | prove every record valid against the schema before returning it |
| `assertFormats` | `false` | treat `format` (date, email) as a constraint, which JSON Schema 2020-12 does not by default |
| `lenient` | `false` | carry on when the specification has errors, ignoring the entries concerned; they are listed in `simulator.issues` |
| `maxAttempts` | 200 | attempts per record before giving up |
| `calibrationRecords` | 4000 | size of the pilot that fits models given a `prevalence` or `mean` |

Building a simulator reads the schema, applies the specification and fits the models that ask for an overall figure. It throws a [`SchemaSimError`](#errors) when the schema cannot be used or the specification has errors. Build it once and draw from it as often as you like.

### Methods

| Member | Returns | |
|---|---|---|
| `records(count?, start?)` | `JsonObject[]` | `count` defaults to the specification's `records`, else 100; with `start`, the next `count` records of a dataset that already has `start` |
| `record(index)` | `JsonObject` | one record by its number (from 0); a number the table cannot have is a `usage` error |
| `batches(count?, { batchSize?, start?, total? })` | a generator of `JsonObject[]` | batches of 1,000 unless told otherwise; memory stays flat. `total` is the size of the whole dataset when the records are one piece of it: `minItems` and `maxItems` are then judged on the whole |
| `encode(format, { records?, … })` | `Promise<Uint8Array>` | the bytes of a file, held in memory: for small tables |
| `write(format, sink, { records?, onProgress?, … })` | `Promise<number>` | streams to a [sink](#writing-files); returns the number written |
| `columns()` | `Column[]` | the columns of the table with their storage types |
| `isValid(record)`, `explain(record)` | `boolean`, `ValidationIssue[]` | validate any record against the schema; `explain` says why it fails |
| `issues` | `Issue[]` | warnings about the specification (and its errors, when `lenient`) |
| `defaultRecords` | `number` | the specification's `records`, else 100, or as near to 100 as the table can be |

**Record *k* is a function of the seed and of *k*.** It does not depend on how many records are requested, in what batches, or from which starting point. That is what makes a run reproducible, resumable (`start`) and parallel: any split of the record numbers over processes gives the same dataset.

A variable that must differ in every record (an identifier with `x-role: "primary key"`, or `unique: true`) limits the size of the dataset to the number of values its pattern allows. Asking for more is an error that says so.

A table whose rows must all differ (`uniqueItems`) and that has no identifier to guarantee it compares its rows with one another when few rows are possible. A later `start`, a single `record(k)` or one part of a split run then first draws the records before it: the dataset is the same, at the cost of drawing those records.

`preferredFormat(records)` returns `'parquet'` from `LARGE_TABLE` (100,000) records on and `'json'` below. The command line follows it when no format is named.

## Checking a specification

```ts
import { check, renderReportHtml, renderReportText } from 'schemasim';

const report = check({ schemas, spec, records: 2000, planned: 5_000_000 });
if (!report.ok) console.error(report.issues);
console.log(renderReportText(report));
const page = renderReportHtml(report);     // a self-contained HTML document
```

`check(options)` takes the simulator's options and three of its own:

| Option | Default | Meaning |
|---|---|---|
| `records` | 2000 | size of the pilot sample |
| `planned` | the specification's `records` | the size of the run you intend: the time estimate is for it, and a table that cannot have that many records is reported as an error |
| `sample` | 5 | simulated records kept in the report as examples |

The report is plain data (it survives `JSON.stringify`):

| Field | |
|---|---|
| `ok` | no errors: simulating with the same options, and the planned number of records, would not throw |
| `counts` | `{ variables, specified, errors, warnings }`; `specified` counts the variables the specification mentions |
| `issues` | errors and warnings, each with `severity`, `code`, `path`, `message` and often `hint` |
| `variables` | per variable: what was specified, the simulated levels or summary statistics and histogram, the shares that are "not applicable" and missing, `mentioned` (whether the specification says anything about the variable), and `flags` where asked and simulated differ by more than chance |
| `rules` | the rules of the schema and how often each applied in the pilot |
| `correlations` | asked against simulated, per pair |
| `order` | the order in which variables are drawn |
| `generation` | speed, the records that needed a second attempt (`retried`) and where that arose, the time estimate |
| `sample` | a few records |

**`check()` never throws.** A schema that cannot be read, a number of records the table cannot have, or anything nobody foresaw is an error issue with the message that simulating would throw.

`renderReportText(report, { all?, barWidth? })` gives the text the command line prints; `renderReportHtml(report, { title?, specifiedOnly? })` a page with a chart per variable that needs no network. The text lists the variables the specification mentions and those that raised a remark, unless `all` is set; `specifiedOnly` makes the page do the same. `checkSimulator(simulator, options)` builds the report from a simulator you already have. `formatIssue(issue)` gives one issue as a line of text.

## Describing a schema and starting a specification

```ts
import { describe, renderDescriptionText, specTemplate } from 'schemasim';

const description = describe({ schemas });
// description.variables: path, title, type, unit, role, levels (with the kind of each code), ranges, byDefault
// description.rules: type, when (the variables a rule reads), decides, comment
console.log(renderDescriptionText(description));

const template = specTemplate({ schemas, records: 1000 });   // a specification stating every default
```

`describe` is the way to learn the names a specification must use and how each code was read (answer, "not applicable", missing). `specTemplate` returns a specification that changes nothing: every entry states the default, with notes on the codes, ready to be edited. `{ bare: true }` leaves the notes out. A list whose length a rule of the schema ties to another variable gets a note in place of a `count`, because its default follows the rule record by record. `records` is as many as asked, within what the table can have.

## Writing files

| Format | `Format` | MIME type |
|---|---|---|
| JSON (an array) | `'json'` | `application/json` |
| NDJSON (a record per line) | `'ndjson'` | `application/x-ndjson` |
| CSV, TSV | `'csv'`, `'tsv'` | `text/csv`, `text/tab-separated-values` |
| Excel | `'xlsx'` | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` |
| Parquet | `'parquet'` | `application/vnd.apache.parquet` |

Options, each read by the formats it applies to: `indent` (JSON), `sheetName` (Excel, default `data`), `compression` (`'snappy'` or `'none'`, Parquet), `rowGroupSize` (Parquet), `metadata` (key-value pairs in the Parquet footer).

A **sink** is where bytes go. Anything with a `write(chunk)` method will do, and returning a promise from it applies back-pressure:

```ts
interface Sink {
  write(chunk: Uint8Array): void | Promise<void>;
  close?(): void | Promise<void>;
}
```

`MemorySink` collects the chunks (`sink.bytes()`); `createFileSink(path)` from `schemasim/node` writes to disk, and its `discard()` gives up a file that could not be finished. `simulator.write` closes the sink when it is done, and also when it fails. In a browser, a sink over a `FileSystemWritableFileStream` writes a large table straight to a file the user picked.

The writers are usable on their own, for records from anywhere:

```ts
import { createTableWriter, encodeTable, inferColumns, MemorySink } from 'schemasim';

const columns = inferColumns(rows);                       // or simulator.columns()
const bytes = await encodeTable('parquet', rows, columns);

const writer = createTableWriter('csv', sink, columns);
await writer.write(batch);                                // as often as needed
await writer.close();
```

`FORMATS`, `isFormat(text)`, `formatFromPath(path)`, `fileExtension(format)` and `mimeType(format)` are the small helpers around the format names.

How values are written:

- Nested values are native lists and structs in Parquet, and JSON text in a cell of CSV, TSV and Excel.
- A column that mixes numbers and text (a measurement with text codes such as `"UNKNOWN"`) is a JSON column in Parquet: readers that know the JSON logical type give the numbers and texts back as they were, others show JSON text.
- `null` and a property that is left out are distinct in JSON and NDJSON, and one empty state everywhere else.
- CSV, TSV and Excel cannot tell an empty text from an empty cell.
- An Excel sheet holds at most 1,048,575 records under its header row; asking for more is an error.

## Node.js: schema packages and files on disk

```ts
import { loadSchemas, loadSpec, simulateToFile, simulateToParts } from 'schemasim/node';

const schemas = await loadSchemas('schemas/');             // a folder, or the index file
const spec = await loadSpec('study.spec.json');

const result = await simulateToFile({ schemas, spec, records: 50_000, output: 'study.parquet' });
// { path, format, records, start, bytes, milliseconds, retried, issues }

const parts = await simulateToParts({ schemas, spec, records: 20_000_000, output: 'study.parquet', parts: 8 });
// study.part-0001-of-0008.parquet … written by parallel worker threads
```

- `loadSchemas(path)` reads every `.json` file of a folder that is a JSON Schema, or an index file together with the files it refers to. References that are not relative paths are looked up by `$id` among the schema files around the index, up to two folders above it; other tables lying there are left out. A specification is not taken for a schema, so it may sit in the same folder.
- `simulateToFile(options)` takes the simulator's options and `output`, `format` (when the extension does not say), `records`, `start`, `onProgress(written, total)` and `writer` (the options of the format). A format that does not exist, a writer option out of range and more records than the format holds are `usage` errors. When a table cannot be finished, the incomplete file is removed, so a truncated file never passes for the dataset.
- `simulateToParts(options)` adds `parts` and `workers` (default: one per processor). The parts together are exactly the dataset that one file would have held: `minItems` and `maxItems` are judged on the whole, and rows that must differ are different across the parts. `partPaths(output, parts)` gives their names.
- `runCli(argv)` runs the command line and resolves to its exit status.

## Errors

Everything schemasim throws on purpose is a `SchemaSimError` with a message written for the person running the simulation, and a `code`. Input that breaks something schemasim did not foresee is turned into one as well where a simulator is built and where records are drawn: a message that says what was being done, and the original error as `cause`. The writers used on their own are the exception: an option out of range or a table the format cannot hold is a `RangeError`, a value that is not JSON a `TypeError`.

| `code` | Meaning | `details` |
|---|---|---|
| `schema` | the schema could not be loaded, resolved or understood | |
| `spec` | the specification has errors | `{ issues }`: every problem with its path, message and hint |
| `generation` | no valid record could be produced, or a table whose rows must all differ ran out of rows | `{ distinctRecords }` in the second case |
| `io` | a file could not be read or written | |
| `usage` | an argument is wrong: an unknown format or option, a number of records the table cannot have (more than its identifier or record number has values, outside `minItems` and `maxItems`) | |

Each issue of a specification has a stable `code` of its own (`unknown-variable`, `probabilities-exceed-one`, …), listed in the [specification reference](specification.md#messages). `check()` reports problems in its return value; it is the function to call on input you do not trust.

## Command line

```text
schemasim <command> <schema> [options]
```

`<schema>` is the folder that holds the JSON Schema files of one dataset, or its index schema file.

| Command | Does |
|---|---|
| `describe` | lists the variables, their levels and codes, and the rules, as the simulator reads them |
| `init` | writes a starting specification that states every default |
| `check` | reports what is wrong with a specification, then sets a pilot sample against it |
| `simulate` | writes records that are valid against the schema |

### `schemasim simulate`

| Option | |
|---|---|
| `-s, --spec <file>` | the specification |
| `-n, --records <number>` | how many records (default: the specification's `records`, else 100) |
| `-o, --out <file>` | output file; the extension picks the format: `.json .ndjson .csv .tsv .xlsx .parquet` |
| `-f, --format <format>` | the format, when no file name tells it |
| `--seed <seed>` | seed of the random numbers (default: the specification's, else 1) |
| `--root <name>` | which index schema, when the folder holds several |
| `--start <number>` | number of the first record, to produce one dataset in several runs |
| `--parts <number>` | split the output over this many files, written in parallel |
| `--workers <number>` | parallel workers for `--parts` (default: one per processor) |
| `--pretty` | indent JSON output |
| `--no-validate` | do not prove each record valid before writing it |
| `--assert-formats` | treat `format` as a constraint |
| `-q, --quiet` | no progress or summary |

Without `--out`, records go to standard output as JSON, so `schemasim simulate schemas/ -n 5 --pretty` is a quick look. From 100,000 records on, with neither `--out` nor `--format`, a Parquet file is written to the current folder.

### `schemasim check`

| Option | |
|---|---|
| `-s, --spec <file>` | the specification to check (without one: the schema's defaults) |
| `-n, --records <number>` | size of the pilot sample (default 2000) |
| `--plan <number>` | the number of records you intend to simulate: for a time estimate, and to be told when the table cannot have that many (default: the specification's `records`) |
| `--html <file>` | write the report as a self-contained web page |
| `--json <file>` | write the report as JSON |
| `--all` | list every variable, not only those the specification mentions or that raised a remark |
| `--seed <seed>` | seed of the pilot |
| `--root <name>`, `--assert-formats` | as for `simulate` |
| `-q, --quiet` | print only errors and warnings |

The exit status is 0 when the specification can be simulated and 1 when it has errors, so the command works as a gate in a script.

### `schemasim init`

| Option | |
|---|---|
| `-o, --out <file>` | where to write the specification (default: standard output) |
| `-n, --records <number>` | the number of records to put in it (default 1000) |
| `--bare` | without the explanatory notes |
| `--force` | overwrite an existing file |
| `--root <name>` | which index schema |

### `schemasim describe`

| Option | |
|---|---|
| `-s, --spec <file>` | a specification whose `kinds` (reclassified codes) apply |
| `--json` | as JSON |
| `--root <name>` | which index schema |
