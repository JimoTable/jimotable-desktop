import { describe, expect, it } from 'vitest'
import type {
  AttachmentItemMetadata,
  CatalogField,
  FieldDefinition,
  FieldType
} from '@shared/catalog/catalog-types'
import {
  MAX_GALLERY_COVER_BYTES,
  inspectGalleryCover,
  isGalleryAttachmentField,
  isSafeGalleryImageMime,
  listSafeGalleryImages,
  resolveDefaultGalleryConfig,
  resolveGalleryCardFields,
  resolveGalleryTitleField
} from './gallery-view-model'

const now = '2026-01-01T00:00:00.000Z'

function galleryField(
  fieldId: string,
  displayName: string,
  fieldType: FieldType,
  ordinal = 0,
  definition?: FieldDefinition
): CatalogField {
  return {
    fieldId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName,
    fieldType,
    ordinal,
    unique: false,
    definition:
      definition ??
      (fieldType === 'attachment'
        ? { type: 'attachment', config: {}, nullable: true, defaultValue: null }
        : fieldType === 'single_select'
          ? {
              type: 'single_select',
              config: {
                options: [{ key: 'todo', label: '待处理', color: 'blue' }]
              },
              nullable: true,
              defaultValue: null
            }
          : fieldType === 'multi_select'
            ? {
                type: 'multi_select',
                config: {
                  options: [{ key: 'vip', label: 'VIP', color: 'amber' }]
                },
                nullable: true,
                defaultValue: null
              }
            : fieldType === 'relation'
              ? {
                  type: 'relation',
                  config: {
                    cardinality: 'SINGLE',
                    targetTableId: 'tbl_other',
                    labelFieldId: 'fld_other_label',
                    onDelete: 'SET_NULL'
                  },
                  nullable: true,
                  defaultValue: null
                }
              : {
                  type: fieldType as Exclude<
                    FieldType,
                    'single_select' | 'multi_select' | 'relation' | 'attachment'
                  >,
                  config: {},
                  nullable: true,
                  defaultValue: null
                }),
    createdAt: now,
    updatedAt: now
  }
}

function attachment(
  attachmentId: string,
  fileName: string,
  mimeType: string,
  sizeBytes = 1024
): AttachmentItemMetadata {
  return {
    attachmentId,
    fileName,
    mimeType,
    sizeBytes,
    sha256: 'abc',
    createdAt: now
  }
}

describe('isGalleryAttachmentField', () => {
  it('recognizes only attachment fields', () => {
    expect(isGalleryAttachmentField(galleryField('fld_a', '图片', 'attachment'))).toBe(true)
    expect(isGalleryAttachmentField(galleryField('fld_b', '文件', 'short_text'))).toBe(false)
    expect(isGalleryAttachmentField(galleryField('fld_c', '关联', 'relation'))).toBe(false)
  })
})

describe('isSafeGalleryImageMime', () => {
  it('allows only raster image types after trimming and lowercasing', () => {
    for (const mimeType of [
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/gif',
      'image/avif',
      'image/bmp',
      '  IMAGE/PNG  ',
      'Image/Jpeg'
    ]) {
      expect(isSafeGalleryImageMime(mimeType)).toBe(true)
    }
  })

  it('rejects SVG, PDF, video, archives and empty values', () => {
    for (const mimeType of [
      'image/svg+xml',
      'IMAGE/SVG+XML',
      'application/pdf',
      'video/mp4',
      'application/zip',
      'text/html',
      'image/tiff',
      '',
      '   '
    ]) {
      expect(isSafeGalleryImageMime(mimeType)).toBe(false)
    }
  })
})

describe('resolveDefaultGalleryConfig', () => {
  it('picks the first attachment field as cover', () => {
    const first = galleryField('fld_cover', '封面', 'attachment', 2)
    const second = galleryField('fld_cover_2', '附图', 'attachment', 3)
    const fields = [
      galleryField('fld_title', '标题', 'short_text', 0),
      galleryField('fld_status', '状态', 'single_select', 1),
      first,
      second
    ]
    expect(resolveDefaultGalleryConfig(fields)).toEqual({ coverFieldId: first.fieldId })
  })

  it('returns an empty config when the table has no attachment field', () => {
    expect(
      resolveDefaultGalleryConfig([
        galleryField('fld_title', '标题', 'short_text'),
        galleryField('fld_status', '状态', 'single_select')
      ])
    ).toEqual({})
  })
})

