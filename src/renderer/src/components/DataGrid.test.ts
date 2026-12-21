// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { Select } from '@arco-design/web-vue'
import type { CatalogField } from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'
import DataGrid from './DataGrid.vue'
import dataGridSource from './DataGrid.vue?raw'
import {
  declarationsOf,
  findRuleBody,
  readRepoSource,
  scopedStyleOf
} from '../styles/style-rule-inspector.test-helper'

const now = '2026-01-01T00:00:00.000Z'

function field(fieldId: string, displayName: string): CatalogField {
  return {
    fieldId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName,
    fieldType: 'short_text',
    ordinal: 0,
    unique: false,
    definition: { type: 'short_text', config: {}, nullable: true, defaultValue: null },
    createdAt: now,
    updatedAt: now
  }
}

const fields = [field('fld_title', '标题'), field('fld_note', '备注')]
const records: DataRecord[] = [
  {
    id: 'rec_1',
    version: 1,
    fields: { fld_title: '第一行', fld_note: 'A' },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  },
  {
    id: 'rec_2',
    version: 1,
    fields: { fld_title: '第二行', fld_note: 'B' },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }
]

const SlotStub = { template: '<div><slot /></div>' }
const SwitchStub = { template: '<button class="stub-switch"></button>' }
const TagStub = { template: '<span><slot /></span>' }
const SelectStub = defineComponent({
  name: 'ASelect',
  props: {
    modelValue: { type: [String, Array], default: undefined },
    options: { type: Array, default: () => [] },
    multiple: { type: Boolean, default: false }
  },
  emits: ['change', 'popupVisibleChange', 'clear'],
  setup(props, { emit }) {
    return () =>
      h(
        'select',
        {
          class: 'stub-select',
          multiple: props.multiple,
          onChange: (event: Event) => {
            const target = event.target as HTMLSelectElement
            emit(
              'change',
              props.multiple
                ? Array.from(target.selectedOptions).map((option) => option.value)
                : target.value
            )
          }
        },
        (props.options as Array<{ label: string; value: string }>).map((option) =>
          h('option', { value: option.value }, option.label)
        )
      )
  }
})

function mountGrid(
  listeners: Record<string, unknown> = {},
  selection: {
    fields?: CatalogField[]
    records?: DataRecord[]
    selectedRecordIds?: string[]
  } = {}
) {
  return mount(DataGrid, {
    attachTo: document.body,
    attrs: listeners,
    props: {
      fields: selection.fields ?? fields,
      records: selection.records ?? records,
      hiddenFieldIds: [],
      columnWidths: {},
      allSelected: false,
      selectedRecordIds: selection.selectedRecordIds ?? [],
      offset: 0,
      loading: false
    },
    global: {
      components: {
        'a-dropdown': SlotStub,
        'a-doption': SlotStub,
        'a-menu': SlotStub,
        'a-menu-item': SlotStub,
        'a-switch': SwitchStub,
        'a-tag': TagStub,
        'a-select': SelectStub,
        ADropdown: SlotStub,
        AMenu: SlotStub,
        AMenuItem: SlotStub,
        ASwitch: SwitchStub,
        ATag: TagStub,
        ASelect: SelectStub
      }
    }
  })
}

function numericClipboardFixture(): { revenueField: CatalogField; revenueRecord: DataRecord } {
  const revenueField: CatalogField = {
    ...field('fld_revenue', '年营收（万元）'),
    fieldType: 'integer',
    definition: { type: 'integer', config: {}, nullable: true, defaultValue: null }
  }
  const revenueRecord: DataRecord = {
    ...records[0]!,
    id: 'rec_revenue',
    fields: { fld_revenue: 100 }
  }
  return { revenueField, revenueRecord }
}

interface TestKeyboardEvent {
  defaultPrevented: boolean
}

interface VueEventInvoker {
  (event: unknown): void
  value?: unknown
}

function dispatchTrustedKeydown(element: Element, init: KeyboardEventInit): TestKeyboardEvent {
  let prevented = false
  const event = {
    key: init.key ?? '',
    code: init.code ?? '',
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    isComposing: false,
    keyCode: 0,
    target: element,
    currentTarget: element,
    get defaultPrevented(): boolean {
      return prevented
    },
    preventDefault: () => {
      prevented = true
    },
    stopPropagation: () => {},
    stopImmediatePropagation: () => {}
  }
  Object.defineProperty(event, 'isTrusted', { configurable: true, value: true })
  const invokersSymbol = Object.getOwnPropertySymbols(element).find(
    (symbol) => symbol.description === '_vei'
  )
  const invokers = invokersSymbol
    ? (element as unknown as Record<symbol, Record<string, VueEventInvoker>>)[invokersSymbol]
    : undefined
  const invoker = invokers?.onKeydown
  if (!invoker) {
    throw new Error('DataGrid keydown handler is not attached')
  }
  invoker(event)
  return event
}

function waitForClipboardFallbackTimer(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function createDeferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createClipboardEvent(type: 'copy' | 'paste', text = ''): ClipboardEvent {
  const event: Event =
    typeof ClipboardEvent === 'function'
      ? new ClipboardEvent(type, { bubbles: true, cancelable: true })
      : new Event(type, { bubbles: true, cancelable: true })
  const store = new Map<string, string>()
  if (type === 'paste') {
    store.set('text/plain', text)
  }
  Object.defineProperty(event, 'clipboardData', {
    configurable: true,
    value: {
      setData: vi.fn((format: string, value: string) => {
        store.set(format, value)
      }),
      getData: vi.fn((format: string) => store.get(format) ?? '')
    }
  })
  return event as ClipboardEvent
}

describe('DataGrid keyboard navigation', () => {
  it('moves cell focus with arrow keys and opens details with Space', async () => {
    const openRecord = vi.fn()
    const wrapper = mountGrid({ onOpenRecord: openRecord })
    const cells = wrapper.findAll('.data-cell')
    expect(cells[0]?.attributes('tabindex')).toBe('0')
    expect(cells[1]?.attributes('tabindex')).toBe('-1')

    await cells[0]?.trigger('keydown', { key: 'ArrowRight' })
    await nextTick()
    expect(cells[1]?.attributes('tabindex')).toBe('0')

    await cells[1]?.trigger('keydown', { key: ' ', code: 'Space' })
    expect(openRecord).toHaveBeenCalledWith(records[0])
    wrapper.unmount()
  })

  it('emits select-record for ordinary cell clicks but not checkbox or expand clicks', async () => {
    const selectRecord = vi.fn()
    const wrapper = mountGrid({ onSelectRecord: selectRecord })
    await wrapper.findAll('.data-cell')[0]?.trigger('click')
    expect(selectRecord).toHaveBeenCalledWith(records[0])

    selectRecord.mockClear()
    await wrapper.find('.row-select input').trigger('click')
    expect(selectRecord).not.toHaveBeenCalled()

    await wrapper.find('.expand-button').trigger('click')
    expect(selectRecord).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('enters editing on Enter and focuses the input', async () => {
    const wrapper = mountGrid()
    const cell = wrapper.find('.data-cell')
    await cell.trigger('keydown', { key: 'Enter' })
    await nextTick()
    const input = cell.find('.cell-input')
    expect(input.exists()).toBe(true)
    expect(document.activeElement).toBe(input.element)
    wrapper.unmount()
  })

  it('adjusts column width with arrow keys on the separator', async () => {
    const resizeColumn = vi.fn()
    const wrapper = mountGrid({ onResizeColumn: resizeColumn })
    const resizer = wrapper.find('.column-resizer')
    expect(resizer.attributes('tabindex')).toBe('0')
    await resizer.trigger('keydown', { key: 'ArrowRight' })
    expect(resizeColumn).toHaveBeenCalledWith({ fieldId: fields[0]?.fieldId, width: 176 })
    wrapper.unmount()
  })
})


describe('DataGrid restrained tags', () => {
  it('renders neutral option pills and entity chips instead of colored tags', () => {
    const statusField: CatalogField = {
      ...field('fld_status', '状态'),
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: {
          options: [
            { key: 'todo', label: '待处理', color: 'blue' },
            { key: 'done', label: '已完成', color: 'green' }
          ]
        },
        nullable: true,
        defaultValue: null
      }
    }
    const relationField: CatalogField = {
      ...field('fld_owner', '负责人'),
      fieldType: 'relation',
      definition: {
        type: 'relation',
        config: {
          targetTableId: 'tbl_people',
          labelFieldId: 'fld_name',
          cardinality: 'SINGLE',
          onDelete: 'SET_NULL'
        },
        nullable: true,
        defaultValue: null
      }
    }
    const wrapper = mount(DataGrid, {
      attachTo: document.body,
      props: {
        fields: [statusField, relationField],
        records: [
          {
            id: 'rec_tags',
            version: 1,
            fields: { fld_status: 'todo', fld_owner: 'rec_person' },
            expandedRelations: {
              fld_owner: [{ recordId: 'rec_person', label: '陈敏', deleted: false }]
            },
            createdAt: now,
            updatedAt: now,
            deletedAt: null
          }
        ],
        hiddenFieldIds: [],
        columnWidths: {},
        allSelected: false,
        selectedRecordIds: [],
        offset: 0,
        loading: false
      },
      global: {
        components: {
          'a-dropdown': SlotStub,
          'a-doption': SlotStub,
          'a-menu': SlotStub,
          'a-menu-item': SlotStub,
          'a-switch': SwitchStub,
          'a-tag': TagStub
        }
      }
    })
    const pill = wrapper.find('.jt-option-pill')
    expect(pill.exists()).toBe(true)
    expect(pill.attributes('data-color')).toBe('blue')
    expect(pill.find('.jt-option-dot').exists()).toBe(true)
    expect(wrapper.find('.jt-entity-chip').text()).toContain('陈敏')
    expect(wrapper.text()).not.toContain('rec_person')
    expect(wrapper.find('.arco-tag').exists()).toBe(false)
    wrapper.unmount()
  })
})


describe('DataGrid typed inline editors', () => {
  const selectField: CatalogField = {
    ...field('fld_status', '状态'),
    fieldType: 'single_select',
    definition: {
      type: 'single_select',
      config: {
        options: [{ key: 'todo', label: '待处理', color: 'blue' }]
      },
      nullable: true,
      defaultValue: null
    }
  }
  const multiField: CatalogField = {
    ...field('fld_tags', '标签'),
    fieldType: 'multi_select',
    definition: {
      type: 'multi_select',
      config: {
        options: [
          { key: 'a', label: 'A', color: 'green' },
          { key: 'b', label: 'B', color: 'amber' }
        ]
      },
      nullable: true,
      defaultValue: null
    }
  }
  const dateField: CatalogField = {
    ...field('fld_date', '日期'),
    fieldType: 'date',
    definition: { type: 'date', config: {}, nullable: true, defaultValue: null }
  }
  const typedRecord: DataRecord = {
    id: 'rec_typed',
    version: 1,
    fields: { fld_status: 'todo', fld_tags: ['a'], fld_date: '2026-01-01' },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }

  it('commits a single select immediately', async () => {
    const updateCell = vi.fn()
    const wrapper = mountGrid(
      { onUpdateCell: updateCell },
      { fields: [selectField], records: [typedRecord] }
    )
    await wrapper.find('.data-cell').trigger('dblclick')
    const select = wrapper.find('.stub-select')
    expect(select.exists()).toBe(true)
    await select.setValue('todo')
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_typed',
      fieldId: 'fld_status',
      value: 'todo'
    })
    wrapper.unmount()
  })

  it('commits multi select when the dropdown closes', async () => {
    const updateCell = vi.fn()
    const wrapper = mountGrid(
      { onUpdateCell: updateCell },
      { fields: [multiField], records: [typedRecord] }
    )
    await wrapper.find('.data-cell').trigger('dblclick')
    const select = wrapper.findComponent(SelectStub)
    select.vm.$emit('change', ['a', 'b'])
    await nextTick()
    select.vm.$emit('popupVisibleChange', false)
    await nextTick()
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_typed',
      fieldId: 'fld_tags',
      value: ['a', 'b']
    })
    wrapper.unmount()
  })

  it('uses a native date input and commits the date string', async () => {
    const updateCell = vi.fn()
    const wrapper = mountGrid(
      { onUpdateCell: updateCell },
      { fields: [dateField], records: [typedRecord] }
    )
    await wrapper.find('.data-cell').trigger('dblclick')
    const input = wrapper.find('input[type="date"]')
    expect(input.exists()).toBe(true)
    await input.setValue('2026-02-03')
    await input.trigger('change')
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_typed',
      fieldId: 'fld_date',
      value: '2026-02-03'
    })
    wrapper.unmount()
  })
})


