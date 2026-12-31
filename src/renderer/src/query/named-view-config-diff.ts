import {
  MAX_GALLERY_CARD_FIELDS,
  MAX_KANBAN_CARD_FIELDS,
  type CalendarViewConfig,
  type CatalogField,
  type ColumnSummaryOp,
  type GalleryViewConfig,
  type KanbanViewConfig,
  type NamedViewConfig,
  type NamedViewType
} from '@shared/catalog/catalog-types'
import type {
  QueryFilterNode,
  QueryGroupSpec,
  QuerySortSpec
} from '@shared/query-dsl/query-dsl-types'

/**
 * The live table state the UI saves into a named view. `density` is deliberately
 * absent: DESIGN.md §3 defines one desktop scale, and legacy stored density is
 * only tolerated on read, never written by a UI save.
 */
export interface NamedViewWorkingState {
  filter: QueryFilterNode
  sorts: QuerySortSpec[]
  groups: QueryGroupSpec[]
  hiddenFieldIds: string[]
  columnWidths: Record<string, number>
  columnSummaries?: Record<string, ColumnSummaryOp>
  /** Custom column order for the active view; an empty list means the table `ordinal` order. */
  fieldOrder: string[]
  /** Leading data columns pinned in this view; omitted/0 means no frozen columns. */
  frozenColumns?: 0 | 1
  viewType?: NamedViewType
  kanban?: KanbanViewConfig | null
  calendar?: CalendarViewConfig | null
  gallery?: GalleryViewConfig | null
}

function existingFieldIds(fields: CatalogField[]): Set<string> {
  return new Set(fields.map((field) => field.fieldId))
}

function uniqueExistingIds(ids: readonly string[], existing: Set<string>): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const id of ids) {
    if (!existing.has(id) || seen.has(id)) {
      continue
    }
    seen.add(id)
    result.push(id)
  }
  return result
}

function filterSortSpecs<T extends QuerySortSpec>(
  specs: readonly T[],
  existing: Set<string>
): T[] {
  return specs.filter((spec) => existing.has(spec.fieldId))
}

function filterWidths(
  widths: Record<string, number>,
  existing: Set<string>
): Record<string, number> {
  const filtered: Record<string, number> = {}
  for (const [fieldId, width] of Object.entries(widths)) {
    if (existing.has(fieldId) && Number.isFinite(width)) {
      filtered[fieldId] = width
    }
  }
  return filtered
}

function filterSummaries(
  summaries: Record<string, ColumnSummaryOp> | undefined,
  existing: Set<string>
): Record<string, ColumnSummaryOp> | undefined {
  if (!summaries) {
    return undefined
  }
  const filtered: Record<string, ColumnSummaryOp> = {}
  for (const [fieldId, op] of Object.entries(summaries)) {
    if (existing.has(fieldId)) {
      filtered[fieldId] = op
    }
  }
  return Object.keys(filtered).length > 0 ? filtered : undefined
}

function singleSelectField(fields: CatalogField[], fieldId: string): CatalogField | null {
  const field = fields.find((candidate) => candidate.fieldId === fieldId)
  return field && field.fieldType === 'single_select' ? field : null
}

function normalizeKanbanConfig(
  source: KanbanViewConfig | null | undefined,
  fields: CatalogField[]
): KanbanViewConfig | null {
  if (!source) {
    return null
  }
  const groupField = singleSelectField(fields, source.groupFieldId)
  if (!groupField) {
    return null
  }
  const existing = existingFieldIds(fields)
  const cardFieldIds = uniqueExistingIds(
    Array.isArray(source.cardFieldIds) ? source.cardFieldIds : [],
    existing
  )
    .filter((fieldId) => fieldId !== groupField.fieldId)
    .slice(0, MAX_KANBAN_CARD_FIELDS)
  const normalized: KanbanViewConfig = { groupFieldId: groupField.fieldId }
  if (cardFieldIds.length > 0) {
    normalized.cardFieldIds = cardFieldIds
  }
  if (source.hideEmptyColumns === true) {
    normalized.hideEmptyColumns = true
  }
  return normalized
}

