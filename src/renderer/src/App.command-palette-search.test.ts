// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import type { BaseRecordSearchResponse, BaseSchemaSnapshot } from '@shared/catalog/catalog-types'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import App from './App.vue'
import { useInspectorStore } from './stores/inspector-store'
import { useWorkspaceStore } from './stores/workspace-store'

const { fakeApi } = vi.hoisted(() => ({
  fakeApi: {
    getRuntimeStatus: vi.fn(),
    listBases: vi.fn(),
    getBaseSchema: vi.fn(),
    queryRecords: vi.fn(),
    listViews: vi.fn(),
    listTrashTables: vi.fn(),
    listTrashRecords: vi.fn(),
    getRecord: vi.fn(),
    listRecordBacklinks: vi.fn(),
    searchBaseRecords: vi.fn(),
    exportWorkspaceBackup: vi.fn(),
    importWorkspaceBackup: vi.fn()
  }
}))

vi.mock('./api/runtime-transport', () => ({ runtimeApi: fakeApi }))

vi.mock('./components/BaseSidebar.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'BaseSidebar', setup: () => () => null }) }
})

vi.mock('./views/RecordsWorkspaceView.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'RecordsWorkspaceView', setup: () => () => null }) }
})

vi.mock('./views/TrashWorkspaceView.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'TrashWorkspaceView', setup: () => () => null }) }
})

const now = '2026-01-01T00:00:00.000Z'

const schema: BaseSchemaSnapshot = {
  base: {
    baseId: 'base_1',
    displayName: '产品',
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now
  },
  tables: [
    {
      tableId: 'tbl_1',
      baseId: 'base_1',
      displayName: '任务表',
      displayOrder: 0,
      schemaVersion: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now
    },
    {
      tableId: 'tbl_2',
      baseId: 'base_1',
      displayName: '客户表',
      displayOrder: 1,
      schemaVersion: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now
    }
  ],
  fieldsByTableId: {
    tbl_1: [
      {
        fieldId: 'fld_title',
        tableId: 'tbl_1',
        baseId: 'base_1',
        displayName: '标题',
        fieldType: 'short_text',
        ordinal: 0,
        unique: false,
        definition: { type: 'short_text', config: {}, nullable: true, defaultValue: null },
        createdAt: now,
        updatedAt: now
      }
    ],
    tbl_2: [
      {
        fieldId: 'fld_name',
        tableId: 'tbl_2',
        baseId: 'base_1',
        displayName: '名称',
        fieldType: 'short_text',
        ordinal: 0,
        unique: false,
        definition: { type: 'short_text', config: {}, nullable: true, defaultValue: null },
        createdAt: now,
        updatedAt: now
      }
    ]
  }
}

const searchResponse: BaseRecordSearchResponse = {
  keyword: '跨表目标记录',
  items: [
    {
      baseId: 'base_1',
      tableId: 'tbl_2',
      tableName: '客户表',
      recordId: 'rec_2',
      recordLabel: '跨表目标记录',
      matchedFieldId: 'fld_name',
      matchedFieldName: '名称',
      matchedFieldType: 'short_text',
      snippet: '跨表目标记录',
      matchCount: 1,
      updatedAt: now
    }
  ],
  truncated: false,
  searchedTableCount: 2,
  totalTableCount: 2
}

const ModalStub = defineComponent({
  name: 'ModalStub',
  props: { visible: Boolean },
  emits: ['update:visible'],
  setup(props, { slots }) {
    return () => (props.visible ? h('div', { class: 'modal-stub' }, slots.default?.()) : null)
  }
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
          emit('update:modelValue', (event.target as HTMLInputElement).value)
      })
  }
})

const SwitchStub = defineComponent({
  name: 'SwitchStub',
  props: { modelValue: Boolean, disabled: Boolean, loading: Boolean },
  emits: ['change'],
  setup() {
    return () => h('button', { type: 'button', class: 'switch-stub' })
  }
})

const RecordDrawerStub = defineComponent({
  name: 'RecordDrawer',
  props: {
    visible: Boolean,
    record: Object,
    fields: Array,
    baseId: String,
    tableId: String,
    creating: Boolean,
    dirty: Boolean
  },
  emits: ['save', 'dirty-change', 'navigate-relation', 'update:visible'],
  setup: () => () => h('div', { class: 'record-drawer-stub' })
})

const FieldDrawerStub = defineComponent({
  name: 'FieldDrawer',
  setup: (_, { slots }) => () => h('div', { class: 'field-drawer-stub' }, slots.default?.())
})

const SlotStub = defineComponent({
  name: 'SlotStub',
  setup: (_, { slots }) => () => h('div', { class: 'slot-stub' }, slots.default?.())
})

function statusSnapshot(): RuntimeStatusSnapshot {
  return {
    version: '0.2.1',
    pid: 4321,
    userDataDir: '/tmp/jimo',
    sqlitePath: '/tmp/jimo/workspace.sqlite',
    attachmentsDir: '/tmp/jimo/attachments',
    httpListening: true,
    bindHost: '127.0.0.1',
    httpPort: 18420,
    loopbackApiUrl: 'http://127.0.0.1:18420',
    lanIpv4Addresses: [],
    lanApiUrls: [],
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
      trayKeepAlive: false
    },
    mcpEnvironment: { ephemeralStdioPath: false, recommendedTransport: 'http' },
    mcpClients: []
  }
}

