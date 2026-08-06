import { parseFormula, renderFormula } from '@rhysbalevicius/ltl-core'
import type { RuleManifestEntry } from './artifact.js'

export type Highlight = {
  text: string
  /** Character range of the failing subterm inside `text`, absent when there is nothing to mark. */
  span?: { start: number; end: number }
}

/**
 * Locates the failing subterm inside the printed rule.
 *
 * A serialized rule is re-rendered rather than searched, so the mark can only ever land on a real subformula: the engine
 * labels a blamed node with the printer's own span text, and the same printer supplies the positions. A string that matches no
 * span is not a subterm of this rule, and marking it anyway would point a reader at a fragment the engine never accused.
 *
 * A rule written with the custom-predicate escape hatch has no serialized form. There the printed text is all there is, so a
 * search is the best available answer, and it is only used where nothing better exists.
 */
export function highlight(entry: RuleManifestEntry, subformula: string | undefined): Highlight {
  if (entry.formula !== undefined) {
    let rendered
    try {
      rendered = renderFormula(parseFormula(entry.formula))
    } catch {
      // A manifest whose formula will not parse still has text worth showing; fall through to the search.
      rendered = undefined
    }
    if (rendered !== undefined) {
      if (subformula === undefined || subformula === '') return { text: rendered.text }
      const span = rendered.spans.find((candidate) => candidate.text === subformula)
      return span === undefined
        ? { text: rendered.text }
        : { text: rendered.text, span: { start: span.start, end: span.end } }
    }
  }

  if (subformula === undefined || subformula === '') return { text: entry.text }
  const found = entry.text.indexOf(subformula)
  return found < 0
    ? { text: entry.text }
    : { text: entry.text, span: { start: found, end: found + subformula.length } }
}

export type Fragment = { text: string; blamed: boolean }

/** The printed rule split into the run before the blamed subterm, the subterm, and the run after it. */
export function fragmentsOf(highlighted: Highlight): Fragment[] {
  const { text, span } = highlighted
  if (span === undefined) return [{ text, blamed: false }]
  return [
    { text: text.slice(0, span.start), blamed: false },
    { text: text.slice(span.start, span.end), blamed: true },
    { text: text.slice(span.end), blamed: false },
  ].filter((fragment) => fragment.text !== '')
}
