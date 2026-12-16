import { describe, expect, it } from 'vitest'
import type { CatalogField, FieldType, SelectOptionDefinition } from '@shared/catalog/catalog-types'
import {
  canClearFieldValue,
  parseClipboardValueForField,
  serializeCellForClipboard
} from './cell-clipboard-codec'

const now = '2026-01-01T00:00:00.000Z'

function makeField(
  fieldType: FieldType,
  options: {
    nullable?: boolean
    selectOptions?: SelectOptionDefinition[]
  } = {}
): CatalogField {
  const nullable = options.nullable ?? true
  const base = {
    fieldId: `fld_${fieldType}`,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName: fieldType,
    fieldType,
    ordinal: 0,
    unique: false,
    createdAt: now,
    updatedAt: now
  }
  if (fieldType === 'single_select' || fieldType === 'multi_select') {
    return {
      ...base,
      definition: {
        type: fieldType,
        config: { options: options.selectOptions ?? [] },
        nullable,
        defaultValue: null
      }
    }
  }
  if (fieldType === 'relation') {
    return {
      ...base,
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: 'tbl_2',
          labelFieldId: 'fld_label',
          onDelete: 'SET_NULL'
        },
        nullable,
        defaultValue: null
      }
    }
  }
  if (fieldType === 'attachment') {
    return {
      ...base,
      definition: { type: 'attachment', config: {}, nullable, defaultValue: null }
    }
  }
  return {
    ...base,
    definition: { type: fieldType, config: {}, nullable, defaultValue: null }
  } as CatalogField
}

describe('serializeCellForClipboard', () => {
  it('returns empty text for null and undefined', () => {
    const field = makeField('short_text')
    expect(serializeCellForClipboard(field, null)).toBe('')
    expect(serializeCellForClipboard(field, undefined)).toBe('')
  })

  it('serializes select values as labels with key fallback', () => {
    const options: SelectOptionDefinition[] = [
      { key: 'todo', label: '待处理', color: 'blue' },
      { key: 'done', label: '已完成', color: 'green' }
    ]
    const single = makeField('single_select', { selectOptions: options })
    const multi = makeField('multi_select', { selectOptions: options })
    expect(serializeCellForClipboard(single, 'todo')).toBe('待处理')
    expect(serializeCellForClipboard(single, 'unknown')).toBe('unknown')
    expect(serializeCellForClipboard(multi, ['todo', 'done'])).toBe('["todo","done"]')
    expect(serializeCellForClipboard(multi, ['todo', 'missing'])).toBe('["todo","missing"]')
  })

  it('serializes booleans, json, scalars, relation and attachment values', () => {
    expect(serializeCellForClipboard(makeField('boolean'), true)).toBe('true')
    expect(serializeCellForClipboard(makeField('boolean'), false)).toBe('false')
    expect(serializeCellForClipboard(makeField('json'), { a: 1 })).toBe('{"a":1}')
    expect(serializeCellForClipboard(makeField('integer'), 12)).toBe('12')
    expect(serializeCellForClipboard(makeField('decimal'), 1.5)).toBe('1.5')
    expect(serializeCellForClipboard(makeField('date'), '2026-01-02')).toBe('2026-01-02')
    expect(serializeCellForClipboard(makeField('url'), 'https://example.com')).toBe(
      'https://example.com'
    )
    expect(serializeCellForClipboard(makeField('email'), 'a@b.com')).toBe('a@b.com')
    expect(
      serializeCellForClipboard(makeField('relation'), [
        { recordId: 'rec_1', label: '张三' }
      ])
    ).toBe('张三')
    expect(
      serializeCellForClipboard(makeField('attachment'), [
        { attachmentId: 'att_1', fileName: 'a.pdf' }
      ])
    ).toBe('a.pdf')
  })
})

