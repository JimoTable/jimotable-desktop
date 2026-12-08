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
  type McpClientAgentId
} from '@shared/runtime-config/access-config-types'
import { getMcpClientCatalogEntry } from '@shared/runtime-config/mcp-client-catalog'
import {
  hasJimotableDshPatch,
  removeJimotableDshPatch,
  upsertJimotableDshPatch
} from './dsh-yaml-patch-editor'
import { hasJson5Entry, removeJson5Entry, upsertJson5Entry } from './json5-config-editor'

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
    detectRelativeDirs: ['.gemini/config', '.gemini/antigravity-cli'],
    jsonPath: ['mcpServers']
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
    let installed = false
    if (configFileExists) {
      try {
        const text = readOptionalText(configPath) ?? ''
        if (spec.format === 'toml') {
          installed = hasJimotableTomlSection(text)
        } else if (spec.format === 'dsh-yaml') {
          installed = hasJimotableDshPatch(text)
        } else if (spec.format === 'json5') {
          installed = hasJson5Entry(text, spec.jsonPath ?? [], JIMOTABLE_KEY, configPath)
        } else {
          installed = hasNestedJsonEntry(
            this.parseJsonRoot(text, configPath),
            spec.jsonPath ?? [],
            JIMOTABLE_KEY
          )
        }
      } catch {
        installed = false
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
      detected
    }
  }

  listStatuses(): DetectedMcpClientStatus[] {
    return MCP_CLIENT_AGENTS.map((agentId) => this.detect(agentId))
  }

  inject(agentId: McpClientAgentId): DetectedMcpClientStatus {
    const spec = AGENT_CONFIG_SPECS[agentId]
    const configPath = this.getConfigPath(agentId)
    const entryValue = {
      command: this.serverCommand.command,
      args: [...this.serverCommand.args]
    }
    if (spec.format === 'toml') {
      const existing = readOptionalText(configPath) ?? ''
      const cleaned = removeJimotableTomlSection(existing)
      const block = formatTomlCommand(this.serverCommand)
      writeTextAtomically(
        configPath,
        `${cleaned.length > 0 ? `${cleaned}\n\n` : ''}${block}\n`
      )
    } else if (spec.format === 'dsh-yaml') {
      const existing = readOptionalText(configPath) ?? ''
      writeTextAtomically(configPath, upsertJimotableDshPatch(existing, this.serverCommand))
    } else if (spec.format === 'json5') {
      const existing = readOptionalText(configPath) ?? ''
      const updated = upsertJson5Entry(
        existing,
        spec.jsonPath ?? [],
        JIMOTABLE_KEY,
        entryValue,
        configPath
      )
      writeTextAtomically(configPath, updated.endsWith('\n') ? updated : `${updated}\n`)
    } else {
      const root = this.parseJsonRoot(readOptionalText(configPath) ?? '', configPath)
      const updated = setNestedJsonEntry(
        root,
        spec.jsonPath ?? [],
        JIMOTABLE_KEY,
        entryValue,
        configPath
      )
      writeTextAtomically(configPath, `${JSON.stringify(updated, null, 2)}\n`)
    }
    return this.detect(agentId)
  }

  remove(agentId: McpClientAgentId): DetectedMcpClientStatus {
    const spec = AGENT_CONFIG_SPECS[agentId]
    const configPath = this.getConfigPath(agentId)
    if (!isFile(configPath)) {
      return this.detect(agentId)
    }
    if (spec.format === 'toml') {
      const cleaned = removeJimotableTomlSection(readOptionalText(configPath) ?? '')
      writeTextAtomically(configPath, cleaned.length > 0 ? `${cleaned}\n` : '')
    } else if (spec.format === 'dsh-yaml') {
      const cleaned = removeJimotableDshPatch(readOptionalText(configPath) ?? '')
      writeTextAtomically(configPath, cleaned)
    } else if (spec.format === 'json5') {
      const updated = removeJson5Entry(
        readOptionalText(configPath) ?? '',
        spec.jsonPath ?? [],
        JIMOTABLE_KEY,
        configPath
      )
      if (updated !== null) {
        writeTextAtomically(configPath, updated.endsWith('\n') ? updated : `${updated}\n`)
      }
    } else {
      const root = this.parseJsonRoot(readOptionalText(configPath) ?? '', configPath)
      const updated = removeNestedJsonEntry(root, spec.jsonPath ?? [], JIMOTABLE_KEY)
      if (updated) {
        writeTextAtomically(configPath, `${JSON.stringify(updated, null, 2)}\n`)
      }
    }
    return this.detect(agentId)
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

function existingFileMode(path: string): number {
  try {
    return statSync(path).mode & 0o777
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 0o600
    }
    throw toStorageError(error, `Failed to inspect config file: ${path}`)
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

function writeTextAtomically(path: string, text: string): void {
  let targetPath: string
  try {
    targetPath = resolveWritableTarget(path)
  } catch (error) {
    throw toStorageError(error, `Failed to inspect config file: ${path}`)
  }
  const temporaryPath = `${targetPath}.tmp-${randomUUID()}`
  try {
    mkdirSync(dirname(targetPath), { recursive: true })
    const mode = existingFileMode(targetPath)
    writeFileSync(temporaryPath, text, { encoding: 'utf8', mode })
    chmodSync(temporaryPath, mode)
    renameSync(temporaryPath, targetPath)
  } catch (error) {
    try {
      rmSync(temporaryPath, { force: true })
    } catch {
      // Cleanup must never mask the original write failure.
    }
    throw toStorageError(error, `Failed to write config file: ${path}`)
  }
}
