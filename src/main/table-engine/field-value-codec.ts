import Decimal from 'decimal.js'
import {
  FIELD_TYPES,
  SELECT_COLORS,
  type AttachmentItemMetadata,
  type CatalogField,
  type FieldDefinition,
  type FieldType,
  type RelationFieldConfig,
  type SelectOptionDefinition
} from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import { toPhysicalColumnName } from '@shared/identifiers/sql-identifier-guard'
import type { SyncDatabaseValue } from '../sqlite/sync-database'

const MAX_SHORT_TEXT_LENGTH = 2_000
const MAX_LONG_TEXT_LENGTH = 100_000
const MAX_URL_LENGTH = 2_048
const MAX_EMAIL_LENGTH = 320
const MAX_DATE_LENGTH = 10
const MAX_DATETIME_LENGTH = 64
const MAX_JSON_LENGTH = 1_000_000
const MAX_SELECT_OPTIONS = 1_000
const MAX_ATTACHMENTS = 200
const MAX_ATTACHMENT_FILE_NAME = 512
const MAX_ATTACHMENT_MIME = 255
const MAX_ATTACHMENT_SHA256 = 128

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/
const RECORD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export type FieldValueMode = 'create' | 'update'

export function assertFieldType(value: unknown): FieldType {
  if (typeof value !== 'string' || !(FIELD_TYPES as readonly string[]).includes(value)) {
    throw new JimoError('INVALID_SCHEMA', `Unsupported field type: ${String(value)}`)
  }
  return value as FieldType
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(fieldLabel: string, message: string, details?: Record<string, unknown>): never {
  throw new JimoError('INVALID_PAYLOAD', `Invalid value for ${fieldLabel}: ${message}`, details)
}

function invalidDefinition(message: string, details?: Record<string, unknown>): never {
  throw new JimoError('INVALID_SCHEMA', message, details)
}

function readConfig(definition: FieldDefinition): Record<string, unknown> {
  return isPlainObject(definition.config) ? definition.config : {}
}

function readOptions(definition: FieldDefinition): SelectOptionDefinition[] {
  const options = readConfig(definition).options
  return Array.isArray(options) ? (options as SelectOptionDefinition[]) : []
}

function optionKeySet(definition: FieldDefinition): Set<string> {
  return new Set(readOptions(definition).map((option) => option.key))
}

export function getRelationConfig(field: CatalogField): RelationFieldConfig | null {
  if (field.fieldType !== 'relation' || field.definition.type !== 'relation') {
    return null
  }
  return field.definition.config
}

function isSelectColor(value: unknown): boolean {
  return typeof value === 'string' && (SELECT_COLORS as readonly string[]).includes(value)
}

function normalizeOptions(fieldType: FieldType, rawOptions: unknown): SelectOptionDefinition[] {
  if (!Array.isArray(rawOptions)) {
    invalidDefinition(`${fieldType} field requires a config.options array`)
  }
  if (rawOptions.length > MAX_SELECT_OPTIONS) {
    invalidDefinition(`A select field supports at most ${MAX_SELECT_OPTIONS} options`)
  }
  const keys = new Set<string>()
  return rawOptions.map((candidate) => {
    if (!isPlainObject(candidate)) {
      invalidDefinition('Each select option must be an object')
    }
    const key = candidate.key
    const label = candidate.label
    const color = candidate.color
    if (typeof key !== 'string' || key.length === 0 || key.length > 64) {
      invalidDefinition('Select option keys must be non-empty strings of at most 64 characters')
    }
    if (keys.has(key)) {
      invalidDefinition(`Duplicate select option key: ${key}`)
    }
    keys.add(key)
    if (typeof label !== 'string' || label.length === 0 || label.length > 200) {
      invalidDefinition(`Select option label must be a non-empty string: ${key}`)
    }
    if (!isSelectColor(color)) {
      invalidDefinition(`Invalid select option color: ${String(color)}`)
    }
    return { key, label, color: color as SelectOptionDefinition['color'] }
  })
}

function normalizeRelationConfig(rawConfig: unknown): RelationFieldConfig {
  if (!isPlainObject(rawConfig)) {
    invalidDefinition('relation field requires a config object')
  }
  const cardinality = rawConfig.cardinality
  const targetTableId = rawConfig.targetTableId
  const labelFieldId = rawConfig.labelFieldId
  const onDelete = rawConfig.onDelete
  if (cardinality !== 'SINGLE' && cardinality !== 'MULTIPLE') {
    invalidDefinition("relation.cardinality must be 'SINGLE' or 'MULTIPLE'")
  }
  if (typeof targetTableId !== 'string' || !RECORD_ID_PATTERN.test(targetTableId)) {
    invalidDefinition('relation.targetTableId is invalid')
  }
  if (typeof labelFieldId !== 'string' || !RECORD_ID_PATTERN.test(labelFieldId)) {
    invalidDefinition('relation.labelFieldId is invalid')
  }
  if (onDelete !== 'RESTRICT' && onDelete !== 'SET_NULL') {
    invalidDefinition("relation.onDelete must be 'RESTRICT' or 'SET_NULL'")
  }
  return { cardinality, targetTableId, labelFieldId, onDelete }
}

function normalizeAttachmentConfig(rawConfig: unknown): { maxFiles?: number } {
  if (rawConfig === undefined) {
    return {}
  }
  if (!isPlainObject(rawConfig)) {
    invalidDefinition('attachment field requires a config object')
  }
  const maxFiles = rawConfig.maxFiles
  if (maxFiles !== undefined) {
    if (!Number.isInteger(maxFiles) || (maxFiles as number) < 1 || (maxFiles as number) > 1_000) {
      invalidDefinition('attachment.maxFiles must be an integer between 1 and 1000')
    }
    return { maxFiles: maxFiles as number }
  }
  return {}
}

/** Validates caller-supplied metadata and produces a fully-populated, JSON-safe definition. */
export function buildFieldDefinition(
  fieldType: FieldType,
  definition?: FieldDefinition
): FieldDefinition {
  assertFieldType(fieldType)
  if (!definition) {
    if (fieldType === 'relation') {
      invalidDefinition('relation field requires an explicit definition with targetTableId')
    }
    if (fieldType === 'single_select' || fieldType === 'multi_select') {
      return {
        type: fieldType,
        config: { options: [] },
        nullable: true,
        defaultValue: null
      }
    }
    if (fieldType === 'attachment') {
      return {
        type: 'attachment',
        config: {},
        nullable: true,
        defaultValue: null
      }
    }
    return {
      type: fieldType as Exclude<
        FieldType,
        'single_select' | 'multi_select' | 'relation' | 'attachment'
      >,
      config: {},
      nullable: true,
      defaultValue: null
    }
  }
  if (definition.type !== fieldType) {
    invalidDefinition(
      `Definition type ${definition.type} does not match field type ${fieldType}`
    )
  }
  const nullable = definition.nullable === undefined ? true : definition.nullable
  if (typeof nullable !== 'boolean') {
    invalidDefinition('definition.nullable must be a boolean')
  }

  if (fieldType === 'single_select' || fieldType === 'multi_select') {
    const options = normalizeOptions(fieldType, readConfig(definition).options)
    const rawDefault = definition.defaultValue
    const defaultValue =
      rawDefault === undefined || rawDefault === null ? null : validateSelectDefault(
        fieldType,
        options,
        rawDefault
      )
    return {
      type: fieldType,
      config: { options },
      nullable,
      defaultValue
    } as FieldDefinition
  }

  if (fieldType === 'relation') {
    const config = normalizeRelationConfig(readConfig(definition))
    if (definition.defaultValue !== undefined && definition.defaultValue !== null) {
      invalidDefinition('relation fields cannot define a default value')
    }
    if (config.onDelete === 'SET_NULL' && !nullable) {
      invalidDefinition('relation onDelete SET_NULL requires nullable: true')
    }
    return { type: 'relation', config, nullable, defaultValue: null }
  }

  if (fieldType === 'attachment') {
    const config = normalizeAttachmentConfig(readConfig(definition))
    if (definition.defaultValue !== undefined && definition.defaultValue !== null) {
      invalidDefinition('attachment fields cannot define a default value')
    }
    return { type: 'attachment', config, nullable, defaultValue: null }
  }

  const normalized: FieldDefinition = {
    type: fieldType as Exclude<
      FieldType,
      'single_select' | 'multi_select' | 'relation' | 'attachment'
    >,
    config: isPlainObject(definition.config) ? { ...definition.config } : {},
    nullable,
    defaultValue: definition.defaultValue === undefined ? null : definition.defaultValue
  }
  if (normalized.defaultValue !== null) {
    coerceNonNullValue(fieldType, normalized, normalized.defaultValue)
  }
  return normalized
}

function validateSelectDefault(
  fieldType: 'single_select' | 'multi_select',
  options: SelectOptionDefinition[],
  rawDefault: unknown
): string | string[] {
  const keys = new Set(options.map((option) => option.key))
  if (fieldType === 'single_select') {
    if (typeof rawDefault !== 'string' || !keys.has(rawDefault)) {
      invalidDefinition('single_select.defaultValue must be an existing option key')
    }
    return rawDefault
  }
  if (!Array.isArray(rawDefault) || rawDefault.some((item) => typeof item !== 'string')) {
    invalidDefinition('multi_select.defaultValue must be an array of option keys')
  }
  for (const key of rawDefault) {
    if (!keys.has(key)) {
      invalidDefinition(`multi_select.defaultValue references unknown option: ${key}`)
    }
  }
  return [...new Set(rawDefault)]
}

function checkTextLength(fieldLabel: string, value: string, maxLength: number): string {
  if (value.length > maxLength) {
    invalid(fieldLabel, `text exceeds ${maxLength} characters`)
  }
  return value
}

function isValidDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value)
  if (!match) {
    return false
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

function checkRecordId(fieldLabel: string, value: unknown): string {
  if (typeof value !== 'string' || !RECORD_ID_PATTERN.test(value)) {
    invalid(fieldLabel, 'relation values must be record identifiers')
  }
  return value
}

function normalizeAttachmentItems(
  fieldLabel: string,
  fieldDefinition: FieldDefinition,
  value: unknown
): AttachmentItemMetadata[] {
  if (!Array.isArray(value)) {
    invalid(fieldLabel, 'attachment value must be an array of attachment metadata')
  }
  const maxFiles =
    fieldDefinition.type === 'attachment' ? fieldDefinition.config.maxFiles : undefined
  if (maxFiles !== undefined && value.length > maxFiles) {
    invalid(fieldLabel, `attachment count exceeds maxFiles (${maxFiles})`)
  }
  if (value.length > MAX_ATTACHMENTS) {
    invalid(fieldLabel, `attachment count exceeds ${MAX_ATTACHMENTS}`)
  }
  return value.map((candidate) => {
    if (!isPlainObject(candidate)) {
      invalid(fieldLabel, 'attachment metadata must be an object')
    }
    const { attachmentId, fileName, mimeType, sizeBytes, sha256, createdAt } = candidate
    if (typeof attachmentId !== 'string' || attachmentId.length === 0) {
      invalid(fieldLabel, 'attachmentId is required')
    }
    if (typeof fileName !== 'string' || fileName.length === 0 || fileName.length > MAX_ATTACHMENT_FILE_NAME) {
      invalid(fieldLabel, 'fileName is invalid')
    }
    if (typeof mimeType !== 'string' || mimeType.length === 0 || mimeType.length > MAX_ATTACHMENT_MIME) {
      invalid(fieldLabel, 'mimeType is invalid')
    }
    if (typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
      invalid(fieldLabel, 'sizeBytes must be a non-negative integer')
    }
    if (typeof sha256 !== 'string' || sha256.length === 0 || sha256.length > MAX_ATTACHMENT_SHA256) {
      invalid(fieldLabel, 'sha256 is invalid')
    }
    if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) {
      invalid(fieldLabel, 'createdAt must be an ISO date string')
    }
    return { attachmentId, fileName, mimeType, sizeBytes, sha256, createdAt }
  })
}

