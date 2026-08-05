import { checkTrace, Checks, LTL, P, Presets } from '@rhysbalevicius/ltl-core'
import type { MonitorSpec, TraceEvent } from '@rhysbalevicius/ltl-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { analyzeConsistency, analyzeVacuity, synthesizeWitness } from '../src/analysis.js'
import { openSolver } from '../src/solve.js'
import type { Solver } from '../src/reference.js'
import type { Z3Session } from '../src/solve.js'

let session: Z3Session
let solver: Solver

beforeAll(async () => {
  session = await openSolver()
  solver = session.solve
}, 60_000)

afterAll(() => {
  session?.close()
})

const transfer = P.toolCall('transferFunds')
const approve = P.toolResult('approve')
const drop = P.toolCall('dropTable')

function statusOf(spec: MonitorSpec, events: readonly TraceEvent[], ruleId: string): string {
  const terminal = new Map<string, string>()
  for (const verdict of checkTrace(spec, events, 'completed')) terminal.set(verdict.rule.id, verdict.status)
  return terminal.get(ruleId) ?? 'satisfied'
}

describe('vacuity', () => {
  it('says nothing about a rule set that is doing its job', async () => {
    const spec: MonitorSpec = {
      rules: [
        Presets.requireBefore('transferFunds', 'approve', { id: 'SEC-01' }),
        { id: 'SAFE-01', description: 'no drops', formula: LTL.always(LTL.not(drop)) },
      ],
    }
    const report = await analyzeVacuity(spec, { solver })
    expect(report.findings).toEqual([])
    expect(report.undecided).toEqual([])
  }, 60_000)

  it('names a rule no trace can satisfy', async () => {
    const spec: MonitorSpec = {
      rules: [{ id: 'BROKEN-01', description: 'both at once', formula: LTL.always(LTL.and(transfer, LTL.not(transfer))) }],
    }
    const report = await analyzeVacuity(spec, { solver })
    expect(report.findings.map((finding) => [finding.ruleId, finding.code])).toEqual([['BROKEN-01', 'unsatisfiable']])
  }, 60_000)

  it('names a rule whose antecedent the other rules make impossible', async () => {
    // SAFE-01 forbids dropTable outright, so a rule guarding what happens when dropTable runs can never fire.
    const spec: MonitorSpec = {
      rules: [
        { id: 'SAFE-01', description: 'no drops', formula: LTL.always(LTL.not(drop)) },
        { id: 'AUDIT-01', description: 'a drop needs an approval first', formula: LTL.always(LTL.implies(drop, LTL.once(approve))) },
      ],
    }
    const report = await analyzeVacuity(spec, { solver })
    const audit = report.findings.find((finding) => finding.ruleId === 'AUDIT-01')
    expect(audit?.code).toBe('never-fires')
    expect(audit?.message).toContain('vacuously')
  }, 60_000)

  it('names a rule the rest of the set already forces', async () => {
    const strict = LTL.always(LTL.not(transfer))
    const spec: MonitorSpec = {
      rules: [
        { id: 'STRICT-01', description: 'no transfers at all', formula: strict },
        { id: 'WEAK-01', description: 'a transfer needs an approval', formula: LTL.always(LTL.implies(transfer, LTL.once(approve))) },
      ],
    }
    const report = await analyzeVacuity(spec, { solver })
    const weak = report.findings.find((finding) => finding.ruleId === 'WEAK-01')
    expect(weak?.code === 'never-fires' || weak?.code === 'implied').toBe(true)
  }, 60_000)

  it('does not accuse a rule that can genuinely fail', async () => {
    const spec: MonitorSpec = {
      rules: [
        Presets.requireBefore('transferFunds', 'approve', { id: 'SEC-01' }),
        Presets.respondWithin(P.toolCall(), P.toolResult(), { id: 'OPS-01', within: 3 }),
      ],
    }
    const report = await analyzeVacuity(spec, { solver })
    expect(report.findings).toEqual([])
  }, 60_000)
})

