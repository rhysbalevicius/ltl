import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/**
 * Whether a release tag names the version the workspace would actually publish.
 *
 * The failure this exists for is quiet and expensive: tag `v0.2.0`, forget the version bump, and the release page says one
 * thing while the registry serves another — with the tag already immutable and the version already taken. Comparing the two
 * before anything is published turns that into a red build.
 *
 *   node scripts/check-release.mjs v0.2.0
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const UNITS = ['packages/core', 'packages/mastra', 'packages/cli', 'packages/analyze']

const tag = process.argv[2]

if (tag === undefined || tag === '') {
  process.stderr.write('usage: node scripts/check-release.mjs <tag>\n')
  process.exit(2)
}

// `v0.2.0` and `0.2.0` are the same release; anything else is not a version and is refused rather than guessed at.
const version = tag.replace(/^v/, '')

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  process.stderr.write(`${tag} is not a semantic version tag\n`)
  process.exit(2)
}

const wrong = []

for (const unit of UNITS) {
  const manifest = JSON.parse(readFileSync(join(ROOT, unit, 'package.json'), 'utf8'))
  if (manifest.version !== version) wrong.push(`${manifest.name} is ${manifest.version}`)
}

if (wrong.length > 0) {
  process.stderr.write(`release ${tag} does not match the workspace: ${wrong.join(', ')}\n`)
  process.stderr.write('bump the versions and move the tag, or tag the version that is committed\n')
  process.exit(1)
}

process.stdout.write(`release ${tag}: ${UNITS.length} packages at ${version}\n`)
