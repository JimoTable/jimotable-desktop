import type { FieldType, NamedViewType } from '@shared/catalog/catalog-types'
import type { StarterTemplateCategory } from '@shared/templates/starter-template-types'

export const STARTER_TEMPLATE_CATEGORY_LABELS: Record<StarterTemplateCategory, string> = {
  crm: 'CRM',
  productivity: '项目',
  content: '内容',
  personal: '个人'
}

export const STARTER_TEMPLATE_VIEW_TYPE_LABELS: Record<NamedViewType, string> = {
  grid: '表格',
  kanban: '看板',
  calendar: '日历',
  gallery: '画廊'
}

export const STARTER_TEMPLATE_FIELD_TYPE_LABELS: Record<FieldType, string> = {
  short_text: '短文本',
  long_text: '长文本',
  integer: '整数',
  decimal: '小数',
  boolean: '是/否',
  date: '日期',
  datetime: '日期时间',
  single_select: '单选',
  multi_select: '多选',
  url: '链接',
  email: '邮箱',
  json: 'JSON',
  relation: '关联',
  attachment: '附件'
}
