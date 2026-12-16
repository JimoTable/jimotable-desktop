import type { CatalogField } from '@shared/catalog/catalog-types'

/**
 * Mirrors the character limits enforced by `src/main/table-engine/field-value-codec.ts`.
 * Generated copy suffixes must leave room for the original prefix inside these limits.
 */
export const DUPLICATE_TEXT_MAX_LENGTH = {
  short_text: 2_000,
  long_text: 100_000
} as const

/**
 * Keep prefix queries within QUERY_DSL_LIMITS.maxFilterNodes (50): each query adds the root
 * `and` node on top of at most 30 predicate nodes.
 */
export const DUPLICATE_PREFIX_QUERY_CHUNK_SIZE = 30

const COPY_SUFFIX_PATTERN = /-copy(?:-\d+)?$/
/** Reserve enough room for realistic `-copy-N` suffixes when deriving a lookup prefix. */
const LOOKUP_PREFIX_SUFFIX_RESERVE = 64
/** Well below SQLite's 50,000-byte LIKE pattern limit even after escaping and appending `%`. */
const MAX_STARTS_WITH_ESCAPED_UTF8_BYTES = 16_000
const LIKE_TRAILING_PERCENT_BYTES = 1

function escapedLikeUtf8ByteLength(codePoint: number): number {
  if (codePoint <= 0x7f) {
    return codePoint === 0x25 || codePoint === 0x5f || codePoint === 0x5c ? 2 : 1
  }
  if (codePoint <= 0x7ff) {
    return 2
  }
  if (codePoint <= 0xffff) {
    return 3
  }
  return 4
}

/**
 * Caps a STARTS_WITH lookup prefix so its escaped UTF-8 LIKE pattern, including the trailing `%`,
 * stays within the byte budget without splitting UTF-16 surrogate pairs.
 */
export function capLikeLookupPrefix(
  prefix: string,
  maxEscapedUtf8Bytes = MAX_STARTS_WITH_ESCAPED_UTF8_BYTES
): string {
  const byteBudget = Math.max(0, maxEscapedUtf8Bytes - LIKE_TRAILING_PERCENT_BYTES)
  let usedBytes = 0
  let endIndex = 0
  for (let index = 0; index < prefix.length; ) {
    const codeUnit = prefix.charCodeAt(index)
    let codePoint = codeUnit
    let width = 1
    if (
      codeUnit >= 0xd800 &&
      codeUnit <= 0xdbff &&
      index + 1 < prefix.length
    ) {
      const next = prefix.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = (codeUnit - 0xd800) * 0x400 + (next - 0xdc00) + 0x10000
        width = 2
      }
    }
    const cost = escapedLikeUtf8ByteLength(codePoint)
    if (usedBytes + cost > byteBudget) {
      break
    }
    usedBytes += cost
    index += width
    endIndex = index
  }
  return prefix.slice(0, endIndex)
}

export function isNullableUniqueWithoutDefault(field: CatalogField): boolean {
  return (
    field.unique &&
    field.definition.nullable &&
    (field.definition.defaultValue === null || field.definition.defaultValue === undefined)
  )
}

export function isDuplicateTextUniqueField(field: CatalogField): boolean {
  return (
    field.unique &&
    (field.fieldType === 'short_text' || field.fieldType === 'long_text') &&
    !isNullableUniqueWithoutDefault(field)
  )
}

/** Only required/defaulted unique non-text fields still block duplication. */
export function isDuplicateBlockingUniqueField(field: CatalogField): boolean {
  return (
    field.unique &&
    !isNullableUniqueWithoutDefault(field) &&
    field.fieldType !== 'short_text' &&
    field.fieldType !== 'long_text'
  )
}

function maxLengthForField(field: CatalogField): number {
  return field.fieldType === 'long_text'
    ? DUPLICATE_TEXT_MAX_LENGTH.long_text
    : DUPLICATE_TEXT_MAX_LENGTH.short_text
}

function lookupPrefixForBase(field: CatalogField, base: string): string {
  const maxLength = maxLengthForField(field)
  const safePrefixLength = Math.max(1, maxLength - LOOKUP_PREFIX_SUFFIX_RESERVE)
  const storagePrefix =
    base.length <= safePrefixLength ? base : base.slice(0, safePrefixLength)
  return capLikeLookupPrefix(storagePrefix)
}

export interface DuplicateTextBase {
  base: string
  /** True when an empty original value had no default and uses `copy-1`, `copy-2`, ... */
  numberedFallback: boolean
  /** Prefix that every generated candidate starts with, safe for a STARTS_WITH scan. */
  queryPrefix: string
}

export function resolveDuplicateTextBase(field: CatalogField, raw: unknown): DuplicateTextBase {
  const rawText = raw === null || raw === undefined ? '' : String(raw)
  if (rawText.length === 0) {
    const defaultValue = field.definition.defaultValue
    if (defaultValue === null || defaultValue === undefined) {
      return {
        base: 'copy',
        numberedFallback: true,
        queryPrefix: lookupPrefixForBase(field, 'copy')
      }
    }
    const base = String(defaultValue).length > 0 ? String(defaultValue) : 'copy'
    return {
      base,
      numberedFallback: false,
      queryPrefix: lookupPrefixForBase(field, base)
    }
  }
  const stripped = rawText.replace(COPY_SUFFIX_PATTERN, '')
  const base = stripped.length > 0 ? stripped : 'copy'
  return {
    base,
    numberedFallback: false,
    queryPrefix: lookupPrefixForBase(field, base)
  }
}

function fitCopyValue(base: string, suffix: string, maxLength: number): string {
  const prefixLength = Math.max(0, maxLength - suffix.length)
  return `${base.slice(0, prefixLength)}${suffix}`
}

export function allocateDuplicateTextValue(
  field: CatalogField,
  raw: unknown,
  usedValues: ReadonlySet<string>
): string {
  const { base, numberedFallback } = resolveDuplicateTextBase(field, raw)
  const maxLength = maxLengthForField(field)
  if (numberedFallback) {
    for (let index = 1; ; index += 1) {
      const candidate = fitCopyValue(base, `-${index}`, maxLength)
      if (!usedValues.has(candidate)) {
        return candidate
      }
    }
  }
  for (let index = 1; ; index += 1) {
    const suffix = index === 1 ? '-copy' : `-copy-${index}`
    const candidate = fitCopyValue(base, suffix, maxLength)
    if (!usedValues.has(candidate)) {
      return candidate
    }
  }
}
