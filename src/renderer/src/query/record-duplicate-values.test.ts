import { describe, expect, it } from 'vitest'
import type { CatalogField } from '@shared/catalog/catalog-types'
import {
  DUPLICATE_TEXT_MAX_LENGTH,
  allocateDuplicateTextValue,
  capLikeLookupPrefix,
  isDuplicateBlockingUniqueField,
  isDuplicateTextUniqueField,
  isNullableUniqueWithoutDefault,
  resolveDuplicateTextBase
} from './record-duplicate-values'

const now = '2026-01-01T00:00:00.000Z'

function textField(
  fieldId: string,
  fieldType: 'short_text' | 'long_text',
  options: {
    unique?: boolean
    nullable?: boolean
    defaultValue?: string | null
  } = {}
): CatalogField {
  return {
    fieldId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName: fieldId,
    fieldType,
    ordinal: 0,
    unique: options.unique ?? false,
    definition: {
      type: fieldType,
      config: {},
      nullable: options.nullable ?? true,
      defaultValue: options.defaultValue ?? null
    },
    createdAt: now,
    updatedAt: now
  }
}

function nonTextField(
  fieldId: string,
  fieldType: 'integer' | 'email' | 'boolean' | 'single_select',
  options: {
    unique?: boolean
    nullable?: boolean
    defaultValue?: unknown
  } = {}
): CatalogField {
  if (fieldType === 'single_select') {
    return {
      fieldId,
      baseId: 'base_1',
      tableId: 'tbl_1',
      displayName: fieldId,
      fieldType,
      ordinal: 0,
      unique: options.unique ?? false,
      definition: {
        type: 'single_select',
        config: {
          options: [{ key: 'ka', label: 'KA大客户', color: 'blue' }]
        },
        nullable: options.nullable ?? true,
        defaultValue: (options.defaultValue ?? null) as string | null
      },
      createdAt: now,
      updatedAt: now
    }
  }
  return {
    fieldId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName: fieldId,
    fieldType,
    ordinal: 0,
    unique: options.unique ?? false,
    definition: {
      type: fieldType,
      config: {},
      nullable: options.nullable ?? true,
      defaultValue: options.defaultValue ?? null
    },
    createdAt: now,
    updatedAt: now
  }
}

describe('record duplicate value classification', () => {
  it('separates nullable unique fields, auto-copy text fields and blocking non-text fields', () => {
    const nullableUnique = textField('fld_nullable', 'short_text', {
      unique: true,
      nullable: true,
      defaultValue: null
    })
    const requiredText = textField('fld_required', 'short_text', {
      unique: true,
      nullable: false,
      defaultValue: null
    })
    const defaultedText = textField('fld_default_text', 'long_text', {
      unique: true,
      nullable: true,
      defaultValue: 'AUTO'
    })
    const requiredInteger = nonTextField('fld_required_int', 'integer', {
      unique: true,
      nullable: false,
      defaultValue: null
    })
    const defaultedEmail = nonTextField('fld_default_email', 'email', {
      unique: true,
      nullable: true,
      defaultValue: 'owner@example.com'
    })
    const nonUniqueText = textField('fld_plain', 'short_text', {
      unique: false,
      nullable: false,
      defaultValue: null
    })

    expect(isNullableUniqueWithoutDefault(nullableUnique)).toBe(true)
    expect(isDuplicateTextUniqueField(nullableUnique)).toBe(false)
    expect(isDuplicateBlockingUniqueField(nullableUnique)).toBe(false)

    expect(isDuplicateTextUniqueField(requiredText)).toBe(true)
    expect(isDuplicateBlockingUniqueField(requiredText)).toBe(false)
    expect(isDuplicateTextUniqueField(defaultedText)).toBe(true)
    expect(isDuplicateBlockingUniqueField(defaultedText)).toBe(false)

    expect(isDuplicateTextUniqueField(requiredInteger)).toBe(false)
    expect(isDuplicateBlockingUniqueField(requiredInteger)).toBe(true)
    expect(isDuplicateBlockingUniqueField(defaultedEmail)).toBe(true)

    expect(isDuplicateTextUniqueField(nonUniqueText)).toBe(false)
    expect(isDuplicateBlockingUniqueField(nonUniqueText)).toBe(false)
    expect(isDuplicateBlockingUniqueField(defaultedText)).toBe(false)
  })
})

