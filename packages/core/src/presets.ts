import { describeFormula } from './describe.js'
import type { Formula } from './formula.js'
import type { FormulaInput } from './ltl.js'
import { LTL } from './ltl.js'
import { P } from './p.js'
import type { Matcher } from './matcher.js'
import { DEFAULT_WITHIN, Patterns } from './patterns.js'
import { idOf, isIdentified } from './ref.js'
import type { Identified } from './ref.js'
import type { Rule } from './rule.js'
import type { Action } from './verdict.js'

/** A tool passed as itself, named by its id, or given as any proposition form when the default event kind is not what you mean. */
export type ToolRef = string | Identified | FormulaInput

export type PresetOptions = {
  id?: string
  description?: string
  mode?: Action
}

export type RespondWithinOptions = PresetOptions & { within?: number }

type Resolved = { formula: Formula; label: string }

function resolve(value: ToolRef, byName: (name: string) => Matcher): Resolved {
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
  options: PresetOptions,
): Rule {
  const built: Rule = {
    id: options.id ?? `PRESET/${preset}/${parts.map(slug).join('-')}`,
    description: options.description ?? description,
    formula,
  }
  return options.mode === undefined ? built : { ...built, mode: options.mode }
}

/**
 * Layer 3: the property pack, named in English for authors who have never met temporal logic.
 *
 * Each preset returns a complete rule with a generated id the caller may override, and each is built by calling the Layer 2
 * pattern it expands to, so the expansions in these comments are the implementation rather than a description of it.
 * Enforcement is never switched on here: a preset carries a mode only when the caller asks for one.
 */
export const Presets = {
  /**
   * `action` may only be called once `prereq` has returned in this run.
   *
   * Layer 2: `Patterns.precedence(toolResult(prereq), toolCall(action))`
   * Layer 1: `G(toolCall(action) -> O toolResult(prereq))`
   */
  requireBefore: (action: ToolRef, prereq: ToolRef, options: PresetOptions = {}): Rule => {
    const a = resolve(action, (name) => P.toolCall(name))
    const p = resolve(prereq, (name) => P.toolResult(name))
    return rule(
      'require-before',
      [a.label],
      `${a.label} requires a prior ${p.label} in this run`,
      Patterns.precedence(p.formula, a.formula),
      options,
    )
  },

  /**
   * `action` may only be called after a human has been asked and has answered — a completed suspend and resume cycle, so the
   * approval lives in the workflow engine's own primitives rather than in a convention this library invents.
   *
   * Layer 2: `Patterns.precedence(runResume, toolCall(action))`
   * Layer 1: `G(toolCall(action) -> O runResume)`
   */
  requireHumanBefore: (action: ToolRef, options: PresetOptions = {}): Rule => {
    const a = resolve(action, (name) => P.toolCall(name))
    return rule(
      'require-human-before',
      [a.label],
      `${a.label} requires a completed human approval earlier in this run`,
      Patterns.precedence(P.runResume(), a.formula),
      options,
    )
  },

  /**
   * Once `trigger` has been called, `forbidden` must never be called again.
   *
   * Layer 2: `Patterns.absence(toolCall(forbidden), { scope: { after: toolCall(trigger) } })`
   * Layer 1: `G(O toolCall(trigger) -> !toolCall(forbidden))`
   */
  neverAfter: (trigger: ToolRef, forbidden: ToolRef, options: PresetOptions = {}): Rule => {
    const t = resolve(trigger, (name) => P.toolCall(name))
    const f = resolve(forbidden, (name) => P.toolCall(name))
    return rule(
      'never-after',
      [t.label, f.label],
      `${f.label} never runs once ${t.label} has run`,
      Patterns.absence(f.formula, { scope: { after: t.formula } }),
      options,
    )
  },

  /**
   * Every `p` is answered by a `q` within `within` events, defaulting to 20.
   *
   * Layer 2: `Patterns.response(p, q, { within })`
   * Layer 1: `G(p -> F<=k q)`
   */
  respondWithin: (p: ToolRef, q: ToolRef, options: RespondWithinOptions = {}): Rule => {
    const within = options.within ?? DEFAULT_WITHIN
    const trigger = resolve(p, (name) => P.toolCall(name))
    const response = resolve(q, (name) => P.toolResult(name))
    return rule(
      'respond-within',
      [trigger.label, response.label],
      `every ${trigger.label} is answered by ${response.label} within ${within} events`,
      Patterns.response(trigger.formula, response.formula, { within }),
      options,
    )
  },
} as const
