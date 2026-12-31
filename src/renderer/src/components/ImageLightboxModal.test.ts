// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { AttachmentItemMetadata } from '@shared/catalog/catalog-types'
import { useImagePreviewStore } from '../stores/image-preview-store'
import { useWorkspaceStore } from '../stores/workspace-store'
import ImageLightboxModal from './ImageLightboxModal.vue'

const now = '2026-01-01T00:00:00.000Z'

function attachment(
  attachmentId: string,
  mimeType = 'image/png',
  sizeBytes = 1536,
  fileName = `${attachmentId}.png`
): AttachmentItemMetadata {
  return {
    attachmentId,
    fileName,
    mimeType,
    sizeBytes,
    sha256: 'sha',
    createdAt: now
  }
}

function readResult(
  attachmentId: string,
  options: {
    mimeType?: string
    bytesBase64?: string
    fileName?: string
    sizeBytes?: number
  } = {}
) {
  return {
    metadata: attachment(
      attachmentId,
      options.mimeType ?? 'image/png',
      options.sizeBytes ?? 1536,
      options.fileName ?? `${attachmentId}.png`
    ),
    bytesBase64: options.bytesBase64 ?? btoa('image-bytes')
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const mounted: VueWrapper[] = []
let blobCounter = 0
const originalCreateObjectUrl = URL.createObjectURL
const originalRevokeObjectUrl = URL.revokeObjectURL

function installUrlMocks(): void {
  URL.createObjectURL = vi.fn(
    () => `blob:lightbox-${++blobCounter}`
  ) as unknown as typeof URL.createObjectURL
  URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL
}

function mountLightbox(
  readAttachmentBytes: (attachmentId: string) => Promise<ReturnType<typeof readResult>>
) {
  const wrapper = mount(ImageLightboxModal, {
    attachTo: document.body,
    props: { readAttachmentBytes }
  })
  mounted.push(wrapper)
  return {
    wrapper,
    preview: useImagePreviewStore()
  }
}

function dialogEl(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.image-lightbox')
}

function imageEl(): HTMLImageElement | null {
  return document.body.querySelector<HTMLImageElement>('.lightbox-image')
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(
    document.body.querySelectorAll<HTMLButtonElement>('.image-lightbox button')
  ).find((candidate) => candidate.textContent?.trim() === text)
  if (!button) {
    throw new Error(`button not found: ${text}`)
  }
  return button
}

function buttonByAriaLabel(label: string): HTMLButtonElement {
  const button = Array.from(
    document.body.querySelectorAll<HTMLButtonElement>('.image-lightbox button')
  ).find((candidate) => candidate.getAttribute('aria-label') === label)
  if (!button) {
    throw new Error(`button not found: ${label}`)
  }
  return button
}

async function settle(): Promise<void> {
  await nextTick()
  await flushPromises()
  await nextTick()
}

function dispatchKey(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...init
  })
  window.dispatchEvent(event)
  return event
}

function createTrigger(): HTMLButtonElement {
  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.textContent = 'open lightbox'
  document.body.appendChild(trigger)
  trigger.focus()
  return trigger
}

beforeEach(() => {
  setActivePinia(createPinia())
  blobCounter = 0
  installUrlMocks()
  document.body.innerHTML = ''
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) {
    wrapper.unmount()
  }
  document.body.innerHTML = ''
  URL.createObjectURL = originalCreateObjectUrl
  URL.revokeObjectURL = originalRevokeObjectUrl
  vi.restoreAllMocks()
})

