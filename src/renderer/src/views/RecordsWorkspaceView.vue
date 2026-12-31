<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { CatalogField, ColumnSummaryOp } from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'
import BatchEditModal from '../components/BatchEditModal.vue'
import CalendarView from '../components/CalendarView.vue'
import DataGrid from '../components/DataGrid.vue'
import GalleryView from '../components/GalleryView.vue'
import KanbanBoard from '../components/KanbanBoard.vue'
import SelectionBar from '../components/SelectionBar.vue'
import StatusBar from '../components/StatusBar.vue'
import TableTransferDrawer from '../components/TableTransferDrawer.vue'
import WorkspaceHeader from '../components/WorkspaceHeader.vue'
import WorkspaceToolbar from '../components/WorkspaceToolbar.vue'
import { displayFieldValue } from '../query/field-query-value'
import { buildCalendarCreateValue } from '../query/calendar-view-model'
import { useInspectorStore } from '../stores/inspector-store'
import { useImagePreviewStore } from '../stores/image-preview-store'
import { useRecordsStore, type BatchFieldPatch } from '../stores/records-store'
import { useWorkspaceStore } from '../stores/workspace-store'

const workspace = useWorkspaceStore()
const recordsStore = useRecordsStore()
const inspector = useInspectorStore()
const imagePreview = useImagePreviewStore()
const renameVisible = ref(false)
const renameDraft = ref('')
const deleteFieldVisible = ref(false)
const deletingField = ref<CatalogField | null>(null)
const transferVisible = ref(false)
const batchEditVisible = ref(false)
const batchEditError = ref<string | null>(null)
const transferInitialTab = ref<'export' | 'import' | undefined>(undefined)
const transferInitialScope = ref<'selected' | 'filtered' | 'all' | undefined>(undefined)
const transientNotice = computed(() => recordsStore.transientNotice)
const TRANSIENT_NOTICE_DURATION_MS = 2000
let transientNoticeTimer: ReturnType<typeof setTimeout> | null = null
const ERROR_NOTICE_DURATION_MS = 4500
let errorNoticeTimer: ReturnType<typeof setTimeout> | null = null
let errorNoticeHovered = false
let errorNoticeFocused = false

const activeTable = computed(() => workspace.activeTable)
const tableFields = computed(() => recordsStore.orderedFields)
const recordCount = computed(() => recordsStore.totalCount)
const selectedCount = computed(() => recordsStore.selectedRecordIds.length)
const duplicateDisabledReason = computed(() => recordsStore.duplicateBlockingReason)
const kanbanContextKey = computed(() =>
  [
    workspace.activeBaseId ?? '',
    workspace.activeTableId ?? '',
    recordsStore.activeViewId ?? '',
    recordsStore.kanbanConfig?.groupFieldId ?? ''
  ].join('|')
)
const calendarContextKey = computed(() =>
  [
    workspace.activeBaseId ?? '',
    workspace.activeTableId ?? '',
    recordsStore.activeViewId ?? '',
    recordsStore.calendarConfig?.dateFieldId ?? '',
    recordsStore.calendarYear,
    recordsStore.calendarMonth
  ].join(':')
)
const galleryContextKey = computed(() =>
  [
    workspace.activeBaseId ?? '',
    workspace.activeTableId ?? '',
    recordsStore.activeViewId ?? '',
    recordsStore.galleryConfig?.coverFieldId ?? '',
    recordsStore.offset,
    recordsStore.limit
  ].join('|')
)
const hasActiveGalleryFilter = computed(
  () =>
    recordsStore.filter.kind !== 'matchAll' ||
    recordsStore.searchKeyword.trim().length > 0
)

watch(
  () => workspace.activeTableId,
  async (tableId) => {
    await recordsStore.loadForActiveTable()
    if (!tableId) {
      recordsStore.clearSelection()
    }
  },
  { immediate: true }
)

function openAddRecord(): void {
  inspector.startCreateRecord()
}

function openRecord(record: DataRecord): void {
  inspector.openRecord(record.id)
}

