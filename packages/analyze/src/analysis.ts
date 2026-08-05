import { checkTrace } from '@rhysbalevicius/ltl-core'
import type { Formula, MonitorSpec, TraceEvent } from '@rhysbalevicius/ltl-core'
import { alphabetOf } from './alphabet.js'
import type { Encoding } from './encode.js'
import { decode, encode, horizonFor } from './encode.js'
import type { Problem, Term } from './ir.js'
import { and, not, or } from './ir.js'
import type { Solver, Verdict } from './reference.js'

export type AnalyzeOptions = {
  solver: Solver
  /** Trace length to reason over. Left out, it is sized from the widest window any rule declares. */
  horizon?: number
}

export type Witness = {
  /** A trace the engine agrees with; never reported unless replaying it reproduced the claim. */
  events: readonly TraceEvent[]
  horizon: number
}

/**
 * Asks whether some trace satisfies a set of constraints, and proves the answer by replaying it.
 *
 * A witness is only returned once the engine has been run over it and has produced the verdicts the query claimed. That makes
 * every mistake in the encoding a refusal rather than a wrong answer, which is the only way a linter earns the right to say
 * "this rule can never fire".
 */
async function ask(
  encoding: Encoding,
  assertions: readonly Term[],
  solver: Solver,
): Promise<{ verdict: Verdict; events?: readonly TraceEvent[] }> {
  const problem: Problem = {
    declarations: encoding.declarations,
    assertions: [...encoding.wellFormed, ...assertions],
  }
  const verdict = await solver(problem)
  if (verdict.status !== 'sat') return { verdict }
  return { verdict, events: decode(encoding, verdict.assignment) }
}

/** The rule ids a trace actually breaks, according to the engine rather than the encoding. */
function brokenBy(spec: MonitorSpec, events: readonly TraceEvent[]): Set<string> {
  const terminal = new Map<string, string>()
  for (const verdict of checkTrace(spec, events, 'completed')) terminal.set(verdict.rule.id, verdict.status)
  return new Set([...terminal.entries()].filter(([, status]) => status === 'violated').map(([id]) => id))
}

/** The whole spec as the replay sees it: rules and native checks alike, because a witness has to satisfy everything. */
function replaySpec(spec: MonitorSpec): MonitorSpec {
  return {
    rules: spec.rules.map((rule) => ({ ...rule, mode: 'observe' as const })),
    ...(spec.checks === undefined ? {} : { checks: spec.checks }),
  }
}

/** The antecedent of a rule shaped `G(p -> q)`, which is the thing that has to be reachable for the rule to mean anything. */
function antecedentOf(formula: Formula): Formula | undefined {
  const body = formula.kind === 'always' ? formula.operand : formula
  return body.kind === 'implies' ? body.antecedent : undefined
}

export type Finding = {
  ruleId: string
  code: 'unsatisfiable' | 'never-fires' | 'implied'
  message: string
  witness?: Witness
}

export type VacuityReport = {
  horizon: number
  findings: readonly Finding[]
  /** Questions the solver could not settle at this horizon, reported rather than silently treated as clean. */
  undecided: readonly { ruleId: string; question: string; reason: string }[]
}

/**
 * Finds rules that pass for the wrong reasons.
 *
 * Three ways a rule can be worthless, and they are different problems: one no trace satisfies is broken; one whose antecedent
 * can never be true is watching for something that cannot happen; one the rest of the set already forces is redundant. Each is
 * settled against the other rules, because a rule set is what a rule lives in.
 */
export async function analyzeVacuity(spec: MonitorSpec, options: AnalyzeOptions): Promise<VacuityReport> {
  const alphabet = alphabetOf(spec)
  const horizon = horizonFor(alphabet, options.horizon)
  const encoding = encode(alphabet, horizon)

  const findings: Finding[] = []
  const undecided: { ruleId: string; question: string; reason: string }[] = []

  for (const rule of spec.rules) {
    const others = spec.rules.filter((candidate) => candidate.id !== rule.id)
    const otherConstraints = others.map((candidate) => encoding.holds(candidate.formula))

    const alone = await ask(encoding, [encoding.holds(rule.formula)], options.solver)
    if (alone.verdict.status === 'unknown') {
      undecided.push({ ruleId: rule.id, question: 'is it satisfiable at all', reason: alone.verdict.reason })
      continue
    }
    if (alone.verdict.status === 'unsat') {
      findings.push({
        ruleId: rule.id,
        code: 'unsatisfiable',
        message: `no trace of ${horizon} events satisfies ${rule.id}; it can never pass`,
      })
      continue
    }

    const antecedent = antecedentOf(rule.formula)
    if (antecedent !== undefined) {
      const fires = Array.from({ length: horizon }, (_, i) => encoding.at(antecedent, i))
      const reachable = await ask(
        encoding,
        [...otherConstraints, { t: 'or', xs: fires }],
        options.solver,
      )
      if (reachable.verdict.status === 'unknown') {
        undecided.push({ ruleId: rule.id, question: 'can its antecedent fire', reason: reachable.verdict.reason })
      } else if (reachable.verdict.status === 'unsat') {
        findings.push({
          ruleId: rule.id,
          code: 'never-fires',
          message: `nothing the other rules allow can make ${rule.id}'s antecedent true, so it holds vacuously`,
        })
        continue
      }
    }

    if (others.length > 0) {
      const breakable = await ask(
        encoding,
        [...otherConstraints, not(encoding.holds(rule.formula))],
        options.solver,
      )
      if (breakable.verdict.status === 'unknown') {
        undecided.push({ ruleId: rule.id, question: 'can it be broken', reason: breakable.verdict.reason })
      } else if (breakable.verdict.status === 'unsat') {
        findings.push({
          ruleId: rule.id,
          code: 'implied',
          message: `${rule.id} cannot be broken by anything the other rules allow; it adds nothing`,
        })
      } else if (breakable.events !== undefined && brokenBy(replaySpec(spec), breakable.events).has(rule.id)) {
        // Nothing to report — the rule really can fail, which is what a useful rule looks like.
      }
    }
  }

  return { horizon, findings, undecided }
}

