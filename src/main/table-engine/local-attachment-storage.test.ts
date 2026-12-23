import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JimoError } from '@shared/errors/jimo-error'
import {
  quoteSqliteIdentifier,
  toPhysicalColumnName,
  toPhysicalTableName
} from '@shared/identifiers/sql-identifier-guard'
import { TableEngine } from './table-engine'
import {
  DEFAULT_ORPHAN_ATTACHMENT_GRACE_MS,
  LocalAttachmentStorage,
  sanitizeAttachmentFileName
} from './local-attachment-storage'

const temporaryDirectories: string[] = []
const engines: TableEngine[] = []

function createFixture(maxBytes?: number) {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-attachment-'))
  temporaryDirectories.push(directory)
  const engine = new TableEngine({ databasePath: join(directory, 'workspace.sqlite') })
  engines.push(engine)
  const attachmentsDir = join(directory, 'attachments')
  const storage = new LocalAttachmentStorage(engine.database, attachmentsDir, {
    maxBytes: maxBytes ?? 1024
  })
  return { directory, engine, attachmentsDir, storage }
}

function saveAt(
  storage: LocalAttachmentStorage,
  engine: TableEngine,
  content: string,
  createdAt: string
) {
  const metadata = storage.save({
    fileName: 'file.txt',
    mimeType: 'text/plain',
    bytesBase64: Buffer.from(content).toString('base64')
  })
  engine.database.run(
    'UPDATE jt_attachments SET created_at = ? WHERE attachment_id = ?',
    createdAt,
    metadata.attachmentId
  )
  return metadata
}

function captureError(action: () => unknown): unknown {
  try {
    action()
  } catch (error) {
    return error
  }
  return undefined
}

