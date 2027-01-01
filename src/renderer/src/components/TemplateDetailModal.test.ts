// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import TemplateDetailModal from './TemplateDetailModal.vue'
import { findTemplateFixture } from '../templates/starter-template-test-fixtures'

const ModalStub = defineComponent({
  name: 'AModal',
  props: { visible: Boolean, title: String, width: [Number, String] },
  emits: ['update:visible', 'cancel'],
  setup(props, { slots }) {
    return () =>
      props.visible
        ? h(
            'div',
            {
              class: 'modal-stub',
              role: 'dialog',
              'aria-label': props.title,
              'data-width': props.width
            },
            slots.default?.()
          )
        : null
  }
})

let mounted: ReturnType<typeof mount> | null = null

function mountDetail(
  props: Partial<{
    visible: boolean
    template: ReturnType<typeof findTemplateFixture> | null
    showUseAction: boolean
  }> = {},
  listeners: Record<string, unknown> = {}
) {
  mounted = mount(TemplateDetailModal, {
    props: {
      visible: props.visible ?? true,
      template:
        props.template === undefined ? findTemplateFixture('crm-pipeline') : props.template,
      showUseAction: props.showUseAction ?? true
    },
    attrs: listeners,
    global: { components: { 'a-modal': ModalStub } }
  })
  return mounted
}

afterEach(() => {
  mounted?.unmount()
  mounted = null
  document.body.innerHTML = ''
})

describe('TemplateDetailModal', () => {
  it('renders the complete relation chain, tables, views, default markers and fields', () => {
    const wrapper = mountDetail()
    const dialog = wrapper.find('.modal-stub')
    expect(dialog.exists()).toBe(true)
    expect(dialog.attributes('aria-label')).toBe('CRM 客户与商机管理 · 模板详情')
    expect(dialog.attributes('data-width')).toBe('680')

    const header = wrapper.find('.template-detail-header')
    expect(header.text()).toContain('CRM 客户与商机管理')
    expect(header.text()).toContain('CRM')
    expect(header.text()).toContain('覆盖客户、联系人、商机、跟进与合同回款的完整商业闭环。')
    expect(header.find('.template-detail-metrics').text()).toBe(
      '5 张表 · 43 字段 · 23 条示例数据'
    )
    expect(header.findAll('.detail-view-badge').map((badge) => badge.text())).toEqual([
      '看板',
      '表格',
      '日历'
    ])
    expect(header.find('.template-detail-chain').text()).toContain(
      '客户公司 → 联系人 → 销售商机 → 跟进记录 → 合同与回款'
    )

    const tables = wrapper.findAll('.template-detail-table')
    expect(tables).toHaveLength(2)
    expect(tables[0]?.text()).toContain('客户公司')
    expect(tables[0]?.text()).toContain('9 字段 · 4 条示例')
    const views = tables[0]!.findAll('.detail-view-pill')
    expect(views.map((pill) => pill.text())).toEqual([
      '客户状态看板 · 看板（默认）',
      '重点大客户 · 表格'
    ])
    expect(views[0]?.attributes('data-default')).toBe('true')
    expect(views[1]?.attributes('data-default')).toBe('false')

    const fieldTexts = tables[0]!.findAll('.detail-field').map((field) => field.text())
    expect(fieldTexts).toEqual([
      '客户名称短文本唯一',
      '年营收(万元)小数',
      '客户状态单选'
    ])
    expect(tables[1]?.text()).toContain('合同与回款')
    expect(tables[1]?.text()).toContain('合同编号短文本唯一')
    expect(tables[1]?.find('.detail-view-pill').text()).toBe('合同台账 · 表格（默认）')
    wrapper.unmount()
  })

  it('emits use-template and closes when the primary action is enabled', async () => {
    const useTemplate = vi.fn()
    const close = vi.fn()
    const wrapper = mountDetail(
      { showUseAction: true },
      { onUseTemplate: useTemplate, 'onUpdate:visible': close }
    )
    const useButton = wrapper.find('.template-detail-use')
    expect(useButton.text()).toBe('使用此模板创建 Base')
    await useButton.trigger('click')
    expect(useTemplate).toHaveBeenCalledWith('crm-pipeline')
    expect(close).toHaveBeenCalledWith(false)
    wrapper.unmount()
  })

  it('hides the primary action when showUseAction is false and only closes', async () => {
    const useTemplate = vi.fn()
    const close = vi.fn()
    const wrapper = mountDetail(
      { showUseAction: false },
      { onUseTemplate: useTemplate, 'onUpdate:visible': close }
    )
    expect(wrapper.find('.template-detail-use').exists()).toBe(false)
    const closeButton = wrapper.find('.template-detail-close')
    expect(closeButton.text()).toBe('关闭')
    await closeButton.trigger('click')
    expect(close).toHaveBeenCalledWith(false)
    expect(useTemplate).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('renders nothing when no template is selected', () => {
    const wrapper = mountDetail({ template: null })
    // The underlying Arco modal stays mounted so its popup stack can cleanly unwind.
    expect(wrapper.findComponent(ModalStub).exists()).toBe(true)
    expect(wrapper.findComponent(ModalStub).props('visible')).toBe(false)
    expect(wrapper.find('.template-detail-modal').exists()).toBe(false)
    wrapper.unmount()
  })
})
