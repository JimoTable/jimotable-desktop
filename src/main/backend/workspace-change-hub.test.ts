import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkspaceChangeEvent } from '@shared/rpc/workspace-change-event'
import { SyncDatabase } from '../sqlite/sync-database'
import { WorkspaceChangeHub } from './workspace-change-hub'

const temporaryDirectories: string[] = []
const databases: SyncDatabase[] = []
const hubs: WorkspaceChangeHub[] = []

function createTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-workspace-change-hub-'))
  temporaryDirectories.push(directory)
  return directory
}

function trackDatabase(database: SyncDatabase): SyncDatabase {
  databases.push(database)
  return database
}

function createHub(options: ConstructorParameters<typeof WorkspaceChangeHub>[0]): WorkspaceChangeHub {
  const hub = new WorkspaceChangeHub(options)
  hubs.push(hub)
  return hub
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for the workspace change hub')
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

afterEach(() => {
  for (const hub of hubs.splice(0)) {
    hub.dispose()
  }
  for (const database of databases.splice(0)) {
    try {
      database.close()
    } catch {
      // Already closed by the test.
    }
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('WorkspaceChangeHub origins', () => {
  it('propagates the active origin through sync and async frames', async () => {
    const hub = createHub({})

    expect(hub.currentOrigin()).toBe('ui')
    expect(hub.currentOrigin('import')).toBe('import')

    const syncOrigin = hub.runWithOrigin('mcp', () => hub.currentOrigin())
    expect(syncOrigin).toBe('mcp')
    expect(hub.currentOrigin()).toBe('ui')

    const asyncOrigin = await hub.runWithOrigin('lan_api', async () => {
      await Promise.resolve()
      return hub.currentOrigin()
    })
    expect(asyncOrigin).toBe('lan_api')
    expect(hub.currentOrigin()).toBe('ui')
  })
})

describe('WorkspaceChangeHub emission', () => {
  it('emits monotonic, timestamped events with optional target ids', () => {
    const hub = createHub({})
    const received: WorkspaceChangeEvent[] = []
    hub.subscribe((event) => received.push(event))

    const first = hub.runWithOrigin('mcp', () =>
      hub.emit({ scope: 'records', baseId: 'base_1', tableId: 'tbl_1' })
    )
    expect(first).toMatchObject({
      seq: 1,
      scope: 'records',
      origin: 'mcp',
      baseId: 'base_1',
      tableId: 'tbl_1'
    })
    expect(new Date(first.timestamp).toISOString()).toBe(first.timestamp)

    const second = hub.emit({ scope: 'catalog' })
    expect(second.seq).toBe(2)
    expect(second.origin).toBe('ui')
    expect(second).not.toHaveProperty('baseId')
    expect(second).not.toHaveProperty('tableId')
    expect(received.map((event) => event.seq)).toEqual([1, 2])
  })

  it('lets an explicit origin override the ambient frame', () => {
    const hub = createHub({})
    const event = hub.runWithOrigin('mcp', () =>
      hub.emit({ scope: 'views', origin: 'import' })
    )
    expect(event.origin).toBe('import')
  })

  it('contains listener failures and stops delivery after unsubscribe', () => {
    const hub = createHub({})
    const received: WorkspaceChangeEvent[] = []
    const unsubscribe = hub.subscribe((event) => received.push(event))
    hub.subscribe(() => {
      throw new Error('subscriber exploded')
    })

    expect(() => hub.emit({ scope: 'catalog' })).not.toThrow()
    expect(received).toHaveLength(1)

    unsubscribe()
    hub.emit({ scope: 'trash' })
    expect(received).toHaveLength(1)
    expect(hub.listenerCount).toBe(1)
  })
})

describe('WorkspaceChangeHub SQLite watcher', () => {
  it('detects an independent two-connection write through PRAGMA data_version', async () => {
    const directory = createTempDirectory()
    const databasePath = join(directory, 'workspace.sqlite')
    const primary = trackDatabase(new SyncDatabase(databasePath))
    const external = trackDatabase(new SyncDatabase(databasePath))
    primary.exec('CREATE TABLE probe (id INTEGER PRIMARY KEY, value TEXT)')

    const hub = createHub({ database: primary, pollIntervalMs: 20 })
    const events: WorkspaceChangeEvent[] = []
    hub.subscribe((event) => events.push(event))
    expect(hub.isWatching).toBe(true)

    external.run('INSERT INTO probe (value) VALUES (?)', 'external write')
    await waitFor(() => events.length > 0)

    expect(events[0]).toMatchObject({ scope: 'external', origin: 'external_sqlite' })
    expect(hub.isWatching).toBe(true)
  })

  it('arms the timer only for file databases with an active listener', () => {
    const directory = createTempDirectory()
    const fileDatabase = trackDatabase(new SyncDatabase(join(directory, 'file.sqlite')))
    const fileHub = createHub({ database: fileDatabase, pollIntervalMs: 20 })

    expect(fileHub.isWatching).toBe(false)
    const unsubscribe = fileHub.subscribe(() => {})
    expect(fileHub.isWatching).toBe(true)
    unsubscribe()
    expect(fileHub.isWatching).toBe(false)

    const memoryDatabase = trackDatabase(new SyncDatabase(':memory:'))
    const memoryHub = createHub({ database: memoryDatabase, pollIntervalMs: 20 })
    memoryHub.subscribe(() => {})
    expect(memoryHub.isWatching).toBe(false)

    const dblessHub = createHub({ pollIntervalMs: 20 })
    dblessHub.subscribe(() => {})
    expect(dblessHub.isWatching).toBe(false)
  })

  it('stops the timer on dispose and clears listeners', () => {
    const directory = createTempDirectory()
    const database = trackDatabase(new SyncDatabase(join(directory, 'dispose.sqlite')))
    const hub = createHub({ database, pollIntervalMs: 20 })
    hub.subscribe(() => {})

    expect(hub.isWatching).toBe(true)
    hub.dispose()
    expect(hub.isWatching).toBe(false)
    expect(hub.listenerCount).toBe(0)
  })
})
