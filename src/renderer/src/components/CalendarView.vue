<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type {
  CalendarWeekStartsOn,
  CatalogField
} from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'
import {
  buildCalendarMonthGrid,
  extractRecordCalendarDay,
  formatLocalYmd,
  isCalendarDateField,
  parseYmdParts,
  resolveCalendarTitleField,
  shiftRecordDateValueToYmd
} from '../query/calendar-view-model'
import { displayFieldValue } from '../query/field-query-value'

interface CalendarEventItem {
  record: DataRecord
  ymd: string
  timeLabel?: string
}

const props = withDefaults(
  defineProps<{
    fields: CatalogField[]
    records: DataRecord[]
    totalCount?: number
    dateFieldId?: string | null
    colorFieldId?: string | null
    weekStartsOn?: CalendarWeekStartsOn
    year: number
    /** Zero-based month (0 = January). */
    month: number
    todayYmd?: string
    loading?: boolean
    saving?: boolean
    contextKey?: string | null
    calendarWindowTruncated?: boolean | null
    calendarWindowBlockedReason?: string | null
  }>(),
  {
    totalCount: 0,
    dateFieldId: null,
    colorFieldId: null,
    weekStartsOn: 1,
    todayYmd: undefined,
    loading: false,
    saving: false,
    contextKey: null,
    calendarWindowTruncated: null,
    calendarWindowBlockedReason: null
  }
)

const emit = defineEmits<{
  'move-event': [
    payload: {
      recordId: string
      fieldId: string
      nextValue: string
    }
  ]
  'add-record-on-date': [ymd: string]
  'open-record': [record: DataRecord]
  'add-date-field': []
  'prev-month': []
  'next-month': []
  today: []
  'switch-to-grid': []
}>()

const MAX_VISIBLE_EVENTS = 3
const DAY_POPOVER_WIDTH = 256
const DAY_POPOVER_ESTIMATED_HEIGHT = 248
const DAY_POPOVER_GAP = 4
const DAY_POPOVER_VIEWPORT_MARGIN = 8

const mountToday = new Date()
const effectiveTodayYmd = computed(
  () =>
    props.todayYmd ??
    formatLocalYmd(mountToday.getFullYear(), mountToday.getMonth(), mountToday.getDate())
)

const dateFields = computed(() => props.fields.filter((field) => isCalendarDateField(field)))

const dateField = computed<CatalogField | null>(() => {
  const dateFieldId = props.dateFieldId
  if (!dateFieldId) {
    return null
  }
  const field = props.fields.find((candidate) => candidate.fieldId === dateFieldId)
  return field && isCalendarDateField(field) ? field : null
})

const colorField = computed<CatalogField | null>(() => {
  const colorFieldId = props.colorFieldId
  if (!colorFieldId) {
    return null
  }
  const field = props.fields.find((candidate) => candidate.fieldId === colorFieldId)
  return field && field.fieldType === 'single_select' ? field : null
})

const titleField = computed(() =>
  resolveCalendarTitleField(props.fields, props.dateFieldId ?? null)
)

const grid = computed(() =>
  buildCalendarMonthGrid(
    props.year,
    props.month,
    props.weekStartsOn,
    effectiveTodayYmd.value
  )
)

const monthLabel = computed(() => `${props.year} 年 ${props.month + 1} 月`)

const eventsByDay = computed<Map<string, CalendarEventItem[]>>(() => {
  const grouped = new Map<string, CalendarEventItem[]>()
  const field = dateField.value
  if (!field) {
    return grouped
  }
  const visibleDays = new Set(grid.value.cells.map((cell) => cell.ymd))
  for (const record of props.records) {
    const day = extractRecordCalendarDay(record, field)
    if (!day || !visibleDays.has(day.ymd)) {
      continue
    }
    const list = grouped.get(day.ymd) ?? []
    list.push({
      record,
      ymd: day.ymd,
      ...(day.timeLabel !== undefined ? { timeLabel: day.timeLabel } : {})
    })
    grouped.set(day.ymd, list)
  }
  return grouped
})

