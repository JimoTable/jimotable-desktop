import { isMap, isScalar, isSeq, parseDocument, type ScalarTag, type YAMLMap, type YAMLSeq } from 'yaml'
import { JimoError } from '@shared/errors/jimo-error'
import type { McpTransportMode } from '@shared/runtime-config/access-config-types'

const START_MARKER = '# jimotable:mcp:start'
const END_MARKER = '# jimotable:mcp:end'
const START_MARKER_TEXT = START_MARKER.slice(2)
const END_MARKER_TEXT = END_MARKER.slice(2)
const JIMOTABLE_ID = 'mcp-jimotable'
const JIMOTABLE_NAME = '@deepseek-ai/dsh-mcp-client'

/**
 * DSH patch files use local tags such as `!include`. Treating them as inert
 * scalar tags keeps the value verbatim and avoids turning the file into a
 * parse failure while leaving unknown tags untouched.
 */
const INERT_TAGS: ScalarTag[] = [
  '!include',
  '!env',
  '!env-var',
  '!file',
  '!path',
  '!secret'
].map((tag) => ({
  tag,
  resolve: (value: string) => value,
  identify: () => false
}))

const PARSE_OPTIONS = {
  customTags: INERT_TAGS,
  logLevel: 'silent' as const
}

type DshDocument = ReturnType<typeof parseDocument>

interface ParsedDshDocument {
  doc: DshDocument
  seq: YAMLSeq | null
}

function scalarKey(key: unknown): string | null {
  return isScalar(key) && typeof key.value === 'string' ? key.value : null
}

function scalarValue(value: unknown): unknown {
  return isScalar(value) ? value.value : undefined
}

function describeParseError(doc: DshDocument): string {
  const first = doc.errors[0]
  return first ? first.message.split('\n')[0] ?? first.message : 'unknown YAML error'
}

function parseDshDocument(text: string, sourcePath = 'DSH config'): ParsedDshDocument {
  const doc = parseDocument(text, PARSE_OPTIONS)
  if (doc.errors.length > 0) {
    throw new JimoError(
      'STORAGE_ERROR',
      `Existing DSH config is not valid YAML: ${describeParseError(doc)} in ${sourcePath}`
    )
  }
  const contents = doc.contents
  if (contents === null || contents === undefined) {
    return { doc, seq: null }
  }
  if (!isSeq(contents)) {
    throw new JimoError(
      'STORAGE_ERROR',
      `Existing DSH config must be a YAML sequence: ${sourcePath}`
    )
  }
  return { doc, seq: contents }
}

function assertValidDshSequence(text: string): void {
  const doc = parseDocument(text, PARSE_OPTIONS)
  if (doc.errors.length > 0) {
    throw new JimoError(
      'STORAGE_ERROR',
      `Generated DSH config is not valid YAML: ${describeParseError(doc)}`
    )
  }
  if (!isSeq(doc.contents)) {
    throw new JimoError('STORAGE_ERROR', 'Generated DSH config is not a YAML sequence')
  }
}

function insertSequenceOf(item: unknown): YAMLSeq | null {
  if (!isMap(item)) {
    return null
  }
  const pair = item.items.find((entry) => scalarKey(entry.key) === 'insert')
  return pair && isSeq(pair.value) ? pair.value : null
}

function isJimotableChild(child: unknown): child is YAMLMap {
  if (!isMap(child)) {
    return false
  }
  return child.items.some(
    (pair) => scalarKey(pair.key) === 'id' && scalarValue(pair.value) === JIMOTABLE_ID
  )
}

/** Only direct children of a top-level item's `insert` list are patch targets. */
function jimotableChildren(item: unknown): YAMLMap[] {
  const insert = insertSequenceOf(item)
  return insert ? insert.items.filter(isJimotableChild) : []
}

function stripMarkerComment(value: string): string | undefined {
  const lines = value.split('\n').filter((line) => {
    const trimmed = line.trim()
    return trimmed !== START_MARKER_TEXT && trimmed !== END_MARKER_TEXT
  })
  return lines.length > 0 ? lines.join('\n') : undefined
}

function containsMarkerComment(value: string | null | undefined): boolean {
  if (typeof value !== 'string') {
    return false
  }
  return value.split('\n').some((line) => {
    const trimmed = line.trim()
    return trimmed === START_MARKER_TEXT || trimmed === END_MARKER_TEXT
  })
}

