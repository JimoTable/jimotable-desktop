import {
  COLUMN_SUMMARY_OPS,
  GALLERY_CARD_SIZES,
  GALLERY_COVER_FITS,
  MAX_GALLERY_CARD_FIELDS,
  MAX_KANBAN_CARD_FIELDS,
  MAX_NAMED_VIEW_FIELD_ORDER,
  NAMED_VIEW_TYPES,
  type GalleryViewConfig,
  type NamedView,
  type NamedViewConfig,
  type WorkspaceDensity
} from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import { generateEntityId } from '@shared/identifiers/sql-identifier-guard'
import {
  QUERY_DSL_LIMITS,
  QUERY_OPERATORS,
  type QueryFilterNode
} from '@shared/query-dsl/query-dsl-types'
import type { SaveViewInput } from '@shared/rpc/backend-rpc-contract'
import type { SyncDatabase } from '../sqlite/sync-database'
import type { CatalogStore } from './catalog-store'

const MAX_VIEW_CONFIG_LENGTH = 200_000
const MAX_DISPLAY_NAME_LENGTH = 120
export const MAX_VIEW_FIELD_ORDER = MAX_NAMED_VIEW_FIELD_ORDER
const DENSITIES: ReadonlySet<WorkspaceDensity> = new Set(['compact', 'standard', 'comfortable'])
const VIEW_TYPES: ReadonlySet<string> = new Set(NAMED_VIEW_TYPES)
const FORBIDDEN_CONFIG_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype'
])

function assertNoForbiddenKeys(value: Record<string, unknown>, label: string): void {
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_CONFIG_KEYS.has(key)) {
      throw new JimoError('INVALID_PAYLOAD', `${label} contains a forbidden key: ${key}`)
    }
  }
}

interface ViewRow {
  view_id: string
  base_id: string
  table_id: string
  display_name: string
  display_order: number | bigint
  is_default: number | bigint
  config_json: string
  created_at: string
  updated_at: string
}

function nowIso(): string {
  return new Date().toISOString()
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertDisplayName(displayName: unknown): string {
  if (typeof displayName !== 'string') {
    throw new JimoError('INVALID_PAYLOAD', 'View display name must be a string')
  }
  const trimmed = displayName.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_DISPLAY_NAME_LENGTH) {
    throw new JimoError(
      'INVALID_PAYLOAD',
      `View display name must be between 1 and ${MAX_DISPLAY_NAME_LENGTH} characters`
    )
  }
  return trimmed
}

function assertSortSpecArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new JimoError('INVALID_PAYLOAD', `${label} must be an array`)
  }
  for (const spec of value) {
    if (!isPlainObject(spec) || typeof spec.fieldId !== 'string') {
      throw new JimoError('INVALID_PAYLOAD', `${label} entries require a fieldId`)
    }
    if (spec.direction !== 'ASC' && spec.direction !== 'DESC') {
      throw new JimoError('INVALID_PAYLOAD', `${label} entries require ASC or DESC direction`)
    }
  }
  return value
}

/**

 * Rewrites every field-id reference in a saved view config. Used when duplicating a table so
 * filters, sorts, groups, hidden columns, widths, summaries and explicit column order all point
 * at the copied fields. Legacy density is intentionally dropped.
 */
