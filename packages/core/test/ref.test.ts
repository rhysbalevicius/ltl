import { describe, expect, it } from 'vitest'
import { Checks, describeFormula, idOf, isIdentified, LTL, P, Presets, Reachability } from '../src/index.js'

/**
 * A tool, as far as the engine is concerned: something with an id.
 *
 * Shaped like what `createTool` returns, and deliberately not imported from anywhere — the whole point of the structural
 * type is that the engine never learns what a Mastra tool is.
 */
const restartService = { id: 'restartService', description: 'rolls the pods', execute: () => undefined }
const queryMetrics = { id: 'queryMetrics', description: 'error rate and saturation', execute: () => undefined }
const applyRemediation = { id: 'applyRemediation', execute: () => undefined }

describe('naming a tool by the tool', () => {
  it('builds the same proposition the string builds', () => {
    expect(P.toolCall(restartService)).toEqual(P.toolCall('restartService'))
    expect(P.toolResult(queryMetrics)).toEqual(P.toolResult('queryMetrics'))
    expect(P.stepStart(applyRemediation)).toEqual(P.stepStart('applyRemediation'))
  })

  it('builds the same rule a preset builds from names', () => {
    const bySymbol = Presets.requireBefore(restartService, queryMetrics)
    const byName = Presets.requireBefore('restartService', 'queryMetrics')

    expect(describeFormula(bySymbol.formula)).toBe(describeFormula(byName.formula))
    expect(bySymbol.id).toBe(byName.id)
  })

  it('scopes a check the same way', () => {
    expect(Checks.callBudget({ tool: queryMetrics, max: 2 }).label).toBe(
      Checks.callBudget({ tool: 'queryMetrics', max: 2 }).label,
    )
    expect(Checks.loop({ tool: restartService, n: 3 }).label).toBe('loop(restartService, n=3)')
  })

  it('names a step in a reachability rule the same way', () => {
    expect(describeFormula(Reachability.alwaysReachable(applyRemediation).formula)).toBe(
      'AG EF stepStart(applyRemediation)',
    )
  })

  /**
   * The reason the feature exists.
   *
   * A rule holding a copy of an id keeps matching a name nothing emits once the tool is renamed — it does not fail, it
   * quietly stops firing. A rule holding the tool follows it.
   */
  it('follows the tool when its id changes', () => {
    const renamed = { ...restartService, id: 'rollPods' }
    expect(describeFormula(Presets.requireBefore(renamed, queryMetrics).formula)).toContain('toolCall(rollPods)')
  })
})

describe('telling a tool from a proposition', () => {
  it('reads an id from either form', () => {
    expect(idOf('queryMetrics')).toBe('queryMetrics')
    expect(idOf(queryMetrics)).toBe('queryMetrics')
  })

  // Nothing in the formula language carries an `id`: every node is discriminated by `kind`, and so is every matcher.
  it('does not mistake a matcher or a formula for a tool', () => {
    expect(isIdentified(P.toolCall('queryMetrics'))).toBe(false)
    expect(isIdentified(LTL.always(LTL.atom(P.toolCall('queryMetrics'))))).toBe(false)
    expect(isIdentified(undefined)).toBe(false)
    expect(isIdentified(null)).toBe(false)
    expect(isIdentified({ id: 7 })).toBe(false)
  })

  it('still takes a proposition where one is meant', () => {
    const rule = Presets.requireHumanBefore(P.stepStart(applyRemediation))
    expect(describeFormula(rule.formula)).toBe('G(stepStart(applyRemediation) -> O runResume)')
  })
})
