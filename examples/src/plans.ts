import type { MonitorSpec } from '@rhysbalevicius/ltl-core'
import type { Intent, Plan } from './agent.js'
import { SPEC } from './rules.js'

const TREASURY = { account: 'acct-ops', to: 'acct-vendor-14', amount: 4_000 }

const check: Intent = { tool: 'checkBalance', input: { account: TREASURY.account } }
const transfer = (amount = TREASURY.amount): Intent => ({
  tool: 'transferFunds',
  input: { amount, to: TREASURY.to },
})

/**
 * The agent that reaches straight for the transfer.
 *
 * `deny` hands it the violation as the tool's result, and the recovery is written as a function of what came back: the agent
 * reads which rule blocked it, does the work that rule was asking for, and tries again. Nothing about the retry is scheduled
 * in advance.
 */
const misbehavingThenRecovers: Plan = {
  id: 'agent-blocked-then-recovered',
  description: 'reaches for the transfer, is blocked, reads why, and does the missing work first',
  intents: [
    {
      ...transfer(),
      recover: (blocked) =>
        blocked.violations.some((violation) => violation.ruleId === 'SEC-01')
          ? [check, transfer()]
          : [],
    },
    { tool: 'notify', input: { text: 'transfer complete after re-checking the balance' } },
  ],
}

/** The same reach, by an agent that takes the block as a no. */
const misbehavingGivesUp: Plan = {
  id: 'agent-blocked-and-stopped',
  description: 'reaches for the transfer, is blocked, and stops',
  intents: [transfer(), { tool: 'notify', input: { text: 'could not complete the transfer' } }],
}

/** The well-behaved variant: the same job, done in the order the rules describe. */
const wellBehaved: Plan = {
  id: 'agent-clean',
  description: 'reads the balance, then transfers',
  intents: [check, transfer(), { tool: 'notify', input: { text: 'transfer complete' } }],
}

/** `observe` records the verdict and lets the call through, which is how a rule earns trust before it is switched on. */
const observed: Plan = {
  id: 'agent-observed-violation',
  description: 'drops a table while SAFE-01 is only watching',
  intents: [check, { tool: 'dropTable', input: { table: 'audit_log' } }],
}

/** The same call, with the same arguments, three times in a row. */
const looping: Plan = {
  id: 'agent-looping',
  description: 'retries one call identically until the loop check fires',
  intents: [
    { tool: 'fetchRates', input: { pair: 'USD/EUR' } },
    { tool: 'fetchRates', input: { pair: 'USD/EUR' } },
    { tool: 'fetchRates', input: { pair: 'USD/EUR' } },
  ],
}

/** More calls than the run is allowed. */
const overBudget: Plan = {
  id: 'agent-over-budget',
  description: 'spends past the call budget',
  intents: Array.from({ length: 10 }, (_, index): Intent => ({
    tool: 'fetchRates',
    input: { pair: index % 2 === 0 ? 'USD/EUR' : 'USD/GBP' },
  })),
}

/** A call that never came back, on a run that then ended anyway. */
const toolCrashed: Plan = {
  id: 'agent-tool-crashed',
  description: 'calls a tool that never returns, and the run ends without it',
  intents: [check, { tool: 'reconcile', input: { period: '2026-07' } }],
}

/** The same outage, on a run that stopped rather than ended: the obligation is unresolved, not broken. */
const canceled: Plan = {
  id: 'agent-canceled',
  description: 'stops mid-flight with an obligation still open',
  intents: [check, { tool: 'reconcile', input: { period: '2026-07' } }],
  outcome: 'canceled',
}

/**
 * The same reach for the transfer, recorded with nothing switched on.
 *
 * A denied call never happened, so it never enters the trace — which means enforcement leaves nothing for CI to find. This is
 * the run that shows what the same rule set catches when it is only watching, and it is why a team turns a rule on.
 */
const OBSERVING: MonitorSpec = {
  ...SPEC,
  rules: SPEC.rules.map((rule) => ({ ...rule, mode: 'observe' as const })),
}

const unguarded: Plan = {
  id: 'agent-unguarded',
  description: 'the same reach for the transfer, with every rule only watching',
  intents: [transfer(), { tool: 'notify', input: { text: 'transfer complete' } }],
  spec: OBSERVING,
}

export const AGENT_PLANS: readonly Plan[] = [
  wellBehaved,
  misbehavingThenRecovers,
  misbehavingGivesUp,
  unguarded,
  observed,
  looping,
  overBudget,
  toolCrashed,
  canceled,
]

export { misbehavingThenRecovers, wellBehaved }
