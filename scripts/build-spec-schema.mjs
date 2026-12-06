// Writes schemas/spec.schema.json: the JSON Schema of the simulation specification.
// Kept as a script so that the repeated parts (distribution keys, terms) are written once.
//
//   node scripts/build-spec-schema.mjs           write the file
//   node scripts/build-spec-schema.mjs --check   fail if the file on disk is out of date
import { readFileSync, writeFileSync } from 'node:fs';

const ID = 'https://jeyabbalas.github.io/schemasim/spec.schema.json';
const ref = (name) => ({ $ref: `#/$defs/${name}` });

const level = { description: 'A level: its value, or its label in the schema.', type: ['string', 'number', 'boolean', 'null'] };
const quantity = { description: 'A number, or for a date variable an ISO date such as "2015-06-30".', type: ['number', 'string'] };
const probability = { type: 'number', minimum: 0, maximum: 1 };
const weightMap = { type: 'object', additionalProperties: { type: 'number', minimum: 0 } };

const distribution = {
  dist: {
    description: 'The family. Leave out to have it chosen from the summary statistics given (mean + sd: normal; median + iqr: normal or lognormal).',
    enum: ['normal', 'lognormal', 'uniform', 'triangular', 'pert', 'exponential', 'gamma', 'beta', 'weibull', 'logistic', 't', 'poisson', 'binomial', 'negbinomial', 'geometric', 'histogram', 'quantiles'],
  },
  mean: { ...quantity, description: 'Mean.' },
  sd: { type: 'number', exclusiveMinimum: 0, description: 'Standard deviation (in days for dates).' },
  median: { ...quantity, description: 'Median.' },
  iqr: { description: 'Lower and upper quartile.', type: 'array', items: quantity, minItems: 2, maxItems: 2 },
  min: { ...quantity, description: 'Lowest value: a parameter of uniform, triangular, pert, beta and quantiles; a truncation bound for the others.' },
  max: { ...quantity, description: 'Highest value. See min.' },
  mode: { ...quantity, description: 'Most likely value (triangular, pert).' },
  meanlog: { type: 'number', description: 'lognormal: mean of the logarithm.' },
  sdlog: { type: 'number', exclusiveMinimum: 0, description: 'lognormal: standard deviation of the logarithm.' },
  shape: { type: 'number', exclusiveMinimum: 0, description: 'gamma, weibull: shape.' },
  scale: { type: 'number', exclusiveMinimum: 0, description: 'gamma, weibull, logistic, t: scale.' },
  rate: { type: 'number', exclusiveMinimum: 0, description: 'gamma, exponential, poisson: rate.' },
  alpha: { type: 'number', exclusiveMinimum: 0, description: 'beta: first shape parameter.' },
  beta: { type: 'number', exclusiveMinimum: 0, description: 'beta: second shape parameter.' },
  size: { type: 'number', exclusiveMinimum: 0, description: 'binomial: number of trials. negbinomial: dispersion (variance = mean + mean² / size).' },
  prob: { ...probability, description: 'binomial, geometric, negbinomial: success probability.' },
  df: { type: 'number', exclusiveMinimum: 0, description: 't: degrees of freedom.' },
  bins: {
    description: 'histogram: bins with relative weights.',
    type: 'array',
    minItems: 1,
    items: { type: 'object', properties: { min: quantity, max: quantity, weight: { type: 'number', minimum: 0 } }, required: ['min', 'max', 'weight'], additionalProperties: false },
  },
  quantiles: { description: 'quantiles: values at cumulative probabilities, e.g. { "0.1": 19.5, "0.5": 26, "0.9": 35 }.', type: 'object', additionalProperties: quantity },
};

const value = {
  probabilities: {
    description: 'Probability of each listed level (by value or label). What is left of 1 is shared by the substantive levels not listed; "*" stands for everything else. Special codes get a probability only when listed.',
    type: 'object',
    additionalProperties: probability,
  },
  weights: { description: 'Like probabilities, but relative: rescaled to add up to 1. Levels not listed get none.', ...weightMap },
  values: {
    description: 'Draw from these values only: a list (equally likely) or values with weights.',
    anyOf: [{ type: 'array', items: level, minItems: 1 }, weightMap],
  },
  value: { ...level, description: 'Always this value.' },
  formula: { type: 'string', description: 'Computed from other variables, e.g. "weight / (height / 100) ^ 2".' },
  model: ref('model'),
};

