// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import RecordDrawer from './RecordDrawer.vue'
import RightInspectorPane from './RightInspectorPane.vue'
import { useInspectorStore } from '../stores/inspector-store'
import { useRecordsStore } from '../stores/records-store'
import { useWorkspaceStore } from '../stores/workspace-store'
import { JimoError } from '@shared/errors/jimo-error'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'

const { fakeRuntimeApi } = vi.hoisted(() => ({
  fakeRuntimeApi: {
    getRecord: vi.fn(),
    listRecordBacklinks: vi.fn(),
    queryRecords: vi.fn(),
    commitChangeSet: vi.fn()
  }
}))

vi.mock('../api/runtime-transport', () => ({ runtimeApi: fakeRuntimeApi }))

const now = '2026-01-01T00:00:00.000Z'
const field = {
  fieldId: 'fld_name',
  baseId: 'base_1',
  tableId: 'tbl_1',
  displayName: '姓名',
  fieldType: 'short_text' as const,
  ordinal: 0,
  unique: false,
  definition: { type: 'short_text' as const, config: {}, nullable: true, defaultValue: null },
  createdAt: now,
  updatedAt: now
}

const SlotStub = { template: '<div class="stub"><slot /></div>' }

// Declares the drawer props this suite asserts on so `props('record')` reflects the real contract
// instead of relying on stub prop inheritance.
const RecordDrawerStub = defineComponent({
  name: 'RecordDrawer',
  props: {
    visible: { type: Boolean, default: false },
    record: { type: Object, default: null },
    fields: { type: Array, default: () => [] },
    baseId: { type: String, default: '' },
    fieldsByTableId: { type: Object, default: () => ({}) },
    tableId: { type: String, default: '' },
    backlinkRefreshToken: { type: Number, default: 0 },
    saving: { type: Boolean, default: false },
    creating: { type: Boolean, default: false },
    initialFields: { type: Object, default: null },
    shortcutDisabled: { type: Boolean, default: false }
  },
  emits: ['save', 'dirty-change', 'navigate-relation', 'update:visible'],
  template: '<div class="record-drawer-stub"><slot /></div>'
})

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  fakeRuntimeApi.getRecord.mockReset().mockReturnValue(new Promise(() => {}))
  fakeRuntimeApi.listRecordBacklinks.mockReset().mockResolvedValue([])
  fakeRuntimeApi.queryRecords.mockReset().mockResolvedValue({
    records: [],
    totalCount: 0,
    limit: 100,
    offset: 0,
    hasMore: false,
    groupBuckets: [],
    summaries: []
  })
  fakeRuntimeApi.commitChangeSet.mockReset()
  const workspace = useWorkspaceStore()
  workspace.activeBaseId = 'base_1'
  workspace.activeTableId = 'tbl_1'
  workspace.schema = {
    base: {
      baseId: 'base_1',
      displayName: 'E2E',
      schemaVersion: 1,
      createdAt: now,
      updatedAt: now
    },
    tables: [
      {
        tableId: 'tbl_1',
        baseId: 'base_1',
        displayName: '客户',
        displayOrder: 0,
        schemaVersion: 1,
        deletedAt: null,
        createdAt: now,
        updatedAt: now
      }
    ],
    fieldsByTableId: { tbl_1: [field] }
  }
})

function mountPane(width?: number) {
  return mount(RightInspectorPane, {
    props: width === undefined ? {} : { width },
    global: {
      stubs: {
        RecordDrawer: RecordDrawerStub,
        FieldDrawer: SlotStub,
        'a-popconfirm': SlotStub
      }
    }
  })
}

