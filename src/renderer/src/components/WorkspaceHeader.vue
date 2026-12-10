<script setup lang="ts">
import type { NamedView } from '@shared/catalog/catalog-types'
import ViewTabs from './ViewTabs.vue'

defineProps<{
  baseName: string
  tableName: string
  recordCount: number
  loading: boolean
  views: NamedView[]
  activeViewId: string | null
  activeViewDirty?: boolean
  savingView?: boolean
}>()
const emit = defineEmits<{
  'add-record': []
  'add-field': []
  rename: []
  'select-view': [viewId: string | null]
  'save-view': [displayName: string]
  'delete-view': [viewId: string]
  'update-view': []
  'revert-view': []
  'rename-view': [viewId: string, displayName: string]
  'set-default-view': [viewId: string, isDefault: boolean]
  'open-transfer': []
}>()
</script>

<template>
  <header class="workspace-header">
    <div class="breadcrumb">
      <span class="breadcrumb-base">{{ baseName }}</span>
      <span class="breadcrumb-separator" aria-hidden="true">/</span>
      <button
        type="button"
        class="breadcrumb-table"
        aria-label="重命名当前数据表"
        title="点击重命名"
        @click="emit('rename')"
      >
        {{ tableName }}
      </button>
      <span class="record-count">{{ recordCount }} 条记录</span>
    </div>
    <div class="header-actions">
      <ViewTabs
        compact
        :views="views"
        :active-view-id="activeViewId"
        :active-view-dirty="activeViewDirty"
        :saving-view="savingView"
        @select="(viewId) => emit('select-view', viewId)"
        @save="(name) => emit('save-view', name)"
        @delete="(viewId) => emit('delete-view', viewId)"
        @update="emit('update-view')"
        @revert="emit('revert-view')"
        @rename="(viewId, name) => emit('rename-view', viewId, name)"
        @set-default="(viewId, isDefault) => emit('set-default-view', viewId, isDefault)"
      />
      <span class="action-separator" aria-hidden="true" />
      <a-button
        size="small"
        type="secondary"
        :disabled="loading"
        aria-label="导入或导出当前表"
        @click="emit('open-transfer')"
      >
        导入 / 导出
      </a-button>
      <a-button
        size="small"
        type="secondary"
        :disabled="loading"
        aria-label="新增字段"
        @click="emit('add-field')"
      >
        + 字段
      </a-button>
      <a-button
        size="small"
        type="primary"
        :disabled="loading"
        aria-label="新增记录"
        @click="emit('add-record')"
      >
        + 新建
      </a-button>
    </div>
  </header>
</template>

<style scoped>
.workspace-header {
  box-sizing: border-box;
  display: flex;
  height: var(--jt-workspace-header-height);
  min-height: var(--jt-workspace-header-height);
  align-items: center;
  justify-content: space-between;
  gap: var(--jt-space-3);
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  background: var(--background);
}

.breadcrumb {
  display: flex;
  min-width: 0;
  align-items: baseline;
  gap: 6px;
  font-size: 13px;
}

.breadcrumb-base {
  max-width: 180px;
  overflow: hidden;
  color: var(--muted-foreground);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.breadcrumb-separator {
  color: var(--border);
}

.breadcrumb-table {
  max-width: 320px;
  overflow: hidden;
  border: 0;
  background: transparent;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: text;
}

.breadcrumb-table:hover {
  color: var(--foreground);
}

.breadcrumb-table:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.record-count {
  margin-left: 2px;
  padding: 1px 6px;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--foreground) 4%, var(--background));
  color: var(--muted-foreground);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.header-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
}

.action-separator {
  width: 1px;
  height: 18px;
  margin: 0 2px;
  background: var(--border);
}

.workspace-header :deep(.arco-btn-size-small) {
  height: 26px !important;
  min-height: 26px;
  padding: 0 9px;
  font-size: 12px;
  line-height: 24px;
}

@media (max-width: 1100px) {
  .breadcrumb-base {
    display: none;
  }

  .breadcrumb-separator {
    display: none;
  }
}
</style>
