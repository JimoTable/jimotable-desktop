import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CatalogBase, CatalogTable } from '@shared/catalog/catalog-types'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import type { WorkspaceChangeEvent } from '@shared/rpc/workspace-change-event'
import { BackendCore } from '../backend/core-runtime'
import { registerWorkspaceEventsRoute } from './workspace-events-route'

const temporaryDirectories: string[] = []
const cores: BackendCore[] = []

function createTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-phase2-http-'))
  temporaryDirectories.push(directory)
  return directory
}

function createLanWebShellWebRoot(): string {
  const webRoot = createTempDirectory()
  writeFileSync(
    join(webRoot, 'web-index.html'),
    '<!doctype html><html><body><div id="app"></div></body></html>',
    'utf8'
  )
  const assetsRoot = join(webRoot, 'assets')
  mkdirSync(assetsRoot, { recursive: true })
  writeFileSync(
    join(assetsRoot, 'lan-shell-test-asset.js'),
    'window.__jimoLanShellLoaded = true\n',
    'utf8'
  )
  return webRoot
}

/** Sends an unnormalized request path that fetch/URL would otherwise rewrite. */
function rawRequestStatus(port: number, path: string): Promise<number> {
  return new Promise((resolveStatus, rejectStatus) => {
    const request = httpRequest(
      { host: '127.0.0.1', port, path, method: 'GET' },
      (response) => {
        response.resume()
        response.on('end', () => resolveStatus(response.statusCode ?? 0))
      }
    )
    request.on('error', rejectStatus)
    request.end()
  })
}

function createCore(options: {
  userDataDir: string
  homeDir: string
  resolveRemoteAddress?: () => string | undefined
  webRoot?: string
}): BackendCore {
  const core = new BackendCore({
    userDataDir: options.userDataDir,
    homeDir: options.homeDir,
    httpPort: 0,
    resolveRemoteAddress: options.resolveRemoteAddress,
    webRoot: options.webRoot
  })
  cores.push(core)
  return core
}

async function jsonRequest<T>(
  url: string,
  init?: RequestInit
): Promise<{ status: number; body: T; text: string }> {
  const headers = new Headers(init?.headers)
  if (!headers.has('connection')) {
    headers.set('connection', 'close')
  }
  const response = await fetch(url, { ...init, headers })
  const text = await response.text()
  let body: T
  try {
    body = JSON.parse(text) as T
  } catch {
    body = {} as T
  }
  return { status: response.status, body, text }
}

/** Requests must not reuse keep-alive sockets across listener hot-rebinds. */
function fetchWithConnectionClose(url: string | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers)
  if (!headers.has('connection')) {
    headers.set('connection', 'close')
  }
  return fetch(url, { ...init, headers })
}

function jsonBody(value: unknown): RequestInit {
  return {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value)
  }
}

function waitForRebind(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 120))
}

/** Reads one `workspace-changed` frame from an already opened SSE response. */
async function readSseEvent(
  response: Response,
  timeoutMs = 3_000
): Promise<WorkspaceChangeEvent> {
  const body = response.body
  if (!body) {
    throw new Error('Expected an SSE response body')
  }
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out waiting for an SSE event')), timeoutMs)
    timer.unref()
  })
  try {
    return await Promise.race([
      (async () => {
        for (;;) {
          const boundary = buffer.indexOf('\n\n')
          if (boundary >= 0) {
            const frame = buffer.slice(0, boundary)
            buffer = buffer.slice(boundary + 2)
            const dataLines = frame
              .split('\n')
              .filter((line) => line.startsWith('data:'))
              .map((line) => (line.startsWith('data: ') ? line.slice(6) : line.slice(5)))
            if (dataLines.length > 0) {
              return JSON.parse(dataLines.join('\n')) as WorkspaceChangeEvent
            }
            continue
          }
          const { done, value } = await reader.read()
          if (done) {
            throw new Error('SSE stream ended before an event arrived')
          }
          buffer = `${buffer}${decoder.decode(value, { stream: true })}`.replace(/\r\n/g, '\n')
        }
      })(),
      timeout
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    reader.releaseLock()
  }
}

function listenOnPort(server: Server, port: number): Promise<number> {
  return new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen({ host: '127.0.0.1', port }, () => {
      const address = server.address()
      resolveListen(typeof address === 'object' && address !== null ? address.port : port)
    })
  })
}

async function findFreePort(): Promise<number> {
  const server = createServer()
  const port = await listenOnPort(server, 0)
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
  return port
}

async function occupyPort(): Promise<{ port: number; server: Server }> {
  const server = createServer()
  const port = await listenOnPort(server, 0)
  return { port, server }
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolveClose) => server.close(() => resolveClose()))
}

