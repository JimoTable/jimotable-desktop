import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, extname, isAbsolute } from 'node:path'
import type { TabularFormat } from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'

/** Matches the import budget enforced by the tabular preview/execute pipeline. */
export const MAX_LOCAL_FILE_BYTES = 50 * 1024 * 1024

const READ_CHUNK_BYTES = 64 * 1024

export interface LocalTabularFileWriteResult {
  outputPath: string
  byteLength: number
}

/**
 * Local path access is only meaningful for the stdio MCP server and loopback
 * HTTP MCP clients; LAN callers must never reach the local filesystem.
 */
export function assertLocalFilePathAllowed(allowLocalFilePaths: boolean): void {
  if (allowLocalFilePaths) {
    return
  }
  throw new JimoError(
    'FORBIDDEN',
    'Local file path import/export is only available from local stdio or loopback MCP',
    { reason: 'loopback_required' }
  )
}

export function validateAbsoluteFilePath(filePath: string, label: string): void {
  if (typeof filePath !== 'string' || filePath.trim().length === 0) {
    throw new JimoError('IMPORT_INVALID', `${label} must be a non-empty file path`)
  }
  if (filePath.includes('\0')) {
    throw new JimoError('IMPORT_INVALID', `${label} must not contain null bytes`)
  }
  if (!isAbsolute(filePath)) {
    throw new JimoError('IMPORT_INVALID', `${label} must be an absolute path`, { filePath })
  }
}

export function resolveTabularFormat(
  filePath: string,
  explicitFormat?: TabularFormat
): TabularFormat {
  if (explicitFormat !== undefined) {
    if (explicitFormat === 'csv' || explicitFormat === 'xlsx') {
      return explicitFormat
    }
    throw new JimoError('IMPORT_INVALID', `Unsupported tabular format: ${String(explicitFormat)}`)
  }
  const extension = extname(filePath).toLowerCase()
  if (extension === '.csv') {
    return 'csv'
  }
  if (extension === '.xlsx') {
    return 'xlsx'
  }
  throw new JimoError(
    'IMPORT_INVALID',
    `Cannot infer tabular format from ${filePath}; pass format explicitly`,
    { filePath }
  )
}

export function readLocalTabularFileBase64(filePath: string): string {
  validateAbsoluteFilePath(filePath, 'filePath')
  // O_NONBLOCK keeps a FIFO from blocking the daemon while fstat rejects it.
  const flags =
    fsConstants.O_RDONLY | (typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0)
  let descriptor: number
  try {
    descriptor = openSync(filePath, flags)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new JimoError('IMPORT_INVALID', `File not found: ${filePath}`, { filePath })
    }
    throw error
  }
  try {
    // Bind every check and read to the opened descriptor, not the path, so a
    // post-open swap cannot redirect us at a different inode.
    const stats = fstatSync(descriptor)
    if (!stats.isFile()) {
      throw new JimoError('IMPORT_INVALID', `Path is not a regular file: ${filePath}`, {
        filePath
      })
    }
    if (stats.size > MAX_LOCAL_FILE_BYTES) {
      throw new JimoError('IMPORT_INVALID', `File exceeds the 50 MiB import limit: ${filePath}`, {
        filePath,
        sizeBytes: stats.size
      })
    }
    const chunks: Buffer[] = []
    let total = 0
    const buffer = Buffer.alloc(READ_CHUNK_BYTES)
    for (;;) {
      const bytesRead = readSync(descriptor, buffer, 0, buffer.length, null)
      if (bytesRead === 0) {
        break
      }
      total += bytesRead
      if (total > MAX_LOCAL_FILE_BYTES) {
        throw new JimoError(
          'IMPORT_INVALID',
          `File exceeds the 50 MiB import limit: ${filePath}`,
          { filePath, sizeBytes: total }
        )
      }
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)))
    }
    return Buffer.concat(chunks).toString('base64')
  } finally {
    try {
      closeSync(descriptor)
    } catch {
      // The descriptor is already closed or the runtime tore it down.
    }
  }
}

export function writeLocalTabularFile(
  outputPath: string,
  bytesBase64: string,
  overwrite: boolean
): LocalTabularFileWriteResult {
  validateAbsoluteFilePath(outputPath, 'outputPath')
  try {
    if (statSync(outputPath).isDirectory()) {
      throw new JimoError('IMPORT_INVALID', `Output path is a directory: ${outputPath}`, {
        outputPath
      })
    }
  } catch (error) {
    if (error instanceof JimoError) {
      throw error
    }
    // ENOENT (including dangling symlinks) is expected for a fresh output path;
    // the exclusive create below is the real authority.
  }
  const parent = dirname(outputPath)
  if (parent.length > 0) {
    mkdirSync(parent, { recursive: true })
  }
  const bytes = Buffer.from(bytesBase64, 'base64')
  try {
    // 'wx' makes overwrite:false atomic: it also fails on dangling symlinks
    // that existsSync would not report.
    writeFileSync(outputPath, bytes, overwrite ? undefined : { flag: 'wx' })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') {
      throw new JimoError('CONFLICT', `Output file already exists: ${outputPath}`, {
        outputPath
      })
    }
    if (code === 'EISDIR') {
      throw new JimoError('IMPORT_INVALID', `Output path is a directory: ${outputPath}`, {
        outputPath
      })
    }
    throw error
  }
  return { outputPath, byteLength: bytes.byteLength }
}
