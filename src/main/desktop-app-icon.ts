import { nativeImage } from 'electron'
import type { NativeImage } from 'electron'
import desktopAppIconPath from '../../resources/icon.png?asset'
import desktopTrayIconPath from '../../resources/tray/jimo-tray.png?asset'
import desktopTrayTemplateIconPath from '../../resources/tray/jimo-trayTemplate.png?asset'
import desktopTrayTemplateIcon2xPath from '../../resources/tray/jimo-trayTemplate@2x.png?asset'

// 1x1 transparent RGBA PNG keeps tray creation alive even when packaged assets are unavailable.
// Exported so the byte-level validity of the fallback can be asserted in tests.
export const TRANSPARENT_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg=='

function loadPngFromPath(filePath: string): NativeImage | undefined {
  try {
    const image = nativeImage.createFromPath(filePath)
    return image.isEmpty() ? undefined : image
  } catch {
    return undefined
  }
}

function createTransparentFallbackIcon(): NativeImage {
  return nativeImage.createFromDataURL(TRANSPARENT_ICON_DATA_URL)
}

export function loadDesktopAppIcon(
  platform: NodeJS.Platform = process.platform
): NativeImage | undefined {
  const image = loadPngFromPath(desktopAppIconPath)
  if (!image) {
    return undefined
  }
  // Linux X11 truncates _NET_WM_ICON above ~1 MB, so runtime window icons cap at 256x256.
  if (platform === 'linux') {
    const { width, height } = image.getSize()
    if (width > 256 || height > 256) {
      return image.resize({ width: 256, height: 256, quality: 'best' })
    }
  }
  return image
}

export function loadDesktopTrayIcon(platform: NodeJS.Platform = process.platform): NativeImage {
  if (platform === 'darwin') {
    // Load 1x/2x separately: Vite hashes asset filenames, so Electron cannot pair @2x by suffix.
    const templateIcon = nativeImage.createEmpty()
    const oneX = loadPngFromPath(desktopTrayTemplateIconPath)
    const twoX = loadPngFromPath(desktopTrayTemplateIcon2xPath)
    if (oneX) {
      templateIcon.addRepresentation({ scaleFactor: 1, buffer: oneX.toPNG() })
    }
    if (twoX) {
      templateIcon.addRepresentation({ scaleFactor: 2, buffer: twoX.toPNG() })
    }
    if (!templateIcon.isEmpty()) {
      templateIcon.setTemplateImage(true)
      return templateIcon
    }
    return createTransparentFallbackIcon()
  }

  const coloredTrayIcon = loadPngFromPath(desktopTrayIconPath)
  return coloredTrayIcon ?? createTransparentFallbackIcon()
}
