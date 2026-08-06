# Quickstart

Five minutes from nothing to a rule that stops a transfer.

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

export const SEC_01 = Presets.requireBefore('transferFunds', 'checkBalance', {
  id: 'SEC-01',
  description: 'transferFunds may not run before checkBalance has returned',
  mode: 'deny',
})

export const SAFE_01 = {
  id: 'SAFE-01',
  description: 'dropTable never runs',
  formula: LTL.always(LTL.not(P.toolCall('dropTable'))),
  mode: 'observe' as const,
}

export const SPEC: MonitorSpec = {
  rules: [SEC_01, SAFE_01],
  checks: [Checks.callBudget({ max: 8 })],
}
```

`SEC_01` compiles to `G(toolCall(transferFunds) -> O toolResult(checkBalance))`. You can write that directly with the combinators if you prefer; the preset is the same AST.

## Guard the tools

```ts
import { createMonitor } from '@rhysbalevicius/ltl-core'
import { createJsonlRecorder, createTraceSource, guardTools } from '@rhysbalevicius/ltl-mastra'

const monitor = createMonitor(SPEC)
const source = createTraceSource({ runId: 'run-1' })
const recorder = createJsonlRecorder({ dir: 'traces', runId: 'run-1' })

const guarded = guardTools(monitor, { checkBalance, transferFunds, dropTable }, {
  source,
  onEvent: recorder.record,
})
```

Hand `guarded` to your agent instead of the originals. They are the same tools — same ids, same descriptions, same schemas — with their execution wrapped.

## Watch it work

The agent reaches for the transfer without reading the balance. Because `SEC_01` is in `deny`, the tool returns this instead of moving money:

```json
{
  "blocked": true,
  "message": "blocked by SEC-01: transferFunds may not run before checkBalance has returned",
  "violations": [{ "ruleId": "SEC-01", "seq": 0, "subformula": "O toolResult(checkBalance)" }]
}
```

The model reads that, calls `checkBalance`, and tries again — and the second attempt goes through. `SAFE_01` is only observing, so a `dropTable` call would run and be recorded as a violation rather than stopped.

## Pause for a human instead

```ts
import { guardWorkflow } from '@rhysbalevicius/ltl-mastra'

const HITL_01 = Presets.requireHumanBefore(P.stepStart('transferFunds'), {
  id: 'HITL-01',
  mode: 'suspend',
})

const workflow = guardWorkflow(createMonitor({ rules: [HITL_01] }), treasuryWorkflow)
```

The run comes back `suspended` carrying what blocked it. Resume with `proceed: true` to run the step, or `proceed: false` to bail naming the rule. The pause goes through the workflow engine's own suspension, so it survives a restart.

## Check the recordings in CI

```
npx ltl check traces/ --rules rules.ts --out artifacts/
```

```
ltl check — 12 traces, 3 rules

  agent-unguarded  SEC-01  violated  at seq 0 (tool.call transferFunds) — O toolResult(checkBalance)

  32 satisfied · 1 violated · 0 pending · 0 unresolved (unresolved does not fail; use --strict)
```

Exit `1` on violations, `0` clean, `2` on a configuration error.

One thing to know: a refused call leaves no event, because it never happened. A deployment running in `deny` therefore produces traces with nothing for CI to find. The traces worth checking are the ones recorded while the rules were only observing — which is also how a rule earns trust before it is switched on.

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