describe('ImageLightboxModal opening and navigation', () => {
  it('opens an accessible dialog, loads bytes, renders the blob image and restores focus on close', async () => {
    const trigger = createTrigger()
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open(
      [attachment('att_png', 'image/png', 1536, 'cover.png')],
      0,
      { title: '卡片标题' }
    )
    await settle()

    const dialog = dialogEl()
    expect(dialog).not.toBeNull()
    expect(dialog?.getAttribute('role')).toBe('dialog')
    expect(dialog?.getAttribute('aria-modal')).toBe('true')
    expect(dialog?.getAttribute('aria-label')).toBe('图片预览')
    expect(
      document.activeElement === dialog || document.activeElement === buttonByText('×')
    ).toBe(true)
    expect(readAttachmentBytes).toHaveBeenCalledWith('att_png')
    expect(imageEl()?.getAttribute('src')).toBe('blob:lightbox-1')
    expect(document.querySelector('.lightbox-title')?.textContent?.trim()).toBe('卡片标题')
    expect(document.querySelector('.lightbox-filename')?.textContent?.trim()).toBe('cover.png')
    expect(document.querySelector('.lightbox-filesize')?.textContent?.trim()).toBe('1.5 KB')
    expect(document.querySelector('.lightbox-counter')).toBeNull()

    const revokeMock = URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>
    const dialogSeenAtRevoke: boolean[] = []
    revokeMock.mockImplementation(() => {
      dialogSeenAtRevoke.push(dialogEl() !== null)
    })
    buttonByText('×').click()
    await settle()
    expect(preview.visible).toBe(false)
    expect(dialogEl()).toBeNull()
    expect(revokeMock).toHaveBeenCalledWith('blob:lightbox-1')
    expect(dialogSeenAtRevoke).toEqual([false])
    expect(document.activeElement).toBe(trigger)
  })

  it('supports arrow keys, prev/next buttons, dots and modified-key isolation', async () => {
    const trigger = createTrigger()
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open(
      [
        attachment('att_1'),
        attachment('att_2'),
        attachment('att_3')
      ],
      0,
      { title: '相册' }
    )
    await settle()
    expect(document.querySelector('.lightbox-counter')?.textContent?.trim()).toBe('1 / 3')
    expect(document.querySelectorAll('.lightbox-dot')).toHaveLength(3)
    expect(buttonByAriaLabel('上一张').disabled).toBe(true)
    expect(buttonByAriaLabel('下一张').disabled).toBe(false)

    const ctrlRight = dispatchKey('ArrowRight', { ctrlKey: true })
    expect(ctrlRight.defaultPrevented).toBe(false)
    expect(preview.currentIndex).toBe(0)

    const right = dispatchKey('ArrowRight')
    expect(right.defaultPrevented).toBe(true)
    await settle()
    expect(preview.currentIndex).toBe(1)
    expect(readAttachmentBytes).toHaveBeenLastCalledWith('att_2')
    expect(imageEl()?.getAttribute('src')).toBe('blob:lightbox-2')
    expect(document.querySelector('.lightbox-counter')?.textContent?.trim()).toBe('2 / 3')

    dispatchKey('ArrowRight')
    await settle()
    expect(preview.currentIndex).toBe(2)
    expect(imageEl()?.getAttribute('src')).toBe('blob:lightbox-3')
    expect(buttonByAriaLabel('下一张').disabled).toBe(true)

    dispatchKey('ArrowRight')
    await settle()
    expect(preview.currentIndex).toBe(2)
    expect(readAttachmentBytes).toHaveBeenCalledTimes(3)

    dispatchKey('ArrowLeft')
    await settle()
    expect(preview.currentIndex).toBe(1)
    expect(imageEl()?.getAttribute('src')).toBe('blob:lightbox-2')
    expect(readAttachmentBytes).toHaveBeenCalledTimes(3)

    buttonByAriaLabel('下一张').click()
    await settle()
    expect(preview.currentIndex).toBe(2)
    buttonByAriaLabel('上一张').click()
    await settle()
    expect(preview.currentIndex).toBe(1)
    const dots = Array.from(document.querySelectorAll<HTMLButtonElement>('.lightbox-dot'))
    dots[2]?.click()
    await settle()
    expect(preview.currentIndex).toBe(2)

    const ctrlEscape = dispatchKey('Escape', { ctrlKey: true })
    expect(ctrlEscape.defaultPrevented).toBe(false)
    expect(preview.visible).toBe(true)
    const escape = dispatchKey('Escape')
    expect(escape.defaultPrevented).toBe(true)
    await settle()
    expect(preview.visible).toBe(false)
    expect(dialogEl()).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })
})

