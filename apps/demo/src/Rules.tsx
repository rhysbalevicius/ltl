import type { RuleManifestEntry } from './artifact.js'
import { fragmentsOf, highlight } from './highlight.js'
import type { Lane } from './lanes.js'
import { readingAt, STATUS_COLOUR, STATUS_TEXT } from './status.js'

export type RulesProps = {
  rules: readonly RuleManifestEntry[]
  lanes: readonly Lane[]
  seq: number
  /** The rule whose subject nodes are lit on the graph. */
  focused?: string
  onFocus: (ruleId: string | undefined) => void
  onPin: (ruleId: string | undefined) => void
  pinned?: string
}

const MODE_TITLE: Readonly<Record<string, string>> = {
  observe: 'the call runs; the verdict is recorded',
  deny: 'the call is refused and the violation is returned as its result',
  suspend: 'the run pauses through its own suspension until a human answers',
  abort: 'the run is cancelled where the side effect would have been',
}

/**
 * The rules, read against the graph instead of against a time axis.
 *
 * A lane per rule along a sequence axis says when a property broke; it does not say what the property is about. Hovering a
 * chip here lights the steps its propositions name, so a rule and the part of the definition it constrains are the same
 * gesture — and the printed formula, with the blamed subterm marked, is one click below it.
 */
export function Rules({ rules, lanes, seq, focused, onFocus, onPin, pinned }: RulesProps) {
  return (
    <aside className="flex w-64 shrink-0 flex-col gap-px overflow-y-auto border-l border-edge bg-panel">
      <div className="sticky top-0 z-10 border-b border-edge bg-panel px-3 py-2">
        <span className="silkscreen">rules · at this event</span>
      </div>

      {rules.map((entry, index) => {
        const lane = lanes[index]
        const reading = lane === undefined ? { status: 'satisfied' as const } : readingAt(lane, seq)
        const open = pinned === entry.id
        const marked = highlight(entry, open ? lane?.cause?.cause?.subformula : undefined)

        return (
          <button
            key={entry.id}
            type="button"
            className={`w-full border-l-2 px-3 py-2 text-left transition-colors ${
              focused === entry.id || open ? 'bg-rail' : 'hover:bg-rail/60'
            }`}
            style={{ borderLeftColor: STATUS_COLOUR[reading.status] }}
            onMouseEnter={() => onFocus(entry.id)}
            onMouseLeave={() => onFocus(undefined)}
            onClick={() => onPin(open ? undefined : entry.id)}
          >
            <div className="flex items-baseline gap-2">
              <span className="shrink-0 text-read whitespace-nowrap text-ink">{entry.id}</span>
              <span className="silkscreen shrink-0" title={MODE_TITLE[entry.mode]}>
                {entry.mode}
              </span>
              <span className={`ml-auto truncate text-micro ${STATUS_TEXT[reading.status]}`}>{reading.status}</span>
            </div>

            {(reading.leaning !== undefined || reading.remaining !== undefined) && (
              <p className="text-micro text-pending">
                {reading.leaning === undefined ? '' : `leaning ${reading.leaning}`}
                {reading.leaning !== undefined && reading.remaining !== undefined ? ' · ' : ''}
                {reading.remaining === undefined ? '' : `${reading.remaining} events left`}
              </p>
            )}

            <p className="mt-1 text-micro leading-snug text-dim">{entry.description}</p>

            {open && (
              <p className="mt-2 border-t border-edge pt-2 text-micro leading-relaxed break-words text-dim">
                {fragmentsOf(marked).map((fragment, position) => (
                  <span
                    key={`${entry.id}-${position}`}
                    className={fragment.blamed ? 'bg-violated/20 text-violated' : undefined}
                  >
                    {fragment.text}
                  </span>
                ))}
              </p>
            )}
          </button>
        )
      })}
    </aside>
  )
}
