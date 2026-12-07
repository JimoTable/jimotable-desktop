import { accentInkContrast, accentInkHex } from '@shared/appearance/accent-ink'
import {
  contrastRatio,
  mix,
  over,
  parseCssColorToRgba,
  type ColorProbe,
  type Rgba
} from '@shared/appearance/rgba-contrast'
import type { ThemeBase } from '@shared/appearance/appearance-settings-types'
import { themeCssFallback, type ThemeCssFallbackRule } from '@shared/appearance/theme-token-derivation'

export const MIN_TEXT_CONTRAST = 4.5
export const MIN_RING_CONTRAST = 2
export const MIN_BORDER_ALPHA = 0.05

export const THEME_ACCENT_FILL_TOKEN = '--theme-accent-fill'

export interface ContrastRule {
  surface: string
  text: string
  min: number
  drop: readonly string[]
  over?: string
}

const CONTRAST_RULES: readonly ContrastRule[] = [
  { surface: '--background', text: '--foreground', min: MIN_TEXT_CONTRAST, drop: ['--background', '--foreground'] },
  { surface: '--background', text: '--muted-foreground', min: MIN_TEXT_CONTRAST, drop: ['--muted-foreground'] },
  { surface: '--card', text: '--card-foreground', min: MIN_TEXT_CONTRAST, drop: ['--card', '--card-foreground'] },
  { surface: '--popover', text: '--popover-foreground', min: MIN_TEXT_CONTRAST, drop: ['--popover', '--popover-foreground'] },
  { surface: '--primary', text: '--primary-foreground', min: MIN_TEXT_CONTRAST, drop: ['--primary', '--primary-foreground'] },
  { surface: '--secondary', text: '--secondary-foreground', min: MIN_TEXT_CONTRAST, drop: ['--secondary', '--secondary-foreground'] },
  { surface: '--muted', text: '--muted-foreground', min: MIN_TEXT_CONTRAST, drop: ['--muted', '--muted-foreground'] },
  { surface: '--accent', text: '--accent-foreground', min: MIN_TEXT_CONTRAST, drop: ['--accent', '--accent-foreground'] },
  { surface: '--sidebar', text: '--sidebar-foreground', min: MIN_TEXT_CONTRAST, drop: ['--sidebar', '--sidebar-foreground'] },
  {
    surface: '--worktree-sidebar',
    text: '--worktree-sidebar-foreground',
    min: MIN_TEXT_CONTRAST,
    drop: ['--worktree-sidebar', '--worktree-sidebar-foreground']
  },
  {
    surface: '--worktree-sidebar-accent',
    text: '--worktree-sidebar-accent-foreground',
    min: MIN_TEXT_CONTRAST,
    drop: ['--worktree-sidebar-accent', '--worktree-sidebar-accent-foreground']
  },
  {
    surface: '--callout-note',
    text: '--theme-accent-foreground',
    min: MIN_TEXT_CONTRAST,
    drop: ['--theme-accent-foreground']
  }
]

const RING_PAIRS: readonly (readonly [string, string])[] = [
  ['--ring', '--background'],
  ['--sidebar-ring', '--sidebar'],
  ['--worktree-sidebar-ring', '--worktree-sidebar']
]

const BORDER_TOKENS = [
  '--border',
  '--floating-border',
  '--menu-separator',
  '--input',
  '--sidebar-border',
  '--worktree-sidebar-border'
] as const

const COLOR_MIX_PATTERN = /^color-mix\(\s*in\s+srgb\s*,\s*(.+?)\s+([0-9.]+)%\s*,\s*(.+?)\s*\)$/i

/** Evaluates CSS hex/rgb/color-mix expressions without requiring DOM layout or canvas. */
export function evaluateCssColor(value: string): Rgba | null {
  const trimmed = value.trim()
  const direct = parseCssColorToRgba(trimmed)
  if (direct) {
    return direct
  }
  const mixMatch = COLOR_MIX_PATTERN.exec(trimmed)
  if (!mixMatch) {
    return null
  }
  const left = evaluateCssColor(mixMatch[1])
  const percent = Number.parseFloat(mixMatch[2])
  const right =
    mixMatch[3].trim().toLowerCase() === 'transparent'
      ? ([0, 0, 0, 0] as Rgba)
      : evaluateCssColor(mixMatch[3])
  if (!left || !right || Number.isNaN(percent)) {
    return null
  }
  return mix(left, right, percent)
}

export const defaultColorProbe: ColorProbe = (cssColor: string) => evaluateCssColor(cssColor)

