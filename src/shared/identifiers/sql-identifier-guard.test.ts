import { describe, expect, it } from 'vitest'
import {
  assertValidLogicalId,
  generateEntityId,
  quoteSqliteIdentifier,
  toPhysicalColumnName,
  toPhysicalTableName
} from './sql-identifier-guard'

describe('sql-identifier-guard', () => {
  it('generates valid prefixed entity IDs and maps them to quoted SQLite identifiers', () => {
    const tableId = generateEntityId('tbl')
    const fieldId = generateEntityId('fld')
    expect(assertValidLogicalId(tableId)).toBe(tableId)
    expect(quoteSqliteIdentifier(toPhysicalTableName(tableId))).toMatch(/^"jtd_tbl__[0-9a-f]{16}"$/)
    expect(quoteSqliteIdentifier(toPhysicalColumnName(fieldId))).toMatch(/^"col_fld__[0-9a-f]{16}"$/)
  })

  it('prevents case-insensitive or hyphen/underscore collisions in physical identifiers', () => {
    expect(toPhysicalColumnName('fld_aB')).not.toBe(toPhysicalColumnName('fld_ab'))
    expect(toPhysicalColumnName('fld-a')).not.toBe(toPhysicalColumnName('fld_a'))
  })

  it('rejects SQL injection payloads in logical and physical identifiers', () => {
    const payloads = [
      '',
      'tbl_1; DROP TABLE jt_bases;--',
      'fld"name',
      '../etc/passwd',
      '_leading_underscore',
      'a'.repeat(65)
    ]
    for (const payload of payloads) {
      expect(() => assertValidLogicalId(payload)).toThrow()
      expect(() => toPhysicalTableName(payload)).toThrow()
      expect(() => quoteSqliteIdentifier(payload)).toThrow()
    }
  })
})
