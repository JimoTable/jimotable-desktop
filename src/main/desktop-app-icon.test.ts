import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const nativeImageMock = vi.hoisted(() => ({
  createFromPath: vi.fn(),
  createEmpty: vi.fn(),
  createFromDataURL: vi.fn()
}))

vi.mock('electron', () => ({ nativeImage: nativeImageMock }))
vi.mock('../../resources/icon.png?asset', () => ({ default: '/mock/icon.png' }))
vi.mock('../../resources/tray/jimo-tray.png?asset', () => ({ default: '/mock/jimo-tray.png' }))
vi.mock('../../resources/tray/jimo-trayTemplate.png?asset', () => ({
  default: '/mock/jimo-trayTemplate.png'
}))
vi.mock('../../resources/tray/jimo-trayTemplate@2x.png?asset', () => ({
  default: '/mock/jimo-trayTemplate@2x.png'
}))

import {
  TRANSPARENT_ICON_DATA_URL,
  loadDesktopAppIcon,
  loadDesktopTrayIcon
} from './desktop-app-icon'

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url))

type MockImage = {
  isEmpty: ReturnType<typeof vi.fn>
  getSize: ReturnType<typeof vi.fn>
  resize: ReturnType<typeof vi.fn>
  toPNG: ReturnType<typeof vi.fn>
  addRepresentation: ReturnType<typeof vi.fn>
  setTemplateImage: ReturnType<typeof vi.fn>
}

function createMockImage(
  empty = false,
  size: { width: number; height: number } = { width: 512, height: 512 }
): MockImage {
  const image: MockImage = {
    isEmpty: vi.fn(() => empty),
    getSize: vi.fn(() => size),
    resize: vi.fn(),
    toPNG: vi.fn(() => Buffer.from([0x89, 0x50, 0x4e, 0x47])),
    addRepresentation: vi.fn(),
    setTemplateImage: vi.fn()
  }
  const resized = { ...image, isEmpty: vi.fn(() => false) }
  image.resize.mockReturnValue(resized)
  return image
}

function readPngHeader(relativePath: string): {
  width: number
  height: number
  colorType: number
} {
  const buffer = readFileSync(`${repositoryRoot}/${relativePath}`)
  expect(buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    colorType: buffer[25]
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function readPngDimensions(png: Buffer): { width: number; height: number } {
  expect(png.subarray(0, 8)).toEqual(PNG_SIGNATURE)
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

/** Parses ICNS (4-byte type + big-endian length + PNG payload per entry). */
function parseIcns(buffer: Buffer): Map<string, Buffer> {
  expect(buffer.subarray(0, 4).toString('ascii')).toBe('icns')
  expect(buffer.readUInt32BE(4)).toBe(buffer.length)
  const entries = new Map<string, Buffer>()
  let offset = 8
  while (offset < buffer.length) {
    const type = buffer.toString('ascii', offset, offset + 4)
    const length = buffer.readUInt32BE(offset + 4)
    expect(length).toBeGreaterThan(8)
    expect(offset + length).toBeLessThanOrEqual(buffer.length)
    entries.set(type, buffer.subarray(offset + 8, offset + length))
    offset += length
  }
  return entries
}

type PngChunk = { type: string; payload: Buffer }

const CRC32_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  }
  return value >>> 0
})

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** Parses a PNG data URL and asserts every chunk CRC32, mirroring what decoders enforce. */
function decodeDataUrlPng(dataUrl: string): { buffer: Buffer; chunks: PngChunk[] } {
  const prefix = 'data:image/png;base64,'
  expect(dataUrl.startsWith(prefix)).toBe(true)
  const buffer = Buffer.from(dataUrl.slice(prefix.length), 'base64')
  expect(buffer.subarray(0, 8)).toEqual(PNG_SIGNATURE)

  const chunks: PngChunk[] = []
  let offset = 8
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const payloadEnd = offset + 8 + length
    expect(payloadEnd + 4).toBeLessThanOrEqual(buffer.length)
    const payload = buffer.subarray(offset + 8, payloadEnd)
    // PNG stores CRC32 over the chunk type followed by its payload.
    expect(buffer.readUInt32BE(payloadEnd)).toBe(crc32(buffer.subarray(offset + 4, payloadEnd)))
    chunks.push({ type, payload })
    offset = payloadEnd + 4
  }
  expect(chunks.at(-1)?.type).toBe('IEND')
  return { buffer, chunks }
}

beforeEach(() => {
  nativeImageMock.createFromPath.mockReset()
  nativeImageMock.createEmpty.mockReset()
  nativeImageMock.createFromDataURL.mockReset()
})

