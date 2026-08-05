import { Mastra } from '@mastra/core'
import { InMemoryStore } from '@mastra/core/storage'
import { createTool } from '@mastra/core/tools'
import { createStep, createWorkflow } from '@mastra/core/workflows'
import { Checks, createMonitor, LTL, P, Presets } from '@rhysbalevicius/ltl-core'
import type { Rule, TraceEvent } from '@rhysbalevicius/ltl-core'
import { z } from 'zod'
import { describe, expect, it, vi } from 'vitest'
import { createTraceSource, guardTools, guardWorkflow, isGuardedStep } from '../src/index.js'
import type { GuardDecision } from '../src/index.js'

type Executed = (input: unknown, context: unknown) => Promise<unknown>

const call = (tool: unknown, input: unknown) => ((tool as { execute: Executed }).execute)(input, {})

/** A budget of one, so a second call getting through is a decision made against state the first call had already changed. */
const BUDGET = Checks.callBudget({
  tool: 'transferFunds',
  max: 1,
  id: 'BUDGET-01',
  description: 'transferFunds runs at most once',
  mode: 'deny',
})

function slowTool(delayMs: number, body: () => void) {
  return createTool({
    id: 'transferFunds',
    description: 'Moves money between accounts',
    inputSchema: z.object({ amount: z.number() }),
    outputSchema: z.object({ transferred: z.number() }),
    execute: async (input) => {
      body()
      await new Promise((resolve) => setTimeout(resolve, delayMs))
      return { transferred: (input as { amount: number }).amount }
    },
  })
}

describe('two calls racing for the same budget', () => {
  it('lets exactly one through', async () => {
    const ran = vi.fn()
    const monitor = createMonitor({ rules: [], checks: [BUDGET] })
    const decisions: string[] = []
    const tools = guardTools(monitor, { transferFunds: slowTool(20, ran) }, {
      source: createTraceSource({ runId: 'run-race', now: () => 0 }),
      onDecision: (decision: GuardDecision) => decisions.push(decision.action),
    })

    await Promise.all([
      call(tools.transferFunds, { amount: 1 }),
      call(tools.transferFunds, { amount: 2 }),
      call(tools.transferFunds, { amount: 3 }),
    ])

    expect(ran).toHaveBeenCalledTimes(1)
    expect(decisions).toEqual(['observe', 'deny', 'deny'])
  })

  it('leaves the trace with no gaps or repeats in its sequence numbers', async () => {
    const monitor = createMonitor({ rules: [] })
    const events: TraceEvent[] = []
    const tools = guardTools(monitor, { transferFunds: slowTool(5, () => undefined) }, {
      source: createTraceSource({ runId: 'run-seq', now: () => 0 }),
      onEvent: (event) => events.push(event),
    })

    await Promise.all(Array.from({ length: 8 }, (_, index) => call(tools.transferFunds, { amount: index })))

    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index))
  })

  it('still runs the bodies concurrently', async () => {
    const monitor = createMonitor({ rules: [] })
    let open = 0
    let peak = 0
    const tool = createTool({
      id: 'transferFunds',
      description: 'Moves money between accounts',
      inputSchema: z.object({ amount: z.number() }),
      outputSchema: z.object({ transferred: z.number() }),
      execute: async (input) => {
        open += 1
        peak = Math.max(peak, open)
        await new Promise((resolve) => setTimeout(resolve, 15))
        open -= 1
        return { transferred: (input as { amount: number }).amount }
      },
    })
    const tools = guardTools(monitor, { transferFunds: tool }, {
      source: createTraceSource({ runId: 'run-parallel', now: () => 0 }),
    })

    await Promise.all([call(tools.transferFunds, { amount: 1 }), call(tools.transferFunds, { amount: 2 })])
    expect(peak).toBe(2)
  })
})

/** Violated by the very first call, so the policy is always consulted. */
const NEEDS_APPROVAL: Rule = Presets.requireBefore('transferFunds', 'approve', {
  id: 'SEC-01',
  description: 'transferFunds requires a prior approval in this run',
})