describe('record duplicate text value allocation', () => {
  const requiredShort = textField('fld_code', 'short_text', {
    unique: true,
    nullable: false,
    defaultValue: null
  })

  it('allocates -copy, -copy-2, -copy-3 in order and strips existing copy suffixes', () => {
    const used = new Set<string>(['KA-001'])
    const first = allocateDuplicateTextValue(requiredShort, 'KA-001', used)
    expect(first).toBe('KA-001-copy')
    used.add(first)
    expect(allocateDuplicateTextValue(requiredShort, 'KA-001', used)).toBe(
      'KA-001-copy-2'
    )
    used.add('KA-001-copy-2')
    expect(allocateDuplicateTextValue(requiredShort, 'KA-001', used)).toBe(
      'KA-001-copy-3'
    )
    expect(allocateDuplicateTextValue(requiredShort, 'KA-001-copy', used)).toBe(
      'KA-001-copy-3'
    )
    expect(allocateDuplicateTextValue(requiredShort, 'KA-001-copy-2', used)).toBe(
      'KA-001-copy-3'
    )
    expect(resolveDuplicateTextBase(requiredShort, 'KA-001-copy-2')).toMatchObject({
      base: 'KA-001',
      numberedFallback: false,
      queryPrefix: 'KA-001'
    })
  })

  it('uses the field default base when the original value is empty or null', () => {
    const defaulted = textField('fld_default', 'short_text', {
      unique: true,
      nullable: true,
      defaultValue: 'AUTO'
    })
    const used = new Set<string>(['AUTO'])
    const first = allocateDuplicateTextValue(defaulted, null, used)
    expect(first).toBe('AUTO-copy')
    used.add(first)
    expect(allocateDuplicateTextValue(defaulted, '', used)).toBe('AUTO-copy-2')
    expect(resolveDuplicateTextBase(defaulted, null)).toMatchObject({
      base: 'AUTO',
      numberedFallback: false,
      queryPrefix: 'AUTO'
    })
  })

  it('uses copy-1 fallback numbering when an empty value has no default', () => {
    const used = new Set<string>()
    expect(resolveDuplicateTextBase(requiredShort, null)).toMatchObject({
      base: 'copy',
      numberedFallback: true,
      queryPrefix: 'copy'
    })
    expect(allocateDuplicateTextValue(requiredShort, null, used)).toBe('copy-1')
    used.add('copy-1')
    expect(allocateDuplicateTextValue(requiredShort, '', used)).toBe('copy-2')
  })

  it('truncates the prefix so generated values fit the codec text limits', () => {
    const raw = 'x'.repeat(DUPLICATE_TEXT_MAX_LENGTH.short_text)
    const used = new Set<string>()
    const first = allocateDuplicateTextValue(requiredShort, raw, used)
    expect(first).toHaveLength(DUPLICATE_TEXT_MAX_LENGTH.short_text)
    expect(first.endsWith('-copy')).toBe(true)
    used.add(first)
    const second = allocateDuplicateTextValue(requiredShort, raw, used)
    expect(second).toHaveLength(DUPLICATE_TEXT_MAX_LENGTH.short_text)
    expect(second.endsWith('-copy-2')).toBe(true)
    const lookup = resolveDuplicateTextBase(requiredShort, raw)
    expect(lookup.queryPrefix.length).toBeLessThan(raw.length)
    expect(second.startsWith(lookup.queryPrefix)).toBe(true)

    const requiredLong = textField('fld_long', 'long_text', {
      unique: true,
      nullable: false,
      defaultValue: null
    })
    const longRaw = 'y'.repeat(DUPLICATE_TEXT_MAX_LENGTH.long_text)
    const longCopy = allocateDuplicateTextValue(requiredLong, longRaw, new Set())
    expect(longCopy).toHaveLength(DUPLICATE_TEXT_MAX_LENGTH.long_text)
    expect(longCopy.endsWith('-copy')).toBe(true)
  })
})

