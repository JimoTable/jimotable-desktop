// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { JimoError } from '@shared/errors/jimo-error'
import type {
  BaseSchemaSnapshot,
  CatalogBase,
  CatalogField,
  CatalogTable,
  NamedView,
  TrashRecordItem,
  TrashTableItem
} from '@shared/catalog/catalog-types'
import type {
  DataRecord,
  QueryFilterNode,
  RecordQueryRequest,
  RecordQueryResponse
} from '@shared/query-dsl/query-dsl-types'

const now = '2026-01-01T00:00:00.000Z'
const base: CatalogBase = {
  baseId: 'base_1',
  displayName: '产品',
  schemaVersion: 1,
  createdAt: now,
  updatedAt: now
}
const table: CatalogTable = {
  tableId: 'tbl_1',
  baseId: base.baseId,
  displayName: '任务',
  displayOrder: 0,
  schemaVersion: 1,
  deletedAt: null,
  createdAt: now,
  updatedAt: now
}
const titleField: CatalogField = {
  fieldId: 'fld_title',
  tableId: table.tableId,
  baseId: base.baseId,
  displayName: '标题',
  fieldType: 'short_text',
  ordinal: 0,
  unique: false,
  definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null },
  createdAt: now,
  updatedAt: now
}
const statusField: CatalogField = {
  fieldId: 'fld_status',
  tableId: table.tableId,
  baseId: base.baseId,
  displayName: '状态',
  fieldType: 'single_select',
  ordinal: 1,
  unique: false,
  definition: {
    type: 'single_select',
    config: {
      options: [
        { key: 'todo', label: '待处理', color: 'blue' },
        { key: 'done', label: '已完成', color: 'green' }
      ]
    },
    nullable: true,
    defaultValue: 'todo'
  },
  createdAt: now,
  updatedAt: now
}
const schema: BaseSchemaSnapshot = {
  base,
  tables: [table],
  fieldsByTableId: { [table.tableId]: [titleField, statusField] }
}
const record: DataRecord = {
  id: 'rec_1',
  version: 1,
  fields: { fld_title: 'A', fld_status: 'todo' },
  createdAt: now,
  updatedAt: now,
  deletedAt: null
}
const view: NamedView = {
  viewId: 'view_1',
  baseId: base.baseId,
  tableId: table.tableId,
  displayName: '本周待处理',
  displayOrder: 0,
  isDefault: false,
  config: {
    filter: {
      kind: 'predicate',
      fieldId: statusField.fieldId,
      operator: 'EQ',
      value: { type: 'STRING', value: 'todo' }
    },
    sorts: [{ fieldId: titleField.fieldId, direction: 'ASC' }],
    hiddenFieldIds: [],
    columnWidths: {}
  },
  createdAt: now,
  updatedAt: now
}
const trashRecord: TrashRecordItem = {
  recordId: record.id,
  baseId: base.baseId,
  tableId: table.tableId,
  tableDisplayName: table.displayName,
  version: 3,
  fields: record.fields,
  deletedAt: now
}
const trashTable: TrashTableItem = {
  tableId: 'tbl_deleted',
  baseId: base.baseId,
  displayName: '旧表',
  deletedAt: now
}

const { fakeApi } = vi.hoisted(() => ({
  fakeApi: {
    getRuntimeStatus: vi.fn(),
    listBases: vi.fn(),
    deleteBase: vi.fn(),
    getBaseSchema: vi.fn(),
    queryRecords: vi.fn(),
    listViews: vi.fn(),
    saveView: vi.fn(),
    deleteView: vi.fn(),
    commitChangeSet: vi.fn(),
    listTrashTables: vi.fn(),
    listTrashRecords: vi.fn(),
    restoreTable: vi.fn(),
    purgeRecord: vi.fn(),
    purgeTable: vi.fn(),
    emptyBaseTrash: vi.fn(),
    createField: vi.fn(),
    updateField: vi.fn(),
    deleteField: vi.fn()
  }
}))

vi.mock('../api/runtime-transport', () => ({ runtimeApi: fakeApi }))

import { useRecordsStore } from './records-store'
import { useTrashStore } from './trash-store'
import { useWorkspaceStore } from './workspace-store'

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function resetFakeApi(): void {
  for (const mock of Object.values(fakeApi)) {
    mock.mockReset()
  }
  fakeApi.getRuntimeStatus.mockResolvedValue({
    httpListening: true,
    httpPort: 18080,
    bindHost: '127.0.0.1',
    loopbackApiUrl: 'http://127.0.0.1:18080',
    lanApiUrls: [],
    lanIpv4Addresses: [],
    openApiUrl: 'http://127.0.0.1:18080/api/v1/openapi.json',
    mcpHttpUrl: 'http://127.0.0.1:18080/mcp',
    userDataDir: '/tmp/jimo',
    sqlitePath: '/tmp/jimo/workspace.sqlite',
    accessConfig: {
      httpPort: 18080,
      lanEnabled: false,
      lanAccessKeyEnabled: true,
      lanAccessKey: '',
      mcpHttpEnabled: true,
      trayKeepAlive: true
    },
    mcpStdioCommand: { command: 'jimotable', args: ['mcp'] },
    mcpEnvironment: { ephemeralStdioPath: false, recommendedTransport: 'http' },
    mcpClients: []
  })
  fakeApi.listBases.mockResolvedValue([base])
  // Store reordering mutates the mounted schema, so every test gets a fresh snapshot.
  fakeApi.getBaseSchema.mockResolvedValue(JSON.parse(JSON.stringify(schema)))
  fakeApi.queryRecords.mockResolvedValue({
    records: [record],
    totalCount: 1,
    limit: 100,
    offset: 0,
    hasMore: false,
    groupBuckets: []
  })
  fakeApi.listViews.mockResolvedValue([])
  fakeApi.saveView.mockResolvedValue(view)
  fakeApi.listTrashTables.mockResolvedValue([trashTable])
  fakeApi.listTrashRecords.mockResolvedValue([trashRecord])
  fakeApi.restoreTable.mockResolvedValue({ ...table, tableId: trashTable.tableId })
  fakeApi.purgeRecord.mockResolvedValue({ ok: true })
  fakeApi.purgeTable.mockResolvedValue({ ok: true })
  fakeApi.emptyBaseTrash.mockResolvedValue({ purgedTables: 1, purgedRecords: 1 })
  fakeApi.deleteView.mockResolvedValue({ ok: true })
}

beforeEach(() => {
  localStorage.clear()
  window.sessionStorage.clear()
  setActivePinia(createPinia())
  resetFakeApi()
})

describe('workspace store', () => {
  it('loads the base and selects its first table', async () => {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()

    expect(fakeApi.listBases).toHaveBeenCalledTimes(1)
    expect(fakeApi.getBaseSchema).toHaveBeenCalledWith(base.baseId)
    expect(workspace.bases).toHaveLength(1)
    expect(workspace.activeBaseId).toBe(base.baseId)
    expect(workspace.tables).toHaveLength(1)
    expect(workspace.activeTableId).toBe(table.tableId)
    expect(workspace.fields.map((field) => field.fieldId)).toEqual([
      titleField.fieldId,
      statusField.fieldId
    ])
  })

  it('switches bases and tables through schema reloads', async () => {
    const secondBase: CatalogBase = { ...base, baseId: 'base_2', displayName: '运营' }
    const secondTable: CatalogTable = { ...table, tableId: 'tbl_2', displayName: '活动' }
    fakeApi.listBases.mockResolvedValue([base, secondBase])
    fakeApi.getBaseSchema.mockResolvedValue({
      base: secondBase,
      tables: [secondTable],
      fieldsByTableId: { [secondTable.tableId]: [titleField] }
    })

    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    await workspace.selectBase(secondBase.baseId)

    expect(fakeApi.getBaseSchema).toHaveBeenLastCalledWith(secondBase.baseId)
    expect(workspace.activeBaseId).toBe(secondBase.baseId)
    expect(workspace.activeTableId).toBe(secondTable.tableId)

    workspace.selectTable(null)
    expect(workspace.activeTableId).toBeNull()
  })

  it('keeps the latest Base selection when schema responses arrive out of order', async () => {
    const tableA: CatalogTable = { ...table, tableId: 'tbl_a', displayName: 'A 表' }
    const tableB: CatalogTable = { ...table, tableId: 'tbl_b', displayName: 'B 表' }
    const baseA: CatalogBase = { ...base, baseId: 'base_a', displayName: 'A' }
    const baseB: CatalogBase = { ...base, baseId: 'base_b', displayName: 'B' }
    const schemaA: BaseSchemaSnapshot = {
      base: baseA,
      tables: [tableA],
      fieldsByTableId: { [tableA.tableId]: [titleField] }
    }
    const schemaB: BaseSchemaSnapshot = {
      base: baseB,
      tables: [tableB],
      fieldsByTableId: { [tableB.tableId]: [titleField] }
    }
    const requestA = deferred<BaseSchemaSnapshot>()
    const requestB = deferred<BaseSchemaSnapshot>()
    fakeApi.getBaseSchema.mockImplementation((baseId: string) =>
      baseId === baseA.baseId ? requestA.promise : requestB.promise
    )

    const workspace = useWorkspaceStore()
    const pendingA = workspace.selectBase(baseA.baseId)
    const pendingB = workspace.selectBase(baseB.baseId)
    requestB.resolve(schemaB)
    await pendingB
    requestA.resolve(schemaA)
    await pendingA

    expect(workspace.activeBaseId).toBe(baseB.baseId)
    expect(workspace.schema?.base.baseId).toBe(baseB.baseId)
    expect(workspace.activeTableId).toBe(tableB.tableId)
    expect(workspace.schemaLoading).toBe(false)
  })

  it('silently reloads bases and the active schema without toggling skeletons', async () => {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    expect(workspace.schema?.base.baseId).toBe(base.baseId)

    const silentBases = workspace.loadBases({ silent: true })
    expect(workspace.loading).toBe(false)
    await silentBases
    expect(fakeApi.listBases).toHaveBeenCalledTimes(2)
    expect(workspace.schema?.base.baseId).toBe(base.baseId)

    const pendingSchema = deferred<BaseSchemaSnapshot>()
    fakeApi.getBaseSchema.mockReturnValueOnce(pendingSchema.promise)
    const silentSchema = workspace.refreshActiveSchema({ silent: true })
    expect(workspace.schemaLoading).toBe(false)
    // The previous snapshot stays mounted until the refreshed one arrives.
    expect(workspace.schema?.tables).toHaveLength(1)
    pendingSchema.resolve(schema)
    await silentSchema
    expect(workspace.schemaLoading).toBe(false)
    expect(workspace.schema?.base.baseId).toBe(base.baseId)
  })

  it('keeps the user table switch when a silent schema refresh resolves later', async () => {
    const tableA: CatalogTable = { ...table, tableId: 'tbl_a', displayName: '表 A' }
    const tableB: CatalogTable = { ...table, tableId: 'tbl_b', displayName: '表 B' }
    const twoTableSchema: BaseSchemaSnapshot = {
      base,
      tables: [tableA, tableB],
      fieldsByTableId: { [tableA.tableId]: [titleField], [tableB.tableId]: [titleField] }
    }
    const workspace = useWorkspaceStore()
    workspace.activeBaseId = base.baseId
    workspace.activeTableId = tableA.tableId
    workspace.schema = twoTableSchema

    const pendingSchema = deferred<BaseSchemaSnapshot>()
    fakeApi.getBaseSchema.mockReturnValueOnce(pendingSchema.promise)
    const refresh = workspace.refreshActiveSchema({ silent: true })
    workspace.selectTable(tableB.tableId)
    pendingSchema.resolve(twoTableSchema)
    await refresh

    expect(workspace.activeTableId).toBe(tableB.tableId)
  })

  it('invalidates a pending schema load when the active Base is deleted', async () => {
    const tableA: CatalogTable = { ...table, tableId: 'tbl_a' }
    const tableB: CatalogTable = { ...table, tableId: 'tbl_b' }
    const baseA: CatalogBase = { ...base, baseId: 'base_a', displayName: 'A' }
    const baseB: CatalogBase = { ...base, baseId: 'base_b', displayName: 'B' }
    const schemaB: BaseSchemaSnapshot = {
      base: baseB,
      tables: [tableB],
      fieldsByTableId: { [tableB.tableId]: [titleField] }
    }
    const pendingA = deferred<BaseSchemaSnapshot>()
    fakeApi.getBaseSchema.mockImplementation((baseId: string) =>
      baseId === baseB.baseId ? Promise.resolve(schemaB) : pendingA.promise
    )
    fakeApi.deleteBase.mockResolvedValue({ ok: true })
    const workspace = useWorkspaceStore()
    workspace.bases = [baseA, baseB]
    workspace.activeBaseId = baseA.baseId
    const pendingSelect = workspace.selectBase(baseA.baseId)
    await workspace.deleteBase(baseA.baseId)
    pendingA.resolve({
      base: baseA,
      tables: [tableA],
      fieldsByTableId: { [tableA.tableId]: [titleField] }
    })
    await pendingSelect

    expect(workspace.bases.map((candidate) => candidate.baseId)).toEqual([baseB.baseId])
    expect(workspace.activeBaseId).toBe(baseB.baseId)
    expect(workspace.schema?.base.baseId).toBe(baseB.baseId)
    expect(workspace.activeTableId).toBe(tableB.tableId)
  })
})

