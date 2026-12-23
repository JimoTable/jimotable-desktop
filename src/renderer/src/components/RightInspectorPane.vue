<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import type { CatalogField } from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'
import { runtimeApi } from '../api/runtime-transport'
import { readableJimoErrorMessage } from '../api/jimo-error-message'
import { displayFieldValue } from '../query/field-query-value'
import FieldDrawer from './FieldDrawer.vue'
import RecordDrawer from './RecordDrawer.vue'
import {
  useInspectorStore,
  type InspectorTab,
  type RecordNavigationEntry
} from '../stores/inspector-store'
import { useRecordsStore } from '../stores/records-store'
import { useWorkspaceStore } from '../stores/workspace-store'

const props = withDefaults(defineProps<{ width?: number }>(), { width: 340 })
const emit = defineEmits<{
  'update:width': [width: number]
  'reset-width': []
}>()

const workspace = useWorkspaceStore()
const recordsStore = useRecordsStore()
const inspector = useInspectorStore()
const SAVED_FEEDBACK_DURATION_MS = 1800
const savedFeedback = ref<{ token: number; label: string } | null>(null)
let savedFeedbackToken = 0
let savedFeedbackTimer: ReturnType<typeof setTimeout> | null = null
let savedFeedbackContext: {
  baseId: string | null
  tableId: string | null
  recordId: string | null
} | null = null

function clearSavedFeedbackTimer(): void {
  if (savedFeedbackTimer !== null) {
    clearTimeout(savedFeedbackTimer)
    savedFeedbackTimer = null
  }
}

function clearSavedFeedback(): void {
  clearSavedFeedbackTimer()
  savedFeedbackContext = null
  savedFeedback.value = null
}

function showSavedFeedback(
  label: string,
  context: {
    baseId: string | null
    tableId: string | null
    recordId: string | null
  }
): void {
  clearSavedFeedbackTimer()
  savedFeedbackToken += 1
  savedFeedbackContext = context
  savedFeedback.value = { token: savedFeedbackToken, label }
  savedFeedbackTimer = setTimeout(() => {
    savedFeedbackTimer = null
    savedFeedbackContext = null
    savedFeedback.value = null
  }, SAVED_FEEDBACK_DURATION_MS)
}

watch(
  () => inspector.recordDirty,
  (dirty) => {
    if (dirty) {
      clearSavedFeedback()
    }
  }
)

watch(
  () => [workspace.activeBaseId, workspace.activeTableId, inspector.selectedRecordId] as const,
  ([baseId, tableId, recordId]) => {
    if (!savedFeedback.value) {
      return
    }
    const context = savedFeedbackContext
    if (
      !context ||
      context.baseId !== baseId ||
      context.tableId !== tableId ||
      context.recordId !== recordId
    ) {
      clearSavedFeedback()
    }
  }
)

const effectiveWidth = computed(() => Math.min(560, Math.max(280, props.width)))
const dragging = ref(false)
let dragStartX = 0
let dragStartWidth = 0
let previousUserSelect = ''
let previousCursor = ''
let dragListenersAttached = false

function onResizePointerDown(event: PointerEvent): void {
  if (event.button !== 0) {
    return
  }
  event.preventDefault()
  onResizePointerUp()
  dragging.value = true
  dragStartX = event.clientX
  dragStartWidth = effectiveWidth.value
  previousUserSelect = document.body.style.userSelect
  previousCursor = document.body.style.cursor
  document.body.style.userSelect = 'none'
  document.body.style.cursor = 'col-resize'
  dragListenersAttached = true
  window.addEventListener('pointermove', onResizePointerMove)
  window.addEventListener('pointerup', onResizePointerUp)
  window.addEventListener('pointercancel', onResizePointerUp)
  window.addEventListener('blur', onResizePointerUp)
}

function onResizePointerMove(event: PointerEvent): void {
  if (!dragging.value) {
    return
  }
  const width = Math.min(560, Math.max(280, dragStartWidth - (event.clientX - dragStartX)))
  emit('update:width', Math.round(width))
}

