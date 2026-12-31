// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import type {
  AttachmentItemMetadata,
  BaseSchemaSnapshot,
  CatalogBase,
  CatalogField,
  CatalogTable,
  NamedView
} from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'

const { fakeApi } = vi.hoisted(() => ({
  fakeApi: {
    getRuntimeStatus: vi.fn(),
    listBases: vi.fn(),
    getBaseSchema: vi.fn(),
    queryRecords: vi.fn(),
    listViews: vi.fn(),
    saveView: vi.fn(),
    deleteView: vi.fn(),
    updateField: vi.fn(),
    commitChangeSet: vi.fn()
  }
}))

vi.mock('../api/runtime-transport', () => ({ runtimeApi: fakeApi }))

vi.mock('../components/DataGrid.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'DataGrid',
      props: {
        fields: { type: Array, default: () => [] },
        frozenColumns: { type: Number, default: 0 }
      },
      emits: [
        'reorder-field',
        'range-select',
        'undo',
        'toggle-freeze-first-column',
        'quick-add-record',
        'grid-error',
        'grid-notice',
        'update-cell'
      ],
      setup: () => () => h('div', { class: 'data-grid-stub' })
    })
  }
})

vi.mock('../components/WorkspaceToolbar.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'WorkspaceToolbar',
      props: {
        fields: { type: Array, default: () => [] },
        viewType: { type: String, default: 'grid' },
        kanbanConfig: { type: Object, default: null },
        calendarConfig: { type: Object, default: null },
        galleryConfig: { type: Object, default: null }
      },
      emits: [
        'reorder-field',
        'update:viewType',
        'set-kanban-group-field',
        'toggle-kanban-card-field',
        'set-kanban-hide-empty-columns',
        'set-calendar-date-field',
        'set-calendar-color-field',
        'set-calendar-week-starts-on',
        'set-gallery-cover-field',
        'set-gallery-cover-fit',
        'set-gallery-card-size',
        'set-gallery-card-fields'
      ],
      setup: () => () => h('div', { class: 'workspace-toolbar-stub' })
    })
  }
})

vi.mock('../components/KanbanBoard.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'KanbanBoard',
      props: {
        fields: { type: Array, default: () => [] },
        records: { type: Array, default: () => [] },
        groupBuckets: { type: Array, default: () => [] },
        totalCount: { type: Number, default: 0 },
        offset: { type: Number, default: 0 },
        limit: { type: Number, default: 100 },
        groupFieldId: { type: String, default: null },
        cardFieldIds: { type: Array, default: () => [] },
        hideEmptyColumns: { type: Boolean, default: false },
        saving: { type: Boolean, default: false },
        loading: { type: Boolean, default: false },
        contextKey: { type: String, default: null }
      },
      emits: [
        'move-card',
        'quick-create-card',
        'add-record-in-column',
        'open-record',
        'open-linked-record',
        'duplicate-record',
        'delete-record',
        'add-select-field'
      ],
      setup: () => () => h('div', { class: 'kanban-board-stub' })
    })
  }
})

vi.mock('../components/CalendarView.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'CalendarView',
      props: {
        fields: { type: Array, default: () => [] },
        records: { type: Array, default: () => [] },
        totalCount: { type: Number, default: 0 },
        dateFieldId: { type: String, default: null },
        colorFieldId: { type: String, default: null },
        weekStartsOn: { type: Number, default: 1 },
        year: { type: Number, default: 2026 },
        month: { type: Number, default: 0 },
        contextKey: { type: String, default: null },
        saving: { type: Boolean, default: false },
        loading: { type: Boolean, default: false },
        calendarWindowTruncated: { type: Boolean, default: false },
        calendarWindowBlockedReason: { type: String, default: null }
      },
      emits: [
        'move-event',
        'add-record-on-date',
        'open-record',
        'add-date-field',
        'prev-month',
        'next-month',
        'today',
        'switch-to-grid'
      ],
      setup: () => () => h('div', { class: 'calendar-view-stub' })
    })
  }
})

vi.mock('../components/GalleryView.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'GalleryView',
      props: {
        fields: { type: Array, default: () => [] },
        records: { type: Array, default: () => [] },
        totalCount: { type: Number, default: 0 },
        galleryConfig: { type: Object, default: null },
        contextKey: { type: String, default: null },
        saving: { type: Boolean, default: false },
        loading: { type: Boolean, default: false },
        hasActiveFilter: { type: Boolean, default: false },
        selectedRecordId: { type: String, default: null }
      },
      emits: [
        'open-record',
        'open-linked-record',
        'duplicate-record',
        'delete-record',
        'create-record'
      ],
      setup: () => () => h('div', { class: 'gallery-view-stub' })
    })
  }
})

vi.mock('../components/WorkspaceHeader.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'WorkspaceHeader',
      setup: () => () => h('div')
    })
  }
})

vi.mock('../components/SelectionBar.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'SelectionBar',
      props: {
        count: { type: Number, default: 0 },
        deleting: { type: Boolean, default: false },
        busy: { type: Boolean, default: false },
        duplicateDisabledReason: { type: String, default: null }
      },
      emits: ['delete', 'clear', 'batch-edit', 'duplicate', 'export-selected'],
      setup: () => () => h('div', { class: 'selection-bar-stub' })
    })
  }
})

vi.mock('../components/BatchEditModal.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'BatchEditModal',
      props: {
        visible: { type: Boolean, default: false },
        fields: { type: Array, default: () => [] },
        selectedCount: { type: Number, default: 0 },
        saving: { type: Boolean, default: false },
        error: { type: String, default: null }
      },
      emits: ['update:visible', 'submit'],
      setup: (props) => () =>
        props.visible ? h('div', { class: 'batch-edit-stub' }) : null
    })
  }
})

vi.mock('../components/StatusBar.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'StatusBar',
      props: { calendarMode: { type: Boolean, default: false } },
      setup: () => () => h('div', { class: 'status-bar-stub' })
    })
  }
})

vi.mock('../components/TableTransferDrawer.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'TableTransferDrawer',
      props: {
        visible: { type: Boolean, default: false },
        initialTab: { type: String, default: undefined },
        initialExportScope: { type: String, default: undefined }
      },
      emits: ['update:visible'],
      setup: (props) => () => (props.visible ? h('div', { class: 'transfer-stub' }) : null)
    })
  }
})

import RecordsWorkspaceView from './RecordsWorkspaceView.vue'
import ImageLightboxModal from '../components/ImageLightboxModal.vue'
import { useInspectorStore } from '../stores/inspector-store'
import { useImagePreviewStore } from '../stores/image-preview-store'
import { useRecordsStore } from '../stores/records-store'
import { useWorkspaceStore } from '../stores/workspace-store'

const now = '2026-01-01T00:00:00.000Z'
const base: CatalogBase = {
  baseId: 'base_1',
  displayName: '产品',
  schemaVersion: 1,
  createdAt: now,
  updatedAt: now
}
const table: CatalogTable = {
  tableId: 'tbl_1',
  baseId: base.baseId,
  displayName: '任务',
  displayOrder: 0,
  schemaVersion: 1,
  deletedAt: null,
  createdAt: now,
  updatedAt: now
}
const titleField: CatalogField = {
  fieldId: 'fld_title',
  tableId: table.tableId,
  baseId: base.baseId,
  displayName: '标题',
  fieldType: 'short_text',
  ordinal: 0,
  unique: false,
  definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null },
  createdAt: now,
  updatedAt: now
}
const statusField: CatalogField = {
  ...titleField,
  fieldId: 'fld_status',
  displayName: '状态',
  fieldType: 'single_select',
  ordinal: 1,
  definition: {
    type: 'single_select',
    config: { options: [{ key: 'todo', label: '待处理', color: 'blue' }] },
    nullable: true,
    defaultValue: 'todo'
  }
}
const schema: BaseSchemaSnapshot = {
  base,
  tables: [table],
  fieldsByTableId: { [table.tableId]: [titleField, statusField] }
}
const record: DataRecord = {
  id: 'rec_1',
  version: 1,
  fields: { fld_title: 'A', fld_status: 'todo' },
  createdAt: now,
  updatedAt: now,
  deletedAt: null
}
const customView: NamedView = {
  viewId: 'view_status_first',
  baseId: base.baseId,
  tableId: table.tableId,
  displayName: '状态在前',
  displayOrder: 0,
  isDefault: false,
  config: {
    filter: { kind: 'matchAll' },
    sorts: [],
    hiddenFieldIds: [],
    columnWidths: {},
    fieldOrder: [statusField.fieldId, titleField.fieldId]
  },
  createdAt: now,
  updatedAt: now
}

