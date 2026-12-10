import { describe, expect, it } from 'vitest'
import type { CatalogField, FieldType } from '@shared/catalog/catalog-types'
import type { ColumnSummaryResult } from '@shared/query-dsl/query-dsl-types'
import {
  columnSummaryLabel,
  formatColumnSummaryValue,
  summaryOpsForField
} from './column-summary-format'

const now = '2026-01-01T00:00:00.000Z'

function summaryField(fieldType: FieldType): CatalogField {
  return {
    fieldId: `fld_${fieldType}`,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName: fieldType,
    fieldType,
    ordinal: 0,
    unique: false,
    definition: { type: fieldType, config: {}, nullable: true, defaultValue: null },
    createdAt: now,
    updatedAt: now
  } as CatalogField
}

function result(
  fieldType: FieldType,
  op: ColumnSummaryResult['op'],
  value: ColumnSummaryResult['value']
): ColumnSummaryResult {
  return { fieldId: `fld_${fieldType}`, op, value }
}

describe('summaryOpsForField', () => {
  it('matches the backend per-type operator whitelist', () => {
    const universal = [
      'count_all',
      'count_filled',
      'count_empty',
      'percent_filled',
      'percent_empty',
      'count_unique'
    ]
    expect(summaryOpsForField('short_text')).toEqual(universal)
    expect(summaryOpsForField('multi_select')).toEqual(universal)
    expect(summaryOpsForField('integer')).toEqual([
      ...universal,
      'sum',
      'avg',
      'min',
      'max'
    ])
    expect(summaryOpsForField('decimal')).toEqual([
      ...universal,
      'sum',
      'avg',
      'min',
      'max'
    ])
    expect(summaryOpsForField('date')).toEqual([...universal, 'earliest', 'latest'])
    expect(summaryOpsForField('datetime')).toEqual([...universal, 'earliest', 'latest'])
    expect(summaryOpsForField('boolean')).toEqual([
      ...universal,
      'checked_count',
      'checked_percent'
    ])
  })
})

describe('columnSummaryLabel', () => {
  it('uses short Chinese labels', () => {
    expect(columnSummaryLabel('count_all')).toBe('总计')
    expect(columnSummaryLabel('count_filled')).toBe('已填')
    expect(columnSummaryLabel('count_empty')).toBe('空值')
    expect(columnSummaryLabel('percent_filled')).toBe('非空率')
    expect(columnSummaryLabel('percent_empty')).toBe('空值率')
    expect(columnSummaryLabel('count_unique')).toBe('去重')
    expect(columnSummaryLabel('sum')).toBe('求和')
    expect(columnSummaryLabel('avg')).toBe('均值')
    expect(columnSummaryLabel('min')).toBe('最小')
    expect(columnSummaryLabel('max')).toBe('最大')
    expect(columnSummaryLabel('earliest')).toBe('最早')
    expect(columnSummaryLabel('latest')).toBe('最晚')
    expect(columnSummaryLabel('checked_count')).toBe('已选')
    expect(columnSummaryLabel('checked_percent')).toBe('勾选率')
  })
})

describe('formatColumnSummaryValue', () => {
  it('formats counts with grouped digits and no decimals', () => {
    const field = summaryField('short_text')
    expect(formatColumnSummaryValue(field, result('short_text', 'count_all', 12345))).toBe(
      '12,345'
    )
    expect(formatColumnSummaryValue(field, result('short_text', 'count_filled', 0))).toBe('0')
  })

  it('formats the Phase 1 0–100 percentage scale', () => {
    const field = summaryField('integer')
    expect(
      formatColumnSummaryValue(field, result('integer', 'percent_filled', 86.5))
    ).toBe('86.5%')
    expect(
      formatColumnSummaryValue(field, result('integer', 'percent_empty', 0))
    ).toBe('0%')
    expect(
      formatColumnSummaryValue(field, result('boolean', 'checked_percent', 100))
    ).toBe('100%')
  })

  it('rounds floating-point noise for numeric aggregates', () => {
    const field = summaryField('decimal')
    expect(formatColumnSummaryValue(field, result('decimal', 'sum', 0.1 + 0.2))).toBe('0.3')
    expect(formatColumnSummaryValue(field, result('decimal', 'avg', 12.345))).toBe('12.345')
    expect(formatColumnSummaryValue(field, result('decimal', 'min', -3.5))).toBe('-3.5')
    expect(formatColumnSummaryValue(field, result('integer', 'max', 42))).toBe('42')
  })

  it('formats null aggregates as an em dash', () => {
    const field = summaryField('decimal')
    expect(formatColumnSummaryValue(field, result('decimal', 'sum', null))).toBe('—')
    expect(formatColumnSummaryValue(field, result('integer', 'avg', null))).toBe('—')
  })

  it('keeps date strings and cleans datetime strings', () => {
    const dateField = summaryField('date')
    expect(formatColumnSummaryValue(dateField, result('date', 'earliest', '2026-01-05'))).toBe(
      '2026-01-05'
    )
    const datetimeField = summaryField('datetime')
    expect(
      formatColumnSummaryValue(
        datetimeField,
        result('datetime', 'latest', '2026-01-05T08:30:00')
      )
    ).toBe('2026-01-05 08:30')
  })
})

describe('formatColumnSummaryValue large and non-finite aggregates', () => {
  it('formats a very large finite decimal without overflowing through a multiplier', () => {
    const field = summaryField('decimal')
    const formatted = formatColumnSummaryValue(
      field,
      result('decimal', 'sum', 1e305)
    )
    expect(formatted).not.toContain('∞')
    expect(formatted.replace(/,/g, '')).toBe('1' + '0'.repeat(305))
  })

  it('renders explicit non-finite strings as infinity glyphs', () => {
    const field = summaryField('decimal')
    expect(formatColumnSummaryValue(field, result('decimal', 'sum', 'Infinity'))).toBe('∞')
    expect(formatColumnSummaryValue(field, result('decimal', 'sum', '-Infinity'))).toBe('-∞')
    expect(formatColumnSummaryValue(field, result('decimal', 'avg', 'Infinity'))).toBe('∞')
    expect(formatColumnSummaryValue(field, result('decimal', 'max', '-Infinity'))).toBe('-∞')
  })

  it('keeps exact unsafe integers as strings instead of rounding them', () => {
    const field = summaryField('integer')
    expect(
      formatColumnSummaryValue(field, result('integer', 'sum', '9007199254740993'))
    ).toBe('9007199254740993')
    expect(
      formatColumnSummaryValue(field, result('integer', 'count_all', '9007199254740993'))
    ).toBe('9007199254740993')
  })

  it('never renders raw Infinity/NaN numbers as finite text', () => {
    const field = summaryField('decimal')
    expect(formatColumnSummaryValue(field, result('decimal', 'sum', Infinity))).toBe('∞')
    expect(formatColumnSummaryValue(field, result('decimal', 'sum', -Infinity))).toBe('-∞')
    expect(formatColumnSummaryValue(field, result('decimal', 'sum', Number.NaN))).toBe('—')
  })
})
