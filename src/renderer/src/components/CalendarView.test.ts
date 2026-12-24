// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import type { CatalogField, FieldDefinition, FieldType } from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'
import CalendarView from './CalendarView.vue'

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
const dueField = field(
  'fld_due',
  '截止日期',
  'date',
  { type: 'date', config: {}, nullable: true, defaultValue: null },
  2
)
const meetingField = field(
  'fld_meeting',
  '会议时间',
  'datetime',
  { type: 'datetime', config: {}, nullable: true, defaultValue: null },
  3
)
const fields = [titleField, statusField, dueField, meetingField]

function record(id: string, fieldsMap: Record<string, unknown>): DataRecord {
  return {
    id,
    version: 1,
    fields: fieldsMap,
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }
}

const meetingIso = new Date(2026, 0, 20, 10, 30, 45, 678).toISOString()
const meetingRecord = record('rec_meeting', {
  fld_title: '站会',
  fld_meeting: meetingIso,
  fld_status: 'todo'
})
const records: DataRecord[] = [
  record('rec_alpha', { fld_title: 'Alpha', fld_due: '2026-01-15', fld_status: 'todo' }),
  record('rec_beta', { fld_title: 'Beta', fld_due: '2026-01-15', fld_status: 'done' }),
  record('rec_gamma', { fld_title: 'Gamma', fld_due: '2026-01-15' }),
  record('rec_delta', { fld_title: 'Delta', fld_due: '2026-01-15' }),
  record('rec_eps', { fld_title: 'Epsilon', fld_due: '2026-01-16' }),
  meetingRecord,
  record('rec_last', { fld_title: '月底', fld_due: '2026-01-31' })
]

const mounted: VueWrapper[] = []

function mountCalendar(overrides: Record<string, unknown> = {}) {
  const wrapper = mount(CalendarView, {
    attachTo: document.body,
    props: {
      fields,
      records,
      totalCount: records.length,
      dateFieldId: dueField.fieldId,
      colorFieldId: statusField.fieldId,
      weekStartsOn: 1,
      year: 2026,
      month: 0,
      todayYmd: '2026-01-15',
      ...overrides
    }
  })
  mounted.push(wrapper)
  return wrapper
}

function cell(wrapper: VueWrapper, ymd: string) {
  const element = wrapper
    .findAll('.calendar-cell')
    .find((candidate) => candidate.attributes('data-ymd') === ymd)
  if (!element) {
    throw new Error(`calendar cell not found: ${ymd}`)
  }
  return element
}

function bodyPopover(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.calendar-day-popover')
}

async function clickElement(element: Element): Promise<void> {
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  await nextTick()
  await flushPromises()
}

