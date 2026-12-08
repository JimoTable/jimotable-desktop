// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import type { BaseSchemaSnapshot, TrashRecordItem, TrashTableItem } from '@shared/catalog/catalog-types'
import TrashWorkspaceView from './TrashWorkspaceView.vue'
import viewSource from './TrashWorkspaceView.vue?raw'
import { useTrashStore } from '../stores/trash-store'
import { useWorkspaceStore } from '../stores/workspace-store'
import {
  declarationsOf,
  findRuleBody,
  scopedStyleOf
} from '../styles/style-rule-inspector.test-helper'

const now = '2026-01-01T00:00:00.000Z'

const table = {
  tableId: 'tbl_1',
  baseId: 'base_1',
  displayName: '客户',
  displayOrder: 0,
  schemaVersion: 1,
  deletedAt: null,
  createdAt: now,
  updatedAt: now
}

const schema: BaseSchemaSnapshot = {
  base: {
    baseId: 'base_1',
    displayName: 'E2E',
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now
  },
  tables: [table],
  fieldsByTableId: { tbl_1: [] }
}

const recordItem: TrashRecordItem = {
  recordId: 'rec_1',
  baseId: 'base_1',
  tableId: 'tbl_1',
  tableDisplayName: '客户',
  version: 3,
  fields: { name: '张三', city: '上海' },
  deletedAt: now
}

const tableItem: TrashTableItem = {
  tableId: 'tbl_9',
  baseId: 'base_1',
  displayName: '旧订单',
  deletedAt: now
}

const { fakeApi } = vi.hoisted(() => ({
  fakeApi: {
    listTrashTables: vi.fn(),
    listTrashRecords: vi.fn(),
    getBaseSchema: vi.fn(),
    queryRecords: vi.fn(),
    listViews: vi.fn(),
    commitChangeSet: vi.fn(),
    restoreTable: vi.fn(),
    purgeRecord: vi.fn(),
    purgeTable: vi.fn(),
    emptyBaseTrash: vi.fn()
  }
}))

vi.mock('../api/runtime-transport', () => ({ runtimeApi: fakeApi }))

const ModalStub = defineComponent({
  name: 'ModalStub',
  props: { visible: Boolean, title: String },
  emits: ['update:visible', 'ok'],
  setup(props, { slots, emit }) {
    return () =>
      props.visible
        ? h('div', { class: 'modal-stub' }, [
            h('p', { class: 'modal-title' }, props.title),
            slots.default?.(),
            h(
              'button',
              { class: 'modal-ok', onClick: () => emit('ok') },
              '永久清空'
            )
          ])
        : null
  }
})

function mountView(options: { attachTo?: HTMLElement } = {}) {
  return mount(TrashWorkspaceView, {
    ...(options.attachTo ? { attachTo: options.attachTo } : {}),
    global: {
      components: { 'a-modal': ModalStub }
    }
  })
}

