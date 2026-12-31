<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import type {
  AttachmentItemMetadata,
  CatalogField,
  CatalogTable,
  RecordBacklinkGroup
} from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'
import { readableJimoErrorMessage } from '../api/jimo-error-message'
import { runtimeApi } from '../api/runtime-transport'
import { displayFieldValue } from '../query/field-query-value'
import {
  isSafeGalleryImageMime,
  listSafeGalleryImages
} from '../query/gallery-view-model'
import { useImagePreviewStore } from '../stores/image-preview-store'
import { base64ToBytes, bytesToBase64 } from '../transfer/base64-bytes'

const props = defineProps<{
  visible: boolean
  record: DataRecord | null
  fields: CatalogField[]
  saving: boolean
  creating?: boolean
  initialFields?: Record<string, unknown> | null
  shortcutDisabled?: boolean
  error: string | null
  baseId?: string
  tableId?: string
  backlinkRefreshToken?: number
  tables?: CatalogTable[]
  fieldsByTableId?: Record<string, CatalogField[]>
  embedded?: boolean
}>()

const emit = defineEmits<{
  'update:visible': [value: boolean]
  save: [fields: Record<string, unknown>, options?: { expectedVersion?: number }]
  'dirty-change': [dirty: boolean]
  'navigate-relation': [payload: { targetTableId: string; targetRecordId: string }]
}>()

const imagePreview = useImagePreviewStore()

const draft = reactive<Record<string, unknown>>({})
const draftBaseSnapshot = ref('')
const draftRecordMeta = reactive<{ id: string | null; version: number | null }>({
  id: null,
  version: null
})
const externalChangeState = ref<'updated' | 'deleted' | null>(null)
const markdownPreview = ref<Record<string, boolean>>({})
const jsonError = ref<string | null>(null)
const localError = ref<string | null>(null)
const relationOptions = ref<Record<string, Array<{ label: string; value: string }>>>({})
const relationLoading = ref<Record<string, boolean>>({})
const attachmentPreviews = ref<Record<string, { kind: 'text'; content: string }>>({})
const attachmentUploading = ref(false)
const backlinks = ref<RecordBacklinkGroup[]>([])
const backlinksLoading = ref(false)
const backlinksLoaded = ref(false)
const backlinksError = ref<string | null>(null)
let backlinksRequestSeq = 0
// Set after a successful local save so the resulting version bump is not reported as external.
let ownSavePending = false

const isDirty = computed(() => JSON.stringify(draft) !== draftBaseSnapshot.value)
const currentTableId = computed(() => props.tableId ?? props.fields[0]?.tableId ?? '')
const showBacklinks = computed(
  () =>
    Boolean(props.record) &&
    !props.creating &&
    (backlinks.value.length > 0 ||
      backlinksError.value !== null ||
      (backlinksLoading.value && !backlinksLoaded.value))
)

const title = computed(() =>
  props.record ? `记录详情 · v${props.record.version}` : props.creating ? '新增记录' : '记录详情'
)
const drawerProps = computed(() =>
  props.embedded
    ? { class: 'embedded-record-content' }
    : {
        visible: props.visible,
        width: 480,
        title: title.value,
        footer: false,
        'unmount-on-close': true
      }
)

function toDraftValue(field: CatalogField, value: unknown): unknown {
  if (field.fieldType === 'attachment') {
    return Array.isArray(value) ? value : []
  }
  if (field.fieldType === 'relation') {
    const config = field.definition.type === 'relation' ? field.definition.config : null
    if (config?.cardinality === 'MULTIPLE') {
      return Array.isArray(value) ? value : []
    }
    return value === null || value === undefined ? '' : String(value)
  }
  if (field.fieldType === 'boolean') {
    return value === true ? true : value === false ? false : null
  }
  if (field.fieldType === 'multi_select') {
    if (value === null || value === undefined) {
      return null
    }
    return Array.isArray(value) ? [...value] : []
  }
  if (value === null || value === undefined) {
    return ''
  }
  if (field.fieldType === 'json') {
    return JSON.stringify(value, null, 2)
  }
  if (field.fieldType === 'integer' || field.fieldType === 'decimal') {
    // Native inputs and Arco inputs both display strings; keep the draft lossless until save.
    return String(value)
  }
  if (field.fieldType === 'datetime') {
    return formatDateTimeLocal(value)
  }
  return typeof value === 'string' ? value : String(value)
}

function draftText(field: CatalogField): string {
  const value = draft[field.fieldId]
  if (value === null || value === undefined) {
    return ''
  }
  if (typeof value === 'string') {
    return value
  }
  if (field.fieldType === 'json') {
    return JSON.stringify(value, null, 2)
  }
  return String(value)
}

function formatDateTimeLocal(value: unknown): string {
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

function selectOptions(field: CatalogField): Array<{ label: string; value: string; color: string }> {
  if (field.definition.type !== 'single_select' && field.definition.type !== 'multi_select') {
    return []
  }
  return field.definition.config.options.map((option) => ({
    label: option.label,
    value: option.key,
    color: option.color
  }))
}

function externalHref(field: CatalogField, value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return null
  }
  if (field.fieldType === 'email') {
    const address = trimmed.replace(/^mailto:/i, '')
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? `mailto:${address}` : null
  }
  const candidate = /^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(candidate)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}

