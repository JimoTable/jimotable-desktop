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

import { afterEach, beforeEach } from 'vitest'
import type {
  BaseRecordSearchMatch,
  BaseRecordSearchOptions,
  BaseRecordSearchResponse
} from '@shared/catalog/catalog-types'

type PaletteProps = {
  visible: boolean
  bases: typeof bases
  tables: typeof tables
  views: never[]
  activeBaseId?: string | null
  activeTableId?: string | null
  searchRecords?: (
    baseId: string,
    keyword: string,
    options?: BaseRecordSearchOptions
  ) => Promise<BaseRecordSearchResponse>
}

function searchMatch(overrides: Partial<BaseRecordSearchMatch> = {}): BaseRecordSearchMatch {
  return {
    baseId: 'base_1',
    tableId: 'tbl_1',
    tableName: '任务',
    recordId: 'rec_1',
    recordLabel: '任务 Alpha',
    matchedFieldId: 'fld_1',
    matchedFieldName: '标题',
    matchedFieldType: 'short_text',
    snippet: '包含 Alpha 的摘要',
    matchCount: 2,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function searchResponse(
  items: BaseRecordSearchMatch[],
  overrides: Partial<BaseRecordSearchResponse> = {}
): BaseRecordSearchResponse {
  return {
    keyword: 'alpha',
    items,
    truncated: false,
    searchedTableCount: 1,
    totalTableCount: 1,
    ...overrides
  }
}

async function settle(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve()
  }
  await nextTick()
}

function setQueryValue(value: string): void {
  const input = findInput()
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function pressKey(key: string): void {
  findInput().dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  )
}

describe('CommandPaletteModal cross-table record search', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  function mountSearchPalette(
    searchRecords: PaletteProps['searchRecords'],
    overrides: Partial<PaletteProps> = {}
  ) {
    const execute = vi.fn()
    const close = vi.fn()
    const props: PaletteProps = {
      visible: true,
      bases,
      tables,
      views: [],
      activeBaseId: 'base_1',
      activeTableId: 'tbl_1',
      searchRecords,
      ...overrides
    }
    const wrapper = mount(CommandPaletteModal, {
      attachTo: document.body,
      props,
      attrs: { onExecute: execute, 'onUpdate:visible': close }
    })
    return { wrapper, execute, close }
  }

  it('debounces record search, shows loading, renders highlighted matches, and shows the placeholder', async () => {
    const searchRecords = vi.fn().mockResolvedValue(searchResponse([searchMatch()]))
    const { wrapper } = mountSearchPalette(searchRecords)
    await nextTick()
    expect(findInput().placeholder).toBe('搜索记录、数据表、视图或命令…')

    setQueryValue('alpha')
    await nextTick()
    expect(searchRecords).not.toHaveBeenCalled()
    expect(document.querySelector('.palette-search-status')?.textContent).toContain(
      '正在搜索记录…'
    )

    await vi.advanceTimersByTimeAsync(199)
    expect(searchRecords).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(searchRecords).toHaveBeenCalledTimes(1)
    expect(searchRecords).toHaveBeenCalledWith('base_1', 'alpha', {
      limit: 20,
      limitPerTable: 5,
      preferredTableId: 'tbl_1'
    })

    await settle()
    const rows = document.querySelectorAll('.palette-record-item')
    expect(rows).toHaveLength(1)
    const row = rows[0] as HTMLElement
    expect(row.textContent).toContain('任务 Alpha')
    expect(row.textContent).toContain('任务')
    expect(row.textContent).toContain('标题')
    expect(row.textContent).toContain('包含 Alpha 的摘要')
    expect(row.textContent).toContain('+1 字段')
    expect(row.querySelectorAll('mark').length).toBeGreaterThanOrEqual(2)
    wrapper.unmount()
  })

  it('skips searching while an IME composition is active and triggers on compositionend', async () => {
    const searchRecords = vi.fn().mockResolvedValue(searchResponse([searchMatch()]))
    const { wrapper } = mountSearchPalette(searchRecords)
    await nextTick()
    const input = findInput()
    input.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    setQueryValue('中文')
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(searchRecords).not.toHaveBeenCalled()

    input.dispatchEvent(new Event('compositionend', { bubbles: true }))
    await nextTick()
    await vi.advanceTimersByTimeAsync(200)
    expect(searchRecords).toHaveBeenCalledTimes(1)
    expect(searchRecords).toHaveBeenCalledWith('base_1', '中文', {
      limit: 20,
      limitPerTable: 5,
      preferredTableId: 'tbl_1'
    })
    await settle()
    expect(document.querySelectorAll('.palette-record-item')).toHaveLength(1)
    wrapper.unmount()
  })

  it('discards stale responses so older queries never overwrite newer state', async () => {
    let resolveAlpha: (value: BaseRecordSearchResponse) => void = () => {}
    let resolveBeta: (value: BaseRecordSearchResponse) => void = () => {}
    const searchRecords = vi.fn((_baseId: string, keyword: string) => {
      if (keyword === 'alpha') {
        return new Promise<BaseRecordSearchResponse>((resolve) => {
          resolveAlpha = resolve
        })
      }
      return new Promise<BaseRecordSearchResponse>((resolve) => {
        resolveBeta = resolve
      })
    })
    const { wrapper } = mountSearchPalette(searchRecords)
    await nextTick()
    setQueryValue('alpha')
    await vi.advanceTimersByTimeAsync(200)
    expect(searchRecords).toHaveBeenCalledTimes(1)

    setQueryValue('beta')
    await vi.advanceTimersByTimeAsync(200)
    expect(searchRecords).toHaveBeenCalledTimes(2)
    resolveBeta(searchResponse([searchMatch({ recordId: 'rec_beta', recordLabel: 'Beta row' })]))
    await settle()
    expect(document.querySelector('.palette-record-item')?.textContent).toContain('Beta row')

    resolveAlpha(searchResponse([searchMatch({ recordId: 'rec_alpha', recordLabel: 'Alpha row' })]))
    await settle()
    expect(document.querySelector('.palette-record-item')?.textContent).toContain('Beta row')
    expect(document.querySelector('.palette-record-item')?.textContent).not.toContain('Alpha row')
    wrapper.unmount()
  })

  it('cancels pending work on close and clears the session cache when the base changes', async () => {
    let resolvePending: (value: BaseRecordSearchResponse) => void = () => {}
    const searchRecords = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<BaseRecordSearchResponse>((resolve) => {
            resolvePending = resolve
          })
      )
      .mockResolvedValue(searchResponse([searchMatch({ recordLabel: 'Second base row' })]))
    const { wrapper } = mountSearchPalette(searchRecords)
    await nextTick()
    setQueryValue('alpha')
    await vi.advanceTimersByTimeAsync(200)
    expect(searchRecords).toHaveBeenCalledTimes(1)

    pressKey('Escape')
    await nextTick()
    resolvePending(searchResponse([searchMatch({ recordLabel: 'Closed row' })]))
    await settle()
    expect(document.querySelectorAll('.palette-record-item')).toHaveLength(0)

    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true, activeBaseId: 'base_2' })
    await nextTick()
    setQueryValue('alpha')
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(searchRecords).toHaveBeenCalledTimes(2)
    expect(searchRecords).toHaveBeenLastCalledWith('base_2', 'alpha', {
      limit: 20,
      limitPerTable: 5,
      preferredTableId: 'tbl_1'
    })
    expect(document.querySelector('.palette-record-item')?.textContent).toContain('Second base row')

    // Switching bases cleared the previous cache, so returning to base_1 searches again.
    await wrapper.setProps({ activeBaseId: 'base_1' })
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(searchRecords).toHaveBeenCalledTimes(3)
    wrapper.unmount()
  })

  it('serves repeat queries from the per-open session cache and bounds it to 20 entries', async () => {
    const searchRecords = vi
      .fn()
      .mockImplementation(async (_baseId: string, keyword: string) =>
        searchResponse([searchMatch({ recordLabel: `Row ${keyword}` })], { keyword })
      )
    const { wrapper } = mountSearchPalette(searchRecords)
    await nextTick()
    setQueryValue('alpha')
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(searchRecords).toHaveBeenCalledTimes(1)

    // Drop below the 2-char minimum and return to the same keyword: cache hit, no new request.
    setQueryValue('a')
    await nextTick()
    setQueryValue('alpha')
    await nextTick()
    expect(searchRecords).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.palette-record-item')?.textContent).toContain('Row alpha')

    // Fill 21 distinct keywords so the oldest (alpha) entry is evicted.
    for (let index = 0; index < 21; index += 1) {
      setQueryValue(`kw${index}`)
      await vi.advanceTimersByTimeAsync(200)
      await settle()
    }
    expect(searchRecords).toHaveBeenCalledTimes(22)
    setQueryValue('alpha')
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(searchRecords).toHaveBeenCalledTimes(23)
    wrapper.unmount()
  })

  it('navigates across local commands and matched records with unified keyboard controls', async () => {
    const scrollSpy = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollSpy
    })
    const searchRecords = vi
      .fn()
      .mockResolvedValue(searchResponse([searchMatch({ recordId: 'rec_9', recordLabel: '任务 Alpha' })]))
    const { wrapper, execute, close } = mountSearchPalette(searchRecords)
    await nextTick()
    setQueryValue('任务')
    await vi.advanceTimersByTimeAsync(200)
    await settle()

    const localCount = document.querySelectorAll('.palette-item').length
    expect(localCount).toBeGreaterThan(0)
    expect(document.querySelectorAll('.palette-record-item')).toHaveLength(1)

    for (let index = 0; index < localCount; index += 1) {
      pressKey('ArrowDown')
      await nextTick()
    }
    const selectedRecord = document.querySelector<HTMLElement>(
      '.palette-record-item[data-selected="true"]'
    )
    expect(selectedRecord).not.toBeNull()
    expect(selectedRecord?.dataset.rowIndex).toBe(String(localCount))
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' })

    pressKey('ArrowUp')
    await nextTick()
    expect(document.querySelector('.palette-item[data-selected="true"]')).not.toBeNull()
    pressKey('ArrowDown')
    await nextTick()
    pressKey('Enter')
    await nextTick()
    expect(execute).toHaveBeenCalledWith({
      kind: 'open-record',
      tableId: 'tbl_1',
      recordId: 'rec_9'
    })
    expect(close).toHaveBeenCalledWith(false)
    wrapper.unmount()
  })

  it('shows the 1-char hint, truncation hint, and non-intrusive error while local commands stay usable', async () => {
    const searchRecords = vi.fn().mockResolvedValue(
      searchResponse([searchMatch()], {
        truncated: true,
        truncatedReason: 'limit'
      })
    )
    const { wrapper, execute } = mountSearchPalette(searchRecords)
    await nextTick()
    setQueryValue('a')
    await nextTick()
    expect(document.querySelector('.palette-search-hint')?.textContent).toContain(
      '输入至少 2 个字符搜索记录'
    )
    await vi.advanceTimersByTimeAsync(500)
    expect(searchRecords).not.toHaveBeenCalled()

    setQueryValue('alpha')
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(document.querySelector('.palette-search-truncated')?.textContent).toContain(
      '仅显示部分匹配，输入更具体关键词可缩小范围'
    )

    searchRecords.mockRejectedValueOnce(new Error('后端搜索暂不可用'))
    setQueryValue('设置')
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    const errorBox = document.querySelector('.palette-search-error')
    expect(errorBox?.textContent).toContain('搜索记录失败')
    expect(errorBox?.textContent).toContain('后端搜索暂不可用')
    const localItems = document.querySelectorAll('.palette-item')
    expect(localItems.length).toBeGreaterThan(0)
    pressKey('Enter')
    await nextTick()
    expect(execute).toHaveBeenCalledWith({ kind: 'open-settings' })
    wrapper.unmount()
  })

  it('ignores palette hotkeys during IME composition and keyCode 229 events', async () => {
    const searchRecords = vi.fn().mockResolvedValue(searchResponse([]))
    const { wrapper, execute, close } = mountSearchPalette(searchRecords)
    await nextTick()
    const input = findInput()
    const initialSelected = document
      .querySelector<HTMLElement>('.palette-item[data-selected="true"]')
      ?.getAttribute('data-command-id')
    expect(initialSelected).not.toBeNull()

    input.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    await nextTick()
    for (const key of ['Enter', 'ArrowDown', 'ArrowUp', 'Escape']) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    }
    await nextTick()
    expect(execute).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    expect(
      document
        .querySelector<HTMLElement>('.palette-item[data-selected="true"]')
        ?.getAttribute('data-command-id')
    ).toBe(initialSelected)

    input.dispatchEvent(new Event('compositionend', { bubbles: true }))
    await nextTick()

    const keyCode229 = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true
    })
    Object.defineProperty(keyCode229, 'keyCode', { value: 229 })
    input.dispatchEvent(keyCode229)
    const flaggedComposing = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true
    })
    Object.defineProperty(flaggedComposing, 'isComposing', { value: true })
    input.dispatchEvent(flaggedComposing)
    await nextTick()
    expect(execute).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    await nextTick()
    expect(execute).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledWith(false)
    wrapper.unmount()
  })

  it('keys the record-search cache with ASCII case folding only', async () => {
    const searchRecords = vi
      .fn()
      .mockImplementation(async (_baseId: string, keyword: string) =>
        searchResponse(
          [searchMatch({ recordLabel: `Row ${keyword}`, snippet: keyword })],
          { keyword }
        )
      )
    const { wrapper } = mountSearchPalette(searchRecords)
    await nextTick()
    setQueryValue('Äpf')
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(searchRecords).toHaveBeenCalledTimes(1)
    expect(searchRecords).toHaveBeenLastCalledWith('base_1', 'Äpf', {
      limit: 20,
      limitPerTable: 5,
      preferredTableId: 'tbl_1'
    })
    expect(document.querySelector('.palette-record-item')?.textContent).toContain('Row Äpf')

    setQueryValue('äpf')
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(searchRecords).toHaveBeenCalledTimes(2)
    expect(searchRecords).toHaveBeenLastCalledWith('base_1', 'äpf', {
      limit: 20,
      limitPerTable: 5,
      preferredTableId: 'tbl_1'
    })
    expect(document.querySelector('.palette-record-item')?.textContent).toContain('Row äpf')

    setQueryValue('Äpf')
    await nextTick()
    expect(searchRecords).toHaveBeenCalledTimes(2)
    expect(document.querySelector('.palette-record-item')?.textContent).toContain('Row Äpf')
    wrapper.unmount()
  })

  it('renders highlighted snippets as safe plain text with <mark>, never raw HTML', async () => {
    const payload = '<img src=x onerror=alert(1)> alpha'
    const searchRecords = vi.fn().mockResolvedValue(
      searchResponse([
        searchMatch({
          recordLabel: payload,
          snippet: `<script>alert('xss')</script> ${payload}`
        })
      ])
    )
    const { wrapper } = mountSearchPalette(searchRecords)
    await nextTick()
    setQueryValue('alpha')
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    const row = document.querySelector<HTMLElement>('.palette-record-item')
    expect(row).not.toBeNull()
    expect(row?.querySelector('img')).toBeNull()
    expect(row?.querySelector('script')).toBeNull()
    expect(row?.innerHTML).not.toContain('<img')
    expect(row?.innerHTML).not.toContain('<script')
    expect(row?.textContent).toContain(payload)
    expect(row?.querySelectorAll('mark').length).toBeGreaterThanOrEqual(2)
    wrapper.unmount()
  })
})
