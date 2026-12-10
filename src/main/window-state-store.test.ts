import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  attachWindowStatePersistence,
  MAX_WINDOW_DIMENSION,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  resolveRestoredWindowBounds,
  WINDOW_STATE_DEFAULTS,
  WindowStateStore,
  type WindowDisplayArea,
  type WindowRectangle,
  type WindowStateTarget
} from './window-state-store'

const temporaryDirectories: string[] = []

function createTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-window-state-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const PRIMARY: WindowDisplayArea = { workArea: { x: 0, y: 0, width: 1920, height: 1080 } }
const SECONDARY: WindowDisplayArea = { workArea: { x: 1920, y: 0, width: 1920, height: 1080 } }
const LEFT_MONITOR: WindowDisplayArea = { workArea: { x: -1920, y: 0, width: 1920, height: 1080 } }
const SMALL_SCREEN: WindowDisplayArea = { workArea: { x: 0, y: 0, width: 800, height: 500 } }

class FakeWindow implements WindowStateTarget {
  bounds: WindowRectangle
  maximized = false
  destroyed = false
  visible = true
  private readonly listeners = new Map<string, Set<() => void>>()

  constructor(bounds: WindowRectangle) {
    this.bounds = bounds
  }

  getNormalBounds(): WindowRectangle {
    return { ...this.bounds }
  }

  isMaximized(): boolean {
    return this.maximized
  }

  isVisible(): boolean {
    return this.visible
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  on(event: string, listener: () => void): this {
    const listeners = this.listeners.get(event) ?? new Set<() => void>()
    listeners.add(listener)
    this.listeners.set(event, listeners)
    return this
  }

  removeListener(event: string, listener: () => void): this {
    this.listeners.get(event)?.delete(listener)
    return this
  }

  emit(event: string): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener()
    }
  }
}

