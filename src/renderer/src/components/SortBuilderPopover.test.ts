// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import type { CatalogField, FieldType } from '@shared/catalog/catalog-types'
import type { QuerySortSpec } from '@shared/query-dsl/query-dsl-types'
import SortBuilderPopover from './SortBuilderPopover.vue'

const now = '2026-01-01T00:00:00.000Z'

function sortField(fieldId: string, displayName: string): CatalogField {
  return {
    fieldId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName,
    fieldType: 'short_text' as FieldType,
    ordinal: 0,
    unique: false,
    definition: { type: 'short_text', config: {}, nullable: true, defaultValue: null },
    createdAt: now,
    updatedAt: now
  }
}

const nameField = sortField('fld_name', '姓名')
const companyField = sortField('fld_company', '公司')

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

function mountSort(sorts: QuerySortSpec[] = []) {
  const update = vi.fn()
  const wrapper = mount(SortBuilderPopover, {
    attrs: { onUpdate: update },
    props: { fields: [nameField, companyField], sorts },
    global: {
      components: {
        'a-popover': PopoverStub,
        APopover: PopoverStub,
        'a-select': SelectStub,
        ASelect: SelectStub
      }
    }
  })
  return { wrapper, update }
}

function buttonByText(wrapper: ReturnType<typeof mountSort>['wrapper'], text: string) {
  const button = wrapper.findAll('button').find((candidate) => candidate.text().includes(text))
  if (!button) {
    throw new Error(`button not found: ${text}`)
  }
  return button
}

describe('SortBuilderPopover auto-apply', () => {
  it('applies new sorts immediately and offers no extra apply step', async () => {
    const { wrapper, update } = mountSort()
    expect(wrapper.findAll('button').some((button) => button.text().includes('应用排序'))).toBe(false)

    await buttonByText(wrapper, '+ 排序').trigger('click')
    expect(update).toHaveBeenLastCalledWith([{ fieldId: nameField.fieldId, direction: 'ASC' }])
    wrapper.unmount()
  })

  it('auto-applies direction, removal and clear changes', async () => {
    const { wrapper, update } = mountSort([{ fieldId: nameField.fieldId, direction: 'ASC' }])

    const directionButtons = wrapper.findAll('.jt-segment-button')
    expect(directionButtons.map((button) => button.text())).toEqual(['升序', '降序'])
    await directionButtons[1]?.trigger('click')
    expect(update).toHaveBeenLastCalledWith([{ fieldId: nameField.fieldId, direction: 'DESC' }])

    await wrapper.find('[aria-label="移除排序规则"]').trigger('click')
    expect(update).toHaveBeenLastCalledWith([])

    await buttonByText(wrapper, '清空').trigger('click')
    expect(update).toHaveBeenLastCalledWith([])
    wrapper.unmount()
  })

  it('excludes fields already used by another sort row', () => {
    const { wrapper } = mountSort([
      { fieldId: nameField.fieldId, direction: 'ASC' },
      { fieldId: companyField.fieldId, direction: 'ASC' }
    ])

    const selects = wrapper.findAll('select')
    const firstOptions = selects[0]?.findAll('option').map((option) => option.element.value)
    const secondOptions = selects[1]?.findAll('option').map((option) => option.element.value)
    expect(firstOptions).toEqual([nameField.fieldId])
    expect(secondOptions).toEqual([companyField.fieldId])
    wrapper.unmount()
  })

  it('cannot add a sort once every field is already used', async () => {
    const { wrapper, update } = mountSort([
      { fieldId: nameField.fieldId, direction: 'ASC' },
      { fieldId: companyField.fieldId, direction: 'ASC' }
    ])
    await buttonByText(wrapper, '+ 排序').trigger('click')
    expect(update).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
