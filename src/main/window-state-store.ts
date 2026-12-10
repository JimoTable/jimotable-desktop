import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync
} from 'node:fs'
import { dirname, join } from 'node:path'

export interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  isMaximized: boolean
}

export interface WindowStateDefaults {
  width: number
  height: number
  isMaximized: boolean
}

export interface WindowRectangle {
  x: number
  y: number
  width: number
  height: number
}

/** Structural subset of Electron's Display so the resolver stays unit-testable in plain Node. */
export interface WindowDisplayArea {
  workArea: WindowRectangle
}

export interface RestoredWindowBounds {
  width: number
  height: number
  isMaximized: boolean
  x?: number
  y?: number
  /** Native minimum sizes, capped so a sub-minimum work area stays consistent. */
  minWidth: number
  minHeight: number
}

export const WINDOW_STATE_DEFAULTS: WindowStateDefaults = {
  width: 1360,
  height: 860,
  isMaximized: false
}

export const MIN_WINDOW_WIDTH = 960
export const MIN_WINDOW_HEIGHT = 640
// Reject malformed-but-valid JSON such as `width: 1e100` before it reaches BrowserWindow.
export const MAX_WINDOW_DIMENSION = 16384

const MIN_VISIBLE_WIDTH = 120
const MIN_TITLEBAR_VISIBLE_INSET = 40
const DEBOUNCE_MS = 300

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function normalizeDimension(value: unknown, fallback: number): number {
  return isFiniteNumber(value) && value > 0 && value <= MAX_WINDOW_DIMENSION
    ? Math.round(value)
    : fallback
}

function normalizeCoordinate(value: unknown): number | undefined {
  return isFiniteNumber(value) && Math.abs(value) <= MAX_WINDOW_DIMENSION
    ? Math.round(value)
    : undefined
}

function intersectionArea(a: WindowRectangle, b: WindowRectangle): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

/** Picks the display showing the largest share of the saved rectangle. */
function bestMatchingDisplay(
  candidate: WindowRectangle,
  displays: readonly WindowDisplayArea[]
): WindowDisplayArea | undefined {
  let best: WindowDisplayArea | undefined
  let bestArea = 0
  for (const display of displays) {
    const area = intersectionArea(candidate, display.workArea)
    if (area > bestArea) {
      best = display
      bestArea = area
    }
  }
  return best
}

/**
 * Restores a saved rectangle only inside a real display: dimensions are bounded to native integer
 * limits and clamped to the best-matching work area, and the titlebar is kept reachable. Valid
 * negative coordinates on left/top monitors survive because every clamp is work-area relative.
 */
export function resolveRestoredWindowBounds(
  saved: Partial<WindowState> | null | undefined,
  displays: readonly WindowDisplayArea[],
  primaryDisplay: WindowDisplayArea | undefined,
  defaults: WindowStateDefaults = WINDOW_STATE_DEFAULTS
): RestoredWindowBounds {
  const width = Math.max(normalizeDimension(saved?.width, defaults.width), MIN_WINDOW_WIDTH)
  const height = Math.max(normalizeDimension(saved?.height, defaults.height), MIN_WINDOW_HEIGHT)
  const isMaximized =
    typeof saved?.isMaximized === 'boolean' ? saved.isMaximized : defaults.isMaximized
  const savedX = normalizeCoordinate(saved?.x)
  const savedY = normalizeCoordinate(saved?.y)
  const hasSavedPosition = savedX !== undefined && savedY !== undefined
  const matchingDisplay = hasSavedPosition
    ? bestMatchingDisplay({ x: savedX, y: savedY, width, height }, displays)
    : undefined
  const primary = primaryDisplay ?? displays[0]
  const targetDisplay = matchingDisplay ?? primary
  if (!targetDisplay) {
    return {
      width,
      height,
      isMaximized,
      minWidth: Math.min(MIN_WINDOW_WIDTH, width),
      minHeight: Math.min(MIN_WINDOW_HEIGHT, height)
    }
  }
  const workArea = targetDisplay.workArea
  const workWidth = Math.max(1, Math.round(workArea.width))
  const workHeight = Math.max(1, Math.round(workArea.height))
  const clampedWidth = Math.max(1, Math.min(width, workWidth))
  const clampedHeight = Math.max(1, Math.min(height, workHeight))
  const minWidth = Math.min(MIN_WINDOW_WIDTH, workWidth)
  const minHeight = Math.min(MIN_WINDOW_HEIGHT, workHeight)
  if (!hasSavedPosition || matchingDisplay === undefined) {
    // No matching display: let Electron center on the primary display at a safe size.
    return {
      width: clampedWidth,
      height: clampedHeight,
      isMaximized,
      minWidth,
      minHeight
    }
  }
  const minX = workArea.x - clampedWidth + MIN_VISIBLE_WIDTH
  const maxX = workArea.x + workArea.width - MIN_VISIBLE_WIDTH
  const minY = workArea.y
  const maxY = Math.max(
    minY,
    workArea.y + workArea.height - MIN_TITLEBAR_VISIBLE_INSET
  )
  return {
    x: Math.min(Math.max(savedX as number, minX), maxX),
    y: Math.min(Math.max(savedY as number, minY), maxY),
    width: clampedWidth,
    height: clampedHeight,
    isMaximized,
    minWidth,
    minHeight
  }
}

