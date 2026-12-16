import type { ColumnSummaryOp } from '../catalog/catalog-types'

export const QUERY_OPERATORS = [
  'EQ',
  'NE',
  'LT',
  'LTE',
  'GT',
  'GTE',
  'IS_NULL',
  'IS_NOT_NULL',
  'CONTAINS',
  'STARTS_WITH',
  'ENDS_WITH'
] as const

export type QueryOperator = (typeof QUERY_OPERATORS)[number]

export const BOOLEAN_OPERATORS = ['AND', 'OR'] as const
export type BooleanOperator = (typeof BOOLEAN_OPERATORS)[number]

export const SORT_DIRECTIONS = ['ASC', 'DESC'] as const
export type SortDirection = (typeof SORT_DIRECTIONS)[number]

export const QUERY_VALUE_TYPES = [
  'STRING',
  'STRING_ARRAY',
  'INTEGER',
  'DECIMAL',
  'BOOLEAN',
  'DATE',
  'DATETIME',
  'JSON',
  'RECORD_ID',
  'RECORD_ID_ARRAY'
] as const

export type QueryValueType = (typeof QUERY_VALUE_TYPES)[number]

export interface TypedQueryValue {
  type: QueryValueType
  value: unknown
}

export type QueryFilterNode =
  | { kind: 'matchAll' }
  | {
      kind: 'predicate'
      fieldId: string
      operator: QueryOperator
      value?: TypedQueryValue
    }
  | {
      kind: 'and' | 'or'
      children: QueryFilterNode[]
    }

export interface QuerySortSpec {
  fieldId: string
  direction: SortDirection
}

export interface QueryGroupSpec {
  fieldId: string
  direction: SortDirection
}

export interface QueryExpandSpec {
  fieldId: string
  includeDeleted?: boolean
}

export const QUERY_DSL_LIMITS = {
  maxFilterNodes: 50,
  maxFilterDepth: 8,
  maxSorts: 5,
  maxGroups: 3,
  minPageSize: 1,
  maxPageSize: 500,
  defaultPageSize: 100,
  maxChangeSetOps: 1000,
  maxSummaries: 100
} as const

export interface QuerySummarySpec {
  fieldId: string
  op: ColumnSummaryOp
}

export interface ColumnSummaryResult {
  fieldId: string
  op: ColumnSummaryOp
  value: number | string | null
}

export interface RecordQueryRequest {
  filter?: QueryFilterNode
  searchKeyword?: string
  sorts?: QuerySortSpec[]
  groups?: QueryGroupSpec[]
  expands?: QueryExpandSpec[]
  summaries?: QuerySummarySpec[]
  limit?: number
  offset?: number
  /** Named view whose saved filter/sorts/groups/summaries seed the request; caller fields override. */
  viewId?: string
}

export interface ExpandedRelationItem {
  recordId: string
  label: string
  deleted: boolean
}

export interface DataRecord {
  id: string
  version: number
  fields: Record<string, unknown>
  createdAt: string
  updatedAt: string
  deletedAt: string | null
  expandedRelations?: Record<string, ExpandedRelationItem[]>
}

export interface RecordGroupBucket {
  groupValue: unknown
  count: number
}

export interface RecordQueryResponse {
  records: DataRecord[]
  totalCount: number
  limit: number
  offset: number
  hasMore: boolean
  groupBuckets?: RecordGroupBucket[]
  summaries?: Record<string, ColumnSummaryResult>
}

export type RecordMutationOp =
  | {
      kind: 'CREATE'
      recordId?: string
      fields: Record<string, unknown>
    }
  | {
      kind: 'UPDATE'
      recordId: string
      expectedVersion?: number
      fields: Record<string, unknown>
    }
  | {
      kind: 'DELETE'
      recordId: string
      expectedVersion?: number
    }
  | {
      kind: 'RESTORE'
      recordId: string
      expectedVersion?: number
    }

export interface CommitChangeSetRequest {
  operations: RecordMutationOp[]
  provenance?: 'ui' | 'mcp' | 'lan_api' | 'import'
}

export interface CommitChangeSetResponse {
  records: DataRecord[]
  deletedRecordIds: string[]
}
