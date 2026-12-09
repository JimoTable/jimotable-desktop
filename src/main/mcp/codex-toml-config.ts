import { JimoError } from '@shared/errors/jimo-error'

/**
 * Strict structural TOML validation for Codex `config.toml` edits.
 *
 * The injector only ever rewrites `[mcp_servers.jimotable]`; it must never "repair" a file it does
 * not fully understand. This zero-dependency scanner validates the pieces the injector depends on
 * (table headers, string termination, arrays/inline tables) and refuses non-table `mcp_servers`
 * assignments before any byte is written.
 */

interface TomlHeader {
  segments: string[]
  arrayHeader: boolean
}

const MCP_ROOT = 'mcp_servers'
const JIMOTABLE = 'jimotable'

const BASIC_ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  b: '\b',
  t: '\t',
  n: '\n',
  f: '\f',
  r: '\r'
}

function fail(sourcePath: string, reason: string): never {
  throw new JimoError(
    'STORAGE_ERROR',
    `Refusing to modify Codex TOML at ${sourcePath}: ${reason}`
  )
}

function invalidEscape(raw: string, index: number): never {
  throw new JimoError(
    'STORAGE_ERROR',
    `Invalid TOML basic string escape sequence: ${raw.slice(index, index + 10)}`
  )
}

function decodeHexEscape(
  raw: string,
  index: number,
  digits: 4 | 8,
  maxCodePoint: number
): { value: string; next: number } {
  const start = index + 2
  const end = start + digits
  if (end > raw.length) {
    invalidEscape(raw, index)
  }
  const hex = raw.slice(start, end)
  for (const character of hex) {
    if (!/[0-9A-Fa-f]/.test(character)) {
      invalidEscape(raw, index)
    }
  }
  const codePoint = Number.parseInt(hex, 16)
  // Surrogates are never valid Unicode scalar values, so they cannot appear decoded in TOML.
  if (codePoint > maxCodePoint || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
    invalidEscape(raw, index)
  }
  return { value: String.fromCodePoint(codePoint), next: end }
}

/**
 * Decodes the body of a TOML basic string (`"..."`) including every standard escape.
 *
 * Keys and transport names are compared after decoding so an encoded spelling such as
 * `"\u0075rl"` cannot slip past the `mcp_servers`/duplicate guards.
 */
export function decodeTomlBasicString(raw: string): string {
  let decoded = ''
  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index]
    if (character !== '\\') {
      decoded += character
      continue
    }
    const escape = raw[index + 1]
    if (escape === undefined) {
      invalidEscape(raw, index)
    }
    if (escape === 'u' || escape === 'U') {
      const { value, next } =
        escape === 'u'
          ? decodeHexEscape(raw, index, 4, 0xffff)
          : decodeHexEscape(raw, index, 8, 0x10ffff)
      decoded += value
      index = next - 1
      continue
    }
    const mapped = BASIC_ESCAPES[escape]
    if (mapped === undefined) {
      invalidEscape(raw, index)
    }
    decoded += mapped
    index += 1
  }
  return decoded
}

function findMultilineClose(text: string, delimiter: '"""' | "'''", from: number): number {
  let cursor = from
  while (cursor <= text.length) {
    const index = text.indexOf(delimiter, cursor)
    if (index < 0) {
      return -1
    }
    if (delimiter === '"""') {
      let backslashes = 0
      for (let probe = index - 1; probe >= 0 && text[probe] === '\\'; probe -= 1) {
        backslashes += 1
      }
      if (backslashes % 2 === 1) {
        cursor = index + delimiter.length
        continue
      }
    }
    return index
  }
  return -1
}

function findHeaderClose(text: string, from: number, token: ']' | ']]'): number {
  let quote: '"' | "'" | null = null
  let escaped = false
  for (let index = from; index < text.length; index += 1) {
    const character = text[index]
    if (quote !== null) {
      if (quote === '"' && character === '\\' && !escaped) {
        escaped = true
        continue
      }
      if (character === quote && !escaped) {
        quote = null
      }
      escaped = false
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      continue
    }
    if (text.startsWith(token, index)) {
      return index
    }
  }
  return -1
}

