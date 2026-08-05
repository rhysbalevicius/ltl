import { describe, expect, it } from 'vitest'
import { createTraceSource, payloadHash } from '../src/index.js'

describe('the digest the repetition checks key on', () => {
  it('reads the same for two spellings of the same arguments', () => {
    expect(payloadHash({ amount: 5000, to: 'acct-1' })).toBe(payloadHash({ to: 'acct-1', amount: 5000 }))
    expect(payloadHash({ a: { x: 1, y: 2 } })).toBe(payloadHash({ a: { y: 2, x: 1 } }))
  })

  it('reads differently for arguments that differ at all', () => {
    const digests = [
      payloadHash({ amount: 5000 }),
      payloadHash({ amount: 5001 }),
      payloadHash({ amount: '5000' }),
      payloadHash({ Amount: 5000 }),
      payloadHash({ amount: 5000, to: 'acct-1' }),
      payloadHash(undefined),
      payloadHash(null),
      payloadHash([]),
      payloadHash({}),
    ]
    expect(new Set(digests).size).toBe(digests.length)
  })

  it('keeps array order significant', () => {
    expect(payloadHash({ ids: [1, 2] })).not.toBe(payloadHash({ ids: [2, 1] }))
  })

  it('is a fixed-width hex digest, whatever it was given', () => {
    for (const payload of [undefined, null, 0, '', { deep: { deep: { deep: [1, 2, 3] } } }]) {
      expect(payloadHash(payload)).toMatch(/^sha256:[0-9a-f]{32}$/)
    }
  })
})

describe('numbering a run', () => {
  it('advances only when an event is committed', () => {
    const source = createTraceSource({ runId: 'r', now: () => 0 })

    const drafted = source.toolCall('search', { q: 1 })
    const again = source.toolCall('search', { q: 1 })
    expect(drafted.seq).toBe(0)
    expect(again.seq).toBe(0)

    source.commit(again)
    expect(source.toolCall('search', { q: 1 }).seq).toBe(1)
  })

  it('leaves no hole when a candidate is refused', () => {
    const source = createTraceSource({ runId: 'r', now: () => 0 })
    const committed = []

    for (const name of ['a', 'refused', 'b']) {
      const event = source.toolCall(name, {})
      if (name === 'refused') continue
      source.commit(event)
      committed.push(event)
    }

    expect(committed.map((event) => event.seq)).toEqual([0, 1])
  })
})