function openExternal(field: CatalogField, value: unknown): void {
  const href = externalHref(field, value)
  if (!href) {
    return
  }
  if (window.jimoDesktop) {
    void window.jimoDesktop.openExternal(href)
    return
  }
  window.open(href, '_blank', 'noopener,noreferrer')
}

function resetDraft(): void {
  for (const key of Object.keys(draft)) {
    delete draft[key]
  }
  for (const field of props.fields) {
    const hasInitial =
      !props.record &&
      props.initialFields !== null &&
      props.initialFields !== undefined &&
      Object.hasOwn(props.initialFields, field.fieldId)
    const value = props.record
      ? props.record.fields[field.fieldId]
      : hasInitial
        ? props.initialFields?.[field.fieldId]
        : field.definition.defaultValue
    draft[field.fieldId] = toDraftValue(field, value)
  }
  draftRecordMeta.id = props.record?.id ?? null
  draftRecordMeta.version = props.record?.version ?? null
  draftBaseSnapshot.value = JSON.stringify(draft)
  ownSavePending = false
  jsonError.value = null
  localError.value = null
  void loadRelationOptions()
}

function loadLatestDraft(): void {
  externalChangeState.value = null
  resetDraft()
}

watch(
  () => [props.visible, props.record] as const,
  ([visible, nextRecord], previous) => {
    if (!visible) {
      return
    }
    const wasVisible = previous?.[0] === true
    if (!wasVisible) {
      externalChangeState.value = null
      resetDraft()
      return
    }
    if (nextRecord && nextRecord.id === draftRecordMeta.id) {
      if (nextRecord.version === draftRecordMeta.version) {
        // Same snapshot (unrelated row edits, identical reloads): never touch the dirty draft.
        return
      }
      if (ownSavePending) {
        externalChangeState.value = null
        resetDraft()
        return
      }
      if (isDirty.value) {
        // Keep the draft and its original base version; saving will fail with VERSION_CONFLICT
        // instead of silently overwriting the newer external data.
        externalChangeState.value = 'updated'
        return
      }
      resetDraft()
      return
    }
    if (nextRecord === null) {
      if (draftRecordMeta.id === null) {
        return
      }
      if (isDirty.value) {
        externalChangeState.value = 'deleted'
        return
      }
      externalChangeState.value = null
      resetDraft()
      return
    }
    // A different record was selected: its values replace the draft.
    externalChangeState.value = null
    resetDraft()
  },
  { immediate: true }
)

watch(
  () => props.initialFields,
  (next, previous) => {
    if (!props.creating || !props.visible || next === previous) {
      return
    }
    externalChangeState.value = null
    resetDraft()
  }
)

watch(
  () => props.saving,
  (saving, wasSaving) => {
    // A failed save leaves the version untouched; drop the marker so a later external update is
    // still surfaced as a conflict.
    if (wasSaving && !saving && ownSavePending && props.record?.version === draftRecordMeta.version) {
      ownSavePending = false
    }
  }
)

watch(
  isDirty,
  (dirty) => {
    emit('dirty-change', dirty)
  },
  { immediate: true }
)

watch(
  () =>
    [
      props.visible,
      props.baseId ?? '',
      currentTableId.value,
      props.record?.id ?? null,
      props.record?.version ?? null,
      props.creating === true
    ] as const,
  (next, previous) => {
    const [visible, baseId, tableId, recordId, , creating] = next
    if (!visible || creating || !baseId || !tableId || !recordId) {
      backlinksRequestSeq += 1
      backlinks.value = []
      backlinksLoaded.value = false
      backlinksLoading.value = false
      backlinksError.value = null
      return
    }
    const identityChanged =
      previous === undefined ||
      previous[0] !== visible ||
      previous[1] !== baseId ||
      previous[2] !== tableId ||
      previous[3] !== recordId ||
      previous[5] !== creating
    if (identityChanged) {
      backlinksRequestSeq += 1
      backlinks.value = []
      backlinksLoaded.value = false
      void loadBacklinks()
      return
    }
    if (previous[4] !== next[4]) {
      void loadBacklinks({ silent: true })
    }
  },
  { immediate: true }
)

watch(
  () => props.backlinkRefreshToken ?? 0,
  (next, previous) => {
    if (next === previous) {
      return
    }
    if (
      !props.visible ||
      props.creating ||
      !props.record?.id ||
      !props.baseId ||
      !currentTableId.value
    ) {
      return
    }
    void loadBacklinks({ silent: true })
  }
)

onBeforeUnmount(() => {
  emit('dirty-change', false)
  backlinksRequestSeq += 1
})

function relationConfig(field: CatalogField) {
  return field.definition.type === 'relation' ? field.definition.config : null
}

interface RelationChipItem {
  recordId: string
  label: string
}

