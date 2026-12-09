<script setup lang="ts">
import { computed, ref } from 'vue'
import type {
  DetectedMcpClientStatus,
  McpClientAgentId,
  McpTransportMode,
  RuntimeStatusSnapshot,
} from '@shared/runtime-config/access-config-types'
import { readableJimoErrorMessage } from '../../api/jimo-error-message'
import { runtimeApi } from '../../api/runtime-transport'
import UiIcon from '../UiIcon.vue'
import SettingsGroup from './SettingsGroup.vue'
import SettingsRow from './SettingsRow.vue'
import SettingsSegmentedControl from './SettingsSegmentedControl.vue'
import { copyTextToClipboard } from './settings-clipboard'

const props = defineProps<{
  runtimeStatus: RuntimeStatusSnapshot | null
}>()

const emit = defineEmits<{ refreshed: [status: RuntimeStatusSnapshot] }>()

const busyAgent = ref<string | null>(null)
const configBusy = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const codeTab = ref<'stdio' | 'http'>('stdio')
const officeFallbackVisible = ref(false)
const selectedTransport = ref<McpTransportMode>(
  props.runtimeStatus?.mcpEnvironment.recommendedTransport ?? 'http'
)
const transportOptions: readonly { value: McpTransportMode; label: string }[] = [
  { value: 'http', label: 'Streamable HTTP（推荐）' },
  { value: 'stdio', label: '本地 stdio' },
]

const remoteView = computed(
  () => props.runtimeStatus !== null && props.runtimeStatus.userDataDir === ''
)
const clients = computed<DetectedMcpClientStatus[]>(() => props.runtimeStatus?.mcpClients ?? [])
const httpEnabled = computed(() => props.runtimeStatus?.accessConfig.mcpHttpEnabled === true)
const lanAccessKeyRequired = computed(
  () => remoteView.value && props.runtimeStatus?.accessConfig.lanAccessKeyEnabled === true
)
const ephemeralStdioWarning = computed(
  () =>
    selectedTransport.value === 'stdio' &&
    props.runtimeStatus?.mcpEnvironment.ephemeralStdioPath === true
)
const httpDisabledWarning = computed(
  () => selectedTransport.value === 'http' && !httpEnabled.value
)

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]'
}

// A remote LAN client must prefer the connected origin over another NIC or host loopback.
const effectiveMcpHttpUrl = computed(() => {
  if (remoteView.value) {
    const lanUrls = props.runtimeStatus?.lanApiUrls ?? []
    if (typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol)) {
      const currentOrigin = window.location.origin.replace(/\/+$/, '')
      const matchedLanUrl = lanUrls.find((url) => url.replace(/\/+$/, '') === currentOrigin)
      if (matchedLanUrl) {
        return `${matchedLanUrl.replace(/\/+$/, '')}/mcp`
      }
      if (!isLoopbackHost(window.location.hostname)) {
        return `${currentOrigin}/mcp`
      }
    }
    const lanUrl = lanUrls[0]
    if (lanUrl) {
      return `${lanUrl.replace(/\/+$/, '')}/mcp`
    }
  }
  return props.runtimeStatus?.mcpHttpUrl ?? 'http://127.0.0.1:18420/mcp'
})

const doubaoDescription = computed(() =>
  lanAccessKeyRequired.value
    ? '在「插件·技能·伙伴 → 添加自定义连接器」选择 Streamable HTTP，填入服务地址并在请求头添加 X-Jimo-Access-Key 访问口令，或粘贴 JSON 配置'
    : '在「插件·技能·伙伴 → 添加自定义连接器」选择 Streamable HTTP 并填入服务地址，或粘贴 JSON 配置'
)

type McpClientFilter = 'all' | 'detected'
type McpClientStatusKind = 'installed' | 'detected' | 'absent'

const clientFilter = ref<McpClientFilter>('all')

function clientStatusKind(client: DetectedMcpClientStatus): McpClientStatusKind {
  if (client.installed) {
    return 'installed'
  }
  if (client.detected === true || client.configFileExists) {
    return 'detected'
  }
  return 'absent'
}

const STATUS_KIND_LABELS: Record<McpClientStatusKind, string> = {
  installed: '已配置',
  detected: '已检测',
  absent: '未配置'
}