const monthEventCount = computed(() => {
  let count = 0
  for (const cell of grid.value.cells) {
    if (cell.inCurrentMonth) {
      count += eventsByDay.value.get(cell.ymd)?.length ?? 0
    }
  }
  return count
})

const showTruncationNotice = computed(() =>
  props.calendarWindowTruncated === null
    ? props.totalCount > props.records.length
    : props.calendarWindowTruncated
)

function visibleDayEvents(ymd: string): CalendarEventItem[] {
  return (eventsByDay.value.get(ymd) ?? []).slice(0, MAX_VISIBLE_EVENTS)
}

function hiddenEventCount(ymd: string): number {
  return Math.max(0, (eventsByDay.value.get(ymd)?.length ?? 0) - MAX_VISIBLE_EVENTS)
}

function eventTitle(record: DataRecord): string {
  const field = titleField.value
  if (!field) {
    return record.id
  }
  const display = displayFieldValue(field, record.fields[field.fieldId]).trim()
  return display.length > 0 ? display : record.id
}

function eventColor(record: DataRecord): string {
  const field = colorField.value
  if (!field || field.definition.type !== 'single_select') {
    return 'gray'
  }
  const value = record.fields[field.fieldId]
  if (typeof value !== 'string' || value.length === 0) {
    return 'gray'
  }
  return (
    field.definition.config.options.find((option) => option.key === value)?.color ?? 'gray'
  )
}

function formatDayLabel(ymd: string): string {
  const parts = parseYmdParts(ymd)
  if (!parts) {
    return ymd
  }
  return `${parts.year} 年 ${parts.monthIndex + 1} 月 ${parts.day} 日`
}

// Drag state
const draggingEvent = ref<{
  recordId: string
  sourceYmd: string
  currentValue: unknown
} | null>(null)
const dropTargetYmd = ref<string | null>(null)

function startEventDrag(event: DragEvent, item: CalendarEventItem): void {
  const field = dateField.value
  if (!field) {
    return
  }
  closeDayPopover({ restoreFocus: false })
  draggingEvent.value = {
    recordId: item.record.id,
    sourceYmd: item.ymd,
    currentValue: item.record.fields[field.fieldId]
  }
  dropTargetYmd.value = null
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', item.record.id)
  }
}

function endEventDrag(): void {
  draggingEvent.value = null
  dropTargetYmd.value = null
}

function canDropIntoDay(ymd: string): boolean {
  return (
    draggingEvent.value !== null &&
    dateField.value !== null &&
    draggingEvent.value.sourceYmd !== ymd
  )
}

function onCellDragOver(event: DragEvent, ymd: string): void {
  if (!canDropIntoDay(ymd)) {
    return
  }
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move'
  }
  dropTargetYmd.value = ymd
}

function onCellDragLeave(event: DragEvent, ymd: string): void {
  const related = event.relatedTarget as Node | null
  if (related && (event.currentTarget as HTMLElement | null)?.contains(related)) {
    return
  }
  if (dropTargetYmd.value === ymd) {
    dropTargetYmd.value = null
  }
}

function onCellDrop(event: DragEvent, ymd: string): void {
  event.preventDefault()
  const drag = draggingEvent.value
  const field = dateField.value
  endEventDrag()
  if (!drag || !field || drag.sourceYmd === ymd) {
    return
  }
  const record = props.records.find((candidate) => candidate.id === drag.recordId)
  const currentValue = record ? record.fields[field.fieldId] : drag.currentValue
  emit('move-event', {
    recordId: drag.recordId,
    fieldId: field.fieldId,
    nextValue: shiftRecordDateValueToYmd(field, currentValue, ymd)
  })
}

function onEventKeydown(event: KeyboardEvent, record: DataRecord): void {
  if (event.target !== event.currentTarget || event.isComposing) {
    return
  }
  if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') {
    return
  }
  event.preventDefault()
  openRecordDetails(record)
}

function openRecordDetails(record: DataRecord): void {
  closeDayPopover({ restoreFocus: false })
  emit('open-record', record)
}

