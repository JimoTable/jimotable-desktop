<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onUnmounted,
  ref,
  watch
} from 'vue'
import type {
  AttachmentItemMetadata,
  CatalogField,
  GalleryCardSize,
  GalleryCoverFit,
  GalleryViewConfig,
  SelectColor
} from '@shared/catalog/catalog-types'
import type {
  DataRecord,
  ExpandedRelationItem
} from '@shared/query-dsl/query-dsl-types'
import { runtimeApi } from '../api/runtime-transport'
import { displayFieldValue, selectOptionLabel } from '../query/field-query-value'
import {
  GalleryCoverLoader,
  type GalleryCoverBytesReader
} from '../query/gallery-cover-loader'
import {
  listSafeGalleryImages,
  inspectGalleryCover,
  resolveGalleryCardFields,
  resolveGalleryTitleField,
  type GalleryCoverInspection
} from '../query/gallery-view-model'
import { useImagePreviewStore } from '../stores/image-preview-store'

const props = withDefaults(
  defineProps<{
    fields: CatalogField[]
    records: DataRecord[]
    totalCount?: number
    galleryConfig?: GalleryViewConfig | null
    contextKey?: string | null
    saving?: boolean
    loading?: boolean
    hasActiveFilter?: boolean
    selectedRecordId?: string | null
    /** Optional pre-built loader so tests can drive cache/eviction behaviour deterministically. */
    coverLoader?: GalleryCoverLoader | null
    readAttachmentBytes?: GalleryCoverBytesReader | null
  }>(),
  {
    totalCount: 0,
    galleryConfig: null,
    contextKey: null,
    saving: false,
    loading: false,
    hasActiveFilter: false,
    selectedRecordId: null,
    coverLoader: null,
    readAttachmentBytes: null
  }
)

const emit = defineEmits<{
  'open-record': [record: DataRecord]
  'open-linked-record': [
    payload: {
      targetTableId: string
      targetRecordId: string
      sourceRecord: DataRecord
    }
  ]
  'duplicate-record': [record: DataRecord]
  'delete-record': [record: DataRecord]
  'create-record': []
}>()

const imagePreview = useImagePreviewStore()
const COVER_CLICK_DISAMBIGUATION_MS = 220
let pendingCoverClickTimer: ReturnType<typeof setTimeout> | null = null
let pendingCoverClickRecordId: string | null = null
let pendingDetachedRevokes: Array<() => void> = []

interface CoverUiState {
  status: 'idle' | 'loading' | 'loaded' | 'failed'
  url: string | null
}

const coverField = computed<CatalogField | null>(() => {
  const fieldId = props.galleryConfig?.coverFieldId
  if (!fieldId) {
    return null
  }
  const field = props.fields.find((candidate) => candidate.fieldId === fieldId)
  return field && field.fieldType === 'attachment' ? field : null
})

const coverFit = computed<GalleryCoverFit>(() =>
  props.galleryConfig?.coverFit === 'contain' ? 'contain' : 'cover'
)

const cardSize = computed<GalleryCardSize>(() => {
  if (props.galleryConfig?.cardSize === 'compact') {
    return 'compact'
  }
  if (props.galleryConfig?.cardSize === 'large') {
    return 'large'
  }
  return 'medium'
})

const titleField = computed<CatalogField | null>(() =>
  resolveGalleryTitleField(props.fields, coverField.value?.fieldId ?? null)
)

const cardFields = computed<CatalogField[]>(() =>
  resolveGalleryCardFields(
    props.fields,
    props.galleryConfig ?? null,
    titleField.value?.fieldId ?? null
  )
)

const coverById = computed<Map<string, GalleryCoverInspection>>(() => {
  const inspections = new Map<string, GalleryCoverInspection>()
  for (const record of props.records) {
    const rawValue = coverField.value
      ? record.fields[coverField.value.fieldId]
      : null
    inspections.set(record.id, inspectGalleryCover(rawValue))
  }
  return inspections
})

const EMPTY_SAFE_IMAGES: AttachmentItemMetadata[] = []

const safeImagesByRecord = computed<Map<string, AttachmentItemMetadata[]>>(() => {
  const imagesByRecord = new Map<string, AttachmentItemMetadata[]>()
  for (const record of props.records) {
    const rawValue = coverField.value ? record.fields[coverField.value.fieldId] : null
    imagesByRecord.set(record.id, listSafeGalleryImages(rawValue))
  }
  return imagesByRecord
})

function safeImagesForRecord(recordId: string): AttachmentItemMetadata[] {
  return safeImagesByRecord.value.get(recordId) ?? EMPTY_SAFE_IMAGES
}

const coverUi = ref<Record<string, CoverUiState>>({})
const visibleRecordIds = ref<Set<string>>(new Set())
let coverRequestGeneration = 0
let internalLoader: GalleryCoverLoader | null = null
let externalLoader: GalleryCoverLoader | null = props.coverLoader ?? null
let componentUnmounted = false
let pinnedAttachmentIds = new Set<string>()
let pinReconcileScheduled = false

interface ObservedCoverTarget {
  recordId: string
  attachmentId: string
}

const cardElements = new Map<string, HTMLElement>()
const refCallbacks = new Map<string, (element: unknown) => void>()
const observedElements = new Set<Element>()
let elementTargets = new WeakMap<Element, ObservedCoverTarget>()
let observer: IntersectionObserver | null = null

const referencedCoverAttachmentIds = computed<Set<string>>(() => {
  const ids = new Set<string>()
  for (const record of props.records) {
    const inspection = coverById.value.get(record.id)
    if (inspection?.status === 'image' && inspection.attachment) {
      ids.add(inspection.attachment.attachmentId)
    }
  }
  return ids
})

function hasIntersectionObserver(): boolean {
  return typeof IntersectionObserver !== 'undefined'
}