describe('workspace settings view state', () => {
  it('opens settings with an optional deep-linked section and closes it', () => {
    const workspace = useWorkspaceStore()
    expect(workspace.settingsOpen).toBe(false)
    expect(workspace.activeSettingsSection).toBe('appearance')

    workspace.openSettings('network')
    expect(workspace.settingsOpen).toBe(true)
    expect(workspace.activeSettingsSection).toBe('network')

    workspace.openSettings()
    expect(workspace.settingsOpen).toBe(true)
    expect(workspace.activeSettingsSection).toBe('network')

    workspace.openSettings('storage')
    expect(workspace.activeSettingsSection).toBe('storage')

    workspace.closeSettings()
    expect(workspace.settingsOpen).toBe(false)
    expect(workspace.activeSettingsSection).toBe('storage')
  })

  it('no longer exposes any three-tier density state', () => {
    const workspace = useWorkspaceStore()
    expect('density' in workspace).toBe(false)
    expect('setDensity' in workspace).toBe(false)
  })
})

describe('records store', () => {
  async function readyRecords() {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    return { workspace, records }
  }

  it('passes filter and sort DSL to queryRecords and applies a named view', async () => {
    const { records } = await readyRecords()
    records.setFilter({
      kind: 'predicate',
      fieldId: statusField.fieldId,
      operator: 'EQ',
      value: { type: 'STRING', value: 'todo' }
    })
    records.setSorts([{ fieldId: titleField.fieldId, direction: 'DESC' }])
    await records.loadRecords()

    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        filter: expect.objectContaining({ fieldId: statusField.fieldId }),
        sorts: [{ fieldId: titleField.fieldId, direction: 'DESC' }]
      })
    )

    fakeApi.listViews.mockResolvedValue([view])
    await records.loadViews()
    await records.applyView(view.viewId)
    expect(records.activeViewId).toBe(view.viewId)
    expect(records.filter).toEqual(view.config.filter)
    expect(records.sorts).toEqual(view.config.sorts)
  })

  it('updates a cell with expectedVersion and refreshes the local record', async () => {
    const { records } = await readyRecords()
    const updated: DataRecord = {
      ...record,
      version: 2,
      fields: { ...record.fields, fld_title: 'B' },
      updatedAt: '2026-01-02T00:00:00.000Z'
    }
    fakeApi.commitChangeSet.mockResolvedValue({ records: [updated], deletedRecordIds: [] })

    const ok = await records.updateRecordCell(record.id, titleField.fieldId, 'B')
    expect(ok).toBe(true)
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            kind: 'UPDATE',
            recordId: record.id,
            expectedVersion: 1
          })
        ]
      })
    )
    expect(records.records[0]?.version).toBe(2)
    expect(records.records[0]?.fields.fld_title).toBe('B')
  })

  it('surfaces a readable version conflict without corrupting the row', async () => {
    const { records } = await readyRecords()
    fakeApi.commitChangeSet.mockRejectedValue(
      new JimoError('VERSION_CONFLICT', 'stale record')
    )

    const ok = await records.updateRecordCell(record.id, titleField.fieldId, 'stale')
    expect(ok).toBe(false)
    expect(records.error).toContain('刷新')
    expect(records.records[0]?.version).toBe(1)
  })

  it('saves the current filter, sort and column state as a named view', async () => {
    const { records } = await readyRecords()
    records.setFilter(view.config.filter)
    records.setSorts(view.config.sorts)
    records.toggleFieldHidden(statusField.fieldId)
    records.setColumnWidth(titleField.fieldId, 240)
    fakeApi.listViews.mockResolvedValue([view])

    const saved = await records.saveCurrentAsView(view.displayName)
    expect(saved?.viewId).toBe(view.viewId)
    expect(fakeApi.saveView).toHaveBeenCalledWith(
      expect.objectContaining({
        baseId: base.baseId,
        tableId: table.tableId,
        displayName: view.displayName,
        config: expect.objectContaining({
          filter: view.config.filter,
          sorts: view.config.sorts,
          hiddenFieldIds: [statusField.fieldId],
          columnWidths: { [titleField.fieldId]: 240 }
        })
      })
    )
    expect(records.views).toHaveLength(1)
    expect(records.activeViewId).toBe(view.viewId)
    const savedConfig = fakeApi.saveView.mock.calls[0]?.[0]?.config ?? {}
    expect(savedConfig).not.toHaveProperty('density')
  })

  it('silently refreshes records without loading skeletons or resetting query state', async () => {
    const { records } = await readyRecords()
    const filter: QueryFilterNode = {
      kind: 'predicate',
      fieldId: statusField.fieldId,
      operator: 'EQ',
      value: { type: 'STRING', value: 'todo' }
    }
    records.setFilter(filter)
    records.setSorts([{ fieldId: titleField.fieldId, direction: 'DESC' }])
    records.setSearchKeyword('alpha')
    await records.loadRecords()
    fakeApi.queryRecords.mockClear()

    const silentLoad = records.loadRecords({ silent: true })
    expect(records.loading).toBe(false)
    await silentLoad
    expect(records.loading).toBe(false)
    expect(records.filter).toEqual(filter)
    expect(records.sorts).toEqual([{ fieldId: titleField.fieldId, direction: 'DESC' }])
    expect(records.searchKeyword).toBe('alpha')
    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        filter,
        sorts: [{ fieldId: titleField.fieldId, direction: 'DESC' }],
        searchKeyword: 'alpha'
      })
    )

    const pendingPage = deferred<RecordQueryResponse>()
    fakeApi.queryRecords.mockReturnValueOnce(pendingPage.promise)
    const foregroundLoad = records.loadRecords()
    expect(records.loading).toBe(true)
    pendingPage.resolve({
      records: [record],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    await foregroundLoad
    expect(records.loading).toBe(false)
  })

  it('preserves unchanged record identities during a silent external refresh', async () => {
    const { records } = await readyRecords()
    const sibling: DataRecord = {
      ...record,
      id: 'rec_2',
      fields: { ...record.fields, fld_title: 'B' }
    }
    records.records = [record, sibling]
    const unchangedRow = records.records[0]
    const refreshedSibling: DataRecord = {
      ...sibling,
      version: 2,
      updatedAt: '2026-01-02T00:00:00.000Z',
      fields: { ...sibling.fields, fld_title: 'B2' }
    }
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [{ ...record, fields: { ...record.fields } }, refreshedSibling],
      totalCount: 2,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })

    await records.loadRecords({ silent: true })

    expect(records.records[0]).toBe(unchangedRow)
    expect(records.records[1]).toEqual(refreshedSibling)
  })

  it('honors an explicit expectedVersion for dirty inspector drafts', async () => {
    const { records } = await readyRecords()
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [{ ...record, version: 4 }],
      deletedRecordIds: []
    })

    await records.updateRecordFields(
      'rec_1',
      { fld_title: 'draft' },
      { expectedVersion: 2 }
    )

    expect(fakeApi.commitChangeSet).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [
          expect.objectContaining({ kind: 'UPDATE', recordId: 'rec_1', expectedVersion: 2 })
        ]
      })
    )
  })

  it('tracks external sync markers and yields to the next user save', async () => {
    const { records } = await readyRecords()
    records.markSynced('mcp', '2026-01-01T01:02:03.000Z')
    expect(records.lastSyncedAt).toBe('2026-01-01T01:02:03.000Z')
    expect(records.lastSyncedOrigin).toBe('mcp')

    records.markSynced('ui', '2026-01-01T02:00:00.000Z')
    expect(records.lastSyncedAt).toBe('2026-01-01T01:02:03.000Z')

    records.markSynced('external_sqlite')
    expect(records.lastSyncedOrigin).toBe('external_sqlite')

    fakeApi.commitChangeSet.mockResolvedValue({ records: [record], deletedRecordIds: [] })
    await records.createRecord({ [titleField.fieldId]: 'new row' })
    expect(records.lastSavedAt).not.toBeNull()
    expect(records.lastSyncedAt).toBeNull()
    expect(records.lastSyncedOrigin).toBeNull()
  })

  it('ignores a stale page response after the filter changes', async () => {
    const { records } = await readyRecords()
    const oldPage = deferred<RecordQueryResponse>()
    const newPage = deferred<RecordQueryResponse>()
    fakeApi.queryRecords.mockImplementation(
      (_baseId: string, _tableId: string, query: RecordQueryRequest) =>
        query.searchKeyword === 'old' ? oldPage.promise : newPage.promise
    )
    const oldRecord: DataRecord = {
      ...record,
      id: 'rec_old',
      fields: { ...record.fields, fld_title: 'old row' }
    }
    const newRecord: DataRecord = {
      ...record,
      id: 'rec_new',
      fields: { ...record.fields, fld_title: 'new row' }
    }

    records.setSearchKeyword('old')
    const pendingOld = records.loadRecords()
    records.setSearchKeyword('new')
    const pendingNew = records.loadRecords()
    newPage.resolve({
      records: [newRecord],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    await pendingNew
    oldPage.resolve({
      records: [oldRecord],
      totalCount: 99,
      limit: 100,
      offset: 100,
      hasMore: false,
      groupBuckets: [{ groupValue: 'old', count: 99 }]
    })
    await pendingOld

    expect(records.searchKeyword).toBe('new')
    expect(records.records[0]?.id).toBe('rec_new')
    expect(records.offset).toBe(0)
    expect(records.groupBuckets).toEqual([])
  })

  it('ignores a stale named-view list after switching tables', async () => {
    const { workspace, records } = await readyRecords()
    const oldViews = deferred<NamedView[]>()
    const newViews = deferred<NamedView[]>()
    fakeApi.listViews.mockImplementation((_baseId: string, tableId: string) =>
      tableId === 'tbl_1' ? oldViews.promise : newViews.promise
    )
    workspace.activeTableId = 'tbl_1'
    const pendingOld = records.loadViews()
    workspace.activeTableId = 'tbl_2'
    const pendingNew = records.loadViews()
    newViews.resolve([{ ...view, tableId: 'tbl_2', viewId: 'view_new' }])
    await pendingNew
    oldViews.resolve([view])
    await pendingOld

    expect(records.views.map((candidate) => candidate.viewId)).toEqual(['view_new'])
  })

  it('refreshes the active filter after an update and tolerates legacy view density', async () => {
    const { workspace, records } = await readyRecords()
    const filter: QueryFilterNode = {
      kind: 'predicate',
      fieldId: statusField.fieldId,
      operator: 'EQ',
      value: { type: 'STRING', value: 'todo' }
    }
    records.setFilter(filter)
    fakeApi.commitChangeSet.mockResolvedValue({
      records: [{ ...record, version: 2 }],
      deletedRecordIds: []
    })
    fakeApi.queryRecords.mockResolvedValue({
      records: [],
      totalCount: 0,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    const ok = await records.updateRecordCell(record.id, statusField.fieldId, 'done')
    expect(ok).toBe(true)
    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({ filter })
    )
    expect(records.totalCount).toBe(0)
    expect(records.records).toEqual([])

    const legacyView: NamedView = {
      ...view,
      viewId: 'view_legacy_density',
      config: { ...view.config, density: 'comfortable' }
    }
    fakeApi.listViews.mockResolvedValue([legacyView])
    await records.loadViews()
    await records.applyView(legacyView.viewId)
    expect(records.activeViewId).toBe(legacyView.viewId)
    expect(records.filter).toEqual(legacyView.config.filter)
    expect('density' in workspace).toBe(false)
  })
})

describe('workspace field reordering', () => {
  it('optimistically reorders ordinals before reconciling the server schema', async () => {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const reordered: CatalogField[] = [
      { ...statusField, ordinal: 0 },
      { ...titleField, ordinal: 1 }
    ]
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: reordered }
    })
    const pendingUpdate = deferred<CatalogField>()
    fakeApi.updateField.mockReturnValue(pendingUpdate.promise)

    const pending = workspace.reorderField(table.tableId, statusField.fieldId, 0)
    // Optimistic state is visible before the backend answers.
    expect(workspace.fields.map((field) => field.fieldId)).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])
    expect(workspace.fields.map((field) => field.ordinal)).toEqual([0, 1])
    pendingUpdate.resolve(statusField)
    await pending

    expect(fakeApi.updateField).toHaveBeenCalledWith({
      baseId: base.baseId,
      tableId: table.tableId,
      fieldId: statusField.fieldId,
      ordinal: 0
    })
    expect(workspace.fields.map((field) => field.fieldId)).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])
    expect(workspace.fields.map((field) => field.ordinal)).toEqual([0, 1])
  })

  it('rolls back the previous order and reports the failure', async () => {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    fakeApi.updateField.mockRejectedValue(new JimoError('INVALID_PAYLOAD', 'ordinal rejected'))

    const ok = await workspace.reorderField(table.tableId, statusField.fieldId, 0)

    expect(ok).toBe(false)
    expect(workspace.fields.map((field) => field.fieldId)).toEqual([
      titleField.fieldId,
      statusField.fieldId
    ])
    expect(workspace.error).toBeTruthy()
  })

  it('keeps a newer live schema instead of resurrecting pre-drag fields', async () => {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const pendingUpdate = deferred<CatalogField>()
    fakeApi.updateField.mockReturnValue(pendingUpdate.promise)

    const pending = workspace.reorderField(table.tableId, titleField.fieldId, 1)
    expect(workspace.fields.map((field) => field.fieldId)).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])

    // A live schema refresh lands while the reorder request is still in flight.
    const liveField: CatalogField = {
      ...titleField,
      fieldId: 'fld_live',
      displayName: '实时字段',
      ordinal: 1
    }
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: {
        [table.tableId]: [{ ...statusField, ordinal: 0 }, liveField]
      }
    })
    await workspace.refreshActiveSchema({ silent: true })
    expect(workspace.fields.map((field) => field.fieldId)).toEqual([
      statusField.fieldId,
      'fld_live'
    ])

    pendingUpdate.reject(new JimoError('INVALID_PAYLOAD', 'ordinal rejected'))
    await pending

    expect(workspace.fields.map((field) => field.fieldId)).toEqual([
      statusField.fieldId,
      'fld_live'
    ])
    expect(workspace.fields.map((field) => field.ordinal)).toEqual([0, 1])
    expect(workspace.error).toBeTruthy()
  })

  it('clamps out-of-range ordinals and returns true for a no-op move', async () => {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()

    expect(await workspace.reorderField(table.tableId, titleField.fieldId, -5)).toBe(true)
    expect(await workspace.reorderField(table.tableId, statusField.fieldId, 999)).toBe(true)
    expect(fakeApi.updateField).not.toHaveBeenCalled()
    expect(workspace.fields.map((field) => field.ordinal)).toEqual([0, 1])
  })
})