function relationChipItems(field: CatalogField): RelationChipItem[] {
  const config = relationConfig(field)
  if (!config) {
    return []
  }
  const raw = draft[field.fieldId]
  const ids: string[] = []
  if (config.cardinality === 'MULTIPLE') {
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'string' && item.length > 0 && !ids.includes(item)) {
          ids.push(item)
        }
      }
    }
  } else if (typeof raw === 'string' && raw.length > 0) {
    ids.push(raw)
  }
  return ids.map((recordId) => {
    const option = relationOptions.value[field.fieldId]?.find(
      (candidate) => candidate.value === recordId
    )
    const expanded = props.record?.expandedRelations?.[field.fieldId]?.find(
      (candidate) => candidate.recordId === recordId
    )
    const label = option?.label ?? expanded?.label ?? recordId
    return { recordId, label }
  })
}

async function loadBacklinks(options: { silent?: boolean } = {}): Promise<void> {
  const requestSeq = (backlinksRequestSeq += 1)
  const baseId = props.baseId ?? ''
  const tableId = currentTableId.value
  const recordId = props.record?.id
  if (!props.visible || props.creating || !baseId || !tableId || !recordId) {
    backlinks.value = []
    backlinksLoaded.value = false
    backlinksLoading.value = false
    backlinksError.value = null
    return
  }
  if (options.silent !== true) {
    backlinksLoading.value = true
    backlinksError.value = null
  }
  try {
    const groups = await runtimeApi.listRecordBacklinks(baseId, tableId, recordId)
    if (requestSeq !== backlinksRequestSeq) {
      return
    }
    backlinks.value = Array.isArray(groups) ? groups : []
    backlinksLoaded.value = true
    backlinksError.value = null
  } catch (cause) {
    if (requestSeq !== backlinksRequestSeq) {
      return
    }
    if (options.silent !== true) {
      backlinks.value = []
      backlinksLoaded.value = true
      backlinksError.value = `反向引用加载失败：${readableJimoErrorMessage(cause)}`
    }
  } finally {
    if (requestSeq === backlinksRequestSeq) {
      backlinksLoading.value = false
    }
  }
}


async function loadRelationFieldOptions(
  field: CatalogField,
  searchKeyword = ''
): Promise<void> {
  if (!props.baseId) {
    return
  }
  const config = relationConfig(field)
  if (!config) {
    return
  }
  relationLoading.value = { ...relationLoading.value, [field.fieldId]: true }
  try {
    const targetFields = props.fieldsByTableId?.[config.targetTableId] ?? []
    const labelField = targetFields.find((candidate) => candidate.fieldId === config.labelFieldId)
    const response = await runtimeApi.queryRecords(props.baseId, config.targetTableId, {
      filter: { kind: 'matchAll' },
      searchKeyword: searchKeyword.trim() || undefined,
      limit: 100
    })
    const options = response.records.map((target) => ({
      value: target.id,
      label: labelField
        ? displayFieldValue(labelField, target.fields[labelField.fieldId]) || target.id
        : target.id
    }))
    for (const item of props.record?.expandedRelations?.[field.fieldId] ?? []) {
      if (!options.some((option) => option.value === item.recordId)) {
        options.push({ value: item.recordId, label: item.label || item.recordId })
      }
    }
    relationOptions.value = { ...relationOptions.value, [field.fieldId]: options }
  } catch {
    relationOptions.value = { ...relationOptions.value, [field.fieldId]: [] }
  } finally {
    relationLoading.value = { ...relationLoading.value, [field.fieldId]: false }
  }
}

async function loadRelationOptions(): Promise<void> {
  for (const field of props.fields) {
    if (field.fieldType === 'relation') {
      await loadRelationFieldOptions(field)
    }
  }
}

function searchRelation(field: CatalogField, query: string): void {
  void loadRelationFieldOptions(field, query)
}


function attachmentItems(field: CatalogField): AttachmentItemMetadata[] {
  const value = draft[field.fieldId]
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter(
    (item): item is AttachmentItemMetadata =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as AttachmentItemMetadata).attachmentId === 'string'
  )
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

async function uploadAttachments(field: CatalogField, event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null
  const files = input?.files ? Array.from(input.files) : []
  if (files.length === 0) {
    return
  }
  attachmentUploading.value = true
  localError.value = null
  try {
    const current = [...attachmentItems(field)]
    const maxFiles =
      field.definition.type === 'attachment' ? field.definition.config.maxFiles : undefined
    if (maxFiles && current.length + files.length > maxFiles) {
      throw new Error(`${field.displayName} 最多允许 ${maxFiles} 个附件`)
    }
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const metadata = await runtimeApi.saveAttachment({
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        bytesBase64: bytesToBase64(bytes)
      })
      current.push(metadata)
    }
    draft[field.fieldId] = current
  } catch (cause) {
    localError.value = readableJimoErrorMessage(cause)
  } finally {
    attachmentUploading.value = false
    if (input) {
      input.value = ''
    }
  }
}

