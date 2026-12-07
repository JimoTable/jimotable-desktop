import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import { splitRendererVendorChunks } from './vite.vendor-chunk-groups'
import { injectDevContentSecurityPolicy } from './vite-dev-content-security-policy'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    // Keep resources/** out of Vite's public dir so `?asset` emits hashed PNGs into
    // out/main/chunks, which electron-builder unpacks from the asar archive.
    publicDir: resolve('src/main/public'),
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    build: {
      rollupOptions: {
        input: {
          // backend-entry is bundled separately into out/backend by
          // scripts/build-backend-entry.mjs (outside Vite's out/main cleanup scope) so the
          // utilityProcess runs without unpacked node_modules.
          index: resolve('src/main/index.ts')
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    build: {
      rollupOptions: {
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  renderer: {
    root: resolve('src/renderer'),
    cacheDir: resolve('.cache/vite/renderer'),
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [vue(), injectDevContentSecurityPolicy()],
    build: {
      // electron-vite leaves the renderer unminified by default, which doubles every chunk.
      minify: 'esbuild',
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html')
        },
        output: {
          manualChunks: splitRendererVendorChunks
        }
      }
    }
  }
})