afterEach(async () => {
  for (const core of cores.splice(0)) {
    try {
      await core.stop()
    } catch {
      // Already stopped by the test.
    }
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('HTTP API server', () => {
  it('serves loopback CRUD and dynamic OpenAPI', async () => {
    const directory = createTempDirectory()
    const builtWebRoot = resolve(process.cwd(), 'out/web')
    const hasBuiltWeb = existsSync(join(builtWebRoot, 'web-index.html'))
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      webRoot: hasBuiltWeb ? builtWebRoot : undefined
    })
    const status = await core.start()
    const baseUrl = status.loopbackApiUrl

    const health = await jsonRequest<{ ok: boolean; lanProtected: boolean }>(
      `${baseUrl}/api/v1/health`
    )
    expect(health.status).toBe(200)
    expect(health.body).toEqual({ ok: true, lanProtected: false })

    const createdBase = await jsonRequest<CatalogBase>(
      `${baseUrl}/api/v1/bases`,
      { method: 'POST', ...jsonBody({ displayName: 'HTTP Base' }) }
    )
    expect(createdBase.status).toBe(200)
    expect(createdBase.body.displayName).toBe('HTTP Base')

    const createdTable = await jsonRequest<CatalogTable>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables`,
      {
        method: 'POST',
        ...jsonBody({
          displayName: 'HTTP Table',
          initialFields: [{ displayName: 'Name', fieldType: 'short_text' }]
        })
      }
    )
    expect(createdTable.status).toBe(200)

    const schema = await jsonRequest<{
      fieldsByTableId: Record<string, Array<{ fieldId: string; displayName: string }>>
    }>(`${baseUrl}/api/v1/bases/${createdBase.body.baseId}/schema`)
    expect(schema.status).toBe(200)
    const field = schema.body.fieldsByTableId[createdTable.body.tableId]?.[0]
    expect(field?.displayName).toBe('Name')
    if (!field) {
      throw new Error('Expected a created field')
    }

    const committed = await jsonRequest<{ records: Array<{ id: string; fields: Record<string, unknown> }> }>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables/${createdTable.body.tableId}/records/change-sets:commit`,
      {
        method: 'POST',
        ...jsonBody({
          operations: [
            { kind: 'CREATE', fields: { [field.fieldId]: 'hello over http' } }
          ]
        })
      }
    )
    expect(committed.status).toBe(200)
    expect(committed.body.records).toHaveLength(1)
    const recordId = committed.body.records[0]?.id
    if (!recordId) {
      throw new Error('Expected a created record')
    }

    const queried = await jsonRequest<{ totalCount: number; records: Array<{ id: string }> }>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables/${createdTable.body.tableId}/records/query`,
      { method: 'POST', ...jsonBody({ filter: { kind: 'matchAll' } }) }
    )
    expect(queried.status).toBe(200)
    expect(queried.body.totalCount).toBe(1)
    expect(queried.body.records[0]?.id).toBe(recordId)

    const fetched = await jsonRequest<{ fields: Record<string, unknown> }>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables/${createdTable.body.tableId}/records/${recordId}`
    )
    expect(fetched.status).toBe(200)
    expect(fetched.body.fields[field.fieldId]).toBe('hello over http')

    const openApi = await jsonRequest<Record<string, unknown>>(
      `${baseUrl}/api/v1/openapi.json`
    )
    expect(openApi.status).toBe(200)
    expect(openApi.body.openapi).toBe('3.1.0')
    expect(openApi.text).toContain('HTTP Base')
    expect(openApi.text).toContain('HTTP Table')
    expect(openApi.text).toContain('Name')
    expect(openApi.text).toContain(createdTable.body.tableId)
    expect(openApi.text).toContain('records/query')
    expect(openApi.text).toContain('records/search')
    expect(openApi.text).toContain('BaseRecordSearchResponse')
    expect(openApi.text).toContain('/api/v1/events')
    expect(openApi.text).toContain('text/event-stream')

    if (hasBuiltWeb) {
      const rootPage = await fetchWithConnectionClose(`${baseUrl}/`)
      expect(rootPage.status).toBe(200)
      expect(rootPage.headers.get('content-type')).toContain('text/html')
      const html = await rootPage.text()
      const assetMatch = /src="\.\/(assets\/[^"]+)"/.exec(html)
      if (assetMatch?.[1]) {
        const asset = await fetchWithConnectionClose(`${baseUrl}/${assetMatch[1]}`)
        expect(asset.status).toBe(200)
        await asset.arrayBuffer()
      }
    }
  })

  it('searches base records over loopback and rejects malformed payloads', async () => {
    const directory = createTempDirectory()
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    const status = await core.start()
    const baseUrl = status.loopbackApiUrl

    const createdBase = await jsonRequest<CatalogBase>(
      `${baseUrl}/api/v1/bases`,
      { method: 'POST', ...jsonBody({ displayName: 'Search HTTP Base' }) }
    )
    const createdTable = await jsonRequest<CatalogTable>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables`,
      {
        method: 'POST',
        ...jsonBody({
          displayName: 'Search HTTP Table',
          initialFields: [
            { displayName: 'Title', fieldType: 'short_text' },
            { displayName: 'Notes', fieldType: 'long_text' }
          ]
        })
      }
    )
    const schema = await jsonRequest<{
      fieldsByTableId: Record<string, Array<{ fieldId: string; displayName: string }>>
    }>(`${baseUrl}/api/v1/bases/${createdBase.body.baseId}/schema`)
    const fields = schema.body.fieldsByTableId[createdTable.body.tableId] ?? []
    const titleField = fields.find((field) => field.displayName === 'Title')
    const notesField = fields.find((field) => field.displayName === 'Notes')
    if (!titleField || !notesField) {
      throw new Error('Expected Title and Notes fields')
    }
    const committed = await jsonRequest<{
      records: Array<{ id: string; fields: Record<string, unknown> }>
    }>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables/${createdTable.body.tableId}/records/change-sets:commit`,
      {
        method: 'POST',
        ...jsonBody({
          operations: [
            {
              kind: 'CREATE',
              fields: {
                [titleField.fieldId]: 'HTTP findme record',
                [notesField.fieldId]: 'secondary text'
              }
            }
          ]
        })
      }
    )
    const recordId = committed.body.records[0]?.id

    const searchUrl = `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/records/search`
    const searched = await jsonRequest<{
      keyword: string
      items: Array<{ recordId: string; tableId: string; matchedFieldId: string }>
      truncated: boolean
      searchedTableCount: number
      totalTableCount: number
    }>(searchUrl, {
      method: 'POST',
      ...jsonBody({
        keyword: 'findme',
        limit: 10,
        limitPerTable: 5,
        preferredTableId: createdTable.body.tableId
      })
    })
    expect(searched.status).toBe(200)
    expect(searched.body.keyword).toBe('findme')
    expect(searched.body.items).toHaveLength(1)
    expect(searched.body.items[0]).toMatchObject({
      recordId,
      tableId: createdTable.body.tableId,
      matchedFieldId: titleField.fieldId
    })
    expect(searched.body.truncated).toBe(false)
    expect(searched.body.searchedTableCount).toBe(1)
    expect(searched.body.totalTableCount).toBe(1)

    const invalidKeyword = await jsonRequest<{ error: { code: string } }>(searchUrl, {
      method: 'POST',
      ...jsonBody({ keyword: 123 })
    })
    expect(invalidKeyword.status).toBe(400)
    expect(invalidKeyword.body.error.code).toBe('INVALID_PAYLOAD')

    const emptyKeyword = await jsonRequest<{ error: { code: string } }>(searchUrl, {
      method: 'POST',
      ...jsonBody({ keyword: '   ' })
    })
    expect(emptyKeyword.status).toBe(400)
    expect(emptyKeyword.body.error.code).toBe('INVALID_QUERY')

    const invalidLimit = await jsonRequest<{ error: { code: string } }>(searchUrl, {
      method: 'POST',
      ...jsonBody({ keyword: 'findme', limit: '10' })
    })
    expect(invalidLimit.status).toBe(400)
    expect(invalidLimit.body.error.code).toBe('INVALID_PAYLOAD')

    const invalidTableIds = await jsonRequest<{ error: { code: string } }>(searchUrl, {
      method: 'POST',
      ...jsonBody({ keyword: 'findme', tableIds: 'tbl_1' })
    })
    expect(invalidTableIds.status).toBe(400)
    expect(invalidTableIds.body.error.code).toBe('INVALID_PAYLOAD')

    const missingTable = await jsonRequest<{ error: { code: string } }>(searchUrl, {
      method: 'POST',
      ...jsonBody({ keyword: 'findme', tableIds: ['tbl_missing'] })
    })
    expect(missingTable.status).toBe(404)
    expect(missingTable.body.error.code).toBe('NOT_FOUND')
  })

  it('protects base record search with the LAN access key guard', async () => {
    const directory = createTempDirectory()
    let spoofedRemote: string | undefined
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      resolveRemoteAddress: () => spoofedRemote
    })
    const initial = await core.start()
    const base = await core.engine.createBase({ displayName: 'LAN Search Base' })
    const table = await core.engine.createTable({
      baseId: base.baseId,
      displayName: 'LAN Search Table',
      initialFields: [{ displayName: 'Title', fieldType: 'short_text' }]
    })
    const schema = await core.engine.getBaseSchema(base.baseId)
    const field = schema.fieldsByTableId[table.tableId]?.[0]
    if (!field) {
      throw new Error('Expected a field')
    }
    await core.engine.commitChangeSet(base.baseId, table.tableId, {
      operations: [{ kind: 'CREATE', fields: { [field.fieldId]: 'lan searchable text' } }]
    })
    const lanStatus = await core.updateAccessConfig({ lanEnabled: true })
    const lanKey = lanStatus.accessConfig.lanAccessKey
    expect(lanKey.length).toBeGreaterThan(0)

    const searchUrl = `${initial.loopbackApiUrl}/api/v1/bases/${base.baseId}/records/search`
    const body = JSON.stringify({ keyword: 'searchable' })

    spoofedRemote = '203.0.113.20'
    const denied = await jsonRequest<{ error: { code: string } }>(searchUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body
    })
    expect(denied.status).toBe(401)
    expect(denied.body.error.code).toBe('UNAUTHORIZED_LAN')

    const allowed = await jsonRequest<{ items: Array<{ tableId: string }> }>(searchUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-jimo-access-key': lanKey },
      body
    })
    expect(allowed.status).toBe(200)
    expect(allowed.body.items).toHaveLength(1)
    expect(allowed.body.items[0]?.tableId).toBe(table.tableId)
  })

  it('serves tabular preview/import/export and protected attachment downloads', async () => {
    const directory = createTempDirectory()
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    const status = await core.start()
    const baseUrl = status.loopbackApiUrl

    const createdBase = await jsonRequest<CatalogBase>(
      `${baseUrl}/api/v1/bases`,
      { method: 'POST', ...jsonBody({ displayName: 'Transfer Base' }) }
    )
    const createdTable = await jsonRequest<CatalogTable>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables`,
      {
        method: 'POST',
        ...jsonBody({
          displayName: 'Transfer Table',
          initialFields: [
            { displayName: 'Title', fieldType: 'short_text' },
            { displayName: 'Count', fieldType: 'integer' }
          ]
        })
      }
    )
    const schema = await jsonRequest<{
      fieldsByTableId: Record<string, Array<{ fieldId: string; displayName: string }>>
    }>(`${baseUrl}/api/v1/bases/${createdBase.body.baseId}/schema`)
    const tableFields = schema.body.fieldsByTableId[createdTable.body.tableId] ?? []
    const titleField = tableFields.find((field) => field.displayName === 'Title')
    const countField = tableFields.find((field) => field.displayName === 'Count')
    expect(titleField).toBeDefined()
    expect(countField).toBeDefined()

    const csv = 'Title,Count\n中文标题,2\n'
    const csvBase64 = Buffer.from(csv, 'utf8').toString('base64')
    const preview = await jsonRequest<{
      headers: string[]
      sampleRows: Record<string, string>[]
      totalRowsEstimate: number
    }>(`${baseUrl}/api/v1/tabular/preview`, {
      method: 'POST',
      ...jsonBody({ format: 'csv', fileBytesBase64: csvBase64 })
    })
    expect(preview.status).toBe(200)
    expect(preview.body.headers).toEqual(['Title', 'Count'])

    const imported = await jsonRequest<{
      insertedCount: number
      updatedCount: number
      createdFieldIds: string[]
    }>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables/${createdTable.body.tableId}/tabular/import`,
      {
        method: 'POST',
        ...jsonBody({
          format: 'csv',
          fileBytesBase64: csvBase64,
          mappings: [
            { sourceHeader: 'Title', targetFieldId: titleField?.fieldId },
            { sourceHeader: 'Count', targetFieldId: countField?.fieldId }
          ]
        })
      }
    )
    expect(imported.status).toBe(200)
    expect(imported.body.insertedCount).toBe(1)

    const exported = await jsonRequest<{
      fileName: string
      mimeType: string
      bytesBase64: string
    }>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables/${createdTable.body.tableId}/tabular/export`,
      { method: 'POST', ...jsonBody({ format: 'csv' }) }
    )
    expect(exported.status).toBe(200)
    expect(exported.body.fileName).toBe('Transfer Table.csv')
    expect(Buffer.from(exported.body.bytesBase64, 'base64').toString('utf8')).toContain(
      '中文标题'
    )

    const exportedXlsx = await jsonRequest<{
      fileName: string
      mimeType: string
      bytesBase64: string
    }>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables/${createdTable.body.tableId}/tabular/export`,
      { method: 'POST', ...jsonBody({ format: 'xlsx' }) }
    )
    expect(exportedXlsx.status).toBe(200)
    expect(exportedXlsx.body.fileName).toBe('Transfer Table.xlsx')
    expect(exportedXlsx.body.mimeType).toContain('spreadsheetml')
    expect(Buffer.from(exportedXlsx.body.bytesBase64, 'base64').subarray(0, 2).toString()).toBe(
      'PK'
    )

    const uploaded = await jsonRequest<{
      attachmentId: string
      fileName: string
      mimeType: string
      sha256: string
    }>(`${baseUrl}/api/v1/attachments`, {
      method: 'POST',
      ...jsonBody({
        fileName: '../../报告.txt',
        mimeType: 'text/plain',
        bytesBase64: Buffer.from('attachment body').toString('base64')
      })
    })
    expect(uploaded.status).toBe(200)
    expect(uploaded.body.fileName).toBe('报告.txt')

    const metadata = await jsonRequest<{ attachmentId: string; sizeBytes: number }>(
      `${baseUrl}/api/v1/attachments/${uploaded.body.attachmentId}/metadata`
    )
    expect(metadata.status).toBe(200)
    expect(metadata.body.sizeBytes).toBe(15)

    const download = await fetchWithConnectionClose(
      `${baseUrl}/api/v1/attachments/${uploaded.body.attachmentId}`
    )
    expect(download.status).toBe(200)
    expect(download.headers.get('content-type')).toBe('text/plain')
    expect(download.headers.get('x-content-type-options')).toBe('nosniff')
    expect(download.headers.get('content-disposition')).toContain('attachment')
    expect(await download.text()).toBe('attachment body')
  })

  it('enforces LAN key auth, redacts secrets and protects loopback-only mutations', async () => {
    const directory = createTempDirectory()
    let spoofedRemote: string | undefined
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      resolveRemoteAddress: () => spoofedRemote
    })
    const initial = await core.start()
    expect(initial.bindHost).toBe('127.0.0.1')

    const lanStatus = await core.updateAccessConfig({ lanEnabled: true })
    expect(lanStatus.bindHost).toBe('0.0.0.0')
    expect(lanStatus.accessConfig.lanAccessKey).toHaveLength(12)
    expect(lanStatus.accessConfig.lanAccessKeyEnabled).toBe(true)
    const baseUrl = lanStatus.loopbackApiUrl
    const lanKey = lanStatus.accessConfig.lanAccessKey

    spoofedRemote = '203.0.113.10'

    const health = await jsonRequest<{ ok: boolean; lanProtected: boolean }>(
      `${baseUrl}/api/v1/health`
    )
    expect(health.status).toBe(200)
    expect(health.body.lanProtected).toBe(true)
    expect(health.text).not.toContain(lanKey)

    const unauthorized = await jsonRequest<{ error: { code: string } }>(
      `${baseUrl}/api/v1/bases`
    )
    expect(unauthorized.status).toBe(401)
    expect(unauthorized.body.error.code).toBe('UNAUTHORIZED_LAN')

    const bearer = await jsonRequest<CatalogBase[]>(`${baseUrl}/api/v1/bases`, {
      headers: { authorization: `Bearer ${lanKey}` }
    })
    expect(bearer.status).toBe(200)
    expect(Array.isArray(bearer.body)).toBe(true)

    const headerKey = await jsonRequest<CatalogBase[]>(`${baseUrl}/api/v1/bases`, {
      headers: { 'x-jimo-access-key': lanKey }
    })
    expect(headerKey.status).toBe(200)

    const remoteStatus = await jsonRequest<RuntimeStatusSnapshot>(
      `${baseUrl}/api/v1/runtime/status`,
      { headers: { 'x-jimo-access-key': lanKey } }
    )
    expect(remoteStatus.status).toBe(200)
    expect(remoteStatus.body.accessConfig.lanAccessKey).toBe('')
    expect(remoteStatus.body.userDataDir).toBe('')
    expect(remoteStatus.text).not.toContain(lanKey)

    const remoteConfigChange = await jsonRequest<{ error: { code: string } }>(
      `${baseUrl}/api/v1/runtime/access-config`,
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'x-jimo-access-key': lanKey
        },
        body: JSON.stringify({ lanEnabled: false })
      }
    )
    expect(remoteConfigChange.status).toBe(401)
    expect(remoteConfigChange.body.error.code).toBe('UNAUTHORIZED_LAN')

    const remoteBackup = await jsonRequest<{ error: { code: string } }>(
      `${baseUrl}/api/v1/runtime/backup/export`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-jimo-access-key': lanKey
        },
        body: JSON.stringify({ destinationFilePath: join(directory, 'lan-backup.sqlite') })
      }
    )
    expect(remoteBackup.status).toBe(401)

    spoofedRemote = undefined
    const localConfig = await jsonRequest<RuntimeStatusSnapshot>(
      `${baseUrl}/api/v1/runtime/access-config`,
      { method: 'PATCH', ...jsonBody({ lanEnabled: false }) }
    )
    expect(localConfig.status).toBe(200)
    await waitForRebind()
    const rebound = await core.getRuntimeStatus()
    expect(rebound.bindHost).toBe('127.0.0.1')
    expect((await jsonRequest(`${rebound.loopbackApiUrl}/api/v1/health`)).status).toBe(200)
  })

  it('serves the LAN web shell without a key only while LAN is enabled', async () => {
    const directory = createTempDirectory()
    const webRoot = createLanWebShellWebRoot()
    let spoofedRemote: string | undefined = '203.0.113.10'
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      resolveRemoteAddress: () => spoofedRemote,
      webRoot
    })
    await core.start()
    const lan = await core.updateAccessConfig({ lanEnabled: true })
    expect(lan.accessConfig.lanAccessKeyEnabled).toBe(true)
    const lanKey = lan.accessConfig.lanAccessKey
    const baseUrl = lan.loopbackApiUrl

    const rootPage = await fetchWithConnectionClose(`${baseUrl}/`)
    expect(rootPage.status).toBe(200)
    expect(rootPage.headers.get('content-type')).toContain('text/html')
    expect(rootPage.headers.get('content-security-policy')).toBeTruthy()
    expect(rootPage.headers.get('x-frame-options')).toBe('DENY')
    expect(rootPage.headers.get('x-content-type-options')).toBe('nosniff')
    expect(rootPage.headers.get('referrer-policy')).toBe('no-referrer')
    expect(await rootPage.text()).not.toContain(lanKey)

    const indexPage = await fetchWithConnectionClose(`${baseUrl}/web-index.html?from=lan`)
    expect(indexPage.status).toBe(200)
    await indexPage.text()

    const asset = await fetchWithConnectionClose(`${baseUrl}/assets/lan-shell-test-asset.js`)
    expect(asset.status).toBe(200)
    expect(asset.headers.get('content-security-policy')).toBeTruthy()
    expect(asset.headers.get('x-content-type-options')).toBe('nosniff')
    await asset.text()

    const headPage = await fetchWithConnectionClose(`${baseUrl}/`, { method: 'HEAD' })
    expect(headPage.status).toBe(200)
    await headPage.arrayBuffer()

    for (const deniedPath of ['/api/v1/bases', '/api/v1/runtime/status']) {
      const denied = await jsonRequest<{ error: { code: string } }>(`${baseUrl}${deniedPath}`)
      expect(denied.status).toBe(401)
      expect(denied.body.error.code).toBe('UNAUTHORIZED_LAN')
    }

    const deniedMcp = await jsonRequest<{ error: { code: string } }>(`${baseUrl}/mcp`, {
      method: 'POST',
      ...jsonBody({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    })
    expect(deniedMcp.status).toBe(401)
    expect(deniedMcp.body.error.code).toBe('UNAUTHORIZED_LAN')

    const deniedPostRoot = await jsonRequest<{ error: { code: string } }>(`${baseUrl}/`, {
      method: 'POST',
      ...jsonBody({})
    })
    expect(deniedPostRoot.status).toBe(401)
    expect(deniedPostRoot.body.error.code).toBe('UNAUTHORIZED_LAN')

    for (const traversalPath of [
      '/assets/../api/v1/bases',
      '/assets/%2e%2e/api/v1/bases'
    ]) {
      expect(await rawRequestStatus(lan.httpPort, traversalPath)).toBe(401)
    }

    await core.updateAccessConfig({ lanEnabled: false })
    await waitForRebind()
    const closedShell = await jsonRequest<{ error: { code: string } }>(
      `${baseUrl}/`
    )
    expect(closedShell.status).toBe(401)
    expect(closedShell.body.error.code).toBe('UNAUTHORIZED_LAN')
  })

  it('rejects untrusted browser origins without granting CORS access', async () => {
    const directory = createTempDirectory()
    const homeDir = join(directory, 'home')
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir
    })
    const status = await core.start()
    const baseUrl = status.loopbackApiUrl
    const attacker = 'https://attacker.example'

    const statusResponse = await fetchWithConnectionClose(`${baseUrl}/api/v1/runtime/status`, {
      headers: { origin: attacker }
    })
    expect(statusResponse.status).toBe(403)
    expect(statusResponse.headers.get('access-control-allow-origin')).not.toBe(attacker)
    await statusResponse.arrayBuffer()

    const injectResponse = await fetchWithConnectionClose(
      `${baseUrl}/api/v1/runtime/mcp-clients/cursor/inject`,
      {
        method: 'POST',
        headers: { origin: attacker, 'content-type': 'application/json' },
        body: '{}'
      }
    )
    expect(injectResponse.status).toBe(403)
    expect(injectResponse.headers.get('access-control-allow-origin')).not.toBe(attacker)
    await injectResponse.arrayBuffer()
    expect(existsSync(join(homeDir, '.cursor', 'mcp.json'))).toBe(false)

    const trustedResponse = await fetchWithConnectionClose(`${baseUrl}/api/v1/runtime/status`, {
      headers: { origin: baseUrl }
    })
    expect(trustedResponse.status).toBe(200)
    expect(trustedResponse.headers.get('access-control-allow-origin')).toBe(baseUrl)
    await trustedResponse.arrayBuffer()
  })

  it('rolls back config and restores the old listener when a rebind fails', async () => {
    const directory = createTempDirectory()
    const initialPort = await findFreePort()
    const occupied = await occupyPort()
    const dataDir = join(directory, 'data')
    const core = new BackendCore({
      userDataDir: dataDir,
      homeDir: join(directory, 'home'),
      httpPort: initialPort
    })
    cores.push(core)
    const started = await core.start()
    expect(started.httpPort).toBeGreaterThan(0)
    const oldUrl = started.loopbackApiUrl

    try {
      await expect(
        core.updateAccessConfig({ httpPort: occupied.port })
      ).rejects.toMatchObject({ code: 'STORAGE_ERROR' })

      const persisted = JSON.parse(
        readFileSync(join(dataDir, 'access-config.json'), 'utf8')
      ) as { httpPort: number }
      expect(persisted.httpPort).toBe(started.httpPort)

      const recovered = await core.getRuntimeStatus()
      expect(recovered.httpListening).toBe(true)
      expect(recovered.httpPort).toBe(started.httpPort)
      expect((await fetchWithConnectionClose(`${oldUrl}/api/v1/health`)).status).toBe(200)

      const patchResponse = await fetchWithConnectionClose(`${oldUrl}/api/v1/runtime/access-config`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ httpPort: occupied.port })
      })
      expect(patchResponse.status).toBeGreaterThanOrEqual(400)
      const patchBody = (await patchResponse.json()) as { error: { code: string } }
      expect(patchBody.error.code).toBe('STORAGE_ERROR')
      const afterPatch = JSON.parse(
        readFileSync(join(dataDir, 'access-config.json'), 'utf8')
      ) as { httpPort: number }
      expect(afterPatch.httpPort).toBe(started.httpPort)
      expect((await fetchWithConnectionClose(`${oldUrl}/api/v1/health`)).status).toBe(200)
    } finally {
      await closeServer(occupied.server)
    }
  })

  it('closes an active MCP SSE stream before stopping the server', async () => {
    const directory = createTempDirectory()
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    const status = await core.start()
    const controller = new AbortController()
    const response = await fetch(`${status.loopbackApiUrl}/mcp`, {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal
    })
    expect(response.status).toBe(200)

    const startedAt = Date.now()
    await core.stop()
    expect(Date.now() - startedAt).toBeLessThan(2000)
    controller.abort()
    await expect(core.engine.listBases()).rejects.toMatchObject({ code: 'STORAGE_ERROR' })
  })

  it('respects a custom mcpStdioCommand and resolves the CLI independently of cwd', async () => {
    const directory = createTempDirectory()
    const customCommand = { command: '/custom/jimotable', args: ['mcp', '--custom'] }
    const custom = new BackendCore({
      userDataDir: join(directory, 'explicit-data'),
      homeDir: join(directory, 'explicit-home'),
      mcpStdioCommand: customCommand
    })
    cores.push(custom)
    expect((await custom.getRuntimeStatus()).mcpStdioCommand).toEqual(customCommand)

    const cliPath = resolve(process.cwd(), 'out/cli/index.cjs')
    if (!existsSync(cliPath)) {
      return
    }
    const previousCwd = process.cwd()
    const isolatedCwd = createTempDirectory()
    process.chdir(isolatedCwd)
    try {
      const core = new BackendCore({
        userDataDir: join(directory, 'cwd-data'),
        homeDir: join(directory, 'cwd-home')
      })
      cores.push(core)
      const status = await core.getRuntimeStatus()
      expect(status.mcpStdioCommand.args[0]).toBe(cliPath)
      expect(status.mcpStdioCommand.args[0]).not.toContain(isolatedCwd)
    } finally {
      process.chdir(previousCwd)
    }

  })

  it('injects the requested MCP transport over HTTP and rejects invalid values', async () => {
    const directory = createTempDirectory()
    const configPath = join(directory, 'home', 'claude.json')
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      configMap: { 'claude-code': configPath },
      httpPort: 0
    })
    cores.push(core)
    const status = await core.start()
    const injectUrl = `${status.loopbackApiUrl}/api/v1/runtime/mcp-clients/claude-code/inject`

    const httpInject = await jsonRequest<{ installedTransport: string }>(injectUrl, {
      method: 'POST',
      ...jsonBody({ transport: 'http' })
    })
    expect(httpInject.status).toBe(200)
    expect(httpInject.body.installedTransport).toBe('http')
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as {
      mcpServers: Record<string, unknown>
    }
    expect(parsed.mcpServers.jimotable).toEqual({
      type: 'http',
      url: `http://127.0.0.1:${status.httpPort}/mcp`
    })

    const invalid = await jsonRequest<{ error: { code: string } }>(injectUrl, {
      method: 'POST',
      ...jsonBody({ transport: 'sse' })
    })
    expect(invalid.status).toBe(400)
    expect(invalid.body.error.code).toBe('INVALID_PAYLOAD')

    const omitted = await jsonRequest<{ installedTransport: string }>(injectUrl, {
      method: 'POST'
    })
    expect(omitted.status).toBe(200)
    expect(omitted.body.installedTransport).toBe('stdio')
  })

  it('serves MCP diagnostics on loopback and rejects LAN callers with 403', async () => {
    const directory = createTempDirectory()
    let spoofedRemote: string | undefined
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      resolveRemoteAddress: () => spoofedRemote
    })
    const status = await core.start()
    const diagnosticsUrl = `${status.loopbackApiUrl}/api/v1/runtime/mcp-diagnostics`

    const local = await jsonRequest<{
      overall: string
      httpProbe: { ok: boolean; latencyMs?: number }
      stdioProbe: { command: string }
      clients: unknown[]
      items: unknown[]
    }>(diagnosticsUrl, { method: 'POST' })
    expect(local.status).toBe(200)
    expect(local.body.httpProbe.ok).toBe(true)
    expect(local.body.httpProbe.latencyMs).toBeTypeOf('number')
    expect(local.body.stdioProbe.command.length).toBeGreaterThan(0)
    expect(local.body.clients).toHaveLength(14)
    expect(Array.isArray(local.body.items)).toBe(true)

    const lan = await core.updateAccessConfig({ lanEnabled: true })
    const lanKey = lan.accessConfig.lanAccessKey
    spoofedRemote = '203.0.113.10'
    const rejected = await jsonRequest<{ error: { code: string } }>(diagnosticsUrl, {
      method: 'POST',
      headers: { 'x-jimo-access-key': lanKey, 'content-type': 'application/json' },
      body: '{}'
    })
    expect(rejected.status).toBe(403)
    expect(rejected.body.error.code).toBe('FORBIDDEN')

    spoofedRemote = undefined
    const stillLocal = await jsonRequest(diagnosticsUrl, { method: 'POST' })
    expect(stillLocal.status).toBe(200)
  })

  it('serves storage stats and cleanup on loopback and rejects LAN callers with 403', async () => {
    const directory = createTempDirectory()
    let spoofedRemote: string | undefined
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      resolveRemoteAddress: () => spoofedRemote
    })
    const status = await core.start()
    const statsUrl = `${status.loopbackApiUrl}/api/v1/runtime/storage-stats`
    const cleanupUrl = `${status.loopbackApiUrl}/api/v1/runtime/storage-cleanup`

    const stats = await jsonRequest<{
      sqliteBytes: number
      attachmentCount: number
      orphanAttachmentCount: number
      orphanGraceMinutes: number
    }>(statsUrl)
    expect(stats.status).toBe(200)
    expect(stats.body.sqliteBytes).toBeGreaterThan(0)
    expect(stats.body.attachmentCount).toBe(0)
    expect(stats.body.orphanAttachmentCount).toBe(0)
    expect(stats.body.orphanGraceMinutes).toBe(10)

    const cleanup = await jsonRequest<{
      purgedAttachmentCount: number
      vacuumed: boolean
      sqliteBytesBefore: number
      sqliteBytesAfter: number
    }>(cleanupUrl, {
      method: 'POST',
      ...jsonBody({ purgeOrphanAttachments: true, vacuum: true })
    })
    expect(cleanup.status).toBe(200)
    expect(cleanup.body.purgedAttachmentCount).toBe(0)
    expect(cleanup.body.vacuumed).toBe(true)
    expect(cleanup.body.sqliteBytesBefore).toBeGreaterThan(0)
    expect(cleanup.body.sqliteBytesAfter).toBeGreaterThan(0)

    const invalid = await jsonRequest<{ error: { code: string } }>(cleanupUrl, {
      method: 'POST',
      ...jsonBody({ vacuum: 'yes' })
    })
    expect(invalid.status).toBe(400)
    expect(invalid.body.error.code).toBe('INVALID_PAYLOAD')

    const lan = await core.updateAccessConfig({ lanEnabled: true })
    const lanKey = lan.accessConfig.lanAccessKey
    spoofedRemote = '203.0.113.10'
    const rejectedStats = await jsonRequest<{ error: { code: string } }>(statsUrl, {
      headers: { 'x-jimo-access-key': lanKey }
    })
    expect(rejectedStats.status).toBe(403)
    expect(rejectedStats.body.error.code).toBe('FORBIDDEN')

    const rejectedCleanup = await jsonRequest<{ error: { code: string } }>(cleanupUrl, {
      method: 'POST',
      headers: {
        'x-jimo-access-key': lanKey,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ vacuum: true })
    })
    expect(rejectedCleanup.status).toBe(403)
    expect(rejectedCleanup.body.error.code).toBe('FORBIDDEN')

    spoofedRemote = undefined
    const stillLocal = await jsonRequest(statsUrl)
    expect(stillLocal.status).toBe(200)
  })

  it('hot rebinds the listener when LAN mode toggles', async () => {
    const directory = createTempDirectory()
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    const first = await core.start()
    expect(first.bindHost).toBe('127.0.0.1')

    const lan = await core.updateAccessConfig({ lanEnabled: true })
    expect(lan.bindHost).toBe('0.0.0.0')
    expect(lan.httpPort).toBe(first.httpPort)
    expect(lan.httpListening).toBe(true)
    expect((await jsonRequest(`${lan.loopbackApiUrl}/api/v1/health`)).status).toBe(200)

    const local = await core.updateAccessConfig({ lanEnabled: false })
    expect(local.bindHost).toBe('127.0.0.1')
    expect(local.httpPort).toBe(first.httpPort)
    expect((await jsonRequest(`${local.loopbackApiUrl}/api/v1/health`)).status).toBe(200)
  })
})

