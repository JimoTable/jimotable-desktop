import type { McpClientAgentId } from './access-config-types'

export interface McpClientCatalogEntry {
  agentId: McpClientAgentId
  displayName: string
  keywords: readonly string[]
}

export const MCP_CLIENT_CATALOG: readonly McpClientCatalogEntry[] = [
  { agentId: 'workbuddy', displayName: 'WorkBuddy', keywords: ['workbuddy', '腾讯', '办公'] },
  { agentId: 'claude-code', displayName: 'Claude Code', keywords: ['claude', 'claude-code'] },
  { agentId: 'codex', displayName: 'Codex', keywords: ['codex', 'openai'] },
  { agentId: 'cursor', displayName: 'Cursor', keywords: ['cursor'] },
  { agentId: 'opencode', displayName: 'OpenCode', keywords: ['opencode'] },
  { agentId: 'antigravity', displayName: 'Antigravity', keywords: ['antigravity', 'agy'] },
  { agentId: 'qwen-code', displayName: 'Qwen Code', keywords: ['qwen', 'qwen-code', '通义千问'] },
  { agentId: 'kimi-code', displayName: 'Kimi Code', keywords: ['kimi', 'kimi-code', '月之暗面'] },
  { agentId: 'dsh', displayName: 'DeepSeek Harness', keywords: ['dsh', 'deepseek', 'deepseek-harness'] },
  { agentId: 'trae', displayName: 'Trae', keywords: ['trae', '字节'] },
  { agentId: 'qoder', displayName: 'Qoder', keywords: ['qoder'] },
  { agentId: 'codebuddy', displayName: 'CodeBuddy', keywords: ['codebuddy', '腾讯'] },
  { agentId: 'iflow', displayName: 'iFlow CLI', keywords: ['iflow', '心流'] },
  { agentId: 'openclaw', displayName: 'OpenClaw', keywords: ['openclaw'] }
]

const CATALOG_BY_ID = new Map<McpClientAgentId, McpClientCatalogEntry>(
  MCP_CLIENT_CATALOG.map((entry) => [entry.agentId, entry])
)

export function getMcpClientCatalogEntry(agentId: McpClientAgentId): McpClientCatalogEntry {
  const entry = CATALOG_BY_ID.get(agentId)
  if (!entry) {
    throw new Error(`Unknown MCP client agent: ${agentId}`)
  }
  return entry
}
