import { builtinModules } from 'node:module'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const CORE = '@rhysbalevicius/ltl-core'
const ANALYZE = '@rhysbalevicius/ltl-analyze'
const MASTRA_PKG = '@rhysbalevicius/ltl-mastra'
const CLI = '@rhysbalevicius/ltl-cli'
const SCHEMA = { label: 'schema', test: (p) => p === 'zod' }

const BUILTINS = new Set(builtinModules)

const MASTRA = { label: 'Mastra', test: (p) => p === 'mastra' || p.startsWith('@mastra/') }
const SOLVER = { label: 'z3', test: (p) => p === 'z3-solver' || p === 'z3' }
const VIEWER = {
  label: 'presentation-only UI',
  test: (p) =>
    p === 'react' ||
    p === 'react-dom' ||
    p === 'reactflow' ||
    p.startsWith('@xyflow/') ||
    p === 'tailwindcss' ||
    p.startsWith('@tailwindcss/'),
}

/** Per-unit policy for the workspace dependency law. `runtime` lists the only permitted entries in `dependencies`. */
const POLICY = {
  'packages/core': {
    runtime: [],
    externalImports: [],
    dynamicImports: [],
  },
  'packages/mastra': {
    runtime: [CORE, MASTRA],
    externalImports: [CORE, MASTRA],
    dynamicImports: [],
  },
  // The binary owns no adapter and no solver; it reaches each by dynamic import exactly when a command needs it — the
  // analysis package for `ltl analyze`, and the Mastra adapter only to extract a committed workflow's graph for
  // quantified rules. Static imports of either remain forbidden.
  'packages/cli': {
    runtime: [CORE],
    externalImports: [CORE],
    dynamicImports: [ANALYZE, MASTRA_PKG],
  },
  // The solver is a dependency of this package and of nothing else, and it may only be reached by dynamic import: it is
  // never on the runtime path, and a project that only guards runs should not pay for a megabyte of wasm it will not call.
  'packages/analyze': {
    runtime: [CORE, SOLVER],
    externalImports: [CORE],
    dynamicImports: [SOLVER],
  },
  'apps/demo': {
    runtime: null,
    externalImports: null,
    dynamicImports: null,
  },
  'apps/site': {
    runtime: null,
    externalImports: null,
    dynamicImports: null,
  },
  // The demo is the one other place Mastra belongs: it exists to show the adapter working against the real engine.
  examples: {
    runtime: [CORE, MASTRA_PKG, CLI],
    externalImports: [CORE, MASTRA_PKG, CLI, MASTRA, SCHEMA],
    dynamicImports: [],
  },
}

/**
 * Cross-package confinement: each family may only appear inside the units that own it.
 *
 * The rule protects the published packages, not the repository — a demo that shows the Mastra adapter working has to import
 * Mastra, and a viewer built on React Flow has to import it. What must never happen is either one reaching into a package
 * that promises not to.
 */
const CONFINED = [
  { family: MASTRA, owners: ['packages/mastra', 'examples'] },
  { family: SOLVER, owners: ['packages/analyze'] },
  { family: VIEWER, owners: ['apps/demo', 'apps/site'] },
]

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
const SKIP_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage', '.git', '.vite'])

const errors = []

function fail(unit, file, message) {
  errors.push(`${unit}${file === null ? '' : ` (${relative(ROOT, file)})`}: ${message}`)
}

function walk(dir) {
  if (!existsSync(dir)) return []
  const found = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name)) continue
      found.push(...walk(join(dir, entry.name)))
    } else if (SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      found.push(join(dir, entry.name))
    }
  }
  return found
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

/** Extracts import specifiers, separating static bindings from `import()` / `require()` call sites. */
function readSpecifiers(source) {
  const text = stripComments(source)
  const statics = new Set()
  const dynamics = new Set()

  for (const match of text.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)) statics.add(match[1])
  for (const match of text.matchAll(/\bimport\s+['"]([^'"]+)['"]/g)) statics.add(match[1])
  for (const match of text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) dynamics.add(match[1])
  for (const match of text.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) dynamics.add(match[1])

  for (const specifier of dynamics) statics.delete(specifier)
  return { statics: [...statics], dynamics: [...dynamics] }
}

