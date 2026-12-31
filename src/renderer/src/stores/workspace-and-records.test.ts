// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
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
import {
  QUERY_DSL_LIMITS,
  type DataRecord,
  type QueryFilterNode,
  type RecordQueryRequest,
  type RecordQueryResponse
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
    deleteField: vi.fn(),
    reorderTable: vi.fn(),
    duplicateTable: vi.fn()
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

describe('records store batch operations and selection UX', () => {
  const multiField: CatalogField = {
    ...titleField,
    fieldId: 'fld_tags',
    displayName: '标签',
    fieldType: 'multi_select',
    ordinal: 2,
    definition: {
      type: 'multi_select',
      config: {
        options: [
          { key: 'a', label: 'A', color: 'blue' },
          { key: 'b', label: 'B', color: 'green' }
        ]
      },
      nullable: true,
      defaultValue: null
    }
  }
  const uniqueNullableField: CatalogField = {
    ...titleField,
    fieldId: 'fld_code',
    displayName: '编码',
    ordinal: 3,
    unique: true,
    definition: { type: 'short_text', config: {}, nullable: true, defaultValue: null }
  }
  const uniqueRequiredField: CatalogField = {
    ...titleField,
    fieldId: 'fld_required_code',
    displayName: '必填编码',
    ordinal: 3,
    unique: true,
    definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
  }
  const uniqueNullableDefaultField: CatalogField = {
    ...uniqueNullableField,
    fieldId: 'fld_default_code',
    displayName: '默认编码',
    definition: { type: 'short_text', config: {}, nullable: true, defaultValue: 'AUTO' }
  }

  function dataRecord(
    id: string,
    fields: Record<string, unknown>,
    version = 1
  ): DataRecord {
    return {
      id,
      version,
      fields,
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    }
  }

  async function readyWith(
    fields: CatalogField[],
    seededRecords: DataRecord[]
  ): Promise<{
    workspace: ReturnType<typeof useWorkspaceStore>
    records: ReturnType<typeof useRecordsStore>
  }> {
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: fields }
    })
    fakeApi.queryRecords.mockResolvedValue({
      records: seededRecords,
      totalCount: seededRecords.length,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    return { workspace, records }
  }

  function mockCommitEcho(...sources: DataRecord[][]): void {
    let versionOffset = 0
    fakeApi.commitChangeSet.mockImplementation(
      async (
        _baseId: string,
        _tableId: string,
        request: {
          operations: Array<{
            kind: string
            recordId?: string
            fields?: Record<string, unknown>
          }>
        }
      ) => {
        versionOffset += 1
        const allSources = sources.flat()
        const byId = new Map(allSources.map((record) => [record.id, record]))
        const recordsOut: DataRecord[] = []
        for (const [index, operation] of request.operations.entries()) {
          if (operation.kind === 'CREATE') {
            recordsOut.push(
              dataRecord(`rec_created_${versionOffset}_${index}`, { ...operation.fields }, 1)
            )
            continue
          }
          const source = byId.get(operation.recordId ?? '') ?? allSources[0]
          if (!source) {
            continue
          }
          const updated = {
            ...source,
            version: source.version + offsetForRecord(source.id, versionOffset),
            fields: { ...source.fields, ...operation.fields },
            updatedAt: '2026-01-02T00:00:00.000Z'
          }
          byId.set(updated.id, updated)
          recordsOut.push(updated)
        }
        return { records: recordsOut, deletedRecordIds: [] }
      }
    )
  }

  const recordVersionIncrements = new Map<string, number>()
  function offsetForRecord(recordId: string, callIndex: number): number {
    if (callIndex <= 1) {
      recordVersionIncrements.set(recordId, 1)
      return 1
    }
    const previous = recordVersionIncrements.get(recordId) ?? 0
    recordVersionIncrements.set(recordId, previous + 1)
    return previous + 1
  }

  function mockVersionedCommit(initialRecords: DataRecord[]): Map<string, DataRecord> {
    const server = new Map(
      initialRecords.map((item) => [item.id, { ...item, fields: { ...item.fields } }])
    )
    fakeApi.commitChangeSet.mockImplementation(
      async (
        _baseId: string,
        _tableId: string,
        request: {
          operations: Array<{
            kind: string
            recordId?: string
            expectedVersion?: number
            fields?: Record<string, unknown>
          }>
        }
      ) => {
        const recordsOut: DataRecord[] = []
        for (const operation of request.operations) {
          if (operation.kind === 'CREATE') {
            const created = dataRecord(
              `rec_created_${server.size + 1}`,
              { ...operation.fields },
              1
            )
            server.set(created.id, created)
            recordsOut.push(created)
            continue
          }
          const current = server.get(operation.recordId ?? '')
          if (!current) {
            throw new JimoError('NOT_FOUND', `Record not found: ${operation.recordId}`)
          }
          if (
            operation.expectedVersion !== undefined &&
            operation.expectedVersion !== current.version
          ) {
            throw new JimoError(
              'VERSION_CONFLICT',
              `Record ${current.id} has been modified`
            )
          }
          const updated: DataRecord = {
            ...current,
            version: current.version + 1,
            fields: { ...current.fields, ...operation.fields },
            updatedAt: '2026-01-02T00:00:00.000Z'
          }
          server.set(updated.id, updated)
          recordsOut.push(updated)
        }
        return { records: recordsOut, deletedRecordIds: [] }
      }
    )
    return server
  }

  it('supports anchor-based range selection across visible rows and clears the anchor', async () => {
    const seeded = [
      dataRecord('rec_1', { fld_title: 'A' }),
      dataRecord('rec_2', { fld_title: 'B' }),
      dataRecord('rec_3', { fld_title: 'C' })
    ]
    const { records } = await readyWith([titleField], seeded)
    const visibleIds = ['rec_1', 'rec_2', 'rec_3']

    records.toggleRecordSelection('rec_1')
    expect(records.lastSelectedRecordId).toBe('rec_1')
    records.selectRecordRange('rec_3', visibleIds)
    expect(records.selectedRecordIds).toEqual(['rec_1', 'rec_2', 'rec_3'])
    expect(records.lastSelectedRecordId).toBe('rec_3')

    // Clicking a selected target deselects the range between anchor and target.
    records.selectRecordRange('rec_2', visibleIds)
    expect(records.selectedRecordIds).toEqual(['rec_1'])
    expect(records.lastSelectedRecordId).toBe('rec_2')

    // Clicking an unselected target selects the range again.
    records.selectRecordRange('rec_3', visibleIds)
    expect([...records.selectedRecordIds].sort()).toEqual(['rec_1', 'rec_2', 'rec_3'])

    records.clearSelection()
    expect(records.lastSelectedRecordId).toBeNull()
    records.selectRecordRange('rec_2', visibleIds)
    expect(records.selectedRecordIds).toEqual(['rec_2'])
    // Without a valid anchor the call falls back to toggling the target.
    records.selectRecordRange('rec_1', ['rec_1', 'rec_3'])
    expect([...records.selectedRecordIds].sort()).toEqual(['rec_1', 'rec_2'])
  })

  it('commits one atomic batch update, updates local rows and pushes one undo entry', async () => {
    const seeded = [
      dataRecord('rec_1', { fld_title: 'A', fld_tags: ['a'] }),
      dataRecord('rec_2', { fld_title: 'B', fld_tags: ['b'] })
    ]
    const { records } = await readyWith([titleField, multiField], seeded)
    const updatedRecords = [
      { ...seeded[0], version: 2, fields: { fld_title: 'A', fld_tags: ['a', 'b'] } },
      { ...seeded[1], version: 2, fields: { fld_title: 'B', fld_tags: ['b'] } }
    ] as DataRecord[]
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: updatedRecords,
      deletedRecordIds: []
    })
    records.toggleRecordSelection('rec_1')
    records.toggleRecordSelection('rec_2')

    const ok = await records.batchUpdateSelectedField(multiField.fieldId, {
      mode: 'append',
      values: ['b']
    })
    expect(ok).toBe(true)
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      {
        provenance: 'ui',
        operations: [
          {
            kind: 'UPDATE',
            recordId: 'rec_1',
            expectedVersion: 1,
            fields: { fld_tags: ['a', 'b'] }
          },
          {
            kind: 'UPDATE',
            recordId: 'rec_2',
            expectedVersion: 1,
            fields: { fld_tags: ['b'] }
          }
        ]
      }
    )
    expect(records.records.map((record) => record.version)).toEqual([2, 2])
    expect(records.records[0]?.fields.fld_tags).toEqual(['a', 'b'])
    expect(records.canUndo).toBe(true)

    const undoResponse = [
      { ...seeded[0], version: 3, fields: { fld_title: 'A', fld_tags: ['a'] } },
      { ...seeded[1], version: 3, fields: { fld_title: 'B', fld_tags: ['b'] } }
    ] as DataRecord[]
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: undoResponse,
      deletedRecordIds: []
    })
    const undone = await records.undoLastEdit()
    expect(undone).toBe(true)
    expect(fakeApi.commitChangeSet).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      {
        provenance: 'ui',
        operations: [
          {
            kind: 'UPDATE',
            recordId: 'rec_1',
            expectedVersion: 2,
            fields: { fld_tags: ['a'] }
          },
          {
            kind: 'UPDATE',
            recordId: 'rec_2',
            expectedVersion: 2,
            fields: { fld_tags: ['b'] }
          }
        ]
      }
    )
    expect(records.records[0]?.fields.fld_tags).toEqual(['a'])
    expect(records.canUndo).toBe(false)
  })

  it('supports multi_select replace and remove batch modes', async () => {
    const seeded = [
      dataRecord('rec_1', { fld_title: 'A', fld_tags: ['a', 'b'] }),
      dataRecord('rec_2', { fld_title: 'B', fld_tags: ['a'] })
    ]
    const { records } = await readyWith([titleField, multiField], seeded)
    mockCommitEcho(seeded)
    records.toggleRecordSelection('rec_1')
    records.toggleRecordSelection('rec_2')
    recordVersionIncrements.clear()

    await records.batchUpdateSelectedField(multiField.fieldId, {
      mode: 'replace',
      values: ['b']
    })
    expect(records.records.map((record) => record.fields.fld_tags)).toEqual([
      ['b'],
      ['b']
    ])

    await records.batchUpdateSelectedField(multiField.fieldId, {
      mode: 'remove',
      values: ['b']
    })
    expect(records.records.map((record) => record.fields.fld_tags)).toEqual([[], []])
  })

  it('reports batch failures without corrupting local rows', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A', fld_tags: ['a'] })]
    const { records } = await readyWith([titleField, multiField], seeded)
    records.toggleRecordSelection('rec_1')
    fakeApi.commitChangeSet.mockRejectedValueOnce(
      new JimoError('VERSION_CONFLICT', 'stale')
    )
    const ok = await records.batchUpdateSelectedField(multiField.fieldId, {
      mode: 'replace',
      values: ['b']
    })
    expect(ok).toBe(false)
    expect(records.error).toContain('刷新')
    expect(records.records[0]).toEqual(seeded[0])
  })

  it('pushes undo entries for cell edits and clears a conflicting entry on undo', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A' })]
    const { records } = await readyWith([titleField], seeded)
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [{ ...seeded[0], version: 2, fields: { fld_title: 'B' } }],
      deletedRecordIds: []
    })
    expect(await records.updateRecordCell('rec_1', titleField.fieldId, 'B')).toBe(true)
    expect(records.records[0]?.fields.fld_title).toBe('B')
    expect(records.canUndo).toBe(true)

    fakeApi.commitChangeSet.mockRejectedValueOnce(
      new JimoError('VERSION_CONFLICT', 'stale')
    )
    expect(await records.undoLastEdit()).toBe(false)
    expect(records.error).toContain('刷新')
    expect(records.records[0]?.version).toBe(2)
    expect(records.records[0]?.fields.fld_title).toBe('B')
    expect(records.canUndo).toBe(false)
  })

  it('clears the undo stack and frozen state on reset', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A' })]
    const { records } = await readyWith([titleField], seeded)
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [{ ...seeded[0], version: 2, fields: { fld_title: 'B' } }],
      deletedRecordIds: []
    })
    await records.updateRecordCell('rec_1', titleField.fieldId, 'B')
    records.setFrozenColumns(1)
    records.toggleRecordSelection('rec_1')
    expect(records.canUndo).toBe(true)

    records.resetViewState()
    expect(records.canUndo).toBe(false)
    expect(records.frozenColumns).toBe(0)
    expect(records.selectedRecordIds).toEqual([])
    expect(records.lastSelectedRecordId).toBeNull()
  })

  it('duplicates selected records with nullable unique fields cleared to null', async () => {
    const seeded = [
      dataRecord('rec_1', { fld_title: 'A', fld_code: 'CODE-1' }),
      dataRecord('rec_2', { fld_title: 'B', fld_code: 'CODE-2' })
    ]
    const { records } = await readyWith([titleField, uniqueNullableField], seeded)
    mockCommitEcho(seeded)
    records.toggleRecordSelection('rec_1')
    records.toggleRecordSelection('rec_2')
    recordVersionIncrements.clear()

    const ok = await records.duplicateRecords()
    expect(ok).toBe(true)
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      {
        provenance: 'ui',
        operations: [
          { kind: 'CREATE', fields: { fld_title: 'A', fld_code: null } },
          { kind: 'CREATE', fields: { fld_title: 'B', fld_code: null } }
        ]
      }
    )
    expect(records.selectedRecordIds).toEqual([])
  })

  it('duplicates required unique short_text values with a copy suffix', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A', fld_required_code: 'KA-001' })]
    const { records } = await readyWith([titleField, uniqueRequiredField], seeded)
    mockCommitEcho(seeded)
    records.toggleRecordSelection('rec_1')
    expect(records.nonNullableUniqueFields.map((field) => field.fieldId)).toEqual([
      uniqueRequiredField.fieldId
    ])
    expect(records.duplicateBlockingReason).toBeNull()
    expect(await records.duplicateRecords()).toBe(true)
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(base.baseId, table.tableId, {
      provenance: 'ui',
      operations: [
        {
          kind: 'CREATE',
          fields: { fld_title: 'A', fld_required_code: 'KA-001-copy' }
        }
      ]
    })
  })

  it('scans off-page prefixes and allocates the next free copy suffix', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A', fld_required_code: 'KA-001' })]
    const { records } = await readyWith([titleField, uniqueRequiredField], seeded)
    mockCommitEcho(seeded)
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [
        dataRecord('rec_offpage', {
          fld_title: 'B',
          fld_required_code: 'KA-001-copy'
        })
      ],
      totalCount: 1,
      limit: QUERY_DSL_LIMITS.maxPageSize,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    records.toggleRecordSelection('rec_1')
    expect(await records.duplicateRecords()).toBe(true)

    const prefixCall = fakeApi.queryRecords.mock.calls.find((call) => {
      const query = call[2] as RecordQueryRequest
      return query.filter?.kind === 'or'
    })
    expect(prefixCall?.[0]).toBe(base.baseId)
    expect(prefixCall?.[1]).toBe(table.tableId)
    expect(prefixCall?.[2]).toMatchObject({
      filter: {
        kind: 'or',
        children: [
          {
            kind: 'predicate',
            fieldId: uniqueRequiredField.fieldId,
            operator: 'STARTS_WITH',
            value: { type: 'STRING', value: 'KA-001' }
          }
        ]
      },
      limit: QUERY_DSL_LIMITS.maxPageSize
    })
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(base.baseId, table.tableId, {
      provenance: 'ui',
      operations: [
        {
          kind: 'CREATE',
          fields: { fld_title: 'A', fld_required_code: 'KA-001-copy-2' }
        }
      ]
    })
  })

  it('duplicating an existing copy strips the suffix instead of appending copy-copy', async () => {
    const seeded = [
      dataRecord('rec_1', { fld_title: 'A', fld_required_code: 'KA-001-copy' })
    ]
    const { records } = await readyWith([titleField, uniqueRequiredField], seeded)
    mockCommitEcho(seeded)
    records.toggleRecordSelection('rec_1')
    expect(await records.duplicateRecords()).toBe(true)
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(base.baseId, table.tableId, {
      provenance: 'ui',
      operations: [
        {
          kind: 'CREATE',
          fields: { fld_title: 'A', fld_required_code: 'KA-001-copy-2' }
        }
      ]
    })
  })

  it('allocates collision-free values across a batch of duplicates', async () => {
    const seeded = [
      dataRecord('rec_1', { fld_title: 'A', fld_required_code: 'KA-001' }),
      dataRecord('rec_2', { fld_title: 'B', fld_required_code: 'KA-001' })
    ]
    const { records } = await readyWith([titleField, uniqueRequiredField], seeded)
    mockCommitEcho(seeded)
    records.toggleRecordSelection('rec_1')
    records.toggleRecordSelection('rec_2')
    expect(await records.duplicateRecords()).toBe(true)
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(base.baseId, table.tableId, {
      provenance: 'ui',
      operations: [
        {
          kind: 'CREATE',
          fields: { fld_title: 'A', fld_required_code: 'KA-001-copy' }
        },
        {
          kind: 'CREATE',
          fields: { fld_title: 'B', fld_required_code: 'KA-001-copy-2' }
        }
      ]
    })
  })

  it('queries multiple distinct prefixes together when batch-duplicating different values', async () => {
    const seeded = [
      dataRecord('rec_1', { fld_title: 'A', fld_required_code: 'KA-001' }),
      dataRecord('rec_2', { fld_title: 'B', fld_required_code: 'KB-002' })
    ]
    const { records } = await readyWith([titleField, uniqueRequiredField], seeded)
    mockCommitEcho(seeded)
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [
        dataRecord('rec_offpage', {
          fld_title: 'C',
          fld_required_code: 'KB-002-copy'
        })
      ],
      totalCount: 1,
      limit: QUERY_DSL_LIMITS.maxPageSize,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    records.toggleRecordSelection('rec_1')
    records.toggleRecordSelection('rec_2')
    expect(await records.duplicateRecords()).toBe(true)
    const prefixCall = fakeApi.queryRecords.mock.calls.find((call) => {
      const query = call[2] as RecordQueryRequest
      return query.filter?.kind === 'or'
    })
    expect(prefixCall?.[2]).toMatchObject({
      filter: {
        kind: 'or',
        children: expect.arrayContaining([
          expect.objectContaining({
            fieldId: uniqueRequiredField.fieldId,
            operator: 'STARTS_WITH',
            value: { type: 'STRING', value: 'KA-001' }
          }),
          expect.objectContaining({
            fieldId: uniqueRequiredField.fieldId,
            operator: 'STARTS_WITH',
            value: { type: 'STRING', value: 'KB-002' }
          })
        ])
      }
    })
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(base.baseId, table.tableId, {
      provenance: 'ui',
      operations: [
        {
          kind: 'CREATE',
          fields: { fld_title: 'A', fld_required_code: 'KA-001-copy' }
        },
        {
          kind: 'CREATE',
          fields: { fld_title: 'B', fld_required_code: 'KB-002-copy-2' }
        }
      ]
    })
  })

  it('blocks required and defaulted unique non-text fields with a clear reason', async () => {
    const uniqueRequiredInteger: CatalogField = {
      ...titleField,
      fieldId: 'fld_required_number',
      displayName: '必填编号',
      fieldType: 'integer',
      ordinal: 4,
      unique: true,
      definition: { type: 'integer', config: {}, nullable: false, defaultValue: null }
    }
    const uniqueDefaultEmail: CatalogField = {
      ...titleField,
      fieldId: 'fld_default_email',
      displayName: '默认邮箱',
      fieldType: 'email',
      ordinal: 5,
      unique: true,
      definition: {
        type: 'email',
        config: {},
        nullable: true,
        defaultValue: 'default@example.com'
      }
    }
    const seeded = [
      dataRecord('rec_1', {
        fld_title: 'A',
        fld_required_number: 7,
        fld_default_email: 'owner@example.com'
      })
    ]
    const { records } = await readyWith(
      [titleField, uniqueRequiredInteger, uniqueDefaultEmail],
      seeded
    )
    records.toggleRecordSelection('rec_1')
    expect(records.duplicateBlockingUniqueFields.map((field) => field.fieldId)).toEqual([
      uniqueRequiredInteger.fieldId,
      uniqueDefaultEmail.fieldId
    ])
    expect(records.duplicateBlockingReason).toContain('必填编号')
    expect(records.duplicateBlockingReason).toContain('默认邮箱')
    expect(records.duplicateBlockingReason).toContain('默认值')
    expect(await records.duplicateRecords()).toBe(false)
    expect(fakeApi.commitChangeSet).not.toHaveBeenCalled()
    expect(records.error).toContain('无法复制记录')
    expect(records.error).toContain('必填编号')
  })

  it('aborts duplication when the table switches during the prefix lookup', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A', fld_required_code: 'KA-001' })]
    const { workspace, records } = await readyWith(
      [titleField, uniqueRequiredField],
      seeded
    )
    const pending = deferred<RecordQueryResponse>()
    fakeApi.queryRecords.mockImplementationOnce(() => pending.promise)
    records.toggleRecordSelection('rec_1')
    const duplication = records.duplicateRecords()
    workspace.activeTableId = 'tbl_switched'
    pending.resolve({
      records: [
        dataRecord('rec_offpage', {
          fld_title: 'B',
          fld_required_code: 'KA-001-copy'
        })
      ],
      totalCount: 1,
      limit: QUERY_DSL_LIMITS.maxPageSize,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    expect(await duplication).toBe(false)
    expect(fakeApi.commitChangeSet).not.toHaveBeenCalled()
    expect(records.saving).toBe(false)
  })

  it('persists frozenColumns into saved views and restores it on apply', async () => {
    const { records } = await readyWith([titleField], [record])
    records.setFrozenColumns(1)
    expect(records.frozenColumns).toBe(1)
    const savedView: NamedView = {
      ...view,
      viewId: 'view_frozen',
      displayName: '冻结首列',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        frozenColumns: 1
      }
    }
    fakeApi.saveView.mockResolvedValue(savedView)
    fakeApi.listViews.mockResolvedValue([savedView])
    expect(await records.saveCurrentAsView('冻结首列')).not.toBeNull()
    expect(fakeApi.saveView).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ frozenColumns: 1 })
      })
    )
    records.setFrozenColumns(0)
    expect(records.isActiveViewDirty).toBe(true)
    await records.applyView(savedView.viewId)
    expect(records.frozenColumns).toBe(1)
    expect(records.isActiveViewDirty).toBe(false)

    records.toggleFreezeFirstColumn()
    expect(records.frozenColumns).toBe(0)
    expect(records.isActiveViewDirty).toBe(true)
  })
  it('undoes two consecutive edits on the same record with rebased versions', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A' })]
    const { records } = await readyWith([titleField], seeded)
    mockVersionedCommit(seeded)

    expect(await records.updateRecordCell('rec_1', titleField.fieldId, 'B')).toBe(true)
    expect(await records.updateRecordCell('rec_1', titleField.fieldId, 'C')).toBe(true)
    expect(records.records[0]).toMatchObject({ version: 3, fields: { fld_title: 'C' } })

    expect(await records.undoLastEdit()).toBe(true)
    expect(records.records[0]).toMatchObject({ version: 4, fields: { fld_title: 'B' } })
    expect(fakeApi.commitChangeSet).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      {
        provenance: 'ui',
        operations: [
          {
            kind: 'UPDATE',
            recordId: 'rec_1',
            expectedVersion: 3,
            fields: { fld_title: 'B' }
          }
        ]
      }
    )

    expect(await records.undoLastEdit()).toBe(true)
    expect(records.records[0]).toMatchObject({ version: 5, fields: { fld_title: 'A' } })
    expect(fakeApi.commitChangeSet).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      {
        provenance: 'ui',
        operations: [
          {
            kind: 'UPDATE',
            recordId: 'rec_1',
            expectedVersion: 4,
            fields: { fld_title: 'A' }
          }
        ]
      }
    )
    expect(records.canUndo).toBe(false)
  })

  it('rebases older single-cell history after undoing an overlapping batch edit', async () => {
    const seeded = [
      dataRecord('rec_1', { fld_title: 'A' }),
      dataRecord('rec_2', { fld_title: 'B' })
    ]
    const { records } = await readyWith([titleField], seeded)
    mockVersionedCommit(seeded)

    expect(await records.updateRecordCell('rec_1', titleField.fieldId, 'A1')).toBe(true)
    records.toggleRecordSelection('rec_1')
    records.toggleRecordSelection('rec_2')
    expect(
      await records.batchUpdateSelectedField(titleField.fieldId, {
        mode: 'set',
        value: '批量'
      })
    ).toBe(true)
    expect(records.records.map((item) => item.fields.fld_title)).toEqual(['批量', '批量'])
    expect(records.records.map((item) => item.version)).toEqual([3, 2])

    expect(await records.undoLastEdit()).toBe(true)
    expect(records.records.map((item) => item.fields.fld_title)).toEqual(['A1', 'B'])
    expect(records.records.map((item) => item.version)).toEqual([4, 3])

    expect(await records.undoLastEdit()).toBe(true)
    expect(records.records[0]).toMatchObject({ version: 5, fields: { fld_title: 'A' } })
    expect(records.records[1]).toMatchObject({ version: 3, fields: { fld_title: 'B' } })
    expect(fakeApi.commitChangeSet).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      {
        provenance: 'ui',
        operations: [
          {
            kind: 'UPDATE',
            recordId: 'rec_1',
            expectedVersion: 4,
            fields: { fld_title: 'A' }
          }
        ]
      }
    )
  })

  it('keeps conflict detection after an intervening external edit and fails undo on deleted records', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A' })]
    const { records } = await readyWith([titleField], seeded)
    const server = mockVersionedCommit(seeded)

    expect(await records.updateRecordCell('rec_1', titleField.fieldId, 'B')).toBe(true)
    expect(await records.updateRecordCell('rec_1', titleField.fieldId, 'C')).toBe(true)

    server.set('rec_1', {
      ...server.get('rec_1')!,
      version: 4,
      fields: { fld_title: 'External' }
    })
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [server.get('rec_1')!],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    await records.loadRecords({ silent: true })
    expect(records.records[0]).toMatchObject({
      version: 4,
      fields: { fld_title: 'External' }
    })

    expect(await records.undoLastEdit()).toBe(false)
    expect(records.error).toContain('刷新')
    expect(records.records[0]).toMatchObject({
      version: 4,
      fields: { fld_title: 'External' }
    })

    server.delete('rec_1')
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [],
      totalCount: 0,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    await records.loadRecords({ silent: true })
    expect(await records.undoLastEdit()).toBe(false)
    expect(records.error).toContain('撤销失败')
    expect(fakeApi.commitChangeSet).toHaveBeenCalledTimes(4)
  })

  it('serializes concurrent undo calls so only one entry is submitted', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A' })]
    const { records } = await readyWith([titleField], seeded)
    mockVersionedCommit(seeded)
    expect(await records.updateRecordCell('rec_1', titleField.fieldId, 'B')).toBe(true)
    expect(await records.updateRecordCell('rec_1', titleField.fieldId, 'C')).toBe(true)

    let releaseUndo!: () => void
    const undoGate = new Promise<void>((resolve) => {
      releaseUndo = resolve
    })
    const versionedImpl = fakeApi.commitChangeSet.getMockImplementation()!
    fakeApi.commitChangeSet.mockImplementationOnce(
      async (baseId: string, tableId: string, request: unknown) => {
        await undoGate
        return versionedImpl(baseId, tableId, request)
      }
    )
    const firstUndo = records.undoLastEdit()
    const secondUndo = records.undoLastEdit()
    expect(await secondUndo).toBe(false)
    expect(fakeApi.commitChangeSet).toHaveBeenCalledTimes(3)

    releaseUndo()
    expect(await firstUndo).toBe(true)
    expect(records.records[0]).toMatchObject({ version: 4, fields: { fld_title: 'B' } })

    expect(await records.undoLastEdit()).toBe(true)
    expect(records.records[0]).toMatchObject({ version: 5, fields: { fld_title: 'A' } })
  })

  it('keeps newer external snapshots when a delayed batch response applies', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A' })]
    const { records } = await readyWith([titleField], seeded)
    records.toggleRecordSelection('rec_1')
    const pendingCommit = deferred<{ records: DataRecord[]; deletedRecordIds: string[] }>()
    fakeApi.commitChangeSet.mockReturnValueOnce(pendingCommit.promise)
    const pendingBatch = records.batchUpdateSelectedField(titleField.fieldId, {
      mode: 'set',
      value: 'B'
    })

    const external = dataRecord('rec_1', { fld_title: 'External' }, 3)
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [external],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    await records.loadRecords({ silent: true })
    expect(records.records[0]).toMatchObject({
      version: 3,
      fields: { fld_title: 'External' }
    })

    pendingCommit.resolve({
      records: [dataRecord('rec_1', { fld_title: 'B' }, 2)],
      deletedRecordIds: []
    })
    expect(await pendingBatch).toBe(true)
    expect(records.records[0]).toMatchObject({
      version: 3,
      fields: { fld_title: 'External' }
    })
    expect(records.staleResponseDetected).toBe(true)
  })

  it('keeps newer external snapshots when a delayed undo response applies', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A' })]
    const { records } = await readyWith([titleField], seeded)
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [dataRecord('rec_1', { fld_title: 'B' }, 2)],
      deletedRecordIds: []
    })
    expect(await records.updateRecordCell('rec_1', titleField.fieldId, 'B')).toBe(true)

    const pendingUndoResponse = deferred<{ records: DataRecord[]; deletedRecordIds: string[] }>()
    fakeApi.commitChangeSet.mockReturnValueOnce(pendingUndoResponse.promise)
    const pendingUndo = records.undoLastEdit()
    const external = dataRecord('rec_1', { fld_title: 'External' }, 4)
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [external],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    await records.loadRecords({ silent: true })

    pendingUndoResponse.resolve({
      records: [dataRecord('rec_1', { fld_title: 'A' }, 3)],
      deletedRecordIds: []
    })
    expect(await pendingUndo).toBe(true)
    expect(records.records[0]).toMatchObject({
      version: 4,
      fields: { fld_title: 'External' }
    })
    expect(records.staleResponseDetected).toBe(true)
  })

  it('discards an older in-flight query that resolves after a local commit', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A' })]
    const { records } = await readyWith([titleField], seeded)
    const staleQuery = deferred<RecordQueryResponse>()
    fakeApi.queryRecords.mockReturnValueOnce(staleQuery.promise)
    const pendingLoad = records.loadRecords({ silent: true })

    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [dataRecord('rec_1', { fld_title: 'B' }, 2)],
      deletedRecordIds: []
    })
    expect(await records.updateRecordCell('rec_1', titleField.fieldId, 'B')).toBe(true)
    expect(records.records[0]).toMatchObject({ version: 2, fields: { fld_title: 'B' } })

    staleQuery.resolve({
      records: [dataRecord('rec_1', { fld_title: 'A' }, 1)],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    await pendingLoad
    expect(records.records[0]).toMatchObject({ version: 2, fields: { fld_title: 'B' } })
    expect(records.staleResponseDetected).toBe(false)
  })

  it('keeps rows mounted while an edit-triggered active-query refresh is pending', async () => {
    const seeded = [dataRecord('rec_1', { fld_title: 'A' })]
    const { records } = await readyWith([titleField], seeded)
    records.setSorts([{ fieldId: titleField.fieldId, direction: 'ASC' }])
    const reload = deferred<RecordQueryResponse>()
    fakeApi.queryRecords.mockReturnValueOnce(reload.promise)
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [dataRecord('rec_1', { fld_title: 'B' }, 2)],
      deletedRecordIds: []
    })
    const pending = records.updateRecordCell('rec_1', titleField.fieldId, 'B')
    for (let index = 0; index < 20 && fakeApi.queryRecords.mock.calls.length < 2; index += 1) {
      await Promise.resolve()
    }
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(2)
    expect(records.loading).toBe(false)
    expect(records.records[0]).toMatchObject({ version: 2, fields: { fld_title: 'B' } })

    reload.resolve({
      records: [dataRecord('rec_1', { fld_title: 'B' }, 2)],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    expect(await pending).toBe(true)
    expect(records.loading).toBe(false)
  })

  it('refreshes relation labels after undo instead of keeping newer expansions', async () => {
    const relationField: CatalogField = {
      ...titleField,
      fieldId: 'fld_relation',
      displayName: '关联客户',
      fieldType: 'relation',
      ordinal: 2,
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
      }
    }
    const seeded: DataRecord = {
      ...dataRecord('rec_1', { fld_title: 'A', fld_relation: 'rec_old' }),
      expandedRelations: {
        fld_relation: [{ recordId: 'rec_old', label: '旧客户', deleted: false }]
      }
    }
    const { records } = await readyWith([titleField, relationField], [seeded])

    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [dataRecord('rec_1', { fld_title: 'A', fld_relation: 'rec_new' }, 2)],
      deletedRecordIds: []
    })
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [
        {
          ...dataRecord('rec_1', { fld_title: 'A', fld_relation: 'rec_new' }, 2),
          expandedRelations: {
            fld_relation: [{ recordId: 'rec_new', label: '新客户', deleted: false }]
          }
        }
      ],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    expect(await records.updateRecordFields('rec_1', { fld_relation: 'rec_new' })).toBe(true)
    expect(records.records[0]?.expandedRelations?.fld_relation?.[0]?.label).toBe('新客户')

    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [dataRecord('rec_1', { fld_title: 'A', fld_relation: 'rec_old' }, 3)],
      deletedRecordIds: []
    })
    const reload = deferred<RecordQueryResponse>()
    fakeApi.queryRecords.mockReturnValueOnce(reload.promise)
    const pendingUndo = records.undoLastEdit()
    for (let index = 0; index < 20 && fakeApi.queryRecords.mock.calls.length < 3; index += 1) {
      await Promise.resolve()
    }
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(3)
    expect(records.records[0]?.fields.fld_relation).toBe('rec_old')
    expect(records.records[0]?.expandedRelations?.fld_relation).toBeUndefined()

    reload.resolve({
      records: [
        {
          ...dataRecord('rec_1', { fld_title: 'A', fld_relation: 'rec_old' }, 3),
          expandedRelations: {
            fld_relation: [{ recordId: 'rec_old', label: '旧客户', deleted: false }]
          }
        }
      ],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    expect(await pendingUndo).toBe(true)
    expect(records.records[0]?.expandedRelations?.fld_relation?.[0]?.label).toBe('旧客户')
  })

  it('refreshes self-relation labels when undo restores the label field', async () => {
    const selfRelation: CatalogField = {
      ...titleField,
      fieldId: 'fld_self_relation',
      displayName: '上级记录',
      fieldType: 'relation',
      ordinal: 2,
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
    const selfRow: DataRecord = {
      ...dataRecord('rec_1', { fld_title: 'Before', fld_self_relation: 'rec_1' }),
      expandedRelations: {
        fld_self_relation: [{ recordId: 'rec_1', label: 'Before', deleted: false }]
      }
    }
    const siblingRow: DataRecord = {
      ...dataRecord('rec_2', { fld_title: 'Sibling', fld_self_relation: 'rec_1' }),
      expandedRelations: {
        fld_self_relation: [{ recordId: 'rec_1', label: 'Before', deleted: false }]
      }
    }
    const { records } = await readyWith([titleField, selfRelation], [selfRow, siblingRow])

    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [dataRecord('rec_1', { fld_title: 'After', fld_self_relation: 'rec_1' }, 2)],
      deletedRecordIds: []
    })
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [
        {
          ...selfRow,
          version: 2,
          fields: { fld_title: 'After', fld_self_relation: 'rec_1' },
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
    expect(await records.updateRecordFields('rec_1', { fld_title: 'After' })).toBe(true)
    expect(records.records[0]?.expandedRelations?.fld_self_relation?.[0]?.label).toBe('After')

    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [dataRecord('rec_1', { fld_title: 'Before', fld_self_relation: 'rec_1' }, 3)],
      deletedRecordIds: []
    })
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [
        {
          ...selfRow,
          version: 3,
          fields: { fld_title: 'Before', fld_self_relation: 'rec_1' },
          expandedRelations: {
            fld_self_relation: [{ recordId: 'rec_1', label: 'Before', deleted: false }]
          }
        },
        {
          ...siblingRow,
          expandedRelations: {
            fld_self_relation: [{ recordId: 'rec_1', label: 'Before', deleted: false }]
          }
        }
      ],
      totalCount: 2,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    expect(await records.undoLastEdit()).toBe(true)
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(3)
    expect(records.records[0]?.fields.fld_title).toBe('Before')
    expect(records.records[0]?.expandedRelations?.fld_self_relation?.[0]?.label).toBe('Before')
    expect(records.records[1]?.expandedRelations?.fld_self_relation?.[0]?.label).toBe('Before')
  })

  it('duplicates nullable unique short_text fields with a non-null default using a copy suffix', async () => {
    const seeded = [
      dataRecord('rec_1', { fld_title: 'A', fld_default_code: null })
    ]
    const { records } = await readyWith([titleField, uniqueNullableDefaultField], seeded)
    mockCommitEcho(seeded)
    records.toggleRecordSelection('rec_1')
    expect(records.duplicateBlockingUniqueFields).toEqual([])
    expect(records.duplicateBlockingReason).toBeNull()
    expect(await records.duplicateRecords()).toBe(true)
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(base.baseId, table.tableId, {
      provenance: 'ui',
      operations: [
        {
          kind: 'CREATE',
          fields: { fld_title: 'A', fld_default_code: 'AUTO-copy' }
        }
      ]
    })
  })

})


