import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import {
  MAX_GALLERY_CARD_FIELDS,
  MAX_KANBAN_CARD_FIELDS,
  type CalendarViewConfig,
  type CalendarWeekStartsOn,
  type CatalogField,
  type ColumnSummaryOp,
  type GalleryCardSize,
  type GalleryCoverFit,
  type GalleryViewConfig,
  type KanbanViewConfig,
  type NamedView,
  type NamedViewType
} from '@shared/catalog/catalog-types'
import type { WorkspaceChangeOrigin } from '@shared/rpc/workspace-change-event'
import {
  QUERY_DSL_LIMITS,
  type ColumnSummaryResult,
  type DataRecord,
  type QueryFilterNode,
  type QueryGroupSpec,
  type QuerySortSpec,
  type QuerySummarySpec,
  type RecordGroupBucket,
  type RecordQueryRequest
} from '@shared/query-dsl/query-dsl-types'
import { readableJimoErrorMessage } from '../api/jimo-error-message'
import { runtimeApi } from '../api/runtime-transport'
import { summaryOpsForField } from '../query/column-summary-format'
import {
  DUPLICATE_PREFIX_QUERY_CHUNK_SIZE,
  allocateDuplicateTextValue,
  isDuplicateBlockingUniqueField,
  isDuplicateTextUniqueField,
  isNullableUniqueWithoutDefault,
  resolveDuplicateTextBase
} from '../query/record-duplicate-values'
import {
  buildNamedViewConfigFromWorkingState,
  findInvalidFilterFieldIds,
  isNamedViewConfigDirty,
  normalizeGalleryConfig,
  orderFieldsByView,
  reconcileNamedViewConfig,
  sameFieldOrder,
  type NamedViewWorkingState
} from '../query/named-view-config-diff'
import {
  isGalleryAttachmentField,
  resolveDefaultGalleryConfig
} from '../query/gallery-view-model'
import { resolveKanbanTitleField } from '../query/kanban-board-model'
import {
  buildCalendarMonthGrid,
  buildCalendarWindowFilter,
  formatLocalYmd,
  isCalendarDateField,
  mergeCalendarWindowFilterWithMeta
} from '../query/calendar-view-model'
import { useWorkspaceStore } from './workspace-store'

export const MAX_UNDO_ENTRIES = 20
const CALENDAR_WINDOW_BLOCKED_REASON =
  '当前筛选条件过于复杂，无法在日历视图中按月精准筛选（匹配记录超过 500 条）；请精简筛选条件或切换回表格视图。'

export type BatchFieldPatch =
  | { mode: 'set'; value: unknown }
  | { mode: 'clear' }
  | { mode: 'replace'; values: string[] }
  | { mode: 'append'; values: string[] }
  | { mode: 'remove'; values: string[] }

interface UndoStackItem {
  recordId: string
  fieldId: string
  previousValue: unknown
  /** Record version before the original edit was applied; used to rebase older undo entries. */
  previousVersion: number
  /** Version returned after the original edit; a stale value surfaces VERSION_CONFLICT on undo. */
  expectedVersion: number
}

interface UndoStackEntry {
  baseId: string
  tableId: string
  label: string
  items: UndoStackItem[]
}