describe('record duplicate text LIKE lookup prefix capping', () => {
  const encoder = new TextEncoder()
  const escapeLike = (value: string): string =>
    value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')

  function escapedPatternBytes(prefix: string): number {
    return encoder.encode(`${escapeLike(prefix)}%`).length
  }

  function escapedPrefixBytes(prefix: string): number {
    return encoder.encode(escapeLike(prefix)).length
  }

  function hasLoneSurrogate(value: string): boolean {
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index)
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(index + 1)
        if (!(next >= 0xdc00 && next <= 0xdfff)) {
          return true
        }
        index += 1
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return true
      }
    }
    return false
  }

  it('caps 60,000+ ASCII prefixes strictly below the escaped UTF-8 budget', () => {
    const capped = capLikeLookupPrefix('a'.repeat(60_000))
    expect(capped.length).toBeGreaterThan(0)
    expect(capped.length).toBeLessThan(60_000)
    expect(escapedPrefixBytes(capped)).toBeLessThan(16_000)
    expect(escapedPatternBytes(capped)).toBeLessThanOrEqual(16_000)
  })

  it('caps CJK and emoji prefixes without splitting surrogate pairs', () => {
    const sources = [
      '中'.repeat(20_000),
      '😀'.repeat(20_000),
      'abc' + 'x'.repeat(15_995) + '😀日本語',
      'a' + '😀'.repeat(20_000)
    ]
    for (const source of sources) {
      const capped = capLikeLookupPrefix(source)
      expect(capped.length).toBeGreaterThan(0)
      expect(escapedPrefixBytes(capped)).toBeLessThan(16_000)
      expect(escapedPatternBytes(capped)).toBeLessThanOrEqual(16_000)
      expect(hasLoneSurrogate(capped)).toBe(false)
    }
  })

  it('counts LIKE escape expansion for prefixes dense with percent, underscore and backslash', () => {
    const sources = [
      '%'.repeat(60_000),
      '_'.repeat(60_000),
      '\\'.repeat(60_000),
      '%_\\'.repeat(20_000)
    ]
    for (const source of sources) {
      const capped = capLikeLookupPrefix(source)
      expect(capped.length).toBeGreaterThan(0)
      expect(capped.length).toBeLessThanOrEqual(8_000)
      expect(escapedPrefixBytes(capped)).toBeLessThan(16_000)
      expect(escapedPatternBytes(capped)).toBeLessThanOrEqual(16_000)
      expect(hasLoneSurrogate(capped)).toBe(false)
    }
  })

  it('respects custom byte caps and leaves short prefixes untouched', () => {
    expect(capLikeLookupPrefix('abcdef')).toBe('abcdef')
    expect(capLikeLookupPrefix('中文字符')).toBe('中文字符')
    expect(capLikeLookupPrefix('abcdef', 4)).toBe('abc')
    expect(capLikeLookupPrefix('%%%', 5)).toBe('%%')
    expect(capLikeLookupPrefix('😀😀', 5)).toBe('😀')
    expect(capLikeLookupPrefix('abc', 1)).toBe('')
  })

  it('caps only the STARTS_WITH lookup prefix while copy allocation keeps the full base', () => {
    const requiredLong = textField('fld_long_unique', 'long_text', {
      unique: true,
      nullable: false,
      defaultValue: null
    })
    const raw = 'x'.repeat(60_000)
    const lookup = resolveDuplicateTextBase(requiredLong, raw)
    expect(lookup.base).toBe(raw)
    expect(lookup.queryPrefix).toBe(capLikeLookupPrefix(raw))
    expect(escapedPrefixBytes(lookup.queryPrefix)).toBeLessThan(16_000)
    expect(escapedPatternBytes(lookup.queryPrefix)).toBeLessThanOrEqual(16_000)

    const copy = allocateDuplicateTextValue(requiredLong, raw, new Set())
    expect(copy).toBe(`${raw}-copy`)
    expect(copy.startsWith(lookup.queryPrefix)).toBe(true)
  })
})
