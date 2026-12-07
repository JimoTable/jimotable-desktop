<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  TabularFormat,
  TabularImportColumnMapping
} from '@shared/catalog/catalog-types'
import { readableJimoErrorMessage } from '../api/jimo-error-message'
import { runtimeApi } from '../api/runtime-transport'
import { base64ToBytes, bytesToBase64 } from '../transfer/base64-bytes'
import { useRecordsStore } from '../stores/records-store'
import { useWorkspaceStore } from '../stores/workspace-store'

const props = defineProps<{ visible: boolean }>()
const emit = defineEmits<{ 'update:visible': [visible: boolean] }>()

const workspace = useWorkspaceStore()
const recordsStore = useRecordsStore()

const drawerVisible = computed({
  get: () => props.visible,
  set: (value: boolean) => emit('update:visible', value)
})

const activeTab = ref<'export' | 'import'>('export')

const exportFormat = ref<TabularFormat>('xlsx')
const exportScope = ref<'filtered' | 'all'>('filtered')
const exportVisibleColumnsOnly = ref(true)
const exporting = ref(false)
const exportNotice = ref<string | null>(null)
const exportError = ref<string | null>(null)

const fileName = ref('')
const fileBase64 = ref('')
const fileFormat = ref<TabularFormat>('csv')
const headers = ref<string[]>([])
const sampleRows = ref<Record<string, string>[]>([])
const totalRows = ref(0)
const mappings = ref<TabularImportColumnMapping[]>([])
const upsertUniqueFieldId = ref('')
const previewing = ref(false)
const importing = ref(false)
const importNotice = ref<string | null>(null)
const importError = ref<string | null>(null)

const hasTable = computed(() => Boolean(workspace.activeBaseId && workspace.activeTableId))
const mappedCount = computed(
  () => mappings.value.filter((mapping) => mapping.targetFieldId || mapping.createField).length
)
const uniqueFieldOptions = computed(() => [
  { label: '不启用 Upsert', value: '' },
  ...workspace.fields
    .filter((field) => field.unique)
    .map((field) => ({ label: field.displayName, value: field.fieldId }))
])

const hasHiddenColumns = computed(() => recordsStore.hiddenFieldIds.length > 0)
const visibleColumnsEmpty = computed(
  () => exportVisibleColumnsOnly.value && hasHiddenColumns.value && recordsStore.visibleFields.length === 0
)
const canExportVisibleColumns = computed(
  () => hasHiddenColumns.value && recordsStore.visibleFields.length > 0
)

// Monotonic guards: stale previews/imports/exports never repopulate new-table state.
let importRequestSeq = 0
let exportRequestSeq = 0

function isActiveTable(baseId: string | null, tableId: string | null): boolean {
  return (
    baseId !== null &&
    tableId !== null &&
    workspace.activeBaseId === baseId &&
    workspace.activeTableId === tableId
  )
}

const exportQuery = computed(() => ({
  filter: recordsStore.filter,
  searchKeyword: recordsStore.searchKeyword.trim() || undefined,
  sorts: recordsStore.sorts
}))

watch(
  () => [workspace.activeBaseId, workspace.activeTableId] as const,
  () => {
    importRequestSeq += 1
    exportRequestSeq += 1
    previewing.value = false
    importing.value = false
    exporting.value = false
    fileName.value = ''
    fileBase64.value = ''
    headers.value = []
    sampleRows.value = []
    mappings.value = []
    totalRows.value = 0
    upsertUniqueFieldId.value = ''
    importNotice.value = null
    importError.value = null
    exportNotice.value = null
    exportError.value = null
  }
)

watch(drawerVisible, (visible) => {
  if (!visible) {
    return
  }
  exportNotice.value = null
  exportError.value = null
})

function detectFormat(file: File): TabularFormat {
  return file.name.toLowerCase().endsWith('.xlsx') ? 'xlsx' : 'csv'
}

function autoMap(): void {
  mappings.value = headers.value.map((header) => {
    const matched = workspace.fields.find(
      (field) => field.displayName.toLowerCase() === header.trim().toLowerCase()
    )
    return {
      sourceHeader: header,
      targetFieldId: matched?.fieldId ?? null
    }
  })
}

function mappingValue(mapping: TabularImportColumnMapping): string {
  return mapping.targetFieldId ?? (mapping.createField ? '__create__' : '')
}

function mappingOptions() {
  return [
    { label: '不导入', value: '' },
    ...workspace.fields.map((field) => ({
      label: `${field.displayName}（${field.fieldType}）`,
      value: field.fieldId
    })),
    { label: '创建文本字段', value: '__create__' }
  ]
}