const globalOptions = {
  components: {
    'a-button': defineComponent({
      name: 'AButton',
      setup: (_props, { slots }) => () => h('button', slots.default?.())
    }),
    'a-input': defineComponent({
      name: 'AInput',
      props: { modelValue: { type: String, default: '' } },
      emits: ['update:modelValue'],
      setup: () => () => h('input')
    }),
    'a-modal': defineComponent({
      name: 'AModal',
      props: { visible: { type: Boolean, default: false } },
      emits: ['update:visible', 'ok'],
      setup: (_props, { slots }) => () => h('div', slots.default?.())
    })
  }
}

function fieldIds(fields: unknown): string[] {
  return (fields as CatalogField[]).map((field) => field.fieldId)
}

async function mountWorkspace(
  views: NamedView[],
  mountOptions: { attachTo?: HTMLElement } = {}
): Promise<{
  records: ReturnType<typeof useRecordsStore>
  wrapper: VueWrapper
}> {
  fakeApi.listViews.mockResolvedValue(views)
  const workspace = useWorkspaceStore()
  await workspace.loadBases()
  const records = useRecordsStore()
  const wrapper = mount(RecordsWorkspaceView, {
    global: globalOptions,
    ...mountOptions
  })
  await flushPromises()
  return { records, wrapper }
}

beforeEach(() => {
  localStorage.clear()
  window.sessionStorage.clear()
  setActivePinia(createPinia())
  for (const mock of Object.values(fakeApi)) {
    mock.mockReset()
  }
  fakeApi.listBases.mockResolvedValue([base])
  fakeApi.getBaseSchema.mockResolvedValue(JSON.parse(JSON.stringify(schema)))
  fakeApi.queryRecords.mockResolvedValue({
    records: [record],
    totalCount: 1,
    limit: 100,
    offset: 0,
    hasMore: false,
    groupBuckets: []
  })
  fakeApi.listViews.mockResolvedValue([])
  fakeApi.updateField.mockResolvedValue(undefined)
})

describe('RecordsWorkspaceView column order routing', () => {
  it('routes a reorder inside a named view to the view-owned fieldOrder', async () => {
    const { records, wrapper } = await mountWorkspace([customView])
    await records.applyView(customView.viewId)
    await flushPromises()

    const grid = wrapper.findComponent({ name: 'DataGrid' })
    const toolbar = wrapper.findComponent({ name: 'WorkspaceToolbar' })
    expect(fieldIds(grid.props('fields'))).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])
    expect(fieldIds(toolbar.props('fields'))).toEqual([
      statusField.fieldId,
      titleField.fieldId
    ])

    grid.vm.$emit('reorder-field', { fieldId: titleField.fieldId, targetOrdinal: 0 })
    await flushPromises()

    // Dragging back to catalog order stores the implicit order, not an explicit copy of it, so a
    // later table `ordinal` change still moves this view. It stays dirty vs the saved [status, title].
    expect(records.fieldOrder).toEqual([])
    expect(records.isActiveViewDirty).toBe(true)
    expect(fieldIds(grid.props('fields'))).toEqual([
      titleField.fieldId,
      statusField.fieldId
    ])
    expect(fieldIds(toolbar.props('fields'))).toEqual([
      titleField.fieldId,
      statusField.fieldId
    ])
    expect(fakeApi.updateField).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('routes a reorder on the default table view to the table ordinals', async () => {
    const { records, wrapper } = await mountWorkspace([])
    expect(records.activeViewId).toBeNull()

    const grid = wrapper.findComponent({ name: 'DataGrid' })
    grid.vm.$emit('reorder-field', { fieldId: statusField.fieldId, targetOrdinal: 0 })
    await flushPromises()

    expect(fakeApi.updateField).toHaveBeenCalledWith({
      baseId: base.baseId,
      tableId: table.tableId,
      fieldId: statusField.fieldId,
      ordinal: 0
    })
    expect(records.fieldOrder).toEqual([])
    wrapper.unmount()
  })
})

describe('RecordsWorkspaceView lightbox undo guard', () => {
  it('blocks Ctrl/Cmd+Z while the global image lightbox or modal dialog is open and resumes after close', async () => {
    const originalCreateObjectUrl = URL.createObjectURL
    const originalRevokeObjectUrl = URL.revokeObjectURL
    URL.createObjectURL = vi.fn(
      () => 'blob:workspace-lightbox'
    ) as unknown as typeof URL.createObjectURL
    URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL
    const { records, wrapper } = await mountWorkspace([])
    const undoSpy = vi.spyOn(records, 'undoLastEdit').mockResolvedValue(true)
    const preview = useImagePreviewStore()
    const imageMetadata: AttachmentItemMetadata = {
      attachmentId: 'att_lightbox',
      fileName: 'cover.png',
      mimeType: 'image/png',
      sizeBytes: 1024,
      sha256: 'sha',
      createdAt: now
    }
    const lightbox = mount(ImageLightboxModal, {
      attachTo: document.body,
      props: {
        readAttachmentBytes: async (attachmentId: string) => ({
          metadata: { ...imageMetadata, attachmentId },
          bytesBase64: btoa('img-bytes')
        })
      }
    })
    try {
      await seedUndoEntry(records)
      preview.open([imageMetadata], 0, { title: '记录' })
      await flushPromises()
      await nextTick()
      const dialog = document.body.querySelector<HTMLElement>('.image-lightbox')
      expect(dialog).not.toBeNull()
      const closeButton = dialog?.querySelector<HTMLButtonElement>(
        'button[aria-label="关闭图片预览"]'
      )
      if (!dialog || !closeButton) {
        throw new Error('lightbox dialog not rendered')
      }
      closeButton.focus()
      expect(document.activeElement).toBe(closeButton)

      const ctrlFromToolbar = dispatchUndoKeydown(closeButton)
      await flushPromises()
      expect(undoSpy).not.toHaveBeenCalled()
      expect(ctrlFromToolbar.defaultPrevented).toBe(false)

      const metaFromDialog = dispatchUndoKeydown(dialog, {
        ctrlKey: false,
        metaKey: true
      })
      await flushPromises()
      expect(undoSpy).not.toHaveBeenCalled()
      expect(metaFromDialog.defaultPrevented).toBe(false)

      // Any visible modal-role dialog blocks workspace undo as well.
      const manualDialog = document.createElement('div')
      manualDialog.setAttribute('role', 'dialog')
      manualDialog.setAttribute('aria-modal', 'true')
      document.body.appendChild(manualDialog)
      const manualEvent = dispatchUndoKeydown(manualDialog)
      await flushPromises()
      expect(undoSpy).not.toHaveBeenCalled()
      expect(manualEvent.defaultPrevented).toBe(false)
      manualDialog.remove()

      closeButton.click()
      await flushPromises()
      await nextTick()
      expect(preview.visible).toBe(false)
      expect(document.querySelector('.image-lightbox')).toBeNull()

      const afterCloseCtrl = dispatchUndoKeydown(document.body)
      await flushPromises()
      expect(undoSpy).toHaveBeenCalledTimes(1)
      expect(afterCloseCtrl.defaultPrevented).toBe(true)

      const afterCloseMeta = dispatchUndoKeydown(document.body, {
        ctrlKey: false,
        metaKey: true
      })
      await flushPromises()
      expect(undoSpy).toHaveBeenCalledTimes(2)
      expect(afterCloseMeta.defaultPrevented).toBe(true)
    } finally {
      lightbox.unmount()
      preview.close()
      undoSpy.mockRestore()
      wrapper.unmount()
      URL.createObjectURL = originalCreateObjectUrl
      URL.revokeObjectURL = originalRevokeObjectUrl
    }
  })
})

