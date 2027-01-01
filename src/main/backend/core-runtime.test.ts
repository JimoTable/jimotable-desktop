import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkspaceChangeEvent } from '@shared/rpc/workspace-change-event'
import {
  BackendCore,
  detectEphemeralMcpStdioPath,
  resolveMcpStdioCommandForContext
} from './core-runtime'
import { DEFAULT_HTTP_PORT } from './access-config-store'

const temporaryDirectories: string[] = []
const cores: BackendCore[] = []
const occupiedServers: Server[] = []

function createTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-cli-layout-'))
  temporaryDirectories.push(directory)
  return directory
}

function createBuiltLayout(root: string): {
  mainIndex: string
  backendEntry: string
  cliIndex: string
} {
  mkdirSync(join(root, 'out', 'main'), { recursive: true })
  mkdirSync(join(root, 'out', 'backend'), { recursive: true })
  mkdirSync(join(root, 'out', 'cli'), { recursive: true })
  const mainIndex = join(root, 'out', 'main', 'index.cjs')
  const backendEntry = join(root, 'out', 'backend', 'backend-entry.cjs')
  const cliIndex = join(root, 'out', 'cli', 'index.cjs')
  writeFileSync(mainIndex, '// electron main entry\n', 'utf8')
  writeFileSync(backendEntry, '// backend entry\n', 'utf8')
  writeFileSync(cliIndex, '// cli entry\n', 'utf8')
  return { mainIndex, backendEntry, cliIndex }
}

afterEach(async () => {
  for (const core of cores.splice(0)) {
    try {
      await core.stop()
    } catch {
      // Already stopped by the test.
    }
  }
  for (const server of occupiedServers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('HTTP startup port recovery', () => {
  it('uses the new 18420 default port', () => {
    expect(DEFAULT_HTTP_PORT).toBe(18420)
  })

  it('falls back to a nearby free port when the configured port is occupied', async () => {
    const directory = createTempDirectory()
    const userDataDir = join(directory, 'data')
    mkdirSync(userDataDir, { recursive: true })
    writeFileSync(
      join(userDataDir, 'access-config.json'),
      JSON.stringify({ httpPort: 18080 }),
      'utf8'
    )
    const server = createServer()
    const bound = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false))
      server.listen({ host: '127.0.0.1', port: 18080 }, () => resolve(true))
    })
    if (bound) {
      occupiedServers.push(server)
    }
    const core = new BackendCore({
      userDataDir,
      homeDir: join(directory, 'home')
    })
    cores.push(core)
    const status = await core.start()
    expect(status.httpListening).toBe(true)
    expect(status.httpPort).not.toBe(18080)
    expect(status.httpPort).toBeGreaterThan(0)
    await expect(core.createBase({ displayName: 'Fallback Base' })).resolves.toMatchObject({
      displayName: 'Fallback Base'
    })
    await expect(core.listBases()).resolves.toHaveLength(1)
  })
})