function handleCoverEvicted(attachmentId: string): void {
  if (pinnedAttachmentIds.has(attachmentId)) {
    pinnedAttachmentIds = new Set(pinnedAttachmentIds)
    pinnedAttachmentIds.delete(attachmentId)
  }
  removeCoverUi(attachmentId)
}

function removeCoverUi(attachmentId: string): void {
  if (!Object.hasOwn(coverUi.value, attachmentId)) {
    return
  }
  const next = { ...coverUi.value }
  delete next[attachmentId]
  coverUi.value = next
}

function getLoader(): GalleryCoverLoader {
  if (externalLoader) {
    return externalLoader
  }
  if (!internalLoader) {
    const read: GalleryCoverBytesReader =
      props.readAttachmentBytes ??
      ((attachmentId: string) => runtimeApi.readAttachmentBytes(attachmentId))
    internalLoader = new GalleryCoverLoader({
      readAttachmentBytes: read,
      onEvict: handleCoverEvicted
    })
  }
  return internalLoader
}

function applyPinned(attachmentIds: Iterable<string>): void {
  const next = new Set(attachmentIds)
  pinnedAttachmentIds = next
  getLoader().setPinned(next)
}

function addPinnedIds(attachmentIds: Iterable<string>): void {
  let changed = false
  const next = new Set(pinnedAttachmentIds)
  for (const attachmentId of attachmentIds) {
    if (!next.has(attachmentId)) {
      next.add(attachmentId)
      changed = true
    }
  }
  if (changed) {
    applyPinned(next)
  }
}

function setCoverUi(attachmentId: string, state: CoverUiState): void {
  coverUi.value = { ...coverUi.value, [attachmentId]: state }
}

function setRecordVisibility(recordId: string, visible: boolean): boolean {
  const current = visibleRecordIds.value
  if (current.has(recordId) === visible) {
    return false
  }
  const next = new Set(current)
  if (visible) {
    next.add(recordId)
  } else {
    next.delete(recordId)
  }
  visibleRecordIds.value = next
  return true
}

function isRecordCoverVisible(recordId: string): boolean {
  if (!hasIntersectionObserver()) {
    return true
  }
  return visibleRecordIds.value.has(recordId)
}

function isAttachmentVisible(attachmentId: string): boolean {
  if (!hasIntersectionObserver()) {
    return referencedCoverAttachmentIds.value.has(attachmentId)
  }
  for (const record of props.records) {
    if (!visibleRecordIds.value.has(record.id)) {
      continue
    }
    if (imageAttachmentIdForRecord(record.id) === attachmentId) {
      return true
    }
  }
  return false
}

function requestCover(attachmentId: string, options: { force?: boolean } = {}): void {
  const existing = coverUi.value[attachmentId]
  if (!options.force && existing && existing.status !== 'idle') {
    return
  }
  const generation = coverRequestGeneration
  setCoverUi(attachmentId, { status: 'loading', url: null })
  void getLoader()
    .load(attachmentId)
    .then((url) => {
      if (
        generation !== coverRequestGeneration ||
        !isAttachmentVisible(attachmentId)
      ) {
        return
      }
      if (typeof url === 'string' && url.length > 0) {
        setCoverUi(attachmentId, { status: 'loaded', url })
      } else {
        setCoverUi(attachmentId, { status: 'failed', url: null })
      }
    })
}

function ensureObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') {
    return null
  }
  if (!observer) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const target = elementTargets.get(entry.target)
          if (!target || !coverById.value.has(target.recordId)) {
            continue
          }
          const attachmentId = imageAttachmentIdForRecord(target.recordId)
          if (!attachmentId || attachmentId !== target.attachmentId) {
            continue
          }
          if (entry.isIntersecting) {
            const wasVisible = visibleRecordIds.value.has(target.recordId)
            setRecordVisibility(target.recordId, true)
            addPinnedIds([target.attachmentId])
            schedulePinnedReconcile()
            if (!wasVisible || !coverUi.value[target.attachmentId]) {
              requestCover(target.attachmentId, { force: true })
            }
          } else if (setRecordVisibility(target.recordId, false)) {
            if (!isAttachmentVisible(target.attachmentId)) {
              removeCoverUi(target.attachmentId)
            }
            schedulePinnedReconcile()
          }
        }
      },
      { rootMargin: '160px' }
    )
  }
  return observer
}

function stopObserving(element: Element): void {
  if (observer && observedElements.has(element)) {
    observer.unobserve(element)
  }
  observedElements.delete(element)
  elementTargets.delete(element)
}

function inspectionForRecord(recordId: string): GalleryCoverInspection {
  return (
    coverById.value.get(recordId) ?? {
      status: 'empty',
      attachment: null,
      totalCount: 0
    }
  )
}

function imageAttachmentIdForRecord(recordId: string): string | null {
  const inspection = inspectionForRecord(recordId)
  return inspection.status === 'image' && inspection.attachment
    ? inspection.attachment.attachmentId
    : null
}

function applyObservation(recordId: string, element: HTMLElement): void {
  const attachmentId = imageAttachmentIdForRecord(recordId)
  if (!attachmentId) {
    stopObserving(element)
    setRecordVisibility(recordId, false)
    return
  }
  const previous = elementTargets.get(element)
  if (
    previous?.recordId === recordId &&
    previous.attachmentId === attachmentId &&
    observedElements.has(element)
  ) {
    return
  }
  stopObserving(element)
  elementTargets.set(element, { recordId, attachmentId })
  const activeObserver = ensureObserver()
  if (activeObserver) {
    activeObserver.observe(element)
    observedElements.add(element)
  } else {
    addPinnedIds([attachmentId])
    requestCover(attachmentId)
  }
}

function registerCoverElement(recordId: string, element: unknown): void {
  if (componentUnmounted) {
    return
  }
  const next = element instanceof HTMLElement ? element : null
  const previous = cardElements.get(recordId) ?? null
  if (previous === next) {
    return
  }
  if (previous) {
    stopObserving(previous)
    cardElements.delete(recordId)
  }
  if (!next) {
    refCallbacks.delete(recordId)
    setRecordVisibility(recordId, false)
    const attachmentId = imageAttachmentIdForRecord(recordId)
    if (attachmentId && !isAttachmentVisible(attachmentId)) {
      removeCoverUi(attachmentId)
    }
    schedulePinnedReconcile()
    return
  }
  cardElements.set(recordId, next)
  applyObservation(recordId, next)
}

