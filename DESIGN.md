# Design — LTL runtime verification for Mastra (`@rhysbalevicius/ltl-*`)

A TypeScript workspace that checks temporal properties over agent and workflow execution traces. Three capabilities from one core: offline checking (CI over recorded traces), online monitoring (live verdict telemetry), and enforcement (deciding a candidate side effect before it executes: deny it, suspend for a human, or abort the run). Framing: a logic analyzer for agents.

This document is the source of truth for the build. All design decisions D1–D8 are resolved (§16, §17); every section is settled — do not revisit. If anything reads as undecided, that is a documentation bug to flag, not a license to improvise. Mastra API references in §11 were verified against the live docs on 2026-08-05 and are linked; if an API call fails against the installed Mastra version, re-check the linked page and adjust the adapter only — never the core.

## Table of contents

- [1. Overview](#1-overview)
- [2. Goals and non-goals](#2-goals-and-non-goals)
- [3. Workspace and package architecture](#3-workspace-and-package-architecture)
- [4. Consumer API by example](#4-consumer-api-by-example)
- [5. Event model](#5-event-model)
- [6. Propositions and matchers](#6-propositions-and-matchers)
- [7. Formulas, patterns, presets](#7-formulas-patterns-presets)
- [8. Monitor core: pure transitions](#8-monitor-core-pure-transitions)
- [9. Verdicts, telemetry, enforcement policy](#9-verdicts-telemetry-enforcement-policy)
- [10. Native checks](#10-native-checks)
- [11. Mastra integration (grounded)](#11-mastra-integration-grounded)
- [12. Static analysis subpackage (z3)](#12-static-analysis-subpackage-z3)
- [13. Well-formedness and lints](#13-well-formedness-and-lints)
- [14. Verdict artifacts and CLI](#14-verdict-artifacts-and-cli)
- [15. Viewer](#15-viewer)
- [16. Open decisions](#16-open-decisions)
- [17. Decision log](#17-decision-log)

## 1. Overview

Agent systems fail temporally: a tool fires without its precondition, an approval never happens before the send, a loop spins, a budget blows past its ceiling. Unit tests cannot see these because they are properties of event *sequences*, not of single outputs. This workspace lets a developer state such properties once, in a typed TypeScript API, and get three things from the single statement: verdicts over recorded traces in CI, live verdict telemetry while runs execute, and the ability to stop a violating side effect before it happens.

The one-line demo arc: three readable rules on screen, a timeline playback where each rule's verdict lane goes green/amber/red as events land, a live run where an unapproved `transferFunds` is caught and suspended for human review before executing, and a CI matrix over a corpus of recorded traces.

## 2. Goals and non-goals

Goals: a compelling two-minute demo; real community utility as observability, guardrail, and build gate; additive evolution — v1 relaxations are scoping choices, never architectural ones.

Non-goals (v1): parametric/first-order properties (propositions carrying and comparing values across events — v2 via parametric monitoring; §10 has the stopgap); solver calls anywhere in the runtime path (§12 defines where z3 *does* live); distributed/cross-process monitoring; a string LTL parser (combinators are ground truth; per D4 the parser is contribution surface and the pretty-printer ships instead); Studio embedding (viewer is standalone).

## 3. Workspace and package architecture

pnpm workspace, five units (DECIDED, D8). Published names: `@rhysbalevicius/ltl-<package>` — `ltl-core`, `ltl-mastra`, `ltl-cli`, `ltl-analyze` — bin `ltl`, MIT license. Registry: GitHub Packages per D8, noting its npm registry requires an authenticated `.npmrc` (classic PAT with `read:packages`) even for public installs, which taxes adoption; the scoped names work unchanged on npmjs — confirm the registry choice at M0.1, nothing renames either way.

- `packages/core` — the engine. Pure TypeScript, zero runtime dependencies, no Mastra imports ever. Exports the event model, propositions, formula combinators, presets, native checks, the monitor transition, and verdict types.
- `packages/mastra` — the guard. The only package allowed to import Mastra types. Tool wrapping, workflow-step wrapping, run observation, storage replay, and the mapping from policy decisions to Mastra-native actions (deny result, `suspend()`, `run.cancel()`).
- `packages/cli` — the single binary, subcommand-style (`check` in v1; `analyze` joins post-demo). Depends only on `core` plus node builtins; dynamic-imports `analyze` when installed.
- `packages/analyze` — optional static analysis. Owns the z3 wasm dependency via dynamic import; CLI/CI surface only; never imported by core or guard. Post-demo milestone (§12).
- `apps/viewer` — Vite + React app consuming verdict artifacts (§14). Not published.

Dependency rule, enforced in CI: `core` depends on nothing; `mastra`, `cli`, and `analyze` depend only on `core`; nothing imports `analyze` statically — the cli reaches it by dynamic import only.

The load-bearing invariant of the whole design: the monitor is a pure transition `(state, event) -> { state, verdicts }` over immutable state. `peek` runs the transition and discards the state; `step` commits it. Enforcement, replay, timeline scrubbing, and CI batch-checking are the same function called in different loops.

## 4. Consumer API by example

What a consuming developer writes. All names and shapes below are final (D3/D4/D5).

```ts
import { createMonitor, LTL, P, Presets, Checks } from '@scope/core'
import { guardTools, guardWorkflow, observeRun } from '@scope/mastra'

const monitor = createMonitor({
  rules: [
    {
      id: 'SEC-01',
      description: 'transferFunds requires a prior approval in this run',
      // G( toolCall(transferFunds) -> Once(toolResult(approve) with approved payload) )
      formula: LTL.always(
        LTL.implies(P.toolCall('transferFunds'), LTL.once(P.toolResult('approve')))
      ),
      mode: 'suspend',
    },
    Presets.requireBefore('transferFunds', 'approve'),   // same property, preset form
    { id: 'OBS-01', description: 'every tool call gets a result', formula: LTL.always(LTL.implies(P.toolCall(), LTL.eventually(P.toolResult(), { within: 50 }))), mode: 'observe' },
  ],
  checks: [Checks.loop({ n: 3 }), Checks.duplicateCall({ window: 10 }), Checks.callBudget({ max: 20 })],
  onViolation: 'observe',        // global default; per-rule `mode` overrides
})

// Agent-side interception: wrapped execute peeks before running
const tools = guardTools(monitor, { transferFunds, approve, fetchRates })
const agent = new Agent({ name: 'fx-agent', instructions, model, tools })

// Workflow-side interception: wrapped steps can suspend on violation
const safeWorkflow = guardWorkflow(monitor, workflow)

// Observation of everything else
const run = await safeWorkflow.createRun()
observeRun(monitor, run)
await run.start({ inputData })
```

Rules carry a stable `id` (SEC-01 style) and human `description`; both flow into every verdict, report, and viewer lane label.

## 5. Event model (DECIDED)

```ts
type TraceEvent = {
  runId: string
  seq: number                 // total order within a run; LTL time advances one tick per event
  ts: number
  kind: 'tool.call' | 'tool.result' | 'step.start' | 'step.finish'
      | 'run.suspend' | 'run.resume' | 'run.finish' | 'agent.message'
  name?: string               // tool or step identifier
  payload?: unknown           // validated args at tool.call; output at tool.result / step.finish
  meta?: Record<string, unknown>  // adapter enrichment (e.g. payloadHash); opaque to core
}
```

- Tool calls are two events. `tool.call` exists before execution and carries the schema-validated arguments — it is the enforcement point. `tool.result` carries the output. Liveness properties ("every call eventually gets a result") need both ends.
- Time is every event: one LTL tick per event, `seq` is the clock. Properties that care about a subset of kinds filter via propositions, not via a special clock.
- Forward-compatibility rule: monitors ignore kinds they do not reference; growing the union never breaks an existing property.
- Adapters may enrich `meta` (the guard adds `payloadHash` at wrap time for the native checks); the core treats `meta` as opaque.

## 6. Propositions and matchers (DECIDED: layered)

The core only ever sees named predicates:

```ts
type Prop = { name: string; predicate: (e: TraceEvent) => boolean }
```

The front door is serializable matchers that compile to props:

```ts
// matcher form — serializable, renders declaratively in reports and viewer
P.toolCall('transferFunds')                      // { kind: 'tool.call', name: 'transferFunds' }
P.toolCall('transferFunds', { amount: P.gt(1000) })  // payload field matchers, small vocabulary
P.stepFinish('gatherBalance')

// escape hatch — full TS power, renders by name only
P.custom('bigTransfer', (e) => e.kind === 'tool.call' && e.name === 'transferFunds' && (e.payload as any).amount > budget)
```

Matcher -> JSON round-trips exactly; the serializable subset (matcher-only rules) is what ships as data and populates the property pack. Malformed matchers are rejected at construction with precise errors (§13).

## 7. Formulas, patterns, presets

Three authoring layers, thinnest wins for the user:

```ts
// Layer 1 — raw combinators (ground truth; plain functions — fluent chaining is future contribution surface, D4)
LTL.always(f); LTL.implies(f, g); LTL.once(f); LTL.since(f, g); LTL.historically(f); LTL.prev(f); LTL.not(f); LTL.and(...); LTL.or(...)
LTL.eventually(f, { within: k }); LTL.next(f)   // future time: bounded only; `within` is required at this layer (D3)

// Layer 2 — Dwyer-style patterns (DECIDED, D4: the literature register)
Patterns.absence(p, { scope })          // p never holds (in scope)
Patterns.precedence(p, q)               // q only after p
Patterns.response(p, q, { within: k })  // p is followed by q within k events

// Layer 3 — presets: the property pack (DECIDED, D5: the English register; every doc comment shows the Layer 2/1 expansion)
Presets.requireBefore('transferFunds', 'approve')          // G(action -> Once(prereq)); the suspend demo (SEC-01)
Presets.requireHumanBefore('transferFunds')                // prerequisite is a completed suspend/resume cycle — approval in Mastra's own primitives
Presets.neverAfter('write_db', 'drop_table')               // G(Once(trigger) -> not forbidden); the natural deny demo
Presets.respondWithin(P.toolCall(), P.toolResult(), { within: 20 })   // G(p -> F<=k q); the amber-countdown lane; default k=20
```

Every layer produces the same `Rule` object (`id`, `description`, `formula`, `mode`), so reports and the viewer are uniform regardless of authoring layer. Presets ship with generated ids (`PRESET/require-before/transferFunds`) overridable by the user.

Defaults doctrine (DECIDED, D3): raw combinators never default a bound — `within` is explicit at Layer 1 because an implicit bound silently changes what violates; patterns and presets ship opinionated, documented defaults (`within: 20` events for response-shaped properties unless overridden); enforcement never defaults on — `observe` is the default at every layer including safety-flavored presets.

Register split (DECIDED, D4): Layer 2 speaks the literature (`absence`, `precedence`, `response`) for users who know what they want formally and for docs that cite Dwyer; Layer 3 speaks English (`requireBefore`, `neverAfter`) for the majority who have never met LTL; every preset's doc comment shows its Layer 2/1 expansion so the registers cross-reference and teach. No string LTL syntax ships in v1 (DECIDED, D4): the combinator AST serializes, so formula-as-JSON is already the wire format and a parser is pure scope — flagged as contribution surface (Roadmap M10). v1 does ship the reverse direction: a pretty-printer from AST to standard notation (`G(p -> F<=20 q)`), used by reports, the viewer, and docs, so display stays literature-standard without a grammar. The serializable AST also ships a published JSON Schema (`formulaSchema`): pointing an LLM's structured-output mode at it makes machine-drafted rules syntactically valid by construction, after which drafts pass through the same construction-time validation, lints, and (post-M8) vacuity analysis as any human-written rule, with the pretty-printer rendering them in standard notation for human review. Matcher-form propositions only; predicate escape-hatch rules remain human-authored code.

## 8. Monitor core: pure transitions (DECIDED)

```ts
type PropertyState = Readonly<{ ruleId: string; automaton: unknown /* per-operator state */; status: VerdictStatus }>
type MonitorState  = ReadonlyArray<PropertyState>

// the one function everything reuses
declare function next(s: MonitorState, e: TraceEvent): { state: MonitorState; verdicts: VerdictEvent[] }

interface Monitor {
  peek(e: TraceEvent): VerdictEvent[]                 // evaluate candidate; no commit
  step(e: TraceEvent): VerdictEvent[]                 // commit
  finish(): VerdictEvent[]                            // end-of-trace resolution per D3 (§9)
  readonly state: MonitorState
}

// batch checking is a fold — no second engine
const checkTrace = (spec: Spec, events: TraceEvent[]) => events.reduce(foldStep, initial(spec))
```

Incremental evaluation is the primary mode — it is what makes enforcement possible; the batch/trace-array mode some earlier sketches assumed falls out as the fold above. Engine (DECIDED, D3): past-time operators evaluate by the standard recurrence — each subformula's value at event i is computed from its value at i−1 and the current event — giving constant per-rule state in the number of subformulas, with no event history retained in core (the JSONL recorder is the history). Bounded-future operators (`eventually within k`, `next`) are per-obligation countdown counters layered on the recurrence; an obligation expires after k events, so at most k obligations per rule are ever open and worst-case state is O(|subformulas| + k). `finish()` is invoked automatically by the guard/observer at run end; only bare-core users call it manually. `peek` must be side-effect-free by construction (property-based test in the roadmap asserts `step ∘ peek ≡ step`).

## 9. Verdicts, telemetry, enforcement policy (DECIDED)

- Verdict events are emitted unconditionally on every property state change — this is telemetry, not configurable.
- Enforcement is policy layered on top. Actions, in escalating order:

```ts
type Action = 'observe'   // log verdicts only (global default)
            | 'deny'      // interception only: the tool does not run; the violation is returned AS the tool result so the agent can adapt
            | 'suspend'   // workflow-step guard only: pause via Mastra suspend() and route to a human (§11.2)
            | 'abort'     // hard stop: run.cancel() / throw at the interception point
type Policy = Action | ((v: Violation, ctx: PolicyCtx) => Action | Promise<Action>)
```

- Per-rule `mode` overrides the global `onViolation`. `enforce: true` at construction is shorthand for global `'abort'` — the demo flag.
- Synchronicity constraint (not relaxable): at an interception point the adapter awaits `peek(candidate)` and the policy decision before the side effect executes.
- Verdict lattice (DECIDED, D3): public statuses `satisfied | violated | pending | unresolved`, defined in exactly one module. `pending` exists only mid-run and may carry `leaning: 'satisfy' | 'violate'` (RV-LTL's presumption values as an optional field, rendered as amber-with-tilt in the viewer); `unresolved` exists only after `finish()`. End-of-run resolution is outcome-sensitive: on a normally completed run, open obligations resolve to `violated` (the response really never came); on a canceled or errored run they resolve to `unresolved`, keeping CI signal clean of noise from killed runs. Per D6, `unresolved` passes CI by default and fails under `--strict` (§14).

## 10. Native checks (DECIDED)

Relational and counting properties the propositional layer cannot express, shipped as built-ins implementing the same verdict interface as compiled rules: `Checks.loop({ tool?, n })` — same `name` + `meta.payloadHash` for `n` consecutive occurrences; `Checks.duplicateCall({ tool, window })`; `Checks.callBudget({ max, tool? })` — the counting family, subsuming what earlier drafts sketched as `boundedRetries`/`budget` presets (D5 ruling: counting is no more propositional than loop detection, and fixed-n unrolling is ugly for no benefit). Documented as sugar that parametric LTL (v2) subsumes; reports and the viewer cannot tell them apart from LTL rules, by design.

## 11. Mastra integration (grounded)

Verified against the live docs 2026-08-05. References: tool shape and execute signature — https://mastra.ai/reference/tools/create-tool and https://mastra.ai/docs/agents/overview ; suspend/resume and `bail` — https://mastra.ai/docs/workflows/suspend-and-resume ; run methods incl. `cancel()` — https://mastra.ai/reference/workflows/run and https://mastra.ai/reference/client-js/workflows ; watch/stream events — https://mastra.ai/reference/workflows/watch and https://mastra.ai/docs/streaming/overview .

### 11.1 Tool guard (agent-side interception)

Current `createTool` executes as `execute(validatedInput, executionContext)` with `abortSignal` in the context. The guard wraps `execute`:

```ts
function guardTools(monitor: Monitor, tools: Record<string, Tool>): Record<string, Tool> {
  return mapValues(tools, (tool) => ({
    ...tool,
    execute: async (input, ctx) => {
      const candidate = ev.toolCall(tool.id, input)          // meta.payloadHash added here
      const verdicts = monitor.peek(candidate)
      const decision = await resolve(policyFor(verdicts), ctx)
      if (decision === 'deny')  { monitor.step(candidate); return violationResult(verdicts) }
      if (decision === 'abort') { monitor.step(candidate); throw new ViolationError(verdicts) }
      monitor.step(candidate)
      const output = await tool.execute(input, ctx)
      monitor.step(ev.toolResult(tool.id, output))
      return output
    },
  }))
}
```

`deny` returns a structured violation object as the tool result — the model sees "blocked by SEC-01: transferFunds requires prior approval" and can route around it (ask for approval) instead of the run dying. This is the enforcement mode that plays nicest with agents and the default recommendation for agent-side rules.

### 11.2 Workflow-step guard (suspend on violation)

Steps declare `suspendSchema`/`resumeSchema`, call `suspend(payload)` inside `execute`, and see `resumeData` on re-entry; `bail(result)` exits the workflow early with a result. The guard wraps each step, extending its suspend/resume schemas with a violation variant:

```ts
execute: async (ctx) => {
  const { inputData, suspend, resumeData, bail } = ctx
  if (resumeData?.__violation) {                       // human has ruled on a prior violation
    if (!resumeData.proceed) return bail({ blocked: resumeData.__violation.ruleId })
    return innerExecute(ctx)                           // human said proceed
  }
  const candidate = ev.stepStart(step.id, inputData)
  const verdicts = monitor.peek(candidate)
  if (violated(verdicts) && policyFor(verdicts) === 'suspend') {
    monitor.step(candidate)
    return suspend({ __violation: summarize(verdicts) })   // pauses; snapshot persists; resume() decides
  }
  monitor.step(candidate)
  const out = await innerExecute(ctx)
  monitor.step(ev.stepFinish(step.id, out))
  return out
}
```

Resume flows through Mastra's own machinery: `run.resume({ step, resumeData: { __violation, proceed: true } })`. The violation survives restarts because suspension snapshots persist to storage — the guard inherits Mastra's durability instead of reinventing it.

### 11.3 Run observation

`run.watch(cb)` fires on step completion / state change; `run.stream()` yields structured lifecycle events with `runId` and `from` at top level; run statuses include `suspended` and `canceled`. The observer maps these to `TraceEvent`s for everything the guards don't emit directly (`run.suspend`, `run.resume`, `run.finish`, step boundaries of unguarded steps). Design choice: guarded tools/steps emit their own `tool.*`/`step.*` events at wrap time — first-party emission is robust to stream-shape churn; the observer only fills lifecycle gaps.

### 11.4 Recorded traces

The guard appends every committed `TraceEvent` to JSONL per run (the CI and viewer input). A `fromWorkflowState` loader reconstructs partial traces from Mastra's persisted run state for after-the-fact inspection of suspended/finished runs.

## 12. Static analysis subpackage (z3)

Never in the runtime path — a solver call in a tool hot path is milliseconds against a microsecond transition, and finite-prefix monitoring needs no solver. `packages/analyze` is optional, CLI/CI-time, dynamic-imports `z3-solver` wasm, and earns its weight on four jobs:

1. Vacuity detection: `G(p -> q)` where `p` is unreachable given the rule set / workflow structure is vacuously true — passing but worthless. Reported with the reason.
2. Rule-set consistency: no trace can satisfy rules A and B jointly -> report with a synthesized witness trace exhibiting the conflict (bounded LTL-satisfiability encoded to SMT).
3. Static verification against the workflow graph: Mastra workflows are declarative finite graphs; extract the step-control skeleton and check rules over all paths before anything runs. Scope honestly: covers the static step structure, not runtime agent tool choices — verify what's static, monitor what's dynamic.
4. Witness synthesis: minimal violating traces generated as test fixtures and demo corpus.

CLI: sibling subcommands on the single bin — `ltl analyze vacuity rules.ts`, `ltl analyze consistency rules.ts`, `ltl analyze verify rules.ts workflow.ts` — reached by dynamic import when `ltl-analyze` is installed. Post-demo milestone (Roadmap M8); designed now so nothing in core/guard blocks it.

## 13. Well-formedness and lints (DECIDED)

At `createMonitor`: schema-validate matchers and formula structure, precise errors on rejection. Unbounded pure-future liveness (`eventually`/`until` without a bound) is rejected at construction — the error tells the author to add `within` — and arrives in v1.1 via formula progression, which is additive because the lattice already carries `pending`. Lints: warn on extreme bounds (`within` > 10_000), since obligation state is O(k). No solver involved; this is structural analysis in core.

## 14. Verdict artifacts and CLI (DECIDED, D6)

Two artifacts per check run, both stamped `formatVersion: 1`:

- `<trace>.verdicts.jsonl` — the full VerdictEvent stream for that trace; what the viewer's lanes and scrubber replay.
- `summary.json` — the rules manifest (ids, descriptions, serialized matcher forms where available), the rules-by-traces matrix as a section of this file (no separate flag or file), per-status counts with `unresolved` as its own column, and a content hash over traces + rules so stale derived verdicts are detectable rather than silent.

```ts
type VerdictEvent = {
  runId: string; seq: number
  rule: { id: string; description: string }
  status: VerdictStatus
  leaning?: 'satisfy' | 'violate'                     // only on pending
  cause?: { event: TraceEvent; subformula: string }   // present on violation
  mode: Action
}
```

CLI: one binary, `ltl`, subcommand-style: `ltl check traces/ --rules rules.ts`. Default is lenient — `unresolved` surfaces in the summary but passes; `--strict` promotes it to failing. Exit codes: 0 clean, 1 violations (and unresolved under `--strict`), 2 usage or config error; lint warnings never affect the exit code. The viewer stays a dumb artifact renderer; live in-browser recomputation (core is pure and can run there) is an additive v2 mode for matcher-only rule sets, since predicate rules are TS code a browser can't execute from JSON.

## 15. Viewer (DECIDED, D7)

Built on React Flow with Tailwind, confined to `apps/viewer` so the published packages keep the zero-dependency guarantee. Implementation posture: events render as fixed, non-interactive custom nodes on a `seq`-spaced grid (dragging and connecting disabled); rule lanes, verdict coloring, and the scrubber are custom layers over the canvas; React Flow earns its keep through viewport pan/zoom and through the workflow-graph view the analyze subpackage will want later (§12) — one rendering substrate for both.

Rendering: green satisfied; amber pending with countdown where bounded, `leaning` shown as tilt; red at the violating event with the failing subterm highlighted via pretty-printer spans (M2.4 feeds M6). In scope (D7): click-an-event detail panel showing payload and meta; subformula highlighting; matrix page (rules by traces) with red-cell click-through to that trace's timeline; drag-drop or path-param artifact loading. Cut to v2: multi-trace compare overlays; any live/websocket mode (artifact renderer only, per D6 — the live enforcement moment demos in the terminal and Mastra's own surfaces); free-text event search beyond a simple kind/name filter toggle.

Definition of done for M6: loads both artifacts, renders lanes with all four statuses plus tilt, scrubber, event detail panel, subformula highlight, matrix with click-through. Nothing else blocks demo.

## 16. Open decisions

None — D1 through D8 are all resolved. The decision log (§17) is the authoritative record.

## 17. Decision log

- 2026-08-05 — D1: normalized event core + adapters; Mastra guard first, OTel adapter later; enforcement in v1 scoped to tool-call interception; pure-transition core as the additivity foundation.
- 2026-08-05 — D2: two-event tool calls; matchers compiling to named predicates with a predicate escape hatch; loop detection as a native check.
- 2026-08-05 — Verdict events always emitted; enforcement is policy (`observe` default), per-rule override, decided synchronously at interception.
- 2026-08-05 — Wrappers, not @-decorators; workspace split core/guard/analyze/viewer; pnpm.
- 2026-08-05 — z3 revised: banned from the runtime path and from core/guard permanently; lives in optional `analyze` (vacuity, consistency witnesses, static workflow-graph verification, fixture synthesis), post-demo.
- 2026-08-05 — Enforcement action set: observe | deny | suspend | abort (+ handler). `deny` returns the violation as the tool result; `suspend` maps to Mastra-native step suspension with human resume; `abort` maps to `run.cancel()`/throw. Grounded against live Mastra docs (§11).
- 2026-08-05 — Rules carry stable ids and descriptions (SEC-01 style); Presets layer adopted.
- 2026-08-05 — D3 resolved: past-time recurrence core with bounded-future obligation counters; unbounded liveness rejected at construction (v1.1 via formula progression); statuses `satisfied | violated | pending | unresolved` with optional `leaning` on pending; outcome-sensitive end-of-run resolution; defaults doctrine — explicit bounds at Layer 1, opinionated preset defaults, enforcement never on by default.
- 2026-08-05 — D6 resolved: per-trace verdict JSONL + summary.json (formatVersion 1, rules manifest, matrix as a summary section, unresolved counted separately, content hash for staleness detection); lenient CI default with `--strict` promoting unresolved; single subcommand bin in `packages/cli`, exit codes 0/1/2, lints never affect exit; browser live-recompute deferred to v2 for matcher-only rule sets.
- 2026-08-05 — D4 resolved: no string LTL syntax in v1 (parser is contribution surface; AST-to-notation pretty-printer ships instead); register split — Layer 2 Dwyer names, Layer 3 English names with expansion doc comments; plain function combinators, fluent chaining as future sugar.
- 2026-08-05 — D5 resolved: v1 pack is requireBefore, requireHumanBefore, neverAfter, respondWithin (k=20 default) plus native checks loop, duplicateCall, callBudget — counting-shaped presets moved to the check family.
- 2026-08-05 — Formula AST ships `formulaSchema` (published JSON Schema); LLM structured-output rule drafting recognized as a supported authoring path — syntactic validity by construction, semantic vetting via the standard validation/lint/vacuity pipeline; the string parser stays contribution surface.
- 2026-08-05 — D7 resolved: viewer built on React Flow + Tailwind (viewer-only deps); events as fixed custom nodes, lanes/scrubber as custom layers; in-scope list, v2 cuts, and M6 definition of done per §15.
- 2026-08-05 — D8 resolved: publish under the GitHub account scope — `@rhysbalevicius/ltl-core`, `ltl-mastra`, `ltl-cli`, `ltl-analyze`, bin `ltl`; MIT license; GitHub Packages intended, with the public-install PAT requirement flagged and npmjs as the frictionless alternative under identical names — registry confirmed at M0.1.
