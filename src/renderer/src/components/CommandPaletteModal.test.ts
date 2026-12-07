// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import CommandPaletteModal from './CommandPaletteModal.vue'

const now = '2026-01-01T00:00:00.000Z'

const bases = [
  {
    baseId: 'base_1',
    displayName: '产品',
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now
  }
]
const tables = [
  {
    tableId: 'tbl_1',
    baseId: 'base_1',
    displayName: '任务',
    displayOrder: 0,
    schemaVersion: 1,
    deletedAt: null,
    createdAt: now,
    updatedAt: now
  }
]

function findInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('.palette-input')
  if (!input) {
    throw new Error('command palette input not found')
  }
  return input
}

async function typeQuery(query: string): Promise<void> {
  const input = findInput()
  input.value = query
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

describe('CommandPaletteModal', () => {
  it('filters commands and executes theme switching with Enter', async () => {
    const execute = vi.fn()
    const wrapper = mount(CommandPaletteModal, {
      attachTo: document.body,
      props: { visible: true, bases, tables, views: [] },
      attrs: { onExecute: execute }
    })
    await nextTick()
    await typeQuery('深色主题')
    expect(document.querySelectorAll('.palette-item')).toHaveLength(1)
    findInput().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    await nextTick()
    expect(execute).toHaveBeenCalledWith({ kind: 'theme', theme: 'dark' })
    wrapper.unmount()
    document.body.innerHTML = ''
  })

  it('exposes no three-tier density commands', async () => {
    const execute = vi.fn()
    const wrapper = mount(CommandPaletteModal, {
      attachTo: document.body,
      props: { visible: true, bases, tables, views: [] },
      attrs: { onExecute: execute }
    })
    await nextTick()
    expect(document.querySelectorAll('[data-command-id^="density"]')).toHaveLength(0)
    await typeQuery('紧凑')
    expect(document.querySelectorAll('.palette-item')).toHaveLength(0)
    await typeQuery('密度')
    expect(document.querySelectorAll('.palette-item')).toHaveLength(0)
    wrapper.unmount()
    document.body.innerHTML = ''
  })

  it('opens the settings page with and without a deep-linked section', async () => {
    const execute = vi.fn()
    const wrapper = mount(CommandPaletteModal, {
      attachTo: document.body,
      props: { visible: true, bases, tables, views: [] },
      attrs: { onExecute: execute }
    })
    await nextTick()
    await typeQuery('设置')
    findInput().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    await nextTick()
    expect(execute).toHaveBeenCalledWith({ kind: 'open-settings' })

    await typeQuery('MCP')
    findInput().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    await nextTick()
    expect(execute).toHaveBeenLastCalledWith({ kind: 'open-settings', section: 'mcp' })
    wrapper.unmount()
    document.body.innerHTML = ''
  })

  it('finds module navigation and closes on Escape', async () => {
    const execute = vi.fn()
    const close = vi.fn()
    const wrapper = mount(CommandPaletteModal, {
      attachTo: document.body,
      props: { visible: true, bases, tables, views: [] },
      attrs: { onExecute: execute, 'onUpdate:visible': close }
    })
    await nextTick()
    await typeQuery('回收站')
    const items = document.querySelectorAll('.palette-item')
    expect(items.length).toBeGreaterThan(0)
    findInput().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    )
    findInput().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    await nextTick()
    expect(execute).toHaveBeenCalledWith({ kind: 'module', module: 'trash' })

    wrapper.unmount()
    document.body.innerHTML = ''
  })
})