/** Detects marker comments attached to the AST, ignoring marker-looking scalar data. */
function hasMarkerComments(node: unknown, visited = new Set<unknown>()): boolean {
  if (node === null || typeof node !== 'object' || visited.has(node)) {
    return false
  }
  visited.add(node)
  const record = node as { comment?: unknown; commentBefore?: unknown }
  if (
    containsMarkerComment(record.comment as string | null | undefined) ||
    containsMarkerComment(record.commentBefore as string | null | undefined)
  ) {
    return true
  }
  if (isMap(node)) {
    return node.items.some(
      (pair) => hasMarkerComments(pair.key, visited) || hasMarkerComments(pair.value, visited)
    )
  }
  if (isSeq(node)) {
    return node.items.some((item) => hasMarkerComments(item, visited))
  }
  const contents = (node as { contents?: unknown }).contents
  return contents !== undefined && hasMarkerComments(contents, visited)
}

/**
 * Removes our marker comments from the AST instead of the serialized text so a
 * marker-looking line inside a block scalar is treated as data and kept.
 */
function stripMarkerComments(node: unknown, visited = new Set<unknown>()): void {
  if (node === null || typeof node !== 'object' || visited.has(node)) {
    return
  }
  visited.add(node)
  const record = node as { comment?: unknown; commentBefore?: unknown }
  for (const key of ['comment', 'commentBefore'] as const) {
    if (typeof record[key] !== 'string') {
      continue
    }
    const stripped = stripMarkerComment(record[key] as string)
    if (stripped === undefined) {
      record[key] = null
    } else {
      record[key] = stripped
    }
  }
  if (isMap(node)) {
    for (const pair of node.items) {
      stripMarkerComments(pair.key, visited)
      stripMarkerComments(pair.value, visited)
    }
  } else if (isSeq(node)) {
    for (const item of node.items) {
      stripMarkerComments(item, visited)
    }
  }
  const contents = (node as { contents?: unknown }).contents
  if (contents !== undefined) {
    stripMarkerComments(contents, visited)
  }
}

/** Captures the comment block above the first YAML node so removals never drop it. */
function extractHeaderComments(text: string): string[] {
  const comments: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '') {
      continue
    }
    if (!trimmed.startsWith('#')) {
      break
    }
    if (trimmed === START_MARKER || trimmed === END_MARKER) {
      continue
    }
    comments.push(line.trimEnd())
  }
  return comments
}

function prependHeaderIfMissing(text: string, headerComments: string[]): string {
  if (headerComments.length === 0) {
    return text
  }
  const body = text.replace(/^[\s\r\n]+/, '')
  const leading = body
    .split('\n')
    .slice(0, headerComments.length)
    .map((line) => line.trim())
  const expected = headerComments.map((line) => line.trim())
  if (leading.join('\n') === expected.join('\n')) {
    return text
  }
  return `${headerComments.join('\n')}\n${text}`
}

function emptySequenceText(headerComments: string[]): string {
  return `${headerComments.length > 0 ? `${headerComments.join('\n')}\n` : ''}[]\n`
}

/**
 * Normally the empty sequence needs a trailing newline, but trimming all
 * trailing whitespace would also strip the blank lines that belong to a final
 * `|+` block scalar, changing its value.
 */
function normalizeOutput(serialized: string, headerComments: string[]): string {
  if (serialized.trim().length === 0 || serialized.trim() === 'null') {
    return emptySequenceText(headerComments)
  }
  const withHeader = prependHeaderIfMissing(serialized, headerComments)
  return withHeader.endsWith('\n') ? withHeader : `${withHeader}\n`
}

function appendEndMarker(text: string): string {
  const lines = text.split('\n')
  const lastIndex = lines.length - 1
  if (lastIndex >= 0 && lines[lastIndex]?.trim() === '...') {
    lines.splice(lastIndex, 0, END_MARKER)
  } else {
    lines.push(END_MARKER)
  }
  return lines.join('\n')
}

/** Everything the DSH patch needs for either transport; only the selected keys are emitted. */
export interface DshPatchSource {
  transport: McpTransportMode
  command?: string
  args?: readonly string[]
  url?: string
}

function buildPatchValue(source: DshPatchSource): unknown {
  return {
    insert: [
      {
        id: JIMOTABLE_ID,
        name: JIMOTABLE_NAME,
        config:
          source.transport === 'http'
            ? {
                serverName: 'jimotable',
                transport: 'http',
                url: source.url ?? ''
              }
            : {
                serverName: 'jimotable',
                transport: 'stdio',
                command: source.command ?? '',
                args: [...(source.args ?? [])]
              }
      }
    ]
  }
}

