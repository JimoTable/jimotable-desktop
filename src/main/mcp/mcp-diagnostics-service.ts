import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import type {
  LocalAccessConfig,
  McpClientConfigInspection,
  McpDiagnosticFixAction,
  McpDiagnosticItem,
  McpDiagnosticSeverity,
  McpDiagnosticsReport,
  McpHttpProbeResult,
  McpStdioProbeResult
} from '@shared/runtime-config/access-config-types'
import type { AgentMcpConfigInjector, McpServerCommand } from './agent-mcp-config-injector'

const DEFAULT_PROBE_TIMEOUT_MS = 2_500
const LOOPBACK_HOST = '127.0.0.1'
const EPHEMERAL_PREFIX = '/tmp/.mount_'
const MCP_SERVER_NAME = 'jimotable'

export interface McpDiagnosticsOptions {
  accessConfig: LocalAccessConfig
  httpListening: boolean
  livePort: number
  mcpStdioCommand: McpServerCommand
  ephemeralStdioPath: boolean
  userDataDir: string
  injector: AgentMcpConfigInjector
  fetchImpl?: typeof fetch
  probeTimeoutMs?: number
  platform?: NodeJS.Platform
  env?: Readonly<Record<string, string | undefined>>
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** POSIX spawn requires the execute bit; existence alone would misreport a file as runnable. */
function isExecutableFile(path: string, platform: NodeJS.Platform): boolean {
  if (!isFile(path)) {
    return false
  }
  if (platform === 'win32') {
    return true
  }
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Resolves a bare command against PATH, honoring Windows PATHEXT; absolute paths are checked directly. */
export function resolveStdioCommandPath(
  command: string,
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>
): string | undefined {
  if (command.trim().length === 0) {
    return undefined
  }
  if (isAbsolute(command)) {
    return isExecutableFile(command, platform) ? command : undefined
  }
  const pathValue = env.PATH ?? env.Path ?? env.path ?? ''
  const directories = pathValue.split(platform === 'win32' ? ';' : delimiter).filter(Boolean)
  const extensions =
    platform === 'win32'
      ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : ['']
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = join(directory, `${command}${extension}`)
      if (isExecutableFile(candidate, platform)) {
        return candidate
      }
    }
  }
  return undefined
}

function looksLikeScriptPath(entry: string): boolean {
  return isAbsolute(entry) || entry.includes('/') || entry.includes('\\')
}

function isEphemeralPath(entry: string | undefined): boolean {
  return entry !== undefined && resolve(entry).startsWith(EPHEMERAL_PREFIX)
}

function readDataDir(args: string[] | undefined): string | undefined {
  if (!args) {
    return undefined
  }
  const separator = args.indexOf('--data-dir')
  if (separator >= 0 && args[separator + 1] !== undefined) {
    return args[separator + 1]
  }
  const inline = args.find((arg) => arg.startsWith('--data-dir='))
  return inline === undefined ? undefined : inline.slice('--data-dir='.length)
}

function isDirectoryWritable(directory: string): boolean {
  try {
    if (!existsSync(directory) || !statSync(directory).isDirectory()) {
      return false
    }
    accessSync(directory, constants.W_OK)
    return true
  } catch {
    return false
  }
}

function overallSeverity(items: McpDiagnosticItem[]): McpDiagnosticSeverity {
  if (items.some((item) => item.severity === 'error')) {
    return 'error'
  }
  return items.some((item) => item.severity === 'warning') ? 'warning' : 'ok'
}

function unsupportedStdioFix(options: McpDiagnosticsOptions): McpDiagnosticFixAction {
  if (options.accessConfig.mcpHttpEnabled) {
    return options.ephemeralStdioPath ? 'reinject-http' : 'reinject-stdio'
  }
  return 'enable-http'
}

function parseRpcMessage(text: string): unknown {
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    return undefined
  }
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    // Streamable HTTP may answer as SSE; only `data:` lines carry the JSON-RPC frame.
  }
  const dataLines = trimmed
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => (line.startsWith('data: ') ? line.slice(6) : line.slice(5)))
  if (dataLines.length === 0) {
    return undefined
  }
  try {
    return JSON.parse(dataLines.join('\n')) as unknown
  } catch {
    return undefined
  }
}