// Day overflow popover (teleported)
const popoverYmd = ref<string | null>(null)
const popoverPosition = ref({ top: 0, left: 0 })
const popoverMaxHeight = ref<number | null>(null)
const popoverElement = ref<HTMLElement | null>(null)
let popoverTriggerElement: HTMLElement | null = null
let popoverListenersAttached = false

const openPopoverDay = computed<{
  ymd: string
  events: CalendarEventItem[]
} | null>(() => {
  const ymd = popoverYmd.value
  if (!ymd) {
    return null
  }
  if (!grid.value.cells.some((cell) => cell.ymd === ymd)) {
    return null
  }
  return { ymd, events: eventsByDay.value.get(ymd) ?? [] }
})

function capturePopoverElement(element: unknown): void {
  popoverElement.value = element instanceof HTMLElement ? element : null
}

function computePopoverLayout(
  trigger: HTMLElement | null,
  popover: HTMLElement | null
): { top: number; left: number; maxHeight: number } {
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  const availableHeight = Math.max(
    0,
    viewportHeight - DAY_POPOVER_VIEWPORT_MARGIN * 2
  )
  const triggerRect = trigger?.getBoundingClientRect() ?? {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    width: 0,
    height: 0
  }
  const popoverRect = popover?.getBoundingClientRect()
  const width =
    popoverRect && popoverRect.width > 0 ? popoverRect.width : DAY_POPOVER_WIDTH
  const rectHeight = popoverRect && popoverRect.height > 0 ? popoverRect.height : 0
  // scrollHeight exposes natural content height even while a previous maxHeight clamps the box.
  const scrollHeight =
    popover && popover.scrollHeight > rectHeight ? popover.scrollHeight : 0
  const measuredHeight =
    rectHeight > 0 || scrollHeight > 0
      ? Math.max(rectHeight, scrollHeight)
      : DAY_POPOVER_ESTIMATED_HEIGHT
  const desiredHeight = Math.min(measuredHeight, availableHeight)
  const spaceBelow = Math.max(
    0,
    viewportHeight - DAY_POPOVER_VIEWPORT_MARGIN - (triggerRect.bottom + DAY_POPOVER_GAP)
  )
  const spaceAbove = Math.max(
    0,
    triggerRect.top - DAY_POPOVER_GAP - DAY_POPOVER_VIEWPORT_MARGIN
  )
  let top: number
  let maxHeight: number
  if (desiredHeight <= spaceBelow) {
    top = triggerRect.bottom + DAY_POPOVER_GAP
    maxHeight = Math.min(spaceBelow, availableHeight)
  } else if (desiredHeight <= spaceAbove) {
    top = triggerRect.top - DAY_POPOVER_GAP - desiredHeight
    maxHeight = Math.min(spaceAbove, availableHeight)
  } else {
    maxHeight = availableHeight
    const placeAbove = spaceAbove > spaceBelow
    const proposedTop = placeAbove
      ? triggerRect.top - DAY_POPOVER_GAP - desiredHeight
      : triggerRect.bottom + DAY_POPOVER_GAP
    const maxTop = Math.max(
      DAY_POPOVER_VIEWPORT_MARGIN,
      viewportHeight - desiredHeight - DAY_POPOVER_VIEWPORT_MARGIN
    )
    top = Math.min(
      Math.max(proposedTop, DAY_POPOVER_VIEWPORT_MARGIN),
      maxTop
    )
  }
  const maxLeft = Math.max(
    DAY_POPOVER_VIEWPORT_MARGIN,
    viewportWidth - width - DAY_POPOVER_VIEWPORT_MARGIN
  )
  const left = Math.min(
    Math.max(triggerRect.left, DAY_POPOVER_VIEWPORT_MARGIN),
    maxLeft
  )
  return { top, left, maxHeight }
}

function positionDayPopover(): void {
  if (popoverYmd.value === null) {
    return
  }
  const layout = computePopoverLayout(popoverTriggerElement, popoverElement.value)
  popoverPosition.value = { top: layout.top, left: layout.left }
  popoverMaxHeight.value = layout.maxHeight
}