describe('RightInspectorPane', () => {
  it('switches between the record and schema tabs', async () => {
    const wrapper = mountPane()
    const inspector = useInspectorStore()
    const tabs = wrapper.findAll('.inspector-tab')
    expect(tabs).toHaveLength(2)
    expect(tabs.map((tab) => tab.text())).toEqual(['记录', '字段'])
    expect(inspector.activeTab).toBe('record')

    await tabs[1]?.trigger('click')
    expect(inspector.activeTab).toBe('schema')

    await tabs[0]?.trigger('click')
    expect(inspector.activeTab).toBe('record')
    wrapper.unmount()
  })

  it('persists collapse state from the pane header', async () => {
    const wrapper = mountPane()
    const inspector = useInspectorStore()
    expect(inspector.visible).toBe(true)
    await wrapper.find('button[aria-label="收起检查器面板"]').trigger('click')
    expect(inspector.visible).toBe(false)
    expect(localStorage.getItem('jimo.inspector.visible')).toBe('false')
    wrapper.unmount()
  })

  it('consumes a pending field form request on first mount and does not replay it', async () => {
    const inspector = useInspectorStore()
    inspector.hide()
    inspector.openFieldForm(null)
    const wrapper = mountPane()
    await nextTick()
    expect(wrapper.find('.form-heading').text()).toContain('新增字段')
    expect(inspector.fieldFormRequest).toBeNull()
    wrapper.unmount()

    const reopened = mountPane()
    expect(reopened.find('.form-heading').exists()).toBe(false)
    expect(reopened.find('.field-row').exists()).toBe(true)
    reopened.unmount()
  })

  it('opens an edit form from a pending field request', async () => {
    const inspector = useInspectorStore()
    inspector.hide()
    inspector.openFieldForm('fld_name')
    const wrapper = mountPane()
    await nextTick()
    expect(wrapper.find('.form-heading').text()).toContain('编辑字段')
    expect(inspector.fieldFormRequest).toBeNull()
    wrapper.unmount()
  })

  it('does not let a late create from table A overwrite table B selection', async () => {
    const inspector = useInspectorStore()
    const workspace = useWorkspaceStore()
    const records = useRecordsStore()
    let resolveCreate: ((record: { id: string }) => void) | undefined
    const pending = new Promise<{ id: string }>((resolve) => {
      resolveCreate = resolve
    })
    vi.spyOn(records, 'createRecord').mockReturnValue(pending as never)

    const wrapper = mount(RightInspectorPane, {
      global: {
        stubs: {
          FieldDrawer: SlotStub,
          'a-popconfirm': SlotStub
        }
      }
    })
    inspector.startCreateRecord()
    await nextTick()
    await flushPromises()
    wrapper.findComponent(RecordDrawer).vm.$emit('save', { fld_name: 'A' })

    workspace.activeTableId = 'tbl_2'
    await nextTick()
    inspector.openRecord('record_b')
    expect(inspector.selectedRecordId).toBe('record_b')

    resolveCreate?.({ id: 'record_a' })
    await flushPromises()
    expect(inspector.selectedRecordId).toBe('record_b')
    expect(inspector.visible).toBe(true)
    wrapper.unmount()
  })

  it('clears record context on table changes while the pane is hidden', async () => {
    const inspector = useInspectorStore()
    const workspace = useWorkspaceStore()
    inspector.startCreateRecord()
    inspector.hide()
    workspace.activeTableId = 'tbl_2'
    await nextTick()
    expect(inspector.creatingRecord).toBe(false)
    expect(inspector.selectedRecordId).toBeNull()
    const wrapper = mountPane()
    expect(wrapper.find('.record-context').exists()).toBe(false)
    expect(wrapper.text()).toContain('从表格展开一行')
    wrapper.unmount()
  })

  it('keeps the record drawer mounted when the selected row disappears externally', async () => {
    const inspector = useInspectorStore()
    const records = useRecordsStore()
    records.records = [
      {
        id: 'rec_1',
        version: 1,
        fields: { fld_name: 'Ada' },
        createdAt: now,
        updatedAt: now,
        deletedAt: null
      }
    ]
    inspector.openRecord('rec_1')
    const wrapper = mountPane()
    await nextTick()
    const beforeRemoval = wrapper.findComponent(RecordDrawer).props()
    expect(beforeRemoval.visible).toBe(true)
    expect(beforeRemoval.record).toMatchObject({ id: 'rec_1', fields: { fld_name: 'Ada' } })

    records.records = []
    await nextTick()
    expect(wrapper.find('.record-context').exists()).toBe(true)
    expect(wrapper.findComponent(RecordDrawer).exists()).toBe(true)
    const afterRemoval = wrapper.findComponent(RecordDrawer).props()
    expect(afterRemoval.visible).toBe(true)
    expect(afterRemoval.record).toBeNull()
    wrapper.unmount()
  })

  it('syncs a clicked row only while visible and not creating', () => {
    const inspector = useInspectorStore()
    inspector.openRecord('record_a')
    inspector.syncRecord('record_b')
    expect(inspector.selectedRecordId).toBe('record_b')
    inspector.startCreateRecord()
    inspector.syncRecord('record_c')
    expect(inspector.selectedRecordId).toBeNull()
  })
})


