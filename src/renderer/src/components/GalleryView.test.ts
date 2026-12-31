// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type {
  AttachmentItemMetadata,
  CatalogField,
  FieldDefinition,
  FieldType
} from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'
import { MAX_GALLERY_COVER_BYTES } from '../query/gallery-view-model'
import { useImagePreviewStore } from '../stores/image-preview-store'
import {
  declarationsOf,
  findRuleBody,
  readRepoSource,
  scopedStyleOf
} from '../styles/style-rule-inspector.test-helper'
import GalleryView from './GalleryView.vue'

const now = '2026-01-01T00:00:00.000Z'

function field(
  fieldId: string,
  displayName: string,
  fieldType: FieldType,
  definition?: FieldDefinition,
  ordinal = 0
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
      (fieldType === 'single_select'
        ? {
            type: 'single_select',
            config: {
              options: [{ key: 'todo', label: '待处理', color: 'blue' }]
            },
            nullable: true,
            defaultValue: null
          }
        : {
            type: fieldType as Exclude<FieldType, 'single_select' | 'multi_select' | 'relation' | 'attachment'>,
            config: {},
            nullable: true,
            defaultValue: null
          }),
    createdAt: now,
    updatedAt: now
  }
}

const titleField = field('fld_title', '标题', 'short_text', undefined, 0)
const coverField = field(
  'fld_cover',
  '封面',
  'attachment',
  { type: 'attachment', config: {}, nullable: true, defaultValue: null },
  1
)
const statusField = field('fld_status', '状态', 'single_select', undefined, 2)
const notesField = field('fld_notes', '备注', 'long_text', undefined, 3)
const relationField = field(
  'fld_relation',
  '关联',
  'relation',
  {
    type: 'relation',
    config: {
      cardinality: 'SINGLE',
      targetTableId: 'tbl_links',
      labelFieldId: 'fld_link_name',
      onDelete: 'SET_NULL'
    },
    nullable: true,
    defaultValue: null
  },
  4
)
const fields = [titleField, coverField, statusField, notesField, relationField]

function attach(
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
    sha256: 'sha',
    createdAt: now
  }
}

function record(
  id: string,
  fieldsMap: Record<string, unknown>,
  expandedRelations?: DataRecord['expandedRelations']
): DataRecord {
  return {
    id,
    version: 1,
    fields: fieldsMap,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...(expandedRelations ? { expandedRelations } : {})
  }
}

const pngAttachment = attach('att_png', 'cover.png', 'image/png')
const webpAttachment = attach('att_webp', 'extra.webp', 'image/webp')
const pdfAttachment = attach('att_pdf', 'manual.pdf', 'application/pdf')
const largeAttachment = attach(
  'att_large',
  'huge.png',
  'image/png',
  MAX_GALLERY_COVER_BYTES + 1
)

const imageRecord = record('rec_image', {
  fld_title: '封面卡片',
  fld_cover: [pngAttachment, webpAttachment],
  fld_status: 'todo',
  fld_notes: '示例备注'
})
const pdfRecord = record('rec_pdf', {
  fld_title: '文档卡片',
  fld_cover: [pdfAttachment]
})
const largeRecord = record('rec_large', {
  fld_title: '大图卡片',
  fld_cover: [largeAttachment]
})
const emptyRecord = record('rec_empty', {
  fld_title: '空卡片',
  fld_cover: []
})
const relationRecord = record(
  'rec_relation',
  {
    fld_title: '关联卡片',
    fld_status: 'todo'
  },
  {
    fld_relation: [{ recordId: 'rec_linked', label: '关联项', deleted: false }]
  }
)

const defaultRecords = [imageRecord, pdfRecord, largeRecord, emptyRecord]
const lightboxRecord = record('rec_lightbox', {
  fld_title: '图片合集',
  fld_cover: [attach('att_lb_png', 'lb-cover.png', 'image/png'), pdfAttachment, largeAttachment]
})
const oversizedOnlyRecord = record('rec_oversized', {
  fld_title: '大图合集',
  fld_cover: [pdfAttachment, largeAttachment]
})

function coverReadResult(attachmentId: string, mimeType = 'image/png') {
  return {
    metadata: attach(attachmentId, `${attachmentId}.png`, mimeType, 1024),
    bytesBase64: btoa('img-bytes')
  }
}

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = []
  readonly observed = new Set<Element>()
  readonly observedCalls: Element[] = []
  readonly unobservedCalls: Element[] = []
  readonly options: IntersectionObserverInit | undefined
  private readonly callback: IntersectionObserverCallback

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = callback
    this.options = options
    MockIntersectionObserver.instances.push(this)
  }

  observe(element: Element): void {
    this.observed.add(element)
    this.observedCalls.push(element)
  }

  unobserve(element: Element): void {
    this.observed.delete(element)
    this.unobservedCalls.push(element)
  }

  disconnect(): void {
    this.observed.clear()
  }

  trigger(element: Element, isIntersecting = true): void {
    this.callback(
      [
        {
          target: element,
          isIntersecting,
          intersectionRatio: isIntersecting ? 1 : 0
        } as IntersectionObserverEntry
      ],
      this as unknown as IntersectionObserver
    )
  }
}

const mounted: VueWrapper[] = []
let urlCounter = 0
const originalCreateObjectUrl = URL.createObjectURL
const originalRevokeObjectUrl = URL.revokeObjectURL
const originalIntersectionObserver = globalThis.IntersectionObserver

function installUrlMocks() {
  URL.createObjectURL = vi.fn(() => `blob:gallery-${++urlCounter}`) as unknown as typeof URL.createObjectURL
  URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL
}

function mountGallery(overrides: Record<string, unknown> = {}) {
  const wrapper = mount(GalleryView, {
    attachTo: document.body,
    props: {
      fields,
      records: defaultRecords,
      totalCount: defaultRecords.length,
      galleryConfig: { coverFieldId: coverField.fieldId },
      contextKey: 'base_1|tbl_1||fld_cover|0|100',
      readAttachmentBytes: vi.fn(async (attachmentId: string) =>
        coverReadResult(attachmentId)
      ),
      ...overrides
    }
  })
  mounted.push(wrapper)
  return wrapper
}

