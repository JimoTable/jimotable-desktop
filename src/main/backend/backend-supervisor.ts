import { existsSync } from 'node:fs'
import { utilityProcess, type UtilityProcess } from 'electron'
import { JimoError } from '@shared/errors/jimo-error'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import type { WorkspaceChangeEvent } from '@shared/rpc/workspace-change-event'
import {
  deserializeBackendError,
  type BackendChildMessage,
  type BackendControlMessage,
  type BackendBootstrapMessage
} from './backend-rpc-bridge'

export interface BackendSupervisorOptions {
  entryPath: string
  userDataDir: string
  httpPort?: number
  lanEnabled?: boolean
  mcpHttpEnabled?: boolean
  webRoot?: string
  startupTimeoutMs?: number
  requestTimeoutMs?: number
  maxRestartAttempts?: number
  onStatus?: (status: RuntimeStatusSnapshot) => void
  onError?: (error: Error) => void
  onWorkspaceChanged?: (event: WorkspaceChangeEvent) => void
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

function resolveUnpackedEntry(entryPath: string): string {
  const unpacked = entryPath.replace(
    /([\\/])app\.asar(?=[\\/])/,
    '$1app.asar.unpacked'
  )
  return unpacked !== entryPath && existsSync(unpacked) ? unpacked : entryPath
}

/** Owns one utilityProcess, its bootstrap handshake, RPC queue and crash recovery. */
export class BackendSupervisor {
  readonly userDataDir: string
  private readonly entryPath: string
  private child: UtilityProcess | undefined
  private status: RuntimeStatusSnapshot | undefined
  private ready = false
  private stopping = false
  private hasBooted = false
  private restartAttempts = 0
  private restartTimer: NodeJS.Timeout | undefined
  private stabilityTimer: NodeJS.Timeout | undefined
  private startPromise: Promise<void> | undefined
  private restartPromise: Promise<void> | undefined
  private stopPromise: Promise<void> | undefined
  private restartGeneration = 0
  private restartCancelled = false
  private startup:
    | { resolve: () => void; reject: (error: Error) => void }
    | undefined
  private stopWaiter: (() => void) | undefined
  private nextRequestId = 1
  private readonly pending = new Map<number, PendingRequest>()

  constructor(private readonly options: BackendSupervisorOptions) {
    this.entryPath = resolveUnpackedEntry(options.entryPath)
    this.userDataDir = options.userDataDir
  }

  get currentStatus(): RuntimeStatusSnapshot | undefined {
    return this.status
  }

  start(): Promise<void> {
    if (this.child && this.ready) {
      return Promise.resolve()
    }
    if (this.startPromise) {
      return this.startPromise
    }
    this.stopping = false
    const startPromise = this.spawnAndBootstrap().finally(() => {
      if (this.startPromise === startPromise) {
        this.startPromise = undefined
      }
    })
    this.startPromise = startPromise
    return startPromise
  }

  /**
   * Dev-only clean reload: stops the running utilityProcess and forks the rebuilt bundle again.
   * Concurrent rebuilds coalesce into one restart; a rebuild observed while a restart is in
   * flight schedules a second one so no bundle version is skipped.
   */
  restart(): Promise<void> {
    this.restartCancelled = false
    this.restartGeneration += 1
    if (!this.restartPromise) {
      this.restartPromise = this.drainRestarts().finally(() => {
        this.restartPromise = undefined
      })
    }
    return this.restartPromise
  }

  private async drainRestarts(): Promise<void> {
    let handled = 0
    while (!this.restartCancelled && handled < this.restartGeneration) {
      const starting = this.startPromise
      if (starting) {
        try {
          await starting
        } catch {
          // A failed startup is retried by the start below; restarting must not mask it.
        }
      }
      await this.stopProcess()
      if (this.restartCancelled) {
        return
      }
      // Capture after stop: the fork below reads the bundle synchronously, so every rebuild
      // requested before this point is picked up by this restart.
      const covered = this.restartGeneration
      this.restartAttempts = 0
      await this.start()
      handled = covered
    }
  }

