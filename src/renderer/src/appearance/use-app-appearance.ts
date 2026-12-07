import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  type AppearanceSettings,
  type ThemeBase,
  type ThemeMode
} from '@shared/appearance/appearance-settings-types'
import {
  applyDocumentTheme,
  applyThemePreset,
  loadAppearanceSettings,
  resolveDocumentDark,
  saveAppearanceSettings
} from './document-theme'
import { resolveLeftSidebarStyleVariables } from './left-sidebar-appearance'
import { presetsForBase } from './theme-preset-catalog'

export function useAppAppearance() {
  const settings = ref<AppearanceSettings>(loadAppearanceSettings())
  const systemPrefersDark = ref<boolean>(
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  )

  const activeBase = computed<ThemeBase>(() =>
    resolveDocumentDark(settings.value.theme, () => ({ matches: systemPrefersDark.value }))
      ? 'dark'
      : 'light'
  )

  const activePresetId = computed<string>(() =>
    activeBase.value === 'dark' ? settings.value.darkThemeId : settings.value.lightThemeId
  )

  const lightPresets = presetsForBase('light')
  const darkPresets = presetsForBase('dark')
  const leftSidebarStyleVars = computed(() => resolveLeftSidebarStyleVariables(settings.value))

  function syncThemePaint(disableTransitions = true): void {
    const base = applyDocumentTheme(settings.value.theme, {
      disableTransitions,
      matchMedia: () => ({ matches: systemPrefersDark.value })
    })
    const presetId = base === 'dark' ? settings.value.darkThemeId : settings.value.lightThemeId
    applyThemePreset(presetId, base)
  }

  function updateAppearance(patch: Partial<AppearanceSettings>): void {
    settings.value = { ...settings.value, ...patch }
    saveAppearanceSettings(settings.value)
  }

  function setThemeMode(theme: ThemeMode): void {
    updateAppearance({ theme })
  }

  watch(
    () => [
      settings.value.theme,
      settings.value.lightThemeId,
      settings.value.darkThemeId,
      systemPrefersDark.value
    ],
    () => {
      syncThemePaint(true)
    }
  )

  let mediaQuery: MediaQueryList | null = null
  const handleMediaChange = (event: MediaQueryListEvent): void => {
    systemPrefersDark.value = event.matches
  }

  onMounted(() => {
    syncThemePaint(false)
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
      mediaQuery.addEventListener('change', handleMediaChange)
    }
  })

  onUnmounted(() => {
    mediaQuery?.removeEventListener('change', handleMediaChange)
  })

  return {
    settings,
    activeBase,
    activePresetId,
    lightPresets,
    darkPresets,
    leftSidebarStyleVars,
    updateAppearance,
    setThemeMode
  }
}
