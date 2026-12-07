import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { splitRendererVendorChunks } from './vite.vendor-chunk-groups'
import { injectDevContentSecurityPolicy } from './vite-dev-content-security-policy'

export default defineConfig({
  root: resolve('src/renderer'),
  cacheDir: resolve('.cache/vite/web'),
  base: './',
  plugins: [vue(), injectDevContentSecurityPolicy()],
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('src/shared')
    }
  },
  build: {
    outDir: resolve('out/web'),
    emptyOutDir: true,
    rollupOptions: {
      input: resolve('src/renderer/web-index.html'),
      output: {
        manualChunks: splitRendererVendorChunks
      }
    }
  }
})
