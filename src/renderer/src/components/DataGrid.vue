<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type {
  AttachmentItemMetadata,
  CatalogField,
  ColumnSummaryOp,
  SelectColor
} from '@shared/catalog/catalog-types'
import type {
  ColumnSummaryResult,
  DataRecord,
  QueryGroupSpec,
  RecordGroupBucket
} from '@shared/query-dsl/query-dsl-types'
import {
  columnSummaryLabel,
  formatColumnSummaryValue,
  summaryOpsForField
} from '../query/column-summary-format'
import { displayFieldValue } from '../query/field-query-value'

const props = withDefaults(
  defineProps<{
    fields: CatalogField[]
    records: DataRecord[]
    hiddenFieldIds: string[]
    columnWidths: Record<string, number>
    allSelected: boolean
    selectedRecordIds: string[]
    offset: number
    loading: boolean
    groups?: QueryGroupSpec[]
    groupBuckets?: RecordGroupBucket[]
    columnSummaries?: Record<string, ColumnSummaryOp>
    summaryResults?: Record<string, ColumnSummaryResult>
  }>(),
  {
    groups: () => [],
    groupBuckets: () => [],
    columnSummaries: () => ({}),
    summaryResults: () => ({})
  }
)

const emit = defineEmits<{
  'toggle-select': [recordId: string]
  'toggle-all': []
  'update-cell': [payload: { recordId: string; fieldId: string; value: unknown }]
  'open-record': [record: DataRecord]
  'select-record': [record: DataRecord]
  'add-record': []
  'edit-field': [field: CatalogField]
  'delete-field': [field: CatalogField]
  'sort-field': [fieldId: string]
  'hide-field': [fieldId: string]
  'resize-column': [payload: { fieldId: string; width: number }]
  'reorder-field': [payload: { fieldId: string; targetOrdinal: number }]
  'update-column-summary': [
    payload: { fieldId: string; op: ColumnSummaryOp | null }
  ]
}>()

interface EditingCell {
  recordId: string
  fieldId: string
  value: string
  initialValue?: string
  originalValue?: unknown
}

const editing = ref<EditingCell | null>(null)
const editMultiDraft = ref<string[]>([])
const editMultiTouched = ref(false)
const editMultiCleared = ref(false)
const editMultiPopupVisible = ref(false)
const focusedCell = ref<{ recordId: string; fieldId: string } | null>(null)
const gridWrap = ref<HTMLElement | null>(null)
const editingValue = computed({
  get: () => editing.value?.value ?? '',
  set: (value: string) => {
    if (editing.value) {
      editing.value.value = value
    }
  }
})
const resizing = ref<{ fieldId: string; startX: number; startWidth: number } | null>(null)

const visibleFields = computed(() =>
  props.fields.filter((field) => !props.hiddenFieldIds.includes(field.fieldId))
)

type GroupPathSegment = [typeTag: string, value: string]
type GroupPath = GroupPathSegment[]

interface GroupNode {
  segments: GroupPath
  depth: number
  field: CatalogField
  value: unknown
  representative: DataRecord
  records: DataRecord[]
  children: GroupNode[]
  childByKey: Map<string, GroupNode>
  pageCount: number
}

interface GroupHeaderRow {
  kind: 'group'
  /** JSON-serialized tuple path; never delimiter-concatenated. */
  path: string
  depth: number
  field: CatalogField
  label: string
  color?: SelectColor
  pageCount: number
  bucketTotal?: number
  collapsed: boolean
  first: boolean
}

interface RecordDisplayRow {
  kind: 'record'
  record: DataRecord
  pageIndex: number
}

type DisplayRow = GroupHeaderRow | RecordDisplayRow

const collapsedGroupPaths = ref<Set<string>>(new Set())

const groupFields = computed(() =>
  props.groups
    .map((group) => props.fields.find((field) => field.fieldId === group.fieldId))
    .filter((field): field is CatalogField => field !== undefined)
)

// Mirrors GROUP_BUCKET_LIMIT in query-sql-compiler.ts.
const GROUP_BUCKET_LIMIT = 500

function groupPathSegment(value: unknown): GroupPathSegment {
  if (value === null || value === undefined) {
    return ['null', '']
  }
  if (typeof value === 'object') {
    return ['json', JSON.stringify(value)]
  }
  return [typeof value, String(value)]
}

/** Server buckets are full-tuple counts; summing prefixes yields level totals. */
const bucketTotals = computed(() => {
  const totals = new Map<string, number>()
  const fields = groupFields.value
  for (const bucket of props.groupBuckets) {
    const values = Array.isArray(bucket.groupValue) ? bucket.groupValue : [bucket.groupValue]
    const prefix: GroupPath = []
    for (let depth = 0; depth < fields.length; depth += 1) {
      prefix.push(groupPathSegment(values[depth]))
      const key = JSON.stringify(prefix)
      totals.set(key, (totals.get(key) ?? 0) + bucket.count)
    }
  }
  return totals
})

/** A capped bucket set cannot prove a global total; label it as a lower bound. */
const bucketsTruncated = computed(() => props.groupBuckets.length >= GROUP_BUCKET_LIMIT)

function formattingColor(field: CatalogField, value: unknown): SelectColor | undefined {
  if (field.definition.type !== 'single_select') {
    return undefined
  }
  return field.definition.config.options.find((option) => option.key === String(value))?.color
}

function formatGroupValue(
  field: CatalogField,
  value: unknown,
  record: DataRecord | undefined
): { label: string; color?: SelectColor } {
  if (value === null || value === undefined || value === '') {
    return { label: '(空)' }
  }
  if (field.fieldType === 'boolean') {
    return { label: value === true ? '是' : '否' }
  }
  if (field.fieldType === 'single_select' && field.definition.type === 'single_select') {
    const option = field.definition.config.options.find(
      (candidate) => candidate.key === String(value)
    )
    return option
      ? { label: option.label, color: formattingColor(field, value) }
      : { label: String(value) }
  }
  if (field.fieldType === 'relation') {
    // Never surface raw rec_… ids when the query expanded the relation labels.
    const expanded = record?.expandedRelations?.[field.fieldId] ?? []
    const match = expanded.find((item) => item.recordId === String(value))
    return { label: match?.label ?? String(value) }
  }
  return { label: String(value) }
}

