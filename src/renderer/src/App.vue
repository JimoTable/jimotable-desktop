<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { CatalogTable } from '@shared/catalog/catalog-types'
import type {
  WorkspaceChangeEvent,
  WorkspaceChangeOrigin,
  WorkspaceChangeScope
} from '@shared/rpc/workspace-change-event'
import { useAppAppearance } from './appearance/use-app-appearance'
import { readableJimoErrorMessage } from './api/jimo-error-message'
import { runtimeApi } from './api/runtime-transport'
import type { CommandPaletteAction } from './command-palette/command-palette-actions'
import AppTitlebar from './components/AppTitlebar.vue'
import BaseSidebar from './components/BaseSidebar.vue'
import CommandPaletteModal from './components/CommandPaletteModal.vue'
import ImageLightboxModal from './components/ImageLightboxModal.vue'
import SettingsView from './components/settings/SettingsView.vue'
import RecordsWorkspaceView from './views/RecordsWorkspaceView.vue'
import RightInspectorPane from './components/RightInspectorPane.vue'
import TrashWorkspaceView from './views/TrashWorkspaceView.vue'
import { useInspectorStore } from './stores/inspector-store'
import { useLayoutStore } from './stores/layout-store'
import { useRecordsStore } from './stores/records-store'
import { useTrashStore } from './stores/trash-store'
import { useWorkspaceStore } from './stores/workspace-store'

const workspace = useWorkspaceStore()
const trashStore = useTrashStore()
const inspector = useInspectorStore()
const layout = useLayoutStore()
const { settings, lightPresets, darkPresets, leftSidebarStyleVars, updateAppearance } =
  useAppAppearance()

const commandVisible = ref(false)
const createBaseVisible = ref(false)
const createBaseName = ref('')
const createTableVisible = ref(false)
const createTableName = ref('')
const renameTableVisible = ref(false)
const renameTableDraft = ref('')
const renamingTable = ref<CatalogTable | null>(null)
const deleteTableVisible = ref(false)
const deletingTable = ref<CatalogTable | null>(null)
const duplicateTableVisible = ref(false)
const duplicateTableSource = ref<CatalogTable | null>(null)
const duplicateTableName = ref('')
const duplicateTableIncludeRecords = ref(true)
const duplicateTableError = ref<string | null>(null)
const duplicateTableSubmitting = ref(false)
const notice = ref<string | null>(null)
const shellError = ref<string | null>(null)
const settingsOverlayOpen = ref(false)
const recordsWorkspace = ref<InstanceType<typeof RecordsWorkspaceView> | null>(null)

const isElectron = computed(
  () => typeof window !== 'undefined' && window.jimoDesktop?.isElectron === true
)

const WORKSPACE_CHANGE_DEBOUNCE_MS = 250

interface PendingWorkspaceChange {
  scopes: Set<WorkspaceChangeScope>
  baseIds: Set<string>
  tableIds: Set<string>
  origins: Set<WorkspaceChangeOrigin>
}

let pendingWorkspaceChange: PendingWorkspaceChange | undefined
let workspaceChangeTimer: ReturnType<typeof setTimeout> | undefined
let unsubscribeWorkspaceChanges: (() => void) | undefined

function dominantSyncOrigin(
  origins: Set<WorkspaceChangeOrigin>
): WorkspaceChangeOrigin | null {
  for (const candidate of ['external_sqlite', 'mcp', 'lan_api', 'import'] as const) {
    if (origins.has(candidate)) {
      return candidate
    }
  }
  return null
}

function onWorkspaceChanged(event: WorkspaceChangeEvent): void {
  // Electron renders own IPC writes through the originating store; a refresh would only fight it.
  if (isElectron.value && event.origin === 'ui') {
    return
  }
  const pending = pendingWorkspaceChange ?? {
    scopes: new Set<WorkspaceChangeScope>(),
    baseIds: new Set<string>(),
    tableIds: new Set<string>(),
    origins: new Set<WorkspaceChangeOrigin>()
  }
  pending.scopes.add(event.scope)
  if (event.baseId) {
    pending.baseIds.add(event.baseId)
  }
  if (event.tableId) {
    pending.tableIds.add(event.tableId)
  }
  pending.origins.add(event.origin)
  pendingWorkspaceChange = pending
  if (workspaceChangeTimer !== undefined) {
    clearTimeout(workspaceChangeTimer)
  }
  workspaceChangeTimer = setTimeout(() => {
    void flushWorkspaceChanges()
  }, WORKSPACE_CHANGE_DEBOUNCE_MS)
}

