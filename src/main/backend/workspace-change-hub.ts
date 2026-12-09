import { AsyncLocalStorage } from 'node:async_hooks'
import type {
  WorkspaceChangeEvent,
  WorkspaceChangeOrigin,
  WorkspaceChangeScope
} from '@shared/rpc/workspace-change-event'
import type { SyncDatabase } from '../sqlite/sync-database'

export interface WorkspaceChangeInput {
  scope: WorkspaceChangeScope
  origin?: WorkspaceChangeOrigin
  baseId?: string
  tableId?: string
}

export interface WorkspaceChangeHubOptions {
  /** The live connection used only for `PRAGMA data_version`; omitted hubs never poll. */
  database?: SyncDatabase
  pollIntervalMs?: number
}

const DEFAULT_POLL_INTERVAL_MS = 1_500

export type WorkspaceChangeListener = (event: WorkspaceChangeEvent) => void

/**
 * Fan-out hub for workspace mutations plus an independent SQLite writer detector.
 *
 * The origin travels in an AsyncLocalStorage frame so every `JimoBackendApi` signature stays
 * unchanged while a call from MCP, LAN HTTP or import labels its own events. Listener failures
 * are contained here: a broken subscriber must never fail the write that triggered it.
 */
export class WorkspaceChangeHub {
  private readonly originStorage = new AsyncLocalStorage<WorkspaceChangeOrigin>()
  private readonly listeners = new Set<WorkspaceChangeListener>()
  private readonly database: SyncDatabase | undefined
  private readonly pollIntervalMs: number
  private sequence = 0
  private watcher: NodeJS.Timeout | undefined
  private lastDataVersion: number | undefined
  private disposed = false

  constructor(options: WorkspaceChangeHubOptions = {}) {
    this.database = options.database
    this.pollIntervalMs = Math.max(1, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS)
  }

  /** True while the cross-process `data_version` timer is armed; exposed for lifecycle tests. */
  get isWatching(): boolean {
    return this.watcher !== undefined
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  runWithOrigin<T>(origin: WorkspaceChangeOrigin, fn: () => T): T {
    return this.originStorage.run(origin, fn)
  }

  currentOrigin(fallback: WorkspaceChangeOrigin = 'ui'): WorkspaceChangeOrigin {
    return this.originStorage.getStore() ?? fallback
  }

  /** True when the caller is inside a transport frame; `request.provenance` is then audit-only. */
  hasExplicitOrigin(): boolean {
    return this.originStorage.getStore() !== undefined
  }

  emit(input: WorkspaceChangeInput): WorkspaceChangeEvent {
    this.sequence += 1
    const event: WorkspaceChangeEvent = {
      seq: this.sequence,
      timestamp: new Date().toISOString(),
      scope: input.scope,
      origin: input.origin ?? this.currentOrigin('ui'),
      ...(input.baseId === undefined ? {} : { baseId: input.baseId }),
      ...(input.tableId === undefined ? {} : { tableId: input.tableId })
    }
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(event)
      } catch {
        // A failing subscriber must not break the mutation or the remaining subscribers.
      }
    }
    return event
  }

  subscribe(listener: WorkspaceChangeListener): () => void {
    this.listeners.add(listener)
    this.syncWatcher()
    let active = true
    return () => {
      if (!active) {
        return
      }
      active = false
      if (this.listeners.delete(listener)) {
        this.syncWatcher()
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.listeners.clear()
    this.stopWatcher()
  }

  private syncWatcher(): void {
    const shouldWatch =
      !this.disposed &&
      this.listeners.size > 0 &&
      this.database !== undefined &&
      this.database.databasePath !== ':memory:'
    if (!shouldWatch) {
      this.stopWatcher()
      return
    }
    if (this.watcher) {
      return
    }
    const initialVersion = this.readDataVersion()
    if (initialVersion === undefined) {
      return
    }
    this.lastDataVersion = initialVersion
    const timer = setInterval(() => this.pollDataVersion(), this.pollIntervalMs)
    timer.unref()
    this.watcher = timer
  }

  private stopWatcher(): void {
    if (this.watcher) {
      clearInterval(this.watcher)
      this.watcher = undefined
    }
    this.lastDataVersion = undefined
  }

  /** `data_version` only moves for commits from another connection, never our own writes. */
  private readDataVersion(): number | undefined {
    const database = this.database
    if (!database?.isOpen) {
      return undefined
    }
    try {
      const value = database.pragmaValue('data_version')
      return value === undefined ? undefined : Number(value)
    } catch {
      // A database closed between the isOpen probe and the pragma read must not crash the timer.
      return undefined
    }
  }

  private pollDataVersion(): void {
    const nextVersion = this.readDataVersion()
    if (nextVersion === undefined) {
      // A backup restore briefly reopens the connection; keep the timer so detection resumes.
      return
    }
    const previousVersion = this.lastDataVersion
    this.lastDataVersion = nextVersion
    if (previousVersion === undefined || previousVersion === nextVersion) {
      return
    }
    this.emit({ scope: 'external', origin: 'external_sqlite' })
  }
}