function observerInstance(): MockIntersectionObserver {
  const instance = MockIntersectionObserver.instances.at(-1)
  if (!instance) {
    throw new Error('intersection observer was not created')
  }
  return instance
}

function card(wrapper: VueWrapper, recordId: string) {
  return wrapper.find(`.gallery-card[data-record-id="${recordId}"]`)
}

interface GalleryDebugState {
  cardElements: number
  refCallbacks: number
  observedElements: number
  visibleRecordIds: string[]
  coverStates: number
  cachedCovers: number
  pinnedCovers: number
}

function debugState(wrapper: VueWrapper): GalleryDebugState {
  const vm = wrapper.vm as unknown as {
    galleryTestDebugState: () => GalleryDebugState
  }
  return vm.galleryTestDebugState()
}

async function settle(): Promise<void> {
  await nextTick()
  await flushPromises()
}

function bodyMenu(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.gallery-card-menu')
}

function menuItem(index: number): HTMLButtonElement {
  const menu = bodyMenu()
  if (!menu) {
    throw new Error('menu not found')
  }
  const item = menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[index]
  if (!item) {
    throw new Error(`menu item ${index} not found`)
  }
  return item
}

function dispatchMenuKey(key: string): void {
  const menu = bodyMenu()
  if (!menu) {
    throw new Error('menu not found')
  }
  menu.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  )
}

beforeEach(() => {
  setActivePinia(createPinia())
  urlCounter = 0
  installUrlMocks()
  MockIntersectionObserver.instances = []
  globalThis.IntersectionObserver =
    MockIntersectionObserver as unknown as typeof IntersectionObserver
})

afterEach(() => {
  vi.useRealTimers()
  for (const wrapper of mounted.splice(0)) {
    wrapper.unmount()
  }
  document.body.innerHTML = ''
  document.body.removeAttribute('style')
  URL.createObjectURL = originalCreateObjectUrl
  URL.revokeObjectURL = originalRevokeObjectUrl
  globalThis.IntersectionObserver = originalIntersectionObserver
  vi.restoreAllMocks()
})

describe('GalleryView layout and placeholder states', () => {
  it('renders the responsive card grid for the configured card size and cleaner placeholders', () => {
    const wrapper = mountGallery({
      galleryConfig: {
        coverFieldId: coverField.fieldId,
        coverFit: 'contain',
        cardSize: 'large'
      }
    })
    const grid = wrapper.find('.gallery-grid')
    expect(grid.attributes('data-card-size')).toBe('large')
    expect(grid.findAll('.gallery-card')).toHaveLength(4)
    expect(card(wrapper, 'rec_image').find('.gallery-card-title').text()).toBe('封面卡片')
    expect(card(wrapper, 'rec_image').find('.gallery-cover').classes()).toContain('fit-contain')
    expect(card(wrapper, 'rec_image').attributes('data-cover-state')).toBe('image')
    expect(card(wrapper, 'rec_pdf').attributes('data-cover-state')).toBe('non-image')
    expect(card(wrapper, 'rec_pdf').find('.gallery-cover-placeholder').text()).toBe(
      '非图片文件'
    )
    expect(card(wrapper, 'rec_pdf').find('.gallery-cover-placeholder').attributes('title')).toBe(
      'manual.pdf'
    )
    expect(card(wrapper, 'rec_large').find('.gallery-cover-placeholder').text()).toBe(
      '图片较大 · 点详情查看'
    )
    expect(card(wrapper, 'rec_empty').find('.gallery-cover-placeholder').text()).toBe(
      '暂无封面'
    )
    expect(card(wrapper, 'rec_empty').attributes('data-cover-state')).toBe('empty')
    wrapper.unmount()

    const compactWrapper = mountGallery({ galleryConfig: { cardSize: 'compact' } })
    expect(compactWrapper.find('.gallery-grid').attributes('data-card-size')).toBe('compact')
    expect(compactWrapper.find('.gallery-cover').exists()).toBe(false)
    const compactCard = compactWrapper.find('[data-record-id="rec_image"]')
    expect(compactCard.find('.gallery-card-body').exists()).toBe(true)
    expect(compactCard.find('.gallery-card-title').text()).toBe('封面卡片')
    expect(compactCard.find('.gallery-card-fields').exists()).toBe(true)
    expect(compactCard.find('.gallery-cover-zoom-btn').exists()).toBe(false)
    compactWrapper.unmount()
  })

  it('does not render .gallery-cover when the table has no attachment fields or 无封面 is selected', () => {
    const noAttachmentWrapper = mountGallery({
      fields: [titleField, statusField, notesField],
      galleryConfig: { cardSize: 'medium' }
    })
    expect(noAttachmentWrapper.findAll('.gallery-card')).toHaveLength(4)
    expect(noAttachmentWrapper.find('.gallery-cover').exists()).toBe(false)
    expect(noAttachmentWrapper.findAll('.gallery-card-body')).toHaveLength(4)
    expect(
      noAttachmentWrapper.find('[data-record-id="rec_image"] .gallery-card-title').text()
    ).toBe('封面卡片')
    expect(noAttachmentWrapper.find('.gallery-cover-zoom-btn').exists()).toBe(false)
    noAttachmentWrapper.unmount()

    const noCoverWrapper = mountGallery({
      galleryConfig: { coverFieldId: undefined }
    })
    expect(noCoverWrapper.find('.gallery-cover').exists()).toBe(false)
    expect(noCoverWrapper.findAll('.gallery-card-body')).toHaveLength(4)
    noCoverWrapper.unmount()
  })

  it('declares the compact, medium and large minmax widths and cover-fit object-fit rules', () => {
    const source = readRepoSource('src/renderer/src/components/GalleryView.vue')
    const style = scopedStyleOf(source, 'GalleryView.vue')
    expect(findRuleBody(style, ".gallery-grid[data-card-size='compact']")).toContain(
      'minmax(210px, 1fr)'
    )
    expect(findRuleBody(style, ".gallery-grid[data-card-size='medium']")).toContain(
      'minmax(268px, 1fr)'
    )
    expect(findRuleBody(style, ".gallery-grid[data-card-size='large']")).toContain(
      'minmax(340px, 1fr)'
    )
    expect(
      declarationsOf(findRuleBody(style, '.gallery-cover-image.fit-cover')).get('object-fit')
    ).toBe('cover')
    expect(
      declarationsOf(findRuleBody(style, '.gallery-cover-image.fit-contain')).get('object-fit')
    ).toBe('contain')
    expect(findRuleBody(style, '.gallery-cover-zoom-btn')).toContain('position: absolute')
    expect(
      declarationsOf(findRuleBody(style, '.gallery-card:hover .gallery-cover-zoom-btn')).get(
        'opacity'
      )
    ).toBe('1')
    const selectedRule = findRuleBody(style, ".gallery-card[data-selected='true']")
    expect(selectedRule).toContain('var(--primary)')
    expect(selectedRule).toContain('var(--card)')
    expect(selectedRule).toContain('color-mix(')
    expect(findRuleBody(style, '.gallery-card:focus-visible')).toContain(
      'var(--jt-focus-ring)'
    )
  })
})

