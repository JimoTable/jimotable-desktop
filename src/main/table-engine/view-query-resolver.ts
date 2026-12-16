import {
  isColumnSummaryOpSupported,
  type CatalogField,
  type ColumnSummaryOp,
  type NamedView
} from '@shared/catalog/catalog-types'
import type {
  QueryFilterNode,
  QueryGroupSpec,
  QuerySortSpec,
  QuerySummarySpec,
  RecordQueryRequest
} from '@shared/query-dsl/query-dsl-types'

export interface ReconciledViewQuery {
  filter: QueryFilterNode
  sorts: QuerySortSpec[]
  groups: QueryGroupSpec[]
  summaries: QuerySummarySpec[]
}

function findStaleFilterFieldIds(
  node: QueryFilterNode,
  existingFieldIds: ReadonlySet<string>
): string[] {
  const stale = new Set<string>()
  const walk = (current: QueryFilterNode): void => {
    if (current.kind === 'predicate') {
      if (!existingFieldIds.has(current.fieldId)) {
        stale.add(current.fieldId)
      }
      return
    }
    if (current.kind === 'and' || current.kind === 'or') {
      for (const child of current.children) {
        walk(child)
      }
    }
  }
  walk(node)
  return [...stale]
}

/**
 * Reconciles a stored view against live fields with the same semantics as the renderer:
 * stale sort/group/summary references are dropped, and a filter on a deleted field degrades to
 * match-all so deleting a column never makes a saved view unqueryable.
 */
export function reconcileViewQuery(
  view: NamedView,
  fields: readonly CatalogField[]
): ReconciledViewQuery {
  const fieldById = new Map(fields.map((field) => [field.fieldId, field]))
  const existingFieldIds = new Set(fieldById.keys())
  const config = view.config
  const filter =
    findStaleFilterFieldIds(config.filter, existingFieldIds).length > 0
      ? ({ kind: 'matchAll' } as const)
      : config.filter
  const sorts = (config.sorts ?? []).filter((spec) => existingFieldIds.has(spec.fieldId))
  const groups = (config.groups ?? []).filter((spec) => existingFieldIds.has(spec.fieldId))
  const summaries: QuerySummarySpec[] = []
  for (const [fieldId, op] of Object.entries(
    (config.columnSummaries ?? {}) as Record<string, ColumnSummaryOp>
  )) {
    const field = fieldById.get(fieldId)
    if (field && isColumnSummaryOpSupported(field.fieldType, op)) {
      summaries.push({ fieldId, op })
    }
  }
  return { filter, sorts, groups, summaries }
}

/**
 * Builds the effective request for a view-backed query. Explicit caller fields override the
 * view defaults, while viewId itself is always stripped before reaching the DSL compiler.
 */
export function buildViewBackedQuery(
  view: NamedView,
  fields: readonly CatalogField[],
  query: RecordQueryRequest
): RecordQueryRequest {
  const reconciled = reconcileViewQuery(view, fields)
  const effective: RecordQueryRequest = {
    filter: query.filter ?? reconciled.filter,
    sorts: query.sorts ?? reconciled.sorts
  }
  if (query.searchKeyword !== undefined) {
    effective.searchKeyword = query.searchKeyword
  }
  if (query.limit !== undefined) {
    effective.limit = query.limit
  }
  if (query.offset !== undefined) {
    effective.offset = query.offset
  }
  if (query.expands !== undefined) {
    effective.expands = query.expands
  }
  const groups = query.groups ?? reconciled.groups
  if (!Array.isArray(groups) || groups.length > 0) {
    effective.groups = groups
  }
  const summaries = query.summaries ?? reconciled.summaries
  if (!Array.isArray(summaries) || summaries.length > 0) {
    effective.summaries = summaries
  }
  return effective
}