function cleanupDragListeners(): void {
  if (dragListenersAttached) {
    window.removeEventListener('pointermove', onResizePointerMove)
    window.removeEventListener('pointerup', onResizePointerUp)
    window.removeEventListener('pointercancel', onResizePointerUp)
    window.removeEventListener('blur', onResizePointerUp)
    dragListenersAttached = false
  }
}

function onResizePointerUp(): void {
  if (!dragging.value && !dragListenersAttached) {
    return
  }
  dragging.value = false
  cleanupDragListeners()
  document.body.style.userSelect = previousUserSelect
  document.body.style.cursor = previousCursor
  previousUserSelect = ''
  previousCursor = ''
}

function onResizeKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    const delta = event.key === 'ArrowLeft' ? 16 : -16
    emit('update:width', Math.min(560, Math.max(280, effectiveWidth.value + delta)))
  }
}

onUnmounted(() => {
  onResizePointerUp()
  clearSavedFeedback()
})

const fieldFormVisible = ref(false)
const editingField = ref<CatalogField | null>(null)

const tabs: ReadonlyArray<{ value: InspectorTab; label: string }> = [
  { value: 'record', label: '记录' },
  { value: 'schema', label: '字段' }
]

const selectedRecord = computed(
  () => recordsStore.records.find((record) => record.id === inspector.selectedRecordId) ?? null
)

const fallbackRecord = ref<DataRecord | null>(null)
const fallbackMissing = ref(false)
const fallbackError = ref<string | null>(null)
const fallbackLoading = ref(false)
let fallbackRequestSeq = 0
let lastFallbackContextKey = ''

const displayedRecord = computed<DataRecord | null>(
  () => selectedRecord.value ?? fallbackRecord.value
)

const recordOpen = computed(
  // Keep the drawer mounted when the selected row disappears externally so it can keep the
  // dirty draft and show the deleted-record notice instead of silently unmounting.
  () => inspector.creatingRecord || inspector.selectedRecordId !== null
)

const navigationTop = computed<RecordNavigationEntry | null>(
  () => inspector.navigationStack[inspector.navigationStack.length - 1] ?? null
)

const hideRecordForm = computed(
  () =>
    !inspector.creatingRecord &&
    (fallbackMissing.value || fallbackError.value !== null) &&
    !inspector.recordDirty
)

function clearFallback(): void {
  fallbackRequestSeq += 1
  fallbackRecord.value = null
  fallbackMissing.value = false
  fallbackError.value = null
  fallbackLoading.value = false
}

async function fetchFallbackRecord(options: { silent?: boolean } = {}): Promise<void> {
  const baseId = workspace.activeBaseId
  const tableId = workspace.activeTableId
  const recordId = inspector.selectedRecordId
  const creating = inspector.creatingRecord
  if (!baseId || !tableId || !recordId || creating) {
    return
  }
  const requestSeq = (fallbackRequestSeq += 1)
  if (options.silent !== true) {
    fallbackLoading.value = true
    fallbackError.value = null
  }
  try {
    const record = await runtimeApi.getRecord(baseId, tableId, recordId)
    if (
      requestSeq !== fallbackRequestSeq ||
      workspace.activeBaseId !== baseId ||
      workspace.activeTableId !== tableId ||
      inspector.selectedRecordId !== recordId ||
      inspector.creatingRecord
    ) {
      return
    }
    fallbackMissing.value = false
    fallbackError.value = null
    if (options.silent === true) {
      const current = fallbackRecord.value
      if (
        !current ||
        current.id !== record.id ||
        current.version !== record.version ||
        current.updatedAt !== record.updatedAt
      ) {
        fallbackRecord.value = record
      }
    } else {
      fallbackRecord.value = record
    }
  } catch (cause) {
    if (
      requestSeq !== fallbackRequestSeq ||
      workspace.activeBaseId !== baseId ||
      workspace.activeTableId !== tableId ||
      inspector.selectedRecordId !== recordId ||
      inspector.creatingRecord
    ) {
      return
    }
    if (cause instanceof JimoError && cause.code === 'NOT_FOUND') {
      fallbackRecord.value = null
      fallbackMissing.value = true
      fallbackError.value = null
    } else if (options.silent !== true) {
      fallbackError.value = readableJimoErrorMessage(cause)
    }
  } finally {
    if (requestSeq === fallbackRequestSeq) {
      fallbackLoading.value = false
    }
  }
}