describe('RightInspectorPane resizer', () => {
  it('adjusts width with the keyboard and resets on double click', async () => {
    const updateWidth = vi.fn()
    const resetWidth = vi.fn()
    const wrapper = mount(RightInspectorPane, {
      props: { width: 340 },
      attrs: { 'onUpdate:width': updateWidth, onResetWidth: resetWidth },
      global: {
        stubs: {
          RecordDrawer: RecordDrawerStub,
          FieldDrawer: SlotStub,
          LocalAccessDrawer: SlotStub,
          'a-popconfirm': SlotStub
        }
      }
    })
    const resizer = wrapper.find('.inspector-resizer')
    expect(resizer.exists()).toBe(true)
    await resizer.trigger('keydown', { key: 'ArrowLeft' })
    expect(updateWidth).toHaveBeenCalledWith(356)
    await resizer.trigger('dblclick')
    expect(resetWidth).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})


describe('RightInspectorPane drag cleanup', () => {
  it('removes every pointer listener and restores body styles on unmount', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    document.body.style.userSelect = 'text'
    document.body.style.cursor = 'auto'
    const wrapper = mountPane()
    await wrapper.find('.inspector-resizer').trigger('pointerdown', { button: 0, clientX: 1000 })
    expect(add.mock.calls.some(([type]) => type === 'pointermove')).toBe(true)
    wrapper.unmount()
    const removed = remove.mock.calls.map(([type]) => type)
    expect(removed).toEqual(expect.arrayContaining(['pointermove', 'pointerup', 'pointercancel', 'blur']))
    expect(document.body.style.userSelect).toBe('text')
    expect(document.body.style.cursor).toBe('auto')
    add.mockRestore()
    remove.mockRestore()
  })
})


describe('RightInspectorPane linked-record navigation', () => {
  const table2 = {
    tableId: 'tbl_2',
    baseId: 'base_1',
    displayName: '项目',
    displayOrder: 1,
    schemaVersion: 1,
    deletedAt: null,
    createdAt: now,
    updatedAt: now
  }
  const recordA = {
    id: 'rec_a',
    version: 1,
    fields: { fld_name: 'Ada' },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }
  const recordB = {
    id: 'rec_b',
    version: 1,
    fields: { fld_name: 'Bob' },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }

  function seedTwoTables(): void {
    const workspace = useWorkspaceStore()
    const table1 = workspace.schema!.tables[0]!
    workspace.schema = {
      base: workspace.schema!.base,
      tables: [table1, table2],
      fieldsByTableId: { tbl_1: [field], tbl_2: [field] }
    }
  }

  it('shows a back breadcrumb above the record and pops the navigation stack', async () => {
    seedTwoTables()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    const records = useRecordsStore()
    records.records = [recordA, recordB]
    inspector.openRecord('rec_a')
    expect(
      inspector.navigateToLinkedRecord('tbl_2', 'rec_b', {
        baseId: 'base_1',
        tableId: 'tbl_1',
        tableName: '客户',
        recordId: 'rec_a',
        recordLabel: 'Ada'
      })
    ).toBe(true)
    expect(workspace.activeTableId).toBe('tbl_2')
    expect(inspector.selectedRecordId).toBe('rec_b')
    const wrapper = mountPane()
    await nextTick()
    const back = wrapper.find('.record-back-button')
    expect(back.exists()).toBe(true)
    expect(back.text()).toContain('← 返回 客户 · Ada')
    const context = wrapper.find('.record-context')
    expect(context.exists()).toBe(true)
    expect(back.element.compareDocumentPosition(context.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await back.trigger('click')
    await nextTick()
    expect(inspector.navigationStack).toEqual([])
    expect(workspace.activeTableId).toBe('tbl_1')
    expect(inspector.selectedRecordId).toBe('rec_a')
    expect(wrapper.find('.record-back-button').exists()).toBe(false)
    wrapper.unmount()
  })

  it('clears the navigation stack when switching bases', async () => {
    seedTwoTables()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    inspector.openRecord('rec_a')
    inspector.navigateToLinkedRecord('tbl_2', 'rec_b', {
      baseId: 'base_1',
      tableId: 'tbl_1',
      tableName: '客户',
      recordId: 'rec_a',
      recordLabel: 'Ada'
    })
    await nextTick()
    expect(inspector.navigationStack).toHaveLength(1)
    workspace.activeBaseId = 'base_2'
    await nextTick()
    expect(inspector.navigationStack).toEqual([])
    expect(inspector.pendingNavigation).toBeNull()
    expect(inspector.selectedRecordId).toBeNull()
  })

  it('blocks navigation on a dirty draft and honors cancel or discard', async () => {
    seedTwoTables()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    inspector.openRecord('rec_a')
    const wrapper = mountPane()
    await nextTick()
    inspector.setRecordDirty(true)
    const origin = {
      baseId: 'base_1',
      tableId: 'tbl_1',
      tableName: '客户',
      recordId: 'rec_a',
      recordLabel: 'Ada'
    }
    expect(inspector.navigateToLinkedRecord('tbl_2', 'rec_b', origin)).toBe(false)
    await nextTick()
    expect(inspector.selectedRecordId).toBe('rec_a')
    expect(workspace.activeTableId).toBe('tbl_1')
    expect(wrapper.find('.navigation-confirm-dialog').exists()).toBe(true)
    expect(wrapper.find('.navigation-confirm-dialog').text()).toContain(
      '当前记录有未保存修改，确定放弃修改并跳转至目标记录吗？'
    )
    await wrapper.find('.confirm-cancel').trigger('click')
    await nextTick()
    expect(inspector.pendingNavigation).toBeNull()
    expect(inspector.selectedRecordId).toBe('rec_a')
    expect(wrapper.find('.navigation-confirm-dialog').exists()).toBe(false)

    expect(inspector.navigateToLinkedRecord('tbl_2', 'rec_b', origin)).toBe(false)
    await nextTick()
    await wrapper.find('.confirm-discard').trigger('click')
    await nextTick()
    expect(inspector.pendingNavigation).toBeNull()
    expect(inspector.recordDirty).toBe(false)
    expect(workspace.activeTableId).toBe('tbl_2')
    expect(inspector.selectedRecordId).toBe('rec_b')
    expect(inspector.navigationStack).toHaveLength(1)

    inspector.setRecordDirty(true)
    await wrapper.find('.record-back-button').trigger('click')
    await nextTick()
    expect(inspector.pendingNavigation?.mode).toBe('pop')
    expect(inspector.selectedRecordId).toBe('rec_b')
    await wrapper.find('.confirm-discard').trigger('click')
    await nextTick()
    expect(workspace.activeTableId).toBe('tbl_1')
    expect(inspector.selectedRecordId).toBe('rec_a')
    expect(inspector.navigationStack).toEqual([])
    wrapper.unmount()
  })

  it('builds the origin from RecordDrawer relation navigation events', async () => {
    seedTwoTables()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    const records = useRecordsStore()
    records.records = [recordA, recordB]
    inspector.openRecord('rec_a')
    const wrapper = mountPane()
    await nextTick()
    wrapper.findComponent(RecordDrawer).vm.$emit('navigate-relation', {
      targetTableId: 'tbl_2',
      targetRecordId: 'rec_b'
    })
    await nextTick()
    expect(workspace.activeTableId).toBe('tbl_2')
    expect(inspector.selectedRecordId).toBe('rec_b')
    expect(inspector.navigationStack).toEqual([
      {
        baseId: 'base_1',
        tableId: 'tbl_1',
        tableName: '客户',
        recordId: 'rec_a',
        recordLabel: 'Ada'
      }
    ])
    wrapper.unmount()
  })

  it('loads a cross-page fallback record and saves it through updateRecordFields', async () => {
    const workspace = useWorkspaceStore()
    const records = useRecordsStore()
    const inspector = useInspectorStore()
    const remote = {
      id: 'rec_remote',
      version: 2,
      fields: { fld_name: '远程记录' },
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    }
    records.records = []
    fakeRuntimeApi.getRecord.mockResolvedValue(remote)
    inspector.openRecord('rec_remote')
    const wrapper = mountPane()
    await flushPromises()
    expect(fakeRuntimeApi.getRecord).toHaveBeenCalledWith('base_1', 'tbl_1', 'rec_remote')
    let drawer = wrapper.findComponent(RecordDrawer)
    expect(drawer.props('record')).toMatchObject(remote)

    const updated = {
      ...remote,
      version: 3,
      fields: { fld_name: '已更新' },
      updatedAt: '2026-01-02T00:00:00.000Z'
    }
    fakeRuntimeApi.commitChangeSet.mockResolvedValue({
      records: [updated],
      deletedRecordIds: []
    })
    drawer.vm.$emit('save', { fld_name: '已更新' }, { expectedVersion: 2 })
    await flushPromises()
    expect(fakeRuntimeApi.commitChangeSet).toHaveBeenCalledWith(
      'base_1',
      'tbl_1',
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            kind: 'UPDATE',
            recordId: 'rec_remote',
            expectedVersion: 2,
            fields: { fld_name: '已更新' }
          })
        ]
      })
    )
    drawer = wrapper.findComponent(RecordDrawer)
    expect(drawer.props('record')).toMatchObject({
      id: 'rec_remote',
      version: 3,
      fields: { fld_name: '已更新' }
    })
    const currentRecordObject = drawer.props('record')

    fakeRuntimeApi.getRecord.mockResolvedValue({ ...updated })
    records.lastSyncedAt = '2026-02-01T00:00:00.000Z'
    await flushPromises()
    expect(fakeRuntimeApi.getRecord).toHaveBeenCalledTimes(2)
    expect(wrapper.findComponent(RecordDrawer).props('record')).toBe(currentRecordObject)

    const synced = {
      ...updated,
      version: 4,
      fields: { fld_name: '外部更新' },
      updatedAt: '2026-03-01T00:00:00.000Z'
    }
    fakeRuntimeApi.getRecord.mockResolvedValue(synced)
    records.lastSyncedAt = '2026-03-01T00:00:00.000Z'
    await flushPromises()
    expect(wrapper.findComponent(RecordDrawer).props('record')).toMatchObject(synced)
    expect(workspace.activeTableId).toBe('tbl_1')
    wrapper.unmount()
  })

  it('shows a clear missing-record notice with a back action when the target is deleted', async () => {
    seedTwoTables()
    const workspace = useWorkspaceStore()
    const inspector = useInspectorStore()
    const records = useRecordsStore()
    records.records = []
    fakeRuntimeApi.getRecord.mockRejectedValue(new JimoError('NOT_FOUND', 'Record not found'))
    inspector.openRecord('rec_a')
    inspector.navigateToLinkedRecord('tbl_2', 'rec_gone', {
      baseId: 'base_1',
      tableId: 'tbl_1',
      tableName: '客户',
      recordId: 'rec_a',
      recordLabel: 'Ada'
    })
    await nextTick()
    expect(workspace.activeTableId).toBe('tbl_2')
    const wrapper = mountPane()
    await flushPromises()
    expect(fakeRuntimeApi.getRecord).toHaveBeenCalledWith('base_1', 'tbl_2', 'rec_gone')
    const notice = wrapper.find('.record-missing-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('该记录已删除或不存在，无法打开。')
    expect(wrapper.find('.record-notice-back').text()).toContain('← 返回')
    expect(wrapper.find('.record-back-button').exists()).toBe(true)
    expect(wrapper.findComponent(RecordDrawer).exists()).toBe(true)
    await wrapper.find('.record-notice-back').trigger('click')
    await nextTick()
    expect(workspace.activeTableId).toBe('tbl_1')
    expect(inspector.selectedRecordId).toBe('rec_a')
    expect(inspector.navigationStack).toEqual([])
    wrapper.unmount()
  })
})


