<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import { readableJimoErrorMessage } from '../../api/jimo-error-message'
import { runtimeApi } from '../../api/runtime-transport'
import SettingsGroup from './SettingsGroup.vue'
import SettingsRow from './SettingsRow.vue'
import { copyTextToClipboard } from './settings-clipboard'

const props = defineProps<{
  runtimeStatus: RuntimeStatusSnapshot | null
  isElectron: boolean
}>()

const emit = defineEmits<{ refreshed: [status: RuntimeStatusSnapshot] }>()

const portDraft = ref(String(props.runtimeStatus?.httpPort ?? ''))
const busy = ref(false)
const portBusy = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)

const remoteView = computed(
  () => props.runtimeStatus !== null && props.runtimeStatus.userDataDir === ''
)
// Browser workbenches cannot survive an origin change, so port rebinding is desktop-only IPC.
const canEditPort = computed(() => props.isElectron && !remoteView.value)
const lanEnabled = computed(() => props.runtimeStatus?.accessConfig.lanEnabled === true)
const keyEnabled = computed(() => props.runtimeStatus?.accessConfig.lanAccessKeyEnabled !== false)
const accessKey = computed(() => props.runtimeStatus?.accessConfig.lanAccessKey ?? '')
const restApiUrl = computed(() => `${props.runtimeStatus?.loopbackApiUrl ?? ''}/api/v1`)
const openApiUrl = computed(() => props.runtimeStatus?.openApiUrl ?? '')
const lanWorkbenchUrl = computed(() => {
  const status = props.runtimeStatus
  if (!status) {
    return ''
  }
  return (
    status.lanApiUrls[0] ??
    `http://${status.lanIpv4Addresses[0] ?? status.bindHost}:${status.httpPort}`
  )
})

watch(
  () => props.runtimeStatus?.httpPort,
  (port) => {
    if (typeof port === 'number') {
      portDraft.value = String(port)
    }
  }
)

async function copyValue(value: string, label: string): Promise<void> {
  const copied = await copyTextToClipboard(value)
  if (copied) {
    notice.value = `${label}已复制`
  } else {
    error.value = '浏览器未授权剪贴板访问，请手动选择复制'
  }
}

async function applyPort(): Promise<void> {
  if (portBusy.value || !canEditPort.value) {
    return
  }
  const trimmed = portDraft.value.trim()
  const port = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    error.value = '端口必须是 1024 – 65535 之间的整数'
    return
  }
  portBusy.value = true
  error.value = null
  try {
    const status = await runtimeApi.updateAccessConfig({ httpPort: port })
    emit('refreshed', status)
    portDraft.value = String(status.httpPort)
    notice.value = `监听端口已切换为 ${status.httpPort}`
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
    portDraft.value = String(props.runtimeStatus?.httpPort ?? port)
  } finally {
    portBusy.value = false
  }
}

