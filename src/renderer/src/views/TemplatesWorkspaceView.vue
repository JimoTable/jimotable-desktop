<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  StarterTemplateCategory,
  StarterTemplateSummary
} from '@shared/templates/starter-template-types'
import TemplateDetailModal from '../components/TemplateDetailModal.vue'
import {
  STARTER_TEMPLATE_CATEGORY_LABELS as categoryLabels,
  STARTER_TEMPLATE_VIEW_TYPE_LABELS as viewTypeLabels
} from '../templates/starter-template-labels'

const props = withDefaults(
  defineProps<{
    templates: StarterTemplateSummary[]
    loading?: boolean
    error?: string | null
  }>(),
  {
    loading: false,
    error: null
  }
)

const emit = defineEmits<{
  'use-template': [templateId: string]
  retry: []
}>()

type CategoryFilter = 'all' | StarterTemplateCategory

const categoryFilters: ReadonlyArray<{ value: CategoryFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'crm', label: 'CRM' },
  { value: 'productivity', label: '项目' },
  { value: 'content', label: '内容' },
  { value: 'personal', label: '个人' }
]

const activeCategory = ref<CategoryFilter>('all')
const detailTemplateId = ref<string | null>(null)

const filteredTemplates = computed(() =>
  activeCategory.value === 'all'
    ? props.templates
    : props.templates.filter((template) => template.category === activeCategory.value)
)

const detailTemplate = computed<StarterTemplateSummary | null>(
  () => props.templates.find((template) => template.id === detailTemplateId.value) ?? null
)

const detailVisible = computed({
  get: () => detailTemplate.value !== null,
  set: (visible: boolean) => {
    if (!visible) {
      detailTemplateId.value = null
    }
  }
})

watch(
  () => props.templates,
  () => {
    if (
      detailTemplateId.value !== null &&
      !props.templates.some((template) => template.id === detailTemplateId.value)
    ) {
      detailTemplateId.value = null
    }
  }
)

function categoryCount(value: CategoryFilter): number {
  return value === 'all'
    ? props.templates.length
    : props.templates.filter((template) => template.category === value).length
}

function openDetail(templateId: string): void {
  detailTemplateId.value = templateId
}

function useTemplate(templateId: string): void {
  emit('use-template', templateId)
}

function onDetailUseTemplate(templateId: string): void {
  detailTemplateId.value = null
  emit('use-template', templateId)
}
</script>

<template>
  <section class="templates-workspace scrollbar-sleek" aria-label="模板库">
    <div class="templates-container">
      <header class="templates-header">
        <span class="templates-eyebrow">STARTER TEMPLATES</span>
        <h1>模板库</h1>
        <p class="templates-description">
          选择贴合真实业务场景的 Base 模板，一键创建数据表、跨表关联、看板 / 日历 / 画廊视图与示例数据。
        </p>
      </header>

      <div class="templates-filters" role="group" aria-label="模板分类筛选">
        <button
          v-for="filter in categoryFilters"
          :key="filter.value"
          type="button"
          class="filter-pill"
          :class="{ active: activeCategory === filter.value }"
          :data-category="filter.value"
          :aria-pressed="activeCategory === filter.value"
          @click="activeCategory = filter.value"
        >
          <span>{{ filter.label }}</span>
          <span class="filter-count">{{ categoryCount(filter.value) }}</span>
        </button>
      </div>

      <div v-if="error" class="templates-error" role="alert">
        <span>模板库加载失败：{{ error }}</span>
        <button type="button" class="templates-retry" @click="emit('retry')">重试</button>
      </div>
      <div v-else-if="loading && templates.length === 0" class="templates-state" role="status">
        正在加载模板库…
      </div>
      <div v-else-if="filteredTemplates.length === 0" class="templates-state">
        {{ templates.length === 0 ? '暂无可用模板' : '当前分类下暂无模板' }}
      </div>

      <div v-else class="templates-grid">
        <article
          v-for="template in filteredTemplates"
          :key="template.id"
          class="template-card"
          :data-template-id="template.id"
        >
          <header class="template-card-header">
            <div class="template-title-row">
              <h2>{{ template.name }}</h2>
              <span class="template-category">{{ categoryLabels[template.category] }}</span>
            </div>
            <p class="template-description">{{ template.description }}</p>
          </header>

          <div class="template-meta-row">
            <span class="template-table-count">{{ template.tableCount }} 张表</span>
            <div class="template-views" aria-label="预置视图类型">
              <span
                v-for="viewType in template.viewTypes"
                :key="viewType"
                class="view-badge"
              >
                {{ viewTypeLabels[viewType] }}
              </span>
            </div>
          </div>

          <div class="template-table-names" aria-label="包含数据表">
            <span class="table-names-label">包含</span>
            <span
              v-for="table in template.tables"
              :key="table.key"
              class="table-name-chip"
            >
              {{ table.displayName }}
            </span>
          </div>

          <footer class="template-card-footer">
            <button
              type="button"
              class="template-detail-button"
              @click="openDetail(template.id)"
            >
              查看详情
            </button>
            <button
              type="button"
              class="template-use-button"
              @click="useTemplate(template.id)"
            >
              使用模板
            </button>
          </footer>
        </article>
      </div>
    </div>

    <TemplateDetailModal
      v-model:visible="detailVisible"
      :template="detailTemplate"
      :show-use-action="true"
      @use-template="onDetailUseTemplate"
    />
  </section>
