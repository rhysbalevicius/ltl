import { describe, expect, it } from 'vitest'
import { Checks, lintNames, LTL, P, Presets } from '../src/index.js'

const queryMetrics = { id: 'queryMetrics' }
const restartService = { id: 'restartService' }
const applyRemediation = { id: 'applyRemediation' }

const SEC_01 = Presets.requireBefore('restartService', 'queryMetrics', { id: 'SEC-01' })
const TOOLS = { tools: [queryMetrics, restartService] }

describe('names a rule set uses that nothing provides', () => {
  it('says nothing when every name exists', () => {
    expect(lintNames({ rules: [SEC_01] }, TOOLS)).toEqual([])
  })

  it('flags a tool the guard does not have', () => {
    const [warning, ...rest] = lintNames({ rules: [SEC_01] }, { tools: [queryMetrics] })
    expect(rest).toEqual([])
    expect(warning?.code).toBe('unknown-tool')
    expect(warning?.path).toBe('rules[0].formula')
    expect(warning?.message).toContain("no tool called 'restartService'")
  })

  it('suggests the name a typo was reaching for', () => {
    const typo = Presets.requireBefore('restartServcie', 'queryMetrics', { id: 'SEC-01' })
    expect(lintNames({ rules: [typo] }, TOOLS)[0]?.message).toContain("did you mean 'restartService'?")
  })

  it('does not invent a suggestion for a name nothing resembles', () => {
    const other = Presets.requireBefore('sendInvoice', 'queryMetrics', { id: 'X' })
    expect(lintNames({ rules: [other] }, TOOLS)[0]?.message).not.toContain('did you mean')
  })

  it('reads the tool a check is scoped to', () => {
    const spec = { rules: [], checks: [Checks.callBudget({ tool: 'searchDocs', max: 2 })] }
    const [warning] = lintNames(spec, TOOLS)
    expect(warning?.code).toBe('unknown-tool')
    expect(warning?.path).toBe('checks[0].tool')
  })

  it('says nothing about an unscoped check, which is about every tool', () => {
    expect(lintNames({ rules: [], checks: [Checks.callBudget({ max: 8 })] }, TOOLS)).toEqual([])
  })
})

describe('what the lint refuses to guess about', () => {
  const HITL = Presets.requireHumanBefore(P.stepStart('applyRemediation'), { id: 'HITL-01' })

  it('leaves steps alone when only tools were supplied', () => {
    // The common case is a tool guard, which knows nothing about steps. Flagging them would make the lint unusable there.
    expect(lintNames({ rules: [HITL] }, TOOLS)).toEqual([])
  })

  it('checks steps against steps when they are supplied', () => {
    expect(lintNames({ rules: [HITL] }, { steps: [applyRemediation] })).toEqual([])
    expect(lintNames({ rules: [HITL] }, { steps: [{ id: 'closeIncident' }] })[0]?.code).toBe('unknown-step')
  })

  it('does not confuse a step name with a tool name', () => {
    // `applyRemediation` is a step. Supplied only as a tool, it is still not a tool.
    expect(lintNames({ rules: [HITL] }, { tools: [applyRemediation], steps: [applyRemediation] })).toEqual([])
  })

  it('says nothing at all when nothing was supplied', () => {
    expect(lintNames({ rules: [SEC_01] }, {})).toEqual([])
  })

  it('ignores a matcher with no name, which is about every event of its kind', () => {
    const any = { id: 'ANY', description: 'every call is answered', formula: LTL.always(LTL.atom(P.toolCall())) }
    expect(lintNames({ rules: [any] }, TOOLS)).toEqual([])
  })

  it('ignores a custom predicate, which carries code rather than a name', () => {
    const custom = {
      id: 'CUSTOM',
      description: 'arbitrary',
      formula: LTL.always(LTL.atom(P.custom('overLimit', () => false))),
    }
    expect(lintNames({ rules: [custom] }, TOOLS)).toEqual([])
  })

  it('takes names as readily as it takes the things', () => {
    expect(lintNames({ rules: [SEC_01] }, { tools: ['queryMetrics', 'restartService'] })).toEqual([])
  })
})