async function flushWorkspaceChanges(): Promise<void> {
  workspaceChangeTimer = undefined
  const pending = pendingWorkspaceChange
  pendingWorkspaceChange = undefined
  if (!pending) {
    return
  }
  const activeBaseId = workspace.activeBaseId
  const activeTableId = workspace.activeTableId
  const baseMatches =
    pending.baseIds.size === 0 ||
    (activeBaseId !== null && pending.baseIds.has(activeBaseId))
  const tableMatches =
    pending.tableIds.size === 0 ||
    (activeTableId !== null && pending.tableIds.has(activeTableId))
  const relationTargetTableIds = new Set(
    workspace.fields
      .filter((field) => field.fieldType === 'relation' && field.definition.type === 'relation')
      .map((field) =>
        field.definition.type === 'relation' ? field.definition.config.targetTableId : ''
      )
  )
  const relationTargetAffected = [...pending.tableIds].some((tableId) =>
    relationTargetTableIds.has(tableId)
  )
  const recordsForActiveBase =
    pending.scopes.has('records') &&
    activeBaseId !== null &&
    (pending.baseIds.size === 0 || pending.baseIds.has(activeBaseId))

  let refreshed = false
  try {
    if (pending.scopes.has('backup') || pending.scopes.has('external')) {
      // Broad reconciliation can include inbound source-table changes, so refresh backlinks too.
      recordsStore.bumpRecordChangeGeneration()
      await workspace.loadBases({ silent: true })
      await workspace.refreshActiveSchema({ silent: true })
      await recordsStore.loadViews()
      await recordsStore.loadRecords({ silent: true })
      await trashStore.loadTrash({ silent: true })
      refreshed = true
    } else {
      if (recordsForActiveBase) {
        recordsStore.bumpRecordChangeGeneration()
      }
      if (pending.scopes.has('catalog')) {
        await workspace.loadBases({ silent: true })
        if (baseMatches) {
          await workspace.refreshActiveSchema({ silent: true })
          await recordsStore.loadViews()
          await recordsStore.loadRecords({ silent: true })
          refreshed = true
        }
      }
      if (pending.scopes.has('views') && tableMatches) {
        await recordsStore.loadViews()
        refreshed = true
      }
      if (pending.scopes.has('records') && (tableMatches || relationTargetAffected)) {
        await recordsStore.loadRecords({ silent: true })
        refreshed = true
      } else if (recordsForActiveBase) {
        refreshed = true
      }
      if (pending.scopes.has('trash') && baseMatches) {
        await trashStore.loadTrash({ silent: true })
        refreshed = true
      }
    }
  } catch (cause) {
    shellError.value = readableJimoErrorMessage(cause)
  }
  if (!refreshed) {
    return
  }
  const origin = dominantSyncOrigin(pending.origins)
  if (origin) {
    recordsStore.markSynced(origin)
  }
}

const trashCount = computed(() => trashStore.totalCount)
const recordsStore = useRecordsStore()
const currentViews = computed(() => recordsStore.views)

async function runAction(action: () => Promise<void>): Promise<void> {
  shellError.value = null
  try {
    await action()
  } catch (cause) {
    shellError.value = readableJimoErrorMessage(cause)
  }
}

async function initialize(): Promise<void> {
  await workspace.initialize()
  if (workspace.activeTableId) {
    await recordsStore.loadForActiveTable()
  }
  if (workspace.activeBaseId) {
    await trashStore.loadTrash()
  }
}

function startWorkspaceChangeSubscription(): void {
  const subscribeWorkspaceChanges = runtimeApi.subscribeWorkspaceChanges
  if (typeof subscribeWorkspaceChanges === 'function') {
    unsubscribeWorkspaceChanges = subscribeWorkspaceChanges.call(
      runtimeApi,
      onWorkspaceChanged
    )
  }
}

