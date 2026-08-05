export type TraceEventKind =
  | 'tool.call'
  | 'tool.result'
  | 'step.start'
  | 'step.finish'
  | 'run.suspend'
  | 'run.resume'
  | 'run.finish'
  | 'agent.message'

export type TraceEvent = {
  runId: string
  /** Total order within a run; LTL time advances one tick per event. */
  seq: number
  ts: number
  kind: TraceEventKind
  /** Tool or step identifier. */
  name?: string
  /** Validated arguments at `tool.call`; output at `tool.result` and `step.finish`. */
  payload?: unknown
  /** Adapter enrichment such as `payloadHash`; opaque to core. */
  meta?: Record<string, unknown>
}
