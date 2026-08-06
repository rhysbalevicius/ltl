import { useMemo } from 'react'
import type { Lane } from './lanes.js'
import type { Session } from './session.js'
import { STATUS_COLOUR, worstAt } from './status.js'

export type TransportProps = {
  session: Session
  lanes: readonly Lane[]
  seq: number
  playing: boolean
  onSeq: (seq: number) => void
  onPlay: (playing: boolean) => void
}

const CONTROL = 'silkscreen border border-edge px-2 py-1 text-ink hover:bg-rail disabled:opacity-30'

/**
 * One row, not one per rule.
 *
 * A lane per rule answers "which rule, and when" at the cost of a grid a reader has to learn. The graph already says which
 * rule — the chips are beside the steps they constrain — so all that is left for the time axis is *when*, and that is one
 * tick per event coloured by the worst any rule is doing at it. The place to look is the tick that changes colour.
 */
export function Transport({ session, lanes, seq, playing, onSeq, onPlay }: TransportProps) {
  const lastSeq = Math.max(0, session.events.length - 1)

  const ticks = useMemo(
    () =>
      Array.from({ length: session.events.length }, (_, position) => ({
        seq: position,
        status: worstAt(lanes, position),
        refused: session.refusals.some((refusal) => refusal.seq === position),
      })),
    [lanes, session.events.length, session.refusals],
  )

  const event = session.events[seq]
  const elapsed =
    event === undefined || session.events[0] === undefined
      ? undefined
      : `${((event.ts - session.events[0].ts) / 1000).toFixed(0)}s`

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-edge bg-panel px-4 py-2">
      <div className="flex items-center gap-1">
        <button type="button" className={CONTROL} onClick={() => onSeq(0)} disabled={seq === 0}>
          ⏮
        </button>
        <button type="button" className={CONTROL} onClick={() => onSeq(seq - 1)} disabled={seq === 0}>
          ◀
        </button>
        <button
          type="button"
          className={CONTROL}
          onClick={() => onPlay(!playing)}
          disabled={session.events.length === 0 || (session.mode === 'live' && session.status === 'running')}
        >
          {playing ? '❙❙' : '▶'}
        </button>
        <button type="button" className={CONTROL} onClick={() => onSeq(seq + 1)} disabled={seq >= lastSeq}>
          ▶❙
        </button>
        <button type="button" className={CONTROL} onClick={() => onSeq(lastSeq)} disabled={seq >= lastSeq}>
          ⏭
        </button>
      </div>

      <div className="flex min-w-[9rem] flex-1 items-end gap-[2px]">
        {ticks.map((tick) => (
          <button
            key={tick.seq}
            type="button"
            aria-label={`event ${tick.seq}`}
            title={`${tick.seq} · ${session.events[tick.seq]?.kind ?? ''} ${session.events[tick.seq]?.name ?? ''}`}
            className="relative min-w-[3px] flex-1 transition-all"
            style={{
              height: tick.seq === seq ? 22 : 12,
              background: STATUS_COLOUR[tick.status],
              // How faint "already happened" and "not yet" are is a property of the ground they sit on, so the theme sets it.
              opacity: tick.seq === seq ? 1 : tick.seq < seq ? 'var(--tick-past)' : 'var(--tick-future)',
            }}
            onClick={() => onSeq(tick.seq)}
          >
            {tick.refused && (
              <span className="pointer-events-none absolute -top-[7px] left-1/2 -translate-x-1/2 text-micro leading-none text-violated">
                ×
              </span>
            )}
          </button>
        ))}
        {ticks.length === 0 && <span className="silkscreen">no events yet</span>}
      </div>

      <span className="silkscreen shrink-0">
        {session.events.length === 0 ? '—' : `${seq} / ${lastSeq}`}
        {elapsed === undefined ? '' : ` · ${elapsed}`}
      </span>
      <span className="silkscreen hidden shrink-0 lg:inline">← → step</span>
    </div>
  )
}
