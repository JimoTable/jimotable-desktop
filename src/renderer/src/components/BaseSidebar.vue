<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import type { CatalogBase, CatalogTable } from '@shared/catalog/catalog-types'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import type { SettingsSectionId, WorkspaceModule } from '../stores/workspace-store'
import UiIcon from './UiIcon.vue'

const props = withDefaults(
  defineProps<{
    bases: CatalogBase[]
    activeBaseId: string | null
    tables: CatalogTable[]
    activeTableId: string | null
    activeModule: WorkspaceModule
    collapsed?: boolean
    loading: boolean
    runtimeStatus: RuntimeStatusSnapshot | null
    trashCount: number
    isElectron: boolean
    width?: number
  }>(),
  { collapsed: false }
)

const emit = defineEmits<{
  'select-base': [baseId: string]
  'create-base': [displayName: string]
  'rename-base': [input: { baseId: string; displayName: string }]
  'delete-base': [baseId: string]
  'export-backup': [destination: string]
  'import-backup': [source: string]
  'select-table': [tableId: string]
  'create-table': []
  'rename-table': [table: CatalogTable]
  'duplicate-table': [table: CatalogTable]
  'reorder-table': [payload: { tableId: string; targetOrder: number }]
  'delete-table': [table: CatalogTable]
  'module-change': [module: WorkspaceModule]
  'open-settings': [section?: SettingsSectionId]
  'open-command': []
  'update:width': [width: number]
  'reset-width': []
}>()

const effectiveWidth = computed(() =>
  props.collapsed ? 52 : Math.min(420, Math.max(200, props.width ?? 248))
)
const dragging = ref(false)
let dragStartX = 0
let dragStartWidth = 0
let previousUserSelect = ''
let previousCursor = ''
let dragListenersAttached = false

function onResizePointerDown(event: PointerEvent): void {
  if (event.button !== 0 || props.collapsed) {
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
  const width = Math.min(420, Math.max(200, dragStartWidth + event.clientX - dragStartX))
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
    const delta = event.key === 'ArrowLeft' ? -16 : 16
    emit('update:width', Math.min(420, Math.max(200, effectiveWidth.value + delta)))
  }
}

onUnmounted(() => {
  onResizePointerUp()
})

const activeBase = computed(
  () => props.bases.find((base) => base.baseId === props.activeBaseId) ?? null
)
const search = ref('')
const baseMenuOpen = ref(false)
const createVisible = ref(false)
const renameVisible = ref(false)
const deleteVisible = ref(false)
const backupVisible = ref(false)
const backupMode = ref<'export' | 'import'>('export')
const backupPath = ref('')
const draftName = ref('')
const formError = ref<string | null>(null)

const filteredTables = computed(() => {
  const term = search.value.trim().toLowerCase()
  return term
    ? props.tables.filter((table) => table.displayName.toLowerCase().includes(term))
    : props.tables
})

const statusText = computed(() => {
  const status = props.runtimeStatus
  if (!status) {
    return '本地服务连接中'
  }
  if (status.accessConfig.lanEnabled) {
    const address = status.lanIpv4Addresses[0] ?? status.bindHost
    return `LAN · ${address}:${status.httpPort}`
  }
  return `本地运行 · :${status.httpPort}`
})

const isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
const commandShortcut = isMac ? '⌘K' : 'Ctrl+K'
const settingsShortcut = isMac ? '⌘,' : 'Ctrl+,'
const inspectorShortcut = isMac ? '⌘\\' : 'Ctrl+\\'

const helpRows: ReadonlyArray<{ label: string; keys: string[] }> = [
  { label: '命令面板', keys: [commandShortcut] },
  { label: '打开设置', keys: [settingsShortcut] },
  { label: '切换右侧检查器', keys: [inspectorShortcut] }
]

const statusPillLabel = computed(() => {
  const status = props.runtimeStatus
  if (!status) {
    return '连接中'
  }
  return status.accessConfig.lanEnabled ? `LAN :${status.httpPort}` : `:${status.httpPort}`
})

const statusAriaLabel = computed(
  () => `${statusText.value}，打开局域网与 API 设置`
)

const workspaceItems = computed<
  ReadonlyArray<{
    value: WorkspaceModule
    label: string
    glyph: string
    badge?: number
  }>
>(() => [
  { value: 'trash', label: '回收站', glyph: '♲', badge: props.trashCount }
])

