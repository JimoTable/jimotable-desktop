import {
  type BaseSchemaSnapshot,
  type CatalogBase,
  type CatalogField,
  type CatalogTable,
  type FieldDefinition,
  type NamedViewConfig,
  type FieldType
} from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import {
  assertValidLogicalId,
  generateEntityId,
  quoteSqliteIdentifier,
  toPhysicalColumnName,
  toPhysicalTableName
} from '@shared/identifiers/sql-identifier-guard'
import type {
  CreateFieldInput,
  CreateTableInput,
  DuplicateTableInput,
  UpdateFieldInput
} from '@shared/rpc/backend-rpc-contract'
import type { SyncDatabase, SyncDatabaseValue } from '../sqlite/sync-database'
import {
  assertFieldType,
  buildFieldDefinition,
  encodeFieldDefaultValue,
  getRelationConfig
} from './field-value-codec'
import { remapNamedViewConfigFieldIds } from './named-view-store'
import {
  addPhysicalFieldColumn,
  createPhysicalTable,
  createUniqueFieldIndex,
  dropPhysicalFieldColumn,
  dropPhysicalTable,
  dropUniqueFieldIndex
} from './physical-table-ddl'

interface BaseRow {
  base_id: string
  display_name: string
  schema_version: number | bigint
  created_at: string
  updated_at: string
}

interface TableRow {
  table_id: string
  base_id: string
  display_name: string
  display_order: number | bigint
  schema_version: number | bigint
  deleted_at: string | null
  created_at: string
  updated_at: string
}

interface FieldRow {
  field_id: string
  table_id: string
  base_id: string
  display_name: string
  field_type: string
  ordinal: number | bigint
  is_unique: number | bigint
  definition_json: string
  created_at: string
  updated_at: string
}

const MAX_DISPLAY_NAME_LENGTH = 120

/** Converts SQLite constraint failures into stable JimoError codes. */
export function mapSqliteConstraintError(error: unknown, context: string): never {
  if (error instanceof JimoError) {
    throw error
  }
  const message = error instanceof Error ? error.message : String(error)
  if (/UNIQUE constraint failed/i.test(message)) {
    throw new JimoError('UNIQUE_VIOLATION', `${context}: unique value already exists`, {
      cause: message
    })
  }
  if (/FOREIGN KEY constraint failed/i.test(message)) {
    throw new JimoError('INVALID_PAYLOAD', `${context}: referenced catalog row does not exist`, {
      cause: message
    })
  }
  throw new JimoError('STORAGE_ERROR', `${context}: ${message}`)
}

function nowIso(): string {
  return new Date().toISOString()
}

function serializeFieldDefinition(definition: FieldDefinition): string {
  try {
    return JSON.stringify(definition)
  } catch {
    throw new JimoError('INVALID_SCHEMA', 'Field definition must be JSON serializable')
  }
}

function assertDisplayName(displayName: unknown, label: string): string {
  if (typeof displayName !== 'string') {
    throw new JimoError('INVALID_PAYLOAD', `${label} must be a string`)
  }
  const trimmed = displayName.trim()
  if (trimmed.length === 0) {
    throw new JimoError('INVALID_PAYLOAD', `${label} must not be empty`)
  }
  if (trimmed.length > MAX_DISPLAY_NAME_LENGTH) {
    throw new JimoError('INVALID_PAYLOAD', `${label} exceeds ${MAX_DISPLAY_NAME_LENGTH} characters`)
  }
  return trimmed
}


function parseMigratedRelationIds(raw: SyncDatabaseValue, fieldId: string): string[] {
  if (typeof raw !== 'string') {
    throw new JimoError('INVALID_SCHEMA', 'Stored relation value is not valid JSON', { fieldId })
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
      return parsed
    }
  } catch {
    // A legacy SINGLE value is a bare record id, not JSON.
  }
  return [raw]
}

/** Owns the logical catalog rows and keeps the physical table DDL in sync. */
export class CatalogStore {
  constructor(private readonly db: SyncDatabase) {}

  listBases(): CatalogBase[] {
    const rows = this.db.all<BaseRow>(
      'SELECT * FROM jt_bases ORDER BY created_at ASC, base_id ASC'
    )
    return rows.map((row) => this.mapBase(row))
  }

  getBase(baseId: string): CatalogBase {
    assertValidLogicalId(baseId, 'base id')
    const row = this.db.get<BaseRow>('SELECT * FROM jt_bases WHERE base_id = ?', baseId)
    if (!row) {
      throw new JimoError('NOT_FOUND', `Base not found: ${baseId}`)
    }
    return this.mapBase(row)
  }