const note = { type: 'string', description: 'A note for readers; ignored.' };
const when = { ...ref('condition'), description: 'The records this applies to.' };

const terms = { description: 'The terms of the model.', type: 'array', items: ref('term') };
const countModel = {
  baseline: { type: 'number', exclusiveMinimum: 0, description: 'Mean count in the reference group.' },
  intercept: { type: 'number', description: 'The same on the log scale.' },
  mean: { type: 'number', exclusiveMinimum: 0, description: 'Overall mean among the records that hold a number; the intercept is found by simulation.' },
};
const model = (type, properties, required = []) => ({ type: 'object', properties: { type, terms, ...properties }, required: ['type', ...required], additionalProperties: false });

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: ID,
  title: 'schemasim simulation specification',
  description: 'What is known about a dataset beyond its JSON Schema: marginal and conditional distributions, models, correlations and missing data. Everything is optional. Reference: https://github.com/jeyabbalas/schemasim/blob/main/docs/specification.md',
  type: 'object',
  properties: {
    $schema: { type: 'string' },
    description: { type: 'string', description: 'Free text; shown at the top of the check report.' },
    records: { type: 'integer', minimum: 0, description: 'How many records to simulate, unless said when simulating.' },
    seed: { type: ['number', 'string'], description: 'Seed of the random numbers: the same seed gives the same data.' },
    decimals: { type: 'integer', minimum: 0, maximum: 12, description: 'Decimal places of non-integer numbers that have no better indication.' },
    root: { type: 'string', description: 'Which table to simulate when the schema files describe several: the file name of its index schema, the end of its path, its $id or its title.' },
    variables: { description: 'How each variable is simulated, by path: age, residence.region, pregnancies[].outcome, codes[], labs.*', type: 'object', additionalProperties: ref('variable') },
    joint: { description: 'Tables of value combinations with their probabilities.', type: 'array', items: ref('joint') },
    correlations: { description: 'Rank correlations between variables (Gaussian copula).', type: 'array', items: ref('correlations') },
    latent: { description: 'Helper variables that shape others but are not written out.', type: 'object', additionalProperties: ref('latent') },
    missing: ref('missing'),
    kinds: {
      description: 'Reclassify codes: { "marital_status": { "9": "missing" } }.',
      type: 'object',
      additionalProperties: { type: 'object', additionalProperties: { enum: ['value', 'structural', 'missing'] } },
    },
    order: { description: 'Variables to draw in this order (each after the previous). Rarely needed.', type: 'array', items: { type: 'string' } },
  },
  additionalProperties: false,
  $defs: {
    level,
    quantity,
    variable: {
      description: 'How one variable is simulated.',
      type: 'object',
      properties: {
        ...value,
        ...distribution,
        cases: { description: 'Different specifications for different records: the first case whose "when" holds is used; a case without "when" is the default.', type: 'array', minItems: 1, items: ref('case') },
        decimals: { type: 'integer', minimum: 0, maximum: 12, description: 'Decimal places of non-integer values.' },
        present: { ...probability, description: 'For an optional property: the probability that it is present.' },
        unique: { type: 'boolean', description: 'Every record gets a different value (identifiers).' },
        sequence: { type: 'boolean', description: 'Number the entries of a list 1, 2, 3… (on a field of the entries), or the records of the table (on a variable that is in no list).' },
        ascending: { type: 'boolean', description: 'In a list: the values rise from one entry to the next.' },
        count: { description: 'For a list: the number of entries.', anyOf: [{ type: 'integer', minimum: 0 }, ref('count')] },
        include: { description: 'For a list of distinct codes (tick all that apply): the probability that each code is included.', type: 'object', additionalProperties: probability },
        note,
      },
      additionalProperties: false,
    },
    case: {
      type: 'object',
      properties: { when, ...value, ...distribution, note },
      additionalProperties: false,
    },
    count: {
      type: 'object',
      properties: {
        probabilities: { description: 'Probabilities of lengths: { "0": 0.2, "1": 0.5, "2": 0.3 }.', type: 'object', propertyNames: { pattern: '^[0-9]+$' }, additionalProperties: { type: 'number', minimum: 0 } },
        equals: { type: 'string', description: 'As many entries as this variable says.' },
        formula: { type: 'string' },
        cases: { type: 'array', items: { $ref: '#/$defs/count' } },
        when,
        ...distribution,
      },
      additionalProperties: false,
    },
    valueTest: {
      description: 'A test on a value. Every key must hold. Special codes never satisfy a range.',
      type: 'object',
      properties: {
        min: { ...quantity, description: 'At least this.' },
        max: { ...quantity, description: 'At most this.' },
        above: { ...quantity, description: 'Greater than this.' },
        below: { ...quantity, description: 'Less than this.' },
        in: { type: 'array', items: level, description: 'One of these levels.' },
        not: { description: 'None of these levels.', anyOf: [level, { type: 'array', items: level }] },
        kind: {
          description: 'What sort of value: a substantive value, "not applicable" (structural), missing, or absent.',
          anyOf: [{ enum: ['value', 'structural', 'missing', 'absent'] }, { type: 'array', items: { enum: ['value', 'structural', 'missing', 'absent'] } }],
        },
        present: { type: 'boolean', description: 'The property is present (true) or left out (false).' },
        count: { description: 'For a list: its number of entries.', anyOf: [{ type: 'integer', minimum: 0 }, { type: 'object', properties: { min: { type: 'number' }, max: { type: 'number' }, above: { type: 'number' }, below: { type: 'number' } }, additionalProperties: false, minProperties: 1 }] },
      },
      additionalProperties: false,
      minProperties: 1,
    },
    condition: {
      description: 'A condition on the record: each key names a variable, with a level (equal), a list of levels (any of them) or a test. All keys must hold. "any", "all" and "not" combine conditions.',
      type: 'object',
      properties: {
        any: { anyOf: [{ type: 'array', items: { $ref: '#/$defs/condition' } }, level, ref('valueTest')] },
        all: { anyOf: [{ type: 'array', items: { $ref: '#/$defs/condition' } }, level, ref('valueTest')] },
        not: { anyOf: [{ $ref: '#/$defs/condition' }, level, { type: 'array', items: level }] },
      },
      additionalProperties: { anyOf: [level, { type: 'array', items: level }, ref('valueTest')] },
    },
    term: {
      description: 'One term of a model: what it multiplies and one effect size. Three forms: "variable" with "level" (an indicator), "variable" with optional "per" and "center" (a numeric predictor), or "when" (an indicator of a condition).',
      type: 'object',
      properties: {
        variable: { type: 'string', description: 'The predictor. With "level": an indicator of that level; otherwise its numeric value.' },
        level: { description: 'The predictor equals this level (or one of these).', anyOf: [level, { type: 'array', items: level }] },
        when: { ...ref('condition'), description: 'Instead of "variable": an indicator that this condition holds.' },
        per: { type: 'number', exclusiveMinimum: 0, description: 'For a numeric predictor: the effect is per this many units. Default 1.' },
        center: { ...quantity, description: 'For a numeric predictor: the value at which the term is zero. Default 0.' },
        beta: { type: 'number', description: 'Coefficient on the model\'s own scale.' },
        oddsRatio: { type: 'number', exclusiveMinimum: 0, description: 'exp(beta), for logistic, ordinal and multinomial models and for missingness.' },
        rateRatio: { type: 'number', exclusiveMinimum: 0, description: 'exp(beta), for count models.' },
        hazardRatio: { type: 'number', exclusiveMinimum: 0, description: 'exp(beta), for survival models.' },
        ratio: { type: 'number', exclusiveMinimum: 0, description: 'exp(beta), for linear models with a log link.' },
      },
      additionalProperties: false,
      oneOf: [{ required: ['beta'] }, { required: ['oddsRatio'] }, { required: ['rateRatio'] }, { required: ['hazardRatio'] }, { required: ['ratio'] }],
      // One form per term: a key of another form beside it would have no effect, which the library reports as an error.
      anyOf: [
        { required: ['variable', 'level'], not: { anyOf: [{ required: ['when'] }, { required: ['per'] }, { required: ['center'] }] } },
        { required: ['variable'], not: { anyOf: [{ required: ['when'] }, { required: ['level'] }] } },
        { required: ['when'], not: { anyOf: [{ required: ['variable'] }, { required: ['level'] }, { required: ['per'] }, { required: ['center'] }] } },
      ],
    },
    model: {
      description: 'A regression model on other variables.',
      oneOf: [
        model({ const: 'logistic', description: 'P(event) = expit(intercept + Σ terms).' }, {
          event: { ...level, description: 'The level whose probability is modelled. Default: 1, true or "Yes".' },
          baseline: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1, description: 'Probability of the event in the reference group (every term zero).' },
          intercept: { type: 'number', description: 'The same on the log-odds scale.' },
          prevalence: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1, description: 'Overall probability of the event among the records that hold a substantive value (those who answered); the intercept is found by simulation.' },
        }),
        model({ const: 'ordinal', description: 'Proportional odds over ordered levels.' }, {
          baseline: { description: 'Probabilities of the levels, in order, in the reference group.', type: 'object', minProperties: 2, additionalProperties: { type: 'number', exclusiveMinimum: 0 } },
        }, ['baseline']),
        {
          type: 'object',
          properties: {
            type: { const: 'multinomial', description: 'Each level has its own terms, relative to the reference level.' },
            baseline: { description: 'Probabilities of the levels in the reference group.', type: 'object', minProperties: 2, additionalProperties: { type: 'number', exclusiveMinimum: 0 } },
            reference: { ...level, description: 'The reference level. Default: the first of "baseline".' },
            levels: { description: 'Terms by level.', type: 'object', additionalProperties: { type: 'array', items: ref('term') } },
          },
          required: ['type', 'baseline', 'levels'],
          additionalProperties: false,
        },
        model({ const: 'linear', description: 'Y ~ Normal(intercept + Σ terms, sd); log Y with "link": "log".' }, {
          intercept: { type: 'number', description: 'Mean in the reference group (of log Y with a log link).' },
          baseline: { type: 'number', description: 'The same; with a log link, the median in the reference group.' },
          mean: { type: 'number', description: 'Overall mean among the records that hold a number; the intercept is found by simulation.' },
          sd: { type: 'number', exclusiveMinimum: 0, description: 'Residual standard deviation (of log Y with a log link).' },
          link: { enum: ['identity', 'log'] },
        }, ['sd']),
        model({ const: 'poisson', description: 'Counts: Y ~ Poisson(baseline × Π rate ratios).' }, countModel),
        model({ const: 'negbinomial', description: 'Counts with more spread than Poisson: variance = mean + mean² / dispersion.' }, {
          ...countModel,
          dispersion: { type: 'number', minimum: 1e-9, description: 'Variance = mean + mean² / dispersion. A very large value gives Poisson counts.' },
        }),
        model({ const: 'survival', description: 'Time to event: Weibull baseline, proportional hazards.' }, {
          shape: { type: 'number', exclusiveMinimum: 0, description: 'Weibull shape: 1 constant hazard, above 1 rising with time. Default 1.' },
          median: { type: 'number', exclusiveMinimum: 0, description: 'Median time to event in the reference group.' },
          scale: { type: 'number', exclusiveMinimum: 0, description: 'Alternatively the Weibull scale of the reference group.' },
        }),
      ],
    },
    joint: {
      description: 'A joint distribution over a few variables: one row per combination, with its weight.',
      type: 'object',
      properties: {
        variables: { type: 'array', items: { type: 'string' }, minItems: 1 },
        table: {
          description: 'Rows as objects: one key per variable, and the weight under "p" (or "weight", "n", "count").',
          type: 'array',
          items: { type: 'object', additionalProperties: { anyOf: [level, ref('range')] } },
        },
        rows: { description: 'Rows as arrays: one value per variable, then the weight.', type: 'array', items: { type: 'array', items: { anyOf: [level, ref('range')] }, minItems: 2 } },
        note,
      },
      required: ['variables'],
      oneOf: [{ required: ['table'] }, { required: ['rows'] }],
      additionalProperties: false,
    },
    range: { description: 'A range of a numeric variable.', type: 'object', properties: { min: quantity, max: quantity }, additionalProperties: false, minProperties: 1 },
    correlations: {
      description: 'Correlations between variables of the same record.',
      type: 'object',
      properties: {
        variables: { type: 'array', items: { type: 'string' }, minItems: 2, description: 'Variables, in the order of the matrix.' },
        matrix: { type: 'array', items: { type: 'array', items: { type: 'number', minimum: -1, maximum: 1 } }, description: 'Symmetric, with ones on the diagonal.' },
        pairs: {
          description: 'Pairs with their correlation: ["height", "weight", 0.45]. Pairs not listed are uncorrelated.',
          type: 'array',
          items: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'string' }, { type: 'number', minimum: -1, maximum: 1 }], items: false, minItems: 3 },
        },
        method: { enum: ['spearman', 'kendall', 'pearson'], description: 'What the numbers are. Default "spearman".' },
        note,
      },
      anyOf: [{ required: ['pairs'] }, { required: ['variables', 'matrix'] }],
      additionalProperties: false,
    },
    latent: {
      description: 'A helper variable: usable in conditions, formulas and models, not written out.',
      type: 'object',
      properties: {
        probabilities: weightMap,
        values: value.values,
        value: value.value,
        formula: value.formula,
        model: ref('model'),
        cases: { type: 'array', items: { type: 'object', properties: { when }, additionalProperties: true } },
        note,
        ...distribution,
      },
      additionalProperties: false,
    },
    missing: {
      description: 'Missing data. Nothing is missing unless asked.',
      type: 'object',
      properties: {
        rate: { ...probability, description: 'A rate applied to every variable that can be missing and is not an identifier or derived (missing completely at random).' },
        except: { type: 'array', items: { type: 'string' }, description: 'Variables the general rate does not apply to.' },
        variables: {
          description: 'By variable: a rate, or a mechanism.',
          type: 'object',
          additionalProperties: {
            anyOf: [
              probability,
              {
                type: 'object',
                properties: {
                  rate: { ...probability, description: 'Probability of being missing (completely at random); with "cases", the rate otherwise.' },
                  cases: {
                    description: 'Rates that depend on other variables (missing at random): the first case that holds applies.',
                    type: 'array',
                    items: { type: 'object', properties: { when, rate: probability }, required: ['when', 'rate'], additionalProperties: false },
                  },
                  model: {
                    description: 'A logistic model of missingness. Terms on the variable itself make it missing not at random.',
                    type: 'object',
                    properties: {
                      baseline: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1, description: 'Probability of being missing in the reference group.' },
                      intercept: { type: 'number' },
                      terms,
                    },
                    additionalProperties: false,
                  },
                  as: { description: 'The code(s) written for a missing value: one, several, or codes with weights.', anyOf: [level, { type: 'array', items: level }, weightMap] },
                  omit: { type: 'boolean', description: 'Leave the property out instead of writing a code (only where the schema allows that).' },
                  note,
                },
                additionalProperties: false,
              },
            ],
          },
        },
      },
      additionalProperties: false,
    },
  },
};

const target = new URL('../schemas/spec.schema.json', import.meta.url);
const text = `${JSON.stringify(schema, null, 2)}\n`;
if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    // No file yet: out of date by definition.
  }
  if (current !== text) {
    console.error('schemas/spec.schema.json is out of date: run "npm run build:spec-schema".');
    process.exit(1);
  }
  console.log('schemas/spec.schema.json is up to date');
} else {
  writeFileSync(target, text);
  console.log('schemas/spec.schema.json written');
}
