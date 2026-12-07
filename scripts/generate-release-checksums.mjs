import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Cross-platform so the release matrix can run the same step on Linux, macOS and Windows.
const [directory = 'release', output = join(directory, 'SHA256SUMS.txt'), targetArgument] =
  process.argv.slice(2)

const EXPECTED_ARTIFACT_TYPES = {
  linux: ['.AppImage'],
  mac: ['.dmg', '.zip'],
  win: ['.exe']
}

function resolveTarget() {
  if (targetArgument) {
    return targetArgument
  }
  if (process.platform === 'darwin') {
    return 'mac'
  }
  if (process.platform === 'win32') {
    return 'win'
  }
  return 'linux'
}

const target = resolveTarget()
const expectedTypes = EXPECTED_ARTIFACT_TYPES[target]
if (!expectedTypes) {
  throw new Error(
    `unknown release target "${target}"; expected one of ${Object.keys(EXPECTED_ARTIFACT_TYPES).join(', ')}`
  )
}

const installerPattern = /\.(AppImage|dmg|zip|exe)$/
const installers = readdirSync(directory)
  .filter((fileName) => installerPattern.test(fileName))
  .sort()

for (const extension of expectedTypes) {
  if (!installers.some((fileName) => fileName.endsWith(extension))) {
    throw new Error(
      `no ${extension} installer for ${target} found in ${directory}; a release needs every declared artifact type`
    )
  }
}

const lines = installers.map((fileName) => {
  const digest = createHash('sha256').update(readFileSync(join(directory, fileName))).digest('hex')
  return `${digest}  ${fileName}`
})
writeFileSync(output, `${lines.join('\n')}\n`)
process.stdout.write(`wrote ${output} (${lines.length} ${target} artifacts)\n`)
