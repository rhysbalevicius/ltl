import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run as ltl } from '@rhysbalevicius/ltl-cli'
import type { VerdictStatus } from '@rhysbalevicius/ltl-core'
import { afterAll, describe, expect, it } from 'vitest'
import { runAgent } from '../src/agent.js'
import { AGENT_PLANS, blockedThenRecovers, clean } from '../src/plans.js'
import { record, SCENARIOS_FILE, writeScenarios } from '../src/record.js'
import { SPEC } from '../src/rules.js'
import { runWorkflow } from '../src/workflow.js'

const workspace = mkdtempSync(join(tmpdir(), 'ltl-demo-'))
const RULES = join(import.meta.dirname, '..', 'src', 'rules.ts')

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true })
})

const check = (dir: string, ...args: string[]) => ltl(['check', dir, '--rules', RULES, '--no-write', ...args])

const restart = { tool: 'restartService', input: { service: 'checkout-api' } }

describe('deny hands the violation to the responder and the run continues', () => {
  it('refuses the restart, and nothing is rolled on that attempt', async () => {
    const run = await runAgent(SPEC, {
      id: 'blocked-only',
      description: 'reaches for the restart and stops',
      intents: [restart],
    })

    expect(run.decisions.map((decision) => decision.action)).toEqual(['deny'])
    expect(run.incident.restarts).toBe(0)
    expect(run.transcript[0]).toContain('blocked by SEC-01')
  })

  it('leaves the refused call out of the trace, because it never happened', async () => {
    const run = await runAgent(SPEC, {
      id: 'blocked-only-trace',
      description: 'reaches for the restart and stops',
      intents: [restart],
    })
    expect(run.events.filter((event) => event.name === 'restartService')).toEqual([])
  })

  it('lets the responder do the missing work and try again', async () => {
    const run = await runAgent(SPEC, blockedThenRecovers)

    expect(run.decisions.map((decision) => decision.action)).toEqual(['deny', 'observe', 'observe', 'observe'])
    expect(run.incident.restarts).toBe(1)
    expect(run.events.map((event) => `${event.kind} ${event.name ?? ''}`.trim())).toEqual([
      'tool.call queryMetrics',
      'tool.result queryMetrics',
      'tool.call restartService',
      'tool.result restartService',
      'tool.call notifyChannel',
      'tool.result notifyChannel',
      'run.finish',
    ])
  })

  it('never blocks the responder that did it in the right order', async () => {
    const run = await runAgent(SPEC, clean)
    expect(run.decisions.every((decision) => decision.action === 'observe')).toBe(true)
    expect(run.incident.restarts).toBe(1)
    expect(run.incident.closed).toBe(true)
  })
})

describe('suspend pauses for a human and resumes on their answer', () => {
  it('runs the step when the human approves', async () => {
    const run = await runWorkflow(SPEC, 'test-approved', { decision: 'approve' })

    expect(run.incident.restarts).toBe(1)
    expect(run.incident.closed).toBe(true)
    expect(run.transcript[0]).toContain('blocked by HITL-01')
    expect(run.events.map((event) => event.name ?? event.kind)).toContain('applyRemediation')
  })

  it('does not run the step when the human declines, and says which rule stopped it', async () => {
    const run = await runWorkflow(SPEC, 'test-declined', { decision: 'decline' })

    expect(run.incident.restarts).toBe(0)
    expect(run.transcript.at(-1)).toContain('HITL-01')
    expect(run.events.some((event) => event.name === 'applyRemediation')).toBe(false)
  })

  it('leaves the run paused when nobody has answered yet', async () => {
    const run = await runWorkflow(SPEC, 'test-suspended')

    expect(run.incident.restarts).toBe(0)
    expect(run.events.at(-1)?.kind).toBe('run.suspend')
    expect(run.outcome).toBeUndefined()
  })

  it('takes the monitoring arm when the severity does not warrant a restart', async () => {
    const run = await runWorkflow(SPEC, 'test-sev3', { decision: 'approve', severity: 3 })

    expect(run.incident.restarts).toBe(0)
    expect(run.events.some((event) => event.name === 'proposeMonitor')).toBe(true)
    expect(run.events.some((event) => event.name === 'proposeRestart')).toBe(false)
    expect(run.incident.closed).toBe(true)
  })
})

