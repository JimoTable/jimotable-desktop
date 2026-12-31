import { describe, expect, it, vi } from 'vitest'
import type { AttachmentItemMetadata } from '@shared/catalog/catalog-types'
import { bytesToBase64 } from '../transfer/base64-bytes'
import {
  GalleryCoverLoader,
  type GalleryCoverReadResult
} from './gallery-cover-loader'
import { MAX_GALLERY_COVER_BYTES } from './gallery-view-model'

const now = '2026-01-01T00:00:00.000Z'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function readResult(
  attachmentId: string,
  options: {
    mimeType?: string
    sizeBytes?: number
    bytes?: Uint8Array
    bytesBase64?: string
  } = {}
): GalleryCoverReadResult {
  const bytes = options.bytes ?? new Uint8Array([1, 2, 3, 4])
  const metadata: AttachmentItemMetadata = {
    attachmentId,
    fileName: `${attachmentId}.png`,
    mimeType: options.mimeType ?? 'image/png',
    sizeBytes: options.sizeBytes ?? bytes.byteLength,
    sha256: 'sha',
    createdAt: now
  }
  return {
    metadata,
    bytesBase64: options.bytesBase64 ?? bytesToBase64(bytes)
  }
}

function createUrlFactory() {
  let counter = 0
  return vi.fn((_blob: Blob) => `blob:cover-${++counter}`)
}

describe('GalleryCoverLoader concurrency and dedupe', () => {
  it('caps concurrent reads at 4 and drains queued work as slots free up', async () => {
    const pending: Array<{
      attachmentId: string
      deferred: ReturnType<typeof deferred<GalleryCoverReadResult>>
    }> = []
    const readAttachmentBytes = vi.fn((attachmentId: string) => {
      const gate = deferred<GalleryCoverReadResult>()
      pending.push({ attachmentId, deferred: gate })
      return gate.promise
    })
    const createObjectUrl = createUrlFactory()
    const loader = new GalleryCoverLoader({
      readAttachmentBytes,
      createObjectUrl,
      maxConcurrency: 4
    })
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    const loads = ids.map((id) => loader.load(id))

    expect(readAttachmentBytes).toHaveBeenCalledTimes(4)
    expect(readAttachmentBytes.mock.calls.map((call) => call[0])).toEqual([
      'a',
      'b',
      'c',
      'd'
    ])

    let settledCount = 0
    const observedOrder: string[] = []
    while (settledCount < ids.length) {
      while (pending.length <= settledCount) {
        await Promise.resolve()
      }
      const entry = pending[settledCount]
      if (!entry) {
        throw new Error('pending read missing')
      }
      observedOrder.push(entry.attachmentId)
      entry.deferred.resolve(readResult(entry.attachmentId))
      settledCount += 1
      await Promise.resolve()
    }
    // The queue always started in request order, four at a time.
    expect(observedOrder).toEqual(ids)
    expect(readAttachmentBytes.mock.calls.map((call) => call[0])).toEqual(ids)
    const results = await Promise.all(loads)
    expect(results).not.toContain(null)
    expect(createObjectUrl).toHaveBeenCalledTimes(6)
    expect(loader.cachedCount).toBe(6)
  })

  it('deduplicates in-flight reads for the same attachmentId and serves cached URLs', async () => {
    const gate = deferred<GalleryCoverReadResult>()
    const readAttachmentBytes = vi.fn(() => gate.promise)
    const createObjectUrl = createUrlFactory()
    const loader = new GalleryCoverLoader({ readAttachmentBytes, createObjectUrl })

    const first = loader.load('att_1')
    const second = loader.load('att_1')
    expect(second).toBe(first)
    expect(readAttachmentBytes).toHaveBeenCalledTimes(1)

    gate.resolve(readResult('att_1'))
    await expect(first).resolves.toBe('blob:cover-1')
    await expect(second).resolves.toBe('blob:cover-1')
    await expect(loader.load('att_1')).resolves.toBe('blob:cover-1')
    expect(readAttachmentBytes).toHaveBeenCalledTimes(1)
    expect(createObjectUrl).toHaveBeenCalledTimes(1)

    const blob = createObjectUrl.mock.calls[0]?.[0]
    expect(blob?.type).toBe('image/png')
  })
})

