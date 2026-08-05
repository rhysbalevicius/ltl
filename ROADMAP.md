# Roadmap to demo

## For the builder — read first

- Read DESIGN.md in full before writing any code. It is the source of truth, and every design decision (D1–D8) is resolved — nothing is open. If something seems undecided or contradictory, that is a doc bug: stop and flag it rather than improvising.
- Mastra APIs referenced in DESIGN §11 were verified against the live docs on 2026-08-05 and are linked there. Build against them directly. Only if a call fails against the installed version: re-check the linked doc page, adjust the adapter (never the core), and note the change at the top of the adapter module's docstring.
- Conventions, non-negotiable: TypeScript strict mode throughout. No commentary heading blocks at the top of source files — files start at their imports; rationale belongs in DESIGN.md; function and class docstrings are fine. Conventional commit messages (`feat(scope): ...`), no co-author trailers, commit only when asked, never mix pre-existing uncommitted changes into a proposed commit. Markdown files without word wrapping — a paragraph is one long line. Write files directly to disk; no tarballs.
- Stack: pnpm workspace per DESIGN §3 (`packages/core`, `packages/mastra`, `packages/cli`, `packages/analyze` stub, `apps/viewer`), tsup builds, vitest tests, fast-check available. Dependency rule from §3 is enforced with a CI check.
- Task sizing: each task at most ~2 hours of focused work. If one turns out bigger, split it and say so before starting.

## M0 — scaffold

- M0.1 pnpm workspace with the five units; package names `@rhysbalevicius/ltl-*`, bin `ltl`, MIT license file; confirm the publish registry per DESIGN §3 (GitHub Packages intent vs npmjs recommendation — names identical either way); tsup builds for core, mastra, and cli; vitest wired; CI: typecheck, tests, and the §3 dependency-rule check. Acceptance: `pnpm -r test` green on trivial tests; `pnpm -r build` emits ESM + types.
- M0.2 Shared types in core: `TraceEvent`, `VerdictStatus` (single definition site per DESIGN §9), `Prop`, `Rule`, `VerdictEvent` (provisional D6 shape from §14). Acceptance: exported, zero runtime deps.

## M1 — core engine

- M1.1 Proposition layer: named predicates, matcher objects, matcher->predicate compiler, JSON round-trip (DESIGN §6). Acceptance: round-trip tests; malformed matchers rejected with precise errors; unknown-kind tolerance covered.
- M1.2 Formula AST as combinators per DESIGN §7/§8 (D3 final): boolean connectives, `always`/`implies`, past-time recurrence operators (`prev`, `once`, `since`, `historically`), bounded-future obligation counters (`eventually within k`, `next`); unbounded liveness rejected at construction. Acceptance: recurrence unit tests per operator; obligation open/expiry tests; state-size bound per DESIGN §8 asserted in a test.
- M1.3 Pure transition, immutable state, `peek`/`step`/`finish` (DESIGN §8). Acceptance: fast-check property — for any event sequence and candidate, `peek` changes nothing observable and `step`-after-`peek` equals `step`.
- M1.4 Unconditional verdict emission on property state change. Acceptance: scripted trace yields the expected verdict sequence in observe mode.

## M2 — patterns, presets, lints

- M2.1 Patterns layer (absence, precedence, response with `within`) compiling to Layer-1 formulas; Dwyer names final (D4). Acceptance: each pattern has a satisfying and a violating scripted trace test.
- M2.2 Presets producing full `Rule` objects with generated ids — final pack (D5): `requireBefore`, `requireHumanBefore`, `neverAfter`, `respondWithin` (default `within: 20`); every preset doc comment shows its Layer 2/1 expansion. Wire `requireBefore` end-to-end as the reference.
- M2.3 Well-formedness per DESIGN §13. Acceptance: unbounded liveness is rejected at construction with the add-a-bound error; extreme-bound lint fires above the threshold.
- M2.4 Pretty-printer: AST to standard LTL notation (`G(p -> F<=20 q)`), consumed by reports and the viewer (DESIGN §7). Acceptance: golden tests over the full pack and the §4 example rules.
- M2.5 Export `formulaSchema`: JSON Schema for the formula AST and matcher vocabulary (DESIGN §7). Acceptance: the §4 example rules validate against it; a missing `within` on `eventually` and an unknown operator are rejected by the schema itself.

## M3 — native checks

- M3.1 `Checks.loop`, `Checks.duplicateCall`, and `Checks.callBudget` over `meta.payloadHash` and call counts, same verdict interface as rules (DESIGN §10). Acceptance: trigger-and-clear scripted traces per check; verdict shape indistinguishable from rule verdicts.

