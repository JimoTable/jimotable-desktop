<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { CatalogField } from '@shared/catalog/catalog-types'
import type { BatchFieldPatch } from '../stores/records-store'
import { parseClipboardValueForField } from '../query/cell-clipboard-codec'

const props = withDefaults(
  defineProps<{
    visible: boolean
    fields: CatalogField[]
    selectedCount: number
    saving?: boolean
    error?: string | null
  }>(),
  {
    saving: false,
    error: null
  }
)

const emit = defineEmits<{
  'update:visible': [visible: boolean]
  submit: [payload: { fieldId: string; patch: BatchFieldPatch }]
}>()

const editableFields = computed(() =>
  props.fields.filter(
    (field) =>
      !field.unique &&
      field.fieldType !== 'relation' &&
      field.fieldType !== 'attachment'
  )
)

const selectedFieldId = ref<string | null>(null)
const mode = ref<'set' | 'clear'>('set')
const multiMode = ref<'replace' | 'append' | 'remove' | 'clear'>('replace')
const rawValue = ref('')
const booleanValue = ref(false)
const singleSelectValue = ref('')
const multiSelected = ref<string[]>([])
const validationError = ref<string | null>(null)

const selectedField = computed<CatalogField | null>(
  () =>
    editableFields.value.find((field) => field.fieldId === selectedFieldId.value) ??
    editableFields.value[0] ??
    null
)

const displayError = computed(() => validationError.value ?? props.error ?? null)

const modalVisible = computed({
  get: () => props.visible,
  set: (value: boolean) => emit('update:visible', value)
})

const selectOptions = computed(() => {
  const field = selectedField.value
  if (
    !field ||
    (field.definition.type !== 'single_select' &&
      field.definition.type !== 'multi_select')
  ) {
    return []
  }
  return field.definition.config.options
})

function resetValueState(): void {
  validationError.value = null
  mode.value = 'set'
  multiMode.value = 'replace'
  rawValue.value = ''
  booleanValue.value = false
  singleSelectValue.value = ''
  multiSelected.value = []
}

function ensureSelectedField(): void {
  if (
    !editableFields.value.some((field) => field.fieldId === selectedFieldId.value)
  ) {
    selectedFieldId.value = editableFields.value[0]?.fieldId ?? null
  }
}

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      return
    }
    validationError.value = null
    ensureSelectedField()
    resetValueState()
  },
  { immediate: true }
)

watch(
  editableFields,
  () => {
    ensureSelectedField()
  },
  { immediate: true }
)

watch(selectedFieldId, () => {
  resetValueState()
})

function close(): void {
  emit('update:visible', false)
}

const inputLabel = computed(() =>
  selectedField.value ? `${selectedField.value.displayName} 的值` : '字段值'
)

function submit(): void {
  const field = selectedField.value
  if (!field) {
    validationError.value = '没有可批量编辑的字段'
    return
  }
  validationError.value = null
  if (field.fieldType === 'multi_select') {
    if (multiMode.value === 'clear') {
      if (!field.definition.nullable) {
        validationError.value = `字段「${field.displayName}」不允许为空，无法清空`
        return
      }
      emit('submit', {
        fieldId: field.fieldId,
        patch: { mode: 'clear' }
      })
      return
    }
    if (
      (multiMode.value === 'append' || multiMode.value === 'remove') &&
      multiSelected.value.length === 0
    ) {
      validationError.value = '请至少选择一个选项'
      return
    }
    emit('submit', {
      fieldId: field.fieldId,
      patch: { mode: multiMode.value, values: [...multiSelected.value] }
    })
    return
  }
  if (mode.value === 'clear') {
    if (!field.definition.nullable) {
      validationError.value = `字段「${field.displayName}」不允许为空，无法清空`
      return
    }
    emit('submit', { fieldId: field.fieldId, patch: { mode: 'clear' } })
    return
  }
  if (field.fieldType === 'boolean') {
    emit('submit', {
      fieldId: field.fieldId,
      patch: { mode: 'set', value: booleanValue.value }
    })
    return
  }
  if (field.fieldType === 'single_select') {
    if (singleSelectValue.value.length === 0) {
      validationError.value = '请选择单选选项'
      return
    }
    emit('submit', {
      fieldId: field.fieldId,
      patch: { mode: 'set', value: singleSelectValue.value }
    })
    return
  }
  const rawText = String(rawValue.value ?? '')
  const trimmed = rawText.trim()
  if (trimmed.length === 0) {
    validationError.value = '请输入字段值'
    return
  }
  if (field.fieldType === 'short_text' || field.fieldType === 'long_text') {
    emit('submit', {
      fieldId: field.fieldId,
      patch: { mode: 'set', value: trimmed }
    })
    return
  }
  const parsed = parseClipboardValueForField(field, rawText)
  if (!parsed.ok) {
    validationError.value = parsed.error
    return
  }
  emit('submit', {
    fieldId: field.fieldId,
    patch: { mode: 'set', value: parsed.value }
  })
}
</script>