function coerceNonNullValue(
  fieldType: FieldType,
  definition: FieldDefinition,
  value: unknown,
  fieldLabel: string = definition.type
): SyncDatabaseValue {
  switch (fieldType) {
    case 'short_text':
      if (typeof value !== 'string') {
        invalid(fieldLabel, 'expected a string')
      }
      return checkTextLength(fieldLabel, value, MAX_SHORT_TEXT_LENGTH)
    case 'long_text':
      if (typeof value !== 'string') {
        invalid(fieldLabel, 'expected a string')
      }
      return checkTextLength(fieldLabel, value, MAX_LONG_TEXT_LENGTH)
    case 'url': {
      if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) {
        invalid(fieldLabel, 'expected an HTTP(S) URL string')
      }
      let parsed: URL
      try {
        parsed = new URL(value)
      } catch {
        invalid(fieldLabel, 'expected a valid URL')
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        invalid(fieldLabel, 'URL protocol must be http or https')
      }
      return value
    }
    case 'email':
      if (
        typeof value !== 'string' ||
        value.length > MAX_EMAIL_LENGTH ||
        !EMAIL_PATTERN.test(value)
      ) {
        invalid(fieldLabel, 'expected a valid email address')
      }
      return value
    case 'date':
      if (typeof value !== 'string' || value.length > MAX_DATE_LENGTH || !isValidDate(value)) {
        invalid(fieldLabel, 'expected a YYYY-MM-DD date')
      }
      return value
    case 'datetime':
      if (
        typeof value !== 'string' ||
        value.length > MAX_DATETIME_LENGTH ||
        !DATETIME_PATTERN.test(value) ||
        Number.isNaN(Date.parse(value))
      ) {
        invalid(fieldLabel, 'expected an ISO-8601 datetime')
      }
      return value
    case 'integer':
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        invalid(fieldLabel, 'expected a safe integer')
      }
      return value
    case 'decimal': {
      if (typeof value !== 'number' && typeof value !== 'string') {
        invalid(fieldLabel, 'expected a number')
      }
      let decimal: Decimal
      try {
        decimal = new Decimal(value)
      } catch {
        invalid(fieldLabel, 'expected a valid decimal number')
      }
      if (!decimal.isFinite() || decimal.abs().greaterThan('1e308')) {
        invalid(fieldLabel, 'decimal value is outside the supported range')
      }
      return decimal.toNumber()
    }
    case 'boolean':
      if (typeof value !== 'boolean') {
        invalid(fieldLabel, 'expected a boolean')
      }
      return value ? 1 : 0
    case 'single_select': {
      if (typeof value !== 'string' || !optionKeySet(definition).has(value)) {
        invalid(fieldLabel, 'value must be one of the configured option keys')
      }
      return value
    }
    case 'multi_select': {
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
        invalid(fieldLabel, 'expected an array of option keys')
      }
      const allowed = optionKeySet(definition)
      for (const key of value) {
        if (!allowed.has(key)) {
          invalid(fieldLabel, `unknown option key: ${key}`)
        }
      }
      return JSON.stringify([...new Set(value as string[])])
    }
    case 'json': {
      let serialized: string
      try {
        serialized = JSON.stringify(value)
      } catch {
        invalid(fieldLabel, 'value is not JSON serializable')
      }
      if (serialized === undefined) {
        invalid(fieldLabel, 'value is not JSON serializable')
      }
      return checkTextLength(fieldLabel, serialized, MAX_JSON_LENGTH)
    }
    case 'relation': {
      if (definition.type !== 'relation') {
        invalid(fieldLabel, 'relation definition is missing')
      }
      if (definition.config.cardinality === 'SINGLE') {
        return checkRecordId(fieldLabel, value)
      }
      if (!Array.isArray(value)) {
        invalid(fieldLabel, 'multiple relation value must be an array of record identifiers')
      }
      return JSON.stringify([...new Set(value.map((item) => checkRecordId(fieldLabel, item)))])
    }
    case 'attachment':
      return JSON.stringify(normalizeAttachmentItems(fieldLabel, definition, value))
  }
}