</template>

<style scoped>
.templates-workspace {
  box-sizing: border-box;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 24px 32px 48px;
  background: var(--background);
  color: var(--foreground);
}

.templates-container {
  display: flex;
  max-width: 1120px;
  flex-direction: column;
  gap: 20px;
  margin: 0 auto;
}

.templates-header {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.templates-eyebrow {
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 10px;
  letter-spacing: 0.12em;
}

.templates-header h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.templates-description {
  max-width: 680px;
  margin: 0;
  color: var(--muted-foreground);
  font-size: 12.5px;
  line-height: 1.7;
}

.templates-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.filter-pill {
  display: inline-flex;
  height: 28px;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-round);
  background: var(--background);
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.filter-pill:hover,
.filter-pill:focus-visible {
  background: var(--accent);
  color: var(--foreground);
  outline: none;
}

.filter-pill.active {
  border-color: var(--foreground);
  background: color-mix(in srgb, var(--foreground) 8%, var(--background));
  color: var(--foreground);
  font-weight: 600;
}

.filter-pill:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.filter-count {
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.templates-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--jt-danger-border);
  border-radius: var(--jt-radius-md);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
  font-size: 12px;
}

.templates-retry {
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

.templates-retry:hover,
.templates-retry:focus-visible {
  background: var(--accent);
  outline: none;
}

.templates-state {
  padding: 40px 16px;
  border: 1px dashed var(--border);
  border-radius: var(--jt-radius-lg);
  color: var(--muted-foreground);
  font-size: 12.5px;
  text-align: center;
}

.templates-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 16px;
}

.template-card {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 12px;
  padding: 18px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-lg);
  background: var(--card);
  box-shadow: var(--jt-shadow-low);
  color: var(--card-foreground);
}

.template-card-header {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.template-title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.template-title-row h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  letter-spacing: -0.01em;
}

.template-category {
  flex-shrink: 0;
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-round);
  background: var(--muted);
  color: var(--muted-foreground);
  font-size: 10px;
  line-height: 1.6;
}

.template-description {
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  color: var(--muted-foreground);
  font-size: 12px;
  line-height: 1.6;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.template-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.template-table-count {
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.template-views {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.view-badge {
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--secondary);
  color: var(--muted-foreground);
  font-size: 10.5px;
  line-height: 1.6;
}

.template-table-names {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  line-height: 1.7;
}

.table-names-label {
  flex-shrink: 0;
  color: var(--muted-foreground);
  font-size: 10.5px;
}

.table-name-chip {
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  color: var(--muted-foreground);
  font-size: 10.5px;
  line-height: 1.7;
}

.template-card-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: auto;
  padding-top: 4px;
}

.template-detail-button,
.template-use-button {
  height: 30px;
  padding: 0 14px;
  border-radius: var(--jt-radius-md);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
}

.template-detail-button {
  border: 1px solid var(--border);
  background: var(--background);
  color: var(--foreground);
}

.template-detail-button:hover,
.template-detail-button:focus-visible {
  background: var(--accent);
  outline: none;
}

.template-use-button {
  border: 0;
  background: var(--primary);
  color: var(--primary-foreground);
  font-weight: 600;
}

.template-use-button:hover,
.template-use-button:focus-visible {
  background: color-mix(in srgb, var(--primary) 86%, var(--background));
  outline: none;
}

.template-detail-button:focus-visible,
.template-use-button:focus-visible {
  box-shadow: var(--jt-focus-ring);
}
</style>
