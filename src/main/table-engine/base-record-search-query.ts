import { performance } from 'node:perf_hooks'
import type {
  BaseRecordSearchMatch,
  BaseRecordSearchOptions,
  BaseRecordSearchResponse,
  BaseRecordSearchTruncatedReason,
  CatalogField,
  CatalogTable,
  FieldType
} from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import { foldAsciiCase } from '@shared/query-dsl/ascii-case-fold'
import {
  assertValidLogicalId,
  quoteSqliteIdentifier,
  toPhysicalColumnName,
  toPhysicalTableName
} from '@shared/identifiers/sql-identifier-guard'
import type { SyncDatabase, SyncDatabaseValue } from '../sqlite/sync-database'
import type { CatalogStore } from './catalog-store'
import { decodeFieldValue } from './field-value-codec'
import { escapeLikePattern } from './query-sql-compiler'

const DEFAULT_LIMIT = 20
const MIN_LIMIT = 1
const MAX_LIMIT = 100
const DEFAULT_LIMIT_PER_TABLE = 5
const MIN_LIMIT_PER_TABLE = 1
const MAX_LIMIT_PER_TABLE = 50
const MAX_TABLE_IDS = 50
const MAX_KEYWORD_LENGTH = 200
const MAX_SNIPPET_LENGTH = 120
const DEFAULT_TIME_BUDGET_MS = 250
const DEFAULT_ROW_SCAN_CHUNK_SIZE = 20_000

const SEARCHABLE_TYPES: ReadonlySet<FieldType> = new Set([
  'single_select',
  'short_text',
  'email',
  'url',
  'long_text',
  'multi_select'
])

