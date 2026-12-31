// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { Switch } from '@arco-design/web-vue'
import type { AttachmentItemMetadata, CatalogField } from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'
import { useImagePreviewStore } from '../stores/image-preview-store'
import RecordDrawer from './RecordDrawer.vue'
import recordDrawerSource from './RecordDrawer.vue?raw'
import {
  declarationsOf,
  findRuleBody,
  readRepoSource,
  scopedStyleOf
} from '../styles/style-rule-inspector.test-helper'

const { fakeRuntimeApi } = vi.hoisted(() => ({
  fakeRuntimeApi: {
    listRecordBacklinks: vi.fn(),
    queryRecords: vi.fn(),
    getRecord: vi.fn(),
    saveAttachment: vi.fn(),
    readAttachmentBytes: vi.fn()
  }
}))

vi.mock('../api/runtime-transport', () => ({ runtimeApi: fakeRuntimeApi }))

beforeEach(() => {
  setActivePinia(createPinia())
  fakeRuntimeApi.listRecordBacklinks.mockReset().mockResolvedValue([])
  fakeRuntimeApi.readAttachmentBytes.mockReset()
  fakeRuntimeApi.queryRecords.mockReset().mockResolvedValue({
    records: [],
    totalCount: 0,
    limit: 100,
    offset: 0,
    hasMore: false,
    groupBuckets: [],
    summaries: []
  })
})

