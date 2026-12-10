import { createServer, type Server } from 'node:http'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  LocalAccessConfig,
  McpDiagnosticsReport
} from '@shared/runtime-config/access-config-types'
import { AgentMcpConfigInjector } from './agent-mcp-config-injector'
import {
  resolveStdioCommandPath,
  runMcpDiagnostics,
  type McpDiagnosticsOptions
} from './mcp-diagnostics-service'

const temporaryDirectories: string[] = []
const servers: Server[] = []

function createTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-mcp-diagnostics-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2), 'utf8')
}

function startMcpHttpServer(): Promise<{ port: number; server: Server }> {
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8')
    })
    request.on('end', () => {
      const parsed = JSON.parse(body) as { id?: unknown }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id ?? 1,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            serverInfo: { name: 'jimotable', version: '0.1.3' }
          }
        })
      )
    })
  })
  servers.push(server)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const address = server.address()
      resolve({
        server,
        port: typeof address === 'object' && address !== null ? address.port : 0
      })
    })
  })
}

interface DiagnosticsFixture {
  directory: string
  homeDir: string
  userDataDir: string
  scriptPath: string
  accessConfig: LocalAccessConfig
  createOptions: (
    overrides?: Partial<McpDiagnosticsOptions>,
    configMap?: Partial<Record<'cursor' | 'antigravity' | 'codex', string>>,
    transports?: { mcpHttpEnabled?: boolean; httpPort?: number; livePort?: number }
  ) => McpDiagnosticsOptions
}

function createFixture(): DiagnosticsFixture {
  const directory = createTempDirectory()
  const homeDir = join(directory, 'home')
  const userDataDir = join(directory, 'data')
  mkdirSync(homeDir, { recursive: true })
  mkdirSync(userDataDir, { recursive: true })
  const scriptPath = join(directory, 'out', 'cli', 'index.cjs')
  mkdirSync(join(scriptPath, '..'), { recursive: true })
  writeFileSync(scriptPath, '// jimotable cli stub\n', 'utf8')
  const baseConfig: LocalAccessConfig = {
    userDataDir,
    httpPort: 18420,
    lanEnabled: false,
    lanAccessKeyEnabled: true,
    lanAccessKey: 'abcdefghijkl',
    mcpHttpEnabled: true,
    trayKeepAlive: true
  }
  return {
    directory,
    homeDir,
    userDataDir,
    scriptPath,
    accessConfig: baseConfig,
    createOptions: (overrides = {}, configMap = {}, transports = {}) => {
      const mcpHttpEnabled = transports.mcpHttpEnabled ?? true
      const httpPort = transports.httpPort ?? 18420
      const livePort = transports.livePort ?? 18420
      const injector = new AgentMcpConfigInjector({
        homeDir,
        configMap,
        serverCommand: { command: process.execPath, args: [scriptPath, 'mcp'] }
      })
      return {
        accessConfig: {
          ...baseConfig,
          httpPort,
          mcpHttpEnabled
        },
        httpListening: false,
        livePort,
        mcpStdioCommand: {
          command: process.execPath,
          args: [scriptPath, 'mcp', '--data-dir', userDataDir]
        },
        ephemeralStdioPath: false,
        userDataDir,
        injector,
        ...overrides
      }
    }
  }
}

function findItem(report: McpDiagnosticsReport, id: string) {
  return report.items.find((item) => item.id === id)
}

function writeCodexToml(fixture: DiagnosticsFixture, text: string): string {
  const path = join(fixture.homeDir, '.codex', 'config.toml')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
  return path
}

function writeCursorConfig(
  fixture: DiagnosticsFixture,
  entry: unknown
): string {
  const path = join(fixture.homeDir, '.cursor', 'mcp.json')
  writeJson(path, { mcpServers: { jimotable: entry } })
  return path
}

