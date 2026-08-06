import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  CTL,
  graphFromDescription,
  LTL,
  P,
  Reachability,
} from '@rhysbalevicius/ltl-core'
import type { Formula, GraphEdge, GraphNode, Rule, WorkflowGraph } from '@rhysbalevicius/ltl-core'
import {
  checkCtl,
  containsExistential,
  CUSTOM_PREDICATE_MESSAGE,
  labelGraph,
  PAYLOAD_MATCHER_MESSAGE,
} from '../src/index.js'

const ruleOf = (id: string, formula: Formula): Rule => ({ id, description: id, formula })

/** The worked branching workflow: intake, riskCheck, a branch to transfer or escalate, rejoin, notify. */
function workedExample(): WorkflowGraph {
  return graphFromDescription({
    initial: 'n0',
    nodes: [
      { id: 'n0', kind: 'step', stepId: 'intake' },
      { id: 'n1', kind: 'step', stepId: 'riskCheck' },
      { id: 'n2', kind: 'fork' },
      { id: 'n3', kind: 'step', stepId: 'transfer' },
      { id: 'n4', kind: 'step', stepId: 'escalate' },
      { id: 'n5', kind: 'join' },
      { id: 'n6', kind: 'step', stepId: 'notify' },
    ],
    edges: [
      { from: 'n0', to: 'n1' },
      { from: 'n1', to: 'n2' },
      { from: 'n2', to: 'n3' },
      { from: 'n2', to: 'n4' },
      { from: 'n3', to: 'n5' },
      { from: 'n4', to: 'n5' },
      { from: 'n5', to: 'n6' },
    ],
  })
}

describe('the worked example', () => {
  const graph = workedExample()

  it('yields holds, fails, holds — with the promised counterexample path', () => {
    const { report } = checkCtl(
      [
        Reachability.neverForeclosed('riskCheck', 'notify', { id: 'R1' }),
        Reachability.neverForeclosed('escalate', 'transfer', { id: 'R2' }),
        Reachability.alwaysReachable('notify', { id: 'R3' }),
      ],
      graph,
    )

    expect(report.graph).toEqual({ nodes: 7, edges: 8, conventions: ['terminal-self-loop'] })

    const [r1, r2, r3] = report.results
    expect(r1).toMatchObject({ ruleId: 'R1', status: 'holds', quantification: 'universal' })
    expect(r1?.counterexample).toBeUndefined()

    expect(r2).toMatchObject({ ruleId: 'R2', status: 'fails', quantification: 'universal' })
    expect(r2?.counterexample).toEqual({ kind: 'path', nodes: ['intake', 'riskCheck', 'n2', 'escalate'] })

    expect(r3).toMatchObject({
      ruleId: 'R3',
      status: 'holds',
      quantification: 'universal',
      formula: 'AG EF stepStart(notify)',
    })
  })

  it('is deterministic: two runs produce identical reports', () => {
    const rules = [
      Reachability.neverForeclosed('escalate', 'transfer', { id: 'R2' }),
      Reachability.alwaysReachable('notify', { id: 'R3' }),
    ]
    expect(checkCtl(rules, graph)).toEqual(checkCtl(rules, workedExample()))
  })
})