/** Encodes a definition default for backfilling existing rows; null means no default. */
export function encodeFieldDefaultValue(
  fieldType: FieldType,
  definition: FieldDefinition
): SyncDatabaseValue {
  if (definition.defaultValue === null || definition.defaultValue === undefined) {
    return null
  }
  return coerceNonNullValue(fieldType, definition, definition.defaultValue)
}

/** Encodes one logical value, applying the field default for absent input. */
export function encodeFieldValue(
  field: CatalogField,
  value: unknown,
  applyDefaultOnNull = true
): SyncDatabaseValue {
  if (value === undefined || value === null) {
    const defaultValue = field.definition.defaultValue
    if (
      defaultValue !== undefined &&
      defaultValue !== null &&
      (value === undefined || applyDefaultOnNull)
    ) {
      return coerceNonNullValue(
        field.fieldType,
        field.definition,
        defaultValue,
        field.displayName
      )
    }
    if (field.definition.nullable) {
      return null
    }
    invalid(field.displayName, 'field is not nullable')
  }
  return coerceNonNullValue(field.fieldType, field.definition, value, field.displayName)
}

export interface EncodedFieldValue {
  field: CatalogField
  value: SyncDatabaseValue
}

/**
 * Validates and encodes a record payload. `create` fills defaults for every field;
 * `update` only touches the supplied field ids so partial updates stay atomic.
 */
