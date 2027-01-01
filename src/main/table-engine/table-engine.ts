import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type {
  BaseRecordSearchOptions,
  BaseRecordSearchResponse,
  BaseSchemaSnapshot,
  CatalogBase,
  CatalogField,
  CatalogTable,
  FieldDefinition,
  FieldType,
  NamedView,
  RecordBacklinkGroup,
  TabularFormat,
  TabularImportPreview,
  TabularImportRequest,
  TabularImportResult,
  TrashRecordItem,
  TrashTableItem
} from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import {
  quoteSqliteIdentifier,
  toPhysicalColumnName,
  toPhysicalTableName
} from '@shared/identifiers/sql-identifier-guard'
import type {
  CommitChangeSetRequest,
  CommitChangeSetResponse,
  DataRecord,
  RecordQueryRequest,
  RecordQueryResponse
} from '@shared/query-dsl/query-dsl-types'
import type {
  CreateBaseInput,
  CreateFieldInput,
  CreateTableInput,
  DuplicateTableInput,
  ExportTabularInput,
  ListRecordBacklinksOptions,
  ExportTabularOutput,
  SaveViewInput,
  UpdateBaseInput,
  UpdateFieldInput
} from '@shared/rpc/backend-rpc-contract'
import type {
  InstantiateStarterTemplateInput,
  InstantiateStarterTemplateResult,
  StarterTemplateSummary
} from '@shared/templates/starter-template-types'
import {
  assertCatalogSchemaCompatible,
  initializeCatalogSchema
} from '../sqlite/schema-migrations'
import { removeSqliteFileSet, SyncDatabase } from '../sqlite/sync-database'
import {
  instantiateStarterTemplate as instantiateStarterTemplateWithEngine,
  listStarterTemplateSummaries,
  type StarterTemplateInstantiatorOptions
} from '../templates/starter-template-instantiator'
import { CatalogStore } from './catalog-store'
import { BaseRecordSearchQuery } from './base-record-search-query'
import { assertFieldType, buildFieldDefinition } from './field-value-codec'
import { NamedViewStore } from './named-view-store'
import {
  physicalColumnType,
  physicalTableExists,
  SYSTEM_COLUMN_NAMES,
  uniqueFieldIndexName
} from './physical-table-ddl'
import { RecordBacklinkQuery } from './record-backlink-query'
import { RecordMutationGateway } from './record-mutation-gateway'
import { TabularFileTransferService } from './tabular-file-transfer'
import { TrashPurgeService } from './trash-purge-service'
import { buildViewBackedQuery } from './view-query-resolver'

interface BackupTableRow {
  table_id: string
  base_id: string
}

interface BackupFieldRow {
  field_id: string
  table_id: string
  base_id: string
  field_type: string
  is_unique: number | bigint
  definition_json: string
}

interface ParsedBackupField {
  row: BackupFieldRow
  fieldType: FieldType
  definition: FieldDefinition
}

const SYSTEM_COLUMN_TYPES: Record<string, string> = {
  [SYSTEM_COLUMN_NAMES.id]: 'TEXT',
  [SYSTEM_COLUMN_NAMES.version]: 'INTEGER',
  [SYSTEM_COLUMN_NAMES.createdAt]: 'TEXT',
  [SYSTEM_COLUMN_NAMES.updatedAt]: 'TEXT',
  [SYSTEM_COLUMN_NAMES.deletedAt]: 'TEXT'
}

function invalidBackup(message: string, details?: Record<string, unknown>): never {
  throw new JimoError('IMPORT_INVALID', message, details)
}

