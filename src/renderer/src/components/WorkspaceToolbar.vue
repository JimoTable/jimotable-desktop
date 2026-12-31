<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import {
  MAX_GALLERY_CARD_FIELDS,
  MAX_KANBAN_CARD_FIELDS,
  type CalendarViewConfig,
  type CalendarWeekStartsOn,
  type CatalogField,
  type GalleryCardSize,
  type GalleryCoverFit,
  type GalleryViewConfig,
  type KanbanViewConfig,
  type NamedViewType
} from '@shared/catalog/catalog-types'
import type {
  QueryFilterNode,
  QueryGroupSpec,
  QuerySortSpec
} from '@shared/query-dsl/query-dsl-types'
import { isGroupableField, pickDefaultGroupField } from '../query/group-field-strategy'
import { isCalendarDateField } from '../query/calendar-view-model'
import {
  isGalleryAttachmentField,
  resolveGalleryCardFields,
  resolveGalleryTitleField
} from '../query/gallery-view-model'
import FilterBuilderPopover from './FilterBuilderPopover.vue'
import SortBuilderPopover from './SortBuilderPopover.vue'

const props = withDefaults(
  defineProps<{
    fields: CatalogField[]
    searchKeyword: string
    filter: QueryFilterNode
    sorts: QuerySortSpec[]
    groups: QueryGroupSpec[]
    hiddenFieldIds: string[]
    loading: boolean
    viewType?: NamedViewType
    kanbanConfig?: KanbanViewConfig | null
    calendarConfig?: CalendarViewConfig | null
    galleryConfig?: GalleryViewConfig | null
  }>(),
  {
    viewType: 'grid',
    kanbanConfig: null,
    calendarConfig: null,
    galleryConfig: null
  }
)

const emit = defineEmits<{
  'update:searchKeyword': [value: string]
  'update:filter': [filter: QueryFilterNode]
  'update:sorts': [sorts: QuerySortSpec[]]
  'update:groups': [groups: QueryGroupSpec[]]
  'toggle-field': [fieldId: string]
  'show-all-fields': []
  'reorder-field': [payload: { fieldId: string; targetOrdinal: number }]
  'update:viewType': [viewType: NamedViewType]
  'set-kanban-group-field': [fieldId: string]
  'toggle-kanban-card-field': [fieldId: string]
  'set-kanban-hide-empty-columns': [hide: boolean]
  'set-calendar-date-field': [fieldId: string]
  'set-calendar-color-field': [fieldId: string | null]
  'set-calendar-week-starts-on': [weekStartsOn: CalendarWeekStartsOn]
  'set-gallery-cover-field': [fieldId: string | null]
  'set-gallery-cover-fit': [fit: GalleryCoverFit]
  'set-gallery-card-size': [size: GalleryCardSize]
  'set-gallery-card-fields': [fieldIds: string[]]
  refresh: []
}>()

const groupVisible = ref(false)
const fieldsVisible = ref(false)
const kanbanSettingsVisible = ref(false)
const calendarSettingsVisible = ref(false)
const gallerySettingsVisible = ref(false)
const localSearch = ref(props.searchKeyword)
const fieldSearch = ref('')
const draggedFieldId = ref<string | null>(null)
const fieldDropTarget = ref<{ fieldId: string; side: 'above' | 'below' } | null>(null)
const suppressFieldDrag = ref(false)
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

const isFieldSearchActive = computed(() => fieldSearch.value.trim().length > 0)

function fieldIndex(field: CatalogField): number {
  return props.fields.findIndex((candidate) => candidate.fieldId === field.fieldId)
}

function onFieldRowMouseDown(event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  // Checkbox and order buttons keep their pointer gestures instead of starting a drag.
  suppressFieldDrag.value = Boolean(target?.closest('input, button'))
}

function startFieldDrag(event: DragEvent, field: CatalogField): void {
  if (isFieldSearchActive.value || suppressFieldDrag.value) {
    event.preventDefault()
    return
  }
  draggedFieldId.value = field.fieldId
  fieldDropTarget.value = null
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', field.fieldId)
  }
}

