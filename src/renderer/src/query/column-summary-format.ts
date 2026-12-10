import type {
  CatalogField,
  ColumnSummaryOp,
  FieldType
} from '@shared/catalog/catalog-types'
import type { ColumnSummaryResult } from '@shared/query-dsl/query-dsl-types'

/** Mirrors isSummaryOpSupportedForField() in the backend query compiler. */
const UNIVERSAL_SUMMARY_OPS = [
  'count_all',
  'count_filled',
  'count_empty',
  'percent_filled',
  'percent_empty',
  'count_unique'
] as const

const NUMERIC_SUMMARY_OPS = ['sum', 'avg', 'min', 'max'] as const
const DATE_SUMMARY_OPS = ['earliest', 'latest'] as const
const BOOLEAN_SUMMARY_OPS = ['checked_count', 'checked_percent'] as const

export function summaryOpsForField(fieldType: FieldType): readonly ColumnSummaryOp[] {
  const ops: ColumnSummaryOp[] = [...UNIVERSAL_SUMMARY_OPS]
  switch (fieldType) {
    case 'integer':
    case 'decimal':
      ops.push(...NUMERIC_SUMMARY_OPS)
      break
    case 'date':
    case 'datetime':
      ops.push(...DATE_SUMMARY_OPS)
      break
    case 'boolean':
      ops.push(...BOOLEAN_SUMMARY_OPS)
      break
    default:
      break
  }
  return ops
}

const COLUMN_SUMMARY_LABELS: Record<ColumnSummaryOp, string> = {
  count_all: '总计',
  count_filled: '已填',
  count_empty: '空值',
  percent_filled: '非空率',
  percent_empty: '空值率',
  count_unique: '去重',
  sum: '求和',
  avg: '均值',
  min: '最小',
  max: '最大',
  earliest: '最早',
  latest: '最晚',
  checked_count: '已选',
  checked_percent: '勾选率'
}

export function columnSummaryLabel(op: ColumnSummaryOp): string {
  return COLUMN_SUMMARY_LABELS[op]
}

const PERCENT_SUMMARY_OPS: ReadonlySet<ColumnSummaryOp> = new Set([
  'percent_filled',
  'percent_empty',
  'checked_percent'
])

const INTEGER_SUMMARY_OPS: ReadonlySet<ColumnSummaryOp> = new Set([
  'count_all',
  'count_filled',
  'count_empty',
  'count_unique',
  'checked_count'
])

const EMPTY_VALUE = '—'

const INFINITY_LABELS: Readonly<Record<string, string>> = {
  Infinity: '∞',
  '-Infinity': '-∞',
  NaN: EMPTY_VALUE
}

/** Percentages are 0–100, so a small rounding factor can never overflow. */
function roundToPrecision(value: number, precision: number): number {
  const factor = 10 ** precision
  return Math.round(value * factor) / factor
}

/**
 * Formats a finite aggregate directly. The previous implementation multiplied by `10 ** 6`,
 * which turned valid large values (e.g. 1e305) into Infinity while merely formatting them.
 */
function formatNumber(value: number, maximumFractionDigits: number): string {
  if (Number.isNaN(value)) {
    return EMPTY_VALUE
  }
  if (!Number.isFinite(value)) {
    return value > 0 ? INFINITY_LABELS.Infinity : INFINITY_LABELS['-Infinity']
  }
  return new Intl.NumberFormat('zh-CN', {
    maximumFractionDigits,
    minimumFractionDigits: 0
  }).format(value)
}

/** Decoded overflow strings become explicit infinity glyphs instead of leaking raw text. */
function formatAggregateString(value: string): string {
  return INFINITY_LABELS[value] ?? value
}

// Phase 1 reports percentages on a 0–100 scale, so append the sign without scaling.
function formatPercent(value: number): string {
  return `${formatNumber(roundToPrecision(value, 1), 1)}%`
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function formatDateValue(fieldType: FieldType, raw: string): string {
  if (fieldType === 'date') {
    return raw
  }
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) {
    return raw
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/**
 * Renders one decoded summary result for the sticky footer. Numeric results are
 * rounded before formatting so SQLite REAL noise (0.30000000000000004) never
 * leaks into the UI, and a null aggregate is shown as an em dash.
 */
export function formatColumnSummaryValue(
  field: CatalogField,
  result: ColumnSummaryResult
): string {
  const value = result.value
  if (value === null || value === undefined) {
    return EMPTY_VALUE
  }
  if (PERCENT_SUMMARY_OPS.has(result.op)) {
    return typeof value === 'number' ? formatPercent(value) : formatAggregateString(value)
  }
  if (INTEGER_SUMMARY_OPS.has(result.op)) {
    // Unsafe integers arrive as exact decimal strings and must never be rounded by the UI.
    return typeof value === 'number' ? formatNumber(Math.trunc(value), 0) : value
  }
  if (result.op === 'sum' || result.op === 'avg' || result.op === 'min' || result.op === 'max') {
    return typeof value === 'number'
      ? formatNumber(value, Number.isInteger(value) ? 0 : 6)
      : formatAggregateString(value)
  }
  if (result.op === 'earliest' || result.op === 'latest') {
    return formatDateValue(field.fieldType, String(value))
  }
  return String(value)
}
