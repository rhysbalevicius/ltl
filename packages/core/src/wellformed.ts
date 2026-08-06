import type { ValidationIssue, ValidationReport, ValidationWarning } from './errors.js'
import type { Formula, FormulaKind } from './formula.js'
import { validateMatcher } from './matcher.js'
import type { Rule } from './rule.js'

export const FORMULA_KINDS: readonly FormulaKind[] = [
  'atom',
  'not',
  'and',
  'or',
  'implies',
  'always',
  'prev',
  'once',
  'historically',
  'since',
  'next',
  'eventually',
  'quantified',
]

export const CTL_UNARY_OPS = ['AX', 'EX', 'AF', 'EF', 'AG', 'EG'] as const
export const CTL_BINARY_OPS = ['AU', 'EU'] as const

export const BOOLEAN_KINDS: ReadonlySet<FormulaKind> = new Set<FormulaKind>([
  'not',
  'and',
  'or',
  'implies',
])

export const PAST_KINDS: ReadonlySet<FormulaKind> = new Set<FormulaKind>([
  'prev',
  'once',
  'historically',
  'since',
])

export const FUTURE_KINDS: ReadonlySet<FormulaKind> = new Set<FormulaKind>(['next', 'eventually'])

/** Bound above which obligation state stops being free; a lint, never a rejection. */
export const EXTREME_BOUND_THRESHOLD = 10_000

export const UNBOUNDED_LIVENESS_MESSAGE =
  "`eventually` requires a bound — write LTL.eventually(f, { within: k }). Unbounded liveness has no finite-prefix verdict and is rejected at construction; it arrives in v1.1 via formula progression"

export const NESTED_ALWAYS_MESSAGE =
  '`always` may only appear at the root of a rule formula — wrap the whole property rather than a part of it, since a nested `always` could never settle before the run ends'

export const QUANTIFIER_MESSAGE =
  "path quantifiers require a model of possible behaviors — run 'ltl analyze verify' against the workflow instead"

export function futureOperatorMessage(outer: FormulaKind, inner: FormulaKind): string {
  return `\`${outer}\` may not contain the future operator \`${inner}\` — future operators may appear only under the boolean connectives not, and, or, and implies`
}

export function quantifierUnderTemporalMessage(outer: FormulaKind): string {
  return `\`${outer}\` may not contain a path quantifier — quantified subformulas are state formulas over the workflow graph and may appear only under the boolean connectives not, and, or, and implies`
}

/** Direct children of a formula node, paired with the path segment that reaches them. */
export function children(formula: Formula): readonly (readonly [string, Formula])[] {
  switch (formula.kind) {
    case 'atom':
      return []
    case 'not':
    case 'always':
    case 'prev':
    case 'once':
    case 'historically':
    case 'next':
    case 'eventually':
      return [['operand', formula.operand]]
    case 'and':
    case 'or':
      return formula.operands.map((operand, index) => [`operands[${index}]`, operand] as const)
    case 'implies':
      return [
        ['antecedent', formula.antecedent],
        ['consequent', formula.consequent],
      ]
    case 'since':
      return [
        ['left', formula.left],
        ['right', formula.right],
      ]
    case 'quantified':
      return 'sub' in formula
        ? [['sub', formula.sub]]
        : [
            ['left', formula.left],
            ['right', formula.right],
          ]
  }
}

export function subformulas(formula: Formula): readonly Formula[] {
  const collected: Formula[] = [formula]
  for (const [, child] of children(formula)) collected.push(...subformulas(child))
  return collected
}

/** True when the subtree contains no `next`, `eventually`, or path quantifier, so the past recurrence alone can fold it. */
export function isPastDefinite(formula: Formula): boolean {
  return !subformulas(formula).some((node) => FUTURE_KINDS.has(node.kind) || node.kind === 'quantified')
}

export function firstFutureKind(formula: Formula): FormulaKind | undefined {
  return subformulas(formula).find((node) => FUTURE_KINDS.has(node.kind))?.kind
}

export function containsAlways(formula: Formula): boolean {
  return subformulas(formula).some((node) => node.kind === 'always')
}

