<script setup lang="ts">
defineProps<{
  count: number
  deleting?: boolean
}>()
const emit = defineEmits<{ delete: []; clear: [] }>()
</script>

<template>
  <div class="selection-bar" role="region" aria-label="已选记录操作">
    <span class="selection-label">已选 {{ count }} 条记录</span>
    <button
      type="button"
      class="ghost-tool"
      aria-label="清除选中记录"
      @click="emit('clear')"
    >
      取消选择
    </button>
    <span class="selection-spacer" />
    <button
      type="button"
      class="destructive-tool"
      :disabled="deleting"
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

.destructive-tool:hover,
.destructive-tool:focus-visible {
  background: color-mix(in srgb, var(--destructive) 10%, transparent);
  outline: none;
}

.destructive-tool:disabled {
  cursor: default;
  opacity: 0.6;
}
</style>