const READABLE_LABEL_TYPES: ReadonlySet<FieldType> = new Set([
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

const TYPE_MATCH_PRIORITY: Partial<Record<FieldType, number>> = {
  short_text: 1,
  single_select: 2,
  email: 3,
  url: 4,
  multi_select: 5,
  long_text: 6
}

const PREDICATE_BUCKET: Partial<Record<FieldType, number>> = {
  single_select: 0,
  short_text: 1,
  email: 1,
  url: 1,
  long_text: 2,
  multi_select: 3
}

interface SearchConfig {
  timeBudgetMs: number
  rowScanChunkSize: number
}

interface ResolvedSearchOptions {
  limit: number
  limitPerTable: number
  tableIds?: string[]
  preferredTableId?: string
}

interface SearchableColumn {
  field: CatalogField
  columnName: string
  quotedColumn: string
  predicateSql: string
  predicateParams: SyncDatabaseValue[]
  optionKeys?: Set<string>
  bucket: number
}

interface TableSearchPlan {
  labelField: CatalogField | undefined
  columns: SearchableColumn[]
  whereSql: string
  whereParams: SyncDatabaseValue[]
  selectSql: string
}

interface TableScanResult {
  rows: Record<string, SyncDatabaseValue>[]
  stoppedByTimeBudget: boolean
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeSingleLine(value: string): string {
  let sanitized = ''
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    sanitized += code < 32 || code === 127 ? ' ' : character
  }
  return sanitized.replace(/\s+/g, ' ').trim()
}

function readSelectOptions(field: CatalogField): Array<{ key: string; label: string }> {
  if (field.definition.type !== 'single_select' && field.definition.type !== 'multi_select') {
    return []
  }
  const options = field.definition.config.options
  return Array.isArray(options) ? options : []
}

function optionLabel(field: CatalogField, value: string): string {
  if (field.definition.type === 'single_select' || field.definition.type === 'multi_select') {
    const option = field.definition.config.options.find((candidate) => candidate.key === value)
    return option?.label ?? value
  }
  return value
}

function readableLabel(field: CatalogField | undefined, raw: SyncDatabaseValue | undefined): string {
  if (!field || raw === null || raw === undefined) {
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
    return decoded
      .map((item) => {
        if (item === null || item === undefined) {
          return ''
        }
        return optionLabel(field, String(item)).trim()
      })
      .filter((part) => part.length > 0)
      .join(', ')
  }
  if (typeof decoded === 'boolean') {
    return decoded ? '是' : '否'
  }
  if (typeof decoded === 'object') {
    return ''
  }
  return optionLabel(field, String(decoded)).trim()
}

function matchedOptionKeys(field: CatalogField, keywordFolded: string): string[] {
  const keys: string[] = []
  for (const option of readSelectOptions(field)) {
    if (typeof option.key !== 'string' || typeof option.label !== 'string') {
      continue
    }
    if (
      foldAsciiCase(option.key).includes(keywordFolded) ||
      foldAsciiCase(option.label).includes(keywordFolded)
    ) {
      keys.push(option.key)
    }
  }
  return keys
}

function formatSearchableValue(field: CatalogField, raw: SyncDatabaseValue | undefined): string {
  if (raw === null || raw === undefined) {
    return ''
  }
  if (field.fieldType === 'single_select') {
    return optionLabel(field, String(raw))
  }
  if (field.fieldType === 'multi_select') {
    if (typeof raw !== 'string') {
      return ''
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) {
        return ''
      }
      return parsed
        .filter((item): item is string => typeof item === 'string')
        .map((key) => optionLabel(field, key))
        .join(', ')
    } catch {
      return ''
    }
  }
  return String(raw)
}

function buildSnippet(displayValue: string, keywordFolded: string): string {
  const text = normalizeSingleLine(displayValue)
  if (text.length <= MAX_SNIPPET_LENGTH) {
    return text
  }
  const normalizedKeyword = foldAsciiCase(normalizeSingleLine(keywordFolded))
  const matchNeedle = normalizedKeyword.length > 0 ? normalizedKeyword : keywordFolded
  // Reserve room for an ellipsis on each side so the final string stays <= 120 chars.
  const contentWidth = MAX_SNIPPET_LENGTH - 2
  const foldedText = foldAsciiCase(text)
  let matchIndex = matchNeedle.length > 0 ? foldedText.indexOf(matchNeedle) : -1
  if (matchIndex < 0) {
    matchIndex = 0
  }
  const matchOffset =
    matchNeedle.length >= contentWidth
      ? Math.floor(contentWidth / 2)
      : Math.floor((contentWidth - matchNeedle.length) / 2)
  let start = Math.max(0, matchIndex - matchOffset)
  start = Math.min(start, Math.max(0, text.length - contentWidth))
  let end = Math.min(text.length, start + contentWidth)
  if (end === text.length) {
    start = Math.max(0, text.length - contentWidth)
    end = text.length
  }
  const leading = start > 0 ? '…' : ''
  const trailing = end < text.length ? '…' : ''
  return `${leading}${text.slice(start, end)}${trailing}`
}

function readLimit(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  label: string
): number {
  if (value === undefined) {
    return fallback
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new JimoError(
      'INVALID_PAYLOAD',
      `${label} must be an integer between ${min} and ${max}`
    )
  }
  return value
}

function resolveConfig(config: unknown): SearchConfig {
  if (config !== undefined && !isPlainObject(config)) {
    throw new JimoError('INVALID_PAYLOAD', 'Search configuration must be an object')
  }
  const raw = (config ?? {}) as Record<string, unknown>
  const timeBudgetMs = raw.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS
  if (typeof timeBudgetMs !== 'number' || !Number.isFinite(timeBudgetMs) || timeBudgetMs < 0) {
    throw new JimoError('INVALID_PAYLOAD', 'timeBudgetMs must be a non-negative finite number')
  }
  const rowScanChunkSize = raw.rowScanChunkSize ?? DEFAULT_ROW_SCAN_CHUNK_SIZE
  if (
    typeof rowScanChunkSize !== 'number' ||
    !Number.isInteger(rowScanChunkSize) ||
    rowScanChunkSize < 1
  ) {
    throw new JimoError('INVALID_PAYLOAD', 'rowScanChunkSize must be a positive integer')
  }
  return { timeBudgetMs, rowScanChunkSize }
}

function resolveOptions(options: unknown): ResolvedSearchOptions {
  if (options !== undefined && !isPlainObject(options)) {
    throw new JimoError('INVALID_PAYLOAD', 'Search options must be an object')
  }
  const raw = (options ?? {}) as Record<string, unknown>
  const limit = readLimit(raw.limit, DEFAULT_LIMIT, MIN_LIMIT, MAX_LIMIT, 'limit')
  const limitPerTable = readLimit(
    raw.limitPerTable,
    DEFAULT_LIMIT_PER_TABLE,
    MIN_LIMIT_PER_TABLE,
    MAX_LIMIT_PER_TABLE,
    'limitPerTable'
  )
  const resolved: ResolvedSearchOptions = { limit, limitPerTable }
  if (raw.tableIds !== undefined) {
    if (!Array.isArray(raw.tableIds) || raw.tableIds.length < 1 || raw.tableIds.length > MAX_TABLE_IDS) {
      throw new JimoError(
        'INVALID_PAYLOAD',
        `tableIds must be an array of 1 to ${MAX_TABLE_IDS} table ids`
      )
    }
    const seen = new Set<string>()
    const tableIds: string[] = []
    for (const candidate of raw.tableIds) {
      if (typeof candidate !== 'string') {
        throw new JimoError('INVALID_PAYLOAD', 'tableIds must contain only table id strings')
      }
      let validated: string
      try {
        validated = assertValidLogicalId(candidate, 'table id')
      } catch {
        throw new JimoError('INVALID_PAYLOAD', `Invalid table id: ${candidate}`)
      }
      if (seen.has(validated)) {
        throw new JimoError('INVALID_PAYLOAD', `Duplicate table id: ${validated}`)
      }
      seen.add(validated)
      tableIds.push(validated)
    }
    resolved.tableIds = tableIds
  }
  if (raw.preferredTableId !== undefined) {
    resolved.preferredTableId = assertValidLogicalId(raw.preferredTableId as string, 'preferred table id')
  }
  return resolved
}

function textMatchPredicate(quotedColumn: string, pattern: string): {
  predicateSql: string
  predicateParams: SyncDatabaseValue[]
} {
  return {
    predicateSql: `${quotedColumn} LIKE ? ESCAPE '\\'`,
    predicateParams: [pattern]
  }
}

function buildSearchableColumn(
  field: CatalogField,
  keyword: string,
  keywordFolded: string
): SearchableColumn | null {
  if (!SEARCHABLE_TYPES.has(field.fieldType)) {
    return null
  }
  const columnName = toPhysicalColumnName(field.fieldId)
  const quotedColumn = quoteSqliteIdentifier(columnName)
  const bucket = PREDICATE_BUCKET[field.fieldType] ?? 99
  if (field.fieldType === 'single_select' || field.fieldType === 'multi_select') {
    const matchedKeys = matchedOptionKeys(field, keywordFolded)
    if (matchedKeys.length === 0) {
      return null
    }
    const placeholders = matchedKeys.map(() => '?').join(', ')
    const predicateSql =
      field.fieldType === 'single_select'
        ? `${quotedColumn} IN (${placeholders})`
        : `(${quotedColumn} IS NOT NULL AND CASE WHEN json_valid(${quotedColumn}) THEN json_type(${quotedColumn}) = 'array' AND EXISTS (SELECT 1 FROM json_each(${quotedColumn}) WHERE value IN (${placeholders})) ELSE 0 END)`
    return {
      field,
      columnName,
      quotedColumn,
      predicateSql,
      predicateParams: matchedKeys,
      optionKeys: new Set(matchedKeys),
      bucket
    }
  }
  const pattern = `%${escapeLikePattern(keyword)}%`
  const predicate = textMatchPredicate(quotedColumn, pattern)
  return {
    field,
    columnName,
    quotedColumn,
    predicateSql: predicate.predicateSql,
    predicateParams: predicate.predicateParams,
    bucket
  }
}

function buildTablePlan(
  fields: CatalogField[],
  keyword: string,
  keywordFolded: string
): TableSearchPlan | null {
  const columns: SearchableColumn[] = []
  for (const field of fields) {
    const column = buildSearchableColumn(field, keyword, keywordFolded)
    if (column) {
      columns.push(column)
    }
  }
  if (columns.length === 0) {
    return null
  }
  columns.sort((left, right) => left.bucket - right.bucket)
  const labelField = fields.find((field) => READABLE_LABEL_TYPES.has(field.fieldType))
  const selectedColumns = new Set<string>(['_id', '_updated_at'])
  const selectParts = [quoteSqliteIdentifier('_id'), quoteSqliteIdentifier('_updated_at')]
  if (labelField) {
    const labelColumn = toPhysicalColumnName(labelField.fieldId)
    if (!selectedColumns.has(labelColumn)) {
      selectedColumns.add(labelColumn)
      selectParts.push(quoteSqliteIdentifier(labelColumn))
    }
  }
  for (const column of columns) {
    if (!selectedColumns.has(column.columnName)) {
      selectedColumns.add(column.columnName)
      selectParts.push(column.quotedColumn)
    }
  }
  return {
    labelField,
    columns,
    whereSql: columns.map((column) => `(${column.predicateSql})`).join(' OR '),
    whereParams: columns.flatMap((column) => column.predicateParams),
    selectSql: selectParts.join(', ')
  }
}

function columnMatches(
  column: SearchableColumn,
  raw: SyncDatabaseValue | undefined,
  keywordFolded: string
): boolean {
  if (raw === null || raw === undefined) {
    return false
  }
  if (column.field.fieldType === 'single_select') {
    return typeof raw === 'string' && (column.optionKeys?.has(raw) ?? false)
  }
  if (column.field.fieldType === 'multi_select') {
    if (typeof raw !== 'string') {
      return false
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) {
        return false
      }
      return parsed.some(
        (item) => typeof item === 'string' && (column.optionKeys?.has(item) ?? false)
      )
    } catch {
      return false
    }
  }
  return typeof raw === 'string' && foldAsciiCase(raw).includes(keywordFolded)
}

