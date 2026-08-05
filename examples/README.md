# The demo

A treasury agent that wants to move money, and the rules that decide whether it may.

```
pnpm demo
```

From a clean checkout that is the whole thing — no build, no credentials. It prints the rules, records a corpus, shows the live suspend and deny moments, and runs the CI check over everything.

## What is here

| | |
| --- | --- |
| [`src/rules.ts`](src/rules.ts) | Four rules across the three authoring layers, in three enforcement modes, plus two native checks. Copy this file into your own project as a starting point. |
| [`src/tools.ts`](src/tools.ts) | The tools the agent is given. Every one really changes a ledger, because a demo whose effects are fake proves nothing about a guard that exists to prevent effects. |
| [`src/agent.ts`](src/agent.ts) | The agent loop, guarded by `guardTools`. |
| [`src/plans.ts`](src/plans.ts) | What each agent tries to do. |
| [`src/workflow.ts`](src/workflow.ts) | The treasury workflow, guarded by `guardWorkflow`, including the suspend and resume cycle. |
| [`src/record.ts`](src/record.ts) | Runs everything and writes [`traces/`](traces). |
| [`src/demo.ts`](src/demo.ts) | The staged script. |
| [`traces/`](traces) | Twelve recorded runs: five distinct broken rules, both readings of a run that stopped, and a real pause and resume. |

## The agent is scripted

Its plan is fixed, so the demo behaves the same every time it is shown and needs no API key. Its *reaction* is not: handed a violation instead of a result, it reads which rule blocked it, does the work that rule was asking for, and tries again. That is the part a model would do, and the only part the guard exists to make possible — swapping in a real Mastra agent changes the plan, not the guarding.

## Re-recording the corpus

```
pnpm --filter @rhysbalevicius/ltl-examples run record
```

Timestamps are handed in rather than read from the clock, so re-recording a committed corpus produces no diff unless something actually changed. A test asserts that.

## Checking it

```
cd examples
npx ltl check traces/ --rules src/rules.ts
npx ltl analyze consistency src/rules.ts
```

One trace in the corpus — `agent-unguarded` — was recorded with every rule set to observe. Enforcement erases its own evidence, since a refused call never enters a trace, so that run is what shows what turning a rule on would have caught.

## Looking at it

```
pnpm demo
pnpm --filter @rhysbalevicius/ltl-viewer dev
```

Then open <http://localhost:5173/?artifacts=demo>.
