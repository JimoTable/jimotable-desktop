<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type {
  InstantiateStarterTemplateInput,
  StarterTemplateSummary
} from '@shared/templates/starter-template-types'
import TemplateDetailModal from './TemplateDetailModal.vue'
import {
  STARTER_TEMPLATE_CATEGORY_LABELS as categoryLabels,
  STARTER_TEMPLATE_VIEW_TYPE_LABELS as viewTypeLabels
} from '../templates/starter-template-labels'

type CreateBaseMode = 'blank' | 'template'

const props = withDefaults(
  defineProps<{
    visible: boolean
    initialMode?: CreateBaseMode
    initialTemplateId?: string | null
    templates: StarterTemplateSummary[]
    templatesLoading?: boolean
    templatesError?: string | null
    submitting?: boolean
    error?: string | null
  }>(),
  {
    initialMode: 'blank',
    initialTemplateId: null,
    templatesLoading: false,
    templatesError: null,
    submitting: false,
    error: null
  }
)

const emit = defineEmits<{
  'update:visible': [value: boolean]
  'submit-blank': [displayName: string]
  'submit-template': [input: InstantiateStarterTemplateInput]
  'retry-templates': []
}>()

const mode = ref<CreateBaseMode>('blank')
const baseName = ref('')
const selectedTemplateId = ref<string | null>(null)
const includeSampleRecords = ref(true)
const nameEditedManually = ref(false)
const isComposing = ref(false)
const detailVisible = ref(false)
const localError = ref<string | null>(null)
const blankInputRef = ref<HTMLInputElement | null>(null)
const templateInputRef = ref<HTMLInputElement | null>(null)

const selectedTemplate = computed<StarterTemplateSummary | null>(
  () => props.templates.find((template) => template.id === selectedTemplateId.value) ?? null
)
const displayedError = computed(() => props.error ?? localError.value)
const showEmptyTemplateState = computed(
  () =>
    !props.templatesLoading &&
    !props.templatesError &&
    props.templates.length === 0
)

function ensureTemplateSelection(): void {
  if (props.templates.length === 0) {
    selectedTemplateId.value = null
    return
  }
  const currentValid =
    selectedTemplateId.value !== null &&
    props.templates.some((template) => template.id === selectedTemplateId.value)
  if (currentValid) {
    return
  }
  const initialValid =
    typeof props.initialTemplateId === 'string' &&
    props.templates.some((template) => template.id === props.initialTemplateId)
      ? props.initialTemplateId
      : null
  selectedTemplateId.value = initialValid ?? props.templates[0]?.id ?? null
}

function applyTemplateNameFromSelection(): void {
  if (nameEditedManually.value) {
    return
  }
  const template = selectedTemplate.value
  if (template) {
    baseName.value = template.name
  }
}

async function focusBlankInput(): Promise<void> {
  await nextTick()
  blankInputRef.value?.focus?.()
}

async function focusTemplateInput(): Promise<void> {
  await nextTick()
  templateInputRef.value?.focus?.()
}

function selectMode(nextMode: CreateBaseMode): void {
  if (mode.value === nextMode) {
    return
  }
  mode.value = nextMode
  detailVisible.value = false
  localError.value = null
  if (nextMode === 'blank') {
    if (!nameEditedManually.value) {
      baseName.value = ''
    }
    void focusBlankInput()
    return
  }
  ensureTemplateSelection()
  applyTemplateNameFromSelection()
  void focusTemplateInput()
}

function selectTemplate(templateId: string): void {
  selectedTemplateId.value = templateId
  detailVisible.value = false
  localError.value = null
  applyTemplateNameFromSelection()
}

function openDetail(): void {
  if (props.submitting || !selectedTemplate.value) {
    return
  }
  detailVisible.value = true
}

function onNameInput(event: Event): void {
  baseName.value = (event.target as HTMLInputElement).value
  nameEditedManually.value = true
  localError.value = null
}

function onSampleRecordsChange(event: Event): void {
  includeSampleRecords.value = (event.target as HTMLInputElement).checked
}

function onInputEnter(event: KeyboardEvent): void {
  if (isComposing.value || event.isComposing || event.keyCode === 229) {
    return
  }
  event.preventDefault()
  submit()
}

function onCompositionStart(): void {
  isComposing.value = true
}

