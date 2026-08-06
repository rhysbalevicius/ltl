import type { Definition } from './scenario.js'
import { nodeOf } from './scenario.js'
import type { NodeRun } from './runState.js'
import type { Session } from './session.js'
import { refusalsAt, verdictsAt } from './session.js'
import { STATUS_TEXT } from './status.js'

export type InspectorProps = {
  definition: Definition
  session: Session
  seq: number
  /** The node the graph is focused on, which is the one whose payload is worth reading. */
  nodeId?: string
  run?: NodeRun
  /** Stack the two readings rather than setting them side by side, for a rail too narrow to hold both. */
  stacked?: boolean
  onAnswer?: (proceed: boolean) => void
}

function preview(payload: unknown): string {
  if (payload === undefined) return '—'
  const text = JSON.stringify(payload)
  return text.length > 220 ? `${text.slice(0, 219)}…` : text
}

/**
 * What happened at this event, and what the guard did about it.
 *
 * The interesting case is the one with no event at all: a refused call never entered the trace, so the only record that the
 * responder tried is the decision the guard made. Showing it here beside the events is how a reader sees that enforcement
 * erases its own evidence, which is the reason a rule that is only observing is the one CI can catch.
 */
export function Inspector({ definition, session, seq, nodeId, run, stacked = false, onAnswer }: InspectorProps) {
  const event = session.events[seq]
  const verdicts = verdictsAt(session, seq)
  const refusals = refusalsAt(session, seq)
  const node = nodeId === undefined ? undefined : nodeOf(definition, nodeId)

  return (
    <div
      className={`flex min-h-0 flex-1 overflow-y-auto px-4 py-3 ${stacked ? 'flex-col gap-3' : 'gap-6'}`}
    >
      <div className={stacked ? 'min-w-0 shrink-0' : 'min-w-0 flex-1'}>
        <span className="silkscreen">event {seq}</span>
        {event === undefined ? (
          <p className="mt-1 text-read text-dim">nothing recorded at this position</p>
        ) : (
          <>
            <p className="mt-1 text-rule text-ink">
              {event.kind}
              {event.name === undefined ? '' : ` ${event.name}`}
            </p>
            <p className="mt-1 text-micro break-words text-dim">{preview(event.payload)}</p>
          </>
        )}

        {node !== undefined && (
          <p className="mt-2 text-micro text-dim">
            <span className="text-ink">{node.label}</span>
            {run === undefined ? '' : ` · ${run.state}`}
            {run !== undefined && run.visits > 1 ? ` · entered ${run.visits} times` : ''}
            {node.note === undefined ? '' : ` — ${node.note}`}
          </p>
        )}
      </div>

      <div className={stacked ? 'min-w-0 shrink-0' : 'min-w-0 flex-1'}>
        <span className="silkscreen">verdicts here</span>
        {verdicts.length === 0 && refusals.length === 0 ? (
          <p className="mt-1 text-read text-dim">no rule changed its mind</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {verdicts.map((verdict, index) => (
              <li key={`${verdict.rule.id}-${index}`} className="text-micro">
                <span className="text-ink">{verdict.rule.id}</span>{' '}
                <span className={STATUS_TEXT[verdict.status]}>{verdict.status}</span>
                {verdict.cause === undefined ? '' : ` — ${verdict.cause.subformula}`}
              </li>
            ))}
            {refusals.map((refusal, index) => (
              <li key={`refusal-${index}`} className="text-micro text-violated">
                {refusal.action} · {refusal.message}
                <span className="block text-dim">
                  the call never happened, so it left no event — only this decision
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {session.pause !== undefined && onAnswer !== undefined && (
        <div className="w-64 shrink-0 border-l border-edge pl-4">
          <span className="silkscreen text-pending">waiting for a human</span>
          <p className="mt-1 text-micro leading-snug text-dim">{session.pause.message}</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="silkscreen border border-satisfied px-3 py-1 text-satisfied hover:bg-satisfied/10"
              onClick={() => onAnswer(true)}
            >
              approve
            </button>
            <button
              type="button"
              className="silkscreen border border-violated px-3 py-1 text-violated hover:bg-violated/10"
              onClick={() => onAnswer(false)}
            >
              decline
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