function focusPopover(): void {
  const root = popoverElement.value
  if (!root) {
    return
  }
  const firstFocusable = root.querySelector<HTMLElement>('button:not(:disabled)')
  if (firstFocusable) {
    firstFocusable.focus()
  } else {
    root.focus()
  }
}

function handlePopoverScroll(event: Event): void {
  if (
    popoverElement.value &&
    event.target instanceof Node &&
    popoverElement.value.contains(event.target)
  ) {
    return
  }
  closeDayPopover({ restoreFocus: true })
}

function handlePopoverResize(): void {
  closeDayPopover({ restoreFocus: true })
}

function handlePopoverOutsideInteraction(event: Event): void {
  if (popoverYmd.value === null) {
    return
  }
  const target = event.target
  if (!(target instanceof Node)) {
    closeDayPopover({ restoreFocus: true })
    return
  }
  const element = target instanceof Element ? target : target.parentElement
  if (element?.closest('.calendar-day-popover, .calendar-more-button')) {
    return
  }
  closeDayPopover({ restoreFocus: true })
}

function handlePopoverWindowKeydown(event: KeyboardEvent): void {
  if (popoverYmd.value === null || event.isComposing) {
    return
  }
  if (event.key !== 'Escape' && event.key !== 'Tab') {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  closeDayPopover({ restoreFocus: true })
}

function attachPopoverListeners(): void {
  if (popoverListenersAttached) {
    return
  }
  popoverListenersAttached = true
  window.addEventListener('scroll', handlePopoverScroll, true)
  window.addEventListener('resize', handlePopoverResize)
  window.addEventListener('pointerdown', handlePopoverOutsideInteraction, true)
  window.addEventListener('click', handlePopoverOutsideInteraction, true)
  window.addEventListener('keydown', handlePopoverWindowKeydown)
}

function detachPopoverListeners(): void {
  if (!popoverListenersAttached) {
    return
  }
  popoverListenersAttached = false
  window.removeEventListener('scroll', handlePopoverScroll, true)
  window.removeEventListener('resize', handlePopoverResize)
  window.removeEventListener('pointerdown', handlePopoverOutsideInteraction, true)
  window.removeEventListener('click', handlePopoverOutsideInteraction, true)
  window.removeEventListener('keydown', handlePopoverWindowKeydown)
}

function openDayPopover(ymd: string, event?: MouseEvent): void {
  if (popoverYmd.value === ymd) {
    closeDayPopover({ restoreFocus: false })
    return
  }
  if (popoverYmd.value !== null) {
    closeDayPopover({ restoreFocus: false })
  }
  popoverTriggerElement =
    event?.currentTarget instanceof HTMLElement ? event.currentTarget : null
  popoverYmd.value = ymd
  const initialLayout = computePopoverLayout(popoverTriggerElement, null)
  popoverPosition.value = { top: initialLayout.top, left: initialLayout.left }
  popoverMaxHeight.value = initialLayout.maxHeight
  attachPopoverListeners()
  void nextTick(() => {
    if (popoverYmd.value !== ymd) {
      return
    }
    positionDayPopover()
    focusPopover()
  })
}

function closeDayPopover(options: { restoreFocus?: boolean } = {}): void {
  const trigger = popoverTriggerElement
  popoverYmd.value = null
  popoverMaxHeight.value = null
  popoverElement.value = null
  popoverTriggerElement = null
  detachPopoverListeners()
  if (options.restoreFocus && trigger) {
    trigger.focus()
  }
}

function openRecordFromPopover(record: DataRecord): void {
  openRecordDetails(record)
}

function addRecordFromPopover(ymd: string): void {
  closeDayPopover({ restoreFocus: false })
  emit('add-record-on-date', ymd)
}

function resetCalendarInteractionState(): void {
  endEventDrag()
  closeDayPopover({ restoreFocus: false })
}

watch(
  () =>
    [
      props.contextKey ?? null,
      props.year,
      props.month,
      props.dateFieldId ?? null
    ] as const,
  (next, previous) => {
    if (next.every((value, index) => value === previous?.[index])) {
      return
    }
    resetCalendarInteractionState()
  }
)

watch(
  () => (popoverYmd.value === null ? null : (openPopoverDay.value?.events.length ?? 0)),
  (nextLength, previousLength) => {
    if (
      popoverYmd.value === null ||
      nextLength === null ||
      previousLength === null ||
      nextLength === previousLength
    ) {
      return
    }
    void nextTick(() => {
      if (popoverYmd.value === null) {
        return
      }
      positionDayPopover()
    })
  }
)

watch(
  () => props.calendarWindowBlockedReason,
  (next, previous) => {
    if (next !== null && next !== previous) {
      resetCalendarInteractionState()
    }
  }
)

onBeforeUnmount(() => {
  resetCalendarInteractionState()
})
</script>

<template>
  <div class="calendar-view" :class="{ loading }">
    <div
      v-if="calendarWindowBlockedReason"
      class="calendar-blocked-state"
      role="status"
    >
      <p class="calendar-blocked-title">无法按当前筛选按月展示日程</p>
      <p class="calendar-blocked-message">{{ calendarWindowBlockedReason }}</p>
      <button
        type="button"
        class="calendar-blocked-action"
        @click="emit('switch-to-grid')"
      >
        切换回表格视图
      </button>
    </div>

    <div v-else-if="dateFields.length === 0" class="calendar-empty-guidance">
      <p class="calendar-empty-title">日历视图需要一个日期字段</p>
      <p class="calendar-empty-description">
        当前数据表还没有日期或日期时间字段，新建一个（例如「截止日期」）后即可按天展示日程。
      </p>
      <button
        type="button"
        class="calendar-empty-action"
        @click="emit('add-date-field')"
      >
        + 新建日期字段
      </button>
    </div>

    <div v-else-if="!dateField" class="calendar-empty-guidance">
      <p class="calendar-empty-title">尚未选择日期字段</p>
      <p class="calendar-empty-description">
        请在工具栏的「日历设置」中选择一个日期或日期时间字段作为日程日期。
      </p>
    </div>

    <template v-else>
      <header class="calendar-header">
        <div class="calendar-month-nav">
          <button
            type="button"
            class="calendar-nav-button"
            aria-label="上个月"
            title="上个月"
            @click="emit('prev-month')"
          >
            ‹
          </button>
          <span class="calendar-month-label">{{ monthLabel }}</span>
          <button
            type="button"
            class="calendar-nav-button"
            aria-label="下个月"
            title="下个月"
            @click="emit('next-month')"
          >
            ›
          </button>
        </div>
        <button
          type="button"
          class="calendar-today-button"
          aria-label="回到今天"
          @click="emit('today')"
        >
          今天
        </button>
        <span class="calendar-month-count" :data-count="monthEventCount">
          本月 {{ monthEventCount }} 条日程
        </span>
      </header>

      <div v-if="showTruncationNotice" class="calendar-truncation-notice" role="status">
        <span class="calendar-truncation-dot" aria-hidden="true" />
        <span>
          当前月窗口共 {{ totalCount }} 条记录，仅展示前 {{ records.length }} 条，请增加筛选条件缩小范围
        </span>
      </div>

      <div class="calendar-surface">
        <div class="calendar-weekdays" role="row">
          <div
            v-for="weekday in grid.weekdays"
            :key="weekday"
            class="calendar-weekday"
            role="columnheader"
          >
            {{ weekday }}
          </div>
        </div>

        <div class="calendar-grid" role="grid" :aria-label="monthLabel">
          <div
            v-for="cell in grid.cells"
            :key="cell.ymd"
            class="calendar-cell"
            :class="{
              'outside-month': !cell.inCurrentMonth,
              today: cell.isToday,
              'drop-target': dropTargetYmd === cell.ymd
            }"
            :data-ymd="cell.ymd"
            role="gridcell"
            @dragover="onCellDragOver($event, cell.ymd)"
            @dragleave="onCellDragLeave($event, cell.ymd)"
            @drop="onCellDrop($event, cell.ymd)"
          >
            <div class="calendar-cell-header">
              <span
                class="calendar-day-number"
                :class="{ today: cell.isToday }"
                :aria-current="cell.isToday ? 'date' : undefined"
              >
                {{ cell.day }}
              </span>
              <button
                type="button"
                class="calendar-add-button"
                :aria-label="`在 ${cell.ymd} 新建记录`"
                :title="`在 ${cell.ymd} 新建记录`"
                :disabled="saving"
                @click.stop="emit('add-record-on-date', cell.ymd)"
              >
                +
              </button>
            </div>

            <div class="calendar-cell-events">
              <button
                v-for="item in visibleDayEvents(cell.ymd)"
                :key="item.record.id"
                type="button"
                class="calendar-event-chip"
                :class="{ dragging: draggingEvent?.recordId === item.record.id }"
                :data-record-id="item.record.id"
                :data-ymd="item.ymd"
                draggable="true"
                :title="eventTitle(item.record)"
                :aria-label="`打开日程 ${eventTitle(item.record)}`"
                @click="openRecordDetails(item.record)"
                @keydown="onEventKeydown($event, item.record)"
                @dragstart="startEventDrag($event, item)"
                @dragend="endEventDrag"
              >
                <span
                  v-if="colorField"
                  class="calendar-event-dot"
                  :data-color="eventColor(item.record)"
                  aria-hidden="true"
                />
                <span v-if="item.timeLabel" class="calendar-event-time">
                  {{ item.timeLabel }}
                </span>
                <span class="calendar-event-title">{{ eventTitle(item.record) }}</span>
              </button>
              <button
                v-if="hiddenEventCount(cell.ymd) > 0"
                type="button"
                class="calendar-more-button"
                :data-ymd="cell.ymd"
                aria-haspopup="dialog"
                :aria-expanded="popoverYmd === cell.ymd ? 'true' : 'false'"
                @click.stop="openDayPopover(cell.ymd, $event)"
              >
                +{{ hiddenEventCount(cell.ymd) }} 更多
              </button>
            </div>
          </div>
        </div>
      </div>
    </template>

    <Teleport to="body">
      <div
        v-if="openPopoverDay"
        :ref="capturePopoverElement"
        class="calendar-day-popover"
        role="dialog"
        :aria-label="`${openPopoverDay.ymd} 当日日程`"
        :style="{
          position: 'fixed',
          top: `${popoverPosition.top}px`,
          left: `${popoverPosition.left}px`,
          maxHeight: popoverMaxHeight !== null ? `${popoverMaxHeight}px` : undefined,
          overflowY: 'auto'
        }"
        tabindex="-1"
        @click.stop
      >
        <header class="calendar-popover-header">
          <span class="calendar-popover-title">{{ formatDayLabel(openPopoverDay.ymd) }}</span>
          <span class="calendar-popover-count">
            {{ openPopoverDay.events.length }} 条日程
          </span>
        </header>
        <div class="calendar-popover-events">
          <button
            v-for="item in openPopoverDay.events"
            :key="item.record.id"
            type="button"
            class="calendar-event-chip calendar-popover-event"
            :data-record-id="item.record.id"
            :title="eventTitle(item.record)"
            :aria-label="`打开日程 ${eventTitle(item.record)}`"
            @click="openRecordFromPopover(item.record)"
          >
            <span
              v-if="colorField"
              class="calendar-event-dot"
              :data-color="eventColor(item.record)"
              aria-hidden="true"
            />
            <span v-if="item.timeLabel" class="calendar-event-time">
              {{ item.timeLabel }}
            </span>
            <span class="calendar-event-title">{{ eventTitle(item.record) }}</span>
          </button>
          <p v-if="openPopoverDay.events.length === 0" class="calendar-popover-empty">
            当天暂无日程
          </p>
        </div>
        <footer class="calendar-popover-footer">
          <button
            type="button"
            class="calendar-popover-add"
            @click="addRecordFromPopover(openPopoverDay.ymd)"
          >
            + 新增
          </button>
        </footer>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.calendar-view {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  background: var(--jt-surface);
}

