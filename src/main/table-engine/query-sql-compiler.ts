import type { CatalogField, ColumnSummaryOp, FieldType } from '@shared/catalog/catalog-types'
import { COLUMN_SUMMARY_OPS } from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import {
  quoteSqliteIdentifier,
  toPhysicalColumnName,
  toPhysicalTableName
} from '@shared/identifiers/sql-identifier-guard'
import {
  QUERY_DSL_LIMITS,
  QUERY_OPERATORS,
  QUERY_VALUE_TYPES,
  type ColumnSummaryResult,
  type DataRecord,
  type ExpandedRelationItem,
  type QueryFilterNode,
  type QueryGroupSpec,
  type QuerySortSpec,
  type QuerySummarySpec,
  type RecordGroupBucket,
  type RecordQueryRequest,
  type SortDirection,
  type TypedQueryValue,
  type QueryValueType
} from '@shared/query-dsl/query-dsl-types'
import type { SyncDatabase, SyncDatabaseValue } from '../sqlite/sync-database'
import { decodeFieldValue, getRelationConfig } from './field-value-codec'

const MAX_KEYWORD_LENGTH = 200
const MAX_EXPANDS = 20
const GROUP_BUCKET_LIMIT = 500
const EXPAND_ID_CHUNK = 400
const TEXT_LIKE_TYPES: ReadonlySet<FieldType> = new Set([
  'short_text',
  'long_text',
  'url',
  'email',
  'single_select',
  'date',
  'datetime'
])
const SEARCHABLE_TYPES: ReadonlySet<FieldType> = new Set([
  'short_text',
  'long_text',
  'url',
  'email',
  'single_select',
  'multi_select'
])

export interface CompiledGroupPlan {
  fields: CatalogField[]
  directions: SortDirection[]
  sql: string
  params: SyncDatabaseValue[]
}

export interface CompiledExpandPlan {
  field: CatalogField
  targetTableId: string
  labelFieldId: string
  includeDeleted: boolean
}

export interface CompiledSummaryOverflowRecovery {
  /** Every non-integer-SUM aggregate plus COUNT(*), evaluated in one retry query. */
  sql: string
  /** Integer SUMs retried independently so only a truly overflowing column changes semantics. */
  integerSums: Array<{
    index: number
    sumSql: string
    fallbackSql: string
  }>
}

export interface CompiledSummaryPlan {
  specs: QuerySummarySpec[]
  fields: CatalogField[]
  sql: string
  params: SyncDatabaseValue[]
  /**
   * Integer SUM() throws SQLite `integer overflow` past int64. Recovery is per aggregate so an
   * overflowing sum never changes the exactness of unrelated sums or an all-null column's null.
   */
  overflowRecovery?: CompiledSummaryOverflowRecovery
}

export interface CompiledRecordQuery {
  sql: string
  params: SyncDatabaseValue[]
  countSql: string
  countParams: SyncDatabaseValue[]
  limit: number
  offset: number
  groups?: CompiledGroupPlan
  expands: CompiledExpandPlan[]
  summaries?: CompiledSummaryPlan
}

interface Clause {
  sql: string
  params: SyncDatabaseValue[]
}

function invalidQuery(message: string, details?: Record<string, unknown>): never {
  throw new JimoError('INVALID_QUERY', message, details)
}

/** Escapes LIKE metacharacters so user input can never widen the match pattern. */
export function escapeLikePattern(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
}

function columnExpr(field: CatalogField): string {
  return quoteSqliteIdentifier(toPhysicalColumnName(field.fieldId))
}

const UNIVERSAL_SUMMARY_OPS: ReadonlySet<ColumnSummaryOp> = new Set([
  'count_all',
  'count_filled',
  'count_empty',
  'percent_filled',
  'percent_empty',
  'count_unique'
])

/** Summary operators are constrained per field type so SQLite never coerces text into numbers. */
export function isSummaryOpSupportedForField(
  fieldType: FieldType,
  op: ColumnSummaryOp
): boolean {
  if (UNIVERSAL_SUMMARY_OPS.has(op)) {
    return true
  }
  switch (fieldType) {
    case 'integer':
    case 'decimal':
      return op === 'sum' || op === 'avg' || op === 'min' || op === 'max'
    case 'date':
    case 'datetime':
      return op === 'earliest' || op === 'latest'
    case 'boolean':
      return op === 'checked_count' || op === 'checked_percent'
    default:
      return false
  }
}

function readTypedQueryValue(
  node: Extract<QueryFilterNode, { kind: 'predicate' }>
): TypedQueryValue {
  if (
    !node.value ||
    typeof node.value !== 'object' ||
    Array.isArray(node.value) ||
    !('value' in node.value) ||
    typeof node.value.type !== 'string' ||
    !(QUERY_VALUE_TYPES as readonly string[]).includes(node.value.type)
  ) {
    invalidQuery(`Operator ${node.operator} requires a valid TypedQueryValue`)
  }
  return node.value
}