export function remapNamedViewConfigFieldIds(
  config: NamedViewConfig,
  fieldIdMap: ReadonlyMap<string, string>
): NamedViewConfig {
  const remapId = (fieldId: string): string => fieldIdMap.get(fieldId) ?? fieldId
  const remapFilter = (node: QueryFilterNode): QueryFilterNode => {
    if (node.kind === 'matchAll') {
      return { ...node, kind: 'matchAll' }
    }
    if (node.kind === 'predicate') {
      return { ...node, fieldId: remapId(node.fieldId) }
    }
    return {
      ...node,
      children: node.children.map((child) => remapFilter(child))
    }
  }
  const remapStringMap = <T>(source: Record<string, T> | undefined): Record<string, T> | undefined => {
    if (source === undefined) {
      return undefined
    }
    const target: Record<string, T> = {}
    for (const key of Object.keys(source)) {
      if (FORBIDDEN_CONFIG_KEYS.has(key)) {
        continue
      }
      const mapped = remapId(key)
      if (!FORBIDDEN_CONFIG_KEYS.has(mapped)) {
        target[mapped] = source[key] as T
      }
    }
    return target
  }
  const remapped: NamedViewConfig = {
    filter: remapFilter(config.filter),
    sorts: config.sorts.map((spec) => ({ ...spec, fieldId: remapId(spec.fieldId) })),
    hiddenFieldIds: config.hiddenFieldIds.map((fieldId) => remapId(fieldId)),
    columnWidths: remapStringMap(config.columnWidths) ?? {}
  }
  if (config.groups !== undefined) {
    remapped.groups = config.groups.map((spec) => ({ ...spec, fieldId: remapId(spec.fieldId) }))
  }
  if (config.fieldOrder !== undefined) {
    remapped.fieldOrder = config.fieldOrder.map((fieldId) => remapId(fieldId))
  }
  if (config.columnSummaries !== undefined) {
    const summaries = remapStringMap(config.columnSummaries)
    if (summaries !== undefined) {
      remapped.columnSummaries = summaries
    }
  }
  if (config.frozenColumns !== undefined) {
    remapped.frozenColumns = config.frozenColumns
  }
  if (config.viewType !== undefined) {
    remapped.viewType = config.viewType
  }
  if (config.kanban !== undefined) {
    remapped.kanban = {
      groupFieldId: remapId(config.kanban.groupFieldId),
      ...(config.kanban.cardFieldIds !== undefined
        ? { cardFieldIds: config.kanban.cardFieldIds.map((fieldId) => remapId(fieldId)) }
        : {}),
      ...(config.kanban.hideEmptyColumns !== undefined
        ? { hideEmptyColumns: config.kanban.hideEmptyColumns }
        : {})
    }
  }
  if (config.calendar !== undefined) {
    remapped.calendar = {
      dateFieldId: remapId(config.calendar.dateFieldId),
      ...(config.calendar.colorFieldId !== undefined
        ? { colorFieldId: remapId(config.calendar.colorFieldId) }
        : {}),
      ...(config.calendar.weekStartsOn !== undefined
        ? { weekStartsOn: config.calendar.weekStartsOn }
        : {})
    }
  }
  if (config.gallery !== undefined) {
    const gallery: GalleryViewConfig = {}
    if (config.gallery.coverFieldId !== undefined) {
      gallery.coverFieldId = remapId(config.gallery.coverFieldId)
    }
    if (config.gallery.coverFit !== undefined) {
      gallery.coverFit = config.gallery.coverFit
    }
    if (config.gallery.cardSize !== undefined) {
      gallery.cardSize = config.gallery.cardSize
    }
    if (config.gallery.cardFieldIds !== undefined) {
      gallery.cardFieldIds = config.gallery.cardFieldIds.map((fieldId) => remapId(fieldId))
    }
    remapped.gallery = gallery
  }
  return remapped
}

function validateFilterNode(value: unknown, depth: number): void {
  if (depth > 8) {
    throw new JimoError('INVALID_PAYLOAD', 'View filter nesting is too deep')
  }
  if (!isPlainObject(value)) {
    throw new JimoError('INVALID_PAYLOAD', 'View filter must be an object')
  }
  if (value.kind === 'matchAll') {
    return
  }
  if (value.kind === 'and' || value.kind === 'or') {
    if (!Array.isArray(value.children)) {
      throw new JimoError('INVALID_PAYLOAD', 'View filter group requires a children array')
    }
    for (const child of value.children) {
      validateFilterNode(child, depth + 1)
    }
    return
  }
  if (value.kind === 'predicate') {
    if (typeof value.fieldId !== 'string') {
      throw new JimoError('INVALID_PAYLOAD', 'View filter predicate requires a fieldId')
    }
    if (
      typeof value.operator !== 'string' ||
      !(QUERY_OPERATORS as readonly string[]).includes(value.operator)
    ) {
      throw new JimoError('INVALID_PAYLOAD', 'View filter predicate has an invalid operator')
    }
    return
  }
  throw new JimoError('INVALID_PAYLOAD', `Unknown view filter node kind: ${String(value.kind)}`)
}

