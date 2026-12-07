<script setup lang="ts">
defineProps<{
  label: string
  description?: string
  rowId?: string
}>()
</script>

<template>
  <div :id="rowId" class="settings-row" data-settings-row>
    <div class="settings-row-copy">
      <span class="settings-label">{{ label }}</span>
      <p v-if="description" class="settings-detail">{{ description }}</p>
    </div>
    <div class="settings-row-control">
      <slot name="control" />
    </div>
  </div>
</template>

<style scoped>
.settings-row {
  display: flex;
  min-height: 44px;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 16px;
  padding-block: 9px;
}

.settings-row-copy {
  display: flex;
  min-width: 0;
  flex: 1 1 128px;
  flex-direction: column;
  gap: 2px;
}

.settings-row-control {
  display: flex;
  max-width: 100%;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
}

.settings-row:focus-within {
  outline: none;
}
</style>