describe('GalleryCoverLoader defense-in-depth validation', () => {
  it('rejects spoofed or unsafe MIME types returned by the backend', async () => {
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId, { mimeType: 'image/svg+xml' })
    )
    const createObjectUrl = createUrlFactory()
    const loader = new GalleryCoverLoader({ readAttachmentBytes, createObjectUrl })
    await expect(loader.load('att_svg')).resolves.toBeNull()
    expect(createObjectUrl).not.toHaveBeenCalled()
    expect(loader.cachedCount).toBe(0)

    readAttachmentBytes.mockResolvedValueOnce(
      readResult('att_pdf', { mimeType: 'application/pdf' })
    )
    await expect(loader.load('att_pdf')).resolves.toBeNull()
    expect(createObjectUrl).not.toHaveBeenCalled()
  })

  it('rejects declared and decoded payloads above the 10 MB cover limit', async () => {
    const createObjectUrl = createUrlFactory()

    const declaredLoader = new GalleryCoverLoader({
      readAttachmentBytes: vi.fn(async (attachmentId: string) =>
        readResult(attachmentId, {
          sizeBytes: MAX_GALLERY_COVER_BYTES + 1
        })
      ),
      createObjectUrl
    })
    await expect(declaredLoader.load('att_declared_large')).resolves.toBeNull()
    expect(createObjectUrl).not.toHaveBeenCalled()

    // A payload whose declared metadata lies must still fail the decoded byte-size guard.
    const maxBase64Length = Math.ceil(MAX_GALLERY_COVER_BYTES / 3) * 4
    const oversizedBase64 = 'A'.repeat(maxBase64Length)
    const decodedLoader = new GalleryCoverLoader({
      readAttachmentBytes: vi.fn(async (attachmentId: string) =>
        readResult(attachmentId, {
          sizeBytes: 1024,
          bytesBase64: oversizedBase64
        })
      ),
      createObjectUrl
    })
    await expect(decodedLoader.load('att_decoded_large')).resolves.toBeNull()
    expect(createObjectUrl).not.toHaveBeenCalled()
  })

  it('returns null for empty or invalid base64 and reader failures', async () => {
    const createObjectUrl = createUrlFactory()
    const readAttachmentBytes = vi.fn(async (attachmentId: string) => {
      if (attachmentId === 'att_invalid') {
        return readResult(attachmentId, { bytesBase64: 'not-valid-base64!!!' })
      }
      if (attachmentId === 'att_empty') {
        return readResult(attachmentId, { bytesBase64: '' })
      }
      throw new Error('network down')
    })
    const loader = new GalleryCoverLoader({ readAttachmentBytes, createObjectUrl })
    await expect(loader.load('att_invalid')).resolves.toBeNull()
    await expect(loader.load('att_empty')).resolves.toBeNull()
    await expect(loader.load('att_error')).resolves.toBeNull()
    expect(createObjectUrl).not.toHaveBeenCalled()
    expect(loader.cachedCount).toBe(0)
  })
})