describe('runMcpDiagnostics', () => {
  it('probes the live loopback /mcp endpoint and reports latency', async () => {
    const fixture = createFixture()
    const { port } = await startMcpHttpServer()
    const report = await runMcpDiagnostics(
      fixture.createOptions({ httpListening: true }, {}, { livePort: port, httpPort: port })
    )
    expect(report.httpProbe.attempted).toBe(true)
    expect(report.httpProbe.ok).toBe(true)
    expect(report.httpProbe.serverName).toBe('jimotable')
    expect(report.httpProbe.latencyMs).toBeTypeOf('number')
    expect(report.httpProbe.configuredPortDrift).toBe(false)
    expect(findItem(report, 'http-probe')?.severity).toBe('ok')
    expect(report.overall).toBe('ok')
  })

  it('emits an actionable warning when HTTP MCP is disabled', async () => {
    const fixture = createFixture()
    const report = await runMcpDiagnostics(
      fixture.createOptions({}, {}, { mcpHttpEnabled: false })
    )
    expect(report.httpProbe.attempted).toBe(false)
    const disabled = findItem(report, 'http-disabled')
    expect(disabled).toMatchObject({ severity: 'warning', fixAction: 'enable-http' })
    // Global rows stay unscoped; only client rows carry an agentId for targeted fixes.
    expect(disabled?.agentId).toBeUndefined()
    expect(report.overall).toBe('warning')
  })

  it('detects configured-port fallback drift', async () => {
    const fixture = createFixture()
    const { port } = await startMcpHttpServer()
    const report = await runMcpDiagnostics(
      fixture.createOptions({ httpListening: true }, {}, { livePort: port, httpPort: 18420 })
    )
    expect(report.httpProbe.ok).toBe(true)
    expect(report.httpProbe.configuredPortDrift).toBe(true)
    expect(findItem(report, 'http-port-drift')).toMatchObject({
      severity: 'warning',
      fixAction: 'reinject-http'
    })
  })

  it('reports a failed handshake when the probe times out', async () => {
    const fixture = createFixture()
    const fetchImpl = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('probe aborted')))
      })) as unknown as typeof fetch
    const report = await runMcpDiagnostics(
      fixture.createOptions({ httpListening: true, fetchImpl, probeTimeoutMs: 20 })
    )
    expect(report.httpProbe.attempted).toBe(true)
    expect(report.httpProbe.ok).toBe(false)
    expect(report.httpProbe.error).toContain('aborted')
    expect(findItem(report, 'http-probe')?.severity).toBe('error')
    expect(report.overall).toBe('error')
  })

  it('never follows redirects during the loopback probe', async () => {
    const fixture = createFixture()
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { serverInfo: { name: 'jimotable', version: '0.1.3' } }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )
    const report = await runMcpDiagnostics(
      fixture.createOptions({
        httpListening: true,
        fetchImpl: fetchImpl as unknown as typeof fetch
      })
    )
    expect(report.httpProbe.ok).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit | undefined
    expect(init?.redirect).toBe('error')
  })

  it('checks the stdio command, CLI script, AppImage path and data directory', async () => {
    const fixture = createFixture()
    const missingCommand = await runMcpDiagnostics(
      fixture.createOptions({
        mcpStdioCommand: { command: 'jimotable-definitely-missing', args: [] },
        env: { PATH: join(fixture.directory, 'empty-path') }
      })
    )
    expect(missingCommand.stdioProbe.commandResolved).toBe(false)
    expect(findItem(missingCommand, 'stdio-command-missing')?.severity).toBe('error')

    const missingScript = await runMcpDiagnostics(
      fixture.createOptions({
        mcpStdioCommand: {
          command: process.execPath,
          args: [join(fixture.directory, 'missing-cli.cjs'), 'mcp']
        }
      })
    )
    expect(missingScript.stdioProbe.scriptExists).toBe(false)
    expect(findItem(missingScript, 'stdio-script-missing')?.severity).toBe('error')

    const ephemeralScript = '/tmp/.mount_JimoTable/out/cli/index.cjs'
    const ephemeral = await runMcpDiagnostics(
      fixture.createOptions(
        {
          ephemeralStdioPath: true,
          mcpStdioCommand: { command: process.execPath, args: [ephemeralScript, 'mcp'] }
        },
        {},
        { mcpHttpEnabled: false }
      )
    )
    expect(ephemeral.stdioProbe.ephemeralPath).toBe(true)
    expect(findItem(ephemeral, 'stdio-ephemeral-path')).toMatchObject({
      severity: 'warning',
      fixAction: 'enable-http'
    })

    const missingDataDir = await runMcpDiagnostics(
      fixture.createOptions({ userDataDir: join(fixture.directory, 'absent-data-dir') })
    )
    expect(missingDataDir.stdioProbe.userDataDirWritable).toBe(false)
    expect(findItem(missingDataDir, 'stdio-data-dir-unwritable')?.severity).toBe('error')
  })

  it('flags HTTP client URL drift and HTTP clients while HTTP MCP is disabled', async () => {
    const fixture = createFixture()
    const configPath = writeCursorConfig(fixture, { url: 'http://127.0.0.1:19999/mcp' })
    const drifted = await runMcpDiagnostics(
      fixture.createOptions({}, { cursor: configPath }, { mcpHttpEnabled: true })
    )
    expect(drifted.clients.find((client) => client.agentId === 'cursor')).toMatchObject({
      transport: 'http',
      httpUrl: 'http://127.0.0.1:19999/mcp'
    })
    expect(findItem(drifted, 'client:cursor:http-url')).toMatchObject({
      severity: 'warning',
      fixAction: 'reinject-http',
      agentId: 'cursor'
    })

    const disabled = await runMcpDiagnostics(
      fixture.createOptions({}, { cursor: configPath }, { mcpHttpEnabled: false })
    )
    expect(findItem(disabled, 'client:cursor:http-disabled')).toMatchObject({
      severity: 'warning',
      fixAction: 'enable-http',
      agentId: 'cursor'
    })
  })

  it('flags stdio clients with missing scripts and a different data directory', async () => {
    const fixture = createFixture()
    const missingConfig = writeCursorConfig(fixture, {
      command: process.execPath,
      args: [join(fixture.directory, 'gone.cjs'), 'mcp', '--data-dir', fixture.userDataDir]
    })
    const missingScript = await runMcpDiagnostics(
      fixture.createOptions({}, { cursor: missingConfig })
    )
    expect(findItem(missingScript, 'client:cursor:stdio-missing')).toMatchObject({
      severity: 'error',
      fixAction: 'reinject-stdio',
      agentId: 'cursor'
    })

    const otherDataDir = join(fixture.directory, 'other-data')
    const mismatchedConfig = writeCursorConfig(fixture, {
      command: process.execPath,
      args: [fixture.scriptPath, 'mcp', '--data-dir', otherDataDir]
    })
    const mismatched = await runMcpDiagnostics(
      fixture.createOptions({}, { cursor: mismatchedConfig })
    )
    expect(findItem(mismatched, 'client:cursor:stdio-data-dir')).toMatchObject({
      severity: 'warning',
      fixAction: 'reinject-stdio',
      agentId: 'cursor'
    })
  })

  it('flags Antigravity dual-path drift and malformed config files', async () => {
    const fixture = createFixture()
    const cliPath = join(fixture.homeDir, '.gemini', 'config', 'mcp_config.json')
    const desktopPath = join(fixture.homeDir, '.gemini', 'antigravity', 'mcp_config.json')
    writeJson(cliPath, { mcpServers: { jimotable: { url: 'http://127.0.0.1:18420/mcp' } } })
    writeJson(desktopPath, { mcpServers: { jimotable: { url: 'http://127.0.0.1:19999/mcp' } } })

    const drift = await runMcpDiagnostics(fixture.createOptions())
    expect(
      drift.clients.find((client) => client.agentId === 'antigravity')?.companionDrift
    ).toBe(true)
    expect(findItem(drift, 'client:antigravity:antigravity-drift')).toMatchObject({
      severity: 'warning',
      fixAction: 'reinject-http',
      agentId: 'antigravity'
    })

    const corruptPath = join(fixture.homeDir, '.cursor', 'mcp.json')
    mkdirSync(join(corruptPath, '..'), { recursive: true })
    writeFileSync(corruptPath, '{ broken json', 'utf8')
    const corrupt = await runMcpDiagnostics(
      fixture.createOptions({}, { cursor: corruptPath })
    )
    expect(corrupt.clients.find((client) => client.agentId === 'cursor')?.parseError).toBeTypeOf(
      'string'
    )
    expect(findItem(corrupt, 'client:cursor:config')).toMatchObject({
      severity: 'error',
      agentId: 'cursor'
    })
  })
  it('inspects multiline Codex TOML args including comments and quoted comment text', async () => {
    const fixture = createFixture()
    const configPath = writeCodexToml(
      fixture,
      [
        '[mcp_servers.jimotable]',
        'command = "node"',
        'args = [',
        '  "/missing/cli.cjs", # comment with "double" and \'single\' quotes',
        '  "mcp",',
        '  # "--ghost-arg"',
        '  "--data-dir",',
        '  "/wrong/data"',
        ']',
        ''
      ].join('\n')
    )

    const report = await runMcpDiagnostics(fixture.createOptions({}, { codex: configPath }))
    const client = report.clients.find((candidate) => candidate.agentId === 'codex')
    expect(client?.parseError).toBeUndefined()
    expect(client?.transport).toBe('stdio')
    expect(client?.stdioCommand).toBe('node')
    expect(client?.stdioArgs).toEqual([
      '/missing/cli.cjs',
      'mcp',
      '--data-dir',
      '/wrong/data'
    ])
    expect(findItem(report, 'client:codex:stdio-missing')).toMatchObject({
      severity: 'error',
      agentId: 'codex'
    })
    expect(findItem(report, 'client:codex:stdio-data-dir')).toMatchObject({
      severity: 'warning',
      agentId: 'codex'
    })
  })

  it('decodes literal, basic and multiline TOML arg strings', async () => {
    const fixture = createFixture()
    const configPath = writeCodexToml(
      fixture,
      [
        '[mcp_servers.jimotable]',
        "command = 'node' # literal command",
        'args = [',
        "  'C:\\Program Files\\jimotable\\cli.cjs',",
        '  "mcp",',
        "  '''--data-dir''',",
        `  """${fixture.userDataDir}"""`,
        ']',
        '',
        '[unrelated]',
        'args = [',
        '  "not-jimotable"',
        ']',
        ''
      ].join('\n')
    )

    const report = await runMcpDiagnostics(fixture.createOptions({}, { codex: configPath }))
    const client = report.clients.find((candidate) => candidate.agentId === 'codex')
    expect(client?.parseError).toBeUndefined()
    expect(client?.stdioCommand).toBe('node')
    expect(client?.stdioArgs).toEqual([
      'C:\\Program Files\\jimotable\\cli.cjs',
      'mcp',
      '--data-dir',
      fixture.userDataDir
    ])
    // The unrelated section's args must never leak into the jimotable entry.
    expect(findItem(report, 'client:codex:stdio-data-dir')).toBeUndefined()
  })

  it('reports a TOML parse error for a malformed args value instead of an empty list', async () => {
    const fixture = createFixture()
    const configPath = writeCodexToml(
      fixture,
      ['[mcp_servers.jimotable]', 'command = "node"', 'args = "not-an-array"', ''].join('\n')
    )

    const report = await runMcpDiagnostics(fixture.createOptions({}, { codex: configPath }))
    const client = report.clients.find((candidate) => candidate.agentId === 'codex')
    expect(client?.parseError).toContain('args')
    expect(client?.stdioArgs).toBeUndefined()
    expect(findItem(report, 'client:codex:config')?.severity).toBe('error')
  })
})

