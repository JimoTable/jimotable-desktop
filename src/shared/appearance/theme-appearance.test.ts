import { describe, expect, it } from 'vitest'
import {
  ACCENT_INK_DARK,
  ACCENT_INK_LIGHT,
  accentInkContrast,
  accentInkHex
} from './accent-ink'
import {
  DEFAULT_LEFT_SIDEBAR_TINT_COLOR,
  MAX_LEFT_SIDEBAR_TINT_OPACITY,
  MIN_LEFT_SIDEBAR_TINT_OPACITY,
  normalizeLeftSidebarTintColor,
  normalizeLeftSidebarTintOpacity
} from './appearance-settings-types'
import {
  contrastRatio,
  hexToRgb,
  mix,
  parseCssColorToRgba,
  readableOn
} from './rgba-contrast'
import { completeThemeTokens } from './theme-token-derivation'

describe('shared appearance math & derivation', () => {
  it('picks readable dark or light ink for accent fills matching the built-in palette', () => {
    expect(accentInkHex(hexToRgb('#0969da'))).toBe(ACCENT_INK_LIGHT)
    expect(accentInkHex(hexToRgb('#4493f8'))).toBe(ACCENT_INK_DARK)
    expect(accentInkContrast(hexToRgb('#0969da'))).toBeGreaterThanOrEqual(4.5)
    expect(accentInkContrast(hexToRgb('#4493f8'))).toBeGreaterThanOrEqual(4.5)
  })

  it('parses hex and modern space-separated rgb/rgba colors accurately', () => {
    expect(parseCssColorToRgba('#0a0a0a')).toEqual([10, 10, 10, 1])
    expect(parseCssColorToRgba('rgb(255 255 255 / 0.07)')).toEqual([255, 255, 255, 0.07])
    expect(parseCssColorToRgba('rgba(23, 23, 23, 0.96)')).toEqual([23, 23, 23, 0.96])
  })

  it('derives complete surface/border/sidebar hierarchy from minimal background + foreground', () => {
    const derived = completeThemeTokens({
      '--background': '#ffffff',
      '--foreground': '#0a0a0a'
    })
    expect(derived['--card']).toBe('#ffffff')
    expect(derived['--primary']).toBe('#0a0a0a')
    expect(derived['--primary-foreground']).toBe('#ffffff')
    expect(derived['--muted-foreground']).toBe('color-mix(in srgb, #0a0a0a 70%, #ffffff)')
    expect(derived['--border']).toBe('color-mix(in srgb, #0a0a0a 16%, #ffffff)')
    expect(derived['--sidebar']).toBe('color-mix(in srgb, #0a0a0a 8%, #ffffff)')
    expect(derived['--worktree-sidebar']).toBe(derived['--sidebar'])
  })

  it('pushes low-contrast foreground colors until WCAG 4.5:1 is met', () => {
    const bg = hexToRgb('#fdf6e3')
    const adjusted = readableOn(hexToRgb('#93a1a1'), [bg], true, 4.5)
    expect(contrastRatio(adjusted, bg)).toBeGreaterThanOrEqual(4.5)
  })

  it('clamps left sidebar tint color and opacity safely', () => {
    expect(normalizeLeftSidebarTintColor('not-a-color')).toBe(DEFAULT_LEFT_SIDEBAR_TINT_COLOR)
    expect(normalizeLeftSidebarTintColor('#1e66f5')).toBe('#1e66f5')
    expect(normalizeLeftSidebarTintOpacity(0.001)).toBe(MIN_LEFT_SIDEBAR_TINT_OPACITY)
    expect(normalizeLeftSidebarTintOpacity(0.9)).toBe(MAX_LEFT_SIDEBAR_TINT_OPACITY)
    expect(mix([255, 255, 255, 1], [0, 0, 0, 1], 50)).toEqual([127.5, 127.5, 127.5, 1])
  })
})
