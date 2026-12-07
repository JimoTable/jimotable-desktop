import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url))
const builderConfig = readFileSync(`${repositoryRoot}/electron-builder.yml`, 'utf8')
const packageJson = JSON.parse(
  readFileSync(`${repositoryRoot}/package.json`, 'utf8')
) as {
  scripts: Record<string, string>
  dependencies: Record<string, string>
}

function extractYamlBlock(config: string, key: string): string[] {
  const lines = config.split('\n')
  const start = lines.findIndex((line) => line === `${key}:`)
  if (start === -1) {
    return []
  }
  const block: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && !line.startsWith(' ')) {
      break
    }
    block.push(line)
  }
  return block
}

describe('electron-builder packaging config', () => {
  it('lets electron-builder resolve the Electron distribution per target platform', () => {
    expect(builderConfig).not.toMatch(/^electronDist:/m)
  })

  it('unpacks only the spawned entry points and nativeImage assets', () => {
    const asarUnpack = extractYamlBlock(builderConfig, 'asarUnpack')
    expect(asarUnpack.length).toBeGreaterThan(0)
    expect(asarUnpack.join('\n')).not.toContain('node_modules')
    expect(asarUnpack.join('\n')).toContain('out/backend/backend-entry.cjs')
    expect(asarUnpack.join('\n')).toContain('out/cli/index.cjs')
    expect(asarUnpack.join('\n')).toContain('out/main/chunks/**/*')
  })

  it('ships the LAN web build outside the asar archive', () => {
    const extraResources = extractYamlBlock(builderConfig, 'extraResources')
    expect(extraResources.join('\n')).toContain('from: out/web')
    expect(extraResources.join('\n')).toContain('to: web')
    expect(extractYamlBlock(builderConfig, 'files').join('\n')).toContain('!out/web/**/*')
  })

  it('declares Linux, macOS (arm64 + x64) and Windows targets', () => {
    expect(builderConfig).toContain('AppImage')
    const macBlock = extractYamlBlock(builderConfig, 'mac').join('\n')
    expect(macBlock).toContain('target: dmg')
    expect(macBlock).toContain('target: zip')
    expect(macBlock).toContain('- arm64')
    expect(macBlock).toContain('- x64')
    expect(builderConfig).toContain('nsis')
  })
})

describe('package scripts and dependencies', () => {
  it('exposes platform build scripts that pin --publish never', () => {
    expect(packageJson.scripts['build:linux']).toContain('--linux AppImage')
    expect(packageJson.scripts['build:mac']).toContain('--mac dmg zip')
    expect(packageJson.scripts['build:mac']).toContain('--arm64')
    expect(packageJson.scripts['build:mac']).toContain('--x64')
    expect(packageJson.scripts['build:win']).toContain('--win nsis')
    // pnpm 11 forwards an extra `--` literally, so the flag must live in the script itself.
    for (const script of ['build:linux', 'build:mac', 'build:win']) {
      expect(packageJson.scripts[script]).toContain('--publish never')
      expect(packageJson.scripts[script]).not.toContain('-- --publish')
    }
  })

  it('does not declare renderer packages that are unused in src', () => {
    expect(packageJson.dependencies).not.toHaveProperty('vue-i18n')
    expect(packageJson.dependencies).not.toHaveProperty('vue-router')
  })
})
