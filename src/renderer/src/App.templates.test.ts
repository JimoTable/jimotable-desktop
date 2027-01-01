// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import type { BaseSchemaSnapshot, CatalogBase, CatalogTable } from '@shared/catalog/catalog-types'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import App from './App.vue'
import BaseSidebar from './components/BaseSidebar.vue'
import { useInspectorStore } from './stores/inspector-store'
import { useWorkspaceStore } from './stores/workspace-store'
import { STARTER_TEMPLATE_SUMMARIES_FIXTURE } from './templates/starter-template-test-fixtures'

const now = '2026-01-01T00:00:00.000Z'

const oldBase: CatalogBase = {
  baseId: 'base_1',
  displayName: '产品',
  schemaVersion: 1,
  createdAt: now,
  updatedAt: now
}
const oldTable: CatalogTable = {
  tableId: 'tbl_1',
  baseId: 'base_1',
  displayName: '任务',
  displayOrder: 0,
  schemaVersion: 1,
  deletedAt: null,
  createdAt: now,
  updatedAt: now
}
const oldSchema: BaseSchemaSnapshot = {
  base: oldBase,
  tables: [oldTable],
  fieldsByTableId: { tbl_1: [] }
}
const newBase: CatalogBase = {
  baseId: 'base_2',
  displayName: '我的客户库',
  schemaVersion: 3,
  createdAt: now,
  updatedAt: now
}
const newTable: CatalogTable = {
  tableId: 'tbl_2',
  baseId: 'base_2',
  displayName: '客户公司',
  displayOrder: 0,
  schemaVersion: 3,
  deletedAt: null,
  createdAt: now,
  updatedAt: now
}
const newSchema: BaseSchemaSnapshot = {
  base: newBase,
  tables: [newTable],
  fieldsByTableId: { tbl_2: [] }
}

const { fakeApi, inspectorStubStats } = vi.hoisted(() => ({
  fakeApi: {
    getRuntimeStatus: vi.fn(),
    listBases: vi.fn(),
    createBase: vi.fn(),
    getBaseSchema: vi.fn(),
    queryRecords: vi.fn(),
    listViews: vi.fn(),
    listTrashTables: vi.fn(),
    listTrashRecords: vi.fn(),
    exportWorkspaceBackup: vi.fn(),
    importWorkspaceBackup: vi.fn(),
    listStarterTemplates: vi.fn(),
    instantiateStarterTemplate: vi.fn()
  },
  inspectorStubStats: { mounts: 0, unmounts: 0 }
}))

vi.mock('./api/runtime-transport', () => ({ runtimeApi: fakeApi }))

vi.mock('./components/RightInspectorPane.vue', async () => {
  const { defineComponent: define, h, onMounted, onUnmounted } = await import('vue')
  return {
    default: define({
      name: 'RightInspectorPane',
      props: { width: { type: Number, default: 340 } },
      setup() {
        onMounted(() => {
          inspectorStubStats.mounts += 1
        })
        onUnmounted(() => {
          inspectorStubStats.unmounts += 1
        })
        return () => h('div', { class: 'right-inspector-pane-stub' })
      }
    })
  }
})

vi.mock('./views/RecordsWorkspaceView.vue', async () => {
  const { defineComponent: define, h } = await import('vue')
  return {
    default: define({
      name: 'RecordsWorkspaceView',
      setup: () => ({ openAddRecord: () => {}, openTransfer: () => {} }),
      render: () => h('div', { class: 'records-workspace-stub' })
    })
  }
})

vi.mock('./views/TrashWorkspaceView.vue', async () => {
  const { defineComponent: define, h } = await import('vue')
  return {
    default: define({
      name: 'TrashWorkspaceView',
      setup: () => () => h('div', { class: 'trash-workspace-stub' })
    })
  }
})

const SlotStub = defineComponent({
  name: 'SlotStub',
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  }
})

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
  emits: ['update:modelValue', 'press-enter'],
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
  setup(props, { emit }) {
    return () =>
      h('button', {
        type: 'button',
        class: 'switch-stub',
        disabled: props.disabled,
        onClick: () => emit('change', !props.modelValue)
      })
  }
})

const ButtonStub = defineComponent({
  name: 'ButtonStub',
  setup(_, { slots, attrs }) {
    return () => h('button', attrs, slots.default?.())
  }
})