describe('records store named view lifecycle', () => {
  const defaultView: NamedView = {
    ...view,
    viewId: 'view_default',
    displayName: '默认看板',
    isDefault: true,
    config: {
      ...view.config,
      columnSummaries: { [titleField.fieldId]: 'count_filled' }
    }
  }

  async function readyRecords() {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    return { workspace, records }
  }

  it('auto-applies the default view when a table first loads', async () => {
    fakeApi.listViews.mockResolvedValue([defaultView])
    const { records } = await readyRecords()

    expect(records.activeViewId).toBe(defaultView.viewId)
    expect(records.filter).toEqual(defaultView.config.filter)
    expect(records.sorts).toEqual(defaultView.config.sorts)
    expect(records.columnSummaries).toEqual({
      [titleField.fieldId]: 'count_filled'
    })
    expect(records.isActiveViewDirty).toBe(false)
    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        filter: defaultView.config.filter,
        summaries: [{ fieldId: titleField.fieldId, op: 'count_filled' }]
      })
    )
  })

  it('tracks dirty state and reverts unsaved changes without false positives', async () => {
    fakeApi.listViews.mockResolvedValue([view])
    const { records } = await readyRecords()
    await records.applyView(view.viewId)
    expect(records.isActiveViewDirty).toBe(false)

    records.setColumnWidth(titleField.fieldId, 260)
    expect(records.isActiveViewDirty).toBe(true)
    records.toggleFieldHidden(statusField.fieldId)
    expect(records.isActiveViewDirty).toBe(true)

    await records.revertActiveView()
    expect(records.columnWidths).toEqual(view.config.columnWidths)
    expect(records.hiddenFieldIds).toEqual(view.config.hiddenFieldIds)
    expect(records.isActiveViewDirty).toBe(false)
  })

  it('overwrites the active view while preserving its identity and summaries', async () => {
    fakeApi.listViews.mockResolvedValue([view])
    const { records } = await readyRecords()
    await records.applyView(view.viewId)
    records.setColumnWidth(titleField.fieldId, 260)
    await records.setColumnSummary(statusField.fieldId, 'count_unique')
    const saved: NamedView = {
      ...view,
      config: {
        ...view.config,
        columnWidths: { [titleField.fieldId]: 260 },
        columnSummaries: { [statusField.fieldId]: 'count_unique' }
      }
    }
    fakeApi.saveView.mockResolvedValue(saved)
    fakeApi.listViews.mockResolvedValue([saved])

    const updated = await records.updateActiveView()

    expect(updated).toBe(saved)
    expect(fakeApi.saveView).toHaveBeenCalledWith(
      expect.objectContaining({
        viewId: view.viewId,
        displayName: view.displayName,
        isDefault: view.isDefault,
        config: expect.objectContaining({
          columnWidths: { [titleField.fieldId]: 260 },
          columnSummaries: { [statusField.fieldId]: 'count_unique' }
        })
      })
    )
    const savedConfig = fakeApi.saveView.mock.calls[0]?.[0]?.config
    expect(savedConfig).not.toHaveProperty('density')
    expect(records.isActiveViewDirty).toBe(false)
  })

  it('tolerates legacy density on read but never writes it back from the UI', async () => {
    const legacyView: NamedView = {
      ...view,
      config: { ...view.config, density: 'comfortable' }
    }
    fakeApi.listViews.mockResolvedValue([legacyView])
    const { records } = await readyRecords()
    await records.applyView(legacyView.viewId)
    fakeApi.saveView.mockResolvedValue(legacyView)
    fakeApi.listViews.mockResolvedValue([legacyView])

    await records.updateActiveView()

    const savedConfig = fakeApi.saveView.mock.calls[0]?.[0]?.config
    expect(savedConfig).not.toHaveProperty('density')
    expect(savedConfig).toMatchObject({ filter: view.config.filter })

    // Rename and default toggles are also UI config updates and must omit legacy density.
    await records.renameView(legacyView.viewId, '新名字')
    await records.setDefaultView(legacyView.viewId, true)
    for (const call of fakeApi.saveView.mock.calls) {
      expect(call?.[0]?.config).not.toHaveProperty('density')
    }
  })

  it('renames a view preserving config and default flag', async () => {
    const target: NamedView = { ...view, isDefault: true }
    fakeApi.listViews.mockResolvedValue([target])
    const { records } = await readyRecords()
    const renamed: NamedView = { ...target, displayName: '新名字' }
    fakeApi.saveView.mockResolvedValue(renamed)
    fakeApi.listViews.mockResolvedValue([renamed])

    const saved = await records.renameView(target.viewId, '  新名字 ')

    expect(saved).toBe(renamed)
    expect(fakeApi.saveView).toHaveBeenCalledWith(
      expect.objectContaining({
        viewId: target.viewId,
        displayName: '新名字',
        isDefault: true,
        config: target.config
      })
    )
    expect(await records.renameView(target.viewId, '   ')).toBeNull()
    expect(fakeApi.saveView).toHaveBeenCalledTimes(1)
  })

  it('toggles the default view while preserving config and display name', async () => {
    fakeApi.listViews.mockResolvedValue([view])
    const { records } = await readyRecords()
    const promoted: NamedView = { ...view, isDefault: true }
    fakeApi.saveView.mockResolvedValue(promoted)
    fakeApi.listViews.mockResolvedValue([promoted])

    const saved = await records.setDefaultView(view.viewId, true)

    expect(saved).toBe(promoted)
    expect(fakeApi.saveView).toHaveBeenCalledWith(
      expect.objectContaining({
        viewId: view.viewId,
        displayName: view.displayName,
        isDefault: true,
        config: view.config
      })
    )
  })

  it('requests summaries for visible configured fields and clears them on null', async () => {
    const { records } = await readyRecords()
    const withSummary = {
      records: [record],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: [],
      summaries: {
        [titleField.fieldId]: {
          fieldId: titleField.fieldId,
          op: 'count_filled' as const,
          value: 3
        }
      }
    }
    fakeApi.queryRecords.mockResolvedValueOnce(withSummary)

    await records.setColumnSummary(titleField.fieldId, 'count_filled')

    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        summaries: [{ fieldId: titleField.fieldId, op: 'count_filled' }]
      })
    )
    expect(records.summaryResults[titleField.fieldId]?.value).toBe(3)

    records.toggleFieldHidden(titleField.fieldId)
    fakeApi.queryRecords.mockClear()
    await records.loadRecords()
    expect(fakeApi.queryRecords.mock.calls.at(-1)?.[2]?.summaries).toBeUndefined()

    records.toggleFieldHidden(titleField.fieldId)
    await records.setColumnSummary(titleField.fieldId, null)
    expect(records.columnSummaries).toEqual({})
    expect(records.summaryResults).toEqual({})
  })
})

