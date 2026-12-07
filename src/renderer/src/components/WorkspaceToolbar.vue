<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import type { CatalogField } from '@shared/catalog/catalog-types'
import type {
  QueryFilterNode,
  QueryGroupSpec,
  QuerySortSpec
} from '@shared/query-dsl/query-dsl-types'
import { isGroupableField, pickDefaultGroupField } from '../query/group-field-strategy'
import FilterBuilderPopover from './FilterBuilderPopover.vue'
import SortBuilderPopover from './SortBuilderPopover.vue'

const props = defineProps<{
  fields: CatalogField[]
  searchKeyword: string
  filter: QueryFilterNode
  sorts: QuerySortSpec[]
  groups: QueryGroupSpec[]
  hiddenFieldIds: string[]
  loading: boolean
}>()

const emit = defineEmits<{
  'update:searchKeyword': [value: string]
  'update:filter': [filter: QueryFilterNode]
  'update:sorts': [sorts: QuerySortSpec[]]
  'update:groups': [groups: QueryGroupSpec[]]
  'toggle-field': [fieldId: string]
  refresh: []
}>()

const groupVisible = ref(false)
const fieldsVisible = ref(false)
const localSearch = ref(props.searchKeyword)
const fieldSearch = ref('')
let searchTimer: ReturnType<typeof setTimeout> | undefined

function submitSearch(): void {
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = undefined
  }
  emit('update:searchKeyword', localSearch.value)
}

function onSearchInput(): void {
  if (searchTimer) {
    clearTimeout(searchTimer)
  }
  searchTimer = setTimeout(() => {
    searchTimer = undefined
    emit('update:searchKeyword', localSearch.value)
  }, 200)
}

function clearSearch(): void {
  localSearch.value = ''
  submitSearch()
}

onUnmounted(() => {
  if (searchTimer) {
    clearTimeout(searchTimer)
  }
})

const groupableFields = computed(() => props.fields.filter(isGroupableField))
const groupFieldById = computed(
  () => new Map(props.fields.map((field) => [field.fieldId, field]))
)

function groupFieldOptions(group: QueryGroupSpec): Array<{ label: string; value: string }> {
  const usedByOtherRows = new Set(
    props.groups
      .filter((candidate) => candidate.fieldId !== group.fieldId)
      .map((candidate) => candidate.fieldId)
  )
  return groupableFields.value
    .filter((field) => !usedByOtherRows.has(field.fieldId))
    .map((field) => ({ label: field.displayName, value: field.fieldId }))
}

function groupField(group: QueryGroupSpec): CatalogField | undefined {
  return groupFieldById.value.get(group.fieldId)
}

function groupHasUniqueWarning(group: QueryGroupSpec): boolean {
  return groupField(group)?.unique === true
}

function addGroup(): void {
  if (props.groups.length >= 3) {
    return
  }
  const used = new Set(props.groups.map((group) => group.fieldId))
  const field = pickDefaultGroupField(props.fields, used)
  if (field) {
    emit('update:groups', [...props.groups, { fieldId: field.fieldId, direction: 'ASC' }])
  }
}

function removeGroup(fieldId: string): void {
  emit('update:groups', props.groups.filter((group) => group.fieldId !== fieldId))
}

function changeGroupField(currentFieldId: string, nextFieldId: unknown): void {
  const next = String(nextFieldId ?? '')
  if (!next || next === currentFieldId) {
    return
  }
  const usedByOtherRows = new Set(
    props.groups
      .filter((group) => group.fieldId !== currentFieldId)
      .map((group) => group.fieldId)
  )
  if (usedByOtherRows.has(next)) {
    return
  }
  emit(
    'update:groups',
    props.groups.map((group) =>
      group.fieldId === currentFieldId ? { ...group, fieldId: next } : group
    )
  )
}

function updateGroupDirection(fieldId: string, direction: unknown): void {
  emit(
    'update:groups',
    props.groups.map((group) =>
      group.fieldId === fieldId
        ? { ...group, direction: direction === 'DESC' ? 'DESC' : 'ASC' }
        : group
    )
  )
}

function clearGroups(): void {
  emit('update:groups', [])
}

const hiddenCount = computed(() => props.hiddenFieldIds.length)
const visibleFieldCount = computed(() => props.fields.length - hiddenCount.value)

const filteredFields = computed(() => {
  const term = fieldSearch.value.trim().toLowerCase()
  if (!term) {
    return props.fields
  }
  return props.fields.filter((field) => field.displayName.toLowerCase().includes(term))
})

function fieldVisible(field: CatalogField): boolean {
  return !props.hiddenFieldIds.includes(field.fieldId)
}

function toggleField(field: CatalogField): void {
  // Never hide the last visible column.
  if (fieldVisible(field) && visibleFieldCount.value <= 1) {
    return
  }
  emit('toggle-field', field.fieldId)
}

