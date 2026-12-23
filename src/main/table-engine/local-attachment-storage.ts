import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import type { AttachmentItemMetadata } from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import { assertValidLogicalId, generateEntityId } from '@shared/identifiers/sql-identifier-guard'
import type { SyncDatabase } from '../sqlite/sync-database'
import { stripControlCharacters } from './control-character-filter'
import type { UploadAttachmentInput } from '@shared/rpc/backend-rpc-contract'

export const DEFAULT_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024
export const DEFAULT_ORPHAN_ATTACHMENT_GRACE_MS = 10 * 60 * 1000

interface AttachmentRow {
  attachment_id: string
  file_name: string
  mime_type: string
  size_bytes: number | bigint
  sha256: string
  storage_path: string
  created_at: string
}

export interface LocalAttachmentStorageOptions {
  maxBytes?: number
}

export interface StorageInspection {
  attachmentCount: number
  attachmentBytes: number
  orphanAttachmentCount: number
  orphanAttachmentBytes: number
  protectedPendingAttachmentCount: number
  orphanGraceMinutes: number
}

export interface OrphanPurgeResult {
  purgedAttachmentCount: number
  reclaimedAttachmentBytes: number
}

export interface OrphanScanOptions {
  nowMs?: number
  graceMs?: number
}

function resolveOrphanScanWindow(options: OrphanScanOptions): {
  nowMs: number
  graceMs: number
} {
  const nowMs = options.nowMs ?? Date.now()
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    throw new JimoError('INVALID_PAYLOAD', 'nowMs must be a finite number')
  }
  const graceMs = options.graceMs ?? DEFAULT_ORPHAN_ATTACHMENT_GRACE_MS
  if (typeof graceMs !== 'number' || !Number.isFinite(graceMs) || graceMs < 0) {
    throw new JimoError('INVALID_PAYLOAD', 'graceMs must be a finite non-negative number')
  }
  return { nowMs, graceMs }
}

function decodeBase64(value: string): Buffer {
  const normalized = typeof value === 'string' ? value.replace(/\s+/g, '') : ''
  if (normalized.length === 0) {
    return Buffer.alloc(0)
  }
  if (
    normalized.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)
  ) {
    throw new JimoError('INVALID_PAYLOAD', 'bytesBase64 must be valid base64')
  }
  return Buffer.from(normalized, 'base64')
}

/** Strips path components and control characters; the caller-provided name never becomes a path. */
export function sanitizeAttachmentFileName(fileName: string): string {
  const normalized = typeof fileName === 'string' ? fileName.replace(/\\/g, '/') : ''
  const baseName = normalized.split('/').pop() ?? ''
  const cleaned = stripControlCharacters(baseName).trim()
  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') {
    return 'attachment'
  }
  return cleaned.slice(0, 255)
}

/** Owns immutable attachment bytes plus their jt_attachments metadata row. */
export class LocalAttachmentStorage {
  readonly attachmentsDir: string
  readonly maxBytes: number

  constructor(
    private readonly db: SyncDatabase,
    attachmentsDir: string,
    options: LocalAttachmentStorageOptions = {}
  ) {
    this.attachmentsDir = resolve(attachmentsDir)
    this.maxBytes = options.maxBytes ?? DEFAULT_ATTACHMENT_MAX_BYTES
    mkdirSync(this.attachmentsDir, { recursive: true })
  }

