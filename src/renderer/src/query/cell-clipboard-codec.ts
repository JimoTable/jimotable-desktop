import type { CatalogField, SelectOptionDefinition } from '@shared/catalog/catalog-types'

export type ClipboardParseResult =
  | { ok: true; value: unknown }
  | { ok: false; error: string }

function selectOptions(field: CatalogField): SelectOptionDefinition[] {
  if (field.definition.type !== 'single_select' && field.definition.type !== 'multi_select') {
    return []
  }
  return field.definition.config.options
}

type OptionKeyResolution =
  | { ok: true; key: string }
  | { ok: false; error: string }

/**
 * Exact raw keys win over labels so valid keys with surrounding whitespace survive copy/paste;
 * trimming is only a fallback for human-entered tokens.
 */
function resolveSelectOption(
  options: SelectOptionDefinition[],
  rawToken: string
): OptionKeyResolution {
  const exactRawKey = options.find((option) => option.key === rawToken)
  if (exactRawKey) {
    return { ok: true, key: exactRawKey.key }
  }
  const exactRawLabels = options.filter((option) => option.label === rawToken)
  if (exactRawLabels.length === 1) {
    return { ok: true, key: exactRawLabels[0]!.key }
  }
  if (exactRawLabels.length > 1) {
    return { ok: false, error: '选项标签存在重复，请使用选项 key 粘贴' }
  }
  const trimmed = rawToken.trim()
  if (trimmed.length === 0) {
    return { ok: false, error: `选项「${rawToken}」不存在` }
  }
  const exactKey = options.find((option) => option.key === trimmed)
  if (exactKey) {
    return { ok: true, key: exactKey.key }
  }
  const exactLabels = options.filter((option) => option.label === trimmed)
  if (exactLabels.length === 1) {
    return { ok: true, key: exactLabels[0]!.key }
  }
  if (exactLabels.length > 1) {
    return { ok: false, error: '选项标签存在重复，请使用选项 key 粘贴' }
  }
  const lower = trimmed.toLowerCase()
  const insensitiveKeys = options.filter((option) => option.key.toLowerCase() === lower)
  if (insensitiveKeys.length === 1) {
    return { ok: true, key: insensitiveKeys[0]!.key }
  }
  if (insensitiveKeys.length > 1) {
    return { ok: false, error: '选项 key 存在大小写冲突，请使用选项 key 粘贴' }
  }
  const insensitiveLabels = options.filter(
    (option) => option.label.toLowerCase() === lower
  )
  if (insensitiveLabels.length === 1) {
    return { ok: true, key: insensitiveLabels[0]!.key }
  }
  if (insensitiveLabels.length > 1) {
    return { ok: false, error: '选项标签存在重复，请使用选项 key 粘贴' }
  }
  return { ok: false, error: `选项「${trimmed}」不存在` }
}

/**
 * Readable labels round-trip only when paste resolves them back to the same key and external
 * trimming cannot change them; otherwise serialize the canonical key.
 */
function serializeSingleSelect(field: CatalogField, key: string): string {
  const options = selectOptions(field)
  const option = options.find((candidate) => candidate.key === key)
  if (!option) {
    return key
  }
  const label = option.label
  if (label.trim() === label) {
    const roundTrip = parseClipboardValueForField(field, label)
    if (roundTrip.ok && roundTrip.value === key) {
      return label
    }
  }
  return option.key
}

/** RFC-4180 single-line CSV parser supporting quoted commas and Chinese commas outside quotes. */
function parseDelimitedSelectCandidates(input: string): string[] | null {
  const candidates: string[] = []
  let current = ''
  let inQuotes = false
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index] as string
    if (inQuotes) {
      if (character === '"') {
        if (input[index + 1] === '"') {
          current += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        current += character
      }
      continue
    }
    if (character === '"' && current.trim().length === 0) {
      current = ''
      inQuotes = true
    } else if (character === ',' || character === '，') {
      const token = current.trim()
      if (token.length > 0) {
        candidates.push(token)
      }
      current = ''
    } else {
      current += character
    }
  }
  if (inQuotes) {
    return null
  }
  const token = current.trim()
  if (token.length > 0) {
    candidates.push(token)
  }
  return candidates
}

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

function isValidIsoDateTime(value: string): boolean {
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
  const hour = Number(match[2])
  const minute = Number(match[3])
  const second = match[4] === undefined ? 0 : Number(match[4])
  if (hour > 23 || minute > 59 || second > 59) {
    return false
  }
  return Number.isFinite(Date.parse(value))
}

function serializeRelationValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'object' && item !== null) {
          const record = item as Record<string, unknown>
          if (typeof record.label === 'string' && record.label.length > 0) {
            return record.label
          }
          if (typeof record.recordId === 'string' && record.recordId.length > 0) {
            return record.recordId
          }
        }
        return String(item)
      })
      .join(', ')
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

function serializeAttachmentValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'object' && item !== null) {
          const record = item as Record<string, unknown>
          if (typeof record.fileName === 'string' && record.fileName.length > 0) {
            return record.fileName
          }
          if (
            typeof record.attachmentId === 'string' &&
            record.attachmentId.length > 0
          ) {
            return record.attachmentId
          }
        }
        return String(item)
      })
      .join(', ')
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

export function serializeCellForClipboard(
  field: CatalogField,
  value: unknown
): string {
  if (value === null || value === undefined) {
    return ''
  }
  switch (field.fieldType) {
    case 'single_select':
      return serializeSingleSelect(field, String(value))
    case 'multi_select':
      if (Array.isArray(value)) {
        // Canonical JSON key arrays are lossless for commas, brackets, quotes and duplicate labels.
        return JSON.stringify(value.map((item) => String(item)))
      }
      return String(value)
    case 'boolean':
      return value === true || value === 'true' ? 'true' : 'false'
    case 'json':
      return JSON.stringify(value)
    case 'relation':
      return serializeRelationValue(value)
    case 'attachment':
      return serializeAttachmentValue(value)
    default:
      return String(value)
  }
}

