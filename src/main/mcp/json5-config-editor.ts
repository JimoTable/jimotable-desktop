import { JimoError } from '@shared/errors/jimo-error'
import type { McpTransportMode } from '@shared/runtime-config/access-config-types'

/**
 * Minimal JSON5/JSONC document model used for comment-preserving config edits.
 * Only the interpreted keys and position ranges are kept; untouched text is
 * copied verbatim so comments, tags and formatting survive a round trip.
 */
interface Json5Member {
  key: string
  keyStart: number
  start: number
  value: Json5Node
  end: number
}

interface Json5ObjectNode {
  type: 'object'
  start: number
  end: number
  members: Json5Member[]
}

interface Json5ArrayNode {
  type: 'array'
  start: number
  end: number
  items: Json5Node[]
}

interface Json5ScalarNode {
  type: 'scalar'
  start: number
  end: number
  value: unknown
}

type Json5Node = Json5ObjectNode | Json5ArrayNode | Json5ScalarNode

const WHITESPACE = /[\s\uFEFF\u00A0]/

/** The JSON5 LineTerminator set: LF, CR, LS and PS. */
function isLineTerminator(character: string | undefined): boolean {
  return (
    character === '\n' ||
    character === '\r' ||
    character === '\u2028' ||
    character === '\u2029'
  )
}
const JSON5_NUMBER =
  /^[+-]?(?:Infinity|NaN|0[xX][0-9a-fA-F]+|(?:(?:0|[1-9][0-9]*)(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)$/

function isValueDelimiter(character: string): boolean {
  return (
    WHITESPACE.test(character) ||
    character === ',' ||
    character === ':' ||
    character === '}' ||
    character === ']' ||
    character === '/'
  )
}

/** JSON5 identifiers may contain `\uXXXX` escapes; keys must decode before matching. */
function decodeJson5Identifier(raw: string): string {
  return raw.replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  )
}

/** Finds the next line break, accepting every JSON5 line terminator. */
function findLineBreak(text: string, from: number): number {
  for (let index = from; index < text.length; index += 1) {
    if (isLineTerminator(text[index])) {
      return index
    }
  }
  return text.length
}

function nextLineStart(text: string, from: number): number {
  for (let index = from; index < text.length; index += 1) {
    const character = text[index]
    if (character === '\n' || character === '\u2028' || character === '\u2029') {
      return index + 1
    }
    if (character === '\r') {
      return text[index + 1] === '\n' ? index + 2 : index + 1
    }
  }
  return text.length
}

class Json5Parser {
  private index = 0

  constructor(
    private readonly text: string,
    private readonly sourcePath: string
  ) {}

  parseDocument(): Json5Node {
    this.skipTrivia()
    const node = this.parseValue()
    this.skipTrivia()
    if (this.index < this.text.length) {
      this.fail('Unexpected trailing content')
    }
    return node
  }

  private fail(message: string): never {
    throw new JimoError('STORAGE_ERROR', `${message} in ${this.sourcePath}`)
  }

  private skipTrivia(): void {
    while (this.index < this.text.length) {
      const character = this.text[this.index] ?? ''
      if (WHITESPACE.test(character)) {
        this.index += 1
        continue
      }
      if (character === '/' && this.text[this.index + 1] === '/') {
        this.index = findLineBreak(this.text, this.index + 2)
        continue
      }
      if (character === '/' && this.text[this.index + 1] === '*') {
        const closing = this.text.indexOf('*/', this.index + 2)
        if (closing < 0) {
          this.fail('Unterminated block comment')
        }
        this.index = closing + 2
        continue
      }
      break
    }
  }

  private parseValue(): Json5Node {
    this.skipTrivia()
    const character = this.text[this.index]
    if (character === undefined) {
      this.fail('Unexpected end of document')
    }
    if (character === '{') {
      return this.parseObject()
    }
    if (character === '[') {
      return this.parseArray()
    }
    if (character === '"' || character === "'") {
      return this.parseString()
    }
    return this.parseBareToken()
  }

  private parseObject(): Json5ObjectNode {
    const start = this.index
    this.index += 1
    const members: Json5Member[] = []
    this.skipTrivia()
    if (this.text[this.index] === '}') {
      this.index += 1
      return { type: 'object', start, end: this.index, members }
    }
    for (;;) {
      this.skipTrivia()
      const memberStart = this.index
      const { key, keyStart } = this.parseKey()
      this.skipTrivia()
      if (this.text[this.index] !== ':') {
        this.fail('Expected ":" after object key')
      }
      this.index += 1
      const value = this.parseValue()
      members.push({ key, keyStart, start: memberStart, value, end: value.end })
      this.skipTrivia()
      const separator = this.text[this.index]
      if (separator === ',') {
        this.index += 1
        this.skipTrivia()
        if (this.text[this.index] === '}') {
          this.index += 1
          break
        }
        continue
      }
      if (separator === '}') {
        this.index += 1
        break
      }
      this.fail('Expected "," or "}" in object')
    }
    return { type: 'object', start, end: this.index, members }
  }

  private parseArray(): Json5ArrayNode {
    const start = this.index
    this.index += 1
    const items: Json5Node[] = []
    this.skipTrivia()
    if (this.text[this.index] === ']') {
      this.index += 1
      return { type: 'array', start, end: this.index, items }
    }
    for (;;) {
      items.push(this.parseValue())
      this.skipTrivia()
      const separator = this.text[this.index]
      if (separator === ',') {
        this.index += 1
        this.skipTrivia()
        if (this.text[this.index] === ']') {
          this.index += 1
          break
        }
        continue
      }
      if (separator === ']') {
        this.index += 1
        break
      }
      this.fail('Expected "," or "]" in array')
    }
    return { type: 'array', start, end: this.index, items }
  }

  private parseKey(): { key: string; keyStart: number } {
    const character = this.text[this.index]
    if (character === '"' || character === "'") {
      const node = this.parseString()
      return { key: String(node.value), keyStart: node.start }
    }
    const keyStart = this.index
    while (this.index < this.text.length) {
      const current = this.text[this.index] ?? ''
      if (isValueDelimiter(current) || current === '{' || current === '[') {
        break
      }
      this.index += 1
    }
    const rawKey = this.text.slice(keyStart, this.index)
    if (rawKey.length === 0) {
      this.fail('Expected object key')
    }
    return { key: decodeJson5Identifier(rawKey), keyStart }
  }

  private parseString(): Json5ScalarNode {
    const start = this.index
    const quote = this.text[this.index] ?? ''
    this.index += 1
    let value = ''
    while (this.index < this.text.length) {
      const character = this.text[this.index] ?? ''
      if (character === '\\') {
        value += this.readEscape()
        continue
      }
      if (character === quote) {
        this.index += 1
        return { type: 'scalar', start, end: this.index, value }
      }
      // JSON5 §5.2 allows literal LS/PS inside quoted strings; bare CR/LF do
      // not terminate a string and are invalid.
      if (character === '\n' || character === '\r') {
        this.fail('Unterminated string literal')
      }
      value += character
      this.index += 1
    }
    this.fail('Unterminated string literal')
  }

  private readEscape(): string {
    this.index += 1
    const character = this.text[this.index]
    if (character === undefined) {
      this.fail('Unterminated escape sequence')
    }
    const simpleEscapes: Record<string, string> = {
      b: '\b',
      f: '\f',
      n: '\n',
      r: '\r',
      t: '\t',
      v: '\v',
      0: '\0'
    }
    const simple = simpleEscapes[character]
    if (simple !== undefined) {
      this.index += 1
      return simple
    }
    if (character === 'x') {
      const hex = this.text.slice(this.index + 1, this.index + 3)
      this.index += 3
      return String.fromCharCode(Number.parseInt(hex, 16))
    }
    if (character === 'u') {
      const hex = this.text.slice(this.index + 1, this.index + 5)
      this.index += 5
      return String.fromCharCode(Number.parseInt(hex, 16))
    }
    if (character === '\r') {
      this.index += 1
      if (this.text[this.index] === '\n') {
        this.index += 1
      }
      return ''
    }
    if (isLineTerminator(character)) {
      // `\` followed by any JSON5 line terminator continues the string, so a
      // quoted key such as "mc\<U+2028>p" decodes to "mcp".
      this.index += 1
      return ''
    }
    this.index += 1
    return character
  }

  private parseBareToken(): Json5ScalarNode {
    const start = this.index
    while (this.index < this.text.length) {
      const character = this.text[this.index] ?? ''
      if (isValueDelimiter(character)) {
        break
      }
      this.index += 1
    }
    const token = this.text.slice(start, this.index)
    if (token.length === 0) {
      this.fail('Unexpected token')
    }
    return { type: 'scalar', start, end: this.index, value: this.parseLiteral(token) }
  }

  private parseLiteral(token: string): unknown {
    if (token === 'true') {
      return true
    }
    if (token === 'false') {
      return false
    }
    if (token === 'null') {
      return null
    }
    if (token === 'Infinity' || token === '+Infinity') {
      return Number.POSITIVE_INFINITY
    }
    if (token === '-Infinity') {
      return Number.NEGATIVE_INFINITY
    }
    if (token === 'NaN' || token === '+NaN' || token === '-NaN') {
      return Number.NaN
    }
    if (!JSON5_NUMBER.test(token)) {
      this.fail(`Invalid JSON5 value "${token}"`)
    }
    const sign = token.startsWith('-') ? -1 : 1
    const unsigned = token.replace(/^[+-]/, '')
    if (/^0[xX]/.test(unsigned)) {
      return sign * Number.parseInt(unsigned.slice(2), 16)
    }
    return Number(token)
  }
}

function parseDocument(text: string, sourcePath: string): Json5Node {
  return new Json5Parser(text, sourcePath).parseDocument()
}

/** JSON5 parsers are last-wins for duplicate keys, so edits must also target the last one. */
function findMember(node: Json5ObjectNode, key: string): Json5Member | undefined {
  for (let index = node.members.length - 1; index >= 0; index -= 1) {
    const member = node.members[index] as Json5Member
    if (member.key === key) {
      return member
    }
  }
  return undefined
}

function objectIndentAt(text: string, position: number): string | null {
  const lineStart = text.lastIndexOf('\n', position - 1) + 1
  const prefix = text.slice(lineStart, position)
  return /^[ \t]*$/.test(prefix) ? prefix : null
}

function lineIndentAt(text: string, position: number): string {
  const lineStart = Math.max(text.lastIndexOf('\n', position - 1), text.lastIndexOf('\r', position - 1)) + 1
  const prefix = text.slice(lineStart, position)
  return /^[ \t]*/.exec(prefix)?.[0] ?? ''
}

function childIndentFor(text: string, node: Json5ObjectNode): string {
  const firstMember = node.members[0]
  if (firstMember) {
    const memberIndent = objectIndentAt(text, firstMember.keyStart)
    if (memberIndent !== null) {
      return memberIndent
    }
  }
  return `${lineIndentAt(text, node.start)}  `
}

function nextSignificantIndex(text: string, position: number): number {
  let cursor = position
  while (cursor < text.length) {
    const character = text[cursor] ?? ''
    if (WHITESPACE.test(character)) {
      cursor += 1
      continue
    }
    if (character === '/' && text[cursor + 1] === '/') {
      cursor = nextLineStart(text, cursor + 2)
      continue
    }
    if (character === '/' && text[cursor + 1] === '*') {
      const closing = text.indexOf('*/', cursor + 2)
      cursor = closing < 0 ? text.length : closing + 2
      continue
    }
    break
  }
  return cursor
}

function indentValueText(valueText: string, indent: string): string {
  return valueText
    .split('\n')
    .map((line, index) => (index === 0 ? line : `${indent}${line}`))
    .join('\n')
}

function removeRanges(text: string, ranges: ReadonlyArray<readonly [number, number]>): string {
  const ordered = [...ranges].sort((left, right) => right[0] - left[0])
  let result = text
  for (const [start, end] of ordered) {
    result = `${result.slice(0, start)}${result.slice(end)}`
  }
  return result
}

function insertMember(
  text: string,
  node: Json5ObjectNode,
  key: string,
  valueText: string
): string {
  const childIndent = childIndentFor(text, node)
  const closingIndent = lineIndentAt(text, node.start)
  const rendered = `${JSON.stringify(key)}: ${indentValueText(valueText, childIndent)}`
  if (node.members.length === 0) {
    // Insert before the closing brace without touching comments already inside it.
    const closingStart = node.end - 1
    const before = text.slice(0, closingStart).replace(/[ \t]*$/, '')
    const needsNewline = !before.endsWith('\n') && !before.endsWith('\r')
    return `${before}${needsNewline ? '\n' : ''}${childIndent}${rendered}\n${closingIndent}${text.slice(closingStart)}`
  }
  const anchor = node.members[node.members.length - 1] as Json5Member
  let base = text
  let commaIndex = nextSignificantIndex(base, anchor.end)
  if (base[commaIndex] !== ',') {
    base = `${base.slice(0, anchor.end)},${base.slice(anchor.end)}`
    commaIndex = anchor.end
  }
  let insertAt = commaIndex + 1
  while (insertAt < base.length && (base[insertAt] === ' ' || base[insertAt] === '\t')) {
    insertAt += 1
  }
  if (base[insertAt] === '/' && base[insertAt + 1] === '/') {
    // Keep the last member's inline comment on its own line, then append the entry.
    insertAt = nextLineStart(base, insertAt)
    return `${base.slice(0, insertAt)}${childIndent}${rendered}\n${base.slice(insertAt)}`
  }
  const atLineStart =
    insertAt === 0 || base[insertAt - 1] === '\n' || base[insertAt - 1] === '\r'
  if (atLineStart) {
    return `${base.slice(0, insertAt)}${childIndent}${rendered}\n${base.slice(insertAt)}`
  }
  return `${base.slice(0, insertAt)}\n${childIndent}${rendered}${base.slice(insertAt)}`
}

function removeSingleMember(
  text: string,
  parent: Json5ObjectNode,
  member: Json5Member
): string {
  const index = parent.members.indexOf(member)
  const next = parent.members[index + 1]
  const ranges: Array<readonly [number, number]> = [[member.start, member.end]]
  if (next) {
    const commaIndex = nextSignificantIndex(text, member.end)
    if (text[commaIndex] === ',') {
      ranges.push([commaIndex, commaIndex + 1])
    }
  } else if (index > 0) {
    const previous = parent.members[index - 1] as Json5Member
    const commaIndex = nextSignificantIndex(text, previous.end)
    if (text[commaIndex] === ',') {
      ranges.push([commaIndex, commaIndex + 1])
    }
  } else {
    const commaIndex = nextSignificantIndex(text, member.end)
    if (text[commaIndex] === ',') {
      ranges.push([commaIndex, commaIndex + 1])
    }
  }
  return removeRanges(text, ranges)
}

function wrapPath(
  remainingPath: readonly string[],
  entryKey: string,
  entryValue: unknown
): unknown {
  let value: unknown = { [entryKey]: entryValue }
  for (let index = remainingPath.length - 1; index >= 0; index -= 1) {
    value = { [remainingPath[index] as string]: value }
  }
  return value
}

function parseRootObject(text: string, sourcePath: string): Json5ObjectNode {
  const root = parseDocument(text, sourcePath)
  if (root.type !== 'object') {
    throw new JimoError('STORAGE_ERROR', `Existing config must be an object: ${sourcePath}`)
  }
  return root
}

function walkToParent(
  root: Json5ObjectNode,
  path: readonly string[]
): { parent: Json5ObjectNode; missingIndex: number } {
  let current = root
  for (let index = 0; index < path.length; index += 1) {
    const member = findMember(current, path[index] as string)
    if (!member) {
      return { parent: current, missingIndex: index }
    }
    if (member.value.type !== 'object') {
      throw new JimoError(
        'STORAGE_ERROR',
        `Refusing to overwrite non-object ${path.slice(0, index + 1).join('.')}`
      )
    }
    current = member.value
  }
  return { parent: current, missingIndex: path.length }
}

/** Returns whether the config already contains the entry at the nested key path. */
export function hasJson5Entry(
  text: string,
  path: readonly string[],
  entryKey: string,
  sourcePath: string
): boolean {
  if (text.trim().length === 0) {
    return false
  }
  let current = parseRootObject(text, sourcePath)
  for (const segment of path) {
    const member = findMember(current, segment)
    if (!member || member.value.type !== 'object') {
      return false
    }
    current = member.value
  }
  return findMember(current, entryKey) !== undefined
}

function json5NodeToValue(node: Json5Node): unknown {
  if (node.type === 'scalar') {
    return node.value
  }
  if (node.type === 'array') {
    return node.items.map((item) => json5NodeToValue(item))
  }
  const result: Record<string, unknown> = {}
  for (const member of node.members) {
    result[member.key] = json5NodeToValue(member.value)
  }
  return result
}

/** Reads the decoded value of the entry so callers can inspect its transport keys. */
export function readJson5Entry(
  text: string,
  path: readonly string[],
  entryKey: string,
  sourcePath: string
): unknown {
  if (text.trim().length === 0) {
    return undefined
  }
  let current = parseRootObject(text, sourcePath)
  for (const segment of path) {
    const member = findMember(current, segment)
    if (!member || member.value.type !== 'object') {
      return undefined
    }
    current = member.value
  }
  const entry = findMember(current, entryKey)
  return entry ? json5NodeToValue(entry.value) : undefined
}

/** Mirrors the JSON transport detection so JSON5 clients report `installedTransport`. */
export function detectJson5Transport(entry: unknown): McpTransportMode | undefined {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return undefined
  }
  const record = entry as Record<string, unknown>
  if (typeof record.url === 'string' || typeof record.serverUrl === 'string') {
    return 'http'
  }
  if (typeof record.command === 'string') {
    return 'stdio'
  }
  if (
    Array.isArray(record.command) &&
    record.command.every((part) => typeof part === 'string')
  ) {
    return 'stdio'
  }
  return undefined
}