describe('GalleryView lazy cover loading', () => {
  it('waits for IntersectionObserver visibility, shows a skeleton, then renders the cover', async () => {
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      coverReadResult(attachmentId)
    )
    const wrapper = mountGallery({
      readAttachmentBytes,
      galleryConfig: { coverFieldId: coverField.fieldId, coverFit: 'contain' }
    })
    const observer = observerInstance()
    expect(observer.options).toMatchObject({ rootMargin: '160px' })
    const observedElements = [...observer.observed]
    expect(observedElements).toHaveLength(1)
    expect(readAttachmentBytes).not.toHaveBeenCalled()

    const coverElement = card(wrapper, 'rec_image').find('.gallery-cover').element
    observer.trigger(coverElement, false)
    await settle()
    expect(readAttachmentBytes).not.toHaveBeenCalled()
    expect(card(wrapper, 'rec_image').find('.gallery-cover-skeleton').classes()).not.toContain(
      'pulsing'
    )

    observer.trigger(coverElement, true)
    await nextTick()
    expect(readAttachmentBytes).toHaveBeenCalledWith(pngAttachment.attachmentId)
    expect(card(wrapper, 'rec_image').find('.gallery-cover-skeleton').classes()).toContain(
      'pulsing'
    )

    await flushPromises()
    const image = card(wrapper, 'rec_image').find('.gallery-cover-image')
    expect(image.exists()).toBe(true)
    expect(image.attributes('src')).toBe('blob:gallery-1')
    expect(image.classes()).toContain('fit-contain')
    expect(card(wrapper, 'rec_image').find('.gallery-cover-count').text()).toBe('+1')
    expect(wrapper.findAll('.gallery-cover-skeleton')).toHaveLength(0)
    wrapper.unmount()
  })

  it('falls back to immediate loading when IntersectionObserver is unavailable', async () => {
    globalThis.IntersectionObserver =
      undefined as unknown as typeof IntersectionObserver
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      coverReadResult(attachmentId)
    )
    const wrapper = mountGallery({ readAttachmentBytes })
    await settle()
    expect(readAttachmentBytes).toHaveBeenCalledTimes(1)
    expect(readAttachmentBytes).toHaveBeenCalledWith(pngAttachment.attachmentId)
    expect(card(wrapper, 'rec_image').find('.gallery-cover-image').attributes('src')).toBe(
      'blob:gallery-1'
    )
    wrapper.unmount()
  })

  it('shows a failed-cover placeholder when loading fails or the loader rejects unsafe data', async () => {
    const readAttachmentBytes = vi.fn(async () => {
      throw new Error('read failed')
    })
    const wrapper = mountGallery({ readAttachmentBytes })
    const observer = observerInstance()
    observer.trigger(card(wrapper, 'rec_image').find('.gallery-cover').element, true)
    await settle()
    expect(card(wrapper, 'rec_image').find('.gallery-cover-placeholder').text()).toBe(
      '封面加载失败'
    )
    expect(card(wrapper, 'rec_image').find('.gallery-cover-placeholder').classes()).toContain(
      'state-failed'
    )
    wrapper.unmount()
  })
})

describe('GalleryView title-only cards', () => {
  it('renders title-only cards when cardFieldIds is explicitly empty', () => {
    const titleOnlyWrapper = mountGallery({
      galleryConfig: { coverFieldId: coverField.fieldId, cardFieldIds: [] }
    })
    expect(titleOnlyWrapper.findAll('.gallery-card')).toHaveLength(4)
    expect(titleOnlyWrapper.findAll('.gallery-card-fields')).toHaveLength(0)
    expect(titleOnlyWrapper.findAll('.gallery-card-title')).toHaveLength(4)
    titleOnlyWrapper.unmount()

    const autoWrapper = mountGallery({
      galleryConfig: { coverFieldId: coverField.fieldId }
    })
    expect(autoWrapper.find('[data-record-id="rec_image"] .gallery-card-fields').exists()).toBe(
      true
    )
    expect(
      autoWrapper.findAll('[data-record-id="rec_image"] .gallery-card-field').length
    ).toBeGreaterThan(0)
    autoWrapper.unmount()
  })
})

