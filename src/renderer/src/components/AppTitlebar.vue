<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import JimoLogoMark from './JimoLogoMark.vue'

const props = withDefaults(
  defineProps<{
    baseName?: string | null
    tableName?: string | null
    settingsOpen?: boolean
    leftSidebarVisible: boolean
    inspectorVisible: boolean
    isElectron?: boolean
    isMac?: boolean
  }>(),
  {
    baseName: null,
    tableName: null,
    settingsOpen: false,
    isElectron: false,
    isMac: false
  }
)

const emit = defineEmits<{
  'toggle-left-sidebar': []
  'toggle-inspector': []
  'new-base': []
  'open-settings': []
  'open-command': []
  'export-backup': []
  'import-backup': []
  'reload': []
  'open-devtools': []
  'quit': []
}>()

const isMaximized = ref(false)
let unsubscribeMaximized: (() => void) | undefined

const contextLabel = computed(() => {
  if (props.settingsOpen) {
    return '设置'
  }
  if (props.baseName && props.tableName) {
    return `${props.baseName} / ${props.tableName}`
  }
  return props.baseName ?? 'JimoTable'
})

const shortcutLabel = computed(() => (props.isMac ? '⌘K' : 'Ctrl K'))
const settingsLabel = computed(() => (props.isMac ? '设置 (⌘,)' : '设置 (Ctrl+,)'))
const commandLabel = computed(() => (props.isMac ? '命令面板 (⌘K)' : '命令面板 (Ctrl+K)'))
const windowControlsVisible = computed(() => props.isElectron && !props.isMac)

function onMenuSelect(key: string | number | Record<string, unknown> | undefined): void {
  const value = String(key ?? '')
  if (value === 'new-base') emit('new-base')
  else if (value === 'settings') emit('open-settings')
  else if (value === 'command') emit('open-command')
  else if (value === 'export') emit('export-backup')
  else if (value === 'import') emit('import-backup')
  else if (value === 'reload') emit('reload')
  else if (value === 'devtools') emit('open-devtools')
  else if (value === 'quit') emit('quit')
}

async function minimize(): Promise<void> {
  await window.jimoDesktop?.windowMinimize()
}

async function toggleMaximize(): Promise<void> {
  const result = await window.jimoDesktop?.windowToggleMaximize()
  if (typeof result === 'boolean') {
    isMaximized.value = result
  }
}

async function closeWindow(): Promise<void> {
  await window.jimoDesktop?.windowClose()
}

onMounted(() => {
  if (!window.jimoDesktop) {
    return
  }
  void window.jimoDesktop.windowIsMaximized().then((value) => {
    isMaximized.value = value
  })
  unsubscribeMaximized = window.jimoDesktop.onWindowMaximizedChange((value) => {
    isMaximized.value = value
  })
})

onUnmounted(() => {
  unsubscribeMaximized?.()
})
</script>

