// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import type { CatalogField, FieldDefinition, FieldType } from '@shared/catalog/catalog-types'
import FilterBuilderPopover from './FilterBuilderPopover.vue'

const now = '2026-01-01T00:00:00.000Z'

function filterField(
  fieldId: string,
  displayName: string,
  fieldType: FieldType,
  definition: FieldDefinition
): CatalogField {
  return {
    fieldId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName,
    fieldType,
    ordinal: 0,
    unique: false,
    definition,
    createdAt: now,
    updatedAt: now
  }
}

const nameField = filterField('fld_name', '姓名', 'short_text', {
  type: 'short_text',
  config: {},
  nullable: true,
  defaultValue: null
})
const createdField = filterField('fld_created', '入职日期', 'date', {
  type: 'date',
  config: {},
  nullable: true,
  defaultValue: null
})
const qtyField = filterField('fld_qty', '工龄', 'integer', {
  type: 'integer',
  config: {},
  nullable: true,
  defaultValue: null
})
const roleField = filterField('fld_role', '决策角色', 'single_select', {
  type: 'single_select',
  config: {
    options: [
      { key: 'decision', label: '决策者', color: 'blue' },
      { key: 'user', label: '使用者', color: 'green' }
    ]
  },
  nullable: true,
  defaultValue: null
})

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

const InputStub = defineComponent({
  name: 'AInput',
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue', 'press-enter'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        value: props.modelValue,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
        onKeydown: (event: KeyboardEvent) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            emit('press-enter', event)
          }
        }
      })
  }
})

function mountFilter() {
  const update = vi.fn()
  const wrapper = mount(FilterBuilderPopover, {
    attrs: { onUpdate: update },
    props: {
      fields: [nameField, createdField, qtyField, roleField],
      filter: { kind: 'matchAll' as const }
    },
    global: {
      components: {
        'a-popover': PopoverStub,
        APopover: PopoverStub,
        'a-select': SelectStub,
        ASelect: SelectStub,
        'a-input': InputStub,
        AInput: InputStub
      }
    }
  })
  return { wrapper, update }
}

function buttonByText(wrapper: ReturnType<typeof mountFilter>['wrapper'], text: string) {
  const button = wrapper.findAll('button').find((candidate) => candidate.text().includes(text))
  if (!button) {
    throw new Error(`button not found: ${text}`)
  }
  return button
}

describe('FilterBuilderPopover compact controls', () => {
  it('uses Chinese AND/OR labels, ghost actions and a compact empty state', () => {
    const { wrapper } = mountFilter()
    const logicButtons = wrapper.findAll('.jt-segment-button')
    expect(logicButtons.map((button) => button.text())).toEqual(['且 (AND)', '或 (OR)'])
    expect(wrapper.find('.jt-popover-empty').text()).toContain('还没有筛选条件')
    expect(buttonByText(wrapper, '+ 条件').classes()).toContain('jt-ghost-button')
    expect(buttonByText(wrapper, '应用筛选').classes()).toContain('jt-ghost-primary')
    wrapper.unmount()
  })

  it('applies immediately when Enter is pressed inside a text value input', async () => {
    const { wrapper, update } = mountFilter()
    await buttonByText(wrapper, '+ 条件').trigger('click')

    const input = wrapper.find('input.filter-text-input')
    expect(input.exists()).toBe(true)
    await input.setValue('Alpha')
    await input.trigger('keydown', { key: 'Enter' })

    expect(update).toHaveBeenLastCalledWith({
      kind: 'predicate',
      fieldId: nameField.fieldId,
      operator: 'EQ',
      value: { type: 'STRING', value: 'Alpha' }
    })
    wrapper.unmount()
  })

  it('hides the value control for IS_NULL instead of showing a disabled box', async () => {
    const { wrapper } = mountFilter()
    await buttonByText(wrapper, '+ 条件').trigger('click')

    await wrapper.find('select[aria-label="筛选算子"]').setValue('IS_NULL')
    expect(wrapper.find('input.filter-text-input').exists()).toBe(false)
    expect(wrapper.find('.filter-native-input').exists()).toBe(false)
    expect(wrapper.find('.filter-value-empty').exists()).toBe(true)
    wrapper.unmount()
  })

  it('switches to typed date, number and select value controls', async () => {
    const { wrapper } = mountFilter()
    await buttonByText(wrapper, '+ 条件').trigger('click')
    const fieldSelect = wrapper.find('select[aria-label="筛选字段"]')

    await fieldSelect.setValue(createdField.fieldId)
    expect(wrapper.find('input.filter-native-input[type="date"]').exists()).toBe(true)

    await fieldSelect.setValue(qtyField.fieldId)
    expect(wrapper.find('input.filter-native-input[type="number"]').exists()).toBe(true)
    expect(wrapper.find('input.filter-native-input').classes()).toContain('tabular-nums')

    await fieldSelect.setValue(roleField.fieldId)
    const valueSelect = wrapper.find('select[aria-label="筛选值"]')
    expect(valueSelect.exists()).toBe(true)
    expect(valueSelect.findAll('option').map((option) => option.element.value)).toEqual([
      'decision',
      'user'
    ])
    wrapper.unmount()
  })

  it('clears to matchAll and closes straight away', async () => {
    const { wrapper, update } = mountFilter()
    await buttonByText(wrapper, '+ 条件').trigger('click')
    await buttonByText(wrapper, '清空').trigger('click')
    expect(update).toHaveBeenLastCalledWith({ kind: 'matchAll' })
    wrapper.unmount()
  })
})
