<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import type {
  BaseRecordSearchMatch,
  BaseRecordSearchOptions,
  BaseRecordSearchResponse,
  CatalogBase,
  CatalogTable,
  NamedView
} from '@shared/catalog/catalog-types'
import { foldAsciiCase } from '@shared/query-dsl/ascii-case-fold'
import { readableJimoErrorMessage } from '../api/jimo-error-message'
import { runtimeApi } from '../api/runtime-transport'
import type { CommandPaletteAction } from '../command-palette/command-palette-actions'
import { splitHighlightSegments } from '../command-palette/highlight-search-segments'

const props = defineProps<{
  visible: boolean
  bases: CatalogBase[]
  tables: CatalogTable[]
  views: NamedView[]
  activeBaseId?: string | null
  activeTableId?: string | null
  searchRecords?: (
    baseId: string,
    keyword: string,
    options?: BaseRecordSearchOptions
  ) => Promise<BaseRecordSearchResponse>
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

const MAX_SEARCH_CACHE_ENTRIES = 20
const SEARCH_DEBOUNCE_MS = 200

const query = ref('')
const selectedIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLElement | null>(null)
const recordItems = ref<BaseRecordSearchMatch[]>([])
const searchLoading = ref(false)
const searchError = ref<string | null>(null)
const searchTruncated = ref(false)
const searchSettled = ref(false)
const isComposing = ref(false)

const searchCache = new Map<string, BaseRecordSearchResponse>()
let searchSeq = 0
let searchTimer: ReturnType<typeof setTimeout> | undefined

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
  { id: 'open-templates', label: '打开模板库', group: '模块', keywords: 'templates starter library 模板库 场景模板 模板', action: { kind: 'open-templates' } },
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

const trimmedQuery = computed(() => query.value.trim())
const activeKeyword = computed(() => trimmedQuery.value)
const showRecordSection = computed(
  () => Boolean(props.activeBaseId) && trimmedQuery.value.length > 0
)
const showOneCharHint = computed(
  () => Boolean(props.activeBaseId) && trimmedQuery.value.length === 1
)
const totalItemCount = computed(() => filteredItems.value.length + recordItems.value.length)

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

function cacheKey(baseId: string, tableId: string | null, keyword: string): string {
  return `${baseId}\0${tableId ?? ''}\0${foldAsciiCase(keyword)}`
}

function readCache(key: string): BaseRecordSearchResponse | undefined {
  const cached = searchCache.get(key)
  if (!cached) {
    return undefined
  }
  searchCache.delete(key)
  searchCache.set(key, cached)
  return cached
}

function writeCache(key: string, response: BaseRecordSearchResponse): void {
  if (searchCache.has(key)) {
    searchCache.delete(key)
  }
  searchCache.set(key, response)
  while (searchCache.size > MAX_SEARCH_CACHE_ENTRIES) {
    const oldest = searchCache.keys().next().value
    if (oldest === undefined) {
      break
    }
    searchCache.delete(oldest)
  }
}

function clearSearchTimer(): void {
  if (searchTimer !== undefined) {
    clearTimeout(searchTimer)
    searchTimer = undefined
  }
}

function resetSearchState(): void {
  recordItems.value = []
  searchLoading.value = false
  searchError.value = null
  searchTruncated.value = false
  searchSettled.value = false
}

function cleanupSearchSession(clearCache: boolean): void {
  searchSeq += 1
  clearSearchTimer()
  resetSearchState()
  if (clearCache) {
    searchCache.clear()
  }
}

function defaultSearchRecords(
  baseId: string,
  keyword: string,
  options?: BaseRecordSearchOptions
): Promise<BaseRecordSearchResponse> {
  return runtimeApi.searchBaseRecords(baseId, keyword, options)
}

function evaluateSearch(): void {
  if (!props.visible) {
    return
  }
  clearSearchTimer()
  const baseId = props.activeBaseId ?? null
  const trimmed = trimmedQuery.value
  if (!baseId || trimmed.length < 2) {
    searchSeq += 1
    resetSearchState()
    return
  }
  const tableId = props.activeTableId ?? null
  const key = cacheKey(baseId, tableId, trimmed)
  const cached = readCache(key)
  if (cached) {
    searchSeq += 1
    searchLoading.value = false
    searchError.value = null
    searchTruncated.value = cached.truncated === true
    searchSettled.value = true
    recordItems.value = cached.items
    return
  }
  const requestToken = (searchSeq += 1)
  recordItems.value = []
  searchError.value = null
  searchTruncated.value = false
  searchSettled.value = false
  searchLoading.value = true
  const keyword = trimmed
  searchTimer = setTimeout(() => {
    searchTimer = undefined
    if (
      requestToken !== searchSeq ||
      !props.visible ||
      (props.activeBaseId ?? null) !== baseId
    ) {
      return
    }
    const searchFn = props.searchRecords ?? defaultSearchRecords
    const options: BaseRecordSearchOptions = {
      limit: 20,
      limitPerTable: 5,
      ...(props.activeTableId ? { preferredTableId: props.activeTableId } : {})
    }
    Promise.resolve()
      .then(() => searchFn(baseId, keyword, options))
      .then((response) => {
        if (
          requestToken !== searchSeq ||
          !props.visible ||
          (props.activeBaseId ?? null) !== baseId
        ) {
          return
        }
        writeCache(key, response)
        searchLoading.value = false
        searchError.value = null
        searchTruncated.value = response.truncated === true
        searchSettled.value = true
        recordItems.value = response.items
      })
      .catch((cause: unknown) => {
        if (
          requestToken !== searchSeq ||
          !props.visible ||
          (props.activeBaseId ?? null) !== baseId
        ) {
          return
        }
        searchLoading.value = false
        searchTruncated.value = false
        searchSettled.value = true
        recordItems.value = []
        const message = readableJimoErrorMessage(cause)
        searchError.value = message.length > 0 ? message : '搜索记录失败'
      })
  }, SEARCH_DEBOUNCE_MS)
}

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      isComposing.value = false
      cleanupSearchSession(true)
      return
    }
    query.value = ''
    selectedIndex.value = 0
    isComposing.value = false
    searchCache.clear()
    cleanupSearchSession(false)
    void nextTick(() => inputRef.value?.focus())
  }
)