describe('ImageLightboxModal zoom, rotation and pan', () => {
  it('handles keyboard, button, wheel and double-click zoom with clamping and rotation', async () => {
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open([attachment('att_png')], 0)
    await settle()
    const zoomValue = () => buttonByAriaLabel('重置缩放').textContent?.trim()

    dispatchKey('+')
    await settle()
    expect(zoomValue()).toBe('125%')
    dispatchKey('=')
    await settle()
    expect(zoomValue()).toBe('150%')
    dispatchKey('-')
    await settle()
    expect(zoomValue()).toBe('125%')

    buttonByText('+').click()
    await settle()
    expect(zoomValue()).toBe('150%')
    buttonByText('-').click()
    await settle()
    expect(zoomValue()).toBe('125%')
    buttonByAriaLabel('重置缩放').click()
    await settle()
    expect(zoomValue()).toBe('100%')

    const wheel = new WheelEvent('wheel', {
      deltaY: -100,
      bubbles: true,
      cancelable: true
    })
    dialogEl()?.dispatchEvent(wheel)
    await settle()
    expect(wheel.defaultPrevented).toBe(true)
    expect(zoomValue()).toBe('125%')
    dialogEl()?.dispatchEvent(
      new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true })
    )
    await settle()
    expect(zoomValue()).toBe('100%')

    imageEl()?.dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true, cancelable: true })
    )
    await settle()
    expect(zoomValue()).toBe('200%')
    imageEl()?.dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true, cancelable: true })
    )
    await settle()
    expect(zoomValue()).toBe('100%')

    dispatchKey('r')
    await settle()
    expect(imageEl()?.style.transform).toContain('rotate(90deg)')
    buttonByAriaLabel('旋转 90°').click()
    await settle()
    expect(imageEl()?.style.transform).toContain('rotate(180deg)')
    dispatchKey('R')
    await settle()
    expect(imageEl()?.style.transform).toContain('rotate(270deg)')

    for (let index = 0; index < 15; index += 1) {
      dispatchKey('+')
    }
    await settle()
    expect(zoomValue()).toBe('400%')
    for (let index = 0; index < 20; index += 1) {
      dispatchKey('-')
    }
    await settle()
    expect(zoomValue()).toBe('25%')

    dispatchKey('0')
    await settle()
    expect(zoomValue()).toBe('100%')
    expect(imageEl()?.style.transform).toBe(
      'translate(0px, 0px) scale(1) rotate(0deg)'
    )
  })

  it('pans with pointer drag only when zoomed and cleans window listeners up', async () => {
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open([attachment('att_png')], 0)
    await settle()
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    addSpy.mockClear()
    removeSpy.mockClear()

    imageEl()?.dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 10,
        clientY: 10
      })
    )
    expect(addSpy).not.toHaveBeenCalled()

    dispatchKey('+')
    dispatchKey('+')
    dispatchKey('+')
    await settle()
    expect(buttonByAriaLabel('重置缩放').textContent?.trim()).toBe('175%')

    imageEl()?.dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 100,
        clientY: 100
      })
    )
    const addedEvents = addSpy.mock.calls.map((call) => call[0])
    expect(addedEvents).toEqual(
      expect.arrayContaining(['pointermove', 'pointerup', 'pointercancel', 'blur'])
    )

    window.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 130, clientY: 140 })
    )
    await settle()
    expect(imageEl()?.style.transform).toContain('translate(30px, 40px)')

    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 130, clientY: 140 }))
    const removedEvents = removeSpy.mock.calls.map((call) => call[0])
    expect(removedEvents).toEqual(
      expect.arrayContaining(['pointermove', 'pointerup', 'pointercancel', 'blur'])
    )
    window.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 180, clientY: 200 })
    )
    await settle()
    expect(imageEl()?.style.transform).toContain('translate(30px, 40px)')

    imageEl()?.dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 100,
        clientY: 100
      })
    )
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(
      new MouseEvent('pointermove', { clientX: 200, clientY: 200 })
    )
    await settle()
    expect(imageEl()?.style.transform).toContain('translate(30px, 40px)')

    dispatchKey('0')
    await settle()
    expect(imageEl()?.style.transform).toBe(
      'translate(0px, 0px) scale(1) rotate(0deg)'
    )
  })

  it('resets zoom, rotation and pan when navigating slides', async () => {
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open([attachment('att_1'), attachment('att_2')], 0)
    await settle()
    dispatchKey('r')
    dispatchKey('+')
    await settle()
    expect(buttonByAriaLabel('重置缩放').textContent?.trim()).toBe('125%')
    expect(imageEl()?.style.transform).toContain('rotate(90deg)')

    buttonByAriaLabel('下一张').click()
    await settle()
    expect(buttonByAriaLabel('重置缩放').textContent?.trim()).toBe('100%')
    expect(imageEl()?.style.transform).toBe(
      'translate(0px, 0px) scale(1) rotate(0deg)'
    )
  })
})

