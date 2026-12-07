/**
 * Groups third-party renderer modules into separate cacheable chunks; shared by the Electron
 * renderer and LAN web builds so both keep the same vendor boundaries.
 */
export function splitRendererVendorChunks(moduleId: string): string | undefined {
  if (!moduleId.includes('node_modules')) {
    return undefined
  }
  if (moduleId.includes('@arco-design/web-vue')) {
    return 'vendor-arco'
  }
  if (
    moduleId.includes('/node_modules/vue/') ||
    moduleId.includes('@vue/') ||
    moduleId.includes('/node_modules/pinia/') ||
    moduleId.includes('vue-demi')
  ) {
    return 'vendor-vue'
  }
  return 'vendor'
}
