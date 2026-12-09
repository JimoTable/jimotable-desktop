// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import { Modal as ArcoModal } from '@arco-design/web-vue'
import App from './App.vue'
import { useWorkspaceStore } from './stores/workspace-store'

const { fakeApi, openAddRecordSpy } = vi.hoisted(() => ({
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
  openAddRecordSpy: vi.fn(),
}))

vi.mock('./api/runtime-transport', () => ({ runtimeApi: fakeApi }))

vi.mock('./components/BaseSidebar.vue', async () => {
  const { defineComponent } = await import('vue')
  return {
    default: defineComponent({
      name: 'BaseSidebar',
      setup: () => () => null,
    }),
  }
})

vi.mock('./components/RightInspectorPane.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'RightInspectorPane', setup: () => () => null }) }
})

vi.mock('./views/RecordsWorkspaceView.vue', () => ({
  default: {
    name: 'RecordsWorkspaceView',
    setup: () => ({ openAddRecord: openAddRecordSpy }),
    render: () => null,
  },
}))

vi.mock('./views/TrashWorkspaceView.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'TrashWorkspaceView', setup: () => () => null }) }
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
        onClick: () => emit('change', !props.modelValue),
      })
  },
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
          emit('update:modelValue', (event.target as HTMLInputElement).value),
        onKeydown: (event: KeyboardEvent) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            emit('press-enter', event)
          }
        },
      })
  },
})

const ModalStub = defineComponent({
  name: 'ModalStub',
  props: { visible: Boolean, onBeforeOk: Function },
  emits: ['update:visible'],
  setup(props, { emit, slots }) {
    return () =>
      props.visible
        ? h('div', { role: 'dialog', class: 'modal-stub' }, [
            ...(slots.default?.() ?? []),
            h(
              'button',
              {
                type: 'button',
                class: 'modal-ok',
                onClick: async () => {
                  const beforeOk = props.onBeforeOk as
                    | (() => boolean | Promise<boolean>)
                    | undefined
                  const ok = beforeOk ? await beforeOk() : true
                  if (ok) {
                    emit('update:visible', false)
                  }
                },
              },
              'OK'
            ),
          ])
        : null
  },
})

const components = {
  'a-switch': SwitchStub,
  'a-modal': ModalStub,
  'a-input': InputStub,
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

let mounted: VueWrapper | null = null

function mountApp(options: { realModal?: boolean } = {}): VueWrapper {
  mounted = mount(App, {
    attachTo: document.body,
    global: {
      components: options.realModal
        ? { 'a-modal': ArcoModal, 'a-switch': SwitchStub, 'a-input': InputStub }
        : components,
    },
  })
  return mounted
}

function isEffectivelyVisible(element: HTMLElement): boolean {
  let node: HTMLElement | null = element
  while (node) {
    if (node.hidden) {
      return false
    }
    const style = window.getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false
    }
    node = node.parentElement
  }
  return true
}

function countVisibleModalComponents(wrapper: VueWrapper): number {
  return wrapper
    .findAllComponents(ArcoModal)
    .filter((modal) => modal.props('visible') === true).length
}

function isVisibleArcoDialog(wrapper: HTMLElement): boolean {
  if (!wrapper.classList.contains('arco-modal-wrapper')) {
    return isEffectivelyVisible(wrapper)
  }
  // Match App.vue: the wrapper stays laid out during Arco's leave transition while the
  // inner modal already hides, so the wrapper itself is not a reliable visibility signal.
  const dialog = wrapper.querySelector<HTMLElement>('.arco-modal')
  return dialog ? isEffectivelyVisible(dialog) : false
}

function countVisibleArcoDialogs(): number {
  return Array.from(document.querySelectorAll<HTMLElement>('.arco-modal-wrapper')).filter(
    (element) => isVisibleArcoDialog(element)
  ).length
}

function dispatchEscape(): void {
  // Dispatch on body so the event bubbles through documentElement (where Arco binds) to window.
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  )
}

function dispatchPrimaryShortcut(key: string, init: KeyboardEventInit = {}): void {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...init })
  )
}

