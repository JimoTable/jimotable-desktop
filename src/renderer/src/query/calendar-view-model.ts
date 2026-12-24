import type {
  CalendarWeekStartsOn,
  CatalogField
} from '@shared/catalog/catalog-types'
import {
  QUERY_DSL_LIMITS,
  type DataRecord,
  type QueryFilterNode
} from '@shared/query-dsl/query-dsl-types'

export interface YmdParts {
  year: number
  /** Zero-based month (0 = January). */
  monthIndex: number
  day: number
}

export interface CalendarDayCell {
  ymd: string
  year: number
  monthIndex: number
  day: number
  /** 0 = Sunday … 6 = Saturday in local time. */
  weekday: number
  inCurrentMonth: boolean
  isToday: boolean
}

export interface CalendarMonthGrid {
  cells: CalendarDayCell[]
  weekdays: string[]
  rangeStartYmd: string
  rangeEndYmd: string
}

export interface RecordCalendarDay {
  ymd: string
  /** Local `HH:mm`; only present for `datetime` fields. */
  timeLabel?: string
}

type CalendarDateFieldLike = Pick<CatalogField, 'fieldId' | 'fieldType'>

const MONDAY_WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const
const SUNDAY_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const
const YMD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const CALENDAR_GRID_CELL_COUNT = 42

function padTwo(value: number): string {
  return String(value).padStart(2, '0')
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
}

function daysInMonth(year: number, monthIndex: number): number {
  if (monthIndex === 1) {
    return isLeapYear(year) ? 29 : 28
  }
  if (monthIndex === 3 || monthIndex === 5 || monthIndex === 8 || monthIndex === 10) {
    return 30
  }
  return 31
}

/** Builds a local Date without the two-digit-year remapping of `new Date(year, ...)`. */
function makeLocalDate(
  year: number,
  monthIndex: number,
  day: number,
  hours = 12,
  minutes = 0,
  seconds = 0,
  milliseconds = 0
): Date {
  const date = new Date(2000, 0, 1, hours, minutes, seconds, milliseconds)
  date.setFullYear(year, monthIndex, day)
  return date
}

export function isCalendarDateField(
  field: Pick<CatalogField, 'fieldType'> | null | undefined
): boolean {
  return field?.fieldType === 'date' || field?.fieldType === 'datetime'
}

export function formatLocalYmd(year: number, monthIndex: number, day: number): string {
  return `${String(Math.trunc(year)).padStart(4, '0')}-${padTwo(monthIndex + 1)}-${padTwo(day)}`
}

export function parseYmdParts(ymd: string): YmdParts | null {
  const match = YMD_PATTERN.exec(ymd)
  if (!match) {
    return null
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month - 1)) {
    return null
  }
  return { year, monthIndex: month - 1, day }
}

export function shiftYmd(ymd: string, deltaDays: number): string {
  const parts = parseYmdParts(ymd)
  if (!parts) {
    return ymd
  }
  const shifted = makeLocalDate(parts.year, parts.monthIndex, parts.day + deltaDays)
  return formatLocalYmd(shifted.getFullYear(), shifted.getMonth(), shifted.getDate())
}

export function buildCalendarMonthGrid(
  year: number,
  monthIndex: number,
  weekStartsOn: CalendarWeekStartsOn,
  todayYmd: string
): CalendarMonthGrid {
  const firstDay = makeLocalDate(year, monthIndex, 1)
  const leadingOffset = (firstDay.getDay() - weekStartsOn + 7) % 7
  const cells: CalendarDayCell[] = []
  for (let index = 0; index < CALENDAR_GRID_CELL_COUNT; index += 1) {
    const date = makeLocalDate(year, monthIndex, 1 - leadingOffset + index)
    const cellYear = date.getFullYear()
    const cellMonth = date.getMonth()
    const cellDay = date.getDate()
    const ymd = formatLocalYmd(cellYear, cellMonth, cellDay)
    cells.push({
      ymd,
      year: cellYear,
      monthIndex: cellMonth,
      day: cellDay,
      weekday: date.getDay(),
      inCurrentMonth: cellYear === year && cellMonth === monthIndex,
      isToday: ymd === todayYmd
    })
  }
  return {
    cells,
    weekdays: [...(weekStartsOn === 0 ? SUNDAY_WEEKDAYS : MONDAY_WEEKDAYS)],
    rangeStartYmd: cells[0]?.ymd ?? formatLocalYmd(year, monthIndex, 1),
    rangeEndYmd: cells[cells.length - 1]?.ymd ?? formatLocalYmd(year, monthIndex, 1)
  }
}