function fieldDropSide(row: HTMLElement | null, clientY: number): 'above' | 'below' {
  const rect = row?.getBoundingClientRect()
  if (!rect || rect.height <= 0) {
    // Detached rows have no layout; the trailing edge still yields the intuitive move.
    return 'below'
  }
  return clientY < rect.top + rect.height / 2 ? 'above' : 'below'
}

function onFieldDragOver(event: DragEvent, field: CatalogField): void {
  if (!draggedFieldId.value || draggedFieldId.value === field.fieldId) {
    return
  }
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move'
  }
  fieldDropTarget.value = {
    fieldId: field.fieldId,
    side: fieldDropSide(event.currentTarget as HTMLElement | null, event.clientY)
  }
}

function onFieldDragLeave(event: DragEvent, field: CatalogField): void {
  const related = event.relatedTarget as Node | null
  if (related && (event.currentTarget as HTMLElement | null)?.contains(related)) {
    return
  }
  if (fieldDropTarget.value?.fieldId === field.fieldId) {
    fieldDropTarget.value = null
  }
}

function onFieldDrop(event: DragEvent, field: CatalogField): void {
  event.preventDefault()
  const draggedId = draggedFieldId.value ?? event.dataTransfer?.getData('text/plain') ?? null
  const side = fieldDropTarget.value?.fieldId === field.fieldId
    ? fieldDropTarget.value.side
    : fieldDropSide(event.currentTarget as HTMLElement | null, event.clientY)
  endFieldDrag()
  if (!draggedId || draggedId === field.fieldId || isFieldSearchActive.value) {
    return
  }
  const fromIndex = props.fields.findIndex(
    (candidate) => candidate.fieldId === draggedId
  )
  const targetIndex = fieldIndex(field)
  if (fromIndex < 0 || targetIndex < 0) {
    return
  }
  let insertIndex = side === 'below' ? targetIndex + 1 : targetIndex
  if (fromIndex < insertIndex) {
    insertIndex -= 1
  }
  const targetOrdinal = Math.min(Math.max(insertIndex, 0), props.fields.length - 1)
  if (targetOrdinal !== fromIndex) {
    emit('reorder-field', { fieldId: draggedId, targetOrdinal })
  }
}

function endFieldDrag(): void {
  draggedFieldId.value = null
  fieldDropTarget.value = null
  suppressFieldDrag.value = false
}

function moveField(field: CatalogField, step: number): void {
  const index = fieldIndex(field)
  const targetOrdinal = index + step
  if (index < 0 || targetOrdinal < 0 || targetOrdinal >= props.fields.length) {
    return
  }
  emit('reorder-field', { fieldId: field.fieldId, targetOrdinal })
}