/** Reduces an import specifier to the package it resolves to, or null for relative and absolute paths. */
function packageOf(specifier) {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return null
  if (specifier.startsWith('node:')) return 'node:builtin'
  if (BUILTINS.has(specifier.split('/')[0])) return 'node:builtin'
  const segments = specifier.split('/')
  return specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]
}

/**
 * Catches a package reached by walking out of its own directory.
 *
 * `../../mastra/src/index.js` names no package, so the specifier rules never see it; the confinement it dodges is the same one
 * they exist to enforce.
 */
function checkPathEscape(unit, unitDir, file, specifier) {
  if (!specifier.startsWith('.') && !specifier.startsWith('/')) return
  const target = specifier.startsWith('/') ? specifier : resolve(dirname(file), specifier)
  const inside = relative(unitDir, target)
  if (inside === '' || (!inside.startsWith('..') && !isAbsolute(inside))) return
  fail(unit, file, `path import '${specifier}' reaches outside ${unit}; use the package name`)
}

function permits(allowed, pkg) {
  return allowed.some((entry) => (typeof entry === 'string' ? entry === pkg : entry.test(pkg)))
}

for (const [unit, policy] of Object.entries(POLICY)) {
  const unitDir = join(ROOT, unit)
  const manifest = JSON.parse(readFileSync(join(unitDir, 'package.json'), 'utf8'))

  if (policy.runtime !== null) {
    for (const kind of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const name of Object.keys(manifest[kind] ?? {})) {
        if (!permits(policy.runtime, name)) {
          fail(unit, null, `${kind} may not include '${name}'`)
        }
      }
    }
  }

  for (const kind of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    if (Object.hasOwn(manifest[kind] ?? {}, ANALYZE)) {
      fail(unit, null, `${kind} may not include '${ANALYZE}' — the CLI reaches it by dynamic import only`)
    }
  }

  // The whole unit, not just `src` and `test`: a build config, a benchmark, or a scratch directory ships the same risk.
  const sourceFiles = new Set(walk(join(unitDir, 'src')))
  const allFiles = walk(unitDir)

  for (const file of allFiles) {
    const { statics, dynamics } = readSpecifiers(readFileSync(file, 'utf8'))
    const isSource = sourceFiles.has(file)

    for (const specifier of statics) {
      const pkg = packageOf(specifier)
      if (pkg === null) {
        checkPathEscape(unit, unitDir, file, specifier)
        continue
      }

      if (pkg === ANALYZE) {
        fail(unit, file, `'${ANALYZE}' must never be imported statically`)
        continue
      }

      for (const { family, owners } of CONFINED) {
        if (family.test(pkg) && !owners.includes(unit)) {
          fail(unit, file, `${family.label} import '${specifier}' is confined to ${owners.join(' and ')}`)
        }
      }

      if (!isSource || policy.externalImports === null) continue
      if (pkg === 'node:builtin') {
        if (unit === 'packages/core') {
          fail(unit, file, `core carries zero runtime dependencies and may not import '${specifier}'`)
        }
        continue
      }
      if (!permits(policy.externalImports, pkg)) {
        fail(unit, file, `import of '${specifier}' is not permitted here`)
      }
    }

    for (const specifier of dynamics) {
      const pkg = packageOf(specifier)
      if (pkg === null) {
        checkPathEscape(unit, unitDir, file, specifier)
        continue
      }

      for (const { family, owners } of CONFINED) {
        if (family.test(pkg) && !owners.includes(unit)) {
          fail(unit, file, `${family.label} import '${specifier}' is confined to ${owners.join(' and ')}`)
        }
      }

      if (!isSource || policy.externalImports === null) continue
      if (pkg === 'node:builtin') {
        // Deferring the load does not make it any less of a dependency.
        if (unit === 'packages/core') {
          fail(unit, file, `core carries zero runtime dependencies and may not import '${specifier}'`)
        }
        continue
      }
      if (!permits([...policy.externalImports, ...policy.dynamicImports], pkg)) {
        fail(unit, file, `dynamic import of '${specifier}' is not permitted here`)
      }
    }
  }
}

if (errors.length > 0) {
  console.error('Dependency-rule violations:\n')
  for (const error of errors) console.error(`  ✗ ${error}`)
  console.error(`\n${errors.length} violation${errors.length === 1 ? '' : 's'}.`)
  process.exit(1)
}

console.log('Dependency rule: clean.')
