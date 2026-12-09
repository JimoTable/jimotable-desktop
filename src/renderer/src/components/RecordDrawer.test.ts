// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { Switch } from '@arco-design/web-vue'
import type { CatalogField } from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'
import RecordDrawer from './RecordDrawer.vue'
import recordDrawerSource from './RecordDrawer.vue?raw'
import {
  declarationsOf,
  findRuleBody,
  readRepoSource,
  scopedStyleOf
} from '../styles/style-rule-inspector.test-helper'

const now = '2026-01-01T00:00:00.000Z'

function field(
  fieldId: string,
  fieldType: CatalogField['fieldType'],
  definition: CatalogField['definition']
): CatalogField {
  return {
    fieldId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName: fieldId,
    fieldType,
    ordinal: 0,
    unique: false,
    definition,
    createdAt: now,
    updatedAt: now
  }
}

const notesField = field('fld_notes', 'long_text', {
  type: 'long_text',
  config: {},
  nullable: true,
  defaultValue: null
})
const jsonField = field('fld_json', 'json', {
  type: 'json',
  config: {},
  nullable: true,
  defaultValue: null
})
const countField = field('fld_count', 'integer', {
  type: 'integer',
  config: {},
  nullable: true,
  defaultValue: null
})
const decimalField = field('fld_price', 'decimal', {
  type: 'decimal',
  config: {},
  nullable: true,
  defaultValue: null
})

const record: DataRecord = {
  id: 'rec_1',
  version: 3,
  fields: {
    fld_notes: 'existing notes',
    fld_json: { a: 1 },
    fld_count: 42,
    fld_price: 12.5
  },
  createdAt: now,
  updatedAt: now,
  deletedAt: null
}

const DrawerStub = { template: '<div><slot /></div>' }
const InputStub = {
  props: ['value', 'modelValue'],
  template: '<input class="stub-input" :value="value ?? modelValue" />'
}
const ButtonStub = { template: '<button><slot /></button>' }
const SelectStub = defineComponent({
  props: { multiple: { type: Boolean, default: false } },
  template: '<select class="stub-select" :multiple="multiple"></select>'
})
const DatePickerStub = { template: '<input class="stub-date-picker" />' }
const SwitchStub = { template: '<button class="stub-switch"></button>' }
const AlertStub = { template: '<div><slot /></div>' }

function mountDrawer() {
  return mount(RecordDrawer, {
    props: {
      visible: true,
      record,
      fields: [notesField, jsonField, countField, decimalField],
      saving: false,
      error: null
    },
    global: {
      components: {
        'a-drawer': DrawerStub,
        'a-alert': AlertStub,
        'a-button': ButtonStub,
        'a-input': InputStub,
        'a-select': SelectStub,
        'a-switch': SwitchStub,
        'a-date-picker': DatePickerStub,
        ADrawer: DrawerStub,
        AAlert: AlertStub,
        AButton: ButtonStub,
        AInput: InputStub,
        ASelect: SelectStub,
        ASwitch: SwitchStub,
        ADatePicker: DatePickerStub
      }
    }
  })
}

describe('RecordDrawer value display', () => {
  it('shows existing long text in the real textarea value', () => {
    const wrapper = mountDrawer()
    const textarea = wrapper.find('[data-field-id="fld_notes"] textarea')
      .element as HTMLTextAreaElement
    expect(textarea.value).toBe('existing notes')
  })

  it('shows formatted JSON in the real textarea value', () => {
    const wrapper = mountDrawer()
    const textarea = wrapper.find('[data-field-id="fld_json"] textarea')
      .element as HTMLTextAreaElement
    expect(textarea.value).toContain('"a": 1')
    expect(JSON.parse(textarea.value)).toEqual({ a: 1 })
  })

  it('shows integer and decimal values as input strings', () => {
    const wrapper = mountDrawer()
    const countInput = wrapper.find('[data-field-id="fld_count"] input')
      .element as HTMLInputElement
    const priceInput = wrapper.find('[data-field-id="fld_price"] input')
      .element as HTMLInputElement
    expect(countInput.value).toBe('42')
    expect(priceInput.value).toBe('12.5')
  })
})