describe('RightInspectorPane async fallback save and self-navigation guards', () => {
  function deferred<T>(): {
    promise: Promise<T>
    resolve: (value: T) => void
    reject: (reason?: unknown) => void
  } {
    let resolve!: (value: T) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    })
    return { promise, resolve, reject }
  }

  const remoteRecord = (
    id: string,
    version: number,
    label: string
  ): {
    id: string
    version: number
    fields: Record<string, unknown>
    createdAt: string
    updatedAt: string
    deletedAt: null
  } => ({
    id,
    version,
    fields: { fld_name: label },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  })

  it('ignores a completed fallback save after navigating to another record in the same table', async () => {
    const records = useRecordsStore()
    const inspector = useInspectorStore()
    records.records = []
    const remoteA = remoteRecord('rec_a', 2, 'Remote A')
    const remoteB = remoteRecord('rec_b', 1, 'Remote B')
    fakeRuntimeApi.getRecord.mockImplementation(
      async (_baseId: string, _tableId: string, recordId: string) =>
        recordId === 'rec_a' ? remoteA : remoteB
    )
    inspector.openRecord('rec_a')
    const wrapper = mountPane()
    await flushPromises()
    expect(wrapper.findComponent(RecordDrawer).props('record')).toMatchObject({ id: 'rec_a' })

    const commit = deferred<{ records: Array<typeof remoteA>; deletedRecordIds: string[] }>()
    fakeRuntimeApi.commitChangeSet.mockReturnValueOnce(commit.promise)
    wrapper
      .findComponent(RecordDrawer)
      .vm.$emit('save', { fld_name: 'Saved A' }, { expectedVersion: 2 })
    await flushPromises()
    expect(fakeRuntimeApi.commitChangeSet).toHaveBeenCalledTimes(1)

    inspector.openRecord('rec_b')
    await flushPromises()
    expect(fakeRuntimeApi.getRecord).toHaveBeenLastCalledWith('base_1', 'tbl_1', 'rec_b')
    expect(wrapper.findComponent(RecordDrawer).props('record')).toMatchObject({
      id: 'rec_b',
      fields: { fld_name: 'Remote B' }
    })

    commit.resolve({
      records: [
        {
          ...remoteA,
          version: 3,
          fields: { fld_name: 'Saved A' },
          updatedAt: '2026-01-03T00:00:00.000Z'
        }
      ],
      deletedRecordIds: []
    })
    await flushPromises()
    expect(inspector.selectedRecordId).toBe('rec_b')
    expect(wrapper.findComponent(RecordDrawer).props('record')).toMatchObject({
      id: 'rec_b',
      version: 1,
      fields: { fld_name: 'Remote B' }
    })
    wrapper.unmount()
  })

  it('invalidates an older fallback fetch when a fallback save completes', async () => {
    const records = useRecordsStore()
    const inspector = useInspectorStore()
    records.records = []
    const remoteA = remoteRecord('rec_a', 2, 'Remote A')
    fakeRuntimeApi.getRecord.mockResolvedValueOnce(remoteA)
    inspector.openRecord('rec_a')
    const wrapper = mountPane()
    await flushPromises()
    const drawer = wrapper.findComponent(RecordDrawer)
    expect(drawer.props('record')).toMatchObject({ id: 'rec_a', version: 2 })

    const staleFetch = deferred<ReturnType<typeof remoteRecord>>()
    fakeRuntimeApi.getRecord.mockReturnValueOnce(staleFetch.promise)
    const commit = deferred<{ records: Array<ReturnType<typeof remoteRecord>>; deletedRecordIds: string[] }>()
    fakeRuntimeApi.commitChangeSet.mockReturnValueOnce(commit.promise)
    drawer.vm.$emit('save', { fld_name: 'Saved A' }, { expectedVersion: 2 })
    await flushPromises()

    records.lastSyncedAt = '2026-02-01T00:00:00.000Z'
    await flushPromises()
    expect(fakeRuntimeApi.getRecord).toHaveBeenCalledTimes(2)

    const saved = remoteRecord('rec_a', 3, 'Saved A')
    saved.updatedAt = '2026-02-02T00:00:00.000Z'
    commit.resolve({ records: [saved], deletedRecordIds: [] })
    await flushPromises()
    expect(wrapper.findComponent(RecordDrawer).props('record')).toMatchObject({
      id: 'rec_a',
      version: 3,
      fields: { fld_name: 'Saved A' }
    })

    staleFetch.resolve(remoteA)
    await flushPromises()
    expect(wrapper.findComponent(RecordDrawer).props('record')).toMatchObject({
      id: 'rec_a',
      version: 3,
      fields: { fld_name: 'Saved A' }
    })
    wrapper.unmount()
  })

  it('preserves a dirty draft when navigating to the same record and still guards the next jump', async () => {
    const records = useRecordsStore()
    const inspector = useInspectorStore()
    const recordA = remoteRecord('rec_a', 1, 'Ada')
    const recordB = remoteRecord('rec_b', 1, 'Bob')
    records.records = [recordA, recordB]
    inspector.openRecord('rec_a')
    const wrapper = mountPane()
    await nextTick()
    wrapper.findComponent(RecordDrawer).vm.$emit('dirty-change', true)
    await nextTick()
    expect(inspector.recordDirty).toBe(true)

    const origin = {
      baseId: 'base_1',
      tableId: 'tbl_1',
      tableName: '客户',
      recordId: 'rec_a',
      recordLabel: 'Ada'
    }
    expect(inspector.navigateToLinkedRecord('tbl_1', 'rec_a', origin)).toBe(true)
    await nextTick()
    expect(inspector.pendingNavigation).toBeNull()
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.selectedRecordId).toBe('rec_a')
    expect(inspector.navigationStack).toHaveLength(0)
    expect(wrapper.find('.navigation-confirm-dialog').exists()).toBe(false)

    // The next navigation to a different record must still ask before discarding the draft.
    expect(inspector.navigateToLinkedRecord('tbl_1', 'rec_b', origin)).toBe(false)
    await nextTick()
    expect(wrapper.find('.navigation-confirm-dialog').exists()).toBe(true)
    expect(inspector.pendingNavigation).toMatchObject({
      mode: 'push',
      targetTableId: 'tbl_1',
      targetRecordId: 'rec_b'
    })
    await wrapper.find('.confirm-cancel').trigger('click')
    await nextTick()
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.selectedRecordId).toBe('rec_a')
    wrapper.unmount()
  })

  it('passes the same-base record-change generation through to RecordDrawer', async () => {
    const records = useRecordsStore()
    const inspector = useInspectorStore()
    records.records = [remoteRecord('rec_a', 1, 'Ada')]
    inspector.openRecord('rec_a')
    const wrapper = mountPane()
    await nextTick()
    const initial = records.recordChangeGeneration
    expect(wrapper.findComponent(RecordDrawer).props('backlinkRefreshToken')).toBe(initial)
    records.bumpRecordChangeGeneration()
    await nextTick()
    expect(wrapper.findComponent(RecordDrawer).props('backlinkRefreshToken')).toBe(initial + 1)
    wrapper.unmount()
  })
})


