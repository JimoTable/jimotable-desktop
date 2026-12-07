import { JimoError } from '@shared/errors/jimo-error'
import { JIMO_ERROR_CODES, type JimoErrorCode, type JimoErrorPayload } from '@shared/errors/jimo-error'
import type { JimoBackendApi } from '@shared/rpc/backend-rpc-contract'
import type { AttachmentItemMetadata, TabularFormat } from '@shared/catalog/catalog-types'

export const LAN_ACCESS_KEY_STORAGE_KEY = 'jimo.lanAccessKey'

export interface RuntimeTransportOptions {
  baseUrl?: string
  fetchImpl?: typeof fetch
  requestAccessKey?: () => Promise<string | null>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toJimoError(body: unknown, fallbackStatus: number): JimoError {
  if (isRecord(body) && isRecord(body.error)) {
    const payload = body.error as Partial<JimoErrorPayload>
    const code =
      typeof payload.code === 'string' &&
      (JIMO_ERROR_CODES as readonly string[]).includes(payload.code)
        ? (payload.code as JimoErrorCode)
        : 'INTERNAL_ERROR'
    const message =
      typeof payload.message === 'string' && payload.message.length > 0
        ? payload.message
        : `HTTP ${fallbackStatus}`
    return new JimoError(
      code,
      message,
      isRecord(payload.details) ? (payload.details as Record<string, unknown>) : undefined
    )
  }
  return new JimoError('INTERNAL_ERROR', `HTTP ${fallbackStatus}`)
}

function fromBridgeError(error: unknown): never {
  if (error instanceof JimoError) {
    throw error
  }
  if (isRecord(error) && typeof error.code === 'string' && typeof error.message === 'string') {
    const code = (JIMO_ERROR_CODES as readonly string[]).includes(error.code)
      ? (error.code as JimoErrorCode)
      : 'INTERNAL_ERROR'
    throw new JimoError(
      code,
      error.message,
      isRecord(error.details) ? (error.details as Record<string, unknown>) : undefined
    )
  }
  throw new JimoError(
    'INTERNAL_ERROR',
    error instanceof Error ? error.message : String(error)
  )
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

async function defaultRequestAccessKey(): Promise<string | null> {
  if (typeof window === 'undefined' || typeof window.prompt !== 'function') {
    return null
  }
  const value = window.prompt('请输入局域网访问口令（X-Jimo-Access-Key）')
  const trimmed = value?.trim() ?? ''
  return trimmed.length > 0 ? trimmed : null
}

function toCloneableIpcArg(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value
  }
  // Electron IPC uses Structured Clone, which rejects Vue/Pinia reactive Proxy objects.
  return JSON.parse(JSON.stringify(value))
}

function encodeSegment(value: string): string {
  return encodeURIComponent(value)
}

/** Two-mode transport: Electron IPC when available, otherwise the Phase 2 Fastify API. */
export class RuntimeTransport implements JimoBackendApi {
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly requestAccessKey: () => Promise<string | null>

  constructor(options: RuntimeTransportOptions = {}) {
    this.baseUrl = options.baseUrl?.replace(/\/$/, '') ?? ''
    this.fetchImpl =
      options.fetchImpl ??
      ((input, init) => {
        if (typeof fetch !== 'function') {
          throw new JimoError('INTERNAL_ERROR', 'fetch is not available')
        }
        return fetch(input, init)
      })
    this.requestAccessKey = options.requestAccessKey ?? defaultRequestAccessKey
  }

  private get isElectron(): boolean {
    return typeof window !== 'undefined' && window.jimoDesktop?.isElectron === true
  }

  private storage(): Storage | undefined {
    try {
      return typeof window !== 'undefined' ? window.sessionStorage : undefined
    } catch {
      return undefined
    }
  }

