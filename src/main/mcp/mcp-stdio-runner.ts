import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { JimoBackendApi } from '@shared/rpc/backend-rpc-contract'
import { createJimoMcpServer } from './jimo-mcp-server'

/** Connects a JimoTable MCP server to stdin/stdout. stdout is reserved for JSON-RPC frames. */
export async function runJimoMcpStdio(api: JimoBackendApi): Promise<void> {
  const server = createJimoMcpServer(api, { allowLocalFilePaths: true })
  const transport = new StdioServerTransport()
  await server.connect(transport)
}