<template>
  <a-modal
    v-model:visible="modalVisible"
    title="批量编辑"
    :width="520"
    :footer="false"
    unmount-on-close
  >
    <div class="batch-edit-modal">
      <p v-if="editableFields.length === 0" class="batch-edit-empty" role="status">
        当前数据表没有可批量编辑的字段（唯一、关联与附件字段不支持批量编辑）。
      </p>
      <template v-else>
        <p class="batch-edit-intro">
          将对已选 {{ selectedCount }} 条记录批量修改字段值。
        </p>

        <label class="batch-edit-field">
          <span class="batch-edit-label">目标字段</span>
          <select
            v-model="selectedFieldId"
            class="batch-edit-select"
            aria-label="批量编辑字段"
          >
            <option
              v-for="field in editableFields"
              :key="field.fieldId"
              :value="field.fieldId"
            >
              {{ field.displayName }}（{{ field.fieldType }}）
            </option>
          </select>
        </label>

        <template v-if="selectedField">
          <div v-if="selectedField.fieldType === 'multi_select'" class="batch-edit-section">
            <span class="batch-edit-label">多选操作方式</span>
            <div class="batch-edit-modes" role="group" aria-label="多选操作方式">
              <button
                type="button"
                class="batch-edit-mode"
                :class="{ active: multiMode === 'replace' }"
                :aria-pressed="multiMode === 'replace'"
                @click="multiMode = 'replace'"
              >
                替换为
              </button>
              <button
                type="button"
                class="batch-edit-mode"
                :class="{ active: multiMode === 'append' }"
                :aria-pressed="multiMode === 'append'"
                @click="multiMode = 'append'"
              >
                追加选项
              </button>
              <button
                type="button"
                class="batch-edit-mode"
                :class="{ active: multiMode === 'remove' }"
                :aria-pressed="multiMode === 'remove'"
                @click="multiMode = 'remove'"
              >
                移除选项
              </button>
              <button
                type="button"
                class="batch-edit-mode"
                :class="{ active: multiMode === 'clear' }"
                :aria-pressed="multiMode === 'clear'"
                :disabled="!selectedField.definition.nullable"
                :title="
                  selectedField.definition.nullable
                    ? '清空字段值'
                    : '该字段不允许为空，无法清空'
                "
                @click="multiMode = 'clear'"
              >
                清空字段
              </button>
            </div>
            <p v-if="multiMode === 'clear'" class="batch-edit-hint">
              将清空所选记录中的「{{ selectedField.displayName }}」字段。
            </p>
            <div
              v-else
              class="batch-edit-options"
              role="group"
              aria-label="多选选项"
            >
              <label
                v-for="option in selectOptions"
                :key="option.key"
                class="batch-edit-option"
              >
                <input
                  v-model="multiSelected"
                  type="checkbox"
                  :value="option.key"
                  :aria-label="`选项 ${option.label}`"
                />
                <span>{{ option.label }}</span>
              </label>
            </div>
          </div>

          <div v-else class="batch-edit-section">
            <span class="batch-edit-label">修改方式</span>
            <div class="batch-edit-modes" role="group" aria-label="修改方式">
              <button
                type="button"
                class="batch-edit-mode"
                :class="{ active: mode === 'set' }"
                :aria-pressed="mode === 'set'"
                @click="mode = 'set'"
              >
                设为指定值
              </button>
              <button
                type="button"
                class="batch-edit-mode"
                :class="{ active: mode === 'clear' }"
                :aria-pressed="mode === 'clear'"
                :disabled="!selectedField.definition.nullable"
                :title="
                  selectedField.definition.nullable
                    ? '清空字段值'
                    : '该字段不允许为空，无法清空'
                "
                @click="mode = 'clear'"
              >
                清空字段
              </button>
            </div>

            <template v-if="mode === 'set'">
              <label
                v-if="selectedField.fieldType === 'boolean'"
                class="batch-edit-boolean"
              >
                <input
                  v-model="booleanValue"
                  type="checkbox"
                  aria-label="布尔值"
                />
                <span>{{ booleanValue ? '是' : '否' }}</span>
              </label>
              <select
                v-else-if="selectedField.fieldType === 'single_select'"
                v-model="singleSelectValue"
                class="batch-edit-select"
                aria-label="单选选项"
              >
                <option value="">请选择选项</option>
                <option
                  v-for="option in selectOptions"
                  :key="option.key"
                  :value="option.key"
                >
                  {{ option.label }}
                </option>
              </select>
              <textarea
                v-else-if="
                  selectedField.fieldType === 'long_text' ||
                  selectedField.fieldType === 'json'
                "
                v-model="rawValue"
                class="batch-edit-textarea"
                rows="3"
                :placeholder="
                  selectedField.fieldType === 'json'
                    ? '请输入 JSON'
                    : '请输入文本'
                "
                :aria-label="inputLabel"
              />
              <input
                v-else-if="
                  selectedField.fieldType === 'integer' ||
                  selectedField.fieldType === 'decimal'
                "
                v-model="rawValue"
                class="batch-edit-input"
                type="number"
                :step="selectedField.fieldType === 'integer' ? '1' : 'any'"
                :aria-label="inputLabel"
              />
              <input
                v-else-if="selectedField.fieldType === 'date'"
                v-model="rawValue"
                class="batch-edit-input"
                type="date"
                :aria-label="inputLabel"
              />
              <input
                v-else-if="selectedField.fieldType === 'datetime'"
                v-model="rawValue"
                class="batch-edit-input"
                type="datetime-local"
                step="0.001"
                :aria-label="inputLabel"
              />
              <input
                v-else
                v-model="rawValue"
                class="batch-edit-input"
                type="text"
                :placeholder="`请输入${selectedField.displayName}`"
                :aria-label="inputLabel"
              />
            </template>
            <p v-else class="batch-edit-hint">
              将清空所选记录中的「{{ selectedField.displayName }}」字段。
            </p>
          </div>
        </template>

        <p v-if="displayError" class="batch-edit-error" role="alert">
          {{ displayError }}
        </p>

        <div class="batch-edit-actions">
          <button type="button" class="batch-edit-cancel" @click="close">
            取消
          </button>
          <button
            type="button"
            class="batch-edit-submit"
            :disabled="saving"
            @click="submit"
          >
            {{ saving ? '保存中…' : `应用到 ${selectedCount} 条记录` }}
          </button>
        </div>
      </template>
      <p v-if="editableFields.length === 0 && error" class="batch-edit-error" role="alert">
        {{ error }}
      </p>
      <div v-if="editableFields.length === 0" class="batch-edit-actions">
        <button type="button" class="batch-edit-cancel" @click="close">关闭</button>
      </div>
    </div>
  </a-modal>