describe('records store view-owned column order', () => {
  const noteField: CatalogField = {
    ...titleField,
    fieldId: 'fld_note',
    displayName: '备注',
    ordinal: 2
  }
  const customView: NamedView = {
    ...view,
    viewId: 'view_status_first',
    displayName: '状态在前',
    config: {
      ...view.config,
      fieldOrder: [statusField.fieldId, titleField.fieldId]
    }
  }

  async function readyRecords() {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    return { workspace, records }
  }

  it('reorders inside a named view without touching table ordinals and persists fieldOrder', async () => {
    fakeApi.listViews.mockResolvedValue([view])
    const { records } = await readyRecords()
    await records.applyView(view.viewId)

    expect(records.orderedFields.map((field) => field.fieldId)).toEqual([
      titleField.fieldId,
      statusField.fieldId
    ])
    expect(records.visibleFields.map((field) => field.fieldId)).toEqual([
      titleField.fieldId,
      statusField.fieldId
    ])

    expect(records.reorderViewField(statusField.fieldId, 0)).toBe(true)
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])
    expect(records.visibleFields.map((field) => field.fieldId)).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])
    expect(records.fieldOrder).toEqual([statusField.fieldId, titleField.fieldId])
    expect(records.isActiveViewDirty).toBe(true)
    expect(fakeApi.updateField).not.toHaveBeenCalled()

    const saved: NamedView = {
      ...view,
      config: {
        ...view.config,
        fieldOrder: [statusField.fieldId, titleField.fieldId]
      }
    }
    fakeApi.saveView.mockResolvedValue(saved)
    fakeApi.listViews.mockResolvedValue([saved])

    await records.updateActiveView()

    expect(fakeApi.saveView).toHaveBeenCalledWith(
      expect.objectContaining({
        viewId: view.viewId,
        config: expect.objectContaining({
          fieldOrder: [statusField.fieldId, titleField.fieldId]
        })
      })
    )
    expect(fakeApi.updateField).not.toHaveBeenCalled()
    expect(records.isActiveViewDirty).toBe(false)
  })

  it('discards an unsaved reorder on revert and returns to table order for an ordered view', async () => {
    fakeApi.listViews.mockResolvedValue([customView])
    const { records } = await readyRecords()
    await records.applyView(customView.viewId)

    expect(records.reorderViewField(titleField.fieldId, 0)).toBe(true)
    expect(records.isActiveViewDirty).toBe(true)

    await records.revertActiveView()

    expect(records.fieldOrder).toEqual([statusField.fieldId, titleField.fieldId])
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])
    expect(records.isActiveViewDirty).toBe(false)

    await records.applyView(null)
    expect(records.fieldOrder).toEqual([])
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual([
      titleField.fieldId,
      statusField.fieldId
    ])
  })

  it('switches orderedFields independently between two views and the default table view', async () => {
    const titleFirstView: NamedView = {
      ...customView,
      viewId: 'view_title_first',
      displayName: '标题在前',
      config: {
        ...customView.config,
        fieldOrder: [titleField.fieldId, statusField.fieldId]
      }
    }
    fakeApi.listViews.mockResolvedValue([customView, titleFirstView])
    const { records } = await readyRecords()

    await records.applyView(customView.viewId)
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])

    await records.applyView(titleFirstView.viewId)
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual([
      titleField.fieldId,
      statusField.fieldId
    ])

    await records.applyView(null)
    expect(records.fieldOrder).toEqual([])
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual([
      titleField.fieldId,
      statusField.fieldId
    ])
  })

  it('keeps a custom view order clean across rename, new fields and view deletion', async () => {
    fakeApi.listViews.mockResolvedValue([customView])
    const { workspace, records } = await readyRecords()
    await records.applyView(customView.viewId)

    const renamed: NamedView = { ...customView, displayName: '新名字' }
    fakeApi.saveView.mockResolvedValue(renamed)
    fakeApi.listViews.mockResolvedValue([renamed])
    await records.renameView(customView.viewId, '新名字')
    expect(records.fieldOrder).toEqual([statusField.fieldId, titleField.fieldId])
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])
    expect(records.isActiveViewDirty).toBe(false)

    const schemaWithNote: BaseSchemaSnapshot = {
      ...schema,
      fieldsByTableId: {
        [table.tableId]: [titleField, statusField, noteField]
      }
    }
    fakeApi.getBaseSchema.mockResolvedValue(schemaWithNote)
    await workspace.refreshActiveSchema()
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual([
      statusField.fieldId,
      titleField.fieldId,
      noteField.fieldId
    ])
    expect(records.isActiveViewDirty).toBe(false)

    fakeApi.listViews.mockResolvedValue([])
    await records.deleteView(customView.viewId)
    expect(records.fieldOrder).toEqual([])
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual([
      titleField.fieldId,
      statusField.fieldId,
      noteField.fieldId
    ])
  })
})

describe('records store normalized view order', () => {
  const naturalOrder = [titleField.fieldId, statusField.fieldId]
  const customOrder = [statusField.fieldId, titleField.fieldId]
  const customView: NamedView = {
    ...view,
    viewId: 'view_status_first',
    displayName: '状态在前',
    config: {
      ...view.config,
      columnWidths: { [titleField.fieldId]: 260 },
      fieldOrder: customOrder
    }
  }
  /** The catalog after an MCP/live-sync ordinal swap; the arrays themselves must stay in ordinal order. */
  const swappedSchema: BaseSchemaSnapshot = {
    ...schema,
    fieldsByTableId: {
      [table.tableId]: [
        { ...statusField, ordinal: 0 },
        { ...titleField, ordinal: 1 }
      ]
    }
  }

  function withoutFieldOrder(config: NamedView['config']): NamedView['config'] {
    const next = { ...config }
    delete next.fieldOrder
    return next
  }

  async function readyRecords() {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    return { workspace, records }
  }

  async function swapCatalogOrder(workspace: ReturnType<typeof useWorkspaceStore>) {
    fakeApi.getBaseSchema.mockResolvedValue(JSON.parse(JSON.stringify(swappedSchema)))
    await workspace.refreshActiveSchema({ silent: true })
  }

  it('follows a catalog ordinal change after updateActiveView normalizes a dragged-back order', async () => {
    fakeApi.listViews.mockResolvedValue([customView])
    const { workspace, records } = await readyRecords()
    await records.applyView(customView.viewId)
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual(customOrder)

    // Drag the custom-order view back to table order.
    expect(records.reorderViewField(statusField.fieldId, 1)).toBe(true)
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual(naturalOrder)
    expect(records.fieldOrder).toEqual([])
    expect(records.isActiveViewDirty).toBe(true)

    const savedView: NamedView = { ...customView, config: withoutFieldOrder(customView.config) }
    fakeApi.saveView.mockResolvedValue(savedView)
    fakeApi.listViews.mockResolvedValue([savedView])

    await records.updateActiveView()

    expect(fakeApi.saveView.mock.calls[0]?.[0]?.config).not.toHaveProperty('fieldOrder')
    expect(records.fieldOrder).toEqual([])
    expect(records.isActiveViewDirty).toBe(false)

    await swapCatalogOrder(workspace)

    expect(records.orderedFields.map((field) => field.fieldId)).toEqual(customOrder)
    expect(records.isActiveViewDirty).toBe(false)
  })

  it('follows a catalog ordinal change after saveCurrentAsView normalizes a dragged-back order', async () => {
    fakeApi.listViews.mockResolvedValue([customView])
    const { workspace, records } = await readyRecords()
    await records.applyView(customView.viewId)

    expect(records.reorderViewField(statusField.fieldId, 1)).toBe(true)
    expect(records.fieldOrder).toEqual([])

    const savedCopy: NamedView = {
      ...customView,
      viewId: 'view_copy',
      displayName: '副本',
      config: withoutFieldOrder(customView.config)
    }
    fakeApi.saveView.mockResolvedValue(savedCopy)
    fakeApi.listViews.mockResolvedValue([customView, savedCopy])

    await records.saveCurrentAsView('副本')

    expect(fakeApi.saveView.mock.calls[0]?.[0]?.config).not.toHaveProperty('fieldOrder')
    expect(records.activeViewId).toBe(savedCopy.viewId)
    expect(records.fieldOrder).toEqual([])
    expect(records.isActiveViewDirty).toBe(false)

    await swapCatalogOrder(workspace)

    expect(records.orderedFields.map((field) => field.fieldId)).toEqual(customOrder)
    expect(records.isActiveViewDirty).toBe(false)
  })

  it('keeps an unsaved drag-away drag-back on an omitted-order view following the catalog', async () => {
    fakeApi.listViews.mockResolvedValue([view])
    const { workspace, records } = await readyRecords()
    await records.applyView(view.viewId)
    expect(records.fieldOrder).toEqual([])

    expect(records.reorderViewField(statusField.fieldId, 0)).toBe(true)
    expect(records.fieldOrder).toEqual(customOrder)
    expect(records.isActiveViewDirty).toBe(true)

    expect(records.reorderViewField(titleField.fieldId, 0)).toBe(true)
    expect(records.fieldOrder).toEqual([])
    expect(records.isActiveViewDirty).toBe(false)

    await swapCatalogOrder(workspace)

    expect(records.orderedFields.map((field) => field.fieldId)).toEqual(customOrder)
    expect(records.isActiveViewDirty).toBe(false)
  })

  it('does not discard a reorder made while an update save is in flight', async () => {
    fakeApi.listViews.mockResolvedValue([view])
    const { records } = await readyRecords()
    await records.applyView(view.viewId)

    expect(records.reorderViewField(statusField.fieldId, 0)).toBe(true)
    expect(records.fieldOrder).toEqual(customOrder)

    const saving = deferred<NamedView>()
    fakeApi.saveView.mockReturnValue(saving.promise)
    const savedView: NamedView = {
      ...view,
      config: { ...view.config, fieldOrder: customOrder }
    }
    const savePromise = records.updateActiveView()

    // The user keeps editing while the write is in flight.
    expect(records.reorderViewField(titleField.fieldId, 0)).toBe(true)
    expect(records.fieldOrder).toEqual([])

    fakeApi.listViews.mockResolvedValue([savedView])
    saving.resolve(savedView)
    await savePromise

    expect(records.fieldOrder).toEqual([])
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual(naturalOrder)
    expect(records.isActiveViewDirty).toBe(true)
  })
})