function coverElementRef(recordId: string): (element: unknown) => void {
  let callback = refCallbacks.get(recordId)
  if (!callback) {
    callback = (element: unknown) => registerCoverElement(recordId, element)
    refCallbacks.set(recordId, callback)
  }
  return callback
}

function desiredPinnedAttachmentIds(): Set<string> {
  const pinnedIds = new Set<string>()
  if (!hasIntersectionObserver()) {
    for (const record of props.records) {
      const attachmentId = imageAttachmentIdForRecord(record.id)
      if (attachmentId) {
        pinnedIds.add(attachmentId)
      }
    }
  } else {
    for (const record of props.records) {
      if (!visibleRecordIds.value.has(record.id)) {
        continue
      }
      const attachmentId = imageAttachmentIdForRecord(record.id)
      if (attachmentId) {
        pinnedIds.add(attachmentId)
      }
    }
  }
  return pinnedIds
}

function updatePinnedCovers(): void {
  applyPinned(desiredPinnedAttachmentIds())
}

function schedulePinnedReconcile(): void {
  if (componentUnmounted || pinReconcileScheduled) {
    return
  }
  pinReconcileScheduled = true
  void nextTick(() => {
    pinReconcileScheduled = false
    if (componentUnmounted) {
      return
    }
    updatePinnedCovers()
  })
}

function pruneStaleRecordState(): void {
  const currentRecordIds = new Set(props.records.map((record) => record.id))
  for (const [recordId, element] of cardElements) {
    if (!currentRecordIds.has(recordId)) {
      stopObserving(element)
      cardElements.delete(recordId)
    }
  }
  for (const recordId of Array.from(refCallbacks.keys())) {
    if (!currentRecordIds.has(recordId)) {
      refCallbacks.delete(recordId)
    }
  }
  let nextVisible: Set<string> | null = null
  for (const recordId of visibleRecordIds.value) {
    if (!currentRecordIds.has(recordId)) {
      if (!nextVisible) {
        nextVisible = new Set(visibleRecordIds.value)
      }
      nextVisible.delete(recordId)
    }
  }
  if (nextVisible) {
    visibleRecordIds.value = nextVisible
  }
  const referenced = referencedCoverAttachmentIds.value
  let nextCoverUi: Record<string, CoverUiState> | null = null
  for (const attachmentId of Object.keys(coverUi.value)) {
    if (!referenced.has(attachmentId)) {
      if (!nextCoverUi) {
        nextCoverUi = { ...coverUi.value }
      }
      delete nextCoverUi[attachmentId]
    }
  }
  if (nextCoverUi) {
    coverUi.value = nextCoverUi
  }
}

function refreshAllObservations(): void {
  pruneStaleRecordState()
  for (const [recordId, element] of cardElements) {
    applyObservation(recordId, element)
  }
  updatePinnedCovers()
}

function scheduleDetachedRevoke(revoke: () => void): void {
  pendingDetachedRevokes.push(revoke)
  void nextTick(() => {
    const index = pendingDetachedRevokes.indexOf(revoke)
    if (index < 0) {
      return
    }
    pendingDetachedRevokes.splice(index, 1)
    revoke()
  })
}

function flushDetachedRevokes(): void {
  if (pendingDetachedRevokes.length === 0) {
    return
  }
  const revokes = pendingDetachedRevokes.splice(0, pendingDetachedRevokes.length)
  for (const revoke of revokes) {
    revoke()
  }
}

function resetCoverState(options: { detachCache?: boolean } = {}): (() => void) | null {
  coverRequestGeneration += 1
  coverUi.value = {}
  visibleRecordIds.value = new Set()
  observer?.disconnect()
  observer = null
  observedElements.clear()
  elementTargets = new WeakMap<Element, ObservedCoverTarget>()
  pruneStaleRecordState()
  const loader = getLoader()
  let revokeDetached: (() => void) | null = null
  if (options.detachCache) {
    revokeDetached = loader.detachCache()
    applyPinned(new Set())
  } else {
    loader.cancelPending()
  }
  for (const [recordId, element] of cardElements) {
    applyObservation(recordId, element)
  }
  schedulePinnedReconcile()
  return revokeDetached
}

function coverUiStateForRecord(recordId: string): CoverUiState {
  const attachmentId = imageAttachmentIdForRecord(recordId)
  if (!attachmentId) {
    return { status: 'idle', url: null }
  }
  return coverUi.value[attachmentId] ?? { status: 'idle', url: null }
}

function coverInspectionForRecord(recordId: string): GalleryCoverInspection {
  return inspectionForRecord(recordId)
}

function coverPlaceholderLabel(recordId: string): string {
  if (!coverField.value) {
    return '未设置封面'
  }
  const inspection = inspectionForRecord(recordId)
  if (inspection.status === 'oversized') {
    return '图片较大 · 点详情查看'
  }
  if (inspection.status === 'non-image') {
    return '非图片文件'
  }
  return '暂无封面'
}

function coverPlaceholderTitle(recordId: string): string | undefined {
  const inspection = inspectionForRecord(recordId)
  return inspection.nonImageFileName ?? inspection.attachment?.fileName
}

function recordTitle(record: DataRecord): string {
  const field = titleField.value
  if (!field) {
    return record.id
  }
  const display = displayFieldValue(field, record.fields[field.fieldId]).trim()
  return display.length > 0 ? display : record.id
}

function openCoverLightbox(record: DataRecord): void {
  clearPendingCoverClick()
  const images = safeImagesForRecord(record.id)
  if (images.length === 0) {
    return
  }
  imagePreview.open(images, 0, { title: recordTitle(record) })
}