function openLinkedRecord(payload: {
  targetTableId: string
  targetRecordId: string
  sourceRecord: DataRecord
}): void {
  const fields = workspace.fields
  const labelField =
    fields.find(
      (field) =>
        field.fieldType !== 'relation' &&
        field.fieldType !== 'attachment' &&
        field.fieldType !== 'json'
    ) ?? fields[0]
  const rawLabel = labelField
    ? displayFieldValue(labelField, payload.sourceRecord.fields[labelField.fieldId]).trim()
    : ''
  inspector.requestNavigateToLinkedRecord(
    payload.targetTableId,
    payload.targetRecordId,
    {
      baseId: workspace.activeBaseId ?? '',
      tableId: workspace.activeTableId ?? '',
      tableName: workspace.activeTable?.displayName ?? workspace.activeTableId ?? '',
      recordId: payload.sourceRecord.id,
      recordLabel: rawLabel.length > 0 ? rawLabel : payload.sourceRecord.id
    }
  )
}

function openTransfer(): void {
  transferInitialTab.value = undefined
  transferInitialScope.value = undefined
  transferVisible.value = true
}

function openExportSelected(): void {
  transferInitialTab.value = 'export'
  transferInitialScope.value = 'selected'
  transferVisible.value = true
}

defineExpose({ openAddRecord, openTransfer })

function openAddField(): void {
  inspector.openFieldForm(null)
}

function openEditField(field: CatalogField): void {
  inspector.openFieldForm(field.fieldId)
}

function askDeleteField(field: CatalogField): void {
  deletingField.value = field
  deleteFieldVisible.value = true
}

async function deleteField(): Promise<void> {
  if (!deletingField.value) {
    return
  }
  await workspace.deleteField(deletingField.value.tableId, deletingField.value.fieldId)
  deleteFieldVisible.value = false
  deletingField.value = null
  await recordsStore.loadForActiveTable()
}

function openRenameTable(): void {
  renameDraft.value = activeTable.value?.displayName ?? ''
  renameVisible.value = true
}

async function submitRenameTable(): Promise<void> {
  const name = renameDraft.value.trim()
  if (!name || !activeTable.value) {
    return
  }
  await workspace.renameTable(activeTable.value.tableId, name)
  renameVisible.value = false
}

async function saveView(name: string): Promise<void> {
  await recordsStore.saveCurrentAsView(name)
}

async function deleteView(viewId: string): Promise<void> {
  await recordsStore.deleteView(viewId)
}

async function updateCell(payload: {
  recordId: string
  fieldId: string
  value: unknown
  done?: () => void
}): Promise<void> {
  try {
    await recordsStore.updateRecordCell(payload.recordId, payload.fieldId, payload.value)
  } finally {
    payload.done?.()
  }
}

async function deleteSelected(): Promise<void> {
  await recordsStore.deleteSelectedRecords()
}

function openBatchEdit(): void {
  batchEditError.value = null
  batchEditVisible.value = true
}

async function submitBatchEdit(payload: {
  fieldId: string
  patch: BatchFieldPatch
}): Promise<void> {
  const ok = await recordsStore.batchUpdateSelectedField(payload.fieldId, payload.patch)
  if (ok) {
    batchEditVisible.value = false
    batchEditError.value = null
  } else {
    batchEditError.value = recordsStore.error ?? '批量编辑失败'
  }
}

async function duplicateSelected(): Promise<void> {
  await recordsStore.duplicateRecords()
}

function selectRecordRange(payload: {
  recordId: string
  visibleRecordIds: string[]
}): void {
  recordsStore.selectRecordRange(payload.recordId, payload.visibleRecordIds)
}

function clearTransientNoticeTimer(): void {
  if (transientNoticeTimer !== null) {
    clearTimeout(transientNoticeTimer)
    transientNoticeTimer = null
  }
}

function showTransientNotice(message: string): void {
  recordsStore.showNotice(message)
}

watch(
  () => [recordsStore.transientNoticeSeq, recordsStore.transientNotice] as const,
  ([, notice]) => {
    clearTransientNoticeTimer()
    if (!notice) {
      return
    }
    transientNoticeTimer = setTimeout(() => {
      transientNoticeTimer = null
      recordsStore.clearNotice()
    }, TRANSIENT_NOTICE_DURATION_MS)
  },
  { immediate: true }
)

function clearErrorNoticeTimer(): void {
  if (errorNoticeTimer !== null) {
    clearTimeout(errorNoticeTimer)
    errorNoticeTimer = null
  }
}

function isErrorNoticePaused(): boolean {
  return errorNoticeHovered || errorNoticeFocused
}

