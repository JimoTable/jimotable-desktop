// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import type { CatalogBase, CatalogTable, BaseSchemaSnapshot } from '@shared/catalog/catalog-types'
import type { WorkspaceChangeEvent } from '@shared/rpc/workspace-change-event'
import App from './App.vue'
import BaseSidebar from './components/BaseSidebar.vue'
import { useRecordsStore } from './stores/records-store'
import { useWorkspaceStore } from './stores/workspace-store'

const LEGACY_COLLAPSED_KEY = 'jimo.workspace.sidebarCollapsed'
const now = '2026-01-01T00:00:00.000Z'

const { fakeApi } = vi.hoisted(() => ({
  fakeApi: {
    getRuntimeStatus: vi.fn(),
    listBases: vi.fn(),
    getBaseSchema: vi.fn(),
    queryRecords: vi.fn(),
    listViews: vi.fn(),
    listTrashTables: vi.fn(),
    listTrashRecords: vi.fn(),
    exportWorkspaceBackup: vi.fn(),
    importWorkspaceBackup: vi.fn(),
    reorderTable: vi.fn(),
    duplicateTable: vi.fn(),
    subscribeWorkspaceChanges: vi.fn(),
  },
}))

vi.mock('./api/runtime-transport', () => ({ runtimeApi: fakeApi }))

vi.mock('./components/RightInspectorPane.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'RightInspectorPane', setup: () => () => null }) }
})

vi.mock('./views/RecordsWorkspaceView.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'RecordsWorkspaceView', setup: () => () => null }) }
})

vi.mock('./views/TrashWorkspaceView.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'TrashWorkspaceView', setup: () => () => null }) }
})

const SlotStub = defineComponent({
  name: 'SlotStub',
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})

const ModalStub = defineComponent({
  name: 'ModalStub',
  props: { visible: Boolean, onBeforeOk: Function },
  emits: ['update:visible'],
  setup(props, { slots, emit }) {
    const clickOk = async () => {
      const beforeOk = props.onBeforeOk as (() => boolean | Promise<boolean>) | undefined
      const ok = typeof beforeOk === 'function' ? await beforeOk() : true
      if (ok !== false) {
        emit('update:visible', false)
      }
    }
    return () =>
      props.visible
        ? h('div', { class: 'modal-stub' }, [
            ...(slots.default?.() ?? []),
            ...(props.onBeforeOk
              ? [
                  h(
                    'button',
                    { type: 'button', class: 'duplicate-modal-ok', onClick: clickOk },
                    '确定'
                  )
                ]
              : []),
          ])
        : null
  },
})

const InputStub = defineComponent({
  name: 'InputStub',
  props: { modelValue: String },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        value: props.modelValue ?? '',
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
      })
  },
})

const components = {
  'a-modal': ModalStub,
  'a-input': InputStub,
  'a-dropdown': SlotStub,
  'a-doption': SlotStub,
  'a-tooltip': SlotStub,
  'a-popover': SlotStub,
}

function statusSnapshot(): RuntimeStatusSnapshot {
  return {
    version: '0.1.0',
    pid: 4321,
    userDataDir: '/tmp/jimo',
    sqlitePath: '/tmp/jimo/workspace.sqlite',
    attachmentsDir: '/tmp/jimo/attachments',
    httpListening: true,
    bindHost: '127.0.0.1',
    httpPort: 18420,
    loopbackApiUrl: 'http://127.0.0.1:18420',
    lanIpv4Addresses: ['192.168.1.10'],
    lanApiUrls: ['http://192.168.1.10:18420'],
    openApiUrl: 'http://127.0.0.1:18420/api/v1/openapi.json',
    mcpHttpUrl: 'http://127.0.0.1:18420/mcp',
    mcpStdioCommand: { command: 'jimotable', args: ['mcp'] },
    accessConfig: {
      userDataDir: '/tmp/jimo',
      httpPort: 18420,
      lanEnabled: false,
      lanAccessKeyEnabled: true,
      lanAccessKey: 'secret-key',
      mcpHttpEnabled: true,
      trayKeepAlive: false,
    },
    mcpEnvironment: { ephemeralStdioPath: false, recommendedTransport: 'http' },
    mcpClients: [],
  }
}

const base: CatalogBase = {
  baseId: 'base_1',
  displayName: '产品',
  schemaVersion: 1,
  createdAt: now,
  updatedAt: now,
}

const table: CatalogTable = {
  tableId: 'tbl_1',
  baseId: base.baseId,
  displayName: '任务',
  displayOrder: 0,
  schemaVersion: 1,
  deletedAt: null,
  createdAt: now,
  updatedAt: now,
}

const schema: BaseSchemaSnapshot = { base, tables: [table], fieldsByTableId: { [table.tableId]: [] } }

let mounted: VueWrapper | null = null

function mountApp(): VueWrapper {
  mounted = mount(App, { attachTo: document.body, global: { components } })
  return mounted
}

