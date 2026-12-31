// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import type {
  CalendarViewConfig,
  CatalogField,
  FieldDefinition,
  FieldType,
  GalleryViewConfig,
  KanbanViewConfig,
  NamedViewType
} from '@shared/catalog/catalog-types'
import type { QueryGroupSpec } from '@shared/query-dsl/query-dsl-types'
import WorkspaceToolbar from './WorkspaceToolbar.vue'

const now = '2026-01-01T00:00:00.000Z'

function toolbarField(
  fieldId: string,
  displayName: string,
  fieldType: FieldType,
  options: { unique?: boolean; definition?: FieldDefinition } = {}
): CatalogField {
  return {
    fieldId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName,
    fieldType,
    ordinal: 0,
    unique: options.unique ?? false,
    definition: options.definition ?? {
      type: 'short_text',
      config: {},
      nullable: true,
      defaultValue: null
    },
    createdAt: now,
    updatedAt: now
  }
}

const roleField = toolbarField('fld_role', '决策角色', 'single_select', {
  definition: {
    type: 'single_select',
    config: {
      options: [
        { key: 'decision', label: '决策者', color: 'blue' },
        { key: 'user', label: '使用者', color: 'green' }
      ]
    },
    nullable: true,
    defaultValue: null
  }
})
const nameField = toolbarField('fld_name', '姓名', 'short_text', { unique: true })
const activeField = toolbarField('fld_active', '活跃', 'boolean', {
  definition: { type: 'boolean', config: {}, nullable: true, defaultValue: null }
})
const companyField = toolbarField('fld_company', '所属公司', 'relation', {
  definition: {
    type: 'relation',
    config: {
      cardinality: 'SINGLE',
      targetTableId: 'tbl_companies',
      labelFieldId: 'fld_company_name',
      onDelete: 'SET_NULL'
    },
    nullable: true,
    defaultValue: null
  }
})
const teamsField = toolbarField('fld_teams', '相关团队', 'relation', {
  definition: {
    type: 'relation',
    config: {
      cardinality: 'MULTIPLE',
      targetTableId: 'tbl_teams',
      labelFieldId: 'fld_team_name',
      onDelete: 'SET_NULL'
    },
    nullable: true,
    defaultValue: null
  }
})
const tagsField = toolbarField('fld_tags', '标签', 'multi_select', {
  definition: {
    type: 'multi_select',
    config: { options: [{ key: 'vip', label: 'VIP', color: 'amber' }] },
    nullable: true,
    defaultValue: null
  }
})
const noteField = toolbarField('fld_note', '备注', 'long_text')
const createdField = toolbarField('fld_created', '创建日期', 'date', {
  definition: { type: 'date', config: {}, nullable: true, defaultValue: null }
})

const toolbarFields = [
  nameField,
  noteField,
  tagsField,
  roleField,
  activeField,
  companyField,
  teamsField,
  createdField
]