  private async invokeElectron<T>(method: keyof JimoBackendApi, args: unknown[]): Promise<T> {
    const bridge = typeof window !== 'undefined' ? window.jimoDesktop : undefined
    if (!bridge) {
      throw new JimoError('INTERNAL_ERROR', 'Electron IPC bridge is unavailable')
    }
    try {
      const plainArgs = args.map(toCloneableIpcArg)
      const envelope = await bridge.invoke(
        method,
        ...(plainArgs as Parameters<JimoBackendApi[typeof method]>)
      )
      if (isRecord(envelope) && typeof envelope.ok === 'boolean') {
        if (envelope.ok) {
          return envelope.result as T
        }
        const payload: Record<string, unknown> = isRecord(envelope.error)
          ? envelope.error
          : {}
        const code =
          typeof payload.code === 'string' &&
          (JIMO_ERROR_CODES as readonly string[]).includes(payload.code)
            ? (payload.code as JimoErrorCode)
            : 'INTERNAL_ERROR'
        throw new JimoError(
          code,
          typeof payload.message === 'string' ? payload.message : 'Backend request failed',
          isRecord(payload.details) ? payload.details : undefined
        )
      }
      return envelope as T
    } catch (error) {
      return fromBridgeError(error)
    }
  }

  private async request<T>(
    httpMethod: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`
    const storage = this.storage()
    let accessKey = storage?.getItem(LAN_ACCESS_KEY_STORAGE_KEY) ?? ''
    let attemptedPrompt = false
    for (;;) {
      const headers: Record<string, string> = { accept: 'application/json' }
      if (body !== undefined) {
        headers['content-type'] = 'application/json'
      }
      if (accessKey.length > 0) {
        headers['x-jimo-access-key'] = accessKey
      }
      const response = await this.fetchImpl(url, {
        method: httpMethod,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
      })
      const text = await response.text()
      let parsed: unknown
      try {
        parsed = text.length > 0 ? (JSON.parse(text) as unknown) : undefined
      } catch {
        parsed = undefined
      }
      if (response.ok) {
        return parsed as T
      }
      const error = toJimoError(parsed, response.status)
      if (
        response.status === 401 &&
        error.code === 'UNAUTHORIZED_LAN' &&
        !attemptedPrompt
      ) {
        attemptedPrompt = true
        const prompted = await this.requestAccessKey()
        if (!prompted) {
          throw error
        }
        accessKey = prompted
        storage?.setItem(LAN_ACCESS_KEY_STORAGE_KEY, prompted)
        continue
      }
      throw error
    }
  }

  private async call<T>(method: keyof JimoBackendApi, args: unknown[]): Promise<T> {
    if (this.isElectron) {
      return this.invokeElectron<T>(method, args)
    }
    return this.callHttp<T>(method, args)
  }

  private async callHttp<T>(method: keyof JimoBackendApi, args: unknown[]): Promise<T> {
    switch (method) {
      case 'getRuntimeStatus':
        return this.request<T>('GET', '/api/v1/runtime/status')
      case 'updateAccessConfig':
        return this.request<T>('PATCH', '/api/v1/runtime/access-config', args[0])
      case 'injectMcpClientConfig':
        return this.request<T>(
          'POST',
          `/api/v1/runtime/mcp-clients/${encodeSegment(String(args[0]))}/inject`
        )
      case 'removeMcpClientConfig':
        return this.request<T>(
          'DELETE',
          `/api/v1/runtime/mcp-clients/${encodeSegment(String(args[0]))}`
        )
      case 'exportWorkspaceBackup':
        return this.request<T>('POST', '/api/v1/runtime/backup/export', {
          destinationFilePath: args[0]
        })
      case 'importWorkspaceBackup':
        return this.request<T>('POST', '/api/v1/runtime/backup/import', {
          sourceFilePath: args[0]
        })
      case 'listBases':
        return this.request<T>('GET', '/api/v1/bases')
      case 'createBase':
        return this.request<T>('POST', '/api/v1/bases', args[0])
      case 'updateBase': {
        const input = args[0] as { baseId: string; displayName: string }
        return this.request<T>('PATCH', `/api/v1/bases/${encodeSegment(input.baseId)}`, {
          displayName: input.displayName
        })
      }
      case 'deleteBase':
        return this.request<T>('DELETE', `/api/v1/bases/${encodeSegment(String(args[0]))}`)
      case 'getBaseSchema':
        return this.request<T>('GET', `/api/v1/bases/${encodeSegment(String(args[0]))}/schema`)
      case 'createTable': {
        const input = args[0] as { baseId: string }
        return this.request<T>(
          'POST',
          `/api/v1/bases/${encodeSegment(input.baseId)}/tables`,
          args[0]
        )
      }
      case 'renameTable': {
        const [baseId, tableId, displayName] = args as [string, string, string]
        return this.request<T>(
          'PATCH',
          `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}`,
          { displayName }
        )
      }
      case 'softDeleteTable': {
        const [baseId, tableId] = args as [string, string]
        return this.request<T>(
          'DELETE',
          `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}`
        )
      }
      case 'restoreTable': {
        const [baseId, tableId] = args as [string, string]
        return this.request<T>(
          'POST',
          `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/restore`
        )
      }
      case 'purgeTable': {
        const [baseId, tableId] = args as [string, string]
        return this.request<T>(
          'DELETE',
          `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/purge`
        )
      }
      case 'createField': {
        const input = args[0] as { baseId: string; tableId: string }
        return this.request<T>(
          'POST',
          `/api/v1/bases/${encodeSegment(input.baseId)}/tables/${encodeSegment(input.tableId)}/fields`,
          input
        )
      }
      case 'updateField': {
        const input = args[0] as { baseId: string; tableId: string; fieldId: string }
        return this.request<T>(
          'PATCH',
          `/api/v1/bases/${encodeSegment(input.baseId)}/tables/${encodeSegment(input.tableId)}/fields/${encodeSegment(input.fieldId)}`,
          input
        )
      }
      case 'deleteField': {
        const [baseId, tableId, fieldId] = args as [string, string, string]
        return this.request<T>(
          'DELETE',
          `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/fields/${encodeSegment(fieldId)}`
        )
      }
      case 'listViews': {
        const [baseId, tableId] = args as [string, string]
        return this.request<T>(
          'GET',
          `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/views`
        )
      }
      case 'saveView': {
        const input = args[0] as { baseId: string; tableId: string }
        return this.request<T>(
          'POST',
          `/api/v1/bases/${encodeSegment(input.baseId)}/tables/${encodeSegment(input.tableId)}/views`,
          input
        )
      }
      case 'deleteView': {
        const [baseId, tableId, viewId] = args as [string, string, string]
        return this.request<T>(
          'DELETE',
          `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/views/${encodeSegment(viewId)}`
        )
      }
      case 'queryRecords': {
        const [baseId, tableId, query] = args as [string, string, unknown]
        return this.request<T>(
          'POST',
          `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/records/query`,
          query
        )
      }
      case 'getRecord': {
        const [baseId, tableId, recordId] = args as [string, string, string]
        return this.request<T>(
          'GET',
          `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/records/${encodeSegment(recordId)}`
        )
      }
      case 'commitChangeSet': {
        const [baseId, tableId, request] = args as [string, string, unknown]
        return this.request<T>(
          'POST',
          `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/records/change-sets:commit`,
          request
        )
      }
      case 'listTrashTables':
        return this.request<T>(
          'GET',
          `/api/v1/bases/${encodeSegment(String(args[0]))}/trash/tables`
        )
      case 'listTrashRecords': {
        const [baseId, tableId] = args as [string, string | undefined]
        const query = tableId ? `?tableId=${encodeURIComponent(tableId)}` : ''
        return this.request<T>(
          'GET',
          `/api/v1/bases/${encodeSegment(baseId)}/trash/records${query}`
        )
      }
      case 'purgeRecord': {
        const [baseId, tableId, recordId] = args as [string, string, string]
        return this.request<T>(
          'DELETE',
          `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/trash/${encodeSegment(recordId)}`
        )
      }
      case 'emptyBaseTrash':
        return this.request<T>('DELETE', `/api/v1/bases/${encodeSegment(String(args[0]))}/trash`)
      case 'previewTabularImport':
        return this.request<T>('POST', '/api/v1/tabular/preview', {
          format: args[0],
          fileBytesBase64: args[1]
        })
      case 'executeTabularImport': {
        const input = args[0] as { baseId: string; tableId: string }
        return this.request<T>(
          'POST',
          `/api/v1/bases/${encodeSegment(input.baseId)}/tables/${encodeSegment(input.tableId)}/tabular/import`,
          input
        )
      }
      case 'exportTabular': {
        const input = args[0] as { baseId: string; tableId: string }
        return this.request<T>(
          'POST',
          `/api/v1/bases/${encodeSegment(input.baseId)}/tables/${encodeSegment(input.tableId)}/tabular/export`,
          input
        )
      }
      case 'saveAttachment':
        return this.request<T>('POST', '/api/v1/attachments', args[0])
      case 'readAttachmentBytes': {
        const attachmentId = String(args[0])
        return this.readAttachmentBytesHttp(attachmentId) as Promise<T>
      }
    }
  }

  private async readAttachmentBytesHttp(
    attachmentId: string
  ): Promise<{ metadata: AttachmentItemMetadata; bytesBase64: string }> {
    const metadata = await this.request<AttachmentItemMetadata>(
      'GET',
      `/api/v1/attachments/${encodeSegment(attachmentId)}/metadata`
    )
    const bytes = await this.requestBinary(`/api/v1/attachments/${encodeSegment(attachmentId)}`)
    return { metadata, bytesBase64: bytesToBase64(bytes) }
  }

  private async requestBinary(path: string): Promise<Uint8Array> {
    const url = `${this.baseUrl}${path}`
    const storage = this.storage()
    let accessKey = storage?.getItem(LAN_ACCESS_KEY_STORAGE_KEY) ?? ''
    let attemptedPrompt = false
    for (;;) {
      const headers: Record<string, string> = { accept: '*/*' }
      if (accessKey.length > 0) {
        headers['x-jimo-access-key'] = accessKey
      }
      const response = await this.fetchImpl(url, { method: 'GET', headers })
      if (response.ok) {
        return new Uint8Array(await response.arrayBuffer())
      }
      const text = await response.text()
      let parsed: unknown
      try {
        parsed = text.length > 0 ? (JSON.parse(text) as unknown) : undefined
      } catch {
        parsed = undefined
      }
      const error = toJimoError(parsed, response.status)
      if (
        response.status === 401 &&
        error.code === 'UNAUTHORIZED_LAN' &&
        !attemptedPrompt
      ) {
        attemptedPrompt = true
        const prompted = await this.requestAccessKey()
        if (!prompted) {
          throw error
        }
        accessKey = prompted
        storage?.setItem(LAN_ACCESS_KEY_STORAGE_KEY, prompted)
        continue
      }
      throw error
    }
  }

  async getRuntimeStatus(): ReturnType<JimoBackendApi['getRuntimeStatus']> {
    return this.call('getRuntimeStatus', [])
  }
  async updateAccessConfig(
    input: Parameters<JimoBackendApi['updateAccessConfig']>[0]
  ): ReturnType<JimoBackendApi['updateAccessConfig']> {
    return this.call('updateAccessConfig', [input])
  }
  async injectMcpClientConfig(
    agentId: Parameters<JimoBackendApi['injectMcpClientConfig']>[0]
  ): ReturnType<JimoBackendApi['injectMcpClientConfig']> {
    return this.call('injectMcpClientConfig', [agentId])
  }
  async removeMcpClientConfig(
    agentId: Parameters<JimoBackendApi['removeMcpClientConfig']>[0]
  ): ReturnType<JimoBackendApi['removeMcpClientConfig']> {
    return this.call('removeMcpClientConfig', [agentId])
  }
  async exportWorkspaceBackup(
    destinationFilePath: string
  ): ReturnType<JimoBackendApi['exportWorkspaceBackup']> {
    return this.call('exportWorkspaceBackup', [destinationFilePath])
  }
  async importWorkspaceBackup(
    sourceFilePath: string
  ): ReturnType<JimoBackendApi['importWorkspaceBackup']> {
    return this.call('importWorkspaceBackup', [sourceFilePath])
  }
  async listBases(): ReturnType<JimoBackendApi['listBases']> {
    return this.call('listBases', [])
  }
  async createBase(
    input: Parameters<JimoBackendApi['createBase']>[0]
  ): ReturnType<JimoBackendApi['createBase']> {
    return this.call('createBase', [input])
  }
  async updateBase(
    input: Parameters<JimoBackendApi['updateBase']>[0]
  ): ReturnType<JimoBackendApi['updateBase']> {
    return this.call('updateBase', [input])
  }
  async deleteBase(baseId: string): ReturnType<JimoBackendApi['deleteBase']> {
    return this.call('deleteBase', [baseId])
  }
  async getBaseSchema(
    baseId: string
  ): ReturnType<JimoBackendApi['getBaseSchema']> {
    return this.call('getBaseSchema', [baseId])
  }
  async createTable(
    input: Parameters<JimoBackendApi['createTable']>[0]
  ): ReturnType<JimoBackendApi['createTable']> {
    return this.call('createTable', [input])
  }
  async renameTable(
    baseId: string,
    tableId: string,
    displayName: string
  ): ReturnType<JimoBackendApi['renameTable']> {
    return this.call('renameTable', [baseId, tableId, displayName])
  }
  async softDeleteTable(baseId: string, tableId: string): ReturnType<JimoBackendApi['softDeleteTable']> {
    return this.call('softDeleteTable', [baseId, tableId])
  }
  async restoreTable(baseId: string, tableId: string): ReturnType<JimoBackendApi['restoreTable']> {
    return this.call('restoreTable', [baseId, tableId])
  }
  async purgeTable(baseId: string, tableId: string): ReturnType<JimoBackendApi['purgeTable']> {
    return this.call('purgeTable', [baseId, tableId])
  }
  async createField(
    input: Parameters<JimoBackendApi['createField']>[0]
  ): ReturnType<JimoBackendApi['createField']> {
    return this.call('createField', [input])
  }
  async updateField(
    input: Parameters<JimoBackendApi['updateField']>[0]
  ): ReturnType<JimoBackendApi['updateField']> {
    return this.call('updateField', [input])
  }
  async deleteField(baseId: string, tableId: string, fieldId: string): ReturnType<JimoBackendApi['deleteField']> {
    return this.call('deleteField', [baseId, tableId, fieldId])
  }
  async listViews(baseId: string, tableId: string): ReturnType<JimoBackendApi['listViews']> {
    return this.call('listViews', [baseId, tableId])
  }
  async saveView(
    input: Parameters<JimoBackendApi['saveView']>[0]
  ): ReturnType<JimoBackendApi['saveView']> {
    return this.call('saveView', [input])
  }
  async deleteView(baseId: string, tableId: string, viewId: string): ReturnType<JimoBackendApi['deleteView']> {
    return this.call('deleteView', [baseId, tableId, viewId])
  }
  async queryRecords(
    baseId: string,
    tableId: string,
    query: Parameters<JimoBackendApi['queryRecords']>[2]
  ): ReturnType<JimoBackendApi['queryRecords']> {
    return this.call('queryRecords', [baseId, tableId, query])
  }
  async getRecord(baseId: string, tableId: string, recordId: string): ReturnType<JimoBackendApi['getRecord']> {
    return this.call('getRecord', [baseId, tableId, recordId])
  }
  async commitChangeSet(
    baseId: string,
    tableId: string,
    request: Parameters<JimoBackendApi['commitChangeSet']>[2]
  ): ReturnType<JimoBackendApi['commitChangeSet']> {
    return this.call('commitChangeSet', [baseId, tableId, request])
  }
  async listTrashTables(baseId: string): ReturnType<JimoBackendApi['listTrashTables']> {
    return this.call('listTrashTables', [baseId])
  }
  async listTrashRecords(baseId: string, tableId?: string): ReturnType<JimoBackendApi['listTrashRecords']> {
    return this.call('listTrashRecords', [baseId, tableId])
  }
  async purgeRecord(baseId: string, tableId: string, recordId: string): ReturnType<JimoBackendApi['purgeRecord']> {
    return this.call('purgeRecord', [baseId, tableId, recordId])
  }
  async emptyBaseTrash(baseId: string): ReturnType<JimoBackendApi['emptyBaseTrash']> {
    return this.call('emptyBaseTrash', [baseId])
  }
  async previewTabularImport(
    format: TabularFormat,
    fileBytesBase64: string
  ): ReturnType<JimoBackendApi['previewTabularImport']> {
    return this.call('previewTabularImport', [format, fileBytesBase64])
  }
  async executeTabularImport(
    input: Parameters<JimoBackendApi['executeTabularImport']>[0]
  ): ReturnType<JimoBackendApi['executeTabularImport']> {
    return this.call('executeTabularImport', [input])
  }
  async exportTabular(
    input: Parameters<JimoBackendApi['exportTabular']>[0]
  ): ReturnType<JimoBackendApi['exportTabular']> {
    return this.call('exportTabular', [input])
  }
  async saveAttachment(
    input: Parameters<JimoBackendApi['saveAttachment']>[0]
  ): ReturnType<JimoBackendApi['saveAttachment']> {
    return this.call('saveAttachment', [input])
  }
  async readAttachmentBytes(
    attachmentId: string
  ): ReturnType<JimoBackendApi['readAttachmentBytes']> {
    return this.call('readAttachmentBytes', [attachmentId])
  }
}

export function createRuntimeTransport(options: RuntimeTransportOptions = {}): RuntimeTransport {
  return new RuntimeTransport(options)
}

export const runtimeApi = createRuntimeTransport()

export const __testing = { toJimoError, fromBridgeError }