function openCreate(): void {
  baseMenuOpen.value = false
  draftName.value = ''
  formError.value = null
  createVisible.value = true
}

function openRename(): void {
  baseMenuOpen.value = false
  draftName.value = activeBase.value?.displayName ?? ''
  formError.value = null
  renameVisible.value = true
}

function openDelete(): void {
  baseMenuOpen.value = false
  formError.value = null
  deleteVisible.value = true
}

async function openBackup(mode: 'export' | 'import'): Promise<void> {
  baseMenuOpen.value = false
  if (props.isElectron && typeof window !== 'undefined' && window.jimoDesktop) {
    try {
      const chosen =
        mode === 'export'
          ? await window.jimoDesktop.chooseBackupExportPath()
          : await window.jimoDesktop.chooseBackupImportPath()
      if (chosen) {
        if (mode === 'export') {
          emit('export-backup', chosen)
        } else {
          emit('import-backup', chosen)
        }
      }
      return
    } catch {
      // Fall through to the manual path modal.
    }
  }
  backupMode.value = mode
  backupPath.value = ''
  formError.value = null
  backupVisible.value = true
}

function onBaseMenuSelect(key: string | number): void {
  const value = String(key)
  if (value === 'create') return openCreate()
  if (value === 'rename') return openRename()
  if (value === 'delete') return openDelete()
  if (value === 'export') {
    void openBackup('export')
    return
  }
  if (value === 'import') {
    void openBackup('import')
    return
  }
  if (value.startsWith('base:')) {
    emit('select-base', value.slice('base:'.length))
  }
}

function submitCreate(): void {
  const name = draftName.value.trim()
  if (!name) {
    formError.value = 'Base 名称不能为空'
    return
  }
  createVisible.value = false
  emit('create-base', name)
}

function submitRename(): void {
  const name = draftName.value.trim()
  if (!name || !activeBase.value) {
    formError.value = 'Base 名称不能为空'
    return
  }
  renameVisible.value = false
  emit('rename-base', { baseId: activeBase.value.baseId, displayName: name })
}

function submitDelete(): void {
  if (!activeBase.value) {
    return
  }
  deleteVisible.value = false
  emit('delete-base', activeBase.value.baseId)
}

function submitBackup(): void {
  const path = backupPath.value.trim()
  if (!path) {
    formError.value = '请输入文件路径'
    return
  }
  backupVisible.value = false
  if (backupMode.value === 'export') {
    emit('export-backup', path)
  } else {
    emit('import-backup', path)
  }
}

function tableIndexOf(tableId: string): number {
  return props.tables.findIndex((table) => table.tableId === tableId)
}

function tableCanMove(tableId: string, delta: -1 | 1): boolean {
  const index = tableIndexOf(tableId)
  return index >= 0 && index + delta >= 0 && index + delta < props.tables.length
}

function moveTable(table: CatalogTable, delta: -1 | 1): void {
  const index = tableIndexOf(table.tableId)
  const targetOrder = index + delta
  if (index < 0 || targetOrder < 0 || targetOrder >= props.tables.length) {
    return
  }
  emit('reorder-table', { tableId: table.tableId, targetOrder })
}

function onTableMenu(key: string | number, table: CatalogTable): void {
  const value = String(key)
  if (value === 'rename') {
    emit('rename-table', table)
  } else if (value === 'duplicate') {
    emit('duplicate-table', table)
  } else if (value === 'move-up') {
    moveTable(table, -1)
  } else if (value === 'move-down') {
    moveTable(table, 1)
  } else if (value === 'delete') {
    emit('delete-table', table)
  }
}

const draggingTableId = ref<string | null>(null)
const dropTargetTableId = ref<string | null>(null)
const dropPosition = ref<'before' | 'after' | null>(null)
const tableDragEnabled = computed(() => !props.collapsed && search.value.trim() === '')

watch(search, () => {
  draggingTableId.value = null
  dropTargetTableId.value = null
  dropPosition.value = null
})

function resetTableDragState(): void {
  draggingTableId.value = null
  dropTargetTableId.value = null
  dropPosition.value = null
}

function onTableDragStart(event: DragEvent, table: CatalogTable): void {
  if (!tableDragEnabled.value) {
    event.preventDefault()
    return
  }
  draggingTableId.value = table.tableId
  dropTargetTableId.value = null
  dropPosition.value = null
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', table.tableId)
  }
}