function showAllFields(): void {
  for (const fieldId of props.hiddenFieldIds) {
    emit('toggle-field', fieldId)
  }
  fieldSearch.value = ''
}

function hideNonPrimaryFields(): void {
  const primary = props.fields[0]
  if (!primary) {
    return
  }
  // Always keep the actual first catalog column, restoring it when hidden.
  if (props.hiddenFieldIds.includes(primary.fieldId)) {
    emit('toggle-field', primary.fieldId)
  }
  for (const field of props.fields.slice(1)) {
    if (!props.hiddenFieldIds.includes(field.fieldId)) {
      emit('toggle-field', field.fieldId)
    }
  }
}

const canHideNonPrimary = computed(() => {
  const primary = props.fields[0]
  if (!primary || props.fields.length <= 1) {
    return false
  }
  const primaryVisible = !props.hiddenFieldIds.includes(primary.fieldId)
  const restHidden = props.fields
    .slice(1)
    .every((field) => props.hiddenFieldIds.includes(field.fieldId))
  return !(primaryVisible && restHidden)
})

watch(
  () => props.searchKeyword,
  (value) => {
    if (value !== localSearch.value) {
      localSearch.value = value
    }
  }
)

watch(fieldsVisible, (open) => {
  if (!open) {
    fieldSearch.value = ''
  }
})
</script>

<template>
  <div class="workspace-toolbar">
    <div class="toolbar-search-wrap">
      <span class="search-glyph" aria-hidden="true">⌕</span>
      <input
        v-model="localSearch"
        class="toolbar-search-input"
        type="text"
        placeholder="搜索当前数据表…"
        aria-label="关键字搜索"
        @input="onSearchInput"
        @keydown.enter.prevent="submitSearch"
      />
      <button
        v-if="localSearch.length > 0"
        type="button"
        class="search-clear"
        aria-label="清空搜索"
        @click="clearSearch"
      >
        ×
      </button>
    </div>

    <span class="ghost-divider" aria-hidden="true" />
    <FilterBuilderPopover
      :fields="fields"
      :filter="filter"
      @update="emit('update:filter', $event)"
    />
    <SortBuilderPopover
      :fields="fields"
      :sorts="sorts"
      @update="emit('update:sorts', $event)"
    />

    <a-popover
      v-model:popup-visible="groupVisible"
      trigger="click"
      position="bl"
      :content-style="{ padding: '0' }"
    >
      <button
        type="button"
        class="ghost-tool"
        :class="{ active: groups.length > 0 }"
        aria-label="分组记录"
      >
        分组
        <span v-if="groups.length > 0" class="ghost-count">{{ groups.length }}</span>
      </button>
      <template #content>
        <div class="jt-popover-panel group-panel">
          <header class="jt-popover-header">
            <strong class="jt-popover-title">分组字段</strong>
            <span class="group-limit">最多 3 个</span>
          </header>
          <p v-if="groups.length === 0" class="jt-popover-empty">
            尚未设置分组。建议使用单选、布尔或日期字段。
          </p>
          <div v-else class="group-list">
            <div
              v-for="(group, groupIndex) in groups"
              :key="group.fieldId"
              class="group-row-wrap"
            >
              <div class="group-row">
                <a-select
                  :model-value="group.fieldId"
                  size="mini"
                  :options="groupFieldOptions(group)"
                  class="group-field-select"
                  :aria-label="`第 ${groupIndex + 1} 个分组字段`"
                  @change="(value) => changeGroupField(group.fieldId, value)"
                />
                <div class="jt-segment" role="group" :aria-label="`${groupField(group)?.displayName ?? ''} 分组方向`">
                  <button
                    type="button"
                    class="jt-segment-button"
                    :class="{ active: group.direction !== 'DESC' }"
                    @click="updateGroupDirection(group.fieldId, 'ASC')"
                  >
                    升序
                  </button>
                  <button
                    type="button"
                    class="jt-segment-button"
                    :class="{ active: group.direction === 'DESC' }"
                    @click="updateGroupDirection(group.fieldId, 'DESC')"
                  >
                    降序
                  </button>
                </div>
                <button
                  type="button"
                  class="jt-icon-button"
                  aria-label="移除分组字段"
                  @click="removeGroup(group.fieldId)"
                >
                  ×
                </button>
              </div>
              <p v-if="groupHasUniqueWarning(group)" class="group-warning">
                唯一字段可能导致每条记录单独成组
              </p>
            </div>
          </div>
          <footer class="jt-popover-footer">
            <button
              type="button"
              class="jt-ghost-button"
              :disabled="groups.length >= 3"
              @click="addGroup"
            >
              + 添加分组
            </button>
            <button
              type="button"
              class="jt-ghost-button"
              :disabled="groups.length === 0"
              @click="clearGroups"
            >
              清空
            </button>
            <span class="jt-popover-spacer" />
            <span v-if="groups.length > 0" class="group-limit">{{ groups.length }}/3</span>
          </footer>
        </div>
      </template>
    </a-popover>

    <a-popover
      v-model:popup-visible="fieldsVisible"
      trigger="click"
      position="bl"
      :content-style="{ padding: '0' }"
    >
      <button
        type="button"
        class="ghost-tool"
        :class="{ active: hiddenCount > 0 }"
        aria-label="显示或隐藏列"
      >
        字段
        <span v-if="hiddenCount > 0" class="ghost-count">{{ visibleFieldCount }}/{{ fields.length }}</span>
      </button>
      <template #content>
        <div class="jt-popover-panel fields-panel">
          <header class="jt-popover-header">
            <strong class="jt-popover-title">显示字段</strong>
            <span class="group-limit">{{ visibleFieldCount }}/{{ fields.length }}</span>
          </header>
          <input
            v-model="fieldSearch"
            type="text"
            class="jt-popover-input fields-search-input"
            placeholder="搜索字段…"
            aria-label="搜索字段"
          />
          <div class="fields-list">
            <label
              v-for="field in filteredFields"
              :key="field.fieldId"
              class="field-toggle-row"
              :aria-label="`${fieldVisible(field) ? '隐藏' : '显示'} ${field.displayName}`"
            >
              <input
                type="checkbox"
                :checked="fieldVisible(field)"
                :disabled="fieldVisible(field) && visibleFieldCount <= 1"
                @change="toggleField(field)"
              />
              <span class="field-toggle-name">{{ field.displayName }}</span>
              <span class="field-toggle-type">{{ field.fieldType }}</span>
            </label>
            <p v-if="filteredFields.length === 0" class="jt-popover-empty">
              没有匹配的字段。
            </p>
          </div>
          <footer class="jt-popover-footer">
            <button
              v-if="hiddenCount > 0"
              type="button"
              class="jt-ghost-button"
              @click="showAllFields"
            >
              全部显示
            </button>
            <button
              type="button"
              class="jt-ghost-button"
              :disabled="!canHideNonPrimary"
              @click="hideNonPrimaryFields"
            >
              隐藏非首列
            </button>
            <button type="button" class="jt-ghost-button" @click="showAllFields">
              重置
            </button>
          </footer>
        </div>
      </template>
    </a-popover>

    <span class="toolbar-spacer" />
    <button
      type="button"
      class="ghost-icon"
      :disabled="loading"
      aria-label="刷新当前表"
      title="刷新当前表"
      @click="emit('refresh')"
    >
      ↻
    </button>
  </div>