  createBase(displayName: string): CatalogBase {
    const name = assertDisplayName(displayName, 'Base display name')
    const baseId = generateEntityId('base')
    const now = nowIso()
    this.db.run(
      `INSERT INTO jt_bases (base_id, display_name, schema_version, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?)`,
      baseId,
      name,
      now,
      now
    )
    return this.getBase(baseId)
  }

  updateBase(baseId: string, displayName: string): CatalogBase {
    this.getBase(baseId)
    const name = assertDisplayName(displayName, 'Base display name')
    this.db.run('UPDATE jt_bases SET display_name = ?, updated_at = ? WHERE base_id = ?', name, nowIso(), baseId)
    return this.getBase(baseId)
  }

  deleteBase(baseId: string): void {
    this.getBase(baseId)
    this.db.transaction(() => {
      const tables = this.listTables(baseId, { includeDeleted: true })
      for (const table of tables) {
        dropPhysicalTable(this.db, table.tableId)
      }
      this.db.run('DELETE FROM jt_attachments WHERE base_id = ?', baseId)
      this.db.run('DELETE FROM jt_views WHERE base_id = ?', baseId)
      this.db.run('DELETE FROM jt_fields WHERE base_id = ?', baseId)
      this.db.run('DELETE FROM jt_tables WHERE base_id = ?', baseId)
      this.db.run('DELETE FROM jt_bases WHERE base_id = ?', baseId)
    })
  }

  getBaseSchema(baseId: string): BaseSchemaSnapshot {
    const base = this.getBase(baseId)
    const tables = this.listTables(baseId)
    const fieldsByTableId: Record<string, CatalogField[]> = {}
    for (const table of tables) {
      fieldsByTableId[table.tableId] = this.listFields(table.tableId)
    }
    return { base, tables, fieldsByTableId }
  }

  listTables(baseId: string, options: { includeDeleted?: boolean } = {}): CatalogTable[] {
    this.getBase(baseId)
    const sql =
      options.includeDeleted === true
        ? 'SELECT * FROM jt_tables WHERE base_id = ? ORDER BY display_order ASC, created_at ASC'
        : 'SELECT * FROM jt_tables WHERE base_id = ? AND deleted_at IS NULL ORDER BY display_order ASC, created_at ASC'
    return this.db.all<TableRow>(sql, baseId).map((row) => this.mapTable(row))
  }

  getTable(
    baseId: string,
    tableId: string,
    options: { includeDeleted?: boolean } = {}
  ): CatalogTable {
    assertValidLogicalId(baseId, 'base id')
    assertValidLogicalId(tableId, 'table id')
    const row = this.db.get<TableRow>(
      'SELECT * FROM jt_tables WHERE table_id = ? AND base_id = ?',
      tableId,
      baseId
    )
    if (!row || (row.deleted_at !== null && options.includeDeleted !== true)) {
      throw new JimoError('NOT_FOUND', `Table not found: ${tableId}`)
    }
    return this.mapTable(row)
  }

  createTable(input: CreateTableInput): CatalogTable {
    this.getBase(input.baseId)
    const displayName = assertDisplayName(input.displayName, 'Table display name')
    const initialFields = input.initialFields ?? []
    if (!Array.isArray(initialFields)) {
      throw new JimoError('INVALID_PAYLOAD', 'initialFields must be an array')
    }
    const tableId = generateEntityId('tbl')
    this.db.transaction(() => {
      const orderRow = this.db.get<{ next_order: number }>(
        'SELECT COALESCE(MAX(display_order), -1) + 1 AS next_order FROM jt_tables WHERE base_id = ?',
        input.baseId
      )
      const now = nowIso()
      this.db.run(
        `INSERT INTO jt_tables
          (table_id, base_id, display_name, display_order, schema_version, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, NULL, ?, ?)`,
        tableId,
        input.baseId,
        displayName,
        Number(orderRow?.next_order ?? 0),
        now,
        now
      )
      createPhysicalTable(this.db, tableId)
      this.bumpBaseVersion(input.baseId)
      for (const fieldInput of initialFields) {
        this.createField({
          baseId: input.baseId,
          tableId,
          displayName: fieldInput.displayName,
          fieldType: fieldInput.fieldType,
          unique: fieldInput.unique,
          definition: fieldInput.definition
        })
      }
    })
    return this.getTable(input.baseId, tableId)
  }

  renameTable(baseId: string, tableId: string, displayName: string): CatalogTable {
    this.getTable(baseId, tableId)
    const name = assertDisplayName(displayName, 'Table display name')
    this.db.transaction(() => {
      this.db.run(
        'UPDATE jt_tables SET display_name = ?, schema_version = schema_version + 1, updated_at = ? WHERE table_id = ?',
        name,
        nowIso(),
        tableId
      )
      this.bumpBaseVersion(baseId)
    })
    return this.getTable(baseId, tableId)
  }

