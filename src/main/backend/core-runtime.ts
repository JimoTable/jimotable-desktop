import { existsSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createServer } from 'node:net'
import type { FastifyRequest } from 'fastify'
import {
  type AttachmentItemMetadata,
  type BaseRecordSearchOptions,
  type BaseRecordSearchResponse,
  type BaseSchemaSnapshot,
  type CatalogBase,
  type CatalogField,
  type CatalogTable,
  type NamedView,
  type RecordBacklinkGroup,
  type TabularFormat,
  type TabularImportPreview,
  type TabularImportRequest,
  type TabularImportResult,
  type TrashRecordItem,
  type TrashTableItem
} from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import type {
  CommitChangeSetRequest,
  CommitChangeSetResponse,
  DataRecord,
  RecordQueryRequest,
  RecordQueryResponse
} from '@shared/query-dsl/query-dsl-types'
import type {
  CreateBaseInput,
  CreateFieldInput,
  CreateTableInput,
  DuplicateTableInput,
  ExportTabularInput,
  ListRecordBacklinksOptions,
  ExportTabularOutput,
  JimoBackendApi,
  SaveViewInput,
  UpdateBaseInput,
  UpdateFieldInput,
  UploadAttachmentInput
} from '@shared/rpc/backend-rpc-contract'
import type {
  CleanupStorageInput,
  CleanupStorageResult,
  DetectedMcpClientStatus,
  LocalAccessConfig,
  McpClientAgentId,
  McpDiagnosticsReport,
  McpTransportMode,
  RuntimeStatusSnapshot,
  UpdateLocalAccessConfigInput,
  WorkspaceStorageStats
} from '@shared/runtime-config/access-config-types'
import type {
  InstantiateStarterTemplateInput,
  InstantiateStarterTemplateResult,
  StarterTemplateSummary
} from '@shared/templates/starter-template-types'
import type {
  WorkspaceChangeOrigin
} from '@shared/rpc/workspace-change-event'
import { TableEngine } from '../table-engine/table-engine'
import {
  WorkspaceChangeHub,
  type WorkspaceChangeListener
} from './workspace-change-hub'
import { LocalAttachmentStorage } from '../table-engine/local-attachment-storage'
import { HttpApiServer, type HttpApiRuntimeControl } from '../server/http-api-server'
import { AgentMcpConfigInjector, type McpServerCommand } from '../mcp/agent-mcp-config-injector'
import { runMcpDiagnostics } from '../mcp/mcp-diagnostics-service'
import { AccessConfigStore } from './access-config-store'
import { listLanIpv4Addresses } from './lan-network-addresses'
import { JIMO_APP_VERSION } from '../runtime-version'

export interface BackendCoreOptions {
  userDataDir?: string
  httpPort?: number
  lanEnabled?: boolean
  mcpHttpEnabled?: boolean
  version?: string
  webRoot?: string
  homeDir?: string
  configMap?: Partial<Record<McpClientAgentId, string>>
  mcpStdioCommand?: McpServerCommand
  ephemeralStdioPath?: boolean
  resolveRemoteAddress?: (request: FastifyRequest) => string | undefined
  /** Overrides the cross-process SQLite watcher cadence (tests use a fast deterministic value). */
  externalWatchIntervalMs?: number
  /** Overrides the orphan attachment grace period (tests use deterministic values). */
  orphanAttachmentGraceMs?: number
  /** Overrides the clock used for orphan attachment inspection (tests use deterministic values). */
  nowProvider?: () => number
}

function defaultUserDataDir(): string {
  return join(homedir(), '.config', 'jimotable-desktop')
}

export interface McpStdioCommandContext {
  userDataDir: string
  moduleDir?: string
  argvEntry?: string
  cwd?: string
  envEntry?: string
}

function isElectronMainEntry(candidate: string): boolean {
  return /[\\/]out[\\/]main[\\/]index\.cjs$/i.test(candidate)
}

function toUnpackedAsarPath(candidate: string): string | undefined {
  const unpacked = candidate.replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked')
  return unpacked !== candidate ? unpacked : undefined
}