function resolveDerivedColor(
  rule: ThemeCssFallbackRule,
  effective: (token: string) => Rgba | null
): Rgba | null {
  if ('tint' in rule) {
    const hue = effective(rule.tint)
    if (!hue) {
      return null
    }
    if (!rule.into || rule.into === 'transparent') {
      return [hue[0], hue[1], hue[2], (hue[3] * rule.percent) / 100]
    }
    const into = effective(rule.into)
    return into ? mix(hue, into, rule.percent) : null
  }
  if (!('mixForeground' in rule)) {
    return rule.map(effective).find(Boolean) ?? null
  }
  const fg = effective('--foreground')
  const into = effective(rule.into ?? '--background')
  return fg && into ? mix(fg, into, rule.mixForeground) : null
}

function makeTokenResolver(
  accepted: ReadonlyMap<string, Rgba>,
  base: ThemeBase,
  builtIns: Readonly<Record<string, string>>,
  probe: ColorProbe
): (token: string) => Rgba | null {
  const builtInCache = new Map<string, Rgba | null>()
  const effective = (token: string): Rgba | null => {
    const own = accepted.get(token)
    if (own) {
      return own
    }
    const fallback = themeCssFallback(token, base)
    if (fallback) {
      return resolveDerivedColor(fallback, effective)
    }
    if (!builtInCache.has(token)) {
      builtInCache.set(token, builtIns[token] ? probe(builtIns[token]) : null)
    }
    return builtInCache.get(token) ?? null
  }
  return effective
}

/**
 * Filters a candidate theme token map against the WCAG AA contrast & border-alpha gate.
 * Any unsafe token drops back to the built-in palette for `base`.
 */
export function safeThemeTokens(
  tokens: Readonly<Record<string, string>>,
  base: ThemeBase,
  builtIns: Readonly<Record<string, string>>,
  probe: ColorProbe = defaultColorProbe
): Record<string, string> {
  const accepted = new Map<string, Rgba>()
  const borderSet = new Set<string>(BORDER_TOKENS)

  for (const [token, value] of Object.entries(tokens)) {
    const parsed = probe(value)
    if (!parsed) {
      continue
    }
    if (borderSet.has(token) && parsed[3] < MIN_BORDER_ALPHA) {
      continue
    }
    accepted.set(token, parsed)
  }

  const effective = makeTokenResolver(accepted, base, builtIns, probe)
  const dropTokens = (...keys: readonly string[]): boolean =>
    keys.map((key) => accepted.delete(key)).some(Boolean)

  for (let changed = true; changed;) {
    changed = false
    for (const rule of CONTRAST_RULES) {
      if (!rule.drop.some((key) => accepted.has(key))) {
        continue
      }
      const surface = effective(rule.surface)
      const text = effective(rule.text)
      if (!surface || !text) {
        continue
      }
      if (surface[3] < 1 || text[3] < 1 || contrastRatio(surface, text) < rule.min) {
        changed = dropTokens(...rule.drop) || changed
      }
    }
    for (const [ringToken, surfaceToken] of RING_PAIRS) {
      const ring = accepted.get(ringToken)
      if (!ring) {
        continue
      }
      const surface = effective(surfaceToken)
      if (surface && contrastRatio(over(ring, surface), surface) < MIN_RING_CONTRAST) {
        changed = dropTokens(ringToken) || changed
      }
    }
  }

  return Object.fromEntries(Object.entries(tokens).filter(([token]) => accepted.has(token)))
}

/** Resolves `--theme-accent-foreground` / `--theme-accent-fill` on top of safe theme tokens. */
export function themeAccentButtonTokens(
  tokens: Readonly<Record<string, string>>,
  builtIns: Readonly<Record<string, string>>,
  probe: ColorProbe = defaultColorProbe
): Record<string, string> {
  const accentRaw = tokens['--callout-note'] ?? tokens['--text-link']
  const accent = accentRaw ? probe(accentRaw) : null
  if (!accent) {
    return {}
  }
  if (accent[3] === 1) {
    const ownLabelRaw = tokens['--theme-accent-foreground']
    const ownLabel = ownLabelRaw ? probe(ownLabelRaw) : null
    if (ownLabel?.[3] === 1 && contrastRatio(accent, ownLabel) >= MIN_TEXT_CONTRAST) {
      return {}
    }
    if (accentInkContrast(accent) >= MIN_TEXT_CONTRAST) {
      return { '--theme-accent-foreground': accentInkHex(accent) }
    }
  }
  const builtInAccent = builtIns['--callout-note']
  const builtInLabel = builtIns['--theme-accent-foreground']
  return builtInAccent && builtInLabel
    ? { [THEME_ACCENT_FILL_TOKEN]: builtInAccent, '--theme-accent-foreground': builtInLabel }
    : {}
}
