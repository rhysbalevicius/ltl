import { Presets, Reachability } from '@rhysbalevicius/ltl-core'

/** The worked reachability claims, plus one linear rule so verification exercises both fragments at once. */
export const rules = [
  Reachability.neverForeclosed('riskCheck', 'notify', { id: 'R1' }),
  Reachability.neverForeclosed('escalate', 'transfer', { id: 'R2' }),
  Reachability.alwaysReachable('notify', { id: 'R3' }),
  Presets.requireBefore('transfer', 'riskCheck', { id: 'L1' }),
]