function onCompositionEnd(): void {
  isComposing.value = false
}

function submit(): void {
  if (props.submitting) {
    return
  }
  const name = baseName.value.trim()
  if (!name) {
    localError.value = '请输入 Base 名称'
    return
  }
  if (name.length > 120) {
    localError.value = 'Base 名称不能超过 120 个字符'
    return
  }
  if (mode.value === 'blank') {
    localError.value = null
    detailVisible.value = false
    emit('submit-blank', name)
    return
  }
  const template = selectedTemplate.value
  if (!template) {
    localError.value = '请选择模板'
    return
  }
  localError.value = null
  detailVisible.value = false
  emit('submit-template', {
    templateId: template.id,
    displayName: name,
    includeSampleRecords: includeSampleRecords.value
  })
}

function requestClose(): void {
  if (props.submitting) {
    return
  }
  detailVisible.value = false
  emit('update:visible', false)
}

function onVisibleChange(value: boolean): void {
  if (!value) {
    requestClose()
  }
}

watch(
  () => props.visible,
  async (visible) => {
    if (!visible) {
      isComposing.value = false
      detailVisible.value = false
      localError.value = null
      return
    }
    mode.value = props.initialMode
    baseName.value = ''
    selectedTemplateId.value = props.initialTemplateId ?? null
    includeSampleRecords.value = true
    nameEditedManually.value = false
    isComposing.value = false
    detailVisible.value = false
    localError.value = null
    ensureTemplateSelection()
    if (mode.value === 'template') {
      applyTemplateNameFromSelection()
      void focusTemplateInput()
    } else {
      await focusBlankInput()
    }
  },
  { immediate: true }
)

watch(
  () => props.templates,
  () => {
    if (!props.visible || mode.value !== 'template') {
      return
    }
    ensureTemplateSelection()
    applyTemplateNameFromSelection()
  }
)

watch(
  () => [selectedTemplateId.value, selectedTemplate.value?.id ?? null] as const,
  () => {
    detailVisible.value = false
  }
)

watch(
  () => props.submitting,
  (submitting) => {
    if (submitting) {
      detailVisible.value = false
    }
  }
)
</script>