function installedTransportOf(client: DetectedMcpClientStatus): McpTransportMode {
  // Legacy configs without a recognised transport key were written as stdio.
  return client.installedTransport === 'http' ? 'http' : 'stdio'
}

function clientStatusLabel(client: DetectedMcpClientStatus): string {
  if (!client.installed) {
    return STATUS_KIND_LABELS[clientStatusKind(client)]
  }
  return installedTransportOf(client) === 'http' ? '已配置 · HTTP' : '已配置 · stdio'
}

function needsTransportSwitch(client: DetectedMcpClientStatus): boolean {
  return client.installed && installedTransportOf(client) !== selectedTransport.value
}

function switchLabel(): string {
  return selectedTransport.value === 'http' ? '切换为 HTTP' : '切换为 stdio'
}

function isClientPresent(client: DetectedMcpClientStatus): boolean {
  return clientStatusKind(client) !== 'absent'
}

const detectedClientCount = computed(() => clients.value.filter(isClientPresent).length)

const clientFilterOptions = computed(() => [
  { value: 'all', label: `全部 (${clients.value.length})` },
  { value: 'detected', label: `已检测 (${detectedClientCount.value})` }
])

function onClientFilterChange(value: string): void {
  clientFilter.value = value === 'detected' ? 'detected' : 'all'
}