const anyModalOpen = computed(
  () =>
    commandVisible.value ||
    createBaseVisible.value ||
    createTableVisible.value ||
    renameTableVisible.value ||
    deleteTableVisible.value ||
    duplicateTableVisible.value ||
    settingsOverlayOpen.value
)

const isMacPlatform = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

/** One primary modifier per platform: Command on Mac, Control elsewhere. */
function isPrimaryModifier(event: KeyboardEvent): boolean {
  return isMacPlatform
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey
}

watch(
  () => workspace.settingsOpen,
  (open) => {
    if (!open) {
      settingsOverlayOpen.value = false
    }
  }
)

watch(
  () => workspace.activeSettingsSection,
  () => {
    settingsOverlayOpen.value = false
  }
)

/** Arco hides closed modals on a `.arco-modal-container` ancestor, not on the wrapper itself. */
function isEffectivelyVisible(element: HTMLElement): boolean {
  let node: HTMLElement | null = element
  while (node) {
    if (node.hidden) {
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

function hasOpenDialog(): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return false
  }
  const overlays = document.querySelectorAll<HTMLElement>(
    '[role="dialog"], [role="alertdialog"], .arco-modal-wrapper, .arco-drawer-wrapper'
  )
  return Array.from(overlays).some((element) => {
    if (element.getAttribute('aria-hidden') === 'true') {
      return false
    }
    if (element.classList.contains('arco-modal-wrapper')) {
      // The wrapper stays laid out during Arco's leave transition; the inner modal already hides.
      const dialog = element.querySelector<HTMLElement>('.arco-modal')
      return dialog ? isEffectivelyVisible(dialog) : false
    }
    return isEffectivelyVisible(element)
  })
}

function isActiveTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  if (target.isContentEditable) {
    return true
  }
  const tag = target.tagName
  if (tag === 'TEXTAREA') {
    return true
  }
  if (tag !== 'INPUT') {
    return false
  }
  const type = (target as HTMLInputElement).type
  return !['checkbox', 'radio', 'button', 'range', 'color'].includes(type)
}

function onGlobalKeydown(event: KeyboardEvent): void {
  if (isPrimaryModifier(event) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    commandVisible.value = true
    return
  }
  if (isPrimaryModifier(event) && event.key === ',') {
    event.preventDefault()
    if (workspace.settingsOpen) {
      workspace.closeSettings()
    } else {
      workspace.openSettings()
    }
    return
  }
  if (isPrimaryModifier(event) && event.key.toLowerCase() === 'b') {
    event.preventDefault()
    layout.toggleLeftVisible()
    return
  }
  if (isPrimaryModifier(event) && event.key === '\\') {
    event.preventDefault()
    inspector.toggle()
    return
  }
  if (
    event.key === 'Escape' &&
    workspace.settingsOpen &&
    !anyModalOpen.value &&
    !hasOpenDialog() &&
    !event.defaultPrevented &&
    !isActiveTextEntry(event.target)
  ) {
    workspace.closeSettings()
  }
}

function onWindowResize(): void {
  layout.handleViewportResize()
}

watch(
  () => inspector.visible,
  (visible) => layout.setRightVisible(visible),
  { immediate: true }
)

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown)
  window.addEventListener('resize', onWindowResize)
  // Subscribe only after the initial load: the LAN Web shell prompts for an access key while
  // fetching this data, so opening SSE afterwards avoids an avoidable first 401 pause.
  void (async () => {
    try {
      await initialize()
    } finally {
      startWorkspaceChangeSubscription()
    }
  })()
})

onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  window.removeEventListener('resize', onWindowResize)
  if (workspaceChangeTimer !== undefined) {
    clearTimeout(workspaceChangeTimer)
    workspaceChangeTimer = undefined
  }
  pendingWorkspaceChange = undefined
  unsubscribeWorkspaceChanges?.()
  unsubscribeWorkspaceChanges = undefined
})

function openCreateBase(): void {
  createBaseName.value = ''
  createBaseVisible.value = true
}