describe('RecordDrawer full field type controls', () => {
  const allFields: CatalogField[] = [
    field('fld_short', 'short_text', { type: 'short_text', config: {}, nullable: true, defaultValue: null }),
    field('fld_long', 'long_text', { type: 'long_text', config: {}, nullable: true, defaultValue: null }),
    field('fld_integer', 'integer', { type: 'integer', config: {}, nullable: true, defaultValue: null }),
    field('fld_decimal', 'decimal', { type: 'decimal', config: {}, nullable: true, defaultValue: null }),
    field('fld_boolean', 'boolean', { type: 'boolean', config: {}, nullable: true, defaultValue: null }),
    field('fld_date', 'date', { type: 'date', config: {}, nullable: true, defaultValue: null }),
    field('fld_datetime', 'datetime', { type: 'datetime', config: {}, nullable: true, defaultValue: null }),
    field('fld_single', 'single_select', {
      type: 'single_select',
      config: { options: [{ key: 'a', label: 'A', color: 'blue' }] },
      nullable: true,
      defaultValue: null
    }),
    field('fld_multi', 'multi_select', {
      type: 'multi_select',
      config: {
        options: [
          { key: 'a', label: 'A', color: 'green' },
          { key: 'b', label: 'B', color: 'amber' }
        ]
      },
      nullable: true,
      defaultValue: null
    }),
    field('fld_url', 'url', { type: 'url', config: {}, nullable: true, defaultValue: null }),
    field('fld_email', 'email', { type: 'email', config: {}, nullable: true, defaultValue: null }),
    field('fld_json', 'json', { type: 'json', config: {}, nullable: true, defaultValue: null }),
    field('fld_relation', 'relation', {
      type: 'relation',
      config: {
        cardinality: 'SINGLE',
        targetTableId: 'tbl_2',
        labelFieldId: 'fld_name',
        onDelete: 'SET_NULL'
      },
      nullable: true,
      defaultValue: null
    }),
    field('fld_attachment', 'attachment', {
      type: 'attachment',
      config: {},
      nullable: true,
      defaultValue: null
    })
  ]
  const allRecord: DataRecord = {
    id: 'rec_all',
    version: 1,
    fields: {
      fld_short: 'hello',
      fld_long: 'long',
      fld_integer: 3,
      fld_decimal: 1.5,
      fld_boolean: true,
      fld_date: '2026-01-01',
      fld_datetime: '2026-01-01T10:00:00.000Z',
      fld_single: 'a',
      fld_multi: ['a', 'b'],
      fld_url: 'https://example.com',
      fld_email: 'a@example.com',
      fld_json: { ok: true },
      fld_relation: '',
      fld_attachment: []
    },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }

  it('renders the correct native or Arco control for every type', () => {
    const wrapper = mount(RecordDrawer, {
      props: {
        visible: true,
        record: allRecord,
        fields: allFields,
        saving: false,
        error: null
      },
      global: {
        components: {
          'a-drawer': DrawerStub,
          'a-alert': AlertStub,
          'a-button': ButtonStub,
          'a-input': InputStub,
          'a-select': SelectStub,
          'a-switch': SwitchStub,
          'a-date-picker': DatePickerStub
        }
      }
    })
    expect(wrapper.find('[data-field-id="fld_short"] input.stub-input').exists()).toBe(true)
    expect(wrapper.find('[data-field-id="fld_long"] textarea').exists()).toBe(true)
    expect(wrapper.find('[data-field-id="fld_integer"] input[type="number"]').exists()).toBe(true)
    expect(wrapper.find('[data-field-id="fld_decimal"] input[type="number"]').exists()).toBe(true)
    expect(wrapper.find('[data-field-id="fld_boolean"] .stub-switch').exists()).toBe(true)
    expect(wrapper.find('[data-field-id="fld_date"] .stub-date-picker').exists()).toBe(true)
    expect(wrapper.find('[data-field-id="fld_datetime"] .stub-date-picker').exists()).toBe(true)
    expect(wrapper.find('[data-field-id="fld_single"] select').exists()).toBe(true)
    expect(wrapper.find('[data-field-id="fld_multi"] select').attributes('multiple')).toBeDefined()
    expect(wrapper.find('[data-field-id="fld_url"] input[type="url"]').exists()).toBe(true)
    expect(wrapper.find('[data-field-id="fld_email"] input[type="email"]').exists()).toBe(true)
    expect(wrapper.find('[data-field-id="fld_json"] textarea').exists()).toBe(true)
    expect(wrapper.find('[data-field-id="fld_relation"] select').exists()).toBe(true)
    expect(wrapper.find('[data-field-id="fld_attachment"] input[type="file"]').exists()).toBe(true)
    wrapper.unmount()
  })
})