describe('ImageLightboxModal loading, security and stale requests', () => {
  it('shows a loading skeleton until fetched bytes resolve', async () => {
    const gate = deferred<ReturnType<typeof readResult>>()
    const readAttachmentBytes = vi.fn(() => gate.promise)
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open([attachment('att_png')], 0)
    await nextTick()
    await nextTick()
    expect(document.querySelector('.lightbox-loading')).not.toBeNull()
    expect(imageEl()).toBeNull()
    expect(readAttachmentBytes).toHaveBeenCalledWith('att_png')

    gate.resolve(readResult('att_png'))
    await settle()
    expect(document.querySelector('.lightbox-loading')).toBeNull()
    expect(imageEl()?.getAttribute('src')).toBe('blob:lightbox-1')
  })

  it('rejects server-reported SVG MIME types and retries into a safe image', async () => {
    const svgResult = readResult('att_png', { mimeType: 'image/svg+xml' })
    const safeResult = readResult('att_png')
    const readAttachmentBytes = vi
      .fn()
      .mockResolvedValueOnce(svgResult)
      .mockResolvedValueOnce(safeResult)
    const { preview } = mountLightbox(readAttachmentBytes)
    const revokeMock = URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>
    const dialogSeen: boolean[] = []
    revokeMock.mockImplementation(() => {
      dialogSeen.push(document.querySelector('img[src]') === null)
    })
    preview.open([attachment('att_png')], 0)
    await settle()
    expect(document.querySelector('.lightbox-error')?.textContent).toContain(
      '当前图片文件类型不受支持，请下载后查看'
    )
    expect(imageEl()).toBeNull()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(document.querySelector('.lightbox-error button')?.textContent?.trim()).toBe('重试')

    buttonByText('重试').click()
    await settle()
    expect(readAttachmentBytes).toHaveBeenCalledTimes(2)
    expect(document.querySelector('.lightbox-error')).toBeNull()
    expect(imageEl()?.getAttribute('src')).toBe('blob:lightbox-1')
    expect(dialogSeen).toEqual([])
  })

  it('shows a clear error for invalid base64 data without creating an ObjectURL', async () => {
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId, { bytesBase64: 'not-valid-base64!!!' })
    )
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open([attachment('att_png')], 0)
    await settle()
    expect(document.querySelector('.lightbox-error')?.textContent).toContain(
      '图片数据解析失败，请重试或下载原图'
    )
    expect(imageEl()).toBeNull()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })

  it('discards stale async fetches after slide switches or close without leaking ObjectURLs', async () => {
    const gate1 = deferred<ReturnType<typeof readResult>>()
    const gate2 = deferred<ReturnType<typeof readResult>>()
    const gate3 = deferred<ReturnType<typeof readResult>>()
    const readAttachmentBytes = vi
      .fn()
      .mockImplementationOnce(() => gate1.promise)
      .mockImplementationOnce(() => gate2.promise)
      .mockImplementationOnce(() => gate3.promise)
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open([attachment('att_1'), attachment('att_2')], 0)
    await nextTick()
    await nextTick()
    expect(readAttachmentBytes).toHaveBeenCalledWith('att_1')

    preview.next()
    await nextTick()
    await nextTick()
    expect(readAttachmentBytes).toHaveBeenCalledWith('att_2')

    gate2.resolve(readResult('att_2'))
    await settle()
    expect(imageEl()?.getAttribute('src')).toBe('blob:lightbox-1')
    gate1.resolve(readResult('att_1'))
    await settle()
    expect(imageEl()?.getAttribute('src')).toBe('blob:lightbox-1')
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()

    preview.close()
    await nextTick()
    expect(dialogEl()).toBeNull()

    preview.open([attachment('att_3')], 0)
    await nextTick()
    await nextTick()
    expect(readAttachmentBytes).toHaveBeenCalledWith('att_3')
    preview.close()
    await nextTick()
    await nextTick()
    gate3.resolve(readResult('att_3'))
    await settle()
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:lightbox-1')
  })
})

