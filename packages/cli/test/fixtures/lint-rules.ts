import { LTL, P } from '@rhysbalevicius/ltl-core'

export const rules = [
  {
    id: 'WIDE-01',
    description: 'a very wide response window',
    formula: LTL.always(LTL.implies(P.toolCall(), LTL.eventually(P.toolResult(), { within: 50_000 }))),
  },
]