describe('RecordsWorkspaceView batch action wiring', () => {
  it('opens BatchEditModal from SelectionBar and applies batch edits', async () => {
    const { records, wrapper } = await mountWorkspace([])
    records.toggleRecordSelection('rec_1')
    await flushPromises()
    const selectionBar = wrapper.findComponent({ name: 'SelectionBar' })
    expect(selectionBar.exists()).toBe(true)

    selectionBar.vm.$emit('batch-edit')
    await flushPromises()
    const modal = wrapper.findComponent({ name: 'BatchEditModal' })
    expect(modal.props('visible')).toBe(true)
    expect(modal.props('selectedCount')).toBe(1)

    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [{ ...record, version: 2, fields: { ...record.fields, fld_title: '批量' } }],
      deletedRecordIds: []
    })
    modal.vm.$emit('submit', {
      fieldId: titleField.fieldId,
      patch: { mode: 'set', value: '批量' }
    })
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            kind: 'UPDATE',
            recordId: 'rec_1',
            fields: { fld_title: '批量' }
          })
        ],
        provenance: 'ui'
      })
    )
    expect(wrapper.findComponent({ name: 'BatchEditModal' }).props('visible')).toBe(false)
    wrapper.unmount()
  })

  it('duplicates selected records and opens export-selected scope in the transfer drawer', async () => {
    const { records, wrapper } = await mountWorkspace([])
    records.toggleRecordSelection('rec_1')
    await flushPromises()
    fakeApi.commitChangeSet.mockResolvedValue({ records: [], deletedRecordIds: [] })
    const selectionBar = wrapper.findComponent({ name: 'SelectionBar' })

    selectionBar.vm.$emit('duplicate')
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        provenance: 'ui',
        operations: [expect.objectContaining({ kind: 'CREATE' })]
      })
    )
    expect(records.selectedRecordIds).toEqual([])

    records.toggleRecordSelection('rec_1')
    await flushPromises()
    wrapper.findComponent({ name: 'SelectionBar' }).vm.$emit('export-selected')
    await flushPromises()
    const drawer = wrapper.findComponent({ name: 'TableTransferDrawer' })
    expect(drawer.props('visible')).toBe(true)
    expect(drawer.props('initialTab')).toBe('export')
    expect(drawer.props('initialExportScope')).toBe('selected')
    wrapper.unmount()
  })

  it('wires DataGrid range selection, undo, freeze, quick-add and grid errors', async () => {
    const { records, wrapper } = await mountWorkspace([])
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    expect(grid.props('frozenColumns')).toBe(0)

    grid.vm.$emit('range-select', {
      recordId: 'rec_1',
      visibleRecordIds: ['rec_1']
    })
    await flushPromises()
    expect(records.selectedRecordIds).toEqual(['rec_1'])

    grid.vm.$emit('toggle-freeze-first-column')
    await flushPromises()
    expect(records.frozenColumns).toBe(1)
    expect(wrapper.findComponent({ name: 'DataGrid' }).props('frozenColumns')).toBe(1)

    grid.vm.$emit('undo')
    await flushPromises()

    grid.vm.$emit('grid-error', '单元格值无效')
    await flushPromises()
    expect(records.error).toBe('单元格值无效')

    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [{ ...record, id: 'rec_new' }],
      deletedRecordIds: []
    })
    grid.vm.$emit('quick-add-record', { fields: { fld_title: '快速新增' } })
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [{ kind: 'CREATE', fields: { fld_title: '快速新增' } }]
      })
    )
    wrapper.unmount()
  })
  it('duplicates required unique short_text fields through the selection bar with a copy suffix', async () => {
    const uniqueTextField: CatalogField = {
      ...titleField,
      fieldId: 'fld_code',
      displayName: '编码',
      unique: true,
      ordinal: 2,
      definition: {
        type: 'short_text',
        config: {},
        nullable: false,
        defaultValue: null
      }
    }
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: {
        [table.tableId]: [titleField, statusField, uniqueTextField]
      }
    })
    fakeApi.queryRecords.mockResolvedValue({
      records: [{ ...record, fields: { ...record.fields, fld_code: 'KA-001' } }],
      totalCount: 1,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: []
    })
    const { records, wrapper } = await mountWorkspace([])
    records.toggleRecordSelection('rec_1')
    await flushPromises()
    const selectionBar = wrapper.findComponent({ name: 'SelectionBar' })
    expect(selectionBar.props('duplicateDisabledReason')).toBeNull()
    fakeApi.commitChangeSet.mockResolvedValue({ records: [], deletedRecordIds: [] })

    selectionBar.vm.$emit('duplicate')
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        provenance: 'ui',
        operations: [
          expect.objectContaining({
            kind: 'CREATE',
            fields: expect.objectContaining({ fld_code: 'KA-001-copy' })
          })
        ]
      })
    )
    wrapper.unmount()
  })

  it('passes the duplicate blocking reason for defaulted unique non-text fields', async () => {
    const uniqueDefaultField: CatalogField = {
      ...titleField,
      fieldId: 'fld_code',
      displayName: '编码',
      fieldType: 'integer',
      unique: true,
      ordinal: 2,
      definition: {
        type: 'integer',
        config: {},
        nullable: true,
        defaultValue: 1
      }
    }
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: {
        [table.tableId]: [titleField, statusField, uniqueDefaultField]
      }
    })
    const { records, wrapper } = await mountWorkspace([])
    records.toggleRecordSelection('rec_1')
    await flushPromises()
    const selectionBar = wrapper.findComponent({ name: 'SelectionBar' })
    expect(selectionBar.props('duplicateDisabledReason')).toContain('编码')
    expect(selectionBar.props('duplicateDisabledReason')).toContain('默认值')

    selectionBar.vm.$emit('duplicate')
    await flushPromises()
    expect(fakeApi.commitChangeSet).not.toHaveBeenCalled()
    expect(records.error).toContain('无法复制记录')
    expect(records.selectedRecordIds).toEqual(['rec_1'])
    wrapper.unmount()
  })

  it('settles the update-cell done callback only after the save request completes', async () => {
    const { wrapper } = await mountWorkspace([])
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    let resolveCommit!: (value: { records: DataRecord[]; deletedRecordIds: string[] }) => void
    fakeApi.commitChangeSet.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveCommit = resolve
      })
    )
    const done = vi.fn()
    grid.vm.$emit('update-cell', {
      recordId: 'rec_1',
      fieldId: 'fld_title',
      value: '保存后',
      done
    })
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()

    resolveCommit({
      records: [
        { ...record, version: 2, fields: { ...record.fields, fld_title: '保存后' } }
      ],
      deletedRecordIds: []
    })
    await flushPromises()
    expect(done).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('settles quick-add done callbacks only after the create request completes', async () => {
    const { wrapper } = await mountWorkspace([])
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    let resolveCreate!: (value: { records: DataRecord[]; deletedRecordIds: string[] }) => void
    fakeApi.commitChangeSet.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveCreate = resolve
      })
    )
    const failedDone = vi.fn()
    grid.vm.$emit('quick-add-record', {
      fields: { fld_title: '未成功' },
      done: failedDone
    })
    await flushPromises()
    expect(failedDone).not.toHaveBeenCalled()

    resolveCreate({ records: [], deletedRecordIds: [] })
    await flushPromises()
    expect(failedDone).toHaveBeenCalledWith(false)

    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [{ ...record, id: 'rec_created' }],
      deletedRecordIds: []
    })
    const succeededDone = vi.fn()
    grid.vm.$emit('quick-add-record', {
      fields: { fld_title: '成功' },
      done: succeededDone
    })
    await flushPromises()
    expect(succeededDone).toHaveBeenCalledWith(true)
    wrapper.unmount()
  })

})

function dispatchUndoKeydown(
  target: EventTarget = document.body,
  init: KeyboardEventInit = {}
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'z',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...init
  })
  target.dispatchEvent(event)
  return event
}

async function seedUndoEntry(records: ReturnType<typeof useRecordsStore>): Promise<void> {
  fakeApi.commitChangeSet.mockResolvedValueOnce({
    records: [
      { ...record, version: 2, fields: { ...record.fields, fld_title: '已编辑' } }
    ],
    deletedRecordIds: []
  })
  await records.updateRecordCell('rec_1', titleField.fieldId, '已编辑')
  expect(records.canUndo).toBe(true)
}