describe('records store external active-view deletion', () => {
  const customView: NamedView = {
    ...view,
    viewId: 'view_status_first',
    displayName: '状态在前',
    config: {
      ...view.config,
      hiddenFieldIds: [statusField.fieldId],
      columnWidths: { [titleField.fieldId]: 260 },
      columnSummaries: { [titleField.fieldId]: 'count_filled' },
      fieldOrder: [statusField.fieldId, titleField.fieldId]
    }
  }

  async function readyWithCustomView() {
    fakeApi.listViews.mockResolvedValue([customView])
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    await records.applyView(customView.viewId)
    return { workspace, records }
  }

  it('resets view state and silent-refreshes records when no default view remains', async () => {
    const { workspace, records } = await readyWithCustomView()
    expect(records.filter).toEqual(view.config.filter)
    expect(records.columnWidths).toEqual({ [titleField.fieldId]: 260 })

    fakeApi.listViews.mockResolvedValue([])
    fakeApi.queryRecords.mockClear()

    await records.loadViews()

    expect(records.activeViewId).toBeNull()
    expect(records.fieldOrder).toEqual([])
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual([
      titleField.fieldId,
      statusField.fieldId
    ])
    expect(records.filter).toEqual({ kind: 'matchAll' })
    expect(records.sorts).toEqual([])
    expect(records.hiddenFieldIds).toEqual([])
    expect(records.columnWidths).toEqual({})
    expect(records.columnSummaries).toEqual({})
    expect(records.summaryResults).toEqual({})
    expect(records.viewNotice).toBeNull()
    expect(records.loading).toBe(false)
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)
    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({ filter: { kind: 'matchAll' }, sorts: [] })
    )
    expect(fakeApi.queryRecords.mock.calls[0]?.[2]).not.toHaveProperty('summaries')

    // The Default tab is back in catalog order, so a grid drop routes to the matching ordinal.
    expect(await workspace.reorderField(table.tableId, statusField.fieldId, 0)).toBe(true)
    expect(fakeApi.updateField).toHaveBeenCalledWith({
      baseId: base.baseId,
      tableId: table.tableId,
      fieldId: statusField.fieldId,
      ordinal: 0
    })
  })

  it('applies another default view when the deleted active view has a fallback', async () => {
    const fallbackDefault: NamedView = {
      ...customView,
      viewId: 'view_default',
      displayName: '默认视图',
      isDefault: true,
      config: {
        filter: { kind: 'predicate', fieldId: titleField.fieldId, operator: 'IS_NOT_NULL' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: { [statusField.fieldId]: 180 },
        fieldOrder: [statusField.fieldId, titleField.fieldId]
      }
    }
    const { records } = await readyWithCustomView()

    fakeApi.listViews.mockResolvedValue([fallbackDefault])
    fakeApi.queryRecords.mockClear()

    await records.loadViews()

    expect(records.activeViewId).toBe(fallbackDefault.viewId)
    expect(records.filter).toEqual(fallbackDefault.config.filter)
    expect(records.fieldOrder).toEqual([statusField.fieldId, titleField.fieldId])
    expect(records.orderedFields.map((field) => field.fieldId)).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])
    expect(records.columnWidths).toEqual({ [statusField.fieldId]: 180 })
    expect(records.hiddenFieldIds).toEqual([])
    expect(records.isActiveViewDirty).toBe(false)
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)
    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({ filter: fallbackDefault.config.filter })
    )
  })
})

describe('trash store', () => {
  it('loads trash and restores a record with its deleted version', async () => {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const trash = useTrashStore()
    await trash.loadTrash()

    expect(fakeApi.listTrashTables).toHaveBeenCalledWith(base.baseId)
    expect(trash.trashTables).toHaveLength(1)
    expect(trash.trashRecords).toHaveLength(1)

    fakeApi.commitChangeSet.mockResolvedValue({ records: [], deletedRecordIds: [] })
    const ok = await trash.restoreRecord(trashRecord)
    expect(ok).toBe(true)
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      {
        operations: [
          {
            kind: 'RESTORE',
            recordId: trashRecord.recordId,
            expectedVersion: trashRecord.version
          }
        ],
        provenance: 'ui'
      }
    )
    expect(fakeApi.listTrashRecords).toHaveBeenCalledTimes(2)
  })

  it('restores a table, reselects it, and reloads the schema', async () => {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const trash = useTrashStore()
    await trash.loadTrash()
    fakeApi.getBaseSchema.mockResolvedValue(schema)

    const ok = await trash.restoreTable(trashTable)
    expect(ok).toBe(true)
    expect(fakeApi.restoreTable).toHaveBeenCalledWith(base.baseId, trashTable.tableId)
    expect(fakeApi.getBaseSchema).toHaveBeenCalled()
    expect(workspace.activeTableId).toBe(trashTable.tableId)
  })

  it('empties the base trash and refreshes schema', async () => {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const trash = useTrashStore()
    const result = await trash.emptyTrash()

    expect(result).toEqual({ purgedTables: 1, purgedRecords: 1 })
    expect(fakeApi.emptyBaseTrash).toHaveBeenCalledWith(base.baseId)
    expect(fakeApi.listTrashTables).toHaveBeenCalled()
  })

  it('silently reloads trash without toggling its loading flag', async () => {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const trash = useTrashStore()
    await trash.loadTrash()

    const silentLoad = trash.loadTrash({ silent: true })
    expect(trash.loading).toBe(false)
    await silentLoad
    expect(trash.loading).toBe(false)
    expect(fakeApi.listTrashTables).toHaveBeenCalledTimes(2)
    expect(trash.trashTables).toHaveLength(1)
  })

  it('ignores a stale trash response after the active Base changes', async () => {
    const oldTables = deferred<TrashTableItem[]>()
    const newTables = deferred<TrashTableItem[]>()
    fakeApi.listTrashTables.mockImplementation((baseId: string) =>
      baseId === 'base_old' ? oldTables.promise : newTables.promise
    )
    fakeApi.listTrashRecords.mockResolvedValue([])
    const workspace = useWorkspaceStore()
    workspace.activeBaseId = 'base_old'
    const trash = useTrashStore()
    const pendingOld = trash.loadTrash()
    workspace.activeBaseId = 'base_new'
    const pendingNew = trash.loadTrash()
    newTables.resolve([{ ...trashTable, baseId: 'base_new', tableId: 'tbl_new' }])
    await pendingNew
    oldTables.resolve([{ ...trashTable, baseId: 'base_old', tableId: 'tbl_old' }])
    await pendingOld

    expect(trash.trashTables.map((item) => item.tableId)).toEqual(['tbl_new'])
    expect(trash.loading).toBe(false)
  })
})

