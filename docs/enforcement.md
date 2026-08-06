# Enforcement

The same rule set does three jobs — verdicts in CI, telemetry while a run executes, and stopping a side effect before it happens. The only thing that changes between them is a rule's mode.

| Mode | At the interception point | Use it when |
| --- | --- | --- |
| `observe` | The call runs; the verdict is recorded. | A rule is new and has to earn trust before it is switched on. |
| `deny` | The call is refused and the violation is returned as the tool's result. | An agent could reasonably do something else instead. |
| `suspend` | The workflow pauses through its own suspension primitive; a human's answer resumes it. | A person has to decide, and the decision may take longer than the process lives. |
| `abort` | The run is cancelled and the guard throws where the side effect would have been. | Nothing downstream should happen, and nobody is going to be asked. |

A mode can be set per rule, or globally with `onViolation`, or with the `enforce: true` shorthand which means abort everywhere. A rule's own mode always wins.

```ts
createMonitor({
  rules: [SEC_01, HITL_01],
  checks: [Checks.callBudget({ max: 8 })],
  onViolation: 'observe',
})
```

When one event breaks several rules at once, the strictest mode wins — `abort` over `suspend` over `deny` over `observe` — not the last one declared.

## The interception point

```ts
const monitor = createMonitor({ rules: [SEC_01] })
const tools = guardTools(monitor, { queryMetrics, restartService })
```

`guardTools` returns the same tools with their `execute` wrapped. The originals are untouched, and each wrapper keeps its tool's class, id, description, and schemas, so anything holding one cannot tell the difference.

Inside the wrapper, four things happen without interruption: the candidate event is drafted, the monitor is asked what it would mean, the policy decides, and — only if the answer is `observe` — the event is committed. That sequence is serialised per monitor, because two concurrent tool calls would otherwise each judge state the other had already changed, and a budget of one would let two through. The tool bodies themselves run outside that section, so real concurrency survives where it is safe.

## A refused call leaves no trace

This is the one consequence worth internalising. `peek` asks what an event *would* mean; nothing is committed unless the call actually runs. So a denied call produces:

- no `tool.call` event,
- no advance of the sequence counter,
- no contribution to a budget or a repetition check.

That is right — the call never happened, and a budget that counted refused work would be counting nothing. It has two follow-on effects. A rule that is enforcing erases the evidence a CI check would look for, which is why batch checking is most useful over traces recorded in `observe`. And a repeat attempt is denied again rather than sliding through on a latched verdict.

## deny, end to end

```ts
const SEC_01 = Presets.requireBefore('restartService', 'queryMetrics', { mode: 'deny' })
```

The agent reaches for the restart. The guard refuses and returns this in place of the tool's output:

```json
{
  "blocked": true,
  "message": "blocked by SEC-01: restartService may not run before queryMetrics has returned",
  "violations": [
    {
      "ruleId": "SEC-01",
      "description": "restartService may not run before queryMetrics has returned",
      "seq": 0,
      "subformula": "O toolResult(queryMetrics)"
    }
  ]
}
```

The model reads that as the tool's result, does the missing work, and tries again — which is the point. `deny` turns a guardrail into feedback, and it is the mode that composes with an agent rather than fighting it.

On a workflow step, `deny` bails the run instead of returning the object, because a step's return value is bound by its output schema and there is no equivalent of handing a model something to adapt to.

## suspend, end to end

```ts
const HITL_01 = Presets.requireHumanBefore(P.stepStart('restartService'), { mode: 'suspend' })
const workflow = guardWorkflow(monitor, incidentWorkflow)
```

`guardWorkflow` rewrites both the step map and the execution graph. A committed workflow holds direct step references in that graph, so replacing the map alone would leave the engine running the originals.

When the guarded step would violate the rule, the guard suspends through the workflow engine's own primitive. The pause is therefore as durable as any other suspension — it survives a process restart, and the run can be resumed minutes later by something else entirely. The step's suspend and resume schemas are widened to admit one extra variant alongside whatever the step already declared; everything else the step accepts is still validated.

The run comes back suspended, carrying what blocked it:

```ts
const started = await run.start({ inputData: { amount: 4_000 } })
// started.status === 'suspended'
```

A human is shown the message and answers:

```ts
await run.resume({
  step: 'restartService',
  resumeData: { [VIOLATION_KEY]: detail, proceed: true },
})
```

`proceed: true` runs the step and commits its start event, so the trace records that a human authorised a violation rather than hiding it. `proceed: false` bails the run with the rule ids that stopped it — the step never starts, and nothing it would have done happens.

One honest caveat about restarts: the *suspension* is durable because the engine snapshots it, but the monitor's own state lives in memory, so a process that resumes a run it did not start is monitoring against an empty history. The human decision is still honored — that path reads the resume payload, not the monitor — but a rule satisfied by something before the restart is satisfied no longer. When that matters, replay the run's recorded JSONL through `monitor.step` before resuming, which rebuilds exactly the state the old process held.

A step that suspends for its own reasons is unaffected: the guard notices the body reached for `suspend`, records a pause rather than a finish, and does not announce a second start when it resumes.

## Policies

The mode is the default decision. A policy overrides it, per call, with whatever context you have:

```ts
const policy: Policy = async (violations, ctx) => {
  if (ctx.site === 'tool' && violations.every((v) => v.rule.id.startsWith('OPS-'))) return 'observe'
  return policyFor(violations)
}

guardTools(monitor, tools, { policy })
```

A policy receives the violations and a context carrying the candidate event, the verdicts, whether this is a tool or a step, and the run's abort signal. It may be async — calling out to a feature flag or an approvals service is the expected use.

A policy that throws fails closed. The guard reports the decision as an abort and rethrows: a policy backend that is unreachable is not evidence that a call is safe.

## Capturing a fixture

A run worth keeping is captured to disk and checked later, which is a test-time concern rather than a deployment one — so the recorder is reached through `@rhysbalevicius/ltl-mastra/testing` and never enters the path a running system loads.

```ts
import { createJsonlRecorder } from '@rhysbalevicius/ltl-mastra/testing'

const recorder = createJsonlRecorder({ dir: 'traces', runId: source.runId })
const tools = guardTools(monitor, allTools, { source, onEvent: recorder.record })
observeRun(monitor, run, { guardedSteps: guardedStepIds(workflow), onEvent: recorder.record })
```

Events are appended per event rather than buffered, so a run killed mid-flight still leaves the prefix it reached — which is the case a trace is most wanted for.

`observeRun` fills what the guards cannot see: the boundaries of unguarded steps and the run's own ending. It is told which steps a guard already covers so nothing is recorded twice. `guardedStepIds` reports what the guard actually stands in front of, which is not the same as every key in the step map: mapping, agent, and tool entries are declared by id and built at execution time, so the guard never sees them and the observer must.
