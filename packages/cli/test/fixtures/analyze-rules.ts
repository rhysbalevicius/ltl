import { LTL, P, Presets } from '@rhysbalevicius/ltl-core'
import type { MonitorSpec } from '@rhysbalevicius/ltl-core'

/** A step may not transfer before the balance step has finished — a property a declaration can be checked against. */
export const STEP_01 = {
  id: 'STEP-01',
  description: 'the transfer step runs only after the balance step finished',
  formula: LTL.always(LTL.implies(P.stepStart('transferFunds'), LTL.once(P.stepFinish('checkBalance')))),
}

export const SEC_01 = Presets.requireBefore('transferFunds', 'checkBalance', { id: 'SEC-01' })

export const SPEC: MonitorSpec = { rules: [STEP_01, SEC_01] }

export default SPEC