describe('RightInspectorPane same-record self-link restoration', () => {
  const recordA = {
    id: 'rec_a',
    version: 1,
    fields: { fld_name: 'Ada' },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }
  const origin = {
    baseId: 'base_1',
    tableId: 'tbl_1',
    tableName: '客户',
    recordId: 'rec_a',
    recordLabel: 'Ada'
  }

  it('reveals and persists the record tab when a self-link arrives while hidden', () => {
    const inspector = useInspectorStore()
    const records = useRecordsStore()
    records.records = [recordA]
    inspector.openRecord('rec_a')
    inspector.setRecordDirty(true)
    inspector.hide()
    expect(inspector.visible).toBe(false)
    expect(localStorage.getItem('jimo.inspector.visible')).toBe('false')

    expect(inspector.navigateToLinkedRecord('tbl_1', 'rec_a', origin)).toBe(true)
    expect(inspector.visible).toBe(true)
    expect(localStorage.getItem('jimo.inspector.visible')).toBe('true')
    expect(inspector.activeTab).toBe('record')
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.selectedRecordId).toBe('rec_a')
    expect(inspector.navigationStack).toEqual([])
    expect(inspector.pendingNavigation).toBeNull()
  })

  it('switches back to the record tab on self-link from schema while keeping dirty state', () => {
    const inspector = useInspectorStore()
    const records = useRecordsStore()
    records.records = [recordA]
    inspector.openRecord('rec_a')
    inspector.setTab('schema')
    expect(inspector.activeTab).toBe('schema')
    inspector.setRecordDirty(true)

    expect(inspector.navigateToLinkedRecord('tbl_1', 'rec_a', origin)).toBe(true)
    expect(inspector.activeTab).toBe('record')
    expect(inspector.visible).toBe(true)
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.selectedRecordId).toBe('rec_a')
    expect(inspector.navigationStack).toEqual([])
  })

  it('restores the record tab for defensive same-record push and pop confirmations', () => {
    const inspector = useInspectorStore()
    const records = useRecordsStore()
    records.records = [recordA]
    inspector.openRecord('rec_a')
    inspector.setTab('schema')
    inspector.setRecordDirty(true)
    inspector.pendingNavigation = {
      mode: 'push',
      targetTableId: 'tbl_1',
      targetRecordId: 'rec_a',
      origin: null
    }
    inspector.confirmPendingNavigation()
    expect(inspector.activeTab).toBe('record')
    expect(inspector.visible).toBe(true)
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.selectedRecordId).toBe('rec_a')

    inspector.setTab('schema')
    inspector.setRecordDirty(true)
    inspector.navigationStack = [origin]
    inspector.pendingNavigation = {
      mode: 'pop',
      targetTableId: 'tbl_1',
      targetRecordId: 'rec_a',
      origin: null
    }
    inspector.confirmPendingNavigation()
    expect(inspector.activeTab).toBe('record')
    expect(inspector.visible).toBe(true)
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.navigationStack).toEqual([])
  })
})


