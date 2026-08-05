import { FORMAT_VERSION } from '@rhysbalevicius/ltl-core'
import { check } from './check.js'

export const USAGE = `ltl — LTL runtime verification for agent and workflow traces

Usage:
  ltl check <trace...> --rules <file> [options]

Arguments:
  <trace...>        Trace files, or directories to search for .jsonl traces

Options:
  -r, --rules       Rule set: a .ts/.js module exporting \`rules\`, or a .json document
  -o, --out         Directory for the artifacts; defaults to writing beside each trace
      --strict      Promote unresolved verdicts to failures
      --no-write    Report only, without writing artifacts
  -h, --help        Show this message
  -V, --version     Show the artifact format version

Exit codes:
  0  clean
  1  violations, and unresolved under --strict
  2  usage or configuration error
`

export type CliResult = {
  readonly stdout: string
  readonly stderr: string
  readonly code: 0 | 1 | 2
}

/** Parses argv and dispatches a subcommand. Lint warnings go to stderr and never change the exit code. */
export async function run(argv: readonly string[]): Promise<CliResult> {
  const [command, ...rest] = argv

  if (command === undefined || command === '-h' || command === '--help') {
    return { stdout: USAGE, stderr: '', code: command === undefined ? 2 : 0 }
  }

  if (command === '-V' || command === '--version') {
    return { stdout: `formatVersion ${FORMAT_VERSION}\n`, stderr: '', code: 0 }
  }

  if (command === 'check') return check(rest)

  return { stdout: '', stderr: `ltl: unknown command '${command}'\n\n${USAGE}`, code: 2 }
}

export type {
  Artifacts,
  LoadedTrace,
  Matrix,
  RuleManifestEntry,
  StatusCounts,
  Summary,
  TraceManifestEntry,
} from './artifacts.js'
export { buildArtifacts, outcomeOf, runIdOf, toJsonl } from './artifacts.js'
export type { CheckOptions, CheckResult } from './check.js'
export { check, parseCheckArgs } from './check.js'
export { ConfigError, loadSpec, loadTraces } from './load.js'
