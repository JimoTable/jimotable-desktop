<script setup lang="ts">
import { computed, ref } from 'vue'
import type {
  DetectedMcpClientStatus,
  McpClientAgentId,
  McpDiagnosticFixAction,
  McpDiagnosticItem,
  McpDiagnosticSeverity,
  McpDiagnosticsReport,
  McpHttpProbeResult,
  McpStdioProbeResult,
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
const diagnosticsBusy = ref(false)
const diagnosticsReport = ref<McpDiagnosticsReport | null>(null)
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

const OVERALL_DIAGNOSTIC_LABELS: Record<McpDiagnosticSeverity, string> = {
  ok: '正常',
  warning: '有警告',
  error: '发现异常'
}

const ITEM_DIAGNOSTIC_LABELS: Record<McpDiagnosticSeverity, string> = {
  ok: '正常',
  warning: '警告',
  error: '异常'
}

function diagnosticOverallLabel(severity: McpDiagnosticSeverity): string {
  return OVERALL_DIAGNOSTIC_LABELS[severity]
}

function diagnosticSeverityLabel(severity: McpDiagnosticSeverity): string {
  return ITEM_DIAGNOSTIC_LABELS[severity]
}

function formatDiagnosticsTimestamp(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date)
}

function httpProbeSummary(probe: McpHttpProbeResult): string {
  if (!probe.attempted) {
    return probe.error?.includes('disabled') ? '未启用' : '未探测'
  }
  return probe.ok
    ? `可访问 · ${probe.latencyMs ?? 0}ms`
    : `不可访问 · ${probe.error ?? '未知错误'}`
}

function stdioProbeSummary(probe: McpStdioProbeResult): string {
  const issues: string[] = []
  if (!probe.commandResolved) {
    issues.push('命令未找到')
  }
  if (probe.scriptExists === false) {
    issues.push('CLI 脚本缺失')
  }
  if (probe.ephemeralPath) {
    issues.push('临时挂载路径')
  }
  if (!probe.userDataDirWritable) {
    issues.push('数据目录不可写')
  }
  return issues.length > 0 ? issues.join(' · ') : '可执行 · 数据目录可写'
}

function diagnosticFixLabel(item: McpDiagnosticItem): string {
  const action: McpDiagnosticFixAction | undefined = item.fixAction
  if (action === 'enable-http') {
    return '启用 HTTP 端点'
  }
  if (action === 'reinject-http') {
    return item.agentId ? '重新注入 HTTP' : '切换至 HTTP 模式'
  }
  if (action === 'reinject-stdio') {
    return item.agentId ? '重新注入 stdio' : '刷新状态'
  }
  return '修复'
}

async function collectDiagnostics(): Promise<void> {
  diagnosticsReport.value = await runtimeApi.diagnoseMcpSetup()
}

async function runDiagnostics(): Promise<void> {
  if (remoteView.value || diagnosticsBusy.value) {
    return
  }
  diagnosticsBusy.value = true
  error.value = null
  try {
    await collectDiagnostics()
    if (diagnosticsReport.value) {
      notice.value = `自检完成：${diagnosticOverallLabel(diagnosticsReport.value.overall)}`
    }
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
  } finally {
    diagnosticsBusy.value = false
  }
}