function clearPendingCoverClick(): void {
  if (pendingCoverClickTimer !== null) {
    clearTimeout(pendingCoverClickTimer)
    pendingCoverClickTimer = null
  }
  pendingCoverClickRecordId = null
}

function scheduleCoverRecordOpen(record: DataRecord): void {
  pendingCoverClickRecordId = record.id
  pendingCoverClickTimer = setTimeout(() => {
    pendingCoverClickTimer = null
    pendingCoverClickRecordId = null
    openRecordDetails(record)
  }, COVER_CLICK_DISAMBIGUATION_MS)
}

function onCoverClick(record: DataRecord, event: MouseEvent): void {
  clearPendingCoverClick()
  if (safeImagesForRecord(record.id).length === 0) {
    openRecordDetails(record)
    return
  }
  if (event.detail > 1) {
    return
  }
  scheduleCoverRecordOpen(record)
}

function onCoverDblclick(record: DataRecord): void {
  clearPendingCoverClick()
  openCoverLightbox(record)
}

function selectOptions(field: CatalogField) {
  if (field.definition.type !== 'single_select' && field.definition.type !== 'multi_select') {
    return []
  }
  return field.definition.config.options
}

function optionColor(field: CatalogField, optionKey: string): SelectColor {
  return selectOptions(field).find((option) => option.key === optionKey)?.color ?? 'gray'
}

function singleSelectValue(record: DataRecord, field: CatalogField): string {
  const value = record.fields[field.fieldId]
  return typeof value === 'string' && value.length > 0 ? value : ''
}

function multiSelectValues(record: DataRecord, field: CatalogField): string[] {
  const value = record.fields[field.fieldId]
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0)
}

function relationItems(record: DataRecord, field: CatalogField): ExpandedRelationItem[] {
  return record.expandedRelations?.[field.fieldId] ?? []
}

function relationTargetTableId(field: CatalogField): string | null {
  if (field.definition.type !== 'relation') {
    return null
  }
  return field.definition.config.targetTableId
}

function attachmentItems(
  record: DataRecord,
  field: CatalogField
): Array<{ id: string; name: string }> {
  const value = record.fields[field.fieldId]
  if (!Array.isArray(value)) {
    return []
  }
  return value.flatMap((item) => {
    if (typeof item !== 'object' || item === null) {
      return []
    }
    const candidate = item as { attachmentId?: unknown; fileName?: unknown }
    if (typeof candidate.attachmentId !== 'string' || typeof candidate.fileName !== 'string') {
      return []
    }
    return [{ id: candidate.attachmentId, name: candidate.fileName }]
  })
}

function openRecordDetails(record: DataRecord): void {
  clearPendingCoverClick()
  closeCardMenu()
  emit('open-record', record)
}

function onCardKeydown(event: KeyboardEvent, record: DataRecord): void {
  if (event.isComposing) {
    return
  }
  if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') {
    return
  }
  event.preventDefault()
  openRecordDetails(record)
}

function openLinkedRelation(
  record: DataRecord,
  field: CatalogField,
  targetRecordId: string
): void {
  const targetTableId = relationTargetTableId(field)
  if (!targetTableId) {
    return
  }
  emit('open-linked-record', {
    targetTableId,
    targetRecordId,
    sourceRecord: record
  })
}

const openMenuRecordId = ref<string | null>(null)
const menuPosition = ref({ top: 0, left: 0 })
const menuMaxHeight = ref<number | null>(null)
const menuElement = ref<HTMLElement | null>(null)
const openMenuRecord = computed<DataRecord | null>(() => {
  const recordId = openMenuRecordId.value
  if (!recordId) {
    return null
  }
  return props.records.find((record) => record.id === recordId) ?? null
})
const CARD_MENU_WIDTH = 176
const CARD_MENU_ESTIMATED_HEIGHT = 132
const CARD_MENU_GAP = 4
const CARD_MENU_VIEWPORT_MARGIN = 8
let menuTriggerElement: HTMLElement | null = null
let menuListenersAttached = false

function captureMenuElement(element: unknown): void {
  menuElement.value = element instanceof HTMLElement ? element : null
}

function computeCardMenuLayout(
  trigger: HTMLElement | null,
  menu: HTMLElement | null
): { top: number; left: number; maxHeight: number } {
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  const availableHeight = Math.max(0, viewportHeight - CARD_MENU_VIEWPORT_MARGIN * 2)
  const triggerRect = trigger?.getBoundingClientRect() ?? {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    width: 0,
    height: 0
  }
  const menuRect = menu?.getBoundingClientRect()
  const width = menuRect && menuRect.width > 0 ? menuRect.width : CARD_MENU_WIDTH
  const measuredHeight =
    menuRect && menuRect.height > 0 ? menuRect.height : CARD_MENU_ESTIMATED_HEIGHT
  const effectiveHeight = Math.min(measuredHeight, availableHeight)
  const maxLeft = Math.max(
    CARD_MENU_VIEWPORT_MARGIN,
    viewportWidth - width - CARD_MENU_VIEWPORT_MARGIN
  )
  const left = Math.min(
    Math.max(triggerRect.right - width, CARD_MENU_VIEWPORT_MARGIN),
    maxLeft
  )
  let top = triggerRect.bottom + CARD_MENU_GAP
  if (top + effectiveHeight > viewportHeight) {
    top = triggerRect.top - CARD_MENU_GAP - effectiveHeight
  }
  const maxTop = Math.max(
    CARD_MENU_VIEWPORT_MARGIN,
    viewportHeight - effectiveHeight - CARD_MENU_VIEWPORT_MARGIN
  )
  top = Math.min(Math.max(top, CARD_MENU_VIEWPORT_MARGIN), maxTop)
  return { top, left, maxHeight: availableHeight }
}

