<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'

interface SegmentedOption {
  value: string
  label: string
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: readonly SegmentedOption[]
    ariaLabel: string
    variant?: 'radio' | 'tab' | 'tabs'
    panelId?: string
    optionIdPrefix?: string
  }>(),
  { variant: 'radio' }
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const optionRefs = ref<HTMLButtonElement[]>([])

const isTab = computed(() => props.variant === 'tab' || props.variant === 'tabs')

const activeIndex = computed(() =>
  props.options.findIndex((option) => option.value === props.modelValue)
)

function optionId(value: string): string | undefined {
  return props.optionIdPrefix ? `${props.optionIdPrefix}-${value}` : undefined
}

function focusOption(index: number): void {
  void nextTick(() => optionRefs.value[index]?.focus())
}

function select(index: number): void {
  const option = props.options[index]
  if (!option) {
    return
  }
  if (option.value !== props.modelValue) {
    emit('update:modelValue', option.value)
  }
}

function onKeydown(event: KeyboardEvent, index: number): void {
  const count = props.options.length
  if (count === 0) {
    return
  }
  let nextIndex: number | null = null
  // Horizontal tabs only move left/right; vertical arrows stay available for page scrolling.
  if (event.key === 'ArrowRight' || (event.key === 'ArrowDown' && !isTab.value)) {
    nextIndex = (index + 1) % count
  } else if (event.key === 'ArrowLeft' || (event.key === 'ArrowUp' && !isTab.value)) {
    nextIndex = (index - 1 + count) % count
  } else if (event.key === 'Home') {
    nextIndex = 0
  } else if (event.key === 'End') {
    nextIndex = count - 1
  }
  if (nextIndex === null) {
    return
  }
  event.preventDefault()
  select(nextIndex)
  focusOption(nextIndex)
}
</script>

<template>
  <div
    class="settings-segmented"
    :role="isTab ? 'tablist' : 'radiogroup'"
    :aria-label="ariaLabel"
  >
    <button
      v-for="(option, index) in options"
      :id="isTab ? optionId(option.value) : undefined"
      :key="option.value"
      ref="optionRefs"
      type="button"
      class="settings-segmented-option"
      :role="isTab ? 'tab' : 'radio'"
      :aria-selected="isTab ? option.value === modelValue : undefined"
      :aria-controls="isTab ? panelId : undefined"
      :aria-checked="isTab ? undefined : option.value === modelValue"
      :tabindex="index === (activeIndex >= 0 ? activeIndex : 0) ? 0 : -1"
      :data-active="option.value === modelValue"
      @click="select(index)"
      @keydown="onKeydown($event, index)"
    >
      {{ option.label }}
    </button>
  </div>
</template>

<style scoped>
.settings-segmented {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: color-mix(in srgb, var(--background) 50%, transparent);
}

.settings-segmented-option {
  height: 24px;
  padding: 0 10px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.settings-segmented-option:hover {
  background: var(--accent);
  color: var(--foreground);
}

.settings-segmented-option[data-active='true'] {
  background: var(--background);
  color: var(--foreground);
  font-weight: 550;
  box-shadow: var(--jt-shadow-low);
}

.settings-segmented-option:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}
</style>