watch(
  () => props.activeBaseId,
  () => {
    if (!props.visible) {
      return
    }
    searchCache.clear()
    evaluateSearch()
  }
)

watch(
  () => props.activeTableId,
  () => {
    if (!props.visible) {
      return
    }
    evaluateSearch()
  }
)

watch(query, () => {
  if (!props.visible || isComposing.value) {
    return
  }
  evaluateSearch()
})

watch(filteredItems, (items) => {
  const total = items.length + recordItems.value.length
  if (selectedIndex.value >= total) {
    selectedIndex.value = Math.max(0, total - 1)
  }
})

watch(recordItems, (records) => {
  const total = filteredItems.value.length + records.length
  if (selectedIndex.value >= total) {
    selectedIndex.value = Math.max(0, total - 1)
  }
})

watch(
  selectedIndex,
  (index) => {
    const row = listRef.value?.querySelector<HTMLElement>(`[data-row-index="${index}"]`)
    row?.scrollIntoView?.({ block: 'nearest' })
  },
  { flush: 'post' }
)

onUnmounted(() => {
  cleanupSearchSession(true)
})

function close(): void {
  isComposing.value = false
  cleanupSearchSession(true)
  emit('update:visible', false)
}

function execute(item: PaletteItem | undefined): void {
  if (!item) {
    return
  }
  emit('execute', item.action)
  close()
}

function executeRecord(record: BaseRecordSearchMatch | undefined): void {
  if (!record) {
    return
  }
  emit('execute', { kind: 'open-record', tableId: record.tableId, recordId: record.recordId })
  close()
}

function executeSelected(): void {
  const localItem = filteredItems.value[selectedIndex.value]
  if (localItem) {
    execute(localItem)
    return
  }
  const recordIndex = selectedIndex.value - filteredItems.value.length
  executeRecord(recordItems.value[recordIndex])
}

function onCompositionStart(): void {
  isComposing.value = true
  clearSearchTimer()
  searchSeq += 1
  searchLoading.value = false
}

