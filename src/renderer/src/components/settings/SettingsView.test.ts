// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { DEFAULT_APPEARANCE_SETTINGS } from '@shared/appearance/appearance-settings-types'
import type {
  CleanupStorageResult,
  DetectedMcpClientStatus,
  McpDiagnosticsReport,
  RuntimeStatusSnapshot,
  WorkspaceStorageStats,
} from '@shared/runtime-config/access-config-types'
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
    diagnoseMcpSetup: vi.fn(),
    exportWorkspaceBackup: vi.fn(),
    importWorkspaceBackup: vi.fn(),
    getStorageStats: vi.fn(),
    cleanupStorage: vi.fn(),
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
    mcpEnvironment: { ephemeralStdioPath: false, recommendedTransport: 'http' },
    mcpClients: [
      {
        agentId: 'claude-code',
        displayName: 'Claude Code',
        configPath: '/home/user/.claude.json',
        configFileExists: true,
        installed: true,
        installedTransport: 'stdio',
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

function diagnosticsReport(
  overrides: Partial<McpDiagnosticsReport> = {}
): McpDiagnosticsReport {
  return {
    generatedAt: '2026-01-01T00:00:00.000Z',
    overall: 'ok',
    httpProbe: {
      attempted: true,
      ok: true,
      url: 'http://127.0.0.1:18420/mcp',
      latencyMs: 42,
      serverName: 'jimotable',
    },
    stdioProbe: {
      command: 'jimotable',
      commandResolved: true,
      args: ['mcp'],
      ephemeralPath: false,
      userDataDir: '/tmp/jimo',
      userDataDirWritable: true,
    },
    clients: [],
    items: [
      {
        id: 'http-probe',
        severity: 'ok',
        title: 'HTTP MCP 握手正常',
        detail: 'http://127.0.0.1:18420/mcp 返回 jimotable，耗时 42ms。',
      },
    ],
    ...overrides,
  }
}

function storageStats(
  overrides: Partial<WorkspaceStorageStats> = {}
): WorkspaceStorageStats {
  return {
    sqliteBytes: 3 * 1024 * 1024,
    walBytes: 512 * 1024,
    shmBytes: 32 * 1024,
    attachmentCount: 3,
    attachmentBytes: 2 * 1024,
    orphanAttachmentCount: 1,
    orphanAttachmentBytes: 1024,
    protectedPendingAttachmentCount: 0,
    orphanGraceMinutes: 10,
    ...overrides,
  }
}

function cleanupResult(
  overrides: Partial<CleanupStorageResult> = {}
): CleanupStorageResult {
  return {
    purgedAttachmentCount: 1,
    reclaimedAttachmentBytes: 1024,
    vacuumed: false,
    sqliteBytesBefore: 3 * 1024 * 1024,
    sqliteBytesAfter: 3 * 1024 * 1024,
    walBytesBefore: 512 * 1024,
    walBytesAfter: 0,
    ...overrides,
  }
}

function mcpClientsFixture(): DetectedMcpClientStatus[] {
  return [
    {
      agentId: 'qwen-code',
      displayName: 'Qwen Code',
      configPath: '/home/user/.qwen/settings.json',
      configFileExists: false,
      installed: false,
      detected: false,
    },
    {
      agentId: 'dsh',
      displayName: 'DeepSeek Harness',
      configPath: '/home/user/.dsh/cordis.patch.yml',
      configFileExists: true,
      installed: true,
      detected: true,
    },
    {
      agentId: 'cursor',
      displayName: 'Cursor',
      configPath: '/home/user/.cursor/mcp.json',
      configFileExists: true,
      installed: false,
      detected: true,
    },
    {
      agentId: 'kimi-code',
      displayName: 'Kimi Code',
      configPath: '/home/user/.kimi-code/mcp.json',
      configFileExists: false,
      installed: false,
      detected: true,
    },
    {
      agentId: 'trae',
      displayName: 'Trae',
      configPath: '/home/user/.trae/mcp.json',
      configFileExists: false,
      installed: false,
      detected: false,
    },
  ]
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

function stubClipboardWriteText(): ReturnType<typeof vi.fn> {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  return writeText
}

function stubClipboardDenial(): void {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockRejectedValue(new Error('clipboard denied')) },
  })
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

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard')
})