function parseSseMessage(buffer: string): unknown {
  const frames = buffer.split(/\r?\n\r?\n/)
  for (const frame of frames) {
    const dataLines = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => (line.startsWith('data: ') ? line.slice(6) : line.slice(5)))
    if (dataLines.length === 0) {
      continue
    }
    try {
      return JSON.parse(dataLines.join('\n')) as unknown
    } catch {
      // The frame may still be incomplete; wait for more bytes.
    }
  }
  return undefined
}

/** Streamable HTTP may answer as SSE and keep the stream open, so stop at the first RPC frame. */
async function readProbePayload(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('text/event-stream')) {
    const body = response.body
    if (!body) {
      return undefined
    }
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        buffer += decoder.decode(value, { stream: true })
        const message = parseSseMessage(buffer)
        if (message !== undefined) {
          await reader.cancel().catch(() => {})
          return message
        }
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // Cancelled readers may already be released.
      }
    }
    return parseSseMessage(buffer)
  }
  return parseRpcMessage(await response.text())
}

function readServerName(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) {
    return undefined
  }
  const result = (payload as { result?: unknown }).result
  if (typeof result !== 'object' || result === null) {
    return undefined
  }
  const serverInfo = (result as { serverInfo?: unknown }).serverInfo
  if (typeof serverInfo !== 'object' || serverInfo === null) {
    return undefined
  }
  const name = (serverInfo as { name?: unknown }).name
  return typeof name === 'string' ? name : undefined
}

async function probeHttpEndpoint(
  options: McpDiagnosticsOptions,
  url: string,
  configuredPort: number
): Promise<McpHttpProbeResult> {
  const probe: McpHttpProbeResult = { attempted: true, ok: false, url }
  const timeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  const fetchImpl = options.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  const startedAt = Date.now()
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'jimotable-diagnostics', version: '1.0.0' }
        }
      }),
      // The strict loopback guarantee must never be widened by a redirect from a local listener.
      redirect: 'error',
      signal: controller.signal
    })
    const text = await readProbePayload(response)
    probe.latencyMs = Date.now() - startedAt
    probe.statusCode = response.status
    const serverName = readServerName(text)
    if (serverName !== undefined) {
      probe.serverName = serverName
    }
    if (!response.ok) {
      probe.error = `HTTP ${response.status}`
    } else if (serverName !== MCP_SERVER_NAME) {
      probe.error = `Unexpected MCP serverInfo.name: ${String(serverName)}`
    } else {
      probe.ok = true
    }
  } catch (error) {
    probe.latencyMs = Date.now() - startedAt
    probe.error = error instanceof Error ? error.message : String(error)
  } finally {
    clearTimeout(timer)
  }
  probe.configuredPortDrift = configuredPort !== 0 && configuredPort !== options.livePort
  return probe
}

