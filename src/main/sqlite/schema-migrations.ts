import { JimoError } from '@shared/errors/jimo-error'
import type { SyncDatabase } from './sync-database'

export const CATALOG_SCHEMA_VERSION = 1

const REQUIRED_CATALOG_COLUMNS: Record<string, readonly string[]> = {
  jt_bases: ['base_id', 'display_name', 'schema_version', 'created_at', 'updated_at'],
  jt_tables: [
    'table_id',
    'base_id',
    'display_name',
    'display_order',
    'schema_version',
    'deleted_at',
    'created_at',
    'updated_at'
  ],
  jt_fields: [
    'field_id',
    'table_id',
    'base_id',
    'display_name',
    'field_type',
    'ordinal',
    'is_unique',
    'definition_json',
    'created_at',
    'updated_at'
  ],
  jt_views: [
    'view_id',
    'base_id',
    'table_id',
    'display_name',
    'display_order',
    'is_default',
    'config_json',
    'created_at',
    'updated_at'
  ]
}

const CATALOG_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS jt_meta (
  meta_key TEXT PRIMARY KEY,
  meta_value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jt_bases (
  base_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jt_tables (
  table_id TEXT PRIMARY KEY,
  base_id TEXT NOT NULL REFERENCES jt_bases(base_id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  display_order INTEGER NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jt_tables_base ON jt_tables(base_id, display_order);

CREATE TABLE IF NOT EXISTS jt_fields (
  field_id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES jt_tables(table_id) ON DELETE CASCADE,
  base_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  field_type TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  is_unique INTEGER NOT NULL DEFAULT 0,
  definition_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jt_fields_table ON jt_fields(table_id, ordinal);

CREATE TABLE IF NOT EXISTS jt_views (
  view_id TEXT PRIMARY KEY,
  base_id TEXT NOT NULL,
  table_id TEXT NOT NULL REFERENCES jt_tables(table_id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  display_order INTEGER NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jt_views_table ON jt_views(table_id, display_order);

CREATE TABLE IF NOT EXISTS jt_attachments (
  attachment_id TEXT PRIMARY KEY,
  base_id TEXT NOT NULL,
  table_id TEXT NOT NULL,
  field_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jt_attachments_record
  ON jt_attachments(base_id, table_id, record_id);
`

/**
 * Validates a snapshot's catalog tables, columns and version before it is allowed to replace the
 * live workspace. Missing structure is an invalid import; a newer version is a storage conflict.
 */
export function assertCatalogSchemaCompatible(db: SyncDatabase): void {
  for (const [tableName, requiredColumns] of Object.entries(REQUIRED_CATALOG_COLUMNS)) {
    const columns = db.all<{ name: string }>(`PRAGMA table_info(${tableName})`)
    if (columns.length === 0) {
      throw new JimoError('IMPORT_INVALID', `Backup is missing required catalog table: ${tableName}`)
    }
    const present = new Set(columns.map((column) => column.name))
    const missing = requiredColumns.filter((column) => !present.has(column))
    if (missing.length > 0) {
      throw new JimoError(
        'IMPORT_INVALID',
        `Backup catalog table ${tableName} is missing required columns`,
        { tableName, missingColumns: missing }
      )
    }
  }

  const metaTable = db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'jt_meta'")
  if (!metaTable) {
    return
  }
  const metaColumns = db.all<{ name: string }>('PRAGMA table_info(jt_meta)')
  const metaColumnNames = new Set(metaColumns.map((column) => column.name))
  if (!metaColumnNames.has('meta_key') || !metaColumnNames.has('meta_value')) {
    throw new JimoError('IMPORT_INVALID', 'Backup jt_meta table is missing required columns')
  }
  const versionRow = db.get<{ meta_value: string }>(
    'SELECT meta_value FROM jt_meta WHERE meta_key = ?',
    'catalog_schema_version'
  )
  if (!versionRow) {
    return
  }
  const version = Number(versionRow.meta_value)
  if (!Number.isInteger(version) || version < 1) {
    throw new JimoError('IMPORT_INVALID', 'Backup catalog schema version is malformed', {
      value: versionRow.meta_value
    })
  }
  if (version > CATALOG_SCHEMA_VERSION) {
    throw new JimoError(
      'STORAGE_ERROR',
      `Catalog schema version ${version} is newer than supported version ${CATALOG_SCHEMA_VERSION}`
    )
  }
}

/** Idempotently creates the internal catalog tables and records the schema version. */
export function initializeCatalogSchema(db: SyncDatabase): void {
  db.transaction(() => {
    db.exec(CATALOG_SCHEMA_SQL)
    const attachmentColumns = db.all<{ name: string }>('PRAGMA table_info(jt_attachments)')
    if (!attachmentColumns.some((column) => column.name === 'storage_path')) {
      db.exec("ALTER TABLE jt_attachments ADD COLUMN storage_path TEXT NOT NULL DEFAULT ''")
    }
    const existing = db.get<{ meta_value: string }>(
      'SELECT meta_value FROM jt_meta WHERE meta_key = ?',
      'catalog_schema_version'
    )
    if (existing && Number(existing.meta_value) > CATALOG_SCHEMA_VERSION) {
      throw new JimoError(
        'STORAGE_ERROR',
        `Catalog schema version ${existing.meta_value} is newer than supported version ${CATALOG_SCHEMA_VERSION}`
      )
    }
    const now = new Date().toISOString()
    db.run(
      `INSERT INTO jt_meta (meta_key, meta_value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value, updated_at = excluded.updated_at`,
      'catalog_schema_version',
      String(CATALOG_SCHEMA_VERSION),
      now
    )
  })
}