async function previewAttachment(
  field: CatalogField,
  metadata: AttachmentItemMetadata
): Promise<void> {
  localError.value = null
  if (isSafeGalleryImageMime(metadata.mimeType)) {
    const safeImages = listSafeGalleryImages(draft[field.fieldId])
    const images = safeImages.some((item) => item.attachmentId === metadata.attachmentId)
      ? safeImages
      : [metadata]
    const clickedIndex = images.findIndex(
      (item) => item.attachmentId === metadata.attachmentId
    )
    imagePreview.open(images, clickedIndex < 0 ? 0 : clickedIndex, {
      title: field.displayName
    })
    return
  }
  if (metadata.mimeType === 'image/svg+xml') {
    localError.value = '该文件类型暂不支持内联预览，请下载后查看'
    return
  }
  try {
    const attachment = await runtimeApi.readAttachmentBytes(metadata.attachmentId)
    const mimeType = attachment.metadata.mimeType
    if (isSafeGalleryImageMime(mimeType)) {
      const safeImages = listSafeGalleryImages(draft[field.fieldId])
      const images = safeImages.some((item) => item.attachmentId === metadata.attachmentId)
        ? safeImages
        : [metadata]
      const clickedIndex = images.findIndex(
        (item) => item.attachmentId === metadata.attachmentId
      )
      imagePreview.open(images, clickedIndex < 0 ? 0 : clickedIndex, {
        title: field.displayName
      })
      return
    }
    if (
      mimeType.startsWith('text/') ||
      mimeType === 'application/json' ||
      mimeType === 'application/xml'
    ) {
      if (attachmentPreviews.value[metadata.attachmentId]) {
        const next = { ...attachmentPreviews.value }
        delete next[metadata.attachmentId]
        attachmentPreviews.value = next
        return
      }
      const text = new TextDecoder().decode(base64ToBytes(attachment.bytesBase64))
      attachmentPreviews.value = {
        ...attachmentPreviews.value,
        [metadata.attachmentId]: { kind: 'text', content: text.slice(0, 5000) }
      }
      return
    }
    throw new Error('该文件类型暂不支持内联预览，请下载后查看')
  } catch (cause) {
    localError.value = readableJimoErrorMessage(cause)
  }
}

async function downloadAttachment(metadata: AttachmentItemMetadata): Promise<void> {
  localError.value = null
  try {
    const attachment = await runtimeApi.readAttachmentBytes(metadata.attachmentId)
    const bytes = base64ToBytes(attachment.bytesBase64)
    const blob = new Blob([bytes], { type: attachment.metadata.mimeType })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = attachment.metadata.fileName
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  } catch (cause) {
    localError.value = readableJimoErrorMessage(cause)
  }
}

function removeAttachment(field: CatalogField, attachmentId: string): void {
  draft[field.fieldId] = attachmentItems(field).filter(
    (item) => item.attachmentId !== attachmentId
  )
  const next = { ...attachmentPreviews.value }
  delete next[attachmentId]
  attachmentPreviews.value = next
}

function toggleMarkdown(fieldId: string): void {
  markdownPreview.value = {
    ...markdownPreview.value,
    [fieldId]: !markdownPreview.value[fieldId]
  }
}

function formatJson(fieldId: string): void {
  const raw = String(draft[fieldId] ?? '')
  try {
    draft[fieldId] = JSON.stringify(JSON.parse(raw) as unknown, null, 2)
    jsonError.value = null
  } catch {
    jsonError.value = 'JSON 格式不合法'
  }
}

function coerceForSave(field: CatalogField, value: unknown): unknown {
  if (field.fieldType === 'attachment') {
    return Array.isArray(value) ? value : []
  }
  if (field.fieldType === 'relation') {
    if (Array.isArray(value)) {
      return value
    }
    const relationValue = typeof value === 'string' ? value : String(value ?? '')
    if (relationValue.length === 0) {
      return null
    }
    const config = field.definition.type === 'relation' ? field.definition.config : null
    return config?.cardinality === 'MULTIPLE'
      ? relationValue.split(',').map((item) => item.trim()).filter(Boolean)
      : relationValue
  }
  if (value === null || value === undefined) {
    return null
  }
  if (field.fieldType === 'multi_select') {
    if (value === null) {
      return field.definition.nullable ? null : []
    }
    return Array.isArray(value) ? value : []
  }
  const raw = typeof value === 'string' ? value : String(value)
  if (raw.length === 0) {
    if (field.definition.nullable) {
      return null
    }
    throw new Error(`${field.displayName} 为必填项`)
  }
  if (field.fieldType === 'date') {
    return raw
  }
  if (field.fieldType === 'datetime') {
    const date = new Date(raw)
    if (Number.isNaN(date.getTime())) {
      throw new Error(`${field.displayName} 需要合法时间`)
    }
    return date.toISOString()
  }
  switch (field.fieldType) {
    case 'integer': {
      const number = Number(raw)
      if (!Number.isSafeInteger(number)) {
        throw new Error(`${field.displayName} 需要整数`)
      }
      return number
    }
    case 'decimal': {
      const number = Number(raw)
      if (!Number.isFinite(number)) {
        throw new Error(`${field.displayName} 需要数字`)
      }
      return number
    }
    case 'boolean':
      return raw === 'true'
    case 'json':
      return JSON.parse(raw) as unknown
    default:
      return raw
  }
}

