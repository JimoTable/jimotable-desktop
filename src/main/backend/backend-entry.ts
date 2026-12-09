import { BackendCore } from './core-runtime'
import {
  dispatchBackendRpc,
  serializeBackendError,
  type BackendBootstrapMessage,
  type BackendChildMessage,
  type BackendControlMessage,
  type BackendRpcRequestMessage
} from './backend-rpc-bridge'

let core: BackendCore | undefined
let unsubscribeWorkspaceChanges: (() => void) | undefined
let stopping = false

function postMessage(message: BackendChildMessage): void {
  process.parentPort?.postMessage(message)
}

async function handleBootstrap(message: BackendBootstrapMessage): Promise<void> {
  if (core) {
    unsubscribeWorkspaceChanges?.()
    unsubscribeWorkspaceChanges = undefined
    await core.stop()
    core = undefined
  }
  const next = new BackendCore({
    userDataDir: message.userDataDir,
    httpPort: message.httpPort,
    lanEnabled: message.lanEnabled,
    mcpHttpEnabled: message.mcpHttpEnabled,
    webRoot: message.webRoot
  })
  await next.start()
  core = next
  unsubscribeWorkspaceChanges = next.subscribeWorkspaceChanges((event) => {
    postMessage({ type: 'workspace-changed', event })
  })
  postMessage({
    type: 'ready',
    userDataDir: next.userDataDir,
    status: await next.getRuntimeStatus()
  })
}

async function handleRpc(message: BackendRpcRequestMessage): Promise<void> {
  const activeCore = core
  if (!activeCore) {
    postMessage({
      type: 'rpc-error',
      id: message.id,
      error: {
        code: 'STORAGE_ERROR',
        message: 'Backend is not ready'
      }
    })
    return
  }
  try {
    const result = await activeCore.runWithOrigin('ui', () =>
      dispatchBackendRpc(activeCore, message.method, message.args)
    )
    postMessage({ type: 'rpc-result', id: message.id, result })
  } catch (error) {
    postMessage({
      type: 'rpc-error',
      id: message.id,
      error: serializeBackendError(error)
    })
  }
}

async function handleShutdown(): Promise<void> {
  if (stopping) {
    return
  }
  stopping = true
  unsubscribeWorkspaceChanges?.()
  unsubscribeWorkspaceChanges = undefined
  const previous = core
  core = undefined
  try {
    await previous?.stop()
  } finally {
    postMessage({ type: 'stopped' })
    setImmediate(() => process.exit(0))
  }
}

function handleControlMessage(data: unknown): void {
  const message = data as BackendControlMessage | undefined
  if (!message || typeof message !== 'object') {
    return
  }
  if (message.type === 'bootstrap') {
    void handleBootstrap(message).catch((error: unknown) => {
      postMessage({
        type: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    })
    return
  }
  if (message.type === 'rpc') {
    void handleRpc(message)
    return
  }
  if (message.type === 'shutdown') {
    void handleShutdown().catch((error: unknown) => {
      postMessage({
        type: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
      setImmediate(() => process.exit(1))
    })
  }
}

if (process.parentPort) {
  process.parentPort.on('message', (event) => {
    handleControlMessage(event.data)
  })
} else {
  process.stderr.write('jimotable backend must be launched through utilityProcess\n')
  process.exit(1)
}
