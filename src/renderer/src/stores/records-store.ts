import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { ColumnSummaryOp, NamedView } from '@shared/catalog/catalog-types'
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
  buildNamedViewConfigFromWorkingState,
  isNamedViewConfigDirty,
  orderFieldsByView,
  reconcileNamedViewConfig,
  sameFieldOrder,
  type NamedViewWorkingState
} from '../query/named-view-config-diff'
import { useWorkspaceStore } from './workspace-store'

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
  const views = ref<NamedView[]>([])
  const activeViewId = ref<string | null>(null)
  const loading = ref(false)
  const saving = ref(false)
  const savingViewCount = ref(0)
  const savingView = computed(() => savingViewCount.value > 0)
  const lastSavedAt = ref<string | null>(null)
  const lastSyncedAt = ref<string | null>(null)
  const lastSyncedOrigin = ref<WorkspaceChangeOrigin | null>(null)
  const error = ref<string | null>(null)
  /** Recoverable notice for a saved view whose filter references deleted fields. */
  const viewNotice = ref<string | null>(null)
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

  function workingState(): NamedViewWorkingState {
    return {
      filter: filter.value,
      sorts: sorts.value,
      groups: groups.value,
      hiddenFieldIds: hiddenFieldIds.value,
      columnWidths: columnWidths.value,
      columnSummaries: columnSummaries.value,
      fieldOrder: fieldOrder.value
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
    offset.value = 0
    viewNotice.value =
      invalidFilterFieldIds.length > 0
        ? `视图「${view.displayName}」的筛选条件引用了已删除字段（${invalidFilterFieldIds.join('、')}），已临时显示全部记录；请更新或还原该视图。`
        : null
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
    error.value = null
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
    const relationExpands = workspace.fields
      .filter((field) => field.fieldType === 'relation')
      .map((field) => ({ fieldId: field.fieldId }))
    const summaries = summariesForRequest()
    return {
      filter: filter.value,
      searchKeyword: searchKeyword.value.trim() || undefined,
      sorts: sorts.value,
      groups: groups.value,
      expands: relationExpands.length > 0 ? relationExpands : undefined,
      ...(summaries.length > 0 ? { summaries } : {}),
      limit: limit.value,
      offset: offset.value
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
      loading.value = false
      return
    }
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    const query = requestForPage()
    if (!silent) {
      loading.value = true
      error.value = null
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
      records.value = reconcileRecords(records.value, response.records)
      totalCount.value = response.totalCount
      limit.value = response.limit
      offset.value = response.offset
      groupBuckets.value = response.groupBuckets ?? []
      summaryResults.value = response.summaries ?? {}
      selectedRecordIds.value = selectedRecordIds.value.filter((id) =>
        response.records.some((record) => record.id === id)
      )
    } catch (cause) {
      if (
        !silent &&
        requestId === recordsRequestSeq &&
        workspace.activeBaseId === baseId &&
        workspace.activeTableId === tableId
      ) {
        error.value = readableJimoErrorMessage(cause)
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
        error.value = readableJimoErrorMessage(cause)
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
    filter.value = next
    offset.value = 0
  }

  function setSearchKeyword(next: string): void {
    invalidateRecordRequests()
    searchKeyword.value = next
    offset.value = 0
  }

  function setSorts(next: QuerySortSpec[]): void {
    invalidateRecordRequests()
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
        error.value = `最多只能为 ${MAX_COLUMN_SUMMARIES} 个字段设置列汇总，请先移除其他列的汇总。`
        return
      }
      next[fieldId] = op
    }
    columnSummaries.value = next
    invalidateRecordRequests()
    await loadRecords()
  }

  function toggleRecordSelection(recordId: string): void {
    selectedRecordIds.value = selectedRecordIds.value.includes(recordId)
      ? selectedRecordIds.value.filter((id) => id !== recordId)
      : [...selectedRecordIds.value, recordId]
  }

  function toggleSelectAll(): void {
    if (allOnPageSelected.value) {
      selectedRecordIds.value = []
    } else {
      selectedRecordIds.value = records.value.map((record) => record.id)
    }
  }

  function clearSelection(): void {
    selectedRecordIds.value = []
  }

  async function createRecord(fields: Record<string, unknown>): Promise<DataRecord | null> {
    if (!workspace.activeBaseId || !workspace.activeTableId) {
      return null
    }
    saving.value = true
    error.value = null
    try {
      const response = await runtimeApi.commitChangeSet(
        workspace.activeBaseId,
        workspace.activeTableId,
        { operations: [{ kind: 'CREATE', fields }], provenance: 'ui' }
      )
      const created = response.records[0] ?? null
      await loadRecords()
      lastSavedAt.value = new Date().toISOString()
      clearSynced()
      return created
        ? (records.value.find((record) => record.id === created.id) ?? created)
        : null
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return null
    } finally {
      saving.value = false
    }
  }

  async function updateRecordFields(
    recordId: string,
    fields: Record<string, unknown>,
    options: { expectedVersion?: number } = {}
  ): Promise<boolean> {
    if (!workspace.activeBaseId || !workspace.activeTableId) {
      return false
    }
    const current = records.value.find((record) => record.id === recordId)
    if (!current) {
      return false
    }
    const targetBaseId = workspace.activeBaseId
    const targetTableId = workspace.activeTableId
    const targetFields = workspace.fields
    // An inspector draft keeps the version it was opened at, so a save against a row that changed
    // externally must still fail with VERSION_CONFLICT instead of clobbering newer data.
    const expectedVersion = options.expectedVersion ?? current.version
    saving.value = true
    error.value = null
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
        const preservedExpanded = { ...current.expandedRelations }
        if (modifiedRelation) {
          for (const fieldId of Object.keys(fields)) {
            if (relationFieldIds.has(fieldId)) {
              delete preservedExpanded[fieldId]
            }
          }
        }
        const mergedExpanded = { ...preservedExpanded, ...updated.expandedRelations }
        records.value = records.value.map((record) => {
          if (record.id !== updated.id) {
            return record
          }
          return Object.keys(mergedExpanded).length > 0
            ? { ...updated, expandedRelations: mergedExpanded }
            : updated
        })
      }
      if (shouldReload) {
        await loadRecords()
      } else if (summaryNeedsReload) {
        await loadRecords({ silent: true })
      }
      return true
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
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

  async function deleteSelectedRecords(): Promise<void> {
    if (!workspace.activeBaseId || !workspace.activeTableId || selectedRecordIds.value.length === 0) {
      return
    }
    saving.value = true
    error.value = null
    try {
      const operations = selectedRecords.value.map((record) => ({
        kind: 'DELETE' as const,
        recordId: record.id,
        expectedVersion: record.version
      }))
      await runtimeApi.commitChangeSet(
        workspace.activeBaseId,
        workspace.activeTableId,
        { operations, provenance: 'ui' }
      )
      selectedRecordIds.value = []
      await loadRecords()
      lastSavedAt.value = new Date().toISOString()
      clearSynced()
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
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
    error.value = null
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
      error.value = readableJimoErrorMessage(cause)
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
    error.value = null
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
      error.value = readableJimoErrorMessage(cause)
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
      error.value = '视图名称不能为空'
      return null
    }
    if (!beginViewMutation()) {
      return null
    }
    error.value = null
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
      error.value = readableJimoErrorMessage(cause)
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
    error.value = null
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
      error.value = readableJimoErrorMessage(cause)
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
      error.value = readableJimoErrorMessage(cause)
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
    views,
    activeViewId,
    loading,
    saving,
    savingView,
    savingViewCount,
    lastSavedAt,
    lastSyncedAt,
    lastSyncedOrigin,
    error,
    viewNotice,
    selectedRecords,
    visibleFields,
    orderedFields,
    allOnPageSelected,
    hasMore,
    activeView,
    isActiveViewDirty,
    loadRecords,
    loadViews,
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
    toggleSelectAll,
    clearSelection,
    createRecord,
    updateRecordFields,
    updateRecordCell,
    deleteSelectedRecords,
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
    dismissViewNotice
  }

  function dismissViewNotice(): void {
    viewNotice.value = null
  }
})