describe('workspace table reorder and duplicate store flows', () => {
  function makeTables(): CatalogTable[] {
    return ['A', 'B', 'C'].map((name, index) => ({
      ...table,
      tableId: `tbl_${name.toLowerCase()}`,
      displayName: name,
      displayOrder: index
    }))
  }

  it('optimistically reorders tables, guards single-flight and rolls back on failure', async () => {
    const workspace = useWorkspaceStore()
    await workspace.initialize()
    const tables = makeTables()
    workspace.schema = { ...schema, tables, fieldsByTableId: {} }
    workspace.activeTableId = tables[0]!.tableId
    const pending = deferred<CatalogTable[]>()
    fakeApi.reorderTable.mockReturnValueOnce(pending.promise)

    const reorderPromise = workspace.reorderTable(tables[0]!.tableId, 2)
    expect(workspace.tables.map((candidate) => candidate.tableId)).toEqual([
      tables[1]!.tableId,
      tables[2]!.tableId,
      tables[0]!.tableId
    ])
    expect(workspace.tables.map((candidate) => candidate.displayOrder)).toEqual([0, 1, 2])
    expect(await workspace.reorderTable(tables[1]!.tableId, 0)).toBe(false)
    expect(fakeApi.reorderTable).toHaveBeenCalledTimes(1)

    pending.reject(new Error('reorder failed'))
    expect(await reorderPromise).toBe(false)
    expect(workspace.tables.map((candidate) => candidate.tableId)).toEqual([
      tables[0]!.tableId,
      tables[1]!.tableId,
      tables[2]!.tableId
    ])
    expect(workspace.error).toContain('reorder failed')

    fakeApi.reorderTable.mockResolvedValue([
      { ...tables[1]!, displayOrder: 0 },
      { ...tables[0]!, displayOrder: 1 },
      { ...tables[2]!, displayOrder: 2 }
    ])
    expect(await workspace.reorderTable(tables[0]!.tableId, 1)).toBe(true)
    expect(workspace.tables.map((candidate) => candidate.tableId)).toEqual([
      tables[1]!.tableId,
      tables[0]!.tableId,
      tables[2]!.tableId
    ])
    expect(await workspace.reorderTable(tables[0]!.tableId, -1)).toBe(false)
  })

  it('duplicates a table, reloads the schema and selects the copy', async () => {
    const workspace = useWorkspaceStore()
    await workspace.initialize()
    const copy = { ...table, tableId: 'tbl_copy', displayName: '任务 副本', displayOrder: 1 }
    fakeApi.duplicateTable.mockResolvedValue(copy)
    fakeApi.getBaseSchema.mockResolvedValue({ ...schema, tables: [table, copy] })
    const result = await workspace.duplicateTable(table.tableId, '任务 副本', false)
    expect(result).toMatchObject({ tableId: 'tbl_copy', displayName: '任务 副本' })
    expect(fakeApi.duplicateTable).toHaveBeenCalledWith({
      baseId: base.baseId,
      sourceTableId: table.tableId,
      displayName: '任务 副本',
      includeRecords: false
    })
    expect(workspace.activeTableId).toBe('tbl_copy')
    expect(workspace.tables.map((candidate) => candidate.tableId)).toEqual([
      table.tableId,
      'tbl_copy'
    ])

    fakeApi.duplicateTable.mockRejectedValueOnce(new Error('duplicate failed'))
    expect(await workspace.duplicateTable(table.tableId, '失败副本')).toBeNull()
    expect(workspace.error).toContain('duplicate failed')
  })
})

