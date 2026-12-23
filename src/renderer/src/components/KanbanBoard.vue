<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  MAX_KANBAN_CARD_FIELDS,
  type CatalogField,
  type SelectColor
} from '@shared/catalog/catalog-types'
import type {
  DataRecord,
  ExpandedRelationItem,
  RecordGroupBucket
} from '@shared/query-dsl/query-dsl-types'
import { displayFieldValue, selectOptionLabel } from '../query/field-query-value'
import {
  buildKanbanColumns,
  canQuickCreateInKanbanColumn,
  resolveKanbanTitleField,
  type KanbanColumn
} from '../query/kanban-board-model'

const props = withDefaults(
  defineProps<{
    fields: CatalogField[]
    records: DataRecord[]
    groupBuckets?: RecordGroupBucket[]
    totalCount?: number
    offset?: number
    limit?: number
    groupFieldId?: string | null
    cardFieldIds?: string[]
    hideEmptyColumns?: boolean
    saving?: boolean
    loading?: boolean
    contextKey?: string | null
  }>(),
  {
    groupBuckets: () => [],
    totalCount: 0,
    offset: 0,
    limit: 100,
    groupFieldId: null,
    cardFieldIds: () => [],
    hideEmptyColumns: false,
    saving: false,
    loading: false,
    contextKey: null
  }
)

const emit = defineEmits<{
  'move-card': [
    payload: {
      recordId: string
      fieldId: string
      nextOptionKey: string | null
    }
  ]
  'quick-create-card': [
    payload: {
      fields: Record<string, unknown>
      done?: (ok: boolean) => void
    }
  ]
  'add-record-in-column': [optionKey: string | null]
  'open-record': [record: DataRecord]
  'open-linked-record': [
    payload: {
      targetTableId: string
      targetRecordId: string
      sourceRecord: DataRecord
    }
  ]
  'duplicate-record': [record: DataRecord]
  'delete-record': [record: DataRecord]
  'add-select-field': []
}>()

const singleSelectFields = computed(() =>
  props.fields.filter((field) => field.fieldType === 'single_select')
)

const groupField = computed<CatalogField | null>(() => {
  const groupFieldId = props.groupFieldId
  if (!groupFieldId) {
    return null
  }
  const field = props.fields.find((candidate) => candidate.fieldId === groupFieldId)
  return field && field.fieldType === 'single_select' ? field : null
})

const titleField = computed<CatalogField | null>(() =>
  resolveKanbanTitleField(props.fields, props.groupFieldId)
)

const columns = computed<KanbanColumn[]>(() =>
  buildKanbanColumns({
    fields: props.fields,
    records: props.records,
    groupField: groupField.value,
    groupBuckets: props.groupBuckets,
    hideEmptyColumns: props.hideEmptyColumns,
    totalCount: props.totalCount
  })
)

const cardFields = computed<CatalogField[]>(() => {
  const byId = new Map(props.fields.map((field) => [field.fieldId, field]))
  const seen = new Set<string>()
  const resolved: CatalogField[] = []
  for (const fieldId of props.cardFieldIds) {
    if (
      fieldId === props.groupFieldId ||
      fieldId === titleField.value?.fieldId ||
      seen.has(fieldId)
    ) {
      continue
    }
    const field = byId.get(fieldId)
    if (!field) {
      continue
    }
    seen.add(fieldId)
    resolved.push(field)
    if (resolved.length >= MAX_KANBAN_CARD_FIELDS) {
      break
    }
  }
  return resolved
})

const quickCreateAllowed = computed(() =>
  canQuickCreateInKanbanColumn(
    props.fields,
    props.groupFieldId,
    titleField.value?.fieldId ?? null
  )
)

const showPaginationBanner = computed(() => props.totalCount > props.records.length)

const paginationRangeLabel = computed(() => {
  if (props.records.length === 0) {
    return `共 ${props.totalCount} 条匹配记录，当前页暂无记录；列计数为完整筛选结果总数。`
  }
  const start = props.offset + 1
  const end = props.offset + props.records.length
  return `当前显示第 ${start}–${end} 条，共 ${props.totalCount} 条；列计数为完整筛选结果总数。`
})

const draggingRecordId = ref<string | null>(null)
const draggingSourceKey = ref<string | null | undefined>(undefined)
const dropTargetKey = ref<string | null | undefined>(undefined)
const openMenuRecordId = ref<string | null>(null)
const menuPosition = ref({ top: 0, left: 0 })
const menuMaxHeight = ref<number | null>(null)
const menuElement = ref<HTMLElement | null>(null)
const openMenuRecord = computed<DataRecord | null>(() => {
  const recordId = openMenuRecordId.value
  if (!recordId) {
    return null
  }
  return props.records.find((record) => record.id === recordId) ?? null
})
const CARD_MENU_WIDTH = 176
const CARD_MENU_ESTIMATED_HEIGHT = 220
const CARD_MENU_GAP = 4
const CARD_MENU_VIEWPORT_MARGIN = 8
let menuTriggerElement: HTMLElement | null = null
let menuListenersAttached = false
const inlineCreateKey = ref<string | null | undefined>(undefined)
const quickCreateText = ref('')
const quickCreateError = ref<string | null>(null)
const quickCreateSubmitting = ref(false)
const quickCreateInput = ref<HTMLInputElement | null>(null)
let quickCreateGeneration = 0