function save(): void {
  if (attachmentUploading.value) {
    return
  }
  localError.value = null
  try {
    const fields: Record<string, unknown> = {}
    for (const field of props.fields) {
      fields[field.fieldId] = coerceForSave(field, draft[field.fieldId])
    }
    ownSavePending = draftRecordMeta.id !== null
    emit(
      'save',
      fields,
      draftRecordMeta.version === null ? undefined : { expectedVersion: draftRecordMeta.version }
    )
  } catch (cause) {
    ownSavePending = false
    localError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function hasOpenConfirmationModal(): boolean {
  if (typeof document === 'undefined') {
    return false
  }
  const dialogs = document.querySelectorAll<HTMLElement>(
    '.navigation-confirm-dialog, .navigation-confirm-backdrop'
  )
  return Array.from(dialogs).some((dialog) => {
    if (dialog.hidden || dialog.getAttribute('aria-hidden') === 'true') {
      return false
    }
    const style = window.getComputedStyle(dialog)
    return style.display !== 'none' && style.visibility !== 'hidden'
  })
}

function onRecordKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented) {
    return
  }
  if (
    !(event.ctrlKey || event.metaKey) ||
    event.altKey ||
    event.shiftKey ||
    event.key.toLowerCase() !== 's'
  ) {
    return
  }
  if (event.isComposing || event.keyCode === 229) {
    return
  }
  if (
    props.saving ||
    attachmentUploading.value ||
    props.shortcutDisabled ||
    hasOpenConfirmationModal()
  ) {
    return
  }
  event.preventDefault()
  save()
}

function setDraft(fieldId: string, value: unknown): void {
  draft[fieldId] = value
}

function close(): void {
  emit('update:visible', false)
}
</script>

