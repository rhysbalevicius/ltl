import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Mastra } from '@mastra/core'
import { InMemoryStore } from '@mastra/core/storage'
import { createStep, createWorkflow } from '@mastra/core/workflows'
import { createMonitor } from '@rhysbalevicius/ltl-core'
import type { TraceEvent } from '@rhysbalevicius/ltl-core'
import { z } from 'zod'
import { afterAll, describe, expect, it } from 'vitest'
import {
  createTraceSource,
  guardedStepIds,
  guardStep,
  guardWorkflow,
  observeRun,
  VIOLATION_KEY,
  widenSchema,
} from '../src/index.js'
import { createJsonlRecorder, readJsonlTrace } from '../src/testing.js'

const workspace = mkdtempSync(join(tmpdir(), 'ltl-adapter-'))

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true })
})

function shapeOf(events: readonly TraceEvent[]): string[] {
  return events.map((event) => `${event.kind}${event.name === undefined ? '' : ` ${event.name}`}`)
}

function doubling(id: string) {
  const first = createStep({
    id: 'first',
    inputSchema: z.object({ n: z.number() }),
    outputSchema: z.object({ n: z.number() }),
    execute: async ({ inputData }) => ({ n: inputData.n }),
  })

  const second = createStep({
    id: 'second',
    inputSchema: z.object({ m: z.number() }),
    outputSchema: z.object({ m: z.number() }),
    execute: async ({ inputData }) => ({ m: inputData.m }),
  })

  const workflow = createWorkflow({
    id,
    inputSchema: z.object({ n: z.number() }),
    outputSchema: z.object({ m: z.number() }),
  })
    .then(first)
    .map(async ({ inputData }: { inputData: { n: number } }) => ({ m: inputData.n * 2 }))
    .then(second)
    .commit()

  new Mastra({ storage: new InMemoryStore(), workflows: { [id]: workflow }, logger: false })
  return workflow
}

describe('the observer reports each step once', () => {
  it('does not turn one step into two finishes', async () => {
    // The engine announces a step's outcome and then its bookkeeping, so a naive mapping counts every step twice — and a rule
    // over call counts would fire at half the real budget.
    const monitor = createMonitor({ rules: [] })
    const source = createTraceSource({ runId: 'run-once', now: () => 0 })
    const seen: TraceEvent[] = []

    const run = await doubling('adapter-once').createRun()
    observeRun(monitor, run, { source, onEvent: (event) => seen.push(event) })
    await run.start({ inputData: { n: 3 } })

    expect(shapeOf(seen).filter((entry) => entry === 'step.finish first')).toHaveLength(1)
    expect(shapeOf(seen).filter((entry) => entry === 'step.finish second')).toHaveLength(1)
  })

  it('keeps the run ordered as start, finish, start, finish', async () => {
    const monitor = createMonitor({ rules: [] })
    const source = createTraceSource({ runId: 'run-order', now: () => 0 })
    const seen: TraceEvent[] = []

    const run = await doubling('adapter-order').createRun()
    observeRun(monitor, run, { source, onEvent: (event) => seen.push(event) })
    await run.start({ inputData: { n: 3 } })

    const named = shapeOf(seen).filter((entry) => entry.endsWith(' first') || entry.endsWith(' second'))
    expect(named).toEqual(['step.start first', 'step.finish first', 'step.start second', 'step.finish second'])
  })
})

