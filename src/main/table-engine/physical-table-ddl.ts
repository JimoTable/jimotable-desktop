import { createHash } from 'node:crypto'
import type { FieldType } from '@shared/catalog/catalog-types'
import {
  quoteSqliteIdentifier,
  toPhysicalColumnName,
  toPhysicalTableName
} from '@shared/identifiers/sql-identifier-guard'
import type { SyncDatabase } from '../sqlite/sync-database'

export const SYSTEM_COLUMN_NAMES = {
  id: '_id',
  version: '_version',
  createdAt: '_created_at',
  updatedAt: '_updated_at',
  deletedAt: '_deleted_at'
} as const

const SYSTEM_COLUMN_DDL = `
  "_id" TEXT PRIMARY KEY,
  "_version" INTEGER NOT NULL DEFAULT 1,
  "_created_at" TEXT NOT NULL,
  "_updated_at" TEXT NOT NULL,
  "_deleted_at" TEXT
`

/** Maps a logical field type to the physical SQLite column type. */
export function physicalColumnType(fieldType: FieldType): 'INTEGER' | 'REAL' | 'TEXT' {
  switch (fieldType) {
    case 'integer':
    case 'boolean':
      return 'INTEGER'
    case 'decimal':
      return 'REAL'
    case 'short_text':
    case 'long_text':
    case 'date':
    case 'datetime':
    case 'single_select':
    case 'url':
    case 'email':
    case 'multi_select':
    case 'json':
    case 'relation':
    case 'attachment':
      return 'TEXT'
  }
}

export function physicalTableExists(db: SyncDatabase, tableId: string): boolean {
  const row = db.get<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    toPhysicalTableName(tableId)
  )
  return row !== undefined
}

export function createPhysicalTable(db: SyncDatabase, tableId: string): void {
  const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
  db.exec(`CREATE TABLE ${table} (${SYSTEM_COLUMN_DDL})`)
}

export function dropPhysicalTable(db: SyncDatabase, tableId: string): void {
  const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
  db.exec(`DROP TABLE IF EXISTS ${table}`)
}

export function addPhysicalFieldColumn(
  db: SyncDatabase,
  tableId: string,
  fieldId: string,
  fieldType: FieldType
): void {
  const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
  const column = quoteSqliteIdentifier(toPhysicalColumnName(fieldId))
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${physicalColumnType(fieldType)}`)
}

export function dropPhysicalFieldColumn(
  db: SyncDatabase,
  tableId: string,
  fieldId: string
): void {
  const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
  const column = quoteSqliteIdentifier(toPhysicalColumnName(fieldId))
  db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`)
}

/**
 * Hashes the logical pair so the index name stays inside the guard's 120-character budget
 * even when both normalized identifiers are long.
 */
export function uniqueFieldIndexName(tableId: string, fieldId: string): string {
  const digest = createHash('sha256').update(`${tableId}\u0000${fieldId}`).digest('hex').slice(0, 32)
  return `idx_uq_${digest}`
}

export function createUniqueFieldIndex(
  db: SyncDatabase,
  tableId: string,
  fieldId: string
): void {
  const index = quoteSqliteIdentifier(uniqueFieldIndexName(tableId, fieldId))
  const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
  const column = quoteSqliteIdentifier(toPhysicalColumnName(fieldId))
  // Partial index: soft-deleted rows must not block reusing the same unique value.
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS ${index} ON ${table} (${column}) WHERE "_deleted_at" IS NULL`
  )
}

export function dropUniqueFieldIndex(
  db: SyncDatabase,
  tableId: string,
  fieldId: string
): void {
  db.exec(`DROP INDEX IF EXISTS ${quoteSqliteIdentifier(uniqueFieldIndexName(tableId, fieldId))}`)
}