beforeEach(() => {
  document.body.innerHTML = ''
  for (const mock of Object.values(fakeApi)) {
    mock.mockReset()
  }
  fakeApi.getRuntimeStatus.mockResolvedValue(statusSnapshot())
  fakeApi.updateAccessConfig.mockResolvedValue(statusSnapshot())
  fakeApi.injectMcpClientConfig.mockResolvedValue({ ok: true })
  fakeApi.removeMcpClientConfig.mockResolvedValue({ ok: true })
  fakeApi.diagnoseMcpSetup.mockResolvedValue(diagnosticsReport())
  fakeApi.getStorageStats.mockResolvedValue(storageStats())
  fakeApi.cleanupStorage.mockResolvedValue(cleanupResult())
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
    const themeRadios = themeGroup.findAll('[role="radio"]')
    const downEvent = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    })
    themeRadios[0]?.element.dispatchEvent(downEvent)
    await nextTick()
    expect(downEvent.defaultPrevented).toBe(true)
    expect(updateAppearance).toHaveBeenCalledWith({ theme: 'light' })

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
    expect(fakeApi.injectMcpClientConfig).toHaveBeenCalledWith('cursor', 'http')

    const remove = wrapper.find('button[aria-label="移除 Claude Code MCP 配置"]')
    expect(remove.exists()).toBe(true)
    await remove.trigger('click')
    await flushPromises()
    expect(fakeApi.removeMcpClientConfig).toHaveBeenCalledWith('claude-code')
    wrapper.unmount()
  })

  it('filters MCP clients by the detected tab and ranks configured clients first', async () => {
    const { wrapper } = mountView({
      runtimeStatus: statusSnapshot({ mcpClients: mcpClientsFixture() }),
    })
    await navItem(wrapper, SECTION_NAV_LABELS.mcp).trigger('click')
    await nextTick()

    const tablist = wrapper.find(
      '#settings-group-mcp-clients [role="tablist"][aria-label="MCP 客户端筛选"]'
    )
    expect(tablist.exists()).toBe(true)
    const tabs = wrapper.findAll('#settings-group-mcp-clients [role="tab"]')
    expect(tabs.map((tab) => tab.text())).toEqual(['全部 (5)', '已检测 (3)'])
    expect(tabs[0]?.attributes('aria-selected')).toBe('true')
    expect(tabs[1]?.attributes('aria-selected')).toBe('false')
    expect(tabs[0]?.attributes('aria-controls')).toBe('settings-mcp-clients-panel')
    expect(tabs[1]?.attributes('aria-controls')).toBe('settings-mcp-clients-panel')
    expect(tabs[0]?.attributes('aria-checked')).toBeUndefined()

    const panel = wrapper.find('#settings-mcp-clients-panel')
    expect(panel.exists()).toBe(true)
    expect(panel.attributes('role')).toBe('tabpanel')
    expect(panel.attributes('aria-labelledby')).toBe('settings-mcp-client-filter-all')
    expect(panel.findAll('.settings-row[id^="setting-mcp-client-"]')).toHaveLength(5)

    const allRowIds = panel
      .findAll('.settings-row[id^="setting-mcp-client-"]')
      .map((row) => row.attributes('id'))
    expect(allRowIds).toEqual([
      'setting-mcp-client-dsh',
      'setting-mcp-client-cursor',
      'setting-mcp-client-kimi-code',
      'setting-mcp-client-qwen-code',
      'setting-mcp-client-trae',
    ])

    const installedPill = wrapper.find('#setting-mcp-client-dsh .status-pill')
    expect(installedPill.text()).toBe('已配置 · stdio')
    expect(installedPill.attributes('data-installed')).toBe('true')
    const installedDot = installedPill.find('.status-dot')
    expect(installedDot.exists()).toBe(true)
    expect(installedDot.attributes('aria-hidden')).toBe('true')
    const detectedPill = wrapper.find('#setting-mcp-client-cursor .status-pill')
    expect(detectedPill.text()).toBe('已检测')
    expect(detectedPill.attributes('data-detected')).toBe('true')
    expect(detectedPill.find('.status-dot').exists()).toBe(true)
    expect(wrapper.find('#setting-mcp-client-trae .status-pill').text()).toBe('未配置')
    expect(wrapper.find('#setting-mcp-client-trae .status-dot').exists()).toBe(true)

    await tabs[1]?.trigger('click')
    await nextTick()
    expect(wrapper.findAll('#settings-group-mcp-clients [role="tab"]')[1]?.attributes('aria-selected')).toBe(
      'true'
    )
    expect(wrapper.find('#settings-mcp-clients-panel').attributes('aria-labelledby')).toBe(
      'settings-mcp-client-filter-detected'
    )
    const detectedRowIds = wrapper
      .findAll('#settings-mcp-clients-panel .settings-row[id^="setting-mcp-client-"]')
      .map((row) => row.attributes('id'))
    expect(detectedRowIds).toEqual([
      'setting-mcp-client-dsh',
      'setting-mcp-client-cursor',
      'setting-mcp-client-kimi-code',
    ])
    expect(wrapper.find('#setting-mcp-client-qwen-code').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps roving tabindex and arrow-key navigation on the MCP filter tabs', async () => {
    const { wrapper } = mountView({
      runtimeStatus: statusSnapshot({ mcpClients: mcpClientsFixture() }),
    })
    await navItem(wrapper, SECTION_NAV_LABELS.mcp).trigger('click')
    await nextTick()

    const tabs = wrapper.findAll('#settings-group-mcp-clients [role="tab"]')
    expect(tabs[0]?.attributes('tabindex')).toBe('0')
    expect(tabs[1]?.attributes('tabindex')).toBe('-1')

    // Vertical arrows belong to page scrolling while focus is in a horizontal tablist.
    for (const key of ['ArrowDown', 'ArrowUp']) {
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      })
      tabs[0]?.element.dispatchEvent(event)
      await nextTick()
      expect(event.defaultPrevented).toBe(false)
      const currentTabs = wrapper.findAll('#settings-group-mcp-clients [role="tab"]')
      expect(currentTabs[0]?.attributes('aria-selected')).toBe('true')
      expect(currentTabs[1]?.attributes('aria-selected')).toBe('false')
    }

    await tabs[0]?.trigger('keydown', { key: 'ArrowRight' })
    await nextTick()
    const movedTabs = wrapper.findAll('#settings-group-mcp-clients [role="tab"]')
    expect(movedTabs[0]?.attributes('aria-selected')).toBe('false')
    expect(movedTabs[0]?.attributes('tabindex')).toBe('-1')
    expect(movedTabs[1]?.attributes('aria-selected')).toBe('true')
    expect(movedTabs[1]?.attributes('tabindex')).toBe('0')
    expect(document.activeElement).toBe(movedTabs[1]?.element)
    expect(wrapper.find('#settings-mcp-clients-panel').attributes('aria-labelledby')).toBe(
      'settings-mcp-client-filter-detected'
    )
    wrapper.unmount()
  })

  it('hints how to switch back when the detected tab is empty', async () => {
    const clients = mcpClientsFixture().map((client) => ({
      ...client,
      installed: false,
      detected: false,
      configFileExists: false,
    }))
    const { wrapper } = mountView({
      runtimeStatus: statusSnapshot({ mcpClients: clients }),
    })
    await navItem(wrapper, SECTION_NAV_LABELS.mcp).trigger('click')
    await nextTick()

    const tabs = wrapper.findAll('#settings-group-mcp-clients [role="tab"]')
    expect(tabs[1]?.text()).toBe('已检测 (0)')
    await tabs[1]?.trigger('click')
    await nextTick()
    expect(wrapper.find('#settings-mcp-clients-panel').attributes('role')).toBe('tabpanel')
    expect(wrapper.find('#settings-mcp-clients-panel').attributes('tabindex')).toBe('0')
    expect(wrapper.find('#setting-mcp-clients-detected-empty').exists()).toBe(true)
    expect(wrapper.find('#setting-mcp-clients-detected-empty').text()).toContain('切换到「全部」')
    expect(wrapper.find('.settings-row[id^="setting-mcp-client-"]').exists()).toBe(false)

    await tabs[0]?.trigger('click')
    await nextTick()
    expect(wrapper.findAll('.settings-row[id^="setting-mcp-client-"]')).toHaveLength(5)
    expect(wrapper.find('#setting-mcp-clients-detected-empty').exists()).toBe(false)
    expect(wrapper.find('#settings-mcp-clients-panel').attributes('tabindex')).toBeUndefined()
    wrapper.unmount()
  })

  it('injects and removes domestic MCP client configs', async () => {
    const { wrapper } = mountView({
      runtimeStatus: statusSnapshot({ mcpClients: mcpClientsFixture() }),
    })
    await navItem(wrapper, SECTION_NAV_LABELS.mcp).trigger('click')
    await nextTick()

    await wrapper.find('button[aria-label="注入 Qwen Code MCP 配置"]').trigger('click')
    await flushPromises()
    expect(fakeApi.injectMcpClientConfig).toHaveBeenCalledWith('qwen-code', 'http')

    await wrapper.find('button[aria-label="移除 DeepSeek Harness MCP 配置"]').trigger('click')
    await flushPromises()
    expect(fakeApi.removeMcpClientConfig).toHaveBeenCalledWith('dsh')
    wrapper.unmount()
  })

  it('injects workbuddy and explains the restart and trust steps', async () => {
    const clients: DetectedMcpClientStatus[] = [
      ...mcpClientsFixture(),
      {
        agentId: 'workbuddy',
        displayName: 'WorkBuddy',
        configPath: '/home/user/.workbuddy/mcp.json',
        configFileExists: true,
        installed: false,
        detected: true,
      },
    ]
    const { wrapper } = mountView({ runtimeStatus: statusSnapshot({ mcpClients: clients }) })
    await navItem(wrapper, SECTION_NAV_LABELS.mcp).trigger('click')
    await nextTick()

    const inject = wrapper.find('button[aria-label="注入 WorkBuddy MCP 配置"]')
    expect(inject.exists()).toBe(true)
    await inject.trigger('click')
    await flushPromises()

    expect(fakeApi.injectMcpClientConfig).toHaveBeenCalledWith('workbuddy', 'http')
    const notice = visibleBanner(wrapper, 'success')
    expect(notice).toContain('WorkBuddy 配置已注入')
    expect(notice).toContain('请重启 WorkBuddy')
    expect(notice).toContain('信任启用')
    wrapper.unmount()
  })

  it('copies the domestic office Streamable HTTP and stdio guides', async () => {
    const writeText = stubClipboardWriteText()
    const { wrapper } = mountView()
    await navItem(wrapper, SECTION_NAV_LABELS.mcp).trigger('click')
    await nextTick()

    const officeGroup = wrapper.find('#settings-group-mcp-office')
    expect(officeGroup.exists()).toBe(true)
    expect(officeGroup.text()).toContain('国内办公智能体快捷接入')
    const doubaoRow = wrapper.find('#setting-mcp-office-doubao')
    expect(doubaoRow.text()).toContain('插件·技能·伙伴 → 添加自定义连接器')
    expect(doubaoRow.text()).toContain('Streamable HTTP 并填入服务地址')
    expect(doubaoRow.text()).toContain('复制服务地址')
    expect(doubaoRow.text()).toContain('复制 JSON 配置')
    expect(wrapper.find('#setting-mcp-office-qwenwork').text()).toContain(
      '扩展 → 连接器 → + 添加'
    )

    await wrapper
      .find('button[aria-label="复制豆包办公 Streamable HTTP 地址"]')
      .trigger('click')
    await flushPromises()
    expect(writeText.mock.calls[0]?.[0]).toBe('http://127.0.0.1:18420/mcp')
    expect(visibleBanner(wrapper, 'success')).toContain('豆包办公服务地址已复制')

    await wrapper
      .find('button[aria-label="复制豆包办公 Streamable HTTP 配置"]')
      .trigger('click')
    await flushPromises()
    const doubaoText = writeText.mock.calls[1]?.[0] as string
    expect(doubaoText).toContain('"type": "streamable-http"')
    expect(JSON.parse(doubaoText)).toEqual({
      mcpServers: { jimotable: { type: 'streamable-http', url: 'http://127.0.0.1:18420/mcp' } },
    })
    expect(visibleBanner(wrapper, 'success')).toContain('豆包办公 HTTP 配置已复制')

    await wrapper
      .find('button[aria-label="复制千问办公 Streamable HTTP 配置"]')
      .trigger('click')
    await flushPromises()
    const qwenHttpText = writeText.mock.calls[2]?.[0] as string
    expect(qwenHttpText).toContain('"type": "streamable-http"')
    expect(qwenHttpText).toBe(doubaoText)
    expect(visibleBanner(wrapper, 'success')).toContain('千问办公 HTTP 配置已复制')

    await wrapper.find('button[aria-label="复制千问办公 stdio 配置"]').trigger('click')
    await flushPromises()
    const qwenStdioText = writeText.mock.calls[3]?.[0] as string
    expect(qwenStdioText).not.toContain('streamable-http')
    expect(JSON.parse(qwenStdioText)).toEqual({
      mcpServers: { jimotable: { command: 'jimotable', args: ['mcp'] } },
    })
    expect(visibleBanner(wrapper, 'success')).toContain('千问办公 stdio 配置已复制')
    expect(visibleBanner(wrapper, 'success')).not.toContain('请先开启')
    wrapper.unmount()
  })

  it('uses the LAN MCP URL and access-key header in the remote view', async () => {
    const writeText = stubClipboardWriteText()
    const status = statusSnapshot({ userDataDir: '' })
    status.accessConfig = {
      ...status.accessConfig,
      lanAccessKeyEnabled: true,
      mcpHttpEnabled: false,
    }
    const { wrapper } = mountView({ runtimeStatus: status })
    await navItem(wrapper, SECTION_NAV_LABELS.mcp).trigger('click')
    await nextTick()

    await wrapper
      .find('button[aria-label="复制豆包办公 Streamable HTTP 地址"]')
      .trigger('click')
    await flushPromises()
    expect(writeText.mock.calls[0]?.[0]).toBe('http://192.168.1.10:18420/mcp')
    expect(wrapper.find('#setting-mcp-office-doubao').text()).toContain('X-Jimo-Access-Key')
    expect(visibleBanner(wrapper, 'success')).toContain('X-Jimo-Access-Key')
    expect(visibleBanner(wrapper, 'success')).toContain(
      '请先在本机桌面客户端开启 Streamable HTTP MCP 端点'
    )

    await wrapper
      .find('button[aria-label="复制豆包办公 Streamable HTTP 配置"]')
      .trigger('click')
    await flushPromises()
    const remoteJson = writeText.mock.calls[1]?.[0] as string
    expect(remoteJson).not.toContain('127.0.0.1')
    expect(JSON.parse(remoteJson)).toEqual({
      mcpServers: {
        jimotable: {
          type: 'streamable-http',
          url: 'http://192.168.1.10:18420/mcp',
          headers: { 'X-Jimo-Access-Key': '<你的局域网访问口令>' },
        },
      },
    })
    expect(visibleBanner(wrapper, 'success')).toContain(
      '豆包办公 HTTP 配置已复制（请先在本机桌面客户端开启 Streamable HTTP MCP 端点）'
    )

    const stdioButton = wrapper.find('button[aria-label="复制千问办公 stdio 配置"]')
    expect(stdioButton.attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('prefers the connected LAN origin on multi-NIC hosts and keeps remote fallback stdio disabled', async () => {
    const originalLocation = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL('http://192.168.1.10:18420/web-index.html'),
    })
    try {
      stubClipboardDenial()
      const status = statusSnapshot({
        userDataDir: '',
        lanApiUrls: ['http://10.8.0.1:18420', 'http://192.168.1.10:18420'],
        mcpStdioCommand: { command: '', args: [] },
      })
      const { wrapper } = mountView({ runtimeStatus: status })
      await navItem(wrapper, SECTION_NAV_LABELS.mcp).trigger('click')
      await nextTick()

      await wrapper
        .find('button[aria-label="复制豆包办公 Streamable HTTP 配置"]')
        .trigger('click')
      await flushPromises()

      const fallbackBlock = wrapper.find('#settings-group-mcp-office .code-block').text()
      expect(fallbackBlock).toContain('http://192.168.1.10:18420/mcp')
      expect(fallbackBlock).not.toContain('10.8.0.1')

      const fallbackTabs = wrapper.findAll('#settings-group-mcp-office [role="tab"]')
      const stdioTab = fallbackTabs.find((tab) => tab.text() === 'stdio')
      expect(stdioTab?.attributes('disabled')).toBeDefined()
      await stdioTab?.trigger('click')
      await nextTick()
      expect(wrapper.find('#settings-group-mcp-office .code-block').text()).toContain(
        '"type": "streamable-http"'
      )
      wrapper.unmount()
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      })
    }
  })

  it('guides to the manual office snippet when the clipboard is denied', async () => {
    stubClipboardDenial()
    const { wrapper } = mountView()
    await navItem(wrapper, SECTION_NAV_LABELS.mcp).trigger('click')
    await nextTick()

    await wrapper
      .find('button[aria-label="复制豆包办公 Streamable HTTP 配置"]')
      .trigger('click')
    await flushPromises()

    expect(visibleBanner(wrapper, 'error')).toContain(
      '浏览器未授权剪贴板访问，请在下方手动配置片段中选择复制'
    )
    expect(visibleBanner(wrapper, 'success')).toBe('')
    expect(wrapper.find('#settings-group-mcp-office .code-block').text()).toContain(
      '"type": "streamable-http"'
    )
    // The shared tab switches so the manual protocol snippet shows the same transport.
    expect(wrapper.find('#settings-group-mcp-protocol .code-block').text()).toContain(
      '"url": "http://127.0.0.1:18420/mcp"'
    )
    wrapper.unmount()
  })

  it('jumps Doubao and QwenWork office searches to the office group', async () => {
    const selectSection = vi.fn()
    const { wrapper } = mountView({}, { onSelectSection: selectSection })
    const input = wrapper.find<HTMLInputElement>('.settings-search-input')

    for (const term of ['豆包办公', '千问办公']) {
      await input.setValue(term)
      await nextTick()
      const results = wrapper.findAll('.settings-result')
      expect(results[0]?.text()).toContain('国内办公智能体快捷接入')
      await results[0]?.trigger('click')
      await flushPromises()
      expect(selectSection).toHaveBeenCalledWith('mcp')
      expect(
        document.getElementById('settings-group-mcp-office')?.classList.contains(
          'settings-anchor-highlight'
        )
      ).toBe(true)
    }

    await input.setValue('workbuddy')
    await nextTick()
    expect(wrapper.findAll('.settings-result')[0]?.text()).toContain('本机 AI 客户端一键接入')
    wrapper.unmount()
  })

  it('reminds to enable the HTTP endpoint when copying an office config while it is off', async () => {
    const writeText = stubClipboardWriteText()
    const status = statusSnapshot()
    status.accessConfig = { ...status.accessConfig, mcpHttpEnabled: false }
    const { wrapper } = mountView({ runtimeStatus: status })
    await navItem(wrapper, SECTION_NAV_LABELS.mcp).trigger('click')
    await nextTick()

    await wrapper
      .find('button[aria-label="复制豆包办公 Streamable HTTP 配置"]')
      .trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(visibleBanner(wrapper, 'success')).toContain(
      '豆包办公 HTTP 配置已复制（请先开启上方 Streamable HTTP MCP 端点）'
    )

    await wrapper.find('button[aria-label="复制千问办公 stdio 配置"]').trigger('click')
    await flushPromises()
    expect(visibleBanner(wrapper, 'success')).toContain('千问办公 stdio 配置已复制')
    expect(visibleBanner(wrapper, 'success')).not.toContain('请先开启')
    wrapper.unmount()
  })

  it('switches the MCP transport, labels installed transports and reinjects on switch', async () => {
    const { wrapper } = mountView()
    await navItem(wrapper, 'AI 智能体 MCP').trigger('click')

    const group = wrapper.find('[role="radiogroup"][aria-label="MCP 接入传输方式"]')
    expect(group.exists()).toBe(true)
    const httpOption = group
      .findAll('[role="radio"]')
      .find((option) => option.text() === 'Streamable HTTP（推荐）')
    const stdioOption = group
      .findAll('[role="radio"]')
      .find((option) => option.text() === '本地 stdio')
    expect(httpOption?.attributes('aria-checked')).toBe('true')

    const text = wrapper.text()
    expect(text).toContain('已配置 · stdio')
    expect(text).toContain('已检测')

    await stdioOption?.trigger('click')
    await nextTick()
    expect(stdioOption?.attributes('aria-checked')).toBe('true')
    expect(wrapper.text()).not.toContain('切换为 stdio')

    await httpOption?.trigger('click')
    await nextTick()
    const switchButton = wrapper
      .findAll('button.settings-action')
      .find((button) => button.text() === '切换为 HTTP')
    expect(switchButton).toBeDefined()
    await switchButton?.trigger('click')
    await flushPromises()
    expect(fakeApi.injectMcpClientConfig).toHaveBeenCalledWith('claude-code', 'http')
    wrapper.unmount()
  })

  it('labels an installed HTTP client and hides the switch action for the same transport', async () => {
    const snapshot = statusSnapshot()
    snapshot.mcpClients = [
      {
        agentId: 'claude-code',
        displayName: 'Claude Code',
        configPath: '/home/user/.claude.json',
        configFileExists: true,
        installed: true,
        installedTransport: 'http',
      },
    ]
    const { wrapper } = mountView({ runtimeStatus: snapshot })
    await navItem(wrapper, 'AI 智能体 MCP').trigger('click')

    expect(wrapper.text()).toContain('已配置 · HTTP')
    const switchButton = wrapper
      .findAll('button.settings-action')
      .find((button) => button.text().startsWith('切换为'))
    expect(switchButton).toBeUndefined()
    expect(
      wrapper.find('button[aria-label="移除 Claude Code MCP 配置"]').exists()
    ).toBe(true)
    wrapper.unmount()
  })

  it('warns about AppImage ephemeral stdio paths when stdio is selected', async () => {
    const { wrapper } = mountView({
      runtimeStatus: statusSnapshot({
        mcpEnvironment: { ephemeralStdioPath: true, recommendedTransport: 'http' },
      }),
    })
    await navItem(wrapper, 'AI 智能体 MCP').trigger('click')

    const warningTexts = () =>
      wrapper.findAll('.section-banner.warning').map((banner) => banner.text())
    expect(warningTexts().join(' ')).not.toContain('AppImage')

    const stdioOption = wrapper
      .findAll('[role="radiogroup"][aria-label="MCP 接入传输方式"] [role="radio"]')
      .find((option) => option.text() === '本地 stdio')
    await stdioOption?.trigger('click')
    await nextTick()
    expect(warningTexts().join(' ')).toContain('AppImage')
    wrapper.unmount()
  })

  it('warns when HTTP transport is selected while the MCP HTTP endpoint is disabled', async () => {
    const snapshot = statusSnapshot()
    snapshot.accessConfig = { ...snapshot.accessConfig, mcpHttpEnabled: false }
    snapshot.mcpEnvironment = { ephemeralStdioPath: false, recommendedTransport: 'http' }
    const { wrapper } = mountView({ runtimeStatus: snapshot })
    await navItem(wrapper, 'AI 智能体 MCP').trigger('click')

    const warningTexts = () =>
      wrapper.findAll('.section-banner.warning').map((banner) => banner.text())
    expect(warningTexts().join(' ')).toContain('尚未启用')

    const stdioOption = wrapper
      .findAll('[role="radiogroup"][aria-label="MCP 接入传输方式"] [role="radio"]')
      .find((option) => option.text() === '本地 stdio')
    await stdioOption?.trigger('click')
    await nextTick()
    expect(warningTexts().join(' ')).not.toContain('尚未启用')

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
    expect(text).toContain('命令面板与跨表搜索')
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

describe('SettingsView MCP diagnostics', () => {
  async function openMcp(wrapper: VueWrapper): Promise<void> {
    await navItem(wrapper, SECTION_NAV_LABELS.mcp).trigger('click')
    await nextTick()
  }

  it('runs one-click diagnostics and renders status, probes and items', async () => {
    fakeApi.diagnoseMcpSetup.mockResolvedValue(
      diagnosticsReport({
        overall: 'warning',
        items: [
          {
            id: 'http-probe',
            severity: 'ok',
            title: 'HTTP MCP 握手正常',
            detail: '握手耗时 42ms。',
          },
          {
            id: 'client:cursor:http-url',
            severity: 'warning',
            title: 'Cursor HTTP 地址漂移',
            detail: '配置为 http://127.0.0.1:19999/mcp。',
            fixAction: 'reinject-http',
            agentId: 'cursor',
          },
          {
            id: 'http-disabled',
            severity: 'warning',
            title: 'Streamable HTTP MCP 未启用',
            detail: '当前仅提供 stdio 接入。',
            fixAction: 'enable-http',
          },
        ],
      })
    )
    const { wrapper } = mountView()
    await openMcp(wrapper)

    const run = wrapper.find(
      'button[aria-label="一键自检 MCP 连接与配置"]'
    )
    expect(run.exists()).toBe(true)
    await run.trigger('click')
    await flushPromises()

    expect(fakeApi.diagnoseMcpSetup).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.diagnostics-overall').text()).toBe('有警告')
    expect(wrapper.find('.diagnostics-timestamp').text()).not.toBe('')
    expect(wrapper.find('.diagnostics-probes').text()).toContain('可访问 · 42ms')
    expect(wrapper.find('.diagnostics-probes').text()).toContain(
      '可执行 · 数据目录可写'
    )
    expect(wrapper.findAll('.diagnostics-item')).toHaveLength(3)
    expect(wrapper.find('.diagnostics-item[data-severity="ok"]').exists()).toBe(
      true
    )
    expect(
      wrapper.find('.diagnostics-item[data-severity="warning"]').exists()
    ).toBe(true)
    expect(
      wrapper.find('button[aria-label="重新注入 HTTP：Cursor HTTP 地址漂移"]').exists()
    ).toBe(true)
    expect(
      wrapper
        .find('button[aria-label="启用 HTTP 端点：Streamable HTTP MCP 未启用"]')
        .exists()
    ).toBe(true)
    wrapper.unmount()
  })

  it('enables HTTP from an inline fix and re-runs diagnostics', async () => {
    fakeApi.diagnoseMcpSetup
      .mockResolvedValueOnce(
        diagnosticsReport({
          overall: 'warning',
          items: [
            {
              id: 'http-disabled',
              severity: 'warning',
              title: 'Streamable HTTP MCP 未启用',
              detail: '当前仅提供 stdio 接入。',
              fixAction: 'enable-http',
            },
          ],
        })
      )
      .mockResolvedValueOnce(diagnosticsReport())
    const { wrapper } = mountView()
    await openMcp(wrapper)
    await wrapper
      .find('button[aria-label="一键自检 MCP 连接与配置"]')
      .trigger('click')
    await flushPromises()

    await wrapper
      .find('button[aria-label="启用 HTTP 端点：Streamable HTTP MCP 未启用"]')
      .trigger('click')
    await flushPromises()

    expect(fakeApi.updateAccessConfig).toHaveBeenCalledWith({
      mcpHttpEnabled: true,
    })
    expect(fakeApi.diagnoseMcpSetup).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.diagnostics-overall').text()).toBe('正常')
    wrapper.unmount()
  })

  it('re-injects a single scoped client and re-runs diagnostics', async () => {
    fakeApi.diagnoseMcpSetup
      .mockResolvedValueOnce(
        diagnosticsReport({
          overall: 'warning',
          items: [
            {
              id: 'client:cursor:http-url',
              severity: 'warning',
              title: 'Cursor HTTP 地址漂移',
              detail: '配置为 http://127.0.0.1:19999/mcp。',
              fixAction: 'reinject-http',
              agentId: 'cursor',
            },
          ],
        })
      )
      .mockResolvedValueOnce(diagnosticsReport())
    const { wrapper } = mountView()
    await openMcp(wrapper)
    await wrapper
      .find('button[aria-label="一键自检 MCP 连接与配置"]')
      .trigger('click')
    await flushPromises()

    await wrapper
      .find('button[aria-label="重新注入 HTTP：Cursor HTTP 地址漂移"]')
      .trigger('click')
    await flushPromises()

    expect(fakeApi.injectMcpClientConfig).toHaveBeenCalledWith('cursor', 'http')
    expect(fakeApi.getRuntimeStatus).toHaveBeenCalled()
    expect(fakeApi.diagnoseMcpSetup).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('guides to HTTP mode instead of bulk-mutating clients for unscoped fixes', async () => {
    fakeApi.diagnoseMcpSetup.mockResolvedValue(
      diagnosticsReport({
        overall: 'warning',
        items: [
          {
            id: 'http-port-drift',
            severity: 'warning',
            title: '配置端口与实际监听端口不一致',
            detail: '配置端口 18420，实际监听 18421。',
            fixAction: 'reinject-http',
          },
        ],
      })
    )
    const { wrapper } = mountView()
    await openMcp(wrapper)
    await wrapper
      .find('button[aria-label="一键自检 MCP 连接与配置"]')
      .trigger('click')
    await flushPromises()

    const fix = wrapper.find(
      'button[aria-label="切换至 HTTP 模式：配置端口与实际监听端口不一致"]'
    )
    expect(fix.exists()).toBe(true)
    await fix.trigger('click')
    await flushPromises()

    expect(fakeApi.injectMcpClientConfig).not.toHaveBeenCalled()
    expect(wrapper.find('.section-banner.success').text()).toContain(
      '已切换至 HTTP 模式'
    )
    wrapper.unmount()
  })

  it('disables one-click diagnostics on the remote LAN view', async () => {
    const { wrapper } = mountView({
      runtimeStatus: statusSnapshot({ userDataDir: '' }),
    })
    await openMcp(wrapper)

    const run = wrapper.find(
      'button[aria-label="一键自检 MCP 连接与配置"]'
    )
    expect(run.attributes('disabled')).toBeDefined()
    await run.trigger('click')
    await flushPromises()
    expect(fakeApi.diagnoseMcpSetup).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('本机回环专用诊断')
    wrapper.unmount()
  })
})

describe('SettingsView storage maintenance', () => {
  async function openStorage(wrapper: VueWrapper): Promise<void> {
    await navItem(wrapper, SECTION_NAV_LABELS.storage).trigger('click')
    await flushPromises()
  }

  function maintenanceButton(wrapper: VueWrapper, label: string) {
    const button = wrapper.find(`button[aria-label="${label}"]`)
    if (!button.exists()) {
      throw new Error(`storage maintenance button not found: ${label}`)
    }
    return button
  }

  it('renders storage metrics and the grace-period hint', async () => {
    fakeApi.getStorageStats.mockResolvedValue(
      storageStats({
        protectedPendingAttachmentCount: 2,
        orphanGraceMinutes: 10,
      })
    )
    const { wrapper } = mountView()
    await openStorage(wrapper)

    expect(fakeApi.getStorageStats).toHaveBeenCalledTimes(1)
    const group = wrapper.find('#settings-group-storage-maintenance')
    expect(group.exists()).toBe(true)
    const text = group.text()
    expect(text).toContain('SQLite 数据库')
    expect(text).toContain('3.00 MB')
    expect(text).toContain('WAL: 512.0 KB')
    expect(text).toContain('本地附件')
    expect(text).toContain('3 个文件 · 2.00 KB')
    expect(text).toContain('孤儿附件')
    expect(text).toContain('1 个可清理（1.00 KB）')
    expect(text).toContain(
      '另有 2 个刚上传的附件处于 10 分钟保护期内，暂不清理'
    )
    expect(maintenanceButton(wrapper, '清理孤儿附件').attributes('disabled')).toBeUndefined()
    expect(maintenanceButton(wrapper, '压缩数据库（VACUUM）').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('cleans orphan attachments, vacuums the database and refreshes stats', async () => {
    fakeApi.getStorageStats
      .mockResolvedValueOnce(storageStats())
      .mockResolvedValueOnce(
        storageStats({ orphanAttachmentCount: 0, orphanAttachmentBytes: 0 })
      )
      .mockResolvedValueOnce(
        storageStats({ orphanAttachmentCount: 0, orphanAttachmentBytes: 0 })
      )
    fakeApi.cleanupStorage
      .mockResolvedValueOnce(
        cleanupResult({
          purgedAttachmentCount: 1,
          reclaimedAttachmentBytes: 1024,
        })
      )
      .mockResolvedValueOnce(
        cleanupResult({
          purgedAttachmentCount: 0,
          reclaimedAttachmentBytes: 0,
          vacuumed: true,
          sqliteBytesBefore: 3 * 1024 * 1024,
          sqliteBytesAfter: 2 * 1024 * 1024,
        })
      )
    const { wrapper } = mountView()
    await openStorage(wrapper)

    await maintenanceButton(wrapper, '清理孤儿附件').trigger('click')
    await flushPromises()
    expect(fakeApi.cleanupStorage).toHaveBeenNthCalledWith(1, {
      purgeOrphanAttachments: true,
    })
    expect(fakeApi.getStorageStats).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.section-banner.success').text()).toContain(
      '已清理 1 个孤儿附件，释放 1.00 KB'
    )
    expect(maintenanceButton(wrapper, '清理孤儿附件').attributes('disabled')).toBeDefined()

    await maintenanceButton(wrapper, '压缩数据库（VACUUM）').trigger('click')
    await flushPromises()
    expect(fakeApi.cleanupStorage).toHaveBeenNthCalledWith(2, { vacuum: true })
    expect(fakeApi.getStorageStats).toHaveBeenCalledTimes(3)
    expect(wrapper.find('.section-banner.success').text()).toContain(
      '数据库已压缩：3.00 MB → 2.00 MB'
    )
    wrapper.unmount()
  })

  it('shows readable errors when storage cleanup fails', async () => {
    fakeApi.cleanupStorage.mockRejectedValueOnce(new Error('磁盘只读'))
    const { wrapper } = mountView()
    await openStorage(wrapper)

    await maintenanceButton(wrapper, '压缩数据库（VACUUM）').trigger('click')
    await flushPromises()
    expect(wrapper.find('.section-banner.error').text()).toContain('磁盘只读')
    wrapper.unmount()
  })

  it('disables orphan cleanup when there are no orphan attachments', async () => {
    fakeApi.getStorageStats.mockResolvedValue(
      storageStats({ orphanAttachmentCount: 0, orphanAttachmentBytes: 0 })
    )
    const { wrapper } = mountView()
    await openStorage(wrapper)

    expect(maintenanceButton(wrapper, '清理孤儿附件').attributes('disabled')).toBeDefined()
    expect(maintenanceButton(wrapper, '压缩数据库（VACUUM）').attributes('disabled')).toBeUndefined()
    expect(maintenanceButton(wrapper, '刷新存储统计').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('degrades to read-only on LAN and never calls the loopback storage API', async () => {
    const { wrapper } = mountView({
      runtimeStatus: statusSnapshot({ userDataDir: '' }),
    })
    await openStorage(wrapper)

    expect(fakeApi.getStorageStats).not.toHaveBeenCalled()
    expect(fakeApi.cleanupStorage).not.toHaveBeenCalled()
    expect(wrapper.find('.section-banner.warning').text()).toContain(
      '当前通过局域网访问，空间占用与维护仅允许在本机客户端中执行。'
    )
    expect(maintenanceButton(wrapper, '刷新存储统计').attributes('disabled')).toBeDefined()
    expect(maintenanceButton(wrapper, '清理孤儿附件').attributes('disabled')).toBeDefined()
    expect(maintenanceButton(wrapper, '压缩数据库（VACUUM）').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})

describe('SettingsView template sidebar entry preference', () => {
  it('toggles showSidebarTemplatesEntry from the general section in both directions', async () => {
    const { wrapper, updateAppearance } = mountView()
    await navItem(wrapper, SECTION_NAV_LABELS.general).trigger('click')
    await nextTick()

    const toggle = wrapper.find(
      '.switch-stub[aria-label="在左侧菜单栏显示模板库入口"]'
    )
    expect(toggle.exists()).toBe(true)
    expect(toggle.attributes('disabled')).toBeUndefined()
    expect(wrapper.find('#setting-sidebar-templates-entry').text()).toContain(
      '关闭后仅隐藏左侧菜单栏中的模板库入口，新建 Base 时仍可选择内置场景模板'
    )

    await toggle.trigger('click')
    expect(updateAppearance).toHaveBeenCalledWith({ showSidebarTemplatesEntry: false })

    updateAppearance.mockClear()
    await wrapper.setProps({
      settings: { ...DEFAULT_APPEARANCE_SETTINGS, showSidebarTemplatesEntry: false }
    })
    await nextTick()
    await wrapper
      .find('.switch-stub[aria-label="在左侧菜单栏显示模板库入口"]')
      .trigger('click')
    expect(updateAppearance).toHaveBeenCalledWith({ showSidebarTemplatesEntry: true })
    wrapper.unmount()
  })

  it('keeps the template entry toggle usable in the remote LAN web view', async () => {
    const { wrapper, updateAppearance } = mountView({
      runtimeStatus: statusSnapshot({ userDataDir: '' }),
      isElectron: false
    })
    await navItem(wrapper, SECTION_NAV_LABELS.general).trigger('click')
    await nextTick()
    const toggle = wrapper.find('.switch-stub[aria-label="在左侧菜单栏显示模板库入口"]')
    expect(toggle.attributes('disabled')).toBeUndefined()
    await toggle.trigger('click')
    expect(updateAppearance).toHaveBeenCalledWith({ showSidebarTemplatesEntry: false })
    wrapper.unmount()
  })

  it('finds the template sidebar entry through settings catalog search', async () => {
    const { wrapper } = mountView()
    const input = wrapper.find<HTMLInputElement>('.settings-search-input')
    await input.setValue('模板库')
    await nextTick()
    const results = wrapper.findAll('.settings-result')
    expect(results.length).toBeGreaterThan(0)
    expect(results[0]?.text()).toContain('在左侧菜单栏显示模板库入口')

    await results[0]?.trigger('click')
    await flushPromises()
    expect(wrapper.find('.settings-breadcrumb').text()).toContain('通用与桌面')
    const anchor = document.getElementById('setting-sidebar-templates-entry')
    expect(anchor).not.toBeNull()
    expect(anchor?.classList.contains('settings-anchor-highlight')).toBe(true)
    wrapper.unmount()
  })
})