function evaluateStdio(options: McpDiagnosticsOptions): {
  probe: McpStdioProbeResult
  items: McpDiagnosticItem[]
} {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const command = options.mcpStdioCommand.command
  const args = [...options.mcpStdioCommand.args]
  const resolvedCommand = resolveStdioCommandPath(command, platform, env)
  const scriptArg = args[0]
  const scriptPath =
    scriptArg !== undefined && looksLikeScriptPath(scriptArg) ? resolve(scriptArg) : undefined
  const scriptExists = scriptPath === undefined ? undefined : existsSync(scriptPath)
  const ephemeralPath =
    options.ephemeralStdioPath ||
    isEphemeralPath(command) ||
    (scriptArg !== undefined && isEphemeralPath(scriptArg))
  const userDataDirWritable = isDirectoryWritable(options.userDataDir)
  const probe: McpStdioProbeResult = {
    command,
    commandResolved: resolvedCommand !== undefined,
    args,
    ephemeralPath,
    userDataDir: options.userDataDir,
    userDataDirWritable,
    ...(resolvedCommand === undefined ? {} : { commandPath: resolvedCommand }),
    ...(scriptPath === undefined ? {} : { scriptPath }),
    ...(scriptExists === undefined ? {} : { scriptExists })
  }
  const items: McpDiagnosticItem[] = []
  if (resolvedCommand === undefined) {
    items.push({
      id: 'stdio-command-missing',
      severity: 'error',
      title: 'stdio 启动命令不可用',
      detail: `无法找到可执行命令 ${command}（绝对路径不存在或不在 PATH 中）。`,
      fixAction: unsupportedStdioFix(options)
    })
  }
  if (scriptExists === false) {
    items.push({
      id: 'stdio-script-missing',
      severity: 'error',
      title: 'stdio CLI 入口缺失',
      detail: `MCP stdio 脚本不存在：${scriptPath ?? ''}`,
      fixAction: ephemeralPath ? 'reinject-http' : 'reinject-stdio'
    })
  }
  if (ephemeralPath) {
    items.push({
      id: 'stdio-ephemeral-path',
      severity: 'warning',
      title: 'stdio 指向 AppImage 临时挂载路径',
      detail:
        'AppImage 的 /tmp/.mount_* 路径每次启动都会变化，已注入的 stdio 配置重启后可能失效；建议改用 Streamable HTTP。',
      fixAction: options.accessConfig.mcpHttpEnabled ? 'reinject-http' : 'enable-http'
    })
  }
  if (!userDataDirWritable) {
    items.push({
      id: 'stdio-data-dir-unwritable',
      severity: 'error',
      title: '本地数据目录不可写',
      detail: `数据目录不存在或不可写：${options.userDataDir}`
    })
  }
  if (items.length === 0) {
    items.push({
      id: 'stdio-runtime-ok',
      severity: 'ok',
      title: 'stdio 运行时正常',
      detail: `${resolvedCommand ?? command}${scriptPath === undefined ? '' : ` · ${scriptPath}`}`
    })
  }
  return { probe, items }
}

function clientFixForTransport(
  inspection: McpClientConfigInspection,
  mcpHttpEnabled: boolean
): McpDiagnosticFixAction {
  return inspection.transport === 'stdio' || !mcpHttpEnabled ? 'reinject-stdio' : 'reinject-http'
}

function evaluateClientDrift(
  options: McpDiagnosticsOptions,
  expectedHttpUrl: string
): McpDiagnosticItem[] {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const items: McpDiagnosticItem[] = []
  for (const inspection of options.injector.inspectAllClientConfigs()) {
    const prefix = `client:${inspection.agentId}`
    if (inspection.parseError !== undefined) {
      items.push({
        id: `${prefix}:config`,
        agentId: inspection.agentId,
        severity: 'error',
        title: `${inspection.displayName} 配置无法解析`,
        detail: `${inspection.configPath}：${inspection.parseError}`
      })
      continue
    }
    if (inspection.transport === 'http') {
      if (!options.accessConfig.mcpHttpEnabled) {
        items.push({
          id: `${prefix}:http-disabled`,
          agentId: inspection.agentId,
          severity: 'warning',
          title: `${inspection.displayName} 使用 HTTP，但本机 HTTP MCP 已关闭`,
          detail: '客户端配置仍指向 Streamable HTTP 端点，启用 HTTP 或重新注入 stdio。',
          fixAction: 'enable-http'
        })
      } else if (inspection.httpUrl !== expectedHttpUrl) {
        items.push({
          id: `${prefix}:http-url`,
          agentId: inspection.agentId,
          severity: 'warning',
          title: `${inspection.displayName} HTTP 地址漂移`,
          detail: `配置为 ${inspection.httpUrl ?? '(空)'}，当前应为 ${expectedHttpUrl}。`,
          fixAction: 'reinject-http'
        })
      }
    } else if (inspection.transport === 'stdio') {
      const commandPath = resolveStdioCommandPath(
        inspection.stdioCommand ?? '',
        platform,
        env
      )
      const scriptArg = inspection.stdioArgs?.[0]
      const scriptPath =
        scriptArg !== undefined && looksLikeScriptPath(scriptArg) ? resolve(scriptArg) : undefined
      const scriptMissing = scriptPath !== undefined && !existsSync(scriptPath)
      const ephemeral =
        isEphemeralPath(inspection.stdioCommand) || isEphemeralPath(scriptArg)
      if (commandPath === undefined || scriptMissing) {
        items.push({
          id: `${prefix}:stdio-missing`,
          agentId: inspection.agentId,
          severity: 'error',
          title: `${inspection.displayName} stdio 路径失效`,
          detail: `命令 ${inspection.stdioCommand ?? '(空)'}${scriptPath === undefined ? '' : ` · 脚本 ${scriptPath}`} 不存在。`,
          fixAction: ephemeral ? 'reinject-http' : 'reinject-stdio'
        })
      } else if (ephemeral) {
        items.push({
          id: `${prefix}:stdio-ephemeral`,
          agentId: inspection.agentId,
          severity: 'warning',
          title: `${inspection.displayName} stdio 指向临时挂载路径`,
          detail: 'AppImage 临时路径重启后失效，建议重新注入 HTTP。',
          fixAction: 'reinject-http'
        })
      }
      const dataDir = readDataDir(inspection.stdioArgs)
      if (dataDir !== undefined && resolve(dataDir) !== resolve(options.userDataDir)) {
        items.push({
          id: `${prefix}:stdio-data-dir`,
          agentId: inspection.agentId,
          severity: 'warning',
          title: `${inspection.displayName} 数据目录不一致`,
          detail: `配置为 ${dataDir}，当前数据目录为 ${options.userDataDir}。`,
          fixAction: 'reinject-stdio'
        })
      }
    }
    if (inspection.companionDrift === true) {
      items.push({
        id: `${prefix}:antigravity-drift`,
        agentId: inspection.agentId,
        severity: 'warning',
        title: `${inspection.displayName} 双路径配置不一致`,
        detail: 'CLI 与桌面端全局 MCP 配置不同步，重新注入任一种传输即可对齐。',
        fixAction: clientFixForTransport(inspection, options.accessConfig.mcpHttpEnabled)
      })
    }
  }
  return items
}