async function seedSidebarData(): Promise<void> {
  await flushPromises()
  const workspace = useWorkspaceStore()
  workspace.bases = [base]
  workspace.activeBaseId = base.baseId
  workspace.schema = schema
  workspace.activeTableId = table.tableId
  await nextTick()
}

beforeEach(() => {
  localStorage.clear()
  document.body.innerHTML = ''
  setActivePinia(createPinia())
  mounted = null
  for (const mock of Object.values(fakeApi)) {
    mock.mockReset()
  }
  fakeApi.getRuntimeStatus.mockResolvedValue(statusSnapshot())
  fakeApi.listBases.mockResolvedValue([])
  fakeApi.getBaseSchema.mockResolvedValue(schema)
  fakeApi.queryRecords.mockResolvedValue({
    records: [],
    totalCount: 0,
    limit: 100,
    offset: 0,
    hasMore: false,
    groupBuckets: [],
  })
  fakeApi.listViews.mockResolvedValue([])
  fakeApi.listTrashTables.mockResolvedValue([])
  fakeApi.listTrashRecords.mockResolvedValue([])
  fakeApi.exportWorkspaceBackup.mockResolvedValue({ ok: true })
  fakeApi.importWorkspaceBackup.mockResolvedValue({ ok: true })
})

afterEach(() => {
  mounted?.unmount()
  document.body.innerHTML = ''
})

describe('App sidebar after retiring the collapse toggle', () => {
  it('migrates the legacy collapsed preference and renders the expanded sidebar', async () => {
    localStorage.setItem(LEGACY_COLLAPSED_KEY, 'true')

    const wrapper = mountApp()
    await seedSidebarData()

    expect(localStorage.getItem(LEGACY_COLLAPSED_KEY)).toBeNull()

    const sidebar = wrapper.find('.base-sidebar')
    expect(sidebar.exists()).toBe(true)
    expect(sidebar.classes()).not.toContain('collapsed')
    expect(sidebar.attributes('style')).not.toContain('52px')

    expect(sidebar.find('.search-entry-label').text()).toBe('搜索')
    expect(sidebar.find('.table-name').text()).toBe('任务')
    expect(sidebar.find('.sidebar-footer button[aria-label="快捷键与帮助"]').exists()).toBe(true)
    expect(sidebar.find('.status-pill').exists()).toBe(true)
  })

  it('starts expanded and keeps Ctrl+B as the only left-sidebar toggle', async () => {
    const wrapper = mountApp()
    await seedSidebarData()

    expect(wrapper.find('.base-sidebar').exists()).toBe(true)

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true })
    )
    await nextTick()
    expect(wrapper.find('.base-sidebar').exists()).toBe(false)

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true })
    )
    await nextTick()
    const sidebar = wrapper.find('.base-sidebar')
    expect(sidebar.exists()).toBe(true)
    expect(sidebar.classes()).not.toContain('collapsed')
  })
})


describe('App duplicate table dialog and table reorder events', () => {
  it('validates and submits the prefilled duplicate dialog then switches to the copy', async () => {
    const wrapper = mountApp()
    await seedSidebarData()
    const workspace = useWorkspaceStore()
    const copy: CatalogTable = {
      ...table,
      tableId: 'tbl_copy',
      displayName: '任务 副本',
      displayOrder: 1,
      schemaVersion: 1,
      createdAt: now,
      updatedAt: now,
    }
    fakeApi.duplicateTable.mockResolvedValue(copy)
    fakeApi.getBaseSchema.mockResolvedValue({ ...schema, tables: [table, copy] })

    wrapper.findComponent(BaseSidebar).vm.$emit('duplicate-table', table)
    await nextTick()
    expect(wrapper.find('.duplicate-table-form').exists()).toBe(true)
    const input = wrapper.find('input[aria-label="新数据表名称"]')
    expect((input.element as HTMLInputElement).value).toBe('任务 副本')
    const checkbox = wrapper.find('.duplicate-table-form input[type="checkbox"]')
    expect((checkbox.element as HTMLInputElement).checked).toBe(true)

    await input.setValue('   ')
    await wrapper.find('.duplicate-modal-ok').trigger('click')
    await flushPromises()
    expect(fakeApi.duplicateTable).not.toHaveBeenCalled()
    expect(wrapper.find('.duplicate-table-error').text()).toContain('数据表名称不能为空')
    expect(wrapper.find('.duplicate-table-form').exists()).toBe(true)

    await input.setValue('x'.repeat(121))
    await wrapper.find('.duplicate-modal-ok').trigger('click')
    await flushPromises()
    expect(fakeApi.duplicateTable).not.toHaveBeenCalled()
    expect(wrapper.find('.duplicate-table-error').text()).toContain('120')

    await input.setValue('任务 副本')
    fakeApi.duplicateTable.mockRejectedValueOnce(new Error('名称冲突'))
    await wrapper.find('.duplicate-modal-ok').trigger('click')
    await flushPromises()
    expect(wrapper.find('.duplicate-table-error').text()).toContain('名称冲突')
    expect(wrapper.find('.duplicate-table-form').exists()).toBe(true)

    await checkbox.setValue(false)
    fakeApi.duplicateTable.mockResolvedValue(copy)
    await wrapper.find('.duplicate-modal-ok').trigger('click')
    await flushPromises()
    expect(fakeApi.duplicateTable).toHaveBeenCalledWith({
      baseId: base.baseId,
      sourceTableId: table.tableId,
      displayName: '任务 副本',
      includeRecords: false,
    })
    expect(workspace.activeTableId).toBe(copy.tableId)
    expect(workspace.tables.some((candidate) => candidate.tableId === copy.tableId)).toBe(true)
    expect(wrapper.find('.duplicate-table-form').exists()).toBe(false)
    wrapper.unmount()
  })

  it('forwards sidebar reorder events to the workspace store', async () => {
    const wrapper = mountApp()
    await seedSidebarData()
    const workspace = useWorkspaceStore()
    const secondTable: CatalogTable = {
      ...table,
      tableId: 'tbl_2',
      displayName: '第二表',
      displayOrder: 1,
    }
    workspace.schema = { ...schema, tables: [table, secondTable] }
    await nextTick()
    fakeApi.reorderTable.mockResolvedValue([
      { ...secondTable, displayOrder: 0 },
      { ...table, displayOrder: 1 },
    ])
    wrapper.findComponent(BaseSidebar).vm.$emit('reorder-table', {
      tableId: table.tableId,
      targetOrder: 1,
    })
    await flushPromises()
    expect(fakeApi.reorderTable).toHaveBeenCalledWith(base.baseId, table.tableId, 1)
    expect(workspace.tables.map((candidate) => candidate.tableId)).toEqual([
      secondTable.tableId,
      table.tableId,
    ])
    wrapper.unmount()
  })
})


