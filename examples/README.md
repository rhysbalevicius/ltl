# The scenarios

An incident-response workflow and an on-call responder, and the rules that decide what either of them may do to production.

```
pnpm demo
```

From a clean checkout that is the whole thing — no build, no credentials. It prints the rules, records the corpus, writes the artifacts the demo page reads, and runs the CI check over everything.

```
pnpm demo:web
```

opens the page that draws the two definitions as graphs and replays the corpus through them.

## What is here

| | |
| --- | --- |
| [`src/rules.ts`](src/rules.ts) | Five rules across the three authoring layers, in three enforcement modes, plus two native checks. Copy this file into your own project as a starting point. |
| [`src/incident.ts`](src/incident.ts) | The state a run is allowed to change, so a refused restart is visibly a restart that did not happen. |
| [`src/tools.ts`](src/tools.ts) | The tools an on-call responder is given. Mocked — nothing reaches a pager or a container runtime — but every one of them writes to the incident. |
| [`src/definition.ts`](src/definition.ts) | The two definitions as the demo draws them: nodes, edges, which edges are conditional, and which is a loop. |
| [`src/workflow.ts`](src/workflow.ts) | The incident-response workflow, guarded by `guardWorkflow`, including the suspend and resume cycle. |
| [`src/agent.ts`](src/agent.ts) | The scripted responder loop, guarded by `guardTools`. |
| [`src/plans.ts`](src/plans.ts) | What each recorded responder tries to do. |
| [`src/responder.ts`](src/responder.ts) | The same loop with a real model deciding the order. |
| [`src/record.ts`](src/record.ts) | Runs everything and writes [`traces/`](traces). |
| [`src/server.ts`](src/server.ts) | The live server the demo page talks to. |
| [`src/demo.ts`](src/demo.ts) | The terminal script. |
| [`traces/`](traces) | Thirteen recorded runs: six distinct broken rules, both readings of a run that stopped, and a real pause and resume. |

## The recorded responder is scripted

Its plan is fixed, so the corpus is the same every time it is replayed and needs no API key. Its *reaction* is not: handed a violation instead of a result, it reads which rule blocked it, does the work that rule was asking for, and tries again. That is the part a model would do, and the only part the guard exists to make possible.

## Live mode

```
export ANTHROPIC_API_KEY=...
pnpm demo:live
```

This starts the server in [`src/server.ts`](src/server.ts) alongside the page. A live run goes through the same `guardTools` and `guardWorkflow` calls the corpus does; what changes is who decides the order. When `HITL-01` pauses the workflow, the approval comes from whoever is looking at the page — the run is suspended through the engine's own primitive in the meantime, so nothing is being held open in memory on its behalf.

`LTL_DEMO_MODEL` picks the model (default `anthropic/claude-sonnet-4-6`); Mastra's model router reads the provider's own key from the environment.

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

`HITL-01` never appears as a violation anywhere in the corpus, for the same reason: it stops its step before anything enters the trace. It is the rule you have to watch live.