function assertFieldOrder(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new JimoError('INVALID_PAYLOAD', 'View fieldOrder must be an array of field ids')
  }
  if (value.length > MAX_VIEW_FIELD_ORDER) {
    throw new JimoError(
      'INVALID_PAYLOAD',
      `View fieldOrder supports at most ${MAX_VIEW_FIELD_ORDER} field ids`
    )
  }
  const seen = new Set<string>()
  for (const fieldId of value) {
    if (typeof fieldId !== 'string' || fieldId.trim().length === 0) {
      throw new JimoError('INVALID_PAYLOAD', 'View fieldOrder entries must be field ids')
    }
    if (FORBIDDEN_CONFIG_KEYS.has(fieldId)) {
      throw new JimoError(
        'INVALID_PAYLOAD',
        `View fieldOrder contains a forbidden key: ${fieldId}`
      )
    }
    if (seen.has(fieldId)) {
      throw new JimoError('INVALID_PAYLOAD', `View fieldOrder contains a duplicate: ${fieldId}`)
    }
    seen.add(fieldId)
  }
  return value as string[]
}

function assertFieldIdReference(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new JimoError('INVALID_PAYLOAD', `${label} must be a non-empty field id`)
  }
  if (FORBIDDEN_CONFIG_KEYS.has(value)) {
    throw new JimoError('INVALID_PAYLOAD', `${label} contains a forbidden key: ${value}`)
  }
  return value
}

function validateKanbanConfig(value: unknown): void {
  if (!isPlainObject(value)) {
    throw new JimoError('INVALID_PAYLOAD', 'View kanban config must be an object')
  }
  assertNoForbiddenKeys(value, 'View kanban')
  assertFieldIdReference(value.groupFieldId, 'View kanban groupFieldId')
  if (value.cardFieldIds !== undefined) {
    if (!Array.isArray(value.cardFieldIds)) {
      throw new JimoError('INVALID_PAYLOAD', 'View kanban cardFieldIds must be an array')
    }
    if (value.cardFieldIds.length > MAX_KANBAN_CARD_FIELDS) {
      throw new JimoError(
        'INVALID_PAYLOAD',
        `View kanban supports at most ${MAX_KANBAN_CARD_FIELDS} card fields`
      )
    }
    const seen = new Set<string>()
    for (const fieldId of value.cardFieldIds) {
      const validId = assertFieldIdReference(fieldId, 'View kanban cardFieldIds')
      if (seen.has(validId)) {
        throw new JimoError(
          'INVALID_PAYLOAD',
          `View kanban cardFieldIds contains a duplicate: ${validId}`
        )
      }
      seen.add(validId)
    }
  }
  if (value.hideEmptyColumns !== undefined && typeof value.hideEmptyColumns !== 'boolean') {
    throw new JimoError('INVALID_PAYLOAD', 'View kanban hideEmptyColumns must be a boolean')
  }
}

function validateGalleryConfig(value: unknown): void {
  if (!isPlainObject(value)) {
    throw new JimoError('INVALID_PAYLOAD', 'View gallery config must be an object')
  }
  assertNoForbiddenKeys(value, 'View gallery')
  if (value.coverFieldId !== undefined) {
    assertFieldIdReference(value.coverFieldId, 'View gallery coverFieldId')
  }
  if (
    value.coverFit !== undefined &&
    !(GALLERY_COVER_FITS as readonly string[]).includes(value.coverFit as string)
  ) {
    throw new JimoError('INVALID_PAYLOAD', 'View gallery coverFit must be cover or contain')
  }
  if (
    value.cardSize !== undefined &&
    !(GALLERY_CARD_SIZES as readonly string[]).includes(value.cardSize as string)
  ) {
    throw new JimoError('INVALID_PAYLOAD', 'View gallery cardSize must be compact, medium, or large')
  }
  if (value.cardFieldIds !== undefined) {
    if (!Array.isArray(value.cardFieldIds)) {
      throw new JimoError('INVALID_PAYLOAD', 'View gallery cardFieldIds must be an array')
    }
    if (value.cardFieldIds.length > MAX_GALLERY_CARD_FIELDS) {
      throw new JimoError(
        'INVALID_PAYLOAD',
        `View gallery supports at most ${MAX_GALLERY_CARD_FIELDS} card fields`
      )
    }
    const seen = new Set<string>()
    for (const fieldId of value.cardFieldIds) {
      const validId = assertFieldIdReference(fieldId, 'View gallery cardFieldIds')
      if (seen.has(validId)) {
        throw new JimoError(
          'INVALID_PAYLOAD',
          `View gallery cardFieldIds contains a duplicate: ${validId}`
        )
      }
      seen.add(validId)
    }
  }
}