  private async spawnAndBootstrap(): Promise<void> {
    const bootstrap: BackendBootstrapMessage = {
      type: 'bootstrap',
      userDataDir: this.userDataDir,
      httpPort: this.options.httpPort,
      lanEnabled: this.options.lanEnabled,
      mcpHttpEnabled: this.options.mcpHttpEnabled,
      webRoot: this.options.webRoot
    }
    let child: UtilityProcess
    try {
      child = utilityProcess.fork(this.entryPath, [], {
        serviceName: 'jimotable-backend',
        env: {
          ...process.env,
          JIMO_USER_DATA_DIR: this.userDataDir
        }
      })
    } catch (error) {
      throw new JimoError(
        'STORAGE_ERROR',
        `Unable to start the backend process: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
    this.child = child
    this.ready = false
    const ready = new Promise<void>((resolve, reject) => {
      this.startup = { resolve, reject }
    })
    child.on('message', (message: BackendChildMessage) => {
      if (this.child === child) {
        this.handleMessage(message)
      }
    })
    child.on('exit', (code) => this.handleExit(child, code))
    child.postMessage(bootstrap)
    try {
      await this.withTimeout(
        ready,
        this.options.startupTimeoutMs ?? 20_000,
        'Backend startup timed out'
      )
    } catch (error) {
      if (this.child === child) {
        this.child = undefined
        this.ready = false
      }
      child.kill()
      throw error
    }
  }

  async request<T = unknown>(method: string, args: unknown[] = []): Promise<T> {
    const child = this.child
    if (!child || !this.ready) {
      throw new JimoError('STORAGE_ERROR', 'Backend process is not ready')
    }
    const id = this.nextRequestId
    this.nextRequestId += 1
    const timeoutMs = this.options.requestTimeoutMs ?? 120_000
    const promise = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new JimoError('STORAGE_ERROR', `Backend request timed out: ${method}`))
      }, timeoutMs)
      timer.unref()
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer
      })
    })
    const message: BackendControlMessage = {
      type: 'rpc',
      id,
      method,
      args
    }
    child.postMessage(message)
    return promise
  }

  async getRuntimeStatus(): Promise<RuntimeStatusSnapshot> {
    return this.request<RuntimeStatusSnapshot>('getRuntimeStatus')
  }

  async stop(): Promise<void> {
    // Shutdown must win over a queued dev restart; otherwise stop() could respawn the backend.
    this.restartCancelled = true
    await this.stopProcess()
  }

  private stopProcess(): Promise<void> {
    // Shutdown can race a dev restart; share one teardown instead of posting shutdown twice.
    if (!this.stopPromise) {
      this.stopPromise = this.performStop().finally(() => {
        this.stopPromise = undefined
      })
    }
    return this.stopPromise
  }

  private async performStop(): Promise<void> {
    this.stopping = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = undefined
    }
    if (this.stabilityTimer) {
      clearTimeout(this.stabilityTimer)
      this.stabilityTimer = undefined
    }
    const child = this.child
    if (!child) {
      return
    }
    const exited = new Promise<void>((resolve) => {
      this.stopWaiter = resolve
    })
    child.postMessage({ type: 'shutdown' } satisfies BackendControlMessage)
    await Promise.race([
      exited,
      this.withTimeout(exited, 5_000, 'Backend shutdown timed out').catch(() => undefined)
    ])
    if (this.child === child) {
      this.child = undefined
      this.ready = false
      child.kill()
    }
    this.rejectPending(new JimoError('STORAGE_ERROR', 'Backend is shutting down'))
  }

  private handleMessage(message: BackendChildMessage): void {
    if (!message || typeof message !== 'object') {
      return
    }
    switch (message.type) {
      case 'ready':
        this.status = message.status
        this.ready = true
        this.hasBooted = true
        if (this.stabilityTimer) {
          clearTimeout(this.stabilityTimer)
        }
        // Only a process that stays alive for a while clears the crash-loop budget.
        this.stabilityTimer = setTimeout(() => {
          this.stabilityTimer = undefined
          this.restartAttempts = 0
        }, 30_000)
        this.stabilityTimer.unref()
        this.startup?.resolve()
        this.startup = undefined
        this.options.onStatus?.(message.status)
        return
      case 'error': {
        const error = new JimoError('STORAGE_ERROR', message.message)
        this.startup?.reject(error)
        this.startup = undefined
        this.options.onError?.(error)
        return
      }
      case 'rpc-result': {
        const pending = this.pending.get(message.id)
        if (pending) {
          clearTimeout(pending.timer)
          this.pending.delete(message.id)
          pending.resolve(message.result)
        }
        return
      }
      case 'rpc-error': {
        const pending = this.pending.get(message.id)
        if (pending) {
          clearTimeout(pending.timer)
          this.pending.delete(message.id)
          pending.reject(deserializeBackendError(message.error))
        }
        return
      }
      case 'stopped':
        this.ready = false
        this.stopWaiter?.()
        this.stopWaiter = undefined
        return
      case 'workspace-changed':
        this.options.onWorkspaceChanged?.(message.event)
        return
    }
  }

  private handleExit(child: UtilityProcess, code: number): void {
    if (this.child !== child) {
      return
    }
    this.child = undefined
    this.ready = false
    if (this.stabilityTimer) {
      clearTimeout(this.stabilityTimer)
      this.stabilityTimer = undefined
    }
    this.stopWaiter?.()
    this.stopWaiter = undefined
    if (this.startup) {
      this.startup.reject(
        new JimoError('STORAGE_ERROR', `Backend exited during startup (code ${code})`)
      )
      this.startup = undefined
    }
    this.rejectPending(
      new JimoError('STORAGE_ERROR', `Backend process exited unexpectedly (code ${code})`)
    )
    if (this.stopping || !this.hasBooted) {
      return
    }
    if (this.restartAttempts >= (this.options.maxRestartAttempts ?? 4)) {
      this.options.onError?.(
        new JimoError('STORAGE_ERROR', 'Backend process exceeded the restart limit')
      )
      return
    }
    const attempt = this.restartAttempts
    this.restartAttempts += 1
    const delay = Math.min(250 * 2 ** attempt, 5_000)
    console.error(`[backend] exited with code ${code}; restarting in ${delay}ms`)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined
      void this.start().catch((error: unknown) => {
        console.error('[backend] restart failed', error)
      })
    }, delay)
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    message: string
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new JimoError('STORAGE_ERROR', message)),
        timeoutMs
      )
      timer.unref()
      promise.then(
        (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        (error: unknown) => {
          clearTimeout(timer)
          reject(error)
        }
      )
    })
  }
}