async function submitCreateBase(): Promise<void> {
  const name = createBaseName.value.trim()
  if (!name) {
    return
  }
  createBaseVisible.value = false
  await runAction(async () => {
    await workspace.createBase(name)
    notice.value = `Base「${name}」已创建`
  })
}

async function createSample(): Promise<void> {
  await runAction(async () => {
    await workspace.createSampleWorkspace()
    await recordsStore.loadForActiveTable()
    notice.value = '示例工作区已创建'
  })
}

function openCreateTable(): void {
  if (!workspace.activeBase) {
    return
  }
  createTableName.value = ''
  createTableVisible.value = true
}

async function submitCreateTable(): Promise<void> {
  const name = createTableName.value.trim()
  if (!name) {
    return
  }
  createTableVisible.value = false
  await workspace.createTable({ displayName: name })
}

function openRenameTable(table: CatalogTable): void {
  renamingTable.value = table
  renameTableDraft.value = table.displayName
  renameTableVisible.value = true
}

async function submitRenameTable(): Promise<void> {
  const name = renameTableDraft.value.trim()
  if (!name || !renamingTable.value) {
    return
  }
  renameTableVisible.value = false
  await workspace.renameTable(renamingTable.value.tableId, name)
}

function openDuplicateTable(table: CatalogTable): void {
  duplicateTableSource.value = table
  duplicateTableName.value = `${table.displayName} 副本`
  duplicateTableIncludeRecords.value = true
  duplicateTableError.value = null
  duplicateTableSubmitting.value = false
  duplicateTableVisible.value = true
}

function closeDuplicateTable(): void {
  duplicateTableVisible.value = false
  duplicateTableError.value = null
}

async function submitDuplicateTable(): Promise<boolean> {
  duplicateTableError.value = null
  const source = duplicateTableSource.value
  if (!source) {
    duplicateTableError.value = '源数据表不存在'
    return false
  }
  const name = duplicateTableName.value.trim()
  if (!name) {
    duplicateTableError.value = '数据表名称不能为空'
    return false
  }
  if (name.length > 120) {
    duplicateTableError.value = '数据表名称不能超过 120 个字符'
    return false
  }
  if (duplicateTableSubmitting.value) {
    return false
  }
  duplicateTableSubmitting.value = true
  try {
    const table = await workspace.duplicateTable(
      source.tableId,
      name,
      duplicateTableIncludeRecords.value
    )
    if (!table) {
      duplicateTableError.value = workspace.error ?? '复制数据表失败'
      return false
    }
    duplicateTableVisible.value = false
    notice.value = `数据表「${name}」已复制`
    return true
  } finally {
    duplicateTableSubmitting.value = false
  }
}

function askDeleteTable(table: CatalogTable): void {
  deletingTable.value = table
  deleteTableVisible.value = true
}

async function submitDeleteTable(): Promise<void> {
  if (!deletingTable.value) {
    return
  }
  const tableId = deletingTable.value.tableId
  deleteTableVisible.value = false
  await workspace.softDeleteTable(tableId)
  await trashStore.loadTrash()
  notice.value = '数据表已移入回收站'
}

// Settings awaits these and renders the real failure inline, so they must rethrow.
async function exportBackup(destination: string): Promise<void> {
  await runtimeApi.exportWorkspaceBackup(destination)
}

async function importBackup(source: string): Promise<void> {
  await runtimeApi.importWorkspaceBackup(source)
  await workspace.initialize()
}

async function exportBackupFromSidebar(destination: string): Promise<void> {
  await runAction(async () => {
    await exportBackup(destination)
    notice.value = `备份已导出：${destination}`
  })
}

async function importBackupFromSidebar(source: string): Promise<void> {
  await runAction(async () => {
    await importBackup(source)
    notice.value = '工作区已从备份恢复'
  })
}

async function onModuleChange(module: 'records' | 'trash'): Promise<void> {
  workspace.setModule(module)
  if (module === 'trash' && workspace.activeBaseId) {
    await trashStore.loadTrash()
  }
}