describe('GalleryView cover visibility, LRU pinning and cleanup', () => {
  function bulkImageRecords(count: number): DataRecord[] {
    return Array.from({ length: count }, (_, index) => {
      const attachmentId = `att_bulk_${index}`
      return record(`rec_bulk_${index}`, {
        fld_title: `批量卡片 ${index}`,
        fld_cover: [attach(attachmentId, `cover-${index}.png`, 'image/png')]
      })
    })
  }

  it('pins only intersecting covers, evicts offscreen blobs above 80 and reloads on re-entry', async () => {
    const total = 90
    const bulkRecords = bulkImageRecords(total)
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      coverReadResult(attachmentId)
    )
    const wrapper = mountGallery({
      records: bulkRecords,
      totalCount: total,
      readAttachmentBytes
    })
    const observer = observerInstance()
    const elements = bulkRecords.map(
      (bulkRecord) => card(wrapper, bulkRecord.id).find('.gallery-cover').element
    )
    const createObjectUrl = URL.createObjectURL as unknown as ReturnType<typeof vi.fn>
    const revokeObjectUrl = URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>
    const revokedWhileRendered: string[] = []
    revokeObjectUrl.mockImplementation((url: string) => {
      const rendered = Array.from(
        document.querySelectorAll<HTMLImageElement>('img.gallery-cover-image')
      )
      if (rendered.some((image) => image.getAttribute('src') === url)) {
        revokedWhileRendered.push(url)
      }
    })

    for (let index = 0; index < total; index += 1) {
      if (index > 0) {
        observer.trigger(elements[index - 1] as Element, false)
      }
      observer.trigger(elements[index] as Element, true)
      await settle()
    }

    expect(readAttachmentBytes).toHaveBeenCalledTimes(total)
    expect(createObjectUrl.mock.results).toHaveLength(total)
    expect(revokeObjectUrl.mock.calls).toHaveLength(total - 80)
    const createdUrls = createObjectUrl.mock.results.map(
      (result) => result.value as string
    )
    const retainedUrls = new Set(createdUrls)
    for (const call of revokeObjectUrl.mock.calls) {
      retainedUrls.delete(call[0] as string)
    }
    expect(retainedUrls.size).toBe(80)
    expect(retainedUrls.size).toBeLessThanOrEqual(80)

    const afterScroll = debugState(wrapper)
    expect(afterScroll.cachedCovers).toBe(80)
    expect(afterScroll.pinnedCovers).toBe(1)
    expect(afterScroll.visibleRecordIds).toEqual([bulkRecords[total - 1]!.id])
    expect(wrapper.findAll('img.gallery-cover-image')).toHaveLength(1)
    expect(
      card(wrapper, bulkRecords[total - 1]!.id).find('img.gallery-cover-image').exists()
    ).toBe(true)
    expect(card(wrapper, bulkRecords[0]!.id).find('img.gallery-cover-image').exists()).toBe(
      false
    )

    // Leaving the viewport drops the rendered img reference and releases the pin.
    observer.trigger(elements[total - 1] as Element, false)
    await settle()
    expect(wrapper.findAll('img.gallery-cover-image')).toHaveLength(0)
    expect(
      card(wrapper, bulkRecords[total - 1]!.id).find('img.gallery-cover-image').exists()
    ).toBe(false)
    const afterExit = debugState(wrapper)
    expect(afterExit.pinnedCovers).toBe(0)
    expect(afterExit.visibleRecordIds).toEqual([])

    // Re-entering an evicted card re-pins it and reloads a fresh Blob URL cleanly.
    observer.trigger(elements[0] as Element, true)
    await settle()
    expect(readAttachmentBytes).toHaveBeenCalledTimes(total + 1)
    expect(readAttachmentBytes).toHaveBeenLastCalledWith('att_bulk_0')
    expect(createObjectUrl.mock.results).toHaveLength(total + 1)
    const freshUrl = createObjectUrl.mock.results.at(-1)?.value as string
    expect(freshUrl).not.toBe(createdUrls[0])
    const reenteredImage = card(wrapper, bulkRecords[0]!.id).find(
      'img.gallery-cover-image'
    )
    expect(reenteredImage.exists()).toBe(true)
    expect(reenteredImage.attributes('src')).toBe(freshUrl)
    expect(debugState(wrapper).pinnedCovers).toBe(1)
    expect(debugState(wrapper).cachedCovers).toBe(80)
    expect(revokeObjectUrl.mock.calls.length).toBeGreaterThanOrEqual(total - 80 + 1)
    expect(revokedWhileRendered).toEqual([])
  })

  it('prunes ref callbacks, observations, visibility and cover states across pagination', async () => {
    const pageSize = 4
    const pageRecords = (page: number): DataRecord[] =>
      Array.from({ length: pageSize }, (_, index) => {
        const attachmentId = `att_page_${page}_${index}`
        return record(`rec_page_${page}_${index}`, {
          fld_title: `第 ${page} 页 ${index}`,
          fld_cover: [attach(attachmentId, `p${page}-${index}.png`, 'image/png')]
        })
      })
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      coverReadResult(attachmentId)
    )
    let currentRecords = pageRecords(0)
    const wrapper = mountGallery({
      records: currentRecords,
      totalCount: pageSize,
      readAttachmentBytes
    })
    const observer = observerInstance()
    let state = debugState(wrapper)
    expect(state.cardElements).toBe(pageSize)
    expect(state.refCallbacks).toBe(pageSize)
    expect(state.observedElements).toBe(pageSize)

    const firstElement = card(wrapper, currentRecords[0]!.id).find('.gallery-cover').element
    observer.trigger(firstElement, true)
    await settle()
    state = debugState(wrapper)
    expect(state.coverStates).toBe(1)
    expect(state.visibleRecordIds).toEqual([currentRecords[0]!.id])
    expect(
      card(wrapper, currentRecords[0]!.id).find('img.gallery-cover-image').exists()
    ).toBe(true)

    let previousObserved = new Set(observer.observed)
    for (let page = 1; page <= 4; page += 1) {
      currentRecords = pageRecords(page)
      await wrapper.setProps({ records: currentRecords, totalCount: pageSize })
      await settle()

      for (const oldElement of previousObserved) {
        expect(observer.observed.has(oldElement)).toBe(false)
      }
      state = debugState(wrapper)
      expect(state.cardElements).toBe(pageSize)
      expect(state.refCallbacks).toBe(pageSize)
      expect(state.observedElements).toBe(pageSize)
      expect(state.visibleRecordIds).toEqual([])
      expect(state.coverStates).toBe(0)
      expect(observer.observed.size).toBe(pageSize)
      previousObserved = new Set(observer.observed)
    }
    expect(observer.unobservedCalls.length).toBeGreaterThanOrEqual(pageSize * 4)

    const lastElement = card(wrapper, currentRecords[0]!.id).find('.gallery-cover').element
    observer.trigger(lastElement, true)
    await settle()
    expect(debugState(wrapper).coverStates).toBe(1)
    const revokeObjectUrl = URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>
    const revokeBeforeUnmount = revokeObjectUrl.mock.calls.length
    wrapper.unmount()
    expect(observer.observed.size).toBe(0)
    expect(revokeObjectUrl.mock.calls.length).toBeGreaterThan(revokeBeforeUnmount)
  })
})

