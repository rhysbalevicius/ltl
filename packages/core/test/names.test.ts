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

/**
 * Whatever the caller already holds.
 *
 * A lint nobody can feed is a lint nobody runs, and the set of things that exist arrives in a different shape depending on
 * where you are standing: a list of ids in a config, the objects themselves after `createTool`, or the record a guard was
 * handed. All three describe the same set.
 */
describe('the shapes a tool set arrives in', () => {
  it('takes a list of ids', () => {
    expect(lintNames({ rules: [SEC_01] }, { tools: ['queryMetrics', 'restartService'] })).toEqual([])
  })

  it('takes a list of the tools', () => {
    expect(lintNames({ rules: [SEC_01] }, { tools: [queryMetrics, restartService] })).toEqual([])
  })

  it('takes the two mixed, because a codebase is rarely uniform', () => {
    expect(lintNames({ rules: [SEC_01] }, { tools: ['queryMetrics', restartService] })).toEqual([])
  })

  it('takes the record a guard is handed', () => {
    expect(lintNames({ rules: [SEC_01] }, { tools: { queryMetrics, restartService } })).toEqual([])
  })

  /**
   * The guard names a tool `tool.id ?? key`, so this has to as well.
   *
   * Reading a record any other way would let the lint disagree with the thing it is checking — flagging a rule about a
   * tool the guard is perfectly happy to name.
   */
  it('falls back to the record key exactly as the guard does', () => {
    expect(lintNames({ rules: [SEC_01] }, { tools: { queryMetrics: {}, restartService: {} } })).toEqual([])
  })

  it('has nothing to read from a list entry with no id, since a list has no key', () => {
    expect(lintNames({ rules: [SEC_01] }, { tools: [{}, restartService] })[0]?.message).toContain('queryMetrics')
  })
})
