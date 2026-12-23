// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import type { CatalogField, FieldDefinition, FieldType } from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'
import KanbanBoard from './KanbanBoard.vue'

const now = '2026-01-01T00:00:00.000Z'

function field(
  fieldId: string,
  displayName: string,
  fieldType: FieldType,
  definition?: FieldDefinition,
  ordinal = 0
): CatalogField {
  return {
    fieldId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName,
    fieldType,
    ordinal,
    unique: false,
    definition: definition ?? {
      type: 'short_text',
      config: {},
      nullable: true,
      defaultValue: null
    },
    createdAt: now,
    updatedAt: now
  }
}

const titleField = field('fld_title', '标题', 'short_text', undefined, 0)
const statusField = field(
  'fld_status',
  '状态',
  'single_select',
  {
    type: 'single_select',
    config: {
      options: [
        { key: 'todo', label: '待处理', color: 'blue' },
        { key: 'done', label: '已完成', color: 'green' }
      ]
    },
    nullable: true,
    defaultValue: null
  },
  1
)
const notesField = field('fld_notes', '备注', 'short_text', undefined, 2)
const priorityField = field(
  'fld_priority',
  '优先级',
  'single_select',
  {
    type: 'single_select',
    config: {
      options: [
        { key: 'high', label: '高', color: 'red' },
        { key: 'low', label: '低', color: 'gray' }
      ]
    },
    nullable: true,
    defaultValue: null
  },
  3
)
const relationField = field(
  'fld_relation',
  '关联',
  'relation',
  {
    type: 'relation',
    config: {
      cardinality: 'SINGLE',
      targetTableId: 'tbl_target',
      labelFieldId: 'fld_target_name',
      onDelete: 'SET_NULL'
    },
    nullable: true,
    defaultValue: null
  },
  4
)
const requiredField = field(
  'fld_required',
  '负责人',
  'short_text',
  { type: 'short_text', config: {}, nullable: false, defaultValue: null },
  5
)
const fields = [titleField, statusField, notesField, priorityField, relationField]

const records: DataRecord[] = [
  {
    id: 'rec_1',
    version: 1,
    fields: {
      fld_title: 'Alpha',
      fld_status: 'todo',
      fld_notes: 'first note',
      fld_priority: 'high',
      fld_relation: 'rec_target'
    },
    expandedRelations: {
      fld_relation: [{ recordId: 'rec_target', label: 'Target A', deleted: false }]
    },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  },
  {
    id: 'rec_2',
    version: 1,
    fields: { fld_title: 'Beta', fld_status: 'done' },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  },
  {
    id: 'rec_3',
    version: 1,
    fields: { fld_title: 'Orphan', fld_status: null },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }
]

const groupBuckets = [
  { groupValue: 'todo', count: 5 },
  { groupValue: 'done', count: 4 },
  { groupValue: null, count: 1 }
]

const mounted: VueWrapper[] = []

function mountBoard(overrides: Record<string, unknown> = {}) {
  const wrapper = mount(KanbanBoard, {
    attachTo: document.body,
    props: {
      fields,
      records,
      groupBuckets,
      totalCount: 12,
      offset: 0,
      limit: 100,
      groupFieldId: statusField.fieldId,
      cardFieldIds: [priorityField.fieldId, notesField.fieldId, relationField.fieldId],
      hideEmptyColumns: false,
      ...overrides
    }
  })
  mounted.push(wrapper)
  return wrapper
}

function columnByKey(wrapper: VueWrapper, key: string) {
  const column = wrapper
    .findAll('.kanban-column')
    .find((candidate) => candidate.attributes('data-column-key') === key)
  if (!column) {
    throw new Error(`column not found: ${key}`)
  }
  return column
}

