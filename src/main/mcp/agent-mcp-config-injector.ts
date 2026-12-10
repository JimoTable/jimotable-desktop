import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { JimoError } from '@shared/errors/jimo-error'
import {
  MCP_CLIENT_AGENTS,
  type DetectedMcpClientStatus,
  type McpClientAgentId,
  type McpClientConfigInspection,
  type McpTransportMode
} from '@shared/runtime-config/access-config-types'
import { getMcpClientCatalogEntry } from '@shared/runtime-config/mcp-client-catalog'
import { assertValidCodexToml, decodeTomlBasicString } from './codex-toml-config'
import {
  detectJimotableDshTransport,
  hasJimotableDshPatch,
  readJimotableDshConfig,
  removeJimotableDshPatch,
  upsertJimotableDshPatch
} from './dsh-yaml-patch-editor'
import {
  detectJson5Transport,
  readJson5Entry,
  removeJson5Entry,
  upsertJson5Entry
} from './json5-config-editor'

export interface McpServerCommand {
  command: string
  args: string[]
}

export interface AgentMcpConfigInjectorOptions {
  homeDir?: string
  cwd?: string
  platform?: NodeJS.Platform
  configMap?: Partial<Record<McpClientAgentId, string>>
  serverCommand?: McpServerCommand
  env?: Readonly<Record<string, string | undefined>>
  httpUrl?: string
  writeHooks?: AgentMcpConfigWriteHooks
}

/** Test seam that replaces the final rename so multi-target commit failures are reproducible. */
export interface AgentMcpConfigWriteHooks {
  renameFile?: (from: string, to: string) => void
}

interface AgentPathContext {
  homeDir: string
  cwd: string
  platform: NodeJS.Platform
  env: Readonly<Record<string, string | undefined>>
}

type AgentConfigFormat = 'json' | 'json5' | 'toml' | 'dsh-yaml'

interface AgentConfigSpec {
  format: AgentConfigFormat
  defaultRelativePath: string
  detectRelativeDirs: readonly string[]
  jsonPath?: readonly string[]
  resolvePath?: (context: AgentPathContext) => string
}

function resolveConfiguredPath(
  rawPath: string,
  context: Pick<AgentPathContext, 'homeDir' | 'cwd'>
): string {
  const trimmed = rawPath.trim()
  const expanded =
    trimmed === '~'
      ? context.homeDir
      : trimmed.startsWith('~/') || trimmed.startsWith('~\\')
        ? resolve(context.homeDir, trimmed.slice(2))
        : trimmed
  return isAbsolute(expanded) ? expanded : resolve(context.cwd, expanded)
}

function resolveKimiConfigPath(context: AgentPathContext): string {
  const envHome = context.env.KIMI_CODE_HOME?.trim()
  if (envHome) {
    return join(resolveConfiguredPath(envHome, context), 'mcp.json')
  }
  const modernDir = join(context.homeDir, '.kimi-code')
  const modernPath = join(modernDir, 'mcp.json')
  if (isFile(modernPath) || isDirectoryPath(modernDir)) {
    return modernPath
  }
  const legacyDir = join(context.homeDir, '.kimi')
  const legacyPath = join(legacyDir, 'mcp.json')
  if (isFile(legacyPath) || isDirectoryPath(legacyDir)) {
    return legacyPath
  }
  return modernPath
}

function resolveDshConfigPath(context: AgentPathContext): string {
  const envHome = context.env.DSH_HOME?.trim()
  if (envHome) {
    return join(resolveConfiguredPath(envHome, context), 'cordis.patch.yml')
  }
  return join(context.homeDir, '.dsh', 'cordis.patch.yml')
}

function resolveOpenclawConfigPath(context: AgentPathContext): string {
  const envPath = context.env.OPENCLAW_CONFIG_PATH?.trim()
  if (envPath) {
    return resolveConfiguredPath(envPath, context)
  }
  const stateDir = context.env.OPENCLAW_STATE_DIR?.trim()
  if (stateDir) {
    return join(resolveConfiguredPath(stateDir, context), 'openclaw.json')
  }
  return join(context.homeDir, '.openclaw', 'openclaw.json')
}

function platformUserConfigBase(context: AgentPathContext): string {
  if (context.platform === 'darwin') {
    return join(context.homeDir, 'Library', 'Application Support')
  }
  if (context.platform === 'win32') {
    const appData = context.env.APPDATA?.trim()
    if (appData) {
      return isAbsolute(appData) ? appData : resolve(context.cwd, appData)
    }
    return join(context.homeDir, 'AppData', 'Roaming')
  }
  const xdgConfigHome = context.env.XDG_CONFIG_HOME?.trim()
  if (xdgConfigHome) {
    return resolveConfiguredPath(xdgConfigHome, context)
  }
  return join(context.homeDir, '.config')
}

function resolveTraeConfigPath(context: AgentPathContext): string {
  const base = platformUserConfigBase(context)
  const cnPath = join(base, 'Trae CN', 'User', 'mcp.json')
  const defaultPath = join(base, 'Trae', 'User', 'mcp.json')
  if (isFile(cnPath)) {
    return cnPath
  }
  if (isFile(defaultPath)) {
    return defaultPath
  }
  // A CN install may not have written mcp.json yet; the existing user directory
  // still tells us which edition is installed.
  if (isDirectoryPath(dirname(cnPath))) {
    return cnPath
  }
  if (isDirectoryPath(dirname(defaultPath))) {
    return defaultPath
  }
  return defaultPath
}

function resolveAntigravityConfigPath(context: AgentPathContext): string {
  // Antigravity CLI (2.0) and Antigravity Desktop IDE keep separate global configs.
  const cliPath = join(context.homeDir, '.gemini', 'config', 'mcp_config.json')
  const desktopPath = join(context.homeDir, '.gemini', 'antigravity', 'mcp_config.json')
  if (isFile(cliPath)) {
    return cliPath
  }
  if (isFile(desktopPath)) {
    return desktopPath
  }
  if (isDirectoryPath(dirname(cliPath))) {
    return cliPath
  }
  if (isDirectoryPath(dirname(desktopPath))) {
    return desktopPath
  }
  return cliPath
}

function resolveCodebuddyConfigPath(context: AgentPathContext): string {
  const candidates = [
    join(context.homeDir, '.codebuddy', '.mcp.json'),
    join(context.homeDir, '.codebuddy', 'mcp.json'),
    join(context.homeDir, '.codebuddy.json')
  ]
  for (const candidate of candidates) {
    if (isFile(candidate)) {
      return candidate
    }
  }
  return candidates[0] as string
}