describe('GalleryView card interaction and menu', () => {
  it('opens record details from card click and Enter/Space while isolating nested controls', async () => {
    const wrapper = mountGallery({
      records: [relationRecord],
      galleryConfig: {
        coverFieldId: coverField.fieldId,
        cardFieldIds: [relationField.fieldId, statusField.fieldId]
      }
    })
    const cardElement = card(wrapper, 'rec_relation')

    await cardElement.trigger('click')
    expect(wrapper.emitted('open-record')).toHaveLength(1)
    expect(wrapper.emitted('open-record')?.[0]).toEqual([relationRecord])

    await cardElement.trigger('keydown', { key: 'Enter' })
    await cardElement.trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('open-record')).toHaveLength(3)

    const chip = cardElement.find('.gallery-relation-chip')
    await chip.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('open-record')).toHaveLength(3)
    expect(wrapper.emitted('open-linked-record')).toBeUndefined()

    const menuButton = cardElement.find('.gallery-card-menu-button')
    await menuButton.trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('open-record')).toHaveLength(3)

    await chip.trigger('click')
    expect(wrapper.emitted('open-record')).toHaveLength(3)
    expect(wrapper.emitted('open-linked-record')).toHaveLength(1)
    expect(wrapper.emitted('open-linked-record')?.[0]).toEqual([
      {
        targetTableId: 'tbl_links',
        targetRecordId: 'rec_linked',
        sourceRecord: relationRecord
      }
    ])
    wrapper.unmount()
  })

  it('teleports the card menu, clamps to the viewport, scrolls internally and manages keyboard focus', async () => {
    const wrapper = mountGallery()
    const trigger = card(wrapper, 'rec_image').find('.gallery-card-menu-button')
    expect(trigger.attributes('aria-haspopup')).toBe('menu')
    vi.spyOn(trigger.element as HTMLElement, 'getBoundingClientRect').mockReturnValue({
      x: 1000,
      y: 700,
      width: 20,
      height: 20,
      top: 700,
      left: 1000,
      right: 1030,
      bottom: 720,
      toJSON: () => ({})
    } as DOMRect)

    await trigger.trigger('click')
    await settle()
    const menu = bodyMenu()
    expect(menu).not.toBeNull()
    expect(menu?.getAttribute('role')).toBe('menu')
    expect(menu?.style.top).toBe('564px')
    expect(menu?.style.left).toBe('840px')
    expect(menu?.style.maxHeight).toBe('752px')
    expect(menu?.style.overflowY).toBe('auto')
    const items = Array.from(
      menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []
    )
    expect(items.map((item) => item.textContent?.trim())).toEqual([
      '查看详情',
      '复制记录',
      '删除记录'
    ])
    expect(document.activeElement).toBe(items[0])

    dispatchMenuKey('ArrowDown')
    expect(document.activeElement).toBe(items[1])
    dispatchMenuKey('End')
    expect(document.activeElement).toBe(items[2])
    dispatchMenuKey('ArrowDown')
    expect(document.activeElement).toBe(items[0])
    dispatchMenuKey('ArrowUp')
    expect(document.activeElement).toBe(items[2])
    dispatchMenuKey('Home')
    expect(document.activeElement).toBe(items[0])

    // Internal menu scrolling stays open; resizing or outside interaction dismisses it.
    menu?.dispatchEvent(new Event('scroll', { bubbles: true }))
    await nextTick()
    expect(bodyMenu()).not.toBeNull()
    window.dispatchEvent(new Event('resize'))
    await nextTick()
    expect(bodyMenu()).toBeNull()

    await trigger.trigger('click')
    await settle()
    expect(bodyMenu()).not.toBeNull()
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    await nextTick()
    expect(bodyMenu()).toBeNull()

    await trigger.trigger('click')
    await settle()
    window.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(bodyMenu()).toBeNull()

    await trigger.trigger('click')
    await settle()
    dispatchMenuKey('Escape')
    await nextTick()
    expect(bodyMenu()).toBeNull()
    expect(document.activeElement).toBe(trigger.element)

    await trigger.trigger('click')
    await settle()
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    )
    await nextTick()
    expect(bodyMenu()).toBeNull()
    expect(document.activeElement).toBe(trigger.element)

    // A context change closes the open menu.
    await trigger.trigger('click')
    await settle()
    expect(bodyMenu()).not.toBeNull()
    await wrapper.setProps({ contextKey: 'base_1|tbl_1||fld_cover|100|100' })
    await settle()
    expect(bodyMenu()).toBeNull()
    wrapper.unmount()
  })

  it('emits duplicate, delete and open-details actions from the teleported menu', async () => {
    const wrapper = mountGallery()
    const trigger = card(wrapper, 'rec_image').find('.gallery-card-menu-button')

    await trigger.trigger('click')
    await settle()
    menuItem(0).click()
    await settle()
    expect(wrapper.emitted('open-record')).toHaveLength(1)
    expect(bodyMenu()).toBeNull()

    await trigger.trigger('click')
    await settle()
    menuItem(1).click()
    await settle()
    expect(wrapper.emitted('duplicate-record')).toHaveLength(1)
    expect(wrapper.emitted('duplicate-record')?.[0]).toEqual([imageRecord])
    expect(bodyMenu()).toBeNull()

    await trigger.trigger('click')
    await settle()
    menuItem(2).click()
    await settle()
    expect(wrapper.emitted('delete-record')).toHaveLength(1)
    expect(wrapper.emitted('delete-record')?.[0]).toEqual([imageRecord])
    expect(bodyMenu()).toBeNull()
    wrapper.unmount()
  })
})