function collectMcpCliEntryCandidates(context: McpStdioCommandContext): string[] {
  const candidates = new Set<string>()
  const add = (candidate: string | undefined): void => {
    if (!candidate) {
      return
    }
    const resolved = resolve(candidate)
    if (!isElectronMainEntry(resolved)) {
      const unpacked = toUnpackedAsarPath(resolved)
      if (unpacked) {
        candidates.add(unpacked)
      }
      candidates.add(resolved)
    }
  }

  add(context.envEntry)
  if (context.argvEntry && /[\\/]cli[\\/]index\.(?:c|m)?js$/i.test(resolve(context.argvEntry))) {
    add(context.argvEntry)
  }

  const addPackageCandidates = (start: string | undefined): void => {
    if (!start) {
      return
    }
    const absoluteStart = resolve(start)
    const parentName = basename(dirname(absoluteStart)).toLowerCase()
    const ownName = basename(absoluteStart).toLowerCase()
    if (parentName === 'out') {
      // out/backend/backend-entry.cjs -> out/cli/index.cjs, never out/main/index.cjs.
      if (ownName === 'main' || ownName === 'backend') {
        add(resolve(absoluteStart, '../cli/index.cjs'))
      }
      // A module actually located at out/cli may use its own index.cjs.
      if (ownName === 'cli') {
        add(resolve(absoluteStart, 'index.cjs'))
      }
    }
    let directory = absoluteStart
    for (let depth = 0; depth < 8; depth += 1) {
      add(resolve(directory, 'out/cli/index.cjs'))
      add(resolve(directory, 'cli/index.cjs'))
      const parent = dirname(directory)
      if (parent === directory) {
        break
      }
      directory = parent
    }
  }

  addPackageCandidates(context.moduleDir)
  addPackageCandidates(context.cwd)
  return [...candidates]
}

/** Resolves the CLI entry from explicit runtime/build context; never accepts out/main/index.cjs. */
export function resolveMcpStdioCommandForContext(
  context: McpStdioCommandContext
): McpServerCommand {
  const cliEntry = collectMcpCliEntryCandidates(context).find((candidate) => existsSync(candidate))
  if (cliEntry) {
    // Inside Electron, process.execPath is the GUI binary rather than Node; emit `node` so stdio MCP runs cleanly.
    const runtimeCommand = process.versions.electron ? 'node' : process.execPath
    return {
      command: runtimeCommand,
      args: [cliEntry, 'mcp', '--data-dir', context.userDataDir]
    }
  }
  // A globally installed `jimotable` is the only cwd-independent fallback.
  return {
    command: 'jimotable',
    args: ['mcp', '--data-dir', context.userDataDir]
  }
}

/** AppImage mounts the CLI under a per-run /tmp/.mount_* path that disappears on restart. */
export function detectEphemeralMcpStdioPath(
  command: McpServerCommand,
  appImage: string | undefined = process.env.APPIMAGE
): boolean {
  if (appImage) {
    return true
  }
  const entry = command.args[0]
  if (!entry) {
    return false
  }
  return resolve(entry).startsWith('/tmp/.mount_')
}

function resolveDefaultMcpStdioCommand(userDataDir: string): McpServerCommand {
  return resolveMcpStdioCommandForContext({
    userDataDir,
    moduleDir: typeof __dirname === 'string' ? __dirname : undefined,
    argvEntry: process.argv[1],
    cwd: process.cwd(),
    envEntry: process.env.JIMO_CLI_ENTRY
  })
}

function probeListenerBind(config: LocalAccessConfig): Promise<void> {
  const host = config.lanEnabled ? '0.0.0.0' : '127.0.0.1'
  return new Promise((resolveProbe, rejectProbe) => {
    const server = createServer()
    server.unref()
    server.once('error', (error) => {
      server.close(() => {})
      rejectProbe(
        new JimoError('STORAGE_ERROR', 'Failed to bind the requested HTTP listener', {
          host,
          port: config.httpPort,
          cause: error instanceof Error ? error.message : String(error)
        })
      )
    })
    server.listen({ host, port: config.httpPort }, () => {
      server.close(() => resolveProbe())
    })
  })
}

