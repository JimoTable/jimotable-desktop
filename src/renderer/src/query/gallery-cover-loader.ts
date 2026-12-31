import type { AttachmentItemMetadata } from '@shared/catalog/catalog-types'
import { base64ToBytes } from '../transfer/base64-bytes'
import {
  MAX_GALLERY_COVER_BYTES,
  isSafeGalleryImageMime
} from './gallery-view-model'

export interface GalleryCoverReadResult {
  metadata: AttachmentItemMetadata
  bytesBase64: string
}

export type GalleryCoverBytesReader = (
  attachmentId: string
) => Promise<GalleryCoverReadResult>

export interface GalleryCoverLoaderOptions {
  readAttachmentBytes: GalleryCoverBytesReader
  maxConcurrency?: number
  maxCacheEntries?: number
  createObjectUrl?: (blob: Blob) => string
  revokeObjectUrl?: (url: string) => void
  /** Called before the matching ObjectURL is revoked so rendered images can drop their `src`. */
  onEvict?: (attachmentId: string) => void
}

interface CacheEntry {
  url: string
}

interface CoverTask {
  attachmentId: string
  generation: number
  resolve: (url: string | null) => void
  settled: boolean
}

const DEFAULT_MAX_CONCURRENCY = 4
const DEFAULT_MAX_CACHE_ENTRIES = 80
const MAX_BASE64_LENGTH = Math.ceil(MAX_GALLERY_COVER_BYTES / 3) * 4

function defaultCreateObjectUrl(blob: Blob): string {
  return URL.createObjectURL(blob)
}

function defaultRevokeObjectUrl(url: string): void {
  URL.revokeObjectURL(url)
}

/**
 * Bounded, lazily-driven loader for gallery cover images. It deduplicates in-flight attachment
 * reads, re-validates the authoritative MIME type and byte size before creating a Blob URL, and
 * never lets an LRU eviction revoke a URL before listeners have a chance to drop the reference.
 */
export class GalleryCoverLoader {
  private readonly readAttachmentBytes: GalleryCoverBytesReader
  private readonly maxConcurrency: number
  private readonly maxCacheEntries: number
  private readonly createObjectUrl: (blob: Blob) => string
  private readonly revokeObjectUrl: (url: string) => void
  private readonly onEvict: ((attachmentId: string) => void) | undefined
  private readonly cache = new Map<string, CacheEntry>()
  private readonly pinnedIds = new Set<string>()
  private readonly queue: CoverTask[] = []
  private readonly activeTasks = new Set<CoverTask>()
  private readonly pendingById = new Map<
    string,
    { generation: number; promise: Promise<string | null> }
  >()
  private activeCount = 0
  private generation = 0
  private disposed = false

  constructor(options: GalleryCoverLoaderOptions) {
    this.readAttachmentBytes = options.readAttachmentBytes
    this.maxConcurrency = Math.max(
      1,
      Math.trunc(options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY)
    )
    this.maxCacheEntries = Math.max(
      1,
      Math.trunc(options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES)
    )
    this.createObjectUrl = options.createObjectUrl ?? defaultCreateObjectUrl
    this.revokeObjectUrl = options.revokeObjectUrl ?? defaultRevokeObjectUrl
    this.onEvict = options.onEvict
  }

  get cachedCount(): number {
    return this.cache.size
  }

  get pinnedCount(): number {
    return this.pinnedIds.size
  }

  /**
   * Returns the Blob ObjectURL for an attachment, queueing a bounded read when not cached.
   * Failures, stale generations and unsafe payloads resolve to `null` instead of throwing.
   */
  load(attachmentId: string): Promise<string | null> {
    if (this.disposed || attachmentId.length === 0) {
      return Promise.resolve(null)
    }
    const cached = this.touchCached(attachmentId)
    if (cached !== null) {
      return Promise.resolve(cached)
    }
    const pending = this.pendingById.get(attachmentId)
    if (pending) {
      return pending.promise
    }
    const generation = this.generation
    let resolveTask: (url: string | null) => void = () => undefined
    const promise = new Promise<string | null>((resolve) => {
      resolveTask = resolve
    })
    const task: CoverTask = {
      attachmentId,
      generation,
      resolve: resolveTask,
      settled: false
    }
    this.pendingById.set(attachmentId, { generation, promise })
    this.queue.push(task)
    this.drainQueue()
    return promise
  }

  /**
   * Pins currently rendered attachment ids so their ObjectURLs are never LRU-evicted while a DOM
   * node still points at them.
   */
  setPinned(attachmentIds: Iterable<string>): void {
    this.pinnedIds.clear()
    for (const attachmentId of attachmentIds) {
      this.pinnedIds.add(attachmentId)
    }
    this.evictOverflow()
  }

  /**
   * Drops queued unstarted reads and invalidates in-flight ones so their stale results are
   * discarded when they settle. Cached ObjectURLs stay valid until LRU eviction or `dispose()`.
   */
  cancelPending(): void {
    this.generation += 1
    const queued = this.queue.splice(0, this.queue.length)
    for (const task of queued) {
      this.settleTask(task, null)
    }
    for (const [attachmentId, pending] of this.pendingById) {
      if (pending.generation !== this.generation) {
        this.pendingById.delete(attachmentId)
      }
    }
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.generation += 1
    const queued = this.queue.splice(0, this.queue.length)
    for (const task of queued) {
      this.settleTask(task, null)
    }
    for (const task of this.activeTasks) {
      this.settleTask(task, null)
    }
    this.activeTasks.clear()
    this.pendingById.clear()
    for (const attachmentId of Array.from(this.cache.keys())) {
      const entry = this.cache.get(attachmentId)
      if (!entry) {
        continue
      }
      this.cache.delete(attachmentId)
      this.onEvict?.(attachmentId)
      this.revokeObjectUrl(entry.url)
    }
    this.pinnedIds.clear()
  }

