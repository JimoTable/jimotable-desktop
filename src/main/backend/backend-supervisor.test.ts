import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import type { WorkspaceChangeEvent } from '@shared/rpc/workspace-change-event'

const utilityProcessMock = vi.hoisted(() => ({ fork: vi.fn() }))

vi.mock('electron', () => ({ utilityProcess: utilityProcessMock }))

import { BackendSupervisor, type BackendSupervisorOptions } from './backend-supervisor'

const ENTRY_PATH = join(process.cwd(), 'out', 'backend', 'backend-entry.cjs')
const USER_DATA_DIR = join(process.cwd(), 'tmp', 'dev-user-data')

function createStatus(pid: number): RuntimeStatusSnapshot {
  return {
    version: '0.1.0',
    pid,
    userDataDir: USER_DATA_DIR,
    sqlitePath: join(USER_DATA_DIR, 'workspace.sqlite'),
    attachmentsDir: join(USER_DATA_DIR, 'attachments'),
    httpListening: true,
    bindHost: '127.0.0.1',
    httpPort: 18_420,
    loopbackApiUrl: 'http://127.0.0.1:18420',
    lanIpv4Addresses: [],
    lanApiUrls: [],
    openApiUrl: 'http://127.0.0.1:18420/api/v1/openapi.json',
    mcpHttpUrl: 'http://127.0.0.1:18420/mcp',
    mcpStdioCommand: { command: 'node', args: ['mcp-stdio.cjs'] },
    accessConfig: {
      userDataDir: USER_DATA_DIR,
      httpPort: 18_420,
      lanEnabled: false,
      lanAccessKeyEnabled: true,
      lanAccessKey: 'test-key',
      mcpHttpEnabled: true,
      trayKeepAlive: false
    },
    mcpEnvironment: { ephemeralStdioPath: false, recommendedTransport: 'http' },
    mcpClients: []
  }
}

type ControlMessage = Record<string, unknown>

class FakeUtilityProcess extends EventEmitter {
  readonly postedMessages: ControlMessage[] = []
  readonly kill = vi.fn()
  private readonly status: RuntimeStatusSnapshot

  constructor(pid: number) {
    super()
    this.status = createStatus(pid)
  }

  postMessage(message: ControlMessage): void {
    this.postedMessages.push(message)
    switch (message.type) {
      case 'bootstrap':
        queueMicrotask(() => {
          this.emit('message', {
            type: 'ready',
            userDataDir: message.userDataDir,
            status: this.status
          })
        })
        return
      case 'shutdown':
        queueMicrotask(() => {
          this.emit('message', { type: 'stopped' })
          this.emit('exit', 0)
        })
        return
      case 'rpc':
        // 'never-answered' stays pending so restart() has to reject in-flight work.
        if (message.method !== 'never-answered') {
          queueMicrotask(() => {
            this.emit('message', {
              type: 'rpc-result',
              id: message.id,
              result: { method: message.method, pid: this.status.pid }
            })
          })
        }
        return
    }
  }
}

function installFakeFork(): FakeUtilityProcess[] {
  const children: FakeUtilityProcess[] = []
  utilityProcessMock.fork.mockImplementation(() => {
    const child = new FakeUtilityProcess(1_000 + children.length)
    children.push(child)
    return child
  })
  return children
}

function createSupervisor(
  overrides: Partial<BackendSupervisorOptions> = {}
): BackendSupervisor {
  return new BackendSupervisor({
    entryPath: ENTRY_PATH,
    userDataDir: USER_DATA_DIR,
    startupTimeoutMs: 1_000,
    requestTimeoutMs: 5_000,
    ...overrides
  })
}

describe('BackendSupervisor', () => {
  beforeEach(() => {
    utilityProcessMock.fork.mockReset()
  })

  it('restarts the utilityProcess against the rebuilt entry and rejects in-flight work', async () => {
    const children = installFakeFork()
    const supervisor = createSupervisor()
    await supervisor.start()

    expect(children).toHaveLength(1)
    expect(children[0]!.postedMessages[0]).toMatchObject({
      type: 'bootstrap',
      userDataDir: USER_DATA_DIR
    })
    expect((await supervisor.getRuntimeStatus()).pid).toBe(1_000)

    const inFlight = supervisor.request('never-answered')
    const restart = supervisor.restart()
    // The pending RPC must reject rather than hang across the process swap.
    await expect(inFlight).rejects.toThrowError(/shutting down|exited/i)
    await restart

    expect(children).toHaveLength(2)
    expect(children[0]!.postedMessages.some((message) => message.type === 'shutdown')).toBe(true)
    expect(children[1]!.postedMessages[0]).toMatchObject({ type: 'bootstrap' })
    expect(utilityProcessMock.fork).toHaveBeenNthCalledWith(
      2,
      ENTRY_PATH,
      [],
      expect.anything()
    )
    expect((await supervisor.getRuntimeStatus()).pid).toBe(1_001)
    await supervisor.stop()
  })

  it('coalesces concurrent rebuild restarts into a single reload cycle', async () => {
    const children = installFakeFork()
    const supervisor = createSupervisor()
    await supervisor.start()

    const first = supervisor.restart()
    const second = supervisor.restart()
    await Promise.all([first, second])

    expect(children).toHaveLength(2)
    expect(children[0]!.postedMessages.some((message) => message.type === 'shutdown')).toBe(true)
    expect((await supervisor.getRuntimeStatus()).pid).toBe(1_001)
    await supervisor.stop()
  })

  it('restarts from a stopped supervisor without leaking the previous process', async () => {
    const children = installFakeFork()
    const supervisor = createSupervisor()
    await supervisor.start()
    await supervisor.stop()

    await supervisor.restart()
    expect(children).toHaveLength(2)
    expect((await supervisor.getRuntimeStatus()).pid).toBe(1_001)
    await supervisor.stop()
  })

  it('forwards workspace-changed child messages to the host callback', async () => {
    const children = installFakeFork()
    const received: WorkspaceChangeEvent[] = []
    const supervisor = createSupervisor({
      onWorkspaceChanged: (event) => received.push(event)
    })
    await supervisor.start()

    const event: WorkspaceChangeEvent = {
      seq: 7,
      timestamp: '2026-01-01T00:00:00.000Z',
      scope: 'catalog',
      origin: 'mcp',
      baseId: 'base_1'
    }
    children[0]!.emit('message', { type: 'workspace-changed', event })
    expect(received).toEqual([event])
    await supervisor.stop()
  })

  it('cancels a queued restart when the application shuts down', async () => {
    const children = installFakeFork()
    const supervisor = createSupervisor()
    await supervisor.start()

    const restart = supervisor.restart()
    const stopping = supervisor.stop()
    await Promise.all([restart, stopping])

    // The stop wins: at most one replacement may have been spawned, never a live survivor.
    expect(children.length).toBeLessThanOrEqual(2)
    await expect(supervisor.getRuntimeStatus()).rejects.toThrowError(/not ready/i)
  })
})