const AGENT_CONFIG_SPECS: Record<McpClientAgentId, AgentConfigSpec> = {
  'claude-code': {
    format: 'json',
    defaultRelativePath: '.claude.json',
    detectRelativeDirs: ['.claude'],
    jsonPath: ['mcpServers']
  },
  codex: {
    format: 'toml',
    defaultRelativePath: '.codex/config.toml',
    detectRelativeDirs: ['.codex']
  },
  cursor: {
    format: 'json',
    defaultRelativePath: '.cursor/mcp.json',
    detectRelativeDirs: ['.cursor'],
    jsonPath: ['mcpServers']
  },
  opencode: {
    format: 'json',
    defaultRelativePath: '.config/opencode/opencode.json',
    detectRelativeDirs: ['.config/opencode'],
    jsonPath: ['mcp']
  },
  antigravity: {
    format: 'json',
    defaultRelativePath: '.gemini/config/mcp_config.json',
    detectRelativeDirs: ['.gemini/config', '.gemini/antigravity', '.gemini/antigravity-cli'],
    jsonPath: ['mcpServers'],
    resolvePath: resolveAntigravityConfigPath
  },
  'qwen-code': {
    format: 'json',
    defaultRelativePath: '.qwen/settings.json',
    detectRelativeDirs: ['.qwen'],
    jsonPath: ['mcpServers']
  },
  'kimi-code': {
    format: 'json',
    defaultRelativePath: '.kimi-code/mcp.json',
    detectRelativeDirs: ['.kimi-code', '.kimi'],
    jsonPath: ['mcpServers'],
    resolvePath: resolveKimiConfigPath
  },
  dsh: {
    format: 'dsh-yaml',
    defaultRelativePath: '.dsh/cordis.patch.yml',
    detectRelativeDirs: ['.dsh'],
    resolvePath: resolveDshConfigPath
  },
  trae: {
    format: 'json',
    defaultRelativePath: '.trae/mcp.json',
    detectRelativeDirs: ['.trae'],
    jsonPath: ['mcpServers'],
    resolvePath: resolveTraeConfigPath
  },
  qoder: {
    format: 'json',
    defaultRelativePath: '.qoder/settings.json',
    detectRelativeDirs: ['.qoder'],
    jsonPath: ['mcpServers']
  },
  codebuddy: {
    format: 'json5',
    defaultRelativePath: '.codebuddy/.mcp.json',
    detectRelativeDirs: ['.codebuddy'],
    jsonPath: ['mcpServers'],
    resolvePath: resolveCodebuddyConfigPath
  },
  iflow: {
    format: 'json',
    defaultRelativePath: '.iflow/settings.json',
    detectRelativeDirs: ['.iflow'],
    jsonPath: ['mcpServers']
  },
  openclaw: {
    format: 'json5',
    defaultRelativePath: '.openclaw/openclaw.json',
    detectRelativeDirs: ['.openclaw'],
    jsonPath: ['mcp', 'servers'],
    resolvePath: resolveOpenclawConfigPath
  },
  workbuddy: {
    format: 'json5',
    defaultRelativePath: '.workbuddy/mcp.json',
    detectRelativeDirs: ['.workbuddy'],
    jsonPath: ['mcpServers']
  }
}

const JIMOTABLE_KEY = 'jimotable'
const TOML_ROOT_HEADER = '[mcp_servers.jimotable]'
const DEFAULT_MCP_HTTP_URL = 'http://127.0.0.1:18420/mcp'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function isDirectoryPath(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

interface ScannedTomlLine {
  line: string
  headerSegments: string[] | null
}

/** Parses a dotted TOML key into decoded segments, including quoted segments. */
function parseTomlKeySegments(content: string): string[] | null {
  const segments: string[] = []
  let current = ''
  let quotedRaw = ''
  let quote: '"' | "'" | null = null
  let escaped = false
  const pushSegment = (): boolean => {
    const segment = current.trim()
    if (segment.length === 0) {
      return false
    }
    segments.push(segment)
    current = ''
    return true
  }
  for (const character of content) {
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
      if (!pushSegment()) {
        return null
      }
      continue
    }
    current += character
  }
  if (quote !== null) {
    return null
  }
  if (!pushSegment()) {
    return null
  }
  return segments
}

/** Parses a TOML table header into key segments, including quoted segments. */
function parseTomlHeaderSegments(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('[')) {
    return null
  }
  const arrayHeader = trimmed.startsWith('[[')
  const openLength = arrayHeader ? 2 : 1
  const closeToken = arrayHeader ? ']]' : ']'
  const closeIndex = trimmed.lastIndexOf(closeToken)
  if (closeIndex < openLength) {
    return null
  }
  const tail = trimmed.slice(closeIndex + closeToken.length).trim()
  if (tail.length > 0 && !tail.startsWith('#')) {
    return null
  }
  return parseTomlKeySegments(trimmed.slice(openLength, closeIndex))
}