function menuItems(): HTMLElement[] {
  if (!menuElement.value) {
    return []
  }
  return Array.from(
    menuElement.value.querySelectorAll<HTMLElement>('[role="menuitem"]')
  ).filter(
    (item) =>
      !(item instanceof HTMLButtonElement && item.disabled) &&
      item.getAttribute('aria-disabled') !== 'true'
  )
}

function focusMenuItemAt(index: number): void {
  const items = menuItems()
  if (items.length === 0) {
    return
  }
  const normalized = ((index % items.length) + items.length) % items.length
  items[normalized]?.focus()
}

function handleMenuScroll(event: Event): void {
  if (
    menuElement.value &&
    event.target instanceof Node &&
    menuElement.value.contains(event.target)
  ) {
    return
  }
  closeCardMenu()
}

function handleMenuResize(): void {
  closeCardMenu()
}

function handleMenuOutsideInteraction(event: Event): void {
  if (openMenuRecordId.value === null) {
    return
  }
  const target = event.target
  if (!(target instanceof Node)) {
    closeCardMenu()
    return
  }
  const element = target instanceof Element ? target : target.parentElement
  if (element?.closest('.gallery-card-menu, .gallery-card-menu-button')) {
    return
  }
  closeCardMenu()
}

function handleMenuWindowKeydown(event: KeyboardEvent): void {
  if (openMenuRecordId.value === null || event.isComposing) {
    return
  }
  if (event.key !== 'Escape' && event.key !== 'Tab') {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  closeCardMenu({ restoreFocus: true })
}

function handleMenuKeydown(event: KeyboardEvent): void {
  if (event.isComposing) {
    return
  }
  if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    closeCardMenu({ restoreFocus: true })
    return
  }
  const items = menuItems()
  if (items.length === 0) {
    return
  }
  const activeIndex = items.indexOf(document.activeElement as HTMLElement)
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    focusMenuItemAt(activeIndex < 0 ? 0 : activeIndex + 1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    focusMenuItemAt(activeIndex < 0 ? items.length - 1 : activeIndex - 1)
  } else if (event.key === 'Home') {
    event.preventDefault()
    event.stopPropagation()
    focusMenuItemAt(0)
  } else if (event.key === 'End') {
    event.preventDefault()
    event.stopPropagation()
    focusMenuItemAt(items.length - 1)
  }
}

function attachMenuListeners(): void {
  if (menuListenersAttached) {
    return
  }
  menuListenersAttached = true
  window.addEventListener('scroll', handleMenuScroll, true)
  window.addEventListener('resize', handleMenuResize)
  window.addEventListener('pointerdown', handleMenuOutsideInteraction, true)
  window.addEventListener('click', handleMenuOutsideInteraction, true)
  window.addEventListener('keydown', handleMenuWindowKeydown)
}

function detachMenuListeners(): void {
  if (!menuListenersAttached) {
    return
  }
  menuListenersAttached = false
  window.removeEventListener('scroll', handleMenuScroll, true)
  window.removeEventListener('resize', handleMenuResize)
  window.removeEventListener('pointerdown', handleMenuOutsideInteraction, true)
  window.removeEventListener('click', handleMenuOutsideInteraction, true)
  window.removeEventListener('keydown', handleMenuWindowKeydown)
}

function openCardMenu(record: DataRecord, trigger: HTMLElement | null): void {
  if (openMenuRecordId.value !== null) {
    closeCardMenu()
  }
  menuTriggerElement = trigger
  openMenuRecordId.value = record.id
  const initialLayout = computeCardMenuLayout(trigger, null)
  menuPosition.value = { top: initialLayout.top, left: initialLayout.left }
  menuMaxHeight.value = initialLayout.maxHeight
  attachMenuListeners()
  void nextTick(() => {
    if (openMenuRecordId.value !== record.id) {
      return
    }
    const layout = computeCardMenuLayout(trigger, menuElement.value)
    menuPosition.value = { top: layout.top, left: layout.left }
    menuMaxHeight.value = layout.maxHeight
    focusMenuItemAt(0)
  })
}

function closeCardMenu(options: { restoreFocus?: boolean } = {}): void {
  const trigger = menuTriggerElement
  openMenuRecordId.value = null
  menuMaxHeight.value = null
  menuElement.value = null
  menuTriggerElement = null
  detachMenuListeners()
  if (options.restoreFocus && trigger) {
    trigger.focus()
  }
}

function toggleCardMenu(record: DataRecord, event?: MouseEvent): void {
  if (openMenuRecordId.value === record.id) {
    closeCardMenu()
    return
  }
  const trigger =
    event?.currentTarget instanceof HTMLElement ? event.currentTarget : null
  openCardMenu(record, trigger)
}

function duplicateRecordFromMenu(record: DataRecord): void {
  closeCardMenu()
  emit('duplicate-record', record)
}

function deleteRecordFromMenu(record: DataRecord): void {
  closeCardMenu()
  emit('delete-record', record)
}

function createFirstRecord(): void {
  emit('create-record')
}

// Minimal test hook so pagination/eviction regressions can assert bounded internal state.
defineExpose({
  galleryTestDebugState: () => ({
    cardElements: cardElements.size,
    refCallbacks: refCallbacks.size,
    observedElements: observedElements.size,
    visibleRecordIds: [...visibleRecordIds.value],
    coverStates: Object.keys(coverUi.value).length,
    cachedCovers: getLoader().cachedCount,
    pinnedCovers: getLoader().pinnedCount
  })
})

watch(
  () => [props.contextKey ?? null, coverField.value?.fieldId ?? null] as const,
  ([nextContext, nextCoverId], previous) => {
    const prevContext = previous?.[0] ?? null
    const prevCoverId = previous?.[1] ?? null
    const contextChanged = nextContext !== prevContext
    const coverFieldChanged = nextCoverId !== prevCoverId
    if (!contextChanged && !coverFieldChanged) {
      return
    }
    clearPendingCoverClick()
    closeCardMenu()
    if (coverFieldChanged) {
      const revokeDetached = resetCoverState({ detachCache: true })
      if (revokeDetached) {
        scheduleDetachedRevoke(revokeDetached)
      }
    } else {
      resetCoverState()
    }
  }
)

