// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { Modal as ArcoModal } from '@arco-design/web-vue'
import CreateBaseModal from './CreateBaseModal.vue'
import TemplateDetailModal from './TemplateDetailModal.vue'
import {
  STARTER_TEMPLATE_SUMMARIES_FIXTURE
} from '../templates/starter-template-test-fixtures'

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

const globalComponents = { 'a-modal': ModalStub }

let mounted: ReturnType<typeof mount> | null = null

function mountModal(
  props: Partial<{
    visible: boolean
    initialMode: 'blank' | 'template'
    initialTemplateId: string | null
    templates: typeof STARTER_TEMPLATE_SUMMARIES_FIXTURE
    templatesLoading: boolean
    templatesError: string | null
    submitting: boolean
    error: string | null
  }> = {},
  listeners: Record<string, unknown> = {}
) {
  mounted = mount(CreateBaseModal, {
    attachTo: document.body,
    props: {
      visible: props.visible ?? true,
      initialMode: props.initialMode ?? 'blank',
      initialTemplateId: props.initialTemplateId ?? null,
      templates: props.templates ?? STARTER_TEMPLATE_SUMMARIES_FIXTURE,
      templatesLoading: props.templatesLoading ?? false,
      templatesError: props.templatesError ?? null,
      submitting: props.submitting ?? false,
      error: props.error ?? null
    },
    attrs: listeners,
    global: { components: globalComponents }
  })
  return mounted
}

function primaryButton(wrapper: ReturnType<typeof mount>) {
  return wrapper.find('.footer-button.primary')
}

function mountWithRealArcoModal() {
  let hostWrapper: ReturnType<typeof mount> | null = null
  hostWrapper = mount(CreateBaseModal, {
    attachTo: document.body,
    props: {
      visible: true,
      initialMode: 'template',
      initialTemplateId: 'crm-pipeline',
      templates: STARTER_TEMPLATE_SUMMARIES_FIXTURE,
      templatesLoading: false,
      templatesError: null,
      submitting: false,
      error: null
    },
    attrs: {
      'onUpdate:visible': (value: boolean) => {
        if (hostWrapper) {
          void hostWrapper.setProps({ visible: value })
        }
      }
    },
    global: { components: { 'a-modal': ArcoModal } }
  })
  mounted = hostWrapper
  return hostWrapper
}

function dispatchEscape(): void {
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  )
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isEffectivelyVisible(element: HTMLElement): boolean {
  let node: HTMLElement | null = element
  while (node) {
    if (node.hidden) {
      return false
    }
    const style = window.getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false
    }
    node = node.parentElement
  }
  return true
}

function isOpenDialog(selector: string): boolean {
  const content = document.querySelector<HTMLElement>(selector)
  if (!content) {
    return false
  }
  const dialog = content.closest<HTMLElement>('.arco-modal')
  return dialog ? isEffectivelyVisible(dialog) : isEffectivelyVisible(content)
}

afterEach(() => {
  mounted?.unmount()
  mounted = null
  document.body.innerHTML = ''
})

describe('CreateBaseModal segmented mode', () => {
  it('always shows the blank | template toggle in both modes', async () => {
    const wrapper = mountModal()
    await flushPromises()
    const options = wrapper.findAll('.mode-option')
    expect(options.map((option) => option.text())).toEqual(['空白创建', '从模板创建'])
    expect(options[0]?.attributes('aria-pressed')).toBe('true')
    expect(options[1]?.attributes('aria-pressed')).toBe('false')
    expect(wrapper.find('.modal-stub').attributes('data-width')).toBe('440')

    await options[1]?.trigger('click')
    expect(wrapper.findAll('.mode-option')[1]?.attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('.template-panel').exists()).toBe(true)
    expect(wrapper.find('.blank-panel').exists()).toBe(false)
    expect(wrapper.find('.modal-stub').attributes('data-width')).toBe('680')

    const second = mountModal({
      initialMode: 'template',
      initialTemplateId: 'crm-pipeline'
    })
    await flushPromises()
    expect(second.findAll('.mode-option').map((option) => option.text())).toEqual([
      '空白创建',
      '从模板创建'
    ])
    expect(second.findAll('.mode-option')[1]?.attributes('aria-pressed')).toBe('true')
    expect(second.find('.modal-stub').attributes('data-width')).toBe('680')
  })
})