function setMappingTarget(mapping: TabularImportColumnMapping, value: unknown): void {
  const selected = String(value ?? '')
  if (selected === '__create__') {
    mapping.targetFieldId = null
    mapping.createField = { displayName: mapping.sourceHeader, fieldType: 'short_text' }
  } else if (selected.length === 0) {
    mapping.targetFieldId = null
    delete mapping.createField
  } else {
    mapping.targetFieldId = selected
    delete mapping.createField
  }
}

function createFieldsForUnmatched(): void {
  for (const mapping of mappings.value) {
    if (!mapping.targetFieldId && !mapping.createField) {
      mapping.createField = { displayName: mapping.sourceHeader, fieldType: 'short_text' }
    }
  }
}

async function onFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null
  const file = input?.files?.[0]
  if (!file) {
    return
  }
  const requestId = (importRequestSeq += 1)
  const baseId = workspace.activeBaseId
  const tableId = workspace.activeTableId
  importError.value = null
  importNotice.value = null
  previewing.value = true
  try {
    if (input.files) {
      input.value = ''
    }
    const format = detectFormat(file)
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (requestId !== importRequestSeq || !isActiveTable(baseId, tableId)) {
      return
    }
    const base64 = bytesToBase64(bytes)
    const preview = await runtimeApi.previewTabularImport(format, base64)
    if (requestId !== importRequestSeq || !isActiveTable(baseId, tableId)) {
      return
    }
    fileFormat.value = format
    fileName.value = file.name
    fileBase64.value = base64
    headers.value = preview.headers
    sampleRows.value = preview.sampleRows
    totalRows.value = preview.totalRowsEstimate
    autoMap()
    importNotice.value = `已解析 ${preview.totalRowsEstimate} 行、${preview.headers.length} 列`
  } catch (cause) {
    if (requestId !== importRequestSeq || !isActiveTable(baseId, tableId)) {
      return
    }
    importError.value = readableJimoErrorMessage(cause)
  } finally {
    if (requestId === importRequestSeq) {
      previewing.value = false
    }
  }
}

async function executeImport(): Promise<void> {
  const baseId = workspace.activeBaseId
  const tableId = workspace.activeTableId
  if (!baseId || !tableId || !fileBase64.value) {
    return
  }
  const activeMappings = mappings.value.filter(
    (mapping) => mapping.targetFieldId || mapping.createField
  )
  if (activeMappings.length === 0) {
    importError.value = '请至少映射一列到目标字段'
    return
  }
  const requestId = (importRequestSeq += 1)
  importing.value = true
  importError.value = null
  importNotice.value = null
  try {
    const result = await runtimeApi.executeTabularImport({
      baseId,
      tableId,
      format: fileFormat.value,
      fileBytesBase64: fileBase64.value,
      mappings: activeMappings,
      upsertUniqueFieldId: upsertUniqueFieldId.value || undefined
    })
    if (requestId !== importRequestSeq || !isActiveTable(baseId, tableId)) {
      return
    }
    importNotice.value = `导入完成：新增 ${result.insertedCount} 条，更新 ${result.updatedCount} 条${
      result.createdFieldIds.length > 0 ? `，创建 ${result.createdFieldIds.length} 个字段` : ''
    }`
    await workspace.reloadSchema()
    await recordsStore.loadForActiveTable()
  } catch (cause) {
    if (requestId !== importRequestSeq || !isActiveTable(baseId, tableId)) {
      return
    }
    importError.value = readableJimoErrorMessage(cause)
  } finally {
    if (requestId === importRequestSeq) {
      importing.value = false
    }
  }
}

