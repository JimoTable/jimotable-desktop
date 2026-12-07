import { contrastRatio, hexToRgb, type Rgba } from './rgba-contrast'

// Matches the built-in primary ink pair in tokens.css.
export const ACCENT_INK_DARK = '#171717'
export const ACCENT_INK_LIGHT = '#fafafa'

/**
 * Picks near-black or near-white label ink for text painted on an accent fill,
 * matching the built-in automatic contrast choice.
 */
export function accentInkHex(accent: Rgba): string {
  const dark = hexToRgb(ACCENT_INK_DARK)
  const light = hexToRgb(ACCENT_INK_LIGHT)
  return contrastRatio(accent, light) > contrastRatio(accent, dark)
    ? ACCENT_INK_LIGHT
    : ACCENT_INK_DARK
}

export function accentInkContrast(accent: Rgba): number {
  return contrastRatio(accent, hexToRgb(accentInkHex(accent)))
}