function buildWindowPredicate(
  fieldId: string,
  operator: 'GTE' | 'LTE',
  type: 'DATE' | 'DATETIME',
  value: string
): QueryFilterNode {
  return {
    kind: 'predicate',
    fieldId,
    operator,
    value: { type, value }
  }
}

export function buildCalendarWindowFilter(
  dateField: CalendarDateFieldLike,
  rangeStartYmd: string,
  rangeEndYmd: string
): QueryFilterNode {
  if (dateField.fieldType === 'datetime') {
    // ISO datetimes are stored in UTC; a one-day buffer on both ends keeps local-edge events
    // inside the window regardless of the viewer timezone.
    return {
      kind: 'and',
      children: [
        buildWindowPredicate(
          dateField.fieldId,
          'GTE',
          'DATETIME',
          `${shiftYmd(rangeStartYmd, -1)}T00:00:00.000Z`
        ),
        buildWindowPredicate(
          dateField.fieldId,
          'LTE',
          'DATETIME',
          `${shiftYmd(rangeEndYmd, 1)}T23:59:59.999Z`
        )
      ]
    }
  }
  return {
    kind: 'and',
    children: [
      buildWindowPredicate(dateField.fieldId, 'GTE', 'DATE', rangeStartYmd),
      buildWindowPredicate(dateField.fieldId, 'LTE', 'DATE', rangeEndYmd)
    ]
  }
}

function simplifyCalendarFilter(node: QueryFilterNode): QueryFilterNode {
  if (node.kind === 'matchAll' || node.kind === 'predicate') {
    return node
  }
  const simplifiedChildren = node.children.map((child) => simplifyCalendarFilter(child))
  if (node.kind === 'or') {
    if (simplifiedChildren.length === 0) {
      return { kind: 'or', children: [] }
    }
    if (simplifiedChildren.length === 1) {
      return simplifiedChildren[0]!
    }
    return { kind: 'or', children: simplifiedChildren }
  }
  const flattened: QueryFilterNode[] = []
  for (const child of simplifiedChildren) {
    if (child.kind === 'matchAll') {
      continue
    }
    if (child.kind === 'and') {
      flattened.push(...child.children)
    } else {
      flattened.push(child)
    }
  }
  if (flattened.length === 0) {
    return { kind: 'matchAll' }
  }
  if (flattened.length === 1) {
    return flattened[0]!
  }
  return { kind: 'and', children: flattened }
}

function measureCalendarFilterBudget(node: QueryFilterNode): {
  nodes: number
  maxDepth: number
} {
  let nodes = 0
  let maxDepth = 0
  const stack: Array<{ node: QueryFilterNode; depth: number }> = [{ node, depth: 1 }]
  while (stack.length > 0) {
    const current = stack.pop() as { node: QueryFilterNode; depth: number }
    if (current.depth > maxDepth) {
      maxDepth = current.depth
    }
    nodes += 1
    if (current.node.kind === 'and' || current.node.kind === 'or') {
      for (const child of current.node.children) {
        stack.push({ node: child, depth: current.depth + 1 })
      }
    }
  }
  return { nodes, maxDepth }
}

export interface MergedCalendarWindowFilter {
  filter: QueryFilterNode
  windowApplied: boolean
}

export function mergeCalendarWindowFilterWithMeta(
  baseFilter: QueryFilterNode,
  windowFilter: QueryFilterNode
): MergedCalendarWindowFilter {
  const simplifiedBase = simplifyCalendarFilter(baseFilter)
  // An empty OR is always false; adding the window would only change its shape.
  if (simplifiedBase.kind === 'or' && simplifiedBase.children.length === 0) {
    return { filter: simplifiedBase, windowApplied: false }
  }
  const windowChildren =
    windowFilter.kind === 'and' ? windowFilter.children : [windowFilter]
  let candidate: QueryFilterNode
  if (simplifiedBase.kind === 'matchAll') {
    candidate = windowFilter
  } else if (simplifiedBase.kind === 'and') {
    // Flatten AND so the 42-day window never adds extra nesting depth.
    candidate = {
      kind: 'and',
      children: [...simplifiedBase.children, ...windowChildren]
    }
  } else {
    candidate = {
      kind: 'and',
      children: [simplifiedBase, ...windowChildren]
    }
  }
  const budget = measureCalendarFilterBudget(candidate)
  if (
    budget.nodes <= QUERY_DSL_LIMITS.maxFilterNodes &&
    budget.maxDepth <= QUERY_DSL_LIMITS.maxFilterDepth
  ) {
    return { filter: candidate, windowApplied: true }
  }
  // Keep the query valid even for near-limit filters; the calendar still buckets client-side.
  return { filter: simplifiedBase, windowApplied: false }
}

