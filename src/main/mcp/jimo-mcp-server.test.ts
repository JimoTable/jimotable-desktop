import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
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
import {
  MAX_GALLERY_CARD_FIELDS,
  MAX_KANBAN_CARD_FIELDS,
  MAX_NAMED_VIEW_FIELD_ORDER,
  type CatalogBase,
  type CatalogField,
  type CatalogTable,
  type NamedView
} from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import { QUERY_DSL_LIMITS } from '@shared/query-dsl/query-dsl-types'
import { MCP_CLIENT_AGENTS } from '@shared/runtime-config/access-config-types'
import type { WorkspaceChangeEvent } from '@shared/rpc/workspace-change-event'
import { BackendCore } from '../backend/core-runtime'
import { namedViewConfigSchema } from './mcp-tool-schemas'
import {
  AgentMcpConfigInjector,
  type McpServerCommand
} from './agent-mcp-config-injector'
import { assertValidCodexToml, decodeTomlBasicString } from './codex-toml-config'
import {
  hasJson5Entry,
  readJson5Entry,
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
      'jimo_list_record_backlinks',
      'jimo_search_base_records',
      'jimo_reorder_table',
      'jimo_duplicate_table',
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

describe('JimoTable MCP strict schemas and named views', () => {
  async function connectCore(): Promise<{
    core: BackendCore
    client: Client
  }> {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    cores.push(core)
    activeServer = createJimoMcpServer(core)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    activeClient = new Client({ name: 'jimotable-strict-schemas', version: '1.0.0' })
    await activeServer.connect(serverTransport)
    await activeClient.connect(clientTransport)
    return { core, client: activeClient }
  }

  async function createFixture(core: BackendCore): Promise<{
    base: CatalogBase
    table: CatalogTable
    field: CatalogField
  }> {
    const base = await core.engine.createBase({ displayName: 'Schema Base' })
    const table = await core.engine.createTable({
      baseId: base.baseId,
      displayName: 'Schema Table'
    })
    const field = await core.engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Name',
      fieldType: 'short_text'
    })
    return { base, table, field }
  }

  it('serializes every tools/list input schema as a valid JSON object schema', async () => {
    const { client } = await connectCore()
    const listed = await client.listTools()
    expect(listed.tools.length).toBeGreaterThanOrEqual(20)
    for (const tool of listed.tools) {
      const schema = tool.inputSchema as { type?: string; properties?: unknown }
      expect(schema, tool.name).toBeTypeOf('object')
      expect(schema.type, tool.name).toBe('object')
      expect(schema.properties, tool.name).toBeTypeOf('object')
    }

    const byName = new Map(listed.tools.map((tool) => [tool.name, tool]))
    const queryTool = byName.get('jimo_query_records')
    if (!queryTool) {
      throw new Error('Expected jimo_query_records in tools/list')
    }
    const queryProperties = (
      queryTool.inputSchema as {
        properties?: Record<string, { properties?: Record<string, unknown> }>
      }
    ).properties
    expect(queryProperties?.query?.properties).toMatchObject({
      filter: expect.anything(),
      limit: expect.anything(),
      offset: expect.anything()
    })
    const changeSetTool = byName.get('jimo_commit_changeset')
    if (!changeSetTool) {
      throw new Error('Expected jimo_commit_changeset in tools/list')
    }
    const changeSetProperties = (
      changeSetTool.inputSchema as {
        properties?: Record<string, { properties?: Record<string, unknown> }>
      }
    ).properties
    expect(changeSetProperties?.request?.properties).toMatchObject({
      operations: expect.anything(),
      provenance: expect.anything()
    })
    for (const viewTool of ['jimo_list_views', 'jimo_save_view', 'jimo_delete_view']) {
      expect(byName.has(viewTool)).toBe(true)
    }
  })

  it('rejects invalid query and changeset payloads before touching the engine', async () => {
    const { core, client } = await connectCore()
    const { base, table } = await createFixture(core)

    const invalidQuery = await client.callTool({
      name: 'jimo_query_records',
      arguments: { baseId: base.baseId, tableId: table.tableId, query: { limit: 0 } }
    })
    expect(invalidQuery.isError).toBe(true)

    const invalidChangeset = await client.callTool({
      name: 'jimo_commit_changeset',
      arguments: {
        baseId: base.baseId,
        tableId: table.tableId,
        request: { operations: [] }
      }
    })
    expect(invalidChangeset.isError).toBe(true)

    const invalidOperation = await client.callTool({
      name: 'jimo_commit_changeset',
      arguments: {
        baseId: base.baseId,
        tableId: table.tableId,
        request: { operations: [{ kind: 'CREATE' }] }
      }
    })
    expect(invalidOperation.isError).toBe(true)
  })

  it('searches base records through jimo_search_base_records and validates bounds', async () => {
    const { core, client } = await connectCore()
    const { base, table, field } = await createFixture(core)
    const created = await core.engine.commitChangeSet(base.baseId, table.tableId, {
      operations: [
        { kind: 'CREATE', fields: { [field.fieldId]: 'MCP searchable record' } },
        { kind: 'CREATE', fields: { [field.fieldId]: 'unrelated row' } }
      ]
    })
    const matchedId = created.records[0]?.id

    const result = (await callTool(client, 'jimo_search_base_records', {
      baseId: base.baseId,
      keyword: '  searchable  ',
      limit: 10,
      limitPerTable: 5,
      tableIds: [table.tableId],
      preferredTableId: table.tableId
    })) as unknown as {
      keyword: string
      items: Array<{ recordId: string; tableId: string; recordLabel: string }>
      totalTableCount: number
    }
    expect(result.keyword).toBe('searchable')
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({
      recordId: matchedId,
      tableId: table.tableId,
      recordLabel: 'MCP searchable record'
    })
    expect(result.totalTableCount).toBe(1)

    const invalidPayloads: Array<Record<string, unknown>> = [
      { baseId: base.baseId, keyword: '   ' },
      { baseId: base.baseId, keyword: 'x'.repeat(201) },
      { baseId: base.baseId, keyword: 'x', limit: 0 },
      { baseId: base.baseId, keyword: 'x', limit: 101 },
      { baseId: base.baseId, keyword: 'x', limit: 1.5 },
      { baseId: base.baseId, keyword: 'x', limitPerTable: 0 },
      { baseId: base.baseId, keyword: 'x', limitPerTable: 51 },
      { baseId: base.baseId, keyword: 'x', tableIds: [] },
      {
        baseId: base.baseId,
        keyword: 'x',
        tableIds: Array.from({ length: 51 }, (_, index) => `tbl_${index}`)
      }
    ]
    for (const args of invalidPayloads) {
      const rejected = await client.callTool({
        name: 'jimo_search_base_records',
        arguments: args
      })
      expect(rejected.isError, JSON.stringify(args)).toBe(true)
    }

    const unknownTable = await client.callTool({
      name: 'jimo_search_base_records',
      arguments: { baseId: base.baseId, keyword: 'searchable', tableIds: ['tbl_missing'] }
    })
    expect(unknownTable.isError).toBe(true)
  })

  it('accepts a nested recursive filter and defaults changeset provenance to mcp', async () => {
    const { core, client } = await connectCore()
    const { base, table, field } = await createFixture(core)
    const events: WorkspaceChangeEvent[] = []
    core.subscribeWorkspaceChanges((event) => events.push(event))

    const queried = await callTool(client, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      query: {
        filter: {
          kind: 'and',
          children: [
            {
              kind: 'predicate',
              fieldId: field.fieldId,
              operator: 'CONTAINS',
              value: { type: 'STRING', value: 'a' }
            },
            {
              kind: 'or',
              children: [
                { kind: 'matchAll' },
                {
                  kind: 'predicate',
                  fieldId: field.fieldId,
                  operator: 'IS_NOT_NULL'
                }
              ]
            }
          ]
        }
      }
    })
    expect(queried.totalCount).toBe(0)

    events.splice(0, events.length)
    await callTool(client, 'jimo_commit_changeset', {
      baseId: base.baseId,
      tableId: table.tableId,
      request: {
        operations: [{ kind: 'CREATE', fields: { [field.fieldId]: 'alpha' } }]
      }
    })
    const recordEvent = events.find((event) => event.scope === 'records')
    expect(recordEvent).toMatchObject({ origin: 'mcp', baseId: base.baseId, tableId: table.tableId })
  })

  it('accepts empty logical nodes, empty select options and attachment maxFiles boundaries', async () => {
    const { core, client } = await connectCore()
    const { base, table } = await createFixture(core)

    const emptyAnd = await callTool(client, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      query: { filter: { kind: 'and', children: [] } }
    })
    expect(emptyAnd.totalCount).toBe(0)
    const emptyOr = await callTool(client, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      query: { filter: { kind: 'or', children: [] } }
    })
    expect(emptyOr.totalCount).toBe(0)

    const emptySelect = (await callTool(client, 'jimo_create_field', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Empty select',
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: { options: [] },
        nullable: true,
        defaultValue: null
      }
    })) as unknown as CatalogField
    expect(emptySelect.fieldType).toBe('single_select')

    for (const maxFiles of [201, 1000]) {
      const attachment = (await callTool(client, 'jimo_create_field', {
        baseId: base.baseId,
        tableId: table.tableId,
        displayName: `Attachment ${maxFiles}`,
        fieldType: 'attachment',
        definition: {
          type: 'attachment',
          config: { maxFiles },
          nullable: true,
          defaultValue: null
        }
      })) as unknown as CatalogField
      expect(attachment.definition).toMatchObject({ config: { maxFiles } })
    }

    const rejected = await client.callTool({
      name: 'jimo_create_field',
      arguments: {
        baseId: base.baseId,
        tableId: table.tableId,
        displayName: 'Attachment too many',
        fieldType: 'attachment',
        definition: {
          type: 'attachment',
          config: { maxFiles: 1001 },
          nullable: true,
          defaultValue: null
        }
      }
    })
    expect(rejected.isError).toBe(true)
  })

  it('accepts a typed select definition and round-trips named views', async () => {
    const { core, client } = await connectCore()
    const { base, table } = await createFixture(core)

    const statusField = (await callTool(client, 'jimo_create_field', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Status',
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: {
          options: [
            { key: 'todo', label: '待处理', color: 'blue' },
            { key: 'done', label: '已完成', color: 'green' }
          ]
        },
        nullable: false,
        defaultValue: 'todo'
      }
    })) as unknown as CatalogField
    expect(statusField.fieldType).toBe('single_select')

    const initialList = await callTool(client, 'jimo_list_views', {
      baseId: base.baseId,
      tableId: table.tableId
    })
    expect(initialList).toEqual([])

    const saved = (await callTool(client, 'jimo_save_view', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '待处理',
      isDefault: true,
      config: {
        filter: {
          kind: 'predicate',
          fieldId: statusField.fieldId,
          operator: 'EQ',
          value: { type: 'STRING', value: 'todo' }
        },
        sorts: [{ fieldId: statusField.fieldId, direction: 'ASC' }],
        hiddenFieldIds: [],
        columnWidths: { [statusField.fieldId]: 180 }
      }
    })) as unknown as NamedView
    expect(saved.displayName).toBe('待处理')
    expect(saved.isDefault).toBe(true)

    const listed = (await callTool(client, 'jimo_list_views', {
      baseId: base.baseId,
      tableId: table.tableId
    })) as unknown as NamedView[]
    expect(listed.map((view) => view.viewId)).toEqual([saved.viewId])

    await callTool(client, 'jimo_delete_view', {
      baseId: base.baseId,
      tableId: table.tableId,
      viewId: saved.viewId
    })
    const afterDelete = await callTool(client, 'jimo_list_views', {
      baseId: base.baseId,
      tableId: table.tableId
    })
    expect(afterDelete).toEqual([])
  })

  it('accepts a view-owned fieldOrder and rejects duplicate, prototype and oversized orders', async () => {
    const { core, client } = await connectCore()
    const { base, table, field } = await createFixture(core)
    const otherField = (await callTool(client, 'jimo_create_field', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Other',
      fieldType: 'short_text'
    })) as unknown as CatalogField
    const baseConfig = {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }

    const saved = (await callTool(client, 'jimo_save_view', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '有序视图',
      config: {
        ...baseConfig,
        fieldOrder: [otherField.fieldId, field.fieldId]
      }
    })) as unknown as NamedView
    expect(saved.config.fieldOrder).toEqual([otherField.fieldId, field.fieldId])

    const listed = (await callTool(client, 'jimo_list_views', {
      baseId: base.baseId,
      tableId: table.tableId
    })) as unknown as NamedView[]
    expect(listed[0]?.config.fieldOrder).toEqual([otherField.fieldId, field.fieldId])

    const invalidOrders: unknown[] = [
      [field.fieldId, field.fieldId],
      [''],
      ['__proto__'],
      ['constructor'],
      ['prototype'],
      Array.from(
        { length: MAX_NAMED_VIEW_FIELD_ORDER + 1 },
        (_, index) => `fld_cap_${index}`
      )
    ]
    for (const fieldOrder of invalidOrders) {
      const rejected = await client.callTool({
        name: 'jimo_save_view',
        arguments: {
          baseId: base.baseId,
          tableId: table.tableId,
          displayName: '非法列顺序',
          config: { ...baseConfig, fieldOrder }
        }
      })
      expect(rejected.isError).toBe(true)
    }

    // Prototype-sensitive array entries must be rejected by the shared schema itself, before any
    // transport normalization, mirroring the backend guard.
    const parsed = namedViewConfigSchema.safeParse({
      ...baseConfig,
      fieldOrder: ['__proto__']
    })
    expect(parsed.success).toBe(false)
  })

  it('exposes column summaries in queries and named view configs', async () => {
    const { core, client } = await connectCore()
    const { base, table, field } = await createFixture(core)
    const quantityField = (await callTool(client, 'jimo_create_field', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Quantity',
      fieldType: 'integer'
    })) as unknown as CatalogField

    await callTool(client, 'jimo_commit_changeset', {
      baseId: base.baseId,
      tableId: table.tableId,
      request: {
        operations: [
          { kind: 'CREATE', fields: { [field.fieldId]: 'alpha', [quantityField.fieldId]: 3 } },
          { kind: 'CREATE', fields: { [field.fieldId]: 'beta', [quantityField.fieldId]: 5 } }
        ]
      }
    })

    const queried = await callTool(client, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      query: {
        limit: 1,
        summaries: [
          { fieldId: quantityField.fieldId, op: 'sum' },
          { fieldId: field.fieldId, op: 'count_filled' }
        ]
      }
    })
    const summaries = queried.summaries as Record<string, { value: unknown }>
    expect(queried.totalCount).toBe(2)
    expect(summaries[quantityField.fieldId]?.value).toBe(8)
    expect(summaries[field.fieldId]?.value).toBe(2)

    const emptySummaries = await callTool(client, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      query: { summaries: [] }
    })
    expect(emptySummaries.totalCount).toBe(2)
    expect(emptySummaries.summaries).toBeUndefined()

    const invalidOp = await client.callTool({
      name: 'jimo_query_records',
      arguments: {
        baseId: base.baseId,
        tableId: table.tableId,
        query: { summaries: [{ fieldId: quantityField.fieldId, op: 'median' }] }
      }
    })
    expect(invalidOp.isError).toBe(true)

    const saved = (await callTool(client, 'jimo_save_view', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '汇总视图',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: { [quantityField.fieldId]: 160 },
        columnSummaries: { [quantityField.fieldId]: 'sum' }
      }
    })) as unknown as NamedView
    expect(saved.config.columnSummaries).toEqual({ [quantityField.fieldId]: 'sum' })

    const invalidSummary = await client.callTool({
      name: 'jimo_save_view',
      arguments: {
        baseId: base.baseId,
        tableId: table.tableId,
        displayName: '非法汇总',
        config: {
          filter: { kind: 'matchAll' },
          sorts: [],
          hiddenFieldIds: [],
          columnWidths: {},
          columnSummaries: { [quantityField.fieldId]: 'median' }
        }
      }
    })
    expect(invalidSummary.isError).toBe(true)

    const oversizedSummaries: Record<string, string> = {}
    for (let index = 0; index <= QUERY_DSL_LIMITS.maxSummaries; index += 1) {
      oversizedSummaries[`fld_ai_${index}`] = 'count_all'
    }
    const oversized = await client.callTool({
      name: 'jimo_save_view',
      arguments: {
        baseId: base.baseId,
        tableId: table.tableId,
        displayName: '超限汇总',
        config: {
          filter: { kind: 'matchAll' },
          sorts: [],
          hiddenFieldIds: [],
          columnWidths: {},
          columnSummaries: oversizedSummaries
        }
      }
    })
    expect(oversized.isError).toBe(true)

    // Prototype keys must be rejected by the shared MCP schema itself (JSON transport may drop
    // an own `__proto__` key before it reaches the backend, so assert on the schema directly).
    const prototypeSummaryConfig = JSON.parse(
      '{"filter":{"kind":"matchAll"},"sorts":[],"hiddenFieldIds":[],"columnWidths":{},"columnSummaries":{"__proto__":"sum"}}'
    ) as unknown
    expect(namedViewConfigSchema.safeParse(prototypeSummaryConfig).success).toBe(false)
    const prototypeWidthConfig = JSON.parse(
      '{"filter":{"kind":"matchAll"},"sorts":[],"hiddenFieldIds":[],"columnWidths":{"__proto__":120}}'
    ) as unknown
    expect(namedViewConfigSchema.safeParse(prototypeWidthConfig).success).toBe(false)
    expect(
      namedViewConfigSchema.safeParse({
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        columnSummaries: oversizedSummaries
      }).success
    ).toBe(false)
  })

  it('queries named views through top-level and nested viewId and rejects conflicts', async () => {
    const { core, client } = await connectCore()
    const { base, table, field } = await createFixture(core)
    const qty = (await callTool(client, 'jimo_create_field', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Qty',
      fieldType: 'integer'
    })) as unknown as CatalogField
    await callTool(client, 'jimo_commit_changeset', {
      baseId: base.baseId,
      tableId: table.tableId,
      request: {
        operations: [
          { kind: 'CREATE', fields: { [field.fieldId]: 'Alpha', [qty.fieldId]: 5 } },
          { kind: 'CREATE', fields: { [field.fieldId]: 'Beta', [qty.fieldId]: 10 } },
          { kind: 'CREATE', fields: { [field.fieldId]: 'Gamma', [qty.fieldId]: 20 } }
        ]
      }
    })
    const saved = (await callTool(client, 'jimo_save_view', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'High quantity',
      config: {
        filter: {
          kind: 'predicate',
          fieldId: qty.fieldId,
          operator: 'GTE',
          value: { type: 'INTEGER', value: 10 }
        },
        sorts: [{ fieldId: qty.fieldId, direction: 'DESC' }],
        hiddenFieldIds: [],
        columnWidths: {},
        frozenColumns: 1
      }
    })) as unknown as NamedView
    expect(saved.config.frozenColumns).toBe(1)

    const namesOf = (payload: ToolPayload): unknown[] =>
      (payload.records as Array<{ fields: Record<string, unknown> }>).map(
        (record) => record.fields[field.fieldId]
      )
    const viaTopLevel = await callTool(client, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      viewId: saved.viewId
    })
    expect(viaTopLevel.totalCount).toBe(2)
    expect(namesOf(viaTopLevel)).toEqual(['Gamma', 'Beta'])

    const viaQuery = await callTool(client, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      query: { viewId: saved.viewId }
    })
    expect(viaQuery.totalCount).toBe(2)
    expect(namesOf(viaQuery)).toEqual(['Gamma', 'Beta'])

    const sameViewTwice = await callTool(client, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      viewId: saved.viewId,
      query: { viewId: saved.viewId }
    })
    expect(namesOf(sameViewTwice)).toEqual(['Gamma', 'Beta'])

    const conflict = await client.callTool({
      name: 'jimo_query_records',
      arguments: {
        baseId: base.baseId,
        tableId: table.tableId,
        viewId: saved.viewId,
        query: { viewId: 'view_other' }
      }
    })
    expect(conflict.isError).toBe(true)
    const conflictText =
      Array.isArray(conflict.content) && conflict.content[0]?.type === 'text'
        ? conflict.content[0].text
        : ''
    expect(conflictText).toContain('INVALID_PAYLOAD')
    expect(conflictText).toContain('conflicts')

    const invalidFrozen = await client.callTool({
      name: 'jimo_save_view',
      arguments: {
        baseId: base.baseId,
        tableId: table.tableId,
        displayName: 'Invalid frozen',
        config: {
          filter: { kind: 'matchAll' },
          sorts: [],
          hiddenFieldIds: [],
          columnWidths: {},
          frozenColumns: 2
        }
      }
    })
    expect(invalidFrozen.isError).toBe(true)
  })

  it('exposes update/delete base, restore table and purge record parity tools', async () => {
    const { core, client } = await connectCore()
    const { base, table, field } = await createFixture(core)

    const renamed = await callTool(client, 'jimo_update_base', {
      baseId: base.baseId,
      displayName: 'Renamed Schema Base'
    })
    expect(renamed.displayName).toBe('Renamed Schema Base')

    const committed = (await callTool(client, 'jimo_commit_changeset', {
      baseId: base.baseId,
      tableId: table.tableId,
      request: {
        operations: [{ kind: 'CREATE', fields: { [field.fieldId]: 'to purge' } }]
      }
    })) as unknown as { records: Array<{ id: string }> }
    const recordId = committed.records[0]?.id
    if (!recordId) {
      throw new Error('Expected a created record')
    }
    await callTool(client, 'jimo_commit_changeset', {
      baseId: base.baseId,
      tableId: table.tableId,
      request: { operations: [{ kind: 'DELETE', recordId }] }
    })
    expect(
      (await callTool(client, 'jimo_list_trash', { baseId: base.baseId })).records
    ).toHaveLength(1)

    const purged = await callTool(client, 'jimo_purge_record', {
      baseId: base.baseId,
      tableId: table.tableId,
      recordId
    })
    expect(purged).toEqual({ ok: true })
    expect(
      (await callTool(client, 'jimo_list_trash', { baseId: base.baseId })).records
    ).toEqual([])
    await expect(
      callTool(client, 'jimo_get_record', {
        baseId: base.baseId,
        tableId: table.tableId,
        recordId
      })
    ).rejects.toThrow(/NOT_FOUND/)

    await callTool(client, 'jimo_delete_table', {
      baseId: base.baseId,
      tableId: table.tableId
    })
    const deletedSchema = (await callTool(client, 'jimo_get_base_schema', {
      baseId: base.baseId
    })) as unknown as { tables: Array<{ tableId: string }> }
    expect(deletedSchema.tables).toEqual([])
    const restored = await callTool(client, 'jimo_restore_table', {
      baseId: base.baseId,
      tableId: table.tableId
    })
    expect(restored.tableId).toBe(table.tableId)
    const restoredSchema = (await callTool(client, 'jimo_get_base_schema', {
      baseId: base.baseId
    })) as unknown as { tables: Array<{ tableId: string }> }
    expect(restoredSchema.tables.map((entry) => entry.tableId)).toContain(table.tableId)

    const refused = await client.callTool({
      name: 'jimo_delete_base',
      arguments: { baseId: base.baseId, confirm: false }
    })
    expect(refused.isError).toBe(true)
    const beforeDelete = (await callTool(client, 'jimo_list_bases')) as unknown as CatalogBase[]
    expect(beforeDelete.some((entry) => entry.baseId === base.baseId)).toBe(true)

    const deleted = await callTool(client, 'jimo_delete_base', {
      baseId: base.baseId,
      confirm: true
    })
    expect(deleted).toEqual({ ok: true })
    const afterDelete = (await callTool(client, 'jimo_list_bases')) as unknown as CatalogBase[]
    expect(afterDelete.some((entry) => entry.baseId === base.baseId)).toBe(false)
  })

  it('serves read-only workspace and base schema resources without leaking paths or keys', async () => {
    const { core, client } = await connectCore()
    const { base, table } = await createFixture(core)
    const status = await core.getRuntimeStatus()
    const bases = (await callTool(client, 'jimo_list_bases')) as unknown as CatalogBase[]

    const listedResources = await client.listResources()
    const workspaceResource = listedResources.resources.find(
      (resource) => resource.uri === 'jimotable://workspace/bases'
    )
    expect(workspaceResource?.mimeType).toBe('application/json')

    const schemaUri = `jimotable://bases/${encodeURIComponent(base.baseId)}/schema`
    const schemaResource = listedResources.resources.find(
      (resource) => resource.uri === schemaUri
    )
    expect(schemaResource).toMatchObject({
      uri: schemaUri,
      name: 'Schema Base schema',
      mimeType: 'application/json'
    })

    const templates = await client.listResourceTemplates()
    expect(
      templates.resourceTemplates.some(
        (template) => template.uriTemplate === 'jimotable://bases/{baseId}/schema'
      )
    ).toBe(true)

    const assertNoLeak = (text: string): void => {
      expect(text).not.toContain(status.userDataDir)
      expect(text).not.toContain(status.sqlitePath)
      expect(text).not.toContain(status.attachmentsDir)
      if (status.accessConfig.lanAccessKey.length > 0) {
        expect(text).not.toContain(status.accessConfig.lanAccessKey)
      }
      expect(text).not.toContain('lanAccessKey')
      expect(text).not.toMatch(/\n\s+at\s/)
    }

    const workspaceRead = await client.readResource({ uri: 'jimotable://workspace/bases' })
    const workspaceContents = workspaceRead.contents[0] as {
      mimeType?: string
      text?: string
    }
    expect(workspaceContents.mimeType).toBe('application/json')
    const workspaceText = workspaceContents.text ?? ''
    expect(JSON.parse(workspaceText)).toEqual(bases)
    assertNoLeak(workspaceText)

    const schemaRead = await client.readResource({ uri: schemaUri })
    const schemaContents = schemaRead.contents[0] as {
      mimeType?: string
      text?: string
    }
    expect(schemaContents.mimeType).toBe('application/json')
    const schemaText = schemaContents.text ?? ''
    const schemaPayload = JSON.parse(schemaText) as {
      base: CatalogBase
      fieldsByTableId: Record<string, CatalogField[]>
    }
    expect(schemaPayload.base.baseId).toBe(base.baseId)
    expect(schemaPayload.fieldsByTableId[table.tableId]?.[0]?.displayName).toBe('Name')
    assertNoLeak(schemaText)

    let missingError: unknown
    try {
      await client.readResource({ uri: 'jimotable://bases/base_missing/schema' })
    } catch (error) {
      missingError = error
    }
    expect(missingError).toBeInstanceOf(Error)
    const missingMessage = (missingError as Error).message
    expect(missingMessage).toContain('Base not found')
    assertNoLeak(missingMessage)
  })

  it('saves, lists and queries Kanban views through MCP with strict schema parity', async () => {
    const { core, client } = await connectCore()
    const { base, table, field } = await createFixture(core)
    const statusField = (await callTool(client, 'jimo_create_field', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Status',
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: {
          options: [
            { key: 'todo', label: '待处理', color: 'blue' },
            { key: 'done', label: '已完成', color: 'green' }
          ]
        },
        nullable: true,
        defaultValue: null
      }
    })) as unknown as CatalogField
    const notesField = (await callTool(client, 'jimo_create_field', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Notes',
      fieldType: 'short_text'
    })) as unknown as CatalogField
    await callTool(client, 'jimo_commit_changeset', {
      baseId: base.baseId,
      tableId: table.tableId,
      request: {
        operations: [
          {
            kind: 'CREATE',
            fields: {
              [field.fieldId]: 'Alpha',
              [statusField.fieldId]: 'todo',
              [notesField.fieldId]: 'first'
            }
          },
          {
            kind: 'CREATE',
            fields: {
              [field.fieldId]: 'Beta',
              [statusField.fieldId]: 'done',
              [notesField.fieldId]: 'second'
            }
          },
          {
            kind: 'CREATE',
            fields: {
              [field.fieldId]: 'Gamma',
              [statusField.fieldId]: 'todo',
              [notesField.fieldId]: 'third'
            }
          }
        ]
      }
    })

    const saved = (await callTool(client, 'jimo_save_view', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Status board',
      isDefault: true,
      config: {
        filter: {
          kind: 'predicate',
          fieldId: statusField.fieldId,
          operator: 'EQ',
          value: { type: 'STRING', value: 'todo' }
        },
        sorts: [{ fieldId: field.fieldId, direction: 'DESC' }],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'kanban',
        kanban: {
          groupFieldId: statusField.fieldId,
          cardFieldIds: [notesField.fieldId],
          hideEmptyColumns: true
        }
      }
    })) as unknown as NamedView
    expect(saved.config.viewType).toBe('kanban')
    expect(saved.config.kanban).toEqual({
      groupFieldId: statusField.fieldId,
      cardFieldIds: [notesField.fieldId],
      hideEmptyColumns: true
    })

    const listed = (await callTool(client, 'jimo_list_views', {
      baseId: base.baseId,
      tableId: table.tableId
    })) as unknown as NamedView[]
    expect(listed).toHaveLength(1)
    expect(listed[0]?.config).toEqual(saved.config)

    const queried = await callTool(client, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      viewId: saved.viewId
    })
    expect(queried.totalCount).toBe(2)
    expect(
      (queried.records as Array<{ fields: Record<string, unknown> }>).map(
        (record) => record.fields[field.fieldId]
      )
    ).toEqual(['Gamma', 'Alpha'])

    const grouped = await callTool(client, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      query: {
        viewId: saved.viewId,
        groups: [{ fieldId: statusField.fieldId, direction: 'ASC' }]
      }
    })
    expect(grouped.groupBuckets).toEqual([{ groupValue: 'todo', count: 2 }])

    const baseConfig = {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
    const invalidConfigs: unknown[] = [
      { ...baseConfig, viewType: 'calendar' },
      { ...baseConfig, viewType: 'kanban' },
      {
        ...baseConfig,
        viewType: 'kanban',
        kanban: { groupFieldId: '__proto__' }
      },
      {
        ...baseConfig,
        viewType: 'kanban',
        kanban: { groupFieldId: statusField.fieldId, cardFieldIds: [notesField.fieldId, notesField.fieldId] }
      },
      {
        ...baseConfig,
        viewType: 'kanban',
        kanban: {
          groupFieldId: statusField.fieldId,
          cardFieldIds: Array.from(
            { length: MAX_KANBAN_CARD_FIELDS + 1 },
            (_, index) => `fld_card_${index}`
          )
        }
      },
      {
        ...baseConfig,
        viewType: 'kanban',
        kanban: { groupFieldId: statusField.fieldId, hideEmptyColumns: 'yes' }
      }
    ]
    for (const config of invalidConfigs) {
      const rejected = await client.callTool({
        name: 'jimo_save_view',
        arguments: {
          baseId: base.baseId,
          tableId: table.tableId,
          displayName: 'Invalid Kanban',
          config
        }
      })
      expect(rejected.isError).toBe(true)
    }

    for (const config of invalidConfigs) {
      expect(namedViewConfigSchema.safeParse(config).success).toBe(false)
    }
    const prototypeConfig = JSON.parse(
      '{"filter":{"kind":"matchAll"},"sorts":[],"hiddenFieldIds":[],"columnWidths":{},"viewType":"kanban","kanban":{"groupFieldId":"fld_status","__proto__":{"x":1}}}'
    ) as unknown
    expect(namedViewConfigSchema.safeParse(prototypeConfig).success).toBe(false)
    expect(
      namedViewConfigSchema.safeParse({
        ...baseConfig,
        viewType: 'kanban',
        kanban: {
          groupFieldId: statusField.fieldId,
          cardFieldIds: ['__proto__']
        }
      }).success
    ).toBe(false)
    expect(
      namedViewConfigSchema.safeParse({
        ...baseConfig,
        viewType: 'kanban',
        kanban: {
          groupFieldId: statusField.fieldId,
          cardFieldIds: Array.from(
            { length: MAX_KANBAN_CARD_FIELDS },
            (_, index) => `fld_card_${index}`
          ),
          hideEmptyColumns: false
        }
      }).success
    ).toBe(true)
  })

  it('saves, lists and queries Calendar named views with strict calendar schema validation', async () => {
    const { core, client } = await connectCore()
    const { base, table, field } = await createFixture(core)
    const dueField = (await callTool(client, 'jimo_create_field', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Due',
      fieldType: 'date'
    })) as unknown as CatalogField
    const statusField = (await callTool(client, 'jimo_create_field', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Status',
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: {
          options: [
            { key: 'open', label: '进行中', color: 'blue' },
            { key: 'done', label: '已完成', color: 'green' }
          ]
        },
        nullable: true,
        defaultValue: null
      }
    })) as unknown as CatalogField
    await callTool(client, 'jimo_commit_changeset', {
      baseId: base.baseId,
      tableId: table.tableId,
      request: {
        operations: [
          {
            kind: 'CREATE',
            fields: {
              [field.fieldId]: 'Alpha',
              [dueField.fieldId]: '2026-01-05',
              [statusField.fieldId]: 'open'
            }
          },
          {
            kind: 'CREATE',
            fields: {
              [field.fieldId]: 'Beta',
              [dueField.fieldId]: '2026-01-06',
              [statusField.fieldId]: 'done'
            }
          },
          {
            kind: 'CREATE',
            fields: {
              [field.fieldId]: 'Gamma',
              [dueField.fieldId]: '2026-01-07',
              [statusField.fieldId]: 'open'
            }
          }
        ]
      }
    })

    const saved = (await callTool(client, 'jimo_save_view', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Schedule',
      isDefault: true,
      config: {
        filter: {
          kind: 'predicate',
          fieldId: statusField.fieldId,
          operator: 'EQ',
          value: { type: 'STRING', value: 'open' }
        },
        sorts: [{ fieldId: dueField.fieldId, direction: 'ASC' }],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'calendar',
        calendar: {
          dateFieldId: dueField.fieldId,
          colorFieldId: statusField.fieldId,
          weekStartsOn: 0
        }
      }
    })) as unknown as NamedView
    expect(saved.config.viewType).toBe('calendar')
    expect(saved.config.calendar).toEqual({
      dateFieldId: dueField.fieldId,
      colorFieldId: statusField.fieldId,
      weekStartsOn: 0
    })

    const listed = (await callTool(client, 'jimo_list_views', {
      baseId: base.baseId,
      tableId: table.tableId
    })) as unknown as NamedView[]
    expect(listed).toHaveLength(1)
    expect(listed[0]?.config).toEqual(saved.config)

    const queried = await callTool(client, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      viewId: saved.viewId
    })
    expect(queried.totalCount).toBe(2)
    expect(
      (queried.records as Array<{ fields: Record<string, unknown> }>).map(
        (record) => record.fields[field.fieldId]
      )
    ).toEqual(['Alpha', 'Gamma'])

    const baseConfig = {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
    const invalidConfigs: unknown[] = [
      { ...baseConfig, viewType: 'calendar' },
      { ...baseConfig, viewType: 'calendar', calendar: null },
      { ...baseConfig, viewType: 'calendar', calendar: {} },
      {
        ...baseConfig,
        viewType: 'calendar',
        calendar: { dateFieldId: dueField.fieldId, weekStartsOn: 2 }
      },
      {
        ...baseConfig,
        viewType: 'calendar',
        calendar: { dateFieldId: '__proto__' }
      },
      {
        ...baseConfig,
        viewType: 'calendar',
        calendar: { dateFieldId: dueField.fieldId, colorFieldId: 'constructor' }
      }
    ]
    for (const config of invalidConfigs) {
      const rejected = await client.callTool({
        name: 'jimo_save_view',
        arguments: {
          baseId: base.baseId,
          tableId: table.tableId,
          displayName: 'Invalid Calendar',
          config
        }
      })
      expect(rejected.isError).toBe(true)
      expect(namedViewConfigSchema.safeParse(config).success).toBe(false)
    }

    const prototypeConfig = JSON.parse(
      '{"filter":{"kind":"matchAll"},"sorts":[],"hiddenFieldIds":[],"columnWidths":{},"viewType":"calendar","calendar":{"dateFieldId":"fld_due","__proto__":{"x":1}}}'
    ) as unknown
    expect(namedViewConfigSchema.safeParse(prototypeConfig).success).toBe(false)
    expect(
      namedViewConfigSchema.safeParse({
        ...baseConfig,
        viewType: 'calendar',
        calendar: {
          dateFieldId: dueField.fieldId,
          colorFieldId: statusField.fieldId,
          weekStartsOn: 1
        }
      }).success
    ).toBe(true)
  })

  it('saves, lists and queries Gallery named views with strict gallery schema validation', async () => {
    const { core, client } = await connectCore()
    const { base, table, field } = await createFixture(core)
    const coverField = (await callTool(client, 'jimo_create_field', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Cover',
      fieldType: 'attachment',
      definition: {
        type: 'attachment',
        config: {},
        nullable: true,
        defaultValue: null
      }
    })) as unknown as CatalogField
    const statusField = (await callTool(client, 'jimo_create_field', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Status',
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: {
          options: [
            { key: 'open', label: '进行中', color: 'blue' },
            { key: 'done', label: '已完成', color: 'green' }
          ]
        },
        nullable: true,
        defaultValue: null
      }
    })) as unknown as CatalogField
    const notesField = (await callTool(client, 'jimo_create_field', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Notes',
      fieldType: 'short_text'
    })) as unknown as CatalogField
    await callTool(client, 'jimo_commit_changeset', {
      baseId: base.baseId,
      tableId: table.tableId,
      request: {
        operations: [
          {
            kind: 'CREATE',
            fields: {
              [field.fieldId]: 'Alpha',
              [statusField.fieldId]: 'open',
              [notesField.fieldId]: 'first'
            }
          },
          {
            kind: 'CREATE',
            fields: {
              [field.fieldId]: 'Beta',
              [statusField.fieldId]: 'done',
              [notesField.fieldId]: 'second'
            }
          },
          {
            kind: 'CREATE',
            fields: {
              [field.fieldId]: 'Gamma',
              [statusField.fieldId]: 'open',
              [notesField.fieldId]: 'third'
            }
          }
        ]
      }
    })

    const saved = (await callTool(client, 'jimo_save_view', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Asset wall',
      isDefault: true,
      config: {
        filter: {
          kind: 'predicate',
          fieldId: statusField.fieldId,
          operator: 'EQ',
          value: { type: 'STRING', value: 'open' }
        },
        sorts: [{ fieldId: field.fieldId, direction: 'ASC' }],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'gallery',
        gallery: {
          coverFieldId: coverField.fieldId,
          coverFit: 'contain',
          cardSize: 'large',
          cardFieldIds: [statusField.fieldId, notesField.fieldId]
        }
      }
    })) as unknown as NamedView
    expect(saved.config.viewType).toBe('gallery')
    expect(saved.config.gallery).toEqual({
      coverFieldId: coverField.fieldId,
      coverFit: 'contain',
      cardSize: 'large',
      cardFieldIds: [statusField.fieldId, notesField.fieldId]
    })

    const listed = (await callTool(client, 'jimo_list_views', {
      baseId: base.baseId,
      tableId: table.tableId
    })) as unknown as NamedView[]
    expect(listed).toHaveLength(1)
    expect(listed[0]?.config).toEqual(saved.config)

    const queried = await callTool(client, 'jimo_query_records', {
      baseId: base.baseId,
      tableId: table.tableId,
      viewId: saved.viewId
    })
    expect(queried.totalCount).toBe(2)
    expect(
      (queried.records as Array<{ fields: Record<string, unknown> }>).map(
        (record) => record.fields[field.fieldId]
      )
    ).toEqual(['Alpha', 'Gamma'])

    const emptyGallery = (await callTool(client, 'jimo_save_view', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'No cover gallery',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'gallery',
        gallery: {}
      }
    })) as unknown as NamedView
    expect(emptyGallery.config.gallery).toEqual({})

    const titleOnlyGallery = (await callTool(client, 'jimo_save_view', {
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Title only gallery',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'gallery',
        gallery: { coverFieldId: coverField.fieldId, cardFieldIds: [] }
      }
    })) as unknown as NamedView
    expect(titleOnlyGallery.config.gallery).toEqual({
      coverFieldId: coverField.fieldId,
      cardFieldIds: []
    })

    const baseConfig = {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
    const invalidConfigs: unknown[] = [
      { ...baseConfig, viewType: 'carousel' },
      { ...baseConfig, viewType: 'gallery', gallery: null },
      { ...baseConfig, viewType: 'gallery', gallery: [] },
      { ...baseConfig, viewType: 'gallery', gallery: 'nope' },
      {
        ...baseConfig,
        viewType: 'gallery',
        gallery: { coverFieldId: '__proto__' }
      },
      {
        ...baseConfig,
        viewType: 'gallery',
        gallery: { coverFieldId: 'constructor' }
      },
      {
        ...baseConfig,
        viewType: 'gallery',
        gallery: { coverFieldId: 'prototype' }
      },
      {
        ...baseConfig,
        viewType: 'gallery',
        gallery: { coverFieldId: '' }
      },
      {
        ...baseConfig,
        viewType: 'gallery',
        gallery: { coverFit: 'fill' }
      },
      {
        ...baseConfig,
        viewType: 'gallery',
        gallery: { cardSize: 'huge' }
      },
      {
        ...baseConfig,
        viewType: 'gallery',
        gallery: { cardFieldIds: 'nope' }
      },
      {
        ...baseConfig,
        viewType: 'gallery',
        gallery: { cardFieldIds: [notesField.fieldId, notesField.fieldId] }
      },
      {
        ...baseConfig,
        viewType: 'gallery',
        gallery: { cardFieldIds: ['__proto__'] }
      },
      {
        ...baseConfig,
        viewType: 'gallery',
        gallery: { cardFieldIds: [''] }
      },
      {
        ...baseConfig,
        viewType: 'gallery',
        gallery: {
          cardFieldIds: Array.from(
            { length: MAX_GALLERY_CARD_FIELDS + 1 },
            (_, index) => `fld_gallery_card_${index}`
          )
        }
      }
    ]
    for (const config of invalidConfigs) {
      const rejected = await client.callTool({
        name: 'jimo_save_view',
        arguments: {
          baseId: base.baseId,
          tableId: table.tableId,
          displayName: 'Invalid Gallery',
          config
        }
      })
      expect(rejected.isError).toBe(true)
      expect(namedViewConfigSchema.safeParse(config).success).toBe(false)
    }

    const prototypeConfig = JSON.parse(
      '{"filter":{"kind":"matchAll"},"sorts":[],"hiddenFieldIds":[],"columnWidths":{},"viewType":"gallery","gallery":{"coverFieldId":"fld_cover","__proto__":{"x":1}}}'
    ) as unknown
    expect(namedViewConfigSchema.safeParse(prototypeConfig).success).toBe(false)
    expect(
      namedViewConfigSchema.safeParse({
        ...baseConfig,
        viewType: 'gallery',
        gallery: {
          coverFieldId: coverField.fieldId,
          coverFit: 'cover',
          cardSize: 'medium',
          cardFieldIds: Array.from(
            { length: MAX_GALLERY_CARD_FIELDS },
            (_, index) => `fld_gallery_card_${index}`
          )
        }
      }).success
    ).toBe(true)
    expect(
      namedViewConfigSchema.safeParse({
        ...baseConfig,
        viewType: 'gallery'
      }).success
    ).toBe(true)
  })
})

