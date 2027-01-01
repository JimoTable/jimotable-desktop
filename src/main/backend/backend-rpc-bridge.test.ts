import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JimoError } from '@shared/errors/jimo-error'
import { BackendCore } from './core-runtime'
import {
  JIMO_BACKEND_RPC_METHODS,
  deserializeBackendError,
  dispatchBackendRpc,
  serializeBackendError
} from './backend-rpc-bridge'

const temporaryDirectories: string[] = []
const cores: BackendCore[] = []

function createCore(): BackendCore {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-backend-bridge-'))
  temporaryDirectories.push(directory)
  const core = new BackendCore({
    userDataDir: join(directory, 'data'),
    homeDir: join(directory, 'home')
  })
  cores.push(core)
  return core
}

afterEach(async () => {
  for (const core of cores.splice(0)) {
    try {
      await core.stop()
    } catch {
      // The bridge test may already have closed the engine.
    }
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('backend RPC bridge', () => {
  it('exposes the complete unique backend method list', () => {
    expect(new Set(JIMO_BACKEND_RPC_METHODS).size).toBe(JIMO_BACKEND_RPC_METHODS.length)
    expect(JIMO_BACKEND_RPC_METHODS).toContain('getRuntimeStatus')
    expect(JIMO_BACKEND_RPC_METHODS).toContain('readAttachmentBytes')
    expect(JIMO_BACKEND_RPC_METHODS).toContain('diagnoseMcpSetup')
    expect(JIMO_BACKEND_RPC_METHODS).toContain('listRecordBacklinks')
    expect(JIMO_BACKEND_RPC_METHODS).toContain('reorderTable')
    expect(JIMO_BACKEND_RPC_METHODS).toContain('duplicateTable')
    expect(JIMO_BACKEND_RPC_METHODS).toContain('getStorageStats')
    expect(JIMO_BACKEND_RPC_METHODS).toContain('cleanupStorage')
    expect(JIMO_BACKEND_RPC_METHODS).toContain('searchBaseRecords')
    expect(JIMO_BACKEND_RPC_METHODS).toContain('listStarterTemplates')
    expect(JIMO_BACKEND_RPC_METHODS).toContain('instantiateStarterTemplate')
    expect(JIMO_BACKEND_RPC_METHODS.length).toBe(43)
  })

  it('dispatches methods against BackendCore', async () => {
    const core = createCore()
    await expect(dispatchBackendRpc(core, 'listBases', [])).resolves.toEqual([])
    const base = (await dispatchBackendRpc(core, 'createBase', [
      { displayName: 'RPC Base' }
    ])) as { baseId: string; displayName: string }
    expect(base.displayName).toBe('RPC Base')
    const schema = (await dispatchBackendRpc(core, 'getBaseSchema', [base.baseId])) as {
      base: { baseId: string }
    }
    expect(schema.base.baseId).toBe(base.baseId)
    const stats = (await dispatchBackendRpc(core, 'getStorageStats', [])) as {
      attachmentCount: number
      orphanGraceMinutes: number
    }
    expect(stats.attachmentCount).toBe(0)
    expect(stats.orphanGraceMinutes).toBe(10)
    const cleanup = (await dispatchBackendRpc(core, 'cleanupStorage', [
      { vacuum: true }
    ])) as { vacuumed: boolean }
    expect(cleanup.vacuumed).toBe(true)
  })

  it('lists and instantiates starter templates through the RPC bridge', async () => {
    const core = createCore()
    const templates = (await dispatchBackendRpc(core, 'listStarterTemplates', [])) as Array<{
      id: string
    }>
    expect(templates.map((template) => template.id)).toEqual([
      'crm-pipeline',
      'project-delivery',
      'content-studio',
      'personal-hub'
    ])
    const result = (await dispatchBackendRpc(core, 'instantiateStarterTemplate', [
      { templateId: 'project-delivery', displayName: 'RPC 模板', includeSampleRecords: false }
    ])) as {
      base: { baseId: string; displayName: string }
      tables: unknown[]
      primaryTableId: string
      createdRecordCount: number
    }
    expect(result.base.displayName).toBe('RPC 模板')
    expect(result.tables).toHaveLength(4)
    expect(result.createdRecordCount).toBe(0)
    expect(result.primaryTableId.length).toBeGreaterThan(0)
  })

  it('serializes JimoError with code and details across the bridge', async () => {
    const core = createCore()
    let caught: unknown
    try {
      await dispatchBackendRpc(core, 'getBaseSchema', ['missing_base'])
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(JimoError)
    expect(caught).toMatchObject({ code: 'NOT_FOUND' })

    const payload = serializeBackendError(caught)
    expect(payload.code).toBe('NOT_FOUND')
    const restored = deserializeBackendError(payload)
    expect(restored).toBeInstanceOf(JimoError)
    expect(restored.code).toBe(payload.code)
    expect(restored.message).toBe(payload.message)
  })

  it('rejects unknown or non-function methods as INVALID_PAYLOAD', async () => {
    const core = createCore()
    await expect(dispatchBackendRpc(core, 'not_a_method', [])).rejects.toMatchObject({
      code: 'INVALID_PAYLOAD'
    })
  })
})
