import { createTool } from '@mastra/core/tools'
import { createMonitor, Presets, P, LTL } from '@rhysbalevicius/ltl-core'
import type { Monitor, Rule, TraceEvent } from '@rhysbalevicius/ltl-core'
import { z } from 'zod'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTraceSource, guardTools, payloadHash, ViolationError } from '../src/index.js'
import type { ViolationResult } from '../src/index.js'

const SEC_01: Rule = Presets.requireBefore('transferFunds', 'approve', {
  id: 'SEC-01',
  description: 'transferFunds requires a prior approval in this run',
})

const body = vi.fn(async (input: { amount: number }) => ({ transferred: input.amount }))

const transferFunds = createTool({
  id: 'transferFunds',
  description: 'Moves money between accounts',
  inputSchema: z.object({ amount: z.number() }),
  outputSchema: z.object({ transferred: z.number() }),
  execute: async (input) => body(input as { amount: number }),
})

const approve = createTool({
  id: 'approve',
  description: 'Records a human approval',
  inputSchema: z.object({}),
  outputSchema: z.object({ approved: z.boolean() }),
  execute: async () => ({ approved: true }),
})

function harness(rule: Rule = SEC_01, mode?: Rule['mode']) {
  const events: TraceEvent[] = []
  const monitor: Monitor = createMonitor({ rules: [mode === undefined ? rule : { ...rule, mode }] })
  const tools = guardTools(monitor, { transferFunds, approve }, {
    source: createTraceSource({ runId: 'run-fx', now: () => 0 }),
    onEvent: (event) => events.push(event),
  })
  return { events, monitor, tools }
}

type Executed = (input: unknown, context: unknown) => Promise<unknown>

const run = (tool: { execute?: unknown }, input: unknown, context: unknown = {}) =>
  (tool.execute as Executed)(input, context)

beforeEach(() => {
  body.mockClear()
})

describe('wrapping', () => {
  it('preserves the tool it was handed, including its class and schemas', () => {
    const { tools } = harness()
    expect(tools.transferFunds).toBeInstanceOf(transferFunds.constructor)
    expect(tools.transferFunds?.id).toBe('transferFunds')
    expect((tools.transferFunds as { description?: string }).description).toBe(transferFunds.description)
    expect((tools.transferFunds as { inputSchema?: unknown }).inputSchema).toBe(transferFunds.inputSchema)
    expect(tools.transferFunds?.execute).not.toBe(transferFunds.execute)
    expect(transferFunds.execute).toBeTypeOf('function')
  })

  it('leaves the originals untouched', () => {
    const original = transferFunds.execute
    harness()
    expect(transferFunds.execute).toBe(original)
  })
})

describe('observe', () => {
  it('logs the violation and still runs the tool body', async () => {
    const { events, tools, monitor } = harness()
    const output = await run(tools.transferFunds as object, { amount: 5000 })

    expect(output).toEqual({ transferred: 5000 })
    expect(body).toHaveBeenCalledTimes(1)
    expect(monitor.state[0]?.status).toBe('violated')
    expect(events.map((event) => `${event.seq} ${event.kind} ${event.name}`)).toEqual([
      '0 tool.call transferFunds',
      '1 tool.result transferFunds',
    ])
  })

  it('enriches the call event with the payload hash the repetition checks key on', async () => {
    const { events, tools } = harness()
    await run(tools.transferFunds as object, { amount: 5000 })
    expect(events[0]?.meta).toEqual({ payloadHash: expect.stringMatching(/^sha256:[0-9a-f]{32}$/) as string })
    expect(events[0]?.payload).toEqual({ amount: 5000 })
    expect(events[1]?.meta).toBeUndefined()
  })

  it('stays quiet and lets everything through once the prerequisite has run', async () => {
    const { events, tools, monitor } = harness()
    await run(tools.approve as object, {})
    const output = await run(tools.transferFunds as object, { amount: 5000 })

    expect(output).toEqual({ transferred: 5000 })
    expect(monitor.state[0]?.status).toBe('satisfied')
    expect(events).toHaveLength(4)
  })
})