describe('agent MCP config injector', () => {
  const serverCommand: McpServerCommand = {
    command: 'node',
    args: ['/tmp/jimotable-cli.cjs', 'mcp', '--data-dir', '/tmp/jimo-data']
  }

  interface AntigravityPaths {
    homeDir: string
    cliPath: string
    desktopPath: string
  }

  function createAntigravityHome(): AntigravityPaths {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(homeDir, { recursive: true })
    return {
      homeDir,
      cliPath: join(homeDir, '.gemini', 'config', 'mcp_config.json'),
      desktopPath: join(homeDir, '.gemini', 'antigravity', 'mcp_config.json')
    }
  }

  function writeJsonFile(path: string, value: unknown): void {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  }

  function readMcpServers(path: string): Record<string, unknown> {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
      mcpServers?: Record<string, unknown>
    }
    return parsed.mcpServers ?? {}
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
      const injected = injector.inject(agentId)
      expect(injected.installed).toBe(true)
      expect(injected.installedTransport).toBe('stdio')
      const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
      expect(parsed.keep).toBe(true)
      expect((parsed[parentKeyByAgent[agentId]] as Record<string, unknown>).existing).toBeDefined()
      expect((parsed[parentKeyByAgent[agentId]] as Record<string, unknown>).jimotable).toEqual(
        agentId === 'opencode'
          ? {
              type: 'local',
              command: [serverCommand.command, ...serverCommand.args],
              enabled: true
            }
          : {
              command: serverCommand.command,
              args: serverCommand.args
            }
      )
      expect(injector.remove(agentId).installed).toBe(false)
      const cleaned = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
      expect((cleaned[parentKeyByAgent[agentId]] as Record<string, unknown>).jimotable).toBeUndefined()
      expect((cleaned[parentKeyByAgent[agentId]] as Record<string, unknown>).existing).toBeDefined()
    }
  })

  it('writes exact http and stdio formats for all five clients and reports installedTransport', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(homeDir, { recursive: true })
    const configMap = {
      'claude-code': join(homeDir, 'claude.json'),
      codex: join(homeDir, 'codex.toml'),
      cursor: join(homeDir, 'cursor.json'),
      opencode: join(homeDir, 'opencode.json'),
      antigravity: join(homeDir, 'antigravity.json')
    } as const
    const httpUrl = 'http://127.0.0.1:18420/mcp'
    const injector = new AgentMcpConfigInjector({
      homeDir,
      serverCommand,
      configMap,
      httpUrl
    })
    const parentKeyByAgent = {
      'claude-code': 'mcpServers',
      cursor: 'mcpServers',
      opencode: 'mcp',
      antigravity: 'mcpServers'
    } as const

    function readJsonEntry(agentId: keyof typeof parentKeyByAgent): unknown {
      const parsed = JSON.parse(readFileSync(configMap[agentId], 'utf8')) as Record<
        string,
        Record<string, unknown>
      >
      return parsed[parentKeyByAgent[agentId]]?.jimotable
    }

    const jsonAgents = ['claude-code', 'cursor', 'opencode', 'antigravity'] as const
    for (const agentId of [...jsonAgents, 'codex' as const]) {
      const stdio = injector.inject(agentId)
      expect(stdio.installed).toBe(true)
      expect(stdio.installedTransport).toBe('stdio')
      if (agentId === 'codex') {
        const text = readFileSync(configMap.codex, 'utf8')
        expect(text).toContain('[mcp_servers.jimotable]')
        expect(text).toContain(`command = "${serverCommand.command}"`)
        expect(text).toContain('args = ["/tmp/jimotable-cli.cjs", "mcp", "--data-dir", "/tmp/jimo-data"]')
        expect(text).not.toContain('url =')
      } else {
        expect(readJsonEntry(agentId)).toEqual(
          agentId === 'opencode'
            ? {
                type: 'local',
                command: [serverCommand.command, ...serverCommand.args],
                enabled: true
              }
            : { command: serverCommand.command, args: serverCommand.args }
        )
      }

      const http = injector.inject(agentId, 'http')
      expect(http.installed).toBe(true)
      expect(http.installedTransport).toBe('http')
      if (agentId === 'codex') {
        const text = readFileSync(configMap.codex, 'utf8')
        expect(text).toContain('[mcp_servers.jimotable]')
        expect(text).toContain(`url = "${httpUrl}"`)
        expect(text).not.toContain(`command = "${serverCommand.command}"`)
      } else if (agentId === 'opencode') {
        expect(readJsonEntry(agentId)).toEqual({
          type: 'remote',
          url: httpUrl,
          enabled: true
        })
      } else if (agentId === 'claude-code') {
        expect(readJsonEntry(agentId)).toEqual({ type: 'http', url: httpUrl })
      } else {
        expect(readJsonEntry(agentId)).toEqual({ url: httpUrl })
      }
    }

    const overridden = injector.inject('cursor', 'http', 'http://127.0.0.1:19999/mcp')
    expect(overridden.installedTransport).toBe('http')
    expect(readJsonEntry('cursor')).toEqual({ url: 'http://127.0.0.1:19999/mcp' })
  })

  it('resolves antigravity to the desktop config when only ~/.gemini/antigravity exists', () => {
    const { homeDir, cliPath, desktopPath } = createAntigravityHome()
    writeJsonFile(desktopPath, {
      mcpServers: { openmotion: { command: 'openmotion-mcp' } }
    })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    const detected = injector.detect('antigravity')
    expect(detected.detected).toBe(true)
    expect(detected.configFileExists).toBe(true)
    expect(detected.configPath).toBe(desktopPath)
    expect(detected.installed).toBe(false)

    const http = injector.inject('antigravity', 'http')
    expect(http.installed).toBe(true)
    expect(http.installedTransport).toBe('http')
    expect(existsSync(cliPath)).toBe(false)
    expect(readMcpServers(desktopPath)).toEqual({
      openmotion: { command: 'openmotion-mcp' },
      jimotable: { url: 'http://127.0.0.1:18420/mcp' }
    })

    const stdio = injector.inject('antigravity')
    expect(stdio.installedTransport).toBe('stdio')
    expect(readMcpServers(desktopPath).jimotable).toEqual({
      command: serverCommand.command,
      args: serverCommand.args
    })

    expect(injector.remove('antigravity').installed).toBe(false)
    expect(readMcpServers(desktopPath)).toEqual({
      openmotion: { command: 'openmotion-mcp' }
    })
    expect(existsSync(cliPath)).toBe(false)
  })

  it('resolves antigravity to the desktop config when only its directory exists', () => {
    const { homeDir, cliPath, desktopPath } = createAntigravityHome()
    mkdirSync(dirname(desktopPath), { recursive: true })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    const detected = injector.detect('antigravity')
    expect(detected.detected).toBe(true)
    expect(detected.configFileExists).toBe(false)
    expect(detected.configPath).toBe(desktopPath)

    expect(injector.inject('antigravity', 'http').installedTransport).toBe('http')
    expect(statSync(desktopPath).isFile()).toBe(true)
    expect(existsSync(cliPath)).toBe(false)
  })

  it('syncs both antigravity configs and only reports an agreed install', () => {
    const { homeDir, cliPath, desktopPath } = createAntigravityHome()
    writeJsonFile(cliPath, {
      mcpServers: {
        openmotion: { command: 'openmotion-mcp' },
        jimotable: { url: 'http://127.0.0.1:18420/mcp' }
      }
    })
    writeJsonFile(desktopPath, {
      mcpServers: { pencil: { command: 'pencil-mcp' } }
    })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    // Only the CLI file carries the entry, so the pair is not considered installed.
    expect(injector.detect('antigravity')).toMatchObject({
      detected: true,
      configFileExists: true,
      configPath: cliPath,
      installed: false
    })

    const http = injector.inject('antigravity', 'http')
    expect(http.installed).toBe(true)
    expect(http.installedTransport).toBe('http')
    expect(readMcpServers(cliPath)).toEqual({
      openmotion: { command: 'openmotion-mcp' },
      jimotable: { url: 'http://127.0.0.1:18420/mcp' }
    })
    expect(readMcpServers(desktopPath)).toEqual({
      pencil: { command: 'pencil-mcp' },
      jimotable: { url: 'http://127.0.0.1:18420/mcp' }
    })

    // A transport mismatch on either side must surface as a prompted re-sync.
    writeJsonFile(desktopPath, {
      mcpServers: {
        pencil: { command: 'pencil-mcp' },
        jimotable: { command: serverCommand.command, args: serverCommand.args }
      }
    })
    const mismatched = injector.detect('antigravity')
    expect(mismatched.installed).toBe(false)
    expect(mismatched.installedTransport).toBeUndefined()

    const stdio = injector.inject('antigravity', 'stdio')
    expect(stdio.installed).toBe(true)
    expect(stdio.installedTransport).toBe('stdio')
    expect(readMcpServers(cliPath).jimotable).toEqual({
      command: serverCommand.command,
      args: serverCommand.args
    })
    expect(readMcpServers(desktopPath).jimotable).toEqual({
      command: serverCommand.command,
      args: serverCommand.args
    })

    expect(injector.remove('antigravity').installed).toBe(false)
    expect(readMcpServers(cliPath)).toEqual({ openmotion: { command: 'openmotion-mcp' } })
    expect(readMcpServers(desktopPath)).toEqual({ pencil: { command: 'pencil-mcp' } })
  })

  it('aborts the antigravity dual write when either companion config is invalid', () => {
    const { homeDir, cliPath, desktopPath } = createAntigravityHome()
    writeJsonFile(cliPath, {
      mcpServers: { openmotion: { command: 'openmotion-mcp' } }
    })
    mkdirSync(dirname(desktopPath), { recursive: true })
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    const invalidPayloads = [
      '{"mcpServers": ',
      `${JSON.stringify({ mcpServers: ['not-an-object'] })}\n`
    ]
    for (const payload of invalidPayloads) {
      writeFileSync(desktopPath, payload, 'utf8')
      const cliBefore = readFileSync(cliPath, 'utf8')
      const desktopBefore = readFileSync(desktopPath, 'utf8')

      expectStorageError(() => injector.inject('antigravity', 'http'))

      expect(readFileSync(cliPath, 'utf8')).toBe(cliBefore)
      expect(readFileSync(desktopPath, 'utf8')).toBe(desktopBefore)
      expect(injector.detect('antigravity').installed).toBe(false)
    }
  })

  it('rolls back the first antigravity target when the second commit fails', () => {
    const { homeDir, cliPath, desktopPath } = createAntigravityHome()
    writeJsonFile(cliPath, {
      mcpServers: { openmotion: { command: 'openmotion-mcp' } }
    })
    writeJsonFile(desktopPath, {
      mcpServers: { pencil: { command: 'pencil-mcp' } }
    })
    const desktopTarget = realpathSync.native(desktopPath)
    const injector = new AgentMcpConfigInjector({
      homeDir,
      serverCommand,
      writeHooks: {
        renameFile: (from, to) => {
          if (to === desktopTarget) {
            throw new Error('simulated second-target rename failure')
          }
          renameSync(from, to)
        }
      }
    })

    const cliBefore = readFileSync(cliPath, 'utf8')
    const desktopBefore = readFileSync(desktopPath, 'utf8')
    expectStorageError(() => injector.inject('antigravity', 'http'))
    expect(readFileSync(cliPath, 'utf8')).toBe(cliBefore)
    expect(readFileSync(desktopPath, 'utf8')).toBe(desktopBefore)

    const installedEntry = { url: 'http://127.0.0.1:18420/mcp' }
    writeJsonFile(cliPath, {
      mcpServers: {
        openmotion: { command: 'openmotion-mcp' },
        jimotable: installedEntry
      }
    })
    writeJsonFile(desktopPath, {
      mcpServers: {
        pencil: { command: 'pencil-mcp' },
        jimotable: installedEntry
      }
    })
    const installedCli = readFileSync(cliPath, 'utf8')
    const installedDesktop = readFileSync(desktopPath, 'utf8')
    expectStorageError(() => injector.remove('antigravity'))
    expect(readFileSync(cliPath, 'utf8')).toBe(installedCli)
    expect(readFileSync(desktopPath, 'utf8')).toBe(installedDesktop)

    expect(readdirSync(dirname(cliPath)).filter((name) => name.includes('.tmp-'))).toEqual([])
    expect(readdirSync(dirname(desktopPath)).filter((name) => name.includes('.tmp-'))).toEqual([])
  })

  it('deduplicates antigravity aliases that resolve to one physical config file', () => {
    if (process.platform === 'win32') {
      return
    }
    const { homeDir, cliPath, desktopPath } = createAntigravityHome()
    writeJsonFile(cliPath, {
      mcpServers: { openmotion: { command: 'openmotion-mcp' } }
    })
    mkdirSync(dirname(desktopPath), { recursive: true })
    symlinkSync(cliPath, desktopPath)

    const renames: Array<{ from: string; to: string }> = []
    const injector = new AgentMcpConfigInjector({
      homeDir,
      serverCommand,
      writeHooks: {
        renameFile: (from, to) => {
          renames.push({ from, to })
          renameSync(from, to)
        }
      }
    })

    const injected = injector.inject('antigravity', 'http')
    expect(injected.installed).toBe(true)
    expect(injected.installedTransport).toBe('http')
    // Both logical config paths resolve to the same physical file: one write only.
    expect(renames).toHaveLength(1)
    expect(renames[0]?.to).toBe(realpathSync.native(cliPath))
    expect(lstatSync(desktopPath).isSymbolicLink()).toBe(true)
    expect(readMcpServers(cliPath)).toEqual({
      openmotion: { command: 'openmotion-mcp' },
      jimotable: { url: 'http://127.0.0.1:18420/mcp' }
    })

    renames.length = 0
    expect(injector.remove('antigravity').installed).toBe(false)
    expect(renames).toHaveLength(1)
    expect(lstatSync(desktopPath).isSymbolicLink()).toBe(true)
    expect(readMcpServers(cliPath)).toEqual({
      openmotion: { command: 'openmotion-mcp' }
    })
  })

  it('never syncs the antigravity companion when a config map override is set', () => {
    const { homeDir, cliPath, desktopPath } = createAntigravityHome()
    writeJsonFile(cliPath, {
      mcpServers: { openmotion: { command: 'openmotion-mcp' } }
    })
    writeJsonFile(desktopPath, {
      mcpServers: { pencil: { command: 'pencil-mcp' } }
    })
    const overridePath = join(homeDir, 'custom-antigravity.json')
    const injector = new AgentMcpConfigInjector({
      homeDir,
      serverCommand,
      configMap: { antigravity: overridePath }
    })
    const cliBefore = readFileSync(cliPath, 'utf8')
    const desktopBefore = readFileSync(desktopPath, 'utf8')

    const injected = injector.inject('antigravity', 'http')
    expect(injected.configPath).toBe(overridePath)
    expect(injected.installed).toBe(true)
    expect(readMcpServers(overridePath).jimotable).toEqual({
      url: 'http://127.0.0.1:18420/mcp'
    })
    expect(readFileSync(cliPath, 'utf8')).toBe(cliBefore)
    expect(readFileSync(desktopPath, 'utf8')).toBe(desktopBefore)

    expect(injector.remove('antigravity').installed).toBe(false)
    expect(readFileSync(cliPath, 'utf8')).toBe(cliBefore)
    expect(readFileSync(desktopPath, 'utf8')).toBe(desktopBefore)
  })

  it('detects legacy url, serverUrl and array-command entries', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(homeDir, { recursive: true })
    const configMap = {
      cursor: join(homeDir, 'cursor.json'),
      opencode: join(homeDir, 'opencode.json')
    } as const
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand, configMap })

    writeFileSync(
      configMap.cursor,
      `${JSON.stringify({ mcpServers: { jimotable: { serverUrl: 'http://127.0.0.1:18420/mcp' } } })}\n`,
      'utf8'
    )
    expect(injector.detect('cursor').installedTransport).toBe('http')

    writeFileSync(
      configMap.opencode,
      `${JSON.stringify({ mcp: { jimotable: { command: ['node', 'entry.cjs'] } } })}\n`,
      'utf8'
    )
    expect(injector.detect('opencode').installedTransport).toBe('stdio')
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

  it('refuses non-table mcp_servers assignments and preserves the original TOML bytes', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    const codexPath = join(homeDir, '.codex', 'config.toml')
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    const conflicting = [
      'mcp_servers = 42\n',
      'mcp_servers = "bad"\n',
      'mcp_servers = ["bad"]\n',
      'mcp_servers.jimotable = 123\n'
    ]
    for (const original of conflicting) {
      writeFileSync(codexPath, original, 'utf8')
      expect(injector.detect('codex').installed).toBe(false)
      let caught: unknown
      try {
        injector.inject('codex')
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({ code: 'STORAGE_ERROR' })
      expect(readFileSync(codexPath, 'utf8')).toBe(original)

      caught = undefined
      try {
        injector.remove('codex')
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({ code: 'STORAGE_ERROR' })
      expect(readFileSync(codexPath, 'utf8')).toBe(original)
    }
  })

  it('refuses inline-table mcp_servers definitions and preserves the original TOML bytes', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    const codexPath = join(homeDir, '.codex', 'config.toml')
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    const conflicting = [
      'mcp_servers = {}\n',
      'mcp_servers = { other = { command = "x" } }\n',
      '[mcp_servers]\njimotable = { command = "old" }\n',
      '[mcp_servers]\n"jimotable" = { command = "old" }\n',
      'mcp_servers.jimotable = { command = "old" }\n'
    ]
    for (const original of conflicting) {
      writeFileSync(codexPath, original, 'utf8')
      expect(injector.detect('codex').installed).toBe(false)
      expect(injector.detect('codex').installedTransport).toBeUndefined()
      for (const transport of ['http', 'stdio'] as const) {
        let caught: unknown
        try {
          injector.inject('codex', transport)
        } catch (error) {
          caught = error
        }
        expect(caught).toMatchObject({ code: 'STORAGE_ERROR' })
        expect(readFileSync(codexPath, 'utf8')).toBe(original)
      }
      let caughtRemove: unknown
      try {
        injector.remove('codex')
      } catch (error) {
        caughtRemove = error
      }
      expect(caughtRemove).toMatchObject({ code: 'STORAGE_ERROR' })
      expect(readFileSync(codexPath, 'utf8')).toBe(original)
    }
  })

  it('refuses duplicate keys within the same TOML table and preserves the original bytes', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    const codexPath = join(homeDir, '.codex', 'config.toml')
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    const original = '[model]\nname = "gpt-5"\nname = "o4-mini"\n'
    writeFileSync(codexPath, original, 'utf8')

    let caught: unknown
    try {
      injector.inject('codex')
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({ code: 'STORAGE_ERROR' })
    expect(readFileSync(codexPath, 'utf8')).toBe(original)

    caught = undefined
    try {
      injector.remove('codex')
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({ code: 'STORAGE_ERROR' })
    expect(readFileSync(codexPath, 'utf8')).toBe(original)
  })

  it('detects quoted url and command keys inside the Codex jimotable section', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    const codexPath = join(homeDir, '.codex', 'config.toml')
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    const httpUrl = 'http://127.0.0.1:18420/mcp'
    const variants: Array<[string, 'http' | 'stdio']> = [
      [`[mcp_servers.jimotable]\n"url" = "${httpUrl}"\n`, 'http'],
      [`[mcp_servers.jimotable]\n'url' = "${httpUrl}"\n`, 'http'],
      ['[mcp_servers.jimotable]\n"command" = "node"\n', 'stdio'],
      ["[mcp_servers.jimotable]\n'command' = \"node\"\n", 'stdio']
    ]
    for (const [original, transport] of variants) {
      writeFileSync(codexPath, original, 'utf8')
      const detected = injector.detect('codex')
      expect(detected.installed).toBe(true)
      expect(detected.installedTransport).toBe(transport)
    }
  })

  it('decodes escaped TOML keys before refusing inline tables and duplicates', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    const codexPath = join(homeDir, '.codex', 'config.toml')
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })
    const httpUrl = 'http://127.0.0.1:18420/mcp'

    const refused = [
      '"mcp_\\u0073ervers" = {}\n',
      'model = "a"\n"mo\\u0064el" = "b"\n',
      '"\\q" = "b"\n'
    ]
    for (const original of refused) {
      writeFileSync(codexPath, original, 'utf8')
      expect(injector.detect('codex').installed).toBe(false)
      for (const transport of ['http', 'stdio'] as const) {
        let caught: unknown
        try {
          injector.inject('codex', transport)
        } catch (error) {
          caught = error
        }
        expect(caught).toMatchObject({ code: 'STORAGE_ERROR' })
        expect(readFileSync(codexPath, 'utf8')).toBe(original)
      }
      let caughtRemove: unknown
      try {
        injector.remove('codex')
      } catch (error) {
        caughtRemove = error
      }
      expect(caughtRemove).toMatchObject({ code: 'STORAGE_ERROR' })
      expect(readFileSync(codexPath, 'utf8')).toBe(original)
    }

    const decodedTransport = [
      `[mcp_servers.jimotable]\n"\\u0075rl" = "${httpUrl}"\n`,
      `["mcp_\\u0073ervers"."jimotable"]\n"\\u0075rl" = "${httpUrl}"\n`
    ]
    for (const original of decodedTransport) {
      writeFileSync(codexPath, original, 'utf8')
      assertValidCodexToml(original, codexPath)
      const detected = injector.detect('codex')
      expect(detected.installed).toBe(true)
      expect(detected.installedTransport).toBe('http')
    }

    expect(decodeTomlBasicString('mcp_\\u0073ervers')).toBe('mcp_servers')
    expect(decodeTomlBasicString('mo\\u0064el')).toBe('model')
    expect(decodeTomlBasicString('\\u0075rl')).toBe('url')
    for (const invalid of ['\\q', '\\u12', '\\uD800', '\\U00110000', '\\U0000D800', 'trailing\\']) {
      expectStorageError(() => decodeTomlBasicString(invalid))
    }
  })

  it('accepts repeated array-of-tables entries and keeps per-instance duplicate checks', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    const codexPath = join(homeDir, '.codex', 'config.toml')
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    const repeated = [
      '[[skills.config]]',
      'path = "/skills/a"',
      'enabled = true',
      '',
      '[[skills.config]]',
      'path = "/skills/b"',
      'enabled = false',
      ''
    ].join('\n')
    assertValidCodexToml(repeated, codexPath)
    writeFileSync(codexPath, repeated, 'utf8')
    expect(injector.detect('codex').installed).toBe(false)

    expect(injector.inject('codex', 'http').installedTransport).toBe('http')
    let text = readFileSync(codexPath, 'utf8')
    expect(text).toContain('path = "/skills/a"')
    expect(text).toContain('path = "/skills/b"')
    expect(text).toContain('url = "http://127.0.0.1:18420/mcp"')

    expect(injector.inject('codex', 'stdio').installedTransport).toBe('stdio')
    expect(readFileSync(codexPath, 'utf8')).toContain('command = "node"')

    expect(injector.remove('codex').installed).toBe(false)
    text = readFileSync(codexPath, 'utf8')
    expect(text).not.toContain('[mcp_servers.jimotable]')
    expect(text).toContain('path = "/skills/a"')
    expect(text).toContain('path = "/skills/b"')

    const nested = [
      '[[skills.config]]',
      'path = "/first"',
      'enabled = true',
      '',
      '[[skills.config]]',
      'path = "/second"',
      'enabled = false',
      '',
      '[skills.config.env]',
      'FOO = "one"',
      ''
    ].join('\n')
    assertValidCodexToml(nested, codexPath)
    writeFileSync(codexPath, nested, 'utf8')
    expect(injector.detect('codex').installed).toBe(false)
    expect(injector.inject('codex', 'http').installed).toBe(true)
    expect(readFileSync(codexPath, 'utf8')).toContain('[skills.config.env]')
    expect(injector.remove('codex').installed).toBe(false)

    const rejected = [
      '[[skills.config]]\npath = "/a"\npath = "/b"\n',
      '[[mcp_servers]]\ncommand = "x"\n',
      '[[mcp_servers.jimotable]]\ncommand = "x"\n'
    ]
    for (const original of rejected) {
      writeFileSync(codexPath, original, 'utf8')
      let caught: unknown
      try {
        injector.inject('codex')
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({ code: 'STORAGE_ERROR' })
      expect(readFileSync(codexPath, 'utf8')).toBe(original)

      let caughtRemove: unknown
      try {
        injector.remove('codex')
      } catch (error) {
        caughtRemove = error
      }
      expect(caughtRemove).toMatchObject({ code: 'STORAGE_ERROR' })
      expect(readFileSync(codexPath, 'utf8')).toBe(original)
    }
  })

  it('refuses unterminated multiline strings and preserves the original TOML bytes', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    const codexPath = join(homeDir, '.codex', 'config.toml')
    const original = `model = "gpt-5"\nnotes = """unterminated\n[model]\nname = "gpt"\n`
    writeFileSync(codexPath, original, 'utf8')
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand })

    let caught: unknown
    try {
      injector.inject('codex')
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({ code: 'STORAGE_ERROR' })
    expect(readFileSync(codexPath, 'utf8')).toBe(original)
  })

  it('injects, switches and removes inside complex valid Codex TOML', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    const codexPath = join(homeDir, '.codex', 'config.toml')
    writeFileSync(
      codexPath,
      [
        '# Codex config kept by the user',
        'model = "gpt-5"',
        'approval_policy = "on-request"',
        '',
        '[features]',
        'web_search = true',
        '',
        'notes = """',
        '[mcp_servers.jimotable]',
        'this is not a header',
        '"""',
        '',
        '[mcp_servers.other]',
        'command = "other-cli"',
        'args = ["serve", "--flag"]',
        '',
        '[mcp_servers] # table form stays a table',
        'jimotable_disabled = false',
        '',
        '[profiles.fast]',
        'model = "o4-mini"',
        'inline = { temperature = 0.2, tags = ["a", "b"] }',
        ''
      ].join('\n'),
      'utf8'
    )
    const httpUrl = 'http://127.0.0.1:18420/mcp'
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand, httpUrl })

    const http = injector.inject('codex', 'http')
    expect(http.installed).toBe(true)
    expect(http.installedTransport).toBe('http')
    let text = readFileSync(codexPath, 'utf8')
    // One header in the notes multiline string, one real injected section.
    expect(text.match(/^\[mcp_servers\.jimotable\]$/gm) ?? []).toHaveLength(2)
    expect(text).toContain('url = "http://127.0.0.1:18420/mcp"')
    expect(text).toContain('[mcp_servers.other]')
    expect(text).toContain('command = "other-cli"')
    expect(text).toContain('[profiles.fast]')
    expect(text).toContain('inline = { temperature = 0.2, tags = ["a", "b"] }')
    expect(text).toContain('this is not a header')

    const stdio = injector.inject('codex', 'stdio')
    expect(stdio.installedTransport).toBe('stdio')
    text = readFileSync(codexPath, 'utf8')
    expect(text).not.toContain('url = "http://127.0.0.1:18420/mcp"')
    expect(text).toContain(`command = "${serverCommand.command}"`)
    expect(text.match(/^\[mcp_servers\.jimotable\]$/gm) ?? []).toHaveLength(2)

    expect(injector.remove('codex').installed).toBe(false)
    text = readFileSync(codexPath, 'utf8')
    // Only the notes-string occurrence survives; the injected section is gone.
    expect(text.match(/^\[mcp_servers\.jimotable\]$/gm) ?? []).toHaveLength(1)
    expect(text).toContain('this is not a header')
    expect(text).toContain('[mcp_servers.other]')
    expect(text).toContain('command = "other-cli"')
    expect(text).toContain('[profiles.fast]')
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

  it('injects http and stdio for JSON5 clients while preserving comments', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(homeDir, { recursive: true })
    const httpUrl = 'http://127.0.0.1:18420/mcp'
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand, httpUrl })

    const workbuddyPath = join(homeDir, '.workbuddy', 'mcp.json')
    mkdirSync(dirname(workbuddyPath), { recursive: true })
    writeFileSync(
      workbuddyPath,
      '{\n  // keep the workbuddy comment\n  "mcpServers": {}\n}\n',
      'utf8'
    )

    const stdio = injector.inject('workbuddy')
    expect(stdio.installed).toBe(true)
    expect(stdio.installedTransport).toBe('stdio')
    expect(injector.detect('workbuddy').installedTransport).toBe('stdio')
    const stdioText = readFileSync(workbuddyPath, 'utf8')
    expect(stdioText).toContain('// keep the workbuddy comment')
    expect(stdioText).toContain(`"command": "${serverCommand.command}"`)
    expect(stdioText).not.toContain('"url"')

    const http = injector.inject('workbuddy', 'http')
    expect(http.installedTransport).toBe('http')
    expect(injector.detect('workbuddy').installedTransport).toBe('http')
    const httpText = readFileSync(workbuddyPath, 'utf8')
    expect(httpText).toContain('// keep the workbuddy comment')
    expect(httpText).toContain(`"url": "${httpUrl}"`)
    expect(readJson5Entry(httpText, ['mcpServers'], 'jimotable', workbuddyPath)).toEqual({
      url: httpUrl
    })

    expect(injector.inject('codebuddy', 'http').installedTransport).toBe('http')
    const codebuddyPath = injector.getConfigPath('codebuddy')
    expect(readFileSync(codebuddyPath, 'utf8')).toContain(`"url": "${httpUrl}"`)
    expect(injector.inject('codebuddy').installedTransport).toBe('stdio')
    expect(readFileSync(codebuddyPath, 'utf8')).toContain(`"command": "${serverCommand.command}"`)

    expect(injector.inject('openclaw').installedTransport).toBe('stdio')
    const openclawPath = injector.getConfigPath('openclaw')
    expect(
      readJson5Entry(readFileSync(openclawPath, 'utf8'), ['mcp', 'servers'], 'jimotable', openclawPath)
    ).toEqual({ command: serverCommand.command, args: serverCommand.args })
    expect(injector.inject('openclaw', 'http').installedTransport).toBe('http')
    expect(
      readJson5Entry(readFileSync(openclawPath, 'utf8'), ['mcp', 'servers'], 'jimotable', openclawPath)
    ).toEqual({ url: httpUrl })

    expect(injector.remove('workbuddy').installed).toBe(false)
    expect(injector.remove('openclaw').installed).toBe(false)
    expect(readFileSync(workbuddyPath, 'utf8')).toContain('// keep the workbuddy comment')
  })

  it('injects http and stdio for the dsh YAML patch and reports its transport', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(join(homeDir, '.dsh'), { recursive: true })
    const dshPath = join(homeDir, '.dsh', 'cordis.patch.yml')
    writeFileSync(
      dshPath,
      '# keep the dsh header\n- insert:\n    - id: other-plugin\n      name: other\n',
      'utf8'
    )
    const httpUrl = 'http://127.0.0.1:19999/mcp'
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand, httpUrl })

    const stdio = injector.inject('dsh')
    expect(stdio.installed).toBe(true)
    expect(stdio.installedTransport).toBe('stdio')
    expect(injector.detect('dsh').installedTransport).toBe('stdio')
    const readDshEntry = (): Record<string, unknown> | undefined => {
      const parsed = parseYaml(readFileSync(dshPath, 'utf8')) as Array<{
        insert?: Array<{ id?: string; config?: Record<string, unknown> }>
      }> | null
      const children = (parsed ?? []).flatMap((item) => item.insert ?? [])
      return children.find((child) => child.id === 'mcp-jimotable')?.config
    }
    expect(readDshEntry()).toMatchObject({
      transport: 'stdio',
      command: serverCommand.command,
      args: serverCommand.args
    })
    expect(readFileSync(dshPath, 'utf8')).toContain('# keep the dsh header')
    expect(readFileSync(dshPath, 'utf8')).toContain('id: other-plugin')

    const http = injector.inject('dsh', 'http')
    expect(http.installedTransport).toBe('http')
    expect(injector.detect('dsh').installedTransport).toBe('http')
    expect(readDshEntry()).toMatchObject({ transport: 'http', url: httpUrl })
    expect(readDshEntry()).not.toHaveProperty('command')

    expect(injector.remove('dsh').installed).toBe(false)
    expect(readFileSync(dshPath, 'utf8')).toContain('id: other-plugin')
  })

  it('reports installedTransport for all 14 clients in both transport modes', () => {
    const homeDir = join(createTempDirectory(), 'home')
    mkdirSync(homeDir, { recursive: true })
    const httpUrl = 'http://127.0.0.1:18420/mcp'
    const injector = new AgentMcpConfigInjector({ homeDir, serverCommand, httpUrl })

    for (const agentId of MCP_CLIENT_AGENTS) {
      const status = injector.inject(agentId)
      expect(status.installed).toBe(true)
      expect(status.installedTransport).toBe('stdio')
      expect(injector.detect(agentId).installedTransport).toBe('stdio')
    }
    for (const agentId of MCP_CLIENT_AGENTS) {
      const status = injector.inject(agentId, 'http')
      expect(status.installed).toBe(true)
      expect(status.installedTransport).toBe('http')
      expect(injector.detect(agentId).installedTransport).toBe('http')
    }

    expect(readFileSync(join(homeDir, '.codex', 'config.toml'), 'utf8')).toContain(
      `url = "${httpUrl}"`
    )
    expect(readFileSync(join(homeDir, '.dsh', 'cordis.patch.yml'), 'utf8')).toContain(
      'transport: http'
    )
    expect(readFileSync(join(homeDir, '.workbuddy', 'mcp.json'), 'utf8')).toContain(
      `"url": "${httpUrl}"`
    )

    for (const agentId of MCP_CLIENT_AGENTS) {
      expect(injector.remove(agentId).installed).toBe(false)
    }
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

  it('exports explicit recordIds through jimo_export_tabular', async () => {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    cores.push(core)
    const client = await connectLocalServer(core, { allowLocalFilePaths: true })
    const fixture = await createFileFixture(core)
    await core.engine.commitChangeSet(fixture.base.baseId, fixture.table.tableId, {
      operations: [
        { kind: 'CREATE', fields: { [fixture.title.fieldId]: '甲', [fixture.amount.fieldId]: 1 } },
        { kind: 'CREATE', fields: { [fixture.title.fieldId]: '乙', [fixture.amount.fieldId]: 2 } },
        { kind: 'CREATE', fields: { [fixture.title.fieldId]: '丙', [fixture.amount.fieldId]: 3 } }
      ]
    })
    const queried = await core.engine.queryRecords(
      fixture.base.baseId,
      fixture.table.tableId,
      { sorts: [{ fieldId: fixture.amount.fieldId, direction: 'ASC' }] }
    )
    const idByTitle = new Map(
      queried.records.map((record) => [
        String(record.fields[fixture.title.fieldId]),
        record.id
      ])
    )
    const outputPath = join(directory, 'selected-records.csv')
    const exported = await callTool(client, 'jimo_export_tabular', {
      baseId: fixture.base.baseId,
      tableId: fixture.table.tableId,
      outputPath,
      recordIds: [idByTitle.get('丙'), idByTitle.get('甲')],
      query: { sorts: [{ fieldId: fixture.amount.fieldId, direction: 'ASC' }] }
    })
    expect(exported.rowCount).toBe(2)
    const preview = await core.engine.previewTabularImport(
      'csv',
      readFileSync(outputPath).toString('base64')
    )
    expect(preview.sampleRows.map((row) => row['标题'])).toEqual(['甲', '丙'])

    await expect(
      callTool(client, 'jimo_export_tabular', {
        baseId: fixture.base.baseId,
        tableId: fixture.table.tableId,
        outputPath: join(directory, 'empty-selection.csv'),
        recordIds: []
      })
    ).rejects.toThrow(/recordIds/)
  })

  it('exports display values through jimo_export_tabular and rejects invalid valueMode', async () => {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    cores.push(core)
    const client = await connectLocalServer(core, { allowLocalFilePaths: true })
    const fixture = await createFileFixture(core)
    const levelField = await core.engine.createField({
      baseId: fixture.base.baseId,
      tableId: fixture.table.tableId,
      displayName: '级别',
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: {
          options: [{ key: 'ka', label: 'KA大客户', color: 'blue' }]
        },
        nullable: true,
        defaultValue: null
      }
    })
    const activeField = await core.engine.createField({
      baseId: fixture.base.baseId,
      tableId: fixture.table.tableId,
      displayName: '启用',
      fieldType: 'boolean'
    })
    await core.engine.commitChangeSet(fixture.base.baseId, fixture.table.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: {
            [fixture.title.fieldId]: '甲',
            [fixture.amount.fieldId]: 1,
            [levelField.fieldId]: 'ka',
            [activeField.fieldId]: true
          }
        }
      ]
    })

    const displayPath = join(directory, 'display.csv')
    const displayExport = await callTool(client, 'jimo_export_tabular', {
      baseId: fixture.base.baseId,
      tableId: fixture.table.tableId,
      outputPath: displayPath,
      valueMode: 'display',
      fieldIds: [fixture.title.fieldId, levelField.fieldId, activeField.fieldId]
    })
    expect(displayExport.rowCount).toBe(1)
    const displayPreview = await core.engine.previewTabularImport(
      'csv',
      readFileSync(displayPath).toString('base64')
    )
    expect(displayPreview.sampleRows[0]).toEqual({
      标题: '甲',
      级别: 'KA大客户',
      启用: '是'
    })

    const rawPath = join(directory, 'raw.csv')
    await callTool(client, 'jimo_export_tabular', {
      baseId: fixture.base.baseId,
      tableId: fixture.table.tableId,
      outputPath: rawPath,
      fieldIds: [levelField.fieldId, activeField.fieldId]
    })
    const rawPreview = await core.engine.previewTabularImport(
      'csv',
      readFileSync(rawPath).toString('base64')
    )
    expect(rawPreview.sampleRows[0]).toEqual({ 级别: 'ka', 启用: 'true' })

    const invalid = await client.callTool({
      name: 'jimo_export_tabular',
      arguments: {
        baseId: fixture.base.baseId,
        tableId: fixture.table.tableId,
        outputPath: join(directory, 'invalid.csv'),
        valueMode: 'bogus'
      }
    })
    expect(invalid.isError).toBe(true)
  })
})


