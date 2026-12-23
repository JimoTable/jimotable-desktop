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

export type McpDiagnosticSeverity = 'ok' | 'warning' | 'error'

export type McpDiagnosticFixAction = 'enable-http' | 'reinject-http' | 'reinject-stdio'

export interface McpDiagnosticItem {
  id: string
  severity: McpDiagnosticSeverity
  title: string
  detail: string
  fixAction?: McpDiagnosticFixAction
  /** Set on client-scoped items so the UI can re-inject one client without parsing the id. */
  agentId?: McpClientAgentId
}

export interface McpHttpProbeResult {
  attempted: boolean
  ok: boolean
  url: string
  statusCode?: number
  latencyMs?: number
  serverName?: string
  error?: string
  configuredPortDrift?: boolean
}

export interface McpStdioProbeResult {
  command: string
  commandResolved: boolean
  commandPath?: string
  args: string[]
  scriptPath?: string
  scriptExists?: boolean
  ephemeralPath: boolean
  userDataDir: string
  userDataDirWritable: boolean
}

export interface McpClientConfigInspection {
  agentId: McpClientAgentId
  displayName: string
  configPath: string
  configFileExists: boolean
  transport: McpTransportMode | null
  httpUrl?: string
  stdioCommand?: string
  stdioArgs?: string[]
  dataDir?: string
  parseError?: string
  companionDrift?: boolean
}

export interface McpDiagnosticsReport {
  generatedAt: string
  overall: McpDiagnosticSeverity
  httpProbe: McpHttpProbeResult
  stdioProbe: McpStdioProbeResult
  clients: McpClientConfigInspection[]
  items: McpDiagnosticItem[]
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

export interface WorkspaceStorageStats {
  sqliteBytes: number
  walBytes: number
  shmBytes: number
  attachmentCount: number
  attachmentBytes: number
  orphanAttachmentCount: number
  orphanAttachmentBytes: number
  protectedPendingAttachmentCount: number
  orphanGraceMinutes: number
}

export interface CleanupStorageInput {
  purgeOrphanAttachments?: boolean
  vacuum?: boolean
}

export interface CleanupStorageResult {
  purgedAttachmentCount: number
  reclaimedAttachmentBytes: number
  vacuumed: boolean
  sqliteBytesBefore: number
  sqliteBytesAfter: number
  walBytesBefore: number
  walBytesAfter: number
}
