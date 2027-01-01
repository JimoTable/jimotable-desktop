import {
  BUILT_IN_THEME_ID,
  DEFAULT_APPEARANCE_SETTINGS,
  type AppearanceSettings,
  type ThemeBase,
  type ThemeMode
} from '@shared/appearance/appearance-settings-types'
import type { ColorProbe } from '@shared/appearance/rgba-contrast'
import {
  defaultColorProbe,
  safeThemeTokens,
  themeAccentButtonTokens
} from './theme-contrast-guard'
import { BUILT_IN_CHROME, findThemePreset } from './theme-preset-catalog'

export const THEME_TRANSITION_DISABLED_CLASS = 'theme-transition-disabled'
const THEME_PAINT_CACHE_KEY = 'jimo.appearance.lastApplied'
const APPEARANCE_SETTINGS_STORAGE_KEY = 'jimo.appearance.settings'
const DARK_MODE_QUERY = '(prefers-color-scheme: dark)'

type ThemeMediaMatcher = (query: string) => Pick<MediaQueryList, 'matches'>

export interface CachedThemePaint {
  id: string
  base: ThemeBase
  tokens: Record<string, string>
}

interface ApplyDocumentThemeOptions {
  root?: HTMLElement
  body?: HTMLElement
  matchMedia?: ThemeMediaMatcher
  disableTransitions?: boolean
}

let pendingTransitionFrames: number[] = []

function cancelPendingFrames(): void {
  if (typeof window === 'undefined') {
    return
  }
  for (const id of pendingTransitionFrames) {
    window.cancelAnimationFrame(id)
  }
  pendingTransitionFrames = []
}

export function resolveDocumentDark(
  theme: ThemeMode,
  matchMedia?: ThemeMediaMatcher
): boolean {
  if (theme === 'dark') {
    return true
  }
  if (theme === 'light') {
    return false
  }
  if (matchMedia) {
    return matchMedia(DARK_MODE_QUERY).matches
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia(DARK_MODE_QUERY).matches
  }
  return false
}

/**
 * Applies `.dark` / `.light` and Arco `arco-theme="dark"` synchronously, disabling CSS
 * transitions for two frames so theme swaps never stagger-fade.
 */
export function applyDocumentTheme(
  theme: ThemeMode,
  options: ApplyDocumentThemeOptions = {}
): ThemeBase {
  const root = options.root ?? document.documentElement
  const body = options.body ?? document.body
  const disableTransitions = options.disableTransitions ?? true
  const isDark = resolveDocumentDark(theme, options.matchMedia)

  if (disableTransitions) {
    root.classList.add(THEME_TRANSITION_DISABLED_CLASS)
  }

  root.classList.toggle('dark', isDark)
  root.classList.toggle('light', !isDark)

  if (body) {
    if (isDark) {
      body.setAttribute('arco-theme', 'dark')
    } else {
      body.removeAttribute('arco-theme')
    }
  }

  if (disableTransitions && typeof window !== 'undefined') {
    cancelPendingFrames()
    const firstFrame = window.requestAnimationFrame(() => {
      pendingTransitionFrames = pendingTransitionFrames.filter((id) => id !== firstFrame)
      const secondFrame = window.requestAnimationFrame(() => {
        pendingTransitionFrames = pendingTransitionFrames.filter((id) => id !== secondFrame)
        root.classList.remove(THEME_TRANSITION_DISABLED_CLASS)
      })
      pendingTransitionFrames.push(secondFrame)
    })
    pendingTransitionFrames.push(firstFrame)
  }

  return isDark ? 'dark' : 'light'
}

const appliedTokensMap = new WeakMap<object, readonly string[]>()

function writeTokensToRoot(root: HTMLElement, tokens: Readonly<Record<string, string>>): void {
  for (const prev of appliedTokensMap.get(root) ?? []) {
    if (!tokens[prev]) {
      root.style.removeProperty(prev)
    }
  }
  for (const [token, value] of Object.entries(tokens)) {
    root.style.setProperty(token, value)
  }
  appliedTokensMap.set(root, Object.keys(tokens))
}

function writePaintCache(paint: CachedThemePaint | null): void {
  if (typeof localStorage === 'undefined') {
    return
  }
  try {
    if (!paint) {
      localStorage.removeItem(THEME_PAINT_CACHE_KEY)
    } else {
      localStorage.setItem(THEME_PAINT_CACHE_KEY, JSON.stringify(paint))
    }
  } catch {
    // Ignore storage quota or private-mode access errors.
  }
}

