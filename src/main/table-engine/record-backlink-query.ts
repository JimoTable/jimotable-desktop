import type {
  CatalogField,
  CatalogTable,
  RecordBacklinkGroup,
  RecordBacklinkItem
} from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import {
  assertValidLogicalId,
  quoteSqliteIdentifier,
  toPhysicalColumnName,
  toPhysicalTableName
} from '@shared/identifiers/sql-identifier-guard'
import type { SyncDatabase, SyncDatabaseValue } from '../sqlite/sync-database'
import type { CatalogStore } from './catalog-store'
import { decodeFieldValue, getRelationConfig } from './field-value-codec'

const DEFAULT_LIMIT_PER_FIELD = 20
const MAX_LIMIT_PER_FIELD = 100
const MIN_LIMIT_PER_FIELD = 1

interface BacklinkRow {
  _id: string
  _updated_at: string
  label_value?: SyncDatabaseValue
}

const READABLE_LABEL_TYPES = new Set([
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
  'email'
])

function resolveLimitPerField(options: { limitPerField?: number } | undefined): number {
  if (options === undefined) {
    return DEFAULT_LIMIT_PER_FIELD
  }
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw new JimoError('INVALID_PAYLOAD', 'Backlink options must be an object')
  }
  const limit = options.limitPerField ?? DEFAULT_LIMIT_PER_FIELD
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < MIN_LIMIT_PER_FIELD ||
    limit > MAX_LIMIT_PER_FIELD
  ) {
    throw new JimoError(
      'INVALID_PAYLOAD',
      `limitPerField must be an integer between ${MIN_LIMIT_PER_FIELD} and ${MAX_LIMIT_PER_FIELD}`
    )
  }
  return limit
}

function optionLabel(field: CatalogField, value: string): string {
  if (field.definition.type === 'single_select' || field.definition.type === 'multi_select') {
    const option = field.definition.config.options.find((candidate) => candidate.key === value)
    return option?.label ?? value
  }
  return value
}

function readableLabel(field: CatalogField, raw: SyncDatabaseValue | undefined): string {
  if (raw === null || raw === undefined) {
    return ''
  }
  let decoded: unknown
  try {
    decoded = decodeFieldValue(field, raw)
  } catch {
    return ''
  }
  if (decoded === null || decoded === undefined) {
    return ''
  }
  if (Array.isArray(decoded)) {
    const parts = decoded
      .map((item) => {
        if (item === null || item === undefined) {
          return ''
        }
        return optionLabel(field, String(item))
      })
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    return parts.join(', ')
  }
  if (typeof decoded === 'boolean') {
    return decoded ? '是' : '否'
  }
  if (typeof decoded === 'object') {
    return ''
  }
  return optionLabel(field, String(decoded)).trim()
}

function sourceRecordsWhere(
  field: CatalogField,
  recordId: string
): { clause: string; params: [string] } {
  const column = quoteSqliteIdentifier(toPhysicalColumnName(field.fieldId))
  const config = getRelationConfig(field)
  if (config?.cardinality === 'MULTIPLE') {
    return {
      clause: `"_deleted_at" IS NULL AND ${column} IS NOT NULL AND CASE WHEN json_valid(${column}) THEN json_type(${column}) = 'array' AND EXISTS (SELECT 1 FROM json_each(${column}) WHERE value = ?) ELSE 0 END`,
      params: [recordId]
    }
  }
  return {
    clause: `"_deleted_at" IS NULL AND ${column} = ?`,
    params: [recordId]
  }
}

export class RecordBacklinkQuery {
  constructor(
    private readonly db: SyncDatabase,
    private readonly catalog: CatalogStore
  ) {}

  listRecordBacklinks(
    baseId: string,
    tableId: string,
    recordId: string,
    options?: { limitPerField?: number }
  ): RecordBacklinkGroup[] {
    const limitPerField = resolveLimitPerField(options)
    this.catalog.getTable(baseId, tableId)
    assertValidLogicalId(recordId, 'record id')
    const targetPhysicalTable = quoteSqliteIdentifier(toPhysicalTableName(tableId))
    const target = this.db.get<{ _id: string }>(
      `SELECT "_id" FROM ${targetPhysicalTable} WHERE "_id" = ? AND "_deleted_at" IS NULL`,
      recordId
    )
    if (!target) {
      throw new JimoError('NOT_FOUND', `Record not found: ${recordId}`)
    }

    const groups: RecordBacklinkGroup[] = []
    const tables: CatalogTable[] = this.catalog.listTables(baseId)
    for (const sourceTable of tables) {
      const fields = this.catalog
        .listFields(sourceTable.tableId)
        .filter((field) => {
          const config = getRelationConfig(field)
          return config?.targetTableId === tableId
        })
        .sort((left, right) => left.ordinal - right.ordinal)
      if (fields.length === 0) {
        continue
      }
      const labelField = this.catalog
        .listFields(sourceTable.tableId)
        .find((candidate) => READABLE_LABEL_TYPES.has(candidate.fieldType))
      const sourcePhysicalTable = quoteSqliteIdentifier(toPhysicalTableName(sourceTable.tableId))
      for (const field of fields) {
        const where = sourceRecordsWhere(field, recordId)
        const countRow = this.db.get<{ total: number | bigint }>(
          `SELECT COUNT(*) AS total FROM ${sourcePhysicalTable} WHERE ${where.clause}`,
          ...where.params
        )
        const totalCount = Number(countRow?.total ?? 0)
        if (totalCount <= 0) {
          continue
        }
        const labelColumn = labelField
          ? quoteSqliteIdentifier(toPhysicalColumnName(labelField.fieldId))
          : null
        const rows = this.db.all<BacklinkRow>(
          `SELECT "_id", "_updated_at"${labelColumn ? `, ${labelColumn} AS label_value` : ''}
           FROM ${sourcePhysicalTable}
           WHERE ${where.clause}
           ORDER BY "_updated_at" DESC, "_id" ASC
           LIMIT ?`,
          ...where.params,
          limitPerField
        )
        const records: RecordBacklinkItem[] = rows.map((row) => {
          const label = labelField ? readableLabel(labelField, row.label_value) : ''
          return {
            recordId: row._id,
            label: label.length > 0 ? label : row._id,
            updatedAt: row._updated_at
          }
        })
        groups.push({
          sourceTableId: sourceTable.tableId,
          sourceTableName: sourceTable.displayName,
          sourceFieldId: field.fieldId,
          sourceFieldName: field.displayName,
          totalCount,
          records
        })
      }
    }
    return groups
  }
}