watch(
  () => props.records,
  (records) => {
    if (
      openMenuRecordId.value !== null &&
      !records.some((record) => record.id === openMenuRecordId.value)
    ) {
      closeCardMenu()
    }
    if (
      pendingCoverClickRecordId !== null &&
      !records.some((record) => record.id === pendingCoverClickRecordId)
    ) {
      clearPendingCoverClick()
    }
    pruneStaleRecordState()
    schedulePinnedReconcile()
  }
)

watch(
  () => [props.records, props.fields, props.galleryConfig] as const,
  () => {
    void nextTick(() => {
      refreshAllObservations()
    })
  },
  { flush: 'post' }
)

onMounted(() => {
  refreshAllObservations()
})

onBeforeUnmount(() => {
  componentUnmounted = true
  clearPendingCoverClick()
  closeCardMenu()
  observer?.disconnect()
  observer = null
  observedElements.clear()
  cardElements.clear()
  refCallbacks.clear()
  visibleRecordIds.value = new Set()
  coverUi.value = {}
  elementTargets = new WeakMap<Element, ObservedCoverTarget>()
})

onUnmounted(() => {
  flushDetachedRevokes()
  externalLoader?.setPinned([])
  pinnedAttachmentIds = new Set()
  internalLoader?.dispose()
  internalLoader = null
})
</script>

<template>
  <div class="gallery-view" :class="{ loading }">
    <div v-if="records.length === 0" class="gallery-empty-guidance">
      <p class="gallery-empty-title">
        {{ hasActiveFilter ? '没有匹配的记录' : '还没有记录' }}
      </p>
      <p class="gallery-empty-description">
        {{
          hasActiveFilter
            ? '当前筛选或搜索条件下暂无匹配记录，可以调整条件，或直接新建一条记录。'
            : '点击下方按钮创建第一条记录，开始用卡片墙浏览你的数据。'
        }}
      </p>
      <button
        type="button"
        class="gallery-empty-action"
        :disabled="saving"
        @click="createFirstRecord"
      >
        + 新建记录
      </button>
    </div>

    <div v-else class="gallery-scroll">
      <div
        class="gallery-grid"
        :data-card-size="cardSize"
        role="list"
        aria-label="画廊卡片"
      >
        <article
          v-for="record in records"
          :key="record.id"
          class="gallery-card"
          role="listitem"
          tabindex="0"
          :data-record-id="record.id"
          :data-cover-state="coverInspectionForRecord(record.id).status"
          :data-selected="record.id === selectedRecordId ? 'true' : 'false'"
          :aria-current="record.id === selectedRecordId ? 'true' : undefined"
          @click="openRecordDetails(record)"
          @keydown.self="onCardKeydown($event, record)"
        >
          <div
            v-if="coverField"
            :ref="coverElementRef(record.id)"
            class="gallery-cover"
            :class="`fit-${coverFit}`"
            @click.stop="onCoverClick(record, $event)"
            @dblclick.stop="onCoverDblclick(record)"
          >
            <template
              v-if="
                coverField &&
                coverInspectionForRecord(record.id).status === 'image'
              "
            >
              <span
                v-if="coverInspectionForRecord(record.id).totalCount > 1"
                class="gallery-cover-count"
              >
                +{{ coverInspectionForRecord(record.id).totalCount - 1 }}
              </span>
              <img
                v-if="
                  isRecordCoverVisible(record.id) &&
                  coverUiStateForRecord(record.id).status === 'loaded' &&
                  coverUiStateForRecord(record.id).url
                "
                class="gallery-cover-image"
                :class="`fit-${coverFit}`"
                :src="coverUiStateForRecord(record.id).url ?? undefined"
                :alt="recordTitle(record)"
                draggable="false"
              />
              <div
                v-else-if="
                  isRecordCoverVisible(record.id) &&
                  coverUiStateForRecord(record.id).status === 'failed'
                "
                class="gallery-cover-placeholder state-failed"
              >
                封面加载失败
              </div>
              <div
                v-else
                class="gallery-cover-skeleton"
                :class="{
                  pulsing:
                    isRecordCoverVisible(record.id) &&
                    coverUiStateForRecord(record.id).status === 'loading'
                }"
                aria-hidden="true"
              />
            </template>
            <div
              v-else
              class="gallery-cover-placeholder"
              :class="`state-${coverInspectionForRecord(record.id).status}`"
              :title="coverPlaceholderTitle(record.id)"
            >
              {{ coverPlaceholderLabel(record.id) }}
            </div>
            <button
              v-if="safeImagesForRecord(record.id).length > 0"
              type="button"
              class="gallery-cover-zoom-btn"
              aria-label="查看大图"
              title="查看大图"
              @click.stop="openCoverLightbox(record)"
              @keydown.stop
            >
              ⤢
            </button>
          </div>

          <div class="gallery-card-body">
            <div class="gallery-card-header">
              <span class="gallery-card-title" :title="recordTitle(record)">
                {{ recordTitle(record) }}
              </span>
              <button
                type="button"
                class="gallery-card-menu-button"
                aria-label="卡片操作"
                aria-haspopup="menu"
                :aria-expanded="openMenuRecordId === record.id"
                @click.stop="toggleCardMenu(record, $event)"
              >
                ⋯
              </button>
            </div>

            <div v-if="cardFields.length > 0" class="gallery-card-fields">
              <div
                v-for="field in cardFields"
                :key="field.fieldId"
                class="gallery-card-field"
                :data-field-id="field.fieldId"
              >
                <span class="gallery-card-field-label" :title="field.displayName">
                  {{ field.displayName }}
                </span>
                <span class="gallery-card-field-value">
                  <template v-if="field.fieldType === 'single_select'">
                    <span
                      v-if="singleSelectValue(record, field)"
                      class="gallery-option-pill"
                      :data-color="optionColor(field, singleSelectValue(record, field))"
                    >
                      <span class="gallery-option-dot" aria-hidden="true" />
                      <span>{{ displayFieldValue(field, record.fields[field.fieldId]) }}</span>
                    </span>
                    <span v-else class="gallery-empty-value">—</span>
                  </template>
                  <template v-else-if="field.fieldType === 'multi_select'">
                    <template v-if="multiSelectValues(record, field).length > 0">
                      <span
                        v-for="item in multiSelectValues(record, field)"
                        :key="item"
                        class="gallery-option-pill"
                        :data-color="optionColor(field, item)"
                      >
                        <span class="gallery-option-dot" aria-hidden="true" />
                        <span>{{ selectOptionLabel(field, item) }}</span>
                      </span>
                    </template>
                    <span v-else class="gallery-empty-value">—</span>
                  </template>
                  <template v-else-if="field.fieldType === 'relation'">
                    <template v-if="relationItems(record, field).length > 0">
                      <button
                        v-for="item in relationItems(record, field)"
                        :key="item.recordId"
                        type="button"
                        class="gallery-relation-chip"
                        :aria-label="`打开关联记录 ${item.label || item.recordId}`"
                        @click.stop="openLinkedRelation(record, field, item.recordId)"
                      >
                        <span aria-hidden="true">◈</span>
                        <span>{{ item.label || item.recordId }}</span>
                      </button>
                    </template>
                    <span
                      v-else-if="displayFieldValue(field, record.fields[field.fieldId])"
                      class="gallery-field-text"
                    >
                      {{ displayFieldValue(field, record.fields[field.fieldId]) }}
                    </span>
                    <span v-else class="gallery-empty-value">—</span>
                  </template>
                  <template v-else-if="field.fieldType === 'attachment'">
                    <template v-if="attachmentItems(record, field).length > 0">
                      <span
                        v-for="item in attachmentItems(record, field).slice(0, 2)"
                        :key="item.id"
                        class="gallery-attachment-chip"
                        :title="item.name"
                      >
                        <span aria-hidden="true">↗</span>
                        <span>{{ item.name }}</span>
                      </span>
                      <span
                        v-if="attachmentItems(record, field).length > 2"
                        class="gallery-empty-value"
                      >
                        +{{ attachmentItems(record, field).length - 2 }}
                      </span>
                    </template>
                    <span v-else class="gallery-empty-value">—</span>
                  </template>
                  <template v-else>
                    <span
                      v-if="displayFieldValue(field, record.fields[field.fieldId])"
                      class="gallery-field-text"
                      :title="displayFieldValue(field, record.fields[field.fieldId])"
                    >
                      {{ displayFieldValue(field, record.fields[field.fieldId]) }}
                    </span>
                    <span v-else class="gallery-empty-value">—</span>
                  </template>
                </span>
              </div>
            </div>
          </div>
        </article>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="openMenuRecord"
        :ref="captureMenuElement"
        class="gallery-card-menu"
        role="menu"
        :style="{
          top: `${menuPosition.top}px`,
          left: `${menuPosition.left}px`,
          maxHeight: menuMaxHeight !== null ? `${menuMaxHeight}px` : undefined,
          overflowY: 'auto'
        }"
        @click.stop
        @keydown="handleMenuKeydown"
      >
        <button
          type="button"
          class="gallery-menu-item"
          role="menuitem"
          @click="openRecordDetails(openMenuRecord)"
        >
          查看详情
        </button>
        <button
          type="button"
          class="gallery-menu-item"
          role="menuitem"
          @click="duplicateRecordFromMenu(openMenuRecord)"
        >
          复制记录
        </button>
        <div class="gallery-menu-divider" role="separator" />
        <button
          type="button"
          class="gallery-menu-item danger"
          role="menuitem"
          @click="deleteRecordFromMenu(openMenuRecord)"
        >
          删除记录
        </button>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.gallery-view {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  background: var(--jt-surface);
}