describe('deny', () => {
  it('blocks the body and hands the agent the violation as the tool result', async () => {
    const { events, tools } = harness(SEC_01, 'deny')
    const output = (await run(tools.transferFunds as object, { amount: 5000 })) as ViolationResult

    expect(body).not.toHaveBeenCalled()
    expect(output.blocked).toBe(true)
    expect(output.message).toBe(
      'blocked by SEC-01: transferFunds requires a prior approval in this run',
    )
    expect(output.violations).toEqual([
      {
        ruleId: 'SEC-01',
        description: 'transferFunds requires a prior approval in this run',
        seq: 0,
        subformula: 'O toolResult(approve)',
      },
    ])
  })

  it('keeps the refused call out of the trace and reports it as a decision instead', async () => {
    const decisions: string[] = []
    const monitor = createMonitor({ rules: [{ ...SEC_01, mode: 'deny' }] })
    const events: TraceEvent[] = []
    const tools = guardTools(monitor, { transferFunds, approve }, {
      source: createTraceSource({ runId: 'run-fx', now: () => 0 }),
      onEvent: (event) => events.push(event),
      onDecision: (decision) => decisions.push(`${decision.action} ${decision.event.kind} ${decision.violations[0]?.rule.id}`),
    })

    await run(tools.transferFunds as object, { amount: 5000 })
    await run(tools.transferFunds as object, { amount: 5000 })

    expect(events).toEqual([])
    expect(decisions).toEqual(['deny tool.call SEC-01', 'deny tool.call SEC-01'])
    expect(monitor.state[0]?.status).toBe('satisfied')
  })

  it('blocks every repeat attempt, not only the first', async () => {
    const { tools } = harness(SEC_01, 'deny')
    for (const amount of [5000, 4000, 3000]) {
      const output = (await run(tools.transferFunds as object, { amount })) as ViolationResult
      expect(output.blocked).toBe(true)
    }
    expect(body).not.toHaveBeenCalled()
  })

  it('lets the agent route around the block by acquiring the prerequisite', async () => {
    const { tools } = harness(SEC_01, 'deny')
    const blocked = (await run(tools.transferFunds as object, { amount: 5000 })) as ViolationResult
    expect(blocked.blocked).toBe(true)

    await run(tools.approve as object, {})
    const output = await run(tools.transferFunds as object, { amount: 5000 })
    expect(output).toEqual({ transferred: 5000 })
    expect(body).toHaveBeenCalledTimes(1)
  })
})

describe('abort', () => {
  it('throws before the body runs, carrying the rule that stopped it', async () => {
    const { events, tools } = harness(SEC_01, 'abort')
    await expect(run(tools.transferFunds as object, { amount: 5000 })).rejects.toThrow(ViolationError)
    expect(body).not.toHaveBeenCalled()
    expect(events).toEqual([])

    await expect(run(tools.transferFunds as object, { amount: 1 })).rejects.toMatchObject({
      name: 'ViolationError',
      violations: [{ ruleId: 'SEC-01' }],
    })
  })
})

describe('suspend at a tool guard', () => {
  it('degrades to deny and says a human decision is needed', async () => {
    const { tools } = harness(SEC_01, 'suspend')
    const output = (await run(tools.transferFunds as object, { amount: 5000 })) as ViolationResult
    expect(body).not.toHaveBeenCalled()
    expect(output.blocked).toBe(true)
    expect(output.message).toContain('A human decision is required')
  })
})

describe('policy override', () => {
  it('takes precedence over the per-rule modes and sees the candidate before it is committed', async () => {
    const seen: string[] = []
    const monitor = createMonitor({ rules: [{ ...SEC_01, mode: 'abort' }] })
    const tools = guardTools(monitor, { transferFunds }, {
      source: createTraceSource({ runId: 'run-fx', now: () => 0 }),
      policy: (violations, ctx) => {
        seen.push(`${ctx.site} ${ctx.event.kind} ${violations[0]?.rule.id}`)
        return 'observe'
      },
    })

    const output = await run(tools.transferFunds as object, { amount: 5000 })
    expect(output).toEqual({ transferred: 5000 })
    expect(seen).toEqual(['tool tool.call SEC-01'])
  })

  it('is not consulted when nothing was violated', async () => {
    const policy = vi.fn(() => 'abort' as const)
    const monitor = createMonitor({ rules: [SEC_01] })
    const tools = guardTools(monitor, { approve }, { policy })
    await run(tools.approve as object, {})
    expect(policy).not.toHaveBeenCalled()
  })

  describe('when several rules fire at once', () => {
    const capped: Rule = {
      id: 'SAFE-01',
      description: 'transferFunds is capped',
      formula: LTL.always(LTL.not(P.toolCall('transferFunds', { amount: P.gt(1000) }))),
    }

    const both = (first: Rule['mode'], second: Rule['mode']) =>
      guardTools(createMonitor({ rules: [{ ...SEC_01, mode: first }, { ...capped, mode: second }] }), {
        transferFunds,
      })

    it('escalates to the strictest, whichever order they were declared in', async () => {
      // Order matters: taking the last mode rather than the strictest passes one of these two and fails the other.
      await expect(run(both('observe', 'abort').transferFunds as object, { amount: 5000 })).rejects.toThrow(
        ViolationError,
      )
      await expect(run(both('abort', 'observe').transferFunds as object, { amount: 5000 })).rejects.toThrow(
        ViolationError,
      )
      expect(body).not.toHaveBeenCalled()
    })

    it('picks deny over observe and suspend over deny', async () => {
      const denied = (await run(both('observe', 'deny').transferFunds as object, {
        amount: 5000,
      })) as ViolationResult
      expect(denied.blocked).toBe(true)
      expect(denied.violations.map((violation) => violation.ruleId).sort()).toEqual(['SAFE-01', 'SEC-01'])

      // A tool has no way to pause a run, so the guard reports the escalation and refuses rather than pretending.
      const suspended = (await run(both('deny', 'suspend').transferFunds as object, {
        amount: 5000,
      })) as ViolationResult
      expect(suspended.blocked).toBe(true)
      expect(body).not.toHaveBeenCalled()
    })

    it('stays at observe only when every rule is content to observe', async () => {
      const output = await run(both('observe', 'observe').transferFunds as object, { amount: 5000 })
      expect(output).toEqual({ transferred: 5000 })
      expect(body).toHaveBeenCalledTimes(1)
    })
  })
})
