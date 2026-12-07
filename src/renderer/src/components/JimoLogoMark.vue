<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: number
    label?: string
  }>(),
  {
    size: 16
  }
)
</script>

<template>
  <svg
    class="jimo-logo-mark"
    :width="size"
    :height="size"
    viewBox="2 2 32 32"
    fill="currentColor"
    :role="label ? 'img' : undefined"
    :aria-label="label"
    :aria-hidden="label ? undefined : 'true'"
    focusable="false"
  >
    <path
      d="M16.31 3.94h3.38a1.13 1.13 0 0 1 1.13 1.13v3.37a1.12 1.12 0 0 1-1.12 1.12h-3.39a1.12 1.12 0 0 1-1.12-1.12V5.07a1.13 1.13 0 0 1 1.12-1.13Z"
    />
    <path
      d="M23.63 3.94h3.37a1.13 1.13 0 0 1 1.13 1.13v3.37a1.12 1.12 0 0 1-1.13 1.13h-3.38a1.12 1.12 0 0 1-1.12-1.13V5.07a1.13 1.13 0 0 1 1.13-1.13Z"
    />
    <rect x="22.5" y="11.26" width="5.63" height="5.63" rx="1.13" />
    <rect x="7.88" y="18.57" width="5.63" height="5.63" rx="1.13" />
    <rect x="22.5" y="18.57" width="5.63" height="5.63" rx="1.13" />
    <path
      d="M9 25.88h3.38a1.13 1.13 0 0 1 1.12 1.12v3.37a1.13 1.13 0 0 1-1.12 1.13h-1.69a2.81 2.81 0 0 1-2.81-2.82v-1.68a1.13 1.13 0 0 1 1.12-1.12Z"
    />
    <rect x="15.19" y="25.88" width="5.63" height="5.63" rx="1.13" />
    <path
      d="M23.62 25.88h3.38a1.13 1.13 0 0 1 1.12 1.12v1.68a2.81 2.81 0 0 1-2.81 2.82h-1.69a1.13 1.13 0 0 1-1.12-1.13v-3.37a1.13 1.13 0 0 1 1.12-1.12Z"
    />
  </svg>
</template>

<style scoped>
.jimo-logo-mark {
  display: block;
  flex-shrink: 0;
}
</style>
