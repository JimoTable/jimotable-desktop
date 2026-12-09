export const MCP_CLIENT_AGENTS = [
  'workbuddy',
  'claude-code',
  'codex',
  'cursor',
  'opencode',
  'antigravity',
  'qwen-code',
  'kimi-code',
  'dsh',
  'trae',
  'qoder',
  'codebuddy',
  'iflow',
  'openclaw'
] as const

export type McpClientAgentId = (typeof MCP_CLIENT_AGENTS)[number]

export type McpTransportMode = 'http' | 'stdio'

export interface DetectedMcpClientStatus {
  agentId: McpClientAgentId
  displayName: string
  configPath: string
  configFileExists: boolean
  installed: boolean
  detected?: boolean
  installedTransport?: McpTransportMode
}

export interface LocalAccessConfig {
  userDataDir: string
  httpPort: number
  lanEnabled: boolean
  lanAccessKeyEnabled: boolean
  lanAccessKey: string
  mcpHttpEnabled: boolean
  trayKeepAlive: boolean
}

export interface UpdateLocalAccessConfigInput {
  httpPort?: number
  lanEnabled?: boolean
  lanAccessKeyEnabled?: boolean
  regenerateAccessKey?: boolean
  mcpHttpEnabled?: boolean
  trayKeepAlive?: boolean
}

export interface McpRuntimeEnvironmentHint {
  ephemeralStdioPath: boolean
  recommendedTransport: McpTransportMode
}

export interface RuntimeStatusSnapshot {
  version: string
  pid: number
  userDataDir: string
  sqlitePath: string
  attachmentsDir: string
  httpListening: boolean
  bindHost: '127.0.0.1' | '0.0.0.0'
  httpPort: number
  loopbackApiUrl: string
  lanIpv4Addresses: string[]
  lanApiUrls: string[]
  openApiUrl: string
  mcpHttpUrl: string
  mcpStdioCommand: {
    command: string
    args: string[]
  }
  accessConfig: LocalAccessConfig
  mcpClients: DetectedMcpClientStatus[]
  mcpEnvironment: McpRuntimeEnvironmentHint
}
