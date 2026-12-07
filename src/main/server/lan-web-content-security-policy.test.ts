import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  JIMO_CONTENT_SECURITY_POLICY,
  JIMO_DEV_CONTENT_SECURITY_POLICY,
  JIMO_HTTP_CONTENT_SECURITY_POLICY
} from '@shared/security/content-security-policy'
import { BackendCore } from '../backend/core-runtime'

const temporaryDirectories: string[] = []
const cores: BackendCore[] = []

function createTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-csp-'))
  temporaryDirectories.push(directory)
  return directory
}

function extractMetaPolicy(html: string): string | undefined {
  const match = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html)
  return match?.[1]
}

function rendererHtml(entry: 'index.html' | 'web-index.html'): string {
  return readFileSync(resolve(process.cwd(), 'src/renderer', entry), 'utf8')
}

afterEach(async () => {
  for (const core of cores.splice(0)) {
    await core.stop().catch(() => {})
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('renderer content security policy', () => {
  it('pins the exact policy in both the Electron and LAN web HTML entries', () => {
    for (const entry of ['index.html', 'web-index.html'] as const) {
      const html = rendererHtml(entry)
      expect(extractMetaPolicy(html)).toBe(JIMO_CONTENT_SECURITY_POLICY)
      // The meta tag must precede the module script so the policy applies to it.
      expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<script'))
    }
  })

  it('keeps the policy restrictive and free of eval or remote origins', () => {
    for (const directive of [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "script-src 'self'",
      "frame-src 'none'",
      "form-action 'none'"
    ]) {
      expect(JIMO_CONTENT_SECURITY_POLICY).toContain(directive)
    }
    expect(JIMO_CONTENT_SECURITY_POLICY).not.toContain("'unsafe-eval'")
    expect(JIMO_CONTENT_SECURITY_POLICY).not.toMatch(/(^|;\s*)\*/)
    expect(JIMO_CONTENT_SECURITY_POLICY).not.toMatch(/script-src[^;]*'unsafe-inline'/)
    expect(JIMO_CONTENT_SECURITY_POLICY).toContain("img-src 'self' data: blob:")
    expect(JIMO_CONTENT_SECURITY_POLICY).toContain("connect-src 'self'")
    expect(JIMO_CONTENT_SECURITY_POLICY).not.toContain('ws://')
  })

  it('keeps the loopback WebSocket allowance in the dev-only policy', () => {
    expect(JIMO_DEV_CONTENT_SECURITY_POLICY).toContain(
      "connect-src 'self' ws://127.0.0.1:* ws://localhost:*"
    )
    expect(JIMO_HTTP_CONTENT_SECURITY_POLICY).toBe(
      `${JIMO_CONTENT_SECURITY_POLICY}; frame-ancestors 'none'`
    )
  })
})

describe('LAN web content security policy headers', () => {
  it('serves the policy and anti-framing headers with the LAN web index and API', async () => {
    const directory = createTempDirectory()
    const webRoot = join(directory, 'web')
    mkdirSync(webRoot, { recursive: true })
    writeFileSync(join(webRoot, 'web-index.html'), rendererHtml('web-index.html'))

    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      httpPort: 0,
      webRoot
    })
    cores.push(core)
    // Launch from an unrelated directory: the installation-resolved web root must not depend on cwd.
    const previousCwd = process.cwd()
    process.chdir(directory)
    let status: Awaited<ReturnType<typeof core.start>>
    try {
      status = await core.start()
    } finally {
      process.chdir(previousCwd)
    }

    const indexResponse = await fetch(`${status.loopbackApiUrl}/`)
    expect(indexResponse.status).toBe(200)
    expect(indexResponse.headers.get('content-security-policy')).toBe(
      JIMO_HTTP_CONTENT_SECURITY_POLICY
    )
    expect(indexResponse.headers.get('content-security-policy')).toContain(
      "frame-ancestors 'none'"
    )
    expect(indexResponse.headers.get('x-frame-options')).toBe('DENY')
    expect(indexResponse.headers.get('x-content-type-options')).toBe('nosniff')
    expect(indexResponse.headers.get('referrer-policy')).toBe('no-referrer')
    await indexResponse.arrayBuffer()

    const healthResponse = await fetch(`${status.loopbackApiUrl}/api/v1/health`)
    expect(healthResponse.status).toBe(200)
    expect(healthResponse.headers.get('content-security-policy')).toBe(
      JIMO_HTTP_CONTENT_SECURITY_POLICY
    )
    await healthResponse.arrayBuffer()
  })
})
