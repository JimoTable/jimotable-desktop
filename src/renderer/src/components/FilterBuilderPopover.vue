<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { CatalogField } from '@shared/catalog/catalog-types'
import type {
  QueryFilterNode,
  QueryOperator
} from '@shared/query-dsl/query-dsl-types'
import {
  buildTypedQueryValue,
  operatorNeedsValue,
  operatorsForField
} from '../query/field-query-value'
import {
  composeFilterFromEditor,
  decomposeFilterForEditor,
  filterOperatorLabel,
  summarizeFilterNode,
  type FilterChildSlot,
  type FilterPredicateNode,
  type FilterRootKind
} from '../query/filter-tree-model'

interface DraftCondition {
  id: number
  fieldId: string
  operator: QueryOperator
  value: string
}

let conditionSeed = 0

const props = defineProps<{
  fields: CatalogField[]
  filter: QueryFilterNode
}>()

const emit = defineEmits<{ update: [filter: QueryFilterNode] }>()

const visible = ref(false)
const logic = ref<'AND' | 'OR'>('AND')
// The stored root shape, so an untouched Apply never widens `or([])` into `matchAll`.
const rootKind = ref<FilterRootKind>('matchAll')
const conditions = ref<DraftCondition[]>([])
// Nested groups (even empty ones) and matchAll children the flat editor cannot render.
const preservedNodes = ref<QueryFilterNode[]>([])
const childOrder = ref<FilterChildSlot[]>([])
const error = ref<string | null>(null)

const logicOptions = [
  { label: '且 (AND)', value: 'AND' as const },
  { label: '或 (OR)', value: 'OR' as const }
]

const fieldById = computed(
  () => new Map(props.fields.map((field) => [field.fieldId, field]))
)

function newCondition(fieldId = props.fields[0]?.fieldId ?? ''): DraftCondition {
  conditionSeed += 1
  const field = fieldById.value.get(fieldId)
  const operator = field ? operatorsForField(field)[0] : 'EQ'
  return {
    id: conditionSeed,
    fieldId,
    operator: operator ?? 'EQ',
    value: field?.fieldType === 'boolean' ? 'true' : ''
  }
}

function draftFromPredicate(child: FilterPredicateNode): DraftCondition {
  conditionSeed += 1
  const raw = child.value?.value
  return {
    id: conditionSeed,
    fieldId: child.fieldId,
    operator: child.operator,
    value:
      raw === undefined || raw === null
        ? ''
        : Array.isArray(raw)
          ? raw.join(', ')
          : typeof raw === 'object'
            ? JSON.stringify(raw)
            : String(raw)
  }
}

function parseFilter(filter: QueryFilterNode): void {
  const model = decomposeFilterForEditor(filter)
  logic.value = model.logic
  rootKind.value = model.rootKind
  preservedNodes.value = model.preservedNodes
  childOrder.value = model.childOrder
  conditions.value = model.predicates.map(draftFromPredicate)
}

watch(
  () => props.filter,
  (filter) => parseFilter(filter),
  { immediate: true, deep: true }
)

watch(visible, (open) => {
  if (open) {
    error.value = null
    parseFilter(props.filter)
  }
})

const activeCount = computed(() => {
  const countNodes = (node: QueryFilterNode): number => {
    if (node.kind === 'predicate') {
      return 1
    }
    if (node.kind === 'matchAll') {
      return 0
    }
    return node.children.reduce((total, child) => total + countNodes(child), 0)
  }
  return countNodes(props.filter)
})

function addCondition(): void {
  conditions.value = [...conditions.value, newCondition()]
}

function removeCondition(id: number): void {
  conditions.value = conditions.value.filter((condition) => condition.id !== id)
}

function fieldOptions() {
  return props.fields.map((field) => ({ label: field.displayName, value: field.fieldId }))
}

function operatorOptions(condition: DraftCondition) {
  const field = fieldById.value.get(condition.fieldId)
  if (!field) {
    return []
  }
  return operatorsForField(field).map((operator) => ({
    label: filterOperatorLabel(operator),
    value: operator
  }))
}