async function applyDiagnosticFix(item: McpDiagnosticItem): Promise<void> {
  if (remoteView.value || diagnosticsBusy.value || !item.fixAction) {
    return
  }
  diagnosticsBusy.value = true
  error.value = null
  try {
    if (item.fixAction === 'enable-http') {
      emit('refreshed', await runtimeApi.updateAccessConfig({ mcpHttpEnabled: true }))
      notice.value = 'Streamable HTTP MCP 端点已启用'
    } else if (item.agentId) {
      const transport: McpTransportMode =
        item.fixAction === 'reinject-http' ? 'http' : 'stdio'
      await runtimeApi.injectMcpClientConfig(item.agentId, transport)
      emit('refreshed', await runtimeApi.getRuntimeStatus())
      selectedTransport.value = transport
      notice.value = `${item.agentId} 已重新注入 ${
        transport === 'http' ? 'HTTP' : 'stdio'
      } 配置`
    } else if (item.fixAction === 'reinject-http') {
      // Never bulk-rewrite every client on an unscoped global warning.
      selectTransport('http')
      codeTab.value = 'http'
      notice.value = '已切换至 HTTP 模式，请选择需要重新注入的客户端'
      return
    } else {
      await refreshStatus()
      notice.value = '运行状态已刷新'
    }
    await collectDiagnostics()
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
  } finally {
    diagnosticsBusy.value = false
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
    group-id="settings-group-mcp-diagnostics"
    title="连接与配置自检"
    description="一键检测 HTTP /mcp 握手、stdio 运行时与本机客户端配置漂移"
  >
    <SettingsRow
      row-id="setting-mcp-diagnostics-run"
      label="一键自检"
      :description="
        remoteView
          ? '本机回环专用诊断，局域网访问时无法探测本机 MCP 与客户端配置'
          : '检测 HTTP 握手耗时、stdio 可执行路径及已安装客户端的配置漂移'
      "
    >
      <template #control>
        <button
          type="button"
          class="settings-action"
          :disabled="remoteView || diagnosticsBusy"
          aria-label="一键自检 MCP 连接与配置"
          @click="runDiagnostics"
        >
          {{ diagnosticsBusy ? '自检中…' : '一键自检' }}
        </button>
      </template>
    </SettingsRow>

    <div v-if="diagnosticsReport" class="diagnostics-result" data-settings-row>
      <div class="diagnostics-overview">
        <span
          class="status-pill diagnostics-overall"
          :data-severity="diagnosticsReport.overall"
        >
          <span class="status-dot" aria-hidden="true" />
          {{ diagnosticOverallLabel(diagnosticsReport.overall) }}
        </span>
        <span class="diagnostics-timestamp">
          {{ formatDiagnosticsTimestamp(diagnosticsReport.generatedAt) }}
        </span>
      </div>
      <dl class="diagnostics-probes">
        <div class="diagnostics-probe">
          <dt>HTTP 握手</dt>
          <dd>{{ httpProbeSummary(diagnosticsReport.httpProbe) }}</dd>
        </div>
        <div class="diagnostics-probe">
          <dt>stdio 运行时</dt>
          <dd>{{ stdioProbeSummary(diagnosticsReport.stdioProbe) }}</dd>
        </div>
      </dl>
      <ul class="diagnostics-items">
        <li
          v-for="item in diagnosticsReport.items"
          :key="item.id"
          class="diagnostics-item"
          :data-severity="item.severity"
        >
          <span class="diagnostics-severity" :data-severity="item.severity">
            <span class="diagnostics-dot" aria-hidden="true" />
            {{ diagnosticSeverityLabel(item.severity) }}
          </span>
          <div class="diagnostics-item-body">
            <strong class="diagnostics-item-title">{{ item.title }}</strong>
            <span class="diagnostics-item-detail">{{ item.detail }}</span>
          </div>
          <button
            v-if="item.fixAction"
            type="button"
            class="settings-action diagnostics-fix"
            :disabled="remoteView || diagnosticsBusy"
            :aria-label="`${diagnosticFixLabel(item)}：${item.title}`"
            @click="applyDiagnosticFix(item)"
          >
            {{ diagnosticFixLabel(item) }}
          </button>
        </li>
      </ul>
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

.diagnostics-result {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 0;
}

.diagnostics-overview {
  display: flex;
  align-items: center;
  gap: 10px;
}

.diagnostics-timestamp {
  color: var(--muted-foreground);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.status-pill.diagnostics-overall[data-severity='ok'] {
  border-color: color-mix(in srgb, var(--status-success) 35%, transparent);
  background: var(--jt-success-bg);
  color: var(--jt-success-strong);
}

.status-pill.diagnostics-overall[data-severity='warning'] {
  border-color: var(--jt-warning-border);
  background: var(--jt-warning-bg);
  color: var(--jt-warning-strong);
}

.status-pill.diagnostics-overall[data-severity='error'] {
  border-color: var(--jt-danger-border);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
}

.diagnostics-probes {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
}

.diagnostics-probe {
  display: grid;
  grid-template-columns: 84px minmax(0, 1fr);
  gap: 8px;
}

.diagnostics-probe dt {
  color: var(--muted-foreground);
  font-size: 10.5px;
}

.diagnostics-probe dd {
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--foreground);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.diagnostics-items {
  display: flex;
  flex-direction: column;
  margin: 4px 0 0;
  padding: 0;
  border-top: 1px solid var(--border);
  list-style: none;
}

.diagnostics-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
}

.diagnostics-item-body {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

.diagnostics-item-title {
  color: var(--foreground);
  font-size: 12px;
  font-weight: 550;
}

.diagnostics-item-detail {
  overflow-wrap: anywhere;
  color: var(--muted-foreground);
  font-size: 11px;
  line-height: 1.45;
}

.diagnostics-severity {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-round);
  color: var(--muted-foreground);
  font-size: 10px;
  white-space: nowrap;
}

.diagnostics-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.diagnostics-severity[data-severity='ok'] {
  border-color: color-mix(in srgb, var(--status-success) 35%, transparent);
  background: var(--jt-success-bg);
  color: var(--jt-success-strong);
}

.diagnostics-severity[data-severity='warning'] {
  border-color: var(--jt-warning-border);
  background: var(--jt-warning-bg);
  color: var(--jt-warning-strong);
}

.diagnostics-severity[data-severity='error'] {
  border-color: var(--jt-danger-border);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
}

.diagnostics-fix {
  flex-shrink: 0;
  height: 24px;
  padding: 0 8px;
  font-size: 11px;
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
