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
    saving: { type: Boolean, default: false }
  },
  template: '<div class="record-drawer-stub"><slot /></div>'
})

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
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
