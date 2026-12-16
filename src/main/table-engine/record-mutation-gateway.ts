import type { CatalogField, CatalogTable } from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import {
  assertValidLogicalId,
  generateEntityId,
  quoteSqliteIdentifier,
  toPhysicalColumnName,
  toPhysicalTableName
} from '@shared/identifiers/sql-identifier-guard'
import {
  QUERY_DSL_LIMITS,
  type CommitChangeSetRequest,
  type CommitChangeSetResponse,
  type DataRecord,
  type RecordMutationOp,
  type RecordQueryRequest,
  type RecordQueryResponse
} from '@shared/query-dsl/query-dsl-types'
import type { SyncDatabase, SyncDatabaseValue } from '../sqlite/sync-database'
import { type CatalogStore, mapSqliteConstraintError } from './catalog-store'
import {
  decodeRowFieldValues,
  type EncodedFieldValue,
  encodeFieldValues,
  getRelationConfig
} from './field-value-codec'
import { physicalTableExists } from './physical-table-ddl'
import {
  attachExpandedRelations,
  compileRecordQuery,
  decodeColumnSummaries,
  decodeGroupBuckets,
  type CompiledSummaryPlan
} from './query-sql-compiler'

type Row = Record<string, SyncDatabaseValue>
type MutationMode = 'update' | 'delete' | 'restore'

const RELATION_ID_CHUNK = 400

function nowIso(): string {
  return new Date().toISOString()
}

function assertMutationOperation(operation: RecordMutationOp): void {
  if (!operation || typeof operation !== 'object') {
    throw new JimoError('INVALID_PAYLOAD', 'ChangeSet operation must be an object')
  }
  switch (operation.kind) {
    case 'CREATE':
    case 'UPDATE':
    case 'DELETE':
    case 'RESTORE':
      return
    default:
      throw new JimoError(
        'INVALID_PAYLOAD',
        `Unsupported ChangeSet operation kind: ${String((operation as { kind?: unknown }).kind)}`
      )
  }
}

/** Owns record reads, atomic ChangeSet writes, relation expansion and relation integrity. */
export class RecordMutationGateway {
  constructor(
    private readonly db: SyncDatabase,
    private readonly catalog: CatalogStore
  ) {}

  getRecord(baseId: string, tableId: string, recordId: string): DataRecord {
    this.catalog.getTable(baseId, tableId)
    assertValidLogicalId(recordId, 'record id')
    const fields = this.catalog.listFields(tableId)
    const row = this.readRow(tableId, recordId)
    if (!row || row._deleted_at !== null) {
      throw new JimoError('NOT_FOUND', `Record not found: ${recordId}`)
    }
    return this.toDataRecord(fields, row)
  }

  queryRecords(
    baseId: string,
    tableId: string,
    request: RecordQueryRequest
  ): RecordQueryResponse {
    return this.executeQuery(baseId, tableId, request)
  }

  /** Same query semantics as `queryRecords`, restricted to an explicit logical record-id subset. */
  queryRecordsByRecordIds(
    baseId: string,
    tableId: string,
    request: RecordQueryRequest,
    recordIds: readonly string[]
  ): RecordQueryResponse {
    return this.executeQuery(baseId, tableId, request, recordIds)
  }