<template>
  <component
    :is="embedded ? 'div' : 'a-drawer'"
    v-bind="drawerProps"
    @cancel="close"
    @keydown="onRecordKeydown"
  >
    <div class="record-form">
      <div v-if="record" class="record-meta">
        版本 {{ record.version }} · 创建 {{ new Date(record.createdAt).toLocaleString() }} · 更新
        {{ new Date(record.updatedAt).toLocaleString() }}
      </div>
      <a-alert v-if="localError || error" type="error" :show-icon="true">
        {{ localError ?? error }}
      </a-alert>
      <a-alert v-if="jsonError" type="warning" :show-icon="true">{{ jsonError }}</a-alert>
      <div
        v-if="externalChangeState"
        class="external-change-banner"
        :data-state="externalChangeState"
        role="status"
      >
        <span class="external-change-text">
          {{
            externalChangeState === 'deleted'
              ? '该记录已被外部删除，当前草稿仍会按打开时的版本提交。'
              : '该记录已被外部更新，保存时将按打开草稿时的版本校验，避免覆盖新数据。'
          }}
        </span>
        <button
          v-if="externalChangeState === 'updated'"
          type="button"
          class="form-link external-change-action"
          @click="loadLatestDraft"
        >
          加载最新数据
        </button>
      </div>

      <section
        v-for="field in fields"
        :key="field.fieldId"
        class="record-field"
        :data-field-id="field.fieldId"
      >
        <div class="field-heading">
          <span class="form-label">{{ field.displayName }}</span>
          <span class="field-heading-actions">
            <span class="field-type">{{ field.fieldType }}{{ field.unique ? ' · unique' : '' }}</span>
            <button
              v-if="field.fieldType === 'long_text'"
              type="button"
              class="form-link"
              @click="toggleMarkdown(field.fieldId)"
            >
              {{ markdownPreview[field.fieldId] ? '编辑' : 'Markdown 预览' }}
            </button>
            <button
              v-if="field.fieldType === 'json'"
              type="button"
              class="form-link"
              @click="formatJson(field.fieldId)"
            >
              格式化
            </button>
          </span>
        </div>

        <div v-if="field.fieldType === 'long_text' && markdownPreview[field.fieldId]" class="markdown-preview">
          <pre>{{ draftText(field) }}</pre>
        </div>
        <textarea
          v-else-if="field.fieldType === 'long_text' || field.fieldType === 'json'"
          :value="draftText(field)"
          class="field-textarea"
          :rows="field.fieldType === 'json' ? 6 : 4"
          :aria-label="field.displayName"
          @input="(event: Event) => setDraft(field.fieldId, (event.target as HTMLTextAreaElement).value)"
        />
        <div v-else-if="field.fieldType === 'boolean'" class="boolean-field-row">
          <a-switch
            size="small"
            :model-value="draft[field.fieldId] === true"
            :aria-label="field.displayName"
            @change="(value: string | number | boolean) => (draft[field.fieldId] = value === true)"
          />
          <span class="boolean-label">{{ draft[field.fieldId] === true ? '开启' : '关闭' }}</span>
        </div>
        <div
          v-else-if="field.fieldType === 'relation' && field.definition.type === 'relation'"
          class="relation-editor"
        >
          <a-select
            v-if="field.definition.config.cardinality === 'SINGLE'"
            :model-value="typeof draft[field.fieldId] === 'string' ? (draft[field.fieldId] as string) : undefined"
            allow-search
            allow-clear
            :loading="relationLoading[field.fieldId]"
            :aria-label="field.displayName"
            :options="relationOptions[field.fieldId] ?? []"
            placeholder="搜索并选择目标记录"
            @search="(query) => searchRelation(field, query)"
            @change="(value) => setDraft(field.fieldId, value)"
          />
          <a-select
            v-else
            :model-value="Array.isArray(draft[field.fieldId]) ? (draft[field.fieldId] as string[]) : []"
            multiple
            allow-search
            allow-clear
            :loading="relationLoading[field.fieldId]"
            :aria-label="field.displayName"
            :options="relationOptions[field.fieldId] ?? []"
            placeholder="搜索并选择目标记录（可多选）"
            @search="(query) => searchRelation(field, query)"
            @change="(value) => setDraft(field.fieldId, value)"
          />
          <div
            v-if="relationChipItems(field).length > 0"
            class="relation-jump-list"
          >
            <button
              v-for="item in relationChipItems(field)"
              :key="item.recordId"
              type="button"
              class="jt-entity-chip relation-jump-chip"
              :aria-label="`跳转到关联记录 ${item.label}`"
              @click="emit('navigate-relation', { targetTableId: field.definition.config.targetTableId, targetRecordId: item.recordId })"
            >
              <span>{{ item.label }}</span>
              <span aria-hidden="true">↗</span>
            </button>
          </div>
        </div>
        <div v-else-if="field.fieldType === 'attachment'" class="attachment-editor">
          <input
            type="file"
            multiple
            :aria-label="`上传 ${field.displayName} 附件`"
            :disabled="attachmentUploading"
            class="attachment-file-input"
            @change="(event) => uploadAttachments(field, event)"
          />
          <span v-if="attachmentUploading" class="field-hint">正在上传附件…</span>
          <ul v-if="attachmentItems(field).length > 0" class="attachment-list">
            <li v-for="item in attachmentItems(field)" :key="item.attachmentId" class="attachment-item">
              <span class="attachment-name" :title="item.fileName">{{ item.fileName }}</span>
              <span class="attachment-size">{{ formatBytes(item.sizeBytes) }}</span>
              <button type="button" class="form-link" @click="previewAttachment(field, item)">预览</button>
              <button type="button" class="form-link" @click="downloadAttachment(item)">下载</button>
              <button
                type="button"
                class="attachment-remove"
                :aria-label="`移除附件 ${item.fileName}`"
                @click="removeAttachment(field, item.attachmentId)"
              >
                ×
              </button>
            </li>
          </ul>
          <span v-else class="field-hint">尚未上传附件</span>
          <template v-for="item in attachmentItems(field)" :key="`preview-${item.attachmentId}`">
            <pre
              v-if="attachmentPreviews[item.attachmentId]?.kind === 'text'"
              class="attachment-text-preview"
            >{{ attachmentPreviews[item.attachmentId]?.content }}</pre>
          </template>
        </div>
        <a-select
          v-else-if="field.fieldType === 'single_select' && field.definition.type === 'single_select'"
          :model-value="draftText(field) || undefined"
          allow-clear
          :aria-label="field.displayName"
          :options="selectOptions(field)"
          placeholder="选择选项"
          @change="(value) => setDraft(field.fieldId, value)"
        >
          <template #option="{ data }">
            <span class="select-option">
              <span class="select-option-dot" :data-color="data.color" />
              <span>{{ data.label }}</span>
            </span>
          </template>
        </a-select>
        <a-select
          v-else-if="field.fieldType === 'multi_select' && field.definition.type === 'multi_select'"
          :model-value="Array.isArray(draft[field.fieldId]) ? (draft[field.fieldId] as string[]) : []"
          multiple
          allow-clear
          :aria-label="field.displayName"
          :options="selectOptions(field)"
          placeholder="选择选项（可多选）"
          @change="(value) => setDraft(field.fieldId, value)"
          @clear="setDraft(field.fieldId, null)"
        >
          <template #option="{ data }">
            <span class="select-option">
              <span class="select-option-dot" :data-color="data.color" />
              <span>{{ data.label }}</span>
            </span>
          </template>
        </a-select>
        <a-date-picker
          v-else-if="field.fieldType === 'date'"
          :model-value="draftText(field) || undefined"
          value-format="YYYY-MM-DD"
          allow-clear
          :aria-label="field.displayName"
          @change="(value) => setDraft(field.fieldId, value ?? '')"
        />
        <a-date-picker
          v-else-if="field.fieldType === 'datetime'"
          :model-value="draftText(field) || undefined"
          show-time
          value-format="YYYY-MM-DDTHH:mm:ss.SSS"
          allow-clear
          :aria-label="field.displayName"
          @change="(value) => setDraft(field.fieldId, value ?? '')"
        />
        <input
          v-else-if="field.fieldType === 'integer' || field.fieldType === 'decimal'"
          :value="draftText(field)"
          class="inspector-native-input tabular-nums"
          :type="field.fieldType === 'integer' ? 'number' : 'number'"
          :step="field.fieldType === 'integer' ? '1' : 'any'"
          :inputmode="field.fieldType === 'integer' ? 'numeric' : 'decimal'"
          :aria-label="field.displayName"
          @input="(event) => setDraft(field.fieldId, (event.target as HTMLInputElement).value)"
        />
        <div v-else-if="field.fieldType === 'url' || field.fieldType === 'email'" class="input-with-action">
          <input
            :value="draftText(field)"
            class="inspector-native-input"
            :type="field.fieldType === 'email' ? 'email' : 'url'"
            :aria-label="field.displayName"
            @input="(event) => setDraft(field.fieldId, (event.target as HTMLInputElement).value)"
          />
          <button
            v-if="draftText(field).trim().length > 0"
            type="button"
            class="input-action"
            :aria-label="`打开 ${field.displayName}`"
            title="打开链接"
            @click="openExternal(field, draft[field.fieldId])"
          >
            ↗
          </button>
        </div>
        <a-input
          v-else
          :model-value="draftText(field)"
          :aria-label="field.displayName"
          placeholder="输入值"
          @input="(value: string) => setDraft(field.fieldId, value)"
        />
      </section>

      <section
        v-if="showBacklinks"
        class="backlinks-section"
        aria-label="被引用记录"
      >
        <div class="backlinks-heading">
          <span class="backlinks-title">被引用记录（Backlinks）</span>
          <span v-if="backlinks.length > 0" class="backlinks-group-count">{{ backlinks.length }} 组</span>
        </div>
        <div
          v-if="backlinksLoading && !backlinksLoaded"
          class="backlinks-status"
          role="status"
        >
          正在加载被引用记录…
        </div>
        <div v-else-if="backlinksError" class="backlinks-error" role="alert">
          <span>{{ backlinksError }}</span>
          <button type="button" class="form-link" @click="loadBacklinks()">重试</button>
        </div>
        <template v-else>
          <div
            v-for="group in backlinks"
            :key="`${group.sourceTableId}:${group.sourceFieldId}`"
            class="backlink-group"
          >
            <div class="backlink-group-heading">
              <span class="backlink-source">
                {{ group.sourceTableName }} · {{ group.sourceFieldName }}
              </span>
              <span class="backlink-count-badge">{{ group.totalCount }}</span>
            </div>
            <ul class="backlink-list">
              <li v-for="item in group.records" :key="item.recordId">
                <button
                  type="button"
                  class="backlink-item"
                  :aria-label="`跳转到被引用记录 ${item.label}`"
                  @click="emit('navigate-relation', { targetTableId: group.sourceTableId, targetRecordId: item.recordId })"
                >
                  <span class="backlink-label">{{ item.label }}</span>
                  <span aria-hidden="true">↗</span>
                </button>
              </li>
            </ul>
            <div
              v-if="group.totalCount > group.records.length"
              class="backlink-truncated"
            >
              仅展示最近 {{ group.records.length }} 条，共 {{ group.totalCount }} 条
            </div>
          </div>
        </template>
      </section>

      <footer class="form-actions">
        <button type="button" class="form-link" @click="close">取消</button>
        <a-button
          type="primary"
          :loading="saving"
          :disabled="saving || attachmentUploading"
          @click="save"
        >
          保存记录
        </a-button>
      </footer>
    </div>
  </component>
