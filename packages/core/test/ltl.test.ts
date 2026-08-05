import { describe, expect, it } from 'vitest'
import {
  containsAlways,
  isPastDefinite,
  LTL,
  P,
  subformulas,
  validateFormula,
  ValidationError,
} from '../src/index.js'
import type { Formula } from '../src/index.js'

const transfer = P.toolCall('transferFunds')
const approve = P.toolResult('approve')

function issuesOf(build: () => unknown): { path: string; message: string }[] {
  try {
    build()
    expect.unreachable('expected construction to be rejected')
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError)
    return [...(error as ValidationError).issues]
  }
}

describe('operand lifting', () => {
  it('accepts matchers, props, and formulas in operand position', () => {
    const fromMatcher = LTL.atom(transfer)
    expect(fromMatcher).toEqual({
      kind: 'atom',
      prop: expect.objectContaining({ name: 'toolCall(transferFunds)' }),
      matcher: transfer,
    })

    const fromProp = LTL.atom(P.custom('bigTransfer', () => true))
    expect(fromProp.kind).toBe('atom')
    expect((fromProp as { matcher?: unknown }).matcher).toBeUndefined()

    expect(LTL.atom(fromMatcher)).toBe(fromMatcher)
  })

  it('reads a matcher whose event kind is spelled like an operator as a matcher', () => {
    // A matcher's kind is an open string so a rule set from a newer adapter still loads; nothing stops a future event kind
    // from colliding with an operator name, and reading it as an operator would match a different event entirely.
    const collides = { kind: 'once', name: 'reindex' }

    expect(LTL.atom(collides)).toEqual({
      kind: 'atom',
      prop: expect.objectContaining({ name: 'once(reindex)' }),
      matcher: collides,
    })

    const nested = LTL.always(LTL.not(collides))
    const inner = (nested as { operand: { operand: Formula } }).operand.operand
    expect(inner.kind).toBe('atom')
    expect(inner.kind === 'atom' && inner.matcher).toEqual(collides)
  })

  it('leaves an operator node with no operand alone, so a typo is not silently rewritten', () => {
    // `{ kind: 'once' }` could be either; with nothing to tell them apart it stays what it has always been.
    expect(LTL.atom({ kind: 'once' } as unknown as Formula)).toEqual({ kind: 'once' })
  })

  it('carries the matcher alongside the compiled prop so the AST stays serializable', () => {
    const formula = LTL.always(LTL.implies(transfer, LTL.once(approve)))
    const atoms = subformulas(formula).filter((node) => node.kind === 'atom')
    expect(atoms).toHaveLength(2)
    for (const node of atoms) {
      expect(node.kind === 'atom' && node.matcher).toBeDefined()
    }
  })
})

describe('combinator construction', () => {
  it('builds the reference approval rule the way the consumer API writes it', () => {
    const formula = LTL.always(LTL.implies(transfer, LTL.once(approve)))
    expect(formula.kind).toBe('always')
    expect(formula.operand.kind).toBe('implies')
    expect(subformulas(formula).map((node) => node.kind)).toEqual([
      'always',
      'implies',
      'atom',
      'once',
      'atom',
    ])
  })

  it('builds every operator in the Layer 1 vocabulary', () => {
    const built: readonly Formula[] = [
      LTL.not(transfer),
      LTL.and(transfer, approve),
      LTL.or(transfer, approve),
      LTL.implies(transfer, approve),
      LTL.always(transfer),
      LTL.prev(transfer),
      LTL.once(transfer),
      LTL.historically(transfer),
      LTL.since(transfer, approve),
      LTL.next(transfer),
      LTL.eventually(transfer, { within: 20 }),
    ]
    expect(built.map((node) => node.kind)).toEqual([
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
    ])
  })

  it('classifies subtrees as past-definite or not', () => {
    expect(isPastDefinite(LTL.always(LTL.implies(transfer, LTL.once(approve))))).toBe(true)
    expect(isPastDefinite(LTL.eventually(approve, { within: 5 }))).toBe(false)
    expect(containsAlways(LTL.always(transfer))).toBe(true)
    expect(containsAlways(LTL.once(transfer))).toBe(false)
  })
})

describe('unbounded liveness is rejected at construction', () => {
  it('demands a bound and names the fix', () => {
    const issues = issuesOf(() => (LTL.eventually as (f: unknown) => unknown)(approve))
    expect(issues).toHaveLength(1)
    expect(issues[0]?.path).toBe('within')
    expect(issues[0]?.message).toContain('LTL.eventually(f, { within: k })')
    expect(issues[0]?.message).toContain('v1.1')
  })

  it('rejects a missing, zero, negative, or fractional bound', () => {
    for (const options of [{}, { within: 0 }, { within: -1 }, { within: 1.5 }, { within: '20' }]) {
      expect(() => LTL.eventually(approve, options as { within: number })).toThrow(ValidationError)
    }
    expect(() => LTL.eventually(approve, { within: 1 })).not.toThrow()
  })

  it('rejects the same shape when validating a formula that arrived as data', () => {
    const asData = { kind: 'eventually', operand: LTL.atom(approve) }
    const report = validateFormula(asData)
    expect(report.issues).toHaveLength(1)
    expect(report.issues[0]?.path).toBe('formula.within')
    expect(report.issues[0]?.message).toContain('within')
  })

  it('warns rather than rejects on an extreme bound', () => {
    const report = validateFormula(LTL.eventually(approve, { within: 10_001 }))
    expect(report.issues).toEqual([])
    expect(report.warnings).toEqual([
      {
        path: 'formula.within',
        code: 'extreme-bound',
        message:
          'a bound of 10001 keeps up to 10001 obligations open per rule; obligation state is O(k), so consider a tighter window',
      },
    ])
    expect(validateFormula(LTL.eventually(approve, { within: 10_000 })).warnings).toEqual([])
  })
})