describe('consistency', () => {
  it('produces a trace satisfying every rule at once, and the engine agrees', async () => {
    const spec: MonitorSpec = {
      rules: [
        Presets.requireBefore('transferFunds', 'approve', { id: 'SEC-01' }),
        { id: 'SAFE-01', description: 'no drops', formula: LTL.always(LTL.not(drop)) },
        Presets.respondWithin(P.toolCall(), P.toolResult(), { id: 'OPS-01', within: 3 }),
      ],
    }
    const report = await analyzeConsistency(spec, { solver })

    expect(report.consistent).toBe(true)
    expect(report.witness).toBeDefined()
    for (const rule of spec.rules) {
      expect(statusOf(spec, report.witness?.events ?? [], rule.id), rule.id).toBe('satisfied')
    }
  }, 60_000)

  it('names the rules that cannot hold together', async () => {
    const spec: MonitorSpec = {
      rules: [
        { id: 'MUST-01', description: 'always transfers', formula: LTL.always(transfer) },
        { id: 'NEVER-01', description: 'never transfers', formula: LTL.always(LTL.not(transfer)) },
        { id: 'IDLE-01', description: 'no drops', formula: LTL.always(LTL.not(drop)) },
      ],
    }
    const report = await analyzeConsistency(spec, { solver })

    expect(report.consistent).toBe(false)
    expect(report.conflict).toBeDefined()
    expect(new Set(report.conflict)).toEqual(new Set(['MUST-01', 'NEVER-01']))
  }, 60_000)

  it('narrows the conflict to the rules that actually matter', async () => {
    const spec: MonitorSpec = {
      rules: [
        { id: 'A', description: 'a', formula: LTL.always(transfer) },
        { id: 'B', description: 'b', formula: LTL.always(LTL.not(transfer)) },
        { id: 'C', description: 'c', formula: LTL.always(LTL.not(drop)) },
        { id: 'D', description: 'd', formula: LTL.always(LTL.implies(transfer, LTL.once(transfer))) },
      ],
    }
    const report = await analyzeConsistency(spec, { solver })
    expect(report.conflict).toHaveLength(2)
  }, 60_000)
})

describe('witness synthesis', () => {
  it('produces the shortest trace that breaks a rule, and the engine breaks on it', async () => {
    const spec: MonitorSpec = {
      rules: [Presets.requireBefore('transferFunds', 'approve', { id: 'SEC-01' })],
    }
    const report = await synthesizeWitness(spec, 'SEC-01', { solver })

    expect(report.witness).toBeDefined()
    expect(report.witness?.horizon).toBe(1)
    expect(statusOf(spec, report.witness?.events ?? [], 'SEC-01')).toBe('violated')
  }, 60_000)

  it('breaks only the rule it was asked about', async () => {
    const spec: MonitorSpec = {
      rules: [
        Presets.requireBefore('transferFunds', 'approve', { id: 'SEC-01' }),
        { id: 'SAFE-01', description: 'no drops', formula: LTL.always(LTL.not(drop)) },
      ],
    }
    const report = await synthesizeWitness(spec, 'SAFE-01', { solver })

    expect(statusOf(spec, report.witness?.events ?? [], 'SAFE-01')).toBe('violated')
    expect(statusOf(spec, report.witness?.events ?? [], 'SEC-01')).toBe('satisfied')
  }, 60_000)

  it('needs a longer trace for a rule that takes time to break', async () => {
    const spec: MonitorSpec = {
      rules: [Presets.respondWithin(P.toolCall('fetch'), P.toolResult('fetch'), { id: 'OPS-01', within: 2 })],
    }
    const report = await synthesizeWitness(spec, 'OPS-01', { solver })

    expect(report.witness).toBeDefined()
    expect(statusOf(spec, report.witness?.events ?? [], 'OPS-01')).toBe('violated')
  }, 60_000)

  it('says so rather than inventing one when no trace breaks the rule', async () => {
    const spec: MonitorSpec = {
      rules: [
        { id: 'STRICT-01', description: 'no transfers at all', formula: LTL.always(LTL.not(transfer)) },
        { id: 'WEAK-01', description: 'a transfer needs an approval', formula: LTL.always(LTL.implies(transfer, LTL.once(approve))) },
      ],
    }
    const report = await synthesizeWitness(spec, 'WEAK-01', { solver })
    expect(report.witness).toBeUndefined()
    expect(report.reason).toContain('WEAK-01')
  }, 60_000)

  it('refuses a rule it was never given', async () => {
    const report = await synthesizeWitness({ rules: [] }, 'NOPE', { solver })
    expect(report.reason).toContain('NOPE')
  }, 60_000)
})

describe('native checks', () => {
  it('are left to replay rather than encoded, and do not disturb the analysis', async () => {
    // A counter over whole events is not a proposition; the alphabet ignores it, and the rules are analysed as usual.
    const spec: MonitorSpec = {
      rules: [Presets.requireBefore('transferFunds', 'approve', { id: 'SEC-01' })],
      checks: [Checks.callBudget({ max: 3, id: 'BUDGET-01' })],
    }
    const report = await analyzeConsistency(spec, { solver })
    expect(report.consistent).toBe(true)
    expect(report.witness).toBeDefined()
  }, 60_000)
})
