import { EdgeLabelRenderer } from '@xyflow/react'
import type { Edge, EdgeProps } from '@xyflow/react'
import type { EdgeShape } from './layout.js'
import { pathFor } from './layout.js'
import type { EdgeKind } from './scenario.js'

export type FlowEdgeData = {
  kind: EdgeKind
  shape: EdgeShape
  label?: string
  /** How many times the run took this edge. */
  count: number
  /** The edge the run took most recently. */
  current: boolean
  /** The run reached for this edge and was refused. */
  attempted: boolean
  muted: boolean
}

export type DefinitionFlowEdge = Edge<FlowEdgeData, 'definition'>

/**
 * Edge style says what kind of edge it is; edge weight says whether the run took it.
 *
 * Dashed is conditional — the branch that may or may not be entered, and the tool an agent may or may not pick. A loop is
 * drawn as an arc that returns, so a reader sees a cycle rather than an arrow pointing the wrong way.
 */
const DASH: Readonly<Record<EdgeKind, string | undefined>> = {
  sequence: undefined,
  conditional: '5 4',
  loop: '2 3',
}

export function FlowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  markerEnd,
  data,
}: EdgeProps<DefinitionFlowEdge>) {
  const kind = data?.kind ?? 'sequence'
  const shape = data?.shape ?? 'forward'
  const taken = (data?.count ?? 0) > 0
  const refused = data?.attempted === true && !taken
  const drawn = pathFor(shape, sourceX, sourceY, targetX, targetY)

  const stroke = refused ? 'var(--color-violated)' : taken ? 'var(--color-ink)' : 'var(--color-edge)'

  // An untravelled conditional or loop edge is structure, not story; its label would only crowd the ones that fired.
  const labelled = data?.label !== undefined && (taken || refused || kind === 'sequence')

  return (
    <>
      <path
        id={id}
        d={drawn.path}
        fill="none"
        stroke={stroke}
        strokeWidth={data?.current === true ? 2 : taken ? 1.5 : 1}
        strokeDasharray={refused ? '3 3' : DASH[kind]}
        strokeOpacity={data?.muted === true ? 0.15 : taken || refused ? 0.95 : 'var(--stroke-idle)'}
        markerEnd={markerEnd}
      />
      {labelled && (
        <EdgeLabelRenderer>
          <div
            className={`pointer-events-none absolute bg-panel px-1 text-micro ${
              refused ? 'text-violated' : taken ? 'text-dim' : 'text-dim/50'
            } ${data?.muted === true ? 'opacity-15' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${drawn.labelX}px, ${drawn.labelY}px)` }}
          >
            {(data?.count ?? 0) > 1 ? `${data?.label} ×${data?.count}` : data?.label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

export const edgeTypes = { definition: FlowEdge }
