import type { CatalogField } from '@shared/catalog/catalog-types'
import type {
  QueryOperator,
  QueryValueType,
  TypedQueryValue
} from '@shared/query-dsl/query-dsl-types'

const TEXT_OPERATORS: QueryOperator[] = [
  'EQ',
  'NE',
  'LT',
  'LTE',
  'GT',
  'GTE',
  'IS_NULL',
  'IS_NOT_NULL',
  'CONTAINS',
  'STARTS_WITH',
  'ENDS_WITH'
]
const COMPARISON_OPERATORS: QueryOperator[] = [
  'EQ',
  'NE',
  'LT',
  'LTE',
  'GT',
  'GTE',
  'IS_NULL',
  'IS_NOT_NULL'
]
const EQUALITY_OPERATORS: QueryOperator[] = ['EQ', 'NE', 'IS_NULL', 'IS_NOT_NULL']

export function operatorsForField(field: CatalogField): QueryOperator[] {
  switch (field.fieldType) {
    case 'short_text':
    case 'long_text':
    case 'url':
    case 'email':
      return TEXT_OPERATORS
    case 'integer':
    case 'decimal':
    case 'date':
    case 'datetime':
    case 'single_select':
      return COMPARISON_OPERATORS
    case 'multi_select':
      return [...EQUALITY_OPERATORS, 'CONTAINS']
    case 'relation':
      return [...EQUALITY_OPERATORS, 'CONTAINS']
    case 'boolean':
    case 'json':
    case 'attachment':
      return EQUALITY_OPERATORS
  }
}

export function operatorNeedsValue(operator: QueryOperator): boolean {
  return operator !== 'IS_NULL' && operator !== 'IS_NOT_NULL'
}

function valueTypeForField(field: CatalogField): QueryValueType {
  switch (field.fieldType) {
    case 'integer':
      return 'INTEGER'
    case 'decimal':
      return 'DECIMAL'
    case 'boolean':
      return 'BOOLEAN'
    case 'date':
      return 'DATE'
    case 'datetime':
      return 'DATETIME'
    case 'multi_select':
      return 'STRING_ARRAY'
    case 'json':
    case 'attachment':
      return 'JSON'
    case 'relation': {
      const config = field.definition.type === 'relation' ? field.definition.config : null
      return config?.cardinality === 'MULTIPLE' ? 'RECORD_ID_ARRAY' : 'RECORD_ID'
    }
    default:
      return 'STRING'
  }
}

function parseStringArray(raw: string): string[] {
  const trimmed = raw.trim()
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
    } catch {
      return []
    }
  }
  return trimmed
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

export function buildTypedQueryValue(
  field: CatalogField,
  operator: QueryOperator,
  raw: string
): TypedQueryValue | undefined {
  if (!operatorNeedsValue(operator)) {
    return undefined
  }
  const type = valueTypeForField(field)
  const trimmed = raw.trim()
  if (field.fieldType === 'multi_select') {
    // CONTAINS iterates json_each and takes one scalar key; EQ/NE need the full array.
    return operator === 'CONTAINS'
      ? { type: 'STRING', value: trimmed }
      : { type: 'STRING_ARRAY', value: parseStringArray(raw) }
  }
  if (field.fieldType === 'relation') {
    const config = field.definition.type === 'relation' ? field.definition.config : null
    const multiple = config?.cardinality === 'MULTIPLE'
    if (operator === 'CONTAINS') {
      return { type: 'RECORD_ID', value: trimmed }
    }
    return multiple
      ? { type: 'RECORD_ID_ARRAY', value: parseStringArray(raw) }
      : { type: 'RECORD_ID', value: trimmed }
  }
  switch (field.fieldType) {
    case 'integer': {
      const value = Number(trimmed)
      if (!Number.isSafeInteger(value)) {
        throw new Error('请输入安全整数')
      }
      return { type: 'INTEGER', value }
    }
    case 'decimal': {
      const value = Number(trimmed)
      if (!Number.isFinite(value)) {
        throw new Error('请输入有效数字')
      }
      return { type: 'DECIMAL', value }
    }
    case 'boolean':
      return { type: 'BOOLEAN', value: trimmed === 'true' }
    case 'json':
    case 'attachment':
      try {
        return { type: 'JSON', value: JSON.parse(trimmed) as unknown }
      } catch {
        throw new Error('请输入合法 JSON')
      }
    default:
      return { type, value: raw }
  }
}

export function selectOptionLabel(field: CatalogField, key: string): string {
  if (field.fieldType !== 'single_select' && field.fieldType !== 'multi_select') {
    return key
  }
  const options = field.definition.type === 'single_select' || field.definition.type === 'multi_select'
    ? field.definition.config.options
    : []
  return options.find((option) => option.key === key)?.label ?? key
}

export function displayFieldValue(field: CatalogField, value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return ''
  }
  if (field.fieldType === 'boolean') {
    return value === true ? '是' : '否'
  }
  if (Array.isArray(value)) {
    if (field.fieldType === 'multi_select') {
      return value.map((item) => selectOptionLabel(field, String(item))).join('、')
    }
    return value.map((item) => String(item)).join(', ')
  }
  if (field.fieldType === 'single_select') {
    return selectOptionLabel(field, String(value))
  }
  if (typeof value === 'object') {
    return JSON.stringify(value)
  }
  return String(value)
}
