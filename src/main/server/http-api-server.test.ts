import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, describe, expect, it } from 'vitest'
import type { CatalogBase, CatalogTable } from '@shared/catalog/catalog-types'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import { BackendCore } from '../backend/core-runtime'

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
  const response = await fetch(url, init)
  const text = await response.text()
  let body: T
  try {
    body = JSON.parse(text) as T
  } catch {
    body = {} as T
  }
  return { status: response.status, body, text }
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

    if (hasBuiltWeb) {
      const rootPage = await fetch(`${baseUrl}/`)
      expect(rootPage.status).toBe(200)
      expect(rootPage.headers.get('content-type')).toContain('text/html')
      const html = await rootPage.text()
      const assetMatch = /src="\.\/(assets\/[^"]+)"/.exec(html)
      if (assetMatch?.[1]) {
        const asset = await fetch(`${baseUrl}/${assetMatch[1]}`)
        expect(asset.status).toBe(200)
        await asset.arrayBuffer()
      }
    }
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

    const download = await fetch(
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

    const rootPage = await fetch(`${baseUrl}/`)
    expect(rootPage.status).toBe(200)
    expect(rootPage.headers.get('content-type')).toContain('text/html')
    expect(rootPage.headers.get('content-security-policy')).toBeTruthy()
    expect(rootPage.headers.get('x-frame-options')).toBe('DENY')
    expect(rootPage.headers.get('x-content-type-options')).toBe('nosniff')
    expect(rootPage.headers.get('referrer-policy')).toBe('no-referrer')
    expect(await rootPage.text()).not.toContain(lanKey)

    const indexPage = await fetch(`${baseUrl}/web-index.html?from=lan`)
    expect(indexPage.status).toBe(200)
    await indexPage.text()

    const asset = await fetch(`${baseUrl}/assets/lan-shell-test-asset.js`)
    expect(asset.status).toBe(200)
    expect(asset.headers.get('content-security-policy')).toBeTruthy()
    expect(asset.headers.get('x-content-type-options')).toBe('nosniff')
    await asset.text()

    const headPage = await fetch(`${baseUrl}/`, { method: 'HEAD' })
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

    const statusResponse = await fetch(`${baseUrl}/api/v1/runtime/status`, {
      headers: { origin: attacker }
    })
    expect(statusResponse.status).toBe(403)
    expect(statusResponse.headers.get('access-control-allow-origin')).not.toBe(attacker)
    await statusResponse.arrayBuffer()

    const injectResponse = await fetch(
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

    const trustedResponse = await fetch(`${baseUrl}/api/v1/runtime/status`, {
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
      expect((await fetch(`${oldUrl}/api/v1/health`)).status).toBe(200)

      const patchResponse = await fetch(`${oldUrl}/api/v1/runtime/access-config`, {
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
      expect((await fetch(`${oldUrl}/api/v1/health`)).status).toBe(200)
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
      new StreamableHTTPClientTransport(new URL(`${started.loopbackApiUrl}/mcp`))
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
