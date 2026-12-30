// `parameter` also reads unexported assignments, which zsh still uses for its own startup (ZDOTDIR).
export type StartupFileSyntax = 'export' | 'parameter' | 'fish-set'

export function parseAssignedValue(
  content: string,
  name: string,
  home: string,
  syntax: StartupFileSyntax,
  previous?: string
): string | undefined {
  const assignment =
    syntax === 'fish-set'
      ? new RegExp(`^set\\s+((?:-{1,2}[A-Za-z][\\w-]*\\s+)+)${name}\\s+(.+)$`)
      : new RegExp(`^${syntax === 'parameter' ? '(export\\s+)?' : '(export\\s+)'}${name}=(.+)$`)
  // `${NAME:-word}` keeps the value from an earlier parsed assignment; otherwise NAME is assumed unset before startup, so it is `word`.
  const selfDefault = new RegExp(`^("?)\\$\\{${name}:?[-=]((?:\\$\\{\\w+\\}|[^{}])*)\\}\\1$`)
  let lastMatch = previous

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    const match = assignment.exec(line)
    if (!match?.[2] || (syntax === 'fish-set' && !fishFlagsExport(match[1] ?? ''))) {
      continue
    }
    // Strip only unquoted trailing comments before unquoting the value.
    const uncommented = stripTrailingComment(match[2])
    const leading = syntax === 'fish-set' ? undefined : leadingShellWord(uncommented)
    const value = leading?.word ?? uncommented
    const prefixesCommand = leading !== undefined && /^[ \t]+[^ \t;&|]/.test(leading.rest)
    // Why: a bare `NAME=a b` runs `b` with NAME set for that command only; it never sets the shell parameter.
    if (syntax === 'parameter' && !match[1] && (prefixesCommand || !isSingleShellWord(value))) {
      continue
    }
    const selfMatch = syntax === 'fish-set' ? undefined : selfDefault.exec(value)
    const expanded =
      selfMatch === undefined || selfMatch === null
        ? expandShellWord(value, home, syntax)
        : (lastMatch ??
          (selfMatch[1] === '"'
            ? expandDoubleQuoted(selfMatch[2] ?? '', home, syntax)
            : expandShellWord(selfMatch[2] ?? '', home, syntax)))
    if (expanded.length > 0) {
      lastMatch = expanded
    }
  }

  return lastMatch
}

// Only exported fish assignments reach child processes.
function fishFlagsExport(flags: string): boolean {
  return flags
    .trim()
    .split(/\s+/)
    .some((flag) =>
      flag.startsWith('--') ? flag === '--export' : /^-[A-Za-z]*x[A-Za-z]*$/.test(flag)
    )
}

