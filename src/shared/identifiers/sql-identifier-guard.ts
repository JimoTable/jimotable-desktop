import { randomBytes } from 'node:crypto'
import { JimoError } from '../errors/jimo-error'

const LOGICAL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const PHYSICAL_SQL_IDENTIFIER_PATTERN =
  /^(?:(?:jtd|col|jt|idx)_[a-z0-9_]{1,120}|_(?:id|version|created_at|updated_at|deleted_at))$/

export type EntityIdPrefix = 'base' | 'tbl' | 'fld' | 'rec' | 'view' | 'att'

export function generateEntityId(prefix: EntityIdPrefix): string {
  return `${prefix}_${randomBytes(8).toString('hex')}`
}

export function assertValidLogicalId(id: string, label = 'identifier'): string {
  if (typeof id !== 'string' || !LOGICAL_ID_PATTERN.test(id)) {
    throw new JimoError('INVALID_IDENTIFIER', `Invalid ${label}: ${String(id)}`)
  }
  return id
}

function normalizeForPhysicalSegment(logicalId: string): string {
  assertValidLogicalId(logicalId)
  // Encode uppercase and hyphens deterministically so distinct logical IDs never collide in SQLite's case-insensitive identifier namespace.
  let out = ''
  for (const ch of logicalId) {
    if (ch >= 'a' && ch <= 'z') {
      out += ch
    } else if (ch >= '0' && ch <= '9') {
      out += ch
    } else if (ch >= 'A' && ch <= 'Z') {
      out += `_u${ch.toLowerCase()}`
    } else if (ch === '-') {
      out += '_d'
    } else {
      out += '__'
    }
  }
  return out
}

export function toPhysicalTableName(tableId: string): string {
  const name = `jtd_${normalizeForPhysicalSegment(tableId)}`
  if (!PHYSICAL_SQL_IDENTIFIER_PATTERN.test(name)) {
    throw new JimoError('INVALID_IDENTIFIER', `Unsafe physical table identifier for ${tableId}`)
  }
  return name
}

export function toPhysicalColumnName(fieldId: string): string {
  const name = `col_${normalizeForPhysicalSegment(fieldId)}`
  if (!PHYSICAL_SQL_IDENTIFIER_PATTERN.test(name)) {
    throw new JimoError('INVALID_IDENTIFIER', `Unsafe physical column identifier for ${fieldId}`)
  }
  return name
}

export function quoteSqliteIdentifier(identifier: string): string {
  if (!PHYSICAL_SQL_IDENTIFIER_PATTERN.test(identifier)) {
    throw new JimoError('INVALID_IDENTIFIER', `Refusing to quote unsafe SQLite identifier: ${identifier}`)
  }
  return `"${identifier}"`
}
