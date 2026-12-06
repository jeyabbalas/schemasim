# A guide to simulating epidemiological data

This guide explains the ideas behind schemasim and how to put them to work on the kind of data cancer epidemiology produces. The [specification reference](specification.md) lists every key; this is the place to learn which one to reach for.

The snippets use the three schemas in [`examples/`](../examples), so you can run all of them once schemasim is installed (`npm install -g schemasim`, Node.js 22 or later):

| Example | What it shows |
|---|---|
| [`smoking-survey`](../examples/smoking-survey) | ten variables, two stacked skip patterns, three special codes |
| [`cohort-followup`](../examples/cohort-followup) | time to event, competing risks, censoring, repeated visits |
| [`juniper-ridge`](../examples/juniper-ridge) | a schema package in eleven files with 60 variables and 45 rules |

- [1. Start with nothing](#1-start-with-nothing)
- [2. Answers, "not applicable" and missing](#2-answers-not-applicable-and-missing)
- [3. A Table 1 in ten lines](#3-a-table-1-in-ten-lines)
- [4. Making variables depend on each other](#4-making-variables-depend-on-each-other)
- [5. Models: effect sizes in, effect sizes out](#5-models-effect-sizes-in-effect-sizes-out)
- [6. Unmeasured causes](#6-unmeasured-causes)
- [7. Time to event](#7-time-to-event)
- [8. Repeated measurements and other nested values](#8-repeated-measurements-and-other-nested-values)
- [9. Missing data](#9-missing-data)
- [10. Other study designs](#10-other-study-designs)
- [11. Check, then simulate](#11-check-then-simulate)
- [12. How faithful should it be?](#12-how-faithful-should-it-be)
- [13. What simulated data are, and are not](#13-what-simulated-data-are-and-are-not)

## 1. Start with nothing

```sh
schemasim simulate smoking-survey.schema.json -n 1000 -o survey.csv
```

With a schema and nothing else, schemasim already writes a dataset in which every record is valid. For each variable it draws from the values the schema allows: each answer of a coded variable equally likely, a number anywhere in its range, a different identifier in every record. Skip patterns are honoured. Special codes for "not applicable" appear where a rule puts them and nowhere else; codes for refused or unknown do not appear at all.

That is enough to test a validator, a loader or a harmonisation script, because every branch of every rule gets exercised. It is not a believable population: half of the respondents have a university degree, ages are spread evenly from 18 to 89, and pack-years have nothing to do with cigarettes per day.

Everything else in this guide is about replacing those defaults, a variable at a time, with what you know. You never have to describe the whole table. Whatever you leave out keeps its default.

Two commands show you where you stand:

```sh
schemasim describe smoking-survey.schema.json   # names, levels, how each code was read, the rules
schemasim init smoking-survey.schema.json -o survey.spec.json   # a specification that states every default
```

In place of one schema file, every command takes a folder: the folder with the schema files, or one that holds them somewhere inside, such as the whole output of schemify or a clone of a repository. What is not a schema is passed over: toy data, ledgers, web pages, scripts. The [browser demo](https://jeyabbalas.github.io/schemasim/) takes the same folder, dropped on the page or chosen from a dialog; the files stay in your browser.

## 2. Answers, "not applicable" and missing

A cell of an epidemiological dataset can hold three kinds of thing, and treating them alike is the most common way to simulate nonsense.

| Kind | Example | In schemasim | When it is written |
|---|---|---|---|
| A substantive value | `14` cigarettes a day; `2` Former smoker | `value` | by default |
| The question did not apply | `-666` for a never-smoker's cigarettes per day | `structural` | only where a rule of the schema calls for it |
| A value exists but was not obtained | `-888` don't know, `-999` refused, `null` not measured | `missing` | only when you ask for it |

**"Not applicable" is not missing data.** A never-smoker's number of cigarettes is not unknown; there is no such number. It is decided by the design of the questionnaire, so in schemasim it is decided by the schema: the `if`/`then` rule that encodes the skip pattern. You cannot ask for more or fewer "not applicable" values in a specification, and you do not need to. Change how many people pass the gate (`ever_smoked`), and the gated variables follow.

**Missing values are a property of data collection**, so they are yours to specify: how often, for whom, and with which code. Nothing is missing unless you say so.

schemasim sorts each code into its kind from the schema's `x-value-kind: "sentinel"` annotation and the code's label, and in schemas without annotations from the label and from conventional codes. `schemasim describe` shows the decision next to every code:

```text
cigarettes_per_day  (number, cigarettes per day)  Cigarettes per day
    1 to 80, whole numbers
    -666  Not applicable (skipped by design)  <not applicable: by annotation>
    -888  Don't know  <missing: by annotation>
    -999  Refused  <missing: by annotation>
```

Read that listing once for every new schema. If a code was read wrongly (a `9` meaning "unknown" taken for an answer), one line under [`kinds`](specification.md#kinds-saying-what-a-code-means) corrects it.

### Skip patterns and the universe of a question

A skip pattern defines the *universe* of a question: the people it was put to. In the survey example the universes nest:

```text
everyone                    ever_smoked
  ever-smokers              smoking_status, age_started, cigarettes_per_day
    former smokers          years_since_quit
```

The rule to remember is that **a specification describes a variable within its universe.**

<!-- check: smoking-survey -->
```json
"smoking_status": { "probabilities": { "Current smoker": 0.35, "Former smoker": 0.64, "Refused": 0.01 } }
```

This says that 35% *of ever-smokers* smoke now. If 41% of respondents ever smoked, about 14% of all records hold "Current smoker" and 59% hold `-666`. This is how a paper reports it too ("among ever-smokers, 35% were current smokers"), so the numbers can be copied as they stand. The check report shows both views side by side.

The rules of the schema always win. Whatever a specification says, every record is valid; the specification chooses among the values the rules still allow for the record at hand. [The reference](specification.md#how-the-schema-and-the-specification-combine) describes this precisely.

## 3. A Table 1 in ten lines

Most uses need no more than the marginal distributions that a paper's Table 1 reports.

<!-- check: smoking-survey -->
```json
{
  "variables": {
    "age": { "mean": 47, "sd": 16 },
    "sex": { "probabilities": { "Male": 0.48, "Female": 0.52 } },
    "education": { "probabilities": { "1": 0.14, "2": 0.33, "3": 0.27, "4": 0.25, "Refused": 0.01 } },
    "ever_smoked": { "probabilities": { "Yes": 0.41, "No": 0.58, "Refused": 0.01 } },
    "cigarettes_per_day": { "probabilities": { "Don't know": 0.03, "Refused": 0.01 }, "median": 12, "iqr": [7, 20] }
  }
}
```

A few things happen that you did not have to ask for.

- **Levels by code or by label.** `"1"` and `"Less than secondary"` name the same level of `education`. Use whichever your source table uses.
- **Counts work as well as proportions.** With `weights` in place of `probabilities`, the numbers are rescaled, so the *n* column of a table can be typed in as it is.
- **The family follows the statistics.** A mean and standard deviation give a normal distribution. A median with quartiles gives a normal one when the quartiles lie symmetrically, and a lognormal one when the upper quartile lies further out, as it does here (7, 12, 20) and for most exposures and biomarkers. Papers report skewed variables as median and quartiles for that reason, and schemasim reads the choice the same way.
- **The schema's range is never left.** `age` is bounded at 18 to 89 by the schema, so the normal distribution is truncated there, and `cigarettes_per_day` is a whole number between 1 and 80. If a distribution lies mostly outside the allowed range, a warning says so; that is nearly always a unit mix-up (grams against kilograms, months against years).
- **A measurement and its codes share one entry.** `cigarettes_per_day` is "don't know" for 3% and refused for 1% of the people who were asked; the other 96% get a number.

Dates take the same keys with ISO dates, and `sd` in days:

<!-- check: cohort-followup -->
```json
"entry_date": { "dist": "uniform", "min": "2012-01-01", "max": "2015-12-31" }
```

When you want a particular family, name it with `dist`. There are seventeen, among them gamma, Weibull, beta, PERT, Poisson, negative binomial, a histogram from bins and a distribution through given quantiles. [The reference](specification.md#numbers-and-dates-distributions) has the table.

## 4. Making variables depend on each other

With marginals alone, every variable is independent of every other (apart from what the rules of the schema impose). Height does not differ by sex and body mass index is unrelated to weight. There are five ways to add dependence. They differ in what you need to know in order to use them.

| You have | Use | Kind of statement |
|---|---|---|
| a stratified table: the distribution of Y in each group of X | [`cases`](#cases-a-distribution-per-group) | conditional distribution |
| a cross-tabulation of two or three coded variables | [`joint`](#joint-a-cross-tabulation) | joint distribution |
| correlation coefficients between measurements | [`correlations`](#correlations-between-measurements) | joint distribution, margins kept |
| effect sizes: odds ratios, hazard ratios, slopes | [`model`](#5-models-effect-sizes-in-effect-sizes-out) | regression |
| the definition of a derived variable | [`formula`](#formulas-derived-variables) | deterministic |

They can be mixed freely. Each variable gets one of them, and the variables it depends on are drawn first.

### Cases: a distribution per group

<!-- check: cohort-followup -->
```json
"smoking": {
  "cases": [
    { "when": { "sex": "Male" }, "probabilities": { "Never": 0.38, "Former": 0.42, "Current": 0.19, "Refused": 0.01 } },
    { "probabilities": { "Never": 0.55, "Former": 0.30, "Current": 0.14, "Refused": 0.01 } }
  ]
},
"height_cm": {
  "cases": [
    { "when": { "sex": "Male" }, "mean": 176, "sd": 7 },
    { "mean": 163, "sd": 6.5 }
  ]
}
```

The first case whose `when` holds is used; a case without `when` is the default. Conditions can test several variables, ranges (`{ "age": { "min": 50, "max": 69 } }`), kinds of value (`{ "weight_kg": { "kind": "missing" } }`) and the length of a list.

A set of cases for a coded variable is a **conditional probability table**: the distribution of a node given its parents. A specification in which smoking depends on sex, diabetes on age and body mass index, and cancer on all of them is a Bayesian network, drawn in the order of its arrows. schemasim does not ask you to declare the graph; it reads it off the `when` conditions, model terms and formulas, and reports a circular dependency if there is one.

Unlike a textbook Bayesian network, a node need not be discrete. The parent can be a number (a range in `when`), and the child can be a measurement with a different mean in each group, as `height_cm` above.

### Joint: a cross-tabulation

When a paper gives the cross-tabulation itself, type it in:

<!-- check: cohort-followup -->
```json
"joint": [
  {
    "variables": ["sex", "diabetes"],
    "rows": [
      ["Male", "Yes", 310], ["Male", "No", 2040],
      ["Female", "Yes", 250], ["Female", "No", 2400]
    ]
  }
]
```

Cells of a numeric variable can be ranges (age bands), and values are then drawn within the band. A table over all the variables of a dataset is its full joint distribution. In practice a full table is out of reach beyond three or four variables, since the number of cells multiplies with every variable and no publication reports them. Chains of cases and models describe the same joint distribution with a number of parameters that grows with the number of *arrows*.

### Correlations between measurements

<!-- check: juniper-ridge -->
```json
"correlations": [
  { "pairs": [["height_cm", "resting_pulse_bpm", -0.15], ["fruit_veg_servings_per_day", "moderate_activity_minutes_per_week", 0.3]] }
]
```

Each block ties variables together with a Gaussian copula. The point of a copula is that the marginal distributions stay exactly as you specified them, skewed or truncated as they may be, while the ranks are correlated. The numbers are Spearman correlations unless you say `"method": "pearson"` or `"kendall"`.

Correlation is the right tool for measurements that go together without one being a cause of the other in your account. Where a rule of the schema or a model decides a value, the achieved correlation is weaker than asked, and the check report shows asked against simulated for every pair. For a dependence that matters to the analysis you plan, use a model.

### Formulas: derived variables

<!-- check: cohort-followup -->
```json
"bmi": { "formula": "weight_kg / (height_cm / 100) ^ 2" }
```

A derived variable should be derived in the simulation too. Then it is consistent with its inputs in every record, and it inherits their missingness: if `weight_kg` is missing, `bmi` gets its own missing code, exactly as in a real dataset. Where an input did not apply, the derived variable does not apply either: pack-years computed from a never-smoker's skipped answers take their "not applicable" code, not a missing one. The formula language has arithmetic, comparisons, `cond ? a : b`, the usual functions and date arithmetic (`years(entry_date, exit_date)`). Formulas are interpreted by schemasim; they are never run as code.

The result is stored the way the variable is stored: rounded to its decimals, and checked against its range. A result outside the range makes the record be drawn again, which the check report counts.

## 5. Models: effect sizes in, effect sizes out

A model lets you state a dependence the way a paper reports it.

<!-- check: smoking-survey -->
```json
"ever_smoked": {
  "probabilities": { "Refused": 0.01 },
  "model": {
    "type": "logistic",
    "prevalence": 0.41,
    "terms": [
      { "variable": "sex", "level": "Male", "oddsRatio": 1.5 },
      { "variable": "education", "level": "University degree", "oddsRatio": 0.55 },
      { "variable": "age", "per": 10, "center": 45, "oddsRatio": 1.1 }
    ]
  }
}
```

| `type` | For | Effect size |
|---|---|---|
| `logistic` | a yes/no variable | odds ratio |
| `ordinal` | ordered categories (stage, education) | odds ratio of a higher category (proportional odds) |
| `multinomial` | unordered categories | odds ratio against a reference category |
| `linear` | a measurement | slope, in its own units |
| `linear` with `"link": "log"` | a skewed measurement | ratio of medians |
| `poisson`, `negbinomial` | a count | rate ratio |
| `survival` | a time to an event | hazard ratio |

### The reference group, and why to centre

Every model starts from a reference group: the people for whom every term is zero. For an indicator that means "not in that level". For a numeric predictor it means the value given as `center`, which defaults to 0. A reference group of newborns with a body mass index of zero is not what anyone means, so **centre numeric predictors at a typical value**: `"center": 60` for age, `"center": 27` for body mass index. `per` sets the unit of the effect: `"per": 10, "oddsRatio": 1.1` is 10% higher odds per ten years.

### Ask for the prevalence, not the intercept

Papers give "41% had ever smoked" and a table of odds ratios. Nobody reports an intercept. With `prevalence` (or `mean` for linear and count models), schemasim simulates a pilot sample, collects the linear predictor of every record to which the question applies, and solves for the intercept that produces the overall figure. The odds ratios stay exactly as given. The check report prints the target and what was reached:

```text
fitted to 41% with 1 (Yes): simulated 39.7%
```

The two differ by sampling error and no more: in a pilot of 2,000 records a share of 41% has a standard error of about 1.1 percentage points. With `-n 100000` the same line reads 41.0%. The figure is the share among the records that hold an answer; the 1% who refused are set apart.

If you do know the risk in the reference group, give `baseline` instead and no fitting takes place.

### What you will find when you analyse the data

A logistic regression of `ever_smoked` on sex, education and age, fitted to a large simulated sample, returns the odds ratios you specified, within sampling error. Two things are worth knowing before you compare.

- **The odds ratios you give are adjusted ones.** They are conditional on the other terms of the model. The crude odds ratio from a two-by-two table of the simulated data will differ, for two reasons: the predictors may be associated with one another (confounding, which you built in), and the odds ratio is not collapsible, so a crude odds ratio differs from the adjusted one even without confounding. If your source reports crude odds ratios for several exposures, entering them all into one model is not the same statement.
- **Special codes carry no effect.** A predictor that is refused, unknown or not applicable in some record contributes nothing there: the record counts as reference for that term. A model sees the complete data, before any [missingness](#9-missing-data) is applied.

### Measurements and counts

<!-- check: juniper-ridge -->
```json
"weight_kg": {
  "probabilities": { "-555": 0.02, "-999": 0.01 },
  "model": {
    "type": "linear", "link": "log", "baseline": 70, "sd": 0.17,
    "terms": [{ "variable": "height_cm", "per": 10, "center": 165, "ratio": 1.1 }]
  }
}
```

With `"link": "log"` the model is linear in the logarithm: the baseline is the median in the reference group, each term multiplies it, and `sd` is the spread on the log scale (0.17 is a coefficient of variation of about 17%). That suits weight, biomarkers and anything else that cannot be negative and has a long right tail. Without the link, terms add in the variable's own units.

Counts (number of pregnancies, of polyps, of visits) take `poisson`, or `negbinomial` with a `dispersion` when the variance exceeds the mean, as it nearly always does for counts of events per person.

## 6. Unmeasured causes

Real variables go together for reasons the dataset does not record: general health, socio-economic position, health consciousness. A **latent variable** is drawn like any other and can be used in conditions, models and formulas, but is not written out.

<!-- check: juniper-ridge -->
```json
{
  "latent": {
    "health_consciousness": { "dist": "normal", "mean": 0, "sd": 1 }
  },
  "variables": {
    "fruit_veg_servings_per_day": {
      "model": { "type": "linear", "intercept": 4, "sd": 1.6, "terms": [{ "variable": "health_consciousness", "beta": 0.9 }] }
    },
    "colorectal_screening_ever": {
      "model": { "type": "logistic", "baseline": 0.55, "terms": [{ "variable": "health_consciousness", "oddsRatio": 1.8 }] }
    }
  }
}
```

In the simulated data, people who eat more vegetables are screened more often, although neither variable mentions the other. An analysis of screening and diet finds an association that adjustment for the measured variables cannot remove. That is what an unmeasured confounder is, and simulating one is the direct way to see how a method behaves in its presence, or to demonstrate confounding in teaching.

The same device gives:

- **a frailty** that raises the hazard of several events at once;
- **a person's own level** around which repeated measurements scatter ([section 8](#8-repeated-measurements-and-other-nested-values));
- **a true value** behind a measurement with error: make the truth latent, and let the recorded variable be the truth plus noise;
- **an event time before censoring** ([section 7](#7-time-to-event)).

## 7. Time to event

A cohort dataset does not hold the time at which each person would develop cancer. It holds when follow-up ended and why. To simulate it faithfully, simulate what happens to a person, and then record it as a study would.

Give each person a latent time to each thing that can end their follow-up:

<!-- check: cohort-followup -->
```json
{
  "latent": {
    "years_to_cancer": {
      "model": {
        "type": "survival", "shape": 1.2, "median": 110,
        "terms": [
          { "variable": "age_at_entry", "per": 10, "center": 60, "hazardRatio": 1.8 },
          { "variable": "smoking", "level": "Current", "hazardRatio": 1.3 }
        ]
      }
    },
    "years_to_death": {
      "model": {
        "type": "survival", "shape": 1.4, "median": 38,
        "terms": [
          { "variable": "age_at_entry", "per": 10, "center": 60, "hazardRatio": 2.6 },
          { "variable": "smoking", "level": "Current", "hazardRatio": 2.2 }
        ]
      }
    },
    "years_to_loss": { "dist": "exponential", "rate": 0.012 },
    "years_to_end": { "formula": "years(entry_date, date(\"2022-12-31\"))" },
    "years_followed": { "formula": "min(years_to_cancer, years_to_death, years_to_loss, years_to_end)" }
  },
  "variables": {
    "followup_years": { "formula": "years_followed", "decimals": 2 },
    "exit_date": { "formula": "entry_date + years_followed * 365.25" },
    "exit_reason": {
      "formula": "years_to_cancer <= min(years_to_death, years_to_loss, years_to_end) ? 1 : years_to_death <= min(years_to_loss, years_to_end) ? 2 : years_to_loss <= years_to_end ? 3 : 0"
    }
  }
}
```

**The model.** `survival` is a Weibull model with proportional hazards. In the reference group the survival function is S(t) = exp(−(t / scale)^shape), and you give either `scale` or the `median` time. `shape` says how the hazard changes with time: 1 is a constant hazard (exponential), above 1 the hazard rises, which suits cancer incidence and mortality in adults. Each term multiplies the hazard by its `hazardRatio`.

A median of 110 years to colorectal cancer may look odd. It is only a way of setting the level: with shape 1.2 it puts the ten-year risk in the reference group at 1 − exp(−ln 2 × (10/110)^1.2), just under 4%. To choose a median from a risk *r* over *t* years: median = t × (ln 2 / −ln(1 − r))^(1/shape).

**What the dataset records.**

- Follow-up time is the earliest of the latent times: `min(…)`.
- The reason for exit is whichever came first. People who die first never get their cancer recorded, which is a **competing risk**; people lost to follow-up or still under observation at the end of the study are **censored**.
- `years_to_end` differs between people because they entered on different dates and the study ended on one date: **administrative censoring** with staggered entry.
- The exit date is the entry date plus the follow-up time, so the three variables agree in every record.

The schema of the example then takes over: its skip pattern gives `stage` the code `-666` for everyone whose `exit_reason` is not a cancer diagnosis, so the specification of `stage` describes diagnosed people only.

**What you will find.** A Cox model for cancer, censoring at death, loss and end of study, returns the hazard ratios of `years_to_cancer`. The latent times are drawn independently given the covariates, so censoring is non-informative given the covariates: the assumption under which the Cox model is valid. To break that assumption on purpose, let a [latent frailty](#6-unmeasured-causes) enter both the cancer and the death model.

Two limits. The time scale is time since entry, with age as a covariate; there is no built-in age-as-time-scale or left truncation. And a covariate that changes during follow-up cannot change the hazard from then on: hazards depend on what is known at entry.

## 8. Repeated measurements and other nested values

A list of entries per record (visits, pregnancies, tumours, relatives with cancer) is a small table inside each row. Its fields are addressed with `[]`:

| Path | Refers to |
|---|---|
| `visits` | the list itself: how many entries |
| `visits[].weight_kg` | the field `weight_kg` of every entry |
| `ancestry_groups[]` | every value of a list of plain values |
| `residence.region` | a field of a group |
| `biomarkers.*` | every value of a lookup |

### How many entries

<!-- check: cohort-followup -->
```json
"visits": { "count": { "formula": "min(5, floor(followup_years / 2))" } }
```

A visit every two years while under follow-up: someone followed for 3.4 years has one visit, someone who died in the first year has none. `count` also takes a fixed number, a distribution (`{ "dist": "poisson", "mean": 2.4 }`), probabilities per length, or the value of another variable (`{ "equals": "number_of_pregnancies" }`). It is always kept within what the schema allows, including rules such as "never pregnant, therefore an empty list".

### Order and numbering

Fields that the schema marks as the key of an entry (`x-role: "entity key"`) are numbered 1, 2, 3 along the list, and those marked as its time (`x-role: "time key"`) rise from one entry to the next, without your asking. For schemas without these annotations, `"sequence": true` and `"ascending": true` do the same.

Putting a list in order does not leave its entries at odds with themselves. Whatever an entry works out from a rising field follows the value the entry ends up with: the age at a visit computed from its date, a blood pressure modelled on that age, a rule of the schema that asks about it.

### Within-person correlation

Draw each visit's weight independently and a person's weight will jump by 20 kg between visits. Repeated measurements of one person are alike. Give the person a level and let each measurement scatter around it:

<!-- check: cohort-followup -->
```json
{
  "latent": {
    "usual_weight": { "dist": "lognormal", "median": 76, "iqr": [66, 88] }
  },
  "variables": {
    "weight_kg": {
      "model": { "type": "linear", "intercept": 0, "sd": 1.5, "terms": [{ "variable": "usual_weight", "beta": 1 }] }
    },
    "visits[].weight_kg": {
      "model": {
        "type": "linear", "intercept": 0, "sd": 1.5,
        "terms": [
          { "variable": "usual_weight", "beta": 1 },
          { "variable": "visit_number", "beta": 0.4 }
        ]
      }
    }
  }
}
```

This is a random-intercept model. The between-person standard deviation is that of `usual_weight` (about 16 kg here), the within-person one is 1.5 kg, so the intraclass correlation is 16² / (16² + 1.5²), about 0.99, as it is for body weight over a few years. A blood pressure or a dietary recall would have a far larger within-person share. The term on `visit_number` adds a drift of 0.4 kg per visit; a second latent variable used as a person's own slope would give random slopes.

A field of an entry can use the variables of the record that holds the list: `visits[].current_smoker` may depend on `smoking` at entry. When an entry has a field with the same name as an outer variable (`weight_kg` here), the plain name means the entry's own field and `../weight_kg` reaches the outer one.

### Tick all that apply

For a list of distinct codes, `include` gives the probability that each is ticked:

<!-- check: juniper-ridge -->
```json
"ancestry_groups": { "include": { "1": 0.1, "2": 0.05, "3": 0.6, "4": 0.04, "5": 0.15, "6": 0.02 } }
```

## 9. Missing data

Nothing is missing unless you ask. When you do, schemasim works in two steps: it simulates the complete data, and then replaces some values with a missing code. Models, conditions and formulas elsewhere in the specification always see the complete data. The mechanism is therefore exactly the one you wrote down, which is what makes simulated data useful for studying missing-data methods: you know the truth.

The three mechanisms of Rubin's classification differ in what the chance of being missing depends on.

| Mechanism | The chance that a value is missing depends on | A complete-case analysis is |
|---|---|---|
| **MCAR**, missing completely at random | nothing: it is the same for everyone | unbiased, only less precise |
| **MAR**, missing at random | other variables that were observed | biased in general; methods that use the observed variables (multiple imputation, inverse probability weighting) can correct it |
| **MNAR**, missing not at random | the value itself, or something unobserved | biased, and not correctable from the data alone |

<!-- check: cohort-followup -->
```json
"missing": {
  "variables": {
    "weight_kg": { "rate": 0.03 },
    "visits[].weight_kg": {
      "rate": 0.04,
      "cases": [{ "when": { "current_smoker": "Yes" }, "rate": 0.10 }]
    }
  }
}
```

The first entry is MCAR: 3% of baseline weights, whoever the person. The second is MAR: a visit's weight is missing for 10% of visits at which the person smokes and for 4% of the others.

For a graded dependence, use a logistic model. A term on the variable itself makes it MNAR:

<!-- check: juniper-ridge -->
```json
"missing": {
  "variables": {
    "household_income_band": {
      "model": { "baseline": 0.03, "terms": [{ "variable": "education_level", "level": [1, 2], "oddsRatio": 3 }] }
    },
    "drinks_per_week": {
      "note": "Heavier drinkers are less willing to say how much they drink.",
      "model": { "baseline": 0.02, "terms": [{ "variable": "drinks_per_week", "per": 7, "oddsRatio": 1.4 }] },
      "as": "Refused"
    }
  }
}
```

What to know when you use it:

- **Only substantive values go missing.** A "not applicable" stays what it is. The rates you give are rates among the people to whom the variable applies.
- **Which code is written.** One of the variable's own missing codes; `null` where the schema allows it and there is no code; a property left out where it is optional and has neither. `as` chooses among several codes, with weights if you like, so that "don't know" and "refused" can have different shares.
- **Derived variables follow their inputs.** `bmi` is computed from the data as reported. When weight is masked, body mass index becomes missing with it; you do not specify that, and you cannot contradict it.
- **Gated variables follow their gate.** When the answer to a gate question goes missing, the schema's rules decide what the questions behind it hold, as they do for any record.
- **Textbook MAR needs observed drivers.** The chance of missingness is computed from the complete data. If the variable that drives it is itself masked in some records, the mechanism is no longer MAR in the strict sense for those records. To study a method under clean MAR, drive missingness by variables that stay complete.
- `"missing": { "rate": 0.02 }` applies one MCAR rate to every variable that can be missing, except identifiers and derived variables. It is a quick way to make a dataset look used.

For "1% refused" with no mechanism behind it, it is simpler to list the code in the variable's `probabilities`, as in section 3.

## 10. Other study designs

schemasim simulates a table of independent records. That is a cross-sectional sample or a cohort as it stands. Other designs take one more thought.

**Case-control.** Either simulate a large cohort with an outcome model and sample cases and controls from it afterwards, with your own tools; this is the faithful way, and it is how a nested case-control study arises. Or use the symmetry of the odds ratio: fix the share of cases, and make *exposure* depend on case status. The exposure-disease odds ratio is the same whichever of the two is modelled.

```json
"case_status": { "probabilities": { "Case": 0.5, "Control": 0.5 } },
"ever_smoked": {
  "model": { "type": "logistic", "baseline": 0.38, "terms": [{ "variable": "case_status", "level": "Case", "oddsRatio": 2.4 }] }
}
```

Here `baseline` is the exposure prevalence among controls, which is the figure a case-control paper reports. Individual matching is not built in.

**Surveys with weights.** Design variables and weights are simulated like any other variable; schemasim does not derive weights from a sampling plan.

**Clustered data.** Records are independent. A cluster effect can be approximated by giving each level of a cluster variable (a site, a region) its own term in a model, but there are no shared random effects across records.

**Long format.** A table with one row per person and visit (an identifier that repeats, next to a time key) is simulated row by row like any other. Nothing ties the rows of one person together: their sex can change from row to row, and a person and visit can occur twice. Describe repeated observations as a list nested in the person's record, as schemify does, and reshape the result if you need the long form; that way the person exists once and the visits hang together.

**Several tables.** One index schema describes one table. Repeated observations belong in nested lists within it. Where a study delivers separate tables linked by an identifier, simulate each from its own schema; identifiers are then not linked between them.

The schemas of such a study often lie in one folder. Given the folder, schemasim does not guess: it lists the tables with the number of variables of each, under the shortest name that picks each one. The [`examples`](../examples) folder of this repository is such a folder, with three tables in it:

```sh
schemasim describe examples/
```

```text
These schema files describe 3 tables. Say which one to simulate with the option "root" (--root on the command line), by any of these names:
  baseline.schema.json         Juniper Ridge Cohort Study — Baseline with linked follow-up, 60 variables
  cohort-followup.schema.json  Cohort follow-up, 14 variables
  smoking-survey.schema.json   Smoking survey, 10 variables
```

There are three ways to say which:

```sh
schemasim simulate examples/ --root cohort-followup.schema.json -n 1000 -o followup.csv
schemasim simulate examples/cohort-followup/cohort-followup.schema.json -n 1000 -o followup.csv
schemasim init examples/ --root cohort-followup.schema.json -n 1000 -o followup.spec.json
schemasim simulate examples/ -s followup.spec.json -o followup.csv
```

The first names the table: by the file name of its index schema, by the end of its path where two files have the same name (`wave2/table.schema.json`), by its `$id` or by its title. The second gives the index schema file in place of the folder, and writes the same records as the first. The last two leave it to the specification: `schemasim init` writes `"root": "cohort-followup.schema.json"` into it whenever the folder describes several tables, and the commands that take the specification then need no `--root`. In the demo, the tables are a list to choose from below the folder.

## 11. Check, then simulate

```sh
schemasim check schemas/ -s study.spec.json --html check.html
```

The check exists because a specification is easy to get subtly wrong: a probability typed against the wrong level, a mean in the wrong unit, a formula that leaves the allowed range for one record in twenty.

1. **Errors first.** A misspelt variable or level, probabilities above 1, an incomplete distribution, a circular dependency. Each has a place, a message and usually a suggestion (`Did you mean "age"?`). Nothing is simulated until they are fixed.
2. **Then a pilot sample**, compared with the specification variable by variable: what you asked for, what came out, and how much of the variable is "not applicable" or missing. Differences that sampling error does not explain are remarked on.
3. **Then the whole**: the order in which variables are drawn, the figure each calibrated model reached, asked against simulated correlations, how many records needed a second attempt, and the time a full run will take.

Things the report commonly tells you, and what to do:

| Remark | Usually means | Do |
|---|---|---|
| less than half of the distribution lies on allowed values | wrong unit, or a mean outside the schema's range | check the numbers against the schema's `minimum` and `maximum` |
| a share differs from what was asked | a rule of the schema, or another part of the specification, constrains the variable | read the rules listed for that variable; specify the gate, not the gated variable |
| no substantive value was simulated | the gate in front of the variable never opens | look at the variable it depends on |
| many records needed a second attempt | a formula often leaves the allowed range | bound its inputs (`min`, `max` on a latent variable), or `clamp()` the result |
| a correlation is weaker than asked | one of the pair is decided by a rule or a model | use a model for that dependence |

The HTML report draws each variable with its answers, its "not applicable" share and its missing share apart, and is a single file you can send to a colleague. The same checks run in the [browser demo](https://jeyabbalas.github.io/schemasim/), and in the library as `check()`.

## 12. How faithful should it be?

Decide by what the data are for, and stop there. Every level costs more to specify than the one before, and none of them makes the data real.

| Purpose | What to specify |
|---|---|
| Test a pipeline, a validator, a harmonisation script | nothing; perhaps a few missing codes |
| A demonstration dataset, a teaching example, a mock-up of tables and figures | the marginals of the variables that will be shown |
| Develop an analysis and see it recover a known effect | the outcome model, the exposure and its main confounders, realistic missingness |
| Study a method (bias under MNAR, competing risks, measurement error) | the mechanism under study, exactly; the rest only as far as it matters to the method |

A specification of twenty lines is typical. The Juniper Ridge example specifies 55 of 82 variables and fields and is deliberately on the heavy side.

## 13. What simulated data are, and are not

**No real record is involved.** schemasim reads a schema and a specification and nothing else. It has no function that reads a dataset, so it cannot leak one. The figures in a specification are yours to choose: taken from publications, from a data dictionary, or invented.

That also sets the limit. The simulated data contain the structure of the schema and the associations of the specification, and no others. Variables you did not connect are independent, however strongly they are related in reality. An analysis of simulated data tells you about your specification and your code, never about the world.

Label the data as simulated wherever they travel. Parquet files written by schemasim carry a metadata entry that says so, with the seed; for other formats, the file name and the accompanying documentation have to do it. The same schema, specification and seed always give the same data, record for record, so a simulated dataset can be cited by those three things and regenerated by anyone.
