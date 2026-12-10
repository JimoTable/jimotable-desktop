// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import type {
  BaseSchemaSnapshot,
  CatalogBase,
  CatalogField,
  CatalogTable,
  NamedView
} from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'

const { fakeApi } = vi.hoisted(() => ({
  fakeApi: {
    getRuntimeStatus: vi.fn(),
    listBases: vi.fn(),
    getBaseSchema: vi.fn(),
    queryRecords: vi.fn(),
    listViews: vi.fn(),
    saveView: vi.fn(),
    deleteView: vi.fn(),
    updateField: vi.fn(),
    commitChangeSet: vi.fn()
  }
}))

vi.mock('../api/runtime-transport', () => ({ runtimeApi: fakeApi }))

vi.mock('../components/DataGrid.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'DataGrid',
      props: { fields: { type: Array, default: () => [] } },
      emits: ['reorder-field'],
      setup: () => () => h('div', { class: 'data-grid-stub' })
    })
  }
})

vi.mock('../components/WorkspaceToolbar.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'WorkspaceToolbar',
      props: { fields: { type: Array, default: () => [] } },
      emits: ['reorder-field'],
      setup: () => () => h('div', { class: 'workspace-toolbar-stub' })
    })
  }
})

vi.mock('../components/WorkspaceHeader.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'WorkspaceHeader',
      setup: () => () => h('div')
    })
  }
})

vi.mock('../components/SelectionBar.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ name: 'SelectionBar', setup: () => () => h('div') }) }
})

vi.mock('../components/StatusBar.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ name: 'StatusBar', setup: () => () => h('div') }) }
})

vi.mock('../components/TableTransferDrawer.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({ name: 'TableTransferDrawer', setup: () => () => h('div') })
  }
})

import RecordsWorkspaceView from './RecordsWorkspaceView.vue'
import { useRecordsStore } from '../stores/records-store'
import { useWorkspaceStore } from '../stores/workspace-store'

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
  ...titleField,
  fieldId: 'fld_status',
  displayName: '状态',
  fieldType: 'single_select',
  ordinal: 1,
  definition: {
    type: 'single_select',
    config: { options: [{ key: 'todo', label: '待处理', color: 'blue' }] },
    nullable: true,
    defaultValue: 'todo'
  }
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
const customView: NamedView = {
  viewId: 'view_status_first',
  baseId: base.baseId,
  tableId: table.tableId,
  displayName: '状态在前',
  displayOrder: 0,
  isDefault: false,
  config: {
    filter: { kind: 'matchAll' },
    sorts: [],
    hiddenFieldIds: [],
    columnWidths: {},
    fieldOrder: [statusField.fieldId, titleField.fieldId]
  },
  createdAt: now,
  updatedAt: now
}

const globalOptions = {
  components: {
    'a-button': defineComponent({
      name: 'AButton',
      setup: (_props, { slots }) => () => h('button', slots.default?.())
    }),
    'a-input': defineComponent({
      name: 'AInput',
      props: { modelValue: { type: String, default: '' } },
      emits: ['update:modelValue'],
      setup: () => () => h('input')
    }),
    'a-modal': defineComponent({
      name: 'AModal',
      props: { visible: { type: Boolean, default: false } },
      emits: ['update:visible', 'ok'],
      setup: (_props, { slots }) => () => h('div', slots.default?.())
    })
  }
}

function fieldIds(fields: unknown): string[] {
  return (fields as CatalogField[]).map((field) => field.fieldId)
}

async function mountWorkspace(views: NamedView[]): Promise<{
  records: ReturnType<typeof useRecordsStore>
  wrapper: VueWrapper
}> {
  fakeApi.listViews.mockResolvedValue(views)
  const workspace = useWorkspaceStore()
  await workspace.loadBases()
  const records = useRecordsStore()
  const wrapper = mount(RecordsWorkspaceView, { global: globalOptions })
  await flushPromises()
  return { records, wrapper }
}

beforeEach(() => {
  localStorage.clear()
  window.sessionStorage.clear()
  setActivePinia(createPinia())
  for (const mock of Object.values(fakeApi)) {
    mock.mockReset()
  }
  fakeApi.listBases.mockResolvedValue([base])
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
  fakeApi.updateField.mockResolvedValue(undefined)
})

describe('RecordsWorkspaceView column order routing', () => {
  it('routes a reorder inside a named view to the view-owned fieldOrder', async () => {
    const { records, wrapper } = await mountWorkspace([customView])
    await records.applyView(customView.viewId)
    await flushPromises()

    const grid = wrapper.findComponent({ name: 'DataGrid' })
    const toolbar = wrapper.findComponent({ name: 'WorkspaceToolbar' })
    expect(fieldIds(grid.props('fields'))).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])
    expect(fieldIds(toolbar.props('fields'))).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])

    grid.vm.$emit('reorder-field', { fieldId: titleField.fieldId, targetOrdinal: 0 })
    await flushPromises()

    // Dragging back to catalog order stores the implicit order, not an explicit copy of it, so a
    // later table `ordinal` change still moves this view. It stays dirty vs the saved [status, title].
    expect(records.fieldOrder).toEqual([])
    expect(records.isActiveViewDirty).toBe(true)
    expect(fieldIds(grid.props('fields'))).toEqual([
      titleField.fieldId,
      statusField.fieldId
    ])
    expect(fieldIds(toolbar.props('fields'))).toEqual([
      titleField.fieldId,
      statusField.fieldId
    ])
    expect(fakeApi.updateField).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('routes a reorder on the default table view to the table ordinals', async () => {
    const { records, wrapper } = await mountWorkspace([])
    expect(records.activeViewId).toBeNull()

    const grid = wrapper.findComponent({ name: 'DataGrid' })
    grid.vm.$emit('reorder-field', { fieldId: statusField.fieldId, targetOrdinal: 0 })
    await flushPromises()

    expect(fakeApi.updateField).toHaveBeenCalledWith({
      baseId: base.baseId,
      tableId: table.tableId,
      fieldId: statusField.fieldId,
      ordinal: 0
    })
    expect(records.fieldOrder).toEqual([])
    wrapper.unmount()
  })
})
