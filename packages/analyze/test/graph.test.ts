import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LTL, P, Presets } from '@rhysbalevicius/ltl-core'
import type { MonitorSpec } from '@rhysbalevicius/ltl-core'
import { describe, expect, it } from 'vitest'
import { pathsOf, skeletonOf, traceOf, verifyWorkflow } from '../src/graph.js'
import type { GraphSource } from '../src/graph.js'

/**
 * A graph the engine really produced, captured rather than hand-written.
 *
 * The skeleton reader is a structural contract against another package's internals, so the one thing worth testing it on is a
 * shape that package actually emits — a sequence, a parallel, a branch, a loop, and a mapping step, in one workflow.
 */
const REAL: GraphSource = {
  id: 'shapes',
  stepGraph: JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'step-graph.json'), 'utf8')) as unknown[],
}

describe('reading a declared graph', () => {
  it('reads every entry shape the engine emits', () => {
    const skeleton = skeletonOf(REAL)
    expect(skeleton.kind).toBe('sequence')
    const kinds = skeleton.kind === 'sequence' ? skeleton.nodes.map((node) => node.kind) : []
    expect(kinds).toEqual(['step', 'parallel', 'choice', 'repeat', 'step', 'step'])
  })

  it('keeps a mapping step, which is declared by id rather than by reference', () => {
    const paths = pathsOf(skeletonOf(REAL))
    expect(paths.every((path) => path.includes('mapping_normalise'))).toBe(true)
  })

  it('walks both branches of a choice and both orders of a parallel', () => {
    const paths = pathsOf(skeletonOf(REAL))
    expect(paths.some((path) => path.includes('approve'))).toBe(true)
    expect(paths.some((path) => path.includes('reject'))).toBe(true)
    expect(paths.some((path) => path.indexOf('left') < path.indexOf('right'))).toBe(true)
    expect(paths.some((path) => path.indexOf('right') < path.indexOf('left'))).toBe(true)
  })

  it('unrolls a loop more than once, and never zero times', () => {
    const paths = pathsOf(skeletonOf(REAL))
    const retries = paths.map((path) => path.filter((id) => id === 'retry').length)
    expect(Math.min(...retries)).toBe(1)
    expect(Math.max(...retries)).toBeGreaterThan(1)
  })

  it('reads an empty declaration as one empty path rather than none', () => {
    expect(pathsOf(skeletonOf({}))).toEqual([[]])
  })

  it('turns a path into the trace it would produce', () => {
    expect(traceOf(['a', 'b']).map((event) => `${event.kind} ${event.name ?? ''}`.trim())).toEqual([
      'step.start a',
      'step.finish a',
      'step.start b',
      'step.finish b',
      'run.finish',
    ])
  })
})

describe('verifying rules against every declared order', () => {
  const ordered: GraphSource = {
    stepGraph: [
      { type: 'step', step: { id: 'checkBalance' } },
      { type: 'step', step: { id: 'transferFunds' } },
    ],
  }

  const reversed: GraphSource = {
    stepGraph: [
      { type: 'step', step: { id: 'transferFunds' } },
      { type: 'step', step: { id: 'checkBalance' } },
    ],
  }

  const either: GraphSource = {
    stepGraph: [
      {
        type: 'parallel',
        steps: [{ type: 'step', step: { id: 'checkBalance' } }, { type: 'step', step: { id: 'transferFunds' } }],
      },
    ],
  }

  const spec: MonitorSpec = {
    rules: [
      {
        id: 'SEC-01',
        description: 'the transfer step runs only after the balance step finished',
        formula: LTL.always(LTL.implies(P.stepStart('transferFunds'), LTL.once(P.stepFinish('checkBalance')))),
      },
    ],
  }

  it('passes a declaration that can only run them in the right order', () => {
    const report = verifyWorkflow(spec, ordered)
    expect(report.findings[0]?.status).toBe('holds')
    expect(report.findings[0]?.message).toContain('all 1 declared step orders')
  })

  it('fails a declaration that runs them the wrong way round, and shows the order', () => {
    const report = verifyWorkflow(spec, reversed)
    expect(report.findings[0]?.status).toBe('violated')
    expect(report.findings[0]?.path).toEqual(['transferFunds', 'checkBalance'])
    expect(report.findings[0]?.message).toContain('transferFunds → checkBalance')
  })

  it('fails a parallel that merely permits the wrong order', () => {
    // Both interleavings are declared, and one of them breaks the rule — which is exactly what static verification is for.
    const report = verifyWorkflow(spec, either)
    expect(report.findings[0]?.status).toBe('violated')
    expect(report.findings[0]?.path?.[0]).toBe('transferFunds')
  })

  it('replays the failing path through the engine, so the evidence is a real trace', () => {
    const report = verifyWorkflow(spec, reversed)
    expect(report.findings[0]?.events?.map((event) => event.kind)).toEqual([
      'step.start',
      'step.finish',
      'step.start',
      'step.finish',
      'run.finish',
    ])
  })
})

describe('what a declaration cannot answer', () => {
  it('says a tool rule is out of scope rather than marking it clean', () => {
    const spec: MonitorSpec = { rules: [Presets.requireBefore('transferFunds', 'approve', { id: 'SEC-01' })] }
    const report = verifyWorkflow(spec, { stepGraph: [{ type: 'step', step: { id: 'anything' } }] })

    expect(report.findings[0]?.status).toBe('out-of-scope')
    expect(report.findings[0]?.message).toContain('tool.call')
    expect(report.findings[0]?.message).toContain('monitor it at run time')
  })

  it('says the same of a rule that waits on a human', () => {
    const spec: MonitorSpec = {
      rules: [Presets.requireHumanBefore(P.stepStart('transferFunds'), { id: 'HITL-01' })],
    }
    const report = verifyWorkflow(spec, { stepGraph: [{ type: 'step', step: { id: 'transferFunds' } }] })
    expect(report.findings[0]?.status).toBe('out-of-scope')
    expect(report.findings[0]?.message).toContain('run.resume')
  })

  it('says the same of a rule written as code rather than data', () => {
    const spec: MonitorSpec = {
      rules: [
        {
          id: 'CODE-01',
          description: 'a custom predicate',
          formula: LTL.always(LTL.not(P.custom('overLimit', () => false))),
        },
      ],
    }
    const report = verifyWorkflow(spec, { stepGraph: [] })
    expect(report.findings[0]?.status).toBe('out-of-scope')
    expect(report.findings[0]?.message).toContain('custom predicate')
  })

  it('admits when it stopped enumerating', () => {
    const wide: GraphSource = {
      stepGraph: Array.from({ length: 6 }, (_, index) => ({
        type: 'parallel',
        steps: [
          { type: 'step', step: { id: `a${index}` } },
          { type: 'step', step: { id: `b${index}` } },
        ],
      })),
    }
    const report = verifyWorkflow({ rules: [] }, wide, 8)
    expect(report.paths).toBe(8)
    expect(report.truncated).toBe(true)
  })
})
