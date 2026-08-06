import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createStep, createWorkflow } from '@mastra/core/workflows'
import { graphFromDescription } from '@rhysbalevicius/ltl-core'
import type { WorkflowGraph } from '@rhysbalevicius/ltl-core'
import { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { extractWorkflowGraph, PARALLEL_ARMS_WARNING } from '../src/index.js'

const step = (id: string) =>
  createStep({ id, inputSchema: z.any(), outputSchema: z.any(), execute: async () => ({}) })

const golden = (name: string): WorkflowGraph =>
  JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'graphs', `${name}.json`), 'utf8')) as WorkflowGraph

function terminalSelfLoopsPresent(graph: WorkflowGraph): boolean {
  const outgoing = new Map<string, number>()
  for (const edge of graph.edges) outgoing.set(edge.from, (outgoing.get(edge.from) ?? 0) + 1)
  return graph.nodes.every((node) => (outgoing.get(node.id) ?? 0) > 0)
}

describe('extracting real committed workflows', () => {
  it('a sequential workflow equals its hand-written twin', () => {
    const workflow = createWorkflow({ id: 'seq', inputSchema: z.any(), outputSchema: z.any() })
      .then(step('intake'))
      .then(step('notify'))
      .commit()

    const graph = extractWorkflowGraph(workflow)
    const twin = graphFromDescription({
      initial: 'n0',
      nodes: [
        { id: 'n0', kind: 'step', stepId: 'intake' },
        { id: 'n1', kind: 'step', stepId: 'notify' },
      ],
      edges: [{ from: 'n0', to: 'n1' }],
    })

    expect(graph).toEqual(twin)
    expect(graph).toEqual(golden('sequential'))
    expect(terminalSelfLoopsPresent(graph)).toBe(true)
  })

  it('a branching workflow equals its twin — the worked example', () => {
    const workflow = createWorkflow({ id: 'branching', inputSchema: z.any(), outputSchema: z.any() })
      .then(step('intake'))
      .then(step('riskCheck'))
      .branch([
        [async () => true, step('transfer')],
        [async () => false, step('escalate')],
      ])
      .then(step('notify'))
      .commit()

    const graph = extractWorkflowGraph(workflow)
    const twin = graphFromDescription({
      initial: 'n0',
      nodes: [
        { id: 'n0', kind: 'step', stepId: 'intake' },
        { id: 'n1', kind: 'step', stepId: 'riskCheck' },
        { id: 'n2', kind: 'fork' },
        { id: 'n3', kind: 'step', stepId: 'transfer' },
        { id: 'n4', kind: 'step', stepId: 'escalate' },
        { id: 'n5', kind: 'join' },
        { id: 'n6', kind: 'step', stepId: 'notify' },
      ],
      edges: [
        { from: 'n0', to: 'n1' },
        { from: 'n1', to: 'n2' },
        { from: 'n2', to: 'n3' },
        { from: 'n2', to: 'n4' },
        { from: 'n3', to: 'n5' },
        { from: 'n4', to: 'n5' },
        { from: 'n5', to: 'n6' },
      ],
    })

    expect(graph).toEqual(twin)
    expect(graph).toEqual(golden('worked-example'))
    expect(graph.edges).toContainEqual({ from: 'n6', to: 'n6' })
  })

  it('a loop workflow gets a back-edge and an exit edge', () => {
    const workflow = createWorkflow({ id: 'looping', inputSchema: z.any(), outputSchema: z.any() })
      .then(step('work'))
      .dountil(step('poll'), async () => true)
      .then(step('done'))
      .commit()

    const graph = extractWorkflowGraph(workflow)
    const twin = graphFromDescription({
      initial: 'n0',
      nodes: [
        { id: 'n0', kind: 'step', stepId: 'work' },
        { id: 'n1', kind: 'step', stepId: 'poll' },
        { id: 'n2', kind: 'step', stepId: 'done' },
      ],
      edges: [
        { from: 'n0', to: 'n1' },
        { from: 'n1', to: 'n1' },
        { from: 'n1', to: 'n2' },
      ],
    })

    expect(graph).toEqual(twin)
    expect(graph).toEqual(golden('loop'))
  })

  it('a parallel workflow extracts as fork and join, and says what that model leaves out', () => {
    const workflow = createWorkflow({ id: 'par', inputSchema: z.any(), outputSchema: z.any() })
      .then(step('intake'))
      .parallel([step('audit'), step('archive')])
      .then(step('done'))
      .commit()

    const warnings: string[] = []
    const graph = extractWorkflowGraph(workflow, { onWarning: (warning) => warnings.push(warning) })

    expect(warnings).toEqual([PARALLEL_ARMS_WARNING])
    expect(graph).toEqual(golden('parallel'))
    expect(graph.nodes.filter((node) => node.kind === 'fork')).toHaveLength(1)
    expect(graph.nodes.filter((node) => node.kind === 'join')).toHaveLength(1)
    expect(terminalSelfLoopsPresent(graph)).toBe(true)
  })

  it('a plain branch extracts as fork and join without any warning', () => {
    const workflow = createWorkflow({ id: 'branchy', inputSchema: z.any(), outputSchema: z.any() })
      .then(step('triage'))
      .branch([
        [async () => true, step('fast')],
        [async () => false, step('slow')],
      ])
      .commit()

    const warnings: string[] = []
    const graph = extractWorkflowGraph(workflow, { onWarning: (warning) => warnings.push(warning) })
    expect(warnings).toEqual([])
    expect(graph).toEqual(golden('branch'))
    expect(terminalSelfLoopsPresent(graph)).toBe(true)
  })

  it('a foreach models as a loop over its body', () => {
    const workflow = createWorkflow({ id: 'each', inputSchema: z.any(), outputSchema: z.any() })
      .then(step('gather'))
      .foreach(step('handle'))
      .commit()

    const graph = extractWorkflowGraph(workflow)
    expect(graph.edges).toContainEqual({ from: 'n1', to: 'n1' })
  })

  it('an uncommitted or unknown structure is refused with the construct named', () => {
    expect(() => extractWorkflowGraph({ id: 'bare' })).toThrow(/exposes no step graph/)
    expect(() => extractWorkflowGraph({ stepGraph: [{ type: 'teleport' }] })).toThrow(
      /unsupported construct 'teleport'/,
    )
    expect(() => extractWorkflowGraph({ stepGraph: [] })).toThrow(/declares no steps/)
  })
})
