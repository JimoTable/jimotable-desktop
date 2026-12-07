<script setup lang="ts">
import { computed, ref } from 'vue'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import { readableJimoErrorMessage } from '../../api/jimo-error-message'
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
</style>
