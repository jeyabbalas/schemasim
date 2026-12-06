# Examples

Three made-up studies, each a JSON Schema with a worked specification. None of them exists; no real study's variables, wording or data were used. They are free to reuse under this repository's licence.

| Example | Schema | Specification | What it shows |
|---|---|---|---|
| [Smoking survey](smoking-survey) | 10 variables, 6 rules, 1 file | [`smoking-survey.spec.json`](smoking-survey/smoking-survey.spec.json) | Start here. Two stacked skip patterns; codes for not applicable, don't know and refused; a logistic model with a prevalence and odds ratios; derived variables; a little missing data. |
| [Cohort follow-up](cohort-followup) | 14 variables, 4 rules, 1 file | [`cohort-followup.spec.json`](cohort-followup/cohort-followup.spec.json) | Time to event. Two competing event times with hazard ratios, loss to follow-up, administrative censoring with staggered entry, and a list of visits whose measurements hang together within a person. |
| [Juniper Ridge cohort](juniper-ridge) | 60 variables, 45 rules, 11 files | [`juniper-ridge.spec.json`](juniper-ridge/juniper-ridge.spec.json) | A whole schema package in the [schemify](https://github.com/jeyabbalas/skills) house style: ten special codes, rules that reach into nested values, lists, a group and a lookup. Its [README](juniper-ridge/README.md) documents the package. |

Run any of them from this folder:

```sh
schemasim describe smoking-survey/smoking-survey.schema.json
schemasim check    smoking-survey/smoking-survey.schema.json -s smoking-survey/smoking-survey.spec.json
schemasim simulate smoking-survey/smoking-survey.schema.json -s smoking-survey/smoking-survey.spec.json -n 5000 -o survey.csv

schemasim check    cohort-followup/cohort-followup.schema.json -s cohort-followup/cohort-followup.spec.json --html cohort-check.html
schemasim simulate cohort-followup/cohort-followup.schema.json -s cohort-followup/cohort-followup.spec.json -n 100000 -o cohort.parquet

schemasim check    juniper-ridge/schemas -s juniper-ridge/juniper-ridge.spec.json
schemasim simulate juniper-ridge/schemas -s juniper-ridge/juniper-ridge.spec.json -n 1000000 -o juniper.parquet --parts 8
```

All three are in the [browser demo](https://jeyabbalas.github.io/schemasim/) as well, and the [guide](../docs/guide.md) takes its snippets from them.

## Smoking survey

One row per respondent. The questionnaire routes like this:

```text
Q1 ever_smoked ── No, Refused ──▶ Q2–Q5 are -666 (not applicable)
      │
     Yes ──▶ Q2 smoking_status, Q3 age_started, Q4 cigarettes_per_day
                   │
                 Former ──▶ Q5 years_since_quit      (current smokers: -666)
```

`pack_years` is derived: 0 for never-smokers, `-555` (not available) when an input is a missing code.

Things to look for in the simulated data: no never-smoker with a number of cigarettes; nobody who started smoking after their current age; `pack_years` that equals `cigarettes_per_day / 20 × years smoked` in every row where its inputs are known; a logistic regression of `ever_smoked` on sex and education that returns odds ratios near 1.5 and 0.55.

## Cohort follow-up

One row per participant of a cohort followed for colorectal cancer from entry (2012 to 2015) to 31 December 2022, with baseline risk factors, the end of follow-up (`exit_date`, `followup_years`, `exit_reason`), the `stage` of those diagnosed, and a list of clinic `visits`.

The specification gives each participant four latent times (to cancer, to death, to loss, to the end of the study) and records whichever comes first, as a study would. Things to look for: `exit_date − entry_date` equal to `followup_years` in every row; `stage` only where `exit_reason` is a diagnosis; nobody followed past the end of the study; as many visits as two-yearly appointments fit into the follow-up; weights that change by a kilogram or two between a person's visits, not by twenty; a Cox model for cancer that returns hazard ratios near 1.8 per ten years of age and 1.35 for men.