afterEach(() => {
  for (const wrapper of mounted.splice(0)) {
    wrapper.unmount()
  }
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function bodyMenu(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.kanban-card-menu')
}

function bodyMenuItems(): HTMLElement[] {
  return Array.from(
    document.body.querySelectorAll<HTMLElement>('.kanban-card-menu .kanban-menu-item')
  )
}

async function clickDomainElement(element: HTMLElement): Promise<void> {
  element.dispatchEvent(
    new MouseEvent('click', { bubbles: true, cancelable: true })
  )
  await nextTick()
}

async function openCardMenu(
  wrapper: ReturnType<typeof mountBoard>,
  recordId: string
): Promise<HTMLElement> {
  const card = wrapper.find(`[data-record-id="${recordId}"]`)
  await card.find('.kanban-card-menu-button').trigger('click')
  await nextTick()
  const menu = bodyMenu()
  if (!menu) {
    throw new Error('kanban card menu missing')
  }
  return menu
}

describe('KanbanBoard rendering', () => {
  it('renders ordered lanes, cards, full-set counts, pagination banner and secondary fields', () => {
    const wrapper = mountBoard()
    const columns = wrapper.findAll('.kanban-column')
    expect(columns.map((column) => column.attributes('data-column-key'))).toEqual([
      '',
      'todo',
      'done'
    ])
    expect(columnByKey(wrapper, 'todo').find('.kanban-column-name').text()).toBe('待处理')
    expect(columnByKey(wrapper, 'todo').find('.kanban-column-count').text()).toBe('1/5')
    expect(columnByKey(wrapper, 'done').find('.kanban-column-count').text()).toBe('1/4')
    expect(columnByKey(wrapper, '').find('.kanban-column-count').text()).toBe('1')
    expect(columnByKey(wrapper, 'todo').find('.kanban-column-dot').attributes('data-color')).toBe(
      'blue'
    )

    const alphaCard = columnByKey(wrapper, 'todo').find('[data-record-id="rec_1"]')
    expect(alphaCard.find('.kanban-card-title').text()).toBe('Alpha')
    expect(alphaCard.find('[data-field-id="fld_notes"]').text()).toContain('first note')
    expect(
      alphaCard
        .find('[data-field-id="fld_priority"] .kanban-option-pill')
        .attributes('data-color')
    ).toBe('red')
    const relationChip = alphaCard.find('.kanban-relation-chip')
    expect(relationChip.text()).toContain('Target A')

    const banner = wrapper.find('.kanban-pagination-banner')
    expect(banner.exists()).toBe(true)
    expect(banner.text()).toContain('当前显示第 1–3 条，共 12 条')
  })

  it('hides empty lanes based on full-set totals when configured', () => {
    const wrapper = mountBoard({
      groupBuckets: [
        { groupValue: 'todo', count: 3 },
        { groupValue: 'done', count: 0 },
        { groupValue: null, count: 0 }
      ],
      hideEmptyColumns: true,
      records: [records[0]!],
      totalCount: 3
    })
    expect(wrapper.findAll('.kanban-column').map((column) => column.attributes('data-column-key'))).toEqual([
      'todo'
    ])
  })

  it('opens records, follows relation chips and forwards linked-record navigation', async () => {
    const wrapper = mountBoard()
    const alphaCard = columnByKey(wrapper, 'todo').find('[data-record-id="rec_1"]')
    await alphaCard.find('.kanban-relation-chip').trigger('click')
    expect(wrapper.emitted('open-linked-record')).toEqual([
      [
        {
          targetTableId: 'tbl_target',
          targetRecordId: 'rec_target',
          sourceRecord: records[0]
        }
      ]
    ])
    expect(wrapper.emitted('open-record')).toBeUndefined()

    await alphaCard.trigger('click')
    expect(wrapper.emitted('open-record')?.[0]?.[0]).toBe(records[0])
  })

  it('shows empty guidance without any single_select field and forwards add-select-field', async () => {
    const wrapper = mountBoard({
      fields: [titleField, notesField],
      records: [],
      groupBuckets: [],
      groupFieldId: null,
      totalCount: 0
    })
    expect(wrapper.findAll('.kanban-column')).toHaveLength(0)
    expect(wrapper.find('.kanban-empty-guidance').text()).toContain('单选字段')
    await wrapper.find('.kanban-empty-action').trigger('click')
    expect(wrapper.emitted('add-select-field')).toHaveLength(1)
  })

  it('guides the user to pick a group field when the configured field is gone', () => {
    const wrapper = mountBoard({ groupFieldId: 'fld_deleted' })
    expect(wrapper.find('.kanban-empty-guidance').text()).toContain('尚未选择分列字段')
  })

  it('does not intercept keyboard activation of nested card chips or menu buttons', async () => {
    const wrapper = mountBoard()
    const alphaCard = columnByKey(wrapper, 'todo').find('[data-record-id="rec_1"]')
    const chip = alphaCard.find('.kanban-relation-chip')
    const menuButton = alphaCard.find('.kanban-card-menu-button')

    for (const key of ['Enter', ' ']) {
      const chipKeyEvent = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true
      })
      chip.element.dispatchEvent(chipKeyEvent)
      const menuKeyEvent = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true
      })
      menuButton.element.dispatchEvent(menuKeyEvent)
      await nextTick()
      expect(chipKeyEvent.defaultPrevented).toBe(false)
      expect(menuKeyEvent.defaultPrevented).toBe(false)
    }
    expect(wrapper.emitted('open-record')).toBeUndefined()
    expect(wrapper.emitted('open-linked-record')).toBeUndefined()

    await chip.trigger('click')
    expect(wrapper.emitted('open-linked-record')).toHaveLength(1)
    expect(wrapper.emitted('open-record')).toBeUndefined()

    const cardKeyEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true
    })
    alphaCard.element.dispatchEvent(cardKeyEvent)
    await nextTick()
    expect(cardKeyEvent.defaultPrevented).toBe(true)
    expect(wrapper.emitted('open-record')?.[0]?.[0]).toBe(records[0])
  })
})

