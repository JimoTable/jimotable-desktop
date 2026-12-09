import { contextBridge, ipcRenderer } from 'electron'
import type {
  BackendIpcEnvelope,
  JimoBackendApi
} from '@shared/rpc/backend-rpc-contract'
import type { WorkspaceChangeEvent } from '@shared/rpc/workspace-change-event'

function invokeRpc<K extends keyof JimoBackendApi>(
  method: K,
  ...args: Parameters<JimoBackendApi[K]>
): Promise<BackendIpcEnvelope> {
  return ipcRenderer.invoke(`jimo:${method}`, ...args) as Promise<BackendIpcEnvelope>
}

function onWindowMaximizedChange(listener: (maximized: boolean) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, maximized: boolean): void => {
    listener(maximized)
  }
  ipcRenderer.on('jimo:window:maximized-changed', handler)
  return () => {
    ipcRenderer.removeListener('jimo:window:maximized-changed', handler)
  }
}

function onWorkspaceChanged(listener: (event: WorkspaceChangeEvent) => void): () => void {
  const handler = (
    _event: Electron.IpcRendererEvent,
    workspaceEvent: WorkspaceChangeEvent
  ): void => {
    listener(workspaceEvent)
  }
  ipcRenderer.on('jimo:workspace:changed', handler)
  return () => {
    ipcRenderer.removeListener('jimo:workspace:changed', handler)
  }
}

const jimoDesktopBridge = {
  isElectron: true as const,
  invoke: invokeRpc,
  chooseBackupExportPath: (): Promise<string | null> =>
    ipcRenderer.invoke('jimo:desktop:choose-backup-export'),
  chooseBackupImportPath: (): Promise<string | null> =>
    ipcRenderer.invoke('jimo:desktop:choose-backup-import'),
  openDataDirectory: (): Promise<string> =>
    ipcRenderer.invoke('jimo:desktop:open-data-directory'),
  windowMinimize: (): Promise<void> => ipcRenderer.invoke('jimo:window:minimize'),
  windowToggleMaximize: (): Promise<boolean> =>
    ipcRenderer.invoke('jimo:window:toggle-maximize'),
  windowClose: (): Promise<void> => ipcRenderer.invoke('jimo:window:close'),
  windowIsMaximized: (): Promise<boolean> => ipcRenderer.invoke('jimo:window:is-maximized'),
  openDevTools: (): Promise<void> => ipcRenderer.invoke('jimo:window:open-devtools'),
  reloadWindow: (): Promise<void> => ipcRenderer.invoke('jimo:window:reload'),
  windowQuit: (): Promise<void> => ipcRenderer.invoke('jimo:window:quit'),
  openExternal: (url: string): Promise<boolean> =>
    ipcRenderer.invoke('jimo:window:open-external', url),
  onWindowMaximizedChange,
  onWorkspaceChanged
}
contextBridge.exposeInMainWorld('jimoDesktop', jimoDesktopBridge)
