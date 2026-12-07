import { readFileSync } from 'node:fs'

export interface BackendDevRebuildWatcherOptions {
  /** Stamp file `build-backend-entry.mjs --watch` writes once esbuild flushed the new bundle. */
  stampPath: string
  /** Poll interval for the stamp; polling is intentional so no inotify instance is consumed. */
  intervalMs?: number
  /**
   * Stamp captured before the backend was forked. `null` records a known-absent baseline so a
   * rebuild that lands during backend bootstrap still counts as a change; omit to read it now.
   */
  initialStamp?: string | null
  onRebuild: () => void | Promise<void>
  onError?: (error: Error) => void
}

/** Reads the rebuild stamp so callers can capture a baseline before starting the backend. */
export function readBackendDevBuildStamp(stampPath: string): string | undefined {
  try {
    const stamp = readFileSync(stampPath, 'utf8').trim()
    return stamp.length > 0 ? stamp : undefined
  } catch {
    return undefined
  }
}

/**
 * Restarts the dev backend when its bundle is rebuilt. Polls the tiny stamp file with a timer
 * instead of fs.watch/fs.watchFile: the esbuild watcher already holds the inotify watch for
 * these sources, Linux caps inotify instances, and timer polling also cannot miss a rebuild
 * that lands before the first filesystem stat.
 */
export function watchBackendDevRebuilds(options: BackendDevRebuildWatcherOptions): () => void {
  let lastStamp =
    options.initialStamp === undefined
      ? readBackendDevBuildStamp(options.stampPath)
      : (options.initialStamp ?? undefined)
  let queue: Promise<void> = Promise.resolve()
  const poll = (): void => {
    const stamp = readBackendDevBuildStamp(options.stampPath)
    if (stamp === undefined || stamp === lastStamp) {
      return
    }
    lastStamp = stamp
    // Serialize rebuilds: a save during an in-flight restart still gets its own clean reload.
    queue = queue
      .then(() => options.onRebuild())
      .then(() => undefined)
      .catch((error: unknown) => {
        options.onError?.(error instanceof Error ? error : new Error(String(error)))
      })
  }
  // Check once at install time: a rebuild may already have landed during backend bootstrap.
  poll()
  const timer = setInterval(poll, options.intervalMs ?? 400)
  timer.unref()
  return () => clearInterval(timer)
}