describe('records store relation hydration', () => {
  const relationField: CatalogField = {
    fieldId: 'fld_relation',
    tableId: table.tableId,
    baseId: base.baseId,
    displayName: '关联客户',
    fieldType: 'relation',
    ordinal: 2,
    unique: false,
    definition: {
      type: 'relation',
      config: {
        cardinality: 'SINGLE',
        targetTableId: 'tbl_client',
        labelFieldId: 'fld_name',
        onDelete: 'SET_NULL'
      },
      nullable: true,
      defaultValue: null
    },
    createdAt: now,
    updatedAt: now
  }
  const ownerField: CatalogField = {
    ...relationField,
    fieldId: 'fld_owner',
    displayName: '跟进人',
    ordinal: 3,
    definition: {
      type: 'relation',
      config: {
        cardinality: 'SINGLE',
        targetTableId: 'tbl_people',
        labelFieldId: 'fld_person_name',
        onDelete: 'SET_NULL'
      },
      nullable: true,
      defaultValue: null
    }
  }
  const multiRelationField: CatalogField = {
    ...relationField,
    fieldId: 'fld_multi_relation',
    displayName: '关联多人',
    ordinal: 4,
    definition: {
      type: 'relation',
      config: {
        cardinality: 'MULTIPLE',
        targetTableId: 'tbl_client',
        labelFieldId: 'fld_name',
        onDelete: 'SET_NULL'
      },
      nullable: true,
      defaultValue: null
    }
  }
  const relationSchema: BaseSchemaSnapshot = {
    ...schema,
    fieldsByTableId: {
      [table.tableId]: [titleField, statusField, relationField, ownerField, multiRelationField]
    }
  }
  const relationRecord: DataRecord = {
    ...record,
    fields: {
      ...record.fields,
      fld_relation: 'rec_old',
      fld_owner: 'rec_person',
      fld_multi_relation: ['rec_a', 'rec_b']
    },
    expandedRelations: {
      fld_relation: [{ recordId: 'rec_old', label: '中科健康科技-079', deleted: false }],
      fld_owner: [{ recordId: 'rec_person', label: '李娜', deleted: false }],
      fld_multi_relation: [
        { recordId: 'rec_a', label: '客户 A', deleted: false },
        { recordId: 'rec_b', label: '客户 B', deleted: false }
      ]
    }
  }
  const bare = (value: DataRecord): DataRecord => {
    const { expandedRelations: _expandedRelations, ...rest } = value
    return rest
  }

  async function setup(): Promise<ReturnType<typeof useRecordsStore>> {
    fakeApi.getBaseSchema.mockResolvedValue(relationSchema)
    fakeApi.queryRecords.mockResolvedValue({
      records: [relationRecord],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    const workspace = useWorkspaceStore()
    workspace.activeBaseId = base.baseId
    workspace.activeTableId = table.tableId
    workspace.schema = relationSchema
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    return records
  }

  it('keeps untouched relation labels during a non-relation inline edit', async () => {
    const records = await setup()
    fakeApi.commitChangeSet.mockResolvedValue({
      records: [
        bare({
          ...relationRecord,
          version: 2,
          fields: { ...relationRecord.fields, fld_status: 'done' }
        })
      ]
    })

    await records.updateRecordCell('rec_1', statusField.fieldId, 'done')

    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)
    expect(records.records[0]?.expandedRelations?.fld_relation?.[0]?.label).toBe(
      '中科健康科技-079'
    )
    expect(records.records[0]?.fields.fld_status).toBe('done')
    expect(records.records[0]?.expandedRelations?.fld_relation?.map((item) => item.label)).toEqual([
      '中科健康科技-079'
    ])
  })

  it('removes the edited relation key before deferred reload and keeps untouched labels', async () => {
    const records = await setup()
    fakeApi.commitChangeSet.mockResolvedValue({
      records: [
        bare({
          ...relationRecord,
          version: 2,
          fields: { ...relationRecord.fields, fld_relation: 'rec_new' }
        })
      ]
    })
    const reload = deferred<RecordQueryResponse>()
    fakeApi.queryRecords.mockReturnValueOnce(reload.promise)

    const pending = records.updateRecordFields('rec_1', { fld_relation: 'rec_new' })
    for (let index = 0; index < 20 && fakeApi.queryRecords.mock.calls.length < 2; index += 1) {
      await Promise.resolve()
    }
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(2)
    expect(records.records[0]?.expandedRelations?.fld_relation).toBeUndefined()
    expect(records.records[0]?.expandedRelations?.fld_owner?.[0]?.label).toBe('李娜')
    expect(records.records[0]?.expandedRelations?.fld_multi_relation?.map((item) => item.label)).toEqual([
      '客户 A',
      '客户 B'
    ])

    reload.resolve({
      records: [
        {
          ...relationRecord,
          version: 2,
          fields: { ...relationRecord.fields, fld_relation: 'rec_new' },
          expandedRelations: {
            ...relationRecord.expandedRelations,
            fld_relation: [{ recordId: 'rec_new', label: '李娜', deleted: false }]
          }
        }
      ],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    await pending
    expect(records.records[0]?.expandedRelations?.fld_relation?.[0]?.label).toBe('李娜')
  })

  it('returns the hydrated record from createRecord', async () => {
    const records = await setup()
    const hydrated: DataRecord = {
      ...relationRecord,
      id: 'rec_created',
      fields: { ...relationRecord.fields, fld_relation: 'rec_new' },
      expandedRelations: {
        fld_relation: [{ recordId: 'rec_new', label: '李娜', deleted: false }]
      }
    }
    fakeApi.commitChangeSet.mockResolvedValue({ records: [{ ...hydrated, expandedRelations: undefined }] })
    fakeApi.queryRecords.mockResolvedValue({
      records: [hydrated],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })

    const created = await records.createRecord({ fld_title: '新记录' })

    expect(created?.expandedRelations?.fld_relation?.[0]?.label).toBe('李娜')
  })

  it('invalidates MULTIPLE relation updates for null and empty-array values', async () => {
    for (const value of [null, [], ['rec_new']]) {
      setActivePinia(createPinia())
      resetFakeApi()
      const records = await setup()
      fakeApi.commitChangeSet.mockResolvedValue({
        records: [
          bare({
            ...relationRecord,
            version: 2,
            fields: { ...relationRecord.fields, fld_multi_relation: value }
          })
        ]
      })
      const reload = deferred<RecordQueryResponse>()
      fakeApi.queryRecords.mockReturnValueOnce(reload.promise)

      const pending = records.updateRecordFields('rec_1', { fld_multi_relation: value })
      for (let index = 0; index < 20 && fakeApi.queryRecords.mock.calls.length < 2; index += 1) {
        await Promise.resolve()
      }
      expect(fakeApi.queryRecords).toHaveBeenCalledTimes(2)
      expect(records.records[0]?.expandedRelations?.fld_multi_relation).toBeUndefined()
      expect(records.records[0]?.expandedRelations?.fld_owner?.[0]?.label).toBe('李娜')

      reload.resolve({
        records: [
          {
            ...relationRecord,
            version: 2,
            fields: { ...relationRecord.fields, fld_multi_relation: value },
            expandedRelations: {
              ...relationRecord.expandedRelations,
              fld_multi_relation: Array.isArray(value)
                ? value.map((id) => ({ recordId: id, label: `客户 ${id}`, deleted: false }))
                : []
            }
          }
        ],
        totalCount: 1,
        limit: 100,
        offset: 0,
        hasMore: false,
        groupBuckets: []
      })
      await pending
    }
  })

  it('reloads labels when a self-relation label field is renamed', async () => {
    setActivePinia(createPinia())
    resetFakeApi()
    const selfRelation: CatalogField = {
      ...relationField,
      fieldId: 'fld_self_relation',
      displayName: '上级记录',
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: table.tableId,
          labelFieldId: titleField.fieldId,
          onDelete: 'SET_NULL'
        },
        nullable: true,
        defaultValue: null
      }
    }
    const selfSchema: BaseSchemaSnapshot = {
      ...schema,
      fieldsByTableId: { [table.tableId]: [titleField, selfRelation] }
    }
    const selfRow: DataRecord = {
      ...record,
      fields: { ...record.fields, fld_self_relation: 'rec_1' },
      expandedRelations: {
        fld_self_relation: [{ recordId: 'rec_1', label: 'Before', deleted: false }]
      }
    }
    const siblingRow: DataRecord = {
      ...record,
      id: 'rec_2',
      fields: { ...record.fields, fld_title: 'Sibling', fld_self_relation: 'rec_1' },
      expandedRelations: {
        fld_self_relation: [{ recordId: 'rec_1', label: 'Before', deleted: false }]
      }
    }
    fakeApi.getBaseSchema.mockResolvedValue(selfSchema)
    fakeApi.queryRecords.mockResolvedValue({
      records: [selfRow, siblingRow],
      totalCount: 2,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    const workspace = useWorkspaceStore()
    workspace.activeBaseId = base.baseId
    workspace.activeTableId = table.tableId
    workspace.schema = selfSchema
    const records = useRecordsStore()
    await records.loadForActiveTable(true)

    fakeApi.commitChangeSet.mockResolvedValue({
      records: [bare({ ...selfRow, version: 2, fields: { ...selfRow.fields, fld_title: 'After' } })]
    })
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [
        {
          ...selfRow,
          version: 2,
          fields: { ...selfRow.fields, fld_title: 'After' },
          expandedRelations: {
            fld_self_relation: [{ recordId: 'rec_1', label: 'After', deleted: false }]
          }
        },
        {
          ...siblingRow,
          expandedRelations: {
            fld_self_relation: [{ recordId: 'rec_1', label: 'After', deleted: false }]
          }
        }
      ],
      totalCount: 2,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })

    await records.updateRecordFields('rec_1', { fld_title: 'After' })

    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(2)
    expect(records.records[0]?.expandedRelations?.fld_self_relation?.[0]?.label).toBe('After')
    expect(records.records[1]?.expandedRelations?.fld_self_relation?.[0]?.label).toBe('After')
  })

  it('does not overwrite a newly active table after a deferred commit', async () => {
    const records = await setup()
    const commit = deferred<{ records: DataRecord[] }>()
    fakeApi.commitChangeSet.mockReturnValue(commit.promise)
    const pending = records.updateRecordFields('rec_1', { fld_title: 'A2' })

    const tableBRecord: DataRecord = {
      ...record,
      fields: { ...record.fields, fld_title: 'B row' },
      expandedRelations: {
        fld_relation: [{ recordId: 'rec_b', label: 'B label', deleted: false }]
      }
    }
    const workspace = useWorkspaceStore()
    workspace.activeTableId = 'tbl_b'
    records.records = [tableBRecord]

    commit.resolve({
      records: [
        bare({
          ...relationRecord,
          version: 2,
          fields: { ...relationRecord.fields, fld_title: 'A2' }
        })
      ]
    })
    await pending

    expect(records.records).toEqual([tableBRecord])
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)
  })
})

describe('legacy collapsed sidebar preference', () => {
  const LEGACY_KEY = 'jimo.workspace.sidebarCollapsed'

  it('clears the retired preference so upgraded users start expanded', () => {
    localStorage.setItem(LEGACY_KEY, 'true')
    setActivePinia(createPinia())

    const workspace = useWorkspaceStore()

    expect(localStorage.getItem(LEGACY_KEY)).toBeNull()
    expect('sidebarCollapsed' in workspace).toBe(false)
    expect('toggleSidebar' in workspace).toBe(false)
  })

  it('still initializes when restricted storage rejects the removal', () => {
    localStorage.setItem(LEGACY_KEY, 'true')
    setActivePinia(createPinia())
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('storage denied')
    })

    try {
      expect(() => useWorkspaceStore()).not.toThrow()
    } finally {
      removeItem.mockRestore()
    }
    expect(localStorage.getItem(LEGACY_KEY)).toBe('true')
  })
})

describe('records store cross-table load and view-mutation races', () => {
  const tableB = 'tbl_2'
  const tableBDefinition: CatalogTable = {
    ...table,
    tableId: tableB,
    displayName: 'B 表'
  }
  const fieldB: CatalogField = {
    ...titleField,
    fieldId: 'fld_b',
    tableId: tableB,
    displayName: 'B 字段'
  }
  const viewA: NamedView = {
    ...view,
    viewId: 'view_A',
    tableId: table.tableId,
    displayName: 'A 默认',
    isDefault: true,
    config: {
      filter: {
        kind: 'predicate',
        fieldId: 'fld_A',
        operator: 'IS_NULL'
      },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
  }
  const viewB: NamedView = {
    ...view,
    viewId: 'view_B',
    tableId: tableB,
    displayName: 'B 默认',
    isDefault: true,
    config: {
      filter: {
        kind: 'predicate',
        fieldId: fieldB.fieldId,
        operator: 'IS_NOT_NULL'
      },
      sorts: [{ fieldId: fieldB.fieldId, direction: 'DESC' }],
      hiddenFieldIds: [],
      columnWidths: {}
    }
  }

  async function readyRecords() {
    fakeApi.getBaseSchema.mockResolvedValue({
      base,
      tables: [table, tableBDefinition],
      fieldsByTableId: {
        [table.tableId]: [titleField, statusField],
        [tableB]: [fieldB]
      }
    })
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    return { workspace, records }
  }

  it('never applies table A default view to table B after a rapid switch', async () => {
    const { workspace, records } = await readyRecords()
    const viewsA = deferred<NamedView[]>()
    const viewsB = deferred<NamedView[]>()
    fakeApi.listViews.mockImplementation((_baseId: string, tableId: string) =>
      tableId === table.tableId ? viewsA.promise : viewsB.promise
    )

    const loadA = records.loadForActiveTable(true)
    await Promise.resolve()
    workspace.selectTable(tableB)
    const loadB = records.loadForActiveTable(true)
    expect(records.views).toEqual([])

    // A resolves first: its stale continuation must be dropped entirely.
    viewsA.resolve([viewA])
    await loadA
    expect(records.activeViewId).toBeNull()
    expect(records.filter).toEqual({ kind: 'matchAll' })

    viewsB.resolve([viewB])
    await loadB

    expect(records.activeViewId).toBe(viewB.viewId)
    expect(records.filter).toEqual(viewB.config.filter)
    expect(records.views.map((candidate) => candidate.viewId)).toEqual([viewB.viewId])
    const queriesForB = fakeApi.queryRecords.mock.calls.filter(
      (call: unknown[]) => call[1] === tableB
    )
    expect(queriesForB.length).toBeGreaterThan(0)
    for (const call of queriesForB) {
      expect(JSON.stringify(call[2])).not.toContain('fld_A')
    }
    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      tableB,
      expect.objectContaining({ filter: viewB.config.filter })
    )
  })

  it('does not adopt a saved view id after switching tables mid-save', async () => {
    fakeApi.listViews.mockResolvedValue([view])
    const { workspace, records } = await readyRecords()
    const saving = deferred<NamedView>()
    fakeApi.saveView.mockReturnValue(saving.promise)

    const savePromise = records.saveCurrentAsView('A 视图')
    expect(records.savingView).toBe(true)

    workspace.selectTable(tableB)
    fakeApi.listViews.mockResolvedValue([viewB])
    await records.loadForActiveTable(true)
    expect(records.activeViewId).toBe(viewB.viewId)

    saving.resolve({ ...viewA, displayName: 'A 视图', isDefault: false })
    await savePromise

    expect(records.activeViewId).toBe(viewB.viewId)
    expect(records.views.map((candidate) => candidate.viewId)).toEqual([viewB.viewId])
    // The guarded loader never reloads table A after navigation; the last read targets B.
    expect(fakeApi.listViews).toHaveBeenLastCalledWith(base.baseId, tableB)
  })

  it('rejects overlapping view mutations while one save is in flight', async () => {
    fakeApi.listViews.mockResolvedValue([view])
    const { records } = await readyRecords()
    const record: NamedView = { ...view }
    fakeApi.listViews.mockResolvedValue([record])
    await records.loadViews()

    const saving = deferred<NamedView>()
    fakeApi.saveView.mockReturnValue(saving.promise)
    const savePromise = records.saveCurrentAsView('并发保存')
    expect(records.savingView).toBe(true)

    expect(await records.renameView(record.viewId, '另一个名字')).toBeNull()
    expect(await records.setDefaultView(record.viewId, true)).toBeNull()
    expect(await records.saveCurrentAsView('第二个新视图')).toBeNull()
    expect(fakeApi.saveView).toHaveBeenCalledTimes(1)

    saving.resolve(record)
    await savePromise
    expect(records.savingView).toBe(false)
  })

  it('never keeps activeViewId pointing at a deleted active view', async () => {
    fakeApi.listViews.mockResolvedValue([view])
    const { records } = await readyRecords()
    await records.applyView(view.viewId)
    fakeApi.listViews.mockResolvedValue([])

    await records.deleteView(view.viewId)

    expect(records.activeViewId).toBeNull()
    expect(records.filter).toEqual({ kind: 'matchAll' })
    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({ filter: { kind: 'matchAll' } })
    )
  })

  it('clears an active view removed by an external live-sync refresh', async () => {
    fakeApi.listViews.mockResolvedValue([view])
    const { records } = await readyRecords()
    await records.applyView(view.viewId)
    expect(records.activeViewId).toBe(view.viewId)

    fakeApi.listViews.mockResolvedValue([])
    await records.loadViews()

    expect(records.activeViewId).toBeNull()
  })
})

