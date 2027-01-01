import type {
  CatalogField,
  CatalogTable,
  FieldDefinition,
  NamedViewConfig
} from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import type {
  InstantiateStarterTemplateInput,
  InstantiateStarterTemplateResult,
  StarterTemplateManifest,
  StarterTemplateSummary,
  TemplateSampleRecordBlueprint,
  TemplateTableBlueprint,
  TemplateViewBlueprint
} from '@shared/templates/starter-template-types'
import type { TableEngine } from '../table-engine/table-engine'
import { BUILTIN_STARTER_TEMPLATES } from './builtin-starter-templates'
import {
  parseStarterTemplateRelativeToken,
  resolveTemplateNamedViewConfig,
  summarizeStarterTemplateCatalog,
  validateStarterTemplateCatalog,
  validateStarterTemplateManifest
} from './starter-template-validator'

const MAX_BASE_DISPLAY_NAME_LENGTH = 120
const ALLOWED_INSTANTIATE_INPUT_KEYS: ReadonlySet<string> = new Set([
  'templateId',
  'displayName',
  'includeSampleRecords'
])
const FORBIDDEN_INPUT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype'
])

export interface StarterTemplateInstantiatorOptions {
  /** Override the built-in catalog (tests and future plugin catalogs). */
  templates?: readonly StarterTemplateManifest[]
  /** Fixed clock used to resolve `$today±Nd` tokens in deterministic tests. */
  now?: Date | (() => Date)
}

interface InstantiatedTable {
  blueprint: TemplateTableBlueprint
  table: CatalogTable
  fieldsByKey: Map<string, CatalogField>
}

interface PendingRelationUpdate {
  tableKey: string
  recordId: string
  relations: Array<{
    fieldId: string
    targetTableKey: string
    cardinality: 'SINGLE' | 'MULTIPLE'
    rawValue: unknown
  }>
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** Resolves `$today±Nd` (and optional time suffix) into a local calendar date/datetime string. */
export function resolveRelativeDateToken(
  value: string,
  fieldType: 'date' | 'datetime',
  now: Date
): string | null {
  const parsed = parseStarterTemplateRelativeToken(value, fieldType)
  if (!parsed) {
    return null
  }
  const shifted = new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + parsed.deltaDays)
  )
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  if (fieldType === 'date') {
    return datePart
  }
  if (parsed.hours === undefined) {
    return `${datePart}T00:00:00`
  }
  const hours = pad2(parsed.hours)
  const minutes = pad2(parsed.minutes ?? 0)
  if (parsed.seconds === undefined) {
    return `${datePart}T${hours}:${minutes}`
  }
  return `${datePart}T${hours}:${minutes}:${pad2(parsed.seconds)}`
}

function resolveTemplateToken(
  value: unknown,
  fieldType: 'date' | 'datetime',
  now: Date,
  label: string
): unknown {
  if (typeof value !== 'string' || !value.startsWith('$today')) {
    return value
  }
  const resolved = resolveRelativeDateToken(value, fieldType, now)
  if (resolved === null) {
    throw new JimoError('INVALID_SCHEMA', `${label} has an invalid relative date token: ${value}`)
  }
  return resolved
}

function buildNamedViewConfig(
  view: TemplateViewBlueprint,
  fieldsByKey: Map<string, CatalogField>,
  tableLabel: string
): NamedViewConfig {
  const fieldIdByKey = new Map<string, string>()
  for (const [fieldKey, field] of fieldsByKey.entries()) {
    fieldIdByKey.set(fieldKey, field.fieldId)
  }
  return resolveTemplateNamedViewConfig(view, fieldIdByKey, tableLabel)
}

interface SampleRecordNode {
  tableBlueprint: TemplateTableBlueprint
  sample: TemplateSampleRecordBlueprint
  orderIndex: number
}

/**
 * Topologically orders sample records so every non-nullable relation target is inserted before
 * its dependents, while nullable forward/cyclic relations are still patched in a second pass.
 */
