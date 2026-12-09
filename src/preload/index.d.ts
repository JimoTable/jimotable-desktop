import type { BackendIpcEnvelope, JimoBackendApi } from '@shared/rpc/backend-rpc-contract'
import type { WorkspaceChangeEvent } from '@shared/rpc/workspace-change-event'

export interface JimoDesktopWindowBridge {
  readonly isElectron: true
  invoke<K extends keyof JimoBackendApi>(
    method: K,
    ...args: Parameters<JimoBackendApi[K]>
  ): Promise<BackendIpcEnvelope>
  chooseBackupExportPath(): Promise<string | null>
  chooseBackupImportPath(): Promise<string | null>
  openDataDirectory(): Promise<string>
  windowMinimize(): Promise<void>
  windowToggleMaximize(): Promise<boolean>
  windowClose(): Promise<void>
  windowIsMaximized(): Promise<boolean>
  openDevTools(): Promise<void>
  reloadWindow(): Promise<void>
  windowQuit(): Promise<void>
  openExternal(url: string): Promise<boolean>
  onWindowMaximizedChange(listener: (maximized: boolean) => void): () => void
  onWorkspaceChanged(listener: (event: WorkspaceChangeEvent) => void): () => void
}

declare global {
  interface Window {
    jimoDesktop?: JimoDesktopWindowBridge
  }
}