async function exportBackupFromTitlebar(): Promise<void> {
  if (typeof window !== 'undefined' && window.jimoDesktop) {
    const destination = await window.jimoDesktop.chooseBackupExportPath()
    if (destination) {
      await exportBackupFromSidebar(destination)
    }
    return
  }
  workspace.openSettings('storage')
}

async function importBackupFromTitlebar(): Promise<void> {
  if (typeof window !== 'undefined' && window.jimoDesktop) {
    const source = await window.jimoDesktop.chooseBackupImportPath()
    if (source) {
      await importBackupFromSidebar(source)
    }
    return
  }
  workspace.openSettings('storage')
}

function runDesktopWindowAction(action: 'reload' | 'devtools' | 'quit'): void {
  if (typeof window === 'undefined' || !window.jimoDesktop) {
    return
  }
  if (action === 'reload') {
    void window.jimoDesktop.reloadWindow()
  } else if (action === 'devtools') {
    void window.jimoDesktop.openDevTools()
  } else {
    void window.jimoDesktop.windowQuit()
  }
}

async function executeCommand(action: CommandPaletteAction): Promise<void> {
  switch (action.kind) {
    case 'select-base':
      workspace.closeSettings()
      await workspace.selectBase(action.baseId)
      return
    case 'select-table':
      workspace.closeSettings()
      workspace.setModule('records')
      workspace.selectTable(action.tableId)
      await recordsStore.loadForActiveTable()
      return
    case 'select-view':
      workspace.closeSettings()
      workspace.setModule('records')
      await recordsStore.loadForActiveTable()
      await recordsStore.applyView(action.viewId)
      return
    case 'new-base':
      workspace.closeSettings()
      openCreateBase()
      return
    case 'new-table':
      workspace.closeSettings()
      workspace.setModule('records')
      await nextTick()
      openCreateTable()
      return
    case 'new-record':
      workspace.closeSettings()
      workspace.setModule('records')
      await nextTick()
      recordsWorkspace.value?.openAddRecord()
      return
    case 'open-transfer':
      workspace.closeSettings()
      workspace.setModule('records')
      await nextTick()
      recordsWorkspace.value?.openTransfer()
      return
    case 'open-record':
      workspace.closeSettings()
      workspace.setModule('records')
      if (inspector.recordDirty && !inspector.visible) {
        inspector.show()
      }
      inspector.requestNavigateToLinkedRecord(action.tableId, action.recordId)
      return
    case 'open-settings':
      workspace.openSettings(action.section)
      return
    case 'module':
      workspace.closeSettings()
      await onModuleChange(action.module)
      return
    case 'theme':
      updateAppearance({ theme: action.theme })
      return
  }
}
</script>

