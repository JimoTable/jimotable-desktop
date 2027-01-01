export const THEME_MODES = ['system', 'light', 'dark'] as const

export type ThemeMode = (typeof THEME_MODES)[number]

export type ThemeBase = 'light' | 'dark'

export const LEFT_SIDEBAR_APPEARANCE_MODES = ['default', 'tinted'] as const

export type LeftSidebarAppearanceMode = (typeof LEFT_SIDEBAR_APPEARANCE_MODES)[number]

export const BUILT_IN_THEME_ID = 'built-in'

export const DEFAULT_LEFT_SIDEBAR_TINT_COLOR = '#0969da'
export const DEFAULT_LEFT_SIDEBAR_TINT_OPACITY = 0.14
export const MIN_LEFT_SIDEBAR_TINT_OPACITY = 0.04
export const MAX_LEFT_SIDEBAR_TINT_OPACITY = 0.36

export interface ThemePresetPreview {
  background: string
  sidebar: string
  foreground: string
  accent: string
  primary: string
}

export interface ThemePresetDefinition {
  id: string
  label: string
  base: ThemeBase
  tokens: Readonly<Record<string, string>>
  preview: ThemePresetPreview
}

export interface AppearanceSettings {
  theme: ThemeMode
  lightThemeId: string
  darkThemeId: string
  leftSidebarAppearanceMode: LeftSidebarAppearanceMode
  leftSidebarTintColor: string
  leftSidebarTintOpacity: number
  /** Pure UI preference: hides only the sidebar entry, never templates in Base creation. */
  showSidebarTemplatesEntry: boolean
}

export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  theme: 'system',
  lightThemeId: BUILT_IN_THEME_ID,
  darkThemeId: BUILT_IN_THEME_ID,
  leftSidebarAppearanceMode: 'default',
  leftSidebarTintColor: DEFAULT_LEFT_SIDEBAR_TINT_COLOR,
  leftSidebarTintOpacity: DEFAULT_LEFT_SIDEBAR_TINT_OPACITY,
  showSidebarTemplatesEntry: true
}

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

/** Normalizes user-provided sidebar tint hex color, falling back to the default accent blue. */
export function normalizeLeftSidebarTintColor(value: string | undefined): string {
  const trimmed = value?.trim() ?? ''
  return HEX_COLOR_PATTERN.test(trimmed) ? trimmed : DEFAULT_LEFT_SIDEBAR_TINT_COLOR
}

/** Clamps sidebar tint opacity to a legible range so sidebar text stays above contrast floors. */
export function normalizeLeftSidebarTintOpacity(value: number | undefined): number {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return DEFAULT_LEFT_SIDEBAR_TINT_OPACITY
  }
  return Math.min(MAX_LEFT_SIDEBAR_TINT_OPACITY, Math.max(MIN_LEFT_SIDEBAR_TINT_OPACITY, value))
}
