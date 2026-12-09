// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import StatusBar from './StatusBar.vue'

function mountStatusBar(extra: Record<string, unknown> = {}) {
  return mount(StatusBar, {
    props: {
      totalCount: 103,
      offset: 0,
      limit: 100,
      loading: false,
      hasMore: true,
      lastSavedAt: null,
      ...extra
    }
  })
}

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

  it('shows an external sync label and yields to the saved label', () => {
    const saved = mountStatusBar({ lastSavedAt: '2026-01-01T01:02:03.000Z' })
    expect(saved.text()).toContain('已保存 ')
    saved.unmount()

    for (const [origin, label] of [
      ['mcp', '已同步 MCP 变更 '],
      ['external_sqlite', '已同步外部变更 '],
      ['lan_api', '已同步局域网变更 '],
      ['import', '已同步导入变更 ']
    ] as const) {
      const synced = mountStatusBar({
        lastSavedAt: '2026-01-01T01:02:03.000Z',
        lastSyncedAt: '2026-01-01T02:03:04.000Z',
        lastSyncedOrigin: origin
      })
      expect(synced.text()).toContain(label)
      expect(synced.text()).not.toContain('已保存 ')
      synced.unmount()
    }

    const idle = mountStatusBar()
    expect(idle.text()).toContain('SQLite WAL')
    idle.unmount()
  })
})