<template>
  <div class="app-shell">
    <AppTitlebar
      :base-name="workspace.activeBase?.displayName ?? null"
      :table-name="workspace.activeTable?.displayName ?? null"
      :settings-open="workspace.settingsOpen"
      :left-sidebar-visible="layout.leftVisible"
      :inspector-visible="inspector.visible"
      :is-electron="isElectron"
      :is-mac="isMacPlatform"
      @toggle-left-sidebar="layout.toggleLeftVisible()"
      @toggle-inspector="inspector.toggle()"
      @new-base="openCreateBase"
      @open-settings="workspace.openSettings()"
      @open-command="commandVisible = true"
      @export-backup="exportBackupFromTitlebar"
      @import-backup="importBackupFromTitlebar"
      @reload="runDesktopWindowAction('reload')"
      @open-devtools="runDesktopWindowAction('devtools')"
      @quit="runDesktopWindowAction('quit')"
    />
    <div class="app-body">
    <SettingsView
      v-if="workspace.settingsOpen"
      :settings="settings"
      :light-presets="lightPresets"
      :dark-presets="darkPresets"
      :left-sidebar-style-vars="leftSidebarStyleVars"
      :update-appearance="updateAppearance"
      :runtime-status="workspace.runtimeStatus"
      :is-electron="isElectron"
      :active-section="workspace.activeSettingsSection"
      :export-backup="exportBackup"
      :import-backup="importBackup"
      @close="workspace.closeSettings()"
      @select-section="(section) => (workspace.activeSettingsSection = section)"
      @refreshed="(status) => (workspace.runtimeStatus = status)"
      @overlay-change="settingsOverlayOpen = $event"
    />

    <template v-else>
      <BaseSidebar
        v-if="layout.leftVisible"
        :width="layout.leftWidth"
        :bases="workspace.bases"
        :active-base-id="workspace.activeBaseId"
        :tables="workspace.tables"
        :active-table-id="workspace.activeTableId"
        :active-module="workspace.activeModule"
        :loading="workspace.schemaLoading"
        :runtime-status="workspace.runtimeStatus"
        :trash-count="trashCount"
        :is-electron="isElectron"
        :style="leftSidebarStyleVars"
        @select-base="workspace.selectBase"
        @create-base="(name) => runAction(() => workspace.createBase(name).then(() => undefined))"
        @rename-base="(input) => workspace.renameBase(input.baseId, input.displayName)"
        @delete-base="workspace.deleteBase"
        @export-backup="exportBackupFromSidebar"
        @import-backup="importBackupFromSidebar"
        @select-table="(tableId) => { workspace.setModule('records'); workspace.selectTable(tableId) }"
        @create-table="openCreateTable"
        @rename-table="openRenameTable"
        @duplicate-table="openDuplicateTable"
        @reorder-table="({ tableId, targetOrder }) => workspace.reorderTable(tableId, targetOrder)"
        @delete-table="askDeleteTable"
        @module-change="onModuleChange"
        @open-settings="workspace.openSettings"
        @open-command="commandVisible = true"
        @update:width="layout.setLeftWidth"
        @reset-width="layout.resetLeftWidth"
      />

      <main class="app-main">
        <div v-if="shellError || workspace.error" class="shell-banner error" role="alert">
          <span>{{ shellError ?? workspace.error }}</span>
          <button
            type="button"
            aria-label="关闭错误提示"
            @click="shellError = null; workspace.error = null"
          >
            ×
          </button>
        </div>
        <div v-if="notice" class="shell-banner success" role="status">
          <span>{{ notice }}</span>
          <button type="button" aria-label="关闭提示" @click="notice = null">×</button>
        </div>

        <div v-if="workspace.loading && workspace.bases.length === 0" class="app-loading">
          正在加载本地工作区…
        </div>
        <div v-else-if="workspace.bases.length === 0" class="empty-workspace">
          <div class="empty-card">
            <span class="empty-eyebrow">LOCAL-FIRST · SQLITE</span>
            <h1>创建你的第一个 Base</h1>
            <p>数据完全保存在本地 SQLite；随时可通过 MCP 或局域网 API 共享给 AI 智能体与团队。</p>
            <div class="empty-actions">
              <a-button type="primary" @click="openCreateBase">创建首个 Base</a-button>
              <a-button type="secondary" @click="createSample">一键创建示例表</a-button>
            </div>
          </div>
        </div>
        <div v-else-if="!workspace.activeTableId && workspace.activeModule === 'records'" class="empty-workspace">
          <div class="empty-card">
            <h2>当前 Base 还没有数据表</h2>
            <p>创建数据表并从字段开始搭建你的本地数据模型。</p>
            <a-button type="primary" @click="openCreateTable">+ 新建数据表</a-button>
          </div>
        </div>
        <RecordsWorkspaceView
          v-else-if="workspace.activeModule === 'records'"
          ref="recordsWorkspace"
        />
        <TrashWorkspaceView v-else />
      </main>

      <RightInspectorPane
        v-if="inspector.visible"
        :width="layout.rightWidth"
        @update:width="layout.setRightWidth"
        @reset-width="layout.resetRightWidth"
      />
    </template>
    </div>

    <CommandPaletteModal
      v-model:visible="commandVisible"
      :bases="workspace.bases"
      :tables="workspace.tables"
      :views="currentViews"
      :active-base-id="workspace.activeBaseId"
      :active-table-id="workspace.activeTableId"
      @execute="executeCommand"
    />

    <a-modal v-model:visible="createBaseVisible" title="创建首个 Base" :width="420" @ok="submitCreateBase">
      <a-input v-model="createBaseName" placeholder="例如：产品运营" aria-label="Base 名称" @press-enter="submitCreateBase" />
    </a-modal>
    <a-modal v-model:visible="createTableVisible" title="新建数据表" :width="420" @ok="submitCreateTable">
      <a-input v-model="createTableName" placeholder="例如：客户反馈" aria-label="数据表名称" @press-enter="submitCreateTable" />
    </a-modal>
    <a-modal v-model:visible="renameTableVisible" title="重命名数据表" :width="420" @ok="submitRenameTable">
      <a-input v-model="renameTableDraft" aria-label="数据表新名称" @press-enter="submitRenameTable" />
    </a-modal>
    <a-modal
      v-model:visible="deleteTableVisible"
      title="移入回收站"
      :width="420"
      ok-text="移入回收站"
      :ok-button-props="{ status: 'danger' }"
      @ok="submitDeleteTable"
    >
      将「{{ deletingTable?.displayName }}」移入回收站，随时可以恢复。
    </a-modal>
    <a-modal
      v-model:visible="duplicateTableVisible"
      title="复制数据表"
      :width="440"
      :ok-text="duplicateTableSubmitting ? '正在复制…' : '复制'"
      :ok-button-props="{ loading: duplicateTableSubmitting }"
      :on-before-ok="submitDuplicateTable"
      @cancel="closeDuplicateTable"
    >
      <div class="duplicate-table-form">
        <p class="duplicate-table-source">
          源数据表：{{ duplicateTableSource?.displayName }}
        </p>
        <label class="duplicate-table-field">
          <span class="duplicate-table-label">新数据表名称</span>
          <a-input
            v-model="duplicateTableName"
            aria-label="新数据表名称"
            placeholder="请输入新数据表名称"
          />
        </label>
        <label class="duplicate-table-checkbox">
          <input v-model="duplicateTableIncludeRecords" type="checkbox" />
          <span>同时复制表内记录</span>
        </label>
        <p v-if="duplicateTableError" class="duplicate-table-error" role="alert">
          {{ duplicateTableError }}
        </p>
      </div>
    </a-modal>
    <ImageLightboxModal />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  height: 100vh;
  flex-direction: column;
  overflow: hidden;
  background: var(--background);
  color: var(--foreground);
}

