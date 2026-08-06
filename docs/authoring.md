# Writing rules

A rule is an id, a description, a formula, and optionally a mode. Everything below builds the formula.

If the operators are unfamiliar, they are [linear temporal logic](https://en.wikipedia.org/wiki/Linear_temporal_logic)'s, and [why that is worth borrowing](../README.md#why-temporal-logic) is a few paragraphs in the README. This page is the reference.

```ts
import type { Rule } from '@rhysbalevicius/ltl-core'

const SEC_01: Rule = {
  id: 'SEC-01',
  description: 'restartService may not run before queryMetrics has returned',
  formula: LTL.always(LTL.implies(P.toolCall('restartService'), LTL.once(P.toolResult('queryMetrics')))),
  mode: 'deny',
}
```

There are three ways to write that formula and they produce the same AST. Layer 3 is the shortest, Layer 1 is the most direct, and each layer is implemented by calling the one below it — the expansions here are the implementation rather than a description of it.

## Layer 3 — presets

Named in English, for people who have never met temporal logic. Each returns a complete `Rule` with a generated id you can override.

```ts
Presets.requireBefore('restartService', 'approve')
// G(toolCall(restartService) -> O toolResult(approve))

Presets.requireHumanBefore('restartService')
// G(toolCall(restartService) -> O runResume)

Presets.neverAfter('publish', 'edit')
// G(O toolCall(publish) -> !toolCall(edit))

Presets.respondWithin('fetch', 'fetch', { within: 3 })
// G(toolCall(fetch) -> F<=3 toolResult(fetch))
```

`requireBefore` reads the first argument as a tool call and the second as a tool result, because "before" means the prerequisite finished. `requireHumanBefore` is written against the run's own lifecycle: a completed human approval is a resume, which is something no tool can fake. `respondWithin` defaults its window to `DEFAULT_WITHIN`, which is 20.

Where the default reading is not what you mean, pass a proposition instead of a name:

```ts
Presets.requireHumanBefore(P.stepStart('restartService'))
// G(stepStart(restartService) -> O runResume)
```

Generated ids are stable and readable — `PRESET/require-before/restartService`, `PRESET/never-after/publish-edit` — so a rule you never named still says what it is in a report. Pass `{ id }` to choose your own.

## Layer 2 — patterns

The Dwyer specification patterns, which is the vocabulary the specification literature uses.

```ts
Patterns.absence(P.toolCall('purgeLogs'))
// G(!toolCall(purgeLogs))

Patterns.absence(P.toolCall('purgeLogs'), { scope: { after: P.toolCall('publish') } })
// G(O toolCall(publish) -> !toolCall(purgeLogs))

Patterns.precedence(P.toolResult('approve'), P.toolCall('deploy'))
// G(toolCall(deploy) -> O toolResult(approve))

Patterns.response(P.toolCall(), P.toolResult(), { within: 4 })
// G(toolCall -> F<=4 toolResult)
```

`precedence(enabler, guarded)` takes the enabler first, matching how the pattern is stated: *p precedes q*. `response` requires a window, because an unbounded "eventually" cannot be decided on a finite trace.

## Layer 1 — combinators

```ts no-check
LTL.always(f)              // G f   — the root operator; a rule holds at every event
LTL.not(f)                 // !f
LTL.and(f, g, ...)         // f & g
LTL.or(f, g, ...)          // f | g
LTL.implies(f, g)          // f -> g

LTL.prev(f)                // Y f   — f held at the previous event; false at the first
LTL.once(f)                // O f   — f has held at some point up to now
LTL.historically(f)        // H f   — f has held at every event up to now
LTL.since(f, g)            // f S g — g held, and f has held at every event after it

LTL.next(f)                // X f   — f holds at the following event
LTL.eventually(f, { within: 5 })  // F<=5 f
```

The past operators need no bound: they fold over what has already happened. The two future operators are bounded on purpose — the engine watches a finite prefix, so an obligation has to be able to expire.

Three structural rules are enforced at construction, and each throws a `ValidationError` naming the path:

- `always` may only appear at the root. A property that holds at every event is the shape a rule already has; a nested one would mean something different.
- `eventually` requires `within`. There is no unbounded `F`.
- A future operator may not sit inside a past one. `O (X f)` is asking whether something that has not happened yet already happened.

## Propositions

`P` builds the matcher for an event.

```ts
P.toolCall('restartService')
P.toolResult('search')
P.stepStart('runDiagnostics')
P.stepFinish('runDiagnostics')
P.runSuspend()
P.runResume()
P.runFinish()
P.agentMessage()
```

Every one takes an optional name and an optional payload. Omitting the name matches any event of that kind, which is what `P.toolCall()` means in a response rule.

Payload fields are matched with a small, total vocabulary:

```ts
P.toolCall('restartService', { amount: P.gt(1000) })
// toolCall(restartService, amount > 1000)
```

| Operator | Matches |
| --- | --- |
| `P.eq(v)` / `P.ne(v)` | Deep equality against a JSON value. `ne` also requires the field to be present. |
| `P.gt(n)` / `P.gte(n)` / `P.lt(n)` / `P.lte(n)` | The field is a number and compares that way. |
| `P.oneOf([...])` | Deep equality against any of the values. |
| `P.matches(pattern, flags)` | The field is a string the expression matches. `g` and `y` are refused: they carry state between calls. |
| `P.exists()` | The field is present, whatever it holds. |

Field paths are dotted, so `{ 'service.id': P.eq('checkout-api') }` reads into a nested payload. A missing field, a payload that is not an object, or a value of the wrong type all read as "does not match" rather than throwing.

### When a matcher is not enough

```ts
P.custom('overLimit', (event) => event.kind === 'tool.call' && (event.payload as { amount?: number })?.amount === 999_999)
```

A custom predicate is arbitrary code. It works everywhere a matcher does, with two consequences: the rule cannot be serialized to JSON, and static analysis treats it as opaque. Both are reported rather than silent — the artifact manifest carries the printed form without the serialized one, and `ltl analyze` says the rule is out of scope.

A predicate that throws reads as "does not match", exactly as a matcher reads a payload it cannot interpret, so a broken rule degrades its own proposition instead of crashing the run it was meant to guard. Pass `onPredicateError` to `createMonitor` to hear about it: the hook receives the error, the rule id, and the event, and is the difference between a rule that is quiet and one you know is broken.

## Native checks

Counting and repetition are not temporal-logic properties; expressing "at most eight calls" as a formula means eight nested operators. They are separate primitives that join the same rule set and are reported identically.

```ts
createMonitor({
  rules: [SEC_01],
  checks: [
    Checks.loop({ n: 3 }),                    // loop(n=3)
    Checks.duplicateCall({ window: 5 }),      // duplicateCall(window=5)
    Checks.callBudget({ max: 8 }),            // callBudget(max=8)
    Checks.callBudget({ tool: 'search', max: 2 }),  // callBudget(search, max=2)
  ],
})
```

Each takes an optional `tool` to scope it to one tool, and the same `id`, `description`, and `mode` options a rule takes. Repetition is keyed on the call's arguments: `loop` fires when the same call with the same arguments repeats `n` times in a row, `duplicateCall` when it repeats within a window.

## Rules as data

Every formula built from matchers alone serializes:

```ts
const document = formulaToJSON(SEC_01.formula)
const back = parseFormula(document)
```

`parseFormula` runs the same combinators a TypeScript author calls, so a rule that arrived as JSON meets identical structural rules and reports identical errors, with paths rooted at the document. `formulaSchema` is the JSON Schema (draft 2020-12) for the document form, which is what makes a rule-drafting UI or a structured-output model possible.

The CLI reads either: a `.ts`/`.js` module exporting `rules`, or a `.json` document. A module gets the whole surface including custom predicates; JSON gets the serializable subset.

## Lints

`lintRules` returns warnings that never fail anything — they are advice.

```ts
lintRules([SEC_01])
```

- `extreme-bound` — a window above 10,000 events. Obligation state is O(k), so a very wide window is usually a mistake rather than an intention.
- `unknown-event-kind` — a matcher naming a kind outside the current event model. This is deliberately a warning: a rule set written against a newer adapter must still load on an older engine, matching nothing rather than failing to parse.

The CLI prints these to stderr and they never affect its exit code.

## Branching time — the CTL layer

Everything above speaks about the one run that happened. A second vocabulary — `CTL.AG`, `CTL.EF`, `CTL.AU`, and the rest of the path quantifiers, with the `Reachability` presets over them — speaks about every run a workflow's structure permits, and is checkable only by static analysis: `createMonitor` rejects any rule containing a quantifier and points at `ltl analyze verify`. Propositions under quantifiers are the structural subset — step matchers by name, no payloads, no custom predicates. The [analysis page](analysis.md#branching-time-ctl-over-the-workflow-graph) has the semantics, the soundness stance, and the worked example.
