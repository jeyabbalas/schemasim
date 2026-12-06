# The simulation specification

A specification is a JSON file that tells schemasim what you know about the data beyond what the schema says: how common each answer is, how variables depend on one another, how much is missing. It is optional, and so is everything in it.

- **No specification.** Every variable is drawn from the values its schema allows, skip rules are honoured, special codes appear only where a rule calls for them, and nothing is missing. The data are valid but not realistic: heights are spread evenly over the allowed range and body mass index has nothing to do with weight.
- **A few marginals.** Ten lines of `"age": { "mean": 56, "sd": 11 }` and `"sex": { "probabilities": { "Male": 0.45, "Female": 0.55 } }` already give tables that look like the study's Table 1. This is what most uses need.
- **Dependencies.** Conditional distributions, regression models with odds ratios, formulas for derived variables, correlations, and missing-data mechanisms give data in which the associations you specify can be found again by an analysis.

Run `schemasim init <schema>` to get a starting file that states every default, `schemasim describe <schema>` to see what each variable is called and which of its codes are special, and `schemasim check <schema> --spec <file>` to see what a specification does before you simulate with it.

- [A first example](#a-first-example)
- [Naming variables and levels](#naming-variables-and-levels)
- [Top-level keys](#top-level-keys)
- [`variables`](#variables)
  - [Coded variables](#coded-variables-probabilities-weights-values-value)
  - [Numbers and dates](#numbers-and-dates-distributions)
  - [`cases`: a different distribution for different records](#cases-a-different-distribution-for-different-records)
  - [Conditions](#conditions)
  - [`formula`: derived variables](#formula-derived-variables)
  - [`model`: regression models](#model-regression-models)
  - [Lists, identifiers and optional properties](#lists-identifiers-and-optional-properties)
- [`joint`: tables of combinations](#joint-tables-of-combinations)
- [`correlations`](#correlations)
- [`latent`: helper variables](#latent-helper-variables)
- [`missing`: missing data](#missing-missing-data)
- [`kinds`: saying what a code means](#kinds-saying-what-a-code-means)
- [`order`](#order)
- [How the schema and the specification combine](#how-the-schema-and-the-specification-combine)
- [Reading the check report](#reading-the-check-report)
- [Messages](#messages)

## A first example

<!-- check: juniper-ridge -->
```json
{
  "$schema": "https://jeyabbalas.github.io/schemasim/spec.schema.json",
  "description": "Baseline of a cohort, enough for a Table 1",
  "records": 5000,
  "seed": 2024,
  "variables": {
    "age_at_enrolment": { "mean": 56, "sd": 11 },
    "sex_at_birth": { "probabilities": { "Male": 0.45, "Female": 0.55 } },
    "education_level": { "probabilities": { "1": 0.08, "2": 0.14, "3": 0.30, "4": 0.20, "5": 0.19, "6": 0.08, "-999": 0.01 } },
    "height_cm": {
      "cases": [
        { "when": { "sex_at_birth": "Male" }, "mean": 176, "sd": 7 },
        { "when": { "sex_at_birth": "Female" }, "mean": 163, "sd": 6.5 }
      ]
    },
    "bmi": { "formula": "weight_kg / (height_cm / 100) ^ 2" },
    "ever_smoked": {
      "model": {
        "type": "logistic",
        "prevalence": 0.42,
        "terms": [
          { "variable": "sex_at_birth", "level": "Male", "oddsRatio": 1.6 },
          { "variable": "education_level", "level": [5, 6], "oddsRatio": 0.6 }
        ]
      }
    }
  },
  "missing": {
    "variables": {
      "household_income_band": { "rate": 0.03, "cases": [{ "when": { "education_level": [1, 2] }, "rate": 0.12 }] }
    }
  }
}
```

The `$schema` line is optional. It lets editors such as VS Code complete keys and flag mistakes as you type.

Three worked examples, each a schema with its specification, are in [`examples/`](../examples): a [small survey](../examples/smoking-survey) to start from, a [cohort with time to event](../examples/cohort-followup), and a [whole schema package](../examples/juniper-ridge) with every feature in use. The [guide](guide.md) explains the ideas behind them.

## Naming variables and levels

**Variables** are named by their path in a record.

| Path | Refers to |
|---|---|
| `age` | a variable of the table |
| `residence.region` | the field `region` of the group `residence` |
| `pregnancies` | the list itself (its number of entries) |
| `pregnancies[].outcome` | the field `outcome` of every entry of the list `pregnancies` |
| `ancestry_groups[]` | every value of a list of values |
| `biomarkers.*` | every value of a lookup (an object with free keys) |

`schemasim describe` prints the path of every variable.

A field of a group is named by its path (`residence.setting`), from the record that holds the group or from the top of the record, in conditions, formulas and model terms alike. Lists are not entered from outside: a list has many entries, so its fields have no one value to read.

**Levels** of a coded variable are named by their value or by their label (the `title` in the schema). Keys of a JSON object are always text, so `"1"` names the code `1`, `"true"` names `true` and `"null"` names `null`. Labels are matched without regard to case: `"Former smoker"` and `"former smoker"` are the same. A level that does not exist is an error, and the message lists the levels that do.

**Kinds of value.** schemasim sorts every code of a variable into one of three kinds, because they behave differently:

| Kind | Meaning | When it is simulated |
|---|---|---|
| `value` | a substantive answer or measurement | by default |
| `structural` | the question did not apply (not applicable, skipped by design) | only when a rule of the schema calls for it |
| `missing` | a value exists but was not obtained (refused, don't know, not recorded, `null`) | only when you ask: in `probabilities`, or under [`missing`](#missing-missing-data) |

The kind comes from the schema's `x-value-kind: "sentinel"` annotation together with the label; in schemas without annotations, from the wording of the label ("Not applicable", "Refused") and from conventional codes (666, 777, 888, 999 next to a measurement). `schemasim describe` shows the decision for every code, and [`kinds`](#kinds-saying-what-a-code-means) overrides it.

## Top-level keys

| Key | Type | Meaning |
|---|---|---|
| `$schema` | text | Address of the JSON Schema of this format, for editors. Ignored. |
| `description` | text | Free text; shown at the top of the check report. |
| `records` | whole number | How many records to simulate, unless said when simulating. Default 100, or as near to 100 as the table can be when it cannot have 100 (its `minItems` and `maxItems`, the number of values its identifier can take). A number the table cannot have is an error. |
| `seed` | number or text | Seed of the random numbers. The same seed, schema and specification give the same data, record for record. Default 1. |
| `decimals` | 0 to 12 | Decimal places of non-integer numbers that have no better indication. |
| `root` | text | Which table to simulate when the schema files describe several: the file name of its index schema (`visits.schema.json`), the end of its path (`visits/visits.schema.json`), its `$id` or its title. `schemasim init` writes it when it is needed. `--root` on the command line, or the table chosen on the demo page, takes precedence. |
| `variables` | object | [What each variable looks like.](#variables) |
| `joint` | list | [Tables of value combinations.](#joint-tables-of-combinations) |
| `correlations` | list | [Rank correlations.](#correlations) |
| `latent` | object | [Helper variables that are not written out.](#latent-helper-variables) |
| `missing` | object | [Missing data.](#missing-missing-data) |
| `kinds` | object | [Reclassify codes.](#kinds-saying-what-a-code-means) |
| `order` | list | [Force an order of drawing.](#order) |

An unknown key is an error with a "did you mean" suggestion, so a misspelt key cannot be silently ignored.

## `variables`

`variables` maps a variable's path to an object that says how it is simulated. A variable that is not mentioned keeps its default.

**The default** is the schema and nothing else:

- The substantive alternatives a variable has are equally likely. An alternative is a labelled value (a `const`, or a value of an `enum`), a range of numbers, or a text pattern; a range counts as one alternative however wide it is. So a variable that is `0` ("None") or a number from 1 to 100 is `0` in half of the records, until a distribution says otherwise.
- Within a range, numbers are spread evenly; where the schema leaves a bound open, over a range that suits the unit or the title of the variable (15 to 45 for a body mass index), else over a span of 100. Text follows its `pattern` or `format`, in a shorter spelling where `maxLength` asks for one.
- Codes for "not applicable" appear where a rule of the schema puts them, and nowhere else. Missing codes and `null` do not appear.
- Identifiers differ from record to record, the entries of a list are numbered and their time key rises, and an optional property that the schema declares is present.

`schemasim init` writes a specification that states these defaults in full.

An entry holds **one** way of producing the value:

| Way | Keys | Use it for |
|---|---|---|
| a marginal distribution | `probabilities`, `weights`, `values`, `value`, and the distribution keys | what a Table 1 reports |
| cases | `cases` | a different distribution for different groups of records |
| a formula | `formula` | derived variables |
| a model | `model` | an outcome with odds ratios, rate ratios, hazard ratios or slopes |

and may add `decimals`, `present`, `unique`, `sequence`, `ascending`, `count`, `include` and `note` (free text, ignored).

### Coded variables: `probabilities`, `weights`, `values`, `value`

```json
"smoking_status": { "probabilities": { "Never": 0.55, "Former": 0.30, "Current": 0.14, "-999": 0.01 } }
```

**`probabilities`** gives the probability of each level you list.

- Whatever is left of 1 is shared equally by the *substantive* levels you did not list. With `{ "Never": 0.55 }` alone, "Former" and "Current" get 0.225 each.
- Special codes get a probability only when you list them. In the example, 1% of records are refused; without the last entry none would be.
- The key `"*"` stands for "everything else" when you want to give its share explicitly.
- Probabilities that add up to more than 1 are an error. When every substantive level is listed and they add up to less than 1, they are rescaled and a warning says so.
- For a variable that holds a measurement and codes together (a number of cigarettes, or `0` for "none", or `-999`), list the codes and give the distribution of the rest:

  ```json
  "cigarettes_per_day": { "probabilities": { "-999": 0.02 }, "mean": 14, "sd": 8 }
  ```

- One number of a range can have a probability of its own: `{ "probabilities": { "0": 0.4 }, "dist": "poisson", "mean": 3 }` gives 40% zeros and draws the rest from the distribution without the zero. `min` and `max` bound every number the variable can hold, a numeric code beside the range included.
- A labelled number that stands beside the range in the schema (`0` = "None" beside 1 to 100) and is not listed lies on the distribution like any other number: it is drawn as often as the distribution says. A number that stands for a category (`99` = "31 or more") gets next to nothing that way, so list it with its share.

**`weights`** is the same with relative numbers, which are rescaled to add up to 1. Levels you do not list get nothing. Use it for counts copied from a table:

```json
"cancer_site": { "weights": { "Breast": 320, "Colon or rectum": 110, "Lung": 120, "Other": 450 } }
```

**`values`** draws from the values you give and no others: a list (equally likely) or values with weights. This is how free-text variables get plausible content.

```json
"occupation": { "values": ["teacher", "nurse", "farm worker", "driver"] },
"county":     { "values": { "Alder": 5, "Birch": 3, "Cedar": 2 } }
```

Each value must be one the schema allows.

**`value`** fixes the variable to one value: `"study_wave": { "value": 1 }`.

A skip rule always wins. If the schema says that never-smokers have `-666` for the number of cigarettes, they do, whatever the specification says; the probabilities you give describe the records to which the question applies. See [how the schema and the specification combine](#how-the-schema-and-the-specification-combine).

### Numbers and dates: distributions

Give summary statistics and let schemasim pick the family, or name the family with `dist`.

```json
"age":          { "mean": 56, "sd": 11 },
"triglycerides": { "median": 1.4, "iqr": [1.0, 2.1] },
"follow_up":    { "dist": "weibull", "shape": 1.3, "scale": 9 },
"visit_date":   { "dist": "uniform", "min": "2015-01-01", "max": "2018-12-31" }
```

| You give | You get |
|---|---|
| `mean` and `sd` | normal |
| `median` and `iqr` (the two quartiles) | normal when the quartiles lie symmetrically around the median; lognormal when the upper one lies further away |
| `mode` (with the schema's or your `min` and `max`) | PERT |
| `mean` alone, for a whole-number variable (not a date) | Poisson |
| `bins` | histogram |
| `quantiles` | piecewise-linear through the quantiles |
| only `min` and/or `max` | evenly spread between them (for whole numbers, dates and variables with `multipleOf`: every allowed value equally likely) |

Families and their parameters:

| `dist` | Parameters (any one row is enough) |
|---|---|
| `normal` | `mean`, `sd` · `median`, `iqr` |
| `lognormal` | `mean`, `sd` (of the variable itself) · `median`, `iqr` · `meanlog`, `sdlog` · `median`, `sdlog` |
| `uniform` | `min`, `max` (default: the schema's range); for whole numbers, dates and variables with `multipleOf`, every allowed step from `min` to `max` is equally likely, both ends included |
| `triangular`, `pert` | `min`, `max`, `mode` |
| `exponential` | `mean` · `rate` · `median` |
| `gamma` | `mean`, `sd` · `shape`, `rate` · `shape`, `scale` |
| `beta` | `alpha`, `beta` · `mean`, `sd`; on 0 to 1, or on `min` to `max` when the entry gives both (the schema's range only cuts it) |
| `weibull` | `shape`, `scale` · `shape`, `median` · `mean`, `sd` |
| `logistic` | `mean`, `sd` · `mean`, `scale` |
| `t` | `df`, with `mean` and `scale`, or with `sd` (the standard deviation of the variable; needs `df` above 2) |
| `poisson` | `mean` |
| `binomial` | `size`, `prob` |
| `negbinomial` | `mean`, `sd` · `mean`, `size` · `size`, `prob` (variance = mean + mean² / size) |
| `geometric` | `prob` · `mean` |
| `histogram` | `bins`: `[{ "min": 0, "max": 5, "weight": 12 }, …]`; `min` and `max` beside it cut the histogram |
| `quantiles` | `quantiles`: `{ "0.1": 19.5, "0.5": 26, "0.9": 35 }` (keys may also be percentages). The ends are closed at `min` and `max` when these lie outside the outer quantiles (a bound inside them cuts there), else at the schema's range, else a little beyond the outer quantiles |

Parameters that belong to a family (`shape`, `scale`, `rate`, `alpha`, `beta`, `size`, `prob`, `df`) need `dist`; without it they are an error (`incomplete-distribution`). `geometric` counts the failures before the first success, so `prob` 0.25 has mean 3.

Three things hold for every family:

1. **The schema's range is never left.** The distribution is truncated to the values the schema allows, and to your `min` and `max` when they are not parameters of the family. A normal distribution for an age that the schema bounds at 30 to 79 produces no 25-year-olds. When less than half of the distribution lies on allowed values, a warning tells you that the simulated mean and spread will differ from what you asked for; this usually points at a unit mix-up. When none of it does, that is an error.
2. **Whole-number variables get whole numbers.** A continuous distribution is rounded in a way that keeps its shape.
3. **Decimals** follow the schema's `multipleOf` when it has one, then the entry's `decimals`, then the top-level `decimals`, then a number of places that suits the range (one for a height in centimetres, none for a weight between 35 and 200). A `multipleOf` with decimals is honoured exactly, but be aware that validators which divide in floating point (Ajv, unless `multipleOfPrecision` is set) reject values such as 171.7 for `"multipleOf": 0.1`.

**Dates** are variables whose values are text with a date pattern or `format: date`. They take the same keys with ISO dates (`"2015-06-30"`) for `mean`, `median`, `min`, `max`, `mode`, `iqr`, bin edges and quantiles; `sd` is in days. Where the schema allows any date, a side the entry leaves open ends at the period dates are drawn from by default (1990 to 2024; 1935 to 2005 for a date of birth), or, when the bound you give lies outside that period, at a period of the same length beyond it. A most likely date outside that period needs `min` and `max`.

### `cases`: a different distribution for different records

```json
"menopausal_status": {
  "cases": [
    { "when": { "age": { "max": 44 } },            "probabilities": { "Pre": 0.93, "Post": 0.07 } },
    { "when": { "age": { "min": 45, "max": 54 } }, "probabilities": { "Pre": 0.42, "Post": 0.58 } },
    { "probabilities": { "Pre": 0.02, "Post": 0.98 } }
  ]
}
```

- The first case whose `when` holds is used. A case without `when` always holds, so put it last as the default.
- A case can hold anything a variable entry can: probabilities, a distribution, a `formula`, a `model`, a `value`.
- Keys written beside `cases` are the fallback for records that no case covers, and each case inherits from them what it does not give itself. This keeps the special codes in one place:

  ```json
  "height_cm": {
    "probabilities": { "-999": 0.005 },
    "cases": [
      { "when": { "sex": "Male" },   "mean": 176, "sd": 7 },
      { "when": { "sex": "Female" }, "mean": 163, "sd": 6.5 }
    ]
  }
  ```

- A case takes from the keys beside `cases` what fits what it gives: a case with `median` and `iqr` does not take `mean` and `sd` (only `min`, `max` and the family), and one that names another family, `bins` or `quantiles` takes only `min` and `max`.
- What stands beside `cases` is the fallback only when it is a specification by itself. An `sd` that the cases complete with their own `mean` is not: the records no case covers then get any value the schema allows, within `min` and `max` and with the special codes listed. Half a distribution that no case completes is an error.
- With no fallback and no default case, the remaining records get any value the schema allows.
- A model with `prevalence` or `mean` inside a case is fitted among the records of that case, and a model beside `cases` among the records that no case covers, so each reaches its figure in its own group.

This is a conditional probability table. Chaining a few of them — smoking given sex, lung cancer given smoking — gives a Bayesian network over coded variables, and the same mechanism carries continuous variables.

### Conditions

A condition is an object. Every key must hold.

| Form | Holds when |
|---|---|
| `{ "sex": 2 }` | the variable equals the level (by value or label) |
| `{ "site": [1, 2, 3] }` | it equals any of the levels |
| `{ "age": { "min": 50, "max": 69 } }` | 50 ≤ age ≤ 69 |
| `{ "bmi": { "above": 30 } }` | bmi > 30 (also `below`) |
| `{ "status": { "in": [1, 2] } }`, `{ "status": { "not": 3 } }` | one of, none of |
| `{ "weight": { "kind": "missing" } }` | the value is of that kind: `value`, `structural`, `missing` or `absent` (a list of kinds means any of them) |
| `{ "middle_name": { "present": false } }` | the property is left out |
| `{ "pregnancies": { "count": { "min": 1 } } }` | a list has that many entries (a number, or `min`/`max`/`above`/`below`) |
| `{ "any": [ … ] }`, `{ "all": [ … ] }`, `{ "not": { … } }` | any, all, none of the conditions inside |

Special codes never satisfy a range: a weight of `-999` is not "below 50". Dates are written as ISO text: `{ "enrolment_date": { "min": "2011-01-01" } }`.

**Where names are looked up.** A condition, formula or model for `pregnancies[].outcome` sees the fields of its own entry first, then the variables of the record that contains the list. So `age_at_enrolment` can be used inside a pregnancy. When an entry has a field with the same name as an outer variable, `../weight_kg` reaches the outer one. In formulas, a name with punctuation is quoted with backticks: `` `../weight_kg` ``.

### `formula`: derived variables

```json
"bmi":        { "formula": "weight_kg / (height_cm / 100) ^ 2" },
"pack_years": { "formula": "cigarettes_per_day / 20 * (age - age_started_smoking)" },
"age_group":  { "formula": "age < 50 ? 1 : age < 65 ? 2 : 3" },
"follow_up":  { "formula": "min(time_to_event, time_to_censoring)" }
```

| | |
|---|---|
| Arithmetic | `+ - * / %`, `^` (power), parentheses |
| Comparison and logic | `== != < <= > >=`, `&& || !`, `cond ? a : b` |
| Functions | `min`, `max`, `abs`, `sqrt`, `exp`, `log`/`ln`, `log10`, `log2`, `floor`, `ceil`, `round(x)`, `round(x, places)`, `clamp(x, low, high)`, `if(cond, a, b)`, `coalesce(a, b, …)` |
| Dates | `years(from, to)`, `days(from, to)`, `date("2020-01-01")`, `year(d)` |
| Kinds | `isValue(x)`, `isMissing(x)`, `isNotApplicable(x)`, `isPresent(x)` |
| Constants | `pi`, `e` |

Variables are read as numbers: measurements as they are, dates as day numbers, coded levels as their code. Text values compare with text: `status == "active"`.

**A special code is not a number.** If `weight_kg` is `-999` (refused), `weight_kg / …` has no value, and `bmi` has none either. The code it is given follows the reason:

- an input is missing (refused, don't know, `null`): the derived variable takes one of its own missing codes, as body mass index does when the weight was refused;
- an input did not apply: it takes its "not applicable" code, as pack-years do for someone who never smoked. This also holds when one input did not apply and another is missing.

Only the inputs the formula actually reads for the record count, so `smoker == 1 ? per_day * years / 20 : 0` gives never-smokers 0, whatever their skipped answers hold. A variable that has only one kind of code takes that one for either reason. With no code to take, a rule of the schema that leaves one value only decides (never-smokers have 0 pack-years); otherwise an optional property is left out, and a required one is given a value the schema allows, because the record has to be valid (give such a variable a code in the schema if it can go without a value).

This is the behaviour of a derived variable in a real dataset, and it is why formulas and [missing data](#missing-missing-data) work together: when weight goes missing, body mass index goes missing with it. To test for a code, compare the variable with it directly (`smoking_status == -666`) or use `isMissing(x)` and `isNotApplicable(x)`.

A variable may refer to variables that come later in the schema; the order of drawing follows the dependencies. A circular reference is an error.

Three details decide what ends up in the data:

- **The result is stored the way the variable is stored.** It is rounded to the variable's decimals (a whole number for an integer variable, a day for a date), so `round(x, 2)` inside a formula cannot give more places than the variable has. To keep more, set `decimals` on the entry: `"followup_years": { "formula": "years_followed", "decimals": 2 }`. When another formula needs the unrounded number, compute it once as a [latent variable](#latent-helper-variables) and let both read that.
- **A result the schema does not allow** (a BMI of 80 where the maximum is 70) makes the record be drawn again. The check report tells you when that happens often, since it distorts the inputs. Where a rule of the schema has already decided that the variable does not apply to the record, the rule's code is written and the formula's result does not matter.
- **A formula decides the value by itself.** `probabilities`, `values` or a distribution beside `formula` (or beside `value`) would have no effect and are reported as a `conflict`. To let a share of records hold a missing code instead of the computed value, use the [`missing`](#missing-missing-data) section; to compute the value for some records only, put the formula in one of the [`cases`](#cases-a-different-distribution-for-different-records).

Formulas are parsed and interpreted by schemasim. They are never run as code.

### `model`: regression models

A model makes a variable depend on others through effect sizes of the kind papers report.

```json
"lung_cancer": {
  "model": {
    "type": "logistic",
    "prevalence": 0.04,
    "terms": [
      { "variable": "age", "per": 10, "center": 60, "oddsRatio": 1.8 },
      { "variable": "smoking_status", "level": "Current", "oddsRatio": 12 },
      { "variable": "smoking_status", "level": "Former", "oddsRatio": 4 },
      { "when": { "sex": "Male", "asbestos_exposure": 1 }, "oddsRatio": 2.5 }
    ]
  }
}
```

**Terms.** Each term says what it multiplies and how strongly.

| Key | Meaning |
|---|---|
| `variable` | the predictor |
| `level` | with `variable`: an indicator that the predictor is this level, or one of a list |
| `per` | for a numeric predictor: the effect is per this many units (default 1) |
| `center` | for a numeric predictor: the value at which the term is zero (default 0). Set it to a typical value so that the baseline describes a typical person |
| `when` | instead of `variable`: an indicator that a [condition](#conditions) holds (interactions, combined groups) |
| `beta` | the coefficient on the model's own scale |
| `oddsRatio`, `rateRatio`, `hazardRatio`, `ratio` | the same as a ratio, `exp(beta)` |

Give exactly one effect size per term. A ratio that does not match the model (a `hazardRatio` in a logistic model) is read as the model's own ratio, with a warning. A predictor that is not a number in some record — not applicable, missing — contributes nothing there: the record counts as reference. A predictor can be a [latent variable](#latent-helper-variables).

A term has one of three forms: `variable` with `level` (an indicator), `variable` with optional `per` and `center` (a numeric predictor), or `when` (an indicator of a condition). A key of another form beside it would have no effect and is an error (`bad-term`), as is a `level` that the predictor does not have (`unknown-level`). Effect sizes must be numbers that can be worked with: a coefficient beyond 1e300 in size, a `per` that makes the effect of one unit zero or infinite, or a `beta` whose ratio `exp(beta)` is zero or infinite is an error. Extreme values of a predictor give extreme records, never invalid ones.

**The reference group** is the group for which every term is zero: every indicator off, every numeric predictor at its `center`.

| `type` | The model | Where it starts | Effect sizes |
|---|---|---|---|
| `logistic` | P(event) = expit(intercept + Σ terms) | one of `baseline` (probability in the reference group), `intercept` (its log-odds), `prevalence` (overall probability) | `oddsRatio` |
| `ordinal` | proportional odds over ordered levels | `baseline`: probabilities of the levels, in order, in the reference group | `oddsRatio` of being in a higher level |
| `multinomial` | one set of terms per level | `baseline`: probabilities in the reference group; `levels`: terms by level; `reference` (default: the first) | `oddsRatio` against the reference level |
| `linear` | Y ~ Normal(intercept + Σ terms, `sd`) | `intercept`, or `mean` (overall mean) | `beta`, in the units of Y |
| `linear` with `"link": "log"` | log Y ~ Normal(…, `sd`) | `baseline` (median in the reference group), `intercept` (its logarithm), or `mean` | `ratio` of medians |
| `poisson` | Y ~ Poisson(baseline × Π ratios) | `baseline` (mean count in the reference group), `intercept` (its logarithm), or `mean` | `rateRatio` |
| `negbinomial` | the same with `dispersion` (variance = mean + mean² / dispersion) | as `poisson` | `rateRatio` |
| `survival` | time to event, Weibull baseline, proportional hazards | `median` time in the reference group or `scale`; `shape` (default 1: constant hazard) | `hazardRatio` |

Details per type:

- **`logistic`**: `event` names the level being modelled; by default the level `1`, `true` or "Yes". The other substantive levels share the remaining probability in the proportions they would have had anyway (given by `probabilities` beside the model, or equal). The event may be one number of a range (`"event": 0` for a count): the other numbers then share the rest, along a distribution written beside the model if there is one.
- **`ordinal`**: a positive term shifts towards the *later* levels of `baseline`; the odds ratio applies to every cut-point alike.
- **`ordinal` and `multinomial`**: `baseline` names the substantive levels, so beside the model only special codes may be given a probability. `values`, a distribution, or a probability for a substantive level beside it is a `conflict`.
- **`linear`, the count models and `survival`**: beside the model, `min` and `max` bound the values and `probabilities` gives the share of codes. A distribution beside such a model would have no effect and is a `conflict`, as are `values` or probabilities that leave the model nothing to draw. `dispersion` belongs to `negbinomial` only and must be at least 1e-9 (a very large one gives Poisson counts).
- **Special codes beside a model.** A special code given a probability beside a model (`{ "probabilities": { "-999": 0.02 }, "model": { … } }`) is held by that share of the records to which the question applies, whatever the terms say. The model decides among the others: `baseline`, `prevalence`, `mean` and the effect sizes describe the records that hold a substantive value (those who answered). This holds for every type of model. Without a probability, no record holds a special code.
- **A number with a share of its own.** A number listed beside a numeric model (`"probabilities": { "0": 0.4 }`: four in ten drink nothing) keeps that share whatever the terms say. `baseline`, `intercept` and the effect sizes then describe the values the model draws, and `mean` is the mean of all the numbers of the variable, those included. A labelled number beside the range that is given no share (`0` = "None" beside 1 to 100) is a number like those of the range: in each record it takes the probability that the record's own distribution gives it, so heavier drinkers have fewer zeros. A number that stands for a category (`99` = "31 or more") gets next to nothing that way: give it a share.
- **`survival`**: the model gives the time to the event. A dataset rarely holds that time itself; it holds the follow-up time and whether the event happened. So make the event time a [latent variable](#latent-helper-variables) with the model, and derive what the schema holds from it:

  ```json
  "latent": {
    "event_time": {
      "model": { "type": "survival", "shape": 1.3, "median": 20, "terms": [
        { "variable": "smoker", "level": "Yes", "hazardRatio": 2.0 },
        { "variable": "age", "per": 10, "center": 60, "hazardRatio": 1.5 }
      ] }
    },
    "censoring_time": { "dist": "uniform", "min": 6, "max": 12 }
  },
  "variables": {
    "followup_years": { "formula": "min(event_time, censoring_time)" },
    "event":          { "formula": "event_time <= censoring_time ? 1 : 0" }
  }
  ```

  A Cox model fitted to the simulated data finds the hazard ratios again. A second latent event time, with `min()` over both, gives competing risks.

**Asking for the overall figure.** Papers report a prevalence and odds ratios, not an intercept. With `prevalence` (logistic) or `mean` (linear and count models), schemasim finds the intercept for you: it simulates a pilot sample (4,000 records by default), collects the linear predictors of the records that hold a substantive value, and solves for the intercept that gives the overall figure. The figure is therefore a prevalence, or a mean, among those records: special codes are not part of it, and the check report compares on the same basis. The odds ratios stay exactly as given. Models that depend on one another are fitted in the order in which they are drawn. The check report shows the figure you asked for next to the one that came out. When no intercept can give the figure, a warning (`calibration-skipped`) says so and the figure is used as the reference-group value.

### Lists, identifiers and optional properties

**`count`** sets the number of entries of a list. It is always kept within the schema's `minItems` and `maxItems`, and within what the rules of the schema require (an empty list for people who were never pregnant).

| Form | Meaning |
|---|---|
| `"count": 3` | always three |
| `"count": { "probabilities": { "0": 0.2, "1": 0.5, "2": 0.3 } }` | a distribution over lengths |
| `"count": { "dist": "poisson", "mean": 2.4 }` | any [distribution](#numbers-and-dates-distributions) |
| `"count": { "equals": "number_of_pregnancies" }` | as many as another variable says |
| `"count": { "formula": "max(0, floor(followup_years))" }` | computed |
| `"count": { "cases": [{ "when": { … }, "dist": "poisson", "mean": 3 }, { "mean": 1 }] }` | by group |

The cases of a count are complete in themselves: give the count of the remaining records in a last case without `when`. A key beside `cases`, or `when` outside a case, is an error (`bad-count`).

By default a list gets a few entries: every allowed length from the minimum up to five more, equally likely.

**`include`**, for a list of distinct codes ("tick all that apply"), gives the probability that each code is ticked, independently:

```json
"symptoms": { "include": { "Cough": 0.4, "Fever": 0.25, "Fatigue": 0.6 } }
```

**`ascending`** makes the values rise from one entry to the next: `"visits[].visit_date": { "ascending": true }`. The values are drawn as specified and then put in order along the list; entries keep their place and their number, and an entry holding a special code keeps it.

- Whatever an entry works out from a rising field (a formula, a model, cases, a rule of the schema) follows the value the entry ends up with: the year of a visit is the year of its date, and a model on the age at a visit keeps its slope.
- Several fields of a list may rise, each decided for itself. A field with `x-role: "time key"` rises by default; `true` on another field leaves that as it is, and `false` on the time key switches off that field only.
- Values may repeat: two visits can fall on the same date where the schema does not forbid it.
- A rising field that is itself computed keeps its sorted values.
- A [correlation](#correlations) with a rising field is weakened by the ordering. To tie a field to a rising one, give it a model or a formula.

**`sequence`** numbers the entries of a list 1, 2, 3 … (or first, second … allowed value) through a field of the entries: `"visits[].visit_number": { "sequence": true }`. This is the default for a field of a list entry with `x-role: "entity key"` or `"primary key"`. On the values of a list of plain values, on a field of a group inside an entry, and anywhere inside a lookup it is an error (`not-in-a-list`).

On a variable that is in no list, `sequence` numbers the records: the first record of the dataset holds 1, the second 2, and so on, whatever the seed, also when a run starts further on (`--start`) or is written in parts (`--parts`). The variable needs a range of numbers that holds 1 (otherwise `not-enumerable`; for identifiers of another form use `unique`). The table can then have no more records than the range has numbers from 1 upwards: asking for more is an error, as for `unique`.

**`unique`** gives every record a different value. It is the default for a variable of the table with `x-role: "primary key"` (and for an `"entity key"` when the table has no time key). The values come in a scrambled order, not 1, 2, 3. Asking for more records than there are distinct values is an error.

Both need values that can be counted through: a pattern, a range of whole numbers, or a list of codes (taken in the order of the schema). Anything else is an error (`not-enumerable`).

**`present`** is the probability that an optional property is present: `"middle_initial": { "present": 0.6 }`. A property the schema requires is always present. By default an optional property that the schema declares is present, unless a rule leaves it out or `maxProperties` leaves no room; then as many are given as the limit allows, and which ones are left out differs from record to record.

**Longitudinal values.** To make repeated measurements hang together within a person, give the person a latent variable and let every entry depend on it:

```json
"latent": { "usual_weight": { "mean": 76, "sd": 14 } },
"variables": {
  "weight_kg": { "formula": "usual_weight" },
  "followup_visits[].weight_kg": {
    "model": { "type": "linear", "intercept": 0, "sd": 2.5, "terms": [
      { "variable": "usual_weight", "beta": 1 },
      { "variable": "visit_number", "beta": 0.3 }
    ] }
  }
}
```

Every visit then scatters around the person's own level (a random intercept), with a drift of 0.3 kg per visit.

## `joint`: tables of combinations

When you have a cross-tabulation, give it as it is.

```json
"joint": [
  {
    "variables": ["sex", "smoking_status"],
    "table": [
      { "sex": "Male",   "smoking_status": "Never",   "p": 0.20 },
      { "sex": "Male",   "smoking_status": "Former",  "p": 0.16 },
      { "sex": "Male",   "smoking_status": "Current", "p": 0.09 },
      { "sex": "Female", "smoking_status": "Never",   "p": 0.34 },
      { "sex": "Female", "smoking_status": "Former",  "p": 0.14 },
      { "sex": "Female", "smoking_status": "Current", "p": 0.07 }
    ]
  }
]
```

- The weight of a row goes under `p` (or `weight`, `n`, `count`); weights are rescaled, so counts from a table work as they are.
- `"rows": [["Male", "Never", 0.20], …]` is the same in compact form: one value per variable, then the weight.
- A cell can be a range of a numeric variable: `{ "age": { "min": 50, "max": 59 }, "sex": "Male", "n": 412 }`. Values are then drawn within the range, along the variable's own distribution if `variables` gives it one (whatever its family; its own `min` and `max` still hold), evenly otherwise. A range outside the variable's own `min` and `max` is an error (`bad-range`).
- A row holds the variables of the table, one weight, and optionally a `note`. A table lists each variable once, has at least one row, and gives its rows under `table` or under `rows`, not both.
- The variables of a table must belong to the same record (all at the top level, or all fields of the same list entry). A variable can be in one table only, and cannot also have `probabilities`, a `formula` or a `model`.

A table over many variables is a full joint distribution. It grows quickly; for more than three or four variables, chains of [`cases`](#cases-a-different-distribution-for-different-records) and [models](#model-regression-models) say the same with far fewer numbers.

## `correlations`

```json
"correlations": [
  { "pairs": [["height_cm", "weight_kg", 0.45], ["weight_kg", "waist_cm", 0.8]] },
  {
    "variables": ["sbp", "dbp", "pulse"],
    "matrix": [[1, 0.7, 0.2], [0.7, 1, 0.3], [0.2, 0.3, 1]],
    "method": "pearson"
  }
]
```

Each block ties a set of variables together with a Gaussian copula: the variables keep exactly the marginal distributions you gave them, and their ranks are correlated.

- `method` says what your numbers are: `"spearman"` (the default; what a copula controls), `"kendall"`, or `"pearson"` (taken as the correlation of the underlying normal scores, which equals the Pearson correlation for normal variables).
- Pairs you do not mention are uncorrelated. Variables of a block must belong to the same record, and a variable can be in one block only. Give each pair once, with a correlation between −1 and 1; a block has `pairs`, or `variables` with `matrix`.
- The levels of a coded variable are taken in the order of their values, whatever order you list them in.
- Special codes stay out of it: which records hold one is decided independently, and the correlation holds among the records with a substantive value in both variables. The check report computes it on those.
- Correlations taken from different sources often cannot all hold together. Such a matrix is replaced by the nearest valid one, with a warning.
- Correlations work best between numeric variables. For coded variables, and wherever a rule of the schema or a model decides the value, the achieved correlation is weaker than asked; the check report shows asked against simulated for every pair. For a strong, structural dependence, use a [model](#model-regression-models) instead.

## `latent`: helper variables

A latent variable is drawn like any other and can be used in conditions, formulas and models, but is not written to the output. Uses:

- an unmeasured common cause (frailty, socio-economic position) that makes several variables go together;
- a person-level level for repeated measurements;
- an event time before censoring;
- an intermediate step that keeps formulas readable.

```json
"latent": {
  "frailty":         { "dist": "normal", "mean": 0, "sd": 1 },
  "quit_fraction":   { "dist": "beta", "alpha": 2, "beta": 3 },
  "exposure_group":  { "values": { "low": 6, "medium": 3, "high": 1 } },
  "event_time":      { "model": { "type": "survival", "median": 20, "terms": [{ "variable": "smoker", "level": 1, "hazardRatio": 2 }] } },
  "visits[].noise":  { "mean": 0, "sd": 1 }
}
```

A latent variable takes a distribution, `values` (or `probabilities`), a `value`, a `formula`, a `model`, or `cases`. Its name must differ from the schema's variables. A model for a latent variable is `survival`, `linear`, `poisson`, `negbinomial` or `logistic` (which gives 1 or 0), started with `baseline`, `intercept`, or `median`/`scale`; an overall figure (`prevalence`, `mean`) cannot be asked of a variable that is never observed. A name with a path prefix (`visits[].noise`) belongs to the entries of that list and is drawn anew for each entry.

## `missing`: missing data

Nothing is missing unless you ask. Missing values are produced in a second step: the complete data are simulated first, then some values are replaced by a missing code. Models, conditions and formulas elsewhere in the specification always see the complete data, so the mechanism is exactly the one you describe.

```json
"missing": {
  "rate": 0.02,
  "except": ["age", "sex"],
  "variables": {
    "pulse": 0.04,
    "income": { "rate": 0.03, "cases": [{ "when": { "education": [1, 2] }, "rate": 0.12 }], "as": 9 },
    "waist_cm": { "model": { "baseline": 0.02, "terms": [{ "variable": "questionnaire_mode", "level": "Online", "oddsRatio": 4 }] } },
    "alcohol_units": { "model": { "baseline": 0.03, "terms": [{ "variable": "alcohol_units", "per": 10, "oddsRatio": 1.5 }] }, "as": { "-999": 3, "-888": 1 } }
  }
}
```

| Mechanism | How to say it |
|---|---|
| **Missing completely at random (MCAR)**: the same chance for everyone | `"pulse": 0.04`, or `{ "rate": 0.04 }` |
| **Missing at random (MAR)**: the chance depends on other, observed variables | `cases` (a rate per group; `rate` is the rate otherwise), or `model` (a logistic model with `terms`, starting from `baseline`, a probability strictly between 0 and 1, or from `intercept`, its log-odds) on other variables |
| **Missing not at random (MNAR)**: the chance depends on the value itself | a `model` or `cases` that mentions the variable itself; the true value is used |

- **`missing.rate`** applies one MCAR rate to every variable that can hold a missing value, except identifiers and keys, and except derived variables (which go missing through their inputs). `except` lists further exclusions, as a list of variable paths. Entries under `missing.variables` take precedence.
- **Which code is written.** By default one of the variable's missing codes, picked at random when it has several; `null` when it has no code but allows `null`; and for an optional property with neither, the property is left out. `as` chooses: one code (`"as": -999`), several, equally likely (`"as": [-999, -888]`), or with weights (`"as": { "-999": 3, "-888": 1 }`). `"omit": true` leaves the property out instead, where the schema does not require it. `as` and `"omit": true` exclude each other, and `as` must name at least one code with a weight above zero.
- **Only substantive values go missing.** A value that is "not applicable" stays so: someone who never smoked has no number of cigarettes to refuse.
- **Derived variables follow their inputs.** A variable computed by a `formula` is recomputed from the data as reported, so it is missing exactly when an input is. It takes one of its missing codes (or `null`, or is left out, as above); a variable that has only a "not applicable" code takes that.
- **Rules of the schema still hold.** Where a rule requires a substantive value (a list that must not be empty), the value is kept, and the check report counts such cases.
- A variable that has no missing code, does not allow `null` and is required cannot be missing; asking for it gives a warning. If one of its levels does mean "missing", name it with `as`, or reclassify it under [`kinds`](#kinds-saying-what-a-code-means).
- An entry may carry a `note` (free text, ignored), like the entries under `variables`.

Missing codes can also be given a probability directly in a variable's `probabilities`. That is simpler when all you want is "1% refused"; the `missing` section is for mechanisms.

## `kinds`: saying what a code means

When `schemasim describe` shows that a code was read wrongly — a `9` that means "unknown" taken for an answer, a `0` labelled "None" taken for missing — correct it:

```json
"kinds": {
  "marital_status": { "9": "missing" },
  "tumour_grade":   { "Not graded": "structural", "0": "value" }
}
```

Kinds are `value`, `structural` (not applicable) and `missing`. Levels are named by value or label.

## `order`

Variables are drawn in an order that respects the rules of the schema (a gate before what it gates) and the dependencies of the specification (predictors before outcomes). `"order": ["a", "b", "c"]` adds the requirement that each listed variable comes after the previous one. It is rarely needed; the check report prints the order in use.

A rule written from the side of the follow-up question (its condition asks for a "not applicable" code that nothing else produces, or whether an optional answer was given) is read the other way round, so that both groups occur: the question that decides is drawn first. This is never done where it would produce a missing code, and never for a variable the specification says something about.

## How the schema and the specification combine

**The schema always wins.** Every record is valid against it, whatever the specification says. The specification chooses among the values that the schema, with its rules, still allows for the record at hand.

The table as a whole is held to the schema too. Its number of records and `uniqueItems` are met as it is made. What else the index schema requires of the whole array (`contains`, `prefixItems`, `anyOf` or `not` over the array…) is not aimed for while records are drawn: the complete table is checked against it and rejected if it fails. A specification that makes such a table unlikely, say a `contains` that asks for a case when cases are rare, stops the run with a message that says which condition failed.

For each record, variables are drawn one after the other. When a variable's turn comes:

1. The rules of the schema are applied to what has been drawn so far. They may fix the value (a skip code), forbid some values (no prostate cancer in women), or leave everything open.
2. If the specification's distribution has probability on values that are still allowed, the value is drawn from that part, in the specified proportions. So `"cancer_site": { "weights": { … } }` over all sites gives each sex its own sites in the right relative frequencies.
3. If nothing of the specified distribution is allowed, a substantive value the schema allows is drawn; failing that a "not applicable" code; failing that a missing code.
4. Before a value is accepted, schemasim checks that the variables still to come can be completed. A value that would leave a later variable without any allowed value is not drawn.

In rare cases (rules over many variables at once) a record still cannot be completed. It is then started again; the check report says how often that happens and for which variable. A specification that makes this frequent contradicts the schema somewhere.

Three consequences are worth knowing:

- **Probabilities are conditional on applicability.** `"smoking_status": { "probabilities": { "Current": 0.35, "Former": 0.65 } }` describes ever-smokers, if a rule sends never-smokers to `-666`. The check report shows both views: the share of all records, and the share among records where the specification applied.
- **Gates come first.** To control how many people are asked a question, specify the gate (`ever_smoked`), not the gated variable.
- **Put dependencies in the direction the rules run.** If the schema's rule reads `if sex = male then cancer_site ≠ ovary`, drawing sex first and then the site is natural. A specification that makes sex depend on the site would force the order the other way round and is reported as a circular dependency.

## Reading the check report

`schemasim check` simulates a pilot sample (2,000 records unless you say otherwise) and sets it against the specification, variable by variable. For each one it shows what you asked for, what came out, and which rules of the schema stepped in.

A pilot is a sample, so it never matches to the last digit, and the report only remarks on differences that chance does not explain:

| Compared | Remarked on when the difference is |
|---|---|
| the share of a level | more than 4 standard errors, and more than 3 percentage points |
| a mean | more than 4 standard errors, and more than a tenth of a standard deviation |
| the share missing | more than 4 standard errors, and more than 2 percentage points |

Shares are compared among the records to which the specification applied, so a skip pattern that sends half of the records to "not applicable" is not a difference. When a remark does appear, it nearly always means that a rule of the schema, a truncation at the schema's range, or another part of the specification pulls the variable away from what its own entry says. A variable computed by a `formula` that also has a rate under `missing.variables` is the exception by design: a computed value is also missing wherever one of its inputs is, and the remark says so. A larger pilot (`-n 20000`) narrows the standard errors and shows smaller disagreements.

The report also gives the order in which variables are drawn, the figure each calibrated model was asked for next to the one it reached, asked against simulated correlations, how many records needed a second attempt and for which variable, and the speed, from which it estimates the time a full run will take (`--plan <records>`).

The summary counts as specified the variables the specification mentions: an entry under `variables`, a joint table, a correlation, or a rate under `missing`. An identifier or an entry number that nobody mentioned is shown as what it is by its role.

**Can the run be made at all?** The check answers that too. The run that counts is the one given with `--plan`, else the `records` of the specification, else the default. If the table cannot have that many records (an identifier with fewer values, `maxItems`, `minItems`, or rows that must all differ and run out), that is an error of the report, in the words `schemasim simulate` would stop with, and no time is estimated. The pilot is then as large as the table can be, so the rest of the report is still there. Whether rows that must differ run out is found by drawing them, up to 100,000 records. What the schema requires of the table as a whole is checked the same way: when the pilot reaches the size of the run, its first records are the run's table, and a table that fails is an error (`table`); a shorter pilot that fails is a warning, since more records may still meet the condition, or fail it.

## Messages

Every problem has a severity, a stable code, the path of the entry concerned, a message and often a hint. `schemasim check` prints them; in the API they are `report.issues` and `SchemaSimError.details.issues`.

Errors — the specification cannot be used until they are fixed:

| Code | Meaning |
|---|---|
| `unknown-key` | a key that does not exist; the hint suggests the nearest one |
| `malformed-entry` | an entry that cannot be read at all, or a key that holds a value of the wrong kind (`"sequence": "yes"`) |
| `bad-spec`, `bad-root`, `bad-seed` | the specification is not a JSON object; `root` is not text; `seed` is neither a number nor text |
| `unknown-variable` | no variable with that path; the hint suggests the nearest |
| `unknown-level` | no such level; the hint lists the levels |
| `self-reference`, `circular-dependency` | a variable depends on itself, directly or through others; a circle is reported at each entry that closes it, together with the other mistakes |
| `conflict` | two things that exclude each other: `formula` with `model`; `probabilities` or a distribution beside a `formula` or `value`; a distribution or `values` beside a numeric model; anything but special codes beside an ordinal or multinomial model; `as` with `omit`; `rate` beside a missingness model that has its own baseline; `unique` or `sequence` on a variable of a joint table; a variable in two joint tables or correlation blocks |
| `bad-probability`, `probabilities-exceed-one`, `duplicate-level`, `nothing-to-draw` | probabilities that are not probabilities |
| `incomplete-distribution`, `unknown-distribution`, `bad-distribution`, `bad-number`, `bad-date`, `bad-range`, `bad-iqr`, `bad-bin`, `bad-quantile` | a distribution that cannot be built |
| `distribution-outside-schema` | none of the distribution lies on values the schema allows |
| `not-numeric` | a distribution or numeric model for a variable without numbers |
| `invalid-value` | a value under `values` that the schema does not allow |
| `bad-formula` | a formula that does not parse or names an unknown variable or function |
| `bad-model`, `bad-term`, `bad-terms` | a model that is incomplete or malformed |
| `bad-cases`, `bad-case`, `bad-condition`, `bad-levels`, `empty-test` | malformed cases or conditions |
| `bad-joint`, `bad-correlations`, `bad-latent`, `name-clash`, `bad-missing`, `bad-kinds`, `bad-kind`, `bad-order` | malformed sections |
| `not-a-list`, `not-in-a-list`, `not-a-property`, `not-enumerable`, `required-property`, `bad-count`, `bad-include`, `bad-ascending`, `bad-decimals`, `bad-records` | an option used where it does not apply |
| `generation` | no valid record could be produced at all, or a table whose rows must all differ ran out of rows before the planned number |
| `table` | the table of the planned run, which the pilot made record for record, fails what the schema requires of the table as a whole; simulating stops with the same message |
| `usage` | the table cannot have the number of records planned or asked for by `records`; simulating stops with the same message |
| `schema`, `spec` | the schema could not be read, or something in the specification went wrong that no other message covers; `check` reports here what simulating would throw |

Warnings — the specification works, but look:

| Code | Meaning |
|---|---|
| `distribution-mostly-outside-schema` | less than half of a distribution lies on allowed values |
| `probabilities-rescaled` | probabilities did not add up to 1 and were rescaled |
| `unknown-level` (in a condition) | a condition compares with a level the variable does not have, so it never holds (in a term of a model it is an error) |
| `unreachable-case` | a case after one that always applies |
| `effect-scale` | an effect size named for another kind of model |
| `correlations-inconsistent` | a correlation matrix that cannot hold was replaced by the nearest valid one |
| `correlation-ignored` | a correlation for a variable that is computed or fixed |
| `cannot-be-missing`, `nothing-can-be-missing`, `required-property` | missingness or absence asked where the schema cannot express it |
| `calibration-skipped` | too few records to fit a model to an overall figure, or no intercept gives it |
| `retries` | many records needed more than one attempt |
| `formula-out-of-range` | a formula often gives values the schema does not allow |
| `table` | the records of a pilot shorter than the run, taken as a table, fail what the schema requires of the table as a whole |
| `schema` | something about the schema itself that you should know |