function readOptionalState(filePath: string): WindowState | null {
  let text: string
  try {
    text = readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null
  }
  const record = parsed as Record<string, unknown>
  const state: WindowState = {
    width: normalizeDimension(record.width, WINDOW_STATE_DEFAULTS.width),
    height: normalizeDimension(record.height, WINDOW_STATE_DEFAULTS.height),
    isMaximized:
      typeof record.isMaximized === 'boolean'
        ? record.isMaximized
        : WINDOW_STATE_DEFAULTS.isMaximized
  }
  const x = normalizeCoordinate(record.x)
  const y = normalizeCoordinate(record.y)
  if (x !== undefined && y !== undefined) {
    state.x = x
    state.y = y
  }
  return state
}

/** Persists the last normal window rectangle as `<userData>/window-state.json`. */
export class WindowStateStore {
  constructor(readonly filePath: string) {}

  static forUserData(userDataDir: string): WindowStateStore {
    return new WindowStateStore(join(userDataDir, 'window-state.json'))
  }

  load(): WindowState {
    return (
      readOptionalState(this.filePath) ?? {
        width: WINDOW_STATE_DEFAULTS.width,
        height: WINDOW_STATE_DEFAULTS.height,
        isMaximized: WINDOW_STATE_DEFAULTS.isMaximized
      }
    )
  }

  save(state: WindowState): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const temporaryPath = `${this.filePath}.${process.pid}.tmp`
    try {
      const descriptor = openSync(temporaryPath, 'w', 0o600)
      try {
        writeSync(descriptor, JSON.stringify(state))
        fsyncSync(descriptor)
      } finally {
        closeSync(descriptor)
      }
      renameSync(temporaryPath, this.filePath)
    } catch (error) {
      rmSync(temporaryPath, { force: true })
      throw error
    }
  }
}

export interface WindowStateTarget {
  getNormalBounds(): WindowRectangle
  isMaximized(): boolean
  isDestroyed?(): boolean
  isVisible?(): boolean
  on(event: WindowStateEvent, listener: () => void): unknown
  removeListener?(event: WindowStateEvent, listener: () => void): unknown
}

type WindowStateEvent = 'resize' | 'move' | 'maximize' | 'unmaximize' | 'close'

export interface WindowStatePersistence {
  flush(): void
  dispose(): void
}

export interface WindowStatePersistenceOptions {
  debounceMs?: number
  /**
   * Background launches intentionally never present or maximize the window. Keep the restored
   * maximize preference until the window is actually visible and reports real user events.
   */
  preserveMaximizedUntilVisible?: boolean
  initialIsMaximized?: boolean
}

/**
 * Saves debounced normal bounds so maximizing never clobbers the restore rectangle, and flushes
 * synchronously on close so the next launch always sees the final geometry.
 */
export function attachWindowStatePersistence(
  win: WindowStateTarget,
  store: WindowStateStore,
  options: number | WindowStatePersistenceOptions = DEBOUNCE_MS
): WindowStatePersistence {
  const config: WindowStatePersistenceOptions =
    typeof options === 'number' ? { debounceMs: options } : options
  const debounceMs = config.debounceMs ?? DEBOUNCE_MS
  const preserveMaximized = config.preserveMaximizedUntilVisible === true
  let timer: NodeJS.Timeout | undefined
  // Only a visible window reporting a maximize/unmaximize may overwrite the restored preference.
  let presentedMaximized: boolean | undefined
  const capture = (): void => {
    if (win.isDestroyed?.() === true) {
      return
    }
    try {
      const bounds = win.getNormalBounds()
      let isMaximized = win.isMaximized()
      if (preserveMaximized) {
        if (presentedMaximized === undefined && win.isVisible?.() === true) {
          presentedMaximized = isMaximized
        }
        isMaximized = presentedMaximized ?? config.initialIsMaximized ?? isMaximized
      }
      store.save({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        isMaximized
      })
    } catch {
      // Window state is best-effort metadata; a read-only profile must never block quitting.
    }
  }
  const schedule = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    timer = setTimeout(() => {
      timer = undefined
      capture()
    }, debounceMs)
    timer.unref?.()
  }
  const onMaximizeState = (): void => {
    if (preserveMaximized) {
      presentedMaximized = win.isVisible?.() === false ? presentedMaximized : win.isMaximized()
    }
    schedule()
  }
  const flush = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    capture()
  }
  const events: WindowStateEvent[] = ['resize', 'move', 'maximize', 'unmaximize']
  for (const event of events) {
    win.on(event, event === 'maximize' || event === 'unmaximize' ? onMaximizeState : schedule)
  }
  win.on('close', flush)
  return {
    flush,
    dispose: () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      for (const event of [...events, 'close'] as WindowStateEvent[]) {
        const listener =
          event === 'close'
            ? flush
            : event === 'maximize' || event === 'unmaximize'
              ? onMaximizeState
              : schedule
        win.removeListener?.(event, listener)
      }
    }
  }
}
