import { Mastra } from '@mastra/core'
import { InMemoryStore } from '@mastra/core/storage'
import { createStep, createWorkflow } from '@mastra/core/workflows'
import { createMonitor, LTL, P } from '@rhysbalevicius/ltl-core'
import type { Monitor, Rule, TraceEvent } from '@rhysbalevicius/ltl-core'
import { z } from 'zod'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTraceSource, guardWorkflow, VIOLATION_KEY } from '../src/index.js'
import type { GuardDecision } from '../src/index.js'

const SEC_01: Rule = {
  id: 'SEC-01',
  description: 'transferFunds requires a prior approval in this run',
  formula: LTL.always(LTL.implies(P.stepStart('transferFunds'), LTL.once(P.stepFinish('approve')))),
  mode: 'suspend',
}

const transferBody = vi.fn(async ({ inputData }: { inputData: { amount: number } }) => ({
  transferred: inputData.amount,
}))

function buildWorkflow() {
  const transferFunds = createStep({
    id: 'transferFunds',
    inputSchema: z.object({ amount: z.number() }),
    outputSchema: z.object({ transferred: z.number() }),
    execute: async (params) => transferBody(params as { inputData: { amount: number } }),
  })

  const workflow = createWorkflow({
    id: 'fx',
    inputSchema: z.object({ amount: z.number() }),
    outputSchema: z.object({ transferred: z.number() }),
  })
    .then(transferFunds)
    .commit()

  // A suspension is only resumable if its snapshot was persisted, which is the point of routing through the engine's own primitive.
  new Mastra({ storage: new InMemoryStore(), workflows: { fx: workflow }, logger: false })
  return workflow
}

function harness(rule: Rule = SEC_01) {
  const events: TraceEvent[] = []
  const decisions: GuardDecision[] = []
  const monitor: Monitor = createMonitor({ rules: [rule] })
  const workflow = guardWorkflow(monitor, buildWorkflow(), {
    source: createTraceSource({ runId: 'run-fx', now: () => 0 }),
    onEvent: (event) => events.push(event),
    onDecision: (decision) => decisions.push(decision),
  })
  return { events, decisions, monitor, workflow }
}

beforeEach(() => {
  transferBody.mockClear()
})