.calendar-view.loading {
  opacity: 0.75;
}

.calendar-empty-guidance {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 48px 16px;
  color: var(--jt-text-secondary);
  text-align: center;
}

.calendar-empty-title {
  margin: 0;
  color: var(--jt-text);
  font-size: 13px;
  font-weight: 550;
}

.calendar-empty-description {
  max-width: 380px;
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
}

.calendar-empty-action {
  height: 28px;
  margin-top: 6px;
  padding: 0 12px;
  border: 1px solid var(--jt-border-strong);
  border-radius: var(--jt-radius-md);
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.calendar-empty-action:hover,
.calendar-blocked-action:hover {
  background: var(--accent);
}

.calendar-empty-action:focus-visible,
.calendar-blocked-action:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.calendar-blocked-state {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 48px 16px;
  color: var(--jt-text-secondary);
  text-align: center;
}

.calendar-blocked-title {
  margin: 0;
  color: var(--jt-text);
  font-size: 13px;
  font-weight: 550;
}

.calendar-blocked-message {
  max-width: 420px;
  margin: 0;
  color: var(--jt-text-secondary);
  font-size: 12px;
  line-height: 1.6;
}

.calendar-blocked-action {
  height: 28px;
  margin-top: 4px;
  padding: 0 12px;
  border: 1px solid var(--jt-border-strong);
  border-radius: var(--jt-radius-md);
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.calendar-header {
  display: flex;
  height: 38px;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  background: var(--background);
}

.calendar-month-nav {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.calendar-nav-button {
  display: inline-flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-secondary);
  font-family: var(--jt-font-ui);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}

.calendar-nav-button:hover {
  background: var(--accent);
  color: var(--foreground);
}

.calendar-nav-button:focus-visible,
.calendar-today-button:focus-visible,
.calendar-add-button:focus-visible,
.calendar-event-chip:focus-visible,
.calendar-more-button:focus-visible,
.calendar-popover-add:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.calendar-month-label {
  min-width: 96px;
  color: var(--jt-text);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  font-weight: 550;
  text-align: center;
}

.calendar-today-button {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--background);
  color: var(--jt-text-secondary);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.calendar-today-button:hover {
  background: var(--accent);
  color: var(--foreground);
}

.calendar-month-count {
  margin-left: auto;
  color: var(--jt-text-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.calendar-truncation-notice {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--jt-border);
  background: color-mix(in srgb, var(--foreground) 3%, var(--jt-surface-subtle));
  color: var(--jt-text-secondary);
  font-size: 11px;
}

.calendar-truncation-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--jt-text-muted);
}

.calendar-surface {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  padding: 6px 12px 12px;
}

.calendar-weekdays {
  display: grid;
  height: 28px;
  flex-shrink: 0;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  border: 1px solid var(--border);
  border-bottom: 0;
  border-radius: var(--jt-radius-md) var(--jt-radius-md) 0 0;
  background: color-mix(in srgb, var(--foreground) 2%, var(--background));
}

.calendar-weekday {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--jt-text-secondary);
  font-size: 11px;
  font-weight: 550;
}