afterEach(() => {
  for (const wrapper of mounted.splice(0)) {
    wrapper.unmount()
  }
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('CalendarView rendering and navigation', () => {
  it('renders month navigation, a 6x7 grid, today highlight, count and truncation notice', async () => {
    const wrapper = mountCalendar({ totalCount: 12, calendarWindowTruncated: true })

    expect(wrapper.find('.calendar-month-label').text()).toBe('2026 年 1 月')
    const weekdays = wrapper.findAll('.calendar-weekday').map((item) => item.text())
    expect(weekdays).toHaveLength(7)
    expect(weekdays[0]).toBe('周一')
    expect(weekdays[6]).toBe('周日')
    expect(wrapper.findAll('.calendar-cell')).toHaveLength(42)

    const todayCell = cell(wrapper, '2026-01-15')
    expect(todayCell.classes()).toContain('today')
    expect(todayCell.find('.calendar-day-number').classes()).toContain('today')
    expect(cell(wrapper, '2026-01-01').classes()).not.toContain('outside-month')
    expect(cell(wrapper, '2025-12-29').classes()).toContain('outside-month')

    expect(wrapper.find('.calendar-month-count').text()).toContain('6')
    const notice = wrapper.find('.calendar-truncation-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('当前月窗口共 12 条记录')
    expect(notice.text()).toContain('仅展示前 7 条')

    await wrapper.find('.calendar-nav-button[aria-label="上个月"]').trigger('click')
    await wrapper.find('.calendar-nav-button[aria-label="下个月"]').trigger('click')
    await wrapper.find('.calendar-today-button').trigger('click')
    expect(wrapper.emitted('prev-month')).toHaveLength(1)
    expect(wrapper.emitted('next-month')).toHaveLength(1)
    expect(wrapper.emitted('today')).toHaveLength(1)
  })

  it('uses calendarWindowTruncated for the month banner and hides it when false', () => {
    const inMonth = record('rec_in_month', {
      fld_title: '本月事件',
      fld_due: '2026-01-12'
    })
    const cleanWrapper = mountCalendar({
      records: [inMonth],
      totalCount: 501,
      calendarWindowTruncated: false
    })
    expect(cleanWrapper.find('.calendar-truncation-notice').exists()).toBe(false)
    expect(cleanWrapper.find('.calendar-event-title').text()).toBe('本月事件')

    const truncatedWrapper = mountCalendar({
      records: [inMonth],
      totalCount: 501,
      calendarWindowTruncated: true
    })
    expect(truncatedWrapper.find('.calendar-truncation-notice').exists()).toBe(true)
    expect(truncatedWrapper.find('.calendar-truncation-notice').text()).toContain(
      '当前月窗口共 501 条记录'
    )
  })

  it('renders a recoverable blocked state with a switch-to-grid action instead of the grid', async () => {
    const reason =
      '当前筛选条件过于复杂，无法在日历视图中按月精准筛选（匹配记录超过 500 条）；请精简筛选条件或切换回表格视图。'
    const wrapper = mountCalendar({
      records: [],
      totalCount: 501,
      calendarWindowTruncated: false,
      calendarWindowBlockedReason: reason
    })
    expect(wrapper.find('.calendar-grid').exists()).toBe(false)
    expect(wrapper.find('.calendar-truncation-notice').exists()).toBe(false)
    const blocked = wrapper.find('.calendar-blocked-state')
    expect(blocked.exists()).toBe(true)
    expect(blocked.text()).toContain(reason)
    const action = wrapper.find('.calendar-blocked-action')
    expect(action.text()).toBe('切换回表格视图')
    await action.trigger('click')
    expect(wrapper.emitted('switch-to-grid')).toHaveLength(1)

    // A directly mounted blocked view still shows the recoverable state without date fields.
    const minimalWrapper = mountCalendar({
      fields: [],
      dateFieldId: null,
      records: [],
      calendarWindowBlockedReason: reason
    })
    expect(minimalWrapper.find('.calendar-blocked-state').exists()).toBe(true)
  })

  it('switches weekday order for Sunday-start weeks', () => {
    const wrapper = mountCalendar({ weekStartsOn: 0 })
    const weekdays = wrapper.findAll('.calendar-weekday').map((item) => item.text())
    expect(weekdays[0]).toBe('周日')
    expect(weekdays[6]).toBe('周六')
    expect(cell(wrapper, '2025-12-28').classes()).toContain('outside-month')
  })

  it('shows up to three event chips per day with color dots, time labels and overflow button', () => {
    const wrapper = mountCalendar()
    const todayEvents = cell(wrapper, '2026-01-15').findAll('.calendar-event-chip')
    expect(todayEvents.map((item) => item.find('.calendar-event-title').text())).toEqual([
      'Alpha',
      'Beta',
      'Gamma'
    ])
    expect(todayEvents[0]?.find('.calendar-event-dot').attributes('data-color')).toBe('blue')
    expect(todayEvents[1]?.find('.calendar-event-dot').attributes('data-color')).toBe('green')
    expect(cell(wrapper, '2026-01-15').find('.calendar-more-button').text()).toBe('+1 更多')
    expect(cell(wrapper, '2026-01-15').find('.calendar-event-time').exists()).toBe(false)

    const meetingWrapper = mountCalendar({
      dateFieldId: meetingField.fieldId,
      colorFieldId: null
    })
    const meetingChip = cell(meetingWrapper, '2026-01-20').find('.calendar-event-chip')
    expect(meetingChip.find('.calendar-event-time').text()).toBe('10:30')
    expect(meetingChip.find('.calendar-event-title').text()).toBe('站会')
  })

  it('opens records on chip click and strictly scoped keyboard activation', async () => {
    const wrapper = mountCalendar()
    const chip = cell(wrapper, '2026-01-15').find('.calendar-event-chip')
    await chip.trigger('click')
    expect(wrapper.emitted('open-record')?.[0]?.[0]).toMatchObject({ id: 'rec_alpha' })

    // Nested element keydowns must not bubble into an activation.
    await chip.find('.calendar-event-title').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('open-record')).toHaveLength(1)

    await chip.trigger('keydown', { key: 'Enter' })
    await chip.trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('open-record')).toHaveLength(3)
  })

  it('emits add-record-on-date from day + buttons and empty-state guidance', async () => {
    const wrapper = mountCalendar()
    await cell(wrapper, '2026-01-22').find('.calendar-add-button').trigger('click')
    expect(wrapper.emitted('add-record-on-date')?.[0]).toEqual(['2026-01-22'])

    const emptyWrapper = mountCalendar({ fields: [titleField], dateFieldId: null })
    expect(emptyWrapper.find('.calendar-empty-guidance').text()).toContain('日期字段')
    await emptyWrapper.find('.calendar-empty-action').trigger('click')
    expect(emptyWrapper.emitted('add-date-field')).toHaveLength(1)
  })
})

describe('CalendarView drag and drop rescheduling', () => {
  it('drags a date event to another day and ignores same-day drops', async () => {
    const wrapper = mountCalendar()
    const chip = cell(wrapper, '2026-01-15').find('.calendar-event-chip')
    const sourceCell = cell(wrapper, '2026-01-15')
    const targetCell = cell(wrapper, '2026-01-22')

    await chip.trigger('dragstart')
    await sourceCell.trigger('dragover')
    expect(sourceCell.classes()).not.toContain('drop-target')
    await sourceCell.trigger('drop')
    expect(wrapper.emitted('move-event')).toBeUndefined()

    await chip.trigger('dragstart')
    await targetCell.trigger('dragover')
    expect(targetCell.classes()).toContain('drop-target')
    await targetCell.trigger('drop')
    expect(wrapper.emitted('move-event')?.[0]?.[0]).toEqual({
      recordId: 'rec_alpha',
      fieldId: dueField.fieldId,
      nextValue: '2026-01-22'
    })
    expect(targetCell.classes()).not.toContain('drop-target')
  })

  it('preserves datetime local time when dragging a datetime event to another day', async () => {
    const wrapper = mountCalendar({ dateFieldId: meetingField.fieldId, colorFieldId: null })
    const chip = cell(wrapper, '2026-01-20').find('.calendar-event-chip')
    const target = cell(wrapper, '2026-01-25')

    await chip.trigger('dragstart')
    await target.trigger('dragover')
    await target.trigger('drop')

    expect(wrapper.emitted('move-event')?.[0]?.[0]).toEqual({
      recordId: 'rec_meeting',
      fieldId: meetingField.fieldId,
      nextValue: new Date(2026, 0, 25, 10, 30, 45, 678).toISOString()
    })
  })
})

describe('CalendarView overflow popover', () => {
  it('opens a teleported fixed popover with all events, focus and viewport clamping', async () => {
    const originalHeight = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 240 })
    try {
      const wrapper = mountCalendar()
      const moreButton = cell(wrapper, '2026-01-15').find('.calendar-more-button')
      ;(moreButton.element as HTMLElement).focus()
      await moreButton.trigger('click')
      await nextTick()
      await flushPromises()

      const popover = bodyPopover()
      expect(popover).not.toBeNull()
      expect(popover?.style.position).toBe('fixed')
      expect(popover?.style.maxHeight).toBe('224px')
      expect(popover?.style.overflowY).toBe('auto')
      expect(popover?.textContent).toContain('Delta')
      expect(popover?.querySelectorAll('.calendar-popover-event')).toHaveLength(4)
      expect(popover && popover.contains(document.activeElement)).toBe(true)

      // Scrolling inside the popover must not close it.
      popover?.dispatchEvent(new Event('scroll'))
      await nextTick()
      expect(bodyPopover()).not.toBeNull()

      window.dispatchEvent(new Event('resize'))
      await nextTick()
      expect(bodyPopover()).toBeNull()
    } finally {
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalHeight
      })
    }
  })

  it('re-measures and flips/clamps the open popover as day events grow and shrink', async () => {
    const originalHeight = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 320 })
    const makeRect = (top: number, left: number, width: number, height: number): DOMRect =>
      ({
        x: left,
        y: top,
        top,
        left,
        width,
        height,
        right: left + width,
        bottom: top + height,
        toJSON: () => ({})
      }) as DOMRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        if (this.classList.contains('calendar-more-button')) {
          return makeRect(180, 120, 20, 28)
        }
        if (this.classList.contains('calendar-day-popover')) {
          const eventCount = this.querySelectorAll('.calendar-popover-event').length
          return makeRect(0, 0, 256, 20 + eventCount * 16)
        }
        return makeRect(0, 0, 0, 0)
      }
    )
    const settlePopover = async (): Promise<void> => {
      await nextTick()
      await flushPromises()
      await nextTick()
      await flushPromises()
    }
    const extraRecords = Array.from({ length: 4 }, (_, index) =>
      record(`rec_extra_${index}`, {
        fld_title: `Extra ${index}`,
        fld_due: '2026-01-15'
      })
    )
    try {
      const wrapper = mountCalendar()
      const moreButton = cell(wrapper, '2026-01-15').find('.calendar-more-button')
      await moreButton.trigger('click')
      await settlePopover()

      let popover = bodyPopover()
      expect(popover?.querySelectorAll('.calendar-popover-event')).toHaveLength(4)
      expect(popover?.style.top).toBe('212px')
      expect(popover?.style.maxHeight).toBe('100px')

      await wrapper.setProps({ records: [...records, ...extraRecords] })
      await settlePopover()
      popover = bodyPopover()
      expect(popover?.querySelectorAll('.calendar-popover-event')).toHaveLength(8)
      expect(popover?.style.top).toBe('28px')
      expect(popover?.style.maxHeight).toBe('168px')
      const grownTop = Number.parseFloat(popover?.style.top ?? '0')
      const grownHeight = 20 + 8 * 16
      expect(grownTop).toBeGreaterThanOrEqual(8)
      expect(grownTop + grownHeight).toBeLessThanOrEqual(320 - 8)

      await wrapper.setProps({ records })
      await settlePopover()
      popover = bodyPopover()
      expect(popover?.querySelectorAll('.calendar-popover-event')).toHaveLength(4)
      expect(popover?.style.top).toBe('212px')
      expect(popover?.style.maxHeight).toBe('100px')
    } finally {
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalHeight
      })
    }
  })

  it('closes on external scroll, outside interaction, Escape and Tab while restoring trigger focus', async () => {
    const wrapper = mountCalendar()
    const openMore = async () => {
      const moreButton = cell(wrapper, '2026-01-15').find('.calendar-more-button')
      ;(moreButton.element as HTMLElement).focus()
      await moreButton.trigger('click')
      await nextTick()
      await flushPromises()
      return moreButton.element as HTMLElement
    }

    let trigger = await openMore()
    window.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(bodyPopover()).toBeNull()

    trigger = await openMore()
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }))
    await nextTick()
    expect(bodyPopover()).toBeNull()

    trigger = await openMore()
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    })
    document.body.dispatchEvent(escape)
    await nextTick()
    expect(bodyPopover()).toBeNull()
    expect(escape.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(trigger)

    trigger = await openMore()
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    )
    await nextTick()
    expect(bodyPopover()).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('opens records/creates records from the popover and resets on context change', async () => {
    const wrapper = mountCalendar()
    const moreButton = cell(wrapper, '2026-01-15').find('.calendar-more-button')
    await moreButton.trigger('click')
    await nextTick()
    await flushPromises()

    const delta = Array.from(
      document.body.querySelectorAll<HTMLElement>('.calendar-popover-event')
    ).find((item) => item.dataset.recordId === 'rec_delta')
    expect(delta).toBeTruthy()
    if (delta) {
      await clickElement(delta)
    }
    expect(wrapper.emitted('open-record')?.[0]?.[0]).toMatchObject({ id: 'rec_delta' })
    expect(bodyPopover()).toBeNull()

    await moreButton.trigger('click')
    await nextTick()
    await flushPromises()
    const addButton = document.body.querySelector<HTMLElement>('.calendar-popover-add')
    if (addButton) {
      await clickElement(addButton)
    }
    expect(wrapper.emitted('add-record-on-date')?.[0]).toEqual(['2026-01-15'])
    expect(bodyPopover()).toBeNull()

    await moreButton.trigger('click')
    await nextTick()
    await flushPromises()
    expect(bodyPopover()).not.toBeNull()
    await wrapper.setProps({ contextKey: 'base:table:view:next' })
    await nextTick()
    expect(bodyPopover()).toBeNull()
  })
})