function validateViewConfig(config: unknown): NamedViewConfig {
  if (!isPlainObject(config)) {
    throw new JimoError('INVALID_PAYLOAD', 'View config must be an object')
  }
  validateFilterNode(config.filter, 1)
  assertSortSpecArray(config.sorts, 'View sorts')
  if (config.groups !== undefined) {
    if (assertSortSpecArray(config.groups, 'View groups').length > 3) {
      throw new JimoError('INVALID_PAYLOAD', 'A view supports at most 3 group fields')
    }
  }
  if (!Array.isArray(config.hiddenFieldIds) || config.hiddenFieldIds.some((id) => typeof id !== 'string')) {
    throw new JimoError('INVALID_PAYLOAD', 'View hiddenFieldIds must be an array of field ids')
  }
  if (config.fieldOrder !== undefined) {
    assertFieldOrder(config.fieldOrder)
  }
  if (!isPlainObject(config.columnWidths)) {
    throw new JimoError('INVALID_PAYLOAD', 'View columnWidths must be an object')
  }
  assertNoForbiddenKeys(config.columnWidths, 'View columnWidths')
  for (const width of Object.values(config.columnWidths)) {
    if (typeof width !== 'number' || !Number.isFinite(width) || width < 0) {
      throw new JimoError('INVALID_PAYLOAD', 'View column widths must be non-negative numbers')
    }
  }
  if (config.density !== undefined && !DENSITIES.has(config.density as WorkspaceDensity)) {
    throw new JimoError('INVALID_PAYLOAD', 'View density must be compact, standard, or comfortable')
  }
  if (config.frozenColumns !== undefined && config.frozenColumns !== 0 && config.frozenColumns !== 1) {
    throw new JimoError('INVALID_PAYLOAD', 'View frozenColumns must be 0 or 1')
  }
  if (config.viewType !== undefined) {
    if (typeof config.viewType !== 'string' || !VIEW_TYPES.has(config.viewType)) {
      throw new JimoError(
        'INVALID_PAYLOAD',
        'View viewType must be grid, kanban, calendar, or gallery'
      )
    }
  }
  if (config.viewType === 'kanban' && config.kanban === undefined) {
    throw new JimoError('INVALID_PAYLOAD', 'Kanban views require a kanban config')
  }
  if (config.kanban !== undefined) {
    validateKanbanConfig(config.kanban)
  }
  if (config.viewType === 'calendar' && config.calendar === undefined) {
    throw new JimoError('INVALID_PAYLOAD', 'Calendar views require a calendar config')
  }
  if (config.calendar !== undefined) {
    validateCalendarConfig(config.calendar)
  }
  if (config.gallery !== undefined) {
    validateGalleryConfig(config.gallery)
  }
  if (config.columnSummaries !== undefined) {
    if (!isPlainObject(config.columnSummaries)) {
      throw new JimoError('INVALID_PAYLOAD', 'View columnSummaries must be an object')
    }
    assertNoForbiddenKeys(config.columnSummaries, 'View columnSummaries')
    const summaryCount = Object.keys(config.columnSummaries).length
    if (summaryCount > QUERY_DSL_LIMITS.maxSummaries) {
      throw new JimoError(
        'INVALID_PAYLOAD',
        `View columnSummaries supports at most ${QUERY_DSL_LIMITS.maxSummaries} entries`
      )
    }
    for (const [fieldId, op] of Object.entries(config.columnSummaries)) {
      if (fieldId.trim().length === 0) {
        throw new JimoError('INVALID_PAYLOAD', 'View columnSummaries keys must be field ids')
      }
      if (typeof op !== 'string' || !(COLUMN_SUMMARY_OPS as readonly string[]).includes(op)) {
        throw new JimoError(
          'INVALID_PAYLOAD',
          `View columnSummaries has an invalid operator: ${String(op)}`
        )
      }
    }
  }
  let serialized: string
  try {
    serialized = JSON.stringify(config)
  } catch {
    throw new JimoError('INVALID_PAYLOAD', 'View config must be JSON serializable')
  }
  if (serialized.length > MAX_VIEW_CONFIG_LENGTH) {
    throw new JimoError('INVALID_PAYLOAD', 'View config exceeds the maximum size')
  }
  return config as unknown as NamedViewConfig
}

/** Shared pure structural validator for named view configs (used by templates too). */
export function validateNamedViewConfig(config: unknown): NamedViewConfig {
  return validateViewConfig(config)
}

