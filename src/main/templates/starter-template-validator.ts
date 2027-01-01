import {
  COLUMN_SUMMARY_OPS,
  FIELD_TYPES,
  GALLERY_CARD_SIZES,
  GALLERY_COVER_FITS,
  MAX_GALLERY_CARD_FIELDS,
  MAX_KANBAN_CARD_FIELDS,
  MAX_NAMED_VIEW_FIELD_ORDER,
  NAMED_VIEW_TYPES,
  isColumnSummaryOpSupported,
  type CatalogField,
  type ColumnSummaryOp,
  type FieldDefinition,
  type FieldType,
  type NamedViewConfig,
  type NamedViewType
} from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import {
  QUERY_DSL_LIMITS,
  QUERY_OPERATORS,
  QUERY_VALUE_TYPES,
  SORT_DIRECTIONS,
  type QueryFilterNode,
  type QueryGroupSpec,
  type QueryOperator,
  type QuerySortSpec,
  type SortDirection
} from '@shared/query-dsl/query-dsl-types'
import {
  STARTER_TEMPLATE_CATEGORIES,
  STARTER_TEMPLATE_LIMITS,
  STARTER_TEMPLATE_MANIFEST_VERSION,
  type StarterTemplateCategory,
  type StarterTemplateManifest,
  type StarterTemplateSummary,
  type TemplateFieldBlueprint,
  type TemplateRelationTargetBlueprint,
  type TemplateSampleRecordBlueprint,
  type TemplateTableBlueprint,
  type TemplateViewBlueprint,
  type TemplateViewFilterNode
} from '@shared/templates/starter-template-types'
import { buildFieldDefinition } from '../table-engine/field-value-codec'
import { validateNamedViewConfig } from '../table-engine/named-view-store'
import { compileRecordQuery } from '../table-engine/query-sql-compiler'

const TEMPLATE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/
const SYMBOLIC_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const SAMPLE_RECORD_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

const DATE_LITERAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const DATETIME_LITERAL_PATTERN =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const RELATIVE_DATE_TOKEN_PATTERN = /^\$today(?:[+-]\d+d)?$/
const RELATIVE_DATETIME_TOKEN_PATTERN = /^\$today(?:[+-]\d+d)?(?:T\d{2}:\d{2}(?::\d{2})?)?$/
const RELATIVE_TOKEN_PARTS = /^\$today(?:([+-])(\d+)d)?(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/

export const STARTER_TEMPLATE_RELATIVE_DATE_TOKEN_PATTERN = RELATIVE_DATE_TOKEN_PATTERN
export const STARTER_TEMPLATE_RELATIVE_DATETIME_TOKEN_PATTERN = RELATIVE_DATETIME_TOKEN_PATTERN

function fail(message: string, details?: Record<string, unknown>): never {
  throw new JimoError('INVALID_SCHEMA', message, details)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Rejects prototype-pollution keys, cycles and non-plain data anywhere in a manifest. */
function assertPlainData(value: unknown, label: string, seen = new Set<object>()): void {
  if (value === null || typeof value !== 'object') {
    return
  }
  if (seen.has(value)) {
    fail(`${label} contains a circular reference`)
  }
  seen.add(value)
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      assertPlainData(item, `${label}[${index}]`, seen)
    }
    seen.delete(value)
    return
  }
  if (!isPlainObject(value)) {
    fail(`${label} must be a plain object`)
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      fail(`${label} contains a forbidden key: ${key}`)
    }
    assertPlainData((value as Record<string, unknown>)[key], `${label}.${key}`, seen)
  }
  seen.delete(value)
}

function assertDisplayName(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    fail(`${label} must be a string`)
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    fail(`${label} must not be empty`)
  }
  if (trimmed.length > STARTER_TEMPLATE_LIMITS.maxDisplayNameLength) {
    fail(`${label} exceeds ${STARTER_TEMPLATE_LIMITS.maxDisplayNameLength} characters`)
  }
  return trimmed
}

function assertSymbolicKey(value: unknown, label: string): string {
  if (typeof value !== 'string' || !SYMBOLIC_KEY_PATTERN.test(value)) {
    fail(`${label} is not a valid symbolic key: ${String(value)}`)
  }
  if (FORBIDDEN_KEYS.has(value)) {
    fail(`${label} contains a forbidden key: ${value}`)
  }
  return value
}

function assertNonEmptyString(value: unknown, label: string, maxLength = 2_000): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail(`${label} must be a non-empty string`)
  }
  if (value.length > maxLength) {
    fail(`${label} exceeds ${maxLength} characters`)
  }
  return value
}

/** Validates relative-date token syntax and time ranges; returns null when malformed. */
export function parseStarterTemplateRelativeToken(
  value: string,
  fieldType: 'date' | 'datetime'
): { deltaDays: number; datePart?: string; hours?: number; minutes?: number; seconds?: number } | null {
  const pattern =
    fieldType === 'date' ? RELATIVE_DATE_TOKEN_PATTERN : RELATIVE_DATETIME_TOKEN_PATTERN
  if (!pattern.test(value)) {
    return null
  }
  const match = RELATIVE_TOKEN_PARTS.exec(value)
  if (!match) {
    return null
  }
  let deltaDays = 0
  if (match[1] !== undefined && match[2] !== undefined) {
    const rawDays = Number(match[2])
    if (!Number.isSafeInteger(rawDays) || rawDays > 3_650_000) {
      return null
    }
    deltaDays = match[1] === '-' ? -rawDays : rawDays
  }
  if (fieldType === 'date') {
    return { deltaDays }
  }
  if (match[3] === undefined) {
    return { deltaDays }
  }
  const hours = Number(match[3])
  const minutes = Number(match[4])
  const seconds = match[5] === undefined ? 0 : Number(match[5])
  if (hours > 23 || minutes > 59 || seconds > 59) {
    return null
  }
  return {
    deltaDays,
    hours,
    minutes,
    seconds: match[5] === undefined ? undefined : seconds
  }
}