function captureQuickCreateInput(element: unknown): void {
  quickCreateInput.value = element instanceof HTMLInputElement ? element : null
}

function captureMenuElement(element: unknown): void {
  menuElement.value = element instanceof HTMLElement ? element : null
}

function resetKanbanInteractionState(): void {
  quickCreateGeneration += 1
  inlineCreateKey.value = undefined
  quickCreateText.value = ''
  quickCreateError.value = null
  quickCreateSubmitting.value = false
  quickCreateInput.value = null
  draggingRecordId.value = null
  draggingSourceKey.value = undefined
  dropTargetKey.value = undefined
  closeCardMenu()
}

watch(
  () => [groupField.value?.fieldId ?? null, props.contextKey ?? null] as const,
  (next, previous) => {
    if (next[0] === previous[0] && next[1] === previous[1]) {
      return
    }
    resetKanbanInteractionState()
  }
)

onBeforeUnmount(() => {
  closeCardMenu()
})

function selectOptions(field: CatalogField) {
  if (field.definition.type !== 'single_select' && field.definition.type !== 'multi_select') {
    return []
  }
  return field.definition.config.options
}

function optionColor(field: CatalogField, optionKey: string): SelectColor {
  return selectOptions(field).find((option) => option.key === optionKey)?.color ?? 'gray'
}

function singleSelectValue(record: DataRecord, field: CatalogField): string {
  const value = record.fields[field.fieldId]
  return typeof value === 'string' && value.length > 0 ? value : ''
}

function multiSelectValues(record: DataRecord, field: CatalogField): string[] {
  const value = record.fields[field.fieldId]
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0)
}

function relationItems(record: DataRecord, field: CatalogField): ExpandedRelationItem[] {
  return record.expandedRelations?.[field.fieldId] ?? []
}

function relationTargetTableId(field: CatalogField): string | null {
  if (field.definition.type !== 'relation') {
    return null
  }
  return field.definition.config.targetTableId
}

function attachmentItems(record: DataRecord, field: CatalogField): Array<{ id: string; name: string }> {
  const value = record.fields[field.fieldId]
  if (!Array.isArray(value)) {
    return []
  }
  return value.flatMap((item) => {
    if (typeof item !== 'object' || item === null) {
      return []
    }
    const candidate = item as { attachmentId?: unknown; fileName?: unknown }
    if (typeof candidate.attachmentId !== 'string' || typeof candidate.fileName !== 'string') {
      return []
    }
    return [{ id: candidate.attachmentId, name: candidate.fileName }]
  })
}

function cardTitle(record: DataRecord): string {
  if (!titleField.value) {
    return record.id
  }
  const display = displayFieldValue(
    titleField.value,
    record.fields[titleField.value.fieldId]
  ).trim()
  return display.length > 0 ? display : record.id
}

function columnKeyOfRecord(record: DataRecord): string | null {
  const field = groupField.value
  if (!field || field.definition.type !== 'single_select') {
    return null
  }
  const value = record.fields[field.fieldId]
  if (typeof value !== 'string' || value.length === 0) {
    return null
  }
  return field.definition.config.options.some((option) => option.key === value) ? value : null
}

function columnCountLabel(column: KanbanColumn): string {
  if (column.pageCount !== column.totalCount) {
    return `${column.pageCount}/${column.totalCount}`
  }
  return String(column.totalCount)
}

function startCardDrag(event: DragEvent, record: DataRecord, column: KanbanColumn): void {
  draggingRecordId.value = record.id
  draggingSourceKey.value = column.optionKey
  openMenuRecordId.value = null
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', record.id)
  }
}

function endCardDrag(): void {
  draggingRecordId.value = null
  draggingSourceKey.value = undefined
  dropTargetKey.value = undefined
}

function canDropInto(column: KanbanColumn): boolean {
  if (draggingRecordId.value === null || draggingSourceKey.value === undefined) {
    return false
  }
  if (draggingSourceKey.value === column.optionKey) {
    return false
  }
  if (column.isUncategorized && groupField.value?.definition.nullable === false) {
    return false
  }
  return true
}

function onColumnDragOver(event: DragEvent, column: KanbanColumn): void {
  if (!canDropInto(column)) {
    return
  }
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move'
  }
  dropTargetKey.value = column.optionKey
}

