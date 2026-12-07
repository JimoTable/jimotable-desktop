// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { applyDocumentTheme } from './document-theme'

afterEach(() => {
  document.documentElement.classList.remove('dark', 'light')
  document.body.removeAttribute('arco-theme')
})

describe('document theme switching', () => {
  it('applies dark then light across root and Arco body', () => {
    expect(
      applyDocumentTheme('dark', {
        root: document.documentElement,
        body: document.body,
        disableTransitions: false
      })
    ).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.classList.contains('light')).toBe(false)
    expect(document.body.getAttribute('arco-theme')).toBe('dark')

    expect(
      applyDocumentTheme('light', {
        root: document.documentElement,
        body: document.body,
        disableTransitions: false
      })
    ).toBe('light')
    expect(document.documentElement.classList.contains('light')).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.body.hasAttribute('arco-theme')).toBe(false)
  })

  it('resolves the system mode through the media matcher', () => {
    expect(
      applyDocumentTheme('system', {
        root: document.documentElement,
        body: document.body,
        disableTransitions: false,
        matchMedia: () => ({ matches: true })
      })
    ).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })
})
