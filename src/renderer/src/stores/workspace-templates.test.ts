// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { BaseSchemaSnapshot, CatalogBase, CatalogTable } from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import { STARTER_TEMPLATE_SUMMARIES_FIXTURE } from '../templates/starter-template-test-fixtures'
import { useWorkspaceStore } from './workspace-store'

const now = '2026-01-01T00:00:00.000Z'

const oldBase: CatalogBase = {
  baseId: 'base_old',
  displayName: '旧 Base',
  schemaVersion: 1,
  createdAt: now,
  updatedAt: now
}
const oldTable: CatalogTable = {
  tableId: 'tbl_old',
  baseId: oldBase.baseId,
  displayName: '旧表',
  displayOrder: 0,
  schemaVersion: 1,
  deletedAt: null,
  createdAt: now,
  updatedAt: now
}
const oldSchema: BaseSchemaSnapshot = {
  base: oldBase,
  tables: [oldTable],
  fieldsByTableId: { [oldTable.tableId]: [] }
}
const createdBase: CatalogBase = {
  baseId: 'base_new',
  displayName: 'CRM 客户',
  schemaVersion: 4,
  createdAt: now,
  updatedAt: now
}
const createdTable: CatalogTable = {
  tableId: 'tbl_customers',
  baseId: createdBase.baseId,
  displayName: '客户公司',
  displayOrder: 0,
  schemaVersion: 4,
  deletedAt: null,
  createdAt: now,
  updatedAt: now
}
const secondTable: CatalogTable = {
  tableId: 'tbl_contacts',
  baseId: createdBase.baseId,
  displayName: '联系人',
  displayOrder: 1,
  schemaVersion: 4,
  deletedAt: null,
  createdAt: now,
  updatedAt: now
}
const createdSchema: BaseSchemaSnapshot = {
  base: createdBase,
  tables: [createdTable, secondTable],
  fieldsByTableId: { [createdTable.tableId]: [], [secondTable.tableId]: [] }
}

const { fakeApi } = vi.hoisted(() => ({
  fakeApi: {
    listStarterTemplates: vi.fn(),
    instantiateStarterTemplate: vi.fn(),
    createBase: vi.fn(),
    listBases: vi.fn(),
    getBaseSchema: vi.fn()
  }
}))

vi.mock('../api/runtime-transport', () => ({ runtimeApi: fakeApi }))

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  vi.clearAllMocks()
  fakeApi.listStarterTemplates.mockResolvedValue(STARTER_TEMPLATE_SUMMARIES_FIXTURE)
  fakeApi.listBases.mockResolvedValue([oldBase])
  fakeApi.getBaseSchema.mockImplementation(async (baseId: string) =>
    baseId === createdBase.baseId ? createdSchema : oldSchema
  )
})

