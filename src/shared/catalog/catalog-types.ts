import type { QueryFilterNode, QueryGroupSpec, QuerySortSpec } from '../query-dsl/query-dsl-types'

export const FIELD_TYPES = [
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
  'email',
  'json',
  'relation',
  'attachment'
] as const

export type FieldType = (typeof FIELD_TYPES)[number]

export const SELECT_COLORS = [
  'gray',
  'red',
  'orange',
  'amber',
  'yellow',
  'lime',
  'green',
  'teal',
  'cyan',
  'blue',
  'purple',
  'pink'
] as const

export type SelectColor = (typeof SELECT_COLORS)[number]

export interface SelectOptionDefinition {
  key: string
  label: string
  color: SelectColor
}

export interface RelationFieldConfig {
  cardinality: 'SINGLE' | 'MULTIPLE'
  targetTableId: string
  labelFieldId: string
  onDelete: 'RESTRICT' | 'SET_NULL'
}

export interface AttachmentItemMetadata {
  attachmentId: string
  fileName: string
  mimeType: string
  sizeBytes: number
  sha256: string
  createdAt: string
}

export type FieldDefinition =
  | {
      type: 'single_select' | 'multi_select'
      config: { options: SelectOptionDefinition[] }
      nullable: boolean
      defaultValue: string | string[] | null
    }
  | {
      type: 'relation'
      config: RelationFieldConfig
      nullable: boolean
      defaultValue: null
    }
  | {
      type: 'attachment'
      config: { maxFiles?: number }
      nullable: boolean
      defaultValue: null
    }
  | {
      type: Exclude<FieldType, 'single_select' | 'multi_select' | 'relation' | 'attachment'>
      config: Record<string, unknown>
      nullable: boolean
      defaultValue: unknown
    }

export interface CatalogBase {
  baseId: string
  displayName: string
  schemaVersion: number
  createdAt: string
  updatedAt: string
}

