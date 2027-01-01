import type { McpTransportMode } from '../runtime-config/access-config-types'
import type { BaseRecordSearchOptions } from '../catalog/catalog-types'
import type { JimoBackendApi } from './backend-rpc-contract'

export type BackendHttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE'

export interface BackendHttpRequestDescriptor {
  method: BackendHttpMethod
  path: string
  body?: unknown
}

function encodeSegment(value: string): string {
  return encodeURIComponent(value)
}

/**
 * Single pure source of truth for `(method, args) -> HTTP request` mapping. Both the web
 * transport and the node exhaustiveness test consume it so route drift cannot hide.
 */
export function buildBackendHttpRequestDescriptor(
  method: keyof JimoBackendApi,
  args: readonly unknown[]
): BackendHttpRequestDescriptor {
  switch (method) {
    case 'getRuntimeStatus':
      return { method: 'GET', path: '/api/v1/runtime/status' }
    case 'updateAccessConfig':
      return { method: 'PATCH', path: '/api/v1/runtime/access-config', body: args[0] }
    case 'injectMcpClientConfig': {
      const transport = args[1] as McpTransportMode | undefined
      return {
        method: 'POST',
        path: `/api/v1/runtime/mcp-clients/${encodeSegment(String(args[0]))}/inject`,
        ...(transport === undefined ? {} : { body: { transport } })
      }
    }
    case 'removeMcpClientConfig':
      return {
        method: 'DELETE',
        path: `/api/v1/runtime/mcp-clients/${encodeSegment(String(args[0]))}`
      }
    case 'diagnoseMcpSetup':
      return { method: 'POST', path: '/api/v1/runtime/mcp-diagnostics' }
    case 'exportWorkspaceBackup':
      return {
        method: 'POST',
        path: '/api/v1/runtime/backup/export',
        body: { destinationFilePath: args[0] }
      }
    case 'importWorkspaceBackup':
      return {
        method: 'POST',
        path: '/api/v1/runtime/backup/import',
        body: { sourceFilePath: args[0] }
      }
    case 'getStorageStats':
      return { method: 'GET', path: '/api/v1/runtime/storage-stats' }
    case 'cleanupStorage':
      return { method: 'POST', path: '/api/v1/runtime/storage-cleanup', body: args[0] }
    case 'listBases':
      return { method: 'GET', path: '/api/v1/bases' }
    case 'createBase':
      return { method: 'POST', path: '/api/v1/bases', body: args[0] }
    case 'updateBase': {
      const input = args[0] as { baseId: string; displayName: string }
      return {
        method: 'PATCH',
        path: `/api/v1/bases/${encodeSegment(input.baseId)}`,
        body: { displayName: input.displayName }
      }
    }
    case 'deleteBase':
      return { method: 'DELETE', path: `/api/v1/bases/${encodeSegment(String(args[0]))}` }
    case 'getBaseSchema':
      return { method: 'GET', path: `/api/v1/bases/${encodeSegment(String(args[0]))}/schema` }
    case 'createTable': {
      const input = args[0] as { baseId: string }
      return {
        method: 'POST',
        path: `/api/v1/bases/${encodeSegment(input.baseId)}/tables`,
        body: args[0]
      }
    }
    case 'renameTable': {
      const [baseId, tableId, displayName] = args as [string, string, string]
      return {
        method: 'PATCH',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}`,
        body: { displayName }
      }
    }
    case 'reorderTable': {
      const [baseId, tableId, targetOrder] = args as [string, string, number]
      return {
        method: 'PATCH',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/order`,
        body: { targetOrder }
      }
    }
    case 'duplicateTable': {
      const input = args[0] as {
        baseId: string
        sourceTableId: string
        displayName: string
        includeRecords?: boolean
      }
      return {
        method: 'POST',
        path: `/api/v1/bases/${encodeSegment(input.baseId)}/tables/${encodeSegment(input.sourceTableId)}/duplicate`,
        body: {
          displayName: input.displayName,
          ...(input.includeRecords === undefined
            ? {}
            : { includeRecords: input.includeRecords })
        }
      }
    }
    case 'softDeleteTable': {
      const [baseId, tableId] = args as [string, string]
      return {
        method: 'DELETE',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}`
      }
    }
    case 'restoreTable': {
      const [baseId, tableId] = args as [string, string]
      return {
        method: 'POST',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/restore`
      }
    }
    case 'purgeTable': {
      const [baseId, tableId] = args as [string, string]
      return {
        method: 'DELETE',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/purge`
      }
    }
    case 'createField': {
      const input = args[0] as { baseId: string; tableId: string }
      return {
        method: 'POST',
        path: `/api/v1/bases/${encodeSegment(input.baseId)}/tables/${encodeSegment(input.tableId)}/fields`,
        body: input
      }
    }
    case 'updateField': {
      const input = args[0] as { baseId: string; tableId: string; fieldId: string }
      return {
        method: 'PATCH',
        path: `/api/v1/bases/${encodeSegment(input.baseId)}/tables/${encodeSegment(input.tableId)}/fields/${encodeSegment(input.fieldId)}`,
        body: input
      }
    }
    case 'deleteField': {
      const [baseId, tableId, fieldId] = args as [string, string, string]
      return {
        method: 'DELETE',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/fields/${encodeSegment(fieldId)}`
      }
    }
    case 'listViews': {
      const [baseId, tableId] = args as [string, string]
      return {
        method: 'GET',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/views`
      }
    }
    case 'saveView': {
      const input = args[0] as { baseId: string; tableId: string }
      return {
        method: 'POST',
        path: `/api/v1/bases/${encodeSegment(input.baseId)}/tables/${encodeSegment(input.tableId)}/views`,
        body: input
      }
    }
    case 'deleteView': {
      const [baseId, tableId, viewId] = args as [string, string, string]
      return {
        method: 'DELETE',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/views/${encodeSegment(viewId)}`
      }
    }
    case 'queryRecords': {
      const [baseId, tableId, query] = args as [string, string, unknown]
      return {
        method: 'POST',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/records/query`,
        body: query
      }
    }
    case 'getRecord': {
      const [baseId, tableId, recordId] = args as [string, string, string]
      return {
        method: 'GET',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/records/${encodeSegment(recordId)}`
      }
    }
    case 'listRecordBacklinks': {
      const [baseId, tableId, recordId, options] = args as [
        string,
        string,
        string,
        { limitPerField?: number } | undefined
      ]
      const query =
        options?.limitPerField === undefined
          ? ''
          : `?limitPerField=${encodeURIComponent(String(options.limitPerField))}`
      return {
        method: 'GET',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/records/${encodeSegment(recordId)}/backlinks${query}`
      }
    }
    case 'searchBaseRecords': {
      const [baseId, keyword, options] = args as [
        string,
        string,
        BaseRecordSearchOptions | undefined
      ]
      return {
        method: 'POST',
        path: `/api/v1/bases/${encodeSegment(baseId)}/records/search`,
        body: { keyword, ...options }
      }
    }
    case 'commitChangeSet': {
      const [baseId, tableId, request] = args as [string, string, unknown]
      return {
        method: 'POST',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/records/change-sets:commit`,
        body: request
      }
    }
    case 'listTrashTables':
      return {
        method: 'GET',
        path: `/api/v1/bases/${encodeSegment(String(args[0]))}/trash/tables`
      }
    case 'listTrashRecords': {
      const [baseId, tableId] = args as [string, string | undefined]
      const query = tableId ? `?tableId=${encodeURIComponent(tableId)}` : ''
      return {
        method: 'GET',
        path: `/api/v1/bases/${encodeSegment(baseId)}/trash/records${query}`
      }
    }
    case 'purgeRecord': {
      const [baseId, tableId, recordId] = args as [string, string, string]
      return {
        method: 'DELETE',
        path: `/api/v1/bases/${encodeSegment(baseId)}/tables/${encodeSegment(tableId)}/trash/${encodeSegment(recordId)}`
      }
    }
    case 'emptyBaseTrash':
      return {
        method: 'DELETE',
        path: `/api/v1/bases/${encodeSegment(String(args[0]))}/trash`
      }
    case 'previewTabularImport':
      return {
        method: 'POST',
        path: '/api/v1/tabular/preview',
        body: { format: args[0], fileBytesBase64: args[1] }
      }
    case 'executeTabularImport': {
      const input = args[0] as { baseId: string; tableId: string }
      return {
        method: 'POST',
        path: `/api/v1/bases/${encodeSegment(input.baseId)}/tables/${encodeSegment(input.tableId)}/tabular/import`,
        body: input
      }
    }
    case 'exportTabular': {
      const input = args[0] as { baseId: string; tableId: string }
      return {
        method: 'POST',
        path: `/api/v1/bases/${encodeSegment(input.baseId)}/tables/${encodeSegment(input.tableId)}/tabular/export`,
        body: input
      }
    }
    case 'saveAttachment':
      return { method: 'POST', path: '/api/v1/attachments', body: args[0] }
    case 'readAttachmentBytes':
      return {
        method: 'GET',
        path: `/api/v1/attachments/${encodeSegment(String(args[0]))}/metadata`
      }
    case 'listStarterTemplates':
      return { method: 'GET', path: '/api/v1/templates' }
    case 'instantiateStarterTemplate':
      return {
        method: 'POST',
        path: '/api/v1/templates/instantiate',
        body: args[0]
      }
  }
}
