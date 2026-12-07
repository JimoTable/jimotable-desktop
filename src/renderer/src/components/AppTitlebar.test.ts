// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import AppTitlebar from './AppTitlebar.vue'

const SlotStub = { template: '<div><slot /></div>' }
const DropdownStub = defineComponent({
  emits: ['select'],
  template: '<div><slot /><button class="menu-select" @click="$emit(\'select\', \'settings\')" /><slot name="content" /></div>'
})

function mountTitlebar(
  props: Partial<{
    isElectron: boolean
    isMac: boolean
    leftSidebarVisible: boolean
    inspectorVisible: boolean
    settingsOpen: boolean
  }> = {},
  listeners: Record<string, unknown> = {}
) {
  return mount(AppTitlebar, {
    props: {
      leftSidebarVisible: true,
      inspectorVisible: true,
      ...props
    },
    attrs: listeners,
    global: {
      components: {
        'a-dropdown': DropdownStub,
        'a-menu': SlotStub,
        'a-doption': SlotStub,
        ADropdown: DropdownStub,
        AMenu: SlotStub,
        ADoption: SlotStub
      }
    }
  })
}

afterEach(() => {
  delete (window as { jimoDesktop?: unknown }).jimoDesktop
  localStorage.clear()
})

describe('AppTitlebar', () => {
  it('emits left and right pane toggles and shows settings context', async () => {
    const toggleLeft = vi.fn()
    const toggleInspector = vi.fn()
    const wrapper = mountTitlebar(
      { settingsOpen: true },
      { onToggleLeftSidebar: toggleLeft, onToggleInspector: toggleInspector }
    )
    expect(wrapper.text()).toContain('设置')
    await wrapper.find('button[aria-label="切换左侧导航栏"]').trigger('click')
    await wrapper.find('button[aria-label="切换右侧检查器面板"]').trigger('click')
    expect(toggleLeft).toHaveBeenCalledTimes(1)
    expect(toggleInspector).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('routes application menu commands', async () => {
    const openSettings = vi.fn()
    const wrapper = mountTitlebar({}, { onOpenSettings: openSettings })
    await wrapper.find('.menu-select').trigger('click')
    expect(openSettings).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('renders Electron window controls and calls the bridge', async () => {
    const minimize = vi.fn().mockResolvedValue(undefined)
    const maximize = vi.fn().mockResolvedValue(true)
    const close = vi.fn().mockResolvedValue(undefined)
    const unsubscribe = vi.fn()
    const bridge = {
      isElectron: true,
      windowMinimize: minimize,
      windowToggleMaximize: maximize,
      windowClose: close,
      windowIsMaximized: vi.fn().mockResolvedValue(false),
      onWindowMaximizedChange: vi.fn(() => unsubscribe)
    }
    Object.defineProperty(window, 'jimoDesktop', { configurable: true, value: bridge })
    const wrapper = mountTitlebar({ isElectron: true, isMac: false })
    await flushPromises()
    await wrapper.find('button[aria-label="最小化窗口"]').trigger('click')
    await wrapper.find('button[aria-label="最大化窗口"]').trigger('click')
    await flushPromises()
    expect(minimize).toHaveBeenCalledTimes(1)
    expect(maximize).toHaveBeenCalledTimes(1)
    expect(wrapper.find('button[aria-label="还原窗口"]').exists()).toBe(true)
    await wrapper.find('button[aria-label="关闭窗口"]').trigger('click')
    expect(close).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('renders the monochrome pixel J logo instead of the jT wordmark', () => {
    const wrapper = mountTitlebar()
    const mark = wrapper.find('.app-mark')
    expect(mark.find('svg.jimo-logo-mark').exists()).toBe(true)
    expect(mark.text()).not.toContain('jT')
    wrapper.unmount()
  })

  it('hides native window controls on macOS and web', () => {
    const mac = mountTitlebar({ isElectron: true, isMac: true })
    expect(mac.find('.window-controls').exists()).toBe(false)
    mac.unmount()
    const web = mountTitlebar({ isElectron: false })
    expect(web.find('.window-controls').exists()).toBe(false)
    web.unmount()
  })
})
