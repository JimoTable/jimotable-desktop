import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { parse as parseYaml } from 'yaml'
import { afterEach, describe, expect, it } from 'vitest'
import type { CatalogBase, CatalogField, CatalogTable } from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import { MCP_CLIENT_AGENTS } from '@shared/runtime-config/access-config-types'
import { BackendCore } from '../backend/core-runtime'
import {
  AgentMcpConfigInjector,
  type McpServerCommand
} from './agent-mcp-config-injector'
import {
  hasJson5Entry,
  removeJson5Entry,
  upsertJson5Entry
} from './json5-config-editor'
import { createJimoMcpServer } from './jimo-mcp-server'

const temporaryDirectories: string[] = []
const cores: BackendCore[] = []
let activeServer: McpServer | undefined
let activeClient: Client | undefined

function createTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-phase2-mcp-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(async () => {
  await activeClient?.close().catch(() => {})
  await activeServer?.close().catch(() => {})
  activeClient = undefined
  activeServer = undefined
  for (const core of cores.splice(0)) {
    try {
      await core.stop()
    } catch {
      // Already stopped.
    }
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

interface ToolPayload {
  [key: string]: unknown
}

interface DshInsertConfig {
  serverName?: string
  transport?: string
  command?: string
  args?: string[]
}

interface DshInsertItem {
  insert: Array<{ id: string; name?: string; config?: DshInsertConfig }>
}

function parseDshSequence(text: string): DshInsertItem[] {
  const parsed: unknown = parseYaml(text, { logLevel: 'silent' })
  expect(Array.isArray(parsed)).toBe(true)
  return parsed as DshInsertItem[]
}

function expectStorageError(run: () => void): void {
  let thrown: unknown
  try {
    run()
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(JimoError)
  expect((thrown as JimoError).code).toBe('STORAGE_ERROR')
}

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {}
): Promise<ToolPayload> {
  const result = await client.callTool({ name, arguments: args })
  const first = Array.isArray(result.content) ? result.content[0] : undefined
  const text = first && first.type === 'text' ? first.text : ''
  const parsed = JSON.parse(text) as ToolPayload
  if (result.isError === true) {
    throw new Error(text)
  }
  return parsed
}

describe('JimoTable MCP server', () => {
  it('supports the full base -> table -> field -> record -> query flow', async () => {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    cores.push(core)
    activeServer = createJimoMcpServer(core)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    activeClient = new Client({ name: 'jimotable-test-client', version: '1.0.0' })
    await activeServer.connect(serverTransport)
    await activeClient.connect(clientTransport)

    const listed = await activeClient.listTools()
    const toolNames = listed.tools.map((tool) => tool.name)
    for (const expected of [
      'jimo_list_bases',
      'jimo_create_base',
      'jimo_get_base_schema',
      'jimo_create_table',
      'jimo_rename_table',
      'jimo_delete_table',
      'jimo_create_field',
      'jimo_update_field',
      'jimo_delete_field',
      'jimo_query_records',
      'jimo_get_record',
      'jimo_commit_changeset',
      'jimo_list_trash',
      'jimo_empty_trash',
      'jimo_preview_tabular_import',
      'jimo_execute_tabular_import',
      'jimo_export_tabular',
      'jimo_save_attachment',
      'jimo_read_attachment'
    ]) {
      expect(toolNames).toContain(expected)
    }

    const base = (await callTool(activeClient, 'jimo_create_base', {
      displayName: 'MCP Base'
    })) as unknown as CatalogBase
    expect(base.displayName).toBe('MCP Base')

    const table = (await callTool(activeClient, 'jimo_create_table', {
      baseId: base.baseId,
      displayName: 'MCP Table',
      initialFields: [{ displayName: 'Name', fieldType: 'short_text' }]
    })) as unknown as CatalogTable
    expect(table.displayName).toBe('MCP Table')

    const schema = (await callTool(activeClient, 'jimo_get_base_schema', {
      baseId: base.baseId
    })) as unknown as {
      fieldsByTableId: Record<string, CatalogField[]>
    }
    const field = schema.fieldsByTableId[table.tableId]?.[0]
    if (!field) {
      throw new Error('Expected a field from jimo_get_base_schema')
    }

    const committed = (await callTool(activeClient, 'jimo_commit_changeset', {
      baseId: base.baseId,
      tableId: table.tableId,
      request: {
        operations: [{ kind: 'CREATE', fields: { [field.fieldId]: 'hello mcp' } }]
      }
    })) as unknown as { records: Array<{ id: string }> }
    expect(committed.records).toHaveLength(1)
    const recordId = committed.records[0]?.id
    if (!recordId) {
      throw new Error('Expected a created record')
    }

    const queried = (await callTool(activeClient, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      query: { filter: { kind: 'matchAll' } }
    })) as unknown as { totalCount: number; records: Array<{ id: string }> }
    expect(queried.totalCount).toBe(1)
    expect(queried.records[0]?.id).toBe(recordId)

    const fetched = (await callTool(activeClient, 'jimo_get_record', {
      baseId: base.baseId,
      tableId: table.tableId,
      recordId
    })) as unknown as { fields: Record<string, unknown> }
    expect(fetched.fields[field.fieldId]).toBe('hello mcp')

    const trash = (await callTool(activeClient, 'jimo_list_trash', {
      baseId: base.baseId
    })) as unknown as { tables: unknown[]; records: unknown[] }
    expect(trash.tables).toEqual([])
    expect(trash.records).toEqual([])
  })
})

describe('agent MCP config injector', () => {
  const serverCommand: McpServerCommand = {
    command: 'node',
    args: ['/tmp/jimotable-cli.cjs', 'mcp', '--data-dir', '/tmp/jimo-data']
  }

  it('injects and removes JSON configs without losing other servers', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(homeDir, { recursive: true })
    const claudePath = join(homeDir, '.claude.json')
    writeFileSync(
      claudePath,
      `${JSON.stringify(
        {
          theme: 'dark',
          mcpServers: {
            other: { command: 'other-cli', args: ['serve'] }
          }
        },
        null,
        2
      )}\n`,
      'utf8'
    )
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.detect('claude-code').installed).toBe(false)

    const injected = injector.inject('claude-code')
    expect(injected.installed).toBe(true)
    const parsed = JSON.parse(readFileSync(claudePath, 'utf8')) as {
      theme: string
      mcpServers: Record<string, { command: string; args: string[] }>
    }
    expect(parsed.theme).toBe('dark')
    expect(parsed.mcpServers.other).toEqual({ command: 'other-cli', args: ['serve'] })
    expect(parsed.mcpServers.jimotable).toEqual({
      command: serverCommand.command,
      args: serverCommand.args
    })

    const removed = injector.remove('claude-code')
    expect(removed.installed).toBe(false)
    const afterRemoval = JSON.parse(readFileSync(claudePath, 'utf8')) as {
      theme: string
      mcpServers: Record<string, unknown>
    }
    expect(afterRemoval.theme).toBe('dark')
    expect(afterRemoval.mcpServers.other).toBeDefined()
    expect(afterRemoval.mcpServers.jimotable).toBeUndefined()
  })

  it('supports custom config maps for cursor/opencode/antigravity', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(homeDir, { recursive: true })
    const configMap = {
      cursor: join(homeDir, 'cursor-mcp.json'),
      opencode: join(homeDir, 'opencode.json'),
      antigravity: join(homeDir, 'antigravity.json')
    } as const
    const parentKeyByAgent = {
      cursor: 'mcpServers',
      opencode: 'mcp',
      antigravity: 'mcpServers'
    } as const
    for (const [agentId, configPath] of Object.entries(configMap)) {
      const parentKey = parentKeyByAgent[agentId as keyof typeof parentKeyByAgent]
      writeFileSync(
        configPath,
        `${JSON.stringify({ [parentKey]: { existing: { command: 'existing' } }, keep: true }, null, 2)}\n`,
        'utf8'
      )
    }
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand, configMap })

    for (const agentId of ['cursor', 'opencode', 'antigravity'] as const) {
      const configPath = configMap[agentId]
      expect(injector.detect(agentId).installed).toBe(false)
      expect(injector.inject(agentId).installed).toBe(true)
      const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
      expect(parsed.keep).toBe(true)
      expect((parsed[parentKeyByAgent[agentId]] as Record<string, unknown>).existing).toBeDefined()
      expect((parsed[parentKeyByAgent[agentId]] as Record<string, unknown>).jimotable).toEqual({
        command: serverCommand.command,
        args: serverCommand.args
      })
      expect(injector.remove(agentId).installed).toBe(false)
      const cleaned = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
      expect((cleaned[parentKeyByAgent[agentId]] as Record<string, unknown>).jimotable).toBeUndefined()
      expect((cleaned[parentKeyByAgent[agentId]] as Record<string, unknown>).existing).toBeDefined()
    }
  })

  it('preserves existing config permissions and restricts new files', () => {
    if (process.platform === 'win32') {
      return
    }
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(homeDir, { recursive: true })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    const claudePath = join(homeDir, '.claude.json')
    writeFileSync(claudePath, '{}\n', 'utf8')
    chmodSync(claudePath, 0o600)
    injector.inject('claude-code')
    expect(statSync(claudePath).mode & 0o777).toBe(0o600)

    const cursorPath = injector.getConfigPath('cursor')
    injector.inject('cursor')
    expect(statSync(cursorPath).mode & 0o777).toBe(0o600)
  })

  it('recognizes quoted TOML headers and multiline string contents', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    const codexPath = join(homeDir, '.codex', 'config.toml')
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    const variants = [
      '["mcp_servers"."jimotable"]',
      "['mcp_servers'.jimotable]",
      '[mcp_servers."jimotable"]'
    ]
    for (const header of variants) {
      writeFileSync(
        codexPath,
        [
          header,
          'command = "old"',
          '',
          '["mcp_servers"."other"]',
          'command = "other"',
          '',
          '[model]',
          'name = "gpt"',
          ''
        ].join('\n'),
        'utf8'
      )
      expect(injector.detect('codex').installed).toBe(true)
      expect(injector.inject('codex').installed).toBe(true)
      const injected = readFileSync(codexPath, 'utf8')
      expect(injected).not.toContain('command = "old"')
      expect(injected.match(/^\[mcp_servers\.jimotable\]$/gm) ?? []).toHaveLength(1)
      expect(injected).toContain('["mcp_servers"."other"]')
      expect(injected).toContain('[model]')

      expect(injector.remove('codex').installed).toBe(false)
      const removed = readFileSync(codexPath, 'utf8')
      expect(removed).not.toMatch(/^\[mcp_servers\.jimotable\]$/m)
      expect(removed).toContain('["mcp_servers"."other"]')
      expect(removed).toContain('[model]')
    }

    writeFileSync(
      codexPath,
      [
        '[notes]',
        'text = """',
        '[mcp_servers.jimotable]',
        '"""',
        '',
        '["mcp_servers"."jimotable"]',
        'command = "old"',
        '',
        '[model]',
        'name = "gpt"',
        ''
      ].join('\n'),
      'utf8'
    )
    expect(injector.detect('codex').installed).toBe(true)
    injector.inject('codex')
    const withMultiline = readFileSync(codexPath, 'utf8')
    expect(withMultiline).toContain('[notes]')
    expect(withMultiline).toContain('text = """')
    expect(withMultiline).toContain('[model]')
    expect(withMultiline).not.toContain('command = "old"')
    injector.remove('codex')
    expect(injector.detect('codex').installed).toBe(false)
    const cleanedMultiline = readFileSync(codexPath, 'utf8')
    expect(cleanedMultiline).toContain('[notes]')
    expect(cleanedMultiline).toContain('[model]')
  })

  it('injects and removes TOML config sections without disturbing other sections', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    const codexPath = join(homeDir, '.codex', 'config.toml')
    writeFileSync(
      codexPath,
      ['[mcp_servers.other]', 'command = "other-cli"', '', '[model]', 'name = "gpt"', ''].join(
        '\n'
      ),
      'utf8'
    )
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.detect('codex').installed).toBe(false)

    expect(injector.inject('codex').installed).toBe(true)
    const injected = readFileSync(codexPath, 'utf8')
    expect(injected).toContain('[mcp_servers.jimotable]')
    expect(injected).toContain('command = "node"')
    expect(injected).toContain('[mcp_servers.other]')
    expect(injected).toContain('[model]')
    expect(injected).toContain('args = ["/tmp/jimotable-cli.cjs", "mcp", "--data-dir", "/tmp/jimo-data"]')

    expect(injector.remove('codex').installed).toBe(false)
    const removed = readFileSync(codexPath, 'utf8')
    expect(removed).not.toContain('[mcp_servers.jimotable]')
    expect(removed).toContain('[mcp_servers.other]')
    expect(removed).toContain('[model]')
    expect(removed).toContain('command = "other-cli"')
  })

  it('round-trips detect, inject and remove for all 14 registered agents', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(homeDir, { recursive: true })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    expect(MCP_CLIENT_AGENTS).toHaveLength(14)
    expect(injector.listStatuses().map((status) => status.agentId)).toEqual([
      ...MCP_CLIENT_AGENTS
    ])

    for (const agentId of MCP_CLIENT_AGENTS) {
      expect(injector.detect(agentId).installed, agentId).toBe(false)
      expect(injector.inject(agentId).installed, agentId).toBe(true)
      expect(injector.detect(agentId).installed, agentId).toBe(true)
      expect(injector.remove(agentId).installed, agentId).toBe(false)
      expect(injector.detect(agentId).installed, agentId).toBe(false)
    }
  })

  it('injects workbuddy into ~/.workbuddy/mcp.json while preserving JSONC comments', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const workbuddyDir = join(homeDir, '.workbuddy')
    mkdirSync(workbuddyDir, { recursive: true })
    const workbuddyPath = join(workbuddyDir, 'mcp.json')
    writeFileSync(
      workbuddyPath,
      [
        '{',
        '  // WorkBuddy keeps custom connectors in this file',
        '  "mcpServers": {',
        '    /* existing desktop connector */',
        '    "other": { "command": "other-cli", "args": ["serve"] },',
        '  },',
        '}',
        ''
      ].join('\n'),
      'utf8'
    )
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    expect(injector.getConfigPath('workbuddy')).toBe(workbuddyPath)
    const before = injector.detect('workbuddy')
    expect(before.configFileExists).toBe(true)
    expect(before.detected).toBe(true)
    expect(before.installed).toBe(false)

    expect(injector.inject('workbuddy').installed).toBe(true)
    expect(injector.detect('workbuddy').installed).toBe(true)
    const injected = readFileSync(workbuddyPath, 'utf8')
    expect(injected).toContain('// WorkBuddy keeps custom connectors in this file')
    expect(injected).toContain('/* existing desktop connector */')
    expect(hasJson5Entry(injected, ['mcpServers'], 'jimotable', workbuddyPath)).toBe(true)
    expect(hasJson5Entry(injected, ['mcpServers'], 'other', workbuddyPath)).toBe(true)
    expect(injected).toContain(serverCommand.command)

    expect(injector.inject('workbuddy').installed).toBe(true)
    expect(readFileSync(workbuddyPath, 'utf8').split('"jimotable"')).toHaveLength(2)

    expect(injector.remove('workbuddy').installed).toBe(false)
    const removed = readFileSync(workbuddyPath, 'utf8')
    expect(removed).toContain('// WorkBuddy keeps custom connectors in this file')
    expect(removed).toContain('/* existing desktop connector */')
    expect(hasJson5Entry(removed, ['mcpServers'], 'jimotable', workbuddyPath)).toBe(false)
    expect(hasJson5Entry(removed, ['mcpServers'], 'other', workbuddyPath)).toBe(true)
  })

  it('detects the workbuddy directory before any config file exists', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.workbuddy'), { recursive: true })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    const status = injector.detect('workbuddy')
    expect(status.configPath).toBe(join(homeDir, '.workbuddy', 'mcp.json'))
    expect(status.configFileExists).toBe(false)
    expect(status.detected).toBe(true)
    expect(status.installed).toBe(false)

    const emptyHome = join(createTempDirectory(), 'empty-home')
    mkdirSync(emptyHome, { recursive: true })
    const emptyInjector = new AgentMcpConfigInjector({ homeDir: emptyHome, serverCommand })
    expect(emptyInjector.detect('workbuddy').detected).toBe(false)
  })

  it('injects openclaw MCP servers through the nested mcp.servers path', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const openclawPath = join(homeDir, '.openclaw', 'openclaw.json')
    mkdirSync(join(homeDir, '.openclaw'), { recursive: true })
    writeFileSync(
      openclawPath,
      `${JSON.stringify(
        {
          version: 2,
          theme: 'dark',
          mcp: {
            allowedTools: ['read'],
            servers: {
              other: { command: 'other-cli', args: ['serve'] }
            }
          }
        },
        null,
        2
      )}\n`,
      'utf8'
    )
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.detect('openclaw').installed).toBe(false)

    expect(injector.inject('openclaw').installed).toBe(true)
    type OpenclawConfig = {
      version: number
      theme: string
      mcp: {
        allowedTools: string[]
        servers: Record<string, { command: string; args: string[] }>
      }
    }
    const injected = JSON.parse(readFileSync(openclawPath, 'utf8')) as OpenclawConfig
    expect(injected.version).toBe(2)
    expect(injected.theme).toBe('dark')
    expect(injected.mcp.allowedTools).toEqual(['read'])
    expect(injected.mcp.servers.other).toEqual({ command: 'other-cli', args: ['serve'] })
    expect(injected.mcp.servers.jimotable).toEqual({
      command: serverCommand.command,
      args: serverCommand.args
    })

    expect(injector.remove('openclaw').installed).toBe(false)
    const cleaned = JSON.parse(readFileSync(openclawPath, 'utf8')) as OpenclawConfig
    expect(cleaned.version).toBe(2)
    expect(cleaned.theme).toBe('dark')
    expect(cleaned.mcp.allowedTools).toEqual(['read'])
    expect(cleaned.mcp.servers.other).toEqual({ command: 'other-cli', args: ['serve'] })
    expect(cleaned.mcp.servers.jimotable).toBeUndefined()
  })

  it('resolves kimi-code from the legacy ~/.kimi fallback, ~/.kimi-code and KIMI_CODE_HOME', () => {
    const baseDir = createTempDirectory()

    const legacyHome = join(baseDir, 'legacy-home')
    mkdirSync(join(legacyHome, '.kimi'), { recursive: true })
    writeFileSync(join(legacyHome, '.kimi', 'mcp.json'), '{}\n', 'utf8')
    const legacyInjector = new AgentMcpConfigInjector({ homeDir: legacyHome, serverCommand })
    const legacyPath = join(legacyHome, '.kimi', 'mcp.json')
    expect(legacyInjector.getConfigPath('kimi-code')).toBe(legacyPath)
    expect(legacyInjector.inject('kimi-code').installed).toBe(true)
    const legacyConfig = JSON.parse(readFileSync(legacyPath, 'utf8')) as {
      mcpServers: Record<string, unknown>
    }
    expect(legacyConfig.mcpServers.jimotable).toEqual({
      command: serverCommand.command,
      args: serverCommand.args
    })
    expect(legacyInjector.remove('kimi-code').installed).toBe(false)

    const modernHome = join(baseDir, 'modern-home')
    mkdirSync(join(modernHome, '.kimi'), { recursive: true })
    mkdirSync(join(modernHome, '.kimi-code'), { recursive: true })
    const modernPath = join(modernHome, '.kimi-code', 'mcp.json')
    const modernInjector = new AgentMcpConfigInjector({ homeDir: modernHome, serverCommand })
    expect(modernInjector.getConfigPath('kimi-code')).toBe(modernPath)
    expect(modernInjector.inject('kimi-code').installed).toBe(true)
    expect(readFileSync(modernPath, 'utf8')).toContain('"jimotable"')

    const modernOnlyHome = join(baseDir, 'modern-only-home')
    mkdirSync(join(modernOnlyHome, '.kimi-code'), { recursive: true })
    expect(
      new AgentMcpConfigInjector({ homeDir: modernOnlyHome, serverCommand }).getConfigPath(
        'kimi-code'
      )
    ).toBe(join(modernOnlyHome, '.kimi-code', 'mcp.json'))

    const envHome = join(baseDir, 'env-home')
    const envInjector = new AgentMcpConfigInjector({
      homeDir: join(baseDir, 'unused-home'),
      serverCommand,
      env: { KIMI_CODE_HOME: envHome }
    })
    const envPath = join(envHome, 'mcp.json')
    expect(envInjector.getConfigPath('kimi-code')).toBe(envPath)
    const envStatus = envInjector.inject('kimi-code')
    expect(envStatus.installed).toBe(true)
    expect(envStatus.configFileExists).toBe(true)
    const envConfig = JSON.parse(readFileSync(envPath, 'utf8')) as {
      mcpServers: Record<string, unknown>
    }
    expect(envConfig.mcpServers.jimotable).toBeDefined()
    expect(envInjector.remove('kimi-code').installed).toBe(false)

    const relativeEnvInjector = new AgentMcpConfigInjector({
      homeDir: join(baseDir, 'relative-home'),
      cwd: join(baseDir, 'relative-cwd'),
      serverCommand,
      env: { KIMI_CODE_HOME: '.custom-kimi' }
    })
    expect(relativeEnvInjector.getConfigPath('kimi-code')).toBe(
      join(baseDir, 'relative-cwd', '.custom-kimi', 'mcp.json')
    )
  })

  it('patches dsh cordis.patch.yml while preserving unrelated insert entries', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const dshPath = join(homeDir, '.dsh', 'cordis.patch.yml')
    mkdirSync(join(homeDir, '.dsh'), { recursive: true })
    const existing = [
      '- insert:',
      '    - id: other-plugin',
      "      name: '@example/other'",
      '      config:',
      '        enabled: true',
      ''
    ].join('\n')
    writeFileSync(dshPath, existing, 'utf8')
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.detect('dsh').installed).toBe(false)

    expect(injector.inject('dsh').installed).toBe(true)
    const injected = readFileSync(dshPath, 'utf8')
    expect(injected).toContain('other-plugin')
    expect(injected).toContain('mcp-jimotable')
    expect(injected).toContain('# jimotable:mcp:start')
    const injectedEntries = parseDshSequence(injected)
    expect(injectedEntries).toHaveLength(2)
    expect(injectedEntries[0]?.insert[0]?.id).toBe('other-plugin')
    expect(injectedEntries[1]?.insert[0]?.id).toBe('mcp-jimotable')
    expect(injectedEntries[1]?.insert[0]?.config).toMatchObject({
      serverName: 'jimotable',
      transport: 'stdio',
      command: serverCommand.command,
      args: serverCommand.args
    })
    expect(injected.indexOf('other-plugin')).toBeLessThan(
      injected.indexOf('# jimotable:mcp:start')
    )

    injector.inject('dsh')
    const reInjected = readFileSync(dshPath, 'utf8')
    expect(reInjected.match(/# jimotable:mcp:start/g) ?? []).toHaveLength(1)
    expect(reInjected.match(/id: mcp-jimotable/g) ?? []).toHaveLength(1)
    expect(reInjected).toContain('other-plugin')
    expect(injector.detect('dsh').installed).toBe(true)

    expect(injector.remove('dsh').installed).toBe(false)
    const cleaned = readFileSync(dshPath, 'utf8')
    expect(cleaned).not.toContain('mcp-jimotable')
    expect(cleaned).not.toContain('# jimotable:mcp:end')
    expect(cleaned).toContain('other-plugin')
    expect(cleaned).toContain('enabled: true')
    const cleanedEntries = parseDshSequence(cleaned)
    expect(cleanedEntries).toHaveLength(1)
    expect(cleanedEntries[0]?.insert[0]?.id).toBe('other-plugin')

    writeFileSync(
      dshPath,
      [
        '- insert:',
        '    - id: mcp-jimotable',
        '      name: manual-entry',
        '    - id: other-plugin',
        "      name: '@example/other'",
        ''
      ].join('\n'),
      'utf8'
    )
    expect(injector.detect('dsh').installed).toBe(true)
    expect(injector.remove('dsh').installed).toBe(false)
    const manuallyCleaned = readFileSync(dshPath, 'utf8')
    expect(manuallyCleaned).not.toContain('mcp-jimotable')
    expect(manuallyCleaned).toContain('other-plugin')
    expect(manuallyCleaned).toContain('- insert:')
    expect(parseDshSequence(manuallyCleaned)).toHaveLength(1)

    // A marker comment without an actual mcp-jimotable mapping is metadata only,
    // and a mapping document is rejected instead of being silently clobbered.
    writeFileSync(dshPath, '# jimotable:mcp:start\nkeep: true\n', 'utf8')
    expect(injector.detect('dsh').installed).toBe(false)
    expectStorageError(() => injector.remove('dsh'))

    writeFileSync(dshPath, '- insert: [\n', 'utf8')
    expectStorageError(() => injector.inject('dsh'))

    writeFileSync(dshPath, 'keep: true\n', 'utf8')
    expectStorageError(() => injector.remove('dsh'))
  })

  it('honors DSH_HOME for the dsh cordis.patch.yml location', () => {
    const baseDir = createTempDirectory()
    const dshHome = join(baseDir, 'dsh-home')
    const injector = new AgentMcpConfigInjector({
      homeDir: join(baseDir, 'unused-home'),
      serverCommand,
      env: { DSH_HOME: dshHome }
    })
    expect(injector.getConfigPath('dsh')).toBe(join(dshHome, 'cordis.patch.yml'))
    const status = injector.inject('dsh')
    expect(status.installed).toBe(true)
    expect(status.detected).toBe(true)
    expect(readFileSync(join(dshHome, 'cordis.patch.yml'), 'utf8')).toContain('mcp-jimotable')
    expect(injector.remove('dsh').installed).toBe(false)
  })

  it('marks config directories as detected even before any injection', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.qwen'), { recursive: true })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    const qwen = injector.detect('qwen-code')
    expect(qwen.configFileExists).toBe(false)
    expect(qwen.detected).toBe(true)
    expect(qwen.installed).toBe(false)

    const claude = injector.detect('claude-code')
    expect(claude.configFileExists).toBe(false)
    expect(claude.detected).toBe(false)

    mkdirSync(join(homeDir, '.claude'), { recursive: true })
    expect(injector.detect('claude-code').detected).toBe(true)

    const emptyHome = join(createTempDirectory(), 'empty-home')
    mkdirSync(emptyHome, { recursive: true })
    writeFileSync(join(emptyHome, '.claude.json'), '{}\n', 'utf8')
    const emptyInjector = new AgentMcpConfigInjector({ homeDir: emptyHome, serverCommand })
    const claudeWithFile = emptyInjector.detect('claude-code')
    expect(claudeWithFile.configFileExists).toBe(true)
    expect(claudeWithFile.detected).toBe(true)
  })

  it('installs DSH into empty flow sequences and removes the final entry as []', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const dshPath = join(homeDir, '.dsh', 'cordis.patch.yml')
    mkdirSync(join(homeDir, '.dsh'), { recursive: true })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    for (const input of ['[]\n', '[ ]\n']) {
      writeFileSync(dshPath, input, 'utf8')
      expect(injector.inject('dsh').installed).toBe(true)
      const injected = readFileSync(dshPath, 'utf8')
      expect(injected).toContain('# jimotable:mcp:start')
      expect(injected).not.toContain('[]\n- insert:')
      const parsed = parseDshSequence(injected)
      expect(parsed).toHaveLength(1)
      expect(parsed[0]?.insert[0]?.id).toBe('mcp-jimotable')

      injector.inject('dsh')
      expect(readFileSync(dshPath, 'utf8').match(/- insert:/g) ?? []).toHaveLength(1)

      expect(injector.remove('dsh').installed).toBe(false)
      expect(readFileSync(dshPath, 'utf8')).toBe('[]\n')
    }
  })

  it('keeps header comments when removing the final DSH entry or injecting into comment-only files', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const dshPath = join(homeDir, '.dsh', 'cordis.patch.yml')
    mkdirSync(join(homeDir, '.dsh'), { recursive: true })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    writeFileSync(
      dshPath,
      [
        '# DSH patch file',
        '# keep this header',
        '- insert:',
        '    - id: mcp-jimotable',
        '      name: manual-entry',
        ''
      ].join('\n'),
      'utf8'
    )
    expect(injector.detect('dsh').installed).toBe(true)
    expect(injector.remove('dsh').installed).toBe(false)
    const removed = readFileSync(dshPath, 'utf8')
    expect(removed).toBe('# DSH patch file\n# keep this header\n[]\n')
    expect(parseDshSequence(removed)).toEqual([])

    writeFileSync(dshPath, '# DSH patch file\n# keep this header\n', 'utf8')
    expect(injector.detect('dsh').installed).toBe(false)
    expect(injector.inject('dsh').installed).toBe(true)
    const injected = readFileSync(dshPath, 'utf8')
    expect(injected.startsWith('# DSH patch file\n# keep this header\n')).toBe(true)
    expect(parseDshSequence(injected)).toHaveLength(1)

    expect(injector.remove('dsh').installed).toBe(false)
    expect(readFileSync(dshPath, 'utf8')).toBe('# DSH patch file\n# keep this header\n[]\n')
  })

  it('handles non-empty flow sequences and documents ending with ...', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const dshPath = join(homeDir, '.dsh', 'cordis.patch.yml')
    mkdirSync(join(homeDir, '.dsh'), { recursive: true })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    writeFileSync(dshPath, '[{ insert: [{ id: other-plugin, name: other }] }]\n', 'utf8')
    expect(injector.detect('dsh').installed).toBe(false)
    expect(injector.inject('dsh').installed).toBe(true)
    const flowInjected = readFileSync(dshPath, 'utf8')
    const flowEntries = parseDshSequence(flowInjected)
    expect(flowEntries).toHaveLength(2)
    expect(flowEntries[0]?.insert[0]?.id).toBe('other-plugin')
    expect(flowEntries[1]?.insert[0]?.id).toBe('mcp-jimotable')

    expect(injector.remove('dsh').installed).toBe(false)
    const flowCleaned = parseDshSequence(readFileSync(dshPath, 'utf8'))
    expect(flowCleaned).toHaveLength(1)
    expect(flowCleaned[0]?.insert[0]?.id).toBe('other-plugin')

    writeFileSync(
      dshPath,
      ['- insert:', '    - id: other-plugin', '      name: other', '...', ''].join('\n'),
      'utf8'
    )
    expect(injector.inject('dsh').installed).toBe(true)
    const terminatorInjected = readFileSync(dshPath, 'utf8')
    expect(terminatorInjected).toContain('\n...')
    expect(parseDshSequence(terminatorInjected)).toHaveLength(2)

    expect(injector.remove('dsh').installed).toBe(false)
    const terminatorCleaned = readFileSync(dshPath, 'utf8')
    expect(terminatorCleaned).toContain('\n...')
    expect(parseDshSequence(terminatorCleaned)).toHaveLength(1)
  })

  it('keeps sibling plugins, dedented comments, |+ scalars and DSH tags', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const dshPath = join(homeDir, '.dsh', 'cordis.patch.yml')
    mkdirSync(join(homeDir, '.dsh'), { recursive: true })
    writeFileSync(
      dshPath,
      [
        '# keep this comment',
        '- insert:',
        '    - id: mcp-jimotable',
        '      name: manual-entry',
        '    - id: other-plugin',
        "      name: '@example/other'",
        '      notes: |+',
        '        keep trailing blank lines',
        '',
        '',
        '# dedented comment between siblings',
        '    - id: third-plugin',
        '      config: !include ./third.yml',
        ''
      ].join('\n'),
      'utf8'
    )
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.detect('dsh').installed).toBe(true)

    expect(injector.remove('dsh').installed).toBe(false)
    const cleaned = readFileSync(dshPath, 'utf8')
    expect(cleaned).not.toContain('mcp-jimotable')
    expect(cleaned).toContain('# keep this comment')
    expect(cleaned).toContain('# dedented comment between siblings')
    expect(cleaned).toContain('!include ./third.yml')

    const parsed = parseDshSequence(cleaned)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.insert).toHaveLength(2)
    const other = parsed[0]?.insert[0] as { id?: string; notes?: string } | undefined
    expect(other?.id).toBe('other-plugin')
    expect(other?.notes).toBe('keep trailing blank lines\n\n\n')
    const third = parsed[0]?.insert[1] as { id?: string; config?: string } | undefined
    expect(third?.id).toBe('third-plugin')
    expect(third?.config).toBe('./third.yml')

    writeFileSync(
      dshPath,
      ['- insert:', '    - id: mcp-jimotable', '      name: manual-entry', ''].join('\n'),
      'utf8'
    )
    expect(injector.remove('dsh').installed).toBe(false)
    expect(readFileSync(dshPath, 'utf8')).toBe('[]\n')
  })

  it('preserves a final |+ block scalar at EOF across inject and remove', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const dshPath = join(homeDir, '.dsh', 'cordis.patch.yml')
    mkdirSync(join(homeDir, '.dsh'), { recursive: true })
    const fixture = [
      '- insert:',
      '    - id: other-plugin',
      '      name: other',
      '      notes: |+',
      '        line',
      '',
      '',
      ''
    ].join('\n')
    writeFileSync(dshPath, fixture, 'utf8')
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    const notesOf = (): string | undefined => {
      const entries = parseDshSequence(readFileSync(dshPath, 'utf8'))
      const item = entries[0]?.insert[0] as { notes?: string } | undefined
      return item?.notes
    }
    expect(notesOf()).toBe('line\n\n\n')

    // A no-op removal must return the document bytes untouched, never serialize
    // the scalar through a trailing-whitespace trim.
    const original = readFileSync(dshPath)
    expect(injector.detect('dsh').installed).toBe(false)
    expect(injector.remove('dsh').installed).toBe(false)
    expect(readFileSync(dshPath).equals(original)).toBe(true)
    expect(notesOf()).toBe('line\n\n\n')

    expect(injector.inject('dsh').installed).toBe(true)
    expect(notesOf()).toBe('line\n\n\n')

    expect(injector.remove('dsh').installed).toBe(false)
    expect(notesOf()).toBe('line\n\n\n')
  })

  it('matches reordered and quoted ids but ignores scalars and marker-only comments', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const dshPath = join(homeDir, '.dsh', 'cordis.patch.yml')
    mkdirSync(join(homeDir, '.dsh'), { recursive: true })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    writeFileSync(
      dshPath,
      [
        '- insert:',
        '    - name: manual-entry',
        '      id: "mcp-jimotable"',
        '      config:',
        "        note: 'id: mcp-jimotable'",
        ''
      ].join('\n'),
      'utf8'
    )
    expect(injector.detect('dsh').installed).toBe(true)
    expect(injector.remove('dsh').installed).toBe(false)
    expect(readFileSync(dshPath, 'utf8')).toBe('[]\n')

    writeFileSync(
      dshPath,
      [
        '- insert:',
        '    - id: other-plugin',
        '      notes: | # user comment',
        '        id: mcp-jimotable',
        '        # jimotable:mcp:start',
        ''
      ].join('\n'),
      'utf8'
    )
    expect(injector.detect('dsh').installed).toBe(false)
    expect(injector.remove('dsh').installed).toBe(false)
    const withScalar = readFileSync(dshPath, 'utf8')
    expect(withScalar).toContain('other-plugin')
    expect(withScalar).toContain('notes: | # user comment')
    expect(withScalar).toContain('        id: mcp-jimotable')
    expect(withScalar).toContain('        # jimotable:mcp:start')
    const scalarEntries = parseDshSequence(withScalar)
    expect(scalarEntries).toHaveLength(1)
    const scalarItem = scalarEntries[0]?.insert[0] as
      | { id?: string; notes?: string }
      | undefined
    expect(scalarItem?.id).toBe('other-plugin')
    expect(scalarItem?.notes).toBe('id: mcp-jimotable\n# jimotable:mcp:start\n')

    writeFileSync(
      dshPath,
      ['- insert:', '    - id: other-plugin', '      note: "id: mcp-jimotable"', ''].join('\n'),
      'utf8'
    )
    expect(injector.detect('dsh').installed).toBe(false)

    writeFileSync(
      dshPath,
      ['- insert:', '    - id: other-plugin', '      notes: >-', '        id: mcp-jimotable', ''].join(
        '\n'
      ),
      'utf8'
    )
    expect(injector.detect('dsh').installed).toBe(false)

    // A nested plugin config list is not a top-level insert target.
    writeFileSync(
      dshPath,
      [
        '- insert:',
        '    - id: other-plugin',
        '      config:',
        '        plugins:',
        '          - id: mcp-jimotable',
        ''
      ].join('\n'),
      'utf8'
    )
    expect(injector.detect('dsh').installed).toBe(false)
    expect(injector.remove('dsh').installed).toBe(false)
    const nested = readFileSync(dshPath, 'utf8')
    expect(nested).toContain('other-plugin')
    expect(nested).toContain('plugins:')
    expect(nested).toContain('- id: mcp-jimotable')
    const nestedEntries = parseDshSequence(nested) as unknown as Array<{
      insert: Array<{ id: string; config: { plugins: Array<{ id: string }> } }>
    }>
    expect(nestedEntries[0]?.insert[0]?.id).toBe('other-plugin')
    expect(nestedEntries[0]?.insert[0]?.config.plugins[0]?.id).toBe('mcp-jimotable')

    // A flow-style manual entry is still a real top-level patch target.
    writeFileSync(dshPath, '- insert: [{ id: mcp-jimotable, name: manual }]\n', 'utf8')
    expect(injector.detect('dsh').installed).toBe(true)
    expect(injector.remove('dsh').installed).toBe(false)
    expect(readFileSync(dshPath, 'utf8')).toBe('[]\n')
    expect(parseDshSequence(readFileSync(dshPath, 'utf8'))).toEqual([])

    writeFileSync(dshPath, ['# jimotable:mcp:start', '# jimotable:mcp:end', ''].join('\n'), 'utf8')
    expect(injector.detect('dsh').installed).toBe(false)
  })

  it('never lets an unclosed start marker consume unrelated entries', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const dshPath = join(homeDir, '.dsh', 'cordis.patch.yml')
    mkdirSync(join(homeDir, '.dsh'), { recursive: true })
    writeFileSync(
      dshPath,
      [
        '# jimotable:mcp:start',
        '- insert:',
        '    - id: other-plugin',
        "      name: '@example/other'",
        '# jimotable:mcp:end',
        ''
      ].join('\n'),
      'utf8'
    )
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.detect('dsh').installed).toBe(false)
    expect(injector.remove('dsh').installed).toBe(false)

    const cleaned = readFileSync(dshPath, 'utf8')
    expect(cleaned).toContain('- insert:')
    expect(cleaned).toContain('other-plugin')
    expect(cleaned).not.toContain('jimotable:mcp')
    expect(parseDshSequence(cleaned)).toHaveLength(1)

    writeFileSync(
      dshPath,
      ['# jimotable:mcp:start', '- insert:', '    - id: other-plugin', ''].join('\n'),
      'utf8'
    )
    expect(injector.detect('dsh').installed).toBe(false)
    injector.remove('dsh')
    expect(readFileSync(dshPath, 'utf8')).toContain('other-plugin')
    expect(readFileSync(dshPath, 'utf8')).not.toContain('jimotable:mcp')
  })

  it('reads and edits OpenClaw JSON5 configs through OPENCLAW_CONFIG_PATH', () => {
    const baseDir = createTempDirectory()
    const homeDir = join(baseDir, 'home')
    mkdirSync(homeDir, { recursive: true })
    const configPath = join(baseDir, 'custom', 'openclaw.json5')
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(
      configPath,
      [
        '// OpenClaw native JSON5',
        '/* block comments, trailing commas and unquoted keys are all native */',
        '{',
        "  theme: 'dark',",
        '  mcp: {',
        "    allowedTools: ['read',],",
        '    servers: {',
        "      other: { command: 'other-cli', args: ['serve'], }, // sibling server",
        '    },',
        '  },',
        '}',
        ''
      ].join('\n'),
      'utf8'
    )
    const injector = new AgentMcpConfigInjector({
      homeDir,
      serverCommand,
      env: { OPENCLAW_CONFIG_PATH: configPath }
    })
    expect(injector.getConfigPath('openclaw')).toBe(configPath)
    expect(injector.detect('openclaw').installed).toBe(false)

    expect(injector.inject('openclaw').installed).toBe(true)
    const injected = readFileSync(configPath, 'utf8')
    expect(injected).toContain('// OpenClaw native JSON5')
    expect(injected).toContain('/* block comments, trailing commas and unquoted keys are all native */')
    expect(injected).toContain('// sibling server')
    expect(injected).toContain("theme: 'dark'")
    expect(injected).toContain('allowedTools:')
    expect(injected).toContain('other-cli')
    expect(injected.split('"jimotable"')).toHaveLength(2)

    injector.inject('openclaw')
    expect(readFileSync(configPath, 'utf8').split('"jimotable"')).toHaveLength(2)
    expect(injector.detect('openclaw').installed).toBe(true)

    expect(injector.remove('openclaw').installed).toBe(false)
    const cleaned = readFileSync(configPath, 'utf8')
    expect(cleaned).not.toContain('jimotable')
    expect(cleaned).toContain('// OpenClaw native JSON5')
    expect(cleaned).toContain('// sibling server')
    expect(cleaned).toContain('other-cli')
    expect(cleaned).toContain("theme: 'dark'")
  })

  it('keeps a single mcp key when the quoted key uses a U+2028 line continuation', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const openclawPath = join(homeDir, '.openclaw', 'openclaw.json')
    mkdirSync(join(homeDir, '.openclaw'), { recursive: true })
    writeFileSync(
      openclawPath,
      [
        '{',
        '  "mc\\\u2028p": {',
        '    servers: {',
        '      other: { command: "other-cli" },',
        '    },',
        '  },',
        '}',
        ''
      ].join('\n'),
      'utf8'
    )
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.detect('openclaw').installed).toBe(false)

    expect(injector.inject('openclaw').installed).toBe(true)
    const injected = readFileSync(openclawPath, 'utf8')
    expect(injected.match(/servers\s*:/g) ?? []).toHaveLength(1)
    expect(hasJson5Entry(injected, ['mcp', 'servers'], 'other', openclawPath)).toBe(true)
    expect(hasJson5Entry(injected, ['mcp', 'servers'], 'jimotable', openclawPath)).toBe(true)

    expect(injector.remove('openclaw').installed).toBe(false)
    const cleaned = readFileSync(openclawPath, 'utf8')
    expect(cleaned.match(/servers\s*:/g) ?? []).toHaveLength(1)
    expect(hasJson5Entry(cleaned, ['mcp', 'servers'], 'other', openclawPath)).toBe(true)
    expect(hasJson5Entry(cleaned, ['mcp', 'servers'], 'jimotable', openclawPath)).toBe(false)
  })

  it('preserves literal U+2028 and U+2029 inside JSON5 quoted strings', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const openclawPath = join(homeDir, '.openclaw', 'openclaw.json')
    mkdirSync(join(homeDir, '.openclaw'), { recursive: true })
    const noteValue = 'first line\u2028second line\u2029third line'
    writeFileSync(
      openclawPath,
      [
        '{',
        `  note: "${noteValue}",`,
        '  mcp: {',
        '    servers: {',
        '      other: { command: "other-cli" },',
        '    },',
        '  },',
        '}',
        ''
      ].join('\n'),
      'utf8'
    )
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.detect('openclaw').installed).toBe(false)

    expect(injector.inject('openclaw').installed).toBe(true)
    const injected = readFileSync(openclawPath, 'utf8')
    expect(injected).toContain(noteValue)
    expect(injected).toContain('\u2028')
    expect(injected).toContain('\u2029')
    expect(hasJson5Entry(injected, ['mcp', 'servers'], 'other', openclawPath)).toBe(true)
    expect(hasJson5Entry(injected, ['mcp', 'servers'], 'jimotable', openclawPath)).toBe(true)

    expect(injector.remove('openclaw').installed).toBe(false)
    const cleaned = readFileSync(openclawPath, 'utf8')
    expect(cleaned).toContain(noteValue)
    expect(cleaned).not.toContain('jimotable')
    expect(hasJson5Entry(cleaned, ['mcp', 'servers'], 'other', openclawPath)).toBe(true)
  })

  it('normalizes OPENCLAW_CONFIG_PATH with tilde expansion and cwd-relative paths', () => {
    const baseDir = createTempDirectory()
    const homeDir = join(baseDir, 'home')
    mkdirSync(homeDir, { recursive: true })

    const tildeInjector = new AgentMcpConfigInjector({
      homeDir,
      serverCommand,
      env: { OPENCLAW_CONFIG_PATH: '~/.custom-openclaw/config.json5' }
    })
    expect(tildeInjector.getConfigPath('openclaw')).toBe(
      join(homeDir, '.custom-openclaw', 'config.json5')
    )

    const cwd = join(baseDir, 'workspace')
    const relativeInjector = new AgentMcpConfigInjector({
      homeDir,
      cwd,
      serverCommand,
      env: { OPENCLAW_CONFIG_PATH: 'relative-openclaw/config.json' }
    })
    expect(relativeInjector.getConfigPath('openclaw')).toBe(
      join(cwd, 'relative-openclaw', 'config.json')
    )
    expect(relativeInjector.inject('openclaw').installed).toBe(true)
    expect(readFileSync(join(cwd, 'relative-openclaw', 'config.json'), 'utf8')).toContain(
      'jimotable'
    )
  })

  it('resolves OPENCLAW_STATE_DIR when OPENCLAW_CONFIG_PATH is absent', () => {
    const baseDir = createTempDirectory()
    const homeDir = join(baseDir, 'home')
    mkdirSync(homeDir, { recursive: true })
    const stateDir = join(baseDir, 'openclaw-state')

    const stateInjector = new AgentMcpConfigInjector({
      homeDir,
      serverCommand,
      env: { OPENCLAW_STATE_DIR: stateDir }
    })
    const statePath = join(stateDir, 'openclaw.json')
    expect(stateInjector.getConfigPath('openclaw')).toBe(statePath)
    expect(stateInjector.inject('openclaw').installed).toBe(true)
    expect(readFileSync(statePath, 'utf8')).toContain('jimotable')
    expect(stateInjector.remove('openclaw').installed).toBe(false)

    const tildeInjector = new AgentMcpConfigInjector({
      homeDir,
      serverCommand,
      env: { OPENCLAW_STATE_DIR: '~/.openclaw-state' }
    })
    expect(tildeInjector.getConfigPath('openclaw')).toBe(
      join(homeDir, '.openclaw-state', 'openclaw.json')
    )

    const cwd = join(baseDir, 'workspace')
    const relativeInjector = new AgentMcpConfigInjector({
      homeDir,
      cwd,
      serverCommand,
      env: { OPENCLAW_STATE_DIR: 'relative-openclaw-state' }
    })
    expect(relativeInjector.getConfigPath('openclaw')).toBe(
      join(cwd, 'relative-openclaw-state', 'openclaw.json')
    )

    // An explicit config path always wins over the state directory.
    const explicitPath = join(baseDir, 'explicit', 'openclaw.json5')
    const precedenceInjector = new AgentMcpConfigInjector({
      homeDir,
      serverCommand,
      env: { OPENCLAW_CONFIG_PATH: explicitPath, OPENCLAW_STATE_DIR: stateDir }
    })
    expect(precedenceInjector.getConfigPath('openclaw')).toBe(explicitPath)
  })

  it('resolves Trae user configs per platform and prefers existing editions', () => {
    const baseDir = createTempDirectory()

    const darwinHome = join(baseDir, 'darwin-home')
    mkdirSync(darwinHome, { recursive: true })
    const darwinInjector = new AgentMcpConfigInjector({
      homeDir: darwinHome,
      platform: 'darwin',
      serverCommand
    })
    const darwinDefault = join(
      darwinHome,
      'Library',
      'Application Support',
      'Trae',
      'User',
      'mcp.json'
    )
    expect(darwinInjector.getConfigPath('trae')).toBe(darwinDefault)
    expect(darwinInjector.inject('trae').installed).toBe(true)
    expect(readFileSync(darwinDefault, 'utf8')).toContain('jimotable')

    const cnHome = join(baseDir, 'cn-home')
    mkdirSync(join(cnHome, 'Library', 'Application Support', 'Trae CN', 'User'), {
      recursive: true
    })
    const cnPath = join(cnHome, 'Library', 'Application Support', 'Trae CN', 'User', 'mcp.json')
    writeFileSync(cnPath, '{"mcpServers":{"other":{"command":"other"}}}\n', 'utf8')
    const cnInjector = new AgentMcpConfigInjector({
      homeDir: cnHome,
      platform: 'darwin',
      serverCommand
    })
    expect(cnInjector.getConfigPath('trae')).toBe(cnPath)
    expect(cnInjector.inject('trae').installed).toBe(true)
    expect(JSON.parse(readFileSync(cnPath, 'utf8'))).toMatchObject({
      mcpServers: { other: { command: 'other' }, jimotable: { command: serverCommand.command } }
    })

    const appData = join(baseDir, 'appdata')
    const winInjector = new AgentMcpConfigInjector({
      homeDir: join(baseDir, 'win-home'),
      platform: 'win32',
      serverCommand,
      env: { APPDATA: appData }
    })
    expect(winInjector.getConfigPath('trae')).toBe(join(appData, 'Trae', 'User', 'mcp.json'))

    const linuxHome = join(baseDir, 'linux-home')
    mkdirSync(linuxHome, { recursive: true })
    const linuxInjector = new AgentMcpConfigInjector({
      homeDir: linuxHome,
      platform: 'linux',
      serverCommand
    })
    expect(linuxInjector.getConfigPath('trae')).toBe(
      join(linuxHome, '.config', 'Trae', 'User', 'mcp.json')
    )

    // Project-level ~/.trae/mcp.json is no longer part of user-scoped resolution.
    const projectHome = join(baseDir, 'project-home')
    mkdirSync(join(projectHome, '.trae'), { recursive: true })
    writeFileSync(join(projectHome, '.trae', 'mcp.json'), '{}\n', 'utf8')
    expect(
      new AgentMcpConfigInjector({ homeDir: projectHome, platform: 'linux', serverCommand })
        .getConfigPath('trae')
    ).toBe(join(projectHome, '.config', 'Trae', 'User', 'mcp.json'))

    // A Trae CN user directory without mcp.json is enough to pick the CN edition.
    const cnDirOnlyHome = join(baseDir, 'cn-dir-only-home')
    const cnDirOnlyUser = join(cnDirOnlyHome, '.config', 'Trae CN', 'User')
    mkdirSync(cnDirOnlyUser, { recursive: true })
    const cnDirOnlyInjector = new AgentMcpConfigInjector({
      homeDir: cnDirOnlyHome,
      platform: 'linux',
      serverCommand
    })
    const cnDirOnlyStatus = cnDirOnlyInjector.detect('trae')
    expect(cnDirOnlyStatus.configFileExists).toBe(false)
    expect(cnDirOnlyStatus.detected).toBe(true)
    expect(cnDirOnlyStatus.configPath).toBe(join(cnDirOnlyUser, 'mcp.json'))
    expect(cnDirOnlyInjector.inject('trae').installed).toBe(true)
    expect(readFileSync(join(cnDirOnlyUser, 'mcp.json'), 'utf8')).toContain('jimotable')
    expect(existsSync(join(cnDirOnlyHome, '.config', 'Trae', 'User', 'mcp.json'))).toBe(false)

    // Linux honors XDG_CONFIG_HOME, including tilde and cwd-relative values.
    const xdgBase = join(baseDir, 'xdg-config')
    const xdgInjector = new AgentMcpConfigInjector({
      homeDir: linuxHome,
      platform: 'linux',
      serverCommand,
      env: { XDG_CONFIG_HOME: xdgBase }
    })
    expect(xdgInjector.getConfigPath('trae')).toBe(join(xdgBase, 'Trae', 'User', 'mcp.json'))
    expect(xdgInjector.inject('trae').installed).toBe(true)
    expect(readFileSync(join(xdgBase, 'Trae', 'User', 'mcp.json'), 'utf8')).toContain('jimotable')

    const xdgTildeInjector = new AgentMcpConfigInjector({
      homeDir: linuxHome,
      platform: 'linux',
      serverCommand,
      env: { XDG_CONFIG_HOME: '~/.custom-xdg' }
    })
    expect(xdgTildeInjector.getConfigPath('trae')).toBe(
      join(linuxHome, '.custom-xdg', 'Trae', 'User', 'mcp.json')
    )

    const xdgCwd = join(baseDir, 'xdg-cwd')
    const xdgRelativeInjector = new AgentMcpConfigInjector({
      homeDir: linuxHome,
      cwd: xdgCwd,
      platform: 'linux',
      serverCommand,
      env: { XDG_CONFIG_HOME: 'relative-xdg' }
    })
    expect(xdgRelativeInjector.getConfigPath('trae')).toBe(
      join(xdgCwd, 'relative-xdg', 'Trae', 'User', 'mcp.json')
    )
  })

  it('prefers ~/.codebuddy/.mcp.json and preserves strict JSONC comments', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.codebuddy'), { recursive: true })
    const modernPath = join(homeDir, '.codebuddy', '.mcp.json')
    const legacyPath = join(homeDir, '.codebuddy', 'mcp.json')
    const comments = [
      '// CodeBuddy active config',
      '/* block comment before servers */',
      '// sibling server',
      '// standalone comment before legacy sibling',
      '// trailing note inside root',
      '// trailing server note'
    ]
    writeFileSync(
      modernPath,
      [
        '// CodeBuddy active config',
        '{',
        '  /* block comment before servers */',
        '  "mcpServers": {',
        '    "other": { "command": "other-cli", "args": [] }, // sibling server',
        '    // standalone comment before legacy sibling',
        '    "legacy-sibling": { "command": "legacy-cli" } // trailing server note',
        '  },',
        '  // trailing note inside root',
        '}',
        ''
      ].join('\n'),
      'utf8'
    )
    writeFileSync(legacyPath, '{"mcpServers":{"legacy":{"command":"legacy"}}}\n', 'utf8')

    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.getConfigPath('codebuddy')).toBe(modernPath)
    expect(injector.detect('codebuddy').installed).toBe(false)
    expect(injector.inject('codebuddy').installed).toBe(true)

    const injected = readFileSync(modernPath, 'utf8')
    for (const comment of comments) {
      expect(injected).toContain(comment)
    }
    expect(injected).toContain('other-cli')
    expect(injected).toContain('legacy-cli')
    expect(injected).toContain('jimotable')
    expect(readFileSync(legacyPath, 'utf8')).toContain('legacy')

    expect(injector.remove('codebuddy').installed).toBe(false)
    const cleaned = readFileSync(modernPath, 'utf8')
    expect(cleaned).not.toContain('jimotable')
    for (const comment of comments) {
      expect(cleaned).toContain(comment)
    }
    expect(cleaned).toContain('other-cli')
    expect(cleaned).toContain('legacy-cli')
    expect(hasJson5Entry(cleaned, ['mcpServers'], 'other', modernPath)).toBe(true)
    expect(hasJson5Entry(cleaned, ['mcpServers'], 'legacy-sibling', modernPath)).toBe(true)

    rmSync(modernPath)
    expect(injector.getConfigPath('codebuddy')).toBe(legacyPath)
    rmSync(legacyPath)
    expect(injector.getConfigPath('codebuddy')).toBe(modernPath)
  })

  it('uses the legacy ~/.codebuddy.json when the ~/.codebuddy configs are absent', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(homeDir, { recursive: true })
    const legacyRootPath = join(homeDir, '.codebuddy.json')
    writeFileSync(
      legacyRootPath,
      '{"mcpServers":{"legacy":{"command":"legacy-cli","args":[]}}}\n',
      'utf8'
    )

    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.getConfigPath('codebuddy')).toBe(legacyRootPath)
    expect(injector.inject('codebuddy').installed).toBe(true)
    const injected = JSON.parse(readFileSync(legacyRootPath, 'utf8')) as {
      mcpServers: Record<string, { command: string; args: string[] }>
    }
    expect(injected.mcpServers.jimotable).toEqual({
      command: serverCommand.command,
      args: serverCommand.args
    })
    expect(injected.mcpServers.legacy).toEqual({ command: 'legacy-cli', args: [] })
    expect(existsSync(join(homeDir, '.codebuddy', '.mcp.json'))).toBe(false)

    expect(injector.remove('codebuddy').installed).toBe(false)
    const cleaned = JSON.parse(readFileSync(legacyRootPath, 'utf8')) as {
      mcpServers: Record<string, unknown>
    }
    expect(cleaned.mcpServers.jimotable).toBeUndefined()
    expect(cleaned.mcpServers.legacy).toBeDefined()
  })

  it('decodes escaped JSON5 identifiers and edits the last duplicate key', () => {
    const escaped = '{ mc\\u0070: { servers: { other: { command: "x" } } } }'
    expect(hasJson5Entry(escaped, ['mcp', 'servers'], 'jimotable', 'codebuddy.json5')).toBe(false)
    const escapedUpdated = upsertJson5Entry(
      escaped,
      ['mcp', 'servers'],
      'jimotable',
      { command: 'jimo', args: [] },
      'codebuddy.json5'
    )
    expect(escapedUpdated.match(/mc\\u0070/g) ?? []).toHaveLength(1)
    expect(escapedUpdated).not.toMatch(/(^|[{,\s])mcp\s*:/)
    expect(hasJson5Entry(escapedUpdated, ['mcp', 'servers'], 'jimotable', 'codebuddy.json5')).toBe(
      true
    )

    const duplicates =
      '{ "mcpServers": { "jimotable": { "command": "first" }, "jimotable": { "command": "second" } } }'
    expect(hasJson5Entry(duplicates, ['mcpServers'], 'jimotable', 'codebuddy.json5')).toBe(true)
    const replaced = upsertJson5Entry(
      duplicates,
      ['mcpServers'],
      'jimotable',
      { command: 'last' },
      'codebuddy.json5'
    )
    expect(replaced).toContain('"first"')
    expect(replaced).toContain('"last"')
    expect(replaced).not.toContain('"second"')
    expect(replaced.indexOf('"first"')).toBeLessThan(replaced.indexOf('"last"'))

    const removed = removeJson5Entry(
      replaced,
      ['mcpServers'],
      'jimotable',
      'codebuddy.json5'
    ) as string
    expect(hasJson5Entry(removed, ['mcpServers'], 'jimotable', 'codebuddy.json5')).toBe(false)
    expect(removed).not.toContain('"first"')
  })

  it('accepts CR-terminated comments and rejects leading-zero decimal numbers', () => {
    const crText = '{ // first comment\r"alpha": 1, // second comment\r"beta": 2 }'
    expect(hasJson5Entry(crText, [], 'alpha', 'config.json5')).toBe(true)
    const updated = upsertJson5Entry(
      crText,
      [],
      'jimotable',
      { command: 'jimo' },
      'config.json5'
    )
    expect(updated).toContain('// first comment\r')
    expect(updated).toContain('// second comment\r')
    expect(hasJson5Entry(updated, [], 'jimotable', 'config.json5')).toBe(true)

    expectStorageError(() =>
      upsertJson5Entry('{ "value": 01 }', [], 'jimotable', {}, 'config.json5')
    )
    expectStorageError(() =>
      upsertJson5Entry('{ "value": -01 }', [], 'jimotable', {}, 'config.json5')
    )
    expect(() =>
      upsertJson5Entry('{ "value": 0x1F }', [], 'jimotable', {}, 'config.json5')
    ).not.toThrow()
  })

  it('treats U+2028 and U+2029 as JSON5 line terminators', () => {
    for (const terminator of ['\u2028', '\u2029']) {
      const commented = `{ // leading comment${terminator}"alpha": 1 }`
      expect(hasJson5Entry(commented, [], 'alpha', 'config.json5')).toBe(true)
      const continued = `{ "mc\\${terminator}p": { servers: { other: {} } } }`
      expect(hasJson5Entry(continued, ['mcp', 'servers'], 'other', 'config.json5')).toBe(true)
      const updated = upsertJson5Entry(
        continued,
        ['mcp', 'servers'],
        'jimotable',
        { command: 'jimo' },
        'config.json5'
      )
      expect(updated.match(/servers\s*:/g) ?? []).toHaveLength(1)
      expect(hasJson5Entry(updated, ['mcp', 'servers'], 'other', 'config.json5')).toBe(true)
      expect(hasJson5Entry(updated, ['mcp', 'servers'], 'jimotable', 'config.json5')).toBe(true)
    }
  })

  it('preserves JSON5 comments across insert and remove', () => {
    const empty = upsertJson5Entry(
      '{ /* keep me */ }',
      [],
      'jimotable',
      { command: 'jimo' },
      'config.json5'
    )
    expect(empty).toContain('/* keep me */')
    const emptyRemoved = removeJson5Entry(empty, [], 'jimotable', 'config.json5') as string
    expect(emptyRemoved).toContain('/* keep me */')

    const only = removeJson5Entry(
      '{ /* before */ "jimotable": {} /* after */ }',
      [],
      'jimotable',
      'config.json5'
    ) as string
    expect(only).toContain('/* before */')
    expect(only).toContain('/* after */')
    expect(hasJson5Entry(only, [], 'jimotable', 'config.json5')).toBe(false)

    const firstRemoved = removeJson5Entry(
      [
        '{',
        '  // before first',
        '  "jimotable": {},',
        '  // before last',
        '  "last": 1 // inline last',
        '}'
      ].join('\n'),
      [],
      'jimotable',
      'config.json5'
    ) as string
    expect(firstRemoved).toContain('// before last')
    expect(firstRemoved).toContain('// inline last')
    expect(hasJson5Entry(firstRemoved, [], 'last', 'config.json5')).toBe(true)

    const lastRemoved = removeJson5Entry(
      [
        '{',
        '  "first": 1, // inline first',
        '  // before jimotable',
        '  "jimotable": {}',
        '}'
      ].join('\n'),
      [],
      'jimotable',
      'config.json5'
    ) as string
    expect(lastRemoved).toContain('// inline first')
    expect(lastRemoved).toContain('// before jimotable')
    expect(hasJson5Entry(lastRemoved, [], 'first', 'config.json5')).toBe(true)
  })

  it('ignores directories named like config files and regular files named like config dirs', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.cursor', 'mcp.json'), { recursive: true })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    const cursor = injector.detect('cursor')
    expect(cursor.configFileExists).toBe(false)
    expect(cursor.installed).toBe(false)

    const qwenHome = join(createTempDirectory(), 'qwen-home')
    mkdirSync(qwenHome, { recursive: true })
    writeFileSync(join(qwenHome, '.qwen'), 'not a directory\n', 'utf8')
    const qwenInjector = new AgentMcpConfigInjector({ homeDir: qwenHome, serverCommand })
    const qwen = qwenInjector.detect('qwen-code')
    expect(qwen.configFileExists).toBe(false)
    expect(qwen.detected).toBe(false)
    expect(qwen.installed).toBe(false)

    const customHome = join(createTempDirectory(), 'custom-home')
    mkdirSync(customHome, { recursive: true })
    const customInjector = new AgentMcpConfigInjector({
      homeDir: customHome,
      serverCommand,
      configMap: { cursor: join(customHome, 'custom-cursor.json') }
    })
    expect(customInjector.detect('cursor').detected).toBe(false)
  })

  it('normalizes DSH_HOME and KIMI_CODE_HOME through homeDir and cwd', () => {
    const baseDir = createTempDirectory()
    const homeDir = join(baseDir, 'home')
    mkdirSync(homeDir, { recursive: true })

    const tildeInjector = new AgentMcpConfigInjector({
      homeDir,
      serverCommand,
      env: { DSH_HOME: '~/.custom-dsh' }
    })
    expect(tildeInjector.getConfigPath('dsh')).toBe(
      join(homeDir, '.custom-dsh', 'cordis.patch.yml')
    )
    expect(tildeInjector.inject('dsh').installed).toBe(true)
    expect(readFileSync(join(homeDir, '.custom-dsh', 'cordis.patch.yml'), 'utf8')).toContain(
      'mcp-jimotable'
    )

    const cwd = join(baseDir, 'workspace')
    const relativeInjector = new AgentMcpConfigInjector({
      homeDir,
      cwd,
      serverCommand,
      env: { DSH_HOME: './relative-dsh' }
    })
    expect(relativeInjector.getConfigPath('dsh')).toBe(
      join(cwd, 'relative-dsh', 'cordis.patch.yml')
    )

    const kimiInjector = new AgentMcpConfigInjector({
      homeDir,
      cwd,
      serverCommand,
      env: { KIMI_CODE_HOME: '~/.custom-kimi' }
    })
    expect(kimiInjector.getConfigPath('kimi-code')).toBe(
      join(homeDir, '.custom-kimi', 'mcp.json')
    )
  })

  it('preserves symlinked config files when injecting and removing', () => {
    if (process.platform === 'win32') {
      return
    }
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(homeDir, { recursive: true })
    const targetPath = join(homeDir, 'targets', 'claude.json')
    mkdirSync(dirname(targetPath), { recursive: true })
    writeFileSync(targetPath, '{"theme":"dark"}\n', 'utf8')
    const linkPath = join(homeDir, '.claude.json')
    symlinkSync(targetPath, linkPath)

    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.detect('claude-code').configFileExists).toBe(true)
    expect(injector.inject('claude-code').installed).toBe(true)
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true)
    const injected = JSON.parse(readFileSync(targetPath, 'utf8')) as {
      theme: string
      mcpServers: Record<string, unknown>
    }
    expect(injected.theme).toBe('dark')
    expect(injected.mcpServers.jimotable).toEqual({
      command: serverCommand.command,
      args: serverCommand.args
    })

    expect(injector.remove('claude-code').installed).toBe(false)
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true)
    const cleaned = JSON.parse(readFileSync(targetPath, 'utf8')) as {
      theme: string
      mcpServers: Record<string, unknown>
    }
    expect(cleaned.theme).toBe('dark')
    expect(cleaned.mcpServers.jimotable).toBeUndefined()
  })

  it('writes through multi-hop dangling symlink chains and preserves every link', () => {
    if (process.platform === 'win32') {
      return
    }
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, 'targets'), { recursive: true })
    const finalPath = join(homeDir, 'targets', 'absent.json')
    const sharedPath = join(homeDir, 'targets', 'shared.json')
    symlinkSync('absent.json', sharedPath)
    const linkPath = join(homeDir, '.claude.json')
    symlinkSync(join('targets', 'shared.json'), linkPath)

    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.inject('claude-code').installed).toBe(true)
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true)
    expect(lstatSync(sharedPath).isSymbolicLink()).toBe(true)
    expect(existsSync(finalPath)).toBe(true)
    const injected = JSON.parse(readFileSync(finalPath, 'utf8')) as {
      mcpServers: Record<string, unknown>
    }
    expect(injected.mcpServers.jimotable).toEqual({
      command: serverCommand.command,
      args: serverCommand.args
    })

    expect(injector.remove('claude-code').installed).toBe(false)
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true)
    expect(lstatSync(sharedPath).isSymbolicLink()).toBe(true)
    const cleaned = JSON.parse(readFileSync(finalPath, 'utf8')) as {
      mcpServers: Record<string, unknown>
    }
    expect(cleaned.mcpServers.jimotable).toBeUndefined()
  })

  it('resolves relative symlink targets against the physical parent directory', () => {
    if (process.platform === 'win32') {
      return
    }
    const homeDir = join(createTempDirectory(), 'home')
    const storeNested = join(homeDir, 'store', 'nested')
    mkdirSync(storeNested, { recursive: true })
    symlinkSync(join('store', 'nested'), join(homeDir, '.cursor'))

    const storedPath = join(homeDir, 'store', 'shared.json')
    writeFileSync(storedPath, '{"mcpServers":{"stored":{"command":"stored-cli"}}}\n', 'utf8')
    symlinkSync(join('..', 'shared.json'), join(storeNested, 'mcp.json'))

    const homePath = join(homeDir, 'shared.json')
    const homeBytes = '{"mcpServers":{"homeOnly":{"command":"home-cli"}}}\n'
    writeFileSync(homePath, homeBytes, 'utf8')

    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.detect('cursor').installed).toBe(false)
    expect(injector.inject('cursor').installed).toBe(true)

    const stored = JSON.parse(readFileSync(storedPath, 'utf8')) as {
      mcpServers: Record<string, unknown>
    }
    expect(stored.mcpServers.stored).toEqual({ command: 'stored-cli' })
    expect(stored.mcpServers.jimotable).toEqual({
      command: serverCommand.command,
      args: serverCommand.args
    })
    expect(readFileSync(homePath, 'utf8')).toBe(homeBytes)
    expect(lstatSync(join(homeDir, '.cursor')).isSymbolicLink()).toBe(true)
    expect(lstatSync(join(storeNested, 'mcp.json')).isSymbolicLink()).toBe(true)
  })

  it('resolves alias/.. symlink targets physically when the config target exists', () => {
    if (process.platform === 'win32') {
      return
    }
    const homeDir = join(createTempDirectory(), 'home')
    const cursorDir = join(homeDir, '.cursor')
    const storeNested = join(homeDir, 'store', 'nested')
    mkdirSync(cursorDir, { recursive: true })
    mkdirSync(storeNested, { recursive: true })
    symlinkSync(join('..', 'store', 'nested'), join(cursorDir, 'alias'))

    const storedPath = join(homeDir, 'store', 'shared.json')
    writeFileSync(storedPath, '{"mcpServers":{"stored":{"command":"stored-cli"}}}\n', 'utf8')
    // The literal `alias/..` must be applied to the resolved alias directory.
    symlinkSync('alias/../shared.json', join(cursorDir, 'mcp.json'))

    const decoyPath = join(cursorDir, 'shared.json')
    const decoyBytes = '{"mcpServers":{"decoy":{"command":"decoy-cli"}}}\n'
    writeFileSync(decoyPath, decoyBytes, 'utf8')

    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.detect('cursor').installed).toBe(false)
    expect(injector.inject('cursor').installed).toBe(true)

    const stored = JSON.parse(readFileSync(storedPath, 'utf8')) as {
      mcpServers: Record<string, unknown>
    }
    expect(stored.mcpServers.stored).toEqual({ command: 'stored-cli' })
    expect(stored.mcpServers.jimotable).toEqual({
      command: serverCommand.command,
      args: serverCommand.args
    })
    expect(readFileSync(decoyPath, 'utf8')).toBe(decoyBytes)
    expect(lstatSync(join(cursorDir, 'mcp.json')).isSymbolicLink()).toBe(true)
    expect(lstatSync(join(cursorDir, 'alias')).isSymbolicLink()).toBe(true)
  })

  it('resolves alias/.. dangling symlink targets physically before writing', () => {
    if (process.platform === 'win32') {
      return
    }
    const homeDir = join(createTempDirectory(), 'home')
    const cursorDir = join(homeDir, '.cursor')
    mkdirSync(cursorDir, { recursive: true })
    mkdirSync(join(homeDir, 'store', 'nested'), { recursive: true })
    symlinkSync(join('..', 'store', 'nested'), join(cursorDir, 'alias'))
    symlinkSync('alias/../shared.json', join(cursorDir, 'mcp.json'))

    const decoyPath = join(cursorDir, 'shared.json')
    const decoyBytes = '{"mcpServers":{"decoy":{"command":"decoy-cli"}}}\n'
    writeFileSync(decoyPath, decoyBytes, 'utf8')

    const storedPath = join(homeDir, 'store', 'shared.json')
    expect(existsSync(storedPath)).toBe(false)

    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    expect(injector.inject('cursor').installed).toBe(true)

    expect(existsSync(storedPath)).toBe(true)
    const stored = JSON.parse(readFileSync(storedPath, 'utf8')) as {
      mcpServers: Record<string, unknown>
    }
    expect(stored.mcpServers.jimotable).toEqual({
      command: serverCommand.command,
      args: serverCommand.args
    })
    expect(readFileSync(decoyPath, 'utf8')).toBe(decoyBytes)
    expect(lstatSync(join(cursorDir, 'mcp.json')).isSymbolicLink()).toBe(true)
    expect(lstatSync(join(cursorDir, 'alias')).isSymbolicLink()).toBe(true)
  })

  it('rejects circular symlink chains with STORAGE_ERROR', () => {
    if (process.platform === 'win32') {
      return
    }
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(homeDir, { recursive: true })
    const first = join(homeDir, 'loop-a.json')
    const second = join(homeDir, 'loop-b.json')
    symlinkSync('loop-b.json', first)
    symlinkSync('loop-a.json', second)
    const injector = new AgentMcpConfigInjector({
      homeDir,
      serverCommand,
      configMap: { 'claude-code': first }
    })
    expectStorageError(() => injector.inject('claude-code'))
  })

  it('cleans up temporary files when the final rename fails', () => {
    const homeDir = join(createTempDirectory(), 'home')
    const configAsDirectory = join(homeDir, 'config-as-directory')
    mkdirSync(configAsDirectory, { recursive: true })
    const injector = new AgentMcpConfigInjector({
      homeDir,
      serverCommand,
      configMap: { cursor: configAsDirectory }
    })
    expectStorageError(() => injector.inject('cursor'))
    const leftovers = readdirSync(homeDir).filter((name) => name.includes('.tmp-'))
    expect(leftovers).toEqual([])
  })

  it('wraps write failures in STORAGE_ERROR', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.claude.json'), { recursive: true })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    let thrown: unknown
    try {
      injector.inject('claude-code')
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(JimoError)
    expect((thrown as JimoError).code).toBe('STORAGE_ERROR')
  })
})

