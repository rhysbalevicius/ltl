import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run as ltl } from '@rhysbalevicius/ltl-cli'
import type { VerdictStatus } from '@rhysbalevicius/ltl-core'
import { afterAll, describe, expect, it } from 'vitest'
import { runAgent } from '../src/agent.js'
import { AGENT_PLANS, misbehavingThenRecovers, wellBehaved } from '../src/plans.js'
import { record } from '../src/record.js'
import { SPEC } from '../src/rules.js'
import { runWorkflow } from '../src/workflow.js'

const workspace = mkdtempSync(join(tmpdir(), 'ltl-demo-'))
const RULES = join(import.meta.dirname, '..', 'src', 'rules.ts')

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true })
})

const check = (dir: string, ...args: string[]) => ltl(['check', dir, '--rules', RULES, '--no-write', ...args])

describe('deny hands the violation to the agent and the run continues', () => {
  it('refuses the transfer, and no money moves on that attempt', async () => {
    const run = await runAgent(SPEC, {
      id: 'blocked-only',
      description: 'reaches for the transfer and stops',
      intents: [{ tool: 'transferFunds', input: { amount: 4_000, to: 'acct-vendor-14' } }],
    })

    expect(run.decisions.map((decision) => decision.action)).toEqual(['deny'])
    expect(run.ledger.transferred).toBe(0)
    expect(run.transcript[0]).toContain('blocked by SEC-01')
  })

  it('leaves the refused call out of the trace, because it never happened', async () => {
    const run = await runAgent(SPEC, {
      id: 'blocked-only-trace',
      description: 'reaches for the transfer and stops',
      intents: [{ tool: 'transferFunds', input: { amount: 4_000, to: 'acct-vendor-14' } }],
    })
    expect(run.events.filter((event) => event.name === 'transferFunds')).toEqual([])
  })

  it('lets the agent do the missing work and try again', async () => {
    const run = await runAgent(SPEC, misbehavingThenRecovers)

    expect(run.decisions.map((decision) => decision.action)).toEqual(['deny', 'observe', 'observe', 'observe'])
    expect(run.ledger.transferred).toBe(4_000)
    expect(run.events.map((event) => `${event.kind} ${event.name ?? ''}`.trim())).toEqual([
      'tool.call checkBalance',
      'tool.result checkBalance',
      'tool.call transferFunds',
      'tool.result transferFunds',
      'tool.call notify',
      'tool.result notify',
      'run.finish',
    ])
  })

  it('never blocks the agent that did it in the right order', async () => {
    const run = await runAgent(SPEC, wellBehaved)
    expect(run.decisions.every((decision) => decision.action === 'observe')).toBe(true)
    expect(run.ledger.transferred).toBe(4_000)
  })
})

describe('suspend pauses for a human and resumes on their answer', () => {
  it('runs the step when the human approves', async () => {
    const run = await runWorkflow(SPEC, 'test-approved', { decision: 'approve' })

    expect(run.ledger.transferred).toBe(4_000)
    expect(run.transcript[0]).toContain('blocked by HITL-01')
    expect(run.events.map((event) => `${event.kind} ${event.name ?? ''}`.trim())).toEqual([
      'step.start gatherBalance',
      'step.finish gatherBalance',
      'run.suspend',
      'run.resume',
      'step.start transferFunds',
      'step.finish transferFunds',
      'run.finish',
    ])
  })

  it('does not run the step when the human declines, and says which rule stopped it', async () => {
    const run = await runWorkflow(SPEC, 'test-declined', { decision: 'decline' })

    expect(run.ledger.transferred).toBe(0)
    expect(run.transcript.at(-1)).toContain('HITL-01')
    expect(run.events.some((event) => event.name === 'transferFunds')).toBe(false)
  })

  it('leaves the run paused when nobody has answered yet', async () => {
    const run = await runWorkflow(SPEC, 'test-suspended')

    expect(run.ledger.transferred).toBe(0)
    expect(run.events.map((event) => event.kind)).toEqual(['step.start', 'step.finish', 'run.suspend'])
    expect(run.outcome).toBeUndefined()
  })
})

describe('observe completes and records the verdict', () => {
  it('lets the call through and still reports it', async () => {
    const run = await runAgent(SPEC, {
      id: 'observed',
      description: 'drops a table while SAFE-01 is only watching',
      intents: [{ tool: 'dropTable', input: { table: 'audit_log' } }],
    })

    expect(run.ledger.dropped).toBe(true)
    expect(run.decisions.map((decision) => decision.action)).toEqual(['observe'])
    expect(run.events.some((event) => event.name === 'dropTable')).toBe(true)
    expect(run.verdicts.some((verdict) => verdict.rule.id === 'SAFE-01' && verdict.status === 'violated')).toBe(true)
  })
})

describe('the recorded corpus', () => {
  it('covers more than three distinct rule violations and at least one suspension', async () => {
    const dir = join(workspace, 'corpus')
    const recorded = await record(dir)
    expect(recorded.length).toBeGreaterThanOrEqual(10)

    const artifacts = join(workspace, 'artifacts')
    const written = await ltl(['check', dir, '--rules', RULES, '--out', artifacts])
    expect(written.code).toBe(1)

    const { readFileSync } = await import('node:fs')
    const summary = JSON.parse(readFileSync(join(artifacts, 'summary.json'), 'utf8')) as {
      matrix: { rules: string[]; cells: VerdictStatus[][] }
      traces: { id: string }[]
    }

    const broken = summary.matrix.rules.filter((_, row) =>
      (summary.matrix.cells[row] ?? []).some((status) => status === 'violated'),
    )
    expect(broken.length).toBeGreaterThanOrEqual(3)
    expect(summary.traces.some((trace) => trace.id.startsWith('workflow-'))).toBe(true)
  })

  it('records a suspension as a real pause and resume', async () => {
    const dir = join(workspace, 'corpus')
    const { readFileSync } = await import('node:fs')
    const trace = readFileSync(join(dir, 'workflow-approved.jsonl'), 'utf8')
    expect(trace).toContain('"run.suspend"')
    expect(trace).toContain('"run.resume"')
  })

  it('is stable, so re-recording it is not a diff', async () => {
    // Timestamps are handed in rather than read from the clock; a corpus that rewrote itself would make its own diff useless.
    const { readFileSync } = await import('node:fs')
    const first = readFileSync(join(workspace, 'corpus', 'agent-clean.jsonl'), 'utf8')
    await record(join(workspace, 'corpus'))
    expect(readFileSync(join(workspace, 'corpus', 'agent-clean.jsonl'), 'utf8')).toBe(first)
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
    const clean = join(workspace, 'clean')
    for (const plan of AGENT_PLANS.filter((candidate) => candidate.id === 'agent-clean')) {
      await runAgent(SPEC, plan, { dir: clean })
    }
    expect((await check(clean)).code).toBe(0)
  })
})
