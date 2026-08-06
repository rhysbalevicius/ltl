import { Mastra } from '@mastra/core'
import { InMemoryStore } from '@mastra/core/storage'
import { createStep, createWorkflow } from '@mastra/core/workflows'
import { checkTrace, createMonitor, LTL, P } from '@rhysbalevicius/ltl-core'
import type { Rule } from '@rhysbalevicius/ltl-core'
import { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { fromWorkflowState, guardWorkflow, VIOLATION_KEY } from '../src/index.js'

describe('reconstructing a trace from persisted run state', () => {
  const snapshot = {
    runId: 'run-restored',
    status: 'success',
    timestamp: 1_000,
    context: {
      input: { amount: 5 },
      first: { status: 'success', payload: { amount: 5 }, output: { checked: true }, startedAt: 100, endedAt: 150 },
      second: {
        status: 'success',
        payload: { checked: true },
        output: { moved: 5 },
        startedAt: 200,
        suspendedAt: 250,
        resumedAt: 800,
        endedAt: 900,
      },
    },
  }

  it('orders step boundaries and lifecycle markers by their recorded timestamps', () => {
    const events = fromWorkflowState(snapshot)

    expect(events.map((event) => `${event.kind} ${event.name ?? ''}`.trim())).toEqual([
      'step.start first',
      'step.finish first',
      'step.start second',
      'run.suspend',
      'run.resume',
      'step.finish second',
      'run.finish',
    ])
    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index))
    expect(events.every((event) => event.runId === 'run-restored')).toBe(true)
    expect(events.map((event) => event.ts)).toEqual([100, 150, 200, 250, 800, 900, 1_000])
    expect(events[0]?.meta?.['payloadHash']).toMatch(/^sha256:/)
    expect(events.at(-1)?.payload).toEqual({ status: 'success' })
  })

  it('leaves a suspended snapshot open, which downstream checking reads as an incomplete recording', () => {
    const suspended = {
      ...snapshot,
      status: 'suspended',
      context: {
        input: { amount: 5 },
        first: snapshot.context.first,
        second: { status: 'suspended', payload: { checked: true }, startedAt: 200, suspendedAt: 250 },
      },
    }
    const events = fromWorkflowState(suspended)

    expect(events.map((event) => event.kind)).toEqual([
      'step.start',
      'step.finish',
      'step.start',
      'run.suspend',
    ])

    const rule: Rule = {
      id: 'OBS-01',
      description: 'every started step finishes within 10 events',
      formula: LTL.always(LTL.implies(P.stepStart(), LTL.eventually(P.stepFinish(), { within: 10 }))),
    }
    expect(checkTrace({ rules: [rule] }, events, 'canceled').at(-1)?.status).toBe('unresolved')
  })

  it('reads the shapes storage hands back, and shrugs at anything else', () => {
    expect(fromWorkflowState({ snapshot })).toEqual(fromWorkflowState(snapshot))
    expect(fromWorkflowState(undefined)).toEqual([])
    expect(fromWorkflowState('not a snapshot')).toEqual([])
    expect(fromWorkflowState({ runId: 'bare' })).toEqual([])
  })

  it('reconstructs a real suspended run from what the engine persisted', async () => {
    const transferFunds = createStep({
      id: 'transferFunds',
      inputSchema: z.object({ amount: z.number() }),
      outputSchema: z.object({ transferred: z.number() }),
      execute: async ({ inputData }) => ({ transferred: inputData.amount }),
    })
    const workflow = createWorkflow({
      id: 'fx-persisted',
      inputSchema: z.object({ amount: z.number() }),
      outputSchema: z.object({ transferred: z.number() }),
    })
      .then(transferFunds)
      .commit()

    const storage = new InMemoryStore()
    const rule: Rule = {
      id: 'SEC-01',
      description: 'transferFunds requires a prior approval in this run',
      formula: LTL.always(LTL.implies(P.stepStart('transferFunds'), LTL.once(P.stepFinish('approve')))),
      mode: 'suspend',
    }
    const guarded = guardWorkflow(createMonitor({ rules: [rule] }), workflow)
    new Mastra({ storage, workflows: { 'fx-persisted': guarded }, logger: false })

    const run = await guarded.createRun({ runId: 'fx-persisted-run' })
    const result = await run.start({ inputData: { amount: 5000 } })
    expect(result.status).toBe('suspended')

    const workflows = storage.stores.workflows
    expect(workflows).toBeDefined()
    const persisted = await workflows?.loadWorkflowSnapshot({
      workflowName: 'fx-persisted',
      runId: 'fx-persisted-run',
    })
    expect(persisted).not.toBeNull()

    const events = fromWorkflowState(persisted)
    expect(events.map((event) => event.kind)).toContain('run.suspend')
    expect(events.every((event) => event.runId === 'fx-persisted-run')).toBe(true)
    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index))
    expect(JSON.stringify(persisted)).toContain(VIOLATION_KEY)
  })
})