function onTableDragOver(event: DragEvent, table: CatalogTable): void {
  if (!tableDragEnabled.value || !draggingTableId.value) {
    return
  }
  event.preventDefault()
  if (draggingTableId.value === table.tableId) {
    dropTargetTableId.value = null
    dropPosition.value = null
    return
  }
  const current = event.currentTarget as HTMLElement | null
  const rect = current?.getBoundingClientRect()
  const after =
    rect && rect.height > 0 ? event.clientY >= rect.top + rect.height / 2 : true
  dropTargetTableId.value = table.tableId
  dropPosition.value = after ? 'after' : 'before'
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move'
  }
}

function onTableDragLeave(event: DragEvent, table: CatalogTable): void {
  const current = event.currentTarget as HTMLElement | null
  if (
    current &&
    event.relatedTarget instanceof Node &&
    current.contains(event.relatedTarget)
  ) {
    return
  }
  if (dropTargetTableId.value === table.tableId) {
    dropTargetTableId.value = null
    dropPosition.value = null
  }
}

function onTableDrop(event: DragEvent, table: CatalogTable): void {
  if (!tableDragEnabled.value) {
    return
  }
  event.preventDefault()
  const sourceId = draggingTableId.value
  const current = event.currentTarget as HTMLElement | null
  const rect = current?.getBoundingClientRect()
  const position =
    dropPosition.value ??
    (rect && rect.height > 0
      ? event.clientY >= rect.top + rect.height / 2
        ? 'after'
        : 'before'
      : 'after')
  const targetId = dropTargetTableId.value ?? table.tableId
  resetTableDragState()
  if (!sourceId || sourceId === targetId) {
    return
  }
  const sourceIndex = tableIndexOf(sourceId)
  const targetIndex = tableIndexOf(targetId)
  if (sourceIndex < 0 || targetIndex < 0) {
    return
  }
  const remainingIndex =
    targetIndex - (sourceIndex < targetIndex ? 1 : 0)
  const targetOrder = position === 'after' ? remainingIndex + 1 : remainingIndex
  if (targetOrder === sourceIndex) {
    return
  }
  emit('reorder-table', { tableId: sourceId, targetOrder })
}

function onTableDragEnd(): void {
  resetTableDragState()
}

function setModule(module: WorkspaceModule): void {
  emit('module-change', module)
}

function tableSelect(table: CatalogTable): void {
  emit('select-table', table.tableId)
}
</script>

