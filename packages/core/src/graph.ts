import { ValidationError } from './errors.js'
import type { ValidationIssue } from './errors.js'

export type NodeId = string

export type GraphNode =
  | { id: NodeId; kind: 'step'; stepId: string }
  | { id: NodeId; kind: 'fork' }
  | { id: NodeId; kind: 'join' }

export type GraphEdge = { from: NodeId; to: NodeId }

/**
 * A workflow's step-control structure as a Kripke frame: the model branching-time properties are checked against.
 *
 * `conventions` names the normalizations applied during construction, so a reader of a report knows what the model assumes.
 * The one convention every constructor applies is `terminal-self-loop`: CTL semantics assumes a total transition relation,
 * so every node with no outgoing edge receives a self-loop — the standard stutter fix, without which `EG` and `AF` would
 * silently lie at terminals.
 */
export type WorkflowGraph = {
  nodes: readonly GraphNode[]
  edges: readonly GraphEdge[]
  initial: NodeId
  conventions: readonly string[]
}

export type GraphDescription = {
  nodes: readonly GraphNode[]
  edges: readonly GraphEdge[]
  initial: NodeId
}

export const TERMINAL_SELF_LOOP = 'terminal-self-loop'

/** Adds the totality convention: every node with no outgoing edge loops on itself. Idempotent. */
export function withTerminalSelfLoops(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): GraphEdge[] {
  const outgoing = new Set(edges.map((edge) => edge.from))
  const total = [...edges]
  for (const node of nodes) {
    if (!outgoing.has(node.id)) total.push({ from: node.id, to: node.id })
  }
  return total
}

/**
 * Builds a workflow graph from a literal description — the manual constructor, and the seam that keeps the checker
 * independent of any workflow engine.
 *
 * Validation is structural and every error names its position: duplicate node ids, edges naming unknown nodes, and an
 * `initial` that names no node are each rejected precisely. The terminal-self-loop convention is applied here so a
 * hand-built graph and an extracted one obey identical semantics.
 */
export function graphFromDescription(description: GraphDescription): WorkflowGraph {
  const issues: ValidationIssue[] = []
  const ids = new Set<string>()

  description.nodes.forEach((node, index) => {
    if (typeof node.id !== 'string' || node.id === '') {
      issues.push({ path: `nodes[${index}].id`, message: 'every node needs a non-empty id' })
      return
    }
    if (ids.has(node.id)) {
      issues.push({ path: `nodes[${index}].id`, message: `duplicate node id '${node.id}'` })
      return
    }
    ids.add(node.id)
    if (node.kind === 'step' && (typeof node.stepId !== 'string' || node.stepId === '')) {
      issues.push({ path: `nodes[${index}].stepId`, message: 'a step node needs a non-empty stepId' })
    }
  })

  description.edges.forEach((edge, index) => {
    if (!ids.has(edge.from)) {
      issues.push({ path: `edges[${index}].from`, message: `edge names unknown node '${edge.from}'` })
    }
    if (!ids.has(edge.to)) {
      issues.push({ path: `edges[${index}].to`, message: `edge names unknown node '${edge.to}'` })
    }
  })

  if (!ids.has(description.initial)) {
    issues.push({ path: 'initial', message: `initial names no node: '${description.initial}'` })
  }

  if (issues.length > 0) throw new ValidationError('workflow graph', issues)

  return {
    nodes: [...description.nodes],
    edges: withTerminalSelfLoops(description.nodes, description.edges),
    initial: description.initial,
    conventions: [TERMINAL_SELF_LOOP],
  }
}