describe('RecordDrawer attachment lightbox and inline preview integration', () => {
  const attachmentField: CatalogField = {
    ...field('fld_attachment', 'attachment', {
      type: 'attachment',
      config: {},
      nullable: true,
      defaultValue: null
    }),
    displayName: '附件'
  }

  function attachmentMeta(
    attachmentId: string,
    fileName: string,
    mimeType: string,
    sizeBytes = 1024
  ): AttachmentItemMetadata {
    return {
      attachmentId,
      fileName,
      mimeType,
      sizeBytes,
      sha256: 'sha',
      createdAt: now
    }
  }

  function mountAttachmentDrawer(attachments: AttachmentItemMetadata[]) {
    return mount(RecordDrawer, {
      props: {
        visible: true,
        record: {
          ...record,
          id: 'rec_attachment',
          fields: { fld_attachment: attachments }
        },
        fields: [attachmentField],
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

  function previewButtonFor(
    wrapper: ReturnType<typeof mountAttachmentDrawer>,
    fileName: string
  ) {
    const row = wrapper
      .findAll('.attachment-item')
      .find((item) => item.find('.attachment-name').text() === fileName)
    if (!row) {
      throw new Error(`attachment row not found: ${fileName}`)
    }
    const button = row.findAll('button').find((candidate) => candidate.text() === '预览')
    if (!button) {
      throw new Error('preview button not found')
    }
    return button
  }

  it('opens the global lightbox at the clicked safe image index without reading bytes inline', async () => {
    const pngOne = attachmentMeta('att_png_1', 'one.png', 'image/png')
    const svg = attachmentMeta('att_svg', 'diagram.svg', 'image/svg+xml')
    const largePng = attachmentMeta(
      'att_png_2',
      'big.png',
      'image/png',
      16 * 1024 * 1024
    )
    const pdf = attachmentMeta('att_pdf', 'manual.pdf', 'application/pdf')
    const wrapper = mountAttachmentDrawer([pngOne, svg, largePng, pdf])
    const preview = useImagePreviewStore()

    await previewButtonFor(wrapper, 'one.png').trigger('click')
    await nextTick()
    expect(preview.visible).toBe(true)
    expect(preview.items.map((item) => item.attachmentId)).toEqual([
      'att_png_1',
      'att_png_2'
    ])
    expect(preview.currentIndex).toBe(0)
    expect(preview.title).toBe('附件')
    expect(fakeRuntimeApi.readAttachmentBytes).not.toHaveBeenCalled()
    expect(wrapper.find('img.attachment-image').exists()).toBe(false)
    preview.close()

    await previewButtonFor(wrapper, 'big.png').trigger('click')
    await nextTick()
    expect(preview.visible).toBe(true)
    expect(preview.items.map((item) => item.attachmentId)).toEqual([
      'att_png_1',
      'att_png_2'
    ])
    expect(preview.currentIndex).toBe(1)
    expect(preview.title).toBe('附件')
    expect(fakeRuntimeApi.readAttachmentBytes).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('rejects SVG previews and other non-previewable attachments safely without opening the lightbox', async () => {
    const svg = attachmentMeta('att_svg', 'diagram.svg', 'image/svg+xml')
    const svgWrapper = mountAttachmentDrawer([svg])
    const preview = useImagePreviewStore()
    await previewButtonFor(svgWrapper, 'diagram.svg').trigger('click')
    await nextTick()
    expect(svgWrapper.text()).toContain('该文件类型暂不支持内联预览，请下载后查看')
    expect(preview.visible).toBe(false)
    expect(fakeRuntimeApi.readAttachmentBytes).not.toHaveBeenCalled()
    expect(svgWrapper.find('svg').exists()).toBe(false)
    expect(svgWrapper.find('img').exists()).toBe(false)
    svgWrapper.unmount()

    const pdf = attachmentMeta('att_pdf', 'manual.pdf', 'application/pdf')
    fakeRuntimeApi.readAttachmentBytes.mockResolvedValue({
      metadata: pdf,
      bytesBase64: btoa('pdf-bytes')
    })
    const pdfWrapper = mountAttachmentDrawer([pdf])
    await previewButtonFor(pdfWrapper, 'manual.pdf').trigger('click')
    await flushPromises()
    await nextTick()
    expect(fakeRuntimeApi.readAttachmentBytes).toHaveBeenCalledWith('att_pdf')
    expect(pdfWrapper.text()).toContain('该文件类型暂不支持内联预览，请下载后查看')
    expect(preview.visible).toBe(false)
    expect(pdfWrapper.find('pre.attachment-text-preview').exists()).toBe(false)
    pdfWrapper.unmount()
  })

  it('keeps text and JSON inline pre previews working and toggles them off cleanly', async () => {
    const textMeta = attachmentMeta('att_text', 'notes.txt', 'text/plain')
    const jsonMeta = attachmentMeta('att_json', 'data.json', 'application/json')
    fakeRuntimeApi.readAttachmentBytes.mockImplementation(async (attachmentId: string) => {
      if (attachmentId === 'att_text') {
        return { metadata: textMeta, bytesBase64: btoa('hello text') }
      }
      return { metadata: jsonMeta, bytesBase64: btoa('{"ok":true}') }
    })
    const wrapper = mountAttachmentDrawer([textMeta, jsonMeta])
    const preview = useImagePreviewStore()

    await previewButtonFor(wrapper, 'notes.txt').trigger('click')
    await flushPromises()
    await nextTick()
    expect(preview.visible).toBe(false)
    expect(fakeRuntimeApi.readAttachmentBytes).toHaveBeenCalledWith('att_text')
    expect(wrapper.find('.attachment-text-preview').text()).toBe('hello text')

    await previewButtonFor(wrapper, 'notes.txt').trigger('click')
    await flushPromises()
    await nextTick()
    expect(wrapper.find('.attachment-text-preview').exists()).toBe(false)

    await previewButtonFor(wrapper, 'data.json').trigger('click')
    await flushPromises()
    await nextTick()
    expect(wrapper.find('.attachment-text-preview').text()).toBe('{"ok":true}')
    expect(preview.visible).toBe(false)
    wrapper.unmount()
  })
})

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

function mountDrawer(listeners: Record<string, unknown> = {}) {
  return mount(RecordDrawer, {
    attrs: listeners,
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


describe('RecordDrawer relation navigation, dirty state and backlinks', () => {
  const ownerField: CatalogField = field('fld_owner', 'relation', {
    type: 'relation',
    config: {
      cardinality: 'SINGLE',
      targetTableId: 'tbl_people',
      labelFieldId: 'fld_name',
      onDelete: 'SET_NULL'
    },
    nullable: true,
    defaultValue: null
  })
  const helpersField: CatalogField = field('fld_helpers', 'relation', {
    type: 'relation',
    config: {
      cardinality: 'MULTIPLE',
      targetTableId: 'tbl_people',
      labelFieldId: 'fld_name',
      onDelete: 'SET_NULL'
    },
    nullable: true,
    defaultValue: null
  })

  function mountWithRelation(
    values: Record<string, unknown>,
    expandedRelations: NonNullable<DataRecord['expandedRelations']>,
    extra: Record<string, unknown> = {}
  ) {
    const relationRecord: DataRecord = {
      ...record,
      fields: { ...values },
      expandedRelations
    }
    return mount(RecordDrawer, {
      props: {
        visible: true,
        record: relationRecord,
        fields: [ownerField, helpersField],
        saving: false,
        error: null,
        baseId: 'base_1',
        tableId: 'tbl_1',
        ...extra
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
  }

  it('renders relation chips from options and expanded labels and emits navigation', async () => {
    fakeRuntimeApi.queryRecords.mockResolvedValue({
      records: [],
      totalCount: 0,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: [],
      summaries: []
    })
    const onNavigateRelation = vi.fn()
    const wrapper = mountWithRelation(
      { fld_owner: 'rec_person', fld_helpers: ['rec_person', 'rec_other'] },
      {
        fld_owner: [{ recordId: 'rec_person', label: '陈敏', deleted: false }],
        fld_helpers: [
          { recordId: 'rec_person', label: '陈敏', deleted: false },
          { recordId: 'rec_other', label: '李雷', deleted: false }
        ]
      },
      { onNavigateRelation }
    )
    await nextTick()
    const chips = wrapper.findAll('.relation-jump-chip')
    expect(chips.map((chip) => chip.text())).toEqual(['陈敏↗', '陈敏↗', '李雷↗'])
    expect(chips[0]?.attributes('aria-label')).toContain('跳转到关联记录 陈敏')
    await chips[1]?.trigger('click')
    expect(onNavigateRelation).toHaveBeenLastCalledWith({
      targetTableId: 'tbl_people',
      targetRecordId: 'rec_person'
    })
    await chips[2]?.trigger('click')
    expect(onNavigateRelation).toHaveBeenLastCalledWith({
      targetTableId: 'tbl_people',
      targetRecordId: 'rec_other'
    })
    expect(wrapper.findAll('.stub-select')).toHaveLength(2)
    wrapper.unmount()
  })

  it('emits dirty state changes and resets to false on unmount', async () => {
    const onDirtyChange = vi.fn()
    const wrapper = mountDrawer({ onDirtyChange })
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    const textarea = wrapper.find('[data-field-id="fld_notes"] textarea')
    await textarea.setValue('changed notes')
    await nextTick()
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    wrapper.unmount()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('renders grouped backlinks, truncation hints and emits source navigation', async () => {
    fakeRuntimeApi.listRecordBacklinks.mockResolvedValue([
      {
        sourceTableId: 'tbl_tasks',
        sourceTableName: '任务',
        sourceFieldId: 'fld_ref',
        sourceFieldName: '客户',
        totalCount: 5,
        records: [
          { recordId: 'rec_t1', label: '任务一', updatedAt: now }
        ]
      }
    ])
    fakeRuntimeApi.queryRecords.mockResolvedValue({
      records: [],
      totalCount: 0,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: [],
      summaries: []
    })
    const onNavigateRelation = vi.fn()
    const wrapper = mount(RecordDrawer, {
      attrs: { onNavigateRelation },
      props: {
        visible: true,
        record,
        fields: [notesField],
        saving: false,
        error: null,
        baseId: 'base_1',
        tableId: 'tbl_1'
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
    await nextTick()
    await Promise.resolve()
    await nextTick()
    expect(fakeRuntimeApi.listRecordBacklinks).toHaveBeenCalledWith('base_1', 'tbl_1', 'rec_1')
    const section = wrapper.find('.backlinks-section')
    expect(section.exists()).toBe(true)
    expect(section.text()).toContain('被引用记录（Backlinks）')
    expect(section.text()).toContain('任务 · 客户')
    expect(section.find('.backlink-count-badge').text()).toBe('5')
    expect(section.text()).toContain('仅展示最近 1 条，共 5 条')
    await section.find('.backlink-item').trigger('click')
    expect(onNavigateRelation).toHaveBeenLastCalledWith({
      targetTableId: 'tbl_tasks',
      targetRecordId: 'rec_t1'
    })

    await wrapper.setProps({
      record: { ...record, version: 2, updatedAt: '2026-01-02T00:00:00.000Z' }
    })
    await nextTick()
    expect(fakeRuntimeApi.listRecordBacklinks).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('hides backlinks for creating records and empty results', async () => {
    fakeRuntimeApi.listRecordBacklinks.mockResolvedValue([])
    const wrapper = mount(RecordDrawer, {
      props: {
        visible: true,
        record,
        fields: [notesField],
        saving: false,
        error: null,
        baseId: 'base_1',
        tableId: 'tbl_1'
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
    await nextTick()
    await Promise.resolve()
    await nextTick()
    expect(fakeRuntimeApi.listRecordBacklinks).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.backlinks-section').exists()).toBe(false)

    fakeRuntimeApi.listRecordBacklinks.mockClear()
    const creatingWrapper = mount(RecordDrawer, {
      props: {
        visible: true,
        record: null,
        fields: [notesField],
        saving: false,
        creating: true,
        error: null,
        baseId: 'base_1',
        tableId: 'tbl_1'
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
    await nextTick()
    expect(fakeRuntimeApi.listRecordBacklinks).not.toHaveBeenCalled()
    expect(creatingWrapper.find('.backlinks-section').exists()).toBe(false)
    wrapper.unmount()
    creatingWrapper.unmount()
  })
})


describe('RecordDrawer backlink refresh generation', () => {
  it('refreshes backlinks after inbound source changes without a target version change', async () => {
    fakeRuntimeApi.queryRecords.mockResolvedValue({
      records: [],
      totalCount: 0,
      limit: 100,
      offset: 0,
      hasMore: false,
      groupBuckets: [],
      summaries: []
    })
    fakeRuntimeApi.listRecordBacklinks.mockResolvedValueOnce([
      {
        sourceTableId: 'tbl_tasks',
        sourceTableName: '任务',
        sourceFieldId: 'fld_ref',
        sourceFieldName: '客户',
        totalCount: 1,
        records: [{ recordId: 'rec_t1', label: '旧引用', updatedAt: now }]
      }
    ])
    const wrapper = mount(RecordDrawer, {
      props: {
        visible: true,
        record,
        fields: [notesField],
        saving: false,
        error: null,
        baseId: 'base_1',
        tableId: 'tbl_1',
        backlinkRefreshToken: 0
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
    await nextTick()
    await Promise.resolve()
    await nextTick()
    expect(fakeRuntimeApi.listRecordBacklinks).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.backlinks-section').text()).toContain('旧引用')

    fakeRuntimeApi.listRecordBacklinks.mockResolvedValueOnce([
      {
        sourceTableId: 'tbl_tasks',
        sourceTableName: '任务',
        sourceFieldId: 'fld_ref',
        sourceFieldName: '客户',
        totalCount: 2,
        records: [{ recordId: 'rec_t1', label: '新引用', updatedAt: now }]
      }
    ])
    await wrapper.setProps({ backlinkRefreshToken: 1 })
    await nextTick()
    await Promise.resolve()
    await nextTick()
    expect(fakeRuntimeApi.listRecordBacklinks).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.backlinks-section').text()).toContain('新引用')
    expect(wrapper.find('.backlinks-section').text()).toContain('仅展示最近 1 条，共 2 条')
    expect(wrapper.find('.backlinks-section').text()).not.toContain('旧引用')

    fakeRuntimeApi.listRecordBacklinks.mockResolvedValueOnce([])
    await wrapper.setProps({ backlinkRefreshToken: 2 })
    await nextTick()
    await Promise.resolve()
    await nextTick()
    expect(fakeRuntimeApi.listRecordBacklinks).toHaveBeenCalledTimes(3)
    expect(wrapper.find('.backlinks-section').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('RecordDrawer create-mode prefilled fields', () => {
  it('merges initialFields without marking a fresh draft dirty and refreshes on new prefill', async () => {
    const onDirtyChange = vi.fn()
    const onSave = vi.fn()
    const wrapper = mount(RecordDrawer, {
      attrs: { onDirtyChange, onSave },
      props: {
        visible: true,
        record: null,
        fields: [notesField, countField],
        saving: false,
        creating: true,
        initialFields: { fld_notes: '来自列', fld_count: 7 },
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
    await nextTick()
    expect(
      (wrapper.find('[data-field-id="fld_notes"] textarea').element as HTMLTextAreaElement)
        .value
    ).toBe('来自列')
    expect(
      (wrapper.find('[data-field-id="fld_count"] input').element as HTMLInputElement).value
    ).toBe('7')
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    expect(onDirtyChange.mock.calls.every((call) => call[0] === false)).toBe(true)

    await wrapper.setProps({ initialFields: { fld_notes: '第二列', fld_count: 0 } })
    await nextTick()
    expect(
      (wrapper.find('[data-field-id="fld_notes"] textarea').element as HTMLTextAreaElement)
        .value
    ).toBe('第二列')
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)

    const saveButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('保存记录'))
    await saveButton?.trigger('click')
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ fld_notes: '第二列', fld_count: 0 }),
      undefined
    )
    wrapper.unmount()
  })
})

describe('RecordDrawer save keyboard shortcut', () => {
  function mountShortcutDrawer(
    options: {
      saving?: boolean
      shortcutDisabled?: boolean
      onSave?: ReturnType<typeof vi.fn>
    } = {}
  ) {
    return mount(RecordDrawer, {
      attrs: { onSave: options.onSave ?? vi.fn() },
      props: {
        visible: true,
        record,
        fields: [notesField, countField],
        saving: options.saving ?? false,
        shortcutDisabled: options.shortcutDisabled ?? false,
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
  }

  function dispatchSaveShortcut(
    target: EventTarget,
    init: KeyboardEventInit = {}
  ): KeyboardEvent {
    const event = new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
      ...init
    })
    target.dispatchEvent(event)
    return event
  }

  it('saves on Ctrl+S and Cmd+S and ignores IME and modifier variants', () => {
    const onSave = vi.fn()
    const wrapper = mountShortcutDrawer({ onSave })
    const target = wrapper.find('[data-field-id="fld_notes"] textarea')
      .element as HTMLElement

    const ctrlEvent = dispatchSaveShortcut(target)
    expect(ctrlEvent.defaultPrevented).toBe(true)
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ fld_notes: 'existing notes', fld_count: 42 }),
      { expectedVersion: 3 }
    )

    const metaEvent = dispatchSaveShortcut(target, {
      key: 'S',
      ctrlKey: false,
      metaKey: true
    })
    expect(metaEvent.defaultPrevented).toBe(true)
    expect(onSave).toHaveBeenCalledTimes(2)

    const composing = new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      isComposing: true,
      bubbles: true,
      cancelable: true
    })
    target.dispatchEvent(composing)
    expect(composing.defaultPrevented).toBe(false)
    expect(onSave).toHaveBeenCalledTimes(2)

    const keyCode229 = new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    })
    Object.defineProperty(keyCode229, 'keyCode', { value: 229 })
    target.dispatchEvent(keyCode229)
    expect(keyCode229.defaultPrevented).toBe(false)
    expect(onSave).toHaveBeenCalledTimes(2)

    for (const init of [
      { ctrlKey: true, shiftKey: true },
      { ctrlKey: true, altKey: true },
      { ctrlKey: false, metaKey: false }
    ]) {
      const variant = dispatchSaveShortcut(target, init)
      expect(variant.defaultPrevented).toBe(false)
    }
    expect(onSave).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('does not save while saving, disabled, or blocked by a confirmation modal', () => {
    const onSave = vi.fn()
    const savingWrapper = mountShortcutDrawer({ saving: true, onSave })
    const savingEvent = dispatchSaveShortcut(
      savingWrapper.find('[data-field-id="fld_notes"] textarea').element as HTMLElement
    )
    expect(savingEvent.defaultPrevented).toBe(false)
    expect(onSave).not.toHaveBeenCalled()
    savingWrapper.unmount()

    const disabledWrapper = mountShortcutDrawer({ shortcutDisabled: true, onSave })
    const disabledEvent = dispatchSaveShortcut(
      disabledWrapper.find('[data-field-id="fld_notes"] textarea').element as HTMLElement
    )
    expect(disabledEvent.defaultPrevented).toBe(false)
    expect(onSave).not.toHaveBeenCalled()
    disabledWrapper.unmount()

    const modalWrapper = mountShortcutDrawer({ onSave })
    const dialog = document.createElement('div')
    dialog.className = 'navigation-confirm-dialog'
    document.body.appendChild(dialog)
    try {
      const modalEvent = dispatchSaveShortcut(
        modalWrapper.find('[data-field-id="fld_notes"] textarea').element as HTMLElement
      )
      expect(modalEvent.defaultPrevented).toBe(false)
      expect(onSave).not.toHaveBeenCalled()
    } finally {
      dialog.remove()
      modalWrapper.unmount()
    }
  })

  it('honors already-prevented Ctrl/Cmd+S events', () => {
    const onSave = vi.fn()
    const wrapper = mountShortcutDrawer({ onSave })
    const target = wrapper.find('[data-field-id="fld_notes"] textarea')
      .element as HTMLElement
    const blocker = (event: KeyboardEvent): void => event.preventDefault()
    target.addEventListener('keydown', blocker)
    try {
      const event = dispatchSaveShortcut(target)
      expect(event.defaultPrevented).toBe(true)
      expect(onSave).not.toHaveBeenCalled()
    } finally {
      target.removeEventListener('keydown', blocker)
      wrapper.unmount()
    }
  })

  it('blocks save click and Ctrl/Cmd+S while an attachment upload is pending', async () => {
    const attachmentField = field('fld_attachment', 'attachment', {
      type: 'attachment',
      config: {},
      nullable: true,
      defaultValue: null
    })
    const onSave = vi.fn()
    let resolveUpload!: (metadata: AttachmentItemMetadata) => void
    const uploadPromise = new Promise<AttachmentItemMetadata>((resolve) => {
      resolveUpload = resolve
    })
    fakeRuntimeApi.saveAttachment.mockReturnValueOnce(uploadPromise)
    const wrapper = mount(RecordDrawer, {
      attrs: { onSave },
      props: {
        visible: true,
        record,
        fields: [attachmentField],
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
    const input = wrapper.find('input[type="file"]')
    const fakeFile = {
      name: 'doc.pdf',
      type: 'application/pdf',
      arrayBuffer: async () => new ArrayBuffer(4)
    }
    Object.defineProperty(input.element, 'files', {
      configurable: true,
      value: [fakeFile]
    })
    await input.trigger('change')
    await nextTick()
    expect(fakeRuntimeApi.saveAttachment).toHaveBeenCalledTimes(1)

    const saveButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('保存记录'))!
    expect(saveButton.attributes('disabled')).toBeDefined()
    await saveButton.trigger('click')
    expect(onSave).not.toHaveBeenCalled()
    const blockedKey = dispatchSaveShortcut(wrapper.find('.record-form').element)
    expect(blockedKey.defaultPrevented).toBe(false)
    expect(onSave).not.toHaveBeenCalled()

    const metadata: AttachmentItemMetadata = {
      attachmentId: 'att_uploaded',
      fileName: 'doc.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 4,
      sha256: 'b'.repeat(64),
      createdAt: now
    }
    resolveUpload(metadata)
    await flushPromises()
    await nextTick()
    expect(saveButton.attributes('disabled')).toBeUndefined()

    await saveButton.trigger('click')
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ fld_attachment: [metadata] }),
      { expectedVersion: 3 }
    )
    const allowedKey = dispatchSaveShortcut(wrapper.find('.record-form').element)
    expect(allowedKey.defaultPrevented).toBe(true)
    expect(onSave).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})
