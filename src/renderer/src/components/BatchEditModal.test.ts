// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import type { CatalogField, FieldType, SelectOptionDefinition } from '@shared/catalog/catalog-types'
import BatchEditModal from './BatchEditModal.vue'

const now = '2026-01-01T00:00:00.000Z'

const ModalStub = defineComponent({
  name: 'AModal',
  props: { visible: { type: Boolean, default: false }, title: String },
  emits: ['update:visible'],
  setup(props, { slots }) {
    return () => (props.visible ? h('div', { class: 'modal-stub' }, slots.default?.()) : null)
  }
})

function makeField(
  fieldType: FieldType,
  options: {
    fieldId?: string
    displayName?: string
    nullable?: boolean
    unique?: boolean
    selectOptions?: SelectOptionDefinition[]
  } = {}
): CatalogField {
  const nullable = options.nullable ?? true
  const base = {
    fieldId: options.fieldId ?? `fld_${fieldType}`,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName: options.displayName ?? fieldType,
    fieldType,
    ordinal: 0,
    unique: options.unique ?? false,
    createdAt: now,
    updatedAt: now
  }
  if (fieldType === 'single_select' || fieldType === 'multi_select') {
    return {
      ...base,
      definition: {
        type: fieldType,
        config: { options: options.selectOptions ?? [] },
        nullable,
        defaultValue: null
      }
    }
  }
  if (fieldType === 'relation') {
    return {
      ...base,
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: 'tbl_2',
          labelFieldId: 'fld_label',
          onDelete: 'SET_NULL'
        },
        nullable,
        defaultValue: null
      }
    }
  }
  if (fieldType === 'attachment') {
    return {
      ...base,
      definition: { type: 'attachment', config: {}, nullable, defaultValue: null }
    }
  }
  return {
    ...base,
    definition: { type: fieldType, config: {}, nullable, defaultValue: null }
  } as CatalogField
}

const selectOptions: SelectOptionDefinition[] = [
  { key: 'a', label: '选项 A', color: 'blue' },
  { key: 'b', label: '选项 B', color: 'green' }
]

function mountModal(fields: CatalogField[], listeners: Record<string, unknown> = {}) {
  return mount(BatchEditModal, {
    props: {
      visible: true,
      fields,
      selectedCount: 3
    },
    attrs: listeners,
    global: { components: { 'a-modal': ModalStub } }
  })
}

