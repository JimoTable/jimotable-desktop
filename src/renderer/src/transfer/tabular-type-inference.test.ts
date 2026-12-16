import { describe, expect, it } from 'vitest'
import {
  CREATABLE_IMPORT_FIELD_TYPES,
  deriveTableNameFromFileName,
  inferColumnFieldType
} from './tabular-type-inference'

describe('CREATABLE_IMPORT_FIELD_TYPES', () => {
  it('contains all 12 non-relation/non-attachment field types', () => {
    expect(CREATABLE_IMPORT_FIELD_TYPES).toEqual([
      'short_text',
      'long_text',
      'integer',
      'decimal',
      'boolean',
      'date',
      'datetime',
      'single_select',
      'multi_select',
      'url',
      'email',
      'json'
    ])
  })
})

describe('inferColumnFieldType', () => {
  it('falls back to short_text when there are no non-empty values', () => {
    expect(inferColumnFieldType([])).toBe('short_text')
    expect(inferColumnFieldType(['', '   '])).toBe('short_text')
  })

  it('infers boolean literals without misclassifying numeric 0/1', () => {
    expect(inferColumnFieldType(['true', 'FALSE', 'yes', '否'])).toBe('boolean')
    expect(inferColumnFieldType(['是', '否'])).toBe('boolean')
    expect(inferColumnFieldType(['0', '1'])).toBe('integer')
  })

  it('infers strict integers and rejects leading-zero codes', () => {
    expect(inferColumnFieldType(['1', '-2', '003'])).toBe('short_text')
    expect(inferColumnFieldType(['0', '1', '-20'])).toBe('integer')
    expect(inferColumnFieldType(['00123'])).toBe('short_text')
    // Numbers beyond safe integer range are no longer inferred as integer (decimal fallback).
    expect(inferColumnFieldType(['999999999999999999999'])).toBe('decimal')
  })

  it('infers decimals including mixed integer/decimal columns', () => {
    expect(inferColumnFieldType(['1.5', '2'])).toBe('decimal')
    expect(inferColumnFieldType(['-0.5', '3.25'])).toBe('decimal')
    expect(inferColumnFieldType(['0012.3'])).toBe('short_text')
  })

  it('infers dates, datetimes, urls and emails', () => {
    expect(inferColumnFieldType(['2026-01-01', '2026-02-28'])).toBe('date')
    expect(inferColumnFieldType(['2026-02-30'])).toBe('short_text')
    expect(inferColumnFieldType(['2026-01-01T10:30:00Z', '2026-01-02 08:00:00'])).toBe('datetime')
    expect(inferColumnFieldType(['https://a.com', 'http://b.cn/x'])).toBe('url')
    expect(inferColumnFieldType(['a@b.com', 'c.d@e.cn'])).toBe('email')
  })

  it('falls back to long_text for multiline or long values and short_text otherwise', () => {
    expect(inferColumnFieldType(['line1\nline2'])).toBe('long_text')
    expect(inferColumnFieldType(['x'.repeat(121)])).toBe('long_text')
    expect(inferColumnFieldType(['苹果', '香蕉', '2026-01-01'])).toBe('short_text')
  })
})

describe('deriveTableNameFromFileName', () => {
  it('strips csv/xlsx extensions and trims the result', () => {
    expect(deriveTableNameFromFileName('订单数据.csv')).toBe('订单数据')
    expect(deriveTableNameFromFileName('  Report.XLSX ')).toBe('Report')
  })

  it('falls back to the default Chinese table name', () => {
    expect(deriveTableNameFromFileName('.csv')).toBe('导入数据表')
    expect(deriveTableNameFromFileName('   ')).toBe('导入数据表')
  })
})
