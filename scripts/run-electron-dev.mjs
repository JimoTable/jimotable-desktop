import { execFileSync, spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)

function needsLinuxNoSandbox() {
  if (process.platform !== 'linux' || process.env.JIMO_REQUIRE_SANDBOX === '1') {
    return false
  }
  try {
    const electronPkgDir = dirname(require.resolve('electron/package.json'))
    const sandboxStat = statSync(join(electronPkgDir, 'dist', 'chrome-sandbox'))
    return sandboxStat.uid !== 0 || (sandboxStat.mode & 0o4777) !== 0o4755
  } catch {
    return true
  }
}

const mode = process.argv[2] === 'preview' ? 'preview' : 'dev'
const forwardedArgs = process.argv.slice(3)
const scriptsDir = import.meta.dirname
const backendBuildScript = join(scriptsDir, 'build-backend-entry.mjs')
let backendWatcher

if (mode === 'dev') {
  // electron-vite no longer emits backend-entry.cjs, so build it before the app can fork it.
  execFileSync(process.execPath, [backendBuildScript], { stdio: 'inherit' })
  backendWatcher = spawn(process.execPath, [backendBuildScript, '--watch'], {
    stdio: 'inherit',
    env: process.env
  })
}
const electronViteBin = join(dirname(require.resolve('electron-vite/package.json')), 'bin', 'electron-vite.js')

const args = [electronViteBin, mode, ...forwardedArgs]
if (needsLinuxNoSandbox() && !forwardedArgs.includes('--no-sandbox')) {
  if (!forwardedArgs.includes('--')) {
    args.push('--')
  }
  args.push('--no-sandbox')
}

const child = spawn(process.execPath, args, {
  stdio: 'inherit',
  env: process.env
})

child.on('exit', (code, signal) => {
  backendWatcher?.kill('SIGTERM')
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 0)
})
