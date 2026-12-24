import { beforeAll, describe, expect, it } from 'vitest'
import type { CatalogField, FieldDefinition, FieldType } from '@shared/catalog/catalog-types'
import type { DataRecord, QueryFilterNode } from '@shared/query-dsl/query-dsl-types'
import {
  buildCalendarCreateValue,
  buildCalendarMonthGrid,
  buildCalendarWindowFilter,
  extractRecordCalendarDay,
  formatLocalYmd,
  isCalendarDateField,
  mergeCalendarWindowFilter,
  parseYmdParts,
  resolveCalendarTitleField,
  shiftRecordDateValueToYmd,
  shiftYmd
} from './calendar-view-model'

type CompileRecordQuery = (
  tableId: string,
  request: { filter?: QueryFilterNode; limit?: number },
  fields: CatalogField[]
) => { sql: string; params: unknown[] }

let compileRecordQuery: CompileRecordQuery

beforeAll(async () => {
  // Keep the renderer tsconfig free of node-only main files while checking real backend budgets.
  const modulePath = '../../../main/table-engine/query-sql-compiler'
  const compiler = (await import(/* @vite-ignore */ modulePath)) as {
    compileRecordQuery: CompileRecordQuery
  }
  compileRecordQuery = compiler.compileRecordQuery
})

const now = '2026-01-01T00:00:00.000Z'

