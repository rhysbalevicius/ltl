import { graphFromDescription } from '@rhysbalevicius/ltl-core'
import type { GraphEdge, GraphNode, NodeId, WorkflowGraph } from '@rhysbalevicius/ltl-core'

/**
 * The introspection surface this extractor reads, as verified against the installed package's type declarations and a live
 * committed workflow. A committed workflow exposes `stepGraph: StepFlowEntry[]` — the same array Studio renders. Sequential
 * entries are `{ type: 'step', step: { id } }`; agent, tool, and mapping entries carry their id at the top level as
 * `{ type: 'agent' | 'tool' | 'mapping', id }`. A branch commits as `{ type: 'conditional', steps: SingleStepEntry[] }`
 * with its predicates alongside, and `.parallel` as `{ type: 'parallel', steps: SingleStepEntry[] }` — in both, every arm
 * is a single step entry. Loops commit as `{ type: 'loop', step: SingleStepEntry, loopType: 'dowhile' | 'dountil' }` and
 * `{ type: 'foreach', step: SingleStepEntry }`. Sleeps commit as `{ type: 'sleep' | 'sleepUntil', id }` and produce no
 * step. Anything else is a construct this extractor does not know, and it throws naming the construct rather than guess.
 */
type SingleEntry = { type: string; id?: string; step?: { id?: string } }

export type ExtractOptions = {
  /** Told about modeling limits — today, that parallel arms are modeled as sibling regions without interleavings. */
  onWarning?: (warning: string) => void
}

export const PARALLEL_ARMS_WARNING =
  'parallel arms are modeled as sibling regions, not interleaved — properties about cross-arm ordering are out of scope'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function stepIdOf(entry: SingleEntry): string | undefined {
  if (entry.type === 'step') {
    const id = entry.step?.id
    return typeof id === 'string' ? id : undefined
  }
  if (entry.type === 'agent' || entry.type === 'tool' || entry.type === 'mapping') {
    return typeof entry.id === 'string' ? entry.id : undefined
  }
  return undefined
}

/**
 * Extracts the step-control structure of a committed workflow as the graph branching-time properties are checked against.
 *
 * One rule per construct: a step is a node; branch and parallel are a fork, one arm apiece, and a shared join — every arm
 * modeled as takeable, which is the over-approximation that makes universal verdicts sound and existential ones
 * possibilistic; a loop is its body with a back-edge and an exit edge. The graph is finished by the same constructor a
 * hand-written description goes through, so extraction and manual construction obey identical validation and the same
 * terminal-self-loop convention, and the checker cannot tell them apart.
 */
export function extractWorkflowGraph(
  workflow: { stepGraph?: readonly unknown[]; id?: string },
  options: ExtractOptions = {},
): WorkflowGraph {
  const entries = workflow.stepGraph
  if (!Array.isArray(entries)) {
    throw new Error(
      `workflow${workflow.id === undefined ? '' : ` '${workflow.id}'`} exposes no step graph — commit it first, or build the graph with graphFromDescription`,
    )
  }

  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  let counter = 0
  let warned = false

  const fresh = (): NodeId => `n${counter++}`

  const stepNode = (entry: SingleEntry, construct: string): NodeId => {
    const stepId = stepIdOf(entry)
    if (stepId === undefined) {
      throw new Error(
        `cannot extract a step graph: unsupported ${construct} entry of type '${entry.type}' — model this workflow with graphFromDescription instead`,
      )
    }
    const id = fresh()
    nodes.push({ id, kind: 'step', stepId })
    return id
  }

  let previous: NodeId | undefined

  const link = (to: NodeId): void => {
    if (previous !== undefined) edges.push({ from: previous, to })
  }

  for (const raw of entries) {
    if (!isRecord(raw) || typeof raw['type'] !== 'string') {
      throw new Error('cannot extract a step graph: an entry carries no type — model this workflow with graphFromDescription instead')
    }
    const entry = raw as SingleEntry & { steps?: unknown; loopType?: unknown }

    if (entry.type === 'sleep' || entry.type === 'sleepUntil') continue

    if (entry.type === 'step' || entry.type === 'agent' || entry.type === 'tool' || entry.type === 'mapping') {
      const node = stepNode(entry, 'sequential')
      link(node)
      previous = node
      continue
    }

    if (entry.type === 'conditional' || entry.type === 'parallel') {
      if (entry.type === 'parallel' && !warned) {
        options.onWarning?.(PARALLEL_ARMS_WARNING)
        warned = true
      }
      const arms = Array.isArray(entry.steps) ? (entry.steps as SingleEntry[]) : []
      if (arms.length === 0) {
        throw new Error(`cannot extract a step graph: a ${entry.type} block declares no arms`)
      }
      const fork = fresh()
      nodes.push({ id: fork, kind: 'fork' })
      link(fork)
      const armNodes = arms.map((arm) => stepNode(arm, entry.type))
      const join = fresh()
      nodes.push({ id: join, kind: 'join' })
      for (const arm of armNodes) edges.push({ from: fork, to: arm })
      for (const arm of armNodes) edges.push({ from: arm, to: join })
      previous = join
      continue
    }

    if (entry.type === 'loop' || entry.type === 'foreach') {
      const body = stepNode((entry as { step?: SingleEntry }).step ?? { type: 'missing' }, entry.type)
      link(body)
      edges.push({ from: body, to: body })
      previous = body
      continue
    }

    throw new Error(
      `cannot extract a step graph: unsupported construct '${entry.type}' — model this workflow with graphFromDescription instead`,
    )
  }

  if (nodes.length === 0) {
    throw new Error(
      `workflow${workflow.id === undefined ? '' : ` '${workflow.id}'`} declares no steps, so there is no graph to check`,
    )
  }

  return graphFromDescription({ initial: (nodes[0] as GraphNode).id, nodes, edges })
}
