import { ReactFlow, ViewportPortal, useReactFlow } from '@xyflow/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LoadedTrace, Summary, VerdictStatus } from './artifact.js'
import { Detail } from './Detail.js'
import type { EventFlowNode } from './EventNode.js'
import { nodeTypes } from './EventNode.js'
import { PITCH, RAIL, TRACK_TOP, plotHeight, plotWidth, seqAt } from './geometry.js'
import { LaneLayer } from './LaneLayer.js'
import { lanesFor, segmentAt } from './lanes.js'

const SEVERITY: Readonly<Record<VerdictStatus, number>> = {
  satisfied: 0,
  unresolved: 1,
  pending: 2,
  violated: 3,
}

export type TimelineProps = {
  summary: Summary
  trace: LoadedTrace
}

/**
 * The plot: one marker per event along the sequence axis, one lane per rule beneath it, and a cursor read across both.
 *
 * React Flow supplies the viewport — pan, zoom, and the fitted first view — and the same substrate will carry the workflow
 * graph later. The markers are its nodes; the lanes and the cursor are a layer in the same coordinate space, so a lane and the
 * event it explains never drift apart.
 */
export function Timeline({ summary, trace }: TimelineProps) {
  const lanes = useMemo(() => lanesFor(summary, trace), [summary, trace])
  const lastSeq = Math.max(0, trace.entry.events - 1)

  const [cursor, setCursor] = useState(0)
  const [hovered, setHovered] = useState<string | undefined>(undefined)
  const [scale, setScale] = useState(1)
  const plot = useRef<HTMLDivElement>(null)
  const { screenToFlowPosition, setViewport } = useReactFlow()

  useEffect(() => {
    const violated = lanes.find((lane) => lane.cause !== undefined)
    setCursor(violated?.cause?.seq ?? 0)
  }, [lanes])

  // Pinned to the top left and scaled only far enough to bring the whole run into view: a plot centred in empty space reads
  // as a chart, and the point of this one is that it is an instrument you scan left to right.
  useEffect(() => {
    const frame = plot.current
    if (frame === null) return
    const fit = () => {
      const available = frame.clientWidth - 16
      // A short run is allowed to grow into the frame; a long one shrinks until it fits, and never past legibility.
      const zoom = Math.min(1.5, Math.max(0.35, available / plotWidth(lastSeq)))
      setViewport({ x: 8, y: 8, zoom })
      setScale(zoom)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [lastSeq, setViewport, trace.entry.id])

  const eventsBySeq = useMemo(
    () => new Map((trace.events ?? []).map((event) => [event.seq, event])),
    [trace.events],
  )

  const worstAt = useCallback(
    (seq: number): VerdictStatus => {
      let worst: VerdictStatus = 'satisfied'
      for (const lane of lanes) {
        const status = segmentAt(lane, seq)?.status
        if (status !== undefined && SEVERITY[status] > SEVERITY[worst]) worst = status
      }
      return worst
    },
    [lanes],
  )

  const nodes: EventFlowNode[] = useMemo(
    () =>
      Array.from({ length: lastSeq + 1 }, (_, seq) => {
        const event = eventsBySeq.get(seq)
        return {
          id: `e${seq}`,
          type: 'event' as const,
          position: { x: RAIL + seq * PITCH, y: TRACK_TOP },
          data: {
            seq,
            ...(event === undefined ? {} : { event }),
            worst: worstAt(seq),
            selected: cursor === seq,
            cursor: cursor === seq,
          },
          draggable: false,
          connectable: false,
          selectable: true,
        }
      }),
    [cursor, eventsBySeq, lastSeq, worstAt],
  )

  const move = useCallback(
    (delta: number) => setCursor((current) => Math.min(lastSeq, Math.max(0, current + delta))),
    [lastSeq],
  )

  useEffect(() => {
    const onKey = (nativeEvent: KeyboardEvent) => {
      if (nativeEvent.key === 'ArrowRight') move(1)
      else if (nativeEvent.key === 'ArrowLeft') move(-1)
      else if (nativeEvent.key === 'Home') setCursor(0)
      else if (nativeEvent.key === 'End') setCursor(lastSeq)
      else return
      nativeEvent.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lastSeq, move])

  const scrub = useCallback(
    (clientX: number, clientY: number) => {
      const point = screenToFlowPosition({ x: clientX, y: clientY })
      setCursor(seqAt(point.x, lastSeq))
    },
    [lastSeq, screenToFlowPosition],
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={plot}
        className="relative shrink-0 border-b border-edge"
        style={{ height: `min(62vh, ${Math.round(plotHeight(lanes.length) * scale) + 16}px)` }}
        onPointerDown={(pointer) => {
          if (pointer.button === 0 && pointer.shiftKey) scrub(pointer.clientX, pointer.clientY)
        }}
      >
        <ReactFlow
          nodes={nodes}
          edges={[]}
          nodeTypes={nodeTypes}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable
          panOnDrag
          zoomOnDoubleClick={false}
          minZoom={0.3}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
          onNodeClick={(_, node) => setCursor((node as EventFlowNode).data.seq)}
        >
          <ViewportPortal>
            <LaneLayer
              lanes={lanes}
              lastSeq={lastSeq}
              cursor={cursor}
              hovered={hovered}
              onHover={setHovered}
              onSeq={setCursor}
            />
            <div
              className="pointer-events-none absolute"
              style={{ left: 0, top: 0, width: plotWidth(lastSeq), height: plotHeight(lanes.length) }}
            />
          </ViewportPortal>
        </ReactFlow>

        <div className="pointer-events-none absolute right-3 bottom-3 flex gap-3 text-micro text-dim">
          <span>← → step</span>
          <span>shift-click scrub</span>
          <span>drag pan · scroll zoom</span>
        </div>
      </div>

      <Detail
        lanes={lanes}
        seq={cursor}
        event={eventsBySeq.get(cursor)}
        startedAt={trace.events?.[0]?.ts}
        hasTrace={trace.events !== undefined}
        onSeq={setCursor}
        lastSeq={lastSeq}
      />
    </div>
  )
}
