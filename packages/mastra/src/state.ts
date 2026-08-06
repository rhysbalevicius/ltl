import type { TraceEvent } from '@rhysbalevicius/ltl-core'
import { payloadHash } from './trace.js'

type StepRecord = {
  status?: string
  payload?: unknown
  output?: unknown
  startedAt?: number
  endedAt?: number
  suspendedAt?: number
  resumedAt?: number
}

type Draft = Omit<TraceEvent, 'runId' | 'seq'>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function draftsOf(id: string, step: StepRecord, fallbackTs: number): Draft[] {
  const drafts: Draft[] = []
  const startedAt = typeof step.startedAt === 'number' ? step.startedAt : fallbackTs

  const start: Draft = { ts: startedAt, kind: 'step.start', name: id }
  if (step.payload !== undefined) start.payload = step.payload
  start.meta = { payloadHash: payloadHash(step.payload) }
  drafts.push(start)

  if (typeof step.suspendedAt === 'number') {
    drafts.push({ ts: step.suspendedAt, kind: 'run.suspend', payload: { step: id } })
  }
  if (typeof step.resumedAt === 'number') {
    drafts.push({ ts: step.resumedAt, kind: 'run.resume', payload: { step: id } })
  }
  if (step.status === 'success' || step.status === 'skipped') {
    const finish: Draft = {
      ts: typeof step.endedAt === 'number' ? step.endedAt : startedAt,
      kind: 'step.finish',
      name: id,
    }
    if (step.output !== undefined) finish.payload = step.output
    drafts.push(finish)
  }

  return drafts
}

/** Run statuses that close a trace, spelled the way `run.finish` payloads carry them. */
const CLOSED: ReadonlySet<string> = new Set(['success', 'failed', 'canceled', 'bailed', 'tripwire'])

/**
 * Reconstructs a partial trace from a workflow run's persisted state, for after-the-fact inspection of suspended and
 * finished runs.
 *
 * The snapshot records what each step reported — start, suspension, resumption, completion, with timestamps — but not the
 * global interleaving, so events are ordered by their recorded timestamps with each step's own events kept in order. The
 * result is a well-formed trace, not a verbatim one: a run recorded live by the guards is always the better evidence, and
 * this loader exists for the runs nothing was watching. A terminal run status closes the trace with `run.finish`; a
 * suspended or running snapshot yields an open trace, which downstream checking reads as an incomplete recording.
 *
 * Accepts a `WorkflowRunState` as storage returns it, or anything carrying one under a `snapshot` key.
 */
export function fromWorkflowState(state: unknown): TraceEvent[] {
  const root = isRecord(state) && isRecord(state['snapshot']) ? state['snapshot'] : state
  if (!isRecord(root)) return []

  const runId = typeof root['runId'] === 'string' ? root['runId'] : ''
  const fallbackTs = typeof root['timestamp'] === 'number' ? root['timestamp'] : 0
  const context = isRecord(root['context']) ? root['context'] : {}

  const drafts: Draft[] = []
  for (const [id, value] of Object.entries(context)) {
    if (id === 'input' || !isRecord(value)) continue
    drafts.push(...draftsOf(id, value as StepRecord, fallbackTs))
  }

  // A stable sort keyed on the timestamp alone: same-instant events keep the per-step order they were drafted in.
  const ordered = drafts
    .map((draft, index) => [draft, index] as const)
    .sort((a, b) => a[0].ts - b[0].ts || a[1] - b[1])
    .map(([draft]) => draft)

  const status = typeof root['status'] === 'string' ? root['status'] : undefined
  if (status !== undefined && CLOSED.has(status)) {
    const last = ordered.at(-1)
    ordered.push({ ts: Math.max(fallbackTs, last?.ts ?? 0), kind: 'run.finish', payload: { status } })
  }

  return ordered.map((draft, seq) => ({ runId, seq, ...draft }))
}