function showAllFields(): void {
  // One event so the store can refresh configured summaries exactly once.
  emit('show-all-fields')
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

const singleSelectFields = computed(() =>
  props.fields.filter((field) => field.fieldType === 'single_select')
)

const kanbanGroupFieldId = computed(() => props.kanbanConfig?.groupFieldId ?? '')

const kanbanCardFieldIds = computed(() => props.kanbanConfig?.cardFieldIds ?? [])

const kanbanGroupFieldOptions = computed(() =>
  singleSelectFields.value.map((field) => ({
    label: field.displayName,
    value: field.fieldId
  }))
)

const kanbanCardCandidateFields = computed(() =>
  props.fields.filter((field) => field.fieldId !== kanbanGroupFieldId.value)
)

const kanbanHideEmptyColumns = computed(() => props.kanbanConfig?.hideEmptyColumns === true)

const calendarDateFields = computed(() =>
  props.fields.filter((field) => isCalendarDateField(field))
)

const calendarDateFieldId = computed(() => props.calendarConfig?.dateFieldId ?? '')

const calendarColorFieldId = computed(() => props.calendarConfig?.colorFieldId ?? '')

const calendarWeekStartsOn = computed<CalendarWeekStartsOn>(() =>
  props.calendarConfig?.weekStartsOn === 0 ? 0 : 1
)

const calendarDateFieldOptions = computed(() =>
  calendarDateFields.value.map((field) => ({
    label: field.displayName,
    value: field.fieldId
  }))
)

const calendarColorFieldOptions = computed(() => [
  { label: '无配色', value: '' },
  ...singleSelectFields.value.map((field) => ({
    label: field.displayName,
    value: field.fieldId
  }))
])

const galleryAttachmentFields = computed(() =>
  props.fields.filter((field) => isGalleryAttachmentField(field))
)

const galleryCoverFieldId = computed(() => {
  const fieldId = props.galleryConfig?.coverFieldId ?? ''
  return galleryAttachmentFields.value.some((field) => field.fieldId === fieldId)
    ? fieldId
    : ''
})

const galleryCoverFieldOptions = computed(() => [
  { label: '无封面', value: '' },
  ...galleryAttachmentFields.value.map((field) => ({
    label: field.displayName,
    value: field.fieldId
  }))
])

const galleryCoverFit = computed<GalleryCoverFit>(() =>
  props.galleryConfig?.coverFit === 'contain' ? 'contain' : 'cover'
)

const galleryCardSize = computed<GalleryCardSize>(() => {
  const size = props.galleryConfig?.cardSize
  return size === 'compact' || size === 'large' ? size : 'medium'
})

const galleryTitleField = computed(() =>
  resolveGalleryTitleField(props.fields, galleryCoverFieldId.value || null)
)

const galleryCardFieldIds = computed(() =>
  resolveGalleryCardFields(
    props.fields,
    props.galleryConfig ?? null,
    galleryTitleField.value?.fieldId ?? null
  ).map((field) => field.fieldId)
)

const galleryCardCandidateFields = computed(() =>
  props.fields.filter(
    (field) =>
      field.fieldId !== galleryCoverFieldId.value &&
      field.fieldId !== galleryTitleField.value?.fieldId
  )
)

function setViewType(nextType: NamedViewType): void {
  if (props.viewType !== nextType) {
    emit('update:viewType', nextType)
  }
}

function changeKanbanGroupField(value: unknown): void {
  const fieldId = String(value ?? '')
  if (fieldId && fieldId !== kanbanGroupFieldId.value) {
    emit('set-kanban-group-field', fieldId)
  }
}

function toggleKanbanCardField(field: CatalogField): void {
  const checked = kanbanCardFieldIds.value.includes(field.fieldId)
  if (!checked && kanbanCardFieldIds.value.length >= MAX_KANBAN_CARD_FIELDS) {
    return
  }
  emit('toggle-kanban-card-field', field.fieldId)
}

function changeKanbanHideEmptyColumns(event: Event): void {
  const target = event.target as HTMLInputElement | null
  emit('set-kanban-hide-empty-columns', target?.checked === true)
}

function changeCalendarDateField(value: unknown): void {
  const fieldId = String(value ?? '')
  if (fieldId && fieldId !== calendarDateFieldId.value) {
    emit('set-calendar-date-field', fieldId)
  }
}

function changeCalendarColorField(value: unknown): void {
  const fieldId = String(value ?? '')
  if (fieldId !== calendarColorFieldId.value) {
    emit('set-calendar-color-field', fieldId || null)
  }
}

function setCalendarWeekStartsOn(value: CalendarWeekStartsOn): void {
  if (value !== calendarWeekStartsOn.value) {
    emit('set-calendar-week-starts-on', value)
  }
}

function changeGalleryCoverField(value: unknown): void {
  const fieldId = String(value ?? '')
  if (fieldId === galleryCoverFieldId.value) {
    return
  }
  emit('set-gallery-cover-field', fieldId || null)
}

function setGalleryCoverFit(fit: GalleryCoverFit): void {
  if (fit !== galleryCoverFit.value) {
    emit('set-gallery-cover-fit', fit)
  }
}

function setGalleryCardSize(size: GalleryCardSize): void {
  if (size !== galleryCardSize.value) {
    emit('set-gallery-card-size', size)
  }
}

function toggleGalleryCardField(field: CatalogField): void {
  const current = galleryCardFieldIds.value
  const checked = current.includes(field.fieldId)
  if (!checked && current.length >= MAX_GALLERY_CARD_FIELDS) {
    return
  }
  emit(
    'set-gallery-card-fields',
    checked
      ? current.filter((fieldId) => fieldId !== field.fieldId)
      : [...current, field.fieldId]
  )
}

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
    <div class="view-type-switcher" role="radiogroup" aria-label="视图形态">
      <button
        type="button"
        role="radio"
        class="view-type-option"
        :class="{ active: viewType === 'grid' }"
        :aria-checked="viewType === 'grid'"
        data-view-type="grid"
        @click="setViewType('grid')"
      >
        表格
      </button>
      <button
        type="button"
        role="radio"
        class="view-type-option"
        :class="{ active: viewType === 'kanban' }"
        :aria-checked="viewType === 'kanban'"
        data-view-type="kanban"
        @click="setViewType('kanban')"
      >
        看板
      </button>
      <button
        type="button"
        role="radio"
        class="view-type-option"
        :class="{ active: viewType === 'calendar' }"
        :aria-checked="viewType === 'calendar'"
        data-view-type="calendar"
        @click="setViewType('calendar')"
      >
        日历
      </button>
      <button
        type="button"
        role="radio"
        class="view-type-option"
        :class="{ active: viewType === 'gallery' }"
        :aria-checked="viewType === 'gallery'"
        data-view-type="gallery"
        @click="setViewType('gallery')"
      >
        画廊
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
      v-if="viewType === 'grid'"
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
      v-if="viewType === 'grid'"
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
            <div
              v-for="(field, rowIndex) in filteredFields"
              :key="field.fieldId"
              class="field-toggle-row"
              :class="{
                dragging: draggedFieldId === field.fieldId,
                'drop-target-above':
                  fieldDropTarget?.fieldId === field.fieldId &&
                  fieldDropTarget.side === 'above',
                'drop-target-below':
                  fieldDropTarget?.fieldId === field.fieldId &&
                  fieldDropTarget.side === 'below'
              }"
              :data-field-id="field.fieldId"
              :draggable="!isFieldSearchActive"
              @mousedown="onFieldRowMouseDown"
              @dragstart="startFieldDrag($event, field)"
              @dragover="onFieldDragOver($event, field)"
              @dragleave="onFieldDragLeave($event, field)"
              @drop="onFieldDrop($event, field)"
              @dragend="endFieldDrag"
            >
              <span
                v-if="!isFieldSearchActive"
                class="field-drag-grip"
                title="拖拽调序"
                aria-hidden="true"
              >
                ⋮⋮
              </span>
              <label
                class="field-toggle-label"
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
              <span v-if="!isFieldSearchActive" class="field-order-actions">
                <button
                  type="button"
                  class="field-order-button"
                  :disabled="rowIndex === 0"
                  :aria-label="`上移 ${field.displayName}`"
                  title="上移一列"
                  @click.stop="moveField(field, -1)"
                >
                  ↑
                </button>
                <button
                  type="button"
                  class="field-order-button"
                  :disabled="rowIndex === filteredFields.length - 1"
                  :aria-label="`下移 ${field.displayName}`"
                  title="下移一列"
                  @click.stop="moveField(field, 1)"
                >
                  ↓
                </button>
              </span>
            </div>
            <p v-if="isFieldSearchActive" class="fields-reorder-hint">
              清空搜索后可拖拽调序
            </p>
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

    <a-popover
      v-if="viewType === 'kanban'"
      v-model:popup-visible="kanbanSettingsVisible"
      trigger="click"
      position="bl"
      :content-style="{ padding: '0' }"
    >
      <button
        type="button"
        class="ghost-tool"
        :class="{ active: kanbanCardFieldIds.length > 0 || kanbanHideEmptyColumns }"
        aria-label="看板设置"
      >
        看板设置
        <span v-if="kanbanCardFieldIds.length > 0" class="ghost-count">
          {{ kanbanCardFieldIds.length }}
        </span>
      </button>
      <template #content>
        <div class="jt-popover-panel kanban-settings-panel">
          <header class="jt-popover-header">
            <strong class="jt-popover-title">看板设置</strong>
          </header>
          <div class="kanban-settings-section">
            <span class="kanban-settings-label">分列字段</span>
            <p v-if="singleSelectFields.length === 0" class="jt-popover-empty">
              当前数据表没有单选字段，请先新建一个单选字段。
            </p>
            <a-select
              v-else
              :model-value="kanbanGroupFieldId"
              size="mini"
              :options="kanbanGroupFieldOptions"
              class="kanban-group-select"
              aria-label="看板分列字段"
              @change="changeKanbanGroupField"
            />
          </div>
          <div class="kanban-settings-section">
            <div class="kanban-settings-heading">
              <span class="kanban-settings-label">卡片展示字段</span>
              <span class="group-limit">
                {{ kanbanCardFieldIds.length }}/{{ MAX_KANBAN_CARD_FIELDS }}
              </span>
            </div>
            <div class="kanban-card-fields-list">
              <label
                v-for="field in kanbanCardCandidateFields"
                :key="field.fieldId"
                class="kanban-card-field-row"
                :class="{ disabled: !kanbanCardFieldIds.includes(field.fieldId) && kanbanCardFieldIds.length >= MAX_KANBAN_CARD_FIELDS }"
                :data-field-id="field.fieldId"
              >
                <input
                  type="checkbox"
                  :checked="kanbanCardFieldIds.includes(field.fieldId)"
                  :disabled="!kanbanCardFieldIds.includes(field.fieldId) && kanbanCardFieldIds.length >= MAX_KANBAN_CARD_FIELDS"
                  @change="toggleKanbanCardField(field)"
                />
                <span class="field-toggle-name">{{ field.displayName }}</span>
                <span class="field-toggle-type">{{ field.fieldType }}</span>
              </label>
              <p v-if="kanbanCardCandidateFields.length === 0" class="jt-popover-empty">
                没有可展示的字段。
              </p>
            </div>
          </div>
          <div class="kanban-settings-section">
            <label class="kanban-card-field-row">
              <input
                type="checkbox"
                :checked="kanbanHideEmptyColumns"
                aria-label="隐藏空列"
                @change="changeKanbanHideEmptyColumns"
              />
              <span class="field-toggle-name">隐藏空列</span>
            </label>
          </div>
        </div>
      </template>
    </a-popover>

    <a-popover
      v-if="viewType === 'calendar'"
      v-model:popup-visible="calendarSettingsVisible"
      trigger="click"
      position="bl"
      :content-style="{ padding: '0' }"
    >
      <button
        type="button"
        class="ghost-tool"
        :class="{ active: calendarColorFieldId !== '' || calendarWeekStartsOn === 0 }"
        aria-label="日历设置"
      >
        日历设置
      </button>
      <template #content>
        <div class="jt-popover-panel calendar-settings-panel">
          <header class="jt-popover-header">
            <strong class="jt-popover-title">日历设置</strong>
          </header>
          <div class="calendar-settings-section">
            <span class="kanban-settings-label">日期字段</span>
            <p v-if="calendarDateFields.length === 0" class="jt-popover-empty">
              当前数据表没有日期或日期时间字段，请先新建一个日期字段。
            </p>
            <a-select
              v-else
              :model-value="calendarDateFieldId"
              size="mini"
              :options="calendarDateFieldOptions"
              class="calendar-date-select"
              aria-label="日历日期字段"
              @change="changeCalendarDateField"
            />
          </div>
          <div class="calendar-settings-section">
            <span class="kanban-settings-label">配色字段</span>
            <a-select
              :model-value="calendarColorFieldId"
              size="mini"
              :options="calendarColorFieldOptions"
              class="calendar-color-select"
              aria-label="日历配色字段"
              @change="changeCalendarColorField"
            />
          </div>
          <div class="calendar-settings-section">
            <span class="kanban-settings-label">每周起始日</span>
            <div class="jt-segment" role="group" aria-label="每周起始日">
              <button
                type="button"
                class="jt-segment-button calendar-week-start-button"
                :class="{ active: calendarWeekStartsOn === 1 }"
                :aria-pressed="calendarWeekStartsOn === 1"
                @click="setCalendarWeekStartsOn(1)"
              >
                周一
              </button>
              <button
                type="button"
                class="jt-segment-button calendar-week-start-button"
                :class="{ active: calendarWeekStartsOn === 0 }"
                :aria-pressed="calendarWeekStartsOn === 0"
                @click="setCalendarWeekStartsOn(0)"
              >
                周日
              </button>
            </div>
          </div>
        </div>
      </template>
    </a-popover>

    <a-popover
      v-if="viewType === 'gallery'"
      v-model:popup-visible="gallerySettingsVisible"
      trigger="click"
      position="bl"
      :content-style="{ padding: '0' }"
    >
      <button
        type="button"
        class="ghost-tool"
        :class="{
          active:
            galleryCoverFieldId !== '' ||
            galleryCoverFit === 'contain' ||
            galleryCardSize !== 'medium'
        }"
        aria-label="画廊设置"
      >
        画廊设置
      </button>
      <template #content>
        <div class="jt-popover-panel gallery-settings-panel">
          <header class="jt-popover-header">
            <strong class="jt-popover-title">画廊设置</strong>
          </header>
          <div class="gallery-settings-section">
            <span class="kanban-settings-label">封面字段</span>
            <p v-if="galleryAttachmentFields.length === 0" class="jt-popover-empty">
              当前数据表没有附件字段，请先新建附件字段，或保持「无封面」。
            </p>
            <a-select
              v-else
              :model-value="galleryCoverFieldId"
              size="mini"
              :options="galleryCoverFieldOptions"
              class="gallery-cover-select"
              aria-label="画廊封面字段"
              @change="changeGalleryCoverField"
            />
          </div>
          <div v-if="galleryCoverFieldId !== ''" class="gallery-settings-section">
            <span class="kanban-settings-label">裁剪方式</span>
            <div class="jt-segment" role="group" aria-label="封面裁剪方式">
              <button
                type="button"
                class="jt-segment-button gallery-cover-fit-button"
                :class="{ active: galleryCoverFit === 'cover' }"
                :aria-pressed="galleryCoverFit === 'cover'"
                @click="setGalleryCoverFit('cover')"
              >
                铺满
              </button>
              <button
                type="button"
                class="jt-segment-button gallery-cover-fit-button"
                :class="{ active: galleryCoverFit === 'contain' }"
                :aria-pressed="galleryCoverFit === 'contain'"
                @click="setGalleryCoverFit('contain')"
              >
                完整
              </button>
            </div>
          </div>
          <div class="gallery-settings-section">
            <span class="kanban-settings-label">卡片尺寸</span>
            <div class="jt-segment" role="group" aria-label="卡片尺寸">
              <button
                type="button"
                class="jt-segment-button gallery-card-size-button"
                :class="{ active: galleryCardSize === 'compact' }"
                :aria-pressed="galleryCardSize === 'compact'"
                @click="setGalleryCardSize('compact')"
              >
                紧凑
              </button>
              <button
                type="button"
                class="jt-segment-button gallery-card-size-button"
                :class="{ active: galleryCardSize === 'medium' }"
                :aria-pressed="galleryCardSize === 'medium'"
                @click="setGalleryCardSize('medium')"
              >
                适中
              </button>
              <button
                type="button"
                class="jt-segment-button gallery-card-size-button"
                :class="{ active: galleryCardSize === 'large' }"
                :aria-pressed="galleryCardSize === 'large'"
                @click="setGalleryCardSize('large')"
              >
                大卡片
              </button>
            </div>
          </div>
          <div class="gallery-settings-section">
            <div class="kanban-settings-heading">
              <span class="kanban-settings-label">卡片展示字段</span>
              <span class="group-limit">
                {{ galleryCardFieldIds.length }}/{{ MAX_GALLERY_CARD_FIELDS }}
              </span>
            </div>
            <div class="gallery-card-fields-list">
              <label
                v-for="field in galleryCardCandidateFields"
                :key="field.fieldId"
                class="kanban-card-field-row gallery-card-field-row"
                :class="{
                  disabled:
                    !galleryCardFieldIds.includes(field.fieldId) &&
                    galleryCardFieldIds.length >= MAX_GALLERY_CARD_FIELDS
                }"
                :data-field-id="field.fieldId"
              >
                <input
                  type="checkbox"
                  :checked="galleryCardFieldIds.includes(field.fieldId)"
                  :disabled="
                    !galleryCardFieldIds.includes(field.fieldId) &&
                    galleryCardFieldIds.length >= MAX_GALLERY_CARD_FIELDS
                  "
                  @change="toggleGalleryCardField(field)"
                />
                <span class="field-toggle-name">{{ field.displayName }}</span>
                <span class="field-toggle-type">{{ field.fieldType }}</span>
              </label>
              <p v-if="galleryCardCandidateFields.length === 0" class="jt-popover-empty">
                没有可展示的字段。
              </p>
            </div>
          </div>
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
  position: relative;
  display: flex;
  height: 28px;
  align-items: center;
  gap: 6px;
  padding: 0 6px 0 4px;
  border-radius: var(--jt-radius-sm);
  cursor: grab;
}

