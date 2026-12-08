<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { CatalogBase, CatalogTable, NamedView } from '@shared/catalog/catalog-types'
import type { CommandPaletteAction } from '../command-palette/command-palette-actions'

const props = defineProps<{
  visible: boolean
  bases: CatalogBase[]
  tables: CatalogTable[]
  views: NamedView[]
}>()

const emit = defineEmits<{
  'update:visible': [value: boolean]
  execute: [action: CommandPaletteAction]
}>()

interface PaletteItem {
  id: string
  label: string
  group: string
  keywords: string
  action: CommandPaletteAction
}

const query = ref('')
const selectedIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)

const staticItems: PaletteItem[] = [
  { id: 'new-base', label: '新建 Base', group: '快捷命令', keywords: 'new base 创建', action: { kind: 'new-base' } },
  { id: 'new-table', label: '新建数据表', group: '快捷命令', keywords: 'new table 创建', action: { kind: 'new-table' } },
  { id: 'new-record', label: '新增记录', group: '快捷命令', keywords: 'new record 创建', action: { kind: 'new-record' } },
  { id: 'open-settings', label: '打开设置', group: '设置', keywords: 'settings 设置 偏好', action: { kind: 'open-settings' } },
  { id: 'settings-appearance', label: '外观与主题设置', group: '设置', keywords: 'appearance theme sidebar 外观 主题 侧栏', action: { kind: 'open-settings', section: 'appearance' } },
  { id: 'settings-mcp', label: 'AI 智能体 MCP 接入设置', group: '设置', keywords: 'mcp claude codex cursor opencode antigravity qwen kimi deepseek dsh trae qoder codebuddy iflow openclaw workbuddy 通义千问 月之暗面 心流 豆包 豆包办公 doubao 千问办公 qwenwork qoderwork 接入', action: { kind: 'open-settings', section: 'mcp' } },
  { id: 'settings-network', label: '局域网与 API 设置', group: '设置', keywords: 'lan api port access key 局域网 端口 口令', action: { kind: 'open-settings', section: 'network' } },
  { id: 'settings-storage', label: '数据目录与存储设置', group: '设置', keywords: 'storage sqlite backup 数据 存储 备份', action: { kind: 'open-settings', section: 'storage' } },
  { id: 'open-transfer', label: '导入 / 导出当前表', group: '操作', keywords: 'csv xlsx import export 导入 导出 下载', action: { kind: 'open-transfer' } },
  { id: 'open-trash', label: '打开回收站', group: '模块', keywords: 'trash restore 回收站 恢复', action: { kind: 'module', module: 'trash' } },
  { id: 'theme-light', label: '切换浅色主题', group: '外观', keywords: 'light theme 浅色 明亮', action: { kind: 'theme', theme: 'light' } },
  { id: 'theme-dark', label: '切换深色主题', group: '外观', keywords: 'dark theme 深色 暗色', action: { kind: 'theme', theme: 'dark' } },
  { id: 'theme-system', label: '跟随系统主题', group: '外观', keywords: 'system theme 系统 自动', action: { kind: 'theme', theme: 'system' } }
]

const allItems = computed<PaletteItem[]>(() => [
  ...props.bases.map((base) => ({
    id: `base:${base.baseId}`,
    label: `切换 Base · ${base.displayName}`,
    group: 'Base',
    keywords: base.displayName,
    action: { kind: 'select-base', baseId: base.baseId } as CommandPaletteAction
  })),
  ...props.tables.map((table) => ({
    id: `table:${table.tableId}`,
    label: `切换数据表 · ${table.displayName}`,
    group: '数据表',
    keywords: table.displayName,
    action: { kind: 'select-table', tableId: table.tableId } as CommandPaletteAction
  })),
  ...props.views.map((view) => ({
    id: `view:${view.viewId}`,
    label: `应用视图 · ${view.displayName}`,
    group: '视图',
    keywords: view.displayName,
    action: { kind: 'select-view', viewId: view.viewId } as CommandPaletteAction
  })),
  ...staticItems
])

function fuzzyRank(item: PaletteItem, term: string): number {
  if (term.length === 0) {
    return 0
  }
  const haystack = `${item.label} ${item.group} ${item.keywords}`.toLowerCase()
  const direct = haystack.indexOf(term)
  if (direct >= 0) {
    return direct
  }
  let cursor = 0
  let gap = 0
  for (const character of term) {
    const found = haystack.indexOf(character, cursor)
    if (found < 0) {
      return -1
    }
    gap += found - cursor
    cursor = found + 1
  }
  return 100 + gap
}

