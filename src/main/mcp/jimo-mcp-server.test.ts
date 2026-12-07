import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { afterEach, describe, expect, it } from 'vitest'
import type { CatalogBase, CatalogField, CatalogTable } from '@shared/catalog/catalog-types'
import { BackendCore } from '../backend/core-runtime'
import {
  AgentMcpConfigInjector,
  type McpServerCommand
} from './agent-mcp-config-injector'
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