function assertValidDateLiteral(value: string): boolean {
  const match = DATE_LITERAL_PATTERN.exec(value)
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

function assertValidRelativeOrLiteralDate(value: unknown, fieldType: 'date' | 'datetime', label: string): void {
  if (typeof value !== 'string') {
    fail(`${label} must be a date string`)
  }
  if (value.startsWith('$today')) {
    if (parseStarterTemplateRelativeToken(value, fieldType) === null) {
      fail(`${label} has an invalid relative date token: ${value}`)
    }
    return
  }
  if (fieldType === 'date') {
    if (!assertValidDateLiteral(value)) {
      fail(`${label} must be a YYYY-MM-DD date or $today token`)
    }
    return
  }
  if (!DATETIME_LITERAL_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
    fail(`${label} must be an ISO-8601 datetime or $today token`)
  }
}

interface NormalizedField {
  blueprint: TemplateFieldBlueprint
  displayName: string
  fieldType: FieldType
  unique: boolean
  nullable: boolean
  optionKeys: Set<string> | null
  definition: FieldDefinition | null
}

interface NormalizedTable {
  blueprint: TemplateTableBlueprint
  key: string
  displayName: string
  fieldsByKey: Map<string, NormalizedField>
  sampleRecordKeys: Set<string>
  views: TemplateViewBlueprint[]
  sampleRecords: TemplateSampleRecordBlueprint[]
}

function validateDefinition(
  fieldType: FieldType,
  definition: unknown,
  label: string
): FieldDefinition {
  if (definition !== undefined && !isPlainObject(definition)) {
    fail(`${label}.definition must be an object`)
  }
  try {
    return buildFieldDefinition(fieldType, definition as FieldDefinition | undefined)
  } catch (error) {
    if (error instanceof JimoError) {
      throw new JimoError('INVALID_SCHEMA', `${label}: ${error.message}`, error.details)
    }
    throw error
  }
}

function validateRelationTarget(
  field: NormalizedField,
  tablesByKey: Map<string, NormalizedTable>,
  tableKey: string,
  fieldKey: string
): void {
  const target = field.blueprint.relationTarget as TemplateRelationTargetBlueprint
  if (
    typeof target.targetTableKey !== 'string' ||
    !SYMBOLIC_KEY_PATTERN.test(target.targetTableKey)
  ) {
    fail(`${tableKey}.${fieldKey}.relationTarget.targetTableKey is invalid`)
  }
  if (
    typeof target.labelFieldKey !== 'string' ||
    !SYMBOLIC_KEY_PATTERN.test(target.labelFieldKey)
  ) {
    fail(`${tableKey}.${fieldKey}.relationTarget.labelFieldKey is invalid`)
  }
  const targetTable = tablesByKey.get(target.targetTableKey)
  if (!targetTable) {
    fail(`${tableKey}.${fieldKey} references a missing target table: ${target.targetTableKey}`)
  }
  const labelField = targetTable.fieldsByKey.get(target.labelFieldKey)
  if (!labelField) {
    fail(
      `${tableKey}.${fieldKey} references a missing label field: ${target.targetTableKey}.${target.labelFieldKey}`
    )
  }
  if (labelField.fieldType === 'relation' || labelField.fieldType === 'attachment') {
    fail(
      `${tableKey}.${fieldKey} label field must be a scalar field: ${target.targetTableKey}.${target.labelFieldKey}`
    )
  }
  if (target.cardinality !== 'SINGLE' && target.cardinality !== 'MULTIPLE') {
    fail(`${tableKey}.${fieldKey}.relationTarget.cardinality must be SINGLE or MULTIPLE`)
  }
  if (target.onDelete !== 'RESTRICT' && target.onDelete !== 'SET_NULL') {
    fail(`${tableKey}.${fieldKey}.relationTarget.onDelete must be RESTRICT or SET_NULL`)
  }
  if (target.onDelete === 'SET_NULL' && !field.nullable) {
    fail(`${tableKey}.${fieldKey} SET_NULL relations must be nullable`)
  }
}

function assertFieldKey(
  fieldsByKey: Map<string, NormalizedField>,
  value: unknown,
  label: string
): NormalizedField {
  if (typeof value !== 'string' || !fieldsByKey.has(value)) {
    fail(`${label} references an unknown field key: ${String(value)}`)
  }
  return fieldsByKey.get(value)!
}

function validateViewFilterNode(
  node: unknown,
  fieldsByKey: Map<string, NormalizedField>,
  label: string,
  depth = 1
): void {
  if (depth > QUERY_DSL_LIMITS.maxFilterDepth) {
    fail(`${label} filter nesting is too deep`)
  }
  if (!isPlainObject(node)) {
    fail(`${label} filter must be an object`)
  }
  if (node.kind === 'matchAll') {
    return
  }
  if (node.kind === 'and' || node.kind === 'or') {
    if (!Array.isArray(node.children)) {
      fail(`${label} filter group requires a children array`)
    }
    for (const child of node.children) {
      validateViewFilterNode(child, fieldsByKey, label, depth + 1)
    }
    return
  }
  if (node.kind !== 'predicate') {
    fail(`${label} filter has an unknown node kind: ${String(node.kind)}`)
  }
  assertFieldKey(fieldsByKey, node.fieldKey, `${label} filter`)
  if (
    typeof node.operator !== 'string' ||
    !(QUERY_OPERATORS as readonly string[]).includes(node.operator)
  ) {
    fail(`${label} filter predicate has an invalid operator`)
  }
  if (node.value !== undefined) {
    if (!isPlainObject(node.value)) {
      fail(`${label} filter predicate value must be a typed value object`)
    }
    if (
      typeof node.value.type !== 'string' ||
      !(QUERY_VALUE_TYPES as readonly string[]).includes(node.value.type)
    ) {
      fail(`${label} filter predicate has an invalid typed value type`)
    }
  }
}

function validateView(
  view: unknown,
  fieldsByKey: Map<string, NormalizedField>,
  label: string
): TemplateViewBlueprint {
  if (!isPlainObject(view)) {
    fail(`${label} must be an object`)
  }
  const displayName = assertDisplayName(view.displayName, `${label}.displayName`)
  if (view.isDefault !== undefined && typeof view.isDefault !== 'boolean') {
    fail(`${label}.isDefault must be a boolean`)
  }
  const viewType = (view.viewType ?? 'grid') as NamedViewType
  if (typeof view.viewType !== 'undefined') {
    if (typeof view.viewType !== 'string' || !(NAMED_VIEW_TYPES as readonly string[]).includes(view.viewType)) {
      fail(`${label}.viewType must be grid, kanban, calendar, or gallery`)
    }
  }
  if (view.filter !== undefined) {
    validateViewFilterNode(view.filter, fieldsByKey, label)
  }
  if (view.sorts !== undefined) {
    if (!Array.isArray(view.sorts)) {
      fail(`${label}.sorts must be an array`)
    }
    if (view.sorts.length > QUERY_DSL_LIMITS.maxSorts) {
      fail(`${label}.sorts supports at most ${QUERY_DSL_LIMITS.maxSorts} entries`)
    }
    for (const sort of view.sorts) {
      if (!isPlainObject(sort)) {
        fail(`${label}.sorts entries must be objects`)
      }
      assertFieldKey(fieldsByKey, sort.fieldKey, `${label}.sorts`)
      if (typeof sort.direction !== 'string' || !(SORT_DIRECTIONS as readonly string[]).includes(sort.direction)) {
        fail(`${label}.sorts entries require ASC or DESC direction`)
      }
    }
  }
  if (view.groups !== undefined) {
    if (!Array.isArray(view.groups)) {
      fail(`${label}.groups must be an array`)
    }
    if (view.groups.length > QUERY_DSL_LIMITS.maxGroups) {
      fail(`${label}.groups supports at most ${QUERY_DSL_LIMITS.maxGroups} entries`)
    }
    for (const group of view.groups) {
      if (!isPlainObject(group)) {
        fail(`${label}.groups entries must be objects`)
      }
      assertFieldKey(fieldsByKey, group.fieldKey, `${label}.groups`)
      if (
        typeof group.direction !== 'string' ||
        !(SORT_DIRECTIONS as readonly string[]).includes(group.direction)
      ) {
        fail(`${label}.groups entries require ASC or DESC direction`)
      }
    }
  }
  if (view.hiddenFieldIds !== undefined) {
    if (!Array.isArray(view.hiddenFieldIds)) {
      fail(`${label}.hiddenFieldIds must be an array`)
    }
    for (const fieldKey of view.hiddenFieldIds) {
      assertFieldKey(fieldsByKey, fieldKey, `${label}.hiddenFieldIds`)
    }
  }
  if (view.fieldOrder !== undefined) {
    if (!Array.isArray(view.fieldOrder)) {
      fail(`${label}.fieldOrder must be an array`)
    }
    if (view.fieldOrder.length > MAX_NAMED_VIEW_FIELD_ORDER) {
      fail(`${label}.fieldOrder supports at most ${MAX_NAMED_VIEW_FIELD_ORDER} field keys`)
    }
    const seen = new Set<string>()
    for (const fieldKey of view.fieldOrder) {
      assertFieldKey(fieldsByKey, fieldKey, `${label}.fieldOrder`)
      if (seen.has(fieldKey as string)) {
        fail(`${label}.fieldOrder contains a duplicate field key: ${fieldKey as string}`)
      }
      seen.add(fieldKey as string)
    }
  }
  if (view.columnWidths !== undefined) {
    if (!isPlainObject(view.columnWidths)) {
      fail(`${label}.columnWidths must be an object`)
    }
    for (const [fieldKey, width] of Object.entries(view.columnWidths)) {
      assertFieldKey(fieldsByKey, fieldKey, `${label}.columnWidths`)
      if (typeof width !== 'number' || !Number.isFinite(width) || width < 0) {
        fail(`${label}.columnWidths values must be non-negative finite numbers`)
      }
    }
  }
  if (view.columnSummaries !== undefined) {
    if (!isPlainObject(view.columnSummaries)) {
      fail(`${label}.columnSummaries must be an object`)
    }
    const entries = Object.entries(view.columnSummaries)
    if (entries.length > QUERY_DSL_LIMITS.maxSummaries) {
      fail(`${label}.columnSummaries supports at most ${QUERY_DSL_LIMITS.maxSummaries} entries`)
    }
    for (const [fieldKey, op] of entries) {
      const field = assertFieldKey(fieldsByKey, fieldKey, `${label}.columnSummaries`)
      if (typeof op !== 'string' || !(COLUMN_SUMMARY_OPS as readonly string[]).includes(op)) {
        fail(`${label}.columnSummaries has an invalid operator: ${String(op)}`)
      }
      if (!isColumnSummaryOpSupported(field.fieldType, op as ColumnSummaryOp)) {
        fail(
          `${label}.columnSummaries operator ${String(op)} is not supported for ${field.fieldType} field ${fieldKey}`
        )
      }
    }
  }
  if (view.frozenColumns !== undefined && view.frozenColumns !== 0 && view.frozenColumns !== 1) {
    fail(`${label}.frozenColumns must be 0 or 1`)
  }
  if (view.kanban !== undefined) {
    if (!isPlainObject(view.kanban)) {
      fail(`${label}.kanban must be an object`)
    }
    const groupField = assertFieldKey(fieldsByKey, view.kanban.groupFieldKey, `${label}.kanban.groupFieldKey`)
    if (groupField.fieldType !== 'single_select') {
      fail(`${label}.kanban.groupFieldKey must reference a single_select field`)
    }
    if (view.kanban.cardFieldKeys !== undefined) {
      if (!Array.isArray(view.kanban.cardFieldKeys)) {
        fail(`${label}.kanban.cardFieldKeys must be an array`)
      }
      if (view.kanban.cardFieldKeys.length > MAX_KANBAN_CARD_FIELDS) {
        fail(`${label}.kanban.cardFieldKeys supports at most ${MAX_KANBAN_CARD_FIELDS} fields`)
      }
      const seen = new Set<string>()
      for (const fieldKey of view.kanban.cardFieldKeys) {
        assertFieldKey(fieldsByKey, fieldKey, `${label}.kanban.cardFieldKeys`)
        if (seen.has(fieldKey as string)) {
          fail(`${label}.kanban.cardFieldKeys contains a duplicate: ${fieldKey as string}`)
        }
        seen.add(fieldKey as string)
      }
    }
    if (
      view.kanban.hideEmptyColumns !== undefined &&
      typeof view.kanban.hideEmptyColumns !== 'boolean'
    ) {
      fail(`${label}.kanban.hideEmptyColumns must be a boolean`)
    }
  }
  if (viewType === 'kanban' && view.kanban === undefined) {
    fail(`${label} is a kanban view and requires a kanban config`)
  }
  if (view.calendar !== undefined) {
    if (!isPlainObject(view.calendar)) {
      fail(`${label}.calendar must be an object`)
    }
    const dateField = assertFieldKey(
      fieldsByKey,
      view.calendar.dateFieldKey,
      `${label}.calendar.dateFieldKey`
    )
    if (dateField.fieldType !== 'date' && dateField.fieldType !== 'datetime') {
      fail(`${label}.calendar.dateFieldKey must reference a date or datetime field`)
    }
    if (view.calendar.colorFieldKey !== undefined) {
      const colorField = assertFieldKey(
        fieldsByKey,
        view.calendar.colorFieldKey,
        `${label}.calendar.colorFieldKey`
      )
      if (colorField.fieldType !== 'single_select') {
        fail(`${label}.calendar.colorFieldKey must reference a single_select field`)
      }
    }
    if (
      view.calendar.weekStartsOn !== undefined &&
      view.calendar.weekStartsOn !== 0 &&
      view.calendar.weekStartsOn !== 1
    ) {
      fail(`${label}.calendar.weekStartsOn must be 0 or 1`)
    }
  }
  if (viewType === 'calendar' && view.calendar === undefined) {
    fail(`${label} is a calendar view and requires a calendar config`)
  }
  if (view.gallery !== undefined) {
    if (!isPlainObject(view.gallery)) {
      fail(`${label}.gallery must be an object`)
    }
    if (view.gallery.coverFieldKey !== undefined) {
      const coverField = assertFieldKey(
        fieldsByKey,
        view.gallery.coverFieldKey,
        `${label}.gallery.coverFieldKey`
      )
      if (coverField.fieldType !== 'attachment') {
        fail(`${label}.gallery.coverFieldKey must reference an attachment field`)
      }
    }
    if (view.gallery.cardFieldKeys !== undefined) {
      if (!Array.isArray(view.gallery.cardFieldKeys)) {
        fail(`${label}.gallery.cardFieldKeys must be an array`)
      }
      if (view.gallery.cardFieldKeys.length > MAX_GALLERY_CARD_FIELDS) {
        fail(`${label}.gallery.cardFieldKeys supports at most ${MAX_GALLERY_CARD_FIELDS} fields`)
      }
      const seen = new Set<string>()
      for (const fieldKey of view.gallery.cardFieldKeys) {
        assertFieldKey(fieldsByKey, fieldKey, `${label}.gallery.cardFieldKeys`)
        if (seen.has(fieldKey as string)) {
          fail(`${label}.gallery.cardFieldKeys contains a duplicate: ${fieldKey as string}`)
        }
        seen.add(fieldKey as string)
      }
    }
    if (
      view.gallery.coverFit !== undefined &&
      !(GALLERY_COVER_FITS as readonly string[]).includes(view.gallery.coverFit as string)
    ) {
      fail(`${label}.gallery.coverFit must be cover or contain`)
    }
    if (
      view.gallery.cardSize !== undefined &&
      !(GALLERY_CARD_SIZES as readonly string[]).includes(view.gallery.cardSize as string)
    ) {
      fail(`${label}.gallery.cardSize must be compact, medium, or large`)
    }
  }
  return {
    ...(view as unknown as TemplateViewBlueprint),
    displayName
  }
}

/** Maps symbolic template view keys to concrete field ids and builds a NamedViewConfig. */
export function resolveTemplateNamedViewConfig(
  view: TemplateViewBlueprint,
  fieldIdByKey: ReadonlyMap<string, string>,
  tableLabel: string
): NamedViewConfig {
  const fieldIdFor = (fieldKey: string, label: string): string => {
    const fieldId = fieldIdByKey.get(fieldKey)
    if (!fieldId) {
      throw new JimoError(
        'INVALID_SCHEMA',
        `View "${view.displayName}" on ${tableLabel} references an unknown field key: ${fieldKey} (${label})`
      )
    }
    return fieldId
  }
  const mapFilter = (node: TemplateViewFilterNode): QueryFilterNode => {
    if (node.kind === 'matchAll') {
      return { kind: 'matchAll' }
    }
    if (node.kind === 'predicate') {
      return {
        kind: 'predicate',
        fieldId: fieldIdFor(node.fieldKey, 'filter predicate'),
        operator: node.operator,
        ...(node.value === undefined ? {} : { value: node.value })
      }
    }
    return {
      kind: node.kind,
      children: node.children.map((child) => mapFilter(child))
    }
  }
  const config: NamedViewConfig = {
    filter: view.filter ? mapFilter(view.filter) : { kind: 'matchAll' },
    sorts: (view.sorts ?? []).map<QuerySortSpec>((sort) => ({
      fieldId: fieldIdFor(sort.fieldKey, 'sort'),
      direction: sort.direction
    })),
    hiddenFieldIds: (view.hiddenFieldIds ?? []).map((fieldKey) =>
      fieldIdFor(fieldKey, 'hiddenFieldIds')
    ),
    columnWidths: Object.fromEntries(
      Object.entries(view.columnWidths ?? {}).map(([fieldKey, width]) => [
        fieldIdFor(fieldKey, 'columnWidths'),
        width
      ])
    )
  }
  if (view.groups !== undefined) {
    config.groups = view.groups.map<QueryGroupSpec>((group) => ({
      fieldId: fieldIdFor(group.fieldKey, 'group'),
      direction: group.direction
    }))
  }
  if (view.fieldOrder !== undefined) {
    config.fieldOrder = view.fieldOrder.map((fieldKey) => fieldIdFor(fieldKey, 'fieldOrder'))
  }
  if (view.columnSummaries !== undefined) {
    config.columnSummaries = Object.fromEntries(
      Object.entries(view.columnSummaries).map(([fieldKey, op]) => [
        fieldIdFor(fieldKey, 'columnSummaries'),
        op
      ])
    )
  }
  if (view.frozenColumns !== undefined) {
    config.frozenColumns = view.frozenColumns
  }
  if (view.viewType !== undefined) {
    config.viewType = view.viewType
  }
  if (view.kanban !== undefined) {
    config.kanban = {
      groupFieldId: fieldIdFor(view.kanban.groupFieldKey, 'kanban.groupFieldKey'),
      ...(view.kanban.cardFieldKeys === undefined
        ? {}
        : {
            cardFieldIds: view.kanban.cardFieldKeys.map((fieldKey) =>
              fieldIdFor(fieldKey, 'kanban.cardFieldKeys')
            )
          }),
      ...(view.kanban.hideEmptyColumns === undefined
        ? {}
        : { hideEmptyColumns: view.kanban.hideEmptyColumns })
    }
  }
  if (view.calendar !== undefined) {
    config.calendar = {
      dateFieldId: fieldIdFor(view.calendar.dateFieldKey, 'calendar.dateFieldKey'),
      ...(view.calendar.colorFieldKey === undefined
        ? {}
        : {
            colorFieldId: fieldIdFor(view.calendar.colorFieldKey, 'calendar.colorFieldKey')
          }),
      ...(view.calendar.weekStartsOn === undefined
        ? {}
        : { weekStartsOn: view.calendar.weekStartsOn })
    }
  }
  if (view.gallery !== undefined) {
    config.gallery = {
      ...(view.gallery.coverFieldKey === undefined
        ? {}
        : { coverFieldId: fieldIdFor(view.gallery.coverFieldKey, 'gallery.coverFieldKey') }),
      ...(view.gallery.coverFit === undefined ? {} : { coverFit: view.gallery.coverFit }),
      ...(view.gallery.cardSize === undefined ? {} : { cardSize: view.gallery.cardSize }),
      ...(view.gallery.cardFieldKeys === undefined
        ? {}
        : {
            cardFieldIds: view.gallery.cardFieldKeys.map((fieldKey) =>
              fieldIdFor(fieldKey, 'gallery.cardFieldKeys')
            )
          })
    }
  }
  return config
}

function validateSampleValue(
  field: NormalizedField,
  value: unknown,
  tablesByKey: Map<string, NormalizedTable>,
  tableKey: string
): void {
  const label = `${tableKey}.${field.blueprint.key}`
  if (value === undefined || value === null) {
    if (!field.nullable) {
      fail(`${label} is required and must be present in every sample record`)
    }
    return
  }
  switch (field.fieldType) {
    case 'short_text':
      if (typeof value !== 'string' || value.length > 2_000) {
        fail(`${label} expects a short text string`)
      }
      return
    case 'long_text':
      if (typeof value !== 'string' || value.length > 100_000) {
        fail(`${label} expects a long text string`)
      }
      return
    case 'url': {
      if (typeof value !== 'string' || value.length > 2_048) {
        fail(`${label} expects an HTTP(S) URL string`)
      }
      let parsed: URL
      try {
        parsed = new URL(value)
      } catch {
        fail(`${label} expects a valid URL`)
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        fail(`${label} URL protocol must be http or https`)
      }
      return
    }
    case 'email':
      if (typeof value !== 'string' || !EMAIL_PATTERN.test(value) || value.length > 320) {
        fail(`${label} expects a valid email address`)
      }
      return
    case 'date':
      assertValidRelativeOrLiteralDate(value, 'date', label)
      return
    case 'datetime':
      assertValidRelativeOrLiteralDate(value, 'datetime', label)
      return
    case 'integer':
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        fail(`${label} expects a safe integer`)
      }
      return
    case 'decimal':
      if (
        (typeof value !== 'number' && typeof value !== 'string') ||
        !Number.isFinite(Number(value))
      ) {
        fail(`${label} expects a finite decimal number`)
      }
      return
    case 'boolean':
      if (typeof value !== 'boolean') {
        fail(`${label} expects a boolean`)
      }
      return
    case 'single_select':
      if (typeof value !== 'string' || !field.optionKeys?.has(value)) {
        fail(`${label} expects one of the configured single_select option keys`)
      }
      return
    case 'multi_select':
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
        fail(`${label} expects an array of multi_select option keys`)
      }
      for (const item of value as string[]) {
        if (!field.optionKeys?.has(item)) {
          fail(`${label} references an unknown option key: ${item}`)
        }
      }
      return
    case 'json':
      try {
        JSON.stringify(value)
      } catch {
        fail(`${label} must be JSON serializable`)
      }
      return
    case 'attachment':
      if (!Array.isArray(value)) {
        fail(`${label} expects an array of attachment metadata`)
      }
      return
    case 'relation': {
      const target = field.blueprint.relationTarget as TemplateRelationTargetBlueprint
      const targetTable = tablesByKey.get(target.targetTableKey)
      if (!targetTable) {
        fail(`${label} references a missing relation target table`)
      }
      const assertTargetKey = (recordKey: unknown): void => {
        if (typeof recordKey !== 'string' || !targetTable.sampleRecordKeys.has(recordKey)) {
          fail(
            `${label} references an unknown sample record key in ${target.targetTableKey}: ${String(recordKey)}`
          )
        }
      }
      if (target.cardinality === 'SINGLE') {
        assertTargetKey(value)
      } else {
        if (!Array.isArray(value)) {
          fail(`${label} expects an array of sample record keys`)
        }
        for (const recordKey of value) {
          assertTargetKey(recordKey)
        }
      }
      return
    }
  }
}