describe('KanbanBoard drag and card menu', () => {
  it('emits move-card on cross-lane drops and ignores same-lane drops', async () => {
    const wrapper = mountBoard()
    const alphaCard = columnByKey(wrapper, 'todo').find('[data-record-id="rec_1"]')
    const doneColumn = columnByKey(wrapper, 'done')
    await alphaCard.trigger('dragstart')
    await doneColumn.trigger('dragover')
    expect(doneColumn.classes()).toContain('drop-target')
    await doneColumn.trigger('drop')
    expect(wrapper.emitted('move-card')).toEqual([
      [{ recordId: 'rec_1', fieldId: 'fld_status', nextOptionKey: 'done' }]
    ])
    expect(doneColumn.classes()).not.toContain('drop-target')

    const todoColumn = columnByKey(wrapper, 'todo')
    await alphaCard.trigger('dragstart')
    await todoColumn.trigger('dragover')
    expect(todoColumn.classes()).not.toContain('drop-target')
    await todoColumn.trigger('drop')
    expect(wrapper.emitted('move-card')).toHaveLength(1)
  })

  it('allows dropping into 未分类 for nullable fields and clears the value', async () => {
    const wrapper = mountBoard()
    const alphaCard = columnByKey(wrapper, 'todo').find('[data-record-id="rec_1"]')
    const uncategorized = columnByKey(wrapper, '')
    await alphaCard.trigger('dragstart')
    await uncategorized.trigger('dragover')
    await uncategorized.trigger('drop')
    expect(wrapper.emitted('move-card')).toEqual([
      [{ recordId: 'rec_1', fieldId: 'fld_status', nextOptionKey: null }]
    ])
  })

  it('blocks dropping into 未分类 and hides it from move targets for non-nullable fields', async () => {
    const nonNullableStatus: CatalogField = {
      ...statusField,
      definition: {
        type: 'single_select',
        config: {
          options: [
            { key: 'todo', label: '待处理', color: 'blue' },
            { key: 'done', label: '已完成', color: 'green' }
          ]
        },
        nullable: false,
        defaultValue: 'todo'
      }
    }
    const wrapper = mountBoard({
      fields: [titleField, nonNullableStatus, notesField, relationField],
      groupFieldId: nonNullableStatus.fieldId
    })
    const alphaCard = columnByKey(wrapper, 'todo').find('[data-record-id="rec_1"]')
    const uncategorized = columnByKey(wrapper, '')
    expect(uncategorized.classes()).toContain('read-only-lane')
    await alphaCard.trigger('dragstart')
    await uncategorized.trigger('dragover')
    expect(uncategorized.classes()).not.toContain('drop-target')
    await uncategorized.trigger('drop')
    expect(wrapper.emitted('move-card')).toBeUndefined()

    await openCardMenu(wrapper, 'rec_1')
    const targetKeys = bodyMenuItems()
      .map((item) => item.getAttribute('data-target-key'))
      .filter((key): key is string => typeof key === 'string')
    expect(targetKeys).toEqual(['done'])
  })

  it('offers accessible move-to-lane, open, duplicate and delete menu actions', async () => {
    const wrapper = mountBoard()
    const alphaCard = columnByKey(wrapper, 'todo').find('[data-record-id="rec_1"]')
    const menuButton = alphaCard.find('.kanban-card-menu-button')
    expect(menuButton.attributes('aria-expanded')).toBe('false')
    await openCardMenu(wrapper, 'rec_1')
    expect(menuButton.attributes('aria-expanded')).toBe('true')
    const menuItems = bodyMenuItems()
    const labels = menuItems.map((item) => item.textContent?.trim() ?? '')
    expect(labels).toContain('未分类')
    expect(labels).toContain('已完成')
    expect(labels).not.toContain('待处理')
    expect(labels).toEqual(
      expect.arrayContaining(['打开详情', '复制记录', '移入回收站'])
    )
    const moveToDone = menuItems.find((item) => item.textContent?.trim() === '已完成')!
    await clickDomainElement(moveToDone)
    expect(wrapper.emitted('move-card')).toEqual([
      [{ recordId: 'rec_1', fieldId: 'fld_status', nextOptionKey: 'done' }]
    ])
    expect(bodyMenu()).toBeNull()

    await openCardMenu(wrapper, 'rec_1')
    const openItem = bodyMenuItems().find((item) => item.textContent?.trim() === '打开详情')!
    await clickDomainElement(openItem)
    expect(wrapper.emitted('open-record')?.[0]?.[0]).toBe(records[0])

    await openCardMenu(wrapper, 'rec_1')
    const duplicateItem = bodyMenuItems().find((item) => item.textContent?.trim() === '复制记录')!
    await clickDomainElement(duplicateItem)
    expect(wrapper.emitted('duplicate-record')?.[0]?.[0]).toBe(records[0])

    await openCardMenu(wrapper, 'rec_1')
    const deleteItem = bodyMenuItems().find((item) => item.textContent?.trim() === '移入回收站')!
    await clickDomainElement(deleteItem)
    expect(wrapper.emitted('delete-record')?.[0]?.[0]).toBe(records[0])
  })
})