describe('DataGrid real Arco Select integration', () => {
  const multiField: CatalogField = {
    ...field('fld_tags', '标签'),
    fieldType: 'multi_select',
    definition: {
      type: 'multi_select',
      config: {
        options: [
          { key: 'a', label: 'A', color: 'green' },
          { key: 'b', label: 'B', color: 'amber' }
        ]
      },
      nullable: true,
      defaultValue: null
    }
  }
  const nullRecord: DataRecord = {
    id: 'rec_null',
    version: 1,
    fields: { fld_tags: null },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }

  it('commits on real popupVisibleChange and clear, but not on Esc', async () => {
    const updateCell = vi.fn()
    const wrapper = mount(DataGrid, {
      attachTo: document.body,
      props: {
        fields: [multiField],
        records: [nullRecord],
        hiddenFieldIds: [],
        columnWidths: {},
        allSelected: false,
        selectedRecordIds: [],
        offset: 0,
        loading: false
      },
      attrs: { onUpdateCell: updateCell },
      global: {
        components: { 'a-select': Select, ASelect: Select, 'a-switch': SwitchStub }
      }
    })
    await wrapper.find('.data-cell').trigger('dblclick')
    const select = wrapper.findComponent(Select)
    expect(select.exists()).toBe(true)
    select.vm.$emit('popupVisibleChange', true)
    select.vm.$emit('change', ['a', 'b'])
    await nextTick()
    select.vm.$emit('popupVisibleChange', false)
    await nextTick()
    expect(updateCell).toHaveBeenLastCalledWith({
      recordId: 'rec_null',
      fieldId: 'fld_tags',
      value: ['a', 'b']
    })

    updateCell.mockClear()
    await wrapper.find('.data-cell').trigger('dblclick')
    const clearable = wrapper.findComponent(Select)
    clearable.vm.$emit('popupVisibleChange', true)
    clearable.vm.$emit('change', ['a'])
    await nextTick()
    await nextTick()
    clearable.vm.$emit('clear')
    await nextTick()
    expect(updateCell).toHaveBeenLastCalledWith({
      recordId: 'rec_null',
      fieldId: 'fld_tags',
      value: null
    })

    updateCell.mockClear()
    await wrapper.find('.data-cell').trigger('dblclick')
    const closedClear = wrapper.findComponent(Select)
    closedClear.vm.$emit('change', [])
    closedClear.vm.$emit('clear')
    await nextTick()
    expect(updateCell).toHaveBeenLastCalledWith({
      recordId: 'rec_null',
      fieldId: 'fld_tags',
      value: null
    })

    updateCell.mockClear()
    await wrapper.find('.data-cell').trigger('dblclick')
    const closedTag = wrapper.findComponent(Select)
    closedTag.vm.$emit('change', ['b'])
    await nextTick()
    expect(updateCell).toHaveBeenLastCalledWith({
      recordId: 'rec_null',
      fieldId: 'fld_tags',
      value: ['b']
    })

    updateCell.mockClear()
    await wrapper.find('.data-cell').trigger('dblclick')
    const escaped = wrapper.findComponent(Select)
    escaped.vm.$emit('popupVisibleChange', true)
    escaped.vm.$emit('change', ['b'])
    await nextTick()
    await wrapper.find('.data-cell').trigger('keydown', { key: 'Escape' })
    escaped.vm.$emit('popupVisibleChange', false)
    await nextTick()
    expect(updateCell).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does not rewrite an untouched null multi-select on close', async () => {
    const updateCell = vi.fn()
    const wrapper = mount(DataGrid, {
      attachTo: document.body,
      props: {
        fields: [multiField],
        records: [nullRecord],
        hiddenFieldIds: [],
        columnWidths: {},
        allSelected: false,
        selectedRecordIds: [],
        offset: 0,
        loading: false
      },
      attrs: { onUpdateCell: updateCell },
      global: {
        components: { 'a-select': Select, ASelect: Select, 'a-switch': SwitchStub }
      }
    })
    await wrapper.find('.data-cell').trigger('dblclick')
    wrapper.findComponent(Select).vm.$emit('popupVisibleChange', false)
    await nextTick()
    expect(updateCell).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('DataGrid datetime precision', () => {
  const datetimeField: CatalogField = {
    ...field('fld_datetime', '时间'),
    fieldType: 'datetime',
    definition: { type: 'datetime', config: {}, nullable: true, defaultValue: null }
  }
  const recordWithMs: DataRecord = {
    id: 'rec_dt',
    version: 1,
    fields: { fld_datetime: '2026-01-01T10:00:30.123Z' },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }
  function mountDateTime(listeners: Record<string, unknown> = {}) {
    return mount(DataGrid, {
      attachTo: document.body,
      attrs: listeners,
      props: {
        fields: [datetimeField],
        records: [recordWithMs],
        hiddenFieldIds: [],
        columnWidths: {},
        allSelected: false,
        selectedRecordIds: [],
        offset: 0,
        loading: false
      },
      global: { components: { 'a-switch': SwitchStub } }
    })
  }

  it('preserves the original ISO milliseconds when unchanged', async () => {
    const updateCell = vi.fn()
    const wrapper = mountDateTime({ onUpdateCell: updateCell })
    await wrapper.find('.data-cell').trigger('dblclick')
    const input = wrapper.find('input[type="datetime-local"]')
    expect(input.attributes('step')).toBe('0.001')
    await input.trigger('keydown', { key: 'Enter' })
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_dt',
      fieldId: 'fld_datetime',
      value: '2026-01-01T10:00:30.123Z'
    })
    wrapper.unmount()
  })

  it('converts a modified local datetime to a millisecond-precision ISO value', async () => {
    const updateCell = vi.fn()
    const wrapper = mountDateTime({ onUpdateCell: updateCell })
    await wrapper.find('.data-cell').trigger('dblclick')
    const input = wrapper.find('input[type="datetime-local"]')
    await input.setValue('2026-01-01T18:00:30.456')
    await input.trigger('keydown', { key: 'Enter' })
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_dt',
      fieldId: 'fld_datetime',
      value: new Date('2026-01-01T18:00:30.456').toISOString()
    })
    wrapper.unmount()
  })
})

// Monochrome guard: links stay neutral (never saturated accent) and the
// boolean switch shares the 32px row centreline instead of the text baseline.
describe('DataGrid restrained link and switch chrome', () => {
  it('renders table links with the neutral palette instead of accent tokens', () => {
    const style = scopedStyleOf(dataGridSource, 'DataGrid.vue')
    const link = findRuleBody(style, '.cell-link')
    const declarations = declarationsOf(link)
    expect(declarations.get('color')).toContain('color-mix')
    expect(declarations.get('text-decoration')).toBe('underline')
    expect(declarations.get('text-underline-offset')).toBe('2px')
    expect(link).not.toContain('--text-link')
    expect(link).not.toContain('--jt-accent')

    const hoverRule = style.match(/\.cell-link:hover,\s*\n\.cell-link:focus-visible\s*\{([^}]*)\}/)
    expect(hoverRule).not.toBeNull()
    const hover = declarationsOf(hoverRule?.[1] ?? '')
    expect(hover.get('color')).toBe('var(--foreground)')
    expect(hover.get('text-decoration-color')).toContain('65%')
    expect(hover.get('outline')).toBe('none')
  })

  it('centers the boolean switch vertically inside data cells', () => {
    const style = scopedStyleOf(dataGridSource, 'DataGrid.vue')
    const rule = declarationsOf(findRuleBody(style, '.data-cell .arco-switch'))
    expect(rule.get('vertical-align')).toBe('middle')
  })
})

const roleField: CatalogField = {
  fieldId: 'fld_role',
  baseId: 'base_1',
  tableId: 'tbl_1',
  displayName: '决策角色',
  fieldType: 'single_select',
  ordinal: 0,
  unique: false,
  definition: {
    type: 'single_select',
    config: {
      options: [
        { key: 'decision', label: '决策者', color: 'blue' },
        { key: 'contributor', label: '贡献者', color: 'green' }
      ]
    },
    nullable: true,
    defaultValue: null
  },
  createdAt: now,
  updatedAt: now
}

const companyField: CatalogField = {
  fieldId: 'fld_company',
  baseId: 'base_1',
  tableId: 'tbl_1',
  displayName: '所属公司',
  fieldType: 'relation',
  ordinal: 1,
  unique: false,
  definition: {
    type: 'relation',
    config: {
      cardinality: 'SINGLE',
      targetTableId: 'tbl_companies',
      labelFieldId: 'fld_name',
      onDelete: 'SET_NULL'
    },
    nullable: true,
    defaultValue: null
  },
  createdAt: now,
  updatedAt: now
}

const groupedFields = [roleField, companyField]

function groupedRecord(
  id: string,
  role: string,
  companyId: string,
  companyLabel: string
): DataRecord {
  return {
    id,
    version: 1,
    fields: { fld_role: role, fld_company: companyId },
    expandedRelations: {
      fld_company: [{ recordId: companyId, label: companyLabel, deleted: false }]
    },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }
}

const groupedRecords: DataRecord[] = [
  groupedRecord('rec_1', 'decision', 'rec_rel_1', '积墨科技'),
  groupedRecord('rec_2', 'decision', 'rec_rel_1', '积墨科技'),
  groupedRecord('rec_3', 'contributor', 'rec_rel_2', '火山引擎')
]

function mountGroupedGrid(options: {
  groups: Array<{ fieldId: string; direction: 'ASC' | 'DESC' }>
  groupBuckets?: Array<{ groupValue: unknown; count: number }>
  fields?: CatalogField[]
  records?: DataRecord[]
}) {
  return mount(DataGrid, {
    attachTo: document.body,
    props: {
      fields: options.fields ?? groupedFields,
      records: options.records ?? groupedRecords,
      hiddenFieldIds: [],
      columnWidths: {},
      allSelected: false,
      selectedRecordIds: [],
      offset: 0,
      loading: false,
      groups: options.groups,
      groupBuckets: options.groupBuckets ?? []
    },
    global: {
      components: {
        'a-dropdown': SlotStub,
        'a-doption': SlotStub,
        ADropdown: SlotStub,
        ASwitch: SwitchStub,
        ATag: TagStub,
        ASelect: SelectStub
      }
    }
  })
}

describe('DataGrid grouped rows', () => {
  it('renders collapsible group headers with formatted single-select labels and counts', () => {
    const wrapper = mountGroupedGrid({
      groups: [{ fieldId: roleField.fieldId, direction: 'ASC' }],
      groupBuckets: [
        { groupValue: 'decision', count: 5 },
        { groupValue: 'contributor', count: 1 }
      ]
    })

    const headers = wrapper.findAll('.group-header-row')
    expect(headers).toHaveLength(2)
    expect(headers[0]?.text()).toContain('决策角色')
    expect(headers[0]?.text()).toContain('决策者')
    expect(headers[0]?.text()).toContain('本页 2 / 共 5 条')
    expect(headers[0]?.find('.group-value-dot[data-color="blue"]').exists()).toBe(true)
    expect(headers[1]?.text()).toContain('贡献者')
    expect(headers[1]?.text()).toContain('1 条')
    expect(wrapper.text()).not.toContain('decision')
    wrapper.unmount()
  })

  it('shows expanded relation labels instead of raw record ids', () => {
    const wrapper = mountGroupedGrid({
      groups: [{ fieldId: companyField.fieldId, direction: 'ASC' }],
      groupBuckets: [{ groupValue: 'rec_rel_1', count: 2 }]
    })

    const headers = wrapper.findAll('.group-header-row')
    expect(headers).toHaveLength(2)
    expect(headers[0]?.text()).toContain('所属公司')
    expect(headers[0]?.text()).toContain('积墨科技')
    expect(headers[1]?.text()).toContain('火山引擎')
    expect(wrapper.text()).not.toContain('rec_rel_')
    wrapper.unmount()
  })

  it('collapses only the clicked group while keeping its header visible', async () => {
    const wrapper = mountGroupedGrid({
      groups: [{ fieldId: roleField.fieldId, direction: 'ASC' }],
      groupBuckets: [
        { groupValue: 'decision', count: 2 },
        { groupValue: 'contributor', count: 1 }
      ]
    })

    expect(wrapper.findAll('.data-row')).toHaveLength(3)
    await wrapper.find('.group-header').trigger('click')

    expect(wrapper.findAll('.group-header-row')).toHaveLength(2)
    expect(wrapper.findAll('.group-header-row')[0]?.find('.group-toggle').attributes('aria-expanded')).toBe('false')
    expect(wrapper.findAll('.data-row')).toHaveLength(1)

    await wrapper.find('.group-header').trigger('click')
    expect(wrapper.findAll('.data-row')).toHaveLength(3)
    wrapper.unmount()
  })

  it('nests deeper group levels and exposes one collapse-all control', () => {
    const wrapper = mountGroupedGrid({
      groups: [
        { fieldId: roleField.fieldId, direction: 'ASC' },
        { fieldId: companyField.fieldId, direction: 'ASC' }
      ]
    })

    expect(wrapper.findAll('.group-header-row[data-group-depth="0"]')).toHaveLength(2)
    expect(wrapper.findAll('.group-header-row[data-group-depth="1"]')).toHaveLength(2)
    expect(wrapper.findAll('.group-collapse-all')).toHaveLength(1)
    expect(wrapper.find('.group-collapse-all').text()).toBe('全部折叠')
    wrapper.unmount()
  })

  it('renders a flat grid when no groups are active', () => {
    const wrapper = mountGroupedGrid({ groups: [] })
    expect(wrapper.findAll('.group-header-row')).toHaveLength(0)
    expect(wrapper.findAll('.data-row')).toHaveLength(3)
    wrapper.unmount()
  })

  it('removes the squished summary strip and passes group data into the grid', () => {
    const view = readRepoSource('src/renderer/src/views/RecordsWorkspaceView.vue')
    expect(view).not.toContain('group-summary')
    expect(view).toContain(':groups="recordsStore.groups"')
    expect(view).toContain(':group-buckets="recordsStore.groupBuckets"')
  })
})