function findUnquotedEquals(line: string, from: number): number {
  let quote: '"' | "'" | null = null
  let escaped = false
  for (let index = from; index < line.length; index += 1) {
    const character = line[index]
    if (quote !== null) {
      if (quote === '"' && character === '\\' && !escaped) {
        escaped = true
        continue
      }
      if (character === quote && !escaped) {
        quote = null
      }
      escaped = false
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      continue
    }
    if (character === '=') {
      return index
    }
  }
  return -1
}

/** Parses a dotted key or table-header body, rejecting empty segments such as `[a..b]`. */
function parseKeySegments(
  text: string,
  sourcePath: string,
  lineNumber: number
): string[] {
  const segments: string[] = []
  let current = ''
  let quotedRaw = ''
  let quote: '"' | "'" | null = null
  let escaped = false
  const pushSegment = (): void => {
    const segment = current.trim()
    if (segment.length === 0) {
      fail(sourcePath, `line ${lineNumber}: empty key segment`)
    }
    segments.push(segment)
    current = ''
  }
  for (const character of text) {
    if (quote !== null) {
      if (quote === '"') {
        if (character === '\\' && !escaped) {
          quotedRaw += character
          escaped = true
          continue
        }
        if (character === '"' && !escaped) {
          current += decodeTomlBasicString(quotedRaw)
          quotedRaw = ''
          quote = null
          continue
        }
        quotedRaw += character
        escaped = false
        continue
      }
      if (character === "'") {
        current += quotedRaw
        quotedRaw = ''
        quote = null
        continue
      }
      quotedRaw += character
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      quotedRaw = ''
      continue
    }
    if (character === '.') {
      pushSegment()
      continue
    }
    current += character
  }
  if (quote !== null) {
    fail(sourcePath, `line ${lineNumber}: unterminated quoted key`)
  }
  pushSegment()
  return segments
}

function parseHeader(
  text: string,
  sourcePath: string,
  lineNumber: number
): TomlHeader {
  const arrayHeader = text.startsWith('[[')
  const openLength = arrayHeader ? 2 : 1
  const closeToken = arrayHeader ? ']]' : ']'
  const closeIndex = findHeaderClose(text, openLength, closeToken)
  if (closeIndex < 0) {
    fail(sourcePath, `line ${lineNumber}: unclosed table header`)
  }
  const tail = text.slice(closeIndex + closeToken.length).trim()
  if (tail.length > 0 && !tail.startsWith('#')) {
    fail(sourcePath, `line ${lineNumber}: unexpected content after table header`)
  }
  return {
    segments: parseKeySegments(text.slice(openLength, closeIndex), sourcePath, lineNumber),
    arrayHeader
  }
}

function isConflictingMcpAssignment(path: string[]): boolean {
  if (path[0] !== MCP_ROOT) {
    return false
  }
  if (path.length === 1) {
    return true
  }
  return path.length === 2 && path[1] === JIMOTABLE
}

/** Marks one `[[array]]` instance so sibling instances never share an assignment scope. */
function annotateArrayScope(path: string[], instance: number): string[] {
  return [...path.slice(0, -1), `${path[path.length - 1] as string}#${instance}`]
}

function isPathPrefix(prefix: readonly string[], path: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((segment, index) => path[index] === segment)
}

/**
 * Validates TOML structure and that `mcp_servers`/`mcp_servers.jimotable` stay explicit tables.
 *
 * The injector only appends `[mcp_servers.jimotable]` sections, so an inline-table definition such
 * as `mcp_servers = {}` can never be extended afterwards; such files are refused instead of
 * producing TOML that other parsers reject.
 */
