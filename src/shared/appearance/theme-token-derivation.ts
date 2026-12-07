import type { ThemeBase } from './appearance-settings-types'

export const THEME_PUBLIC_TOKENS = [
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--popover',
  '--popover-foreground',
  '--primary',
  '--primary-foreground',
  '--secondary',
  '--secondary-foreground',
  '--muted',
  '--muted-foreground',
  '--accent',
  '--accent-foreground',
  '--border',
  '--input',
  '--ring',
  '--floating-surface',
  '--dialog-surface',
  '--floating-border',
  '--menu-separator',
  '--sidebar',
  '--sidebar-foreground',
  '--sidebar-primary',
  '--sidebar-primary-foreground',
  '--sidebar-accent',
  '--sidebar-accent-foreground',
  '--sidebar-border',
  '--sidebar-ring',
  '--worktree-sidebar',
  '--worktree-sidebar-foreground',
  '--worktree-sidebar-accent',
  '--worktree-sidebar-accent-foreground',
  '--worktree-sidebar-border',
  '--worktree-sidebar-section-divider',
  '--worktree-sidebar-ring',
  '--callout-note',
  '--text-link',
  '--theme-accent-foreground',
  '--status-success',
  '--status-warning',
  '--destructive',
  '--destructive-foreground'
] as const

export const THEME_REQUIRED_TOKENS = ['--background', '--foreground'] as const

export type ThemeDerivationRule = readonly string[] | { mixForeground: number; into?: string }

export type ThemeCssFallbackRule =
  | ThemeDerivationRule
  | { tint: string; percent: number; into?: string }

const DERIVED_TOKENS: Record<string, ThemeDerivationRule> = {
  '--card': ['--background'],
  '--card-foreground': ['--foreground'],
  '--popover': ['--card', '--background'],
  '--popover-foreground': ['--card-foreground', '--foreground'],
  '--primary': ['--foreground'],
  '--primary-foreground': ['--background'],
  '--muted': ['--secondary'],
  '--secondary': ['--muted'],
  '--muted-foreground': { mixForeground: 70 },
  '--border': { mixForeground: 16 },
  '--floating-border': ['--border'],
  '--menu-separator': ['--border'],
  '--accent': { mixForeground: 12 },
  '--accent-foreground': ['--foreground'],
  '--secondary-foreground': ['--foreground'],
  '--input': ['--border'],
  '--ring': ['--primary'],
  // The sidebar separates from the canvas with an 8% surface step rather than a heavy divider.
  '--sidebar': { mixForeground: 8 },
  '--sidebar-foreground': ['--foreground'],
  '--sidebar-primary': ['--primary'],
  '--sidebar-primary-foreground': ['--primary-foreground'],
  '--sidebar-accent': ['--accent'],
  '--sidebar-accent-foreground': ['--accent-foreground'],
  '--sidebar-border': ['--border'],
  '--sidebar-ring': ['--ring'],
  '--worktree-sidebar': ['--sidebar'],
  '--worktree-sidebar-foreground': ['--sidebar-foreground'],
  '--worktree-sidebar-accent': ['--sidebar-accent'],
  '--worktree-sidebar-accent-foreground': ['--sidebar-accent-foreground'],
  '--worktree-sidebar-border': ['--sidebar-border'],
  '--worktree-sidebar-section-divider': { mixForeground: 15, into: '--worktree-sidebar-border' },
  '--worktree-sidebar-ring': ['--sidebar-ring'],
  '--text-link': ['--callout-note']
}

const CSS_FALLBACKS: Record<
  string,
  ThemeCssFallbackRule | Record<ThemeBase, ThemeCssFallbackRule>
> = {
  '--floating-surface': { light: ['--popover'], dark: ['--popover'] },
  '--dialog-surface': { tint: '--background', percent: 96, into: 'transparent' }
}

/** Expands omitted optional tokens from `--background` and `--foreground` in dependency order. */
export function completeThemeTokens(tokens: Readonly<Record<string, string>>): Record<string, string> {
  const complete: Record<string, string> = { ...tokens }
  for (const [token, rule] of Object.entries(DERIVED_TOKENS)) {
    if (complete[token]) {
      continue
    }
    if (!Array.isArray(rule)) {
      const mixRule = rule as { mixForeground: number; into?: string }
      const baseToken = mixRule.into ?? '--background'
      if (complete['--foreground'] && complete[baseToken]) {
        complete[token] =
          `color-mix(in srgb, ${complete['--foreground']} ${mixRule.mixForeground}%, ${complete[baseToken]})`
      }
      continue
    }
    const source = rule.find((candidate) => Boolean(complete[candidate]))
    if (source) {
      complete[token] = complete[source]
    }
  }
  if (!complete['--muted'] && complete['--background'] && complete['--foreground']) {
    complete['--muted'] = `color-mix(in srgb, ${complete['--foreground']} 7%, ${complete['--background']})`
    complete['--secondary'] = complete['--muted']
  }
  if (complete['--popover'] && !complete['--floating-surface']) {
    complete['--floating-surface'] = complete['--popover']
  }
  if (complete['--background'] && !complete['--dialog-surface']) {
    complete['--dialog-surface'] = complete['--background']
  }
  return complete
}

export function themeCssFallback(token: string, base: ThemeBase): ThemeCssFallbackRule | undefined {
  const rule = CSS_FALLBACKS[token]
  if (rule && 'light' in rule) {
    return rule[base]
  }
  if (rule) {
    return rule
  }
  return DERIVED_TOKENS[token]
}