describe('RightInspectorPane delayed fallback save monotonicity', () => {
  function deferred<T>(): {
    promise: Promise<T>
    resolve: (value: T) => void
    reject: (reason?: unknown) => void
  } {
    let resolve!: (value: T) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    })
    return { promise, resolve, reject }
  }

  const remoteRecord = (version: number, label: string, updatedAt = now) => ({
    id: 'rec_a',
    version,
    fields: { fld_name: label },
    createdAt: now,
    updatedAt,
    deletedAt: null
  })

  it('keeps a newer live-sync fallback snapshot when an older save response arrives late', async () => {
    const records = useRecordsStore()
    const inspector = useInspectorStore()
    records.records = []
    fakeRuntimeApi.getRecord.mockResolvedValueOnce(remoteRecord(2, 'Before save'))
    inspector.openRecord('rec_a')
    const wrapper = mountPane()
    await flushPromises()
    expect(wrapper.findComponent(RecordDrawer).props('record')).toMatchObject({
      id: 'rec_a',
      version: 2,
      fields: { fld_name: 'Before save' }
    })

    const commit = deferred<{
      records: Array<ReturnType<typeof remoteRecord>>
      deletedRecordIds: string[]
    }>()
    fakeRuntimeApi.commitChangeSet.mockReturnValueOnce(commit.promise)
    wrapper
      .findComponent(RecordDrawer)
      .vm.$emit('save', { fld_name: 'Saved version 3' }, { expectedVersion: 2 })
    await flushPromises()
    expect(fakeRuntimeApi.commitChangeSet).toHaveBeenCalledTimes(1)

    const newerSnapshot = remoteRecord(4, 'External version 4', '2026-01-05T00:00:00.000Z')
    fakeRuntimeApi.getRecord.mockResolvedValueOnce(newerSnapshot)
    records.lastSyncedAt = '2026-01-05T00:00:01.000Z'
    await flushPromises()
    expect(fakeRuntimeApi.getRecord).toHaveBeenCalledTimes(2)
    expect(wrapper.findComponent(RecordDrawer).props('record')).toMatchObject({
      id: 'rec_a',
      version: 4,
      fields: { fld_name: 'External version 4' }
    })

    commit.resolve({
      records: [remoteRecord(3, 'Saved version 3', '2026-01-04T00:00:00.000Z')],
      deletedRecordIds: []
    })
    await flushPromises()
    expect(wrapper.findComponent(RecordDrawer).props('record')).toMatchObject({
      id: 'rec_a',
      version: 4,
      fields: { fld_name: 'External version 4' }
    })
    wrapper.unmount()
  })
})