describe('resolveStdioCommandPath', () => {
  it('resolves PATH entries and Windows PATHEXT candidates', async () => {
    const fixture = createFixture()
    const executable = join(fixture.directory, 'bin', process.platform === 'win32' ? 'jimo.cmd' : 'jimo')
    mkdirSync(join(executable, '..'), { recursive: true })
    writeFileSync(executable, '', 'utf8')
    if (process.platform !== 'win32') {
      chmodSync(executable, 0o755)
    }
    expect(
      resolveStdioCommandPath('jimo', process.platform, {
        PATH: join(fixture.directory, 'bin'),
        ...(process.platform === 'win32' ? { PATHEXT: '.CMD' } : {})
      })
    ).toBe(executable)
  })

  it('rejects a non-executable POSIX file in PATH', () => {
    if (process.platform === 'win32') {
      return
    }
    const fixture = createFixture()
    const directory = join(fixture.directory, 'bin')
    const nonExecutable = join(directory, 'jimo')
    mkdirSync(directory, { recursive: true })
    writeFileSync(nonExecutable, '', { encoding: 'utf8', mode: 0o644 })
    expect(
      resolveStdioCommandPath('jimo', 'linux', { PATH: directory })
    ).toBeUndefined()
    chmodSync(nonExecutable, 0o755)
    expect(resolveStdioCommandPath('jimo', 'linux', { PATH: directory })).toBe(nonExecutable)
  })
})