function onColumnDragLeave(event: DragEvent, column: KanbanColumn): void {
  const related = event.relatedTarget as Node | null
  if (related && (event.currentTarget as HTMLElement | null)?.contains(related)) {
    return
  }
  if (dropTargetKey.value === column.optionKey) {
    dropTargetKey.value = undefined
  }
}

function onColumnDrop(event: DragEvent, column: KanbanColumn): void {
  event.preventDefault()
  if (!canDropInto(column) || !groupField.value || draggingRecordId.value === null) {
    endCardDrag()
    return
  }
  const recordId = draggingRecordId.value
  const fieldId = groupField.value.fieldId
  endCardDrag()
  emit('move-card', {
    recordId,
    fieldId,
    nextOptionKey: column.optionKey
  })
}

const moveTargets = computed<Array<{ optionKey: string | null; label: string }>>(() => {
  const field = groupField.value
  if (!field || field.definition.type !== 'single_select') {
    return []
  }
  const targets: Array<{ optionKey: string | null; label: string }> = []
  if (field.definition.nullable) {
    targets.push({ optionKey: null, label: '未分类' })
  }
  for (const option of field.definition.config.options) {
    targets.push({ optionKey: option.key, label: option.label })
  }
  return targets
})

function moveTargetsFor(record: DataRecord): Array<{ optionKey: string | null; label: string }> {
  const currentKey = columnKeyOfRecord(record)
  return moveTargets.value.filter((target) => target.optionKey !== currentKey)
}

function computeCardMenuLayout(
  trigger: HTMLElement | null,
  menu: HTMLElement | null
): { top: number; left: number; maxHeight: number } {
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  const availableHeight = Math.max(
    0,
    viewportHeight - CARD_MENU_VIEWPORT_MARGIN * 2
  )
  const triggerRect = trigger?.getBoundingClientRect() ?? {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    width: 0,
    height: 0
  }
  const menuRect = menu?.getBoundingClientRect()
  const width =
    menuRect && menuRect.width > 0 ? menuRect.width : CARD_MENU_WIDTH
  const measuredHeight =
    menuRect && menuRect.height > 0 ? menuRect.height : CARD_MENU_ESTIMATED_HEIGHT
  const effectiveHeight = Math.min(measuredHeight, availableHeight)
  const maxLeft = Math.max(
    CARD_MENU_VIEWPORT_MARGIN,
    viewportWidth - width - CARD_MENU_VIEWPORT_MARGIN
  )
  const left = Math.min(
    Math.max(triggerRect.right - width, CARD_MENU_VIEWPORT_MARGIN),
    maxLeft
  )
  let top = triggerRect.bottom + CARD_MENU_GAP
  if (top + effectiveHeight > viewportHeight) {
    top = triggerRect.top - CARD_MENU_GAP - effectiveHeight
  }
  const maxTop = Math.max(
    CARD_MENU_VIEWPORT_MARGIN,
    viewportHeight - effectiveHeight - CARD_MENU_VIEWPORT_MARGIN
  )
  top = Math.min(Math.max(top, CARD_MENU_VIEWPORT_MARGIN), maxTop)
  return { top, left, maxHeight: availableHeight }
}

function menuItems(): HTMLElement[] {
  if (!menuElement.value) {
    return []
  }
  return Array.from(
    menuElement.value.querySelectorAll<HTMLElement>('[role="menuitem"]')
  ).filter(
    (item) =>
      !(item instanceof HTMLButtonElement && item.disabled) &&
      item.getAttribute('aria-disabled') !== 'true'
  )
}

function focusMenuItemAt(index: number): void {
  const items = menuItems()
  if (items.length === 0) {
    return
  }
  const normalized = ((index % items.length) + items.length) % items.length
  items[normalized]?.focus()
}

function handleMenuScroll(event: Event): void {
  if (
    menuElement.value &&
    event.target instanceof Node &&
    menuElement.value.contains(event.target)
  ) {
    return
  }
  closeCardMenu()
}

function handleMenuResize(): void {
  closeCardMenu()
}

function handleMenuOutsideInteraction(event: Event): void {
  if (openMenuRecordId.value === null) {
    return
  }
  const target = event.target
  if (!(target instanceof Node)) {
    closeCardMenu()
    return
  }
  const element = target instanceof Element ? target : target.parentElement
  if (element?.closest('.kanban-card-menu, .kanban-card-menu-button')) {
    return
  }
  closeCardMenu()
}

function handleMenuWindowKeydown(event: KeyboardEvent): void {
  if (openMenuRecordId.value === null || event.isComposing) {
    return
  }
  if (event.key !== 'Escape' && event.key !== 'Tab') {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  closeCardMenu({ restoreFocus: true })
}

function handleMenuKeydown(event: KeyboardEvent): void {
  if (event.isComposing) {
    return
  }
  if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    closeCardMenu({ restoreFocus: true })
    return
  }
  const items = menuItems()
  if (items.length === 0) {
    return
  }
  const activeIndex = items.indexOf(document.activeElement as HTMLElement)
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    focusMenuItemAt(activeIndex < 0 ? 0 : activeIndex + 1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    focusMenuItemAt(activeIndex < 0 ? items.length - 1 : activeIndex - 1)
  } else if (event.key === 'Home') {
    event.preventDefault()
    event.stopPropagation()
    focusMenuItemAt(0)
  } else if (event.key === 'End') {
    event.preventDefault()
    event.stopPropagation()
    focusMenuItemAt(items.length - 1)
  }
}

