<script lang="ts">
export type UiIconName =
  | 'settings'
  | 'help-circle'
  | 'arrow-left'
  | 'x'
  | 'search'
  | 'palette'
  | 'sliders'
  | 'cpu'
  | 'network'
  | 'hard-drive'
  | 'copy'
  | 'check'
  | 'folder-open'
  | 'refresh-cw'
  | 'download'
  | 'upload'
</script>

<script setup lang="ts">
import { computed } from 'vue'

type IconShape =
  | { tag: 'path'; d: string }
  | { tag: 'circle'; cx: number; cy: number; r: number; fill?: string }
  | { tag: 'rect'; x: number; y: number; width: number; height: number; rx: number }
  | { tag: 'line'; x1: number; y1: number; x2: number; y2: number }

const props = withDefaults(defineProps<{ name: UiIconName; size?: number }>(), {
  size: 16
})

/** Lucide 24x24 geometry, inlined so the app stays dependency-free. */
const ICON_SHAPES: Record<UiIconName, IconShape[]> = {
  settings: [
    {
      tag: 'path',
      d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z'
    },
    { tag: 'circle', cx: 12, cy: 12, r: 3 }
  ],
  'help-circle': [
    { tag: 'circle', cx: 12, cy: 12, r: 10 },
    { tag: 'path', d: 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3' },
    { tag: 'path', d: 'M12 17h.01' }
  ],
  'arrow-left': [
    { tag: 'path', d: 'M19 12H5' },
    { tag: 'path', d: 'm12 19-7-7 7-7' }
  ],
  x: [
    { tag: 'path', d: 'M18 6 6 18' },
    { tag: 'path', d: 'm6 6 12 12' }
  ],
  search: [
    { tag: 'circle', cx: 11, cy: 11, r: 8 },
    { tag: 'path', d: 'm21 21-4.3-4.3' }
  ],
  palette: [
    { tag: 'circle', cx: 13.5, cy: 6.5, r: 0.75, fill: 'currentColor' },
    { tag: 'circle', cx: 17.5, cy: 10.5, r: 0.75, fill: 'currentColor' },
    { tag: 'circle', cx: 8.5, cy: 7.5, r: 0.75, fill: 'currentColor' },
    { tag: 'circle', cx: 6.5, cy: 12.5, r: 0.75, fill: 'currentColor' },
    {
      tag: 'path',
      d: 'M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z'
    }
  ],
  sliders: [
    { tag: 'path', d: 'M4 21v-7' },
    { tag: 'path', d: 'M4 10V3' },
    { tag: 'path', d: 'M12 21v-9' },
    { tag: 'path', d: 'M12 8V3' },
    { tag: 'path', d: 'M20 21v-5' },
    { tag: 'path', d: 'M20 12V3' },
    { tag: 'line', x1: 2, y1: 14, x2: 6, y2: 14 },
    { tag: 'line', x1: 10, y1: 8, x2: 14, y2: 8 },
    { tag: 'line', x1: 18, y1: 16, x2: 22, y2: 16 }
  ],
  cpu: [
    { tag: 'rect', x: 4, y: 4, width: 16, height: 16, rx: 2 },
    { tag: 'rect', x: 9, y: 9, width: 6, height: 6, rx: 1 },
    { tag: 'path', d: 'M9 2v2' },
    { tag: 'path', d: 'M15 2v2' },
    { tag: 'path', d: 'M9 20v2' },
    { tag: 'path', d: 'M15 20v2' },
    { tag: 'path', d: 'M2 9h2' },
    { tag: 'path', d: 'M2 15h2' },
    { tag: 'path', d: 'M20 9h2' },
    { tag: 'path', d: 'M20 15h2' }
  ],
  network: [
    { tag: 'rect', x: 16, y: 16, width: 6, height: 6, rx: 1 },
    { tag: 'rect', x: 2, y: 16, width: 6, height: 6, rx: 1 },
    { tag: 'rect', x: 9, y: 2, width: 6, height: 6, rx: 1 },
    { tag: 'path', d: 'M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3' },
    { tag: 'path', d: 'M12 12V8' }
  ],
  'hard-drive': [
    { tag: 'line', x1: 22, y1: 12, x2: 2, y2: 12 },
    {
      tag: 'path',
      d: 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'
    },
    { tag: 'line', x1: 6, y1: 16, x2: 6.01, y2: 16 },
    { tag: 'line', x1: 10, y1: 16, x2: 10.01, y2: 16 }
  ],
  copy: [
    { tag: 'rect', x: 8, y: 8, width: 14, height: 14, rx: 2 },
    { tag: 'path', d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }
  ],
  check: [{ tag: 'path', d: 'M20 6 9 17l-5-5' }],
  'folder-open': [
    {
      tag: 'path',
      d: 'm6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2'
    }
  ],
  'refresh-cw': [
    { tag: 'path', d: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8' },
    { tag: 'path', d: 'M21 3v5h-5' },
    { tag: 'path', d: 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16' },
    { tag: 'path', d: 'M8 16H3v5' }
  ],
  download: [
    { tag: 'path', d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' },
    { tag: 'path', d: 'm7 10 5 5 5-5' },
    { tag: 'path', d: 'M12 15V3' }
  ],
  upload: [
    { tag: 'path', d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' },
    { tag: 'path', d: 'm17 8-5-5-5 5' },
    { tag: 'path', d: 'M12 3v12' }
  ]
}

const shapes = computed(() => ICON_SHAPES[props.name])
</script>

<template>
  <svg
    class="ui-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <template v-for="(shape, index) in shapes" :key="index">
      <path v-if="shape.tag === 'path'" :d="shape.d" />
      <circle
        v-else-if="shape.tag === 'circle'"
        :cx="shape.cx"
        :cy="shape.cy"
        :r="shape.r"
        :fill="shape.fill ?? 'none'"
        :stroke="shape.fill ? 'none' : 'currentColor'"
      />
      <rect
        v-else-if="shape.tag === 'rect'"
        :x="shape.x"
        :y="shape.y"
        :width="shape.width"
        :height="shape.height"
        :rx="shape.rx"
      />
      <line v-else :x1="shape.x1" :y1="shape.y1" :x2="shape.x2" :y2="shape.y2" />
    </template>
  </svg>
</template>

<style scoped>
.ui-icon {
  display: block;
  flex-shrink: 0;
}
</style>