interface SyntheticTemplateTable {
  tableId: string
  fields: CatalogField[]
  fieldIdByKey: Map<string, string>
}

/** Builds safe synthetic CatalogField rows so the real Query DSL compiler can validate views. */
function buildSyntheticTemplateTables(
  tablesByKey: Map<string, NormalizedTable>,
  tableKeyOrder: readonly string[]
): Map<string, SyntheticTemplateTable> {
  const tableIds = new Map<string, string>()
  const fieldIds = new Map<string, Map<string, string>>()
  tableKeyOrder.forEach((tableKey, tableIndex) => {
    tableIds.set(tableKey, `tbl_tpl_${tableIndex}`)
    const table = tablesByKey.get(tableKey)!
    const fieldIdMap = new Map<string, string>()
    let fieldIndex = 0
    for (const fieldKey of table.fieldsByKey.keys()) {
      fieldIdMap.set(fieldKey, `fld_tpl_${tableIndex}_${fieldIndex}`)
      fieldIndex += 1
    }
    fieldIds.set(tableKey, fieldIdMap)
  })

  const baseId = 'base_tpl_template'
  const timestamp = '2026-01-01T00:00:00.000Z'
  const syntheticByTableKey = new Map<string, SyntheticTemplateTable>()
  for (const tableKey of tableKeyOrder) {
    const table = tablesByKey.get(tableKey)!
    const tableId = tableIds.get(tableKey)!
    const fieldIdByKey = fieldIds.get(tableKey)!
    const fields: CatalogField[] = []
    let ordinal = 0
    for (const [fieldKey, field] of table.fieldsByKey.entries()) {
      let definition: FieldDefinition
      if (field.fieldType === 'relation') {
        const target = field.blueprint.relationTarget as TemplateRelationTargetBlueprint
        definition = {
          type: 'relation',
          config: {
            cardinality: target.cardinality,
            targetTableId: tableIds.get(target.targetTableKey)!,
            labelFieldId: fieldIds.get(target.targetTableKey)!.get(target.labelFieldKey)!,
            onDelete: target.onDelete
          },
          nullable: field.nullable,
          defaultValue: null
        }
      } else {
        if (!field.definition) {
          fail(`Starter template field ${tableKey}.${fieldKey} is missing a definition`)
        }
        definition = field.definition
      }
      fields.push({
        fieldId: fieldIdByKey.get(fieldKey)!,
        tableId,
        baseId,
        displayName: field.displayName,
        fieldType: field.fieldType,
        ordinal,
        unique: field.unique,
        definition,
        createdAt: timestamp,
        updatedAt: timestamp
      })
      ordinal += 1
    }
    syntheticByTableKey.set(tableKey, { tableId, fields, fieldIdByKey })
  }
  return syntheticByTableKey
}