function conditionField(condition: DraftCondition): CatalogField | undefined {
  return fieldById.value.get(condition.fieldId)
}

function isNumericField(condition: DraftCondition): boolean {
  const field = conditionField(condition)
  return field?.fieldType === 'integer' || field?.fieldType === 'decimal'
}

function isDateField(condition: DraftCondition): boolean {
  return conditionField(condition)?.fieldType === 'date'
}

function fieldChanged(condition: DraftCondition): void {
  const field = fieldById.value.get(condition.fieldId)
  if (!field) {
    return
  }
  const operators = operatorsForField(field)
  if (!operators.includes(condition.operator)) {
    condition.operator = operators[0] ?? 'EQ'
  }
  condition.value = field.fieldType === 'boolean' ? 'true' : ''
}

function selectOptions(condition: DraftCondition) {
  const field = fieldById.value.get(condition.fieldId)
  if (!field) {
    return []
  }
  if (field.fieldType === 'boolean') {
    return [
      { label: '是', value: 'true' },
      { label: '否', value: 'false' }
    ]
  }
  if (
    field.definition.type === 'single_select' ||
    field.definition.type === 'multi_select'
  ) {
    return field.definition.config.options.map((option) => ({
      label: option.label,
      value: option.key
    }))
  }
  return []
}

