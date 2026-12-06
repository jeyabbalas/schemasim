# API and command-line reference

- [Entry points](#entry-points)
- [Simulating](#simulating)
- [Checking a specification](#checking-a-specification)
- [Describing a schema and starting a specification](#describing-a-schema-and-starting-a-specification)
- [Writing files](#writing-files)
- [The files of a folder](#the-files-of-a-folder)
- [Node.js: schema packages and files on disk](#nodejs-schema-packages-and-files-on-disk)
- [Errors](#errors)
- [Command line](#command-line)

Types ship with the package; this page names the pieces and says what they are for. The format of a specification has [its own reference](specification.md).

## Entry points

```sh
npm install schemasim
```

| Import | Contains | Runs in |
|---|---|---|
| `schemasim` | everything on this page except the Node.js section | browsers, Node.js, workers |
| `schemasim/node` | the above, plus reading schema packages and writing files | Node.js 22 or later |
| `schemasim/browser` | the main entry as one self-contained, minified file; from a CDN, `https://cdn.jsdelivr.net/npm/schemasim@0.2.0/dist/schemasim.browser.js` | browsers without a build step |
| `schemasim/spec.schema.json` | the JSON Schema of the specification format | |

The main entry does not touch the file system or the network. Schemas go in as parsed JSON:

```ts
interface SchemaDocument {
  uri: string;      // where it came from: a file path, a URL, any label such as "categories/diet.json"
  schema: unknown;  // the parsed JSON Schema
}
```

Give every file of the package: the index schema (the one with `"type": "array"`) and each file it refers to. A `$ref` is resolved against the `$id` of the file it is in, or against its `uri` when it has no `$id`.

When the files describe several tables, `root` says which one to simulate. It takes the file name of the table's index schema (`visits.schema.json`, or `visits`), the end of its path where a file name occurs twice (`wave2/table.schema.json`), its `uri`, its `$id` or its title. A path may be written the way the file lies on a disk (`./visits.schema.json`, or with more folders in front than the documents have), and the letter case of a path or a name is not held against it when nothing fits exactly. Without it, the error lists the tables under the names to use.

A document that holds a list is data, not a schema. It is left out with a warning, so that a set gathered from a folder with toy data in it still simulates. [The files of a folder](#the-files-of-a-folder) sorts a whole folder before it comes to that.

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
| `root` | the specification's `root`, else the only table | which table, when the schemas describe several: the file name of its index schema, the end of its path, its `$id` or its title |
| `seed` | the specification's, else 1 | number or text; the same seed gives the same data. A number and the same digits as text are different seeds (`5` and `"5"`) |
| `validate` | `true` | prove every record valid against the schema before returning it, and a complete table against what the schema requires of the table as a whole (`contains`, `prefixItems`, conditions over the whole array) |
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
| `batches(count?, { batchSize?, start?, total? })` | a generator of `JsonObject[]` | batches of 1,000 unless told otherwise; memory stays flat. `total` is the size of the whole dataset when the records are one piece of it: `minItems` and `maxItems` are then judged on the whole. When the batches make up the whole table, the generator throws after the last batch if the table fails what the schema requires of the table as a whole |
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

## The files of a folder

People hand over a folder: the output of schemify as it is, a clone of a repository. Some of its JSON files are schemas, and the rest is toy data, ledgers and project state. `readSchemaPackage` sorts them. It runs in a browser, on what a folder input or a drop gives:

```ts
import { readSchemaPackage, simulate } from 'schemasim';

const files = await Promise.all(
  [...input.files]
    .filter((file) => file.name.endsWith('.json'))
    .map(async (file) => ({ uri: file.webkitRelativePath || file.name, text: await file.text() })),
);
const { documents, roots, specs, ignored } = readSchemaPackage(files);

const records = simulate({ schemas: documents, root: roots[0].name, records: 500 });
```

Each file goes in as `{ uri, text }`, as `{ uri, schema }` when it is parsed already, or as `{ uri, error }` when it could not be read. The function does not throw on a file, whatever the file holds.

| Field | |
|---|---|
| `documents` | the JSON Schema files, in the order of their paths: what `schemas` takes |
| `roots` | the tables they describe, the one with the most variables first |
| `specs` | specifications of schemasim found among the files, as `{ uri, spec }` |
| `ignored` | every other file, as `{ uri, reason, message, wanted? }` |

A file is a schema when it names a JSON Schema dialect in `$schema`, or when it uses the keywords of JSON Schema the way a schema does: `properties` that map names to schemas, a `type` that is a type, `items` that is a schema. An inbox with a list under `items`, a project file with `"type": "study"` and a GeoJSON feature are not taken for one. An object that reads like nothing (an address, a title and a `const`, say) is still taken when a schema refers to it with `$ref`, by the place where it lies or by the `$id` it declares, or when its name ends in `.schema.json`. The same goes for a file that holds nothing but `true` or `false`. A reference is only ever answered by the file it names: when that file is not valid JSON, it is reported, and when it is not there, notes of the same name in another folder are not put in its place. (Files that come without their folders, chosen one by one, are known by their names.) `looksLikeSchema(value)` and `looksLikeSpec(value)` are the two tests on their own. A specification is known by its `$schema`, or by holding nothing but the keys of a specification with at least one part written the way a specification writes it; a codebook that also keeps its entries under `variables` is not one.

The `reason` a file was passed over is `data` (a list, a number, text), `other` (an object that is not a schema), `spec` (a specification), `invalid` (not valid JSON) or `unread` (it came with an `error` in place of its content: it could not be read, or was not because of its size). `wanted` marks an invalid or unread file that a schema refers to, or whose name says it is a schema: the set is incomplete without it, and the person should hear about it.

A folder may hold a file twice: a backup beside it, an archive of the whole package beside the current version, two versions side by side. An `$id` is then declared by two documents. Each copy keeps to itself: a reference to such an `$id` leads to the copy that lies where the reference points from the file it is written in, and failing that to the copy that shares the most folders with that file. A stray `common/defs copy.json` therefore never takes the place of `common/defs.json`, and a table of the current version never reads the archived definitions. The two index schemas of a package that lies there twice are two tables with different names (`archive/visits.schema.json`, `current/visits.schema.json`); the `$id` they share names them both and so picks neither. The schema set says once in its `warnings` that it found copies.

Each of the `roots` is a `RootCandidate`:

| Field | |
|---|---|
| `uri`, `id`, `title` | the index schema's label as it was given, its `$id` and its title |
| `kind` | `'table'` for an array of records, `'record'` for a schema that describes one record |
| `name` | the shortest text that picks the table with `root`: its file name, or as much of its path as it takes to tell it from the others |
| `variables` | how many variables one record has, counted quickly: enough to tell the tables apart in a list |

A document that would be a table without a single variable (some other JSON that passed for a schema) is not listed beside tables that have variables; it can still be named with `root`. `new SchemaSet(documents).findRoots()` gives the same list for documents from anywhere. `withoutSharedFolders(paths)` drops the folders that every path has in common, for showing `baseline/baseline.schema.json` and not the full path of the upload.

## Node.js: schema packages and files on disk

```ts
import { loadSchemas, loadSpec, simulateToFile, simulateToParts } from 'schemasim/node';

const schemas = await loadSchemas('my-study/');            // a folder, or the index file
const spec = await loadSpec('study.spec.json');

const result = await simulateToFile({ schemas, spec, records: 50_000, output: 'study.parquet' });
// { path, format, records, start, bytes, milliseconds, retried, issues }

const parts = await simulateToParts({ schemas, spec, records: 20_000_000, output: 'study.parquet', parts: 8 });
// study.part-0001-of-0008.parquet … written by parallel worker threads
```

- `loadSchemas(path)` reads the JSON Schema files of a folder, at any depth, or an index file together with the files it refers to. The folder may be the whole output of schemify or a repository: what is not a schema is passed over, as [above](#the-files-of-a-folder), and a file that holds a list is told by its first character and never read in. Hidden folders, `node_modules`, `dist`, `build` and `__pycache__` are not entered. A reference that leads out of the folder is followed, and one that is not a relative path is looked up by `$id` among the files around, the nearest first, up to two folders above; other tables lying there are left out. Of two files near by that declare the address, the one whose place fits it is taken. For an index file that was named by itself, a reference that nothing answers by `$id` is given the one file near by whose path ends the same way, and the schema set says so in a warning. A specification is not taken for a schema, so it may sit in the same folder. A file that is not valid JSON or cannot be read is an error when a schema refers to it or its name ends in `.schema.json` (`schema` for the first, `io` for the second), and is passed over otherwise.
- `loadSchemaPackage(path)` reads the same and resolves to `{ documents, roots, specs, ignored }`: the documents that `loadSchemas` gives, the tables they describe, the specifications found beside them and the files that were passed over. Use it to offer a choice of tables: `simulate({ schemas: documents, root: roots[1].name })`. For an index file that was named by itself, that file comes first among the `roots` when it describes a table, also where another table that it brings along embeds it.
- `simulateToFile(options)` takes the simulator's options and `output`, `format` (when the extension does not say), `records`, `start`, `onProgress(written, total)` and `writer` (the options of the format). A format that does not exist, a writer option out of range and more records than the format holds are `usage` errors. When a table cannot be finished, the incomplete file is removed, so a truncated file never passes for the dataset.
- `simulateToParts(options)` adds `parts` and `workers` (default: one per processor). The parts together are exactly the dataset that one file would have held: `minItems` and `maxItems` are judged on the whole, rows that must differ are different across the parts, and what the schema requires of the table as a whole is checked on all the parts together; the parts of a table that fails it are removed. `partPaths(output, parts)` gives their names.
- `runCli(argv)` runs the command line and resolves to its exit status.

## Errors

Everything schemasim throws on purpose is a `SchemaSimError` with a message written for the person running the simulation, and a `code`. Input that breaks something schemasim did not foresee is turned into one as well where a simulator is built and where records are drawn: a message that says what was being done, and the original error as `cause`. The writers used on their own are the exception: an option out of range or a table the format cannot hold is a `RangeError`, a value that is not JSON a `TypeError`.

| `code` | Meaning | `details` |
|---|---|---|
| `schema` | the schema could not be loaded, resolved or understood | `{ candidates }` where the table has to be named, or the name that was given fits none or several: the tables to choose from. With `matches` (the documents) when it fits several |
| `spec` | the specification has errors | `{ issues }`: every problem with its path, message and hint |
| `generation` | no valid record could be produced, a table whose rows must all differ ran out of rows, or a complete table fails what the schema requires of the table as a whole | `{ distinctRecords }` in the second case; `{ issues }`, the `ValidationIssue`s of the table, in the third |
| `io` | a file could not be read or written | |
| `usage` | an argument is wrong: an unknown format or option, a number of records the table cannot have (more than its identifier or record number has values, outside `minItems` and `maxItems`) | |

Each issue of a specification has a stable `code` of its own (`unknown-variable`, `probabilities-exceed-one`, …), listed in the [specification reference](specification.md#messages). `check()` reports problems in its return value; it is the function to call on input you do not trust.

## Command line

```text
schemasim <command> <schema> [options]
```

`npm install -g schemasim` puts the command on your path; `npx schemasim` runs it without installing.

`<schema>` is a folder with the JSON Schema files of a dataset in it, or its index schema file. The folder may hold anything else too, as the whole output of schemify does: toy data, web pages and tools are passed over. When it describes several tables, the command lists them and stops; name the index schema file of one in place of the folder, or add `--root`. An index schema file that is named is the table that is simulated, whatever other tables its references bring along; `--root` and the `root` of a specification still have the last word.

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
| `--root <name>` | which table, when the folder describes several: the file name, path or title of its index schema |
| `--start <number>` | number of the first record, to produce one dataset in several runs |
| `--parts <number>` | split the output over this many files, written in parallel |
| `--workers <number>` | parallel workers for `--parts` (default: one per processor) |
| `--pretty` | indent JSON output |
| `--no-validate` | do not prove each record, and the table as a whole, valid before writing it |
| `--assert-formats` | treat `format` as a constraint |
| `-q, --quiet` | no progress, notes or summary |

Without `--out`, records go to standard output as JSON, so `schemasim simulate schemas/ -n 5 --pretty` is a quick look. What the schema files left open is said on standard error in a line that starts with `Note:` (a reference that only a file of a fitting name answers, a file that lies in the folder twice), as `describe` and `check` say it. From 100,000 records on, with neither `--out` nor `--format`, a Parquet file is written to the current folder.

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
| `--root <name>` | which table, when the folder describes several; it is written into the specification as `root` |

### `schemasim describe`

| Option | |
|---|---|
| `-s, --spec <file>` | a specification whose `kinds` (reclassified codes) apply |
| `--json` | as JSON |
| `--root <name>` | which table, when the folder describes several |