const globalComponents = {
  'a-modal': ModalStub,
  'a-input': InputStub,
  'a-switch': SwitchStub,
  'a-button': ButtonStub,
  'a-dropdown': SlotStub,
  'a-doption': SlotStub,
  'a-tooltip': SlotStub,
  'a-popover': SlotStub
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
    global: { components: globalComponents }
  })
  return mounted
}

function dispatchPrimaryK(): void {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })
  )
}

async function runPaletteCommand(query: string): Promise<void> {
  dispatchPrimaryK()
  await nextTick()
  const input = document.querySelector<HTMLInputElement>('.palette-input')
  if (!input) {
    throw new Error('command palette input not found')
  }
  input.value = query
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  await flushPromises()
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
  fakeApi.listBases.mockResolvedValue([oldBase])
  fakeApi.createBase.mockResolvedValue(newBase)
  fakeApi.getBaseSchema.mockImplementation(async (baseId: string) => {
    if (baseId === newBase.baseId) {
      return newSchema
    }
    if (baseId === oldBase.baseId) {
      return oldSchema
    }
    throw new Error(`unexpected base ${baseId}`)
  })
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
  fakeApi.exportWorkspaceBackup.mockResolvedValue({ ok: true })
  fakeApi.importWorkspaceBackup.mockResolvedValue({ ok: true })
  fakeApi.listStarterTemplates.mockResolvedValue(STARTER_TEMPLATE_SUMMARIES_FIXTURE)
  fakeApi.instantiateStarterTemplate.mockResolvedValue({
    base: newBase,
    tables: [newTable],
    primaryTableId: newTable.tableId,
    createdRecordCount: 23
  })
  inspectorStubStats.mounts = 0
  inspectorStubStats.unmounts = 0
})

afterEach(() => {
  mounted?.unmount()
  mounted = null
  document.body.innerHTML = ''
})