watch(
  () =>
    [
      workspace.activeBaseId,
      workspace.activeTableId,
      inspector.selectedRecordId,
      inspector.creatingRecord,
      selectedRecord.value
    ] as const,
  ([baseId, tableId, recordId, creating, pageRecord]) => {
    const contextKey = `${baseId ?? ''}|${tableId ?? ''}|${recordId ?? ''}|${String(creating)}`
    const contextChanged = contextKey !== lastFallbackContextKey
    lastFallbackContextKey = contextKey
    if (contextChanged) {
      clearFallback()
    }
    if (!baseId || !tableId || !recordId || creating) {
      return
    }
    if (pageRecord) {
      if (
        fallbackRecord.value !== null ||
        fallbackMissing.value ||
        fallbackError.value !== null ||
        fallbackLoading.value
      ) {
        clearFallback()
      }
      return
    }
    if (
      contextChanged ||
      (!fallbackRecord.value && !fallbackLoading.value && !fallbackMissing.value && !fallbackError.value)
    ) {
      void fetchFallbackRecord()
    }
  },
  { immediate: true }
)

watch(
  () => recordsStore.lastSyncedAt,
  (next, previous) => {
    if (next === previous) {
      return
    }
    if (
      workspace.activeBaseId &&
      workspace.activeTableId &&
      inspector.selectedRecordId &&
      !inspector.creatingRecord &&
      !selectedRecord.value
    ) {
      void fetchFallbackRecord({ silent: true })
    }
  }
)

function currentRecordLabel(): string {
  const record = displayedRecord.value
  if (!record) {
    return inspector.selectedRecordId ?? ''
  }
  const labelField =
    workspace.fields.find(
      (field) =>
        field.fieldType !== 'relation' &&
        field.fieldType !== 'attachment' &&
        field.fieldType !== 'json'
    ) ?? workspace.fields[0]
  if (!labelField) {
    return record.id
  }
  const label = displayFieldValue(labelField, record.fields[labelField.fieldId]).trim()
  return label.length > 0 ? label : record.id
}

function onNavigateRelation(payload: { targetTableId: string; targetRecordId: string }): void {
  const origin: RecordNavigationEntry = {
    baseId: workspace.activeBaseId ?? '',
    tableId: workspace.activeTableId ?? '',
    tableName: workspace.activeTable?.displayName ?? workspace.activeTableId ?? '',
    recordId: displayedRecord.value?.id ?? inspector.selectedRecordId ?? '',
    recordLabel: currentRecordLabel()
  }
  inspector.navigateToLinkedRecord(payload.targetTableId, payload.targetRecordId, origin)
}

function handleNavigateBack(): void {
  inspector.navigateBack()
}

function retryFallback(): void {
  fallbackError.value = null
  fallbackMissing.value = false
  void fetchFallbackRecord()
}

watch(
  () => workspace.activeTableId,
  () => {
    fieldFormVisible.value = false
    editingField.value = null
  }
)

watch(
  () => inspector.fieldFormRequest,
  (request) => {
    if (!request) {
      return
    }
    editingField.value = request.fieldId
      ? (workspace.fields.find((field) => field.fieldId === request.fieldId) ?? null)
      : null
    fieldFormVisible.value = true
    inspector.clearFieldFormRequest()
  },
  { immediate: true }
)

function openCreateField(): void {
  editingField.value = null
  fieldFormVisible.value = true
}

function openEditField(field: CatalogField): void {
  editingField.value = field
  fieldFormVisible.value = true
}