describe('CreateBaseModal blank mode', () => {
  it('focuses the name input immediately and submits with Enter', async () => {
    const wrapper = mountModal()
    await flushPromises()
    await nextTick()
    const input = wrapper.find<HTMLInputElement>('input[aria-label="Base 名称"]')
    expect(input.exists()).toBe(true)
    expect(document.activeElement).toBe(input.element)

    await input.setValue('产品运营')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit-blank')).toEqual([['产品运营']])
  })

  it('validates empty and overly long names locally before emitting', async () => {
    const wrapper = mountModal()
    await flushPromises()
    await primaryButton(wrapper).trigger('click')
    expect(wrapper.emitted('submit-blank')).toBeUndefined()
    expect(wrapper.find('.create-base-error').text()).toContain('请输入 Base 名称')

    const input = wrapper.find<HTMLInputElement>('input[aria-label="Base 名称"]')
    await input.setValue('x'.repeat(121))
    await primaryButton(wrapper).trigger('click')
    expect(wrapper.emitted('submit-blank')).toBeUndefined()
    expect(wrapper.find('.create-base-error').text()).toContain('120')
  })

  it('emits update:visible false when cancelled', async () => {
    const wrapper = mountModal()
    await flushPromises()
    await wrapper.find('.footer-button.secondary').trigger('click')
    expect(wrapper.emitted('update:visible')).toEqual([[false]])
  })

  it('ignores Enter during IME composition and keyCode 229 before submitting', async () => {
    const wrapper = mountModal()
    await flushPromises()
    const input = wrapper.find<HTMLInputElement>('input[aria-label="Base 名称"]')
    await input.setValue('中文名称')

    await input.trigger('compositionstart')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit-blank')).toBeUndefined()

    await input.trigger('compositionend')
    const imeEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true
    })
    Object.defineProperty(imeEvent, 'keyCode', { value: 229 })
    input.element.dispatchEvent(imeEvent)
    await nextTick()
    expect(wrapper.emitted('submit-blank')).toBeUndefined()

    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit-blank')).toEqual([['中文名称']])
  })

  it('resets composition state after closing the modal', async () => {
    const wrapper = mountModal()
    await flushPromises()
    const firstInput = wrapper.find<HTMLInputElement>('input[aria-label="Base 名称"]')
    await firstInput.trigger('compositionstart')
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()

    const input = wrapper.find<HTMLInputElement>('input[aria-label="Base 名称"]')
    await input.setValue('恢复后输入')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit-blank')).toEqual([['恢复后输入']])
  })
})