describe('window state store', () => {
  it('falls back to the desktop defaults when no state file exists', () => {
    const directory = createTempDirectory()
    const store = new WindowStateStore(join(directory, 'window-state.json'))
    expect(store.load()).toEqual(WINDOW_STATE_DEFAULTS)
    expect(resolveRestoredWindowBounds(store.load(), [PRIMARY], PRIMARY)).toEqual({
      width: 1360,
      height: 860,
      isMaximized: false,
      minWidth: MIN_WINDOW_WIDTH,
      minHeight: MIN_WINDOW_HEIGHT
    })
  })

  it('round-trips a saved rectangle with an atomic 0600 file', () => {
    const directory = createTempDirectory()
    const store = new WindowStateStore(join(directory, 'window-state.json'))
    store.save({ x: 120, y: 90, width: 1280, height: 800, isMaximized: false })
    expect(store.load()).toEqual({ x: 120, y: 90, width: 1280, height: 800, isMaximized: false })
    expect(JSON.parse(readFileSync(store.filePath, 'utf8'))).toMatchObject({ width: 1280 })
    if (process.platform !== 'win32') {
      expect(statSync(store.filePath).mode & 0o777).toBe(0o600)
    }
  })

  it('tolerates corrupt or partially invalid JSON', () => {
    const directory = createTempDirectory()
    const store = new WindowStateStore(join(directory, 'window-state.json'))
    mkdirSync(directory, { recursive: true })
    writeFileSync(store.filePath, '{not json', 'utf8')
    expect(store.load()).toEqual(WINDOW_STATE_DEFAULTS)
    writeFileSync(store.filePath, JSON.stringify({ width: 'wide', height: null }), 'utf8')
    expect(store.load()).toEqual(WINDOW_STATE_DEFAULTS)
    writeFileSync(store.filePath, '[]', 'utf8')
    expect(store.load()).toEqual(WINDOW_STATE_DEFAULTS)
  })

  it('restores bounds that remain visible on a connected display', () => {
    const restored = resolveRestoredWindowBounds(
      { x: 2100, y: 120, width: 1200, height: 800, isMaximized: true },
      [PRIMARY, SECONDARY],
      PRIMARY
    )
    expect(restored).toEqual({
      x: 2100,
      y: 120,
      width: 1200,
      height: 800,
      isMaximized: true,
      minWidth: MIN_WINDOW_WIDTH,
      minHeight: MIN_WINDOW_HEIGHT
    })
  })

  it('centers on the primary display when the saved monitor is gone', () => {
    const restored = resolveRestoredWindowBounds(
      { x: 2400, y: 100, width: 1400, height: 900, isMaximized: true },
      [PRIMARY],
      PRIMARY
    )
    expect(restored.x).toBeUndefined()
    expect(restored.y).toBeUndefined()
    expect(restored.width).toBe(1400)
    expect(restored.height).toBe(900)
    expect(restored.isMaximized).toBe(true)
  })

  it('clamps oversized windows to the primary work area when off-screen', () => {
    const restored = resolveRestoredWindowBounds(
      { x: 5000, y: 5000, width: 4000, height: 2400, isMaximized: false },
      [PRIMARY],
      PRIMARY
    )
    expect(restored.x).toBeUndefined()
    expect(restored.y).toBeUndefined()
    expect(restored.width).toBe(1920)
    expect(restored.height).toBe(1080)
  })

  it('enforces the minimum window size before restoring', () => {
    const restored = resolveRestoredWindowBounds(
      { x: 20, y: 20, width: 400, height: 300, isMaximized: false },
      [PRIMARY],
      PRIMARY
    )
    expect(restored.width).toBe(MIN_WINDOW_WIDTH)
    expect(restored.height).toBe(MIN_WINDOW_HEIGHT)
    expect(restored.x).toBe(20)
  })

  it('clamps a partially off-screen titlebar back into the work area', () => {
    const restored = resolveRestoredWindowBounds(
      { x: 100, y: -400, width: 1200, height: 900, isMaximized: false },
      [PRIMARY],
      PRIMARY
    )
    expect(restored.x).toBe(100)
    expect(restored.y).toBe(0)
    expect(restored.width).toBe(1200)
    expect(restored.height).toBe(900)
  })

  it('rejects absurd dimensions and coordinates before they reach the native window', () => {
    const restored = resolveRestoredWindowBounds(
      { x: 0, y: 0, width: 1e100, height: 900, isMaximized: false },
      [PRIMARY],
      PRIMARY
    )
    expect(Number.isInteger(restored.width)).toBe(true)
    expect(Number.isFinite(restored.width)).toBe(true)
    expect(restored.width).toBeLessThanOrEqual(MAX_WINDOW_DIMENSION)
    expect(restored.width).toBe(WINDOW_STATE_DEFAULTS.width)
    expect(restored.height).toBe(900)
    expect(restored.x).toBe(0)
    expect(restored.y).toBe(0)

    const absurdPosition = resolveRestoredWindowBounds(
      { x: 1e100, y: 1e100, width: 1200, height: 800, isMaximized: false },
      [PRIMARY],
      PRIMARY
    )
    expect(absurdPosition.x).toBeUndefined()
    expect(absurdPosition.y).toBeUndefined()
    expect(absurdPosition.width).toBe(1200)
    expect(absurdPosition.height).toBe(800)
  })

  it('clamps a 4K window restored on a 1080p work area even when it overlaps', () => {
    const restored = resolveRestoredWindowBounds(
      { x: 0, y: 0, width: 3840, height: 2160, isMaximized: false },
      [PRIMARY],
      PRIMARY
    )
    expect(restored).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      isMaximized: false,
      minWidth: MIN_WINDOW_WIDTH,
      minHeight: MIN_WINDOW_HEIGHT
    })
  })

  it('preserves valid negative coordinates on a left-side secondary monitor', () => {
    const restored = resolveRestoredWindowBounds(
      { x: -1800, y: 100, width: 1200, height: 800, isMaximized: false },
      [PRIMARY, LEFT_MONITOR],
      PRIMARY
    )
    expect(restored).toEqual({
      x: -1800,
      y: 100,
      width: 1200,
      height: 800,
      isMaximized: false,
      minWidth: MIN_WINDOW_WIDTH,
      minHeight: MIN_WINDOW_HEIGHT
    })
  })

  it('keeps native minimum sizes consistent with a sub-minimum work area', () => {
    const restored = resolveRestoredWindowBounds(
      { x: 0, y: 0, width: 1000, height: 700, isMaximized: false },
      [SMALL_SCREEN],
      SMALL_SCREEN
    )
    expect(restored.width).toBe(800)
    expect(restored.height).toBe(500)
    expect(restored.minWidth).toBe(800)
    expect(restored.minHeight).toBe(500)
    expect(restored.minWidth).toBeLessThanOrEqual(restored.width)
    expect(restored.minHeight).toBeLessThanOrEqual(restored.height)
  })

  it('keeps normal bounds when the window is maximized', () => {
    const directory = createTempDirectory()
    const store = new WindowStateStore(join(directory, 'window-state.json'))
    const win = new FakeWindow({ x: 140, y: 96, width: 1280, height: 820 })
    const persistence = attachWindowStatePersistence(win, store, 10)
    win.maximized = true
    win.emit('maximize')
    persistence.flush()
    persistence.dispose()
    expect(store.load()).toEqual({
      x: 140,
      y: 96,
      width: 1280,
      height: 820,
      isMaximized: true
    })
  })

  it('preserves a saved maximize preference during a background launch', () => {
    const directory = createTempDirectory()
    const store = new WindowStateStore(join(directory, 'window-state.json'))
    store.save({ x: 10, y: 10, width: 1200, height: 800, isMaximized: true })
    const win = new FakeWindow({ x: 10, y: 10, width: 1200, height: 800 })
    win.visible = false
    win.maximized = false
    const persistence = attachWindowStatePersistence(win, store, {
      debounceMs: 10,
      preserveMaximizedUntilVisible: true,
      initialIsMaximized: true
    })

    win.emit('resize')
    persistence.flush()
    win.emit('close')

    expect(store.load()).toMatchObject({ isMaximized: true })
    persistence.dispose()
  })

  it('still records real maximize changes once a background window is shown', () => {
    const directory = createTempDirectory()
    const store = new WindowStateStore(join(directory, 'window-state.json'))
    store.save({ x: 10, y: 10, width: 1200, height: 800, isMaximized: true })
    const win = new FakeWindow({ x: 10, y: 10, width: 1200, height: 800 })
    win.visible = false
    const persistence = attachWindowStatePersistence(win, store, {
      debounceMs: 10,
      preserveMaximizedUntilVisible: true,
      initialIsMaximized: true
    })

    // Hidden unmaximize events cannot erase the restored preference.
    win.maximized = false
    win.emit('unmaximize')
    persistence.flush()
    expect(store.load().isMaximized).toBe(true)

    // Once presented, a real user unmaximize is persisted.
    win.visible = true
    win.emit('unmaximize')
    persistence.flush()
    expect(store.load().isMaximized).toBe(false)
    persistence.dispose()
  })

  it('flushes synchronously on close and stops persisting after dispose', () => {
    const directory = createTempDirectory()
    const store = new WindowStateStore(join(directory, 'window-state.json'))
    const win = new FakeWindow({ x: 10, y: 10, width: 1000, height: 700 })
    const persistence = attachWindowStatePersistence(win, store)
    win.bounds = { x: 20, y: 30, width: 1100, height: 760 }
    win.emit('close')
    expect(store.load()).toEqual({
      x: 20,
      y: 30,
      width: 1100,
      height: 760,
      isMaximized: false
    })
    persistence.dispose()
    win.bounds = { x: 400, y: 400, width: 1000, height: 700 }
    win.emit('resize')
    win.emit('close')
    expect(store.load().x).toBe(20)
  })
})