/** True when the subtree contains any CTL path quantifier — the fragment the monitor refuses and analyze evaluates. */
export function containsQuantifier(formula: Formula): boolean {
  return subformulas(formula).some((node) => node.kind === 'quantified')
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateBound(value: unknown, path: string, issues: ValidationIssue[], warnings: ValidationWarning[]): void {
  if (value === undefined) {
    issues.push({ path, message: UNBOUNDED_LIVENESS_MESSAGE })
    return
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    issues.push({ path, message: '`within` must be a positive integer number of events' })
    return
  }
  if (value > EXTREME_BOUND_THRESHOLD) {
    warnings.push({
      path,
      code: 'extreme-bound',
      message: `a bound of ${value} keeps up to ${value} obligations open per rule; obligation state is O(k), so consider a tighter window`,
    })
  }
}

/**
 * Structural well-formedness for a formula subtree.
 *
 * Beyond rejecting unbounded liveness, two restrictions fall out of the bounded-state guarantee: `always` is a root-only
 * operator, and future operators may sit only under boolean connectives.
 */
export function validateFormula(value: unknown, path = 'formula', isRoot = true): ValidationReport {
  const issues: ValidationIssue[] = []
  const warnings: ValidationWarning[] = []

  if (!isPlainObject(value)) {
    return { issues: [{ path, message: 'expected a formula node' }], warnings }
  }

  const kind = value['kind']
  if (typeof kind !== 'string' || !(FORMULA_KINDS as readonly string[]).includes(kind)) {
    return {
      issues: [
        {
          path: `${path}.kind`,
          message: `unknown operator ${JSON.stringify(kind)}; expected one of ${FORMULA_KINDS.join(', ')}`,
        },
      ],
      warnings,
    }
  }

  const formula = value as Formula

  // A monitor observes exactly one future — the one that happened — so branching-time operators have nothing to quantify
  // over at run time. The whole rule is refused with one precise message; the analyze path is where these formulas live.
  if (formula.kind === 'quantified') {
    return { issues: [{ path, message: QUANTIFIER_MESSAGE }], warnings }
  }

  if (formula.kind === 'atom') {
    const prop = (value as { prop?: unknown }).prop
    if (!isPlainObject(prop) || typeof prop['name'] !== 'string' || typeof prop['predicate'] !== 'function') {
      issues.push({ path: `${path}.prop`, message: 'expected a compiled proposition with a name and a predicate' })
    }
    const matcher = (value as { matcher?: unknown }).matcher
    if (matcher !== undefined) {
      const report = validateMatcher(matcher, `${path}.matcher`)
      issues.push(...report.issues)
      warnings.push(...report.warnings)
    }
    return { issues, warnings }
  }

  if (formula.kind === 'and' || formula.kind === 'or') {
    if (!Array.isArray(formula.operands)) {
      return { issues: [{ path: `${path}.operands`, message: 'expected an array of formulas' }], warnings }
    }
    if (formula.operands.length === 0) {
      issues.push({ path: `${path}.operands`, message: `\`${formula.kind}\` requires at least one operand` })
    }
  }

  if (formula.kind === 'eventually') {
    validateBound((value as { within?: unknown }).within, `${path}.within`, issues, warnings)
  }

  if (formula.kind === 'always' && !isRoot) {
    issues.push({ path, message: NESTED_ALWAYS_MESSAGE })
  }

  const childEntries = children(formula)
  const childIsRoot = formula.kind === 'always'

  for (const [segment, child] of childEntries) {
    const childPath = `${path}.${segment}`
    const report = validateFormula(child, childPath, childIsRoot)
    issues.push(...report.issues)
    warnings.push(...report.warnings)

    if (report.issues.length > 0) continue

    if (PAST_KINDS.has(formula.kind) || FUTURE_KINDS.has(formula.kind)) {
      const inner = firstFutureKind(child)
      if (inner !== undefined) {
        issues.push({ path: childPath, message: futureOperatorMessage(formula.kind, inner) })
      }
    }
  }

  return { issues, warnings }
}

/**
 * Whole-rule-set validation: rule metadata, formula structure, and matcher shape in one pass.
 *
 * Issues reject the rule set outright; warnings are lints that must never block construction or fail a build.
 */
export function validateRules(rules: readonly Rule[], path = 'rules'): ValidationReport {
  const issues: ValidationIssue[] = []
  const warnings: ValidationWarning[] = []
  const seen = new Set<string>()

  rules.forEach((rule, index) => {
    const rulePath = `${path}[${index}]`

    if (typeof rule.id !== 'string' || rule.id === '') {
      issues.push({ path: `${rulePath}.id`, message: 'every rule needs a stable, non-empty id' })
    } else if (seen.has(rule.id)) {
      issues.push({ path: `${rulePath}.id`, message: `duplicate rule id '${rule.id}'` })
    } else {
      seen.add(rule.id)
    }

    if (typeof rule.description !== 'string' || rule.description === '') {
      issues.push({ path: `${rulePath}.description`, message: 'every rule needs a human description' })
    }

    const report = validateFormula(rule.formula, `${rulePath}.formula`)
    issues.push(...report.issues)
    warnings.push(...report.warnings)
  })

  return { issues, warnings }
}

/** Lints a rule set without constructing anything, for surfaces that report warnings but must not fail on them. */
export function lintRules(rules: readonly Rule[]): readonly ValidationWarning[] {
  return validateRules(rules).warnings
}
