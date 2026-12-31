import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import type { AttachmentItemMetadata } from '@shared/catalog/catalog-types'
import { isSafeGalleryImageMime } from '../query/gallery-view-model'
import { useWorkspaceStore } from './workspace-store'

export interface ImagePreviewContext {
  title?: string
}

export const useImagePreviewStore = defineStore('image-preview', () => {
  const visible = ref(false)
  const items = ref<AttachmentItemMetadata[]>([])
  const currentIndex = ref(0)
  const title = ref<string | null>(null)

  const currentItem = computed<AttachmentItemMetadata | null>(
    () => items.value[currentIndex.value] ?? null
  )
  const totalCount = computed(() => items.value.length)
  const hasPrev = computed(() => currentIndex.value > 0)
  const hasNext = computed(
    () => currentIndex.value >= 0 && currentIndex.value < items.value.length - 1
  )

  function open(
    rawItems: readonly AttachmentItemMetadata[],
    initialIndex = 0,
    context?: ImagePreviewContext
  ): void {
    const candidates = Array.isArray(rawItems) ? rawItems : []
    const filtered = candidates.filter(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        typeof item.mimeType === 'string' &&
        isSafeGalleryImageMime(item.mimeType)
    )
    if (filtered.length === 0) {
      return
    }
    const requestedIndex = Number.isFinite(initialIndex) ? Math.trunc(initialIndex) : 0
    const clampedIndex = Math.min(Math.max(0, requestedIndex), filtered.length - 1)
    items.value = filtered
    currentIndex.value = clampedIndex
    const trimmedTitle = context?.title?.trim()
    title.value = trimmedTitle ? trimmedTitle : null
    visible.value = true
  }

  function close(): void {
    visible.value = false
    items.value = []
    currentIndex.value = 0
    title.value = null
  }

  function prev(): void {
    if (hasPrev.value) {
      currentIndex.value -= 1
    }
  }

  function next(): void {
    if (hasNext.value) {
      currentIndex.value += 1
    }
  }

  function goTo(index: number): void {
    if (!Number.isFinite(index) || items.value.length === 0) {
      return
    }
    currentIndex.value = Math.min(
      Math.max(0, Math.trunc(index)),
      items.value.length - 1
    )
  }

  const workspace = useWorkspaceStore()
  watch(
    () => workspace.activeBaseId,
    (nextBaseId, previousBaseId) => {
      if (nextBaseId !== previousBaseId) {
        close()
      }
    }
  )

  return {
    visible,
    items,
    currentIndex,
    title,
    currentItem,
    totalCount,
    hasPrev,
    hasNext,
    open,
    close,
    prev,
    next,
    goTo
  }
})