.gallery-view.loading {
  opacity: 0.75;
}

.gallery-scroll {
  flex: 1;
  min-height: 0;
  padding: 12px 12px 16px;
  overflow-y: auto;
}

.gallery-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(268px, 1fr));
  align-content: start;
  gap: 12px;
}

.gallery-grid[data-card-size='compact'] {
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 10px;
}

.gallery-grid[data-card-size='medium'] {
  grid-template-columns: repeat(auto-fill, minmax(268px, 1fr));
}

.gallery-grid[data-card-size='large'] {
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 14px;
}

.gallery-card {
  display: flex;
  min-width: 0;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-lg);
  background: var(--jt-surface-elevated);
  box-shadow: var(--jt-shadow-low);
  cursor: pointer;
}

.gallery-card:hover {
  border-color: var(--jt-border-strong);
}

.gallery-card[data-selected='true'] {
  border-color: var(--primary);
  background: color-mix(in srgb, var(--primary) 6%, var(--card));
}

.gallery-card[data-selected='true']:hover {
  border-color: var(--primary);
  background: color-mix(in srgb, var(--primary) 8%, var(--card));
}

.gallery-card:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.gallery-cover {
  position: relative;
  display: flex;
  width: 100%;
  aspect-ratio: 4 / 3;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: color-mix(in srgb, var(--foreground) 4%, var(--jt-surface-subtle));
}

.gallery-cover.fit-contain {
  background: color-mix(in srgb, var(--foreground) 6%, var(--jt-surface-subtle));
}

.gallery-cover-image {
  display: block;
  width: 100%;
  height: 100%;
}

.gallery-cover-image.fit-cover {
  object-fit: cover;
}

.gallery-cover-image.fit-contain {
  object-fit: contain;
}

.gallery-cover-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  color: var(--jt-text-muted);
  font-size: 11px;
  line-height: 1.4;
  text-align: center;
  overflow-wrap: anywhere;
}

.gallery-cover-placeholder.state-oversized {
  color: var(--jt-text-secondary);
}