// Unterminated escapes/quotes and unquoted whitespace fall back to whole-value unquoting.
const SHELL_WORD_SEGMENT = /'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]|[^'"\s\\]+/gy
// Unquoted `\x` is literal `x`; inside double quotes `\` escapes only `$`, `` ` ``, `"` and `\`.
// Expand in one pass so an escaped `\$HOME` or `\~` never turns back into an expandable one.
// Only the whole-value forms keep expanding a leading `~` inside double quotes.
const DOUBLE_QUOTED_SEGMENT_TOKEN = /\\([$`"\\])|\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g
const DOUBLE_QUOTED_TOKEN = /\\([$`"\\])|"|\$\{HOME\}|\$HOME(?![A-Za-z0-9_])|^~(?=$|\/)/g
const UNQUOTED_TOKEN = /\\([\s\S])|\$\{HOME\}|\$HOME(?![A-Za-z0-9_])|^~(?=$|\/)/g

function isSingleShellWord(value: string): boolean {
  return (value.match(SHELL_WORD_SEGMENT) ?? []).join('') === value
}

function countChar(text: string, char: string): number {
  return text.split(char).length - 1
}

/**
 * An assigned value ends at an unquoted blank (space/tab) or control operator (`;` `&` `|`):
 * `export A=x;`, `A=x;` and `export A=x B=y` all set A to `x`. Returns the word and the text after
 * it, or undefined where that can't be read simply (an open quote, a trailing `\`, a `${...}` split
 * by a space) so the caller keeps the whole value as before.
 */
function leadingShellWord(value: string): { word: string; rest: string } | undefined {
  const segment = /'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]|[^'" \t\\;&|]+/y
  let end = 0
  while (segment.exec(value) !== null) {
    end = segment.lastIndex
  }
  const word = value.slice(0, end)
  const rest = value.slice(end)
  if (
    word === '' ||
    !/^[ \t;&|]/.test(rest) ||
    countChar(word, '{') !== countChar(word, '}') ||
    countChar(word, '(') !== countChar(word, ')') ||
    countChar(word, '`') % 2 === 1
  ) {
    return undefined
  }
  return { word, rest }
}

function expandShellWord(value: string, home: string, syntax: StartupFileSyntax): string {
  const trimmed = value.trim()
  const segments = trimmed.match(SHELL_WORD_SEGMENT) ?? []
  if (segments.length < 2 || segments.join('') !== trimmed) {
    const { text, quoted } = unquoteShellValue(trimmed)
    // Single quotes preserve HOME/tilde literally.
    if (quoted === "'") {
      return text
    }
    return quoted === '"' ? expandDoubleQuoted(text, home, syntax) : expandUnquoted(text, home)
  }
  // Adjacent quoted and bare parts form one word, e.g. "$HOME"/.config.
  return segments
    .map((segment, index) => {
      if (segment.startsWith("'")) {
        return segment.slice(1, -1)
      }
      if (segment.startsWith('"')) {
        return expandDoubleQuoted(segment.slice(1, -1), home, syntax, DOUBLE_QUOTED_SEGMENT_TOKEN)
      }
      if (segment.startsWith('\\')) {
        return segment.slice(1)
      }
      // Tilde expands only at the start of an unquoted word.
      return index === 0 ? expandHome(segment, home) : expandHomeVariable(segment, home)
    })
    .join('')
}

function expandDoubleQuoted(
  text: string,
  home: string,
  syntax: StartupFileSyntax,
  token = DOUBLE_QUOTED_TOKEN
): string {
  return text.replace(token, (match, escaped?: string) => {
    // Quotes nested in "${NAME:-"word"}" are removed; fish keeps the backslash of "\`".
    if (match === '"') {
      return ''
    }
    return escaped === '`' && syntax === 'fish-set' ? match : (escaped ?? home)
  })
}

function expandUnquoted(text: string, home: string): string {
  return text.replace(UNQUOTED_TOKEN, (_match, escaped?: string) => escaped ?? home)
}

function unquoteShellValue(value: string): { text: string; quoted: '"' | "'" | null } {
  const trimmed = value.trim()
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return { text: trimmed.slice(1, -1), quoted: '"' }
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return { text: trimmed.slice(1, -1), quoted: "'" }
    }
  }
  return { text: trimmed, quoted: null }
}

export function stripTrailingComment(value: string): string {
  // Preserve quoted hashes and hashes within words; only unquoted word-boundary # starts a comment.
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble
    } else if (ch === '#' && !inSingle && !inDouble) {
      const prev = value[i - 1]
      if (prev === undefined || prev === ' ' || prev === '\t') {
        return value.slice(0, i).trimEnd()
      }
    }
  }
  return value
}

function expandHome(value: string, home: string): string {
  return expandHomeVariable(value.replace(/^~(?=$|\/)/, home), home)
}

function expandHomeVariable(value: string, home: string): string {
  // Expand HOME only at its boundary, never inside HOMER/HOMEPATH/HOME_DIR.
  return value.replace(/\$\{HOME\}/g, home).replace(/\$HOME(?![A-Za-z0-9_])/g, home)
}
