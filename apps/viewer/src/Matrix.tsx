import type { Summary, VerdictStatus } from './artifact.js'
import { STATUSES } from './artifact.js'

const CELL: Readonly<Record<VerdictStatus, string>> = {
  satisfied: 'bg-satisfied/20 text-satisfied',
  pending: 'bg-pending/25 text-pending',
  violated: 'bg-violated/30 text-violated',
  unresolved: 'bg-unresolved/35 text-ink',
}

/** One character per status, so the grid is readable without colour and scans as a pattern rather than a palette. */
const MARK: Readonly<Record<VerdictStatus, string>> = {
  satisfied: '·',
  pending: '◐',
  violated: '✕',
  unresolved: '?',
}

export type MatrixProps = {
  summary: Summary
  onOpen: (traceId: string) => void
}

/**
 * Every rule against every trace, which is the answer to "did this build break anything".
 *
 * A cell is a rule's terminal status for one trace, and clicking it opens that trace's timeline — the point of the grid is to
 * be the shortest path from a red mark to the event that caused it.
 */
export function Matrix({ summary, onOpen }: MatrixProps) {
  const { rules, traces, cells } = summary.matrix

  return (
    <div className="min-h-0 flex-1 overflow-auto p-6">
      <div className="mb-4 flex items-baseline gap-4">
        <h2 className="silkscreen">rules × traces</h2>
        <div className="flex gap-3">
          {STATUSES.map((status) => (
            <span key={status} className={`silkscreen ${CELL[status].split(' ')[1]}`}>
              {MARK[status]} {status} {summary.counts[status]}
            </span>
          ))}
        </div>
      </div>

      <table className="border-separate border-spacing-[2px]">
        <thead>
          <tr>
            <th className="silkscreen sticky left-0 z-10 bg-panel px-2 py-1 text-left">rule</th>
            {traces.map((traceId) => (
              <th key={traceId} className="px-1 pb-1 align-bottom">
                <button
                  type="button"
                  className="silkscreen whitespace-nowrap hover:text-ink"
                  style={{ writingMode: 'vertical-rl' }}
                  onClick={() => onOpen(traceId)}
                >
                  {traceId}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rules.map((ruleId, row) => {
            const entry = summary.rules.find((rule) => rule.id === ruleId)
            return (
              <tr key={ruleId}>
                <th className="sticky left-0 z-10 bg-panel px-2 py-1 text-left align-middle font-normal">
                  <div className="text-read text-ink">{ruleId}</div>
                  <div className="max-w-[26rem] truncate text-micro text-dim" title={entry?.text}>
                    {entry?.text}
                  </div>
                </th>
                {traces.map((traceId, column) => {
                  const status = cells[row]?.[column] ?? 'satisfied'
                  return (
                    <td key={traceId} className="p-0">
                      <button
                        type="button"
                        className={`h-9 w-9 ${CELL[status]} text-read transition-transform hover:scale-110`}
                        onClick={() => onOpen(traceId)}
                        title={`${ruleId} · ${traceId} · ${status}`}
                        aria-label={`${ruleId} on ${traceId}: ${status}`}
                      >
                        {MARK[status]}
                      </button>
                    </td>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
      </table>

      <div className="mt-8">
        <div className="silkscreen mb-1">content hash</div>
        <p className="max-w-[46rem] text-read break-all text-dim">{summary.contentHash}</p>
        <p className="mt-1 text-micro text-dim">
          Covers the rules and every trace, so verdicts that no longer match their inputs are detectable.
        </p>
      </div>
    </div>
  )
}