/** Runs the loopback-only MCP self-check and returns one structured report. */
export async function runMcpDiagnostics(
  options: McpDiagnosticsOptions
): Promise<McpDiagnosticsReport> {
  const configuredPort = options.accessConfig.httpPort
  const url = `http://${LOOPBACK_HOST}:${options.livePort}/mcp`
  const items: McpDiagnosticItem[] = []
  let httpProbe: McpHttpProbeResult
  if (options.accessConfig.mcpHttpEnabled && options.httpListening) {
    httpProbe = await probeHttpEndpoint(options, url, configuredPort)
    items.push(
      httpProbe.ok
        ? {
            id: 'http-probe',
            severity: 'ok',
            title: 'HTTP MCP 握手正常',
            detail: `${url} 返回 ${httpProbe.serverName}，耗时 ${httpProbe.latencyMs ?? 0}ms。`
          }
        : {
            id: 'http-probe',
            severity: 'error',
            title: 'HTTP MCP 握手失败',
            detail: httpProbe.error ?? '未知错误',
            fixAction: options.accessConfig.mcpHttpEnabled ? 'reinject-http' : 'enable-http'
          }
    )
    if (httpProbe.configuredPortDrift === true) {
      items.push({
        id: 'http-port-drift',
        severity: 'warning',
        title: '配置端口与实际监听端口不一致',
        detail: `配置端口 ${configuredPort}，实际监听 ${options.livePort}（端口占用自动回退）。`,
        fixAction: 'reinject-http'
      })
    }
  } else {
    httpProbe = {
      attempted: false,
      ok: false,
      url,
      error: options.accessConfig.mcpHttpEnabled
        ? 'HTTP listener is not running'
        : 'Streamable HTTP MCP is disabled',
      configuredPortDrift: configuredPort !== 0 && configuredPort !== options.livePort
    }
    items.push({
      id: 'http-disabled',
      severity: 'warning',
      title: options.accessConfig.mcpHttpEnabled ? 'HTTP 服务未监听' : 'Streamable HTTP MCP 未启用',
      detail: options.accessConfig.mcpHttpEnabled
        ? 'HTTP 监听尚未就绪，无法执行 /mcp 实时握手。'
        : '当前仅提供 stdio 接入；启用 HTTP 端点后可使用推荐传输。',
      fixAction: 'enable-http'
    })
  }
  const stdio = evaluateStdio(options)
  items.push(...stdio.items)
  items.push(...evaluateClientDrift(options, url))
  return {
    generatedAt: new Date().toISOString(),
    overall: overallSeverity(items),
    httpProbe,
    stdioProbe: stdio.probe,
    clients: options.injector.inspectAllClientConfigs(),
    items
  }
}
