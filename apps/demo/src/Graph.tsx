import { MarkerType, ReactFlow, useReactFlow } from '@xyflow/react'
import { useEffect, useMemo, useRef } from 'react'
import type { DefinitionFlowEdge } from './FlowEdge.js'
import { edgeTypes } from './FlowEdge.js'
import { extentOf, gridOf, placementOf, routeFor } from './layout.js'
import type { RunState } from './runState.js'
import { edgeKey } from './runState.js'
import type { Definition } from './scenario.js'
import type { StepFlowNode } from './StepNode.js'
import { nodeTypes } from './StepNode.js'

export type GraphProps = {
  definition: Definition
  state: RunState
  /** Rule ids to draw on the nodes they broke on. */
  flagged: ReadonlyMap<string, readonly string[]>
  /** When a rule is focused, only the nodes it names stay lit. */
  spotlight?: ReadonlySet<string>
  /** Embedded in a page: no legend, and the wheel belongs to the document rather than to the canvas. */
  compact?: boolean
  /** The node worth looking at, which is what a pane too small for the whole definition centres on. */
  focus?: string
  onSelect?: (nodeId: string) => void
}

const MARKER = { type: MarkerType.ArrowClosed, width: 12, height: 12, color: 'var(--color-edge)' }
const MARKER_TAKEN = { ...MARKER, color: 'var(--color-ink)' }
const MARKER_REFUSED = { ...MARKER, color: 'var(--color-violated)' }

const KEY: readonly { dash?: string; stroke: string; label: string }[] = [
  { stroke: 'var(--color-ink)', label: 'taken' },
  { stroke: 'var(--color-edge)', label: 'not taken' },
  { dash: '5 4', stroke: 'var(--color-edge)', label: 'conditional' },
  { dash: '2 3', stroke: 'var(--color-edge)', label: 'loop' },
  { dash: '3 3', stroke: 'var(--color-violated)', label: 'refused' },
]

/** What the four line treatments mean, because a reader should not have to infer a notation from a moving picture. */
function Legend() {
  return (
    <div className="pointer-events-none absolute bottom-3 left-3 flex flex-col gap-1">
      {KEY.map((entry) => (
        <div key={entry.label} className="flex items-center gap-2">
          <svg width="26" height="6" aria-hidden>
            <line
              x1="0"
              y1="3"
              x2="26"
              y2="3"
              stroke={entry.stroke}
              strokeWidth={1.5}
              {...(entry.dash === undefined ? {} : { strokeDasharray: entry.dash })}
            />
          </svg>
          <span className="text-micro text-dim">{entry.label}</span>
        </div>
      ))}
    </div>
  )
}

/**
 * The definition, drawn once, with the run painted onto it.
 *
 * React Flow supplies the viewport and the handle geometry; every painted surface is the demo's own, because the meaning is
 * in the difference between an edge that was taken and one that was not, and that is not something a generic graph library
 * has an opinion about.
 */