describe('RecordDrawer boolean and nullable multi round-trip', () => {
  const boolField = (id: string): CatalogField =>
    field(id, 'boolean', { type: 'boolean', config: {}, nullable: true, defaultValue: null })
  const multiField: CatalogField = field('fld_multi_null', 'multi_select', {
    type: 'multi_select',
    config: { options: [{ key: 'a', label: 'A', color: 'green' }] },
    nullable: true,
    defaultValue: null
  })

  function mountValues(values: Record<string, unknown>, fields: CatalogField[], listeners = {}) {
    return mount(RecordDrawer, {
      props: {
        visible: true,
        record: { ...record, fields: values },
        fields,
        saving: false,
        error: null
      },
      attrs: listeners,
      global: {
        components: {
          'a-drawer': DrawerStub,
          'a-alert': AlertStub,
          'a-button': ButtonStub,
          'a-input': InputStub,
          'a-select': SelectStub,
          'a-switch': SwitchStub,
          'a-date-picker': DatePickerStub
        }
      }
    })
  }

  it('keeps boolean true/false/null in the draft and emits them unchanged', async () => {
    const save = vi.fn()
    const fields = [boolField('fld_true'), boolField('fld_false'), boolField('fld_null')]
    const wrapper = mountValues(
      { fld_true: true, fld_false: false, fld_null: null },
      fields,
      { onSave: save }
    )
    expect(wrapper.find('[data-field-id="fld_true"] .stub-switch').exists()).toBe(true)
    const buttons = wrapper.findAll('button').filter((button) => button.text().includes('保存记录'))
    await buttons[0]?.trigger('click')
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ fld_true: true, fld_false: false, fld_null: null }),
      { expectedVersion: 3 }
    )
    wrapper.unmount()
  })

  it('preserves null multi_select and emits null rather than []', async () => {
    const save = vi.fn()
    const wrapper = mountValues({ fld_multi_null: null }, [multiField], { onSave: save })
    const buttons = wrapper.findAll('button').filter((button) => button.text().includes('保存记录'))
    await buttons[0]?.trigger('click')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ fld_multi_null: null }), {
      expectedVersion: 3
    })
    wrapper.unmount()
  })

  it('opens email with mailto and rejects non-http URL schemes', async () => {
    const openExternal = vi.fn().mockResolvedValue(true)
    Object.defineProperty(window, 'jimoDesktop', {
      configurable: true,
      value: { isElectron: true, openExternal }
    })
    const emailField = field('fld_email', 'email', {
      type: 'email',
      config: {},
      nullable: true,
      defaultValue: null
    })
    const urlField = field('fld_url', 'url', {
      type: 'url',
      config: {},
      nullable: true,
      defaultValue: null
    })
    const email = mountValues({ fld_email: 'a@example.com' }, [emailField])
    await email.find('button[aria-label="打开 fld_email"]').trigger('click')
    expect(openExternal).toHaveBeenLastCalledWith('mailto:a@example.com')
    email.unmount()

    const unsafe = mountValues({ fld_url: 'javascript:alert(1)' }, [urlField])
    await unsafe.find('button[aria-label="打开 fld_url"]').trigger('click')
    expect(openExternal).toHaveBeenCalledTimes(1)
    unsafe.unmount()
    delete (window as { jimoDesktop?: unknown }).jimoDesktop
  })
})


describe('RecordDrawer real Arco boolean display', () => {
  const boolField: CatalogField = field('fld_boolean_real', 'boolean', {
    type: 'boolean',
    config: {},
    nullable: true,
    defaultValue: null
  })

  function mountBoolean(value: boolean | null) {
    return mount(RecordDrawer, {
      props: {
        visible: true,
        record: { ...record, fields: { fld_boolean_real: value } },
        fields: [boolField],
        saving: false,
        error: null
      },
      global: {
        components: {
          'a-drawer': DrawerStub,
          'a-alert': AlertStub,
          'a-button': ButtonStub,
          'a-input': InputStub,
          'a-select': SelectStub,
          'a-switch': Switch,
          'a-date-picker': DatePickerStub
        }
      }
    })
  }

  it('shows true as checked and false/null as unchecked in a compact row', () => {
    const on = mountBoolean(true)
    expect(on.find('.boolean-field-row .arco-switch').classes()).toContain('arco-switch-checked')
    expect(on.find('.boolean-field-row .boolean-label').text()).toBe('开启')
    on.unmount()
    const off = mountBoolean(false)
    expect(off.find('.arco-switch').classes()).not.toContain('arco-switch-checked')
    off.unmount()
    const empty = mountBoolean(null)
    expect(empty.find('.arco-switch').classes()).not.toContain('arco-switch-checked')
    expect(empty.find('.boolean-label').text()).toBe('关闭')
    empty.unmount()
  })
})

