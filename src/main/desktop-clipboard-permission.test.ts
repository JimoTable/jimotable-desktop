import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  isClipboardPermissionName,
  isTrustedRendererLocation,
  isTrustedRendererUrl
} from './desktop-clipboard-permission'

const trustedRendererFilePath = resolve('/tmp/jimo-trusted-renderer/out/renderer/index.html')
const trustedRendererUrl = pathToFileURL(trustedRendererFilePath).href
const siblingRendererUrl = pathToFileURL(
  resolve('/tmp/jimo-trusted-renderer/out/renderer/other.html')
).href
const arbitraryFileUrl = pathToFileURL(resolve('/etc/passwd')).href
const devRendererUrl = 'http://127.0.0.1:5173'

describe('desktop clipboard permission guard', () => {
  it('allows only clipboard permissions by name', () => {
    expect(isClipboardPermissionName('clipboard-read')).toBe(true)
    expect(isClipboardPermissionName('clipboard-sanitized-write')).toBe(true)
    expect(isClipboardPermissionName('media')).toBe(false)
    expect(isClipboardPermissionName('notifications')).toBe(false)
  })

  it('trusts only the exact packaged renderer file URL and exact dev origin', () => {
    expect(isTrustedRendererUrl(trustedRendererUrl, trustedRendererFilePath)).toBe(true)
    expect(
      isTrustedRendererUrl(`${trustedRendererUrl}?v=1#section`, trustedRendererFilePath)
    ).toBe(true)
    expect(isTrustedRendererUrl(arbitraryFileUrl, trustedRendererFilePath)).toBe(false)
    expect(isTrustedRendererUrl(siblingRendererUrl, trustedRendererFilePath)).toBe(false)
    expect(isTrustedRendererUrl('file://', trustedRendererFilePath)).toBe(false)
    expect(isTrustedRendererUrl('file:///', trustedRendererFilePath)).toBe(false)
    expect(isTrustedRendererUrl(trustedRendererUrl, '')).toBe(false)

    expect(
      isTrustedRendererUrl('http://127.0.0.1:5173/index.html', trustedRendererFilePath, devRendererUrl)
    ).toBe(true)
    expect(
      isTrustedRendererUrl('https://127.0.0.1:5173/index.html', trustedRendererFilePath, devRendererUrl)
    ).toBe(false)
    expect(
      isTrustedRendererUrl('http://127.0.0.1:5174/index.html', trustedRendererFilePath, devRendererUrl)
    ).toBe(false)
    expect(
      isTrustedRendererUrl('http://localhost:5173/index.html', trustedRendererFilePath, devRendererUrl)
    ).toBe(false)
    expect(
      isTrustedRendererUrl('http://192.168.1.20:18420/', trustedRendererFilePath, devRendererUrl)
    ).toBe(false)
    expect(isTrustedRendererUrl('https://example.com/', trustedRendererFilePath, devRendererUrl)).toBe(
      false
    )
    expect(isTrustedRendererUrl('not a url', trustedRendererFilePath, devRendererUrl)).toBe(false)
    expect(isTrustedRendererUrl('', trustedRendererFilePath, devRendererUrl)).toBe(false)
  })

  it('requires the main frame and document evidence for trusted locations', () => {
    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingUrl: trustedRendererUrl,
        requestingOrigin: 'file://',
        isMainFrame: true
      })
    ).toBe(true)
    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingUrl: arbitraryFileUrl,
        requestingOrigin: 'file://',
        isMainFrame: true
      })
    ).toBe(false)
    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingUrl: siblingRendererUrl,
        isMainFrame: true
      })
    ).toBe(false)
    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingOrigin: 'file://'
      })
    ).toBe(false)
    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingOrigin: 'file://',
        isMainFrame: true
      })
    ).toBe(false)
    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingUrl: trustedRendererUrl,
        isMainFrame: false
      })
    ).toBe(false)
    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingOrigin: 'http://127.0.0.1:5173',
        devRendererUrl,
        isMainFrame: false
      })
    ).toBe(false)

    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingOrigin: 'http://127.0.0.1:5173',
        devRendererUrl,
        isMainFrame: true
      })
    ).toBe(true)
    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingUrl: 'http://127.0.0.1:5173/index.html',
        devRendererUrl,
        isMainFrame: true
      })
    ).toBe(true)
    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingOrigin: 'http://localhost:5173',
        devRendererUrl,
        isMainFrame: true
      })
    ).toBe(false)
    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingOrigin: 'http://192.168.1.20:18420',
        devRendererUrl,
        isMainFrame: true
      })
    ).toBe(false)
    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingUrl: 'https://evil.example/',
        devRendererUrl,
        isMainFrame: true
      })
    ).toBe(false)
    expect(
      isTrustedRendererLocation({
        trustedRendererFilePath,
        requestingUrl: arbitraryFileUrl,
        requestingOrigin: 'http://127.0.0.1:5173',
        devRendererUrl,
        isMainFrame: true
      })
    ).toBe(false)
  })
})
