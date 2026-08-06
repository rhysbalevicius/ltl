import { CTL } from './ctl.js'
import { describeFormula } from './describe.js'
import type { Formula } from './formula.js'
import { LTL } from './ltl.js'
import type { FormulaInput } from './ltl.js'
import type { Matcher } from './matcher.js'
import { P } from './p.js'
import { idOf, isIdentified } from './ref.js'
import type { Identified } from './ref.js'
import type { Rule } from './rule.js'

/** A step passed as itself, named by its id, or given as any proposition form when `stepStart` is not what you mean. */
export type StepRef = string | Identified | FormulaInput

export type ReachabilityOptions = {
  id?: string
  description?: string
}

type Resolved = { formula: Formula; label: string }

function resolve(value: StepRef, byName: (name: string) => Matcher): Resolved {
  // A tool or step carries its own id; a proposition carries a `kind` and never an `id`, so the two cannot be confused.
  if (typeof value === 'string' || isIdentified(value)) {
    const name = idOf(value)
    return { formula: LTL.atom(byName(name)), label: name }
  }
  const formula = LTL.atom(value)
  return { formula, label: describeFormula(formula) }
}

function slug(label: string): string {
  return label.replace(/[^A-Za-z0-9_.]+/g, '-').replace(/^-+|-+$/g, '')
}

function rule(
  preset: string,
  parts: readonly string[],
  description: string,
  formula: Formula,
  options: ReachabilityOptions,
): Rule {
  return {
    id: options.id ?? `PRESET/${preset}/${parts.map(slug).join('-')}`,
    description: options.description ?? description,
    formula,
  }
}

/**
 * Reachability presets — branching-time properties in the English register, checkable only against the workflow graph.
 *
 * Each returns a complete rule with a generated id the caller may override. These rules never run in a monitor: a monitor
 * sees one future, and reachability is a claim about all of them. `ltl analyze verify` evaluates them; `createMonitor`
 * rejects them with a pointer there. No enforcement mode applies for the same reason.
 */
export const Reachability = {
  /**
   * `step` remains reachable from every reachable state — possibility is never lost, whatever path the run takes.
   *
   * Layer 1: `CTL.AG(CTL.EF(P.stepStart(step)))`, printed `AG EF stepStart(step)`
   */
  alwaysReachable: (step: StepRef, options: ReachabilityOptions = {}): Rule => {
    const goal = resolve(step, (name) => P.stepStart(name))
    return rule(
      'always-reachable',
      [goal.label],
      `${goal.label} stays reachable from every reachable state`,
      CTL.AG(CTL.EF(goal.formula)),
      options,
    )
  },

  /**
   * Once `trigger` is reached, `goal` is still reachable — taking the trigger never forecloses the goal.
   *
   * Layer 1: `CTL.AG(LTL.implies(P.stepStart(trigger), CTL.EF(P.stepStart(goal))))`, printed `AG(stepStart(trigger) -> EF stepStart(goal))`
   */
  neverForeclosed: (trigger: StepRef, goal: StepRef, options: ReachabilityOptions = {}): Rule => {
    const from = resolve(trigger, (name) => P.stepStart(name))
    const to = resolve(goal, (name) => P.stepStart(name))
    return rule(
      'never-foreclosed',
      [from.label, to.label],
      `reaching ${from.label} never forecloses ${to.label}`,
      CTL.AG(LTL.implies(from.formula, CTL.EF(to.formula))),
      options,
    )
  },
} as const
