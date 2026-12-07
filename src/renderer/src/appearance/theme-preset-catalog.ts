import { accentInkHex } from '@shared/appearance/accent-ink'
import {
  BUILT_IN_THEME_ID,
  type ThemeBase,
  type ThemePresetDefinition
} from '@shared/appearance/appearance-settings-types'
import { hexToRgb, mix, readableOn, rgbaToHex } from '@shared/appearance/rgba-contrast'
import { completeThemeTokens } from '@shared/appearance/theme-token-derivation'

/** Built-in Light/Dark chrome values matching `src/renderer/src/styles/tokens.css`. */
export const BUILT_IN_CHROME: Record<ThemeBase, Readonly<Record<string, string>>> = {
  light: {
    '--background': '#ffffff',
    '--foreground': '#0a0a0a',
    '--card': '#ffffff',
    '--card-foreground': '#0a0a0a',
    '--popover': '#ffffff',
    '--popover-foreground': '#0a0a0a',
    '--primary': '#171717',
    '--primary-foreground': '#fafafa',
    '--secondary': '#f5f5f5',
    '--secondary-foreground': '#171717',
    '--muted': '#f5f5f5',
    '--muted-foreground': '#696969',
    '--accent': '#f5f5f5',
    '--accent-foreground': '#171717',
    '--border': '#e5e5e5',
    '--input': '#e5e5e5',
    '--ring': '#a1a1a1',
    '--sidebar': '#fafafa',
    '--sidebar-foreground': '#0a0a0a',
    '--sidebar-border': '#e5e5e5',
    '--sidebar-ring': '#a1a1a1',
    '--worktree-sidebar': '#f5f5f5',
    '--worktree-sidebar-foreground': '#0a0a0a',
    '--worktree-sidebar-accent': '#eaeaea',
    '--worktree-sidebar-accent-foreground': '#171717',
    '--worktree-sidebar-border': '#e5e5e5',
    '--worktree-sidebar-ring': '#a1a1a1',
    '--callout-note': '#0969da',
    '--theme-accent-foreground': '#fafafa',
    '--status-success': '#147638',
    '--status-warning': '#ca8a04',
    '--destructive': '#e40014',
    '--destructive-foreground': '#ffffff'
  },
  dark: {
    '--background': '#0a0a0a',
    '--foreground': '#f0f0f0',
    '--card': '#171717',
    '--card-foreground': '#f0f0f0',
    '--popover': '#171717',
    '--popover-foreground': '#f0f0f0',
    '--primary': '#e5e5e5',
    '--primary-foreground': '#171717',
    '--secondary': '#262626',
    '--secondary-foreground': '#f0f0f0',
    '--muted': '#262626',
    '--muted-foreground': '#acacac',
    '--accent': '#404040',
    '--accent-foreground': '#f0f0f0',
    '--border': 'rgb(255 255 255 / 0.07)',
    '--input': 'rgb(255 255 255 / 0.15)',
    '--ring': '#737373',
    '--sidebar': '#171717',
    '--sidebar-foreground': '#f0f0f0',
    '--sidebar-border': 'rgb(255 255 255 / 0.07)',
    '--sidebar-ring': '#525252',
    '--worktree-sidebar': '#2a2a2a',
    '--worktree-sidebar-foreground': '#f0f0f0',
    '--worktree-sidebar-accent': '#353535',
    '--worktree-sidebar-accent-foreground': '#f0f0f0',
    '--worktree-sidebar-border': 'rgb(255 255 255 / 0.07)',
    '--worktree-sidebar-ring': '#737373',
    '--callout-note': '#4493f8',
    '--theme-accent-foreground': '#171717',
    '--status-success': '#86efac',
    '--status-warning': '#eab308',
    '--destructive': '#ff6568',
    '--destructive-foreground': '#450a0a'
  }
}

interface CuratedPaletteSeed {
  id: string
  label: string
  base: ThemeBase
  background: string
  foreground: string
  accent: string
  danger: string
  success: string
  warning: string
}

