<script setup lang="ts">
import UiIcon from '../UiIcon.vue'

defineProps<{
  sectionTitle: string
}>()

const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <header class="settings-header">
    <nav class="settings-breadcrumb" aria-label="设置面包屑">
      <span class="settings-breadcrumb-root">设置</span>
      <span class="settings-breadcrumb-separator" aria-hidden="true">/</span>
      <span class="settings-breadcrumb-current" aria-current="page">{{ sectionTitle }}</span>
    </nav>
    <button
      type="button"
      class="settings-close"
      aria-label="关闭设置"
      title="关闭设置（Esc）"
      @click="emit('close')"
    >
      <UiIcon name="x" :size="15" />
    </button>
  </header>
</template>

<style scoped>
.settings-header {
  box-sizing: border-box;
  display: flex;
  height: var(--jt-settings-header-height);
  flex-shrink: 0;
  align-items: center;
  gap: 12px;
  padding: 0 20px;
  border-bottom: 1px solid var(--border);
}

.settings-breadcrumb {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.settings-breadcrumb-root,
.settings-breadcrumb-separator {
  color: var(--muted-foreground);
}

.settings-breadcrumb-current {
  overflow: hidden;
  color: var(--foreground);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-close {
  display: inline-flex;
  width: 32px;
  height: 32px;
  align-items: center;
  justify-content: center;
  margin-left: auto;
  border: 0;
  border-radius: var(--jt-radius-md);
  background: transparent;
  color: var(--muted-foreground);
  cursor: pointer;
}

.settings-close:hover,
.settings-close:focus-visible {
  background: var(--accent);
  color: var(--foreground);
  outline: none;
}

.settings-close:focus-visible {
  box-shadow: var(--jt-focus-ring);
}
</style>
