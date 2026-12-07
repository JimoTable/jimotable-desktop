<script setup lang="ts">
import { ref } from 'vue'
import type { NamedView } from '@shared/catalog/catalog-types'

const props = defineProps<{
  views: NamedView[]
  activeViewId: string | null
  compact?: boolean
}>()
const emit = defineEmits<{
  select: [viewId: string | null]
  save: [displayName: string]
  delete: [viewId: string]
}>()

const saveVisible = ref(false)
const draftName = ref('')
const formError = ref<string | null>(null)

function openSave(): void {
  draftName.value = ''
  formError.value = null
  saveVisible.value = true
}

function submitSave(): void {
  const name = draftName.value.trim()
  if (!name) {
    formError.value = '视图名称不能为空'
    return
  }
  if (props.views.length >= 20) {
    formError.value = '最多保存 20 个命名视图'
    return
  }
  saveVisible.value = false
  emit('save', name)
}
</script>

<template>
  <div class="view-tabs" :class="{ compact }" role="tablist" aria-label="数据视图">
    <button
      type="button"
      class="view-tab"
      :class="{ active: activeViewId === null }"
      role="tab"
      :aria-selected="activeViewId === null"
      @click="emit('select', null)"
    >
      默认表格视图
    </button>
    <div v-for="view in views" :key="view.viewId" class="view-tab-group">
      <button
        type="button"
        class="view-tab"
        :class="{ active: activeViewId === view.viewId }"
        role="tab"
        :aria-selected="activeViewId === view.viewId"
        @click="emit('select', view.viewId)"
      >
        {{ view.displayName }}
      </button>
      <button
        type="button"
        class="view-delete"
        :aria-label="`删除视图 ${view.displayName}`"
        title="删除视图"
        @click="emit('delete', view.viewId)"
      >
        ×
      </button>
    </div>
    <button
      type="button"
      class="save-view"
      :title="compact ? '保存当前视图' : undefined"
      aria-label="保存当前视图"
      @click="openSave"
    >
      {{ compact ? '+' : '+ 保存当前视图' }}
    </button>

    <a-modal v-model:visible="saveVisible" title="保存当前视图" :width="420" @ok="submitSave">
      <a-input
        v-model="draftName"
        placeholder="例如：本周待处理"
        aria-label="视图名称"
        @press-enter="submitSave"
      />
      <p v-if="formError" class="form-error">{{ formError }}</p>
    </a-modal>
  </div>
</template>

<style scoped>
.view-tabs.compact {
  min-height: auto;
  padding: 0;
  border-bottom: 0;
  background: transparent;
}

.view-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 34px;
  padding: 0 var(--jt-workspace-inline-padding);
  overflow-x: auto;
  border-bottom: 1px solid var(--jt-border);
  background: var(--jt-surface);
}

.view-tab-group {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.view-tab {
  flex-shrink: 0;
  height: 26px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-secondary);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.view-tab:hover {
  background: var(--jt-surface-hover);
  color: var(--jt-text);
}

.view-tab.active {
  border-color: var(--jt-border);
  background: var(--jt-surface-subtle);
  color: var(--jt-text);
  font-weight: 550;
}

.view-delete {
  width: 20px;
  height: 20px;
  margin-left: -4px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  font-size: 11px;
  cursor: pointer;
}

.view-delete:hover {
  color: var(--jt-danger);
  background: var(--jt-danger-bg);
}

.view-tabs.compact .view-tab {
  height: 22px;
  padding: 0 8px;
}

.view-tabs.compact .save-view {
  width: 22px;
  height: 22px;
  padding: 0;
}

.save-view {
  flex-shrink: 0;
  height: 24px;
  padding: 0 8px;
  border: 1px dashed var(--jt-border-strong);
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.save-view:hover {
  color: var(--jt-accent);
  border-color: var(--jt-accent);
}

.view-tab:focus-visible,
.view-delete:focus-visible,
.save-view:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.form-error {
  margin: 8px 0 0;
  color: var(--jt-danger);
  font-size: 12px;
}
</style>
