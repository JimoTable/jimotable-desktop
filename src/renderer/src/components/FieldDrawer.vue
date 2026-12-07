<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  FIELD_TYPES,
  SELECT_COLORS,
  type CatalogField,
  type CatalogTable,
  type FieldDefinition,
  type FieldType,
  type SelectColor,
  type SelectOptionDefinition
} from '@shared/catalog/catalog-types'
import { readableJimoErrorMessage } from '../api/jimo-error-message'
import { useWorkspaceStore } from '../stores/workspace-store'

const props = defineProps<{
  visible: boolean
  field: CatalogField | null
  tableId: string
  tables: CatalogTable[]
  fieldsByTableId: Record<string, CatalogField[]>
  embedded?: boolean
}>()

const emit = defineEmits<{
  'update:visible': [value: boolean]
  saved: []
}>()

const workspace = useWorkspaceStore()
const saving = ref(false)
const error = ref<string | null>(null)

const fieldTypeLabels: Record<FieldType, string> = {
  short_text: '短文本',
  long_text: '长文本',
  integer: '整数',
  decimal: '小数',
  boolean: '布尔值',
  date: '日期',
  datetime: '日期时间',
  single_select: '单选',
  multi_select: '多选',
  url: 'URL',
  email: '邮箱',
  json: 'JSON',
  relation: '关联记录',
  attachment: '附件'
}

const form = reactive({
  displayName: '',
  fieldType: 'short_text' as FieldType,
  nullable: true,
  unique: false,
  defaultValue: '',
  options: [] as SelectOptionDefinition[],
  targetTableId: '',
  labelFieldId: '',
  cardinality: 'SINGLE' as 'SINGLE' | 'MULTIPLE',
  onDelete: 'RESTRICT' as 'RESTRICT' | 'SET_NULL'
})

const isEditing = computed(() => props.field !== null)
const drawerProps = computed(() =>
  props.embedded
    ? { class: 'embedded-field-content' }
    : {
        visible: props.visible,
        width: 420,
        title: isEditing.value ? '编辑字段' : '新增字段',
        footer: false,
        'unmount-on-close': true
      }
)
const relationTables = computed(() =>
  props.tables.filter((table) => table.tableId !== props.tableId)
)
const labelFields = computed(() =>
  form.targetTableId ? (props.fieldsByTableId[form.targetTableId] ?? []) : []
)

function reset(): void {
  const field = props.field
  error.value = null
  if (field) {
    form.displayName = field.displayName
    form.fieldType = field.fieldType
    form.nullable = field.definition.nullable
    form.unique = field.unique
    form.options =
      field.definition.type === 'single_select' || field.definition.type === 'multi_select'
        ? field.definition.config.options.map((option) => ({ ...option }))
        : []
    form.defaultValue =
      field.definition.defaultValue === null || field.definition.defaultValue === undefined
        ? ''
        : Array.isArray(field.definition.defaultValue)
          ? field.definition.defaultValue.join(',')
          : typeof field.definition.defaultValue === 'object'
            ? JSON.stringify(field.definition.defaultValue)
            : String(field.definition.defaultValue)
    if (field.definition.type === 'relation') {
      form.targetTableId = field.definition.config.targetTableId
      form.labelFieldId = field.definition.config.labelFieldId
      form.cardinality = field.definition.config.cardinality
      form.onDelete = field.definition.config.onDelete
    }
  } else {
    form.displayName = ''
    form.fieldType = 'short_text'
    form.nullable = true
    form.unique = false
    form.defaultValue = ''
    form.options = []
    form.targetTableId = ''
    form.labelFieldId = ''
    form.cardinality = 'SINGLE'
    form.onDelete = 'RESTRICT'
  }
}

watch(
  () => [props.visible, props.field] as const,
  ([visible]) => {
    if (visible) {
      reset()
    }
  },
  { immediate: true }
)

watch(
  () => form.targetTableId,
  () => {
    if (!labelFields.value.some((candidate) => candidate.fieldId === form.labelFieldId)) {
      form.labelFieldId = labelFields.value[0]?.fieldId ?? ''
    }
  }
)

