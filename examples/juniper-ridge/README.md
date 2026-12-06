# Juniper Ridge Cohort Study — example JSON Schema package

The Juniper Ridge Cohort Study does not exist. This package describes the data such a study could deliver: a cancer-epidemiology cohort that enrolled adults aged 30 to 79 between 2010 and 2012, gave each a baseline questionnaire and a clinic visit, offered them a follow-up visit every year from 2013, and linked them to a cancer registry and a death register up to the end of 2023. It is written as JSON Schema (draft 2020-12) files in the house style of [schemify](https://github.com/jeyabbalas/skills).

Everything in it is invented: the study, its places, its question wording, its codes, and the source documents that its `x-provenance` references name. No real study's variables, wording or code lists were copied. It is synthetic and free to reuse under this repository's licence (MIT), as a fixture, a teaching example or a starting point for your own schemas.

schemasim uses it as the fixture for its tests, its documentation and its demo. One small table holds what makes epidemiological data hard to simulate: skip patterns (some stacked, some gated on age or on two questions at once), special codes that mean different things, and nested values, among them a list of follow-up visits per participant.

## The table

| Table | Index schema | One row is | Category files | Variables | Fields inside nested values | Rules |
|---|---|---|---|---|---|---|
| Baseline with linked follow-up (`baseline`) | `schemas/baseline/baseline.schema.json` | one participant | 9 | 60 | 18 | 45 `if`/`then` rules under 32 ids |

A dataset is a JSON array of records. Every record holds every variable: a value that is missing or does not apply is a declared code in the cell, never a key left out.

## Files

```text
examples/juniper-ridge/
  README.md
  schemas/
    common/
      defs.json                      special codes and reusable value types
    baseline/
      baseline.schema.json           the index: the array of records, the topics, the record-level rules
      categories/
        identification.json
        demographics.json
        anthropometry.json
        tobacco.json
        lifestyle.json
        reproductive_history.json
        family_history.json
        health_screening.json
        followup.json
```

## How the files relate

- **The index** (`baseline.schema.json`, the "mother" schema) is the entry point. It says that a dataset is an array of at least one record, no two alike. A record is the `allOf` of the nine category files, followed by the record-level rules; `unevaluatedProperties: false` then rejects any variable the category files do not declare.
- **A category file** declares the variables of one topic under `properties` and lists every one of them in `required`. It holds no rules, except those that live inside the entries of a list (see [Rules](#rules)).
- **`common/defs.json`** holds what the category files share: the special codes, `no` and `yes`, the identifier pattern and the two date patterns.
- Every file has an absolute `$id` under `https://example.org/juniper-ridge/schemas/` that mirrors its path; nothing is ever fetched from that address. Every `$ref` is relative (`categories/tobacco.json`, `../../common/defs.json#/$defs/dont_know`), so the folder works wherever it is copied, as long as a validator is given all eleven files.

The category files, in the order the index composes them (paths below `schemas/baseline/`):

| Category file | Topic | Variables | Names |
|---|---|---|---|
| `categories/identification.json` | Identification and enrolment | 5 | `participant_id`, `enrolment_site`, `enrolment_date`, `questionnaire_mode`, `recontact_consent` |
| `categories/demographics.json` | Demographics | 9 | `age_at_enrolment`, `sex_at_birth`, `education_level`, `ancestry_groups`, `marital_status`, `household_income_band`, `employment_status`, `longest_occupation`, `residence` |
| `categories/anthropometry.json` | Anthropometry | 5 | `height_cm`, `weight_kg`, `waist_cm`, `bmi`, `bmi_category` |
| `categories/tobacco.json` | Tobacco use | 6 | `ever_smoked`, `smoking_status`, `age_started_smoking`, `cigarettes_per_day`, `years_since_quit`, `pack_years` |
| `categories/lifestyle.json` | Alcohol, diet and physical activity | 5 | `current_drinker`, `drinks_per_week`, `fruit_veg_servings_per_day`, `red_meat_servings_per_week`, `moderate_activity_minutes_per_week` |
| `categories/reproductive_history.json` | Reproductive history | 8 | `age_at_menarche`, `ever_pregnant`, `number_of_pregnancies`, `pregnancies`, `oral_contraceptive_ever`, `menopausal_status`, `age_at_menopause`, `hormone_therapy_ever` |
| `categories/family_history.json` | Family history of cancer | 2 | `family_history_cancer`, `family_cancers` |
| `categories/health_screening.json` | Health, cancer screening and clinical measures | 12 | `self_rated_health`, `hypertension_ever`, `diabetes_ever`, `aspirin_regular_use`, `colorectal_screening_ever`, `colorectal_screening_method`, `years_since_colorectal_screening`, `lung_ct_screening_ever`, `resting_pulse_bpm`, `fasting_sample`, `hours_since_last_meal`, `biomarkers` |
| `categories/followup.json` | Follow-up and outcomes | 8 | `followup_visits`, `vital_status`, `cause_of_death`, `followup_years`, `cancer_diagnosis`, `cancer_diagnosis_date`, `cancer_site`, `cancer_stage` |

## How values are written

- A **coded variable** is a `oneOf` of `const` branches, each with its label in `title`.
- A **measure** is an `anyOf` of one typed branch with plausibility bounds, then one branch per special code, or the typed branch alone when the variable has none.
- A **special code** carries `"x-value-kind": "sentinel"`. The shared ones are `$ref`s into `common/defs.json`; a code that belongs to one variable is written inline, with that variable's own label.
- Seven `x-` keywords annotate the schemas and never change what is valid: `x-variable-group` (the topic of a category file), `x-provenance` (where each fact comes from), `x-value-kind` (`sentinel` or `value`), `x-unit`, `x-universe` (who was asked), `x-role` (`primary key`, `entity key`, `time key`, `derived measure`) and `x-derivation` (how a derived variable is computed).

### Special codes

A structural code says that the question did not apply; a skip pattern sets it. An item-missing code says that the question applied and no answer was obtained.

| Code | Label | Kind | Where |
|---|---|---|---|
| `-666` | Not applicable (skipped by design) | structural | shared (`not_applicable`); every variable that a skip pattern can skip |
| `"NOT_APPLICABLE"` | Not applicable (skipped by design) | structural | shared (`not_applicable_text`); `cancer_diagnosis_date` |
| `-777` | Non-drinker (question not asked) | structural | inline; `drinks_per_week` only |
| `-888` | Don't know | item-missing | shared (`dont_know`) |
| `-999` | Refused | item-missing | shared (`refused`) |
| `-555` | Not available (not measured, recorded or derivable) | item-missing | shared (`not_available`); measurements, derived variables and register variables |
| `"UNKNOWN"` | Unknown (not recorded) | item-missing | shared (`unknown_text`); `cancer_diagnosis_date` |
| `"REFUSED"` | Refused | item-missing | shared (`refused_text`); `longest_occupation` |
| `null` | Missing (blank cell) | item-missing | inline; `resting_pulse_bpm` only |
| `9` | Prefer not to answer | item-missing | inline; `household_income_band` only |
| `999` | Don't know / not sure | item-missing | inline; `moderate_activity_minutes_per_week` only |

Two things to notice. `moderate_activity_minutes_per_week` keeps the code 999 although 999 minutes is a possible answer, so its typed branch excludes the code with `"not": {"enum": [999]}`. And code 99 of the cancer site lists, "Other or unspecified site", sounds like a missing value but is a real answer: it carries `"x-value-kind": "value"`.

### Nested values

| Variable | Shape | Fields | Notes |
|---|---|---|---|
| `ancestry_groups` | list of values | `ancestry_groups[]` | choose-many: one to eight codes, none twice; a refusal stands alone (R001) |
| `residence` | group | `residence.region`, `residence.setting`, `residence.years_at_address` | fixed fields, all present |
| `pregnancies` | list of entries | `pregnancies[].pregnancy_number` (entity key), `.outcome`, `.age_at_end`, `.breastfeeding_months` | 0 to 15 entries; empty unless ever pregnant (R017, R018); rule R020 inside each entry |
| `family_cancers` | list of entries | `family_cancers[].relative`, `.cancer_site`, `.age_at_diagnosis` | 0 to 10 entries; empty unless a relative had cancer (R021, R022) |
| `followup_visits` | list of entries | `followup_visits[].visit_number` (entity key), `.visit_date` (time key), `.weight_kg`, `.self_rated_health`, `.new_cancer_diagnosis`, `.cancer_site`, `.stage` | 0 to 10 entries, the repeated observations; rule R032 inside each entry |
| `biomarkers` | lookup | `biomarkers.*` | names match `^JRL[0-9]{3}$` and vary between records; values are concentrations or `-555` |

## Rules

Every rule is one entry of an `allOf`: the index's `items.allOf` for a rule about the record, a list's own `items.allOf` for a rule that holds within each entry. It has exactly four keys, `$comment`, `x-provenance`, `if` and `then`. The `if` is one clause of `required` plus `properties` tests, or an `anyOf` of such clauses; the `then` sets `properties` effects. The `$comment` starts with the rule's kind and id:

- **Skip pattern** — the gate routes past the target, which holds its structural code.
- **Applicability** — the same fact read the other way: the target was asked, so it never holds the structural code (it may still be refused or unknown). The two halves share one id.
- **`<Domain>` routing** — any other consequence: a value pinned, a set of codes or a range narrowed, a list emptied or required.

| Rule | Kind | Gates | Targets | Reading |
|---|---|---|---|---|
| R001 | Demographics routing | `ancestry_groups` | `ancestry_groups` | A refusal stands alone in ancestry_groups, so a list that holds -999 has no other entry. |
| R002 | Anthropometry routing | `height_cm`, `weight_kg` | `bmi` | When height or weight was not measured or was refused (height_cm or weight_kg is -555 or -999), bmi cannot be derived and is -555. |
| R003 | Anthropometry routing | `height_cm`, `weight_kg` | `bmi` | When height and weight were both measured (neither height_cm nor weight_kg is -555 or -999), bmi was derived and is never -555. |
| R004 | Anthropometry routing | `bmi` | `bmi_category` | A bmi below 18.5 is bmi_category 1, Underweight. |
| R005 | Anthropometry routing | `bmi` | `bmi_category` | A bmi from 18.5 to below 25 is bmi_category 2, Healthy weight. |
| R006 | Anthropometry routing | `bmi` | `bmi_category` | A bmi from 25 to below 30 is bmi_category 3, Overweight. |
| R007 | Anthropometry routing | `bmi` | `bmi_category` | A bmi of 30 or above is bmi_category 4, Obesity. |
| R008 | Anthropometry routing | `bmi` | `bmi_category` | When bmi is not available (-555), bmi_category is not available either and is -555. |
| R009 | Skip pattern | `ever_smoked` | `smoking_status`, `age_started_smoking`, `cigarettes_per_day`, `years_since_quit` | Participants who have not smoked 100 cigarettes (ever_smoked = 0), and those who refused the question (-999), skip the rest of Section C, so smoking_status, age_started_smoking, cigarettes_per_day and years_since_quit are -666. |
| R009 | Applicability | `ever_smoked` | `smoking_status`, `age_started_smoking`, `cigarettes_per_day` | Ever-smokers (ever_smoked = 1) were asked whether they smoke now, when they started and how much they smoke, so smoking_status, age_started_smoking and cigarettes_per_day are never -666. |
| R010 | Skip pattern | `smoking_status` | `years_since_quit` | Current smokers (smoking_status = 1), and ever-smokers who refused to say whether they smoke now (-999), were not asked when they quit, so years_since_quit is -666. |
| R010 | Applicability | `smoking_status` | `years_since_quit` | Former smokers (smoking_status = 2) were asked how long ago they quit, so years_since_quit is never -666. |
| R011 | Smoking routing | `ever_smoked` | `pack_years` | Never-smokers (ever_smoked = 0) have no cigarette exposure, so pack_years is 0. |
| R012 | Smoking routing | `ever_smoked` | `pack_years` | When the smoking question was refused (ever_smoked = -999), pack-years cannot be derived, so pack_years is -555. |
| R013 | Skip pattern | `current_drinker` | `drinks_per_week` | Participants who did not drink alcohol in the past 12 months (current_drinker = 0) were not asked how much they drink, so drinks_per_week is -777, Non-drinker. |
| R013 | Applicability | `current_drinker` | `drinks_per_week` | Participants who drank alcohol in the past 12 months (current_drinker = 1) were asked how much, so drinks_per_week is never -777. |
| R014 | Alcohol routing | `current_drinker` | `drinks_per_week` | Participants who refused the drinking question (current_drinker = -999) gave no amount either, so drinks_per_week is -888 or -999. |
| R015 | Skip pattern | `sex_at_birth` | `age_at_menarche`, `ever_pregnant`, `number_of_pregnancies`, `oral_contraceptive_ever`, `menopausal_status`, `age_at_menopause`, `hormone_therapy_ever` | Participants whose sex recorded at birth is male (sex_at_birth = 1) skip Section E, so age_at_menarche, ever_pregnant, number_of_pregnancies, oral_contraceptive_ever, menopausal_status, age_at_menopause and hormone_therapy_ever are -666. |
| R015 | Applicability | `sex_at_birth` | `age_at_menarche`, `ever_pregnant`, `oral_contraceptive_ever`, `menopausal_status` | Participants whose sex recorded at birth is female (sex_at_birth = 2) were asked Section E, so age_at_menarche, ever_pregnant, oral_contraceptive_ever and menopausal_status are never -666. |
| R016 | Skip pattern | `ever_pregnant` | `number_of_pregnancies` | Women who were never pregnant (ever_pregnant = 0), and those who refused the question (-999), were not asked how many pregnancies they had, so number_of_pregnancies is -666. |
| R016 | Applicability | `ever_pregnant` | `number_of_pregnancies` | Women who were ever pregnant (ever_pregnant = 1) were asked how many times, so number_of_pregnancies is never -666. |
| R017 | Reproductive routing | `ever_pregnant` | `pregnancies` | Participants who were never pregnant (ever_pregnant = 0), refused the question (-999) or were not asked it (-666) have no pregnancy history, so pregnancies is an empty list. |
| R018 | Reproductive routing | `ever_pregnant` | `pregnancies` | Women who were ever pregnant (ever_pregnant = 1) filled in at least one line of the pregnancy history, so pregnancies is not empty. |
| R019 | Skip pattern | `menopausal_status` | `age_at_menopause`, `hormone_therapy_ever` | Premenopausal women (menopausal_status = 1), and women who did not know whether their periods had stopped (-888), were not asked about the menopause, so age_at_menopause and hormone_therapy_ever are -666. |
| R019 | Applicability | `menopausal_status` | `age_at_menopause`, `hormone_therapy_ever` | Postmenopausal women (menopausal_status = 2 or 3) were asked their age at menopause and about hormone therapy, so age_at_menopause and hormone_therapy_ever are never -666. |
| R020 | Skip pattern | `pregnancies[].outcome` | `pregnancies[].breastfeeding_months` | A pregnancy that did not end in a live birth (outcome = 2, 3, 4 or 5) has no breastfeeding, so breastfeeding_months is -666. |
| R020 | Applicability | `pregnancies[].outcome` | `pregnancies[].breastfeeding_months` | A pregnancy that ended in a live birth (outcome = 1) was asked about breastfeeding, so breastfeeding_months is never -666. |
| R021 | Family history routing | `family_history_cancer` | `family_cancers` | Participants with no first-degree relative with cancer (family_history_cancer = 0), and those who did not know (-888), listed no cancers, so family_cancers is an empty list. |
| R022 | Family history routing | `family_history_cancer` | `family_cancers` | Participants who reported cancer in a first-degree relative (family_history_cancer = 1) listed at least one cancer, so family_cancers is not empty. |
| R023 | Skip pattern | `age_at_enrolment` | `colorectal_screening_ever`, `colorectal_screening_method`, `years_since_colorectal_screening` | Participants younger than 50 at enrolment (age_at_enrolment 30 to 49) were not asked about colorectal cancer screening, so colorectal_screening_ever, colorectal_screening_method and years_since_colorectal_screening are -666. |
| R023 | Applicability | `age_at_enrolment` | `colorectal_screening_ever` | Participants aged 50 or older at enrolment (age_at_enrolment 50 to 79) were asked whether they were ever screened, so colorectal_screening_ever is never -666. |
| R024 | Skip pattern | `colorectal_screening_ever` | `colorectal_screening_method`, `years_since_colorectal_screening` | Participants who were never screened for colorectal cancer (colorectal_screening_ever = 0), and those who did not know (-888), were not asked about the test, so colorectal_screening_method and years_since_colorectal_screening are -666. |
| R024 | Applicability | `colorectal_screening_ever` | `colorectal_screening_method`, `years_since_colorectal_screening` | Participants who were screened for colorectal cancer (colorectal_screening_ever = 1) were asked which test and how long ago, so colorectal_screening_method and years_since_colorectal_screening are never -666. |
| R025 | Skip pattern | `age_at_enrolment`, `ever_smoked` | `lung_ct_screening_ever` | The lung screening question was asked only of ever-smokers aged 50 or older, so participants younger than 50 (age_at_enrolment 30 to 49), never-smokers (ever_smoked = 0) and those who refused the smoking question (-999) hold -666 in lung_ct_screening_ever. |
| R025 | Applicability | `age_at_enrolment`, `ever_smoked` | `lung_ct_screening_ever` | Ever-smokers aged 50 or older (age_at_enrolment 50 to 79 and ever_smoked = 1) were asked about lung screening, so lung_ct_screening_ever is never -666. |
| R026 | Clinical routing | `fasting_sample` | `hours_since_last_meal` | A fasting sample (fasting_sample = true) was drawn at least 8 hours after the last meal, so hours_since_last_meal is 8 to 24 or don't know. |
| R027 | Clinical routing | `fasting_sample` | `hours_since_last_meal` | A sample that was not fasting (fasting_sample = false) was drawn less than 8 hours after the last meal, so hours_since_last_meal is 0 to 7 or don't know. |
| R028 | Skip pattern | `cancer_diagnosis` | `cancer_diagnosis_date`, `cancer_site`, `cancer_stage` | Participants with no cancer diagnosed during follow-up (cancer_diagnosis = 0) have no diagnosis details, so cancer_diagnosis_date is NOT_APPLICABLE and cancer_site and cancer_stage are -666. |
| R028 | Applicability | `cancer_diagnosis` | `cancer_diagnosis_date`, `cancer_site`, `cancer_stage` | Participants with a cancer diagnosed during follow-up (cancer_diagnosis = 1) have diagnosis details from the registry, so cancer_diagnosis_date is never NOT_APPLICABLE and cancer_site and cancer_stage are never -666. |
| R029 | Outcome routing | `sex_at_birth` | `cancer_site` | Participants whose sex recorded at birth is male (sex_at_birth = 1) cannot have cancer of the ovary or uterus, so cancer_site is never 5 or 6. |
| R030 | Outcome routing | `sex_at_birth` | `cancer_site` | Participants whose sex recorded at birth is female (sex_at_birth = 2) cannot have prostate cancer, so cancer_site is never 4. |
| R031 | Skip pattern | `vital_status` | `cause_of_death` | Participants alive at the end of follow-up (vital_status = 1) have no cause of death, so cause_of_death is -666. |
| R031 | Applicability | `vital_status` | `cause_of_death` | Participants who died during follow-up (vital_status = 2) have a cause of death or the not-available code, so cause_of_death is never -666. |
| R032 | Skip pattern | `followup_visits[].new_cancer_diagnosis` | `followup_visits[].cancer_site`, `followup_visits[].stage` | A visit with no new cancer diagnosis (new_cancer_diagnosis = 0) has no cancer details, so cancer_site and stage are -666. |
| R032 | Applicability | `followup_visits[].new_cancer_diagnosis` | `followup_visits[].cancer_site`, `followup_visits[].stage` | A visit that reports a new cancer (new_cancer_diagnosis = 1) was asked its site and stage, so cancer_site and stage are never -666. |

What the rule set exercises:

- **Stacked gates.** `ever_smoked` → `smoking_status` → `years_since_quit` (R009, R010); `sex_at_birth` → `ever_pregnant` → `number_of_pregnancies` and `pregnancies` (R015 to R018); `sex_at_birth` → `menopausal_status` → `age_at_menopause` (R015, R019); `age_at_enrolment` → `colorectal_screening_ever` → `colorectal_screening_method` (R023, R024); `height_cm` and `weight_kg` → `bmi` → `bmi_category` (R002 to R008). In the skip chains the outer skip pattern sets every variable beneath it to the structural code, the inner gate included, so no inner rule has to fire on a structural code. The one exception is the pregnancy list, which R017 empties for `ever_pregnant = -666` as well.
- **Gates on a numeric range.** Age 50 or older opens the screening questions (R023, R025); the BMI cut-points set the BMI category (R004 to R007).
- **Two gates at once.** Either of two conditions (R002, the skip half of R025) and both of two conditions (R003, the applicability half of R025).
- **A gate's own missing codes.** A refusal or a don't know at a gate takes the skip route (R009, R010, R016, R017, R019, R021, R024, R025) or forces a missing code on the target (R002, R008, R012, R014).
- **Pins and narrowing.** A real value pinned (R004 to R007, R011), a missing code pinned (R002, R008, R012) or ruled out (R003), a set of codes narrowed (R014, R029, R030) and a range narrowed (R026, R027).
- **Other gate and target types.** A boolean gate (R026, R027), a text target with a text code (R028), a choose-many list tested with `contains` (R001), whole lists emptied or required (R017, R018, R021, R022), and a structural code that is not `-666` (R013).
- **Rules inside list entries.** Breastfeeding applies to live births only (R020); a visit's cancer details apply only when a new cancer is reported (R032).

The rule set is consistent: for every combination of gate values that the rules allow, every target still has at least one value, and every combination of the outermost gates can be completed. `test/examples/juniper-ridge.schemas.test.ts` checks this by enumeration. It also holds hand-written valid records that between them fire every rule, and an invalid record for each rule that breaks that rule alone.

## Documented but not enforced

JSON Schema cannot express arithmetic, ordering between fields, or counts that depend on another field. These facts hold in the study's data and are left to downstream checks; the index's root `$comment` lists them for readers of the schema files.

- `participant_id` is unique across records.
- Every date is a real calendar date. The date patterns check the format and the ranges of year, month and day, so they accept `2011-02-31`.
- `bmi` equals `weight_kg / (height_cm / 100)^2`, and `pack_years` follows its `x-derivation`.
- Ages given in the questionnaire (`age_started_smoking`, `age_at_menarche`, `age_at_menopause`, `pregnancies[].age_at_end`) do not exceed `age_at_enrolment`.
- `number_of_pregnancies` equals the number of entries in `pregnancies`.
- `pregnancy_number` and `visit_number` run 1, 2, 3 and so on without gaps or repeats, and `visit_date` rises from one visit to the next.
- `followup_years` agrees with `cancer_diagnosis_date` and `vital_status`.
- A relative named in `family_cancers` can have the site given, and a site reported in `followup_visits` fits `sex_at_birth`.
- A new cancer reported at a follow-up visit is not tied to the registry outcome in `cancer_diagnosis`.

## Sources

The `x-provenance` references follow the house style (`S01:<where>`), but the documents they name were never written. They show how a real package cites its sources.

| Source | Title | Cited as |
|---|---|---|
| S01 | Data dictionary, with the sheets Variables, Codes and Notes | `S01:Variables row 27`, `S01:Codes row 2`, `S01:Notes row 5` |
| S02 | Baseline questionnaire, Sections A to G | `S02:C1`, `S02:Section E heading` |
| S03 | Enrolment clinic visit form | `S03:item 5` |
| S04 | Follow-up and linkage protocol | `S04:section 3` |

## Simulating it

[`juniper-ridge.spec.json`](juniper-ridge.spec.json) is a worked specification for this package. It covers 55 of the 82 variables and fields; the rest keep their defaults (every allowed answer equally likely, skip patterns honoured, nothing missing).

```bash
schemasim check    examples/juniper-ridge/schemas -s examples/juniper-ridge/juniper-ridge.spec.json --html check.html
schemasim simulate examples/juniper-ridge/schemas -s examples/juniper-ridge/juniper-ridge.spec.json -n 5000 -o juniper.parquet
```

| Topic | How the specification describes it |
|---|---|
| Demographics | marginal distributions; one or two ancestry groups per person; free-text occupations from a short list |
| Anthropometry | height by sex; a latent usual weight that rises with height; `bmi` by formula; waist from a linear model on `bmi` and sex |
| Tobacco | `ever_smoked` from a logistic model given its prevalence and odds ratios; the questions behind it describe ever-smokers only; `pack_years` by formula |
| Reproductive history | as many list entries as `number_of_pregnancies` says, with ages that rise along the list; menopausal status by age group |
| Health | self-rated health from an ordinal model on age and a latent frailty; hypertension, then diabetes given hypertension and `bmi` |
| Follow-up and outcomes | latent times to cancer and to death, with hazard ratios (below) |
| Missing data | pulse missing completely at random; income missing at random, more often with less education; waist missing more often in the online mode |

**The follow-up is built the way it arises.** Every participant has a latent time to a first cancer and a latent time to death from another cause, each a Weibull model with hazard ratios for age, smoking and the rest. Those who are diagnosed also get a survival time after diagnosis that is shorter for late stages and for lung cancer. From these times come `cancer_diagnosis`, `cancer_diagnosis_date`, `vital_status`, `cause_of_death` and `followup_years`, so they agree in every record:

- `followup_years` is the time from 1 January 2013 to the diagnosis date, to death, or to 31 December 2023, whichever came first, exactly as its `x-derivation` says;
- nobody is diagnosed after they died, and people diagnosed at a late stage die sooner and mostly of cancer;
- follow-up visits take place once a year on the participant's own date, until the participant stops coming or dies; a visit reports a new cancer exactly once, at the first visit after the registry's date, and names the registry's site.

The frailty also enters self-rated health at baseline and at every visit. That makes a participant's answers go together over the years, and it makes poor self-rated health at baseline a predictor of death, as it is in real cohorts, although the specification never links the two directly. The visit weights scatter around the participant's usual weight in the same way.

## Checking the package

From the repository root:

```bash
npx vitest run test/examples
```

The test compiles the index with Ajv 2020, validates the hand-written records, runs [QuaC](https://jeyabbalas.github.io/quac/) over them, and checks the house style and the consistency of the rules.

To check a dataset of your own, give QuaC the dataset and the `schemas/` folder:

```bash
npx @jeyabbalas/quac data.json --schema examples/juniper-ridge/schemas
```

Or give any draft 2020-12 validator all eleven files and validate against the index:

```js
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';

const dir = 'examples/juniper-ridge/schemas';
const ajv = new Ajv2020({ strict: false, allErrors: true });
for (const file of readdirSync(dir, { recursive: true })) {
  if (file.endsWith('.json')) ajv.addSchema(JSON.parse(readFileSync(join(dir, file), 'utf8')));
}
const validate = ajv.getSchema('https://example.org/juniper-ridge/schemas/baseline/baseline.schema.json');
console.log(validate(JSON.parse(readFileSync('data.json', 'utf8'))), validate.errors);
```