function scheduleErrorNoticeDismiss(): void {
  clearErrorNoticeTimer()
  if (!recordsStore.error || isErrorNoticePaused()) {
    return
  }
  errorNoticeTimer = setTimeout(() => {
    errorNoticeTimer = null
    recordsStore.clearError()
  }, ERROR_NOTICE_DURATION_MS)
}

function pauseErrorNoticeTimer(): void {
  errorNoticeHovered = true
  clearErrorNoticeTimer()
}

function resumeErrorNoticeTimer(): void {
  errorNoticeHovered = false
  if (recordsStore.error && !isErrorNoticePaused()) {
    scheduleErrorNoticeDismiss()
  }
}

function onErrorNoticeFocusIn(): void {
  errorNoticeFocused = true
  clearErrorNoticeTimer()
}

function onErrorNoticeFocusOut(event: FocusEvent): void {
  const currentTarget = event.currentTarget
  if (
    currentTarget instanceof HTMLElement &&
    event.relatedTarget instanceof Node &&
    currentTarget.contains(event.relatedTarget)
  ) {
    return
  }
  errorNoticeFocused = false
  if (recordsStore.error && !isErrorNoticePaused()) {
    scheduleErrorNoticeDismiss()
  }
}

function dismissWorkspaceError(): void {
  clearErrorNoticeTimer()
  errorNoticeHovered = false
  errorNoticeFocused = false
  recordsStore.clearError()
}

watch(
  () => [recordsStore.error, recordsStore.errorRevision] as const,
  ([error]) => {
    if (error) {
      if (!isErrorNoticePaused()) {
        scheduleErrorNoticeDismiss()
      }
      return
    }
    clearErrorNoticeTimer()
    errorNoticeHovered = false
    errorNoticeFocused = false
  },
  { immediate: true }
)

async function undoLastEdit(): Promise<void> {
  const undone = await recordsStore.undoLastEdit()
  if (undone) {
    showTransientNotice('已撤销上一步编辑')
  }
}

function isEditableWorkspaceTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false
  }
  if (target.closest('[contenteditable]') !== null) {
    return true
  }
  const tag = target.tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select'
}

/** Arco hides closed modals/drawers on an ancestor container, not on the wrapper itself. */
function isEffectivelyVisible(element: HTMLElement): boolean {
  let node: HTMLElement | null = element
  while (node) {
    if (node.hidden || node.getAttribute('aria-hidden') === 'true') {
      return false
    }
    const style = window.getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false
    }
    node = node.parentElement
  }
  return true
}

function isArcoOverlayVisible(wrapper: HTMLElement): boolean {
  if (!isEffectivelyVisible(wrapper)) {
    return false
  }
  if (wrapper.classList.contains('arco-modal-wrapper')) {
    const modal = wrapper.querySelector<HTMLElement>('.arco-modal')
    return modal ? isEffectivelyVisible(modal) : true
  }
  if (wrapper.classList.contains('arco-drawer-wrapper')) {
    const drawer = wrapper.querySelector<HTMLElement>('.arco-drawer')
    return drawer ? isEffectivelyVisible(drawer) : true
  }
  return true
}

function hasVisibleWorkspaceOverlay(): boolean {
  if (
    imagePreview.visible ||
    batchEditVisible.value ||
    transferVisible.value ||
    renameVisible.value ||
    deleteFieldVisible.value
  ) {
    return true
  }
  const arcoOverlayVisible = Array.from(
    document.querySelectorAll<HTMLElement>('.arco-modal-wrapper, .arco-drawer-wrapper')
  ).some((wrapper) => isArcoOverlayVisible(wrapper))
  if (arcoOverlayVisible) {
    return true
  }
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role="dialog"][aria-modal="true"], [role="alertdialog"]'
    )
  ).some((dialog) => isEffectivelyVisible(dialog))
}

function onWorkspaceUndoKeydown(event: KeyboardEvent): void {
  if (
    !(event.ctrlKey || event.metaKey) ||
    event.altKey ||
    event.shiftKey ||
    event.key.toLowerCase() !== 'z'
  ) {
    return
  }
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) {
    return
  }
  if (isEditableWorkspaceTarget(event.target)) {
    return
  }
  if (hasVisibleWorkspaceOverlay()) {
    return
  }
  if (!recordsStore.canUndo) {
    return
  }
  event.preventDefault()
  void undoLastEdit()
}

