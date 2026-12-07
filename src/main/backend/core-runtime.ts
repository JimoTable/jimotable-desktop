import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createServer } from 'node:net'
import type { FastifyRequest } from 'fastify'
import {
  type AttachmentItemMetadata,
  type BaseSchemaSnapshot,
  type CatalogBase,
  type CatalogField,
  type CatalogTable,
  type NamedView,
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
  ExportTabularInput,
  ExportTabularOutput,
  JimoBackendApi,
  SaveViewInput,
  UpdateBaseInput,
  UpdateFieldInput,
  UploadAttachmentInput
} from '@shared/rpc/backend-rpc-contract'
import type {
  DetectedMcpClientStatus,
  LocalAccessConfig,
  McpClientAgentId,
  RuntimeStatusSnapshot,
  UpdateLocalAccessConfigInput
} from '@shared/runtime-config/access-config-types'
import { TableEngine } from '../table-engine/table-engine'
import { LocalAttachmentStorage } from '../table-engine/local-attachment-storage'
import { HttpApiServer, type HttpApiRuntimeControl } from '../server/http-api-server'
import { AgentMcpConfigInjector, type McpServerCommand } from '../mcp/agent-mcp-config-injector'
import { AccessConfigStore } from './access-config-store'
import { listLanIpv4Addresses } from './lan-network-addresses'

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
  resolveRemoteAddress?: (request: FastifyRequest) => string | undefined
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

function collectMcpCliEntryCandidates(context: McpStdioCommandContext): string[] {
  const candidates = new Set<string>()
  const add = (candidate: string | undefined): void => {
    if (!candidate) {
      return
    }
    const resolved = resolve(candidate)
    if (!isElectronMainEntry(resolved)) {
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

/** Local runtime facade: workspace lifecycle, HTTP server, MCP client config and Phase 4 basics. */
export class BackendCore implements JimoBackendApi {
  readonly version: string
  readonly userDataDir: string
  readonly sqlitePath: string
  readonly attachmentsDir: string
  readonly engine: TableEngine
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
  private accessConfigQueue: Promise<unknown> = Promise.resolve()
  private pendingConfigRollback: LocalAccessConfig | undefined
  private pendingPortOverride: number | undefined

  constructor(options: BackendCoreOptions = {}) {
    this.version = options.version ?? '0.1.0'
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
    this.mcpInjector = new AgentMcpConfigInjector({
      homeDir: options.homeDir,
      configMap: options.configMap,
      serverCommand: this.mcpStdioCommand
    })
    this.engine = new TableEngine({ databasePath: this.sqlitePath })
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
        resolveRemoteAddress: this.httpServerOptions.resolveRemoteAddress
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
      mcpClients: this.mcpInjector.listStatuses()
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

  async injectMcpClientConfig(agentId: McpClientAgentId): Promise<DetectedMcpClientStatus> {
    return this.mcpInjector.inject(agentId)
  }

  async removeMcpClientConfig(agentId: McpClientAgentId): Promise<DetectedMcpClientStatus> {
    return this.mcpInjector.remove(agentId)
  }

  async exportWorkspaceBackup(destinationFilePath: string): Promise<{ exportedPath: string }> {
    return this.engine.exportBackup(destinationFilePath)
  }

  async importWorkspaceBackup(sourceFilePath: string): Promise<{ restoredBasesCount: number }> {
    return this.engine.importBackup(sourceFilePath)
  }

  async listBases(): Promise<CatalogBase[]> {
    return this.engine.listBases()
  }

  async createBase(input: CreateBaseInput): Promise<CatalogBase> {
    return this.engine.createBase(input)
  }

  async updateBase(input: UpdateBaseInput): Promise<CatalogBase> {
    return this.engine.updateBase(input)
  }

  async deleteBase(baseId: string): Promise<void> {
    return this.engine.deleteBase(baseId)
  }

  async getBaseSchema(baseId: string): Promise<BaseSchemaSnapshot> {
    return this.engine.getBaseSchema(baseId)
  }

  async createTable(input: CreateTableInput): Promise<CatalogTable> {
    return this.engine.createTable(input)
  }

  async renameTable(
    baseId: string,
    tableId: string,
    displayName: string
  ): Promise<CatalogTable> {
    return this.engine.renameTable(baseId, tableId, displayName)
  }

  async softDeleteTable(baseId: string, tableId: string): Promise<void> {
    return this.engine.softDeleteTable(baseId, tableId)
  }

  async restoreTable(baseId: string, tableId: string): Promise<CatalogTable> {
    return this.engine.restoreTable(baseId, tableId)
  }

  async purgeTable(baseId: string, tableId: string): Promise<void> {
    return this.engine.purgeTable(baseId, tableId)
  }

  async createField(input: CreateFieldInput): Promise<CatalogField> {
    return this.engine.createField(input)
  }

  async updateField(input: UpdateFieldInput): Promise<CatalogField> {
    return this.engine.updateField(input)
  }

  async deleteField(baseId: string, tableId: string, fieldId: string): Promise<void> {
    return this.engine.deleteField(baseId, tableId, fieldId)
  }

  async listViews(baseId: string, tableId: string): Promise<NamedView[]> {
    return this.engine.listViews(baseId, tableId)
  }

  async saveView(input: SaveViewInput): Promise<NamedView> {
    return this.engine.saveView(input)
  }

  async deleteView(baseId: string, tableId: string, viewId: string): Promise<void> {
    return this.engine.deleteView(baseId, tableId, viewId)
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

  async commitChangeSet(
    baseId: string,
    tableId: string,
    request: CommitChangeSetRequest
  ): Promise<CommitChangeSetResponse> {
    return this.engine.commitChangeSet(baseId, tableId, request)
  }

  async listTrashTables(baseId: string): Promise<TrashTableItem[]> {
    return this.engine.listTrashTables(baseId)
  }

  async listTrashRecords(baseId: string, tableId?: string): Promise<TrashRecordItem[]> {
    return this.engine.listTrashRecords(baseId, tableId)
  }

  async purgeRecord(baseId: string, tableId: string, recordId: string): Promise<void> {
    return this.engine.purgeRecord(baseId, tableId, recordId)
  }

  async emptyBaseTrash(
    baseId: string
  ): Promise<{ purgedTables: number; purgedRecords: number }> {
    return this.engine.emptyBaseTrash(baseId)
  }

  async previewTabularImport(
    format: TabularFormat,
    fileBytesBase64: string
  ): Promise<TabularImportPreview> {
    return this.engine.previewTabularImport(format, fileBytesBase64)
  }

  async executeTabularImport(input: TabularImportRequest): Promise<TabularImportResult> {
    return this.engine.executeTabularImport(input)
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
