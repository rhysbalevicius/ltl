import { describe, expect, it } from 'vitest'
import { edgeKey, runStateAt } from '../src/runState.js'
import { definition, events, refusals } from './fixtures.js'

const AGENT = 'oncall-responder'
const WORKFLOW = 'incident-response'

const stateOf = (definitionId: string, traceId: string, cursor: number) =>
  runStateAt(definition(definitionId), events(traceId), refusals(traceId), cursor)

describe('a recorded run lights up the graph it ran through', () => {
  it('marks the node an event names, and leaves the rest idle', () => {
    const state = stateOf(AGENT, 'agent-clean', 0)

    expect(state.nodes.get('readRunbook')?.state).toBe('active')
    expect(state.nodes.get('restartService')?.state).toBe('idle')
    expect(state.focus).toBe('readRunbook')
  })

  it('closes a node when its result arrives', () => {
    expect(stateOf(AGENT, 'agent-clean', 1).nodes.get('readRunbook')?.state).toBe('done')
  })

  it('routes through the decision node, so a tool and the next tool are joined by the loop', () => {
    const state = stateOf(AGENT, 'agent-clean', 2)

    expect(state.edges.get(edgeKey('assess', 'readRunbook'))?.count).toBe(1)
    expect(state.edges.get(edgeKey('readRunbook', 'assess'))?.count).toBe(1)
    expect(state.edges.get(edgeKey('assess', 'queryMetrics'))?.count).toBe(1)
  })

  it('counts a node the run entered more than once', () => {
    const state = stateOf(WORKFLOW, 'workflow-approved', 12)

    expect(state.nodes.get('runDiagnostics')?.visits).toBe(3)
    expect(state.edges.get(edgeKey('runDiagnostics', 'runDiagnostics'))?.count).toBe(2)
  })

  it('does not count the entry node as an event of its own', () => {
    // The entry node stands for the run arriving. Counting it once per first event would claim a step that never ran.
    expect(stateOf(WORKFLOW, 'workflow-approved', 0).nodes.get('ingestAlert')?.visits).toBe(1)
    expect(stateOf(AGENT, 'agent-clean', 0).nodes.get('alert')?.visits).toBe(1)
  })
})

describe('the states no trace can carry', () => {
  it('shows a refused call at the position the refused event would have taken', () => {
    const state = stateOf(AGENT, 'agent-blocked-then-recovered', 0)

    expect(state.nodes.get('restartService')?.state).toBe('refused')
    expect(state.nodes.get('restartService')?.refusal?.ruleIds).toEqual(['SEC-01'])
    // The reach was made and turned back: the edge is attempted, not travelled.
    expect(state.edges.get(edgeKey('assess', 'restartService'))?.attempted).toBe(true)
    expect(state.edges.get(edgeKey('assess', 'restartService'))?.count).toBe(0)
  })

  it('lets the recovery overwrite the refusal once the call really happens', () => {
    const state = stateOf(AGENT, 'agent-blocked-then-recovered', 3)

    expect(state.nodes.get('restartService')?.state).toBe('done')
    expect(state.edges.get(edgeKey('assess', 'restartService'))?.count).toBe(1)
  })

  it('holds the refusal for a run that took the block as a no', () => {
    const state = stateOf(AGENT, 'agent-blocked-and-stopped', 2)
    expect(state.nodes.get('restartService')?.state).toBe('refused')
    expect(state.nodes.get('restartService')?.visits).toBe(0)
  })

  it('marks the arm of a branch the run passed without entering', () => {
    const state = stateOf(WORKFLOW, 'workflow-approved', 12)

    expect(state.nodes.get('proposeRestart')?.state).toBe('done')
    expect(state.nodes.get('proposeMonitor')?.state).toBe('skipped')
  })

  it('leaves an agent tool idle rather than skipped, because it is still available', () => {
    const state = stateOf(AGENT, 'agent-clean', 10)
    expect(state.nodes.get('purgeLogs')?.state).toBe('idle')
  })

  it('pauses the step a suspension belongs to', () => {
    const state = stateOf(WORKFLOW, 'workflow-approved', 12)
    expect(state.nodes.get('applyRemediation')?.state).toBe('suspended')
  })

  it('fails a call that was still open when the run ended', () => {
    const trace = events('agent-pager-unreachable')
    const state = stateOf(AGENT, 'agent-pager-unreachable', trace.length - 1)

    expect(state.nodes.get('pageOncall')?.state).toBe('failed')
    expect(state.nodes.get('report')?.state).toBe('done')
  })
})

describe('the cursor is the whole story', () => {
  it('shows nothing beyond it', () => {
    const state = stateOf(AGENT, 'agent-clean', 0)
    expect([...state.nodes.values()].filter((node) => node.state === 'done')).toHaveLength(1)
  })

  it('is clamped to the events that exist', () => {
    const trace = events('agent-clean')
    expect(stateOf(AGENT, 'agent-clean', 9_999)).toEqual(stateOf(AGENT, 'agent-clean', trace.length - 1))
  })

  it('is empty before anything ran', () => {
    const state = runStateAt(definition(AGENT), [], [], 0)
    expect([...state.nodes.values()].every((node) => node.state === 'idle')).toBe(true)
    expect([...state.edges.values()].every((edge) => edge.count === 0)).toBe(true)
  })
})
