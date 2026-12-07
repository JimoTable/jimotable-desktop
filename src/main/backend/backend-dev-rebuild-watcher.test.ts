import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { watchBackendDevRebuilds, readBackendDevBuildStamp } from './backend-dev-rebuild-watcher'

const temporaryDirectories: string[] = []
const stopWatchers: Array<() => void> = []

function createStampPath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-dev-rebuild-'))
  temporaryDirectories.push(directory)
  return join(directory, '.backend-build-stamp')
}

afterEach(() => {
  for (const stop of stopWatchers.splice(0)) {
    stop()
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('watchBackendDevRebuilds', () => {
  it('ignores the missing startup stamp and triggers once per new build', async () => {
    const stampPath = createStampPath()
    const rebuilds: string[] = []
    stopWatchers.push(
      watchBackendDevRebuilds({
        stampPath,
        intervalMs: 10,
        onRebuild: () => {
          rebuilds.push('restart')
        }
      })
    )

    // The stamp does not exist until the first real rebuild; startup must not restart anything.
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(rebuilds).toHaveLength(0)

    writeFileSync(stampPath, 'build-1\n')
    await vi.waitFor(() => expect(rebuilds).toHaveLength(1), { timeout: 5_000 })

    // Re-writing an identical stamp (same build flushed twice) must not restart again.
    writeFileSync(stampPath, 'build-1\n')
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(rebuilds).toHaveLength(1)

    writeFileSync(stampPath, 'build-2\n')
    await vi.waitFor(() => expect(rebuilds).toHaveLength(2), { timeout: 5_000 })
  })

  it('restarts when a rebuild lands between capturing the baseline and starting the watcher', async () => {
    const stampPath = createStampPath()
    writeFileSync(stampPath, 'build-baseline\n')
    const initialStamp = readBackendDevBuildStamp(stampPath)
    expect(initialStamp).toBe('build-baseline')

    // The backend spends this window forking and booting; esbuild flushes a new bundle meanwhile.
    writeFileSync(stampPath, 'build-during-bootstrap\n')

    const rebuilds: string[] = []
    stopWatchers.push(
      watchBackendDevRebuilds({
        stampPath,
        initialStamp: initialStamp ?? null,
        intervalMs: 10,
        onRebuild: () => {
          rebuilds.push('restart')
        }
      })
    )

    await vi.waitFor(() => expect(rebuilds).toHaveLength(1), { timeout: 5_000 })

    // Later rebuilds keep restarting exactly once each.
    writeFileSync(stampPath, 'build-after-start\n')
    await vi.waitFor(() => expect(rebuilds).toHaveLength(2), { timeout: 5_000 })
  })

  it('treats a missing captured baseline as absent so the first build after bootstrap restarts', async () => {
    const stampPath = createStampPath()
    const initialStamp = readBackendDevBuildStamp(stampPath)
    expect(initialStamp).toBeUndefined()

    const rebuilds: string[] = []
    stopWatchers.push(
      watchBackendDevRebuilds({
        stampPath,
        initialStamp: initialStamp ?? null,
        intervalMs: 10,
        onRebuild: () => {
          rebuilds.push('restart')
        }
      })
    )

    writeFileSync(stampPath, 'build-1\n')
    await vi.waitFor(() => expect(rebuilds).toHaveLength(1), { timeout: 5_000 })
  })

  it('serializes overlapping rebuilds and keeps reporting failures without stopping', async () => {
    const stampPath = createStampPath()
    const onError = vi.fn()
    let attempts = 0
    const maxConcurrent = { value: 0 }
    let active = 0

    stopWatchers.push(
      watchBackendDevRebuilds({
        stampPath,
        intervalMs: 10,
        onRebuild: async () => {
          active += 1
          maxConcurrent.value = Math.max(maxConcurrent.value, active)
          attempts += 1
          await new Promise((resolve) => setTimeout(resolve, 20))
          active -= 1
          if (attempts === 1) {
            throw new Error('restart-failed')
          }
        },
        onError
      })
    )

    writeFileSync(stampPath, 'build-1\n')
    await vi.waitFor(() => expect(attempts).toBe(1), { timeout: 5_000 })
    writeFileSync(stampPath, 'build-2\n')
    await vi.waitFor(() => expect(attempts).toBe(2), { timeout: 5_000 })

    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'restart-failed' }))
    expect(maxConcurrent.value).toBe(1)
  })
})
