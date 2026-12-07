<script setup lang="ts">
defineProps<{
  title?: string
  description?: string
  groupId?: string
}>()
</script>

<template>
  <section class="settings-group" :id="groupId">
    <header v-if="title" class="settings-group-header">
      <div class="settings-group-heading">
        <h3 class="settings-heading">{{ title }}</h3>
        <p v-if="description" class="settings-detail">{{ description }}</p>
      </div>
      <div v-if="$slots.action" class="settings-group-action">
        <slot name="action" />
      </div>
    </header>
    <div class="settings-group-body">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.settings-group {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.settings-group-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  padding-inline: 4px;
}

.settings-group-heading {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.settings-group-action {
  flex-shrink: 0;
}

.settings-group-body {
  padding-inline: 20px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: color-mix(in srgb, var(--card) 50%, var(--background));
  box-shadow: var(--jt-shadow-low);
}

.settings-group-body > [data-settings-row] + [data-settings-row] {
  border-top: 1px solid var(--border);
}

.settings-group-body > [data-settings-group-body] > [data-settings-row] + [data-settings-row] {
  border-top: 1px solid var(--border);
}
</style>