  reorderTable(baseId: string, tableId: string, targetOrder: number): CatalogTable[] {
    this.getTable(baseId, tableId)
    if (typeof targetOrder !== 'number' || !Number.isInteger(targetOrder) || targetOrder < 0) {
      throw new JimoError('INVALID_PAYLOAD', 'targetOrder must be a non-negative integer')
    }
    this.db.transaction(() => {
      this.getTable(baseId, tableId)
      const active = this.listTables(baseId)
      const moving = active.find((table) => table.tableId === tableId)
      if (!moving) {
        throw new JimoError('NOT_FOUND', `Table not found: ${tableId}`)
      }
      const remaining = active.filter((table) => table.tableId !== tableId)
      const targetIndex = Math.min(targetOrder, remaining.length)
      remaining.splice(targetIndex, 0, moving)
      for (const [index, table] of remaining.entries()) {
        if (table.tableId === tableId) {
          this.db.run(
            'UPDATE jt_tables SET display_order = ?, updated_at = ? WHERE table_id = ?',
            index,
            nowIso(),
            tableId
          )
        } else {
          this.db.run(
            'UPDATE jt_tables SET display_order = ? WHERE table_id = ?',
            index,
            table.tableId
          )
        }
      }
      this.bumpBaseVersion(baseId)
    })
    return this.listTables(baseId)
  }