async function saveRecord(
  fields: Record<string, unknown>,
  options?: { expectedVersion?: number }
): Promise<void> {
  clearSavedFeedback()
  if (inspector.creatingRecord) {
    const context = {
      baseId: workspace.activeBaseId,
      tableId: workspace.activeTableId,
      generation: inspector.contextGeneration
    }
    const created = await recordsStore.createRecord(fields)
    if (
      created &&
      workspace.activeBaseId === context.baseId &&
      workspace.activeTableId === context.tableId &&
      inspector.contextGeneration === context.generation
    ) {
      showSavedFeedback('✓ 已创建', {
        baseId: context.baseId,
        tableId: context.tableId,
        recordId: created.id
      })
      recordsStore.showNotice('记录已创建')
      inspector.openRecord(created.id)
    } else {
      clearSavedFeedback()
    }
    return
  }
  const record = displayedRecord.value
  if (!record) {
    return
  }
  const usingFallback = selectedRecord.value === null
  const saveBaseId = workspace.activeBaseId
  const saveTableId = workspace.activeTableId
  const saveGeneration = inspector.contextGeneration
  const saveRecordId = record.id
  const ok = await recordsStore.updateRecordFields(record.id, fields, {
    ...options,
    ...(usingFallback
      ? {
          fallbackRecord: record,
          onCommitted: (updated: DataRecord) => {
            // A save for record A may resolve after the inspector moved to record B (same
            // table) or after another context switch; never let it replace the current row.
            if (
              workspace.activeBaseId !== saveBaseId ||
              workspace.activeTableId !== saveTableId ||
              inspector.selectedRecordId !== saveRecordId ||
              inspector.creatingRecord ||
              inspector.contextGeneration !== saveGeneration
            ) {
              return
            }
            const currentFallback = fallbackRecord.value
            if (
              currentFallback &&
              currentFallback.id === updated.id &&
              currentFallback.version > updated.version
            ) {
              // A live-sync fallback fetch already loaded a newer external snapshot; keep it
              // instead of letting this delayed commit response roll the record backwards.
              return
            }
            // Invalidate a fallback fetch started before this save so its older snapshot
            // cannot overwrite the committed record.
            fallbackRequestSeq += 1
            fallbackRecord.value = updated
            fallbackMissing.value = false
            fallbackError.value = null
            fallbackLoading.value = false
          }
        }
      : {})
  })
  if (
    ok === true &&
    workspace.activeBaseId === saveBaseId &&
    workspace.activeTableId === saveTableId &&
    inspector.selectedRecordId === saveRecordId &&
    !inspector.creatingRecord &&
    inspector.contextGeneration === saveGeneration
  ) {
    showSavedFeedback('✓ 已保存', {
      baseId: saveBaseId,
      tableId: saveTableId,
      recordId: saveRecordId
    })
    recordsStore.showNotice('记录已保存')
  } else {
    clearSavedFeedback()
  }
}

async function deleteField(field: CatalogField): Promise<void> {
  await workspace.deleteField(field.tableId, field.fieldId)
  await recordsStore.loadForActiveTable()
}

function onFieldSaved(): void {
  fieldFormVisible.value = false
  editingField.value = null
  void recordsStore.loadForActiveTable()
}

function closeFieldForm(): void {
  fieldFormVisible.value = false
  editingField.value = null
}

</script>

