import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const TRUSTED_CLIPBOARD_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write'])

function normalizeFilesystemPath(value: string): string {
  const resolved = resolve(value)
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved
}

function parseHttpOrigin(value: string | undefined): string | null {
  if (!value) {
    return null
  }
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    return parsed.origin
  } catch {
    return null
  }
}

function resolveTrustedFileUrlPath(candidate: string): string | null {
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'file:') {
      return null
    }
    return normalizeFilesystemPath(fileURLToPath(parsed))
  } catch {
    return null
  }
}

export function isClipboardPermissionName(permission: string): boolean {
  return TRUSTED_CLIPBOARD_PERMISSIONS.has(permission)
}

export function isTrustedRendererUrl(
  candidate: string | undefined,
  trustedRendererFilePath: string,
  devRendererUrl?: string
): boolean {
  if (!candidate) {
    return false
  }
  const candidateFileUrlPath = resolveTrustedFileUrlPath(candidate)
  if (candidateFileUrlPath !== null) {
    if (!trustedRendererFilePath) {
      return false
    }
    return candidateFileUrlPath === normalizeFilesystemPath(trustedRendererFilePath)
  }
  const candidateOrigin = parseHttpOrigin(candidate)
  const devOrigin = parseHttpOrigin(devRendererUrl)
  return candidateOrigin !== null && devOrigin !== null && candidateOrigin === devOrigin
}

export function isTrustedRendererLocation(input: {
  trustedRendererFilePath: string
  requestingUrl?: string
  requestingOrigin?: string
  devRendererUrl?: string
  isMainFrame?: boolean
}): boolean {
  if (input.isMainFrame !== true) {
    return false
  }
  if (input.requestingUrl) {
    return isTrustedRendererUrl(
      input.requestingUrl,
      input.trustedRendererFilePath,
      input.devRendererUrl
    )
  }
  // A bare file:// origin has no document-path evidence and is never sufficient.
  const requestingOrigin = input.requestingOrigin
  if (!requestingOrigin || requestingOrigin === 'file://' || requestingOrigin === 'file:') {
    return false
  }
  const requestingHttpOrigin = parseHttpOrigin(requestingOrigin)
  const devOrigin = parseHttpOrigin(input.devRendererUrl)
  return requestingHttpOrigin !== null && devOrigin !== null && requestingHttpOrigin === devOrigin
}
