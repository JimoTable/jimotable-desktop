import type { FieldType } from '@shared/catalog/catalog-types'

export type CreatableImportFieldType = Exclude<FieldType, 'relation' | 'attachment'>

export const CREATABLE_IMPORT_FIELD_TYPES: readonly CreatableImportFieldType[] = [
  'short_text',
  'long_text',
  'integer',
  'decimal',
  'boolean',
  'date',
  'datetime',
  'single_select',
  'multi_select',
  'url',
  'email',
  'json'
]

function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) {
    return false
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false
  }
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(year, month - 1, day)
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

function isIsoDateTime(value: string): boolean {
  const match =
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:Z|[+-]\d{2}:?\d{2})?$/.exec(
      value
    )
  if (!match) {
    return false
  }
  if (!isValidIsoDate(match[1] ?? '')) {
    return false
  }
  if (Number(match[2]) > 23 || Number(match[3]) > 59) {
    return false
  }
  if (match[4] !== undefined && Number(match[4]) > 59) {
    return false
  }
  return Number.isFinite(Date.parse(value))
}

function isBooleanLiteral(value: string): boolean {
  const lower = value.toLowerCase()
  return (
    lower === 'true' ||
    lower === 'false' ||
    lower === 'yes' ||
    lower === 'no' ||
    lower === '是' ||
    lower === '否'
  )
}

function isStrictInteger(value: string): boolean {
  if (!/^-?(?:0|[1-9]\d*)$/.test(value)) {
    return false
  }
  return Number.isSafeInteger(Number(value))
}

function isStrictDecimalCandidate(value: string): boolean {
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
    return false
  }
  return Number.isFinite(Number(value))
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

export function inferColumnFieldType(
  values: readonly string[]
): CreatableImportFieldType {
  const nonEmpty = values
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
  if (nonEmpty.length === 0) {
    return 'short_text'
  }
  if (nonEmpty.every(isBooleanLiteral)) {
    return 'boolean'
  }
  if (nonEmpty.every(isStrictInteger)) {
    return 'integer'
  }
  if (nonEmpty.every(isStrictDecimalCandidate)) {
    return 'decimal'
  }
  if (nonEmpty.every(isValidIsoDate)) {
    return 'date'
  }
  if (nonEmpty.every(isIsoDateTime)) {
    return 'datetime'
  }
  if (nonEmpty.every(isHttpUrl)) {
    return 'url'
  }
  if (nonEmpty.every(isEmail)) {
    return 'email'
  }
  if (
    nonEmpty.some(
      (value) => value.includes('\n') || value.includes('\r') || value.length > 120
    )
  ) {
    return 'long_text'
  }
  return 'short_text'
}

export function deriveTableNameFromFileName(fileName: string): string {
  const stripped = fileName.trim().replace(/\.(csv|xlsx)$/i, '').trim()
  return stripped.length > 0 ? stripped : '导入数据表'
}