const statusField: CatalogField = {
  fieldId: 'fld_status',
  baseId: 'base_1',
  tableId: 'tbl_1',
  displayName: '状态',
  fieldType: 'single_select',
  ordinal: 0,
  unique: false,
  definition: {
    type: 'single_select',
    config: {
      options: [
        { key: 'a', label: '甲', color: 'blue' },
        { key: 'b', label: '乙', color: 'green' },
        { key: 'c', label: '丙', color: 'amber' }
      ]
    },
    nullable: true,
    defaultValue: null
  },
  createdAt: now,
  updatedAt: now
}

const keyField: CatalogField = {
  fieldId: 'fld_key1',
  baseId: 'base_1',
  tableId: 'tbl_1',
  displayName: '一级',
  fieldType: 'short_text',
  ordinal: 0,
  unique: false,
  definition: { type: 'short_text', config: {}, nullable: true, defaultValue: null },
  createdAt: now,
  updatedAt: now
}

const subKeyField: CatalogField = {
  ...keyField,
  fieldId: 'fld_key2',
  displayName: '二级',
  ordinal: 1
}

function abcRecord(id: string, status: string): DataRecord {
  return {
    id,
    version: 1,
    fields: { fld_status: status },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }
}

const abcFields = [statusField]
const abcRecords = [abcRecord('rec_a', 'a'), abcRecord('rec_b', 'b'), abcRecord('rec_c', 'c')]
const abcBuckets = [
  { groupValue: 'a', count: 1 },
  { groupValue: 'b', count: 1 },
  { groupValue: 'c', count: 1 }
]

describe('DataGrid roving tabindex across collapsed groups', () => {
  it('skips a collapsed group when navigating down with the keyboard', async () => {
    const wrapper = mountGroupedGrid({
      groups: [{ fieldId: statusField.fieldId, direction: 'ASC' }],
      groupBuckets: abcBuckets,
      fields: abcFields,
      records: abcRecords
    })

    const firstRowCells = wrapper.findAll('.data-row')[0]?.findAll('.data-cell') ?? []
    await firstRowCells[0]?.trigger('focus')
    await wrapper.findAll('.group-header')[1]?.trigger('click')
    await nextTick()

    const cellA = wrapper.findAll('.data-row')[0]?.findAll('.data-cell')[0]
    expect(cellA?.attributes('data-record-id')).toBe('rec_a')
    await cellA?.trigger('keydown', { key: 'ArrowDown' })
    await nextTick()
    await nextTick()

    const active = document.activeElement as HTMLElement | null
    expect(active?.classList.contains('data-cell')).toBe(true)
    expect(active?.dataset.recordId).toBe('rec_c')
    wrapper.unmount()
  })

  it('keeps the first visible cell focusable after collapsing the first group', async () => {
    const wrapper = mountGroupedGrid({
      groups: [{ fieldId: statusField.fieldId, direction: 'ASC' }],
      groupBuckets: abcBuckets,
      fields: abcFields,
      records: abcRecords
    })

    await wrapper.findAll('.group-header')[0]?.trigger('click')
    await nextTick()

    const firstCell = wrapper.findAll('.data-row')[0]?.findAll('.data-cell')[0]
    expect(firstCell?.attributes('data-record-id')).toBe('rec_b')
    expect(firstCell?.attributes('tabindex')).toBe('0')
    wrapper.unmount()
  })

  it('repairs the roving tab stop when collapse hides the focused record', async () => {
    const wrapper = mountGroupedGrid({
      groups: [{ fieldId: statusField.fieldId, direction: 'ASC' }],
      groupBuckets: abcBuckets,
      fields: abcFields,
      records: abcRecords
    })

    const firstCell = wrapper.findAll('.data-row')[0]?.findAll('.data-cell')[0]
    await firstCell?.trigger('focus')
    await wrapper.findAll('.group-header')[0]?.trigger('click')
    await nextTick()
    await nextTick()

    const focusable = wrapper.findAll('.data-cell[tabindex="0"]')
    expect(focusable).toHaveLength(1)
    expect(focusable[0]?.attributes('data-record-id')).toBe('rec_b')
    wrapper.unmount()
  })
})

describe('DataGrid capped group buckets', () => {
  function truncatedBuckets(): Array<{ groupValue: unknown; count: number }> {
    return [
      { groupValue: 'decision', count: 1000 },
      ...Array.from({ length: 499 }, (_value, index) => ({
        groupValue: `other_${index}`,
        count: 1
      }))
    ]
  }

  it('reports a lower bound instead of an exact total for capped buckets', () => {
    const wrapper = mountGroupedGrid({
      groups: [{ fieldId: roleField.fieldId, direction: 'ASC' }],
      groupBuckets: truncatedBuckets(),
      records: [groupedRecord('rec_1', 'decision', 'rec_rel_1', '积墨科技')]
    })

    const label = wrapper.find('.group-header-row .group-count').text()
    expect(label).toContain('本页 1')
    expect(label).toContain('至少')
    expect(label).not.toContain('共 1000 条')
    wrapper.unmount()
  })

  it('falls back to the page count when the tuple is omitted from capped buckets', () => {
    const wrapper = mountGroupedGrid({
      groups: [{ fieldId: roleField.fieldId, direction: 'ASC' }],
      groupBuckets: truncatedBuckets(),
      records: [groupedRecord('rec_9', 'omitted_role', 'rec_rel_1', '积墨科技')]
    })

    expect(wrapper.find('.group-header-row .group-count').text()).toBe('本页 1 条')
    wrapper.unmount()
  })
})

describe('DataGrid group path encoding', () => {
  const collisionRecords: DataRecord[] = [
    { id: 'rec_1', version: 1, fields: { fld_key1: 'a', fld_key2: 'b|g1:string:c' }, createdAt: now, updatedAt: now, deletedAt: null },
    { id: 'rec_2', version: 1, fields: { fld_key1: 'a', fld_key2: 'b|g1:string:c' }, createdAt: now, updatedAt: now, deletedAt: null },
    { id: 'rec_3', version: 1, fields: { fld_key1: 'a|g1:string:b', fld_key2: 'c' }, createdAt: now, updatedAt: now, deletedAt: null },
    { id: 'rec_4', version: 1, fields: { fld_key1: 'a|g1:string:b', fld_key2: 'c' }, createdAt: now, updatedAt: now, deletedAt: null }
  ]

  const collisionBuckets = [
    { groupValue: ['a', 'b|g1:string:c'], count: 2 },
    { groupValue: ['a|g1:string:b', 'c'], count: 2 }
  ]

  function mountCollisionGrid() {
    return mountGroupedGrid({
      groups: [
        { fieldId: keyField.fieldId, direction: 'ASC' },
        { fieldId: subKeyField.fieldId, direction: 'ASC' }
      ],
      groupBuckets: collisionBuckets,
      fields: [keyField, subKeyField],
      records: collisionRecords
    })
  }

  it('keeps colliding delimiter-like tuples as distinct groups', () => {
    const wrapper = mountCollisionGrid()
    const paths = wrapper
      .findAll('.group-header-row')
      .map((row) => row.attributes('data-group-path'))
    expect(new Set(paths).size).toBe(4)
    expect(wrapper.findAll('.group-header-row')).toHaveLength(4)

    const leafCounts = wrapper.findAll('.group-header-row[data-group-depth="1"] .group-count')
    expect(leafCounts.map((node) => node.text())).toEqual(['2 条', '2 条'])
    wrapper.unmount()
  })

  it('collapses colliding tuples independently', async () => {
    const wrapper = mountCollisionGrid()
    expect(wrapper.findAll('.data-row')).toHaveLength(4)

    const leafHeaders = wrapper.findAll('.group-header-row[data-group-depth="1"] .group-header')
    await leafHeaders[0]?.trigger('click')
    await nextTick()

    expect(wrapper.findAll('.data-row')).toHaveLength(2)
    const ariaStates = wrapper
      .findAll('.group-header-row[data-group-depth="1"] .group-toggle')
      .map((node) => node.attributes('aria-expanded'))
    expect(ariaStates).toEqual(['false', 'true'])
    wrapper.unmount()
  })
})

describe('DataGrid group option dot palette', () => {
  it('uses defined semantic tokens instead of missing status variables', () => {
    const style = scopedStyleOf(dataGridSource, 'DataGrid.vue')
    expect(style).not.toContain('--status-danger')
    expect(style).not.toContain('--status-info')
    expect(style).toContain('--callout-note')
    expect(style).toContain('--callout-important')
    expect(style).toContain('--destructive')
  })
})

describe('DataGrid collapse reset on field schema changes', () => {
  it('re-expands groups when the field schema is replaced', async () => {
    const wrapper = mountGroupedGrid({
      groups: [{ fieldId: statusField.fieldId, direction: 'ASC' }],
      groupBuckets: abcBuckets,
      fields: abcFields,
      records: abcRecords
    })

    await wrapper.findAll('.group-header')[1]?.trigger('click')
    await nextTick()
    expect(wrapper.findAll('.data-row')).toHaveLength(2)

    const replaced: CatalogField = {
      ...statusField,
      fieldType: 'short_text',
      definition: { type: 'short_text', config: {}, nullable: true, defaultValue: null }
    }
    await wrapper.setProps({ fields: [replaced] })
    await nextTick()

    expect(wrapper.findAll('.data-row')).toHaveLength(3)
    const ariaStates = wrapper
      .findAll('.group-toggle')
      .map((node) => node.attributes('aria-expanded'))
    expect(ariaStates).toEqual(['true', 'true', 'true'])
    wrapper.unmount()
  })

  it('re-expands groups when a same-id/same-type field definition is replaced', async () => {
    const wrapper = mountGroupedGrid({
      groups: [{ fieldId: statusField.fieldId, direction: 'ASC' }],
      groupBuckets: abcBuckets,
      fields: abcFields,
      records: abcRecords
    })

    await wrapper.findAll('.group-header')[1]?.trigger('click')
    await nextTick()
    expect(wrapper.findAll('.data-row')).toHaveLength(2)

    const sameIdSameType: CatalogField = {
      ...statusField,
      displayName: '状态（新）',
      definition: {
        type: 'single_select',
        config: {
          options: [
            { key: 'a', label: '甲组', color: 'blue' },
            { key: 'b', label: '乙组', color: 'green' },
            { key: 'c', label: '丙组', color: 'amber' }
          ]
        },
        nullable: true,
        defaultValue: null
      }
    }
    await wrapper.setProps({ fields: [sameIdSameType] })
    await nextTick()
    await nextTick()

    expect(wrapper.findAll('.data-row')).toHaveLength(3)
    expect(wrapper.findAll('.group-field-label').map((node) => node.text())).toEqual([
      '状态（新）',
      '状态（新）',
      '状态（新）'
    ])
    expect(wrapper.findAll('.group-toggle').map((node) => node.attributes('aria-expanded'))).toEqual([
      'true',
      'true',
      'true'
    ])
    wrapper.unmount()
  })
})

const ADropdownStub = {
  name: 'ADropdown',
  emits: ['select', 'update:visible'],
  template: '<div class="stub-dropdown"><slot /><slot name="content" /></div>'
}

const ADoptionStub = defineComponent({
  name: 'ADoption',
  props: {
    value: { type: String, default: '' },
    disabled: { type: Boolean, default: false }
  },
  setup(props, { slots }) {
    return () =>
      h(
        'div',
        {
          class: 'stub-doption',
          'data-value': props.value,
          'data-disabled': props.disabled ? 'true' : undefined
        },
        slots.default?.()
      )
  }
})