<template>
  <header class="app-titlebar" :class="{ mac: isMac }">
    <div class="titlebar-left">
      <span class="app-mark" aria-hidden="true"><JimoLogoMark :size="16" /></span>
      <a-dropdown trigger="click" position="bl" @select="onMenuSelect">
        <button
          type="button"
          class="titlebar-icon-button"
          aria-label="应用菜单"
          title="应用菜单"
        >
          ⋯
        </button>
        <template #content>
          <a-doption value="new-base">新建 Base</a-doption>
          <a-doption value="settings">{{ settingsLabel }}</a-doption>
          <a-doption value="command">{{ commandLabel }}</a-doption>
          <a-doption value="export">导出工作区备份…</a-doption>
          <a-doption value="import">从备份恢复…</a-doption>
          <a-doption value="reload">重新加载</a-doption>
          <a-doption value="devtools">切换开发者工具</a-doption>
          <a-doption value="quit">退出</a-doption>
        </template>
      </a-dropdown>
      <button
        type="button"
        class="titlebar-icon-button"
        :class="{ active: leftSidebarVisible }"
        aria-label="切换左侧导航栏"
        title="切换左侧导航栏（Ctrl+B）"
        @click="emit('toggle-left-sidebar')"
      >
        ◧
      </button>
    </div>

    <div class="titlebar-center">
      <span class="titlebar-context">{{ contextLabel }}</span>
      <button
        type="button"
        class="titlebar-command"
        aria-label="打开命令面板"
        :title="`打开命令面板（${shortcutLabel}）`"
        @click="emit('open-command')"
      >
        <span class="command-glyph" aria-hidden="true">⌕</span>
        <kbd>{{ shortcutLabel }}</kbd>
      </button>
    </div>

    <div class="titlebar-right">
      <button
        type="button"
        class="titlebar-icon-button"
        :class="{ active: inspectorVisible }"
        aria-label="切换右侧检查器面板"
        title="切换右侧检查器面板（Ctrl+\\）"
        @click="emit('toggle-inspector')"
      >
        ◨
      </button>
      <div v-if="windowControlsVisible" class="window-controls">
        <button
          type="button"
          class="window-button"
          aria-label="最小化窗口"
          title="最小化"
          @click="minimize"
        >
          —
        </button>
        <button
          type="button"
          class="window-button"
          :aria-label="isMaximized ? '还原窗口' : '最大化窗口'"
          :title="isMaximized ? '还原' : '最大化'"
          @click="toggleMaximize"
        >
          {{ isMaximized ? '❐' : '□' }}
        </button>
        <button
          type="button"
          class="window-button close"
          aria-label="关闭窗口"
          title="关闭"
          @click="closeWindow"
        >
          ×
        </button>
      </div>
    </div>
  </header>
</template>

<style scoped>
.app-titlebar {
  position: relative;
  z-index: 30;
  box-sizing: border-box;
  display: flex;
  width: 100%;
  height: 38px;
  min-height: 38px;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border-bottom: 1px solid var(--border);
  background: var(--sidebar);
  color: var(--foreground);
  -webkit-app-region: drag;
  user-select: none;
}

.app-titlebar.mac {
  padding-left: 78px;
}

.titlebar-left,
.titlebar-center,
.titlebar-right {
  display: flex;
  min-width: 0;
  align-items: center;
}

.titlebar-left {
  gap: 2px;
}

.titlebar-center {
  flex: 1;
  justify-content: center;
  gap: 8px;
}

.titlebar-right {
  justify-content: flex-end;
  gap: 2px;
}

.app-mark {
  display: inline-flex;
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  color: var(--foreground);
  opacity: 0.72;
}

.titlebar-icon-button,
.window-button,
.titlebar-command {
  -webkit-app-region: no-drag;
}

.titlebar-icon-button {
  display: inline-flex;
  width: 26px;
  height: 26px;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 14px;
  cursor: pointer;
}

.titlebar-icon-button:hover,
.titlebar-icon-button:focus-visible {
  background: var(--accent);
  color: var(--foreground);
  outline: none;
}

.titlebar-icon-button.active {
  background: var(--accent);
  color: var(--foreground);
}

.titlebar-context {
  max-width: 45%;
  overflow: hidden;
  color: var(--muted-foreground);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.titlebar-command {
  display: inline-flex;
  height: 22px;
  align-items: center;
  gap: 5px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: color-mix(in srgb, var(--foreground) 3%, transparent);
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 10px;
  cursor: pointer;
}

.titlebar-command:hover {
  background: var(--accent);
  color: var(--foreground);
}

.titlebar-command kbd {
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 9px;
}

.window-controls {
  display: flex;
  align-items: center;
  gap: 1px;
  margin-left: 4px;
}

.window-button {
  display: inline-flex;
  width: 38px;
  height: 28px;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.window-button:hover,
.window-button:focus-visible {
  background: var(--accent);
  color: var(--foreground);
  outline: none;
}

.window-button.close:hover,
.window-button.close:focus-visible {
  background: color-mix(in srgb, var(--destructive) 14%, transparent);
  color: var(--destructive);
}
</style>