const displayRows = computed<DisplayRow[]>(() => {
  const fields = groupFields.value
  const pageIndexById = new Map(props.records.map((record, index) => [record.id, index]))
  if (fields.length === 0) {
    return props.records.map((record, index) => ({
      kind: 'record' as const,
      record,
      pageIndex: index
    }))
  }

  const rootChildren: GroupNode[] = []
  const rootIndex = new Map<string, GroupNode>()
  for (const record of props.records) {
    let siblings = rootChildren
    let index = rootIndex
    let segments: GroupPath = []
    for (let depth = 0; depth < fields.length; depth += 1) {
      const field = fields[depth] as CatalogField
      const value = record.fields[field.fieldId]
      const segment = groupPathSegment(value)
      const nextSegments = [...segments, segment]
      const key = JSON.stringify(segment)
      let node = index.get(key)
      if (!node) {
        node = {
          segments: nextSegments,
          depth,
          field,
          value,
          representative: record,
          records: [],
          children: [],
          childByKey: new Map(),
          pageCount: 0
        }
        siblings.push(node)
        index.set(key, node)
      }
      segments = nextSegments
      node.records.push(record)
      node.pageCount += 1
      siblings = node.children
      index = node.childByKey
    }
  }

  const rows: DisplayRow[] = []
  let firstHeader = true
  const walk = (node: GroupNode): void => {
    const formatted = formatGroupValue(node.field, node.value, node.representative)
    const path = JSON.stringify(node.segments)
    const collapsed = collapsedGroupPaths.value.has(path)
    const bucketTotal = bucketTotals.value.get(path)
    rows.push({
      kind: 'group',
      path,
      depth: node.depth,
      field: node.field,
      label: formatted.label,
      ...(formatted.color ? { color: formatted.color } : {}),
      pageCount: node.pageCount,
      ...(bucketTotal === undefined ? {} : { bucketTotal }),
      collapsed,
      first: firstHeader
    })
    firstHeader = false
    if (collapsed) {
      return
    }
    if (node.depth === fields.length - 1) {
      for (const record of node.records) {
        rows.push({
          kind: 'record',
          record,
          pageIndex: pageIndexById.get(record.id) ?? 0
        })
      }
      return
    }
    for (const child of node.children) {
      walk(child)
    }
  }
  for (const node of rootChildren) {
    walk(node)
  }
  return rows
})

/** Records that currently own rendered cells (collapsed groups are excluded). */
const visibleRecords = computed<DataRecord[]>(() =>
  displayRows.value
    .filter((row): row is RecordDisplayRow => row.kind === 'record')
    .map((row) => row.record)
)

const allGroupPaths = computed(() => {
  const paths: string[] = []
  for (const row of displayRows.value) {
    if (row.kind === 'group') {
      paths.push(row.path)
    }
  }
  return paths
})

const allGroupsCollapsed = computed(
  () =>
    collapsedGroupPaths.value.size > 0 &&
    allGroupPaths.value.every((path) => collapsedGroupPaths.value.has(path))
)

/**
 * Roving tabindex must never point at a cell whose record just disappeared;
 * move it to the nearest still-visible record on the same field.
 */
function repairFocusAfterCollapse(previousRecordIndex = -1): void {
  const focused = focusedCell.value
  if (!focused) {
    return
  }
  const stillVisible =
    visibleRecords.value.some((record) => record.id === focused.recordId) &&
    visibleFields.value.some((field) => field.fieldId === focused.fieldId)
  if (stillVisible) {
    return
  }
  const records = visibleRecords.value
  const field =
    visibleFields.value.find((candidate) => candidate.fieldId === focused.fieldId) ??
    visibleFields.value[0]
  if (records.length === 0 || !field) {
    focusedCell.value = null
    return
  }
  const index =
    previousRecordIndex >= 0 ? Math.min(previousRecordIndex, records.length - 1) : 0
  const record = records[index]
  if (record) {
    focusCell(record.id, field.fieldId)
  }
}

function focusedRecordIndex(): number {
  const focused = focusedCell.value
  return focused
    ? visibleRecords.value.findIndex((record) => record.id === focused.recordId)
    : -1
}

function toggleGroup(path: string): void {
  const previousIndex = focusedRecordIndex()
  const next = new Set(collapsedGroupPaths.value)
  if (next.has(path)) {
    next.delete(path)
  } else {
    next.add(path)
  }
  collapsedGroupPaths.value = next
  repairFocusAfterCollapse(previousIndex)
}

function toggleAllGroups(): void {
  const previousIndex = focusedRecordIndex()
  collapsedGroupPaths.value = allGroupsCollapsed.value
    ? new Set()
    : new Set(allGroupPaths.value)
  repairFocusAfterCollapse(previousIndex)
}

function groupCountLabel(row: GroupHeaderRow): string {
  if (row.bucketTotal === undefined) {
    return `本页 ${row.pageCount} 条`
  }
  if (bucketsTruncated.value) {
    // Capped tuples only prove a lower bound, never a global total.
    return row.bucketTotal > row.pageCount
      ? `本页 ${row.pageCount} / 至少 ${row.bucketTotal} 条`
      : `本页 ${row.pageCount} 条`
  }
  return row.pageCount < row.bucketTotal
    ? `本页 ${row.pageCount} / 共 ${row.bucketTotal} 条`
    : `${row.pageCount} 条`
}

function resetCollapsedGroups(): void {
  if (collapsedGroupPaths.value.size === 0) {
    return
  }
  collapsedGroupPaths.value = new Set()
  repairFocusAfterCollapse()
}

// A new grouping key set, table, or field schema resets every collapsed section.
// Fields are deep-watched so same-id/same-type definition edits (options,
// displayName, etc.) also reset, not just type or id changes.
watch(() => props.groups, resetCollapsedGroups, { deep: true })
watch(() => props.fields, resetCollapsedGroups, { deep: true })


function columnWidth(field: CatalogField): string {
  const width = props.columnWidths[field.fieldId]
  return `${width ?? 160}px`
}

function visibleFieldIndex(field: CatalogField): number {
  return visibleFields.value.findIndex((candidate) => candidate.fieldId === field.fieldId)
}

function summaryOp(field: CatalogField): ColumnSummaryOp | undefined {
  return props.columnSummaries[field.fieldId]
}

function summaryTriggerText(field: CatalogField): string {
  const op = summaryOp(field)
  if (!op) {
    return '计算 ▾'
  }
  const label = columnSummaryLabel(op)
  const result = props.summaryResults[field.fieldId]
  return result && result.op === op
    ? `${label} ${formatColumnSummaryValue(field, result)}`
    : `${label} —`
}

function summaryOptions(
  field: CatalogField
): Array<{ label: string; value: string }> {
  return [
    ...summaryOpsForField(field.fieldType).map((op) => ({
      label: columnSummaryLabel(op),
      value: op as string
    })),
    { label: '不显示', value: '' }
  ]
}

function onSummarySelect(field: CatalogField, key: unknown): void {
  const action = String(key ?? '')
  emit('update-column-summary', {
    fieldId: field.fieldId,
    op: action.length > 0 ? (action as ColumnSummaryOp) : null
  })
}

const draggedFieldId = ref<string | null>(null)
const dropTarget = ref<{ fieldId: string; side: 'left' | 'right' } | null>(null)
// Column resizing and the per-column menu own their pointer gestures, never a drag.
const suppressHeaderDrag = ref(false)

