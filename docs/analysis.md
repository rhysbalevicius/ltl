# Static analysis

`ltl analyze` reasons about a rule set before anything runs. It lives in an optional package because it carries a solver, and the solver is never on the runtime path: a monitor transition is microseconds, a solver call is milliseconds, and watching a finite prefix needs no solver at all.

```
npm install --save-dev @rhysbalevicius/ltl-analyze
```

The binary reaches it by dynamic import only when an analysis is asked for. Without it installed, `ltl analyze` says so in a sentence.

## The four questions

```
ltl analyze vacuity rules.ts
ltl analyze consistency rules.ts
ltl analyze witness rules.ts SEC-01
ltl analyze verify rules.ts --workflow workflow.ts
```

Findings exit `1`; a request that could not be answered exits `2`.

### vacuity — rules that pass for the wrong reasons

Three different problems, reported as three different codes:

| Code | Meaning |
| --- | --- |
| `unsatisfiable` | No trace satisfies this rule. It can never pass, so it is broken rather than strict. |
| `never-fires` | Nothing the other rules allow can make its antecedent true. It holds vacuously — it is watching for something that cannot happen. |
| `implied` | It cannot be broken by anything the other rules allow. It adds nothing. |

Each is settled against the rest of the set, because a rule lives in a rule set. A rule forbidding `dropTable` outright makes any rule about *what must precede a dropTable* vacuous, and that is worth knowing before someone trusts it.

### consistency — whether the rules can hold together

Answers yes with a trace satisfying all of them at once, which is a fixture for the whole set. The query first asks for one where every antecedent actually fires, because a trace where nothing happens satisfies everything and demonstrates nothing.

Answers no by naming the smallest group that cannot co-exist, found by dropping rules one at a time and re-asking. "These two cannot hold together" is actionable; "something in your rule set is wrong" is not.

### witness — the shortest trace that breaks one rule

```
$ ltl analyze witness rules.ts SEC-01

  2 events break SEC-01 while every other rule holds:
      0  tool.call transferFunds
      1  tool.result
```

Horizons are tried from short to long, so the fixture is as small as the property allows. Everything the other rules require is asserted alongside, so the trace is one the rest of the set would have permitted rather than a counterexample that could never occur. `--out fixture.jsonl` writes it as a trace file you can commit.

### verify — rules against a workflow declaration

A declared graph is finite, so this one needs no solver: every step order the declaration permits is walked, turned into a real trace, and run through the same engine a live run would use. A violation is reported with the step order that produces it.

```
ltl analyze verify rules.ts --workflow workflow.ts
```

```
  violated     STEP-01 is broken by the step order gatherBalance → transferFunds → checkBalance → settle
  out-of-scope SEC-01 depends on tool.call, which a declaration does not determine; monitor it at run time
```

A declaration determines which steps run and in what order. It says nothing about which tool an agent will pick or whether a human will be asked, so a rule mentioning anything outside the step structure is reported as out of scope rather than quietly marked clean. Verify what is static; monitor what is dynamic.

Note the second finding above: a `parallel` that merely *permits* the wrong order fails, because a declaration that allows a bad interleaving is a declaration that will eventually produce one.

## What it is honest about

**Every trace it reports has been replayed through the engine.** A witness is decoded into real events, run through the monitor, and kept only if the engine reproduces the claim. A mistake in the encoding becomes a refusal rather than a wrong answer — which is the only basis on which a linter earns the right to say "this rule can never fire".

**Findings are always real; their absence is not a proof.** Regular expressions and custom predicates are not translated into the solver's language. Each becomes a free boolean, which makes the analysis permissive: it may miss a conflict, and it will never invent one.

**The horizon is finite.** Everything is decided over traces of a bounded length, sized from the widest window the rules declare, and reported in the output. `--horizon N` sets it explicitly. A conflict that only appears on a longer trace is one this will not see.

**Native checks are replayed, not encoded.** A counter over whole events is not a proposition. Checks take no part in the reasoning, but a candidate witness that trips one is rejected, so anything reported still satisfies the whole spec.

## As a library

```ts
import { consistency, vacuity, verify, witness } from '@rhysbalevicius/ltl-analyze'

const report = await consistency(spec)
if (!report.consistent) throw new Error(`conflicting rules: ${report.conflict?.join(', ')}`)
```

`verify` is synchronous; the other three open and close a solver session around the call. The session owns worker threads, so if you drive the lower-level API directly, close it — `openSolver()` returns `{ solve, close }`, and a process that forgets to call `close` will not exit.