describe('JimoTable MCP table management and backlinks tools', () => {
  it('reorders, duplicates and lists record backlinks with validated inputs', async () => {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    cores.push(core)
    activeServer = createJimoMcpServer(core)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    activeClient = new Client({ name: 'jimotable-new-tools', version: '1.0.0' })
    await activeServer.connect(serverTransport)
    await activeClient.connect(clientTransport)

    const listed = await activeClient.listTools()
    const toolNames = listed.tools.map((tool) => tool.name)
    expect(toolNames).toEqual(
      expect.arrayContaining([
        'jimo_reorder_table',
        'jimo_duplicate_table',
        'jimo_list_record_backlinks'
      ])
    )

    const base = (await callTool(activeClient, 'jimo_create_base', {
      displayName: 'MCP New Tools'
    })) as unknown as CatalogBase
    const target = (await callTool(activeClient, 'jimo_create_table', {
      baseId: base.baseId,
      displayName: 'Targets',
      initialFields: [{ displayName: 'Name', fieldType: 'short_text' }]
    })) as unknown as CatalogTable
    const targetSchema = (await callTool(activeClient, 'jimo_get_base_schema', {
      baseId: base.baseId
    })) as unknown as { fieldsByTableId: Record<string, CatalogField[]> }
    const label = targetSchema.fieldsByTableId[target.tableId]![0]!
    const targetRecord = (
      (await callTool(activeClient, 'jimo_commit_changeset', {
        baseId: base.baseId,
        tableId: target.tableId,
        request: {
          operations: [{ kind: 'CREATE', fields: { [label.fieldId]: 'Target' } }]
        }
      })) as unknown as { records: Array<{ id: string }> }
    ).records[0]!
    const source = (await callTool(activeClient, 'jimo_create_table', {
      baseId: base.baseId,
      displayName: 'Sources',
      initialFields: [
        { displayName: 'Title', fieldType: 'short_text' },
        {
          displayName: 'Target',
          fieldType: 'relation',
          definition: {
            type: 'relation',
            config: {
              cardinality: 'SINGLE',
              targetTableId: target.tableId,
              labelFieldId: label.fieldId,
              onDelete: 'SET_NULL'
            },
            nullable: true,
            defaultValue: null
          }
        }
      ]
    })) as unknown as CatalogTable

    const reordered = (await callTool(activeClient, 'jimo_reorder_table', {
      baseId: base.baseId,
      tableId: source.tableId,
      targetOrder: 0
    })) as unknown as CatalogTable[]
    expect(reordered[0]?.tableId).toBe(source.tableId)

    const copy = (await callTool(activeClient, 'jimo_duplicate_table', {
      baseId: base.baseId,
      sourceTableId: source.tableId,
      displayName: 'Sources 副本',
      includeRecords: false
    })) as unknown as CatalogTable
    expect(copy.displayName).toBe('Sources 副本')
    const schemaAfter = (await callTool(activeClient, 'jimo_get_base_schema', {
      baseId: base.baseId
    })) as unknown as { tables: CatalogTable[] }
    expect(schemaAfter.tables.some((table) => table.tableId === copy.tableId)).toBe(true)

    const sourceSchema = (await callTool(activeClient, 'jimo_get_base_schema', {
      baseId: base.baseId
    })) as unknown as { fieldsByTableId: Record<string, CatalogField[]> }
    const sourceFields = sourceSchema.fieldsByTableId[source.tableId] ?? []
    const titleField = sourceFields.find((field) => field.displayName === 'Title')!
    const relationField = sourceFields.find((field) => field.fieldType === 'relation')!
    await callTool(activeClient, 'jimo_commit_changeset', {
      baseId: base.baseId,
      tableId: source.tableId,
      request: {
        operations: [
          {
            kind: 'CREATE',
            fields: {
              [titleField.fieldId]: 'Source row',
              [relationField.fieldId]: targetRecord.id
            }
          }
        ]
      }
    })
    const backlinks = (await callTool(activeClient, 'jimo_list_record_backlinks', {
      baseId: base.baseId,
      tableId: target.tableId,
      recordId: targetRecord.id,
      limitPerField: 1
    })) as unknown as Array<{
      sourceTableId: string
      totalCount: number
      records: Array<{ label: string }>
    }>
    expect(backlinks).toHaveLength(1)
    expect(backlinks[0]).toMatchObject({
      sourceTableId: source.tableId,
      totalCount: 1,
      records: [{ label: 'Source row' }]
    })

    await expect(
      callTool(activeClient, 'jimo_list_record_backlinks', {
        baseId: base.baseId,
        tableId: target.tableId,
        recordId: targetRecord.id,
        limitPerField: 0
      })
    ).rejects.toThrow()
    await expect(
      callTool(activeClient, 'jimo_reorder_table', {
        baseId: base.baseId,
        tableId: source.tableId,
        targetOrder: -1
      })
    ).rejects.toThrow()
  })
})

