import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { build, context } from 'esbuild'

// The utilityProcess entry is bundled into one self-contained file so electron-builder never has
// to unpack node_modules: utilityProcess resolves requires from app.asar.unpacked, not from asar.
// It lives in out/backend (not out/main) because electron-vite empties out/main on every build,
// which would delete the bundle the dev launcher wrote before Electron boots.
const outputFile = 'out/backend/backend-entry.cjs'
const buildStampFile = 'out/backend/.backend-build-stamp'

// The running backend keeps serving the old bundle, so dev mode needs a signal that a rebuild
// finished. It is a stamp file (written after esbuild flushed the output) rather than fs.watch
// in main: the dev launcher already watches sources, and extra inotify instances are scarce.
function writeBuildStamp() {
  mkdirSync(dirname(buildStampFile), { recursive: true })
  writeFileSync(buildStampFile, `${Date.now()}-${process.pid}\n`)
}

const watch = process.argv.includes('--watch')
let watchBuildCount = 0

const options = {
  entryPoints: ['src/main/backend/backend-entry.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: outputFile,
  external: ['electron'],
  alias: {
    '@shared': resolve('src/shared')
  },
  logLevel: 'info',
  plugins: watch
    ? [
        {
          name: 'jimo-backend-dev-build-stamp',
          setup(buildContext) {
            buildContext.onEnd((result) => {
              watchBuildCount += 1
              // The dev launcher built the entry before Electron started, so the first watch
              // build is already running and only later rebuilds must restart the backend.
              if (watchBuildCount === 1 || result.errors.length > 0) {
                return
              }
              writeBuildStamp()
            })
          }
        }
      ]
    : []
}

if (watch) {
  const buildContext = await context(options)
  await buildContext.watch()
  process.stdout.write('watching src/main/backend for changes\n')
} else {
  // A dev-only stamp must never leak into a packaged build.
  rmSync(buildStampFile, { force: true })
  await build(options)
}
