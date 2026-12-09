import type { FastifyInstance } from 'fastify'
import type { ServerResponse } from 'node:http'
import type { WorkspaceChangeEvent } from '@shared/rpc/workspace-change-event'
import { JIMO_HTTP_CONTENT_SECURITY_POLICY } from '@shared/security/content-security-policy'

const PING_INTERVAL_MS = 25_000
const MAX_SSE_CONNECTIONS = 32
const MAX_SSE_BUFFERED_BYTES = 256 * 1024
const SSE_BACKPRESSURE_DEADLINE_MS = 15_000

export interface WorkspaceEventsRouteOptions {
  subscribeWorkspaceChanges: (
    listener: (event: WorkspaceChangeEvent) => void
  ) => () => void
  /** Test seams; production uses the bounded defaults above. */
  maxConnections?: number
  maxBufferedBytes?: number
  backpressureDeadlineMs?: number
  pingIntervalMs?: number
}

export interface WorkspaceEventsRouteHandle {
  closeActiveConnections: () => Promise<void>
}

interface ActiveEventStream {
  response: ServerResponse
  unsubscribe: () => void
  pingTimer: NodeJS.Timeout | undefined
  backpressureTimer: NodeJS.Timeout | undefined
  backpressured: boolean
  pendingEvent: WorkspaceChangeEvent | null
  closed: boolean
  onDrain: () => void
}

/** Fastify's onSend hooks do not run after hijack, so every stream header is set here. */
const STREAM_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': JIMO_HTTP_CONTENT_SECURITY_POLICY,
  'referrer-policy': 'no-referrer'
}

function eventFrame(event: WorkspaceChangeEvent): string {
  return `id: ${event.seq}\nevent: workspace-changed\ndata: ${JSON.stringify(event)}\n\n`
}

/**
 * A stalled client must not accumulate unbounded frames. Merge queued invalidations into one
 * broad "external" event so the renderer still performs a full reconciliation after draining.
 */
function coalescePendingEvent(
  previous: WorkspaceChangeEvent | null,
  next: WorkspaceChangeEvent
): WorkspaceChangeEvent {
  if (!previous) {
    return next
  }
  if (
    previous.scope === next.scope &&
    previous.baseId === next.baseId &&
    previous.tableId === next.tableId
  ) {
    return next
  }
  return {
    seq: 0,
    timestamp: next.timestamp,
    scope: 'external',
    origin: next.origin
  }
}

/**
 * Registers the LAN/loopback SSE endpoint. Authentication and Origin checks are inherited from
 * the global `onRequest` hook, so no query-string token or route-local bypass can exist.
 */
export function registerWorkspaceEventsRoute(
  app: FastifyInstance,
  options: WorkspaceEventsRouteOptions
): WorkspaceEventsRouteHandle {
  const activeStreams = new Set<ActiveEventStream>()
  const maxConnections = Math.max(1, options.maxConnections ?? MAX_SSE_CONNECTIONS)
  const maxBufferedBytes = Math.max(1, options.maxBufferedBytes ?? MAX_SSE_BUFFERED_BYTES)
  const backpressureDeadlineMs = Math.max(
    1,
    options.backpressureDeadlineMs ?? SSE_BACKPRESSURE_DEADLINE_MS
  )
  const pingIntervalMs = Math.max(1, options.pingIntervalMs ?? PING_INTERVAL_MS)

  const clearBackpressureTimer = (stream: ActiveEventStream): void => {
    if (stream.backpressureTimer !== undefined) {
      clearTimeout(stream.backpressureTimer)
      stream.backpressureTimer = undefined
    }
  }

  const closeStream = (stream: ActiveEventStream): void => {
    if (stream.closed) {
      return
    }
    stream.closed = true
    activeStreams.delete(stream)
    if (stream.pingTimer !== undefined) {
      clearInterval(stream.pingTimer)
      stream.pingTimer = undefined
    }
    clearBackpressureTimer(stream)
    stream.pendingEvent = null
    stream.unsubscribe()
    const raw = stream.response
    raw.off('drain', stream.onDrain)
    try {
      raw.end()
    } catch {
      // The socket may already be gone.
    }
    try {
      raw.destroy()
    } catch {
      // The socket may already be gone.
    }
  }

  const closeActiveConnections = async (): Promise<void> => {
    for (const stream of Array.from(activeStreams)) {
      closeStream(stream)
    }
    activeStreams.clear()
  }

  const writeChunk = (stream: ActiveEventStream, chunk: string): void => {
    if (stream.closed || stream.response.writableEnded) {
      return
    }
    if (stream.response.writableLength > maxBufferedBytes) {
      closeStream(stream)
      return
    }
    try {
      const accepted = stream.response.write(chunk)
      if (!accepted && !stream.backpressured) {
        stream.backpressured = true
        stream.backpressureTimer = setTimeout(() => {
          stream.backpressureTimer = undefined
          if (!stream.closed && (stream.backpressured || stream.response.writableLength > maxBufferedBytes)) {
            closeStream(stream)
          }
        }, backpressureDeadlineMs)
        stream.backpressureTimer.unref()
      }
    } catch {
      closeStream(stream)
    }
  }

  const flushPendingEvent = (stream: ActiveEventStream): void => {
    const pending = stream.pendingEvent
    stream.pendingEvent = null
    if (pending) {
      writeChunk(stream, eventFrame(pending))
    }
  }

  const enqueueEvent = (stream: ActiveEventStream, event: WorkspaceChangeEvent): void => {
    if (stream.closed || stream.response.writableEnded) {
      return
    }
    if (stream.backpressured) {
      stream.pendingEvent = coalescePendingEvent(stream.pendingEvent, event)
      return
    }
    writeChunk(stream, eventFrame(event))
  }

  app.get('/api/v1/events', async (_request, reply) => {
    if (activeStreams.size >= maxConnections) {
      reply.code(503).send({
        error: {
          code: 'STORAGE_ERROR',
          message: 'Too many active event stream connections'
        }
      })
      return
    }
    reply.hijack()
    const raw = reply.raw
    const stream: ActiveEventStream = {
      response: raw,
      unsubscribe: () => {},
      pingTimer: undefined,
      backpressureTimer: undefined,
      backpressured: false,
      pendingEvent: null,
      closed: false,
      onDrain: () => {
        stream.backpressured = false
        clearBackpressureTimer(stream)
        flushPendingEvent(stream)
      }
    }

    try {
      raw.writeHead(200, { ...STREAM_HEADERS })
      raw.flushHeaders()
    } catch {
      raw.destroy()
      return
    }

    activeStreams.add(stream)
    raw.once('close', () => closeStream(stream))
    raw.once('error', () => closeStream(stream))
    raw.on('drain', stream.onDrain)
    writeChunk(stream, ': connected\n\n')

    stream.pingTimer = setInterval(() => {
      // Pings are redundant while a client is stalled; the backpressure deadline owns that state.
      if (stream.closed || stream.response.writableEnded || stream.backpressured) {
        return
      }
      writeChunk(stream, ': ping\n\n')
    }, pingIntervalMs)
    stream.pingTimer.unref()

    stream.unsubscribe = options.subscribeWorkspaceChanges((event) => {
      enqueueEvent(stream, event)
    })
  })

  return { closeActiveConnections }
}