.field-toggle-row:hover {
  background: var(--accent);
}

.field-toggle-row.dragging {
  opacity: 0.55;
}

.field-toggle-row.drop-target-above::before,
.field-toggle-row.drop-target-below::before {
  position: absolute;
  right: 0;
  left: 0;
  z-index: 1;
  height: 2px;
  background: var(--ring);
  content: '';
  pointer-events: none;
}

.field-toggle-row.drop-target-above::before {
  top: -1px;
}

.field-toggle-row.drop-target-below::before {
  bottom: -1px;
}

.field-drag-grip {
  flex-shrink: 0;
  color: var(--muted-foreground);
  font-size: 10px;
  letter-spacing: -1px;
  line-height: 1;
  cursor: grab;
}

.field-toggle-label {
  display: flex;
  min-width: 0;
  flex: 1;
  height: 100%;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.field-toggle-label input {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  accent-color: var(--primary);
  cursor: pointer;
}

.field-order-actions {
  display: inline-flex;
  flex-shrink: 0;
  gap: 1px;
  opacity: 0;
}

.field-toggle-row:hover .field-order-actions,
.field-toggle-row:focus-within .field-order-actions {
  opacity: 1;
}

.field-order-button {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--muted-foreground);
  font-size: 10px;
  line-height: 1;
  cursor: pointer;
}

