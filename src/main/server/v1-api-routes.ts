import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { JimoError } from '@shared/errors/jimo-error'
import {
  MCP_CLIENT_AGENTS,
  type McpClientAgentId,
  type McpTransportMode
} from '@shared/runtime-config/access-config-types'
import type { LocalAccessConfig, RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import type {
  CommitChangeSetRequest,
  RecordQueryRequest
} from '@shared/query-dsl/query-dsl-types'
import type {
  CreateFieldInput,
  JimoBackendApi,
  SaveViewInput,
  UpdateFieldInput
} from '@shared/rpc/backend-rpc-contract'
import type {
  CleanupStorageInput,
  UpdateLocalAccessConfigInput
} from '@shared/runtime-config/access-config-types'
import type {
  ExportTabularInput,
  TabularExportValueMode
} from '@shared/rpc/backend-rpc-contract'
import type {
  BaseRecordSearchOptions,
  TabularFormat,
  TabularImportRequest
} from '@shared/catalog/catalog-types'
import type { InstantiateStarterTemplateInput } from '@shared/templates/starter-template-types'
import { buildDynamicOpenApiDocument } from './dynamic-openapi-document'
import { isLoopbackAddress, resolveRemoteAddress } from './lan-auth-guard'

export interface V1ApiRouteContext {
  version: string
  getAccessConfig: () => LocalAccessConfig
  resolveRemoteAddress?: (request: FastifyRequest) => string | undefined
  prepareAccessConfigForHttp: (
    input: UpdateLocalAccessConfigInput
  ) => Promise<RuntimeStatusSnapshot>
  rebindHttpServer: () => Promise<void>
  /** Optional so fake-API unit servers keep working without a live change hub. */
  runWithOrigin?: <T>(origin: 'lan_api', fn: () => T) => T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function bodyObject(request: FastifyRequest): Record<string, unknown> {
  if (!isRecord(request.body)) {
    throw new JimoError('INVALID_PAYLOAD', 'Request body must be a JSON object')
  }
  return request.body
}

function requiredString(
  body: Record<string, unknown>,
  key: string,
  label = key
): string {
  const value = body[key]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new JimoError('INVALID_PAYLOAD', `${label} is required`)
  }
  return value
}

function pathParam(request: FastifyRequest, key: string): string {
  const params = request.params as Record<string, string | undefined>
  const value = params[key]
  if (!value) {
    throw new JimoError('INVALID_PAYLOAD', `Missing path parameter: ${key}`)
  }
  return value
}

function loopbackFor(request: FastifyRequest, context: V1ApiRouteContext): boolean {
  return isLoopbackAddress(resolveRemoteAddress(request, context.resolveRemoteAddress))
}

function assertLoopback(
  request: FastifyRequest,
  context: V1ApiRouteContext,
  errorCode: 'UNAUTHORIZED_LAN' | 'FORBIDDEN' = 'UNAUTHORIZED_LAN'
): void {
  if (loopbackFor(request, context)) {
    return
  }
  throw new JimoError(
    errorCode,
    'This operation is only available from the loopback interface',
    { reason: 'loopback_required' }
  )
}

function redactRuntimeStatus(status: RuntimeStatusSnapshot): RuntimeStatusSnapshot {
  return {
    ...status,
    userDataDir: '',
    sqlitePath: '',
    attachmentsDir: '',
    mcpClients: [],
    mcpEnvironment: { ephemeralStdioPath: false, recommendedTransport: 'http' },
    mcpStdioCommand: { command: '', args: [] },
    accessConfig: {
      ...status.accessConfig,
      userDataDir: '',
      lanAccessKey: ''
    }
  }
}

function parseTabularFormat(value: unknown): TabularFormat {
  if (value === 'csv' || value === 'xlsx') {
    return value
  }
  throw new JimoError('INVALID_PAYLOAD', 'format must be csv or xlsx')
}

function parseExportValueMode(
  body: Record<string, unknown>
): TabularExportValueMode | undefined {
  const value = body.valueMode
  if (value === undefined) {
    return undefined
  }
  if (value === 'raw' || value === 'display') {
    return value
  }
  throw new JimoError('INVALID_PAYLOAD', "valueMode must be 'raw' or 'display'")
}

function optionalStringArray(body: Record<string, unknown>, key: string): string[] | undefined {
  const value = body[key]
  if (value === undefined) {
    return undefined
  }
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || entry.length === 0)) {
    throw new JimoError('INVALID_PAYLOAD', `${key} must be an array of non-empty strings`)
  }
  return value as string[]
}

