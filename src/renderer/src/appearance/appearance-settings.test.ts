// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_APPEARANCE_SETTINGS } from '@shared/appearance/appearance-settings-types'
import { loadAppearanceSettings, saveAppearanceSettings } from './document-theme'

afterEach(() => {
  localStorage.clear()
})

describe('appearance settings normalization', () => {
  it('defaults showSidebarTemplatesEntry to true when no settings are stored', () => {
    expect(DEFAULT_APPEARANCE_SETTINGS.showSidebarTemplatesEntry).toBe(true)
    expect(loadAppearanceSettings().showSidebarTemplatesEntry).toBe(true)
  })

  it('keeps legacy localStorage payloads without showSidebarTemplatesEntry compatible', () => {
    localStorage.setItem(
      'jimo.appearance.settings',
      JSON.stringify({
        theme: 'dark',
        lightThemeId: 'built-in',
        darkThemeId: 'dracula',
        leftSidebarAppearanceMode: 'tinted',
        leftSidebarTintColor: '#123456',
        leftSidebarTintOpacity: 0.2
      })
    )
    const loaded = loadAppearanceSettings()
    expect(loaded.theme).toBe('dark')
    expect(loaded.darkThemeId).toBe('dracula')
    expect(loaded.leftSidebarAppearanceMode).toBe('tinted')
    expect(loaded.showSidebarTemplatesEntry).toBe(true)
  })

  it('preserves an explicitly stored false value across save/load round trips', () => {
    saveAppearanceSettings({
      ...DEFAULT_APPEARANCE_SETTINGS,
      showSidebarTemplatesEntry: false
    })
    expect(loadAppearanceSettings().showSidebarTemplatesEntry).toBe(false)
  })

  it('ignores malformed showSidebarTemplatesEntry values', () => {
    localStorage.setItem(
      'jimo.appearance.settings',
      JSON.stringify({ ...DEFAULT_APPEARANCE_SETTINGS, showSidebarTemplatesEntry: 'no' })
    )
    expect(loadAppearanceSettings().showSidebarTemplatesEntry).toBe(true)
  })
})