function findTomlAssignmentEquals(line: string): number {
  let quote: '"' | "'" | null = null
  let escaped = false
  for (let index = 0; index < line.length; index += 1) {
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

/** Decodes the final key segment of an assignment, so `"url" = ...` reads as `url`. */
function parseTomlAssignmentKey(line: string): string | undefined {
  const equalsIndex = findTomlAssignmentEquals(line)
  if (equalsIndex < 0) {
    return undefined
  }
  const segments = parseTomlKeySegments(line.slice(0, equalsIndex))
  return segments?.[segments.length - 1]
}

function scanTomlLines(text: string): ScannedTomlLine[] {
  const lines = text.split(/\r?\n/)
  const scanned: ScannedTomlLine[] = []
  let multiline: '"""' | "'''" | null = null
  for (const line of lines) {
    if (multiline !== null) {
      if (line.includes(multiline)) {
        multiline = null
      }
      scanned.push({ line, headerSegments: null })
      continue
    }
    if (/^\s*\[/.test(line)) {
      scanned.push({ line, headerSegments: parseTomlHeaderSegments(line) })
      continue
    }
    const tripleDouble = line.indexOf('"""')
    if (tripleDouble >= 0) {
      if (line.indexOf('"""', tripleDouble + 3) < 0) {
        multiline = '"""'
      }
    } else {
      const tripleSingle = line.indexOf("'''")
      if (tripleSingle >= 0 && line.indexOf("'''", tripleSingle + 3) < 0) {
        multiline = "'''"
      }
    }
    scanned.push({ line, headerSegments: null })
  }
  return scanned
}

function isJimotableHeader(segments: string[] | null): boolean {
  return segments?.[0] === 'mcp_servers' && segments[1] === 'jimotable'
}

function tomlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`
}

function formatTomlCommand(command: McpServerCommand): string {
  return [
    TOML_ROOT_HEADER,
    `command = ${tomlString(command.command)}`,
    `args = [${command.args.map(tomlString).join(', ')}]`
  ].join('\n')
}

function formatTomlHttp(httpUrl: string): string {
  return [TOML_ROOT_HEADER, `url = ${tomlString(httpUrl)}`].join('\n')
}

/** Reads the transport from a jimotable JSON entry without guessing beyond its own keys. */
function detectJsonEntryTransport(entry: unknown): McpTransportMode | undefined {
  if (!isRecord(entry)) {
    return undefined
  }
  if (typeof entry.url === 'string' || typeof entry.serverUrl === 'string') {
    return 'http'
  }
  if (typeof entry.command === 'string') {
    return 'stdio'
  }
  if (Array.isArray(entry.command) && entry.command.every((part) => typeof part === 'string')) {
    return 'stdio'
  }
  return undefined
}

/** Walks only the `[mcp_servers.jimotable]` section so unrelated TOML keys never affect detection. */
function detectJimotableTomlTransport(text: string): McpTransportMode | undefined {
  let insideSection = false
  for (const assignment of scanTomlAssignments(text)) {
    if (assignment.headerSegments) {
      insideSection = isJimotableHeader(assignment.headerSegments)
      continue
    }
    if (!insideSection) {
      continue
    }
    if (assignment.key === 'url') {
      return 'http'
    }
    if (assignment.key === 'command') {
      return 'stdio'
    }
  }
  return undefined
}

function removeJimotableTomlSection(text: string): string {
  const kept: string[] = []
  let skipping = false
  for (const { line, headerSegments } of scanTomlLines(text)) {
    if (headerSegments) {
      skipping = isJimotableHeader(headerSegments)
      if (skipping) {
        continue
      }
    }
    if (!skipping) {
      kept.push(line)
    }
  }
  return kept.join('\n').trimEnd()
}

function hasJimotableTomlSection(text: string): boolean {
  return scanTomlLines(text).some(({ headerSegments }) => isJimotableHeader(headerSegments))
}

interface ClientConfigDescriptor {
  transport: McpTransportMode
  httpUrl?: string
  stdioCommand?: string
  stdioArgs?: string[]
}

/** Read-only view of one client entry; returns null when JimoTable is not configured. */
function describeClientEntry(entry: unknown): ClientConfigDescriptor | null {
  if (!isRecord(entry)) {
    return null
  }
  if (typeof entry.url === 'string') {
    return { transport: 'http', httpUrl: entry.url }
  }
  if (typeof entry.serverUrl === 'string') {
    return { transport: 'http', httpUrl: entry.serverUrl }
  }
  if (typeof entry.command === 'string') {
    const args =
      Array.isArray(entry.args) && entry.args.every((part) => typeof part === 'string')
        ? (entry.args as string[])
        : []
    return { transport: 'stdio', stdioCommand: entry.command, stdioArgs: args }
  }
  if (Array.isArray(entry.command) && entry.command.every((part) => typeof part === 'string')) {
    const [command, ...args] = entry.command as string[]
    if (!command) {
      return null
    }
    return { transport: 'stdio', stdioCommand: command, stdioArgs: args }
  }
  return null
}

function readDataDirArgument(args: string[]): string | undefined {
  const separator = args.indexOf('--data-dir')
  if (separator >= 0 && args[separator + 1] !== undefined) {
    return args[separator + 1]
  }
  const inline = args.find((arg) => arg.startsWith('--data-dir='))
  return inline === undefined ? undefined : inline.slice('--data-dir='.length)
}

function applyDescriptor(
  inspection: McpClientConfigInspection,
  entry: ClientConfigDescriptor | null
): void {
  if (!entry) {
    return
  }
  inspection.transport = entry.transport
  if (entry.httpUrl !== undefined) {
    inspection.httpUrl = entry.httpUrl
  }
  if (entry.stdioCommand !== undefined) {
    inspection.stdioCommand = entry.stdioCommand
    inspection.stdioArgs = [...(entry.stdioArgs ?? [])]
    const dataDir = readDataDirArgument(inspection.stdioArgs)
    if (dataDir !== undefined) {
      inspection.dataDir = dataDir
    }
  }
}

function tomlSyntaxError(message: string): never {
  throw new JimoError('STORAGE_ERROR', `Codex TOML parse error: ${message}`)
}

/**
 * Advances past one TOML string literal (basic, literal or multiline) and returns the index just
 * after its closing delimiter. Rejects unterminated strings instead of guessing an empty value.
 */
function scanTomlStringEnd(text: string, start: number): number {
  if (text.startsWith('"""', start)) {
    let cursor = start + 3
    while (cursor < text.length) {
      const index = text.indexOf('"""', cursor)
      if (index < 0) {
        tomlSyntaxError('unterminated multiline basic string')
      }
      let backslashes = 0
      for (let probe = index - 1; probe >= start && text[probe] === '\\'; probe -= 1) {
        backslashes += 1
      }
      if (backslashes % 2 === 0) {
        return index + 3
      }
      cursor = index + 3
    }
    tomlSyntaxError('unterminated multiline basic string')
  }
  if (text.startsWith("'''", start)) {
    const close = text.indexOf("'''", start + 3)
    if (close < 0) {
      tomlSyntaxError('unterminated multiline literal string')
    }
    return close + 3
  }
  const quote = text[start]
  let cursor = start + 1
  while (cursor < text.length) {
    const character = text[cursor]
    if (quote === '"' && character === '\\') {
      cursor += 2
      continue
    }
    if (character === quote) {
      return cursor + 1
    }
    cursor += 1
  }
  tomlSyntaxError('unterminated string')
}

/**
 * Finds the end of one assignment value: a scalar ends at its line end, while arrays/inline tables
 * continue across lines until their brackets balance. `#` comments outside strings are skipped.
 */
function scanTomlValueEnd(text: string, start: number): number {
  let index = start
  let depth = 0
  let sawValue = false
  while (index < text.length) {
    const character = text[index]
    if (character === '\r') {
      index += 1
      continue
    }
    if (character === '\n') {
      if (depth === 0 && sawValue) {
        return index
      }
      index += 1
      continue
    }
    if (character === '#') {
      if (depth === 0 && sawValue) {
        return index
      }
      const lineEnd = text.indexOf('\n', index)
      if (lineEnd < 0) {
        break
      }
      index = lineEnd
      continue
    }
    if (character === '"' || character === "'") {
      index = scanTomlStringEnd(text, index)
      sawValue = true
      continue
    }
    if (character === '[' || character === '{') {
      depth += 1
      sawValue = true
      index += 1
      continue
    }
    if (character === ']' || character === '}') {
      depth -= 1
      if (depth < 0) {
        tomlSyntaxError('unexpected closing bracket')
      }
      index += 1
      continue
    }
    if (!(depth === 0 && (character === ' ' || character === '\t'))) {
      sawValue = true
    }
    index += 1
  }
  if (depth > 0) {
    tomlSyntaxError('unterminated array or inline table')
  }
  return text.length
}

interface ScannedTomlAssignment {
  headerSegments: string[] | null
  key: string | undefined
  rawValue: string
}

/**
 * Logical-line scanner: an assignment value may span several physical lines (multiline arrays,
 * inline tables, triple-quoted strings). Comments are ignored outside strings.
 */
function scanTomlAssignments(text: string): ScannedTomlAssignment[] {
  const assignments: ScannedTomlAssignment[] = []
  let cursor = 0
  let lineStart = true
  while (cursor < text.length) {
    const character = text[cursor]
    if (character === '\n') {
      cursor += 1
      lineStart = true
      continue
    }
    if (character === '\r') {
      cursor += 1
      continue
    }
    if (character === '#') {
      const lineEnd = text.indexOf('\n', cursor)
      cursor = lineEnd < 0 ? text.length : lineEnd
      continue
    }
    if (lineStart && (character === ' ' || character === '\t')) {
      cursor += 1
      continue
    }
    const lineEnd = text.indexOf('\n', cursor)
    const lineEndIndex = lineEnd < 0 ? text.length : lineEnd
    if (lineStart && character === '[') {
      const line = text.slice(cursor, lineEndIndex).replace(/\r$/, '')
      const headerSegments = parseTomlHeaderSegments(line)
      if (headerSegments === null) {
        tomlSyntaxError(`invalid table header: ${line.trim()}`)
      }
      assignments.push({ headerSegments, key: undefined, rawValue: '' })
      cursor = lineEndIndex
      lineStart = true
      continue
    }
    const line = text.slice(cursor, lineEndIndex).replace(/\r$/, '')
    const equalsIndex = findTomlAssignmentEquals(line)
    if (equalsIndex < 0) {
      tomlSyntaxError(`expected a "key = value" assignment: ${line.trim()}`)
    }
    const key = parseTomlAssignmentKey(line)
    const valueStart = cursor + equalsIndex + 1
    const valueEnd = scanTomlValueEnd(text, valueStart)
    assignments.push({
      headerSegments: null,
      key,
      rawValue: text.slice(valueStart, valueEnd).trim()
    })
    cursor = valueEnd
    lineStart = false
  }
  return assignments
}

interface ParsedTomlString {
  value: string
  next: number
}

function decodeTomlMultilineString(body: string, delimiter: '"""' | "'''"): string {
  let content = body
  if (content.startsWith('\r\n')) {
    content = content.slice(2)
  } else if (content.startsWith('\n')) {
    content = content.slice(1)
  }
  if (delimiter === "'''") {
    return content
  }
  // TOML line-ending backslashes trim the newline plus following whitespace.
  content = content.replace(/\\[ \t]*\r?\n[ \t\r\n]*/g, '')
  return decodeTomlBasicString(content)
}

function parseTomlStringAt(raw: string, start: number): ParsedTomlString {
  if (raw.startsWith('"""', start) || raw.startsWith("'''", start)) {
    const delimiter = raw.startsWith('"""', start) ? '"""' : "'''"
    const close = raw.indexOf(delimiter, start + 3)
    if (close < 0) {
      tomlSyntaxError('unterminated multiline string')
    }
    return {
      value: decodeTomlMultilineString(raw.slice(start + 3, close), delimiter),
      next: close + 3
    }
  }
  const quote = raw[start]
  if (quote === '"') {
    let cursor = start + 1
    let encoded = ''
    while (cursor < raw.length) {
      const character = raw[cursor]
      if (character === '\\') {
        encoded += character
        const next = raw[cursor + 1]
        if (next === undefined) {
          tomlSyntaxError('unterminated string escape')
        }
        encoded += next
        cursor += 2
        continue
      }
      if (character === '"') {
        return { value: decodeTomlBasicString(encoded), next: cursor + 1 }
      }
      encoded += character
      cursor += 1
    }
    tomlSyntaxError('unterminated string')
  }
  if (quote === "'") {
    const close = raw.indexOf("'", start + 1)
    if (close < 0) {
      tomlSyntaxError('unterminated literal string')
    }
    return { value: raw.slice(start + 1, close), next: close + 1 }
  }
  tomlSyntaxError('expected a string value')
}

/** Skips whitespace and comments inside an array literal (newlines allowed). */
function skipTomlValueTrivia(raw: string, start: number): number {
  let cursor = start
  while (cursor < raw.length) {
    const character = raw[cursor]
    if (character === '#') {
      const lineEnd = raw.indexOf('\n', cursor)
      cursor = lineEnd < 0 ? raw.length : lineEnd
      continue
    }
    if (
      character === '\n' ||
      character === '\r' ||
      character === ' ' ||
      character === '\t'
    ) {
      cursor += 1
      continue
    }
    break
  }
  return cursor
}

/** Reads `args`/array values as a flat list of strings, or throws a parse error. */
function readTomlStringArrayValue(raw: string): string[] {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('[')) {
    tomlSyntaxError('args must be an array of strings')
  }
  const values: string[] = []
  let cursor = 1
  cursor = skipTomlValueTrivia(trimmed, cursor)
  if (trimmed[cursor] === ']') {
    const tail = skipTomlValueTrivia(trimmed, cursor + 1)
    if (tail !== trimmed.length) {
      tomlSyntaxError('unexpected content after args array')
    }
    return values
  }
  for (;;) {
    cursor = skipTomlValueTrivia(trimmed, cursor)
    const parsed = parseTomlStringAt(trimmed, cursor)
    values.push(parsed.value)
    cursor = skipTomlValueTrivia(trimmed, parsed.next)
    if (trimmed[cursor] === ',') {
      cursor = skipTomlValueTrivia(trimmed, cursor + 1)
      if (trimmed[cursor] === ']') {
        cursor += 1
        break
      }
      continue
    }
    if (trimmed[cursor] === ']') {
      cursor += 1
      break
    }
    tomlSyntaxError('args must be an array of strings')
  }
  if (skipTomlValueTrivia(trimmed, cursor) !== trimmed.length) {
    tomlSyntaxError('unexpected content after args array')
  }
  return values
}

function readTomlStringValue(raw: string): string {
  const trimmed = raw.trim()
  const parsed = parseTomlStringAt(trimmed, 0)
  if (skipTomlValueTrivia(trimmed, parsed.next) !== trimmed.length) {
    tomlSyntaxError(`unsupported trailing TOML value content: ${trimmed.slice(parsed.next)}`)
  }
  return parsed.value
}

function readJimotableTomlEntry(text: string): ClientConfigDescriptor | null {
  if (!hasJimotableTomlSection(text)) {
    return null
  }
  let insideSection = false
  let httpUrl: string | undefined
  let stdioCommand: string | undefined
  let stdioArgs: string[] | undefined
  for (const assignment of scanTomlAssignments(text)) {
    if (assignment.headerSegments) {
      insideSection = isJimotableHeader(assignment.headerSegments)
      continue
    }
    if (!insideSection || assignment.key === undefined) {
      continue
    }
    if (assignment.key === 'url') {
      httpUrl = readTomlStringValue(assignment.rawValue)
    } else if (assignment.key === 'command') {
      stdioCommand = readTomlStringValue(assignment.rawValue)
    } else if (assignment.key === 'args') {
      stdioArgs = readTomlStringArrayValue(assignment.rawValue)
    }
  }
  if (httpUrl !== undefined) {
    return { transport: 'http', httpUrl }
  }
  if (stdioCommand !== undefined) {
    return {
      transport: 'stdio',
      stdioCommand,
      stdioArgs: stdioArgs ?? []
    }
  }
  return null
}

function hasNestedJsonEntry(
  root: Record<string, unknown>,
  jsonPath: readonly string[],
  entryKey: string
): boolean {
  let cursor: unknown = root
  for (const segment of jsonPath) {
    if (!isRecord(cursor)) {
      return false
    }
    cursor = cursor[segment]
  }
  return isRecord(cursor) && Object.prototype.hasOwnProperty.call(cursor, entryKey)
}

function setNestedJsonEntry(
  root: Record<string, unknown>,
  jsonPath: readonly string[],
  entryKey: string,
  entryValue: unknown,
  configPath: string
): Record<string, unknown> {
  const updatedRoot: Record<string, unknown> = { ...root }
  let cursor = updatedRoot
  for (let index = 0; index < jsonPath.length; index += 1) {
    const segment = jsonPath[index] as string
    const existing = cursor[segment]
    if (existing !== undefined && !isRecord(existing)) {
      const joinedPath = jsonPath.slice(0, index + 1).join('.')
      throw new JimoError(
        'STORAGE_ERROR',
        `Refusing to overwrite non-object ${joinedPath} in ${configPath}`
      )
    }
    const next: Record<string, unknown> = existing ? { ...existing } : {}
    cursor[segment] = next
    cursor = next
  }
  cursor[entryKey] = entryValue
  return updatedRoot
}

function readNestedJsonEntry(
  root: Record<string, unknown>,
  jsonPath: readonly string[],
  entryKey: string
): unknown {
  let cursor: unknown = root
  for (const segment of jsonPath) {
    if (!isRecord(cursor)) {
      return undefined
    }
    cursor = cursor[segment]
  }
  return isRecord(cursor) ? cursor[entryKey] : undefined
}

function removeNestedJsonEntry(
  root: Record<string, unknown>,
  jsonPath: readonly string[],
  entryKey: string
): Record<string, unknown> | null {
  let probe: unknown = root
  for (const segment of jsonPath) {
    if (!isRecord(probe)) {
      return null
    }
    probe = probe[segment]
  }
  if (!isRecord(probe) || !Object.prototype.hasOwnProperty.call(probe, entryKey)) {
    return null
  }
  const updatedRoot: Record<string, unknown> = { ...root }
  let cursor = updatedRoot
  for (const segment of jsonPath) {
    const next = { ...(cursor[segment] as Record<string, unknown>) }
    cursor[segment] = next
    cursor = next
  }
  delete cursor[entryKey]
  return updatedRoot
}

/** Detects, atomically injects and cleanly removes JimoTable MCP config entries. */
export class AgentMcpConfigInjector {
  private readonly homeDir: string
  private readonly cwd: string
  private readonly platform: NodeJS.Platform
  private readonly configMap: Partial<Record<McpClientAgentId, string>>
  private readonly serverCommand: McpServerCommand
  private readonly env: Readonly<Record<string, string | undefined>>
  private readonly httpUrl: string
  private readonly writeHooks: AgentMcpConfigWriteHooks

  constructor(options: AgentMcpConfigInjectorOptions = {}) {
    this.homeDir = options.homeDir ?? homedir()
    this.cwd = options.cwd ?? process.cwd()
    this.platform = options.platform ?? process.platform
    this.configMap = options.configMap ?? {}
    this.serverCommand = options.serverCommand ?? {
      command: process.execPath,
      args: []
    }
    // Keep custom homeDir test instances isolated from host environment overrides.
    this.env = options.env ?? (options.homeDir ? {} : process.env)
    this.httpUrl = options.httpUrl ?? DEFAULT_MCP_HTTP_URL
    this.writeHooks = options.writeHooks ?? {}
  }

  getConfigPath(agentId: McpClientAgentId): string {
    const override = this.configMap[agentId]
    if (override) {
      return isAbsolute(override) ? override : resolve(this.homeDir, override)
    }
    const spec = AGENT_CONFIG_SPECS[agentId]
    if (spec.resolvePath) {
      return spec.resolvePath(this.pathContext())
    }
    return join(this.homeDir, spec.defaultRelativePath)
  }

  detect(agentId: McpClientAgentId): DetectedMcpClientStatus {
    const spec = AGENT_CONFIG_SPECS[agentId]
    const configPath = this.getConfigPath(agentId)
    const configFileExists = isFile(configPath)
    const companionPath = this.companionConfigPath(agentId, configPath)
    let installed = false
    let installedTransport: McpTransportMode | undefined
    if (configFileExists) {
      try {
        const primary = this.readInstalledEntry(spec, configPath)
        if (companionPath) {
          // Both Antigravity hosts exist; only a matching pair is shown as installed,
          // so the UI offers one click to sync them instead of reporting a half state.
          const companion = this.readInstalledEntry(spec, companionPath)
          installed =
            primary.installed &&
            companion.installed &&
            primary.transport === companion.transport
          installedTransport = installed ? primary.transport : undefined
        } else {
          installed = primary.installed
          installedTransport = primary.transport
        }
      } catch {
        installed = false
        installedTransport = undefined
      }
    }
    const detected =
      configFileExists ||
      this.hasClientDirectory(agentId, configPath, spec.detectRelativeDirs)
    return {
      agentId,
      displayName: getMcpClientCatalogEntry(agentId).displayName,
      configPath,
      configFileExists,
      installed,
      detected,
      ...(installedTransport ? { installedTransport } : {})
    }
  }

  listStatuses(): DetectedMcpClientStatus[] {
    return MCP_CLIENT_AGENTS.map((agentId) => this.detect(agentId))
  }

  /** Read-only inspection of one client config; never writes or normalizes the file. */
  inspectClientConfig(agentId: McpClientAgentId): McpClientConfigInspection {
    const spec = AGENT_CONFIG_SPECS[agentId]
    const configPath = this.getConfigPath(agentId)
    const configFileExists = isFile(configPath)
    const inspection: McpClientConfigInspection = {
      agentId,
      displayName: getMcpClientCatalogEntry(agentId).displayName,
      configPath,
      configFileExists,
      transport: null
    }
    if (!configFileExists) {
      return inspection
    }
    try {
      const entry = this.describeClientConfig(spec, configPath)
      applyDescriptor(inspection, entry)
      const drift = this.antigravityCompanionDrift(agentId, configPath, entry)
      if (drift !== undefined) {
        inspection.companionDrift = drift
      }
    } catch (error) {
      inspection.parseError = error instanceof Error ? error.message : String(error)
    }
    return inspection
  }

  inspectAllClientConfigs(): McpClientConfigInspection[] {
    return MCP_CLIENT_AGENTS.map((agentId) => this.inspectClientConfig(agentId))
  }

  private describeClientConfig(
    spec: AgentConfigSpec,
    configPath: string
  ): ClientConfigDescriptor | null {
    const text = readOptionalText(configPath) ?? ''
    if (spec.format === 'toml') {
      assertValidCodexToml(text, configPath)
      return readJimotableTomlEntry(text)
    }
    if (spec.format === 'dsh-yaml') {
      const config = readJimotableDshConfig(text)
      return config
        ? {
            transport: config.transport,
            ...(config.url === undefined ? {} : { httpUrl: config.url }),
            ...(config.command === undefined ? {} : { stdioCommand: config.command }),
            ...(config.args === undefined ? {} : { stdioArgs: config.args })
          }
        : null
    }
    if (spec.format === 'json5') {
      const entry = readJson5Entry(text, spec.jsonPath ?? [], JIMOTABLE_KEY, configPath)
      return entry === undefined ? null : describeClientEntry(entry)
    }
    const root = this.parseJsonRoot(text, configPath)
    const entry = readNestedJsonEntry(root, spec.jsonPath ?? [], JIMOTABLE_KEY)
    return entry === undefined ? null : describeClientEntry(entry)
  }

  private antigravityCompanionDrift(
    agentId: McpClientAgentId,
    configPath: string,
    primary: ClientConfigDescriptor | null
  ): boolean | undefined {
    if (agentId !== 'antigravity' || this.configMap.antigravity) {
      return undefined
    }
    const companionPath = this.getAntigravityCompanionPath(configPath)
    if (!companionPath) {
      return undefined
    }
    try {
      const companion = this.describeClientConfig(AGENT_CONFIG_SPECS.antigravity, companionPath)
      return JSON.stringify(primary) !== JSON.stringify(companion)
    } catch {
      return true
    }
  }

  inject(
    agentId: McpClientAgentId,
    transport: McpTransportMode = 'stdio',
    httpUrlOverride?: string
  ): DetectedMcpClientStatus {
    const spec = AGENT_CONFIG_SPECS[agentId]
    const configPath = this.getConfigPath(agentId)
    const httpUrl = httpUrlOverride ?? this.httpUrl
    const entryValue = this.jsonEntryFor(agentId, transport, httpUrl)
    const companionPath = this.companionConfigPath(agentId, configPath)
    if (companionPath) {
      // Prepare both payloads before touching disk, so an invalid companion file
      // aborts the whole sync with neither file modified.
      const primaryWrite = this.prepareJsonWrite(spec, configPath, entryValue)
      const companionWrite = this.prepareJsonWrite(spec, companionPath, entryValue)
      writeConfigFilesAtomically([primaryWrite, companionWrite], this.writeHooks)
    } else if (spec.format === 'toml') {
      const existing = readOptionalText(configPath) ?? ''
      // Refuse to rewrite a file we cannot parse, preserving the original bytes untouched.
      assertValidCodexToml(existing, configPath)
      const cleaned = removeJimotableTomlSection(existing)
      const block =
        transport === 'http' ? formatTomlHttp(httpUrl) : formatTomlCommand(this.serverCommand)
      const rendered = `${cleaned.length > 0 ? `${cleaned}\n\n` : ''}${block}\n`
      assertValidCodexToml(rendered, configPath)
      writeConfigFilesAtomically([{ path: configPath, text: rendered }], this.writeHooks)
    } else if (spec.format === 'dsh-yaml') {
      const existing = readOptionalText(configPath) ?? ''
      writeConfigFilesAtomically(
        [
          {
            path: configPath,
            text: upsertJimotableDshPatch(existing, this.dshPatchSource(transport, httpUrl))
          }
        ],
        this.writeHooks
      )
    } else if (spec.format === 'json5') {
      const existing = readOptionalText(configPath) ?? ''
      const updated = upsertJson5Entry(
        existing,
        spec.jsonPath ?? [],
        JIMOTABLE_KEY,
        entryValue,
        configPath
      )
      writeConfigFilesAtomically(
        [{ path: configPath, text: updated.endsWith('\n') ? updated : `${updated}\n` }],
        this.writeHooks
      )
    } else {
      const plan = this.prepareJsonWrite(spec, configPath, entryValue)
      writeConfigFilesAtomically([plan], this.writeHooks)
    }
    return this.detect(agentId)
  }

  /** Maps client-specific transport shapes; every JSON client uses `{ url }` on http. */
  private jsonEntryFor(
    agentId: McpClientAgentId,
    transport: McpTransportMode,
    httpUrl: string
  ): Record<string, unknown> {
    if (transport === 'http') {
      if (agentId === 'opencode') {
        return { type: 'remote', url: httpUrl, enabled: true }
      }
      if (agentId === 'claude-code') {
        return { type: 'http', url: httpUrl }
      }
      return { url: httpUrl }
    }
    if (agentId === 'opencode') {
      return {
        type: 'local',
        command: [this.serverCommand.command, ...this.serverCommand.args],
        enabled: true
      }
    }
    return {
      command: this.serverCommand.command,
      args: [...this.serverCommand.args]
    }
  }

  private dshPatchSource(
    transport: McpTransportMode,
    httpUrl: string
  ): { transport: McpTransportMode; command: string; args: string[]; url: string } {
    return {
      transport,
      command: this.serverCommand.command,
      args: [...this.serverCommand.args],
      url: httpUrl
    }
  }

  remove(agentId: McpClientAgentId): DetectedMcpClientStatus {
    const spec = AGENT_CONFIG_SPECS[agentId]
    const configPath = this.getConfigPath(agentId)
    if (!isFile(configPath)) {
      return this.detect(agentId)
    }
    const companionPath = this.companionConfigPath(agentId, configPath)
    if (companionPath) {
      const writes: Array<{ path: string; text: string }> = []
      const primaryWrite = this.prepareJsonRemove(spec, configPath)
      const companionWrite = this.prepareJsonRemove(spec, companionPath)
      if (primaryWrite) {
        writes.push(primaryWrite)
      }
      if (companionWrite) {
        writes.push(companionWrite)
      }
      writeConfigFilesAtomically(writes, this.writeHooks)
    } else if (spec.format === 'toml') {
      const existing = readOptionalText(configPath) ?? ''
      assertValidCodexToml(existing, configPath)
      const cleaned = removeJimotableTomlSection(existing)
      const rendered = cleaned.length > 0 ? `${cleaned}\n` : ''
      assertValidCodexToml(rendered, configPath)
      writeConfigFilesAtomically([{ path: configPath, text: rendered }], this.writeHooks)
    } else if (spec.format === 'dsh-yaml') {
      const cleaned = removeJimotableDshPatch(readOptionalText(configPath) ?? '')
      writeConfigFilesAtomically([{ path: configPath, text: cleaned }], this.writeHooks)
    } else if (spec.format === 'json5') {
      const updated = removeJson5Entry(
        readOptionalText(configPath) ?? '',
        spec.jsonPath ?? [],
        JIMOTABLE_KEY,
        configPath
      )
      if (updated !== null) {
        writeConfigFilesAtomically(
          [{ path: configPath, text: updated.endsWith('\n') ? updated : `${updated}\n` }],
          this.writeHooks
        )
      }
    } else {
      const plan = this.prepareJsonRemove(spec, configPath)
      if (plan) {
        writeConfigFilesAtomically([plan], this.writeHooks)
      }
    }
    return this.detect(agentId)
  }

  /**
   * Returns the counterpart Antigravity global config only when both hosts have
   * already written their file, so a single install is never duplicated.
   */
  private getAntigravityCompanionPath(primaryPath: string): string | undefined {
    const cliPath = join(this.homeDir, '.gemini', 'config', 'mcp_config.json')
    const desktopPath = join(this.homeDir, '.gemini', 'antigravity', 'mcp_config.json')
    if (!isFile(cliPath) || !isFile(desktopPath)) {
      return undefined
    }
    const resolvedPrimary = resolve(primaryPath)
    if (resolvedPrimary === resolve(cliPath)) {
      return desktopPath
    }
    if (resolvedPrimary === resolve(desktopPath)) {
      return cliPath
    }
    return undefined
  }

  private companionConfigPath(
    agentId: McpClientAgentId,
    configPath: string
  ): string | undefined {
    // An explicit configMap override owns exactly one file and must never sync.
    if (agentId !== 'antigravity' || this.configMap.antigravity) {
      return undefined
    }
    return this.getAntigravityCompanionPath(configPath)
  }

  /** Reads one JSON-ish config and reports whether `jimotable` is present with which transport. */
  private readInstalledEntry(
    spec: AgentConfigSpec,
    configPath: string
  ): { installed: boolean; transport?: McpTransportMode } {
    const text = readOptionalText(configPath) ?? ''
    if (spec.format === 'toml') {
      // A structurally invalid file or a non-table `mcp_servers` assignment is never ours.
      assertValidCodexToml(text, configPath)
      const installed = hasJimotableTomlSection(text)
      return {
        installed,
        transport: installed ? detectJimotableTomlTransport(text) : undefined
      }
    }
    if (spec.format === 'dsh-yaml') {
      const installed = hasJimotableDshPatch(text)
      return {
        installed,
        transport: installed ? detectJimotableDshTransport(text) : undefined
      }
    }
    if (spec.format === 'json5') {
      const entry = readJson5Entry(text, spec.jsonPath ?? [], JIMOTABLE_KEY, configPath)
      const installed = entry !== undefined
      return {
        installed,
        transport: installed ? detectJson5Transport(entry) : undefined
      }
    }
    const root = this.parseJsonRoot(text, configPath)
    const installed = hasNestedJsonEntry(root, spec.jsonPath ?? [], JIMOTABLE_KEY)
    return {
      installed,
      transport: installed
        ? detectJsonEntryTransport(readNestedJsonEntry(root, spec.jsonPath ?? [], JIMOTABLE_KEY))
        : undefined
    }
  }

  private prepareJsonWrite(
    spec: AgentConfigSpec,
    configPath: string,
    entryValue: Record<string, unknown>
  ): { path: string; text: string } {
    const root = this.parseJsonRoot(readOptionalText(configPath) ?? '', configPath)
    const updated = setNestedJsonEntry(
      root,
      spec.jsonPath ?? [],
      JIMOTABLE_KEY,
      entryValue,
      configPath
    )
    return { path: configPath, text: `${JSON.stringify(updated, null, 2)}\n` }
  }

  private prepareJsonRemove(
    spec: AgentConfigSpec,
    configPath: string
  ): { path: string; text: string } | null {
    const root = this.parseJsonRoot(readOptionalText(configPath) ?? '', configPath)
    const updated = removeNestedJsonEntry(root, spec.jsonPath ?? [], JIMOTABLE_KEY)
    return updated ? { path: configPath, text: `${JSON.stringify(updated, null, 2)}\n` } : null
  }

  private pathContext(): AgentPathContext {
    return {
      homeDir: this.homeDir,
      cwd: this.cwd,
      platform: this.platform,
      env: this.env
    }
  }

  private hasClientDirectory(
    agentId: McpClientAgentId,
    configPath: string,
    detectRelativeDirs: readonly string[]
  ): boolean {
    if (this.configMap[agentId]) {
      return false
    }
    const configDir = dirname(configPath)
    if (resolve(configDir) !== resolve(this.homeDir) && isDirectoryPath(configDir)) {
      return true
    }
    return detectRelativeDirs.some((relativeDir) =>
      isDirectoryPath(join(this.homeDir, relativeDir))
    )
  }

  private parseJsonRoot(text: string, configPath: string): Record<string, unknown> {
    if (text.trim().length === 0) {
      return {}
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new JimoError('STORAGE_ERROR', `Existing config is not valid JSON: ${configPath}`)
    }
    if (!isRecord(parsed)) {
      throw new JimoError('STORAGE_ERROR', `Existing config must be a JSON object: ${configPath}`)
    }
    return { ...parsed }
  }
}

function readOptionalText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    if (!isFile(path)) {
      return null
    }
    throw new JimoError('STORAGE_ERROR', `Failed to read config file: ${path}`)
  }
}

