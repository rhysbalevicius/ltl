import type { VerdictStatus } from './artifact.js'
import {
  LANE_HEIGHT,
  PITCH,
  RAIL,
  RULER_HEIGHT,
  RULER_TOP,
  TRACK_TOP,
  laneTop,
  plotHeight,
  plotWidth,
  spanOf,
  xOf,
} from './geometry.js'
import type { Lane, Segment } from './lanes.js'

const FILL: Readonly<Record<VerdictStatus, string>> = {
  satisfied: 'bg-satisfied/20',
  pending: 'bg-pending/25',
  violated: 'bg-violated/30',
  unresolved: 'bg-unresolved/30',
}

const EDGE: Readonly<Record<VerdictStatus, string>> = {
  satisfied: 'border-satisfied/80',
  pending: 'border-pending/85',
  violated: 'border-violated',
  unresolved: 'border-unresolved/70',
}

const TEXT: Readonly<Record<VerdictStatus, string>> = {
  satisfied: 'text-satisfied',
  pending: 'text-pending',
  violated: 'text-violated',
  unresolved: 'text-unresolved',
}

/**
 * How high in the lane a run sits.
 *
 * The level is the reading, exactly as on an analyser: holding sits high, an open obligation sits mid, a broken rule drops to
 * the floor. Colour agrees with the level but never has to carry it alone.
 */
function bandOf(status: VerdictStatus): { top: number; height: number } {
  if (status === 'violated') return { top: 24, height: 12 }
  if (status === 'unresolved') return { top: 19, height: 10 }
  if (status === 'pending') return { top: 15, height: 14 }
  return { top: 9, height: 12 }
}

function SegmentBand({ segment, first }: { segment: Segment; first: boolean }) {
  const { left, width } = spanOf(segment.from, segment.to)
  const band = bandOf(segment.status)
  const broke = segment.status === 'violated' && !first

  return (
    <>
      {broke && (
        <div
          className="absolute w-px bg-violated"
          style={{ left, top: bandOf('satisfied').top, height: band.top + band.height - bandOf('satisfied').top }}
        />
      )}
      <div
        className={`absolute border-y ${FILL[segment.status]} ${EDGE[segment.status]} ${broke ? 'torn' : ''}`}
        style={{ left, width, top: band.top, height: band.height }}
      >
        {segment.countdown !== undefined && (
          <div className="flex h-full items-center">
            {segment.countdown.map((remaining, index) => (
              <span
                key={segment.from + index}
                className={`shrink-0 text-center text-micro leading-none ${TEXT.pending}`}
                style={{ width: PITCH }}
              >
                {remaining}
              </span>
            ))}
          </div>
        )}
      </div>
      {segment.leaning !== undefined && segment.status === 'pending' && (
        <div
          className="absolute text-micro leading-none text-pending"
          style={{ left: left + 3, top: band.top - 9 }}
          title={`leaning ${segment.leaning}`}
        >
          {segment.leaning === 'satisfy' ? '↗' : '↘'}
        </div>
      )}
    </>
  )
}

export type LaneLayerProps = {
  lanes: readonly Lane[]
  lastSeq: number
  cursor: number
  hovered: string | undefined
  onHover: (ruleId: string | undefined) => void
  onSeq: (seq: number) => void
}

/**
 * The lanes, the ruler, and the cursor, drawn in canvas coordinates so they pan and zoom with the events above them.
 *
 * Everything is positioned from the sequence pitch rather than from content width: this is a plot against discrete time, and
 * the moment two rows stop agreeing on where event 4 is, the picture stops being readable.
 */
export function LaneLayer({ lanes, lastSeq, cursor, hovered, onHover, onSeq }: LaneLayerProps) {
  const width = plotWidth(lastSeq)
  const height = plotHeight(lanes.length)

  return (
    <div className="absolute top-0 left-0" style={{ width, height }}>
      <div className="absolute inset-y-0 bg-rail/40" style={{ left: 0, width: RAIL }} />
      <div className="absolute inset-y-0 w-px bg-edge" style={{ left: RAIL }} />

      <div className="absolute" style={{ top: RULER_TOP, left: RAIL, height: RULER_HEIGHT }}>
        {Array.from({ length: lastSeq + 1 }, (_, seq) => (
          <button
            key={seq}
            type="button"
            className={`absolute border-l border-edge pl-1 text-left text-micro ${
              seq === cursor ? 'text-ink' : 'text-dim hover:text-ink'
            }`}
            style={{ left: seq * PITCH, width: PITCH, height: RULER_HEIGHT }}
            onClick={() => onSeq(seq)}
          >
            {seq}
          </button>
        ))}
      </div>

      <div className="silkscreen absolute" style={{ top: RULER_TOP + 2, left: 10 }}>
        seq
      </div>
      <div className="silkscreen absolute" style={{ top: TRACK_TOP + 6, left: 10 }}>
        events
      </div>

      {lanes.map((lane, index) => {
        const dimmed = hovered !== undefined && hovered !== lane.rule.id
        return (
          <div
            key={lane.rule.id}
            className={`absolute transition-opacity ${dimmed ? 'opacity-30' : ''}`}
            style={{ top: laneTop(index), left: 0, width, height: LANE_HEIGHT }}
            onMouseEnter={() => onHover(lane.rule.id)}
            onMouseLeave={() => onHover(undefined)}
          >
            <div className="absolute inset-y-0 bg-rail/70" style={{ left: RAIL, width: width - RAIL }} />
            <div className="absolute inset-y-0 flex flex-col justify-center pr-3" style={{ left: 10, width: RAIL - 14 }}>
              <span className={`truncate text-read leading-tight ${TEXT[lane.terminal]}`}>{lane.rule.id}</span>
              <span className="truncate text-micro leading-tight text-dim" title={lane.rule.text}>
                {lane.rule.text}
              </span>
            </div>
            {lane.segments.map((segment, position) => (
              <SegmentBand key={segment.from} segment={segment} first={position === 0} />
            ))}
          </div>
        )
      })}

      <div
        className="cursor-line pointer-events-none absolute w-px bg-ink/50"
        style={{ left: xOf(cursor), top: RULER_TOP, height: height - RULER_TOP }}
      />
      <div
        className="pointer-events-none absolute -translate-x-1/2 bg-ink px-[3px] text-micro leading-[14px] text-panel"
        style={{ left: xOf(cursor), top: RULER_TOP - 15 }}
      >
        {cursor}
      </div>
    </div>
  )
}
