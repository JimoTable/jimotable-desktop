// @vitest-environment jsdom
import { reactive } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JimoError } from '@shared/errors/jimo-error'
import { JIMO_BACKEND_RPC_METHODS } from '@shared/rpc/backend-rpc-contract'
import type { JimoBackendApi } from '@shared/rpc/backend-rpc-contract'
import { buildBackendHttpRequestDescriptor } from '@shared/rpc/backend-http-route-map'
import type { WorkspaceChangeEvent } from '@shared/rpc/workspace-change-event'
import {
  createRuntimeTransport,
  LAN_ACCESS_KEY_STORAGE_KEY
} from './runtime-transport'

const base = {
  baseId: 'base_1',
  displayName: '产品',
  schemaVersion: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z'
}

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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function setDesktopBridge(bridge: {
  isElectron: true
  invoke: (...args: never[]) => Promise<unknown>
  onWorkspaceChanged?: (listener: (event: WorkspaceChangeEvent) => void) => () => void
}): void {
  Object.defineProperty(window, 'jimoDesktop', {
    configurable: true,
    value: bridge
  })
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for the transport subscription')
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

afterEach(() => {
  Reflect.deleteProperty(window, 'jimoDesktop')
  window.sessionStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('runtime transport', () => {
  it('exhaustively covers every RPC method in Electron IPC mode', async () => {
    expect(Object.keys(sampleArgs).sort()).toEqual([...JIMO_BACKEND_RPC_METHODS].sort())
    const invoke = vi.fn().mockResolvedValue({ ok: true, result: {} })
    setDesktopBridge({ isElectron: true, invoke: invoke as never })
    const transport = createRuntimeTransport()
    const callable = transport as unknown as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >
    for (const method of JIMO_BACKEND_RPC_METHODS) {
      expect(typeof callable[method], method).toBe('function')
    }
    for (const method of JIMO_BACKEND_RPC_METHODS) {
      invoke.mockClear()
      await callable[method]!(...sampleArgs[method])
      expect(invoke).toHaveBeenCalledTimes(1)
      expect(invoke).toHaveBeenCalledWith(method, ...sampleArgs[method])
    }
  })

  it('exhaustively covers every RPC method over explicit HTTP routes', async () => {
    Reflect.deleteProperty(window, 'jimoDesktop')
    const fetchMock = vi.fn(
      async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const target = String(url)
        if (target === '/api/v1/attachments/att_1') {
          return new Response(new Uint8Array([104, 105]))
        }
        return jsonResponse({ ok: true, method: init?.method ?? 'GET' })
      }
    )
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    const callable = transport as unknown as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >
    for (const method of JIMO_BACKEND_RPC_METHODS) {
      fetchMock.mockClear()
      const args = sampleArgs[method]
      await callable[method]!(...args)
      const calls = fetchMock.mock.calls
      expect(calls.length, method).toBeGreaterThan(0)
      const [url, init] = calls[0] as [string, RequestInit]
      expect(String(url).startsWith('/api/v1/'), `${method}: ${String(url)}`).toBe(true)
      if (method === 'readAttachmentBytes') {
        expect(calls).toHaveLength(2)
        expect(String(calls[0]?.[0])).toBe('/api/v1/attachments/att_1/metadata')
        expect(String(calls[1]?.[0])).toBe('/api/v1/attachments/att_1')
      } else {
        const descriptor = buildBackendHttpRequestDescriptor(method, args)
        expect(String(url)).toBe(descriptor.path)
        expect(init.method).toBe(descriptor.method)
      }
    }
  })

  it('uses Electron IPC directly when the desktop bridge is available', async () => {
    const invoke = vi.fn().mockResolvedValue([base])
    setDesktopBridge({ isElectron: true, invoke: invoke as never })
    const transport = createRuntimeTransport()

    await expect(transport.listBases()).resolves.toEqual([base])
    expect(invoke).toHaveBeenCalledWith('listBases')
  })

  it('deserializes IPC failures into JimoError with details', async () => {
    const invoke = vi.fn().mockRejectedValue({
      code: 'VERSION_CONFLICT',
      message: 'stale version',
      details: { currentVersion: 4 }
    })
    setDesktopBridge({ isElectron: true, invoke: invoke as never })
    const transport = createRuntimeTransport()

    await expect(transport.listBases()).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      message: 'stale version',
      details: { currentVersion: 4 }
    })
  })

  it('unwraps structured Electron IPC success and JimoError envelopes', async () => {
    const invoke = vi.fn()
    setDesktopBridge({ isElectron: true, invoke: invoke as never })
    invoke.mockResolvedValueOnce({ ok: true, result: [base] })
    const transport = createRuntimeTransport()
    await expect(transport.listBases()).resolves.toEqual([base])

    invoke.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'UNIQUE_VIOLATION',
        message: 'duplicate',
        details: { fieldId: 'fld_name' }
      }
    })
    await expect(transport.listBases()).rejects.toMatchObject({
      code: 'UNIQUE_VIOLATION',
      details: { fieldId: 'fld_name' }
    })
  })

  it('strips Vue reactive proxies before passing arguments to Electron structured-clone IPC', async () => {
    const invoke = vi.fn().mockImplementation(async (_method: string, ...args: unknown[]) => {
      // Simulate Chromium's structuredClone check that rejects Vue Proxy instances.
      structuredClone(args)
      return { ok: true, result: { records: [], totalCount: 0, limit: 100, offset: 0, hasMore: false } }
    })
    setDesktopBridge({ isElectron: true, invoke: invoke as never })
    const transport = createRuntimeTransport()
    const reactiveQuery = reactive({
      filter: { kind: 'matchAll' as const },
      sorts: [{ fieldId: 'fld_1', direction: 'ASC' as const }],
      expands: [{ fieldId: 'fld_rel' }]
    })

    const result = await transport.queryRecords('base_1', 'tbl_1', reactiveQuery)
    expect(result.records).toEqual([])
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('prompts for a LAN access key on 401 and retries with X-Jimo-Access-Key', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: 'UNAUTHORIZED_LAN', message: 'Access key required' } },
          401
        )
      )
      .mockResolvedValueOnce(jsonResponse([base]))
    const requestAccessKey = vi.fn().mockResolvedValue('secret-key')
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch,
      requestAccessKey
    })

    await expect(transport.listBases()).resolves.toEqual([base])
    expect(requestAccessKey).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryInit = fetchMock.mock.calls[1]?.[1] as RequestInit
    expect((retryInit.headers as Record<string, string>)['x-jimo-access-key']).toBe('secret-key')
    expect(window.sessionStorage.getItem(LAN_ACCESS_KEY_STORAGE_KEY)).toBe('secret-key')
  })

  it('routes MCP diagnostics through the loopback-only endpoint', async () => {
    const report = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      overall: 'ok',
      httpProbe: { attempted: true, ok: true, url: 'http://127.0.0.1:18420/mcp', latencyMs: 4 },
      stdioProbe: {
        command: 'node',
        commandResolved: true,
        args: [],
        ephemeralPath: false,
        userDataDir: '/tmp/jimo',
        userDataDirWritable: true
      },
      clients: [],
      items: []
    }
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(report))
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch
    })

    await expect(transport.diagnoseMcpSetup()).resolves.toEqual(report)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/v1/runtime/mcp-diagnostics')
    expect(init.method).toBe('POST')
  })

  it('routes tabular preview/import/export through the Phase 4 HTTP endpoints', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ headers: ['A'], sampleRows: [], totalRowsEstimate: 0 })
    )
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    await transport.previewTabularImport('csv', 'YSxi')
    const [previewUrl, previewInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(previewUrl).toBe('/api/v1/tabular/preview')
    expect(previewInit.method).toBe('POST')
    expect(JSON.parse(String(previewInit.body))).toEqual({
      format: 'csv',
      fileBytesBase64: 'YSxi'
    })

    fetchMock.mockResolvedValueOnce(jsonResponse({ insertedCount: 1 }))
    await transport.executeTabularImport({
      baseId: 'base_1',
      tableId: 'tbl_1',
      format: 'xlsx',
      fileBytesBase64: 'eA==',
      mappings: []
    })
    const [importUrl] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(importUrl).toBe('/api/v1/bases/base_1/tables/tbl_1/tabular/import')

    fetchMock.mockResolvedValueOnce(jsonResponse({ fileName: 'a.csv', bytesBase64: '' }))
    await transport.exportTabular({ baseId: 'base_1', tableId: 'tbl_1', format: 'csv' })
    const [exportUrl] = fetchMock.mock.calls[2] as [string, RequestInit]
    expect(exportUrl).toBe('/api/v1/bases/base_1/tables/tbl_1/tabular/export')
  })

  it('reads attachment metadata and binary bytes over HTTP', async () => {
    const metadata = {
      attachmentId: 'att_1',
      fileName: 'hello.txt',
      mimeType: 'text/plain',
      sizeBytes: 2,
      sha256: 'abc',
      createdAt: '2026-01-01T00:00:00.000Z'
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(metadata))
      .mockResolvedValueOnce(new Response(new Uint8Array([104, 105])))
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    const result = await transport.readAttachmentBytes('att_1')
    expect(result.metadata).toEqual(metadata)
    expect(result.bytesBase64).toBe('aGk=')
    const [metadataUrl] = fetchMock.mock.calls[0] as [string]
    const [binaryUrl] = fetchMock.mock.calls[1] as [string]
    expect(metadataUrl).toBe('/api/v1/attachments/att_1/metadata')
    expect(binaryUrl).toBe('/api/v1/attachments/att_1')
  })

  it('forwards the MCP transport over IPC and HTTP only when provided', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, result: { installed: true } })
    setDesktopBridge({ isElectron: true, invoke: invoke as never })
    const ipcTransport = createRuntimeTransport()
    await ipcTransport.injectMcpClientConfig('cursor', 'http')
    expect(invoke).toHaveBeenCalledWith('injectMcpClientConfig', 'cursor', 'http')
    await ipcTransport.injectMcpClientConfig('cursor')
    expect(invoke).toHaveBeenCalledWith('injectMcpClientConfig', 'cursor')

    Reflect.deleteProperty(window, 'jimoDesktop')
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jsonResponse({ installed: true })))
    const httpTransport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    await httpTransport.injectMcpClientConfig('cursor', 'stdio')
    const [injectUrl, injectInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(injectUrl).toBe('/api/v1/runtime/mcp-clients/cursor/inject')
    expect(JSON.parse(String(injectInit.body))).toEqual({ transport: 'stdio' })

    await httpTransport.injectMcpClientConfig('cursor')
    const [, omittedInit] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(omittedInit.body).toBeUndefined()
  })

  it('routes table reorder, duplicate and backlink queries over HTTP and IPC', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse([]))
    const httpTransport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    await httpTransport.reorderTable('base_1', 'tbl_1', 2)
    const [orderUrl, orderInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(orderUrl).toBe('/api/v1/bases/base_1/tables/tbl_1/order')
    expect(orderInit.method).toBe('PATCH')
    expect(JSON.parse(String(orderInit.body))).toEqual({ targetOrder: 2 })

    fetchMock.mockResolvedValueOnce(jsonResponse({ tableId: 'tbl_2' }))
    await httpTransport.duplicateTable({
      baseId: 'base_1',
      sourceTableId: 'tbl_1',
      displayName: '副本',
      includeRecords: false
    })
    const [duplicateUrl, duplicateInit] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(duplicateUrl).toBe('/api/v1/bases/base_1/tables/tbl_1/duplicate')
    expect(duplicateInit.method).toBe('POST')
    expect(JSON.parse(String(duplicateInit.body))).toEqual({
      displayName: '副本',
      includeRecords: false
    })

    fetchMock.mockResolvedValueOnce(jsonResponse([]))
    await httpTransport.listRecordBacklinks('base_1', 'tbl_1', 'rec_1', { limitPerField: 5 })
    const [linkUrl, linkInit] = fetchMock.mock.calls[2] as [string, RequestInit]
    expect(linkUrl).toBe(
      '/api/v1/bases/base_1/tables/tbl_1/records/rec_1/backlinks?limitPerField=5'
    )
    expect(linkInit.method).toBe('GET')

    fetchMock.mockResolvedValueOnce(jsonResponse([]))
    await httpTransport.listRecordBacklinks('base_1', 'tbl_1', 'rec_1')
    expect(fetchMock.mock.calls[3]?.[0]).toBe(
      '/api/v1/bases/base_1/tables/tbl_1/records/rec_1/backlinks'
    )

    const invoke = vi.fn().mockResolvedValue({ ok: true, result: [] })
    setDesktopBridge({ isElectron: true, invoke: invoke as never })
    const ipcTransport = createRuntimeTransport()
    await ipcTransport.listRecordBacklinks('base_1', 'tbl_1', 'rec_1', { limitPerField: 3 })
    expect(invoke).toHaveBeenCalledWith('listRecordBacklinks', 'base_1', 'tbl_1', 'rec_1', {
      limitPerField: 3
    })
    invoke.mockResolvedValueOnce({ ok: true, result: [] })
    await ipcTransport.reorderTable('base_1', 'tbl_1', 1)
    expect(invoke).toHaveBeenCalledWith('reorderTable', 'base_1', 'tbl_1', 1)
    invoke.mockResolvedValueOnce({ ok: true, result: { tableId: 'tbl_9' } })
    await ipcTransport.duplicateTable({
      baseId: 'base_1',
      sourceTableId: 'tbl_1',
      displayName: 'Copy'
    })
    expect(invoke).toHaveBeenCalledWith('duplicateTable', {
      baseId: 'base_1',
      sourceTableId: 'tbl_1',
      displayName: 'Copy'
    })
  })

  it('does not prompt for non-401 HTTP errors and preserves error codes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'UNIQUE_VIOLATION',
              message: 'duplicate field',
              details: { fieldId: 'fld_name' }
            }
          },
          409
        )
      )
    const requestAccessKey = vi.fn()
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch,
      requestAccessKey
    })

    let caught: unknown
    try {
      await transport.createBase({ displayName: '重复' })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(JimoError)
    expect(caught).toMatchObject({
      code: 'UNIQUE_VIOLATION',
      details: { fieldId: 'fld_name' }
    })
    expect(requestAccessKey).not.toHaveBeenCalled()
  })

  it('delegates workspace changes to the Electron IPC bridge', () => {
    let emit: ((event: WorkspaceChangeEvent) => void) | undefined
    const unsubscribe = vi.fn()
    const onWorkspaceChanged = vi.fn(
      (listener: (event: WorkspaceChangeEvent) => void) => {
        emit = listener
        return unsubscribe
      }
    )
    setDesktopBridge({
      isElectron: true,
      invoke: vi.fn() as never,
      onWorkspaceChanged
    })
    const transport = createRuntimeTransport()
    const received: WorkspaceChangeEvent[] = []
    const stop = transport.subscribeWorkspaceChanges((event) => received.push(event))

    const event: WorkspaceChangeEvent = {
      seq: 1,
      timestamp: '2026-01-01T00:00:00.000Z',
      scope: 'catalog',
      origin: 'mcp',
      baseId: 'base_1'
    }
    emit?.(event)
    expect(received).toEqual([event])
    stop()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('streams HTTP SSE events with the access-key header and cleans up on abort', async () => {
    window.sessionStorage.setItem(LAN_ACCESS_KEY_STORAGE_KEY, 'lan-secret')
    let push: ((text: string) => void) | undefined
    let capturedSignal: AbortSignal | undefined
    const fetchMock = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          push = (text: string) => controller.enqueue(new TextEncoder().encode(text))
        }
      })
      return Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        })
      )
    })
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    const received: WorkspaceChangeEvent[] = []
    const stop = transport.subscribeWorkspaceChanges((event) => received.push(event))

    await waitFor(() => fetchMock.mock.calls.length > 0)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/v1/events')
    const headers = init.headers as Record<string, string>
    expect(headers.accept).toBe('text/event-stream')
    expect(headers['x-jimo-access-key']).toBe('lan-secret')
    expect(url).not.toContain('lan-secret')

    push?.(': connected\n\n')
    push?.(
      'id: 3\nevent: workspace-changed\ndata: {"seq":3,"timestamp":"2026-01-01T00:00:00.000Z","scope":"records","origin":"mcp"}\n\n'
    )
    await waitFor(() => received.length > 0)
    expect(received[0]).toMatchObject({ seq: 3, scope: 'records', origin: 'mcp' })

    stop()
    await waitFor(() => capturedSignal?.aborted === true)
  })

  it('stops retrying the HTTP stream when the server rejects the access key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        { error: { code: 'UNAUTHORIZED_LAN', message: 'Access key required' } },
        401
      )
    )
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    const stop = transport.subscribeWorkspaceChanges(() => {})
    await waitFor(() => fetchMock.mock.calls.length > 0)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    stop()
  })

  it('reconnects with capped exponential backoff after a transient failure', async () => {
    vi.useFakeTimers()
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start() {
              // Keep the stream open like a live SSE endpoint.
            }
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        )
      )
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    const stop = transport.subscribeWorkspaceChanges(() => {})

    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    stop()
    await vi.advanceTimersByTimeAsync(0)
  })

  it('restarts an auth-paused SSE subscription once an API call saves the access key', async () => {
    let sseAttempts = 0
    let push: ((text: string) => void) | undefined
    const fetchMock = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      if (String(url).endsWith('/api/v1/events')) {
        sseAttempts += 1
        if (headers['x-jimo-access-key'] !== 'secret-key') {
          return Promise.resolve(
            jsonResponse(
              { error: { code: 'UNAUTHORIZED_LAN', message: 'Access key required' } },
              401
            )
          )
        }
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            push = (text: string) => controller.enqueue(new TextEncoder().encode(text))
          }
        })
        return Promise.resolve(
          new Response(body, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' }
          })
        )
      }
      if (headers['x-jimo-access-key'] !== 'secret-key') {
        return Promise.resolve(
          jsonResponse(
            { error: { code: 'UNAUTHORIZED_LAN', message: 'Access key required' } },
            401
          )
        )
      }
      return Promise.resolve(jsonResponse([base]))
    })
    const requestAccessKey = vi.fn().mockResolvedValue('secret-key')
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch,
      requestAccessKey
    })
    const received: WorkspaceChangeEvent[] = []
    const stop = transport.subscribeWorkspaceChanges((event) => received.push(event))

    await waitFor(() => sseAttempts === 1)
    await transport.listBases()
    expect(requestAccessKey).toHaveBeenCalledTimes(1)
    await waitFor(() => sseAttempts === 2)

    const eventCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith('/api/v1/events')
    )
    const retryHeaders = eventCalls[1]?.[1]?.headers as Record<string, string>
    expect(retryHeaders['x-jimo-access-key']).toBe('secret-key')

    push?.(
      'id: 5\nevent: workspace-changed\ndata: {"seq":5,"timestamp":"2026-01-01T00:00:00.000Z","scope":"records","origin":"external_sqlite"}\n\n'
    )
    await waitFor(() => received.length > 0)
    expect(received[0]).toMatchObject({ seq: 5, scope: 'records' })
    stop()
  })

  it('synthesizes an external reconcile event after a reconnection', async () => {
    vi.useFakeTimers()
    let attempt = 0
    const fetchMock = vi.fn(() => {
      attempt += 1
      const body =
        attempt === 1
          ? new ReadableStream<Uint8Array>({
              start(controller) {
                controller.close()
              }
            })
          : new ReadableStream<Uint8Array>({
              start() {
                // Keep the reconnected stream open like a live SSE endpoint.
              }
            })
      return Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        })
      )
    })
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    const received: WorkspaceChangeEvent[] = []
    const stop = transport.subscribeWorkspaceChanges((event) => received.push(event))

    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(received).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({
      seq: 0,
      scope: 'external',
      origin: 'external_sqlite'
    })

    stop()
    await vi.advanceTimersByTimeAsync(0)
  })

  it('rejects with the original 401 when the operator cancels the prompt', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ error: { code: 'UNAUTHORIZED_LAN', message: 'Access key required' } }, 401)
    )
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch,
      requestAccessKey: vi.fn().mockResolvedValue(null)
    })

    await expect(transport.listBases()).rejects.toMatchObject({ code: 'UNAUTHORIZED_LAN' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('routes starter template listing and instantiation through the v1 endpoints', async () => {
    Reflect.deleteProperty(window, 'jimoDesktop')
    const summaries = [
      {
        id: 'crm-pipeline',
        name: 'CRM 客户与商机管理',
        category: 'crm',
        version: '1.0.0',
        description: 'CRM',
        relationChain: ['客户公司'],
        tableCount: 1,
        totalFieldCount: 9,
        totalSampleRecordCount: 4,
        viewTypes: ['kanban'],
        tables: []
      }
    ]
    const instantiated = {
      base,
      tables: [],
      primaryTableId: 'tbl_1',
      createdRecordCount: 0
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(summaries))
      .mockResolvedValueOnce(jsonResponse(instantiated))
    const transport = createRuntimeTransport({
      fetchImpl: fetchMock as unknown as typeof fetch
    })

    await expect(transport.listStarterTemplates()).resolves.toEqual(summaries)
    const [listUrl, listInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(listUrl).toBe('/api/v1/templates')
    expect(listInit.method).toBe('GET')
    expect(listInit.body).toBeUndefined()

    const input = {
      templateId: 'crm-pipeline',
      displayName: 'CRM 客户',
      includeSampleRecords: false
    }
    await expect(transport.instantiateStarterTemplate(input)).resolves.toEqual(instantiated)
    const [instantiateUrl, instantiateInit] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(instantiateUrl).toBe('/api/v1/templates/instantiate')
    expect(instantiateInit.method).toBe('POST')
    expect(JSON.parse(String(instantiateInit.body))).toEqual(input)
  })
})
