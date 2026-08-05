# ltl

LTL runtime verification for Mastra agent and workflow traces — a logic analyzer for agents. State a temporal property once and get three things from it: verdicts over recorded traces in CI, live verdict telemetry while runs execute, and the ability to stop a violating side effect before it happens.

## Packages

| Package | Purpose |
| --- | --- |
| `@rhysbalevicius/ltl-core` | The engine. Pure TypeScript, zero runtime dependencies: event model, propositions, formula combinators, presets, native checks, monitor transition, verdict types. |
| `@rhysbalevicius/ltl-mastra` | The guard. The only package that imports Mastra: tool wrapping, workflow-step wrapping, run observation, JSONL trace recording. |
| `@rhysbalevicius/ltl-cli` | The `ltl` binary. `ltl check` over recorded traces for CI. |
| `@rhysbalevicius/ltl-analyze` | Optional static analysis over rule sets (z3, CLI-time only). |
| `apps/viewer` | Standalone artifact viewer — timeline lanes, scrubber, rules-by-traces matrix. Not published. |

## Development

```
pnpm install
pnpm run ci        # dependency-rule check, typecheck, tests, build
```

`pnpm run check:deps` enforces the package dependency law in DESIGN §3: `core` depends on nothing, `mastra`/`cli`/`analyze` depend only on `core`, Mastra imports are confined to `packages/mastra`, z3 to `packages/analyze`, React Flow and Tailwind to `apps/viewer`, and `analyze` is reachable only by dynamic import.

`DESIGN.md` is the source of truth for architecture and semantics; `ROADMAP.md` is the build order.

## License

MIT
