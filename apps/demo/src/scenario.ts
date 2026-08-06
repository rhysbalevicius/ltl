export type NodeKind = 'entry' | 'step' | 'tool' | 'decision' | 'terminal'

export type EdgeKind = 'sequence' | 'conditional' | 'loop'

export type DefinitionNode = {
  id: string
  label: string
  kind: NodeKind
  stepId?: string
  toolId?: string
  column: number
  row: number
  note?: string
  anchor?: string
  anchorFile?: string
}

/** One line of the before-and-after the code panel draws: unmarked lines are code the reader already had. */
export type IntegrationLine = { text: string; kind?: 'added' | 'removed' }

export type DefinitionEdge = {
  from: string
  to: string
  kind: EdgeKind
  label?: string
}

export type Definition = {
  id: string
  kind: 'workflow' | 'agent'
  label: string
  description: string
  initial: string
  approval?: string
  integration: readonly IntegrationLine[]
  nodes: readonly DefinitionNode[]
  edges: readonly DefinitionEdge[]
}

/** An interception the trace cannot show, because a refused call never happened. */
export type RefusedCall = {
  seq: number
  action: 'deny' | 'suspend' | 'abort' | string
  kind: string
  name?: string
  ruleIds: readonly string[]
  message: string
}

export type RunEntry = {
  id: string
  definition: string
  description: string
  refused: readonly RefusedCall[]
}

export type Scenarios = {
  formatVersion: number
  definitions: readonly Definition[]
  runs: readonly RunEntry[]
}

export class ScenarioError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScenarioError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Reads a scenarios document far enough to trust the fields the graph dereferences.
 *
 * A graph rendered from a half-valid definition looks authoritative and is wrong: an edge naming a node that is not there
 * silently disappears, and a reader has no way to know a step is missing. Everything checked here is something the layout or
 * the run state indexes by.
 */
export function parseScenarios(value: unknown): Scenarios {
  if (!isRecord(value)) throw new ScenarioError('scenarios.json must contain an object')
  if (typeof value['formatVersion'] !== 'number') {
    throw new ScenarioError('scenarios.json has no formatVersion; it may not be an ltl demo artifact')
  }
  if (!Array.isArray(value['definitions'])) throw new ScenarioError('scenarios.json has no definitions')
  if (!Array.isArray(value['runs'])) throw new ScenarioError('scenarios.json has no runs')

  const document = value as unknown as Scenarios

  for (const definition of document.definitions) {
    const ids = new Set(definition.nodes.map((node) => node.id))
    if (ids.size !== definition.nodes.length) {
      throw new ScenarioError(`${definition.id}: two nodes share an id`)
    }
    if (!ids.has(definition.initial)) {
      throw new ScenarioError(`${definition.id}: initial names no node — '${definition.initial}'`)
    }
    for (const edge of definition.edges) {
      if (!ids.has(edge.from) || !ids.has(edge.to)) {
        throw new ScenarioError(`${definition.id}: edge ${edge.from} → ${edge.to} names a node that is not there`)
      }
    }
  }

  const known = new Set(document.definitions.map((definition) => definition.id))
  for (const run of document.runs) {
    if (!known.has(run.definition)) {
      throw new ScenarioError(`${run.id}: no definition named '${run.definition}'`)
    }
  }

  return document
}

export function definitionOf(scenarios: Scenarios, id: string): Definition | undefined {
  return scenarios.definitions.find((definition) => definition.id === id)
}

export function runOf(scenarios: Scenarios, traceId: string): RunEntry | undefined {
  return scenarios.runs.find((run) => run.id === traceId)
}

export function nodeOf(definition: Definition, id: string): DefinitionNode | undefined {
  return definition.nodes.find((node) => node.id === id)
}

/** The node an event belongs to, which is what makes a trace something a graph can be lit up by. */
export function nodeIdFor(definition: Definition, event: { kind: string; name?: string }): string | undefined {
  if (event.kind === 'step.start' || event.kind === 'step.finish') {
    return definition.nodes.find((node) => node.stepId === event.name)?.id
  }
  if (event.kind === 'tool.call' || event.kind === 'tool.result') {
    return definition.nodes.find((node) => node.toolId === event.name)?.id
  }
  if (event.kind === 'run.suspend' || event.kind === 'run.resume') {
    return definition.approval
  }
  if (event.kind === 'run.finish') {
    return definition.nodes.find((node) => node.kind === 'terminal')?.id
  }
  return undefined
}