describe('JimoTable MCP starter template tools', () => {
  it('lists built-in starter templates and atomically applies one', async () => {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    cores.push(core)
    activeServer = createJimoMcpServer(core)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    activeClient = new Client({ name: 'jimotable-templates', version: '1.0.0' })
    await activeServer.connect(serverTransport)
    await activeClient.connect(clientTransport)

    const listed = await activeClient.listTools()
    const toolNames = listed.tools.map((tool) => tool.name)
    expect(toolNames).toEqual(
      expect.arrayContaining(['jimo_list_starter_templates', 'jimo_apply_starter_template'])
    )

    const templates = (await callTool(activeClient, 'jimo_list_starter_templates')) as unknown as Array<{
      id: string
      name: string
      tableCount: number
      totalFieldCount: number
      totalSampleRecordCount: number
    }>
    expect(templates.map((template) => template.id)).toEqual([
      'crm-pipeline',
      'project-delivery',
      'content-studio',
      'personal-hub'
    ])
    expect(templates[0]).toMatchObject({
      name: 'CRM 客户与商机管理',
      tableCount: 5,
      totalFieldCount: 43,
      totalSampleRecordCount: 23
    })

    const applied = (await callTool(activeClient, 'jimo_apply_starter_template', {
      templateId: 'content-studio',
      displayName: 'MCP 内容工作室',
      includeSampleRecords: false
    })) as unknown as {
      base: CatalogBase
      tables: CatalogTable[]
      primaryTableId: string
      createdRecordCount: number
    }
    expect(applied.base.displayName).toBe('MCP 内容工作室')
    expect(applied.tables).toHaveLength(4)
    expect(applied.createdRecordCount).toBe(0)
    expect(applied.primaryTableId).toBe(applied.tables[0]?.tableId)

    const bases = (await callTool(activeClient, 'jimo_list_bases')) as unknown as CatalogBase[]
    expect(bases.some((base) => base.baseId === applied.base.baseId)).toBe(true)

    const withSamples = (await callTool(activeClient, 'jimo_apply_starter_template', {
      templateId: 'personal-hub',
      displayName: 'MCP 个人中心'
    })) as unknown as { createdRecordCount: number; tables: CatalogTable[] }
    expect(withSamples.tables).toHaveLength(3)
    expect(withSamples.createdRecordCount).toBe(13)

    await expect(
      callTool(activeClient, 'jimo_apply_starter_template', {
        templateId: 'missing-template',
        displayName: '不存在'
      })
    ).rejects.toThrow(/Starter template not found/)
    await expect(
      callTool(activeClient, 'jimo_apply_starter_template', {
        templateId: 'crm-pipeline',
        displayName: '   '
      })
    ).rejects.toThrow()

    const baseCountBeforeStrictRejects = (
      (await callTool(activeClient, 'jimo_list_bases')) as unknown as CatalogBase[]
    ).length
    await expect(
      callTool(activeClient, 'jimo_apply_starter_template', {
        templateId: 'crm-pipeline',
        displayName: 'Strict Typo',
        includeSampleRecord: false
      })
    ).rejects.toThrow()
    await expect(
      callTool(activeClient, 'jimo_apply_starter_template', {
        input: { templateId: 'crm-pipeline', displayName: 'Strict Wrapped' }
      })
    ).rejects.toThrow()
    await expect(
      callTool(activeClient, 'jimo_apply_starter_template', {
        templateId: 'crm-pipeline',
        displayName: 'Strict Non Boolean',
        includeSampleRecords: 'false'
      })
    ).rejects.toThrow()
    const baseCountAfterStrictRejects = (
      (await callTool(activeClient, 'jimo_list_bases')) as unknown as CatalogBase[]
    ).length
    expect(baseCountAfterStrictRejects).toBe(baseCountBeforeStrictRejects)
  })
})
