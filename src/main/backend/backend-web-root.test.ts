import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveDesktopWebRoot } from './backend-web-root'

describe('desktop web root resolution', () => {
  it('uses the extraResources directory for packaged installations', () => {
    expect(
      resolveDesktopWebRoot({
        isPackaged: true,
        appPath: '/opt/JimoTable/resources/app.asar',
        resourcesPath: '/opt/JimoTable/resources'
      })
    ).toBe('/opt/JimoTable/resources/web')
  })

  it('uses the project out/web directory during development', () => {
    expect(
      resolveDesktopWebRoot({
        isPackaged: false,
        appPath: '/home/dev/jimotable-desktop',
        resourcesPath: '/home/dev/jimotable-desktop/node_modules/electron/dist/resources'
      })
    ).toBe('/home/dev/jimotable-desktop/out/web')
  })

  it('never derives the web root from the launch directory', () => {
    const root = resolveDesktopWebRoot({
      isPackaged: true,
      appPath: '/opt/JimoTable/resources/app.asar',
      resourcesPath: '/opt/JimoTable/resources'
    })
    expect(root).not.toBe(resolve(process.cwd(), 'out/web'))
  })
})
