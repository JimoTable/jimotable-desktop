import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  screen,
  shell,
  Tray
} from 'electron'
import type { OpenDialogOptions } from 'electron'
import { join, resolve } from 'node:path'
import type { BackendIpcEnvelope } from '@shared/rpc/backend-rpc-contract'
import { BackendSupervisor } from './backend/backend-supervisor'
import {
  readBackendDevBuildStamp,
  watchBackendDevRebuilds
} from './backend/backend-dev-rebuild-watcher'
import { resolveDesktopWebRoot } from './backend/backend-web-root'
import {
  isClipboardPermissionName,
  isTrustedRendererLocation
} from './desktop-clipboard-permission'
import { loadDesktopAppIcon, loadDesktopTrayIcon } from './desktop-app-icon'
import {
  JIMO_BACKEND_RPC_METHODS,
  serializeBackendError
} from './backend/backend-rpc-bridge'
import {
  attachWindowStatePersistence,
  resolveRestoredWindowBounds,
  WindowStateStore,
  type WindowStatePersistence
} from './window-state-store'

const BACKGROUND_LAUNCH = process.env.JIMO_BACKGROUND_LAUNCH === '1'
const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

function isSafeExternalUrl(value: string): boolean {
  try {
    return SAFE_EXTERNAL_PROTOCOLS.has(new URL(value).protocol)
  } catch {
    return false
  }
}
const IS_DEV_SERVER = Boolean(process.env.ELECTRON_RENDERER_URL)
const userDataOverride = process.env.JIMO_USER_DATA_DIR?.trim()
if (userDataOverride) {
  app.setPath('userData', resolve(userDataOverride))
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  const appIcon = loadDesktopAppIcon()
  let mainWindow: BrowserWindow | undefined
  let tray: Tray | undefined
  let supervisor: BackendSupervisor | undefined
  let stopBackendRebuildWatcher: (() => void) | undefined
  let trayTimer: NodeJS.Timeout | undefined
  let windowStateStore: WindowStateStore | undefined
  let windowStatePersistence: WindowStatePersistence | undefined
  let isQuitting = false
  let shutdownStarted = false
  let shutdownComplete = false

  function showMainWindow(): void {
    if (BACKGROUND_LAUNCH) {
      return
    }
    if (!mainWindow) {
      mainWindow = createMainWindow()
    }
    if (mainWindow.isMinimized()) {
      mainWindow.restore()
    }
    mainWindow.show()
    mainWindow.focus()
  }

  function createMainWindow(): BrowserWindow {
    const store =
      windowStateStore ??
      (windowStateStore = WindowStateStore.forUserData(app.getPath('userData')))
    const restored = resolveRestoredWindowBounds(
      store.load(),
      screen.getAllDisplays(),
      screen.getPrimaryDisplay()
    )
    const win = new BrowserWindow({
      ...(restored.x === undefined || restored.y === undefined
        ? {}
        : { x: restored.x, y: restored.y }),
      width: restored.width,
      height: restored.height,
      minWidth: restored.minWidth,
      minHeight: restored.minHeight,
      show: false,
      ...(process.platform === 'darwin'
        ? { titleBarStyle: 'hiddenInset' as const }
        : { frame: false }),
      autoHideMenuBar: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
      ...(appIcon ? { icon: appIcon } : {}),
      webPreferences: {
        preload: join(__dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    // A background launch never shows or maximizes the window, so persist its restored
    // maximize preference until a real visible window event proves otherwise.
    windowStatePersistence = attachWindowStatePersistence(
      win,
      store,
      BACKGROUND_LAUNCH
        ? {
            preserveMaximizedUntilVisible: true,
            initialIsMaximized: restored.isMaximized
          }
        : {}
    )
    if (restored.isMaximized && !BACKGROUND_LAUNCH) {
      win.maximize()
    }

    if (process.platform !== 'darwin') {
      win.setMenuBarVisibility(false)
    }

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (isSafeExternalUrl(url)) {
        void shell.openExternal(url)
      }
      return { action: 'deny' }
    })

    // Clipboard access is granted only to this app's trusted renderer main frame; every other
    // permission request is denied by default.
    const trustedRendererFilePath = join(__dirname, '../renderer/index.html')
    const devRendererUrl = process.env.ELECTRON_RENDERER_URL
    const rendererSession = win.webContents.session
    rendererSession.setPermissionRequestHandler(
      (webContents, permission, callback, details) => {
        const allowed =
          webContents === win.webContents &&
          details.isMainFrame === true &&
          isClipboardPermissionName(permission) &&
          isTrustedRendererLocation({
            trustedRendererFilePath,
            requestingUrl: details.requestingUrl,
            devRendererUrl,
            isMainFrame: details.isMainFrame
          })
        callback(allowed)
      }
    )
    rendererSession.setPermissionCheckHandler(
      (webContents, permission, requestingOrigin, details) => {
        if (
          !webContents ||
          webContents !== win.webContents ||
          details.isMainFrame !== true ||
          !isClipboardPermissionName(permission)
        ) {
          return false
        }
        const currentUrl = webContents.getURL()
        return isTrustedRendererLocation({
          trustedRendererFilePath,
          // Electron reports only 'file://' in requestingOrigin for packaged pages, so compare
          // the document identity against the WebContents's actual main-frame URL.
          requestingUrl: currentUrl.startsWith('file:')
            ? currentUrl
            : details.requestingUrl ?? currentUrl,
          requestingOrigin,
          devRendererUrl,
          isMainFrame: details.isMainFrame
        })
      }
    )

    win.on('maximize', () => {
      win.webContents.send('jimo:window:maximized-changed', true)
    })
    win.on('unmaximize', () => {
      win.webContents.send('jimo:window:maximized-changed', false)
    })

    win.once('ready-to-show', () => {
      if (!BACKGROUND_LAUNCH) {
        win.show()
      }
    })

    win.on('close', (event) => {
      // Dev sessions should quit on window close so the next `pnpm dev` never wakes a stale tray process.
      if (isQuitting || IS_DEV_SERVER) {
        return
      }
      if (!tray) {
        return
      }
      event.preventDefault()
      if (BACKGROUND_LAUNCH) {
        win.hide()
        return
      }
      void supervisor
        ?.getRuntimeStatus()
        .then((status) => {
          if (isQuitting) {
            return
          }
          if (status.accessConfig.trayKeepAlive) {
            win.hide()
          } else {
            isQuitting = true
            app.quit()
          }
        })
        .catch(() => win.hide())
    })

    win.on('closed', () => {
      if (mainWindow === win) {
        mainWindow = undefined
        windowStatePersistence?.dispose()
        windowStatePersistence = undefined
      }
    })

    const rendererUrl = process.env.ELECTRON_RENDERER_URL
    const loading = rendererUrl
      ? win.loadURL(rendererUrl)
      : win.loadFile(join(__dirname, '../renderer/index.html'))
    void loading.catch((error: unknown) => {
      console.error(
        '[desktop] Failed to load the renderer:',
        error instanceof Error ? error.message : String(error)
      )
    })
    return win
  }

  function trayStatusLabel(): string {
    const status = supervisor?.currentStatus
    if (!status) {
      return '后台启动中'
    }
    if (status.accessConfig.lanEnabled) {
      const address = status.lanIpv4Addresses[0] ?? status.bindHost
      return `LAN: ${address}:${status.httpPort}`
    }
    return '本地运行中'
  }

  function rebuildTrayMenu(): void {
    if (!tray) {
      return
    }
    const status = trayStatusLabel()
    tray.setToolTip(`JimoTable · ${status}`)
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: status, enabled: false },
        { type: 'separator' },
        { label: '打开 JimoTable', click: () => showMainWindow() },
        {
          label: '退出',
          click: () => {
            isQuitting = true
            app.quit()
          }
        }
      ])
    )
  }

  async function refreshTrayStatus(): Promise<void> {
    if (!supervisor) {
      return
    }
    try {
      await supervisor.getRuntimeStatus()
    } catch {
      // The supervisor exposes the last known status; keep its menu stable.
    }
    rebuildTrayMenu()
  }

  function createTray(): void {
    try {
      const nextTray = new Tray(loadDesktopTrayIcon())
      tray = nextTray
      nextTray.on('click', () => showMainWindow())
      rebuildTrayMenu()
      trayTimer = setInterval(() => {
        void refreshTrayStatus()
      }, 5_000)
      trayTimer.unref()
    } catch (error) {
      tray = undefined
      console.warn(
        '[desktop] Tray is unavailable in this environment:',
        error instanceof Error ? error.message : String(error)
      )
    }
  }

  function registerWindowIpcHandlers(): void {
    ipcMain.handle('jimo:window:minimize', () => {
      mainWindow?.minimize()
    })
    ipcMain.handle('jimo:window:toggle-maximize', () => {
      if (!mainWindow) {
        return false
      }
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize()
      } else {
        mainWindow.maximize()
      }
      return mainWindow.isMaximized()
    })
    ipcMain.handle('jimo:window:close', () => {
      mainWindow?.close()
    })
    ipcMain.handle('jimo:window:is-maximized', () => mainWindow?.isMaximized() ?? false)
    ipcMain.handle('jimo:window:open-devtools', () => {
      mainWindow?.webContents.openDevTools({ mode: 'detach' })
    })
    ipcMain.handle('jimo:window:reload', () => {
      mainWindow?.reload()
    })
    ipcMain.handle('jimo:window:quit', () => {
      isQuitting = true
      app.quit()
    })
    ipcMain.handle('jimo:window:open-external', async (_event, url: string) => {
      if (typeof url !== 'string' || !isSafeExternalUrl(url)) {
        return false
      }
      await shell.openExternal(url)
      return true
    })
  }

  function registerBackendIpcHandlers(nextSupervisor: BackendSupervisor): void {
    for (const method of JIMO_BACKEND_RPC_METHODS) {
      ipcMain.handle(
        `jimo:${method}`,
        async (_event, ...args: unknown[]): Promise<BackendIpcEnvelope> => {
          try {
            return { ok: true, result: await nextSupervisor.request(method, args) }
          } catch (error) {
            return { ok: false, error: serializeBackendError(error) }
          }
        }
      )
    }

    ipcMain.handle('jimo:desktop:choose-backup-export', async () => {
      const options = {
        title: '导出 JimoTable 工作区备份',
        defaultPath: join(app.getPath('documents'), 'jimotable-backup.jimo.sqlite'),
        filters: [{ name: 'JimoTable SQLite backup', extensions: ['sqlite', 'jimo'] }]
      }
      const result = mainWindow
        ? await dialog.showSaveDialog(mainWindow, options)
        : await dialog.showSaveDialog(options)
      return result.canceled ? null : (result.filePath ?? null)
    })

    ipcMain.handle('jimo:desktop:choose-backup-import', async () => {
      const options: OpenDialogOptions = {
        title: '选择 JimoTable 工作区备份',
        properties: ['openFile'],
        filters: [{ name: 'JimoTable SQLite backup', extensions: ['sqlite', 'jimo'] }]
      }
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options)
      return result.canceled ? null : (result.filePaths[0] ?? null)
    })

    ipcMain.handle('jimo:desktop:open-data-directory', async () =>
      shell.openPath(nextSupervisor.userDataDir)
    )
  }

  async function shutdown(): Promise<void> {
    isQuitting = true
    windowStatePersistence?.flush()
    windowStatePersistence?.dispose()
    windowStatePersistence = undefined
    stopBackendRebuildWatcher?.()
    stopBackendRebuildWatcher = undefined
    if (trayTimer) {
      clearInterval(trayTimer)
      trayTimer = undefined
    }
    tray?.destroy()
    tray = undefined
    try {
      await supervisor?.stop()
    } catch (error) {
      console.error(
        '[desktop] Backend shutdown failed:',
        error instanceof Error ? error.message : String(error)
      )
    }
    supervisor = undefined
  }

  app.on('second-instance', () => {
    showMainWindow()
  })

  app.on('before-quit', (event) => {
    if (shutdownComplete) {
      return
    }
    event.preventDefault()
    if (shutdownStarted) {
      return
    }
    shutdownStarted = true
    void shutdown().finally(() => {
      shutdownComplete = true
      app.quit()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !tray) {
      app.quit()
    }
  })

  void app.whenReady().then(async () => {
    if (process.platform === 'darwin' && appIcon) {
      app.dock?.setIcon(appIcon)
    }
    const backendBuildStampPath = join(__dirname, '../backend/.backend-build-stamp')
    // Capture the stamp before the initial fork: a rebuild that finishes while the backend is
    // still booting or the tray is refreshing must not be adopted as the startup baseline.
    const initialBackendBuildStamp = readBackendDevBuildStamp(backendBuildStampPath)
    const nextSupervisor = new BackendSupervisor({
      entryPath: join(__dirname, '../backend/backend-entry.cjs'),
      userDataDir: app.getPath('userData'),
      webRoot: resolveDesktopWebRoot({
        isPackaged: app.isPackaged,
        appPath: app.getAppPath(),
        resourcesPath: process.resourcesPath
      }),
      onError: (error: Error) => {
        console.error('[backend]', error.message)
      },
      onWorkspaceChanged: (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('jimo:workspace:changed', event)
        }
      }
    })
    supervisor = nextSupervisor
    registerWindowIpcHandlers()
    registerBackendIpcHandlers(nextSupervisor)
    try {
      await nextSupervisor.start()
    } catch (error) {
      console.error(
        '[backend] Initial startup failed:',
        error instanceof Error ? error.message : String(error)
      )
    }
    createTray()
    mainWindow = createMainWindow()
    await refreshTrayStatus()

    if (!app.isPackaged && IS_DEV_SERVER) {
      // Dev only: the backend bundle is rebuilt outside electron-vite's restart path, so the
      // running utilityProcess has to be replaced whenever scripts/build-backend-entry.mjs
      // finishes writing a new out/backend/backend-entry.cjs. The package-state guard keeps an
      // inherited ELECTRON_RENDERER_URL from arming this watcher in a production build.
      stopBackendRebuildWatcher = watchBackendDevRebuilds({
        stampPath: backendBuildStampPath,
        initialStamp: initialBackendBuildStamp ?? null,
        onRebuild: async () => {
          console.log('[backend] rebuilt bundle detected; restarting backend process')
          await nextSupervisor.restart()
          await refreshTrayStatus()
        },
        onError: (error: Error) => {
          console.error('[backend] Dev backend restart failed:', error.message)
        }
      })
    }

    app.on('activate', () => {
      if (!mainWindow) {
        mainWindow = createMainWindow()
      }
      showMainWindow()
    })
  })
}
