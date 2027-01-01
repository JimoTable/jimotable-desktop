// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import TemplateDetailModal from '../components/TemplateDetailModal.vue'
import { STARTER_TEMPLATE_SUMMARIES_FIXTURE } from '../templates/starter-template-test-fixtures'
import TemplatesWorkspaceView from './TemplatesWorkspaceView.vue'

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

function mountView(
  props: Partial<{
    templates: typeof STARTER_TEMPLATE_SUMMARIES_FIXTURE
    loading: boolean
    error: string | null
  }> = {},
  listeners: Record<string, unknown> = {}
) {
  return mount(TemplatesWorkspaceView, {
    props: {
      templates: props.templates ?? STARTER_TEMPLATE_SUMMARIES_FIXTURE,
      loading: props.loading ?? false,
      error: props.error ?? null
    },
    attrs: listeners,
    global: { components: { 'a-modal': ModalStub } }
  })
}

describe('TemplatesWorkspaceView', () => {
  it('renders crisp minimal cards without stats grids, relation chains or inline field breakdowns', () => {
    const wrapper = mountView()
    const cards = wrapper.findAll('.template-card')
    expect(cards).toHaveLength(4)
    expect(cards.map((card) => card.attributes('data-template-id'))).toEqual([
      'crm-pipeline',
      'project-delivery',
      'content-studio',
      'personal-hub'
    ])
    expect(wrapper.find('.templates-header h1').text()).toBe('模板库')

    const first = cards[0]!
    expect(first.find('h2').text()).toBe('CRM 客户与商机管理')
    expect(first.find('.template-category').text()).toBe('CRM')
    expect(first.find('.template-description').text()).toContain('完整商业闭环')
    expect(first.find('.template-table-count').text()).toBe('5 张表')
    expect(first.findAll('.view-badge').map((node) => node.text())).toEqual([
      '看板',
      '表格',
      '日历'
    ])
    expect(first.findAll('.table-name-chip').map((node) => node.text())).toEqual([
      '客户公司',
      '合同与回款'
    ])

    expect(first.find('.template-stats').exists()).toBe(false)
    expect(first.find('.template-relation-chain').exists()).toBe(false)
    expect(first.find('.template-structure').exists()).toBe(false)
    expect(first.find('.template-expand').exists()).toBe(false)
    expect(first.find('.table-summary-chip').exists()).toBe(false)
    expect(first.text()).not.toContain('→')
    expect(first.text()).not.toContain('43')
    expect(first.text()).not.toContain('短文本')
    expect(first.text()).not.toContain('客户名称')

    expect(cards[2]!.findAll('.view-badge').map((node) => node.text())).toEqual([
      '日历',
      '看板',
      '表格',
      '画廊'
    ])
    expect(cards[2]!.findAll('.table-name-chip').map((node) => node.text())).toEqual([
      '内容选题与排期',
      '灵感与素材画廊'
    ])
    expect(wrapper.findAll('.template-detail-button').map((button) => button.text())).toEqual([
      '查看详情',
      '查看详情',
      '查看详情',
      '查看详情'
    ])
    expect(wrapper.findAll('.template-use-button').map((button) => button.text())).toEqual([
      '使用模板',
      '使用模板',
      '使用模板',
      '使用模板'
    ])
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(false)
    wrapper.unmount()
  })

  it('filters templates by category pills', async () => {
    const wrapper = mountView()
    const pills = wrapper.findAll('.filter-pill')
    expect(pills.map((pill) => pill.find('span').text())).toEqual([
      '全部',
      'CRM',
      '项目',
      '内容',
      '个人'
    ])
    expect(pills[0]?.attributes('aria-pressed')).toBe('true')

    await wrapper.find('.filter-pill[data-category="content"]').trigger('click')
    expect(wrapper.findAll('.template-card').map((card) => card.attributes('data-template-id'))).toEqual([
      'content-studio'
    ])
    expect(wrapper.find('.filter-pill[data-category="content"]').attributes('aria-pressed')).toBe(
      'true'
    )
    expect(wrapper.find('.filter-pill[data-category="content"] .filter-count').text()).toBe('1')

    await wrapper.find('.filter-pill[data-category="personal"]').trigger('click')
    expect(wrapper.findAll('.template-card')).toHaveLength(1)
    expect(wrapper.find('.template-card').attributes('data-template-id')).toBe('personal-hub')

    await wrapper.find('.filter-pill[data-category="all"]').trigger('click')
    expect(wrapper.findAll('.template-card')).toHaveLength(4)
    wrapper.unmount()
  })

  it('shows an empty state when a category has no templates', async () => {
    const wrapper = mountView({ templates: [STARTER_TEMPLATE_SUMMARIES_FIXTURE[0]!] })
    await wrapper.find('.filter-pill[data-category="content"]').trigger('click')
    expect(wrapper.findAll('.template-card')).toHaveLength(0)
    expect(wrapper.find('.templates-state').text()).toContain('当前分类下暂无模板')
    wrapper.unmount()
  })

  it('emits use-template directly from the primary card action', async () => {
    const useTemplate = vi.fn()
    const wrapper = mountView({}, { onUseTemplate: useTemplate })
    await wrapper
      .find('.template-card[data-template-id="content-studio"] .template-use-button')
      .trigger('click')
    expect(useTemplate).toHaveBeenCalledWith('content-studio')
    wrapper.unmount()
  })

  it('opens TemplateDetailModal with full field breakdown and emits use-template from it', async () => {
    const useTemplate = vi.fn()
    const wrapper = mountView({}, { onUseTemplate: useTemplate })
    await wrapper
      .find('.template-card[data-template-id="crm-pipeline"] .template-detail-button')
      .trigger('click')
    await nextTick()

    const detail = wrapper.findComponent(TemplateDetailModal)
    expect(detail.props('visible')).toBe(true)
    expect(detail.props('template')?.id).toBe('crm-pipeline')
    expect(detail.props('showUseAction')).toBe(true)
    const detailContent = wrapper.find('.template-detail-modal')
    expect(detailContent.exists()).toBe(true)
    expect(detailContent.text()).toContain('客户公司')
    expect(detailContent.text()).toContain('客户名称')
    expect(detailContent.text()).toContain('短文本')
    expect(detailContent.text()).toContain('唯一')
    expect(detailContent.text()).toContain('客户状态看板 · 看板（默认）')
    expect(detailContent.text()).toContain('客户公司 → 联系人 → 销售商机 → 跟进记录 → 合同与回款')

    await wrapper.find('.template-detail-use').trigger('click')
    await nextTick()
    expect(useTemplate).toHaveBeenCalledWith('crm-pipeline')
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(false)
    expect(wrapper.find('.template-detail-modal').exists()).toBe(false)
    wrapper.unmount()
  })

  it('closes the detail modal when its template disappears from the catalog', async () => {
    const wrapper = mountView()
    await wrapper
      .find('.template-card[data-template-id="content-studio"] .template-detail-button')
      .trigger('click')
    await nextTick()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(true)

    await wrapper.setProps({ templates: [STARTER_TEMPLATE_SUMMARIES_FIXTURE[0]!] })
    await nextTick()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(false)
    wrapper.unmount()
  })

  it('renders loading and error states with a retry action', async () => {
    const loading = mountView({ templates: [], loading: true })
    expect(loading.find('.templates-state').text()).toContain('正在加载模板库')
    loading.unmount()

    const retry = vi.fn()
    const errored = mountView(
      { templates: [], error: '后端暂不可用' },
      { onRetry: retry }
    )
    expect(errored.find('.templates-error').text()).toContain('后端暂不可用')
    await errored.find('.templates-retry').trigger('click')
    await nextTick()
    expect(retry).toHaveBeenCalledTimes(1)
    errored.unmount()
  })
})