/**
 * Runs the real NamedViewStore structural rules and Query DSL compiler against each template
 * view so a manifest can never pass offline validation and then fail at query time.
 */
function validateTemplateViewsWithQueryCompiler(
  manifestId: string,
  tablesByKey: Map<string, NormalizedTable>,
  tableKeyOrder: readonly string[],
  syntheticByTableKey: Map<string, SyntheticTemplateTable>
): void {
  for (const tableKey of tableKeyOrder) {
    const table = tablesByKey.get(tableKey)!
    if (table.views.length === 0) {
      continue
    }
    const synthetic = syntheticByTableKey.get(tableKey)!
    for (const [viewIndex, view] of table.views.entries()) {
      const config = resolveTemplateNamedViewConfig(
        view,
        synthetic.fieldIdByKey,
        table.displayName
      )
      try {
        validateNamedViewConfig(config)
        compileRecordQuery(
          synthetic.tableId,
          {
            filter: config.filter,
            sorts: config.sorts,
            ...(config.groups === undefined ? {} : { groups: config.groups }),
            ...(config.columnSummaries === undefined
              ? {}
              : {
                  summaries: Object.entries(config.columnSummaries).map(([fieldId, op]) => ({
                    fieldId,
                    op
                  }))
                })
          },
          synthetic.fields
        )
      } catch (error) {
        if (error instanceof JimoError) {
          throw new JimoError(
            'INVALID_SCHEMA',
            `Starter template ${manifestId}.table ${tableKey}.views[${viewIndex}] fails view validation: ${error.message}`,
            error.details
          )
        }
        throw error
      }
    }
  }
}