describe('desktop icon assets', () => {
  it('ships an RGBA 512x512 application icon', () => {
    expect(statSync(`${repositoryRoot}/resources/icon.png`).size).toBeGreaterThan(0)
    expect(readPngHeader('resources/icon.png')).toEqual({
      width: 512,
      height: 512,
      colorType: 6
    })
  })

  it('ships a multi-size Windows icon', () => {
    const buffer = readFileSync(`${repositoryRoot}/resources/icon.ico`)
    expect(buffer.readUInt16LE(0)).toBe(0)
    expect(buffer.readUInt16LE(2)).toBe(1)
    const count = buffer.readUInt16LE(4)
    expect(count).toBe(7)
    const widths = Array.from({ length: count }, (_, index) => buffer[6 + index * 16])
    // ICO stores 256 as 0.
    expect(widths).toEqual([16, 24, 32, 48, 64, 128, 0])
  })

  it('ships a macOS icns with PNG representations from 16px through 512px', () => {
    const entries = parseIcns(readFileSync(`${repositoryRoot}/resources/icon.icns`))
    expect([...entries.keys()]).toEqual([
      'icp4',
      'icp5',
      'icp6',
      'ic07',
      'ic08',
      'ic09',
      'ic11',
      'ic12',
      'ic13',
      'ic14'
    ])
    for (const png of entries.values()) {
      readPngDimensions(png)
    }
    const expectedSizes: Array<[string, number]> = [
      ['icp4', 16],
      ['icp5', 32],
      ['icp6', 64],
      ['ic07', 128],
      ['ic08', 256],
      ['ic09', 512],
      ['ic11', 32],
      ['ic12', 64],
      ['ic13', 256],
      ['ic14', 512]
    ]
    for (const [type, size] of expectedSizes) {
      const dimensions = readPngDimensions(entries.get(type) as Buffer)
      expect(dimensions).toEqual({ width: size, height: size })
    }
  })

  it('ships colored and macOS template tray icons at the expected sizes', () => {
    expect(readPngHeader('resources/tray/jimo-tray.png')).toEqual({
      width: 32,
      height: 32,
      colorType: 6
    })
    expect(readPngHeader('resources/tray/jimo-trayTemplate.png')).toEqual({
      width: 16,
      height: 16,
      colorType: 6
    })
    expect(readPngHeader('resources/tray/jimo-trayTemplate@2x.png')).toEqual({
      width: 32,
      height: 32,
      colorType: 6
    })
  })

  it('ships the blue/white favicon and links it from both HTML entries', () => {
    const favicon = readFileSync(
      `${repositoryRoot}/src/renderer/src/assets/favicon.svg`,
      'utf8'
    )
    expect(favicon).toContain('viewBox="0 0 36 36"')
    expect(favicon).toContain('#165DFF')
    expect(favicon).toContain('#FFFFFF')
    expect(favicon).not.toContain('#F5F5F5')

    const iconLink = '<link rel="icon" type="image/svg+xml" href="./src/assets/favicon.svg" />'
    expect(readFileSync(`${repositoryRoot}/src/renderer/index.html`, 'utf8')).toContain(iconLink)
    expect(readFileSync(`${repositoryRoot}/src/renderer/web-index.html`, 'utf8')).toContain(
      iconLink
    )
  })
})

describe('transparent fallback PNG', () => {
  it('is a valid 1x1 RGBA PNG with sound chunk CRCs and a zlib-inflatable IDAT', () => {
    const { chunks } = decodeDataUrlPng(TRANSPARENT_ICON_DATA_URL)
    expect(chunks.map((chunk) => chunk.type)).toEqual(['IHDR', 'IDAT', 'IEND'])

    const ihdr = chunks[0]?.payload
    expect(ihdr).toBeDefined()
    expect(ihdr?.readUInt32BE(0)).toBe(1)
    expect(ihdr?.readUInt32BE(4)).toBe(1)
    expect(ihdr?.[8]).toBe(8)
    expect(ihdr?.[9]).toBe(6)

    const idat = Buffer.concat(
      chunks.filter((chunk) => chunk.type === 'IDAT').map((chunk) => chunk.payload)
    )
    // A corrupt IDAT or Adler-32 checksum makes inflateSync throw.
    const raw = inflateSync(idat)
    expect(raw.length).toBe(5)
    expect(raw[0]).toBe(0)
    expect(raw.subarray(1)).toEqual(Buffer.alloc(4, 0))
  })

  it('is the exact data URL handed to nativeImage.createFromDataURL', () => {
    const fallbackIcon = createMockImage()
    nativeImageMock.createFromPath.mockReturnValue(createMockImage(true))
    nativeImageMock.createFromDataURL.mockReturnValue(fallbackIcon)

    loadDesktopTrayIcon('linux')

    const dataUrl = nativeImageMock.createFromDataURL.mock.calls[0]?.[0] as string
    expect(dataUrl).toBe(TRANSPARENT_ICON_DATA_URL)
    const { chunks } = decodeDataUrlPng(dataUrl)
    expect(chunks.map((chunk) => chunk.type)).toContain('IDAT')
  })
})