function rect(
  top: number,
  left: number,
  width: number,
  height: number
): DOMRect {
  const right = left + width
  const bottom = top + height
  return {
    x: left,
    y: top,
    top,
    left,
    right,
    bottom,
    width,
    height,
    toJSON: () => ({})
  } as DOMRect
}

describe('KanbanBoard teleported card menu', () => {
  it('teleports the menu to body and flips/clamps within the viewport', async () => {
    let triggerRect = rect(700, 280, 20, 20)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        if (this.classList.contains('kanban-card-menu-button')) {
          return triggerRect
        }
        if (this.classList.contains('kanban-card-menu')) {
          return rect(0, 0, 176, 200)
        }
        return rect(0, 0, 0, 0)
      }
    )
    const wrapper = mountBoard()
    const menu = await openCardMenu(wrapper, 'rec_1')
    expect(menu.parentElement).toBe(document.body)
    expect(menu.closest('.kanban-column-cards')).toBeNull()
    // Bottom flip: 700 trigger top - 4 gap - 200 menu height = 496.
    expect(menu.style.top).toBe('496px')
    // Right-aligned: trigger right 300 - 176 menu width = 124.
    expect(menu.style.left).toBe('124px')

    await clickDomainElement(document.body)
    expect(bodyMenu()).toBeNull()
    triggerRect = rect(100, 1000, 20, 20)
    const clampedMenu = await openCardMenu(wrapper, 'rec_1')
    const expectedLeft = window.innerWidth - 176 - 8
    expect(clampedMenu.style.left).toBe(`${expectedLeft}px`)
    expect(clampedMenu.style.top).toBe('124px')
  })

  it('closes on lane scroll, resize, outside click and context changes', async () => {
    const wrapper = mountBoard()
    await openCardMenu(wrapper, 'rec_1')
    const cards = columnByKey(wrapper, 'todo').find('.kanban-column-cards').element
    cards.dispatchEvent(new Event('scroll', { bubbles: false }))
    await nextTick()
    expect(bodyMenu()).toBeNull()

    await openCardMenu(wrapper, 'rec_1')
    window.dispatchEvent(new Event('resize'))
    await nextTick()
    expect(bodyMenu()).toBeNull()

    await openCardMenu(wrapper, 'rec_1')
    document.body.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true })
    )
    await nextTick()
    expect(bodyMenu()).toBeNull()

    await openCardMenu(wrapper, 'rec_1')
    const menuItem = bodyMenuItems()[0]!
    menuItem.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await nextTick()
    expect(bodyMenu()).not.toBeNull()
    menuItem.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await nextTick()
    expect(bodyMenu()).toBeNull()

    await openCardMenu(wrapper, 'rec_1')
    await wrapper.setProps({ contextKey: 'ctx-menu-change' })
    await nextTick()
    expect(bodyMenu()).toBeNull()
  })

  it('closes on Escape and restores focus to the trigger button', async () => {
    const wrapper = mountBoard()
    await openCardMenu(wrapper, 'rec_1')
    const trigger = wrapper.find(
      '[data-record-id="rec_1"] .kanban-card-menu-button'
    )
    const triggerElement = trigger.element as HTMLElement
    const firstItem = bodyMenuItems()[0]!
    firstItem.focus()
    expect(document.activeElement).toBe(firstItem)
    const menuEscape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    })
    firstItem.dispatchEvent(menuEscape)
    await nextTick()
    expect(bodyMenu()).toBeNull()
    expect(document.activeElement).toBe(triggerElement)
    expect(menuEscape.defaultPrevented).toBe(true)

    await openCardMenu(wrapper, 'rec_1')
    triggerElement.focus()
    const triggerEscape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    })
    triggerElement.dispatchEvent(triggerEscape)
    await nextTick()
    expect(bodyMenu()).toBeNull()
    expect(document.activeElement).toBe(triggerElement)
    expect(triggerEscape.defaultPrevented).toBe(true)
  })

  it('caps tall menus to the viewport and ignores scroll events inside the menu', async () => {
    const originalInnerHeight = window.innerHeight
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 320
    })
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains('kanban-card-menu-button')) {
          return rect(100, 280, 20, 20)
        }
        if (this.classList.contains('kanban-card-menu')) {
          return rect(0, 0, 176, 900)
        }
        return rect(0, 0, 0, 0)
      })
    try {
      const wrapper = mountBoard()
      const menu = await openCardMenu(wrapper, 'rec_1')
      expect(menu.style.maxHeight).toBe('304px')
      expect(menu.style.overflowY).toBe('auto')
      expect(menu.style.top).toBe('8px')

      menu.dispatchEvent(new Event('scroll', { bubbles: false }))
      await nextTick()
      expect(bodyMenu()).not.toBeNull()
      const child = bodyMenuItems()[0]!
      child.dispatchEvent(new Event('scroll'))
      await nextTick()
      expect(bodyMenu()).not.toBeNull()

      const cards = columnByKey(wrapper, 'todo').find('.kanban-column-cards').element
      cards.dispatchEvent(new Event('scroll', { bubbles: false }))
      await nextTick()
      expect(bodyMenu()).toBeNull()
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalInnerHeight
      })
    }
  })

  it('focuses the first menu item and supports arrow, Home/End, Escape and Tab navigation', async () => {
    const wrapper = mountBoard()
    const trigger = wrapper.find(
      '[data-record-id="rec_1"] .kanban-card-menu-button'
    )
    const triggerElement = trigger.element as HTMLElement
    await openCardMenu(wrapper, 'rec_1')
    const items = bodyMenuItems()
    expect(items.length).toBeGreaterThan(1)
    expect(document.activeElement).toBe(items[0])
    expect(trigger.attributes('aria-expanded')).toBe('true')

    items[0]!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true
      })
    )
    expect(document.activeElement).toBe(items[1])
    items[1]!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        bubbles: true,
        cancelable: true
      })
    )
    expect(document.activeElement).toBe(items[0])
    items[0]!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        bubbles: true,
        cancelable: true
      })
    )
    expect(document.activeElement).toBe(items[items.length - 1])
    items[items.length - 1]!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Home',
        bubbles: true,
        cancelable: true
      })
    )
    expect(document.activeElement).toBe(items[0])
    items[0]!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'End',
        bubbles: true,
        cancelable: true
      })
    )
    expect(document.activeElement).toBe(items[items.length - 1])

    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    })
    items[items.length - 1]!.dispatchEvent(escape)
    await nextTick()
    expect(bodyMenu()).toBeNull()
    expect(document.activeElement).toBe(triggerElement)
    expect(escape.defaultPrevented).toBe(true)

    await openCardMenu(wrapper, 'rec_1')
    const reopenedItems = bodyMenuItems()
    expect(document.activeElement).toBe(reopenedItems[0])
    const tab = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true
    })
    reopenedItems[0]!.dispatchEvent(tab)
    await nextTick()
    expect(bodyMenu()).toBeNull()
    expect(document.activeElement).toBe(triggerElement)
    expect(tab.defaultPrevented).toBe(true)
  })

  it('removes menu window listeners when the component unmounts', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const wrapper = mountBoard()
    await openCardMenu(wrapper, 'rec_1')
    expect(addSpy).toHaveBeenCalledWith('scroll', expect.any(Function), true)
    expect(addSpy).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(addSpy).toHaveBeenCalledWith('pointerdown', expect.any(Function), true)
    expect(addSpy).toHaveBeenCalledWith('click', expect.any(Function), true)
    expect(addSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
    wrapper.unmount()
    expect(removeSpy).toHaveBeenCalledWith('scroll', expect.any(Function), true)
    expect(removeSpy).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(removeSpy).toHaveBeenCalledWith('pointerdown', expect.any(Function), true)
    expect(removeSpy).toHaveBeenCalledWith('click', expect.any(Function), true)
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
  })
})

