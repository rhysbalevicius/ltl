# The event model

Everything the engine reasons about is a sequence of these. An adapter's whole job is producing them faithfully; get this right and every rule, verdict, artifact, and analysis follows.

```ts
type TraceEvent = {
  runId: string
  seq: number
  ts: number
  kind: TraceEventKind
  name?: string
  payload?: unknown
  meta?: Record<string, unknown>
}
```

| Kind | Means | `name` |
| --- | --- | --- |
| `tool.call` | A tool is about to run. | The tool's id. |
| `tool.result` | It returned. | The tool's id. |
| `step.start` | A workflow step is about to run. | The step's id. |
| `step.finish` | It returned. | The step's id. |
| `run.suspend` | The run paused. | — |
| `run.resume` | The run continued. | — |
| `run.finish` | The run ended. `payload.status` carries how. | — |
| `agent.message` | The model said something. | — |

## The contract

**`seq` is the clock.** It starts at zero, advances by exactly one per committed event, and never restarts within a run. Every temporal operator counts in `seq`, so a hole or a repeat changes what rules mean. This is why the sequence counter must advance on commit rather than on construction: an event that is drafted and then refused never happened, and must not consume a number.

**`ts` is for humans.** Nothing in the engine reads it. It is what the viewer shows as elapsed time.

**A call and its result are separate events.** `tool.call` is emitted before the tool runs and `tool.result` after it returns. A tool that throws produces a call with no result — which is exactly what a response rule is watching for, so do not synthesise one.

**Order is causal, not wall-clock.** Concurrent work still gets a total order, and the guard serialises the drafting of events for exactly that reason. What matters is that a result never precedes its call.

**`payload` is whatever the tool was given or returned.** It must be JSON-serializable if the trace is going to be recorded. Field matchers read into it with dotted paths, and a missing field, a non-object payload, or a value of the wrong type all read as "does not match" rather than throwing.

**`meta` is for the adapter.** The one key the engine cares about is `meta.payloadHash`, attached to `tool.call` and `step.start`: a stable digest of the arguments, which is what repetition checks key on. Compute it where the validated arguments are in hand.

## Refused calls leave no event

The most important consequence of the model. A guard drafts a candidate, asks the monitor what it would mean, and commits only if the call runs. So a denied or suspended call contributes nothing: no event, no `seq`, no budget, no repetition.

That is right, and an adapter must preserve it. A trace is a record of what happened, and a call that was refused did not happen.

## Adding a kind

The kind list is closed in the engine's types but open in a matcher: `Matcher['kind']` is `string`, not `TraceEventKind`. That is deliberate — a rule set written against a newer adapter must still load on an older engine, matching nothing rather than failing to parse. Loading such a rule produces an `unknown-event-kind` lint warning, never an error.

So an adapter may emit a kind the engine has not heard of. Nothing will match it, and nothing will break.

## Writing an adapter

The shape to copy is `packages/mastra`. Four pieces:

**A trace source.** Numbers and timestamps the events of one run. Builders draft an event at the current position without advancing; `commit` advances. That split is what makes refusal free.

The `runId` a source stamps is load-bearing: the monitor partitions its state by it, so events that belong to the same run must carry the same id or they will be judged against separate histories. Sharing one source between a tool guard, a workflow guard, and an observer is how they agree — and it is also what keeps the sequence numbering dense across all three.

**A tool guard.** Wrap the framework's tool-execution function. Draft the candidate, `peek`, decide, commit only on `observe`, run the body, commit the result. Serialise that critical section per monitor — two concurrent calls must not each judge state the other changed. Keep the wrapper indistinguishable from the original: same prototype, same id, same schemas.

**A step guard,** if the framework has workflows. Same shape, plus the framework's own suspension primitive for `suspend`, so a pause is as durable as any other pause. Notice when a step suspends for its own reasons — it has not finished, and it must not announce a second start when it resumes.

**An observer.** Whatever the guards cannot see: the run's ending, and the boundaries of steps no guard covers. Be careful about double-reporting — a framework commonly emits both a step's outcome and its bookkeeping, and mapping both doubles every step, which halves the effective threshold of any rule that counts.

The engine is written against duck-typed shapes throughout, and `@rhysbalevicius/ltl-mastra` never imports Mastra's types into its logic. Do the same: a framework version bump should not be able to reach the engine.

## Verifying one

Two tests are worth more than the rest.

**Replay agreement.** Record a real run, then run `checkTrace` over the recorded file and assert it produces the same verdicts the live monitor produced. If a trace does not replay to what was seen live, the recording is lying.

**Sequence integrity.** Assert `events.map(e => e.seq)` equals `[0, 1, 2, …]` on every trace a test produces, including runs where calls were refused. Holes and repeats are the failure mode this model is most sensitive to and the easiest to introduce.