describe('workspace change events', () => {
  function createSubscribedCore(directory: string): {
    core: BackendCore
    events: WorkspaceChangeEvent[]
    drain: () => WorkspaceChangeEvent[]
  } {
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      externalWatchIntervalMs: 60_000
    })
    cores.push(core)
    const events: WorkspaceChangeEvent[] = []
    core.subscribeWorkspaceChanges((event) => events.push(event))
    return {
      core,
      events,
      drain: () => events.splice(0, events.length)
    }
  }

  it('emits catalog, records, views and trash events only after successful writes', async () => {
    const directory = createTempDirectory()
    const { core, events, drain } = createSubscribedCore(directory)

    const base = await core.createBase({ displayName: 'Events' })
    expect(drain()).toMatchObject([
      { scope: 'catalog', origin: 'ui', baseId: base.baseId }
    ])

    await core.updateBase({ baseId: base.baseId, displayName: 'Events 2' })
    expect(drain()).toMatchObject([{ scope: 'catalog', baseId: base.baseId }])

    const table = await core.createTable({ baseId: base.baseId, displayName: 'Events Table' })
    expect(drain()).toMatchObject([
      { scope: 'catalog', baseId: base.baseId, tableId: table.tableId }
    ])

    await core.renameTable(base.baseId, table.tableId, 'Renamed Table')
    expect(drain()).toMatchObject([
      { scope: 'catalog', baseId: base.baseId, tableId: table.tableId }
    ])

    const field = await core.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Name',
      fieldType: 'short_text'
    })
    expect(drain()).toMatchObject([
      { scope: 'catalog', baseId: base.baseId, tableId: table.tableId }
    ])
    await core.updateField({
      baseId: base.baseId,
      tableId: table.tableId,
      fieldId: field.fieldId,
      displayName: 'Name 2'
    })
    expect(drain()).toMatchObject([
      { scope: 'catalog', baseId: base.baseId, tableId: table.tableId }
    ])

    const view = await core.saveView({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'All records',
      config: { filter: { kind: 'matchAll' }, sorts: [], hiddenFieldIds: [], columnWidths: {} }
    })
    expect(drain()).toMatchObject([
      { scope: 'views', baseId: base.baseId, tableId: table.tableId }
    ])
    await core.deleteView(base.baseId, table.tableId, view.viewId)
    expect(drain()).toMatchObject([
      { scope: 'views', baseId: base.baseId, tableId: table.tableId }
    ])

    const created = await core.commitChangeSet(base.baseId, table.tableId, {
      operations: [{ kind: 'CREATE', fields: { [field.fieldId]: 'A' } }]
    })
    expect(drain()).toMatchObject([
      { scope: 'records', origin: 'ui', baseId: base.baseId, tableId: table.tableId }
    ])
    const record = created.records[0]
    if (!record) {
      throw new Error('Expected a created record')
    }

    const updated = await core.runWithOrigin('mcp', () =>
      core.commitChangeSet(base.baseId, table.tableId, {
        operations: [
          {
            kind: 'UPDATE',
            recordId: record.id,
            expectedVersion: record.version,
            fields: { [field.fieldId]: 'B' }
          }
        ]
      })
    )
    expect(drain()).toMatchObject([{ scope: 'records', origin: 'mcp' }])
    const updatedVersion = updated.records[0]?.version
    if (updatedVersion === undefined) {
      throw new Error('Expected an updated record version')
    }

    await core.runWithOrigin('lan_api', () =>
      core.commitChangeSet(base.baseId, table.tableId, {
        operations: [
          { kind: 'DELETE', recordId: record.id, expectedVersion: updatedVersion }
        ]
      })
    )
    const deletionEvents = drain()
    expect(deletionEvents.map((event) => event.scope)).toEqual(['records', 'trash'])
    expect(deletionEvents.every((event) => event.origin === 'lan_api')).toBe(true)

    await core.purgeRecord(base.baseId, table.tableId, record.id)
    expect(drain()).toMatchObject([
      { scope: 'trash', baseId: base.baseId, tableId: table.tableId }
    ])

    await core.emptyBaseTrash(base.baseId)
    expect(drain()).toMatchObject([{ scope: 'trash', baseId: base.baseId }])

    await core.softDeleteTable(base.baseId, table.tableId)
    expect(drain().map((event) => event.scope)).toEqual(['catalog', 'trash'])
    await core.restoreTable(base.baseId, table.tableId)
    expect(drain().map((event) => event.scope)).toEqual(['catalog', 'trash'])
    await core.purgeTable(base.baseId, table.tableId)
    expect(drain().map((event) => event.scope)).toEqual(['catalog', 'trash'])

    const eventCountBeforeFailure = events.length
    await expect(core.deleteBase('base_missing')).rejects.toThrow()
    expect(events).toHaveLength(eventCountBeforeFailure)

    await core.deleteBase(base.baseId)
    expect(drain()).toMatchObject([{ scope: 'catalog', baseId: base.baseId }])
  })

  it('derives the live-event origin from the transport frame, not caller provenance', async () => {
    const directory = createTempDirectory()
    const { core, drain } = createSubscribedCore(directory)
    const base = await core.createBase({ displayName: 'Origin Base' })
    const table = await core.createTable({ baseId: base.baseId, displayName: 'Origin Table' })
    const field = await core.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Name',
      fieldType: 'short_text'
    })
    drain()

    await core.runWithOrigin('lan_api', () =>
      core.commitChangeSet(base.baseId, table.tableId, {
        operations: [{ kind: 'CREATE', fields: { [field.fieldId]: 'LAN write' } }],
        provenance: 'ui'
      })
    )

    expect(drain()).toMatchObject([{ scope: 'records', origin: 'lan_api' }])
  })

  it('labels imports and backup restores with their own scopes and origins', async () => {
    const directory = createTempDirectory()
    const { core, drain } = createSubscribedCore(directory)
    const base = await core.createBase({ displayName: 'Import Base' })
    const table = await core.createTable({ baseId: base.baseId, displayName: 'Import Table' })
    const field = await core.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Name',
      fieldType: 'short_text'
    })
    drain()

    const csv = 'Name,Extra\n甲,1\n'
    const imported = await core.executeTabularImport({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'csv',
      fileBytesBase64: Buffer.from(csv, 'utf8').toString('base64'),
      mappings: [
        { sourceHeader: 'Name', targetFieldId: field.fieldId },
        {
          sourceHeader: 'Extra',
          targetFieldId: null,
          createField: { displayName: 'Extra', fieldType: 'short_text' }
        }
      ]
    })
    expect(imported.createdFieldIds).toHaveLength(1)
    const importEvents = drain()
    expect(importEvents.map((event) => event.scope)).toEqual(['records', 'catalog'])
    expect(importEvents.every((event) => event.origin === 'import')).toBe(true)

    const backupPath = join(directory, 'workspace-backup.jimo.sqlite')
    await core.exportWorkspaceBackup(backupPath)
    await core.importWorkspaceBackup(backupPath)
    expect(drain()).toMatchObject([{ scope: 'backup' }])
  })

  it('emits a catalog invalidation after starter template instantiation', async () => {
    const directory = createTempDirectory()
    const { core, drain } = createSubscribedCore(directory)
    const templates = await core.listStarterTemplates()
    expect(templates).toHaveLength(4)
    expect(drain()).toEqual([])

    const result = await core.runWithOrigin('lan_api', () =>
      core.instantiateStarterTemplate({
        templateId: 'personal-hub',
        displayName: '模板创建的 Base',
        includeSampleRecords: false
      })
    )
    expect(result.base.displayName).toBe('模板创建的 Base')
    expect(result.tables).toHaveLength(3)
    expect(result.createdRecordCount).toBe(0)
    expect(drain()).toMatchObject([
      {
        scope: 'catalog',
        origin: 'lan_api',
        baseId: result.base.baseId,
        tableId: result.primaryTableId
      }
    ])
  })
})

