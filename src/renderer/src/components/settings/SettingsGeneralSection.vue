<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import type { AppearanceSettings } from '@shared/appearance/appearance-settings-types'
import type {
  RuntimeStatusSnapshot,
  UpdateLocalAccessConfigInput,
} from '@shared/runtime-config/access-config-types'
import { readableJimoErrorMessage } from '../../api/jimo-error-message'
import { runtimeApi } from '../../api/runtime-transport'
import SettingsGroup from './SettingsGroup.vue'
import SettingsRow from './SettingsRow.vue'

const props = defineProps<{
  runtimeStatus: RuntimeStatusSnapshot | null
  isElectron: boolean
  settings: AppearanceSettings
  updateAppearance: (patch: Partial<AppearanceSettings>) => void
  exportBackup: (destination: string) => Promise<void>
  importBackup: (source: string) => Promise<void>
}>()

const emit = defineEmits<{
  refreshed: [status: RuntimeStatusSnapshot]
  'overlay-change': [open: boolean]
}>()

const busy = ref(false)
const backupBusy = ref(false)
const backupBusyMode = ref<'export' | 'import' | null>(null)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const backupVisible = ref(false)
const backupMode = ref<'export' | 'import'>('export')
const backupPath = ref('')

watch(backupVisible, (open) => emit('overlay-change', open))

onUnmounted(() => {
  // Leaving the section while the dialog is open must not leave the parent guard stuck.
  emit('overlay-change', false)
})

const remoteView = computed(
  () => props.runtimeStatus !== null && props.runtimeStatus.userDataDir === ''
)
const trayKeepAlive = computed(() => props.runtimeStatus?.accessConfig.trayKeepAlive === true)
const isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

const shortcutRows: ReadonlyArray<{ label: string; keys: string }> = [
  { label: '命令面板与跨表搜索', keys: isMac ? '⌘K' : 'Ctrl+K' },
  { label: '打开设置', keys: isMac ? '⌘,' : 'Ctrl+,' },
  { label: '切换右侧检查器', keys: isMac ? '⌘\\' : 'Ctrl+\\' },
  { label: '复制 / 粘贴单元格', keys: isMac ? '⌘C / ⌘V' : 'Ctrl/Cmd+C / V' },
  { label: '撤销编辑', keys: isMac ? '⌘Z' : 'Ctrl/Cmd+Z' },
  { label: '保存记录', keys: isMac ? '⌘S' : 'Ctrl+S' },
  { label: '清空单元格', keys: 'Delete / Backspace' },
  { label: '编辑态切换列', keys: 'Tab / Shift+Tab' },
  { label: '连续多选行', keys: 'Shift+Click' },
  { label: '表格与弹窗', keys: '方向键 / Enter / Space / Esc' },
]

async function updateConfig(patch: UpdateLocalAccessConfigInput): Promise<boolean> {
  if (remoteView.value) {
    return false
  }
  busy.value = true
  error.value = null
  try {
    const status = await runtimeApi.updateAccessConfig(patch)
    emit('refreshed', status)
    return true
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
    return false
  } finally {
    busy.value = false
  }
}

async function onTrayChange(value: boolean | string | number): Promise<void> {
  const ok = await updateConfig({ trayKeepAlive: Boolean(value) })
  if (ok) {
    notice.value = value ? '已开启托盘常驻' : '关闭窗口后将退出客户端'
  }
}

function onShowTemplatesEntryChange(value: boolean | string | number): void {
  props.updateAppearance({ showSidebarTemplatesEntry: Boolean(value) })
}

async function runBackup(mode: 'export' | 'import', destination: string): Promise<boolean> {
  if (remoteView.value || backupBusy.value) {
    return false
  }
  backupBusy.value = true
  backupBusyMode.value = mode
  error.value = null
  notice.value = null
  try {
    if (mode === 'export') {
      await props.exportBackup(destination)
      notice.value = `备份已导出：${destination}`
    } else {
      await props.importBackup(destination)
      notice.value = '工作区已从备份恢复'
    }
    return true
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
    return false
  } finally {
    backupBusy.value = false
    backupBusyMode.value = null
  }
}

async function startBackup(mode: 'export' | 'import'): Promise<void> {
  if (remoteView.value || backupBusy.value) {
    return
  }
  error.value = null
  notice.value = null
  if (props.isElectron && typeof window !== 'undefined' && window.jimoDesktop) {
    try {
      const chosen =
        mode === 'export'
          ? await window.jimoDesktop.chooseBackupExportPath()
          : await window.jimoDesktop.chooseBackupImportPath()
      if (chosen) {
        await runBackup(mode, chosen)
      }
      return
    } catch {
      // Fall through to the inline path fallback below.
    }
  }
  backupMode.value = mode
  backupPath.value = ''
  backupVisible.value = true
}

/** Arco Modal veto hook: an empty path or a backend failure keeps the dialog open. */
async function handleBackupBeforeOk(): Promise<boolean> {
  const path = backupPath.value.trim()
  if (!path) {
    error.value = '请输入备份文件路径'
    return false
  }
  return await runBackup(backupMode.value, path)
}

async function submitBackupFromEnter(): Promise<void> {
  if (await handleBackupBeforeOk()) {
    backupVisible.value = false
  }
}

