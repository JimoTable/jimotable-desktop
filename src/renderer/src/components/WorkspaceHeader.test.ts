// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import WorkspaceHeader from './WorkspaceHeader.vue'

const ButtonStub = { template: '<button><slot /></button>' }
const ViewTabsStub = { template: '<div class="view-tabs-stub" />' }

describe('WorkspaceHeader', () => {
  it('renders primary actions without duplicating the titlebar inspector toggle', () => {
    const wrapper = mount(WorkspaceHeader, {
      props: {
        baseName: 'Base',
        tableName: '联系人',
        recordCount: 3,
        loading: false,
        views: [],
        activeViewId: null
      },
      global: {
        components: {
          'a-button': ButtonStub,
          AButton: ButtonStub,
          ViewTabs: ViewTabsStub
        }
      }
    })

    expect(wrapper.text()).toContain('+ 字段')
    expect(wrapper.text()).toContain('+ 新建')
    expect(wrapper.find('.inspector-toggle').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="切换右侧检查器面板"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="新增记录"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