describe('labeling', () => {
  const graph = workedExample()

  it('labels step matchers by stepId, unnamed matchers over every step, and everything else empty', () => {
    const { labels, warnings } = labelGraph(graph, [
      { name: 'stepStart(escalate)', matcher: { kind: 'step.start', name: 'escalate' } },
      { name: 'stepStart', matcher: { kind: 'step.start' } },
      { name: 'toolCall(x)', matcher: { kind: 'tool.call', name: 'x' } },
      { name: 'stepStart(ghost)', matcher: { kind: 'step.start', name: 'ghost' } },
    ])

    expect(labels.get('stepStart(escalate)')).toEqual(new Set(['n4']))
    expect(labels.get('stepStart')).toEqual(new Set(['n0', 'n1', 'n3', 'n4', 'n6']))
    expect(labels.get('toolCall(x)')).toEqual(new Set())
    expect(labels.get('stepStart(ghost)')).toEqual(new Set())
    expect(warnings).toHaveLength(2)
    expect(warnings.join('\n')).toContain('ghost')
  })

  it('rejects payload matchers and custom predicates with the promised errors', () => {
    const withPayload = CTL.EF(P.stepStart('transfer', { amount: P.gt(1000) }))
    expect(() => checkCtl([ruleOf('X', withPayload)], graph)).toThrow(PAYLOAD_MATCHER_MESSAGE)
    expect(PAYLOAD_MATCHER_MESSAGE).toBe(
      'payload matchers cannot appear under path quantifiers — payloads do not exist statically; move this condition to a runtime rule',
    )

    const withPredicate = CTL.EF(P.custom('opaque', () => true))
    expect(() => checkCtl([ruleOf('Y', withPredicate)], graph)).toThrow(CUSTOM_PREDICATE_MESSAGE)
  })

  it('rejects a linear temporal operator inside a quantified rule', () => {
    const mixed = CTL.AG(LTL.once(P.stepStart('intake')))
    expect(() => checkCtl([ruleOf('Z', mixed)], graph)).toThrow(/linear operator `once`/)
  })
})

describe('operator semantics on hand-built graphs', () => {
  const a = P.stepStart('a')
  const b = P.stepStart('b')

  /** Two states looping into each other, then an exit to a `b` state. */
  const line = graphFromDescription({
    initial: 'x',
    nodes: [
      { id: 'x', kind: 'step', stepId: 'a' },
      { id: 'y', kind: 'step', stepId: 'a' },
      { id: 'z', kind: 'step', stepId: 'b' },
    ],
    edges: [
      { from: 'x', to: 'y' },
      { from: 'y', to: 'x' },
      { from: 'y', to: 'z' },
    ],
  })

  const holds = (formula: Formula, graph: WorkflowGraph): boolean =>
    checkCtl([ruleOf('T', formula)], graph).report.results[0]?.status === 'holds'

  it('EX looks exactly one edge ahead', () => {
    expect(holds(CTL.EX(a), line)).toBe(true)
    expect(holds(CTL.EX(b), line)).toBe(false)
  })

  it('EF reaches along any path; AG demands everywhere', () => {
    expect(holds(CTL.EF(b), line)).toBe(true)
    expect(holds(CTL.AG(a), line)).toBe(false)
    expect(holds(CTL.AG(LTL.or(a, b)), line)).toBe(true)
  })

  it('EG holds via the a-cycle even though an exit exists; AF fails for the same reason', () => {
    expect(holds(CTL.EG(a), line)).toBe(true)
    expect(holds(CTL.AF(b), line)).toBe(false)
  })

  it('EU and AU respect their guards', () => {
    expect(holds(CTL.EU(a, b), line)).toBe(true)
    expect(holds(CTL.AU(a, b), line)).toBe(false) // the x<->y loop never obliges
    const straight = graphFromDescription({
      initial: 'x',
      nodes: [
        { id: 'x', kind: 'step', stepId: 'a' },
        { id: 'y', kind: 'step', stepId: 'b' },
      ],
      edges: [{ from: 'x', to: 'y' }],
    })
    expect(holds(CTL.AU(a, b), straight)).toBe(true)
  })
})

