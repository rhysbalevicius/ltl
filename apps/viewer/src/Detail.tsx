import type { TraceEvent, VerdictStatus } from './artifact.js'
import { fragmentsOf, highlight } from './highlight.js'
import type { Lane } from './lanes.js'
import { countdownAt, segmentAt } from './lanes.js'

const TEXT: Readonly<Record<VerdictStatus, string>> = {
  satisfied: 'text-satisfied',
  pending: 'text-pending',
  violated: 'text-violated',
  unresolved: 'text-unresolved',
}

function Rule({ lane, seq }: { lane: Lane; seq: number }) {
  const segment = segmentAt(lane, seq)
  const status = segment?.status ?? 'satisfied'
  const remaining = segment === undefined ? undefined : countdownAt(segment, seq)
  const blamed = status === 'violated' ? lane.cause?.cause?.subformula : undefined
  const fragments = fragmentsOf(highlight(lane.rule, blamed))

  return (
    <div className="grid grid-cols-[8rem_5.5rem_1fr] items-baseline gap-x-3 py-[3px]">
      <span className={`truncate text-read ${status === 'satisfied' ? 'text-dim' : 'text-ink'}`}>{lane.rule.id}</span>
      <span className={`silkscreen ${TEXT[status]}`}>
        {status}
        {remaining === undefined ? '' : ` ${remaining}`}
        {segment?.leaning === undefined || status !== 'pending' ? '' : segment.leaning === 'satisfy' ? ' ↗' : ' ↘'}
      </span>
      <span className="truncate text-rule text-dim">
        {fragments.map((fragment, index) => (
          <span
            key={index}
            className={fragment.blamed ? 'bg-violated/25 text-violated underline decoration-violated/60' : ''}
          >
            {fragment.text}
          </span>
        ))}
      </span>
    </div>
  )
}

export type DetailProps = {
  lanes: readonly Lane[]
  seq: number
  event: TraceEvent | undefined
  /** The first event's timestamp, so the reading is time into the run rather than a wall clock. */
  startedAt: number | undefined
  hasTrace: boolean
  lastSeq: number
  onSeq: (seq: number) => void
}

/** Milliseconds into the run, which is the only reading of a timestamp anyone wants while reading a trace. */
function elapsed(ts: number, startedAt: number): string {
  const ms = ts - startedAt
  if (ms < 1000) return `+${ms}ms`
  return `+${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`
}

/**
 * What the cursor is reading: the event under it, and where every rule stood at that moment.
 *
 * A verdict stream records the events that broke something, not the whole run, so an event nobody objected to has no payload
 * to show unless the trace was loaded beside the artifacts. That absence is stated rather than left as an empty box.
 */
export function Detail({ lanes, seq, event, startedAt, hasTrace, lastSeq, onSeq }: DetailProps) {
  const payload = event?.payload
  const meta = event?.meta

  return (
    <section className="flex min-h-0 flex-1 bg-panel">
      <div className="flex w-[19rem] shrink-0 flex-col gap-2 border-r border-edge p-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="text-dim hover:text-ink disabled:opacity-30"
            onClick={() => onSeq(Math.max(0, seq - 1))}
            disabled={seq === 0}
            aria-label="Previous event"
          >
            ◄
          </button>
          <span className="text-title leading-none">{seq}</span>
          <button
            type="button"
            className="text-dim hover:text-ink disabled:opacity-30"
            onClick={() => onSeq(Math.min(lastSeq, seq + 1))}
            disabled={seq === lastSeq}
            aria-label="Next event"
          >
            ►
          </button>
          <span className="silkscreen">of {lastSeq}</span>
          {event !== undefined && startedAt !== undefined && (
            <span className="silkscreen ml-auto">{elapsed(event.ts, startedAt)}</span>
          )}
        </div>

        <div className="text-read text-ink">
          {event === undefined ? (
            <span className="text-dim">
              {hasTrace ? 'no event recorded here' : 'load the trace file for event detail'}
            </span>
          ) : (
            <>
              <span>{event.kind}</span>
              {event.name !== undefined && <span className="text-dim"> {event.name}</span>}
            </>
          )}
        </div>

        {payload !== undefined && (
          <div className="min-h-0 flex-1 overflow-auto">
            <div className="silkscreen mb-1">payload</div>
            <pre className="text-read whitespace-pre-wrap text-ink/90">{JSON.stringify(payload, null, 1)}</pre>
          </div>
        )}

        {meta !== undefined && (
          <div className="shrink-0 overflow-auto">
            <div className="silkscreen mb-1">meta</div>
            <pre className="text-micro whitespace-pre-wrap text-dim">{JSON.stringify(meta, null, 1)}</pre>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3">
        <div className="silkscreen mb-2">rules at this event</div>
        {lanes.map((lane) => (
          <Rule key={lane.rule.id} lane={lane} seq={seq} />
        ))}
      </div>
    </section>
  )
}