function assertValueMatchesType(type: QueryValueType, value: unknown): void {
  switch (type) {
    case 'STRING':
      if (typeof value !== 'string') {
        invalidQuery('STRING query value must be a string')
      }
      return
    case 'STRING_ARRAY':
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
        invalidQuery('STRING_ARRAY query value must be an array of strings')
      }
      return
    case 'INTEGER':
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        invalidQuery('INTEGER query value must be a safe integer')
      }
      return
    case 'DECIMAL': {
      const parsed = typeof value === 'string' ? Number(value) : value
      if (
        (typeof value !== 'number' && typeof value !== 'string') ||
        value === '' ||
        (typeof value === 'string' && value.trim() === '') ||
        typeof parsed !== 'number' ||
        !Number.isFinite(parsed)
      ) {
        invalidQuery('DECIMAL query value must be a finite number or numeric string')
      }
      return
    }
    case 'BOOLEAN':
      if (typeof value !== 'boolean') {
        invalidQuery('BOOLEAN query value must be a boolean')
      }
      return
    case 'DATE':
      if (typeof value !== 'string' || !isQueryDate(value)) {
        invalidQuery('DATE query value must be a YYYY-MM-DD string')
      }
      return
    case 'DATETIME':
      if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value) ||
        Number.isNaN(Date.parse(value))
      ) {
        invalidQuery('DATETIME query value must be an ISO-8601 datetime string')
      }
      return
    case 'JSON':
      try {
        if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
          invalidQuery('JSON query value is not serializable')
        }
        JSON.stringify(value)
      } catch {
        invalidQuery('JSON query value is not serializable')
      }
      return
    case 'RECORD_ID':
      if (typeof value !== 'string' || !RECORD_ID_PATTERN.test(value)) {
        invalidQuery('RECORD_ID query value must be a record identifier')
      }
      return
    case 'RECORD_ID_ARRAY':
      if (
        !Array.isArray(value) ||
        value.some((item) => typeof item !== 'string' || !RECORD_ID_PATTERN.test(item))
      ) {
        invalidQuery('RECORD_ID_ARRAY query value must be an array of record identifiers')
      }
      return
  }
}

function assertQueryTypeCompatibleWithField(
  field: CatalogField,
  operator: string,
  type: QueryValueType
): void {
  const relationConfig = getRelationConfig(field)
  switch (field.fieldType) {
    case 'short_text':
    case 'long_text':
    case 'url':
    case 'email':
    case 'single_select':
      if (type !== 'STRING') {
        incompatible(field, operator, type)
      }
      return
    case 'date':
      if (type !== 'DATE') {
        incompatible(field, operator, type)
      }
      return
    case 'datetime':
      if (type !== 'DATETIME') {
        incompatible(field, operator, type)
      }
      return
    case 'integer':
      if (type !== 'INTEGER') {
        incompatible(field, operator, type)
      }
      return
    case 'decimal':
      if (type !== 'DECIMAL') {
        incompatible(field, operator, type)
      }
      return
    case 'boolean':
      if (type !== 'BOOLEAN') {
        incompatible(field, operator, type)
      }
      return
    case 'multi_select':
      if (operator === 'CONTAINS') {
        if (type !== 'STRING' && type !== 'STRING_ARRAY') {
          incompatible(field, operator, type)
        }
        return
      }
      if ((operator === 'EQ' || operator === 'NE') && type === 'STRING_ARRAY') {
        return
      }
      incompatible(field, operator, type)
      return
    case 'relation':
      if (relationConfig?.cardinality === 'MULTIPLE') {
        if (operator === 'CONTAINS') {
          if (type !== 'RECORD_ID' && type !== 'RECORD_ID_ARRAY') {
            incompatible(field, operator, type)
          }
          return
        }
        if ((operator === 'EQ' || operator === 'NE') && type === 'RECORD_ID_ARRAY') {
          return
        }
        incompatible(field, operator, type)
        return
      }
      if (
        (operator === 'EQ' || operator === 'NE' || operator === 'CONTAINS') &&
        type === 'RECORD_ID'
      ) {
        return
      }
      incompatible(field, operator, type)
      return
    case 'json':
    case 'attachment':
      if ((operator === 'EQ' || operator === 'NE') && type === 'JSON') {
        return
      }
      incompatible(field, operator, type)
      return
  }
}

function incompatible(field: CatalogField, operator: string, type: QueryValueType): never {
  invalidQuery(`Query value type ${type} is not compatible with ${field.fieldType} and ${operator}`, {
    fieldId: field.fieldId,
    fieldType: field.fieldType,
    operator,
    valueType: type
  })
}

const QUERY_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const RECORD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