export function Graph({ definition, state, flagged, spotlight, compact = false, focus, onSelect }: GraphProps) {
  const frame = useRef<HTMLDivElement>(null)
  const { setViewport } = useReactFlow()

  const nodes: StepFlowNode[] = useMemo(() => {
    const grid = gridOf(definition)
    return definition.nodes.map((node) => {
        const placement = placementOf(node, grid)
        return {
          id: node.id,
          type: 'step' as const,
          position: { x: placement.x, y: placement.y },
          data: {
            node,
            run: state.nodes.get(node.id) ?? { state: 'idle' as const, visits: 0 },
            flagged: flagged.get(node.id) ?? [],
            muted: spotlight !== undefined && !spotlight.has(node.id),
            width: placement.width,
            height: placement.height,
          },
          draggable: false,
          connectable: false,
          selectable: true,
        }
      })
  }, [definition, flagged, spotlight, state])

  const edges: DefinitionFlowEdge[] = useMemo(() => {
    const byId = new Map(definition.nodes.map((node) => [node.id, node]))
    return definition.edges.flatMap((edge, index): DefinitionFlowEdge[] => {
      const from = byId.get(edge.from)
      const to = byId.get(edge.to)
      if (from === undefined || to === undefined) return []
      const route = routeFor(edge, from, to)
      const run = state.edges.get(edgeKey(edge.from, edge.to)) ?? { count: 0, current: false, attempted: false }
      const muted = spotlight !== undefined && !(spotlight.has(edge.from) && spotlight.has(edge.to))
      return [
        {
          id: `${edge.from}->${edge.to}-${index}`,
          source: edge.from,
          target: edge.to,
          sourceHandle: route.source,
          targetHandle: route.target,
          type: 'definition' as const,
          markerEnd: run.count > 0 ? MARKER_TAKEN : run.attempted ? MARKER_REFUSED : MARKER,
          data: {
            kind: edge.kind,
            shape: route.shape,
            ...(edge.label === undefined ? {} : { label: edge.label }),
            count: run.count,
            current: run.current,
            attempted: run.attempted,
            muted,
          },
        },
      ]
    })
  }, [definition, spotlight, state])

  // Scaled to bring the whole definition into view, against the pane's own measurements rather than React Flow's, which are
  // taken on its schedule and are a frame behind whenever the page resizes the pane.
  useEffect(() => {
    const element = frame.current
    if (element === null) return
    const extent = extentOf(definition)
    // An embedded instance is a figure in a page rather than a workbench, so it spends less of its room on margin — and it
    // will not shrink a definition past the point where its labels can be read, because an illustration nobody can read is
    // not an illustration. A graph that will not fit at that size is centred on the node the run is at instead.
    const gutter = compact ? 32 : 72
    const floor = compact ? 0.62 : 0.3
    const grid = gridOf(definition)

    const fit = () => {
      const availableWidth = element.clientWidth - gutter
      const availableHeight = element.clientHeight - gutter
      const ideal = Math.min(availableWidth / extent.width, availableHeight / extent.height)
      const zoom = Math.min(1.15, Math.max(floor, ideal))

      const node = focus === undefined ? undefined : definition.nodes.find((candidate) => candidate.id === focus)
      if (ideal >= floor || node === undefined) {
        // Centred in whichever axis has room to spare: a graph pinned to a corner of a pane it does not fill reads as an
        // unfinished picture rather than as an instrument.
        setViewport({
          x: Math.max(gutter / 2, (element.clientWidth - extent.width * zoom) / 2),
          y: Math.max(gutter / 2, (element.clientHeight - extent.height * zoom) / 2),
          zoom,
        })
        return
      }

      const placement = placementOf(node, grid)
      const clamp = (value: number, span: number, available: number) =>
        span * zoom <= available ? (available - span * zoom) / 2 + gutter / 2 : Math.min(gutter / 2, Math.max(available + gutter / 2 - span * zoom, value))
      setViewport({
        x: clamp(element.clientWidth / 2 - (placement.x + placement.width / 2) * zoom, extent.width, availableWidth),
        y: clamp(element.clientHeight / 2 - (placement.y + placement.height / 2) * zoom, extent.height, availableHeight),
        zoom,
      })
    }
    fit()
    // Again once the page has settled: an island mounts before the layout around it is final, and the first fit would
    // otherwise be the one a reader sees.
    const settle = requestAnimationFrame(fit)
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => {
      cancelAnimationFrame(settle)
      observer.disconnect()
    }
  }, [compact, definition, focus, setViewport])

  return (
    <div ref={frame} className="relative min-h-0 flex-1">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        panOnDrag
        zoomOnDoubleClick={false}
        minZoom={0.3}
        maxZoom={2}
        zoomOnScroll={!compact}
        preventScrolling={!compact}
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_, node) => onSelect?.(node.id)}
      />
      {compact ? null : <Legend />}

      <div className="pointer-events-none absolute right-3 bottom-3 flex gap-3 text-micro text-dim">
        <span>{compact ? 'drag to pan' : 'drag pan · scroll zoom'}</span>
      </div>
    </div>
  )
}