.calendar-grid {
  display: grid;
  flex: 1;
  min-height: 0;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  grid-template-rows: repeat(6, minmax(0, 1fr));
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 0 0 var(--jt-radius-md) var(--jt-radius-md);
  background: var(--border);
  gap: 1px;
}

.calendar-cell {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  gap: 3px;
  padding: 4px 5px;
  overflow: hidden;
  background: var(--background);
}

.calendar-cell.outside-month {
  background: color-mix(in srgb, var(--foreground) 2%, var(--background));
}

.calendar-cell.drop-target {
  background: color-mix(in srgb, var(--theme-accent) 6%, var(--background));
  box-shadow: inset 0 0 0 1px var(--ring);
}

.calendar-cell-header {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.calendar-day-number {
  display: inline-flex;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  color: var(--jt-text);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
}

.calendar-cell.outside-month .calendar-day-number {
  color: var(--jt-text-muted);
}

.calendar-day-number.today {
  background: var(--primary);
  color: var(--primary-foreground);
  font-weight: 600;
}

.calendar-add-button {
  display: inline-flex;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  font-family: var(--jt-font-ui);
  font-size: 13px;
  line-height: 1;
  opacity: 0;
  cursor: pointer;
}

.calendar-cell:hover .calendar-add-button,
.calendar-cell:focus-within .calendar-add-button,
.calendar-add-button:focus-visible {
  opacity: 1;
}

.calendar-add-button:hover {
  background: var(--accent);
  color: var(--foreground);
}

.calendar-add-button:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.calendar-cell-events {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 2px;
  overflow: hidden;
}

.calendar-event-chip {
  display: flex;
  width: 100%;
  min-width: 0;
  height: 20px;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  padding: 0 5px;
  overflow: hidden;
  border: 1px solid transparent;
  border-radius: var(--jt-radius-sm);
  background: color-mix(in srgb, var(--foreground) 4%, var(--background));
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  text-align: left;
  cursor: grab;
}

.calendar-event-chip:hover {
  border-color: var(--border);
  background: var(--accent);
}

.calendar-event-chip.dragging {
  opacity: 0.5;
}

.calendar-cell.outside-month .calendar-event-chip {
  color: var(--jt-text-secondary);
}

.calendar-event-dot {
  width: 5px;
  height: 5px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--muted-foreground);
}

