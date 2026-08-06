import { describe, expect, it } from 'vitest'
import { apiUrl, artifactBase, hashFor, routeFromHash } from '../src/load.js'
import { definitionOf, nodeIdFor, parseScenarios, runOf, ScenarioError } from '../src/scenario.js'
import { nodesNamedBy } from '../src/subjects.js'
import { definition, scenarios, summary, verdicts } from './fixtures.js'

const AGENT = 'oncall-responder'
const WORKFLOW = 'incident-response'

const sound = {
  formatVersion: 1,
  definitions: [
    {
      id: 'd',
      kind: 'workflow',
      label: 'd',
      description: '',
      initial: 'a',
      integration: [{ text: 'const guarded = guardTools(monitor, tools)', kind: 'added' }],
      nodes: [{ id: 'a', label: 'a', kind: 'step', stepId: 'a', column: 0, row: 0 }],
      edges: [],
    },
  ],
  runs: [{ id: 'r', definition: 'd', description: 'r', refused: [] }],
}

describe('refusing a document that is not a scenarios artifact', () => {
  it('refuses one with no formatVersion', () => {
    expect(() => parseScenarios({ definitions: [], runs: [] })).toThrow(ScenarioError)
  })

  it('refuses an edge that names a node that is not there', () => {
    const broken = {
      ...sound,
      definitions: [{ ...sound.definitions[0], edges: [{ from: 'a', to: 'ghost', kind: 'sequence' }] }],
    }
    expect(() => parseScenarios(broken)).toThrow(/ghost/)
  })

  it('refuses an initial that names no node', () => {
    const broken = { ...sound, definitions: [{ ...sound.definitions[0], initial: 'nowhere' }] }
    expect(() => parseScenarios(broken)).toThrow(/nowhere/)
  })

  it('refuses a run pointing at a definition that is not published', () => {
    expect(() => parseScenarios({ ...sound, runs: [{ ...sound.runs[0], definition: 'other' }] })).toThrow(/other/)
  })

  it('accepts the artifact the recorder actually writes', () => {
    expect(scenarios().definitions.length).toBeGreaterThan(0)
    expect(runOf(scenarios(), 'agent-clean')?.definition).toBe(AGENT)
    expect(definitionOf(scenarios(), WORKFLOW)?.kind).toBe('workflow')
  })
})

describe('an event belongs to the node that produced it', () => {
  it('reads a step event by its step id', () => {
    expect(nodeIdFor(definition(WORKFLOW), { kind: 'step.start', name: 'applyRemediation' })).toBe('applyRemediation')
  })

  it('reads a tool event by its tool id', () => {
    expect(nodeIdFor(definition(AGENT), { kind: 'tool.result', name: 'queryMetrics' })).toBe('queryMetrics')
  })

  it('gives a suspension to the step that asked for it', () => {
    expect(nodeIdFor(definition(WORKFLOW), { kind: 'run.suspend' })).toBe('applyRemediation')
    // An agent has no approval step, so a suspension belongs to no node rather than to an arbitrary one.
    expect(nodeIdFor(definition(AGENT), { kind: 'run.suspend' })).toBeUndefined()
  })

  it('gives the end of the run to the terminal node', () => {
    expect(nodeIdFor(definition(AGENT), { kind: 'run.finish' })).toBe('report')
  })

  it('says nothing about an event the graph does not model', () => {
    expect(nodeIdFor(definition(AGENT), { kind: 'agent.message' })).toBeUndefined()
    expect(nodeIdFor(definition(AGENT), { kind: 'tool.call', name: 'nosuchtool' })).toBeUndefined()
  })
})

describe('the nodes a rule is about', () => {
  const rule = (id: string) => {
    const found = summary().rules.find((entry) => entry.id === id)
    if (found === undefined) throw new Error(`no rule ${id}`)
    return found
  }

  it('names exactly the tools a two-tool ordering rule mentions', () => {
    expect([...nodesNamedBy(definition(AGENT), rule('SEC-01'))].sort()).toEqual(['queryMetrics', 'restartService'])
  })

  it('names the step a human-approval rule guards', () => {
    expect([...nodesNamedBy(definition(WORKFLOW), rule('HITL-01'))].sort()).toEqual(['applyRemediation'])
  })

  it('names every tool for a rule with no name to match on', () => {
    const named = nodesNamedBy(definition(AGENT), rule('OPS-01'))
    expect(named.size).toBe(definition(AGENT).nodes.filter((node) => node.kind === 'tool').length)
  })

  it('names every tool for a native check, which counts calls rather than naming one', () => {
    expect(nodesNamedBy(definition(AGENT), rule('BUDGET-01')).has('purgeLogs')).toBe(true)
  })

  it('names nothing a definition does not have', () => {
    // SAFE-01 is about purgeLogs, which the workflow never calls.
    expect(nodesNamedBy(definition(WORKFLOW), rule('SAFE-01')).size).toBe(0)
  })
})

describe('every recorded run is renderable against its own definition', () => {
  it('resolves every event to a node, or to nothing the graph claims to model', () => {
    for (const run of scenarios().runs) {
      const graph = definition(run.definition)
      for (const verdict of verdicts(run.id)) {
        const name = verdict.cause?.event.name
        if (name === undefined) continue
        const modelled = graph.nodes.some((node) => node.stepId === name || node.toolId === name)
        expect(modelled, `${run.id}: ${name} is blamed but not drawn`).toBe(true)
      }
    }
  })
})

describe('the address of what is on screen', () => {
  it('round-trips a replay route', () => {
    expect(routeFromHash(hashFor({ mode: 'replay', run: 'agent-clean' }))).toEqual({
      mode: 'replay',
      run: 'agent-clean',
    })
  })

  it('round-trips a live route', () => {
    expect(routeFromHash(hashFor({ mode: 'live', definition: WORKFLOW }))).toEqual({
      mode: 'live',
      definition: WORKFLOW,
    })
  })

  it('falls back to replay for anything it does not recognise', () => {
    expect(routeFromHash('')).toEqual({ mode: 'replay', run: undefined })
    expect(routeFromHash('#/nonsense')).toEqual({ mode: 'replay', run: undefined })
  })
})

describe('where the demo asks for things', () => {
  it('anchors an artifact directory on the build base rather than on the current path', () => {
    expect(artifactBase('demo')).toBe('/demo/')
    expect(artifactBase('./demo')).toBe('/demo/')
    expect(artifactBase('/elsewhere')).toBe('/elsewhere/')
    expect(artifactBase('https://example.com/runs')).toBe('https://example.com/runs/')
  })

  it('anchors a live endpoint the same way', () => {
    // A bare relative path resolves against the reader's URL, so an embedded instance probed a path under the guide it sat in.
    expect(apiUrl('api/health')).toBe('/api/health')
    expect(apiUrl('api/runs?definition=x')).toBe('/api/runs?definition=x')
  })
})