function fieldMatchPriority(
  field: CatalogField,
  labelField: CatalogField | undefined
): [number, number] {
  if (labelField && field.fieldId === labelField.fieldId) {
    return [0, field.ordinal]
  }
  return [TYPE_MATCH_PRIORITY[field.fieldType] ?? 99, field.ordinal]
}

function comparePriority(
  left: CatalogField,
  right: CatalogField,
  labelField: CatalogField | undefined
): number {
  const [leftTier, leftOrdinal] = fieldMatchPriority(left, labelField)
  const [rightTier, rightOrdinal] = fieldMatchPriority(right, labelField)
  return leftTier - rightTier || leftOrdinal - rightOrdinal
}

function titleMatchTier(recordLabel: string, keywordFolded: string): number {
  const title = foldAsciiCase(recordLabel)
  if (title === keywordFolded) {
    return 0
  }
  if (title.startsWith(keywordFolded)) {
    return 1
  }
  if (title.includes(keywordFolded)) {
    return 2
  }
  return 3
}

function compareSearchMatches(
  left: BaseRecordSearchMatch,
  right: BaseRecordSearchMatch,
  keywordFolded: string,
  preferredTableId: string | undefined
): number {
  const tierDiff =
    titleMatchTier(left.recordLabel, keywordFolded) -
    titleMatchTier(right.recordLabel, keywordFolded)
  if (tierDiff !== 0) {
    return tierDiff
  }
  if (preferredTableId) {
    const leftPreferred = left.tableId === preferredTableId ? 0 : 1
    const rightPreferred = right.tableId === preferredTableId ? 0 : 1
    if (leftPreferred !== rightPreferred) {
      return leftPreferred - rightPreferred
    }
  }
  if (left.updatedAt !== right.updatedAt) {
    return left.updatedAt < right.updatedAt ? 1 : -1
  }
  if (left.recordId !== right.recordId) {
    return left.recordId < right.recordId ? -1 : 1
  }
  return 0
}

