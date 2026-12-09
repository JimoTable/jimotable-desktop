// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import type { CatalogBase, CatalogTable, BaseSchemaSnapshot } from '@shared/catalog/catalog-types'
import App from './App.vue'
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
  props: { visible: Boolean },
  emits: ['update:visible'],
  setup(props, { slots }) {
    return () => (props.visible ? h('div', slots.default?.()) : null)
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