describe('workspace event stream', () => {
  it('streams catalog events over SSE headers and stops with an open client', async () => {
    const directory = createTempDirectory()
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    const status = await core.start()
    const controller = new AbortController()
    const response = await fetch(`${status.loopbackApiUrl}/api/v1/events`, {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    expect(response.headers.get('cache-control')).toBe('no-cache')
    expect(response.headers.get('connection')).toBe('keep-alive')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(response.headers.get('content-security-policy')).toBeTruthy()
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')

    const eventPromise = readSseEvent(response)
    const base = await core.createBase({ displayName: 'SSE Base' })
    const event = await eventPromise
    expect(event).toMatchObject({ scope: 'catalog', origin: 'ui', baseId: base.baseId })

    const startedAt = Date.now()
    await core.stop()
    expect(Date.now() - startedAt).toBeLessThan(2_000)
    controller.abort()
  })

  it('enforces Origin and LAN key protection without a query-string token', async () => {
    const directory = createTempDirectory()
    let spoofedRemote: string | undefined
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      resolveRemoteAddress: () => spoofedRemote
    })
    const initial = await core.start()

    const untrusted = await fetchWithConnectionClose(`${initial.loopbackApiUrl}/api/v1/events`, {
      headers: { accept: 'text/event-stream', origin: 'https://attacker.example' }
    })
    expect(untrusted.status).toBe(403)
    await untrusted.arrayBuffer()

    const lan = await core.updateAccessConfig({ lanEnabled: true })
    spoofedRemote = '203.0.113.10'
    const denied = await fetchWithConnectionClose(`${lan.loopbackApiUrl}/api/v1/events`, {
      headers: { accept: 'text/event-stream' }
    })
    expect(denied.status).toBe(401)
    const deniedBody = (await denied.json()) as { error: { code: string } }
    expect(deniedBody.error.code).toBe('UNAUTHORIZED_LAN')

    const queryKey = await fetchWithConnectionClose(
      `${lan.loopbackApiUrl}/api/v1/events?accessKey=${encodeURIComponent(lan.accessConfig.lanAccessKey)}`,
      { headers: { accept: 'text/event-stream' } }
    )
    expect(queryKey.status).toBe(401)
    await queryKey.arrayBuffer()

    const allowed = await fetch(`${lan.loopbackApiUrl}/api/v1/events`, {
      headers: {
        accept: 'text/event-stream',
        'x-jimo-access-key': lan.accessConfig.lanAccessKey
      }
    })
    expect(allowed.status).toBe(200)
    await core.stop()
  })

  it('closes open SSE clients before a hot rebind completes', async () => {
    const directory = createTempDirectory()
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    const initial = await core.start()
    const controller = new AbortController()
    const stream = await fetch(`${initial.loopbackApiUrl}/api/v1/events`, {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal
    })
    expect(stream.status).toBe(200)

    const startedAt = Date.now()
    const lan = await core.updateAccessConfig({ lanEnabled: true })
    expect(Date.now() - startedAt).toBeLessThan(2_000)

    const rebound = await fetch(`${lan.loopbackApiUrl}/api/v1/events`, {
      headers: { accept: 'text/event-stream' }
    })
    expect(rebound.status).toBe(200)
    controller.abort()
    await core.stop()
  })

  it('labels LAN browser writes as lan_api even when the request says provenance ui', async () => {
    const directory = createTempDirectory()
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    const status = await core.start()
    const base = await core.createBase({ displayName: 'LAN Origin Base' })
    const table = await core.createTable({ baseId: base.baseId, displayName: 'LAN Origin Table' })
    const field = await core.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Name',
      fieldType: 'short_text'
    })
    const controller = new AbortController()
    const stream = await fetch(`${status.loopbackApiUrl}/api/v1/events`, {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal
    })
    expect(stream.status).toBe(200)

    const eventPromise = readSseEvent(stream)
    const response = await fetchWithConnectionClose(
      `${status.loopbackApiUrl}/api/v1/bases/${base.baseId}/tables/${table.tableId}/records/change-sets:commit`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          operations: [{ kind: 'CREATE', fields: { [field.fieldId]: 'browser write' } }],
          provenance: 'ui'
        })
      }
    )
    expect(response.status).toBe(200)
    const event = await eventPromise
    expect(event).toMatchObject({ scope: 'records', origin: 'lan_api' })

    controller.abort()
    await core.stop()
  })

  it('labels MCP HTTP writes with origin mcp', async () => {
    const directory = createTempDirectory()
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    const status = await core.start()
    const controller = new AbortController()
    const stream = await fetch(`${status.loopbackApiUrl}/api/v1/events`, {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal
    })
    expect(stream.status).toBe(200)

    const eventPromise = readSseEvent(stream)
    const client = new Client({ name: 'sse-origin-mcp', version: '1.0.0' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${status.loopbackApiUrl}/mcp`), {
        fetch: fetchWithConnectionClose
      })
    )
    const created = await client.callTool({
      name: 'jimo_create_base',
      arguments: { displayName: 'MCP SSE Base' }
    })
    expect(created.isError).not.toBe(true)

    const event = await eventPromise
    expect(event).toMatchObject({ scope: 'catalog', origin: 'mcp' })
    expect(event.baseId).toBeTruthy()

    await client.close()
    await core.stop()
    controller.abort()
  })
})

describe('HTTP MCP local file guard', () => {
  function toolText(result: unknown): string {
    if (typeof result !== 'object' || result === null) {
      return ''
    }
    const content = (result as { content?: unknown }).content
    if (!Array.isArray(content)) {
      return ''
    }
    const first = content[0] as { text?: string } | undefined
    return first?.text ?? ''
  }

  it('allows local file paths for loopback MCP and rejects them for LAN clients', async () => {
    const directory = createTempDirectory()
    let spoofedRemote: string | undefined
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      resolveRemoteAddress: () => spoofedRemote
    })
    const started = await core.start()
    const base = await core.engine.createBase({ displayName: 'MCP 文件' })
    const table = await core.engine.createTable({
      baseId: base.baseId,
      displayName: '表'
    })
    await core.engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '标题',
      fieldType: 'short_text'
    })
    const csvPath = join(directory, 'people.csv')
    writeFileSync(csvPath, '标题\n甲\n', 'utf8')

    const loopbackClient = new Client({ name: 'loopback-mcp', version: '1.0.0' })
    await loopbackClient.connect(
      new StreamableHTTPClientTransport(new URL(`${started.loopbackApiUrl}/mcp`), {
        fetch: fetchWithConnectionClose
      })
    )
    const preview = await loopbackClient.callTool({
      name: 'jimo_preview_tabular_import',
      arguments: { filePath: csvPath }
    })
    expect(preview.isError).not.toBe(true)
    expect(toolText(preview)).toContain('标题')
    await loopbackClient.close()

    const lanStatus = await core.updateAccessConfig({ lanEnabled: true })
    expect(lanStatus.accessConfig.lanAccessKeyEnabled).toBe(true)
    spoofedRemote = '203.0.113.10'

    const lanClient = new Client({ name: 'lan-mcp', version: '1.0.0' })
    await lanClient.connect(
      new StreamableHTTPClientTransport(new URL(`${lanStatus.loopbackApiUrl}/mcp`), {
        fetch: fetchWithConnectionClose,
        requestInit: {
          headers: { 'x-jimo-access-key': lanStatus.accessConfig.lanAccessKey }
        }
      })
    )
    const denied = await lanClient.callTool({
      name: 'jimo_preview_tabular_import',
      arguments: { filePath: csvPath }
    })
    expect(denied.isError).toBe(true)
    expect(toolText(denied)).toContain('FORBIDDEN')
    expect(toolText(denied)).toContain('loopback_required')
    await lanClient.close()
  })
})

/** Minimal Fastify stand-in so route-level backpressure can be driven without a real socket. */
class FakeEventResponse extends EventEmitter {
  writableLength = 0
  writableEnded = false
  readonly frames: string[] = []
  acceptWrites = true

  write(chunk: string): boolean {
    this.frames.push(chunk)
    if (!this.acceptWrites) {
      this.writableLength += chunk.length
      return false
    }
    this.writableLength = 0
    return true
  }

  writeHead(): this {
    return this
  }

  flushHeaders(): void {}

  end(): void {
    this.writableEnded = true
  }

  destroy(): void {
    this.writableEnded = true
    this.emit('close')
  }
}

class FakeEventReply {
  readonly raw = new FakeEventResponse()
  statusCode = 200
  payload: unknown
  hijacked = false

  code(status: number): this {
    this.statusCode = status
    return this
  }

  send(payload: unknown): this {
    this.payload = payload
    return this
  }

  hijack(): void {
    this.hijacked = true
  }
}

type FakeEventListener = (request: unknown, reply: FakeEventReply) => Promise<void>

function createFakeEventApp(): {
  handlers: Map<string, FakeEventListener>
  get: (path: string, handler: FakeEventListener) => void
} {
  const handlers = new Map<string, FakeEventListener>()
  return {
    handlers,
    get(path: string, handler: FakeEventListener) {
      handlers.set(path, handler)
    }
  }
}

function routeHandler(
  handlers: Map<string, FakeEventListener>
): FakeEventListener {
  const handler = handlers.get('/api/v1/events')
  if (!handler) {
    throw new Error('Expected /api/v1/events handler')
  }
  return handler
}

describe('workspace event stream backpressure and limits', () => {
  it('rejects connections beyond the active SSE cap with a 503 JSON error', async () => {
    const harness = createFakeEventApp()
    const handle = registerWorkspaceEventsRoute(harness as unknown as FastifyInstance, {
      subscribeWorkspaceChanges: () => () => {},
      maxConnections: 1
    })
    const open = routeHandler(harness.handlers)

    const first = new FakeEventReply()
    await open({}, first)
    expect(first.hijacked).toBe(true)

    const second = new FakeEventReply()
    await open({}, second)
    expect(second.hijacked).toBe(false)
    expect(second.statusCode).toBe(503)
    expect(second.payload).toEqual({
      error: {
        code: 'STORAGE_ERROR',
        message: 'Too many active event stream connections'
      }
    })

    await handle.closeActiveConnections()
    const afterClose = new FakeEventReply()
    await open({}, afterClose)
    expect(afterClose.hijacked).toBe(true)
    await handle.closeActiveConnections()
  })

  it('coalesces frames while backpressured and closes a stream that never drains', async () => {
    vi.useFakeTimers()
    let emit: ((event: WorkspaceChangeEvent) => void) | undefined
    const unsubscribe = vi.fn()
    const harness = createFakeEventApp()
    const handle = registerWorkspaceEventsRoute(harness as unknown as FastifyInstance, {
      subscribeWorkspaceChanges: (listener) => {
        emit = listener
        return unsubscribe
      },
      maxBufferedBytes: 1_024,
      backpressureDeadlineMs: 500,
      pingIntervalMs: 60_000
    })
    const reply = new FakeEventReply()
    await routeHandler(harness.handlers)({}, reply)
    expect(reply.hijacked).toBe(true)
    expect(reply.raw.frames).toHaveLength(1)

    reply.raw.acceptWrites = false
    emit?.({
      seq: 1,
      timestamp: '2026-01-01T00:00:00.000Z',
      scope: 'records',
      origin: 'mcp'
    })
    expect(reply.raw.frames).toHaveLength(2)
    const framesAfterBackpressure = reply.raw.frames.length

    emit?.({
      seq: 2,
      timestamp: '2026-01-01T00:00:01.000Z',
      scope: 'records',
      origin: 'mcp'
    })
    emit?.({
      seq: 3,
      timestamp: '2026-01-01T00:00:02.000Z',
      scope: 'catalog',
      origin: 'mcp'
    })
    expect(reply.raw.frames).toHaveLength(framesAfterBackpressure)

    reply.raw.acceptWrites = true
    reply.raw.writableLength = 0
    reply.raw.emit('drain')
    expect(reply.raw.frames).toHaveLength(framesAfterBackpressure + 1)
    expect(reply.raw.frames.at(-1)).toContain('"scope":"external"')

    reply.raw.acceptWrites = false
    emit?.({
      seq: 4,
      timestamp: '2026-01-01T00:00:03.000Z',
      scope: 'records',
      origin: 'mcp'
    })
    await vi.advanceTimersByTimeAsync(500)
    expect(reply.raw.writableEnded).toBe(true)
    expect(unsubscribe).toHaveBeenCalled()

    await handle.closeActiveConnections()
    vi.useRealTimers()
  })
})

describe('HTTP API view queries and recordIds exports', () => {
  it('forwards viewId on records/query and recordIds on export and documents them in OpenAPI', async () => {
    const directory = createTempDirectory()
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    const status = await core.start()
    const baseUrl = status.loopbackApiUrl

    const createdBase = await jsonRequest<CatalogBase>(
      `${baseUrl}/api/v1/bases`,
      { method: 'POST', ...jsonBody({ displayName: 'View HTTP Base' }) }
    )
    const createdTable = await jsonRequest<CatalogTable>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables`,
      {
        method: 'POST',
        ...jsonBody({
          displayName: 'View HTTP Table',
          initialFields: [
            { displayName: 'Name', fieldType: 'short_text' },
            { displayName: 'Qty', fieldType: 'integer' }
          ]
        })
      }
    )
    const schema = await jsonRequest<{
      fieldsByTableId: Record<string, Array<{ fieldId: string; displayName: string }>>
    }>(`${baseUrl}/api/v1/bases/${createdBase.body.baseId}/schema`)
    const fields = schema.body.fieldsByTableId[createdTable.body.tableId] ?? []
    const nameField = fields.find((field) => field.displayName === 'Name')
    const qtyField = fields.find((field) => field.displayName === 'Qty')
    if (!nameField || !qtyField) {
      throw new Error('Expected Name and Qty fields')
    }

    const committed = await jsonRequest<{
      records: Array<{ id: string; fields: Record<string, unknown> }>
    }>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables/${createdTable.body.tableId}/records/change-sets:commit`,
      {
        method: 'POST',
        ...jsonBody({
          operations: [
            { kind: 'CREATE', fields: { [nameField.fieldId]: 'Low', [qtyField.fieldId]: 1 } },
            { kind: 'CREATE', fields: { [nameField.fieldId]: 'Mid', [qtyField.fieldId]: 2 } },
            { kind: 'CREATE', fields: { [nameField.fieldId]: 'High', [qtyField.fieldId]: 3 } }
          ]
        })
      }
    )
    const idByName = new Map(
      committed.body.records.map((record) => [
        String(record.fields[nameField.fieldId]),
        record.id
      ])
    )

    const savedView = await jsonRequest<{
      viewId: string
      config: { frozenColumns?: number }
    }>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables/${createdTable.body.tableId}/views`,
      {
        method: 'POST',
        ...jsonBody({
          displayName: 'Qty >= 2',
          config: {
            filter: {
              kind: 'predicate',
              fieldId: qtyField.fieldId,
              operator: 'GTE',
              value: { type: 'INTEGER', value: 2 }
            },
            sorts: [{ fieldId: qtyField.fieldId, direction: 'DESC' }],
            hiddenFieldIds: [],
            columnWidths: {},
            frozenColumns: 1
          }
        })
      }
    )
    expect(savedView.status).toBe(200)
    expect(savedView.body.config.frozenColumns).toBe(1)

    const viewQuery = await jsonRequest<{
      totalCount: number
      records: Array<{ fields: Record<string, unknown> }>
    }>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables/${createdTable.body.tableId}/records/query`,
      {
        method: 'POST',
        ...jsonBody({ viewId: savedView.body.viewId })
      }
    )
    expect(viewQuery.status).toBe(200)
    expect(viewQuery.body.totalCount).toBe(2)
    expect(
      viewQuery.body.records.map((record) => record.fields[nameField.fieldId])
    ).toEqual(['High', 'Mid'])

    const selectedExport = await jsonRequest<{
      rowCount: number
      bytesBase64: string
    }>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables/${createdTable.body.tableId}/tabular/export`,
      {
        method: 'POST',
        ...jsonBody({
          format: 'csv',
          fieldIds: [nameField.fieldId, qtyField.fieldId],
          recordIds: [idByName.get('Low'), idByName.get('High')],
          query: { sorts: [{ fieldId: qtyField.fieldId, direction: 'DESC' }] }
        })
      }
    )
    expect(selectedExport.status).toBe(200)
    expect(selectedExport.body.rowCount).toBe(2)
    const csvText = Buffer.from(selectedExport.body.bytesBase64, 'base64')
      .toString('utf8')
      .replace(/^\uFEFF/, '')
    expect(csvText.split('\r\n').filter(Boolean)).toEqual([
      'Name,Qty',
      'High,3',
      'Low,1'
    ])

    const viewSelectedExport = await jsonRequest<{
      rowCount: number
      bytesBase64: string
    }>(
      `${baseUrl}/api/v1/bases/${createdBase.body.baseId}/tables/${createdTable.body.tableId}/tabular/export`,
      {
        method: 'POST',
        ...jsonBody({
          format: 'csv',
          fieldIds: [nameField.fieldId],
          recordIds: [idByName.get('Low'), idByName.get('Mid'), idByName.get('High')],
          query: { viewId: savedView.body.viewId }
        })
      }
    )
    expect(viewSelectedExport.status).toBe(200)
    expect(viewSelectedExport.body.rowCount).toBe(2)
    expect(
      Buffer.from(viewSelectedExport.body.bytesBase64, 'base64')
        .toString('utf8')
        .replace(/^\uFEFF/, '')
        .split('\r\n')
        .filter(Boolean)
    ).toEqual(['Name', 'High', 'Mid'])

    const openApi = await jsonRequest<Record<string, unknown>>(
      `${baseUrl}/api/v1/openapi.json`
    )
    expect(openApi.status).toBe(200)
    expect(openApi.text).toContain('"viewId"')
    expect(openApi.text).toContain('"recordIds"')
    expect(openApi.text).toContain('"frozenColumns"')
    expect(openApi.text).toContain('"valueMode"')
  })

  it('forwards valueMode display/raw on tabular export and rejects invalid values', async () => {
    const directory = createTempDirectory()
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home')
    })
    const status = await core.start()
    const baseUrl = status.loopbackApiUrl
    const base = await core.engine.createBase({ displayName: 'HTTP Display Base' })
    const table = await core.engine.createTable({
      baseId: base.baseId,
      displayName: 'HTTP Display Table'
    })
    const titleField = await core.engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Title',
      fieldType: 'short_text'
    })
    const levelField = await core.engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Level',
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: {
          options: [{ key: 'ka', label: 'KA大客户', color: 'blue' }]
        },
        nullable: true,
        defaultValue: null
      }
    })
    const activeField = await core.engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Active',
      fieldType: 'boolean'
    })
    await core.engine.commitChangeSet(base.baseId, table.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: {
            [titleField.fieldId]: '甲',
            [levelField.fieldId]: 'ka',
            [activeField.fieldId]: true
          }
        }
      ]
    })
    const exportUrl = `${baseUrl}/api/v1/bases/${base.baseId}/tables/${table.tableId}/tabular/export`
    const display = await jsonRequest<{ rowCount: number; bytesBase64: string }>(exportUrl, {
      method: 'POST',
      ...jsonBody({
        format: 'csv',
        valueMode: 'display',
        fieldIds: [titleField.fieldId, levelField.fieldId, activeField.fieldId]
      })
    })
    expect(display.status).toBe(200)
    expect(display.body.rowCount).toBe(1)
    expect(
      Buffer.from(display.body.bytesBase64, 'base64')
        .toString('utf8')
        .replace(/^\uFEFF/, '')
        .split('\r\n')
        .filter(Boolean)
    ).toEqual(['Title,Level,Active', '甲,KA大客户,是'])

    const raw = await jsonRequest<{ bytesBase64: string }>(exportUrl, {
      method: 'POST',
      ...jsonBody({
        format: 'csv',
        fieldIds: [levelField.fieldId, activeField.fieldId]
      })
    })
    expect(raw.status).toBe(200)
    expect(
      Buffer.from(raw.body.bytesBase64, 'base64')
        .toString('utf8')
        .replace(/^\uFEFF/, '')
        .split('\r\n')
        .filter(Boolean)
    ).toEqual(['Level,Active', 'ka,true'])

    const explicitRaw = await jsonRequest<{ bytesBase64: string }>(exportUrl, {
      method: 'POST',
      ...jsonBody({
        format: 'csv',
        valueMode: 'raw',
        fieldIds: [levelField.fieldId, activeField.fieldId]
      })
    })
    expect(explicitRaw.status).toBe(200)
    expect(explicitRaw.body.bytesBase64).toBe(raw.body.bytesBase64)

    const invalid = await jsonRequest<{ error: { code: string; message?: string } }>(exportUrl, {
      method: 'POST',
      ...jsonBody({ format: 'csv', valueMode: 'bogus' })
    })
    expect(invalid.status).toBe(400)
    expect(invalid.body.error.code).toBe('INVALID_PAYLOAD')
    expect(invalid.text).toContain('valueMode')
  })
})