describe('BatchEditModal', () => {
  it('excludes unique, relation and attachment fields and shows an empty notice', () => {
    const wrapper = mountModal([
      makeField('short_text', { fieldId: 'fld_unique', unique: true }),
      makeField('relation', { fieldId: 'fld_rel' }),
      makeField('attachment', { fieldId: 'fld_att' })
    ])
    expect(wrapper.text()).toContain('没有可批量编辑的字段')
    expect(wrapper.find('select[aria-label="批量编辑字段"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('emits a set patch with validated scalar input and a clear patch only when nullable', async () => {
    const submit = vi.fn()
    const wrapper = mountModal(
      [
        makeField('short_text', { fieldId: 'fld_title', displayName: '标题', nullable: true }),
        makeField('integer', { fieldId: 'fld_count', displayName: '数量', nullable: false })
      ],
      { onSubmit: submit }
    )
    expect(wrapper.text()).toContain('已选 3 条记录')

    await wrapper.find('input[aria-label="标题 的值"]').setValue('批量值')
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit.mock.calls[0]?.[0]).toEqual({
      fieldId: 'fld_title',
      patch: { mode: 'set', value: '批量值' }
    })

    await wrapper.find('select[aria-label="批量编辑字段"]').setValue('fld_count')
    const clearButton = wrapper
      .findAll('.batch-edit-mode')
      .find((button) => button.text().includes('清空字段'))
    expect(clearButton?.attributes('disabled')).toBeDefined()

    await wrapper.find('input[aria-label="数量 的值"]').setValue('12.5')
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.batch-edit-error').text()).toContain('整数')

    await wrapper.find('input[aria-label="数量 的值"]').setValue('42')
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit.mock.calls[1]?.[0]).toEqual({
      fieldId: 'fld_count',
      patch: { mode: 'set', value: 42 }
    })
    wrapper.unmount()
  })

  it('emits nullable clear, boolean and single-select patches', async () => {
    const submit = vi.fn()
    const wrapper = mountModal(
      [
        makeField('short_text', { fieldId: 'fld_note', displayName: '备注', nullable: true }),
        makeField('boolean', { fieldId: 'fld_done', displayName: '完成', nullable: false }),
        makeField('single_select', {
          fieldId: 'fld_status',
          displayName: '状态',
          nullable: true,
          selectOptions
        })
      ],
      { onSubmit: submit }
    )

    await wrapper
      .findAll('.batch-edit-mode')
      .find((button) => button.text().includes('清空字段'))
      ?.trigger('click')
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit.mock.calls[0]?.[0]).toEqual({
      fieldId: 'fld_note',
      patch: { mode: 'clear' }
    })

    await wrapper.find('select[aria-label="批量编辑字段"]').setValue('fld_done')
    await wrapper.find('input[aria-label="布尔值"]').setValue(true)
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit.mock.calls[1]?.[0]).toEqual({
      fieldId: 'fld_done',
      patch: { mode: 'set', value: true }
    })

    await wrapper.find('select[aria-label="批量编辑字段"]').setValue('fld_status')
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit).toHaveBeenCalledTimes(2)
    await wrapper.find('select[aria-label="单选选项"]').setValue('b')
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit.mock.calls[2]?.[0]).toEqual({
      fieldId: 'fld_status',
      patch: { mode: 'set', value: 'b' }
    })
    wrapper.unmount()
  })

  it('emits replace, append and remove multi-select patches', async () => {
    const submit = vi.fn()
    const wrapper = mountModal(
      [
        makeField('multi_select', {
          fieldId: 'fld_tags',
          displayName: '标签',
          nullable: true,
          selectOptions
        })
      ],
      { onSubmit: submit }
    )
    const pick = async (key: string) => {
      const checkbox = wrapper.find(
        `input[aria-label="选项 ${key === 'a' ? '选项 A' : '选项 B'}"]`
      )
      await checkbox.setValue(true)
    }
    await pick('a')
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit.mock.calls[0]?.[0]).toEqual({
      fieldId: 'fld_tags',
      patch: { mode: 'replace', values: ['a'] }
    })

    await wrapper
      .findAll('.batch-edit-mode')
      .find((button) => button.text().includes('追加选项'))
      ?.trigger('click')
    await pick('b')
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit.mock.calls[1]?.[0]).toEqual({
      fieldId: 'fld_tags',
      patch: { mode: 'append', values: ['a', 'b'] }
    })

    await wrapper
      .findAll('.batch-edit-mode')
      .find((button) => button.text().includes('移除选项'))
      ?.trigger('click')
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit.mock.calls[2]?.[0]).toEqual({
      fieldId: 'fld_tags',
      patch: { mode: 'remove', values: ['a', 'b'] }
    })
    wrapper.unmount()
  })
  it('clears nullable multi-select fields with clear mode and disables clear for non-nullable fields', async () => {
    const submit = vi.fn()
    const nullableWrapper = mountModal(
      [
        makeField('multi_select', {
          fieldId: 'fld_tags',
          displayName: '标签',
          nullable: true,
          selectOptions
        })
      ],
      { onSubmit: submit }
    )
    const nullableClear = nullableWrapper
      .findAll('.batch-edit-mode')
      .find((button) => button.text().includes('清空字段'))
    expect(nullableClear?.attributes('disabled')).toBeUndefined()
    await nullableClear?.trigger('click')
    expect(nullableWrapper.text()).toContain('将清空所选记录中的「标签」字段')
    await nullableWrapper.find('.batch-edit-submit').trigger('click')
    expect(submit.mock.calls[0]?.[0]).toEqual({
      fieldId: 'fld_tags',
      patch: { mode: 'clear' }
    })
    nullableWrapper.unmount()

    const requiredWrapper = mountModal([
      makeField('multi_select', {
        fieldId: 'fld_required_tags',
        displayName: '必选标签',
        nullable: false,
        selectOptions
      })
    ])
    const requiredClear = requiredWrapper
      .findAll('.batch-edit-mode')
      .find((button) => button.text().includes('清空字段'))
    expect(requiredClear?.attributes('disabled')).toBeDefined()
    requiredWrapper.unmount()
  })

  it('allows replacing multi-select with an empty array but still requires selections for append and remove', async () => {
    const submit = vi.fn()
    const wrapper = mountModal(
      [
        makeField('multi_select', {
          fieldId: 'fld_tags',
          displayName: '标签',
          nullable: true,
          selectOptions
        })
      ],
      { onSubmit: submit }
    )
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit.mock.calls[0]?.[0]).toEqual({
      fieldId: 'fld_tags',
      patch: { mode: 'replace', values: [] }
    })

    await wrapper
      .findAll('.batch-edit-mode')
      .find((button) => button.text().includes('追加选项'))
      ?.trigger('click')
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('请至少选择一个选项')

    await wrapper
      .findAll('.batch-edit-mode')
      .find((button) => button.text().includes('移除选项'))
      ?.trigger('click')
    await wrapper.find('.batch-edit-submit').trigger('click')
    expect(submit).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

})
