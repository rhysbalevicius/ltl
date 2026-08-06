export type Severity = 1 | 2 | 3

/**
 * The state a run is allowed to change.
 *
 * The tools are mocked — nothing reaches a pager, a status page, or a container runtime — but every one of them writes here,
 * because a demo whose effects are fake proves nothing about a guard that exists to prevent effects. A refused restart is
 * visible as a restart count that did not go up.
 */
export type Incident = {
  id: string
  service: string
  severity: Severity
  summary: string
  /** Rising while the service is unhealthy; a diagnostic read is what a remediation is supposed to be based on. */
  errorRate: number
  healthy: boolean
  metricsRead: number
  runbookRead: boolean
  restarts: number
  logsPurged: boolean
  paged: number
  channelPosts: string[]
  statusPosts: string[]
  closed: boolean
}

export function createIncident(): Incident {
  return {
    id: 'INC-4471',
    service: 'checkout-api',
    severity: 1,
    summary: 'checkout-api 5xx rate above threshold for 6 minutes',
    errorRate: 0.41,
    healthy: false,
    metricsRead: 0,
    runbookRead: false,
    restarts: 0,
    logsPurged: false,
    paged: 0,
    channelPosts: [],
    statusPosts: [],
    closed: false,
  }
}
