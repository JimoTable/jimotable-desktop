// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import type { CatalogTable } from '@shared/catalog/catalog-types'
import type { WorkspaceModule } from '../stores/workspace-store'
import BaseSidebar from './BaseSidebar.vue'
import baseSidebarSource from './BaseSidebar.vue?raw'
import rightInspectorSource from './RightInspectorPane.vue?raw'
import { declarationsOf, findRuleBody, scopedStyleOf } from '../styles/style-rule-inspector.test-helper'

const SlotStub = defineComponent({
  name: 'SlotStub',
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})

function statusSnapshot(overrides: Partial<RuntimeStatusSnapshot> = {}): RuntimeStatusSnapshot {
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
      lanAccessKey: 'key',
      mcpHttpEnabled: true,
      trayKeepAlive: false,
    },
    mcpEnvironment: { ephemeralStdioPath: false, recommendedTransport: 'http' },
    mcpClients: [],
    ...overrides,
  }
}

const DropdownStub = defineComponent({
  name: 'ADropdown',
  emits: ['select'],
  setup(_, { slots }) {
    return () =>
      h('div', { class: 'dropdown-stub' }, [slots.default?.(), slots.content?.()])
  },
})

const DoptionStub = defineComponent({
  name: 'ADoption',
  props: { value: { type: String, default: '' }, disabled: Boolean },
  setup(props, { slots }) {
    return () =>
      h(
        'button',
        {
          type: 'button',
          class: 'doption-stub',
          'data-value': props.value,
          disabled: props.disabled,
        },
        slots.default?.()
      )
  },
})

const InputStub = defineComponent({
  name: 'AInput',
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        class: 'stub-input',
        value: props.modelValue,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
      })
  },
})

const components = {
  'a-tooltip': SlotStub,
  'a-popover': SlotStub,
  'a-dropdown': DropdownStub,
  'a-doption': DoptionStub,
  'a-input': InputStub,
}

function mountSidebar(
  options: {
    collapsed?: boolean
    runtimeStatus?: RuntimeStatusSnapshot | null
    width?: number
    tables?: CatalogTable[]
    activeTableId?: string | null
    activeModule?: WorkspaceModule
    showTemplatesEntry?: boolean
  } = {},
  listeners: Record<string, unknown> = {}
) {
  return mount(BaseSidebar, {
    attrs: listeners,
    props: {
      bases: [],
      activeBaseId: null,
      tables: options.tables ?? [],
      activeTableId: options.activeTableId ?? null,
      activeModule: options.activeModule ?? 'records',
      collapsed: options.collapsed ?? false,
      loading: false,
      runtimeStatus: options.runtimeStatus ?? statusSnapshot(),
      trashCount: 0,
      isElectron: false,
      width: options.width ?? 248,
      ...(options.showTemplatesEntry === undefined
        ? {}
        : { showTemplatesEntry: options.showTemplatesEntry }),
    },
    global: { components },
  })
}

beforeEach(() => {
  localStorage.clear()
})