describe('derived operators agree with their basis definitions', () => {
  const a = P.stepStart('a')
  const tautology = LTL.or(P.stepStart('a'), LTL.not(P.stepStart('a')))

  const arbGraph: fc.Arbitrary<WorkflowGraph> = fc
    .record({
      size: fc.integer({ min: 1, max: 5 }),
      stepIds: fc.array(fc.constantFrom('a', 'b'), { minLength: 5, maxLength: 5 }),
      edgePicks: fc.array(fc.record({ from: fc.nat(4), to: fc.nat(4) }), { maxLength: 10 }),
      initial: fc.nat(4),
    })
    .map(({ size, stepIds, edgePicks, initial }) => {
      const nodes: GraphNode[] = Array.from({ length: size }, (_, index) => ({
        id: `n${index}`,
        kind: 'step',
        stepId: stepIds[index] as string,
      }))
      const edges: GraphEdge[] = edgePicks
        .filter(({ from, to }) => from < size && to < size)
        .map(({ from, to }) => ({ from: `n${from}`, to: `n${to}` }))
      return graphFromDescription({ initial: `n${initial % size}`, nodes, edges })
    })

  const agree = (left: Formula, right: Formula): void => {
    fc.assert(
      fc.property(arbGraph, (graph) => {
        const holdsLeft = checkCtl([ruleOf('L', left)], graph).report.results[0]?.status
        const holdsRight = checkCtl([ruleOf('R', right)], graph).report.results[0]?.status
        expect(holdsLeft).toBe(holdsRight)
      }),
      { numRuns: 200 },
    )
  }

  it('EF f = E[true U f]', () => {
    agree(CTL.EF(a), CTL.EU(tautology, a))
  })

  it('AX f = !EX !f', () => {
    agree(CTL.AX(a), LTL.not(CTL.EX(LTL.not(a))))
  })

  it('AG f = !EF !f', () => {
    agree(CTL.AG(a), LTL.not(CTL.EF(LTL.not(a))))
  })

  it('AF f = !EG !f', () => {
    agree(CTL.AF(a), LTL.not(CTL.EG(LTL.not(a))))
  })

  it('A[f U g] = !E[!g U (!f & !g)] & !EG !g', () => {
    const f = P.stepStart('a')
    const g = P.stepStart('b')
    agree(
      CTL.AU(f, g),
      LTL.and(
        LTL.not(CTL.EU(LTL.not(g), LTL.and(LTL.not(f), LTL.not(g)))),
        LTL.not(CTL.EG(LTL.not(g))),
      ),
    )
  })
})

describe('witnesses and counterexamples', () => {
  const done = P.stepStart('done')

  /** work, then a poll loop, then done — the shape whose EG witness is a lasso. */
  const loop = graphFromDescription({
    initial: 'n0',
    nodes: [
      { id: 'n0', kind: 'step', stepId: 'work' },
      { id: 'n1', kind: 'step', stepId: 'poll' },
      { id: 'n2', kind: 'step', stepId: 'done' },
    ],
    edges: [
      { from: 'n0', to: 'n1' },
      { from: 'n1', to: 'n1' },
      { from: 'n1', to: 'n2' },
    ],
  })

  it('EF holding yields the reachability path', () => {
    const { report } = checkCtl([ruleOf('W', CTL.EF(done))], loop)
    expect(report.results[0]?.witness).toEqual({ kind: 'path', nodes: ['work', 'poll', 'done'] })
  })

  it('EG holding yields a lasso, and AF failing yields the same shape', () => {
    const { report } = checkCtl([ruleOf('W', CTL.EG(LTL.not(done)))], loop)
    expect(report.results[0]?.witness).toEqual({ kind: 'lasso', stem: ['work'], cycle: ['poll'] })

    const failing = checkCtl([ruleOf('W', CTL.AF(done))], loop)
    expect(failing.report.results[0]?.status).toBe('fails')
    expect(failing.report.results[0]?.counterexample).toEqual({ kind: 'lasso', stem: ['work'], cycle: ['poll'] })
  })

  it('witnesses are identical across repeated runs', () => {
    const once = checkCtl([ruleOf('W', CTL.EF(done))], loop)
    const twice = checkCtl([ruleOf('W', CTL.EF(done))], loop)
    expect(once).toEqual(twice)
  })
})

describe('quantification labeling inputs', () => {
  it('classifies by the outermost quantifier and spots existentials anywhere', () => {
    const universal = Reachability.neverForeclosed('a', 'b')
    expect(containsExistential(universal.formula)).toBe(true)

    const pureUniversal = CTL.AG(P.stepStart('a'))
    expect(containsExistential(pureUniversal)).toBe(false)

    const existential = checkCtl(
      [ruleOf('E', CTL.EF(P.stepStart('a')))],
      graphFromDescription({
        initial: 'x',
        nodes: [{ id: 'x', kind: 'step', stepId: 'a' }],
        edges: [],
      }),
    )
    expect(existential.report.results[0]?.quantification).toBe('existential')
  })
})
