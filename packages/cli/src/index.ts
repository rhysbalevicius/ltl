import { FORMAT_VERSION } from '@rhysbalevicius/ltl-core'

export const USAGE = `ltl — LTL runtime verification for agent and workflow traces

Usage:
  ltl <command> [options]

Options:
  -h, --help       Show this message
  -V, --version    Show the artifact format version
`

export type CliResult = {
  readonly stdout: string
  readonly stderr: string
  readonly code: 0 | 1 | 2
}

/**
 * Parses argv and dispatches a subcommand.
 *
 * Exit codes follow DESIGN §14: 0 clean, 1 violations, 2 usage or config error.
 * Subcommands register here as they land; `check` arrives at M5.2.
 */
export function run(argv: readonly string[]): CliResult {
  const [command] = argv

  if (command === undefined || command === '-h' || command === '--help') {
    return { stdout: USAGE, stderr: '', code: command === undefined ? 2 : 0 }
  }

  if (command === '-V' || command === '--version') {
    return { stdout: `formatVersion ${FORMAT_VERSION}\n`, stderr: '', code: 0 }
  }

  return { stdout: '', stderr: `ltl: unknown command '${command}'\n\n${USAGE}`, code: 2 }
}