const PopoverStub = defineComponent({
  name: 'APopover',
  setup(_, { slots }) {
    return () => h('div', [slots.default?.(), slots.content?.()])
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

function mountToolbar(
  overrides: Partial<{
    groups: QueryGroupSpec[]
    hiddenFieldIds: string[]
    fields: CatalogField[]
    viewType: NamedViewType
    kanbanConfig: KanbanViewConfig | null
    calendarConfig: CalendarViewConfig | null
    galleryConfig: GalleryViewConfig | null
  }> = {},
  listeners: Record<string, unknown> = {}
) {
  return mount(WorkspaceToolbar, {
    attachTo: document.body,
    attrs: listeners,
    props: {
      fields: overrides.fields ?? toolbarFields,
      searchKeyword: '',
      filter: { kind: 'matchAll' as const },
      sorts: [],
      groups: overrides.groups ?? [],
      hiddenFieldIds: overrides.hiddenFieldIds ?? [],
      loading: false,
      viewType: overrides.viewType ?? 'grid',
      kanbanConfig: overrides.kanbanConfig ?? null,
      calendarConfig: overrides.calendarConfig ?? null,
      galleryConfig: overrides.galleryConfig ?? null
    },
    global: {
      components: {
        'a-popover': PopoverStub,
        APopover: PopoverStub,
        'a-select': SelectStub,
        ASelect: SelectStub
      }
    }
  })
}

function buttonByText(wrapper: ReturnType<typeof mountToolbar>, text: string) {
  const button = wrapper.findAll('button').find((candidate) => candidate.text().includes(text))
  if (!button) {
    throw new Error(`button not found: ${text}`)
  }
  return button
}

describe('WorkspaceToolbar grouping strategy', () => {
  it('defaults new groups to the single-select field instead of the unique name column', async () => {
    const updateGroups = vi.fn()
    const wrapper = mountToolbar({}, { 'onUpdate:groups': updateGroups })
    await buttonByText(wrapper, '+ 添加分组').trigger('click')

    expect(updateGroups).toHaveBeenCalledWith([
      { fieldId: roleField.fieldId, direction: 'ASC' }
    ])
    wrapper.unmount()
  })

  it('prefers boolean and single relations before unique scalars', async () => {
    const updateGroups = vi.fn()
    const wrapper = mountToolbar(
      { fields: [nameField, activeField, companyField] },
      { 'onUpdate:groups': updateGroups }
    )
    await buttonByText(wrapper, '+ 添加分组').trigger('click')

    expect(updateGroups).toHaveBeenCalledWith([
      { fieldId: activeField.fieldId, direction: 'ASC' }
    ])
    wrapper.unmount()
  })

  it('offers only groupable scalar fields in the group field select', () => {
    const wrapper = mountToolbar({ groups: [{ fieldId: roleField.fieldId, direction: 'ASC' }] })
    const select = wrapper.find('.group-panel .group-field-select')
    const optionValues = select.findAll('option').map((option) => option.element.value)

    expect(optionValues).toContain(roleField.fieldId)
    expect(optionValues).toContain(activeField.fieldId)
    expect(optionValues).toContain(companyField.fieldId)
    expect(optionValues).toContain(createdField.fieldId)
    expect(optionValues).not.toContain(tagsField.fieldId)
    expect(optionValues).not.toContain(noteField.fieldId)
    expect(optionValues).not.toContain(teamsField.fieldId)
    wrapper.unmount()
  })

  it('lets users change the grouped field and direction with Chinese labels', async () => {
    const updateGroups = vi.fn()
    const wrapper = mountToolbar(
      { groups: [{ fieldId: roleField.fieldId, direction: 'ASC' }] },
      { 'onUpdate:groups': updateGroups }
    )

    await wrapper.find('.group-panel .group-field-select').setValue(activeField.fieldId)
    expect(updateGroups).toHaveBeenLastCalledWith([
      { fieldId: activeField.fieldId, direction: 'ASC' }
    ])
    await wrapper.setProps({ groups: [{ fieldId: activeField.fieldId, direction: 'ASC' }] })

    const directionButtons = wrapper.findAll('.group-panel .jt-segment-button')
    expect(directionButtons.map((button) => button.text())).toEqual(['升序', '降序'])
    await directionButtons[1]?.trigger('click')
    expect(updateGroups).toHaveBeenLastCalledWith([
      { fieldId: activeField.fieldId, direction: 'DESC' }
    ])
    wrapper.unmount()
  })

  it('warns when the grouped field is unique and clears all groups', async () => {
    const updateGroups = vi.fn()
    const wrapper = mountToolbar(
      { groups: [{ fieldId: nameField.fieldId, direction: 'ASC' }] },
      { 'onUpdate:groups': updateGroups }
    )
    expect(wrapper.find('.group-warning').text()).toContain('唯一字段可能导致每条记录单独成组')

    const groupClear = wrapper
      .find('.group-panel')
      .findAll('button')
      .find((button) => button.text().includes('清空'))
    if (!groupClear) {
      throw new Error('group clear button not found')
    }
    await groupClear.trigger('click')
    expect(updateGroups).toHaveBeenLastCalledWith([])
    wrapper.unmount()
  })
})

describe('WorkspaceToolbar fields popover', () => {
  it('filters fields by search and toggles column visibility', async () => {
    const toggleField = vi.fn()
    const wrapper = mountToolbar({}, { onToggleField: toggleField })
    expect(wrapper.findAll('.fields-panel .field-toggle-row')).toHaveLength(toolbarFields.length)

    const search = wrapper.find('.fields-panel .fields-search-input')
    await search.setValue('角色')
    const rows = wrapper.findAll('.fields-panel .field-toggle-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.text()).toContain('决策角色')

    await rows[0]?.find('input[type="checkbox"]').trigger('change')
    expect(toggleField).toHaveBeenCalledWith(roleField.fieldId)
    wrapper.unmount()
  })

  it('never hides the last visible column and restores all fields', async () => {
    const hiddenFieldIds = toolbarFields
      .filter((field) => field.fieldId !== roleField.fieldId)
      .map((field) => field.fieldId)
    const toggleField = vi.fn()
    const showAllFields = vi.fn()
    const wrapper = mountToolbar(
      { hiddenFieldIds },
      { onToggleField: toggleField, onShowAllFields: showAllFields }
    )

    const roleRow = wrapper
      .findAll('.fields-panel .field-toggle-row')
      .find((row) => row.text().includes('决策角色'))
    if (!roleRow) {
      throw new Error('role row not found')
    }
    const checkbox = roleRow.find('input[type="checkbox"]')
    expect(checkbox.attributes('disabled')).toBeDefined()
    await checkbox.trigger('change')
    expect(toggleField).not.toHaveBeenCalled()

    await buttonByText(wrapper, '全部显示').trigger('click')
    // One batched event lets the store refresh configured summaries exactly once.
    expect(showAllFields).toHaveBeenCalledTimes(1)
    expect(toggleField).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('keeps at least one column when hiding non-primary fields', async () => {
    const toggleField = vi.fn()
    const wrapper = mountToolbar({}, { onToggleField: toggleField })
    await buttonByText(wrapper, '隐藏非首列').trigger('click')

    expect(toggleField).toHaveBeenCalledTimes(toolbarFields.length - 1)
    const toggledIds = toggleField.mock.calls.map((call) => call[0])
    expect(toggledIds).not.toContain(toolbarFields[0]?.fieldId)
    wrapper.unmount()
  })
})

describe('WorkspaceToolbar hide-non-primary column semantics', () => {
  const aField = toolbarField('fld_a', '甲列', 'short_text')
  const bField = toolbarField('fld_b', '乙列', 'short_text')
  const cField = toolbarField('fld_c', '丙列', 'short_text')
  const abcFields = [aField, bField, cField]

  function hideButton(wrapper: ReturnType<typeof mountToolbar>) {
    const button = wrapper.findAll('.fields-panel button').find((candidate) =>
      candidate.text().includes('隐藏非首列')
    )
    if (!button) {
      throw new Error('hide non-primary button missing')
    }
    return button
  }

  it('restores the first catalog column and hides every other visible column', async () => {
    const toggleField = vi.fn()
    const wrapper = mountToolbar(
      { fields: abcFields, hiddenFieldIds: [aField.fieldId] },
      { onToggleField: toggleField }
    )

    await hideButton(wrapper).trigger('click')

    expect(toggleField.mock.calls.map((call) => call[0])).toEqual([
      aField.fieldId,
      bField.fieldId,
      cField.fieldId
    ])
    wrapper.unmount()
  })

  it('re-enables when the first column is hidden and only one other column is visible', async () => {
    const toggleField = vi.fn()
    const wrapper = mountToolbar(
      { fields: abcFields, hiddenFieldIds: [aField.fieldId, cField.fieldId] },
      { onToggleField: toggleField }
    )

    const button = hideButton(wrapper)
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')

    expect(toggleField.mock.calls.map((call) => call[0])).toEqual([
      aField.fieldId,
      bField.fieldId
    ])
    wrapper.unmount()
  })

  it('is disabled when only the first catalog column is visible', () => {
    const wrapper = mountToolbar({
      fields: abcFields,
      hiddenFieldIds: [bField.fieldId, cField.fieldId]
    })
    expect(hideButton(wrapper).attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})

function stubToolbarRowRects(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    width: 240,
    height: 28,
    top: 0,
    left: 0,
    right: 240,
    bottom: 28,
    toJSON: () => ({})
  } as DOMRect)
}

describe('WorkspaceToolbar fields popover reordering', () => {
  it('drags a row below another and emits the full-list target ordinal', async () => {
    stubToolbarRowRects()
    const reorderField = vi.fn()
    const wrapper = mountToolbar({}, { onReorderField: reorderField })
    const rows = wrapper.findAll('.fields-panel .field-toggle-row')
    expect(rows[0]?.attributes('draggable')).toBe('true')
    expect(rows[0]?.find('.field-drag-grip').text()).toBe('⋮⋮')

    await rows[0]?.trigger('dragstart')
    await rows[1]?.trigger('dragover', { clientY: 20 })
    expect(rows[1]?.classes()).toContain('drop-target-below')
    await rows[1]?.trigger('drop')

    expect(reorderField).toHaveBeenCalledWith({
      fieldId: toolbarFields[0]?.fieldId,
      targetOrdinal: 1
    })
    vi.restoreAllMocks()
    wrapper.unmount()
  })

  it('exposes keyboard-friendly up/down buttons disabled at the edges', async () => {
    const reorderField = vi.fn()
    const wrapper = mountToolbar({}, { onReorderField: reorderField })
    const rows = wrapper.findAll('.fields-panel .field-toggle-row')
    expect(
      rows[0]?.find('button[aria-label="上移 姓名"]').attributes('disabled')
    ).toBeDefined()
    expect(
      wrapper
        .findAll('.fields-panel .field-toggle-row')
        .at(-1)
        ?.find(`button[aria-label="下移 ${toolbarFields.at(-1)?.displayName}"]`)
        .attributes('disabled')
    ).toBeDefined()

    await rows[0]?.find('button[aria-label="下移 姓名"]').trigger('click')
    expect(reorderField).toHaveBeenLastCalledWith({
      fieldId: toolbarFields[0]?.fieldId,
      targetOrdinal: 1
    })

    await rows[1]?.find('button[aria-label="上移 备注"]').trigger('click')
    expect(reorderField).toHaveBeenLastCalledWith({
      fieldId: toolbarFields[1]?.fieldId,
      targetOrdinal: 0
    })
    wrapper.unmount()
  })

  it('disables dragging while the field search filters the list', async () => {
    const reorderField = vi.fn()
    const wrapper = mountToolbar({}, { onReorderField: reorderField })
    await wrapper.find('.fields-panel .fields-search-input').setValue('角色')

    const rows = wrapper.findAll('.fields-panel .field-toggle-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.attributes('draggable')).toBe('false')
    expect(rows[0]?.find('.field-drag-grip').exists()).toBe(false)
    expect(rows[0]?.find('.field-order-actions').exists()).toBe(false)
    expect(wrapper.find('.fields-reorder-hint').text()).toBe('清空搜索后可拖拽调序')

    await rows[0]?.trigger('dragstart')
    expect(reorderField).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('WorkspaceToolbar view type switcher and Kanban settings', () => {
  const priorityField = toolbarField('fld_priority', '优先级', 'single_select', {
    definition: {
      type: 'single_select',
      config: {
        options: [
          { key: 'high', label: '高', color: 'red' },
          { key: 'low', label: '低', color: 'gray' }
        ]
      },
      nullable: true,
      defaultValue: null
    }
  })

  it('renders a compact radiogroup and emits view type changes', async () => {
    const updateViewType = vi.fn()
    const wrapper = mountToolbar({}, { 'onUpdate:viewType': updateViewType })
    const group = wrapper.find('[role="radiogroup"]')
    expect(group.exists()).toBe(true)
    const options = group.findAll('[role="radio"]')
    expect(options.map((option) => option.text())).toEqual(['表格', '看板', '日历', '画廊'])
    expect(options[0]?.attributes('aria-checked')).toBe('true')
    expect(options[1]?.attributes('aria-checked')).toBe('false')
    expect(options[2]?.attributes('aria-checked')).toBe('false')
    expect(options[3]?.attributes('aria-checked')).toBe('false')

    await options[1]?.trigger('click')
    expect(updateViewType).toHaveBeenCalledWith('kanban')

    await options[0]?.trigger('click')
    expect(updateViewType).toHaveBeenCalledTimes(1)

    await options[2]?.trigger('click')
    expect(updateViewType).toHaveBeenLastCalledWith('calendar')

    await options[3]?.trigger('click')
    expect(updateViewType).toHaveBeenLastCalledWith('gallery')
    wrapper.unmount()
  })

  it('hides grid-only Group and Fields controls in Kanban mode and shows board settings', () => {
    const wrapper = mountToolbar({ viewType: 'kanban' })
    const buttonTexts = wrapper.findAll('button').map((button) => button.text())
    expect(buttonTexts.some((text) => text.includes('分组'))).toBe(false)
    expect(buttonTexts.some((text) => text === '字段')).toBe(false)
    expect(buttonTexts.some((text) => text.includes('看板设置'))).toBe(true)
    expect(wrapper.find('.toolbar-search-input').exists()).toBe(true)
    wrapper.unmount()
  })

  it('emits group field, card summary field and hide-empty-columns changes', async () => {
    const setGroupField = vi.fn()
    const toggleCardField = vi.fn()
    const setHideEmpty = vi.fn()
    const wrapper = mountToolbar(
      {
        fields: [nameField, roleField, priorityField, noteField, activeField],
        viewType: 'kanban',
        kanbanConfig: {
          groupFieldId: roleField.fieldId,
          cardFieldIds: [activeField.fieldId],
          hideEmptyColumns: false
        }
      },
      {
        onSetKanbanGroupField: setGroupField,
        onToggleKanbanCardField: toggleCardField,
        onSetKanbanHideEmptyColumns: setHideEmpty
      }
    )
    const panel = wrapper.find('.kanban-settings-panel')
    expect(panel.exists()).toBe(true)
    const select = panel.find('.kanban-group-select')
    const optionValues = select.findAll('option').map((option) => option.element.value)
    expect(optionValues).toEqual([roleField.fieldId, priorityField.fieldId])
    await select.setValue(priorityField.fieldId)
    expect(setGroupField).toHaveBeenCalledWith(priorityField.fieldId)

    // Group field is excluded from card summary candidates.
    expect(panel.findAll('.kanban-card-field-row[data-field-id]').map((row) => row.attributes('data-field-id'))).not.toContain(
      roleField.fieldId
    )
    const activeRow = panel
      .findAll('.kanban-card-field-row[data-field-id]')
      .find((row) => row.attributes('data-field-id') === activeField.fieldId)
    expect(activeRow?.find('input[type="checkbox"]').attributes('checked')).toBeDefined()
    await activeRow?.find('input[type="checkbox"]').trigger('change')
    expect(toggleCardField).toHaveBeenCalledWith(activeField.fieldId)

    const hideEmpty = panel.find('input[aria-label="隐藏空列"]')
    expect((hideEmpty.element as HTMLInputElement).checked).toBe(false)
    await hideEmpty.setValue(true)
    expect(setHideEmpty).toHaveBeenCalledWith(true)
    wrapper.unmount()
  })

  it('caps selectable card summary fields at 8', async () => {
    const candidateFields = Array.from({ length: 10 }, (_, index) =>
      toolbarField(`fld_c_${index}`, `候选 ${index}`, 'short_text')
    )
    const eightIds = candidateFields.slice(0, 8).map((field) => field.fieldId)
    const toggleCardField = vi.fn()
    const wrapper = mountToolbar(
      {
        fields: [roleField, ...candidateFields],
        viewType: 'kanban',
        kanbanConfig: { groupFieldId: roleField.fieldId, cardFieldIds: eightIds }
      },
      { onToggleKanbanCardField: toggleCardField }
    )
    const panel = wrapper.find('.kanban-settings-panel')
    expect(panel.find('.kanban-settings-heading').text()).toContain('8/8')
    const ninthRow = panel
      .findAll('.kanban-card-field-row[data-field-id]')
      .find((row) => row.attributes('data-field-id') === candidateFields[8]!.fieldId)
    const ninthCheckbox = ninthRow?.find('input[type="checkbox"]')
    expect(ninthCheckbox?.attributes('disabled')).toBeDefined()
    await ninthCheckbox?.trigger('change')
    expect(toggleCardField).not.toHaveBeenCalled()

    const firstRow = panel
      .findAll('.kanban-card-field-row[data-field-id]')
      .find((row) => row.attributes('data-field-id') === candidateFields[0]!.fieldId)
    await firstRow?.find('input[type="checkbox"]').trigger('change')
    expect(toggleCardField).toHaveBeenCalledWith(candidateFields[0]!.fieldId)
    wrapper.unmount()
  })

  it('hides grid and Kanban controls in Calendar mode and exposes calendar settings', async () => {
    const setDateField = vi.fn()
    const setColorField = vi.fn()
    const setWeekStarts = vi.fn()
    const wrapper = mountToolbar(
      {
        fields: [nameField, roleField, noteField, createdField],
        viewType: 'calendar',
        calendarConfig: {
          dateFieldId: createdField.fieldId,
          colorFieldId: roleField.fieldId,
          weekStartsOn: 1
        }
      },
      {
        onSetCalendarDateField: setDateField,
        onSetCalendarColorField: setColorField,
        onSetCalendarWeekStartsOn: setWeekStarts
      }
    )
    const buttonTexts = wrapper.findAll('button').map((button) => button.text())
    expect(buttonTexts.some((text) => text.includes('分组'))).toBe(false)
    expect(buttonTexts.some((text) => text === '字段')).toBe(false)
    expect(buttonTexts.some((text) => text.includes('看板设置'))).toBe(false)
    expect(buttonTexts.some((text) => text.includes('日历设置'))).toBe(true)

    const panel = wrapper.find('.calendar-settings-panel')
    expect(panel.exists()).toBe(true)
    const dateSelect = panel.find('.calendar-date-select')
    const dateOptionValues = dateSelect
      .findAll('option')
      .map((option) => option.element.value)
    expect(dateOptionValues).toEqual([createdField.fieldId])
    await dateSelect.setValue(createdField.fieldId)

    const colorSelect = panel.find('.calendar-color-select')
    const colorOptions = colorSelect
      .findAll('option')
      .map((option) => ({ label: option.text(), value: option.element.value }))
    expect(colorOptions).toEqual([
      { label: '无配色', value: '' },
      { label: roleField.displayName, value: roleField.fieldId }
    ])
    await colorSelect.setValue('')
    expect(setColorField).toHaveBeenLastCalledWith(null)
    await wrapper.setProps({
      calendarConfig: {
        dateFieldId: createdField.fieldId,
        weekStartsOn: 1
      }
    })
    await colorSelect.setValue(roleField.fieldId)
    expect(setColorField).toHaveBeenLastCalledWith(roleField.fieldId)

    const weekButtons = panel.findAll('.calendar-week-start-button')
    expect(weekButtons.map((button) => button.text())).toEqual(['周一', '周日'])
    expect(weekButtons[0]?.classes()).toContain('active')
    await weekButtons[1]?.trigger('click')
    expect(setWeekStarts).toHaveBeenCalledWith(0)
    wrapper.unmount()
  })

  it('emits calendar date field changes and handles missing date fields', async () => {
    const setDateField = vi.fn()
    const wrapper = mountToolbar(
      {
        fields: [nameField, createdField],
        viewType: 'calendar',
        calendarConfig: { dateFieldId: 'fld_deleted' }
      },
      { onSetCalendarDateField: setDateField }
    )
    const dateSelect = wrapper.find('.calendar-date-select')
    await dateSelect.setValue(createdField.fieldId)
    expect(setDateField).toHaveBeenCalledWith(createdField.fieldId)
    wrapper.unmount()

    const emptyWrapper = mountToolbar({
      fields: [nameField, noteField],
      viewType: 'calendar',
      calendarConfig: null
    })
    expect(emptyWrapper.find('.calendar-settings-panel .jt-popover-empty').text()).toContain(
      '没有日期'
    )
    emptyWrapper.unmount()
  })
})

describe('WorkspaceToolbar Gallery settings', () => {
  const coverField = toolbarField('fld_cover', '封面图', 'attachment', {
    definition: { type: 'attachment', config: {}, nullable: true, defaultValue: null }
  })
  const secondCoverField = toolbarField('fld_cover_2', '附图', 'attachment', {
    definition: { type: 'attachment', config: {}, nullable: true, defaultValue: null }
  })
  const galleryFields = [
    nameField,
    coverField,
    roleField,
    noteField,
    activeField,
    tagsField,
    companyField,
    secondCoverField
  ]

  it('hides grid and other view-specific controls in Gallery mode and shows gallery settings', () => {
    const wrapper = mountToolbar({ fields: galleryFields, viewType: 'gallery' })
    const buttonTexts = wrapper.findAll('button').map((button) => button.text())
    expect(buttonTexts.some((text) => text.includes('分组'))).toBe(false)
    expect(buttonTexts.some((text) => text === '字段')).toBe(false)
    expect(buttonTexts.some((text) => text.includes('看板设置'))).toBe(false)
    expect(buttonTexts.some((text) => text.includes('日历设置'))).toBe(false)
    expect(buttonTexts.some((text) => text.includes('画廊设置'))).toBe(true)
    expect(wrapper.find('.gallery-settings-panel').exists()).toBe(true)
    expect(wrapper.find('.toolbar-search-input').exists()).toBe(true)
    wrapper.unmount()
  })

  it('offers 无封面 plus attachment fields and emits cover field changes', async () => {
    const setCoverField = vi.fn()
    const wrapper = mountToolbar(
      {
        fields: galleryFields,
        viewType: 'gallery',
        galleryConfig: { coverFieldId: coverField.fieldId }
      },
      { onSetGalleryCoverField: setCoverField }
    )
    const select = wrapper.find('.gallery-cover-select')
    const options = select
      .findAll('option')
      .map((option) => ({ label: option.text(), value: option.element.value }))
    expect(options).toEqual([
      { label: '无封面', value: '' },
      { label: coverField.displayName, value: coverField.fieldId },
      { label: secondCoverField.displayName, value: secondCoverField.fieldId }
    ])
    expect((select.element as HTMLSelectElement).value).toBe(coverField.fieldId)

    await select.setValue(secondCoverField.fieldId)
    expect(setCoverField).toHaveBeenLastCalledWith(secondCoverField.fieldId)

    await select.setValue('')
    expect(setCoverField).toHaveBeenLastCalledWith(null)
    wrapper.unmount()
  })

  it('shows the cover fit toggle only with a cover field and emits fit changes', async () => {
    const setCoverFit = vi.fn()
    const wrapper = mountToolbar(
      {
        fields: galleryFields,
        viewType: 'gallery',
        galleryConfig: { coverFieldId: coverField.fieldId }
      },
      { onSetGalleryCoverFit: setCoverFit }
    )
    const fitButtons = wrapper.findAll('.gallery-cover-fit-button')
    expect(fitButtons.map((button) => button.text())).toEqual(['铺满', '完整'])
    expect(fitButtons[0]?.classes()).toContain('active')
    await fitButtons[1]?.trigger('click')
    expect(setCoverFit).toHaveBeenCalledWith('contain')
    wrapper.unmount()

    const noCoverWrapper = mountToolbar({
      fields: galleryFields,
      viewType: 'gallery',
      galleryConfig: {}
    })
    expect(noCoverWrapper.findAll('.gallery-cover-fit-button')).toHaveLength(0)
    noCoverWrapper.unmount()
  })

  it('emits card size changes and reflects the active size', async () => {
    const setCardSize = vi.fn()
    const wrapper = mountToolbar(
      {
        fields: galleryFields,
        viewType: 'gallery',
        galleryConfig: { cardSize: 'medium' }
      },
      { onSetGalleryCardSize: setCardSize }
    )
    const sizeButtons = wrapper.findAll('.gallery-card-size-button')
    expect(sizeButtons.map((button) => button.text())).toEqual(['紧凑', '适中', '大卡片'])
    expect(sizeButtons[1]?.classes()).toContain('active')
    await sizeButtons[0]?.trigger('click')
    expect(setCardSize).toHaveBeenCalledWith('compact')
    await sizeButtons[2]?.trigger('click')
    expect(setCardSize).toHaveBeenLastCalledWith('large')
    wrapper.unmount()
  })

  it('lists card summary fields with checkboxes, excludes cover/title and emits next arrays', async () => {
    const setCardFields = vi.fn()
    const wrapper = mountToolbar(
      {
        fields: galleryFields,
        viewType: 'gallery',
        galleryConfig: {
          coverFieldId: coverField.fieldId,
          cardFieldIds: [roleField.fieldId, noteField.fieldId]
        }
      },
      { onSetGalleryCardFields: setCardFields }
    )
    const panel = wrapper.find('.gallery-settings-panel')
    expect(panel.find('.kanban-settings-heading').text()).toContain('2/8')
    const rows = panel.findAll('.gallery-card-field-row')
    const rowFieldIds = rows.map((row) => row.attributes('data-field-id'))
    expect(rowFieldIds).not.toContain(coverField.fieldId)
    expect(rowFieldIds).not.toContain(nameField.fieldId)
    expect(rowFieldIds).toContain(secondCoverField.fieldId)

    const roleRow = rows.find((row) => row.attributes('data-field-id') === roleField.fieldId)
    if (!roleRow) {
      throw new Error('role row not found')
    }
    const roleCheckbox = roleRow.find('input[type="checkbox"]')
    expect((roleCheckbox.element as HTMLInputElement).checked).toBe(true)
    await roleCheckbox.trigger('change')
    expect(setCardFields).toHaveBeenLastCalledWith([noteField.fieldId])

    const activeRow = rows.find((row) => row.attributes('data-field-id') === activeField.fieldId)
    await activeRow?.find('input[type="checkbox"]').trigger('change')
    expect(setCardFields).toHaveBeenLastCalledWith([
      roleField.fieldId,
      noteField.fieldId,
      activeField.fieldId
    ])
    wrapper.unmount()
  })

  it('caps card summary selection at 8 fields and handles missing attachment fields', async () => {
    const candidateFields = Array.from({ length: 10 }, (_, index) =>
      toolbarField(`fld_g_${index}`, `画廊字段 ${index}`, 'short_text')
    )
    const eightIds = candidateFields.slice(0, 8).map((field) => field.fieldId)
    const setCardFields = vi.fn()
    const wrapper = mountToolbar(
      {
        fields: [nameField, coverField, ...candidateFields],
        viewType: 'gallery',
        galleryConfig: {
          coverFieldId: coverField.fieldId,
          cardFieldIds: eightIds
        }
      },
      { onSetGalleryCardFields: setCardFields }
    )
    const panel = wrapper.find('.gallery-settings-panel')
    expect(panel.find('.kanban-settings-heading').text()).toContain('8/8')
    const ninthRow = panel
      .findAll('.gallery-card-field-row')
      .find((row) => row.attributes('data-field-id') === candidateFields[8]!.fieldId)
    const ninthCheckbox = ninthRow?.find('input[type="checkbox"]')
    expect(ninthCheckbox?.attributes('disabled')).toBeDefined()
    await ninthCheckbox?.trigger('change')
    expect(setCardFields).not.toHaveBeenCalled()
    wrapper.unmount()

    const noAttachmentWrapper = mountToolbar({
      fields: [nameField, roleField],
      viewType: 'gallery',
      galleryConfig: {}
    })
    expect(
      noAttachmentWrapper.find('.gallery-settings-panel .jt-popover-empty').text()
    ).toContain('没有附件字段')
    noAttachmentWrapper.unmount()
  })

  it('shows explicit empty cardFieldIds as title-only and emits [] when unchecking the last field', async () => {
    const setCardFields = vi.fn()
    const wrapper = mountToolbar(
      {
        fields: galleryFields,
        viewType: 'gallery',
        galleryConfig: { coverFieldId: coverField.fieldId, cardFieldIds: [] }
      },
      { onSetGalleryCardFields: setCardFields }
    )
    const panel = wrapper.find('.gallery-settings-panel')
    expect(panel.find('.kanban-settings-heading').text()).toContain('0/8')
    const checkedBoxes = panel
      .findAll('.gallery-card-field-row input[type="checkbox"]')
      .filter((checkbox) => (checkbox.element as HTMLInputElement).checked)
    expect(checkedBoxes).toHaveLength(0)
    const roleRow = panel
      .findAll('.gallery-card-field-row')
      .find((row) => row.attributes('data-field-id') === roleField.fieldId)
    if (!roleRow) {
      throw new Error('role row missing')
    }
    await roleRow.find('input[type="checkbox"]').trigger('change')
    expect(setCardFields).toHaveBeenLastCalledWith([roleField.fieldId])
    wrapper.unmount()

    const singleSelectedFields = vi.fn()
    const singleWrapper = mountToolbar(
      {
        fields: galleryFields,
        viewType: 'gallery',
        galleryConfig: {
          coverFieldId: coverField.fieldId,
          cardFieldIds: [roleField.fieldId]
        }
      },
      { onSetGalleryCardFields: singleSelectedFields }
    )
    const singlePanel = singleWrapper.find('.gallery-settings-panel')
    expect(singlePanel.find('.kanban-settings-heading').text()).toContain('1/8')
    const selectedRoleRow = singlePanel
      .findAll('.gallery-card-field-row')
      .find((row) => row.attributes('data-field-id') === roleField.fieldId)
    if (!selectedRoleRow) {
      throw new Error('selected role row missing')
    }
    await selectedRoleRow.find('input[type="checkbox"]').trigger('change')
    expect(singleSelectedFields).toHaveBeenLastCalledWith([])
    singleWrapper.unmount()
  })
})