export function mergeCalendarWindowFilter(
  baseFilter: QueryFilterNode,
  windowFilter: QueryFilterNode
): QueryFilterNode {
  return mergeCalendarWindowFilterWithMeta(baseFilter, windowFilter).filter
}

export function extractRecordCalendarDay(
  record: DataRecord,
  dateField: CalendarDateFieldLike
): RecordCalendarDay | null {
  const rawValue = record.fields[dateField.fieldId]
  if (typeof rawValue !== 'string') {
    return null
  }
  const value = rawValue.trim()
  if (value.length === 0) {
    return null
  }
  if (dateField.fieldType === 'date') {
    // Never pass a pure YYYY-MM-DD string to `new Date(...)`: UTC parsing can shift the day.
    return parseYmdParts(value) ? { ymd: value } : null
  }
  if (dateField.fieldType === 'datetime') {
    const parsed = new Date(value)
    if (Number.isNaN(parsed.getTime())) {
      return null
    }
    return {
      ymd: formatLocalYmd(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()),
      timeLabel: `${padTwo(parsed.getHours())}:${padTwo(parsed.getMinutes())}`
    }
  }
  return null
}

export function shiftRecordDateValueToYmd(
  dateField: CalendarDateFieldLike,
  currentValue: unknown,
  targetYmd: string
): string {
  if (dateField.fieldType === 'date') {
    return targetYmd
  }
  const target = parseYmdParts(targetYmd)
  if (!target) {
    return typeof currentValue === 'string' ? currentValue : targetYmd
  }
  let hours = 9
  let minutes = 0
  let seconds = 0
  let milliseconds = 0
  if (typeof currentValue === 'string' && currentValue.trim().length > 0) {
    const parsed = new Date(currentValue)
    if (!Number.isNaN(parsed.getTime())) {
      hours = parsed.getHours()
      minutes = parsed.getMinutes()
      seconds = parsed.getSeconds()
      milliseconds = parsed.getMilliseconds()
    }
  }
  return makeLocalDate(
    target.year,
    target.monthIndex,
    target.day,
    hours,
    minutes,
    seconds,
    milliseconds
  ).toISOString()
}

export function buildCalendarCreateValue(
  dateField: CalendarDateFieldLike,
  targetYmd: string
): string {
  if (dateField.fieldType === 'date') {
    return targetYmd
  }
  const target = parseYmdParts(targetYmd)
  if (!target) {
    return targetYmd
  }
  return makeLocalDate(target.year, target.monthIndex, target.day, 9, 0, 0, 0).toISOString()
}

/**
 * Picks the event chip title field using the Kanban priority (short text first, then other
 * readable text formats, then a non-date scalar fallback) outside the calendar date field.
 */
export function resolveCalendarTitleField(
  fields: readonly CatalogField[],
  dateFieldId: string | null | undefined
): CatalogField | null {
  const candidates = fields.filter((field) => field.fieldId !== dateFieldId)
  for (const fieldType of ['short_text', 'long_text', 'url', 'email'] as const) {
    const textField = candidates.find((field) => field.fieldType === fieldType)
    if (textField) {
      return textField
    }
  }
  const nonDateDisplayable = candidates.find(
    (field) =>
      field.fieldType !== 'attachment' &&
      field.fieldType !== 'json' &&
      !isCalendarDateField(field)
  )
  if (nonDateDisplayable) {
    return nonDateDisplayable
  }
  const displayable = candidates.find(
    (field) => field.fieldType !== 'attachment' && field.fieldType !== 'json'
  )
  return displayable ?? candidates[0] ?? null
}