/** Inserts or replaces a nested entry while retaining every other byte of the document. */
export function upsertJson5Entry(
  text: string,
  path: readonly string[],
  entryKey: string,
  entryValue: unknown,
  sourcePath: string
): string {
  const base = text.trim().length === 0 ? '{}\n' : text
  const root = parseRootObject(base, sourcePath)
  const located = walkToParent(root, path)
  if (located.missingIndex < path.length) {
    const wrapped = wrapPath(path.slice(located.missingIndex + 1), entryKey, entryValue)
    return insertMember(
      base,
      located.parent,
      path[located.missingIndex] as string,
      JSON.stringify(wrapped, null, 2)
    )
  }
  const parent = located.parent
  const existing = findMember(parent, entryKey)
  const serialized = JSON.stringify(entryValue, null, 2)
  if (existing) {
    const indent = childIndentFor(base, parent)
    return `${base.slice(0, existing.value.start)}${indentValueText(serialized, indent)}${base.slice(existing.value.end)}`
  }
  return insertMember(base, parent, entryKey, serialized)
}

/** Removes a nested entry; returns null when the entry is already absent. */
export function removeJson5Entry(
  text: string,
  path: readonly string[],
  entryKey: string,
  sourcePath: string
): string | null {
  if (text.trim().length === 0) {
    return null
  }
  let currentText = text
  let removedAnything = false
  for (;;) {
    const root = parseRootObject(currentText, sourcePath)
    let parent: Json5ObjectNode = root
    let missing = false
    for (const segment of path) {
      const member = findMember(parent, segment)
      if (!member || member.value.type !== 'object') {
        missing = true
        break
      }
      parent = member.value
    }
    if (missing) {
      return removedAnything ? currentText : null
    }
    const targets = parent.members.filter((member) => member.key === entryKey)
    if (targets.length === 0) {
      return removedAnything ? currentText : null
    }
    // Last-wins: remove the entry the client would actually read.
    currentText = removeSingleMember(
      currentText,
      parent,
      targets[targets.length - 1] as Json5Member
    )
    removedAnything = true
  }
}
