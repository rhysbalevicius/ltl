import { createHash, randomUUID } from 'node:crypto'
import type { TraceEvent, TraceEventKind } from '@rhysbalevicius/ltl-core'

/** Stable stringification with sorted keys, so two payloads differing only in key order hash alike. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined'
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
}

/** The digest the native repetition checks key on. Attached at wrap time, where the validated arguments are in hand. */
export function payloadHash(payload: unknown): string {
  return `sha256:${createHash('sha256').update(canonical(payload)).digest('hex').slice(0, 32)}`
}

export type TraceSourceOptions = {
  runId?: string
  now?: () => number
}

/**
 * Numbers and timestamps the events of one run.
 *
 * `seq` is the engine's clock, so it has to advance once per event and never restart mid-run; keeping it here rather than
 * reading it from the host means a guard emits a well-ordered trace whether or not a workflow is driving it. Builders draft an
 * event at the current position without advancing, and `commit` advances — so a candidate that is refused, and therefore never
 * happened, leaves no hole in the numbering.
 */
export interface TraceSource {
  readonly runId: string
  readonly seq: number
  /** Advances the clock. A drafted event that is never committed — a refused call — leaves no gap in the numbering. */
  commit(event: TraceEvent): TraceEvent
  event(kind: TraceEventKind, name?: string, payload?: unknown, meta?: Record<string, unknown>): TraceEvent
  toolCall(name: string, payload: unknown): TraceEvent
  toolResult(name: string, payload: unknown): TraceEvent
  stepStart(name: string, payload: unknown): TraceEvent
  stepFinish(name: string, payload: unknown): TraceEvent
  lifecycle(kind: 'run.suspend' | 'run.resume' | 'run.finish', payload?: unknown): TraceEvent
  agentMessage(payload: unknown): TraceEvent
}

export function createTraceSource(options: TraceSourceOptions = {}): TraceSource {
  const runId = options.runId ?? randomUUID()
  const now = options.now ?? (() => Date.now())
  let seq = 0

  const event = (
    kind: TraceEventKind,
    name?: string,
    payload?: unknown,
    meta?: Record<string, unknown>,
  ): TraceEvent => {
    const built: TraceEvent = { runId, seq, ts: now(), kind }
    if (name !== undefined) built.name = name
    if (payload !== undefined) built.payload = payload
    if (meta !== undefined) built.meta = meta
    return built
  }

  return {
    runId,
    get seq() {
      return seq
    },
    commit: (built) => {
      seq += 1
      return built
    },
    event,
    toolCall: (name, payload) => event('tool.call', name, payload, { payloadHash: payloadHash(payload) }),
    toolResult: (name, payload) => event('tool.result', name, payload),
    stepStart: (name, payload) => event('step.start', name, payload, { payloadHash: payloadHash(payload) }),
    stepFinish: (name, payload) => event('step.finish', name, payload),
    lifecycle: (kind, payload) => event(kind, undefined, payload),
    agentMessage: (payload) => event('agent.message', undefined, payload),
  }
}