describe('MCP runtime environment and transport injection', () => {
  it('recommends HTTP and carries the ephemeral stdio hint into runtime status', async () => {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      ephemeralStdioPath: true
    })
    cores.push(core)
    const status = await core.getRuntimeStatus()
    expect(status.mcpEnvironment).toEqual({
      ephemeralStdioPath: true,
      recommendedTransport: 'http'
    })
  })

  it('recommends stdio when HTTP is disabled and refuses to inject HTTP config', async () => {
    const directory = createTempDirectory()
    const configPath = join(directory, 'home', 'claude.json')
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      configMap: { 'claude-code': configPath },
      mcpHttpEnabled: false
    })
    cores.push(core)
    const status = await core.getRuntimeStatus()
    expect(status.mcpEnvironment.recommendedTransport).toBe('stdio')

    await expect(core.injectMcpClientConfig('claude-code', 'http')).rejects.toMatchObject({
      code: 'INVALID_PAYLOAD',
      message: expect.stringContaining('disabled')
    })
    await expect(core.injectMcpClientConfig('claude-code', 'stdio')).resolves.toMatchObject({
      installed: true,
      installedTransport: 'stdio'
    })
  })

  it('writes the live HTTP URL of the bound listener', async () => {
    const directory = createTempDirectory()
    const configPath = join(directory, 'home', 'claude.json')
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      configMap: { 'claude-code': configPath },
      httpPort: 0
    })
    cores.push(core)
    const status = await core.start()
    const injected = await core.injectMcpClientConfig('claude-code', 'http')
    expect(injected.installedTransport).toBe('http')
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as {
      mcpServers: Record<string, unknown>
    }
    expect(parsed.mcpServers.jimotable).toEqual({
      type: 'http',
      url: `http://127.0.0.1:${status.httpPort}/mcp`
    })
  })

  it('detects AppImage and temporary mount stdio paths', () => {
    expect(
      detectEphemeralMcpStdioPath(
        { command: 'node', args: ['/tmp/.mount_JimoTable/cli/index.cjs'] },
        undefined
      )
    ).toBe(true)
    expect(
      detectEphemeralMcpStdioPath({ command: 'jimotable', args: ['mcp'] }, undefined)
    ).toBe(false)
    expect(
      detectEphemeralMcpStdioPath(
        { command: 'node', args: ['/opt/jimotable/cli/index.cjs'] },
        '/tmp/.mount_JimoTable/JimoTable.AppImage'
      )
    ).toBe(true)
  })
})

