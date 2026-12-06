# <img src="site/logo.svg" alt="" width="32" height="32" align="absmiddle"> schemasim

[![npm](https://img.shields.io/npm/v/schemasim)](https://www.npmjs.com/package/schemasim) [![CI](https://github.com/jeyabbalas/schemasim/actions/workflows/ci.yml/badge.svg)](https://github.com/jeyabbalas/schemasim/actions/workflows/ci.yml)

Simulate valid tabular datasets from the JSON Schema that describes them, and from whatever summary statistics you have.

**[Try it in the browser](https://jeyabbalas.github.io/schemasim/)** · [Guide](docs/guide.md) · [Specification reference](docs/specification.md) · [API and command line](docs/api.md) · [Examples](examples)

schemasim reads a JSON Schema that describes a table as an array of records: its variables, code lists, ranges, skip patterns, special codes and nested values. It writes records that are valid against that schema, every one of them. If you also tell it what you know about the data (the figures of a Table 1, a few odds ratios, how much is missing and why), the simulated data follow that too.

It is written for cancer epidemiology, where a dataset is more than columns of numbers:

- **Skip patterns.** A never-smoker has no number of cigarettes per day. schemasim reads the `if`/`then` rules of the schema and honours them, including stacked ones (a question gated by a question that is itself gated).
- **Special codes.** `-666` not applicable, `-888` don't know, `-999` refused: schemasim tells them apart from answers and from each other. "Not applicable" appears exactly where a rule calls for it; "refused" appears only as often as you ask.
- **Nested values.** Lists of entries (pregnancies, follow-up visits), lists of codes (tick all that apply), groups and lookups are simulated in place, with rules that reach into and out of them, and with repeated measurements that hang together within a person.
- **Missing data.** Missing completely at random, at random or not at random, written as the variable's own missing code, as `null`, or by leaving the property out.
- **Effect sizes you can find again.** Odds ratios, rate ratios, hazard ratios and slopes go in as a paper reports them. A regression on the simulated data gives them back.

No real record is involved at any point. schemasim never looks at data: what goes in is a schema and numbers that you type.

## Install

schemasim is [on npm](https://www.npmjs.com/package/schemasim). It needs Node.js 22 or later.

```sh
npm install -g schemasim       # the "schemasim" command, as the examples below use it
npm install schemasim          # into a project: the library, and the command as "npx schemasim"
npx schemasim --help           # the command line without installing anything
```

The development version, ahead of the latest release, installs from GitHub and builds itself on the way: `npm install github:jeyabbalas/schemasim`.

## Five minutes on the command line

The [`examples/smoking-survey`](examples/smoking-survey) folder holds a ten-variable schema with two skip patterns.

```sh
# 1. What does the schema say? Variable names, levels, which codes are special, the rules.
schemasim describe smoking-survey.schema.json

# 2. Simulate straight away. Valid, but with every answer equally likely.
schemasim simulate smoking-survey.schema.json -n 1000 -o survey.csv

# 3. Write down what you know. "init" gives a file that spells out every default.
schemasim init smoking-survey.schema.json -o survey.spec.json

# 4. Check it before you simulate: errors, then asked against simulated for every variable.
schemasim check smoking-survey.schema.json -s survey.spec.json --html check.html

# 5. Simulate.
schemasim simulate smoking-survey.schema.json -s survey.spec.json -n 100000 -o survey.parquet
```

`<schema>` is the index schema file, or a folder with the schema files anywhere in it (the files they refer to are found automatically).

### The output of schemify, as it is

Give schemasim the whole folder that the [schemify](https://github.com/jeyabbalas/skills) skill wrote, or a clone of the repository it is kept in. Only the schema files are read. Toy data, ledgers, web pages, scripts and project state are passed over, wherever they lie:

```sh
schemasim describe my-study/
schemasim simulate my-study/ -n 1000 -o my-study.csv
```

A folder can describe several tables. schemasim then lists them and asks which one you mean. Name it with `--root`, or give its index schema file in place of the folder:

```sh
schemasim simulate my-study/ --root visits.schema.json -n 1000 -o visits.csv
schemasim simulate my-study/visits/visits.schema.json -n 1000 -o visits.csv
schemasim init my-study/ --root visits.schema.json -o visits.spec.json
```

The first two lines do the same. The third writes `"root"` into the specification, so that the commands that take the specification need no `--root`.

The [demo](https://jeyabbalas.github.io/schemasim/) takes the same folder: drop it on the page or choose it, and pick the table from a list when there are several. The files are read by your browser and are not sent anywhere.

## A specification

A specification is a JSON file. Everything in it is optional; a variable you do not mention keeps its default. This one is the core of [the survey example](examples/smoking-survey/smoking-survey.spec.json):

<!-- check: smoking-survey -->
```json
{
  "records": 2000,
  "seed": 7,
  "variables": {
    "age": { "mean": 47, "sd": 16 },
    "sex": { "probabilities": { "Male": 0.48, "Female": 0.52 } },
    "ever_smoked": {
      "probabilities": { "Refused": 0.01 },
      "model": {
        "type": "logistic",
        "prevalence": 0.41,
        "terms": [
          { "variable": "sex", "level": "Male", "oddsRatio": 1.5 },
          { "variable": "education", "level": "University degree", "oddsRatio": 0.55 }
        ]
      }
    },
    "smoking_status": {
      "cases": [
        { "when": { "age": { "max": 39 } }, "probabilities": { "Current smoker": 0.55, "Former smoker": 0.44, "Refused": 0.01 } },
        { "probabilities": { "Current smoker": 0.3, "Former smoker": 0.69, "Refused": 0.01 } }
      ]
    },
    "cigarettes_per_day": { "probabilities": { "Don't know": 0.03, "Refused": 0.01 }, "median": 12, "iqr": [7, 20] },
    "pack_years": { "formula": "round(cigarettes_per_day / 20 * (age - age_started - coalesce(years_since_quit, 0)), 1)" }
  },
  "missing": { "variables": { "age_started": { "rate": 0.02 } } }
}
```

Levels are named by their code or by their label in the schema. The skip pattern is not mentioned anywhere: it is in the schema, so never-smokers get `-666` for `smoking_status` and `cigarettes_per_day` whatever the specification says, and the probabilities describe the people who were asked.

| You know | You write | |
|---|---|---|
| Frequencies of a coded variable | `probabilities`, or `weights` for counts from a table | marginal |
| Mean and SD, or median and quartiles | `"mean": 56, "sd": 11` · `"median": 1.4, "iqr": [1.0, 2.1]` (17 families by name when you want one) | marginal |
| A different distribution by group | `cases` with `when` | conditional probability table |
| A cross-tabulation | `joint` | joint distribution |
| Correlations | `correlations` (Gaussian copula; margins are kept exactly) | joint distribution |
| A prevalence and odds ratios | `model`: logistic, ordinal, multinomial, linear, log-linear, Poisson, negative binomial, survival | regression |
| How a variable is derived | `formula` | deterministic |
| An unmeasured common cause, an event time before censoring | `latent` | helper variables |
| How many visits, pregnancies, tumours | `count`, with `ascending`, `sequence`, `include` | nested values |
| How much is missing and for whom | `missing`: a rate, rates by group, or a logistic model | MCAR, MAR, MNAR |

Chained `cases` over coded variables are the conditional probability tables of a Bayesian network. Models and formulas carry the same idea over to continuous variables, counts and times. The [specification reference](docs/specification.md) documents every key, and the [guide](docs/guide.md) explains when to use which.

## Check before you simulate

`schemasim check` reports what is wrong with a specification (a misspelt variable, a level that does not exist, probabilities above 1, a formula that does not parse), each with the place and a suggestion. Then it simulates a pilot sample and sets it against what you asked for:

```text
ever_smoked  —  categorical  —  Ever smoked 100 cigarettes
  specified (model): logistic model for 1 (Yes): prevalence 0.41; oddsRatio 1.5 for sex = "Male"; oddsRatio 0.55 for education = "University degree"; special codes beside the model keep 1% of the records whatever the terms; the model decides among the others
  simulated: n 2000 · missing 1.0%
    fitted to 41% with 1 (Yes): simulated 39.7%
    0 No          59.7% ██████████████
    1 Yes         39.4% █████████
    -999 Refused   1.0% ▏                        (missing)

cigarettes_per_day  —  number (cigarettes per day)  —  Cigarettes per day
  specified (marginal): -888 (Don't know) 3%, -999 (Refused) 1%; lognormal (median 12, mean 16.24, sd 14.82) (chosen because the upper quartile lies further from the median than the lower) 96%
  simulated: n 2000 · not applicable 60.7% · missing 1.2%
    values: n 763 · mean 15.3 (asked 15.58) · sd 12.27 (asked 12.39) · min 1 · p25 7 · median 12 · p75 20 · max 80
    -0.5 ▄█▆▄▃▂▂▁▂▁▁▁ ▁ 69.5
    -666 Not applicable (skipped by desig…  60.7% ███████████████          (n/a)
    -888 Don't know                         0.75% ▏                        (missing)  asked 3.0%, got 1.9% where it applies
    -999 Refused                            0.45% ▏                        (missing)  asked 1.0%, got 1.1% where it applies
```

`--html` writes the same report as a self-contained page with a chart per variable, in which answers, "not applicable" and missing codes are drawn apart. The [demo](https://jeyabbalas.github.io/schemasim/) shows it live.

## Output formats

| Format | Extension | Nested values | Notes |
|---|---|---|---|
| JSON | `.json` | as they are | an array of records; the default |
| NDJSON | `.ndjson` | as they are | one record per line |
| CSV, TSV | `.csv`, `.tsv` | as JSON text in the cell | UTF-8, RFC 4180 quoting |
| Excel | `.xlsx` | as JSON text in the cell | one sheet, at most 1,048,575 records |
| Parquet | `.parquet` | native lists and structs | column types from the schema; the format for large tables |

CSV, TSV, Excel and Parquet have one empty state, so `null` and a property that is left out both become an empty cell there. JSON and NDJSON keep them apart. Parquet files carry a `schemasim` metadata entry that says the data are simulated, with the seed.

## Large datasets

Records are produced in batches and written as they are produced, so memory use does not grow with the size of the table. Record number *k* depends only on the seed and on *k*, which is what makes parallel runs possible: `--parts 8` writes eight files at once, and together they are exactly the dataset that one run would have written.

```sh
schemasim simulate schemas/ -s study.spec.json -n 20000000 -o study.parquet --parts 8
```

On a laptop (Apple M5 Pro), with every record validated against the schema before it is written:

| Example, each with its specification | Variables | One process | Eight parts |
|---|---|---|---|
| [Smoking survey](examples/smoking-survey), to CSV | 10 | 98,000 records/s | |
| [Cohort follow-up](examples/cohort-followup), to Parquet | 14 (1 nested), 4 rules | 39,000 records/s | 195,000 records/s |
| [Juniper Ridge](examples/juniper-ridge), to Parquet | 60 (6 nested), 45 rules | 8,300 records/s | 39,000 records/s |

From 100,000 records on, the command line writes Parquet unless you name another format. `--no-validate` skips the proof of validity (of each record, and of the table as a whole) for a little more speed.

## As a library

The library runs in Node.js and in the browser. Nothing in the main entry touches the file system.

```js
import { createSimulator, check, renderReportText } from 'schemasim';

const schemas = [{ uri: 'survey.schema.json', schema: surveySchema }];
const spec = { variables: { age: { mean: 47, sd: 16 } } };

// What is wrong with the specification, and what does it do?
const report = check({ schemas, spec, records: 2000 });
console.log(renderReportText(report));            // or renderReportHtml(report)

// Simulate.
const simulator = createSimulator({ schemas, spec, seed: 7 });
const records = simulator.records(1000);          // an array of objects
const csv = await simulator.encode('csv', { records: 1000 });   // the bytes of a file
for (const batch of simulator.batches(1_000_000)) { /* 1,000 records at a time */ }
```

`schemasim/node` adds reading schema packages from disk and writing files:

```js
import { loadSchemas, loadSpec, simulateToFile, simulateToParts } from 'schemasim/node';

const schemas = await loadSchemas('schemas/');
const spec = await loadSpec('study.spec.json');
await simulateToFile({ schemas, spec, records: 50_000, output: 'study.parquet' });
await simulateToParts({ schemas, spec, records: 20_000_000, output: 'study.parquet', parts: 8 });
```

`loadSchemas` takes what the command line takes: an index schema file, or a folder with the schema files anywhere in it. `loadSchemaPackage` also tells you which tables the folder describes and which files it passed over. In a browser, `readSchemaPackage` does the same sorting for the files of a folder that somebody dropped on your page.

In a page without a build step, import the single-file browser build from a CDN, pinned to a release so that it does not change under you:

```html
<script type="module">
  import { createSimulator } from 'https://cdn.jsdelivr.net/npm/schemasim@0.1.0/dist/schemasim.browser.js';
</script>
```

A bundler finds the same file as `schemasim/browser`.

Other exports: `describe` and `renderDescriptionText` (what `schemasim describe` prints), `specTemplate` (what `schemasim init` writes), `createTableWriter` and `encodeTable` (the output formats on their own), `SchemaSet`, and `SchemaSimError` with a stable `code` and the list of `issues`. Types ship with the package, and the [API and command-line reference](docs/api.md) lists every function and option.

## What the schema needs to look like

- JSON Schema draft 2020-12, with the table as `"type": "array"` whose `items` describe one record. **One index schema per dataset**; it may refer to any number of other files with `$ref`. A folder that describes several tables has one index schema for each, and `root` says which table to simulate.
- Coded variables as `enum`, `const`, or `oneOf`/`anyOf` of `const` with a `title` per level. Numbers with `minimum`, `maximum`, `multipleOf`. Text with `pattern`, `format`, `minLength`, `maxLength`.
- Rules as `if`/`then`/`else`, `allOf`, `anyOf`, `oneOf`, `not`, `dependentRequired`, `dependentSchemas`, at the record level or inside nested values. `additionalProperties` and `unevaluatedProperties` are honoured.
- Nested values as `type: object` (a group, or a lookup with `additionalProperties`/`patternProperties`) and `type: array` (lists of values or of entries, with `minItems`, `maxItems`, `uniqueItems`, `contains`).
- Conditions on the table as a whole, beside its `items`: `minItems`, `maxItems` and `uniqueItems` are met as the table is made. Anything else (`contains`, `prefixItems`, `anyOf`, `oneOf`, `not` or `if` over the whole array, `unevaluatedItems`, `const`, `enum`) is checked once the table is complete: records are not steered towards it, and a table that fails it is rejected, never written. A `uniqueItems` that applies to the table only under such a condition is not supported.

Schemas written by the [schemify](https://github.com/jeyabbalas/skills) skill are the main target, and schemasim reads their annotations: `x-value-kind: "sentinel"` (a special code), `x-role` (`primary key`, `entity key`, `time key`: unique identifiers, numbered entries, rising dates), `x-unit`, `x-universe` and `x-variable-group` (shown in reports). Plain schemas without annotations work too: special codes are then recognised from their labels ("Not applicable", "Refused") and from conventional codes, `schemasim describe` shows how each one was read, and the `kinds` section of a specification corrects a wrong guess.

Text is generated from `pattern` for the regular expressions that identifiers and dates use in practice. A constraint that schemasim cannot generate from is reported, not ignored.

One thing to know about `multipleOf` with decimals: schemasim evaluates it in exact decimal arithmetic, so 171.7 is a multiple of 0.1. Validators that divide in floating point reject about a third of such values (Ajv does unless its `multipleOfPrecision` option is set), for real data as much as for simulated data. Stating the precision in the description and leaving `multipleOf` to whole numbers avoids the problem; the number of decimals written is then set by `decimals` in the specification.

## What simulated data are for

Good uses: building and testing a pipeline before the real data arrive, exercising validation and harmonisation code against every skip pattern and special code, teaching, demonstrating a method on data that anyone may see, sizing storage and compute, and checking that an analysis plan recovers an effect of the size you expect.

Not a use: conclusions about the world. The data contain the associations you specified and no others. Variables you did not connect are independent, however strongly they go together in reality.

## Documentation

- [Guide](docs/guide.md): the ideas, with epidemiological examples. Skip patterns and special codes, conditional distributions, models and calibration, time to event, longitudinal values, missing-data mechanisms.
- [Specification reference](docs/specification.md): every key, every distribution, every message.
- [API and command-line reference](docs/api.md): the functions, their options, the report, the output formats, the commands.
- [Examples](examples): three schemas with worked specifications.
- [`schemas/spec.schema.json`](schemas/spec.schema.json): the JSON Schema of the specification format. Point your editor at it with `"$schema": "https://jeyabbalas.github.io/schemasim/spec.schema.json"` to get completion and checks as you type.

## Development

```sh
npm install        # also builds
npm test           # vitest
npm run check      # typecheck, build, test
npm run site       # build the demo into site/dist
```

The only runtime dependencies are [hyparquet-writer](https://github.com/hyparam/hyparquet-writer) (Parquet) and [fflate](https://github.com/101arrowz/fflate) (the zip container of Excel files). The JSON Schema validator, the statistical distributions, the formula language and the writers for the other formats are part of the library and have no dependencies.

## License

MIT