<template>
  <a-modal
    :visible="visible"
    title="新建 Base"
    :width="mode === 'blank' ? 440 : 680"
    :footer="false"
    :mask-closable="!submitting"
    :closable="!submitting"
    @cancel="requestClose"
    @update:visible="onVisibleChange"
  >
    <div class="create-base-modal">
      <div class="mode-segmented" role="group" aria-label="Base 创建方式">
        <button
          type="button"
          class="mode-option"
          data-mode="blank"
          :class="{ active: mode === 'blank' }"
          :aria-pressed="mode === 'blank'"
          :disabled="submitting"
          @click="selectMode('blank')"
        >
          空白创建
        </button>
        <button
          type="button"
          class="mode-option"
          data-mode="template"
          :class="{ active: mode === 'template' }"
          :aria-pressed="mode === 'template'"
          :disabled="submitting"
          @click="selectMode('template')"
        >
          从模板创建
        </button>
      </div>

      <div v-if="mode === 'blank'" class="blank-panel">
        <label class="field-label" for="create-base-blank-name">Base 名称</label>
        <input
          id="create-base-blank-name"
          ref="blankInputRef"
          class="name-input"
          type="text"
          :value="baseName"
          placeholder="例如：产品运营"
          aria-label="Base 名称"
          autocomplete="off"
          :disabled="submitting"
          @input="onNameInput"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
          @keydown.enter="onInputEnter"
        />
        <p class="field-hint">
          输入名称后按 Enter 即可创建空白 Base，随后可继续添加数据表、字段与视图。
        </p>
      </div>

      <div v-else class="template-panel">
        <div class="template-picker">
          <div class="template-picker-head">
            <span class="field-label">内置场景模板</span>
            <span class="template-count">{{ templates.length }} 套</span>
          </div>
          <div v-if="templatesLoading && templates.length === 0" class="template-state" role="status">
            正在加载模板…
          </div>
          <div v-else-if="templatesError" class="template-state error" role="alert">
            <span>模板加载失败：{{ templatesError }}</span>
            <button
              type="button"
              class="retry-button"
              @click="emit('retry-templates')"
            >
              重试
            </button>
          </div>
          <div v-else-if="showEmptyTemplateState" class="template-state">
            暂无可用模板
          </div>
          <ul v-else class="template-list" role="listbox" aria-label="选择模板">
            <li v-for="template in templates" :key="template.id">
              <button
                type="button"
                class="template-list-item"
                :class="{ active: template.id === selectedTemplateId }"
                :data-template-id="template.id"
                role="option"
                :aria-selected="template.id === selectedTemplateId"
                :disabled="submitting"
                @click="selectTemplate(template.id)"
              >
                <span class="template-list-title">{{ template.name }}</span>
                <span class="template-list-meta">
                  {{ categoryLabels[template.category] }} · {{ template.tableCount }} 张表
                </span>
              </button>
            </li>
          </ul>
        </div>

        <div class="template-preview">
          <div v-if="templatesLoading && templates.length === 0" class="template-state">
            正在加载模板概述…
          </div>
          <template v-else-if="selectedTemplate">
            <header class="preview-header">
              <div class="preview-title-row">
                <h2>{{ selectedTemplate.name }}</h2>
                <span class="preview-category">
                  {{ categoryLabels[selectedTemplate.category] }}
                </span>
              </div>
              <p class="preview-description">{{ selectedTemplate.description }}</p>
              <div class="preview-views">
                <span
                  v-for="viewType in selectedTemplate.viewTypes"
                  :key="viewType"
                  class="view-badge"
                >
                  {{ viewTypeLabels[viewType] }}
                </span>
              </div>
            </header>

            <section class="preview-tables" aria-label="包含数据表">
              <span class="preview-tables-label">包含数据表</span>
              <div class="preview-table-pills">
                <span
                  v-for="table in selectedTemplate.tables"
                  :key="table.key"
                  class="preview-table-chip"
                >
                  {{ table.displayName }}
                </span>
              </div>
            </section>

            <button
              type="button"
              class="preview-detail-link"
              :disabled="submitting"
              @click="openDetail"
            >
              查看完整详情
            </button>
          </template>
          <div v-else class="template-state">选择左侧模板查看概要</div>
        </div>
      </div>

      <div v-if="mode === 'template'" class="template-form-row">
        <label class="name-field">
          <span class="field-label">新 Base 名称</span>
          <input
            ref="templateInputRef"
            class="name-input"
            type="text"
            :value="baseName"
            placeholder="例如：客户 CRM"
            aria-label="Base 名称"
            autocomplete="off"
            :disabled="submitting"
            @input="onNameInput"
            @compositionstart="onCompositionStart"
            @compositionend="onCompositionEnd"
            @keydown.enter="onInputEnter"
          />
        </label>
        <label class="sample-checkbox">
          <input
            type="checkbox"
            :checked="includeSampleRecords"
            :disabled="submitting"
            @change="onSampleRecordsChange"
          />
          <span>包含示例数据</span>
        </label>
      </div>

      <p v-if="displayedError" class="create-base-error" role="alert">{{ displayedError }}</p>

      <footer class="create-base-footer">
        <button
          type="button"
          class="footer-button secondary"
          :disabled="submitting"
          @click="requestClose"
        >
          取消
        </button>
        <button
          type="button"
          class="footer-button primary"
          :disabled="submitting || (mode === 'template' && !selectedTemplate)"
          @click="submit"
        >
          {{
            submitting
              ? '正在创建…'
              : mode === 'template'
                ? '使用此模板创建 Base'
                : '创建 Base'
          }}
        </button>
      </footer>
    </div>

    <TemplateDetailModal
      v-model:visible="detailVisible"
      :template="selectedTemplate"
      :show-use-action="false"
    />
  </a-modal>
</template>

<style scoped>
.create-base-modal {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.mode-segmented {
  display: inline-flex;
  align-self: flex-start;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--secondary);
}

.mode-option {
  height: 28px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
}

.mode-option:hover:not(:disabled),
.mode-option:focus-visible:not(:disabled) {
  color: var(--foreground);
  outline: none;
}

.mode-option.active {
  background: var(--background);
  box-shadow: var(--jt-shadow-low);
  color: var(--foreground);
  font-weight: 600;
}

.mode-option:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.mode-option:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.blank-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  color: var(--foreground);
  font-size: 12px;
  font-weight: 500;
}

.field-hint {
  margin: 2px 0 0;
  color: var(--muted-foreground);
  font-size: 12px;
  line-height: 1.6;
}