function attachMenuListeners(): void {
  if (menuListenersAttached) {
    return
  }
  menuListenersAttached = true
  window.addEventListener('scroll', handleMenuScroll, true)
  window.addEventListener('resize', handleMenuResize)
  window.addEventListener('pointerdown', handleMenuOutsideInteraction, true)
  window.addEventListener('click', handleMenuOutsideInteraction, true)
  window.addEventListener('keydown', handleMenuWindowKeydown)
}

function detachMenuListeners(): void {
  if (!menuListenersAttached) {
    return
  }
  menuListenersAttached = false
  window.removeEventListener('scroll', handleMenuScroll, true)
  window.removeEventListener('resize', handleMenuResize)
  window.removeEventListener('pointerdown', handleMenuOutsideInteraction, true)
  window.removeEventListener('click', handleMenuOutsideInteraction, true)
  window.removeEventListener('keydown', handleMenuWindowKeydown)
}

function openCardMenu(record: DataRecord, trigger: HTMLElement | null): void {
  if (openMenuRecordId.value !== null) {
    closeCardMenu()
  }
  menuTriggerElement = trigger
  openMenuRecordId.value = record.id
  const initialLayout = computeCardMenuLayout(trigger, null)
  menuPosition.value = { top: initialLayout.top, left: initialLayout.left }
  menuMaxHeight.value = initialLayout.maxHeight
  attachMenuListeners()
  void nextTick(() => {
    if (openMenuRecordId.value !== record.id) {
      return
    }
    const layout = computeCardMenuLayout(trigger, menuElement.value)
    menuPosition.value = { top: layout.top, left: layout.left }
    menuMaxHeight.value = layout.maxHeight
    focusMenuItemAt(0)
  })
}

function closeCardMenu(options: { restoreFocus?: boolean } = {}): void {
  const trigger = menuTriggerElement
  openMenuRecordId.value = null
  menuMaxHeight.value = null
  menuElement.value = null
  menuTriggerElement = null
  detachMenuListeners()
  if (options.restoreFocus && trigger) {
    trigger.focus()
  }
}

function toggleCardMenu(record: DataRecord, event?: MouseEvent): void {
  if (openMenuRecordId.value === record.id) {
    closeCardMenu()
    return
  }
  const trigger =
    event?.currentTarget instanceof HTMLElement ? event.currentTarget : null
  openCardMenu(record, trigger)
}

function moveCardFromMenu(record: DataRecord, nextOptionKey: string | null): void {
  if (!groupField.value) {
    return
  }
  closeCardMenu()
  emit('move-card', {
    recordId: record.id,
    fieldId: groupField.value.fieldId,
    nextOptionKey
  })
}

function openRecordDetails(record: DataRecord): void {
  closeCardMenu()
  emit('open-record', record)
}

function onCardKeydown(event: KeyboardEvent, record: DataRecord): void {
  if (event.target !== event.currentTarget || event.isComposing) {
    return
  }
  if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') {
    return
  }
  event.preventDefault()
  openRecordDetails(record)
}

function duplicateCardFromMenu(record: DataRecord): void {
  closeCardMenu()
  emit('duplicate-record', record)
}

function deleteCardFromMenu(record: DataRecord): void {
  closeCardMenu()
  emit('delete-record', record)
}

function openLinkedRelation(
  record: DataRecord,
  field: CatalogField,
  targetRecordId: string
): void {
  const targetTableId = relationTargetTableId(field)
  if (!targetTableId) {
    return
  }
  emit('open-linked-record', {
    targetTableId,
    targetRecordId,
    sourceRecord: record
  })
}

function startColumnCreate(column: KanbanColumn): void {
  if (!quickCreateAllowed.value) {
    emit('add-record-in-column', column.optionKey)
    return
  }
  if (quickCreateSubmitting.value) {
    return
  }
  quickCreateGeneration += 1
  inlineCreateKey.value = column.optionKey
  quickCreateText.value = ''
  quickCreateError.value = null
  void nextTick(() => {
    quickCreateInput.value?.focus()
  })
}

function cancelColumnCreate(): void {
  if (quickCreateSubmitting.value) {
    return
  }
  quickCreateGeneration += 1
  inlineCreateKey.value = undefined
  quickCreateText.value = ''
  quickCreateError.value = null
}

function onQuickCreateKeydown(event: KeyboardEvent, column: KanbanColumn): void {
  if (event.isComposing || event.keyCode === 229) {
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    submitColumnCreate(column)
  } else if (event.key === 'Escape') {
    if (quickCreateSubmitting.value) {
      return
    }
    event.preventDefault()
    cancelColumnCreate()
  }
}