describe('records store saved-view reconciliation', () => {
  async function readyRecords() {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    return { workspace, records }
  }

  it('reconciles a default view after fields were deleted instead of breaking table entry', async () => {
    const staleDefault: NamedView = {
      ...view,
      viewId: 'view_stale',
      displayName: '旧默认视图',
      isDefault: true,
      config: {
        filter: { kind: 'predicate', fieldId: 'fld_deleted', operator: 'IS_NULL' },
        sorts: [
          { fieldId: titleField.fieldId, direction: 'ASC' },
          { fieldId: 'fld_deleted', direction: 'DESC' }
        ],
        groups: [{ fieldId: 'fld_deleted', direction: 'DESC' }],
        hiddenFieldIds: ['fld_deleted', statusField.fieldId],
        columnWidths: { fld_deleted: 200, [titleField.fieldId]: 240 },
        columnSummaries: { fld_deleted: 'sum', [titleField.fieldId]: 'count_filled' }
      }
    }
    fakeApi.listViews.mockResolvedValue([staleDefault])

    const { records } = await readyRecords()

    expect(records.activeViewId).toBe(staleDefault.viewId)
    expect(records.filter).toEqual({ kind: 'matchAll' })
    expect(records.sorts).toEqual([{ fieldId: titleField.fieldId, direction: 'ASC' }])
    expect(records.groups).toEqual([])
    expect(records.hiddenFieldIds).toEqual([statusField.fieldId])
    expect(records.columnWidths).toEqual({ [titleField.fieldId]: 240 })
    expect(records.columnSummaries).toEqual({ [titleField.fieldId]: 'count_filled' })
    expect(records.viewNotice).toContain('旧默认视图')
    expect(records.viewNotice).toContain('fld_deleted')
    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        filter: { kind: 'matchAll' },
        sorts: [{ fieldId: titleField.fieldId, direction: 'ASC' }]
      })
    )

    records.dismissViewNotice()
    expect(records.viewNotice).toBeNull()
  })

  it('drops deleted sort/group/width/summary references for a manually applied view', async () => {
    const { records } = await readyRecords()
    const staleView: NamedView = {
      ...view,
      config: {
        filter: { kind: 'matchAll' },
        sorts: [{ fieldId: 'fld_deleted', direction: 'ASC' }],
        groups: [{ fieldId: 'fld_deleted', direction: 'ASC' }],
        hiddenFieldIds: ['fld_deleted'],
        columnWidths: { fld_deleted: 180 },
        columnSummaries: { fld_deleted: 'count_all' }
      }
    }
    fakeApi.listViews.mockResolvedValue([staleView])
    await records.loadViews()
    await records.applyView(staleView.viewId)

    expect(records.sorts).toEqual([])
    expect(records.groups).toEqual([])
    expect(records.hiddenFieldIds).toEqual([])
    expect(records.columnWidths).toEqual({})
    expect(records.columnSummaries).toEqual({})
    expect(records.viewNotice).toBeNull()
    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({ filter: { kind: 'matchAll' } })
    )
  })

  it('reloads a configured summary when its hidden column becomes visible again', async () => {
    fakeApi.listViews.mockResolvedValue([
      {
        ...view,
        isDefault: true,
        config: {
          ...view.config,
          columnSummaries: { [titleField.fieldId]: 'count_filled' }
        }
      }
    ])
    const { records } = await readyRecords()
    expect(records.columnSummaries).toEqual({ [titleField.fieldId]: 'count_filled' })

    // Hiding removes the summary from the next request, which clears the cached result.
    await records.toggleFieldHidden(titleField.fieldId)
    fakeApi.queryRecords.mockResolvedValue({
      records: [record],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    await records.loadRecords()
    expect(records.summaryResults).toEqual({})

    fakeApi.queryRecords.mockResolvedValue({
      records: [record],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: [],
      summaries: {
        [titleField.fieldId]: {
          fieldId: titleField.fieldId,
          op: 'count_filled',
          value: 1
        }
      }
    })
    await records.toggleFieldHidden(titleField.fieldId)

    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        summaries: [{ fieldId: titleField.fieldId, op: 'count_filled' }]
      })
    )
    expect(records.summaryResults[titleField.fieldId]).toMatchObject({
      op: 'count_filled',
      value: 1
    })
  })

  it('reloads summaries once when show-all-fields reveals configured columns', async () => {
    fakeApi.listViews.mockResolvedValue([
      {
        ...view,
        isDefault: true,
        config: {
          ...view.config,
          hiddenFieldIds: [titleField.fieldId],
          columnSummaries: { [titleField.fieldId]: 'count_filled' }
        }
      }
    ])
    const { records } = await readyRecords()
    await records.loadRecords()
    expect(records.summaryResults).toEqual({})
    const callsBefore = fakeApi.queryRecords.mock.calls.length

    await records.showAllFields()

    expect(records.hiddenFieldIds).toEqual([])
    expect(fakeApi.queryRecords.mock.calls.length).toBe(callsBefore + 1)
    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        summaries: [{ fieldId: titleField.fieldId, op: 'count_filled' }]
      })
    )
  })
})

describe('records store column summary limits', () => {
  async function readyRecords() {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    return { workspace, records }
  }

  it('rejects a 101st configured summary with a readable message', async () => {
    const { records } = await readyRecords()
    const existing: Record<string, 'count_all'> = {}
    for (let index = 0; index < 100; index += 1) {
      existing[`fld_${index}`] = 'count_all'
    }
    records.columnSummaries = existing

    await records.setColumnSummary('fld_101', 'sum')

    expect(Object.keys(records.columnSummaries)).toHaveLength(100)
    expect(records.columnSummaries.fld_101).toBeUndefined()
    expect(records.error).toContain('100')
  })

  it('defensively slices legacy oversized summary maps in the record request', async () => {
    const { workspace, records } = await readyRecords()
    const fields: CatalogField[] = Array.from({ length: 105 }, (_unused, index) => ({
      ...titleField,
      fieldId: `fld_cap_${index}`,
      displayName: `字段 ${index}`,
      ordinal: index
    }))
    workspace.schema = {
      ...(workspace.schema as BaseSchemaSnapshot),
      fieldsByTableId: { [table.tableId]: fields }
    }
    const summaries: Record<string, 'count_all'> = {}
    for (const field of fields) {
      summaries[field.fieldId] = 'count_all'
    }
    records.columnSummaries = summaries

    await records.loadRecords()

    const lastRequest = fakeApi.queryRecords.mock.calls.at(-1)?.[2] as RecordQueryRequest
    expect(lastRequest.summaries).toHaveLength(100)
  })
})

describe('records store overlapping table initialization', () => {
  it('applies the default view when a same-table startup load overlaps an unfinished one', async () => {
    const defaultView: NamedView = {
      ...view,
      viewId: 'view_default',
      displayName: '默认视图',
      isDefault: true,
      config: {
        filter: {
          kind: 'predicate',
          fieldId: statusField.fieldId,
          operator: 'EQ',
          value: { type: 'STRING', value: 'done' }
        },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: { [titleField.fieldId]: 180 },
        columnSummaries: { [titleField.fieldId]: 'count_filled' }
      }
    }
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    const firstViews = deferred<NamedView[]>()
    // The first startup load resolves its view list last; the overlapping call uses the mock.
    fakeApi.listViews.mockReturnValueOnce(firstViews.promise).mockResolvedValue([defaultView])

    const firstLoad = records.loadForActiveTable()
    const secondLoad = records.loadForActiveTable()
    await secondLoad

    expect(records.activeViewId).toBe(defaultView.viewId)
    expect(records.columnWidths).toEqual({ [titleField.fieldId]: 180 })
    expect(records.filter).toEqual(defaultView.config.filter)
    expect(fakeApi.queryRecords).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        filter: defaultView.config.filter,
        summaries: [{ fieldId: titleField.fieldId, op: 'count_filled' }]
      })
    )

    firstViews.resolve([defaultView])
    await firstLoad

    // The cancelled first run must not undo the winning run's default view.
    expect(records.activeViewId).toBe(defaultView.viewId)
    expect(records.columnWidths).toEqual({ [titleField.fieldId]: 180 })
  })
})

