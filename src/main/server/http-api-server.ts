import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import cors from '@fastify/cors'
import fastifyStatic from '@fastify/static'
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest
} from 'fastify'
import { JimoError } from '@shared/errors/jimo-error'
import { JIMO_HTTP_CONTENT_SECURITY_POLICY } from '@shared/security/content-security-policy'
import type { LocalAccessConfig, RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import type {
  JimoBackendApi
} from '@shared/rpc/backend-rpc-contract'
import type {
  WorkspaceChangeEvent,
  WorkspaceChangeOrigin
} from '@shared/rpc/workspace-change-event'
import type { UpdateLocalAccessConfigInput } from '@shared/runtime-config/access-config-types'
import {
  assertTrustedBrowserOrigin,
  isLoopbackAddress,
  isTrustedBrowserOrigin,
  LanAuthGuard,
  resolveRemoteAddress
} from './lan-auth-guard'
import {
  registerMcpHttpRoute,
  type McpHttpRouteHandle
} from './mcp-http-route'
import { registerV1ApiRoutes } from './v1-api-routes'
import {
  registerWorkspaceEventsRoute,
  type WorkspaceEventsRouteHandle
} from './workspace-events-route'
import { resolveBundledWebRootFallback } from '../backend/backend-web-root'

export interface HttpApiRuntimeControl {
  prepareAccessConfigForHttp: (
    input: UpdateLocalAccessConfigInput
  ) => Promise<RuntimeStatusSnapshot>
  rebindHttpServer: () => Promise<void>
}

export interface HttpApiServerOptions {
  api: JimoBackendApi
  version: string
  getAccessConfig: () => LocalAccessConfig
  runtimeControl: HttpApiRuntimeControl
  webRoot?: string
  resolveRemoteAddress?: (request: FastifyRequest) => string | undefined
  /** Omitted by fake-API unit tests that do not exercise live sync. */
  subscribeWorkspaceChanges?: (
    listener: (event: WorkspaceChangeEvent) => void
  ) => () => void
  runWithOrigin?: <T>(origin: WorkspaceChangeOrigin, fn: () => T) => T
}

function errorResponse(error: JimoError): { error: ReturnType<JimoError['toPayload']> } {
  return { error: error.toPayload() }
}

const LAN_WEB_SHELL_EXACT_PATHS = new Set(['/', '/web-index.html'])
const LAN_WEB_SHELL_ASSET_PREFIX = '/assets/'

/** Strips query string and fragment so the auth decision never depends on the request suffix. */
function resolveRequestPathname(rawUrl: string | undefined): string {
  if (!rawUrl) {
    return ''
  }
  const withoutFragment = rawUrl.split('#', 1)[0] ?? ''
  const queryIndex = withoutFragment.indexOf('?')
  return queryIndex >= 0 ? withoutFragment.slice(0, queryIndex) : withoutFragment
}

/**
 * The LAN Web shell must load before the renderer can ask for an access key, so its static entry
 * points stay key-free while LAN mode is on. Anything that decodes to a traversal is never shell.
 */
function isLanWebShellPath(rawUrl: string | undefined): boolean {
  const pathname = resolveRequestPathname(rawUrl)
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return false
  }
  // Control characters and backslashes can hide traversal from URL routers, so refuse them.
  if (!decoded.startsWith('/') || decoded.includes('\\')) {
    return false
  }
  for (const character of decoded) {
    if (character.charCodeAt(0) < 0x20) {
      return false
    }
  }
  if (decoded.split('/').some((segment) => segment === '.' || segment === '..')) {
    return false
  }
  return (
    LAN_WEB_SHELL_EXACT_PATHS.has(decoded) ||
    (decoded.startsWith(LAN_WEB_SHELL_ASSET_PREFIX) &&
      decoded.length > LAN_WEB_SHELL_ASSET_PREFIX.length)
  )
}

function isStaticLanWebShellRequest(request: FastifyRequest): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return false
  }
  return isLanWebShellPath(request.raw.url ?? request.url)
}

/** Owns the Fastify app, its LAN guard, optional static frontend and hot rebind lifecycle. */
export class HttpApiServer {
  private app: FastifyInstance | undefined
  private mcpRoute: McpHttpRouteHandle | undefined
  private eventsRoute: WorkspaceEventsRouteHandle | undefined

  constructor(private readonly options: HttpApiServerOptions) {}

  get isListening(): boolean {
    return this.app?.server.listening === true
  }

  get port(): number | undefined {
    const address = this.app?.server.address()
    return typeof address === 'object' && address !== null ? address.port : undefined
  }

  async start(portOverride?: number): Promise<number> {
    if (this.app) {
      return this.port ?? this.options.getAccessConfig().httpPort
    }
    const app = await this.buildApp()
    const config = this.options.getAccessConfig()
    const host = config.lanEnabled ? '0.0.0.0' : '127.0.0.1'
    this.app = app
    try {
      await app.listen({ host, port: portOverride ?? config.httpPort })
    } catch (error) {
      if (this.app === app) {
        this.app = undefined
        this.mcpRoute = undefined
        this.eventsRoute = undefined
      }
      await app.close().catch(() => {})
      throw error
    }
    return this.port ?? config.httpPort
  }