<template>
  <aside
    class="base-sidebar"
    :class="{ collapsed }"
    :style="{ width: `${effectiveWidth}px`, minWidth: `${effectiveWidth}px` }"
    aria-label="JimoTable 工作区导航"
  >
    <div
      v-if="!collapsed"
      class="sidebar-resizer"
      :class="{ dragging }"
      role="separator"
      aria-orientation="vertical"
      aria-label="调整左侧导航宽度"
      :aria-valuemin="200"
      :aria-valuemax="420"
      :aria-valuenow="effectiveWidth"
      tabindex="0"
      @pointerdown="onResizePointerDown"
      @dblclick="emit('reset-width')"
      @keydown="onResizeKeydown"
    />
    <header class="sidebar-top">
      <button
        type="button"
        class="sidebar-search-entry"
        :aria-label="`搜索 Base、数据表与命令（${commandShortcut}）`"
        :title="collapsed ? `搜索（${commandShortcut}）` : undefined"
        @click="emit('open-command')"
      >
        <UiIcon name="search" :size="15" class="search-entry-icon" />
        <span v-if="!collapsed" class="search-entry-label">搜索</span>
        <kbd v-if="!collapsed" class="search-entry-shortcut">{{ commandShortcut }}</kbd>
      </button>

      <a-dropdown
        v-model:popup-visible="baseMenuOpen"
        position="bl"
        trigger="click"
        @select="(value) => onBaseMenuSelect(String(value ?? ''))"
      >
        <button
          type="button"
          class="base-switcher"
          :aria-label="`切换 Base${activeBase ? `：${activeBase.displayName}` : ''}`"
          :title="activeBase?.displayName ?? '选择 Base'"
        >
          <span class="base-glyph" aria-hidden="true">◈</span>
          <span v-if="!collapsed" class="base-name">
            {{ activeBase?.displayName ?? '选择 Base' }}
          </span>
          <span v-if="!collapsed" class="base-caret" aria-hidden="true">▾</span>
        </button>
        <template #content>
          <a-doption
            v-for="base in bases"
            :key="base.baseId"
            :value="`base:${base.baseId}`"
            :class="{ 'jt-doption-active': base.baseId === activeBaseId }"
          >
            {{ base.displayName }}
          </a-doption>
          <div v-if="bases.length > 0" class="jt-dropdown-divider" role="separator" />
          <a-doption value="create">新建 Base</a-doption>
          <a-doption value="rename" :disabled="!activeBase">重命名 Base</a-doption>
          <a-doption value="delete" :disabled="!activeBase" class="jt-doption-danger">
            删除 Base
          </a-doption>
          <template v-if="isElectron">
            <div class="jt-dropdown-divider" role="separator" />
            <a-doption value="export">导出备份…</a-doption>
            <a-doption value="import">从备份恢复…</a-doption>
          </template>
        </template>
      </a-dropdown>
    </header>

    <section class="sidebar-section tables-section">
      <div class="section-heading">
        <span v-if="!collapsed" class="section-label">表</span>
        <span v-if="!collapsed" class="section-count">{{ tables.length }}</span>
      </div>
      <a-input
        v-if="!collapsed"
        v-model="search"
        size="mini"
        class="table-search"
        placeholder="搜索数据表"
        aria-label="搜索数据表"
        allow-clear
      />
      <div class="table-list scrollbar-sleek">
        <div
          v-for="table in filteredTables"
          :key="table.tableId"
          class="table-row"
          :class="{
            dragging: draggingTableId === table.tableId,
            'drop-before': dropTargetTableId === table.tableId && dropPosition === 'before',
            'drop-after': dropTargetTableId === table.tableId && dropPosition === 'after'
          }"
          :data-current="activeModule !== 'trash' && table.tableId === activeTableId"
          :draggable="tableDragEnabled"
          role="button"
          tabindex="0"
          :aria-current="activeModule !== 'trash' && table.tableId === activeTableId ? 'page' : undefined"
          :title="collapsed ? table.displayName : undefined"
          @click="tableSelect(table)"
          @keydown.enter.prevent="tableSelect(table)"
          @keydown.space.prevent="tableSelect(table)"
          @dragstart="(event) => onTableDragStart(event, table)"
          @dragover="(event) => onTableDragOver(event, table)"
          @dragleave="(event) => onTableDragLeave(event, table)"
          @drop="(event) => onTableDrop(event, table)"
          @dragend="onTableDragEnd"
        >
          <span class="table-glyph" aria-hidden="true">▤</span>
          <span v-if="!collapsed" class="table-name">{{ table.displayName }}</span>
          <a-dropdown
            v-if="!collapsed"
            position="br"
            trigger="click"
            @click.stop
            @select="(key) => onTableMenu(String(key ?? ''), table)"
          >
            <button
              type="button"
              class="row-more"
              :aria-label="`${table.displayName} 更多操作`"
              title="更多操作"
              @click.stop
            >
              ⋯
            </button>
            <template #content>
              <a-doption value="rename">重命名</a-doption>
              <a-doption value="duplicate">复制数据表…</a-doption>
              <a-doption
                value="move-up"
                :disabled="!tableCanMove(table.tableId, -1)"
              >
                上移
              </a-doption>
              <a-doption
                value="move-down"
                :disabled="!tableCanMove(table.tableId, 1)"
              >
                下移
              </a-doption>
              <a-doption value="delete" class="jt-doption-danger">移入回收站</a-doption>
            </template>
          </a-dropdown>
        </div>
        <div v-if="filteredTables.length === 0 && !collapsed" class="empty-hint">
          {{ loading ? '正在加载数据表…' : search ? '没有匹配的数据表' : '尚无数据表' }}
        </div>
      </div>
      <button
        type="button"
        class="new-row-button"
        :aria-label="collapsed ? '新建数据表' : undefined"
        :title="collapsed ? '新建数据表' : undefined"
        @click="emit('create-table')"
      >
        <span aria-hidden="true">＋</span>
        <span v-if="!collapsed">新建数据表</span>
      </button>
    </section>

    <section class="sidebar-section workspace-section">
      <div class="section-heading">
        <span v-if="!collapsed" class="section-label">工作区</span>
      </div>
      <button
        v-for="item in workspaceItems"
        :key="item.value"
        type="button"
        class="workspace-row"
        :data-current="activeModule === item.value"
        :aria-current="activeModule === item.value ? 'page' : undefined"
        :title="collapsed ? item.label : undefined"
        @click="setModule(item.value)"
      >
        <span class="workspace-glyph" aria-hidden="true">{{ item.glyph }}</span>
        <span v-if="!collapsed" class="workspace-label">{{ item.label }}</span>
        <span v-if="!collapsed && (item.badge ?? 0) > 0" class="workspace-badge">
          {{ item.badge }}
        </span>
      </button>
    </section>

    <footer class="sidebar-footer" :class="{ collapsed }">
      <div class="footer-cluster">
        <a-tooltip position="top" :content="`设置（${settingsShortcut}）`">
          <button
            type="button"
            class="footer-icon-button"
            aria-label="设置"
            :title="`设置（${settingsShortcut}）`"
            @click="emit('open-settings', 'appearance')"
          >
            <UiIcon name="settings" :size="14" />
          </button>
        </a-tooltip>

        <a-popover v-if="!collapsed" trigger="click" position="tl">
          <button
            type="button"
            class="footer-icon-button"
            aria-label="快捷键与帮助"
            title="快捷键与帮助"
          >
            <UiIcon name="help-circle" :size="14" />
          </button>
          <template #content>
            <div class="help-panel">
              <p class="help-title">键盘快捷键</p>
              <dl class="help-list">
                <div v-for="row in helpRows" :key="row.label" class="help-row">
                  <dt>{{ row.label }}</dt>
                  <dd>
                    <kbd v-for="key in row.keys" :key="key" class="help-key">{{ key }}</kbd>
                  </dd>
                </div>
              </dl>
              <div class="help-footer">
                <span class="help-version">v{{ runtimeStatus?.version ?? '—' }}</span>
                <button type="button" class="help-settings-link" @click="emit('open-settings')">
                  打开完整设置
                </button>
              </div>
            </div>
          </template>
        </a-popover>
      </div>

      <button
        v-if="!collapsed"
        type="button"
        class="status-pill"
        :aria-label="statusAriaLabel"
        :title="statusText"
        @click="emit('open-settings', 'network')"
      >
        <span class="status-dot" aria-hidden="true" />
        <span class="status-pill-label">{{ statusPillLabel }}</span>
      </button>
    </footer>

    <a-modal v-model:visible="createVisible" title="新建 Base" :width="420" @ok="submitCreate">
      <a-input v-model="draftName" placeholder="例如：产品运营" aria-label="Base 名称" @press-enter="submitCreate" />
      <p v-if="formError" class="form-error">{{ formError }}</p>
    </a-modal>
    <a-modal v-model:visible="renameVisible" title="重命名 Base" :width="420" @ok="submitRename">
      <a-input v-model="draftName" aria-label="Base 新名称" @press-enter="submitRename" />
      <p v-if="formError" class="form-error">{{ formError }}</p>
    </a-modal>
    <a-modal
      v-model:visible="deleteVisible"
      title="删除 Base"
      :width="420"
      ok-text="永久删除"
      :ok-button-props="{ status: 'danger' }"
      @ok="submitDelete"
    >
      <p class="modal-copy">
        将永久删除「{{ activeBase?.displayName }}」及其全部数据表、字段与记录，且不可恢复。
      </p>
    </a-modal>
    <a-modal
      v-model:visible="backupVisible"
      :title="backupMode === 'export' ? '导出工作区备份' : '从备份恢复'"
      :width="480"
      @ok="submitBackup"
    >
      <a-input
        v-model="backupPath"
        placeholder="/path/to/workspace.jimo.sqlite"
        aria-label="备份文件路径"
      />
      <p class="modal-copy">
        {{ backupMode === 'export' ? '写入 SQLite 独立快照文件。' : '恢复会替换当前工作区，并保留安全回滚副本。' }}
      </p>
      <p v-if="formError" class="form-error">{{ formError }}</p>
    </a-modal>
  </aside>