export function readCachedThemePaint(): CachedThemePaint | null {
  if (typeof localStorage === 'undefined') {
    return null
  }
  try {
    const raw = localStorage.getItem(THEME_PAINT_CACHE_KEY)
    if (!raw) {
      return null
    }
    const parsed = JSON.parse(raw) as Partial<CachedThemePaint>
    if (
      typeof parsed.id === 'string' &&
      (parsed.base === 'light' || parsed.base === 'dark') &&
      parsed.tokens &&
      typeof parsed.tokens === 'object'
    ) {
      return {
        id: parsed.id,
        base: parsed.base,
        tokens: parsed.tokens
      }
    }
  } catch {
    // Ignore malformed cache entries.
  }
  return null
}

/** Validates and paints preset tokens on `:root`, caching the safe result for next startup. */
export function applyThemePreset(
  presetId: string,
  base: ThemeBase,
  options: { root?: HTMLElement; probe?: ColorProbe } = {}
): Readonly<Record<string, string>> {
  const root = options.root ?? document.documentElement
  const preset = findThemePreset(presetId, base)
  if (preset.id === BUILT_IN_THEME_ID) {
    writeTokensToRoot(root, {})
    writePaintCache(null)
    return {}
  }

  const builtIns = BUILT_IN_CHROME[base]
  const probe = options.probe ?? defaultColorProbe
  const safe = safeThemeTokens(preset.tokens, base, builtIns, probe)
  const accentTokens = themeAccentButtonTokens(safe, builtIns, probe)
  const painted = { ...safe, ...accentTokens }

  writeTokensToRoot(root, painted)
  writePaintCache({ id: preset.id, base, tokens: painted })
  return painted
}

export function loadAppearanceSettings(): AppearanceSettings {
  if (typeof localStorage === 'undefined') {
    return { ...DEFAULT_APPEARANCE_SETTINGS }
  }
  try {
    const raw = localStorage.getItem(APPEARANCE_SETTINGS_STORAGE_KEY)
    if (!raw) {
      return { ...DEFAULT_APPEARANCE_SETTINGS }
    }
    const parsed = JSON.parse(raw) as Partial<AppearanceSettings>
    return {
      theme:
        parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system'
          ? parsed.theme
          : DEFAULT_APPEARANCE_SETTINGS.theme,
      lightThemeId:
        typeof parsed.lightThemeId === 'string'
          ? parsed.lightThemeId
          : DEFAULT_APPEARANCE_SETTINGS.lightThemeId,
      darkThemeId:
        typeof parsed.darkThemeId === 'string'
          ? parsed.darkThemeId
          : DEFAULT_APPEARANCE_SETTINGS.darkThemeId,
      leftSidebarAppearanceMode:
        parsed.leftSidebarAppearanceMode === 'tinted' ? 'tinted' : 'default',
      leftSidebarTintColor:
        typeof parsed.leftSidebarTintColor === 'string'
          ? parsed.leftSidebarTintColor
          : DEFAULT_APPEARANCE_SETTINGS.leftSidebarTintColor,
      leftSidebarTintOpacity:
        typeof parsed.leftSidebarTintOpacity === 'number'
          ? parsed.leftSidebarTintOpacity
          : DEFAULT_APPEARANCE_SETTINGS.leftSidebarTintOpacity,
      showSidebarTemplatesEntry:
        typeof parsed.showSidebarTemplatesEntry === 'boolean'
          ? parsed.showSidebarTemplatesEntry
          : DEFAULT_APPEARANCE_SETTINGS.showSidebarTemplatesEntry
    }
  } catch {
    return { ...DEFAULT_APPEARANCE_SETTINGS }
  }
}

export function saveAppearanceSettings(settings: AppearanceSettings): void {
  if (typeof localStorage === 'undefined') {
    return
  }
  try {
    localStorage.setItem(APPEARANCE_SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // Ignore storage errors.
  }
}

/** Applies persisted mode and cached theme tokens before first mount to avoid flash. */
export function applyStartupTheme(): void {
  const settings = loadAppearanceSettings()
  const base = applyDocumentTheme(settings.theme, { disableTransitions: false })
  const activeSlotId = base === 'dark' ? settings.darkThemeId : settings.lightThemeId
  const cached = readCachedThemePaint()
  if (cached && cached.id === activeSlotId && cached.base === base) {
    writeTokensToRoot(document.documentElement, cached.tokens)
  } else if (activeSlotId !== BUILT_IN_THEME_ID) {
    applyThemePreset(activeSlotId, base)
  }
}