describe('MCP stdio command CLI entry resolution', () => {
  it('selects out/cli/index.cjs from the out/backend backend layout', () => {
    const root = createTempDirectory()
    const layout = createBuiltLayout(root)
    const command = resolveMcpStdioCommandForContext({
      userDataDir: join(root, 'data'),
      moduleDir: join(root, 'out', 'backend'),
      argvEntry: layout.backendEntry,
      cwd: join(root, 'unrelated-cwd')
    })
    expect(command.args[0]).toBe(layout.cliIndex)
    expect(command.args[0]).not.toBe(layout.mainIndex)
  })

  it('finds the package out/cli entry from a package-root cwd', () => {
    const root = createTempDirectory()
    const layout = createBuiltLayout(root)
    const command = resolveMcpStdioCommandForContext({
      userDataDir: join(root, 'data'),
      cwd: root
    })
    expect(command.args[0]).toBe(layout.cliIndex)
    expect(command.args[0]).not.toBe(layout.mainIndex)
  })

  it('never accepts out/main/index.cjs even through JIMO_CLI_ENTRY', () => {
    const root = createTempDirectory()
    const layout = createBuiltLayout(root)
    const command = resolveMcpStdioCommandForContext({
      userDataDir: join(root, 'data'),
      moduleDir: join(root, 'out', 'main'),
      envEntry: layout.mainIndex,
      cwd: join(root, 'unrelated-cwd')
    })
    expect(command.args[0]).toBe(layout.cliIndex)

    const mainOnlyRoot = createTempDirectory()
    mkdirSync(join(mainOnlyRoot, 'out', 'main'), { recursive: true })
    const mainOnly = join(mainOnlyRoot, 'out', 'main', 'index.cjs')
    writeFileSync(mainOnly, '// only electron main\n', 'utf8')
    const fallback = resolveMcpStdioCommandForContext({
      userDataDir: join(mainOnlyRoot, 'data'),
      moduleDir: join(mainOnlyRoot, 'out', 'main'),
      envEntry: mainOnly,
      cwd: mainOnlyRoot
    })
    expect(fallback.args[0]).not.toBe(mainOnly)
    expect(fallback.command).toBe('jimotable')
  })

  it('prefers app.asar.unpacked/out/cli/index.cjs for packed and unpacked main layouts', () => {
    const root = createTempDirectory()
    const packedRoot = join(root, 'resources', 'app.asar')
    const unpackedRoot = join(root, 'resources', 'app.asar.unpacked')
    mkdirSync(join(packedRoot, 'out', 'main'), { recursive: true })
    mkdirSync(join(packedRoot, 'out', 'cli'), { recursive: true })
    mkdirSync(join(unpackedRoot, 'out', 'main'), { recursive: true })
    mkdirSync(join(unpackedRoot, 'out', 'cli'), { recursive: true })
    const packedMain = join(packedRoot, 'out', 'main', 'index.cjs')
    const packedCli = join(packedRoot, 'out', 'cli', 'index.cjs')
    const unpackedMain = join(unpackedRoot, 'out', 'main', 'index.cjs')
    const unpackedCli = join(unpackedRoot, 'out', 'cli', 'index.cjs')
    writeFileSync(packedMain, '// packed main\n', 'utf8')
    writeFileSync(packedCli, '// packed cli\n', 'utf8')
    writeFileSync(unpackedMain, '// unpacked main\n', 'utf8')
    writeFileSync(unpackedCli, '// unpacked cli\n', 'utf8')

    const fromPackedMain = resolveMcpStdioCommandForContext({
      userDataDir: join(root, 'data'),
      moduleDir: join(packedRoot, 'out', 'main'),
      argvEntry: packedMain,
      cwd: join(root, 'unrelated-cwd')
    })
    expect(fromPackedMain.args[0]).toBe(unpackedCli)

    const fromUnpackedMain = resolveMcpStdioCommandForContext({
      userDataDir: join(root, 'data'),
      moduleDir: join(unpackedRoot, 'out', 'main'),
      argvEntry: unpackedMain,
      cwd: join(root, 'unrelated-cwd')
    })
    expect(fromUnpackedMain.args[0]).toBe(unpackedCli)

    const fromEnvPackedCli = resolveMcpStdioCommandForContext({
      userDataDir: join(root, 'data'),
      envEntry: packedCli,
      cwd: join(root, 'unrelated-cwd')
    })
    expect(fromEnvPackedCli.args[0]).toBe(unpackedCli)
  })
})

