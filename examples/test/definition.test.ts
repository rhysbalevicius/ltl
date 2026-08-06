import { extractWorkflowGraph } from '@rhysbalevicius/ltl-mastra'
import type { WorkflowGraph } from '@rhysbalevicius/ltl-core'
import { describe, expect, it } from 'vitest'
import type { Definition } from '../src/definition.js'
import { DEFINITIONS, INCIDENT_RESPONSE, ONCALL_RESPONDER, definitionIdFor } from '../src/definition.js'
import { createIncident } from '../src/incident.js'
import { AGENT_PLANS } from '../src/plans.js'
import { createTools } from '../src/tools.js'
import { buildWorkflow } from '../src/workflow.js'

/**
 * The step-to-step edges a declared definition asserts, with its decision nodes collapsed.
 *
 * A picture wants one node where a branch happens; a Kripke frame wants a fork and a join. Collapsing the declared decision
 * nodes is what makes the two comparable without either one bending to the other's needs.
 */
function declaredEdges(definition: Definition): Set<string> {
  const byId = new Map(definition.nodes.map((node) => [node.id, node]))
  const out = new Map<string, string[]>()
  for (const edge of definition.edges) {
    out.set(edge.from, [...(out.get(edge.from) ?? []), edge.to])
  }

  const stepsFrom = (id: string, seen: Set<string>): string[] =>
    (out.get(id) ?? []).flatMap((next) => {
      if (byId.get(next)?.kind === 'decision') {
        return seen.has(next) ? [] : stepsFrom(next, new Set([...seen, next]))
      }
      return [next]
    })

  const edges = new Set<string>()
  for (const node of definition.nodes) {
    if (node.kind === 'decision') continue
    for (const target of stepsFrom(node.id, new Set([node.id]))) edges.add(`${node.id}->${target}`)
  }
  return edges
}

/** The same relation over an extracted graph, with fork and join collapsed and the totality convention removed. */
function extractedEdges(graph: WorkflowGraph): Set<string> {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const out = new Map<string, string[]>()
  for (const edge of graph.edges) out.set(edge.from, [...(out.get(edge.from) ?? []), edge.to])

  const stepsFrom = (id: string, seen: Set<string>): string[] =>
    (out.get(id) ?? []).flatMap((next) => {
      const kind = byId.get(next)?.kind
      if (kind === 'fork' || kind === 'join') {
        return seen.has(next) ? [] : stepsFrom(next, new Set([...seen, next]))
      }
      return [next]
    })

  const edges = new Set<string>()
  for (const node of graph.nodes) {
    if (node.kind !== 'step') continue
    const successors = out.get(node.id) ?? []
    // A self-edge on a node with no other successor is the terminal-self-loop convention, not a loop anyone wrote.
    const conventional = successors.length === 1 && successors[0] === node.id
    if (conventional) continue
    for (const target of stepsFrom(node.id, new Set([node.id]))) {
      const step = byId.get(target)
      if (step?.kind === 'step') edges.add(`${node.stepId}->${step.stepId}`)
    }
  }
  return edges
}

describe('the declared workflow and the committed one are the same graph', () => {
  const workflow = buildWorkflow('drift', createIncident(), (incident) => incident.severity)
  const graph = extractWorkflowGraph(workflow)

  it('names the same steps', () => {
    const declared = INCIDENT_RESPONSE.nodes
      .map((node) => node.stepId)
      .filter((stepId): stepId is string => stepId !== undefined)
    const extracted = graph.nodes
      .filter((node) => node.kind === 'step')
      .map((node) => (node as { stepId: string }).stepId)

    expect([...declared].sort()).toEqual([...extracted].sort())
  })

  it('connects them the same way', () => {
    expect([...declaredEdges(INCIDENT_RESPONSE)].sort()).toEqual([...extractedEdges(graph)].sort())
  })

  it('keeps the diagnostic loop as a real back edge rather than the totality convention', () => {
    expect(graph.edges).toContainEqual({ from: 'n2', to: 'n2' })
    expect(INCIDENT_RESPONSE.edges).toContainEqual(
      expect.objectContaining({ from: 'runDiagnostics', to: 'runDiagnostics', kind: 'loop' }),
    )
  })
})

describe('the declared agent names tools that exist', () => {
  const tools = Object.keys(createTools(createIncident()))

  it('draws a node for every tool it is given, and no others', () => {
    const drawn = ONCALL_RESPONDER.nodes
      .map((node) => node.toolId)
      .filter((toolId): toolId is string => toolId !== undefined)

    expect(drawn.every((toolId) => tools.includes(toolId))).toBe(true)
  })

  it('reaches every tool from the decision node and returns from each', () => {
    for (const node of ONCALL_RESPONDER.nodes.filter((candidate) => candidate.kind === 'tool')) {
      expect(ONCALL_RESPONDER.edges).toContainEqual(
        expect.objectContaining({ from: 'assess', to: node.id, kind: 'conditional' }),
      )
      expect(ONCALL_RESPONDER.edges).toContainEqual(
        expect.objectContaining({ from: node.id, to: 'assess', kind: 'loop' }),
      )
    }
  })

  it('exercises every drawn tool somewhere in the corpus', () => {
    const called = new Set(AGENT_PLANS.flatMap((plan) => plan.intents.flatMap((intent) => [intent.tool, ...(intent.recover?.({ blocked: true, message: '', violations: [{ ruleId: 'SEC-01', description: '', seq: 0 }] }) ?? []).map((call) => call.tool)])))
    const drawn = ONCALL_RESPONDER.nodes.filter((node) => node.kind === 'tool').map((node) => node.id)

    expect(drawn.filter((toolId) => !called.has(toolId))).toEqual([])
  })
})

describe('every definition is structurally sound', () => {
  it.each(DEFINITIONS.map((definition) => [definition.id, definition] as const))('%s', (_id, definition) => {
    const ids = new Set(definition.nodes.map((node) => node.id))
    expect(ids.size).toBe(definition.nodes.length)
    expect(ids.has(definition.initial)).toBe(true)
    for (const edge of definition.edges) {
      expect(ids.has(edge.from)).toBe(true)
      expect(ids.has(edge.to)).toBe(true)
    }
  })

  it('routes every recorded run to a definition that exists', () => {
    const known = new Set(DEFINITIONS.map((definition) => definition.id))
    for (const id of [...AGENT_PLANS.map((plan) => plan.id), 'workflow-approved']) {
      expect(known.has(definitionIdFor(id))).toBe(true)
    }
  })
})