onMounted(() => {
  window.addEventListener('keydown', onWorkspaceUndoKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWorkspaceUndoKeydown)
  clearTransientNoticeTimer()
  recordsStore.clearNotice()
  clearErrorNoticeTimer()
})

async function quickAddRecord(payload: {
  fields: Record<string, unknown>
  done?: (ok: boolean) => void
}): Promise<void> {
  const created = await recordsStore.createRecord(payload.fields)
  payload.done?.(created !== null)
}

async function moveKanbanCard(payload: {
  recordId: string
  fieldId: string
  nextOptionKey: string | null
}): Promise<void> {
  await recordsStore.updateRecordCell(payload.recordId, payload.fieldId, payload.nextOptionKey)
}

async function quickCreateKanbanCard(payload: {
  fields: Record<string, unknown>
  done?: (ok: boolean) => void
}): Promise<void> {
  const created = await recordsStore.createRecord(payload.fields)
  payload.done?.(created !== null)
}

function addRecordInKanbanColumn(optionKey: string | null): void {
  const groupFieldId = recordsStore.kanbanConfig?.groupFieldId
  inspector.startCreateRecord(groupFieldId ? { [groupFieldId]: optionKey } : undefined)
}

async function duplicateKanbanRecord(record: DataRecord): Promise<void> {
  await duplicateSingleRecord(record)
}

async function deleteKanbanRecord(record: DataRecord): Promise<void> {
  await deleteSingleRecord(record)
}

async function duplicateSingleRecord(record: DataRecord): Promise<void> {
  await recordsStore.duplicateRecords([record.id])
}

async function deleteSingleRecord(record: DataRecord): Promise<void> {
  await recordsStore.deleteRecord(record.id)
}

function addSelectFieldFromKanban(): void {
  inspector.openFieldForm(null)
}

async function moveCalendarEvent(payload: {
  recordId: string
  fieldId: string
  nextValue: string
}): Promise<void> {
  await recordsStore.updateRecordCell(payload.recordId, payload.fieldId, payload.nextValue)
}

function addRecordOnDate(ymd: string): void {
  const dateFieldId = recordsStore.calendarConfig?.dateFieldId
  const dateField = dateFieldId
    ? workspace.fields.find(
        (field) =>
          field.fieldId === dateFieldId &&
          (field.fieldType === 'date' || field.fieldType === 'datetime')
      )
    : undefined
  if (!dateField) {
    inspector.startCreateRecord()
    return
  }
  inspector.startCreateRecord({
    [dateField.fieldId]: buildCalendarCreateValue(dateField, ymd)
  })
}

function addDateFieldFromCalendar(): void {
  inspector.openFieldForm(null)
}

function switchCalendarToGrid(): void {
  void recordsStore.setViewType('grid')
}

function reportGridError(message: string): void {
  recordsStore.setError(message)
}

function setLimit(value: number): void {
  recordsStore.limit = value
  void recordsStore.loadRecords()
}

function resizeColumn(payload: { fieldId: string; width: number }): void {
  recordsStore.setColumnWidth(payload.fieldId, payload.width)
}

async function reorderField(payload: {
  fieldId: string
  targetOrdinal: number
}): Promise<void> {
  // A named view owns its column order; only the default table view may touch jt_fields.ordinal.
  if (recordsStore.activeViewId !== null) {
    recordsStore.reorderViewField(payload.fieldId, payload.targetOrdinal)
    return
  }
  const tableId = workspace.activeTableId
  if (!tableId) {
    return
  }
  await workspace.reorderField(tableId, payload.fieldId, payload.targetOrdinal)
}

async function updateColumnSummary(payload: {
  fieldId: string
  op: ColumnSummaryOp | null
}): Promise<void> {
  await recordsStore.setColumnSummary(payload.fieldId, payload.op)
}

async function updateView(): Promise<void> {
  await recordsStore.updateActiveView()
}

async function revertView(): Promise<void> {
  await recordsStore.revertActiveView()
}

async function renameView(viewId: string, displayName: string): Promise<void> {
  await recordsStore.renameView(viewId, displayName)
}

async function setDefaultView(viewId: string, isDefault: boolean): Promise<void> {
  await recordsStore.setDefaultView(viewId, isDefault)
}

</script>

