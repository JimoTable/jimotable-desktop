import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { JimoError } from '@shared/errors/jimo-error'
import {
  MCP_CLIENT_AGENTS,
  type DetectedMcpClientStatus,
  type McpClientAgentId
} from '@shared/runtime-config/access-config-types'

export interface McpServerCommand {
  command: string
  args: string[]
}

export interface AgentMcpConfigInjectorOptions {
  homeDir?: string
  configMap?: Partial<Record<McpClientAgentId, string>>
  serverCommand?: McpServerCommand
}

const DISPLAY_NAMES: Record<McpClientAgentId, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  antigravity: 'Antigravity'
}

const DEFAULT_PATHS: Record<McpClientAgentId, string> = {
  'claude-code': '.claude.json',
  codex: '.codex/config.toml',
  cursor: '.cursor/mcp.json',
  opencode: '.config/opencode/opencode.json',
  antigravity: '.gemini/config/mcp_config.json'
}

const JSON_PARENT_KEYS: Partial<Record<McpClientAgentId, string>> = {
  'claude-code': 'mcpServers',
  cursor: 'mcpServers',
  opencode: 'mcp',
  antigravity: 'mcpServers'
}

const JIMOTABLE_KEY = 'jimotable'
const TOML_ROOT_HEADER = '[mcp_servers.jimotable]'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface ScannedTomlLine {
  line: string
  headerSegments: string[] | null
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
  const content = trimmed.slice(openLength, closeIndex)
  const segments: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let escaped = false
  for (const character of content) {
    if (quote) {
      if (quote === '"' && character === '\\' && !escaped) {
        escaped = true
        continue
      }
      if (character === quote && !escaped) {
        quote = null
        continue
      }
      current += character
      escaped = false
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      continue
    }
    if (character === '.') {
      const segment = current.trim()
      if (segment.length === 0) {
        return null
      }
      segments.push(segment)
      current = ''
      continue
    }
    current += character
  }
  if (quote !== null) {
    return null
  }
  const finalSegment = current.trim()
  if (finalSegment.length === 0) {
    return null
  }
  segments.push(finalSegment)
  return segments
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

/** Detects, atomically injects and cleanly removes JimoTable MCP config entries. */
export class AgentMcpConfigInjector {
  private readonly homeDir: string
  private readonly configMap: Partial<Record<McpClientAgentId, string>>
  private readonly serverCommand: McpServerCommand

  constructor(options: AgentMcpConfigInjectorOptions = {}) {
    this.homeDir = options.homeDir ?? homedir()
    this.configMap = options.configMap ?? {}
    this.serverCommand = options.serverCommand ?? {
      command: process.execPath,
      args: []
    }
  }

  getConfigPath(agentId: McpClientAgentId): string {
    const override = this.configMap[agentId]
    if (override) {
      return isAbsolute(override) ? override : resolve(this.homeDir, override)
    }
    return join(this.homeDir, DEFAULT_PATHS[agentId])
  }

  detect(agentId: McpClientAgentId): DetectedMcpClientStatus {
    const configPath = this.getConfigPath(agentId)
    const configFileExists = existsSync(configPath)
    let installed = false
    if (configFileExists) {
      try {
        installed = agentId === 'codex'
          ? hasJimotableTomlSection(readFileSync(configPath, 'utf8'))
          : this.hasJsonEntry(configPath, agentId)
      } catch {
        installed = false
      }
    }
    return {
      agentId,
      displayName: DISPLAY_NAMES[agentId],
      configPath,
      configFileExists,
      installed
    }
  }

  listStatuses(): DetectedMcpClientStatus[] {
    return MCP_CLIENT_AGENTS.map((agentId) => this.detect(agentId))
  }

  inject(agentId: McpClientAgentId): DetectedMcpClientStatus {
    const configPath = this.getConfigPath(agentId)
    if (agentId === 'codex') {
      const existing = readOptionalText(configPath) ?? ''
      const cleaned = removeJimotableTomlSection(existing)
      const block = formatTomlCommand(this.serverCommand)
      writeTextAtomically(
        configPath,
        `${cleaned.length > 0 ? `${cleaned}\n\n` : ''}${block}\n`
      )
    } else {
      const root = this.readJsonRoot(configPath)
      const parentKey = JSON_PARENT_KEYS[agentId]
      if (!parentKey) {
        throw new JimoError('INVALID_PAYLOAD', `Unsupported MCP client: ${agentId}`)
      }
      const existingParent = root[parentKey]
      if (existingParent !== undefined && !isRecord(existingParent)) {
        throw new JimoError(
          'STORAGE_ERROR',
          `Refusing to overwrite non-object ${parentKey} in ${configPath}`
        )
      }
      const parent = { ...(existingParent as Record<string, unknown> | undefined) }
      parent[JIMOTABLE_KEY] = {
        command: this.serverCommand.command,
        args: [...this.serverCommand.args]
      }
      root[parentKey] = parent
      writeTextAtomically(configPath, `${JSON.stringify(root, null, 2)}\n`)
    }
    return this.detect(agentId)
  }

  remove(agentId: McpClientAgentId): DetectedMcpClientStatus {
    const configPath = this.getConfigPath(agentId)
    if (!existsSync(configPath)) {
      return this.detect(agentId)
    }
    if (agentId === 'codex') {
      const cleaned = removeJimotableTomlSection(readFileSync(configPath, 'utf8'))
      writeTextAtomically(configPath, cleaned.length > 0 ? `${cleaned}\n` : '')
    } else {
      const root = this.readJsonRoot(configPath)
      const parentKey = JSON_PARENT_KEYS[agentId]
      if (parentKey && isRecord(root[parentKey])) {
        const parent = { ...(root[parentKey] as Record<string, unknown>) }
        delete parent[JIMOTABLE_KEY]
        root[parentKey] = parent
        writeTextAtomically(configPath, `${JSON.stringify(root, null, 2)}\n`)
      }
    }
    return this.detect(agentId)
  }

  private hasJsonEntry(configPath: string, agentId: McpClientAgentId): boolean {
    const root = this.readJsonRoot(configPath)
    const parentKey = JSON_PARENT_KEYS[agentId]
    if (!parentKey) {
      return false
    }
    const parent = root[parentKey]
    return isRecord(parent) && Object.prototype.hasOwnProperty.call(parent, JIMOTABLE_KEY)
  }

  private readJsonRoot(configPath: string): Record<string, unknown> {
    const text = readOptionalText(configPath)
    if (text === null || text.trim().length === 0) {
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
    if (!existsSync(path)) {
      return null
    }
    throw new JimoError('STORAGE_ERROR', `Failed to read config file: ${path}`)
  }
}

function existingFileMode(path: string): number {
  try {
    return statSync(path).mode & 0o777
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 0o600
    }
    throw error
  }
}

function writeTextAtomically(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const mode = existingFileMode(path)
  const temporaryPath = `${path}.tmp-${randomUUID()}`
  writeFileSync(temporaryPath, text, { encoding: 'utf8', mode })
  chmodSync(temporaryPath, mode)
  renameSync(temporaryPath, path)
}