describe('resolveGalleryTitleField', () => {
  it('prefers text-like fields and skips the cover field', () => {
    const cover = galleryField('fld_cover', '封面', 'attachment')
    const title = galleryField('fld_title', '标题', 'short_text', 1)
    const status = galleryField('fld_status', '状态', 'single_select', 2)
    expect(
      resolveGalleryTitleField([cover, status, title], cover.fieldId)?.fieldId
    ).toBe(title.fieldId)
    expect(resolveGalleryTitleField([cover, title], cover.fieldId)?.fieldId).toBe(
      title.fieldId
    )
    expect(resolveGalleryTitleField([cover, status], cover.fieldId)?.fieldId).toBe(
      status.fieldId
    )
  })

  it('avoids attachment, json and relation when a readable scalar/select exists', () => {
    const json = galleryField('fld_json', '配置', 'json')
    const relation = galleryField('fld_relation', '关联', 'relation')
    const date = galleryField('fld_date', '日期', 'date')
    expect(
      resolveGalleryTitleField([json, relation, date], null)?.fieldId
    ).toBe(date.fieldId)
  })

  it('falls back to relation and then any non-cover field', () => {
    const attachmentField = galleryField('fld_file', '文件', 'attachment')
    const relation = galleryField('fld_relation', '关联', 'relation')
    expect(
      resolveGalleryTitleField([attachmentField, relation], null)?.fieldId
    ).toBe(relation.fieldId)
    const json = galleryField('fld_json', '配置', 'json')
    expect(resolveGalleryTitleField([json], null)?.fieldId).toBe(json.fieldId)
    expect(resolveGalleryTitleField([relation], relation.fieldId)).toBeNull()
    expect(resolveGalleryTitleField([], null)).toBeNull()
  })
})

describe('resolveGalleryCardFields', () => {
  const cover = galleryField('fld_cover', '封面', 'attachment', 0)
  const title = galleryField('fld_title', '标题', 'short_text', 1)
  const status = galleryField('fld_status', '状态', 'single_select', 2)
  const notes = galleryField('fld_notes', '备注', 'long_text', 3)
  const date = galleryField('fld_date', '日期', 'date', 4)
  const count = galleryField('fld_count', '数量', 'integer', 5)
  const relation = galleryField('fld_relation', '关联', 'relation', 6)
  const json = galleryField('fld_json', '配置', 'json', 7)
  const extra = galleryField('fld_extra', '补充', 'short_text', 8)
  const many = Array.from({ length: 10 }, (_, index) =>
    galleryField(`fld_many_${index}`, `字段 ${index}`, 'short_text', index + 20)
  )

  it('auto-picks up to 4 readable fields outside title and cover', () => {
    const resolved = resolveGalleryCardFields(
      [cover, title, relation, json, status, notes, date, count, extra],
      { coverFieldId: cover.fieldId },
      title.fieldId
    )
    expect(resolved.map((field) => field.fieldId)).toEqual([
      status.fieldId,
      notes.fieldId,
      date.fieldId,
      count.fieldId
    ])
    expect(
      resolveGalleryCardFields([cover, title, status], null, title.fieldId).map(
        (field) => field.fieldId
      )
    ).toEqual([status.fieldId])
  })

  it('honors explicit cardFieldIds with order, dedupe, exclusions and the 8-field cap', () => {
    const resolved = resolveGalleryCardFields(
      [cover, title, status, notes, date, count, relation, json, extra, ...many],
      {
        coverFieldId: cover.fieldId,
        cardFieldIds: [
          status.fieldId,
          cover.fieldId,
          title.fieldId,
          'fld_deleted',
          notes.fieldId,
          status.fieldId,
          relation.fieldId,
          json.fieldId,
          date.fieldId,
          count.fieldId,
          extra.fieldId,
          ...many.map((field) => field.fieldId)
        ]
      },
      title.fieldId
    )
    expect(resolved.map((field) => field.fieldId)).toEqual([
      status.fieldId,
      notes.fieldId,
      relation.fieldId,
      json.fieldId,
      date.fieldId,
      count.fieldId,
      extra.fieldId,
      ...many.slice(0, 1).map((field) => field.fieldId)
    ])
    expect(resolved).toHaveLength(8)
  })

  it('treats an explicit empty cardFieldIds list as title-only instead of auto-pick', () => {
    expect(
      resolveGalleryCardFields(
        [cover, title, status, notes],
        { coverFieldId: cover.fieldId, cardFieldIds: [] },
        title.fieldId
      )
    ).toEqual([])
    // Only an omitted list falls back to the automatic readable defaults.
    expect(
      resolveGalleryCardFields(
        [cover, title, status, notes],
        { coverFieldId: cover.fieldId },
        title.fieldId
      ).map((field) => field.fieldId)
    ).toEqual([status.fieldId, notes.fieldId])
  })
})