type ConfigFileSnapshot =
  | { exists: false; mode: number }
  | { exists: true; bytes: Buffer; mode: number }

/** Captures the bytes and mode needed to restore a target after a partial commit. */
function snapshotConfigFile(logicalPath: string, targetPath: string): ConfigFileSnapshot {
  let stats
  try {
    stats = lstatSync(targetPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { exists: false, mode: 0o600 }
    }
    throw toStorageError(error, `Failed to inspect config file: ${logicalPath}`)
  }
  if (!stats.isFile()) {
    throw new JimoError('STORAGE_ERROR', `Config path is not a regular file: ${logicalPath}`)
  }
  try {
    return { exists: true, bytes: readFileSync(targetPath), mode: stats.mode & 0o777 }
  } catch (error) {
    throw toStorageError(error, `Failed to read config file: ${logicalPath}`)
  }
}

const MAX_SYMLINK_HOPS = 40
const MAX_COMPONENT_STEPS = 4096

function splitPathComponents(path: string): { root: string; components: string[] } {
  const { root } = parse(path)
  return {
    root,
    components: path
      .slice(root.length)
      .split(sep)
      .filter((component) => component.length > 0 && component !== '.')
  }
}

/**
 * Walks a symlink chain without requiring the final target to exist, so
 * `config.json -> shared.json -> absent.json` writes through both links.
 *
 * Components are applied one at a time instead of through `resolve()`, because
 * `alias/../shared.json` must apply `..` to the physical `alias` directory
 * (`store/nested/..` -> `store`) rather than collapsing `alias/..` lexically.
 */