<template>
  <aside
    class="right-inspector"
    :style="{ width: `${effectiveWidth}px`, minWidth: `${effectiveWidth}px` }"
    aria-label="检查器面板"
  >
    <div
      class="inspector-resizer"
      :class="{ dragging }"
      role="separator"
      aria-orientation="vertical"
      aria-label="调整右侧检查器宽度"
      :aria-valuemin="280"
      :aria-valuemax="560"
      :aria-valuenow="effectiveWidth"
      tabindex="0"
      @pointerdown="onResizePointerDown"
      @dblclick="emit('reset-width')"
      @keydown="onResizeKeydown"
    />
    <header class="inspector-tabs" role="tablist" aria-label="检查器分段">
      <button
        v-for="tab in tabs"
        :key="tab.value"
        type="button"
        class="inspector-tab"
        :class="{ active: inspector.activeTab === tab.value }"
        role="tab"
        :aria-selected="inspector.activeTab === tab.value"
        @click="inspector.setTab(tab.value)"
      >
        {{ tab.label }}
      </button>
      <span class="tabs-spacer" />
      <button
        type="button"
        class="collapse-inspector"
        aria-label="收起检查器面板"
        title="收起检查器（Ctrl+\\）"
        @click="inspector.hide()"
      >
        »
      </button>
    </header>

    <div class="inspector-content scrollbar-sleek">
      <template v-if="inspector.activeTab === 'record'">
        <div v-if="inspector.navigationStack.length > 0 && navigationTop" class="record-breadcrumb">
          <button
            type="button"
            class="record-back-button"
            :aria-label="`返回 ${navigationTop.tableName}`"
            @click="handleNavigateBack"
          >
            ← 返回 {{ navigationTop.tableName }} · {{ navigationTop.recordLabel }}
          </button>
          <span
            v-if="inspector.navigationStack.length > 1"
            class="record-breadcrumb-depth"
          >
            深度 {{ inspector.navigationStack.length }}
          </span>
        </div>
        <div v-if="recordOpen" class="record-context">
          <span>
            {{
              inspector.creatingRecord
                ? '新建记录'
                : `记录 · v${displayedRecord?.version ?? 1}`
            }}
          </span>
          <span
            v-if="!inspector.creatingRecord && displayedRecord && inspector.recordDirty"
            class="record-dirty-pill"
            role="status"
          >
            <span class="record-dirty-dot" aria-hidden="true" />
            未保存
          </span>
          <span
            v-if="savedFeedback"
            :key="savedFeedback.token"
            class="record-saved-feedback"
            role="status"
            aria-live="polite"
          >
            {{ savedFeedback.label }}
          </span>
        </div>
        <div
          v-if="!inspector.creatingRecord && fallbackMissing"
          class="record-missing-notice"
          role="alert"
        >
          <span>该记录已删除或不存在，无法打开。</span>
          <button
            v-if="inspector.navigationStack.length > 0"
            type="button"
            class="record-notice-back"
            @click="handleNavigateBack"
          >
            ← 返回
          </button>
        </div>
        <div
          v-else-if="!inspector.creatingRecord && fallbackError"
          class="record-missing-notice"
          role="alert"
        >
          <span>加载记录失败：{{ fallbackError }}</span>
          <button type="button" class="record-notice-back" @click="retryFallback">重试</button>
        </div>
        <RecordDrawer
          v-if="recordOpen"
          v-show="!hideRecordForm"
          embedded
          :visible="true"
          :record="displayedRecord"
          :fields="workspace.fields"
          :saving="recordsStore.saving"
          :creating="inspector.creatingRecord"
          :initial-fields="inspector.initialFields"
          :shortcut-disabled="inspector.pendingNavigation !== null"
          :error="recordsStore.error"
          :base-id="workspace.activeBaseId ?? ''"
          :table-id="workspace.activeTableId ?? ''"
          :backlink-refresh-token="recordsStore.recordChangeGeneration"
          :tables="workspace.tables"
          :fields-by-table-id="workspace.fieldsByTableId"
          @save="saveRecord"
          @dirty-change="(dirty: boolean) => inspector.setRecordDirty(dirty)"
          @navigate-relation="onNavigateRelation"
          @update:visible="inspector.clearRecord()"
        />
        <div v-else class="inspector-empty">
          <p>从表格展开一行，或直接新建一条记录。</p>
          <button type="button" class="ghost-tool" @click="inspector.startCreateRecord()">
            + 新增记录
          </button>
        </div>
      </template>

      <template v-else-if="inspector.activeTab === 'schema'">
        <div v-if="!fieldFormVisible" class="schema-section">
          <div class="section-heading">
            <span class="section-title">字段</span>
            <button type="button" class="ghost-tool" @click="openCreateField">+ 新增字段</button>
          </div>
          <div class="field-list">
            <div v-for="field in workspace.fields" :key="field.fieldId" class="field-row">
              <div class="field-meta">
                <span class="field-name">{{ field.displayName }}</span>
                <span class="field-type">{{ field.fieldType }}</span>
              </div>
              <div class="field-actions">
                <span v-if="field.unique" class="unique-mark" title="唯一字段">◆</span>
                <button
                  type="button"
                  class="mini-action"
                  :aria-label="`编辑字段 ${field.displayName}`"
                  @click="openEditField(field)"
                >
                  编辑
                </button>
                <a-popconfirm
                  content="删除该字段及全部字段数据？"
                  ok-text="删除"
                  cancel-text="取消"
                  @ok="deleteField(field)"
                >
                  <button
                    type="button"
                    class="mini-action destructive"
                    :aria-label="`删除字段 ${field.displayName}`"
                  >
                    删除
                  </button>
                </a-popconfirm>
              </div>
            </div>
            <div v-if="workspace.fields.length === 0" class="inspector-empty">
              当前数据表还没有字段。
            </div>
          </div>
        </div>
        <div v-else class="form-heading">
          <span>{{ editingField ? '编辑字段' : '新增字段' }}</span>
          <button type="button" class="mini-action" @click="closeFieldForm">返回列表</button>
        </div>
        <FieldDrawer
          v-if="fieldFormVisible"
          embedded
          :visible="true"
          :field="editingField"
          :table-id="workspace.activeTableId ?? ''"
          :tables="workspace.tables"
          :fields-by-table-id="workspace.fieldsByTableId"
          @saved="onFieldSaved"
          @update:visible="closeFieldForm"
        />
      </template>
    </div>
    <div
      v-if="inspector.pendingNavigation"
      class="navigation-confirm-backdrop"
      @click.self="inspector.cancelPendingNavigation()"
    >
      <div
        class="navigation-confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="放弃未保存修改"
      >
        <p class="navigation-confirm-message">
          {{
            inspector.pendingNavigation.mode === 'create'
              ? '当前记录有未保存修改，确定放弃修改并新建记录吗？'
              : '当前记录有未保存修改，确定放弃修改并跳转至目标记录吗？'
          }}
        </p>
        <div class="navigation-confirm-actions">
          <button
            type="button"
            class="confirm-cancel"
            @click="inspector.cancelPendingNavigation()"
          >
            取消
          </button>
          <button
            type="button"
            class="confirm-discard"
            @click="inspector.confirmPendingNavigation()"
          >
            {{ inspector.pendingNavigation.mode === 'create' ? '放弃并新建' : '放弃并跳转' }}
          </button>
        </div>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.right-inspector {
  position: relative;
  box-sizing: border-box;
  display: flex;
  width: 340px;
  min-width: 340px;
  height: 100%;
  min-height: 0;
  flex-direction: column;
  border-left: 1px solid var(--border);
  background: var(--sidebar);
  color: var(--foreground);
}