  private executeQuery(
    baseId: string,
    tableId: string,
    request: RecordQueryRequest,
    recordIds?: readonly string[]
  ): RecordQueryResponse {
    this.catalog.getTable(baseId, tableId)
    const fields = this.catalog.listFields(tableId)
    const compiled = compileRecordQuery(tableId, request, fields, { recordIds })
    const totalRow = this.db.get<{ total: number | bigint }>(
      compiled.countSql,
      ...compiled.countParams
    )
    const totalCount = Number(totalRow?.total ?? 0)
    const rows = this.db.all<Row>(compiled.sql, ...compiled.params)
    const records = rows.map((row) => this.toDataRecord(fields, row))
    attachExpandedRelations(this.db, compiled.expands, records, (targetTableId) =>
      this.catalog.listFields(targetTableId)
    )
    const response: RecordQueryResponse = {
      records,
      totalCount,
      limit: compiled.limit,
      offset: compiled.offset,
      hasMore: compiled.offset + records.length < totalCount
    }
    if (compiled.groups) {
      const groupRows = this.db.all<Row>(compiled.groups.sql, ...compiled.groups.params)
      response.groupBuckets = decodeGroupBuckets(compiled.groups, groupRows)
    }
    if (compiled.summaries) {
      const summaryRow = this.readSummaryRow(compiled.summaries)
      response.summaries = decodeColumnSummaries(compiled.summaries, summaryRow)
    }
    return response
  }

  /**
   * Integer aggregates can exceed Number.MAX_SAFE_INTEGER, where node:sqlite throws
   * ERR_OUT_OF_RANGE unless bigint reads are enabled. Sums beyond int64 make SQLite raise
   * `integer overflow`; recovery stays per aggregate so unrelated sums keep their exact bigint
   * decoding and an all-null column keeps returning null instead of 0.
   */
  private readSummaryRow(plan: CompiledSummaryPlan): Row | undefined {
    const statement = this.db.prepare(plan.sql)
    statement.setReadBigInts(true)
    try {
      return statement.get(...plan.params) as Row | undefined
    } catch (error) {
      if (
        plan.overflowRecovery === undefined ||
        !/integer overflow/i.test(error instanceof Error ? error.message : String(error))
      ) {
        throw error
      }
    } finally {
      statement.setReadBigInts(false)
    }
    return this.recoverSummaryRow(plan)
  }

  /** Re-evaluates non-integer aggregates together and each integer SUM on its own. */
  private recoverSummaryRow(plan: CompiledSummaryPlan): Row {
    const recovery = plan.overflowRecovery
    if (recovery === undefined) {
      throw new Error('Summary overflow recovery is unavailable')
    }
    const row: Row = {}
    const statement = this.db.prepare(recovery.sql)
    statement.setReadBigInts(true)
    try {
      Object.assign(row, statement.get(...plan.params) as Row | undefined)
    } finally {
      statement.setReadBigInts(false)
    }
    for (const integerSum of recovery.integerSums) {
      row[`summary_${integerSum.index}`] = this.readIntegerSum(
        integerSum.sumSql,
        integerSum.fallbackSql,
        plan.params
      )
    }
    return row
  }

  /** Falls back to REAL only for the aggregate that itself overflows int64. */
  private readIntegerSum(
    sumSql: string,
    fallbackSql: string,
    params: SyncDatabaseValue[]
  ): SyncDatabaseValue {
    const statement = this.db.prepare(sumSql)
    statement.setReadBigInts(true)
    try {
      return (statement.get(...params) as Row | undefined)?.val ?? null
    } catch (error) {
      if (!/integer overflow/i.test(error instanceof Error ? error.message : String(error))) {
        throw error
      }
    } finally {
      statement.setReadBigInts(false)
    }
    // TOTAL() never raises integer overflow; the CASE keeps an all-null column null, not 0.
    return (this.db.get<Row>(fallbackSql, ...params)?.val ?? null) as SyncDatabaseValue
  }