function apply(): void {
  try {
    error.value = null
    const predicates = conditions.value.map((condition) => {
      const field = fieldById.value.get(condition.fieldId)
      if (!field) {
        throw new Error('请选择筛选字段')
      }
      const typed = operatorNeedsValue(condition.operator)
        ? buildTypedQueryValue(field, condition.operator, condition.value)
        : undefined
      return {
        kind: 'predicate' as const,
        fieldId: condition.fieldId,
        operator: condition.operator,
        ...(typed ? { value: typed } : {})
      }
    })
    const combined = composeFilterFromEditor(
      logic.value,
      predicates,
      preservedNodes.value,
      rootKind.value,
      childOrder.value
    )
    emit('update', combined)
    visible.value = false
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function removePreservedNode(index: number): void {
  preservedNodes.value = preservedNodes.value.filter(
    (_node, nodeIndex) => nodeIndex !== index
  )
  // Removing the last node is an explicit user action, so an empty editor may fall back to
  // match-all instead of keeping a now-unintended empty AND wrapper.
  if (conditions.value.length === 0 && preservedNodes.value.length === 0) {
    rootKind.value = 'matchAll'
  }
}

function summarizeNode(node: QueryFilterNode): string {
  return summarizeFilterNode(node, fieldById.value)
}

const emptyFilterHint = computed(() => {
  if (rootKind.value === 'or') {
    return '当前是空 OR 组（匹配不到记录）。添加条件后会按 OR 组合。'
  }
  if (rootKind.value === 'and') {
    return '当前是空 AND 组（匹配全部记录）。'
  }
  return '还没有筛选条件。匹配全部记录。'
})

function clearAll(): void {
  conditions.value = []
  preservedNodes.value = []
  rootKind.value = 'matchAll'
  emit('update', { kind: 'matchAll' })
  visible.value = false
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
      aria-label="筛选记录"
    >
      筛选
      <span v-if="activeCount > 0" class="ghost-count">{{ activeCount }}</span>
    </button>
    <template #content>
      <div class="jt-popover-panel filter-panel">
        <header class="jt-popover-header">
          <strong class="jt-popover-title">筛选条件</strong>
          <div class="jt-segment" role="group" aria-label="筛选逻辑">
            <button
              v-for="option in logicOptions"
              :key="option.value"
              type="button"
              class="jt-segment-button"
              :class="{ active: logic === option.value }"
              @click="logic = option.value"
            >
              {{ option.label }}
            </button>
          </div>
        </header>

        <p
          v-if="conditions.length === 0 && preservedNodes.length === 0"
          class="jt-popover-empty"
        >
          {{ emptyFilterHint }}
        </p>
        <div v-if="conditions.length > 0" class="condition-list">
          <div v-for="condition in conditions" :key="condition.id" class="condition-row">
            <a-select
              v-model="condition.fieldId"
              size="mini"
              :options="fieldOptions()"
              aria-label="筛选字段"
              @change="fieldChanged(condition)"
            />
            <a-select
              v-model="condition.operator"
              size="mini"
              :options="operatorOptions(condition)"
              aria-label="筛选算子"
            />
            <span
              v-if="!operatorNeedsValue(condition.operator)"
              class="filter-value-empty"
              aria-hidden="true"
            />
            <a-select
              v-else-if="selectOptions(condition).length > 0"
              v-model="condition.value"
              size="mini"
              class="filter-value-select"
              :options="selectOptions(condition)"
              aria-label="筛选值"
              allow-clear
            />
            <input
              v-else-if="isDateField(condition)"
              v-model="condition.value"
              type="date"
              class="filter-native-input"
              aria-label="筛选值"
              @keydown.enter.prevent="apply"
            />
            <input
              v-else-if="isNumericField(condition)"
              v-model="condition.value"
              type="number"
              :step="conditionField(condition)?.fieldType === 'integer' ? '1' : 'any'"
              class="filter-native-input tabular-nums"
              aria-label="筛选值"
              @keydown.enter.prevent="apply"
            />
            <a-input
              v-else
              v-model="condition.value"
              size="mini"
              class="filter-text-input"
              placeholder="值"
              aria-label="筛选值"
              @press-enter="apply"
            />
            <button
              type="button"
              class="jt-icon-button"
              aria-label="移除筛选条件"
              @click="removeCondition(condition.id)"
            >
              ×
            </button>
          </div>
        </div>

        <section v-if="preservedNodes.length > 0" class="preserved-groups">
          <header class="preserved-groups-header">
            <strong class="preserved-groups-title">已保留的嵌套条件组</strong>
            <span class="preserved-groups-note">
              由高级筛选或 MCP 创建（含空 AND/OR 组与“匹配全部”节点）；修改上方条件不会覆盖这些组合。
            </span>
          </header>
          <ul class="preserved-group-list">
            <li
              v-for="(node, nodeIndex) in preservedNodes"
              :key="nodeIndex"
              class="preserved-group-row"
            >
              <span class="preserved-group-summary">{{ summarizeNode(node) }}</span>
              <button
                type="button"
                class="jt-icon-button"
                :aria-label="`移除嵌套条件组 ${nodeIndex + 1}`"
                title="移除该嵌套条件组"
                @click="removePreservedNode(nodeIndex)"
              >
                ×
              </button>
            </li>
          </ul>
        </section>

        <p v-if="error" class="filter-error">{{ error }}</p>
        <footer class="jt-popover-footer">
          <button type="button" class="jt-ghost-button" @click="addCondition">
            + 条件
          </button>
          <button type="button" class="jt-ghost-button" @click="clearAll">清空</button>
          <span class="jt-popover-spacer" />
          <button type="button" class="jt-ghost-button jt-ghost-primary" @click="apply">
            应用筛选
          </button>
        </footer>
      </div>
    </template>
  </a-popover>
</template>

<style scoped>
.filter-panel {
  width: 600px;
}

.condition-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 320px;
  overflow-y: auto;
}

.condition-row {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.9fr) minmax(120px, 1fr) 26px;
  gap: 6px;
  align-items: center;
}

.filter-value-empty {
  display: block;
}

.preserved-groups {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: color-mix(in srgb, var(--foreground) 3%, var(--background));
}

.preserved-groups-header {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.preserved-groups-title {
  color: var(--foreground);
  font-size: 11.5px;
  font-weight: 550;
}

.preserved-groups-note {
  color: var(--muted-foreground);
  font-size: 10.5px;
  line-height: 1.4;
}

.preserved-group-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.preserved-group-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.preserved-group-summary {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.filter-error {
  margin: 8px 0 0;
  color: var(--destructive);
  font-size: 11px;
}
</style>
