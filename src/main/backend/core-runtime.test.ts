import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BackendCore, resolveMcpStdioCommandForContext } from './core-runtime'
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
})