export const useRecordsStore = defineStore('records', () => {
  const workspace = useWorkspaceStore()
  const records = ref<DataRecord[]>([])
  const totalCount = ref(0)
  const limit = ref(100)
  const offset = ref(0)
  const filter = ref<QueryFilterNode>({ kind: 'matchAll' })
  const searchKeyword = ref('')
  const sorts = ref<QuerySortSpec[]>([])
  const groups = ref<QueryGroupSpec[]>([])
  const groupBuckets = ref<RecordGroupBucket[]>([])
  const hiddenFieldIds = ref<string[]>([])
  const columnWidths = ref<Record<string, number>>({})
  /** View-owned column order; empty means the table catalog `ordinal` order. */
  const fieldOrder = ref<string[]>([])
  const columnSummaries = ref<Record<string, ColumnSummaryOp>>({})
  const summaryResults = ref<Record<string, ColumnSummaryResult>>({})
  const selectedRecordIds = ref<string[]>([])
  const lastSelectedRecordId = ref<string | null>(null)
  const frozenColumns = ref<0 | 1>(0)
  const viewType = ref<NamedViewType>('grid')
  const kanbanConfig = ref<KanbanViewConfig | null>(null)
  const calendarConfig = ref<CalendarViewConfig | null>(null)
  const galleryConfig = ref<GalleryViewConfig | null>(null)
  const initialCalendarDate = new Date()
  const calendarYear = ref(initialCalendarDate.getFullYear())
  const calendarMonth = ref(initialCalendarDate.getMonth())
  const calendarWindowTruncated = ref(false)
  const calendarWindowBlockedReason = ref<string | null>(null)
  const undoStack = ref<UndoStackEntry[]>([])
  const undoing = ref(false)
  const staleResponseDetected = ref(false)
  const views = ref<NamedView[]>([])
  const activeViewId = ref<string | null>(null)
  const loading = ref(false)
  const saving = ref(false)
  const savingViewCount = ref(0)
  const savingView = computed(() => savingViewCount.value > 0)
  const lastSavedAt = ref<string | null>(null)
  /** Monotonic counter of same-base record-change events for backlink/observer refreshes. */
  const recordChangeGeneration = ref(0)
  const lastSyncedAt = ref<string | null>(null)
  const lastSyncedOrigin = ref<WorkspaceChangeOrigin | null>(null)
  const error = ref<string | null>(null)
  const errorRevision = ref(0)
  /** Recoverable notice for a saved view whose filter references deleted fields. */
  const viewNotice = ref<string | null>(null)
  /** Shared zero-layout-shift transient toast consumed by the workspace shell and inspector. */
  const transientNotice = ref<string | null>(null)
  const transientNoticeSeq = ref(0)
  /** Table identity of the most recent loadForActiveTable() run, initialized or not. */
  let loadedTableId: string | null = null
  /**
   * `${baseId}:${tableId}` whose default-view initialization actually finished. Tracking this
   * separately from `loadedTableId` lets an overlapping same-table load still apply the default
   * view instead of treating the table as ready before its first view request resolves.
   */
  let initializedTableKey: string | null = null
  let recordsRequestSeq = 0
  let viewsRequestSeq = 0
  let pendingCalendarWindowApplied = true
  // One token per loadForActiveTable() run: a stale run must never apply a view or query.
  let loadGeneration = 0
  // A view save completing late must not reselect the view the user navigated away from.
  let viewSelectionSeq = 0
  // A late save must not clobber a column reorder the user made while that save was in flight.
  let fieldOrderEditSeq = 0

  const MAX_COLUMN_SUMMARIES = QUERY_DSL_LIMITS.maxSummaries

  function isTableCurrent(baseId: string, tableId: string): boolean {
    return workspace.activeBaseId === baseId && workspace.activeTableId === tableId
  }

  function invalidateRecordRequests(): void {
    recordsRequestSeq += 1
    loading.value = false
  }

  function invalidateViewRequests(): void {
    viewsRequestSeq += 1
  }

  const selectedRecords = computed(() =>
    records.value.filter((record) => selectedRecordIds.value.includes(record.id))
  )
  const nonNullableUniqueFields = computed(() =>
    workspace.fields.filter((field) => field.unique && !field.definition.nullable)
  )
  /**
   * CREATE applies a non-null default even when the duplicate sends null, so unique fields with a
   * default value also collide on the unique index just like non-nullable unique fields.
   */
  const duplicateBlockingUniqueFields = computed(() =>
    workspace.fields.filter((field) => isDuplicateBlockingUniqueField(field))
  )
  const duplicateBlockingReason = computed<string | null>(() => {
    const blocked = duplicateBlockingUniqueFields.value
    if (blocked.length === 0) {
      return null
    }
    const requiredNames = blocked
      .filter((field) => !field.definition.nullable)
      .map((field) => field.displayName)
    const defaultNames = blocked
      .filter(
        (field) =>
          field.definition.nullable &&
          field.definition.defaultValue !== null &&
          field.definition.defaultValue !== undefined
      )
      .map((field) => field.displayName)
    const parts: string[] = []
    if (requiredNames.length > 0) {
      parts.push(`唯一且非空字段「${requiredNames.join('、')}」不允许复制记录`)
    }
    if (defaultNames.length > 0) {
      parts.push(
        `唯一字段「${defaultNames.join('、')}」设置了默认值，复制记录会触发唯一约束冲突，请先移除默认值`
      )
    }
    return parts.join('；')
  })
  const canUndo = computed(() => undoStack.value.length > 0)
  /** All columns in the active view's order; table order when the view has no custom order. */
  const orderedFields = computed(() => orderFieldsByView(workspace.fields, fieldOrder.value))
  const visibleFields = computed(() =>
    orderedFields.value.filter((field) => !hiddenFieldIds.value.includes(field.fieldId))
  )
  const allOnPageSelected = computed(
    () =>
      records.value.length > 0 &&
      records.value.every((record) => selectedRecordIds.value.includes(record.id))
  )
  const hasMore = computed(() => offset.value + records.value.length < totalCount.value)
  const activeView = computed(
    () => views.value.find((view) => view.viewId === activeViewId.value) ?? null
  )

  function normalizeKanbanConfig(config: KanbanViewConfig): KanbanViewConfig {
    return {
      groupFieldId: config.groupFieldId,
      cardFieldIds: [...(config.cardFieldIds ?? [])],
      hideEmptyColumns: config.hideEmptyColumns === true
    }
  }

  function normalizeCalendarConfig(config: CalendarViewConfig): CalendarViewConfig {
    return {
      dateFieldId: config.dateFieldId,
      ...(config.colorFieldId !== undefined ? { colorFieldId: config.colorFieldId } : {}),
      ...(config.weekStartsOn === 0 || config.weekStartsOn === 1
        ? { weekStartsOn: config.weekStartsOn }
        : {})
    }
  }

  function resetCalendarMonthToToday(): void {
    const today = new Date()
    calendarYear.value = today.getFullYear()
    calendarMonth.value = today.getMonth()
  }

  function resetCalendarWindowStatus(): void {
    calendarWindowTruncated.value = false
    calendarWindowBlockedReason.value = null
  }

  function activeCalendarDateField(): CatalogField | null {
    if (viewType.value !== 'calendar') {
      return null
    }
    const dateFieldId = calendarConfig.value?.dateFieldId
    if (!dateFieldId) {
      return null
    }
    const field = workspace.fields.find((candidate) => candidate.fieldId === dateFieldId)
    return field && isCalendarDateField(field) ? field : null
  }

  function activeCalendarColorField(): CatalogField | null {
    if (viewType.value !== 'calendar') {
      return null
    }
    const colorFieldId = calendarConfig.value?.colorFieldId
    if (!colorFieldId) {
      return null
    }
    const field = workspace.fields.find((candidate) => candidate.fieldId === colorFieldId)
    return field && field.fieldType === 'single_select' ? field : null
  }

  function calendarTouchedByFieldIds(fieldIds: readonly string[]): boolean {
    if (viewType.value !== 'calendar' || fieldIds.length === 0) {
      return false
    }
    const dateField = activeCalendarDateField()
    if (dateField && fieldIds.includes(dateField.fieldId)) {
      return true
    }
    const colorField = activeCalendarColorField()
    return colorField !== null && fieldIds.includes(colorField.fieldId)
  }

  function defaultKanbanCardFieldIds(
    fields: readonly CatalogField[],
    groupFieldId: string
  ): string[] {
    const titleField = resolveKanbanTitleField(fields, groupFieldId)
    return fields
      .filter(
        (field) =>
          field.fieldId !== groupFieldId && field.fieldId !== titleField?.fieldId
      )
      .slice(0, 3)
      .map((field) => field.fieldId)
  }

  function prunedKanbanCardFieldIds(
    fields: readonly CatalogField[],
    groupFieldId: string,
    source: readonly string[] | undefined
  ): string[] {
    const existingIds = new Set(fields.map((field) => field.fieldId))
    const seen = new Set<string>()
    const next: string[] = []
    for (const fieldId of source ?? []) {
      if (fieldId === groupFieldId || seen.has(fieldId) || !existingIds.has(fieldId)) {
        continue
      }
      seen.add(fieldId)
      next.push(fieldId)
      if (next.length >= MAX_KANBAN_CARD_FIELDS) {
        break
      }
    }
    return next
  }

  function pruneGalleryCardFieldIds(
    fields: readonly CatalogField[],
    coverFieldId: string | undefined,
    source: readonly string[] | undefined
  ): string[] {
    const existingIds = new Set(fields.map((field) => field.fieldId))
    const seen = new Set<string>()
    const next: string[] = []
    for (const fieldId of source ?? []) {
      if (fieldId === coverFieldId || seen.has(fieldId) || !existingIds.has(fieldId)) {
        continue
      }
      seen.add(fieldId)
      next.push(fieldId)
      if (next.length >= MAX_GALLERY_CARD_FIELDS) {
        break
      }
    }
    return next
  }

  function appendViewNotice(message: string): void {
    const existing = viewNotice.value
    if (!existing) {
      viewNotice.value = message
      return
    }
    if (!existing.includes(message)) {
      viewNotice.value = `${existing} ${message}`
    }
  }

  /**
   * Drops every query preference that points at a deleted field, then reconciles the live Kanban
   * board. A missing grouping field falls back to the first single_select field, or to the grid.
   */
  function reconcileActiveQueryWithSchema(
    fields: readonly CatalogField[] = workspace.fields
  ): boolean {
    if (workspace.schema === null) {
      return false
    }
    const liveFieldIds = new Set(fields.map((field) => field.fieldId))
    let changed = false

    const invalidFilterFieldIds = findInvalidFilterFieldIds(filter.value, [...fields])
    if (invalidFilterFieldIds.length > 0) {
      filter.value = { kind: 'matchAll' }
      resetCalendarWindowStatus()
      changed = true
      appendViewNotice(
        `筛选条件引用了已删除字段（${invalidFilterFieldIds.join('、')}），已临时显示全部记录；请更新或还原筛选条件。`
      )
    }
    const nextSorts = sorts.value.filter((spec) => liveFieldIds.has(spec.fieldId))
    if (nextSorts.length !== sorts.value.length) {
      sorts.value = nextSorts
      changed = true
    }
    const nextGroups = groups.value.filter((spec) => liveFieldIds.has(spec.fieldId))
    if (nextGroups.length !== groups.value.length) {
      groups.value = nextGroups
      changed = true
    }
    const nextHiddenFieldIds = hiddenFieldIds.value.filter((fieldId) =>
      liveFieldIds.has(fieldId)
    )
    if (nextHiddenFieldIds.length !== hiddenFieldIds.value.length) {
      hiddenFieldIds.value = nextHiddenFieldIds
      changed = true
    }
    const nextFieldOrder = fieldOrder.value.filter((fieldId) =>
      liveFieldIds.has(fieldId)
    )
    if (nextFieldOrder.length !== fieldOrder.value.length) {
      fieldOrder.value = nextFieldOrder
      changed = true
    }
    let summariesChanged = false
    const nextColumnSummaries: Record<string, ColumnSummaryOp> = {}
    for (const [fieldId, op] of Object.entries(columnSummaries.value)) {
      if (!liveFieldIds.has(fieldId)) {
        summariesChanged = true
        continue
      }
      nextColumnSummaries[fieldId] = op
    }
    if (summariesChanged) {
      columnSummaries.value = nextColumnSummaries
      changed = true
    }
    let widthsChanged = false
    const nextColumnWidths: Record<string, number> = {}
    for (const [fieldId, width] of Object.entries(columnWidths.value)) {
      if (!liveFieldIds.has(fieldId)) {
        widthsChanged = true
        continue
      }
      nextColumnWidths[fieldId] = width
    }
    if (widthsChanged) {
      columnWidths.value = nextColumnWidths
      changed = true
    }

    if (viewType.value === 'calendar') {
      const dateFields = fields.filter((field) => isCalendarDateField(field))
      const current = calendarConfig.value
      if (!current) {
        const firstDateField = dateFields[0]
        if (firstDateField) {
          calendarConfig.value = { dateFieldId: firstDateField.fieldId }
          return true
        }
        // An explicitly empty calendar stays on the calendar to show its create-field guidance.
        return changed
      }
      const dateField = fields.find(
        (field) => field.fieldId === current.dateFieldId && isCalendarDateField(field)
      )
      if (!dateField) {
        const fallbackField = dateFields[0]
        if (fallbackField) {
          const colorField = current.colorFieldId
            ? fields.find(
                (field) =>
                  field.fieldId === current.colorFieldId && field.fieldType === 'single_select'
              )
            : undefined
          calendarConfig.value = {
            dateFieldId: fallbackField.fieldId,
            ...(colorField ? { colorFieldId: colorField.fieldId } : {}),
            ...(current.weekStartsOn !== undefined
              ? { weekStartsOn: current.weekStartsOn }
              : {})
          }
          appendViewNotice(
            `原日历日期字段已删除或不再是日期字段，已自动切换为「${fallbackField.displayName}」。`
          )
          return true
        }
        viewType.value = 'grid'
        calendarConfig.value = null
        appendViewNotice('当前数据表已没有日期或日期时间字段，日历视图已安全降级为表格视图。')
        return true
      }
      if (current.colorFieldId) {
        const colorField = fields.find(
          (field) => field.fieldId === current.colorFieldId
        )
        if (!colorField || colorField.fieldType !== 'single_select') {
          const nextConfig: CalendarViewConfig = {
            dateFieldId: current.dateFieldId,
            ...(current.weekStartsOn !== undefined
              ? { weekStartsOn: current.weekStartsOn }
              : {})
          }
          calendarConfig.value = nextConfig
          return true
        }
      }
      return changed
    }
    if (viewType.value === 'gallery') {
      const current = galleryConfig.value
      if (!current) {
        galleryConfig.value = resolveDefaultGalleryConfig(fields)
        return true
      }
      const nextGallery: GalleryViewConfig = { ...current }
      let galleryChanged = false
      if (current.coverFieldId !== undefined) {
        const coverField = fields.find(
          (field) => field.fieldId === current.coverFieldId
        )
        if (!coverField || !isGalleryAttachmentField(coverField)) {
          delete nextGallery.coverFieldId
          galleryChanged = true
          appendViewNotice(
            coverField
              ? `原画廊封面字段「${coverField.displayName}」不再是附件字段，已切换为无封面。`
              : '原画廊封面字段已删除，已切换为无封面。'
          )
        }
      }
      const currentCardFieldIds = current.cardFieldIds
      if (currentCardFieldIds !== undefined) {
        const pruned = pruneGalleryCardFieldIds(
          fields,
          nextGallery.coverFieldId,
          currentCardFieldIds
        )
        const unchanged =
          pruned.length === currentCardFieldIds.length &&
          pruned.every((fieldId, index) => fieldId === currentCardFieldIds[index])
        if (!unchanged) {
          nextGallery.cardFieldIds = pruned
          galleryChanged = true
        }
      }
      if (galleryChanged) {
        galleryConfig.value = nextGallery
        return true
      }
      return changed
    }
    if (viewType.value !== 'kanban') {
      return changed
    }
    const selectableFields = fields.filter((field) => field.fieldType === 'single_select')
    const current = kanbanConfig.value
    if (!current) {
      const firstSelect = selectableFields[0]
      if (!firstSelect) {
        // An explicitly empty board stays in Kanban to show its create-field guidance.
        return changed
      }
      kanbanConfig.value = {
        groupFieldId: firstSelect.fieldId,
        cardFieldIds: defaultKanbanCardFieldIds(fields, firstSelect.fieldId),
        hideEmptyColumns: false
      }
      return true
    }
    const groupField = fields.find(
      (field) => field.fieldId === current.groupFieldId
    )
    if (groupField && groupField.fieldType === 'single_select') {
      const nextCardFieldIds = prunedKanbanCardFieldIds(
        fields,
        groupField.fieldId,
        current.cardFieldIds
      )
      const currentCardFieldIds = current.cardFieldIds ?? []
      if (
        nextCardFieldIds.length === currentCardFieldIds.length &&
        nextCardFieldIds.every((fieldId, index) => fieldId === currentCardFieldIds[index])
      ) {
        return changed
      }
      kanbanConfig.value = {
        ...current,
        cardFieldIds: nextCardFieldIds,
        hideEmptyColumns: current.hideEmptyColumns === true
      }
      return true
    }
    const fallbackField = selectableFields[0]
    if (fallbackField) {
      kanbanConfig.value = {
        groupFieldId: fallbackField.fieldId,
        cardFieldIds: prunedKanbanCardFieldIds(
          fields,
          fallbackField.fieldId,
          current.cardFieldIds
        ),
        hideEmptyColumns: current.hideEmptyColumns === true
      }
      appendViewNotice(
        `原看板分列字段已删除或不再是单选字段，已自动切换为「${fallbackField.displayName}」。`
      )
      return true
    }
    viewType.value = 'grid'
    kanbanConfig.value = null
    appendViewNotice('当前数据表已没有单选字段，看板视图已安全降级为表格视图。')
    return true
  }

  function activeKanbanGroupField(): CatalogField | null {
    if (viewType.value !== 'kanban') {
      return null
    }
    const groupFieldId = kanbanConfig.value?.groupFieldId
    if (!groupFieldId) {
      return null
    }
    const field = workspace.fields.find((candidate) => candidate.fieldId === groupFieldId)
    return field && field.fieldType === 'single_select' ? field : null
  }

  function workingState(): NamedViewWorkingState {
    return {
      filter: filter.value,
      sorts: sorts.value,
      groups: groups.value,
      hiddenFieldIds: hiddenFieldIds.value,
      columnWidths: columnWidths.value,
      columnSummaries: columnSummaries.value,
      fieldOrder: fieldOrder.value,
      frozenColumns: frozenColumns.value,
      viewType: viewType.value,
      kanban: kanbanConfig.value,
      calendar: calendarConfig.value,
      gallery: galleryConfig.value
    }
  }

  const isActiveViewDirty = computed(() => {
    const view = activeView.value
    if (!view) {
      return false
    }
    return isNamedViewConfigDirty(view.config, workingState(), workspace.fields)
  })

  /**
   * Applies a saved view after reconciling it with the live schema. Deleted sort/group/display
   * references are dropped; a filter that references a deleted field falls back to match-all so
   * table entry cannot be blocked by a backend INVALID_QUERY, with a recoverable notice instead.
   */
  function applyViewConfig(view: NamedView): void {
    const reconciled = reconcileNamedViewConfig(view.config, workspace.fields)
    const invalidFilterFieldIds = reconciled.invalidFilterFieldIds
    resetCalendarWindowStatus()
    viewSelectionSeq += 1
    fieldOrderEditSeq += 1
    activeViewId.value = view.viewId
    filter.value =
      invalidFilterFieldIds.length > 0 ? { kind: 'matchAll' } : reconciled.config.filter
    sorts.value = reconciled.config.sorts
    groups.value = reconciled.config.groups ?? []
    hiddenFieldIds.value = reconciled.config.hiddenFieldIds
    columnWidths.value = reconciled.config.columnWidths
    fieldOrder.value = reconciled.config.fieldOrder ? [...reconciled.config.fieldOrder] : []
    columnSummaries.value = reconciled.config.columnSummaries
      ? { ...reconciled.config.columnSummaries }
      : {}
    frozenColumns.value = reconciled.config.frozenColumns === 1 ? 1 : 0
    const reconciledKanban = reconciled.config.kanban
    const reconciledCalendar = reconciled.config.calendar
    const reconciledGallery = reconciled.config.gallery
    const nextViewType: NamedViewType =
      reconciled.config.viewType === 'kanban' && reconciledKanban
        ? 'kanban'
        : reconciled.config.viewType === 'calendar' && reconciledCalendar
          ? 'calendar'
          : reconciled.config.viewType === 'gallery'
            ? 'gallery'
            : 'grid'
    const wasCalendar = viewType.value === 'calendar'
    viewType.value = nextViewType
    kanbanConfig.value = reconciledKanban ? normalizeKanbanConfig(reconciledKanban) : null
    calendarConfig.value =
      nextViewType === 'calendar' && reconciledCalendar
        ? normalizeCalendarConfig(reconciledCalendar)
        : null
    galleryConfig.value =
      nextViewType === 'gallery'
        ? normalizeGalleryConfig(reconciledGallery ?? {}, workspace.fields) ?? {}
        : null
    if (nextViewType === 'calendar' && !wasCalendar) {
      resetCalendarMonthToToday()
    }
    offset.value = 0
    const notices: string[] = []
    if (invalidFilterFieldIds.length > 0) {
      notices.push(
        `视图「${view.displayName}」的筛选条件引用了已删除字段（${invalidFilterFieldIds.join('、')}），已临时显示全部记录；请更新或还原该视图。`
      )
    }
    if (reconciled.kanbanFallbackNotice) {
      notices.push(reconciled.kanbanFallbackNotice)
    }
    if (reconciled.calendarFallbackNotice) {
      notices.push(reconciled.calendarFallbackNotice)
    }
    if (reconciled.galleryFallbackNotice) {
      notices.push(reconciled.galleryFallbackNotice)
    }
    viewNotice.value = notices.length > 0 ? notices.join(' ') : null
  }

  /** Clears every query preference a view owns, without touching the view list itself. */
  function resetViewState(): void {
    viewSelectionSeq += 1
    fieldOrderEditSeq += 1
    filter.value = { kind: 'matchAll' }
    searchKeyword.value = ''
    sorts.value = []
    groups.value = []
    groupBuckets.value = []
    hiddenFieldIds.value = []
    columnWidths.value = {}
    columnSummaries.value = {}
    fieldOrder.value = []
    summaryResults.value = {}
    selectedRecordIds.value = []
    lastSelectedRecordId.value = null
    frozenColumns.value = 0
    viewType.value = 'grid'
    kanbanConfig.value = null
    calendarConfig.value = null
    galleryConfig.value = null
    resetCalendarMonthToToday()
    resetCalendarWindowStatus()
    undoStack.value = []
    offset.value = 0
    activeViewId.value = null
    viewNotice.value = null
  }

  /** A view write is single-flight: overlapping writes would race each other's config. */
  function beginViewMutation(): boolean {
    if (savingViewCount.value > 0) {
      return false
    }
    savingViewCount.value += 1
    return true
  }

  function endViewMutation(): void {
    savingViewCount.value = Math.max(0, savingViewCount.value - 1)
  }

  /** UI saves never re-emit legacy density; the backend still accepts it on read. */
  function withoutLegacyDensity(config: NamedView['config']): NamedView['config'] {
    if (config.density === undefined) {
      return config
    }
    const next = { ...config }
    delete next.density
    return next
  }

  /**
   * External refreshes must not replace rows that did not change: the open inspector watches the
   * record object, so a new identity would discard an unsaved draft without any real new data.
   */
  function serializedExpandedRelations(record: DataRecord): string {
    const expanded = record.expandedRelations
    if (!expanded) {
      return '{}'
    }
    const keys = Object.keys(expanded).sort()
    return JSON.stringify(keys.map((key) => [key, expanded[key]]))
  }

  function isSameRecordSnapshot(previous: DataRecord, next: DataRecord): boolean {
    return (
      previous.id === next.id &&
      previous.version === next.version &&
      previous.updatedAt === next.updatedAt &&
      serializedExpandedRelations(previous) === serializedExpandedRelations(next)
    )
  }

  function reconcileRecords(previous: DataRecord[], next: DataRecord[]): DataRecord[] {
    if (previous.length === 0 || next.length === 0) {
      return next
    }
    const previousById = new Map(previous.map((record) => [record.id, record]))
    return next.map((record) => {
      const existing = previousById.get(record.id)
      return existing && isSameRecordSnapshot(existing, record) ? existing : record
    })
  }

  function resetQueryState(): void {
    resetViewState()
    // Table A's views must never stay mounted while table B is loading.
    views.value = []
    clearNotice()
    clearError()
  }

  function summariesForRequest(): QuerySummarySpec[] {
    const hidden = new Set(hiddenFieldIds.value)
    const specs: QuerySummarySpec[] = []
    for (const field of workspace.fields) {
      if (hidden.has(field.fieldId)) {
        continue
      }
      const op = columnSummaries.value[field.fieldId]
      if (!op || !summaryOpsForField(field.fieldType).includes(op)) {
        continue
      }
      specs.push({ fieldId: field.fieldId, op })
      if (specs.length >= MAX_COLUMN_SUMMARIES) {
        break
      }
    }
    return specs
  }

  function requestForPage(): RecordQueryRequest {
    pendingCalendarWindowApplied = true
    const relationExpands = workspace.fields
      .filter((field) => field.fieldType === 'relation')
      .map((field) => ({ fieldId: field.fieldId }))
    const liveFieldIds = new Set(workspace.fields.map((field) => field.fieldId))
    const liveSorts = sorts.value.filter((spec) => liveFieldIds.has(spec.fieldId))
    const liveGroups = groups.value.filter((spec) => liveFieldIds.has(spec.fieldId))
    if (viewType.value === 'kanban') {
      const kanbanGroupField = activeKanbanGroupField()
      return {
        filter: filter.value,
        searchKeyword: searchKeyword.value.trim() || undefined,
        sorts: liveSorts,
        // Request lane buckets without mutating the user's grid grouping state.
        ...(kanbanGroupField
          ? { groups: [{ fieldId: kanbanGroupField.fieldId, direction: 'ASC' as const }] }
          : {}),
        expands: relationExpands.length > 0 ? relationExpands : undefined,
        limit: limit.value,
        offset: offset.value
      }
    }
    if (viewType.value === 'calendar') {
      const dateField = activeCalendarDateField()
      let calendarFilter = filter.value
      if (dateField) {
        const today = new Date()
        const todayYmd = formatLocalYmd(
          today.getFullYear(),
          today.getMonth(),
          today.getDate()
        )
        const grid = buildCalendarMonthGrid(
          calendarYear.value,
          calendarMonth.value,
          calendarConfig.value?.weekStartsOn ?? 1,
          todayYmd
        )
        const merged = mergeCalendarWindowFilterWithMeta(
          filter.value,
          buildCalendarWindowFilter(dateField, grid.rangeStartYmd, grid.rangeEndYmd)
        )
        calendarFilter = merged.filter
        pendingCalendarWindowApplied = merged.windowApplied
      }
      return {
        filter: calendarFilter,
        searchKeyword: searchKeyword.value.trim() || undefined,
        sorts: liveSorts,
        expands: relationExpands.length > 0 ? relationExpands : undefined,
        // The calendar always asks for one full 42-day window without mutating grid pagination.
        limit: QUERY_DSL_LIMITS.maxPageSize,
        offset: 0
      }
    }
    if (viewType.value === 'gallery') {
      return {
        filter: filter.value,
        searchKeyword: searchKeyword.value.trim() || undefined,
        sorts: liveSorts,
        expands: relationExpands.length > 0 ? relationExpands : undefined,
        limit: limit.value,
        offset: offset.value
      }
    }
    const summaries = summariesForRequest()
    return {
      filter: filter.value,
      searchKeyword: searchKeyword.value.trim() || undefined,
      sorts: liveSorts,
      groups: liveGroups,
      expands: relationExpands.length > 0 ? relationExpands : undefined,
      ...(summaries.length > 0 ? { summaries } : {}),
      limit: limit.value,
      offset: offset.value
    }
  }

  function applyCommittedRecordsMonotonically(
    committed: DataRecord[],
    options: {
      transform?: (existing: DataRecord, committed: DataRecord) => DataRecord
      missing?: (existing: DataRecord) => DataRecord
    } = {}
  ): void {
    if (committed.length === 0 && !options.missing) {
      return
    }
    const committedById = new Map(committed.map((record) => [record.id, record]))
    let stale = false
    records.value = records.value.map((existing) => {
      const incoming = committedById.get(existing.id)
      if (!incoming) {
        return options.missing ? options.missing(existing) : existing
      }
      if (incoming.version < existing.version) {
        stale = true
        return existing
      }
      return options.transform ? options.transform(existing, incoming) : incoming
    })
    if (stale) {
      staleResponseDetected.value = true
    }
  }

  async function loadRecords(options: { silent?: boolean } = {}): Promise<void> {
    const silent = options.silent === true
    const requestId = (recordsRequestSeq += 1)
    if (!workspace.activeBaseId || !workspace.activeTableId) {
      records.value = []
      totalCount.value = 0
      offset.value = 0
      groupBuckets.value = []
      summaryResults.value = {}
      resetCalendarWindowStatus()
      loading.value = false
      return
    }
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    reconcileActiveQueryWithSchema(workspace.fields)
    const query = requestForPage()
    const calendarRequest = viewType.value === 'calendar'
    const calendarWindowApplied = pendingCalendarWindowApplied
    if (!silent) {
      loading.value = true
      clearError()
    }
    try {
      const response = await runtimeApi.queryRecords(baseId, tableId, query)
      if (
        requestId !== recordsRequestSeq ||
        workspace.activeBaseId !== baseId ||
        workspace.activeTableId !== tableId
      ) {
        return
      }
      const calendarWindowBlocked =
        calendarRequest && !calendarWindowApplied && response.hasMore === true
      if (!calendarRequest) {
        resetCalendarWindowStatus()
      } else if (calendarWindowApplied) {
        calendarWindowBlockedReason.value = null
        calendarWindowTruncated.value = response.totalCount > response.records.length
      } else if (calendarWindowBlocked) {
        calendarWindowTruncated.value = false
        calendarWindowBlockedReason.value = CALENDAR_WINDOW_BLOCKED_REASON
      } else {
        calendarWindowTruncated.value = false
        calendarWindowBlockedReason.value = null
      }
      const visibleRecords = calendarWindowBlocked ? [] : response.records
      records.value = reconcileRecords(records.value, visibleRecords)
      staleResponseDetected.value = false
      totalCount.value = response.totalCount
      // Calendar windows always request limit=500/offset=0; keep the user's grid pagination intact.
      if (!calendarRequest) {
        limit.value = response.limit
        offset.value = response.offset
      }
      groupBuckets.value = response.groupBuckets ?? []
      summaryResults.value = response.summaries ?? {}
      selectedRecordIds.value = selectedRecordIds.value.filter((id) =>
        visibleRecords.some((record) => record.id === id)
      )
    } catch (cause) {
      if (
        !silent &&
        requestId === recordsRequestSeq &&
        workspace.activeBaseId === baseId &&
        workspace.activeTableId === tableId
      ) {
        setError(readableJimoErrorMessage(cause))
      }
    } finally {
      // The newest request owns the flag even when it is a silent refresh that superseded a
      // foreground load; otherwise a stale in-flight response could leave the skeleton stuck.
      if (
        requestId === recordsRequestSeq &&
        workspace.activeBaseId === baseId &&
        workspace.activeTableId === tableId
      ) {
        loading.value = false
      }
    }
  }

  /** External refresh marker consumed by StatusBar; local saves clear it. */
  function bumpRecordChangeGeneration(): void {
    recordChangeGeneration.value += 1
  }

  function markSynced(origin: WorkspaceChangeOrigin, at: string = new Date().toISOString()): void {
    if (origin === 'ui') {
      return
    }
    lastSyncedAt.value = at
    lastSyncedOrigin.value = origin
  }

  function clearSynced(): void {
    lastSyncedAt.value = null
    lastSyncedOrigin.value = null
  }

  /**
   * Fetches the active table's views and returns them so callers never read mutable global state
   * after an await. Returns null when the request was superseded or the table changed.
   */
  async function loadViews(): Promise<NamedView[] | null> {
    const requestId = (viewsRequestSeq += 1)
    if (!workspace.activeBaseId || !workspace.activeTableId) {
      views.value = []
      return null
    }
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    reconcileActiveQueryWithSchema(workspace.fields)
    try {
      const nextViews = await runtimeApi.listViews(baseId, tableId)
      if (requestId !== viewsRequestSeq || !isTableCurrent(baseId, tableId)) {
        return null
      }
      views.value = nextViews
      // External (live-sync) deletion must not leave activeViewId pointing at a missing view, and
      // must never keep the deleted view's order/preferences mounted on the Default tab: Default
      // ordinal drags assume the grid is in catalog order.
      if (
        activeViewId.value !== null &&
        !nextViews.some((view) => view.viewId === activeViewId.value)
      ) {
        resetViewState()
        const nextDefault = nextViews.find((view) => view.isDefault === true)
        if (nextDefault) {
          applyViewConfig(nextDefault)
        }
        // Live sync only refreshes the list here, so the grid must follow the reset/fallback view.
        await loadRecords({ silent: true })
      }
      return nextViews
    } catch (cause) {
      if (requestId === viewsRequestSeq && isTableCurrent(baseId, tableId)) {
        setError(readableJimoErrorMessage(cause))
      }
      return null
    }
  }

  async function loadForActiveTable(reset = false): Promise<void> {
    const generation = (loadGeneration += 1)
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    const tableKey = tableId === null ? null : `${baseId ?? ''}:${tableId}`
    const tableChanged = tableId !== loadedTableId
    // A same-table call that overlaps an unfinished initialization must run it too: the earlier
    // run is cancelled by generation, so this run alone owns applying the default view.
    const startingFresh = reset || tableChanged || initializedTableKey !== tableKey
    if (startingFresh) {
      invalidateRecordRequests()
      invalidateViewRequests()
      resetQueryState()
    }
    loadedTableId = tableId
    const isStale = (): boolean =>
      generation !== loadGeneration ||
      workspace.activeBaseId !== baseId ||
      workspace.activeTableId !== tableId
    if (!tableId) {
      initializedTableKey = null
      records.value = []
      totalCount.value = 0
      offset.value = 0
      groupBuckets.value = []
      summaryResults.value = {}
      views.value = []
      loading.value = false
      return
    }
    reconcileActiveQueryWithSchema(workspace.fields)
    if (startingFresh) {
      // Views must load first so a table's default view can shape the very first query. The
      // fetched list is used directly: after the await, global `views` may belong to another table.
      const fetchedViews = await loadViews()
      if (fetchedViews === null || isStale()) {
        return
      }
      if (activeViewId.value === null) {
        const defaultView = fetchedViews.find((view) => view.isDefault === true)
        if (defaultView) {
          applyViewConfig(defaultView)
        }
      }
      // Initialization is only complete after default-view resolution, so an overlapping load
      // for this same table below still takes this branch until the default has really applied.
      initializedTableKey = tableKey
      if (isStale()) {
        return
      }
      await loadRecords()
      return
    }
    // Silent refreshes and explicit reloads keep the active view and query untouched.
    if (isStale()) {
      return
    }
    await loadRecords()
    if (isStale()) {
      return
    }
    await loadViews()
  }

  function setFilter(next: QueryFilterNode): void {
    invalidateRecordRequests()
    resetCalendarWindowStatus()
    filter.value = next
    offset.value = 0
  }

  function setSearchKeyword(next: string): void {
    invalidateRecordRequests()
    resetCalendarWindowStatus()
    searchKeyword.value = next
    offset.value = 0
  }

  function setSorts(next: QuerySortSpec[]): void {
    invalidateRecordRequests()
    resetCalendarWindowStatus()
    sorts.value = next.slice(0, 5)
    offset.value = 0
  }

  function toggleSort(fieldId: string): void {
    const existing = sorts.value.find((sort) => sort.fieldId === fieldId)
    if (!existing) {
      setSorts([...sorts.value, { fieldId, direction: 'ASC' }])
    } else if (existing.direction === 'ASC') {
      setSorts(
        sorts.value.map((sort) =>
          sort.fieldId === fieldId ? { ...sort, direction: 'DESC' } : sort
        )
      )
    } else {
      setSorts(sorts.value.filter((sort) => sort.fieldId !== fieldId))
    }
  }

  function setGroups(next: QueryGroupSpec[]): void {
    invalidateRecordRequests()
    resetCalendarWindowStatus()
    groups.value = next.slice(0, 3)
    offset.value = 0
  }

  /**
   * A configured summary must be re-requested whenever its column becomes visible: a query
   * started while the column was hidden is still in flight and must be invalidated even though
   * the old cached result still has a key.
   */
  function revealedNeedsSummaryRefresh(fieldIds: string[]): boolean {
    return fieldIds.some((fieldId) => Object.hasOwn(columnSummaries.value, fieldId))
  }

  /**
   * Summary requests omit hidden columns, so revealing a column that has a configured summary
   * must refresh results or its footer stays on an em dash until some unrelated reload.
   */
  async function toggleFieldHidden(fieldId: string): Promise<void> {
    const wasHidden = hiddenFieldIds.value.includes(fieldId)
    hiddenFieldIds.value = wasHidden
      ? hiddenFieldIds.value.filter((id) => id !== fieldId)
      : [...hiddenFieldIds.value, fieldId]
    if (wasHidden && revealedNeedsSummaryRefresh([fieldId])) {
      await loadRecords({ silent: true })
    }
  }

  async function showAllFields(): Promise<void> {
    const needsSummaryReload = revealedNeedsSummaryRefresh(hiddenFieldIds.value)
    hiddenFieldIds.value = []
    if (needsSummaryReload) {
      await loadRecords({ silent: true })
    }
  }

  function setColumnWidth(fieldId: string, width: number): void {
    columnWidths.value = { ...columnWidths.value, [fieldId]: Math.max(88, width) }
  }

  /**
   * Reorders a column inside the active view only: the order lives in `fieldOrder`, never in the
   * table catalog, so the default table view and other named views keep their own order.
   */
  function reorderViewField(fieldId: string, targetIndex: number): boolean {
    const ids = orderedFields.value.map((field) => field.fieldId)
    const fromIndex = ids.indexOf(fieldId)
    if (fromIndex < 0) {
      return false
    }
    const clamped = Math.min(Math.max(0, Math.trunc(targetIndex)), ids.length - 1)
    if (clamped === fromIndex) {
      return false
    }
    const nextIds = [...ids]
    const [moved] = nextIds.splice(fromIndex, 1)
    if (!moved) {
      return false
    }
    nextIds.splice(clamped, 0, moved)
    fieldOrderEditSeq += 1
    // A dragged-back view must return to the implicit table order, not an explicit copy of it:
    // otherwise a later catalog `ordinal` change would leave this view stuck and falsely dirty.
    fieldOrder.value = sameFieldOrder(
      nextIds,
      workspace.fields.map((field) => field.fieldId)
    )
      ? []
      : nextIds
    return true
  }

  async function setColumnSummary(
    fieldId: string,
    op: ColumnSummaryOp | null
  ): Promise<void> {
    const next = { ...columnSummaries.value }
    if (op === null) {
      delete next[fieldId]
      if (Object.hasOwn(summaryResults.value, fieldId)) {
        const nextResults = { ...summaryResults.value }
        delete nextResults[fieldId]
        summaryResults.value = nextResults
      }
    } else {
      if (
        !Object.hasOwn(next, fieldId) &&
        Object.keys(next).length >= MAX_COLUMN_SUMMARIES
      ) {
        setError(`最多只能为 ${MAX_COLUMN_SUMMARIES} 个字段设置列汇总，请先移除其他列的汇总。`)
        return
      }
      next[fieldId] = op
    }
    columnSummaries.value = next
    invalidateRecordRequests()
    await loadRecords()
  }

  function toggleRecordSelection(recordId: string): void {
    lastSelectedRecordId.value = recordId
    selectedRecordIds.value = selectedRecordIds.value.includes(recordId)
      ? selectedRecordIds.value.filter((id) => id !== recordId)
      : [...selectedRecordIds.value, recordId]
  }

  function selectRecordRange(
    targetRecordId: string,
    visibleRecordIds: readonly string[]
  ): void {
    const anchorId = lastSelectedRecordId.value
    const anchorIndex = anchorId === null ? -1 : visibleRecordIds.indexOf(anchorId)
    const targetIndex = visibleRecordIds.indexOf(targetRecordId)
    if (anchorId === null || anchorIndex < 0 || targetIndex < 0) {
      toggleRecordSelection(targetRecordId)
      return
    }
    const start = Math.min(anchorIndex, targetIndex)
    const end = Math.max(anchorIndex, targetIndex)
    const rangeIds = visibleRecordIds.slice(start, end + 1)
    if (selectedRecordIds.value.includes(targetRecordId)) {
      const range = new Set(rangeIds)
      selectedRecordIds.value = selectedRecordIds.value.filter((id) => !range.has(id))
    } else {
      const next = [...selectedRecordIds.value]
      const seen = new Set(next)
      for (const id of rangeIds) {
        if (!seen.has(id)) {
          seen.add(id)
          next.push(id)
        }
      }
      selectedRecordIds.value = next
    }
    lastSelectedRecordId.value = targetRecordId
  }

  function toggleSelectAll(): void {
    if (allOnPageSelected.value) {
      selectedRecordIds.value = []
      lastSelectedRecordId.value = null
    } else {
      selectedRecordIds.value = records.value.map((record) => record.id)
      lastSelectedRecordId.value = null
    }
  }

  function clearSelection(): void {
    selectedRecordIds.value = []
    lastSelectedRecordId.value = null
  }

  function pushUndoEntry(entry: UndoStackEntry): void {
    const next = [...undoStack.value, entry]
    undoStack.value = next.slice(Math.max(0, next.length - MAX_UNDO_ENTRIES))
  }

  function dropUndoEntry(entry: UndoStackEntry): void {
    const index = undoStack.value.lastIndexOf(entry)
    if (index < 0) {
      return
    }
    const next = [...undoStack.value]
    next.splice(index, 1)
    undoStack.value = next
  }

  /**
   * Advances older local history entries for each record touched by a successful undo. Only a
   * direct predecessor (matching the pre-undo version) is rebased; an intervening external edit
   * keeps the mismatch so the next undo still fails safely with VERSION_CONFLICT.
   */
  function rebaseUndoEntriesAfterUndo(
    undoneEntry: UndoStackEntry,
    committed: DataRecord[]
  ): void {
    if (undoStack.value.length === 0) {
      return
    }
    const committedById = new Map(committed.map((record) => [record.id, record]))
    const undoneByRecord = new Map<string, UndoStackItem[]>()
    for (const item of undoneEntry.items) {
      const list = undoneByRecord.get(item.recordId) ?? []
      list.push(item)
      undoneByRecord.set(item.recordId, list)
    }
    let changed = false
    const next = undoStack.value.map((entry) => ({
      ...entry,
      items: entry.items.map((item) => ({ ...item }))
    }))
    for (const [recordId, undoneItems] of undoneByRecord) {
      const committedRecord = committedById.get(recordId)
      const previousVersion = undoneItems[0]?.previousVersion
      if (!committedRecord || previousVersion === undefined) {
        continue
      }
      for (let index = next.length - 1; index >= 0; index -= 1) {
        const candidate = next[index]
        if (!candidate) {
          continue
        }
        const matching = candidate.items.filter((item) => item.recordId === recordId)
        if (matching.length === 0) {
          continue
        }
        if (matching.some((item) => item.expectedVersion === previousVersion)) {
          for (const item of matching) {
            if (
              item.expectedVersion === previousVersion &&
              item.expectedVersion !== committedRecord.version
            ) {
              item.expectedVersion = committedRecord.version
              changed = true
            }
          }
        }
        break
      }
    }
    if (changed) {
      undoStack.value = next
    }
  }

  function setFrozenColumns(value: 0 | 1): void {
    frozenColumns.value = value === 1 ? 1 : 0
  }

  function toggleFreezeFirstColumn(): void {
    frozenColumns.value = frozenColumns.value === 1 ? 0 : 1
  }

  async function setViewType(nextType: NamedViewType): Promise<void> {
    const previousType = viewType.value
    if (viewType.value === nextType) {
      if (
        nextType === 'grid' ||
        activeKanbanGroupField() ||
        activeCalendarDateField() ||
        (nextType === 'gallery' && galleryConfig.value !== null)
      ) {
        return
      }
    }
    resetCalendarWindowStatus()
    if (nextType === 'kanban') {
      const existingGroupId = kanbanConfig.value?.groupFieldId
      const existingGroupField = existingGroupId
        ? workspace.fields.find((field) => field.fieldId === existingGroupId)
        : undefined
      if (existingGroupField && existingGroupField.fieldType === 'single_select') {
        kanbanConfig.value = {
          groupFieldId: existingGroupField.fieldId,
          cardFieldIds: prunedKanbanCardFieldIds(
            workspace.fields,
            existingGroupField.fieldId,
            kanbanConfig.value?.cardFieldIds
          ),
          hideEmptyColumns: kanbanConfig.value?.hideEmptyColumns === true
        }
      } else {
        const firstSingleSelect =
          workspace.fields.find((field) => field.fieldType === 'single_select') ?? null
        if (firstSingleSelect) {
          kanbanConfig.value = {
            groupFieldId: firstSingleSelect.fieldId,
            cardFieldIds: defaultKanbanCardFieldIds(
              workspace.fields,
              firstSingleSelect.fieldId
            ),
            hideEmptyColumns: kanbanConfig.value?.hideEmptyColumns === true
          }
        } else {
          kanbanConfig.value = null
        }
      }
    }
    if (nextType === 'calendar') {
      const current = calendarConfig.value
      const currentDateField = current
        ? workspace.fields.find(
            (field) => field.fieldId === current.dateFieldId && isCalendarDateField(field)
          )
        : undefined
      const selectedDateField =
        currentDateField ??
        workspace.fields.find((field) => isCalendarDateField(field)) ??
        null
      if (selectedDateField) {
        const colorField = current?.colorFieldId
          ? workspace.fields.find(
              (field) =>
                field.fieldId === current.colorFieldId && field.fieldType === 'single_select'
            )
          : undefined
        calendarConfig.value = normalizeCalendarConfig({
          dateFieldId: selectedDateField.fieldId,
          ...(colorField ? { colorFieldId: colorField.fieldId } : {}),
          ...(current?.weekStartsOn !== undefined
            ? { weekStartsOn: current.weekStartsOn }
            : {})
        })
      } else {
        calendarConfig.value = null
      }
      if (previousType !== 'calendar') {
        resetCalendarMonthToToday()
      }
    }
    if (nextType === 'gallery' && galleryConfig.value === null) {
      galleryConfig.value = resolveDefaultGalleryConfig(workspace.fields)
    }
    viewType.value = nextType
    clearSelection()
    await loadRecords()
  }

  async function setKanbanGroupField(fieldId: string): Promise<void> {
    const field = workspace.fields.find((candidate) => candidate.fieldId === fieldId)
    if (!field || field.fieldType !== 'single_select') {
      return
    }
    const current = kanbanConfig.value
    kanbanConfig.value = {
      groupFieldId: field.fieldId,
      cardFieldIds: prunedKanbanCardFieldIds(
        workspace.fields,
        field.fieldId,
        current?.cardFieldIds
      ),
      hideEmptyColumns: current?.hideEmptyColumns === true
    }
    await loadRecords()
  }

  function toggleKanbanCardField(fieldId: string): void {
    const currentConfig = kanbanConfig.value
    if (!currentConfig || fieldId === currentConfig.groupFieldId) {
      return
    }
    if (!workspace.fields.some((field) => field.fieldId === fieldId)) {
      return
    }
    const current = currentConfig.cardFieldIds ?? []
    if (current.includes(fieldId)) {
      kanbanConfig.value = {
        ...currentConfig,
        cardFieldIds: current.filter((candidate) => candidate !== fieldId)
      }
      return
    }
    if (current.length >= MAX_KANBAN_CARD_FIELDS) {
      setError(`每张卡片最多展示 ${MAX_KANBAN_CARD_FIELDS} 个摘要字段`)
      return
    }
    kanbanConfig.value = {
      ...currentConfig,
      cardFieldIds: [...current, fieldId]
    }
  }

  function setKanbanCardFields(fieldIds: string[]): void {
    const currentConfig = kanbanConfig.value
    if (!currentConfig) {
      return
    }
    kanbanConfig.value = {
      ...currentConfig,
      cardFieldIds: prunedKanbanCardFieldIds(
        workspace.fields,
        currentConfig.groupFieldId,
        fieldIds
      )
    }
  }

  function setKanbanHideEmptyColumns(hide: boolean): void {
    if (!kanbanConfig.value) {
      return
    }
    kanbanConfig.value = {
      ...kanbanConfig.value,
      hideEmptyColumns: hide === true
    }
  }

  async function setCalendarDateField(fieldId: string): Promise<void> {
    const field = workspace.fields.find((candidate) => candidate.fieldId === fieldId)
    if (!field || !isCalendarDateField(field)) {
      return
    }
    const current = calendarConfig.value
    const colorField = current?.colorFieldId
      ? workspace.fields.find(
          (candidate) =>
            candidate.fieldId === current.colorFieldId &&
            candidate.fieldType === 'single_select'
        )
      : undefined
    calendarConfig.value = normalizeCalendarConfig({
      dateFieldId: field.fieldId,
      ...(colorField ? { colorFieldId: colorField.fieldId } : {}),
      ...(current?.weekStartsOn !== undefined
        ? { weekStartsOn: current.weekStartsOn }
        : {})
    })
    resetCalendarWindowStatus()
    if (viewType.value === 'calendar') {
      await loadRecords()
    }
  }

  function setCalendarColorField(fieldId: string | null): void {
    const current = calendarConfig.value
    if (!current) {
      return
    }
    if (fieldId === null) {
      calendarConfig.value = normalizeCalendarConfig({
        dateFieldId: current.dateFieldId,
        ...(current.weekStartsOn !== undefined
          ? { weekStartsOn: current.weekStartsOn }
          : {})
      })
      return
    }
    const field = workspace.fields.find((candidate) => candidate.fieldId === fieldId)
    if (!field || field.fieldType !== 'single_select') {
      return
    }
    calendarConfig.value = normalizeCalendarConfig({
      ...current,
      colorFieldId: field.fieldId
    })
  }

  function setGalleryCoverField(fieldId: string | null): void {
    const current = galleryConfig.value ?? {}
    if (fieldId === null) {
      const next: GalleryViewConfig = { ...current }
      delete next.coverFieldId
      galleryConfig.value = next
      return
    }
    const field = workspace.fields.find(
      (candidate) =>
        candidate.fieldId === fieldId && isGalleryAttachmentField(candidate)
    )
    if (!field) {
      return
    }
    const next: GalleryViewConfig = { ...current, coverFieldId: field.fieldId }
    if (current.cardFieldIds !== undefined) {
      const cardFieldIds = pruneGalleryCardFieldIds(
        workspace.fields,
        field.fieldId,
        current.cardFieldIds
      )
      next.cardFieldIds = cardFieldIds
    }
    galleryConfig.value = next
  }

  function setGalleryCoverFit(fit: GalleryCoverFit): void {
    if (fit !== 'cover' && fit !== 'contain') {
      return
    }
    galleryConfig.value = { ...galleryConfig.value, coverFit: fit }
  }

  function setGalleryCardSize(size: GalleryCardSize): void {
    if (size !== 'compact' && size !== 'medium' && size !== 'large') {
      return
    }
    galleryConfig.value = { ...galleryConfig.value, cardSize: size }
  }

  function setGalleryCardFields(fieldIds: string[]): void {
    const current = galleryConfig.value ?? {}
    const pruned = pruneGalleryCardFieldIds(
      workspace.fields,
      current.coverFieldId,
      fieldIds
    )
    const next: GalleryViewConfig = { ...current, cardFieldIds: pruned }
    galleryConfig.value = next
  }

  async function setCalendarWeekStartsOn(
    weekStartsOn: CalendarWeekStartsOn
  ): Promise<void> {
    const current = calendarConfig.value
    if (!current || (weekStartsOn !== 0 && weekStartsOn !== 1)) {
      return
    }
    if ((current.weekStartsOn ?? 1) === weekStartsOn) {
      return
    }
    calendarConfig.value = normalizeCalendarConfig({ ...current, weekStartsOn })
    resetCalendarWindowStatus()
    if (
      viewType.value === 'calendar' &&
      workspace.activeBaseId !== null &&
      workspace.activeTableId !== null
    ) {
      invalidateRecordRequests()
      await loadRecords()
    }
  }

  async function setCalendarMonth(year: number, month: number): Promise<void> {
    if (!Number.isFinite(year) || !Number.isFinite(month)) {
      return
    }
    const normalized = new Date(Math.trunc(year), Math.trunc(month), 1)
    calendarYear.value = normalized.getFullYear()
    calendarMonth.value = normalized.getMonth()
    resetCalendarWindowStatus()
    await loadRecords()
  }

  async function shiftCalendarMonth(delta: number): Promise<void> {
    if (!Number.isFinite(delta)) {
      return
    }
    const next = new Date(
      calendarYear.value,
      calendarMonth.value + Math.trunc(delta),
      1
    )
    await setCalendarMonth(next.getFullYear(), next.getMonth())
  }

  async function goToCalendarToday(): Promise<void> {
    const today = new Date()
    await setCalendarMonth(today.getFullYear(), today.getMonth())
  }

  function setError(message: string): void {
    error.value = message
    errorRevision.value += 1
  }

  async function createRecord(fields: Record<string, unknown>): Promise<DataRecord | null> {
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    if (!baseId || !tableId) {
      return null
    }
    saving.value = true
    clearError()
    try {
      const response = await runtimeApi.commitChangeSet(baseId, tableId, {
        operations: [{ kind: 'CREATE', fields }],
        provenance: 'ui'
      })
      const created = response.records[0] ?? null
      if (!isTableCurrent(baseId, tableId)) {
        return created
      }
      invalidateRecordRequests()
      await loadRecords()
      lastSavedAt.value = new Date().toISOString()
      clearSynced()
      return created
        ? (records.value.find((record) => record.id === created.id) ?? created)
        : null
    } catch (cause) {
      setError(readableJimoErrorMessage(cause))
      return null
    } finally {
      saving.value = false
    }
  }

  async function updateRecordFields(
    recordId: string,
    fields: Record<string, unknown>,
    options: {
      expectedVersion?: number
      fallbackRecord?: DataRecord | null
      onCommitted?: (record: DataRecord) => void
    } = {}
  ): Promise<boolean> {
    if (!workspace.activeBaseId || !workspace.activeTableId) {
      return false
    }
    const current =
      records.value.find((record) => record.id === recordId) ??
      (options.fallbackRecord?.id === recordId ? options.fallbackRecord : null)
    if (!current) {
      return false
    }
    const targetBaseId = workspace.activeBaseId
    const targetTableId = workspace.activeTableId
    const targetFields = workspace.fields
    const previousValues: Record<string, unknown> = {}
    for (const fieldId of Object.keys(fields)) {
      previousValues[fieldId] = current.fields[fieldId]
    }
    // An inspector draft keeps the version it was opened at, so a save against a row that changed
    // externally must still fail with VERSION_CONFLICT instead of clobbering newer data.
    const expectedVersion = options.expectedVersion ?? current.version
    saving.value = true
    clearError()
    try {
      const response = await runtimeApi.commitChangeSet(
        targetBaseId,
        targetTableId,
        {
          operations: [
            {
              kind: 'UPDATE',
              recordId,
              expectedVersion,
              fields
            }
          ],
          provenance: 'ui'
        }
      )
      if (workspace.activeBaseId !== targetBaseId || workspace.activeTableId !== targetTableId) {
        return true
      }
      const updated = response.records[0]
      lastSavedAt.value = new Date().toISOString()
      clearSynced()
      const undoFields = Object.keys(fields)
      if (undoFields.length > 0) {
        const nextVersion = updated?.version ?? expectedVersion + 1
        const fieldNames = undoFields
          .map((fieldId) => targetFields.find((field) => field.fieldId === fieldId)?.displayName ?? fieldId)
          .join('、')
        pushUndoEntry({
          baseId: targetBaseId,
          tableId: targetTableId,
          label: `编辑 ${fieldNames}`,
          items: undoFields.map((fieldId) => ({
            recordId,
            fieldId,
            previousValue: previousValues[fieldId],
            previousVersion: expectedVersion,
            expectedVersion: nextVersion
          }))
        })
      }
      const relationFields = targetFields.filter((field) => field.fieldType === 'relation')
      const relationFieldIds = new Set(relationFields.map((field) => field.fieldId))
      const modifiedRelation = Object.keys(fields).some((fieldId) =>
        relationFieldIds.has(fieldId)
      )
      const hasActiveQuery =
        filter.value.kind !== 'matchAll' ||
        searchKeyword.value.trim().length > 0 ||
        sorts.value.length > 0 ||
        groups.value.length > 0
      const kanbanGroupField = activeKanbanGroupField()
      const kanbanGroupTouched =
        kanbanGroupField !== null && Object.hasOwn(fields, kanbanGroupField.fieldId)
      const calendarTouched = calendarTouchedByFieldIds(Object.keys(fields))
      const hasRelationLabels = Object.keys(current.expandedRelations ?? {}).length > 0
      const fallbackLabelFieldId = targetFields.find(
        (field) => field.fieldType !== 'relation' && field.fieldType !== 'attachment'
      )?.fieldId
      const selfRelationLabelTouched = relationFields.some((field) => {
        if (field.definition.type !== 'relation') {
          return false
        }
        const config = field.definition.config
        if (config.targetTableId !== targetTableId) {
          return false
        }
        const labelFieldId = config.labelFieldId || fallbackLabelFieldId
        return labelFieldId !== undefined && Object.hasOwn(fields, labelFieldId)
      })
      const shouldReload =
        hasActiveQuery ||
        kanbanGroupTouched ||
        calendarTouched ||
        modifiedRelation ||
        selfRelationLabelTouched ||
        (relationFields.length > 0 && !hasRelationLabels)
      // Editing a column with a visible configured summary changes its aggregate locally, but
      // the desktop shell suppresses its own live-sync event, so the footer needs this refresh.
      const summarizedFieldIds = new Set(summariesForRequest().map((spec) => spec.fieldId))
      const summaryNeedsReload = Object.keys(fields).some((fieldId) =>
        summarizedFieldIds.has(fieldId)
      )

      if (updated) {
        applyCommittedRecordsMonotonically([updated], {
          transform: (existing, incoming) => {
            const preservedExpanded = { ...existing.expandedRelations }
            if (modifiedRelation) {
              for (const fieldId of Object.keys(fields)) {
                if (relationFieldIds.has(fieldId)) {
                  delete preservedExpanded[fieldId]
                }
              }
            }
            const mergedExpanded = { ...preservedExpanded, ...incoming.expandedRelations }
            return Object.keys(mergedExpanded).length > 0
              ? { ...incoming, expandedRelations: mergedExpanded }
              : incoming
          }
        })
        options.onCommitted?.(updated)
      }
      invalidateRecordRequests()
      if (shouldReload) {
        await loadRecords({ silent: true })
      } else if (summaryNeedsReload) {
        await loadRecords({ silent: true })
      }
      return true
    } catch (cause) {
      setError(readableJimoErrorMessage(cause))
      return false
    } finally {
      saving.value = false
    }
  }

  async function updateRecordCell(
    recordId: string,
    fieldId: string,
    value: unknown
  ): Promise<boolean> {
    return updateRecordFields(recordId, { [fieldId]: value })
  }

  function applyBatchPatch(
    field: CatalogField,
    currentValue: unknown,
    patch: BatchFieldPatch
  ): unknown {
    if (patch.mode === 'set') {
      return patch.value
    }
    if (patch.mode === 'clear') {
      return null
    }
    const existing = Array.isArray(currentValue)
      ? currentValue.filter((item): item is string => typeof item === 'string')
      : []
    if (patch.mode === 'replace') {
      return [...new Set(patch.values)]
    }
    if (patch.mode === 'append') {
      return [...new Set([...existing, ...patch.values])]
    }
    // remove
    if (field.fieldType !== 'multi_select') {
      return currentValue
    }
    const removals = new Set(patch.values)
    return existing.filter((item) => !removals.has(item))
  }

  async function batchUpdateSelectedField(
    fieldId: string,
    patch: BatchFieldPatch
  ): Promise<boolean> {
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    if (!baseId || !tableId) {
      return false
    }
    const field = workspace.fields.find((candidate) => candidate.fieldId === fieldId)
    if (!field) {
      setError('字段不存在或已被删除')
      return false
    }
    if (patch.mode === 'clear' && !field.definition.nullable) {
      setError(`字段「${field.displayName}」不允许为空，无法批量清空`)
      return false
    }
    if (
      (patch.mode === 'replace' || patch.mode === 'append' || patch.mode === 'remove') &&
      field.fieldType !== 'multi_select'
    ) {
      setError(`字段「${field.displayName}」不支持该多选批量编辑方式`)
      return false
    }
    const targets = selectedRecords.value
    if (targets.length === 0) {
      setError('请先选择要批量编辑的记录')
      return false
    }
    if (targets.length > QUERY_DSL_LIMITS.maxChangeSetOps) {
      setError(`一次最多批量编辑 ${QUERY_DSL_LIMITS.maxChangeSetOps} 条记录`)
      return false
    }
    const nextValueByRecordId = new Map<string, unknown>()
    const operations = targets.map((record) => {
      const nextValue = applyBatchPatch(field, record.fields[fieldId], patch)
      nextValueByRecordId.set(record.id, nextValue)
      return {
        kind: 'UPDATE' as const,
        recordId: record.id,
        expectedVersion: record.version,
        fields: { [fieldId]: nextValue }
      }
    })
    saving.value = true
    clearError()
    try {
      const response = await runtimeApi.commitChangeSet(baseId, tableId, {
        operations,
        provenance: 'ui'
      })
      if (workspace.activeBaseId !== baseId || workspace.activeTableId !== tableId) {
        return true
      }
      const updatedById = new Map(response.records.map((record) => [record.id, record]))
      applyCommittedRecordsMonotonically(response.records, {
        transform: (existing, updated) => {
          const mergedExpanded = { ...existing.expandedRelations, ...updated.expandedRelations }
          return Object.keys(mergedExpanded).length > 0
            ? { ...updated, expandedRelations: mergedExpanded }
            : updated
        },
        missing: (existing) => {
          if (!nextValueByRecordId.has(existing.id)) {
            return existing
          }
          return {
            ...existing,
            version: existing.version + 1,
            fields: { ...existing.fields, [fieldId]: nextValueByRecordId.get(existing.id) }
          }
        }
      })
      pushUndoEntry({
        baseId,
        tableId,
        label: `批量编辑 ${field.displayName}`,
        items: targets.map((record) => {
          const updated = updatedById.get(record.id)
          return {
            recordId: record.id,
            fieldId,
            previousValue: record.fields[fieldId],
            previousVersion: record.version,
            expectedVersion: updated?.version ?? record.version + 1
          }
        })
      })
      invalidateRecordRequests()
      lastSavedAt.value = new Date().toISOString()
      clearSynced()
      const hasActiveQuery =
        filter.value.kind !== 'matchAll' ||
        searchKeyword.value.trim().length > 0 ||
        sorts.value.length > 0 ||
        groups.value.length > 0
      const summaryActive =
        Object.hasOwn(columnSummaries.value, fieldId) ||
        Object.keys(columnSummaries.value).length > 0
      const kanbanGroupTouched = activeKanbanGroupField()?.fieldId === fieldId
      const calendarTouched = calendarTouchedByFieldIds([fieldId])
      if (hasActiveQuery || summaryActive || kanbanGroupTouched || calendarTouched) {
        await loadRecords({ silent: true })
      }
      return true
    } catch (cause) {
      setError(readableJimoErrorMessage(cause))
      return false
    } finally {
      saving.value = false
    }
  }

  async function undoLastEdit(): Promise<boolean> {
    if (undoing.value) {
      return false
    }
    const entry = undoStack.value[undoStack.value.length - 1]
    if (!entry) {
      return false
    }
    undoing.value = true
    try {
      const baseId = workspace.activeBaseId
      const tableId = workspace.activeTableId
      if (!baseId || !tableId || entry.baseId !== baseId || entry.tableId !== tableId) {
        dropUndoEntry(entry)
        setError('撤销失败：当前数据表已切换，无法撤销上一张表的编辑')
        return false
      }
      const grouped = new Map<string, { expectedVersion: number; fields: Record<string, unknown> }>()
      for (const item of entry.items) {
        const existing = grouped.get(item.recordId)
        if (existing) {
          existing.fields[item.fieldId] = item.previousValue
          existing.expectedVersion = Math.max(existing.expectedVersion, item.expectedVersion)
        } else {
          grouped.set(item.recordId, {
            expectedVersion: item.expectedVersion,
            fields: { [item.fieldId]: item.previousValue }
          })
        }
      }
      if (grouped.size === 0) {
        dropUndoEntry(entry)
        return false
      }
      if (grouped.size > QUERY_DSL_LIMITS.maxChangeSetOps) {
        dropUndoEntry(entry)
        setError(`撤销失败：一次最多恢复 ${QUERY_DSL_LIMITS.maxChangeSetOps} 条记录`)
        return false
      }
      const operations = [...grouped.entries()].map(([recordId, group]) => ({
        kind: 'UPDATE' as const,
        recordId,
        expectedVersion: group.expectedVersion,
        fields: group.fields
      }))
      const targetFields = workspace.fields
      const undoneFieldIds = [...new Set(entry.items.map((item) => item.fieldId))]
      const relationFields = targetFields.filter((field) => field.fieldType === 'relation')
      const relationFieldIds = new Set(relationFields.map((field) => field.fieldId))
      const modifiedRelation = undoneFieldIds.some((fieldId) =>
        relationFieldIds.has(fieldId)
      )
      const fallbackLabelFieldId = targetFields.find(
        (field) => field.fieldType !== 'relation' && field.fieldType !== 'attachment'
      )?.fieldId
      const selfRelationLabelTouched = relationFields.some((field) => {
        if (field.definition.type !== 'relation') {
          return false
        }
        const config = field.definition.config
        if (config.targetTableId !== entry.tableId) {
          return false
        }
        const labelFieldId = config.labelFieldId || fallbackLabelFieldId
        return labelFieldId !== undefined && undoneFieldIds.includes(labelFieldId)
      })
      const hasRelationLabels = entry.items.some((item) => {
        const existing = records.value.find((record) => record.id === item.recordId)
        return Object.keys(existing?.expandedRelations ?? {}).length > 0
      })
      const hasActiveQuery =
        filter.value.kind !== 'matchAll' ||
        searchKeyword.value.trim().length > 0 ||
        sorts.value.length > 0 ||
        groups.value.length > 0
      const hasColumnSummaries = Object.keys(columnSummaries.value).length > 0
      const kanbanGroupField = activeKanbanGroupField()
      const kanbanGroupTouched =
        kanbanGroupField !== null && undoneFieldIds.includes(kanbanGroupField.fieldId)
      const calendarTouched = calendarTouchedByFieldIds(undoneFieldIds)
      saving.value = true
      clearError()
      try {
        const response = await runtimeApi.commitChangeSet(entry.baseId, entry.tableId, {
          operations,
          provenance: 'ui'
        })
        dropUndoEntry(entry)
        if (workspace.activeBaseId !== entry.baseId || workspace.activeTableId !== entry.tableId) {
          return true
        }
        rebaseUndoEntriesAfterUndo(entry, response.records)
        if (response.records.length > 0) {
          applyCommittedRecordsMonotonically(response.records, {
            transform: (existing, incoming) => {
              const preservedExpanded = { ...existing.expandedRelations }
              if (modifiedRelation) {
                for (const fieldId of undoneFieldIds) {
                  if (relationFieldIds.has(fieldId)) {
                    delete preservedExpanded[fieldId]
                  }
                }
              }
              const mergedExpanded = { ...preservedExpanded, ...incoming.expandedRelations }
              return Object.keys(mergedExpanded).length > 0
                ? { ...incoming, expandedRelations: mergedExpanded }
                : incoming
            }
          })
        }
        invalidateRecordRequests()
        lastSavedAt.value = new Date().toISOString()
        clearSynced()
        const shouldReload =
          hasActiveQuery ||
          kanbanGroupTouched ||
          calendarTouched ||
          modifiedRelation ||
          selfRelationLabelTouched ||
          (relationFields.length > 0 && !hasRelationLabels) ||
          hasColumnSummaries
        if (shouldReload) {
          await loadRecords({ silent: true })
        }
        return true
      } catch (cause) {
        dropUndoEntry(entry)
        setError(`撤销失败：${readableJimoErrorMessage(cause)}`)
        return false
      } finally {
        saving.value = false
      }
    } finally {
      undoing.value = false
    }
  }

  async function duplicateRecords(recordIds?: string[]): Promise<boolean> {
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    if (!baseId || !tableId) {
      return false
    }
    const blockedReason = duplicateBlockingReason.value
    if (blockedReason) {
      setError(`无法复制记录：${blockedReason}`)
      return false
    }
    const requestedIds = recordIds ?? selectedRecordIds.value
    const idSet = new Set(requestedIds)
    const targets = records.value.filter((record) => idSet.has(record.id))
    if (targets.length === 0) {
      setError('请先选择要复制的记录')
      return false
    }
    if (targets.length > QUERY_DSL_LIMITS.maxChangeSetOps) {
      setError(`一次最多复制 ${QUERY_DSL_LIMITS.maxChangeSetOps} 条记录`)
      return false
    }
    const uniqueFields = workspace.fields.filter((field) => field.unique)
    const clearFieldIds = uniqueFields
      .filter((field) => isNullableUniqueWithoutDefault(field))
      .map((field) => field.fieldId)
    const autoTextFields = uniqueFields.filter((field) => isDuplicateTextUniqueField(field))
    saving.value = true
    clearError()
    try {
      const usedValuesByField = new Map<string, Set<string>>()
      for (const field of autoTextFields) {
        const used = new Set<string>()
        for (const record of records.value) {
          const value = record.fields[field.fieldId]
          if (value === null || value === undefined) {
            continue
          }
          used.add(String(value))
        }
        usedValuesByField.set(field.fieldId, used)
      }
      if (autoTextFields.length > 0) {
        const seenPrefixes = new Set<string>()
        const prefixPredicates: Array<{ fieldId: string; prefix: string }> = []
        for (const field of autoTextFields) {
          for (const target of targets) {
            const { queryPrefix } = resolveDuplicateTextBase(
              field,
              target.fields[field.fieldId]
            )
            const key = `${field.fieldId}\u0000${queryPrefix}`
            if (seenPrefixes.has(key)) {
              continue
            }
            seenPrefixes.add(key)
            prefixPredicates.push({ fieldId: field.fieldId, prefix: queryPrefix })
          }
        }
        for (
          let start = 0;
          start < prefixPredicates.length;
          start += DUPLICATE_PREFIX_QUERY_CHUNK_SIZE
        ) {
          const chunk = prefixPredicates.slice(
            start,
            start + DUPLICATE_PREFIX_QUERY_CHUNK_SIZE
          )
          let offset = 0
          for (;;) {
            const response = await runtimeApi.queryRecords(baseId, tableId, {
              filter: {
                kind: 'or',
                children: chunk.map(({ fieldId, prefix }) => ({
                  kind: 'predicate',
                  fieldId,
                  operator: 'STARTS_WITH',
                  value: { type: 'STRING', value: prefix }
                }))
              },
              limit: QUERY_DSL_LIMITS.maxPageSize,
              offset
            })
            if (!isTableCurrent(baseId, tableId)) {
              return false
            }
            for (const record of response.records) {
              for (const field of autoTextFields) {
                const value = record.fields[field.fieldId]
                if (value === null || value === undefined) {
                  continue
                }
                usedValuesByField.get(field.fieldId)?.add(String(value))
              }
            }
            if (!response.hasMore) {
              break
            }
            offset += response.limit
          }
        }
        if (!isTableCurrent(baseId, tableId)) {
          return false
        }
      }
      const operations = targets.map((record) => {
        const fields: Record<string, unknown> = { ...record.fields }
        for (const fieldId of clearFieldIds) {
          fields[fieldId] = null
        }
        for (const field of autoTextFields) {
          const used = usedValuesByField.get(field.fieldId) as Set<string>
          const allocated = allocateDuplicateTextValue(
            field,
            record.fields[field.fieldId],
            used
          )
          used.add(allocated)
          fields[field.fieldId] = allocated
        }
        return { kind: 'CREATE' as const, fields }
      })
      await runtimeApi.commitChangeSet(baseId, tableId, {
        operations,
        provenance: 'ui'
      })
      if (workspace.activeBaseId !== baseId || workspace.activeTableId !== tableId) {
        return true
      }
      invalidateRecordRequests()
      lastSavedAt.value = new Date().toISOString()
      clearSynced()
      clearSelection()
      await loadRecords()
      return true
    } catch (cause) {
      setError(readableJimoErrorMessage(cause))
      return false
    } finally {
      saving.value = false
    }
  }

  async function deleteSelectedRecords(): Promise<void> {
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    if (!baseId || !tableId || selectedRecordIds.value.length === 0) {
      return
    }
    saving.value = true
    clearError()
    try {
      const operations = selectedRecords.value.map((record) => ({
        kind: 'DELETE' as const,
        recordId: record.id,
        expectedVersion: record.version
      }))
      await runtimeApi.commitChangeSet(baseId, tableId, {
        operations,
        provenance: 'ui'
      })
      if (!isTableCurrent(baseId, tableId)) {
        return
      }
      invalidateRecordRequests()
      selectedRecordIds.value = []
      await loadRecords()
      lastSavedAt.value = new Date().toISOString()
      clearSynced()
    } catch (cause) {
      setError(readableJimoErrorMessage(cause))
    } finally {
      saving.value = false
    }
  }

  async function deleteRecord(recordId: string): Promise<boolean> {
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    const target = records.value.find((record) => record.id === recordId)
    if (!baseId || !tableId || !target) {
      return false
    }
    saving.value = true
    clearError()
    try {
      await runtimeApi.commitChangeSet(baseId, tableId, {
        operations: [
          {
            kind: 'DELETE',
            recordId: target.id,
            expectedVersion: target.version
          }
        ],
        provenance: 'ui'
      })
      if (!isTableCurrent(baseId, tableId)) {
        return true
      }
      invalidateRecordRequests()
      selectedRecordIds.value = selectedRecordIds.value.filter((id) => id !== target.id)
      await loadRecords()
      lastSavedAt.value = new Date().toISOString()
      clearSynced()
      return true
    } catch (cause) {
      setError(readableJimoErrorMessage(cause))
      return false
    } finally {
      saving.value = false
    }
  }

  async function saveCurrentAsView(
    displayName: string,
    isDefault = false
  ): Promise<NamedView | null> {
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    if (!baseId || !tableId) {
      return null
    }
    if (!beginViewMutation()) {
      return null
    }
    const selectionSeq = viewSelectionSeq
    const fieldOrderSeq = fieldOrderEditSeq
    clearError()
    try {
      const view = await runtimeApi.saveView({
        baseId,
        tableId,
        displayName,
        isDefault,
        config: buildNamedViewConfigFromWorkingState(workingState(), workspace.fields)
      })
      // Navigation during the save owns the new table: never adopt A's view id into B.
      if (!isTableCurrent(baseId, tableId)) {
        return view
      }
      const nextViews = await loadViews()
      if (nextViews === null || !isTableCurrent(baseId, tableId)) {
        return view
      }
      // A same-table tab switch during the save owns the selection: the refreshed list still
      // shows the saved view, but a late completion must not reselect the view left behind.
      if (viewSelectionSeq === selectionSeq) {
        activeViewId.value = view.viewId
        viewNotice.value = null
        // The config builder omits a fieldOrder equal to table order: adopt that normalized
        // meaning so the working order keeps following later catalog ordinal changes.
        if (fieldOrderEditSeq === fieldOrderSeq) {
          fieldOrder.value = view.config.fieldOrder ? [...view.config.fieldOrder] : []
        }
      }
      return view
    } catch (cause) {
      setError(readableJimoErrorMessage(cause))
      return null
    } finally {
      endViewMutation()
    }
  }

  async function updateActiveView(): Promise<NamedView | null> {
    const view = activeView.value
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    if (!view || !baseId || !tableId) {
      return null
    }
    if (!beginViewMutation()) {
      return null
    }
    const selectionSeq = viewSelectionSeq
    const fieldOrderSeq = fieldOrderEditSeq
    clearError()
    try {
      const saved = await runtimeApi.saveView({
        viewId: view.viewId,
        baseId,
        tableId,
        displayName: view.displayName,
        isDefault: view.isDefault,
        config: buildNamedViewConfigFromWorkingState(workingState(), workspace.fields)
      })
      if (!isTableCurrent(baseId, tableId)) {
        return saved
      }
      const nextViews = await loadViews()
      if (nextViews === null || !isTableCurrent(baseId, tableId)) {
        return saved
      }
      // Only adopt the saved id while this save still owns the view selection; a same-table tab
      // switch during the save keeps its own config mounted and must not be overwritten here.
      if (
        viewSelectionSeq === selectionSeq &&
        nextViews.some((candidate) => candidate.viewId === saved.viewId)
      ) {
        activeViewId.value = saved.viewId
        // Adopt the saved normalized order, unless the user reordered again mid-save.
        if (fieldOrderEditSeq === fieldOrderSeq) {
          fieldOrder.value = saved.config.fieldOrder ? [...saved.config.fieldOrder] : []
        }
      }
      return saved
    } catch (cause) {
      setError(readableJimoErrorMessage(cause))
      return null
    } finally {
      endViewMutation()
    }
  }

  async function revertActiveView(): Promise<void> {
    const view = activeView.value
    if (!view) {
      return
    }
    if (!beginViewMutation()) {
      return
    }
    try {
      applyViewConfig(view)
      await loadRecords()
    } finally {
      endViewMutation()
    }
  }

  async function renameView(
    viewId: string,
    displayName: string
  ): Promise<NamedView | null> {
    const view = views.value.find((candidate) => candidate.viewId === viewId)
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    const name = displayName.trim()
    if (!view || !baseId || !tableId) {
      return null
    }
    if (name.length === 0) {
      setError('视图名称不能为空')
      return null
    }
    if (!beginViewMutation()) {
      return null
    }
    clearError()
    try {
      const saved = await runtimeApi.saveView({
        viewId: view.viewId,
        baseId,
        tableId,
        displayName: name,
        isDefault: view.isDefault,
        config: withoutLegacyDensity(view.config)
      })
      if (isTableCurrent(baseId, tableId)) {
        await loadViews()
      }
      return saved
    } catch (cause) {
      setError(readableJimoErrorMessage(cause))
      return null
    } finally {
      endViewMutation()
    }
  }

  async function setDefaultView(
    viewId: string,
    isDefault: boolean
  ): Promise<NamedView | null> {
    const view = views.value.find((candidate) => candidate.viewId === viewId)
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    if (!view || !baseId || !tableId) {
      return null
    }
    if (!beginViewMutation()) {
      return null
    }
    clearError()
    try {
      const saved = await runtimeApi.saveView({
        viewId: view.viewId,
        baseId,
        tableId,
        displayName: view.displayName,
        isDefault,
        config: withoutLegacyDensity(view.config)
      })
      if (isTableCurrent(baseId, tableId)) {
        await loadViews()
      }
      return saved
    } catch (cause) {
      setError(readableJimoErrorMessage(cause))
      return null
    } finally {
      endViewMutation()
    }
  }

  async function applyView(viewId: string | null): Promise<void> {
    if (viewId === null) {
      resetViewState()
      await loadRecords()
      return
    }
    const view = views.value.find((candidate) => candidate.viewId === viewId)
    if (!view) {
      return
    }
    applyViewConfig(view)
    await loadRecords()
  }

  async function deleteView(viewId: string): Promise<void> {
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    if (!baseId || !tableId) {
      return
    }
    if (!beginViewMutation()) {
      return
    }
    try {
      await runtimeApi.deleteView(baseId, tableId, viewId)
      if (!isTableCurrent(baseId, tableId)) {
        return
      }
      const wasActive = activeViewId.value === viewId
      if (wasActive) {
        // Never keep a deleted view's config silently mounted on the default tab.
        resetViewState()
      }
      const nextViews = await loadViews()
      if (nextViews === null || !isTableCurrent(baseId, tableId)) {
        return
      }
      if (!wasActive) {
        return
      }
      const defaultView = nextViews.find((view) => view.isDefault === true)
      if (defaultView) {
        applyViewConfig(defaultView)
      }
      await loadRecords()
    } catch (cause) {
      setError(readableJimoErrorMessage(cause))
    } finally {
      endViewMutation()
    }
  }

  async function setPage(nextOffset: number): Promise<void> {
    invalidateRecordRequests()
    offset.value = Math.max(0, nextOffset)
    await loadRecords()
  }

  async function nextPage(): Promise<void> {
    if (hasMore.value) {
      await setPage(offset.value + limit.value)
    }
  }

  async function previousPage(): Promise<void> {
    await setPage(Math.max(0, offset.value - limit.value))
  }

  function clearError(): void {
    error.value = null
  }

  function showNotice(message: string): void {
    const normalized = message.trim()
    if (!normalized) {
      return
    }
    transientNotice.value = normalized
    transientNoticeSeq.value += 1
  }

  function clearNotice(): void {
    transientNotice.value = null
  }

  // Silent schema refreshes (live sync, field edits) replace `workspace.fields` without calling
  // loadForActiveTable; reconcile the live Kanban state as soon as the new schema arrives.
  watch(
    () => [workspace.schema, workspace.fields] as const,
    ([schemaSnapshot, fields]) => {
      if (
        schemaSnapshot === null ||
        !workspace.activeTableId ||
        loadedTableId !== workspace.activeTableId
      ) {
        return
      }
      reconcileActiveQueryWithSchema(fields)
    }
  )

  return {
    records,
    totalCount,
    limit,
    offset,
    filter,
    searchKeyword,
    sorts,
    groups,
    groupBuckets,
    hiddenFieldIds,
    columnWidths,
    columnSummaries,
    fieldOrder,
    summaryResults,
    selectedRecordIds,
    lastSelectedRecordId,
    frozenColumns,
    viewType,
    kanbanConfig,
    calendarConfig,
    galleryConfig,
    calendarYear,
    calendarMonth,
    calendarWindowTruncated,
    calendarWindowBlockedReason,
    views,
    activeViewId,
    loading,
    saving,
    undoing,
    staleResponseDetected,
    savingView,
    savingViewCount,
    lastSavedAt,
    recordChangeGeneration,
    lastSyncedAt,
    lastSyncedOrigin,
    error,
    errorRevision,
    viewNotice,
    transientNotice,
    transientNoticeSeq,
    selectedRecords,
    nonNullableUniqueFields,
    duplicateBlockingUniqueFields,
    duplicateBlockingReason,
    canUndo,
    visibleFields,
    orderedFields,
    allOnPageSelected,
    hasMore,
    activeView,
    isActiveViewDirty,
    loadRecords,
    loadViews,
    bumpRecordChangeGeneration,
    markSynced,
    clearSynced,
    loadForActiveTable,
    setFilter,
    setSearchKeyword,
    setSorts,
    toggleSort,
    setGroups,
    toggleFieldHidden,
    showAllFields,
    setColumnWidth,
    reorderViewField,
    setColumnSummary,
    toggleRecordSelection,
    selectRecordRange,
    toggleSelectAll,
    clearSelection,
    resetViewState,
    setFrozenColumns,
    toggleFreezeFirstColumn,
    setViewType,
    setKanbanGroupField,
    toggleKanbanCardField,
    setKanbanCardFields,
    setKanbanHideEmptyColumns,
    setCalendarDateField,
    setCalendarColorField,
    setCalendarWeekStartsOn,
    setCalendarMonth,
    shiftCalendarMonth,
    goToCalendarToday,
    setGalleryCoverField,
    setGalleryCoverFit,
    setGalleryCardSize,
    setGalleryCardFields,
    setError,
    createRecord,
    updateRecordFields,
    updateRecordCell,
    batchUpdateSelectedField,
    undoLastEdit,
    duplicateRecords,
    deleteSelectedRecords,
    deleteRecord,
    saveCurrentAsView,
    updateActiveView,
    revertActiveView,
    renameView,
    setDefaultView,
    applyView,
    deleteView,
    setPage,
    nextPage,
    previousPage,
    clearError,
    showNotice,
    clearNotice,
    dismissViewNotice
  }

  function dismissViewNotice(): void {
    viewNotice.value = null
  }
})