function validateCalendarConfig(value: unknown): void {
  if (!isPlainObject(value)) {
    throw new JimoError('INVALID_PAYLOAD', 'View calendar config must be an object')
  }
  assertNoForbiddenKeys(value, 'View calendar')
  assertFieldIdReference(value.dateFieldId, 'View calendar dateFieldId')
  if (value.colorFieldId !== undefined) {
    assertFieldIdReference(value.colorFieldId, 'View calendar colorFieldId')
  }
  if (
    value.weekStartsOn !== undefined &&
    value.weekStartsOn !== 0 &&
    value.weekStartsOn !== 1
  ) {
    throw new JimoError('INVALID_PAYLOAD', 'View calendar weekStartsOn must be 0 or 1')
  }
}

/** Stores per-table named views and keeps a single default view per table. */
export class NamedViewStore {
  constructor(
    private readonly db: SyncDatabase,
    private readonly catalog: CatalogStore
  ) {}

  listViews(baseId: string, tableId: string): NamedView[] {
    this.catalog.getTable(baseId, tableId, { includeDeleted: true })
    return this.db
      .all<ViewRow>(
        'SELECT * FROM jt_views WHERE base_id = ? AND table_id = ? ORDER BY display_order ASC, created_at ASC',
        baseId,
        tableId
      )
      .map((row) => this.mapView(row))
  }

  saveView(input: SaveViewInput): NamedView {
    this.catalog.getTable(input.baseId, input.tableId, { includeDeleted: true })
    const displayName = assertDisplayName(input.displayName)
    const config = validateViewConfig(input.config)
    let viewId = input.viewId
    this.db.transaction(() => {
      const existing =
        viewId !== undefined ? this.getView(input.baseId, input.tableId, viewId) : null
      const isDefault =
        input.isDefault === undefined ? (existing?.isDefault ?? false) : input.isDefault === true
      if (viewId === undefined) {
        viewId = generateEntityId('view')
      }
      if (isDefault) {
        this.db.run(
          `UPDATE jt_views SET is_default = 0, updated_at = ?
           WHERE table_id = ? AND view_id <> ?`,
          nowIso(),
          input.tableId,
          viewId
        )
      }
      const now = nowIso()
      if (existing) {
        this.db.run(
          `UPDATE jt_views
           SET display_name = ?, is_default = ?, config_json = ?, updated_at = ?
           WHERE view_id = ?`,
          displayName,
          isDefault ? 1 : 0,
          JSON.stringify(config),
          now,
          viewId
        )
      } else {
        const orderRow = this.db.get<{ next_order: number }>(
          'SELECT COALESCE(MAX(display_order), -1) + 1 AS next_order FROM jt_views WHERE table_id = ?',
          input.tableId
        )
        this.db.run(
          `INSERT INTO jt_views
            (view_id, base_id, table_id, display_name, display_order, is_default, config_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          viewId,
          input.baseId,
          input.tableId,
          displayName,
          Number(orderRow?.next_order ?? 0),
          isDefault ? 1 : 0,
          JSON.stringify(config),
          now,
          now
        )
      }
    })
    return this.getView(input.baseId, input.tableId, viewId as string)
  }

  deleteView(baseId: string, tableId: string, viewId: string): void {
    this.getView(baseId, tableId, viewId)
    this.db.run('DELETE FROM jt_views WHERE view_id = ?', viewId)
  }

  getView(baseId: string, tableId: string, viewId: string): NamedView {
    const row = this.db.get<ViewRow>(
      'SELECT * FROM jt_views WHERE view_id = ? AND base_id = ? AND table_id = ?',
      viewId,
      baseId,
      tableId
    )
    if (!row) {
      throw new JimoError('NOT_FOUND', `View not found: ${viewId}`)
    }
    return this.mapView(row)
  }

  private mapView(row: ViewRow): NamedView {
    let parsedConfig: unknown
    try {
      parsedConfig = JSON.parse(row.config_json)
    } catch {
      throw new JimoError('STORAGE_ERROR', `Stored view config is corrupt: ${row.view_id}`)
    }
    return {
      viewId: row.view_id,
      baseId: row.base_id,
      tableId: row.table_id,
      displayName: row.display_name,
      displayOrder: Number(row.display_order),
      isDefault: Number(row.is_default) === 1,
      config: validateViewConfig(parsedConfig),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }
}
