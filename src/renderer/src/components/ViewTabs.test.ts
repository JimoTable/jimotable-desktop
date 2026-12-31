// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import {
  Doption as ArcoDoption,
  Dropdown as ArcoDropdown,
  Input as ArcoInput,
  Modal as ArcoModal
} from '@arco-design/web-vue'
import type { NamedView } from '@shared/catalog/catalog-types'
import ViewTabs from './ViewTabs.vue'

const now = '2026-01-01T00:00:00.000Z'

function namedView(viewId: string, displayName: string): NamedView {
  return {
    viewId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName,
    displayOrder: 0,
    isDefault: false,
    config: {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    },
    createdAt: now,
    updatedAt: now
  }
}

const views = [namedView('view_1', '视图一'), namedView('view_2', '视图二')]

const mounted: VueWrapper[] = []

interface ViewTabsListeners {
  onSave: ReturnType<typeof vi.fn>
  onRename: ReturnType<typeof vi.fn>
  onUpdate: ReturnType<typeof vi.fn>
}

function mountViewTabs(props: Record<string, unknown> = {}): {
  wrapper: VueWrapper
  listeners: ViewTabsListeners
} {
  const listeners: ViewTabsListeners = {
    onSave: vi.fn(),
    onRename: vi.fn(),
    onUpdate: vi.fn()
  }
  const wrapper = mount(ViewTabs, {
    attachTo: document.body,
    props: {
      views,
      activeViewId: 'view_1',
      ...props
    },
    attrs: listeners as unknown as Record<string, unknown>,
    global: {
      components: {
        'a-modal': ArcoModal,
        'a-input': ArcoInput,
        'a-dropdown': ArcoDropdown,
        'a-doption': ArcoDoption
      }
    }
  })
  mounted.push(wrapper)
  return { wrapper, listeners }
}

interface ModalHandle {
  props(name: string): unknown
}

function findVisibleModal(wrapper: VueWrapper, title: string): ModalHandle | undefined {
  const modal = wrapper
    .findAllComponents(ArcoModal)
    .find((candidate) => candidate.props('visible') === true && candidate.props('title') === title)
  return modal as unknown as ModalHandle | undefined
}

function isModalVisible(wrapper: VueWrapper, title: string): boolean {
  return findVisibleModal(wrapper, title) !== undefined
}

function beforeOkOf(wrapper: VueWrapper, title: string): () => boolean {
  const modal = findVisibleModal(wrapper, title)
  if (!modal) {
    throw new Error(`visible modal not found: ${title}`)
  }
  return modal.props('onBeforeOk') as () => boolean
}

async function openSaveModal(wrapper: VueWrapper): Promise<void> {
  await wrapper.find('.save-view').trigger('click')
  await nextTick()
  await flushPromises()
}

async function settle(): Promise<void> {
  await nextTick()
  await flushPromises()
}

function saveInput(wrapper: VueWrapper) {
  return wrapper.findAllComponents(ArcoInput)[0]
}

function renameInput(wrapper: VueWrapper) {
  return wrapper.findAllComponents(ArcoInput)[1]
}

function dispatchEscape(): void {
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  )
}

afterEach(() => {
  for (const wrapper of mounted.splice(0)) {
    wrapper.unmount()
  }
  document.body.innerHTML = ''
})

