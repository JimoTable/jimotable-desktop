import { resolve } from 'node:path'

export interface DesktopWebRootOptions {
  isPackaged: boolean
  appPath: string
  resourcesPath: string
}

/**
 * Resolves the LAN web build from the installation layout, never from the launch directory.
 * Packaged builds ship it through electron-builder `extraResources` as `resources/web`.
 */
export function resolveDesktopWebRoot(options: DesktopWebRootOptions): string {
  return options.isPackaged
    ? resolve(options.resourcesPath, 'web')
    : resolve(options.appPath, 'out', 'web')
}

/** Fallback for a backend booted without an explicit root: out/backend -> sibling out/web. */
export function resolveBundledWebRootFallback(): string {
  return resolve(__dirname, '../web')
}