describe('JimoTable MCP local tabular files', () => {
  async function connectLocalServer(
    core: BackendCore,
    options: { allowLocalFilePaths?: boolean } = {}
  ): Promise<Client> {
    activeServer = createJimoMcpServer(core, options)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    activeClient = new Client({ name: 'jimotable-local-files', version: '1.0.0' })
    await activeServer.connect(serverTransport)
    await activeClient.connect(clientTransport)
    return activeClient
  }

  async function createFileFixture(core: BackendCore) {
    const base = await core.engine.createBase({ displayName: '本地文件' })
    const table = await core.engine.createTable({
      baseId: base.baseId,
      displayName: '联系人'
    })
    const title = await core.engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '标题',
      fieldType: 'short_text'
    })
    const amount = await core.engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '数量',
      fieldType: 'integer'
    })
    return { base, table, title, amount }
  }

  it('previews/imports a local CSV path and exports a filtered subset to a nested XLSX path', async () => {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    cores.push(core)
    const client = await connectLocalServer(core, { allowLocalFilePaths: true })
    const fixture = await createFileFixture(core)

    const csvPath = join(directory, 'people.CSV')
    writeFileSync(csvPath, '标题,数量\n甲,1\n乙,2\n', 'utf8')

    const preview = await callTool(client, 'jimo_preview_tabular_import', { filePath: csvPath })
    expect(preview.headers).toEqual(['标题', '数量'])
    expect(preview.totalRowsEstimate).toBe(2)

    const imported = await callTool(client, 'jimo_execute_tabular_import', {
      baseId: fixture.base.baseId,
      tableId: fixture.table.tableId,
      filePath: csvPath,
      mappings: [
        { sourceHeader: '标题', targetFieldId: fixture.title.fieldId },
        { sourceHeader: '数量', targetFieldId: fixture.amount.fieldId }
      ]
    })
    expect(imported.insertedCount).toBe(2)

    const outputPath = join(directory, 'nested', 'filtered.XLSX')
    const exported = await callTool(client, 'jimo_export_tabular', {
      baseId: fixture.base.baseId,
      tableId: fixture.table.tableId,
      outputPath,
      query: {
        filter: {
          kind: 'predicate',
          fieldId: fixture.amount.fieldId,
          operator: 'EQ',
          value: { type: 'INTEGER', value: 2 }
        }
      },
      fieldIds: [fixture.title.fieldId]
    })
    expect(exported.rowCount).toBe(1)
    expect(exported).not.toHaveProperty('bytesBase64')
    expect(exported.outputPath).toBe(outputPath)
    expect(exported.format).toBe('xlsx')
    expect(typeof exported.byteLength).toBe('number')

    const parsed = await core.engine.previewTabularImport(
      'xlsx',
      readFileSync(outputPath).toString('base64')
    )
    expect(parsed.headers).toEqual(['标题'])
    expect(parsed.sampleRows[0]?.['标题']).toBe('乙')
  })

  it('rejects relative file paths and refuses to overwrite without permission', async () => {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    cores.push(core)
    const client = await connectLocalServer(core, { allowLocalFilePaths: true })
    const fixture = await createFileFixture(core)

    await expect(
      callTool(client, 'jimo_preview_tabular_import', { filePath: 'relative/people.csv' })
    ).rejects.toThrow(/absolute path/)

    const csvPath = join(directory, 'people.csv')
    writeFileSync(csvPath, '标题,数量\n甲,1\n', 'utf8')
    const outputPath = join(directory, 'people-export.csv')
    await callTool(client, 'jimo_export_tabular', {
      baseId: fixture.base.baseId,
      tableId: fixture.table.tableId,
      outputPath
    })
    await expect(
      callTool(client, 'jimo_export_tabular', {
        baseId: fixture.base.baseId,
        tableId: fixture.table.tableId,
        outputPath,
        overwrite: false
      })
    ).rejects.toThrow(/already exists/)

    if (process.platform !== 'win32') {
      // A dangling symlink is invisible to existsSync but must still conflict.
      const danglingLink = join(directory, 'dangling-export.csv')
      symlinkSync(join(directory, 'missing-output-target.csv'), danglingLink)
      await expect(
        callTool(client, 'jimo_export_tabular', {
          baseId: fixture.base.baseId,
          tableId: fixture.table.tableId,
          outputPath: danglingLink,
          overwrite: false
        })
      ).rejects.toThrow(/already exists/)
    }
  })

  it('rejects files above the 50 MiB import budget', async () => {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    cores.push(core)
    const client = await connectLocalServer(core, { allowLocalFilePaths: true })

    const csvPath = join(directory, 'oversized.csv')
    writeFileSync(csvPath, '标题\n甲\n', 'utf8')
    truncateSync(csvPath, 50 * 1024 * 1024 + 1)

    await expect(
      callTool(client, 'jimo_preview_tabular_import', { filePath: csvPath })
    ).rejects.toThrow(/50 MiB/)
  })

  it('denies local file paths when the MCP server is not loopback-scoped', async () => {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    cores.push(core)
    const client = await connectLocalServer(core)
    const csvPath = join(directory, 'people.csv')
    writeFileSync(csvPath, '标题,数量\n甲,1\n', 'utf8')

    await expect(
      callTool(client, 'jimo_preview_tabular_import', { filePath: csvPath })
    ).rejects.toThrow(/loopback_required/)
    await expect(
      callTool(client, 'jimo_export_tabular', {
        baseId: 'base_missing',
        tableId: 'tbl_missing',
        outputPath: join(directory, 'blocked.csv')
      })
    ).rejects.toThrow(/FORBIDDEN/)
  })
})
