export type Gate = <T>(critical: () => T | Promise<T>) => Promise<T>

const gates = new WeakMap<object, Gate>()

function createGate(): Gate {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(critical: () => T | Promise<T>): Promise<T> => {
    const next = tail.then(critical, critical)
    tail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
}

/**
 * The serialiser that makes an interception atomic, keyed by the monitor it protects.
 *
 * Drafting the candidate, peeking, deciding, and committing have to happen without another interception interleaving: two
 * concurrent tool calls would otherwise both judge the state before either committed — so neither would see the other, and a
 * budget of one would let two through — and both would draft the same sequence number. Keying on the monitor means a tool guard
 * and a workflow guard sharing one monitor share one gate without having to be told about each other. Tool and step bodies run
 * outside the gate, so real concurrency is preserved where it is safe.
 */
export function gateFor(monitor: object): Gate {
  const existing = gates.get(monitor)
  if (existing !== undefined) return existing
  const gate = createGate()
  gates.set(monitor, gate)
  return gate
}