function onHeaderMouseDown(event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  suppressHeaderDrag.value = Boolean(target?.closest('.column-resizer, .field-more'))
}

function dropSideFor(header: HTMLElement | null, clientX: number): 'left' | 'right' {
  const rect = header?.getBoundingClientRect()
  if (!rect || rect.width <= 0) {
    // Detached/jsdom headers have no layout; defaulting to the trailing edge still
    // lets a forward drag produce the intuitive target ordinal.
    return 'right'
  }
  return clientX < rect.left + rect.width / 2 ? 'left' : 'right'
}

function onHeaderDragStart(event: DragEvent, field: CatalogField): void {
  if (suppressHeaderDrag.value) {
    event.preventDefault()
    return
  }
  draggedFieldId.value = field.fieldId
  dropTarget.value = null
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', field.fieldId)
  }
}

function onHeaderDragOver(event: DragEvent, field: CatalogField): void {
  if (!draggedFieldId.value || draggedFieldId.value === field.fieldId) {
    return
  }
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move'
  }
  dropTarget.value = {
    fieldId: field.fieldId,
    side: dropSideFor(event.currentTarget as HTMLElement | null, event.clientX)
  }
}

function onHeaderDragLeave(event: DragEvent, field: CatalogField): void {
  const related = event.relatedTarget as Node | null
  if (related && (event.currentTarget as HTMLElement | null)?.contains(related)) {
    return
  }
  if (dropTarget.value?.fieldId === field.fieldId) {
    dropTarget.value = null
  }
}

function onHeaderDrop(event: DragEvent, field: CatalogField): void {
  event.preventDefault()
  const draggedId = draggedFieldId.value ?? event.dataTransfer?.getData('text/plain') ?? null
  const side = dropTarget.value?.fieldId === field.fieldId
    ? dropTarget.value.side
    : dropSideFor(event.currentTarget as HTMLElement | null, event.clientX)
  dropTarget.value = null
  draggedFieldId.value = null
  if (!draggedId || draggedId === field.fieldId) {
    return
  }
  const fromIndex = props.fields.findIndex((candidate) => candidate.fieldId === draggedId)
  const targetIndex = props.fields.findIndex(
    (candidate) => candidate.fieldId === field.fieldId
  )
  if (fromIndex < 0 || targetIndex < 0) {
    return
  }
  let insertIndex = side === 'right' ? targetIndex + 1 : targetIndex
  if (fromIndex < insertIndex) {
    insertIndex -= 1
  }
  const targetOrdinal = Math.min(
    Math.max(insertIndex, 0),
    props.fields.length - 1
  )
  if (targetOrdinal !== fromIndex) {
    emit('reorder-field', { fieldId: draggedId, targetOrdinal })
  }
}

function endHeaderDrag(): void {
  draggedFieldId.value = null
  dropTarget.value = null
  suppressHeaderDrag.value = false
}

function moveFieldByVisibleStep(field: CatalogField, step: number): void {
  const index = visibleFieldIndex(field)
  const neighbor = visibleFields.value[index + step]
  if (!neighbor) {
    return
  }
  const targetOrdinal = props.fields.findIndex(
    (candidate) => candidate.fieldId === neighbor.fieldId
  )
  if (targetOrdinal < 0) {
    return
  }
  emit('reorder-field', { fieldId: field.fieldId, targetOrdinal })
}

function handleFieldMenu(field: CatalogField, key: unknown): void {
  const action = String(key ?? '')
  if (action === 'edit') {
    emit('edit-field', field)
  } else if (action === 'delete') {
    emit('delete-field', field)
  } else if (action === 'hide') {
    emit('hide-field', field.fieldId)
  } else if (action === 'move-left') {
    moveFieldByVisibleStep(field, -1)
  } else if (action === 'move-right') {
    moveFieldByVisibleStep(field, 1)
  } else {
    emit('sort-field', field.fieldId)
  }
}

function onRowClick(record: DataRecord, event: MouseEvent): void {
  if (event.detail > 1) {
    return
  }
  const target = event.target as HTMLElement | null
  if (target?.closest('button, input, label, .arco-switch, .arco-select')) {
    return
  }
  emit('select-record', record)
}

function isEditing(record: DataRecord, field: CatalogField): boolean {
  return editing.value?.recordId === record.id && editing.value?.fieldId === field.fieldId
}