export function assertValidCodexToml(text: string, sourcePath: string): void {
  let multiline: '"""' | "'''" | null = null
  let arrayDepth = 0
  let currentTable: string[] = []
  let activeArrayPath: string[] | null = null
  let activeArrayScope: string[] | null = null
  const arrayInstanceCounts = new Map<string, number>()
  const assignedKeys = new Set<string>()

  const scanValue = (valueText: string, lineNumber: number): void => {
    let inlineDepth = 0
    let index = 0
    while (index < valueText.length) {
      const character = valueText[index]
      if (character === '#') {
        return
      }
      if (character === '"') {
        if (valueText.startsWith('"""', index)) {
          const close = findMultilineClose(valueText, '"""', index + 3)
          if (close < 0) {
            multiline = '"""'
            return
          }
          index = close + 3
          continue
        }
        index += 1
        let closed = false
        while (index < valueText.length) {
          const next = valueText[index]
          if (next === '\\') {
            index += 2
            continue
          }
          if (next === '"') {
            closed = true
            index += 1
            break
          }
          index += 1
        }
        if (!closed) {
          fail(sourcePath, `line ${lineNumber}: unterminated basic string`)
        }
        continue
      }
      if (character === "'") {
        if (valueText.startsWith("'''", index)) {
          const close = findMultilineClose(valueText, "'''", index + 3)
          if (close < 0) {
            multiline = "'''"
            return
          }
          index = close + 3
          continue
        }
        const close = valueText.indexOf("'", index + 1)
        if (close < 0) {
          fail(sourcePath, `line ${lineNumber}: unterminated literal string`)
        }
        index = close + 1
        continue
      }
      if (character === '[') {
        arrayDepth += 1
      } else if (character === ']') {
        arrayDepth -= 1
        if (arrayDepth < 0) {
          fail(sourcePath, `line ${lineNumber}: unexpected closing bracket`)
        }
      } else if (character === '{') {
        inlineDepth += 1
      } else if (character === '}') {
        inlineDepth -= 1
        if (inlineDepth < 0) {
          fail(sourcePath, `line ${lineNumber}: unexpected closing brace`)
        }
      }
      index += 1
    }
    if (inlineDepth !== 0) {
      fail(sourcePath, `line ${lineNumber}: inline table must close on the same line`)
    }
  }

  const lines = text.split(/\r?\n/)
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] ?? ''
    const lineNumber = lineIndex + 1
    if (multiline !== null) {
      const close = findMultilineClose(line, multiline, 0)
      if (close < 0) {
        continue
      }
      multiline = null
      scanValue(line.slice(close + 3), lineNumber)
      continue
    }
    if (arrayDepth > 0) {
      scanValue(line, lineNumber)
      continue
    }
    let cursor = 0
    while (cursor < line.length && (line[cursor] === ' ' || line[cursor] === '\t')) {
      cursor += 1
    }
    if (cursor >= line.length || line[cursor] === '#') {
      continue
    }
    if (line[cursor] === '[') {
      const header = parseHeader(line.slice(cursor), sourcePath, lineNumber)
      if (header.arrayHeader && header.segments[0] === MCP_ROOT) {
        fail(sourcePath, `line ${lineNumber}: ${MCP_ROOT} must be a table, not an array of tables`)
      }
      if (header.arrayHeader) {
        const arrayPath = header.segments
        const instanceKey = JSON.stringify(arrayPath)
        const instance = (arrayInstanceCounts.get(instanceKey) ?? -1) + 1
        arrayInstanceCounts.set(instanceKey, instance)
        activeArrayPath = arrayPath
        activeArrayScope = annotateArrayScope(arrayPath, instance)
        currentTable = activeArrayScope
      } else if (
        activeArrayPath !== null &&
        activeArrayScope !== null &&
        isPathPrefix(activeArrayPath, header.segments)
      ) {
        // Nested tables of one array entry belong to that entry, not to a sibling.
        currentTable = [
          ...activeArrayScope,
          ...header.segments.slice(activeArrayPath.length)
        ]
      } else {
        activeArrayPath = null
        activeArrayScope = null
        currentTable = header.segments
      }
      continue
    }
    const equalsIndex = findUnquotedEquals(line, cursor)
    if (equalsIndex < 0) {
      fail(sourcePath, `line ${lineNumber}: expected a "key = value" assignment`)
    }
    const keySegments = parseKeySegments(
      line.slice(cursor, equalsIndex),
      sourcePath,
      lineNumber
    )
    const fullPath = [...currentTable, ...keySegments]
    const valueText = line.slice(equalsIndex + 1)
    if (isConflictingMcpAssignment(fullPath)) {
      fail(
        sourcePath,
        `line ${lineNumber}: ${fullPath.join('.')} must be a table header, not an assigned value`
      )
    }
    const assignmentId = JSON.stringify(fullPath)
    if (assignedKeys.has(assignmentId)) {
      fail(sourcePath, `line ${lineNumber}: duplicate key "${fullPath.join('.')}"`)
    }
    assignedKeys.add(assignmentId)
    scanValue(valueText, lineNumber)
  }

  if (multiline !== null) {
    fail(sourcePath, 'unterminated multiline string')
  }
  if (arrayDepth > 0) {
    fail(sourcePath, 'unterminated array')
  }
}
