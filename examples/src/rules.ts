import { Checks, LTL, P, Patterns, Presets } from '@rhysbalevicius/ltl-core'
import type { MonitorSpec, Rule } from '@rhysbalevicius/ltl-core'

/**
 * A service may not be restarted until its metrics have been read.
 *
 * `deny` hands the violation back to the responder as the tool's result instead of ending the run, so a model can read what
 * blocked it and do the missing work. This is the mode that composes best with an agent, because it turns a guardrail into
 * feedback.
 */
export const SEC_01: Rule = Presets.requireBefore('restartService', 'queryMetrics', {
  id: 'SEC-01',
  description: 'restartService may not run before queryMetrics has returned',
  mode: 'deny',
})

/**
 * A remediation step may not run until a human has approved it.
 *
 * `suspend` pauses the workflow through the engine's own primitive, so the pause survives a restart the same way any other
 * suspension does, and the human's decision comes back as resume data. A completed approval is a resume, which is why the
 * rule is written against the run's own lifecycle rather than against a tool anyone could call.
 */
export const HITL_01: Rule = Presets.requireHumanBefore(P.stepStart('applyRemediation'), {
  id: 'HITL-01',
  description: 'the applyRemediation step requires a completed human approval',
  mode: 'suspend',
})

/**
 * Logs are the evidence of what caused the incident, so freeing disk by deleting them is never allowed.
 *
 * Written with the Layer 1 combinators, because a property this simple reads better as the logic it is. `observe` records
 * the verdict and lets the call through, which is how a rule earns trust before it is switched on.
 */
export const SAFE_01: Rule = {
  id: 'SAFE-01',
  description: 'purgeLogs never runs',
  formula: LTL.always(LTL.not(P.toolCall('purgeLogs'))),
  mode: 'observe',
}

/** Layer 2: every tool call is answered within four events, which catches a provider that quietly stops responding. */
export const OPS_01: Rule = {
  id: 'OPS-01',
  description: 'every tool call is answered within four events',
  formula: Patterns.response(P.toolCall(), P.toolResult(), { within: 4 }),
  mode: 'observe',
}

/** Once the incident is closed, the run is over: a further production change belongs to a new incident. */
export const LIFE_01: Rule = Presets.neverAfter('closeIncident', 'restartService', {
  id: 'LIFE-01',
  description: 'restartService never runs once closeIncident has run',
  mode: 'observe',
})

/** The rule set the demo runs against: three enforcement modes, three authoring layers, and two native checks. */
export const SPEC: MonitorSpec = {
  rules: [SEC_01, HITL_01, SAFE_01, OPS_01, LIFE_01],
  checks: [
    Checks.loop({ n: 3, id: 'LOOP-01', description: 'no tool call repeats identically three times in a row' }),
    Checks.callBudget({ max: 8, id: 'BUDGET-01', description: 'at most eight tool calls in a run' }),
  ],
}

export default SPEC
