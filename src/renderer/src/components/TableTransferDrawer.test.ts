// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type DOMWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import type { CatalogField } from '@shared/catalog/catalog-types'
import TableTransferDrawer from './TableTransferDrawer.vue'
import { useRecordsStore } from '../stores/records-store'
import { useWorkspaceStore } from '../stores/workspace-store'

const now = '2026-01-01T00:00:00.000Z'

const fields: CatalogField[] = [
  {
    fieldId: 'fld_title',
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName: '标题',
    fieldType: 'short_text',
    ordinal: 0,
    unique: false,
    definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null },
    createdAt: now,
    updatedAt: now
  },
  {
    fieldId: 'fld_count',
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName: '数量',
    fieldType: 'integer',
    ordinal: 1,
    unique: false,
    definition: { type: 'integer', config: {}, nullable: true, defaultValue: null },
    createdAt: now,
    updatedAt: now
  },
  {
    fieldId: 'fld_hidden',
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName: '内部备注',
    fieldType: 'short_text',
    ordinal: 2,
    unique: false,
    definition: { type: 'short_text', config: {}, nullable: true, defaultValue: null },
    createdAt: now,
    updatedAt: now
  }
]

const { fakeApi } = vi.hoisted(() => ({
  fakeApi: {
    previewTabularImport: vi.fn(),
    executeTabularImport: vi.fn(),
    exportTabular: vi.fn(),
    queryRecords: vi.fn(),
    listViews: vi.fn(),
    getBaseSchema: vi.fn()
  }
}))

vi.mock('../api/runtime-transport', () => ({ runtimeApi: fakeApi }))

const DrawerStub = defineComponent({
  name: 'ADrawer',
  props: { visible: Boolean, width: Number, title: String },
  emits: ['update:visible'],
  setup(props, { slots }) {
    return () => (props.visible ? h('div', { class: 'drawer-stub' }, slots.default?.()) : null)
  }
})

const ButtonStub = defineComponent({
  name: 'AButton',
  props: { disabled: Boolean, loading: Boolean },
  emits: ['click'],
  setup(props, { slots, emit }) {
    return () =>
      h(
        'button',
        {
          disabled: props.disabled,
          onClick: () => emit('click')
        },
        slots.default?.()
      )
  }
})

const AlertStub = defineComponent({
  name: 'AAlert',
  setup(_, { slots }) {
    return () => h('div', { class: 'alert-stub' }, slots.default?.())
  }
})

const SelectStub = defineComponent({
  name: 'ASelect',
  props: {
    modelValue: { type: [String, Array, Number], default: undefined },
    options: { type: Array, default: () => [] }
  },
  emits: ['change', 'update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h(
        'select',
        {
          value: props.modelValue,
          onChange: (event: Event) => {
            const value = (event.target as HTMLSelectElement).value
            emit('update:modelValue', value)
            emit('change', value)
          }
        },
        (props.options as Array<{ label: string; value: string }>).map((option) =>
          h('option', { value: option.value }, option.label)
        )
      )
  }
})

const globalComponents = {
  'a-drawer': DrawerStub,
  'a-button': ButtonStub,
  'a-alert': AlertStub,
  'a-select': SelectStub,
  ADrawer: DrawerStub,
  AButton: ButtonStub,
  AAlert: AlertStub,
  ASelect: SelectStub
}

function mountDrawer() {
  return mount(TableTransferDrawer, {
    props: { visible: true },
    global: { components: globalComponents }
  })
}

function buttonByText(wrapper: ReturnType<typeof mountDrawer>, text: string) {
  const button = wrapper.findAll('button').find((candidate) => candidate.text().includes(text))
  if (!button) {
    throw new Error(`button not found: ${text}`)
  }
  return button
}