function calendarDateField(fields: CatalogField[], fieldId: string): CatalogField | null {
  const field = fields.find((candidate) => candidate.fieldId === fieldId)
  return field && (field.fieldType === 'date' || field.fieldType === 'datetime') ? field : null
}

function normalizeCalendarConfig(
  source: CalendarViewConfig | null | undefined,
  fields: CatalogField[]
): CalendarViewConfig | null {
  if (!source) {
    return null
  }
  const dateField = calendarDateField(fields, source.dateFieldId)
  if (!dateField) {
    return null
  }
  const normalized: CalendarViewConfig = { dateFieldId: dateField.fieldId }
  const colorField =
    source.colorFieldId !== undefined
      ? singleSelectField(fields, source.colorFieldId)
      : null
  if (colorField) {
    normalized.colorFieldId = colorField.fieldId
  }
  // 1 (Monday) is the default and omitted; only an explicit Sunday start is persisted.
  if (source.weekStartsOn === 0) {
    normalized.weekStartsOn = 0
  }
  return normalized
}

/**
 * Normalizes a gallery config against the live schema: a stale/non-attachment cover field is
 * dropped, defaults (`coverFit: 'cover'`, `cardSize: 'medium'`) are omitted so untouched views
 * stay minimal, and `cardFieldIds` are deduplicated, pruned and capped. An explicitly saved empty
 * `cardFieldIds: []` stays `[]` so title-only gallery cards survive save/apply round-trips.
 */