describe('records store Kanban view', () => {
  const stageField: CatalogField = {
    ...statusField,
    fieldId: 'fld_stage',
    displayName: '阶段',
    ordinal: 2,
    definition: {
      type: 'single_select',
      config: {
        options: [
          { key: 's1', label: '阶段一', color: 'purple' },
          { key: 's2', label: '阶段二', color: 'orange' }
        ]
      },
      nullable: true,
      defaultValue: null
    }
  }
  const noteFields: CatalogField[] = Array.from({ length: 10 }, (_, index) => ({
    ...titleField,
    fieldId: `fld_note_${index}`,
    displayName: `备注 ${index}`,
    ordinal: 3 + index
  }))
  const kanbanFields = [titleField, statusField, stageField, ...noteFields]

  async function readyKanban() {
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: kanbanFields }
    })
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    return { workspace, records }
  }

  it('switches to Kanban with a default group field, initial card fields and isolated bucket grouping', async () => {
    const { records } = await readyKanban()
    records.setGroups([{ fieldId: titleField.fieldId, direction: 'DESC' }])
    records.toggleRecordSelection(record.id)
    await records.setColumnSummary(titleField.fieldId, 'count_filled')
    await records.loadRecords()
    fakeApi.queryRecords.mockClear()

    await records.setViewType('kanban')

    expect(records.viewType).toBe('kanban')
    expect(records.kanbanConfig).toMatchObject({
      groupFieldId: statusField.fieldId,
      cardFieldIds: [
        stageField.fieldId,
        noteFields[0]!.fieldId,
        noteFields[1]!.fieldId
      ]
    })
    expect(records.selectedRecordIds).toEqual([])
    const kanbanRequest = fakeApi.queryRecords.mock.calls.at(-1)?.[2] as
      | RecordQueryRequest
      | undefined
    expect(kanbanRequest?.groups).toEqual([
      { fieldId: statusField.fieldId, direction: 'ASC' }
    ])
    expect(kanbanRequest).not.toHaveProperty('summaries')
    // The user's grid grouping is never overwritten by the Kanban bucket request.
    expect(records.groups).toEqual([{ fieldId: titleField.fieldId, direction: 'DESC' }])

    fakeApi.queryRecords.mockClear()
    await records.setViewType('grid')
    const gridRequest = fakeApi.queryRecords.mock.calls.at(-1)?.[2] as
      | RecordQueryRequest
      | undefined
    expect(records.viewType).toBe('grid')
    expect(gridRequest?.groups).toEqual([{ fieldId: titleField.fieldId, direction: 'DESC' }])
    expect(gridRequest?.summaries).toEqual([
      { fieldId: titleField.fieldId, op: 'count_filled' }
    ])
  })

  it('exposes Kanban settings actions with validation and an 8-field cap', async () => {
    const { records } = await readyKanban()
    await records.setViewType('kanban')
    fakeApi.queryRecords.mockClear()

    await records.setKanbanGroupField(stageField.fieldId)
    expect(records.kanbanConfig?.groupFieldId).toBe(stageField.fieldId)
    expect(records.kanbanConfig?.cardFieldIds).toEqual([
      noteFields[0]!.fieldId,
      noteFields[1]!.fieldId
    ])
    expect(
      (
        fakeApi.queryRecords.mock.calls.at(-1)?.[2] as RecordQueryRequest | undefined
      )?.groups
    ).toEqual([{ fieldId: stageField.fieldId, direction: 'ASC' }])

    // Unknown and non-single_select group fields are ignored.
    await records.setKanbanGroupField(titleField.fieldId)
    await records.setKanbanGroupField('fld_missing')
    expect(records.kanbanConfig?.groupFieldId).toBe(stageField.fieldId)

    records.toggleKanbanCardField(noteFields[2]!.fieldId)
    expect(records.kanbanConfig?.cardFieldIds).toEqual([
      noteFields[0]!.fieldId,
      noteFields[1]!.fieldId,
      noteFields[2]!.fieldId
    ])
    records.toggleKanbanCardField(noteFields[0]!.fieldId)
    expect(records.kanbanConfig?.cardFieldIds).toEqual([
      noteFields[1]!.fieldId,
      noteFields[2]!.fieldId
    ])

    records.setKanbanCardFields([
      stageField.fieldId,
      'fld_missing',
      noteFields[0]!.fieldId,
      noteFields[0]!.fieldId,
      ...noteFields.slice(1).map((field) => field.fieldId)
    ])
    expect(records.kanbanConfig?.cardFieldIds).toEqual(
      noteFields.slice(0, 8).map((field) => field.fieldId)
    )

    records.toggleKanbanCardField(noteFields[8]!.fieldId)
    expect(records.kanbanConfig?.cardFieldIds).toHaveLength(8)
    expect(records.error).toContain('最多展示 8 个摘要字段')

    records.setKanbanHideEmptyColumns(true)
    expect(records.kanbanConfig?.hideEmptyColumns).toBe(true)
    records.setKanbanHideEmptyColumns(false)
    expect(records.kanbanConfig?.hideEmptyColumns).toBe(false)
  })

  it('moves cards via updateRecordCell and restores the original column through undo', async () => {
    const { records } = await readyKanban()
    await records.setViewType('kanban')
    fakeApi.queryRecords.mockClear()
    const moved: DataRecord = {
      ...record,
      version: 2,
      fields: { ...record.fields, [statusField.fieldId]: 'done' },
      updatedAt: '2026-01-02T00:00:00.000Z'
    }
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [moved],
      deletedRecordIds: []
    })
    fakeApi.queryRecords.mockResolvedValue({
      records: [moved],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })

    const ok = await records.updateRecordCell(
      record.id,
      statusField.fieldId,
      'done'
    )
    expect(ok).toBe(true)
    expect(fakeApi.commitChangeSet).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            kind: 'UPDATE',
            recordId: record.id,
            expectedVersion: 1,
            fields: { [statusField.fieldId]: 'done' }
          })
        ]
      })
    )
    // Moving to another lane must refresh groupBuckets even without grid filters/groups.
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)
    expect(records.records[0]?.fields[statusField.fieldId]).toBe('done')
    expect(records.canUndo).toBe(true)

    const restored: DataRecord = {
      ...record,
      version: 3,
      fields: { ...record.fields, [statusField.fieldId]: 'todo' },
      updatedAt: '2026-01-02T00:00:01.000Z'
    }
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [restored],
      deletedRecordIds: []
    })
    fakeApi.queryRecords.mockResolvedValue({
      records: [restored],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    fakeApi.queryRecords.mockClear()

    const undone = await records.undoLastEdit()
    expect(undone).toBe(true)
    expect(fakeApi.commitChangeSet).toHaveBeenLastCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            kind: 'UPDATE',
            recordId: record.id,
            expectedVersion: 2,
            fields: { [statusField.fieldId]: 'todo' }
          })
        ]
      })
    )
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)
    expect(records.records[0]?.fields[statusField.fieldId]).toBe('todo')
  })

  it('applies saved Kanban views cleanly, tracks dirty state and saves normalized Kanban config', async () => {
    const { records } = await readyKanban()
    const savedKanban: NamedView = {
      ...view,
      viewId: 'view_kanban',
      displayName: '状态看板',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'kanban',
        kanban: {
          groupFieldId: statusField.fieldId,
          cardFieldIds: [stageField.fieldId, noteFields[0]!.fieldId]
        }
      }
    }
    fakeApi.listViews.mockResolvedValue([savedKanban])
    await records.loadViews()
    await records.applyView(savedKanban.viewId)
    expect(records.viewType).toBe('kanban')
    expect(records.kanbanConfig).toEqual({
      groupFieldId: statusField.fieldId,
      cardFieldIds: [stageField.fieldId, noteFields[0]!.fieldId],
      hideEmptyColumns: false
    })
    expect(records.isActiveViewDirty).toBe(false)

    records.setKanbanHideEmptyColumns(true)
    expect(records.isActiveViewDirty).toBe(true)
    records.toggleKanbanCardField(noteFields[1]!.fieldId)
    expect(records.isActiveViewDirty).toBe(true)

    fakeApi.saveView.mockResolvedValue({
      ...savedKanban,
      config: {
        ...savedKanban.config,
        kanban: {
          groupFieldId: statusField.fieldId,
          cardFieldIds: [stageField.fieldId, noteFields[0]!.fieldId, noteFields[1]!.fieldId],
          hideEmptyColumns: true
        }
      }
    })
    await records.saveCurrentAsView('看板副本')
    const savedConfig = fakeApi.saveView.mock.calls.at(-1)?.[0]?.config
    expect(savedConfig).toMatchObject({
      viewType: 'kanban',
      kanban: {
        groupFieldId: statusField.fieldId,
        cardFieldIds: [
          stageField.fieldId,
          noteFields[0]!.fieldId,
          noteFields[1]!.fieldId
        ],
        hideEmptyColumns: true
      }
    })
  })

  it('falls back to the first single_select field or grid with a recoverable notice', async () => {
    const { records } = await readyKanban()
    const staleKanban: NamedView = {
      ...view,
      viewId: 'view_stale',
      displayName: '旧看板',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'kanban',
        kanban: {
          groupFieldId: 'fld_deleted',
          cardFieldIds: ['fld_deleted', stageField.fieldId, noteFields[0]!.fieldId],
          hideEmptyColumns: true
        }
      }
    }
    fakeApi.listViews.mockResolvedValue([staleKanban])
    await records.loadViews()
    await records.applyView(staleKanban.viewId)
    expect(records.viewType).toBe('kanban')
    expect(records.kanbanConfig).toEqual({
      groupFieldId: statusField.fieldId,
      cardFieldIds: [stageField.fieldId, noteFields[0]!.fieldId],
      hideEmptyColumns: true
    })
    expect(records.viewNotice).toContain(statusField.displayName)

    // A table without any single_select field safely degrades to the grid.
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: {
        [table.tableId]: [titleField, { ...noteFields[0]!, ordinal: 1 }]
      }
    })
    const workspace = useWorkspaceStore()
    await workspace.reloadSchema()
    await records.loadForActiveTable(true)
    const staleWithoutSelect: NamedView = {
      ...staleKanban,
      viewId: 'view_no_select'
    }
    fakeApi.listViews.mockResolvedValue([staleWithoutSelect])
    await records.loadViews()
    await records.applyView(staleWithoutSelect.viewId)
    expect(records.viewType).toBe('grid')
    expect(records.kanbanConfig).toBeNull()
    expect(records.viewNotice).toContain('表格视图')
  })

  it('reconciles the active Kanban board after a silent schema refresh changes its fields', async () => {
    const { workspace, records } = await readyKanban()
    await records.setViewType('kanban')
    expect(records.kanbanConfig?.groupFieldId).toBe(statusField.fieldId)

    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: {
        [table.tableId]: [titleField, stageField, ...noteFields.slice(1)]
      }
    })
    await workspace.refreshActiveSchema({ silent: true })
    await nextTick()

    expect(records.viewType).toBe('kanban')
    expect(records.kanbanConfig).toEqual({
      groupFieldId: stageField.fieldId,
      cardFieldIds: [noteFields[1]!.fieldId],
      hideEmptyColumns: false
    })
    expect(records.viewNotice).toContain(stageField.displayName)
    fakeApi.queryRecords.mockClear()
    await records.loadRecords({ silent: true })
    expect(
      (fakeApi.queryRecords.mock.calls.at(-1)?.[2] as RecordQueryRequest | undefined)?.groups
    ).toEqual([{ fieldId: stageField.fieldId, direction: 'ASC' }])

    records.dismissViewNotice()
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: {
        [table.tableId]: [titleField, { ...noteFields[1]!, ordinal: 1 }]
      }
    })
    await workspace.refreshActiveSchema({ silent: true })
    await nextTick()
    expect(records.viewType).toBe('grid')
    expect(records.kanbanConfig).toBeNull()
    expect(records.viewNotice).toContain('表格视图')
  })

  it('prunes deleted card fields and reconciles stale group state through loadForActiveTable', async () => {
    const { workspace, records } = await readyKanban()
    await records.setViewType('kanban')
    records.setKanbanHideEmptyColumns(true)

    // Group field still valid: deleted card fields are pruned silently.
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: {
        [table.tableId]: kanbanFields.filter(
          (field) => field.fieldId !== noteFields[0]!.fieldId
        )
      }
    })
    await workspace.reloadSchema()
    await nextTick()
    await records.loadForActiveTable()
    expect(records.viewType).toBe('kanban')
    expect(records.kanbanConfig).toEqual({
      groupFieldId: statusField.fieldId,
      cardFieldIds: [stageField.fieldId, noteFields[1]!.fieldId],
      hideEmptyColumns: true
    })
    expect(records.viewNotice).toBeNull()

    // Force a stale live config after the schema update, then verify loadForActiveTable() repairs it.
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: {
        [table.tableId]: [titleField, stageField, ...noteFields.slice(1)]
      }
    })
    await workspace.reloadSchema()
    await nextTick()
    records.kanbanConfig = {
      groupFieldId: statusField.fieldId,
      cardFieldIds: [stageField.fieldId, noteFields[0]!.fieldId, noteFields[1]!.fieldId],
      hideEmptyColumns: true
    }
    records.dismissViewNotice()
    await records.loadForActiveTable()
    expect(records.viewType).toBe('kanban')
    expect(records.kanbanConfig).toEqual({
      groupFieldId: stageField.fieldId,
      cardFieldIds: [noteFields[1]!.fieldId],
      hideEmptyColumns: true
    })
    expect(records.viewNotice).toContain(stageField.displayName)
  })

  it('reconciles deleted sort, group and filter fields after schema deletion without sort errors', async () => {
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)

    records.setSorts([{ fieldId: statusField.fieldId, direction: 'ASC' }])
    records.setGroups([{ fieldId: statusField.fieldId, direction: 'ASC' }])
    records.setFilter({
      kind: 'predicate',
      fieldId: statusField.fieldId,
      operator: 'EQ',
      value: { type: 'STRING', value: 'todo' }
    })
    records.setColumnWidth(statusField.fieldId, 220)
    records.toggleFieldHidden(statusField.fieldId)
    records.reorderViewField(statusField.fieldId, 0)
    await records.setColumnSummary(statusField.fieldId, 'count_filled')
    await records.setViewType('kanban')
    expect(records.viewType).toBe('kanban')

    fakeApi.queryRecords.mockImplementation(
      async (_baseId: string, _tableId: string, query: RecordQueryRequest) => {
        const referencesDeletedField =
          (query.sorts ?? []).some((spec) => spec.fieldId === statusField.fieldId) ||
          (query.groups ?? []).some((spec) => spec.fieldId === statusField.fieldId)
        if (referencesDeletedField) {
          throw new JimoError(
            'INVALID_QUERY',
            `Unknown sort field: ${statusField.fieldId}`
          )
        }
        return {
          records: [record],
          totalCount: 1,
          limit: 100,
          offset: 0,
          hasMore: false,
          groupBuckets: []
        }
      }
    )
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: [titleField] }
    })
    fakeApi.deleteField.mockResolvedValue(undefined)

    await workspace.deleteField(table.tableId, statusField.fieldId)
    await nextTick()
    await records.loadForActiveTable()

    expect(workspace.error).toBeNull()
    expect(records.error).toBeNull()
    expect(records.viewType).toBe('grid')
    expect(records.kanbanConfig).toBeNull()
    expect(records.sorts).toEqual([])
    expect(records.groups).toEqual([])
    expect(records.filter).toEqual({ kind: 'matchAll' })
    expect(records.hiddenFieldIds).toEqual([])
    expect(records.fieldOrder).toEqual([titleField.fieldId])
    expect(records.columnSummaries).toEqual({})
    expect(records.columnWidths).toEqual({})
    expect(records.viewNotice).toContain(statusField.fieldId)
    expect(records.viewNotice).toContain('表格视图')

    const lastQuery = fakeApi.queryRecords.mock.calls.at(-1)?.[2] as
      | RecordQueryRequest
      | undefined
    expect(lastQuery?.sorts ?? []).toEqual([])
    expect(lastQuery?.groups ?? []).toEqual([])
    expect(lastQuery?.filter).toEqual({ kind: 'matchAll' })
  })
})

