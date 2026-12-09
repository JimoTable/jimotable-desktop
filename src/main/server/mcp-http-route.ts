import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { OutgoingHttpHeaders, ServerResponse } from 'node:http'
import type { JimoBackendApi } from '@shared/rpc/backend-rpc-contract'
import { createJimoMcpServer } from '../mcp/jimo-mcp-server'
import { isLoopbackAddress, resolveRemoteAddress } from './lan-auth-guard'

interface ActiveMcpConnection {
  server: McpServer
  transport: StreamableHTTPServerTransport
  rawResponse: ServerResponse
}

export interface McpHttpRouteHandle {
  closeActiveConnections: () => Promise<void>
}

export interface McpHttpRouteOptions {
  resolveRemoteAddress?: (request: FastifyRequest) => string | undefined
  runWithOrigin?: <T>(origin: 'mcp', fn: () => T) => T
}

// The SDK writes SSE headers after Fastify hands over the socket, so these must be enforced at
// the raw write boundary: a plain setHeader before handleRequest is overwritten by the SDK.
const FORCED_WIRE_HEADERS: ReadonlyArray<readonly [string, string]> = [
  // Stateless requests must not reuse keep-alive sockets: a hot rebind reuses the same port, so a
  // pooled socket against the old listener fails the next request (UND_ERR_SOCKET).
  ['connection', 'close'],
  ['x-content-type-options', 'nosniff'],
  ['x-frame-options', 'DENY']
]

/** Keeps forced headers on every write path the SDK uses, including res.writeHead(status, headers). */
function enforceRawResponseHeaders(rawResponse: ServerResponse): void {
  const forced = new Map(FORCED_WIRE_HEADERS)
  const originalSetHeader = rawResponse.setHeader.bind(rawResponse)
  const originalRemoveHeader = rawResponse.removeHeader.bind(rawResponse)
  const originalWriteHead = rawResponse.writeHead.bind(rawResponse)

  rawResponse.setHeader = ((name: string, value: number | string | readonly string[]) => {
    const override = forced.get(String(name).toLowerCase())
    return originalSetHeader(name, override ?? value)
  }) as ServerResponse['setHeader']

  rawResponse.removeHeader = ((name: string) => {
    if (forced.has(String(name).toLowerCase())) {
      return
    }
    originalRemoveHeader(name)
  }) as ServerResponse['removeHeader']

  rawResponse.writeHead = ((
    statusCode: number,
    reasonOrHeaders?: string | OutgoingHttpHeaders,
    maybeHeaders?: OutgoingHttpHeaders
  ) => {
    const hasReason = typeof reasonOrHeaders === 'string'
    const provided = hasReason ? maybeHeaders : reasonOrHeaders
    const headers: OutgoingHttpHeaders = {}
    if (provided && !Array.isArray(provided)) {
      for (const [name, value] of Object.entries(provided)) {
        if (!forced.has(name.toLowerCase())) {
          headers[name] = value
        }
      }
    }
    for (const [name, value] of forced) {
      headers[name] = value
    }
    return hasReason
      ? originalWriteHead(statusCode, reasonOrHeaders as string, headers)
      : originalWriteHead(statusCode, headers)
  }) as ServerResponse['writeHead']

  for (const [name, value] of forced) {
    originalSetHeader(name, value)
  }
}

/**
 * Mounts a stateless Streamable HTTP MCP endpoint and tracks its live transports/SSE streams so
 * shutdown and hot rebind never wait on an idle MCP client.
 */
export function registerMcpHttpRoute(
  app: FastifyInstance,
  api: JimoBackendApi,
  options: McpHttpRouteOptions = {}
): McpHttpRouteHandle {
  const activeConnections = new Set<ActiveMcpConnection>()

  const closeConnection = async (connection: ActiveMcpConnection): Promise<void> => {
    try {
      connection.rawResponse.end()
      connection.rawResponse.destroy()
    } catch {
      // The response may already be gone.
    }
    await connection.transport.close().catch(() => {})
    await connection.server.close().catch(() => {})
  }

  const closeActiveConnections = async (): Promise<void> => {
    const connections = [...activeConnections]
    activeConnections.clear()
    await Promise.all(connections.map(closeConnection))
  }

  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    handler: async (request, reply) => {
      const allowLocalFilePaths = isLoopbackAddress(
        resolveRemoteAddress(request, options.resolveRemoteAddress)
      )
      const server = createJimoMcpServer(api, { allowLocalFilePaths })
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
      await server.connect(transport)
      const connection: ActiveMcpConnection = {
        server,
        transport,
        rawResponse: reply.raw
      }
      activeConnections.add(connection)
      reply.hijack()
      enforceRawResponseHeaders(reply.raw)
      const cleanup = (): void => {
        if (!activeConnections.delete(connection)) {
          return
        }
        void transport.close().catch(() => {})
        void server.close().catch(() => {})
      }
      reply.raw.once('close', cleanup)
      reply.raw.once('error', cleanup)
      try {
        const handleRequest = (): Promise<void> =>
          transport.handleRequest(request.raw, reply.raw, request.body)
        if (options.runWithOrigin) {
          await options.runWithOrigin('mcp', handleRequest)
        } else {
          await handleRequest()
        }
      } catch {
        cleanup()
        if (!reply.raw.headersSent) {
          reply.raw.statusCode = 500
          reply.raw.setHeader('content-type', 'application/json')
          reply.raw.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }))
        } else {
          reply.raw.destroy()
        }
      }
    }
  })

  return { closeActiveConnections }
}
