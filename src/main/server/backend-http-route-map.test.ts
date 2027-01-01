import { afterEach, describe, expect, it } from 'vitest'
import type { JimoBackendApi } from '@shared/rpc/backend-rpc-contract'
import { JIMO_BACKEND_RPC_METHODS } from '@shared/rpc/backend-rpc-contract'
import { buildBackendHttpRequestDescriptor } from '@shared/rpc/backend-http-route-map'
import type { LocalAccessConfig } from '@shared/runtime-config/access-config-types'
import { HttpApiServer } from './http-api-server'

const servers: HttpApiServer[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.stop()
  }
})

const sampleArgs: Record<keyof JimoBackendApi, readonly unknown[]> = {
  getRuntimeStatus: [],
  updateAccessConfig: [{ httpPort: 18420 }],
  injectMcpClientConfig: ['cursor', 'http'],
  removeMcpClientConfig: ['cursor'],
  diagnoseMcpSetup: [],
  exportWorkspaceBackup: ['/tmp/jimo-backup.jimo.sqlite'],
  importWorkspaceBackup: ['/tmp/jimo-backup.jimo.sqlite'],
  getStorageStats: [],
  cleanupStorage: [{ purgeOrphanAttachments: true, vacuum: true }],
  listBases: [],
  createBase: [{ displayName: 'Base' }],
  updateBase: [{ baseId: 'base_1', displayName: 'Base 2' }],
  deleteBase: ['base_1'],
  getBaseSchema: ['base_1'],
  createTable: [{ baseId: 'base_1', displayName: 'Table', initialFields: [] }],
  renameTable: ['base_1', 'tbl_1', 'Renamed'],
  reorderTable: ['base_1', 'tbl_1', 0],
  duplicateTable: [
    { baseId: 'base_1', sourceTableId: 'tbl_1', displayName: 'Copy', includeRecords: false }
  ],
  softDeleteTable: ['base_1', 'tbl_1'],
  restoreTable: ['base_1', 'tbl_1'],
  purgeTable: ['base_1', 'tbl_1'],
  createField: [
    {
      baseId: 'base_1',
      tableId: 'tbl_1',
      displayName: 'Field',
      fieldType: 'short_text'
    }
  ],
  updateField: [
    { baseId: 'base_1', tableId: 'tbl_1', fieldId: 'fld_1', displayName: 'Field 2' }
  ],
  deleteField: ['base_1', 'tbl_1', 'fld_1'],
  listViews: ['base_1', 'tbl_1'],
  saveView: [
    {
      baseId: 'base_1',
      tableId: 'tbl_1',
      displayName: 'View',
      config: { filter: { kind: 'matchAll' }, sorts: [], hiddenFieldIds: [], columnWidths: {} }
    }
  ],
  deleteView: ['base_1', 'tbl_1', 'view_1'],
  queryRecords: ['base_1', 'tbl_1', { filter: { kind: 'matchAll' } }],
  getRecord: ['base_1', 'tbl_1', 'rec_1'],
  listRecordBacklinks: ['base_1', 'tbl_1', 'rec_1', { limitPerField: 5 }],
  searchBaseRecords: [
    'base_1',
    'keyword',
    { limit: 20, limitPerTable: 5, preferredTableId: 'tbl_1' }
  ],
  commitChangeSet: ['base_1', 'tbl_1', { operations: [] }],
  listTrashTables: ['base_1'],
  listTrashRecords: ['base_1', 'tbl_1'],
  purgeRecord: ['base_1', 'tbl_1', 'rec_1'],
  emptyBaseTrash: ['base_1'],
  previewTabularImport: ['csv', 'YSxi'],
  executeTabularImport: [
    {
      baseId: 'base_1',
      tableId: 'tbl_1',
      format: 'csv',
      fileBytesBase64: 'YSxi',
      mappings: []
    }
  ],
  exportTabular: [{ baseId: 'base_1', tableId: 'tbl_1', format: 'csv' }],
  saveAttachment: [{ fileName: 'a.txt', mimeType: 'text/plain', bytesBase64: 'aGk=' }],
  readAttachmentBytes: ['att_1'],
  listStarterTemplates: [],
  instantiateStarterTemplate: [
    { templateId: 'crm-pipeline', displayName: 'CRM 客户', includeSampleRecords: false }
  ]
}

function createAccessConfig(): LocalAccessConfig {
  return {
    userDataDir: '/tmp/jimo',
    httpPort: 0,
    lanEnabled: false,
    lanAccessKeyEnabled: true,
    lanAccessKey: 'secret-key',
    mcpHttpEnabled: false,
    trayKeepAlive: false
  }
}

describe('HTTP route map exhaustiveness', () => {
  it('covers every RPC method and drives each through a real server without 404s', async () => {
    expect(Object.keys(sampleArgs).sort()).toEqual([...JIMO_BACKEND_RPC_METHODS].sort())
    const calls: string[] = []
    const mockApi = new Proxy(
      {},
      {
        get(_target, property) {
          if (typeof property !== 'string') {
            return undefined
          }
          return async () => {
            calls.push(property)
            return { method: property }
          }
        }
      }
    ) as unknown as JimoBackendApi
    const accessConfig = createAccessConfig()
    const server = new HttpApiServer({
      api: mockApi,
      version: '0.1.6',
      getAccessConfig: () => accessConfig,
      runtimeControl: {
        prepareAccessConfigForHttp: async (input) =>
          (await mockApi.updateAccessConfig(input)) as never,
        rebindHttpServer: async () => {}
      }
    })
    servers.push(server)
    const port = await server.start(0)
    const baseUrl = `http://127.0.0.1:${port}`

    for (const method of JIMO_BACKEND_RPC_METHODS) {
      calls.length = 0
      const descriptor = buildBackendHttpRequestDescriptor(method, sampleArgs[method])
      expect(descriptor.path.startsWith('/api/v1/')).toBe(true)
      const response = await fetch(`${baseUrl}${descriptor.path}`, {
        method: descriptor.method,
        ...(descriptor.body === undefined
          ? {}
          : {
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(descriptor.body)
            })
      })
      const text = await response.text()
      expect(response.status, `${method} -> ${descriptor.method} ${descriptor.path}: ${text}`).not.toBe(404)
      expect(response.status, `${method} -> ${descriptor.method} ${descriptor.path}: ${text}`).toBe(200)
      expect(calls).toEqual([method])
    }
  })
})