</template>

<style scoped>
.batch-edit-modal {
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
}

.batch-edit-intro,
.batch-edit-empty,
.batch-edit-hint {
  margin: 0;
  color: var(--muted-foreground);
  line-height: 1.6;
}

.batch-edit-field,
.batch-edit-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.batch-edit-label {
  color: var(--muted-foreground);
  font-size: 11px;
}

.batch-edit-select,
.batch-edit-input,
.batch-edit-textarea {
  box-sizing: border-box;
  width: 100%;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 13px;
}

.batch-edit-select,
.batch-edit-input {
  height: 28px;
  padding: 0 10px;
}

.batch-edit-textarea {
  padding: 6px 10px;
  line-height: 1.5;
  resize: vertical;
}

.batch-edit-select:focus-visible,
.batch-edit-input:focus-visible,
.batch-edit-textarea:focus-visible {
  border-color: var(--ring);
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.batch-edit-modes {
  display: inline-flex;
  align-self: flex-start;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--muted);
}

.batch-edit-mode {
  height: 24px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.batch-edit-mode:hover:not(:disabled) {
  color: var(--foreground);
}

.batch-edit-mode.active {
  background: var(--background);
  color: var(--foreground);
  box-shadow: var(--jt-shadow-low);
}

.batch-edit-mode:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.batch-edit-mode:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.batch-edit-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--background);
}

.batch-edit-option,
.batch-edit-boolean {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--foreground);
  font-size: 12px;
}

.batch-edit-option input,
.batch-edit-boolean input {
  width: 13px;
  height: 13px;
  accent-color: var(--primary);
}

.batch-edit-error {
  margin: 0;
  padding: 6px 10px;
  border: 1px solid var(--jt-danger-border);
  border-radius: var(--jt-radius-md);
  background: var(--jt-danger-bg);
  color: var(--destructive);
  font-size: 12px;
}

.batch-edit-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
}

.batch-edit-cancel,
.batch-edit-submit {
  height: 28px;
  padding: 0 12px;
  border-radius: var(--jt-radius-md);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.batch-edit-cancel {
  border: 1px solid var(--border);
  background: var(--background);
  color: var(--foreground);
}

.batch-edit-submit {
  border: 1px solid var(--primary);
  background: var(--primary);
  color: var(--primary-foreground);
}

.batch-edit-cancel:hover,
.batch-edit-cancel:focus-visible {
  background: var(--accent);
  outline: none;
}

.batch-edit-submit:hover:not(:disabled),
.batch-edit-submit:focus-visible:not(:disabled) {
  background: var(--jt-action-hover);
  outline: none;
}

.batch-edit-submit:disabled {
  cursor: default;
  opacity: 0.6;
}

.batch-edit-cancel:focus-visible,
.batch-edit-submit:focus-visible {
  box-shadow: var(--jt-focus-ring);
}
</style>