</template>

<style scoped>
.record-form {
  display: flex;
  flex-direction: column;
  gap: var(--jt-space-3);
}

.meta-line {
  color: var(--jt-text-secondary);
  font-size: 11px;
}

.record-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.field-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.field-heading-actions {
  display: inline-flex;
  flex-shrink: 0;
  align-items: baseline;
  gap: 6px;
}

.form-label {
  flex: 1;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
}

.field-type {
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 11px;
}

.field-textarea {
  box-sizing: border-box;
  width: 100%;
  padding: 6px 10px;
  resize: vertical;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  font-weight: 400;
  line-height: 18px;
}

.inspector-native-input {
  box-sizing: border-box;
  width: 100%;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  outline: none;
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  font-weight: 400;
  line-height: 18px;
}

.inspector-native-input:focus {
  border-color: var(--ring);
}

.field-textarea:focus-visible,
.inspector-native-input:focus-visible {
  outline: none;
  border-color: var(--ring);
}

.boolean-field-row {
  display: inline-flex;
  min-height: 28px;
  align-items: center;
  gap: 8px;
}

.boolean-label {
  display: inline-flex;
  align-items: center;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  line-height: 1;
}

.input-with-action {
  display: flex;
  align-items: center;
  gap: 6px;
}

.input-with-action .inspector-native-input {
  flex: 1;
}