describe('KanbanBoard inline quick create', () => {
  it('quick-creates with title and column value, guards IME and retains the draft on failure', async () => {
    const wrapper = mountBoard()
    const todoColumn = columnByKey(wrapper, 'todo')
    await todoColumn.find('.kanban-add-card').trigger('click')
    const input = todoColumn.find('.kanban-quick-input')
    expect(input.exists()).toBe(true)
    await input.setValue('New card')

    const compositionEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: true,
      bubbles: true,
      cancelable: true
    })
    input.element.dispatchEvent(compositionEnter)
    const keyCodeEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true
    })
    Object.defineProperty(keyCodeEnter, 'keyCode', { value: 229 })
    input.element.dispatchEvent(keyCodeEnter)
    await nextTick()
    expect(wrapper.emitted('quick-create-card')).toBeUndefined()

    await input.trigger('keydown', { key: 'Enter' })
    const firstPayload = wrapper.emitted('quick-create-card')?.[0]?.[0] as {
      fields: Record<string, unknown>
      done: (ok: boolean) => void
    }
    expect(firstPayload.fields).toEqual({
      fld_title: 'New card',
      fld_status: 'todo'
    })
    firstPayload.done(false)
    await nextTick()
    expect(todoColumn.find('.kanban-quick-input').element).toBe(input.element)
    expect((todoColumn.find('.kanban-quick-input').element as HTMLInputElement).value).toBe(
      'New card'
    )
    expect(todoColumn.find('.kanban-quick-error').text()).toContain('创建失败')

    await todoColumn.find('.kanban-quick-submit').trigger('click')
    const secondPayload = wrapper.emitted('quick-create-card')?.[1]?.[0] as {
      fields: Record<string, unknown>
      done: (ok: boolean) => void
    }
    secondPayload.done(true)
    await nextTick()
    expect(todoColumn.find('.kanban-quick-input').exists()).toBe(false)
  })

  it('cancels quick create on Escape without emitting, and clears 未分类 with null group value', async () => {
    const wrapper = mountBoard()
    const todoColumn = columnByKey(wrapper, 'todo')
    await todoColumn.find('.kanban-add-card').trigger('click')
    const input = todoColumn.find('.kanban-quick-input')
    await input.setValue('Draft')
    await input.trigger('keydown', { key: 'Escape' })
    expect(todoColumn.find('.kanban-quick-input').exists()).toBe(false)
    expect(wrapper.emitted('quick-create-card')).toBeUndefined()

    const uncategorized = columnByKey(wrapper, '')
    await uncategorized.find('.kanban-add-card').trigger('click')
    const uncatInput = uncategorized.find('.kanban-quick-input')
    await uncatInput.setValue('Uncategorized card')
    await uncatInput.trigger('keydown', { key: 'Enter' })
    const payload = wrapper.emitted('quick-create-card')?.[0]?.[0] as {
      fields: Record<string, unknown>
      done: (ok: boolean) => void
    }
    expect(payload.fields).toEqual({
      fld_title: 'Uncategorized card',
      fld_status: null
    })
    payload.done(true)
  })

  it('opens the drawer flow when another required field blocks inline quick create', async () => {
    const wrapper = mountBoard({
      fields: [titleField, statusField, notesField, relationField, requiredField]
    })
    const todoColumn = columnByKey(wrapper, 'todo')
    await todoColumn.find('.kanban-add-card').trigger('click')
    expect(todoColumn.find('.kanban-quick-input').exists()).toBe(false)
    expect(wrapper.emitted('add-record-in-column')).toEqual([['todo']])

    const uncategorized = columnByKey(wrapper, '')
    await uncategorized.find('.kanban-add-card').trigger('click')
    expect(wrapper.emitted('add-record-in-column')).toEqual([['todo'], [null]])
  })

  it('ignores cancel and Escape while submitting and stale callbacks cannot touch a newer draft', async () => {
    const wrapper = mountBoard()
    const todoColumn = columnByKey(wrapper, 'todo')
    await todoColumn.find('.kanban-add-card').trigger('click')
    const input = todoColumn.find('.kanban-quick-input')
    await input.setValue('In flight')
    await input.trigger('keydown', { key: 'Enter' })
    const firstPayload = wrapper.emitted('quick-create-card')?.[0]?.[0] as {
      fields: Record<string, unknown>
      done: (ok: boolean) => void
    }
    expect(todoColumn.find('.kanban-quick-cancel').attributes('disabled')).toBeDefined()

    await todoColumn.find('.kanban-quick-cancel').trigger('click')
    await input.trigger('keydown', { key: 'Escape' })
    await nextTick()
    expect(todoColumn.find('.kanban-quick-input').exists()).toBe(true)
    expect((todoColumn.find('.kanban-quick-input').element as HTMLInputElement).value).toBe(
      'In flight'
    )
    expect(wrapper.emitted('quick-create-card')).toHaveLength(1)

    const doneColumn = columnByKey(wrapper, 'done')
    await doneColumn.find('.kanban-add-card').trigger('click')
    expect(doneColumn.find('.kanban-quick-input').exists()).toBe(false)

    firstPayload.done(false)
    await nextTick()
    expect(todoColumn.find('.kanban-quick-error').text()).toContain('创建失败')
    expect((todoColumn.find('.kanban-quick-input').element as HTMLInputElement).value).toBe(
      'In flight'
    )

    await todoColumn.find('.kanban-quick-cancel').trigger('click')
    await nextTick()
    expect(todoColumn.find('.kanban-quick-input').exists()).toBe(false)
    await doneColumn.find('.kanban-add-card').trigger('click')
    const newerInput = doneColumn.find('.kanban-quick-input')
    await newerInput.setValue('Newer draft')
    firstPayload.done(true)
    firstPayload.done(false)
    await nextTick()
    expect(doneColumn.find('.kanban-quick-input').exists()).toBe(true)
    expect((doneColumn.find('.kanban-quick-input').element as HTMLInputElement).value).toBe(
      'Newer draft'
    )
    expect(doneColumn.find('.kanban-quick-error').exists()).toBe(false)

    await newerInput.trigger('keydown', { key: 'Enter' })
    const secondPayload = wrapper.emitted('quick-create-card')?.[1]?.[0] as {
      fields: Record<string, unknown>
      done: (ok: boolean) => void
    }
    expect(secondPayload.fields).toEqual({ fld_title: 'Newer draft', fld_status: 'done' })
    secondPayload.done(true)
    await nextTick()
    expect(doneColumn.find('.kanban-quick-input').exists()).toBe(false)
  })

  it('opens the typed drawer instead of inline quick create when only non-text title fields exist', async () => {
    const integerField = field(
      'fld_count',
      '数量',
      'integer',
      { type: 'integer', config: {}, nullable: true, defaultValue: null },
      2
    )
    const booleanField = field(
      'fld_flag',
      '完成',
      'boolean',
      { type: 'boolean', config: {}, nullable: true, defaultValue: null },
      3
    )
    const wrapper = mountBoard({
      fields: [statusField, integerField, booleanField],
      cardFieldIds: []
    })
    const todoColumn = columnByKey(wrapper, 'todo')
    await todoColumn.find('.kanban-add-card').trigger('click')
    expect(todoColumn.find('.kanban-quick-input').exists()).toBe(false)
    expect(wrapper.emitted('add-record-in-column')).toEqual([['todo']])
  })

  it('isolates quick-create drafts and stale callbacks when grouping context changes', async () => {
    const groupA = field(
      'fld_group_a',
      '阶段 A',
      'single_select',
      {
        type: 'single_select',
        config: {
          options: [
            { key: 'open', label: '待处理 A', color: 'blue' },
            { key: 'closed', label: '完成 A', color: 'green' }
          ]
        },
        nullable: true,
        defaultValue: null
      },
      2
    )
    const groupB = field(
      'fld_group_b',
      '阶段 B',
      'single_select',
      {
        type: 'single_select',
        config: {
          options: [
            { key: 'open', label: '待处理 B', color: 'amber' },
            { key: 'closed', label: '完成 B', color: 'purple' }
          ]
        },
        nullable: true,
        defaultValue: null
      },
      3
    )
    const contextRecord: DataRecord = {
      id: 'rec_ctx',
      version: 1,
      fields: { fld_title: 'Context card', fld_group_a: 'open', fld_group_b: 'open' },
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    }
    const wrapper = mountBoard({
      fields: [titleField, groupA, groupB, notesField],
      records: [contextRecord],
      groupBuckets: [{ groupValue: 'open', count: 1 }],
      totalCount: 1,
      groupFieldId: groupA.fieldId,
      cardFieldIds: [notesField.fieldId],
      contextKey: 'ctx-a'
    })

    const openColumnA = columnByKey(wrapper, 'open')
    await openColumnA.find('.kanban-add-card').trigger('click')
    const draftInput = openColumnA.find('.kanban-quick-input')
    await draftInput.setValue('Pending A')
    await draftInput.trigger('keydown', { key: 'Enter' })
    const stalePayload = wrapper.emitted('quick-create-card')?.[0]?.[0] as {
      fields: Record<string, unknown>
      done: (ok: boolean) => void
    }
    expect(stalePayload.fields).toEqual({ fld_title: 'Pending A', fld_group_a: 'open' })
    expect(openColumnA.find('.kanban-quick-input').exists()).toBe(true)
    expect(openColumnA.find('.kanban-quick-cancel').attributes('disabled')).toBeDefined()

    await wrapper.setProps({
      groupFieldId: groupB.fieldId,
      contextKey: 'ctx-b'
    })
    await nextTick()
    expect(wrapper.find('.kanban-quick-input').exists()).toBe(false)
    expect(wrapper.find('.kanban-quick-error').exists()).toBe(false)
    expect(wrapper.find('.kanban-quick-cancel').exists()).toBe(false)

    stalePayload.done(false)
    await nextTick()
    expect(wrapper.find('.kanban-quick-input').exists()).toBe(false)
    expect(wrapper.find('.kanban-quick-error').exists()).toBe(false)

    const openColumnB = columnByKey(wrapper, 'open')
    expect(openColumnB.find('.kanban-column-name').text()).toBe('待处理 B')
    await openColumnB.find('.kanban-add-card').trigger('click')
    const freshInput = openColumnB.find('.kanban-quick-input')
    expect(freshInput.exists()).toBe(true)
    expect((freshInput.element as HTMLInputElement).value).toBe('')
    await freshInput.setValue('Fresh B')
    await freshInput.trigger('keydown', { key: 'Enter' })
    const freshPayload = wrapper.emitted('quick-create-card')?.[1]?.[0] as {
      fields: Record<string, unknown>
      done: (ok: boolean) => void
    }
    expect(freshPayload.fields).toEqual({ fld_title: 'Fresh B', fld_group_b: 'open' })
    freshPayload.done(false)
    await nextTick()
    expect(wrapper.find('.kanban-quick-error').text()).toContain('创建失败')
    expect((wrapper.find('.kanban-quick-input').element as HTMLInputElement).value).toBe(
      'Fresh B'
    )

    // A context-key-only change (same grouping field) also clears the draft and ignores callbacks.
    await openColumnB.find('.kanban-quick-cancel').trigger('click')
    await openColumnB.find('.kanban-add-card').trigger('click')
    const contextInput = openColumnB.find('.kanban-quick-input')
    await contextInput.setValue('Same field draft')
    await contextInput.trigger('keydown', { key: 'Enter' })
    const contextPayload = wrapper.emitted('quick-create-card')?.[2]?.[0] as {
      fields: Record<string, unknown>
      done: (ok: boolean) => void
    }
    await wrapper.setProps({ contextKey: 'ctx-c' })
    await nextTick()
    expect(wrapper.find('.kanban-quick-input').exists()).toBe(false)
    contextPayload.done(false)
    await nextTick()
    expect(wrapper.find('.kanban-quick-input').exists()).toBe(false)
    expect(wrapper.find('.kanban-quick-error').exists()).toBe(false)
  })

  it('clears active drag state when the Kanban context changes', async () => {
    const groupA = field(
      'fld_group_a',
      '阶段 A',
      'single_select',
      {
        type: 'single_select',
        config: {
          options: [
            { key: 'open', label: '待处理 A', color: 'blue' },
            { key: 'closed', label: '完成 A', color: 'green' }
          ]
        },
        nullable: true,
        defaultValue: null
      },
      2
    )
    const groupB = field(
      'fld_group_b',
      '阶段 B',
      'single_select',
      {
        type: 'single_select',
        config: {
          options: [
            { key: 'open', label: '待处理 B', color: 'amber' },
            { key: 'closed', label: '完成 B', color: 'purple' }
          ]
        },
        nullable: true,
        defaultValue: null
      },
      3
    )
    const contextRecord: DataRecord = {
      id: 'rec_ctx',
      version: 1,
      fields: { fld_title: 'Drag card', fld_group_a: 'open', fld_group_b: 'open' },
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    }
    const wrapper = mountBoard({
      fields: [titleField, groupA, groupB, notesField],
      records: [contextRecord],
      groupBuckets: [{ groupValue: 'open', count: 1 }],
      totalCount: 1,
      groupFieldId: groupA.fieldId,
      cardFieldIds: [notesField.fieldId],
      contextKey: 'ctx-a'
    })
    const card = columnByKey(wrapper, 'open').find('[data-record-id="rec_ctx"]')
    await card.trigger('dragstart')
    await columnByKey(wrapper, 'closed').trigger('dragover')
    expect(columnByKey(wrapper, 'closed').classes()).toContain('drop-target')

    await wrapper.setProps({ groupFieldId: groupB.fieldId, contextKey: 'ctx-b' })
    await nextTick()
    expect(wrapper.find('.kanban-column.drop-target').exists()).toBe(false)
    expect(wrapper.find('.kanban-card.dragging').exists()).toBe(false)
    await columnByKey(wrapper, 'closed').trigger('drop')
    expect(wrapper.emitted('move-card')).toBeUndefined()
  })
})
