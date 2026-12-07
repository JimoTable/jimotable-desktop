import { resolve } from 'node:path'
import { build } from 'esbuild'

await build({
  entryPoints: ['src/cli/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: 'out/cli/index.cjs',
  external: ['electron'],
  alias: {
    '@shared': resolve('src/shared')
  },
  banner: {
    js: '#!/usr/bin/env node'
  }
})