/** Builds a full derived token set from a compact curated seed, enforcing readable inks. */
function buildCuratedPreset(seed: CuratedPaletteSeed): ThemePresetDefinition {
  const light = seed.base === 'light'
  const bg = hexToRgb(seed.background)
  const fg = hexToRgb(seed.foreground)
  const accent = hexToRgb(seed.accent)

  const sidebar = mix(fg, bg, light ? 5 : 8)
  const muted = mix(fg, bg, 7)
  const hover = mix(fg, bg, 12)
  const text = readableOn(fg, [bg, sidebar, muted, hover], light, 4.5)
  const mutedText = readableOn(mix(fg, bg, 70), [bg, sidebar, muted], light, 4.5)
  const accentInk = accentInkHex(accent)

  const tokens = completeThemeTokens({
    '--background': rgbaToHex(bg),
    '--foreground': rgbaToHex(text),
    '--popover': rgbaToHex(mix(fg, bg, light ? 3 : 5)),
    '--muted': rgbaToHex(muted),
    '--secondary': rgbaToHex(muted),
    '--accent': rgbaToHex(hover),
    '--muted-foreground': rgbaToHex(mutedText),
    '--border': rgbaToHex(mix(fg, bg, 14)),
    '--sidebar': rgbaToHex(sidebar),
    '--worktree-sidebar': rgbaToHex(mix(fg, bg, light ? 6 : 10)),
    '--worktree-sidebar-accent': rgbaToHex(mix(fg, bg, light ? 11 : 16)),
    '--callout-note': seed.accent,
    '--theme-accent-foreground': accentInk,
    '--ring': seed.accent,
    '--destructive': seed.danger,
    '--destructive-foreground': accentInkHex(hexToRgb(seed.danger)),
    '--status-success': seed.success,
    '--status-warning': seed.warning
  })

  return {
    id: seed.id,
    label: seed.label,
    base: seed.base,
    tokens,
    preview: {
      background: tokens['--background'],
      sidebar: tokens['--worktree-sidebar'],
      foreground: tokens['--foreground'],
      accent: seed.accent,
      primary: tokens['--primary']
    }
  }
}

const BUILT_IN_PRESETS: readonly ThemePresetDefinition[] = [
  {
    id: BUILT_IN_THEME_ID,
    label: 'JimoTable Light',
    base: 'light',
    tokens: {},
    preview: {
      background: '#ffffff',
      sidebar: '#f5f5f5',
      foreground: '#0a0a0a',
      accent: '#0969da',
      primary: '#171717'
    }
  },
  {
    id: BUILT_IN_THEME_ID,
    label: 'JimoTable Dark',
    base: 'dark',
    tokens: {},
    preview: {
      background: '#0a0a0a',
      sidebar: '#2a2a2a',
      foreground: '#f0f0f0',
      accent: '#4493f8',
      primary: '#e5e5e5'
    }
  }
]

// Curated subset of high-readability editor-style palettes for the built-in slots.
const CURATED_SEEDS: readonly CuratedPaletteSeed[] = [
  {
    id: 'catppuccin-latte',
    label: 'Catppuccin Latte',
    base: 'light',
    background: '#eff1f5',
    foreground: '#4c4f69',
    accent: '#1e66f5',
    danger: '#d20f39',
    success: '#40a02b',
    warning: '#df8e1d'
  },
  {
    id: 'one-light',
    label: 'One Light',
    base: 'light',
    background: '#fafafa',
    foreground: '#383a42',
    accent: '#4078f2',
    danger: '#e45649',
    success: '#50a14f',
    warning: '#c18401'
  },
  {
    id: 'solarized-light',
    label: 'Solarized Light',
    base: 'light',
    background: '#fdf6e3',
    foreground: '#657b83',
    accent: '#268bd2',
    danger: '#dc322f',
    success: '#859900',
    warning: '#b58900'
  },
  {
    id: 'catppuccin-mocha',
    label: 'Catppuccin Mocha',
    base: 'dark',
    background: '#1e1e2e',
    foreground: '#cdd6f4',
    accent: '#89b4fa',
    danger: '#f38ba8',
    success: '#a6e3a1',
    warning: '#f9e2af'
  },
  {
    id: 'tokyo-night',
    label: 'Tokyo Night',
    base: 'dark',
    background: '#1a1b26',
    foreground: '#c0caf5',
    accent: '#7aa2f7',
    danger: '#f7768e',
    success: '#9ece6a',
    warning: '#e0af68'
  },
  {
    id: 'dracula',
    label: 'Dracula',
    base: 'dark',
    background: '#282a36',
    foreground: '#f8f8f2',
    accent: '#bd93f9',
    danger: '#ff5555',
    success: '#50fa7b',
    warning: '#f1fa8c'
  }
]

export const THEME_PRESET_CATALOG: readonly ThemePresetDefinition[] = [
  ...BUILT_IN_PRESETS,
  ...CURATED_SEEDS.map(buildCuratedPreset)
]

export function presetsForBase(base: ThemeBase): readonly ThemePresetDefinition[] {
  return THEME_PRESET_CATALOG.filter((preset) => preset.base === base)
}

export function findThemePreset(id: string, base: ThemeBase): ThemePresetDefinition {
  return (
    THEME_PRESET_CATALOG.find((preset) => preset.id === id && preset.base === base) ??
    THEME_PRESET_CATALOG.find((preset) => preset.id === BUILT_IN_THEME_ID && preset.base === base)!
  )
}