async function toggleLan(value: boolean | string | number): Promise<void> {
  if (remoteView.value) {
    return
  }
  busy.value = true
  error.value = null
  try {
    const status = await runtimeApi.updateAccessConfig({ lanEnabled: Boolean(value) })
    emit('refreshed', status)
    notice.value = value ? '局域网访问已开启' : '已恢复仅本机访问'
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function toggleAccessKey(value: boolean | string | number): Promise<void> {
  if (remoteView.value) {
    return
  }
  busy.value = true
  error.value = null
  try {
    const status = await runtimeApi.updateAccessConfig({ lanAccessKeyEnabled: Boolean(value) })
    emit('refreshed', status)
    notice.value = value ? '访问口令保护已开启' : '访问口令保护已关闭'
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function regenerateKey(): Promise<void> {
  if (remoteView.value) {
    return
  }
  busy.value = true
  error.value = null
  try {
    emit('refreshed', await runtimeApi.updateAccessConfig({ regenerateAccessKey: true }))
    notice.value = '访问口令已重新生成'
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <p v-if="remoteView" class="section-banner warning" role="status">
    当前通过局域网访问，端口与安全开关仅允许在本机客户端中调整。
  </p>
  <p v-if="error" class="section-banner error" role="alert">{{ error }}</p>
  <p v-if="notice" class="section-banner success" role="status">{{ notice }}</p>

  <SettingsGroup
    group-id="settings-group-http"
    title="本地 HTTP 服务"
    description="默认监听 127.0.0.1，端口被占用时会自动回滚到原端口"
  >
    <SettingsRow
      row-id="setting-http-port"
      label="监听端口"
      :description="
        canEditPort
          ? '端口范围 1024 – 65535，应用后立即生效'
          : '当前为浏览器工作台，监听端口只能在本机桌面客户端中修改。'
      "
    >
      <template #control>
        <template v-if="canEditPort">
          <input
            :value="portDraft"
            type="number"
            class="port-input"
            min="1024"
            max="65535"
            :disabled="portBusy"
            aria-label="监听端口"
            @input="portDraft = ($event.target as HTMLInputElement).value"
            @keydown.enter.prevent="applyPort"
          />
          <button
            type="button"
            class="settings-action"
            :disabled="portBusy"
            aria-label="应用端口"
            @click="applyPort"
          >
            {{ portBusy ? '应用中…' : '应用端口' }}
          </button>
        </template>
        <code v-else class="port-readonly" data-testid="port-readonly">
          {{ runtimeStatus?.httpPort ?? '—' }}
        </code>
      </template>
    </SettingsRow>
  </SettingsGroup>

  <SettingsGroup
    group-id="settings-group-lan"
    title="局域网共享与访问保护"
    description="开启后同一局域网的设备可访问 Web 工作台与 REST API"
  >
    <SettingsRow
      row-id="setting-lan-enabled"
      label="允许局域网设备访问（0.0.0.0）"
      description="关闭时仅本机回环地址可访问"
    >
      <template #control>
        <a-switch
          :model-value="lanEnabled"
          :loading="busy"
          :disabled="remoteView || busy"
          aria-label="允许局域网设备访问"
          @change="toggleLan"
        />
      </template>
    </SettingsRow>

    <template v-if="lanEnabled">
      <SettingsRow
        row-id="setting-lan-access-key"
        label="启用静态访问口令（Access Key）"
        description="非回环请求必须携带 X-Jimo-Access-Key"
      >
        <template #control>
          <a-switch
            :model-value="keyEnabled"
            :loading="busy"
            :disabled="remoteView || busy"
            aria-label="启用访问口令保护"
            @change="toggleAccessKey"
          />
        </template>
      </SettingsRow>

      <div v-if="!keyEnabled" class="key-warning" role="status" data-settings-row>
        当前局域网内任何设备均可免密读写数据，建议立即重新启用访问口令。
      </div>

      <div v-else class="key-row" data-settings-row>
        <code class="key-value">{{ accessKey || '仅在回环视图可见' }}</code>
        <button
          type="button"
          class="settings-action"
          aria-label="复制访问口令"
          @click="copyValue(accessKey, '访问口令')"
        >
          复制
        </button>
        <button
          type="button"
          class="settings-action"
          :disabled="remoteView || busy"
          aria-label="重新生成访问口令"
          @click="regenerateKey"
        >
          重新生成
        </button>
      </div>

      <div class="key-address-row" data-settings-row>
        <span class="settings-detail"> 局域网工作台：{{ lanWorkbenchUrl }} </span>
      </div>
    </template>
  </SettingsGroup>

  <SettingsGroup
    group-id="settings-group-quick-links"
    title="快捷访问地址"
    description="可直连 Dify、脚本或浏览器的本地与局域网地址"
  >
    <SettingsRow row-id="setting-quick-links-rest" label="REST API 根地址">
      <template #control>
        <code class="link-value">{{ restApiUrl }}</code>
        <button
          type="button"
          class="settings-action"
          aria-label="复制 REST API 地址"
          @click="copyValue(restApiUrl, 'REST 地址')"
        >
          复制
        </button>
      </template>
    </SettingsRow>

    <SettingsRow row-id="setting-quick-links-openapi" label="OpenAPI 3.1 JSON">
      <template #control>
        <code class="link-value">{{ openApiUrl }}</code>
        <button
          type="button"
          class="settings-action"
          aria-label="复制 OpenAPI 地址"
          @click="copyValue(openApiUrl, 'OpenAPI 地址')"
        >
          复制
        </button>
      </template>
    </SettingsRow>

    <SettingsRow
      row-id="setting-quick-links-lan"
      label="局域网工作台地址"
      :description="lanEnabled ? undefined : '开启局域网后可用'"
    >
      <template #control>
        <code class="link-value">{{ lanEnabled ? lanWorkbenchUrl : '—' }}</code>
        <button
          type="button"
          class="settings-action"
          :disabled="!lanEnabled"
          aria-label="复制局域网工作台地址"
          @click="copyValue(lanWorkbenchUrl, '工作台地址')"
        >
          复制
        </button>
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

.port-input {
  box-sizing: border-box;
  width: 96px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--input);
  border-radius: var(--jt-radius-md);
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.port-readonly {
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--code-surface);
  color: var(--code-foreground);
  font-family: var(--jt-font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.port-input:disabled {
  color: var(--muted-foreground);
  cursor: not-allowed;
}

.port-input:focus-visible,
.settings-action:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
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
  white-space: nowrap;
  cursor: pointer;
}

.settings-action:hover:not(:disabled) {
  background: var(--accent);
}

.settings-action:disabled {
  color: var(--muted-foreground);
  cursor: not-allowed;
}

.key-warning {
  margin: 0;
  padding: 8px 0;
  color: var(--jt-warning-strong);
  font-size: 12px;
  line-height: 1.5;
}

.key-row,
.key-address-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-block: 9px;
}

.key-value {
  min-width: 0;
  flex: 1 1 160px;
  overflow: hidden;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--code-surface);
  color: var(--code-foreground);
  font-family: var(--jt-font-mono);
  font-size: 11px;
  letter-spacing: 0.08em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.link-value {
  max-width: 320px;
  overflow: hidden;
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