  duplicateTable(input: DuplicateTableInput): CatalogTable {
    this.getBase(input.baseId)
    const sourceTable = this.getTable(input.baseId, input.sourceTableId)
    const displayName = assertDisplayName(input.displayName, 'Table display name')
    if (input.includeRecords !== undefined && typeof input.includeRecords !== 'boolean') {
      throw new JimoError('INVALID_PAYLOAD', 'includeRecords must be a boolean')
    }
    const includeRecords = input.includeRecords === true
    const newTableId = generateEntityId('tbl')
    this.db.transaction(() => {
      const activeTables = this.listTables(input.baseId)
      const sourceIndex = activeTables.findIndex((table) => table.tableId === sourceTable.tableId)
      if (sourceIndex < 0) {
        throw new JimoError('NOT_FOUND', `Table not found: ${input.sourceTableId}`)
      }
      const sourceFields = this.listFields(sourceTable.tableId)
      const fieldIdMap = new Map(
        sourceFields.map((field) => [field.fieldId, generateEntityId('fld')])
      )
      // Validate cross-table relation targets before creating any physical structure so a
      // trashed target fails cleanly inside this transaction.
      for (const field of sourceFields) {
        const config = getRelationConfig(field)
        if (!config || config.targetTableId === sourceTable.tableId) {
          continue
        }
        let targetTable: CatalogTable
        try {
          targetTable = this.getTable(input.baseId, config.targetTableId, {
            includeDeleted: true
          })
        } catch {
          throw new JimoError(
            'INVALID_SCHEMA',
            `Relation target table does not exist: ${config.targetTableId}`,
            { sourceFieldId: field.fieldId, targetTableId: config.targetTableId }
          )
        }
        if (targetTable.deletedAt !== null) {
          throw new JimoError(
            'INVALID_SCHEMA',
            `Relation target table is in the trash: ${config.targetTableId}`,
            { sourceFieldId: field.fieldId, targetTableId: config.targetTableId }
          )
        }
      }

      const now = nowIso()
      const finalOrder = activeTables.map((table) => table.tableId)
      finalOrder.splice(sourceIndex + 1, 0, newTableId)
      this.db.run(
        `INSERT INTO jt_tables
          (table_id, base_id, display_name, display_order, schema_version, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, NULL, ?, ?)`,
        newTableId,
        input.baseId,
        displayName,
        sourceIndex + 1,
        now,
        now
      )
      createPhysicalTable(this.db, newTableId)
      for (const [index, tableId] of finalOrder.entries()) {
        this.db.run(
          'UPDATE jt_tables SET display_order = ? WHERE table_id = ?',
          index,
          tableId
        )
      }

      // Stage A/B share pre-generated ids so self-relations can reference fields regardless of
      // source ordinal. Columns are added before catalog rows; all rows exist before commit.
      for (const field of sourceFields) {
        const newFieldId = fieldIdMap.get(field.fieldId)!
        let definition: FieldDefinition = field.definition
        const config = getRelationConfig(field)
        if (config) {
          const selfRelation = config.targetTableId === sourceTable.tableId
          const targetTableId = selfRelation ? newTableId : config.targetTableId
          const labelFieldId = selfRelation
            ? (fieldIdMap.get(config.labelFieldId) ?? config.labelFieldId)
            : config.labelFieldId
          if (selfRelation && !fieldIdMap.has(config.labelFieldId)) {
            throw new JimoError(
              'INVALID_SCHEMA',
              `Relation label field does not exist on source table: ${config.labelFieldId}`,
              { sourceFieldId: field.fieldId, labelFieldId: config.labelFieldId }
            )
          }
          definition = buildFieldDefinition('relation', {
            type: 'relation',
            config: {
              ...config,
              targetTableId,
              labelFieldId
            },
            nullable: field.definition.type === 'relation' ? field.definition.nullable : true,
            defaultValue: null
          })
        }
        addPhysicalFieldColumn(this.db, newTableId, newFieldId, field.fieldType)
        this.db.run(
          `INSERT INTO jt_fields
            (field_id, table_id, base_id, display_name, field_type, ordinal, is_unique, definition_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          newFieldId,
          newTableId,
          input.baseId,
          field.displayName,
          field.fieldType,
          field.ordinal,
          field.unique ? 1 : 0,
          serializeFieldDefinition(definition),
          now,
          now
        )
        if (field.unique) {
          createUniqueFieldIndex(this.db, newTableId, newFieldId)
        }
      }

      const sourceViews = this.db.all<{
        view_id: string
        display_name: string
        display_order: number | bigint
        is_default: number | bigint
        config_json: string
      }>(
        `SELECT view_id, display_name, display_order, is_default, config_json
         FROM jt_views
         WHERE base_id = ? AND table_id = ?
         ORDER BY display_order ASC, created_at ASC`,
        input.baseId,
        sourceTable.tableId
      )
      for (const view of sourceViews) {
        let parsedConfig: unknown
        try {
          parsedConfig = JSON.parse(view.config_json)
        } catch {
          throw new JimoError('INVALID_SCHEMA', `Stored view config is corrupt: ${view.view_id}`)
        }
        if (parsedConfig === null || typeof parsedConfig !== 'object' || Array.isArray(parsedConfig)) {
          throw new JimoError('INVALID_SCHEMA', `Stored view config is corrupt: ${view.view_id}`)
        }
        const remapped = remapNamedViewConfigFieldIds(
          parsedConfig as NamedViewConfig,
          fieldIdMap
        )
        this.db.run(
          `INSERT INTO jt_views
            (view_id, base_id, table_id, display_name, display_order, is_default, config_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          generateEntityId('view'),
          input.baseId,
          newTableId,
          view.display_name,
          Number(view.display_order),
          Number(view.is_default) === 1 ? 1 : 0,
          JSON.stringify(remapped),
          now,
          now
        )
      }

      if (includeRecords) {
        const sourcePhysical = quoteSqliteIdentifier(toPhysicalTableName(sourceTable.tableId))
        const rows = this.db.all<Record<string, SyncDatabaseValue>>(
          `SELECT * FROM ${sourcePhysical}
           WHERE "_deleted_at" IS NULL
           ORDER BY "_created_at" ASC, "_id" ASC`
        )
        const recordIdMap = new Map(
          rows.map((row) => [String(row._id), generateEntityId('rec')])
        )
        const newPhysical = quoteSqliteIdentifier(toPhysicalTableName(newTableId))
        const sourceColumns = sourceFields.map((field) =>
          toPhysicalColumnName(field.fieldId)
        )
        const targetColumns = sourceFields.map((field) =>
          toPhysicalColumnName(fieldIdMap.get(field.fieldId)!)
        )
        const insertColumns = [
          '"_id"',
          '"_version"',
          '"_created_at"',
          '"_updated_at"',
          '"_deleted_at"',
          ...targetColumns.map((column) => quoteSqliteIdentifier(column))
        ]
        const placeholders = insertColumns.map(() => '?').join(', ')
        const selfRelationFields = sourceFields
          .map((field, index) => ({ field, index }))
          .filter(({ field }) => {
            const config = getRelationConfig(field)
            return config?.targetTableId === sourceTable.tableId
          })
        for (const row of rows) {
          const oldId = String(row._id)
          const newId = recordIdMap.get(oldId)
          if (!newId) {
            throw new JimoError('STORAGE_ERROR', `Missing copied record id for ${oldId}`)
          }
          const values: SyncDatabaseValue[] = [newId, 1, now, now, null]
          for (const sourceColumn of sourceColumns) {
            values.push(row[sourceColumn] ?? null)
          }
          for (const { field, index } of selfRelationFields) {
            const config = getRelationConfig(field)
            if (!config) {
              continue
            }
            const columnIndex = index
            const raw = values[5 + columnIndex]
            if (raw === null || raw === undefined) {
              values[5 + columnIndex] = null
              continue
            }
            if (config.cardinality === 'SINGLE') {
              values[5 + columnIndex] = recordIdMap.get(String(raw)) ?? null
              continue
            }
            let parsed: unknown
            try {
              parsed = JSON.parse(String(raw))
            } catch {
              values[5 + columnIndex] = null
              continue
            }
            if (!Array.isArray(parsed)) {
              values[5 + columnIndex] = null
              continue
            }
            const mapped: string[] = []
            for (const item of parsed) {
              if (typeof item !== 'string') {
                continue
              }
              const mappedId = recordIdMap.get(item)
              if (mappedId && !mapped.includes(mappedId)) {
                mapped.push(mappedId)
              }
            }
            values[5 + columnIndex] = JSON.stringify(mapped)
          }
          try {
            this.db.run(
              `INSERT INTO ${newPhysical} (${insertColumns.join(', ')}) VALUES (${placeholders})`,
              ...values
            )
          } catch (error) {
            mapSqliteConstraintError(error, `Duplicate record ${oldId}`)
          }
        }
      }

      this.bumpBaseVersion(input.baseId)
    })
    return this.getTable(input.baseId, newTableId)
  }

  softDeleteTable(baseId: string, tableId: string): void {
    this.getTable(baseId, tableId)
    this.assertNoInboundRelationTables(baseId, tableId, false)
    const now = nowIso()
    this.db.transaction(() => {
      this.db.run(
        `UPDATE jt_tables
         SET deleted_at = ?, schema_version = schema_version + 1, updated_at = ?
         WHERE table_id = ?`,
        now,
        now,
        tableId
      )
      this.bumpBaseVersion(baseId)
    })
  }

  restoreTable(baseId: string, tableId: string): CatalogTable {
    const table = this.getTable(baseId, tableId, { includeDeleted: true })
    if (table.deletedAt === null) {
      throw new JimoError('INVALID_PAYLOAD', `Table is not deleted: ${tableId}`)
    }
    this.db.transaction(() => {
      this.assertTableRelationsRestorable(baseId, tableId)
      this.db.run(
        `UPDATE jt_tables
         SET deleted_at = NULL, schema_version = schema_version + 1, updated_at = ?
         WHERE table_id = ?`,
        nowIso(),
        tableId
      )
      this.bumpBaseVersion(baseId)
    })
    return this.getTable(baseId, tableId)
  }

  purgeTable(baseId: string, tableId: string): void {
    this.getTable(baseId, tableId, { includeDeleted: true })
    this.assertNoInboundRelationTables(baseId, tableId, true)
    this.db.transaction(() => {
      dropPhysicalTable(this.db, tableId)
      this.db.run('DELETE FROM jt_attachments WHERE table_id = ?', tableId)
      this.db.run('DELETE FROM jt_views WHERE table_id = ?', tableId)
      this.db.run('DELETE FROM jt_fields WHERE table_id = ?', tableId)
      this.db.run('DELETE FROM jt_tables WHERE table_id = ?', tableId)
      this.bumpBaseVersion(baseId)
    })
  }

  listFields(tableId: string): CatalogField[] {
    assertValidLogicalId(tableId, 'table id')
    return this.db
      .all<FieldRow>(
        'SELECT * FROM jt_fields WHERE table_id = ? ORDER BY ordinal ASC, created_at ASC',
        tableId
      )
      .map((row) => this.mapField(row))
  }

  getField(baseId: string, tableId: string, fieldId: string): CatalogField {
    assertValidLogicalId(fieldId, 'field id')
    const row = this.db.get<FieldRow>(
      'SELECT * FROM jt_fields WHERE field_id = ? AND table_id = ? AND base_id = ?',
      fieldId,
      tableId,
      baseId
    )
    if (!row) {
      throw new JimoError('NOT_FOUND', `Field not found: ${fieldId}`)
    }
    return this.mapField(row)
  }

  listRelationFieldsForTarget(baseId: string, targetTableId: string): CatalogField[] {
    this.getBase(baseId)
    return this.db
      .all<FieldRow>(
        "SELECT * FROM jt_fields WHERE base_id = ? AND field_type = 'relation'",
        baseId
      )
      .map((row) => this.mapField(row))
      .filter((field) => getRelationConfig(field)?.targetTableId === targetTableId)
  }

  createField(input: CreateFieldInput): CatalogField {
    this.getTable(input.baseId, input.tableId)
    const displayName = assertDisplayName(input.displayName, 'Field display name')
    const fieldType = assertFieldType(input.fieldType)
    const definition = buildFieldDefinition(fieldType, input.definition)
    this.assertRelationTargets(input.baseId, definition)
    const fieldId = generateEntityId('fld')
    const defaultEncoded = encodeFieldDefaultValue(fieldType, definition)
    this.db.transaction(() => {
      const ordinalRow = this.db.get<{ next_ordinal: number }>(
        'SELECT COALESCE(MAX(ordinal), -1) + 1 AS next_ordinal FROM jt_fields WHERE table_id = ?',
        input.tableId
      )
      const physicalTable = quoteSqliteIdentifier(toPhysicalTableName(input.tableId))
      const countRow = this.db.get<{ total: number | bigint }>(
        `SELECT COUNT(*) AS total FROM ${physicalTable}`
      )
      const existingRecordCount = Number(countRow?.total ?? 0)
      if (existingRecordCount > 0 && defaultEncoded === null && !definition.nullable) {
        throw new JimoError(
          'INVALID_SCHEMA',
          `Cannot add non-nullable field ${displayName} without a default value while records exist`
        )
      }
      const now = nowIso()
      try {
        this.db.run(
          `INSERT INTO jt_fields
            (field_id, table_id, base_id, display_name, field_type, ordinal, is_unique, definition_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          fieldId,
          input.tableId,
          input.baseId,
          displayName,
          fieldType,
          Number(ordinalRow?.next_ordinal ?? 0),
          input.unique === true ? 1 : 0,
          serializeFieldDefinition(definition),
          now,
          now
        )
        addPhysicalFieldColumn(this.db, input.tableId, fieldId, fieldType)
        if (existingRecordCount > 0 && defaultEncoded !== null) {
          // Backfill includes soft-deleted rows so a later RESTORE still satisfies the schema.
          const column = quoteSqliteIdentifier(toPhysicalColumnName(fieldId))
          this.db.run(`UPDATE ${physicalTable} SET ${column} = ?`, defaultEncoded)
        }
        if (input.unique === true) {
          createUniqueFieldIndex(this.db, input.tableId, fieldId)
        }
      } catch (error) {
        mapSqliteConstraintError(error, `Create field ${fieldId}`)
      }
      this.bumpTableVersion(input.tableId)
      this.bumpBaseVersion(input.baseId)
    })
    return this.getField(input.baseId, input.tableId, fieldId)
  }

  updateField(input: UpdateFieldInput): CatalogField {
    this.getTable(input.baseId, input.tableId)
    const existing = this.getField(input.baseId, input.tableId, input.fieldId)
    const displayName =
      input.displayName === undefined
        ? existing.displayName
        : assertDisplayName(input.displayName, 'Field display name')
    const requestedOrdinal =
      input.ordinal === undefined ? existing.ordinal : this.assertOrdinal(input.ordinal)
    const unique = input.unique === undefined ? existing.unique : input.unique === true
    const definition =
      input.definition === undefined
        ? existing.definition
        : buildFieldDefinition(existing.fieldType, input.definition)
    if (input.definition !== undefined) {
      this.assertRelationTargets(input.baseId, definition)
      this.assertRelationTargetUnchanged(existing, definition)
    }
    let ordinal = requestedOrdinal
    this.db.transaction(() => {
      if (input.definition !== undefined) {
        try {
          this.migrateRelationDefinition(
            input.tableId,
            input.fieldId,
            existing.definition,
            definition
          )
        } catch (error) {
          mapSqliteConstraintError(error, `Update field ${input.fieldId}`)
        }
      }
      if (input.ordinal !== undefined) {
        ordinal = this.reorderFields(input.tableId, input.fieldId, requestedOrdinal)
      }
      try {
        if (unique && !existing.unique) {
          createUniqueFieldIndex(this.db, input.tableId, input.fieldId)
        } else if (!unique && existing.unique) {
          dropUniqueFieldIndex(this.db, input.tableId, input.fieldId)
        }
        this.db.run(
          `UPDATE jt_fields
           SET display_name = ?, ordinal = ?, is_unique = ?, definition_json = ?, updated_at = ?
           WHERE field_id = ?`,
          displayName,
          ordinal,
          unique ? 1 : 0,
          serializeFieldDefinition(definition),
          nowIso(),
          input.fieldId
        )
      } catch (error) {
        mapSqliteConstraintError(error, `Update field ${input.fieldId}`)
      }
      this.bumpTableVersion(input.tableId)
      this.bumpBaseVersion(input.baseId)
    })
    return this.getField(input.baseId, input.tableId, input.fieldId)
  }

  deleteField(baseId: string, tableId: string, fieldId: string): void {
    this.getTable(baseId, tableId)
    const field = this.getField(baseId, tableId, fieldId)
    this.assertNoRelationLabelDependency(baseId, fieldId)
    this.db.transaction(() => {
      if (field.unique) {
        dropUniqueFieldIndex(this.db, tableId, fieldId)
      }
      dropPhysicalFieldColumn(this.db, tableId, fieldId)
      this.db.run('DELETE FROM jt_fields WHERE field_id = ?', fieldId)
      this.bumpTableVersion(tableId)
      this.bumpBaseVersion(baseId)
    })
  }

  private assertNoInboundRelationTables(
    baseId: string,
    tableId: string,
    includeDeletedSourceTables: boolean
  ): void {
    for (const field of this.listRelationFieldsForTarget(baseId, tableId)) {
      if (field.tableId === tableId) {
        continue
      }
      const sourceTable = this.getTable(baseId, field.tableId, { includeDeleted: true })
      if (!includeDeletedSourceTables && sourceTable.deletedAt !== null) {
        continue
      }
      throw new JimoError(
        'RELATION_RESTRICTED',
        `Table ${tableId} is still referenced by relation field ${field.tableId}.${field.fieldId}`,
        {
          targetTableId: tableId,
          referencingTableId: field.tableId,
          fieldId: field.fieldId
        }
      )
    }
  }

  private assertNoRelationLabelDependency(baseId: string, labelFieldId: string): void {
    for (const field of this.listAllFieldsInBase(baseId)) {
      if (field.fieldId === labelFieldId) {
        continue
      }
      const config = getRelationConfig(field)
      if (config?.labelFieldId === labelFieldId) {
        throw new JimoError(
          'RELATION_RESTRICTED',
          `Field ${labelFieldId} is used as a relation label by ${field.tableId}.${field.fieldId}`,
          {
            labelFieldId,
            referencingTableId: field.tableId,
            fieldId: field.fieldId
          }
        )
      }
    }
  }

  private listAllFieldsInBase(baseId: string): CatalogField[] {
    this.getBase(baseId)
    return this.db
      .all<FieldRow>(
        'SELECT * FROM jt_fields WHERE base_id = ? ORDER BY table_id ASC, ordinal ASC',
        baseId
      )
      .map((row) => this.mapField(row))
  }

  private assertRelationTargetUnchanged(
    existing: CatalogField,
    definition: FieldDefinition
  ): void {
    if (existing.definition.type !== 'relation' || definition.type !== 'relation') {
      return
    }
    if (existing.definition.config.targetTableId !== definition.config.targetTableId) {
      throw new JimoError(
        'INVALID_SCHEMA',
        'Changing relation.targetTableId on an existing field is not supported',
        { fieldId: existing.fieldId }
      )
    }
  }

  private migrateRelationDefinition(
    tableId: string,
    fieldId: string,
    previous: FieldDefinition,
    next: FieldDefinition
  ): void {
    if (previous.type !== 'relation' || next.type !== 'relation') {
      return
    }
    if (previous.config.cardinality === next.config.cardinality) {
      return
    }
    const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
    const columnName = toPhysicalColumnName(fieldId)
    const column = quoteSqliteIdentifier(columnName)
    const rows = this.db.all<{ _id: string; relation_value: SyncDatabaseValue }>(
      `SELECT "_id", ${column} AS relation_value FROM ${table}`
    )
    for (const row of rows) {
      const raw = row.relation_value
      if (raw === null || raw === undefined) {
        if (!next.nullable) {
          throw new JimoError(
            'INVALID_SCHEMA',
            `Cannot convert relation cardinality while record ${row._id} has a null value`
          )
        }
        continue
      }
      if (previous.config.cardinality === 'SINGLE') {
        const ids = parseMigratedRelationIds(raw, fieldId)
        this.db.run(
          `UPDATE ${table} SET ${column} = ? WHERE "_id" = ?`,
          JSON.stringify(ids),
          row._id
        )
        continue
      }
      const ids = parseMigratedRelationIds(raw, fieldId)
      if (ids.length > 1) {
        throw new JimoError(
          'INVALID_SCHEMA',
          `Cannot convert relation to SINGLE while record ${row._id} has multiple targets`,
          { recordId: row._id, targetRecordIds: ids }
        )
      }
      if (ids.length === 0 && !next.nullable) {
        throw new JimoError(
          'INVALID_SCHEMA',
          `Cannot convert relation to SINGLE because record ${row._id} has no target and is non-nullable`
        )
      }
      this.db.run(
        `UPDATE ${table} SET ${column} = ? WHERE "_id" = ?`,
        ids.length === 0 ? null : ids[0],
        row._id
      )
    }
  }

  /** A restored table must not expose relation fields whose target is still in the trash. */
  private assertTableRelationsRestorable(baseId: string, tableId: string): void {
    for (const field of this.listFields(tableId)) {
      const config = getRelationConfig(field)
      if (!config) {
        continue
      }
      let targetTable: CatalogTable
      try {
        targetTable = this.getTable(baseId, config.targetTableId, { includeDeleted: true })
      } catch {
        throw new JimoError(
          'RELATION_RESTRICTED',
          `Cannot restore table ${tableId}: relation target table is missing`,
          { tableId, fieldId: field.fieldId, targetTableId: config.targetTableId }
        )
      }
      if (config.targetTableId !== tableId && targetTable.deletedAt !== null) {
        throw new JimoError(
          'RELATION_RESTRICTED',
          `Cannot restore table ${tableId}: relation target table is still in the trash`,
          { tableId, fieldId: field.fieldId, targetTableId: config.targetTableId }
        )
      }
      try {
        this.getField(baseId, config.targetTableId, config.labelFieldId)
      } catch {
        throw new JimoError(
          'RELATION_RESTRICTED',
          `Cannot restore table ${tableId}: relation label field is missing`,
          {
            tableId,
            fieldId: field.fieldId,
            targetTableId: config.targetTableId,
            labelFieldId: config.labelFieldId
          }
        )
      }
    }
  }

  private assertOrdinal(ordinal: unknown): number {
    if (typeof ordinal !== 'number' || !Number.isInteger(ordinal) || ordinal < 0) {
      throw new JimoError('INVALID_PAYLOAD', 'Field ordinal must be a non-negative integer')
    }
    return ordinal
  }

  /** Reorders every sibling field so ordinals stay unique and contiguous. */
  private reorderFields(tableId: string, fieldId: string, targetOrdinal: number): number {
    const allFields = this.listFields(tableId)
    const moving = allFields.find((field) => field.fieldId === fieldId)
    if (!moving) {
      return targetOrdinal
    }
    const remaining = allFields.filter((field) => field.fieldId !== fieldId)
    const insertionIndex = Math.min(targetOrdinal, remaining.length)
    remaining.splice(insertionIndex, 0, moving)
    for (const [index, field] of remaining.entries()) {
      this.db.run('UPDATE jt_fields SET ordinal = ? WHERE field_id = ?', index, field.fieldId)
    }
    return insertionIndex
  }

  private assertRelationTargets(baseId: string, definition: FieldDefinition): void {
    if (definition.type !== 'relation') {
      return
    }
    let targetTable: CatalogTable
    try {
      targetTable = this.getTable(baseId, definition.config.targetTableId)
    } catch {
      throw new JimoError(
        'INVALID_SCHEMA',
        `Relation target table does not exist: ${definition.config.targetTableId}`
      )
    }
    try {
      this.getField(baseId, targetTable.tableId, definition.config.labelFieldId)
    } catch {
      throw new JimoError(
        'INVALID_SCHEMA',
        `Relation label field does not exist on target table: ${definition.config.labelFieldId}`
      )
    }
  }

  private bumpTableVersion(tableId: string): void {
    this.db.run(
      'UPDATE jt_tables SET schema_version = schema_version + 1, updated_at = ? WHERE table_id = ?',
      nowIso(),
      tableId
    )
  }

  private bumpBaseVersion(baseId: string): void {
    this.db.run(
      'UPDATE jt_bases SET schema_version = schema_version + 1, updated_at = ? WHERE base_id = ?',
      nowIso(),
      baseId
    )
  }

  private mapBase(row: BaseRow): CatalogBase {
    return {
      baseId: row.base_id,
      displayName: row.display_name,
      schemaVersion: Number(row.schema_version),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }

  private mapTable(row: TableRow): CatalogTable {
    return {
      tableId: row.table_id,
      baseId: row.base_id,
      displayName: row.display_name,
      displayOrder: Number(row.display_order),
      schemaVersion: Number(row.schema_version),
      deletedAt: row.deleted_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }

  private mapField(row: FieldRow): CatalogField {
    const fieldType = assertFieldType(row.field_type)
    return {
      fieldId: row.field_id,
      tableId: row.table_id,
      baseId: row.base_id,
      displayName: row.display_name,
      fieldType,
      ordinal: Number(row.ordinal),
      unique: Number(row.is_unique) === 1,
      definition: this.parseDefinition(fieldType, row.definition_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }

  private parseDefinition(fieldType: FieldType, raw: string): FieldDefinition {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new JimoError('INVALID_SCHEMA', `Stored field definition is corrupt for type ${fieldType}`)
    }
    return buildFieldDefinition(fieldType, parsed as FieldDefinition)
  }
}

export default CatalogStore
