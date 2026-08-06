import type { TraceEvent } from './artifact.js'
import type { Definition, RefusedCall } from './scenario.js'
import { nodeIdFor } from './scenario.js'

/**
 * What a node is doing at the cursor.
 *
 * `refused` is the state no trace can carry, because a refused call never happened — it comes from the guard's decisions,
 * which the recorder keeps beside the artifacts for exactly this reason. `skipped` is the other absence: an arm of a branch
 * the run did not take, which is only knowable once the run has moved past the branch.
 */
export type NodeState = 'idle' | 'active' | 'done' | 'refused' | 'suspended' | 'failed' | 'skipped'

export type NodeRun = {
  state: NodeState
  /** How many times the run entered this node — the count a loop badge shows. */
  visits: number
  /** The last event that touched it, so the inspector can open on the right one. */
  seq?: number
  /** The refusal that stopped it, where one did. */
  refusal?: RefusedCall
}

export type EdgeRun = {
  /** How many times the run took this edge; zero means it never did. */
  count: number
  /** True while this is the edge the run has most recently taken. */
  current: boolean
  /** True where the run reached for this edge and was refused: a path attempted but not travelled. */
  attempted: boolean
}

export type RunState = {
  nodes: ReadonlyMap<string, NodeRun>
  edges: ReadonlyMap<string, EdgeRun>
  /** The node the cursor is inside, which is what the inspector opens on. */
  focus?: string
}

export const edgeKey = (from: string, to: string): string => `${from}->${to}`

const ENTERS = new Set(['step.start', 'tool.call'])
const LEAVES = new Set(['step.finish', 'tool.result'])

/**
 * Folds a trace into the state of every node and edge of the definition it ran through.
 *
 * The walk is over events rather than over the graph, because the trace is the ground truth and the graph is only the map:
 * a run that never reached a node leaves it idle, and a node the trace names that the graph does not have is simply not
 * drawn rather than invented. Refusals are interleaved at the position the refused event would have occupied, so scrubbing
 * onto the moment shows the block and scrubbing past it shows what the responder did instead.
 */
export function runStateAt(
  definition: Definition,
  events: readonly TraceEvent[],
  refusals: readonly RefusedCall[],
  cursor: number,
): RunState {
  const nodes = new Map<string, NodeRun>(definition.nodes.map((node) => [node.id, { state: 'idle', visits: 0 }]))
  const edges = new Map<string, EdgeRun>(
    definition.edges.map((edge) => [edgeKey(edge.from, edge.to), { count: 0, current: false, attempted: false }]),
  )

  const outgoing = new Map<string, string[]>()
  for (const edge of definition.edges) {
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge.to])
  }
  const decisions = new Set(definition.nodes.filter((node) => node.kind === 'decision').map((node) => node.id))

  const set = (id: string, patch: Partial<NodeRun>) => {
    const current = nodes.get(id)
    if (current !== undefined) nodes.set(id, { ...current, ...patch })
  }

  let lastEdge: string | undefined
  const mark = (key: string, travelled: boolean) => {
    const edge = edges.get(key)
    if (edge === undefined) return
    edges.set(key, {
      count: travelled ? edge.count + 1 : edge.count,
      current: false,
      attempted: edge.attempted || !travelled,
    })
    if (travelled) lastEdge = key
  }

  /** Walks from one node to the next, routing through a decision node when the two are not directly joined. */
  const travel = (from: string | undefined, to: string, travelled = true) => {
    if (from === undefined || from === to) {
      if (from === to) mark(edgeKey(from, to), travelled)
      return
    }
    if (edges.has(edgeKey(from, to))) {
      mark(edgeKey(from, to), travelled)
      return
    }
    for (const middle of outgoing.get(from) ?? []) {
      if (decisions.has(middle) && edges.has(edgeKey(middle, to))) {
        mark(edgeKey(from, middle), travelled)
        mark(edgeKey(middle, to), travelled)
        return
      }
    }
  }

  const byRefusalSeq = new Map<number, RefusedCall[]>()
  for (const refusal of refusals) {
    byRefusalSeq.set(refusal.seq, [...(byRefusalSeq.get(refusal.seq) ?? []), refusal])
  }

  const start = definition.nodes.find((node) => node.id === definition.initial)
  let previous: string | undefined = start?.id
  // An entry node stands for the run arriving and has no event of its own, so the first event is what marks it done. A node
  // the trace can name is left alone, or it would be counted once before it had run at all.
  if (start?.kind === 'entry' && events.length > 0) set(start.id, { state: 'done', visits: 1, seq: 0 })

  let focus: string | undefined
  const last = Math.min(cursor, events.length - 1)

  for (let seq = 0; seq <= last; seq += 1) {
    for (const refusal of byRefusalSeq.get(seq) ?? []) {
      const id = nodeIdFor(definition, { kind: refusal.kind, name: refusal.name })
      if (id === undefined) continue
      travel(previous, id, refusal.action === 'suspend')
      set(id, { state: refusal.action === 'suspend' ? 'suspended' : 'refused', seq, refusal })
      focus = id
    }

    const event = events[seq]
    if (event === undefined) continue
    const id = nodeIdFor(definition, event)
    if (id === undefined) continue

    if (ENTERS.has(event.kind)) {
      travel(previous, id)
      const before = nodes.get(id)
      set(id, { state: 'active', visits: (before?.visits ?? 0) + 1, seq })
      previous = id
      focus = id
      continue
    }

    if (LEAVES.has(event.kind)) {
      set(id, { state: 'done', seq })
      focus = id
      continue
    }

    if (event.kind === 'run.suspend') {
      set(id, { state: 'suspended', seq })
      previous = id
      focus = id
      continue
    }

    if (event.kind === 'run.resume') {
      set(id, { state: 'active', seq })
      previous = id
      focus = id
      continue
    }

    if (event.kind === 'run.finish') {
      // A node still open when the run ended is a call that never came back, which is exactly what a response rule catches.
      for (const [nodeId, node] of nodes) {
        if (node.state === 'active') nodes.set(nodeId, { ...node, state: 'failed' })
      }
      travel(previous, id)
      set(id, { state: 'done', visits: (nodes.get(id)?.visits ?? 0) + 1, seq })
      previous = id
      focus = id
    }
  }

  // An arm of a branch the run passed without entering is not idle — it is the road not taken, and saying so is the point
  // of drawing the branch at all. An agent's unused tool is still available, so this only applies where a graph declares the
  // order in advance.
  if (definition.kind === 'workflow') {
    for (const decision of decisions) {
      const arms = outgoing.get(decision) ?? []
      if (!arms.some((arm) => (nodes.get(arm)?.visits ?? 0) > 0)) continue
      for (const arm of arms) {
        if ((nodes.get(arm)?.visits ?? 0) === 0) set(arm, { state: 'skipped' })
      }
    }
  }

  if (lastEdge !== undefined) {
    const edge = edges.get(lastEdge)
    if (edge !== undefined) edges.set(lastEdge, { ...edge, current: true })
  }

  return focus === undefined ? { nodes, edges } : { nodes, edges, focus }
}

/** Whether the run reached its end, which is what separates a paused graph from a finished one. */
export function isFinished(events: readonly TraceEvent[]): boolean {
  return events.at(-1)?.kind === 'run.finish'
}