/** Non-nullable sample relations must form a DAG so topological insertion cannot deadlock. */
function assertNoNonNullableSampleRelationCycles(
  manifestId: string,
  tablesByKey: Map<string, NormalizedTable>,
  tableKeyOrder: readonly string[]
): void {
  const nodeIds: string[] = []
  const keyedNodeIds = new Map<string, string>()
  for (const tableKey of tableKeyOrder) {
    const table = tablesByKey.get(tableKey)!
    for (const [recordIndex, record] of table.sampleRecords.entries()) {
      const nodeId = `${tableKey}\u0000${recordIndex}`
      nodeIds.push(nodeId)
      if (record.key !== undefined) {
        keyedNodeIds.set(`${tableKey}\u0000${record.key}`, nodeId)
      }
    }
  }

  const dependencies = new Map<string, Set<string>>()
  for (const nodeId of nodeIds) {
    dependencies.set(nodeId, new Set())
  }
  for (const tableKey of tableKeyOrder) {
    const table = tablesByKey.get(tableKey)!
    for (const [recordIndex, record] of table.sampleRecords.entries()) {
      const sourceId = `${tableKey}\u0000${recordIndex}`
      for (const [fieldKey, field] of table.fieldsByKey.entries()) {
        if (field.fieldType !== 'relation' || field.nullable) {
          continue
        }
        const rawValue = record.fields[fieldKey]
        if (rawValue === undefined || rawValue === null) {
          continue
        }
        const target = field.blueprint.relationTarget as TemplateRelationTargetBlueprint
        const targetTable = tablesByKey.get(target.targetTableKey)!
        const keys =
          target.cardinality === 'SINGLE'
            ? [rawValue]
            : (rawValue as unknown[])
        for (const recordKey of keys) {
          if (typeof recordKey !== 'string') {
            continue
          }
          const targetNodeId = keyedNodeIds.get(`${targetTable.key}\u0000${recordKey}`)
          if (!targetNodeId) {
            throw new JimoError(
              'INVALID_PAYLOAD',
              `Starter template ${manifestId} references an unknown sample record key: ${targetTable.key}.${recordKey}`
            )
          }
          dependencies.get(sourceId)!.add(targetNodeId)
        }
      }
    }
  }

  const visitState = new Map<string, 0 | 1 | 2>()
  const visit = (nodeId: string, stack: string[]): void => {
    const state = visitState.get(nodeId) ?? 0
    if (state === 1) {
      throw new JimoError(
        'INVALID_PAYLOAD',
        `Starter template ${manifestId} has a non-nullable sample relation cycle`,
        { cycle: [...stack, nodeId] }
      )
    }
    if (state === 2) {
      return
    }
    visitState.set(nodeId, 1)
    for (const targetNodeId of dependencies.get(nodeId) ?? []) {
      visit(targetNodeId, [...stack, nodeId])
    }
    visitState.set(nodeId, 2)
  }
  for (const nodeId of nodeIds) {
    visit(nodeId, [])
  }
}