afterEach(() => {
  for (const engine of engines.splice(0)) {
    engine.close()
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('local attachment storage', () => {
  it('writes bytes, sanitizes traversal names, and verifies SHA-256 on read', () => {
    const { attachmentsDir, storage, engine } = createFixture()
    const bytes = Buffer.from('hello attachment', 'utf8')
    const metadata = storage.save({
      fileName: '../../evil/../报告.txt',
      mimeType: 'text/plain',
      bytesBase64: bytes.toString('base64')
    })

    expect(metadata.fileName).toBe('报告.txt')
    expect(metadata.sizeBytes).toBe(bytes.length)
    expect(metadata.sha256).toMatch(/^[a-f0-9]{64}$/)
    const stored = readFileSync(join(attachmentsDir, metadata.attachmentId))
    expect(stored.equals(bytes)).toBe(true)

    const row = engine.database.get<{ storage_path: string }>(
      'SELECT storage_path FROM jt_attachments WHERE attachment_id = ?',
      metadata.attachmentId
    )
    expect(row?.storage_path).toBe(metadata.attachmentId)

    const read = storage.readAttachmentBytes(metadata.attachmentId)
    expect(read.metadata).toEqual(metadata)
    expect(Buffer.from(read.bytesBase64, 'base64').toString('utf8')).toBe('hello attachment')
  })

  it('rejects oversized uploads before writing a file', () => {
    const { storage, attachmentsDir } = createFixture(4)
    expect(() =>
      storage.save({
        fileName: 'big.bin',
        mimeType: 'application/octet-stream',
        bytesBase64: Buffer.from('12345').toString('base64')
      })
    ).toThrowError(/exceeds the 4 byte limit/)
    expect(readdirSync(attachmentsDir)).toHaveLength(0)
  })

  it('detects checksum or size tampering', () => {
    const { storage, attachmentsDir } = createFixture()
    const metadata = storage.save({
      fileName: 'safe.txt',
      mimeType: 'text/plain',
      bytesBase64: Buffer.from('original').toString('base64')
    })
    writeFileSync(join(attachmentsDir, metadata.attachmentId), 'tampered')
    expect(() => storage.read(metadata.attachmentId)).toThrowError(/checksum|size/i)
  })

  it('rejects a DB storage path that escapes the attachment directory', () => {
    const { storage, engine } = createFixture()
    const metadata = storage.save({
      fileName: 'safe.txt',
      mimeType: 'text/plain',
      bytesBase64: Buffer.from('original').toString('base64')
    })
    engine.database.run(
      'UPDATE jt_attachments SET storage_path = ? WHERE attachment_id = ?',
      '../../outside.txt',
      metadata.attachmentId
    )
    expect(() => storage.read(metadata.attachmentId)).toThrowError(/escapes/)
  })

  it('rejects root-equal storage paths and symlinked attachment files', () => {
    const { directory, storage, engine, attachmentsDir } = createFixture()
    const metadata = storage.save({
      fileName: 'safe.txt',
      mimeType: 'text/plain',
      bytesBase64: Buffer.from('original').toString('base64')
    })
    engine.database.run(
      'UPDATE jt_attachments SET storage_path = ? WHERE attachment_id = ?',
      '.',
      metadata.attachmentId
    )
    expect(() => storage.read(metadata.attachmentId)).toThrowError(/escapes/)

    engine.database.run(
      'UPDATE jt_attachments SET storage_path = ? WHERE attachment_id = ?',
      metadata.attachmentId,
      metadata.attachmentId
    )
    const outside = join(directory, 'outside.txt')
    writeFileSync(outside, 'outside')
    const target = join(attachmentsDir, metadata.attachmentId)
    unlinkSync(target)
    symlinkSync(outside, target)
    expect(() => storage.read(metadata.attachmentId)).toThrowError(/symbolic link/)
  })

  it('inspects totals, orphan counts and grace-protected pending uploads', () => {
    const { storage, engine } = createFixture()
    const nowMs = Date.parse('2026-01-01T00:30:00.000Z')
    const referenced = saveAt(storage, engine, 'referenced', '2025-12-31T00:00:00.000Z')
    const pending = saveAt(
      storage,
      engine,
      'pending-upload',
      new Date(nowMs - 5 * 60 * 1000).toISOString()
    )
    const orphan = saveAt(
      storage,
      engine,
      'old-orphan-bytes',
      new Date(nowMs - 20 * 60 * 1000).toISOString()
    )

    const stats = storage.inspectStorage(new Set([referenced.attachmentId]), { nowMs })
    expect(stats.attachmentCount).toBe(3)
    expect(stats.attachmentBytes).toBe(
      referenced.sizeBytes + pending.sizeBytes + orphan.sizeBytes
    )
    expect(stats.orphanAttachmentCount).toBe(1)
    expect(stats.orphanAttachmentBytes).toBe(orphan.sizeBytes)
    expect(stats.protectedPendingAttachmentCount).toBe(1)
    expect(stats.orphanGraceMinutes).toBe(DEFAULT_ORPHAN_ATTACHMENT_GRACE_MS / 60_000)
  })

  it('purges only unreferenced attachments past the grace period from DB and disk', () => {
    const { storage, engine, attachmentsDir } = createFixture()
    const nowMs = Date.parse('2026-01-01T00:30:00.000Z')
    const referenced = saveAt(storage, engine, 'referenced', '2025-12-31T00:00:00.000Z')
    const pending = saveAt(
      storage,
      engine,
      'pending-upload',
      new Date(nowMs - 5 * 60 * 1000).toISOString()
    )
    const orphan = saveAt(
      storage,
      engine,
      'old-orphan-bytes',
      new Date(nowMs - 20 * 60 * 1000).toISOString()
    )

    const result = storage.purgeOrphanAttachments(
      () => new Set([referenced.attachmentId]),
      { nowMs }
    )
    expect(result).toEqual({
      purgedAttachmentCount: 1,
      reclaimedAttachmentBytes: Buffer.byteLength('old-orphan-bytes')
    })
    expect(result.reclaimedAttachmentBytes).toBe(orphan.sizeBytes)
    expect(
      engine.database.get('SELECT attachment_id FROM jt_attachments WHERE attachment_id = ?', orphan.attachmentId)
    ).toBeUndefined()
    expect(existsSync(join(attachmentsDir, orphan.attachmentId))).toBe(false)
    expect(
      engine.database.get('SELECT attachment_id FROM jt_attachments WHERE attachment_id = ?', pending.attachmentId)
    ).toBeDefined()
    expect(existsSync(join(attachmentsDir, pending.attachmentId))).toBe(true)
    expect(existsSync(join(attachmentsDir, referenced.attachmentId))).toBe(true)
  })

  it('re-scans references inside the purge transaction to avoid TOCTOU deletion', () => {
    const { storage, engine, attachmentsDir } = createFixture()
    const nowMs = Date.parse('2026-01-01T00:30:00.000Z')
    const orphan = saveAt(
      storage,
      engine,
      'old-orphan-bytes',
      new Date(nowMs - 20 * 60 * 1000).toISOString()
    )
    const result = storage.purgeOrphanAttachments(
      () => {
        expect(engine.database.isTransaction).toBe(true)
        return new Set([orphan.attachmentId])
      },
      { nowMs }
    )
    expect(result).toEqual({ purgedAttachmentCount: 0, reclaimedAttachmentBytes: 0 })
    expect(
      engine.database.get('SELECT attachment_id FROM jt_attachments WHERE attachment_id = ?', orphan.attachmentId)
    ).toBeDefined()
    expect(existsSync(join(attachmentsDir, orphan.attachmentId))).toBe(true)
  })

  it('aborts without deleting when an attachment column holds corrupted JSON', async () => {
    const { storage, engine, attachmentsDir } = createFixture()
    const base = await engine.createBase({ displayName: 'Corrupt' })
    const table = await engine.createTable({ baseId: base.baseId, displayName: 'Table' })
    const field = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Files',
      fieldType: 'attachment'
    })
    const nowMs = Date.parse('2026-01-01T00:30:00.000Z')
    const orphan = saveAt(
      storage,
      engine,
      'old-orphan-bytes',
      new Date(nowMs - 20 * 60 * 1000).toISOString()
    )
    const physicalTable = quoteSqliteIdentifier(toPhysicalTableName(table.tableId))
    const physicalColumn = quoteSqliteIdentifier(toPhysicalColumnName(field.fieldId))
    engine.database.run(
      `INSERT INTO ${physicalTable} ("_id", "_version", "_created_at", "_updated_at", ${physicalColumn})
       VALUES (?, 1, ?, ?, ?)`,
      'rec_corrupt',
      new Date(nowMs).toISOString(),
      new Date(nowMs).toISOString(),
      '{not-json'
    )

    expect(() =>
      storage.purgeOrphanAttachments(() => engine.collectReferencedAttachmentIds(), { nowMs })
    ).toThrowError(/corrupted JSON|malformed|non-JSON/i)
    expect(
      engine.database.get('SELECT attachment_id FROM jt_attachments WHERE attachment_id = ?', orphan.attachmentId)
    ).toBeDefined()
    expect(existsSync(join(attachmentsDir, orphan.attachmentId))).toBe(true)
  })

  it.each(['missing-column', 'missing-table'] as const)(
    'fails closed without deleting when an attachment field hits %s schema drift',
    async (drift) => {
      const { storage, engine, attachmentsDir } = createFixture()
      const base = await engine.createBase({ displayName: 'Drift' })
      const table = await engine.createTable({ baseId: base.baseId, displayName: 'Table' })
      const field = await engine.createField({
        baseId: base.baseId,
        tableId: table.tableId,
        displayName: 'Files',
        fieldType: 'attachment'
      })
      const nowMs = Date.parse('2026-01-01T00:30:00.000Z')
      const referenced = saveAt(
        storage,
        engine,
        'referenced-bytes',
        new Date(nowMs - 20 * 60 * 1000).toISOString()
      )
      const orphan = saveAt(
        storage,
        engine,
        'old-orphan-bytes',
        new Date(nowMs - 20 * 60 * 1000).toISOString()
      )
      const physicalTable = quoteSqliteIdentifier(toPhysicalTableName(table.tableId))
      const physicalColumn = quoteSqliteIdentifier(toPhysicalColumnName(field.fieldId))
      engine.database.run(
        `INSERT INTO ${physicalTable} ("_id", "_version", "_created_at", "_updated_at", ${physicalColumn})
         VALUES (?, 1, ?, ?, ?)`,
        'rec_drift',
        new Date(nowMs).toISOString(),
        new Date(nowMs).toISOString(),
        JSON.stringify([{ attachmentId: referenced.attachmentId }])
      )
      if (drift === 'missing-column') {
        engine.database.run(
          `ALTER TABLE ${physicalTable} RENAME COLUMN ${physicalColumn} TO renamed_attachment_column`
        )
      } else {
        engine.database.run(`DROP TABLE ${physicalTable}`)
      }

      const collectError = captureError(() => engine.collectReferencedAttachmentIds())
      expect(collectError).toBeInstanceOf(JimoError)
      expect(collectError).toMatchObject({ code: 'STORAGE_ERROR' })

      const purgeError = captureError(() =>
        storage.purgeOrphanAttachments(() => engine.collectReferencedAttachmentIds(), { nowMs })
      )
      expect(purgeError).toBeInstanceOf(JimoError)
      expect(purgeError).toMatchObject({ code: 'STORAGE_ERROR' })
      for (const attachment of [referenced, orphan]) {
        expect(
          engine.database.get(
            'SELECT attachment_id FROM jt_attachments WHERE attachment_id = ?',
            attachment.attachmentId
          )
        ).toBeDefined()
        expect(existsSync(join(attachmentsDir, attachment.attachmentId))).toBe(true)
      }
    }
  )

  it('reports zero reclaimed bytes when an expired orphan disk file is already missing', () => {
    const { storage, engine, attachmentsDir } = createFixture()
    const nowMs = Date.parse('2026-01-01T00:30:00.000Z')
    const orphan = saveAt(
      storage,
      engine,
      'old-orphan-bytes',
      new Date(nowMs - 20 * 60 * 1000).toISOString()
    )
    unlinkSync(join(attachmentsDir, orphan.attachmentId))

    const result = storage.purgeOrphanAttachments(() => new Set(), { nowMs })

    expect(result).toEqual({ purgedAttachmentCount: 1, reclaimedAttachmentBytes: 0 })
    expect(
      engine.database.get(
        'SELECT attachment_id FROM jt_attachments WHERE attachment_id = ?',
        orphan.attachmentId
      )
    ).toBeUndefined()
  })

  it('rejects invalid nowMs and graceMs in inspect and purge without touching fresh uploads', () => {
    const { storage, engine, attachmentsDir } = createFixture()
    const fresh = storage.save({
      fileName: 'fresh.txt',
      mimeType: 'text/plain',
      bytesBase64: Buffer.from('fresh').toString('base64')
    })
    const invalidOptions: Array<{ nowMs?: number; graceMs?: number }> = [
      { nowMs: Number.NaN },
      { nowMs: Number.POSITIVE_INFINITY },
      { graceMs: Number.NaN },
      { graceMs: -1 }
    ]

    for (const options of invalidOptions) {
      for (const action of [
        () => storage.inspectStorage(new Set(), options),
        () => storage.purgeOrphanAttachments(() => new Set(), options)
      ]) {
        const error = captureError(action)
        expect(error).toBeInstanceOf(JimoError)
        expect(error).toMatchObject({ code: 'INVALID_PAYLOAD' })
      }
    }

    expect(
      engine.database.get(
        'SELECT attachment_id FROM jt_attachments WHERE attachment_id = ?',
        fresh.attachmentId
      )
    ).toBeDefined()
    expect(existsSync(join(attachmentsDir, fresh.attachmentId))).toBe(true)
  })

  it('refuses to purge a symlinked orphan file and keeps its row intact', () => {
    const { directory, storage, engine, attachmentsDir } = createFixture()
    const nowMs = Date.parse('2026-01-01T00:30:00.000Z')
    const orphan = saveAt(
      storage,
      engine,
      'old-orphan-bytes',
      new Date(nowMs - 20 * 60 * 1000).toISOString()
    )
    const outside = join(directory, 'outside.txt')
    writeFileSync(outside, 'outside')
    const target = join(attachmentsDir, orphan.attachmentId)
    unlinkSync(target)
    symlinkSync(outside, target)

    expect(() =>
      storage.purgeOrphanAttachments(() => new Set(), { nowMs })
    ).toThrowError(/symbolic link/)
    expect(
      engine.database.get('SELECT attachment_id FROM jt_attachments WHERE attachment_id = ?', orphan.attachmentId)
    ).toBeDefined()
    expect(lstatSync(target).isSymbolicLink()).toBe(true)
    expect(readFileSync(outside, 'utf8')).toBe('outside')
  })

  it('sanitizes absolute and control-character filenames', () => {
    expect(sanitizeAttachmentFileName('/tmp/../a/b.txt')).toBe('b.txt')
    expect(sanitizeAttachmentFileName('..')).toBe('attachment')
    expect(sanitizeAttachmentFileName('bad\nname.txt')).toBe('badname.txt')
  })
})