function orderSampleRecordsForInsertion(
  manifest: StarterTemplateManifest
): Array<{ tableBlueprint: TemplateTableBlueprint; sample: TemplateSampleRecordBlueprint }> {
  const nodes: SampleRecordNode[] = []
  const keyedNodeByTableAndKey = new Map<string, number>()
  let orderIndex = 0
  for (const tableBlueprint of manifest.tables) {
    for (const sample of tableBlueprint.sampleRecords ?? []) {
      const nodeIndex = nodes.length
      nodes.push({ tableBlueprint, sample, orderIndex })
      orderIndex += 1
      if (sample.key !== undefined) {
        keyedNodeByTableAndKey.set(`${tableBlueprint.key}\u0000${sample.key}`, nodeIndex)
      }
    }
  }

  const dependencies = nodes.map(() => new Set<number>())
  const dependents = nodes.map(() => new Set<number>())
  for (const [sourceIndex, node] of nodes.entries()) {
    for (const fieldBlueprint of node.tableBlueprint.fields) {
      if (fieldBlueprint.fieldType !== 'relation') {
        continue
      }
      if (fieldBlueprint.definition?.nullable !== false) {
        continue
      }
      const rawValue = node.sample.fields[fieldBlueprint.key]
      if (rawValue === undefined || rawValue === null) {
        continue
      }
      const target = fieldBlueprint.relationTarget
      if (!target) {
        throw new JimoError(
          'INVALID_SCHEMA',
          `Relation field ${node.tableBlueprint.key}.${fieldBlueprint.key} has no relationTarget`
        )
      }
      const recordKeys =
        target.cardinality === 'SINGLE' ? [rawValue] : (rawValue as unknown[])
      for (const recordKey of recordKeys) {
        if (typeof recordKey !== 'string') {
          continue
        }
        const targetIndex = keyedNodeByTableAndKey.get(
          `${target.targetTableKey}\u0000${recordKey}`
        )
        if (targetIndex === undefined) {
          throw new JimoError(
            'INVALID_SCHEMA',
            `Sample relation references an unknown record key: ${target.targetTableKey}.${recordKey}`
          )
        }
        if (targetIndex === sourceIndex) {
          throw new JimoError(
            'INVALID_PAYLOAD',
            `Starter template ${manifest.id} has a non-nullable sample relation cycle`
          )
        }
        dependencies[sourceIndex]!.add(targetIndex)
        dependents[targetIndex]!.add(sourceIndex)
      }
    }
  }

  const remainingDependencies = dependencies.map((dependencySet) => dependencySet.size)
  const ready: number[] = []
  for (const [index, count] of remainingDependencies.entries()) {
    if (count === 0) {
      ready.push(index)
    }
  }
  ready.sort((left, right) => nodes[left]!.orderIndex - nodes[right]!.orderIndex)

  const ordered: Array<{ tableBlueprint: TemplateTableBlueprint; sample: TemplateSampleRecordBlueprint }> = []
  while (ready.length > 0) {
    const nodeIndex = ready.shift()!
    const node = nodes[nodeIndex]!
    ordered.push({ tableBlueprint: node.tableBlueprint, sample: node.sample })
    for (const dependentIndex of dependents[nodeIndex]!) {
      remainingDependencies[dependentIndex]! -= 1
      if (remainingDependencies[dependentIndex] === 0) {
        const dependentOrder = nodes[dependentIndex]!.orderIndex
        const insertAt = ready.findIndex(
          (candidate) => nodes[candidate]!.orderIndex > dependentOrder
        )
        if (insertAt === -1) {
          ready.push(dependentIndex)
        } else {
          ready.splice(insertAt, 0, dependentIndex)
        }
      }
    }
  }
  if (ordered.length !== nodes.length) {
    throw new JimoError(
      'INVALID_PAYLOAD',
      `Starter template ${manifest.id} has a non-nullable sample relation cycle`
    )
  }
  return ordered
}

function normalizeInstantiateInput(input: unknown): {
  templateId: string
  displayName: string
  includeSampleRecords: boolean
} {
  if (
    typeof input !== 'object' ||
    input === null ||
    Array.isArray(input) ||
    (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)
  ) {
    throw new JimoError('INVALID_PAYLOAD', 'Template instantiation input must be an object')
  }
  const candidate = input as Record<string, unknown>
  for (const key of Object.keys(candidate)) {
    if (FORBIDDEN_INPUT_KEYS.has(key)) {
      throw new JimoError('INVALID_PAYLOAD', `Template instantiation input contains a forbidden key: ${key}`)
    }
    if (!ALLOWED_INSTANTIATE_INPUT_KEYS.has(key)) {
      throw new JimoError('INVALID_PAYLOAD', `Unknown template instantiation field: ${key}`)
    }
  }
  if (typeof candidate.templateId !== 'string' || candidate.templateId.trim().length === 0) {
    throw new JimoError('INVALID_PAYLOAD', 'templateId is required')
  }
  const templateId = candidate.templateId.trim()
  if (typeof candidate.displayName !== 'string') {
    throw new JimoError('INVALID_PAYLOAD', 'Base display name must be a string')
  }
  const displayName = candidate.displayName.trim()
  if (displayName.length === 0) {
    throw new JimoError('INVALID_PAYLOAD', 'Base display name must not be empty')
  }
  if (displayName.length > MAX_BASE_DISPLAY_NAME_LENGTH) {
    throw new JimoError(
      'INVALID_PAYLOAD',
      `Base display name exceeds ${MAX_BASE_DISPLAY_NAME_LENGTH} characters`
    )
  }
  if (
    candidate.includeSampleRecords !== undefined &&
    typeof candidate.includeSampleRecords !== 'boolean'
  ) {
    throw new JimoError('INVALID_PAYLOAD', 'includeSampleRecords must be a boolean')
  }
  return {
    templateId,
    displayName,
    includeSampleRecords: candidate.includeSampleRecords !== false
  }
}

