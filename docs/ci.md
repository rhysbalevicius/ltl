# Verifying a rule set

The first place to check a property is the test suite you already have. `checkTrace` from the engine folds the monitor over a list of events and hands back the verdicts, so an integration test that collected events from `onEvent` can assert on them without a file or a binary:

```ts
expect(checkTrace(SPEC, events).filter((verdict) => verdict.status === 'violated')).toEqual([])
```

`ltl check` is for the case that outlives a single test: a corpus of runs, committed beside the rules, re-checked whenever the rules change.

```
ltl check traces/ --rules rules.ts --out artifacts/
```

It folds the same monitor over recorded traces. There is no second engine — batch checking is the transition run over a file instead of over a live run, which is what makes a CI failure and a runtime verdict mean the same thing.

## What the corpus is for

Not "did my agent misbehave" — a running system answers that live, at the moment the guard decides, and a violation it prevented never became an event to check. The corpus answers a question about the *rules*: does this edit still catch what it caught, and still pass what it passed. That is a regression suite, and its traces are fixtures in the same sense a golden file is.

Fixtures come from three places. Integration tests are the main one — capture with `createJsonlRecorder` from `@rhysbalevicius/ltl-mastra/testing` and keep the runs worth keeping. `ltl analyze witness` synthesises the shortest trace that breaks one rule while every other rule holds, which is a fixture generated rather than found. And occasionally a real run is worth curating into the corpus after an incident: that is harvesting one fixture, not piping a deployment into a build.

## Arguments

| | |
| --- | --- |
| `<trace...>` | Trace files, or directories searched for `.jsonl`. Verdict streams a previous run wrote are skipped, so a second run does not check its own output. Symlinks are followed, and a link pointing at an ancestor stops rather than recursing. |
| `-r, --rules` | A `.ts`/`.js`/`.mjs`/`.cjs` module exporting `rules`, or a default export containing one; or a `.json` document. |
| `-o, --out` | Where the artifacts go. Without it, each verdict stream is written beside its own trace. |
| `--strict` | Promote `unresolved` to a failure. |
| `--no-write` | Report only. |

## Exit codes

| | |
| --- | --- |
| `0` | Clean. |
| `1` | Violations — and `unresolved` under `--strict`. |
| `2` | Usage or configuration error: a rules file that will not load, a directory that cannot be written, a trace that is not JSON. |

Lint warnings go to stderr and never affect the exit code. A warning is advice.

## What `--strict` is for

A trace with no closing `run.finish` is an incomplete recording — a run that was killed, or one still in flight. An obligation such a run never closed resolves to `unresolved` rather than `violated`, because a trace that simply stops is not evidence that a property broke.

That is the lenient default: `unresolved` appears in the summary and in the counts, and the build passes. `--strict` promotes it, which is what you want when every run in the corpus is supposed to have completed and a truncated one means something went wrong upstream.

A trace declares otherwise by carrying its own `run.finish`; the status inside it decides the outcome, so a run that genuinely failed or was cancelled is read as such.

Two shapes of imperfect recording are read the way the recorder writes them. A run killed mid-append leaves half an object on its final line: the check drops that tail and reads the prefix, which is the evidence the trace exists to preserve — a bad line anywhere earlier is real corruption and still refuses the file as a configuration error. And a trace with no events at all resolved nothing, so its cells read `unresolved`: surfaced in the summary, passing by default, failing under `--strict` like any other run that left no verdict.

## What a failure looks like

```
ltl check — 12 traces, 6 rules

  agent-looping  LOOP-01  violated  at seq 4 (tool.call fetchRates) — loop(n=3)
  agent-unguarded  SEC-01  violated  at seq 0 (tool.call restartService) — O toolResult(queryMetrics)

  66 satisfied · 5 violated · 0 pending · 1 unresolved (unresolved does not fail; use --strict)
  wrote 25 files, including artifacts/summary.json
```

Each line is one broken rule in one trace, at the event that broke it, with the subterm that failed. A rule is reported once per trace even though its verdict stream carries both the transition into failure and the terminal verdict — printing both would read as one property breaking twice.

## In a workflow

```yaml
- name: Check recorded traces
  run: npx ltl check traces/ --rules rules.ts --out artifacts/

- uses: actions/upload-artifact@v4
  if: always()
  with:
    name: ltl-artifacts
    path: artifacts/
```

Upload the artifacts on failure. `summary.json` names, for every rule and every trace, the status it ended on and the event that caused it, which is the fastest path from "the build is red" to the line to look at.

Because a refused call leaves no event, a fixture captured while a rule was enforcing has nothing for that rule to find. The runs worth keeping are the ones captured while the rules were only observing — which is also how a rule earns trust before it is switched on.

## Static analysis

`ltl analyze` reasons about the rules themselves rather than about traces, and lives in an optional package because it carries a solver. See [analysis.md](analysis.md).