describe('App starter template integration', () => {
  it('hides only the sidebar entry when disabled, leaves templates module and keeps templates in CreateBaseModal', async () => {
    const wrapper = mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()

    const sidebar = wrapper.findComponent(BaseSidebar)
    expect(sidebar.findAll('.workspace-label').map((node) => node.text())).toEqual([
      '模板库',
      '回收站'
    ])
    expect(document.querySelector('.right-inspector-pane-stub')).not.toBeNull()

    await sidebar
      .findAll('.workspace-row')
      .find((row) => row.text().includes('模板库'))!
      .trigger('click')
    await flushPromises()
    expect(workspace.activeModule).toBe('templates')
    expect(wrapper.find('.templates-workspace').exists()).toBe(true)
    expect(wrapper.findAll('.template-card')).toHaveLength(4)
    const hiddenInspector = document.querySelector<HTMLElement>(
      '.right-inspector-pane-stub'
    )
    expect(hiddenInspector).not.toBeNull()
    expect(hiddenInspector?.style.display).toBe('none')

    // Turning the setting off immediately leaves the hidden templates module.
    workspace.openSettings('general')
    await nextTick()
    await flushPromises()
    const toggle = wrapper.find('.switch-stub[aria-label="在左侧菜单栏显示模板库入口"]')
    expect(toggle.exists()).toBe(true)
    await toggle.trigger('click')
    await nextTick()
    expect(workspace.activeModule).toBe('records')
    expect(localStorage.getItem('jimo.appearance.settings')).toContain(
      '"showSidebarTemplatesEntry":false'
    )
    workspace.closeSettings()
    await nextTick()

    const sidebarAfter = wrapper.findComponent(BaseSidebar)
    expect(sidebarAfter.findAll('.workspace-label').map((node) => node.text())).toEqual(['回收站'])

    // The unified CreateBaseModal still exposes every template even when the sidebar entry is hidden.
    await runPaletteCommand('新建 Base')
    await nextTick()
    const modal = document.querySelector('.create-base-modal')
    expect(modal).not.toBeNull()
    expect(modal?.textContent).toContain('空白创建')
    expect(modal?.textContent).toContain('从模板创建')
    const templateModeButton = document.querySelector<HTMLButtonElement>(
      '.create-base-modal .mode-option[data-mode="template"]'
    )
    templateModeButton?.click()
    await flushPromises()
    const items = Array.from(
      document.querySelectorAll<HTMLElement>('.create-base-modal .template-list-item')
    )
    expect(items).toHaveLength(4)
    const text = items.map((item) => item.textContent ?? '').join(' ')
    for (const template of STARTER_TEMPLATE_SUMMARIES_FIXTURE) {
      expect(text).toContain(template.name)
    }

    // Close and check the palette template command falls back to the modal in template mode.
    document.querySelector<HTMLButtonElement>('.create-base-modal .footer-button.secondary')?.click()
    await nextTick()
    expect(document.querySelector('.create-base-modal')).toBeNull()

    await runPaletteCommand('打开模板库')
    await nextTick()
    const reopened = document.querySelector('.create-base-modal')
    expect(reopened).not.toBeNull()
    expect(
      reopened?.querySelector('.mode-option[data-mode="template"]')?.getAttribute('aria-pressed')
    ).toBe('true')
  })

  it('opens CreateBaseModal from a template card, instantiates the template and selects the new Base', async () => {
    const wrapper = mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    fakeApi.listBases.mockResolvedValue([oldBase, newBase])

    const sidebar = wrapper.findComponent(BaseSidebar)
    await sidebar
      .findAll('.workspace-row')
      .find((row) => row.text().includes('模板库'))!
      .trigger('click')
    await flushPromises()
    await wrapper
      .find('.template-card[data-template-id="crm-pipeline"] .template-use-button')
      .trigger('click')
    await nextTick()
    await flushPromises()

    const modal = document.querySelector('.create-base-modal')
    expect(modal).not.toBeNull()
    expect(
      modal?.querySelector('.mode-option[data-mode="template"]')?.getAttribute('aria-pressed')
    ).toBe('true')
    const selectedTemplate = modal?.querySelector(
      '.template-list-item[data-template-id="crm-pipeline"]'
    )
    expect(selectedTemplate?.getAttribute('aria-selected')).toBe('true')
    expect(modal?.querySelector('.template-preview')?.textContent).toContain('客户公司')

    const nameInput = modal?.querySelector<HTMLInputElement>(
      '.template-form-row input[aria-label="Base 名称"]'
    )
    expect(nameInput?.value).toBe('CRM 客户与商机管理')
    nameInput!.value = '我的客户库'
    nameInput!.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    const checkbox = modal?.querySelector<HTMLInputElement>(
      '.sample-checkbox input[type="checkbox"]'
    )
    expect(checkbox?.checked).toBe(true)
    modal?.querySelector<HTMLButtonElement>('.footer-button.primary')?.click()
    await flushPromises()

    expect(fakeApi.instantiateStarterTemplate).toHaveBeenCalledWith({
      templateId: 'crm-pipeline',
      displayName: '我的客户库',
      includeSampleRecords: true
    })
    expect(document.querySelector('.create-base-modal')).toBeNull()
    expect(workspace.activeModule).toBe('records')
    expect(workspace.activeBaseId).toBe(newBase.baseId)
    expect(workspace.activeTableId).toBe(newTable.tableId)
    expect(workspace.bases.map((base) => base.baseId)).toEqual(['base_1', 'base_2'])
    expect(wrapper.find('.shell-banner.success').text()).toContain('我的客户库')
  })

  it('keeps template creation available from the empty workspace entry', async () => {
    fakeApi.listBases.mockResolvedValue([])
    fakeApi.getBaseSchema.mockResolvedValue(null as unknown as BaseSchemaSnapshot)
    const wrapper = mountApp()
    await flushPromises()
    const createFirst = wrapper
      .findAll('button')
      .find((button) => button.text().includes('创建首个 Base'))
    expect(createFirst).toBeDefined()
    await createFirst!.trigger('click')
    await nextTick()
    const modal = document.querySelector('.create-base-modal')
    expect(modal).not.toBeNull()
    expect(modal?.textContent).toContain('空白创建')
    expect(modal?.textContent).toContain('从模板创建')
  })

  it('keeps RightInspectorPane mounted with display none and preserves dirty drafts while browsing templates', async () => {
    const wrapper = mountApp()
    await flushPromises()
    const inspector = useInspectorStore()
    inspector.openRecord('rec_1')
    inspector.setRecordDirty(true)
    expect(inspectorStubStats.mounts).toBe(1)
    expect(inspectorStubStats.unmounts).toBe(0)

    const sidebar = wrapper.findComponent(BaseSidebar)
    await sidebar
      .findAll('.workspace-row')
      .find((row) => row.text().includes('模板库'))!
      .trigger('click')
    await flushPromises()

    const pane = document.querySelector<HTMLElement>('.right-inspector-pane-stub')
    expect(pane).not.toBeNull()
    expect(pane?.style.display).toBe('none')
    expect(inspectorStubStats.mounts).toBe(1)
    expect(inspectorStubStats.unmounts).toBe(0)
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.selectedRecordId).toBe('rec_1')

    await sidebar.find('.table-row').trigger('click')
    await flushPromises()
    expect(window.getComputedStyle(pane!).display).not.toBe('none')
    expect(inspectorStubStats.unmounts).toBe(0)
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.selectedRecordId).toBe('rec_1')
    wrapper.unmount()
  })

  it('gates Base switches on dirty drafts from the sidebar and command palette', async () => {
    fakeApi.listBases.mockResolvedValue([oldBase, newBase])
    const wrapper = mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    expect(workspace.activeBaseId).toBe(oldBase.baseId)
    inspector.openRecord('rec_1')
    inspector.setRecordDirty(true)
    const schemaCallsBefore = fakeApi.getBaseSchema.mock.calls.length
    const sidebar = wrapper.findComponent(BaseSidebar)

    sidebar.vm.$emit('select-base', newBase.baseId)
    await nextTick()
    expect(document.querySelector('.discard-draft-modal')).not.toBeNull()
    expect(document.querySelector('.discard-draft-copy')?.textContent).toContain(
      '当前记录有未保存的修改，继续将丢弃这些修改，是否继续？'
    )
    document.querySelector<HTMLButtonElement>('.discard-draft-cancel')?.click()
    await nextTick()
    expect(workspace.activeBaseId).toBe(oldBase.baseId)
    expect(inspector.recordDirty).toBe(true)
    expect(fakeApi.getBaseSchema).toHaveBeenCalledTimes(schemaCallsBefore)

    sidebar.vm.$emit('select-base', newBase.baseId)
    await nextTick()
    document.querySelector<HTMLButtonElement>('.discard-draft-confirm')?.click()
    await flushPromises()
    expect(workspace.activeBaseId).toBe(newBase.baseId)
    expect(inspector.recordDirty).toBe(false)
    expect(fakeApi.getBaseSchema).toHaveBeenCalledWith(newBase.baseId)

    // CommandPalette base switches go through the same dirty-draft gate.
    inspector.openRecord('rec_2')
    inspector.setRecordDirty(true)
    await runPaletteCommand('切换 Base · 产品')
    await nextTick()
    expect(document.querySelector('.discard-draft-modal')).not.toBeNull()
    document.querySelector<HTMLButtonElement>('.discard-draft-cancel')?.click()
    await nextTick()
    expect(workspace.activeBaseId).toBe(newBase.baseId)
    expect(inspector.recordDirty).toBe(true)
    wrapper.unmount()
  })

  it('gates template Base creation on dirty drafts with cancel and confirm paths', async () => {
    const wrapper = mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    inspector.openRecord('rec_1')
    inspector.setRecordDirty(true)
    fakeApi.listBases.mockResolvedValue([oldBase, newBase])

    const sidebar = wrapper.findComponent(BaseSidebar)
    await sidebar
      .findAll('.workspace-row')
      .find((row) => row.text().includes('模板库'))!
      .trigger('click')
    await flushPromises()
    await wrapper
      .find('.template-card[data-template-id="crm-pipeline"] .template-use-button')
      .trigger('click')
    await nextTick()
    await flushPromises()

    document.querySelector<HTMLButtonElement>('.create-base-modal .footer-button.primary')?.click()
    await nextTick()
    expect(fakeApi.instantiateStarterTemplate).not.toHaveBeenCalled()
    expect(document.querySelector('.discard-draft-modal')).not.toBeNull()
    document.querySelector<HTMLButtonElement>('.discard-draft-cancel')?.click()
    await nextTick()
    expect(fakeApi.instantiateStarterTemplate).not.toHaveBeenCalled()
    expect(document.querySelector('.create-base-modal')).not.toBeNull()
    expect(inspector.recordDirty).toBe(true)

    document.querySelector<HTMLButtonElement>('.create-base-modal .footer-button.primary')?.click()
    await nextTick()
    document.querySelector<HTMLButtonElement>('.discard-draft-confirm')?.click()
    await flushPromises()
    expect(fakeApi.instantiateStarterTemplate).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.create-base-modal')).toBeNull()
    expect(workspace.activeBaseId).toBe(newBase.baseId)
    expect(inspector.recordDirty).toBe(false)
    wrapper.unmount()
  })

  it('gates blank Base creation on dirty drafts with cancel and confirm paths', async () => {
    const wrapper = mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    inspector.openRecord('rec_1')
    inspector.setRecordDirty(true)
    fakeApi.createBase.mockResolvedValue(newBase)

    await runPaletteCommand('新建 Base')
    await nextTick()
    const input = document.querySelector<HTMLInputElement>(
      '.create-base-modal input[aria-label="Base 名称"]'
    )!
    input.value = '空白 Base'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    document.querySelector<HTMLButtonElement>('.create-base-modal .footer-button.primary')?.click()
    await nextTick()
    expect(fakeApi.createBase).not.toHaveBeenCalled()
    expect(document.querySelector('.discard-draft-modal')).not.toBeNull()
    document.querySelector<HTMLButtonElement>('.discard-draft-cancel')?.click()
    await nextTick()
    expect(fakeApi.createBase).not.toHaveBeenCalled()
    expect(document.querySelector('.create-base-modal')).not.toBeNull()
    expect(inspector.recordDirty).toBe(true)

    document.querySelector<HTMLButtonElement>('.create-base-modal .footer-button.primary')?.click()
    await nextTick()
    document.querySelector<HTMLButtonElement>('.discard-draft-confirm')?.click()
    await flushPromises()
    expect(fakeApi.createBase).toHaveBeenCalledWith({ displayName: '空白 Base' })
    expect(document.querySelector('.create-base-modal')).toBeNull()
    expect(workspace.activeBaseId).toBe(newBase.baseId)
    expect(inspector.recordDirty).toBe(false)
    wrapper.unmount()
  })

  it('closes CreateBaseModal after committing a template Base even if listBases refresh fails', async () => {
    const wrapper = mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    const sidebar = wrapper.findComponent(BaseSidebar)
    await sidebar
      .findAll('.workspace-row')
      .find((row) => row.text().includes('模板库'))!
      .trigger('click')
    await flushPromises()
    await wrapper
      .find('.template-card[data-template-id="crm-pipeline"] .template-use-button')
      .trigger('click')
    await nextTick()
    await flushPromises()

    fakeApi.listBases.mockRejectedValue(new Error('刷新 Base 列表失败'))
    document.querySelector<HTMLButtonElement>('.create-base-modal .footer-button.primary')?.click()
    await flushPromises()

    expect(fakeApi.instantiateStarterTemplate).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.create-base-modal')).toBeNull()
    expect(workspace.bases.some((base) => base.baseId === newBase.baseId)).toBe(true)
    expect(workspace.activeBaseId).toBe(newBase.baseId)
    expect(wrapper.find('.shell-banner.error').exists()).toBe(true)
    wrapper.unmount()
  })

  it('preserves recordDirty and the draft when confirmed template creation fails', async () => {
    const wrapper = mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    inspector.openRecord('rec_1')
    inspector.setRecordDirty(true)
    fakeApi.listBases.mockResolvedValue([oldBase, newBase])
    fakeApi.instantiateStarterTemplate.mockRejectedValue(new Error('模板创建失败'))

    const sidebar = wrapper.findComponent(BaseSidebar)
    await sidebar
      .findAll('.workspace-row')
      .find((row) => row.text().includes('模板库'))!
      .trigger('click')
    await flushPromises()
    await wrapper
      .find('.template-card[data-template-id="crm-pipeline"] .template-use-button')
      .trigger('click')
    await nextTick()
    await flushPromises()

    document.querySelector<HTMLButtonElement>('.create-base-modal .footer-button.primary')?.click()
    await nextTick()
    document.querySelector<HTMLButtonElement>('.discard-draft-confirm')?.click()
    await flushPromises()

    expect(fakeApi.instantiateStarterTemplate).toHaveBeenCalledTimes(1)
    expect(workspace.activeBaseId).toBe(oldBase.baseId)
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.selectedRecordId).toBe('rec_1')
    expect(document.querySelector('.create-base-modal')).not.toBeNull()
    expect(document.querySelector('.create-base-error')?.textContent).toContain('模板创建失败')

    // A subsequent Base switch still goes through the dirty-draft guard.
    sidebar.vm.$emit('select-base', newBase.baseId)
    await nextTick()
    expect(document.querySelector('.discard-draft-modal')).not.toBeNull()
    document.querySelector<HTMLButtonElement>('.discard-draft-cancel')?.click()
    await nextTick()
    expect(workspace.activeBaseId).toBe(oldBase.baseId)
    expect(inspector.recordDirty).toBe(true)
    wrapper.unmount()
  })

  it('preserves recordDirty and the draft when confirmed blank creation fails', async () => {
    const wrapper = mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    inspector.openRecord('rec_1')
    inspector.setRecordDirty(true)
    fakeApi.createBase.mockRejectedValue(new Error('创建 Base 失败'))

    await runPaletteCommand('新建 Base')
    await nextTick()
    const input = document.querySelector<HTMLInputElement>(
      '.create-base-modal input[aria-label="Base 名称"]'
    )!
    input.value = '空白失败'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    document.querySelector<HTMLButtonElement>('.create-base-modal .footer-button.primary')?.click()
    await nextTick()
    document.querySelector<HTMLButtonElement>('.discard-draft-confirm')?.click()
    await flushPromises()

    expect(fakeApi.createBase).toHaveBeenCalledTimes(1)
    expect(workspace.activeBaseId).toBe(oldBase.baseId)
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.selectedRecordId).toBe('rec_1')
    expect(document.querySelector('.create-base-modal')).not.toBeNull()
    expect(document.querySelector('.create-base-error')?.textContent).toContain('创建 Base 失败')

    // Retrying the creation still prompts because the draft is still dirty.
    document.querySelector<HTMLButtonElement>('.create-base-modal .footer-button.primary')?.click()
    await nextTick()
    expect(document.querySelector('.discard-draft-modal')).not.toBeNull()
    expect(fakeApi.createBase).toHaveBeenCalledTimes(1)
    document.querySelector<HTMLButtonElement>('.discard-draft-cancel')?.click()
    await nextTick()
    expect(workspace.activeBaseId).toBe(oldBase.baseId)
    expect(inspector.recordDirty).toBe(true)
    wrapper.unmount()
  })

  it('still gates unrelated Base switches while a confirmed creation is in flight', async () => {
    fakeApi.listBases.mockResolvedValue([oldBase, newBase])
    const wrapper = mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    inspector.openRecord('rec_1')
    inspector.setRecordDirty(true)

    let resolveInstantiate!: (value: {
      base: CatalogBase
      tables: CatalogTable[]
      primaryTableId: string
      createdRecordCount: number
    }) => void
    const instantiatePromise = new Promise<{
      base: CatalogBase
      tables: CatalogTable[]
      primaryTableId: string
      createdRecordCount: number
    }>((resolve) => {
      resolveInstantiate = resolve
    })
    fakeApi.instantiateStarterTemplate.mockReturnValue(instantiatePromise)

    const sidebar = wrapper.findComponent(BaseSidebar)
    await sidebar
      .findAll('.workspace-row')
      .find((row) => row.text().includes('模板库'))!
      .trigger('click')
    await flushPromises()
    await wrapper
      .find('.template-card[data-template-id="crm-pipeline"] .template-use-button')
      .trigger('click')
    await nextTick()
    await flushPromises()

    document.querySelector<HTMLButtonElement>('.create-base-modal .footer-button.primary')?.click()
    await nextTick()
    document.querySelector<HTMLButtonElement>('.discard-draft-confirm')?.click()
    await flushPromises()

    expect(fakeApi.instantiateStarterTemplate).toHaveBeenCalledTimes(1)
    expect(inspector.recordDirty).toBe(true)
    expect(workspace.activeBaseId).toBe(oldBase.baseId)

    // The unrelated Base switch must still be gated while the create is in flight.
    await runPaletteCommand('切换 Base · 我的客户库')
    await nextTick()
    expect(document.querySelector('.discard-draft-modal')).not.toBeNull()
    expect(workspace.activeBaseId).toBe(oldBase.baseId)
    expect(inspector.recordDirty).toBe(true)
    document.querySelector<HTMLButtonElement>('.discard-draft-cancel')?.click()
    await nextTick()
    expect(workspace.activeBaseId).toBe(oldBase.baseId)
    expect(inspector.recordDirty).toBe(true)

    resolveInstantiate({
      base: newBase,
      tables: [newTable],
      primaryTableId: newTable.tableId,
      createdRecordCount: 23
    })
    await flushPromises()
    expect(document.querySelector('.create-base-modal')).toBeNull()
    expect(workspace.activeBaseId).toBe(newBase.baseId)
    expect(workspace.activeTableId).toBe(newTable.tableId)
    expect(inspector.recordDirty).toBe(false)
    wrapper.unmount()
  })
})