.calendar-event-dot[data-color='blue'],
.calendar-event-dot[data-color='cyan'],
.calendar-event-dot[data-color='teal'] {
  background: color-mix(in srgb, var(--callout-note) 55%, var(--muted-foreground));
}

.calendar-event-dot[data-color='green'],
.calendar-event-dot[data-color='lime'] {
  background: color-mix(in srgb, var(--status-success) 55%, var(--muted-foreground));
}

.calendar-event-dot[data-color='amber'],
.calendar-event-dot[data-color='orange'],
.calendar-event-dot[data-color='yellow'] {
  background: color-mix(in srgb, var(--status-warning) 55%, var(--muted-foreground));
}

.calendar-event-dot[data-color='red'],
.calendar-event-dot[data-color='pink'] {
  background: color-mix(in srgb, var(--destructive) 50%, var(--muted-foreground));
}

.calendar-event-dot[data-color='purple'] {
  background: color-mix(in srgb, var(--callout-important) 55%, var(--muted-foreground));
}

.calendar-event-time {
  flex-shrink: 0;
  color: var(--jt-text-muted);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.calendar-event-title {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.calendar-more-button {
  height: 18px;
  flex-shrink: 0;
  padding: 0 4px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  font-family: var(--jt-font-ui);
  font-size: 10.5px;
  text-align: left;
  cursor: pointer;
}

.calendar-more-button:hover {
  background: var(--accent);
  color: var(--foreground);
}

.calendar-day-popover {
  position: fixed;
  z-index: calc(var(--jt-sticky-overlay) + 10);
  display: flex;
  width: 256px;
  max-height: calc(100vh - 16px);
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  overflow-y: auto;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-md);
  background: var(--popover);
  box-shadow: var(--jt-shadow-medium);
}

.calendar-day-popover:focus {
  outline: none;
  box-shadow: var(--jt-shadow-medium), var(--jt-focus-ring);
}

.calendar-popover-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 2px 4px;
}

.calendar-popover-title {
  color: var(--jt-text);
  font-size: 11.5px;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
}

.calendar-popover-count {
  color: var(--jt-text-muted);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.calendar-popover-events {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.calendar-popover-event {
  height: 24px;
  cursor: pointer;
}

.calendar-popover-empty {
  margin: 4px;
  color: var(--jt-text-muted);
  font-size: 11px;
}

.calendar-popover-footer {
  display: flex;
  padding-top: 4px;
  border-top: 1px solid var(--border);
}

.calendar-popover-add {
  width: 100%;
  height: 24px;
  padding: 0 6px;
  border: 1px dashed var(--border);
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-secondary);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  text-align: left;
  cursor: pointer;
}

.calendar-popover-add:hover {
  background: var(--accent);
  color: var(--foreground);
}
</style>
