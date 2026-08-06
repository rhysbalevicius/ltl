import { cellOf } from './artifact.js'
import type { Summary } from './artifact.js'
import type { Scenarios } from './scenario.js'
import { SEVERITY, STATUS_TEXT } from './status.js'

export type RunsProps = {
  summary: Summary
  scenarios: Scenarios
  selected?: string
  onSelect: (runId: string) => void
}

/**
 * The corpus, as a list of runs rather than a grid of cells.
 *
 * A rules-by-traces matrix is the right artifact and the wrong picture: it asks a reader to hold two axes in their head
 * before they know what either one means. The same information is here — every rule that did not come out satisfied, per
 * run — attached to the thing a person actually chooses, which is which run to watch.
 */
export function Runs({ summary, scenarios, selected, onSelect }: RunsProps) {
  const groups = scenarios.definitions.map((definition) => ({
    definition,
    runs: scenarios.runs.filter((run) => run.definition === definition.id),
  }))

  return (
    <aside className="flex w-64 shrink-0 flex-col overflow-y-auto border-r border-edge bg-panel">
      {groups.map((group) => (
        <section key={group.definition.id}>
          <div className="sticky top-0 z-10 border-b border-edge bg-panel px-3 py-2">
            <span className="silkscreen">{group.definition.label}</span>
            <p className="text-micro leading-snug text-dim">{group.definition.description}</p>
          </div>

          {group.runs.map((run) => {
            const entry = summary.traces.find((trace) => trace.id === run.id)
            const broken = summary.rules
              .map((rule) => ({ id: rule.id, status: cellOf(summary, rule.id, run.id) }))
              .filter((cell) => cell.status !== undefined && cell.status !== 'satisfied')
              .sort((a, b) => SEVERITY[b.status ?? 'satisfied'] - SEVERITY[a.status ?? 'satisfied'])

            return (
              <button
                key={run.id}
                type="button"
                className={`w-full border-b border-edge/60 px-3 py-2 text-left transition-colors ${
                  selected === run.id ? 'bg-rail' : 'hover:bg-rail/60'
                }`}
                onClick={() => onSelect(run.id)}
              >
                <div className="flex items-baseline gap-2">
                  <span className="truncate text-read text-ink">{run.id}</span>
                  <span className="silkscreen ml-auto shrink-0">
                    {entry?.events ?? 0}e · {entry?.outcome ?? 'open'}
                  </span>
                </div>

                <p className="mt-1 text-micro leading-snug text-dim">{run.description}</p>

                {(broken.length > 0 || run.refused.length > 0) && (
                  <div className="mt-1 flex flex-wrap gap-x-2 gap-y-1">
                    {broken.map((cell) => (
                      <span key={cell.id} className={`text-micro ${STATUS_TEXT[cell.status ?? 'satisfied']}`}>
                        {cell.id} {cell.status}
                      </span>
                    ))}
                    {run.refused.map((refusal) => (
                      <span key={`${refusal.seq}-${refusal.action}`} className="text-micro text-pending">
                        {refusal.ruleIds.join(' ')} {refusal.action}
                      </span>
                    ))}
                  </div>
                )}
              </button>
            )
          })}
        </section>
      ))}
    </aside>
  )
}