function requestDownload(bytesBase64: string, mimeType: string, downloadName: string): void {
  const bytes = base64ToBytes(bytesBase64)
  const blob = new Blob([bytes], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = downloadName
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

async function exportTabular(): Promise<void> {
  const baseId = workspace.activeBaseId
  const tableId = workspace.activeTableId
  if (!baseId || !tableId) {
    return
  }
  if (visibleColumnsEmpty.value) {
    exportError.value = '当前视图所有列均已隐藏，请取消勾选「仅导出当前可见列」或先显示至少一列'
    return
  }
  const requestId = (exportRequestSeq += 1)
  exporting.value = true
  exportError.value = null
  exportNotice.value = null
  try {
    const fieldIds =
      exportVisibleColumnsOnly.value && canExportVisibleColumns.value
        ? recordsStore.visibleFields.map((field) => field.fieldId)
        : undefined
    const exported = await runtimeApi.exportTabular({
      baseId,
      tableId,
      format: exportFormat.value,
      ...(exportScope.value === 'filtered' ? { query: exportQuery.value } : {}),
      ...(fieldIds === undefined ? {} : { fieldIds })
    })
    if (requestId !== exportRequestSeq || !isActiveTable(baseId, tableId)) {
      return
    }
    requestDownload(exported.bytesBase64, exported.mimeType, exported.fileName)
    exportNotice.value = `已导出 ${exported.rowCount} 条记录（${exported.fileName}）`
  } catch (cause) {
    if (requestId !== exportRequestSeq || !isActiveTable(baseId, tableId)) {
      return
    }
    exportError.value = readableJimoErrorMessage(cause)
  } finally {
    if (requestId === exportRequestSeq) {
      exporting.value = false
    }
  }
}
</script>

<template>
  <a-drawer
    v-model:visible="drawerVisible"
    :width="560"
    title="导入 / 导出"
    :footer="false"
    unmount-on-close
  >
    <div class="table-transfer-drawer">
      <div class="drawer-tabs" role="tablist" aria-label="导入或导出">
        <button
          v-for="tab in (['export', 'import'] as const)"
          :key="tab"
          type="button"
          class="drawer-tab"
          role="tab"
          :aria-selected="activeTab === tab"
          :class="{ active: activeTab === tab }"
          @click="activeTab = tab"
        >
          {{ tab === 'export' ? '导出' : '导入' }}
        </button>
      </div>

      <div v-if="!hasTable" class="transfer-empty">请先在左侧选择或创建数据表。</div>

      <template v-else>
        <section v-if="activeTab === 'export'" class="transfer-section">
          <a-alert v-if="exportError" type="error" :show-icon="true" closable @close="exportError = null">
            {{ exportError }}
          </a-alert>
          <a-alert
            v-if="exportNotice"
            type="success"
            :show-icon="true"
            closable
            @close="exportNotice = null"
          >
            {{ exportNotice }}
          </a-alert>

          <div class="setting-row">
            <span class="setting-label">格式</span>
            <div class="segmented" role="group" aria-label="导出格式">
              <button
                v-for="format in (['xlsx', 'csv'] as const)"
                :key="format"
                type="button"
                class="segmented-button"
                :class="{ active: exportFormat === format }"
                :aria-pressed="exportFormat === format"
                @click="exportFormat = format"
              >
                {{ format.toUpperCase() }}
              </button>
            </div>
          </div>

          <div class="setting-row setting-row-stacked">
            <span class="setting-label">导出范围</span>
            <div class="segmented" role="group" aria-label="导出范围">
              <button
                type="button"
                class="segmented-button"
                :class="{ active: exportScope === 'filtered' }"
                :aria-pressed="exportScope === 'filtered'"
                @click="exportScope = 'filtered'"
              >
                当前筛选结果
              </button>
              <button
                type="button"
                class="segmented-button"
                :class="{ active: exportScope === 'all' }"
                :aria-pressed="exportScope === 'all'"
                @click="exportScope = 'all'"
              >
                全表所有记录
              </button>
            </div>
            <p v-if="exportScope === 'filtered'" class="setting-hint">
              当前筛选结果 · 共 {{ recordsStore.totalCount }} 条记录
              <span v-if="recordsStore.filter.kind !== 'matchAll'"> · 已应用筛选</span>
              <span v-if="recordsStore.searchKeyword.trim()">
                · 搜索「{{ recordsStore.searchKeyword.trim() }}」
              </span>
              <span v-if="recordsStore.sorts.length > 0">
                · {{ recordsStore.sorts.length }} 项排序
              </span>
            </p>
            <p v-else class="setting-hint">
              导出整张表 {{ workspace.activeTable?.displayName ?? '' }} 的全部记录。
            </p>
          </div>

          <label class="checkbox-row">
            <input
              v-model="exportVisibleColumnsOnly"
              type="checkbox"
              :disabled="!hasHiddenColumns"
            />
            <span>仅导出当前可见列</span>
          </label>
          <p v-if="!hasHiddenColumns" class="setting-hint">
            当前没有隐藏列，将导出全部字段。
          </p>
          <p v-if="visibleColumnsEmpty" class="setting-warning" role="alert">
            当前视图所有列均已隐藏，请取消勾选「仅导出当前可见列」或先显示至少一列。
          </p>

          <a-button
            type="primary"
            long
            :loading="exporting"
            :disabled="visibleColumnsEmpty"
            aria-label="导出当前表"
            @click="exportTabular"
          >
            导出 {{ exportFormat.toUpperCase() }}
          </a-button>
        </section>

        <section v-else class="transfer-section">
          <a-alert v-if="importError" type="error" :show-icon="true" closable @close="importError = null">
            {{ importError }}
          </a-alert>
          <a-alert
            v-if="importNotice"
            type="success"
            :show-icon="true"
            closable
            @close="importNotice = null"
          >
            {{ importNotice }}
          </a-alert>

          <input
            type="file"
            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            aria-label="选择 CSV 或 XLSX 文件"
            class="file-input"
            @change="onFileSelected"
          />
          <p v-if="previewing" class="file-meta">正在解析文件…</p>
          <p v-if="fileName" class="file-meta">
            {{ fileName }} · {{ fileFormat.toUpperCase() }} · {{ totalRows }} 行 ·
            {{ headers.length }} 列
          </p>

          <template v-if="headers.length > 0">
            <div class="mapping-header">
              <strong>字段映射</strong>
              <a-button size="mini" type="text" @click="autoMap">自动匹配</a-button>
              <a-button size="mini" type="text" @click="createFieldsForUnmatched">
                未匹配列创建文本字段
              </a-button>
            </div>
            <div class="mapping-list">
              <div v-for="mapping in mappings" :key="mapping.sourceHeader" class="mapping-row">
                <span class="mapping-source">{{ mapping.sourceHeader }}</span>
                <a-select
                  :model-value="mappingValue(mapping)"
                  size="mini"
                  :options="mappingOptions()"
                  aria-label="目标字段"
                  @change="(value) => setMappingTarget(mapping, value)"
                />
              </div>
            </div>

            <div class="upsert-row">
              <span class="upsert-label">按唯一字段 Upsert</span>
              <a-select
                v-model="upsertUniqueFieldId"
                size="mini"
                :options="uniqueFieldOptions"
                aria-label="Upsert 唯一字段"
              />
            </div>

            <div class="preview-table-wrap">
              <table class="preview-table">
                <thead>
                  <tr>
                    <th v-for="header in headers" :key="header">{{ header }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(row, index) in sampleRows" :key="index">
                    <td v-for="header in headers" :key="header">{{ row[header] }}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <a-button
              type="primary"
              long
              :loading="importing"
              :disabled="mappedCount === 0"
              @click="executeImport"
            >
              导入 {{ totalRows }} 行（{{ mappedCount }} 列已映射）
            </a-button>
          </template>
          <p v-else class="setting-hint">
            选择本地 CSV 或 XLSX 文件后即可预览列与映射；整份文件会在单一事务内导入。
          </p>
        </section>
      </template>
    </div>
  </a-drawer>
</template>

<style scoped>
.table-transfer-drawer {
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
}

.drawer-tabs {
  display: inline-flex;
  align-self: flex-start;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--muted);
}

.drawer-tab {
  height: 26px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.drawer-tab:hover {
  color: var(--foreground);
}

.drawer-tab.active {
  background: var(--background);
  color: var(--foreground);
  box-shadow: var(--jt-shadow-low);
}

.drawer-tab:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.transfer-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.setting-row-stacked {
  align-items: flex-start;
  flex-direction: column;
  gap: 6px;
}

.setting-label {
  color: var(--muted-foreground);
  font-size: 12px;
}

.setting-hint {
  margin: 0;
  color: var(--muted-foreground);
  font-size: 11px;
  line-height: 1.6;
}

.setting-warning {
  margin: 0;
  color: var(--destructive);
  font-size: 11px;
  line-height: 1.6;
}

.segmented {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--muted);
}

.segmented-button {
  height: 24px;
  padding: 0 10px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.segmented-button:hover {
  color: var(--foreground);
}

.segmented-button.active {
  background: var(--background);
  color: var(--foreground);
  box-shadow: var(--jt-shadow-low);
}

.segmented-button:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.checkbox-row {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--foreground);
  font-size: 12px;
}

.checkbox-row input {
  width: 13px;
  height: 13px;
  accent-color: var(--primary);
}

.file-input {
  color: var(--muted-foreground);
  font-size: 12px;
}

.file-meta {
  margin: 0;
  color: var(--muted-foreground);
  font-size: 11px;
}

.mapping-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.mapping-header strong {
  margin-right: auto;
  font-size: 11px;
}

.mapping-list {
  display: flex;
  max-height: 240px;
  flex-direction: column;
  gap: 4px;
  overflow-y: auto;
}

.mapping-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(180px, 1fr);
  gap: 6px;
  align-items: center;
}

.mapping-source {
  overflow: hidden;
  font-family: var(--jt-font-mono);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.upsert-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(180px, 1fr);
  gap: 6px;
  align-items: center;
}

.upsert-label {
  color: var(--muted-foreground);
  font-size: 11px;
}

.preview-table-wrap {
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--background);
}

.preview-table {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--jt-font-data);
  font-size: 11px;
}

.preview-table th,
.preview-table td {
  padding: 4px 8px;
  border-bottom: 1px solid var(--border);
  text-align: left;
  white-space: nowrap;
}

.preview-table th {
  background: var(--muted);
  color: var(--muted-foreground);
  font-weight: 600;
}

.transfer-empty {
  padding: 24px;
  border: 1px dashed var(--border);
  border-radius: var(--jt-radius-lg);
  color: var(--muted-foreground);
  font-size: 12px;
  text-align: center;
}
</style>