describe('workspace store starter template instantiation', () => {
  it('reloads bases, selects the new Base and primary table, returns to records and closes Settings', async () => {
    const workspace = useWorkspaceStore()
    workspace.bases = [oldBase]
    workspace.activeBaseId = oldBase.baseId
    workspace.activeTableId = oldTable.tableId
    workspace.schema = oldSchema
    workspace.activeModule = 'templates'
    workspace.openSettings('general')

    const result = {
      base: createdBase,
      tables: [createdTable, secondTable],
      primaryTableId: createdTable.tableId,
      createdRecordCount: 23
    }
    fakeApi.instantiateStarterTemplate.mockResolvedValue(result)
    fakeApi.listBases.mockResolvedValue([oldBase, createdBase])

    const input = {
      templateId: 'crm-pipeline',
      displayName: 'CRM 客户',
      includeSampleRecords: true
    }
    const returned = await workspace.instantiateStarterTemplate(input)

    expect(fakeApi.instantiateStarterTemplate).toHaveBeenCalledWith(input)
    expect(returned).toEqual(result)
    expect(workspace.bases.map((entry) => entry.baseId)).toEqual([
      oldBase.baseId,
      createdBase.baseId
    ])
    expect(workspace.activeBaseId).toBe(createdBase.baseId)
    expect(workspace.activeTableId).toBe(createdTable.tableId)
    expect(workspace.schema?.base.baseId).toBe(createdBase.baseId)
    expect(workspace.activeModule).toBe('records')
    expect(workspace.settingsOpen).toBe(false)
    expect(workspace.loading).toBe(false)
    expect(workspace.error).toBeNull()
  })

  it('surfaces backend failures without switching away from the current workspace', async () => {
    const workspace = useWorkspaceStore()
    workspace.bases = [oldBase]
    workspace.activeBaseId = oldBase.baseId
    workspace.activeTableId = oldTable.tableId
    workspace.schema = oldSchema
    workspace.openSettings('general')
    fakeApi.instantiateStarterTemplate.mockRejectedValue(
      new JimoError('NOT_FOUND', 'Starter template not found: missing')
    )

    const returned = await workspace.instantiateStarterTemplate({
      templateId: 'missing',
      displayName: '不存在'
    })

    expect(returned).toBeNull()
    expect(workspace.activeBaseId).toBe(oldBase.baseId)
    expect(workspace.activeTableId).toBe(oldTable.tableId)
    expect(workspace.settingsOpen).toBe(true)
    expect(workspace.error).not.toBeNull()
    expect(workspace.loading).toBe(false)
  })

  it('returns the committed Base when the post-create listBases refresh fails', async () => {
    const workspace = useWorkspaceStore()
    workspace.bases = [oldBase]
    workspace.activeBaseId = oldBase.baseId
    workspace.activeTableId = oldTable.tableId
    workspace.schema = oldSchema
    workspace.openSettings('general')

    const result = {
      base: createdBase,
      tables: [createdTable, secondTable],
      primaryTableId: createdTable.tableId,
      createdRecordCount: 23
    }
    fakeApi.instantiateStarterTemplate.mockResolvedValue(result)
    fakeApi.listBases.mockRejectedValue(new Error('刷新 Base 列表失败'))

    const returned = await workspace.instantiateStarterTemplate({
      templateId: 'crm-pipeline',
      displayName: 'CRM 客户',
      includeSampleRecords: true
    })

    expect(returned).toEqual(result)
    expect(workspace.bases.map((entry) => entry.baseId)).toEqual([
      oldBase.baseId,
      createdBase.baseId
    ])
    expect(workspace.activeBaseId).toBe(createdBase.baseId)
    expect(workspace.activeTableId).toBe(createdTable.tableId)
    expect(workspace.activeModule).toBe('records')
    expect(workspace.settingsOpen).toBe(false)
    expect(workspace.error).not.toBeNull()
    expect(workspace.loading).toBe(false)
  })

  it('keeps a committed blank Base even when loading its schema fails', async () => {
    const workspace = useWorkspaceStore()
    workspace.bases = [oldBase]
    workspace.activeBaseId = oldBase.baseId
    workspace.activeTableId = oldTable.tableId
    workspace.schema = oldSchema
    fakeApi.createBase.mockResolvedValue(createdBase)
    fakeApi.getBaseSchema.mockRejectedValue(new Error('schema failed'))

    const base = await workspace.createBase('CRM 客户')

    expect(base).toEqual(createdBase)
    expect(workspace.bases.map((entry) => entry.baseId)).toEqual([
      oldBase.baseId,
      createdBase.baseId
    ])
    expect(workspace.activeBaseId).toBe(createdBase.baseId)
    expect(workspace.error).not.toBeNull()
    expect(workspace.loading).toBe(false)
  })

  it('leaves activeTableId null when a committed template Base schema load fails', async () => {
    const workspace = useWorkspaceStore()
    workspace.bases = [oldBase]
    workspace.activeBaseId = oldBase.baseId
    workspace.activeTableId = oldTable.tableId
    workspace.schema = oldSchema

    const result = {
      base: createdBase,
      tables: [createdTable, secondTable],
      primaryTableId: createdTable.tableId,
      createdRecordCount: 23
    }
    fakeApi.instantiateStarterTemplate.mockResolvedValue(result)
    fakeApi.listBases.mockResolvedValue([oldBase, createdBase])
    fakeApi.getBaseSchema.mockImplementation(async (baseId: string) => {
      if (baseId === createdBase.baseId) {
        throw new Error('schema load failed')
      }
      return oldSchema
    })

    const returned = await workspace.instantiateStarterTemplate({
      templateId: 'crm-pipeline',
      displayName: 'CRM 客户',
      includeSampleRecords: true
    })

    expect(returned).toEqual(result)
    expect(workspace.bases.map((entry) => entry.baseId)).toEqual([
      oldBase.baseId,
      createdBase.baseId
    ])
    expect(workspace.activeBaseId).toBe(createdBase.baseId)
    expect(workspace.activeTableId).toBeNull()
    expect(workspace.schema).toBeNull()
    expect(workspace.error).not.toBeNull()
    expect(workspace.loading).toBe(false)
  })

  it('does not overwrite activeTableId when a newer selectBase supersedes template Base selection', async () => {
    const workspace = useWorkspaceStore()
    workspace.bases = [oldBase]
    workspace.activeBaseId = oldBase.baseId
    workspace.activeTableId = oldTable.tableId
    workspace.schema = oldSchema

    const result = {
      base: createdBase,
      tables: [createdTable, secondTable],
      primaryTableId: createdTable.tableId,
      createdRecordCount: 23
    }
    fakeApi.instantiateStarterTemplate.mockResolvedValue(result)
    fakeApi.listBases.mockResolvedValue([oldBase, createdBase])
    let resolveCreatedSchema!: (schema: BaseSchemaSnapshot) => void
    const createdSchemaPromise = new Promise<BaseSchemaSnapshot>((resolve) => {
      resolveCreatedSchema = resolve
    })
    fakeApi.getBaseSchema.mockImplementation((baseId: string) =>
      baseId === createdBase.baseId ? createdSchemaPromise : Promise.resolve(oldSchema)
    )

    const instantiatePromise = workspace.instantiateStarterTemplate({
      templateId: 'crm-pipeline',
      displayName: 'CRM 客户',
      includeSampleRecords: true
    })
    await vi.waitFor(() => {
      expect(fakeApi.getBaseSchema).toHaveBeenCalledWith(createdBase.baseId)
    })

    await workspace.selectBase(oldBase.baseId)
    expect(workspace.activeBaseId).toBe(oldBase.baseId)
    expect(workspace.activeTableId).toBe(oldTable.tableId)

    resolveCreatedSchema(createdSchema)
    const returned = await instantiatePromise
    expect(returned).toEqual(result)
    expect(workspace.activeBaseId).toBe(oldBase.baseId)
    expect(workspace.activeTableId).toBe(oldTable.tableId)
    expect(workspace.schema?.base.baseId).toBe(oldBase.baseId)
  })
})