describe('inspectGalleryCover', () => {
  it('returns empty for missing, non-array and malformed attachment values', () => {
    for (const value of [
      null,
      undefined,
      '',
      [],
      {},
      [{ attachmentId: 'a', fileName: 'x' }],
      [{ attachmentId: 'a', fileName: 'x', mimeType: 'image/png', sizeBytes: 'big' }]
    ]) {
      expect(inspectGalleryCover(value)).toEqual({
        status: 'empty',
        attachment: null,
        totalCount: 0
      })
    }
  })

  it('picks the first safe raster image and reports the full attachment count', () => {
    const svg = attachment('att_svg', 'diagram.svg', 'image/svg+xml')
    const pdf = attachment('att_pdf', 'manual.pdf', 'application/pdf')
    const png = attachment('att_png', 'cover.png', 'IMAGE/PNG', 2048)
    const webp = attachment('att_webp', 'extra.webp', 'image/webp', 1024)
    expect(inspectGalleryCover([svg, pdf, png, webp])).toEqual({
      status: 'image',
      attachment: png,
      totalCount: 4
    })
  })

  it('allows images exactly at the 10 MB boundary and flags larger ones as oversized', () => {
    const exact = attachment('att_exact', 'exact.png', 'image/png', MAX_GALLERY_COVER_BYTES)
    expect(inspectGalleryCover([exact])).toEqual({
      status: 'image',
      attachment: exact,
      totalCount: 1
    })

    const large = attachment(
      'att_large',
      'huge.jpg',
      'image/jpeg',
      MAX_GALLERY_COVER_BYTES + 1
    )
    expect(inspectGalleryCover([large])).toEqual({
      status: 'oversized',
      attachment: large,
      totalCount: 1
    })
  })

  it('reports oversized over non-image when no smaller safe image exists', () => {
    const pdf = attachment('att_pdf', 'manual.pdf', 'application/pdf')
    const svg = attachment('att_svg', 'diagram.svg', 'image/svg+xml')
    const large = attachment(
      'att_large',
      'huge.png',
      'image/png',
      MAX_GALLERY_COVER_BYTES + 100
    )
    expect(inspectGalleryCover([pdf, svg, large])).toEqual({
      status: 'oversized',
      attachment: large,
      totalCount: 3
    })
  })

  it('prefers a valid image that appears after an oversized safe image', () => {
    const large = attachment(
      'att_large',
      'huge.png',
      'image/png',
      MAX_GALLERY_COVER_BYTES + 100
    )
    const small = attachment('att_small', 'small.bmp', 'image/bmp', 1024)
    expect(inspectGalleryCover([large, small])).toEqual({
      status: 'image',
      attachment: small,
      totalCount: 2
    })
  })

  it('reports non-image with the first non-image filename when no image exists', () => {
    const pdf = attachment('att_pdf', 'manual.pdf', 'application/pdf')
    const svg = attachment('att_svg', 'diagram.svg', 'image/svg+xml')
    expect(inspectGalleryCover([pdf, svg])).toEqual({
      status: 'non-image',
      attachment: null,
      totalCount: 2,
      nonImageFileName: 'manual.pdf'
    })
  })
})

describe('listSafeGalleryImages', () => {
  it('keeps safe raster images in order, filters SVG/PDF/non-image, and retains oversized images', () => {
    const png = attachment('att_png', 'cover.png', 'image/png', 1024)
    const svg = attachment('att_svg', 'diagram.svg', 'image/svg+xml', 512)
    const pdf = attachment('att_pdf', 'manual.pdf', 'application/pdf', 2048)
    const largeWebp = attachment(
      'att_large_webp',
      'huge.webp',
      'IMAGE/WEBP',
      MAX_GALLERY_COVER_BYTES + 1
    )
    const jpeg = attachment('att_jpeg', 'photo.jpeg', 'image/jpeg', 4096)
    const invalid = { attachmentId: 'att_invalid', fileName: 'bad.png', mimeType: 'image/png' }

    expect(
      listSafeGalleryImages([png, svg, pdf, largeWebp, invalid, jpeg])
    ).toEqual([png, largeWebp, jpeg])
  })

  it('returns an empty list for missing or malformed values', () => {
    expect(listSafeGalleryImages(null)).toEqual([])
    expect(listSafeGalleryImages(undefined)).toEqual([])
    expect(listSafeGalleryImages({})).toEqual([])
    expect(listSafeGalleryImages([svgOnly()])).toEqual([])
  })
})

function svgOnly(): AttachmentItemMetadata {
  return attachment('att_only_svg', 'diagram.svg', 'image/svg+xml', 100)
}
