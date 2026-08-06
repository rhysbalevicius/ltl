export type TokenKind = 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'type'

export type Token = { text: string; kind: TokenKind }

const KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete', 'do', 'else',
  'enum', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function', 'if', 'implements', 'import', 'in',
  'instanceof', 'interface', 'let', 'new', 'null', 'of', 'readonly', 'return', 'satisfies', 'static', 'switch', 'this',
  'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'yield',
])

const IDENTIFIER = /[A-Za-z_$][\w$]*/y
const NUMBER = /\d[\d_.a-fx]*/y

/**
 * Enough of a TypeScript lexer to read four known files.
 *
 * A real highlighter is half a megabyte of grammars, and what this has to do is make a step definition legible beside the
 * graph it produced — keywords, strings and comments carry almost all of that. Anything it cannot classify stays plain,
 * which is the correct failure: unstyled code is still code.
 */
export function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let plain = ''
  let index = 0

  const flush = () => {
    if (plain !== '') tokens.push({ text: plain, kind: 'plain' })
    plain = ''
  }
  const push = (text: string, kind: TokenKind) => {
    flush()
    tokens.push({ text, kind })
  }

  while (index < source.length) {
    const char = source[index] as string
    const next = source[index + 1]

    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', index)
      push(source.slice(index, end < 0 ? source.length : end), 'comment')
      index = end < 0 ? source.length : end
      continue
    }

    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2)
      push(source.slice(index, end < 0 ? source.length : end + 2), 'comment')
      index = end < 0 ? source.length : end + 2
      continue
    }

    if (char === "'" || char === '"' || char === '`') {
      let cursor = index + 1
      while (cursor < source.length && source[cursor] !== char) {
        cursor += source[cursor] === '\\' ? 2 : 1
      }
      push(source.slice(index, Math.min(cursor + 1, source.length)), 'string')
      index = cursor + 1
      continue
    }

    if (char >= '0' && char <= '9') {
      NUMBER.lastIndex = index
      const match = NUMBER.exec(source)
      if (match !== null) {
        push(match[0], 'number')
        index += match[0].length
        continue
      }
    }

    IDENTIFIER.lastIndex = index
    const word = IDENTIFIER.exec(source)
    if (word !== null) {
      const text = word[0]
      // A capitalised identifier is a type or a constructor often enough to be worth colouring, and never worth an AST.
      const kind: TokenKind = KEYWORDS.has(text) ? 'keyword' : /^[A-Z]/.test(text) ? 'type' : 'plain'
      if (kind === 'plain') plain += text
      else push(text, kind)
      index += text.length
      continue
    }

    plain += char
    index += 1
  }

  flush()
  return tokens
}

export type LineToken = Token

/** The same tokens, cut at newlines, because the panel renders one row per line and marks some of them. */
export function tokenizeLines(source: string): LineToken[][] {
  const lines: LineToken[][] = [[]]

  for (const token of tokenize(source)) {
    const parts = token.text.split('\n')
    parts.forEach((part, index) => {
      if (index > 0) lines.push([])
      if (part !== '') (lines[lines.length - 1] as LineToken[]).push({ text: part, kind: token.kind })
    })
  }

  return lines
}