/**
 * Validates the complete declarative manifest offline: ids, prototype pollution, limits,
 * relation targets, symbolic view references and sample record values.
 */
export function validateStarterTemplateManifest(manifest: unknown): StarterTemplateManifest {
  if (!isPlainObject(manifest)) {
    fail('Starter template manifest must be a plain object')
  }
  assertPlainData(manifest, 'Starter template manifest')
  if (manifest.manifestVersion !== STARTER_TEMPLATE_MANIFEST_VERSION) {
    fail(
      `Starter template manifestVersion must be ${STARTER_TEMPLATE_MANIFEST_VERSION}`
    )
  }
  if (typeof manifest.id !== 'string' || !TEMPLATE_ID_PATTERN.test(manifest.id)) {
    fail(`Starter template id is invalid: ${String(manifest.id)}`)
  }
  const name = assertDisplayName(manifest.name, `Starter template ${manifest.id}.name`)
  if (
    typeof manifest.category !== 'string' ||
    !(STARTER_TEMPLATE_CATEGORIES as readonly string[]).includes(manifest.category)
  ) {
    fail(`Starter template ${manifest.id}.category is invalid: ${String(manifest.category)}`)
  }
  const category = manifest.category as StarterTemplateCategory
  const version = assertNonEmptyString(
    manifest.version,
    `Starter template ${manifest.id}.version`,
    32
  )
  const description = assertNonEmptyString(
    manifest.description,
    `Starter template ${manifest.id}.description`,
    2_000
  )
  if (!Array.isArray(manifest.relationChain)) {
    fail(`Starter template ${manifest.id}.relationChain must be an array`)
  }
  const relationChain = manifest.relationChain.map((entry, index) =>
    assertNonEmptyString(
      entry,
      `Starter template ${manifest.id}.relationChain[${index}]`,
      STARTER_TEMPLATE_LIMITS.maxDisplayNameLength
    )
  )
  if (!Array.isArray(manifest.tables)) {
    fail(`Starter template ${manifest.id}.tables must be an array`)
  }
  if (manifest.tables.length === 0) {
    fail(`Starter template ${manifest.id} must declare at least one table`)
  }
  if (manifest.tables.length > STARTER_TEMPLATE_LIMITS.maxTablesPerTemplate) {
    fail(
      `Starter template ${manifest.id} exceeds ${STARTER_TEMPLATE_LIMITS.maxTablesPerTemplate} tables`
    )
  }

  const tablesByKey = new Map<string, NormalizedTable>()
  const tableKeyOrder: string[] = []

  for (const [tableIndex, rawTable] of manifest.tables.entries()) {
    if (!isPlainObject(rawTable)) {
      fail(`Starter template ${manifest.id}.tables[${tableIndex}] must be an object`)
    }
    const tableKey = assertSymbolicKey(
      rawTable.key,
      `Starter template ${manifest.id}.tables[${tableIndex}].key`
    )
    if (tablesByKey.has(tableKey)) {
      fail(`Starter template ${manifest.id} has a duplicate table key: ${tableKey}`)
    }
    const tableDisplayName = assertDisplayName(
      rawTable.displayName,
      `Starter template ${manifest.id}.table ${tableKey}.displayName`
    )
    if (!Array.isArray(rawTable.fields) || rawTable.fields.length === 0) {
      fail(`Starter template ${manifest.id}.table ${tableKey} must declare at least one field`)
    }
    if (rawTable.fields.length > STARTER_TEMPLATE_LIMITS.maxFieldsPerTable) {
      fail(
        `Starter template ${manifest.id}.table ${tableKey} exceeds ${STARTER_TEMPLATE_LIMITS.maxFieldsPerTable} fields`
      )
    }
    const fieldsByKey = new Map<string, NormalizedField>()
    for (const [fieldIndex, rawField] of rawTable.fields.entries()) {
      if (!isPlainObject(rawField)) {
        fail(
          `Starter template ${manifest.id}.table ${tableKey}.fields[${fieldIndex}] must be an object`
        )
      }
      const fieldKey = assertSymbolicKey(
        rawField.key,
        `Starter template ${manifest.id}.table ${tableKey}.fields[${fieldIndex}].key`
      )
      if (fieldsByKey.has(fieldKey)) {
        fail(`Table ${tableKey} has a duplicate field key: ${fieldKey}`)
      }
      const fieldLabel = `${manifest.id}.${tableKey}.${fieldKey}`
      const fieldDisplayName = assertDisplayName(
        rawField.displayName,
        `Field ${fieldLabel}.displayName`
      )
      if (
        typeof rawField.fieldType !== 'string' ||
        !(FIELD_TYPES as readonly string[]).includes(rawField.fieldType)
      ) {
        fail(`Field ${fieldLabel} has an unsupported field type: ${String(rawField.fieldType)}`)
      }
      const fieldType = rawField.fieldType as FieldType
      if (rawField.unique !== undefined && typeof rawField.unique !== 'boolean') {
        fail(`Field ${fieldLabel}.unique must be a boolean`)
      }
      const unique = rawField.unique === true
      let nullable = true
      let optionKeys: Set<string> | null = null
      let normalizedDefinition: FieldDefinition | null = null
      if (fieldType === 'relation') {
        if (!isPlainObject(rawField.relationTarget)) {
          fail(`Relation field ${fieldLabel} requires a relationTarget object`)
        }
        if (rawField.definition !== undefined) {
          if (
            !isPlainObject(rawField.definition) ||
            rawField.definition.type !== 'relation'
          ) {
            fail(`Relation field ${fieldLabel}.definition must have type relation`)
          }
          if (
            rawField.definition.nullable !== undefined &&
            typeof rawField.definition.nullable !== 'boolean'
          ) {
            fail(`Field ${fieldLabel}.definition.nullable must be a boolean`)
          }
          nullable = rawField.definition.nullable !== false
        }
      } else {
        if (rawField.relationTarget !== undefined) {
          fail(`Field ${fieldLabel}.relationTarget is only valid on relation fields`)
        }
        normalizedDefinition = validateDefinition(
          fieldType,
          rawField.definition,
          `Field ${fieldLabel}`
        )
        nullable = normalizedDefinition.nullable
        if (
          (fieldType === 'single_select' || fieldType === 'multi_select') &&
          normalizedDefinition.type === fieldType
        ) {
          optionKeys = new Set(
            normalizedDefinition.config.options.map((option) => option.key)
          )
        }
      }
      fieldsByKey.set(fieldKey, {
        blueprint: rawField as unknown as TemplateFieldBlueprint,
        displayName: fieldDisplayName,
        fieldType,
        unique,
        nullable,
        optionKeys,
        definition: normalizedDefinition
      })
    }
    const rawViews = rawTable.views ?? []
    if (!Array.isArray(rawViews)) {
      fail(`Starter template ${manifest.id}.table ${tableKey}.views must be an array`)
    }
    if (rawViews.length > STARTER_TEMPLATE_LIMITS.maxViewsPerTable) {
      fail(
        `Starter template ${manifest.id}.table ${tableKey} exceeds ${STARTER_TEMPLATE_LIMITS.maxViewsPerTable} views`
      )
    }
    const rawSamples = rawTable.sampleRecords ?? []
    if (!Array.isArray(rawSamples)) {
      fail(`Starter template ${manifest.id}.table ${tableKey}.sampleRecords must be an array`)
    }
    if (rawSamples.length > STARTER_TEMPLATE_LIMITS.maxSampleRecordsPerTable) {
      fail(
        `Starter template ${manifest.id}.table ${tableKey} exceeds ${STARTER_TEMPLATE_LIMITS.maxSampleRecordsPerTable} sample records`
      )
    }
    const sampleRecordKeys = new Set<string>()
    const sampleRecords: TemplateSampleRecordBlueprint[] = []
    for (const [recordIndex, rawRecord] of rawSamples.entries()) {
      if (!isPlainObject(rawRecord)) {
        fail(
          `Starter template ${manifest.id}.table ${tableKey}.sampleRecords[${recordIndex}] must be an object`
        )
      }
      if (rawRecord.key !== undefined) {
        if (
          typeof rawRecord.key !== 'string' ||
          !SAMPLE_RECORD_KEY_PATTERN.test(rawRecord.key)
        ) {
          fail(
            `Table ${tableKey}.sampleRecords[${recordIndex}].key is invalid: ${String(rawRecord.key)}`
          )
        }
        if (sampleRecordKeys.has(rawRecord.key)) {
          fail(`Table ${tableKey} has a duplicate sample record key: ${rawRecord.key}`)
        }
        sampleRecordKeys.add(rawRecord.key)
      }
      if (!isPlainObject(rawRecord.fields)) {
        fail(`Table ${tableKey}.sampleRecords[${recordIndex}].fields must be an object`)
      }
      sampleRecords.push(rawRecord as unknown as TemplateSampleRecordBlueprint)
    }
    tablesByKey.set(tableKey, {
      blueprint: rawTable as unknown as TemplateTableBlueprint,
      key: tableKey,
      displayName: tableDisplayName,
      fieldsByKey,
      sampleRecordKeys,
      views: [],
      sampleRecords
    })
    tableKeyOrder.push(tableKey)
  }

  // Normalize views now that every table and field map exists.
  for (const tableKey of tableKeyOrder) {
    const table = tablesByKey.get(tableKey)!
    const rawViews = table.blueprint.views ?? []
    let defaultCount = 0
    table.views = rawViews.map((rawView, viewIndex) => {
      const view = validateView(
        rawView,
        table.fieldsByKey,
        `Starter template ${manifest.id}.table ${tableKey}.views[${viewIndex}]`
      )
      if (view.isDefault === true) {
        defaultCount += 1
        if (defaultCount > 1) {
          fail(`Table ${tableKey} declares more than one default view`)
        }
      }
      return view
    })
  }

  // Resolve every cross-table relation target against the complete template.
  for (const table of tablesByKey.values()) {
    for (const [fieldKey, field] of table.fieldsByKey.entries()) {
      if (field.fieldType === 'relation') {
        validateRelationTarget(field, tablesByKey, table.key, fieldKey)
      }
    }
  }

  // Validate sample records after relation targets and sample record key sets are known.
  for (const table of tablesByKey.values()) {
    const uniqueSeen = new Map<string, Set<string>>()
    for (const [recordIndex, record] of table.sampleRecords.entries()) {
      for (const fieldKey of Object.keys(record.fields)) {
        if (!table.fieldsByKey.has(fieldKey)) {
          fail(
            `Table ${table.key}.sampleRecords[${recordIndex}] references an unknown field key: ${fieldKey}`
          )
        }
      }
      for (const [fieldKey, field] of table.fieldsByKey.entries()) {
        const hasValue = Object.prototype.hasOwnProperty.call(record.fields, fieldKey)
        const value = hasValue ? record.fields[fieldKey] : undefined
        validateSampleValue(field, value, tablesByKey, table.key)
        if (field.unique && value !== undefined && value !== null) {
          const encoded = JSON.stringify(value)
          const seen = uniqueSeen.get(fieldKey) ?? new Set<string>()
          if (seen.has(encoded)) {
            fail(
              `Table ${table.key} sample records violate the unique constraint on ${fieldKey}`
            )
          }
          seen.add(encoded)
          uniqueSeen.set(fieldKey, seen)
        }
      }
    }
  }

  assertNoNonNullableSampleRelationCycles(manifest.id, tablesByKey, tableKeyOrder)
  const syntheticByTableKey = buildSyntheticTemplateTables(tablesByKey, tableKeyOrder)
  validateTemplateViewsWithQueryCompiler(
    manifest.id,
    tablesByKey,
    tableKeyOrder,
    syntheticByTableKey
  )

  return {
    manifestVersion: STARTER_TEMPLATE_MANIFEST_VERSION,
    id: manifest.id,
    name,
    category,
    version,
    description,
    relationChain,
    tables: manifest.tables as unknown as TemplateTableBlueprint[]
  }
}