function resolveWritableTarget(path: string): string {
  const absolutePath = isAbsolute(path) ? path : resolve(path)
  try {
    // A fully existing target resolves natively in one step, including
    // symlinked ancestors and symlink targets that traverse `..`.
    return realpathSync.native(absolutePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw toStorageError(error, `Failed to inspect config file: ${path}`)
    }
  }
  const { root, components } = splitPathComponents(absolutePath)
  let physical = root
  let pending = components
  let missing = false
  let hops = 0
  const visited = new Set<string>()
  for (let step = 0; step < MAX_COMPONENT_STEPS; step += 1) {
    const component = pending.shift()
    if (component === undefined) {
      return physical
    }
    if (component === '..') {
      if (missing) {
        // `..` above a component that does not exist has no physical meaning;
        // resolving it lexically could write to an unrelated file.
        throw new JimoError(
          'STORAGE_ERROR',
          `Cannot resolve config symlink target safely: ${path}`
        )
      }
      physical = dirname(physical)
      continue
    }
    const candidate = join(physical, component)
    if (missing) {
      // Once a component is absent, everything below it is absent too.
      physical = candidate
      continue
    }
    let stats
    try {
      stats = lstatSync(candidate)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        missing = true
        physical = candidate
        continue
      }
      throw toStorageError(error, `Failed to inspect config file: ${path}`)
    }
    if (!stats.isSymbolicLink()) {
      physical = candidate
      continue
    }
    if (visited.has(candidate)) {
      throw new JimoError('STORAGE_ERROR', `Circular symlink chain for config file: ${path}`)
    }
    visited.add(candidate)
    hops += 1
    if (hops > MAX_SYMLINK_HOPS) {
      throw new JimoError('STORAGE_ERROR', `Too many symlink hops for config file: ${path}`)
    }
    let linkTarget: string
    try {
      linkTarget = readlinkSync(candidate)
    } catch (error) {
      throw toStorageError(error, `Failed to read config symlink: ${path}`)
    }
    const target = splitPathComponents(linkTarget)
    if (isAbsolute(linkTarget)) {
      physical = target.root
    }
    // A relative target is relative to the physically resolved parent, which
    // is `physical` because only non-symlink components advanced it.
    pending = [...target.components, ...pending]
  }
  throw new JimoError('STORAGE_ERROR', `Too many symlink hops for config file: ${path}`)
}

