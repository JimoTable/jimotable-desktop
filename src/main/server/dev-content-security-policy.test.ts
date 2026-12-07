import { describe, expect, it } from 'vitest'
import { injectDevContentSecurityPolicy } from '../../../vite-dev-content-security-policy'
import {
  JIMO_CONTENT_SECURITY_POLICY,
  JIMO_DEV_CONTENT_SECURITY_POLICY,
  JIMO_HTTP_CONTENT_SECURITY_POLICY
} from '@shared/security/content-security-policy'

describe('content security policy dev injection', () => {
  it('swaps only the connect-src directive for HMR during dev serving', () => {
    const plugin = injectDevContentSecurityPolicy()
    const transform = plugin.transformIndexHtml as (html: string) => string
    const html = `<meta http-equiv="Content-Security-Policy" content="${JIMO_CONTENT_SECURITY_POLICY}" />`

    const devHtml = transform(html)
    expect(devHtml).toContain(JIMO_DEV_CONTENT_SECURITY_POLICY)
    expect(devHtml).toContain("connect-src 'self' ws://127.0.0.1:* ws://localhost:*")
    expect(devHtml).not.toContain(JIMO_CONTENT_SECURITY_POLICY)
  })

  it('keeps the shipped policy same-origin with anti-framing only in the HTTP header', () => {
    expect(JIMO_CONTENT_SECURITY_POLICY).toContain("connect-src 'self'")
    expect(JIMO_CONTENT_SECURITY_POLICY).not.toContain('ws://')
    expect(JIMO_CONTENT_SECURITY_POLICY).not.toContain('frame-ancestors')
    expect(JIMO_HTTP_CONTENT_SECURITY_POLICY).toBe(
      `${JIMO_CONTENT_SECURITY_POLICY}; frame-ancestors 'none'`
    )
  })
})