function field(
  fieldId: string,
  displayName: string,
  fieldType: FieldType,
  definition?: FieldDefinition
): CatalogField {
  return {
    fieldId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName,
    fieldType,
    ordinal: 0,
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

const dateField = field('fld_date', '截止日期', 'date', {
  type: 'date',
  config: {},
  nullable: true,
  defaultValue: null
})
const datetimeField = field('fld_datetime', '会议时间', 'datetime', {
  type: 'datetime',
  config: {},
  nullable: true,
  defaultValue: null
})
const filterField = field('fld_filter', '筛选', 'short_text')

function filterPredicate(index = 0): QueryFilterNode {
  return {
    kind: 'predicate',
    fieldId: filterField.fieldId,
    operator: 'EQ',
    value: { type: 'STRING', value: `value-${index}` }
  }
}

function filterBudget(node: QueryFilterNode): { nodes: number; maxDepth: number } {
  let nodes = 0
  let maxDepth = 0
  const stack: Array<{ node: QueryFilterNode; depth: number }> = [{ node, depth: 1 }]
  while (stack.length > 0) {
    const current = stack.pop() as { node: QueryFilterNode; depth: number }
    maxDepth = Math.max(maxDepth, current.depth)
    nodes += 1
    if (current.node.kind === 'and' || current.node.kind === 'or') {
      for (const child of current.node.children) {
        stack.push({ node: child, depth: current.depth + 1 })
      }
    }
  }
  return { nodes, maxDepth }
}

function record(id: string, fields: Record<string, unknown>): DataRecord {
  return {
    id,
    version: 1,
    fields,
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }
}

describe('calendar date helpers', () => {
  it('recognizes only date and datetime fields', () => {
    expect(isCalendarDateField(dateField)).toBe(true)
    expect(isCalendarDateField(datetimeField)).toBe(true)
    expect(isCalendarDateField(field('fld_text', '文本', 'short_text'))).toBe(false)
    expect(isCalendarDateField(null)).toBe(false)
  })

  it('formats, parses and shifts pure YYYY-MM-DD strings without timezone drift', () => {
    expect(formatLocalYmd(2024, 1, 29)).toBe('2024-02-29')
    expect(parseYmdParts('2024-02-29')).toEqual({
      year: 2024,
      monthIndex: 1,
      day: 29
    })
    expect(parseYmdParts('2025-02-29')).toBeNull()
    expect(parseYmdParts('2024-13-01')).toBeNull()
    expect(parseYmdParts('not-a-date')).toBeNull()
    expect(shiftYmd('2024-02-28', 1)).toBe('2024-02-29')
    expect(shiftYmd('2024-12-31', 1)).toBe('2025-01-01')
    expect(shiftYmd('2025-01-01', -1)).toBe('2024-12-31')
  })
})

describe('buildCalendarMonthGrid', () => {
  it('builds a fixed 6x7 leap-year February grid with Monday week start', () => {
    const grid = buildCalendarMonthGrid(2024, 1, 1, '2024-02-29')
    expect(grid.cells).toHaveLength(42)
    expect(grid.weekdays).toHaveLength(7)
    expect(grid.weekdays[0]).toBe('周一')
    expect(grid.weekdays[6]).toBe('周日')
    expect(grid.rangeStartYmd).toBe('2024-01-29')
    expect(grid.rangeEndYmd).toBe('2024-03-10')
    expect(grid.cells[0]?.ymd).toBe('2024-01-29')
    expect(grid.cells[0]?.inCurrentMonth).toBe(false)

    const leapDay = grid.cells.find((cell) => cell.ymd === '2024-02-29')
    expect(leapDay).toMatchObject({
      day: 29,
      monthIndex: 1,
      inCurrentMonth: true,
      isToday: true
    })
    expect(grid.cells.filter((cell) => cell.inCurrentMonth)).toHaveLength(29)
  })

  it('starts weeks on Sunday and spans year boundaries transparently', () => {
    const grid = buildCalendarMonthGrid(2026, 0, 0, '2026-01-01')
    expect(grid.weekdays[0]).toBe('周日')
    expect(grid.weekdays[6]).toBe('周六')
    expect(grid.rangeStartYmd).toBe('2025-12-28')
    expect(grid.cells.find((cell) => cell.ymd === '2026-01-01')).toMatchObject({
      inCurrentMonth: true,
      isToday: true
    })

    const december = buildCalendarMonthGrid(2025, 11, 1, '2025-12-15')
    expect(december.cells).toHaveLength(42)
    expect(december.rangeStartYmd.startsWith('2025-12')).toBe(true)
    expect(december.rangeEndYmd.startsWith('2026-01')).toBe(true)
  })
})

describe('calendar window filters', () => {
  it('builds inclusive DATE predicates for date fields', () => {
    expect(buildCalendarWindowFilter(dateField, '2024-01-29', '2024-03-10')).toEqual({
      kind: 'and',
      children: [
        {
          kind: 'predicate',
          fieldId: dateField.fieldId,
          operator: 'GTE',
          value: { type: 'DATE', value: '2024-01-29' }
        },
        {
          kind: 'predicate',
          fieldId: dateField.fieldId,
          operator: 'LTE',
          value: { type: 'DATE', value: '2024-03-10' }
        }
      ]
    })
  })

  it('adds a one-day UTC buffer on both sides for datetime fields', () => {
    expect(buildCalendarWindowFilter(datetimeField, '2024-02-01', '2024-02-29')).toEqual({
      kind: 'and',
      children: [
        {
          kind: 'predicate',
          fieldId: datetimeField.fieldId,
          operator: 'GTE',
          value: { type: 'DATETIME', value: '2024-01-31T00:00:00.000Z' }
        },
        {
          kind: 'predicate',
          fieldId: datetimeField.fieldId,
          operator: 'LTE',
          value: { type: 'DATETIME', value: '2024-03-01T23:59:59.999Z' }
        }
      ]
    })
  })

  it('merges the window filter with base filters without adding AND nesting depth', () => {
    const windowFilter = buildCalendarWindowFilter(dateField, '2024-02-01', '2024-02-29')
    expect(mergeCalendarWindowFilter({ kind: 'matchAll' }, windowFilter)).toBe(windowFilter)

    const predicate: QueryFilterNode = {
      kind: 'predicate',
      fieldId: 'fld_status',
      operator: 'EQ',
      value: { type: 'STRING', value: 'open' }
    }
    expect(mergeCalendarWindowFilter(predicate, windowFilter)).toEqual({
      kind: 'and',
      children: [predicate, ...(windowFilter.kind === 'and' ? windowFilter.children : [])]
    })

    const baseAnd: QueryFilterNode = {
      kind: 'and',
      children: [predicate]
    }
    expect(mergeCalendarWindowFilter(baseAnd, windowFilter)).toEqual({
      kind: 'and',
      children: [predicate, ...(windowFilter.kind === 'and' ? windowFilter.children : [])]
    })

    const baseSingleOr: QueryFilterNode = {
      kind: 'or',
      children: [predicate]
    }
    const mergedOr = mergeCalendarWindowFilter(baseSingleOr, windowFilter)
    expect(mergedOr.kind).toBe('and')
    if (mergedOr.kind === 'and') {
      expect(mergedOr.children).toHaveLength(3)
      expect(mergedOr.children[0]).toEqual(predicate)
    }
  })

  it('simplifies redundant nested AND groups so the window still merges within budget', () => {
    const windowFilter = buildCalendarWindowFilter(dateField, '2024-02-01', '2024-02-29')
    const groupSizes = [12, 12, 12, 9]
    let predicateIndex = 0
    const groups: QueryFilterNode[] = groupSizes.map((size) => {
      const children: QueryFilterNode[] = []
      for (let index = 0; index < size; index += 1) {
        children.push(filterPredicate(predicateIndex))
        predicateIndex += 1
      }
      return { kind: 'and', children }
    })
    const baseFilter: QueryFilterNode = { kind: 'and', children: groups }
    expect(filterBudget(baseFilter)).toEqual({ nodes: 50, maxDepth: 3 })

    const merged = mergeCalendarWindowFilter(baseFilter, windowFilter)
    expect(merged.kind).toBe('and')
    if (merged.kind === 'and') {
      expect(merged.children).toHaveLength(47)
      expect(merged.children.every((child) => child.kind === 'predicate')).toBe(true)
    }
    expect(filterBudget(merged)).toEqual({ nodes: 48, maxDepth: 2 })
    expect(() =>
      compileRecordQuery(
        'tbl_1',
        { filter: merged, limit: 500 },
        [filterField, dateField]
      )
    ).not.toThrow()
  })

  it('keeps an empty OR false without adding window predicates', () => {
    const windowFilter = buildCalendarWindowFilter(dateField, '2024-02-01', '2024-02-29')
    const merged = mergeCalendarWindowFilter({ kind: 'or', children: [] }, windowFilter)
    expect(merged).toEqual({ kind: 'or', children: [] })
    expect(merged.kind).toBe('or')
  })

  it('falls back to the simplified base filter when node or depth budgets would overflow', () => {
    const windowFilter = buildCalendarWindowFilter(dateField, '2024-02-01', '2024-02-29')
    const nearLimitChildren = Array.from({ length: 48 }, (_, index) =>
      filterPredicate(index)
    )
    const nearLimitFilter: QueryFilterNode = {
      kind: 'and',
      children: nearLimitChildren
    }
    expect(filterBudget(nearLimitFilter)).toEqual({ nodes: 49, maxDepth: 2 })
    const mergedNearLimit = mergeCalendarWindowFilter(nearLimitFilter, windowFilter)
    expect(filterBudget(mergedNearLimit).nodes).toBeLessThanOrEqual(50)
    expect(filterBudget(mergedNearLimit).maxDepth).toBeLessThanOrEqual(8)
    expect(mergedNearLimit).toEqual({
      kind: 'and',
      children: nearLimitChildren
    })
    expect(() =>
      compileRecordQuery(
        'tbl_1',
        { filter: mergedNearLimit, limit: 500 },
        [filterField, dateField]
      )
    ).not.toThrow()

    let depthEightOr: QueryFilterNode = filterPredicate(0)
    for (let level = 1; level <= 7; level += 1) {
      depthEightOr = {
        kind: 'or',
        children: [filterPredicate(level), depthEightOr]
      }
    }
    expect(filterBudget(depthEightOr).maxDepth).toBe(8)
    const mergedDepthEight = mergeCalendarWindowFilter(depthEightOr, windowFilter)
    expect(mergedDepthEight.kind).toBe('or')
    expect(filterBudget(mergedDepthEight).maxDepth).toBeLessThanOrEqual(8)
    expect(filterBudget(mergedDepthEight).nodes).toBeLessThanOrEqual(50)
    expect(() =>
      compileRecordQuery(
        'tbl_1',
        { filter: mergedDepthEight, limit: 500 },
        [filterField, dateField]
      )
    ).not.toThrow()
  })
})

describe('extractRecordCalendarDay', () => {
  it('reads pure date strings directly with zero timezone offset', () => {
    expect(
      extractRecordCalendarDay(record('rec_1', { fld_date: '2024-03-01' }), dateField)
    ).toEqual({ ymd: '2024-03-01' })
    expect(
      extractRecordCalendarDay(record('rec_2', { fld_date: '2024-02-30' }), dateField)
    ).toBeNull()
    expect(extractRecordCalendarDay(record('rec_3', { fld_date: null }), dateField)).toBeNull()
  })

  it('extracts local ymd and HH:mm for datetime values', () => {
    const localValue = new Date(2024, 1, 29, 8, 5, 30, 0).toISOString()
    expect(
      extractRecordCalendarDay(
        record('rec_1', { fld_datetime: localValue }),
        datetimeField
      )
    ).toEqual({ ymd: '2024-02-29', timeLabel: '08:05' })
    expect(
      extractRecordCalendarDay(
        record('rec_2', { fld_datetime: 'not-a-datetime' }),
        datetimeField
      )
    ).toBeNull()
  })
})

describe('calendar write values', () => {
  it('returns targetYmd directly for date fields', () => {
    expect(shiftRecordDateValueToYmd(dateField, '2024-01-01', '2024-02-03')).toBe(
      '2024-02-03'
    )
    expect(buildCalendarCreateValue(dateField, '2024-02-03')).toBe('2024-02-03')
  })

  it('preserves local time of day when moving a datetime event across days', () => {
    const current = new Date(2024, 0, 5, 14, 33, 45, 678).toISOString()
    const expected = new Date(2024, 0, 10, 14, 33, 45, 678).toISOString()
    expect(shiftRecordDateValueToYmd(datetimeField, current, '2024-01-10')).toBe(expected)
  })

  it('falls back to local 09:00 for unparseable datetime values and prefills 09:00 on create', () => {
    expect(shiftRecordDateValueToYmd(datetimeField, 'garbage', '2024-01-10')).toBe(
      new Date(2024, 0, 10, 9, 0, 0, 0).toISOString()
    )
    expect(buildCalendarCreateValue(datetimeField, '2024-01-10')).toBe(
      new Date(2024, 0, 10, 9, 0, 0, 0).toISOString()
    )
  })
})

describe('resolveCalendarTitleField', () => {
  it('prefers readable text outside the date field and avoids payload columns', () => {
    const attachment = field('fld_file', '附件', 'attachment', {
      type: 'attachment',
      config: {},
      nullable: true,
      defaultValue: null
    })
    const notes = field('fld_notes', '备注', 'long_text')
    const title = field('fld_title', '标题', 'short_text')
    const count = field('fld_count', '数量', 'integer')
    expect(
      resolveCalendarTitleField([attachment, dateField, notes, title], dateField.fieldId)
        ?.fieldId
    ).toBe(title.fieldId)
    expect(
      resolveCalendarTitleField([attachment, dateField, count], dateField.fieldId)?.fieldId
    ).toBe(count.fieldId)
    expect(resolveCalendarTitleField([dateField], dateField.fieldId)).toBeNull()
    expect(
      resolveCalendarTitleField([dateField, attachment], dateField.fieldId)?.fieldId
    ).toBe(attachment.fieldId)
  })
})