.name-input {
  box-sizing: border-box;
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 13px;
  line-height: 20px;
  outline: none;
}

.name-input::placeholder {
  color: var(--muted-foreground);
}

.name-input:focus {
  border-color: var(--ring);
  box-shadow: var(--jt-focus-ring);
}

.name-input:disabled {
  background: var(--secondary);
  cursor: not-allowed;
}

.template-panel {
  display: grid;
  min-height: 0;
  grid-template-columns: 260px minmax(0, 1fr);
  gap: 14px;
}

.template-picker,
.template-preview {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--sidebar);
}

.template-picker {
  max-height: 360px;
}

.template-picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.template-count {
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.template-list {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.template-list-item {
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: var(--jt-radius-md);
  background: transparent;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  text-align: left;
  cursor: pointer;
}

.template-list-item:hover:not(:disabled),
.template-list-item:focus-visible:not(:disabled) {
  background: var(--accent);
  outline: none;
}

.template-list-item.active {
  border-color: var(--border);
  background: var(--background);
  box-shadow: var(--jt-shadow-low);
}

.template-list-item:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.template-list-item:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.template-list-title {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.5;
}

.template-list-meta {
  color: var(--muted-foreground);
  font-size: 10.5px;
  line-height: 1.5;
}

.template-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px 12px;
  color: var(--muted-foreground);
  font-size: 12px;
  text-align: center;
}

.template-state.error {
  color: var(--destructive);
}

.retry-button {
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.retry-button:hover,
.retry-button:focus-visible {
  background: var(--accent);
  outline: none;
}

.preview-header {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.preview-title-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.preview-title-row h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
}

.preview-category {
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-round);
  background: var(--muted);
  color: var(--muted-foreground);
  font-size: 10px;
}

.preview-description {
  margin: 0;
  color: var(--muted-foreground);
  font-size: 11.5px;
  line-height: 1.6;
}

.preview-views {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.view-badge {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--secondary);
  color: var(--muted-foreground);
  font-size: 10px;
  line-height: 1.6;
}

.preview-tables {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.preview-tables-label {
  color: var(--muted-foreground);
  font-size: 10.5px;
}

.preview-table-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.preview-table-chip {
  padding: 2px 8px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--background);
  color: var(--foreground);
  font-size: 11px;
  line-height: 1.6;
}

.preview-detail-link {
  align-self: flex-start;
  margin-top: auto;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 11.5px;
  cursor: pointer;
}

.preview-detail-link:hover:not(:disabled),
.preview-detail-link:focus-visible:not(:disabled) {
  text-decoration: underline;
  outline: none;
}

.preview-detail-link:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.preview-detail-link:disabled {
  color: var(--muted-foreground);
  cursor: not-allowed;
  opacity: 0.6;
}

.template-form-row {
  display: flex;
  align-items: flex-end;
  gap: 14px;
}

.name-field {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 5px;
}

.sample-checkbox {
  display: inline-flex;
  height: 32px;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
  color: var(--foreground);
  font-size: 12.5px;
  cursor: pointer;
}

.sample-checkbox input {
  width: 14px;
  height: 14px;
  accent-color: var(--primary);
}

.create-base-error {
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--jt-danger-border);
  border-radius: var(--jt-radius-sm);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
  font-size: 11.5px;
  line-height: 1.5;
}

.create-base-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 2px;
}

.footer-button {
  height: 30px;
  padding: 0 14px;
  border-radius: var(--jt-radius-md);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.footer-button.secondary {
  border: 1px solid var(--border);
  background: var(--background);
  color: var(--foreground);
}

.footer-button.secondary:hover:not(:disabled),
.footer-button.secondary:focus-visible:not(:disabled) {
  background: var(--accent);
  outline: none;
}

.footer-button.primary {
  border: 0;
  background: var(--primary);
  color: var(--primary-foreground);
  font-weight: 600;
}

.footer-button.primary:hover:not(:disabled),
.footer-button.primary:focus-visible:not(:disabled) {
  background: color-mix(in srgb, var(--primary) 86%, var(--background));
  outline: none;
}

.footer-button:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.footer-button:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

@media (max-width: 720px) {
  .template-panel {
    grid-template-columns: minmax(0, 1fr);
  }

  .template-form-row {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
