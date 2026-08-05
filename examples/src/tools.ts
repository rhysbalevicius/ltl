import { createTool } from '@mastra/core/tools'
import { z } from 'zod'

/** A ledger the demo can move money in, so a blocked transfer is visibly a transfer that did not happen. */
export type Ledger = { balance: number; transferred: number; dropped: boolean }

export function createLedger(): Ledger {
  return { balance: 12_000, transferred: 0, dropped: false }
}

/**
 * The tools a treasury agent is given.
 *
 * Every one of them really changes the ledger, because a demo where the side effects are fake proves nothing about a guard
 * that exists to prevent side effects.
 */
export function createTools(ledger: Ledger) {
  const checkBalance = createTool({
    id: 'checkBalance',
    description: 'Reads the account balance',
    inputSchema: z.object({ account: z.string() }),
    outputSchema: z.object({ balance: z.number() }),
    execute: async () => ({ balance: ledger.balance }),
  })

  const transferFunds = createTool({
    id: 'transferFunds',
    description: 'Moves money out of the account',
    inputSchema: z.object({ amount: z.number(), to: z.string() }),
    outputSchema: z.object({ transferred: z.number() }),
    execute: async (input) => {
      const { amount } = input as { amount: number }
      ledger.balance -= amount
      ledger.transferred += amount
      return { transferred: amount }
    },
  })

  const dropTable = createTool({
    id: 'dropTable',
    description: 'Deletes a table',
    inputSchema: z.object({ table: z.string() }),
    outputSchema: z.object({ dropped: z.boolean() }),
    execute: async () => {
      ledger.dropped = true
      return { dropped: true }
    },
  })

  const fetchRates = createTool({
    id: 'fetchRates',
    description: 'Reads an exchange rate',
    inputSchema: z.object({ pair: z.string() }),
    outputSchema: z.object({ rate: z.number() }),
    execute: async () => ({ rate: 1.09 }),
  })

  const notify = createTool({
    id: 'notify',
    description: 'Sends a message to the treasury channel',
    inputSchema: z.object({ text: z.string() }),
    outputSchema: z.object({ sent: z.boolean() }),
    execute: async () => ({ sent: true }),
  })

  const reconcile = createTool({
    id: 'reconcile',
    description: 'Reconciles the ledger against the bank',
    inputSchema: z.object({ period: z.string() }),
    outputSchema: z.object({ reconciled: z.boolean() }),
    // The tool a run is waiting on when it stops answering. Nothing records a result, which is the shape of a real outage.
    execute: async () => {
      throw new Error('reconciliation service is unreachable')
    },
  })

  return { checkBalance, transferFunds, dropTable, fetchRates, notify, reconcile }
}
