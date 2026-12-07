// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  LEFT_SIDEBAR_DEFAULT_WIDTH,
  RIGHT_INSPECTOR_DEFAULT_WIDTH,
  useLayoutStore
} from './layout-store'

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
})

describe('layout store', () => {
  it('uses the default widths when nothing has been persisted', () => {
    const layout = useLayoutStore()
    expect(layout.leftWidth).toBe(LEFT_SIDEBAR_DEFAULT_WIDTH)
    expect(layout.rightWidth).toBe(RIGHT_INSPECTOR_DEFAULT_WIDTH)
    expect(layout.leftVisible).toBe(true)
  })

  it('clamps and persists sidebar widths and resets defaults', () => {
    const layout = useLayoutStore()
    layout.setLeftWidth(500)
    expect(layout.leftWidth).toBe(420)
    expect(localStorage.getItem('jt-left-sidebar-width')).toBe('420')
    layout.setLeftWidth(150)
    expect(layout.leftWidth).toBe(200)
    layout.resetLeftWidth()
    expect(layout.leftWidth).toBe(LEFT_SIDEBAR_DEFAULT_WIDTH)

    layout.setRightWidth(900)
    expect(layout.rightWidth).toBe(560)
    expect(localStorage.getItem('jt-right-inspector-width')).toBe('560')
    layout.setRightWidth(100)
    expect(layout.rightWidth).toBe(280)
    layout.resetRightWidth()
    expect(layout.rightWidth).toBe(RIGHT_INSPECTOR_DEFAULT_WIDTH)
  })

  it('persists left visibility and keeps the central canvas protected', () => {
    const layout = useLayoutStore()
    layout.toggleLeftVisible()
    expect(layout.leftVisible).toBe(false)
    expect(localStorage.getItem('jt-left-sidebar-visible')).toBe('false')
    layout.showLeft()
    expect(layout.leftVisible).toBe(true)

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 900 })
    layout.setRightWidth(340)
    layout.setLeftWidth(420)
    expect(layout.leftWidth).toBe(420)
    expect(window.innerWidth - layout.leftWidth).toBeGreaterThanOrEqual(360)
  })

  it('reconciles restored widths, resize, visibility, and reset around 360px central', () => {
    localStorage.setItem('jt-left-sidebar-width', '420')
    localStorage.setItem('jt-right-inspector-width', '560')
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1100 })
    setActivePinia(createPinia())
    const layout = useLayoutStore()
    expect(window.innerWidth - layout.leftWidth - layout.rightWidth).toBeGreaterThanOrEqual(360)
    expect(layout.leftWidth + layout.rightWidth).toBeLessThanOrEqual(740)

    layout.setLeftWidth(420)
    layout.setRightWidth(560)
    expect(window.innerWidth - layout.leftWidth - layout.rightWidth).toBeGreaterThanOrEqual(360)

    layout.resetLeftWidth()
    layout.resetRightWidth()
    expect(window.innerWidth - layout.leftWidth - layout.rightWidth).toBeGreaterThanOrEqual(360)

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 960 })
    layout.handleViewportResize()
    expect(window.innerWidth - layout.leftWidth).toBeGreaterThanOrEqual(360)

    layout.setRightVisible(false)
    expect(layout.rightVisible).toBe(false)
    layout.setLeftWidth(420)
    expect(layout.leftWidth).toBe(420)
  })

  it('degrades to in-memory defaults when storage throws', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    setActivePinia(createPinia())
    expect(() => useLayoutStore()).not.toThrow()
    const layout = useLayoutStore()
    expect(layout.leftWidth).toBe(LEFT_SIDEBAR_DEFAULT_WIDTH)
    expect(layout.rightWidth).toBe(RIGHT_INSPECTOR_DEFAULT_WIDTH)
    getItem.mockRestore()

    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    expect(() => layout.setLeftWidth(300)).not.toThrow()
    expect(layout.leftWidth).toBe(300)
    setItem.mockRestore()
  })
})
