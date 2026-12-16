import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUILT_IN_THEME_ID } from '@shared/appearance/appearance-settings-types'
import { contrastRatio, over } from '@shared/appearance/rgba-contrast'
import { applyDocumentTheme } from './document-theme'
import { resolveLeftSidebarStyleVariables } from './left-sidebar-appearance'
import {
  MIN_TEXT_CONTRAST,
  THEME_ACCENT_FILL_TOKEN,
  evaluateCssColor,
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

function extractCssBlock(source: string, selector: RegExp): string {
  const match = selector.exec(source)
  if (!match) {
    throw new Error(`Missing CSS rule: ${selector.source}`)
  }
  const open = source.indexOf('{', match.index + match[0].length - 1)
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') {
      depth += 1
    } else if (source[index] === '}') {
      depth -= 1
      if (depth === 0) {
        return source.slice(open + 1, index)
      }
    }
  }
  throw new Error(`Unclosed CSS rule: ${selector.source}`)
}

function parseCustomProperties(block: string): Record<string, string> {
  const properties: Record<string, string> = {}
  for (const match of block.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    properties[`--${match[1]}`] = match[2].trim()
  }
  return properties
}

function extractDeclaration(block: string, property: string): string {
  const match = new RegExp(`(?:^|[;\\n])\\s*${property}\\s*:\\s*([^;]+);`).exec(block)
  if (!match) {
    throw new Error(`Missing CSS declaration: ${property}`)
  }
  return match[1].trim()
}

function resolveCssVariables(
  value: string,
  tokens: Readonly<Record<string, string>>,
  seen: ReadonlySet<string> = new Set()
): string {
  const match = /var\(\s*(--[a-z0-9-]+)\s*\)/i.exec(value)
  if (!match) {
    return value
  }
  const token = match[1]
  if (seen.has(token)) {
    throw new Error(`Circular CSS variable: ${token}`)
  }
  const replacement = tokens[token]
  if (!replacement) {
    throw new Error(`Missing CSS variable: ${token}`)
  }
  const resolved = resolveCssVariables(replacement, tokens, new Set([...seen, token]))
  return resolveCssVariables(
    value.slice(0, match.index) + resolved + value.slice(match.index + match[0].length),
    tokens,
    seen
  )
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

describe('workspace error toast contrast', () => {
  it('keeps the composited error pill foreground at WCAG AA in built-in Light and Dark', () => {
    const viewSource = readFileSync(
      resolve(process.cwd(), 'src/renderer/src/views/RecordsWorkspaceView.vue'),
      'utf8'
    )
    const tokensSource = readFileSync(
      resolve(process.cwd(), 'src/renderer/src/styles/tokens.css'),
      'utf8'
    )
    const errorBody = extractCssBlock(viewSource, /\.workspace-error\s*\{/)
    const closeBody = extractCssBlock(viewSource, /\.workspace-error-close\s*\{/)
    const backgroundExpression = extractDeclaration(errorBody, 'background')
    const foregroundExpression = extractDeclaration(errorBody, 'color')
    const closeExpression = extractDeclaration(closeBody, 'color')

    const lightTokens = parseCustomProperties(extractCssBlock(tokensSource, /:root\.light\s*\{/))
    const darkTokens = {
      ...lightTokens,
      ...parseCustomProperties(extractCssBlock(tokensSource, /:root\.dark\s*\{/))
    }

    for (const [theme, tokens] of [
      ['light', lightTokens],
      ['dark', darkTokens]
    ] as const) {
      const background = evaluateCssColor(resolveCssVariables(backgroundExpression, tokens))
      const foreground = evaluateCssColor(resolveCssVariables(foregroundExpression, tokens))
      const close = evaluateCssColor(resolveCssVariables(closeExpression, tokens))
      const workspaceSurface = evaluateCssColor(resolveCssVariables('var(--jt-surface)', tokens))
      expect(background, `${theme} error pill background`).not.toBeNull()
      expect(foreground, `${theme} error pill foreground`).not.toBeNull()
      expect(close, `${theme} error pill close color`).not.toBeNull()
      expect(workspaceSurface, `${theme} workspace surface`).not.toBeNull()
      if (!background || !foreground || !close || !workspaceSurface) {
        continue
      }
      const compositedBackground = over(background, workspaceSurface)
      expect(
        contrastRatio(foreground, compositedBackground),
        `${theme} error pill text contrast`
      ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST)
      expect(
        contrastRatio(close, compositedBackground),
        `${theme} error pill close contrast`
      ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST)
    }
  })
})