describe('GalleryCoverLoader LRU cache and lifecycle', () => {
  it('evicts least-recently-used URLs, notifying onEvict before revoking', async () => {
    const events: string[] = []
    const createObjectUrl = createUrlFactory()
    const revokeObjectUrl = vi.fn((url: string) => {
      events.push(`revoke:${url}`)
    })
    const onEvict = vi.fn((attachmentId: string) => {
      events.push(`evict:${attachmentId}`)
    })
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    const loader = new GalleryCoverLoader({
      readAttachmentBytes,
      createObjectUrl,
      revokeObjectUrl,
      onEvict,
      maxCacheEntries: 2
    })

    await expect(loader.load('a')).resolves.toBe('blob:cover-1')
    await expect(loader.load('b')).resolves.toBe('blob:cover-2')
    await expect(loader.load('a')).resolves.toBe('blob:cover-1')
    expect(readAttachmentBytes).toHaveBeenCalledTimes(2)

    await expect(loader.load('c')).resolves.toBe('blob:cover-3')
    expect(events).toEqual(['evict:b', 'revoke:blob:cover-2'])
    expect(onEvict).toHaveBeenCalledWith('b')
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:cover-2')
    expect(loader.cachedCount).toBe(2)

    await expect(loader.load('a')).resolves.toBe('blob:cover-1')
    await expect(loader.load('b')).resolves.toBe('blob:cover-4')
    expect(readAttachmentBytes).toHaveBeenCalledTimes(4)
  })

  it('never evicts pinned attachment URLs', async () => {
    const createObjectUrl = createUrlFactory()
    const revokeObjectUrl = vi.fn()
    const onEvict = vi.fn()
    const loader = new GalleryCoverLoader({
      readAttachmentBytes: vi.fn(async (attachmentId: string) =>
        readResult(attachmentId)
      ),
      createObjectUrl,
      revokeObjectUrl,
      onEvict,
      maxCacheEntries: 2
    })

    await loader.load('a')
    await loader.load('b')
    loader.setPinned(['a'])
    await loader.load('c')
    expect(onEvict).toHaveBeenCalledTimes(1)
    expect(onEvict).toHaveBeenCalledWith('b')
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:cover-2')
    await expect(loader.load('a')).resolves.toBe('blob:cover-1')
    expect(createObjectUrl).toHaveBeenCalledTimes(3)
  })

  it('clearCache notifies onEvict before revoking every cached URL', async () => {
    const events: string[] = []
    const createObjectUrl = createUrlFactory()
    const revokeObjectUrl = vi.fn((url: string) => {
      events.push(`revoke:${url}`)
    })
    const onEvict = vi.fn((attachmentId: string) => {
      events.push(`evict:${attachmentId}`)
    })
    const loader = new GalleryCoverLoader({
      readAttachmentBytes: vi.fn(async (attachmentId: string) =>
        readResult(attachmentId)
      ),
      createObjectUrl,
      revokeObjectUrl,
      onEvict
    })
    await loader.load('a')
    await loader.load('b')

    loader.clearCache()

    expect(events).toEqual([
      'evict:a',
      'revoke:blob:cover-1',
      'evict:b',
      'revoke:blob:cover-2'
    ])
    expect(loader.cachedCount).toBe(0)
    await expect(loader.load('c')).resolves.toBe('blob:cover-3')
    expect(loader.cachedCount).toBe(1)
  })

  it('detachCache clears the live cache synchronously and revokes only the detached old URL later', async () => {
    const revokeObjectUrl = vi.fn()
    const onEvict = vi.fn()
    const createObjectUrl = createUrlFactory()
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    const loader = new GalleryCoverLoader({
      readAttachmentBytes,
      createObjectUrl,
      revokeObjectUrl,
      onEvict
    })
    await expect(loader.load('att_a')).resolves.toBe('blob:cover-1')

    const revokeDetached = loader.detachCache()
    expect(loader.cachedCount).toBe(0)

    await expect(loader.load('att_a')).resolves.toBe('blob:cover-2')
    expect(loader.cachedCount).toBe(1)
    expect(readAttachmentBytes).toHaveBeenCalledTimes(2)
    expect(revokeObjectUrl).not.toHaveBeenCalled()

    revokeDetached()
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:cover-1')
    expect(onEvict).not.toHaveBeenCalled()
    revokeDetached()
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1)

    await expect(loader.load('att_a')).resolves.toBe('blob:cover-2')
    expect(createObjectUrl).toHaveBeenCalledTimes(2)
  })

  it('detachCache cancels pending reads synchronously and leaves fresh loads unaffected', async () => {
    const gate = deferred<GalleryCoverReadResult>()
    const readAttachmentBytes = vi.fn((_attachmentId: string) => gate.promise)
    const createObjectUrl = createUrlFactory()
    const loader = new GalleryCoverLoader({
      readAttachmentBytes,
      createObjectUrl,
      maxConcurrency: 1
    })
    const loadA = loader.load('a')
    const loadB = loader.load('b')

    const revokeDetached = loader.detachCache()
    await expect(loadB).resolves.toBeNull()
    gate.resolve(readResult('a'))
    await expect(loadA).resolves.toBeNull()
    expect(createObjectUrl).not.toHaveBeenCalled()
    expect(loader.cachedCount).toBe(0)

    readAttachmentBytes.mockImplementation(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    await expect(loader.load('fresh')).resolves.toBe('blob:cover-1')
    revokeDetached()
    expect(loader.cachedCount).toBe(1)
    await expect(loader.load('fresh')).resolves.toBe('blob:cover-1')
  })

  it('drops queued work on cancelPending and discards stale in-flight results', async () => {
    const pending: Array<{
      attachmentId: string
      deferred: ReturnType<typeof deferred<GalleryCoverReadResult>>
    }> = []
    const readAttachmentBytes = vi.fn((attachmentId: string) => {
      const gate = deferred<GalleryCoverReadResult>()
      pending.push({ attachmentId, deferred: gate })
      return gate.promise
    })
    const createObjectUrl = createUrlFactory()
    const loader = new GalleryCoverLoader({
      readAttachmentBytes,
      createObjectUrl,
      maxConcurrency: 1
    })

    const loadA = loader.load('a')
    const loadB = loader.load('b')
    loader.cancelPending()
    await expect(loadB).resolves.toBeNull()
    expect(readAttachmentBytes).toHaveBeenCalledTimes(1)
    expect(readAttachmentBytes.mock.calls[0]?.[0]).toBe('a')

    const loadC = loader.load('c')
    expect(readAttachmentBytes).toHaveBeenCalledTimes(1)

    pending[0]?.deferred.resolve(readResult('a'))
    await expect(loadA).resolves.toBeNull()
    await Promise.resolve()
    expect(readAttachmentBytes).toHaveBeenCalledTimes(2)
    expect(readAttachmentBytes.mock.calls[1]?.[0]).toBe('c')

    pending[1]?.deferred.resolve(readResult('c'))
    await expect(loadC).resolves.toBe('blob:cover-1')
    expect(createObjectUrl).toHaveBeenCalledTimes(1)
  })

  it('cancelPending drops unstarted queued tasks without waiting for the active read', async () => {
    const gates: Array<ReturnType<typeof deferred<GalleryCoverReadResult>>> = []
    const readAttachmentBytes = vi.fn(() => {
      const gate = deferred<GalleryCoverReadResult>()
      gates.push(gate)
      return gate.promise
    })
    const loader = new GalleryCoverLoader({
      readAttachmentBytes,
      createObjectUrl: createUrlFactory(),
      maxConcurrency: 1
    })

    const loadA = loader.load('a')
    const loadB = loader.load('b')
    const loadC = loader.load('c')
    expect(readAttachmentBytes).toHaveBeenCalledTimes(1)
    loader.cancelPending()
    await expect(loadB).resolves.toBeNull()
    await expect(loadC).resolves.toBeNull()

    gates[0]?.resolve(readResult('a'))
    await expect(loadA).resolves.toBeNull()
    expect(readAttachmentBytes).toHaveBeenCalledTimes(1)
  })

  it('dispose cancels pending tasks, revokes cached URLs and rejects later loads cleanly', async () => {
    const gates: Array<ReturnType<typeof deferred<GalleryCoverReadResult>>> = []
    const readAttachmentBytes = vi.fn((attachmentId: string) => {
      if (attachmentId === 'a') {
        return Promise.resolve(readResult('a'))
      }
      const gate = deferred<GalleryCoverReadResult>()
      gates.push(gate)
      return gate.promise
    })
    const createObjectUrl = createUrlFactory()
    const revokeObjectUrl = vi.fn()
    const onEvict = vi.fn()
    const loader = new GalleryCoverLoader({
      readAttachmentBytes,
      createObjectUrl,
      revokeObjectUrl,
      onEvict,
      maxConcurrency: 1
    })

    await expect(loader.load('a')).resolves.toBe('blob:cover-1')
    const loadB = loader.load('b')
    const loadC = loader.load('c')
    loader.dispose()

    await expect(loadB).resolves.toBeNull()
    await expect(loadC).resolves.toBeNull()
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:cover-1')
    expect(onEvict).toHaveBeenCalledWith('a')
    expect(loader.cachedCount).toBe(0)

    gates[0]?.resolve(readResult('b'))
    await Promise.resolve()
    await Promise.resolve()
    expect(createObjectUrl).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1)

    await expect(loader.load('d')).resolves.toBeNull()
    loader.dispose()
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1)
  })
})