describe('loadDesktopAppIcon', () => {
  it('loads the packaged 512x512 PNG', () => {
    const image = createMockImage()
    nativeImageMock.createFromPath.mockReturnValue(image)

    expect(loadDesktopAppIcon('darwin')).toBe(image)
    expect(nativeImageMock.createFromPath).toHaveBeenCalledWith('/mock/icon.png')
    expect(image.resize).not.toHaveBeenCalled()
  })

  it('returns undefined when the image cannot be read', () => {
    nativeImageMock.createFromPath.mockReturnValue(createMockImage(true))

    expect(loadDesktopAppIcon('linux')).toBeUndefined()
  })

  it('returns undefined when loading throws', () => {
    nativeImageMock.createFromPath.mockImplementation(() => {
      throw new Error('missing asset')
    })

    expect(loadDesktopAppIcon('linux')).toBeUndefined()
  })

  it('downscales the 512x512 icon to 256x256 on Linux for X11 _NET_WM_ICON', () => {
    const image = createMockImage(false, { width: 512, height: 512 })
    nativeImageMock.createFromPath.mockReturnValue(image)

    const resized = loadDesktopAppIcon('linux')

    expect(image.resize).toHaveBeenCalledWith({ width: 256, height: 256, quality: 'best' })
    expect(resized).toBe(image.resize.mock.results[0]?.value)
  })

  it('keeps the original image on macOS so the Dock renders at full resolution', () => {
    const image = createMockImage(false, { width: 512, height: 512 })
    nativeImageMock.createFromPath.mockReturnValue(image)

    expect(loadDesktopAppIcon('darwin')).toBe(image)
    expect(image.getSize).not.toHaveBeenCalled()
    expect(image.resize).not.toHaveBeenCalled()
  })

  it('keeps the original image on Windows', () => {
    const image = createMockImage(false, { width: 512, height: 512 })
    nativeImageMock.createFromPath.mockReturnValue(image)

    expect(loadDesktopAppIcon('win32')).toBe(image)
    expect(image.resize).not.toHaveBeenCalled()
  })

  it('does not resize on Linux when the image already fits within 256x256', () => {
    const image = createMockImage(false, { width: 256, height: 256 })
    nativeImageMock.createFromPath.mockReturnValue(image)

    expect(loadDesktopAppIcon('linux')).toBe(image)
    expect(image.resize).not.toHaveBeenCalled()
  })
})

describe('loadDesktopTrayIcon', () => {
  it('composes the 1x and 2x macOS template representations', () => {
    const templateIcon = createMockImage()
    const oneX = createMockImage()
    const twoX = createMockImage()
    nativeImageMock.createEmpty.mockReturnValue(templateIcon)
    nativeImageMock.createFromPath.mockImplementation((filePath: string) =>
      filePath === '/mock/jimo-trayTemplate.png' ? oneX : twoX
    )

    expect(loadDesktopTrayIcon('darwin')).toBe(templateIcon)
    expect(templateIcon.addRepresentation).toHaveBeenNthCalledWith(1, {
      scaleFactor: 1,
      buffer: oneX.toPNG()
    })
    expect(templateIcon.addRepresentation).toHaveBeenNthCalledWith(2, {
      scaleFactor: 2,
      buffer: twoX.toPNG()
    })
    expect(templateIcon.setTemplateImage).toHaveBeenCalledWith(true)
  })

  it('uses the colored tray icon outside macOS', () => {
    const coloredTrayIcon = createMockImage()
    nativeImageMock.createFromPath.mockReturnValue(coloredTrayIcon)

    expect(loadDesktopTrayIcon('win32')).toBe(coloredTrayIcon)
    expect(nativeImageMock.createFromPath).toHaveBeenCalledWith('/mock/jimo-tray.png')
    expect(nativeImageMock.createEmpty).not.toHaveBeenCalled()
    expect(coloredTrayIcon.setTemplateImage).not.toHaveBeenCalled()
  })

  it('falls back to a transparent icon when macOS template images are empty', () => {
    const emptyTemplateIcon = createMockImage(true)
    const fallbackIcon = createMockImage()
    nativeImageMock.createEmpty.mockReturnValue(emptyTemplateIcon)
    nativeImageMock.createFromPath.mockReturnValue(createMockImage(true))
    nativeImageMock.createFromDataURL.mockReturnValue(fallbackIcon)

    expect(loadDesktopTrayIcon('darwin')).toBe(fallbackIcon)
    expect(emptyTemplateIcon.setTemplateImage).not.toHaveBeenCalled()
    expect(nativeImageMock.createFromDataURL).toHaveBeenCalledWith(
      expect.stringContaining('data:image/png;base64,')
    )
  })

  it('falls back to a transparent icon when the colored icon is empty', () => {
    const fallbackIcon = createMockImage()
    nativeImageMock.createFromPath.mockReturnValue(createMockImage(true))
    nativeImageMock.createFromDataURL.mockReturnValue(fallbackIcon)

    expect(loadDesktopTrayIcon('linux')).toBe(fallbackIcon)
  })
})