function addOption(): void {
  const index = form.options.length + 1
  form.options = [
    ...form.options,
    {
      key: `option_${index}`,
      label: `选项 ${index}`,
      color: SELECT_COLORS[(index - 1) % SELECT_COLORS.length] as SelectColor
    }
  ]
}

function removeOption(index: number): void {
  form.options = form.options.filter((_option, current) => current !== index)
}

function defaultValueForType(fieldType: FieldType): unknown {
  const raw = form.defaultValue.trim()
  if (raw.length === 0) {
    return null
  }
  switch (fieldType) {
    case 'integer': {
      const value = Number(raw)
      return Number.isSafeInteger(value) ? value : null
    }
    case 'decimal': {
      const value = Number(raw)
      return Number.isFinite(value) ? value : null
    }
    case 'boolean':
      return raw === 'true'
    case 'multi_select':
      return raw.split(',').map((item) => item.trim()).filter(Boolean)
    case 'json':
      try {
        return JSON.parse(raw) as unknown
      } catch {
        throw new Error('默认值必须是合法 JSON')
      }
    default:
      return raw
  }
}

function buildDefinition(): FieldDefinition {
  if (form.fieldType === 'single_select' || form.fieldType === 'multi_select') {
    if (form.options.length === 0) {
      throw new Error('请至少配置一个选项')
    }
    const defaultValue = defaultValueForType(form.fieldType)
    return {
      type: form.fieldType,
      config: { options: form.options.map((option) => ({ ...option })) },
      nullable: form.nullable,
      defaultValue: defaultValue as string | string[] | null
    }
  }
  if (form.fieldType === 'relation') {
    if (!form.targetTableId || !form.labelFieldId) {
      throw new Error('关联字段需要选择目标表与展示字段')
    }
    if (form.onDelete === 'SET_NULL' && !form.nullable) {
      throw new Error('SET_NULL 仅适用于可空关联字段')
    }
    return {
      type: 'relation',
      config: {
        targetTableId: form.targetTableId,
        labelFieldId: form.labelFieldId,
        cardinality: form.cardinality,
        onDelete: form.onDelete
      },
      nullable: form.nullable,
      defaultValue: null
    }
  }
  if (form.fieldType === 'attachment') {
    return { type: 'attachment', config: {}, nullable: form.nullable, defaultValue: null }
  }
  return {
    type: form.fieldType as Exclude<
      FieldType,
      'single_select' | 'multi_select' | 'relation' | 'attachment'
    >,
    config: {},
    nullable: form.nullable,
    defaultValue: defaultValueForType(form.fieldType)
  }
}

async function save(): Promise<void> {
  const name = form.displayName.trim()
  if (!name) {
    error.value = '字段名称不能为空'
    return
  }
  saving.value = true
  error.value = null
  try {
    const definition = buildDefinition()
    const saved = props.field
      ? await workspace.updateField({
          baseId: props.field.baseId,
          tableId: props.field.tableId,
          fieldId: props.field.fieldId,
          displayName: name,
          unique: form.unique,
          definition
        })
      : await workspace.createField(props.tableId, {
          displayName: name,
          fieldType: form.fieldType,
          unique: form.unique,
          definition
        })
    if (!saved) {
      error.value = workspace.error ?? '字段保存失败'
      return
    }
    emit('saved')
    emit('update:visible', false)
  } catch (cause) {
    error.value = readableJimoErrorMessage(cause)
  } finally {
    saving.value = false
  }
}

function close(): void {
  emit('update:visible', false)
}
</script>