/** Builds the renderer-facing summary from a validated manifest. */
export function summarizeStarterTemplate(manifest: unknown): StarterTemplateSummary {
  const validated = validateStarterTemplateManifest(manifest)
  const viewTypes: NamedViewType[] = []
  const tables = validated.tables.map((table) => {
    const views = (table.views ?? []).map((view) => {
      const viewType = view.viewType ?? 'grid'
      if (!viewTypes.includes(viewType)) {
        viewTypes.push(viewType)
      }
      return {
        displayName: view.displayName,
        viewType,
        isDefault: view.isDefault === true
      }
    })
    return {
      key: table.key,
      displayName: table.displayName,
      fieldCount: table.fields.length,
      fieldSummaries: table.fields.map((field) => ({
        displayName: field.displayName,
        fieldType: field.fieldType,
        ...(field.unique === true ? { unique: true } : {})
      })),
      views,
      sampleRecordCount: table.sampleRecords?.length ?? 0
    }
  })
  return {
    id: validated.id,
    name: validated.name,
    category: validated.category,
    version: validated.version,
    description: validated.description,
    relationChain: [...validated.relationChain],
    tableCount: tables.length,
    totalFieldCount: tables.reduce((total, table) => total + table.fieldCount, 0),
    totalSampleRecordCount: tables.reduce((total, table) => total + table.sampleRecordCount, 0),
    viewTypes,
    tables
  }
}

/** Validates the complete built-in catalog, including id uniqueness and the template cap. */
export function validateStarterTemplateCatalog(
  manifests: readonly unknown[]
): StarterTemplateManifest[] {
  if (!Array.isArray(manifests)) {
    fail('Starter template catalog must be an array')
  }
  if (manifests.length > STARTER_TEMPLATE_LIMITS.maxTemplates) {
    fail(`Starter template catalog exceeds ${STARTER_TEMPLATE_LIMITS.maxTemplates} templates`)
  }
  const seenIds = new Set<string>()
  return manifests.map((candidate) => {
    const manifest = validateStarterTemplateManifest(candidate)
    if (seenIds.has(manifest.id)) {
      fail(`Starter template catalog has a duplicate template id: ${manifest.id}`)
    }
    seenIds.add(manifest.id)
    return manifest
  })
}

export function summarizeStarterTemplateCatalog(
  manifests: readonly unknown[]
): StarterTemplateSummary[] {
  return validateStarterTemplateCatalog(manifests).map((manifest) =>
    summarizeStarterTemplate(manifest)
  )
}

export type { QueryOperator, SortDirection, TemplateViewFilterNode }
