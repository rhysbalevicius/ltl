import type { NodeProps, Node } from '@xyflow/react'
import type { TraceEvent, VerdictStatus } from './artifact.js'
import { PITCH } from './geometry.js'

/** A glyph per event kind: the shape carries the kind, so the track reads without colour. */
const GLYPHS: Readonly<Record<string, string>> = {
  'tool.call': '◆',
  'tool.result': '◇',
  'step.start': '▶',
  'step.finish': '◀',
  'run.suspend': '‖',
  'run.resume': '▷',
  'run.finish': '■',
  'agent.message': '✎',
}

export type EventNodeData = {
  seq: number
  event?: TraceEvent
  /** The worst status any rule was in at this event, which is what tints the marker. */
  worst: VerdictStatus
  selected: boolean
  cursor: boolean
}

export type EventFlowNode = Node<EventNodeData, 'event'>

const TINT: Readonly<Record<VerdictStatus, string>> = {
  satisfied: 'text-satisfied',
  pending: 'text-pending',
  violated: 'text-violated',
  unresolved: 'text-unresolved',
}

export function EventNode({ data }: NodeProps<EventFlowNode>) {
  const kind = data.event?.kind
  const glyph = kind === undefined ? '·' : (GLYPHS[kind] ?? '•')
  const label = data.event?.name ?? kind?.split('.')[1] ?? ''
  const ring = data.selected ? 'ring-1 ring-ink/60' : ''

  return (
    <div
      className={`flex cursor-pointer flex-col items-center justify-start gap-1 rounded-[2px] py-1 select-none ${ring}`}
      style={{ width: PITCH }}
    >
      <span
        className={`text-[15px] leading-none ${TINT[data.worst]} ${data.selected ? 'drop-shadow-[0_0_6px_currentColor]' : ''}`}
      >
        {glyph}
      </span>
      <span
        className={`w-full truncate px-1 text-center text-label leading-tight ${
          data.selected ? 'text-ink' : 'text-dim'
        }`}
        title={label}
      >
        {label}
      </span>
    </div>
  )
}

export const nodeTypes = { event: EventNode }
