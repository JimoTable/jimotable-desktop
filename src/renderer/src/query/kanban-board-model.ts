import type {
  CatalogField,
  SelectColor,
  SelectOptionDefinition
} from '@shared/catalog/catalog-types'
import type { DataRecord, RecordGroupBucket } from '@shared/query-dsl/query-dsl-types'

export interface KanbanColumn {
  /** `single_select` option key, or `null` for the optional leading "未分类" lane. */
  optionKey: string | null
  label: string
  color: SelectColor | null
  records: DataRecord[]
  pageCount: number
  /** Full filtered-set total (merged from `groupBuckets`), never lower than `pageCount`. */
  totalCount: number
  isUncategorized: boolean
}

export interface BuildKanbanColumnsInput {
  fields: readonly CatalogField[]
  records: readonly DataRecord[]
  groupField: CatalogField | null | undefined
  groupBuckets?: readonly RecordGroupBucket[]
  hideEmptyColumns?: boolean
  totalCount?: number
}

function singleSelectOptions(field: CatalogField): SelectOptionDefinition[] {
  if (field.definition.type !== 'single_select') {
    return []
  }
  return field.definition.config.options
}

function groupKeyOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function bucketGroupKey(value: unknown): string | null {
  if (Array.isArray(value)) {
    return groupKeyOf(value[0])
  }
  return groupKeyOf(value)
}

/**
 * Builds ordered Kanban lanes by merging page records with full-filtered-set bucket counts.
 * Unknown option keys and null values collapse into the optional leading "未分类" lane.
 */
export function buildKanbanColumns(input: BuildKanbanColumnsInput): KanbanColumn[] {
  const catalogGroupField = input.groupField
    ? input.fields.find((field) => field.fieldId === input.groupField?.fieldId) ?? input.groupField
    : null
  if (!catalogGroupField || catalogGroupField.fieldType !== 'single_select') {
    return []
  }
  const options = singleSelectOptions(catalogGroupField)
  const optionByKey = new Map(options.map((option) => [option.key, option]))
  const pageRecordsByKey = new Map<string, DataRecord[]>()
  const bucketsByKey = new Map<string, number>()
  let uncategorizedRecords: DataRecord[] = []
  let uncategorizedBucketCount = 0
  const hasBuckets = Array.isArray(input.groupBuckets)

  for (const record of input.records) {
    const key = groupKeyOf(record.fields[catalogGroupField.fieldId])
    if (key !== null && optionByKey.has(key)) {
      const list = pageRecordsByKey.get(key) ?? []
      list.push(record)
      pageRecordsByKey.set(key, list)
    } else {
      uncategorizedRecords.push(record)
    }
  }

  if (hasBuckets) {
    for (const bucket of input.groupBuckets ?? []) {
      const count =
        typeof bucket.count === 'number' && Number.isFinite(bucket.count) && bucket.count > 0
          ? bucket.count
          : 0
      const key = bucketGroupKey(bucket.groupValue)
      if (key !== null && optionByKey.has(key)) {
        bucketsByKey.set(key, (bucketsByKey.get(key) ?? 0) + count)
      } else {
        uncategorizedBucketCount += count
      }
    }
  }

  const optionColumns: KanbanColumn[] = options.map((option) => {
    const records = pageRecordsByKey.get(option.key) ?? []
    const pageCount = records.length
    const bucketTotal = bucketsByKey.get(option.key) ?? 0
    return {
      optionKey: option.key,
      label: option.label,
      color: option.color,
      records,
      pageCount,
      totalCount: hasBuckets ? Math.max(bucketTotal, pageCount) : pageCount,
      isUncategorized: false
    }
  })

  const nullable = catalogGroupField.definition.nullable === true
  const uncategorizedTotal = hasBuckets
    ? Math.max(uncategorizedBucketCount, uncategorizedRecords.length)
    : uncategorizedRecords.length
  const hasUncategorizedRows = uncategorizedRecords.length > 0 || uncategorizedTotal > 0
  const columns: KanbanColumn[] = []
  if (nullable || hasUncategorizedRows) {
    columns.push({
      optionKey: null,
      label: '未分类',
      color: null,
      records: uncategorizedRecords,
      pageCount: uncategorizedRecords.length,
      totalCount: uncategorizedTotal,
      isUncategorized: true
    })
  }
  columns.push(...optionColumns)

  if (input.hideEmptyColumns === true) {
    const nonEmpty = columns.filter((column) => column.totalCount > 0 || column.pageCount > 0)
    // Keep every lane visible on an empty board so users can still quick-create cards.
    return nonEmpty.length > 0 ? nonEmpty : columns
  }
  return columns
}

/**
 * Picks the card title field: the preferred text-like field outside the grouping field
 * (short text first, then long text/URL/email), falling back to the first displayable scalar
 * and finally any non-group field.
 */
export function resolveKanbanTitleField(
  fields: readonly CatalogField[],
  groupFieldId: string | null | undefined
): CatalogField | null {
  const candidates = fields.filter((field) => field.fieldId !== groupFieldId)
  for (const fieldType of ['short_text', 'long_text', 'url', 'email'] as const) {
    const textField = candidates.find((field) => field.fieldType === fieldType)
    if (textField) {
      return textField
    }
  }
  const displayable = candidates.find(
    (field) => field.fieldType !== 'attachment' && field.fieldType !== 'json'
  )
  return displayable ?? candidates[0] ?? null
}

function hasMeaningfulDefault(value: unknown): boolean {
  if (value === null || value === undefined) {
    return false
  }
  if (typeof value === 'string') {
    return value.length > 0
  }
  if (Array.isArray(value)) {
    return value.length > 0
  }
  return true
}

/** Inline quick-create only works when no other field is required without a default value. */
export function canQuickCreateInKanbanColumn(
  fields: readonly CatalogField[],
  groupFieldId: string | null | undefined,
  titleFieldId: string | null | undefined
): boolean {
  if (!titleFieldId) {
    return false
  }
  const titleField = fields.find((field) => field.fieldId === titleFieldId)
  if (
    !titleField ||
    (titleField.fieldType !== 'short_text' && titleField.fieldType !== 'long_text')
  ) {
    return false
  }
  return fields.every((field) => {
    if (field.fieldId === groupFieldId || field.fieldId === titleFieldId) {
      return true
    }
    if (field.definition.nullable) {
      return true
    }
    return hasMeaningfulDefault(field.definition.defaultValue)
  })
}
