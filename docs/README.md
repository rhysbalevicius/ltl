# Documentation

## Using it

- **[Quickstart](quickstart.md)** — five minutes from nothing to a rule that stops a restart.
- **[Enforcement](enforcement.md)** — the four modes, the deny and suspend flows end to end, and where verdicts go in a deployment.
- **[Writing rules](authoring.md)** — the three authoring layers, propositions and payload matchers, native checks, rules as data, lints.
- **[Verifying a rule set](ci.md)** — asserting in your own tests, the fixture corpus, arguments, exit codes, and what `--strict` is for.
- **[Static analysis](analysis.md)** — vacuity, consistency, witness synthesis, and verification against a workflow declaration.
- **[Artifact format](artifacts.md)** — the verdict stream and the summary, field by field.

## Changing it

- **[How it works](internals.md)** — the layering, the transition, past recurrence and future obligations, where a verdict's blame comes from.
- **[The event model](event-model.md)** — the contract an adapter has to meet, and how to verify one.
- **[Extending the engine](extending.md)** — adding a preset, a pattern, a native check, or an operator.

## Running it

The scenarios live in [`examples/`](../examples): an incident-response workflow and an on-call responder guarded by these rules, the corpus they produce, and the live server. `pnpm demo` records and checks the corpus in the terminal; `pnpm demo:web` opens the page that draws it.

Every fenced TypeScript block in these files is typechecked against the workspace by `examples/test/docs.test.ts`, so an example that stops compiling fails the build rather than quietly rotting.
