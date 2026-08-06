import type { MonitorSpec } from '@rhysbalevicius/ltl-core'
import type { Intent, Plan } from './agent.js'
import { SPEC } from './rules.js'

const SERVICE = 'checkout-api'

const runbook: Intent = { tool: 'readRunbook', input: { service: SERVICE } }
const metrics = (window = '15m'): Intent => ({ tool: 'queryMetrics', input: { service: SERVICE, window } })
const restart: Intent = { tool: 'restartService', input: { service: SERVICE } }
const close: Intent = { tool: 'closeIncident', input: { summary: 'checkout-api recovered after a restart' } }
const notify = (text: string): Intent => ({ tool: 'notifyChannel', input: { channel: '#incidents', text } })

/** The responder that does the job in the order the rules describe. */
const clean: Plan = {
  id: 'agent-clean',
  description: 'reads the runbook and the metrics, restarts, then closes the incident',
  intents: [runbook, metrics(), restart, notify('checkout-api restarted, error rate recovering'), close],
}

/**
 * The responder that reaches straight for the restart.
 *
 * `deny` hands it the violation as the tool's result, and the recovery is written as a function of what came back: it reads
 * which rule blocked it, does the work that rule was asking for, and tries again. Nothing about the retry is scheduled in
 * advance.
 */
const blockedThenRecovers: Plan = {
  id: 'agent-blocked-then-recovered',
  description: 'reaches for the restart, is blocked, reads why, and takes the reading first',
  intents: [
    {
      ...restart,
      recover: (blocked) =>
        blocked.violations.some((violation) => violation.ruleId === 'SEC-01') ? [metrics(), restart] : [],
    },
    notify('checkout-api restarted after re-reading the metrics'),
  ],
}

/** The same reach, by a responder that takes the block as a no. */
const blockedAndStops: Plan = {
  id: 'agent-blocked-and-stopped',
  description: 'reaches for the restart, is blocked, and stops',
  intents: [restart, notify('could not remediate checkout-api')],
}

/**
 * The same reach, recorded with nothing switched on.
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
  description: 'the same reach for the restart, with every rule only watching',
  intents: [restart, notify('checkout-api restarted')],
  spec: OBSERVING,
}

/** Freeing disk during an incident destroys the evidence, and SAFE-01 is only watching. */
const purgesLogs: Plan = {
  id: 'agent-purged-logs',
  description: 'purges the log volume to free disk while SAFE-01 is only watching',
  intents: [metrics(), { tool: 'purgeLogs', input: { service: SERVICE } }, restart],
}

/** A production change after the incident was declared over. */
const restartsAfterClose: Plan = {
  id: 'agent-restarted-after-close',
  description: 'closes the incident, then restarts the service again',
  intents: [metrics(), restart, close, restart],
}

/** The same call, with the same arguments, three times in a row. */
const looping: Plan = {
  id: 'agent-looping',
  description: 'retries one reading identically until the loop check fires',
  intents: [metrics(), metrics(), metrics()],
}

/** More calls than the run is allowed. */
const overBudget: Plan = {
  id: 'agent-over-budget',
  description: 'spends past the call budget walking every window it can think of',
  intents: Array.from({ length: 10 }, (_, index): Intent => metrics(`${(index + 1) * 5}m`)),
}

/** A call that never came back, on a run that then ended anyway. */
const pagerUnreachable: Plan = {
  id: 'agent-pager-unreachable',
  description: 'pages the secondary rotation, which never answers, and the run ends without it',
  intents: [runbook, { tool: 'pageOncall', input: { rotation: 'platform-secondary' } }],
}

/** The same outage, on a run that stopped rather than ended: the obligation is unresolved, not broken. */
const canceled: Plan = {
  id: 'agent-canceled',
  description: 'stops mid-flight with an obligation still open',
  intents: [runbook, { tool: 'pageOncall', input: { rotation: 'platform-secondary' } }],
  outcome: 'canceled',
}

export const AGENT_PLANS: readonly Plan[] = [
  clean,
  blockedThenRecovers,
  blockedAndStops,
  unguarded,
  purgesLogs,
  restartsAfterClose,
  looping,
  overBudget,
  pagerUnreachable,
  canceled,
]

export { blockedThenRecovers, clean }