function submitColumnCreate(column: KanbanColumn): void {
  if (!groupField.value || !titleField.value || quickCreateSubmitting.value) {
    return
  }
  const text = quickCreateText.value.trim()
  if (text.length === 0) {
    return
  }
  const groupFieldId = groupField.value.fieldId
  const titleFieldId = titleField.value.fieldId
  const optionKey = column.optionKey
  const draftGeneration = quickCreateGeneration
  let settled = false
  quickCreateSubmitting.value = true
  quickCreateError.value = null
  emit('quick-create-card', {
    fields: {
      [titleFieldId]: text,
      [groupFieldId]: optionKey
    },
    done: (ok: boolean) => {
      if (settled) {
        return
      }
      settled = true
      if (draftGeneration !== quickCreateGeneration) {
        return
      }
      quickCreateSubmitting.value = false
      if (ok) {
        quickCreateGeneration += 1
        inlineCreateKey.value = undefined
        quickCreateText.value = ''
        quickCreateError.value = null
      } else {
        quickCreateError.value = '创建失败，草稿已保留，可重试。'
      }
    }
  })
}

</script>

<template>
  <div class="kanban-board" :class="{ loading }">
    <div v-if="showPaginationBanner" class="kanban-pagination-banner" role="status">
      <span class="kanban-banner-dot" aria-hidden="true" />
      <span>{{ paginationRangeLabel }}</span>
    </div>

    <div v-if="singleSelectFields.length === 0" class="kanban-empty-guidance">
      <p class="kanban-empty-title">看板视图需要一个单选字段来分列</p>
      <p class="kanban-empty-description">
        当前数据表还没有单选字段，新建一个（例如「状态」）后即可按选项分列展示卡片。
      </p>
      <button
        type="button"
        class="kanban-empty-action"
        @click="emit('add-select-field')"
      >
        + 新建单选字段
      </button>
    </div>

    <div v-else-if="!groupField" class="kanban-empty-guidance">
      <p class="kanban-empty-title">尚未选择分列字段</p>
      <p class="kanban-empty-description">
        请在工具栏的「看板设置」中选择一个单选字段作为分列依据。
      </p>
    </div>

    <div v-else class="kanban-columns" role="list" aria-label="看板列">
      <section
        v-for="column in columns"
        :key="column.optionKey ?? '__uncategorized__'"
        class="kanban-column"
        :class="{
          'drop-target': dropTargetKey === column.optionKey,
          'uncategorized-column': column.isUncategorized,
          'read-only-lane':
            column.isUncategorized && groupField.definition.nullable === false
        }"
        :data-column-key="column.optionKey ?? ''"
        :data-uncategorized="column.isUncategorized ? 'true' : undefined"
        role="listitem"
        @dragover="onColumnDragOver($event, column)"
        @dragleave="onColumnDragLeave($event, column)"
        @drop="onColumnDrop($event, column)"
      >
        <header class="kanban-column-header">
          <span
            v-if="!column.isUncategorized"
            class="kanban-column-dot"
            :data-color="column.color ?? 'gray'"
            aria-hidden="true"
          />
          <span v-else class="kanban-column-dot uncategorized-dot" aria-hidden="true" />
          <span class="kanban-column-name" :title="column.label">{{ column.label }}</span>
          <span class="kanban-column-count" :title="`本页 ${column.pageCount} / 总计 ${column.totalCount}`">
            {{ columnCountLabel(column) }}
          </span>
        </header>

        <div class="kanban-column-cards">
          <article
            v-for="record in column.records"
            :key="record.id"
            class="kanban-card"
            :class="{ dragging: draggingRecordId === record.id }"
            draggable="true"
            tabindex="0"
            :data-record-id="record.id"
            @click="openRecordDetails(record)"
            @keydown="onCardKeydown($event, record)"
            @dragstart="startCardDrag($event, record, column)"
            @dragend="endCardDrag"
          >
            <div class="kanban-card-header">
              <span class="kanban-card-title" :title="cardTitle(record)">{{ cardTitle(record) }}</span>
              <button
                type="button"
                class="kanban-card-menu-button"
                aria-label="卡片操作"
                aria-haspopup="menu"
                :aria-expanded="openMenuRecordId === record.id"
                @click.stop="toggleCardMenu(record, $event)"
              >
                ⋯
              </button>
            </div>

            <div v-if="cardFields.length > 0" class="kanban-card-fields">
              <div
                v-for="field in cardFields"
                :key="field.fieldId"
                class="kanban-card-field"
                :data-field-id="field.fieldId"
              >
                <span class="kanban-card-field-label" :title="field.displayName">
                  {{ field.displayName }}
                </span>
                <span class="kanban-card-field-value">
                  <template v-if="field.fieldType === 'single_select'">
                    <span
                      v-if="singleSelectValue(record, field)"
                      class="kanban-option-pill"
                      :data-color="optionColor(field, singleSelectValue(record, field))"
                    >
                      <span class="kanban-option-dot" aria-hidden="true" />
                      <span>{{ displayFieldValue(field, record.fields[field.fieldId]) }}</span>
                    </span>
                    <span v-else class="kanban-empty-value">—</span>
                  </template>
                  <template v-else-if="field.fieldType === 'multi_select'">
                    <template v-if="multiSelectValues(record, field).length > 0">
                      <span
                        v-for="item in multiSelectValues(record, field)"
                        :key="item"
                        class="kanban-option-pill"
                        :data-color="optionColor(field, item)"
                      >
                        <span class="kanban-option-dot" aria-hidden="true" />
                        <span>{{ selectOptionLabel(field, item) }}</span>
                      </span>
                    </template>
                    <span v-else class="kanban-empty-value">—</span>
                  </template>
                  <template v-else-if="field.fieldType === 'relation'">
                    <template v-if="relationItems(record, field).length > 0">
                      <button
                        v-for="item in relationItems(record, field)"
                        :key="item.recordId"
                        type="button"
                        class="kanban-relation-chip"
                        :aria-label="`打开关联记录 ${item.label || item.recordId}`"
                        @click.stop="openLinkedRelation(record, field, item.recordId)"
                      >
                        <span aria-hidden="true">◈</span>
                        <span>{{ item.label || item.recordId }}</span>
                      </button>
                    </template>
                    <span
                      v-else-if="displayFieldValue(field, record.fields[field.fieldId])"
                      class="kanban-field-text"
                    >
                      {{ displayFieldValue(field, record.fields[field.fieldId]) }}
                    </span>
                    <span v-else class="kanban-empty-value">—</span>
                  </template>
                  <template v-else-if="field.fieldType === 'attachment'">
                    <template v-if="attachmentItems(record, field).length > 0">
                      <span
                        v-for="item in attachmentItems(record, field).slice(0, 2)"
                        :key="item.id"
                        class="kanban-attachment-chip"
                        :title="item.name"
                      >
                        <span aria-hidden="true">↗</span>
                        <span>{{ item.name }}</span>
                      </span>
                      <span
                        v-if="attachmentItems(record, field).length > 2"
                        class="kanban-empty-value"
                      >
                        +{{ attachmentItems(record, field).length - 2 }}
                      </span>
                    </template>
                    <span v-else class="kanban-empty-value">—</span>
                  </template>
                  <template v-else>
                    <span
                      v-if="displayFieldValue(field, record.fields[field.fieldId])"
                      class="kanban-field-text"
                      :title="displayFieldValue(field, record.fields[field.fieldId])"
                    >
                      {{ displayFieldValue(field, record.fields[field.fieldId]) }}
                    </span>
                    <span v-else class="kanban-empty-value">—</span>
                  </template>
                </span>
              </div>
            </div>

          </article>
        </div>

        <footer class="kanban-column-footer">
          <template v-if="inlineCreateKey === column.optionKey">
            <div class="kanban-quick-input-row">
              <input
                :ref="captureQuickCreateInput"
                v-model="quickCreateText"
                type="text"
                class="kanban-quick-input"
                placeholder="输入标题，回车创建"
                aria-label="新建卡片标题"
                :disabled="quickCreateSubmitting"
                @keydown="onQuickCreateKeydown($event, column)"
              />
              <button
                type="button"
                class="kanban-quick-submit"
                :disabled="quickCreateSubmitting || quickCreateText.trim().length === 0"
                @click="submitColumnCreate(column)"
              >
                添加
              </button>
              <button
                type="button"
                class="kanban-quick-cancel"
                aria-label="取消新建卡片"
                :disabled="quickCreateSubmitting"
                @click="cancelColumnCreate"
              >
                ×
              </button>
            </div>
            <p v-if="quickCreateError" class="kanban-quick-error" role="alert">
              {{ quickCreateError }}
            </p>
          </template>
          <button
            v-else
            type="button"
            class="kanban-add-card"
            :disabled="saving || (column.isUncategorized && groupField.definition.nullable === false)"
            @click="startColumnCreate(column)"
          >
            + 新建卡片
          </button>
        </footer>
      </section>
    </div>

    <Teleport to="body">
      <div
        v-if="openMenuRecord"
        :ref="captureMenuElement"
        class="kanban-card-menu"
        role="menu"
        :style="{
          top: `${menuPosition.top}px`,
          left: `${menuPosition.left}px`,
          maxHeight: menuMaxHeight !== null ? `${menuMaxHeight}px` : undefined,
          overflowY: 'auto'
        }"
        @click.stop
        @keydown="handleMenuKeydown"
      >
        <div class="kanban-menu-label">移动到列</div>
        <button
          v-for="target in moveTargetsFor(openMenuRecord)"
          :key="target.optionKey ?? '__uncategorized__'"
          type="button"
          class="kanban-menu-item"
          role="menuitem"
          :data-target-key="target.optionKey ?? ''"
          @click="moveCardFromMenu(openMenuRecord, target.optionKey)"
        >
          {{ target.label }}
        </button>
        <div class="kanban-menu-divider" role="separator" />
        <button
          type="button"
          class="kanban-menu-item"
          role="menuitem"
          @click="openRecordDetails(openMenuRecord)"
        >
          打开详情
        </button>
        <button
          type="button"
          class="kanban-menu-item"
          role="menuitem"
          @click="duplicateCardFromMenu(openMenuRecord)"
        >
          复制记录
        </button>
        <button
          type="button"
          class="kanban-menu-item danger"
          role="menuitem"
          @click="deleteCardFromMenu(openMenuRecord)"
        >
          移入回收站
        </button>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.kanban-board {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  background: var(--jt-surface);
}