function requiredBase64(body: Record<string, unknown>, key: string): string {
  const value = body[key]
  if (typeof value !== 'string') {
    throw new JimoError('INVALID_PAYLOAD', `${key} must be a base64 string`)
  }
  return value
}

function safeHeaderFileName(fileName: string): string {
  return fileName.replace(/["\r\n]/g, '_').slice(0, 200)
}

function optionalInjectionTransport(body: unknown): McpTransportMode | undefined {
  if (body === undefined || body === null) {
    return undefined
  }
  if (!isRecord(body)) {
    throw new JimoError('INVALID_PAYLOAD', 'Request body must be a JSON object')
  }
  const transport = body.transport
  if (transport === undefined || transport === null) {
    return undefined
  }
  if (transport === 'http' || transport === 'stdio') {
    return transport
  }
  throw new JimoError('INVALID_PAYLOAD', "transport must be 'http' or 'stdio'")
}

function parseAgentId(value: string): McpClientAgentId {
  if (!(MCP_CLIENT_AGENTS as readonly string[]).includes(value)) {
    throw new JimoError('INVALID_PAYLOAD', `Unknown MCP client agent: ${value}`)
  }
  return value as McpClientAgentId
}

const TEMPLATE_INSTANTIATE_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'templateId',
  'displayName',
  'includeSampleRecords'
])
const FORBIDDEN_REQUEST_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype'
])

/** POST /api/v1/templates/instantiate accepts one strict flat request shape only. */
function parseInstantiateTemplateBody(request: FastifyRequest): InstantiateStarterTemplateInput {
  const body = bodyObject(request)
  for (const key of Object.keys(body)) {
    if (FORBIDDEN_REQUEST_KEYS.has(key)) {
      throw new JimoError('INVALID_PAYLOAD', `Request body contains a forbidden key: ${key}`)
    }
    if (!TEMPLATE_INSTANTIATE_ALLOWED_KEYS.has(key)) {
      throw new JimoError('INVALID_PAYLOAD', `Unknown request field: ${key}`)
    }
  }
  if (typeof body.templateId !== 'string' || body.templateId.trim().length === 0) {
    throw new JimoError('INVALID_PAYLOAD', 'templateId is required')
  }
  if (typeof body.displayName !== 'string' || body.displayName.trim().length === 0) {
    throw new JimoError('INVALID_PAYLOAD', 'displayName is required')
  }
  if (
    Object.prototype.hasOwnProperty.call(body, 'includeSampleRecords') &&
    typeof body.includeSampleRecords !== 'boolean'
  ) {
    throw new JimoError('INVALID_PAYLOAD', 'includeSampleRecords must be a boolean')
  }
  return {
    templateId: body.templateId,
    displayName: body.displayName,
    ...(Object.prototype.hasOwnProperty.call(body, 'includeSampleRecords')
      ? { includeSampleRecords: body.includeSampleRecords as boolean }
      : {})
  }
}