describe('records store same-table view selection races', () => {
  const viewA: NamedView = {
    ...view,
    viewId: 'view_A',
    displayName: '视图 A',
    isDefault: false,
    config: {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: { [titleField.fieldId]: 100 }
    }
  }
  const viewB: NamedView = {
    ...view,
    viewId: 'view_B',
    displayName: '视图 B',
    isDefault: false,
    config: {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: { [titleField.fieldId]: 200 }
    }
  }

  async function readyWithViewA() {
    fakeApi.listViews.mockResolvedValue([viewA, viewB])
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    await records.applyView(viewA.viewId)
    return records
  }

  const savedViewA: NamedView = {
    ...viewA,
    config: { ...viewA.config, columnWidths: { [titleField.fieldId]: 150 } }
  }

  it('keeps view B selected when updateActiveView finishes after a same-table switch', async () => {
    const records = await readyWithViewA()
    const saving = deferred<NamedView>()
    fakeApi.saveView.mockReturnValue(saving.promise)
    records.setColumnWidth(titleField.fieldId, 150)

    const savePromise = records.updateActiveView()
    await records.applyView(viewB.viewId)
    expect(records.activeViewId).toBe(viewB.viewId)

    fakeApi.listViews.mockResolvedValue([savedViewA, viewB])
    saving.resolve(savedViewA)
    await savePromise

    expect(records.activeViewId).toBe(viewB.viewId)
    expect(records.columnWidths).toEqual({ [titleField.fieldId]: 200 })
    expect(records.isActiveViewDirty).toBe(false)
  })

  it('keeps the default tab selected when updateActiveView finishes after switching to it', async () => {
    const records = await readyWithViewA()
    const saving = deferred<NamedView>()
    fakeApi.saveView.mockReturnValue(saving.promise)
    records.setColumnWidth(titleField.fieldId, 150)

    const savePromise = records.updateActiveView()
    await records.applyView(null)
    expect(records.activeViewId).toBeNull()

    fakeApi.listViews.mockResolvedValue([savedViewA, viewB])
    saving.resolve(savedViewA)
    await savePromise

    expect(records.activeViewId).toBeNull()
    expect(records.columnWidths).toEqual({})
    expect(records.isActiveViewDirty).toBe(false)
  })

  it('keeps view B selected when saveCurrentAsView finishes after a same-table switch', async () => {
    const records = await readyWithViewA()
    const saving = deferred<NamedView>()
    fakeApi.saveView.mockReturnValue(saving.promise)
    records.setColumnWidth(titleField.fieldId, 150)
    const savedCopy: NamedView = {
      ...view,
      viewId: 'view_copy',
      displayName: 'A 副本',
      isDefault: false,
      config: savedViewA.config
    }

    const savePromise = records.saveCurrentAsView('A 副本')
    await records.applyView(viewB.viewId)
    expect(records.activeViewId).toBe(viewB.viewId)

    fakeApi.listViews.mockResolvedValue([viewA, viewB, savedCopy])
    saving.resolve(savedCopy)
    await savePromise

    expect(records.activeViewId).toBe(viewB.viewId)
    expect(records.columnWidths).toEqual({ [titleField.fieldId]: 200 })
    expect(records.isActiveViewDirty).toBe(false)
  })

  it('keeps the default tab selected when saveCurrentAsView finishes after switching to it', async () => {
    const records = await readyWithViewA()
    const saving = deferred<NamedView>()
    fakeApi.saveView.mockReturnValue(saving.promise)
    records.setColumnWidth(titleField.fieldId, 150)
    const savedCopy: NamedView = {
      ...view,
      viewId: 'view_copy',
      displayName: 'A 副本',
      isDefault: false,
      config: savedViewA.config
    }

    const savePromise = records.saveCurrentAsView('A 副本')
    await records.applyView(null)
    expect(records.activeViewId).toBeNull()

    fakeApi.listViews.mockResolvedValue([viewA, viewB, savedCopy])
    saving.resolve(savedCopy)
    await savePromise

    expect(records.activeViewId).toBeNull()
    expect(records.columnWidths).toEqual({})
    expect(records.isActiveViewDirty).toBe(false)
  })
})

describe('records store pending hidden-column summary refresh', () => {
  const summaryResponse = (value: number, includeSummary = true): RecordQueryResponse => ({
    records: [record],
    totalCount: 1,
    limit: 100,
    offset: 0,
    hasMore: false,
    groupBuckets: [],
    ...(includeSummary
      ? {
          summaries: {
            [titleField.fieldId]: {
              fieldId: titleField.fieldId,
              op: 'count_filled' as const,
              value
            }
          }
        }
      : {})
  })

  async function readyWithCachedSummary() {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    fakeApi.queryRecords.mockResolvedValueOnce(summaryResponse(3))
    await records.setColumnSummary(titleField.fieldId, 'count_filled')
    expect(records.summaryResults[titleField.fieldId]?.value).toBe(3)
    await records.toggleFieldHidden(titleField.fieldId)
    expect(records.hiddenFieldIds).toContain(titleField.fieldId)
    return records
  }

  it('refreshes a per-column reveal even while a hidden-column query is pending', async () => {
    const records = await readyWithCachedSummary()
    const hiddenQuery = deferred<RecordQueryResponse>()
    fakeApi.queryRecords.mockReturnValueOnce(hiddenQuery.promise)
    const pendingHidden = records.loadRecords({ silent: true })

    fakeApi.queryRecords.mockResolvedValueOnce(summaryResponse(7))
    await records.toggleFieldHidden(titleField.fieldId)
    expect(records.hiddenFieldIds).toEqual([])
    expect(records.summaryResults[titleField.fieldId]?.value).toBe(7)

    hiddenQuery.resolve(summaryResponse(0, false))
    await pendingHidden

    // The invalidated hidden-column response must not wipe the freshly revealed summary.
    expect(records.summaryResults[titleField.fieldId]).toMatchObject({
      op: 'count_filled',
      value: 7
    })
  })

  it('refreshes a bulk reveal even while a hidden-column query is pending', async () => {
    const records = await readyWithCachedSummary()
    const hiddenQuery = deferred<RecordQueryResponse>()
    fakeApi.queryRecords.mockReturnValueOnce(hiddenQuery.promise)
    const pendingHidden = records.loadRecords({ silent: true })
    const queriesBeforeReveal = fakeApi.queryRecords.mock.calls.length

    fakeApi.queryRecords.mockResolvedValueOnce(summaryResponse(9))
    await records.showAllFields()
    expect(records.hiddenFieldIds).toEqual([])
    expect(fakeApi.queryRecords.mock.calls.length).toBe(queriesBeforeReveal + 1)
    expect(records.summaryResults[titleField.fieldId]?.value).toBe(9)

    hiddenQuery.resolve(summaryResponse(0, false))
    await pendingHidden

    expect(records.summaryResults[titleField.fieldId]).toMatchObject({
      op: 'count_filled',
      value: 9
    })
  })
})

describe('records store summary refresh after local edits', () => {
  const amountField: CatalogField = {
    ...titleField,
    fieldId: 'fld_amount',
    displayName: '金额',
    fieldType: 'integer',
    ordinal: 2,
    definition: { type: 'integer', config: {}, nullable: true, defaultValue: null }
  }
  const doneField: CatalogField = {
    ...titleField,
    fieldId: 'fld_done',
    displayName: '完成',
    fieldType: 'boolean',
    ordinal: 3,
    definition: { type: 'boolean', config: {}, nullable: true, defaultValue: null }
  }
  const summarySchema: BaseSchemaSnapshot = {
    ...schema,
    fieldsByTableId: { [table.tableId]: [titleField, statusField, amountField, doneField] }
  }
  const summaryRecord: DataRecord = {
    ...record,
    fields: { fld_title: 'A', fld_status: 'todo', fld_amount: 1, fld_done: false }
  }

  async function readyWithSummaries() {
    fakeApi.getBaseSchema.mockResolvedValue(JSON.parse(JSON.stringify(summarySchema)))
    const current = { record: summaryRecord }
    const summaryValue = { amount: 1, done: 0, filled: 1 }
    const response = (): RecordQueryResponse => ({
      records: [current.record],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: [],
      summaries: {
        [amountField.fieldId]: { fieldId: amountField.fieldId, op: 'sum', value: summaryValue.amount },
        [doneField.fieldId]: {
          fieldId: doneField.fieldId,
          op: 'checked_count',
          value: summaryValue.done
        },
        [titleField.fieldId]: {
          fieldId: titleField.fieldId,
          op: 'count_filled',
          value: summaryValue.filled
        }
      }
    })
    fakeApi.queryRecords.mockImplementation(async () => response())
    fakeApi.commitChangeSet.mockImplementation(
      async (
        _baseId: string,
        _tableId: string,
        request: { operations: Array<{ fields?: Record<string, unknown> }> }
      ) => {
        const fields = request.operations[0]?.fields ?? {}
        current.record = {
          ...current.record,
          version: current.record.version + 1,
          fields: { ...current.record.fields, ...fields }
        }
        return { records: [current.record], deletedRecordIds: [] }
      }
    )
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    records.columnSummaries = {
      [amountField.fieldId]: 'sum',
      [doneField.fieldId]: 'checked_count',
      [titleField.fieldId]: 'count_filled'
    }
    await records.loadRecords()
    fakeApi.queryRecords.mockClear()
    return { records, summaryValue, response }
  }

  it('refreshes numeric, boolean and filled summaries after ordinary cell edits', async () => {
    const { records, summaryValue, response } = await readyWithSummaries()
    expect(records.summaryResults[amountField.fieldId]?.value).toBe(1)

    // The numeric edit must issue one silent refresh; loading skeletons never appear.
    summaryValue.amount = 2
    const reload = deferred<RecordQueryResponse>()
    fakeApi.queryRecords.mockReturnValueOnce(reload.promise)
    const pendingAmountEdit = records.updateRecordCell(record.id, amountField.fieldId, 2)
    for (let index = 0; index < 20 && fakeApi.queryRecords.mock.calls.length === 0; index += 1) {
      await Promise.resolve()
    }
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)
    expect(records.loading).toBe(false)
    reload.resolve(response())
    expect(await pendingAmountEdit).toBe(true)
    expect(records.summaryResults[amountField.fieldId]?.value).toBe(2)

    // Boolean edit refreshes its checked count through the same silent path.
    summaryValue.done = 1
    fakeApi.queryRecords.mockClear()
    expect(await records.updateRecordCell(record.id, doneField.fieldId, true)).toBe(true)
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)
    expect(records.summaryResults[doneField.fieldId]?.value).toBe(1)

    // Text edit refreshes the filled count through updateRecordFields.
    summaryValue.filled = 2
    fakeApi.queryRecords.mockClear()
    expect(
      await records.updateRecordFields(record.id, { [titleField.fieldId]: 'B' })
    ).toBe(true)
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)
    expect(records.summaryResults[titleField.fieldId]?.value).toBe(2)
  })

  it('does not reload when the edited column has no visible configured summary', async () => {
    const { records } = await readyWithSummaries()
    fakeApi.queryRecords.mockClear()

    expect(await records.updateRecordCell(record.id, statusField.fieldId, 'done')).toBe(true)

    expect(fakeApi.commitChangeSet).toHaveBeenCalledTimes(1)
    expect(fakeApi.queryRecords).not.toHaveBeenCalled()
  })
})