<template>
  <section class="records-workspace">
    <WorkspaceHeader
      :base-name="workspace.activeBase?.displayName ?? '未选择 Base'"
      :table-name="activeTable?.displayName ?? '未选择数据表'"
      :record-count="recordCount"
      :loading="recordsStore.loading"
      :views="recordsStore.views"
      :active-view-id="recordsStore.activeViewId"
      :active-view-dirty="recordsStore.isActiveViewDirty"
      :saving-view="recordsStore.savingView"
      @add-record="openAddRecord"
      @add-field="openAddField"
      @rename="openRenameTable"
      @select-view="(viewId) => recordsStore.applyView(viewId)"
      @save-view="saveView"
      @delete-view="deleteView"
      @update-view="updateView"
      @revert-view="revertView"
      @rename-view="renameView"
      @set-default-view="setDefaultView"
      @open-transfer="openTransfer"
    />

    <SelectionBar
      v-if="selectedCount > 0"
      :count="selectedCount"
      :deleting="recordsStore.saving"
      :busy="recordsStore.saving"
      :duplicate-disabled-reason="duplicateDisabledReason"
      @clear="recordsStore.clearSelection"
      @delete="deleteSelected"
      @batch-edit="openBatchEdit"
      @duplicate="duplicateSelected"
      @export-selected="openExportSelected"
    />
    <WorkspaceToolbar
      v-else
      :fields="tableFields"
      :search-keyword="recordsStore.searchKeyword"
      :filter="recordsStore.filter"
      :sorts="recordsStore.sorts"
      :groups="recordsStore.groups"
      :hidden-field-ids="recordsStore.hiddenFieldIds"
      :loading="recordsStore.loading"
      :view-type="recordsStore.viewType"
      :kanban-config="recordsStore.kanbanConfig"
      :calendar-config="recordsStore.calendarConfig"
      :gallery-config="recordsStore.galleryConfig"
      @update:search-keyword="(value) => { recordsStore.setSearchKeyword(value); void recordsStore.loadRecords() }"
      @update:filter="(value) => { recordsStore.setFilter(value); void recordsStore.loadRecords() }"
      @update:sorts="(value) => { recordsStore.setSorts(value); void recordsStore.loadRecords() }"
      @update:groups="(value) => { recordsStore.setGroups(value); void recordsStore.loadRecords() }"
      @update:view-type="(value) => { void recordsStore.setViewType(value) }"
      @set-kanban-group-field="(fieldId) => { void recordsStore.setKanbanGroupField(fieldId) }"
      @toggle-kanban-card-field="recordsStore.toggleKanbanCardField"
      @set-kanban-hide-empty-columns="recordsStore.setKanbanHideEmptyColumns"
      @set-calendar-date-field="(fieldId) => { void recordsStore.setCalendarDateField(fieldId) }"
      @set-calendar-color-field="recordsStore.setCalendarColorField"
      @set-calendar-week-starts-on="recordsStore.setCalendarWeekStartsOn"
      @set-gallery-cover-field="recordsStore.setGalleryCoverField"
      @set-gallery-cover-fit="recordsStore.setGalleryCoverFit"
      @set-gallery-card-size="recordsStore.setGalleryCardSize"
      @set-gallery-card-fields="recordsStore.setGalleryCardFields"
      @toggle-field="recordsStore.toggleFieldHidden"
      @show-all-fields="recordsStore.showAllFields"
      @reorder-field="reorderField"
      @refresh="recordsStore.loadForActiveTable"
    />

    <div v-if="recordsStore.viewNotice" class="workspace-notice" role="status">
      <span>{{ recordsStore.viewNotice }}</span>
      <a-button size="mini" type="text" @click="recordsStore.dismissViewNotice">关闭</a-button>
    </div>

    <KanbanBoard
      v-if="recordsStore.viewType === 'kanban'"
      :fields="tableFields"
      :records="recordsStore.records"
      :group-buckets="recordsStore.groupBuckets"
      :total-count="recordsStore.totalCount"
      :offset="recordsStore.offset"
      :limit="recordsStore.limit"
      :group-field-id="recordsStore.kanbanConfig?.groupFieldId ?? null"
      :card-field-ids="recordsStore.kanbanConfig?.cardFieldIds ?? []"
      :hide-empty-columns="recordsStore.kanbanConfig?.hideEmptyColumns === true"
      :context-key="kanbanContextKey"
      :saving="recordsStore.saving"
      :loading="recordsStore.loading"
      @move-card="moveKanbanCard"
      @quick-create-card="quickCreateKanbanCard"
      @add-record-in-column="addRecordInKanbanColumn"
      @open-record="openRecord"
      @open-linked-record="openLinkedRecord"
      @duplicate-record="duplicateKanbanRecord"
      @delete-record="deleteKanbanRecord"
      @add-select-field="addSelectFieldFromKanban"
    />

    <CalendarView
      v-else-if="recordsStore.viewType === 'calendar'"
      :fields="tableFields"
      :records="recordsStore.records"
      :total-count="recordsStore.totalCount"
      :date-field-id="recordsStore.calendarConfig?.dateFieldId ?? null"
      :color-field-id="recordsStore.calendarConfig?.colorFieldId ?? null"
      :week-starts-on="recordsStore.calendarConfig?.weekStartsOn ?? 1"
      :year="recordsStore.calendarYear"
      :month="recordsStore.calendarMonth"
      :context-key="calendarContextKey"
      :saving="recordsStore.saving"
      :loading="recordsStore.loading"
      :calendar-window-truncated="recordsStore.calendarWindowTruncated"
      :calendar-window-blocked-reason="recordsStore.calendarWindowBlockedReason"
      @move-event="moveCalendarEvent"
      @add-record-on-date="addRecordOnDate"
      @open-record="openRecord"
      @add-date-field="addDateFieldFromCalendar"
      @prev-month="recordsStore.shiftCalendarMonth(-1)"
      @next-month="recordsStore.shiftCalendarMonth(1)"
      @today="recordsStore.goToCalendarToday"
      @switch-to-grid="switchCalendarToGrid"
    />

    <GalleryView
      v-else-if="recordsStore.viewType === 'gallery'"
      :fields="tableFields"
      :records="recordsStore.records"
      :total-count="recordsStore.totalCount"
      :gallery-config="recordsStore.galleryConfig"
      :context-key="galleryContextKey"
      :saving="recordsStore.saving"
      :loading="recordsStore.loading"
      :has-active-filter="hasActiveGalleryFilter"
      :selected-record-id="inspector.selectedRecordId"
      @open-record="openRecord"
      @open-linked-record="openLinkedRecord"
      @duplicate-record="duplicateSingleRecord"
      @delete-record="deleteSingleRecord"
      @create-record="openAddRecord"
    />

    <DataGrid
      v-else
      :fields="tableFields"
      :records="recordsStore.records"
      :hidden-field-ids="recordsStore.hiddenFieldIds"
      :column-widths="recordsStore.columnWidths"
      :groups="recordsStore.groups"
      :group-buckets="recordsStore.groupBuckets"
      :all-selected="recordsStore.allOnPageSelected"
      :selected-record-ids="recordsStore.selectedRecordIds"
      :offset="recordsStore.offset"
      :loading="recordsStore.loading"
      :column-summaries="recordsStore.columnSummaries"
      :summary-results="recordsStore.summaryResults"
      :frozen-columns="recordsStore.frozenColumns"
      @toggle-select="recordsStore.toggleRecordSelection"
      @range-select="selectRecordRange"
      @toggle-all="recordsStore.toggleSelectAll"
      @update-cell="updateCell"
      @open-record="openRecord"
      @select-record="(record) => inspector.syncRecord(record.id)"
      @open-linked-record="openLinkedRecord"
      @add-record="openAddRecord"
      @edit-field="openEditField"
      @delete-field="askDeleteField"
      @sort-field="(fieldId) => { recordsStore.toggleSort(fieldId); void recordsStore.loadRecords() }"
      @hide-field="recordsStore.toggleFieldHidden"
      @resize-column="resizeColumn"
      @reorder-field="reorderField"
      @update-column-summary="updateColumnSummary"
      @undo="undoLastEdit"
      @toggle-freeze-first-column="recordsStore.toggleFreezeFirstColumn"
      @quick-add-record="quickAddRecord"
      @grid-error="reportGridError"
      @grid-notice="showTransientNotice"
    />

    <BatchEditModal
      v-model:visible="batchEditVisible"
      :fields="tableFields"
      :selected-count="selectedCount"
      :saving="recordsStore.saving"
      :error="batchEditError"
      @submit="submitBatchEdit"
    />

    <TableTransferDrawer
      v-model:visible="transferVisible"
      :initial-tab="transferInitialTab"
      :initial-export-scope="transferInitialScope"
    />

    <StatusBar
      :total-count="recordsStore.totalCount"
      :offset="recordsStore.offset"
      :limit="recordsStore.limit"
      :loading="recordsStore.loading"
      :has-more="recordsStore.hasMore"
      :last-saved-at="recordsStore.lastSavedAt"
      :last-synced-at="recordsStore.lastSyncedAt"
      :last-synced-origin="recordsStore.lastSyncedOrigin"
      :calendar-mode="recordsStore.viewType === 'calendar'"
      @previous="recordsStore.previousPage"
      @next="recordsStore.nextPage"
      @update:limit="setLimit"
    />

    <a-modal v-model:visible="renameVisible" title="重命名数据表" :width="420" @ok="submitRenameTable">
      <a-input v-model="renameDraft" aria-label="数据表名称" />
    </a-modal>

    <a-modal
      v-model:visible="deleteFieldVisible"
      title="删除字段"
      :width="420"
      ok-text="删除字段"
      :ok-button-props="{ status: 'danger' }"
      @ok="deleteField"
    >
      将删除「{{ deletingField?.displayName }}」列及全部记录中的该字段数据，操作不可恢复。
    </a-modal>

    <div class="workspace-toast-stack">
      <Transition name="jt-toast">
        <div
          v-if="recordsStore.error"
          class="workspace-error"
          role="alert"
          aria-live="assertive"
          @mouseenter="pauseErrorNoticeTimer"
          @mouseleave="resumeErrorNoticeTimer"
          @focusin="onErrorNoticeFocusIn"
          @focusout="onErrorNoticeFocusOut"
        >
          <span class="workspace-error-dot" aria-hidden="true" />
          <span class="workspace-error-text" :title="recordsStore.error">
            {{ recordsStore.error }}
          </span>
          <button
            type="button"
            class="workspace-error-close"
            aria-label="关闭错误提示"
            @click="dismissWorkspaceError"
          >
            ×
          </button>
        </div>
      </Transition>
      <Transition name="jt-toast">
        <div
          v-if="transientNotice"
          class="workspace-transient-notice"
          role="status"
          aria-live="polite"
        >
          <span class="workspace-transient-dot" aria-hidden="true" />
          <span>{{ transientNotice }}</span>
        </div>
      </Transition>
    </div>
  </section>
