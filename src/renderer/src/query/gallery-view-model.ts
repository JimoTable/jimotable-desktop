import {
  MAX_GALLERY_CARD_FIELDS,
  type AttachmentItemMetadata,
  type CatalogField,
  type GalleryViewConfig
} from '@shared/catalog/catalog-types'

export const GALLERY_SAFE_IMAGE_MIMES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp'
] as const

const SAFE_IMAGE_MIME_SET: ReadonlySet<string> = new Set(GALLERY_SAFE_IMAGE_MIMES)

export const MAX_GALLERY_COVER_BYTES = 10 * 1024 * 1024

export type GalleryCoverStatus = 'image' | 'oversized' | 'non-image' | 'empty'

export interface GalleryCoverInspection {
  status: GalleryCoverStatus
  attachment: AttachmentItemMetadata | null
  totalCount: number
  nonImageFileName?: string
}

export function isGalleryAttachmentField(field: CatalogField): boolean {
  return field.fieldType === 'attachment'
}

export function isSafeGalleryImageMime(mimeType: string): boolean {
  return SAFE_IMAGE_MIME_SET.has(mimeType.trim().toLowerCase())
}

export function resolveDefaultGalleryConfig(
  fields: readonly CatalogField[]
): GalleryViewConfig {
  const coverField = fields.find((field) => isGalleryAttachmentField(field))
  return coverField ? { coverFieldId: coverField.fieldId } : {}
}

/**
 * Picks the card title: prefers text-like fields, then any readable scalar/select outside the
 * cover field, avoiding attachment/json/relation when a cleaner field exists.
 */
export function resolveGalleryTitleField(
  fields: readonly CatalogField[],
  coverFieldId?: string | null
): CatalogField | null {
  const candidates = fields.filter(
    (field) => coverFieldId === null || coverFieldId === undefined || field.fieldId !== coverFieldId
  )
  for (const fieldType of ['short_text', 'long_text', 'url', 'email'] as const) {
    const textField = candidates.find((field) => field.fieldType === fieldType)
    if (textField) {
      return textField
    }
  }
  const scalarOrSelect = candidates.find(
    (field) =>
      field.fieldType !== 'attachment' &&
      field.fieldType !== 'json' &&
      field.fieldType !== 'relation'
  )
  if (scalarOrSelect) {
    return scalarOrSelect
  }
  const relationFallback = candidates.find((field) => field.fieldType === 'relation')
  if (relationFallback) {
    return relationFallback
  }
  return candidates.find((field) => field.fieldType !== 'attachment') ?? candidates[0] ?? null
}

function isReadableSummaryField(field: CatalogField): boolean {
  return (
    field.fieldType !== 'attachment' &&
    field.fieldType !== 'json' &&
    field.fieldType !== 'relation'
  )
}

/**
 * Resolves ordered summary fields for a gallery card. Explicit lists win (deduped and capped at
 * 8, and an explicit empty list means title-only); only an omitted list auto-picks up to 4
 * readable fields outside the title and cover.
 */
export function resolveGalleryCardFields(
  fields: readonly CatalogField[],
  config: GalleryViewConfig | null,
  titleFieldId: string | null
): CatalogField[] {
  const coverFieldId = config?.coverFieldId
  const configured = config?.cardFieldIds
  if (Array.isArray(configured)) {
    if (configured.length === 0) {
      return []
    }
    const byId = new Map(fields.map((field) => [field.fieldId, field]))
    const seen = new Set<string>()
    const resolved: CatalogField[] = []
    for (const fieldId of configured) {
      if (
        fieldId === coverFieldId ||
        (titleFieldId !== null && fieldId === titleFieldId) ||
        seen.has(fieldId)
      ) {
        continue
      }
      const field = byId.get(fieldId)
      if (!field) {
        continue
      }
      seen.add(fieldId)
      resolved.push(field)
      if (resolved.length >= MAX_GALLERY_CARD_FIELDS) {
        break
      }
    }
    return resolved
  }
  return fields
    .filter(
      (field) =>
        field.fieldId !== coverFieldId &&
        (titleFieldId === null || field.fieldId !== titleFieldId) &&
        isReadableSummaryField(field)
    )
    .slice(0, 4)
}

function parseAttachmentItems(rawValue: unknown): AttachmentItemMetadata[] {
  if (!Array.isArray(rawValue)) {
    return []
  }
  const items: AttachmentItemMetadata[] = []
  for (const entry of rawValue) {
    if (typeof entry !== 'object' || entry === null) {
      continue
    }
    const candidate = entry as Record<string, unknown>
    if (
      typeof candidate.attachmentId !== 'string' ||
      candidate.attachmentId.length === 0 ||
      typeof candidate.fileName !== 'string' ||
      typeof candidate.mimeType !== 'string' ||
      typeof candidate.sizeBytes !== 'number' ||
      !Number.isFinite(candidate.sizeBytes) ||
      candidate.sizeBytes < 0
    ) {
      continue
    }
    items.push({
      attachmentId: candidate.attachmentId,
      fileName: candidate.fileName,
      mimeType: candidate.mimeType,
      sizeBytes: candidate.sizeBytes,
      sha256: typeof candidate.sha256 === 'string' ? candidate.sha256 : '',
      createdAt: typeof candidate.createdAt === 'string' ? candidate.createdAt : ''
    })
  }
  return items
}

/**
 * Returns every valid attachment whose MIME type is a safe raster image, preserving field order.
 * Oversized (>10 MB) images are included because the lightbox only loads on explicit user demand.
 */
export function listSafeGalleryImages(rawValue: unknown): AttachmentItemMetadata[] {
  return parseAttachmentItems(rawValue).filter((item) =>
    isSafeGalleryImageMime(item.mimeType)
  )
}

/**
 * Classifies an attachment cell value for gallery covers without reading any bytes: only safe
 * raster images at or under 10 MB are eligible for automatic loading.
 */
export function inspectGalleryCover(rawValue: unknown): GalleryCoverInspection {
  const items = parseAttachmentItems(rawValue)
  if (items.length === 0) {
    return { status: 'empty', attachment: null, totalCount: 0 }
  }
  let oversized: AttachmentItemMetadata | null = null
  let nonImageFileName: string | undefined
  for (const item of items) {
    if (isSafeGalleryImageMime(item.mimeType)) {
      if (item.sizeBytes <= MAX_GALLERY_COVER_BYTES) {
        return { status: 'image', attachment: item, totalCount: items.length }
      }
      if (!oversized) {
        oversized = item
      }
      continue
    }
    if (nonImageFileName === undefined) {
      nonImageFileName = item.fileName
    }
  }
  if (oversized) {
    return { status: 'oversized', attachment: oversized, totalCount: items.length }
  }
  return {
    status: 'non-image',
    attachment: null,
    totalCount: items.length,
    ...(nonImageFileName !== undefined ? { nonImageFileName } : {})
  }
}