describe('parseClipboardValueForField', () => {
  it('rejects relation and attachment fields with Chinese errors', () => {
    const relation = parseClipboardValueForField(makeField('relation'), 'rec_1')
    expect(relation.ok).toBe(false)
    if (!relation.ok) {
      expect(relation.error).toContain('关联')
    }
    const attachment = parseClipboardValueForField(makeField('attachment'), 'att_1')
    expect(attachment.ok).toBe(false)
    if (!attachment.ok) {
      expect(attachment.error).toContain('附件')
    }
  })

  it('maps empty text to null only for nullable fields', () => {
    expect(parseClipboardValueForField(makeField('short_text', { nullable: true }), '  ')).toEqual({
      ok: true,
      value: null
    })
    const required = parseClipboardValueForField(
      makeField('short_text', { nullable: false }),
      ''
    )
    expect(required.ok).toBe(false)
    if (!required.ok) {
      expect(required.error).toContain('不能为空')
    }
  })

  it('parses integer and decimal strictly', () => {
    const integer = makeField('integer')
    expect(parseClipboardValueForField(integer, '-42')).toEqual({ ok: true, value: -42 })
    expect(parseClipboardValueForField(integer, '12.5').ok).toBe(false)
    expect(parseClipboardValueForField(integer, 'abc').ok).toBe(false)
    expect(parseClipboardValueForField(integer, '999999999999999999999').ok).toBe(false)

    const decimal = makeField('decimal')
    expect(parseClipboardValueForField(decimal, '3.14')).toEqual({ ok: true, value: 3.14 })
    expect(parseClipboardValueForField(decimal, '-0.5')).toEqual({ ok: true, value: -0.5 })
    expect(parseClipboardValueForField(decimal, '1e3')).toEqual({ ok: true, value: 1000 })
    expect(parseClipboardValueForField(decimal, 'Infinity').ok).toBe(false)
    expect(parseClipboardValueForField(decimal, 'NaN').ok).toBe(false)
  })

  it('parses boolean literals case-insensitively', () => {
    const boolean = makeField('boolean')
    for (const value of ['true', 'TRUE', '1', 'yes', '是']) {
      expect(parseClipboardValueForField(boolean, value)).toEqual({ ok: true, value: true })
    }
    for (const value of ['false', 'FALSE', '0', 'no', '否']) {
      expect(parseClipboardValueForField(boolean, value)).toEqual({ ok: true, value: false })
    }
    expect(parseClipboardValueForField(boolean, 'maybe').ok).toBe(false)
  })

  it('validates calendar dates, ISO datetimes, urls and emails', () => {
    const date = makeField('date')
    expect(parseClipboardValueForField(date, '2026-02-28')).toEqual({
      ok: true,
      value: '2026-02-28'
    })
    expect(parseClipboardValueForField(date, '2026-02-30').ok).toBe(false)
    expect(parseClipboardValueForField(date, '2026-1-1').ok).toBe(false)

    const datetime = makeField('datetime')
    expect(parseClipboardValueForField(datetime, '2026-01-01T10:30:00Z')).toEqual({
      ok: true,
      value: '2026-01-01T10:30:00Z'
    })
    expect(parseClipboardValueForField(datetime, '2026-01-01 10:30:00')).toEqual({
      ok: true,
      value: '2026-01-01 10:30:00'
    })
    expect(parseClipboardValueForField(datetime, 'not-a-date').ok).toBe(false)

    const url = makeField('url')
    expect(parseClipboardValueForField(url, 'https://example.com/a')).toEqual({
      ok: true,
      value: 'https://example.com/a'
    })
    expect(parseClipboardValueForField(url, 'ftp://example.com').ok).toBe(false)
    expect(parseClipboardValueForField(url, 'example.com').ok).toBe(false)

    const email = makeField('email')
    expect(parseClipboardValueForField(email, 'user@example.com')).toEqual({
      ok: true,
      value: 'user@example.com'
    })
    expect(parseClipboardValueForField(email, 'not-an-email').ok).toBe(false)
  })

  it('validates json and text fields', () => {
    const json = makeField('json')
    expect(parseClipboardValueForField(json, '{"a":1}')).toEqual({
      ok: true,
      value: { a: 1 }
    })
    expect(parseClipboardValueForField(json, '{bad').ok).toBe(false)
    expect(parseClipboardValueForField(makeField('short_text'), ' hello ')).toEqual({
      ok: true,
      value: 'hello'
    })
    expect(parseClipboardValueForField(makeField('long_text'), 'line1\nline2')).toEqual({
      ok: true,
      value: 'line1\nline2'
    })
  })

  it('matches single and multi select options by key or label and rejects unknowns', () => {
    const options: SelectOptionDefinition[] = [
      { key: 'todo', label: '待处理', color: 'blue' },
      { key: 'done', label: '已完成', color: 'green' }
    ]
    const single = makeField('single_select', { selectOptions: options })
    expect(parseClipboardValueForField(single, 'todo')).toEqual({ ok: true, value: 'todo' })
    expect(parseClipboardValueForField(single, '已完成')).toEqual({ ok: true, value: 'done' })
    expect(parseClipboardValueForField(single, 'DONE')).toEqual({ ok: true, value: 'done' })
    expect(parseClipboardValueForField(single, '进行中').ok).toBe(false)

    const multi = makeField('multi_select', { selectOptions: options })
    expect(parseClipboardValueForField(multi, 'todo，已完成')).toEqual({
      ok: true,
      value: ['todo', 'done']
    })
    expect(parseClipboardValueForField(multi, '["done", "待处理"]')).toEqual({
      ok: true,
      value: ['done', 'todo']
    })
    expect(parseClipboardValueForField(multi, 'todo, unknown').ok).toBe(false)
    expect(parseClipboardValueForField(multi, '[broken').ok).toBe(false)
  })
})

