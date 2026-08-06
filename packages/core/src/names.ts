import type { Check } from './check.js'
import type { ValidationWarning } from './errors.js'
import type { Formula } from './formula.js'
import type { Rule } from './rule.js'
import { subformulas } from './wellformed.js'

/**
 * A set of things that exist, in whichever form the caller already has.
 *
 * A list of ids, a list of the things themselves, a mix of the two, or the record a guard was handed. The record is worth
 * accepting rather than making every caller write `Object.values`: it is the shape `guardTools` and a workflow's `steps`
 * both come in, and it carries a name for an entry that has no id of its own — which is exactly what the guard does when
 * it reads `tool.id ?? key`. Reading it any other way would let the lint disagree with the thing it is checking.
 */
export type NameSource =
  | Iterable<string | { readonly id?: string }>
  | Readonly<Record<string, { readonly id?: string } | undefined>>

/**
 * What actually exists for a rule set to be about.
 *
 * Each dimension is optional and only what is supplied is checked, because a caller usually has one of them in hand: a tool
 * guard knows its tools and nothing about steps, and flagging every step a rule mentions as unknown would make the lint
 * useless in exactly the place it is easiest to run.
 */
export type Available = {
  tools?: NameSource
  steps?: NameSource
}

/** Every name a source provides, read the way the guard reads it. */
function namesOf(source: NameSource | undefined): ReadonlySet<string> | undefined {
  if (source === undefined) return undefined
  if (typeof source === 'object' && Symbol.iterator in source) {
    // A list entry with no id of its own has no name to contribute — a list, unlike a record, has no key to fall back to.
    const names = [...(source as Iterable<string | { readonly id?: string }>)]
      .map((entry) => (typeof entry === 'string' ? entry : entry?.id))
      .filter((name): name is string => name !== undefined)
    return new Set(names)
  }
  const entries = Object.entries(source as Record<string, { readonly id?: string } | undefined>)
  return new Set(entries.map(([key, value]) => value?.id ?? key))
}

/** The parts of a spec this reads, spelled structurally so a `MonitorSpec` satisfies it without being imported. */
export type NamedSubjects = {
  rules: readonly Rule[]
  checks?: readonly Check[]
}

const TOOL_KINDS = new Set(['tool.call', 'tool.result'])
const STEP_KINDS = new Set(['step.start', 'step.finish'])

/** Edit distance, capped: past a couple of edits two names are different names rather than a typo. */
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 99
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    }
    previous = row
  }
  return previous[b.length] ?? 99
}

/** The name a reader most likely meant, when one is close enough to be worth naming. */
function nearest(name: string, known: ReadonlySet<string>): string | undefined {
  let best: string | undefined
  let bestAt = 3
  for (const candidate of known) {
    const at = distance(name.toLowerCase(), candidate.toLowerCase())
    if (at < bestAt) {
      best = candidate
      bestAt = at
    }
  }
  return best
}

function warn(path: string, kind: 'tool' | 'step', name: string, known: ReadonlySet<string>): ValidationWarning {
  const suggestion = nearest(name, known)
  return {
    path,
    code: kind === 'tool' ? 'unknown-tool' : 'unknown-step',
    message:
      `no ${kind} called '${name}' is available, so this rule can never fire` +
      (suggestion === undefined ? '' : ` — did you mean '${suggestion}'?`),
  }
}

/** Every matcher a formula reaches, with the path to it, so a warning can name the clause rather than the rule. */
function matchersOf(formula: Formula, path: string): readonly { path: string; kind: string; name: string }[] {
  const found: { path: string; kind: string; name: string }[] = []
  for (const node of subformulas(formula)) {
    // A custom predicate is code rather than data: it carries no matcher and there is nothing here to check it against.
    if (node.kind !== 'atom' || node.matcher === undefined) continue
    const { kind, name } = node.matcher
    // An unnamed matcher is about every event of its kind, which is a rule that cannot go stale.
    if (typeof name !== 'string' || name === '') continue
    found.push({ path, kind, name })
  }
  return found
}

/**
 * Whether every tool and step a rule set names actually exists.
 *
 * This is the drift the type system cannot reach. Naming a tool by [the tool itself](#) makes a rename a compile error, but a
 * rule set loaded from JSON has only names, and tools built per run by a factory have no symbol to point at — and in both
 * cases a renamed tool leaves a rule matching something nothing emits. Such a rule does not fail. It goes quietly satisfied
 * forever, which reads exactly like a rule that is working.
 *
 * A warning, never an error, for the same reason the other lints are: a rule about a tool that is deliberately not guarded in
 * this run is a legitimate thing to have, and a check that refused it would be wrong more often than it was right.
 */
export function lintNames(spec: NamedSubjects, available: Available): readonly ValidationWarning[] {
  const tools = namesOf(available.tools)
  const steps = namesOf(available.steps)
  if (tools === undefined && steps === undefined) return []

  const warnings: ValidationWarning[] = []

  spec.rules.forEach((rule, index) => {
    for (const { path, kind, name } of matchersOf(rule.formula, `rules[${index}].formula`)) {
      if (tools !== undefined && TOOL_KINDS.has(kind) && !tools.has(name)) warnings.push(warn(path, 'tool', name, tools))
      if (steps !== undefined && STEP_KINDS.has(kind) && !steps.has(name)) warnings.push(warn(path, 'step', name, steps))
    }
  })

  ;(spec.checks ?? []).forEach((check, index) => {
    const name = check.tool
    if (name === undefined || tools === undefined || tools.has(name)) return
    warnings.push(warn(`checks[${index}].tool`, 'tool', name, tools))
  })

  return warnings
}
