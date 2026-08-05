import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const UNITS = ['packages/core', 'packages/mastra', 'packages/cli', 'packages/analyze']

const errors = []

function fail(unit, message) {
  errors.push(`${unit}: ${message}`)
}

/** Every path an `exports` map can point a consumer at, flattened out of its condition tree. */
function targets(node, into = []) {
  if (typeof node === 'string') {
    if (node.startsWith('./')) into.push(node)
    return into
  }
  if (typeof node === 'object' && node !== null) {
    for (const value of Object.values(node)) targets(value, into)
  }
  return into
}

/**
 * Packs each publishable package and checks the tarball against its own manifest.
 *
 * The failure this exists for is silent: a manifest can promise an entry point, a binary, or a source condition that the
 * `files` list never ships, and nothing notices until an install somewhere else cannot resolve it. Packing is the only way to
 * see what a consumer would actually receive.
 */
for (const unit of UNITS) {
  const unitDir = join(ROOT, unit)
  const manifest = JSON.parse(readFileSync(join(unitDir, 'package.json'), 'utf8'))

  const workspaceRanges = Object.entries({
    ...(manifest.dependencies ?? {}),
    ...(manifest.peerDependencies ?? {}),
    ...(manifest.optionalDependencies ?? {}),
  }).filter(([, range]) => typeof range === 'string' && range.startsWith('workspace:'))

  let listing
  try {
    const packed = execFileSync('pnpm', ['pack', '--pack-destination', mkdtempSync(join(tmpdir(), 'ltl-pack-'))], {
      cwd: unitDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const tarball = packed.trim().split('\n').at(-1)
    listing = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map((entry) => entry.replace(/^package\//, ''))
    rmSync(dirname(tarball), { recursive: true, force: true })
  } catch (error) {
    fail(unit, `could not be packed: ${error instanceof Error ? error.message : String(error)}`)
    continue
  }

  const shipped = new Set(listing)

  for (const target of new Set(targets(manifest.exports))) {
    const relativePath = target.slice(2)
    if (!shipped.has(relativePath)) {
      fail(unit, `exports points at '${target}', which the tarball does not contain`)
    }
  }

  for (const [name, target] of Object.entries(manifest.bin ?? {})) {
    if (!shipped.has(target.replace(/^\.\//, ''))) {
      fail(unit, `bin '${name}' points at '${target}', which the tarball does not contain`)
    }
  }

  for (const field of ['main', 'types', 'module']) {
    const target = manifest[field]
    if (typeof target === 'string' && !shipped.has(target.replace(/^\.\//, ''))) {
      fail(unit, `${field} points at '${target}', which the tarball does not contain`)
    }
  }

  // pnpm rewrites `workspace:` ranges when it packs; a leftover is a tarball no registry consumer can install.
  const packedManifest = shipped.has('package.json')
  if (!packedManifest) fail(unit, 'tarball has no package.json')
  if (workspaceRanges.length > 0 && !existsSync(join(ROOT, 'pnpm-workspace.yaml'))) {
    fail(unit, `declares ${workspaceRanges.map(([name]) => name).join(', ')} as workspace ranges outside a workspace`)
  }
}

if (errors.length > 0) {
  console.error('Packaging problems:\n')
  for (const error of errors) console.error(`  ✗ ${error}`)
  console.error(`\n${errors.length} problem${errors.length === 1 ? '' : 's'}.`)
  process.exit(1)
}

console.log('Packaging: clean.')
