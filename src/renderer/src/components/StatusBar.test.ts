// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import StatusBar from './StatusBar.vue'

describe('StatusBar compact pagination', () => {
  it('uses a native compact limit select and monochrome page buttons', async () => {
    const next = vi.fn()
    const limit = vi.fn()
    const wrapper = mount(StatusBar, {
      props: {
        totalCount: 103,
        offset: 0,
        limit: 100,
        loading: false,
        hasMore: true,
        lastSavedAt: null
      },
      attrs: { onNext: next, 'onUpdate:limit': limit }
    })
    expect(wrapper.text()).toContain('1–100 / 103 条')
    expect(wrapper.text()).toContain('1 / 2')
    expect(wrapper.find('.arco-select').exists()).toBe(false)
    const select = wrapper.find('select.limit-select')
    expect(select.exists()).toBe(true)
    expect(select.findAll('option')).toHaveLength(4)
    await wrapper.find('button[aria-label="下一页"]').trigger('click')
    expect(next).toHaveBeenCalledTimes(1)
    await select.setValue('50')
    expect(limit).toHaveBeenCalledWith(50)
    wrapper.unmount()
  })
})