describe('RightInspectorPane dirty create guard', () => {
  it('prompts before discarding a dirty draft for a prefilled create and preserves it on cancel', async () => {
    const inspector = useInspectorStore()
    inspector.openRecord('rec_a')
    const wrapper = mountPane()
    await nextTick()
    inspector.setRecordDirty(true)
    await nextTick()

    expect(inspector.startCreateRecord({ fld_name: '来自看板列' })).toBe(false)
    await nextTick()
    expect(inspector.creatingRecord).toBe(false)
    expect(inspector.selectedRecordId).toBe('rec_a')
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.initialFields).toBeNull()
    expect(inspector.pendingNavigation).toMatchObject({
      mode: 'create',
      initialFields: { fld_name: '来自看板列' }
    })
    const dialog = wrapper.find('.navigation-confirm-dialog')
    expect(dialog.exists()).toBe(true)
    expect(dialog.text()).toContain('放弃修改并新建记录')
    expect(dialog.find('.confirm-discard').text()).toBe('放弃并新建')

    await wrapper.find('.confirm-cancel').trigger('click')
    await nextTick()
    expect(inspector.pendingNavigation).toBeNull()
    expect(inspector.creatingRecord).toBe(false)
    expect(inspector.selectedRecordId).toBe('rec_a')
    expect(inspector.recordDirty).toBe(true)
    expect(wrapper.find('.navigation-confirm-dialog').exists()).toBe(false)

    expect(inspector.startCreateRecord({ fld_name: '来自看板列' })).toBe(false)
    await nextTick()
    await wrapper.find('.confirm-discard').trigger('click')
    await nextTick()
    expect(inspector.pendingNavigation).toBeNull()
    expect(inspector.creatingRecord).toBe(true)
    expect(inspector.selectedRecordId).toBeNull()
    expect(inspector.recordDirty).toBe(false)
    expect(inspector.initialFields).toEqual({ fld_name: '来自看板列' })
    const drawer = wrapper.findComponent(RecordDrawer)
    expect(drawer.props('creating')).toBe(true)
    expect(drawer.props('initialFields')).toEqual({ fld_name: '来自看板列' })
    wrapper.unmount()

    inspector.clearRecord()
    expect(inspector.startCreateRecord({ fld_name: '直接新建' })).toBe(true)
    expect(inspector.creatingRecord).toBe(true)
    expect(inspector.initialFields).toEqual({ fld_name: '直接新建' })
  })

  it('confirms a dirty create trigger without initial fields with an empty prefill', async () => {
    const inspector = useInspectorStore()
    inspector.openRecord('rec_a')
    inspector.setRecordDirty(true)
    expect(inspector.startCreateRecord()).toBe(false)
    expect(inspector.pendingNavigation).toMatchObject({ mode: 'create' })
    expect(inspector.pendingNavigation).not.toHaveProperty('initialFields')
    inspector.confirmPendingNavigation()
    expect(inspector.creatingRecord).toBe(true)
    expect(inspector.initialFields).toBeNull()
    expect(inspector.recordDirty).toBe(false)
  })
})

