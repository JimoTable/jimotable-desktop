import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

// macOS ICNS accepts PNG payloads directly. We source every size from the checked-in Windows ICO
// (128/256 are PNG-compressed there) plus the 512x512 PNG, so regeneration needs no native image tool.
const ICNS_TYPES_BY_SIZE = new Map([
  [16, 'icp4'],
  [32, 'icp5'],
  [64, 'icp6'],
  [128, 'ic07'],
  [256, 'ic08'],
  [512, 'ic09']
])

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function readPngSize(png) {
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('expected a PNG payload')
  }
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

function readIcoPngEntries(ico) {
  if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) {
    throw new Error('not an ICO file')
  }
  const count = ico.readUInt16LE(4)
  const entries = new Map()
  for (let index = 0; index < count; index += 1) {
    const entryOffset = 6 + index * 16
    const width = ico[entryOffset] === 0 ? 256 : ico[entryOffset]
    const bytesInResource = ico.readUInt32LE(entryOffset + 8)
    const imageOffset = ico.readUInt32LE(entryOffset + 12)
    const png = ico.subarray(imageOffset, imageOffset + bytesInResource)
    if (png.subarray(0, 8).equals(PNG_SIGNATURE)) {
      entries.set(width, png)
    }
  }
  return entries
}

function icnsEntry(type, payload) {
  const header = Buffer.alloc(8)
  header.write(type, 0, 4, 'ascii')
  header.writeUInt32BE(payload.length + 8, 4)
  return Buffer.concat([header, payload])
}

const repositoryRoot = resolve(import.meta.dirname, '..')
const pngBySize = readIcoPngEntries(readFileSync(resolve(repositoryRoot, 'resources/icon.ico')))
const appIconPng = readFileSync(resolve(repositoryRoot, 'resources/icon.png'))
const appIconSize = readPngSize(appIconPng)
if (appIconSize.width !== 512 || appIconSize.height !== 512) {
  throw new Error('resources/icon.png must be 512x512')
}
pngBySize.set(512, appIconPng)

const entries = []
for (const [size, type] of ICNS_TYPES_BY_SIZE) {
  const png = pngBySize.get(size)
  if (!png) {
    throw new Error(`missing ${size}x${size} PNG source`)
  }
  const actual = readPngSize(png)
  if (actual.width !== size || actual.height !== size) {
    throw new Error(`icon source for ${type} is ${actual.width}x${actual.height}, expected ${size}`)
  }
  entries.push(icnsEntry(type, png))
}
// Retina variants use the pixel size each slot expects: 16@2x, 32@2x, 128@2x and 256@2x.
for (const [size, type] of [
  [32, 'ic11'],
  [64, 'ic12'],
  [256, 'ic13'],
  [512, 'ic14']
]) {
  entries.push(icnsEntry(type, pngBySize.get(size)))
}

const body = Buffer.concat(entries)
const header = Buffer.alloc(8)
header.write('icns', 0, 4, 'ascii')
header.writeUInt32BE(body.length + 8, 4)
writeFileSync(resolve(repositoryRoot, 'resources/icon.icns'), Buffer.concat([header, body]))
process.stdout.write(`wrote resources/icon.icns (${body.length + 8} bytes)\n`)