.inspector-tabs {
  box-sizing: border-box;
  display: flex;
  height: 38px;
  min-height: 38px;
  align-items: center;
  gap: 2px;
  padding: 0 6px;
  border-bottom: 1px solid var(--border);
}

.inspector-tab {
  height: 26px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.inspector-tab:hover {
  background: var(--accent);
  color: var(--foreground);
}

.inspector-tab.active {
  border-color: var(--border);
  background: var(--accent);
  color: var(--foreground);
  font-weight: 550;
}

.inspector-tab:focus-visible,
.collapse-inspector:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.tabs-spacer {
  flex: 1;
}

.collapse-inspector {
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted-foreground);
  cursor: pointer;
}

.collapse-inspector:hover {
  background: var(--accent);
  color: var(--foreground);
}

.inspector-resizer {
  position: absolute;
  z-index: 4;
  top: 0;
  bottom: 0;
  left: -2px;
  width: 5px;
  cursor: col-resize;
  touch-action: none;
}

.inspector-resizer::after {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 2px;
  width: 1px;
  background: transparent;
  content: '';
}

.inspector-resizer:hover::after,
.inspector-resizer.dragging::after,
.inspector-resizer:focus-visible::after {
  background: var(--ring);
}

.inspector-resizer:focus-visible {
  outline: none;
}

