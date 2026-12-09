import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { JIMO_APP_VERSION } from './runtime-version'

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url))
const releaseWorkflow = readFileSync(`${repositoryRoot}/.github/workflows/release.yml`, 'utf8')
const ciWorkflow = readFileSync(`${repositoryRoot}/.github/workflows/ci.yml`, 'utf8')
const packageJson = JSON.parse(
  readFileSync(`${repositoryRoot}/package.json`, 'utf8')
) as { version: string }

function jobBlock(workflow: string, jobName: string): string {
  const marker = `\n  ${jobName}:\n`
  const start = workflow.indexOf(marker)
  if (start === -1) {
    return ''
  }
  const rest = workflow.slice(start + marker.length)
  const nextJob = rest.search(/\n  [a-z][a-z-]*:\n/)
  return nextJob === -1 ? rest : rest.slice(0, nextJob)
}

describe('release workflow gate', () => {
  it('runs check, build and the official-registry production audit before packaging', () => {
    const verify = jobBlock(releaseWorkflow, 'verify')
    expect(verify).toContain('pnpm check')
    expect(verify).toContain('pnpm run build')
    expect(verify).toContain(
      'pnpm audit --prod --audit-level=high --registry=https://registry.npmjs.org'
    )
    expect(jobBlock(releaseWorkflow, 'build')).toContain('needs: verify')
    expect(jobBlock(releaseWorkflow, 'release')).toContain('needs: build')
  })

  it('verifies the release tag matches the package version before packaging', () => {
    const verify = jobBlock(releaseWorkflow, 'verify')
    expect(verify).toContain('Verify tag matches package version')
    expect(verify).toContain('GITHUB_REF_NAME')
    expect(verify).toContain("require('./package.json').version")
    expect(verify).toContain('process.exit(1)')
    expect(verify.indexOf('Verify tag matches package version')).toBeLessThan(
      verify.indexOf('pnpm run build')
    )
    expect(jobBlock(releaseWorkflow, 'build')).toContain('needs: verify')
  })

  it('keeps the runtime app version in sync with package.json', () => {
    expect(JIMO_APP_VERSION).toBe(packageJson.version)
  })

  it('keeps workflows read-only except for the final draft-release job', () => {
    expect(releaseWorkflow).toMatch(/^permissions:\n {2}contents: read$/m)
    expect(ciWorkflow).toMatch(/^permissions:\n {2}contents: read$/m)
    expect(jobBlock(releaseWorkflow, 'release')).toContain('contents: write')
    expect(jobBlock(releaseWorkflow, 'build')).not.toContain('contents: write')
    expect(ciWorkflow).not.toContain('contents: write')
    expect((releaseWorkflow.match(/persist-credentials: false/g) ?? []).length).toBe(2)
    expect((ciWorkflow.match(/persist-credentials: false/g) ?? []).length).toBe(1)
  })

  it('passes macOS and Windows signing secrets only to their own packaging steps', () => {
    const macStep = /- name: Build macOS installers\n([\s\S]*?)(?=\n {6}- name:|\n {6}- uses:)/.exec(
      releaseWorkflow
    )?.[1]
    const windowsStep =
      /- name: Build Windows installers\n([\s\S]*?)(?=\n {6}- name:|\n {6}- uses:)/.exec(
        releaseWorkflow
      )?.[1]
    expect(macStep).toContain('CSC_LINK')
    expect(macStep).toContain('CSC_KEY_PASSWORD')
    expect(macStep).toContain('APPLE_ID')
    expect(macStep).not.toContain('secrets.WIN_CSC_LINK')
    expect(macStep).not.toContain('secrets.WIN_CSC_KEY_PASSWORD')
    expect(windowsStep).toContain('WIN_CSC_LINK')
    expect(windowsStep).toContain('WIN_CSC_KEY_PASSWORD')
    expect(windowsStep).not.toContain('secrets.CSC_LINK')
    expect(windowsStep).not.toContain('secrets.CSC_KEY_PASSWORD')
    expect(windowsStep).not.toContain('secrets.APPLE_')
    // Empty secret env vars make electron-builder resolve "" to the project root dir as a cert file.
    expect(macStep).toContain('unset CSC_LINK')
    expect(macStep).toContain('CSC_IDENTITY_AUTO_DISCOVERY=false')
    expect(windowsStep).toContain('unset WIN_CSC_LINK')
    expect(windowsStep).toContain('CSC_IDENTITY_AUTO_DISCOVERY=false')
  })
})