export interface CatalogTable {
  tableId: string
  baseId: string
  displayName: string
  displayOrder: number
  schemaVersion: number
  deletedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface CatalogField {
  fieldId: string
  tableId: string
  baseId: string
  displayName: string
  fieldType: FieldType
  ordinal: number
  unique: boolean
  definition: FieldDefinition
  createdAt: string
  updatedAt: string
}

export interface BaseSchemaSnapshot {
  base: CatalogBase
  tables: CatalogTable[]
  fieldsByTableId: Record<string, CatalogField[]>
}

export type WorkspaceDensity = 'compact' | 'standard' | 'comfortable'

export const COLUMN_SUMMARY_OPS = [
  'count_all',
  'count_filled',
  'count_empty',
  'percent_filled',
  'percent_empty',
  'count_unique',
  'sum',
  'avg',
  'min',
  'max',
  'earliest',
  'latest',
  'checked_count',
  'checked_percent'
] as const

export type ColumnSummaryOp = (typeof COLUMN_SUMMARY_OPS)[number]

const UNIVERSAL_COLUMN_SUMMARY_OPS: ReadonlySet<ColumnSummaryOp> = new Set([
  'count_all',
  'count_filled',
  'count_empty',
  'percent_filled',
  'percent_empty',
  'count_unique'
])

/** Single source of truth for which summary operators are valid per field type. */
export function isColumnSummaryOpSupported(
  fieldType: FieldType,
  op: ColumnSummaryOp
): boolean {
  if (UNIVERSAL_COLUMN_SUMMARY_OPS.has(op)) {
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

/** Payload cap shared by the table engine and the MCP schema for `NamedViewConfig.fieldOrder`. */
export const MAX_NAMED_VIEW_FIELD_ORDER = 500

export const NAMED_VIEW_TYPES = ['grid', 'kanban', 'calendar', 'gallery'] as const
export type NamedViewType = (typeof NAMED_VIEW_TYPES)[number]

export const MAX_KANBAN_CARD_FIELDS = 8

export const CALENDAR_WEEK_STARTS = [0, 1] as const
export type CalendarWeekStartsOn = (typeof CALENDAR_WEEK_STARTS)[number]

export const MAX_GALLERY_CARD_FIELDS = 8

export const GALLERY_COVER_FITS = ['cover', 'contain'] as const
export type GalleryCoverFit = (typeof GALLERY_COVER_FITS)[number]

export const GALLERY_CARD_SIZES = ['compact', 'medium', 'large'] as const
export type GalleryCardSize = (typeof GALLERY_CARD_SIZES)[number]

export interface KanbanViewConfig {
  /** `single_select` field whose options define board columns. */
  groupFieldId: string
  /** Ordered secondary fields displayed on each card (max 8). */
  cardFieldIds?: string[]
  /** Hide columns that currently contain zero matching cards. */
  hideEmptyColumns?: boolean
}

export interface CalendarViewConfig {
  /** `date` or `datetime` field placing records on day cells. */
  dateFieldId: string
  /** Optional `single_select` field used to color-code event chips. */
  colorFieldId?: string
  /** First day of week: 1 = Monday (default), 0 = Sunday. */
  weekStartsOn?: CalendarWeekStartsOn
}

export interface GalleryViewConfig {
  /** `attachment` field whose first raster image renders as the card cover. */
  coverFieldId?: string
  /** How the cover image fills the card frame; omitted means `'cover'`. */
  coverFit?: GalleryCoverFit
  /** Card wall density; omitted means `'medium'`. */
  cardSize?: GalleryCardSize
  /** Ordered summary fields displayed on each card (max 8). */
  cardFieldIds?: string[]
}

export interface NamedViewConfig {
  filter: QueryFilterNode
  sorts: QuerySortSpec[]
  groups?: QueryGroupSpec[]
  hiddenFieldIds: string[]
  columnWidths: Record<string, number>
  /**
   * Custom column order owned by this view only; absent means the table's `ordinal` order.
   * Never mirrors a table-level reorder, so views stay independent of `jt_fields.ordinal`.
   */
  fieldOrder?: string[]
  /** Legacy compatibility field: density toggles are intentionally not exposed in the UI. */
  density?: WorkspaceDensity
  columnSummaries?: Record<string, ColumnSummaryOp>
  /** Number of leading columns pinned in this view; omitted/0 means no frozen columns. */
  frozenColumns?: 0 | 1
  /** View form; omitted or `'grid'` means the classic data grid. */
  viewType?: NamedViewType
  /** Kanban-only configuration; omitted for grid views. */
  kanban?: KanbanViewConfig
  /** Calendar-only configuration; omitted for grid and kanban views. */
  calendar?: CalendarViewConfig
  /** Gallery-only configuration; omitted or `{}` means an auto/default gallery. */
  gallery?: GalleryViewConfig
}

export interface NamedView {
  viewId: string
  baseId: string
  tableId: string
  displayName: string
  displayOrder: number
  isDefault: boolean
  config: NamedViewConfig
  createdAt: string
  updatedAt: string
}


export interface RecordBacklinkItem {
  recordId: string
  label: string
  updatedAt: string
}

export interface RecordBacklinkGroup {
  sourceTableId: string
  sourceTableName: string
  sourceFieldId: string
  sourceFieldName: string
  totalCount: number
  records: RecordBacklinkItem[]
}

export type BaseRecordSearchTruncatedReason = 'limit' | 'per_table_limit' | 'time_budget'

export interface BaseRecordSearchOptions {
  limit?: number
  limitPerTable?: number
  tableIds?: string[]
  preferredTableId?: string
}

export interface BaseRecordSearchMatch {
  baseId: string
  tableId: string
  tableName: string
  recordId: string
  recordLabel: string
  matchedFieldId: string
  matchedFieldName: string
  matchedFieldType: FieldType
  snippet: string
  matchCount: number
  updatedAt: string
}

export interface BaseRecordSearchResponse {
  keyword: string
  items: BaseRecordSearchMatch[]
  truncated: boolean
  truncatedReason?: BaseRecordSearchTruncatedReason
  searchedTableCount: number
  totalTableCount: number
}

export interface TrashRecordItem {
  recordId: string
  baseId: string
  tableId: string
  tableDisplayName: string
  version: number
  fields: Record<string, unknown>
  deletedAt: string
}

export interface TrashTableItem {
  tableId: string
  baseId: string
  displayName: string
  deletedAt: string
}

export type TabularFormat = 'csv' | 'xlsx'

export interface TabularImportColumnMapping {
  sourceHeader: string
  targetFieldId: string | null
  createField?: {
    displayName: string
    fieldType: Exclude<FieldType, 'relation' | 'attachment'>
  }
}

export interface TabularImportPreview {
  headers: string[]
  sampleRows: Record<string, string>[]
  totalRowsEstimate: number
}

export interface TabularImportRequest {
  baseId: string
  tableId: string
  format: TabularFormat
  fileBytesBase64: string
  mappings: TabularImportColumnMapping[]
  upsertUniqueFieldId?: string
}

export interface TabularImportResult {
  insertedCount: number
  updatedCount: number
  createdFieldIds: string[]
}