describe('GalleryView empty states', () => {
  it('shows an empty-table state with a create CTA', async () => {
    const wrapper = mountGallery({ records: [], totalCount: 0 })
    expect(wrapper.find('.gallery-grid').exists()).toBe(false)
    expect(wrapper.find('.gallery-empty-title').text()).toBe('还没有记录')
    const button = wrapper.find('.gallery-empty-action')
    expect(button.text()).toBe('+ 新建记录')
    await button.trigger('click')
    expect(wrapper.emitted('create-record')).toHaveLength(1)
    wrapper.unmount()
  })

  it('shows a filtered-empty state and disables creation while saving', async () => {
    const wrapper = mountGallery({
      records: [],
      totalCount: 0,
      hasActiveFilter: true,
      saving: true
    })
    expect(wrapper.find('.gallery-empty-title').text()).toBe('没有匹配的记录')
    expect(wrapper.find('.gallery-empty-action').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})

describe('GalleryView lightbox entry points', () => {
  it('opens the lightbox from the zoom button and cover double-click without emitting open-record', async () => {
    const wrapper = mountGallery({
      records: [lightboxRecord, oversizedOnlyRecord],
      galleryConfig: { coverFieldId: coverField.fieldId }
    })
    const preview = useImagePreviewStore()

    const lightboxCard = card(wrapper, 'rec_lightbox')
    await lightboxCard.find('.gallery-card-title').trigger('click')
    expect(wrapper.emitted('open-record')).toHaveLength(1)
    expect(wrapper.emitted('open-record')?.[0]).toEqual([lightboxRecord])
    expect(preview.visible).toBe(false)

    await lightboxCard.find('.gallery-cover').trigger('dblclick')
    expect(preview.visible).toBe(true)
    expect(preview.items.map((item) => item.attachmentId)).toEqual([
      'att_lb_png',
      largeAttachment.attachmentId
    ])
    expect(preview.currentIndex).toBe(0)
    expect(preview.title).toBe('图片合集')
    expect(wrapper.emitted('open-record')).toHaveLength(1)
    preview.close()

    const zoomButton = lightboxCard.find('.gallery-cover-zoom-btn')
    expect(zoomButton.exists()).toBe(true)
    expect(zoomButton.attributes('type')).toBe('button')
    expect(zoomButton.attributes('aria-label')).toBe('查看大图')
    await zoomButton.trigger('click')
    expect(preview.visible).toBe(true)
    expect(preview.items.map((item) => item.attachmentId)).toEqual([
      'att_lb_png',
      largeAttachment.attachmentId
    ])
    expect(preview.title).toBe('图片合集')
    expect(wrapper.emitted('open-record')).toHaveLength(1)
    await zoomButton.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('open-record')).toHaveLength(1)
    preview.close()

    const oversizedCard = card(wrapper, 'rec_oversized')
    const oversizedZoom = oversizedCard.find('.gallery-cover-zoom-btn')
    expect(oversizedZoom.exists()).toBe(true)
    await oversizedZoom.trigger('click')
    expect(preview.visible).toBe(true)
    expect(preview.items.map((item) => item.attachmentId)).toEqual([
      largeAttachment.attachmentId
    ])
    expect(preview.title).toBe('大图合集')
    expect(wrapper.emitted('open-record')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('GalleryView cover click/double-click disambiguation', () => {
  it('never emits open-record for native click(detail 1) -> click(detail 2) -> dblclick on a previewable cover', async () => {
    vi.useFakeTimers()
    const wrapper = mountGallery({
      records: [lightboxRecord],
      galleryConfig: { coverFieldId: coverField.fieldId }
    })
    const preview = useImagePreviewStore()
    const cover = card(wrapper, 'rec_lightbox').find('.gallery-cover')

    await cover.trigger('click', { detail: 1 })
    await cover.trigger('click', { detail: 2 })
    await cover.trigger('dblclick')
    expect(preview.visible).toBe(true)

    vi.advanceTimersByTime(1000)
    await nextTick()
    expect(wrapper.emitted('open-record')).toBeUndefined()
    wrapper.unmount()
  })

  it('opens record details after the 220ms delay for a single previewable cover click', async () => {
    vi.useFakeTimers()
    const wrapper = mountGallery({
      records: [lightboxRecord],
      galleryConfig: { coverFieldId: coverField.fieldId }
    })
    const preview = useImagePreviewStore()
    const cover = card(wrapper, 'rec_lightbox').find('.gallery-cover')

    await cover.trigger('click', { detail: 1 })
    expect(wrapper.emitted('open-record')).toBeUndefined()
    vi.advanceTimersByTime(219)
    await nextTick()
    expect(wrapper.emitted('open-record')).toBeUndefined()
    vi.advanceTimersByTime(1)
    await nextTick()
    expect(wrapper.emitted('open-record')).toHaveLength(1)
    expect(wrapper.emitted('open-record')?.[0]).toEqual([lightboxRecord])
    expect(preview.visible).toBe(false)
    wrapper.unmount()
  })

  it('opens record details immediately for card body and non-previewable cover clicks', async () => {
    const wrapper = mountGallery({
      records: [lightboxRecord, pdfRecord],
      galleryConfig: { coverFieldId: coverField.fieldId }
    })
    const preview = useImagePreviewStore()

    await card(wrapper, 'rec_lightbox').find('.gallery-card-title').trigger('click')
    expect(wrapper.emitted('open-record')).toHaveLength(1)
    expect(wrapper.emitted('open-record')?.[0]).toEqual([lightboxRecord])

    await card(wrapper, 'rec_pdf')
      .find('.gallery-cover')
      .trigger('click', { detail: 1 })
    expect(wrapper.emitted('open-record')).toHaveLength(2)
    expect(wrapper.emitted('open-record')?.[1]).toEqual([pdfRecord])
    expect(preview.visible).toBe(false)
    wrapper.unmount()
  })

  it('clears pending cover-click timers on context changes, cover field changes, record removal and unmount', async () => {
    vi.useFakeTimers()
    const wrapper = mountGallery({
      records: [lightboxRecord],
      galleryConfig: { coverFieldId: coverField.fieldId }
    })
    const cover = () => card(wrapper, 'rec_lightbox').find('.gallery-cover')

    await cover().trigger('click', { detail: 1 })
    await wrapper.setProps({ contextKey: 'next-context' })
    vi.advanceTimersByTime(500)
    await nextTick()
    expect(wrapper.emitted('open-record')).toBeUndefined()

    await cover().trigger('click', { detail: 1 })
    await wrapper.setProps({
      galleryConfig: { coverFieldId: undefined }
    })
    vi.advanceTimersByTime(500)
    await nextTick()
    expect(wrapper.emitted('open-record')).toBeUndefined()

    await wrapper.setProps({
      galleryConfig: { coverFieldId: coverField.fieldId }
    })
    await cover().trigger('click', { detail: 1 })
    await wrapper.setProps({ records: [] })
    vi.advanceTimersByTime(500)
    await nextTick()
    expect(wrapper.emitted('open-record')).toBeUndefined()

    await wrapper.setProps({ records: [lightboxRecord] })
    await cover().trigger('click', { detail: 1 })
    wrapper.unmount()
    vi.advanceTimersByTime(500)
    expect(wrapper.emitted('open-record')).toBeUndefined()
  })
})

describe('GalleryView cover visibility toggling and selection highlight', () => {
  it('unmounts .gallery-cover, clears pins and revokes cached covers when coverFieldId toggles to undefined', async () => {
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      coverReadResult(attachmentId)
    )
    const wrapper = mountGallery({
      readAttachmentBytes,
      galleryConfig: { coverFieldId: coverField.fieldId }
    })
    const observer = observerInstance()
    observer.trigger(card(wrapper, 'rec_image').find('.gallery-cover').element, true)
    await settle()
    expect(card(wrapper, 'rec_image').find('img.gallery-cover-image').exists()).toBe(true)
    expect(debugState(wrapper).pinnedCovers).toBe(1)
    const revokeMock = URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>

    await wrapper.setProps({ galleryConfig: { coverFieldId: undefined } })
    await settle()

    expect(wrapper.find('.gallery-cover').exists()).toBe(false)
    expect(wrapper.findAll('.gallery-card')).toHaveLength(4)
    expect(wrapper.findAll('.gallery-card-body')).toHaveLength(4)
    expect(wrapper.find('img.gallery-cover-image').exists()).toBe(false)
    expect(debugState(wrapper).pinnedCovers).toBe(0)
    expect(debugState(wrapper).visibleRecordIds).toEqual([])
    expect(debugState(wrapper).coverStates).toBe(0)
    expect(debugState(wrapper).cardElements).toBe(0)
    expect(debugState(wrapper).refCallbacks).toBe(0)
    expect(debugState(wrapper).observedElements).toBe(0)
    expect(revokeMock).toHaveBeenCalledWith('blob:gallery-1')
    wrapper.unmount()
  })

  it('cancels pending cover reads and releases pins when switching to 无封面', async () => {
    let resolveRead!: (value: ReturnType<typeof coverReadResult>) => void
    const pendingRead = new Promise<ReturnType<typeof coverReadResult>>((resolve) => {
      resolveRead = resolve
    })
    const readAttachmentBytes = vi.fn(() => pendingRead)
    const wrapper = mountGallery({
      readAttachmentBytes,
      galleryConfig: { coverFieldId: coverField.fieldId }
    })
    const observer = observerInstance()
    observer.trigger(card(wrapper, 'rec_image').find('.gallery-cover').element, true)
    await nextTick()
    expect(debugState(wrapper).pinnedCovers).toBe(1)

    await wrapper.setProps({ galleryConfig: { coverFieldId: undefined } })
    await settle()
    expect(wrapper.find('.gallery-cover').exists()).toBe(false)
    expect(debugState(wrapper).pinnedCovers).toBe(0)
    expect(debugState(wrapper).coverStates).toBe(0)
    expect(debugState(wrapper).cardElements).toBe(0)
    expect(debugState(wrapper).refCallbacks).toBe(0)
    expect(debugState(wrapper).observedElements).toBe(0)

    resolveRead(coverReadResult(pngAttachment.attachmentId))
    await settle()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(wrapper.find('img.gallery-cover-image').exists()).toBe(false)
    expect(debugState(wrapper).coverStates).toBe(0)
    wrapper.unmount()
  })

  it('switches data-selected and aria-current with selectedRecordId and clears when deselected', async () => {
    const wrapper = mountGallery({ selectedRecordId: 'rec_pdf' })
    const imageCard = () => card(wrapper, 'rec_image')
    const pdfCard = () => card(wrapper, 'rec_pdf')
    const largeCard = () => card(wrapper, 'rec_large')

    expect(imageCard().attributes('data-selected')).toBe('false')
    expect(imageCard().attributes('aria-current')).toBeUndefined()
    expect(pdfCard().attributes('data-selected')).toBe('true')
    expect(pdfCard().attributes('aria-current')).toBe('true')
    expect(largeCard().attributes('data-selected')).toBe('false')

    await wrapper.setProps({ selectedRecordId: 'rec_large' })
    await nextTick()
    expect(pdfCard().attributes('data-selected')).toBe('false')
    expect(pdfCard().attributes('aria-current')).toBeUndefined()
    expect(largeCard().attributes('data-selected')).toBe('true')
    expect(largeCard().attributes('aria-current')).toBe('true')
    expect(wrapper.findAll(".gallery-card[data-selected='true']")).toHaveLength(1)

    await wrapper.setProps({ selectedRecordId: null })
    await nextTick()
    expect(wrapper.findAll(".gallery-card[data-selected='true']")).toHaveLength(0)
    expect(wrapper.findAll('.gallery-card[aria-current="true"]')).toHaveLength(0)
    wrapper.unmount()
  })

  it('keeps a rapidly re-enabled cover loaded and revokes only the old URL in observer mode', async () => {
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      coverReadResult(attachmentId)
    )
    const wrapper = mountGallery({
      readAttachmentBytes,
      galleryConfig: { coverFieldId: coverField.fieldId }
    })
    const firstObserver = observerInstance()
    firstObserver.trigger(card(wrapper, 'rec_image').find('.gallery-cover').element, true)
    await settle()
    expect(
      card(wrapper, 'rec_image').find('img.gallery-cover-image').attributes('src')
    ).toBe('blob:gallery-1')
    const revokeMock = URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>

    await wrapper.setProps({ galleryConfig: { coverFieldId: undefined } })
    await wrapper.setProps({ galleryConfig: { coverFieldId: coverField.fieldId } })
    await settle()

    expect(wrapper.find('.gallery-cover').exists()).toBe(true)
    const secondObserver = observerInstance()
    expect(secondObserver).not.toBe(firstObserver)
    secondObserver.trigger(card(wrapper, 'rec_image').find('.gallery-cover').element, true)
    await settle()

    const image = card(wrapper, 'rec_image').find('img.gallery-cover-image')
    expect(image.exists()).toBe(true)
    expect(image.attributes('src')).toBe('blob:gallery-2')
    expect(readAttachmentBytes).toHaveBeenCalledTimes(2)
    expect(revokeMock).toHaveBeenCalledWith('blob:gallery-1')
    expect(revokeMock).not.toHaveBeenCalledWith('blob:gallery-2')
    expect(card(wrapper, 'rec_image').find('.gallery-cover-skeleton').exists()).toBe(false)
    expect(debugState(wrapper).pinnedCovers).toBe(1)
    expect(debugState(wrapper).coverStates).toBe(1)
    wrapper.unmount()
  })

  it('keeps a rapidly re-enabled cover loaded and revokes only the old URL without IntersectionObserver', async () => {
    globalThis.IntersectionObserver =
      undefined as unknown as typeof IntersectionObserver
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      coverReadResult(attachmentId)
    )
    const wrapper = mountGallery({
      readAttachmentBytes,
      galleryConfig: { coverFieldId: coverField.fieldId }
    })
    await settle()
    expect(
      card(wrapper, 'rec_image').find('img.gallery-cover-image').attributes('src')
    ).toBe('blob:gallery-1')
    const revokeMock = URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>

    await wrapper.setProps({ galleryConfig: { coverFieldId: undefined } })
    await wrapper.setProps({ galleryConfig: { coverFieldId: coverField.fieldId } })
    await settle()

    const image = card(wrapper, 'rec_image').find('img.gallery-cover-image')
    expect(image.exists()).toBe(true)
    expect(image.attributes('src')).toBe('blob:gallery-2')
    expect(readAttachmentBytes).toHaveBeenCalledTimes(2)
    expect(revokeMock).toHaveBeenCalledWith('blob:gallery-1')
    expect(revokeMock).not.toHaveBeenCalledWith('blob:gallery-2')
    expect(card(wrapper, 'rec_image').find('.gallery-cover-skeleton').exists()).toBe(false)
    expect(debugState(wrapper).pinnedCovers).toBe(1)
    expect(debugState(wrapper).coverStates).toBe(1)
    wrapper.unmount()
  })

  it('reads each fld_b cover attachment exactly once when switching cover field and contextKey together', async () => {
    globalThis.IntersectionObserver =
      undefined as unknown as typeof IntersectionObserver
    const coverBField = field(
      'fld_cover_b',
      '备选封面',
      'attachment',
      { type: 'attachment', config: {}, nullable: true, defaultValue: null },
      5
    )
    const firstRecord = record('rec_pair_1', {
      fld_title: '双封面卡片 1',
      fld_cover: [attach('att_a1', 'a1.png', 'image/png')],
      fld_cover_b: [attach('att_b1', 'b1.png', 'image/png')]
    })
    const secondRecord = record('rec_pair_2', {
      fld_title: '双封面卡片 2',
      fld_cover: [attach('att_a2', 'a2.png', 'image/png')],
      fld_cover_b: [attach('att_b2', 'b2.png', 'image/png')]
    })
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      coverReadResult(attachmentId)
    )
    const wrapper = mountGallery({
      fields: [...fields, coverBField],
      records: [firstRecord, secondRecord],
      totalCount: 2,
      galleryConfig: { coverFieldId: coverField.fieldId },
      contextKey: 'base_1|tbl_1||fld_cover|0|100',
      readAttachmentBytes
    })
    await settle()
    expect(
      card(wrapper, 'rec_pair_1').find('img.gallery-cover-image').attributes('src')
    ).toBe('blob:gallery-1')
    expect(
      card(wrapper, 'rec_pair_2').find('img.gallery-cover-image').attributes('src')
    ).toBe('blob:gallery-2')

    await wrapper.setProps({
      galleryConfig: { coverFieldId: coverBField.fieldId },
      contextKey: 'base_1|tbl_1||fld_cover_b|0|100'
    })
    await settle()

    const readIds = readAttachmentBytes.mock.calls.map((call) => call[0])
    expect(readIds.filter((id) => id === 'att_a1')).toHaveLength(1)
    expect(readIds.filter((id) => id === 'att_a2')).toHaveLength(1)
    expect(readIds.filter((id) => id === 'att_b1')).toHaveLength(1)
    expect(readIds.filter((id) => id === 'att_b2')).toHaveLength(1)
    expect(readAttachmentBytes).toHaveBeenCalledTimes(4)

    const firstImage = card(wrapper, 'rec_pair_1').find('img.gallery-cover-image')
    const secondImage = card(wrapper, 'rec_pair_2').find('img.gallery-cover-image')
    expect(firstImage.exists()).toBe(true)
    expect(secondImage.exists()).toBe(true)
    expect(firstImage.attributes('src')).toBe('blob:gallery-3')
    expect(secondImage.attributes('src')).toBe('blob:gallery-4')
    expect(wrapper.findAll('.gallery-cover-skeleton')).toHaveLength(0)
    const revokeMock = URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>
    expect(revokeMock).toHaveBeenCalledWith('blob:gallery-1')
    expect(revokeMock).toHaveBeenCalledWith('blob:gallery-2')
    expect(revokeMock).not.toHaveBeenCalledWith('blob:gallery-3')
    expect(revokeMock).not.toHaveBeenCalledWith('blob:gallery-4')
    expect(debugState(wrapper).pinnedCovers).toBe(2)
    expect(debugState(wrapper).coverStates).toBe(2)
    wrapper.unmount()
  })
})