let mounted: VueWrapper | null = null

function mountApp(): VueWrapper {
  mounted = mount(App, {
    attachTo: document.body,
    global: {
      components: {
        'a-modal': ModalStub,
        'a-input': InputStub,
        'a-switch': SwitchStub
      },
      stubs: {
        RecordDrawer: RecordDrawerStub,
        FieldDrawer: FieldDrawerStub,
        'a-popconfirm': SlotStub
      }
    }
  })
  return mounted
}

async function waitForPaletteSearch(): Promise<void> {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })
  )
  await nextTick()
  const input = document.querySelector<HTMLInputElement>('.palette-input')
  if (!input) {
    throw new Error('command palette input not found')
  }
  input.value = '跨表目标记录'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 240))
  await flushPromises()
  await nextTick()
  expect(document.querySelectorAll('.palette-record-item')).toHaveLength(1)
}

async function chooseRecordResult(): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('.palette-input')
  if (!input) {
    throw new Error('command palette input not found')
  }
  input.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  )
  await flushPromises()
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
  fakeApi.listBases.mockResolvedValue([schema.base])
  fakeApi.getBaseSchema.mockResolvedValue(schema)
  fakeApi.queryRecords.mockResolvedValue({
    records: [],
    totalCount: 0,
    limit: 100,
    offset: 0,
    hasMore: false,
    groupBuckets: []
  })
  fakeApi.listViews.mockResolvedValue([])
  fakeApi.listTrashTables.mockResolvedValue([])
  fakeApi.listTrashRecords.mockResolvedValue([])
  fakeApi.getRecord.mockResolvedValue({
    id: 'rec_2',
    version: 1,
    fields: { fld_name: '跨表目标记录' },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  })
  fakeApi.listRecordBacklinks.mockResolvedValue([])
  fakeApi.searchBaseRecords.mockResolvedValue(searchResponse)
  fakeApi.exportWorkspaceBackup.mockResolvedValue({ exportedPath: '/tmp/backup.jimo.sqlite' })
  fakeApi.importWorkspaceBackup.mockResolvedValue({ restoredBasesCount: 1 })
})

afterEach(() => {
  mounted?.unmount()
  mounted = null
  document.body.innerHTML = ''
  localStorage.clear()
})

describe('App command palette record navigation', () => {
  it('opens a matched record from the settings page through the default search transport', async () => {
    const wrapper = mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    workspace.openSettings()
    await nextTick()
    expect(wrapper.find('.settings-view-shell').exists()).toBe(true)

    await waitForPaletteSearch()
    expect(fakeApi.searchBaseRecords).toHaveBeenCalledWith('base_1', '跨表目标记录', {
      limit: 20,
      limitPerTable: 5,
      preferredTableId: 'tbl_1'
    })
    await chooseRecordResult()

    expect(workspace.settingsOpen).toBe(false)
    expect(workspace.activeModule).toBe('records')
    expect(workspace.activeTableId).toBe('tbl_2')
    expect(inspector.selectedRecordId).toBe('rec_2')
    expect(inspector.creatingRecord).toBe(false)
    expect(inspector.pendingNavigation).toBeNull()
  })

  it('opens a matched record while on the trash module', async () => {
    mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    workspace.setModule('trash')
    await nextTick()

    await waitForPaletteSearch()
    await chooseRecordResult()

    expect(workspace.activeModule).toBe('records')
    expect(workspace.activeTableId).toBe('tbl_2')
    expect(inspector.selectedRecordId).toBe('rec_2')
  })

  it('reveals the inspector and intercepts dirty drafts until discard is confirmed', async () => {
    mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    inspector.openRecord('rec_1')
    inspector.setRecordDirty(true)
    inspector.hide()
    expect(inspector.visible).toBe(false)

    await waitForPaletteSearch()
    await chooseRecordResult()

    expect(inspector.visible).toBe(true)
    expect(inspector.pendingNavigation).toMatchObject({
      mode: 'push',
      targetTableId: 'tbl_2',
      targetRecordId: 'rec_2'
    })
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.selectedRecordId).toBe('rec_1')
    expect(workspace.activeTableId).toBe('tbl_1')
    const dialog = document.querySelector('.navigation-confirm-dialog')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('放弃修改并跳转')

    await (document.querySelector('.confirm-cancel') as HTMLElement).click()
    await nextTick()
    expect(inspector.pendingNavigation).toBeNull()
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.selectedRecordId).toBe('rec_1')
    expect(workspace.activeTableId).toBe('tbl_1')

    await waitForPaletteSearch()
    await chooseRecordResult()
    expect(inspector.pendingNavigation).not.toBeNull()
    await (document.querySelector('.confirm-discard') as HTMLElement).click()
    await flushPromises()
    await nextTick()
    expect(inspector.pendingNavigation).toBeNull()
    expect(inspector.selectedRecordId).toBe('rec_2')
    expect(workspace.activeTableId).toBe('tbl_2')
    expect(inspector.recordDirty).toBe(false)
  })
})
