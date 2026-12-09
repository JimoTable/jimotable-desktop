<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import type { CatalogField } from '@shared/catalog/catalog-types'
import FieldDrawer from './FieldDrawer.vue'
import RecordDrawer from './RecordDrawer.vue'
import { useInspectorStore, type InspectorTab } from '../stores/inspector-store'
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

const recordOpen = computed(
  // Keep the drawer mounted when the selected row disappears externally so it can keep the
  // dirty draft and show the deleted-record notice instead of silently unmounting.
  () => inspector.creatingRecord || inspector.selectedRecordId !== null
)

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
      inspector.openRecord(created.id)
    }
    return
  }
  if (selectedRecord.value) {
    await recordsStore.updateRecordFields(selectedRecord.value.id, fields, options)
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
        <div v-if="recordOpen" class="record-context">
          <span>{{ inspector.creatingRecord ? '新建记录' : `记录 · v${selectedRecord?.version ?? 1}` }}</span>
        </div>
        <RecordDrawer
          v-if="recordOpen"
          embedded
          :visible="true"
          :record="selectedRecord"
          :fields="workspace.fields"
          :saving="recordsStore.saving"
          :creating="inspector.creatingRecord"
          :error="recordsStore.error"
          :base-id="workspace.activeBaseId ?? ''"
          :tables="workspace.tables"
          :fields-by-table-id="workspace.fieldsByTableId"
          @save="saveRecord"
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
  margin-bottom: 6px;
  color: var(--muted-foreground);
  font-size: 11px;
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
</style>