.field-order-button:hover:not(:disabled),
.field-order-button:focus-visible:not(:disabled) {
  background: var(--jt-surface-hover);
  color: var(--foreground);
}

.field-order-button:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.field-order-button:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.fields-reorder-hint {
  margin: 4px 2px 0;
  color: var(--muted-foreground);
  font-size: 10.5px;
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

.view-type-switcher {
  display: inline-flex;
  height: 24px;
  flex-shrink: 0;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: color-mix(in srgb, var(--foreground) 3%, var(--background));
}

.view-type-option {
  height: 18px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  line-height: 18px;
  cursor: pointer;
}

.view-type-option:hover {
  color: var(--foreground);
}

.view-type-option.active {
  background: var(--background);
  box-shadow: var(--jt-shadow-low);
  color: var(--foreground);
  font-weight: 550;
}

.view-type-option:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.kanban-settings-panel,
.calendar-settings-panel,
.gallery-settings-panel {
  width: 340px;
}

.kanban-settings-section,
.calendar-settings-section,
.gallery-settings-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
}

.kanban-settings-section + .kanban-settings-section,
.calendar-settings-section + .calendar-settings-section,
.gallery-settings-section + .gallery-settings-section {
  border-top: 1px solid var(--border);
}

.kanban-settings-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.kanban-settings-label {
  color: var(--foreground);
  font-size: 11px;
  font-weight: 550;
}

.kanban-group-select {
  width: 100%;
}

.calendar-date-select,
.calendar-color-select,
.gallery-cover-select {
  width: 100%;
}

.kanban-card-fields-list,
.gallery-card-fields-list {
  display: flex;
  max-height: 240px;
  flex-direction: column;
  gap: 1px;
  overflow-y: auto;
}

.kanban-card-field-row {
  display: flex;
  height: 26px;
  align-items: center;
  gap: 8px;
  padding: 0 4px;
  border-radius: var(--jt-radius-sm);
  cursor: pointer;
}

.kanban-card-field-row:hover {
  background: var(--accent);
}

.kanban-card-field-row.disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.kanban-card-field-row input {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  accent-color: var(--primary);
  cursor: pointer;
}
</style>
