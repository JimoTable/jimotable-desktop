<script setup lang="ts">
import type { StarterTemplateSummary } from '@shared/templates/starter-template-types'
import {
  STARTER_TEMPLATE_CATEGORY_LABELS as categoryLabels,
  STARTER_TEMPLATE_FIELD_TYPE_LABELS as fieldTypeLabels,
  STARTER_TEMPLATE_VIEW_TYPE_LABELS as viewTypeLabels
} from '../templates/starter-template-labels'

const props = withDefaults(
  defineProps<{
    visible: boolean
    template: StarterTemplateSummary | null
    showUseAction?: boolean
  }>(),
  {
    showUseAction: true
  }
)

const emit = defineEmits<{
  'update:visible': [value: boolean]
  'use-template': [templateId: string]
}>()

function requestClose(): void {
  emit('update:visible', false)
}

function onVisibleChange(value: boolean): void {
  if (!value) {
    requestClose()
  }
}

function useTemplate(): void {
  const current = props.template
  if (!current) {
    return
  }
  emit('use-template', current.id)
  requestClose()
}
</script>

<template>
  <a-modal
    :visible="Boolean(visible && template)"
    :title="template ? `${template.name} · 模板详情` : '模板详情'"
    :width="680"
    :footer="false"
    @cancel="requestClose"
    @update:visible="onVisibleChange"
  >
    <div v-if="template" class="template-detail-modal">
      <header class="template-detail-header">
        <div class="template-detail-title-row">
          <h2>{{ template.name }}</h2>
          <span class="template-detail-category">{{ categoryLabels[template.category] }}</span>
        </div>
        <p class="template-detail-description">{{ template.description }}</p>
        <p class="template-detail-metrics">
          {{ template.tableCount }} 张表 · {{ template.totalFieldCount }} 字段 ·
          {{ template.totalSampleRecordCount }} 条示例数据
        </p>
        <div class="template-detail-views" aria-label="预置视图类型">
          <span
            v-for="viewType in template.viewTypes"
            :key="viewType"
            class="detail-view-badge"
          >
            {{ viewTypeLabels[viewType] }}
          </span>
        </div>
        <p v-if="template.relationChain.length > 0" class="template-detail-chain">
          <span class="detail-chain-label">关系链</span>
          {{ template.relationChain.join(' → ') }}
        </p>
      </header>

      <div class="template-detail-body scrollbar-sleek">
        <section
          v-for="table in template.tables"
          :key="table.key"
          class="template-detail-table"
          :data-table-key="table.key"
        >
          <header class="detail-table-header">
            <div class="detail-table-title-row">
              <strong>{{ table.displayName }}</strong>
              <span class="detail-table-meta">
                {{ table.fieldCount }} 字段 · {{ table.sampleRecordCount }} 条示例
              </span>
            </div>
            <div v-if="table.views.length > 0" class="detail-view-pills">
              <span
                v-for="view in table.views"
                :key="view.displayName"
                class="detail-view-pill"
                :class="{ default: view.isDefault }"
                :data-default="view.isDefault ? 'true' : 'false'"
              >{{ view.displayName }} · {{ viewTypeLabels[view.viewType] }}<template v-if="view.isDefault">（默认）</template></span>
            </div>
          </header>
          <ul class="detail-field-list">
            <li
              v-for="field in table.fieldSummaries"
              :key="field.displayName"
              class="detail-field"
            >
              <span class="detail-field-name">{{ field.displayName }}</span>
              <span class="detail-field-meta">
                <span class="detail-field-type">{{ fieldTypeLabels[field.fieldType] }}</span>
                <span v-if="field.unique" class="detail-field-unique">唯一</span>
              </span>
            </li>
          </ul>
        </section>
      </div>

      <footer class="template-detail-footer">
        <button
          type="button"
          class="template-detail-close"
          @click="requestClose"
        >
          关闭
        </button>
        <button
          v-if="showUseAction"
          type="button"
          class="template-detail-use"
          @click="useTemplate"
        >
          使用此模板创建 Base
        </button>
      </footer>
    </div>
  </a-modal>
</template>

<style scoped>
.template-detail-modal {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.template-detail-header {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.template-detail-title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.template-detail-title-row h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  letter-spacing: -0.01em;
}

.template-detail-category {
  flex-shrink: 0;
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-round);
  background: var(--muted);
  color: var(--muted-foreground);
  font-size: 10px;
  line-height: 1.6;
}

.template-detail-description {
  margin: 0;
  color: var(--muted-foreground);
  font-size: 12px;
  line-height: 1.65;
}

.template-detail-metrics {
  margin: 0;
  color: var(--foreground);
  font-family: var(--jt-font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.template-detail-views {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.detail-view-badge {
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--secondary);
  color: var(--muted-foreground);
  font-size: 10.5px;
  line-height: 1.6;
}

.template-detail-chain {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--jt-radius-md);
  background: color-mix(in srgb, var(--foreground) 4%, var(--background));
  color: var(--foreground);
  font-size: 11.5px;
  line-height: 1.6;
}

.detail-chain-label {
  margin-right: 6px;
  color: var(--muted-foreground);
  font-size: 10px;
  letter-spacing: 0.04em;
}

.template-detail-body {
  display: flex;
  max-height: min(56vh, 460px);
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--sidebar);
}

.template-detail-table {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--background);
}

.detail-table-header {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.detail-table-title-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.detail-table-title-row strong {
  font-size: 12.5px;
  font-weight: 600;
}

.detail-table-meta {
  flex-shrink: 0;
  color: var(--muted-foreground);
  font-size: 10.5px;
}

.detail-view-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.detail-view-pill {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--secondary);
  color: var(--muted-foreground);
  font-size: 10px;
  line-height: 1.6;
}

.detail-view-pill.default {
  border-color: var(--foreground);
  color: var(--foreground);
}

.detail-field-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 4px 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.detail-field {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  line-height: 1.5;
}

.detail-field-name {
  color: var(--foreground);
}

.detail-field-meta {
  display: inline-flex;
  flex-shrink: 0;
  align-items: baseline;
  gap: 5px;
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 10px;
}

.detail-field-unique {
  padding: 0 5px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-round);
  background: var(--muted);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 9.5px;
  line-height: 1.6;
}

.template-detail-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.template-detail-close,
.template-detail-use {
  height: 30px;
  padding: 0 14px;
  border-radius: var(--jt-radius-md);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.template-detail-close {
  border: 1px solid var(--border);
  background: var(--background);
  color: var(--foreground);
}

.template-detail-close:hover,
.template-detail-close:focus-visible {
  background: var(--accent);
  outline: none;
}

.template-detail-use {
  border: 0;
  background: var(--primary);
  color: var(--primary-foreground);
  font-weight: 600;
}

.template-detail-use:hover,
.template-detail-use:focus-visible {
  background: color-mix(in srgb, var(--primary) 86%, var(--background));
  outline: none;
}

.template-detail-close:focus-visible,
.template-detail-use:focus-visible {
  box-shadow: var(--jt-focus-ring);
}
</style>