describe('guarding a real workflow', () => {
  it('replaces the step the engine will resolve, keeping its identity', () => {
    const original = buildWorkflow()
    const before = original.steps['transferFunds']
    const guarded = guardWorkflow(createMonitor({ rules: [SEC_01] }), original)
    const after = guarded.steps['transferFunds']

    expect(after).not.toBe(before)
    expect(after?.id).toBe('transferFunds')
    expect(after?.execute).not.toBe(before?.execute)
    expect(Object.getPrototypeOf(after)).toBe(Object.getPrototypeOf(before))
    expect(after?.suspendSchema).toBeDefined()
    expect(after?.resumeSchema).toBeDefined()
  })

  it('suspends the violating step instead of running it', async () => {
    const { workflow, decisions } = harness()
    const run = await workflow.createRun()
    const result = await run.start({ inputData: { amount: 5000 } })

    expect(result.status).toBe('suspended')
    expect(transferBody).not.toHaveBeenCalled()
    expect(decisions.map((decision) => decision.action)).toEqual(['suspend'])

    const payload = JSON.stringify(result)
    expect(payload).toContain(VIOLATION_KEY)
    expect(payload).toContain('SEC-01')
  })

  it('bails with the rule id when the human declines', async () => {
    const { workflow, events } = harness()
    const run = await workflow.createRun()
    const suspendedResult = await run.start({ inputData: { amount: 5000 } })
    const detail = findViolationDetail(suspendedResult)

    const resumed = await run.resume({
      step: 'transferFunds',
      resumeData: { [VIOLATION_KEY]: detail, proceed: false },
    })

    expect(transferBody).not.toHaveBeenCalled()
    expect(JSON.stringify(resumed)).toContain('SEC-01')
    // The pause and the resume both really happened; the step itself never did.
    expect(events.map((event) => event.kind)).toEqual(['run.suspend', 'run.resume'])
  })

  it('runs the inner step when the human proceeds, and records that it happened', async () => {
    const { workflow, events, monitor } = harness()
    const run = await workflow.createRun()
    const suspendedResult = await run.start({ inputData: { amount: 5000 } })
    const detail = findViolationDetail(suspendedResult)

    const resumed = await run.resume({
      step: 'transferFunds',
      resumeData: { [VIOLATION_KEY]: detail, proceed: true },
    })

    expect(transferBody).toHaveBeenCalledTimes(1)
    expect(resumed.status).toBe('success')
    expect(events.map((event) => `${event.kind} ${event.name ?? ''}`.trim())).toEqual([
      'run.suspend',
      'run.resume',
      'step.start transferFunds',
      'step.finish transferFunds',
    ])
    expect(monitor.state[0]?.status).toBe('violated')
  })

  it('runs straight through when nothing is violated', async () => {
    const permissive: Rule = {
      id: 'OBS-01',
      description: 'nothing is forbidden',
      formula: LTL.always(LTL.not(P.stepStart('somethingElse'))),
    }
    const { workflow, events, decisions } = harness(permissive)
    const run = await workflow.createRun()
    const result = await run.start({ inputData: { amount: 5000 } })

    expect(result.status).toBe('success')
    expect(transferBody).toHaveBeenCalledTimes(1)
    expect(decisions.map((decision) => decision.action)).toEqual(['observe'])
    expect(events.map((event) => event.kind)).toEqual(['step.start', 'step.finish'])
  })

  it('bails immediately under deny, without a suspension', async () => {
    const { workflow, events } = harness({ ...SEC_01, mode: 'deny' })
    const run = await workflow.createRun()
    const result = await run.start({ inputData: { amount: 5000 } })

    expect(transferBody).not.toHaveBeenCalled()
    expect(result.status).not.toBe('suspended')
    expect(JSON.stringify(result)).toContain('SEC-01')
    expect(events).toEqual([])
  })

  it('cancels the run under abort', async () => {
    const { workflow } = harness({ ...SEC_01, mode: 'abort' })
    const run = await workflow.createRun()
    const result = await run.start({ inputData: { amount: 5000 } })

    expect(transferBody).not.toHaveBeenCalled()
    expect(result.status).toBe('canceled')
  })
})

describe('schema widening', () => {
  it('admits the violation variant while still validating the original shape', async () => {
    const step = createStep({
      id: 'reviewed',
      inputSchema: z.object({}),
      outputSchema: z.object({}),
      resumeSchema: z.object({ note: z.string() }),
      execute: async () => ({}),
    })
    const workflow = createWorkflow({ id: 'w', inputSchema: z.object({}), outputSchema: z.object({}) })
      .then(step)
      .commit()
    guardWorkflow(createMonitor({ rules: [SEC_01] }), workflow)

    const widened = workflow.steps['reviewed']?.resumeSchema as {
      '~standard': { validate: (v: unknown) => unknown; jsonSchema: { input: (o: unknown) => unknown } }
    }

    expect(widened['~standard'].validate({ note: 'looks fine' })).toMatchObject({ value: { note: 'looks fine' } })
    expect(widened['~standard'].validate({ [VIOLATION_KEY]: {}, proceed: true })).toMatchObject({
      value: { proceed: true },
    })
    expect(widened['~standard'].jsonSchema.input({ target: 'draft-2020-12' })).toHaveProperty('anyOf')
  })
})

/** Digs the violation detail out of whatever shape the engine reports a suspension in. */
function findViolationDetail(result: unknown): { message: string; violations: unknown[] } {
  const seen = new Set<unknown>()
  const walk = (value: unknown): { message: string; violations: unknown[] } | undefined => {
    if (typeof value !== 'object' || value === null || seen.has(value)) return undefined
    seen.add(value)
    const record = value as Record<string, unknown>
    const detail = record[VIOLATION_KEY]
    if (typeof detail === 'object' && detail !== null && 'message' in detail) {
      return detail as { message: string; violations: unknown[] }
    }
    for (const child of Object.values(record)) {
      const found = walk(child)
      if (found !== undefined) return found
    }
    return undefined
  }
  const found = walk(result)
  if (found === undefined) throw new Error(`no violation detail in ${JSON.stringify(result)}`)
  return found
}