/** Promise a test can settle by hand, so "in flight" states are observable. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  setActivePinia(createPinia())
  const workspace = useWorkspaceStore()
  workspace.activeBaseId = 'base_1'
  workspace.activeTableId = null

  fakeApi.listTrashTables.mockResolvedValue([])
  fakeApi.listTrashRecords.mockResolvedValue([])
  fakeApi.getBaseSchema.mockResolvedValue(schema)
  fakeApi.queryRecords.mockResolvedValue({
    records: [],
    totalCount: 0,
    limit: 100,
    offset: 0,
    groupBuckets: []
  })
  fakeApi.listViews.mockResolvedValue([])
  fakeApi.commitChangeSet.mockResolvedValue({ affectedRows: 1, versions: {} })
  fakeApi.restoreTable.mockResolvedValue(undefined)
  fakeApi.purgeRecord.mockResolvedValue(undefined)
  fakeApi.purgeTable.mockResolvedValue(undefined)
  fakeApi.emptyBaseTrash.mockResolvedValue({ purgedTables: 1, purgedRecords: 2 })
})

describe('TrashWorkspaceView layout shell', () => {
  it('keeps generous page padding and one centered aligned column', () => {
    const style = scopedStyleOf(viewSource, 'TrashWorkspaceView.vue')
    const workspace = declarationsOf(findRuleBody(style, '.trash-workspace'))
    expect(workspace.get('padding')).toBe('24px 32px 48px')
    expect(workspace.get('box-sizing')).toBe('border-box')
    expect(workspace.get('overflow-y')).toBe('auto')

    const container = declarationsOf(findRuleBody(style, '.trash-container'))
    expect(container.get('max-width')).toBe('880px')
    expect(container.get('margin')).toBe('0 auto')

    // The card column must not cap its own width, or it drifts out of
    // alignment with the header and tab bar above it.
    const panel = declarationsOf(findRuleBody(style, '.trash-panel'))
    expect(panel.get('width')).toBe('100%')
    expect(panel.has('max-width')).toBe(false)

    const tablist = declarationsOf(findRuleBody(style, '.trash-tablist'))
    expect(tablist.get('border-bottom')).toBe('1px solid var(--border)')
  })

  it('keeps header, tabs and body inside one aligned container', async () => {
    const wrapper = mountView()
    await flushPromises()

    const container = wrapper.find('.trash-container')
    expect(container.exists()).toBe(true)
    expect(container.find('.trash-header').exists()).toBe(true)
    expect(container.find('.trash-toolbar').exists()).toBe(true)
    expect(container.find('.trash-body').exists()).toBe(true)
    expect(container.find('.trash-heading h2').text()).toBe('回收站')
    expect(container.find('.trash-count').text()).toBe('0 项')
    expect(container.find('.trash-description').text()).toContain('恢复被软删除的记录与数据表')
    wrapper.unmount()
  })

  it('disables the empty-trash action only while the bin is empty', async () => {
    const empty = mountView()
    await flushPromises()
    expect(empty.find('.trash-header .trash-btn-danger').attributes('disabled')).toBeDefined()
    empty.unmount()

    fakeApi.listTrashRecords.mockResolvedValue([recordItem])
    const filled = mountView()
    await flushPromises()
    expect(filled.find('.trash-header .trash-btn-danger').attributes('disabled')).toBeUndefined()
    filled.unmount()
  })
})

describe('TrashWorkspaceView tabs', () => {
  it('exposes a tablist with tabs and switches between records and tables', async () => {
    fakeApi.listTrashTables.mockResolvedValue([tableItem])
    fakeApi.listTrashRecords.mockResolvedValue([recordItem])
    const wrapper = mountView()
    await flushPromises()

    const tablist = wrapper.find('[role="tablist"]')
    expect(tablist.attributes('aria-label')).toBe('回收站分类')
    const tabs = wrapper.findAll('[role="tab"]')
    expect(tabs).toHaveLength(2)
    expect(tabs.map((tab) => tab.text())).toEqual(['已删除记录1', '已删除数据表1'])
    expect(tabs[0]?.attributes('aria-selected')).toBe('true')
    expect(wrapper.find('#trash-panel-records').exists()).toBe(true)

    await tabs[1]?.trigger('click')
    expect(tabs[1]?.attributes('aria-selected')).toBe('true')
    expect(wrapper.find('#trash-panel-tables').exists()).toBe(true)
    expect(wrapper.text()).toContain('旧订单')
    wrapper.unmount()
  })

  it('moves focus and selection with the arrow, Home and End keys', async () => {
    const wrapper = mountView({ attachTo: document.body })
    await flushPromises()
    const trash = useTrashStore()
    const tabs = wrapper.findAll('[role="tab"]')

    await tabs[0]?.trigger('keydown', { key: 'ArrowRight' })
    expect(trash.activeTab).toBe('tables')
    expect(wrapper.findAll('[role="tab"]')[1]?.attributes('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(wrapper.findAll('[role="tab"]')[1]?.element)

    await wrapper.findAll('[role="tab"]')[1]?.trigger('keydown', { key: 'ArrowLeft' })
    expect(trash.activeTab).toBe('records')

    await tabs[0]?.trigger('keydown', { key: 'End' })
    expect(trash.activeTab).toBe('tables')

    await wrapper.findAll('[role="tab"]')[1]?.trigger('keydown', { key: 'Home' })
    expect(trash.activeTab).toBe('records')
    wrapper.unmount()
  })
})

describe('TrashWorkspaceView recovery actions', () => {
  it('restores and purges a deleted record', async () => {
    fakeApi.listTrashRecords.mockResolvedValue([recordItem])
    const wrapper = mountView()
    await flushPromises()

    const buttons = wrapper.findAll('.trash-item .trash-btn')
    expect(buttons.map((button) => button.text())).toEqual(['恢复记录', '永久删除'])

    await buttons[0]?.trigger('click')
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith('base_1', 'tbl_1', {
      operations: [{ kind: 'RESTORE', recordId: 'rec_1', expectedVersion: 3 }],
      provenance: 'ui'
    })

    await wrapper.findAll('.trash-item .trash-btn')[1]?.trigger('click')
    await flushPromises()
    expect(fakeApi.purgeRecord).toHaveBeenCalledWith('base_1', 'tbl_1', 'rec_1')
    wrapper.unmount()
  })

  it('restores and purges a deleted table from the tables tab', async () => {
    fakeApi.listTrashTables.mockResolvedValue([tableItem])
    const wrapper = mountView()
    await flushPromises()
    await wrapper.findAll('[role="tab"]')[1]?.trigger('click')

    const buttons = wrapper.findAll('.trash-item .trash-btn')
    expect(buttons.map((button) => button.text())).toEqual(['恢复数据表', '永久删除'])

    await buttons[0]?.trigger('click')
    await flushPromises()
    expect(fakeApi.restoreTable).toHaveBeenCalledWith('base_1', 'tbl_9')

    await wrapper.findAll('.trash-item .trash-btn')[1]?.trigger('click')
    await flushPromises()
    expect(fakeApi.purgeTable).toHaveBeenCalledWith('base_1', 'tbl_9')
    wrapper.unmount()
  })

  it('opens the empty-trash confirmation and empties the bin on confirm', async () => {
    fakeApi.listTrashRecords.mockResolvedValue([recordItem])
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.modal-stub').exists()).toBe(false)
    await wrapper.find('.trash-header .trash-btn-danger').trigger('click')
    expect(wrapper.find('.modal-stub').exists()).toBe(true)
    expect(wrapper.find('.modal-title').text()).toBe('清空回收站')

    await wrapper.find('.modal-ok').trigger('click')
    await flushPromises()
    expect(fakeApi.emptyBaseTrash).toHaveBeenCalledWith('base_1')
    expect(wrapper.find('.modal-stub').exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders the store error in an alert when loading fails', async () => {
    fakeApi.listTrashRecords.mockRejectedValue(new Error('读取回收站失败'))
    const wrapper = mountView()
    await flushPromises()
    const alert = wrapper.find('[role="alert"]')
    expect(alert.exists()).toBe(true)
    expect(alert.text()).toContain('读取回收站失败')
    wrapper.unmount()
  })
})

describe('TrashWorkspaceView tabpanel accessibility', () => {
  it('keeps both aria-controls targets in the DOM whichever tab is active', async () => {
    const wrapper = mountView()
    await flushPromises()

    for (const tab of wrapper.findAll('[role="tab"]')) {
      const controls = tab.attributes('aria-controls')
      expect(controls).toBeTruthy()
      expect(wrapper.find(`#${controls}`).exists()).toBe(true)
    }

    const panels = wrapper.findAll('[role="tabpanel"]')
    expect(panels.map((panel) => panel.attributes('id'))).toEqual([
      'trash-panel-records',
      'trash-panel-tables'
    ])
    expect(wrapper.find('#trash-panel-records').attributes('hidden')).toBeUndefined()
    expect(wrapper.find('#trash-panel-tables').attributes('hidden')).toBeDefined()
    wrapper.unmount()
  })

  it('makes empty or loading panels reachable with tabindex 0', async () => {
    const empty = mountView()
    await flushPromises()
    expect(empty.find('#trash-panel-records').attributes('tabindex')).toBe('0')
    expect(empty.find('#trash-panel-tables').attributes('tabindex')).toBe('0')
    empty.unmount()

    const pendingTables = deferred<TrashTableItem[]>()
    const pendingRecords = deferred<TrashRecordItem[]>()
    fakeApi.listTrashTables.mockReturnValue(pendingTables.promise)
    fakeApi.listTrashRecords.mockReturnValue(pendingRecords.promise)
    const loading = mountView()
    await nextTick()
    expect(loading.find('#trash-panel-records').attributes('tabindex')).toBe('0')
    expect(loading.find('#trash-panel-tables').attributes('tabindex')).toBe('0')
    expect(loading.find('.trash-header .trash-btn-danger').attributes('disabled')).toBeDefined()
    pendingTables.resolve([])
    pendingRecords.resolve([])
    await flushPromises()
    loading.unmount()
  })

  it('drops the tab stop once a panel has rows', async () => {
    fakeApi.listTrashRecords.mockResolvedValue([recordItem])
    fakeApi.listTrashTables.mockResolvedValue([tableItem])
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('#trash-panel-records').attributes('tabindex')).toBeUndefined()
    expect(wrapper.find('#trash-panel-tables').attributes('tabindex')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('TrashWorkspaceView danger button contrast', () => {
  it('uses an opaque base and a high-contrast danger label', () => {
    const style = scopedStyleOf(viewSource, 'TrashWorkspaceView.vue')
    const danger = declarationsOf(findRuleBody(style, '.trash-btn-danger:not(:disabled)'))
    expect(danger.get('background')).toBe('var(--background)')
    expect(danger.get('color')).toBe(
      'color-mix(in srgb, var(--destructive) 80%, var(--foreground))'
    )
    expect(danger.get('border-color')).toBe('var(--jt-danger-border)')

    const hover = declarationsOf(findRuleBody(style, '.trash-btn-danger:hover:not(:disabled)'))
    expect(hover.get('background')).toBe(
      'color-mix(in srgb, var(--destructive) 8%, var(--background))'
    )
    expect(hover.get('border-color')).toBe('var(--jt-danger-border)')
  })
})

describe('TrashWorkspaceView Base switching safety', () => {
  it('closes the confirmation and blocks emptying while the next Base loads', async () => {
    fakeApi.listTrashRecords.mockResolvedValue([recordItem])
    const wrapper = mountView()
    await flushPromises()

    const emptyButton = wrapper.find('.trash-header .trash-btn-danger')
    expect(emptyButton.attributes('disabled')).toBeUndefined()
    await emptyButton.trigger('click')
    expect(wrapper.find('.modal-stub').exists()).toBe(true)

    const pendingTables = deferred<TrashTableItem[]>()
    const pendingRecords = deferred<TrashRecordItem[]>()
    fakeApi.listTrashTables.mockReturnValue(pendingTables.promise)
    fakeApi.listTrashRecords.mockReturnValue(pendingRecords.promise)

    const workspace = useWorkspaceStore()
    workspace.activeBaseId = 'base_2'
    await nextTick()

    // The stale modal must be gone and Base A's rows dropped immediately, so
    // the header cannot act on another Base's items while Base B loads.
    expect(wrapper.find('.modal-stub').exists()).toBe(false)
    expect(useTrashStore().totalCount).toBe(0)
    expect(useTrashStore().loadedBaseId).toBeNull()
    expect(emptyButton.attributes('disabled')).toBeDefined()
    expect(fakeApi.emptyBaseTrash).not.toHaveBeenCalled()

    pendingTables.resolve([])
    pendingRecords.resolve([recordItem])
    await flushPromises()
    expect(emptyButton.attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('clears Base A rows and keeps the bin locked when Base B fails to load', async () => {
    fakeApi.listTrashTables.mockResolvedValue([tableItem])
    fakeApi.listTrashRecords.mockResolvedValue([recordItem])
    const wrapper = mountView()
    await flushPromises()

    const trash = useTrashStore()
    const emptyButton = () => wrapper.find('.trash-header .trash-btn-danger')
    expect(wrapper.findAll('#trash-panel-records .trash-item')).toHaveLength(1)
    expect(trash.loadedBaseId).toBe('base_1')
    expect(trash.isActiveBaseLoaded).toBe(true)
    expect(emptyButton().attributes('disabled')).toBeUndefined()

    fakeApi.listTrashTables.mockRejectedValue(new Error('Base B 回收站读取失败'))
    fakeApi.listTrashRecords.mockRejectedValue(new Error('Base B 回收站读取失败'))
    useWorkspaceStore().activeBaseId = 'base_2'
    await flushPromises()

    // Base A's rows must not survive the failed switch, and the empty action
    // stays locked because Base B never produced a successful load.
    expect(fakeApi.listTrashRecords).toHaveBeenCalledWith('base_2')
    expect(wrapper.findAll('.trash-item')).toHaveLength(0)
    expect(trash.totalCount).toBe(0)
    expect(trash.loadedBaseId).toBeNull()
    expect(trash.isActiveBaseLoaded).toBe(false)
    expect(trash.error).toContain('Base B 回收站读取失败')
    expect(emptyButton().attributes('disabled')).toBeDefined()

    await emptyButton().trigger('click')
    expect(wrapper.find('.modal-stub').exists()).toBe(false)
    expect(fakeApi.emptyBaseTrash).not.toHaveBeenCalled()

    // The confirmation callback itself is guarded, not just the trigger button.
    wrapper.findComponent(ModalStub).vm.$emit('ok')
    await flushPromises()
    expect(fakeApi.emptyBaseTrash).not.toHaveBeenCalled()

    // A successful load of the new Base unlocks the bin again.
    fakeApi.listTrashTables.mockResolvedValue([])
    fakeApi.listTrashRecords.mockResolvedValue([recordItem])
    await trash.loadTrash()
    await flushPromises()
    expect(trash.loadedBaseId).toBe('base_2')
    expect(trash.isActiveBaseLoaded).toBe(true)
    expect(emptyButton().attributes('disabled')).toBeUndefined()

    wrapper.findComponent(ModalStub).vm.$emit('ok')
    await flushPromises()
    expect(fakeApi.emptyBaseTrash).toHaveBeenCalledWith('base_2')
    wrapper.unmount()
  })

  it('refuses to empty while a trash load is still in flight', async () => {
    fakeApi.listTrashRecords.mockResolvedValue([recordItem])
    const wrapper = mountView()
    await flushPromises()
    await wrapper.find('.trash-header .trash-btn-danger').trigger('click')
    expect(wrapper.find('.modal-stub').exists()).toBe(true)

    const trash = useTrashStore()
    trash.loading = true
    await nextTick()
    await wrapper.find('.modal-ok').trigger('click')
    await flushPromises()
    expect(fakeApi.emptyBaseTrash).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('TrashWorkspaceView in-flight row mutations', () => {
  it('restores a record only once when double clicked', async () => {
    fakeApi.listTrashRecords.mockResolvedValue([recordItem])
    const pending = deferred<{ affectedRows: number; versions: Record<string, number> }>()
    fakeApi.commitChangeSet.mockReturnValue(pending.promise)
    const wrapper = mountView()
    await flushPromises()

    const restore = wrapper.findAll('.trash-item .trash-btn')[0]!
    await Promise.all([restore.trigger('click'), restore.trigger('click')])
    expect(fakeApi.commitChangeSet).toHaveBeenCalledTimes(1)
    await flushPromises()
    expect(restore.attributes('disabled')).toBeDefined()

    pending.resolve({ affectedRows: 1, versions: {} })
    await flushPromises()
    expect(wrapper.findAll('.trash-item .trash-btn')[0]?.attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('purges a record only once when double clicked', async () => {
    fakeApi.listTrashRecords.mockResolvedValue([recordItem])
    const pending = deferred<void>()
    fakeApi.purgeRecord.mockReturnValue(pending.promise)
    const wrapper = mountView()
    await flushPromises()

    const purge = wrapper.findAll('.trash-item .trash-btn')[1]!
    await Promise.all([purge.trigger('click'), purge.trigger('click')])
    expect(fakeApi.purgeRecord).toHaveBeenCalledTimes(1)
    await flushPromises()
    expect(purge.attributes('disabled')).toBeDefined()

    pending.resolve()
    await flushPromises()
    expect(wrapper.findAll('.trash-item .trash-btn')[1]?.attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('restores a table only once when double clicked', async () => {
    fakeApi.listTrashTables.mockResolvedValue([tableItem])
    const pending = deferred<void>()
    fakeApi.restoreTable.mockReturnValue(pending.promise)
    const wrapper = mountView()
    await flushPromises()
    await wrapper.findAll('[role="tab"]')[1]?.trigger('click')

    const restore = wrapper.findAll('.trash-item .trash-btn')[0]!
    await Promise.all([restore.trigger('click'), restore.trigger('click')])
    expect(fakeApi.restoreTable).toHaveBeenCalledTimes(1)
    await flushPromises()
    expect(restore.attributes('disabled')).toBeDefined()

    pending.resolve()
    await flushPromises()
    expect(wrapper.findAll('.trash-item .trash-btn')[0]?.attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('purges a table only once when double clicked', async () => {
    fakeApi.listTrashTables.mockResolvedValue([tableItem])
    const pending = deferred<void>()
    fakeApi.purgeTable.mockReturnValue(pending.promise)
    const wrapper = mountView()
    await flushPromises()
    await wrapper.findAll('[role="tab"]')[1]?.trigger('click')

    const purge = wrapper.findAll('.trash-item .trash-btn')[1]!
    await Promise.all([purge.trigger('click'), purge.trigger('click')])
    expect(fakeApi.purgeTable).toHaveBeenCalledTimes(1)
    await flushPromises()
    expect(purge.attributes('disabled')).toBeDefined()

    pending.resolve()
    await flushPromises()
    expect(wrapper.findAll('.trash-item .trash-btn')[1]?.attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })
})