export class BaseRecordSearchQuery {
  private readonly config: SearchConfig

  constructor(
    private readonly db: SyncDatabase,
    private readonly catalog: CatalogStore,
    config?: { timeBudgetMs?: number; rowScanChunkSize?: number }
  ) {
    this.config = resolveConfig(config)
  }

  searchBaseRecords(
    baseId: string,
    keyword: string,
    options?: BaseRecordSearchOptions
  ): BaseRecordSearchResponse {
    this.catalog.getBase(baseId)
    if (typeof keyword !== 'string') {
      throw new JimoError('INVALID_QUERY', 'keyword must be a string')
    }
    const trimmedKeyword = keyword.trim()
    if (trimmedKeyword.length < 1 || trimmedKeyword.length > MAX_KEYWORD_LENGTH) {
      throw new JimoError(
        'INVALID_QUERY',
        `keyword must be between 1 and ${MAX_KEYWORD_LENGTH} characters`
      )
    }
    const resolvedOptions = resolveOptions(options)
    const activeTables = this.catalog.listTables(baseId)
    const activeById = new Map(activeTables.map((table) => [table.tableId, table]))
    if (resolvedOptions.tableIds) {
      for (const tableId of resolvedOptions.tableIds) {
        if (!activeById.has(tableId)) {
          throw new JimoError('NOT_FOUND', `Table not found: ${tableId}`)
        }
      }
    }
    const requestedTableIds = resolvedOptions.tableIds
      ? new Set(resolvedOptions.tableIds)
      : undefined
    const candidates = activeTables.filter(
      (table) => !requestedTableIds || requestedTableIds.has(table.tableId)
    )
    if (resolvedOptions.preferredTableId) {
      const preferredIndex = candidates.findIndex(
        (table) => table.tableId === resolvedOptions.preferredTableId
      )
      if (preferredIndex > 0) {
        const [preferred] = candidates.splice(preferredIndex, 1)
        if (preferred) {
          candidates.unshift(preferred)
        }
      }
    }

    const keywordFolded = foldAsciiCase(trimmedKeyword)
    const startMs = performance.now()
    const items: BaseRecordSearchMatch[] = []
    let searchedTableCount = 0
    let timeBudgetStopped = false
    let globalLimitCapped = false
    let perTableOverflow = false

    for (let index = 0; index < candidates.length; index += 1) {
      const table = candidates[index] as CatalogTable
      if (items.length >= resolvedOptions.limit) {
        if (index < candidates.length - 1) {
          globalLimitCapped = true
        }
        break
      }
      if (
        searchedTableCount > 0 &&
        performance.now() - startMs >= this.config.timeBudgetMs
      ) {
        timeBudgetStopped = true
        break
      }
      searchedTableCount += 1
      const fields = this.catalog.listFields(table.tableId)
      const plan = buildTablePlan(fields, trimmedKeyword, keywordFolded)
      if (!plan) {
        // A table with no effective predicate is still counted as searched.
        continue
      }
      const remainingLimit = resolvedOptions.limit - items.length
      const fetchLimit = Math.min(resolvedOptions.limitPerTable, remainingLimit)
      const scan = this.scanTable(table, plan, fetchLimit, startMs)
      if (scan.stoppedByTimeBudget) {
        timeBudgetStopped = true
      }
      const overflow = scan.rows.length > fetchLimit
      const usableRows = overflow ? scan.rows.slice(0, fetchLimit) : scan.rows
      for (const row of usableRows) {
        const match = this.buildMatch(table, plan, row, keywordFolded)
        if (match) {
          items.push(match)
        }
      }
      if (overflow) {
        if (fetchLimit === remainingLimit) {
          globalLimitCapped = true
        } else if (fetchLimit === resolvedOptions.limitPerTable) {
          perTableOverflow = true
        }
      }
      if (scan.stoppedByTimeBudget) {
        break
      }
      if (items.length >= resolvedOptions.limit) {
        if (index < candidates.length - 1) {
          globalLimitCapped = true
        }
        break
      }
    }

    items.sort((left, right) =>
      compareSearchMatches(left, right, keywordFolded, resolvedOptions.preferredTableId)
    )
    let truncatedReason: BaseRecordSearchTruncatedReason | undefined
    if (timeBudgetStopped) {
      truncatedReason = 'time_budget'
    } else if (globalLimitCapped) {
      truncatedReason = 'limit'
    } else if (perTableOverflow) {
      truncatedReason = 'per_table_limit'
    }
    return {
      keyword: trimmedKeyword,
      items: items.slice(0, resolvedOptions.limit),
      truncated: truncatedReason !== undefined,
      ...(truncatedReason === undefined ? {} : { truncatedReason }),
      searchedTableCount,
      totalTableCount: candidates.length
    }
  }

