# ltl

LTL runtime verification for Mastra agent and workflow traces — a logic analyzer for agents. State a temporal property once and get three things from it: verdicts over recorded traces in CI, live verdict telemetry while runs execute, and the ability to stop a violating side effect before it happens.

```ts
const SEC_01 = Presets.requireBefore('transferFunds', 'checkBalance', { mode: 'deny' })
// G(toolCall(transferFunds) -> O toolResult(checkBalance))
```

That one rule refuses the call at the interception point and hands the agent the reason, catches the same thing in CI over recorded traces, and draws it in the viewer. Nothing is restated in three places.

## Why temporal logic

Most of what you want to be true of an agent is not a fact about one event. It is a fact about order: the balance was checked *before* the transfer, no edit followed the publish, an escalation got an answer within some number of steps. [Linear temporal logic](https://en.wikipedia.org/wiki/Linear_temporal_logic) is the standard notation for that class of claim — a handful of operators over a sequence of events, where `G` means *at every point in the run*, `O` means *at some earlier point*, and `F<=k` means *within the next k events*. It is worth borrowing because a claim about a run composes and an `if` buried in a tool does not: one sentence becomes a CI check, a live guard, and a line in a report.

Claims of that kind come in two families, and which family a rule belongs to decides what a monitor can do about it.

**Safety — nothing bad happens.** No transfer without a balance check, no write after publish, no ninth tool call. A safety property is broken at one identifiable event, and the run was still fine at the event before it. That is what makes it enforceable rather than merely detectable: the instant the guard can prove the violation is the instant before the side effect, which is where `deny` and `suspend` get their opening.

**Liveness — something good eventually happens.** Every call returns, every escalation is answered, the run does not quietly forget what it started. No finite prefix ever refutes a liveness property, because there is always a longer run in which the thing finally happens — which is why every `eventually` here carries a bound and becomes a countdown rather than an open question. That bound is what makes it checkable: a countdown that runs out is a violation at a nameable event, exactly like a safety property, and a run that finishes normally with one still open is a violation too, because the response really never came. What a bound cannot manufacture is evidence from a run that was killed before its deadline came due — that case reports `unresolved` rather than a verdict it has not earned, and `--strict` is where you decide how much patience the build has.

The reason to check either at run time is that an agent's action sequence is chosen while it runs. No source file contains the order — the order is the output, and it differs on the next run. So the property has to be watched against the events that actually happened, which is what a monitor does and what reading the code, or a test that calls the tools in a fixed order, cannot.

## Quickstart

```
pnpm install
pnpm demo
```

The demo runs a treasury agent that wants to move money and the rules that decide whether it may. It prints four things, in this order:

**1. The rules.** Four properties across the three authoring layers — an English preset, a Dwyer pattern, and the raw combinators — with the temporal logic each one compiles to and the mode each one enforces in.

**2. The recorded corpus.** Twelve runs, recorded to `examples/traces/` as JSONL and checked in batch. The artifacts land where the viewer can read them:

```
pnpm --filter @rhysbalevicius/ltl-viewer dev
```

then open <http://localhost:5173/?artifacts=demo>.

**3. The live moment.** `suspend` stops the transfer step and waits for a human, through the workflow engine's own suspension — so the pause survives a restart the way any other suspension does. Approving runs the step; declining bails the run naming the rule that stopped it. Then `deny` refuses a tool call and returns the violation to the agent as the tool's result, which the agent reads, does the missing work, and tries again. The money moves only on the second attempt.

**4. CI.** The same rule set over the whole corpus, exiting non-zero with the rule id, the trace, the event position, and the failing subterm.

```
ltl check traces/ --rules rules.ts
```

Full documentation is in **[docs/](docs/)** — [quickstart](docs/quickstart.md), [writing rules](docs/authoring.md), [enforcement](docs/enforcement.md), [CI](docs/ci.md), [static analysis](docs/analysis.md), [artifact format](docs/artifacts.md), and, for contributors, [how it works](docs/internals.md), [the event model](docs/event-model.md), and [extending the engine](docs/extending.md).

## Enforcement modes

A rule carries a mode, and the mode is the only thing that changes between watching and stopping.

| Mode | At the interception point | Use it when |
| --- | --- | --- |
| `observe` | The call runs; the verdict is recorded. | A rule is new and has to earn trust before it is switched on. |
| `deny` | The call is refused and the violation is returned as the tool's result. | An agent could reasonably do something else instead. This is the mode that composes with a model. |
| `suspend` | The workflow pauses through its own suspension primitive; a human's answer resumes it. | A person has to decide, and the decision may take longer than the process lives. |
| `abort` | The run is cancelled and the guard throws where the side effect would have been. | Nothing downstream should happen, and nobody is going to be asked. |

A refused call leaves no event in the trace, because it never happened. That is what makes budgets and repetition checks count real work — and it is why a rule that is only observing is the one that shows up in CI.

## Writing a rule

Three layers, one AST. Each is the implementation of the one above it rather than a description of it.

```ts
// Layer 3 — English presets
Presets.requireHumanBefore(P.stepStart('transferFunds'), { mode: 'suspend' })

// Layer 2 — Dwyer patterns
Patterns.response(P.toolCall(), P.toolResult(), { within: 4 })

// Layer 1 — combinators
LTL.always(LTL.not(P.toolCall('dropTable')))
```

Counting and repetition properties are native checks rather than formulas, and they join the same rule set:

```ts
Checks.loop({ n: 3 })
Checks.callBudget({ max: 8 })
```

## Guarding a run

```ts
const monitor = createMonitor({ rules: [SEC_01, HITL_01], checks: [Checks.callBudget({ max: 8 })] })

const tools = guardTools(monitor, { checkBalance, transferFunds })
const workflow = guardWorkflow(monitor, treasuryWorkflow)

const run = await workflow.createRun()
observeRun(monitor, run, { guardedSteps: guardedStepIds(workflow), onEvent: recorder.record })
```

## Static analysis

`ltl analyze` reasons about a rule set before anything runs, using a solver that never touches the runtime path. It lives in its own optional package because it carries one.

```
ltl analyze vacuity rules.ts          # rules that pass for the wrong reasons
ltl analyze consistency rules.ts      # whether the rules can all hold at once
ltl analyze witness rules.ts SEC-01   # the shortest trace that breaks one rule
ltl analyze verify rules.ts --workflow workflow.ts
```

**Vacuity** separates three ways a rule can be worthless: one no trace satisfies is broken, one whose antecedent the other rules make impossible holds vacuously, and one the rest of the set already forces adds nothing. **Consistency** answers whether the rules can hold together, and names the smallest group that cannot when they cannot. **Witness** synthesises the shortest trace that breaks one rule while every other rule holds — a test fixture, generated. **Verify** walks every step order a workflow declaration permits and checks the rules against each one; a rule that depends on which tool an agent picks, or on whether a human is asked, is reported as out of scope rather than quietly marked clean.

Every trace these produce is replayed through the engine before it is reported. A mistake in the encoding becomes a refusal rather than a wrong answer, which is what lets the analysis say "this rule can never fire" and be believed.

## CI

`ltl check` is lenient by default: an obligation a killed run left open surfaces as `unresolved` in the summary but does not fail the build, because a run that simply stopped is not evidence that a property broke. `--strict` promotes it.

```
ltl check traces/ --rules rules.ts --out artifacts/
```

Exit codes: `0` clean, `1` violations (and unresolved under `--strict`), `2` usage or configuration error. Lint warnings go to stderr and never affect the exit code.

Two artifacts come out: one `<trace>.verdicts.jsonl` per trace, and a `summary.json` carrying the rules manifest, the rules-by-traces matrix, per-status counts, and a content hash over the rules and every trace so verdicts that no longer match their inputs are detectable. Point the viewer at that directory to read them.

## Packages

| Package | Purpose |
| --- | --- |
| `@rhysbalevicius/ltl-core` | The engine. Pure TypeScript, zero runtime dependencies: event model, propositions, formula combinators, presets, native checks, monitor transition, verdict types. |
| `@rhysbalevicius/ltl-mastra` | The guard. The only published package that imports Mastra: tool wrapping, workflow-step wrapping, run observation, JSONL trace recording. |
| `@rhysbalevicius/ltl-cli` | The `ltl` binary. `ltl check` over recorded traces for CI, and `ltl analyze` when the analysis package is installed. |
| `@rhysbalevicius/ltl-analyze` | Optional static analysis over rule sets: vacuity, consistency, witness synthesis, and verification against a declared workflow graph. Carries z3, dynamically imported, CI-time only. |
| `apps/viewer` | Standalone artifact viewer — timeline lanes, scrubber, rules-by-traces matrix. Not published. |
| [`examples`](examples) | The demo: the treasury agent and workflow, the recorded corpus, and the staged script. Not published. |

## Development

```
pnpm install
pnpm run ci        # dependency rule, typecheck, tests, build, packaging
```

`pnpm run check:deps` enforces the package dependency law: `core` depends on nothing, `mastra`/`cli`/`analyze` depend only on `core`, Mastra imports are confined to `packages/mastra` and the demo, z3 to `packages/analyze`, React Flow and Tailwind to `apps/viewer`, and `analyze` is reachable only by dynamic import. `pnpm run check:package` packs each published package and verifies every path its manifest advertises is really in the tarball.

The demo agent is scripted rather than model-driven, so it runs the same way every time and needs no credentials. What is not scripted is its reaction: it reads whatever the guard hands back and decides from that, which is the part a model would do and the part the guard exists to make possible.

## License

MIT