function mountReorderGrid(
  props: Record<string, unknown> = {},
  listeners: Record<string, unknown> = {}
) {
  return mount(DataGrid, {
    attachTo: document.body,
    attrs: listeners,
    props: {
      fields,
      records,
      hiddenFieldIds: [],
      columnWidths: {},
      allSelected: false,
      selectedRecordIds: [],
      offset: 0,
      loading: false,
      ...props
    },
    global: {
      components: {
        'a-dropdown': ADropdownStub,
        ADropdown: ADropdownStub,
        'a-doption': ADoptionStub,
        ADoption: ADoptionStub,
        'a-menu': SlotStub,
        'a-switch': SwitchStub,
        'a-tag': TagStub,
        'a-select': SelectStub
      }
    }
  })
}

function stubHeaderRects(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    width: 100,
    height: 32,
    top: 0,
    left: 0,
    right: 100,
    bottom: 32,
    toJSON: () => ({})
  } as DOMRect)
}

describe('DataGrid header drag reordering', () => {
  it('emits a target ordinal computed against the full field list', async () => {
    stubHeaderRects()
    const reorderField = vi.fn()
    const wrapper = mountReorderGrid({}, { onReorderField: reorderField })
    const headers = wrapper.findAll('th.field-header')

    await headers[0]?.trigger('dragstart')
    await headers[1]?.trigger('dragover', { clientX: 80 })
    expect(headers[1]?.classes()).toContain('drop-target-right')
    await headers[1]?.trigger('drop')

    expect(reorderField).toHaveBeenCalledWith({
      fieldId: fields[0]?.fieldId,
      targetOrdinal: 1
    })
    vi.restoreAllMocks()
    wrapper.unmount()
  })

  it('never starts a drag from the resizer or the column menu button', async () => {
    stubHeaderRects()
    const reorderField = vi.fn()
    const wrapper = mountReorderGrid({}, { onReorderField: reorderField })
    const headers = wrapper.findAll('th.field-header')

    await headers[0]?.find('.column-resizer').trigger('mousedown')
    await headers[0]?.trigger('dragstart')
    await headers[1]?.trigger('dragover', { clientX: 80 })
    await headers[1]?.trigger('drop')
    expect(reorderField).not.toHaveBeenCalled()

    await headers[0]?.find('.field-more').trigger('mousedown')
    await headers[0]?.trigger('dragstart')
    await headers[1]?.trigger('dragover', { clientX: 80 })
    await headers[1]?.trigger('drop')
    expect(reorderField).not.toHaveBeenCalled()

    vi.restoreAllMocks()
    wrapper.unmount()
  })

  it('offers accessible move-left / move-right menu actions with edge disabling', async () => {
    const reorderField = vi.fn()
    const wrapper = mountReorderGrid({}, { onReorderField: reorderField })
    const menuOptions = wrapper
      .findAllComponents({ name: 'ADoption' })
      .filter((option) => ['move-left', 'move-right'].includes(String(option.props('value'))))
    expect(menuOptions.map((option) => option.text())).toContain('向左移一列')
    expect(menuOptions.map((option) => option.text())).toContain('向右移一列')

    const headerDropdowns = wrapper.findAllComponents({ name: 'ADropdown' })
    await headerDropdowns[0]?.vm.$emit('select', 'move-right')
    expect(reorderField).toHaveBeenLastCalledWith({
      fieldId: fields[0]?.fieldId,
      targetOrdinal: 1
    })

    const firstHeaderLeft = menuOptions[0]
    const lastHeaderRight = menuOptions[3]
    expect(firstHeaderLeft?.props('disabled')).toBe(true)
    expect(lastHeaderRight?.props('disabled')).toBe(true)
    wrapper.unmount()
  })
})

describe('DataGrid sticky summary footer', () => {
  it('renders the active summary label with its formatted value', () => {
    const wrapper = mountReorderGrid({
      columnSummaries: { [fields[0]?.fieldId ?? '']: 'count_filled' },
      summaryResults: {
        [fields[0]?.fieldId ?? '']: {
          fieldId: fields[0]?.fieldId,
          op: 'count_filled',
          value: 3
        }
      }
    })

    const footer = wrapper.find('tfoot.summary-footer')
    expect(footer.exists()).toBe(true)
    expect(footer.find('.summary-index').text()).toBe('汇总')
    const titleCell = footer.find(
      `.summary-cell[data-field-id="${fields[0]?.fieldId}"]`
    )
    expect(titleCell.find('.summary-trigger').text()).toBe('已填 3')
    const noteCell = footer.find(
      `.summary-cell[data-field-id="${fields[1]?.fieldId}"]`
    )
    expect(noteCell.find('.summary-trigger').text()).toBe('计算 ▾')
    expect(noteCell.find('.summary-trigger').classes()).toContain('unset')
    wrapper.unmount()
  })

  it('emits the selected operator and clears it with 不显示', async () => {
    const updateSummary = vi.fn()
    const wrapper = mountReorderGrid({}, { onUpdateColumnSummary: updateSummary })
    expect(
      wrapper.find(`.summary-cell[data-field-id="${fields[0]?.fieldId}"]`).exists()
    ).toBe(true)
    const optionLabels = wrapper
      .findAllComponents({ name: 'ADoption' })
      .map((option) => option.text())
    expect(optionLabels).toContain('总计')
    expect(optionLabels).toContain('不显示')

    // Header dropdowns render first, then one summary dropdown per visible field.
    const dropdown = wrapper.findAllComponents({ name: 'ADropdown' })[2]
    dropdown?.vm.$emit('select', 'count_all')
    expect(updateSummary).toHaveBeenLastCalledWith({
      fieldId: fields[0]?.fieldId,
      op: 'count_all'
    })

    dropdown?.vm.$emit('select', '')
    expect(updateSummary).toHaveBeenLastCalledWith({
      fieldId: fields[0]?.fieldId,
      op: null
    })
    wrapper.unmount()
  })

  it('keeps the footer sticky, 30px tall and monochrome in source styles', () => {
    expect(dataGridSource).toContain('.summary-row td')
    expect(dataGridSource).toContain('position: sticky')
    expect(dataGridSource).toContain('bottom: 0')
    expect(dataGridSource).toContain('height: 30px')
    expect(dataGridSource).toContain('border-top: 1px solid var(--border)')
  })
})

