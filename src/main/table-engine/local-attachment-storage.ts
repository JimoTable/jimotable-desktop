import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { resolve, sep } from 'node:path'
import type { AttachmentItemMetadata } from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import { assertValidLogicalId, generateEntityId } from '@shared/identifiers/sql-identifier-guard'
import type { SyncDatabase } from '../sqlite/sync-database'
import { stripControlCharacters } from './control-character-filter'
import type { UploadAttachmentInput } from '@shared/rpc/backend-rpc-contract'

export const DEFAULT_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024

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
    const targetPath = resolve(this.attachmentsDir, storagePath)
    const root = resolve(this.attachmentsDir)
    if (targetPath !== root && !targetPath.startsWith(`${root}${sep}`)) {
      throw new JimoError('STORAGE_ERROR', 'Attachment storage path escapes the attachment directory')
    }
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