</template>

<style scoped>
.base-sidebar {
  position: relative;
  box-sizing: border-box;
  display: flex;
  width: 248px;
  min-width: 248px;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  flex-direction: column;
  border-right: 1px solid var(--worktree-sidebar-border);
  background: var(--worktree-sidebar);
  color: var(--worktree-sidebar-foreground);
  transition: width 160ms ease, min-width 160ms ease;
}

.base-sidebar.collapsed {
  width: 52px;
  min-width: 52px;
}

.sidebar-top {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  gap: 6px;
  padding: 8px 8px 6px;
}

.sidebar-search-entry {
  box-sizing: border-box;
  display: flex;
  width: 100%;
  height: 30px;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--jt-radius-md);
  background: color-mix(in srgb, var(--worktree-sidebar-foreground) 5%, transparent);
  color: color-mix(in srgb, var(--worktree-sidebar-foreground) 60%, transparent);
  font-family: var(--jt-font-ui);
  font-size: 13px;
  font-weight: 500;
  letter-spacing: -0.01em;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.sidebar-search-entry:hover {
  background: color-mix(in srgb, var(--worktree-sidebar-foreground) 8%, transparent);
  color: var(--worktree-sidebar-foreground);
}

.sidebar-search-entry:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

/* Collapsed sidebar keeps a 30px icon-only target for the rail state. */
.collapsed .sidebar-search-entry {
  justify-content: center;
  padding: 0;
}

