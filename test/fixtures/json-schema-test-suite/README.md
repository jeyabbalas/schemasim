# JSON Schema Test Suite (vendored)

The `tests/` directory is a verbatim copy of `validation/tests/` (without `proposals/`) from the official
[JSON-Schema-Test-Suite](https://github.com/json-schema-org/JSON-Schema-Test-Suite) at commit
`e2a68a15cd490750fd6b95e604e4054d7d978d1f` (2026-11-16). It is used to check schemasim's built-in validator
against the JSON Schema 2020-12 specification. See `LICENSE` (MIT) for the suite's terms.

Each file holds test cases with an optional `compatibility` field (which dialects the case applies to),
optional `tags`, and optional `externalSchemas` (documents that must be resolvable while the case runs).