describe('CreateBaseModal template mode', () => {
  it('preselects initialTemplateId and renders the focused template summary', async () => {
    const wrapper = mountModal({
      initialMode: 'template',
      initialTemplateId: 'content-studio'
    })
    await flushPromises()
    expect(wrapper.findAll('.template-list-item')).toHaveLength(4)
    const selected = wrapper.find('.template-list-item[data-template-id="content-studio"]')
    expect(selected.attributes('aria-selected')).toBe('true')
    expect(selected.classes()).toContain('active')
    expect(wrapper.findAll('.template-list-item')[0]?.text()).toContain('CRM · 5 张表')
    expect(wrapper.findAll('.template-list-item')[0]?.text()).not.toContain('字段')
    expect(selected.text()).toContain('内容 · 4 张表')
    expect(selected.text()).not.toContain('34 字段')

    const preview = wrapper.find('.template-preview')
    expect(preview.text()).toContain('内容创作与素材画廊')
    expect(preview.text()).toContain('内容')
    expect(preview.text()).toContain('内容创作与素材画廊')
    expect(preview.text()).toContain('日历')
    expect(preview.text()).toContain('看板')
    expect(preview.text()).toContain('表格')
    expect(preview.text()).toContain('画廊')
    expect(preview.text()).toContain('包含数据表')
    expect(preview.findAll('.preview-table-chip').map((chip) => chip.text())).toEqual([
      '内容选题与排期',
      '灵感与素材画廊'
    ])
    expect(preview.text()).not.toContain('选题编号')
    expect(preview.text()).not.toContain('选题日历')
    expect(preview.text()).not.toContain('关系链')
    expect(preview.text()).not.toContain('→')
    expect(preview.text()).not.toContain('短文本')

    const nameInput = wrapper.find<HTMLInputElement>(
      '.template-form-row input[aria-label="Base 名称"]'
    )
    expect(nameInput.element.value).toBe('内容创作与素材画廊')
    const checkbox = wrapper.find<HTMLInputElement>('.sample-checkbox input[type="checkbox"]')
    expect(checkbox.element.checked).toBe(true)
  })

  it('switches templates, tracks manual name edits, toggles samples and submits', async () => {
    const wrapper = mountModal({
      initialMode: 'template',
      initialTemplateId: 'crm-pipeline'
    })
    await flushPromises()
    const nameInput = wrapper.find<HTMLInputElement>(
      '.template-form-row input[aria-label="Base 名称"]'
    )
    expect(nameInput.element.value).toBe('CRM 客户与商机管理')

    await wrapper.find('.template-list-item[data-template-id="project-delivery"]').trigger('click')
    expect(wrapper.find('.template-preview').text()).toContain('项目交付与任务协作')
    expect(nameInput.element.value).toBe('项目交付与任务协作')

    await nameInput.setValue('我的交付空间')
    await wrapper.find('.template-list-item[data-template-id="personal-hub"]').trigger('click')
    expect(wrapper.find('.template-preview').text()).toContain('个人知识、订阅与资产中心')
    expect(nameInput.element.value).toBe('我的交付空间')

    const checkbox = wrapper.find<HTMLInputElement>('.sample-checkbox input[type="checkbox"]')
    await checkbox.setValue(false)
    expect(checkbox.element.checked).toBe(false)

    await primaryButton(wrapper).trigger('click')
    expect(wrapper.emitted('submit-template')).toEqual([
      [
        {
          templateId: 'personal-hub',
          displayName: '我的交付空间',
          includeSampleRecords: false
        }
      ]
    ])
  })

  it('preselects the requested template once the catalog finishes loading', async () => {
    const wrapper = mountModal({
      initialMode: 'template',
      initialTemplateId: 'personal-hub',
      templates: [],
      templatesLoading: true
    })
    await flushPromises()
    expect(wrapper.find('.template-picker .template-state').text()).toContain('正在加载模板')
    expect(primaryButton(wrapper).attributes('disabled')).toBeDefined()

    await wrapper.setProps({
      templates: STARTER_TEMPLATE_SUMMARIES_FIXTURE,
      templatesLoading: false
    })
    await flushPromises()
    expect(
      wrapper
        .find('.template-list-item[data-template-id="personal-hub"]')
        .attributes('aria-selected')
    ).toBe('true')
    const nameInput = wrapper.find<HTMLInputElement>(
      '.template-form-row input[aria-label="Base 名称"]'
    )
    expect(nameInput.element.value).toBe('个人知识、订阅与资产中心')
  })

  it('falls back to the first template when initialTemplateId is unknown', async () => {
    const wrapper = mountModal({
      initialMode: 'template',
      initialTemplateId: 'does-not-exist'
    })
    await flushPromises()
    expect(
      wrapper
        .find('.template-list-item[data-template-id="crm-pipeline"]')
        .attributes('aria-selected')
    ).toBe('true')
    expect(
      wrapper.find<HTMLInputElement>('.template-form-row input[aria-label="Base 名称"]').element
        .value
    ).toBe('CRM 客户与商机管理')
  })

  it('clears the auto-prefilled name when switching back to blank mode', async () => {
    const wrapper = mountModal({
      initialMode: 'template',
      initialTemplateId: 'crm-pipeline'
    })
    await flushPromises()
    await wrapper.find('.mode-option[data-mode="blank"]').trigger('click')
    await flushPromises()
    const input = wrapper.find<HTMLInputElement>('input[aria-label="Base 名称"]')
    expect(input.element.value).toBe('')
    expect(document.activeElement).toBe(input.element)
  })

  it('renders loading, error and retry states plus parent submit feedback', async () => {
    const retry = vi.fn()
    const wrapper = mountModal(
      {
        initialMode: 'template',
        templates: [],
        templatesError: '模板加载失败'
      },
      { onRetryTemplates: retry }
    )
    await flushPromises()
    expect(wrapper.find('.template-preview .template-state').text()).toContain('选择左侧模板')
    const errorState = wrapper.find('.template-picker .template-state.error')
    expect(errorState.text()).toContain('模板加载失败')
    await wrapper.find('.retry-button').trigger('click')
    expect(retry).toHaveBeenCalledTimes(1)
    expect(primaryButton(wrapper).attributes('disabled')).toBeDefined()

    await wrapper.setProps({
      templates: STARTER_TEMPLATE_SUMMARIES_FIXTURE,
      templatesError: null,
      error: '创建失败',
      submitting: true
    })
    await flushPromises()
    expect(wrapper.find('.create-base-error').text()).toContain('创建失败')
    expect(primaryButton(wrapper).text()).toBe('正在创建…')
    expect(primaryButton(wrapper).attributes('disabled')).toBeDefined()
    expect(wrapper.find('.footer-button.secondary').attributes('disabled')).toBeDefined()
  })

  it('validates an empty template base name and ignores submits while submitting', async () => {
    const wrapper = mountModal({
      initialMode: 'template',
      initialTemplateId: 'crm-pipeline'
    })
    await flushPromises()
    const nameInput = wrapper.find<HTMLInputElement>(
      '.template-form-row input[aria-label="Base 名称"]'
    )
    await nameInput.setValue('   ')
    await primaryButton(wrapper).trigger('click')
    expect(wrapper.emitted('submit-template')).toBeUndefined()
    expect(wrapper.find('.create-base-error').text()).toContain('请输入 Base 名称')
  })

  it('opens the full TemplateDetailModal without a primary action and resets it on close, blank switch or submit', async () => {
    const wrapper = mountModal({
      initialMode: 'template',
      initialTemplateId: 'crm-pipeline'
    })
    await flushPromises()
    const detailButton = wrapper.find('.preview-detail-link')
    expect(detailButton.text()).toBe('查看完整详情')
    expect(detailButton.attributes('disabled')).toBeUndefined()

    await detailButton.trigger('click')
    await nextTick()
    let detail = wrapper.findComponent(TemplateDetailModal)
    expect(detail.props('visible')).toBe(true)
    expect(detail.props('template')?.id).toBe('crm-pipeline')
    expect(detail.props('showUseAction')).toBe(false)
    const detailContent = wrapper.find('.template-detail-modal')
    expect(detailContent.exists()).toBe(true)
    expect(detailContent.text()).toContain('客户公司')
    expect(detailContent.text()).toContain('客户名称')
    expect(detailContent.text()).toContain('短文本')
    expect(detailContent.text()).toContain('唯一')
    expect(detailContent.find('.template-detail-use').exists()).toBe(false)

    await wrapper.find('.template-detail-close').trigger('click')
    await nextTick()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(false)
    expect(wrapper.find('.template-detail-modal').exists()).toBe(false)

    // Switching to blank closes the detail modal.
    await wrapper.find('.preview-detail-link').trigger('click')
    await nextTick()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(true)
    await wrapper.find('.mode-option[data-mode="blank"]').trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(false)

    // Closing CreateBaseModal resets the detail state.
    await wrapper.find('.mode-option[data-mode="template"]').trigger('click')
    await flushPromises()
    await wrapper.find('.preview-detail-link').trigger('click')
    await nextTick()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(true)
    await wrapper.setProps({ visible: false })
    await nextTick()
    await wrapper.setProps({ visible: true })
    await flushPromises()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(false)

    // Starting submission also closes the detail modal.
    await wrapper.find('.preview-detail-link').trigger('click')
    await nextTick()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(true)
    await wrapper.setProps({ submitting: true })
    await flushPromises()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(false)
    expect(wrapper.find('.preview-detail-link').attributes('disabled')).toBeDefined()
  })

  it('closes the detail modal when template selection falls back or the catalog clears and repopulates', async () => {
    const wrapper = mountModal({
      initialMode: 'template',
      initialTemplateId: 'crm-pipeline'
    })
    await flushPromises()
    await wrapper.find('.preview-detail-link').trigger('click')
    await nextTick()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(true)

    // Replacing the catalog reselects a fallback template; the open detail modal must close
    // instead of silently swapping to the fallback template.
    await wrapper.setProps({
      templates: [STARTER_TEMPLATE_SUMMARIES_FIXTURE[2]!, STARTER_TEMPLATE_SUMMARIES_FIXTURE[3]!]
    })
    await flushPromises()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(false)
    expect(
      wrapper
        .find('.template-list-item[data-template-id="content-studio"]')
        .attributes('aria-selected')
    ).toBe('true')
    expect(wrapper.find('.template-preview').text()).toContain('内容创作与素材画廊')

    // Clearing the catalog and repopulating it must not auto-reopen the detail modal.
    await wrapper.find('.preview-detail-link').trigger('click')
    await nextTick()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(true)
    await wrapper.setProps({ templates: [] })
    await flushPromises()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(false)
    expect(wrapper.find('.template-picker .template-state').text()).toContain('暂无可用模板')

    await wrapper.setProps({ templates: STARTER_TEMPLATE_SUMMARIES_FIXTURE })
    await flushPromises()
    expect(wrapper.findComponent(TemplateDetailModal).props('visible')).toBe(false)
    expect(wrapper.find('.template-preview').text()).toContain('CRM 客户与商机管理')
  })

  it('ignores Enter during IME composition on the template name input', async () => {
    const wrapper = mountModal({
      initialMode: 'template',
      initialTemplateId: 'crm-pipeline'
    })
    await flushPromises()
    const input = wrapper.find<HTMLInputElement>(
      '.template-form-row input[aria-label="Base 名称"]'
    )
    await input.setValue('客户关系管理')

    await input.trigger('compositionstart')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit-template')).toBeUndefined()

    await input.trigger('compositionend')
    const keyCode229 = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true
    })
    Object.defineProperty(keyCode229, 'keyCode', { value: 229 })
    input.element.dispatchEvent(keyCode229)
    await nextTick()
    expect(wrapper.emitted('submit-template')).toBeUndefined()

    const composing = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      isComposing: true
    })
    input.element.dispatchEvent(composing)
    await nextTick()
    expect(wrapper.emitted('submit-template')).toBeUndefined()

    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit-template')).toEqual([
      [
        {
          templateId: 'crm-pipeline',
          displayName: '客户关系管理',
          includeSampleRecords: true
        }
      ]
    ])
  })
})