</template>

<style scoped>
.workspace-toolbar {
  box-sizing: border-box;
  display: flex;
  height: 34px;
  min-height: 34px;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  background: var(--background);
}

.toolbar-search-wrap {
  box-sizing: border-box;
  display: flex;
  width: 210px;
  height: 24px;
  align-items: center;
  gap: 5px;
  padding: 0 7px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: color-mix(in srgb, var(--foreground) 2%, var(--background));
}

.toolbar-search-wrap:focus-within {
  border-color: var(--ring);
}

.search-glyph {
  color: var(--muted-foreground);
  font-size: 12px;
}

.toolbar-search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
}

.toolbar-search-input::placeholder {
  color: var(--muted-foreground);
}

.search-clear {
  width: 16px;
  height: 16px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--muted-foreground);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.search-clear:hover {
  background: var(--accent);
  color: var(--foreground);
}

.toolbar-spacer {
  flex: 1;
}

.group-panel {
  width: 460px;
}

.fields-panel {
  width: 320px;
}

.group-limit {
  color: var(--muted-foreground);
  font-size: 11px;
}

.group-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.group-row-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.group-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 112px 26px;
  align-items: center;
  gap: 6px;
}

.group-warning {
  margin: 0 0 0 2px;
  color: var(--muted-foreground);
  font-size: 10.5px;
}

.fields-search-input {
  width: 100%;
  margin-bottom: 6px;
}

.fields-list {
  display: flex;
  max-height: 264px;
  flex-direction: column;
  gap: 1px;
  overflow-y: auto;
}

.field-toggle-row {
  display: flex;
  height: 28px;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border-radius: var(--jt-radius-sm);
  cursor: pointer;
}

.field-toggle-row:hover {
  background: var(--accent);
}

.field-toggle-row input {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  accent-color: var(--primary);
  cursor: pointer;
}

.field-toggle-name {
  flex: 1;
  overflow: hidden;
  color: var(--foreground);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.field-toggle-type {
  flex-shrink: 0;
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 10px;
}
</style>
