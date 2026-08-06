import Ajv2020 from 'ajv/dist/2020'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  createMonitor,
  CTL,
  describeFormula,
  formulaSchema,
  formulaToJSON,
  fullFormulaSchema,
  graphFromDescription,
  LTL,
  P,
  parseFormula,
  QUANTIFIER_MESSAGE,
  Reachability,
  renderFormula,
} from '../src/index.js'
import type { Formula, FormulaJson, Rule } from '../src/index.js'

const p = P.stepStart('escalate')
const q = P.stepStart('resolve')

const ruleOf = (formula: Formula): Rule => ({ id: 'CTL-01', description: 'a quantified rule', formula })

describe('the monitor refuses the branching-time fragment', () => {
  it('rejects a quantified rule with the exact analyze pointer', () => {
    expect(() => createMonitor({ rules: [ruleOf(CTL.AG(CTL.EF(q)))] })).toThrow(QUANTIFIER_MESSAGE)
    expect(QUANTIFIER_MESSAGE).toBe(
      "path quantifiers require a model of possible behaviors — run 'ltl analyze verify' against the workflow instead",
    )
  })

  it('rejects a quantifier wherever it hides in the formula', () => {
    expect(() => createMonitor({ rules: [ruleOf(LTL.implies(p, CTL.EF(q)))] })).toThrow(QUANTIFIER_MESSAGE)
    expect(() => createMonitor({ rules: [ruleOf(LTL.not(CTL.EX(q)))] })).toThrow(QUANTIFIER_MESSAGE)
    expect(() => createMonitor({ rules: [ruleOf(CTL.AU(p, q))] })).toThrow(QUANTIFIER_MESSAGE)
  })

  it('keeps quantifiers out of the linear temporal operators at construction', () => {
    expect(() => LTL.once(CTL.EF(q))).toThrow(/may not contain a path quantifier/)
    expect(() => LTL.eventually(CTL.EF(q), { within: 3 })).toThrow(/may not contain a path quantifier/)
    expect(() => LTL.since(CTL.EF(q), p)).toThrow(/may not contain a path quantifier/)
  })

  it('keeps always root-only under quantifiers too', () => {
    expect(() => CTL.AG(LTL.always(p))).toThrow(/root of a rule formula/)
  })
})

describe('fullFormulaSchema is a superset of the monitorable schema', () => {
  const ajv = new Ajv2020({ strict: true, allErrors: true })
  const monitorable = ajv.compile(formulaSchema)
  const full = ajv.compile(fullFormulaSchema)

  const atomJson: fc.Arbitrary<FormulaJson> = fc
    .record({
      kind: fc.constantFrom('tool.call', 'step.start', 'tool.result'),
      name: fc.constantFrom('a', 'b', 'transfer'),
    })
    .map(({ kind, name }) => ({ kind: 'atom', matcher: { kind, name } }) as FormulaJson)

  const monitorableJson: fc.Arbitrary<FormulaJson> = fc.letrec<{ formula: FormulaJson }>((tie) => ({
    formula: fc.oneof(
      { maxDepth: 4, withCrossShrink: true },
      atomJson,
      fc.record({ kind: fc.constant('not' as const), operand: tie('formula') }),
      fc.record({ kind: fc.constant('once' as const), operand: tie('formula') }),
      fc.record({ kind: fc.constant('prev' as const), operand: tie('formula') }),
      fc.record({
        kind: fc.constant('and' as const),
        operands: fc.array(tie('formula'), { minLength: 1, maxLength: 3 }),
      }),
      fc.record({
        kind: fc.constant('implies' as const),
        antecedent: tie('formula'),
        consequent: tie('formula'),
      }),
      fc.record({
        kind: fc.constant('eventually' as const),
        operand: tie('formula'),
        within: fc.integer({ min: 1, max: 50 }),
      }),
    ) as fc.Arbitrary<FormulaJson>,
  })).formula

  it('accepts every document the monitorable schema accepts', () => {
    fc.assert(
      fc.property(monitorableJson, (document) => {
        expect(monitorable(document)).toBe(true)
        expect(full(document)).toBe(true)
      }),
      { numRuns: 300 },
    )
  })

  it('accepts quantified documents that the monitorable schema rejects', () => {
    const quantified = formulaToJSON(CTL.AG(LTL.implies(p, CTL.EF(q))))
    expect(full(quantified)).toBe(true)
    expect(monitorable(quantified)).toBe(false)

    const until = formulaToJSON(CTL.AU(p, q))
    expect(full(until)).toBe(true)
    expect(monitorable(until)).toBe(false)
  })

  it('rejects an unknown quantifier and a malformed quantified node under the full schema too', () => {
    const atom = { kind: 'atom', matcher: { kind: 'step.start', name: 'x' } }
    expect(full({ kind: 'quantified', op: 'GA', sub: atom })).toBe(false)
    expect(full({ kind: 'quantified', op: 'AG' })).toBe(false)
    expect(full({ kind: 'quantified', op: 'AU', sub: atom })).toBe(false)
  })
})