export function encodeFieldValues(
  fields: CatalogField[],
  payload: Record<string, unknown>,
  mode: FieldValueMode
): EncodedFieldValue[] {
  if (!isPlainObject(payload)) {
    invalid('record payload', 'expected an object of field values')
  }
  const fieldById = new Map(fields.map((field) => [field.fieldId, field]))
  for (const key of Object.keys(payload)) {
    if (!fieldById.has(key)) {
      invalid('record payload', `unknown field id: ${key}`)
    }
  }
  const encoded: EncodedFieldValue[] = []
  for (const field of fields) {
    const hasValue = Object.prototype.hasOwnProperty.call(payload, field.fieldId)
    if (mode === 'update' && !hasValue) {
      continue
    }
    encoded.push({
      field,
      value: encodeFieldValue(
        field,
        hasValue ? payload[field.fieldId] : undefined,
        mode === 'create'
      )
    })
  }
  return encoded
}

function parseStoredJson(field: CatalogField, raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    throw new JimoError('STORAGE_ERROR', `Stored JSON is corrupt for field ${field.fieldId}`)
  }
}

/** Converts a physical SQLite value back into the logical field value. */
export function decodeFieldValue(field: CatalogField, raw: SyncDatabaseValue | undefined): unknown {
  if (raw === null || raw === undefined) {
    return null
  }
  switch (field.fieldType) {
    case 'integer':
    case 'decimal':
      return Number(raw)
    case 'boolean':
      return Number(raw) === 1
    case 'multi_select': {
      const parsed = parseStoredJson(field, String(raw))
      return Array.isArray(parsed) ? parsed : null
    }
    case 'relation': {
      const config = getRelationConfig(field)
      if (config?.cardinality === 'MULTIPLE') {
        const parsed = parseStoredJson(field, String(raw))
        return Array.isArray(parsed) ? parsed : null
      }
      return String(raw)
    }
    case 'json':
      return parseStoredJson(field, String(raw))
    case 'attachment': {
      const parsed = parseStoredJson(field, String(raw))
      return Array.isArray(parsed) ? parsed : null
    }
    case 'short_text':
    case 'long_text':
    case 'date':
    case 'datetime':
    case 'single_select':
    case 'url':
    case 'email':
      return String(raw)
  }
}

export function decodeRowFieldValues(
  fields: CatalogField[],
  row: Record<string, SyncDatabaseValue>
): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  for (const field of fields) {
    values[field.fieldId] = decodeFieldValue(field, row[toPhysicalColumnName(field.fieldId)])
  }
  return values
}