describe('HTTP MCP resources under LAN auth', () => {
  it('requires the LAN key for MCP resources and serves them to authorized LAN clients', async () => {
    const directory = createTempDirectory()
    let spoofedRemote: string | undefined
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      resolveRemoteAddress: () => spoofedRemote
    })
    const started = await core.start()
    const base = await core.engine.createBase({ displayName: 'Resource Base' })
    const table = await core.engine.createTable({
      baseId: base.baseId,
      displayName: 'Resource Table'
    })
    await core.engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Name',
      fieldType: 'short_text'
    })
    const schemaUri = `jimotable://bases/${encodeURIComponent(base.baseId)}/schema`

    const loopbackClient = new Client({ name: 'loopback-resource', version: '1.0.0' })
    await loopbackClient.connect(
      new StreamableHTTPClientTransport(new URL(`${started.loopbackApiUrl}/mcp`), {
        fetch: fetchWithConnectionClose
      })
    )
    const loopbackRead = await loopbackClient.readResource({ uri: schemaUri })
    const loopbackText = (loopbackRead.contents[0] as { text?: string }).text ?? ''
    expect(JSON.parse(loopbackText).base.baseId).toBe(base.baseId)
    await loopbackClient.close()

    const lanStatus = await core.updateAccessConfig({ lanEnabled: true })
    expect(lanStatus.accessConfig.lanAccessKeyEnabled).toBe(true)
    spoofedRemote = '203.0.113.30'

    const denied = await fetchWithConnectionClose(`${lanStatus.loopbackApiUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'resources/read',
        params: { uri: 'jimotable://workspace/bases' }
      })
    })
    expect(denied.status).toBe(401)
    await denied.arrayBuffer()

    const missingKeyClient = new Client({ name: 'missing-key-mcp', version: '1.0.0' })
    await expect(
      missingKeyClient.connect(
        new StreamableHTTPClientTransport(new URL(`${lanStatus.loopbackApiUrl}/mcp`), {
          fetch: fetchWithConnectionClose
        })
      )
    ).rejects.toThrow()
    await missingKeyClient.close().catch(() => {})

    const lanClient = new Client({ name: 'lan-resource-mcp', version: '1.0.0' })
    await lanClient.connect(
      new StreamableHTTPClientTransport(new URL(`${lanStatus.loopbackApiUrl}/mcp`), {
        fetch: fetchWithConnectionClose,
        requestInit: {
          headers: { 'x-jimo-access-key': lanStatus.accessConfig.lanAccessKey }
        }
      })
    )
    try {
      const workspaceRead = await lanClient.readResource({
        uri: 'jimotable://workspace/bases'
      })
      const workspaceText = (workspaceRead.contents[0] as { text?: string }).text ?? ''
      expect(JSON.parse(workspaceText)).toEqual(await core.listBases())
      expect(workspaceText).not.toContain(lanStatus.accessConfig.lanAccessKey)
      const schemaRead = await lanClient.readResource({ uri: schemaUri })
      const schemaText = (schemaRead.contents[0] as { text?: string }).text ?? ''
      const schemaPayload = JSON.parse(schemaText) as {
        base: CatalogBase
        fieldsByTableId: Record<string, unknown[]>
      }
      expect(schemaPayload.base.baseId).toBe(base.baseId)
      expect(schemaPayload.fieldsByTableId[table.tableId]).toHaveLength(1)
    } finally {
      await lanClient.close()
    }
  })
})


describe('HTTP API table management and backlinks routes', () => {
  it('serves reorder, duplicate and backlink routes with validation and LAN auth', async () => {
    const directory = createTempDirectory()
    let spoofedRemote: string | undefined
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      resolveRemoteAddress: () => spoofedRemote
    })
    const status = await core.start()
    const baseUrl = status.loopbackApiUrl

    const createdBase = await jsonRequest<CatalogBase>(
      `${baseUrl}/api/v1/bases`,
      { method: 'POST', ...jsonBody({ displayName: 'Routes Base' }) }
    )
    expect(createdBase.status).toBe(200)
    const baseId = createdBase.body.baseId

    const target = await jsonRequest<CatalogTable>(
      `${baseUrl}/api/v1/bases/${baseId}/tables`,
      {
        method: 'POST',
        ...jsonBody({
          displayName: 'Targets',
          initialFields: [{ displayName: 'Name', fieldType: 'short_text' }]
        })
      }
    )
    expect(target.status).toBe(200)
    const targetSchema = await jsonRequest<{
      fieldsByTableId: Record<string, Array<{ fieldId: string }>>
    }>(`${baseUrl}/api/v1/bases/${baseId}/schema`)
    const labelId = targetSchema.body.fieldsByTableId[target.body.tableId]?.[0]?.fieldId
    if (!labelId) {
      throw new Error('Expected target label field')
    }
    const targetCreated = await jsonRequest<{ records: Array<{ id: string }> }>(
      `${baseUrl}/api/v1/bases/${baseId}/tables/${target.body.tableId}/records/change-sets:commit`,
      {
        method: 'POST',
        ...jsonBody({
          operations: [{ kind: 'CREATE', fields: { [labelId]: 'Target row' } }]
        })
      }
    )
    const targetRecordId = targetCreated.body.records[0]?.id
    if (!targetRecordId) {
      throw new Error('Expected target record')
    }

    const source = await jsonRequest<CatalogTable>(
      `${baseUrl}/api/v1/bases/${baseId}/tables`,
      {
        method: 'POST',
        ...jsonBody({
          displayName: 'Sources',
          initialFields: [
            { displayName: 'Title', fieldType: 'short_text' },
            {
              displayName: 'Ref',
              fieldType: 'relation',
              definition: {
                type: 'relation',
                config: {
                  cardinality: 'SINGLE',
                  targetTableId: target.body.tableId,
                  labelFieldId: labelId,
                  onDelete: 'SET_NULL'
                },
                nullable: true,
                defaultValue: null
              }
            }
          ]
        })
      }
    )
    expect(source.status).toBe(200)
    const sourceSchema = await jsonRequest<{
      fieldsByTableId: Record<string, Array<{ fieldId: string; fieldType: string }>>
    }>(`${baseUrl}/api/v1/bases/${baseId}/schema`)
    const sourceFields = sourceSchema.body.fieldsByTableId[source.body.tableId] ?? []
    const titleId = sourceFields.find((field) => field.fieldType === 'short_text')!.fieldId
    const relationId = sourceFields.find((field) => field.fieldType === 'relation')!.fieldId
    const sourceCreated = await jsonRequest<{ records: Array<{ id: string }> }>(
      `${baseUrl}/api/v1/bases/${baseId}/tables/${source.body.tableId}/records/change-sets:commit`,
      {
        method: 'POST',
        ...jsonBody({
          operations: [
            {
              kind: 'CREATE',
              fields: { [titleId]: 'Source row', [relationId]: targetRecordId }
            }
          ]
        })
      }
    )
    expect(sourceCreated.status).toBe(200)

    const backlinks = await jsonRequest<
      Array<{ sourceTableId: string; totalCount: number; records: Array<{ label: string }> }>
    >(
      `${baseUrl}/api/v1/bases/${baseId}/tables/${target.body.tableId}/records/${targetRecordId}/backlinks?limitPerField=1`
    )
    expect(backlinks.status).toBe(200)
    expect(backlinks.body).toMatchObject([
      {
        sourceTableId: source.body.tableId,
        totalCount: 1,
        records: [{ label: 'Source row' }]
      }
    ])

    for (const query of ['limitPerField=abc', 'limitPerField=0', 'limitPerField=101', 'limitPerField=']) {
      const invalidLimit = await jsonRequest<{ error: { code: string } }>(
        `${baseUrl}/api/v1/bases/${baseId}/tables/${target.body.tableId}/records/${targetRecordId}/backlinks?${query}`
      )
      expect(invalidLimit.status).toBe(400)
      expect(invalidLimit.body.error.code).toBe('INVALID_PAYLOAD')
    }
    const missingRecord = await jsonRequest<{ error: { code: string } }>(
      `${baseUrl}/api/v1/bases/${baseId}/tables/${target.body.tableId}/records/rec_missing/backlinks`
    )
    expect(missingRecord.status).toBe(404)
    expect(missingRecord.body.error.code).toBe('NOT_FOUND')

    const reordered = await jsonRequest<CatalogTable[]>(
      `${baseUrl}/api/v1/bases/${baseId}/tables/${source.body.tableId}/order`,
      { method: 'PATCH', ...jsonBody({ targetOrder: 0 }) }
    )
    expect(reordered.status).toBe(200)
    expect(reordered.body[0]?.tableId).toBe(source.body.tableId)
    const negativeOrder = await jsonRequest<{ error: { code: string } }>(
      `${baseUrl}/api/v1/bases/${baseId}/tables/${source.body.tableId}/order`,
      { method: 'PATCH', ...jsonBody({ targetOrder: -1 }) }
    )
    expect(negativeOrder.status).toBe(400)
    expect(negativeOrder.body.error.code).toBe('INVALID_PAYLOAD')
    const missingOrder = await jsonRequest<{ error: { code: string } }>(
      `${baseUrl}/api/v1/bases/${baseId}/tables/${source.body.tableId}/order`,
      { method: 'PATCH', ...jsonBody({}) }
    )
    expect(missingOrder.status).toBe(400)

    const duplicated = await jsonRequest<CatalogTable>(
      `${baseUrl}/api/v1/bases/${baseId}/tables/${source.body.tableId}/duplicate`,
      {
        method: 'POST',
        ...jsonBody({ displayName: 'Sources Copy', includeRecords: true })
      }
    )
    expect(duplicated.status).toBe(200)
    expect(duplicated.body.displayName).toBe('Sources Copy')
    const copiedRecords = await jsonRequest<{ totalCount: number; records: Array<{ id: string }> }>(
      `${baseUrl}/api/v1/bases/${baseId}/tables/${duplicated.body.tableId}/records/query`,
      { method: 'POST', ...jsonBody({ filter: { kind: 'matchAll' } }) }
    )
    expect(copiedRecords.status).toBe(200)
    expect(copiedRecords.body.totalCount).toBe(1)
    expect(copiedRecords.body.records[0]?.id).not.toBe(sourceCreated.body.records[0]?.id)

    const emptyDuplicate = await jsonRequest<{ error: { code: string } }>(
      `${baseUrl}/api/v1/bases/${baseId}/tables/${source.body.tableId}/duplicate`,
      { method: 'POST', ...jsonBody({ displayName: '   ' }) }
    )
    expect(emptyDuplicate.status).toBe(400)
    expect(emptyDuplicate.body.error.code).toBe('INVALID_PAYLOAD')
    const badInclude = await jsonRequest<{ error: { code: string } }>(
      `${baseUrl}/api/v1/bases/${baseId}/tables/${source.body.tableId}/duplicate`,
      { method: 'POST', ...jsonBody({ displayName: 'Copy', includeRecords: 'yes' }) }
    )
    expect(badInclude.status).toBe(400)

    const lanStatus = await core.updateAccessConfig({ lanEnabled: true })
    await waitForRebind()
    const lanKey = lanStatus.accessConfig.lanAccessKey
    spoofedRemote = '203.0.113.77'
    const lanUrl = lanStatus.loopbackApiUrl
    const deniedBacklinks = await jsonRequest<{ error: { code: string } }>(
      `${lanUrl}/api/v1/bases/${baseId}/tables/${target.body.tableId}/records/${targetRecordId}/backlinks`
    )
    expect(deniedBacklinks.status).toBe(401)
    expect(deniedBacklinks.body.error.code).toBe('UNAUTHORIZED_LAN')
    const deniedReorder = await jsonRequest<{ error: { code: string } }>(
      `${lanUrl}/api/v1/bases/${baseId}/tables/${source.body.tableId}/order`,
      { method: 'PATCH', ...jsonBody({ targetOrder: 1 }) }
    )
    expect(deniedReorder.status).toBe(401)
    const deniedDuplicate = await jsonRequest<{ error: { code: string } }>(
      `${lanUrl}/api/v1/bases/${baseId}/tables/${source.body.tableId}/duplicate`,
      { method: 'POST', ...jsonBody({ displayName: 'Denied copy' }) }
    )
    expect(deniedDuplicate.status).toBe(401)
    const authorizedBacklinks = await jsonRequest<unknown[]>(
      `${lanUrl}/api/v1/bases/${baseId}/tables/${target.body.tableId}/records/${targetRecordId}/backlinks`,
      { headers: { 'x-jimo-access-key': lanKey } }
    )
    expect(authorizedBacklinks.status).toBe(200)
    expect(Array.isArray(authorizedBacklinks.body)).toBe(true)
  })
})

describe('HTTP starter template routes', () => {
  it('lists and instantiates templates on loopback and enforces the LAN access key', async () => {
    const directory = createTempDirectory()
    let spoofedRemote: string | undefined
    const core = createCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      resolveRemoteAddress: () => spoofedRemote
    })
    const initial = await core.start()
    const loopbackUrl = initial.loopbackApiUrl

    const listed = await jsonRequest<
      Array<{ id: string; tableCount: number; totalFieldCount: number }>
    >(`${loopbackUrl}/api/v1/templates`)
    expect(listed.status).toBe(200)
    expect(listed.body.map((template) => template.id)).toEqual([
      'crm-pipeline',
      'project-delivery',
      'content-studio',
      'personal-hub'
    ])
    expect(listed.body[0]).toMatchObject({
      id: 'crm-pipeline',
      tableCount: 5,
      totalFieldCount: 43
    })
    const openApi = await jsonRequest<{
      paths: Record<
        string,
        {
          get?: unknown
          post?: {
            requestBody?: {
              content?: { 'application/json'?: { schema?: { additionalProperties?: unknown } } }
            }
          }
        }
      >
    }>(`${loopbackUrl}/api/v1/openapi.json`)
    expect(openApi.status).toBe(200)
    expect(openApi.body.paths['/api/v1/templates']?.get).toBeDefined()
    expect(
      openApi.body.paths['/api/v1/templates/instantiate']?.post?.requestBody?.content?.[
        'application/json'
      ]?.schema?.additionalProperties
    ).toBe(false)

    const instantiated = await jsonRequest<{
      base: CatalogBase
      tables: CatalogTable[]
      primaryTableId: string
      createdRecordCount: number
    }>(`${loopbackUrl}/api/v1/templates/instantiate`, {
      method: 'POST',
      ...jsonBody({
        templateId: 'project-delivery',
        displayName: 'HTTP 项目交付',
        includeSampleRecords: false
      })
    })
    expect(instantiated.status).toBe(200)
    expect(instantiated.body.base.displayName).toBe('HTTP 项目交付')
    expect(instantiated.body.tables).toHaveLength(4)
    expect(instantiated.body.createdRecordCount).toBe(0)
    expect(instantiated.body.primaryTableId).toBe(instantiated.body.tables[0]?.tableId)

    // The flat strict payload defaults includeSampleRecords to true when omitted.
    const withDefaults = await jsonRequest<{
      base: CatalogBase
      createdRecordCount: number
    }>(`${loopbackUrl}/api/v1/templates/instantiate`, {
      method: 'POST',
      ...jsonBody({ templateId: 'personal-hub', displayName: 'HTTP 个人中心' })
    })
    expect(withDefaults.status).toBe(200)
    expect(withDefaults.body.createdRecordCount).toBe(13)

    // Strict schema: wrapped payloads, unknown keys, non-boolean values and prototype keys fail.
    const wrapped = await jsonRequest<{ error: { code: string } }>(
      `${loopbackUrl}/api/v1/templates/instantiate`,
      {
        method: 'POST',
        ...jsonBody({
          input: { templateId: 'personal-hub', displayName: 'Wrapped' }
        })
      }
    )
    expect(wrapped.status).toBe(400)
    expect(wrapped.body.error.code).toBe('INVALID_PAYLOAD')

    const unknownKey = await jsonRequest<{ error: { code: string } }>(
      `${loopbackUrl}/api/v1/templates/instantiate`,
      {
        method: 'POST',
        ...jsonBody({
          templateId: 'crm-pipeline',
          displayName: 'Typo Key',
          includeSampleRecord: false
        })
      }
    )
    expect(unknownKey.status).toBe(400)
    expect(unknownKey.body.error.code).toBe('INVALID_PAYLOAD')

    const nonBoolean = await jsonRequest<{ error: { code: string } }>(
      `${loopbackUrl}/api/v1/templates/instantiate`,
      {
        method: 'POST',
        ...jsonBody({
          templateId: 'crm-pipeline',
          displayName: 'Bad Boolean',
          includeSampleRecords: 'false'
        })
      }
    )
    expect(nonBoolean.status).toBe(400)
    expect(nonBoolean.body.error.code).toBe('INVALID_PAYLOAD')

    const prototypeKey = await jsonRequest<{ error: { code: string } }>(
      `${loopbackUrl}/api/v1/templates/instantiate`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          templateId: 'crm-pipeline',
          displayName: 'Proto Key',
          ['__proto__']: { polluted: true }
        })
      }
    )
    expect(prototypeKey.status).toBe(400)
    expect(prototypeKey.body.error.code).toBe('INVALID_PAYLOAD')

    const notFound = await jsonRequest<{ error: { code: string } }>(
      `${loopbackUrl}/api/v1/templates/instantiate`,
      {
        method: 'POST',
        ...jsonBody({ templateId: 'missing-template', displayName: 'Missing' })
      }
    )
    expect(notFound.status).toBe(404)
    expect(notFound.body.error.code).toBe('NOT_FOUND')

    const invalid = await jsonRequest<{ error: { code: string } }>(
      `${loopbackUrl}/api/v1/templates/instantiate`,
      { method: 'POST', ...jsonBody({ templateId: 'crm-pipeline', displayName: '   ' }) }
    )
    expect(invalid.status).toBe(400)
    expect(invalid.body.error.code).toBe('INVALID_PAYLOAD')

    const lanStatus = await core.updateAccessConfig({ lanEnabled: true })
    await waitForRebind()
    const lanKey = lanStatus.accessConfig.lanAccessKey
    const lanUrl = lanStatus.loopbackApiUrl
    spoofedRemote = '203.0.113.30'

    const deniedList = await jsonRequest<{ error: { code: string } }>(
      `${lanUrl}/api/v1/templates`
    )
    expect(deniedList.status).toBe(401)
    expect(deniedList.body.error.code).toBe('UNAUTHORIZED_LAN')

    const deniedInstantiate = await jsonRequest<{ error: { code: string } }>(
      `${lanUrl}/api/v1/templates/instantiate`,
      {
        method: 'POST',
        ...jsonBody({ templateId: 'content-studio', displayName: 'Denied' })
      }
    )
    expect(deniedInstantiate.status).toBe(401)
    expect(deniedInstantiate.body.error.code).toBe('UNAUTHORIZED_LAN')

    const authorizedList = await jsonRequest<unknown[]>(`${lanUrl}/api/v1/templates`, {
      headers: { 'x-jimo-access-key': lanKey }
    })
    expect(authorizedList.status).toBe(200)
    expect(authorizedList.body).toHaveLength(4)

    const authorizedInstantiate = await jsonRequest<{ base: CatalogBase }>(
      `${lanUrl}/api/v1/templates/instantiate`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-jimo-access-key': lanKey
        },
        body: JSON.stringify({
          templateId: 'content-studio',
          displayName: 'LAN 内容工作室',
          includeSampleRecords: false
        })
      }
    )
    expect(authorizedInstantiate.status).toBe(200)
    expect(authorizedInstantiate.body.base.displayName).toBe('LAN 内容工作室')
  })
})