describe('always is root-only', () => {
  it('allows the root and an immediately nested repeat', () => {
    expect(() => LTL.always(LTL.always(transfer))).not.toThrow()
    expect(validateFormula(LTL.always(LTL.implies(transfer, LTL.once(approve)))).issues).toEqual([])
  })

  it('rejects it under every other operator', () => {
    const inner = LTL.always(transfer)
    const builders: readonly [string, () => unknown][] = [
      ['not', () => LTL.not(inner)],
      ['and', () => LTL.and(transfer, inner)],
      ['or', () => LTL.or(inner, transfer)],
      ['implies', () => LTL.implies(transfer, inner)],
      ['once', () => LTL.once(inner)],
      ['since', () => LTL.since(inner, approve)],
      ['eventually', () => LTL.eventually(inner, { within: 3 })],
    ]
    for (const [label, build] of builders) {
      const issues = issuesOf(build)
      expect(issues[0]?.message, label).toContain('may only appear at the root')
    }
  })

  it('rejects it when the formula arrives as data', () => {
    const report = validateFormula(LTL.not(LTL.atom(transfer)) as Formula)
    expect(report.issues).toEqual([])

    const nested = { kind: 'not', operand: { kind: 'always', operand: LTL.atom(transfer) } }
    const nestedReport = validateFormula(nested)
    expect(nestedReport.issues).toHaveLength(1)
    expect(nestedReport.issues[0]?.path).toBe('formula.operand')
    expect(nestedReport.issues[0]?.message).toContain('may only appear at the root')
  })
})

describe('future operators sit only under boolean connectives', () => {
  const bounded = LTL.eventually(approve, { within: 5 })

  it('rejects a future operator inside a past operator', () => {
    const builders: readonly [string, () => unknown][] = [
      ['prev', () => LTL.prev(bounded)],
      ['once', () => LTL.once(bounded)],
      ['historically', () => LTL.historically(bounded)],
      ['since left', () => LTL.since(bounded, approve)],
      ['since right', () => LTL.since(transfer, bounded)],
    ]
    for (const [label, build] of builders) {
      const issues = issuesOf(build)
      expect(issues[0]?.message, label).toContain('may not contain the future operator `eventually`')
    }
  })

  it('rejects a future operator inside another future operator', () => {
    expect(issuesOf(() => LTL.eventually(bounded, { within: 2 }))[0]?.message).toContain(
      'may not contain the future operator',
    )
    expect(issuesOf(() => LTL.next(bounded))[0]?.message).toContain('may not contain the future operator')
  })

  it('allows a past operator inside a future operator and boolean nesting either way', () => {
    expect(() => LTL.eventually(LTL.once(approve), { within: 5 })).not.toThrow()
    expect(() => LTL.next(LTL.historically(approve))).not.toThrow()
    expect(() => LTL.always(LTL.implies(transfer, LTL.not(bounded)))).not.toThrow()
    expect(() => LTL.and(LTL.once(approve), bounded)).not.toThrow()
  })
})

describe('structural validation of formulas arriving as data', () => {
  it('rejects an unknown operator', () => {
    const report = validateFormula({ kind: 'until', left: LTL.atom(transfer), right: LTL.atom(approve) })
    expect(report.issues).toHaveLength(1)
    expect(report.issues[0]?.path).toBe('formula.kind')
    expect(report.issues[0]?.message).toContain('unknown operator "until"')
  })

  it('rejects an empty conjunction and a malformed atom', () => {
    expect(validateFormula({ kind: 'and', operands: [] }).issues[0]?.path).toBe('formula.operands')
    expect(validateFormula({ kind: 'atom', prop: { name: 'x' } }).issues[0]?.path).toBe('formula.prop')
    expect(() => LTL.and()).toThrow(ValidationError)
    expect(() => LTL.or()).toThrow(ValidationError)
  })

  it('reports the path of a nested problem', () => {
    const report = validateFormula({
      kind: 'always',
      operand: {
        kind: 'implies',
        antecedent: LTL.atom(transfer),
        consequent: { kind: 'eventually', operand: LTL.atom(approve), within: 0 },
      },
    })
    expect(report.issues).toHaveLength(1)
    expect(report.issues[0]?.path).toBe('formula.operand.consequent.within')
  })

  it('validates the matcher carried by an atom', () => {
    const report = validateFormula({
      kind: 'atom',
      prop: { name: 'x', predicate: () => true },
      matcher: { kind: 'tool.call', payload: { amount: { op: 'gt', value: 'lots' } } },
    })
    expect(report.issues[0]?.path).toBe('formula.matcher.payload.amount.value')
  })
})
