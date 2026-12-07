// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { DEFAULT_APPEARANCE_SETTINGS } from '@shared/appearance/appearance-settings-types'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import { presetsForBase } from '../../appearance/theme-preset-catalog'
import {
  SETTINGS_CATALOG_ITEMS,
  type SettingsCatalogItem,
} from './settings-navigation-catalog'
import SettingsView from './SettingsView.vue'

const { fakeApi } = vi.hoisted(() => ({
  fakeApi: {
    getRuntimeStatus: vi.fn(),
    updateAccessConfig: vi.fn(),
    injectMcpClientConfig: vi.fn(),
    removeMcpClientConfig: vi.fn(),
    exportWorkspaceBackup: vi.fn(),
    importWorkspaceBackup: vi.fn(),
  },
}))

vi.mock('../../api/runtime-transport', () => ({ runtimeApi: fakeApi }))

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

function statusSnapshot(overrides: Partial<RuntimeStatusSnapshot> = {}): RuntimeStatusSnapshot {
  const base: RuntimeStatusSnapshot = {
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
    mcpClients: [
      {
        agentId: 'claude-code',
        displayName: 'Claude Code',
        configPath: '/home/user/.claude.json',
        configFileExists: true,
        installed: true,
      },
      {
        agentId: 'cursor',
        displayName: 'Cursor',
        configPath: '/home/user/.cursor/mcp.json',
        configFileExists: true,
        installed: false,
      },
    ],
  }
  return { ...base, ...overrides }
}

const components = {
  'a-switch': SwitchStub,
  'a-modal': ModalStub,
  'a-input': InputStub,
}

interface MountOverrides {
  runtimeStatus?: RuntimeStatusSnapshot
  isElectron?: boolean
  exportBackup?: (destination: string) => Promise<void>
  importBackup?: (source: string) => Promise<void>
}

function mountView(overrides: MountOverrides = {}, listeners: Record<string, unknown> = {}) {
  const updateAppearance = vi.fn()
  const exportBackup = overrides.exportBackup ?? vi.fn().mockResolvedValue(undefined)
  const importBackup = overrides.importBackup ?? vi.fn().mockResolvedValue(undefined)
  const wrapper = mount(SettingsView, {
    attachTo: document.body,
    attrs: listeners,
    props: {
      settings: { ...DEFAULT_APPEARANCE_SETTINGS },
      lightPresets: presetsForBase('light'),
      darkPresets: presetsForBase('dark'),
      updateAppearance,
      runtimeStatus: overrides.runtimeStatus ?? statusSnapshot(),
      isElectron: overrides.isElectron ?? true,
      activeSection: 'appearance',
      exportBackup,
      importBackup,
    },
    global: { components },
  })
  return { wrapper, updateAppearance, exportBackup, importBackup }
}

const SECTION_NAV_LABELS: Record<SettingsCatalogItem['sectionId'], string> = {
  appearance: '外观',
  general: '通用与桌面',
  mcp: 'AI 智能体 MCP',
  network: '局域网与 API',
  storage: '数据与存储',
}

function navItem(wrapper: VueWrapper, label: string) {
  const item = wrapper
    .findAll('.settings-nav-item')
    .find((candidate) => candidate.text().includes(label))
  if (!item) {
    throw new Error(`settings nav item not found: ${label}`)
  }
  return item
}

function visibleBanner(wrapper: VueWrapper, tone: 'error' | 'success'): string {
  return wrapper
    .findAll(`.settings-banner.${tone}, .section-banner.${tone}`)
    .map((banner) => banner.text())
    .join(' ')
}

async function openBackupModal(wrapper: VueWrapper): Promise<void> {
  await navItem(wrapper, SECTION_NAV_LABELS.general).trigger('click')
  await wrapper.find('button.settings-action').trigger('click')
  await nextTick()
}

beforeEach(() => {
  document.body.innerHTML = ''
  for (const mock of Object.values(fakeApi)) {
    mock.mockReset()
  }
  fakeApi.getRuntimeStatus.mockResolvedValue(statusSnapshot())
  fakeApi.updateAccessConfig.mockResolvedValue(statusSnapshot())
  fakeApi.injectMcpClientConfig.mockResolvedValue({ ok: true })
  fakeApi.removeMcpClientConfig.mockResolvedValue({ ok: true })
})