export function listStarterTemplateSummaries(
  templates: readonly StarterTemplateManifest[] = BUILTIN_STARTER_TEMPLATES
): StarterTemplateSummary[] {
  return summarizeStarterTemplateCatalog(templates)
}

/** Atomically instantiates one declarative starter template inside one SQLite transaction. */
export class StarterTemplateInstantiator {
  private readonly templates: readonly StarterTemplateManifest[]

  constructor(
    private readonly engine: TableEngine,
    private readonly options: StarterTemplateInstantiatorOptions = {}
  ) {
    this.templates = options.templates ?? BUILTIN_STARTER_TEMPLATES
  }

  listTemplates(): StarterTemplateSummary[] {
    return listStarterTemplateSummaries(this.templates)
  }

  private resolveNow(): Date {
    const source = this.options.now
    if (source instanceof Date) {
      return new Date(source.getTime())
    }
    return typeof source === 'function' ? source() : new Date()
  }

  instantiate(input: InstantiateStarterTemplateInput): InstantiateStarterTemplateResult {
    const normalized = normalizeInstantiateInput(input)
    const manifests = validateStarterTemplateCatalog(this.templates)
    const manifest = manifests.find((candidate) => candidate.id === normalized.templateId)
    if (!manifest) {
      throw new JimoError('NOT_FOUND', `Starter template not found: ${normalized.templateId}`)
    }
    validateStarterTemplateManifest(manifest)
    const now = this.resolveNow()
    const engine = this.engine

    return engine.database.transaction(() => {
      // SyncDatabase clears its prepared-statement cache before every DDL statement, and nested
      // catalog transactions become savepoints inside this single BEGIN IMMEDIATE frame.
      const createdBase = engine.catalog.createBase(normalized.displayName)
      const instantiated = new Map<string, InstantiatedTable>()
      const createdTables: CatalogTable[] = []

      // Pass 1: create every table and its non-relation fields.
      for (const tableBlueprint of manifest.tables) {
        const table = engine.catalog.createTable({
          baseId: createdBase.baseId,
          displayName: tableBlueprint.displayName
        })
        createdTables.push(table)
        const fieldsByKey = new Map<string, CatalogField>()
        instantiated.set(tableBlueprint.key, { blueprint: tableBlueprint, table, fieldsByKey })
        for (const fieldBlueprint of tableBlueprint.fields) {
          if (fieldBlueprint.fieldType === 'relation') {
            continue
          }
          const created = engine.catalog.createField({
            baseId: createdBase.baseId,
            tableId: table.tableId,
            displayName: fieldBlueprint.displayName,
            fieldType: fieldBlueprint.fieldType,
            ...(fieldBlueprint.unique === undefined ? {} : { unique: fieldBlueprint.unique }),
            ...(fieldBlueprint.definition === undefined
              ? {}
              : { definition: fieldBlueprint.definition })
          })
          fieldsByKey.set(fieldBlueprint.key, created)
        }
      }

      // Pass 2: add relation fields once every target table and label field exists.
      for (const tableBlueprint of manifest.tables) {
        const entry = instantiated.get(tableBlueprint.key)!
        for (const fieldBlueprint of tableBlueprint.fields) {
          if (fieldBlueprint.fieldType !== 'relation') {
            continue
          }
          const target = fieldBlueprint.relationTarget
          if (!target) {
            throw new JimoError(
              'INVALID_SCHEMA',
              `Relation field ${tableBlueprint.key}.${fieldBlueprint.key} has no relationTarget`
            )
          }
          const targetEntry = instantiated.get(target.targetTableKey)
          if (!targetEntry) {
            throw new JimoError(
              'INVALID_SCHEMA',
              `Relation target table is missing: ${target.targetTableKey}`
            )
          }
          const labelField = targetEntry.fieldsByKey.get(target.labelFieldKey)
          if (!labelField) {
            throw new JimoError(
              'INVALID_SCHEMA',
              `Relation label field is missing: ${target.targetTableKey}.${target.labelFieldKey}`
            )
          }
          const definition: FieldDefinition = {
            type: 'relation',
            config: {
              cardinality: target.cardinality,
              targetTableId: targetEntry.table.tableId,
              labelFieldId: labelField.fieldId,
              onDelete: target.onDelete
            },
            nullable: fieldBlueprint.definition?.nullable !== false,
            defaultValue: null
          }
          const created = engine.catalog.createField({
            baseId: createdBase.baseId,
            tableId: entry.table.tableId,
            displayName: fieldBlueprint.displayName,
            fieldType: 'relation',
            ...(fieldBlueprint.unique === undefined ? {} : { unique: fieldBlueprint.unique }),
            definition
          })
          entry.fieldsByKey.set(fieldBlueprint.key, created)
        }
      }

      // Keep field ordinals identical to the manifest order even when relations sit mid-table.
      for (const tableBlueprint of manifest.tables) {
        const entry = instantiated.get(tableBlueprint.key)!
        const desiredFieldIds = tableBlueprint.fields.map(
          (fieldBlueprint) => entry.fieldsByKey.get(fieldBlueprint.key)!.fieldId
        )
        let currentFields = engine.catalog.listFields(entry.table.tableId)
        for (const [targetOrdinal, desiredFieldId] of desiredFieldIds.entries()) {
          if (currentFields[targetOrdinal]?.fieldId === desiredFieldId) {
            continue
          }
          engine.catalog.updateField({
            baseId: createdBase.baseId,
            tableId: entry.table.tableId,
            fieldId: desiredFieldId,
            ordinal: targetOrdinal
          })
          currentFields = engine.catalog.listFields(entry.table.tableId)
        }
      }

      // Pass 3: resolve symbolic field keys and persist every named view through strict validation.
      for (const tableBlueprint of manifest.tables) {
        const entry = instantiated.get(tableBlueprint.key)!
        for (const viewBlueprint of tableBlueprint.views ?? []) {
          const config = buildNamedViewConfig(
            viewBlueprint,
            entry.fieldsByKey,
            tableBlueprint.displayName
          )
          engine.namedViews.saveView({
            baseId: createdBase.baseId,
            tableId: entry.table.tableId,
            displayName: viewBlueprint.displayName,
            ...(viewBlueprint.isDefault === undefined
              ? {}
              : { isDefault: viewBlueprint.isDefault }),
            config
          })
        }
      }

      // Pass 4: optional connected sample records, resolved in two passes for relation keys.
      let createdRecordCount = 0
      if (normalized.includeSampleRecords) {
        const recordIdsByTable = new Map<string, Map<string, string>>()
        for (const tableBlueprint of manifest.tables) {
          recordIdsByTable.set(tableBlueprint.key, new Map())
        }
        const pendingRelationUpdates: PendingRelationUpdate[] = []
        const resolveRelationValue = (
          relation: PendingRelationUpdate['relations'][number]
        ): { resolved: true; value: unknown } | { resolved: false } => {
          const targetIds = recordIdsByTable.get(relation.targetTableKey)
          if (!targetIds) {
            return { resolved: false }
          }
          const resolveKey = (recordKey: unknown): string | null => {
            if (typeof recordKey !== 'string') {
              throw new JimoError(
                'INVALID_SCHEMA',
                `Sample relation value must be a symbolic record key in ${relation.targetTableKey}`
              )
            }
            return targetIds.get(recordKey) ?? null
          }
          if (relation.cardinality === 'SINGLE') {
            const recordId = resolveKey(relation.rawValue)
            return recordId === null ? { resolved: false } : { resolved: true, value: recordId }
          }
          const resolvedIds: string[] = []
          for (const recordKey of relation.rawValue as unknown[]) {
            const recordId = resolveKey(recordKey)
            if (recordId === null) {
              return { resolved: false }
            }
            resolvedIds.push(recordId)
          }
          return { resolved: true, value: resolvedIds }
        }

        for (const { tableBlueprint, sample } of orderSampleRecordsForInsertion(manifest)) {
          const entry = instantiated.get(tableBlueprint.key)!
          const fieldsPayload: Record<string, unknown> = {}
          const pendingRelations: PendingRelationUpdate['relations'] = []
          for (const fieldBlueprint of tableBlueprint.fields) {
            if (!Object.prototype.hasOwnProperty.call(sample.fields, fieldBlueprint.key)) {
              continue
            }
            const rawValue = sample.fields[fieldBlueprint.key]
            if (rawValue === undefined || rawValue === null) {
              continue
            }
            const field = entry.fieldsByKey.get(fieldBlueprint.key)
            if (!field) {
              throw new JimoError(
                'INVALID_SCHEMA',
                `Sample record on ${tableBlueprint.key} references unknown field: ${fieldBlueprint.key}`
              )
            }
            if (fieldBlueprint.fieldType === 'relation') {
              const target = fieldBlueprint.relationTarget!
              const relation: PendingRelationUpdate['relations'][number] = {
                fieldId: field.fieldId,
                targetTableKey: target.targetTableKey,
                cardinality: target.cardinality,
                rawValue
              }
              // Non-nullable dependencies are topologically ordered; nullable forward or cyclic
              // references are completed by the second pass once every table's ids exist.
              const resolution = resolveRelationValue(relation)
              if (resolution.resolved) {
                fieldsPayload[field.fieldId] = resolution.value
              } else if (fieldBlueprint.definition?.nullable === false) {
                throw new JimoError(
                  'INVALID_SCHEMA',
                  `Non-nullable sample relation target was not available for ${tableBlueprint.key}.${fieldBlueprint.key}`
                )
              } else {
                pendingRelations.push(relation)
              }
              continue
            }
            if (fieldBlueprint.fieldType === 'date' || fieldBlueprint.fieldType === 'datetime') {
              fieldsPayload[field.fieldId] = resolveTemplateToken(
                rawValue,
                fieldBlueprint.fieldType,
                now,
                `${tableBlueprint.key}.${fieldBlueprint.key}`
              )
            } else {
              fieldsPayload[field.fieldId] = rawValue
            }
          }
          const response = engine.records.commitChangeSet(
            createdBase.baseId,
            entry.table.tableId,
            {
              operations: [{ kind: 'CREATE', fields: fieldsPayload }],
              provenance: 'import'
            }
          )
          const createdRecord = response.records[0]
          if (!createdRecord) {
            throw new JimoError(
              'STORAGE_ERROR',
              `Sample record was not created for table ${tableBlueprint.key}`
            )
          }
          createdRecordCount += 1
          if (sample.key !== undefined) {
            recordIdsByTable.get(tableBlueprint.key)!.set(sample.key, createdRecord.id)
          }
          if (pendingRelations.length > 0) {
            pendingRelationUpdates.push({
              tableKey: tableBlueprint.key,
              recordId: createdRecord.id,
              relations: pendingRelations
            })
          }
        }

        for (const pending of pendingRelationUpdates) {
          const entry = instantiated.get(pending.tableKey)!
          const fieldsPayload: Record<string, unknown> = {}
          for (const relation of pending.relations) {
            const resolution = resolveRelationValue(relation)
            if (!resolution.resolved) {
              throw new JimoError(
                'INVALID_SCHEMA',
                `Sample relation references an unknown record key in ${relation.targetTableKey}`
              )
            }
            fieldsPayload[relation.fieldId] = resolution.value
          }
          engine.records.commitChangeSet(createdBase.baseId, entry.table.tableId, {
            operations: [{ kind: 'UPDATE', recordId: pending.recordId, fields: fieldsPayload }],
            provenance: 'import'
          })
        }
      }

      const base = engine.catalog.getBase(createdBase.baseId)
      const tables = manifest.tables.map((tableBlueprint) =>
        engine.catalog.getTable(
          createdBase.baseId,
          instantiated.get(tableBlueprint.key)!.table.tableId
        )
      )
      const primaryTableId = tables[0]?.tableId ?? ''
      return {
        base,
        tables,
        primaryTableId,
        createdRecordCount
      }
    })
  }
}

/** Convenience entry point used by TableEngine and tests. */
export function instantiateStarterTemplate(
  engine: TableEngine,
  input: InstantiateStarterTemplateInput,
  options: StarterTemplateInstantiatorOptions = {}
): InstantiateStarterTemplateResult {
  return new StarterTemplateInstantiator(engine, options).instantiate(input)
}