describe('RecordsWorkspaceView workspace undo shortcut and transient notices', () => {
  it('triggers undoLastEdit from body focus with Ctrl/Cmd+Z and shows confirmation', async () => {
    const { records, wrapper } = await mountWorkspace([])
    await seedUndoEntry(records)
    const undoSpy = vi.spyOn(records, 'undoLastEdit').mockResolvedValue(true)

    document.body.focus()
    const ctrlEvent = dispatchUndoKeydown()
    await flushPromises()
    expect(undoSpy).toHaveBeenCalledTimes(1)
    expect(ctrlEvent.defaultPrevented).toBe(true)
    expect(wrapper.text()).toContain('已撤销上一步编辑')

    const metaEvent = dispatchUndoKeydown(document.body, { ctrlKey: false, metaKey: true })
    await flushPromises()
    expect(undoSpy).toHaveBeenCalledTimes(2)
    expect(metaEvent.defaultPrevented).toBe(true)

    undoSpy.mockRestore()
    wrapper.unmount()
  })

  it('ignores Ctrl/Cmd+Z inside editable controls and modifier variants', async () => {
    const { records, wrapper } = await mountWorkspace([])
    await seedUndoEntry(records)
    const undoSpy = vi.spyOn(records, 'undoLastEdit').mockResolvedValue(true)

    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    const inputEvent = dispatchUndoKeydown(input)
    await flushPromises()
    expect(undoSpy).not.toHaveBeenCalled()
    expect(inputEvent.defaultPrevented).toBe(false)

    const shiftEvent = dispatchUndoKeydown(document.body, { shiftKey: true })
    await flushPromises()
    expect(undoSpy).not.toHaveBeenCalled()
    expect(shiftEvent.defaultPrevented).toBe(false)

    const plainEvent = dispatchUndoKeydown(document.body, { ctrlKey: false })
    await flushPromises()
    expect(undoSpy).not.toHaveBeenCalled()
    expect(plainEvent.defaultPrevented).toBe(false)

    undoSpy.mockRestore()
    input.remove()
    wrapper.unmount()
  })

  it('ignores Ctrl/Cmd+Z while workspace modals, drawers or overlay wrappers are open', async () => {
    const { records, wrapper } = await mountWorkspace([])
    await seedUndoEntry(records)
    const undoSpy = vi.spyOn(records, 'undoLastEdit').mockResolvedValue(true)
    records.toggleRecordSelection('rec_1')
    await flushPromises()

    const selectionBar = wrapper.findComponent({ name: 'SelectionBar' })
    selectionBar.vm.$emit('batch-edit')
    await flushPromises()
    const modal = wrapper.findComponent({ name: 'BatchEditModal' })
    expect(modal.props('visible')).toBe(true)
    const modalEvent = dispatchUndoKeydown()
    await flushPromises()
    expect(undoSpy).not.toHaveBeenCalled()
    expect(modalEvent.defaultPrevented).toBe(false)

    modal.vm.$emit('update:visible', false)
    await flushPromises()
    expect(wrapper.findComponent({ name: 'BatchEditModal' }).props('visible')).toBe(false)

    selectionBar.vm.$emit('export-selected')
    await flushPromises()
    const drawer = wrapper.findComponent({ name: 'TableTransferDrawer' })
    expect(drawer.props('visible')).toBe(true)
    const drawerEvent = dispatchUndoKeydown()
    await flushPromises()
    expect(undoSpy).not.toHaveBeenCalled()
    expect(drawerEvent.defaultPrevented).toBe(false)

    drawer.vm.$emit('update:visible', false)
    await flushPromises()
    expect(wrapper.findComponent({ name: 'TableTransferDrawer' }).props('visible')).toBe(false)

    const modalWrapper = document.createElement('div')
    modalWrapper.className = 'arco-modal-wrapper'
    document.body.appendChild(modalWrapper)
    const overlayEvent = dispatchUndoKeydown()
    await flushPromises()
    expect(undoSpy).not.toHaveBeenCalled()
    expect(overlayEvent.defaultPrevented).toBe(false)
    modalWrapper.remove()

    const drawerWrapper = document.createElement('div')
    drawerWrapper.className = 'arco-drawer-wrapper'
    document.body.appendChild(drawerWrapper)
    const drawerOverlayEvent = dispatchUndoKeydown()
    await flushPromises()
    expect(undoSpy).not.toHaveBeenCalled()
    expect(drawerOverlayEvent.defaultPrevented).toBe(false)
    drawerWrapper.remove()

    undoSpy.mockRestore()
    wrapper.unmount()
  })

  it('does not treat closed Arco modal or drawer containers as blocking overlays', async () => {
    const { records, wrapper } = await mountWorkspace([])
    await seedUndoEntry(records)
    const undoSpy = vi.spyOn(records, 'undoLastEdit').mockResolvedValue(true)
    const modalContainer = document.createElement('div')
    modalContainer.className = 'arco-modal-container'
    modalContainer.style.display = 'none'
    modalContainer.innerHTML =
      '<div class="arco-modal-wrapper"><div class="arco-modal"></div></div>'
    const drawerContainer = document.createElement('div')
    drawerContainer.className = 'arco-drawer-container'
    drawerContainer.style.display = 'none'
    drawerContainer.innerHTML =
      '<div class="arco-drawer-wrapper"><div class="arco-drawer"></div></div>'
    document.body.append(modalContainer, drawerContainer)
    try {
      const event = dispatchUndoKeydown()
      await flushPromises()
      expect(undoSpy).toHaveBeenCalledTimes(1)
      expect(event.defaultPrevented).toBe(true)
    } finally {
      modalContainer.remove()
      drawerContainer.remove()
      undoSpy.mockRestore()
      wrapper.unmount()
    }
  })

  it('still blocks undo when an Arco modal or drawer is genuinely visible', async () => {
    const { records, wrapper } = await mountWorkspace([])
    await seedUndoEntry(records)
    const undoSpy = vi.spyOn(records, 'undoLastEdit').mockResolvedValue(true)
    const modalWrapper = document.createElement('div')
    modalWrapper.className = 'arco-modal-wrapper'
    const modal = document.createElement('div')
    modal.className = 'arco-modal'
    modalWrapper.appendChild(modal)
    document.body.appendChild(modalWrapper)
    const drawerWrapper = document.createElement('div')
    drawerWrapper.className = 'arco-drawer-wrapper'
    const drawer = document.createElement('div')
    drawer.className = 'arco-drawer'
    drawerWrapper.appendChild(drawer)
    try {
      let event = dispatchUndoKeydown()
      await flushPromises()
      expect(undoSpy).not.toHaveBeenCalled()
      expect(event.defaultPrevented).toBe(false)
      modalWrapper.remove()

      document.body.appendChild(drawerWrapper)
      event = dispatchUndoKeydown()
      await flushPromises()
      expect(undoSpy).not.toHaveBeenCalled()
      expect(event.defaultPrevented).toBe(false)

      // A visible wrapper around a hidden inner modal/drawer must not block undo either.
      modal.style.display = 'none'
      modalWrapper.appendChild(modal)
      drawer.style.display = 'none'
      drawerWrapper.appendChild(drawer)
      document.body.appendChild(modalWrapper)
      event = dispatchUndoKeydown()
      await flushPromises()
      expect(undoSpy).toHaveBeenCalledTimes(1)
      expect(event.defaultPrevented).toBe(true)
    } finally {
      modalWrapper.remove()
      drawerWrapper.remove()
      undoSpy.mockRestore()
      wrapper.unmount()
    }
  })

  it('shows grid-notice transiently and clears its timer on unmount', async () => {
    const { wrapper } = await mountWorkspace([])
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    vi.useFakeTimers()
    try {
      grid.vm.$emit('grid-notice', '已复制单元格内容')
      await nextTick()
      const toast = wrapper.find('.workspace-transient-notice')
      expect(toast.exists()).toBe(true)
      expect(toast.attributes('role')).toBe('status')
      expect(toast.attributes('aria-live')).toBe('polite')
      expect(toast.find('.workspace-transient-dot').exists()).toBe(true)
      expect(toast.text()).toContain('已复制单元格内容')
      const gridEl = wrapper.find('.data-grid-stub').element
      expect(
        Boolean(gridEl.compareDocumentPosition(toast.element) & Node.DOCUMENT_POSITION_FOLLOWING)
      ).toBe(true)

      vi.advanceTimersByTime(1999)
      await nextTick()
      expect(wrapper.text()).toContain('已复制单元格内容')
      vi.advanceTimersByTime(1)
      await nextTick()
      // The toast leaves through a 140ms CSS transition before it is removed from the DOM.
      vi.advanceTimersByTime(200)
      await nextTick()
      expect(wrapper.text()).not.toContain('已复制单元格内容')

      grid.vm.$emit('grid-notice', '再次提示')
      await nextTick()
      // Let the enter transition frame settle so only the notice timer remains pending.
      vi.advanceTimersByTime(200)
      await nextTick()
      expect(wrapper.text()).toContain('再次提示')
      expect(vi.getTimerCount()).toBe(1)
      wrapper.unmount()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders and auto-dismisses notices emitted through the shared records store signal', async () => {
    const { records, wrapper } = await mountWorkspace([])
    vi.useFakeTimers()
    try {
      records.showNotice('记录已保存')
      await nextTick()
      const toast = wrapper.find('.workspace-transient-notice')
      expect(toast.exists()).toBe(true)
      expect(toast.text()).toContain('记录已保存')
      expect(toast.attributes('role')).toBe('status')
      expect(records.transientNoticeSeq).toBe(1)

      vi.advanceTimersByTime(1999)
      await nextTick()
      expect(wrapper.find('.workspace-transient-notice').exists()).toBe(true)
      vi.advanceTimersByTime(1)
      await nextTick()
      expect(records.transientNotice).toBeNull()
      vi.advanceTimersByTime(200)
      await nextTick()
      expect(wrapper.find('.workspace-transient-notice').exists()).toBe(false)

      records.showNotice('记录已创建')
      await nextTick()
      expect(wrapper.find('.workspace-transient-notice').text()).toContain('记录已创建')
      vi.advanceTimersByTime(1000)
      records.showNotice('记录已保存')
      await nextTick()
      expect(wrapper.find('.workspace-transient-notice').text()).toContain('记录已保存')
      expect(records.transientNoticeSeq).toBe(3)
      vi.advanceTimersByTime(1000)
      await nextTick()
      expect(wrapper.text()).toContain('记录已保存')
      vi.advanceTimersByTime(1000)
      await nextTick()
      expect(records.transientNotice).toBeNull()
      vi.advanceTimersByTime(200)
      await nextTick()
      expect(wrapper.find('.workspace-transient-notice').exists()).toBe(false)
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears the shared transient notice on unmount so remounting does not replay it', async () => {
    const { records, wrapper } = await mountWorkspace([])
    records.showNotice('离开前提示')
    await nextTick()
    expect(wrapper.find('.workspace-transient-notice').text()).toContain('离开前提示')

    wrapper.unmount()
    expect(records.transientNotice).toBeNull()

    const remounted = await mountWorkspace([])
    await flushPromises()
    expect(remounted.records.transientNotice).toBeNull()
    expect(remounted.wrapper.find('.workspace-transient-notice').exists()).toBe(false)
    remounted.wrapper.unmount()
  })
})

describe('RecordsWorkspaceView Kanban rendering and wiring', () => {
  it('switches between DataGrid and KanbanBoard and forwards toolbar board settings', async () => {
    const { records, wrapper } = await mountWorkspace([])
    expect(wrapper.findComponent({ name: 'DataGrid' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'KanbanBoard' }).exists()).toBe(false)

    const toolbar = wrapper.findComponent({ name: 'WorkspaceToolbar' })
    expect(toolbar.props('viewType')).toBe('grid')
    toolbar.vm.$emit('update:viewType', 'kanban')
    await flushPromises()

    expect(records.viewType).toBe('kanban')
    expect(wrapper.findComponent({ name: 'DataGrid' }).exists()).toBe(false)
    const board = wrapper.findComponent({ name: 'KanbanBoard' })
    expect(board.exists()).toBe(true)
    expect(board.props('groupFieldId')).toBe(statusField.fieldId)
    expect(board.props('contextKey')).toBe(
      `${base.baseId}|${table.tableId}||${statusField.fieldId}`
    )
    expect(wrapper.findComponent({ name: 'WorkspaceToolbar' }).props('viewType')).toBe(
      'kanban'
    )

    fakeApi.queryRecords.mockClear()
    wrapper
      .findComponent({ name: 'WorkspaceToolbar' })
      .vm.$emit('set-kanban-group-field', statusField.fieldId)
    await flushPromises()
    wrapper
      .findComponent({ name: 'WorkspaceToolbar' })
      .vm.$emit('toggle-kanban-card-field', titleField.fieldId)
    await flushPromises()
    expect(records.kanbanConfig?.cardFieldIds).toEqual([titleField.fieldId])
    wrapper
      .findComponent({ name: 'WorkspaceToolbar' })
      .vm.$emit('set-kanban-hide-empty-columns', true)
    await flushPromises()
    expect(records.kanbanConfig?.hideEmptyColumns).toBe(true)
    expect(
      wrapper.findComponent({ name: 'WorkspaceToolbar' }).props('kanbanConfig')
    ).toEqual({
      groupFieldId: statusField.fieldId,
      cardFieldIds: [titleField.fieldId],
      hideEmptyColumns: true
    })
    wrapper.unmount()
  })

  it('wires KanbanBoard move, quick create, prefill create and navigation events', async () => {
    const { records, wrapper } = await mountWorkspace([])
    const inspector = useInspectorStore()
    await records.setViewType('kanban')
    await flushPromises()
    const board = wrapper.findComponent({ name: 'KanbanBoard' })

    const moved: DataRecord = {
      ...record,
      version: 2,
      fields: { ...record.fields, fld_status: 'done' }
    }
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [moved],
      deletedRecordIds: []
    })
    board.vm.$emit('move-card', {
      recordId: 'rec_1',
      fieldId: statusField.fieldId,
      nextOptionKey: 'done'
    })
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            kind: 'UPDATE',
            recordId: 'rec_1',
            expectedVersion: 1,
            fields: { [statusField.fieldId]: 'done' }
          })
        ]
      })
    )

    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [{ ...record, id: 'rec_new' }],
      deletedRecordIds: []
    })
    const done = vi.fn()
    board.vm.$emit('quick-create-card', {
      fields: { [titleField.fieldId]: '新卡片', [statusField.fieldId]: 'todo' },
      done
    })
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            kind: 'CREATE',
            fields: { [titleField.fieldId]: '新卡片', [statusField.fieldId]: 'todo' }
          })
        ]
      })
    )
    expect(done).toHaveBeenCalledWith(true)

    board.vm.$emit('add-record-in-column', 'done')
    await nextTick()
    expect(inspector.creatingRecord).toBe(true)
    expect(inspector.selectedRecordId).toBeNull()
    expect(inspector.initialFields).toEqual({ [statusField.fieldId]: 'done' })

    board.vm.$emit('open-record', record)
    await nextTick()
    expect(inspector.selectedRecordId).toBe('rec_1')
    expect(inspector.creatingRecord).toBe(false)

    board.vm.$emit('open-linked-record', {
      targetTableId: table.tableId,
      targetRecordId: 'rec_2',
      sourceRecord: record
    })
    await nextTick()
    expect(inspector.selectedRecordId).toBe('rec_2')
    expect(inspector.navigationStack).toHaveLength(1)
    wrapper.unmount()
  })

  it('wires KanbanBoard duplicate, delete and add-select-field events', async () => {
    const { records, wrapper } = await mountWorkspace([])
    const inspector = useInspectorStore()
    await records.setViewType('kanban')
    await flushPromises()
    const board = wrapper.findComponent({ name: 'KanbanBoard' })

    fakeApi.commitChangeSet.mockResolvedValue({
      records: [],
      deletedRecordIds: []
    })
    board.vm.$emit('duplicate-record', record)
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [expect.objectContaining({ kind: 'CREATE' })]
      })
    )

    fakeApi.commitChangeSet.mockClear()
    board.vm.$emit('delete-record', record)
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            kind: 'DELETE',
            recordId: 'rec_1',
            expectedVersion: 1
          })
        ]
      })
    )

    board.vm.$emit('add-select-field')
    await nextTick()
    expect(inspector.activeTab).toBe('schema')
    expect(inspector.fieldFormRequest?.fieldId).toBeNull()
    wrapper.unmount()
  })

  it('prompts before discarding a dirty draft when creating a card from a Kanban column', async () => {
    const { records, wrapper } = await mountWorkspace([])
    const inspector = useInspectorStore()
    await records.setViewType('kanban')
    await flushPromises()
    inspector.openRecord('rec_1')
    inspector.setRecordDirty(true)
    const board = wrapper.findComponent({ name: 'KanbanBoard' })

    board.vm.$emit('add-record-in-column', 'done')
    await nextTick()
    expect(inspector.pendingNavigation).toMatchObject({
      mode: 'create',
      initialFields: { [statusField.fieldId]: 'done' }
    })
    expect(inspector.creatingRecord).toBe(false)
    expect(inspector.selectedRecordId).toBe('rec_1')
    expect(inspector.recordDirty).toBe(true)
    expect(inspector.initialFields).toBeNull()

    inspector.cancelPendingNavigation()
    await nextTick()
    expect(inspector.pendingNavigation).toBeNull()
    expect(inspector.creatingRecord).toBe(false)
    expect(inspector.selectedRecordId).toBe('rec_1')
    expect(inspector.recordDirty).toBe(true)

    board.vm.$emit('add-record-in-column', null)
    await nextTick()
    expect(inspector.pendingNavigation).toMatchObject({
      mode: 'create',
      initialFields: { [statusField.fieldId]: null }
    })
    inspector.confirmPendingNavigation()
    await nextTick()
    expect(inspector.pendingNavigation).toBeNull()
    expect(inspector.creatingRecord).toBe(true)
    expect(inspector.selectedRecordId).toBeNull()
    expect(inspector.recordDirty).toBe(false)
    expect(inspector.initialFields).toEqual({ [statusField.fieldId]: null })
    wrapper.unmount()
  })

  it('undoes a Kanban card move with Ctrl/Cmd+Z and reverts the lane counts and toast', async () => {
    const { records, wrapper } = await mountWorkspace([])
    let storedRecords: DataRecord[] = [
      { ...record, fields: { ...record.fields } }
    ]
    fakeApi.queryRecords.mockImplementation(async () => {
        const snapshot = storedRecords.map((candidate) => ({
          ...candidate,
          fields: { ...candidate.fields }
        }))
        const doneCount = snapshot.filter(
          (candidate) => candidate.fields[statusField.fieldId] === 'done'
        ).length
        const todoCount = snapshot.length - doneCount
        return {
          records: snapshot,
          totalCount: snapshot.length,
          limit: 100,
          offset: 0,
          hasMore: false,
          groupBuckets: [
            { groupValue: 'todo', count: todoCount },
            { groupValue: 'done', count: doneCount }
          ]
        }
    })
    fakeApi.commitChangeSet.mockImplementation(
      async (_baseId: string, _tableId: string, request) => {
        const operation = request.operations[0] as
          | {
              kind: string
              recordId?: string
              fields?: Record<string, unknown>
            }
          | undefined
        if (!operation || operation.kind !== 'UPDATE' || operation.recordId !== 'rec_1') {
          throw new Error('unexpected Kanban mutation')
        }
        const current = storedRecords[0]!
        const updated: DataRecord = {
          ...current,
          version: current.version + 1,
          fields: { ...current.fields, ...operation.fields },
          updatedAt: '2026-01-02T00:00:00.000Z'
        }
        storedRecords = [updated]
        return { records: [updated], deletedRecordIds: [] }
      }
    )
    try {
      await records.setViewType('kanban')
      await flushPromises()
      const board = wrapper.findComponent({ name: 'KanbanBoard' })
      expect(board.props('records')[0].fields[statusField.fieldId]).toBe('todo')
      expect(board.props('groupBuckets')).toEqual([
        { groupValue: 'todo', count: 1 },
        { groupValue: 'done', count: 0 }
      ])

      board.vm.$emit('move-card', {
        recordId: 'rec_1',
        fieldId: statusField.fieldId,
        nextOptionKey: 'done'
      })
      await flushPromises()
      expect(board.props('records')[0].fields[statusField.fieldId]).toBe('done')
      expect(board.props('groupBuckets')).toEqual([
        { groupValue: 'todo', count: 0 },
        { groupValue: 'done', count: 1 }
      ])
      expect(records.canUndo).toBe(true)

      const ctrlEvent = dispatchUndoKeydown(document.body)
      await flushPromises()
      expect(ctrlEvent.defaultPrevented).toBe(true)
      expect(records.records[0]?.fields[statusField.fieldId]).toBe('todo')
      expect(board.props('records')[0].fields[statusField.fieldId]).toBe('todo')
      expect(board.props('groupBuckets')).toEqual([
        { groupValue: 'todo', count: 1 },
        { groupValue: 'done', count: 0 }
      ])
      expect(wrapper.text()).toContain('已撤销上一步编辑')
      expect(fakeApi.commitChangeSet).toHaveBeenCalledTimes(2)

      board.vm.$emit('move-card', {
        recordId: 'rec_1',
        fieldId: statusField.fieldId,
        nextOptionKey: 'done'
      })
      await flushPromises()
      expect(board.props('records')[0].fields[statusField.fieldId]).toBe('done')
      const metaEvent = dispatchUndoKeydown(document.body, {
        ctrlKey: false,
        metaKey: true
      })
      await flushPromises()
      expect(metaEvent.defaultPrevented).toBe(true)
      expect(board.props('records')[0].fields[statusField.fieldId]).toBe('todo')
      expect(board.props('groupBuckets')).toEqual([
        { groupValue: 'todo', count: 1 },
        { groupValue: 'done', count: 0 }
      ])
      expect(fakeApi.commitChangeSet).toHaveBeenCalledTimes(4)
    } finally {
      wrapper.unmount()
    }
  })
})

