// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyTextToClipboard } from './settings-clipboard'

function clearClipboardOverrides(): void {
  Reflect.deleteProperty(document, 'execCommand')
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: undefined,
  })
}

afterEach(() => {
  clearClipboardOverrides()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('copyTextToClipboard', () => {
  it('reports failure and removes the textarea when execCommand returns false', async () => {
    const execCommand = vi.fn(() => false)
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommand,
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    })

    const copied = await copyTextToClipboard('secret-key')

    expect(copied).toBe(false)
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(document.querySelectorAll('textarea')).toHaveLength(0)
  })

  it('reports success when execCommand copies and still cleans up', async () => {
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn(() => true),
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    })

    const copied = await copyTextToClipboard('secret-key')

    expect(copied).toBe(true)
    expect(document.querySelectorAll('textarea')).toHaveLength(0)
  })

  it('uses the clipboard API and never falls back when it succeeds', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const execCommand = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommand,
    })

    const copied = await copyTextToClipboard('secret-key')

    expect(copied).toBe(true)
    expect(writeText).toHaveBeenCalledWith('secret-key')
    expect(execCommand).not.toHaveBeenCalled()
  })

  it('returns false for empty values without touching the clipboard', async () => {
    const execCommand = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommand,
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    })

    expect(await copyTextToClipboard('')).toBe(false)
    expect(execCommand).not.toHaveBeenCalled()
  })
})