const filteredItems = computed(() => {
  const term = query.value.trim().toLowerCase()
  return allItems.value
    .map((item) => ({ item, rank: fuzzyRank(item, term) }))
    .filter((entry) => entry.rank >= 0)
    .sort((left, right) => left.rank - right.rank || left.item.label.localeCompare(right.item.label))
    .slice(0, 24)
    .map((entry) => entry.item)
})

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      return
    }
    query.value = ''
    selectedIndex.value = 0
    void nextTick(() => inputRef.value?.focus())
  }
)

watch(filteredItems, (items) => {
  if (selectedIndex.value >= items.length) {
    selectedIndex.value = Math.max(0, items.length - 1)
  }
})

function close(): void {
  emit('update:visible', false)
}

function execute(item: PaletteItem | undefined): void {
  if (!item) {
    return
  }
  emit('execute', item.action)
  close()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    selectedIndex.value = Math.min(selectedIndex.value + 1, filteredItems.value.length - 1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    selectedIndex.value = Math.max(0, selectedIndex.value - 1)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    execute(filteredItems.value[selectedIndex.value])
  } else if (event.key === 'Escape') {
    event.preventDefault()
    close()
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="visible" class="palette-backdrop" @mousedown.self="close">
      <div
        class="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        @keydown="onKeydown"
      >
        <div class="palette-input-row">
          <span class="search-glyph" aria-hidden="true">⌕</span>
          <input
            ref="inputRef"
            v-model="query"
            class="palette-input"
            type="text"
            placeholder="搜索 Base、数据表、视图或命令…"
            aria-label="搜索命令"
            autocomplete="off"
            spellcheck="false"
          />
          <kbd class="palette-esc">Esc</kbd>
        </div>
        <div class="palette-list" role="listbox" aria-label="命令列表">
          <button
            v-for="(item, index) in filteredItems"
            :key="item.id"
            type="button"
            class="palette-item"
            :data-command-id="item.id"
            :data-selected="index === selectedIndex"
            role="option"
            :aria-selected="index === selectedIndex"
            @mouseenter="selectedIndex = index"
            @click="execute(item)"
          >
            <span class="item-label">{{ item.label }}</span>
            <span class="item-group">{{ item.group }}</span>
          </button>
          <div v-if="filteredItems.length === 0" class="palette-empty">
            没有匹配的命令
          </div>
        </div>
        <footer class="palette-footer">
          <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
          <span><kbd>Enter</kbd> 执行</span>
          <span><kbd>Esc</kbd> 关闭</span>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.palette-backdrop {
  position: fixed;
  z-index: var(--jt-z-command-palette, 10000);
  inset: 0;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: min(18vh, 180px);
  background: color-mix(in srgb, var(--background) 55%, transparent);
  backdrop-filter: blur(3px);
}

.command-palette {
  width: min(620px, calc(100vw - 48px));
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-lg);
  background: var(--popover);
  color: var(--popover-foreground);
  box-shadow: var(--jt-shadow-high);
}

.palette-input-row {
  display: flex;
  height: 48px;
  align-items: center;
  gap: 8px;
  padding: 0 14px;
  border-bottom: 1px solid var(--border);
}

.search-glyph {
  color: var(--muted-foreground);
  font-size: 15px;
}

.palette-input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--popover-foreground);
  font-family: var(--jt-font-ui);
  font-size: 14px;
}

.palette-input::placeholder {
  color: var(--muted-foreground);
}

.palette-esc,
.palette-footer kbd {
  display: inline-flex;
  height: 19px;
  align-items: center;
  padding: 0 5px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--muted);
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 10px;
  line-height: 1;
}

.palette-list {
  max-height: min(52vh, 430px);
  overflow-y: auto;
  padding: 6px;
  scrollbar-color: var(--jt-scroll-shadow) transparent;
  scrollbar-width: thin;
}

.palette-item {
  display: flex;
  width: 100%;
  min-height: 34px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 9px;
  border: 0;
  border-radius: var(--jt-radius-md);
  background: transparent;
  color: var(--popover-foreground);
  font-family: var(--jt-font-ui);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.palette-item:hover {
  background: var(--accent);
}

.palette-item[data-selected='true'] {
  background: color-mix(in srgb, var(--primary) 10%, var(--popover));
  box-shadow: inset 2px 0 var(--primary);
  color: var(--popover-foreground);
}

.palette-item:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.item-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-group {
  flex-shrink: 0;
  color: var(--muted-foreground);
  font-size: 10px;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}

.palette-empty {
  padding: 22px;
  color: var(--muted-foreground);
  font-size: 12px;
  text-align: center;
}

.palette-footer {
  display: flex;
  height: 34px;
  align-items: center;
  gap: 14px;
  padding: 0 12px;
  border-top: 1px solid var(--border);
  background: var(--sidebar);
  color: var(--muted-foreground);
  font-size: 10px;
}

.palette-footer span {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
</style>