  async stop(): Promise<void> {
    const app = this.app
    const mcpRoute = this.mcpRoute
    const eventsRoute = this.eventsRoute
    this.app = undefined
    this.mcpRoute = undefined
    this.eventsRoute = undefined
    if (mcpRoute) {
      await mcpRoute.closeActiveConnections()
    }
    if (eventsRoute) {
      await eventsRoute.closeActiveConnections()
    }
    if (app) {
      await app.close()
    }
  }

  async restart(portOverride?: number): Promise<number> {
    await this.stop()
    return this.start(portOverride)
  }

  private async buildApp(): Promise<FastifyInstance> {
    const app = Fastify({
      logger: false,
      bodyLimit: 64 * 1024 * 1024,
      forceCloseConnections: true
    })
    await app.register(cors, {
      origin: (origin, callback) => {
        const config = this.options.getAccessConfig()
        callback(null, isTrustedBrowserOrigin(origin, config, this.port ?? config.httpPort))
      }
    })

    app.setErrorHandler((error, _request, reply) => {
      if (error instanceof JimoError) {
        const status = error.details?.reason === 'untrusted_origin' ? 403 : error.httpStatus
        reply.code(status).send(errorResponse(error))
        return
      }
      const statusCode =
        typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500
      const httpStatus = statusCode >= 400 && statusCode <= 599 ? statusCode : 500
      reply.code(httpStatus).send({
        error: {
          code: httpStatus < 500 ? 'INVALID_PAYLOAD' : 'INTERNAL_ERROR',
          message: error instanceof Error ? error.message : String(error)
        }
      })
    })
    app.setNotFoundHandler((_request, reply) => {
      reply.code(404).send({
        error: { code: 'NOT_FOUND', message: 'Route not found' }
      })
    })

    // The LAN web build carries the same policy as a meta tag; sending it here also covers
    // server-rendered index responses and blocks framing of the local API.
    app.addHook('onSend', async (_request, reply) => {
      reply.header('content-security-policy', JIMO_HTTP_CONTENT_SECURITY_POLICY)
      reply.header('x-frame-options', 'DENY')
      reply.header('x-content-type-options', 'nosniff')
      reply.header('referrer-policy', 'no-referrer')
    })

    const guard = new LanAuthGuard()
    app.addHook('onRequest', async (request) => {
      const config = this.options.getAccessConfig()
      assertTrustedBrowserOrigin(
        request.headers.origin,
        config,
        this.port ?? config.httpPort
      )
      if (
        request.method === 'OPTIONS' ||
        resolveRequestPathname(request.raw.url ?? request.url) === '/api/v1/health'
      ) {
        return
      }
      const remoteAddress = resolveRemoteAddress(request, this.options.resolveRemoteAddress)
      // LAN browsers cannot attach the key header to the initial navigation, so the shell loads
      // without it; lanEnabled still gates the exemption so a LAN-disabled server stays closed.
      if (
        isStaticLanWebShellRequest(request) &&
        (config.lanEnabled || isLoopbackAddress(remoteAddress))
      ) {
        return
      }
      guard.assertAuthorized(remoteAddress, request.headers, config)
    })

    app.get('/api/v1/health', async () => {
      const config = this.options.getAccessConfig()
      return { ok: true, lanProtected: config.lanEnabled && config.lanAccessKeyEnabled }
    })

    registerV1ApiRoutes(app, this.options.api, {
      version: this.options.version,
      getAccessConfig: this.options.getAccessConfig,
      resolveRemoteAddress: this.options.resolveRemoteAddress,
      prepareAccessConfigForHttp: this.options.runtimeControl.prepareAccessConfigForHttp,
      rebindHttpServer: this.options.runtimeControl.rebindHttpServer,
      runWithOrigin: this.options.runWithOrigin
    })

    if (this.options.subscribeWorkspaceChanges) {
      this.eventsRoute = registerWorkspaceEventsRoute(app, {
        subscribeWorkspaceChanges: this.options.subscribeWorkspaceChanges
      })
    }

    if (this.options.getAccessConfig().mcpHttpEnabled) {
      this.mcpRoute = registerMcpHttpRoute(app, this.options.api, {
        resolveRemoteAddress: this.options.resolveRemoteAddress,
        runWithOrigin: this.options.runWithOrigin
      })
    }

    const webRoot = this.options.webRoot ?? resolveBundledWebRootFallback()
    const webIndex = join(webRoot, 'web-index.html')
    if (existsSync(webIndex)) {
      const assetsRoot = join(webRoot, 'assets')
      if (existsSync(assetsRoot)) {
        await app.register(fastifyStatic, {
          root: assetsRoot,
          prefix: '/assets/',
          decorateReply: false
        })
      }
      const renderIndex = (_request: FastifyRequest, reply: FastifyReply): unknown =>
        reply.type('text/html; charset=utf-8').send(readFileSync(webIndex, 'utf8'))
      app.get('/', renderIndex)
      app.get('/web-index.html', renderIndex)
    }

    return app
  }
}
