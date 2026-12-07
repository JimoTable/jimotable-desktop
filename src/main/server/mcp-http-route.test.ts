import { mkdtempSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { IncomingHttpHeaders } from 'node:http'
import { BackendCore } from '../backend/core-runtime'

const temporaryDirectories: string[] = []
const cores: BackendCore[] = []

function createTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-mcp-wire-'))
  temporaryDirectories.push(directory)
  return directory
}

interface WireResponse {
  status: number
  headers: IncomingHttpHeaders
  body: string
}

function postMcp(baseUrl: string, payload: unknown): Promise<WireResponse> {
  return new Promise((resolveResponse, rejectResponse) => {
    const request = httpRequest(
      new URL('/mcp', baseUrl),
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream'
        }
      },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => {
          body += chunk
        })
        response.on('end', () => {
          resolveResponse({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body
          })
        })
      }
    )
    request.on('error', rejectResponse)
    request.end(JSON.stringify(payload))
  })
}

function initializePayload(): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'wire-probe', version: '1.0.0' }
    }
  }
}

function expectCloseAndSecurityHeaders(response: WireResponse): void {
  expect(response.status).toBe(200)
  expect(response.headers.connection).toBe('close')
  expect(response.headers['x-content-type-options']).toBe('nosniff')
  expect(response.headers['x-frame-options']).toBe('DENY')
  expect(response.body).toContain('serverInfo')
}

afterEach(async () => {
  for (const core of cores.splice(0)) {
    await core.stop().catch(() => {})
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('MCP HTTP wire headers', () => {
  it('forces connection close and security headers on SDK-written responses, including after rebind', async () => {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      httpPort: 0
    })
    cores.push(core)
    const first = await core.start()

    expectCloseAndSecurityHeaders(
      await postMcp(first.loopbackApiUrl, initializePayload())
    )

    // Same-port hot rebind must not leak keep-alive sockets or drop the forced headers.
    const rebounded = await core.updateAccessConfig({ lanEnabled: true })
    expect(rebounded.httpPort).toBe(first.httpPort)
    expectCloseAndSecurityHeaders(
      await postMcp(rebounded.loopbackApiUrl, initializePayload())
    )
  })
})