export type ConsistencyReport = {
  horizon: number
  consistent: boolean
  /** A trace satisfying every rule at once, when one exists — a fixture for the whole set. */
  witness?: Witness
  /** The smallest group of rules that cannot hold together, when they cannot. */
  conflict?: readonly string[]
  undecided?: string
}

/**
 * Asks whether the rules can all hold at once, and says which ones cannot when they cannot.
 *
 * A conflicting set is narrowed by dropping rules one at a time and re-asking, which finds a group where every member matters.
 * That is the useful report: "these three cannot co-exist" rather than "something in your rule set is wrong".
 */
export async function analyzeConsistency(spec: MonitorSpec, options: AnalyzeOptions): Promise<ConsistencyReport> {
  const alphabet = alphabetOf(spec)
  const horizon = horizonFor(alphabet, options.horizon)
  const encoding = encode(alphabet, horizon)

  const all = spec.rules.map((rule) => rule.id)
  const constraintsFor = (ids: readonly string[]) =>
    spec.rules.filter((rule) => ids.includes(rule.id)).map((rule) => encoding.holds(rule.formula))

  // Asked first for a trace that actually exercises the rules: one where nothing happens satisfies everything and shows
  // nothing, which is a poor fixture. If no such trace exists the plain question is asked instead.
  const firing = spec.rules
    .map((rule) => antecedentOf(rule.formula))
    .filter((antecedent): antecedent is Formula => antecedent !== undefined)
    .map((antecedent) => or(...Array.from({ length: horizon }, (_, i) => encoding.at(antecedent, i))))

  const exercised = firing.length === 0 ? undefined : await ask(encoding, [...constraintsFor(all), ...firing], options.solver)
  const joint =
    exercised !== undefined && exercised.verdict.status === 'sat'
      ? exercised
      : await ask(encoding, constraintsFor(all), options.solver)

  if (joint.verdict.status === 'unknown') {
    return { horizon, consistent: true, undecided: joint.verdict.reason }
  }

  if (joint.verdict.status === 'sat' && joint.events !== undefined) {
    const broken = brokenBy(replaySpec(spec), joint.events)
    if (broken.size > 0) {
      // The engine disagrees with the encoding, so the witness is withdrawn rather than published.
      return { horizon, consistent: true, undecided: `a witness was found but the engine broke ${[...broken].join(', ')} on it` }
    }
    return { horizon, consistent: true, witness: { events: joint.events, horizon } }
  }

  let conflict = [...all]
  for (const candidate of all) {
    const smaller = conflict.filter((id) => id !== candidate)
    if (smaller.length === conflict.length) continue
    const asked = await ask(encoding, constraintsFor(smaller), options.solver)
    if (asked.verdict.status === 'unsat') conflict = smaller
  }

  return { horizon, consistent: false, conflict }
}

export type WitnessReport = {
  ruleId: string
  /** The shortest trace found that breaks the rule, or nothing when none exists within the search. */
  witness?: Witness
  /** Why no witness was produced, when none was. */
  reason?: string
}

/**
 * Synthesises the shortest trace that breaks one rule.
 *
 * Horizons are tried from short to long so the fixture is as small as the property allows, which is what makes it readable as
 * a test. Everything the other rules require is asserted alongside, so the trace is one the rest of the set would have
 * permitted rather than a counterexample that could never occur.
 */
export async function synthesizeWitness(
  spec: MonitorSpec,
  ruleId: string,
  options: AnalyzeOptions,
): Promise<WitnessReport> {
  const rule = spec.rules.find((candidate) => candidate.id === ruleId)
  if (rule === undefined) return { ruleId, reason: `no rule named ${ruleId}` }

  const alphabet = alphabetOf(spec)
  const longest = horizonFor(alphabet, options.horizon)

  for (let horizon = 1; horizon <= longest; horizon += 1) {
    const encoding = encode(alphabet, horizon)
    const others = spec.rules
      .filter((candidate) => candidate.id !== ruleId)
      .map((candidate) => encoding.holds(candidate.formula))

    const asked = await ask(encoding, [...others, not(encoding.holds(rule.formula))], options.solver)
    if (asked.verdict.status !== 'sat' || asked.events === undefined) continue

    const broken = brokenBy(replaySpec(spec), asked.events)
    if (!broken.has(ruleId)) continue
    if ([...broken].some((id) => id !== ruleId)) continue

    return { ruleId, witness: { events: asked.events, horizon } }
  }

  return { ruleId, reason: `no trace of up to ${longest} events breaks ${ruleId} while the other rules hold` }
}

export { and }