describe('storage stats and cleanup', () => {
  it('reports storage stats and purges orphan attachments with vacuum end-to-end', async () => {
    const directory = createTempDirectory()
    const nowMs = Date.parse('2026-06-01T12:00:00.000Z')
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      orphanAttachmentGraceMs: 10 * 60 * 1000,
      nowProvider: () => nowMs
    })
    cores.push(core)
    const base = await core.createBase({ displayName: 'Storage' })
    const table = await core.createTable({ baseId: base.baseId, displayName: 'Files' })
    const field = await core.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: 'Attachments',
      fieldType: 'attachment'
    })
    const referenced = await core.saveAttachment({
      fileName: 'kept.txt',
      mimeType: 'text/plain',
      bytesBase64: Buffer.from('kept-bytes').toString('base64')
    })
    const orphan = await core.saveAttachment({
      fileName: 'orphan.txt',
      mimeType: 'text/plain',
      bytesBase64: Buffer.from('orphan-bytes-123').toString('base64')
    })
    const pending = await core.saveAttachment({
      fileName: 'pending.txt',
      mimeType: 'text/plain',
      bytesBase64: Buffer.from('pending').toString('base64')
    })
    await core.commitChangeSet(base.baseId, table.tableId, {
      operations: [{ kind: 'CREATE', fields: { [field.fieldId]: [referenced] } }]
    })
    core.engine.database.run(
      'UPDATE jt_attachments SET created_at = ? WHERE attachment_id = ?',
      new Date(nowMs - 20 * 60 * 1000).toISOString(),
      orphan.attachmentId
    )
    core.engine.database.run(
      'UPDATE jt_attachments SET created_at = ? WHERE attachment_id = ?',
      new Date(nowMs - 5 * 60 * 1000).toISOString(),
      pending.attachmentId
    )

    const stats = await core.getStorageStats()
    expect(stats.sqliteBytes).toBeGreaterThan(0)
    expect(stats.attachmentCount).toBe(3)
    expect(stats.attachmentBytes).toBe(
      referenced.sizeBytes + orphan.sizeBytes + pending.sizeBytes
    )
    expect(stats.orphanAttachmentCount).toBe(1)
    expect(stats.orphanAttachmentBytes).toBe(orphan.sizeBytes)
    expect(stats.protectedPendingAttachmentCount).toBe(1)
    expect(stats.orphanGraceMinutes).toBe(10)

    await expect(core.cleanupStorage({})).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(core.cleanupStorage({ vacuum: false })).rejects.toMatchObject({
      code: 'INVALID_PAYLOAD'
    })
    await expect(
      core.cleanupStorage({ purgeOrphanAttachments: 'yes' } as never)
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })

    const result = await core.cleanupStorage({
      purgeOrphanAttachments: true,
      vacuum: true
    })
    expect(result).toMatchObject({
      purgedAttachmentCount: 1,
      reclaimedAttachmentBytes: orphan.sizeBytes,
      vacuumed: true
    })
    expect(result.sqliteBytesBefore).toBeGreaterThan(0)
    expect(result.sqliteBytesAfter).toBeGreaterThan(0)
    expect(result.walBytesBefore).toBeGreaterThanOrEqual(0)
    expect(result.walBytesAfter).toBeGreaterThanOrEqual(0)
    expect(
      core.engine.database.get(
        'SELECT attachment_id FROM jt_attachments WHERE attachment_id = ?',
        orphan.attachmentId
      )
    ).toBeUndefined()
    expect(existsSync(join(core.attachmentsDir, orphan.attachmentId))).toBe(false)
    expect(
      core.engine.database.get(
        'SELECT attachment_id FROM jt_attachments WHERE attachment_id = ?',
        referenced.attachmentId
      )
    ).toBeDefined()
    expect(existsSync(join(core.attachmentsDir, referenced.attachmentId))).toBe(true)
    expect(existsSync(join(core.attachmentsDir, pending.attachmentId))).toBe(true)

    const after = await core.getStorageStats()
    expect(after.attachmentCount).toBe(2)
    expect(after.orphanAttachmentCount).toBe(0)
  })
})