describe('lossless select clipboard round-trips', () => {
  const trickyOptions: SelectOptionDefinition[] = [
    { key: 'comma', label: 'A,B', color: 'blue' },
    { key: 'zhcomma', label: '甲，乙', color: 'green' },
    { key: 'bracket', label: '[重点]', color: 'orange' },
    { key: 'quote', label: '他说"好"', color: 'red' },
    { key: 'newline', label: '第一行\n第二行', color: 'gray' }
  ]

  it('round-trips labels with commas, Chinese commas, brackets, quotes and newlines', () => {
    const single = makeField('single_select', { selectOptions: trickyOptions })
    const multi = makeField('multi_select', { selectOptions: trickyOptions })
    for (const option of trickyOptions) {
      const serialized = serializeCellForClipboard(single, option.key)
      expect(parseClipboardValueForField(single, serialized)).toEqual({
        ok: true,
        value: option.key
      })
    }
    const keys = trickyOptions.map((option) => option.key)
    expect(parseClipboardValueForField(multi, serializeCellForClipboard(multi, keys))).toEqual({
      ok: true,
      value: keys
    })
    expect(parseClipboardValueForField(multi, '["A,B", "甲，乙", "[重点]"]')).toEqual({
      ok: true,
      value: ['comma', 'zhcomma', 'bracket']
    })
    expect(parseClipboardValueForField(multi, '"A,B","[重点]"')).toEqual({
      ok: true,
      value: ['comma', 'bracket']
    })
    const quotedQuote = '"他说""好""", [重点]'
    expect(parseClipboardValueForField(multi, quotedQuote)).toEqual({
      ok: true,
      value: ['quote', 'bracket']
    })
  })

  it('rejects malformed JSON arrays and unterminated CSV quotes without splitting fallbacks', () => {
    const multi = makeField('multi_select', { selectOptions: trickyOptions })
    for (const malformed of ['[broken', '["A,B", 1]', '["A,B"']) {
      expect(parseClipboardValueForField(multi, malformed).ok).toBe(false)
    }
    expect(parseClipboardValueForField(multi, '"A,B", C').ok).toBe(false)
  })

  it('rejects ambiguous duplicate labels while keys still round-trip', () => {
    const duplicateOptions: SelectOptionDefinition[] = [
      { key: 'k1', label: 'Same', color: 'blue' },
      { key: 'k2', label: 'Same', color: 'green' }
    ]
    const single = makeField('single_select', { selectOptions: duplicateOptions })
    const multi = makeField('multi_select', { selectOptions: duplicateOptions })
    expect(serializeCellForClipboard(single, 'k1')).toBe('k1')
    expect(parseClipboardValueForField(single, 'k1')).toEqual({ ok: true, value: 'k1' })
    expect(parseClipboardValueForField(single, 'k2')).toEqual({ ok: true, value: 'k2' })
    const ambiguous = parseClipboardValueForField(single, 'Same')
    expect(ambiguous.ok).toBe(false)
    if (!ambiguous.ok) {
      expect(ambiguous.error).toContain('重复')
    }
    expect(parseClipboardValueForField(single, 'same').ok).toBe(false)
    expect(parseClipboardValueForField(multi, 'Same, k2').ok).toBe(false)
    expect(parseClipboardValueForField(multi, serializeCellForClipboard(multi, ['k1', 'k2']))).toEqual({
      ok: true,
      value: ['k1', 'k2']
    })
  })

  it('prefers exact keys over colliding labels and serializes colliding labels as keys', () => {
    const collisionOptions: SelectOptionDefinition[] = [
      { key: 'a', label: 'b', color: 'blue' },
      { key: 'b', label: 'B', color: 'green' }
    ]
    const single = makeField('single_select', { selectOptions: collisionOptions })
    expect(parseClipboardValueForField(single, 'b')).toEqual({ ok: true, value: 'b' })
    expect(serializeCellForClipboard(single, 'a')).toBe('a')
    expect(parseClipboardValueForField(single, serializeCellForClipboard(single, 'a'))).toEqual({
      ok: true,
      value: 'a'
    })
    expect(serializeCellForClipboard(single, 'b')).toBe('B')
    expect(parseClipboardValueForField(single, 'B')).toEqual({ ok: true, value: 'b' })
  })
})

