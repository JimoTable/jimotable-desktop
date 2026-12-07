import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

function collectFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const fullPath = join(directory, entry)
    if (statSync(fullPath).isDirectory()) {
      return collectFiles(fullPath)
    }
    return /\.(vue|css)$/.test(entry) && entry !== 'tokens.css' ? [fullPath] : []
  })
}

describe('renderer color discipline', () => {
  it('contains no raw hex colors outside tokens.css', () => {
    const root = resolve(process.cwd(), 'src/renderer/src')
    const offenders = collectFiles(root).flatMap((file) => {
      const text = readFileSync(file, 'utf8')
      const matches = text.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []
      return matches.map((match) => `${file}: ${match}`)
    })
    expect(offenders).toEqual([])
  })
})
