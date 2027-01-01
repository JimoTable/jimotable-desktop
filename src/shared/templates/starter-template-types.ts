import type {
  CalendarWeekStartsOn,
  CatalogBase,
  CatalogTable,
  ColumnSummaryOp,
  FieldDefinition,
  FieldType,
  GalleryCardSize,
  GalleryCoverFit,
  NamedViewType
} from '../catalog/catalog-types'
import type { QueryOperator, SortDirection, TypedQueryValue } from '../query-dsl/query-dsl-types'

export const STARTER_TEMPLATE_MANIFEST_VERSION = 1 as const

export const STARTER_TEMPLATE_LIMITS = {
  maxTemplates: 32,
  maxTablesPerTemplate: 10,
  maxFieldsPerTable: 50,
  maxViewsPerTable: 10,
  maxSampleRecordsPerTable: 50,
  maxDisplayNameLength: 120
} as const

export const STARTER_TEMPLATE_CATEGORIES = ['crm', 'productivity', 'content', 'personal'] as const

export type StarterTemplateCategory = (typeof STARTER_TEMPLATE_CATEGORIES)[number]

export interface TemplateRelationTargetBlueprint {
  targetTableKey: string
  labelFieldKey: string
  cardinality: 'SINGLE' | 'MULTIPLE'
  onDelete: 'RESTRICT' | 'SET_NULL'
}

export interface TemplateFieldBlueprint {
  key: string
  displayName: string
  fieldType: FieldType
  unique?: boolean
  definition?: FieldDefinition
  /** Present only on relation fields; resolved to catalog ids during instantiation. */
  relationTarget?: TemplateRelationTargetBlueprint
}

export type TemplateViewFilterNode =
  | { kind: 'matchAll' }
  | {
      kind: 'predicate'
      fieldKey: string
      operator: QueryOperator
      value?: TypedQueryValue
    }
  | { kind: 'and' | 'or'; children: TemplateViewFilterNode[] }

export interface TemplateViewSortBlueprint {
  fieldKey: string
  direction: SortDirection
}

export interface TemplateViewGroupBlueprint {
  fieldKey: string
  direction: SortDirection
}

export interface TemplateKanbanViewBlueprint {
  groupFieldKey: string
  cardFieldKeys?: string[]
  hideEmptyColumns?: boolean
}

export interface TemplateCalendarViewBlueprint {
  dateFieldKey: string
  colorFieldKey?: string
  weekStartsOn?: CalendarWeekStartsOn
}

export interface TemplateGalleryViewBlueprint {
  coverFieldKey?: string
  coverFit?: GalleryCoverFit
  cardSize?: GalleryCardSize
  cardFieldKeys?: string[]
}

export interface TemplateViewBlueprint {
  displayName: string
  isDefault?: boolean
  viewType?: NamedViewType
  filter?: TemplateViewFilterNode
  sorts?: TemplateViewSortBlueprint[]
  groups?: TemplateViewGroupBlueprint[]
  hiddenFieldIds?: string[]
  fieldOrder?: string[]
  columnWidths?: Record<string, number>
  columnSummaries?: Record<string, ColumnSummaryOp>
  frozenColumns?: 0 | 1
  kanban?: TemplateKanbanViewBlueprint
  calendar?: TemplateCalendarViewBlueprint
  gallery?: TemplateGalleryViewBlueprint
}

export interface TemplateSampleRecordBlueprint {
  key?: string
  /** Symbolic field key to value; relation values hold symbolic record keys. */
  fields: Record<string, unknown>
}

export interface TemplateTableBlueprint {
  key: string
  displayName: string
  fields: TemplateFieldBlueprint[]
  views?: TemplateViewBlueprint[]
  sampleRecords?: TemplateSampleRecordBlueprint[]
}

export interface StarterTemplateManifest {
  manifestVersion: typeof STARTER_TEMPLATE_MANIFEST_VERSION
  id: string
  name: string
  category: StarterTemplateCategory
  version: string
  description: string
  relationChain: string[]
  tables: TemplateTableBlueprint[]
}

export interface StarterTemplateFieldSummary {
  displayName: string
  fieldType: FieldType
  unique?: boolean
}

export interface StarterTemplateViewSummary {
  displayName: string
  viewType: NamedViewType
  isDefault: boolean
}

export interface StarterTemplateTableSummary {
  key: string
  displayName: string
  fieldCount: number
  fieldSummaries: StarterTemplateFieldSummary[]
  views: StarterTemplateViewSummary[]
  sampleRecordCount: number
}

export interface StarterTemplateSummary {
  id: string
  name: string
  category: StarterTemplateCategory
  version: string
  description: string
  relationChain: string[]
  tableCount: number
  totalFieldCount: number
  totalSampleRecordCount: number
  viewTypes: NamedViewType[]
  tables: StarterTemplateTableSummary[]
}

export interface InstantiateStarterTemplateInput {
  templateId: string
  displayName: string
  includeSampleRecords?: boolean
}

export interface InstantiateStarterTemplateResult {
  base: CatalogBase
  tables: CatalogTable[]
  primaryTableId: string
  createdRecordCount: number
}