// SettingsRow and .boolean-field-row rely on align-items: center, so the shared
// switch rule must not re-pin itself to flex-start (which misaligned 开启/关闭).
describe('Boolean switch row alignment', () => {
  it('keeps the shared Arco switch rule from overriding row centering', () => {
    const workspaceGridCss = readRepoSource('src/renderer/src/styles/workspace-grid.css')
    const rule = declarationsOf(findRuleBody(workspaceGridCss, '.arco-switch'))
    expect(rule.get('flex')).toBe('0 0 auto')
    expect(rule.get('vertical-align')).toBe('middle')
    expect(rule.has('align-self')).toBe(false)
    expect(workspaceGridCss).not.toMatch(/\.arco-switch\s*\{[^}]*align-self\s*:/)
  })

  it('centers the boolean row, its label and the switch on one horizontal line', () => {
    const style = scopedStyleOf(recordDrawerSource, 'RecordDrawer.vue')
    const row = declarationsOf(findRuleBody(style, '.boolean-field-row'))
    expect(row.get('display')).toBe('inline-flex')
    expect(row.get('min-height')).toBe('28px')
    expect(row.get('align-items')).toBe('center')
    expect(row.get('gap')).toBe('8px')

    const label = declarationsOf(findRuleBody(style, '.boolean-label'))
    expect(label.get('display')).toBe('inline-flex')
    expect(label.get('align-items')).toBe('center')
    expect(label.get('line-height')).toBe('1')
  })
})

describe('RecordDrawer dirty draft protection', () => {
  function mountDraft(onSave: (fields: Record<string, unknown>, options?: { expectedVersion?: number }) => void) {
    return mount(RecordDrawer, {
      props: {
        visible: true,
        record,
        fields: [notesField],
        saving: false,
        error: null
      },
      attrs: { onSave },
      global: {
        components: {
          'a-drawer': DrawerStub,
          'a-alert': AlertStub,
          'a-button': ButtonStub,
          'a-input': InputStub,
          'a-select': SelectStub,
          'a-switch': SwitchStub,
          'a-date-picker': DatePickerStub
        }
      }
    })
  }

  function notesValue(wrapper: ReturnType<typeof mountDraft>): string {
    return (wrapper.find('[data-field-id="fld_notes"] textarea').element as HTMLTextAreaElement)
      .value
  }

  it('keeps an unsaved draft when an unrelated refresh raises a new record object', async () => {
    const wrapper = mountDraft(vi.fn())
    await wrapper.find('[data-field-id="fld_notes"] textarea').setValue('未保存草稿')
    await wrapper.setProps({ record: { ...record, fields: { ...record.fields } } })

    expect(notesValue(wrapper)).toBe('未保存草稿')
    expect(wrapper.find('.external-change-banner').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps the draft, surfaces the conflict and reuses the original version when the same row changes', async () => {
    const save = vi.fn()
    const wrapper = mountDraft(save)
    await wrapper.find('[data-field-id="fld_notes"] textarea').setValue('草稿')
    await wrapper.setProps({
      record: {
        ...record,
        version: 4,
        updatedAt: '2026-01-02T00:00:00.000Z',
        fields: { ...record.fields, fld_notes: '外部数据' }
      }
    })

    expect(notesValue(wrapper)).toBe('草稿')
    const banner = wrapper.find('.external-change-banner')
    expect(banner.attributes('data-state')).toBe('updated')
    expect(banner.text()).toContain('加载最新数据')

    const saveButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('保存记录'))
    await saveButton?.trigger('click')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ fld_notes: '草稿' }), {
      expectedVersion: 3
    })

    await banner.find('button').trigger('click')
    expect(notesValue(wrapper)).toBe('外部数据')
    expect(wrapper.find('.external-change-banner').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps a dirty draft and reports deletion when the record disappears externally', async () => {
    const wrapper = mountDraft(vi.fn())
    await wrapper.find('[data-field-id="fld_notes"] textarea').setValue('草稿')
    await wrapper.setProps({ record: null })

    expect(notesValue(wrapper)).toBe('草稿')
    const banner = wrapper.find('.external-change-banner')
    expect(banner.attributes('data-state')).toBe('deleted')
    expect(banner.text()).not.toContain('加载最新数据')
    wrapper.unmount()
  })
})