describe('records store transient notice reset', () => {
  it('clears the shared transient notice when switching tables', async () => {
    const tableB: CatalogTable = {
      ...table,
      tableId: 'tbl_notice_b',
      displayName: '通知 B'
    }
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      tables: [table, tableB],
      fieldsByTableId: {
        ...schema.fieldsByTableId,
        [tableB.tableId]: [{ ...titleField, tableId: tableB.tableId }]
      }
    })
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)

    records.showNotice('表 A 保存提示')
    expect(records.transientNotice).toBe('表 A 保存提示')
    const seqBefore = records.transientNoticeSeq

    workspace.selectTable(tableB.tableId)
    await records.loadForActiveTable()

    expect(workspace.activeTableId).toBe(tableB.tableId)
    expect(records.transientNotice).toBeNull()
    expect(records.transientNoticeSeq).toBe(seqBefore)
  })
})

describe('records store Calendar view', () => {
  const dueField: CatalogField = {
    ...titleField,
    fieldId: 'fld_due',
    displayName: '截止日期',
    fieldType: 'date',
    ordinal: 2,
    definition: { type: 'date', config: {}, nullable: true, defaultValue: null }
  }
  const meetingField: CatalogField = {
    ...titleField,
    fieldId: 'fld_meeting',
    displayName: '会议时间',
    fieldType: 'datetime',
    ordinal: 3,
    definition: { type: 'datetime', config: {}, nullable: true, defaultValue: null }
  }
  const calendarFields = [titleField, statusField, dueField, meetingField]

  async function readyCalendar() {
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: calendarFields }
    })
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    return { workspace, records }
  }

  function lastQuery(): RecordQueryRequest | undefined {
    return fakeApi.queryRecords.mock.calls.at(-1)?.[2] as RecordQueryRequest | undefined
  }

  function nearLimitFilter(): QueryFilterNode {
    return {
      kind: 'and',
      children: Array.from({ length: 48 }, (_, index) => ({
        kind: 'predicate' as const,
        fieldId: titleField.fieldId,
        operator: 'EQ' as const,
        value: { type: 'STRING' as const, value: `value-${index}` }
      }))
    }
  }

  it('switches to Calendar with a default date field and isolated window query without mutating grid state', async () => {
    const { records } = await readyCalendar()
    records.setFilter({
      kind: 'predicate',
      fieldId: statusField.fieldId,
      operator: 'EQ',
      value: { type: 'STRING', value: 'todo' }
    })
    records.setGroups([{ fieldId: statusField.fieldId, direction: 'ASC' }])
    records.setSorts([{ fieldId: titleField.fieldId, direction: 'DESC' }])
    records.limit = 50
    records.offset = 50
    records.toggleRecordSelection(record.id)

    await records.setViewType('calendar')
    expect(records.viewType).toBe('calendar')
    expect(records.calendarConfig).toEqual({ dateFieldId: dueField.fieldId })
    expect(records.selectedRecordIds).toEqual([])
    expect(records.groups).toEqual([{ fieldId: statusField.fieldId, direction: 'ASC' }])
    expect(records.filter).toEqual({
      kind: 'predicate',
      fieldId: statusField.fieldId,
      operator: 'EQ',
      value: { type: 'STRING', value: 'todo' }
    })

    fakeApi.queryRecords.mockClear()
    await records.setCalendarMonth(2026, 0)
    const request = lastQuery()
    expect(request).toMatchObject({
      limit: QUERY_DSL_LIMITS.maxPageSize,
      offset: 0,
      sorts: [{ fieldId: titleField.fieldId, direction: 'DESC' }],
      filter: {
        kind: 'and',
        children: [
          {
            kind: 'predicate',
            fieldId: statusField.fieldId,
            operator: 'EQ',
            value: { type: 'STRING', value: 'todo' }
          },
          {
            kind: 'predicate',
            fieldId: dueField.fieldId,
            operator: 'GTE',
            value: { type: 'DATE', value: '2025-12-29' }
          },
          {
            kind: 'predicate',
            fieldId: dueField.fieldId,
            operator: 'LTE',
            value: { type: 'DATE', value: '2026-02-08' }
          }
        ]
      }
    })
    expect(request).not.toHaveProperty('groups')
    expect(request).not.toHaveProperty('summaries')
    // The paginated grid state is never overwritten by the calendar window response.
    expect(records.limit).toBe(50)
    expect(records.offset).toBe(50)

    await records.setCalendarWeekStartsOn(0)
    fakeApi.queryRecords.mockClear()
    await records.loadRecords()
    expect(lastQuery()?.filter).toMatchObject({
      kind: 'and',
      children: [
        expect.anything(),
        {
          kind: 'predicate',
          operator: 'GTE',
          value: { type: 'DATE', value: '2025-12-28' }
        },
        {
          kind: 'predicate',
          operator: 'LTE',
          value: { type: 'DATE', value: '2026-02-07' }
        }
      ]
    })

    fakeApi.queryRecords.mockClear()
    await records.setCalendarDateField(meetingField.fieldId)
    expect(records.calendarConfig?.dateFieldId).toBe(meetingField.fieldId)
    expect(lastQuery()?.filter).toMatchObject({
      kind: 'and',
      children: [
        expect.anything(),
        {
          kind: 'predicate',
          fieldId: meetingField.fieldId,
          operator: 'GTE',
          value: { type: 'DATETIME', value: '2025-12-27T00:00:00.000Z' }
        },
        {
          kind: 'predicate',
          fieldId: meetingField.fieldId,
          operator: 'LTE',
          value: { type: 'DATETIME', value: '2026-02-08T23:59:59.999Z' }
        }
      ]
    })

    // Switching back to the grid restores the original filter, sorts, grouping and pagination.
    fakeApi.queryRecords.mockClear()
    await records.setViewType('grid')
    expect(records.viewType).toBe('grid')
    expect(lastQuery()).toMatchObject({
      limit: 50,
      offset: 50,
      groups: [{ fieldId: statusField.fieldId, direction: 'ASC' }],
      sorts: [{ fieldId: titleField.fieldId, direction: 'DESC' }],
      filter: {
        kind: 'predicate',
        fieldId: statusField.fieldId,
        operator: 'EQ'
      }
    })
  })

  it('reloads the 42-day window when weekStartsOn changes in February 2026', async () => {
    const { records } = await readyCalendar()
    await records.setViewType('calendar')
    await records.setCalendarMonth(2026, 1)

    fakeApi.queryRecords.mockClear()
    await records.setCalendarWeekStartsOn(0)
    expect(records.calendarConfig?.weekStartsOn).toBe(0)
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)
    expect(lastQuery()?.filter).toEqual({
      kind: 'and',
      children: [
        {
          kind: 'predicate',
          fieldId: dueField.fieldId,
          operator: 'GTE',
          value: { type: 'DATE', value: '2026-02-01' }
        },
        {
          kind: 'predicate',
          fieldId: dueField.fieldId,
          operator: 'LTE',
          value: { type: 'DATE', value: '2026-03-14' }
        }
      ]
    })

    fakeApi.queryRecords.mockClear()
    await records.setCalendarWeekStartsOn(1)
    expect(records.calendarConfig?.weekStartsOn).toBe(1)
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)
    expect(lastQuery()?.filter).toEqual({
      kind: 'and',
      children: [
        {
          kind: 'predicate',
          fieldId: dueField.fieldId,
          operator: 'GTE',
          value: { type: 'DATE', value: '2026-01-26' }
        },
        {
          kind: 'predicate',
          fieldId: dueField.fieldId,
          operator: 'LTE',
          value: { type: 'DATE', value: '2026-03-08' }
        }
      ]
    })

    fakeApi.queryRecords.mockClear()
    await records.setCalendarWeekStartsOn(1)
    expect(fakeApi.queryRecords).not.toHaveBeenCalled()
  })

  it('exposes Calendar settings and month navigation actions with validation', async () => {
    const { records } = await readyCalendar()
    await records.setViewType('calendar')
    await records.setCalendarMonth(2026, 0)
    expect(records.calendarYear).toBe(2026)
    expect(records.calendarMonth).toBe(0)

    fakeApi.queryRecords.mockClear()
    await records.shiftCalendarMonth(1)
    expect(records.calendarYear).toBe(2026)
    expect(records.calendarMonth).toBe(1)
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)

    await records.shiftCalendarMonth(-3)
    expect(records.calendarYear).toBe(2025)
    expect(records.calendarMonth).toBe(10)

    await records.goToCalendarToday()
    const today = new Date()
    expect(records.calendarYear).toBe(today.getFullYear())
    expect(records.calendarMonth).toBe(today.getMonth())

    records.setCalendarColorField(statusField.fieldId)
    expect(records.calendarConfig).toEqual({
      dateFieldId: dueField.fieldId,
      colorFieldId: statusField.fieldId
    })
    records.setCalendarColorField(titleField.fieldId)
    expect(records.calendarConfig?.colorFieldId).toBe(statusField.fieldId)
    records.setCalendarColorField(null)
    expect(records.calendarConfig).toEqual({ dateFieldId: dueField.fieldId })

    records.setCalendarWeekStartsOn(0)
    expect(records.calendarConfig?.weekStartsOn).toBe(0)
    records.setCalendarWeekStartsOn(1)
    expect(records.calendarConfig?.weekStartsOn).toBe(1)

    fakeApi.queryRecords.mockClear()
    await records.setCalendarDateField(titleField.fieldId)
    expect(records.calendarConfig?.dateFieldId).toBe(dueField.fieldId)
    expect(fakeApi.queryRecords).not.toHaveBeenCalled()
  })

  it('stays in Calendar with guidance when the table has no date fields', async () => {
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: [titleField, statusField] }
    })
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    await records.setViewType('calendar')

    expect(records.viewType).toBe('calendar')
    expect(records.calendarConfig).toBeNull()
    expect(lastQuery()).toMatchObject({
      filter: { kind: 'matchAll' },
      limit: QUERY_DSL_LIMITS.maxPageSize,
      offset: 0
    })
    expect(lastQuery()).not.toHaveProperty('groups')
    expect(lastQuery()).not.toHaveProperty('summaries')
  })

  it('applies saved Calendar views cleanly and tracks real calendar setting dirtiness', async () => {
    const { records } = await readyCalendar()
    const savedCalendar: NamedView = {
      ...view,
      viewId: 'view_calendar',
      displayName: '月历',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'calendar',
        calendar: {
          dateFieldId: dueField.fieldId,
          colorFieldId: statusField.fieldId,
          weekStartsOn: 1
        }
      }
    }
    fakeApi.listViews.mockResolvedValue([savedCalendar])
    await records.loadViews()
    await records.applyView(savedCalendar.viewId)
    expect(records.viewType).toBe('calendar')
    expect(records.calendarConfig).toEqual({
      dateFieldId: dueField.fieldId,
      colorFieldId: statusField.fieldId
    })
    expect(records.isActiveViewDirty).toBe(false)

    // Browsing months never dirties the named view.
    await records.setCalendarMonth(2026, 5)
    expect(records.isActiveViewDirty).toBe(false)

    records.setCalendarWeekStartsOn(0)
    expect(records.isActiveViewDirty).toBe(true)

    fakeApi.saveView.mockResolvedValue({
      ...savedCalendar,
      config: {
        ...savedCalendar.config,
        calendar: {
          dateFieldId: dueField.fieldId,
          colorFieldId: statusField.fieldId,
          weekStartsOn: 0
        }
      }
    })
    await records.saveCurrentAsView('月历副本')
    expect(fakeApi.saveView.mock.calls.at(-1)?.[0]?.config).toMatchObject({
      viewType: 'calendar',
      calendar: {
        dateFieldId: dueField.fieldId,
        colorFieldId: statusField.fieldId,
        weekStartsOn: 0
      }
    })
  })

  it('falls back to the next date field or grid and reconciles silent schema refreshes', async () => {
    const { workspace, records } = await readyCalendar()
    await records.setViewType('calendar')
    expect(records.calendarConfig?.dateFieldId).toBe(dueField.fieldId)

    // Deleting the active date field immediately falls back to the next date/datetime field.
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: [titleField, statusField, meetingField] }
    })
    await workspace.refreshActiveSchema({ silent: true })
    await nextTick()
    expect(records.viewType).toBe('calendar')
    expect(records.calendarConfig?.dateFieldId).toBe(meetingField.fieldId)
    expect(records.viewNotice).toContain(meetingField.displayName)

    // Deleting the color field silently drops color without blocking the calendar.
    records.setCalendarColorField(statusField.fieldId)
    records.dismissViewNotice()
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: [meetingField] }
    })
    await workspace.refreshActiveSchema({ silent: true })
    await nextTick()
    expect(records.viewType).toBe('calendar')
    expect(records.calendarConfig).toEqual({ dateFieldId: meetingField.fieldId })
    expect(records.viewNotice).toBeNull()

    // With no date/datetime fields left, the calendar safely downgrades to the grid.
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: [titleField, statusField] }
    })
    await workspace.refreshActiveSchema({ silent: true })
    await nextTick()
    expect(records.viewType).toBe('grid')
    expect(records.calendarConfig).toBeNull()
    expect(records.viewNotice).toContain('表格视图')
  })

  it('applies stale saved Calendar views with notices and drops invalid color silently', async () => {
    const { records } = await readyCalendar()
    const staleCalendar: NamedView = {
      ...view,
      viewId: 'view_stale_calendar',
      displayName: '旧日历',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'calendar',
        calendar: {
          dateFieldId: 'fld_deleted',
          colorFieldId: 'fld_deleted_color',
          weekStartsOn: 0
        }
      }
    }
    fakeApi.listViews.mockResolvedValue([staleCalendar])
    await records.loadViews()
    await records.applyView(staleCalendar.viewId)
    expect(records.viewType).toBe('calendar')
    expect(records.calendarConfig).toEqual({
      dateFieldId: dueField.fieldId,
      weekStartsOn: 0
    })
    expect(records.viewNotice).toContain(dueField.displayName)
  })

  it('silently reloads calendar records when date or color fields change and after undo', async () => {
    const { records } = await readyCalendar()
    await records.setViewType('calendar')
    records.setCalendarColorField(statusField.fieldId)
    const calendarList: DataRecord = {
      ...record,
      fields: {
        ...record.fields,
        [dueField.fieldId]: '2026-01-15',
        [statusField.fieldId]: 'todo'
      }
    }
    fakeApi.queryRecords.mockResolvedValue({
      records: [calendarList],
      totalCount: 1,
      limit: 500,
      offset: 0,
      hasMore: false
    })
    await records.loadRecords()

    // Editing an unrelated title does not reload the calendar window.
    fakeApi.queryRecords.mockClear()
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [
        {
          ...calendarList,
          version: 2,
          fields: { ...calendarList.fields, fld_title: '改标题' }
        }
      ],
      deletedRecordIds: []
    })
    await records.updateRecordCell('rec_1', titleField.fieldId, '改标题')
    expect(fakeApi.queryRecords).not.toHaveBeenCalled()

    // Moving the event date reloads the window silently.
    fakeApi.queryRecords.mockClear()
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [
        {
          ...calendarList,
          version: 3,
          fields: { ...calendarList.fields, [dueField.fieldId]: '2026-01-20' }
        }
      ],
      deletedRecordIds: []
    })
    await records.updateRecordCell('rec_1', dueField.fieldId, '2026-01-20')
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)

    // Undoing the date edit reloads again so the event returns to its original day.
    fakeApi.queryRecords.mockClear()
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [
        {
          ...calendarList,
          version: 4,
          fields: { ...calendarList.fields, [dueField.fieldId]: '2026-01-15' }
        }
      ],
      deletedRecordIds: []
    })
    await records.undoLastEdit()
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)

    // Editing the color field and batch editing the date field also refresh silently.
    fakeApi.queryRecords.mockClear()
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [
        {
          ...calendarList,
          version: 5,
          fields: { ...calendarList.fields, [statusField.fieldId]: 'done' }
        }
      ],
      deletedRecordIds: []
    })
    await records.updateRecordCell('rec_1', statusField.fieldId, 'done')
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)

    records.toggleRecordSelection('rec_1')
    fakeApi.queryRecords.mockClear()
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [
        {
          ...calendarList,
          version: 6,
          fields: { ...calendarList.fields, [dueField.fieldId]: '2026-01-21' }
        }
      ],
      deletedRecordIds: []
    })
    await records.batchUpdateSelectedField(dueField.fieldId, {
      mode: 'set',
      value: '2026-01-21'
    })
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)
  })

  it('blocks an incomplete calendar when a near-limit filter cannot append the window and more than 500 records match', async () => {
    const { records } = await readyCalendar()
    await records.setViewType('calendar')
    await records.setCalendarMonth(2026, 1)
    const filter = nearLimitFilter()
    records.setFilter(filter)
    const earlierRecord: DataRecord = {
      ...record,
      id: 'rec_earlier',
      fields: {
        fld_title: '更早记录',
        [dueField.fieldId]: '2025-01-01'
      }
    }
    fakeApi.queryRecords.mockClear()
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [earlierRecord],
      totalCount: 501,
      limit: 500,
      offset: 0,
      hasMore: true
    })

    await records.loadRecords()

    expect(records.records).toEqual([])
    expect(records.calendarWindowTruncated).toBe(false)
    expect(records.calendarWindowBlockedReason).toBe(
      '当前筛选条件过于复杂，无法在日历视图中按月精准筛选（匹配记录超过 500 条）；请精简筛选条件或切换回表格视图。'
    )
    const query = lastQuery()
    expect(query?.limit).toBe(QUERY_DSL_LIMITS.maxPageSize)
    expect(query?.offset).toBe(0)
    expect(query?.filter).toEqual(filter)
    if (query?.filter?.kind === 'and') {
      expect(query.filter.children).toHaveLength(48)
      expect(
        query.filter.children.some(
          (child) => child.kind === 'predicate' && child.fieldId === dueField.fieldId
        )
      ).toBe(false)
    }

    // Changing the filter clears the blocked state immediately while the new query loads.
    records.setFilter({ kind: 'matchAll' })
    expect(records.calendarWindowBlockedReason).toBeNull()
    expect(records.calendarWindowTruncated).toBe(false)
  })

  it('renders calendar records normally when the window is not applied but all matches fit in one page', async () => {
    const { records } = await readyCalendar()
    await records.setViewType('calendar')
    await records.setCalendarMonth(2026, 1)
    records.setFilter(nearLimitFilter())
    const inMonthRecord: DataRecord = {
      ...record,
      id: 'rec_in_month',
      fields: {
        fld_title: '本月日程',
        [dueField.fieldId]: '2026-02-10'
      }
    }
    const outOfMonthRecord: DataRecord = {
      ...record,
      id: 'rec_out_of_month',
      fields: {
        fld_title: '窗口外日程',
        [dueField.fieldId]: '2025-01-01'
      }
    }
    fakeApi.queryRecords.mockClear()
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [inMonthRecord, outOfMonthRecord],
      totalCount: 2,
      limit: 500,
      offset: 0,
      hasMore: false
    })

    await records.loadRecords()

    expect(records.records.map((candidate) => candidate.id)).toEqual([
      'rec_in_month',
      'rec_out_of_month'
    ])
    expect(records.calendarWindowTruncated).toBe(false)
    expect(records.calendarWindowBlockedReason).toBeNull()
    expect(lastQuery()?.filter).toEqual(nearLimitFilter())
  })

  it('marks the calendar window truncated only when the applied month window exceeds the page limit', async () => {
    const { records } = await readyCalendar()
    await records.setViewType('calendar')
    await records.setCalendarMonth(2026, 1)
    fakeApi.queryRecords.mockClear()
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [record],
      totalCount: 501,
      limit: 500,
      offset: 0,
      hasMore: true
    })

    await records.loadRecords()

    expect(records.calendarWindowTruncated).toBe(true)
    expect(records.calendarWindowBlockedReason).toBeNull()
    const queryFilter = lastQuery()?.filter
    expect(queryFilter?.kind).toBe('and')
    if (queryFilter?.kind === 'and') {
      expect(
        queryFilter.children.some(
          (child) => child.kind === 'predicate' && child.fieldId === dueField.fieldId
        )
      ).toBe(true)
    }
  })
})

