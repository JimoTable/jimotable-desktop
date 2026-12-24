<script setup lang="ts">
import { computed } from 'vue'
import type { WorkspaceChangeOrigin } from '@shared/rpc/workspace-change-event'

const props = defineProps<{
  totalCount: number
  offset: number
  limit: number
  loading: boolean
  hasMore: boolean
  lastSavedAt: string | null
  lastSyncedAt?: string | null
  lastSyncedOrigin?: WorkspaceChangeOrigin | null
  /** Calendar mode keeps sync/saved status but hides grid pagination controls. */
  calendarMode?: boolean
}>()
const emit = defineEmits<{
  previous: []
  next: []
  'update:limit': [limit: number]
}>()

const pageNumber = computed(() => Math.floor(props.offset / props.limit) + 1)
const pageCount = computed(() => Math.max(1, Math.ceil(props.totalCount / props.limit)))
const rangeLabel = computed(() => {
  if (props.totalCount === 0) {
    return '0 条记录'
  }
  const start = props.offset + 1
  const end = Math.min(props.offset + props.limit, props.totalCount)
  return `${start}–${end} / ${props.totalCount} 条`
})
const syncStatusLabel = computed(() => {
  if (!props.lastSyncedAt) {
    return null
  }
  const time = new Date(props.lastSyncedAt).toLocaleTimeString()
  switch (props.lastSyncedOrigin) {
    case 'mcp':
      return `已同步 MCP 变更 ${time}`
    case 'external_sqlite':
      return `已同步外部变更 ${time}`
    case 'lan_api':
      return `已同步局域网变更 ${time}`
    case 'import':
      return `已同步导入变更 ${time}`
    default:
      return null
  }
})
const savedLabel = computed(() => {
  if (syncStatusLabel.value) {
    return syncStatusLabel.value
  }
  if (!props.lastSavedAt) {
    return 'SQLite WAL'
  }
  return `已保存 ${new Date(props.lastSavedAt).toLocaleTimeString()}`
})
const limitOptions = [50, 100, 200, 500]

function updateLimit(event: Event): void {
  const target = event.target as HTMLSelectElement | null
  if (target) {
    emit('update:limit', Number(target.value))
  }
}
</script>

<template>
  <footer class="status-bar">
    <span v-if="!calendarMode" class="status-range">{{ rangeLabel }}</span>
    <span class="status-spacer" />
    <span class="status-saved">{{ savedLabel }}</span>
    <span v-if="!calendarMode" class="status-divider" aria-hidden="true">|</span>
    <select
      v-if="!calendarMode"
      class="limit-select"
      :value="limit"
      aria-label="每页记录数"
      @change="updateLimit"
    >
      <option v-for="value in limitOptions" :key="value" :value="value">
        {{ value }} / 页
      </option>
    </select>
    <span v-if="!calendarMode" class="status-divider" aria-hidden="true">|</span>
    <div v-if="!calendarMode" class="pager" role="group" aria-label="分页">
      <button
        type="button"
        class="page-ghost"
        :disabled="offset === 0 || loading"
        aria-label="上一页"
        @click="emit('previous')"
      >
        ‹
      </button>
      <span class="page-number">{{ pageNumber }} / {{ pageCount }}</span>
      <button
        type="button"
        class="page-ghost"
        :disabled="!hasMore || loading"
        aria-label="下一页"
        @click="emit('next')"
      >
        ›
      </button>
    </div>
  </footer>
</template>

<style scoped>
.status-bar {
  box-sizing: border-box;
  display: flex;
  height: 28px;
  min-height: 28px;
  align-items: center;
  gap: 7px;
  padding: 0 12px;
  border-top: 1px solid var(--border);
  background: var(--background);
  color: var(--muted-foreground);
  font-size: 11px;
  white-space: nowrap;
}

.status-range {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.status-spacer {
  flex: 1;
}

.status-saved {
  overflow: hidden;
  max-width: 180px;
  text-overflow: ellipsis;
}

.status-divider {
  color: var(--border);
}

.limit-select {
  width: auto;
  min-width: 72px;
  max-width: 92px;
  height: 22px;
  padding: 0 4px;
  border: 1px solid transparent;
  border-radius: 4px;
  outline: none;
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.limit-select:hover,
.limit-select:focus-visible {
  border-color: var(--border);
  background: var(--accent);
  color: var(--foreground);
}

.pager {
  display: flex;
  align-items: center;
  gap: 2px;
}

.page-ghost {
  display: inline-flex;
  width: 22px;
  height: 22px;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.page-ghost:hover:not(:disabled),
.page-ghost:focus-visible:not(:disabled) {
  background: var(--accent);
  color: var(--foreground);
  outline: none;
}

.page-ghost:disabled {
  cursor: default;
  opacity: 0.45;
}

.page-number {
  min-width: 46px;
  color: var(--muted-foreground);
  font-variant-numeric: tabular-nums;
  text-align: center;
}
</style>