interface PreviewResult {
  headers: string[]
  sampleRows: Record<string, string>[]
  totalRowsEstimate: number
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function attachFile(input: DOMWrapper<Element>, name: string): void {
  const bytes = new TextEncoder().encode('标题,数量\nA,1\n')
  const file = new File([bytes], name, { type: 'text/csv' })
  Object.defineProperty(file, 'arrayBuffer', {
    configurable: true,
    value: () => Promise.resolve(bytes.buffer)
  })
  Object.defineProperty(input.element, 'files', {
    configurable: true,
    value: [file]
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  for (const mock of Object.values(fakeApi)) {
    mock.mockReset()
  }
  fakeApi.previewTabularImport.mockResolvedValue({
    headers: ['标题', '数量'],
    sampleRows: [{ 标题: 'A', 数量: '1' }],
    totalRowsEstimate: 1
  })
  fakeApi.executeTabularImport.mockResolvedValue({
    insertedCount: 1,
    updatedCount: 0,
    createdFieldIds: []
  })
  fakeApi.exportTabular.mockResolvedValue({
    fileName: '表.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    bytesBase64: 'eA==',
    rowCount: 3
  })
  fakeApi.queryRecords.mockResolvedValue({
    records: [],
    totalCount: 0,
    limit: 100,
    offset: 0,
    hasMore: false,
    groupBuckets: []
  })
  fakeApi.listViews.mockResolvedValue([])

  const schema = {
    base: {
      baseId: 'base_1',
      displayName: '测试',
      schemaVersion: 1,
      createdAt: now,
      updatedAt: now
    },
    tables: [
      {
        tableId: 'tbl_1',
        baseId: 'base_1',
        displayName: '表',
        displayOrder: 0,
        schemaVersion: 1,
        deletedAt: null,
        createdAt: now,
        updatedAt: now
      }
    ],
    fieldsByTableId: { tbl_1: fields }
  }
  fakeApi.getBaseSchema.mockResolvedValue(schema)

  const workspace = useWorkspaceStore()
  workspace.activeBaseId = 'base_1'
  workspace.activeTableId = 'tbl_1'
  workspace.schema = schema

  const records = useRecordsStore()
  records.totalCount = 5
  records.filter = {
    kind: 'predicate',
    fieldId: 'fld_title',
    operator: 'CONTAINS',
    value: { type: 'STRING', value: 'A' }
  }
  records.searchKeyword = 'abc'
  records.sorts = [{ fieldId: 'fld_count', direction: 'DESC' }]
  records.hiddenFieldIds = ['fld_hidden']

  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:mock'),
    revokeObjectURL: vi.fn()
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})

describe('TableTransferDrawer export', () => {
  it('exports the filtered result with only the visible columns', async () => {
    const wrapper = mountDrawer()
    expect(wrapper.find('.drawer-tab.active').text()).toBe('导出')

    await wrapper.find('[aria-label="导出当前表"]').trigger('click')
    await flushPromises()

    expect(fakeApi.exportTabular).toHaveBeenCalledTimes(1)
    expect(fakeApi.exportTabular).toHaveBeenCalledWith({
      baseId: 'base_1',
      tableId: 'tbl_1',
      format: 'xlsx',
      query: {
        filter: {
          kind: 'predicate',
          fieldId: 'fld_title',
          operator: 'CONTAINS',
          value: { type: 'STRING', value: 'A' }
        },
        searchKeyword: 'abc',
        sorts: [{ fieldId: 'fld_count', direction: 'DESC' }]
      },
      fieldIds: ['fld_title', 'fld_count']
    })
    expect(wrapper.text()).toContain('已导出 3 条记录')
    expect(wrapper.text()).toContain('表.xlsx')
    wrapper.unmount()
  })

  it('exports the whole table without a query and honours the format toggle', async () => {
    const wrapper = mountDrawer()
    await buttonByText(wrapper, '全表所有记录').trigger('click')
    await buttonByText(wrapper, 'CSV').trigger('click')
    await wrapper.find('[aria-label="导出当前表"]').trigger('click')
    await flushPromises()

    const payload = fakeApi.exportTabular.mock.calls[0]?.[0] as Record<string, unknown>
    expect(payload).not.toHaveProperty('query')
    expect(payload.format).toBe('csv')
    expect(payload.fieldIds).toEqual(['fld_title', 'fld_count'])
    wrapper.unmount()
  })

  it('omits fieldIds when no column is hidden', async () => {
    const records = useRecordsStore()
    records.hiddenFieldIds = []
    const wrapper = mountDrawer()
    await wrapper.find('[aria-label="导出当前表"]').trigger('click')
    await flushPromises()

    const payload = fakeApi.exportTabular.mock.calls[0]?.[0] as Record<string, unknown>
    expect(payload).not.toHaveProperty('fieldIds')
    expect(wrapper.find('.checkbox-row input').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('blocks visible-only export when every column is hidden', async () => {
    const records = useRecordsStore()
    records.hiddenFieldIds = ['fld_title', 'fld_count', 'fld_hidden']
    const wrapper = mountDrawer()

    expect(wrapper.text()).toContain('所有列均已隐藏')
    const exportButton = wrapper.find('[aria-label="导出当前表"]')
    expect(exportButton.attributes('disabled')).toBeDefined()
    await exportButton.trigger('click')
    await flushPromises()
    expect(fakeApi.exportTabular).not.toHaveBeenCalled()

    await wrapper.find('.checkbox-row input').setValue(false)
    await wrapper.find('[aria-label="导出当前表"]').trigger('click')
    await flushPromises()
    const payload = fakeApi.exportTabular.mock.calls[0]?.[0] as Record<string, unknown>
    expect(payload).not.toHaveProperty('fieldIds')
    wrapper.unmount()
  })
})

describe('TableTransferDrawer import', () => {
  it('previews and imports the whole file through the backend API', async () => {
    const wrapper = mountDrawer()
    await buttonByText(wrapper, '导入').trigger('click')

    const input = wrapper.find('input[type="file"]')
    const bytes = new TextEncoder().encode('标题,数量\nA,1\n')
    const file = new File([bytes], 'records.csv', { type: 'text/csv' })
    Object.defineProperty(file, 'arrayBuffer', {
      configurable: true,
      value: () => Promise.resolve(bytes.buffer)
    })
    Object.defineProperty(input.element, 'files', {
      configurable: true,
      value: [file]
    })
    await input.trigger('change')
    await flushPromises()

    expect(fakeApi.previewTabularImport).toHaveBeenCalledWith('csv', expect.any(String))
    const importButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('导入 1 行'))
    expect(importButton).toBeDefined()
    await importButton?.trigger('click')
    await flushPromises()

    expect(fakeApi.executeTabularImport).toHaveBeenCalledTimes(1)
    expect(fakeApi.executeTabularImport).toHaveBeenCalledWith({
      baseId: 'base_1',
      tableId: 'tbl_1',
      format: 'csv',
      fileBytesBase64: expect.any(String),
      mappings: [
        { sourceHeader: '标题', targetFieldId: 'fld_title' },
        { sourceHeader: '数量', targetFieldId: 'fld_count' }
      ],
      upsertUniqueFieldId: undefined
    })
    expect(wrapper.text()).toContain('导入完成')
    wrapper.unmount()
  })
})

describe('TableTransferDrawer async races', () => {
  it('ignores a preview that resolves after the active table changed', async () => {
    const pending = deferred<PreviewResult>()
    fakeApi.previewTabularImport.mockReturnValueOnce(pending.promise)
    const wrapper = mountDrawer()
    await buttonByText(wrapper, '导入').trigger('click')

    const input = wrapper.find('input[type="file"]')
    attachFile(input, 'records-A.csv')
    await input.trigger('change')
    await nextTick()

    const workspace = useWorkspaceStore()
    workspace.activeTableId = 'tbl_2'
    await nextTick()

    pending.resolve({
      headers: ['标题'],
      sampleRows: [{ 标题: 'A' }],
      totalRowsEstimate: 1
    })
    await flushPromises()

    expect(wrapper.text()).not.toContain('已解析')
    expect(wrapper.findAll('.mapping-row')).toHaveLength(0)
    wrapper.unmount()
  })

  it('keeps only the latest preview when two previews resolve out of order', async () => {
    const first = deferred<PreviewResult>()
    const second = deferred<PreviewResult>()
    fakeApi.previewTabularImport
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const wrapper = mountDrawer()
    await buttonByText(wrapper, '导入').trigger('click')

    const input = wrapper.find('input[type="file"]')
    attachFile(input, 'records-A.csv')
    await input.trigger('change')
    await nextTick()
    attachFile(input, 'records-B.csv')
    await input.trigger('change')
    await nextTick()

    second.resolve({
      headers: ['B列'],
      sampleRows: [{ B列: '2' }],
      totalRowsEstimate: 2
    })
    await flushPromises()
    first.resolve({
      headers: ['A列'],
      sampleRows: [{ A列: '1' }],
      totalRowsEstimate: 1
    })
    await flushPromises()

    expect(wrapper.text()).toContain('records-B.csv')
    expect(wrapper.text()).not.toContain('records-A.csv')
    const rows = wrapper.findAll('.mapping-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.text()).toContain('B列')
    expect(wrapper.text()).toContain('已解析 2 行')
    wrapper.unmount()
  })
})
