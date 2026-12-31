<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  watch
} from 'vue'
import type { AttachmentItemMetadata } from '@shared/catalog/catalog-types'
import { readableJimoErrorMessage } from '../api/jimo-error-message'
import { runtimeApi } from '../api/runtime-transport'
import { base64ToBytes } from '../transfer/base64-bytes'
import { isSafeGalleryImageMime } from '../query/gallery-view-model'
import { useImagePreviewStore } from '../stores/image-preview-store'

interface ReadAttachmentResult {
  metadata: AttachmentItemMetadata
  bytesBase64: string
}

type ImageAttachmentReader = (attachmentId: string) => Promise<ReadAttachmentResult>

const props = withDefaults(
  defineProps<{
    readAttachmentBytes?: ImageAttachmentReader | null
  }>(),
  {
    readAttachmentBytes: null
  }
)

const ZOOM_MIN = 0.25
const ZOOM_MAX = 4
const ZOOM_STEP = 0.25
const MAX_CACHE_ENTRIES = 5

interface CacheEntry {
  url: string
  blob: Blob
  metadata: AttachmentItemMetadata
}

const imagePreview = useImagePreviewStore()

const dialogRef = ref<HTMLElement | null>(null)
const scale = ref(1)
const rotation = ref(0)
const panX = ref(0)
const panY = ref(0)
const isDragging = ref(false)
const currentUrl = ref<string | null>(null)
const loading = ref(false)
const loadError = ref<string | null>(null)
const downloadError = ref<string | null>(null)
const downloadBusy = ref(false)

const cache = new Map<string, CacheEntry>()
let loadSeq = 0
let previousActiveElement: HTMLElement | null = null
let dragStart: { x: number; y: number; panX: number; panY: number } | null = null
let componentUnmounted = false

const zoomPercent = computed(() => Math.round(scale.value * 100))
const imageTransform = computed(
  () =>
    `translate(${panX.value}px, ${panY.value}px) scale(${scale.value}) rotate(${rotation.value}deg)`
)

function reader(): ImageAttachmentReader {
  return props.readAttachmentBytes ?? ((attachmentId) => runtimeApi.readAttachmentBytes(attachmentId))
}

function formatFileSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
    return ''
  }
  if (sizeBytes < 1024) {
    return `${sizeBytes} B`
  }
  if (sizeBytes < 1024 * 1024) {
    return `${(sizeBytes / 1024).toFixed(1)} KB`
  }
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`
}

function detachDragListeners(): void {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', endDrag)
  window.removeEventListener('pointercancel', endDrag)
  window.removeEventListener('blur', endDrag)
}

function resetPan(): void {
  isDragging.value = false
  dragStart = null
  detachDragListeners()
  panX.value = 0
  panY.value = 0
}

function setScale(next: number): void {
  const clamped = Math.min(
    ZOOM_MAX,
    Math.max(ZOOM_MIN, Math.round(next / ZOOM_STEP) * ZOOM_STEP)
  )
  scale.value = Number(clamped.toFixed(2))
  if (scale.value <= 1) {
    resetPan()
  }
}

function zoomIn(): void {
  setScale(scale.value + ZOOM_STEP)
}

function zoomOut(): void {
  setScale(scale.value - ZOOM_STEP)
}

function resetFit(): void {
  setScale(1)
  resetPan()
}

function resetAll(): void {
  rotation.value = 0
  resetFit()
}

function rotateClockwise(): void {
  rotation.value = (rotation.value + 90) % 360
}

function toggleDoubleClickZoom(): void {
  setScale(scale.value === 1 ? 2 : 1)
}

function onWheel(event: WheelEvent): void {
  if (!imagePreview.visible) {
    return
  }
  if (event.cancelable) {
    event.preventDefault()
  }
  if (event.deltaY === 0) {
    return
  }
  setScale(scale.value + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP))
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || scale.value <= 1) {
    return
  }
  detachDragListeners()
  dragStart = {
    x: event.clientX,
    y: event.clientY,
    panX: panX.value,
    panY: panY.value
  }
  isDragging.value = true
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', endDrag)
  window.addEventListener('pointercancel', endDrag)
  window.addEventListener('blur', endDrag)
}

function onPointerMove(event: PointerEvent): void {
  if (!isDragging.value || !dragStart) {
    return
  }
  panX.value = dragStart.panX + (event.clientX - dragStart.x)
  panY.value = dragStart.panY + (event.clientY - dragStart.y)
}

function endDrag(): void {
  if (!isDragging.value) {
    return
  }
  isDragging.value = false
  dragStart = null
  detachDragListeners()
}

function getCachedEntry(attachmentId: string): CacheEntry | null {
  const entry = cache.get(attachmentId)
  if (!entry) {
    return null
  }
  cache.delete(attachmentId)
  cache.set(attachmentId, entry)
  return entry
}

function evictCacheOverflow(protectedId: string | null): void {
  while (cache.size > MAX_CACHE_ENTRIES) {
    let victimId: string | null = null
    for (const key of cache.keys()) {
      if (key !== protectedId) {
        victimId = key
        break
      }
    }
    if (!victimId) {
      return
    }
    const victim = cache.get(victimId) as CacheEntry
    cache.delete(victimId)
    URL.revokeObjectURL(victim.url)
  }
}

function rememberCache(
  attachmentId: string,
  blob: Blob,
  url: string,
  metadata: AttachmentItemMetadata
): void {
  const existing = cache.get(attachmentId)
  if (existing) {
    cache.delete(attachmentId)
    if (existing.url !== url) {
      URL.revokeObjectURL(existing.url)
    }
  }
  cache.set(attachmentId, { url, blob, metadata })
  evictCacheOverflow(attachmentId)
}

async function loadAttachment(attachmentId: string): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  loadError.value = null
  downloadError.value = null
  currentUrl.value = null

  const cached = getCachedEntry(attachmentId)
  if (cached) {
    if (
      seq !== loadSeq ||
      !imagePreview.visible ||
      imagePreview.currentItem?.attachmentId !== attachmentId
    ) {
      return
    }
    loading.value = false
    currentUrl.value = cached.url
    return
  }

  try {
    const attachment = await reader()(attachmentId)
    if (
      seq !== loadSeq ||
      componentUnmounted ||
      !imagePreview.visible ||
      imagePreview.currentItem?.attachmentId !== attachmentId
    ) {
      return
    }
    const mimeType = attachment?.metadata?.mimeType
    if (typeof mimeType !== 'string' || !isSafeGalleryImageMime(mimeType)) {
      throw new Error('当前图片文件类型不受支持，请下载后查看')
    }
    let bytes: Uint8Array
    try {
      bytes = base64ToBytes(attachment.bytesBase64 ?? '')
    } catch {
      throw new Error('图片数据解析失败，请重试或下载原图')
    }
    if (bytes.byteLength === 0) {
      throw new Error('图片数据解析失败，请重试或下载原图')
    }
    const blob = new Blob([bytes], { type: mimeType.trim().toLowerCase() })
    const url = URL.createObjectURL(blob)
    if (
      seq !== loadSeq ||
      componentUnmounted ||
      !imagePreview.visible ||
      imagePreview.currentItem?.attachmentId !== attachmentId
    ) {
      URL.revokeObjectURL(url)
      return
    }
    rememberCache(attachmentId, blob, url, attachment.metadata)
    loading.value = false
    currentUrl.value = url
  } catch (cause) {
    if (
      seq !== loadSeq ||
      componentUnmounted ||
      !imagePreview.visible ||
      imagePreview.currentItem?.attachmentId !== attachmentId
    ) {
      return
    }
    loading.value = false
    currentUrl.value = null
    loadError.value = readableJimoErrorMessage(cause)
  }
}

function retryLoad(): void {
  const item = imagePreview.currentItem
  if (!item) {
    return
  }
  void loadAttachment(item.attachmentId)
}

async function downloadCurrent(): Promise<void> {
  const item = imagePreview.currentItem
  if (!item || downloadBusy.value) {
    return
  }
  downloadBusy.value = true
  downloadError.value = null
  try {
    const cached = cache.get(item.attachmentId)
    let blob: Blob
    let fileName = item.fileName
    if (cached) {
      blob = cached.blob
      fileName = cached.metadata.fileName || item.fileName
    } else {
      const attachment = await reader()(item.attachmentId)
      if (componentUnmounted) {
        return
      }
      let bytes: Uint8Array
      try {
        bytes = base64ToBytes(attachment.bytesBase64 ?? '')
      } catch {
        throw new Error('文件数据解析失败，无法下载')
      }
      const mimeType =
        attachment.metadata?.mimeType || item.mimeType || 'application/octet-stream'
      blob = new Blob([bytes], { type: mimeType })
      fileName = attachment.metadata?.fileName || item.fileName
    }
    const tempUrl = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = tempUrl
    anchor.download = fileName || 'download'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    void nextTick(() => {
      URL.revokeObjectURL(tempUrl)
    })
  } catch (cause) {
    downloadError.value = readableJimoErrorMessage(cause)
  } finally {
    downloadBusy.value = false
  }
}

function handleOpen(): void {
  previousActiveElement =
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  downloadError.value = null
  resetAll()
  void nextTick(() => {
    if (!componentUnmounted) {
      dialogRef.value?.focus()
    }
  })
}

function releaseCacheAfterFlush(
  urls: string[],
  trigger: HTMLElement | null
): void {
  void nextTick(() => {
    for (const url of urls) {
      URL.revokeObjectURL(url)
    }
    if (
      !componentUnmounted &&
      !imagePreview.visible &&
      trigger &&
      trigger.isConnected
    ) {
      trigger.focus()
    }
  })
}

function handleClose(): void {
  loadSeq += 1
  currentUrl.value = null
  loading.value = false
  loadError.value = null
  downloadError.value = null
  resetAll()
  const urls = Array.from(cache.values(), (entry) => entry.url)
  cache.clear()
  const trigger = previousActiveElement
  previousActiveElement = null
  releaseCacheAfterFlush(urls, trigger)
}

function closeLightbox(): void {
  imagePreview.close()
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (!imagePreview.visible || event.isComposing) {
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return
  }
  const key = event.key
  if (key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    imagePreview.close()
    return
  }
  if ((key === 'ArrowLeft' || key === 'ArrowRight') && imagePreview.totalCount > 1) {
    event.preventDefault()
    event.stopPropagation()
    if (key === 'ArrowLeft') {
      imagePreview.prev()
    } else {
      imagePreview.next()
    }
    return
  }
  if (key === '+' || key === '=') {
    event.preventDefault()
    zoomIn()
    return
  }
  if (key === '-') {
    event.preventDefault()
    zoomOut()
    return
  }
  if (key === '0') {
    event.preventDefault()
    resetAll()
    return
  }
  if (key === 'r' || key === 'R') {
    event.preventDefault()
    rotateClockwise()
  }
}

watch(
  () => [imagePreview.visible, imagePreview.currentItem?.attachmentId ?? null] as const,
  (next, previous) => {
    const visible = next[0]
    const attachmentId = next[1]
    const wasVisible = previous?.[0] ?? false
    const previousAttachmentId = previous?.[1] ?? null
    if (visible && (!wasVisible || attachmentId !== previousAttachmentId)) {
      if (!wasVisible) {
        handleOpen()
      } else {
        resetAll()
      }
      if (attachmentId) {
        void loadAttachment(attachmentId)
      } else {
        loadSeq += 1
        currentUrl.value = null
        loading.value = false
        loadError.value = null
      }
    } else if (!visible && wasVisible) {
      handleClose()
    }
  },
  { immediate: true }
)

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
})

onUnmounted(() => {
  componentUnmounted = true
  window.removeEventListener('keydown', onWindowKeydown)
  detachDragListeners()
  loadSeq += 1
  currentUrl.value = null
  const urls = Array.from(cache.values(), (entry) => entry.url)
  cache.clear()
  for (const url of urls) {
    URL.revokeObjectURL(url)
  }
  previousActiveElement = null
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="imagePreview.visible && imagePreview.currentItem"
      ref="dialogRef"
      class="image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      tabindex="-1"
      @click.self="closeLightbox"
      @wheel="onWheel"
    >
      <header class="lightbox-toolbar" @click.stop>
        <div class="lightbox-meta">
          <span v-if="imagePreview.title" class="lightbox-title">
            {{ imagePreview.title }}
          </span>
          <span class="lightbox-filename" :title="imagePreview.currentItem.fileName">
            {{ imagePreview.currentItem.fileName }}
          </span>
          <span class="lightbox-filesize">
            {{ formatFileSize(imagePreview.currentItem.sizeBytes) }}
          </span>
          <span v-if="imagePreview.totalCount > 1" class="lightbox-counter">
            {{ imagePreview.currentIndex + 1 }} / {{ imagePreview.totalCount }}
          </span>
          <span v-if="downloadError" class="lightbox-download-error" role="alert">
            {{ downloadError }}
          </span>
        </div>
        <div class="lightbox-actions">
          <button
            type="button"
            class="lightbox-action"
            aria-label="缩小"
            title="缩小 (-)"
            @click="zoomOut"
          >
            -
          </button>
          <button
            type="button"
            class="lightbox-action lightbox-zoom-value"
            aria-label="重置缩放"
            title="重置为适应窗口 (0)"
            @click="resetFit"
          >
            {{ zoomPercent }}%
          </button>
          <button
            type="button"
            class="lightbox-action"
            aria-label="放大"
            title="放大 (+)"
            @click="zoomIn"
          >
            +
          </button>
          <button
            type="button"
            class="lightbox-action"
            aria-label="旋转 90°"
            title="向右旋转 90° (R)"
            @click="rotateClockwise"
          >
            R
          </button>
          <button
            type="button"
            class="lightbox-action"
            aria-label="下载原图"
            title="下载原图"
            :disabled="downloadBusy"
            @click="downloadCurrent"
          >
            下载
          </button>
          <button
            type="button"
            class="lightbox-action lightbox-close"
            aria-label="关闭图片预览"
            title="关闭 (Esc)"
            @click="closeLightbox"
          >
            ×
          </button>
        </div>
      </header>

      <div class="lightbox-canvas" @click.self="closeLightbox">
        <button
          v-if="imagePreview.totalCount > 1"
          type="button"
          class="lightbox-nav lightbox-prev"
          aria-label="上一张"
          title="上一张 (←)"
          :disabled="!imagePreview.hasPrev"
          @click.stop="imagePreview.prev()"
        >
          ‹
        </button>

        <div class="lightbox-stage" @click.self="closeLightbox">
          <div v-if="loading" class="lightbox-loading" role="status">
            <span class="lightbox-spinner" aria-hidden="true" />
            <span>正在加载图片…</span>
          </div>
          <div v-else-if="loadError" class="lightbox-error" role="alert">
            <p class="lightbox-error-text">{{ loadError }}</p>
            <div class="lightbox-error-actions">
              <button
                type="button"
                class="lightbox-error-primary"
                @click.stop="retryLoad"
              >
                重试
              </button>
              <button
                type="button"
                class="lightbox-error-secondary"
                :disabled="downloadBusy"
                @click.stop="downloadCurrent"
              >
                下载原图
              </button>
            </div>
          </div>
          <img
            v-else-if="currentUrl"
            class="lightbox-image"
            :class="{ 'can-pan': scale > 1, dragging: isDragging }"
            :src="currentUrl"
            :alt="imagePreview.currentItem.fileName"
            :style="{ transform: imageTransform }"
            draggable="false"
            @click.stop
            @dblclick.stop="toggleDoubleClickZoom"
            @pointerdown="onPointerDown"
          />
        </div>

        <button
          v-if="imagePreview.totalCount > 1"
          type="button"
          class="lightbox-nav lightbox-next"
          aria-label="下一张"
          title="下一张 (→)"
          :disabled="!imagePreview.hasNext"
          @click.stop="imagePreview.next()"
        >
          ›
        </button>

        <div
          v-if="imagePreview.totalCount > 1"
          class="lightbox-dots"
          role="tablist"
          aria-label="图片列表"
        >
          <button
            v-for="(item, index) in imagePreview.items"
            :key="item.attachmentId"
            type="button"
            class="lightbox-dot"
            :class="{ active: imagePreview.currentIndex === index }"
            :aria-label="`查看第 ${index + 1} 张图片`"
            :aria-current="imagePreview.currentIndex === index ? 'true' : undefined"
            @click.stop="imagePreview.goTo(index)"
          />
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.image-lightbox {
  position: fixed;
  inset: 0;
  z-index: calc(var(--jt-sticky-overlay) + 30);
  display: flex;
  flex-direction: column;
  outline: none;
  background: var(--floating-surface);
  backdrop-filter: blur(18px);
  color: var(--foreground);
}

.lightbox-toolbar {
  box-sizing: border-box;
  display: flex;
  min-height: 48px;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 16px;
  border-bottom: 1px solid var(--floating-border);
  background: color-mix(in srgb, var(--background) 72%, transparent);
}

.lightbox-meta {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 10px;
  color: var(--jt-text-secondary);
  font-size: 12px;
}

.lightbox-title {
  max-width: 220px;
  overflow: hidden;
  color: var(--foreground);
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lightbox-filename {
  max-width: 260px;
  overflow: hidden;
  color: var(--foreground);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lightbox-filesize,
.lightbox-counter {
  flex-shrink: 0;
  color: var(--muted-foreground);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.lightbox-counter {
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-round);
}

.lightbox-download-error {
  overflow: hidden;
  max-width: 220px;
  color: var(--jt-danger);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lightbox-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
}

.lightbox-action {
  display: inline-flex;
  height: 28px;
  min-width: 28px;
  align-items: center;
  justify-content: center;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.lightbox-action:hover:not(:disabled),
.lightbox-action:focus-visible:not(:disabled) {
  border-color: var(--border);
  background: var(--accent);
  outline: none;
}

.lightbox-action:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.lightbox-action:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.lightbox-zoom-value {
  min-width: 52px;
  font-variant-numeric: tabular-nums;
}

.lightbox-close {
  font-size: 16px;
}

.lightbox-canvas {
  position: relative;
  display: flex;
  min-height: 0;
  flex: 1;
  align-items: center;
  justify-content: center;
  padding: 56px 72px 64px;
  overflow: hidden;
}

.lightbox-stage {
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.lightbox-image {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  transform-origin: center center;
  transition: transform 120ms ease;
  user-select: none;
}

.lightbox-image.can-pan {
  cursor: grab;
}

.lightbox-image.dragging {
  cursor: grabbing;
  transition: none;
}

.lightbox-nav {
  position: absolute;
  top: 50%;
  z-index: 2;
  display: inline-flex;
  width: 40px;
  height: 40px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-round);
  background: color-mix(in srgb, var(--background) 72%, transparent);
  color: var(--foreground);
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
  transform: translateY(-50%);
}

.lightbox-prev {
  left: 18px;
}

.lightbox-next {
  right: 18px;
}

.lightbox-nav:hover:not(:disabled),
.lightbox-nav:focus-visible:not(:disabled) {
  background: var(--accent);
  outline: none;
}

.lightbox-nav:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.lightbox-nav:disabled {
  opacity: 0.35;
  cursor: default;
}

.lightbox-dots {
  position: absolute;
  bottom: 18px;
  left: 50%;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 6px;
  transform: translateX(-50%);
}

.lightbox-dot {
  width: 8px;
  height: 8px;
  padding: 0;
  border: 0;
  border-radius: var(--jt-radius-round);
  background: color-mix(in srgb, var(--foreground) 24%, transparent);
  cursor: pointer;
}

.lightbox-dot.active {
  background: color-mix(in srgb, var(--foreground) 82%, transparent);
}

.lightbox-dot:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.lightbox-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  color: var(--jt-text-secondary);
  font-size: 12px;
}

.lightbox-spinner {
  width: 22px;
  height: 22px;
  border: 2px solid color-mix(in srgb, var(--foreground) 16%, transparent);
  border-top-color: var(--foreground);
  border-radius: 50%;
  animation: lightbox-spin 0.8s linear infinite;
}

.lightbox-error {
  display: flex;
  max-width: 420px;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 18px 20px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-lg);
  background: var(--jt-surface-elevated);
  box-shadow: var(--jt-shadow-low);
  text-align: center;
}

.lightbox-error-text {
  margin: 0;
  color: var(--foreground);
  font-size: 12px;
  line-height: 1.5;
}

.lightbox-error-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.lightbox-error-primary,
.lightbox-error-secondary {
  height: 28px;
  padding: 0 12px;
  border-radius: var(--jt-radius-md);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.lightbox-error-primary {
  border: 1px solid var(--primary);
  background: var(--primary);
  color: var(--primary-foreground);
}

.lightbox-error-secondary {
  border: 1px solid var(--jt-border-strong);
  background: var(--background);
  color: var(--foreground);
}

.lightbox-error-primary:hover:not(:disabled),
.lightbox-error-secondary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--primary) 86%, var(--background));
}

.lightbox-error-secondary:hover:not(:disabled) {
  background: var(--accent);
}

.lightbox-error-primary:focus-visible,
.lightbox-error-secondary:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.lightbox-error-primary:disabled,
.lightbox-error-secondary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

@keyframes lightbox-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .lightbox-image {
    transition: none;
  }

  .lightbox-spinner {
    animation: none;
  }
}
</style>