describe('BaseSidebar bottom settings toolbar', () => {
  it('keeps no density or inline theme controls in the footer', () => {
    const wrapper = mountSidebar()
    const footer = wrapper.find('.sidebar-footer')
    expect(footer.exists()).toBe(true)
    expect(wrapper.find('.density-control').exists()).toBe(false)
    expect(wrapper.find('.theme-toggle').exists()).toBe(false)
    expect(wrapper.find('.runtime-status-card').exists()).toBe(false)
    expect(footer.text()).not.toContain('密度')
    expect(footer.text()).not.toContain('外观')
  })

  it('opens settings from the gear button when expanded', async () => {
    const openSettings = vi.fn()
    const wrapper = mountSidebar({}, { onOpenSettings: openSettings })
    const settingsButton = wrapper.find('.sidebar-footer button[aria-label="设置"]')
    expect(settingsButton.exists()).toBe(true)
    expect(wrapper.find('.sidebar-footer button[aria-label="快捷键与帮助"]').exists()).toBe(true)
    await settingsButton.trigger('click')
    expect(openSettings).toHaveBeenCalledWith('appearance')
  })

  it('keeps a centered settings button when collapsed', async () => {
    const openSettings = vi.fn()
    const wrapper = mountSidebar({ collapsed: true }, { onOpenSettings: openSettings })
    const footer = wrapper.find('.sidebar-footer')
    expect(footer.classes()).toContain('collapsed')
    expect(wrapper.find('.sidebar-footer button[aria-label="设置"]').exists()).toBe(true)
    expect(wrapper.find('.sidebar-footer button[aria-label="快捷键与帮助"]').exists()).toBe(false)
    expect(wrapper.find('.status-pill').exists()).toBe(false)
    await wrapper.find('.sidebar-footer button[aria-label="设置"]').trigger('click')
    expect(openSettings).toHaveBeenCalledWith('appearance')
  })

  it('opens network settings from the loopback status pill', async () => {
    const openSettings = vi.fn()
    const wrapper = mountSidebar({}, { onOpenSettings: openSettings })
    const pill = wrapper.find('.status-pill')
    expect(pill.exists()).toBe(true)
    expect(pill.text()).toContain(':18420')
    expect(pill.attributes('aria-label')).toContain('局域网与 API 设置')
    await pill.trigger('click')
    expect(openSettings).toHaveBeenCalledWith('network')
  })

  it('labels the status pill with LAN when sharing is enabled', () => {
    const lanStatus = statusSnapshot()
    lanStatus.accessConfig = { ...lanStatus.accessConfig, lanEnabled: true }
    const wrapper = mountSidebar({ runtimeStatus: lanStatus })
    expect(wrapper.find('.status-pill').text()).toContain('LAN :18420')
  })

  it('renders the help popover with keyboard shortcuts', () => {
    const wrapper = mountSidebar()
    const help = wrapper.find('.sidebar-footer button[aria-label="快捷键与帮助"]')
    expect(help.exists()).toBe(true)
    expect(help.attributes('title')).toBe('快捷键与帮助')
  })

  it('exposes no legacy density or theme controls', () => {
    const wrapper = mountSidebar()
    expect(wrapper.find('[aria-label="工作区密度"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="主题模式"]').exists()).toBe(false)
    expect(wrapper.html()).not.toContain('density')
  })
})


