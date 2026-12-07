import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TableEngine } from './table-engine'
import { LocalAttachmentStorage, sanitizeAttachmentFileName } from './local-attachment-storage'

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

  it('sanitizes absolute and control-character filenames', () => {
    expect(sanitizeAttachmentFileName('/tmp/../a/b.txt')).toBe('b.txt')
    expect(sanitizeAttachmentFileName('..')).toBe('attachment')
    expect(sanitizeAttachmentFileName('bad\nname.txt')).toBe('badname.txt')
  })
})
