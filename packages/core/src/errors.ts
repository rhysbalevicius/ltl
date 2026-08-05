export type ValidationIssue = {
  path: string
  message: string
}

export type ValidationWarning = {
  path: string
  code: string
  message: string
}

export type ValidationReport = {
  issues: readonly ValidationIssue[]
  warnings: readonly ValidationWarning[]
}

/** Construction-time rejection carrying every issue found, not just the first (DESIGN §13). */
export class ValidationError extends Error {
  readonly issues: readonly ValidationIssue[]

  constructor(subject: string, issues: readonly ValidationIssue[]) {
    const detail = issues.map((issue) => `  ${issue.path}: ${issue.message}`).join('\n')
    super(`${subject} is invalid:\n${detail}`)
    this.name = 'ValidationError'
    this.issues = issues
  }
}
