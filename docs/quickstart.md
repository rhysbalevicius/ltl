# Quickstart

Five minutes from nothing to a rule that stops a restart.

## Install

```
npm install @rhysbalevicius/ltl-core @rhysbalevicius/ltl-mastra
npm install --save-dev @rhysbalevicius/ltl-cli
```

`core` is the engine and has no runtime dependencies. `mastra` is the guard. The CLI is only needed in CI.

## Write a rule

```ts
import { Checks, LTL, P, Presets } from '@rhysbalevicius/ltl-core'
import type { MonitorSpec } from '@rhysbalevicius/ltl-core'

export const SEC_01 = Presets.requireBefore('restartService', 'queryMetrics', {
  id: 'SEC-01',
  description: 'restartService may not run before queryMetrics has returned',
  mode: 'deny',
})

export const SAFE_01 = {
  id: 'SAFE-01',
  description: 'purgeLogs never runs',
  formula: LTL.always(LTL.not(P.toolCall('purgeLogs'))),
  mode: 'observe' as const,
}

export const SPEC: MonitorSpec = {
  rules: [SEC_01, SAFE_01],
  checks: [Checks.callBudget({ max: 8 })],
}
```

`SEC_01` compiles to `G(toolCall(restartService) -> O toolResult(queryMetrics))`. You can write that directly with the combinators if you prefer; the preset is the same AST.

## Guard the tools

```ts
import { createMonitor } from '@rhysbalevicius/ltl-core'
import { createTraceSource, guardTools } from '@rhysbalevicius/ltl-mastra'

const monitor = createMonitor(SPEC)
const source = createTraceSource({ runId: 'run-1' })

const guarded = guardTools(monitor, { queryMetrics, restartService, purgeLogs }, {
  source,
  onDecision: (decision) => report(decision),
})
```

Hand `guarded` to your agent instead of the originals. They are the same tools — same ids, same descriptions, same schemas — with their execution wrapped.

## Watch it work

The responder reaches for the restart without reading the metrics. Because `SEC_01` is in `deny`, the tool returns this in place of rolling the pods:

```json
{
  "blocked": true,
  "message": "blocked by SEC-01: restartService may not run before queryMetrics has returned",
  "violations": [{ "ruleId": "SEC-01", "seq": 0, "subformula": "O toolResult(queryMetrics)" }]
}
```

The model reads that, calls `queryMetrics`, and tries again — and the second attempt goes through. `SAFE_01` is only observing, so a `purgeLogs` call would run and be recorded as a violation rather than stopped.

## Pause for a human instead

```ts
import { guardWorkflow } from '@rhysbalevicius/ltl-mastra'

const HITL_01 = Presets.requireHumanBefore(P.stepStart('restartService'), {
  id: 'HITL-01',
  mode: 'suspend',
})

const workflow = guardWorkflow(createMonitor({ rules: [HITL_01] }), incidentWorkflow)
```

The run comes back `suspended` carrying what blocked it. Resume with `proceed: true` to run the step, or `proceed: false` to bail naming the rule. The pause goes through the workflow engine's own suspension, so it survives a restart.

## Send the verdicts where your telemetry goes

`onDecision` fires once per interception, including for the calls that were refused and therefore never happened. That is the deployment surface: a running system wants the verdict at the moment it is decided, not a file to read afterwards.

```ts
function report(decision: { action: Action; event: TraceEvent; verdicts: readonly VerdictEvent[] }): void {
  for (const verdict of decision.verdicts) {
    if (verdict.status === 'satisfied') continue
    logger.warn('ltl', {
      rule: verdict.rule.id,
      status: verdict.status,
      action: decision.action,
      at: verdict.seq,
      subformula: verdict.cause?.subformula,
    })
  }
}
```

Anything shaped like a span event, a log line or a counter works — the verdict is already a plain object, and `cause` names the event and the subterm that failed. `observeRun`'s `onFinish` gives you the same thing for end-of-run resolution, which is where `unresolved` shows up.

## Verify the rules

The property is code, so the first place to check it is the test suite you already have. `checkTrace` folds the same monitor over a list of events and hands back the verdicts:

```ts
const verdicts = checkTrace(SPEC, events)
const broken = verdicts.filter((verdict) => verdict.status === 'violated')

expect(broken).toEqual([])
```

`events` is whatever your integration test collected from `onEvent` — no file, no CLI. This is the smaller path and it is the one most projects want.

The CLI earns its keep when the traces outlive the test that produced them. Capture the runs worth keeping as a corpus, commit it beside the rules, and check the whole thing on every rule change:

```ts
import { createJsonlRecorder } from '@rhysbalevicius/ltl-mastra/testing'

const recorder = createJsonlRecorder({ dir: 'traces', runId: 'run-1' })
const guarded = guardTools(monitor, allTools, { source, onEvent: recorder.record })
```

```
npx ltl check traces/ --rules rules.ts --out artifacts/
```

```
ltl check — 13 traces, 7 rules

  agent-unguarded  SEC-01  violated  at seq 0 (tool.call restartService) — O toolResult(queryMetrics)

  84 satisfied · 6 violated · 0 pending · 1 unresolved (unresolved does not fail; use --strict)
```

Exit `1` on violations, `0` clean, `2` on a configuration error. The question this answers is not "did my agent misbehave" — you knew that live — but "does this change to my rules still catch what it caught, and still pass what it passed". The traces are fixtures, which is why they belong on disk and in the repository, and why the recorder that writes them lives under `/testing` rather than beside the guard.

One thing to know: a refused call leaves no event, because it never happened. A corpus captured while a rule was enforcing therefore has nothing for that rule to find. The traces worth keeping are the ones captured while the rules were only observing — which is also how a rule earns trust before it is switched on.

## Look at it

Verdicts are easier to read against the thing that produced them. The [demo](../apps/demo) draws a workflow or an agent as a graph and plays a recorded run through it: the step that is executing is lit, an arm of a branch the run never took is dashed out, a loop counts its own repetitions, and a refused call turns the path it reached for red — which is the one thing no trace can show you, because a refused call never happened.

```
pnpm demo          # record the corpus and check it
pnpm demo:web      # open the page that draws it
```

It reads the artifacts `ltl check --out` writes, so pointing it at your own is `?artifacts=<path>`.

## Next

- [Writing rules](authoring.md) — the three authoring layers, propositions, payload matchers, native checks.
- [Enforcement](enforcement.md) — the four modes, and the deny and suspend flows end to end.
- [Checking traces in CI](ci.md) — arguments, exit codes, and what `--strict` is for.
- [Static analysis](analysis.md) — finding rules that pass for the wrong reasons, before anything runs.