.kanban-board.loading {
  opacity: 0.75;
}

.kanban-pagination-banner {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--jt-border);
  background: color-mix(in srgb, var(--foreground) 3%, var(--jt-surface-subtle));
  color: var(--jt-text-secondary);
  font-size: 11px;
}

.kanban-banner-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--jt-text-muted);
}

.kanban-empty-guidance {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 48px 16px;
  color: var(--jt-text-secondary);
  text-align: center;
}

.kanban-empty-title {
  margin: 0;
  color: var(--jt-text);
  font-size: 13px;
  font-weight: 550;
}

.kanban-empty-description {
  max-width: 360px;
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
}

.kanban-empty-action {
  height: 28px;
  margin-top: 6px;
  padding: 0 12px;
  border: 1px solid var(--jt-border-strong);
  border-radius: var(--jt-radius-md);
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.kanban-empty-action:hover {
  background: var(--accent);
}

.kanban-empty-action:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.kanban-columns {
  display: flex;
  flex: 1;
  min-height: 0;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px 12px;
  overflow-x: auto;
  overflow-y: hidden;
}

.kanban-column {
  display: flex;
  width: 264px;
  max-height: 100%;
  flex-shrink: 0;
  flex-direction: column;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-lg);
  background: color-mix(in srgb, var(--foreground) 2.5%, var(--jt-surface-subtle));
}

