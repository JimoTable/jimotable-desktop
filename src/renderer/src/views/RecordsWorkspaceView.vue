<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { CatalogField, ColumnSummaryOp } from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'
import DataGrid from '../components/DataGrid.vue'
import SelectionBar from '../components/SelectionBar.vue'
import StatusBar from '../components/StatusBar.vue'
import TableTransferDrawer from '../components/TableTransferDrawer.vue'
import WorkspaceHeader from '../components/WorkspaceHeader.vue'
import WorkspaceToolbar from '../components/WorkspaceToolbar.vue'
import { useInspectorStore } from '../stores/inspector-store'
import { useRecordsStore } from '../stores/records-store'
import { useWorkspaceStore } from '../stores/workspace-store'

const workspace = useWorkspaceStore()
const recordsStore = useRecordsStore()
const inspector = useInspectorStore()
const renameVisible = ref(false)
const renameDraft = ref('')
const deleteFieldVisible = ref(false)
const deletingField = ref<CatalogField | null>(null)
const transferVisible = ref(false)

const activeTable = computed(() => workspace.activeTable)
const tableFields = computed(() => recordsStore.orderedFields)
const recordCount = computed(() => recordsStore.totalCount)
const selectedCount = computed(() => recordsStore.selectedRecordIds.length)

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

function openTransfer(): void {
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
}): Promise<void> {
  await recordsStore.updateRecordCell(payload.recordId, payload.fieldId, payload.value)
}

async function deleteSelected(): Promise<void> {
  await recordsStore.deleteSelectedRecords()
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
      @clear="recordsStore.clearSelection"
      @delete="deleteSelected"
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
      @update:search-keyword="(value) => { recordsStore.setSearchKeyword(value); void recordsStore.loadRecords() }"
      @update:filter="(value) => { recordsStore.setFilter(value); void recordsStore.loadRecords() }"
      @update:sorts="(value) => { recordsStore.setSorts(value); void recordsStore.loadRecords() }"
      @update:groups="(value) => { recordsStore.setGroups(value); void recordsStore.loadRecords() }"
      @toggle-field="recordsStore.toggleFieldHidden"
      @show-all-fields="recordsStore.showAllFields"
      @reorder-field="reorderField"
      @refresh="recordsStore.loadForActiveTable"
    />

    <div v-if="recordsStore.error" class="workspace-error" role="alert">
      <span>{{ recordsStore.error }}</span>
      <a-button size="mini" type="text" @click="recordsStore.clearError">关闭</a-button>
    </div>
    <div v-if="recordsStore.viewNotice" class="workspace-notice" role="status">
      <span>{{ recordsStore.viewNotice }}</span>
      <a-button size="mini" type="text" @click="recordsStore.dismissViewNotice">关闭</a-button>
    </div>

    <DataGrid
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
      @toggle-select="recordsStore.toggleRecordSelection"
      @toggle-all="recordsStore.toggleSelectAll"
      @update-cell="updateCell"
      @open-record="openRecord"
      @select-record="(record) => inspector.syncRecord(record.id)"
      @add-record="openAddRecord"
      @edit-field="openEditField"
      @delete-field="askDeleteField"
      @sort-field="(fieldId) => { recordsStore.toggleSort(fieldId); void recordsStore.loadRecords() }"
      @hide-field="recordsStore.toggleFieldHidden"
      @resize-column="resizeColumn"
      @reorder-field="reorderField"
      @update-column-summary="updateColumnSummary"
    />

    <TableTransferDrawer v-model:visible="transferVisible" />

    <StatusBar
      :total-count="recordsStore.totalCount"
      :offset="recordsStore.offset"
      :limit="recordsStore.limit"
      :loading="recordsStore.loading"
      :has-more="recordsStore.hasMore"
      :last-saved-at="recordsStore.lastSavedAt"
      :last-synced-at="recordsStore.lastSyncedAt"
      :last-synced-origin="recordsStore.lastSyncedOrigin"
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
  </section>
</template>

<style scoped>
.records-workspace {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  background: var(--jt-surface);
}

.workspace-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jt-space-2);
  padding: 6px var(--jt-space-3);
  border-bottom: 1px solid var(--jt-danger-border, var(--jt-border));
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
  font-size: 11px;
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
</style>