  save(input: UploadAttachmentInput): AttachmentItemMetadata {
    if (
      !input ||
      typeof input.fileName !== 'string' ||
      input.fileName.trim().length === 0 ||
      typeof input.mimeType !== 'string' ||
      input.mimeType.trim().length === 0
    ) {
      throw new JimoError('INVALID_PAYLOAD', 'Attachment fileName and mimeType are required')
    }
    const bytes = decodeBase64(input.bytesBase64)
    if (bytes.length > this.maxBytes) {
      throw new JimoError(
        'INVALID_PAYLOAD',
        `Attachment exceeds the ${this.maxBytes} byte limit`,
        { sizeBytes: bytes.length, maxBytes: this.maxBytes }
      )
    }
    const fileName = sanitizeAttachmentFileName(input.fileName)
    const mimeType = stripControlCharacters(input.mimeType.trim()).slice(0, 255)
    if (mimeType.length === 0) {
      throw new JimoError('INVALID_PAYLOAD', 'Attachment mimeType is required')
    }
    const attachmentId = generateEntityId('att')
    const storagePath = attachmentId
    const createdAt = new Date().toISOString()
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const targetPath = resolve(this.attachmentsDir, storagePath)
    const temporaryPath = `${targetPath}.tmp-${randomUUID()}`
    try {
      writeFileSync(temporaryPath, bytes, { mode: 0o600 })
      chmodSync(temporaryPath, 0o600)
      renameSync(temporaryPath, targetPath)
      this.db.run(
        `INSERT INTO jt_attachments
          (attachment_id, base_id, table_id, field_id, record_id, file_name, mime_type,
           size_bytes, sha256, storage_path, created_at)
         VALUES (?, '', '', '', '', ?, ?, ?, ?, ?, ?)`,
        attachmentId,
        fileName,
        mimeType,
        bytes.length,
        sha256,
        storagePath,
        createdAt
      )
    } catch (error) {
      rmSync(temporaryPath, { force: true })
      rmSync(targetPath, { force: true })
      if (error instanceof JimoError) {
        throw error
      }
      throw new JimoError(
        'STORAGE_ERROR',
        `Failed to persist attachment: ${error instanceof Error ? error.message : String(error)}`
      )
    }
    return {
      attachmentId,
      fileName,
      mimeType,
      sizeBytes: bytes.length,
      sha256,
      createdAt
    }
  }