.kanban-column.drop-target {
  border-color: var(--ring);
  border-style: dashed;
  background: color-mix(in srgb, var(--theme-accent) 6%, var(--background));
  box-shadow: var(--jt-focus-ring);
}

.kanban-column-header {
  display: flex;
  height: 32px;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  border-bottom: 1px solid var(--jt-border);
}

.kanban-column-dot {
  width: 7px;
  height: 7px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--muted-foreground);
}

.kanban-column-dot[data-color='blue'],
.kanban-column-dot[data-color='cyan'],
.kanban-column-dot[data-color='teal'] {
  background: color-mix(in srgb, var(--callout-note) 55%, var(--muted-foreground));
}

.kanban-column-dot[data-color='green'],
.kanban-column-dot[data-color='lime'] {
  background: color-mix(in srgb, var(--status-success) 55%, var(--muted-foreground));
}

.kanban-column-dot[data-color='amber'],
.kanban-column-dot[data-color='orange'],
.kanban-column-dot[data-color='yellow'] {
  background: color-mix(in srgb, var(--status-warning) 55%, var(--muted-foreground));
}

.kanban-column-dot[data-color='red'],
.kanban-column-dot[data-color='pink'] {
  background: color-mix(in srgb, var(--destructive) 50%, var(--muted-foreground));
}

.kanban-column-dot[data-color='purple'] {
  background: color-mix(in srgb, var(--callout-important) 55%, var(--muted-foreground));
}

.kanban-column-dot.uncategorized-dot {
  background: transparent;
  box-shadow: inset 0 0 0 1px var(--muted-foreground);
}

.kanban-column-name {
  min-width: 0;
  overflow: hidden;
  color: var(--jt-text);
  font-size: 12px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kanban-column-count {
  flex-shrink: 0;
  margin-left: auto;
  padding: 0 6px;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-round);
  color: var(--jt-text-secondary);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  line-height: 18px;
}

.kanban-column-cards {
  display: flex;
  min-height: 16px;
  flex: 1;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  overflow-y: auto;
}

.kanban-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 9px;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-md);
  background: var(--jt-surface-elevated);
  box-shadow: var(--jt-shadow-low);
  cursor: grab;
}

.kanban-card:hover {
  border-color: var(--jt-border-strong);
}

.kanban-card:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.kanban-card.dragging {
  opacity: 0.5;
}

.kanban-card-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}