// The brand J lives in AppTitlebar only; the sidebar top now mirrors the
// desktop sidebar layout with a single full-width search entry above the Base switcher.
describe('BaseSidebar search entry', () => {
  it('renders no duplicate brand row, wordmark, or collapse button', () => {
    const wrapper = mountSidebar()
    expect(wrapper.find('.brand-row').exists()).toBe(false)
    expect(wrapper.find('.brand').exists()).toBe(false)
    expect(wrapper.find('.brand-mark').exists()).toBe(false)
    expect(wrapper.find('.collapse-button').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('JimoTable')
    wrapper.unmount()
  })

  it('leads the sidebar top with a search entry that opens the command palette', async () => {
    const openCommand = vi.fn()
    const wrapper = mountSidebar({}, { onOpenCommand: openCommand })
    const top = wrapper.find('.sidebar-top')
    expect(top.element.firstElementChild?.classList.contains('sidebar-search-entry')).toBe(true)

    const entry = top.find('.sidebar-search-entry')
    expect(entry.attributes('aria-label')).toContain('搜索 Base、数据表与命令')
    expect(entry.attributes('title')).toBeUndefined()
    expect(entry.find('.search-entry-icon').exists()).toBe(true)
    expect(entry.find('.search-entry-label').text()).toBe('搜索')
    expect(entry.find('.search-entry-shortcut').text()).toMatch(/^(Ctrl\+K|⌘K)$/)

    await entry.trigger('click')
    expect(openCommand).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('keeps an icon-only search entry when collapsed', () => {
    const wrapper = mountSidebar({ collapsed: true })
    const entry = wrapper.find('.sidebar-search-entry')
    expect(entry.exists()).toBe(true)
    expect(entry.find('.search-entry-icon').exists()).toBe(true)
    expect(entry.find('.search-entry-label').exists()).toBe(false)
    expect(entry.find('.search-entry-shortcut').exists()).toBe(false)
    expect(entry.attributes('title')).toContain('搜索')
    wrapper.unmount()
  })

  it('drops the redundant TABLES heading search button but keeps the inline filter', () => {
    const wrapper = mountSidebar()
    expect(wrapper.find('[aria-label="快速搜索数据表"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="搜索数据表"]').exists()).toBe(true)
    wrapper.unmount()
  })
})


describe('BaseSidebar section headings', () => {
  it('localizes the TABLES and WORKSPACE labels to Chinese', () => {
    const wrapper = mountSidebar()
    expect(wrapper.findAll('.section-label').map((node) => node.text())).toEqual(['表', '工作区'])
    expect(wrapper.find('.sidebar-section .section-label').text()).toBe('表')
    expect(wrapper.text()).not.toContain('TABLES')
    expect(wrapper.text()).not.toContain('WORKSPACE')
    wrapper.unmount()
  })

  it('drops the uppercase transform so Chinese labels keep their natural case', () => {
    const style = scopedStyleOf(baseSidebarSource, 'BaseSidebar.vue')
    const label = declarationsOf(findRuleBody(style, '.section-label'))
    expect(label.get('font-size')).toBe('11px')
    expect(label.get('font-weight')).toBe('600')
    expect(label.get('letter-spacing')).toBe('0.02em')
    expect(label.has('text-transform')).toBe(false)
  })
})


describe('BaseSidebar resizer', () => {
  it('resizes with the keyboard, resets on double click, and is hidden when collapsed', async () => {
    const updateWidth = vi.fn()
    const resetWidth = vi.fn()
    const wrapper = mountSidebar({ width: 300 }, {
      'onUpdate:width': updateWidth,
      onResetWidth: resetWidth,
    })
    const resizer = wrapper.find('.sidebar-resizer')
    expect(resizer.exists()).toBe(true)
    expect(resizer.attributes('role')).toBe('separator')
    await resizer.trigger('keydown', { key: 'ArrowRight' })
    expect(updateWidth).toHaveBeenCalledWith(316)
    await resizer.trigger('dblclick')
    expect(resetWidth).toHaveBeenCalledTimes(1)
    wrapper.unmount()

    const collapsed = mountSidebar({ collapsed: true })
    expect(collapsed.find('.sidebar-resizer').exists()).toBe(false)
    collapsed.unmount()
  })
})


describe('BaseSidebar drag cleanup', () => {
  it('removes every pointer listener and restores body styles on unmount', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    document.body.style.userSelect = 'text'
    document.body.style.cursor = 'auto'
    const wrapper = mountSidebar({ width: 300 })
    await wrapper.find('.sidebar-resizer').trigger('pointerdown', { button: 0, clientX: 300 })
    expect(add.mock.calls.some(([type]) => type === 'pointermove')).toBe(true)
    expect(add.mock.calls.some(([type]) => type === 'pointercancel')).toBe(true)
    expect(add.mock.calls.some(([type]) => type === 'blur')).toBe(true)
    wrapper.unmount()
    const removed = remove.mock.calls.map(([type]) => type)
    expect(removed).toEqual(expect.arrayContaining(['pointermove', 'pointerup', 'pointercancel', 'blur']))
    expect(document.body.style.userSelect).toBe('text')
    expect(document.body.style.cursor).toBe('auto')
    add.mockRestore()
    remove.mockRestore()
  })
})


// AppTitlebar sits above .app-body, so panes inside it must fill that container
// instead of the full viewport, or their bottom row is clipped away.
describe('BaseSidebar viewport containment below AppTitlebar', () => {
  it('sizes the sidebar to its app-body container and keeps the footer visible', () => {
    const style = scopedStyleOf(baseSidebarSource, 'BaseSidebar.vue')
    const sidebar = declarationsOf(findRuleBody(style, '.base-sidebar'))
    expect(sidebar.get('height')).toBe('100%')
    expect(sidebar.get('min-height')).toBe('0')
    expect(sidebar.get('overflow')).toBe('hidden')
    expect(sidebar.get('height')).not.toBe('100vh')

    const tablesSection = declarationsOf(findRuleBody(style, '.tables-section'))
    expect(tablesSection.get('flex')).toBe('0 1 auto')
    expect(tablesSection.get('min-height')).toBe('0')

    for (const selector of ['.sidebar-top', '.workspace-section']) {
      expect(declarationsOf(findRuleBody(style, selector)).get('flex-shrink')).toBe('0')
    }

    const tableList = declarationsOf(findRuleBody(style, '.table-list'))
    expect(tableList.get('min-height')).toBe('0')
    expect(tableList.get('overflow-y')).toBe('auto')

    const footer = declarationsOf(findRuleBody(style, '.sidebar-footer'))
    expect(footer.get('flex-shrink')).toBe('0')
    expect(footer.get('margin-top')).toBe('auto')
  })

  it('sizes the desktop inspector to its app-body container while the overlay keeps the offset', () => {
    const style = scopedStyleOf(rightInspectorSource, 'RightInspectorPane.vue')
    const inspector = declarationsOf(findRuleBody(style, '.right-inspector'))
    expect(inspector.get('height')).toBe('100%')
    expect(inspector.get('min-height')).toBe('0')
    expect(inspector.get('height')).not.toBe('100vh')
    expect(style).not.toMatch(/height:\s*100vh/)
    expect(style).toContain('top: var(--jt-titlebar-height, 38px)')
    expect(style).toContain('height: calc(100vh - var(--jt-titlebar-height, 38px))')
  })
})

// Opening the Recycle Bin must not leave the previously active table highlighted:
// two simultaneous active indicators read as a double selection bar.
describe('BaseSidebar single active indicator', () => {
  const now = '2026-01-01T00:00:00.000Z'
  const table: CatalogTable = {
    tableId: 'tbl_1',
    baseId: 'base_1',
    displayName: '客户',
    displayOrder: 0,
    schemaVersion: 1,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  }

  it('drops the table current state while the trash module is active', () => {
    const wrapper = mountSidebar({
      tables: [table],
      activeTableId: table.tableId,
      activeModule: 'trash',
    })
    const row = wrapper.find('.table-row')
    expect(row.exists()).toBe(true)
    expect(row.attributes('data-current')).toBe('false')
    expect(row.attributes('aria-current')).toBeUndefined()

    const trashRow = wrapper
      .findAll('.workspace-row')
      .find((candidate) => candidate.text().includes('回收站'))
    expect(trashRow?.attributes('data-current')).toBe('true')
    expect(trashRow?.attributes('aria-current')).toBe('page')
    wrapper.unmount()
  })

  it('keeps the table current state on the records module', () => {
    const wrapper = mountSidebar({
      tables: [table],
      activeTableId: table.tableId,
      activeModule: 'records',
    })
    const row = wrapper.find('.table-row')
    expect(row.attributes('data-current')).toBe('true')
    expect(row.attributes('aria-current')).toBe('page')
    wrapper.unmount()
  })

  it('drops the table current state while the templates module is active', () => {
    const wrapper = mountSidebar({
      tables: [table],
      activeTableId: table.tableId,
      activeModule: 'templates',
    })
    const row = wrapper.find('.table-row')
    expect(row.attributes('data-current')).toBe('false')
    expect(row.attributes('aria-current')).toBeUndefined()

    const rows = wrapper.findAll('.workspace-row')
    const templatesRow = rows.find((candidate) => candidate.text().includes('模板库'))
    const trashRow = rows.find((candidate) => candidate.text().includes('回收站'))
    expect(templatesRow?.attributes('data-current')).toBe('true')
    expect(templatesRow?.attributes('aria-current')).toBe('page')
    expect(trashRow?.attributes('data-current')).toBe('false')
    expect(trashRow?.attributes('aria-current')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('BaseSidebar workspace template entry and unified Base creation', () => {
  it('renders the templates entry above the trash entry by default', () => {
    const wrapper = mountSidebar()
    const labels = wrapper.findAll('.workspace-row .workspace-label').map((node) => node.text())
    expect(labels).toEqual(['模板库', '回收站'])
    wrapper.unmount()
  })

  it('hides only the templates entry when showTemplatesEntry is false', () => {
    const wrapper = mountSidebar({ showTemplatesEntry: false })
    const labels = wrapper.findAll('.workspace-row .workspace-label').map((node) => node.text())
    expect(labels).toEqual(['回收站'])
    expect(wrapper.text()).not.toContain('模板库')
    wrapper.unmount()
  })

  it('emits open-create-base from the base dropdown create action', async () => {
    const openCreateBase = vi.fn()
    const wrapper = mountSidebar({}, { onOpenCreateBase: openCreateBase })
    const baseMenu = wrapper.findAllComponents({ name: 'ADropdown' })[0]!
    baseMenu.vm.$emit('select', 'create')
    await nextTick()
    expect(openCreateBase).toHaveBeenCalledTimes(1)
    // The sidebar no longer hosts its own duplicate Base creation modal.
    expect(wrapper.find('.modal-stub').exists()).toBe(false)
    wrapper.unmount()
  })
})


describe('BaseSidebar table drag reorder and menu actions', () => {
  const now = '2026-01-01T00:00:00.000Z'
  function makeTables(): CatalogTable[] {
    return ['A', 'B', 'C'].map((name, index) => ({
      tableId: `tbl_${name.toLowerCase()}`,
      baseId: 'base_1',
      displayName: name,
      displayOrder: index,
      schemaVersion: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    }))
  }

  it('drags tables above or below siblings with drop indicators', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 200,
      height: 30,
      top: 0,
      left: 0,
      right: 200,
      bottom: 30,
      toJSON: () => ({}),
    } as DOMRect)
    const reorderTable = vi.fn()
    const tables = makeTables()
    const wrapper = mountSidebar(
      { tables, activeTableId: tables[0]?.tableId },
      { onReorderTable: reorderTable }
    )
    const rows = wrapper.findAll('.table-row')
    expect(rows[0]?.attributes('draggable')).toBe('true')

    await rows[0]?.trigger('dragstart')
    expect(rows[0]?.classes()).toContain('dragging')
    await rows[2]?.trigger('dragover', { clientY: 25 })
    expect(rows[2]?.classes()).toContain('drop-after')
    await rows[2]?.trigger('drop')
    expect(reorderTable).toHaveBeenCalledWith({
      tableId: 'tbl_a',
      targetOrder: 2,
    })

    await rows[2]?.trigger('dragstart')
    await rows[0]?.trigger('dragover', { clientY: 5 })
    expect(rows[0]?.classes()).toContain('drop-before')
    await rows[0]?.trigger('drop')
    expect(reorderTable).toHaveBeenLastCalledWith({
      tableId: 'tbl_c',
      targetOrder: 0,
    })
    vi.restoreAllMocks()
    wrapper.unmount()
  })

  it('disables dragging while the table search filter is active', async () => {
    const reorderTable = vi.fn()
    const tables = makeTables()
    const wrapper = mountSidebar(
      { tables, activeTableId: tables[0]?.tableId },
      { onReorderTable: reorderTable }
    )
    const input = wrapper.find('.table-search')
    await input.setValue('B')
    await nextTick()
    const rows = wrapper.findAll('.table-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.attributes('draggable')).toBe('false')
    await rows[0]?.trigger('dragstart')
    await rows[0]?.trigger('dragover', { clientY: 10 })
    await rows[0]?.trigger('drop')
    expect(reorderTable).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('offers move up, move down and duplicate actions with boundary guards', async () => {
    const reorderTable = vi.fn()
    const duplicateTable = vi.fn()
    const tables = makeTables()
    const wrapper = mountSidebar(
      { tables, activeTableId: tables[0]?.tableId },
      { onReorderTable: reorderTable, onDuplicateTable: duplicateTable }
    )
    const rows = wrapper.findAll('.table-row')
    const dropdowns = wrapper.findAllComponents({ name: 'ADropdown' })
    const firstMenu = dropdowns[1]!
    expect(rows[0]!.find('[data-value="move-up"]').attributes('disabled')).toBeDefined()
    expect(rows[0]!.find('[data-value="move-down"]').attributes('disabled')).toBeUndefined()

    firstMenu.vm.$emit('select', 'move-down')
    await nextTick()
    expect(reorderTable).toHaveBeenLastCalledWith({
      tableId: 'tbl_a',
      targetOrder: 1,
    })
    firstMenu.vm.$emit('select', 'duplicate')
    await nextTick()
    expect(duplicateTable).toHaveBeenCalledWith(tables[0])

    const lastMenu = dropdowns[3]!
    expect(rows[2]!.find('[data-value="move-up"]').attributes('disabled')).toBeUndefined()
    expect(rows[2]!.find('[data-value="move-down"]').attributes('disabled')).toBeDefined()
    lastMenu.vm.$emit('select', 'move-up')
    await nextTick()
    expect(reorderTable).toHaveBeenLastCalledWith({
      tableId: 'tbl_c',
      targetOrder: 1,
    })
    wrapper.unmount()
  })
})