describe('App same-base record change propagation', () => {
  it('bumps the record-change generation for inbound source-table events', async () => {
    let listener: ((event: WorkspaceChangeEvent) => void) | undefined
    fakeApi.subscribeWorkspaceChanges.mockImplementation(
      (callback: (event: WorkspaceChangeEvent) => void) => {
        listener = callback
        return () => {}
      }
    )
    const wrapper = mountApp()
    await seedSidebarData()
    await flushPromises()
    expect(typeof listener).toBe('function')
    const records = useRecordsStore()
    const generationBefore = records.recordChangeGeneration
    const queryCallsBefore = fakeApi.queryRecords.mock.calls.length

    vi.useFakeTimers()
    try {
      listener?.({
        seq: 1,
        timestamp: now,
        scope: 'records',
        origin: 'external_sqlite',
        baseId: base.baseId,
        tableId: 'tbl_inbound_source',
      })
      await vi.advanceTimersByTimeAsync(300)
    } finally {
      vi.useRealTimers()
    }

    expect(records.recordChangeGeneration).toBe(generationBefore + 1)
    expect(records.lastSyncedOrigin).toBe('external_sqlite')
    expect(records.lastSyncedAt).not.toBeNull()
    // Inbound source changes must not query the active target table's grid records.
    expect(fakeApi.queryRecords.mock.calls.length).toBe(queryCallsBefore)
    wrapper.unmount()
  })
})


describe('App broad reconciliation backlink propagation', () => {
  it('bumps the record-change generation for external and backup scopes', async () => {
    let listener: ((event: WorkspaceChangeEvent) => void) | undefined
    fakeApi.subscribeWorkspaceChanges.mockImplementation(
      (callback: (event: WorkspaceChangeEvent) => void) => {
        listener = callback
        return () => {}
      }
    )
    const wrapper = mountApp()
    await seedSidebarData()
    await flushPromises()
    expect(typeof listener).toBe('function')
    fakeApi.listBases.mockResolvedValue([base])
    fakeApi.getBaseSchema.mockResolvedValue(schema)
    fakeApi.listViews.mockResolvedValue([])
    const records = useRecordsStore()
    const generationBefore = records.recordChangeGeneration

    vi.useFakeTimers()
    try {
      listener?.({
        seq: 1,
        timestamp: now,
        scope: 'external',
        origin: 'external_sqlite',
        baseId: base.baseId,
        tableId: 'tbl_inbound_source',
      })
      await vi.advanceTimersByTimeAsync(300)
      expect(records.recordChangeGeneration).toBe(generationBefore + 1)
      expect(records.lastSyncedOrigin).toBe('external_sqlite')

      listener?.({
        seq: 2,
        timestamp: now,
        scope: 'backup',
        origin: 'import',
        baseId: base.baseId,
      })
      await vi.advanceTimersByTimeAsync(300)
      expect(records.recordChangeGeneration).toBe(generationBefore + 2)
      expect(records.lastSyncedOrigin).toBe('import')
      expect(records.lastSyncedAt).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
    wrapper.unmount()
  })
})
