import {
  normalizeLeftSidebarTintColor,
  normalizeLeftSidebarTintOpacity,
  type AppearanceSettings
} from '@shared/appearance/appearance-settings-types'

export type LeftSidebarStyleVariables = Record<`--${string}`, string>

type LeftSidebarTintSettings = Pick<
  AppearanceSettings,
  'leftSidebarAppearanceMode' | 'leftSidebarTintColor' | 'leftSidebarTintOpacity'
>

/**
 * Computes tinted CSS custom properties for the left Base sidebar.
 * Returns `undefined` in `default` mode so the active theme's `--worktree-sidebar` wins.
 */
export function resolveLeftSidebarStyleVariables(
  settings: LeftSidebarTintSettings | null | undefined
): LeftSidebarStyleVariables | undefined {
  if (settings?.leftSidebarAppearanceMode !== 'tinted') {
    return undefined
  }
  const tintColor = normalizeLeftSidebarTintColor(settings.leftSidebarTintColor)
  const tintPercent = Number((normalizeLeftSidebarTintOpacity(settings.leftSidebarTintOpacity) * 100).toFixed(2))
  const background = `color-mix(in srgb, ${tintColor} ${tintPercent}%, var(--background))`
  const foreground = 'var(--foreground)'
  const accent = `color-mix(in srgb, ${foreground} 9%, ${background})`
  const border = `color-mix(in srgb, ${foreground} 7%, ${background})`
  const ring = `color-mix(in srgb, ${foreground} 44%, ${background})`

  return {
    '--worktree-sidebar': background,
    '--worktree-sidebar-foreground': foreground,
    '--worktree-sidebar-accent': accent,
    '--worktree-sidebar-accent-foreground': foreground,
    '--worktree-sidebar-border': border,
    '--worktree-sidebar-ring': ring,
    '--jt-sidebar': background,
    '--jt-sidebar-foreground': foreground,
    '--jt-sidebar-accent': accent,
    '--jt-sidebar-border': border
  }
}
