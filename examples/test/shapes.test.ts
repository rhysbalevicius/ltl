import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = dirname(dirname(import.meta.dirname))
const DOCS = join(ROOT, 'apps', 'site', 'src', 'content', 'docs')

/**
 * The fields a `type X = { … }` declaration lists, with their optionality.
 *
 * Field names only, deliberately. The documented shapes expand aliases — `Action` is written out as its four modes,
 * because a reader meeting `mode: Action` learns nothing — so comparing the type expressions would report every one of
 * those as drift and the check would be turned off within a week. A field appearing, disappearing or changing
 * optionality is unambiguous, and it is the change that actually breaks somebody's reader.
 */
function fieldsOf(source: string, name: string): readonly string[] | undefined {
  const start = source.indexOf(`type ${name} = {`)
  if (start === -1) return undefined

  const fields: string[] = []
  let depth = 0

  for (const raw of source.slice(start).split('\n').slice(1)) {
    const line = raw.split('//')[0] ?? ''
    // Only the outermost members are the shape; a nested object literal describes one of them rather than adding more.
    if (depth === 0) {
      const field = /^\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)(\??)\s*:/.exec(line)
      if (field !== null) fields.push(`${field[1]}${field[2]}`)
    }
    depth += (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0)
    if (depth < 0) break
  }

  return fields.sort()
}

const CASES: readonly { page: string; type: string; source: string }[] = [
  { page: 'concepts/the-event-model.mdx', type: 'TraceEvent', source: 'packages/core/src/event.ts' },
  { page: 'verifying/artifacts.mdx', type: 'VerdictEvent', source: 'packages/core/src/verdict.ts' },
  { page: 'verifying/artifacts.mdx', type: 'Summary', source: 'packages/cli/src/artifacts.ts' },
  { page: 'verifying/artifacts.mdx', type: 'RuleManifestEntry', source: 'packages/cli/src/artifacts.ts' },
  { page: 'verifying/artifacts.mdx', type: 'TraceManifestEntry', source: 'packages/cli/src/artifacts.ts' },
]

/**
 * The published artifact shapes, as the documentation states them.
 *
 * These are the one part of the site the doc-block typecheck cannot vouch for: a block that declares `type VerdictEvent`
 * shadows the real one, so it compiles against itself forever and says nothing about whether the engine still produces
 * that. People write readers against this page, and a field quietly added to the real type is a page that is wrong
 * without being broken.
 */
describe('the artifact shapes the documentation publishes', () => {
  for (const { page, type, source } of CASES) {
    it(`${type} in ${page} lists exactly the fields the engine has`, () => {
      const documented = fieldsOf(readFileSync(join(DOCS, page), 'utf8'), type)
      const real = fieldsOf(readFileSync(join(ROOT, source), 'utf8'), type)

      expect(real, `${type} not found in ${source}`).toBeDefined()
      expect(documented, `${type} not documented in ${page}`).toBeDefined()
      expect(real?.length ?? 0).toBeGreaterThan(2)
      expect(documented).toEqual(real)
    })
  }
})