describe('SettingsView', () => {
  it('switches sections and keeps the breadcrumb in sync', async () => {
    const selectSection = vi.fn()
    const { wrapper } = mountView({}, { onSelectSection: selectSection })
    expect(wrapper.find('.settings-breadcrumb').text()).toContain('外观')
    expect(wrapper.text()).toContain('主题模式')

    await navItem(wrapper, '局域网与 API').trigger('click')
    expect(selectSection).toHaveBeenCalledWith('network')
    expect(wrapper.find('.settings-breadcrumb').text()).toContain('局域网与 API')
    expect(wrapper.text()).toContain('监听端口')

    await navItem(wrapper, '数据与存储').trigger('click')
    expect(wrapper.find('.settings-breadcrumb').text()).toContain('数据与存储')
    expect(wrapper.text()).toContain('SQLite 数据库文件')
    wrapper.unmount()
  })

  it('filters the settings catalog and jumps to the matched anchor', async () => {
    const selectSection = vi.fn()
    const { wrapper } = mountView({}, { onSelectSection: selectSection })
    const input = wrapper.find<HTMLInputElement>('.settings-search-input')
    await input.setValue('端口')
    await nextTick()

    const results = wrapper.findAll('.settings-result')
    expect(results.length).toBeGreaterThan(0)
    expect(results[0]?.text()).toContain('监听端口')

    await results[0]?.trigger('click')
    await flushPromises()

    expect(selectSection).toHaveBeenCalledWith('network')
    expect(wrapper.find('.settings-breadcrumb').text()).toContain('局域网与 API')
    const anchor = document.getElementById('setting-http-port')
    expect(anchor).not.toBeNull()
    expect(anchor?.classList.contains('settings-anchor-highlight')).toBe(true)
    wrapper.unmount()
  })

  it('maps every catalog anchor to a rendered element or its fallback', async () => {
    const { wrapper } = mountView()
    for (const item of SETTINGS_CATALOG_ITEMS) {
      await navItem(wrapper, SECTION_NAV_LABELS[item.sectionId]).trigger('click')
      await nextTick()
      const target =
        document.getElementById(item.anchorId) ??
        (item.fallbackAnchorId ? document.getElementById(item.fallbackAnchorId) : null)
      expect(target, `${item.key} -> ${item.anchorId}`).not.toBeNull()
    }
    wrapper.unmount()
  })

  it('falls back to the controlling row for hidden dependent anchors', async () => {
    const { wrapper } = mountView()
    const input = wrapper.find<HTMLInputElement>('.settings-search-input')

    await input.setValue('侧栏主色调')
    await nextTick()
    await wrapper.findAll('.settings-result')[0]?.trigger('click')
    await flushPromises()
    expect(
      document.getElementById('setting-left-sidebar-mode')?.classList.contains(
        'settings-anchor-highlight'
      )
    ).toBe(true)

    await input.setValue('静态访问口令')
    await nextTick()
    await wrapper.findAll('.settings-result')[0]?.trigger('click')
    await flushPromises()
    expect(
      document.getElementById('setting-lan-enabled')?.classList.contains(
        'settings-anchor-highlight'
      )
    ).toBe(true)
    wrapper.unmount()
  })

  it('links the search combobox to its active option and ignores IME Enter', async () => {
    const selectSection = vi.fn()
    const { wrapper } = mountView({}, { onSelectSection: selectSection })
    const input = wrapper.find<HTMLInputElement>('.settings-search-input')
    await input.setValue('mcp')
    await nextTick()

    expect(input.attributes('role')).toBe('combobox')
    expect(input.attributes('aria-autocomplete')).toBe('list')
    expect(input.attributes('aria-controls')).toBe('settings-search-results')
    expect(input.attributes('aria-expanded')).toBe('true')
    expect(input.attributes('aria-activedescendant')).toBe('settings-search-option-0')
    expect(document.getElementById('settings-search-option-0')?.getAttribute('role')).toBe('option')

    const scrollIntoView = vi.fn()
    const originalScrollIntoView = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'scrollIntoView'
    )
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    })
    await input.trigger('keydown', { key: 'ArrowDown' })
    expect(input.attributes('aria-activedescendant')).toBe('settings-search-option-1')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    if (originalScrollIntoView) {
      Object.defineProperty(Element.prototype, 'scrollIntoView', originalScrollIntoView)
    } else {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }

    const composing = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(composing, 'isComposing', { value: true })
    input.element.dispatchEvent(composing)
    await nextTick()
    expect(selectSection).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('clears the search on Escape before closing settings', async () => {
    const close = vi.fn()
    const { wrapper } = mountView({}, { onClose: close })
    const input = wrapper.find<HTMLInputElement>('.settings-search-input')
    await input.setValue('主题')
    await input.trigger('keydown', { key: 'Escape' })
    expect((input.element as HTMLInputElement).value).toBe('')
    expect(close).not.toHaveBeenCalled()

    await input.trigger('keydown', { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('updates theme mode, slot presets and left sidebar tint', async () => {
    const { wrapper, updateAppearance } = mountView()
    const themeGroup = wrapper.find('[role="radiogroup"][aria-label="主题模式"]')
    const darkOption = themeGroup
      .findAll('[role="radio"]')
      .find((option) => option.text() === '深色')
    await darkOption?.trigger('click')
    expect(updateAppearance).toHaveBeenCalledWith({ theme: 'dark' })

    await wrapper.find('[data-preset-id="catppuccin-latte"]').trigger('click')
    expect(updateAppearance).toHaveBeenCalledWith({ lightThemeId: 'catppuccin-latte' })

    await wrapper.find('[data-preset-id="dracula"]').trigger('click')
    expect(updateAppearance).toHaveBeenCalledWith({ darkThemeId: 'dracula' })

    const sidebarGroup = wrapper.find('[role="radiogroup"][aria-label="左侧边栏外观"]')
    const tintedOption = sidebarGroup
      .findAll('[role="radio"]')
      .find((option) => option.text() === '自定义着色')
    await tintedOption?.trigger('click')
    expect(updateAppearance).toHaveBeenCalledWith({ leftSidebarAppearanceMode: 'tinted' })

    await wrapper.setProps({
      settings: {
        ...DEFAULT_APPEARANCE_SETTINGS,
        leftSidebarAppearanceMode: 'tinted',
      },
    })
    const colorInput = wrapper.find<HTMLInputElement>('input[aria-label="侧栏主色调"]')
    await colorInput.setValue('#123456')
    expect(updateAppearance).toHaveBeenCalledWith({ leftSidebarTintColor: '#123456' })

    const range = wrapper.find<HTMLInputElement>('input[aria-label="侧栏着色混入强度"]')
    await range.setValue('24')
    expect(updateAppearance).toHaveBeenCalledWith({ leftSidebarTintOpacity: 0.24 })
    wrapper.unmount()
  })

  it('injects and removes MCP client configs', async () => {
    const { wrapper } = mountView()
    await navItem(wrapper, 'AI 智能体 MCP').trigger('click')

    const inject = wrapper.find('button[aria-label="注入 Cursor MCP 配置"]')
    expect(inject.exists()).toBe(true)
    await inject.trigger('click')
    await flushPromises()
    expect(fakeApi.injectMcpClientConfig).toHaveBeenCalledWith('cursor')

    const remove = wrapper.find('button[aria-label="移除 Claude Code MCP 配置"]')
    expect(remove.exists()).toBe(true)
    await remove.trigger('click')
    await flushPromises()
    expect(fakeApi.removeMcpClientConfig).toHaveBeenCalledWith('claude-code')
    wrapper.unmount()
  })

  it('applies port, LAN sharing, access key and tray keep-alive changes', async () => {
    const { wrapper } = mountView()
    await navItem(wrapper, '局域网与 API').trigger('click')

    const portInput = wrapper.find<HTMLInputElement>('input[aria-label="监听端口"]')
    await portInput.setValue('19420')
    await wrapper.find('button[aria-label="应用端口"]').trigger('click')
    await flushPromises()
    expect(fakeApi.updateAccessConfig).toHaveBeenCalledWith({ httpPort: 19420 })

    await wrapper.find('.switch-stub[aria-label="允许局域网设备访问"]').trigger('click')
    await flushPromises()
    expect(fakeApi.updateAccessConfig).toHaveBeenCalledWith({ lanEnabled: true })

    fakeApi.updateAccessConfig.mockClear()
    const lanStatus = statusSnapshot()
    lanStatus.accessConfig = { ...lanStatus.accessConfig, lanEnabled: true }
    await wrapper.setProps({ runtimeStatus: lanStatus })
    await wrapper.find('.switch-stub[aria-label="启用访问口令保护"]').trigger('click')
    await flushPromises()
    expect(fakeApi.updateAccessConfig).toHaveBeenCalledWith({ lanAccessKeyEnabled: false })

    fakeApi.updateAccessConfig.mockClear()
    await navItem(wrapper, '通用与桌面').trigger('click')
    await wrapper.find('.switch-stub[aria-label="关闭窗口时最小化到系统托盘"]').trigger('click')
    await flushPromises()
    expect(fakeApi.updateAccessConfig).toHaveBeenCalledWith({ trayKeepAlive: true })
    wrapper.unmount()
  })

  it('rejects malformed port values without calling the backend', async () => {
    const { wrapper } = mountView()
    await navItem(wrapper, '局域网与 API').trigger('click')
    const portInput = wrapper.find<HTMLInputElement>('input[aria-label="监听端口"]')

    for (const value of ['19420.7', '1e4', '18420abc']) {
      await portInput.setValue(value)
      await wrapper.find('button[aria-label="应用端口"]').trigger('click')
      await flushPromises()
    }

    expect(fakeApi.updateAccessConfig).not.toHaveBeenCalled()
    expect(visibleBanner(wrapper, 'error')).toContain('1024 – 65535')
    wrapper.unmount()
  })

  it('renders the port read-only in the browser workbench', async () => {
    const { wrapper } = mountView({ isElectron: false })
    await navItem(wrapper, '局域网与 API').trigger('click')

    expect(wrapper.find('input[aria-label="监听端口"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="应用端口"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="port-readonly"]').text()).toBe('18420')
    expect(wrapper.text()).toContain('只能在本机桌面客户端中修改')
    wrapper.unmount()
  })

  it('shows the real backup error and never a success notice on failure', async () => {
    const exportBackup = vi.fn().mockRejectedValue(new Error('备份写入失败'))
    const { wrapper } = mountView({ exportBackup })
    await openBackupModal(wrapper)

    await wrapper.find('input[aria-label="备份文件路径"]').setValue('/tmp/a.jimo.sqlite')
    await wrapper.find('input[aria-label="备份文件路径"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(exportBackup).toHaveBeenCalledWith('/tmp/a.jimo.sqlite')
    expect(visibleBanner(wrapper, 'error')).toContain('备份写入失败')
    expect(visibleBanner(wrapper, 'success')).toBe('')
    expect(wrapper.find('.modal-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('blocks an empty backup path and keeps the modal open', async () => {
    const { wrapper, exportBackup } = mountView()
    await openBackupModal(wrapper)

    await wrapper.find('.modal-ok').trigger('click')
    await flushPromises()

    expect(exportBackup).not.toHaveBeenCalled()
    expect(wrapper.find('.backup-error').text()).toContain('请输入备份文件路径')
    expect(wrapper.find('.modal-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('submits a valid backup path and shows one success notice', async () => {
    const { wrapper, exportBackup } = mountView()
    await openBackupModal(wrapper)

    await wrapper.find('input[aria-label="备份文件路径"]').setValue('/tmp/workspace.jimo.sqlite')
    await wrapper.find('input[aria-label="备份文件路径"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(exportBackup).toHaveBeenCalledWith('/tmp/workspace.jimo.sqlite')
    expect(visibleBanner(wrapper, 'success')).toContain('备份已导出')
    expect(wrapper.find('.modal-stub').exists()).toBe(false)
    wrapper.unmount()
  })

  it('disables backup controls in the remote LAN view', async () => {
    const { wrapper } = mountView({ runtimeStatus: statusSnapshot({ userDataDir: '' }) })
    await navItem(wrapper, SECTION_NAV_LABELS.general).trigger('click')
    const backupButtons = wrapper.findAll('button.settings-action')
    expect(backupButtons.length).toBeGreaterThanOrEqual(2)
    for (const button of backupButtons) {
      expect(button.attributes('disabled')).toBeDefined()
    }
    wrapper.unmount()
  })

  it('does not announce tray success when the backend rejects the update', async () => {
    const { wrapper } = mountView()
    fakeApi.updateAccessConfig.mockRejectedValue(new Error('托盘设置被拒绝'))
    await navItem(wrapper, SECTION_NAV_LABELS.general).trigger('click')
    await wrapper.find('.switch-stub[aria-label="关闭窗口时最小化到系统托盘"]').trigger('click')
    await flushPromises()

    expect(visibleBanner(wrapper, 'error')).toContain('托盘设置被拒绝')
    expect(visibleBanner(wrapper, 'success')).toBe('')
    wrapper.unmount()
  })

  it('labels shortcuts for the current platform', async () => {
    const { wrapper } = mountView()
    await navItem(wrapper, SECTION_NAV_LABELS.general).trigger('click')
    const text = wrapper.text()
    expect(text).toContain('Ctrl+K')
    expect(text).toContain('Ctrl+,')
    expect(text).toContain('Ctrl+\\')
    expect(text).not.toContain('⌘K')
    wrapper.unmount()
  })

  it('closes settings from the back button and the header close button', async () => {
    const close = vi.fn()
    const { wrapper } = mountView({}, { onClose: close })
    await wrapper.find('.settings-back').trigger('click')
    expect(close).toHaveBeenCalledTimes(1)

    await wrapper.find('button[aria-label="关闭设置"]').trigger('click')
    expect(close).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('shows the remote LAN read-only notice', async () => {
    const remoteStatus = statusSnapshot({ userDataDir: '' })
    const { wrapper } = mountView({ runtimeStatus: remoteStatus })
    const banner = wrapper
      .findAll('.settings-banner')
      .find((item) => item.text().includes('局域网'))
    expect(banner).toBeDefined()
    expect(banner?.text()).toContain('仅允许在本机客户端中调整')
    wrapper.unmount()
  })
})
