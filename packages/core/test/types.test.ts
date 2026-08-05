import { describe, expect, expectTypeOf, it } from 'vitest'
import manifest from '../package.json'
import { FORMAT_VERSION } from '../src/index'
import type {
  Action,
  Formula,
  Prop,
  Rule,
  TraceEvent,
  VerdictEvent,
  VerdictStatus,
} from '../src/index'

const approveResult: TraceEvent = {
  runId: 'run-1',
  seq: 0,
  ts: 1_754_400_000_000,
  kind: 'tool.result',
  name: 'approve',
  payload: { approved: true },
}

const transferCall: TraceEvent = {
  runId: 'run-1',
  seq: 1,
  ts: 1_754_400_000_100,
  kind: 'tool.call',
  name: 'transferFunds',
  payload: { amount: 5000 },
  meta: { payloadHash: 'sha256:2c26b46b' },
}

const isTransferCall: Prop = {
  name: 'toolCall(transferFunds)',
  predicate: (e) => e.kind === 'tool.call' && e.name === 'transferFunds',
}

const isApproveResult: Prop = {
  name: 'toolResult(approve)',
  predicate: (e) => e.kind === 'tool.result' && e.name === 'approve',
}

/** SEC-01 from DESIGN §4, written directly as AST so the shared types carry the reference rule unaided. */
const sec01Formula: Formula = {
  kind: 'always',
  operand: {
    kind: 'implies',
    antecedent: { kind: 'atom', prop: isTransferCall },
    consequent: { kind: 'once', operand: { kind: 'atom', prop: isApproveResult } },
  },
}

const sec01: Rule = {
  id: 'SEC-01',
  description: 'transferFunds requires a prior approval in this run',
  formula: sec01Formula,
  mode: 'suspend',
}

describe('shared types', () => {
  it('carries the artifact format version', () => {
    expect(FORMAT_VERSION).toBe(1)
  })

  it('keeps core free of runtime dependencies', () => {
    expect(manifest).not.toHaveProperty('dependencies')
    expect(manifest).not.toHaveProperty('peerDependencies')
    expect(manifest).not.toHaveProperty('optionalDependencies')
  })

  it('defines the verdict lattice exactly once, with four public statuses', () => {
    expectTypeOf<VerdictStatus>().toEqualTypeOf<
      'satisfied' | 'violated' | 'pending' | 'unresolved'
    >()
    const exhaustive: Record<VerdictStatus, true> = {
      satisfied: true,
      violated: true,
      pending: true,
      unresolved: true,
    }
    expect(Object.keys(exhaustive)).toHaveLength(4)
  })

  it('defines the four enforcement actions in escalating order', () => {
    expectTypeOf<Action>().toEqualTypeOf<'observe' | 'deny' | 'suspend' | 'abort'>()
  })

  it('expresses SEC-01 as a rule whose props discriminate trace events', () => {
    expect(sec01.formula.kind).toBe('always')
    expect(sec01.mode).toBe('suspend')
    expect(isTransferCall.predicate(transferCall)).toBe(true)
    expect(isTransferCall.predicate(approveResult)).toBe(false)
    expect(isApproveResult.predicate(approveResult)).toBe(true)
  })

  it('carries the offending event and subformula on a violation verdict', () => {
    const verdict: VerdictEvent = {
      runId: transferCall.runId,
      seq: transferCall.seq,
      rule: { id: sec01.id, description: sec01.description },
      status: 'violated',
      cause: { event: transferCall, subformula: 'Once(toolResult(approve))' },
      mode: 'suspend',
    }
    expect(verdict.cause?.event.name).toBe('transferFunds')
    expect(verdict.leaning).toBeUndefined()
  })

  it('tolerates meta enrichment it does not understand', () => {
    const enriched: TraceEvent = { ...transferCall, meta: { payloadHash: 'x', tenant: 'acme' } }
    expect(Object.keys(enriched.meta ?? {})).toEqual(['payloadHash', 'tenant'])
  })
})
