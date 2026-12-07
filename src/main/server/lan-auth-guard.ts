import { createHash, timingSafeEqual } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import { JimoError } from '@shared/errors/jimo-error'
import type { LocalAccessConfig } from '@shared/runtime-config/access-config-types'
import { listLanIpv4Addresses } from '../backend/lan-network-addresses'

type HeaderMap = Record<string, string | string[] | undefined>

export function normalizeRemoteAddress(address: string | undefined): string {
  if (!address) {
    return ''
  }
  return address.replace(/^::ffff:/i, '').split('%')[0] ?? ''
}

export function isLoopbackAddress(address: string | undefined): boolean {
  const normalized = normalizeRemoteAddress(address)
  return normalized === '::1' || normalized === '127.0.0.1' || normalized.startsWith('127.')
}

export function resolveRemoteAddress(
  request: FastifyRequest,
  override?: (request: FastifyRequest) => string | undefined
): string {
  return normalizeRemoteAddress(override?.(request) ?? request.socket.remoteAddress ?? '')
}

export function isLoopbackRequest(
  request: FastifyRequest,
  override?: (request: FastifyRequest) => string | undefined
): boolean {
  return isLoopbackAddress(resolveRemoteAddress(request, override))
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

const DEV_ORIGIN_PORTS = new Set([1420, 3000, 4173, 5173, 5174, 8080])

function originPort(url: URL): number {
  if (url.port.length > 0) {
    return Number(url.port)
  }
  return url.protocol === 'https:' ? 443 : 80
}

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
}

/**
 * Browsers are trusted only when they run from the daemon itself, a local dev server, or a LAN
 * address on the current port. Native clients (no Origin header) are unaffected by this check.
 */
export function isTrustedBrowserOrigin(
  origin: string | undefined,
  config: LocalAccessConfig,
  currentPort?: number
): boolean {
  if (!origin) {
    return true
  }
  const value = origin.trim()
  if (value.length === 0 || value === 'null') {
    return false
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return false
  }
  const port = originPort(url)
  const allowedPorts = new Set<number>()
  if (currentPort !== undefined && currentPort > 0) {
    allowedPorts.add(currentPort)
  }
  if (config.httpPort > 0) {
    allowedPorts.add(config.httpPort)
  }
  const hostname = url.hostname.toLowerCase()
  if (isLoopbackHostname(hostname)) {
    if (allowedPorts.has(port) || DEV_ORIGIN_PORTS.has(port)) {
      return true
    }
    const rendererUrl = process.env.ELECTRON_RENDERER_URL
    if (rendererUrl) {
      try {
        return new URL(rendererUrl).origin === url.origin
      } catch {
        return false
      }
    }
    return false
  }
  return (
    config.lanEnabled &&
    allowedPorts.has(port) &&
    listLanIpv4Addresses().includes(hostname)
  )
}

export function assertTrustedBrowserOrigin(
  origin: string | undefined,
  config: LocalAccessConfig,
  currentPort?: number
): void {
  if (isTrustedBrowserOrigin(origin, config, currentPort)) {
    return
  }
  throw new JimoError(
    'UNAUTHORIZED_LAN',
    'Untrusted browser origin',
    { reason: 'untrusted_origin' }
  )
}

export function extractPresentedLanKey(headers: HeaderMap): string | undefined {
  const direct = headerValue(headers['x-jimo-access-key'])
  if (direct && direct.length > 0) {
    return direct
  }
  const authorization = headerValue(headers.authorization)
  if (!authorization) {
    return undefined
  }
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim())
  return match?.[1]?.trim() || undefined
}

/** Hashes both values first so timingSafeEqual never exposes the configured key length. */
export function secureLanKeyEquals(expected: string, presented: string): boolean {
  if (expected.length === 0 || presented.length === 0) {
    return false
  }
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest()
  const presentedDigest = createHash('sha256').update(presented, 'utf8').digest()
  return timingSafeEqual(expectedDigest, presentedDigest)
}

export class LanAuthGuard {
  assertAuthorized(
    remoteAddress: string,
    headers: HeaderMap,
    config: LocalAccessConfig
  ): void {
    if (isLoopbackAddress(remoteAddress)) {
      return
    }
    if (!config.lanEnabled) {
      throw new JimoError('UNAUTHORIZED_LAN', 'LAN access is disabled')
    }
    if (!config.lanAccessKeyEnabled) {
      return
    }
    const presented = extractPresentedLanKey(headers)
    if (!presented || !secureLanKeyEquals(config.lanAccessKey, presented)) {
      throw new JimoError('UNAUTHORIZED_LAN', 'A valid LAN access key is required')
    }
  }

  assertLoopback(remoteAddress: string): void {
    if (isLoopbackAddress(remoteAddress)) {
      return
    }
    throw new JimoError(
      'UNAUTHORIZED_LAN',
      'This operation is only available from the loopback interface',
      { reason: 'loopback_required' }
    )
  }
}