describe('CreateBaseModal nested real Arco modal Escape behavior', () => {
  it('keeps CreateBaseModal closable after closing the nested detail modal via its footer button', async () => {
    const wrapper = mountWithRealArcoModal()
    await flushPromises()
    await nextTick()
    const detailButton = document.querySelector<HTMLButtonElement>(
      '.create-base-modal .preview-detail-link'
    )
    expect(detailButton).not.toBeNull()
    detailButton!.click()
    await flushPromises()
    await nextTick()
    expect(isOpenDialog('.template-detail-modal')).toBe(true)
    expect(isOpenDialog('.create-base-modal')).toBe(true)

    document.querySelector<HTMLButtonElement>('.template-detail-close')!.click()
    await flushPromises()
    await nextTick()
    await waitMs(350)
    expect(isOpenDialog('.template-detail-modal')).toBe(false)
    expect(isOpenDialog('.create-base-modal')).toBe(true)
    expect(wrapper.emitted('update:visible')).toBeUndefined()

    dispatchEscape()
    await flushPromises()
    await nextTick()
    await waitMs(350)
    expect(wrapper.emitted('update:visible')?.at(-1)).toEqual([false])
    expect((wrapper.props() as Record<string, unknown>).visible).toBe(false)
    expect(isOpenDialog('.create-base-modal')).toBe(false)
  })

  it('closes the nested detail modal via Escape and then closes CreateBaseModal on the next Escape', async () => {
    const wrapper = mountWithRealArcoModal()
    await flushPromises()
    await nextTick()
    document.querySelector<HTMLButtonElement>(
      '.create-base-modal .preview-detail-link'
    )!.click()
    await flushPromises()
    await nextTick()
    expect(isOpenDialog('.template-detail-modal')).toBe(true)
    expect(isOpenDialog('.create-base-modal')).toBe(true)

    dispatchEscape()
    await flushPromises()
    await nextTick()
    await waitMs(350)
    expect(isOpenDialog('.template-detail-modal')).toBe(false)
    expect(isOpenDialog('.create-base-modal')).toBe(true)
    expect(wrapper.emitted('update:visible')).toBeUndefined()

    dispatchEscape()
    await flushPromises()
    await nextTick()
    await waitMs(350)
    expect(wrapper.emitted('update:visible')?.at(-1)).toEqual([false])
    expect((wrapper.props() as Record<string, unknown>).visible).toBe(false)
    expect(isOpenDialog('.create-base-modal')).toBe(false)
  })
})
