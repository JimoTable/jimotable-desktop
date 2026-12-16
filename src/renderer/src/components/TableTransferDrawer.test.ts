// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type DOMWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import type { BaseSchemaSnapshot, CatalogField } from '@shared/catalog/catalog-types'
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
    getBaseSchema: vi.fn(),
    createTable: vi.fn(),
    purgeTable: vi.fn()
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

function mountDrawer(props: Record<string, unknown> = {}) {
  return mount(TableTransferDrawer, {
    props: { visible: true, ...props },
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
      valueMode: 'display',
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
    expect(payload.valueMode).toBe('display')
    expect(payload.fieldIds).toEqual(['fld_title', 'fld_count'])
    wrapper.unmount()
  })

  it('always sends the current view visible columns in view order even without hidden columns', async () => {
    const records = useRecordsStore()
    records.hiddenFieldIds = []
    records.fieldOrder = ['fld_count', 'fld_title', 'fld_hidden']
    const wrapper = mountDrawer()
    expect(wrapper.find('.checkbox-row input').attributes('disabled')).toBeUndefined()
    await wrapper.find('[aria-label="导出当前表"]').trigger('click')
    await flushPromises()

    const payload = fakeApi.exportTabular.mock.calls[0]?.[0] as Record<string, unknown>
    expect(payload.fieldIds).toEqual(['fld_count', 'fld_title', 'fld_hidden'])
    wrapper.unmount()
  })

  it('exports selected records in display order with current sorts', async () => {
    const records = useRecordsStore()
    records.selectedRecordIds = ['rec_2', 'rec_1']
    const wrapper = mountDrawer()
    const selectedButton = buttonByText(wrapper, '已选记录（2 条）')
    expect(selectedButton.attributes('disabled')).toBeUndefined()
    await selectedButton.trigger('click')
    await wrapper.find('[aria-label="导出当前表"]').trigger('click')
    await flushPromises()

    const payload = fakeApi.exportTabular.mock.calls[0]?.[0] as Record<string, unknown>
    expect(payload).toMatchObject({
      baseId: 'base_1',
      tableId: 'tbl_1',
      format: 'xlsx',
      valueMode: 'display',
      recordIds: ['rec_2', 'rec_1'],
      query: { sorts: [{ fieldId: 'fld_count', direction: 'DESC' }] },
      fieldIds: ['fld_title', 'fld_count']
    })
    expect(payload).not.toHaveProperty('filter')
    wrapper.unmount()
  })

  it('defaults to display values for every export scope and sends raw when unchecked', async () => {
    const records = useRecordsStore()
    records.selectedRecordIds = ['rec_1']
    const wrapper = mountDrawer()
    const displayCheckbox = wrapper.find('.export-display-values-input')
    expect(displayCheckbox.exists()).toBe(true)
    expect((displayCheckbox.element as HTMLInputElement).checked).toBe(true)
    expect(wrapper.text()).toContain(
      '按显示值导出（单选/多选/关联/附件导出可读名称，取消勾选导出原始库值）'
    )

    await wrapper.find('[aria-label="导出当前表"]').trigger('click')
    await flushPromises()
    expect(fakeApi.exportTabular.mock.calls.at(-1)?.[0]).toMatchObject({
      valueMode: 'display'
    })

    await buttonByText(wrapper, '已选记录（1 条）').trigger('click')
    await wrapper.find('[aria-label="导出当前表"]').trigger('click')
    await flushPromises()
    expect(fakeApi.exportTabular.mock.calls.at(-1)?.[0]).toMatchObject({
      valueMode: 'display'
    })

    await buttonByText(wrapper, '全表所有记录').trigger('click')
    await wrapper.find('[aria-label="导出当前表"]').trigger('click')
    await flushPromises()
    expect(fakeApi.exportTabular.mock.calls.at(-1)?.[0]).toMatchObject({
      valueMode: 'display'
    })

    await displayCheckbox.setValue(false)
    await wrapper.find('[aria-label="导出当前表"]').trigger('click')
    await flushPromises()
    expect(fakeApi.exportTabular.mock.calls.at(-1)?.[0]).toMatchObject({
      valueMode: 'raw'
    })
    wrapper.unmount()
  })

  it('honours initialExportScope=selected and falls back to filtered when selection clears', async () => {
    const records = useRecordsStore()
    records.selectedRecordIds = ['rec_1']
    const wrapper = mountDrawer({
      initialTab: 'export',
      initialExportScope: 'selected'
    })
    await nextTick()
    expect(buttonByText(wrapper, '已选记录（1 条）').classes()).toContain('active')
    expect(buttonByText(wrapper, '已选记录（1 条）').attributes('disabled')).toBeUndefined()

    records.selectedRecordIds = []
    await nextTick()
    expect(buttonByText(wrapper, '已选记录（0 条）').attributes('disabled')).toBeDefined()
    expect(buttonByText(wrapper, '当前筛选结果').classes()).toContain('active')
    wrapper.unmount()

    const emptyWrapper = mountDrawer({
      initialTab: 'export',
      initialExportScope: 'selected'
    })
    await nextTick()
    expect(buttonByText(emptyWrapper, '当前筛选结果').classes()).toContain('active')
    emptyWrapper.unmount()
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

describe('TableTransferDrawer import into new field types and new tables', () => {
  it('infers types for unmatched columns, offers all creatable types and keeps manual overrides', async () => {
    fakeApi.previewTabularImport.mockResolvedValue({
      headers: ['标题', '库存', '日期'],
      sampleRows: [{ 标题: 'A', 库存: '12', 日期: '2026-05-01' }],
      totalRowsEstimate: 1
    })
    fakeApi.executeTabularImport.mockResolvedValue({
      insertedCount: 1,
      updatedCount: 0,
      createdFieldIds: []
    })
    const wrapper = mountDrawer()
    await buttonByText(wrapper, '导入').trigger('click')
    const input = wrapper.find('input[type="file"]')
    attachFile(input, 'data.csv')
    await input.trigger('change')
    await flushPromises()

    await buttonByText(wrapper, '为未匹配列新建字段').trigger('click')
    await nextTick()
    const typeSelects = wrapper.findAll('.mapping-field-type')
    expect(typeSelects).toHaveLength(2)
    const firstTypeValue = (typeSelects[0]?.element as HTMLSelectElement | undefined)?.value
    const secondTypeValue = (typeSelects[1]?.element as HTMLSelectElement | undefined)?.value
    expect(firstTypeValue).toBe('integer')
    expect(secondTypeValue).toBe('date')
    expect(typeSelects[0]?.findAll('option')).toHaveLength(12)

    await typeSelects[0]?.setValue('decimal')
    const overriddenType = (
      wrapper.findAll('.mapping-field-type')[0]?.element as HTMLSelectElement | undefined
    )?.value
    expect(overriddenType).toBe('decimal')
    await buttonByText(wrapper, '导入 1 行').trigger('click')
    await flushPromises()

    const payload = fakeApi.executeTabularImport.mock.calls[0]?.[0] as {
      mappings: Array<{
        sourceHeader: string
        targetFieldId?: string | null
        createField?: { displayName: string; fieldType: string }
      }>
    }
    expect(payload.mappings).toHaveLength(3)
    expect(payload.mappings[0]?.targetFieldId).toBe('fld_title')
    expect(payload.mappings[1]?.createField).toEqual({
      displayName: '库存',
      fieldType: 'decimal'
    })
    expect(payload.mappings[2]?.createField).toEqual({
      displayName: '日期',
      fieldType: 'date'
    })
    wrapper.unmount()
  })

  it('infers and populates createField when selecting new field from the mapping select', async () => {
    fakeApi.previewTabularImport.mockResolvedValue({
      headers: ['标题', '金额'],
      sampleRows: [{ 标题: 'A', 金额: '12.5' }],
      totalRowsEstimate: 1
    })
    const wrapper = mountDrawer()
    await buttonByText(wrapper, '导入').trigger('click')
    const input = wrapper.find('input[type="file"]')
    attachFile(input, 'money.csv')
    await input.trigger('change')
    await flushPromises()

    const rows = wrapper.findAll('.mapping-row')
    expect(rows).toHaveLength(2)
    const unmatchedSelect = rows[1]?.find('select')
    expect(unmatchedSelect?.exists()).toBe(true)
    await unmatchedSelect?.setValue('__create__')
    await nextTick()
    const typeSelect = wrapper.find('.mapping-field-type')
    expect(typeSelect.exists()).toBe(true)
    expect((typeSelect.element as HTMLSelectElement).value).toBe('decimal')
    expect(
      (wrapper.find('.mapping-field-name').element as HTMLInputElement).value
    ).toBe('金额')
    wrapper.unmount()
  })

  it('imports as a new table even when the base has no tables and maps created field ids', async () => {
    const workspace = useWorkspaceStore()
    const records = useRecordsStore()
    workspace.activeTableId = null
    workspace.schema = { ...schema, tables: [], fieldsByTableId: {} }
    records.records = []

    const newTable = {
      ...schema.tables[0]!,
      tableId: 'tbl_new',
      displayName: '订单数据'
    }
    const newTitleField: CatalogField = {
      ...fields[0]!,
      fieldId: 'fld_new_title',
      tableId: 'tbl_new',
      displayName: '标题',
      ordinal: 0
    }
    const newAmountField: CatalogField = {
      ...fields[1]!,
      fieldId: 'fld_new_amount',
      tableId: 'tbl_new',
      displayName: '金额',
      fieldType: 'decimal',
      ordinal: 1,
      definition: { type: 'decimal', config: {}, nullable: true, defaultValue: null }
    }
    const createdSchema = {
      ...schema,
      tables: [newTable],
      fieldsByTableId: { tbl_new: [newTitleField, newAmountField] }
    }
    fakeApi.getBaseSchema.mockResolvedValue(createdSchema)
    fakeApi.createTable.mockResolvedValue(newTable)
    fakeApi.purgeTable.mockResolvedValue(undefined)
    fakeApi.previewTabularImport.mockResolvedValue({
      headers: ['标题', '金额'],
      sampleRows: [{ 标题: '订单 A', 金额: '12.5' }],
      totalRowsEstimate: 1
    })
    fakeApi.executeTabularImport.mockResolvedValue({
      insertedCount: 1,
      updatedCount: 0,
      createdFieldIds: []
    })

    const wrapper = mountDrawer()
    await buttonByText(wrapper, '导入').trigger('click')
    expect(buttonByText(wrapper, '导入到当前表').attributes('disabled')).toBeDefined()
    await buttonByText(wrapper, '以此文件新建数据表').trigger('click')
    await nextTick()

    const input = wrapper.find('input[type="file"]')
    attachFile(input, '订单数据.csv')
    await input.trigger('change')
    await flushPromises()

    expect((wrapper.find('.new-table-input').element as HTMLInputElement).value).toBe('订单数据')
    expect(wrapper.find('.upsert-row').exists()).toBe(false)
    const typeSelects = wrapper.findAll('.mapping-field-type')
    expect(typeSelects).toHaveLength(2)
    const firstType = (typeSelects[0]?.element as HTMLSelectElement | undefined)?.value
    const secondType = (typeSelects[1]?.element as HTMLSelectElement | undefined)?.value
    expect(firstType).toBe('short_text')
    expect(secondType).toBe('decimal')

    await buttonByText(wrapper, '新建数据表并导入 1 行').trigger('click')
    await flushPromises()

    expect(fakeApi.createTable).toHaveBeenCalledWith({
      baseId: 'base_1',
      displayName: '订单数据',
      initialFields: []
    })
    expect(fakeApi.executeTabularImport).toHaveBeenCalledWith(
      expect.objectContaining({
        baseId: 'base_1',
        tableId: 'tbl_new',
        format: 'csv',
        mappings: [
          {
            sourceHeader: '标题',
            targetFieldId: null,
            createField: { displayName: '标题', fieldType: 'short_text' }
          },
          {
            sourceHeader: '金额',
            targetFieldId: null,
            createField: { displayName: '金额', fieldType: 'decimal' }
          }
        ]
      })
    )
    const importPayload = fakeApi.executeTabularImport.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >
    expect(importPayload).not.toHaveProperty('upsertUniqueFieldId')
    expect(workspace.activeTableId).toBe('tbl_new')
    expect(wrapper.text()).toContain('新建数据表「订单数据」')
    expect(wrapper.text()).toContain('导入完成')
    wrapper.unmount()
  })



  it('selects and announces the created table when the Base already has another active table', async () => {
    const workspace = useWorkspaceStore()
    const newTable = {
      ...schema.tables[0]!,
      tableId: 'tbl_new_existing_base',
      displayName: '新表'
    }
    const newField: CatalogField = {
      ...fields[0]!,
      fieldId: 'fld_new_title',
      tableId: newTable.tableId,
      displayName: '标题'
    }
    fakeApi.getBaseSchema.mockResolvedValue({
      ...schema,
      tables: [schema.tables[0]!, newTable],
      fieldsByTableId: {
        tbl_1: fields,
        [newTable.tableId]: [newField]
      }
    })
    fakeApi.createTable.mockResolvedValue(newTable)
    fakeApi.previewTabularImport.mockResolvedValue({
      headers: ['标题'],
      sampleRows: [{ 标题: '订单 A' }],
      totalRowsEstimate: 1
    })
    fakeApi.executeTabularImport.mockResolvedValue({
      insertedCount: 1,
      updatedCount: 0,
      createdFieldIds: []
    })

    const wrapper = mountDrawer()
    await buttonByText(wrapper, '导入').trigger('click')
    await buttonByText(wrapper, '以此文件新建数据表').trigger('click')
    await nextTick()
    const input = wrapper.find('input[type="file"]')
    attachFile(input, '新表.csv')
    await input.trigger('change')
    await flushPromises()
    await buttonByText(wrapper, '新建数据表并导入 1 行').trigger('click')
    await flushPromises()

    expect(workspace.activeBaseId).toBe('base_1')
    expect(workspace.activeTableId).toBe('tbl_new_existing_base')
    expect(wrapper.text()).toContain('新建数据表「新表」')
    expect(wrapper.text()).toContain('导入完成')
    wrapper.unmount()
  })

  it('does not select the created table when Base navigation happens during the final schema refresh', async () => {
    const workspace = useWorkspaceStore()
    workspace.activeTableId = null
    workspace.schema = { ...schema, tables: [], fieldsByTableId: {} }

    const newTable = {
      ...schema.tables[0]!,
      tableId: 'tbl_new',
      displayName: '订单数据'
    }
    const newField: CatalogField = {
      ...fields[0]!,
      fieldId: 'fld_new_title',
      tableId: 'tbl_new',
      displayName: '标题'
    }
    const createdSchema = {
      ...schema,
      tables: [newTable],
      fieldsByTableId: { tbl_new: [newField] }
    }
    const finalRefresh = deferred<BaseSchemaSnapshot>()
    const base2Schema = {
      ...schema,
      base: { ...schema.base, baseId: 'base_2' },
      tables: [
        {
          ...schema.tables[0]!,
          tableId: 'tbl_b2',
          baseId: 'base_2',
          displayName: '表 B'
        }
      ],
      fieldsByTableId: {
        tbl_b2: fields.map((field) => ({ ...field, baseId: 'base_2', tableId: 'tbl_b2' }))
      }
    }
    fakeApi.getBaseSchema
      .mockReturnValueOnce(finalRefresh.promise)
      .mockResolvedValue(base2Schema)
    fakeApi.createTable.mockResolvedValue(newTable)
    fakeApi.purgeTable.mockResolvedValue(undefined)
    fakeApi.previewTabularImport.mockResolvedValue({
      headers: ['标题'],
      sampleRows: [{ 标题: '订单 A' }],
      totalRowsEstimate: 1
    })
    fakeApi.executeTabularImport.mockResolvedValue({
      insertedCount: 1,
      updatedCount: 0,
      createdFieldIds: []
    })

    const wrapper = mountDrawer()
    await buttonByText(wrapper, '导入').trigger('click')
    await buttonByText(wrapper, '以此文件新建数据表').trigger('click')
    await nextTick()
    const input = wrapper.find('input[type="file"]')
    attachFile(input, '订单数据.csv')
    await input.trigger('change')
    await flushPromises()
    await buttonByText(wrapper, '新建数据表并导入 1 行').trigger('click')
    await flushPromises()
    expect(fakeApi.getBaseSchema).toHaveBeenCalledTimes(1)

    await workspace.selectBase('base_2')
    await nextTick()
    expect(workspace.activeBaseId).toBe('base_2')

    finalRefresh.resolve(createdSchema)
    await flushPromises()

    expect(workspace.activeBaseId).toBe('base_2')
    expect(workspace.activeTableId).toBe('tbl_b2')
    expect(workspace.schema?.base.baseId).toBe('base_2')
    expect(wrapper.text()).not.toContain('新建数据表「订单数据」')
    expect(fakeApi.queryRecords).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does not restore the original table when Base navigation happens during rollback refresh', async () => {
    const workspace = useWorkspaceStore()
    const newTable = {
      ...schema.tables[0]!,
      tableId: 'tbl_new_fail',
      displayName: '失败表'
    }
    const rollbackRefresh = deferred<BaseSchemaSnapshot>()
    const base2Schema = {
      ...schema,
      base: { ...schema.base, baseId: 'base_2' },
      tables: [
        {
          ...schema.tables[0]!,
          tableId: 'tbl_b2',
          baseId: 'base_2',
          displayName: '表 B'
        }
      ],
      fieldsByTableId: {
        tbl_b2: fields.map((field) => ({ ...field, baseId: 'base_2', tableId: 'tbl_b2' }))
      }
    }
    fakeApi.getBaseSchema
      .mockReturnValueOnce(rollbackRefresh.promise)
      .mockResolvedValue(base2Schema)
    fakeApi.createTable.mockResolvedValue(newTable)
    fakeApi.purgeTable.mockResolvedValue(undefined)
    fakeApi.previewTabularImport.mockResolvedValue({
      headers: ['标题'],
      sampleRows: [{ 标题: 'A' }],
      totalRowsEstimate: 1
    })
    fakeApi.executeTabularImport.mockRejectedValue(new Error('导入失败'))

    const wrapper = mountDrawer()
    await buttonByText(wrapper, '导入').trigger('click')
    await buttonByText(wrapper, '以此文件新建数据表').trigger('click')
    await nextTick()
    const input = wrapper.find('input[type="file"]')
    attachFile(input, '失败.csv')
    await input.trigger('change')
    await flushPromises()
    await buttonByText(wrapper, '新建数据表并导入 1 行').trigger('click')
    await flushPromises()
    expect(fakeApi.purgeTable).toHaveBeenCalledWith('base_1', 'tbl_new_fail')
    expect(fakeApi.getBaseSchema).toHaveBeenCalledTimes(1)

    await workspace.selectBase('base_2')
    await nextTick()
    expect(workspace.activeBaseId).toBe('base_2')

    rollbackRefresh.resolve(schema)
    await flushPromises()

    expect(workspace.activeBaseId).toBe('base_2')
    expect(workspace.activeTableId).toBe('tbl_b2')
    expect(workspace.schema?.base.baseId).toBe('base_2')
    expect(wrapper.text()).not.toContain('导入失败')
    wrapper.unmount()
  })

  it('rolls back a newly created table when the import fails', async () => {
    const workspace = useWorkspaceStore()
    workspace.activeTableId = null
    workspace.schema = { ...schema, tables: [], fieldsByTableId: {} }
    const newTable = {
      ...schema.tables[0]!,
      tableId: 'tbl_new_fail',
      displayName: '失败表'
    }
    const createdSchema = {
      ...schema,
      tables: [newTable],
      fieldsByTableId: {
        tbl_new_fail: [
          { ...fields[0]!, fieldId: 'fld_new_title', tableId: 'tbl_new_fail' }
        ]
      }
    }
    fakeApi.getBaseSchema.mockResolvedValue(createdSchema)
    fakeApi.createTable.mockResolvedValue(newTable)
    fakeApi.purgeTable.mockResolvedValue(undefined)
    fakeApi.previewTabularImport.mockResolvedValue({
      headers: ['标题'],
      sampleRows: [{ 标题: 'A' }],
      totalRowsEstimate: 1
    })
    fakeApi.executeTabularImport.mockRejectedValue(new Error('导入失败'))

    const wrapper = mountDrawer()
    await buttonByText(wrapper, '导入').trigger('click')
    await buttonByText(wrapper, '以此文件新建数据表').trigger('click')
    await nextTick()
    const input = wrapper.find('input[type="file"]')
    attachFile(input, '失败.csv')
    await input.trigger('change')
    await flushPromises()
    expect((wrapper.find('.new-table-input').element as HTMLInputElement).value).toBe('失败')

    await buttonByText(wrapper, '新建数据表并导入 1 行').trigger('click')
    await flushPromises()

    expect(fakeApi.purgeTable).toHaveBeenCalledWith('base_1', 'tbl_new_fail')
    expect(wrapper.text()).toContain('导入失败')
    expect(workspace.activeTableId).toBeNull()
    wrapper.unmount()
  })
})