const visibleClients = computed<DetectedMcpClientStatus[]>(() => {
  const source =
    clientFilter.value === 'detected' ? clients.value.filter(isClientPresent) : clients.value
  const rank = (client: DetectedMcpClientStatus): number => {
    const kind = clientStatusKind(client)
    return kind === 'installed' ? 0 : kind === 'detected' ? 1 : 2
  }
  return source
    .map((client, index) => ({ client, index, rank: rank(client) }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map((entry) => entry.client)
})

const panelHasFocusableControls = computed(() => visibleClients.value.length > 0)

const stdioJson = computed(() => {
  const command = props.runtimeStatus?.mcpStdioCommand
  return JSON.stringify(
    {
      mcpServers: {
        jimotable: {
          command: command?.command ?? 'jimotable',
          args: command?.args ?? [],
        },
      },
    },
    null,
    2
  )
})

const httpJson = computed(() =>
  JSON.stringify(
    {
      mcpServers: {
        jimotable: {
          url: effectiveMcpHttpUrl.value,
        },
      },
    },
    null,
    2
  )
)

// WorkBuddy / 豆包办公 / 千问办公 official docs use the kebab-case transport name.
const officeHttpJson = computed(() => {
  const server = {
    type: 'streamable-http',
    url: effectiveMcpHttpUrl.value,
    ...(lanAccessKeyRequired.value
      ? { headers: { 'X-Jimo-Access-Key': '<你的局域网访问口令>' } }
      : {}),
  }
  return JSON.stringify({ mcpServers: { jimotable: server } }, null, 2)
})

const activeSnippet = computed(() => (codeTab.value === 'stdio' ? stdioJson.value : httpJson.value))
const officeFallbackMode = computed<'http' | 'stdio'>(() =>
  remoteView.value ? 'http' : codeTab.value
)
const officeFallbackSnippet = computed(() =>
  officeFallbackMode.value === 'http' ? officeHttpJson.value : stdioJson.value
)

function selectOfficeFallbackTab(mode: 'http' | 'stdio'): void {
  if (mode === 'stdio' && remoteView.value) {
    return
  }
  codeTab.value = mode
}

function selectTransport(value: string): void {
  selectedTransport.value = value === 'stdio' ? 'stdio' : 'http'
}

async function refreshStatus(): Promise<void> {
  try {
    emit('refreshed', await runtimeApi.getRuntimeStatus())
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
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

async function copyOfficeConfig(
  value: string,
  label: string,
  mode: 'stdio' | 'http',
  requiresHttpEndpoint: boolean,
  requiresAccessKeyHint = false
): Promise<void> {
  const copied = await copyTextToClipboard(value)
  officeFallbackVisible.value = !copied
  if (!copied) {
    // The office rows never render their own snippet, so reveal the manual panel instead.
    codeTab.value = remoteView.value ? 'http' : mode
    notice.value = null
    error.value = '浏览器未授权剪贴板访问，请在下方手动配置片段中选择复制'
    return
  }
  error.value = null
  const hints: string[] = []
  if (requiresAccessKeyHint && lanAccessKeyRequired.value) {
    hints.push('需在请求头添加 X-Jimo-Access-Key 访问口令')
  }
  if (requiresHttpEndpoint && !httpEnabled.value) {
    hints.push(
      remoteView.value
        ? '请先在本机桌面客户端开启 Streamable HTTP MCP 端点'
        : '请先开启上方 Streamable HTTP MCP 端点'
    )
  }
  notice.value = hints.length > 0 ? `${label}已复制（${hints.join('；')}）` : `${label}已复制`
}

async function toggleAgent(
  client: DetectedMcpClientStatus,
  action: 'inject' | 'remove'
): Promise<void> {
  if (remoteView.value) {
    return
  }
  busyAgent.value = client.agentId
  error.value = null
  try {
    if (action === 'remove') {
      await runtimeApi.removeMcpClientConfig(client.agentId as McpClientAgentId)
      notice.value = `${client.displayName} 配置已移除`
    } else {
      await runtimeApi.injectMcpClientConfig(
        client.agentId as McpClientAgentId,
        selectedTransport.value
      )
      const transportLabel =
        selectedTransport.value === 'http' ? 'Streamable HTTP' : '本地 stdio'
      notice.value =
        client.agentId === 'workbuddy'
          ? `${client.displayName} 配置已注入（${transportLabel}，请重启 WorkBuddy 并在「专家·技能·连接器」中信任启用）`
          : `${client.displayName} 配置已注入（${transportLabel}）`
    }
    await refreshStatus()
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
  } finally {
    busyAgent.value = null
  }
}

async function toggleHttp(value: boolean | string | number): Promise<void> {
  if (remoteView.value) {
    return
  }
  configBusy.value = true
  error.value = null
  try {
    emit('refreshed', await runtimeApi.updateAccessConfig({ mcpHttpEnabled: Boolean(value) }))
    notice.value = value ? 'Streamable HTTP MCP 端点已启用' : 'Streamable HTTP MCP 端点已停用'
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
  } finally {
    configBusy.value = false
  }
}
</script>

<template>
  <p v-if="remoteView" class="section-banner warning" role="status">
    当前通过局域网访问，MCP 注入与协议开关仅允许在本机客户端中调整。
  </p>
  <p v-if="error" class="section-banner error" role="alert">{{ error }}</p>
  <p v-if="notice" class="section-banner success" role="status">{{ notice }}</p>
  <p v-if="ephemeralStdioWarning" class="section-banner warning" role="status">
    当前客户端运行在 AppImage 临时挂载目录中，stdio 配置里的路径会在每次重启后变化，推荐使用 Streamable HTTP。
  </p>
  <p v-if="httpDisabledWarning" class="section-banner warning" role="status">
    Streamable HTTP MCP 端点尚未启用，请先在下方开启后再注入 HTTP 配置。
  </p>

  <SettingsGroup
    group-id="settings-group-mcp-clients"
    title="本机 AI 客户端一键接入"
    description="自动检测本机已安装的客户端，并把本地 SQLite 工作区注册为 MCP 服务"
  >
    <div class="mcp-client-filter" data-settings-row>
      <SettingsSegmentedControl
        :model-value="clientFilter"
        :options="clientFilterOptions"
        :ariaLabel="'MCP 客户端筛选'"
        variant="tabs"
        panel-id="settings-mcp-clients-panel"
        option-id-prefix="settings-mcp-client-filter"
        @update:model-value="onClientFilterChange"
      />
    </div>
    <SettingsRow
      row-id="setting-mcp-transport"
      label="MCP 接入方式"
      description="选择写入本机客户端配置的传输协议"
    >
      <template #control>
        <SettingsSegmentedControl
          :model-value="selectedTransport"
          :options="transportOptions"
          :ariaLabel="'MCP 接入传输方式'"
          @update:model-value="selectTransport"
        />
      </template>
    </SettingsRow>
    <div
      id="settings-mcp-clients-panel"
      role="tabpanel"
      :tabindex="panelHasFocusableControls ? undefined : 0"
      :aria-labelledby="`settings-mcp-client-filter-${clientFilter}`"
    >
      <SettingsRow
        v-for="client in visibleClients"
        :key="client.agentId"
        :row-id="`setting-mcp-client-${client.agentId}`"
        :label="client.displayName"
        :description="client.configPath"
      >
        <template #control>
          <span
            class="status-pill"
            :data-installed="client.installed"
            :data-detected="clientStatusKind(client) === 'detected'"
          >
            <span class="status-dot" aria-hidden="true" />
            {{ clientStatusLabel(client) }}
          </span>
          <button
            v-if="!client.installed"
            type="button"
            class="settings-action"
            :disabled="remoteView || busyAgent === client.agentId"
            :aria-label="`注入 ${client.displayName} MCP 配置`"
            @click="toggleAgent(client, 'inject')"
          >
            一键注入
          </button>
          <template v-else>
            <button
              v-if="needsTransportSwitch(client)"
              type="button"
              class="settings-action"
              :disabled="remoteView || busyAgent === client.agentId"
              :aria-label="`将 ${client.displayName} 切换为 ${selectedTransport === 'http' ? 'HTTP' : 'stdio'}`"
              @click="toggleAgent(client, 'inject')"
            >
              {{ switchLabel() }}
            </button>
            <button
              type="button"
              class="settings-action"
              :disabled="remoteView || busyAgent === client.agentId"
              :aria-label="`移除 ${client.displayName} MCP 配置`"
              @click="toggleAgent(client, 'remove')"
            >
              移除
            </button>
          </template>
        </template>
      </SettingsRow>
      <SettingsRow
        v-if="visibleClients.length === 0 && clientFilter === 'detected'"
        row-id="setting-mcp-clients-detected-empty"
        label="暂未检测到本机 AI 客户端"
        description="切换到「全部」即可手动为任意客户端注入 MCP 配置"
      />
      <SettingsRow
        v-else-if="clients.length === 0"
        row-id="setting-mcp-clients-empty"
        label="未检测到本机客户端"
        description="安装任意支持 MCP 的 AI 客户端后重新打开设置即可"
      />
    </div>
  </SettingsGroup>

  <SettingsGroup
    group-id="settings-group-mcp-protocol"
    title="MCP 协议与手动配置"
    description="Streamable HTTP 适合支持远程 MCP 的客户端，stdio 适合本地 CLI"
  >
    <SettingsRow
      row-id="setting-mcp-http"
      label="启用 Streamable HTTP MCP 端点"
      description="通过本地 HTTP 服务暴露 MCP 协议端点"
    >
      <template #control>
        <a-switch
          :model-value="httpEnabled"
          :loading="configBusy"
          :disabled="remoteView || configBusy"
          aria-label="启用 Streamable HTTP MCP 端点"
          @change="toggleHttp"
        />
      </template>
    </SettingsRow>

    <SettingsRow
      row-id="setting-mcp-snippet"
      label="手动配置片段"
      description="复制后粘贴到对应客户端的 MCP 配置文件"
    >
      <template #control>
        <button
          type="button"
          class="settings-action"
          aria-label="复制当前 MCP 配置"
          @click="copyValue(activeSnippet, 'MCP 配置')"
        >
          <UiIcon name="copy" :size="12" />
          复制
        </button>
      </template>
    </SettingsRow>

    <div class="code-panel" data-settings-row>
      <div class="code-tabs" role="tablist" aria-label="MCP 配置模式">
        <button
          type="button"
          class="code-tab"
          role="tab"
          :aria-selected="codeTab === 'stdio'"
          :data-active="codeTab === 'stdio'"
          @click="codeTab = 'stdio'"
        >
          stdio
        </button>
        <button
          type="button"
          class="code-tab"
          role="tab"
          :aria-selected="codeTab === 'http'"
          :data-active="codeTab === 'http'"
          @click="codeTab = 'http'"
        >
          Streamable HTTP
        </button>
      </div>
      <pre class="code-block">{{ activeSnippet }}</pre>
    </div>
  </SettingsGroup>

  <SettingsGroup
    group-id="settings-group-mcp-office"
    title="国内办公智能体快捷接入"
    description="豆包办公与千问办公通过界面添加自定义连接器，复制配置后按提示粘贴即可"
  >
    <SettingsRow
      row-id="setting-mcp-office-doubao"
      label="豆包办公"
      :description="doubaoDescription"
    >
      <template #control>
        <button
          type="button"
          class="settings-action"
          aria-label="复制豆包办公 Streamable HTTP 地址"
          @click="copyOfficeConfig(effectiveMcpHttpUrl, '豆包办公服务地址', 'http', true, true)"
        >
          <UiIcon name="copy" :size="12" />
          复制服务地址
        </button>
        <button
          type="button"
          class="settings-action"
          aria-label="复制豆包办公 Streamable HTTP 配置"
          @click="copyOfficeConfig(officeHttpJson, '豆包办公 HTTP 配置', 'http', true)"
        >
          <UiIcon name="copy" :size="12" />
          复制 JSON 配置
        </button>
      </template>
    </SettingsRow>

    <SettingsRow
      row-id="setting-mcp-office-qwenwork"
      label="千问办公（QwenWork）"
      description="在「扩展 → 连接器 → + 添加」粘贴 JSON 配置，添加后需新建任务生效"
    >
      <template #control>
        <button
          type="button"
          class="settings-action"
          aria-label="复制千问办公 Streamable HTTP 配置"
          @click="copyOfficeConfig(officeHttpJson, '千问办公 HTTP 配置', 'http', true)"
        >
          <UiIcon name="copy" :size="12" />
          复制 HTTP 配置
        </button>
        <button
          type="button"
          class="settings-action"
          :disabled="remoteView"
          aria-label="复制千问办公 stdio 配置"
          @click="copyOfficeConfig(stdioJson, '千问办公 stdio 配置', 'stdio', false)"
        >
          <UiIcon name="copy" :size="12" />
          复制 stdio 配置
        </button>
      </template>
    </SettingsRow>

    <div v-if="officeFallbackVisible" class="code-panel" data-settings-row>
      <div class="code-tabs" role="tablist" aria-label="办公接入配置模式">
        <button
          type="button"
          class="code-tab"
          role="tab"
          :aria-selected="officeFallbackMode === 'http'"
          :data-active="officeFallbackMode === 'http'"
          @click="selectOfficeFallbackTab('http')"
        >
          Streamable HTTP
        </button>
        <button
          type="button"
          class="code-tab"
          role="tab"
          :disabled="remoteView"
          :aria-selected="officeFallbackMode === 'stdio'"
          :data-active="officeFallbackMode === 'stdio'"
          @click="selectOfficeFallbackTab('stdio')"
        >
          stdio
        </button>
      </div>
      <pre class="code-block">{{ officeFallbackSnippet }}</pre>
    </div>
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

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-round);
  color: var(--muted-foreground);
  font-size: 10.5px;
  white-space: nowrap;
}

.status-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: currentColor;
}

.status-pill[data-installed='true'] {
  border-color: color-mix(in srgb, var(--status-success) 35%, transparent);
  background: var(--jt-success-bg);
  color: var(--jt-success-strong);
}

.status-pill[data-detected='true'] {
  border-color: color-mix(in srgb, var(--jt-accent) 25%, transparent);
  background: color-mix(in srgb, var(--jt-accent) 10%, transparent);
  color: var(--jt-accent);
}

.mcp-client-filter {
  display: flex;
  align-items: center;
  padding-block: 10px;
}

.settings-action {
  display: inline-flex;
  height: 28px;
  align-items: center;
  gap: 5px;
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

.code-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 0;
}

.code-tabs {
  display: inline-flex;
  align-self: flex-start;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
}

.code-tab {
  height: 24px;
  padding: 0 10px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 11.5px;
  cursor: pointer;
}

.code-tab[data-active='true'] {
  background: var(--accent);
  color: var(--foreground);
}

.code-tab:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.code-tab:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.code-block {
  max-height: 220px;
  margin: 0;
  padding: 12px;
  overflow: auto;
  border-radius: var(--jt-radius-md);
  background: var(--code-surface);
  color: var(--code-foreground);
  font-family: var(--jt-font-mono);
  font-size: 11px;
  line-height: 1.6;
  white-space: pre-wrap;
}
</style>