.gallery-cover-skeleton {
  width: 100%;
  height: 100%;
  background: color-mix(in srgb, var(--foreground) 7%, var(--jt-surface-subtle));
  opacity: 0.7;
}

.gallery-cover-skeleton.pulsing {
  animation: gallery-pulse 1.2s ease-in-out infinite;
}

.gallery-cover-count {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 1;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-round);
  background: color-mix(in srgb, var(--background) 82%, transparent);
  color: var(--jt-text);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  line-height: 16px;
}

.gallery-cover-zoom-btn {
  position: absolute;
  right: 6px;
  bottom: 6px;
  z-index: 2;
  display: inline-flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-round);
  background: color-mix(in srgb, var(--background) 82%, transparent);
  color: var(--jt-text);
  font-size: 12px;
  line-height: 1;
  opacity: 0;
  cursor: pointer;
  transition: opacity 120ms ease, background 120ms ease;
}

.gallery-card:hover .gallery-cover-zoom-btn {
  opacity: 1;
}

.gallery-card:focus-within .gallery-cover-zoom-btn,
.gallery-cover-zoom-btn:focus-visible {
  opacity: 1;
}

.gallery-cover-zoom-btn:hover,
.gallery-cover-zoom-btn:focus-visible {
  background: var(--accent);
  outline: none;
}

.gallery-cover-zoom-btn:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.gallery-card-body {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px 10px;
}

.gallery-card-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}

.gallery-card-title {
  min-width: 0;
  color: var(--jt-text);
  font-size: 12.5px;
  font-weight: 550;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.gallery-card-menu-button {
  display: inline-flex;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.gallery-card-menu-button:hover {
  background: var(--accent);
  color: var(--jt-text);
}

.gallery-card-menu-button:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.gallery-card-fields {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.gallery-card-field {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
}

.gallery-card-field-label {
  width: 58px;
  flex-shrink: 0;
  overflow: hidden;
  color: var(--jt-text-muted);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gallery-card-field-value {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px;
  color: var(--jt-text);
  font-size: 11px;
}

.gallery-field-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gallery-empty-value {
  color: var(--jt-text-muted);
}

.gallery-option-pill {
  display: inline-flex;
  max-width: 100%;
  height: 18px;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-round);
  background: color-mix(in srgb, var(--foreground) 4%, var(--background));
  color: var(--foreground);
  font-size: 10.5px;
  white-space: nowrap;
}

.gallery-option-dot {
  width: 5px;
  height: 5px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--muted-foreground);
}

.gallery-option-pill[data-color='blue'] .gallery-option-dot,
.gallery-option-pill[data-color='cyan'] .gallery-option-dot,
.gallery-option-pill[data-color='teal'] .gallery-option-dot {
  background: color-mix(in srgb, var(--callout-note) 55%, var(--muted-foreground));
}

.gallery-option-pill[data-color='green'] .gallery-option-dot,
.gallery-option-pill[data-color='lime'] .gallery-option-dot {
  background: color-mix(in srgb, var(--status-success) 55%, var(--muted-foreground));
}

.gallery-option-pill[data-color='amber'] .gallery-option-dot,
.gallery-option-pill[data-color='orange'] .gallery-option-dot,
.gallery-option-pill[data-color='yellow'] .gallery-option-dot {
  background: color-mix(in srgb, var(--status-warning) 55%, var(--muted-foreground));
}

.gallery-option-pill[data-color='red'] .gallery-option-dot,
.gallery-option-pill[data-color='pink'] .gallery-option-dot {
  background: color-mix(in srgb, var(--destructive) 50%, var(--muted-foreground));
}

.gallery-option-pill[data-color='purple'] .gallery-option-dot {
  background: color-mix(in srgb, var(--callout-important) 55%, var(--muted-foreground));
}

.gallery-relation-chip,
.gallery-attachment-chip {
  display: inline-flex;
  max-width: 130px;
  height: 18px;
  align-items: center;
  gap: 3px;
  padding: 0 5px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--secondary);
  color: var(--secondary-foreground);
  font-family: var(--jt-font-ui);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gallery-relation-chip {
  cursor: pointer;
}

.gallery-relation-chip:hover,
.gallery-relation-chip:focus-visible {
  background: var(--accent);
  outline: none;
}

.gallery-relation-chip:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.gallery-empty-guidance {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 48px 16px;
  color: var(--jt-text-secondary);
  text-align: center;
}

.gallery-empty-title {
  margin: 0;
  color: var(--jt-text);
  font-size: 13px;
  font-weight: 550;
}

.gallery-empty-description {
  max-width: 360px;
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
}

.gallery-empty-action {
  height: 28px;
  margin-top: 6px;
  padding: 0 12px;
  border: 1px solid var(--jt-border-strong);
  border-radius: var(--jt-radius-md);
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.gallery-empty-action:hover:not(:disabled) {
  background: var(--accent);
}

.gallery-empty-action:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.gallery-empty-action:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.gallery-card-menu {
  position: fixed;
  z-index: calc(var(--jt-sticky-overlay) + 10);
  display: flex;
  width: 176px;
  max-height: calc(100vh - 16px);
  flex-direction: column;
  gap: 1px;
  padding: 4px;
  overflow-y: auto;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-md);
  background: var(--popover);
  box-shadow: var(--jt-shadow-medium);
}

.gallery-menu-item {
  display: flex;
  height: 26px;
  align-items: center;
  padding: 0 8px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}

.gallery-menu-item:hover,
.gallery-menu-item:focus-visible {
  background: var(--accent);
  outline: none;
}

.gallery-menu-item.danger {
  color: var(--jt-danger);
}

.gallery-menu-divider {
  height: 1px;
  margin: 4px 0;
  background: var(--border);
}

@keyframes gallery-pulse {
  0%,
  100% {
    opacity: 0.45;
  }

  50% {
    opacity: 0.85;
  }
}

@media (prefers-reduced-motion: reduce) {
  .gallery-cover-skeleton.pulsing {
    animation: none;
  }
}
</style>