/** Reads `config.transport` from the JimoTable patch entries; absent means not installed. */
export function detectJimotableDshTransport(text: string): McpTransportMode | undefined {
  return readJimotableDshConfig(text)?.transport
}

export interface JimotableDshConfig {
  transport: McpTransportMode
  command?: string
  args?: string[]
  url?: string
}

/** Read-only view of the JimoTable DSH patch entry used by MCP diagnostics. */
export function readJimotableDshConfig(text: string): JimotableDshConfig | undefined {
  const { seq } = parseDshDocument(text)
  if (seq === null) {
    return undefined
  }
  for (const item of seq.items) {
    for (const child of jimotableChildren(item)) {
      const configPair = child.items.find((pair) => scalarKey(pair.key) === 'config')
      if (!configPair || !isMap(configPair.value)) {
        continue
      }
      const configMap = configPair.value
      const transportPair = configMap.items.find((pair) => scalarKey(pair.key) === 'transport')
      const transport = scalarValue(transportPair?.value)
      if (transport !== 'http' && transport !== 'stdio') {
        continue
      }
      const readString = (key: string): string | undefined => {
        const pair = configMap.items.find((entry) => scalarKey(entry.key) === key)
        const value = scalarValue(pair?.value)
        return typeof value === 'string' ? value : undefined
      }
      const readArgs = (): string[] | undefined => {
        const pair = configMap.items.find((entry) => scalarKey(entry.key) === 'args')
        if (!pair || !isSeq(pair.value)) {
          return undefined
        }
        const values = pair.value.items.map((entry) => scalarValue(entry))
        return values.every((entry): entry is string => typeof entry === 'string')
          ? values
          : undefined
      }
      const command = readString('command')
      const args = readArgs()
      const url = readString('url')
      return {
        transport,
        ...(command === undefined ? {} : { command }),
        ...(args === undefined ? {} : { args }),
        ...(url === undefined ? {} : { url })
      }
    }
  }
  return undefined
}

/** Markers are metadata only: a marker comment without a real mapping is not installed. */
export function hasJimotableDshPatch(text: string): boolean {
  const { seq } = parseDshDocument(text)
  return seq !== null && seq.items.some((item) => jimotableChildren(item).length > 0)
}

export function removeJimotableDshPatch(text: string): string {
  const headerComments = extractHeaderComments(text)
  const { doc, seq } = parseDshDocument(text)
  if (seq === null) {
    // Without a sequence there is no JimoTable entry; leave the bytes untouched
    // instead of rewriting comments through the serializer.
    return text
  }
  let removed = false
  for (const item of seq.items.slice()) {
    const children = jimotableChildren(item)
    if (children.length === 0) {
      continue
    }
    const insert = insertSequenceOf(item)
    if (!insert) {
      continue
    }
    insert.items = insert.items.filter((child) => !children.includes(child as YAMLMap))
    // Only the `- insert:` item emptied by this edit is removed; siblings stay intact.
    if (insert.items.length === 0) {
      const index = seq.items.indexOf(item)
      if (index >= 0) {
        seq.items.splice(index, 1)
      }
    }
    removed = true
  }
  if (!removed && !hasMarkerComments(doc)) {
    // No entry and no stale marker comments: a round trip would only risk
    // reformatting scalar data such as a final `|+` block.
    return text
  }
  stripMarkerComments(doc)
  const result = normalizeOutput(doc.toString(), headerComments)
  assertValidDshSequence(result)
  return result
}

export function upsertJimotableDshPatch(text: string, source: DshPatchSource): string {
  const cleaned = removeJimotableDshPatch(text)
  const { doc, seq } = parseDshDocument(cleaned)
  const target =
    seq ??
    (() => {
      const created = doc.createNode([]) as YAMLSeq
      doc.contents = created
      return created
    })()
  target.flow = false
  const item = doc.createNode(buildPatchValue(source)) as YAMLMap
  item.commentBefore = ` ${START_MARKER.replace(/^#\s*/, '')}`
  target.items.push(item)
  const serialized = doc.toString()
  const result = `${appendEndMarker(serialized)}\n`
  assertValidDshSequence(result)
  return result
}