export function normalizeGalleryConfig(
  source: GalleryViewConfig | null | undefined,
  fields: CatalogField[]
): GalleryViewConfig | null {
  if (!source) {
    return null
  }
  const normalized: GalleryViewConfig = {}
  if (source.coverFieldId !== undefined) {
    const coverField = fields.find(
      (field) =>
        field.fieldId === source.coverFieldId && field.fieldType === 'attachment'
    )
    if (coverField) {
      normalized.coverFieldId = coverField.fieldId
    }
  }
  if (source.coverFit === 'contain') {
    normalized.coverFit = 'contain'
  }
  if (source.cardSize === 'compact' || source.cardSize === 'large') {
    normalized.cardSize = source.cardSize
  }
  if (Array.isArray(source.cardFieldIds)) {
    const existing = existingFieldIds(fields)
    const cardFieldIds = uniqueExistingIds(source.cardFieldIds, existing)
      .filter((fieldId) => fieldId !== normalized.coverFieldId)
      .slice(0, MAX_GALLERY_CARD_FIELDS)
    normalized.cardFieldIds = cardFieldIds
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

export function sameFieldOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/**
 * Orders fields for display under a view-owned `fieldOrder`: listed fields first (deduplicated,
 * unknown/deleted ids ignored), then every remaining field in its table `ordinal` order so newly
 * added fields always land at the end instead of disappearing or jumping to the front.
 */
export function orderFieldsByView(
  fields: readonly CatalogField[],
  fieldOrder?: readonly string[]
): CatalogField[] {
  if (!fieldOrder || fieldOrder.length === 0) {
    return [...fields]
  }
  const byId = new Map(fields.map((field) => [field.fieldId, field]))
  const ordered: CatalogField[] = []
  const seen = new Set<string>()
  for (const fieldId of fieldOrder) {
    if (seen.has(fieldId)) {
      continue
    }
    const field = byId.get(fieldId)
    if (!field) {
      continue
    }
    seen.add(fieldId)
    ordered.push(field)
  }
  const remaining = fields
    .filter((field) => !seen.has(field.fieldId))
    .sort((left, right) => left.ordinal - right.ordinal)
  return [...ordered, ...remaining]
}

/**
 * Builds the normalized config persisted for the current table state. Missing
 * fields and empty optional collections are dropped so re-saving an untouched
 * view never manufactures a difference.
 */
export function buildNamedViewConfigFromWorkingState(
  state: NamedViewWorkingState,
  fields: CatalogField[]
): NamedViewConfig {
  const existing = existingFieldIds(fields)
  const groups = filterSortSpecs(state.groups, existing)
  const summaries = filterSummaries(state.columnSummaries, existing)
  const fieldOrder = uniqueExistingIds(state.fieldOrder ?? [], existing)
  const config: NamedViewConfig = {
    filter: state.filter,
    sorts: filterSortSpecs(state.sorts, existing),
    hiddenFieldIds: uniqueExistingIds(state.hiddenFieldIds, existing),
    columnWidths: filterWidths(state.columnWidths, existing)
  }
  // A view stays minimal: an order that matches the table's own ordinal order is not persisted,
  // so saving cannot turn an untouched default-order view into a dirty custom-order view.
  const effectiveFieldOrder = orderFieldsByView(fields, fieldOrder).map((field) => field.fieldId)
  const naturalFieldOrder = fields.map((field) => field.fieldId)
  if (fieldOrder.length > 0 && !sameFieldOrder(effectiveFieldOrder, naturalFieldOrder)) {
    config.fieldOrder = fieldOrder
  }
  if (groups.length > 0) {
    config.groups = groups
  }
  if (summaries) {
    config.columnSummaries = summaries
  }
  // Omit 0 so untouched views stay minimal and backward-compatible with older configs.
  if (state.frozenColumns === 1) {
    config.frozenColumns = 1
  }
  // Grid views never persist viewType/kanban so legacy configs stay byte-compatible.
  if (state.viewType === 'kanban') {
    const kanban = normalizeKanbanConfig(state.kanban, fields)
    if (kanban) {
      config.viewType = 'kanban'
      config.kanban = kanban
    }
  } else if (state.viewType === 'calendar') {
    const calendar = normalizeCalendarConfig(state.calendar, fields)
    if (calendar) {
      config.viewType = 'calendar'
      config.calendar = calendar
    }
  } else if (state.viewType === 'gallery') {
    config.viewType = 'gallery'
    const gallery = normalizeGalleryConfig(state.gallery, fields)
    if (gallery) {
      config.gallery = gallery
    }
  }
  return config
}

/**
 * Collects predicate field ids that no longer exist in the schema. A saved view that filtered on
 * a deleted field must never be sent to the backend: it would reject every record query.
 */
export function findInvalidFilterFieldIds(
  filter: QueryFilterNode,
  fields: CatalogField[]
): string[] {
  const existing = existingFieldIds(fields)
  const invalid = new Set<string>()
  const walk = (node: QueryFilterNode): void => {
    if (node.kind === 'predicate') {
      if (!existing.has(node.fieldId)) {
        invalid.add(node.fieldId)
      }
      return
    }
    if (node.kind === 'and' || node.kind === 'or') {
      for (const child of node.children) {
        walk(child)
      }
    }
  }
  walk(filter)
  return [...invalid]
}

export interface ReconciledNamedViewConfig {
  config: NamedViewConfig
  /** Predicate fields the saved filter references that no longer exist. */
  invalidFilterFieldIds: string[]
  /** Recoverable notice when a saved Kanban view had to fall back to another field or grid. */
  kanbanFallbackNotice?: string
  /** Recoverable notice when a saved Calendar view had to fall back to another field or grid. */
  calendarFallbackNotice?: string
  /** Gentle notice when a saved Gallery view dropped its deleted/non-attachment cover field. */
  galleryFallbackNotice?: string
}

/**
 * Reconciles a stored view against the live schema before it is applied: stale sort/group/
 * hidden/width/summary references are dropped safely, and invalid filter references are reported
 * so the caller can fall back to match-all with a recoverable notice instead of a rejected query.
 */
export function reconcileNamedViewConfig(
  config: NamedViewConfig,
  fields: CatalogField[]
): ReconciledNamedViewConfig {
  const existing = existingFieldIds(fields)
  let workingViewType: NamedViewType | undefined = config.viewType
  let workingKanban: KanbanViewConfig | null = config.kanban ?? null
  let kanbanFallbackNotice: string | undefined
  let workingCalendar: CalendarViewConfig | null = config.calendar ?? null
  let calendarFallbackNotice: string | undefined
  let workingGallery: GalleryViewConfig | null = config.gallery ?? null
  let galleryFallbackNotice: string | undefined
  if (config.viewType === 'kanban') {
    const requestedGroupId = config.kanban?.groupFieldId
    const requestedField = requestedGroupId
      ? fields.find((field) => field.fieldId === requestedGroupId)
      : undefined
    if (requestedField && requestedField.fieldType === 'single_select') {
      workingKanban = { ...workingKanban, groupFieldId: requestedField.fieldId }
    } else {
      const fallbackField = fields.find((field) => field.fieldType === 'single_select')
      if (fallbackField) {
        workingKanban = {
          groupFieldId: fallbackField.fieldId,
          ...(workingKanban?.cardFieldIds ? { cardFieldIds: workingKanban.cardFieldIds } : {}),
          ...(workingKanban?.hideEmptyColumns === true
            ? { hideEmptyColumns: true }
            : {})
        }
        kanbanFallbackNotice = `原看板分列字段已删除或不再是单选字段，已自动切换为「${fallbackField.displayName}」。`
      } else {
        workingViewType = undefined
        workingKanban = null
        kanbanFallbackNotice = '当前数据表已没有单选字段，看板视图已安全降级为表格视图。'
      }
    }
  }
  if (config.viewType === 'calendar') {
    const requestedDateId = config.calendar?.dateFieldId
    const requestedField = requestedDateId
      ? fields.find((field) => field.fieldId === requestedDateId)
      : undefined
    if (requestedField && (requestedField.fieldType === 'date' || requestedField.fieldType === 'datetime')) {
      workingCalendar = { ...workingCalendar, dateFieldId: requestedField.fieldId }
    } else {
      const fallbackField = fields.find(
        (field) => field.fieldType === 'date' || field.fieldType === 'datetime'
      )
      if (fallbackField) {
        workingCalendar = {
          dateFieldId: fallbackField.fieldId,
          ...(workingCalendar?.colorFieldId !== undefined
            ? { colorFieldId: workingCalendar.colorFieldId }
            : {}),
          ...(workingCalendar?.weekStartsOn !== undefined
            ? { weekStartsOn: workingCalendar.weekStartsOn }
            : {})
        }
        calendarFallbackNotice = `原日历日期字段已删除或不再是日期字段，已自动切换为「${fallbackField.displayName}」。`
      } else {
        workingViewType = undefined
        workingCalendar = null
        calendarFallbackNotice = '当前数据表已没有日期或日期时间字段，日历视图已安全降级为表格视图。'
      }
    }
  }
  if (config.viewType === 'gallery') {
    const gallery: GalleryViewConfig = { ...config.gallery }
    const requestedCoverId = config.gallery?.coverFieldId
    if (requestedCoverId !== undefined) {
      const requestedField = fields.find(
        (field) => field.fieldId === requestedCoverId
      )
      if (!requestedField || requestedField.fieldType !== 'attachment') {
        delete gallery.coverFieldId
        galleryFallbackNotice = requestedField
          ? `原画廊封面字段「${requestedField.displayName}」不再是附件字段，已切换为无封面。`
          : '原画廊封面字段已删除，已切换为无封面。'
      }
    }
    workingGallery = gallery
  }
  const reconciledConfig = buildNamedViewConfigFromWorkingState(
    {
      filter: config.filter,
      sorts: Array.isArray(config.sorts) ? config.sorts : [],
      groups: Array.isArray(config.groups) ? config.groups : [],
      hiddenFieldIds: Array.isArray(config.hiddenFieldIds) ? config.hiddenFieldIds : [],
      columnWidths: config.columnWidths ?? {},
      columnSummaries: config.columnSummaries,
      fieldOrder: Array.isArray(config.fieldOrder) ? config.fieldOrder : [],
      frozenColumns: config.frozenColumns === 1 ? 1 : 0,
      viewType: workingViewType,
      kanban: workingKanban,
      calendar: workingCalendar,
      gallery: workingGallery
    },
    fields
  )
  const fieldOrder = uniqueExistingIds(
    Array.isArray(config.fieldOrder) ? config.fieldOrder : [],
    existing
  )
  // Reconciled views keep an explicit order even when it matches the table default; only stale
  // or empty orders are dropped, so applying never silently rewrites a stored view.
  if (fieldOrder.length > 0) {
    reconciledConfig.fieldOrder = fieldOrder
  }
  return {
    config: reconciledConfig,
    invalidFilterFieldIds: findInvalidFilterFieldIds(config.filter, fields),
    ...(kanbanFallbackNotice !== undefined ? { kanbanFallbackNotice } : {}),
    ...(calendarFallbackNotice !== undefined ? { calendarFallbackNotice } : {}),
    ...(galleryFallbackNotice !== undefined ? { galleryFallbackNotice } : {})
  }
}

/**
 * Collapses redundant single-child groups so equivalent trees compare equal, while keeping the
 * logical distinction the DSL assigns to empty groups: `and([])`/`matchAll` are true (both
 * canonicalize to matchAll), but `or([])` is false and MUST NOT become matchAll.
 */
function canonicalizeFilter(node: QueryFilterNode): QueryFilterNode {
  if (node.kind === 'matchAll' || node.kind === 'predicate') {
    return node
  }
  const children = node.children.map(canonicalizeFilter)
  if (children.length === 0) {
    return node.kind === 'and' ? { kind: 'matchAll' } : { kind: 'or', children: [] }
  }
  if (children.length === 1) {
    return children[0] as QueryFilterNode
  }
  return { kind: node.kind, children }
}

function canonicalizeConfig(config: NamedViewConfig, fields: CatalogField[]): unknown {
  const normalized = buildNamedViewConfigFromWorkingState(
    {
      filter: canonicalizeFilter(config.filter),
      sorts: Array.isArray(config.sorts) ? config.sorts : [],
      groups: Array.isArray(config.groups) ? config.groups : [],
      hiddenFieldIds: Array.isArray(config.hiddenFieldIds) ? config.hiddenFieldIds : [],
      columnWidths: config.columnWidths ?? {},
      columnSummaries: config.columnSummaries,
      fieldOrder: Array.isArray(config.fieldOrder) ? config.fieldOrder : [],
      frozenColumns: config.frozenColumns === 1 ? 1 : 0,
      viewType: config.viewType,
      kanban: config.kanban ?? null,
      calendar: config.calendar ?? null,
      gallery: config.gallery ?? null
    },
    fields
  )
  return {
    filter: normalized.filter,
    sorts: normalized.sorts,
    // Key order never matters for hidden columns or summary preferences.
    hiddenFieldIds: [...normalized.hiddenFieldIds].sort(),
    columnWidths: normalized.columnWidths,
    // Explicit 0 and absent are equivalent: both mean no frozen columns.
    frozenColumns: normalized.frozenColumns === 1 ? 1 : 0,
    // Compare the *effective* order, never the raw stored list: a view saved with an explicit
    // prefix and one whose order is completed by newly added fields are the same visual order.
    ...(normalized.fieldOrder
      ? {
          fieldOrder: orderFieldsByView(fields, normalized.fieldOrder).map(
            (field) => field.fieldId
          )
        }
      : {}),
    ...(normalized.groups ? { groups: normalized.groups } : {}),
    ...(normalized.columnSummaries ? { columnSummaries: normalized.columnSummaries } : {}),
    ...(normalized.viewType === 'kanban' ||
    normalized.viewType === 'calendar' ||
    normalized.viewType === 'gallery'
      ? { viewType: normalized.viewType }
      : {}),
    ...(normalized.kanban ? { kanban: normalized.kanban } : {}),
    ...(normalized.calendar ? { calendar: normalized.calendar } : {}),
    ...(normalized.gallery ? { gallery: normalized.gallery } : {})
  }
}

function stableStringify(value: unknown): string {
  if (value === undefined) {
    return 'null'
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`
}

/**
 * Compares the saved config against the live state without false positives:
 * legacy `density`, `groups: []` vs omitted, empty `columnSummaries`, field
 * ordering and fields deleted from the schema are all ignored.
 */
export function isNamedViewConfigDirty(
  savedConfig: NamedViewConfig,
  currentState: NamedViewWorkingState,
  fields: CatalogField[]
): boolean {
  const saved = stableStringify(canonicalizeConfig(savedConfig, fields))
  const current = stableStringify(
    canonicalizeConfig(
      buildNamedViewConfigFromWorkingState(currentState, fields),
      fields
    )
  )
  return saved !== current
}