  private scanTable(
    table: CatalogTable,
    plan: TableSearchPlan,
    fetchLimit: number,
    startMs: number
  ): TableScanResult {
    const tableSql = quoteSqliteIdentifier(toPhysicalTableName(table.tableId))
    const range = this.db.get<{ min_id: number | bigint | null; max_id: number | bigint | null }>(
      `SELECT
         (SELECT rowid FROM ${tableSql} ORDER BY rowid ASC LIMIT 1) AS min_id,
         (SELECT rowid FROM ${tableSql} ORDER BY rowid DESC LIMIT 1) AS max_id`
    )
    if (!range || range.max_id === null || range.max_id === undefined) {
      return { rows: [], stoppedByTimeBudget: false }
    }
    const minId = Number(range.min_id)
    const maxId = Number(range.max_id)
    const needed = fetchLimit + 1
    if (maxId - minId < this.config.rowScanChunkSize) {
      const rows = this.db.all<Record<string, SyncDatabaseValue>>(
        `SELECT ${plan.selectSql} FROM ${tableSql}
         WHERE "_deleted_at" IS NULL AND (${plan.whereSql})
         ORDER BY rowid DESC LIMIT ?`,
        ...plan.whereParams,
        needed
      )
      return { rows, stoppedByTimeBudget: false }
    }

    const collected: Record<string, SyncDatabaseValue>[] = []
    let upper = maxId
    while (collected.length < needed && upper >= minId) {
      if (collected.length > 0 || upper !== maxId) {
        if (performance.now() - startMs >= this.config.timeBudgetMs) {
          return { rows: collected, stoppedByTimeBudget: true }
        }
      }
      const lower = upper - this.config.rowScanChunkSize
      const remaining = needed - collected.length
      const rows = this.db.all<Record<string, SyncDatabaseValue>>(
        `SELECT ${plan.selectSql} FROM ${tableSql}
         WHERE "_deleted_at" IS NULL AND (${plan.whereSql})
           AND rowid <= ? AND rowid > ?
         ORDER BY rowid DESC LIMIT ?`,
        ...plan.whereParams,
        upper,
        lower,
        remaining
      )
      collected.push(...rows)
      if (collected.length >= needed) {
        break
      }
      upper = lower
    }
    return { rows: collected, stoppedByTimeBudget: false }
  }

