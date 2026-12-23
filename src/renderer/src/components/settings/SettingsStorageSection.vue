<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import type {
  RuntimeStatusSnapshot,
  WorkspaceStorageStats
} from '@shared/runtime-config/access-config-types'
import { readableJimoErrorMessage } from '../../api/jimo-error-message'
import { runtimeApi } from '../../api/runtime-transport'
import UiIcon from '../UiIcon.vue'
import SettingsGroup from './SettingsGroup.vue'
import SettingsRow from './SettingsRow.vue'
import { copyTextToClipboard } from './settings-clipboard'

const props = defineProps<{
  runtimeStatus: RuntimeStatusSnapshot | null
  isElectron: boolean
}>()

const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const stats = ref<WorkspaceStorageStats | null>(null)
const loading = ref(false)
const cleaning = ref(false)
const vacuuming = ref(false)

let requestToken = 0
let unmounted = false

const busy = computed(() => loading.value || cleaning.value || vacuuming.value)
const remoteView = computed(
  () => props.runtimeStatus !== null && props.runtimeStatus.userDataDir === ''
)
const localActive = computed(
  () => props.runtimeStatus !== null && !remoteView.value
)

const dataDirectory = computed(() => props.runtimeStatus?.userDataDir ?? '')
const sqlitePath = computed(() => props.runtimeStatus?.sqlitePath ?? '')
const attachmentsDirectory = computed(() => props.runtimeStatus?.attachmentsDir ?? '')
const listenAddress = computed(() => {
  const status = props.runtimeStatus
  return status ? `${status.bindHost}:${status.httpPort}` : ''
})
const canOpenDataDirectory = computed(
  () =>
    props.isElectron &&
    typeof window !== 'undefined' &&
    Boolean(window.jimoDesktop?.openDataDirectory)
)

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B'
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  if (unitIndex === 0) {
    return `${Math.round(value)} B`
  }
  return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[unitIndex]}`
}

async function loadStats(): Promise<void> {
  if (remoteView.value || props.runtimeStatus === null) {
    return
  }
  const token = ++requestToken
  loading.value = true
  try {
    const result = await runtimeApi.getStorageStats()
    if (unmounted || token !== requestToken) {
      return
    }
    stats.value = result
    error.value = null
  } catch (cause) {
    if (unmounted || token !== requestToken) {
      return
    }
    error.value = readableJimoErrorMessage(cause)
  } finally {
    if (!unmounted && token === requestToken) {
      loading.value = false
    }
  }
}

watch(
  localActive,
  (isLocal) => {
    if (isLocal) {
      void loadStats()
    } else {
      requestToken += 1
      stats.value = null
      loading.value = false
    }
  },
  { immediate: true }
)

onUnmounted(() => {
  unmounted = true
  requestToken += 1
})

async function refreshStats(): Promise<void> {
  notice.value = null
  await loadStats()
}

async function cleanupOrphans(): Promise<void> {
  if (
    remoteView.value ||
    busy.value ||
    !stats.value ||
    stats.value.orphanAttachmentCount === 0
  ) {
    return
  }
  cleaning.value = true
  error.value = null
  notice.value = null
  try {
    const result = await runtimeApi.cleanupStorage({ purgeOrphanAttachments: true })
    if (unmounted) {
      return
    }
    notice.value =
      `已清理 ${result.purgedAttachmentCount} 个孤儿附件，释放 ${formatBytes(result.reclaimedAttachmentBytes)}` +
      `（数据库 ${formatBytes(result.sqliteBytesBefore)} → ${formatBytes(result.sqliteBytesAfter)}）`
    await loadStats()
  } catch (cause) {
    if (!unmounted) {
      error.value = readableJimoErrorMessage(cause)
    }
  } finally {
    if (!unmounted) {
      cleaning.value = false
    }
  }
}

async function vacuumDatabase(): Promise<void> {
  if (remoteView.value || busy.value || !stats.value) {
    return
  }
  vacuuming.value = true
  error.value = null
  notice.value = null
  try {
    const result = await runtimeApi.cleanupStorage({ vacuum: true })
    if (unmounted) {
      return
    }
    notice.value = `数据库已压缩：${formatBytes(result.sqliteBytesBefore)} → ${formatBytes(result.sqliteBytesAfter)}`
    await loadStats()
  } catch (cause) {
    if (!unmounted) {
      error.value = readableJimoErrorMessage(cause)
    }
  } finally {
    if (!unmounted) {
      vacuuming.value = false
    }
  }
}

async function copyValue(value: string, label: string): Promise<void> {
  const copied = await copyTextToClipboard(value)
  if (copied) {
    notice.value = `${label}已复制`
  } else {
    error.value = '浏览器未授权剪贴板访问，请手动选择复制'
  }
}

async function openDataDirectory(): Promise<void> {
  if (!canOpenDataDirectory.value) {
    return
  }
  try {
    const result = await window.jimoDesktop!.openDataDirectory()
    if (result) {
      error.value = result
    } else {
      notice.value = '已打开本地数据目录'
    }
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
  }
}
</script>

<template>
  <p v-if="remoteView" class="section-banner warning" role="status">
    当前通过局域网访问，空间占用与维护仅允许在本机客户端中执行。
  </p>
  <p v-if="error" class="section-banner error" role="alert">{{ error }}</p>
  <p v-if="notice" class="section-banner success" role="status">{{ notice }}</p>

  <SettingsGroup
    group-id="settings-group-paths"
    title="本地存储路径"
    description="所有数据都保存在本机 SQLite 与附件目录中，可随时备份迁移"
  >
    <SettingsRow
      row-id="setting-data-directory"
      label="本地数据目录"
      description="客户端配置、日志与数据库所在的根目录"
    >
      <template #control>
        <code class="path-value">{{ dataDirectory || '局域网请求已脱敏' }}</code>
        <button
          type="button"
          class="settings-action"
          :disabled="!dataDirectory"
          aria-label="复制本地数据目录"
          @click="copyValue(dataDirectory, '数据目录')"
        >
          <UiIcon name="copy" :size="12" />
          复制
        </button>
        <button
          v-if="canOpenDataDirectory"
          type="button"
          class="settings-action"
          :disabled="!dataDirectory"
          aria-label="打开本地数据目录"
          @click="openDataDirectory"
        >
          <UiIcon name="folder-open" :size="12" />
          打开目录
        </button>
      </template>
    </SettingsRow>

    <SettingsRow
      row-id="setting-sqlite-path"
      label="SQLite 数据库文件"
      description="工作区 Base、数据表与记录的唯一持久化文件"
    >
      <template #control>
        <code class="path-value">{{ sqlitePath || '—' }}</code>
        <button
          type="button"
          class="settings-action"
          :disabled="!sqlitePath"
          aria-label="复制 SQLite 数据库路径"
          @click="copyValue(sqlitePath, '数据库路径')"
        >
          <UiIcon name="copy" :size="12" />
          复制
        </button>
      </template>
    </SettingsRow>

    <SettingsRow
      row-id="setting-attachments-directory"
      label="本地附件目录"
      description="文件字段与导入附件存放的位置"
    >
      <template #control>
        <code class="path-value">{{ attachmentsDirectory || '—' }}</code>
        <button
          type="button"
          class="settings-action"
          :disabled="!attachmentsDirectory"
          aria-label="复制本地附件目录"
          @click="copyValue(attachmentsDirectory, '附件目录')"
        >
          <UiIcon name="copy" :size="12" />
          复制
        </button>
      </template>
    </SettingsRow>
  </SettingsGroup>

  <SettingsGroup
    group-id="settings-group-storage-maintenance"
    title="空间占用与维护"
    description="查看 SQLite 与本地附件占用，清理孤儿附件并压缩数据库"
  >
    <SettingsRow
      row-id="setting-storage-sqlite-size"
      label="SQLite 数据库"
      description="主数据库文件与 WAL 日志占用"
    >
      <template #control>
        <span v-if="stats" class="storage-metric">
          {{ formatBytes(stats.sqliteBytes) }}
          <span v-if="stats.walBytes > 0" class="storage-metric-secondary">
            · WAL: {{ formatBytes(stats.walBytes) }}
          </span>
        </span>
        <span v-else class="storage-metric">—</span>
      </template>
    </SettingsRow>
    <SettingsRow
      row-id="setting-storage-attachments-size"
      label="本地附件"
      description="附件目录中已登记的文件数量与总大小"
    >
      <template #control>
        <span v-if="stats" class="storage-metric">
          {{ stats.attachmentCount }} 个文件 · {{ formatBytes(stats.attachmentBytes) }}
        </span>
        <span v-else class="storage-metric">—</span>
      </template>
    </SettingsRow>
    <SettingsRow
      row-id="setting-storage-orphan-attachments"
      label="孤儿附件"
      :description="
        stats && stats.protectedPendingAttachmentCount > 0
          ? `另有 ${stats.protectedPendingAttachmentCount} 个刚上传的附件处于 ${stats.orphanGraceMinutes} 分钟保护期内，暂不清理`
          : '超过保护期且未被任何记录引用的本地附件'
      "
    >
      <template #control>
        <span v-if="stats" class="storage-metric">
          {{ stats.orphanAttachmentCount }} 个可清理（{{ formatBytes(stats.orphanAttachmentBytes) }}）
        </span>
        <span v-else class="storage-metric">—</span>
      </template>
    </SettingsRow>
    <SettingsRow
      row-id="setting-storage-maintenance-actions"
      label="存储维护"
      description="清理孤儿附件仅删除超过保护期且未被引用的文件；压缩数据库会回收空闲页"
    >
      <template #control>
        <button
          type="button"
          class="settings-action"
          :disabled="busy || remoteView || runtimeStatus === null"
          aria-label="刷新存储统计"
          @click="refreshStats"
        >
          刷新统计
        </button>
        <button
          type="button"
          class="settings-action"
          :disabled="
            busy ||
            remoteView ||
            !stats ||
            stats.orphanAttachmentCount === 0
          "
          aria-label="清理孤儿附件"
          @click="cleanupOrphans"
        >
          清理孤儿附件
        </button>
        <button
          type="button"
          class="settings-action"
          :disabled="busy || remoteView || !stats"
          aria-label="压缩数据库（VACUUM）"
          @click="vacuumDatabase"
        >
          压缩数据库（VACUUM）
        </button>
      </template>
    </SettingsRow>
  </SettingsGroup>

  <SettingsGroup
    group-id="settings-group-runtime"
    title="运行环境"
    description="用于排查连接与版本问题的只读信息"
  >
    <SettingsRow row-id="setting-runtime-version" label="客户端版本">
      <template #control>
        <span class="runtime-value">{{ runtimeStatus?.version ?? '—' }}</span>
      </template>
    </SettingsRow>
    <SettingsRow row-id="setting-runtime-pid" label="后台进程 PID">
      <template #control>
        <span class="runtime-value">{{ runtimeStatus?.pid ?? '—' }}</span>
      </template>
    </SettingsRow>
    <SettingsRow row-id="setting-runtime-address" label="绑定监听地址">
      <template #control>
        <span class="runtime-value">{{ listenAddress || '—' }}</span>
      </template>
    </SettingsRow>
  </SettingsGroup>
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

.section-banner.warning {
  border-color: var(--jt-warning-border);
  background: var(--jt-warning-bg);
  color: var(--jt-warning-strong);
}

.path-value {
  max-width: 320px;
  overflow: hidden;
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-action {
  display: inline-flex;
  height: 28px;
  align-items: center;
  gap: 5px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  white-space: nowrap;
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

.runtime-value {
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.storage-metric {
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.storage-metric-secondary {
  color: var(--jt-text-muted);
}
</style>