function isAddressInUse(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'EADDRINUSE'
  )
}

function safeFileSize(filePath: string): number {
  try {
    return statSync(filePath).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 0
    }
    throw error
  }
}

/** Local runtime facade: workspace lifecycle, HTTP server, MCP client config and Phase 4 basics. */
export class BackendCore implements JimoBackendApi {
  readonly version: string
  readonly userDataDir: string
  readonly sqlitePath: string
  readonly attachmentsDir: string
  readonly engine: TableEngine
  private readonly workspaceChanges: WorkspaceChangeHub
  private readonly accessConfig: AccessConfigStore
  private readonly mcpInjector: AgentMcpConfigInjector
  private readonly httpServerOptions: {
    webRoot?: string
    resolveRemoteAddress?: (request: FastifyRequest) => string | undefined
  }
  private httpServer: HttpApiServer | undefined
  private readonly attachmentStorage: LocalAttachmentStorage
  private readonly runtimeControl: HttpApiRuntimeControl
  private readonly mcpStdioCommand: McpServerCommand
  private readonly ephemeralStdioPath: boolean
  private readonly orphanAttachmentGraceMs: number | undefined
  private readonly nowProvider: () => number
  private accessConfigQueue: Promise<unknown> = Promise.resolve()
  private pendingConfigRollback: LocalAccessConfig | undefined
  private pendingPortOverride: number | undefined

  constructor(options: BackendCoreOptions = {}) {
    this.version = options.version ?? JIMO_APP_VERSION
    this.userDataDir = resolve(
      options.userDataDir ?? process.env.JIMO_USER_DATA_DIR ?? defaultUserDataDir()
    )
    mkdirSync(this.userDataDir, { recursive: true })
    this.attachmentsDir = join(this.userDataDir, 'attachments')
    mkdirSync(this.attachmentsDir, { recursive: true })
    this.sqlitePath = join(this.userDataDir, 'workspace.sqlite')
    this.accessConfig = new AccessConfigStore(this.userDataDir)
    const accessOverrides: UpdateLocalAccessConfigInput = {}
    if (options.httpPort !== undefined) {
      accessOverrides.httpPort = options.httpPort
    }
    if (options.lanEnabled !== undefined) {
      accessOverrides.lanEnabled = options.lanEnabled
    }
    if (options.mcpHttpEnabled !== undefined) {
      accessOverrides.mcpHttpEnabled = options.mcpHttpEnabled
    }
    if (Object.keys(accessOverrides).length > 0) {
      this.accessConfig.update(accessOverrides)
    }
    this.mcpStdioCommand = options.mcpStdioCommand
      ? { command: options.mcpStdioCommand.command, args: [...options.mcpStdioCommand.args] }
      : resolveDefaultMcpStdioCommand(this.userDataDir)
    this.ephemeralStdioPath =
      options.ephemeralStdioPath ?? detectEphemeralMcpStdioPath(this.mcpStdioCommand)
    this.orphanAttachmentGraceMs = options.orphanAttachmentGraceMs
    this.nowProvider = options.nowProvider ?? Date.now
    this.mcpInjector = new AgentMcpConfigInjector({
      homeDir: options.homeDir,
      configMap: options.configMap,
      serverCommand: this.mcpStdioCommand
    })
    this.engine = new TableEngine({ databasePath: this.sqlitePath })
    this.workspaceChanges = new WorkspaceChangeHub({
      database: this.engine.database,
      ...(options.externalWatchIntervalMs === undefined
        ? {}
        : { pollIntervalMs: options.externalWatchIntervalMs })
    })
    this.attachmentStorage = new LocalAttachmentStorage(this.engine.database, this.attachmentsDir)
    this.httpServerOptions = {
      webRoot: options.webRoot,
      resolveRemoteAddress: options.resolveRemoteAddress
    }
    this.runtimeControl = {
      prepareAccessConfigForHttp: async (input) => this.prepareAccessConfigForHttp(input),
      rebindHttpServer: async () => {
        await this.rebindHttpServer()
      }
    }
  }