.input-action {
  display: inline-flex;
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: transparent;
  color: var(--muted-foreground);
  cursor: pointer;
}

.input-action:hover {
  background: var(--accent);
  color: var(--foreground);
}

.select-option {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.select-option-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--muted-foreground);
}

.select-option-dot[data-color='blue'],
.select-option-dot[data-color='cyan'],
.select-option-dot[data-color='teal'] {
  background: color-mix(in srgb, var(--callout-note) 55%, var(--muted-foreground));
}

.select-option-dot[data-color='green'],
.select-option-dot[data-color='lime'] {
  background: color-mix(in srgb, var(--status-success) 55%, var(--muted-foreground));
}

.select-option-dot[data-color='amber'],
.select-option-dot[data-color='orange'],
.select-option-dot[data-color='yellow'] {
  background: color-mix(in srgb, var(--status-warning) 55%, var(--muted-foreground));
}

.select-option-dot[data-color='red'],
.select-option-dot[data-color='pink'] {
  background: color-mix(in srgb, var(--destructive) 50%, var(--muted-foreground));
}

.select-option-dot[data-color='purple'] {
  background: color-mix(in srgb, var(--callout-important) 55%, var(--muted-foreground));
}

.field-textarea:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.record-meta {
  padding: 7px 9px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: color-mix(in srgb, var(--foreground) 3%, var(--background));
  color: var(--muted-foreground);
  font-size: 11px;
  line-height: 1.5;
}

.external-change-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border: 1px solid var(--jt-warning-border);
  border-radius: 5px;
  background: var(--jt-warning-bg);
  color: var(--jt-warning);
  font-size: 11px;
  line-height: 1.5;
}

.external-change-banner[data-state='deleted'] {
  border-color: var(--jt-danger-border);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
}

.external-change-text {
  flex: 1;
}

.external-change-action {
  flex-shrink: 0;
  color: inherit;
}

.form-link {
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.form-link:hover,
.form-link:focus-visible {
  background: var(--accent);
  color: var(--foreground);
  outline: none;
}

.markdown-preview {
  min-height: 80px;
  padding: var(--jt-space-3);
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-md);
  background: var(--jt-surface-subtle);
  color: var(--jt-text);
}

.markdown-preview pre {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--jt-font-ui);
  font-size: 12px;
  line-height: 1.7;
}

.field-hint {
  color: var(--jt-text-muted);
  font-size: 10px;
}

.attachment-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.attachment-file-input {
  color: var(--jt-text-secondary);
  font-size: 11px;
}

.attachment-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.attachment-item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 60px auto auto 22px;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-sm);
  background: var(--jt-surface-subtle);
}

.attachment-name {
  overflow: hidden;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.attachment-size {
  color: var(--jt-text-muted);
  font-size: 10px;
  text-align: right;
}

.attachment-remove {
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  cursor: pointer;
}

.attachment-remove:hover {
  color: var(--jt-danger);
  background: var(--jt-danger-bg);
}

.attachment-text-preview {
  max-height: 160px;
  margin: 0;
  padding: 8px;
  overflow: auto;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-sm);
  background: var(--jt-surface-subtle);
  color: var(--jt-text-secondary);
  font-family: var(--jt-font-mono);
  font-size: 10px;
  white-space: pre-wrap;
}

.form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  padding-top: var(--jt-space-3);
  border-top: 1px solid var(--jt-border);
}

.relation-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.relation-jump-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.jt-entity-chip.relation-jump-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 7px;
  border: 1px solid var(--jt-border);
  border-radius: 999px;
  background: var(--jt-surface-subtle);
  color: var(--jt-text);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  line-height: 18px;
  cursor: pointer;
}

.jt-entity-chip.relation-jump-chip:hover {
  border-color: var(--ring);
  color: var(--foreground);
}

.jt-entity-chip.relation-jump-chip:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.backlinks-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: var(--jt-space-3);
  border-top: 1px solid var(--jt-border);
}

.backlinks-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.backlinks-title {
  color: var(--jt-text);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  font-weight: 600;
}

.backlinks-group-count,
.backlink-count-badge {
  display: inline-flex;
  min-width: 18px;
  align-items: center;
  justify-content: center;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--muted-foreground);
  font-size: 10px;
  line-height: 18px;
}

.backlinks-status,
.backlink-truncated {
  color: var(--jt-text-muted);
  font-size: 10px;
  line-height: 1.5;
}

.backlinks-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--jt-danger-border);
  border-radius: var(--jt-radius-sm);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
  font-size: 11px;
}

.backlink-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 7px 8px;
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-md);
  background: var(--jt-surface-subtle);
}

.backlink-group-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.backlink-source {
  overflow: hidden;
  color: var(--jt-text-secondary);
  font-size: 11px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.backlink-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.backlink-item {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 3px 6px;
  border: 1px solid transparent;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  text-align: left;
  cursor: pointer;
}

.backlink-item:hover {
  border-color: var(--jt-border);
  background: var(--accent);
}

.backlink-item:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.backlink-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
