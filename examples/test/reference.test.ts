import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = dirname(dirname(import.meta.dirname))
const REFERENCE = join(ROOT, 'apps', 'site', 'src', 'content', 'docs', 'reference')

const PACKAGES = ['core', 'mastra', 'cli', 'analyze'] as const

/**
 * Everything a package's entry point publishes.
 *
 * Read from the source rather than imported, because half the surface is types — and because a test that imported all four
 * packages would need to depend on all four, which the dependency rule exists to prevent.
 */
function exportsOf(name: string): string[] {
  const text = readFileSync(join(ROOT, 'packages', name, 'src', 'index.ts'), 'utf8')
  const names = new Set<string>()

  for (const match of text.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)) {
    for (const part of (match[1] as string).split(',')) {
      const exported = part.trim().split(/\s+as\s+/).at(-1)?.trim()
      if (exported !== undefined && exported !== '') names.add(exported)
    }
  }
  for (const match of text.matchAll(/^export\s+(?:async\s+)?(?:const|function|type|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    names.add(match[1] as string)
  }

  return [...names].sort()
}

const pages = readdirSync(REFERENCE).filter((file) => file.endsWith('.mdx'))
const documented = pages.map((file) => readFileSync(join(REFERENCE, file), 'utf8')).join('\n')

/**
 * Every identifier the reference names as code.
 *
 * Matching a symbol anywhere in the prose would prove almost nothing: `check`, `run`, `verify` and `info` are all exported
 * names and all ordinary English, so a page that never mentioned them would still pass. A symbol has an entry when it
 * appears as code — which is also the only form in which it is being documented rather than merely used in a sentence.
 */
const named = new Set<string>()
for (const span of documented.matchAll(/`([^`\n]+)`/g)) {
  for (const identifier of (span[1] as string).matchAll(/[A-Za-z_$][\w$]*/g)) named.add(identifier[0])
}

/**
 * The reference is hand-written, so this is what keeps it honest.
 *
 * A generated page can say what a symbol's type is and never what it is for, which is the only reason to read one. The cost
 * of writing them by hand is that the API can move without the page noticing — so the page does not notice, and this does.
 */
describe('every public export has a reference entry', () => {
  for (const name of PACKAGES) {
    it(`documents @rhysbalevicius/ltl-${name}`, () => {
      const missing = exportsOf(name).filter((symbol) => !named.has(symbol))
      expect(missing, `undocumented exports of ltl-${name}: ${missing.join(', ')}`).toEqual([])
    })
  }

  it('reads a surface worth checking', () => {
    // An extractor that found nothing on either side would pass every assertion above.
    expect(exportsOf('core').length).toBeGreaterThan(80)
    expect(pages.length).toBeGreaterThanOrEqual(4)
    expect(named.size).toBeGreaterThan(200)
  })
})