describe('how a run is judged to have ended', () => {
  type Watcher = (chunk: unknown) => void

  function fakeRun() {
    let watcher: Watcher | undefined
    let detached = false
    return {
      run: { runId: 'fake', watch: (callback: Watcher) => { watcher = callback; return () => { detached = true } } },
      emit: (chunk: unknown) => watcher?.(chunk),
      get detached() {
        return detached
      },
    }
  }

  function observing(fake: ReturnType<typeof fakeRun>) {
    const monitor = createMonitor({ rules: [] })
    const outcomes: string[] = []
    const observation = observeRun(monitor, fake.run, {
      source: createTraceSource({ runId: 'fake', now: () => 0 }),
      onFinish: (outcome) => outcomes.push(outcome),
    })
    return { observation, outcomes }
  }

  const ENDINGS = [
    ['success', 'completed'],
    ['failed', 'errored'],
    ['bailed', 'canceled'],
    ['tripwire', 'canceled'],
  ] as const

  it.each(ENDINGS)('reads %s as %s', (status, expected) => {
    const fake = fakeRun()
    const { observation, outcomes } = observing(fake)

    fake.emit({ type: 'workflow-finish', payload: { workflowStatus: status } })

    expect(observation.outcome).toBe(expected)
    expect(outcomes).toEqual([expected])
    expect(fake.detached).toBe(true)
  })

  it('reads a cancellation chunk with no status at all', () => {
    const fake = fakeRun()
    const { observation } = observing(fake)
    fake.emit({ type: 'workflow-canceled', payload: {} })
    expect(observation.outcome).toBe('canceled')
  })

  it('stays open on a status that is not an ending', () => {
    const fake = fakeRun()
    const { observation, outcomes } = observing(fake)

    fake.emit({ type: 'workflow-finish', payload: { workflowStatus: 'suspended' } })
    fake.emit({ type: 'workflow-finish', payload: { workflowStatus: 'running' } })

    expect(observation.outcome).toBeUndefined()
    expect(outcomes).toEqual([])
    expect(fake.detached).toBe(false)
  })

  it('closes once, even if the engine says so twice', () => {
    const fake = fakeRun()
    const { observation, outcomes } = observing(fake)

    fake.emit({ type: 'workflow-finish', payload: { workflowStatus: 'success' } })
    fake.emit({ type: 'workflow-finish', payload: { workflowStatus: 'failed' } })
    expect(observation.settle({ status: 'failed' })).toBe('completed')

    expect(outcomes).toEqual(['completed'])
    expect(observation.events.filter((event) => event.kind === 'run.finish')).toHaveLength(1)
  })

  it('is closed by the caller when the stream never says', () => {
    const fake = fakeRun()
    const { observation, outcomes } = observing(fake)

    expect(observation.settle({ nothing: true })).toBeUndefined()
    expect(observation.settle({ status: 'failed' })).toBe('errored')
    expect(outcomes).toEqual(['errored'])
  })

  it('stops watching without deciding an outcome', () => {
    const fake = fakeRun()
    const { observation } = observing(fake)
    observation.stop()
    expect(fake.detached).toBe(true)
    expect(observation.outcome).toBeUndefined()
  })
})

describe('a step the guard cannot reach is left to the observer', () => {
  it('keeps mapping steps in the trace', async () => {
    // A mapping step is registered in the step map but executed from the graph as a declaration, so wrapping the map entry
    // guards nothing. Reporting it as guarded would silence the only thing that can see it.
    const monitor = createMonitor({ rules: [] })
    const source = createTraceSource({ runId: 'run-mapped', now: () => 0 })
    const seen: TraceEvent[] = []

    const workflow = guardWorkflow(monitor, doubling('adapter-mapped'), {
      source,
      onEvent: (event) => seen.push(event),
    })
    const mappingId = Object.keys(workflow.steps).find((id) => id.startsWith('mapping_'))
    expect(mappingId).toBeDefined()
    expect(guardedStepIds(workflow)).toEqual(['first', 'second'])

    const run = await workflow.createRun()
    observeRun(monitor, run, { source, guardedSteps: guardedStepIds(workflow), onEvent: (event) => seen.push(event) })
    await run.start({ inputData: { n: 3 } })

    expect(shapeOf(seen)).toEqual([
      'step.start first',
      'step.finish first',
      `step.start ${mappingId}`,
      `step.finish ${mappingId}`,
      'step.start second',
      'step.finish second',
    ])
    expect(seen.map((event) => event.seq)).toEqual(seen.map((_, index) => index))
  })

  it('falls back to the step map for a workflow with no graph', () => {
    expect(guardedStepIds({ steps: { a: {}, b: {} } })).toEqual(['a', 'b'])
  })
})

