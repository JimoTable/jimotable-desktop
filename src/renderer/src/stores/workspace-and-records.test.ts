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
  fakeApi.getBaseSchema.mockResolvedValue(schema)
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
