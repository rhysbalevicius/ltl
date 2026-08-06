import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Mastra } from '@mastra/core'
import { InMemoryStore } from '@mastra/core/storage'
import { createStep, createWorkflow } from '@mastra/core/workflows'
import { checkTrace, createMonitor, LTL, P, Presets } from '@rhysbalevicius/ltl-core'
import type { Rule, RunOutcome, TraceEvent, VerdictEvent } from '@rhysbalevicius/ltl-core'
import { z } from 'zod'
import { afterAll, describe, expect, it } from 'vitest'
import {
  createTraceSource,
  guardedStepIds,
  guardWorkflow,
  observeRun,
  VIOLATION_KEY,
} from '../src/index.js'
import { createJsonlRecorder, readJsonlTrace } from '../src/testing.js'

const workspace = mkdtempSync(join(tmpdir(), 'ltl-traces-'))

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true })
})

/** transferFunds may only run after a completed human approval, which is a suspend and resume cycle in the engine's own terms. */
const SEC_01: Rule = Presets.requireHumanBefore(P.stepStart('transferFunds'), {
  id: 'SEC-01',
  description: 'transferFunds requires a completed human approval',
  mode: 'suspend',
})

function buildWorkflow(id: string) {
  const gatherBalance = createStep({
    id: 'gatherBalance',
    inputSchema: z.object({ amount: z.number() }),
    outputSchema: z.object({ amount: z.number(), balance: z.number() }),
    execute: async ({ inputData }) => ({ amount: inputData.amount, balance: 12_000 }),
  })

  const transferFunds = createStep({
    id: 'transferFunds',
    inputSchema: z.object({ amount: z.number(), balance: z.number() }),
    outputSchema: z.object({ transferred: z.number() }),
    execute: async ({ inputData }) => ({ transferred: inputData.amount }),
  })

  const workflow = createWorkflow({
    id,
    inputSchema: z.object({ amount: z.number() }),
    outputSchema: z.object({ transferred: z.number() }),
  })
    .then(gatherBalance)
    .then(transferFunds)
    .commit()

  new Mastra({ storage: new InMemoryStore(), workflows: { [id]: workflow }, logger: false })
  return workflow
}

describe('recording a real run', () => {
  it('writes a well-formed trace through a suspension and back', async () => {
    const monitor = createMonitor({ rules: [SEC_01] })
    const source = createTraceSource({ runId: 'run-fx-1', now: () => 1_754_400_000_000 })
    const recorder = createJsonlRecorder({ dir: workspace, runId: source.runId })
    const outcomes: RunOutcome[] = []
    const terminal: VerdictEvent[] = []

    const workflow = guardWorkflow(monitor, buildWorkflow('fx-recorded'), {
      source,
      onEvent: recorder.record,
    })

    const run = await workflow.createRun()
    const observation = observeRun(monitor, run, {
      source,
      guardedSteps: guardedStepIds(workflow),
      onEvent: recorder.record,
      onFinish: (outcome, verdicts) => {
        outcomes.push(outcome)
        terminal.push(...verdicts)
      },
    })

    const suspended = await run.start({ inputData: { amount: 5000 } })
    expect(suspended.status).toBe('suspended')
    expect(observation.settle(suspended)).toBeUndefined()

    const detail = findViolationDetail(suspended)
    const finished = await run.resume({
      step: 'transferFunds',
      resumeData: { [VIOLATION_KEY]: detail, proceed: true },
    })
    expect(finished.status).toBe('success')
    expect(observation.settle(finished)).toBe('completed')
    expect(outcomes).toEqual(['completed'])
    // The approval landed before the step ran, so the rule that forced the pause ends up satisfied.
    expect(terminal.map((verdict) => verdict.status)).toEqual(['satisfied'])

    const trace = readJsonlTrace(recorder.path)
    expect(recorder.path).toBe(join(workspace, 'run-fx-1.jsonl'))
    expect(trace.length).toBeGreaterThan(0)

    for (const [index, event] of trace.entries()) {
      expect(event.runId).toBe('run-fx-1')
      expect(event.seq).toBe(index)
      expect(typeof event.ts).toBe('number')
      expect(typeof event.kind).toBe('string')
    }

    const shape = trace.map((event) => `${event.kind}${event.name === undefined ? '' : ` ${event.name}`}`)
    expect(shape).toContain('step.start gatherBalance')
    expect(shape).toContain('step.finish gatherBalance')
    expect(shape).toContain('run.suspend')
    expect(shape).toContain('run.resume')
    expect(shape).toContain('step.start transferFunds')
    expect(shape).toContain('step.finish transferFunds')

    expect(shape.filter((entry) => entry === 'run.suspend')).toHaveLength(1)
    expect(shape.filter((entry) => entry === 'run.resume')).toHaveLength(1)
    expect(shape.indexOf('run.suspend')).toBeLessThan(shape.indexOf('run.resume'))
    expect(shape.indexOf('run.resume')).toBeLessThan(shape.indexOf('step.start transferFunds'))
  })

  it('replays to the same verdicts a batch check produces', async () => {
    const monitor = createMonitor({ rules: [SEC_01] })
    const source = createTraceSource({ runId: 'run-fx-2', now: () => 1_754_400_000_000 })
    const recorder = createJsonlRecorder({ dir: workspace, runId: source.runId })

    const workflow = guardWorkflow(monitor, buildWorkflow('fx-replay'), { source, onEvent: recorder.record })
    const run = await workflow.createRun()
    observeRun(monitor, run, { source, guardedSteps: guardedStepIds(workflow), onEvent: recorder.record })

    const suspended = await run.start({ inputData: { amount: 5000 } })
    await run.resume({
      step: 'transferFunds',
      resumeData: { [VIOLATION_KEY]: findViolationDetail(suspended), proceed: true },
    })

    const replayed = checkTrace({ rules: [SEC_01] }, readJsonlTrace(recorder.path))
    expect(replayed.at(-1)?.rule.id).toBe('SEC-01')
    expect(replayed.at(-1)?.status).toBe('satisfied')
  })

  it('records a run the guard never had to interrupt', async () => {
    const permissive: Rule = {
      id: 'OBS-01',
      description: 'dropTable never runs',
      formula: LTL.always(LTL.not(P.stepStart('dropTable'))),
    }
    const monitor = createMonitor({ rules: [permissive] })
    const source = createTraceSource({ runId: 'run-fx-3', now: () => 1_754_400_000_000 })
    const recorder = createJsonlRecorder({ dir: workspace, runId: source.runId })

    const workflow = guardWorkflow(monitor, buildWorkflow('fx-clean'), { source, onEvent: recorder.record })
    const run = await workflow.createRun()
    const observation = observeRun(monitor, run, {
      source,
      guardedSteps: guardedStepIds(workflow),
      onEvent: recorder.record,
    })

    const result = await run.start({ inputData: { amount: 5000 } })
    expect(result.status).toBe('success')
    expect(observation.settle(result)).toBe('completed')
    expect(observation.outcome).toBe('completed')

    const trace = readJsonlTrace(recorder.path)
    expect(trace.map((event) => `${event.kind} ${event.name ?? ''}`.trim())).toEqual([
      'step.start gatherBalance',
      'step.finish gatherBalance',
      'step.start transferFunds',
      'step.finish transferFunds',
      'run.finish',
    ])
    expect(checkTrace({ rules: [permissive] }, trace).at(-1)?.status).toBe('satisfied')
  })
})