.search-entry-icon {
  flex-shrink: 0;
  opacity: 0.72;
}

.search-entry-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search-entry-shortcut {
  display: inline-flex;
  height: 16px;
  min-width: 16px;
  align-items: center;
  justify-content: center;
  padding: 0 4px;
  border: 1px solid color-mix(in srgb, var(--worktree-sidebar-border) 80%, transparent);
  border-radius: 4px;
  background: color-mix(in srgb, var(--worktree-sidebar-foreground) 8%, transparent);
  color: color-mix(in srgb, var(--worktree-sidebar-foreground) 55%, transparent);
  font-family: var(--jt-font-ui);
  font-size: 9px;
  line-height: 1;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}

.sidebar-search-entry:hover .search-entry-shortcut,
.sidebar-search-entry:focus-visible .search-entry-shortcut {
  opacity: 1;
}

.base-switcher {
  display: flex;
  width: 100%;
  height: 28px;
  align-items: center;
  gap: 6px;
  padding: 0 7px;
  border: 1px solid var(--worktree-sidebar-border);
  border-radius: var(--jt-radius-md);
  background: color-mix(in srgb, var(--worktree-sidebar-foreground) 3%, transparent);
  color: var(--worktree-sidebar-foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.sidebar-resizer {
  position: absolute;
  z-index: 4;
  top: 0;
  right: -2px;
  bottom: 0;
  width: 5px;
  cursor: col-resize;
  touch-action: none;
}

.sidebar-resizer::after {
  position: absolute;
  top: 0;
  right: 2px;
  bottom: 0;
  width: 1px;
  background: transparent;
  content: '';
}

.sidebar-resizer:hover::after,
.sidebar-resizer.dragging::after,
.sidebar-resizer:focus-visible::after {
  background: var(--ring);
}

.sidebar-resizer:focus-visible {
  outline: none;
}

.collapsed .base-switcher {
  justify-content: center;
  padding: 0;
}

.base-switcher:hover,
.base-switcher:focus-visible {
  background: var(--worktree-sidebar-accent);
  outline: none;
}

.base-glyph {
  color: var(--muted-foreground);
}

.base-name {
  flex: 1;
  overflow: hidden;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.base-caret {
  color: var(--muted-foreground);
  font-size: 9px;
}

.sidebar-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
}

.tables-section {
  flex: 0 1 auto;
  min-height: 0;
}

.workspace-section {
  flex-shrink: 0;
  border-top: 1px solid var(--worktree-sidebar-section-divider);
}

.section-heading {
  display: flex;
  height: 20px;
  align-items: center;
  gap: 6px;
  padding: 0 4px;
}

.section-label {
  flex: 1;
  color: var(--muted-foreground);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.section-count {
  color: var(--muted-foreground);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.table-search {
  margin: 0 2px 4px;
}

.table-list {
  display: flex;
  min-height: 0;
  max-height: min(46vh, 420px);
  flex-direction: column;
  gap: 1px;
  overflow-y: auto;
}

.table-row {
  position: relative;
  display: flex;
  height: 30px;
  align-items: center;
  gap: 7px;
  padding: 0 6px;
  border-radius: var(--jt-radius-md);
  color: var(--muted-foreground);
  font-size: 13px;
  cursor: pointer;
}

.table-row:hover {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
}

.table-row[data-current='true'] {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
}

.table-row[data-current='true']::before {
  position: absolute;
  top: 6px;
  bottom: 6px;
  left: 0;
  width: 2px;
  border-radius: 1px;
  background: var(--primary);
  content: '';
}

.table-row:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.table-row[draggable='true'] {
  cursor: grab;
}

.table-row.dragging {
  opacity: 0.45;
}

.table-row.drop-before::after,
.table-row.drop-after::after {
  position: absolute;
  right: 4px;
  left: 4px;
  height: 2px;
  border-radius: 1px;
  background: var(--primary);
  content: '';
  pointer-events: none;
}

.table-row.drop-before::after {
  top: -1px;
}

.table-row.drop-after::after {
  bottom: -1px;
}

.table-glyph {
  width: 16px;
  flex-shrink: 0;
  color: var(--muted-foreground);
  font-size: 11px;
  text-align: center;
}

.table-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-more {
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--muted-foreground);
  font-size: 13px;
  line-height: 1;
  opacity: 0;
  cursor: pointer;
}

.table-row:hover .row-more,
.table-row:focus-within .row-more,
.table-row[data-current='true'] .row-more {
  opacity: 1;
}

.row-more:hover {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
}

.empty-hint {
  padding: 8px 6px;
  color: var(--muted-foreground);
  font-size: 11px;
  line-height: 1.5;
}

.new-row-button {
  display: flex;
  height: 30px;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 0;
  border-radius: var(--jt-radius-md);
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.new-row-button:hover,
.new-row-button:focus-visible {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
  outline: none;
}

.workspace-row {
  position: relative;
  display: flex;
  height: 30px;
  align-items: center;
  gap: 7px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--jt-radius-md);
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.workspace-row:hover,
.workspace-row:focus-visible {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
  outline: none;
}

.workspace-row[data-current='true'] {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
}

.workspace-row[data-current='true']::before {
  position: absolute;
  top: 6px;
  bottom: 6px;
  left: 0;
  width: 2px;
  border-radius: 1px;
  background: var(--primary);
  content: '';
}

.workspace-glyph {
  width: 16px;
  flex-shrink: 0;
  text-align: center;
}

.workspace-label {
  flex: 1;
}

.workspace-badge {
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: var(--jt-radius-round);
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
  font-size: 9px;
  line-height: 16px;
  text-align: center;
}

.sidebar-footer {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  margin-top: auto;
  padding: 6px 8px;
  border-top: 1px solid var(--worktree-sidebar-border);
}

.sidebar-footer.collapsed {
  justify-content: center;
}

.footer-cluster {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 4px;
}

.footer-icon-button {
  display: inline-flex;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--jt-radius-md);
  background: transparent;
  color: var(--muted-foreground);
  cursor: pointer;
}

.footer-icon-button:hover,
.footer-icon-button:focus-visible {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
  outline: none;
}

.footer-icon-button:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.status-pill {
  display: inline-flex;
  height: 24px;
  flex-shrink: 0;
  align-items: center;
  gap: 5px;
  padding: 0 7px;
  border: 0;
  border-radius: var(--jt-radius-md);
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 10.5px;
  white-space: nowrap;
  cursor: pointer;
}

.status-pill:hover,
.status-pill:focus-visible {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
  outline: none;
}

.status-pill:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.status-dot {
  width: 7px;
  height: 7px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--status-success);
}

.status-pill-label {
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
}

.help-panel {
  display: flex;
  width: 248px;
  flex-direction: column;
  gap: 10px;
  color: var(--popover-foreground);
  font-family: var(--jt-font-ui);
}

.help-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
}

.help-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
}

.help-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
}

.help-row dt {
  color: var(--muted-foreground);
}

.help-row dd {
  display: flex;
  align-items: center;
  gap: 3px;
  margin: 0;
}

.help-key {
  padding: 1px 4px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--muted);
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 10px;
  line-height: 1.4;
}

.help-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}

.help-version {
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.help-settings-link {
  padding: 2px 6px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.help-settings-link:hover,
.help-settings-link:focus-visible {
  background: var(--accent);
  outline: none;
}

.help-settings-link:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.form-error {
  margin: 8px 0 0;
  color: var(--destructive);
  font-size: 12px;
}

.modal-copy {
  margin: 8px 0 0;
  color: var(--muted-foreground);
  line-height: 1.6;
}
</style>