  read(attachmentId: string): { metadata: AttachmentItemMetadata; bytes: Buffer } {
    assertValidLogicalId(attachmentId, 'attachment id')
    const row = this.db.get<AttachmentRow>(
      'SELECT * FROM jt_attachments WHERE attachment_id = ?',
      attachmentId
    )
    if (!row) {
      throw new JimoError('NOT_FOUND', `Attachment not found: ${attachmentId}`)
    }
    const storagePath = row.storage_path || row.attachment_id
    const targetPath = this.resolveAttachmentFilePath(storagePath)
    if (!existsSync(targetPath)) {
      throw new JimoError('NOT_FOUND', `Attachment bytes not found: ${attachmentId}`)
    }
    const bytes = readFileSync(targetPath)
    if (bytes.length !== Number(row.size_bytes)) {
      throw new JimoError('STORAGE_ERROR', `Attachment size mismatch: ${attachmentId}`)
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (sha256 !== row.sha256) {
      throw new JimoError('STORAGE_ERROR', `Attachment checksum mismatch: ${attachmentId}`)
    }
    return {
      metadata: {
        attachmentId: row.attachment_id,
        fileName: row.file_name,
        mimeType: row.mime_type,
        sizeBytes: Number(row.size_bytes),
        sha256: row.sha256,
        createdAt: row.created_at
      },
      bytes
    }
  }

  /**
   * Resolves a stored attachment path strictly inside the attachment root and rejects any
   * existing symlink or non-regular file so reads and purges cannot escape via links.
   */
  private resolveAttachmentFilePath(storagePath: string): string {
    if (typeof storagePath !== 'string' || storagePath.length === 0) {
      throw new JimoError('STORAGE_ERROR', 'Attachment storage path is empty')
    }
    const root = resolve(this.attachmentsDir)
    const targetPath = resolve(root, storagePath)
    if (!targetPath.startsWith(`${root}${sep}`)) {
      throw new JimoError('STORAGE_ERROR', 'Attachment storage path escapes the attachment directory')
    }
    let stats: ReturnType<typeof lstatSync>
    try {
      stats = lstatSync(targetPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return targetPath
      }
      throw new JimoError('STORAGE_ERROR', 'Failed to inspect attachment storage path', {
        cause: error instanceof Error ? error.message : String(error)
      })
    }
    if (stats.isSymbolicLink()) {
      throw new JimoError('STORAGE_ERROR', 'Attachment storage path must not be a symbolic link')
    }
    if (!stats.isFile()) {
      throw new JimoError('STORAGE_ERROR', 'Attachment storage path must be a regular file')
    }
    const rootReal = realpathSync(root)
    const parentReal = realpathSync(dirname(targetPath))
    if (parentReal !== rootReal && !parentReal.startsWith(`${rootReal}${sep}`)) {
      throw new JimoError('STORAGE_ERROR', 'Attachment storage path escapes the attachment directory')
    }
    return targetPath
  }

  inspectStorage(
    referencedIds: ReadonlySet<string>,
    options: OrphanScanOptions = {}
  ): StorageInspection {
    const { nowMs, graceMs } = resolveOrphanScanWindow(options)
    const rows = this.db.all<AttachmentRow>('SELECT * FROM jt_attachments')
    let attachmentBytes = 0
    let orphanAttachmentCount = 0
    let orphanAttachmentBytes = 0
    let protectedPendingAttachmentCount = 0
    for (const row of rows) {
      const sizeBytes = Number(row.size_bytes)
      attachmentBytes += sizeBytes
      if (referencedIds.has(row.attachment_id)) {
        continue
      }
      const createdAtMs = Date.parse(row.created_at)
      if (!Number.isFinite(createdAtMs) || nowMs - createdAtMs < graceMs) {
        protectedPendingAttachmentCount += 1
      } else {
        orphanAttachmentCount += 1
        orphanAttachmentBytes += sizeBytes
      }
    }
    return {
      attachmentCount: rows.length,
      attachmentBytes,
      orphanAttachmentCount,
      orphanAttachmentBytes,
      protectedPendingAttachmentCount,
      orphanGraceMinutes: graceMs / 60_000
    }
  }

  purgeOrphanAttachments(
    collectReferencedIds: () => ReadonlySet<string>,
    options: OrphanScanOptions = {}
  ): OrphanPurgeResult {
    const { nowMs, graceMs } = resolveOrphanScanWindow(options)
    const deleted = this.db.transaction(() => {
      // Reference scan runs inside BEGIN IMMEDIATE so a concurrent bind cannot race the purge.
      const referencedIds = collectReferencedIds()
      const rows = this.db.all<AttachmentRow>('SELECT * FROM jt_attachments')
      const candidates: Array<{
        attachmentId: string
        targetPath: string
      }> = []
      for (const row of rows) {
        if (referencedIds.has(row.attachment_id)) {
          continue
        }
        const createdAtMs = Date.parse(row.created_at)
        if (!Number.isFinite(createdAtMs) || nowMs - createdAtMs < graceMs) {
          continue
        }
        const targetPath = this.resolveAttachmentFilePath(row.storage_path || row.attachment_id)
        candidates.push({
          attachmentId: row.attachment_id,
          targetPath
        })
      }
      for (const candidate of candidates) {
        this.db.run('DELETE FROM jt_attachments WHERE attachment_id = ?', candidate.attachmentId)
      }
      return candidates
    })

    let reclaimedAttachmentBytes = 0
    for (const candidate of deleted) {
      reclaimedAttachmentBytes += this.removeRegularAttachmentFile(candidate.targetPath)
    }
    return {
      purgedAttachmentCount: deleted.length,
      reclaimedAttachmentBytes
    }
  }

  /** Post-commit file removal: re-verifies the target is a regular file inside the root. */
  private removeRegularAttachmentFile(targetPath: string): number {
    let stats: ReturnType<typeof lstatSync>
    try {
      stats = lstatSync(targetPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return 0
      }
      throw new JimoError('STORAGE_ERROR', 'Failed to inspect attachment storage path', {
        cause: error instanceof Error ? error.message : String(error)
      })
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      return 0
    }
    const rootReal = realpathSync(resolve(this.attachmentsDir))
    const parentReal = realpathSync(dirname(targetPath))
    if (parentReal !== rootReal && !parentReal.startsWith(`${rootReal}${sep}`)) {
      return 0
    }
    try {
      unlinkSync(targetPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return 0
      }
      throw new JimoError('STORAGE_ERROR', 'Failed to delete orphan attachment file', {
        cause: error instanceof Error ? error.message : String(error)
      })
    }
    return stats.size
  }

  readAttachmentBytes(attachmentId: string): {
    metadata: AttachmentItemMetadata
    bytesBase64: string
  } {
    const { metadata, bytes } = this.read(attachmentId)
    return { metadata, bytesBase64: bytes.toString('base64') }
  }

  readMetadata(attachmentId: string): AttachmentItemMetadata {
    return this.read(attachmentId).metadata
  }

  get storedByteCount(): number {
    const row = this.db.get<{ total: number | bigint }>(
      'SELECT COALESCE(SUM(size_bytes), 0) AS total FROM jt_attachments'
    )
    return Number(row?.total ?? 0)
  }
}