function onCompositionEnd(): void {
  isComposing.value = false
  if (props.visible) {
    evaluateSearch()
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (isComposing.value || event.isComposing || event.keyCode === 229) {
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    selectedIndex.value = Math.min(
      selectedIndex.value + 1,
      Math.max(0, totalItemCount.value - 1)
    )
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    selectedIndex.value = Math.max(0, selectedIndex.value - 1)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    executeSelected()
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
            placeholder="搜索记录、数据表、视图或命令…"
            aria-label="搜索命令"
            autocomplete="off"
            spellcheck="false"
            @compositionstart="onCompositionStart"
            @compositionend="onCompositionEnd"
          />
          <kbd class="palette-esc">Esc</kbd>
        </div>
        <div ref="listRef" class="palette-list" role="listbox" aria-label="命令列表">
          <button
            v-for="(item, index) in filteredItems"
            :key="item.id"
            type="button"
            class="palette-item"
            :data-command-id="item.id"
            :data-row-index="index"
            :data-selected="index === selectedIndex"
            role="option"
            :aria-selected="index === selectedIndex"
            @mouseenter="selectedIndex = index"
            @click="execute(item)"
          >
            <span class="item-label">{{ item.label }}</span>
            <span class="item-group">{{ item.group }}</span>
          </button>
          <div v-if="filteredItems.length === 0 && !showRecordSection" class="palette-empty">
            没有匹配的命令
          </div>

          <div
            v-if="showRecordSection"
            class="palette-record-section"
            role="group"
            aria-label="匹配记录"
          >
            <div class="palette-section-title">匹配记录</div>
            <div v-if="showOneCharHint" class="palette-search-hint">
              输入至少 2 个字符搜索记录
            </div>
            <div v-else-if="searchLoading" class="palette-search-status" role="status">
              正在搜索记录…
            </div>
            <div v-else-if="searchError" class="palette-search-error" role="alert">
              搜索记录失败：{{ searchError }}
            </div>
            <template v-else>
              <button
                v-for="(record, index) in recordItems"
                :key="`${record.tableId}:${record.recordId}`"
                type="button"
                class="palette-record-item"
                :data-command-id="`record:${record.tableId}:${record.recordId}`"
                :data-record-id="record.recordId"
                :data-row-index="filteredItems.length + index"
                :data-selected="filteredItems.length + index === selectedIndex"
                role="option"
                :aria-selected="filteredItems.length + index === selectedIndex"
                @mouseenter="selectedIndex = filteredItems.length + index"
                @click="executeRecord(record)"
              >
                <span class="record-head">
                  <span class="record-label">
                    <template
                      v-for="(segment, segmentIndex) in splitHighlightSegments(record.recordLabel, activeKeyword)"
                      :key="segmentIndex"
                    >
                      <mark v-if="segment.matched">{{ segment.text }}</mark>
                      <span v-else>{{ segment.text }}</span>
                    </template>
                  </span>
                  <span class="record-table-badge">{{ record.tableName }}</span>
                </span>
                <span class="record-meta">
                  <span class="record-field-name">{{ record.matchedFieldName }}</span>
                  <span v-if="record.matchCount > 1" class="record-more-fields">
                    +{{ record.matchCount - 1 }} 字段
                  </span>
                </span>
                <span class="record-snippet">
                  <template
                    v-for="(segment, segmentIndex) in splitHighlightSegments(record.snippet, activeKeyword)"
                    :key="segmentIndex"
                  >
                    <mark v-if="segment.matched">{{ segment.text }}</mark>
                    <span v-else>{{ segment.text }}</span>
                  </template>
                </span>
              </button>
              <div
                v-if="searchSettled && recordItems.length === 0"
                class="palette-search-status"
              >
                没有匹配的记录
              </div>
              <div v-if="searchTruncated" class="palette-search-truncated">
                仅显示部分匹配，输入更具体关键词可缩小范围
              </div>
            </template>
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

.palette-record-section {
  margin-top: 4px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}

.palette-section-title {
  padding: 2px 9px 4px;
  color: var(--muted-foreground);
  font-size: 10px;
  letter-spacing: 0.04em;
}

.palette-search-hint,
.palette-search-status,
.palette-search-empty {
  padding: 6px 9px;
  color: var(--muted-foreground);
  font-size: 11px;
  line-height: 1.5;
}

.palette-search-error {
  margin: 4px 4px 6px;
  padding: 6px 8px;
  border: 1px solid var(--jt-danger-border);
  border-radius: var(--jt-radius-sm);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
  font-size: 11px;
  line-height: 1.5;
}

.palette-search-truncated {
  padding: 5px 9px 4px;
  color: var(--muted-foreground);
  font-size: 10.5px;
  line-height: 1.5;
}

.palette-record-item {
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 3px;
  padding: 7px 9px;
  border: 0;
  border-radius: var(--jt-radius-md);
  background: transparent;
  color: var(--popover-foreground);
  font-family: var(--jt-font-ui);
  text-align: left;
  cursor: pointer;
}

.palette-record-item:hover {
  background: var(--accent);
}

.palette-record-item[data-selected='true'] {
  background: color-mix(in srgb, var(--primary) 10%, var(--popover));
  box-shadow: inset 2px 0 var(--primary);
  color: var(--popover-foreground);
}

.palette-record-item:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.record-head {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
}

.record-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--popover-foreground);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.record-table-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--muted);
  color: var(--muted-foreground);
  font-size: 10px;
  line-height: 1.5;
}

.record-meta {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
  color: var(--muted-foreground);
  font-size: 10.5px;
}

.record-field-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.record-more-fields {
  flex-shrink: 0;
  color: var(--muted-foreground);
}

.record-snippet {
  overflow: hidden;
  color: var(--muted-foreground);
  font-size: 11.5px;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.record-label mark,
.record-snippet mark {
  padding: 0;
  border-radius: 2px;
  background: color-mix(in srgb, var(--jt-accent) 18%, transparent);
  color: inherit;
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
