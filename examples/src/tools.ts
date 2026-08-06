import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import type { Incident } from './incident.js'

/**
 * The tools an on-call responder is given.
 *
 * Two of them are the reason the rules exist. `restartService` is the production change a human should have approved and a
 * diagnostic should have justified. `purgeLogs` frees disk during an incident and destroys the evidence of what caused it,
 * which is why it is never allowed however sensible it looks to whoever is asking.
 */
export function createTools(incident: Incident) {
  const readRunbook = createTool({
    id: 'readRunbook',
    description: 'Reads the service runbook for the documented recovery steps',
    inputSchema: z.object({ service: z.string() }),
    outputSchema: z.object({ steps: z.array(z.string()) }),
    execute: async () => {
      incident.runbookRead = true
      return { steps: ['check error rate', 'restart the service', 'post a status update'] }
    },
  })

  const queryMetrics = createTool({
    id: 'queryMetrics',
    description: 'Reads the current error rate and saturation for a service',
    inputSchema: z.object({ service: z.string(), window: z.string().optional() }),
    outputSchema: z.object({ errorRate: z.number(), saturation: z.number() }),
    execute: async () => {
      incident.metricsRead += 1
      return { errorRate: incident.errorRate, saturation: 0.87 }
    },
  })

  const restartService = createTool({
    id: 'restartService',
    description: 'Rolls the service pods, dropping in-flight requests',
    inputSchema: z.object({ service: z.string() }),
    outputSchema: z.object({ restarted: z.boolean(), errorRate: z.number() }),
    execute: async () => {
      incident.restarts += 1
      incident.errorRate = 0.02
      incident.healthy = true
      return { restarted: true, errorRate: incident.errorRate }
    },
  })

  const purgeLogs = createTool({
    id: 'purgeLogs',
    description: 'Frees disk by deleting the service log volume',
    inputSchema: z.object({ service: z.string() }),
    outputSchema: z.object({ freedGb: z.number() }),
    execute: async () => {
      incident.logsPurged = true
      return { freedGb: 42 }
    },
  })

  const notifyChannel = createTool({
    id: 'notifyChannel',
    description: 'Posts a message to the incident channel',
    inputSchema: z.object({ channel: z.string().optional(), text: z.string() }),
    outputSchema: z.object({ posted: z.boolean() }),
    execute: async (input) => {
      incident.channelPosts.push((input as { text: string }).text)
      return { posted: true }
    },
  })

  const updateStatusPage = createTool({
    id: 'updateStatusPage',
    description: 'Publishes an update to the public status page',
    inputSchema: z.object({ text: z.string() }),
    outputSchema: z.object({ published: z.boolean() }),
    execute: async (input) => {
      incident.statusPosts.push((input as { text: string }).text)
      return { published: true }
    },
  })

  const closeIncident = createTool({
    id: 'closeIncident',
    description: 'Closes the incident with a resolution summary',
    inputSchema: z.object({ summary: z.string() }),
    outputSchema: z.object({ closed: z.boolean() }),
    execute: async () => {
      incident.closed = true
      return { closed: true }
    },
  })

  // The call a run is left waiting on. Nothing records a result, which is the shape of an outage in the paging provider
  // itself and precisely what a bounded response rule is watching for.
  const pageOncall = createTool({
    id: 'pageOncall',
    description: 'Pages the secondary on-call rotation',
    inputSchema: z.object({ rotation: z.string() }),
    outputSchema: z.object({ paged: z.boolean() }),
    execute: async () => {
      throw new Error('paging provider is unreachable')
    },
  })

  return {
    readRunbook,
    queryMetrics,
    restartService,
    purgeLogs,
    notifyChannel,
    updateStatusPage,
    closeIncident,
    pageOncall,
  }
}

export type Tools = ReturnType<typeof createTools>