function normalizeIndexSql(sql: string): string {
  return sql
    .replace(/["'`[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function hasDeletedAtPartialPredicate(sql: string | null): boolean {
  if (!sql) {
    return false
  }
  const normalized = normalizeIndexSql(sql)
  const whereMarker = ' where '
  const whereIndex = normalized.lastIndexOf(whereMarker)
  if (whereIndex < 0) {
    return false
  }
  const predicate = normalized.slice(whereIndex + whereMarker.length).trim()
  return predicate === '_deleted_at is null' || predicate === '(_deleted_at is null)'
}

function matchesUniqueFieldIndex(
  db: SyncDatabase,
  index: { name: string; unique: number | bigint },
  columnName: string
): boolean {
  if (Number(index.unique) !== 1) {
    return false
  }
  let quotedIndex: string
  try {
    quotedIndex = quoteSqliteIdentifier(index.name)
  } catch {
    return false
  }
  const columns = db.all<{ name: string }>(`PRAGMA index_info(${quotedIndex})`)
  if (columns.length !== 1 || columns[0]?.name !== columnName) {
    return false
  }
  const sqlRow = db.get<{ sql: string | null }>(
    "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
    index.name
  )
  return hasDeletedAtPartialPredicate(sqlRow?.sql ?? null)
}

function assertUniqueFieldIndex(
  db: SyncDatabase,
  physicalTable: string,
  columnName: string,
  expectedIndexName: string
): void {
  const quotedTable = quoteSqliteIdentifier(physicalTable)
  const indexes = db.all<{ name: string; unique: number | bigint }>(
    `PRAGMA index_list(${quotedTable})`
  )
  const expected = indexes.find((index) => index.name === expectedIndexName)
  if (expected && matchesUniqueFieldIndex(db, expected, columnName)) {
    return
  }
  // A hand-built index with a different name is acceptable only with the same exact shape.
  for (const index of indexes) {
    if (index.name === expectedIndexName) {
      continue
    }
    if (matchesUniqueFieldIndex(db, index, columnName)) {
      return
    }
  }
  invalidBackup('Backup is missing a required unique index or it has an invalid definition', {
    physicalTable,
    columnName,
    expectedIndexName
  })
}

/**
 * Rejects backups whose catalog points at missing physical tables/columns, malformed field
 * definitions, dangling relation targets or absent unique indexes. Checked on the staging copy
 * before the live workspace is touched.
 */
function assertWorkspacePhysicalIntegrity(db: SyncDatabase): void {
  try {
    const tableRows = db.all<BackupTableRow>(
      'SELECT table_id, base_id FROM jt_tables ORDER BY table_id ASC'
    )
    const fieldRows = db.all<BackupFieldRow>(
      'SELECT field_id, table_id, base_id, field_type, is_unique, definition_json FROM jt_fields ORDER BY table_id ASC, ordinal ASC'
    )
    const tableIds = new Set(tableRows.map((row) => row.table_id))
    const tableBaseById = new Map(tableRows.map((row) => [row.table_id, row.base_id]))
    const fieldTableById = new Map(fieldRows.map((row) => [row.field_id, row.table_id]))
    const parsedFields: ParsedBackupField[] = []
    const fieldsByTable = new Map<string, BackupFieldRow[]>()

    for (const row of fieldRows) {
      if (!tableIds.has(row.table_id)) {
        invalidBackup('Backup field references a missing catalog table', {
          fieldId: row.field_id,
          tableId: row.table_id
        })
      }
      if (tableBaseById.get(row.table_id) !== row.base_id) {
        invalidBackup('Backup field base id does not match its table', {
          fieldId: row.field_id,
          tableId: row.table_id
        })
      }
      let fieldType: FieldType
      try {
        fieldType = assertFieldType(row.field_type)
      } catch {
        invalidBackup('Backup field has an unsupported field type', {
          fieldId: row.field_id,
          fieldType: row.field_type
        })
      }
      let parsedDefinition: unknown
      try {
        parsedDefinition = JSON.parse(row.definition_json)
      } catch {
        invalidBackup('Backup field definition is not valid JSON', { fieldId: row.field_id })
      }
      if (
        parsedDefinition === null ||
        typeof parsedDefinition !== 'object' ||
        Array.isArray(parsedDefinition)
      ) {
        invalidBackup('Backup field definition does not satisfy FieldDefinition', {
          fieldId: row.field_id
        })
      }
      const rawDefinition = parsedDefinition as Record<string, unknown>
      if (
        rawDefinition.type !== fieldType ||
        typeof rawDefinition.nullable !== 'boolean' ||
        !('defaultValue' in rawDefinition) ||
        rawDefinition.config === null ||
        typeof rawDefinition.config !== 'object' ||
        Array.isArray(rawDefinition.config)
      ) {
        invalidBackup('Backup field definition does not satisfy FieldDefinition', {
          fieldId: row.field_id
        })
      }
      let definition: FieldDefinition
      try {
        definition = buildFieldDefinition(fieldType, parsedDefinition as FieldDefinition)
      } catch {
        invalidBackup('Backup field definition does not satisfy FieldDefinition', {
          fieldId: row.field_id
        })
      }
      parsedFields.push({ row, fieldType, definition })
      const bucket = fieldsByTable.get(row.table_id)
      if (bucket) {
        bucket.push(row)
      } else {
        fieldsByTable.set(row.table_id, [row])
      }
    }

    for (const tableRow of tableRows) {
      let physicalTable: string
      try {
        physicalTable = toPhysicalTableName(tableRow.table_id)
      } catch {
        invalidBackup('Backup table id cannot map to a physical table', {
          tableId: tableRow.table_id
        })
      }
      if (!physicalTableExists(db, tableRow.table_id)) {
        invalidBackup('Backup catalog table has no physical table', {
          tableId: tableRow.table_id,
          physicalTable
        })
      }
      const columns = db.all<{ name: string; type: string }>(
        `PRAGMA table_info(${quoteSqliteIdentifier(physicalTable)})`
      )
      const columnTypes = new Map(columns.map((column) => [column.name, column.type]))
      for (const [systemColumn, expectedType] of Object.entries(SYSTEM_COLUMN_TYPES)) {
        if (!columnTypes.has(systemColumn)) {
          invalidBackup('Backup physical table is missing a system column', {
            tableId: tableRow.table_id,
            column: systemColumn
          })
        }
        if (String(columnTypes.get(systemColumn)).toUpperCase() !== expectedType) {
          invalidBackup('Backup physical table has a wrong system column type', {
            tableId: tableRow.table_id,
            column: systemColumn
          })
        }
      }
      for (const fieldRow of fieldsByTable.get(tableRow.table_id) ?? []) {
        let columnName: string
        try {
          columnName = toPhysicalColumnName(fieldRow.field_id)
        } catch {
          invalidBackup('Backup field id cannot map to a physical column', {
            fieldId: fieldRow.field_id
          })
        }
        if (!columnTypes.has(columnName)) {
          invalidBackup('Backup physical table is missing a field column', {
            tableId: tableRow.table_id,
            fieldId: fieldRow.field_id,
            column: columnName
          })
        }
        const fieldType = parsedFields.find((field) => field.row.field_id === fieldRow.field_id)
          ?.fieldType
        if (!fieldType) {
          invalidBackup('Backup field type could not be resolved', {
            fieldId: fieldRow.field_id
          })
        }
        const expectedType = physicalColumnType(fieldType)
        if (String(columnTypes.get(columnName)).toUpperCase() !== expectedType) {
          invalidBackup('Backup physical field column has the wrong type', {
            tableId: tableRow.table_id,
            fieldId: fieldRow.field_id,
            column: columnName
          })
        }
        if (Number(fieldRow.is_unique) === 1) {
          assertUniqueFieldIndex(
            db,
            physicalTable,
            columnName,
            uniqueFieldIndexName(tableRow.table_id, fieldRow.field_id)
          )
        }
      }
    }

    for (const parsed of parsedFields) {
      if (parsed.definition.type !== 'relation') {
        continue
      }
      const { targetTableId, labelFieldId } = parsed.definition.config
      if (!tableIds.has(targetTableId)) {
        invalidBackup('Backup relation references a missing target table', {
          fieldId: parsed.row.field_id,
          targetTableId
        })
      }
      if (tableBaseById.get(targetTableId) !== tableBaseById.get(parsed.row.table_id)) {
        invalidBackup('Backup relation crosses base boundaries', {
          fieldId: parsed.row.field_id,
          targetTableId
        })
      }
      if (fieldTableById.get(labelFieldId) !== targetTableId) {
        invalidBackup('Backup relation references a missing label field', {
          fieldId: parsed.row.field_id,
          targetTableId,
          labelFieldId
        })
      }
    }
  } catch (error) {
    if (error instanceof JimoError && error.code === 'IMPORT_INVALID') {
      throw error
    }
    throw new JimoError('IMPORT_INVALID', 'Backup catalog does not match its physical schema', {
      cause: error instanceof Error ? error.message : String(error)
    })
  }
}

export interface TableEngineOptions {
  /** Absolute or relative path to the SQLite database file. */
  databasePath: string
}

/**
 * Phase 1 facade over the synchronous SQLite catalog and record engine.
 * Methods are async so Phase 2 `BackendCore` can mount them directly on `JimoBackendApi`.
 */
export class TableEngine {
  readonly database: SyncDatabase
  readonly catalog: CatalogStore
  readonly namedViews: NamedViewStore
  readonly records: RecordMutationGateway
  readonly recordBacklinks: RecordBacklinkQuery
  readonly baseRecordSearch: BaseRecordSearchQuery
  readonly trash: TrashPurgeService
  readonly tabularTransfer: TabularFileTransferService

  constructor(options: TableEngineOptions | string) {
    const databasePath = typeof options === 'string' ? options : options?.databasePath
    if (!databasePath || typeof databasePath !== 'string') {
      throw new JimoError('STORAGE_ERROR', 'TableEngine requires a databasePath')
    }
    this.database = new SyncDatabase(databasePath)
    try {
      initializeCatalogSchema(this.database)
      this.catalog = new CatalogStore(this.database)
      this.namedViews = new NamedViewStore(this.database, this.catalog)
      this.records = new RecordMutationGateway(this.database, this.catalog)
      this.recordBacklinks = new RecordBacklinkQuery(this.database, this.catalog)
      this.baseRecordSearch = new BaseRecordSearchQuery(this.database, this.catalog)
      this.trash = new TrashPurgeService(this.database, this.catalog, this.records)
      this.tabularTransfer = new TabularFileTransferService(this)
    } catch (error) {
      // A constructor failure has no returned instance, so close the handle here.
      this.database.close()
      throw error
    }
  }

  close(): void {
    this.database.close()
  }

  get databasePath(): string {
    return this.database.databasePath
  }

  // Catalog
  async listBases(): Promise<CatalogBase[]> {
    return this.catalog.listBases()
  }

  async createBase(input: CreateBaseInput): Promise<CatalogBase> {
    return this.catalog.createBase(input.displayName)
  }

  async updateBase(input: UpdateBaseInput): Promise<CatalogBase> {
    return this.catalog.updateBase(input.baseId, input.displayName)
  }

  async deleteBase(baseId: string): Promise<void> {
    this.catalog.deleteBase(baseId)
  }

  async getBaseSchema(baseId: string): Promise<BaseSchemaSnapshot> {
    return this.catalog.getBaseSchema(baseId)
  }

  // Starter templates
  async listStarterTemplates(): Promise<StarterTemplateSummary[]> {
    return listStarterTemplateSummaries()
  }

  async instantiateStarterTemplate(
    input: InstantiateStarterTemplateInput,
    options: StarterTemplateInstantiatorOptions = {}
  ): Promise<InstantiateStarterTemplateResult> {
    return instantiateStarterTemplateWithEngine(this, input, options)
  }

  async createTable(input: CreateTableInput): Promise<CatalogTable> {
    return this.catalog.createTable(input)
  }

  async renameTable(baseId: string, tableId: string, displayName: string): Promise<CatalogTable> {
    return this.catalog.renameTable(baseId, tableId, displayName)
  }

  async reorderTable(
    baseId: string,
    tableId: string,
    targetOrder: number
  ): Promise<CatalogTable[]> {
    return this.catalog.reorderTable(baseId, tableId, targetOrder)
  }

  async duplicateTable(input: DuplicateTableInput): Promise<CatalogTable> {
    return this.catalog.duplicateTable(input)
  }

  async softDeleteTable(baseId: string, tableId: string): Promise<void> {
    this.catalog.softDeleteTable(baseId, tableId)
  }

  async restoreTable(baseId: string, tableId: string): Promise<CatalogTable> {
    return this.catalog.restoreTable(baseId, tableId)
  }

  async purgeTable(baseId: string, tableId: string): Promise<void> {
    this.catalog.purgeTable(baseId, tableId)
  }

  async createField(input: CreateFieldInput): Promise<CatalogField> {
    return this.catalog.createField(input)
  }

  async updateField(input: UpdateFieldInput): Promise<CatalogField> {
    return this.catalog.updateField(input)
  }

  async deleteField(baseId: string, tableId: string, fieldId: string): Promise<void> {
    this.catalog.deleteField(baseId, tableId, fieldId)
  }

  // Named views
  async listViews(baseId: string, tableId: string): Promise<NamedView[]> {
    return this.namedViews.listViews(baseId, tableId)
  }

  async saveView(input: SaveViewInput): Promise<NamedView> {
    return this.namedViews.saveView(input)
  }

  async deleteView(baseId: string, tableId: string, viewId: string): Promise<void> {
    this.namedViews.deleteView(baseId, tableId, viewId)
  }

  // Records & Query DSL
  /**
   * Resolves query.viewId against the saved view and live fields before the DSL compiler runs.
   * Without a viewId the original request is returned untouched.
   */
  resolveQueryRequest(
    baseId: string,
    tableId: string,
    query: RecordQueryRequest
  ): RecordQueryRequest {
    if (!query || typeof query !== 'object' || Array.isArray(query)) {
      return query
    }
    if (query.viewId === undefined) {
      return query
    }
    if (typeof query.viewId !== 'string' || query.viewId.trim().length === 0) {
      throw new JimoError('INVALID_PAYLOAD', 'viewId must be a non-empty string')
    }
    const view = this.namedViews.getView(baseId, tableId, query.viewId)
    const fields = this.catalog.listFields(tableId)
    return buildViewBackedQuery(view, fields, query)
  }

  async queryRecords(
    baseId: string,
    tableId: string,
    query: RecordQueryRequest
  ): Promise<RecordQueryResponse> {
    if (!query || typeof query !== 'object' || Array.isArray(query) || query.viewId === undefined) {
      return this.records.queryRecords(baseId, tableId, query)
    }
    const effectiveQuery = this.resolveQueryRequest(baseId, tableId, query)
    return this.records.queryRecords(baseId, tableId, effectiveQuery)
  }

  async getRecord(baseId: string, tableId: string, recordId: string): Promise<DataRecord> {
    return this.records.getRecord(baseId, tableId, recordId)
  }

  async listRecordBacklinks(
    baseId: string,
    tableId: string,
    recordId: string,
    options?: ListRecordBacklinksOptions
  ): Promise<RecordBacklinkGroup[]> {
    return this.recordBacklinks.listRecordBacklinks(baseId, tableId, recordId, options)
  }

  async searchBaseRecords(
    baseId: string,
    keyword: string,
    options?: BaseRecordSearchOptions
  ): Promise<BaseRecordSearchResponse> {
    return this.baseRecordSearch.searchBaseRecords(baseId, keyword, options)
  }

  async commitChangeSet(
    baseId: string,
    tableId: string,
    request: CommitChangeSetRequest
  ): Promise<CommitChangeSetResponse> {
    return this.records.commitChangeSet(baseId, tableId, request)
  }

  // Trash & Purge
  async listTrashTables(baseId: string): Promise<TrashTableItem[]> {
    return this.trash.listTrashTables(baseId)
  }

  async listTrashRecords(baseId: string, tableId?: string): Promise<TrashRecordItem[]> {
    return this.trash.listTrashRecords(baseId, tableId)
  }

  async purgeRecord(baseId: string, tableId: string, recordId: string): Promise<void> {
    this.trash.purgeRecord(baseId, tableId, recordId)
  }

  async emptyBaseTrash(
    baseId: string
  ): Promise<{ purgedTables: number; purgedRecords: number }> {
    return this.trash.emptyBaseTrash(baseId)
  }

  // Tabular import/export
  async previewTabularImport(
    format: TabularFormat,
    fileBytesBase64: string
  ): Promise<TabularImportPreview> {
    return this.tabularTransfer.preview(format, fileBytesBase64)
  }

  async executeTabularImport(input: TabularImportRequest): Promise<TabularImportResult> {
    return this.tabularTransfer.executeTabularImport(input)
  }

  async exportTabular(input: ExportTabularInput): Promise<ExportTabularOutput> {
    return this.tabularTransfer.exportTabular(input)
  }

  /**
   * Collects every attachment id referenced by an attachment column across all tables,
   * including soft-deleted tables and soft-deleted records. Corrupted values fail closed.
   */
  collectReferencedAttachmentIds(): Set<string> {
    const referenced = new Set<string>()
    const fieldRows = this.database.all<{ field_id: string; table_id: string }>(
      "SELECT field_id, table_id FROM jt_fields WHERE field_type = 'attachment'"
    )
    for (const row of fieldRows) {
      const physicalTable = toPhysicalTableName(row.table_id)
      const physicalColumn = toPhysicalColumnName(row.field_id)
      if (!physicalTableExists(this.database, row.table_id)) {
        throw new JimoError(
          'STORAGE_ERROR',
          'Attachment field references a missing physical table; refusing to purge attachments',
          { tableId: row.table_id, fieldId: row.field_id, physicalTable, physicalColumn }
        )
      }
      const quotedTable = quoteSqliteIdentifier(physicalTable)
      const quotedColumn = quoteSqliteIdentifier(physicalColumn)
      const columns = this.database.all<{ name: string }>(
        `PRAGMA table_info(${quotedTable})`
      )
      if (!columns.some((column) => column.name === physicalColumn)) {
        throw new JimoError(
          'STORAGE_ERROR',
          'Attachment field references a missing physical column; refusing to purge attachments',
          { tableId: row.table_id, fieldId: row.field_id, physicalTable, physicalColumn }
        )
      }
      const rows = this.database.all<{ raw_value: unknown }>(
        `SELECT ${quotedColumn} AS raw_value FROM ${quotedTable} WHERE ${quotedColumn} IS NOT NULL`
      )
      for (const valueRow of rows) {
        const rawValue = valueRow.raw_value
        if (typeof rawValue !== 'string') {
          throw new JimoError(
            'STORAGE_ERROR',
            'Attachment column contains a non-JSON value; refusing to purge attachments',
            { tableId: row.table_id, fieldId: row.field_id }
          )
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(rawValue)
        } catch (error) {
          throw new JimoError(
            'STORAGE_ERROR',
            'Attachment column contains corrupted JSON; refusing to purge attachments',
            {
              tableId: row.table_id,
              fieldId: row.field_id,
              cause: error instanceof Error ? error.message : String(error)
            }
          )
        }
        if (!Array.isArray(parsed)) {
          throw new JimoError(
            'STORAGE_ERROR',
            'Attachment column value must be an array; refusing to purge attachments',
            { tableId: row.table_id, fieldId: row.field_id }
          )
        }
        for (const element of parsed) {
          if (
            typeof element !== 'object' ||
            element === null ||
            Array.isArray(element) ||
            typeof (element as { attachmentId?: unknown }).attachmentId !== 'string' ||
            (element as { attachmentId: string }).attachmentId.length === 0
          ) {
            throw new JimoError(
              'STORAGE_ERROR',
              'Attachment column entry is malformed; refusing to purge attachments',
              { tableId: row.table_id, fieldId: row.field_id }
            )
          }
          referenced.add((element as { attachmentId: string }).attachmentId)
        }
      }
    }
    return referenced
  }

  /** Reclaims free SQLite pages; forwards to the shared connection wrapper. */
  vacuum(): void {
    this.database.vacuum()
  }

  // Workspace backup
  async exportBackup(destinationFilePath: string): Promise<{ exportedPath: string }> {
    if (!destinationFilePath || typeof destinationFilePath !== 'string') {
      throw new JimoError('STORAGE_ERROR', 'Backup destination path is required')
    }
    const target = resolve(destinationFilePath)
    if (
      this.databasePath !== ':memory:' &&
      resolve(this.databasePath) === target
    ) {
      throw new JimoError('STORAGE_ERROR', 'Backup destination must differ from the live database')
    }
    this.database.exportTo(target)
    return { exportedPath: target }
  }

  async importBackup(sourceFilePath: string): Promise<{ restoredBasesCount: number }> {
    if (!sourceFilePath || typeof sourceFilePath !== 'string') {
      throw new JimoError('STORAGE_ERROR', 'Backup source path is required')
    }
    const source = resolve(sourceFilePath)
    if (!existsSync(source)) {
      throw new JimoError('NOT_FOUND', `Backup file does not exist: ${source}`)
    }
    if (this.databasePath === ':memory:') {
      throw new JimoError('STORAGE_ERROR', 'Cannot import a backup into an in-memory database')
    }
    if (resolve(this.databasePath) === source) {
      throw new JimoError('STORAGE_ERROR', 'Backup source must differ from the live database')
    }
    const stagingPath = resolve(`${this.databasePath}.import-staging-${randomUUID()}`)
    try {
      // 1. Materialize one WAL-merged snapshot; the source may be a live writer.
      this.database.createSnapshotFrom(source, stagingPath)
      // 2. Validate integrity and catalog compatibility on the isolated snapshot.
      let staged: SyncDatabase | undefined
      try {
        staged = new SyncDatabase(stagingPath)
        if (String(staged.pragmaValue('integrity_check')) !== 'ok') {
          throw new JimoError('IMPORT_INVALID', 'Backup failed SQLite integrity check')
        }
        assertCatalogSchemaCompatible(staged)
        assertWorkspacePhysicalIntegrity(staged)
        initializeCatalogSchema(staged)
        staged.all('SELECT base_id FROM jt_bases LIMIT 1')
      } finally {
        staged?.close()
      }
      // 3. Only a fully validated snapshot may replace the live file, with safety rollback.
      let restoredBasesCount = 0
      this.database.importFrom(stagingPath, () => {
        assertCatalogSchemaCompatible(this.database)
        assertWorkspacePhysicalIntegrity(this.database)
        initializeCatalogSchema(this.database)
        restoredBasesCount = this.catalog.listBases().length
      })
      return { restoredBasesCount }
    } finally {
      removeSqliteFileSet(stagingPath)
    }
  }
}

export default TableEngine