.inspector-content {
  flex: 1;
  min-height: 0;
  padding: 14px 16px;
  overflow-y: auto;
}

.record-context {
  display: flex;
  height: 24px;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--muted-foreground);
  font-size: 11px;
}

.record-dirty-pill {
  display: inline-flex;
  height: 18px;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-round);
  background: color-mix(in srgb, var(--foreground) 4%, transparent);
  color: var(--jt-text-secondary);
  font-size: 10px;
  line-height: 18px;
  white-space: nowrap;
}

.record-dirty-dot {
  width: 5px;
  height: 5px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--muted-foreground);
}

.record-saved-feedback {
  display: inline-flex;
  height: 18px;
  align-items: center;
  padding: 0 7px;
  border-radius: var(--jt-radius-round);
  background: var(--jt-success-bg);
  color: var(--jt-success-strong);
  font-size: 10.5px;
  font-weight: 550;
  line-height: 18px;
  white-space: nowrap;
}

.form-heading {
  display: flex;
  height: 24px;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  color: var(--muted-foreground);
  font-size: 11px;
}

.inspector-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 18px 6px;
  color: var(--muted-foreground);
  font-size: 12px;
  line-height: 1.6;
}

.inspector-empty p {
  margin: 0;
}

.schema-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.section-heading {
  display: flex;
  height: 24px;
  align-items: center;
  justify-content: space-between;
}

.section-title {
  color: var(--muted-foreground);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.field-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.field-row {
  display: flex;
  min-height: 34px;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 6px;
  border-radius: 5px;
}

.field-row:hover {
  background: var(--accent);
}

.field-meta {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 1px;
}

.field-name {
  overflow: hidden;
  color: var(--foreground);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.field-type {
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 9px;
}

.field-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 2px;
  opacity: 0;
}

.field-row:hover .field-actions,
.field-row:focus-within .field-actions {
  opacity: 1;
}

.unique-mark {
  color: var(--muted-foreground);
  font-size: 8px;
}

.mini-action {
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 10px;
  cursor: pointer;
}

.mini-action:hover {
  background: var(--accent);
  color: var(--foreground);
}

.mini-action.destructive:hover {
  color: var(--destructive);
}

@media (max-width: 1080px) {
  .right-inspector {
    position: fixed;
    z-index: 60;
    top: var(--jt-titlebar-height, 38px);
    right: 0;
    bottom: auto;
    height: calc(100vh - var(--jt-titlebar-height, 38px));
    box-shadow: var(--jt-shadow-high);
  }
}

.record-breadcrumb {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: var(--jt-space-2);
}

.record-back-button,
.record-notice-back {
  min-height: 24px;
  padding: 2px 7px;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-sm);
  background: var(--jt-surface-subtle);
  color: var(--jt-text-secondary);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.record-back-button:hover,
.record-notice-back:hover {
  border-color: var(--ring);
  color: var(--foreground);
}

.record-back-button:focus-visible,
.record-notice-back:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.record-breadcrumb-depth {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--muted-foreground);
  font-size: 10px;
  line-height: 18px;
}

.record-missing-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: var(--jt-space-2);
  padding: 7px 9px;
  border: 1px solid var(--jt-danger-border);
  border-radius: var(--jt-radius-sm);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
  font-size: 11px;
  line-height: 1.5;
}

.navigation-confirm-backdrop {
  position: fixed;
  z-index: 2000;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--foreground) 30%, transparent);
}

.navigation-confirm-dialog {
  display: flex;
  width: min(360px, 90vw);
  flex-direction: column;
  gap: var(--jt-space-3);
  padding: var(--jt-space-4);
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-md);
  background: var(--background);
  color: var(--foreground);
  box-shadow: 0 12px 32px color-mix(in srgb, var(--foreground) 18%, transparent);
}

.navigation-confirm-message {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
}

.navigation-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.confirm-cancel,
.confirm-discard {
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-sm);
  background: var(--jt-surface-subtle);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.confirm-discard {
  border-color: var(--jt-danger-border);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
}

.confirm-cancel:focus-visible,
.confirm-discard:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}
</style>