describe('records store Gallery view', () => {
  const coverField: CatalogField = {
    ...titleField,
    fieldId: 'fld_cover',
    displayName: '封面',
    fieldType: 'attachment',
    ordinal: 2,
    definition: { type: 'attachment', config: {}, nullable: true, defaultValue: null }
  }
  const secondCoverField: CatalogField = {
    ...coverField,
    fieldId: 'fld_cover_2',
    displayName: '附图',
    ordinal: 3
  }
  const noteFields: CatalogField[] = Array.from({ length: 10 }, (_, index) => ({
    ...titleField,
    fieldId: `fld_gallery_note_${index}`,
    displayName: `说明 ${index}`,
    ordinal: 4 + index
  }))
  const galleryFields = [
    titleField,
    statusField,
    coverField,
    secondCoverField,
    ...noteFields
  ]

  async function readyGallery() {
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: galleryFields }
    })
    const workspace = useWorkspaceStore()
    await workspace.loadBases()
    const records = useRecordsStore()
    await records.loadForActiveTable(true)
    return { workspace, records }
  }

  function lastQuery(): RecordQueryRequest | undefined {
    return fakeApi.queryRecords.mock.calls.at(-1)?.[2] as RecordQueryRequest | undefined
  }

  it('initializes Gallery with the first attachment cover and keeps standard paginated queries', async () => {
    const { records } = await readyGallery()
    records.setFilter({
      kind: 'predicate',
      fieldId: statusField.fieldId,
      operator: 'EQ',
      value: { type: 'STRING', value: 'todo' }
    })
    records.setSorts([{ fieldId: titleField.fieldId, direction: 'DESC' }])
    records.setGroups([{ fieldId: statusField.fieldId, direction: 'ASC' }])
    records.setSearchKeyword('alpha')
    await records.setColumnSummary(titleField.fieldId, 'count_filled')
    records.limit = 50
    records.offset = 50
    records.toggleRecordSelection(record.id)
    fakeApi.queryRecords.mockClear()
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [record],
      totalCount: 120,
      limit: 50,
      offset: 50,
      hasMore: true
    })

    await records.setViewType('gallery')

    expect(records.viewType).toBe('gallery')
    expect(records.galleryConfig).toEqual({ coverFieldId: coverField.fieldId })
    expect(records.selectedRecordIds).toEqual([])
    // Grid-only state is untouched by the Gallery request.
    expect(records.groups).toEqual([{ fieldId: statusField.fieldId, direction: 'ASC' }])
    expect(records.columnSummaries).toEqual({ [titleField.fieldId]: 'count_filled' })
    const request = lastQuery()
    expect(request).toMatchObject({
      filter: {
        kind: 'predicate',
        fieldId: statusField.fieldId,
        operator: 'EQ'
      },
      searchKeyword: 'alpha',
      sorts: [{ fieldId: titleField.fieldId, direction: 'DESC' }],
      limit: 50,
      offset: 50
    })
    expect(request).not.toHaveProperty('groups')
    expect(request).not.toHaveProperty('summaries')
    expect(records.limit).toBe(50)
    expect(records.offset).toBe(50)
    expect(records.totalCount).toBe(120)
  })

  it('exposes Gallery config setters with validation, dedupe and the 8-field cap', async () => {
    const { records } = await readyGallery()
    await records.setViewType('gallery')

    records.setGalleryCoverField(titleField.fieldId)
    records.setGalleryCoverField('fld_missing')
    expect(records.galleryConfig?.coverFieldId).toBe(coverField.fieldId)

    records.setGalleryCoverFit('contain')
    expect(records.galleryConfig?.coverFit).toBe('contain')
    records.setGalleryCoverFit('cover')
    expect(records.galleryConfig?.coverFit).toBe('cover')

    records.setGalleryCardSize('compact')
    expect(records.galleryConfig?.cardSize).toBe('compact')
    records.setGalleryCardSize('large')
    expect(records.galleryConfig?.cardSize).toBe('large')

    records.setGalleryCardFields([
      secondCoverField.fieldId,
      noteFields[0]!.fieldId,
      'fld_missing',
      noteFields[0]!.fieldId,
      ...noteFields.map((field) => field.fieldId)
    ])
    expect(records.galleryConfig?.cardFieldIds).toEqual(
      [
        secondCoverField.fieldId,
        ...noteFields.slice(0, 7).map((field) => field.fieldId)
      ]
    )

    // Switching the cover field removes it from card summary fields.
    records.setGalleryCoverField(null)
    records.setGalleryCardFields([
      secondCoverField.fieldId,
      noteFields[0]!.fieldId,
      noteFields[1]!.fieldId
    ])
    records.setGalleryCoverField(secondCoverField.fieldId)
    expect(records.galleryConfig).toEqual({
      coverFieldId: secondCoverField.fieldId,
      coverFit: 'cover',
      cardSize: 'large',
      cardFieldIds: [noteFields[0]!.fieldId, noteFields[1]!.fieldId]
    })

    records.setGalleryCoverField(null)
    expect(records.galleryConfig).toEqual({
      coverFit: 'cover',
      cardSize: 'large',
      cardFieldIds: [noteFields[0]!.fieldId, noteFields[1]!.fieldId]
    })

    records.setGalleryCardFields([])
    expect(records.galleryConfig).toEqual({
      coverFit: 'cover',
      cardSize: 'large',
      cardFieldIds: []
    })
    expect(Object.hasOwn(records.galleryConfig ?? {}, 'cardFieldIds')).toBe(true)
    records.setGalleryCoverField(secondCoverField.fieldId)
    expect(records.galleryConfig?.cardFieldIds).toEqual([])
    expect(fakeApi.queryRecords).not.toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({ viewId: expect.anything() })
    )
  })

  it('preserves an explicit 无封面 choice across view switches and saved gallery views', async () => {
    const { records } = await readyGallery()
    await records.setViewType('gallery')
    expect(records.galleryConfig?.coverFieldId).toBe(coverField.fieldId)

    records.setGalleryCoverField(null)
    expect(records.galleryConfig).toEqual({})
    await records.setViewType('grid')
    await records.setViewType('gallery')
    expect(records.galleryConfig).toEqual({})

    const savedNoCoverView: NamedView = {
      ...view,
      viewId: 'view_gallery_no_cover',
      displayName: '无封面画廊',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'gallery',
        gallery: {}
      }
    }
    fakeApi.listViews.mockResolvedValue([savedNoCoverView])
    await records.loadViews()
    await records.applyView(savedNoCoverView.viewId)
    expect(records.viewType).toBe('gallery')
    expect(records.galleryConfig).toEqual({})
    expect(records.isActiveViewDirty).toBe(false)

    const savedOmittedView: NamedView = {
      ...savedNoCoverView,
      viewId: 'view_gallery_omitted',
      displayName: '省略配置画廊',
      config: {
        ...savedNoCoverView.config,
        gallery: undefined
      }
    }
    fakeApi.listViews.mockResolvedValue([savedOmittedView])
    await records.loadViews()
    await records.applyView(savedOmittedView.viewId)
    expect(records.galleryConfig).toEqual({})
    expect(records.isActiveViewDirty).toBe(false)

    await records.setViewType('grid')
    await records.setViewType('gallery')
    expect(records.galleryConfig).toEqual({})
  })

  it('saves minimal gallery config including 无封面 preferences', async () => {
    const { records } = await readyGallery()
    await records.setViewType('gallery')
    records.setGalleryCoverField(null)
    records.setGalleryCardSize('large')
    records.setGalleryCoverFit('contain')
    fakeApi.saveView.mockImplementation(async (input) => ({
      viewId: 'view_saved',
      baseId: input.baseId,
      tableId: input.tableId,
      displayName: input.displayName,
      displayOrder: 0,
      isDefault: input.isDefault === true,
      config: input.config,
      createdAt: now,
      updatedAt: now
    }))
    fakeApi.listViews.mockResolvedValue([])

    await records.saveCurrentAsView('无封面画廊')

    const savedInput = fakeApi.saveView.mock.calls.at(-1)?.[0] as {
      config: Record<string, unknown>
    }
    expect(savedInput.config.viewType).toBe('gallery')
    expect(savedInput.config.gallery).toEqual({
      coverFit: 'contain',
      cardSize: 'large'
    })
  })

  it('prunes deleted gallery cover and card fields live while keeping Gallery mode', async () => {
    const { workspace, records } = await readyGallery()
    await records.setViewType('gallery')
    records.setGalleryCardFields([
      secondCoverField.fieldId,
      noteFields[0]!.fieldId,
      noteFields[1]!.fieldId
    ])

    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: {
        [table.tableId]: [titleField, statusField, secondCoverField, noteFields[1]!]
      }
    })
    await workspace.refreshActiveSchema({ silent: true })
    await nextTick()

    expect(records.viewType).toBe('gallery')
    expect(records.galleryConfig).toEqual({
      cardFieldIds: [secondCoverField.fieldId, noteFields[1]!.fieldId]
    })
    expect(records.viewNotice).toContain('无封面')

    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: [titleField, statusField] }
    })
    await workspace.refreshActiveSchema({ silent: true })
    await nextTick()
    expect(records.galleryConfig).toEqual({ cardFieldIds: [] })
  })

  it('persists explicit empty cardFieldIds through save and reload without title-only snap-back', async () => {
    const { records } = await readyGallery()
    await records.setViewType('gallery')
    records.setGalleryCardFields([])
    expect(records.galleryConfig).toEqual({
      coverFieldId: coverField.fieldId,
      cardFieldIds: []
    })

    fakeApi.listViews.mockResolvedValue([])
    fakeApi.saveView.mockImplementation(async (input) => ({
      viewId: 'view_title_only',
      baseId: input.baseId,
      tableId: input.tableId,
      displayName: input.displayName,
      displayOrder: 0,
      isDefault: input.isDefault === true,
      config: input.config,
      createdAt: now,
      updatedAt: now
    }))
    await records.saveCurrentAsView('标题-only 画廊', true)
    const savedInput = fakeApi.saveView.mock.calls.at(-1)?.[0] as {
      config: NamedView['config']
    }
    expect(savedInput.config.gallery).toEqual({
      coverFieldId: coverField.fieldId,
      cardFieldIds: []
    })

    const savedTitleOnlyView: NamedView = {
      viewId: 'view_title_only',
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '标题-only 画廊',
      displayOrder: 0,
      isDefault: true,
      config: savedInput.config,
      createdAt: now,
      updatedAt: now
    }
    fakeApi.listViews.mockResolvedValue([savedTitleOnlyView])
    await records.loadForActiveTable(true)
    expect(records.viewType).toBe('gallery')
    expect(records.galleryConfig).toEqual({
      coverFieldId: coverField.fieldId,
      cardFieldIds: []
    })
    expect(records.isActiveViewDirty).toBe(false)
  })

  it('keeps explicit title-only cardFieldIds when schemas later delete fields', async () => {
    const { workspace, records } = await readyGallery()
    await records.setViewType('gallery')
    records.setGalleryCardFields([noteFields[0]!.fieldId])
    records.setGalleryCardFields([])
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: [titleField, statusField] }
    })
    await workspace.refreshActiveSchema({ silent: true })
    await nextTick()
    expect(records.galleryConfig?.cardFieldIds).toEqual([])
    expect(Object.hasOwn(records.galleryConfig ?? {}, 'cardFieldIds')).toBe(true)
  })

  it('notices a gallery cover field whose type changed instead of an attachment', async () => {
    const { workspace, records } = await readyGallery()
    await records.setViewType('gallery')

    const retypedCover: CatalogField = {
      ...coverField,
      fieldType: 'short_text',
      definition: {
        type: 'short_text',
        config: {},
        nullable: true,
        defaultValue: null
      }
    }
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: {
        [table.tableId]: [titleField, statusField, retypedCover, secondCoverField, ...noteFields]
      }
    })
    await workspace.refreshActiveSchema({ silent: true })
    await nextTick()

    expect(records.viewType).toBe('gallery')
    expect(records.galleryConfig).toEqual({})
    expect(records.viewNotice).toContain(coverField.displayName)
    expect(records.viewNotice).toContain('无封面')
  })

  it('applies stale saved gallery views cleanly with a recoverable notice', async () => {
    const { records } = await readyGallery()
    const staleGalleryView: NamedView = {
      ...view,
      viewId: 'view_stale_gallery',
      displayName: '旧画廊',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'gallery',
        gallery: {
          coverFieldId: 'fld_deleted_cover',
          coverFit: 'contain',
          cardSize: 'large',
          cardFieldIds: ['fld_deleted_card', noteFields[0]!.fieldId]
        }
      }
    }
    fakeApi.listViews.mockResolvedValue([staleGalleryView])
    await records.loadViews()
    await records.applyView(staleGalleryView.viewId)

    expect(records.viewType).toBe('gallery')
    expect(records.galleryConfig).toEqual({
      coverFit: 'contain',
      cardSize: 'large',
      cardFieldIds: [noteFields[0]!.fieldId]
    })
    expect(records.viewNotice).toContain('无封面')
    expect(records.isActiveViewDirty).toBe(false)
  })
})