  commitChangeSet(
    baseId: string,
    tableId: string,
    request: CommitChangeSetRequest
  ): CommitChangeSetResponse {
    this.catalog.getTable(baseId, tableId)
    if (!request || typeof request !== 'object') {
      throw new JimoError('INVALID_PAYLOAD', 'ChangeSet request must be an object')
    }
    if (!Array.isArray(request.operations)) {
      throw new JimoError('INVALID_PAYLOAD', 'ChangeSet operations must be an array')
    }
    if (request.operations.length > QUERY_DSL_LIMITS.maxChangeSetOps) {
      throw new JimoError(
        'INVALID_PAYLOAD',
        `ChangeSet supports at most ${QUERY_DSL_LIMITS.maxChangeSetOps} operations`
      )
    }
    for (const operation of request.operations) {
      assertMutationOperation(operation)
    }
    const fields = this.catalog.listFields(tableId)
    const records: DataRecord[] = []
    const deletedRecordIds: string[] = []
    this.db.transaction(() => {
      for (const operation of request.operations) {
        switch (operation.kind) {
          case 'CREATE':
            records.push(this.createRecord(baseId, tableId, fields, operation))
            break
          case 'UPDATE':
            records.push(this.updateRecord(baseId, tableId, fields, operation))
            break
          case 'DELETE':
            this.deleteRecord(baseId, tableId, operation)
            deletedRecordIds.push(operation.recordId)
            break
          case 'RESTORE':
            records.push(this.restoreRecord(baseId, tableId, fields, operation))
            break
        }
      }
    })
    return { records, deletedRecordIds }
  }

  purgeRecord(baseId: string, tableId: string, recordId: string): void {
    this.catalog.getTable(baseId, tableId, { includeDeleted: true })
    assertValidLogicalId(recordId, 'record id')
    const row = this.readRow(tableId, recordId)
    if (!row) {
      throw new JimoError('NOT_FOUND', `Record not found: ${recordId}`)
    }
    this.db.transaction(() => {
      this.settleRelationReferences(baseId, tableId, recordId)
      const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
      this.db.run(`DELETE FROM ${table} WHERE "_id" = ?`, recordId)
    })
  }