describe('an unguarded suspension is a complete cycle in the trace', () => {
  it('emits run.resume when the suspended step starts again', async () => {
    // A resume is a run-level fact: with no guard in front of the step, the observer is the only thing positioned to see
    // it, and the human-approval preset reads the event it emits.
    const gate = createStep({
      id: 'gate',
      inputSchema: z.object({ n: z.number() }),
      outputSchema: z.object({ n: z.number() }),
      resumeSchema: z.object({ ok: z.boolean() }),
      execute: async ({ inputData, resumeData, suspend }) => {
        if ((resumeData as { ok?: boolean } | undefined)?.ok === true) return { n: inputData.n }
        return (await suspend({})) as unknown as { n: number }
      },
    })
    const workflow = createWorkflow({
      id: 'plain-gate',
      inputSchema: z.object({ n: z.number() }),
      outputSchema: z.object({ n: z.number() }),
    })
      .then(gate)
      .commit()
    new Mastra({ storage: new InMemoryStore(), workflows: { 'plain-gate': workflow }, logger: false })

    const monitor = createMonitor({ rules: [] })
    const events: TraceEvent[] = []
    const run = await workflow.createRun()
    const observation = observeRun(monitor, run, {
      source: createTraceSource({ runId: 'plain-gate-run', now: () => 0 }),
      onEvent: (event) => events.push(event),
    })

    const suspended = await run.start({ inputData: { n: 1 } })
    expect(suspended.status).toBe('suspended')
    const finished = await run.resume({ step: 'gate', resumeData: { ok: true } })
    observation.settle(finished)

    expect(events.map((event) => `${event.kind} ${event.name ?? ''}`.trim())).toEqual([
      'step.start gate',
      'run.suspend',
      'run.resume',
      'step.start gate',
      'step.finish gate',
      'run.finish',
    ])
    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index))
  })
})

describe('the observer stays out of the guards way', () => {
  it('emits no step events for steps a guard already covers', async () => {
    const monitor = createMonitor({ rules: [] })
    const source = createTraceSource({ runId: 'run-fx-4', now: () => 0 })
    const seen: TraceEvent[] = []

    const workflow = guardWorkflow(monitor, buildWorkflow('fx-nodupes'), {
      source,
      onEvent: (event) => seen.push(event),
    })
    const run = await workflow.createRun()
    observeRun(monitor, run, {
      source,
      guardedSteps: guardedStepIds(workflow),
      onEvent: (event) => seen.push(event),
    })

    await run.start({ inputData: { amount: 5000 } })

    const starts = seen.filter((event) => event.kind === 'step.start' && event.name === 'transferFunds')
    expect(starts).toHaveLength(1)
    expect(new Set(seen.map((event) => event.seq)).size).toBe(seen.length)
    expect(seen.map((event) => event.seq)).toEqual(seen.map((_, index) => index))
  })
})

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