.app-body {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.app-main {
  display: flex;
  flex: 1;
  min-width: 360px;
  min-height: 0;
  flex-direction: column;
  background: var(--background);
}

.shell-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jt-space-2);
  padding: 6px var(--jt-workspace-inline-padding);
  border-bottom: 1px solid var(--border);
  font-size: 12px;
}

.shell-banner.error {
  background: color-mix(in srgb, var(--destructive) 10%, var(--background));
  color: var(--destructive);
}

.shell-banner.success {
  background: color-mix(in srgb, var(--status-success) 10%, var(--background));
  color: var(--status-success);
}

.shell-banner button {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.app-loading {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  color: var(--muted-foreground);
  font-size: 12px;
}

.empty-workspace {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  padding: var(--jt-space-6);
  background: var(--background);
}

.empty-card {
  max-width: 520px;
  padding: var(--jt-space-6);
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-lg);
  background: var(--card);
  color: var(--card-foreground);
}

.empty-eyebrow {
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 10px;
  letter-spacing: 0.12em;
}

.empty-card h1,
.empty-card h2 {
  margin: var(--jt-space-2) 0 0;
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.empty-card p {
  margin: var(--jt-space-2) 0 0;
  color: var(--muted-foreground);
  font-size: 12px;
  line-height: 1.7;
}

.empty-actions {
  display: flex;
  gap: var(--jt-space-2);
  margin-top: var(--jt-space-4);
}

.duplicate-table-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.duplicate-table-source {
  margin: 0;
  color: var(--muted-foreground);
  font-size: 12px;
}

.duplicate-table-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.duplicate-table-label {
  color: var(--foreground);
  font-size: 12px;
}

.duplicate-table-checkbox {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--foreground);
  font-size: 12px;
  cursor: pointer;
}

.duplicate-table-error {
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--jt-danger-border);
  border-radius: var(--jt-radius-sm);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
  font-size: 11px;
  line-height: 1.5;
}
</style>