describe('RecordsWorkspaceView workspace error toast', () => {
  it('renders grid errors inside the toast stack after DataGrid with alert semantics', async () => {
    const { wrapper } = await mountWorkspace([])
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    expect(wrapper.find('.workspace-error').exists()).toBe(false)

    grid.vm.$emit('grid-error', '单元格值无效')
    await nextTick()

    const stack = wrapper.find('.workspace-toast-stack')
    expect(stack.exists()).toBe(true)
    const error = stack.find('.workspace-error')
    expect(error.exists()).toBe(true)
    expect(error.attributes('role')).toBe('alert')
    expect(error.attributes('aria-live')).toBe('assertive')
    expect(error.find('.workspace-error-dot').exists()).toBe(true)
    expect(error.find('.workspace-error-text').text()).toBe('单元格值无效')
    expect(error.find('.workspace-error-text').attributes('title')).toBe('单元格值无效')
    const close = error.find('.workspace-error-close')
    expect(close.exists()).toBe(true)
    expect(close.attributes('aria-label')).toBe('关闭错误提示')

    const gridEl = grid.element
    expect(
      Boolean(gridEl.compareDocumentPosition(error.element) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true)
    expect(
      Boolean(gridEl.compareDocumentPosition(stack.element) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true)
    wrapper.unmount()
  })

  it('dismisses immediately from the close button and clears its timer', async () => {
    const { records, wrapper } = await mountWorkspace([])
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    vi.useFakeTimers()
    try {
      grid.vm.$emit('grid-error', '保存失败')
      await nextTick()
      vi.advanceTimersByTime(200)
      await nextTick()
      expect(vi.getTimerCount()).toBe(1)

      await wrapper.find('.workspace-error-close').trigger('click')
      await nextTick()
      expect(records.error).toBeNull()

      vi.advanceTimersByTime(200)
      await nextTick()
      expect(wrapper.find('.workspace-error').exists()).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('auto-dismisses after 4500ms but not at 4499ms', async () => {
    const { records, wrapper } = await mountWorkspace([])
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    vi.useFakeTimers()
    try {
      grid.vm.$emit('grid-error', '自动关闭')
      await nextTick()
      vi.advanceTimersByTime(4499)
      await nextTick()
      expect(records.error).toBe('自动关闭')
      expect(wrapper.find('.workspace-error').exists()).toBe(true)

      vi.advanceTimersByTime(1)
      await nextTick()
      expect(records.error).toBeNull()
      vi.advanceTimersByTime(200)
      await nextTick()
      expect(wrapper.find('.workspace-error').exists()).toBe(false)
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('pauses auto-dismiss while hovered and restarts a full timer on mouseleave', async () => {
    const { records, wrapper } = await mountWorkspace([])
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    vi.useFakeTimers()
    try {
      grid.vm.$emit('grid-error', '悬停暂停')
      await nextTick()
      const error = wrapper.find('.workspace-error')
      await error.trigger('mouseenter')

      vi.advanceTimersByTime(10000)
      await nextTick()
      expect(records.error).toBe('悬停暂停')
      expect(wrapper.find('.workspace-error').exists()).toBe(true)

      await error.trigger('mouseleave')
      vi.advanceTimersByTime(4499)
      await nextTick()
      expect(records.error).toBe('悬停暂停')
      expect(wrapper.find('.workspace-error').exists()).toBe(true)

      vi.advanceTimersByTime(1)
      await nextTick()
      expect(records.error).toBeNull()
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('resets the 4500ms timer when the same grid error is emitted again', async () => {
    const { records, wrapper } = await mountWorkspace([])
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    vi.useFakeTimers()
    try {
      grid.vm.$emit('grid-error', '重复错误')
      await nextTick()
      vi.advanceTimersByTime(3000)
      await nextTick()
      expect(records.error).toBe('重复错误')

      grid.vm.$emit('grid-error', '重复错误')
      await nextTick()
      vi.advanceTimersByTime(4499)
      await nextTick()
      expect(records.error).toBe('重复错误')
      expect(wrapper.find('.workspace-error').exists()).toBe(true)

      vi.advanceTimersByTime(1)
      await nextTick()
      expect(records.error).toBeNull()
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('restarts the 4500ms timer when a store action re-emits the same error', async () => {
    const { records, wrapper } = await mountWorkspace([])
    vi.useFakeTimers()
    try {
      await records.duplicateRecords([])
      await nextTick()
      expect(records.error).toBe('请先选择要复制的记录')
      vi.advanceTimersByTime(4400)
      await nextTick()
      expect(records.error).toBe('请先选择要复制的记录')

      await records.duplicateRecords([])
      await nextTick()
      vi.advanceTimersByTime(100)
      await nextTick()
      expect(records.error).toBe('请先选择要复制的记录')
      expect(wrapper.find('.workspace-error').exists()).toBe(true)

      vi.advanceTimersByTime(4400)
      await nextTick()
      expect(records.error).toBeNull()
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('pauses auto-dismiss while the close button has keyboard focus', async () => {
    const { records, wrapper } = await mountWorkspace([], { attachTo: document.body })
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    vi.useFakeTimers()
    try {
      grid.vm.$emit('grid-error', '焦点暂停')
      await nextTick()
      const close = wrapper.find('.workspace-error-close')
      expect(close.exists()).toBe(true)
      ;(close.element as HTMLElement).focus()
      expect(document.activeElement).toBe(close.element)
      await nextTick()

      vi.advanceTimersByTime(5000)
      await nextTick()
      expect(records.error).toBe('焦点暂停')
      expect(wrapper.find('.workspace-error').exists()).toBe(true)

      wrapper.find('.workspace-error').element.dispatchEvent(
        new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body })
      )
      await nextTick()
      vi.advanceTimersByTime(4499)
      await nextTick()
      expect(records.error).toBe('焦点暂停')
      expect(wrapper.find('.workspace-error').exists()).toBe(true)

      vi.advanceTimersByTime(1)
      await nextTick()
      expect(records.error).toBeNull()
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('keeps auto-dismiss paused until both hover and focus leave the error pill', async () => {
    const { records, wrapper } = await mountWorkspace([], { attachTo: document.body })
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    vi.useFakeTimers()
    try {
      grid.vm.$emit('grid-error', '悬停与焦点')
      await nextTick()
      const error = wrapper.find('.workspace-error')
      const close = wrapper.find('.workspace-error-close')
      await error.trigger('mouseenter')
      ;(close.element as HTMLElement).focus()
      await nextTick()

      vi.advanceTimersByTime(5000)
      await nextTick()
      expect(records.error).toBe('悬停与焦点')
      expect(wrapper.find('.workspace-error').exists()).toBe(true)

      await error.trigger('mouseleave')
      await nextTick()
      vi.advanceTimersByTime(5000)
      await nextTick()
      expect(records.error).toBe('悬停与焦点')
      expect(wrapper.find('.workspace-error').exists()).toBe(true)

      error.element.dispatchEvent(
        new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body })
      )
      await nextTick()
      vi.advanceTimersByTime(4499)
      await nextTick()
      expect(records.error).toBe('悬停与焦点')
      vi.advanceTimersByTime(1)
      await nextTick()
      expect(records.error).toBeNull()
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('renders error and transient notice together inside the toast stack', async () => {
    const { wrapper } = await mountWorkspace([])
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    grid.vm.$emit('grid-error', '单元格值无效')
    grid.vm.$emit('grid-notice', '已复制单元格内容')
    await nextTick()

    const stack = wrapper.find('.workspace-toast-stack')
    expect(stack.findAll('.workspace-error')).toHaveLength(1)
    expect(stack.findAll('.workspace-transient-notice')).toHaveLength(1)
    expect(stack.find('.workspace-error').text()).toContain('单元格值无效')
    expect(stack.find('.workspace-transient-notice').text()).toContain('已复制单元格内容')
    wrapper.unmount()
  })

  it('clears the pending error timer on unmount', async () => {
    const { wrapper } = await mountWorkspace([])
    const grid = wrapper.findComponent({ name: 'DataGrid' })
    vi.useFakeTimers()
    try {
      grid.vm.$emit('grid-error', '即将卸载')
      await nextTick()
      vi.advanceTimersByTime(200)
      await nextTick()
      expect(wrapper.find('.workspace-error').exists()).toBe(true)
      expect(vi.getTimerCount()).toBe(1)

      wrapper.unmount()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('RecordsWorkspaceView Calendar rendering and wiring', () => {
  const dueField: CatalogField = {
    ...titleField,
    fieldId: 'fld_due',
    displayName: '截止日期',
    fieldType: 'date',
    ordinal: 2,
    definition: { type: 'date', config: {}, nullable: true, defaultValue: null }
  }
  const meetingField: CatalogField = {
    ...titleField,
    fieldId: 'fld_meeting',
    displayName: '会议时间',
    fieldType: 'datetime',
    ordinal: 3,
    definition: { type: 'datetime', config: {}, nullable: true, defaultValue: null }
  }
  const calendarFields = [titleField, statusField, dueField, meetingField]

  async function mountCalendarWorkspace() {
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: calendarFields }
    })
    return mountWorkspace([])
  }

  it('renders CalendarView on demand, forwards calendar settings and keeps StatusBar clean', async () => {
    const { records, wrapper } = await mountCalendarWorkspace()
    const toolbar = wrapper.findComponent({ name: 'WorkspaceToolbar' })
    toolbar.vm.$emit('update:viewType', 'calendar')
    await flushPromises()

    expect(records.viewType).toBe('calendar')
    expect(wrapper.findComponent({ name: 'DataGrid' }).exists()).toBe(false)
    const calendar = wrapper.findComponent({ name: 'CalendarView' })
    expect(calendar.exists()).toBe(true)
    expect(calendar.props('dateFieldId')).toBe(dueField.fieldId)
    expect(calendar.props('colorFieldId')).toBeNull()
    expect(calendar.props('weekStartsOn')).toBe(1)
    expect(calendar.props('year')).toBe(records.calendarYear)
    expect(calendar.props('month')).toBe(records.calendarMonth)
    expect(calendar.props('contextKey')).toBe(
      `${base.baseId}:${table.tableId}::${dueField.fieldId}:${records.calendarYear}:${records.calendarMonth}`
    )
    expect(wrapper.findComponent({ name: 'StatusBar' }).props('calendarMode')).toBe(true)

    wrapper
      .findComponent({ name: 'WorkspaceToolbar' })
      .vm.$emit('set-calendar-color-field', statusField.fieldId)
    await flushPromises()
    expect(records.calendarConfig?.colorFieldId).toBe(statusField.fieldId)

    wrapper
      .findComponent({ name: 'WorkspaceToolbar' })
      .vm.$emit('set-calendar-week-starts-on', 0)
    await flushPromises()
    expect(records.calendarConfig?.weekStartsOn).toBe(0)
    expect(wrapper.findComponent({ name: 'CalendarView' }).props('weekStartsOn')).toBe(0)

    wrapper
      .findComponent({ name: 'WorkspaceToolbar' })
      .vm.$emit('set-calendar-date-field', meetingField.fieldId)
    await flushPromises()
    expect(records.calendarConfig?.dateFieldId).toBe(meetingField.fieldId)
    expect(wrapper.findComponent({ name: 'CalendarView' }).props('dateFieldId')).toBe(
      meetingField.fieldId
    )

    await records.setCalendarMonth(2026, 0)
    await flushPromises()
    fakeApi.queryRecords.mockClear()
    wrapper.findComponent({ name: 'CalendarView' }).vm.$emit('next-month')
    await flushPromises()
    expect(records.calendarYear).toBe(2026)
    expect(records.calendarMonth).toBe(1)
    expect(fakeApi.queryRecords).toHaveBeenCalledTimes(1)

    wrapper.findComponent({ name: 'CalendarView' }).vm.$emit('prev-month')
    await flushPromises()
    expect(records.calendarMonth).toBe(0)

    wrapper.findComponent({ name: 'CalendarView' }).vm.$emit('today')
    await flushPromises()
    const today = new Date()
    expect(records.calendarYear).toBe(today.getFullYear())
    expect(records.calendarMonth).toBe(today.getMonth())
    wrapper.unmount()
  })

  it('wires move-event, add-record-on-date with dirty guard, open-record and add-date-field', async () => {
    const { records, wrapper } = await mountCalendarWorkspace()
    const inspector = useInspectorStore()
    await records.setViewType('calendar')
    await flushPromises()
    const calendar = wrapper.findComponent({ name: 'CalendarView' })

    const moved: DataRecord = {
      ...record,
      version: 2,
      fields: { ...record.fields, [dueField.fieldId]: '2026-01-20' }
    }
    fakeApi.commitChangeSet.mockResolvedValueOnce({
      records: [moved],
      deletedRecordIds: []
    })
    calendar.vm.$emit('move-event', {
      recordId: 'rec_1',
      fieldId: dueField.fieldId,
      nextValue: '2026-01-20'
    })
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            kind: 'UPDATE',
            recordId: 'rec_1',
            expectedVersion: 1,
            fields: { [dueField.fieldId]: '2026-01-20' }
          })
        ]
      })
    )

    calendar.vm.$emit('open-record', record)
    await nextTick()
    expect(inspector.selectedRecordId).toBe('rec_1')
    expect(inspector.creatingRecord).toBe(false)

    inspector.clearRecord()
    calendar.vm.$emit('add-record-on-date', '2026-01-22')
    await nextTick()
    expect(inspector.creatingRecord).toBe(true)
    expect(inspector.selectedRecordId).toBeNull()
    expect(inspector.initialFields).toEqual({ [dueField.fieldId]: '2026-01-22' })

    inspector.openRecord('rec_1')
    inspector.setRecordDirty(true)
    calendar.vm.$emit('add-record-on-date', '2026-01-23')
    await nextTick()
    expect(inspector.pendingNavigation).toMatchObject({
      mode: 'create',
      initialFields: { [dueField.fieldId]: '2026-01-23' }
    })
    expect(inspector.creatingRecord).toBe(false)
    expect(inspector.recordDirty).toBe(true)
    inspector.cancelPendingNavigation()

    // Datetime prefills local 09:00 on the target day.
    inspector.clearRecord()
    await records.setCalendarDateField(meetingField.fieldId)
    await flushPromises()
    wrapper
      .findComponent({ name: 'CalendarView' })
      .vm.$emit('add-record-on-date', '2026-01-22')
    await nextTick()
    expect(inspector.initialFields).toEqual({
      [meetingField.fieldId]: new Date(2026, 0, 22, 9, 0, 0, 0).toISOString()
    })

    wrapper.findComponent({ name: 'CalendarView' }).vm.$emit('add-date-field')
    await nextTick()
    expect(inspector.activeTab).toBe('schema')
    expect(inspector.fieldFormRequest?.fieldId).toBeNull()
    wrapper.unmount()
  })

  it('forwards calendar window status and switches back to grid from the blocked state', async () => {
    const { records, wrapper } = await mountCalendarWorkspace()
    fakeApi.queryRecords.mockResolvedValueOnce({
      records: [record],
      totalCount: 501,
      limit: 500,
      offset: 0,
      hasMore: true
    })
    await records.setViewType('calendar')
    await flushPromises()
    expect(records.calendarWindowTruncated).toBe(true)
    expect(wrapper.findComponent({ name: 'CalendarView' }).props('calendarWindowTruncated')).toBe(
      true
    )
    expect(
      wrapper.findComponent({ name: 'CalendarView' }).props('calendarWindowBlockedReason')
    ).toBeNull()

    records.calendarWindowTruncated = false
    records.calendarWindowBlockedReason = '筛选条件过于复杂'
    await nextTick()
    expect(
      wrapper.findComponent({ name: 'CalendarView' }).props('calendarWindowBlockedReason')
    ).toBe('筛选条件过于复杂')

    wrapper.findComponent({ name: 'CalendarView' }).vm.$emit('switch-to-grid')
    await flushPromises()
    expect(records.viewType).toBe('grid')
    expect(wrapper.findComponent({ name: 'DataGrid' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'CalendarView' }).exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('RecordsWorkspaceView Gallery rendering and wiring', () => {
  const coverField: CatalogField = {
    ...titleField,
    fieldId: 'fld_cover',
    displayName: '封面',
    fieldType: 'attachment',
    ordinal: 2,
    definition: { type: 'attachment', config: {}, nullable: true, defaultValue: null }
  }
  const galleryFields = [titleField, statusField, coverField]

  async function mountGalleryWorkspace() {
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      fieldsByTableId: { [table.tableId]: galleryFields }
    })
    return mountWorkspace([])
  }

  it('renders GalleryView on demand, forwards settings and keeps StatusBar pagination', async () => {
    const { records, wrapper } = await mountGalleryWorkspace()
    const toolbar = wrapper.findComponent({ name: 'WorkspaceToolbar' })
    toolbar.vm.$emit('update:viewType', 'gallery')
    await flushPromises()

    expect(records.viewType).toBe('gallery')
    expect(wrapper.findComponent({ name: 'DataGrid' }).exists()).toBe(false)
    const gallery = wrapper.findComponent({ name: 'GalleryView' })
    expect(gallery.exists()).toBe(true)
    expect(gallery.props('galleryConfig')).toEqual({ coverFieldId: coverField.fieldId })
    expect(gallery.props('contextKey')).toBe(
      `${base.baseId}|${table.tableId}||${coverField.fieldId}|0|100`
    )
    expect(gallery.props('hasActiveFilter')).toBe(false)
    expect(wrapper.findComponent({ name: 'StatusBar' }).props('calendarMode')).toBe(false)

    wrapper
      .findComponent({ name: 'WorkspaceToolbar' })
      .vm.$emit('set-gallery-cover-field', null)
    await flushPromises()
    expect(records.galleryConfig?.coverFieldId).toBeUndefined()
    expect(wrapper.findComponent({ name: 'GalleryView' }).props('galleryConfig')).toEqual({})

    wrapper
      .findComponent({ name: 'WorkspaceToolbar' })
      .vm.$emit('set-gallery-cover-fit', 'contain')
    await flushPromises()
    expect(records.galleryConfig?.coverFit).toBe('contain')

    wrapper
      .findComponent({ name: 'WorkspaceToolbar' })
      .vm.$emit('set-gallery-card-size', 'large')
    await flushPromises()
    expect(records.galleryConfig?.cardSize).toBe('large')

    wrapper
      .findComponent({ name: 'WorkspaceToolbar' })
      .vm.$emit('set-gallery-card-fields', [statusField.fieldId])
    await flushPromises()
    expect(records.galleryConfig?.cardFieldIds).toEqual([statusField.fieldId])

    records.setSearchKeyword('alpha')
    await nextTick()
    expect(wrapper.findComponent({ name: 'GalleryView' }).props('hasActiveFilter')).toBe(true)

    wrapper
      .findComponent({ name: 'WorkspaceToolbar' })
      .vm.$emit('update:viewType', 'grid')
    await flushPromises()
    expect(records.viewType).toBe('grid')
    expect(wrapper.findComponent({ name: 'DataGrid' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'GalleryView' }).exists()).toBe(false)
    wrapper.unmount()
  })

  it('wires GalleryView record actions and dirty-draft creation guard', async () => {
    const { records, wrapper } = await mountGalleryWorkspace()
    const inspector = useInspectorStore()
    await records.setViewType('gallery')
    await flushPromises()
    const gallery = wrapper.findComponent({ name: 'GalleryView' })

    gallery.vm.$emit('open-record', record)
    await nextTick()
    expect(inspector.selectedRecordId).toBe('rec_1')
    expect(inspector.creatingRecord).toBe(false)

    gallery.vm.$emit('open-linked-record', {
      targetTableId: table.tableId,
      targetRecordId: 'rec_2',
      sourceRecord: record
    })
    await nextTick()
    expect(inspector.selectedRecordId).toBe('rec_2')
    expect(inspector.navigationStack).toHaveLength(1)

    fakeApi.commitChangeSet.mockResolvedValue({
      records: [],
      deletedRecordIds: []
    })
    gallery.vm.$emit('duplicate-record', record)
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [expect.objectContaining({ kind: 'CREATE' })]
      })
    )

    fakeApi.commitChangeSet.mockClear()
    gallery.vm.$emit('delete-record', record)
    await flushPromises()
    expect(fakeApi.commitChangeSet).toHaveBeenCalledWith(
      base.baseId,
      table.tableId,
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            kind: 'DELETE',
            recordId: 'rec_1',
            expectedVersion: 1
          })
        ]
      })
    )

    inspector.clearRecord()
    await nextTick()
    gallery.vm.$emit('create-record')
    await nextTick()
    expect(inspector.creatingRecord).toBe(true)
    expect(inspector.selectedRecordId).toBeNull()

    inspector.openRecord('rec_1')
    inspector.setRecordDirty(true)
    gallery.vm.$emit('create-record')
    await nextTick()
    expect(inspector.pendingNavigation).toMatchObject({ mode: 'create' })
    expect(inspector.creatingRecord).toBe(false)
    expect(inspector.recordDirty).toBe(true)
    inspector.confirmPendingNavigation()
    await nextTick()
    expect(inspector.pendingNavigation).toBeNull()
    expect(inspector.creatingRecord).toBe(true)
    expect(inspector.recordDirty).toBe(false)
    wrapper.unmount()
  })
})

describe('RecordsWorkspaceView Gallery selected record propagation', () => {
  it('passes inspector.selectedRecordId to GalleryView and clears it when deselected', async () => {
    const { records, wrapper } = await mountWorkspace([])
    const inspector = useInspectorStore()
    await records.setViewType('gallery')
    await flushPromises()
    const gallery = () => wrapper.findComponent({ name: 'GalleryView' })
    expect(gallery().props('selectedRecordId')).toBeNull()

    inspector.openRecord('rec_1')
    await nextTick()
    expect(gallery().props('selectedRecordId')).toBe('rec_1')

    inspector.openRecord('rec_2')
    await nextTick()
    expect(gallery().props('selectedRecordId')).toBe('rec_2')

    inspector.clearRecord()
    await nextTick()
    expect(gallery().props('selectedRecordId')).toBeNull()
    wrapper.unmount()
  })
})
