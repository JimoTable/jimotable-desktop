<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    count: number
    deleting?: boolean
    busy?: boolean
    duplicateDisabledReason?: string | null
  }>(),
  {
    deleting: false,
    busy: false,
    duplicateDisabledReason: null
  }
)

const emit = defineEmits<{
  delete: []
  clear: []
  'batch-edit': []
  duplicate: []
  'export-selected': []
}>()

const busyState = computed(() => props.deleting || props.busy)
const duplicateDisabled = computed(
  () => busyState.value || Boolean(props.duplicateDisabledReason)
)
const duplicateTitle = computed(() => {
  if (props.duplicateDisabledReason) {
    return props.duplicateDisabledReason
  }
  if (busyState.value) {
    return '正在处理，请稍候'
  }
  return '复制所选记录'
})
</script>

<template>
  <div class="selection-bar" role="region" aria-label="已选记录操作">
    <span class="selection-label">已选 {{ count }} 条记录</span>
    <button
      type="button"
      class="ghost-tool"
      aria-label="清除选中记录"
      :disabled="busyState"
      @click="emit('clear')"
    >
      取消选择
    </button>
    <span class="selection-spacer" />
    <button
      type="button"
      class="ghost-tool"
      aria-label="批量编辑所选记录"
      :disabled="busyState"
      @click="emit('batch-edit')"
    >
      批量编辑
    </button>
    <button
      type="button"
      class="ghost-tool"
      aria-label="复制所选记录"
      :title="duplicateTitle"
      :disabled="duplicateDisabled"
      @click="emit('duplicate')"
    >
      复制记录
    </button>
    <button
      type="button"
      class="ghost-tool"
      aria-label="导出所选记录"
      :disabled="busyState"
      @click="emit('export-selected')"
    >
      导出已选
    </button>
    <button
      type="button"
      class="destructive-tool"
      :disabled="busyState"
      aria-label="批量移入回收站"
      @click="emit('delete')"
    >
      {{ deleting ? '处理中…' : '移入回收站' }}
    </button>
  </div>
</template>

<style scoped>
.selection-bar {
  box-sizing: border-box;
  display: flex;
  height: 34px;
  min-height: 34px;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--accent) 55%, var(--background));
}

.selection-label {
  color: var(--foreground);
  font-size: 12px;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
}

.selection-spacer {
  flex: 1;
}

.ghost-tool {
  display: inline-flex;
  height: 24px;
  align-items: center;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.ghost-tool:hover:not(:disabled),
.ghost-tool:focus-visible:not(:disabled) {
  background: var(--accent);
  outline: none;
}

.ghost-tool:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.destructive-tool {
  display: inline-flex;
  height: 24px;
  align-items: center;
  padding: 0 8px;
  border: 1px solid color-mix(in srgb, var(--destructive) 28%, transparent);
  border-radius: 5px;
  background: transparent;
  color: var(--destructive);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.destructive-tool:hover:not(:disabled),
.destructive-tool:focus-visible:not(:disabled) {
  background: color-mix(in srgb, var(--destructive) 10%, transparent);
  outline: none;
}

.destructive-tool:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.ghost-tool:disabled,
.destructive-tool:disabled {
  cursor: default;
  opacity: 0.6;
}
</style>
