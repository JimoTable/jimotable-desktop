import { describe, expect, it } from 'vitest'
import { BUILT_IN_THEME_ID } from '@shared/appearance/appearance-settings-types'
import { applyDocumentTheme } from './document-theme'
import { resolveLeftSidebarStyleVariables } from './left-sidebar-appearance'
import {
  THEME_ACCENT_FILL_TOKEN,
  safeThemeTokens,
  themeAccentButtonTokens
} from './theme-contrast-guard'
import { BUILT_IN_CHROME, THEME_PRESET_CATALOG } from './theme-preset-catalog'

function createMockElement() {
  const classes = new Set<string>()
  const attrs = new Map<string, string>()
  return {
    classList: {
      add: (...tokens: string[]) => tokens.forEach((t) => classes.add(t)),
      remove: (...tokens: string[]) => tokens.forEach((t) => classes.delete(t)),
      toggle: (token: string, force?: boolean) => {
        const next = force ?? !classes.has(token)
        if (next) {
          classes.add(token)
        } else {
          classes.delete(token)
        }
        return next
      },
      contains: (token: string) => classes.has(token)
    },
    setAttribute: (name: string, value: string) => attrs.set(name, value),
    removeAttribute: (name: string) => attrs.delete(name),
    getAttribute: (name: string) => attrs.get(name) ?? null
  }
}

describe('renderer theme contrast & switching', () => {
  it('keeps all curated light & dark presets compliant with WCAG contrast rules', () => {
    for (const preset of THEME_PRESET_CATALOG) {
      if (preset.id === BUILT_IN_THEME_ID) {
        continue
      }
      const safe = safeThemeTokens(preset.tokens, preset.base, BUILT_IN_CHROME[preset.base])
      expect(safe['--background']).toBe(preset.tokens['--background'])
      expect(safe['--foreground']).toBe(preset.tokens['--foreground'])
      expect(safe['--worktree-sidebar']).toBe(preset.tokens['--worktree-sidebar'])
    }
  })

  it('drops unreadable surface/text overrides and near-transparent borders', () => {
    const unsafe = safeThemeTokens(
      {
        '--background': '#888888',
        '--foreground': '#777777',
        '--border': 'rgb(255 255 255 / 0.01)',
        '--ring': '#f2f2f2'
      },
      'light',
      BUILT_IN_CHROME.light
    )
    expect(unsafe['--background']).toBeUndefined()
    expect(unsafe['--foreground']).toBeUndefined()
    expect(unsafe['--border']).toBeUndefined()
    expect(unsafe['--ring']).toBeUndefined()
  })

  it('falls back accent button fill to built-in when custom accent fails 4.5:1 on both inks', () => {
    const fallback = themeAccentButtonTokens(
      { '--callout-note': '#777777' },
      BUILT_IN_CHROME.light
    )
    expect(fallback[THEME_ACCENT_FILL_TOKEN]).toBe(BUILT_IN_CHROME.light['--callout-note'])
    expect(fallback['--theme-accent-foreground']).toBe(BUILT_IN_CHROME.light['--theme-accent-foreground'])
  })

  it('computes tinted left sidebar variables only when mode is tinted', () => {
    expect(
      resolveLeftSidebarStyleVariables({
        leftSidebarAppearanceMode: 'default',
        leftSidebarTintColor: '#0969da',
        leftSidebarTintOpacity: 0.14
      })
    ).toBeUndefined()

    const tinted = resolveLeftSidebarStyleVariables({
      leftSidebarAppearanceMode: 'tinted',
      leftSidebarTintColor: '#1e66f5',
      leftSidebarTintOpacity: 0.2
    })
    expect(tinted?.['--worktree-sidebar']).toBe('color-mix(in srgb, #1e66f5 20%, var(--background))')
    expect(tinted?.['--jt-sidebar']).toBe(tinted?.['--worktree-sidebar'])
  })

  it('toggles .dark/.light and Arco arco-theme attribute together', () => {
    const root = createMockElement()
    const body = createMockElement()

    const modeDark = applyDocumentTheme('system', {
      root: root as unknown as HTMLElement,
      body: body as unknown as HTMLElement,
      matchMedia: () => ({ matches: true }),
      disableTransitions: false
    })
    expect(modeDark).toBe('dark')
    expect(root.classList.contains('dark')).toBe(true)
    expect(root.classList.contains('light')).toBe(false)
    expect(body.getAttribute('arco-theme')).toBe('dark')

    const modeLight = applyDocumentTheme('light', {
      root: root as unknown as HTMLElement,
      body: body as unknown as HTMLElement,
      disableTransitions: false
    })
    expect(modeLight).toBe('light')
    expect(root.classList.contains('light')).toBe(true)
    expect(root.classList.contains('dark')).toBe(false)
    expect(body.getAttribute('arco-theme')).toBeNull()
  })
})
