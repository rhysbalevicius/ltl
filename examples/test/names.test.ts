import { lintNames } from '@rhysbalevicius/ltl-core'
import { describe, expect, it } from 'vitest'
import { SPEC } from '../src/rules.js'
import { createIncident } from '../src/incident.js'
import { createTools } from '../src/tools.js'
import { buildWorkflow } from '../src/workflow.js'

/**
 * The rule set, checked against the tools and steps that actually exist.
 *
 * This is the drift no type can catch here: these tools are built per run by a factory and closed over incident state, so
 * there is no symbol for a rule to reference and every name in `rules.ts` is a copy. Rename a tool and the rule keeps
 * matching something nothing emits — quietly satisfied forever, which reads exactly like a rule that is working.
 */
const tools = Object.values(createTools(createIncident()))
const steps = Object.values(buildWorkflow('incident-response', createIncident(), () => 3 as const).steps ?? {})

describe('the demo rule set is about things that exist', () => {
  it('names a tool for every tool proposition it carries', () => {
    expect(lintNames(SPEC, { tools })).toEqual([])
  })

  it('names a step for every step proposition it carries', () => {
    expect(lintNames(SPEC, { steps })).toEqual([])
  })

  // The assertions above only mean something if the lint can see this rule set at all.
  it('would notice if a tool were renamed out from under it', () => {
    const renamed = tools.map((tool) => (tool.id === 'restartService' ? { ...tool, id: 'rollPods' } : tool))
    const warnings = lintNames(SPEC, { tools: renamed })

    // Two rules are about restartService, and each names it in its own clause.
    expect(warnings.map((warning) => warning.code)).toEqual(['unknown-tool', 'unknown-tool'])
    expect(warnings.every((warning) => warning.message.includes("no tool called 'restartService'"))).toBe(true)
    // A rename is not a typo, so nothing is suggested — `rollPods` resembles nothing a rule asked for.
    expect(warnings.some((warning) => warning.message.includes('did you mean'))).toBe(false)
  })

  it('would notice a typo, and say what it was reaching for', () => {
    const typo = tools.map((tool) => (tool.id === 'purgeLogs' ? { ...tool, id: 'purgeLog' } : tool))
    expect(lintNames(SPEC, { tools: typo })[0]?.message).toContain("did you mean 'purgeLog'?")
  })
})