describe('whitespace-bearing select clipboard round-trips', () => {
  it('keeps single-select labels with trailing whitespace distinct from shorter labels', () => {
    const options: SelectOptionDefinition[] = [
      { key: 'a', label: 'B ', color: 'blue' },
      { key: 'b', label: 'B', color: 'green' }
    ]
    const single = makeField('single_select', { selectOptions: options })
    const copied = serializeCellForClipboard(single, 'a')
    expect(copied).toBe('a')
    expect(parseClipboardValueForField(single, copied)).toEqual({ ok: true, value: 'a' })
    expect(parseClipboardValueForField(single, 'B ')).toEqual({ ok: true, value: 'a' })
    expect(parseClipboardValueForField(single, 'B')).toEqual({ ok: true, value: 'b' })
    expect(
      parseClipboardValueForField(single, serializeCellForClipboard(single, 'b'))
    ).toEqual({ ok: true, value: 'b' })
  })

  it('round-trips padded keys in single and multi select', () => {
    const options: SelectOptionDefinition[] = [
      { key: ' k ', label: 'Padded', color: 'blue' },
      { key: 'k', label: 'Plain', color: 'green' }
    ]
    const single = makeField('single_select', { selectOptions: options })
    const multi = makeField('multi_select', { selectOptions: options })
    expect(
      parseClipboardValueForField(single, serializeCellForClipboard(single, ' k '))
    ).toEqual({ ok: true, value: ' k ' })
    expect(serializeCellForClipboard(multi, [' k '])).toBe('[" k "]')
    expect(
      parseClipboardValueForField(multi, serializeCellForClipboard(multi, [' k ']))
    ).toEqual({ ok: true, value: [' k '] })
    expect(parseClipboardValueForField(single, 'k')).toEqual({ ok: true, value: 'k' })
  })

  it('round-trips whitespace-only keys in single and multi select', () => {
    const options: SelectOptionDefinition[] = [
      { key: ' ', label: 'Blank', color: 'blue' },
      { key: 'k', label: 'Plain', color: 'green' }
    ]
    const single = makeField('single_select', { selectOptions: options })
    const multi = makeField('multi_select', { selectOptions: options })
    expect(
      parseClipboardValueForField(single, serializeCellForClipboard(single, ' '))
    ).toEqual({ ok: true, value: ' ' })
    expect(serializeCellForClipboard(multi, [' '])).toBe('[" "]')
    expect(
      parseClipboardValueForField(multi, serializeCellForClipboard(multi, [' ']))
    ).toEqual({ ok: true, value: [' '] })
    expect(parseClipboardValueForField(single, '')).toEqual({ ok: true, value: null })
  })
})

describe('canClearFieldValue', () => {
  it('allows nullable scalar and select fields but not relation/attachment or non-nullable fields', () => {
    expect(canClearFieldValue(makeField('short_text', { nullable: true }))).toBe(true)
    expect(canClearFieldValue(makeField('single_select', { nullable: true }))).toBe(true)
    expect(canClearFieldValue(makeField('short_text', { nullable: false }))).toBe(false)
    expect(canClearFieldValue(makeField('relation', { nullable: true }))).toBe(false)
    expect(canClearFieldValue(makeField('attachment', { nullable: true }))).toBe(false)
  })
})
