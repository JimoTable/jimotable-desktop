<script setup lang="ts">
import { computed, ref } from 'vue'
import type {
  DetectedMcpClientStatus,
  McpClientAgentId,
  RuntimeStatusSnapshot,
} from '@shared/runtime-config/access-config-types'
import { readableJimoErrorMessage } from '../../api/jimo-error-message'
import { runtimeApi } from '../../api/runtime-transport'
import UiIcon from '../UiIcon.vue'
import SettingsGroup from './SettingsGroup.vue'
import SettingsRow from './SettingsRow.vue'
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

const remoteView = computed(
  () => props.runtimeStatus !== null && props.runtimeStatus.userDataDir === ''
)
const clients = computed<DetectedMcpClientStatus[]>(() => props.runtimeStatus?.mcpClients ?? [])
const httpEnabled = computed(() => props.runtimeStatus?.accessConfig.mcpHttpEnabled === true)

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
          type: 'streamableHttp',
          url: props.runtimeStatus?.mcpHttpUrl ?? 'http://127.0.0.1:18420/mcp',
        },
      },
    },
    null,
    2
  )
)

const activeSnippet = computed(() => (codeTab.value === 'stdio' ? stdioJson.value : httpJson.value))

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

async function toggleAgent(client: DetectedMcpClientStatus): Promise<void> {
  if (remoteView.value) {
    return
  }
  busyAgent.value = client.agentId
  error.value = null
  try {
    if (client.installed) {
      await runtimeApi.removeMcpClientConfig(client.agentId as McpClientAgentId)
      notice.value = `${client.displayName} 配置已移除`
    } else {
      await runtimeApi.injectMcpClientConfig(client.agentId as McpClientAgentId)
      notice.value = `${client.displayName} 配置已注入`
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

  <SettingsGroup
    group-id="settings-group-mcp-clients"
    title="本机 AI 客户端一键接入"
    description="自动检测本机已安装的客户端，并把本地 SQLite 工作区注册为 MCP 服务"
  >
    <SettingsRow
      v-for="client in clients"
      :key="client.agentId"
      :row-id="`setting-mcp-client-${client.agentId}`"
      :label="client.displayName"
      :description="client.configPath"
    >
      <template #control>
        <span class="status-pill" :data-installed="client.installed">
          {{ client.installed ? '已配置' : '未配置' }}
        </span>
        <button
          type="button"
          class="settings-action"
          :disabled="remoteView || busyAgent === client.agentId"
          :aria-label="`${client.installed ? '移除' : '注入'} ${client.displayName} MCP 配置`"
          @click="toggleAgent(client)"
        >
          {{ client.installed ? '移除' : '一键注入' }}
        </button>
      </template>
    </SettingsRow>
    <SettingsRow
      v-if="clients.length === 0"
      row-id="setting-mcp-clients-empty"
      label="未检测到本机客户端"
      description="安装 Claude Code、Codex、Cursor、OpenCode 或 Antigravity 后重新打开设置即可"
    />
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
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-round);
  color: var(--muted-foreground);
  font-size: 10.5px;
  white-space: nowrap;
}

.status-pill[data-installed='true'] {
  border-color: color-mix(in srgb, var(--status-success) 35%, transparent);
  background: var(--jt-success-bg);
  color: var(--jt-success-strong);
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