</template>

<style scoped>
.records-workspace {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  background: var(--jt-surface);
}

.workspace-toast-stack {
  position: absolute;
  left: 50%;
  bottom: 44px;
  z-index: var(--jt-sticky-overlay);
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  max-width: min(520px, calc(100% - 32px));
  pointer-events: none;
}

.workspace-error {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 6px 8px 6px 12px;
  border: 1px solid var(--jt-danger-border);
  border-radius: var(--jt-radius-round);
  background: color-mix(in srgb, var(--destructive) 6%, var(--floating-surface));
  backdrop-filter: blur(10px);
  box-shadow: var(--jt-shadow-medium);
  color: color-mix(in srgb, var(--jt-danger) 78%, var(--foreground));
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
}

.workspace-error-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--destructive);
}

.workspace-error-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-error-close {
  display: inline-flex;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--jt-radius-round);
  background: transparent;
  color: color-mix(in srgb, var(--jt-danger) 78%, var(--foreground));
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.workspace-error-close:hover {
  background: color-mix(in srgb, var(--destructive) 12%, transparent);
}

.workspace-error-close:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.workspace-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jt-space-2);
  padding: 6px var(--jt-space-3);
  border-bottom: 1px solid var(--jt-warning-border);
  background: var(--jt-warning-bg);
  color: var(--jt-warning);
  font-size: 11px;
}

.workspace-transient-notice {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 6px 12px;
  border: 1px solid var(--floating-border);
  border-radius: var(--jt-radius-round);
  background: var(--floating-surface);
  backdrop-filter: blur(10px);
  box-shadow: var(--jt-shadow-medium);
  color: var(--foreground);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}

.workspace-transient-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--status-success);
}

.jt-toast-enter-active,
.jt-toast-leave-active {
  transition:
    opacity 140ms ease,
    transform 140ms ease;
}

.jt-toast-enter-from,
.jt-toast-leave-to {
  opacity: 0;
  transform: translateY(6px);
}
</style>
