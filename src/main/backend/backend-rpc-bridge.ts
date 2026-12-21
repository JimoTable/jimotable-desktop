import type { JimoBackendApi } from '@shared/rpc/backend-rpc-contract'
import type { WorkspaceChangeEvent } from '@shared/rpc/workspace-change-event'
import {
  JIMO_ERROR_CODES,
  JimoError,
  type JimoErrorCode,
  type JimoErrorPayload
} from '@shared/errors/jimo-error'

export interface BackendBootstrapMessage {
  type: 'bootstrap'
  userDataDir: string
  httpPort?: number
  lanEnabled?: boolean
  mcpHttpEnabled?: boolean
  /** Installation-resolved LAN web build; the backend must never infer it from process.cwd(). */
  webRoot?: string
}

export interface BackendShutdownMessage {
  type: 'shutdown'
}

export interface BackendRpcRequestMessage {
  type: 'rpc'
  id: number
  method: string
  args: unknown[]
}

export type BackendControlMessage =
  | BackendBootstrapMessage
  | BackendShutdownMessage
  | BackendRpcRequestMessage

export interface BackendReadyMessage {
  type: 'ready'
  userDataDir: string
  status: Awaited<ReturnType<JimoBackendApi['getRuntimeStatus']>>
}

export interface BackendErrorMessage {
  type: 'error'
  message: string
}

export interface BackendRpcResultMessage {
  type: 'rpc-result'
  id: number
  result: unknown
}

export interface BackendRpcErrorMessage {
  type: 'rpc-error'
  id: number
  error: JimoErrorPayload
}

export interface BackendStoppedMessage {
  type: 'stopped'
}

export interface BackendWorkspaceChangedMessage {
  type: 'workspace-changed'
  event: WorkspaceChangeEvent
}

export type BackendChildMessage =
  | BackendReadyMessage
  | BackendErrorMessage
  | BackendRpcResultMessage
  | BackendRpcErrorMessage
  | BackendStoppedMessage
  | BackendWorkspaceChangedMessage

/**
 * The renderer bridge names every method in the frozen backend contract. Keeping this
 * list explicit lets main register the same handlers before any window loads.
 */
export const JIMO_BACKEND_RPC_METHODS = [
  'getRuntimeStatus',
  'updateAccessConfig',
  'injectMcpClientConfig',
  'removeMcpClientConfig',
  'diagnoseMcpSetup',
  'exportWorkspaceBackup',
  'importWorkspaceBackup',
  'listBases',
  'createBase',
  'updateBase',
  'deleteBase',
  'getBaseSchema',
  'createTable',
  'renameTable',
  'reorderTable',
  'duplicateTable',
  'softDeleteTable',
  'restoreTable',
  'purgeTable',
  'createField',
  'updateField',
  'deleteField',
  'listViews',
  'saveView',
  'deleteView',
  'queryRecords',
  'getRecord',
  'listRecordBacklinks',
  'commitChangeSet',
  'listTrashTables',
  'listTrashRecords',
  'purgeRecord',
  'emptyBaseTrash',
  'previewTabularImport',
  'executeTabularImport',
  'exportTabular',
  'saveAttachment',
  'readAttachmentBytes'
] as const satisfies readonly (keyof JimoBackendApi)[]

export function serializeBackendError(error: unknown): JimoErrorPayload {
  if (error instanceof JimoError) {
    return error.toPayload()
  }
  return {
    code: 'INTERNAL_ERROR',
    message: error instanceof Error ? error.message : String(error)
  }
}

export function deserializeBackendError(payload: JimoErrorPayload): JimoError {
  const code = (
    (JIMO_ERROR_CODES as readonly string[]).includes(payload.code)
      ? payload.code
      : 'INTERNAL_ERROR'
  ) as JimoErrorCode
  return new JimoError(code, payload.message, payload.details)
}

/** Dispatches one structured-clone RPC call against the complete JimoBackendApi. */
export async function dispatchBackendRpc(
  api: JimoBackendApi,
  method: string,
  args: unknown[]
): Promise<unknown> {
  if (!(JIMO_BACKEND_RPC_METHODS as readonly string[]).includes(method)) {
    throw new JimoError('INVALID_PAYLOAD', `Unknown backend method: ${method}`)
  }
  const candidate = (api as unknown as Record<string, unknown>)[method]
  if (typeof candidate !== 'function') {
    throw new JimoError('INTERNAL_ERROR', `Backend method is unavailable: ${method}`)
  }
  return await (candidate as (...parameters: unknown[]) => Promise<unknown>).apply(api, args)
}
