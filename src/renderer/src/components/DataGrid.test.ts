// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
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
  selection: { fields?: CatalogField[]; records?: DataRecord[] } = {}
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