  /**
   * Synchronously cancels pending reads, snapshots and clears the live cache, and returns an
   * idempotent cleanup that revokes only those captured URLs. New loads can safely populate the
   * fresh cache while the old DOM still finishes unmounting before the returned cleanup runs.
   */
  detachCache(): () => void {
    this.cancelPending()
    const entries = Array.from(this.cache.entries())
    this.cache.clear()
    let revoked = false
    return () => {
      if (revoked) {
        return
      }
      revoked = true
      for (const [attachmentId, entry] of entries) {
        // A newer cached/pending entry for the same attachment means this stale notification
        // must not clear the live rendered state for the re-enabled cover.
        if (!this.cache.has(attachmentId) && !this.pendingById.has(attachmentId)) {
          this.onEvict?.(attachmentId)
        }
        this.revokeObjectUrl(entry.url)
      }
    }
  }

  clearCache(): void {
    this.detachCache()()
  }

  private touchCached(attachmentId: string): string | null {
    const entry = this.cache.get(attachmentId)
    if (!entry) {
      return null
    }
    this.cache.delete(attachmentId)
    this.cache.set(attachmentId, entry)
    return entry.url
  }

  private drainQueue(): void {
    while (
      !this.disposed &&
      this.activeCount < this.maxConcurrency &&
      this.queue.length > 0
    ) {
      const task = this.queue.shift() as CoverTask
      if (task.generation !== this.generation) {
        this.settleTask(task, null)
        continue
      }
      this.activeCount += 1
      this.activeTasks.add(task)
      void this.runTask(task)
    }
  }

  private async runTask(task: CoverTask): Promise<void> {
    let url: string | null = null
    try {
      const record = await this.readAttachmentBytes(task.attachmentId)
      if (
        this.disposed ||
        task.generation !== this.generation ||
        task.settled
      ) {
        return
      }
      const created = this.materialize(record)
      if (created === null) {
        return
      }
      if (this.disposed || task.generation !== this.generation || task.settled) {
        this.revokeObjectUrl(created)
        return
      }
      url = created
      this.remember(task.attachmentId, url)
    } catch {
      url = null
    } finally {
      this.activeCount = Math.max(0, this.activeCount - 1)
      this.activeTasks.delete(task)
      this.clearPending(task)
      const resolved = task.settled ? null : url
      this.settleTask(task, resolved)
      this.drainQueue()
    }
  }

  private clearPending(task: CoverTask): void {
    const pending = this.pendingById.get(task.attachmentId)
    if (pending && pending.generation === task.generation) {
      this.pendingById.delete(task.attachmentId)
    }
  }

  private materialize(record: GalleryCoverReadResult | null | undefined): string | null {
    if (!record || typeof record.bytesBase64 !== 'string') {
      return null
    }
    const metadata = record.metadata
    if (!metadata || !isSafeGalleryImageMime(metadata.mimeType)) {
      return null
    }
    if (
      typeof metadata.sizeBytes === 'number' &&
      Number.isFinite(metadata.sizeBytes) &&
      metadata.sizeBytes > MAX_GALLERY_COVER_BYTES
    ) {
      return null
    }
    const base64 = record.bytesBase64
    if (base64.length === 0 || base64.length > MAX_BASE64_LENGTH) {
      return null
    }
    let bytes: Uint8Array
    try {
      bytes = base64ToBytes(base64)
    } catch {
      return null
    }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_GALLERY_COVER_BYTES) {
      return null
    }
    const mimeType = metadata.mimeType.trim().toLowerCase()
    try {
      const blob = new Blob([bytes], { type: mimeType })
      return this.createObjectUrl(blob)
    } catch {
      return null
    }
  }

  private remember(attachmentId: string, url: string): void {
    const existing = this.cache.get(attachmentId)
    if (existing) {
      this.cache.delete(attachmentId)
      if (existing.url !== url) {
        this.onEvict?.(attachmentId)
        this.revokeObjectUrl(existing.url)
      }
    }
    this.cache.delete(attachmentId)
    this.cache.set(attachmentId, { url })
    this.evictOverflow()
  }

  private evictOverflow(): void {
    while (this.cache.size > this.maxCacheEntries) {
      let victimId: string | null = null
      for (const attachmentId of this.cache.keys()) {
        if (!this.pinnedIds.has(attachmentId)) {
          victimId = attachmentId
          break
        }
      }
      if (victimId === null) {
        return
      }
      const entry = this.cache.get(victimId) as CacheEntry
      this.cache.delete(victimId)
      this.onEvict?.(victimId)
      this.revokeObjectUrl(entry.url)
    }
  }

  private settleTask(task: CoverTask, url: string | null): void {
    if (task.settled) {
      return
    }
    task.settled = true
    task.resolve(url)
  }
}