<template>
  <component :is="embedded ? 'div' : 'a-drawer'" v-bind="drawerProps" @cancel="close">
    <div class="field-form">
      <a-alert v-if="error" type="error" :show-icon="true" closable @close="error = null">
        {{ error }}
      </a-alert>

      <section class="form-section">
        <label class="form-label" for="field-name">字段名称</label>
        <a-input id="field-name" v-model="form.displayName" placeholder="例如：负责人" />
      </section>

      <section class="form-section">
        <label class="form-label" for="field-type">字段类型</label>
        <a-select
          id="field-type"
          v-model="form.fieldType"
          :disabled="isEditing"
          :options="FIELD_TYPES.map((type) => ({ label: fieldTypeLabels[type], value: type }))"
        />
        <p v-if="isEditing" class="hint">字段类型创建后不可更改。</p>
      </section>

      <section class="form-row">
        <label class="checkbox-label">
          <input v-model="form.nullable" type="checkbox" />
          允许为空
        </label>
        <label class="checkbox-label">
          <input v-model="form.unique" type="checkbox" />
          唯一索引
        </label>
      </section>

      <section
        v-if="form.fieldType === 'single_select' || form.fieldType === 'multi_select'"
        class="form-section"
      >
        <div class="section-heading">
          <span class="form-label">选项与色板</span>
          <a-button size="mini" type="text" @click="addOption">+ 选项</a-button>
        </div>
        <div class="option-list">
          <div v-for="(option, index) in form.options" :key="`${option.key}-${index}`" class="option-row">
            <a-input v-model="option.label" size="mini" placeholder="选项名称" />
            <a-input v-model="option.key" size="mini" placeholder="key" />
            <a-select
              v-model="option.color"
              size="mini"
              :options="SELECT_COLORS.map((color) => ({ label: color, value: color }))"
            />
            <button
              type="button"
              class="option-remove"
              aria-label="删除选项"
              @click="removeOption(index)"
            >
              ×
            </button>
          </div>
        </div>
      </section>

      <section v-if="form.fieldType === 'relation'" class="form-section">
        <label class="form-label">关联目标</label>
        <a-select
          v-model="form.targetTableId"
          :options="relationTables.map((table) => ({ label: table.displayName, value: table.tableId }))"
          placeholder="选择目标数据表"
        />
        <label class="form-label">展示字段</label>
        <a-select
          v-model="form.labelFieldId"
          :options="labelFields.map((field) => ({ label: field.displayName, value: field.fieldId }))"
          placeholder="选择展示字段"
        />
        <div class="form-row">
          <a-select
            v-model="form.cardinality"
            :options="[
              { label: '单条关联', value: 'SINGLE' },
              { label: '多条关联', value: 'MULTIPLE' }
            ]"
          />
          <a-select
            v-model="form.onDelete"
            :options="[
              { label: '禁止删除目标', value: 'RESTRICT' },
              { label: '置空引用', value: 'SET_NULL' }
            ]"
          />
        </div>
      </section>

      <section v-if="form.fieldType !== 'relation' && form.fieldType !== 'attachment'" class="form-section">
        <label class="form-label" for="field-default">默认值（可选）</label>
        <a-input
          id="field-default"
          v-model="form.defaultValue"
          :placeholder="
            form.fieldType === 'boolean'
              ? 'true / false'
              : form.fieldType === 'multi_select'
                ? 'key1,key2'
                : '留空表示无默认值'
          "
        />
      </section>

      <footer class="form-actions">
        <button type="button" class="form-link" @click="close">取消</button>
        <a-button type="primary" :loading="saving" @click="save">
          {{ isEditing ? '保存字段' : '创建字段' }}
        </a-button>
      </footer>
    </div>
  </component>
</template>

<style scoped>
.field-form {
  display: flex;
  flex-direction: column;
  gap: var(--jt-space-3);
}

.form-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-label {
  color: var(--foreground);
  font-size: 12px;
  font-weight: 500;
}

.form-row {
  display: flex;
  align-items: center;
  gap: var(--jt-space-4);
}

.checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--jt-text-secondary);
  font-size: 11px;
}

.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.option-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.option-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 90px 90px 22px;
  gap: 4px;
  align-items: center;
}

.option-remove {
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  cursor: pointer;
}

.option-remove:hover {
  color: var(--jt-danger);
  background: var(--jt-danger-bg);
}

.hint {
  margin: 0;
  color: var(--jt-text-muted);
  font-size: 10px;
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

.form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  padding-top: var(--jt-space-3);
  border-top: 1px solid var(--jt-border);
}
</style>