describe('a policy that throws', () => {
  it('fails closed rather than letting the call through', async () => {
    const monitor = createMonitor({ rules: [NEEDS_APPROVAL] })
    const ran = vi.fn()
    const decisions: GuardDecision[] = []
    const tools = guardTools(monitor, { transferFunds: slowTool(0, ran) }, {
      source: createTraceSource({ runId: 'run-throw', now: () => 0 }),
      policy: () => {
        throw new Error('policy backend unreachable')
      },
      onDecision: (decision) => decisions.push(decision),
    })

    await expect(call(tools.transferFunds, { amount: 1 })).rejects.toThrow('policy backend unreachable')
    expect(ran).not.toHaveBeenCalled()
    expect(decisions.map((decision) => decision.action)).toEqual(['abort'])
  })

  it('does not leave the gate wedged for the next call', async () => {
    const monitor = createMonitor({ rules: [NEEDS_APPROVAL] })
    let failNext = true
    const ran = vi.fn()
    const tools = guardTools(monitor, { transferFunds: slowTool(0, ran) }, {
      source: createTraceSource({ runId: 'run-throw-2', now: () => 0 }),
      policy: () => {
        if (failNext) {
          failNext = false
          throw new Error('transient')
        }
        return 'observe'
      },
    })

    await expect(call(tools.transferFunds, { amount: 1 })).rejects.toThrow('transient')
    await expect(call(tools.transferFunds, { amount: 2 })).resolves.toEqual({ transferred: 2 })
    expect(ran).toHaveBeenCalledTimes(1)
  })
})

const APPROVAL: Rule = Presets.requireHumanBefore(P.stepStart('transferFunds'), {
  id: 'SEC-01',
  description: 'transferFunds requires a completed human approval',
  mode: 'suspend',
})

function suspendingWorkflow(id: string) {
  const askName = createStep({
    id: 'askName',
    inputSchema: z.object({ amount: z.number() }),
    outputSchema: z.object({ amount: z.number(), who: z.string() }),
    resumeSchema: z.object({ who: z.string() }),
    suspendSchema: z.object({ question: z.string() }),
    execute: async ({ inputData, resumeData, suspend }) => {
      if (resumeData === undefined) {
        await suspend({ question: 'who is asking?' })
        return { amount: inputData.amount, who: '' }
      }
      return { amount: inputData.amount, who: (resumeData as { who: string }).who }
    },
  })

  const workflow = createWorkflow({
    id,
    inputSchema: z.object({ amount: z.number() }),
    outputSchema: z.object({ amount: z.number(), who: z.string() }),
  })
    .then(askName)
    .commit()

  new Mastra({ storage: new InMemoryStore(), workflows: { [id]: workflow }, logger: false })
  return workflow
}

describe('a step that suspends for its own reasons', () => {
  const OBSERVING: Rule = {
    id: 'OBS-01',
    description: 'nothing is forbidden',
    formula: LTL.always(LTL.not(P.stepStart('never'))),
  }

  it('does not report finishing while it is paused, and does not restart when it resumes', async () => {
    const monitor = createMonitor({ rules: [OBSERVING] })
    const source = createTraceSource({ runId: 'run-own-suspend', now: () => 0 })
    const seen: TraceEvent[] = []

    const workflow = guardWorkflow(monitor, suspendingWorkflow('own-suspend'), {
      source,
      onEvent: (event) => seen.push(event),
    })
    const run = await workflow.createRun()

    const paused = await run.start({ inputData: { amount: 10 } })
    expect(paused.status).toBe('suspended')
    expect(seen.map((event) => `${event.kind}${event.name === undefined ? '' : ` ${event.name}`}`)).toEqual([
      'step.start askName',
      'run.suspend',
    ])

    const done = await run.resume({ step: 'askName', resumeData: { who: 'rhys' } })
    expect(done.status).toBe('success')
    expect(seen.map((event) => `${event.kind}${event.name === undefined ? '' : ` ${event.name}`}`)).toEqual([
      'step.start askName',
      'run.suspend',
      'run.resume',
      'step.finish askName',
    ])
  })
})

describe('guarding a workflow twice', () => {
  it('wraps each step once', () => {
    const monitor = createMonitor({ rules: [APPROVAL] })
    const workflow = suspendingWorkflow('double-guard')

    const once = guardWorkflow(monitor, workflow, { source: createTraceSource({ runId: 'r1', now: () => 0 }) })
    const first = once.steps['askName']
    const twice = guardWorkflow(monitor, once, { source: createTraceSource({ runId: 'r2', now: () => 0 }) })

    expect(twice.steps['askName']).toBe(first)
    expect(isGuardedStep(first as object)).toBe(true)
  })

  it('does not double-count the trace when a guarded workflow is guarded again', async () => {
    const monitor = createMonitor({ rules: [] })
    const source = createTraceSource({ runId: 'run-double', now: () => 0 })
    const seen: TraceEvent[] = []

    const workflow = guardWorkflow(monitor, suspendingWorkflow('double-run'), {
      source,
      onEvent: (event) => seen.push(event),
    })
    guardWorkflow(monitor, workflow, { source, onEvent: (event) => seen.push(event) })

    const run = await workflow.createRun()
    await run.start({ inputData: { amount: 10 } })

    expect(seen.filter((event) => event.kind === 'step.start')).toHaveLength(1)
  })
})