## M4 — Mastra guard

- M4.1 `guardTools` per DESIGN §11.1: wrapped execute, payloadHash enrichment, `peek` + policy before the tool body, `deny` returning the structured violation result, `abort` throwing. Acceptance: integration test with a stub tool — observe logs and proceeds; deny blocks the body and the agent-visible result is the violation object; abort throws before the body.
- M4.2 `guardWorkflow` per DESIGN §11.2: step wrapping, suspend-on-violation with `__violation` payload, resume honoring `proceed`, `bail` on rejection. Acceptance: integration test — violating step suspends; resume with `proceed: false` bails with the rule id; `proceed: true` runs the inner step.
- M4.3 `observeRun` mapping watch/stream lifecycle events to `TraceEvent`s (gaps only — guards emit their own tool/step events per §11.3), plus JSONL trace recording per run. Acceptance: a real small Mastra workflow produces a well-formed JSONL trace including a suspension.

## M5 — CI artifacts and CLI

- M5.1 Artifacts per DESIGN §14: `<trace>.verdicts.jsonl` plus `summary.json` with formatVersion, rules manifest, matrix section, per-status counts, and the content hash. Acceptance: golden-file test over a scripted corpus.
- M5.2 `packages/cli` single bin with `check`: lenient default, `--strict` promoting unresolved, exit codes 0/1/2, lint warnings never affecting exit. Acceptance: exit-code integration tests for clean, violating, and canceled-run corpora, each with and without `--strict`.

## M6 — viewer

- M6.1 Timeline on React Flow with Tailwind per DESIGN §15: fixed custom nodes on the seq grid, lane and scrubber layers, per-rule verdict lanes with countdown and leaning tilt, violation highlighting via pretty-printer spans, event detail panel.
- M6.2 Matrix page with click-through. If a frontend-design skill or style guide exists in the build environment, read it before starting M6.

## M7 — demo assembly

- M7.1 Misbehaving demo agent (attempts `transferFunds` without approval) + well-behaved variant; corpus of ~10 JSONL traces covering at least 3 distinct rule violations and one suspension.
- M7.2 The two-minute script, staged: (1) the three rules in the authoring surface, (2) recorded-trace playback in the lanes view, (3) the live moment — first `mode: 'suspend'` showing the workflow pause for a human, then `deny` showing the agent route around the block, (4) CLI failing over the corpus + matrix view. README quickstart reproducing all four beats.

## M8 — analyze (post-demo)

- M8.1 `packages/analyze` with dynamic-imported z3-solver: vacuity, rule-set consistency with witness traces, static verification over the extracted workflow step graph, witness/fixture synthesis (DESIGN §12). Not on the demo critical path; do not start before M7 ships.

## M9 — documentation (after M7; not blocked by M8)

- M9.1 Consumer docs: quickstart, the three authoring layers with the full pack worked through, enforcement modes with the suspend and deny flows end to end, CI usage including `--strict` semantics, artifact format reference.
- M9.2 Internals and contributor docs: architecture tour mirroring DESIGN (§3 layering, §8 recurrence and obligation counters), the event-model contract for adapter authors, and how-to guides for adding an operator, a pattern, a preset, and a native check.
- M9.3 Examples directory: the demo agent and workflow, one recorded corpus, a copy-pasteable `rules.ts`.

## M10 — contribution backlog

- M10.1 Open GitHub issues, each with a title, a description (context, proposed approach, pointers into DESIGN.md and the code), and tags, covering at least: string LTL parser targeting the existing AST (the D4 deferral; the pretty-printer defines the round-trip test); an LLM rule-drafting copilot using structured outputs against `formulaSchema`, with pretty-printed human review; fluent combinator sugar; formula progression for unbounded liveness (v1.1); parametric monitoring subsuming the native checks (v2); OTel ingestion adapter; browser live-recompute viewer mode for matcher-only rule sets; Studio embedding exploration; any M8 analyze capabilities not yet built. Tag taxonomy: `enhancement`, `good-first-issue` where honest, `v1.1`, `v2`, `adapter`, `viewer`, `docs`.

## Demo-ready definition

- The suspend mode pauses the unapproved transfer for a human decision and resumes per that decision; deny mode returns the violation to the agent and the run continues; observe mode completes with violation verdicts in telemetry.
- The CLI over the corpus exits non-zero listing violations with rule id, trace, and event position.
- The viewer renders lanes and matrix from artifacts with no hand-editing.
- A cold reader goes from README to the live-suspend moment in under five minutes.