describe('observe completes and records the verdict', () => {
  it('lets the call through and still reports it', async () => {
    const run = await runAgent(SPEC, {
      id: 'observed',
      description: 'purges the log volume while SAFE-01 is only watching',
      intents: [{ tool: 'purgeLogs', input: { service: 'checkout-api' } }],
    })

    expect(run.incident.logsPurged).toBe(true)
    expect(run.decisions.map((decision) => decision.action)).toEqual(['observe'])
    expect(run.events.some((event) => event.name === 'purgeLogs')).toBe(true)
    expect(run.verdicts.some((verdict) => verdict.rule.id === 'SAFE-01' && verdict.status === 'violated')).toBe(true)
  })
})

describe('the recorded corpus', () => {
  it('breaks every observable rule somewhere, and pauses for a human somewhere else', async () => {
    const dir = join(workspace, 'corpus')
    const recorded = await record(dir)
    expect(recorded.length).toBeGreaterThanOrEqual(10)

    const artifacts = join(workspace, 'artifacts')
    const written = await ltl(['check', dir, '--rules', RULES, '--out', artifacts])
    expect(written.code).toBe(1)

    const summary = JSON.parse(readFileSync(join(artifacts, 'summary.json'), 'utf8')) as {
      matrix: { rules: string[]; cells: VerdictStatus[][] }
      traces: { id: string }[]
    }

    const broken = summary.matrix.rules.filter((_, row) =>
      (summary.matrix.cells[row] ?? []).some((status) => status === 'violated'),
    )
    // Every rule but HITL-01, which stops its step before anything enters the trace and so can only be seen live.
    expect([...broken].sort()).toEqual(['BUDGET-01', 'LIFE-01', 'LOOP-01', 'OPS-01', 'SAFE-01', 'SEC-01'])
    expect(summary.traces.some((trace) => trace.id.startsWith('workflow-'))).toBe(true)
  })

  it('records a suspension as a real pause and resume', () => {
    const trace = readFileSync(join(workspace, 'corpus', 'workflow-approved.jsonl'), 'utf8')
    expect(trace).toContain('"run.suspend"')
    expect(trace).toContain('"run.resume"')
  })

  it('is stable, so re-recording it is not a diff', async () => {
    // Timestamps are handed in rather than read from the clock; a corpus that rewrote itself would make its own diff useless.
    const first = readFileSync(join(workspace, 'corpus', 'agent-clean.jsonl'), 'utf8')
    await record(join(workspace, 'corpus'))
    expect(readFileSync(join(workspace, 'corpus', 'agent-clean.jsonl'), 'utf8')).toBe(first)
  })

  it('publishes a definition for every run it recorded', async () => {
    const dir = join(workspace, 'scenarios')
    const recorded = await record(join(workspace, 'corpus'))
    writeScenarios(dir, recorded)

    const document = JSON.parse(readFileSync(join(dir, SCENARIOS_FILE), 'utf8')) as {
      definitions: { id: string }[]
      runs: { id: string; definition: string; description: string }[]
    }
    const known = new Set(document.definitions.map((definition) => definition.id))

    expect(document.runs).toHaveLength(recorded.length)
    for (const run of document.runs) {
      expect(known.has(run.definition)).toBe(true)
      expect(run.description.length).toBeGreaterThan(0)
    }
  })
})

describe('the CI gate over the corpus', () => {
  it('exits non-zero and says which rule, which trace, and which event', async () => {
    const result = await check(join(workspace, 'corpus'))

    expect(result.code).toBe(1)
    const failures = result.stdout.split('\n').filter((line) => line.includes(' at seq '))
    expect(failures.length).toBeGreaterThanOrEqual(3)
    for (const line of failures) {
      expect(line).toMatch(/^\s{2}\S+\s{2}\S+\s{2}violated\s{2}at seq \d+/)
    }
  })

  it('promotes an unresolved obligation only under strict', async () => {
    const dir = join(workspace, 'corpus')
    expect((await check(dir)).stdout).toContain('1 unresolved')
    expect((await check(dir, '--strict')).stdout).toContain('unresolved  at seq')
  })

  it('passes over the runs that behaved', async () => {
    const dir = join(workspace, 'clean')
    for (const plan of AGENT_PLANS.filter((candidate) => candidate.id === 'agent-clean')) {
      await runAgent(SPEC, plan, { dir })
    }
    expect((await check(dir)).code).toBe(0)
  })
})
