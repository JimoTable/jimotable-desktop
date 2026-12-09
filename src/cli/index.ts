import process from 'node:process'
import { BackendCore } from '../main/backend/core-runtime'
import { runJimoMcpStdio } from '../main/mcp/mcp-stdio-runner'
import { JIMO_APP_VERSION } from '../main/runtime-version'
import { parseCliOptions, type ParsedCliOptions } from './cli-options'

const VERSION = JIMO_APP_VERSION
const DEFAULT_PORT = 18420

function printHelp(): void {
  process.stdout.write(
    [
      'JimoTable Local Client CLI',
      '',
      'Usage: jimotable <command> [options]',
      '',
      'Commands:',
      '  serve [--lan] [--port <port>] [--data-dir <dir>]',
      '                                Start the local/LAN HTTP & MCP daemon',
      '  mcp [--data-dir <dir>]        Run the MCP Server over stdio',
      '  status [--port <port>] [--json]',
      '                                Probe the local daemon status',
      '  version                       Print CLI version',
      '',
      'Options:',
      '  --lan                         Bind the daemon to 0.0.0.0 with LAN access key',
      '  --port <port>                 HTTP port (default 18420)',
      '  --data-dir <dir>              Override the local userData directory',
      '  --json                        Machine-readable status output',
      '  --help                        Show this help'
    ].join('\n') + '\n'
  )
}

async function runServe(options: ParsedCliOptions): Promise<void> {
  if (options.port !== undefined && (options.port < 0 || options.port > 65535)) {
    throw new Error('--port must be between 0 and 65535')
  }
  const core = new BackendCore({
    userDataDir: options.dataDir,
    httpPort: options.port,
    lanEnabled: options.lan
  })
  const status = await core.start()
  process.stdout.write(`jimotable listening at ${status.loopbackApiUrl}\n`)
  if (status.bindHost === '0.0.0.0') {
    for (const url of status.lanApiUrls) {
      process.stdout.write(`jimotable LAN endpoint: ${url}\n`)
    }
    process.stdout.write(
      'jimotable LAN requests require Authorization: Bearer <lanAccessKey> or X-Jimo-Access-Key\n'
    )
  }
  process.stdout.write(`jimotable OpenAPI: ${status.openApiUrl}\n`)
  const shutdown = (): void => {
    void core
      .stop()
      .catch(() => {})
      .finally(() => process.exit(0))
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

async function runStatus(options: ParsedCliOptions): Promise<void> {
  const port = options.port ?? DEFAULT_PORT
  const url = `http://127.0.0.1:${port}/api/v1/runtime/status`
  let response: Response
  try {
    response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(3000)
    })
  } catch (error) {
    const payload = {
      ok: false,
      url,
      error: error instanceof Error ? error.message : String(error)
    }
    if (options.json) {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
    } else {
      process.stderr.write(`jimotable: daemon is not reachable at ${url}\n`)
    }
    process.exitCode = 1
    return
  }
  if (!response.ok) {
    const payload = { ok: false, url, status: response.status }
    if (options.json) {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
    } else {
      process.stderr.write(`jimotable: daemon returned HTTP ${response.status}\n`)
    }
    process.exitCode = 1
    return
  }
  const status = (await response.json()) as Record<string, unknown>
  if (options.json) {
    process.stdout.write(`${JSON.stringify(status, null, 2)}\n`)
    return
  }
  process.stdout.write(`jimotable: running (pid ${String(status.pid ?? '?')})\n`)
  process.stdout.write(`loopback: ${String(status.loopbackApiUrl ?? url.replace('/api/v1/runtime/status', ''))}\n`)
  process.stdout.write(`bind: ${String(status.bindHost ?? '127.0.0.1')}:${String(status.httpPort ?? port)}\n`)
  process.stdout.write(`openapi: ${String(status.openApiUrl ?? '')}\n`)
  process.stdout.write(`mcp: ${String(status.mcpHttpUrl ?? '')}\n`)
}

async function runMcp(options: ParsedCliOptions): Promise<void> {
  const core = new BackendCore({ userDataDir: options.dataDir })
  await runJimoMcpStdio(core)
  // stdout belongs to MCP JSON-RPC; keep the process alive until the client closes stdin.
  await new Promise<void>((resolve) => {
    process.stdin.once('end', resolve)
    process.stdin.once('close', resolve)
  })
  await core.stop()
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const command = argv[0]
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    printHelp()
    return
  }
  if (command === 'version' || command === '--version' || command === '-v') {
    process.stdout.write(`${VERSION}\n`)
    return
  }
  if (command === 'serve') {
    const options = parseCliOptions(argv.slice(1))
    if (options.help) {
      printHelp()
      return
    }
    await runServe(options)
    return
  }
  if (command === 'mcp') {
    const options = parseCliOptions(argv.slice(1))
    if (options.help) {
      printHelp()
      return
    }
    await runMcp(options)
    return
  }
  if (command === 'status') {
    const options = parseCliOptions(argv.slice(1))
    if (options.help) {
      printHelp()
      return
    }
    await runStatus(options)
    return
  }
  printHelp()
  process.exitCode = 1
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `jimotable: ${error instanceof Error ? error.message : String(error)}\n`
  )
  process.exitCode = 1
})