function isQueryDate(value: string): boolean {
  const match = QUERY_DATE_PATTERN.exec(value)
  if (!match) {
    return false
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

function bindComparisonValue(field: CatalogField, raw: unknown): SyncDatabaseValue {
  switch (field.fieldType) {
    case 'integer':
      if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) {
        invalidQuery(`Field ${field.displayName} requires an integer value`)
      }
      return raw
    case 'decimal': {
      const parsed = typeof raw === 'string' ? Number(raw) : raw
      if (typeof parsed !== 'number' || !Number.isFinite(parsed)) {
        invalidQuery(`Field ${field.displayName} requires a finite numeric value`)
      }
      return parsed
    }
    case 'boolean':
      if (typeof raw !== 'boolean') {
        invalidQuery(`Field ${field.displayName} requires a boolean value`)
      }
      return raw ? 1 : 0
    case 'json':
    case 'attachment':
      return JSON.stringify(raw)
    case 'multi_select':
      if (!Array.isArray(raw)) {
        invalidQuery(`Field ${field.displayName} requires an array of option keys`)
      }
      return JSON.stringify(raw)
    case 'relation': {
      const config = getRelationConfig(field)
      if (config?.cardinality === 'MULTIPLE') {
        if (!Array.isArray(raw)) {
          invalidQuery(`Field ${field.displayName} requires an array of record identifiers`)
        }
        return JSON.stringify(raw)
      }
      if (typeof raw !== 'string') {
        invalidQuery(`Field ${field.displayName} requires a record identifier`)
      }
      return raw
    }
    case 'short_text':
    case 'long_text':
    case 'date':
    case 'datetime':
    case 'single_select':
    case 'url':
    case 'email':
      if (typeof raw !== 'string') {
        invalidQuery(`Field ${field.displayName} requires a string value`)
      }
      return raw
  }
}

function bindLikeValue(
  field: CatalogField,
  raw: unknown,
  mode: 'contains' | 'starts' | 'ends'
): string {
  if (typeof raw !== 'string') {
    invalidQuery(`Field ${field.displayName} requires a string value for pattern matching`)
  }
  const escaped = escapeLikePattern(raw)
  if (mode === 'contains') {
    return `%${escaped}%`
  }
  return mode === 'starts' ? `${escaped}%` : `%${escaped}`
}

function normalizeContainsValues(field: CatalogField, raw: unknown): string[] {
  if (typeof raw === 'string') {
    return [raw]
  }
  if (Array.isArray(raw) && raw.every((item): item is string => typeof item === 'string')) {
    return raw
  }
  invalidQuery(`Field ${field.displayName} requires a string or string array for CONTAINS`)
}

function compileContains(field: CatalogField, raw: unknown): Clause {
  const column = columnExpr(field)
  const config = getRelationConfig(field)
  if (field.fieldType === 'multi_select' || config?.cardinality === 'MULTIPLE') {
    const values = normalizeContainsValues(field, raw)
    if (values.length === 0) {
      return { sql: '0 = 1', params: [] }
    }
    const placeholders = values.map(() => '?').join(', ')
    return {
      sql: `EXISTS (SELECT 1 FROM json_each(${column}) AS jt_json WHERE jt_json.value IN (${placeholders}))`,
      params: values
    }
  }
  if (
    !TEXT_LIKE_TYPES.has(field.fieldType) &&
    field.fieldType !== 'relation' &&
    field.fieldType !== 'attachment'
  ) {
    invalidQuery(`Operator CONTAINS is not supported for ${field.fieldType}`)
  }
  return {
    sql: `${column} LIKE ? ESCAPE '\\'`,
    params: [bindLikeValue(field, raw, 'contains')]
  }
}

function compilePredicate(
  node: Extract<QueryFilterNode, { kind: 'predicate' }>,
  field: CatalogField
): Clause {
  if (
    typeof node.operator !== 'string' ||
    !(QUERY_OPERATORS as readonly string[]).includes(node.operator)
  ) {
    invalidQuery(`Unsupported query operator: ${String(node.operator)}`)
  }
  const column = columnExpr(field)
  if (node.operator === 'IS_NULL') {
    return { sql: `${column} IS NULL`, params: [] }
  }
  if (node.operator === 'IS_NOT_NULL') {
    return { sql: `${column} IS NOT NULL`, params: [] }
  }
  const typedValue = readTypedQueryValue(node)
  assertValueMatchesType(typedValue.type, typedValue.value)
  assertQueryTypeCompatibleWithField(field, node.operator, typedValue.type)
  const raw = typedValue.value
  if (raw === null || raw === undefined) {
    invalidQuery(`Use IS_NULL or IS_NOT_NULL for null checks on field ${field.displayName}`)
  }
  if (node.operator === 'CONTAINS') {
    return compileContains(field, raw)
  }
  if (node.operator === 'STARTS_WITH' || node.operator === 'ENDS_WITH') {
    if (!TEXT_LIKE_TYPES.has(field.fieldType)) {
      invalidQuery(`Operator ${node.operator} is not supported for ${field.fieldType}`)
    }
    return {
      sql: `${column} LIKE ? ESCAPE '\\'`,
      params: [bindLikeValue(field, raw, node.operator === 'STARTS_WITH' ? 'starts' : 'ends')]
    }
  }
  if (
    field.fieldType === 'multi_select' ||
    field.fieldType === 'attachment' ||
    field.fieldType === 'json' ||
    (field.fieldType === 'relation' && getRelationConfig(field)?.cardinality === 'MULTIPLE')
  ) {
    if (node.operator !== 'EQ' && node.operator !== 'NE') {
      invalidQuery(`Operator ${node.operator} is not supported for ${field.fieldType}`)
    }
  }
  const sqlOperatorByQuery: Record<
    'EQ' | 'NE' | 'LT' | 'LTE' | 'GT' | 'GTE',
    string
  > = {
    EQ: '=',
    NE: '<>',
    LT: '<',
    LTE: '<=',
    GT: '>',
    GTE: '>='
  }
  const sqlOperator = sqlOperatorByQuery[node.operator]
  return {
    sql: `${column} ${sqlOperator} ?`,
    params: [bindComparisonValue(field, raw)]
  }
}

function assertFilterBudget(node: QueryFilterNode | undefined): void {
  if (!node) {
    return
  }
  // Iterative traversal rejects depth/node overruns before a deep chain can overflow the stack.
  const stack: Array<{ node: QueryFilterNode; depth: number }> = [{ node, depth: 1 }]
  let nodes = 0
  while (stack.length > 0) {
    const current = stack.pop() as { node: QueryFilterNode; depth: number }
    if (current.depth > QUERY_DSL_LIMITS.maxFilterDepth) {
      invalidQuery(`Filter depth exceeds ${QUERY_DSL_LIMITS.maxFilterDepth}`)
    }
    nodes += 1
    if (nodes > QUERY_DSL_LIMITS.maxFilterNodes) {
      invalidQuery(`Filter node count exceeds ${QUERY_DSL_LIMITS.maxFilterNodes}`)
    }
    const filterNode = current.node
    if (!filterNode || typeof filterNode !== 'object') {
      invalidQuery('Filter node must be an object')
    }
    if (
      filterNode.kind !== 'matchAll' &&
      filterNode.kind !== 'predicate' &&
      filterNode.kind !== 'and' &&
      filterNode.kind !== 'or'
    ) {
      invalidQuery(`Unknown filter node kind: ${String(filterNode.kind)}`)
    }
    if (filterNode.kind !== 'and' && filterNode.kind !== 'or') {
      continue
    }
    if (!Array.isArray(filterNode.children)) {
      invalidQuery(`${filterNode.kind} filter node requires a children array`)
    }
    for (const child of filterNode.children) {
      stack.push({ node: child, depth: current.depth + 1 })
    }
  }
}

function compileFilter(
  node: QueryFilterNode | undefined,
  fieldById: Map<string, CatalogField>
): Clause {
  if (!node) {
    return { sql: '1 = 1', params: [] }
  }
  if (typeof node !== 'object') {
    invalidQuery('Filter node must be an object')
  }
  switch (node.kind) {
    case 'matchAll':
      return { sql: '1 = 1', params: [] }
    case 'and':
    case 'or': {
      if (!Array.isArray(node.children)) {
        invalidQuery(`${node.kind} filter node requires a children array`)
      }
      if (node.children.length === 0) {
        return { sql: node.kind === 'and' ? '1 = 1' : '0 = 1', params: [] }
      }
      const children = node.children.map((child) => compileFilter(child, fieldById))
      return {
        sql: `(${children.map((child) => child.sql).join(node.kind === 'and' ? ' AND ' : ' OR ')})`,
        params: children.flatMap((child) => child.params)
      }
    }
    case 'predicate': {
      if (typeof node.fieldId !== 'string') {
        invalidQuery('Predicate fieldId must be a string')
      }
      const field = fieldById.get(node.fieldId)
      if (!field) {
        invalidQuery(`Unknown filter field: ${node.fieldId}`)
      }
      return compilePredicate(node, field)
    }
  }
}

function validateSorts(
  sorts: QuerySortSpec[] | undefined,
  fieldById: Map<string, CatalogField>
): QuerySortSpec[] {
  if (sorts === undefined) {
    return []
  }
  if (!Array.isArray(sorts)) {
    invalidQuery('sorts must be an array')
  }
  if (sorts.length > QUERY_DSL_LIMITS.maxSorts) {
    invalidQuery(`At most ${QUERY_DSL_LIMITS.maxSorts} sorts are allowed`)
  }
  return sorts.map((spec) => {
    if (!spec || typeof spec !== 'object' || typeof spec.fieldId !== 'string') {
      invalidQuery('Each sort requires a fieldId')
    }
    if (!fieldById.has(spec.fieldId)) {
      invalidQuery(`Unknown sort field: ${spec.fieldId}`)
    }
    if (spec.direction !== 'ASC' && spec.direction !== 'DESC') {
      invalidQuery(`Invalid sort direction: ${String(spec.direction)}`)
    }
    return spec
  })
}

function validateGroups(
  groups: QueryGroupSpec[] | undefined,
  fieldById: Map<string, CatalogField>
): QueryGroupSpec[] {
  if (groups === undefined) {
    return []
  }
  if (!Array.isArray(groups)) {
    invalidQuery('groups must be an array')
  }
  if (groups.length > QUERY_DSL_LIMITS.maxGroups) {
    invalidQuery(`At most ${QUERY_DSL_LIMITS.maxGroups} groups are allowed`)
  }
  return groups.map((spec) => {
    if (!spec || typeof spec !== 'object' || typeof spec.fieldId !== 'string') {
      invalidQuery('Each group requires a fieldId')
    }
    if (!fieldById.has(spec.fieldId)) {
      invalidQuery(`Unknown group field: ${spec.fieldId}`)
    }
    if (spec.direction !== 'ASC' && spec.direction !== 'DESC') {
      invalidQuery(`Invalid group direction: ${String(spec.direction)}`)
    }
    return spec
  })
}

function compileSearchKeyword(keyword: string | undefined, fields: CatalogField[]): Clause {
  if (keyword === undefined) {
    return { sql: '1 = 1', params: [] }
  }
  if (typeof keyword !== 'string') {
    invalidQuery('searchKeyword must be a string')
  }
  const trimmed = keyword.trim()
  if (trimmed.length === 0) {
    return { sql: '1 = 1', params: [] }
  }
  if (trimmed.length > MAX_KEYWORD_LENGTH) {
    invalidQuery(`searchKeyword exceeds ${MAX_KEYWORD_LENGTH} characters`)
  }
  const pattern = `%${escapeLikePattern(trimmed)}%`
  const searchable = fields.filter((field) => SEARCHABLE_TYPES.has(field.fieldType))
  if (searchable.length === 0) {
    return { sql: '1 = 1', params: [] }
  }
  return {
    sql: `(${searchable.map((field) => `${columnExpr(field)} LIKE ? ESCAPE '\\'`).join(' OR ')})`,
    params: searchable.map(() => pattern)
  }
}

function compileExpands(
  expands: RecordQueryRequest['expands'],
  fieldById: Map<string, CatalogField>
): CompiledExpandPlan[] {
  if (expands === undefined) {
    return []
  }
  if (!Array.isArray(expands)) {
    invalidQuery('expands must be an array')
  }
  if (expands.length > MAX_EXPANDS) {
    invalidQuery(`At most ${MAX_EXPANDS} expands are allowed`)
  }
  const seen = new Set<string>()
  const plans: CompiledExpandPlan[] = []
  for (const expand of expands) {
    if (!expand || typeof expand !== 'object' || typeof expand.fieldId !== 'string') {
      invalidQuery('Each expand requires a fieldId')
    }
    const field = fieldById.get(expand.fieldId)
    if (!field) {
      invalidQuery(`Unknown expand field: ${expand.fieldId}`)
    }
    if (field.fieldType !== 'relation') {
      invalidQuery(`expands only supports relation fields: ${field.fieldId}`)
    }
    const config = getRelationConfig(field)
    if (!config) {
      invalidQuery(`Relation field is missing its definition: ${field.fieldId}`)
    }
    if (seen.has(field.fieldId)) {
      continue
    }
    seen.add(field.fieldId)
    plans.push({
      field,
      targetTableId: config.targetTableId,
      labelFieldId: config.labelFieldId,
      includeDeleted: expand.includeDeleted === true
    })
  }
  return plans
}

function selectedColumns(fields: CatalogField[]): string {
  const system = ['_id', '_version', '_created_at', '_updated_at', '_deleted_at'].map((column) =>
    quoteSqliteIdentifier(column)
  )
  const custom = fields.map((field) => columnExpr(field))
  return [...system, ...custom].join(', ')
}

function isJsonArrayLikeField(field: CatalogField): boolean {
  if (field.fieldType === 'multi_select' || field.fieldType === 'attachment') {
    return true
  }
  return field.fieldType === 'relation' && getRelationConfig(field)?.cardinality === 'MULTIPLE'
}

/** One physical value counts as filled; JSON arrays additionally treat '[]' as empty. */
function filledCondition(field: CatalogField): string {
  const column = columnExpr(field)
  if (TEXT_LIKE_TYPES.has(field.fieldType)) {
    return `(${column} IS NOT NULL AND ${column} <> '')`
  }
  if (isJsonArrayLikeField(field)) {
    return `(${column} IS NOT NULL AND ${column} <> '' AND ${column} <> '[]')`
  }
  return `(${column} IS NOT NULL)`
}

function emptyCondition(field: CatalogField): string {
  const column = columnExpr(field)
  if (TEXT_LIKE_TYPES.has(field.fieldType)) {
    return `(${column} IS NULL OR ${column} = '')`
  }
  if (isJsonArrayLikeField(field)) {
    return `(${column} IS NULL OR ${column} = '' OR ${column} = '[]')`
  }
  return `(${column} IS NULL)`
}

function summaryAggregateExpression(
  field: CatalogField,
  op: ColumnSummaryOp,
  index: number
): string {
  const column = columnExpr(field)
  const alias = `AS summary_${index}`
  switch (op) {
    case 'count_all':
      return `COUNT(*) ${alias}`
    case 'count_filled':
      return `COUNT(CASE WHEN ${filledCondition(field)} THEN 1 END) ${alias}`
    case 'count_empty':
      return `COUNT(CASE WHEN ${emptyCondition(field)} THEN 1 END) ${alias}`
    case 'percent_filled':
      return `ROUND(COUNT(CASE WHEN ${filledCondition(field)} THEN 1 END) * 100.0 / COUNT(*), 2) ${alias}`
    case 'percent_empty':
      return `ROUND(COUNT(CASE WHEN ${emptyCondition(field)} THEN 1 END) * 100.0 / COUNT(*), 2) ${alias}`
    case 'count_unique':
      return `COUNT(DISTINCT ${column}) ${alias}`
    case 'sum':
      // Reading the plan with setReadBigInts keeps int64 sums exact; an int64 overflow is
      // recovered per aggregate instead of aborting the whole record query.
      return `SUM(${column}) ${alias}`
    case 'avg':
      return `AVG(${column}) ${alias}`
    case 'min':
      return `MIN(${column}) ${alias}`
    case 'max':
      return `MAX(${column}) ${alias}`
    case 'earliest':
      return `MIN(${column}) ${alias}`
    case 'latest':
      return `MAX(${column}) ${alias}`
    case 'checked_count':
      return `COUNT(CASE WHEN ${column} = 1 THEN 1 END) ${alias}`
    case 'checked_percent':
      return `ROUND(COUNT(CASE WHEN ${column} = 1 THEN 1 END) * 100.0 / COUNT(*), 2) ${alias}`
  }
}

/**
 * One integer SUM read in isolation. The primary form keeps int64 exactness; the REAL fallback
 * only runs when this column alone overflows, and CASE keeps an all-null column at null not 0.
 */
function integerSumRecoverySql(
  field: CatalogField,
  table: string,
  whereSql: string,
  realFallback: boolean
): string {
  const column = columnExpr(field)
  const expression = realFallback
    ? `CASE WHEN COUNT(${column}) = 0 THEN NULL ELSE TOTAL(${column}) END`
    : `SUM(${column})`
  return `SELECT ${expression} AS val FROM ${table} WHERE ${whereSql}`
}

function compileSummaries(
  requested: QuerySummarySpec[] | undefined,
  fieldById: Map<string, CatalogField>,
  table: string,
  whereSql: string,
  whereParams: SyncDatabaseValue[]
): CompiledSummaryPlan | undefined {
  if (requested === undefined) {
    return undefined
  }
  if (!Array.isArray(requested)) {
    invalidQuery('summaries must be an array')
  }
  // An explicitly empty array means "no summary plan"; emitting `SELECT , COUNT(*)` is invalid SQL.
  if (requested.length === 0) {
    return undefined
  }
  if (requested.length > QUERY_DSL_LIMITS.maxSummaries) {
    invalidQuery(`At most ${QUERY_DSL_LIMITS.maxSummaries} summaries are allowed`)
  }
  const seenFieldIds = new Set<string>()
  const specs: QuerySummarySpec[] = []
  const fields: CatalogField[] = []
  const expressions: string[] = []
  const integerSumIndexes: number[] = []
  for (const spec of requested) {
    if (!spec || typeof spec !== 'object' || typeof spec.fieldId !== 'string') {
      invalidQuery('Each summary requires a fieldId')
    }
    if (seenFieldIds.has(spec.fieldId)) {
      invalidQuery(`Duplicate summary field: ${spec.fieldId}`)
    }
    if (
      typeof spec.op !== 'string' ||
      !(COLUMN_SUMMARY_OPS as readonly string[]).includes(spec.op)
    ) {
      invalidQuery(`Unsupported summary operator: ${String(spec.op)}`)
    }
    const field = fieldById.get(spec.fieldId)
    if (!field) {
      invalidQuery(`Unknown summary field: ${spec.fieldId}`)
    }
    if (!isSummaryOpSupportedForField(field.fieldType, spec.op)) {
      invalidQuery(`Summary operator ${spec.op} is not supported for ${field.fieldType}`, {
        fieldId: spec.fieldId,
        fieldType: field.fieldType,
        op: spec.op
      })
    }
    seenFieldIds.add(spec.fieldId)
    specs.push({ fieldId: spec.fieldId, op: spec.op })
    fields.push(field)
    const index = specs.length - 1
    expressions.push(summaryAggregateExpression(field, spec.op, index))
    if (spec.op === 'sum' && field.fieldType === 'integer') {
      integerSumIndexes.push(index)
    }
  }
  const selectFor = (expressionList: string[]): string =>
    `SELECT ${[...expressionList, 'COUNT(*) AS summary_total'].join(', ')} FROM ${table} WHERE ${whereSql}`
  const plan: CompiledSummaryPlan = {
    specs,
    fields,
    sql: selectFor(expressions),
    params: whereParams
  }
  if (integerSumIndexes.length > 0) {
    const integerSumIndexSet = new Set(integerSumIndexes)
    plan.overflowRecovery = {
      sql: selectFor(expressions.filter((_expression, index) => !integerSumIndexSet.has(index))),
      integerSums: integerSumIndexes.map((index) => ({
        index,
        sumSql: integerSumRecoverySql(fields[index], table, whereSql, false),
        fallbackSql: integerSumRecoverySql(fields[index], table, whereSql, true)
      }))
    }
  }
  return plan
}

/** Decodes one aggregate row; an empty filtered set yields 0 percentages and null numeric summaries. */
export function decodeColumnSummaries(
  plan: CompiledSummaryPlan,
  row: Record<string, SyncDatabaseValue> | undefined
): Record<string, ColumnSummaryResult> {
  const total = Number(row?.summary_total ?? 0)
  const summaries: Record<string, ColumnSummaryResult> = {}
  plan.specs.forEach((spec, index) => {
    const raw = row?.[`summary_${index}`]
    summaries[spec.fieldId] = {
      fieldId: spec.fieldId,
      op: spec.op,
      value: decodeSummaryValue(spec.op, raw, total)
    }
  })
  return summaries
}

/**
 * Keeps safe integers as numbers and preserves unsafe ones as exact decimal strings, which the
 * result contract already allows (`ColumnSummaryResult.value: number | string | null`).
 */
function decodeAggregateNumber(raw: unknown): number | string | null {
  if (raw === null || raw === undefined) {
    return null
  }
  if (typeof raw === 'bigint') {
    return raw >= BigInt(-Number.MAX_SAFE_INTEGER) && raw <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(raw)
      : raw.toString()
  }
  const value = Number(raw)
  if (Number.isFinite(value)) {
    return value
  }
  if (Number.isNaN(value)) {
    return null
  }
  // JSON would serialize ±Infinity as null; surface it explicitly instead of losing the overflow.
  return value > 0 ? 'Infinity' : '-Infinity'
}

function decodeSummaryValue(
  op: ColumnSummaryOp,
  raw: SyncDatabaseValue | undefined,
  total: number
): number | string | null {
  switch (op) {
    case 'count_all':
      return total
    case 'count_filled':
    case 'count_empty':
    case 'count_unique':
    case 'checked_count':
      return raw === null || raw === undefined
        ? 0
        : (decodeAggregateNumber(raw) ?? 0)
    case 'percent_filled':
    case 'percent_empty':
    case 'checked_percent':
      if (total === 0 || raw === null || raw === undefined) {
        return 0
      }
      return Math.round(Number(raw) * 100) / 100
    case 'sum':
    case 'avg':
    case 'min':
    case 'max':
      return decodeAggregateNumber(raw)
    case 'earliest':
    case 'latest':
      return raw === null || raw === undefined ? null : String(raw)
  }
}

/**
 * Compiles a Query DSL request into 100% parameterized SQL plus expand metadata.
 * Every identifier comes from the guard; every user value is bound.
 */
export function compileRecordQuery(
  tableId: string,
  request: RecordQueryRequest,
  fields: CatalogField[]
): CompiledRecordQuery {
  if (request === null || typeof request !== 'object' || Array.isArray(request)) {
    invalidQuery('Query request must be an object')
  }
  const fieldById = new Map(fields.map((field) => [field.fieldId, field]))
  assertFilterBudget(request.filter)
  const limit = request.limit === undefined ? QUERY_DSL_LIMITS.defaultPageSize : request.limit
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < QUERY_DSL_LIMITS.minPageSize ||
    limit > QUERY_DSL_LIMITS.maxPageSize
  ) {
    invalidQuery(
      `limit must be an integer between ${QUERY_DSL_LIMITS.minPageSize} and ${QUERY_DSL_LIMITS.maxPageSize}`
    )
  }
  const offset = request.offset === undefined ? 0 : request.offset
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
    invalidQuery('offset must be a non-negative integer')
  }
  const sorts = validateSorts(request.sorts, fieldById)
  const groups = validateGroups(request.groups, fieldById)
  const expands = compileExpands(request.expands, fieldById)
  const filterClause = compileFilter(request.filter, fieldById)
  const searchClause = compileSearchKeyword(request.searchKeyword, fields)
  const whereSql = `"_deleted_at" IS NULL AND (${filterClause.sql}) AND (${searchClause.sql})`
  const whereParams = [...filterClause.params, ...searchClause.params]
  const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
  const column = (fieldId: string): string => columnExpr(fieldById.get(fieldId) as CatalogField)
  // Grouping requires the page to stay contiguous per group tuple; group keys
  // therefore lead ORDER BY and win over any conflicting user sort.
  const groupedFieldIds = new Set(groups.map((group) => group.fieldId))
  const groupOrderBy = groups
    .map((group) => `${column(group.fieldId)} ${group.direction}`)
    .join(', ')
  const orderBy = [
    ...(groupOrderBy ? [groupOrderBy] : []),
    ...sorts
      .filter((sort) => !groupedFieldIds.has(sort.fieldId))
      .map((sort) => `${column(sort.fieldId)} ${sort.direction}`),
    '"_id" ASC'
  ].join(', ')
  const compiled: CompiledRecordQuery = {
    sql: `SELECT ${selectedColumns(fields)} FROM ${table} WHERE ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    params: [...whereParams, limit, offset],
    countSql: `SELECT COUNT(*) AS total FROM ${table} WHERE ${whereSql}`,
    countParams: whereParams,
    limit,
    offset,
    expands
  }
  const summaryPlan = compileSummaries(request.summaries, fieldById, table, whereSql, whereParams)
  if (summaryPlan) {
    compiled.summaries = summaryPlan
  }
  if (groups.length > 0) {
    const groupColumns = groups.map((group) => column(group.fieldId))
    applyGroupPlan(
      compiled,
      groups,
      groupColumns,
      groupOrderBy,
      table,
      whereSql,
      whereParams,
      fieldById
    )
  }
  return compiled
}

function applyGroupPlan(
  compiled: CompiledRecordQuery,
  groups: QueryGroupSpec[],
  groupColumns: string[],
  groupOrderBy: string,
  table: string,
  whereSql: string,
  whereParams: SyncDatabaseValue[],
  fieldById: Map<string, CatalogField>
): void {
  compiled.groups = {
    fields: groups.map((group) => fieldById.get(group.fieldId) as CatalogField),
    directions: groups.map((group) => group.direction),
    sql: `SELECT ${groupColumns.map((columnRef, index) => `${columnRef} AS group_${index}`).join(', ')}, COUNT(*) AS group_count FROM ${table} WHERE ${whereSql} GROUP BY ${groupColumns.join(', ')} ORDER BY ${groupOrderBy} LIMIT ${GROUP_BUCKET_LIMIT}`,
    params: whereParams
  }
}

export function decodeGroupBuckets(
  plan: CompiledGroupPlan,
  rows: Record<string, SyncDatabaseValue>[]
): RecordGroupBucket[] {
  return rows.map((row) => {
    const values = plan.fields.map((field, index) =>
      decodeFieldValue(field, row[`group_${index}`])
    )
    return {
      groupValue: values.length === 1 ? values[0] : values,
      count: Number(row.group_count)
    }
  })
}

function labelToText(field: CatalogField, raw: SyncDatabaseValue | undefined): string {
  const decoded = decodeFieldValue(field, raw)
  if (decoded === null || decoded === undefined) {
    return ''
  }
  if (Array.isArray(decoded)) {
    return decoded.map((item) => String(item)).join(', ')
  }
  if (typeof decoded === 'object') {
    return JSON.stringify(decoded)
  }
  return String(decoded)
}

function extractRelationIds(field: CatalogField, value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string')
  }
  if (getRelationConfig(field)?.cardinality === 'SINGLE' && value !== null) {
    return []
  }
  return []
}

/**
 * Batch-loads relation labels and fills `expandedRelations` on each record.
 * Missing/deleted targets are omitted unless `includeDeleted` is set.
 */
export function attachExpandedRelations(
  db: SyncDatabase,
  plans: CompiledExpandPlan[],
  records: DataRecord[],
  lookupFields: (tableId: string) => CatalogField[]
): void {
  if (plans.length === 0) {
    return
  }
  for (const plan of plans) {
    const targetFields = lookupFields(plan.targetTableId)
    const labelField = targetFields.find((field) => field.fieldId === plan.labelFieldId)
    if (!labelField) {
      invalidQuery(
        `Relation label field ${plan.labelFieldId} does not exist on table ${plan.targetTableId}`
      )
    }
    const idsByRecord = new Map<string, string[]>()
    const allIds = new Set<string>()
    for (const record of records) {
      const ids = extractRelationIds(plan.field, record.fields[plan.field.fieldId])
      idsByRecord.set(record.id, ids)
      for (const id of ids) {
        allIds.add(id)
      }
    }
    const expandedById = new Map<string, ExpandedRelationItem>()
    const idList = [...allIds]
    for (let start = 0; start < idList.length; start += EXPAND_ID_CHUNK) {
      const chunk = idList.slice(start, start + EXPAND_ID_CHUNK)
      const placeholders = chunk.map(() => '?').join(', ')
      const deletedFilter = plan.includeDeleted ? '' : ' AND "_deleted_at" IS NULL'
      const labelColumn = quoteSqliteIdentifier(toPhysicalColumnName(labelField.fieldId))
      const rows = db.all<Record<string, SyncDatabaseValue>>(
        `SELECT "_id", "_deleted_at", ${labelColumn}
         FROM ${quoteSqliteIdentifier(toPhysicalTableName(plan.targetTableId))}
         WHERE "_id" IN (${placeholders})${deletedFilter}`,
        ...chunk
      )
      for (const row of rows) {
        const recordId = String(row._id)
        expandedById.set(recordId, {
          recordId,
          label: labelToText(labelField, row[toPhysicalColumnName(labelField.fieldId)]),
          deleted: row._deleted_at !== null
        })
      }
    }
    for (const record of records) {
      const expanded: ExpandedRelationItem[] = []
      for (const id of idsByRecord.get(record.id) ?? []) {
        const item = expandedById.get(id)
        if (item) {
          expanded.push(item)
        }
      }
      record.expandedRelations = record.expandedRelations ?? {}
      record.expandedRelations[plan.field.fieldId] = expanded
    }
  }
}