export function registerV1ApiRoutes(
  app: FastifyInstance,
  api: JimoBackendApi,
  context: V1ApiRouteContext
): void {
  const ok = { ok: true }

  /** Every mutating route runs inside the LAN origin frame so its emitted event says `lan_api`. */
  const mutation = <H extends (request: FastifyRequest, reply: FastifyReply) => unknown>(
    handler: H
  ): H => {
    const runWithOrigin = context.runWithOrigin
    if (!runWithOrigin) {
      return handler
    }
    return ((request: FastifyRequest, reply: FastifyReply) =>
      runWithOrigin('lan_api', () => handler(request, reply))) as H
  }

  app.get('/api/v1/runtime/status', async (request) => {
    const status = await api.getRuntimeStatus()
    return loopbackFor(request, context) ? status : redactRuntimeStatus(status)
  })

  app.patch('/api/v1/runtime/access-config', mutation(async (request, reply) => {
    assertLoopback(request, context)
    const input = bodyObject(request) as UpdateLocalAccessConfigInput
    const status = await context.prepareAccessConfigForHttp(input)
    // Rebind after the response flushes so closing this server cannot await its own request.
    let rebindScheduled = false
    const scheduleRebind = (): void => {
      if (rebindScheduled) {
        return
      }
      rebindScheduled = true
      void context.rebindHttpServer().catch((error: unknown) => {
        process.stderr.write(
          `jimotable: access-config rebind failed: ${
            error instanceof Error ? error.message : String(error)
          }\n`
        )
      })
    }
    reply.raw.once('finish', scheduleRebind)
    reply.raw.once('close', scheduleRebind)
    return status
  }))

  app.post('/api/v1/runtime/mcp-clients/:agentId/inject', mutation(async (request) => {
    assertLoopback(request, context)
    return api.injectMcpClientConfig(
      parseAgentId(pathParam(request, 'agentId')),
      optionalInjectionTransport(request.body)
    )
  }))

  app.delete('/api/v1/runtime/mcp-clients/:agentId', mutation(async (request) => {
    assertLoopback(request, context)
    return api.removeMcpClientConfig(parseAgentId(pathParam(request, 'agentId')))
  }))

  // Host paths and raw config contents must never leak to LAN callers.
  app.post('/api/v1/runtime/mcp-diagnostics', mutation(async (request) => {
    assertLoopback(request, context, 'FORBIDDEN')
    return api.diagnoseMcpSetup()
  }))

  app.get('/api/v1/runtime/storage-stats', async (request) => {
    assertLoopback(request, context, 'FORBIDDEN')
    return api.getStorageStats()
  })

  app.post('/api/v1/runtime/storage-cleanup', mutation(async (request) => {
    assertLoopback(request, context, 'FORBIDDEN')
    const body = bodyObject(request)
    const input: CleanupStorageInput = {}
    if (body.purgeOrphanAttachments !== undefined) {
      if (typeof body.purgeOrphanAttachments !== 'boolean') {
        throw new JimoError('INVALID_PAYLOAD', 'purgeOrphanAttachments must be a boolean')
      }
      input.purgeOrphanAttachments = body.purgeOrphanAttachments
    }
    if (body.vacuum !== undefined) {
      if (typeof body.vacuum !== 'boolean') {
        throw new JimoError('INVALID_PAYLOAD', 'vacuum must be a boolean')
      }
      input.vacuum = body.vacuum
    }
    return api.cleanupStorage(input)
  }))

  const exportBackup = mutation(async (request: FastifyRequest) => {
    assertLoopback(request, context)
    const destinationFilePath = requiredString(
      bodyObject(request),
      'destinationFilePath',
      'destinationFilePath'
    )
    return api.exportWorkspaceBackup(destinationFilePath)
  })
  const importBackup = mutation(async (request: FastifyRequest) => {
    assertLoopback(request, context)
    const sourceFilePath = requiredString(bodyObject(request), 'sourceFilePath', 'sourceFilePath')
    return api.importWorkspaceBackup(sourceFilePath)
  })
  for (const prefix of ['/api/v1/runtime/backup', '/api/v1/runtime/workspace']) {
    app.post(`${prefix}/export`, exportBackup)
    app.post(`${prefix}/import`, importBackup)
  }

  app.post('/api/v1/tabular/preview', async (request) => {
    const body = bodyObject(request)
    return api.previewTabularImport(
      parseTabularFormat(body.format),
      requiredBase64(body, 'fileBytesBase64')
    )
  })

  app.post('/api/v1/bases/:baseId/tables/:tableId/tabular/import', mutation(async (request) => {
    const body = bodyObject(request)
    return api.executeTabularImport({
      ...body,
      baseId: pathParam(request, 'baseId'),
      tableId: pathParam(request, 'tableId'),
      format: parseTabularFormat(body.format),
      fileBytesBase64: requiredBase64(body, 'fileBytesBase64')
    } as unknown as TabularImportRequest)
  }))

  app.post('/api/v1/bases/:baseId/tables/:tableId/tabular/export', async (request) => {
    const body = bodyObject(request)
    const fieldIds = optionalStringArray(body, 'fieldIds')
    const recordIds = optionalStringArray(body, 'recordIds')
    const valueMode = parseExportValueMode(body)
    return api.exportTabular({
      ...body,
      baseId: pathParam(request, 'baseId'),
      tableId: pathParam(request, 'tableId'),
      format: parseTabularFormat(body.format),
      ...(fieldIds === undefined ? {} : { fieldIds }),
      ...(recordIds === undefined ? {} : { recordIds }),
      ...(valueMode === undefined ? {} : { valueMode })
    } as unknown as ExportTabularInput)
  })

  app.post('/api/v1/attachments', mutation(async (request) =>
    api.saveAttachment({
      fileName: requiredString(bodyObject(request), 'fileName', 'Attachment fileName'),
      mimeType: requiredString(bodyObject(request), 'mimeType', 'Attachment MIME type'),
      bytesBase64: requiredBase64(bodyObject(request), 'bytesBase64')
    })
  ))

  app.get('/api/v1/attachments/:attachmentId/metadata', async (request) => {
    const attachment = await api.readAttachmentBytes(pathParam(request, 'attachmentId'))
    return attachment.metadata
  })

  app.get('/api/v1/attachments/:attachmentId', async (request, reply) => {
    const attachment = await api.readAttachmentBytes(pathParam(request, 'attachmentId'))
    const bytes = Buffer.from(attachment.bytesBase64, 'base64')
    const safeName = safeHeaderFileName(attachment.metadata.fileName)
    const asciiName = safeName.replace(/[^\x20-\x7e]/g, '_')
    reply.header('Content-Type', attachment.metadata.mimeType)
    reply.header(
      'Content-Disposition',
      `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(attachment.metadata.fileName)}`
    )
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Content-Length', String(bytes.length))
    reply.header('X-Jimo-Attachment-Id', attachment.metadata.attachmentId)
    reply.header('X-Jimo-Attachment-Sha256', attachment.metadata.sha256)
    return reply.send(bytes)
  })

  app.get('/api/v1/openapi.json', async () => buildDynamicOpenApiDocument(api, context.version))

  app.get('/api/v1/bases', async () => api.listBases())
  app.post('/api/v1/bases', mutation(async (request) => {
    const displayName = requiredString(bodyObject(request), 'displayName', 'Base display name')
    return api.createBase({ displayName })
  }))

  app.get('/api/v1/templates', async () => api.listStarterTemplates())
  app.post('/api/v1/templates/instantiate', mutation(async (request) => {
    return api.instantiateStarterTemplate(parseInstantiateTemplateBody(request))
  }))
  app.patch('/api/v1/bases/:baseId', mutation(async (request) => {
    const baseId = pathParam(request, 'baseId')
    const displayName = requiredString(bodyObject(request), 'displayName', 'Base display name')
    return api.updateBase({ baseId, displayName })
  }))
  app.delete('/api/v1/bases/:baseId', mutation(async (request) => {
    await api.deleteBase(pathParam(request, 'baseId'))
    return ok
  }))
  app.get('/api/v1/bases/:baseId/schema', async (request) =>
    api.getBaseSchema(pathParam(request, 'baseId'))
  )

  app.post('/api/v1/bases/:baseId/records/search', async (request) => {
    const baseId = pathParam(request, 'baseId')
    const body = bodyObject(request)
    if (typeof body.keyword !== 'string') {
      throw new JimoError('INVALID_PAYLOAD', 'keyword must be a string')
    }
    const options: BaseRecordSearchOptions = {}
    if (body.limit !== undefined) {
      if (typeof body.limit !== 'number') {
        throw new JimoError('INVALID_PAYLOAD', 'limit must be a number')
      }
      options.limit = body.limit
    }
    if (body.limitPerTable !== undefined) {
      if (typeof body.limitPerTable !== 'number') {
        throw new JimoError('INVALID_PAYLOAD', 'limitPerTable must be a number')
      }
      options.limitPerTable = body.limitPerTable
    }
    if (body.tableIds !== undefined) {
      if (!Array.isArray(body.tableIds) || body.tableIds.some((entry) => typeof entry !== 'string')) {
        throw new JimoError('INVALID_PAYLOAD', 'tableIds must be an array of table ids')
      }
      options.tableIds = body.tableIds as string[]
    }
    if (body.preferredTableId !== undefined) {
      if (typeof body.preferredTableId !== 'string') {
        throw new JimoError('INVALID_PAYLOAD', 'preferredTableId must be a string')
      }
      options.preferredTableId = body.preferredTableId
    }
    return api.searchBaseRecords(
      baseId,
      body.keyword,
      Object.keys(options).length === 0 ? undefined : options
    )
  })

  app.post('/api/v1/bases/:baseId/tables', mutation(async (request) => {
    const baseId = pathParam(request, 'baseId')
    const body = bodyObject(request)
    const displayName = requiredString(body, 'displayName', 'Table display name')
    const initialFields = Array.isArray(body.initialFields)
      ? (body.initialFields as never[])
      : undefined
    return api.createTable({ baseId, displayName, initialFields })
  }))
  app.patch('/api/v1/bases/:baseId/tables/:tableId', mutation(async (request) => {
    const baseId = pathParam(request, 'baseId')
    const tableId = pathParam(request, 'tableId')
    const displayName = requiredString(bodyObject(request), 'displayName', 'Table display name')
    return api.renameTable(baseId, tableId, displayName)
  }))
  app.patch('/api/v1/bases/:baseId/tables/:tableId/order', mutation(async (request) => {
    const body = bodyObject(request)
    if (typeof body.targetOrder !== 'number') {
      throw new JimoError('INVALID_PAYLOAD', 'targetOrder must be a number')
    }
    return api.reorderTable(
      pathParam(request, 'baseId'),
      pathParam(request, 'tableId'),
      body.targetOrder
    )
  }))
  app.post('/api/v1/bases/:baseId/tables/:tableId/duplicate', mutation(async (request) => {
    const baseId = pathParam(request, 'baseId')
    const sourceTableId = pathParam(request, 'tableId')
    const body = bodyObject(request)
    const displayName = requiredString(body, 'displayName', 'Table display name')
    if (body.includeRecords !== undefined && typeof body.includeRecords !== 'boolean') {
      throw new JimoError('INVALID_PAYLOAD', 'includeRecords must be a boolean')
    }
    return api.duplicateTable({
      baseId,
      sourceTableId,
      displayName,
      ...(body.includeRecords === undefined
        ? {}
        : { includeRecords: body.includeRecords as boolean })
    })
  }))
  app.delete('/api/v1/bases/:baseId/tables/:tableId', mutation(async (request) => {
    await api.softDeleteTable(pathParam(request, 'baseId'), pathParam(request, 'tableId'))
    return ok
  }))
  app.post('/api/v1/bases/:baseId/tables/:tableId/restore', mutation(async (request) =>
    api.restoreTable(pathParam(request, 'baseId'), pathParam(request, 'tableId'))
  ))
  app.delete('/api/v1/bases/:baseId/tables/:tableId/purge', mutation(async (request) => {
    await api.purgeTable(pathParam(request, 'baseId'), pathParam(request, 'tableId'))
    return ok
  }))

  app.post('/api/v1/bases/:baseId/tables/:tableId/fields', mutation(async (request) => {
    const baseId = pathParam(request, 'baseId')
    const tableId = pathParam(request, 'tableId')
    return api.createField({
      ...bodyObject(request),
      baseId,
      tableId
    } as unknown as CreateFieldInput)
  }))
  app.patch('/api/v1/bases/:baseId/tables/:tableId/fields/:fieldId', mutation(async (request) => {
    const baseId = pathParam(request, 'baseId')
    const tableId = pathParam(request, 'tableId')
    return api.updateField({
      ...bodyObject(request),
      baseId,
      tableId,
      fieldId: pathParam(request, 'fieldId')
    } as unknown as UpdateFieldInput)
  }))
  app.delete('/api/v1/bases/:baseId/tables/:tableId/fields/:fieldId', mutation(async (request) => {
    await api.deleteField(
      pathParam(request, 'baseId'),
      pathParam(request, 'tableId'),
      pathParam(request, 'fieldId')
    )
    return ok
  }))

  app.get('/api/v1/bases/:baseId/tables/:tableId/views', async (request) =>
    api.listViews(pathParam(request, 'baseId'), pathParam(request, 'tableId'))
  )
  app.post('/api/v1/bases/:baseId/tables/:tableId/views', mutation(async (request) => {
    const baseId = pathParam(request, 'baseId')
    const tableId = pathParam(request, 'tableId')
    return api.saveView({
      ...bodyObject(request),
      baseId,
      tableId
    } as unknown as SaveViewInput)
  }))
  app.delete(
    '/api/v1/bases/:baseId/tables/:tableId/views/:viewId',
    mutation(async (request) => {
      await api.deleteView(
        pathParam(request, 'baseId'),
        pathParam(request, 'tableId'),
        pathParam(request, 'viewId')
      )
      return ok
    })
  )

  app.post(
    '/api/v1/bases/:baseId/tables/:tableId/records/query',
    async (request) => {
      const body = bodyObject(request)
      return api.queryRecords(
        pathParam(request, 'baseId'),
        pathParam(request, 'tableId'),
        body as unknown as RecordQueryRequest
      )
    }
  )
  app.get(
    '/api/v1/bases/:baseId/tables/:tableId/records/:recordId',
    async (request) =>
      api.getRecord(
        pathParam(request, 'baseId'),
        pathParam(request, 'tableId'),
        pathParam(request, 'recordId')
      )
  )
  app.get(
    '/api/v1/bases/:baseId/tables/:tableId/records/:recordId/backlinks',
    async (request) => {
      const query = isRecord(request.query) ? request.query : {}
      const rawLimit = query.limitPerField
      let options: { limitPerField?: number } | undefined
      if (rawLimit !== undefined) {
        if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit)) {
          throw new JimoError('INVALID_PAYLOAD', 'limitPerField must be a positive integer')
        }
        const limitPerField = Number(rawLimit)
        if (!Number.isSafeInteger(limitPerField)) {
          throw new JimoError('INVALID_PAYLOAD', 'limitPerField must be a positive integer')
        }
        options = { limitPerField }
      }
      return api.listRecordBacklinks(
        pathParam(request, 'baseId'),
        pathParam(request, 'tableId'),
        pathParam(request, 'recordId'),
        options
      )
    }
  )
  app.post(
    '/api/v1/bases/:baseId/tables/:tableId/records/change-sets:commit',
    mutation(async (request) =>
      api.commitChangeSet(
        pathParam(request, 'baseId'),
        pathParam(request, 'tableId'),
        bodyObject(request) as unknown as CommitChangeSetRequest
      )
    )
  )

  app.get('/api/v1/bases/:baseId/trash/tables', async (request) =>
    api.listTrashTables(pathParam(request, 'baseId'))
  )
  app.get('/api/v1/bases/:baseId/trash/records', async (request) => {
    const query = isRecord(request.query) ? request.query : {}
    const tableId = typeof query.tableId === 'string' ? query.tableId : undefined
    return api.listTrashRecords(pathParam(request, 'baseId'), tableId)
  })
  app.delete(
    '/api/v1/bases/:baseId/tables/:tableId/trash/:recordId',
    mutation(async (request) => {
      await api.purgeRecord(
        pathParam(request, 'baseId'),
        pathParam(request, 'tableId'),
        pathParam(request, 'recordId')
      )
      return ok
    })
  )
  app.delete('/api/v1/bases/:baseId/trash', mutation(async (request) =>
    api.emptyBaseTrash(pathParam(request, 'baseId'))
  ))
}