function toStorageError(error: unknown, message: string): JimoError {
  if (error instanceof JimoError) {
    return error
  }
  const detail = error instanceof Error ? error.message : String(error)
  return new JimoError('STORAGE_ERROR', `${message}: ${detail}`)
}

interface PreparedConfigWrite {
  path: string
  text: string
}

interface StagedConfigWrite {
  logicalPath: string
  targetPath: string
  text: string
  original: ConfigFileSnapshot
  temporaryPath: string | null
}

/**
 * Writes one or more config files as a unit.
 *
 * Logical paths are resolved to physical targets first and deduplicated, so two
 * aliases of the same file (for example an Antigravity symlink) are written once.
 * Every target is snapshotted and every temporary file is staged before the first
 * rename; a later commit failure restores committed targets byte-for-byte.
 */
function writeConfigFilesAtomically(
  writes: readonly PreparedConfigWrite[],
  hooks: AgentMcpConfigWriteHooks
): void {
  if (writes.length === 0) {
    return
  }
  const renameFile = hooks.renameFile ?? renameSync
  const staged: StagedConfigWrite[] = []
  const committed: StagedConfigWrite[] = []
  try {
    const byTarget = new Map<string, StagedConfigWrite>()
    for (const write of writes) {
      let targetPath: string
      try {
        targetPath = resolveWritableTarget(write.path)
      } catch (error) {
        throw toStorageError(error, `Failed to inspect config file: ${write.path}`)
      }
      if (byTarget.has(targetPath)) {
        continue
      }
      const entry: StagedConfigWrite = {
        logicalPath: write.path,
        targetPath,
        text: write.text,
        original: snapshotConfigFile(write.path, targetPath),
        temporaryPath: null
      }
      byTarget.set(targetPath, entry)
      staged.push(entry)
    }
    for (const entry of staged) {
      const temporaryPath = `${entry.targetPath}.tmp-${randomUUID()}`
      entry.temporaryPath = temporaryPath
      try {
        mkdirSync(dirname(entry.targetPath), { recursive: true })
        writeFileSync(temporaryPath, entry.text, {
          encoding: 'utf8',
          mode: entry.original.mode
        })
        chmodSync(temporaryPath, entry.original.mode)
      } catch (error) {
        throw toStorageError(error, `Failed to write config file: ${entry.logicalPath}`)
      }
    }
    for (const entry of staged) {
      const temporaryPath = entry.temporaryPath as string
      try {
        renameFile(temporaryPath, entry.targetPath)
      } catch (error) {
        throw toStorageError(error, `Failed to write config file: ${entry.logicalPath}`)
      }
      entry.temporaryPath = null
      committed.push(entry)
    }
  } catch (error) {
    for (const entry of staged) {
      if (entry.temporaryPath === null) {
        continue
      }
      try {
        rmSync(entry.temporaryPath, { force: true })
      } catch {
        // Cleanup must never mask the original write failure.
      }
      entry.temporaryPath = null
    }
    const rollbackFailures: string[] = []
    for (const entry of [...committed].reverse()) {
      try {
        restoreConfigFile(entry, renameFile)
      } catch (rollbackError) {
        rollbackFailures.push(
          rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
        )
      }
    }
    if (rollbackFailures.length > 0) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new JimoError(
        'STORAGE_ERROR',
        `${detail}; rollback also failed: ${rollbackFailures.join('; ')}`
      )
    }
    throw toStorageError(error, 'Failed to write config file')
  }
}

function restoreConfigFile(
  entry: StagedConfigWrite,
  renameFile: (from: string, to: string) => void
): void {
  const { original, targetPath } = entry
  if (!original.exists) {
    // The target did not exist before this commit, so restoring absence is enough.
    rmSync(targetPath, { force: true })
    return
  }
  const restorePath = `${targetPath}.tmp-rollback-${randomUUID()}`
  try {
    writeFileSync(restorePath, original.bytes, { mode: original.mode })
    chmodSync(restorePath, original.mode)
    renameFile(restorePath, targetPath)
  } catch (error) {
    try {
      rmSync(restorePath, { force: true })
    } catch {
      // Keep the rollback error as the reported cause.
    }
    throw toStorageError(error, `Failed to restore config file: ${entry.logicalPath}`)
  }
}