function toDateTimeInput(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    return ''
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}`
}

function startEdit(record: DataRecord, field: CatalogField): void {
  if (field.fieldType === 'boolean') {
    return
  }
  if (
    field.fieldType === 'relation' ||
    field.fieldType === 'attachment' ||
    field.fieldType === 'json' ||
    field.fieldType === 'long_text'
  ) {
    emit('open-record', record)
    return
  }
  const value = record.fields[field.fieldId]
  const rawValue =
    value === null || value === undefined
      ? ''
      : field.fieldType === 'datetime'
        ? toDateTimeInput(value)
        : Array.isArray(value)
          ? value.join(', ')
          : typeof value === 'object'
            ? JSON.stringify(value)
            : String(value)
  editMultiDraft.value =
    field.fieldType === 'multi_select' && Array.isArray(value) ? [...value] : []
  editMultiTouched.value = false
  editMultiCleared.value = false
  editMultiPopupVisible.value = false
  editing.value = {
    recordId: record.id,
    fieldId: field.fieldId,
    value: rawValue,
    initialValue: rawValue,
    originalValue: value
  }
  focusedCell.value = { recordId: record.id, fieldId: field.fieldId }
  void nextTick(() => {
    gridWrap.value
      ?.querySelector<HTMLInputElement>(
        `.data-cell[data-record-id="${attributeSelectorValue(record.id)}"][data-field-id="${attributeSelectorValue(field.fieldId)}"] .cell-input`
      )
      ?.focus()
  })
}

function attributeSelectorValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function cellElement(recordId: string, fieldId: string): HTMLElement | null {
  return (
    gridWrap.value?.querySelector<HTMLElement>(
      `.data-cell[data-record-id="${attributeSelectorValue(recordId)}"][data-field-id="${attributeSelectorValue(fieldId)}"]`
    ) ?? null
  )
}

function focusCell(recordId: string, fieldId: string): void {
  focusedCell.value = { recordId, fieldId }
  void nextTick(() => {
    cellElement(recordId, fieldId)?.focus()
  })
}

function cellTabIndex(recordId: string, fieldId: string): number {
  const firstRecord = visibleRecords.value[0]
  const firstField = visibleFields.value[0]
  if (!focusedCell.value) {
    return firstRecord?.id === recordId && firstField?.fieldId === fieldId ? 0 : -1
  }
  const focusedExists =
    visibleRecords.value.some((record) => record.id === focusedCell.value?.recordId) &&
    visibleFields.value.some((field) => field.fieldId === focusedCell.value?.fieldId)
  if (!focusedExists) {
    return firstRecord?.id === recordId && firstField?.fieldId === fieldId ? 0 : -1
  }
  return focusedCell.value.recordId === recordId && focusedCell.value.fieldId === fieldId ? 0 : -1
}

function onCellFocus(recordId: string, fieldId: string): void {
  focusedCell.value = { recordId, fieldId }
}

function onCellKeydown(
  event: KeyboardEvent,
  record: DataRecord,
  field: CatalogField
): void {
  if (event.key === 'Escape' && editing.value) {
    event.preventDefault()
    cancelEdit()
    return
  }
  if (event.target !== event.currentTarget || editing.value) {
    return
  }
  if (event.key === ' ' || event.key === 'Space' || event.code === 'Space') {
    event.preventDefault()
    emit('open-record', record)
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    startEdit(record, field)
    return
  }
  const rowIndex = visibleRecords.value.findIndex((candidate) => candidate.id === record.id)
  const fieldIndex = visibleFields.value.findIndex((candidate) => candidate.fieldId === field.fieldId)
  if (rowIndex < 0 || fieldIndex < 0) {
    return
  }
  let nextRow = rowIndex
  let nextField = fieldIndex
  if (event.key === 'ArrowUp') {
    nextRow -= 1
  } else if (event.key === 'ArrowDown') {
    nextRow += 1
  } else if (event.key === 'ArrowLeft') {
    nextField -= 1
  } else if (event.key === 'ArrowRight') {
    nextField += 1
  } else {
    return
  }
  event.preventDefault()
  const targetRecord = visibleRecords.value[nextRow]
  const targetField = visibleFields.value[nextField]
  if (targetRecord && targetField) {
    focusCell(targetRecord.id, targetField.fieldId)
  }
}

function resizeByKeyboard(field: CatalogField, delta: number): void {
  const width = props.columnWidths[field.fieldId] ?? 160
  emit('resize-column', { fieldId: field.fieldId, width: Math.max(88, width + delta) })
}

function onResizerKeydown(event: KeyboardEvent, field: CatalogField): void {
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    resizeByKeyboard(field, -16)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    resizeByKeyboard(field, 16)
  }
}

function resetMultiState(): void {
  editMultiDraft.value = []
  editMultiTouched.value = false
  editMultiCleared.value = false
  editMultiPopupVisible.value = false
}

function cancelEdit(): void {
  editing.value = null
  resetMultiState()
}

function onEditingKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    commitEdit()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelEdit()
  }
}

function commitValue(field: CatalogField, recordId: string, value: unknown): void {
  emit('update-cell', { recordId, fieldId: field.fieldId, value })
  editing.value = null
  resetMultiState()
}

function commitSingleSelect(field: CatalogField, value: unknown): void {
  const active = editing.value
  if (!active) return
  const next = value === null || value === undefined || value === '' ? null : String(value)
  commitValue(field, active.recordId, next)
}

function activeField(): CatalogField | undefined {
  const active = editing.value
  return active
    ? props.fields.find((candidate) => candidate.fieldId === active.fieldId)
    : undefined
}

function commitMulti(): void {
  const active = editing.value
  const field = activeField()
  if (!active || !field) {
    cancelEdit()
    return
  }
  if (!editMultiTouched.value) {
    cancelEdit()
    return
  }
  const value =
    editMultiCleared.value && field.definition.nullable ? null : [...editMultiDraft.value]
  commitValue(field, active.recordId, value)
}

function onMultiChange(value: unknown): void {
  editMultiDraft.value = Array.isArray(value) ? value : []
  editMultiTouched.value = true
  editMultiCleared.value = false
  if (!editMultiPopupVisible.value) {
    if (editMultiDraft.value.length > 0) {
      commitMulti()
    } else {
      // Arco may emit change([]) immediately before clear for the nullable clear button.
      queueMicrotask(() => {
        if (editing.value && !editMultiCleared.value) {
          commitMulti()
        }
      })
    }
  }
}

function onMultiClear(): void {
  editMultiDraft.value = []
  editMultiTouched.value = true
  editMultiCleared.value = true
  commitMulti()
}

function onMultiPopupVisibleChange(visible: boolean): void {
  editMultiPopupVisible.value = visible
  if (!visible) {
    commitMulti()
  }
}

function commitEdit(): void {
  const active = editing.value
  if (!active) {
    return
  }
  const field = props.fields.find((candidate) => candidate.fieldId === active.fieldId)
  if (!field) {
    editing.value = null
    return
  }
  const raw = active.value.trim()
  try {
    let value: unknown = raw
    if (raw.length === 0 && field.definition.nullable) {
      value = null
    } else if (field.fieldType === 'integer') {
      value = raw.length === 0 ? null : Number(raw)
      if (value !== null && !Number.isSafeInteger(value)) {
        throw new Error('请输入整数')
      }
    } else if (field.fieldType === 'decimal') {
      value = raw.length === 0 ? null : Number(raw)
      if (value !== null && !Number.isFinite(value)) {
        throw new Error('请输入数字')
      }
    } else if (field.fieldType === 'boolean') {
      value = raw === 'true'
    } else if (field.fieldType === 'date') {
      value = raw.length === 0 ? null : raw
    } else if (field.fieldType === 'datetime') {
      if (raw.length === 0) {
        value = null
      } else if (
        active.initialValue === raw &&
        typeof active.originalValue === 'string' &&
        active.originalValue.length > 0
      ) {
        value = active.originalValue
      } else {
        value = new Date(raw).toISOString()
      }
    } else if (field.fieldType === 'json' || field.fieldType === 'attachment') {
      value = raw.length === 0 ? null : JSON.parse(raw)
    } else if (field.fieldType === 'relation') {
      const config = field.definition.type === 'relation' ? field.definition.config : null
      value =
        config?.cardinality === 'MULTIPLE'
          ? raw.length === 0
            ? []
            : raw.split(',').map((item) => item.trim()).filter(Boolean)
          : raw || null
    }
    emit('update-cell', {
      recordId: active.recordId,
      fieldId: active.fieldId,
      value
    })
    editing.value = null
  } catch {
    // Keep editing so the operator can correct the invalid input.
  }
}

function toggleBoolean(record: DataRecord, field: CatalogField, value: string | number | boolean): void {
  emit('update-cell', {
    recordId: record.id,
    fieldId: field.fieldId,
    value: value === true
  })
}

function expandedRelationItems(
  record: DataRecord,
  field: CatalogField
): Array<{ recordId: string; label: string }> {
  return record.expandedRelations?.[field.fieldId] ?? []
}

function attachmentItems(
  field: CatalogField,
  value: unknown
): AttachmentItemMetadata[] {
  if (field.fieldType !== 'attachment' || !Array.isArray(value)) {
    return []
  }
  return value.filter(
    (item): item is AttachmentItemMetadata =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as AttachmentItemMetadata).attachmentId === 'string' &&
      typeof (item as AttachmentItemMetadata).fileName === 'string'
  )
}

function selectOptions(field: CatalogField): Array<{ label: string; value: string; color: SelectColor }> {
  if (field.definition.type !== 'single_select' && field.definition.type !== 'multi_select') {
    return []
  }
  return field.definition.config.options.map((option) => ({
    label: option.label,
    value: option.key,
    color: option.color
  }))
}

function selectColor(field: CatalogField, key: string): SelectColor {
  if (field.definition.type !== 'single_select' && field.definition.type !== 'multi_select') {
    return 'gray'
  }
  return field.definition.config.options.find((option) => option.key === key)?.color ?? 'gray'
}

function beginResize(event: MouseEvent, field: CatalogField): void {
  event.preventDefault()
  const startWidth = props.columnWidths[field.fieldId] ?? 160
  resizing.value = { fieldId: field.fieldId, startX: event.clientX, startWidth }
  window.addEventListener('mousemove', onResizeMove)
  window.addEventListener('mouseup', endResize, { once: true })
}

function onResizeMove(event: MouseEvent): void {
  const active = resizing.value
  if (!active) {
    return
  }
  emit('resize-column', {
    fieldId: active.fieldId,
    width: Math.max(88, active.startWidth + (event.clientX - active.startX))
  })
}

function endResize(): void {
  window.removeEventListener('mousemove', onResizeMove)
  resizing.value = null
}

function recordLabel(record: DataRecord): string {
  const firstText = visibleFields.value.find(
    (field) => field.fieldType === 'short_text' || field.fieldType === 'long_text'
  )
  const value = firstText ? record.fields[firstText.fieldId] : undefined
  return value ? String(value) : record.id
}
</script>

<template>
  <div ref="gridWrap" class="data-grid-wrap scrollbar-sleek">
    <table class="data-grid" role="grid" aria-label="记录数据表">
      <colgroup>
        <col style="width: 62px" />
        <col v-for="field in visibleFields" :key="field.fieldId" :style="{ width: columnWidth(field) }" />
      </colgroup>
      <thead>
        <tr class="grid-header-row">
          <th class="index-cell" scope="col">
            <label class="select-all">
              <input
                type="checkbox"
                :checked="allSelected"
                aria-label="全选当前页记录"
                @change="emit('toggle-all')"
              />
              <span class="row-number">#</span>
            </label>
          </th>
          <th
            v-for="field in visibleFields"
            :key="field.fieldId"
            scope="col"
            class="field-header"
            draggable="true"
            :data-field-id="field.fieldId"
            :class="{
              'drop-target-left':
                dropTarget?.fieldId === field.fieldId && dropTarget.side === 'left',
              'drop-target-right':
                dropTarget?.fieldId === field.fieldId && dropTarget.side === 'right'
            }"
            @mousedown="onHeaderMouseDown"
            @dragstart="onHeaderDragStart($event, field)"
            @dragover="onHeaderDragOver($event, field)"
            @dragleave="onHeaderDragLeave($event, field)"
            @drop="onHeaderDrop($event, field)"
            @dragend="endHeaderDrag"
          >
            <div class="field-header-inner">
              <button
                type="button"
                class="field-name"
                :aria-label="`字段 ${field.displayName} 菜单`"
                :title="`${field.displayName} · ${field.fieldType}`"
                @click="emit('sort-field', field.fieldId)"
              >
                {{ field.displayName }}
                <span v-if="field.unique" class="unique-mark" title="唯一字段">◆</span>
              </button>
              <a-dropdown
                position="br"
                trigger="click"
                @select="(key) => handleFieldMenu(field, key)"
              >
                <button
                  type="button"
                  class="field-more"
                  :aria-label="`${field.displayName} 列操作`"
                  title="列操作"
                >
                  ⋯
                </button>
                <template #content>
                  <a-doption
                    value="move-left"
                    :disabled="visibleFieldIndex(field) === 0"
                  >
                    向左移一列
                  </a-doption>
                  <a-doption
                    value="move-right"
                    :disabled="visibleFieldIndex(field) === visibleFields.length - 1"
                  >
                    向右移一列
                  </a-doption>
                  <div class="jt-dropdown-divider" role="separator" />
                  <a-doption value="sort">排序 / 切换方向</a-doption>
                  <a-doption value="hide">隐藏此列</a-doption>
                  <a-doption value="edit">编辑字段</a-doption>
                  <div class="jt-dropdown-divider" role="separator" />
                  <a-doption value="delete" class="jt-doption-danger">删除字段</a-doption>
                </template>
              </a-dropdown>
              <span
                class="column-resizer"
                role="separator"
                tabindex="0"
                aria-orientation="vertical"
                :aria-label="`调整 ${field.displayName} 列宽`"
                :aria-valuenow="columnWidths[field.fieldId] ?? 160"
                @mousedown="beginResize($event, field)"
                @keydown="onResizerKeydown($event, field)"
              />
            </div>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="loading" class="state-row">
          <td :colspan="visibleFields.length + 1">正在加载记录…</td>
        </tr>
        <tr v-else-if="records.length === 0" class="state-row">
          <td :colspan="visibleFields.length + 1">暂无记录。点击下方「新增记录」开始。</td>
        </tr>
        <template v-else>
          <template
            v-for="row in displayRows"
            :key="row.kind === 'group' ? `group:${row.path}` : `record:${row.record.id}`"
          >
            <tr
              v-if="row.kind === 'group'"
              class="group-header-row"
              :data-group-path="row.path"
              :data-group-depth="row.depth"
            >
              <td :colspan="visibleFields.length + 1">
                <div
                  class="group-header"
                  :style="{ paddingLeft: `${6 + row.depth * 16}px` }"
                  @click="toggleGroup(row.path)"
                >
                  <button
                    type="button"
                    class="group-toggle"
                    :aria-expanded="!row.collapsed"
                    :aria-label="`${row.collapsed ? '展开' : '折叠'}分组 ${row.field.displayName} ${row.label}`"
                    @click.stop="toggleGroup(row.path)"
                  >
                    {{ row.collapsed ? '▸' : '▾' }}
                  </button>
                  <span class="group-field-label">{{ row.field.displayName }}</span>
                  <span class="group-value">
                    <span
                      v-if="row.color"
                      class="group-value-dot"
                      :data-color="row.color"
                      aria-hidden="true"
                    />
                    {{ row.label }}
                  </span>
                  <span class="group-count">{{ groupCountLabel(row) }}</span>
                  <button
                    v-if="row.first"
                    type="button"
                    class="group-collapse-all"
                    @click.stop="toggleAllGroups()"
                  >
                    {{ allGroupsCollapsed ? '全部展开' : '全部折叠' }}
                  </button>
                </div>
              </td>
            </tr>
            <tr v-else class="data-row" @click="onRowClick(row.record, $event)">
          <td class="index-cell">
            <label class="row-select">
              <input
                type="checkbox"
                :checked="selectedRecordIds.includes(row.record.id)"
                aria-label="选择记录"
                @change="emit('toggle-select', row.record.id)"
              />
              <span class="row-number">{{ offset + row.pageIndex + 1 }}</span>
              <button
                type="button"
                class="expand-button"
                :aria-label="`展开记录 ${recordLabel(row.record)}`"
                title="展开记录详情"
                @click="emit('open-record', row.record)"
              >
                ↗
              </button>
            </label>
          </td>
          <td
            v-for="field in visibleFields"
            :key="field.fieldId"
            class="data-cell"
            :data-record-id="row.record.id"
            :data-field-id="field.fieldId"
            :tabindex="cellTabIndex(row.record.id, field.fieldId)"
            @focus="onCellFocus(row.record.id, field.fieldId)"
            @dblclick="startEdit(row.record, field)"
            @keydown="onCellKeydown($event, row.record, field)"
          >
            <template v-if="isEditing(row.record, field)">
              <a-select
                v-if="field.fieldType === 'single_select'"
                class="cell-select"
                :model-value="editingValue || undefined"
                :options="selectOptions(field)"
                :allow-clear="field.definition.nullable"
                :aria-label="`编辑 ${field.displayName}`"
                @change="(value) => commitSingleSelect(field, value)"
                @keydown.esc="cancelEdit"
              >
                <template #option="{ data }">
                  <span class="cell-option">
                    <span class="cell-option-dot" :data-color="data.color" />
                    <span>{{ data.label }}</span>
                  </span>
                </template>
              </a-select>
              <a-select
                v-else-if="field.fieldType === 'multi_select'"
                class="cell-select"
                multiple
                :model-value="editMultiDraft"
                :options="selectOptions(field)"
                :allow-clear="field.definition.nullable"
                :aria-label="`编辑 ${field.displayName}`"
                @change="onMultiChange"
                @clear="onMultiClear"
                @popup-visible-change="onMultiPopupVisibleChange"
                @keydown.esc="cancelEdit"
              >
                <template #option="{ data }">
                  <span class="cell-option">
                    <span class="cell-option-dot" :data-color="data.color" />
                    <span>{{ data.label }}</span>
                  </span>
                </template>
              </a-select>
              <input
                v-else-if="field.fieldType === 'date'"
                v-model="editingValue"
                class="cell-input cell-date-input"
                type="date"
                :aria-label="`编辑 ${field.displayName}`"
                autofocus
                @change="commitEdit"
                @keydown="onEditingKeydown"
              />
              <input
                v-else-if="field.fieldType === 'datetime'"
                v-model="editingValue"
                class="cell-input cell-date-input"
                type="datetime-local"
                step="0.001"
                :aria-label="`编辑 ${field.displayName}`"
                autofocus
                @change="commitEdit"
                @keydown="onEditingKeydown"
              />
              <input
                v-else-if="field.fieldType === 'integer' || field.fieldType === 'decimal'"
                v-model="editingValue"
                class="cell-input cell-number-input"
                type="number"
                :step="field.fieldType === 'integer' ? '1' : 'any'"
                :aria-label="`编辑 ${field.displayName}`"
                autofocus
                @keydown="onEditingKeydown"
                @blur="commitEdit"
              />
              <input
                v-else
                v-model="editingValue"
                class="cell-input"
                :type="field.fieldType === 'email' ? 'email' : field.fieldType === 'url' ? 'url' : 'text'"
                :aria-label="`编辑 ${field.displayName}`"
                autofocus
                @keydown="onEditingKeydown"
                @blur="commitEdit"
              />
            </template>
            <template v-else-if="field.fieldType === 'boolean'">
              <a-switch
                :model-value="row.record.fields[field.fieldId] === true"
                size="small"
                :aria-label="`切换 ${field.displayName}`"
                @change="(value: string | number | boolean) => toggleBoolean(row.record, field, value)"
              />
            </template>
            <template v-else-if="field.fieldType === 'single_select'">
              <span
                v-if="row.record.fields[field.fieldId]"
                class="jt-option-pill"
                :data-color="selectColor(field, String(row.record.fields[field.fieldId]))"
              >
                <span class="jt-option-dot" aria-hidden="true" />
                <span>{{ displayFieldValue(field, row.record.fields[field.fieldId]) }}</span>
              </span>
            </template>
            <template v-else-if="field.fieldType === 'multi_select'">
              <span class="tag-stack">
                <span
                  v-for="item in (row.record.fields[field.fieldId] as string[] | null) ?? []"
                  :key="item"
                  class="jt-option-pill"
                  :data-color="selectColor(field, item)"
                >
                  <span class="jt-option-dot" aria-hidden="true" />
                  <span>{{ displayFieldValue(field, item) }}</span>
                </span>
              </span>
            </template>
            <template
              v-else-if="
                field.fieldType === 'url' || field.fieldType === 'email'
              "
            >
              <a
                v-if="row.record.fields[field.fieldId]"
                class="cell-link"
                :href="field.fieldType === 'email' ? `mailto:${String(row.record.fields[field.fieldId])}` : String(row.record.fields[field.fieldId])"
                target="_blank"
                rel="noreferrer"
                @click.stop
              >
                {{ displayFieldValue(field, row.record.fields[field.fieldId]) }}
              </a>
            </template>
            <template v-else-if="field.fieldType === 'json'">
              <code class="cell-json">{{ displayFieldValue(field, row.record.fields[field.fieldId]) }}</code>
            </template>
            <template v-else-if="field.fieldType === 'relation'">
              <span
                v-if="expandedRelationItems(row.record, field).length > 0"
                class="tag-stack"
              >
                <span
                  v-for="item in expandedRelationItems(row.record, field)"
                  :key="item.recordId"
                  class="jt-entity-chip"
                >
                  <span class="jt-entity-glyph" aria-hidden="true">◈</span>
                  <span>{{ item.label || item.recordId }}</span>
                </span>
              </span>
              <span v-else class="cell-text">
                {{ displayFieldValue(field, row.record.fields[field.fieldId]) }}
              </span>
            </template>
            <template v-else-if="field.fieldType === 'attachment'">
              <span v-if="attachmentItems(field, row.record.fields[field.fieldId]).length > 0" class="attachment-stack">
                <span
                  v-for="item in attachmentItems(field, row.record.fields[field.fieldId]).slice(0, 2)"
                  :key="item.attachmentId"
                  class="jt-entity-chip"
                  :title="item.fileName"
                >
                  <span class="jt-entity-glyph" aria-hidden="true">↗</span>
                  <span>{{ item.fileName }}</span>
                </span>
                <span
                  v-if="attachmentItems(field, row.record.fields[field.fieldId]).length > 2"
                  class="attachment-more"
                >
                  +{{ attachmentItems(field, row.record.fields[field.fieldId]).length - 2 }}
                </span>
              </span>
              <span v-else class="attachment-count">无附件</span>
            </template>
            <template v-else>
              <span class="cell-text" :title="displayFieldValue(field, row.record.fields[field.fieldId])">
                {{ displayFieldValue(field, row.record.fields[field.fieldId]) }}
              </span>
            </template>
            </td>
            </tr>
          </template>
        </template>
        <tr class="add-row">
          <td :colspan="visibleFields.length + 1">
            <button type="button" class="add-row-button" aria-label="新增记录" @click="emit('add-record')">
              + 新增记录
            </button>
          </td>
        </tr>
      </tbody>
      <tfoot class="summary-footer">
        <tr class="summary-row">
          <td class="index-cell summary-index">汇总</td>
          <td
            v-for="field in visibleFields"
            :key="field.fieldId"
            class="summary-cell"
            :data-field-id="field.fieldId"
          >
            <a-dropdown
              position="tr"
              trigger="click"
              @select="(key) => onSummarySelect(field, key)"
            >
              <button
                type="button"
                class="summary-trigger"
                :class="{ unset: !summaryOp(field) }"
                :aria-label="`${field.displayName} 列统计`"
                :title="`${field.displayName} 列统计`"
              >
                {{ summaryTriggerText(field) }}
              </button>
              <template #content>
                <a-doption
                  v-for="option in summaryOptions(field)"
                  :key="option.value"
                  :value="option.value"
                >
                  {{ option.label }}
                </a-doption>
              </template>
            </a-dropdown>
          </td>
        </tr>
      </tfoot>
    </table>
  </div>
</template>



<style scoped>
.data-grid-wrap {
  flex: 1;
  min-height: 0;
  overflow: auto;
  background: var(--jt-surface);
}

.data-grid {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-family: var(--jt-font-data);
  font-size: 12px;
}

.grid-header-row {
  position: sticky;
  top: 0;
  z-index: var(--jt-sticky-header);
}

.data-grid th {
  height: var(--jt-data-header-height);
  padding: 0 8px;
  border-bottom: 1px solid var(--jt-border);
  border-right: 1px solid var(--jt-border);
  background: var(--jt-surface-subtle);
  color: var(--jt-text-secondary);
  font-size: 11px;
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
}

.field-header {
  position: relative;
}

/* A crisp 2px insertion line marks the exact side the column will land on. */
.field-header.drop-target-left::before,
.field-header.drop-target-right::before {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 2;
  width: 2px;
  background: var(--ring);
  content: '';
  pointer-events: none;
}

.field-header.drop-target-left::before {
  left: -1px;
}

.field-header.drop-target-right::before {
  right: -1px;
}

.field-header-inner {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.field-name {
  min-width: 0;
  overflow: hidden;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-overflow: ellipsis;
  cursor: pointer;
}

.field-name:hover {
  color: var(--jt-accent);
}

.unique-mark {
  margin-left: 4px;
  color: var(--jt-accent);
  font-size: 8px;
}

.field-more {
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  cursor: pointer;
}

.field-more:hover {
  background: var(--jt-surface-hover);
  color: var(--jt-text);
}

.column-resizer {
  position: absolute;
  top: -6px;
  right: -8px;
  width: 8px;
  height: calc(var(--jt-data-header-height) + 12px);
  cursor: col-resize;
}

.column-resizer:hover,
.column-resizer:focus-visible {
  background: var(--jt-accent);
  opacity: 0.35;
}

.column-resizer:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.data-cell {
  height: var(--jt-data-row-height);
  padding: 0 8px;
  overflow: hidden;
  border-bottom: 1px solid var(--jt-border);
  border-right: 1px solid var(--jt-border);
  color: var(--jt-text);
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: cell;
}

.data-row:hover .data-cell,
.data-row:hover .index-cell {
  background: var(--jt-surface-hover);
}

.data-cell:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--jt-accent);
}

.index-cell {
  width: 62px;
  padding: 0 6px;
  border-bottom: 1px solid var(--jt-border);
  border-right: 1px solid var(--jt-border);
  background: var(--jt-surface-subtle);
  color: var(--jt-text-muted);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.select-all,
.row-select {
  display: flex;
  align-items: center;
  gap: 4px;
}

.row-number {
  min-width: 16px;
  text-align: right;
}

.expand-button {
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  cursor: pointer;
}

.expand-button:hover {
  color: var(--jt-accent);
  background: var(--jt-surface-hover);
}

.state-row td {
  height: 80px;
  color: var(--jt-text-muted);
  text-align: center;
}

.group-header-row td {
  height: 34px;
  padding: 0;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--foreground) 3%, var(--background));
  text-align: left;
}

.group-header {
  position: sticky;
  left: 0;
  display: flex;
  width: fit-content;
  max-width: 100%;
  height: 34px;
  align-items: center;
  gap: 8px;
  padding-right: 12px;
  cursor: pointer;
  user-select: none;
}

.group-header:hover {
  background: color-mix(in srgb, var(--foreground) 5%, var(--background));
}

.group-toggle {
  display: inline-flex;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--muted-foreground);
  font-size: 10px;
  line-height: 1;
  cursor: pointer;
}

.group-toggle:hover,
.group-toggle:focus-visible {
  background: var(--accent);
  color: var(--foreground);
  outline: none;
}

.group-field-label {
  flex-shrink: 0;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 11.5px;
}

.group-value {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: 5px;
  overflow: hidden;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12.5px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.group-value-dot {
  width: 7px;
  height: 7px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--muted-foreground);
}

.group-value-dot[data-color='blue'],
.group-value-dot[data-color='cyan'],
.group-value-dot[data-color='teal'] {
  background: color-mix(in srgb, var(--callout-note) 55%, var(--muted-foreground));
}

.group-value-dot[data-color='green'],
.group-value-dot[data-color='lime'] {
  background: color-mix(in srgb, var(--status-success) 55%, var(--muted-foreground));
}

.group-value-dot[data-color='amber'],
.group-value-dot[data-color='orange'],
.group-value-dot[data-color='yellow'] {
  background: color-mix(in srgb, var(--status-warning) 55%, var(--muted-foreground));
}

.group-value-dot[data-color='red'],
.group-value-dot[data-color='pink'] {
  background: color-mix(in srgb, var(--destructive) 50%, var(--muted-foreground));
}

.group-value-dot[data-color='purple'] {
  background: color-mix(in srgb, var(--callout-important) 55%, var(--muted-foreground));
}

.group-count {
  flex-shrink: 0;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}


.group-collapse-all {
  flex-shrink: 0;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--background);
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.group-collapse-all:hover,
.group-collapse-all:focus-visible {
  background: var(--accent);
  color: var(--foreground);
  outline: none;
}

.cell-text {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cell-select {
  width: 100%;
}

.cell-select :deep(.arco-select-view) {
  height: calc(var(--jt-data-row-height) - 10px);
  border-color: var(--ring);
  background: var(--background);
}

.cell-option {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.cell-option-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--muted-foreground);
}

.cell-option-dot[data-color='blue'],
.cell-option-dot[data-color='cyan'],
.cell-option-dot[data-color='teal'] {
  background: color-mix(in srgb, var(--callout-note) 55%, var(--muted-foreground));
}

.cell-option-dot[data-color='green'],
.cell-option-dot[data-color='lime'] {
  background: color-mix(in srgb, var(--status-success) 55%, var(--muted-foreground));
}

.cell-option-dot[data-color='amber'],
.cell-option-dot[data-color='orange'],
.cell-option-dot[data-color='yellow'] {
  background: color-mix(in srgb, var(--status-warning) 55%, var(--muted-foreground));
}

.cell-option-dot[data-color='red'],
.cell-option-dot[data-color='pink'] {
  background: color-mix(in srgb, var(--destructive) 50%, var(--muted-foreground));
}

.cell-option-dot[data-color='purple'] {
  background: color-mix(in srgb, var(--callout-important) 55%, var(--muted-foreground));
}

.cell-number-input {
  font-variant-numeric: tabular-nums;
}

.cell-date-input {
  font-variant-numeric: tabular-nums;
}

.cell-input {
  width: 100%;
  height: calc(var(--jt-data-row-height) - 8px);
  border: 1px solid var(--jt-accent);
  border-radius: var(--jt-radius-sm);
  padding: 0 6px;
  background: var(--jt-surface);
  color: var(--jt-text);
  font: inherit;
}

.cell-link {
  border-radius: 2px;
  color: color-mix(in srgb, var(--foreground) 82%, var(--muted-foreground));
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, var(--foreground) 22%, transparent);
  text-underline-offset: 2px;
  transition: color 120ms ease, text-decoration-color 120ms ease;
}

.cell-link:hover,
.cell-link:focus-visible {
  color: var(--foreground);
  text-decoration-color: color-mix(in srgb, var(--foreground) 65%, transparent);
  outline: none;
}

.cell-link:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

/* Keep the inline switch on the 32px row centreline. */
.data-cell .arco-switch {
  vertical-align: middle;
}

.tag-stack {
  display: inline-flex;
  flex-wrap: nowrap;
  gap: 2px;
  overflow: hidden;
}

.cell-json {
  display: block;
  overflow: hidden;
  color: var(--jt-text-secondary);
  font-family: var(--jt-font-mono);
  font-size: 10px;
  text-overflow: ellipsis;
}

.jt-option-pill {
  display: inline-flex;
  height: 20px;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 0 7px;
  border: 1px solid var(--border);
  border-radius: 9999px;
  background: color-mix(in srgb, var(--foreground) 4%, var(--background));
  color: var(--foreground);
  font-size: 12px;
  font-weight: 450;
  white-space: nowrap;
}

.jt-option-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--muted-foreground);
}

.jt-option-pill[data-color='blue'] .jt-option-dot,
.jt-option-pill[data-color='cyan'] .jt-option-dot,
.jt-option-pill[data-color='teal'] .jt-option-dot {
  background: color-mix(in srgb, var(--callout-note) 55%, var(--muted-foreground));
}

.jt-option-pill[data-color='green'] .jt-option-dot,
.jt-option-pill[data-color='lime'] .jt-option-dot {
  background: color-mix(in srgb, var(--status-success) 55%, var(--muted-foreground));
}

.jt-option-pill[data-color='amber'] .jt-option-dot,
.jt-option-pill[data-color='orange'] .jt-option-dot,
.jt-option-pill[data-color='yellow'] .jt-option-dot {
  background: color-mix(in srgb, var(--status-warning) 55%, var(--muted-foreground));
}

.jt-option-pill[data-color='red'] .jt-option-dot,
.jt-option-pill[data-color='pink'] .jt-option-dot {
  background: color-mix(in srgb, var(--destructive) 50%, var(--muted-foreground));
}

.jt-option-pill[data-color='purple'] .jt-option-dot {
  background: color-mix(in srgb, var(--callout-important) 55%, var(--muted-foreground));
}

.jt-entity-chip {
  display: inline-flex;
  height: 20px;
  align-items: center;
  gap: 4px;
  max-width: 150px;
  padding: 0 6px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--secondary);
  color: var(--foreground);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.jt-entity-chip:hover {
  border-color: var(--ring);
}

.jt-entity-glyph {
  flex-shrink: 0;
  color: var(--muted-foreground);
  font-size: 9px;
}

.attachment-count {
  color: var(--jt-text-secondary);
  font-size: 11px;
}

.attachment-stack {
  display: inline-flex;
  max-width: 100%;
  align-items: center;
  gap: 3px;
  overflow: hidden;
}

.attachment-more {
  flex-shrink: 0;
  color: var(--jt-text-muted);
  font-size: 10px;
}

.summary-row td {
  position: sticky;
  bottom: 0;
  z-index: var(--jt-sticky-header);
  height: 30px;
  padding: 0 8px;
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--jt-border);
  border-right: 1px solid var(--jt-border);
  background: var(--jt-surface-subtle);
  color: var(--jt-text-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.summary-index {
  color: var(--jt-text-muted);
  font-family: var(--jt-font-ui);
  font-size: 10px;
}

.summary-cell {
  overflow: hidden;
  text-align: left;
}

.summary-trigger {
  display: block;
  width: 100%;
  height: 24px;
  padding: 0 6px;
  overflow: hidden;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-secondary);
  font-family: var(--jt-font-data);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.summary-trigger.unset {
  opacity: 0.55;
}

.summary-trigger:hover,
.summary-trigger:focus-visible {
  background: var(--jt-surface-hover);
  color: var(--jt-text);
  opacity: 1;
}

.summary-trigger:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.add-row td {
  padding: 4px 6px;
  border-bottom: 1px solid var(--jt-border);
  background: var(--jt-surface-subtle);
}

.add-row-button {
  width: 100%;
  height: 26px;
  border: 1px dashed transparent;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.add-row-button:hover {
  border-color: var(--jt-border-strong);
  color: var(--jt-accent);
  background: var(--jt-surface-hover);
}

.data-grid input[type='checkbox']:focus-visible,
.field-name:focus-visible,
.field-more:focus-visible,
.summary-trigger:focus-visible,
.expand-button:focus-visible,
.add-row-button:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}
</style>