  private buildMatch(
    table: CatalogTable,
    plan: TableSearchPlan,
    row: Record<string, SyncDatabaseValue>,
    keywordFolded: string
  ): BaseRecordSearchMatch | null {
    const matches = plan.columns.filter((column) =>
      columnMatches(column, row[column.columnName], keywordFolded)
    )
    if (matches.length === 0) {
      return null
    }
    let best = matches[0] as SearchableColumn
    for (const candidate of matches) {
      if (comparePriority(candidate.field, best.field, plan.labelField) < 0) {
        best = candidate
      }
    }
    const recordId = String(row._id ?? '')
    const updatedAt = String(row._updated_at ?? '')
    const labelRaw = plan.labelField
      ? row[toPhysicalColumnName(plan.labelField.fieldId)]
      : undefined
    const label = normalizeSingleLine(readableLabel(plan.labelField, labelRaw))
    const snippet = buildSnippet(
      formatSearchableValue(best.field, row[best.columnName]),
      keywordFolded
    )
    return {
      baseId: table.baseId,
      tableId: table.tableId,
      tableName: table.displayName,
      recordId,
      recordLabel: label.length > 0 ? label : recordId,
      matchedFieldId: best.field.fieldId,
      matchedFieldName: best.field.displayName,
      matchedFieldType: best.field.fieldType,
      snippet,
      matchCount: matches.length,
      updatedAt
    }
  }
}
