import { useCallback, useEffect, useRef, useState } from 'react'
import type { RunOutcome, TraceEvent, VerdictEvent } from './artifact.js'
import { apiUrl } from './load.js'
import type { RefusedCall } from './scenario.js'
import type { Session } from './session.js'

export type LiveHealth = {
  live: boolean
  model?: string
  reason?: string
}

/** What the server sends down the stream. Anything unrecognised is ignored rather than treated as an error. */
type Message =
  | { type: 'hello'; runId: string }
  | { type: 'event'; event: TraceEvent }
  | { type: 'verdict'; verdicts: VerdictEvent[] }
  | { type: 'refusal'; refusal: RefusedCall }
  | { type: 'suspend'; message: string; ruleIds: string[] }
  | { type: 'resumed' }
  | { type: 'done'; outcome: RunOutcome }
  | { type: 'error'; message: string }

const OFFLINE: LiveHealth = {
  live: false,
  reason: 'no live server — replay only. Run `pnpm demo:live` from a checkout with ANTHROPIC_API_KEY set.',
}

/**
 * Whether a live server is reachable, and whether it has a key.
 *
 * The deployed page is a static build with nothing behind it, so this is expected to fail there. Failing quietly and saying
 * why is the whole behaviour: live mode is an invitation, not a broken button.
 *
 * An instance with no live controls to enable does not ask. Otherwise every documentation page carrying an embedded run
 * would spend a request, and a 404, discovering something it was never going to offer.
 */
export function useLiveHealth(enabled = true): LiveHealth | undefined {
  const [health, setHealth] = useState<LiveHealth | undefined>(undefined)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    fetch(apiUrl('api/health'))
      .then((response) => (response.ok ? (response.json() as Promise<LiveHealth>) : OFFLINE))
      .catch(() => OFFLINE)
      .then((result) => {
        if (!cancelled) setHealth(result)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [enabled])

  return health
}

export type LiveRun = {
  session: Session | undefined
  start: (definitionId: string) => void
  answer: (proceed: boolean) => void
  stop: () => void
}

/** Drives one live run over the event stream, assembling the same session shape a replay produces. */
export function useLiveRun(): LiveRun {
  const [session, setSession] = useState<Session | undefined>(undefined)
  const stream = useRef<EventSource | undefined>(undefined)
  const runId = useRef<string | undefined>(undefined)

  const stop = useCallback(() => {
    stream.current?.close()
    stream.current = undefined
  }, [])

  useEffect(() => stop, [stop])

  const start = useCallback(
    (definitionId: string) => {
      stop()
      const opened: Session = {
        mode: 'live',
        runId: 'live',
        definitionId,
        description: 'a run happening now, against a real model',
        events: [],
        verdicts: [],
        refusals: [],
        status: 'running',
      }
      setSession(opened)

      const source = new EventSource(apiUrl(`api/runs?definition=${encodeURIComponent(definitionId)}`))
      stream.current = source

      source.onmessage = (message) => {
        let parsed: Message
        try {
          parsed = JSON.parse(message.data as string) as Message
        } catch {
          return
        }

        setSession((current) => {
          if (current === undefined) return current
          switch (parsed.type) {
            case 'hello':
              runId.current = parsed.runId
              return { ...current, runId: parsed.runId }
            case 'event':
              return { ...current, events: [...current.events, parsed.event] }
            case 'verdict':
              return { ...current, verdicts: [...current.verdicts, ...parsed.verdicts] }
            case 'refusal':
              return { ...current, refusals: [...current.refusals, parsed.refusal] }
            case 'suspend':
              return {
                ...current,
                status: 'suspended',
                pause: { message: parsed.message, ruleIds: parsed.ruleIds },
              }
            case 'resumed': {
              const { pause: _pause, ...rest } = current
              return { ...rest, status: 'running' }
            }
            case 'done':
              return { ...current, status: 'done', outcome: parsed.outcome }
            case 'error':
              return { ...current, status: 'failed', problem: parsed.message }
            default:
              return current
          }
        })

        if (parsed.type === 'done' || parsed.type === 'error') stop()
      }

      source.onerror = () => {
        setSession((current) =>
          current === undefined || current.status === 'done'
            ? current
            : { ...current, status: 'failed', problem: 'the live stream closed unexpectedly' },
        )
        stop()
      }
    },
    [stop],
  )

  const answer = useCallback((proceed: boolean) => {
    const id = runId.current
    if (id === undefined) return
    void fetch(apiUrl(`api/runs/${encodeURIComponent(id)}/resume`), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proceed }),
    }).catch(() => undefined)
  }, [])

  return { session, start, answer, stop }
}