async function seedWorkspace(): Promise<void> {
  await flushPromises()
  const workspace = useWorkspaceStore()
  workspace.bases = [
    {
      baseId: 'base_1',
      displayName: '产品',
      schemaVersion: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ]
  workspace.activeBaseId = 'base_1'
  workspace.activeTableId = 'tbl_1'
  await nextTick()
}

async function runPaletteCommand(query: string): Promise<void> {
  dispatchPrimaryShortcut('k')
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
  openAddRecordSpy.mockReset()
  for (const mock of Object.values(fakeApi)) {
    mock.mockReset()
  }
  fakeApi.getRuntimeStatus.mockResolvedValue(statusSnapshot())
  fakeApi.listBases.mockResolvedValue([])
  fakeApi.getBaseSchema.mockResolvedValue(null)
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

describe('App settings interactions', () => {
  it('does not close Settings on Escape while a dialog is open in the DOM', async () => {
    const wrapper = mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    workspace.openSettings()
    await nextTick()
    expect(wrapper.find('.settings-view-shell').exists()).toBe(true)

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.appendChild(dialog)

    dispatchEscape()
    await nextTick()
    expect(workspace.settingsOpen).toBe(true)

    dialog.remove()
    dispatchEscape()
    await nextTick()
    expect(workspace.settingsOpen).toBe(false)
  })

  it('keeps Settings open while the general-section backup modal is open', async () => {
    const wrapper = mountApp()
    await flushPromises()
    const workspace = useWorkspaceStore()
    workspace.openSettings('general')
    await nextTick()

    const exportButton = wrapper
      .findAll('button.settings-action')
      .find((button) => button.text().includes('导出备份'))
    expect(exportButton).toBeDefined()
    await exportButton?.trigger('click')
    await nextTick()
    expect(wrapper.find('.modal-stub').exists()).toBe(true)

    dispatchEscape()
    await nextTick()
    expect(workspace.settingsOpen).toBe(true)

    // Even without the DOM fallback the tracked overlay state must hold the page open.
    document.querySelector('.modal-stub')?.removeAttribute('role')
    dispatchEscape()
    await nextTick()
    expect(workspace.settingsOpen).toBe(true)

    await wrapper.find('input[aria-label="备份文件路径"]').setValue('/tmp/workspace.jimo.sqlite')
    await wrapper.find('input[aria-label="备份文件路径"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(fakeApi.exportWorkspaceBackup).toHaveBeenCalledWith('/tmp/workspace.jimo.sqlite')
    expect(wrapper.find('.modal-stub').exists()).toBe(false)

    dispatchEscape()
    await nextTick()
    expect(workspace.settingsOpen).toBe(false)
  })

  it('closes Settings and opens the record drawer for the new-record command', async () => {
    const wrapper = mountApp()
    await seedWorkspace()
    const workspace = useWorkspaceStore()
    workspace.openSettings()
    await nextTick()
    expect(wrapper.find('.settings-view-shell').exists()).toBe(true)

    await runPaletteCommand('新增记录')
    await nextTick()

    expect(workspace.settingsOpen).toBe(false)
    expect(wrapper.find('.settings-view-shell').exists()).toBe(false)
    expect(openAddRecordSpy).toHaveBeenCalledTimes(1)
  })

  it('closes Settings and switches modules for the palette module command', async () => {
    const wrapper = mountApp()
    await seedWorkspace()
    const workspace = useWorkspaceStore()
    workspace.openSettings()
    await nextTick()

    await runPaletteCommand('回收站')
    await nextTick()

    expect(workspace.settingsOpen).toBe(false)
    expect(workspace.activeModule).toBe('trash')
    expect(fakeApi.listTrashTables).toHaveBeenCalledWith('base_1')
    expect(wrapper.exists()).toBe(true)
  })

  it('closes Settings on Escape when only hidden Arco modal containers exist', async () => {
    mountApp({ realModal: true })
    await flushPromises()
    const workspace = useWorkspaceStore()
    workspace.openSettings()
    await nextTick()

    // App always mounts four closed modals; their hidden containers must not block Escape.
    expect(document.querySelectorAll('.arco-modal-container').length).toBeGreaterThan(0)
    expect(countVisibleArcoDialogs()).toBe(0)

    dispatchEscape()
    await nextTick()
    expect(workspace.settingsOpen).toBe(false)
  })

  it('closes only the backup modal on the first Escape with a real Arco Modal', async () => {
    const wrapper = mountApp({ realModal: true })
    await flushPromises()
    const workspace = useWorkspaceStore()
    workspace.openSettings('general')
    await nextTick()

    const exportButton = wrapper
      .findAll('button.settings-action')
      .find((button) => button.text().includes('导出备份'))
    expect(exportButton).toBeDefined()
    await exportButton?.trigger('click')
    await nextTick()
    await flushPromises()
    expect(countVisibleModalComponents(wrapper)).toBe(1)

    dispatchEscape()
    await flushPromises()
    expect(workspace.settingsOpen).toBe(true)
    expect(countVisibleModalComponents(wrapper)).toBe(0)

    // Let Arco's leave transition finish so the wrapper is truly hidden before the next Escape.
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(countVisibleArcoDialogs()).toBe(0)

    dispatchEscape()
    await nextTick()
    expect(workspace.settingsOpen).toBe(false)
  })

  it('clears the overlay flag when navigating sections while the backup modal is open', async () => {
    const wrapper = mountApp({ realModal: true })
    await flushPromises()
    const workspace = useWorkspaceStore()
    workspace.openSettings('general')
    await nextTick()

    const exportButton = wrapper
      .findAll('button.settings-action')
      .find((button) => button.text().includes('导出备份'))
    await exportButton?.trigger('click')
    await nextTick()
    await flushPromises()
    expect(countVisibleArcoDialogs()).toBe(1)

    await runPaletteCommand('局域网与 API')
    await nextTick()
    await flushPromises()

    expect(workspace.activeSettingsSection).toBe('network')
    expect(wrapper.find('.settings-breadcrumb').text()).toContain('局域网与 API')
    expect(countVisibleArcoDialogs()).toBe(0)

    dispatchEscape()
    await nextTick()
    expect(workspace.settingsOpen).toBe(false)
  })

  it('ignores the Command key as a primary modifier on non-Mac platforms', async () => {
    mountApp()
    await flushPromises()
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })
    )
    await nextTick()
    expect(document.querySelector('.palette-input')).toBeNull()
  })
})