describe('widening a schema admits one variant, not everything', () => {
  const VARIANT = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }

  function numberSchema(jsonSchema?: () => Record<string, unknown>): unknown {
    return {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value: unknown) =>
          typeof value === 'number' ? { value } : { issues: [{ message: 'expected a number' }] },
        ...(jsonSchema === undefined ? {} : { jsonSchema: { input: jsonSchema, output: jsonSchema } }),
      },
    }
  }

  function run(schema: unknown, value: unknown): unknown {
    return (schema as { '~standard': { validate: (value: unknown) => unknown } })['~standard'].validate(value)
  }

  it('still accepts what the original accepted', () => {
    expect(run(widenSchema(numberSchema(), VARIANT), 7)).toEqual({ value: 7 })
  })

  it('accepts the variant the original rejects', () => {
    expect(run(widenSchema(numberSchema(), VARIANT), { ok: true })).toEqual({ value: { ok: true } })
  })

  it('still rejects a value that is neither', () => {
    const result = run(widenSchema(numberSchema(), VARIANT), { nonsense: 1 }) as { issues?: unknown[] }
    expect(result.issues).toEqual([{ message: 'expected a number' }])
  })

  it('rejects asynchronously too', async () => {
    const asyncSchema = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: async (value: unknown) =>
          typeof value === 'number' ? { value } : { issues: [{ message: 'expected a number' }] },
      },
    }
    await expect(run(widenSchema(asyncSchema, VARIANT), 'no')).resolves.toEqual({
      issues: [{ message: 'expected a number' }],
    })
    await expect(run(widenSchema(asyncSchema, VARIANT), { ok: false })).resolves.toEqual({ value: { ok: false } })
  })

  it('honours an explicit variant predicate over the required keys', () => {
    const widened = widenSchema(numberSchema(), VARIANT, (value) => value === 'passphrase')
    expect(run(widened, 'passphrase')).toEqual({ value: 'passphrase' })
    expect((run(widened, { ok: true }) as { issues?: unknown[] }).issues).toBeDefined()
  })

  it('accepts anything when the step declared no schema at all', () => {
    expect(run(widenSchema(undefined, VARIANT), 'anything')).toEqual({ value: 'anything' })
  })

  it('offers both branches to a caller reading the json schema', () => {
    const base = { type: 'number' }
    const widened = widenSchema(numberSchema(() => base), VARIANT)
    const converted = (widened as { '~standard': { jsonSchema: { input: (o: unknown) => unknown } } })[
      '~standard'
    ].jsonSchema.input({})
    expect(converted).toEqual({ anyOf: [base, VARIANT] })
  })

  it('does not claim the variant is the only thing allowed when conversion fails', () => {
    const widened = widenSchema(
      numberSchema(() => {
        throw new Error('cannot convert')
      }),
      VARIANT,
    )
    const converted = (widened as { '~standard': { jsonSchema: { input: (o: unknown) => unknown } } })[
      '~standard'
    ].jsonSchema.input({})
    expect(converted).toEqual({})
  })
})

describe('a guarded step keeps its own resume contract', () => {
  const monitor = createMonitor({ rules: [] })
  const step = guardStep(
    monitor,
    createStep({
      id: 'askName',
      inputSchema: z.object({ n: z.number() }),
      outputSchema: z.object({ n: z.number() }),
      resumeSchema: z.object({ who: z.string() }),
      execute: async ({ inputData }) => ({ n: inputData.n }),
    }),
    { source: createTraceSource({ runId: 'run-schema', now: () => 0 }) },
  )

  const validate = (value: unknown): unknown =>
    (step.resumeSchema as { '~standard': { validate: (value: unknown) => unknown } })['~standard'].validate(value)

  it('still accepts what the step asked for', () => {
    expect(validate({ who: 'rhys' })).toMatchObject({ value: { who: 'rhys' } })
  })

  it('accepts the guards own approval payload', () => {
    const payload = { [VIOLATION_KEY]: { message: 'blocked', violations: [] }, proceed: true }
    expect(validate(payload)).toMatchObject({ value: payload })
  })

  it('still rejects a payload that is neither', () => {
    expect(validate({ who: 42 })).toHaveProperty('issues')
  })

  it('describes the approval payload as a sibling of the step own schema', () => {
    const converted = (
      step.resumeSchema as { '~standard': { jsonSchema: { input: (options: unknown) => Record<string, unknown> } } }
    )['~standard'].jsonSchema.input({})
    const variant = (converted['anyOf'] as Record<string, unknown>[])[1] as {
      properties: Record<string, Record<string, unknown>>
    }
    expect(Object.keys(variant.properties)).toEqual([VIOLATION_KEY, 'proceed'])
    expect(Object.keys(variant.properties[VIOLATION_KEY]?.['properties'] as object)).toEqual([
      'message',
      'violations',
    ])
  })
})

describe('reading back a trace that was cut off mid-write', () => {
  it('keeps the prefix that was fully written', () => {
    const path = join(workspace, 'truncated.jsonl')
    const events: TraceEvent[] = [
      { runId: 'r', seq: 0, ts: 0, kind: 'tool.call', name: 'search' },
      { runId: 'r', seq: 1, ts: 1, kind: 'tool.result', name: 'search' },
    ]
    writeFileSync(path, `${events.map((event) => JSON.stringify(event)).join('\n')}\n{"runId":"r","seq":2,"ts`)

    expect(readJsonlTrace(path)).toEqual(events)
  })

  it('still refuses a trace that is corrupt in the middle', () => {
    const path = join(workspace, 'corrupt.jsonl')
    writeFileSync(path, '{"runId":"r","seq":0,"ts":0,"kind":"tool.call"}\nnot json at all\n{"runId":"r","seq":2}\n')

    expect(() => readJsonlTrace(path)).toThrow()
  })

  it('reads a trace the recorder wrote in full', () => {
    const recorder = createJsonlRecorder({ dir: workspace, runId: 'whole' })
    const event: TraceEvent = { runId: 'whole', seq: 0, ts: 0, kind: 'run.finish' }
    recorder.record(event)

    expect(readJsonlTrace(recorder.path)).toEqual([event])
  })
})