describe('ImageLightboxModal LRU cache, lifecycle cleanup and download', () => {
  it('keeps a 5-entry LRU cache, never evicts the displayed image and refetches evicted slides', async () => {
    const items = Array.from({ length: 6 }, (_, index) =>
      attachment(`att_${index}`)
    )
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open(items, 0)
    await settle()
    for (let index = 1; index < 6; index += 1) {
      preview.next()
      await settle()
      expect(imageEl()?.getAttribute('src')).toBe(`blob:lightbox-${index + 1}`)
    }
    expect(readAttachmentBytes).toHaveBeenCalledTimes(6)
    const createObjectUrl = URL.createObjectURL as unknown as ReturnType<typeof vi.fn>
    const revokeObjectUrl = URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>
    expect(createObjectUrl).toHaveBeenCalledTimes(6)
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:lightbox-1')
    expect(imageEl()?.getAttribute('src')).toBe('blob:lightbox-6')

    preview.open(items, 0)
    await settle()
    expect(readAttachmentBytes).toHaveBeenCalledTimes(7)
    expect(readAttachmentBytes).toHaveBeenLastCalledWith('att_0')
    expect(createObjectUrl).toHaveBeenCalledTimes(7)
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:lightbox-2')
    expect(imageEl()?.getAttribute('src')).toBe('blob:lightbox-7')
  })

  it('touches cache hits in LRU order instead of evicting the most recently viewed slide', async () => {
    const items = Array.from({ length: 6 }, (_, index) =>
      attachment(`att_${index}`)
    )
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open(items, 0)
    await settle()
    for (let index = 1; index < 5; index += 1) {
      preview.next()
      await settle()
    }
    preview.goTo(0)
    await settle()
    expect(readAttachmentBytes).toHaveBeenCalledTimes(5)
    expect(imageEl()?.getAttribute('src')).toBe('blob:lightbox-1')

    preview.goTo(5)
    await settle()
    expect(readAttachmentBytes).toHaveBeenLastCalledWith('att_5')
    expect(URL.createObjectURL).toHaveBeenCalledTimes(6)
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:lightbox-2')
  })

  it('revokes cached ObjectURLs after DOM flush on close and on active Base switch', async () => {
    const trigger = createTrigger()
    const workspace = useWorkspaceStore()
    workspace.activeBaseId = 'base_1'
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open([attachment('att_1'), attachment('att_2')], 0)
    await settle()
    preview.next()
    await settle()
    const revokeMock = URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>
    const violations: string[] = []
    revokeMock.mockImplementation((url: string) => {
      if (
        dialogEl() !== null ||
        document.querySelector(`img[src="${url}"]`) !== null
      ) {
        violations.push(url)
      }
    })
    preview.close()
    await settle()
    expect(dialogEl()).toBeNull()
    expect(revokeMock).toHaveBeenCalledWith('blob:lightbox-1')
    expect(revokeMock).toHaveBeenCalledWith('blob:lightbox-2')
    expect(violations).toEqual([])
    expect(document.activeElement).toBe(trigger)

    preview.open([attachment('att_3')], 0)
    await settle()
    revokeMock.mockClear()
    revokeMock.mockImplementation((url: string) => {
      if (
        dialogEl() !== null ||
        document.querySelector(`img[src="${url}"]`) !== null
      ) {
        violations.push(url)
      }
    })
    workspace.activeBaseId = 'base_2'
    await settle()
    expect(preview.visible).toBe(false)
    expect(dialogEl()).toBeNull()
    expect(revokeMock).toHaveBeenCalledWith('blob:lightbox-3')
    expect(violations).toEqual([])
  })

  it('downloads using cached bytes and revokes the temporary download URL cleanly', async () => {
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId, { fileName: 'cover.png' })
    )
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {})
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open([attachment('att_png', 'image/png', 1536, 'cover.png')], 0)
    await settle()
    expect(readAttachmentBytes).toHaveBeenCalledTimes(1)
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)

    buttonByAriaLabel('下载原图').click()
    await settle()
    expect(readAttachmentBytes).toHaveBeenCalledTimes(1)
    expect(anchorClick).toHaveBeenCalledTimes(1)
    expect(URL.createObjectURL).toHaveBeenCalledTimes(2)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:lightbox-2')
    expect(imageEl()?.getAttribute('src')).toBe('blob:lightbox-1')
  })

  it('downloads from the error fallback by fetching bytes and revoking the temp URL', async () => {
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {})
    const readAttachmentBytes = vi
      .fn()
      .mockRejectedValueOnce(new Error('read failed'))
      .mockResolvedValueOnce(readResult('att_png', { fileName: 'fallback.png' }))
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open([attachment('att_png')], 0)
    await settle()
    expect(document.querySelector('.lightbox-error')).not.toBeNull()
    expect(URL.createObjectURL).not.toHaveBeenCalled()

    const errorDownload = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.lightbox-error button')
    ).find((button) => button.textContent?.trim() === '下载原图')
    expect(errorDownload).toBeDefined()
    errorDownload?.click()
    await settle()
    expect(readAttachmentBytes).toHaveBeenCalledTimes(2)
    expect(anchorClick).toHaveBeenCalledTimes(1)
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob))
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:lightbox-1')
  })

  it('closes on backdrop clicks but ignores clicks on the image or toolbar', async () => {
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    const { preview } = mountLightbox(readAttachmentBytes)
    preview.open([attachment('att_png')], 0)
    await settle()

    imageEl()?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settle()
    expect(preview.visible).toBe(true)

    const toolbar = document.querySelector('.lightbox-toolbar')
    toolbar?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settle()
    expect(preview.visible).toBe(true)

    const canvas = document.querySelector('.lightbox-canvas')
    canvas?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settle()
    expect(preview.visible).toBe(false)
    expect(dialogEl()).toBeNull()
  })

  it('releases cached ObjectURLs when the modal unmounts while open', async () => {
    const readAttachmentBytes = vi.fn(async (attachmentId: string) =>
      readResult(attachmentId)
    )
    const { wrapper, preview } = mountLightbox(readAttachmentBytes)
    preview.open([attachment('att_1'), attachment('att_2')], 0)
    await settle()
    preview.next()
    await settle()
    const revokeMock = URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>
    const violations: string[] = []
    revokeMock.mockImplementation((url: string) => {
      if (document.querySelector(`img[src="${url}"]`) !== null) {
        violations.push(url)
      }
    })
    wrapper.unmount()
    expect(dialogEl()).toBeNull()
    expect(revokeMock).toHaveBeenCalledWith('blob:lightbox-1')
    expect(revokeMock).toHaveBeenCalledWith('blob:lightbox-2')
    expect(violations).toEqual([])
  })
})