  async start(): Promise<RuntimeStatusSnapshot> {
    if (!this.httpServer) {
      this.httpServer = new HttpApiServer({
        api: this,
        version: this.version,
        getAccessConfig: () => this.accessConfig.get(),
        runtimeControl: this.runtimeControl,
        webRoot: this.httpServerOptions.webRoot,
        resolveRemoteAddress: this.httpServerOptions.resolveRemoteAddress,
        subscribeWorkspaceChanges: (listener) => this.subscribeWorkspaceChanges(listener),
        runWithOrigin: (origin, fn) => this.runWithOrigin(origin, fn)
      })
    }
    const configuredPort = this.accessConfig.get().httpPort
    const candidates: number[] = [configuredPort]
    if (configuredPort > 0) {
      for (let offset = 1; offset <= 20; offset += 1) {
        const candidate = configuredPort + offset
        if (candidate <= 65_535) {
          candidates.push(candidate)
        }
      }
      candidates.push(0)
    }
    let lastError: unknown
    for (const candidate of candidates) {
      try {
        const boundPort = await this.httpServer.start(candidate)
        const actualPort = this.httpServer.port ?? boundPort
        if (actualPort !== configuredPort && configuredPort > 0) {
          this.accessConfig.update({ httpPort: actualPort })
          process.stderr.write(
            `jimotable: port ${configuredPort} is in use; listening on ${actualPort} instead\n`
          )
        }
        return this.getRuntimeStatus()
      } catch (error) {
        lastError = error
        if (!isAddressInUse(error)) {
          throw error
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new JimoError('STORAGE_ERROR', 'Unable to bind any HTTP port')
  }

  async stop(): Promise<void> {
    const server = this.httpServer
    this.httpServer = undefined
    if (server) {
      await server.stop()
    }
    this.workspaceChanges.dispose()
    this.engine.close()
  }

  async getRuntimeStatus(): Promise<RuntimeStatusSnapshot> {
    const config = this.accessConfig.get()
    const port = this.httpServer?.port ?? config.httpPort
    const httpListening = this.httpServer?.isListening === true
    const effectiveAccessConfig = { ...config, httpPort: port }
    const loopbackApiUrl = `http://127.0.0.1:${port}`
    const lanAddresses = listLanIpv4Addresses()
    const mcpCommand = this.mcpStdioCommand
    return {
      version: this.version,
      pid: process.pid,
      userDataDir: this.userDataDir,
      sqlitePath: this.sqlitePath,
      attachmentsDir: this.attachmentsDir,
      httpListening,
      bindHost: config.lanEnabled ? '0.0.0.0' : '127.0.0.1',
      httpPort: port,
      loopbackApiUrl,
      lanIpv4Addresses: lanAddresses,
      lanApiUrls: config.lanEnabled
        ? lanAddresses.map((address) => `http://${address}:${port}`)
        : [],
      openApiUrl: `${loopbackApiUrl}/api/v1/openapi.json`,
      mcpHttpUrl: `${loopbackApiUrl}/mcp`,
      mcpStdioCommand: { command: mcpCommand.command, args: [...mcpCommand.args] },
      accessConfig: effectiveAccessConfig,
      mcpClients: this.mcpInjector.listStatuses(),
      mcpEnvironment: {
        ephemeralStdioPath: this.ephemeralStdioPath,
        recommendedTransport: config.mcpHttpEnabled ? 'http' : 'stdio'
      }
    }
  }

  async updateAccessConfig(input: UpdateLocalAccessConfigInput): Promise<RuntimeStatusSnapshot> {
    return this.serializeAccessConfigTransition(async () => {
      const previousConfig = this.accessConfig.get()
      const previousPort = this.httpServer?.port
      const portOverride =
        input.httpPort === undefined && previousConfig.httpPort === 0
          ? previousPort
          : undefined
      this.accessConfig.update(input)
      try {
        if (this.httpServer) {
          await this.httpServer.restart(portOverride)
        }
        return await this.getRuntimeStatus()
      } catch (error) {
        this.accessConfig.restore(previousConfig)
        if (this.httpServer) {
          try {
            await this.httpServer.restart(previousPort)
          } catch (rollbackError) {
            throw new JimoError(
              'STORAGE_ERROR',
              'Failed to apply access config and failed to restore the previous listener',
              {
                cause: error instanceof Error ? error.message : String(error),
                rollbackCause:
                  rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
              }
            )
          }
        }
        if (error instanceof JimoError) {
          throw error
        }
        throw new JimoError(
          'STORAGE_ERROR',
          'Failed to apply access config; previous configuration restored',
          { cause: error instanceof Error ? error.message : String(error) }
        )
      }
    })
  }

  /** Persists a config change after a non-disruptive bind probe; rebind happens after the reply. */
  async prepareAccessConfigForHttp(
    input: UpdateLocalAccessConfigInput
  ): Promise<RuntimeStatusSnapshot> {
    return this.serializeAccessConfigTransition(async () => {
      const previousConfig = this.accessConfig.get()
      const nextConfig = this.accessConfig.preview(input)
      const currentPort = this.httpServer?.port
      const listenerChanged =
        nextConfig.httpPort !== previousConfig.httpPort ||
        nextConfig.lanEnabled !== previousConfig.lanEnabled
      if (this.httpServer && listenerChanged && nextConfig.httpPort !== currentPort) {
        await probeListenerBind(nextConfig)
      }
      this.accessConfig.restore(nextConfig)
      this.pendingConfigRollback = previousConfig
      this.pendingPortOverride =
        input.httpPort === undefined && nextConfig.httpPort === 0
          ? currentPort
          : undefined
      return this.getRuntimeStatus()
    })
  }

  async rebindHttpServer(): Promise<void> {
    await this.serializeAccessConfigTransition(async () => {
      const previousConfig = this.pendingConfigRollback
      const previousPort = this.httpServer?.port
      const portOverride = this.pendingPortOverride
      this.pendingConfigRollback = undefined
      this.pendingPortOverride = undefined
      if (!this.httpServer) {
        return
      }
      try {
        await this.httpServer.restart(portOverride)
      } catch (error) {
        if (previousConfig) {
          this.accessConfig.restore(previousConfig)
          try {
            await this.httpServer.restart(previousPort)
          } catch {
            // Surfaced as the original rebind failure below.
          }
        }
        throw error instanceof JimoError
          ? error
          : new JimoError(
              'STORAGE_ERROR',
              'Failed to rebind HTTP listener; previous configuration restored',
              { cause: error instanceof Error ? error.message : String(error) }
            )
      }
    })
  }

  private serializeAccessConfigTransition<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.accessConfigQueue.then(operation, operation)
    this.accessConfigQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  async injectMcpClientConfig(
    agentId: McpClientAgentId,
    transport?: McpTransportMode
  ): Promise<DetectedMcpClientStatus> {
    const effectiveTransport = transport ?? 'stdio'
    const config = this.accessConfig.get()
    if (effectiveTransport === 'http' && !config.mcpHttpEnabled) {
      throw new JimoError(
        'INVALID_PAYLOAD',
        'Streamable HTTP MCP endpoint is disabled; enable it before injecting HTTP config'
      )
    }
    const port = this.httpServer?.port ?? config.httpPort
    return this.mcpInjector.inject(
      agentId,
      effectiveTransport,
      `http://127.0.0.1:${port}/mcp`
    )
  }

  async removeMcpClientConfig(agentId: McpClientAgentId): Promise<DetectedMcpClientStatus> {
    return this.mcpInjector.remove(agentId)
  }

  async diagnoseMcpSetup(): Promise<McpDiagnosticsReport> {
    const config = this.accessConfig.get()
    return runMcpDiagnostics({
      accessConfig: config,
      httpListening: this.httpServer?.isListening === true,
      livePort: this.httpServer?.port ?? config.httpPort,
      mcpStdioCommand: this.mcpStdioCommand,
      ephemeralStdioPath: this.ephemeralStdioPath,
      userDataDir: this.userDataDir,
      injector: this.mcpInjector
    })
  }

  /** Live workspace changes (own writes and independent SQLite writers). */
  subscribeWorkspaceChanges(listener: WorkspaceChangeListener): () => void {
    return this.workspaceChanges.subscribe(listener)
  }

  /** Labels every event emitted inside `fn` with the calling surface without changing signatures. */
  runWithOrigin<T>(origin: WorkspaceChangeOrigin, fn: () => T): T {
    return this.workspaceChanges.runWithOrigin(origin, fn)
  }

  async exportWorkspaceBackup(destinationFilePath: string): Promise<{ exportedPath: string }> {
    return this.engine.exportBackup(destinationFilePath)
  }

  async importWorkspaceBackup(sourceFilePath: string): Promise<{ restoredBasesCount: number }> {
    const result = await this.engine.importBackup(sourceFilePath)
    this.workspaceChanges.emit({ scope: 'backup' })
    return result
  }

  async getStorageStats(): Promise<WorkspaceStorageStats> {
    const referencedIds = this.engine.collectReferencedAttachmentIds()
    const inspection = this.attachmentStorage.inspectStorage(referencedIds, {
      nowMs: this.nowProvider(),
      ...(this.orphanAttachmentGraceMs === undefined
        ? {}
        : { graceMs: this.orphanAttachmentGraceMs })
    })
    return {
      sqliteBytes: safeFileSize(this.sqlitePath),
      walBytes: safeFileSize(`${this.sqlitePath}-wal`),
      shmBytes: safeFileSize(`${this.sqlitePath}-shm`),
      ...inspection
    }
  }

  async cleanupStorage(input: CleanupStorageInput): Promise<CleanupStorageResult> {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new JimoError('INVALID_PAYLOAD', 'Storage cleanup input must be a JSON object')
    }
    const candidate = input as Record<string, unknown>
    if (
      candidate.purgeOrphanAttachments !== undefined &&
      typeof candidate.purgeOrphanAttachments !== 'boolean'
    ) {
      throw new JimoError('INVALID_PAYLOAD', 'purgeOrphanAttachments must be a boolean')
    }
    if (candidate.vacuum !== undefined && typeof candidate.vacuum !== 'boolean') {
      throw new JimoError('INVALID_PAYLOAD', 'vacuum must be a boolean')
    }
    const purgeOrphanAttachments = candidate.purgeOrphanAttachments === true
    const vacuum = candidate.vacuum === true
    if (!purgeOrphanAttachments && !vacuum) {
      throw new JimoError(
        'INVALID_PAYLOAD',
        'At least one of purgeOrphanAttachments or vacuum must be true'
      )
    }
    const sqliteBytesBefore = safeFileSize(this.sqlitePath)
    const walBytesBefore = safeFileSize(`${this.sqlitePath}-wal`)
    let purgedAttachmentCount = 0
    let reclaimedAttachmentBytes = 0
    if (purgeOrphanAttachments) {
      const result = this.attachmentStorage.purgeOrphanAttachments(
        () => this.engine.collectReferencedAttachmentIds(),
        {
          nowMs: this.nowProvider(),
          ...(this.orphanAttachmentGraceMs === undefined
            ? {}
            : { graceMs: this.orphanAttachmentGraceMs })
        }
      )
      purgedAttachmentCount = result.purgedAttachmentCount
      reclaimedAttachmentBytes = result.reclaimedAttachmentBytes
    }
    if (vacuum) {
      this.engine.vacuum()
    }
    return {
      purgedAttachmentCount,
      reclaimedAttachmentBytes,
      vacuumed: vacuum,
      sqliteBytesBefore,
      sqliteBytesAfter: safeFileSize(this.sqlitePath),
      walBytesBefore,
      walBytesAfter: safeFileSize(`${this.sqlitePath}-wal`)
    }
  }

  async listBases(): Promise<CatalogBase[]> {
    return this.engine.listBases()
  }

  async createBase(input: CreateBaseInput): Promise<CatalogBase> {
    const base = await this.engine.createBase(input)
    this.workspaceChanges.emit({ scope: 'catalog', baseId: base.baseId })
    return base
  }

  async updateBase(input: UpdateBaseInput): Promise<CatalogBase> {
    const base = await this.engine.updateBase(input)
    this.workspaceChanges.emit({ scope: 'catalog', baseId: base.baseId })
    return base
  }

  async deleteBase(baseId: string): Promise<void> {
    await this.engine.deleteBase(baseId)
    this.workspaceChanges.emit({ scope: 'catalog', baseId })
  }

  async getBaseSchema(baseId: string): Promise<BaseSchemaSnapshot> {
    return this.engine.getBaseSchema(baseId)
  }

  async listStarterTemplates(): Promise<StarterTemplateSummary[]> {
    return this.engine.listStarterTemplates()
  }

  async instantiateStarterTemplate(
    input: InstantiateStarterTemplateInput
  ): Promise<InstantiateStarterTemplateResult> {
    const result = await this.engine.instantiateStarterTemplate(input)
    this.workspaceChanges.emit({
      scope: 'catalog',
      baseId: result.base.baseId,
      tableId: result.primaryTableId
    })
    return result
  }

  async createTable(input: CreateTableInput): Promise<CatalogTable> {
    const table = await this.engine.createTable(input)
    this.workspaceChanges.emit({
      scope: 'catalog',
      baseId: table.baseId,
      tableId: table.tableId
    })
    return table
  }

  async renameTable(
    baseId: string,
    tableId: string,
    displayName: string
  ): Promise<CatalogTable> {
    const table = await this.engine.renameTable(baseId, tableId, displayName)
    this.workspaceChanges.emit({ scope: 'catalog', baseId, tableId })
    return table
  }

  async reorderTable(
    baseId: string,
    tableId: string,
    targetOrder: number
  ): Promise<CatalogTable[]> {
    const tables = await this.engine.reorderTable(baseId, tableId, targetOrder)
    this.workspaceChanges.emit({ scope: 'catalog', baseId })
    return tables
  }

  async duplicateTable(input: DuplicateTableInput): Promise<CatalogTable> {
    const table = await this.engine.duplicateTable(input)
    this.workspaceChanges.emit({
      scope: 'catalog',
      baseId: input.baseId,
      tableId: table.tableId
    })
    return table
  }

  async softDeleteTable(baseId: string, tableId: string): Promise<void> {
    await this.engine.softDeleteTable(baseId, tableId)
    this.workspaceChanges.emit({ scope: 'catalog', baseId, tableId })
    this.workspaceChanges.emit({ scope: 'trash', baseId, tableId })
  }

  async restoreTable(baseId: string, tableId: string): Promise<CatalogTable> {
    const table = await this.engine.restoreTable(baseId, tableId)
    this.workspaceChanges.emit({ scope: 'catalog', baseId, tableId })
    this.workspaceChanges.emit({ scope: 'trash', baseId, tableId })
    return table
  }

  async purgeTable(baseId: string, tableId: string): Promise<void> {
    await this.engine.purgeTable(baseId, tableId)
    this.workspaceChanges.emit({ scope: 'catalog', baseId, tableId })
    this.workspaceChanges.emit({ scope: 'trash', baseId, tableId })
  }

  async createField(input: CreateFieldInput): Promise<CatalogField> {
    const field = await this.engine.createField(input)
    this.workspaceChanges.emit({
      scope: 'catalog',
      baseId: input.baseId,
      tableId: input.tableId
    })
    return field
  }

  async updateField(input: UpdateFieldInput): Promise<CatalogField> {
    const field = await this.engine.updateField(input)
    this.workspaceChanges.emit({
      scope: 'catalog',
      baseId: input.baseId,
      tableId: input.tableId
    })
    return field
  }

  async deleteField(baseId: string, tableId: string, fieldId: string): Promise<void> {
    await this.engine.deleteField(baseId, tableId, fieldId)
    this.workspaceChanges.emit({ scope: 'catalog', baseId, tableId })
  }

  async listViews(baseId: string, tableId: string): Promise<NamedView[]> {
    return this.engine.listViews(baseId, tableId)
  }

  async saveView(input: SaveViewInput): Promise<NamedView> {
    const view = await this.engine.saveView(input)
    this.workspaceChanges.emit({
      scope: 'views',
      baseId: input.baseId,
      tableId: input.tableId
    })
    return view
  }

  async deleteView(baseId: string, tableId: string, viewId: string): Promise<void> {
    await this.engine.deleteView(baseId, tableId, viewId)
    this.workspaceChanges.emit({ scope: 'views', baseId, tableId })
  }

  async queryRecords(
    baseId: string,
    tableId: string,
    query: RecordQueryRequest
  ): Promise<RecordQueryResponse> {
    return this.engine.queryRecords(baseId, tableId, query)
  }

  async getRecord(baseId: string, tableId: string, recordId: string): Promise<DataRecord> {
    return this.engine.getRecord(baseId, tableId, recordId)
  }

  async listRecordBacklinks(
    baseId: string,
    tableId: string,
    recordId: string,
    options?: ListRecordBacklinksOptions
  ): Promise<RecordBacklinkGroup[]> {
    return this.engine.listRecordBacklinks(baseId, tableId, recordId, options)
  }

  async searchBaseRecords(
    baseId: string,
    keyword: string,
    options?: BaseRecordSearchOptions
  ): Promise<BaseRecordSearchResponse> {
    return this.engine.searchBaseRecords(baseId, keyword, options)
  }

  async commitChangeSet(
    baseId: string,
    tableId: string,
    request: CommitChangeSetRequest
  ): Promise<CommitChangeSetResponse> {
    const response = await this.engine.commitChangeSet(baseId, tableId, request)
    // The live-event origin must reflect the actual transport channel, not the caller-supplied
    // provenance: a LAN browser sends provenance "ui", which Electron would filter as its own.
    const origin = this.workspaceChanges.hasExplicitOrigin()
      ? this.workspaceChanges.currentOrigin()
      : (request.provenance ?? 'ui')
    this.workspaceChanges.emit({ scope: 'records', origin, baseId, tableId })
    if (request.operations.some((op) => op.kind === 'DELETE' || op.kind === 'RESTORE')) {
      this.workspaceChanges.emit({ scope: 'trash', origin, baseId, tableId })
    }
    return response
  }

  async listTrashTables(baseId: string): Promise<TrashTableItem[]> {
    return this.engine.listTrashTables(baseId)
  }

  async listTrashRecords(baseId: string, tableId?: string): Promise<TrashRecordItem[]> {
    return this.engine.listTrashRecords(baseId, tableId)
  }

  async purgeRecord(baseId: string, tableId: string, recordId: string): Promise<void> {
    await this.engine.purgeRecord(baseId, tableId, recordId)
    this.workspaceChanges.emit({ scope: 'trash', baseId, tableId })
  }

  async emptyBaseTrash(
    baseId: string
  ): Promise<{ purgedTables: number; purgedRecords: number }> {
    const result = await this.engine.emptyBaseTrash(baseId)
    this.workspaceChanges.emit({ scope: 'trash', baseId })
    return result
  }

  async previewTabularImport(
    format: TabularFormat,
    fileBytesBase64: string
  ): Promise<TabularImportPreview> {
    return this.engine.previewTabularImport(format, fileBytesBase64)
  }

  async executeTabularImport(input: TabularImportRequest): Promise<TabularImportResult> {
    const result = await this.engine.executeTabularImport(input)
    const origin = this.workspaceChanges.currentOrigin('import')
    this.workspaceChanges.emit({
      scope: 'records',
      origin,
      baseId: input.baseId,
      tableId: input.tableId
    })
    if (result.createdFieldIds.length > 0) {
      this.workspaceChanges.emit({
        scope: 'catalog',
        origin,
        baseId: input.baseId,
        tableId: input.tableId
      })
    }
    return result
  }

  async exportTabular(input: ExportTabularInput): Promise<ExportTabularOutput> {
    return this.engine.exportTabular(input)
  }

  async saveAttachment(input: UploadAttachmentInput): Promise<AttachmentItemMetadata> {
    return this.attachmentStorage.save(input)
  }

  async readAttachmentBytes(attachmentId: string): Promise<{
    metadata: AttachmentItemMetadata
    bytesBase64: string
  }> {
    return this.attachmentStorage.readAttachmentBytes(attachmentId)
  }


}
