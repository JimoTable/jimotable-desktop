import { ref } from 'vue'
import { defineStore } from 'pinia'

const LEFT_WIDTH_KEY = 'jt-left-sidebar-width'
const RIGHT_WIDTH_KEY = 'jt-right-inspector-width'
const LEFT_VISIBLE_KEY = 'jt-left-sidebar-visible'

export const LEFT_SIDEBAR_DEFAULT_WIDTH = 248
export const LEFT_SIDEBAR_MIN_WIDTH = 200
export const LEFT_SIDEBAR_MAX_WIDTH = 420
export const RIGHT_INSPECTOR_DEFAULT_WIDTH = 340
export const RIGHT_INSPECTOR_MIN_WIDTH = 280
export const RIGHT_INSPECTOR_MAX_WIDTH = 560
const MAIN_MIN_WIDTH = 360
const DOCKED_LAYOUT_MIN_VIEWPORT = 1080

function safeGetItem(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') {
      return null
    }
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeSetItem(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value)
    }
  } catch {
    // Private mode and quota failures degrade to in-memory layout state.
  }
}

function readWidth(key: string, fallback: number, min: number, max: number): number {
  const raw = safeGetItem(key)
  if (raw === null) {
    return fallback
  }
  const value = Number(raw)
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback
}

function readVisible(): boolean {
  return safeGetItem(LEFT_VISIBLE_KEY) !== 'false'
}

function viewportWidth(): number {
  return typeof window === 'undefined' ? 1440 : window.innerWidth
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(min, value), Math.max(min, max))
}

export const useLayoutStore = defineStore('layout', () => {
  const leftWidth = ref(
    readWidth(LEFT_WIDTH_KEY, LEFT_SIDEBAR_DEFAULT_WIDTH, LEFT_SIDEBAR_MIN_WIDTH, LEFT_SIDEBAR_MAX_WIDTH)
  )
  const rightWidth = ref(
    readWidth(
      RIGHT_WIDTH_KEY,
      RIGHT_INSPECTOR_DEFAULT_WIDTH,
      RIGHT_INSPECTOR_MIN_WIDTH,
      RIGHT_INSPECTOR_MAX_WIDTH
    )
  )
  const leftVisible = ref(readVisible())
  const rightVisible = ref(true)

  function persist(): void {
    safeSetItem(LEFT_WIDTH_KEY, String(leftWidth.value))
    safeSetItem(RIGHT_WIDTH_KEY, String(rightWidth.value))
    safeSetItem(LEFT_VISIBLE_KEY, String(leftVisible.value))
  }

  function reconcile(): void {
    const viewport = viewportWidth()
    const rightDocked = rightVisible.value && viewport >= DOCKED_LAYOUT_MIN_VIEWPORT
    const leftMax = Math.min(
      LEFT_SIDEBAR_MAX_WIDTH,
      viewport - (rightDocked ? rightWidth.value : 0) - MAIN_MIN_WIDTH
    )
    leftWidth.value = clamp(leftWidth.value, LEFT_SIDEBAR_MIN_WIDTH, Math.max(LEFT_SIDEBAR_MIN_WIDTH, leftMax))
    if (rightDocked) {
      const rightMax = Math.min(
        RIGHT_INSPECTOR_MAX_WIDTH,
        viewport - (leftVisible.value ? leftWidth.value : 0) - MAIN_MIN_WIDTH
      )
      rightWidth.value = clamp(
        rightWidth.value,
        RIGHT_INSPECTOR_MIN_WIDTH,
        Math.max(RIGHT_INSPECTOR_MIN_WIDTH, rightMax)
      )
    } else {
      rightWidth.value = clamp(
        rightWidth.value,
        RIGHT_INSPECTOR_MIN_WIDTH,
        RIGHT_INSPECTOR_MAX_WIDTH
      )
    }
  }

  reconcile()

  function setLeftWidth(width: number): void {
    leftWidth.value = clamp(width, LEFT_SIDEBAR_MIN_WIDTH, LEFT_SIDEBAR_MAX_WIDTH)
    reconcile()
    persist()
  }

  function resetLeftWidth(): void {
    leftWidth.value = LEFT_SIDEBAR_DEFAULT_WIDTH
    reconcile()
    persist()
  }

  function setRightWidth(width: number): void {
    rightWidth.value = clamp(width, RIGHT_INSPECTOR_MIN_WIDTH, RIGHT_INSPECTOR_MAX_WIDTH)
    reconcile()
    persist()
  }

  function resetRightWidth(): void {
    rightWidth.value = RIGHT_INSPECTOR_DEFAULT_WIDTH
    reconcile()
    persist()
  }

  function setRightVisible(visible: boolean): void {
    rightVisible.value = visible
    reconcile()
    persist()
  }

  function toggleLeftVisible(): void {
    leftVisible.value = !leftVisible.value
    reconcile()
    persist()
  }

  function showLeft(): void {
    leftVisible.value = true
    reconcile()
    persist()
  }

  function handleViewportResize(): void {
    reconcile()
    persist()
  }

  return {
    leftWidth,
    rightWidth,
    leftVisible,
    rightVisible,
    setLeftWidth,
    resetLeftWidth,
    setRightWidth,
    resetRightWidth,
    setRightVisible,
    toggleLeftVisible,
    showLeft,
    handleViewportResize,
    reconcile
  }
})