describe('quantified formulas round-trip through the wire form', () => {
  it('serializes and reparses to the identical document', () => {
    for (const formula of [
      CTL.AG(LTL.implies(p, CTL.EF(q))),
      CTL.AU(p, q),
      CTL.EU(LTL.not(p), CTL.EX(q)),
      Reachability.alwaysReachable('notify').formula,
    ]) {
      const json = formulaToJSON(formula)
      const reparsed = parseFormula(JSON.parse(JSON.stringify(json)))
      expect(formulaToJSON(reparsed)).toEqual(json)
    }
  })
})

describe('printing quantified forms', () => {
  it('renders the golden shapes exactly', () => {
    const bareP = P.custom('p', () => true)
    const bareQ = P.custom('q', () => true)
    expect(describeFormula(CTL.AG(LTL.implies(bareP, CTL.EF(bareQ))))).toBe('AG(p -> EF q)')
    expect(describeFormula(CTL.AU(bareP, bareQ))).toBe('A[p U q]')
    expect(describeFormula(CTL.EU(bareP, bareQ))).toBe('E[p U q]')
  })

  it('renders both Reachability presets exactly as their doc comments show', () => {
    expect(describeFormula(Reachability.alwaysReachable('notify').formula)).toBe('AG EF stepStart(notify)')
    expect(describeFormula(Reachability.neverForeclosed('escalate', 'transfer').formula)).toBe(
      'AG(stepStart(escalate) -> EF stepStart(transfer))',
    )
  })

  it('extends printer spans to quantified nodes, addressable by path', () => {
    const rendered = renderFormula(CTL.AG(LTL.implies(p, CTL.EF(q))))
    const paths = new Map(rendered.spans.map((span) => [span.path, span]))

    const root = paths.get('formula')
    expect(root?.kind).toBe('quantified')
    expect(root?.text).toBe(rendered.text)

    const inner = paths.get('formula.sub.consequent')
    expect(inner?.kind).toBe('quantified')
    expect(rendered.text.slice(inner?.start ?? 0, inner?.end ?? 0)).toBe(inner?.text)
    expect(inner?.text).toBe('EF stepStart(resolve)')
  })
})

describe('graphFromDescription', () => {
  const nodes = [
    { id: 'n0', kind: 'step', stepId: 'intake' },
    { id: 'n1', kind: 'step', stepId: 'riskCheck' },
    { id: 'n2', kind: 'fork' },
    { id: 'n3', kind: 'step', stepId: 'transfer' },
    { id: 'n4', kind: 'step', stepId: 'escalate' },
    { id: 'n5', kind: 'join' },
    { id: 'n6', kind: 'step', stepId: 'notify' },
  ] as const

  const edges = [
    { from: 'n0', to: 'n1' },
    { from: 'n1', to: 'n2' },
    { from: 'n2', to: 'n3' },
    { from: 'n2', to: 'n4' },
    { from: 'n3', to: 'n5' },
    { from: 'n4', to: 'n5' },
    { from: 'n5', to: 'n6' },
  ]

  it('constructs the worked example, adding the terminal self-loop and naming the convention', () => {
    const graph = graphFromDescription({ initial: 'n0', nodes: [...nodes], edges })

    expect(graph.initial).toBe('n0')
    expect(graph.nodes).toHaveLength(7)
    expect(graph.edges).toHaveLength(8)
    expect(graph.edges.at(-1)).toEqual({ from: 'n6', to: 'n6' })
    expect(graph.conventions).toEqual(['terminal-self-loop'])
  })

  it('does not double a self-loop the description already declares', () => {
    const graph = graphFromDescription({
      initial: 'a',
      nodes: [{ id: 'a', kind: 'step', stepId: 'only' }],
      edges: [{ from: 'a', to: 'a' }],
    })
    expect(graph.edges).toEqual([{ from: 'a', to: 'a' }])
  })

  it('rejects unknown edge endpoints, duplicate ids, and an initial that names no node — each precisely', () => {
    expect(() =>
      graphFromDescription({ initial: 'n0', nodes: [...nodes], edges: [{ from: 'n0', to: 'ghost' }] }),
    ).toThrow(/edge names unknown node 'ghost'/)

    expect(() =>
      graphFromDescription({
        initial: 'n0',
        nodes: [...nodes, { id: 'n0', kind: 'fork' }],
        edges,
      }),
    ).toThrow(/duplicate node id 'n0'/)

    expect(() => graphFromDescription({ initial: 'missing', nodes: [...nodes], edges })).toThrow(
      /initial names no node: 'missing'/,
    )
  })
})

describe('Reachability presets', () => {
  it('produce complete rules with generated, overridable ids', () => {
    const always = Reachability.alwaysReachable('notify')
    expect(always.id).toBe('PRESET/always-reachable/notify')
    expect(always.description).toContain('notify')
    expect(always.mode).toBeUndefined()

    const foreclosed = Reachability.neverForeclosed('escalate', 'transfer', { id: 'R2' })
    expect(foreclosed.id).toBe('R2')
    expect(describeFormula(foreclosed.formula)).toBe('AG(stepStart(escalate) -> EF stepStart(transfer))')
  })
})