  private createRecord(
    baseId: string,
    tableId: string,
    fields: CatalogField[],
    operation: Extract<RecordMutationOp, { kind: 'CREATE' }>
  ): DataRecord {
    const recordId =
      operation.recordId === undefined
        ? generateEntityId('rec')
        : assertValidLogicalId(operation.recordId, 'record id')
    if (this.readRow(tableId, recordId)) {
      throw new JimoError('ALREADY_EXISTS', `Record already exists: ${recordId}`)
    }
    const encoded = encodeFieldValues(fields, operation.fields, 'create')
    // Relation targets are checked inside the ChangeSet transaction, so earlier ops are visible.
    this.assertRelationValuesExist(baseId, encoded)
    const now = nowIso()
    const columns = [
      '"_id"',
      '"_version"',
      '"_created_at"',
      '"_updated_at"',
      '"_deleted_at"',
      ...encoded.map((item) => quoteSqliteIdentifier(toPhysicalColumnName(item.field.fieldId)))
    ]
    const placeholders = columns.map(() => '?').join(', ')
    const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
    try {
      this.db.run(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`,
        recordId,
        1,
        now,
        now,
        null,
        ...encoded.map((item) => item.value)
      )
    } catch (error) {
      mapSqliteConstraintError(error, `Create record ${recordId}`)
    }
    const created = this.readRow(tableId, recordId)
    if (!created) {
      throw new JimoError('STORAGE_ERROR', `Record disappeared after insert: ${recordId}`)
    }
    return this.toDataRecord(fields, created)
  }

  private updateRecord(
    baseId: string,
    tableId: string,
    fields: CatalogField[],
    operation: Extract<RecordMutationOp, { kind: 'UPDATE' }>
  ): DataRecord {
    assertValidLogicalId(operation.recordId, 'record id')
    const expectedVersion = this.normalizeExpectedVersion(operation.expectedVersion)
    const encoded = encodeFieldValues(fields, operation.fields, 'update')
    this.assertRelationValuesExist(baseId, encoded)
    const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
    const assignments = encoded.map(
      (item) => `${quoteSqliteIdentifier(toPhysicalColumnName(item.field.fieldId))} = ?`
    )
    const setClause = assignments.length > 0 ? `${assignments.join(', ')}, ` : ''
    const params: SyncDatabaseValue[] = [
      ...encoded.map((item) => item.value),
      nowIso(),
      operation.recordId
    ]
    let where = '"_id" = ? AND "_deleted_at" IS NULL'
    if (expectedVersion !== undefined) {
      where += ' AND "_version" = ?'
      params.push(expectedVersion)
    }
    let changed = 0
    try {
      changed = this.db.run(
        `UPDATE ${table}
         SET ${setClause}"_version" = "_version" + 1, "_updated_at" = ?
         WHERE ${where}`,
        ...params
      ).changes
    } catch (error) {
      mapSqliteConstraintError(error, `Update record ${operation.recordId}`)
    }
    if (changed !== 1) {
      this.diagnoseMutationMiss(tableId, operation.recordId, expectedVersion, 'update')
    }
    const updated = this.readRow(tableId, operation.recordId)
    if (!updated) {
      throw new JimoError('STORAGE_ERROR', `Record disappeared after update: ${operation.recordId}`)
    }
    return this.toDataRecord(fields, updated)
  }

  private deleteRecord(
    baseId: string,
    tableId: string,
    operation: Extract<RecordMutationOp, { kind: 'DELETE' }>
  ): void {
    assertValidLogicalId(operation.recordId, 'record id')
    const expectedVersion = this.normalizeExpectedVersion(operation.expectedVersion)
    const now = nowIso()
    const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
    const params: SyncDatabaseValue[] = [now, now, operation.recordId]
    let where = '"_id" = ? AND "_deleted_at" IS NULL'
    if (expectedVersion !== undefined) {
      where += ' AND "_version" = ?'
      params.push(expectedVersion)
    }
    const changed = this.db.run(
      `UPDATE ${table}
       SET "_deleted_at" = ?, "_version" = "_version" + 1, "_updated_at" = ?
       WHERE ${where}`,
      ...params
    ).changes
    if (changed !== 1) {
      this.diagnoseMutationMiss(tableId, operation.recordId, expectedVersion, 'delete')
    }
    // Runs after the atomic soft delete; a RESTRICT rejection rolls the whole transaction back.
    this.settleRelationReferences(baseId, tableId, operation.recordId)
  }

  private restoreRecord(
    baseId: string,
    tableId: string,
    fields: CatalogField[],
    operation: Extract<RecordMutationOp, { kind: 'RESTORE' }>
  ): DataRecord {
    assertValidLogicalId(operation.recordId, 'record id')
    const expectedVersion = this.normalizeExpectedVersion(operation.expectedVersion)
    const row = this.readRow(tableId, operation.recordId)
    if (!row) {
      throw new JimoError('NOT_FOUND', `Record not found: ${operation.recordId}`)
    }
    if (row._deleted_at === null) {
      throw new JimoError('INVALID_PAYLOAD', `Record is not deleted: ${operation.recordId}`)
    }
    // RESTORE must not revive references to purged/deleted targets.
    const adjustments = this.sanitizeRelationsForRestore(baseId, tableId, row)
    const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
    const setClause = [
      '"_deleted_at" = NULL',
      ...adjustments.map((adjustment) => `${adjustment.column} = ?`),
      '"_version" = "_version" + 1',
      '"_updated_at" = ?'
    ].join(', ')
    const params: SyncDatabaseValue[] = [
      ...adjustments.map((adjustment) => adjustment.value),
      nowIso(),
      operation.recordId
    ]
    let where = '"_id" = ? AND "_deleted_at" IS NOT NULL'
    if (expectedVersion !== undefined) {
      where += ' AND "_version" = ?'
      params.push(expectedVersion)
    }
    let changed = 0
    try {
      changed = this.db.run(
        `UPDATE ${table} SET ${setClause} WHERE ${where}`,
        ...params
      ).changes
    } catch (error) {
      mapSqliteConstraintError(error, `Restore record ${operation.recordId}`)
    }
    if (changed !== 1) {
      this.diagnoseMutationMiss(tableId, operation.recordId, expectedVersion, 'restore')
    }
    const restored = this.readRow(tableId, operation.recordId)
    if (!restored) {
      throw new JimoError('STORAGE_ERROR', `Record disappeared after restore: ${operation.recordId}`)
    }
    return this.toDataRecord(fields, restored)
  }

  private normalizeExpectedVersion(expectedVersion: number | undefined): number | undefined {
    if (expectedVersion === undefined) {
      return undefined
    }
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
      throw new JimoError('INVALID_PAYLOAD', 'expectedVersion must be a positive integer')
    }
    return expectedVersion
  }

  private diagnoseMutationMiss(
    tableId: string,
    recordId: string,
    expectedVersion: number | undefined,
    mode: MutationMode
  ): never {
    const row = this.readRow(tableId, recordId)
    if (!row) {
      throw new JimoError('NOT_FOUND', `Record not found: ${recordId}`)
    }
    if (mode === 'restore' && row._deleted_at === null) {
      throw new JimoError('INVALID_PAYLOAD', `Record is not deleted: ${recordId}`)
    }
    if (mode !== 'restore' && row._deleted_at !== null) {
      throw new JimoError('NOT_FOUND', `Record not found: ${recordId}`)
    }
    if (
      expectedVersion !== undefined &&
      Number(row._version) !== expectedVersion
    ) {
      throw new JimoError('VERSION_CONFLICT', `Record ${recordId} has been modified`, {
        recordId,
        expectedVersion,
        actualVersion: Number(row._version)
      })
    }
    throw new JimoError('STORAGE_ERROR', `Record mutation did not affect ${recordId}`)
  }

  private assertRelationValuesExist(baseId: string, encoded: EncodedFieldValue[]): void {
    for (const item of encoded) {
      if (item.field.fieldType !== 'relation') {
        continue
      }
      const config = getRelationConfig(item.field)
      if (!config) {
        continue
      }
      const ids = decodeEncodedRelationIds(item.field, item.value)
      if (ids.length === 0) {
        continue
      }
      const validIds = this.collectActiveTargetIds(baseId, config.targetTableId, ids)
      const missing = ids.filter((id) => !validIds.has(id))
      if (missing.length > 0) {
        throw new JimoError(
          'INVALID_PAYLOAD',
          `Relation field ${item.field.displayName} references missing records`,
          {
            fieldId: item.field.fieldId,
            targetTableId: config.targetTableId,
            missingRecordIds: missing
          }
        )
      }
    }
  }

  private collectActiveTargetIds(
    baseId: string,
    targetTableId: string,
    ids: string[]
  ): Set<string> {
    const validIds = new Set<string>()
    if (ids.length === 0) {
      return validIds
    }
    let targetTable: CatalogTable
    try {
      targetTable = this.catalog.getTable(baseId, targetTableId, { includeDeleted: true })
    } catch {
      return validIds
    }
    if (targetTable.deletedAt !== null || !physicalTableExists(this.db, targetTableId)) {
      return validIds
    }
    const table = quoteSqliteIdentifier(toPhysicalTableName(targetTableId))
    const uniqueIds = [...new Set(ids)]
    for (let start = 0; start < uniqueIds.length; start += RELATION_ID_CHUNK) {
      const chunk = uniqueIds.slice(start, start + RELATION_ID_CHUNK)
      const placeholders = chunk.map(() => '?').join(', ')
      const rows = this.db.all<{ _id: string }>(
        `SELECT "_id" FROM ${table}
         WHERE "_id" IN (${placeholders}) AND "_deleted_at" IS NULL`,
        ...chunk
      )
      for (const row of rows) {
        validIds.add(row._id)
      }
    }
    return validIds
  }

  private sanitizeRelationsForRestore(
    baseId: string,
    tableId: string,
    row: Row
  ): Array<{ column: string; value: SyncDatabaseValue }> {
    const adjustments: Array<{ column: string; value: SyncDatabaseValue }> = []
    for (const field of this.catalog.listFields(tableId)) {
      if (field.fieldType !== 'relation') {
        continue
      }
      const config = getRelationConfig(field)
      if (!config) {
        continue
      }
      const columnName = toPhysicalColumnName(field.fieldId)
      const raw = row[columnName]
      const nullable = field.definition.nullable
      if (raw === null || raw === undefined) {
        if (!nullable) {
          throw new JimoError(
            'INVALID_PAYLOAD',
            `Relation field ${field.displayName} is non-nullable but has no value`,
            { fieldId: field.fieldId }
          )
        }
        continue
      }
      const ids =
        config.cardinality === 'SINGLE'
          ? [String(raw)]
          : parseStoredRelationIds(field, raw)
      if (ids.length === 0) {
        if (config.cardinality === 'MULTIPLE') {
          // An empty JSON array is a legitimate non-null MULTIPLE value; SQL NULL was handled above.
          continue
        }
        if (!nullable) {
          throw new JimoError(
            'INVALID_PAYLOAD',
            `Relation field ${field.displayName} is non-nullable but has no value`,
            { fieldId: field.fieldId }
          )
        }
        continue
      }
      const validIds = this.collectActiveTargetIds(baseId, config.targetTableId, ids)
      // A self-reference becomes valid as soon as this record itself is restored.
      const selfId = String(row._id)
      if (config.targetTableId === tableId && ids.includes(selfId)) {
        validIds.add(selfId)
      }
      const missing = ids.filter((id) => !validIds.has(id))
      if (missing.length === 0) {
        continue
      }
      if (config.onDelete === 'RESTRICT') {
        throw new JimoError(
          'RELATION_RESTRICTED',
          `Record cannot be restored because relation field ${field.displayName} references missing records`,
          {
            fieldId: field.fieldId,
            targetTableId: config.targetTableId,
            missingRecordIds: missing
          }
        )
      }
      if (!nullable) {
        throw new JimoError(
          'INVALID_PAYLOAD',
          `Relation field ${field.displayName} cannot be cleared because it is non-nullable`,
          {
            fieldId: field.fieldId,
            targetTableId: config.targetTableId,
            missingRecordIds: missing
          }
        )
      }
      adjustments.push({
        column: quoteSqliteIdentifier(columnName),
        value:
          config.cardinality === 'SINGLE'
            ? null
            : JSON.stringify(ids.filter((id) => validIds.has(id)))
      })
    }
    return adjustments
  }

  /** Rejects soft deletes that would break RESTRICT relations, then nulls SET_NULL references. */
  private settleRelationReferences(baseId: string, tableId: string, recordId: string): void {
    const relationFields = this.catalog.listRelationFieldsForTarget(baseId, tableId)
    for (const field of relationFields) {
      const config = getRelationConfig(field)
      if (config?.onDelete !== 'RESTRICT') {
        continue
      }
      const reference = this.findRelationReference(field, recordId)
      if (reference) {
        throw new JimoError(
          'RELATION_RESTRICTED',
          `Record ${recordId} is still referenced by ${field.tableId}.${field.fieldId}`,
          {
            targetTableId: tableId,
            targetRecordId: recordId,
            referencingTableId: field.tableId,
            referencingRecordId: reference,
            fieldId: field.fieldId
          }
        )
      }
    }
    for (const field of relationFields) {
      const config = getRelationConfig(field)
      if (config?.onDelete !== 'SET_NULL') {
        continue
      }
      this.clearRelationReferences(field, recordId)
    }
  }

  private findRelationReference(field: CatalogField, recordId: string): string | null {
    const config = getRelationConfig(field)
    if (!config) {
      return null
    }
    const sourceTable = quoteSqliteIdentifier(toPhysicalTableName(field.tableId))
    const column = quoteSqliteIdentifier(toPhysicalColumnName(field.fieldId))
    const selfFilter = field.tableId === config.targetTableId ? 'AND "_id" <> ?' : ''
    const predicate =
      config.cardinality === 'MULTIPLE'
        ? `EXISTS (SELECT 1 FROM json_each(${column}) AS jt_json WHERE jt_json.value = ?)`
        : `${column} = ?`
    const row = this.db.get<{ _id: string }>(
      `SELECT "_id" FROM ${sourceTable}
       WHERE "_deleted_at" IS NULL AND ${predicate} ${selfFilter} LIMIT 1`,
      recordId,
      ...(selfFilter ? [recordId] : [])
    )
    return row ? row._id : null
  }

  private clearRelationReferences(field: CatalogField, recordId: string): void {
    const config = getRelationConfig(field)
    if (!config) {
      return
    }
    const sourceTable = quoteSqliteIdentifier(toPhysicalTableName(field.tableId))
    const column = quoteSqliteIdentifier(toPhysicalColumnName(field.fieldId))
    const selfFilter = field.tableId === config.targetTableId ? 'AND "_id" <> ?' : ''
    const predicate =
      config.cardinality === 'MULTIPLE'
        ? `EXISTS (SELECT 1 FROM json_each(${column}) AS jt_json WHERE jt_json.value = ?)`
        : `${column} = ?`
    const rows = this.db.all<Row>(
      `SELECT "_id", ${column} AS reference_value FROM ${sourceTable}
       WHERE "_deleted_at" IS NULL AND ${predicate} ${selfFilter}`,
      recordId,
      ...(selfFilter ? [recordId] : [])
    )
    for (const row of rows) {
      const nextValue =
        config.cardinality === 'MULTIPLE'
          ? JSON.stringify(parseRelationArray(row.reference_value).filter((id) => id !== recordId))
          : null
      this.db.run(
        `UPDATE ${sourceTable}
         SET ${column} = ?, "_version" = "_version" + 1, "_updated_at" = ?
         WHERE "_id" = ?`,
        nextValue,
        nowIso(),
        String(row._id)
      )
    }
  }

  private readRow(tableId: string, recordId: string): Row | undefined {
    const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
    // Wildcards stay out of the statement cache so ALTER TABLE cannot expose stale columns.
    return this.db.get<Row>(`SELECT * FROM ${table} WHERE "_id" = ?`, recordId)
  }

  private toDataRecord(fields: CatalogField[], row: Row): DataRecord {
    return {
      id: String(row._id),
      version: Number(row._version),
      fields: decodeRowFieldValues(fields, row),
      createdAt: String(row._created_at),
      updatedAt: String(row._updated_at),
      deletedAt: row._deleted_at === null ? null : String(row._deleted_at)
    }
  }
}

function decodeEncodedRelationIds(
  field: CatalogField,
  raw: SyncDatabaseValue | undefined
): string[] {
  if (raw === null || raw === undefined) {
    return []
  }
  if (getRelationConfig(field)?.cardinality === 'SINGLE') {
    return [String(raw)]
  }
  return parseStoredRelationIds(field, raw)
}

function parseStoredRelationIds(
  field: CatalogField,
  raw: SyncDatabaseValue
): string[] {
  if (typeof raw !== 'string') {
    throw new JimoError('INVALID_PAYLOAD', `Stored relation value is not valid JSON`, {
      fieldId: field.fieldId
    })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new JimoError('INVALID_PAYLOAD', `Stored relation value is not valid JSON`, {
      fieldId: field.fieldId
    })
  }
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
    throw new JimoError('INVALID_PAYLOAD', `Stored relation value must be an array of ids`, {
      fieldId: field.fieldId
    })
  }
  return parsed
}

function parseRelationArray(raw: SyncDatabaseValue | undefined): string[] {
  if (typeof raw !== 'string') {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}
