import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { AttachmentItemMetadata } from '@shared/catalog/catalog-types'
import { MAX_GALLERY_COVER_BYTES } from '../query/gallery-view-model'
import { useImagePreviewStore } from './image-preview-store'
import { useWorkspaceStore } from './workspace-store'

const now = '2026-01-01T00:00:00.000Z'

function attachment(
  attachmentId: string,
  mimeType: string,
  sizeBytes = 1024
): AttachmentItemMetadata {
  return {
    attachmentId,
    fileName: `${attachmentId}.bin`,
    mimeType,
    sizeBytes,
    sha256: 'sha',
    createdAt: now
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('useImagePreviewStore', () => {
  it('filters to safe raster images, clamps the index and exposes navigation flags', () => {
    const preview = useImagePreviewStore()
    const png = attachment('att_png', 'image/png')
    const svg = attachment('att_svg', 'image/svg+xml')
    const pdf = attachment('att_pdf', 'application/pdf')
    const large = attachment(
      'att_large',
      'image/webp',
      MAX_GALLERY_COVER_BYTES + 1
    )

    preview.open([png, svg, pdf, large], 99, { title: '  封面记录  ' })
    expect(preview.visible).toBe(true)
    expect(preview.items.map((item) => item.attachmentId)).toEqual([
      'att_png',
      'att_large'
    ])
    expect(preview.currentIndex).toBe(1)
    expect(preview.currentItem?.attachmentId).toBe('att_large')
    expect(preview.title).toBe('封面记录')
    expect(preview.totalCount).toBe(2)
    expect(preview.hasPrev).toBe(true)
    expect(preview.hasNext).toBe(false)

    preview.prev()
    expect(preview.currentIndex).toBe(0)
    expect(preview.hasPrev).toBe(false)
    expect(preview.hasNext).toBe(true)
    preview.prev()
    expect(preview.currentIndex).toBe(0)
    preview.next()
    expect(preview.currentIndex).toBe(1)
    preview.next()
    expect(preview.currentIndex).toBe(1)
    preview.goTo(-5)
    expect(preview.currentIndex).toBe(0)
    preview.goTo(10)
    expect(preview.currentIndex).toBe(1)
    preview.goTo(Number.NaN)
    expect(preview.currentIndex).toBe(1)
  })

  it('returns early without opening when no safe image is present and supports negative index clamping', () => {
    const preview = useImagePreviewStore()
    preview.open([attachment('att_svg', 'image/svg+xml')], 0, { title: 'SVG' })
    expect(preview.visible).toBe(false)
    expect(preview.items).toEqual([])
    expect(preview.title).toBeNull()

    const png = attachment('att_png', 'image/png')
    preview.open([png], -3, { title: '   ' })
    expect(preview.visible).toBe(true)
    expect(preview.currentIndex).toBe(0)
    expect(preview.title).toBeNull()
    expect(preview.totalCount).toBe(1)
    expect(preview.hasPrev).toBe(false)
    expect(preview.hasNext).toBe(false)
  })

  it('closes and resets state, and closes automatically when the active Base changes', async () => {
    const preview = useImagePreviewStore()
    const workspace = useWorkspaceStore()
    workspace.activeBaseId = 'base_1'
    preview.open([attachment('att_png', 'image/png')], 0, { title: '记录' })
    expect(preview.visible).toBe(true)

    preview.close()
    expect(preview.visible).toBe(false)
    expect(preview.items).toEqual([])
    expect(preview.currentIndex).toBe(0)
    expect(preview.title).toBeNull()
    expect(preview.currentItem).toBeNull()

    preview.open([attachment('att_png', 'image/png')], 0, { title: '记录' })
    expect(preview.visible).toBe(true)
    workspace.activeBaseId = 'base_2'
    await nextTick()
    expect(preview.visible).toBe(false)
    expect(preview.items).toEqual([])
    expect(preview.currentIndex).toBe(0)
    expect(preview.title).toBeNull()
  })
})