describe('ViewTabs modal validation', () => {
  it('vetoes blank, duplicate and over-limit Save names without closing the modal', async () => {
    const { wrapper, listeners } = mountViewTabs()
    await openSaveModal(wrapper)
    expect(beforeOkOf(wrapper, '保存当前视图')()).toBe(false)
    await settle()
    expect(listeners.onSave).not.toHaveBeenCalled()
    expect(isModalVisible(wrapper, '保存当前视图')).toBe(true)
    expect(document.body.textContent).toContain('视图名称不能为空')

    saveInput(wrapper).vm.$emit('update:modelValue', '视图一')
    await settle()
    expect(beforeOkOf(wrapper, '保存当前视图')()).toBe(false)
    await settle()
    expect(listeners.onSave).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('已存在同名视图')

    saveInput(wrapper).vm.$emit('update:modelValue', '  ')
    await settle()
    expect(beforeOkOf(wrapper, '保存当前视图')()).toBe(false)
    await settle()
    expect(listeners.onSave).not.toHaveBeenCalled()
  })

  it('vetoes Save once the 20-view limit is reached', async () => {
    const manyViews = Array.from({ length: 20 }, (_unused, index) =>
      namedView(`view_${index}`, `视图 ${index}`)
    )
    const { wrapper, listeners } = mountViewTabs({ views: manyViews })
    await openSaveModal(wrapper)
    saveInput(wrapper).vm.$emit('update:modelValue', '第 21 个视图')
    await settle()
    expect(beforeOkOf(wrapper, '保存当前视图')()).toBe(false)
    await settle()
    expect(listeners.onSave).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('最多保存 20 个命名视图')
  })

  it('closes and emits save exactly once for a valid name', async () => {
    const { wrapper, listeners } = mountViewTabs()
    await openSaveModal(wrapper)
    saveInput(wrapper).vm.$emit('update:modelValue', '  新视图  ')
    await settle()

    expect(beforeOkOf(wrapper, '保存当前视图')()).toBe(true)
    await settle()

    expect(listeners.onSave).toHaveBeenCalledTimes(1)
    expect(listeners.onSave).toHaveBeenCalledWith('新视图')
    expect(isModalVisible(wrapper, '保存当前视图')).toBe(false)
  })

  it('disables submission while a view save is in flight', async () => {
    const { wrapper, listeners } = mountViewTabs()
    await openSaveModal(wrapper)
    saveInput(wrapper).vm.$emit('update:modelValue', '新视图')
    await settle()

    await wrapper.setProps({ savingView: true })
    await settle()

    expect(beforeOkOf(wrapper, '保存当前视图')()).toBe(false)
    expect(listeners.onSave).not.toHaveBeenCalled()
    expect(isModalVisible(wrapper, '保存当前视图')).toBe(true)
    // Every trigger is also visibly locked while a view write is in flight.
    expect(wrapper.find('.save-view').attributes('disabled')).toBeDefined()
  })

  it('vetoes blank and duplicate Rename names, then closes for a unique name', async () => {
    const { wrapper, listeners } = mountViewTabs()
    const dropdown = wrapper.findAllComponents(ArcoDropdown)[0]
    dropdown.vm.$emit('select', 'rename')
    await settle()

    expect(isModalVisible(wrapper, '重命名视图')).toBe(true)
    renameInput(wrapper).vm.$emit('update:modelValue', '   ')
    await settle()
    expect(beforeOkOf(wrapper, '重命名视图')()).toBe(false)
    await settle()
    expect(document.body.textContent).toContain('视图名称不能为空')

    renameInput(wrapper).vm.$emit('update:modelValue', '视图二')
    await settle()
    expect(beforeOkOf(wrapper, '重命名视图')()).toBe(false)
    await settle()
    expect(listeners.onRename).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('已存在同名视图')

    renameInput(wrapper).vm.$emit('update:modelValue', '新名字')
    await settle()
    expect(beforeOkOf(wrapper, '重命名视图')()).toBe(true)
    await settle()
    expect(listeners.onRename).toHaveBeenCalledWith('view_1', '新名字')
  })

  it('ignores view menu mutations while a view write is in flight', async () => {
    const { wrapper, listeners } = mountViewTabs({ savingView: true })
    const dropdown = wrapper.findAllComponents(ArcoDropdown)[0]
    dropdown.vm.$emit('select', 'rename')
    await settle()
    expect(isModalVisible(wrapper, '重命名视图')).toBe(false)

    dropdown.vm.$emit('select', 'update')
    dropdown.vm.$emit('select', 'delete')
    await settle()
    expect(listeners.onUpdate).not.toHaveBeenCalled()
    expect(listeners.onRename).not.toHaveBeenCalled()
  })

  it('keeps Enter and OK on the same validation path', async () => {
    const { wrapper, listeners } = mountViewTabs()
    await openSaveModal(wrapper)

    saveInput(wrapper).vm.$emit('update:modelValue', '视图二')
    await settle()
    saveInput(wrapper).vm.$emit('press-enter')
    await settle()
    expect(listeners.onSave).not.toHaveBeenCalled()
    expect(isModalVisible(wrapper, '保存当前视图')).toBe(true)

    saveInput(wrapper).vm.$emit('update:modelValue', '回车视图')
    await settle()
    saveInput(wrapper).vm.$emit('press-enter')
    await settle()
    expect(listeners.onSave).toHaveBeenCalledWith('回车视图')
  })

  it('closes the save modal on Escape with a real Arco Modal', async () => {
    const { wrapper } = mountViewTabs()
    await openSaveModal(wrapper)
    expect(isModalVisible(wrapper, '保存当前视图')).toBe(true)

    dispatchEscape()
    await nextTick()
    await flushPromises()

    expect(isModalVisible(wrapper, '保存当前视图')).toBe(false)
  })
})