describe('table reorder, duplicate and backlinks runtime events', () => {
  it('broadcasts schema-scope events and serves backlinks through the core', async () => {
    const directory = createTempDirectory()
    const core = new BackendCore({
      userDataDir: join(directory, 'data'),
      homeDir: join(directory, 'home'),
      externalWatchIntervalMs: 60_000
    })
    cores.push(core)
    const events: WorkspaceChangeEvent[] = []
    core.subscribeWorkspaceChanges((event) => events.push(event))
    const base = await core.createBase({ displayName: 'Runtime' })
    const target = await core.createTable({ baseId: base.baseId, displayName: 'Targets' })
    const label = await core.createField({
      baseId: base.baseId,
      tableId: target.tableId,
      displayName: 'Name',
      fieldType: 'short_text'
    })
    const targetRecord = (
      await core.commitChangeSet(base.baseId, target.tableId, {
        operations: [{ kind: 'CREATE', fields: { [label.fieldId]: 'Target one' } }]
      })
    ).records[0]!
    const source = await core.createTable({ baseId: base.baseId, displayName: 'Sources' })
    const title = await core.createField({
      baseId: base.baseId,
      tableId: source.tableId,
      displayName: 'Title',
      fieldType: 'short_text'
    })
    await core.createField({
      baseId: base.baseId,
      tableId: source.tableId,
      displayName: 'Ref',
      fieldType: 'relation',
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: target.tableId,
          labelFieldId: label.fieldId,
          onDelete: 'SET_NULL'
        },
        nullable: true,
        defaultValue: null
      }
    })
    events.splice(0, events.length)

    const reordered = await core.reorderTable(base.baseId, source.tableId, 0)
    expect(reordered[0]?.tableId).toBe(source.tableId)
    expect(events.splice(0, events.length)).toMatchObject([
      { scope: 'catalog', origin: 'ui', baseId: base.baseId }
    ])

    const copy = await core.duplicateTable({
      baseId: base.baseId,
      sourceTableId: source.tableId,
      displayName: 'Sources copy',
      includeRecords: false
    })
    expect(events.splice(0, events.length)).toMatchObject([
      { scope: 'catalog', origin: 'ui', baseId: base.baseId, tableId: copy.tableId }
    ])
    expect((await core.getBaseSchema(base.baseId)).tables.map((table) => table.tableId)).toContain(
      copy.tableId
    )

    const schema = await core.getBaseSchema(base.baseId)
    const sourceFields = schema.fieldsByTableId[source.tableId] ?? []
    const relation = sourceFields.find((field) => field.fieldType === 'relation')!
    await core.commitChangeSet(base.baseId, source.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: { [title.fieldId]: 'Source one', [relation.fieldId]: targetRecord.id }
        }
      ]
    })
    const backlinks = await core.listRecordBacklinks(base.baseId, target.tableId, targetRecord.id)
    expect(backlinks).toMatchObject([
      {
        sourceTableId: source.tableId,
        sourceFieldId: relation.fieldId,
        totalCount: 1,
        records: [{ label: 'Source one' }]
      }
    ])
  })
})