function parseMultiSelect(
  field: CatalogField,
  trimmed: string
): ClipboardParseResult {
  let candidates: string[]
  if (trimmed.startsWith('[')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return { ok: false, error: '请输入有效的选项列表（JSON 字符串数组或逗号分隔）' }
    }
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
      return { ok: false, error: '请输入有效的选项列表（JSON 字符串数组或逗号分隔）' }
    }
    // Keep JSON string elements exact so whitespace-bearing and whitespace-only keys round-trip.
    candidates = parsed as string[]
  } else {
    const delimited = parseDelimitedSelectCandidates(trimmed)
    if (delimited === null) {
      return { ok: false, error: '请输入有效的选项列表（引号未闭合）' }
    }
    candidates = delimited
  }
  if (candidates.length === 0) {
    if (field.definition.nullable) {
      return { ok: true, value: [] }
    }
    return { ok: false, error: `字段「${field.displayName}」不能为空` }
  }
  const keys: string[] = []
  const seen = new Set<string>()
  const options = selectOptions(field)
  for (const candidate of candidates) {
    const resolved = resolveSelectOption(options, candidate)
    if (!resolved.ok) {
      return resolved
    }
    if (!seen.has(resolved.key)) {
      seen.add(resolved.key)
      keys.push(resolved.key)
    }
  }
  return { ok: true, value: keys }
}

export function parseClipboardValueForField(
  field: CatalogField,
  rawText: string
): ClipboardParseResult {
  if (field.fieldType === 'relation' || field.fieldType === 'attachment') {
    const kind = field.fieldType === 'relation' ? '关联' : '附件'
    return {
      ok: false,
      error: `字段「${field.displayName}」是${kind}字段，不支持从剪贴板粘贴`
    }
  }
  if (field.fieldType === 'single_select') {
    const options = selectOptions(field)
    // Exact raw matching runs before empty handling so whitespace-only keys and padded labels work.
    if (rawText.length > 0) {
      const rawKey = options.find((option) => option.key === rawText)
      if (rawKey) {
        return { ok: true, value: rawKey.key }
      }
      const rawLabels = options.filter((option) => option.label === rawText)
      if (rawLabels.length === 1) {
        return { ok: true, value: rawLabels[0]!.key }
      }
      if (rawLabels.length > 1) {
        return { ok: false, error: '选项标签存在重复，请使用选项 key 粘贴' }
      }
    }
    if (rawText.trim().length === 0) {
      if (field.definition.nullable) {
        return { ok: true, value: null }
      }
      return { ok: false, error: `字段「${field.displayName}」不能为空` }
    }
    const resolved = resolveSelectOption(options, rawText)
    if (!resolved.ok) {
      return resolved
    }
    return { ok: true, value: resolved.key }
  }
  const trimmed = rawText.trim()
  if (trimmed.length === 0) {
    if (field.definition.nullable) {
      return { ok: true, value: null }
    }
    return { ok: false, error: `字段「${field.displayName}」不能为空` }
  }
  switch (field.fieldType) {
    case 'short_text':
    case 'long_text':
      return { ok: true, value: trimmed }
    case 'integer': {
      if (!/^-?\d+$/.test(trimmed)) {
        return { ok: false, error: '请输入整数' }
      }
      const value = Number(trimmed)
      if (!Number.isSafeInteger(value)) {
        return { ok: false, error: '请输入有效的安全整数' }
      }
      return { ok: true, value }
    }
    case 'decimal': {
      if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
        return { ok: false, error: '请输入数字' }
      }
      const value = Number(trimmed)
      if (!Number.isFinite(value)) {
        return { ok: false, error: '请输入有效的数字' }
      }
      return { ok: true, value }
    }
    case 'boolean': {
      const lower = trimmed.toLowerCase()
      if (lower === 'true' || lower === '1' || lower === 'yes' || lower === '是') {
        return { ok: true, value: true }
      }
      if (lower === 'false' || lower === '0' || lower === 'no' || lower === '否') {
        return { ok: true, value: false }
      }
      return { ok: false, error: '请输入布尔值（true/false、yes/no、是/否）' }
    }
    case 'date':
      if (!isValidIsoDate(trimmed)) {
        return { ok: false, error: '请输入有效的日期（YYYY-MM-DD）' }
      }
      return { ok: true, value: trimmed }
    case 'datetime':
      if (!isValidIsoDateTime(trimmed)) {
        return { ok: false, error: '请输入有效的日期时间（ISO-8601）' }
      }
      return { ok: true, value: trimmed }
    case 'url': {
      try {
        const url = new URL(trimmed)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
          return { ok: false, error: '请输入以 http:// 或 https:// 开头的链接' }
        }
        return { ok: true, value: trimmed }
      } catch {
        return { ok: false, error: '请输入有效的 http/https 链接' }
      }
    }
    case 'email':
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
        return { ok: false, error: '请输入有效的邮箱地址' }
      }
      return { ok: true, value: trimmed }
    case 'json':
      try {
        return { ok: true, value: JSON.parse(trimmed) as unknown }
      } catch {
        return { ok: false, error: '请输入有效的 JSON' }
      }
    case 'multi_select':
      return parseMultiSelect(field, trimmed)
    default:
      return { ok: true, value: trimmed }
  }
}

export function canClearFieldValue(field: CatalogField): boolean {
  return (
    field.definition.nullable &&
    field.fieldType !== 'relation' &&
    field.fieldType !== 'attachment'
  )
}