describe('DataGrid selection, clipboard and keyboard shortcuts', () => {
  it('emits range-select with visible record ids on Shift+Click and toggle-select otherwise', async () => {
    const rangeSelect = vi.fn()
    const toggleSelect = vi.fn()
    const wrapper = mountGrid({
      onRangeSelect: rangeSelect,
      onToggleSelect: toggleSelect
    })
    const checkboxes = wrapper.findAll('.row-select input')
    await checkboxes[1]?.trigger('click', { shiftKey: true })
    expect(rangeSelect).toHaveBeenCalledWith({
      recordId: 'rec_2',
      visibleRecordIds: ['rec_1', 'rec_2']
    })
    expect(toggleSelect).not.toHaveBeenCalled()

    await checkboxes[0]?.trigger('click')
    expect(toggleSelect).toHaveBeenCalledWith('rec_1')
    wrapper.unmount()
  })

  it('does not prevent default checkbox clicks and reconciles DOM checked with selection', async () => {
    let selected: string[] = []
    let wrapper: ReturnType<typeof mountGrid>
    const toggleSelect = vi.fn((recordId: string) => {
      selected = selected.includes(recordId)
        ? selected.filter((id) => id !== recordId)
        : [...selected, recordId]
      void wrapper.setProps({ selectedRecordIds: [...selected] })
    })
    wrapper = mountGrid({ onToggleSelect: toggleSelect }, { selectedRecordIds: [] })
    const checkbox = wrapper.findAll('.row-select input')[0]!.element as HTMLInputElement
    expect(checkbox.checked).toBe(false)

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true })
    expect(checkbox.dispatchEvent(clickEvent)).toBe(true)
    expect(clickEvent.defaultPrevented).toBe(false)
    await flushPromises()
    expect(toggleSelect).toHaveBeenCalledWith('rec_1')
    expect(checkbox.checked).toBe(true)

    const secondEvent = new MouseEvent('click', { bubbles: true, cancelable: true })
    expect(checkbox.dispatchEvent(secondEvent)).toBe(true)
    expect(secondEvent.defaultPrevented).toBe(false)
    await flushPromises()
    expect(toggleSelect).toHaveBeenLastCalledWith('rec_1')
    expect(checkbox.checked).toBe(false)
    wrapper.unmount()
  })

  it('reconciles Shift+Click DOM checked state without calling preventDefault', async () => {
    let selected: string[] = ['rec_1']
    let wrapper: ReturnType<typeof mountGrid>
    const rangeSelect = vi.fn()
    const toggleSelect = vi.fn((recordId: string) => {
      selected = selected.includes(recordId)
        ? selected.filter((id) => id !== recordId)
        : [...selected, recordId]
      void wrapper.setProps({ selectedRecordIds: [...selected] })
    })
    wrapper = mountGrid(
      {
        onRangeSelect: rangeSelect,
        onToggleSelect: toggleSelect
      },
      { selectedRecordIds: ['rec_1'] }
    )
    await nextTick()
    const checkedBox = wrapper.findAll('.row-select input')[0]!.element as HTMLInputElement
    expect(checkedBox.checked).toBe(true)

    const checkedShiftEvent = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      shiftKey: true
    })
    expect(checkedBox.dispatchEvent(checkedShiftEvent)).toBe(true)
    expect(checkedShiftEvent.defaultPrevented).toBe(false)
    expect(rangeSelect).toHaveBeenCalledWith({
      recordId: 'rec_1',
      visibleRecordIds: ['rec_1', 'rec_2']
    })
    await flushPromises()
    expect(checkedBox.checked).toBe(true)

    const uncheckedBox = wrapper.findAll('.row-select input')[1]!.element as HTMLInputElement
    const uncheckedShiftEvent = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      shiftKey: true
    })
    expect(uncheckedBox.dispatchEvent(uncheckedShiftEvent)).toBe(true)
    expect(uncheckedShiftEvent.defaultPrevented).toBe(false)
    await flushPromises()
    expect(uncheckedBox.checked).toBe(false)
    expect(toggleSelect).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('keeps the expand button outside the row checkbox label and never toggles selection', async () => {
    const openRecord = vi.fn()
    const toggleSelect = vi.fn()
    const rangeSelect = vi.fn()
    const wrapper = mountGrid({
      onOpenRecord: openRecord,
      onToggleSelect: toggleSelect,
      onRangeSelect: rangeSelect
    })
    expect(wrapper.find('label.row-select .expand-button').exists()).toBe(false)
    const expandButton = wrapper.find('.row-index-controls .expand-button')
    expect(expandButton.exists()).toBe(true)
    await expandButton.trigger('click')
    expect(openRecord).toHaveBeenCalledWith(records[0])
    expect(toggleSelect).not.toHaveBeenCalled()
    expect(rangeSelect).not.toHaveBeenCalled()
    const checkbox = wrapper.findAll('.row-select input')[0]!.element as HTMLInputElement
    expect(checkbox.checked).toBe(false)
    wrapper.unmount()
  })

  it('copies, pastes and triggers undo from focused cells', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const readText = vi.fn().mockResolvedValue('粘贴值')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText, readText }
    })
    const updateCell = vi.fn()
    const undo = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell, onUndo: undo })
    const firstCell = wrapper.findAll('.data-cell')[0]

    await firstCell?.trigger('keydown', { key: 'c', ctrlKey: true })
    expect(writeText).toHaveBeenCalledWith('第一行')

    await firstCell?.trigger('keydown', { key: 'v', metaKey: true })
    await flushPromises()
    expect(readText).toHaveBeenCalled()
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_1',
      fieldId: 'fld_title',
      value: '粘贴值'
    })

    await firstCell?.trigger('keydown', { key: 'z', ctrlKey: true })
    expect(undo).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('reports grid-error and never writes invalid pasted clipboard values', async () => {
    const integerField: CatalogField = {
      ...field('fld_count', '数量'),
      fieldType: 'integer',
      definition: { type: 'integer', config: {}, nullable: true, defaultValue: null }
    }
    const integerRecord: DataRecord = {
      ...records[0]!,
      id: 'rec_count',
      fields: { fld_count: 1 }
    }
    const readText = vi.fn().mockResolvedValue('abc')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined), readText }
    })
    const updateCell = vi.fn()
    const gridError = vi.fn()
    const wrapper = mountGrid(
      { onUpdateCell: updateCell, onGridError: gridError },
      { fields: [integerField], records: [integerRecord] }
    )
    await wrapper.find('.data-cell').trigger('keydown', { key: 'v', ctrlKey: true })
    await flushPromises()
    expect(updateCell).not.toHaveBeenCalled()
    expect(gridError).toHaveBeenCalledWith(expect.stringContaining('整数'))
    wrapper.unmount()
  })

  it('clears nullable cells with Delete/Backspace and reports non-nullable fields', async () => {
    const updateCell = vi.fn()
    const gridError = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell, onGridError: gridError })
    await wrapper.findAll('.data-cell')[0]?.trigger('keydown', { key: 'Delete' })
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_1',
      fieldId: 'fld_title',
      value: null
    })

    const requiredField: CatalogField = {
      ...field('fld_required', '必填'),
      definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
    }
    const requiredRecord: DataRecord = {
      ...records[0]!,
      id: 'rec_required',
      fields: { fld_required: '值' }
    }
    const requiredGrid = mountGrid(
      { onUpdateCell: updateCell, onGridError: gridError },
      { fields: [requiredField], records: [requiredRecord] }
    )
    updateCell.mockClear()
    await requiredGrid.find('.data-cell').trigger('keydown', { key: 'Backspace' })
    expect(updateCell).not.toHaveBeenCalled()
    expect(gridError).toHaveBeenCalledWith(expect.stringContaining('不允许为空'))
    requiredGrid.unmount()
    wrapper.unmount()
  })

  it('commits and moves focus to the next/previous visible column on Tab/Shift+Tab', async () => {
    const updateCell = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell })
    const cells = wrapper.findAll('.data-cell')
    await cells[0]?.trigger('dblclick')
    const input = wrapper.find('.cell-input')
    await input.setValue('新标题')
    await input.trigger('keydown', { key: 'Tab' })
    await flushPromises()
    expect(updateCell).toHaveBeenCalledWith(
      expect.objectContaining({
        recordId: 'rec_1',
        fieldId: 'fld_title',
        value: '新标题'
      })
    )
    expect(document.activeElement).toBe(cells[1]?.element)

    await cells[1]?.trigger('dblclick')
    const secondInput = wrapper.find('.cell-input')
    await secondInput.setValue('新备注')
    await secondInput.trigger('keydown', { key: 'Tab', shiftKey: true })
    await flushPromises()
    expect(updateCell).toHaveBeenLastCalledWith(
      expect.objectContaining({
        recordId: 'rec_1',
        fieldId: 'fld_note',
        value: '新备注'
      })
    )
    expect(document.activeElement).toBe(cells[0]?.element)
    wrapper.unmount()
  })

  it('moves focus from a select editor on Tab', async () => {
    const selectField: CatalogField = {
      ...field('fld_status', '状态'),
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: { options: [{ key: 'todo', label: '待处理', color: 'blue' }] },
        nullable: true,
        defaultValue: null
      }
    }
    const selectRecord: DataRecord = {
      ...records[0]!,
      id: 'rec_select',
      fields: { fld_status: 'todo', fld_note: 'B' }
    }
    const wrapper = mountGrid(
      {},
      { fields: [selectField, fields[1]!], records: [selectRecord] }
    )
    const cells = wrapper.findAll('.data-cell')
    await cells[0]?.trigger('dblclick')
    const select = wrapper.find('.cell-select')
    expect(select.exists()).toBe(true)
    await select.trigger('keydown', { key: 'Tab' })
    await flushPromises()
    expect(document.activeElement).toBe(cells[1]?.element)
    wrapper.unmount()
  })

  it('ignores editor Tab, Enter and Escape during IME composition and commits after compositionend', async () => {
    const updateCell = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell })
    const cells = wrapper.findAll('.data-cell')
    await cells[0]?.trigger('dblclick')
    const input = wrapper.find('.cell-input')
    await input.setValue('新标题')
    await input.trigger('compositionstart')
    await input.trigger('keydown', { key: 'Tab' })
    await input.trigger('keydown', { key: 'Enter' })
    await input.trigger('keydown', { key: 'Escape' })
    await nextTick()
    expect(updateCell).not.toHaveBeenCalled()
    expect(wrapper.find('.cell-input').exists()).toBe(true)
    expect((wrapper.find('.cell-input').element as HTMLInputElement).value).toBe('新标题')

    const composingTab = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true
    })
    Object.defineProperty(composingTab, 'isComposing', { value: true })
    wrapper.find('.cell-input').element.dispatchEvent(composingTab)
    await nextTick()
    expect(updateCell).not.toHaveBeenCalled()
    expect(wrapper.find('.cell-input').exists()).toBe(true)

    await input.trigger('compositionend')
    await input.trigger('keydown', { key: 'Tab' })
    await flushPromises()
    expect(updateCell).toHaveBeenCalledWith(
      expect.objectContaining({
        recordId: 'rec_1',
        fieldId: 'fld_title',
        value: '新标题'
      })
    )
    expect(wrapper.find('.cell-input').exists()).toBe(false)
    wrapper.unmount()
  })

  it('restores Tab focus after a deferred reload reorders rows', async () => {
    const updateCell = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell })
    const cells = wrapper.findAll('.data-cell')
    await cells[0]?.trigger('dblclick')
    const input = wrapper.find('.cell-input')
    await input.setValue('新标题')
    await input.trigger('keydown', { key: 'Tab' })
    await flushPromises()
    expect(document.activeElement).toBe(cells[1]?.element)

    await wrapper.setProps({ loading: true })
    await nextTick()
    const reordered = [records[1]!, { ...records[0]!, fields: { fld_title: '新标题', fld_note: 'A' } }]
    await wrapper.setProps({ loading: false, records: reordered })
    await flushPromises()
    expect(document.activeElement?.getAttribute('data-record-id')).toBe('rec_1')
    expect(document.activeElement?.getAttribute('data-field-id')).toBe('fld_note')
    wrapper.unmount()
  })

  it('falls back to the same column on the nearest row when the edited record leaves a filtered reload', async () => {
    const updateCell = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell })
    const cells = wrapper.findAll('.data-cell')
    await cells[0]?.trigger('dblclick')
    const input = wrapper.find('.cell-input')
    await input.setValue('新标题')
    await input.trigger('keydown', { key: 'Tab' })
    await flushPromises()

    await wrapper.setProps({ loading: true })
    await nextTick()
    await wrapper.setProps({ loading: false, records: [records[1]!] })
    await flushPromises()
    expect(document.activeElement?.getAttribute('data-record-id')).toBe('rec_2')
    expect(document.activeElement?.getAttribute('data-field-id')).toBe('fld_note')
    wrapper.unmount()
  })

  it('keeps focus on an outside button after Tab edit, focusout and a later records refresh', async () => {
    const updateCell = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell })
    const cells = wrapper.findAll('.data-cell')
    await cells[0]?.trigger('dblclick')
    const input = wrapper.find('.cell-input')
    await input.setValue('Saved')
    await input.trigger('keydown', { key: 'Tab' })
    await flushPromises()
    await wrapper.setProps({
      records: [
        { ...records[0]!, version: 2, fields: { ...records[0]!.fields, fld_title: 'Saved' } },
        records[1]!
      ]
    })
    await flushPromises()

    const outside = document.createElement('button')
    document.body.appendChild(outside)
    await cells[1]?.trigger('focusout', { relatedTarget: outside })
    outside.focus()
    expect(document.activeElement).toBe(outside)

    await wrapper.setProps({
      records: [
        { ...records[0]!, version: 3, fields: { ...records[0]!.fields, fld_title: 'External' } },
        records[1]!
      ]
    })
    await flushPromises()
    expect(document.activeElement).toBe(outside)

    const payload = updateCell.mock.calls[0]?.[0] as { done?: () => void } | undefined
    payload?.done?.()
    await flushPromises()
    expect(document.activeElement).toBe(outside)
    wrapper.unmount()
    outside.remove()
  })

  it('does not steal focus on a second records refresh after a completed Tab edit', async () => {
    const updateCell = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell })
    const cells = wrapper.findAll('.data-cell')
    await cells[0]?.trigger('dblclick')
    const input = wrapper.find('.cell-input')
    await input.setValue('Saved')
    await input.trigger('keydown', { key: 'Tab' })
    await flushPromises()
    await wrapper.setProps({
      records: [
        { ...records[0]!, version: 2, fields: { ...records[0]!.fields, fld_title: 'Saved' } },
        records[1]!
      ]
    })
    await flushPromises()

    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()
    expect(document.activeElement).toBe(outside)

    await wrapper.setProps({
      records: [
        { ...records[0]!, version: 3, fields: { ...records[0]!.fields, fld_title: 'External' } },
        records[1]!
      ]
    })
    await flushPromises()
    expect(document.activeElement).toBe(outside)
    wrapper.unmount()
    outside.remove()
  })

  it('does not replay Tab focus after a failed save settles without replacing records', async () => {
    let finishUpdate!: () => void
    const updateCell = vi.fn((payload: { done?: () => void }) => {
      finishUpdate = payload.done ?? (() => {})
    })
    const wrapper = mountGrid({ onUpdateCell: updateCell })
    const cells = wrapper.findAll('.data-cell')
    await cells[0]?.trigger('dblclick')
    const input = wrapper.find('.cell-input')
    await input.setValue('Saved')
    await input.trigger('keydown', { key: 'Tab' })
    await flushPromises()

    finishUpdate()
    await flushPromises()
    const focus = vi.spyOn(cells[1]!.element as HTMLElement, 'focus')
    await wrapper.setProps({
      records: [
        { ...records[0]!, version: 2, fields: { ...records[0]!.fields, fld_title: 'External' } },
        records[1]!
      ]
    })
    await flushPromises()
    expect(focus).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does not reclaim lost DOM focus on an unrelated loading refresh after a failed save settles', async () => {
    let finishUpdate!: () => void
    const updateCell = vi.fn((payload: { done?: () => void }) => {
      finishUpdate = payload.done ?? (() => {})
    })
    const wrapper = mountGrid({ onUpdateCell: updateCell })
    const cells = wrapper.findAll('.data-cell')
    await cells[0]?.trigger('dblclick')
    const input = wrapper.find('.cell-input')
    await input.setValue('Saved')
    await input.trigger('keydown', { key: 'Tab' })
    await flushPromises()

    finishUpdate()
    await flushPromises()
    await wrapper.setProps({ loading: true })
    await flushPromises()
    expect(document.activeElement).toBe(document.body)
    await wrapper.setProps({
      loading: false,
      records: [
        { ...records[0]!, version: 2, fields: { ...records[0]!.fields, fld_title: 'External' } },
        records[1]!
      ]
    })
    await flushPromises()
    expect(document.activeElement).toBe(document.body)
    wrapper.unmount()
  })

  it('restores Tab focus through a deferred reload and expires after the update done callback', async () => {
    let finishUpdate!: () => void
    const updateCell = vi.fn((payload: { done?: () => void }) => {
      finishUpdate = payload.done ?? (() => {})
    })
    const wrapper = mountGrid({ onUpdateCell: updateCell })
    const cells = wrapper.findAll('.data-cell')
    await cells[0]?.trigger('dblclick')
    const input = wrapper.find('.cell-input')
    await input.setValue('Saved')
    await input.trigger('keydown', { key: 'Tab' })
    await flushPromises()

    await wrapper.setProps({ loading: true })
    await nextTick()
    const reordered = [
      records[1]!,
      { ...records[0]!, version: 2, fields: { ...records[0]!.fields, fld_title: 'Saved' } }
    ]
    await wrapper.setProps({ loading: false, records: reordered })
    await flushPromises()
    finishUpdate()
    await flushPromises()
    expect(document.activeElement?.getAttribute('data-record-id')).toBe('rec_1')
    expect(document.activeElement?.getAttribute('data-field-id')).toBe('fld_note')

    document.body.focus()
    await wrapper.setProps({
      records: [
        { ...records[0]!, version: 3, fields: { ...records[0]!.fields, fld_title: 'Later' } },
        records[1]!
      ]
    })
    await flushPromises()
    expect(document.activeElement).toBe(document.body)
    wrapper.unmount()
  })

  it('stops restoring Tab focus after the user clicks elsewhere', async () => {
    const updateCell = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell })
    const cells = wrapper.findAll('.data-cell')
    await cells[0]?.trigger('dblclick')
    const input = wrapper.find('.cell-input')
    await input.setValue('新标题')
    await input.trigger('keydown', { key: 'Tab' })
    await flushPromises()

    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await wrapper.setProps({ loading: true })
    await nextTick()
    await wrapper.setProps({ loading: false, records: [records[1]!] })
    await flushPromises()
    expect(document.activeElement?.getAttribute('data-record-id')).not.toBe('rec_2')
    wrapper.unmount()
  })

  it('copies serialized values through native copy events and emits grid-notice', async () => {
    const gridNotice = vi.fn()
    const wrapper = mountGrid({ onGridNotice: gridNotice })
    const cell = wrapper.findAll('.data-cell')[0]!
    const copy = createClipboardEvent('copy')
    cell.element.dispatchEvent(copy)
    expect(copy.defaultPrevented).toBe(true)
    expect(copy.clipboardData?.getData('text/plain')).toBe('第一行')
    expect(gridNotice).toHaveBeenCalledWith('已复制单元格内容')

    gridNotice.mockClear()
    const selectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '第一行'
    } as Selection)
    const selectedCopy = createClipboardEvent('copy')
    cell.element.dispatchEvent(selectedCopy)
    expect(selectedCopy.defaultPrevented).toBe(false)
    expect(selectedCopy.clipboardData?.getData('text/plain')).toBe('')
    expect(gridNotice).not.toHaveBeenCalled()
    selectionSpy.mockRestore()
    wrapper.unmount()
  })

  it('parses native paste events and reports invalid values via grid-error', async () => {
    const updateCell = vi.fn()
    const gridError = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell, onGridError: gridError })
    const cell = wrapper.findAll('.data-cell')[0]!
    const paste = createClipboardEvent('paste', '粘贴值')
    cell.element.dispatchEvent(paste)
    expect(paste.defaultPrevented).toBe(true)
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_1',
      fieldId: 'fld_title',
      value: '粘贴值'
    })
    expect(gridError).not.toHaveBeenCalled()

    const integerField: CatalogField = {
      ...field('fld_count', '数量'),
      fieldType: 'integer',
      definition: { type: 'integer', config: {}, nullable: true, defaultValue: null }
    }
    const integerRecord: DataRecord = {
      ...records[0]!,
      id: 'rec_count',
      fields: { fld_count: 1 }
    }
    const integerWrapper = mountGrid(
      { onUpdateCell: updateCell, onGridError: gridError },
      { fields: [integerField], records: [integerRecord] }
    )
    updateCell.mockClear()
    const invalidPaste = createClipboardEvent('paste', 'abc')
    integerWrapper.find('.data-cell').element.dispatchEvent(invalidPaste)
    expect(invalidPaste.defaultPrevented).toBe(true)
    expect(updateCell).not.toHaveBeenCalled()
    expect(gridError).toHaveBeenCalledWith(expect.stringContaining('整数'))
    integerWrapper.unmount()
    wrapper.unmount()
  })

  it('handles native paste dispatched to document.body for a focused numeric cell', () => {
    const updateCell = vi.fn()
    const gridError = vi.fn()
    const { revenueField, revenueRecord } = numericClipboardFixture()
    const wrapper = mountGrid(
      { onUpdateCell: updateCell, onGridError: gridError },
      { fields: [revenueField], records: [revenueRecord] }
    )
    const cell = wrapper.find('.data-cell')
    ;(cell.element as HTMLElement).focus()
    expect(document.activeElement).toBe(cell.element)
    const paste = createClipboardEvent('paste', 'KA大客户')
    document.body.dispatchEvent(paste)
    expect(paste.defaultPrevented).toBe(true)
    expect(gridError).toHaveBeenCalledWith(expect.stringContaining('整数'))
    expect(updateCell).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('pastes valid document.body events once and does not double-fire bubbling cell paste', () => {
    const updateCell = vi.fn()
    const { revenueField, revenueRecord } = numericClipboardFixture()
    const wrapper = mountGrid(
      { onUpdateCell: updateCell },
      { fields: [revenueField], records: [revenueRecord] }
    )
    const cell = wrapper.find('.data-cell')
    ;(cell.element as HTMLElement).focus()
    const bodyPaste = createClipboardEvent('paste', '50000')
    document.body.dispatchEvent(bodyPaste)
    expect(bodyPaste.defaultPrevented).toBe(true)
    expect(updateCell).toHaveBeenCalledTimes(1)
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_revenue',
      fieldId: 'fld_revenue',
      value: 50000
    })

    updateCell.mockClear()
    const cellPaste = createClipboardEvent('paste', '50000')
    cell.element.dispatchEvent(cellPaste)
    expect(cellPaste.defaultPrevented).toBe(true)
    expect(updateCell).toHaveBeenCalledTimes(1)
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_revenue',
      fieldId: 'fld_revenue',
      value: 50000
    })
    wrapper.unmount()
  })

  it('copies document.body copy events once and does not double-emit bubbling cell copy', () => {
    const gridNotice = vi.fn()
    const selectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => ''
    } as Selection)
    const wrapper = mountGrid({ onGridNotice: gridNotice })
    const cell = wrapper.findAll('.data-cell')[0]!
    ;(cell.element as HTMLElement).focus()
    expect(document.activeElement).toBe(cell.element)
    const bodyCopy = createClipboardEvent('copy')
    document.body.dispatchEvent(bodyCopy)
    expect(bodyCopy.defaultPrevented).toBe(true)
    expect(bodyCopy.clipboardData?.getData('text/plain')).toBe('第一行')
    expect(gridNotice).toHaveBeenCalledTimes(1)
    expect(gridNotice).toHaveBeenCalledWith('已复制单元格内容')

    gridNotice.mockClear()
    const cellCopy = createClipboardEvent('copy')
    cell.element.dispatchEvent(cellCopy)
    expect(cellCopy.defaultPrevented).toBe(true)
    expect(cellCopy.clipboardData?.getData('text/plain')).toBe('第一行')
    expect(gridNotice).toHaveBeenCalledTimes(1)
    selectionSpy.mockRestore()
    wrapper.unmount()
  })

  it('falls back to navigator.clipboard on trusted Ctrl+V without native paste for invalid numeric text', async () => {
    const readText = vi.fn().mockResolvedValue('KA大客户')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined), readText }
    })
    const updateCell = vi.fn()
    const gridError = vi.fn()
    const { revenueField, revenueRecord } = numericClipboardFixture()
    const wrapper = mountGrid(
      { onUpdateCell: updateCell, onGridError: gridError },
      { fields: [revenueField], records: [revenueRecord] }
    )
    const cell = wrapper.find('.data-cell')
    ;(cell.element as HTMLElement).focus()
    const keydown = dispatchTrustedKeydown(cell.element, { key: 'v', ctrlKey: true })
    expect(keydown.defaultPrevented).toBe(false)
    await waitForClipboardFallbackTimer()
    await flushPromises()
    expect(readText).toHaveBeenCalledTimes(1)
    expect(gridError).toHaveBeenCalledWith(expect.stringContaining('整数'))
    expect(updateCell).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('falls back to navigator.clipboard on trusted Ctrl+V without native paste for valid text', async () => {
    const readText = vi.fn().mockResolvedValue('50000')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined), readText }
    })
    const updateCell = vi.fn()
    const gridError = vi.fn()
    const { revenueField, revenueRecord } = numericClipboardFixture()
    const wrapper = mountGrid(
      { onUpdateCell: updateCell, onGridError: gridError },
      { fields: [revenueField], records: [revenueRecord] }
    )
    const cell = wrapper.find('.data-cell')
    ;(cell.element as HTMLElement).focus()
    const keydown = dispatchTrustedKeydown(cell.element, { key: 'v', metaKey: true })
    expect(keydown.defaultPrevented).toBe(false)
    await waitForClipboardFallbackTimer()
    await flushPromises()
    expect(readText).toHaveBeenCalledTimes(1)
    expect(updateCell).toHaveBeenCalledTimes(1)
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_revenue',
      fieldId: 'fld_revenue',
      value: 50000
    })
    expect(gridError).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('cancels the trusted Ctrl+V fallback when a native paste follows synchronously', async () => {
    const readText = vi.fn().mockResolvedValue('50000')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined), readText }
    })
    const updateCell = vi.fn()
    const { revenueField, revenueRecord } = numericClipboardFixture()
    const wrapper = mountGrid(
      { onUpdateCell: updateCell },
      { fields: [revenueField], records: [revenueRecord] }
    )
    const cell = wrapper.find('.data-cell')
    ;(cell.element as HTMLElement).focus()
    const keydown = dispatchTrustedKeydown(cell.element, { key: 'v', ctrlKey: true })
    expect(keydown.defaultPrevented).toBe(false)
    const paste = createClipboardEvent('paste', '50000')
    document.body.dispatchEvent(paste)
    expect(updateCell).toHaveBeenCalledTimes(1)
    await waitForClipboardFallbackTimer()
    await flushPromises()
    expect(readText).not.toHaveBeenCalled()
    expect(updateCell).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('cancels a pending clipboard fallback timer on unmount', async () => {
    const readText = vi.fn().mockResolvedValue('50000')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined), readText }
    })
    const updateCell = vi.fn()
    const { revenueField, revenueRecord } = numericClipboardFixture()
    const wrapper = mountGrid(
      { onUpdateCell: updateCell },
      { fields: [revenueField], records: [revenueRecord] }
    )
    const cell = wrapper.find('.data-cell')
    ;(cell.element as HTMLElement).focus()
    dispatchTrustedKeydown(cell.element, { key: 'v', ctrlKey: true })
    wrapper.unmount()
    await waitForClipboardFallbackTimer()
    await flushPromises()
    expect(readText).not.toHaveBeenCalled()
    expect(updateCell).not.toHaveBeenCalled()
  })

  it('restores focus to the edited cell after Enter/Escape but not after blur to another control', async () => {
    const updateCell = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell })
    const cell = wrapper.findAll('.data-cell')[0]!

    await cell.trigger('dblclick')
    await nextTick()
    const input = cell.find('.cell-input')
    await input.setValue('新标题')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(updateCell).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: 'rec_1', fieldId: 'fld_title', value: '新标题' })
    )
    expect(wrapper.find('.cell-input').exists()).toBe(false)
    expect(document.activeElement).toBe(cell.element)

    await cell.trigger('dblclick')
    await nextTick()
    await cell.find('.cell-input').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.find('.cell-input').exists()).toBe(false)
    expect(document.activeElement).toBe(cell.element)

    const outside = document.createElement('button')
    document.body.appendChild(outside)
    await cell.trigger('dblclick')
    await nextTick()
    const blurInput = cell.find('.cell-input')
    await blurInput.setValue('外部提交')
    outside.focus()
    await blurInput.trigger('blur')
    await flushPromises()
    expect(updateCell).toHaveBeenLastCalledWith(
      expect.objectContaining({ recordId: 'rec_1', fieldId: 'fld_title', value: '外部提交' })
    )
    expect(wrapper.find('.cell-input').exists()).toBe(false)
    expect(document.activeElement).toBe(outside)
    outside.remove()
    wrapper.unmount()
  })

  it('focuses the select editor when editing a single_select cell and restores focus on commit', async () => {
    const selectField: CatalogField = {
      ...field('fld_status', '状态'),
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: { options: [{ key: 'todo', label: '待处理', color: 'blue' }] },
        nullable: true,
        defaultValue: null
      }
    }
    const selectRecord: DataRecord = {
      ...records[0]!,
      id: 'rec_select',
      fields: { fld_status: 'todo' }
    }
    const updateCell = vi.fn()
    const wrapper = mountGrid(
      { onUpdateCell: updateCell },
      { fields: [selectField], records: [selectRecord] }
    )
    const cell = wrapper.find('.data-cell')
    await cell.trigger('dblclick')
    await nextTick()
    const select = cell.find('.cell-select')
    expect(select.exists()).toBe(true)
    expect(document.activeElement).toBe(select.element)
    await select.setValue('todo')
    await flushPromises()
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_select',
      fieldId: 'fld_status',
      value: 'todo'
    })
    expect(document.activeElement).toBe(cell.element)
    wrapper.unmount()
  })

  it('focuses the cell from non-interactive mousedown targets and handles shortcuts from child content', async () => {
    const updateCell = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell })
    const cell = wrapper.findAll('.data-cell')[0]!
    const text = cell.find('.cell-text')
    await text.trigger('mousedown')
    expect(document.activeElement).toBe(cell.element)
    await text.trigger('keydown', { key: 'Delete' })
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_1',
      fieldId: 'fld_title',
      value: null
    })
    wrapper.unmount()
  })

  it('ignores native copy and paste bubbling from interactive cell children', async () => {
    const selectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => ''
    } as Selection)
    const updateCell = vi.fn()
    const gridNotice = vi.fn()
    const urlField: CatalogField = {
      ...field('fld_url', '链接'),
      fieldType: 'url',
      definition: { type: 'url', config: {}, nullable: true, defaultValue: null }
    }
    const booleanField: CatalogField = {
      ...field('fld_flag', '启用'),
      fieldType: 'boolean',
      definition: { type: 'boolean', config: {}, nullable: true, defaultValue: null }
    }
    const selectField: CatalogField = {
      ...field('fld_status', '状态'),
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: { options: [{ key: 'todo', label: '待处理', color: 'blue' }] },
        nullable: true,
        defaultValue: null
      }
    }
    const record: DataRecord = {
      ...records[0]!,
      id: 'rec_interactive',
      fields: {
        fld_title: '第一行',
        fld_url: 'https://current.example',
        fld_flag: false,
        fld_status: 'todo'
      }
    }
    const wrapper = mountGrid(
      { onUpdateCell: updateCell, onGridNotice: gridNotice },
      { fields: [fields[0]!, urlField, booleanField, selectField], records: [record] }
    )
    const cells = wrapper.findAll('.data-cell')

    const link = cells[1]!.find('a.cell-link')
    expect(link.exists()).toBe(true)
    const linkCopy = createClipboardEvent('copy')
    link.element.dispatchEvent(linkCopy)
    expect(linkCopy.defaultPrevented).toBe(false)
    expect(linkCopy.clipboardData?.getData('text/plain')).toBe('')
    const linkPaste = createClipboardEvent('paste', 'https://other.example')
    link.element.dispatchEvent(linkPaste)
    expect(linkPaste.defaultPrevented).toBe(false)

    const switchButton = cells[2]!.find('button')
    expect(switchButton.exists()).toBe(true)
    const switchCopy = createClipboardEvent('copy')
    switchButton.element.dispatchEvent(switchCopy)
    expect(switchCopy.defaultPrevented).toBe(false)
    expect(switchCopy.clipboardData?.getData('text/plain')).toBe('')
    const switchPaste = createClipboardEvent('paste', 'true')
    switchButton.element.dispatchEvent(switchPaste)
    expect(switchPaste.defaultPrevented).toBe(false)

    const titleCell = cells[0]!
    await titleCell.trigger('dblclick')
    await nextTick()
    const input = titleCell.find('input.cell-input')
    expect(input.exists()).toBe(true)
    const inputCopy = createClipboardEvent('copy')
    input.element.dispatchEvent(inputCopy)
    expect(inputCopy.defaultPrevented).toBe(false)
    expect(inputCopy.clipboardData?.getData('text/plain')).toBe('')
    const inputPaste = createClipboardEvent('paste', '覆盖')
    input.element.dispatchEvent(inputPaste)
    expect(inputPaste.defaultPrevented).toBe(false)
    expect(updateCell).not.toHaveBeenCalled()
    expect(gridNotice).not.toHaveBeenCalled()
    selectionSpy.mockRestore()
    wrapper.unmount()
  })

  it('still handles native copy and paste from non-interactive cell text and option pills', () => {
    const selectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => ''
    } as Selection)
    const updateCell = vi.fn()
    const gridNotice = vi.fn()
    const selectField: CatalogField = {
      ...field('fld_status', '状态'),
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: { options: [{ key: 'todo', label: '待处理', color: 'blue' }] },
        nullable: true,
        defaultValue: null
      }
    }
    const record: DataRecord = {
      ...records[0]!,
      id: 'rec_noninteractive',
      fields: { fld_title: '第一行', fld_status: 'todo' }
    }
    const wrapper = mountGrid(
      { onUpdateCell: updateCell, onGridNotice: gridNotice },
      { fields: [fields[0]!, selectField], records: [record] }
    )
    const cells = wrapper.findAll('.data-cell')

    const textCopy = createClipboardEvent('copy')
    cells[0]!.find('.cell-text').element.dispatchEvent(textCopy)
    expect(textCopy.defaultPrevented).toBe(true)
    expect(textCopy.clipboardData?.getData('text/plain')).toBe('第一行')
    const textPaste = createClipboardEvent('paste', '粘贴值')
    cells[0]!.find('.cell-text').element.dispatchEvent(textPaste)
    expect(textPaste.defaultPrevented).toBe(true)
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_noninteractive',
      fieldId: 'fld_title',
      value: '粘贴值'
    })

    updateCell.mockClear()
    const pill = cells[1]!.find('.jt-option-pill')
    expect(pill.exists()).toBe(true)
    const pillCopy = createClipboardEvent('copy')
    pill.element.dispatchEvent(pillCopy)
    expect(pillCopy.defaultPrevented).toBe(true)
    expect(pillCopy.clipboardData?.getData('text/plain')).toBe('待处理')
    const pillPaste = createClipboardEvent('paste', '待处理')
    pill.element.dispatchEvent(pillPaste)
    expect(pillPaste.defaultPrevented).toBe(true)
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_noninteractive',
      fieldId: 'fld_status',
      value: 'todo'
    })
    expect(gridNotice).toHaveBeenCalledWith('已复制单元格内容')
    selectionSpy.mockRestore()
    wrapper.unmount()
  })

  it('ignores Ctrl/Cmd+Shift+C and Ctrl/Cmd+Shift+V clipboard chords', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const readText = vi.fn().mockResolvedValue('粘贴值')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText, readText }
    })
    const updateCell = vi.fn()
    const gridNotice = vi.fn()
    const gridError = vi.fn()
    const wrapper = mountGrid({
      onUpdateCell: updateCell,
      onGridNotice: gridNotice,
      onGridError: gridError
    })
    const cell = wrapper.findAll('.data-cell')[0]!
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      const trustedCopy = dispatchTrustedKeydown(cell.element, {
        key: 'c',
        shiftKey: true,
        ...modifier
      })
      expect(trustedCopy.defaultPrevented).toBe(false)
      const trustedPaste = dispatchTrustedKeydown(cell.element, {
        key: 'v',
        shiftKey: true,
        ...modifier
      })
      expect(trustedPaste.defaultPrevented).toBe(false)
      for (const key of ['c', 'v']) {
        const synthetic = new KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
          shiftKey: true,
          ...modifier
        })
        cell.element.dispatchEvent(synthetic)
        expect(synthetic.defaultPrevented).toBe(false)
      }
    }
    await waitForClipboardFallbackTimer()
    await flushPromises()
    expect(writeText).not.toHaveBeenCalled()
    expect(readText).not.toHaveBeenCalled()
    expect(updateCell).not.toHaveBeenCalled()
    expect(gridNotice).not.toHaveBeenCalled()
    expect(gridError).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('discards a deferred clipboard read after a newer edit commits in the same cell', async () => {
    const deferredRead = createDeferred<string>()
    const readText = vi.fn().mockReturnValue(deferredRead.promise)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined), readText }
    })
    const updateCell = vi.fn()
    const gridError = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell, onGridError: gridError })
    const cell = wrapper.findAll('.data-cell')[0]!
    await cell.trigger('keydown', { key: 'v', ctrlKey: true })
    expect(readText).toHaveBeenCalledTimes(1)

    await cell.trigger('dblclick')
    await nextTick()
    const input = cell.find('.cell-input')
    await input.setValue('新标题')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(updateCell).toHaveBeenCalledTimes(1)
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_1',
      fieldId: 'fld_title',
      value: '新标题'
    })

    deferredRead.resolve('过期粘贴')
    await flushPromises()
    expect(updateCell).toHaveBeenCalledTimes(1)
    expect(updateCell).toHaveBeenCalledWith({
      recordId: 'rec_1',
      fieldId: 'fld_title',
      value: '新标题'
    })
    expect(gridError).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('discards a deferred clipboard read after focus moves to another cell', async () => {
    const deferredRead = createDeferred<string>()
    const readText = vi.fn().mockReturnValue(deferredRead.promise)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined), readText }
    })
    const updateCell = vi.fn()
    const gridError = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell, onGridError: gridError })
    const cells = wrapper.findAll('.data-cell')
    const cellA = cells[0]!
    const cellB = cells[1]!
    ;(cellA.element as HTMLElement).focus()
    await cellA.trigger('keydown', { key: 'v', ctrlKey: true })
    expect(readText).toHaveBeenCalledTimes(1)

    ;(cellB.element as HTMLElement).focus()
    deferredRead.resolve('过期粘贴')
    await flushPromises()
    expect(updateCell).not.toHaveBeenCalled()
    expect(gridError).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('discards a deferred clipboard read after unmount', async () => {
    const deferredRead = createDeferred<string>()
    const readText = vi.fn().mockReturnValue(deferredRead.promise)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined), readText }
    })
    const updateCell = vi.fn()
    const gridError = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell, onGridError: gridError })
    const cell = wrapper.findAll('.data-cell')[0]!
    ;(cell.element as HTMLElement).focus()
    await cell.trigger('keydown', { key: 'v', ctrlKey: true })
    expect(readText).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    deferredRead.resolve('过期粘贴')
    await flushPromises()
    expect(updateCell).not.toHaveBeenCalled()
    expect(gridError).not.toHaveBeenCalled()
  })

  it('discards a deferred clipboard rejection after focus moves', async () => {
    const deferredRead = createDeferred<string>()
    const readText = vi.fn().mockReturnValue(deferredRead.promise)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined), readText }
    })
    const updateCell = vi.fn()
    const gridError = vi.fn()
    const wrapper = mountGrid({ onUpdateCell: updateCell, onGridError: gridError })
    const cells = wrapper.findAll('.data-cell')
    const cellA = cells[0]!
    const cellB = cells[1]!
    ;(cellA.element as HTMLElement).focus()
    await cellA.trigger('keydown', { key: 'v', ctrlKey: true })
    expect(readText).toHaveBeenCalledTimes(1)

    ;(cellB.element as HTMLElement).focus()
    deferredRead.reject(new Error('clipboard denied'))
    await flushPromises()
    expect(updateCell).not.toHaveBeenCalled()
    expect(gridError).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('ignores Ctrl/Cmd+Shift+Z redo chords on focused cells and child content', () => {
    const undo = vi.fn()
    const wrapper = mountGrid({ onUndo: undo })
    const cell = wrapper.findAll('.data-cell')[0]!
    const text = cell.find('.cell-text')
    const targets = [cell.element, text.element]
    for (const target of targets) {
      for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
        const event = new KeyboardEvent('keydown', {
          key: 'z',
          bubbles: true,
          cancelable: true,
          shiftKey: true,
          ...modifier
        })
        target.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(false)
      }
    }
    expect(undo).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('DataGrid frozen first column', () => {
  it('marks the first visible column as frozen across header, body and summary', () => {
    const wrapper = mountReorderGrid(
      {
        frozenColumns: 1,
        columnSummaries: { [fields[0]?.fieldId ?? '']: 'count_all' },
        summaryResults: {
          [fields[0]?.fieldId ?? '']: {
            fieldId: fields[0]?.fieldId,
            op: 'count_all',
            value: 2
          }
        }
      },
      {}
    )
    const headers = wrapper.findAll('th.field-header')
    expect(headers[0]?.classes()).toContain('frozen-first-column')
    expect(headers[1]?.classes()).not.toContain('frozen-first-column')
    const firstRowCells = wrapper.findAll('.data-row')[0]?.findAll('.data-cell') ?? []
    expect(firstRowCells[0]?.classes()).toContain('frozen-first-column')
    expect(firstRowCells[1]?.classes()).not.toContain('frozen-first-column')
    const summaryCells = wrapper.findAll('.summary-cell')
    expect(summaryCells[0]?.classes()).toContain('frozen-first-column')
    expect(summaryCells[1]?.classes()).not.toContain('frozen-first-column')
    expect(dataGridSource).toContain('.data-cell.frozen-first-column')
    expect(dataGridSource).toContain('position: sticky')
    expect(dataGridSource).toContain('left: 62px')
    wrapper.unmount()
  })

  it('toggles freeze from the column header menu', async () => {
    const toggleFreeze = vi.fn()
    const unfrozen = mountReorderGrid({}, { onToggleFreezeFirstColumn: toggleFreeze })
    expect(unfrozen.text()).toContain('冻结首列')
    const dropdown = unfrozen.findAllComponents({ name: 'ADropdown' })[0]
    dropdown?.vm.$emit('select', 'toggle-freeze-first-column')
    expect(toggleFreeze).toHaveBeenCalledTimes(1)
    unfrozen.unmount()

    const frozen = mountReorderGrid({ frozenColumns: 1 })
    expect(frozen.text()).toContain('取消冻结首列')
    frozen.unmount()
  })
})

describe('DataGrid inline quick-add row', () => {
  it('activates inline input, validates and submits quick-add-record on Enter', async () => {
    const quickAdd = vi.fn(
      (payload: { fields: Record<string, unknown>; done?: (ok: boolean) => void }) => {
        payload.done?.(true)
      }
    )
    const addRecord = vi.fn()
    const wrapper = mountGrid({ onQuickAddRecord: quickAdd, onAddRecord: addRecord })
    const quickCell = wrapper.find('.quick-add-cell')
    expect(quickCell.exists()).toBe(true)
    expect(wrapper.find('.add-row-button').text()).toContain('完整表单')

    await quickCell.trigger('click')
    await nextTick()
    const input = wrapper.find('.quick-add-input')
    expect(input.exists()).toBe(true)
    expect(document.activeElement).toBe(input.element)
    await input.setValue('新记录')
    await input.trigger('keydown', { key: 'Enter' })
    expect(quickAdd).toHaveBeenCalledWith({
      fields: { fld_title: '新记录' },
      done: expect.any(Function)
    })
    expect(wrapper.find('.quick-add-input').exists()).toBe(false)

    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    await wrapper.find('.quick-add-input').setValue('取消值')
    await wrapper.find('.quick-add-input').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.quick-add-input').exists()).toBe(false)
    expect(quickAdd).toHaveBeenCalledTimes(1)

    await wrapper.find('.add-row-button').trigger('click')
    expect(addRecord).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })


  it('keeps the quick-add draft and unlocks after async failure while ignoring duplicate submits and Escape', async () => {
    const pending: Array<(ok: boolean) => void> = []
    const quickAdd = vi.fn((payload: { done?: (ok: boolean) => void }) => {
      pending.push(payload.done!)
    })
    const wrapper = mountGrid({ onQuickAddRecord: quickAdd })
    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    const input = wrapper.find('.quick-add-input')
    await input.setValue('草稿值')
    await input.trigger('keydown', { key: 'Enter' })
    await nextTick()
    expect(quickAdd).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.quick-add-input').attributes('disabled')).toBeDefined()

    await wrapper.find('.quick-add-input').trigger('keydown', { key: 'Enter' })
    await wrapper.find('.quick-add-input').trigger('keydown', { key: 'Escape' })
    await nextTick()
    expect(quickAdd).toHaveBeenCalledTimes(1)
    const stillOpen = wrapper.find('.quick-add-input')
    expect(stillOpen.exists()).toBe(true)
    expect((stillOpen.element as HTMLInputElement).value).toBe('草稿值')
    expect(stillOpen.attributes('disabled')).toBeDefined()

    pending[0]?.(false)
    await nextTick()
    const restored = wrapper.find('.quick-add-input')
    expect(restored.exists()).toBe(true)
    expect((restored.element as HTMLInputElement).value).toBe('草稿值')
    expect(restored.attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(restored.element)

    await restored.setValue('修正值')
    await restored.trigger('keydown', { key: 'Enter' })
    expect(quickAdd).toHaveBeenCalledTimes(2)
    pending[1]?.(true)
    await nextTick()
    expect(wrapper.find('.quick-add-input').exists()).toBe(false)
    wrapper.unmount()
  })

  it('submits from the confirm button and cancels a non-empty draft from the cancel button', async () => {
    const quickAdd = vi.fn(
      (payload: { fields: Record<string, unknown>; done?: (ok: boolean) => void }) => {
        payload.done?.(true)
      }
    )
    const wrapper = mountGrid({ onQuickAddRecord: quickAdd })
    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    const input = wrapper.find('.quick-add-input')
    expect(input.attributes('placeholder')).toBe('输入 标题，Enter 新增 / Esc 取消')
    await input.setValue('按钮新增')
    const confirmButton = wrapper.find('.quick-add-confirm')
    expect(confirmButton.text()).toBe('新增')
    expect(confirmButton.attributes('aria-label')).toBe('确认快速新增')
    await confirmButton.trigger('click')
    expect(quickAdd).toHaveBeenCalledWith({
      fields: { fld_title: '按钮新增' },
      done: expect.any(Function)
    })
    expect(wrapper.find('.quick-add-input').exists()).toBe(false)

    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    await wrapper.find('.quick-add-input').setValue('取消草稿')
    const cancelButton = wrapper.find('.quick-add-cancel')
    expect(cancelButton.text()).toBe('取消')
    expect(cancelButton.attributes('aria-label')).toBe('取消快速新增')
    await cancelButton.trigger('click')
    expect(wrapper.find('.quick-add-input').exists()).toBe(false)
    expect(quickAdd).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('disables quick-add confirm/cancel buttons while submitting and ignores their clicks', async () => {
    const pending: Array<(ok: boolean) => void> = []
    const quickAdd = vi.fn((payload: { done?: (ok: boolean) => void }) => {
      pending.push(payload.done!)
    })
    const wrapper = mountGrid({ onQuickAddRecord: quickAdd })
    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    await wrapper.find('.quick-add-input').setValue('提交中')
    await wrapper.find('.quick-add-input').trigger('keydown', { key: 'Enter' })
    await nextTick()
    const confirmButton = wrapper.find('.quick-add-confirm')
    const cancelButton = wrapper.find('.quick-add-cancel')
    expect(confirmButton.attributes('disabled')).toBeDefined()
    expect(cancelButton.attributes('disabled')).toBeDefined()
    await cancelButton.trigger('click')
    await confirmButton.trigger('click')
    expect(quickAdd).toHaveBeenCalledTimes(1)
    const stillOpen = wrapper.find('.quick-add-input')
    expect(stillOpen.exists()).toBe(true)
    expect((stillOpen.element as HTMLInputElement).value).toBe('提交中')
    pending[0]?.(true)
    await nextTick()
    expect(wrapper.find('.quick-add-input').exists()).toBe(false)
    wrapper.unmount()
  })

  it('auto-closes on empty blur but keeps a non-empty draft open on blur', async () => {
    const wrapper = mountGrid()
    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    const emptyInput = wrapper.find('.quick-add-input')
    await emptyInput.trigger('blur')
    await nextTick()
    expect(wrapper.find('.quick-add-input').exists()).toBe(false)

    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    const input = wrapper.find('.quick-add-input')
    await input.setValue('    ')
    await input.trigger('blur')
    await nextTick()
    expect(wrapper.find('.quick-add-input').exists()).toBe(false)

    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    const draftInput = wrapper.find('.quick-add-input')
    await draftInput.setValue('保留草稿')
    await draftInput.trigger('blur')
    await nextTick()
    const kept = wrapper.find('.quick-add-input')
    expect(kept.exists()).toBe(true)
    expect((kept.element as HTMLInputElement).value).toBe('保留草稿')
    wrapper.unmount()
  })

  it('ignores quick-add Enter and Escape during IME composition', async () => {
    const quickAdd = vi.fn(
      (payload: { fields: Record<string, unknown>; done?: (ok: boolean) => void }) => {
        payload.done?.(true)
      }
    )
    const wrapper = mountGrid({ onQuickAddRecord: quickAdd })
    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    const input = wrapper.find('.quick-add-input')
    await input.setValue('中文')
    await input.trigger('compositionstart')
    await input.trigger('keydown', { key: 'Enter' })
    await input.trigger('keydown', { key: 'Escape' })
    await nextTick()
    expect(quickAdd).not.toHaveBeenCalled()
    expect(wrapper.find('.quick-add-input').exists()).toBe(true)

    await input.trigger('compositionend')
    const composingEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true
    })
    Object.defineProperty(composingEnter, 'isComposing', { value: true })
    input.element.dispatchEvent(composingEnter)
    await nextTick()
    expect(quickAdd).not.toHaveBeenCalled()

    const keyCodeEscape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    })
    Object.defineProperty(keyCodeEscape, 'keyCode', { value: 229 })
    input.element.dispatchEvent(keyCodeEscape)
    await nextTick()
    expect(wrapper.find('.quick-add-input').exists()).toBe(true)

    await input.trigger('keydown', { key: 'Enter' })
    expect(quickAdd).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.quick-add-input').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps a composing draft open and submits only after compositionend commits the value', async () => {
    const quickAdd = vi.fn(
      (payload: { fields: Record<string, unknown>; done?: (ok: boolean) => void }) => {
        payload.done?.(true)
      }
    )
    const wrapper = mountGrid({ onQuickAddRecord: quickAdd })
    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    const input = wrapper.find('.quick-add-input')

    await input.trigger('compositionstart')
    const composingInput = input.element as HTMLInputElement
    composingInput.value = '中文'
    composingInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect((wrapper.find('.quick-add-input').element as HTMLInputElement).value).toBe('中文')

    await wrapper.find('.quick-add-confirm').trigger('click')
    await nextTick()
    expect(quickAdd).not.toHaveBeenCalled()
    expect(wrapper.find('.quick-add-input').exists()).toBe(true)

    await wrapper.find('.quick-add-input').trigger('blur')
    await nextTick()
    const blurredInput = wrapper.find('.quick-add-input')
    expect(blurredInput.exists()).toBe(true)
    expect((blurredInput.element as HTMLInputElement).value).toBe('中文')

    await blurredInput.trigger('compositionend')
    const committedInput = wrapper.find('.quick-add-input')
    const committedElement = committedInput.element as HTMLInputElement
    committedElement.value = '中文'
    committedElement.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    await wrapper.find('.quick-add-confirm').trigger('click')
    await nextTick()
    expect(quickAdd).toHaveBeenCalledTimes(1)
    expect(quickAdd).toHaveBeenCalledWith({
      fields: { fld_title: '中文' },
      done: expect.any(Function)
    })
    expect(wrapper.find('.quick-add-input').exists()).toBe(false)

    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    const cancelInput = wrapper.find('.quick-add-input')
    await cancelInput.trigger('compositionstart')
    const cancelElement = cancelInput.element as HTMLInputElement
    cancelElement.value = '取消中'
    await wrapper.find('.quick-add-cancel').trigger('click')
    await nextTick()
    expect(wrapper.find('.quick-add-input').exists()).toBe(false)
    expect(quickAdd).toHaveBeenCalledTimes(1)

    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    await wrapper.find('.quick-add-input').setValue('取消后新增')
    await wrapper.find('.quick-add-confirm').trigger('click')
    await nextTick()
    expect(quickAdd).toHaveBeenCalledTimes(2)
    expect(quickAdd).toHaveBeenLastCalledWith({
      fields: { fld_title: '取消后新增' },
      done: expect.any(Function)
    })
    wrapper.unmount()
  })

  it('reports grid-error for invalid quick-add input', async () => {
    const integerField: CatalogField = {
      ...field('fld_count', '数量'),
      fieldType: 'integer',
      definition: { type: 'integer', config: {}, nullable: true, defaultValue: null }
    }
    const quickAdd = vi.fn()
    const gridError = vi.fn()
    const wrapper = mountGrid(
      { onQuickAddRecord: quickAdd, onGridError: gridError },
      { fields: [integerField], records: [] }
    )
    await wrapper.find('.quick-add-cell').trigger('click')
    await nextTick()
    await wrapper.find('.quick-add-input').setValue('abc')
    await wrapper.find('.quick-add-input').trigger('keydown', { key: 'Enter' })
    expect(quickAdd).not.toHaveBeenCalled()
    expect(gridError).toHaveBeenCalledWith(expect.stringContaining('整数'))
    wrapper.unmount()
  })

  it('hides inline quick-add when another field is required without a default but keeps the form button', async () => {
    const requiredField: CatalogField = {
      ...field('fld_required', '必填'),
      definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
    }
    const addRecord = vi.fn()
    const wrapper = mountGrid(
      { onAddRecord: addRecord },
      { fields: [fields[0]!, requiredField], records: records }
    )
    expect(wrapper.find('.quick-add-cell').exists()).toBe(false)
    await wrapper.find('.add-row-button').trigger('click')
    expect(addRecord).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})


describe('DataGrid clickable relation chips', () => {
  it('emits open-linked-record without selecting the row', async () => {
    const relationField: CatalogField = {
      ...field('fld_owner', '负责人'),
      fieldType: 'relation',
      definition: {
        type: 'relation',
        config: {
          targetTableId: 'tbl_people',
          labelFieldId: 'fld_name',
          cardinality: 'SINGLE',
          onDelete: 'SET_NULL'
        },
        nullable: true,
        defaultValue: null
      }
    }
    const record: DataRecord = {
      id: 'rec_task',
      version: 1,
      fields: { fld_owner: 'rec_person' },
      expandedRelations: {
        fld_owner: [{ recordId: 'rec_person', label: '陈敏', deleted: false }]
      },
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    }
    const onOpenLinkedRecord = vi.fn()
    const onSelectRecord = vi.fn()
    const wrapper = mountGrid(
      { onOpenLinkedRecord, onSelectRecord },
      { fields: [relationField], records: [record] }
    )
    const chip = wrapper.find('button.relation-entity-chip')
    expect(chip.exists()).toBe(true)
    expect(chip.attributes('type')).toBe('button')
    expect(chip.attributes('aria-label')).toContain('跳转到关联记录 陈敏')
    await chip.trigger('click')
    expect(onOpenLinkedRecord).toHaveBeenCalledWith({
      targetTableId: 'tbl_people',
      targetRecordId: 'rec_person',
      sourceRecord: expect.objectContaining({ id: 'rec_task' })
    })
    expect(onSelectRecord).not.toHaveBeenCalled()
    expect(wrapper.emitted('select-record')).toBeUndefined()
    wrapper.unmount()
  })
})