function backupButtonLabel(mode: 'export' | 'import', idle: string): string {
  return backupBusy.value && backupBusyMode.value === mode ? '处理中…' : idle
}
</script>

<template>
  <p v-if="remoteView" class="section-banner warning" role="status">
    当前通过局域网访问，桌面行为与备份操作仅允许在本机客户端中调整。
  </p>
  <p v-if="error" class="section-banner error" role="alert">{{ error }}</p>
  <p v-if="notice" class="section-banner success" role="status">{{ notice }}</p>

  <SettingsGroup
    group-id="settings-group-desktop"
    title="桌面行为"
    description="控制 Electron 主进程在关闭窗口后的存活方式"
  >
    <SettingsRow
      row-id="setting-tray-keep-alive"
      label="关闭窗口时最小化到系统托盘"
      description="保持后台服务与 MCP 端点持续可用"
    >
      <template #control>
        <a-switch
          :model-value="trayKeepAlive"
          :loading="busy"
          :disabled="remoteView || busy"
          aria-label="关闭窗口时最小化到系统托盘"
          @change="onTrayChange"
        />
      </template>
    </SettingsRow>
  </SettingsGroup>

  <SettingsGroup
    group-id="settings-group-navigation"
    title="工作区导航"
    description="控制左侧菜单栏中工作区模块入口的显示"
  >
    <SettingsRow
      row-id="setting-sidebar-templates-entry"
      label="在左侧菜单栏显示模板库入口"
      description="关闭后仅隐藏左侧菜单栏中的模板库入口，新建 Base 时仍可选择内置场景模板"
    >
      <template #control>
        <a-switch
          :model-value="settings.showSidebarTemplatesEntry"
          aria-label="在左侧菜单栏显示模板库入口"
          @change="onShowTemplatesEntryChange"
        />
      </template>
    </SettingsRow>
  </SettingsGroup>

  <SettingsGroup
    group-id="settings-group-backup"
    title="工作区备份"
    description="导出独立的 SQLite 快照，或从快照恢复当前工作区"
  >
    <SettingsRow
      row-id="setting-export-backup"
      label="导出工作区备份"
      description="生成 .jimo.sqlite 快照文件，可随时归档或迁移"
    >
      <template #control>
        <button
          type="button"
          class="settings-action"
          :disabled="remoteView || backupBusy || busy"
          @click="startBackup('export')"
        >
          {{ backupButtonLabel('export', '导出备份') }}
        </button>
      </template>
    </SettingsRow>

    <SettingsRow
      row-id="setting-import-backup"
      label="从备份恢复"
      description="恢复前会自动保留一份安全回滚副本"
    >
      <template #control>
        <button
          type="button"
          class="settings-action"
          :disabled="remoteView || backupBusy || busy"
          @click="startBackup('import')"
        >
          {{ backupButtonLabel('import', '选择备份文件') }}
        </button>
      </template>
    </SettingsRow>
  </SettingsGroup>

  <SettingsGroup
    group-id="settings-group-shortcuts"
    title="键盘快捷键"
    description="只读速查表，与当前平台的实际绑定一致"
  >
    <SettingsRow
      v-for="(row, index) in shortcutRows"
      :key="row.label"
      :row-id="`setting-shortcut-${index}`"
      :label="row.label"
    >
      <template #control>
        <kbd class="shortcut-key">{{ row.keys }}</kbd>
      </template>
    </SettingsRow>
  </SettingsGroup>

  <a-modal
    v-model:visible="backupVisible"
    :title="backupMode === 'export' ? '导出工作区备份' : '从备份恢复'"
    :width="480"
    :on-before-ok="handleBackupBeforeOk"
  >
    <a-input
      v-model="backupPath"
      class="backup-path-input"
      placeholder="/path/to/workspace.jimo.sqlite"
      aria-label="备份文件路径"
      @press-enter="submitBackupFromEnter"
    />
    <p class="backup-hint">
      {{
        backupMode === 'export'
          ? '写入 SQLite 独立快照文件。'
          : '恢复会替换当前工作区，并保留安全回滚副本。'
      }}
    </p>
    <p v-if="error" class="backup-error">{{ error }}</p>
  </a-modal>
</template>

<style scoped>
.section-banner {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  font-size: 12px;
  line-height: 1.5;
}

.section-banner.warning {
  border-color: var(--jt-warning-border);
  background: var(--jt-warning-bg);
  color: var(--jt-warning-strong);
}

.section-banner.error {
  border-color: var(--jt-danger-border);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
}

.section-banner.success {
  border-color: color-mix(in srgb, var(--status-success) 25%, transparent);
  background: var(--jt-success-bg);
  color: var(--jt-success-strong);
}

.settings-action {
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.settings-action:hover:not(:disabled),
.settings-action:focus-visible:not(:disabled) {
  background: var(--accent);
  outline: none;
}

.settings-action:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.settings-action:disabled {
  color: var(--muted-foreground);
  cursor: not-allowed;
}

.shortcut-key {
  padding: 2px 7px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--muted);
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 10.5px;
  white-space: nowrap;
}

.backup-path-input {
  width: 100%;
}

.backup-hint {
  margin: 8px 0 0;
  color: var(--muted-foreground);
  font-size: 12px;
  line-height: 1.6;
}

.backup-error {
  margin: 8px 0 0;
  color: var(--destructive);
  font-size: 12px;
}
</style>