describe('RightInspectorPane save feedback', () => {
  const recordA: DataRecord = {
    id: 'rec_a',
    version: 1,
    fields: { fld_name: 'Ada' },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }
  const recordB: DataRecord = {
    ...recordA,
    id: 'rec_b',
    fields: { fld_name: 'Bob' }
  }

  function seedRecord(record: DataRecord) {
    const records = useRecordsStore()
    const inspector = useInspectorStore()
    records.records = [record]
    inspector.openRecord(record.id)
    return { records, inspector }
  }

  it('shows 未保存 for dirty existing records and clears it after save', async () => {
    const { records, inspector } = seedRecord(recordA)
    const wrapper = mountPane()
    await nextTick()
    expect(wrapper.find('.record-dirty-pill').exists()).toBe(false)

    inspector.setRecordDirty(true)
    await nextTick()
    const pill = wrapper.find('.record-dirty-pill')
    expect(pill.exists()).toBe(true)
    expect(pill.text()).toContain('未保存')
    expect(pill.find('.record-dirty-dot').exists()).toBe(true)

    fakeRuntimeApi.commitChangeSet.mockResolvedValue({
      records: [{ ...recordA, version: 2, fields: { fld_name: 'Saved' } }],
      deletedRecordIds: []
    })
    const drawer = wrapper.findComponent(RecordDrawer)
    drawer.vm.$emit('save', { fld_name: 'Saved' }, { expectedVersion: 1 })
    await flushPromises()
    expect(records.transientNotice).toBe('记录已保存')
    drawer.vm.$emit('dirty-change', false)
    await nextTick()
    expect(wrapper.find('.record-dirty-pill').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows in-place saved feedback, auto-clears, and clears on edit or record switch', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { records, inspector } = seedRecord(recordA)
      const wrapper = mountPane()
      await nextTick()
      fakeRuntimeApi.commitChangeSet.mockResolvedValue({
        records: [{ ...recordA, version: 2, fields: { fld_name: 'Saved 1' } }],
        deletedRecordIds: []
      })
      const drawer = wrapper.findComponent(RecordDrawer)
      drawer.vm.$emit('save', { fld_name: 'Saved 1' }, { expectedVersion: 1 })
      await flushPromises()
      expect(records.transientNotice).toBe('记录已保存')
      expect(wrapper.find('.record-saved-feedback').text()).toBe('✓ 已保存')

      vi.advanceTimersByTime(1799)
      await nextTick()
      expect(wrapper.find('.record-saved-feedback').exists()).toBe(true)
      vi.advanceTimersByTime(1)
      await nextTick()
      expect(wrapper.find('.record-saved-feedback').exists()).toBe(false)

      fakeRuntimeApi.commitChangeSet.mockResolvedValue({
        records: [{ ...recordA, version: 3, fields: { fld_name: 'Saved 2' } }],
        deletedRecordIds: []
      })
      drawer.vm.$emit('save', { fld_name: 'Saved 2' }, { expectedVersion: 2 })
      await flushPromises()
      expect(wrapper.find('.record-saved-feedback').exists()).toBe(true)
      drawer.vm.$emit('dirty-change', true)
      await nextTick()
      expect(wrapper.find('.record-saved-feedback').exists()).toBe(false)
      drawer.vm.$emit('dirty-change', false)
      await nextTick()

      fakeRuntimeApi.commitChangeSet.mockResolvedValue({
        records: [{ ...recordA, version: 4, fields: { fld_name: 'Saved 3' } }],
        deletedRecordIds: []
      })
      drawer.vm.$emit('save', { fld_name: 'Saved 3' }, { expectedVersion: 3 })
      await flushPromises()
      expect(wrapper.find('.record-saved-feedback').exists()).toBe(true)
      records.records = [recordA, recordB]
      inspector.openRecord('rec_b')
      await nextTick()
      expect(wrapper.find('.record-saved-feedback').exists()).toBe(false)
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows create success feedback and never flashes success on create/update failure', async () => {
    const records = useRecordsStore()
    const inspector = useInspectorStore()
    inspector.startCreateRecord()
    const wrapper = mountPane()
    await nextTick()
    fakeRuntimeApi.commitChangeSet.mockResolvedValue({
      records: [
        {
          ...recordA,
          id: 'rec_new',
          version: 1,
          fields: { fld_name: 'New' }
        }
      ],
      deletedRecordIds: []
    })
    wrapper.findComponent(RecordDrawer).vm.$emit('save', { fld_name: 'New' })
    await flushPromises()
    expect(records.transientNotice).toBe('记录已创建')
    expect(wrapper.find('.record-saved-feedback').text()).toBe('✓ 已创建')
    expect(inspector.selectedRecordId).toBe('rec_new')

    records.clearNotice()
    inspector.startCreateRecord()
    await nextTick()
    const createSpy = vi.spyOn(records, 'createRecord').mockResolvedValue(null)
    wrapper
      .findComponent(RecordDrawer)
      .vm.$emit('save', { fld_name: 'Bad create' })
    await flushPromises()
    expect(wrapper.find('.record-saved-feedback').exists()).toBe(false)
    expect(records.transientNotice).toBeNull()
    createSpy.mockRestore()
    wrapper.unmount()

    const updateSeed = seedRecord(recordA)
    const updateWrapper = mountPane()
    await nextTick()
    const updateSpy = vi
      .spyOn(updateSeed.records, 'updateRecordFields')
      .mockResolvedValue(false)
    updateWrapper
      .findComponent(RecordDrawer)
      .vm.$emit('save', { fld_name: 'Bad update' }, { expectedVersion: 1 })
    await flushPromises()
    expect(updateWrapper.find('.record-saved-feedback').exists()).toBe(false)
    expect(updateSeed.records.transientNotice).toBeNull()
    updateSpy.mockRestore()
    updateWrapper.unmount()
  })
})