describe('ViewTabs open menu tracking', () => {
  it('drops a stale open-menu id when its view disappears and reappears', async () => {
    const { wrapper } = mountViewTabs()
    await wrapper.findAll('.view-menu')[0]?.trigger('click')
    await settle()

    expect(wrapper.findAll('.view-tab-group.menu-open')).toHaveLength(1)

    // The dropdown unmounts with its view without emitting a closing visibility event.
    await wrapper.setProps({ views: [views[1] as NamedView] })
    await settle()
    expect(wrapper.findAll('.view-tab-group.menu-open')).toHaveLength(0)

    // Restoring the same view id must not resurrect the removed view's open menu.
    await wrapper.setProps({ views })
    await settle()
    expect(wrapper.findAll('.view-tab-group.menu-open')).toHaveLength(0)
  })
})

describe('ViewTabs Kanban view indicator', () => {
  it('shows a subtle board icon only on saved Kanban views', () => {
    const gridView = namedView('view_grid', '网格视图')
    const kanbanView: NamedView = {
      ...namedView('view_kanban', '看板视图'),
      config: {
        ...namedView('view_kanban', '看板视图').config,
        viewType: 'kanban',
        kanban: { groupFieldId: 'fld_status' }
      }
    }
    const { wrapper } = mountViewTabs({
      views: [gridView, kanbanView],
      activeViewId: 'view_grid'
    })
    const groups = wrapper.findAll('.view-tab-group')
    // Index 0 is the default table view; saved views follow.
    expect(groups[1]?.find('.view-type-icon').exists()).toBe(false)
    expect(groups[2]?.find('.view-type-icon').exists()).toBe(true)
    expect(groups[2]?.find('.view-type-icon').attributes('title')).toBe('看板视图')
    expect(groups[2]?.text()).toContain('看板视图')
  })
})

describe('ViewTabs Calendar view indicator', () => {
  it('shows a subtle calendar icon only on saved Calendar views', () => {
    const gridView = namedView('view_grid', '网格视图')
    const calendarView: NamedView = {
      ...namedView('view_calendar', '日历视图'),
      config: {
        ...namedView('view_calendar', '日历视图').config,
        viewType: 'calendar',
        calendar: { dateFieldId: 'fld_due' }
      }
    }
    const { wrapper } = mountViewTabs({
      views: [gridView, calendarView],
      activeViewId: 'view_grid'
    })
    const groups = wrapper.findAll('.view-tab-group')
    expect(groups[1]?.find('.view-type-icon').exists()).toBe(false)
    expect(groups[2]?.find('.view-type-icon').exists()).toBe(true)
    expect(groups[2]?.find('.view-type-icon').attributes('title')).toBe('日历视图')
    expect(groups[2]?.find('.calendar-view-icon').exists()).toBe(true)
    expect(groups[2]?.text()).toContain('日历视图')
  })
})

describe('ViewTabs Gallery view indicator', () => {
  it('shows a subtle gallery icon only on saved Gallery views', () => {
    const gridView = namedView('view_grid', '网格视图')
    const galleryView: NamedView = {
      ...namedView('view_gallery', '画廊视图'),
      config: {
        ...namedView('view_gallery', '画廊视图').config,
        viewType: 'gallery',
        gallery: { coverFieldId: 'fld_cover' }
      }
    }
    const { wrapper } = mountViewTabs({
      views: [gridView, galleryView],
      activeViewId: 'view_grid'
    })
    const groups = wrapper.findAll('.view-tab-group')
    expect(groups[1]?.find('.view-type-icon').exists()).toBe(false)
    expect(groups[2]?.find('.view-type-icon').exists()).toBe(true)
    expect(groups[2]?.find('.view-type-icon').attributes('title')).toBe('画廊视图')
    expect(groups[2]?.find('.gallery-view-icon').exists()).toBe(true)
    expect(groups[2]?.text()).toContain('画廊视图')
  })
})
