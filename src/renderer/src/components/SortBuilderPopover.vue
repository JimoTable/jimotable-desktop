<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { CatalogField } from '@shared/catalog/catalog-types'
import type { QuerySortSpec } from '@shared/query-dsl/query-dsl-types'

const props = defineProps<{
  fields: CatalogField[]
  sorts: QuerySortSpec[]
}>()

const emit = defineEmits<{ update: [sorts: QuerySortSpec[]] }>()

const visible = ref(false)
const draft = ref<QuerySortSpec[]>([])

watch(
  () => props.sorts,
  (sorts) => {
    draft.value = sorts.map((sort) => ({ ...sort }))
  },
  { immediate: true, deep: true }
)

watch(visible, (open) => {
  if (open) {
    draft.value = props.sorts.map((sort) => ({ ...sort }))
  }
})

const activeCount = computed(() => props.sorts.length)

function fieldOptionsFor(index: number): Array<{ label: string; value: string }> {
  // Each row excludes fields already used by another row, so duplicate sorts
  // can never be created from the popover.
  const usedByOtherRows = new Set(
    draft.value
      .filter((_sort, current) => current !== index)
      .map((sort) => sort.fieldId)
  )
  return props.fields
    .filter((field) => !usedByOtherRows.has(field.fieldId))
    .map((field) => ({ label: field.displayName, value: field.fieldId }))
}

function commit(next: QuerySortSpec[]): void {
  draft.value = next
  emit('update', next.map((sort) => ({ ...sort })))
}

function addSort(): void {
  if (draft.value.length >= 5 || props.fields.length === 0) {
    return
  }
  const used = new Set(draft.value.map((sort) => sort.fieldId))
  const field = props.fields.find((candidate) => !used.has(candidate.fieldId))
  if (field) {
    commit([...draft.value, { fieldId: field.fieldId, direction: 'ASC' }])
  }
}

function removeSort(index: number): void {
  commit(draft.value.filter((_sort, current) => current !== index))
}

function changeField(index: number, fieldId: unknown): void {
  const next = String(fieldId ?? '')
  if (!next || next === draft.value[index]?.fieldId) {
    return
  }
  const usedByOtherRows = new Set(
    draft.value
      .filter((_sort, current) => current !== index)
      .map((sort) => sort.fieldId)
  )
  if (usedByOtherRows.has(next)) {
    return
  }
  commit(
    draft.value.map((sort, current) => (current === index ? { ...sort, fieldId: next } : sort))
  )
}

function setDirection(index: number, direction: unknown): void {
  commit(
    draft.value.map((sort, current) =>
      current === index
        ? { ...sort, direction: direction === 'DESC' ? 'DESC' : 'ASC' }
        : sort
    )
  )
}

function clearAll(): void {
  commit([])
}
</script>

<template>
  <a-popover
    v-model:popup-visible="visible"
    trigger="click"
    position="bl"
    :content-style="{ padding: '0' }"
  >
    <button
      type="button"
      class="ghost-tool"
      :class="{ active: activeCount > 0 }"
      aria-label="排序记录"
    >
      排序
      <span v-if="activeCount > 0" class="ghost-count">{{ activeCount }}</span>
    </button>
    <template #content>
      <div class="jt-popover-panel sort-panel">
        <header class="jt-popover-header">
          <strong class="jt-popover-title">排序规则</strong>
          <span class="sort-hint">改动即时生效</span>
        </header>
        <p v-if="draft.length === 0" class="jt-popover-empty">尚未设置排序。</p>
        <div v-else class="sort-list">
          <div v-for="(sort, index) in draft" :key="`${sort.fieldId}-${index}`" class="sort-row">
            <a-select
              :model-value="sort.fieldId"
              size="mini"
              :options="fieldOptionsFor(index)"
              class="sort-field-select"
              aria-label="排序字段"
              @change="(value) => changeField(index, value)"
            />
            <div class="jt-segment" role="group" aria-label="排序方向">
              <button
                type="button"
                class="jt-segment-button"
                :class="{ active: sort.direction !== 'DESC' }"
                @click="setDirection(index, 'ASC')"
              >
                升序
              </button>
              <button
                type="button"
                class="jt-segment-button"
                :class="{ active: sort.direction === 'DESC' }"
                @click="setDirection(index, 'DESC')"
              >
                降序
              </button>
            </div>
            <button
              type="button"
              class="jt-icon-button"
              aria-label="移除排序规则"
              @click="removeSort(index)"
            >
              ×
            </button>
          </div>
        </div>
        <footer class="jt-popover-footer">
          <button
            type="button"
            class="jt-ghost-button"
            :disabled="draft.length >= 5"
            @click="addSort"
          >
            + 排序
          </button>
          <button
            type="button"
            class="jt-ghost-button"
            :disabled="draft.length === 0"
            @click="clearAll"
          >
            清空
          </button>
          <span class="jt-popover-spacer" />
          <span class="sort-hint">{{ draft.length }}/5</span>
        </footer>
      </div>
    </template>
  </a-popover>
</template>

<style scoped>
.sort-panel {
  width: 460px;
}

.sort-hint {
  color: var(--muted-foreground);
  font-size: 11px;
}

.sort-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sort-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 112px 26px;
  gap: 6px;
  align-items: center;
}
</style>