.kanban-card-title {
  min-width: 0;
  color: var(--jt-text);
  font-size: 12.5px;
  font-weight: 550;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.kanban-card-menu-button {
  display: inline-flex;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.kanban-card-menu-button:hover {
  background: var(--accent);
  color: var(--jt-text);
}

.kanban-card-menu-button:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.kanban-card-fields {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.kanban-card-field {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
}

.kanban-card-field-label {
  width: 58px;
  flex-shrink: 0;
  overflow: hidden;
  color: var(--jt-text-muted);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kanban-card-field-value {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px;
  color: var(--jt-text);
  font-size: 11px;
}

.kanban-field-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kanban-empty-value {
  color: var(--jt-text-muted);
}

.kanban-option-pill {
  display: inline-flex;
  height: 18px;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-round);
  background: color-mix(in srgb, var(--foreground) 4%, var(--background));
  color: var(--foreground);
  font-size: 10.5px;
  white-space: nowrap;
}

.kanban-option-dot {
  width: 5px;
  height: 5px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--muted-foreground);
}

.kanban-option-pill[data-color='blue'] .kanban-option-dot,
.kanban-option-pill[data-color='cyan'] .kanban-option-dot,
.kanban-option-pill[data-color='teal'] .kanban-option-dot {
  background: color-mix(in srgb, var(--callout-note) 55%, var(--muted-foreground));
}

.kanban-option-pill[data-color='green'] .kanban-option-dot,
.kanban-option-pill[data-color='lime'] .kanban-option-dot {
  background: color-mix(in srgb, var(--status-success) 55%, var(--muted-foreground));
}

.kanban-option-pill[data-color='amber'] .kanban-option-dot,
.kanban-option-pill[data-color='orange'] .kanban-option-dot,
.kanban-option-pill[data-color='yellow'] .kanban-option-dot {
  background: color-mix(in srgb, var(--status-warning) 55%, var(--muted-foreground));
}

.kanban-option-pill[data-color='red'] .kanban-option-dot,
.kanban-option-pill[data-color='pink'] .kanban-option-dot {
  background: color-mix(in srgb, var(--destructive) 50%, var(--muted-foreground));
}

.kanban-option-pill[data-color='purple'] .kanban-option-dot {
  background: color-mix(in srgb, var(--callout-important) 55%, var(--muted-foreground));
}

.kanban-relation-chip,
.kanban-attachment-chip {
  display: inline-flex;
  height: 18px;
  align-items: center;
  gap: 3px;
  max-width: 130px;
  padding: 0 5px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--secondary);
  color: var(--secondary-foreground);
  font-family: var(--jt-font-ui);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kanban-relation-chip {
  cursor: pointer;
}

.kanban-relation-chip:hover,
.kanban-relation-chip:focus-visible {
  background: var(--accent);
  outline: none;
}

.kanban-relation-chip:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.kanban-card-menu {
  position: fixed;
  z-index: calc(var(--jt-sticky-overlay) + 10);
  display: flex;
  width: 176px;
  max-height: calc(100vh - 16px);
  flex-direction: column;
  gap: 1px;
  padding: 4px;
  overflow-y: auto;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-md);
  background: var(--popover);
  box-shadow: var(--jt-shadow-medium);
}

.kanban-menu-label {
  padding: 4px 8px 2px;
  color: var(--jt-text-muted);
  font-size: 10px;
}

.kanban-menu-item {
  display: flex;
  height: 26px;
  align-items: center;
  padding: 0 8px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}

.kanban-menu-item:hover,
.kanban-menu-item:focus-visible {
  background: var(--accent);
  outline: none;
}

.kanban-menu-item.danger {
  color: var(--jt-danger);
}

.kanban-menu-divider {
  height: 1px;
  margin: 4px 0;
  background: var(--border);
}

.kanban-column-footer {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px 8px;
  border-top: 1px solid var(--jt-border);
}

.kanban-add-card {
  width: 100%;
  height: 26px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-secondary);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  text-align: left;
  cursor: pointer;
}

.kanban-add-card:hover:not(:disabled) {
  background: var(--accent);
  color: var(--jt-text);
}

.kanban-add-card:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.kanban-add-card:disabled {
  color: var(--jt-text-muted);
  cursor: not-allowed;
  opacity: 0.6;
}

.kanban-quick-input-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.kanban-quick-input {
  min-width: 0;
  height: 26px;
  flex: 1;
  padding: 0 8px;
  border: 1px solid var(--ring);
  border-radius: var(--jt-radius-sm);
  outline: none;
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 11.5px;
}

.kanban-quick-input:focus {
  box-shadow: var(--jt-focus-ring);
}

.kanban-quick-submit,
.kanban-quick-cancel {
  height: 26px;
  flex-shrink: 0;
  padding: 0 8px;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-sm);
  background: var(--jt-surface-subtle);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.kanban-quick-submit:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.kanban-quick-cancel:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.kanban-quick-submit:focus-visible,
.kanban-quick-cancel:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.kanban-quick-error {
  margin: 0;
  color: var(--jt-danger);
  font-size: 10.5px;
}
</style>
