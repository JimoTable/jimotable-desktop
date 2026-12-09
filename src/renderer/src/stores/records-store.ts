import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { NamedView } from '@shared/catalog/catalog-types'
import type { WorkspaceChangeOrigin } from '@shared/rpc/workspace-change-event'
import type {
  DataRecord,
  QueryFilterNode,
  QueryGroupSpec,
  QuerySortSpec,
  RecordGroupBucket,
  RecordQueryRequest
} from '@shared/query-dsl/query-dsl-types'
import { readableJimoErrorMessage } from '../api/jimo-error-message'
import { runtimeApi } from '../api/runtime-transport'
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
  const selectedRecordIds = ref<string[]>([])
  const views = ref<NamedView[]>([])
  const activeViewId = ref<string | null>(null)
  const loading = ref(false)
  const saving = ref(false)
  const lastSavedAt = ref<string | null>(null)
  const lastSyncedAt = ref<string | null>(null)
  const lastSyncedOrigin = ref<WorkspaceChangeOrigin | null>(null)
  const error = ref<string | null>(null)
  let loadedTableId: string | null = null
  let recordsRequestSeq = 0
  let viewsRequestSeq = 0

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
  const visibleFields = computed(() =>
    workspace.fields.filter((field) => !hiddenFieldIds.value.includes(field.fieldId))
  )
  const allOnPageSelected = computed(
    () =>
      records.value.length > 0 &&
      records.value.every((record) => selectedRecordIds.value.includes(record.id))
  )
  const hasMore = computed(() => offset.value + records.value.length < totalCount.value)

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
    filter.value = { kind: 'matchAll' }
    searchKeyword.value = ''
    sorts.value = []
    groups.value = []
    groupBuckets.value = []
    hiddenFieldIds.value = []
    columnWidths.value = {}
    selectedRecordIds.value = []
    offset.value = 0
    activeViewId.value = null
    error.value = null
  }

  function requestForPage(): RecordQueryRequest {
    const relationExpands = workspace.fields
      .filter((field) => field.fieldType === 'relation')
      .map((field) => ({ fieldId: field.fieldId }))
    return {
      filter: filter.value,
      searchKeyword: searchKeyword.value.trim() || undefined,
      sorts: sorts.value,
      groups: groups.value,
      expands: relationExpands.length > 0 ? relationExpands : undefined,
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

  async function loadViews(): Promise<void> {
    const requestId = (viewsRequestSeq += 1)
    if (!workspace.activeBaseId || !workspace.activeTableId) {
      views.value = []
      return
    }
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    try {
      const nextViews = await runtimeApi.listViews(baseId, tableId)
      if (
        requestId !== viewsRequestSeq ||
        workspace.activeBaseId !== baseId ||
        workspace.activeTableId !== tableId
      ) {
        return
      }
      views.value = nextViews
    } catch (cause) {
      if (
        requestId === viewsRequestSeq &&
        workspace.activeBaseId === baseId &&
        workspace.activeTableId === tableId
      ) {
        error.value = readableJimoErrorMessage(cause)
      }
    }
  }

  async function loadForActiveTable(reset = false): Promise<void> {
    const tableId = workspace.activeTableId
    const tableChanged = tableId !== loadedTableId
    if (reset || tableChanged) {
      invalidateRecordRequests()
      invalidateViewRequests()
      resetQueryState()
    }
    loadedTableId = tableId
    if (!tableId) {
      records.value = []
      totalCount.value = 0
      offset.value = 0
      groupBuckets.value = []
      views.value = []
      loading.value = false
      return
    }
    await loadRecords()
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

  function toggleFieldHidden(fieldId: string): void {
    hiddenFieldIds.value = hiddenFieldIds.value.includes(fieldId)
      ? hiddenFieldIds.value.filter((id) => id !== fieldId)
      : [...hiddenFieldIds.value, fieldId]
  }

  function setColumnWidth(fieldId: string, width: number): void {
    columnWidths.value = { ...columnWidths.value, [fieldId]: Math.max(88, width) }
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
    if (!workspace.activeBaseId || !workspace.activeTableId) {
      return null
    }
    try {
      const view = await runtimeApi.saveView({
        baseId: workspace.activeBaseId,
        tableId: workspace.activeTableId,
        displayName,
        isDefault,
        config: {
          filter: filter.value,
          sorts: sorts.value,
          groups: groups.value.length > 0 ? groups.value : undefined,
          hiddenFieldIds: hiddenFieldIds.value,
          columnWidths: columnWidths.value
        }
      })
      views.value = await runtimeApi.listViews(workspace.activeBaseId, workspace.activeTableId)
      activeViewId.value = view.viewId
      return view
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return null
    }
  }

  async function applyView(viewId: string | null): Promise<void> {
    if (viewId === null) {
      activeViewId.value = null
      filter.value = { kind: 'matchAll' }
      sorts.value = []
      groups.value = []
      hiddenFieldIds.value = []
      columnWidths.value = {}
      offset.value = 0
      await loadRecords()
      return
    }
    const view = views.value.find((candidate) => candidate.viewId === viewId)
    if (!view) {
      return
    }
    activeViewId.value = view.viewId
    filter.value = view.config.filter
    sorts.value = view.config.sorts
    groups.value = view.config.groups ?? []
    hiddenFieldIds.value = view.config.hiddenFieldIds
    columnWidths.value = view.config.columnWidths
    offset.value = 0
    await loadRecords()
  }

  async function deleteView(viewId: string): Promise<void> {
    if (!workspace.activeBaseId || !workspace.activeTableId) {
      return
    }
    try {
      await runtimeApi.deleteView(workspace.activeBaseId, workspace.activeTableId, viewId)
      if (activeViewId.value === viewId) {
        activeViewId.value = null
      }
      views.value = await runtimeApi.listViews(workspace.activeBaseId, workspace.activeTableId)
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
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
    selectedRecordIds,
    views,
    activeViewId,
    loading,
    saving,
    lastSavedAt,
    lastSyncedAt,
    lastSyncedOrigin,
    error,
    selectedRecords,
    visibleFields,
    allOnPageSelected,
    hasMore,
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
    setColumnWidth,
    toggleRecordSelection,
    toggleSelectAll,
    clearSelection,
    createRecord,
    updateRecordFields,
    updateRecordCell,
    deleteSelectedRecords,
    saveCurrentAsView,
    applyView,
    deleteView,
    setPage,
    nextPage,
    previousPage,
    clearError
  }
})
