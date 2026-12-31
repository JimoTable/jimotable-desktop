import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  COLUMN_SUMMARY_OPS,
  FIELD_TYPES,
  MAX_GALLERY_CARD_FIELDS,
  MAX_KANBAN_CARD_FIELDS,
  type AttachmentItemMetadata,
  type CatalogField,
  type ColumnSummaryOp,
  type FieldDefinition,
  type FieldType,
  type NamedViewConfig,
  type SelectOptionDefinition
} from '@shared/catalog/catalog-types'
import type { JimoErrorCode } from '@shared/errors/jimo-error'
import {
  quoteSqliteIdentifier,
  toPhysicalColumnName,
  toPhysicalTableName
} from '@shared/identifiers/sql-identifier-guard'
import {
  QUERY_DSL_LIMITS,
  type DataRecord,
  type QueryFilterNode,
  type QueryOperator,
  type RecordQueryRequest,
  type TypedQueryValue
} from '@shared/query-dsl/query-dsl-types'
import { SyncDatabase } from '../sqlite/sync-database'
import { MAX_VIEW_FIELD_ORDER } from './named-view-store'
import { uniqueFieldIndexName } from './physical-table-ddl'
import { isSummaryOpSupportedForField } from './query-sql-compiler'
import { TableEngine } from './table-engine'

const temporaryDirectories: string[] = []
const engines: TableEngine[] = []

function createTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-'))
  temporaryDirectories.push(directory)
  return directory
}

function createEngine(databasePath?: string): TableEngine {
  const path = databasePath ?? join(createTempDirectory(), 'workspace.jimo.sqlite')
  const engine = new TableEngine({ databasePath: path })
  engines.push(engine)
  return engine
}

afterEach(() => {
  for (const engine of engines.splice(0)) {
    try {
      engine.close()
    } catch {
      // A restore test may already have swapped the connection.
    }
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const SELECT_OPTIONS: SelectOptionDefinition[] = [
  { key: 'open', label: 'Open', color: 'blue' },
  { key: 'done', label: 'Done', color: 'green' }
]

const ATTACHMENT: AttachmentItemMetadata = {
  attachmentId: 'att_abc123',
  fileName: 'report.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 1024,
  sha256: 'a'.repeat(64),
  createdAt: '2026-01-01T00:00:00.000Z'
}

function stringValue(value: string): TypedQueryValue {
  return { type: 'STRING', value }
}

function integerValue(value: number): TypedQueryValue {
  return { type: 'INTEGER', value }
}

function booleanValue(value: boolean): TypedQueryValue {
  return { type: 'BOOLEAN', value }
}

function filter(
  fieldId: string,
  operator: QueryOperator,
  value?: TypedQueryValue
): QueryFilterNode {
  return value === undefined
    ? { kind: 'predicate', fieldId, operator }
    : { kind: 'predicate', fieldId, operator, value }
}

function firstOf<T>(items: T[]): T {
  const item = items[0]
  if (item === undefined) {
    throw new Error('Expected at least one item')
  }
  return item
}

async function expectJimoCode(promise: Promise<unknown>, code: JimoErrorCode): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code })
}

async function expectImportInvalid(
  promise: Promise<unknown>,
  messagePart: string
): Promise<void> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason
  )
  expect(error).toMatchObject({ code: 'IMPORT_INVALID' })
  expect((error as Error).message).toContain(messagePart)
}

async function expectInvalidPayload(
  promise: Promise<unknown>,
  fieldLabel: string
): Promise<void> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason
  )
  expect(error).toMatchObject({ code: 'INVALID_PAYLOAD' })
  expect((error as Error).message).toContain(fieldLabel)
}

function relationDefinition(
  targetTableId: string,
  labelFieldId: string,
  onDelete: 'RESTRICT' | 'SET_NULL',
  cardinality: 'SINGLE' | 'MULTIPLE' = 'SINGLE'
): FieldDefinition {
  return {
    type: 'relation',
    config: { cardinality, targetTableId, labelFieldId, onDelete },
    nullable: true,
    defaultValue: null
  }
}

interface BaseTableFixture {
  baseId: string
  tableId: string
}

async function createBaseWithTable(
  engine: TableEngine,
  baseName = 'Operations',
  tableName = 'Tasks'
): Promise<BaseTableFixture> {
  const base = await engine.createBase({ displayName: baseName })
  const table = await engine.createTable({ baseId: base.baseId, displayName: tableName })
  return { baseId: base.baseId, tableId: table.tableId }
}

async function addField(
  engine: TableEngine,
  fixture: BaseTableFixture,
  displayName: string,
  fieldType: FieldType,
  options: { unique?: boolean; definition?: FieldDefinition } = {}
): Promise<CatalogField> {
  return engine.createField({
    baseId: fixture.baseId,
    tableId: fixture.tableId,
    displayName,
    fieldType,
    unique: options.unique,
    definition: options.definition
  })
}

async function createRecord(
  engine: TableEngine,
  fixture: BaseTableFixture,
  fields: Record<string, unknown>
): Promise<DataRecord> {
  const response = await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
    operations: [{ kind: 'CREATE', fields }]
  })
  return firstOf(response.records)
}

interface RelationFixture extends BaseTableFixture {
  target: BaseTableFixture
  labelField: CatalogField
  titleField: CatalogField
  relationField: CatalogField
}

async function createRelationFixture(
  engine: TableEngine,
  onDelete: 'RESTRICT' | 'SET_NULL',
  cardinality: 'SINGLE' | 'MULTIPLE' = 'SINGLE',
  nullable = true
): Promise<RelationFixture> {
  const base = await engine.createBase({ displayName: 'Relation test' })
  const targetTable = await engine.createTable({ baseId: base.baseId, displayName: 'Targets' })
  const target: BaseTableFixture = { baseId: base.baseId, tableId: targetTable.tableId }
  const labelField = await addField(engine, target, 'Label', 'short_text', {
    definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
  })
  const sourceTable = await engine.createTable({ baseId: base.baseId, displayName: 'Sources' })
  const source: BaseTableFixture = { baseId: base.baseId, tableId: sourceTable.tableId }
  const titleField = await addField(engine, source, 'Title', 'short_text')
  const relationField = await addField(engine, source, 'Target', 'relation', {
    definition: {
      type: 'relation',
      config: {
        cardinality,
        targetTableId: targetTable.tableId,
        labelFieldId: labelField.fieldId,
        onDelete
      },
      nullable,
      defaultValue: null
    }
  })
  return { ...source, target, labelField, titleField, relationField }
}

function countOpenFileDescriptors(): number {
  return process.platform === 'linux' ? readdirSync('/proc/self/fd').length : -1
}

async function queryNames(
  engine: TableEngine,
  fixture: BaseTableFixture,
  nameFieldId: string,
  request: RecordQueryRequest
): Promise<string[]> {
  const response = await engine.queryRecords(fixture.baseId, fixture.tableId, request)
  return response.records.map((record) => String(record.fields[nameFieldId]))
}

describe('TableEngine catalog lifecycle', () => {
  it('creates, renames, soft deletes, restores and purges bases, tables and fields', async () => {
    const engine = createEngine()
    expect(await engine.listBases()).toEqual([])

    const base = await engine.createBase({ displayName: '  Operations  ' })
    expect(base.displayName).toBe('Operations')
    const table = await engine.createTable({
      baseId: base.baseId,
      displayName: 'Tasks',
      initialFields: [
        { displayName: 'Title', fieldType: 'short_text' },
        { displayName: 'Priority', fieldType: 'integer' }
      ]
    })

    let snapshot = await engine.getBaseSchema(base.baseId)
    expect(snapshot.tables.map((item) => item.tableId)).toEqual([table.tableId])
    expect(snapshot.fieldsByTableId[table.tableId]).toHaveLength(2)
    expect(snapshot.base.schemaVersion).toBeGreaterThan(base.schemaVersion)

    const renamed = await engine.renameTable(base.baseId, table.tableId, 'Task board')
    expect(renamed.displayName).toBe('Task board')
    expect(renamed.schemaVersion).toBeGreaterThan(table.schemaVersion)

    const field = await addField(engine, { baseId: base.baseId, tableId: table.tableId }, 'Notes', 'long_text')
    const updatedField = await engine.updateField({
      baseId: base.baseId,
      tableId: table.tableId,
      fieldId: field.fieldId,
      displayName: 'Description',
      ordinal: 0
    })
    expect(updatedField.displayName).toBe('Description')
    expect(updatedField.ordinal).toBe(0)

    await engine.deleteField(base.baseId, table.tableId, field.fieldId)
    snapshot = await engine.getBaseSchema(base.baseId)
    expect(snapshot.fieldsByTableId[table.tableId]).toHaveLength(2)

    await engine.softDeleteTable(base.baseId, table.tableId)
    const trashTables = await engine.listTrashTables(base.baseId)
    expect(trashTables.map((item) => item.tableId)).toEqual([table.tableId])
    expect((await engine.getBaseSchema(base.baseId)).tables).toEqual([])

    const restored = await engine.restoreTable(base.baseId, table.tableId)
    expect(restored.deletedAt).toBeNull()
    expect((await engine.getBaseSchema(base.baseId)).tables.map((item) => item.tableId)).toEqual([
      table.tableId
    ])
    expect(await engine.listTrashTables(base.baseId)).toEqual([])

    await engine.purgeTable(base.baseId, table.tableId)
    expect(await engine.listTrashTables(base.baseId)).toEqual([])
    expect((await engine.getBaseSchema(base.baseId)).tables).toEqual([])
    await expectJimoCode(
      engine.queryRecords(base.baseId, table.tableId, {}),
      'NOT_FOUND'
    )

    await engine.deleteBase(base.baseId)
    expect(await engine.listBases()).toEqual([])
    await expectJimoCode(engine.getBaseSchema(base.baseId), 'NOT_FOUND')
  })

  it('tracks schema versions for every table and field mutation', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const createdField = await addField(engine, fixture, 'Title', 'short_text')
    await engine.updateField({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      fieldId: createdField.fieldId,
      displayName: 'Title 2'
    })
    const snapshot = await engine.getBaseSchema(fixture.baseId)
    expect(snapshot.tables[0]?.schemaVersion).toBeGreaterThanOrEqual(3)
    expect(snapshot.base.schemaVersion).toBeGreaterThanOrEqual(4)
  })
})

describe('TableEngine field ordering and relation validation', () => {
  it('keeps field ordinals contiguous when a field is moved', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const first = await addField(engine, fixture, 'First', 'short_text')
    const second = await addField(engine, fixture, 'Second', 'short_text')
    const third = await addField(engine, fixture, 'Third', 'short_text')

    await engine.updateField({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      fieldId: third.fieldId,
      ordinal: 0
    })
    let snapshot = await engine.getBaseSchema(fixture.baseId)
    let fields = snapshot.fieldsByTableId[fixture.tableId] ?? []
    expect(fields.map((field) => field.fieldId)).toEqual([
      third.fieldId,
      first.fieldId,
      second.fieldId
    ])
    expect(fields.map((field) => field.ordinal)).toEqual([0, 1, 2])

    await engine.updateField({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      fieldId: first.fieldId,
      ordinal: 999
    })
    snapshot = await engine.getBaseSchema(fixture.baseId)
    fields = snapshot.fieldsByTableId[fixture.tableId] ?? []
    expect(fields.map((field) => field.fieldId)).toEqual([
      third.fieldId,
      second.fieldId,
      first.fieldId
    ])
    expect(fields.map((field) => field.ordinal)).toEqual([0, 1, 2])
  })

  it('validates relation targets and rolls back a failed table creation', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const physicalBefore = engine.database.all(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'jtd_%'"
    ).length

    await expectJimoCode(
      engine.createField({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Bad relation',
        fieldType: 'relation',
        definition: {
          type: 'relation',
          config: {
            cardinality: 'SINGLE',
            targetTableId: 'tbl_missing',
            labelFieldId: 'fld_missing',
            onDelete: 'RESTRICT'
          },
          nullable: true,
          defaultValue: null
        }
      }),
      'INVALID_SCHEMA'
    )

    const target = await engine.createTable({
      baseId: fixture.baseId,
      displayName: 'Target',
      initialFields: [{ displayName: 'Label', fieldType: 'short_text' }]
    })
    const labelField = firstOf(
      (await engine.getBaseSchema(fixture.baseId)).fieldsByTableId[target.tableId] ?? []
    )
    await expectJimoCode(
      engine.createField({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Bad label',
        fieldType: 'relation',
        definition: {
          type: 'relation',
          config: {
            cardinality: 'SINGLE',
            targetTableId: target.tableId,
            labelFieldId: 'fld_missing',
            onDelete: 'RESTRICT'
          },
          nullable: true,
          defaultValue: null
        }
      }),
      'INVALID_SCHEMA'
    )

    const tablesBefore = (await engine.getBaseSchema(fixture.baseId)).tables.length
    await expectJimoCode(
      engine.createTable({
        baseId: fixture.baseId,
        displayName: 'Broken',
        initialFields: [{ displayName: 'Relation without target', fieldType: 'relation' }]
      }),
      'INVALID_SCHEMA'
    )
    const afterFailedCreate = await engine.getBaseSchema(fixture.baseId)
    expect(afterFailedCreate.tables).toHaveLength(tablesBefore)
    expect(afterFailedCreate.tables.map((table) => table.displayName)).not.toContain('Broken')
    expect(
      engine.database.all(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'jtd_%'"
      ).length
    ).toBe(physicalBefore + 1)

    const validRelation = await engine.createField({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Good relation',
      fieldType: 'relation',
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: target.tableId,
          labelFieldId: labelField.fieldId,
          onDelete: 'RESTRICT'
        },
        nullable: true,
        defaultValue: null
      }
    })
    expect(validRelation.fieldType).toBe('relation')
  })

  it('increments the version even for an empty update body', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const titleField = await addField(engine, fixture, 'Title', 'short_text')
    const record = await createRecord(engine, fixture, { [titleField.fieldId]: 'one' })
    const noop = await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'UPDATE', recordId: record.id, expectedVersion: 1, fields: {} }]
    })
    expect(noop.records[0]?.version).toBe(2)
    await expectJimoCode(
      engine.commitChangeSet(fixture.baseId, fixture.tableId, {
        operations: [{ kind: 'UPDATE', recordId: record.id, expectedVersion: 1, fields: {} }]
      }),
      'VERSION_CONFLICT'
    )
  })
})

describe('TableEngine field codec', () => {
  it('round-trips all frozen field types', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Catalog' })
    const targetTable = await engine.createTable({
      baseId: base.baseId,
      displayName: 'Targets',
      initialFields: [{ displayName: 'Label', fieldType: 'short_text' }]
    })
    const labelField = firstOf(
      (await engine.getBaseSchema(base.baseId)).fieldsByTableId[targetTable.tableId] ?? []
    )
    const targetRecord = await createRecord(
      engine,
      { baseId: base.baseId, tableId: targetTable.tableId },
      { [labelField.fieldId]: 'Target one' }
    )
    const mainTable = await engine.createTable({ baseId: base.baseId, displayName: 'Rows' })
    const main: BaseTableFixture = { baseId: base.baseId, tableId: mainTable.tableId }
    const shortField = await addField(engine, main, 'Short', 'short_text')
    const longField = await addField(engine, main, 'Long', 'long_text')
    const integerField = await addField(engine, main, 'Integer', 'integer')
    const decimalField = await addField(engine, main, 'Decimal', 'decimal')
    const booleanField = await addField(engine, main, 'Boolean', 'boolean')
    const dateField = await addField(engine, main, 'Date', 'date')
    const datetimeField = await addField(engine, main, 'Datetime', 'datetime')
    const singleSelectField = await addField(engine, main, 'Single', 'single_select', {
      definition: {
        type: 'single_select',
        config: { options: SELECT_OPTIONS },
        nullable: true,
        defaultValue: null
      }
    })
    const multiSelectField = await addField(engine, main, 'Multi', 'multi_select', {
      definition: {
        type: 'multi_select',
        config: { options: SELECT_OPTIONS },
        nullable: true,
        defaultValue: null
      }
    })
    const urlField = await addField(engine, main, 'Url', 'url')
    const emailField = await addField(engine, main, 'Email', 'email')
    const jsonField = await addField(engine, main, 'Json', 'json')
    const relationField = await addField(engine, main, 'Relation', 'relation', {
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: targetTable.tableId,
          labelFieldId: labelField.fieldId,
          onDelete: 'RESTRICT'
        },
        nullable: true,
        defaultValue: null
      }
    })
    const attachmentField = await addField(engine, main, 'Attachment', 'attachment')

    expect(
      new Set([
        shortField.fieldType,
        longField.fieldType,
        integerField.fieldType,
        decimalField.fieldType,
        booleanField.fieldType,
        dateField.fieldType,
        datetimeField.fieldType,
        singleSelectField.fieldType,
        multiSelectField.fieldType,
        urlField.fieldType,
        emailField.fieldType,
        jsonField.fieldType,
        relationField.fieldType,
        attachmentField.fieldType
      ])
    ).toEqual(new Set(FIELD_TYPES))

    const longText = 'a'.repeat(5_000)
    const jsonValue = { nested: [1, 2], ok: true }
    const created = await createRecord(engine, main, {
      [shortField.fieldId]: 'hello',
      [longField.fieldId]: longText,
      [integerField.fieldId]: 42,
      [decimalField.fieldId]: 12.34,
      [booleanField.fieldId]: true,
      [dateField.fieldId]: '2026-01-02',
      [datetimeField.fieldId]: '2026-01-02T03:04:05.000Z',
      [singleSelectField.fieldId]: 'open',
      [multiSelectField.fieldId]: ['open', 'done'],
      [urlField.fieldId]: 'https://example.com/path?q=1',
      [emailField.fieldId]: 'agent@example.com',
      [jsonField.fieldId]: jsonValue,
      [relationField.fieldId]: targetRecord.id,
      [attachmentField.fieldId]: [ATTACHMENT]
    })

    expect(created.fields).toEqual({
      [shortField.fieldId]: 'hello',
      [longField.fieldId]: longText,
      [integerField.fieldId]: 42,
      [decimalField.fieldId]: 12.34,
      [booleanField.fieldId]: true,
      [dateField.fieldId]: '2026-01-02',
      [datetimeField.fieldId]: '2026-01-02T03:04:05.000Z',
      [singleSelectField.fieldId]: 'open',
      [multiSelectField.fieldId]: ['open', 'done'],
      [urlField.fieldId]: 'https://example.com/path?q=1',
      [emailField.fieldId]: 'agent@example.com',
      [jsonField.fieldId]: jsonValue,
      [relationField.fieldId]: targetRecord.id,
      [attachmentField.fieldId]: [ATTACHMENT]
    })

    const fetched = await engine.getRecord(main.baseId, main.tableId, created.id)
    expect(fetched.fields).toEqual(created.fields)
    expect(fetched.version).toBe(1)
  })

  it('applies defaults and rejects invalid payloads with INVALID_PAYLOAD', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const shortField = await addField(engine, fixture, 'Title', 'short_text')
    const defaulted = await addField(engine, fixture, 'Status', 'short_text', {
      definition: { type: 'short_text', config: {}, nullable: true, defaultValue: 'draft' }
    })
    const required = await addField(engine, fixture, 'Required', 'short_text', {
      definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
    })
    const selectDefault = await addField(engine, fixture, 'Kind', 'single_select', {
      definition: {
        type: 'single_select',
        config: { options: SELECT_OPTIONS },
        nullable: true,
        defaultValue: 'open'
      }
    })

    const withDefaults = await createRecord(engine, fixture, {
      [shortField.fieldId]: 'first',
      [required.fieldId]: 'present'
    })
    expect(withDefaults.fields[defaulted.fieldId]).toBe('draft')
    expect(withDefaults.fields[selectDefault.fieldId]).toBe('open')

    const explicitNull = await createRecord(engine, fixture, {
      [shortField.fieldId]: 'second',
      [required.fieldId]: 'present',
      [defaulted.fieldId]: null
    })
    expect(explicitNull.fields[defaulted.fieldId]).toBe('draft')

    const cleared = await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [
        {
          kind: 'UPDATE',
          recordId: explicitNull.id,
          expectedVersion: 1,
          fields: { [defaulted.fieldId]: null }
        }
      ]
    })
    expect(cleared.records[0]?.fields[defaulted.fieldId]).toBeNull()

    await expectJimoCode(
      engine.commitChangeSet(fixture.baseId, fixture.tableId, {
        operations: [{ kind: 'CREATE', fields: { [shortField.fieldId]: 'missing required' } }]
      }),
      'INVALID_PAYLOAD'
    )

    const integerField = await addField(engine, fixture, 'Integer', 'integer')
    const decimalField = await addField(engine, fixture, 'Decimal', 'decimal')
    const booleanField = await addField(engine, fixture, 'Boolean', 'boolean')
    const dateField = await addField(engine, fixture, 'Date', 'date')
    const datetimeField = await addField(engine, fixture, 'Datetime', 'datetime')
    const urlField = await addField(engine, fixture, 'Url', 'url')
    const emailField = await addField(engine, fixture, 'Email', 'email')
    const multiField = await addField(engine, fixture, 'Multi', 'multi_select', {
      definition: {
        type: 'multi_select',
        config: { options: SELECT_OPTIONS },
        nullable: true,
        defaultValue: null
      }
    })
    const jsonField = await addField(engine, fixture, 'Json', 'json')
    const relationField = await addField(engine, fixture, 'Relation', 'relation', {
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: fixture.tableId,
          labelFieldId: shortField.fieldId,
          onDelete: 'SET_NULL'
        },
        nullable: true,
        defaultValue: null
      }
    })
    const attachmentField = await addField(engine, fixture, 'Attachment', 'attachment')

    const control = await createRecord(engine, fixture, {
      [shortField.fieldId]: 'control target',
      [required.fieldId]: 'present'
    })
    const validPayload: Record<string, unknown> = {
      [shortField.fieldId]: 'valid',
      [required.fieldId]: 'present',
      [defaulted.fieldId]: 'draft',
      [selectDefault.fieldId]: 'open',
      [integerField.fieldId]: 7,
      [decimalField.fieldId]: 1.25,
      [booleanField.fieldId]: false,
      [dateField.fieldId]: '2026-01-02',
      [datetimeField.fieldId]: '2026-01-02T03:04:05.000Z',
      [urlField.fieldId]: 'https://example.com',
      [emailField.fieldId]: 'agent@example.com',
      [multiField.fieldId]: ['open'],
      [jsonField.fieldId]: { ok: true },
      [relationField.fieldId]: control.id,
      [attachmentField.fieldId]: [ATTACHMENT]
    }
    const validRecord = await createRecord(engine, fixture, validPayload)
    expect(validRecord.fields[integerField.fieldId]).toBe(7)
    const recordsBeforeInvalid = (
      await engine.queryRecords(fixture.baseId, fixture.tableId, {})
    ).totalCount

    const invalidCases: Array<{ fieldLabel: string; fields: Record<string, unknown> }> = [
      { fieldLabel: 'Title', fields: { [shortField.fieldId]: 42 } },
      { fieldLabel: 'Title', fields: { [shortField.fieldId]: 'x'.repeat(2_001) } },
      { fieldLabel: 'Integer', fields: { [integerField.fieldId]: '5' } },
      { fieldLabel: 'Integer', fields: { [integerField.fieldId]: 1.5 } },
      { fieldLabel: 'Decimal', fields: { [decimalField.fieldId]: 'not-a-number' } },
      { fieldLabel: 'Boolean', fields: { [booleanField.fieldId]: 1 } },
      { fieldLabel: 'Date', fields: { [dateField.fieldId]: '2026-02-30' } },
      { fieldLabel: 'Datetime', fields: { [datetimeField.fieldId]: 'yesterday' } },
      { fieldLabel: 'Url', fields: { [urlField.fieldId]: 'ftp://example.com' } },
      { fieldLabel: 'Email', fields: { [emailField.fieldId]: 'not-an-email' } },
      { fieldLabel: 'Kind', fields: { [selectDefault.fieldId]: 'missing-option' } },
      { fieldLabel: 'Multi', fields: { [multiField.fieldId]: ['open', 'missing-option'] } },
      { fieldLabel: 'Json', fields: { [jsonField.fieldId]: () => 1 } },
      { fieldLabel: 'Relation', fields: { [relationField.fieldId]: 'not a record id!' } },
      {
        fieldLabel: 'Attachment',
        fields: { [attachmentField.fieldId]: [{ attachmentId: 'att_only' }] }
      },
      { fieldLabel: 'unknown field id', fields: { fld_unknown: 'ghost' } }
    ]
    for (const invalidCase of invalidCases) {
      // Every case keeps all required fields valid so the failure targets the field under test.
      await expectInvalidPayload(
        engine.commitChangeSet(fixture.baseId, fixture.tableId, {
          operations: [
            {
              kind: 'CREATE',
              fields: { ...validPayload, ...invalidCase.fields }
            }
          ]
        }),
        invalidCase.fieldLabel
      )
    }
    expect((await engine.queryRecords(fixture.baseId, fixture.tableId, {})).totalCount).toBe(
      recordsBeforeInvalid
    )
  })
})

describe('TableEngine unique indexes and optimistic locking', () => {
  it('does not report unique conflicts for soft-deleted rows', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const codeField = await addField(engine, fixture, 'Code', 'short_text', { unique: true })

    const first = await createRecord(engine, fixture, { [codeField.fieldId]: 'same' })
    await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'DELETE', recordId: first.id }]
    })
    const second = await createRecord(engine, fixture, { [codeField.fieldId]: 'same' })

    await expectJimoCode(
      engine.commitChangeSet(fixture.baseId, fixture.tableId, {
        operations: [{ kind: 'RESTORE', recordId: first.id }]
      }),
      'UNIQUE_VIOLATION'
    )

    await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'DELETE', recordId: second.id }]
    })
    const restored = await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'RESTORE', recordId: first.id }]
    })
    expect(restored.records[0]?.deletedAt).toBeNull()

    await expectJimoCode(
      engine.commitChangeSet(fixture.baseId, fixture.tableId, {
        operations: [{ kind: 'CREATE', fields: { [codeField.fieldId]: 'same' } }]
      }),
      'UNIQUE_VIOLATION'
    )
    await engine.deleteField(fixture.baseId, fixture.tableId, codeField.fieldId)
    const snapshot = await engine.getBaseSchema(fixture.baseId)
    expect(snapshot.fieldsByTableId[fixture.tableId]).toEqual([])
    const emptyRecord = await createRecord(engine, fixture, {})
    expect(emptyRecord.fields).toEqual({})
  })

  it('rejects enabling a unique index over existing duplicate values', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const codeField = await addField(engine, fixture, 'Code', 'short_text')
    await createRecord(engine, fixture, { [codeField.fieldId]: 'dup' })
    await createRecord(engine, fixture, { [codeField.fieldId]: 'dup' })

    await expectJimoCode(
      engine.updateField({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        fieldId: codeField.fieldId,
        unique: true
      }),
      'UNIQUE_VIOLATION'
    )
    const snapshot = await engine.getBaseSchema(fixture.baseId)
    expect(firstOf(snapshot.fieldsByTableId[fixture.tableId] ?? []).unique).toBe(false)
  })

  it('uses expectedVersion as an atomic SQL predicate across connections', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const titleField = await addField(engine, fixture, 'Title', 'short_text')
    const record = await createRecord(engine, fixture, { [titleField.fieldId]: 'one' })

    const external = new SyncDatabase(engine.databasePath)
    external.run(
      `UPDATE "${toPhysicalTableName(fixture.tableId)}" SET "_version" = 2 WHERE "_id" = ?`,
      record.id
    )
    external.close()

    const error = await engine
      .commitChangeSet(fixture.baseId, fixture.tableId, {
        operations: [
          {
            kind: 'UPDATE',
            recordId: record.id,
            expectedVersion: 1,
            fields: { [titleField.fieldId]: 'stale' }
          }
        ]
      })
      .then(
        () => null,
        (reason: unknown) => reason
      )
    expect(error).toMatchObject({ code: 'VERSION_CONFLICT' })
    expect((error as { details?: { actualVersion?: number } }).details?.actualVersion).toBe(2)
    const unchanged = await engine.getRecord(fixture.baseId, fixture.tableId, record.id)
    expect(unchanged.version).toBe(2)
    expect(unchanged.fields[titleField.fieldId]).toBe('one')

    const updated = await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [
        {
          kind: 'UPDATE',
          recordId: record.id,
          expectedVersion: 2,
          fields: { [titleField.fieldId]: 'two' }
        }
      ]
    })
    expect(updated.records[0]?.version).toBe(3)
  })

  it('enforces expectedVersion on update, delete and restore', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const titleField = await addField(engine, fixture, 'Title', 'short_text')
    const created = await createRecord(engine, fixture, { [titleField.fieldId]: 'v1' })
    expect(created.version).toBe(1)

    const updated = await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [
        {
          kind: 'UPDATE',
          recordId: created.id,
          expectedVersion: 1,
          fields: { [titleField.fieldId]: 'v2' }
        }
      ]
    })
    expect(updated.records[0]?.version).toBe(2)

    await expectJimoCode(
      engine.commitChangeSet(fixture.baseId, fixture.tableId, {
        operations: [
          {
            kind: 'UPDATE',
            recordId: created.id,
            expectedVersion: 1,
            fields: { [titleField.fieldId]: 'stale' }
          }
        ]
      }),
      'VERSION_CONFLICT'
    )
    await expectJimoCode(
      engine.commitChangeSet(fixture.baseId, fixture.tableId, {
        operations: [{ kind: 'DELETE', recordId: created.id, expectedVersion: 1 }]
      }),
      'VERSION_CONFLICT'
    )

    const deleted = await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'DELETE', recordId: created.id, expectedVersion: 2 }]
    })
    expect(deleted.deletedRecordIds).toEqual([created.id])

    await expectJimoCode(
      engine.commitChangeSet(fixture.baseId, fixture.tableId, {
        operations: [{ kind: 'RESTORE', recordId: created.id, expectedVersion: 1 }]
      }),
      'VERSION_CONFLICT'
    )
    const restored = await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'RESTORE', recordId: created.id, expectedVersion: 3 }]
    })
    expect(restored.records[0]?.version).toBe(4)
  })
})

describe('TableEngine ChangeSet atomicity', () => {
  it('rolls back every row when one operation in the batch fails', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const codeField = await addField(engine, fixture, 'Code', 'short_text', { unique: true })

    await expectJimoCode(
      engine.commitChangeSet(fixture.baseId, fixture.tableId, {
        operations: [
          { kind: 'CREATE', fields: { [codeField.fieldId]: 'same' } },
          { kind: 'CREATE', fields: { [codeField.fieldId]: 'same' } }
        ]
      }),
      'UNIQUE_VIOLATION'
    )
    expect((await engine.queryRecords(fixture.baseId, fixture.tableId, {})).totalCount).toBe(0)

    await expectJimoCode(
      engine.commitChangeSet(fixture.baseId, fixture.tableId, {
        operations: [
          { kind: 'CREATE', fields: { [codeField.fieldId]: 'valid' } },
          { kind: 'UPDATE', recordId: 'rec_missing', fields: { [codeField.fieldId]: 'x' } }
        ]
      }),
      'NOT_FOUND'
    )
    expect((await engine.queryRecords(fixture.baseId, fixture.tableId, {})).totalCount).toBe(0)
  })

  it('applies create, update and delete sequentially inside one transaction', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const titleField = await addField(engine, fixture, 'Title', 'short_text')

    const response = await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [
        { kind: 'CREATE', recordId: 'rec_manual_1', fields: { [titleField.fieldId]: 'one' } },
        { kind: 'UPDATE', recordId: 'rec_manual_1', expectedVersion: 1, fields: { [titleField.fieldId]: 'two' } },
        { kind: 'DELETE', recordId: 'rec_manual_1', expectedVersion: 2 }
      ]
    })
    expect(response.records.map((record) => record.version)).toEqual([1, 2])
    expect(response.deletedRecordIds).toEqual(['rec_manual_1'])
    expect((await engine.queryRecords(fixture.baseId, fixture.tableId, {})).totalCount).toBe(0)
    expect(await engine.listTrashRecords(fixture.baseId, fixture.tableId)).toHaveLength(1)

    const tooMany = Array.from({ length: 1_001 }, () => ({
      kind: 'DELETE' as const,
      recordId: 'rec_missing'
    }))
    await expectJimoCode(
      engine.commitChangeSet(fixture.baseId, fixture.tableId, { operations: tooMany }),
      'INVALID_PAYLOAD'
    )
  })
})

describe('TableEngine Query DSL', () => {
  interface QueryFixture extends BaseTableFixture {
    name: CatalogField
    qty: CatalogField
    price: CatalogField
    active: CatalogField
    due: CatalogField
    tags: CatalogField
    note: CatalogField
  }

  async function createQueryFixture(engine: TableEngine): Promise<QueryFixture> {
    const fixture = await createBaseWithTable(engine)
    const name = await addField(engine, fixture, 'Name', 'short_text')
    const qty = await addField(engine, fixture, 'Qty', 'integer')
    const price = await addField(engine, fixture, 'Price', 'decimal')
    const active = await addField(engine, fixture, 'Active', 'boolean')
    const due = await addField(engine, fixture, 'Due', 'date')
    const tags = await addField(engine, fixture, 'Tags', 'multi_select', {
      definition: {
        type: 'multi_select',
        config: { options: SELECT_OPTIONS },
        nullable: true,
        defaultValue: null
      }
    })
    const note = await addField(engine, fixture, 'Note', 'long_text')
    await createRecord(engine, fixture, {
      [name.fieldId]: 'Alpha 100%',
      [qty.fieldId]: 10,
      [price.fieldId]: 1.5,
      [active.fieldId]: true,
      [due.fieldId]: '2026-01-01',
      [tags.fieldId]: ['open', 'done']
    })
    await createRecord(engine, fixture, {
      [name.fieldId]: 'Beta_50',
      [qty.fieldId]: 20,
      [price.fieldId]: 2.5,
      [active.fieldId]: false,
      [due.fieldId]: '2026-02-01',
      [tags.fieldId]: ['done']
    })
    await createRecord(engine, fixture, {
      [name.fieldId]: 'Gamma\\slash',
      [qty.fieldId]: 30,
      [price.fieldId]: 3.5,
      [active.fieldId]: true,
      [due.fieldId]: '2026-03-01',
      [tags.fieldId]: ['done']
    })
    return { ...fixture, name, qty, price, active, due, tags, note }
  }

  function names(
    engine: TableEngine,
    fixture: QueryFixture,
    request: RecordQueryRequest
  ): Promise<string[]> {
    return queryNames(engine, fixture, fixture.name.fieldId, {
      sorts: [{ fieldId: fixture.qty.fieldId, direction: 'ASC' }],
      ...request
    })
  }

  it('supports all eleven operators, boolean composition and keyword search', async () => {
    const engine = createEngine()
    const fixture = await createQueryFixture(engine)

    expect(await names(engine, fixture, { filter: filter(fixture.qty.fieldId, 'EQ', integerValue(20)) })).toEqual(['Beta_50'])
    expect(await names(engine, fixture, { filter: filter(fixture.qty.fieldId, 'NE', integerValue(20)) })).toEqual(['Alpha 100%', 'Gamma\\slash'])
    expect(await names(engine, fixture, { filter: filter(fixture.qty.fieldId, 'LT', integerValue(20)) })).toEqual(['Alpha 100%'])
    expect(await names(engine, fixture, { filter: filter(fixture.qty.fieldId, 'LTE', integerValue(20)) })).toEqual(['Alpha 100%', 'Beta_50'])
    expect(await names(engine, fixture, { filter: filter(fixture.qty.fieldId, 'GT', integerValue(20)) })).toEqual(['Gamma\\slash'])
    expect(await names(engine, fixture, { filter: filter(fixture.qty.fieldId, 'GTE', integerValue(20)) })).toEqual(['Beta_50', 'Gamma\\slash'])

    expect(
      await names(engine, fixture, { filter: filter(fixture.note.fieldId, 'IS_NULL') })
    ).toHaveLength(3)
    expect(
      await names(engine, fixture, { filter: filter(fixture.note.fieldId, 'IS_NOT_NULL') })
    ).toEqual([])

    expect(
      await names(engine, fixture, {
        filter: filter(fixture.name.fieldId, 'CONTAINS', stringValue('100%'))
      })
    ).toEqual(['Alpha 100%'])
    expect(
      await names(engine, fixture, {
        filter: filter(fixture.name.fieldId, 'CONTAINS', stringValue('Beta_'))
      })
    ).toEqual(['Beta_50'])
    expect(
      await names(engine, fixture, {
        filter: filter(fixture.name.fieldId, 'CONTAINS', stringValue('\\slash'))
      })
    ).toEqual(['Gamma\\slash'])
    expect(
      await names(engine, fixture, {
        filter: filter(fixture.name.fieldId, 'STARTS_WITH', stringValue('Al'))
      })
    ).toEqual(['Alpha 100%'])
    expect(
      await names(engine, fixture, {
        filter: filter(fixture.name.fieldId, 'ENDS_WITH', stringValue('slash'))
      })
    ).toEqual(['Gamma\\slash'])
    expect(
      await names(engine, fixture, {
        filter: filter(fixture.tags.fieldId, 'CONTAINS', stringValue('open'))
      })
    ).toEqual(['Alpha 100%'])
    expect(
      await names(engine, fixture, {
        filter: filter(fixture.tags.fieldId, 'CONTAINS', {
          type: 'STRING_ARRAY',
          value: ['open']
        })
      })
    ).toEqual(['Alpha 100%'])

    expect(
      await names(engine, fixture, {
        filter: {
          kind: 'and',
          children: [
            filter(fixture.active.fieldId, 'EQ', booleanValue(true)),
            filter(fixture.tags.fieldId, 'CONTAINS', stringValue('done'))
          ]
        }
      })
    ).toEqual(['Alpha 100%', 'Gamma\\slash'])
    expect(
      await names(engine, fixture, {
        filter: {
          kind: 'or',
          children: [
            filter(fixture.name.fieldId, 'STARTS_WITH', stringValue('Al')),
            filter(fixture.name.fieldId, 'STARTS_WITH', stringValue('Ga'))
          ]
        }
      })
    ).toEqual(['Alpha 100%', 'Gamma\\slash'])
    expect(await names(engine, fixture, { filter: { kind: 'matchAll' } })).toHaveLength(3)

    expect(await names(engine, fixture, { searchKeyword: 'gamma' })).toEqual(['Gamma\\slash'])
    expect(await names(engine, fixture, { searchKeyword: '100%' })).toEqual(['Alpha 100%'])
    expect(await names(engine, fixture, { searchKeyword: '_' })).toEqual(['Beta_50'])
    expect(await names(engine, fixture, { searchKeyword: 'done' })).toEqual(['Alpha 100%', 'Beta_50', 'Gamma\\slash'])
  })

  it('supports sorting, pagination, grouping and enforces DSL limits', async () => {
    const engine = createEngine()
    const fixture = await createQueryFixture(engine)

    const page = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      sorts: [{ fieldId: fixture.qty.fieldId, direction: 'DESC' }],
      limit: 2,
      offset: 1
    })
    expect(page.records.map((record) => record.fields[fixture.qty.fieldId])).toEqual([20, 10])
    expect(page.totalCount).toBe(3)
    expect(page.limit).toBe(2)
    expect(page.offset).toBe(1)
    expect(page.hasMore).toBe(false)

    const grouped = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      groups: [{ fieldId: fixture.active.fieldId, direction: 'DESC' }]
    })
    expect(grouped.groupBuckets).toEqual([
      { groupValue: true, count: 2 },
      { groupValue: false, count: 1 }
    ])

    const twoGroups = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      groups: [
        { fieldId: fixture.active.fieldId, direction: 'ASC' },
        { fieldId: fixture.qty.fieldId, direction: 'ASC' }
      ]
    })
    expect(twoGroups.groupBuckets).toHaveLength(3)
    expect(twoGroups.groupBuckets?.[0]?.groupValue).toEqual([false, 20])

    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, { limit: 501 }),
      'INVALID_QUERY'
    )
    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, { limit: 0 }),
      'INVALID_QUERY'
    )
    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, { offset: -1 }),
      'INVALID_QUERY'
    )
    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        filter: {
          kind: 'and',
          children: Array.from({ length: 51 }, () => ({ kind: 'matchAll' as const }))
        }
      }),
      'INVALID_QUERY'
    )
    let deep: QueryFilterNode = { kind: 'matchAll' }
    for (let level = 0; level < 9; level += 1) {
      deep = { kind: 'and', children: [deep] }
    }
    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, { filter: deep }),
      'INVALID_QUERY'
    )
    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        sorts: Array.from({ length: 6 }, () => ({
          fieldId: fixture.qty.fieldId,
          direction: 'ASC' as const
        }))
      }),
      'INVALID_QUERY'
    )
    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        groups: Array.from({ length: 4 }, () => ({
          fieldId: fixture.qty.fieldId,
          direction: 'ASC' as const
        }))
      }),
      'INVALID_QUERY'
    )
    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        filter: filter('fld_unknown', 'EQ', stringValue('x'))
      }),
      'INVALID_QUERY'
    )
    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        filter: filter(fixture.qty.fieldId, 'CONTAINS', integerValue(1))
      }),
      'INVALID_QUERY'
    )
    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        filter: { kind: 'predicate', fieldId: fixture.qty.fieldId, operator: 'EQ' }
      }),
      'INVALID_QUERY'
    )
    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        filter: filter(fixture.qty.fieldId, 'EQ', { type: 'INTEGER', value: null })
      }),
      'INVALID_QUERY'
    )
  })


  it('orders records contiguously by the group tuple before user sorts', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const team = await addField(engine, fixture, 'Team', 'single_select', {
      definition: {
        type: 'single_select',
        config: {
          options: [
            { key: 'alpha', label: 'Alpha', color: 'blue' },
            { key: 'beta', label: 'Beta', color: 'green' }
          ]
        },
        nullable: true,
        defaultValue: null
      }
    })
    const stage = await addField(engine, fixture, 'Stage', 'short_text')
    const name = await addField(engine, fixture, 'Name', 'short_text')
    const score = await addField(engine, fixture, 'Score', 'integer')
    const rows: Array<[string, string, string, number]> = [
      ['beta', 'x', 'b1', 5],
      ['alpha', 'x', 'a3', 30],
      ['beta', 'y', 'b3', 15],
      ['alpha', 'x', 'a1', 10],
      ['beta', 'x', 'b2', 25],
      ['alpha', 'y', 'a2', 20]
    ]
    for (const [teamKey, stageValue, nameValue, scoreValue] of rows) {
      await createRecord(engine, fixture, {
        [team.fieldId]: teamKey,
        [stage.fieldId]: stageValue,
        [name.fieldId]: nameValue,
        [score.fieldId]: scoreValue
      })
    }

    const grouped = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      groups: [
        { fieldId: team.fieldId, direction: 'ASC' },
        { fieldId: stage.fieldId, direction: 'ASC' }
      ],
      // A conflicting sort on a grouped field must not break tuple contiguity.
      sorts: [
        { fieldId: team.fieldId, direction: 'DESC' },
        { fieldId: score.fieldId, direction: 'DESC' }
      ]
    })

    expect(grouped.records.map((record) => record.fields[name.fieldId])).toEqual([
      'a3',
      'a1',
      'a2',
      'b2',
      'b1',
      'b3'
    ])
    expect(grouped.records.map((record) => record.fields[score.fieldId])).toEqual([
      30, 10, 20, 25, 5, 15
    ])
    expect(grouped.groupBuckets).toEqual([
      { groupValue: ['alpha', 'x'], count: 2 },
      { groupValue: ['alpha', 'y'], count: 1 },
      { groupValue: ['beta', 'x'], count: 2 },
      { groupValue: ['beta', 'y'], count: 1 }
    ])
  })

  it('reads records correctly after DDL adds and drops physical columns', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const firstField = await addField(engine, fixture, 'First', 'short_text')
    const secondField = await addField(engine, fixture, 'Second', 'short_text')
    const record = await createRecord(engine, fixture, {
      [firstField.fieldId]: 'one',
      [secondField.fieldId]: 'two'
    })
    expect((await engine.getRecord(fixture.baseId, fixture.tableId, record.id)).fields).toEqual({
      [firstField.fieldId]: 'one',
      [secondField.fieldId]: 'two'
    })

    await engine.deleteField(fixture.baseId, fixture.tableId, secondField.fieldId)
    expect((await engine.getRecord(fixture.baseId, fixture.tableId, record.id)).fields).toEqual({
      [firstField.fieldId]: 'one'
    })
    await expectJimoCode(
      engine.commitChangeSet(fixture.baseId, fixture.tableId, {
        operations: [
          { kind: 'CREATE', fields: { [secondField.fieldId]: 'stale', [firstField.fieldId]: 'three' } }
        ]
      }),
      'INVALID_PAYLOAD'
    )

    const thirdField = await addField(engine, fixture, 'Third', 'integer')
    expect((await engine.getRecord(fixture.baseId, fixture.tableId, record.id)).fields[thirdField.fieldId]).toBeNull()
    await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [
        {
          kind: 'UPDATE',
          recordId: record.id,
          fields: { [thirdField.fieldId]: 7 }
        }
      ]
    })
    const response = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      filter: filter(thirdField.fieldId, 'GTE', integerValue(7))
    })
    expect(response.records).toHaveLength(1)
    expect(response.records[0]?.fields[thirdField.fieldId]).toBe(7)
  })

  it('caps STARTS_WITH lookup prefixes for 60,000-character unique long_text values', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine, 'Long text', 'Long text table')
    const longField = await addField(engine, fixture, 'Long unique', 'long_text', {
      unique: true
    })
    const longValue = '长'.repeat(60_000)
    await createRecord(engine, fixture, { [longField.fieldId]: longValue })
    // Mirrors capLikeLookupPrefix's 16,000 escaped-UTF-8-byte budget (5,333 three-byte chars).
    const lookupPrefix = longValue.slice(0, 5_333)
    expect(lookupPrefix.length).toBeLessThan(longValue.length)
    expect(new TextEncoder().encode(`${lookupPrefix}%`).length).toBeLessThanOrEqual(16_000)
    const response = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      filter: filter(longField.fieldId, 'STARTS_WITH', stringValue(lookupPrefix))
    })
    expect(response.records).toHaveLength(1)
    expect(response.records[0]?.fields[longField.fieldId]).toBe(longValue)
  })
})

describe('TableEngine relations', () => {
  it('expands relation labels and protects RESTRICT targets', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Relations' })
    const targetTable = await engine.createTable({
      baseId: base.baseId,
      displayName: 'Targets',
      initialFields: [{ displayName: 'Label', fieldType: 'short_text' }]
    })
    const targetSnapshot = await engine.getBaseSchema(base.baseId)
    const labelField = firstOf(targetSnapshot.fieldsByTableId[targetTable.tableId] ?? [])
    const targetA = await engine.commitChangeSet(base.baseId, targetTable.tableId, {
      operations: [{ kind: 'CREATE', fields: { [labelField.fieldId]: 'First target' } }]
    })
    const targetB = await engine.commitChangeSet(base.baseId, targetTable.tableId, {
      operations: [{ kind: 'CREATE', fields: { [labelField.fieldId]: 'Second target' } }]
    })
    const recordA = firstOf(targetA.records)
    const recordB = firstOf(targetB.records)

    const sourceTable = await engine.createTable({
      baseId: base.baseId,
      displayName: 'Sources',
      initialFields: [{ displayName: 'Title', fieldType: 'short_text' }]
    })
    const sourceSnapshot = await engine.getBaseSchema(base.baseId)
    const sourceFields = sourceSnapshot.fieldsByTableId[sourceTable.tableId] ?? []
    const titleField = firstOf(sourceFields)
    const relationField = await engine.createField({
      baseId: base.baseId,
      tableId: sourceTable.tableId,
      displayName: 'Target',
      fieldType: 'relation',
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: targetTable.tableId,
          labelFieldId: labelField.fieldId,
          onDelete: 'RESTRICT'
        },
        nullable: true,
        defaultValue: null
      }
    })

    const source = await engine.commitChangeSet(base.baseId, sourceTable.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: { [titleField.fieldId]: 'Source one', [relationField.fieldId]: recordA.id }
        }
      ]
    })
    const expanded = await engine.queryRecords(base.baseId, sourceTable.tableId, {
      expands: [{ fieldId: relationField.fieldId }]
    })
    expect(firstOf(expanded.records).expandedRelations?.[relationField.fieldId]).toEqual([
      { recordId: recordA.id, label: 'First target', deleted: false }
    ])

    await expectJimoCode(
      engine.commitChangeSet(base.baseId, targetTable.tableId, {
        operations: [{ kind: 'DELETE', recordId: recordA.id }]
      }),
      'RELATION_RESTRICTED'
    )
    await expectJimoCode(
      engine.purgeRecord(base.baseId, targetTable.tableId, recordA.id),
      'RELATION_RESTRICTED'
    )

    await engine.commitChangeSet(base.baseId, sourceTable.tableId, {
      operations: [{ kind: 'DELETE', recordId: firstOf(source.records).id }]
    })
    const deletedTarget = await engine.commitChangeSet(base.baseId, targetTable.tableId, {
      operations: [{ kind: 'DELETE', recordId: recordA.id }]
    })
    expect(deletedTarget.deletedRecordIds).toEqual([recordA.id])
    expect(recordB.id).not.toBe(recordA.id)
  })

  it('supports multiple relations and SET_NULL cleanup', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Multiple' })
    const targetTable = await engine.createTable({
      baseId: base.baseId,
      displayName: 'Targets',
      initialFields: [{ displayName: 'Label', fieldType: 'short_text' }]
    })
    const labelField = firstOf(
      (await engine.getBaseSchema(base.baseId)).fieldsByTableId[targetTable.tableId] ?? []
    )
    const firstTarget = firstOf(
      (
        await engine.commitChangeSet(base.baseId, targetTable.tableId, {
          operations: [{ kind: 'CREATE', fields: { [labelField.fieldId]: 'One' } }]
        })
      ).records
    )
    const secondTarget = firstOf(
      (
        await engine.commitChangeSet(base.baseId, targetTable.tableId, {
          operations: [{ kind: 'CREATE', fields: { [labelField.fieldId]: 'Two' } }]
        })
      ).records
    )

    const sourceTable = await engine.createTable({
      baseId: base.baseId,
      displayName: 'Sources',
      initialFields: [{ displayName: 'Title', fieldType: 'short_text' }]
    })
    const titleField = firstOf(
      (await engine.getBaseSchema(base.baseId)).fieldsByTableId[sourceTable.tableId] ?? []
    )
    const multiRelation = await engine.createField({
      baseId: base.baseId,
      tableId: sourceTable.tableId,
      displayName: 'Targets',
      fieldType: 'relation',
      definition: {
        type: 'relation',
        config: {
          cardinality: 'MULTIPLE',
          targetTableId: targetTable.tableId,
          labelFieldId: labelField.fieldId,
          onDelete: 'RESTRICT'
        },
        nullable: true,
        defaultValue: null
      }
    })
    await engine.commitChangeSet(base.baseId, sourceTable.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: {
            [titleField.fieldId]: 'Links both',
            [multiRelation.fieldId]: [firstTarget.id, secondTarget.id]
          }
        }
      ]
    })
    const expanded = await engine.queryRecords(base.baseId, sourceTable.tableId, {
      expands: [{ fieldId: multiRelation.fieldId }]
    })
    expect(firstOf(expanded.records).expandedRelations?.[multiRelation.fieldId]).toHaveLength(2)
    await expectJimoCode(
      engine.commitChangeSet(base.baseId, targetTable.tableId, {
        operations: [{ kind: 'DELETE', recordId: secondTarget.id }]
      }),
      'RELATION_RESTRICTED'
    )

    const setNullBase = await engine.createBase({ displayName: 'Set null' })
    const setNullTarget = await engine.createTable({
      baseId: setNullBase.baseId,
      displayName: 'Targets',
      initialFields: [{ displayName: 'Label', fieldType: 'short_text' }]
    })
    const setNullLabel = firstOf(
      (await engine.getBaseSchema(setNullBase.baseId)).fieldsByTableId[setNullTarget.tableId] ?? []
    )
    const setNullRecord = firstOf(
      (
        await engine.commitChangeSet(setNullBase.baseId, setNullTarget.tableId, {
          operations: [{ kind: 'CREATE', fields: { [setNullLabel.fieldId]: 'Clear me' } }]
        })
      ).records
    )
    const setNullSource = await engine.createTable({
      baseId: setNullBase.baseId,
      displayName: 'Sources',
      initialFields: [{ displayName: 'Title', fieldType: 'short_text' }]
    })
    const setNullTitle = firstOf(
      (await engine.getBaseSchema(setNullBase.baseId)).fieldsByTableId[setNullSource.tableId] ?? []
    )
    const setNullRelation = await engine.createField({
      baseId: setNullBase.baseId,
      tableId: setNullSource.tableId,
      displayName: 'Target',
      fieldType: 'relation',
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: setNullTarget.tableId,
          labelFieldId: setNullLabel.fieldId,
          onDelete: 'SET_NULL'
        },
        nullable: true,
        defaultValue: null
      }
    })
    await engine.commitChangeSet(setNullBase.baseId, setNullSource.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: {
            [setNullTitle.fieldId]: 'Referrer',
            [setNullRelation.fieldId]: setNullRecord.id
          }
        }
      ]
    })
    await engine.commitChangeSet(setNullBase.baseId, setNullTarget.tableId, {
      operations: [{ kind: 'DELETE', recordId: setNullRecord.id }]
    })
    const referrer = await engine.queryRecords(setNullBase.baseId, setNullSource.tableId, {
      expands: [{ fieldId: setNullRelation.fieldId }]
    })
    expect(firstOf(referrer.records).fields[setNullRelation.fieldId]).toBeNull()
    expect(firstOf(referrer.records).expandedRelations?.[setNullRelation.fieldId]).toEqual([])
  })
})

describe('TableEngine named views and trash', () => {
  it('saves views with a single default and deletes them', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const field = await addField(engine, fixture, 'Title', 'short_text')
    const config = {
      filter: { kind: 'matchAll' as const },
      sorts: [{ fieldId: field.fieldId, direction: 'ASC' as const }],
      hiddenFieldIds: [],
      columnWidths: { [field.fieldId]: 240 },
      density: 'compact' as const
    }

    const firstView = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'All rows',
      isDefault: true,
      config
    })
    expect(firstView.isDefault).toBe(true)
    const secondView = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Also default',
      isDefault: true,
      config
    })
    let views = await engine.listViews(fixture.baseId, fixture.tableId)
    expect(views).toHaveLength(2)
    expect(views.find((view) => view.viewId === firstView.viewId)?.isDefault).toBe(false)
    expect(views.find((view) => view.viewId === secondView.viewId)?.isDefault).toBe(true)

    const promoted = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      viewId: firstView.viewId,
      displayName: 'All rows renamed',
      isDefault: true,
      config
    })
    expect(promoted.isDefault).toBe(true)
    expect(promoted.displayName).toBe('All rows renamed')
    views = await engine.listViews(fixture.baseId, fixture.tableId)
    expect(views.filter((view) => view.isDefault)).toHaveLength(1)

    const preserved = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      viewId: firstView.viewId,
      displayName: 'All rows again',
      config
    })
    expect(preserved.isDefault).toBe(true)

    await engine.deleteView(fixture.baseId, fixture.tableId, secondView.viewId)
    expect(await engine.listViews(fixture.baseId, fixture.tableId)).toHaveLength(1)
    await expectJimoCode(
      engine.deleteView(fixture.baseId, fixture.tableId, secondView.viewId),
      'NOT_FOUND'
    )
    await expectJimoCode(
      engine.saveView({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Broken',
        config: { ...config, filter: { kind: 'bogus' } as never }
      }),
      'INVALID_PAYLOAD'
    )
  })

  it('persists a view-owned fieldOrder and rejects malformed column orders', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const first = await addField(engine, fixture, 'First', 'short_text')
    const second = await addField(engine, fixture, 'Second', 'short_text')
    const baseConfig = {
      filter: { kind: 'matchAll' as const },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }

    const saved = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Custom order',
      config: { ...baseConfig, fieldOrder: [second.fieldId, first.fieldId] }
    })
    expect(saved.config.fieldOrder).toEqual([second.fieldId, first.fieldId])

    const listed = await engine.listViews(fixture.baseId, fixture.tableId)
    expect(listed[0]?.config.fieldOrder).toEqual([second.fieldId, first.fieldId])

    const invalidOrders: unknown[] = [
      [first.fieldId, first.fieldId],
      [''],
      ['   '],
      ['__proto__'],
      ['constructor'],
      ['prototype'],
      Array.from({ length: MAX_VIEW_FIELD_ORDER + 1 }, (_, index) => `fld_cap_${index}`),
      'not-an-array'
    ]
    for (const fieldOrder of invalidOrders) {
      await expect(
        engine.saveView({
          baseId: fixture.baseId,
          tableId: fixture.tableId,
          displayName: 'Invalid order',
          config: { ...baseConfig, fieldOrder: fieldOrder as string[] }
        })
      ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    }
  })

  it('lists trash entries, restores records and empties the base trash', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const titleField = await addField(engine, fixture, 'Title', 'short_text')
    const first = await createRecord(engine, fixture, { [titleField.fieldId]: 'First' })
    const second = await createRecord(engine, fixture, { [titleField.fieldId]: 'Second' })

    await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'DELETE', recordId: first.id }]
    })
    const trashed = await engine.listTrashRecords(fixture.baseId, fixture.tableId)
    expect(trashed).toHaveLength(1)
    expect(trashed[0]?.recordId).toBe(first.id)
    expect(trashed[0]?.fields[titleField.fieldId]).toBe('First')

    const restored = await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'RESTORE', recordId: first.id }]
    })
    expect(restored.records[0]?.deletedAt).toBeNull()

    await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'DELETE', recordId: first.id }]
    })
    await engine.purgeRecord(fixture.baseId, fixture.tableId, first.id)
    expect(await engine.listTrashRecords(fixture.baseId, fixture.tableId)).toEqual([])

    await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'DELETE', recordId: second.id }]
    })
    await engine.softDeleteTable(fixture.baseId, fixture.tableId)
    expect(await engine.listTrashTables(fixture.baseId)).toHaveLength(1)

    const emptied = await engine.emptyBaseTrash(fixture.baseId)
    expect(emptied.purgedTables).toBe(1)
    expect(emptied.purgedRecords).toBe(0)
    expect(await engine.listTrashTables(fixture.baseId)).toEqual([])
    expect((await engine.getBaseSchema(fixture.baseId)).tables).toEqual([])

    const secondFixture = await createBaseWithTable(engine, 'Second base', 'Second table')
    const secondTitle = await addField(engine, secondFixture, 'Title', 'short_text')
    const third = await createRecord(engine, secondFixture, { [secondTitle.fieldId]: 'Third' })
    await engine.commitChangeSet(secondFixture.baseId, secondFixture.tableId, {
      operations: [{ kind: 'DELETE', recordId: third.id }]
    })
    const secondEmpty = await engine.emptyBaseTrash(secondFixture.baseId)
    expect(secondEmpty.purgedTables).toBe(0)
    expect(secondEmpty.purgedRecords).toBe(1)
    expect(await engine.listTrashRecords(secondFixture.baseId)).toEqual([])
  })
})

describe('TableEngine backup safety regressions', () => {
  it('keeps the original workspace when the backup catalog version is unsupported', async () => {
    const directory = createTempDirectory()
    const original = createEngine(join(directory, 'original.sqlite'))
    const base = await original.createBase({ displayName: 'SURVIVOR' })
    const table = await original.createTable({ baseId: base.baseId, displayName: 'Data' })
    const fixture: BaseTableFixture = { baseId: base.baseId, tableId: table.tableId }
    const titleField = await addField(original, fixture, 'Title', 'short_text')
    const record = await createRecord(original, fixture, { [titleField.fieldId]: 'kept' })

    const newer = createEngine(join(directory, 'newer.sqlite'))
    await newer.createBase({ displayName: 'NEWER' })
    newer.database.run(
      "UPDATE jt_meta SET meta_value = '999' WHERE meta_key = 'catalog_schema_version'"
    )

    await expectJimoCode(original.importBackup(join(directory, 'newer.sqlite')), 'STORAGE_ERROR')
    expect((await original.listBases()).map((item) => item.displayName)).toEqual(['SURVIVOR'])
    expect(
      (await original.getRecord(base.baseId, table.tableId, record.id)).fields[titleField.fieldId]
    ).toBe('kept')
    await original.createBase({ displayName: 'AFTER_FAILURE' })
    expect(await original.listBases()).toHaveLength(2)
    expect(readdirSync(directory).filter((name) => name.includes('.import-staging-'))).toEqual([])
  })

  it('imports a consistent snapshot from a live WAL source', async () => {
    const directory = createTempDirectory()
    const source = createEngine(join(directory, 'source.sqlite'))
    const sourceBase = await source.createBase({ displayName: 'WAL_ONLY' })
    const sourceTable = await source.createTable({
      baseId: sourceBase.baseId,
      displayName: 'Rows'
    })
    const sourceFixture: BaseTableFixture = {
      baseId: sourceBase.baseId,
      tableId: sourceTable.tableId
    }
    const titleField = await addField(source, sourceFixture, 'Title', 'short_text')
    const record = await createRecord(source, sourceFixture, {
      [titleField.fieldId]: 'from-wal'
    })

    const target = createEngine(join(directory, 'target.sqlite'))
    await target.createBase({ displayName: 'OLD' })
    const result = await target.importBackup(join(directory, 'source.sqlite'))
    expect(result.restoredBasesCount).toBe(1)
    expect((await target.listBases()).map((item) => item.displayName)).toEqual(['WAL_ONLY'])
    expect(
      (
        await target.getRecord(sourceBase.baseId, sourceTable.tableId, record.id)
      ).fields[titleField.fieldId]
    ).toBe('from-wal')
    expect(await source.listBases()).toHaveLength(1)

    await source.createBase({ displayName: 'SOURCE_STILL_OPEN' })
    await target.createBase({ displayName: 'TARGET_WRITABLE' })
    expect(readdirSync(directory).filter((name) => name.includes('.import-staging-'))).toEqual([])
  })

  it('preserves the live workspace when a backup lacks catalog structure', async () => {
    const directory = createTempDirectory()
    const engine = createEngine(join(directory, 'target.sqlite'))
    await engine.createBase({ displayName: 'SURVIVOR' })

    const invalidPath = join(directory, 'structure.sqlite')
    const raw = new SyncDatabase(invalidPath)
    raw.exec('CREATE TABLE jt_bases (base_id TEXT PRIMARY KEY)')
    raw.close()

    await expectJimoCode(engine.importBackup(invalidPath), 'IMPORT_INVALID')
    expect((await engine.listBases()).map((item) => item.displayName)).toEqual(['SURVIVOR'])
    await engine.createBase({ displayName: 'STILL_WRITABLE' })
    expect(await engine.listBases()).toHaveLength(2)
  })
})

describe('TableEngine relation integrity regressions', () => {
  it('rejects missing or deleted relation targets and supports same-batch references', async () => {
    const engine = createEngine()
    const fx = await createRelationFixture(engine, 'RESTRICT')
    await expectJimoCode(
      engine.commitChangeSet(fx.baseId, fx.tableId, {
        operations: [
          {
            kind: 'CREATE',
            fields: { [fx.titleField.fieldId]: 'bad', [fx.relationField.fieldId]: 'rec_missing' }
          }
        ]
      }),
      'INVALID_PAYLOAD'
    )
    expect((await engine.queryRecords(fx.baseId, fx.tableId, {})).totalCount).toBe(0)

    const deletedTarget = await createRecord(engine, fx.target, {
      [fx.labelField.fieldId]: 'Deleted target'
    })
    await engine.commitChangeSet(fx.target.baseId, fx.target.tableId, {
      operations: [{ kind: 'DELETE', recordId: deletedTarget.id }]
    })
    await expectJimoCode(
      engine.commitChangeSet(fx.baseId, fx.tableId, {
        operations: [
          {
            kind: 'CREATE',
            fields: {
              [fx.titleField.fieldId]: 'deleted-target',
              [fx.relationField.fieldId]: deletedTarget.id
            }
          }
        ]
      }),
      'INVALID_PAYLOAD'
    )

    const multiFx = await createRelationFixture(engine, 'SET_NULL', 'MULTIPLE')
    const liveTarget = await createRecord(engine, multiFx.target, {
      [multiFx.labelField.fieldId]: 'Live target'
    })
    await expectJimoCode(
      engine.commitChangeSet(multiFx.baseId, multiFx.tableId, {
        operations: [
          {
            kind: 'CREATE',
            fields: {
              [multiFx.titleField.fieldId]: 'partial',
              [multiFx.relationField.fieldId]: [liveTarget.id, 'rec_missing']
            }
          }
        ]
      }),
      'INVALID_PAYLOAD'
    )
    expect((await engine.queryRecords(multiFx.baseId, multiFx.tableId, {})).totalCount).toBe(0)

    const selfBase = await engine.createBase({ displayName: 'Self relation' })
    const selfTable = await engine.createTable({
      baseId: selfBase.baseId,
      displayName: 'Nodes'
    })
    const selfFixture: BaseTableFixture = { baseId: selfBase.baseId, tableId: selfTable.tableId }
    const selfLabel = await addField(engine, selfFixture, 'Label', 'short_text')
    const selfRelation = await addField(engine, selfFixture, 'Parent', 'relation', {
      definition: relationDefinition(selfTable.tableId, selfLabel.fieldId, 'SET_NULL')
    })
    const batch = await engine.commitChangeSet(selfBase.baseId, selfTable.tableId, {
      operations: [
        { kind: 'CREATE', recordId: 'rec_parent', fields: { [selfLabel.fieldId]: 'Parent' } },
        {
          kind: 'CREATE',
          recordId: 'rec_child',
          fields: { [selfLabel.fieldId]: 'Child', [selfRelation.fieldId]: 'rec_parent' }
        }
      ]
    })
    expect(batch.records).toHaveLength(2)
    expect(batch.records[1]?.fields[selfRelation.fieldId]).toBe('rec_parent')
  })

  it('rejects SET_NULL relations that are not nullable', async () => {
    const engine = createEngine()
    const fx = await createRelationFixture(engine, 'RESTRICT')
    await expectJimoCode(
      engine.createField({
        baseId: fx.baseId,
        tableId: fx.tableId,
        displayName: 'Invalid null relation',
        fieldType: 'relation',
        definition: {
          type: 'relation',
          config: {
            cardinality: 'SINGLE',
            targetTableId: fx.target.tableId,
            labelFieldId: fx.labelField.fieldId,
            onDelete: 'SET_NULL'
          },
          nullable: false,
          defaultValue: null
        }
      }),
      'INVALID_SCHEMA'
    )
    const valid = await engine.createField({
      baseId: fx.baseId,
      tableId: fx.tableId,
      displayName: 'Nullable set null',
      fieldType: 'relation',
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: fx.target.tableId,
          labelFieldId: fx.labelField.fieldId,
          onDelete: 'SET_NULL'
        },
        nullable: true,
        defaultValue: null
      }
    })
    await expectJimoCode(
      engine.updateField({
        baseId: fx.baseId,
        tableId: fx.tableId,
        fieldId: valid.fieldId,
        definition: {
          type: 'relation',
          config: {
            cardinality: 'SINGLE',
            targetTableId: fx.target.tableId,
            labelFieldId: fx.labelField.fieldId,
            onDelete: 'SET_NULL'
          },
          nullable: false,
          defaultValue: null
        }
      }),
      'INVALID_SCHEMA'
    )
    const snapshot = await engine.getBaseSchema(fx.baseId)
    const stored = firstOf(
      (snapshot.fieldsByTableId[fx.tableId] ?? []).filter(
        (field) => field.fieldId === valid.fieldId
      )
    )
    expect(stored.definition.type === 'relation' ? stored.definition.nullable : null).toBe(true)
  })

  it('blocks deleting label fields and tables that inbound relations depend on', async () => {
    const engine = createEngine()
    const fx = await createRelationFixture(engine, 'RESTRICT')
    await expectJimoCode(
      engine.deleteField(fx.target.baseId, fx.target.tableId, fx.labelField.fieldId),
      'RELATION_RESTRICTED'
    )
    await expectJimoCode(
      engine.softDeleteTable(fx.target.baseId, fx.target.tableId),
      'RELATION_RESTRICTED'
    )
    await expectJimoCode(
      engine.purgeTable(fx.target.baseId, fx.target.tableId),
      'RELATION_RESTRICTED'
    )

    await engine.softDeleteTable(fx.baseId, fx.tableId)
    await expectJimoCode(
      engine.deleteField(fx.target.baseId, fx.target.tableId, fx.labelField.fieldId),
      'RELATION_RESTRICTED'
    )
    await engine.restoreTable(fx.baseId, fx.tableId)

    await engine.deleteField(fx.baseId, fx.tableId, fx.relationField.fieldId)
    await engine.deleteField(fx.target.baseId, fx.target.tableId, fx.labelField.fieldId)
    expect(await engine.catalog.listFields(fx.target.tableId)).toEqual([])
  })

  it('purges trashed relation tables in dependency order', async () => {
    const engine = createEngine()
    const fx = await createRelationFixture(engine, 'RESTRICT')
    await engine.softDeleteTable(fx.baseId, fx.tableId)
    await engine.softDeleteTable(fx.target.baseId, fx.target.tableId)
    await expectJimoCode(
      engine.purgeTable(fx.target.baseId, fx.target.tableId),
      'RELATION_RESTRICTED'
    )
    const emptied = await engine.emptyBaseTrash(fx.baseId)
    expect(emptied.purgedTables).toBe(2)
    expect((await engine.getBaseSchema(fx.baseId)).tables).toEqual([])
  })

  it('rejects restoring a record whose RESTRICT target was purged', async () => {
    const engine = createEngine()
    const fx = await createRelationFixture(engine, 'RESTRICT')
    const target = await createRecord(engine, fx.target, { [fx.labelField.fieldId]: 'Target' })
    const source = await createRecord(engine, fx, {
      [fx.titleField.fieldId]: 'Source',
      [fx.relationField.fieldId]: target.id
    })
    await engine.commitChangeSet(fx.baseId, fx.tableId, {
      operations: [{ kind: 'DELETE', recordId: source.id }]
    })
    await engine.purgeRecord(fx.target.baseId, fx.target.tableId, target.id)
    await expectJimoCode(
      engine.commitChangeSet(fx.baseId, fx.tableId, {
        operations: [{ kind: 'RESTORE', recordId: source.id }]
      }),
      'RELATION_RESTRICTED'
    )
    expect(await engine.listTrashRecords(fx.baseId, fx.tableId)).toHaveLength(1)
  })

  it('keeps a self-reference when restoring the same record', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Self restore' })
    const table = await engine.createTable({ baseId: base.baseId, displayName: 'Nodes' })
    const fixture: BaseTableFixture = { baseId: base.baseId, tableId: table.tableId }
    const label = await addField(engine, fixture, 'Label', 'short_text')
    const relation = await addField(engine, fixture, 'Self', 'relation', {
      definition: relationDefinition(table.tableId, label.fieldId, 'RESTRICT')
    })
    const record = await createRecord(engine, fixture, { [label.fieldId]: 'Self' })
    await engine.commitChangeSet(base.baseId, table.tableId, {
      operations: [
        {
          kind: 'UPDATE',
          recordId: record.id,
          expectedVersion: 1,
          fields: { [relation.fieldId]: record.id }
        }
      ]
    })
    await engine.commitChangeSet(base.baseId, table.tableId, {
      operations: [{ kind: 'DELETE', recordId: record.id }]
    })
    const restored = await engine.commitChangeSet(base.baseId, table.tableId, {
      operations: [{ kind: 'RESTORE', recordId: record.id }]
    })
    expect(restored.records[0]?.fields[relation.fieldId]).toBe(record.id)
  })

  it('strips invalid SET_NULL references for SINGLE and MULTIPLE restores', async () => {
    const engine = createEngine()
    const single = await createRelationFixture(engine, 'SET_NULL', 'SINGLE')
    const singleTarget = await createRecord(engine, single.target, {
      [single.labelField.fieldId]: 'Single target'
    })
    const singleSource = await createRecord(engine, single, {
      [single.titleField.fieldId]: 'Single source',
      [single.relationField.fieldId]: singleTarget.id
    })
    await engine.commitChangeSet(single.baseId, single.tableId, {
      operations: [{ kind: 'DELETE', recordId: singleSource.id }]
    })
    await engine.purgeRecord(single.target.baseId, single.target.tableId, singleTarget.id)
    const restoredSingle = await engine.commitChangeSet(single.baseId, single.tableId, {
      operations: [{ kind: 'RESTORE', recordId: singleSource.id }]
    })
    expect(restoredSingle.records[0]?.fields[single.relationField.fieldId]).toBeNull()

    const multiple = await createRelationFixture(engine, 'SET_NULL', 'MULTIPLE')
    const firstTarget = await createRecord(engine, multiple.target, {
      [multiple.labelField.fieldId]: 'First'
    })
    const secondTarget = await createRecord(engine, multiple.target, {
      [multiple.labelField.fieldId]: 'Second'
    })
    const multipleSource = await createRecord(engine, multiple, {
      [multiple.titleField.fieldId]: 'Multiple source',
      [multiple.relationField.fieldId]: [firstTarget.id, secondTarget.id]
    })
    await engine.commitChangeSet(multiple.baseId, multiple.tableId, {
      operations: [{ kind: 'DELETE', recordId: multipleSource.id }]
    })
    await engine.purgeRecord(multiple.target.baseId, multiple.target.tableId, firstTarget.id)
    const restoredMultiple = await engine.commitChangeSet(multiple.baseId, multiple.tableId, {
      operations: [{ kind: 'RESTORE', recordId: multipleSource.id }]
    })
    expect(restoredMultiple.records[0]?.fields[multiple.relationField.fieldId]).toEqual([
      secondTarget.id
    ])
  })
})

describe('TableEngine schema evolution regressions', () => {
  it('backfills defaults for existing active and trashed records', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const titleField = await addField(engine, fixture, 'Title', 'short_text')
    const active = await createRecord(engine, fixture, { [titleField.fieldId]: 'active' })
    const trashed = await createRecord(engine, fixture, { [titleField.fieldId]: 'trashed' })
    await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'DELETE', recordId: trashed.id }]
    })

    const backfilled = await addField(engine, fixture, 'Backfilled', 'integer', {
      definition: { type: 'integer', config: {}, nullable: false, defaultValue: 42 }
    })
    expect((await engine.getRecord(fixture.baseId, fixture.tableId, active.id)).fields[backfilled.fieldId]).toBe(42)
    const restored = await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'RESTORE', recordId: trashed.id }]
    })
    expect(restored.records[0]?.fields[backfilled.fieldId]).toBe(42)
  })

  it('rejects non-null fields without defaults when records already exist', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const titleField = await addField(engine, fixture, 'Title', 'short_text')
    await createRecord(engine, fixture, { [titleField.fieldId]: 'existing' })
    await expectJimoCode(
      engine.createField({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Required later',
        fieldType: 'short_text',
        definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
      }),
      'INVALID_SCHEMA'
    )
    expect(await engine.catalog.listFields(fixture.tableId)).toHaveLength(1)
  })

  it('rolls back a unique default backfill conflict', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    await createRecord(engine, fixture, {})
    await createRecord(engine, fixture, {})
    await expectJimoCode(
      engine.createField({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Unique default',
        fieldType: 'short_text',
        unique: true,
        definition: { type: 'short_text', config: {}, nullable: false, defaultValue: 'same' }
      }),
      'UNIQUE_VIOLATION'
    )
    expect(await engine.catalog.listFields(fixture.tableId)).toEqual([])
    expect((await engine.queryRecords(fixture.baseId, fixture.tableId, {})).totalCount).toBe(2)
  })

  it('migrates relation cardinality and forbids target changes', async () => {
    const engine = createEngine()
    const fx = await createRelationFixture(engine, 'RESTRICT', 'SINGLE')
    const target = await createRecord(engine, fx.target, { [fx.labelField.fieldId]: 'Target' })
    const source = await createRecord(engine, fx, {
      [fx.titleField.fieldId]: 'Source',
      [fx.relationField.fieldId]: target.id
    })

    await engine.updateField({
      baseId: fx.baseId,
      tableId: fx.tableId,
      fieldId: fx.relationField.fieldId,
      definition: relationDefinition(fx.target.tableId, fx.labelField.fieldId, 'RESTRICT', 'MULTIPLE')
    })
    expect((await engine.getRecord(fx.baseId, fx.tableId, source.id)).fields[fx.relationField.fieldId]).toEqual([target.id])

    const secondTarget = await createRecord(engine, fx.target, {
      [fx.labelField.fieldId]: 'Second target'
    })
    await engine.commitChangeSet(fx.baseId, fx.tableId, {
      operations: [
        {
          kind: 'UPDATE',
          recordId: source.id,
          expectedVersion: 1,
          fields: { [fx.relationField.fieldId]: [target.id, secondTarget.id] }
        }
      ]
    })
    await expectJimoCode(
      engine.updateField({
        baseId: fx.baseId,
        tableId: fx.tableId,
        fieldId: fx.relationField.fieldId,
        definition: relationDefinition(fx.target.tableId, fx.labelField.fieldId, 'RESTRICT', 'SINGLE')
      }),
      'INVALID_SCHEMA'
    )
    const snapshot = await engine.getBaseSchema(fx.baseId)
    const stored = firstOf(
      (snapshot.fieldsByTableId[fx.tableId] ?? []).filter(
        (field) => field.fieldId === fx.relationField.fieldId
      )
    )
    expect(stored.definition.type === 'relation' ? stored.definition.config.cardinality : null).toBe(
      'MULTIPLE'
    )
    expect((await engine.getRecord(fx.baseId, fx.tableId, source.id)).fields[fx.relationField.fieldId]).toEqual([
      target.id,
      secondTarget.id
    ])

    await engine.commitChangeSet(fx.baseId, fx.tableId, {
      operations: [
        {
          kind: 'UPDATE',
          recordId: source.id,
          expectedVersion: 2,
          fields: { [fx.relationField.fieldId]: [target.id] }
        }
      ]
    })
    await engine.updateField({
      baseId: fx.baseId,
      tableId: fx.tableId,
      fieldId: fx.relationField.fieldId,
      definition: relationDefinition(fx.target.tableId, fx.labelField.fieldId, 'RESTRICT', 'SINGLE')
    })
    expect((await engine.getRecord(fx.baseId, fx.tableId, source.id)).fields[fx.relationField.fieldId]).toBe(target.id)

    const otherTable = await engine.createTable({ baseId: fx.baseId, displayName: 'Other targets' })
    const otherFixture: BaseTableFixture = { baseId: fx.baseId, tableId: otherTable.tableId }
    const otherLabel = await addField(engine, otherFixture, 'Label', 'short_text')
    await expectJimoCode(
      engine.updateField({
        baseId: fx.baseId,
        tableId: fx.tableId,
        fieldId: fx.relationField.fieldId,
        definition: relationDefinition(otherTable.tableId, otherLabel.fieldId, 'RESTRICT', 'SINGLE')
      }),
      'INVALID_SCHEMA'
    )
  })

  it('validates nullable when converting empty MULTIPLE relations to SINGLE', async () => {
    const engine = createEngine()
    const strict = await createRelationFixture(engine, 'RESTRICT', 'MULTIPLE', false)
    const strictSource = await createRecord(engine, strict, {
      [strict.titleField.fieldId]: 'empty strict',
      [strict.relationField.fieldId]: []
    })
    await expectJimoCode(
      engine.updateField({
        baseId: strict.baseId,
        tableId: strict.tableId,
        fieldId: strict.relationField.fieldId,
        definition: {
          ...relationDefinition(
            strict.target.tableId,
            strict.labelField.fieldId,
            'RESTRICT',
            'SINGLE'
          ),
          nullable: false
        } as FieldDefinition
      }),
      'INVALID_SCHEMA'
    )
    expect((await engine.getRecord(strict.baseId, strict.tableId, strictSource.id)).fields[strict.relationField.fieldId]).toEqual([])

    const loose = await createRelationFixture(engine, 'RESTRICT', 'MULTIPLE', true)
    const looseSource = await createRecord(engine, loose, {
      [loose.titleField.fieldId]: 'empty loose',
      [loose.relationField.fieldId]: []
    })
    await engine.updateField({
      baseId: loose.baseId,
      tableId: loose.tableId,
      fieldId: loose.relationField.fieldId,
      definition: relationDefinition(
        loose.target.tableId,
        loose.labelField.fieldId,
        'RESTRICT',
        'SINGLE'
      )
    })
    expect((await engine.getRecord(loose.baseId, loose.tableId, looseSource.id)).fields[loose.relationField.fieldId]).toBeNull()
  })
})

describe('TableEngine query regression guards', () => {
  it('rejects mismatched TypedQueryValue types and fields', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const textField = await addField(engine, fixture, 'Text', 'short_text')
    const integerField = await addField(engine, fixture, 'Integer', 'integer')
    const booleanField = await addField(engine, fixture, 'Boolean', 'boolean')
    const multiField = await addField(engine, fixture, 'Multi', 'multi_select', {
      definition: {
        type: 'multi_select',
        config: { options: SELECT_OPTIONS },
        nullable: true,
        defaultValue: null
      }
    })
    const decimalField = await addField(engine, fixture, 'Decimal', 'decimal')
    const dateField = await addField(engine, fixture, 'Date', 'date')
    await createRecord(engine, fixture, {
      [textField.fieldId]: 'hello',
      [integerField.fieldId]: 7,
      [booleanField.fieldId]: true,
      [multiField.fieldId]: ['open'],
      [decimalField.fieldId]: 1.5,
      [dateField.fieldId]: '2026-01-02'
    })

    const invalidRequests: Array<RecordQueryRequest> = [
      { filter: filter(textField.fieldId, 'EQ', { type: 'BOOLEAN', value: 'hello' }) },
      {
        filter: filter(textField.fieldId, 'EQ', {
          type: 'NOT_A_TYPE',
          value: 'hello'
        } as unknown as TypedQueryValue)
      },
      { filter: filter(integerField.fieldId, 'EQ', { type: 'INTEGER', value: 1.5 }) },
      {
        filter: filter(booleanField.fieldId, 'EQ', {
          type: 'BOOLEAN',
          value: 1 as unknown as boolean
        })
      },
      { filter: filter(integerField.fieldId, 'EQ', { type: 'STRING', value: '7' }) },
      { filter: filter(multiField.fieldId, 'EQ', { type: 'STRING', value: 'open' }) },
      { filter: filter(textField.fieldId, 'STARTS_WITH', { type: 'INTEGER', value: 1 }) },
      {
        filter: filter(multiField.fieldId, 'CONTAINS', {
          type: 'STRING_ARRAY',
          value: ['open', 1 as unknown as string]
        })
      },
      { filter: filter(dateField.fieldId, 'EQ', stringValue('2026-01-02')) }
    ]
    for (const request of invalidRequests) {
      await expectJimoCode(
        engine.queryRecords(fixture.baseId, fixture.tableId, request),
        'INVALID_QUERY'
      )
    }

    const relationFx = await createRelationFixture(engine, 'RESTRICT')
    const target = await createRecord(engine, relationFx.target, {
      [relationFx.labelField.fieldId]: 'Target'
    })
    await createRecord(engine, relationFx, {
      [relationFx.titleField.fieldId]: 'Source',
      [relationFx.relationField.fieldId]: target.id
    })
    await expectJimoCode(
      engine.queryRecords(relationFx.baseId, relationFx.tableId, {
        filter: filter(relationFx.relationField.fieldId, 'EQ', {
          type: 'STRING',
          value: target.id
        })
      }),
      'INVALID_QUERY'
    )

    expect(
      (
        await engine.queryRecords(fixture.baseId, fixture.tableId, {
          filter: filter(integerField.fieldId, 'EQ', { type: 'INTEGER', value: 7 })
        })
      ).totalCount
    ).toBe(1)
    expect(
      (
        await engine.queryRecords(fixture.baseId, fixture.tableId, {
          filter: filter(textField.fieldId, 'EQ', stringValue('hello'))
        })
      ).totalCount
    ).toBe(1)
    expect(
      (
        await engine.queryRecords(fixture.baseId, fixture.tableId, {
          filter: filter(multiField.fieldId, 'CONTAINS', stringValue('open'))
        })
      ).totalCount
    ).toBe(1)
    expect(
      (
        await engine.queryRecords(fixture.baseId, fixture.tableId, {
          filter: filter(decimalField.fieldId, 'EQ', { type: 'DECIMAL', value: '1.50' })
        })
      ).totalCount
    ).toBe(1)
    expect(
      (
        await engine.queryRecords(fixture.baseId, fixture.tableId, {
          filter: filter(dateField.fieldId, 'EQ', { type: 'DATE', value: '2026-01-02' })
        })
      ).totalCount
    ).toBe(1)
  })

  it('rejects a 20000-level filter without a stack overflow', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const textField = await addField(engine, fixture, 'Text', 'short_text')
    await createRecord(engine, fixture, { [textField.fieldId]: 'hello' })

    let deep: QueryFilterNode = { kind: 'matchAll' }
    for (let level = 0; level < 20_000; level += 1) {
      deep = { kind: 'and', children: [deep] }
    }
    const error = await engine
      .queryRecords(fixture.baseId, fixture.tableId, { filter: deep })
      .then(
        () => null,
        (reason: unknown) => reason
      )
    expect(error).toMatchObject({ code: 'INVALID_QUERY' })
    expect((error as Error).message).toMatch(/depth/i)
  })
})

describe('TableEngine constructor cleanup regressions', () => {
  it('closes the database handle when initialization fails', async () => {
    const directory = createTempDirectory()
    const databasePath = join(directory, 'future-schema.sqlite')
    const seed = new SyncDatabase(databasePath)
    seed.exec(`
      CREATE TABLE jt_meta (
        meta_key TEXT PRIMARY KEY,
        meta_value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `)
    seed.run(
      'INSERT INTO jt_meta (meta_key, meta_value, updated_at) VALUES (?, ?, ?)',
      'catalog_schema_version',
      '999',
      new Date().toISOString()
    )
    seed.close()

    const before = countOpenFileDescriptors()
    expect(() => new TableEngine({ databasePath })).toThrowError(/newer than supported/i)
    const after = countOpenFileDescriptors()
    if (process.platform === 'linux') {
      expect(after).toBe(before)
    }

    const repair = new SyncDatabase(databasePath)
    repair.run("UPDATE jt_meta SET meta_value = '1' WHERE meta_key = 'catalog_schema_version'")
    repair.close()
    const recovered = createEngine(databasePath)
    expect(await recovered.listBases()).toEqual([])

    const brokenPath = join(directory, 'broken-catalog.sqlite')
    const brokenSeed = new SyncDatabase(brokenPath)
    brokenSeed.exec('CREATE TABLE jt_meta (meta_key TEXT PRIMARY KEY)')
    brokenSeed.close()
    const beforeBroken = countOpenFileDescriptors()
    expect(() => new TableEngine({ databasePath: brokenPath })).toThrow()
    if (process.platform === 'linux') {
      expect(countOpenFileDescriptors()).toBe(beforeBroken)
    }
  })
})

describe('TableEngine backup physical integrity regressions', () => {
  it('rejects backups whose catalog references missing physical structures', async () => {
    const directory = createTempDirectory()
    const target = createEngine(join(directory, 'target.sqlite'))
    await target.createBase({ displayName: 'SURVIVOR' })

    const createSource = async (name: string) => {
      const source = createEngine(join(directory, `${name}.sqlite`))
      const base = await source.createBase({ displayName: name })
      const table = await source.createTable({ baseId: base.baseId, displayName: 'Data' })
      const fixture: BaseTableFixture = { baseId: base.baseId, tableId: table.tableId }
      const title = await addField(source, fixture, 'Title', 'short_text')
      const code = await addField(source, fixture, 'Code', 'short_text', { unique: true })
      await createRecord(source, fixture, {
        [title.fieldId]: 'row',
        [code.fieldId]: 'unique-value'
      })
      return { source, fixture, title, code }
    }

    const missingTable = await createSource('missing-table')
    missingTable.source.database.exec(
      `DROP TABLE "${toPhysicalTableName(missingTable.fixture.tableId)}"`
    )
    await expectImportInvalid(target.importBackup(missingTable.source.databasePath), 'no physical table')
    expect((await target.listBases()).map((item) => item.displayName)).toEqual(['SURVIVOR'])

    const missingColumn = await createSource('missing-column')
    missingColumn.source.database.exec(
      `ALTER TABLE "${toPhysicalTableName(missingColumn.fixture.tableId)}" DROP COLUMN "${toPhysicalColumnName(missingColumn.title.fieldId)}"`
    )
    await expectImportInvalid(
      target.importBackup(missingColumn.source.databasePath),
      'missing a field column'
    )
    expect((await target.listBases()).map((item) => item.displayName)).toEqual(['SURVIVOR'])

    const missingSystemColumn = await createSource('missing-system-column')
    missingSystemColumn.source.database.exec(
      `ALTER TABLE "${toPhysicalTableName(missingSystemColumn.fixture.tableId)}" DROP COLUMN "_created_at"`
    )
    await expectImportInvalid(
      target.importBackup(missingSystemColumn.source.databasePath),
      'missing a system column'
    )
    expect((await target.listBases()).map((item) => item.displayName)).toEqual(['SURVIVOR'])

    const badDefinition = await createSource('bad-definition')
    badDefinition.source.database.run(
      'UPDATE jt_fields SET definition_json = ? WHERE field_id = ?',
      'null',
      badDefinition.title.fieldId
    )
    await expectImportInvalid(
      target.importBackup(badDefinition.source.databasePath),
      'does not satisfy FieldDefinition'
    )
    expect((await target.listBases()).map((item) => item.displayName)).toEqual(['SURVIVOR'])

    const missingIndex = await createSource('missing-index')
    missingIndex.source.database.exec(
      `DROP INDEX "${uniqueFieldIndexName(missingIndex.fixture.tableId, missingIndex.code.fieldId)}"`
    )
    await expectImportInvalid(
      target.importBackup(missingIndex.source.databasePath),
      'missing a required unique index'
    )
    expect((await target.listBases()).map((item) => item.displayName)).toEqual(['SURVIVOR'])

    const compositeIndex = await createSource('composite-index')
    const compositeName = uniqueFieldIndexName(
      compositeIndex.fixture.tableId,
      compositeIndex.code.fieldId
    )
    compositeIndex.source.database.exec(`DROP INDEX "${compositeName}"`)
    compositeIndex.source.database.exec(
      `CREATE UNIQUE INDEX "${compositeName}"
       ON "${toPhysicalTableName(compositeIndex.fixture.tableId)}"
       ("${toPhysicalColumnName(compositeIndex.code.fieldId)}", "_id")
       WHERE "_deleted_at" IS NULL`
    )
    await expectImportInvalid(
      target.importBackup(compositeIndex.source.databasePath),
      'invalid definition'
    )
    expect((await target.listBases()).map((item) => item.displayName)).toEqual(['SURVIVOR'])

    const wrongPredicate = await createSource('wrong-partial-index')
    const wrongPredicateName = uniqueFieldIndexName(
      wrongPredicate.fixture.tableId,
      wrongPredicate.code.fieldId
    )
    wrongPredicate.source.database.exec(`DROP INDEX "${wrongPredicateName}"`)
    wrongPredicate.source.database.exec(
      `CREATE UNIQUE INDEX "${wrongPredicateName}"
       ON "${toPhysicalTableName(wrongPredicate.fixture.tableId)}"
       ("${toPhysicalColumnName(wrongPredicate.code.fieldId)}")
       WHERE 0`
    )
    await expectImportInvalid(
      target.importBackup(wrongPredicate.source.databasePath),
      'invalid definition'
    )
    expect((await target.listBases()).map((item) => item.displayName)).toEqual(['SURVIVOR'])

    const fullIndex = await createSource('full-unique-index')
    const fullIndexName = uniqueFieldIndexName(fullIndex.fixture.tableId, fullIndex.code.fieldId)
    fullIndex.source.database.exec(`DROP INDEX "${fullIndexName}"`)
    fullIndex.source.database.exec(
      `CREATE UNIQUE INDEX "${fullIndexName}"
       ON "${toPhysicalTableName(fullIndex.fixture.tableId)}"
       ("${toPhysicalColumnName(fullIndex.code.fieldId)}")`
    )
    await expectImportInvalid(
      target.importBackup(fullIndex.source.databasePath),
      'invalid definition'
    )

    expect((await target.listBases()).map((item) => item.displayName)).toEqual(['SURVIVOR'])
    expect(readdirSync(directory).filter((name) => name.includes('.import-staging-'))).toEqual([])
    await target.createBase({ displayName: 'STILL_WRITABLE' })
    expect(await target.listBases()).toHaveLength(2)
  })
})

describe('TableEngine destination connection ownership regressions', () => {
  it('rejects import when an idle second connection owns the target database', async () => {
    const directory = createTempDirectory()
    const target = createEngine(join(directory, 'target.sqlite'))
    await target.createBase({ displayName: 'SURVIVOR' })
    const source = createEngine(join(directory, 'source.sqlite'))
    await source.createBase({ displayName: 'NEW' })

    const other = new SyncDatabase(target.databasePath)
    try {
      other.get('SELECT base_id FROM jt_bases LIMIT 1')
      await expectJimoCode(target.importBackup(source.databasePath), 'STORAGE_ERROR')

      other.run(
        `INSERT INTO jt_bases (base_id, display_name, schema_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        'base_committed_external',
        'EXTERNAL_COMMITTED',
        1,
        new Date().toISOString(),
        new Date().toISOString()
      )
      expect(
        (await target.listBases()).map((item) => item.displayName).sort()
      ).toEqual(['EXTERNAL_COMMITTED', 'SURVIVOR'])
      await target.createBase({ displayName: 'TARGET_WRITES' })
    } finally {
      other.close()
    }

    target.close()
    const reopened = createEngine(target.databasePath)
    expect(
      (await reopened.listBases()).map((item) => item.displayName).sort()
    ).toEqual(['EXTERNAL_COMMITTED', 'SURVIVOR', 'TARGET_WRITES'])
    expect(String(reopened.database.pragmaValue('integrity_check'))).toBe('ok')
  })
})

describe('TableEngine restore dependency regressions', () => {
  it('rejects restoring a source table while its target table is still trashed', async () => {
    const engine = createEngine()
    const fx = await createRelationFixture(engine, 'RESTRICT')
    await engine.softDeleteTable(fx.baseId, fx.tableId)
    await engine.softDeleteTable(fx.target.baseId, fx.target.tableId)

    const before = await engine.catalog.getTable(fx.baseId, fx.tableId, { includeDeleted: true })
    await expectJimoCode(engine.restoreTable(fx.baseId, fx.tableId), 'RELATION_RESTRICTED')
    const after = await engine.catalog.getTable(fx.baseId, fx.tableId, { includeDeleted: true })
    expect(after.deletedAt).not.toBeNull()
    expect(after.schemaVersion).toBe(before.schemaVersion)

    await engine.restoreTable(fx.target.baseId, fx.target.tableId)
    const restored = await engine.restoreTable(fx.baseId, fx.tableId)
    expect(restored.deletedAt).toBeNull()
    expect((await engine.getBaseSchema(fx.baseId)).tables).toHaveLength(2)
  })

  it('restores MULTIPLE relation records with a legal empty array', async () => {
    const engine = createEngine()
    const fx = await createRelationFixture(engine, 'RESTRICT', 'MULTIPLE', false)
    const record = await createRecord(engine, fx, {
      [fx.titleField.fieldId]: 'empty multiple',
      [fx.relationField.fieldId]: []
    })
    expect(record.fields[fx.relationField.fieldId]).toEqual([])
    await engine.commitChangeSet(fx.baseId, fx.tableId, {
      operations: [{ kind: 'DELETE', recordId: record.id, expectedVersion: 1 }]
    })
    const restored = await engine.commitChangeSet(fx.baseId, fx.tableId, {
      operations: [{ kind: 'RESTORE', recordId: record.id, expectedVersion: 2 }]
    })
    expect(restored.records[0]?.fields[fx.relationField.fieldId]).toEqual([])
    expect(restored.records[0]?.version).toBe(3)
  })
})

describe('TableEngine backup', () => {
  it('exports and restores a workspace snapshot', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const titleField = await addField(engine, fixture, 'Title', 'short_text')
    const record = await createRecord(engine, fixture, { [titleField.fieldId]: 'persisted' })
    const backupPath = join(
      temporaryDirectories[temporaryDirectories.length - 1] as string,
      'backup',
      'workspace.jimo.sqlite'
    )

    const exported = await engine.exportBackup(backupPath)
    expect(exported.exportedPath).toBe(backupPath)
    await engine.createBase({ displayName: 'Added after backup' })
    expect(await engine.listBases()).toHaveLength(2)

    const restored = await engine.importBackup(backupPath)
    expect(restored.restoredBasesCount).toBe(1)
    expect(await engine.listBases()).toHaveLength(1)
    expect((await engine.getRecord(fixture.baseId, fixture.tableId, record.id)).fields[titleField.fieldId]).toBe(
      'persisted'
    )

    const afterImport = await engine.createBase({ displayName: 'Works after import' })
    expect(afterImport.displayName).toBe('Works after import')
  })

  it('rejects unsafe or invalid backup operations', async () => {
    const engine = createEngine()
    await engine.createBase({ displayName: 'Base' })
    await expectJimoCode(engine.exportBackup(engine.databasePath), 'STORAGE_ERROR')
    await expectJimoCode(
      engine.importBackup(join(temporaryDirectories[temporaryDirectories.length - 1] as string, 'missing.sqlite')),
      'NOT_FOUND'
    )
    const brokenPath = join(
      temporaryDirectories[temporaryDirectories.length - 1] as string,
      'broken.jimo.sqlite'
    )
    writeFileSync(brokenPath, 'not a sqlite database')
    await expectJimoCode(engine.importBackup(brokenPath), 'IMPORT_INVALID')

    const randomDatabasePath = join(
      temporaryDirectories[temporaryDirectories.length - 1] as string,
      'random.jimo.sqlite'
    )
    const randomDatabase = new SyncDatabase(randomDatabasePath)
    randomDatabase.exec('CREATE TABLE unrelated (value TEXT)')
    randomDatabase.close()
    await expectJimoCode(engine.importBackup(randomDatabasePath), 'IMPORT_INVALID')
    expect(await engine.listBases()).toHaveLength(1)
    expect(
      engine.database.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", 'jt_bases')
    ).toBeDefined()
  })
})

describe('TableEngine physical table cleanup', () => {
  it('drops physical tables when purging and when deleting a base', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const physicalName = toPhysicalTableName(fixture.tableId)
    expect(
      engine.database.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", physicalName)
    ).toBeDefined()
    await engine.purgeTable(fixture.baseId, fixture.tableId)
    expect(
      engine.database.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", physicalName)
    ).toBeUndefined()

    const second = await createBaseWithTable(engine, 'Second', 'Table two')
    await engine.deleteBase(second.baseId)
    expect(
      engine.database.get(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
        toPhysicalTableName(second.tableId)
      )
    ).toBeUndefined()
  })
})

describe('TableEngine column summaries', () => {
  it('maps every summary operator to its compatible field types', () => {
    const universal = new Set<ColumnSummaryOp>([
      'count_all',
      'count_filled',
      'count_empty',
      'percent_filled',
      'percent_empty',
      'count_unique'
    ])
    for (const fieldType of FIELD_TYPES) {
      for (const op of COLUMN_SUMMARY_OPS) {
        let expected = universal.has(op)
        if (['integer', 'decimal'].includes(fieldType)) {
          expected = expected || ['sum', 'avg', 'min', 'max'].includes(op)
        } else if (['date', 'datetime'].includes(fieldType)) {
          expected = expected || ['earliest', 'latest'].includes(op)
        } else if (fieldType === 'boolean') {
          expected = expected || ['checked_count', 'checked_percent'].includes(op)
        }
        expect(isSummaryOpSupportedForField(fieldType, op), `${fieldType}:${op}`).toBe(expected)
      }
    }
  })

  it('summarizes the full filtered dataset across pages for every field family', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const nameField = await addField(engine, fixture, 'Name', 'short_text')
    const quantityField = await addField(engine, fixture, 'Quantity', 'integer')
    const priceField = await addField(engine, fixture, 'Price', 'decimal')
    const doneField = await addField(engine, fixture, 'Done', 'boolean')
    const dueField = await addField(engine, fixture, 'Due', 'date')
    const tagsField = await addField(engine, fixture, 'Tags', 'multi_select', {
      definition: {
        type: 'multi_select',
        config: {
          options: [
            { key: 'x', label: 'X', color: 'blue' },
            { key: 'y', label: 'Y', color: 'green' }
          ]
        },
        nullable: true,
        defaultValue: null
      }
    })

    await createRecord(engine, fixture, {
      [nameField.fieldId]: 'alpha',
      [quantityField.fieldId]: 10,
      [priceField.fieldId]: 1.5,
      [doneField.fieldId]: true,
      [dueField.fieldId]: '2026-01-10',
      [tagsField.fieldId]: ['x']
    })
    await createRecord(engine, fixture, {
      [nameField.fieldId]: 'beta',
      [quantityField.fieldId]: 20,
      [priceField.fieldId]: 2.5,
      [doneField.fieldId]: false,
      [dueField.fieldId]: '2026-02-20',
      [tagsField.fieldId]: []
    })
    await createRecord(engine, fixture, {
      [nameField.fieldId]: '',
      [quantityField.fieldId]: 30,
      [priceField.fieldId]: null,
      [doneField.fieldId]: true,
      [dueField.fieldId]: '2025-12-05',
      [tagsField.fieldId]: ['x', 'y']
    })

    const filtered = {
      filter: filter(quantityField.fieldId, 'GTE', integerValue(10))
    }
    const firstPage = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      ...filtered,
      limit: 1,
      summaries: [
        { fieldId: nameField.fieldId, op: 'count_filled' },
        { fieldId: quantityField.fieldId, op: 'sum' },
        { fieldId: priceField.fieldId, op: 'avg' },
        { fieldId: doneField.fieldId, op: 'checked_count' },
        { fieldId: dueField.fieldId, op: 'earliest' },
        { fieldId: tagsField.fieldId, op: 'count_empty' }
      ]
    })
    expect(firstPage.totalCount).toBe(3)
    expect(firstPage.records).toHaveLength(1)
    expect(firstPage.summaries?.[nameField.fieldId]?.value).toBe(2)
    expect(firstPage.summaries?.[quantityField.fieldId]?.value).toBe(60)
    expect(firstPage.summaries?.[priceField.fieldId]?.value).toBe(2)
    expect(firstPage.summaries?.[doneField.fieldId]?.value).toBe(2)
    expect(firstPage.summaries?.[dueField.fieldId]?.value).toBe('2025-12-05')
    expect(firstPage.summaries?.[tagsField.fieldId]?.value).toBe(1)

    const secondQuery = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      ...filtered,
      summaries: [
        { fieldId: nameField.fieldId, op: 'percent_filled' },
        { fieldId: quantityField.fieldId, op: 'min' },
        { fieldId: priceField.fieldId, op: 'max' },
        { fieldId: doneField.fieldId, op: 'checked_percent' },
        { fieldId: dueField.fieldId, op: 'latest' },
        { fieldId: tagsField.fieldId, op: 'count_filled' }
      ]
    })
    expect(secondQuery.summaries?.[nameField.fieldId]?.value).toBe(66.67)
    expect(secondQuery.summaries?.[quantityField.fieldId]?.value).toBe(10)
    expect(secondQuery.summaries?.[priceField.fieldId]?.value).toBe(2.5)
    expect(secondQuery.summaries?.[doneField.fieldId]?.value).toBe(66.67)
    expect(secondQuery.summaries?.[dueField.fieldId]?.value).toBe('2026-02-20')
    expect(secondQuery.summaries?.[tagsField.fieldId]?.value).toBe(2)

    const thirdQuery = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      ...filtered,
      summaries: [
        { fieldId: quantityField.fieldId, op: 'avg' },
        { fieldId: priceField.fieldId, op: 'sum' },
        { fieldId: nameField.fieldId, op: 'count_empty' },
        { fieldId: tagsField.fieldId, op: 'count_unique' }
      ]
    })
    expect(thirdQuery.summaries?.[quantityField.fieldId]?.value).toBe(20)
    expect(thirdQuery.summaries?.[priceField.fieldId]?.value).toBe(4)
    expect(thirdQuery.summaries?.[nameField.fieldId]?.value).toBe(1)
    expect(thirdQuery.summaries?.[tagsField.fieldId]?.value).toBe(3)
  })

  it('counts filled values consistently across all 14 field types', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const targetTable = await engine.createTable({
      baseId: fixture.baseId,
      displayName: 'Targets'
    })
    const targetField = await engine.createField({
      baseId: fixture.baseId,
      tableId: targetTable.tableId,
      displayName: 'Label',
      fieldType: 'short_text'
    })
    const targetRecord = await createRecord(
      engine,
      { baseId: fixture.baseId, tableId: targetTable.tableId },
      { [targetField.fieldId]: 'target' }
    )
    const selectDefinition = (type: 'single_select' | 'multi_select'): FieldDefinition => ({
      type,
      config: {
        options: [{ key: 'open', label: 'Open', color: 'blue' }]
      },
      nullable: true,
      defaultValue: null
    })
    const relationDefinitionFor = (cardinality: 'SINGLE' | 'MULTIPLE'): FieldDefinition => ({
      type: 'relation',
      config: {
        cardinality,
        targetTableId: targetTable.tableId,
        labelFieldId: targetField.fieldId,
        onDelete: 'SET_NULL'
      },
      nullable: true,
      defaultValue: null
    })

    const fields: Record<FieldType, CatalogField> = {
      short_text: await addField(engine, fixture, 'Short text', 'short_text'),
      long_text: await addField(engine, fixture, 'Long text', 'long_text'),
      integer: await addField(engine, fixture, 'Integer', 'integer'),
      decimal: await addField(engine, fixture, 'Decimal', 'decimal'),
      boolean: await addField(engine, fixture, 'Boolean', 'boolean'),
      date: await addField(engine, fixture, 'Date', 'date'),
      datetime: await addField(engine, fixture, 'Datetime', 'datetime'),
      single_select: await addField(engine, fixture, 'Single select', 'single_select', {
        definition: selectDefinition('single_select')
      }),
      multi_select: await addField(engine, fixture, 'Multi select', 'multi_select', {
        definition: selectDefinition('multi_select')
      }),
      url: await addField(engine, fixture, 'Url', 'url'),
      email: await addField(engine, fixture, 'Email', 'email'),
      json: await addField(engine, fixture, 'Json', 'json'),
      relation: await addField(engine, fixture, 'Relation', 'relation', {
        definition: relationDefinitionFor('SINGLE')
      }),
      attachment: await addField(engine, fixture, 'Attachment', 'attachment')
    }

    await createRecord(engine, fixture, {
      [fields.short_text.fieldId]: 'text',
      [fields.long_text.fieldId]: 'long text',
      [fields.integer.fieldId]: 1,
      [fields.decimal.fieldId]: 1.5,
      [fields.boolean.fieldId]: true,
      [fields.date.fieldId]: '2026-01-01',
      [fields.datetime.fieldId]: '2026-01-01T00:00:00Z',
      [fields.single_select.fieldId]: 'open',
      [fields.multi_select.fieldId]: ['open'],
      [fields.url.fieldId]: 'https://example.com',
      [fields.email.fieldId]: 'person@example.com',
      [fields.json.fieldId]: { nested: true },
      [fields.relation.fieldId]: targetRecord.id,
      [fields.attachment.fieldId]: [ATTACHMENT]
    })
    await createRecord(engine, fixture, {
      [fields.short_text.fieldId]: '',
      [fields.long_text.fieldId]: '',
      [fields.integer.fieldId]: null,
      [fields.decimal.fieldId]: null,
      [fields.boolean.fieldId]: null,
      [fields.date.fieldId]: null,
      [fields.datetime.fieldId]: null,
      [fields.single_select.fieldId]: null,
      [fields.multi_select.fieldId]: [],
      [fields.url.fieldId]: null,
      [fields.email.fieldId]: null,
      [fields.json.fieldId]: null,
      [fields.relation.fieldId]: null,
      [fields.attachment.fieldId]: []
    })

    const response = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      summaries: Object.values(fields).map((field) => ({
        fieldId: field.fieldId,
        op: 'count_filled' as const
      }))
    })
    expect(response.totalCount).toBe(2)
    for (const field of Object.values(fields)) {
      expect(response.summaries?.[field.fieldId]?.value, field.fieldType).toBe(1)
    }
  })

  it('returns empty-set percentages as zero and numeric summaries as null', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const nameField = await addField(engine, fixture, 'Name', 'short_text')
    const quantityField = await addField(engine, fixture, 'Quantity', 'integer')
    const dueField = await addField(engine, fixture, 'Due', 'date')

    const empty = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      filter: filter(nameField.fieldId, 'EQ', stringValue('missing')),
      summaries: [
        { fieldId: nameField.fieldId, op: 'percent_filled' },
        { fieldId: quantityField.fieldId, op: 'sum' },
        { fieldId: dueField.fieldId, op: 'count_all' }
      ]
    })
    expect(empty.totalCount).toBe(0)
    expect(empty.summaries?.[nameField.fieldId]?.value).toBe(0)
    expect(empty.summaries?.[quantityField.fieldId]?.value).toBeNull()
    expect(empty.summaries?.[dueField.fieldId]?.value).toBe(0)
  })

  it('rejects unsupported, unknown, duplicate and oversized summary requests', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const nameField = await addField(engine, fixture, 'Name', 'short_text')

    await expect(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        summaries: [{ fieldId: nameField.fieldId, op: 'sum' }]
      })
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' })
    await expect(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        summaries: [{ fieldId: 'fld_missing', op: 'count_all' }]
      })
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' })
    await expect(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        summaries: [
          { fieldId: nameField.fieldId, op: 'count_all' },
          { fieldId: nameField.fieldId, op: 'count_filled' }
        ]
      })
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' })
    await expect(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        summaries: [{ fieldId: nameField.fieldId, op: 'median' as ColumnSummaryOp }]
      })
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' })
    await expect(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        summaries: 'count_all' as never
      })
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' })
  })

  it('treats an explicitly empty summaries array as no summary plan', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const nameField = await addField(engine, fixture, 'Name', 'short_text')
    await createRecord(engine, fixture, { [nameField.fieldId]: 'alpha' })

    const response = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      summaries: []
    })

    expect(response.totalCount).toBe(1)
    expect(response.records).toHaveLength(1)
    expect(response.summaries).toBeUndefined()
    expect(() => JSON.stringify(response)).not.toThrow()
  })

  it('keeps unsafe integer sums exact and surfaces decimal infinity explicitly', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const bigField = await addField(engine, fixture, 'Big', 'integer')
    const priceField = await addField(engine, fixture, 'Price', 'decimal')
    await createRecord(engine, fixture, {
      [bigField.fieldId]: Number.MAX_SAFE_INTEGER,
      [priceField.fieldId]: 1e308
    })
    await createRecord(engine, fixture, {
      [bigField.fieldId]: 2,
      [priceField.fieldId]: 1e308
    })

    const response = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      summaries: [
        { fieldId: bigField.fieldId, op: 'sum' },
        { fieldId: priceField.fieldId, op: 'sum' }
      ]
    })

    // MAX_SAFE_INTEGER + 2 stays exact as a string instead of throwing ERR_OUT_OF_RANGE.
    expect(response.summaries?.[bigField.fieldId]?.value).toBe('9007199254740993')
    // 1e308 + 1e308 overflows to +Infinity; it must stay visible instead of serializing to null.
    expect(response.summaries?.[priceField.fieldId]?.value).toBe('Infinity')
    const serialized = JSON.parse(JSON.stringify(response.summaries)) as Record<
      string,
      { value: unknown }
    >
    expect(serialized[priceField.fieldId]?.value).toBe('Infinity')
    expect(serialized[bigField.fieldId]?.value).toBe('9007199254740993')
  })

  it('falls back to a REAL aggregate when SUM overflows int64', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const bigField = await addField(engine, fixture, 'Big', 'integer')
    for (let batch = 0; batch < 2; batch += 1) {
      const operations = Array.from({ length: batch === 0 ? 1000 : 25 }, () => ({
        kind: 'CREATE' as const,
        fields: { [bigField.fieldId]: Number.MAX_SAFE_INTEGER }
      }))
      await engine.commitChangeSet(fixture.baseId, fixture.tableId, { operations })
    }

    const response = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      summaries: [{ fieldId: bigField.fieldId, op: 'sum' }]
    })
    const value = response.summaries?.[bigField.fieldId]?.value
    expect(typeof value).toBe('number')
    expect(Number.isFinite(value as number)).toBe(true)
    expect(value as number).toBeGreaterThan(Number.MAX_SAFE_INTEGER)
  })

  it('isolates an overflowing integer SUM from exact and all-null sums in the same plan', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const overflowField = await addField(engine, fixture, 'Overflow', 'integer')
    const exactField = await addField(engine, fixture, 'Exact', 'integer')
    const allNullField = await addField(engine, fixture, 'AllNull', 'integer')
    for (let batch = 0; batch < 2; batch += 1) {
      const operations = Array.from({ length: batch === 0 ? 1000 : 25 }, (_unused, index) => {
        const fields: Record<string, unknown> = {
          [overflowField.fieldId]: Number.MAX_SAFE_INTEGER
        }
        if (batch === 0 && index === 0) {
          fields[exactField.fieldId] = Number.MAX_SAFE_INTEGER
        } else if (batch === 0 && index === 1) {
          fields[exactField.fieldId] = 2
        }
        return { kind: 'CREATE' as const, fields }
      })
      await engine.commitChangeSet(fixture.baseId, fixture.tableId, { operations })
    }

    const response = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      summaries: [
        { fieldId: overflowField.fieldId, op: 'sum' },
        { fieldId: exactField.fieldId, op: 'sum' },
        { fieldId: allNullField.fieldId, op: 'sum' }
      ]
    })

    const overflowValue = response.summaries?.[overflowField.fieldId]?.value
    expect(typeof overflowValue).toBe('number')
    expect(Number.isFinite(overflowValue as number)).toBe(true)
    expect(overflowValue as number).toBeGreaterThan(Number.MAX_SAFE_INTEGER)
    // MAX_SAFE_INTEGER + 2 fits int64, so this column stays exact even though a sibling overflowed.
    expect(response.summaries?.[exactField.fieldId]?.value).toBe('9007199254740993')
    // TOTAL() alone would turn an all-null SUM into 0; the targeted fallback keeps null.
    expect(response.summaries?.[allNullField.fieldId]?.value).toBeNull()
  })

  it('persists columnSummaries on named views and rejects invalid operators', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const nameField = await addField(engine, fixture, 'Name', 'short_text')
    const quantityField = await addField(engine, fixture, 'Quantity', 'integer')

    const baseConfig = {
      filter: { kind: 'matchAll' as const },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
    const saved = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Summaries',
      config: {
        ...baseConfig,
        columnSummaries: {
          [nameField.fieldId]: 'count_filled',
          [quantityField.fieldId]: 'sum'
        }
      }
    })
    expect(saved.config.columnSummaries).toEqual({
      [nameField.fieldId]: 'count_filled',
      [quantityField.fieldId]: 'sum'
    })

    await expect(
      engine.saveView({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Invalid operator',
        config: {
          ...baseConfig,
          columnSummaries: { [quantityField.fieldId]: 'median' as ColumnSummaryOp }
        }
      })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(
      engine.saveView({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Invalid shape',
        config: {
          ...baseConfig,
          columnSummaries: [] as never
        }
      })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(
      engine.saveView({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Invalid key',
        config: {
          ...baseConfig,
          columnSummaries: { ' ': 'sum' }
        }
      })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
  })

  it('caps named-view summaries at the query limit and rejects prototype keys', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const baseConfig = {
      filter: { kind: 'matchAll' as const },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
    const summaries: Record<string, ColumnSummaryOp> = {}
    for (let index = 0; index <= QUERY_DSL_LIMITS.maxSummaries; index += 1) {
      summaries[`fld_cap_${index}`] = 'count_all'
    }

    await expect(
      engine.saveView({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Too many summaries',
        config: { ...baseConfig, columnSummaries: summaries }
      })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })

    // Exactly the executable limit is accepted, so the persisted view can always be applied.
    delete summaries[`fld_cap_${QUERY_DSL_LIMITS.maxSummaries}`]
    const saved = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'At the cap',
      config: { ...baseConfig, columnSummaries: summaries }
    })
    expect(Object.keys(saved.config.columnSummaries ?? {})).toHaveLength(
      QUERY_DSL_LIMITS.maxSummaries
    )

    const prototypeSummaries = JSON.parse('{"__proto__": "sum"}') as Record<
      string,
      ColumnSummaryOp
    >
    await expect(
      engine.saveView({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Prototype summaries',
        config: { ...baseConfig, columnSummaries: prototypeSummaries }
      })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })

    const prototypeWidths = JSON.parse('{"__proto__": 120}') as Record<string, number>
    await expect(
      engine.saveView({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Prototype widths',
        config: { ...baseConfig, columnWidths: prototypeWidths }
      })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
  })
})

describe('TableEngine frozen columns and view-backed queries', () => {
  async function createViewQueryFixture(engine: TableEngine): Promise<{
    baseId: string
    tableId: string
    name: CatalogField
    qty: CatalogField
    status: CatalogField
    relation: CatalogField
    targetRecordId: string
  }> {
    const base = await engine.createBase({ displayName: 'Views base' })
    const targetTable = await engine.createTable({
      baseId: base.baseId,
      displayName: 'Targets'
    })
    const targetLabel = await engine.createField({
      baseId: base.baseId,
      tableId: targetTable.tableId,
      displayName: 'Label',
      fieldType: 'short_text'
    })
    const targetRecord = firstOf(
      (
        await engine.commitChangeSet(base.baseId, targetTable.tableId, {
          operations: [{ kind: 'CREATE', fields: { [targetLabel.fieldId]: 'Linked' } }]
        })
      ).records
    )
    const table = await engine.createTable({
      baseId: base.baseId,
      displayName: 'Main'
    })
    const fixture = { baseId: base.baseId, tableId: table.tableId }
    const name = await addField(engine, fixture, 'Name', 'short_text')
    const qty = await addField(engine, fixture, 'Qty', 'integer')
    const status = await addField(engine, fixture, 'Status', 'short_text')
    const relation = await addField(engine, fixture, 'Target', 'relation', {
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: targetTable.tableId,
          labelFieldId: targetLabel.fieldId,
          onDelete: 'SET_NULL'
        },
        nullable: true,
        defaultValue: null
      }
    })
    await createRecord(engine, fixture, {
      [name.fieldId]: 'Alpha',
      [qty.fieldId]: 10,
      [status.fieldId]: 'todo'
    })
    await createRecord(engine, fixture, {
      [name.fieldId]: 'Beta',
      [qty.fieldId]: 20,
      [status.fieldId]: 'todo'
    })
    await createRecord(engine, fixture, {
      [name.fieldId]: 'Gamma',
      [qty.fieldId]: 30,
      [status.fieldId]: 'todo',
      [relation.fieldId]: targetRecord.id
    })
    await createRecord(engine, fixture, {
      [name.fieldId]: 'Delta',
      [qty.fieldId]: 40,
      [status.fieldId]: 'done'
    })
    return {
      ...fixture,
      name,
      qty,
      status,
      relation,
      targetRecordId: targetRecord.id
    }
  }

  function recordNames(
    records: Array<{ fields: Record<string, unknown> }>,
    nameFieldId: string
  ): unknown[] {
    return records.map((record) => record.fields[nameFieldId])
  }

  it('persists optional frozenColumns and rejects values outside 0 and 1', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const field = await addField(engine, fixture, 'Title', 'short_text')
    const baseConfig = {
      filter: { kind: 'matchAll' as const },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: { [field.fieldId]: 200 }
    }

    const frozenOne = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Frozen one',
      config: { ...baseConfig, frozenColumns: 1 }
    })
    expect(frozenOne.config.frozenColumns).toBe(1)
    expect(
      engine.namedViews.getView(fixture.baseId, fixture.tableId, frozenOne.viewId).config
        .frozenColumns
    ).toBe(1)
    const listed = await engine.listViews(fixture.baseId, fixture.tableId)
    expect(listed[0]?.config.frozenColumns).toBe(1)

    const frozenZero = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      viewId: frozenOne.viewId,
      displayName: 'Frozen one',
      config: { ...baseConfig, frozenColumns: 0 }
    })
    expect(frozenZero.config.frozenColumns).toBe(0)

    const omitted = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Legacy-compatible',
      config: baseConfig
    })
    expect(omitted.config.frozenColumns).toBeUndefined()

    for (const frozenColumns of [2, -1, '1', true, null]) {
      await expect(
        engine.saveView({
          baseId: fixture.baseId,
          tableId: fixture.tableId,
          displayName: 'Invalid frozen',
          config: { ...baseConfig, frozenColumns: frozenColumns as never }
        })
      ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    }
  })

  it('applies a named view filter, sorts, groups and summaries and strips viewId', async () => {
    const engine = createEngine()
    const fixture = await createViewQueryFixture(engine)
    const view = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Filtered',
      config: {
        filter: filter(fixture.qty.fieldId, 'GTE', integerValue(20)),
        sorts: [{ fieldId: fixture.qty.fieldId, direction: 'DESC' }],
        groups: [{ fieldId: fixture.status.fieldId, direction: 'ASC' }],
        hiddenFieldIds: [],
        columnWidths: {},
        columnSummaries: {
          [fixture.qty.fieldId]: 'sum',
          [fixture.name.fieldId]: 'count_filled'
        }
      }
    })

    const request = { viewId: view.viewId }
    const resolved = engine.resolveQueryRequest(fixture.baseId, fixture.tableId, request)
    expect(resolved.viewId).toBeUndefined()
    expect(request.viewId).toBe(view.viewId)

    const response = await engine.queryRecords(fixture.baseId, fixture.tableId, request)
    expect(response.totalCount).toBe(3)
    expect(recordNames(response.records, fixture.name.fieldId)).toEqual([
      'Delta',
      'Gamma',
      'Beta'
    ])
    expect(response.groupBuckets).toEqual([
      { groupValue: 'done', count: 1 },
      { groupValue: 'todo', count: 2 }
    ])
    expect(response.summaries?.[fixture.qty.fieldId]?.value).toBe(90)
    expect(response.summaries?.[fixture.name.fieldId]?.value).toBe(3)
  })

  it('lets explicit query fields override view defaults while keeping expands', async () => {
    const engine = createEngine()
    const fixture = await createViewQueryFixture(engine)
    const view = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Defaults',
      config: {
        filter: filter(fixture.qty.fieldId, 'GTE', integerValue(20)),
        sorts: [{ fieldId: fixture.qty.fieldId, direction: 'DESC' }],
        groups: [{ fieldId: fixture.status.fieldId, direction: 'ASC' }],
        hiddenFieldIds: [],
        columnWidths: {},
        columnSummaries: { [fixture.qty.fieldId]: 'sum' }
      }
    })

    const filtered = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      viewId: view.viewId,
      filter: filter(fixture.qty.fieldId, 'LTE', integerValue(20))
    })
    expect(filtered.totalCount).toBe(2)
    expect(recordNames(filtered.records, fixture.name.fieldId)).toEqual(['Beta', 'Alpha'])
    expect(filtered.summaries?.[fixture.qty.fieldId]?.value).toBe(30)

    const resorted = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      viewId: view.viewId,
      sorts: [{ fieldId: fixture.qty.fieldId, direction: 'ASC' }]
    })
    expect(recordNames(resorted.records, fixture.name.fieldId)).toEqual([
      'Delta',
      'Beta',
      'Gamma'
    ])

    const ungrouped = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      viewId: view.viewId,
      groups: []
    })
    expect(ungrouped.groupBuckets).toBeUndefined()
    expect(recordNames(ungrouped.records, fixture.name.fieldId)).toEqual([
      'Delta',
      'Gamma',
      'Beta'
    ])

    const searched = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      viewId: view.viewId,
      searchKeyword: 'Gamma'
    })
    expect(searched.totalCount).toBe(1)
    expect(recordNames(searched.records, fixture.name.fieldId)).toEqual(['Gamma'])

    const paged = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      viewId: view.viewId,
      limit: 1,
      offset: 1
    })
    expect(paged.limit).toBe(1)
    expect(paged.offset).toBe(1)
    expect(paged.totalCount).toBe(3)
    expect(paged.hasMore).toBe(true)
    expect(recordNames(paged.records, fixture.name.fieldId)).toEqual(['Gamma'])

    const expanded = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      viewId: view.viewId,
      expands: [{ fieldId: fixture.relation.fieldId }]
    })
    const gamma = expanded.records.find(
      (record) => record.fields[fixture.name.fieldId] === 'Gamma'
    )
    expect(gamma?.expandedRelations?.[fixture.relation.fieldId]).toEqual([
      { recordId: fixture.targetRecordId, label: 'Linked', deleted: false }
    ])
  })

  it('reconciles deleted fields in view filter, sorts, groups and summaries', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine, 'Reconcile base', 'Reconcile table')
    const name = await addField(engine, fixture, 'Name', 'short_text')
    const qty = await addField(engine, fixture, 'Qty', 'integer')
    const doomedFilter = await addField(engine, fixture, 'Doomed filter', 'short_text')
    const doomedSort = await addField(engine, fixture, 'Doomed sort', 'short_text')
    const doomedGroup = await addField(engine, fixture, 'Doomed group', 'short_text')
    const doomedSummary = await addField(engine, fixture, 'Doomed summary', 'integer')
    await createRecord(engine, fixture, { [name.fieldId]: 'First', [qty.fieldId]: 1 })
    await createRecord(engine, fixture, { [name.fieldId]: 'Second', [qty.fieldId]: 2 })
    await createRecord(engine, fixture, { [name.fieldId]: 'Third', [qty.fieldId]: 3 })

    const view = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'References doomed fields',
      config: {
        filter: filter(doomedFilter.fieldId, 'EQ', stringValue('gone')),
        sorts: [
          { fieldId: doomedSort.fieldId, direction: 'ASC' },
          { fieldId: qty.fieldId, direction: 'DESC' }
        ],
        groups: [{ fieldId: doomedGroup.fieldId, direction: 'ASC' }],
        hiddenFieldIds: [],
        columnWidths: {},
        columnSummaries: {
          [doomedSummary.fieldId]: 'sum',
          [qty.fieldId]: 'sum'
        }
      }
    })
    for (const doomed of [doomedFilter, doomedSort, doomedGroup, doomedSummary]) {
      await engine.deleteField(fixture.baseId, fixture.tableId, doomed.fieldId)
    }

    const response = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      viewId: view.viewId
    })
    expect(response.totalCount).toBe(3)
    expect(recordNames(response.records, name.fieldId)).toEqual(['Third', 'Second', 'First'])
    expect(response.groupBuckets).toBeUndefined()
    expect(Object.keys(response.summaries ?? {})).toEqual([qty.fieldId])
    expect(response.summaries?.[qty.fieldId]?.value).toBe(6)
  })


  it('drops incompatible view summaries for view-backed queries and exports but rejects explicit overrides', async () => {
    const engine = createEngine()
    const fixture = await createViewQueryFixture(engine)
    const view = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Incompatible summaries',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        columnSummaries: {
          [fixture.name.fieldId]: 'sum',
          [fixture.qty.fieldId]: 'sum',
          [fixture.status.fieldId]: 'earliest'
        } as Record<string, ColumnSummaryOp>
      }
    })

    const response = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      viewId: view.viewId
    })
    expect(response.totalCount).toBe(4)
    expect(Object.keys(response.summaries ?? {})).toEqual([fixture.qty.fieldId])
    expect(response.summaries?.[fixture.qty.fieldId]?.value).toBe(100)

    const exported = await engine.exportTabular({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv',
      query: { viewId: view.viewId }
    })
    expect(exported.rowCount).toBe(4)

    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, {
        summaries: [{ fieldId: fixture.name.fieldId, op: 'sum' }]
      }),
      'INVALID_QUERY'
    )
    await expectJimoCode(
      engine.exportTabular({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        format: 'csv',
        query: { summaries: [{ fieldId: fixture.name.fieldId, op: 'sum' }] }
      }),
      'INVALID_QUERY'
    )
  })

  it('rejects unknown, cross-table and malformed viewIds', async () => {
    const engine = createEngine()
    const fixture = await createViewQueryFixture(engine)
    const otherTable = await engine.createTable({
      baseId: fixture.baseId,
      displayName: 'Other'
    })
    const view = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Saved',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {}
      }
    })

    await expectJimoCode(
      engine.queryRecords(fixture.baseId, fixture.tableId, { viewId: 'view_missing' }),
      'NOT_FOUND'
    )
    await expectJimoCode(
      engine.queryRecords(fixture.baseId, otherTable.tableId, { viewId: view.viewId }),
      'NOT_FOUND'
    )
    const otherBase = await engine.createBase({ displayName: 'Other base' })
    await expectJimoCode(
      engine.queryRecords(otherBase.baseId, fixture.tableId, { viewId: view.viewId }),
      'NOT_FOUND'
    )
    for (const viewId of ['', '   ', 123 as never, null as never]) {
      await expectJimoCode(
        engine.queryRecords(fixture.baseId, fixture.tableId, { viewId }),
        'INVALID_PAYLOAD'
      )
    }
  })
})


describe('TableEngine record backlinks', () => {
  it('groups SINGLE and MULTIPLE inbound relations with labels, limits and self relations', async () => {
    const engine = createEngine()
    const fx = await createRelationFixture(engine, 'SET_NULL', 'SINGLE')
    const multiRelation = await addField(engine, fx, 'Many targets', 'relation', {
      definition: relationDefinition(fx.target.tableId, fx.labelField.fieldId, 'SET_NULL', 'MULTIPLE')
    })
    const alice = await createRecord(engine, fx.target, { [fx.labelField.fieldId]: 'Alice' })
    const bob = await createRecord(engine, fx.target, { [fx.labelField.fieldId]: 'Bob' })
    const first = await createRecord(engine, fx, {
      [fx.titleField.fieldId]: '一',
      [fx.relationField.fieldId]: alice.id
    })
    const second = await createRecord(engine, fx, {
      [fx.titleField.fieldId]: '二',
      [fx.relationField.fieldId]: alice.id,
      [multiRelation.fieldId]: [alice.id]
    })
    await createRecord(engine, fx, {
      [fx.titleField.fieldId]: '三',
      [fx.relationField.fieldId]: bob.id,
      [multiRelation.fieldId]: [alice.id, bob.id]
    })
    const removed = await createRecord(engine, fx, {
      [fx.titleField.fieldId]: '已删除',
      [fx.relationField.fieldId]: alice.id
    })
    await engine.commitChangeSet(fx.baseId, fx.tableId, {
      operations: [{ kind: 'DELETE', recordId: removed.id }]
    })

    const groups = await engine.listRecordBacklinks(fx.baseId, fx.target.tableId, alice.id, {
      limitPerField: 1
    })
    expect(groups).toHaveLength(2)
    expect(groups[0]).toMatchObject({
      sourceTableId: fx.tableId,
      sourceTableName: 'Sources',
      sourceFieldId: fx.relationField.fieldId,
      sourceFieldName: 'Target',
      totalCount: 2
    })
    expect(groups[0]?.records).toHaveLength(1)
    expect(['一', '二']).toContain(groups[0]?.records[0]?.label)
    expect(groups[1]).toMatchObject({
      sourceTableId: fx.tableId,
      sourceFieldId: multiRelation.fieldId,
      sourceFieldName: 'Many targets',
      totalCount: 2
    })
    expect(groups[1]?.records).toHaveLength(1)

    const all = await engine.listRecordBacklinks(fx.baseId, fx.target.tableId, bob.id)
    expect(all).toHaveLength(2)
    expect(all[0]?.totalCount).toBe(1)
    expect(all[1]?.totalCount).toBe(1)

    const selfTable = await engine.createTable({ baseId: fx.baseId, displayName: 'Nodes' })
    const title = await engine.createField({
      baseId: fx.baseId,
      tableId: selfTable.tableId,
      displayName: 'Title',
      fieldType: 'short_text',
      definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
    })
    const parent = await engine.createField({
      baseId: fx.baseId,
      tableId: selfTable.tableId,
      displayName: 'Parent',
      fieldType: 'relation',
      definition: relationDefinition(selfTable.tableId, title.fieldId, 'SET_NULL')
    })
    const root = await createRecord(
      engine,
      { baseId: fx.baseId, tableId: selfTable.tableId },
      { [title.fieldId]: 'Root' }
    )
    const child = await createRecord(
      engine,
      { baseId: fx.baseId, tableId: selfTable.tableId },
      { [title.fieldId]: 'Child', [parent.fieldId]: root.id }
    )
    const rootGroups = await engine.listRecordBacklinks(fx.baseId, selfTable.tableId, root.id)
    expect(rootGroups).toEqual([
      {
        sourceTableId: selfTable.tableId,
        sourceTableName: 'Nodes',
        sourceFieldId: parent.fieldId,
        sourceFieldName: 'Parent',
        totalCount: 1,
        records: [
          expect.objectContaining({ recordId: child.id, label: 'Child' })
        ]
      }
    ])

    const selectTable = await engine.createTable({ baseId: fx.baseId, displayName: 'Status rows' })
    const status = await engine.createField({
      baseId: fx.baseId,
      tableId: selectTable.tableId,
      displayName: 'Status',
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: { options: [{ key: 'todo', label: '待处理', color: 'blue' }] },
        nullable: true,
        defaultValue: null
      }
    })
    const statusTarget = await engine.createField({
      baseId: fx.baseId,
      tableId: selectTable.tableId,
      displayName: 'Target',
      fieldType: 'relation',
      definition: relationDefinition(fx.target.tableId, fx.labelField.fieldId, 'SET_NULL')
    })
    await createRecord(
      engine,
      { baseId: fx.baseId, tableId: selectTable.tableId },
      { [status.fieldId]: 'todo', [statusTarget.fieldId]: alice.id }
    )
    const selectGroups = await engine.listRecordBacklinks(fx.baseId, fx.target.tableId, alice.id)
    const selectGroup = selectGroups.find((group) => group.sourceTableId === selectTable.tableId)
    expect(selectGroup?.records[0]?.label).toBe('待处理')

    // Soft-deleted source tables disappear; the target record itself must still exist.
    await engine.softDeleteTable(fx.baseId, fx.tableId)
    const afterSourceTrash = await engine.listRecordBacklinks(fx.baseId, fx.target.tableId, alice.id)
    expect(afterSourceTrash.some((group) => group.sourceTableId === fx.tableId)).toBe(false)

    await engine.commitChangeSet(fx.baseId, fx.target.tableId, {
      operations: [{ kind: 'DELETE', recordId: bob.id }]
    })
    await expect(
      engine.listRecordBacklinks(fx.baseId, fx.target.tableId, bob.id)
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      engine.listRecordBacklinks(fx.baseId, fx.target.tableId, alice.id, { limitPerField: 0 })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(
      engine.listRecordBacklinks(fx.baseId, fx.target.tableId, alice.id, { limitPerField: 101 })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(
      engine.listRecordBacklinks(fx.baseId, fx.target.tableId, alice.id, { limitPerField: 1.5 })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    expect(first.id).not.toBe(second.id)
  })

  it('keeps SQL and JSON special characters bound as values', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'SQL safety' })
    const targetTable = await engine.createTable({ baseId: base.baseId, displayName: 'Targets' })
    const label = await engine.createField({
      baseId: base.baseId,
      tableId: targetTable.tableId,
      displayName: 'Label',
      fieldType: 'short_text',
      definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
    })
    const target = await createRecord(
      engine,
      { baseId: base.baseId, tableId: targetTable.tableId },
      { [label.fieldId]: "O'Reilly \"quoted\"" }
    )
    await expect(
      engine.listRecordBacklinks(base.baseId, targetTable.tableId, "rec_1' OR '1'='1")
    ).rejects.toMatchObject({ code: 'INVALID_IDENTIFIER' })
    const sourceTable = await engine.createTable({ baseId: base.baseId, displayName: 'Sources' })
    const title = await engine.createField({
      baseId: base.baseId,
      tableId: sourceTable.tableId,
      displayName: 'Title',
      fieldType: 'short_text',
      definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
    })
    const rel = await engine.createField({
      baseId: base.baseId,
      tableId: sourceTable.tableId,
      displayName: 'Target',
      fieldType: 'relation',
      definition: relationDefinition(targetTable.tableId, label.fieldId, 'SET_NULL', 'MULTIPLE')
    })
    await createRecord(
      engine,
      { baseId: base.baseId, tableId: sourceTable.tableId },
      { [title.fieldId]: "x'); DROP TABLE jt_tables; --", [rel.fieldId]: [target.id] }
    )
    const groups = await engine.listRecordBacklinks(base.baseId, targetTable.tableId, target.id)
    expect(groups[0]?.records[0]?.label).toBe("x'); DROP TABLE jt_tables; --")
    await expect(engine.listBases()).resolves.toHaveLength(1)
  })
})

describe('TableEngine table reorder and duplicate', () => {
  it('reorders active tables contiguously and clamps target order', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Ordering' })
    const a = await engine.createTable({ baseId: base.baseId, displayName: 'A' })
    const b = await engine.createTable({ baseId: base.baseId, displayName: 'B' })
    const c = await engine.createTable({ baseId: base.baseId, displayName: 'C' })
    const d = await engine.createTable({ baseId: base.baseId, displayName: 'D' })

    const first = await engine.reorderTable(base.baseId, d.tableId, 1)
    expect(first.map((table) => table.displayName)).toEqual(['A', 'D', 'B', 'C'])
    expect(first.map((table) => table.displayOrder)).toEqual([0, 1, 2, 3])

    const clamped = await engine.reorderTable(base.baseId, a.tableId, 99)
    expect(clamped.map((table) => table.displayName)).toEqual(['D', 'B', 'C', 'A'])

    await engine.softDeleteTable(base.baseId, b.tableId)
    const afterTrash = await engine.reorderTable(base.baseId, c.tableId, 0)
    expect(afterTrash.map((table) => table.displayName)).toEqual(['C', 'D', 'A'])
    expect(afterTrash.map((table) => table.displayOrder)).toEqual([0, 1, 2])
    const deleted = await engine.catalog.getTable(base.baseId, b.tableId, { includeDeleted: true })
    expect(deleted.displayOrder).toBe(1)
    expect((await engine.getBaseSchema(base.baseId)).base.schemaVersion).toBeGreaterThan(1)

    await expect(engine.reorderTable(base.baseId, d.tableId, -1)).rejects.toMatchObject({
      code: 'INVALID_PAYLOAD'
    })
    await expect(engine.reorderTable(base.baseId, d.tableId, 1.5)).rejects.toMatchObject({
      code: 'INVALID_PAYLOAD'
    })
    await expect(engine.reorderTable(base.baseId, b.tableId, 0)).rejects.toMatchObject({
      code: 'NOT_FOUND'
    })
  })

  it('duplicates all field families, unique indexes, self relations, views and records', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Duplicate' })
    const targetTable = await engine.createTable({ baseId: base.baseId, displayName: 'Targets' })
    const targetLabel = await engine.createField({
      baseId: base.baseId,
      tableId: targetTable.tableId,
      displayName: 'Name',
      fieldType: 'short_text',
      definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
    })
    const targetRecord = await createRecord(
      engine,
      { baseId: base.baseId, tableId: targetTable.tableId },
      { [targetLabel.fieldId]: 'External' }
    )
    const sourceTable = await engine.createTable({ baseId: base.baseId, displayName: 'Source' })
    const fx = { baseId: base.baseId, tableId: sourceTable.tableId }
    const title = await addField(engine, fx, 'Title', 'short_text', {
      unique: true,
      definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
    })
    const long = await addField(engine, fx, 'Long', 'long_text')
    const integer = await addField(engine, fx, 'Integer', 'integer')
    const decimal = await addField(engine, fx, 'Decimal', 'decimal')
    const boolean = await addField(engine, fx, 'Boolean', 'boolean')
    const date = await addField(engine, fx, 'Date', 'date')
    const datetime = await addField(engine, fx, 'Datetime', 'datetime')
    const single = await addField(engine, fx, 'Single', 'single_select', {
      definition: {
        type: 'single_select',
        config: { options: [{ key: 'open', label: 'Open', color: 'blue' }] },
        nullable: true,
        defaultValue: null
      }
    })
    const multi = await addField(engine, fx, 'Multi', 'multi_select', {
      definition: {
        type: 'multi_select',
        config: { options: [{ key: 'a', label: 'Alpha', color: 'green' }] },
        nullable: true,
        defaultValue: null
      }
    })
    const url = await addField(engine, fx, 'Url', 'url')
    const email = await addField(engine, fx, 'Email', 'email')
    const json = await addField(engine, fx, 'Json', 'json')
    const attachment = await addField(engine, fx, 'Attachment', 'attachment', {
      definition: { type: 'attachment', config: { maxFiles: 2 }, nullable: true, defaultValue: null }
    })
    const cross = await addField(engine, fx, 'Cross', 'relation', {
      definition: relationDefinition(targetTable.tableId, targetLabel.fieldId, 'SET_NULL')
    })
    const selfSingle = await addField(engine, fx, 'Parent', 'relation', {
      definition: relationDefinition(sourceTable.tableId, title.fieldId, 'SET_NULL', 'SINGLE')
    })
    const selfMulti = await addField(engine, fx, 'Links', 'relation', {
      definition: relationDefinition(sourceTable.tableId, title.fieldId, 'SET_NULL', 'MULTIPLE')
    })
    expect([
      title,
      long,
      integer,
      decimal,
      boolean,
      date,
      datetime,
      single,
      multi,
      url,
      email,
      json,
      attachment,
      cross,
      selfSingle,
      selfMulti
    ]).toHaveLength(16)

    const viewConfig: NamedViewConfig = {
      filter: {
        kind: 'and',
        children: [
          {
            kind: 'predicate',
            fieldId: single.fieldId,
            operator: 'EQ',
            value: { type: 'STRING', value: 'open' }
          },
          {
            kind: 'or',
            children: [
              { kind: 'predicate', fieldId: cross.fieldId, operator: 'IS_NOT_NULL' },
              { kind: 'matchAll' }
            ]
          }
        ]
      },
      sorts: [{ fieldId: title.fieldId, direction: 'ASC' }],
      groups: [{ fieldId: single.fieldId, direction: 'ASC' }],
      hiddenFieldIds: [long.fieldId],
      columnWidths: { [title.fieldId]: 180, [long.fieldId]: 240 },
      fieldOrder: [title.fieldId, single.fieldId],
      columnSummaries: { [title.fieldId]: 'count_filled', [integer.fieldId]: 'sum' },
      frozenColumns: 1,
      density: 'compact'
    }
    const view = await engine.saveView({
      baseId: base.baseId,
      tableId: sourceTable.tableId,
      displayName: 'Open',
      isDefault: true,
      config: viewConfig
    })
    const first = await createRecord(engine, fx, {
      [title.fieldId]: 'A',
      [long.fieldId]: 'note',
      [integer.fieldId]: 3,
      [decimal.fieldId]: 1.5,
      [boolean.fieldId]: true,
      [date.fieldId]: '2026-01-02',
      [datetime.fieldId]: '2026-01-02T03:04:05.000Z',
      [single.fieldId]: 'open',
      [multi.fieldId]: ['a'],
      [url.fieldId]: 'https://example.com',
      [email.fieldId]: 'a@example.com',
      [json.fieldId]: { nested: [1, 2] },
      [cross.fieldId]: targetRecord.id
    })
    const second = await createRecord(engine, fx, {
      [title.fieldId]: 'B',
      [selfSingle.fieldId]: first.id,
      [selfMulti.fieldId]: [first.id]
    })
    await createRecord(engine, fx, {
      [title.fieldId]: 'C',
      [selfSingle.fieldId]: second.id,
      [selfMulti.fieldId]: [first.id, second.id]
    })
    const trashed = await createRecord(engine, fx, { [title.fieldId]: 'Deleted' })
    await engine.commitChangeSet(base.baseId, sourceTable.tableId, {
      operations: [{ kind: 'DELETE', recordId: trashed.id }]
    })

    const copy = await engine.duplicateTable({
      baseId: base.baseId,
      sourceTableId: sourceTable.tableId,
      displayName: 'Source 副本',
      includeRecords: true
    })
    const schema = await engine.getBaseSchema(base.baseId)
    expect(schema.tables.map((table) => table.tableId)).toEqual([
      targetTable.tableId,
      sourceTable.tableId,
      copy.tableId
    ])
    expect(copy.displayOrder).toBe(2)
    const copiedFields = schema.fieldsByTableId[copy.tableId] ?? []
    expect(copiedFields).toHaveLength(16)
    const copiedByNames = new Map(copiedFields.map((field) => [field.displayName, field]))
    for (const source of [title, long, integer, decimal, boolean, date, datetime, single, multi, url, email, json, attachment, cross]) {
      const copied = copiedByNames.get(source.displayName)
      expect(copied).toBeDefined()
      expect(copied?.ordinal).toBe(source.ordinal)
      if (source.fieldType === 'relation') {
        const copiedConfig = copied?.definition.type === 'relation' ? copied.definition.config : null
        expect(copiedConfig?.targetTableId).toBe(targetTable.tableId)
        expect(copiedConfig?.labelFieldId).toBe(targetLabel.fieldId)
      } else {
        expect(copied?.definition).toEqual(source.definition)
      }
      expect(copied?.unique).toBe(source.unique)
    }
    const copiedTitle = copiedByNames.get('Title')!
    const copiedSelfSingle = copiedByNames.get('Parent')!
    const copiedSelfMulti = copiedByNames.get('Links')!
    const copiedSingleConfig =
      copiedSelfSingle.definition.type === 'relation' ? copiedSelfSingle.definition.config : null
    const copiedMultiConfig =
      copiedSelfMulti.definition.type === 'relation' ? copiedSelfMulti.definition.config : null
    expect(copiedSingleConfig?.targetTableId).toBe(copy.tableId)
    expect(copiedSingleConfig?.labelFieldId).toBe(copiedTitle.fieldId)
    expect(copiedMultiConfig?.targetTableId).toBe(copy.tableId)
    expect(copiedMultiConfig?.labelFieldId).toBe(copiedTitle.fieldId)

    const copiedViews = await engine.listViews(base.baseId, copy.tableId)
    expect(copiedViews).toHaveLength(1)
    const copiedView = copiedViews[0]!
    expect(copiedView.displayName).toBe('Open')
    expect(copiedView.isDefault).toBe(true)
    expect(copiedView.config.density).toBeUndefined()
    expect(copiedView.config.filter).toEqual({
      kind: 'and',
      children: [
        {
          kind: 'predicate',
          fieldId: copiedByNames.get('Single')!.fieldId,
          operator: 'EQ',
          value: { type: 'STRING', value: 'open' }
        },
        {
          kind: 'or',
          children: [
            {
              kind: 'predicate',
              fieldId: copiedByNames.get('Cross')!.fieldId,
              operator: 'IS_NOT_NULL'
            },
            { kind: 'matchAll' }
          ]
        }
      ]
    })
    expect(copiedView.config.sorts).toEqual([
      { fieldId: copiedByNames.get('Title')!.fieldId, direction: 'ASC' }
    ])
    expect(copiedView.config.groups).toEqual([
      { fieldId: copiedByNames.get('Single')!.fieldId, direction: 'ASC' }
    ])
    expect(copiedView.config.hiddenFieldIds).toEqual([copiedByNames.get('Long')!.fieldId])
    expect(copiedView.config.columnWidths).toEqual({
      [copiedByNames.get('Title')!.fieldId]: 180,
      [copiedByNames.get('Long')!.fieldId]: 240
    })
    expect(copiedView.config.fieldOrder).toEqual([
      copiedByNames.get('Title')!.fieldId,
      copiedByNames.get('Single')!.fieldId
    ])
    expect(copiedView.config.columnSummaries).toEqual({
      [copiedByNames.get('Title')!.fieldId]: 'count_filled',
      [copiedByNames.get('Integer')!.fieldId]: 'sum'
    })
    expect(copiedView.config.frozenColumns).toBe(1)

    const copiedRecords = await engine.queryRecords(base.baseId, copy.tableId, {
      filter: { kind: 'matchAll' },
      sorts: [{ fieldId: copiedTitle.fieldId, direction: 'ASC' }],
      limit: 100
    })
    expect(copiedRecords.records).toHaveLength(3)
    expect(copiedRecords.records.every((record) => record.version === 1)).toBe(true)
    const byTitle = new Map(
      copiedRecords.records.map((record) => [String(record.fields[copiedTitle.fieldId]), record])
    )
    expect([...byTitle.keys()]).toEqual(['A', 'B', 'C'])
    const copyA = byTitle.get('A')!
    const copyB = byTitle.get('B')!
    const copyC = byTitle.get('C')!
    expect(new Set([first.id, second.id, copyA.id, copyB.id, copyC.id]).size).toBe(5)
    expect(copyA.fields[copiedByNames.get('Long')!.fieldId]).toBe('note')
    expect(copyA.fields[copiedByNames.get('Json')!.fieldId]).toEqual({ nested: [1, 2] })
    expect(copyA.fields[copiedByNames.get('Cross')!.fieldId]).toBe(targetRecord.id)
    expect(copyB.fields[copiedSelfSingle.fieldId]).toBe(copyA.id)
    expect(copyB.fields[copiedSelfMulti.fieldId]).toEqual([copyA.id])
    expect(copyC.fields[copiedSelfSingle.fieldId]).toBe(copyB.id)
    expect(copyC.fields[copiedSelfMulti.fieldId]).toEqual([copyA.id, copyB.id])

    await expect(
      engine.commitChangeSet(base.baseId, copy.tableId, {
        operations: [{ kind: 'CREATE', fields: { [copiedTitle.fieldId]: 'A' } }]
      })
    ).rejects.toMatchObject({ code: 'UNIQUE_VIOLATION' })

    const structureOnly = await engine.duplicateTable({
      baseId: base.baseId,
      sourceTableId: sourceTable.tableId,
      displayName: 'Source 仅结构'
    })
    const structureRecords = await engine.queryRecords(base.baseId, structureOnly.tableId, {
      filter: { kind: 'matchAll' },
      limit: 100
    })
    expect(structureRecords.records).toHaveLength(0)
    expect(view.viewId).not.toBe(copiedView.viewId)
  })

  it('rejects invalid duplicate inputs and rolls back when a relation target is trashed', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Duplicate errors' })
    const targetTable = await engine.createTable({ baseId: base.baseId, displayName: 'Targets' })
    const targetLabel = await engine.createField({
      baseId: base.baseId,
      tableId: targetTable.tableId,
      displayName: 'Name',
      fieldType: 'short_text',
      definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
    })
    const sourceTable = await engine.createTable({ baseId: base.baseId, displayName: 'Sources' })
    await engine.createField({
      baseId: base.baseId,
      tableId: sourceTable.tableId,
      displayName: 'Target',
      fieldType: 'relation',
      definition: relationDefinition(targetTable.tableId, targetLabel.fieldId, 'SET_NULL')
    })

    await expect(
      engine.duplicateTable({
        baseId: base.baseId,
        sourceTableId: sourceTable.tableId,
        displayName: '   '
      })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(
      engine.duplicateTable({
        baseId: base.baseId,
        sourceTableId: sourceTable.tableId,
        displayName: 'x'.repeat(121)
      })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(
      engine.duplicateTable({
        baseId: base.baseId,
        sourceTableId: sourceTable.tableId,
        displayName: 'Copy',
        includeRecords: 'yes' as never
      })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(
      engine.duplicateTable({
        baseId: base.baseId,
        sourceTableId: 'tbl_missing',
        displayName: 'Copy'
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })

    engine.database.run('UPDATE jt_tables SET deleted_at = ? WHERE table_id = ?', '2026-01-01T00:00:00.000Z', targetTable.tableId)
    const beforeTables = (await engine.getBaseSchema(base.baseId)).tables.length
    const beforePhysical = engine.database.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'jtd_%'"
    ).length
    await expect(
      engine.duplicateTable({
        baseId: base.baseId,
        sourceTableId: sourceTable.tableId,
        displayName: 'Copy'
      })
    ).rejects.toMatchObject({ code: 'INVALID_SCHEMA' })
    expect((await engine.getBaseSchema(base.baseId)).tables).toHaveLength(beforeTables)
    expect(
      engine.database.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'jtd_%'"
      ).length
    ).toBe(beforePhysical)
  })

  it('rolls back catalog and physical table when duplicated view config is corrupt', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Rollback' })
    const sourceTable = await engine.createTable({ baseId: base.baseId, displayName: 'Source' })
    const title = await engine.createField({
      baseId: base.baseId,
      tableId: sourceTable.tableId,
      displayName: 'Title',
      fieldType: 'short_text',
      definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
    })
    expect(title.fieldId).toBeTruthy()
    const view = await engine.saveView({
      baseId: base.baseId,
      tableId: sourceTable.tableId,
      displayName: 'Broken',
      config: {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {}
      }
    })
    engine.database.run('UPDATE jt_views SET config_json = ? WHERE view_id = ?', '{not-json', view.viewId)
    const beforeTables = (await engine.getBaseSchema(base.baseId)).tables.length
    const beforePhysical = engine.database.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'jtd_%'"
    ).length
    await expect(
      engine.duplicateTable({
        baseId: base.baseId,
        sourceTableId: sourceTable.tableId,
        displayName: 'Copy'
      })
    ).rejects.toMatchObject({ code: 'INVALID_SCHEMA' })
    expect((await engine.getBaseSchema(base.baseId)).tables).toHaveLength(beforeTables)
    expect(
      engine.database.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'jtd_%'"
      ).length
    ).toBe(beforePhysical)
  })
})

describe('attachment reference scanning and vacuum', () => {
  it('preserves active, soft-deleted record and soft-deleted table attachment refs', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const files = await addField(engine, fixture, 'Files', 'attachment')
    await createRecord(engine, fixture, {
      [files.fieldId]: [{ ...ATTACHMENT, attachmentId: 'att_active' }]
    })
    const trashedRecord = await createRecord(engine, fixture, {
      [files.fieldId]: [{ ...ATTACHMENT, attachmentId: 'att_trashed_record' }]
    })
    await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [
        {
          kind: 'DELETE',
          recordId: trashedRecord.id,
          expectedVersion: trashedRecord.version
        }
      ]
    })

    const trashedTable = await engine.createTable({
      baseId: fixture.baseId,
      displayName: 'Trashed Table'
    })
    const trashedFixture = { baseId: fixture.baseId, tableId: trashedTable.tableId }
    const trashedFiles = await addField(engine, trashedFixture, 'Files', 'attachment')
    await createRecord(engine, trashedFixture, {
      [trashedFiles.fieldId]: [{ ...ATTACHMENT, attachmentId: 'att_trashed_table' }]
    })
    await engine.softDeleteTable(fixture.baseId, trashedTable.tableId)

    expect(engine.collectReferencedAttachmentIds()).toEqual(
      new Set(['att_active', 'att_trashed_record', 'att_trashed_table'])
    )
  })

  it('fails closed on corrupted or malformed attachment column values', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const files = await addField(engine, fixture, 'Files', 'attachment')
    await createRecord(engine, fixture, {
      [files.fieldId]: [{ ...ATTACHMENT, attachmentId: 'att_active' }]
    })
    const physicalTable = quoteSqliteIdentifier(toPhysicalTableName(fixture.tableId))
    const physicalColumn = quoteSqliteIdentifier(toPhysicalColumnName(files.fieldId))
    engine.database.run(`UPDATE ${physicalTable} SET ${physicalColumn} = ?`, '{not-json')
    expect(() => engine.collectReferencedAttachmentIds()).toThrowError(/corrupted JSON/i)

    engine.database.run(
      `UPDATE ${physicalTable} SET ${physicalColumn} = ?`,
      JSON.stringify([{ attachmentId: '' }])
    )
    expect(() => engine.collectReferencedAttachmentIds()).toThrowError(/malformed/i)

    engine.database.run(
      `UPDATE ${physicalTable} SET ${physicalColumn} = ?`,
      JSON.stringify({ attachmentId: 'att_object' })
    )
    expect(() => engine.collectReferencedAttachmentIds()).toThrowError(/array/i)
  })

  it.each(['column', 'table'] as const)(
    'fails closed with STORAGE_ERROR when an attachment field is missing its physical %s',
    async (drift) => {
      const engine = createEngine()
      const fixture = await createBaseWithTable(engine)
      const files = await addField(engine, fixture, 'Files', 'attachment')
      await createRecord(engine, fixture, {
        [files.fieldId]: [{ ...ATTACHMENT, attachmentId: 'att_drift' }]
      })
      const physicalTable = quoteSqliteIdentifier(toPhysicalTableName(fixture.tableId))
      const physicalColumn = quoteSqliteIdentifier(toPhysicalColumnName(files.fieldId))
      if (drift === 'column') {
        engine.database.run(
          `ALTER TABLE ${physicalTable} RENAME COLUMN ${physicalColumn} TO renamed_attachment_column`
        )
      } else {
        engine.database.run(`DROP TABLE ${physicalTable}`)
      }

      let caught: unknown
      try {
        engine.collectReferencedAttachmentIds()
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({
        code: 'STORAGE_ERROR',
        details: {
          tableId: fixture.tableId,
          fieldId: files.fieldId,
          physicalTable: toPhysicalTableName(fixture.tableId),
          physicalColumn: toPhysicalColumnName(files.fieldId)
        }
      })
    }
  )

  it('forwards vacuum to the database connection', async () => {
    const engine = createEngine()
    const fixture = await createBaseWithTable(engine)
    const title = await addField(engine, fixture, 'Title', 'short_text')
    await createRecord(engine, fixture, { [title.fieldId]: 'row' })
    engine.database.get('SELECT count(*) AS total FROM jt_bases')
    expect(engine.database.cachedStatementCount).toBeGreaterThan(0)

    engine.vacuum()

    expect(engine.database.cachedStatementCount).toBe(0)
    expect(engine.database.all('SELECT base_id FROM jt_bases')).toHaveLength(1)
  })
})

describe('TableEngine Kanban named views', () => {
  function emptyViewConfig() {
    return {
      filter: { kind: 'matchAll' as const },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
  }

  async function createKanbanFixture(engine: TableEngine) {
    const fixture = await createBaseWithTable(engine, 'Kanban', 'Tasks')
    const title = await addField(engine, fixture, 'Title', 'short_text')
    const status = await addField(engine, fixture, 'Status', 'single_select', {
      definition: {
        type: 'single_select',
        config: { options: SELECT_OPTIONS },
        nullable: true,
        defaultValue: null
      }
    })
    const notes = await addField(engine, fixture, 'Notes', 'short_text')
    const priority = await addField(engine, fixture, 'Priority', 'integer')
    const extra = await addField(engine, fixture, 'Extra', 'short_text')
    return { fixture, title, status, notes, priority, extra }
  }

  it('persists valid Kanban configs and leaves grid views free of viewType/kanban keys', async () => {
    const engine = createEngine()
    const { fixture, status, notes, priority } = await createKanbanFixture(engine)

    const saved = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Board',
      config: {
        ...emptyViewConfig(),
        viewType: 'kanban',
        kanban: {
          groupFieldId: status.fieldId,
          cardFieldIds: [notes.fieldId, priority.fieldId],
          hideEmptyColumns: true
        }
      }
    })
    expect(saved.config.viewType).toBe('kanban')
    expect(saved.config.kanban).toEqual({
      groupFieldId: status.fieldId,
      cardFieldIds: [notes.fieldId, priority.fieldId],
      hideEmptyColumns: true
    })
    const listed = await engine.listViews(fixture.baseId, fixture.tableId)
    expect(listed[0]?.config).toEqual(saved.config)

    const gridView = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Grid',
      config: emptyViewConfig()
    })
    expect(gridView.config).not.toHaveProperty('viewType')
    expect(gridView.config).not.toHaveProperty('kanban')

    const explicitGrid = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Explicit grid',
      config: { ...emptyViewConfig(), viewType: 'grid' }
    })
    expect(explicitGrid.config.viewType).toBe('grid')
    expect(explicitGrid.config).not.toHaveProperty('kanban')
  })

  it('rejects malformed Kanban viewType, kanban object and cardFieldIds', async () => {
    const engine = createEngine()
    const { fixture, status, notes, extra } = await createKanbanFixture(engine)
    const invalidConfigs: unknown[] = [
      { ...emptyViewConfig(), viewType: 'calendar' },
      { ...emptyViewConfig(), viewType: 'kanban' },
      { ...emptyViewConfig(), viewType: 'kanban', kanban: null },
      { ...emptyViewConfig(), viewType: 'kanban', kanban: [] },
      { ...emptyViewConfig(), viewType: 'kanban', kanban: { groupFieldId: '' } },
      { ...emptyViewConfig(), viewType: 'kanban', kanban: { groupFieldId: '   ' } },
      { ...emptyViewConfig(), viewType: 'kanban', kanban: { groupFieldId: 42 } },
      { ...emptyViewConfig(), viewType: 'kanban', kanban: { groupFieldId: '__proto__' } },
      { ...emptyViewConfig(), viewType: 'kanban', kanban: { groupFieldId: 'constructor' } },
      { ...emptyViewConfig(), viewType: 'kanban', kanban: { groupFieldId: 'prototype' } },
      {
        ...emptyViewConfig(),
        viewType: 'kanban',
        kanban: { groupFieldId: status.fieldId, cardFieldIds: 'nope' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'kanban',
        kanban: { groupFieldId: status.fieldId, cardFieldIds: [notes.fieldId, 12] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'kanban',
        kanban: { groupFieldId: status.fieldId, cardFieldIds: [''] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'kanban',
        kanban: { groupFieldId: status.fieldId, cardFieldIds: ['  '] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'kanban',
        kanban: { groupFieldId: status.fieldId, cardFieldIds: [notes.fieldId, notes.fieldId] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'kanban',
        kanban: { groupFieldId: status.fieldId, cardFieldIds: ['__proto__'] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'kanban',
        kanban: { groupFieldId: status.fieldId, cardFieldIds: ['constructor'] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'kanban',
        kanban: { groupFieldId: status.fieldId, cardFieldIds: ['prototype'] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'kanban',
        kanban: {
          groupFieldId: status.fieldId,
          cardFieldIds: Array.from(
            { length: MAX_KANBAN_CARD_FIELDS + 1 },
            (_, index) => `fld_card_${index}`
          )
        }
      },
      {
        ...emptyViewConfig(),
        viewType: 'kanban',
        kanban: { groupFieldId: status.fieldId, hideEmptyColumns: 'yes' }
      },
      // A kanban object present without viewType is still validated.
      {
        ...emptyViewConfig(),
        kanban: { groupFieldId: status.fieldId, cardFieldIds: [extra.fieldId, extra.fieldId] }
      }
    ]

    for (const config of invalidConfigs) {
      await expectJimoCode(
        engine.saveView({
          baseId: fixture.baseId,
          tableId: fixture.tableId,
          displayName: 'Invalid board',
          config: config as NamedViewConfig
        }),
        'INVALID_PAYLOAD'
      )
    }

    // Exactly MAX_KANBAN_CARD_FIELDS entries is accepted.
    const accepted = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Max cards',
      config: {
        ...emptyViewConfig(),
        viewType: 'kanban',
        kanban: {
          groupFieldId: status.fieldId,
          cardFieldIds: Array.from(
            { length: MAX_KANBAN_CARD_FIELDS },
            (_, index) => `fld_card_${index}`
          )
        }
      }
    })
    expect(accepted.config.kanban?.cardFieldIds).toHaveLength(MAX_KANBAN_CARD_FIELDS)
  })

  it('remaps Kanban groupFieldId/cardFieldIds when duplicating a table', async () => {
    const engine = createEngine()
    const { fixture, title, status, notes, priority } = await createKanbanFixture(engine)
    const saved = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Status board',
      isDefault: true,
      config: {
        ...emptyViewConfig(),
        filter: filter(status.fieldId, 'EQ', stringValue('open')),
        sorts: [{ fieldId: priority.fieldId, direction: 'DESC' }],
        viewType: 'kanban',
        kanban: {
          groupFieldId: status.fieldId,
          cardFieldIds: [notes.fieldId, priority.fieldId, title.fieldId],
          hideEmptyColumns: true
        }
      }
    })

    const copy = await engine.duplicateTable({
      baseId: fixture.baseId,
      sourceTableId: fixture.tableId,
      displayName: 'Tasks copy'
    })
    const schema = await engine.getBaseSchema(fixture.baseId)
    const copiedFields = schema.fieldsByTableId[copy.tableId] ?? []
    const copiedByNames = new Map(copiedFields.map((field) => [field.displayName, field]))
    const copiedViews = await engine.listViews(fixture.baseId, copy.tableId)
    expect(copiedViews).toHaveLength(1)
    const copiedView = copiedViews[0]!
    expect(copiedView.config.viewType).toBe('kanban')
    expect(copiedView.config.kanban).toEqual({
      groupFieldId: copiedByNames.get('Status')!.fieldId,
      cardFieldIds: [
        copiedByNames.get('Notes')!.fieldId,
        copiedByNames.get('Priority')!.fieldId,
        copiedByNames.get('Title')!.fieldId
      ],
      hideEmptyColumns: true
    })
    expect(copiedView.config.kanban?.groupFieldId).not.toBe(status.fieldId)
    expect(copiedView.config.filter).toMatchObject({
      kind: 'predicate',
      fieldId: copiedByNames.get('Status')!.fieldId
    })
    expect(copiedView.config.sorts).toEqual([
      { fieldId: copiedByNames.get('Priority')!.fieldId, direction: 'DESC' }
    ])

    const original = await engine.listViews(fixture.baseId, fixture.tableId)
    expect(original[0]?.config.kanban).toEqual(saved.config.kanban)
  })

  it('queries records through a Kanban view with its filter and sorts intact', async () => {
    const engine = createEngine()
    const { fixture, title, status, priority } = await createKanbanFixture(engine)
    await createRecord(engine, fixture, {
      [title.fieldId]: 'Low',
      [status.fieldId]: 'open',
      [priority.fieldId]: 1
    })
    await createRecord(engine, fixture, {
      [title.fieldId]: 'High',
      [status.fieldId]: 'open',
      [priority.fieldId]: 9
    })
    await createRecord(engine, fixture, {
      [title.fieldId]: 'Done',
      [status.fieldId]: 'done',
      [priority.fieldId]: 5
    })
    const view = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Open board',
      config: {
        ...emptyViewConfig(),
        filter: filter(status.fieldId, 'EQ', stringValue('open')),
        sorts: [{ fieldId: priority.fieldId, direction: 'DESC' }],
        viewType: 'kanban',
        kanban: { groupFieldId: status.fieldId }
      }
    })

    const response = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      viewId: view.viewId
    })
    expect(response.totalCount).toBe(2)
    expect(response.records.map((record) => record.fields[title.fieldId])).toEqual([
      'High',
      'Low'
    ])
    expect(response.groupBuckets).toBeUndefined()

    const grouped = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      viewId: view.viewId,
      groups: [{ fieldId: status.fieldId, direction: 'ASC' }]
    })
    expect(grouped.totalCount).toBe(2)
    expect(grouped.groupBuckets).toEqual([{ groupValue: 'open', count: 2 }])
  })
})

describe('TableEngine Calendar named views', () => {
  function emptyViewConfig() {
    return {
      filter: { kind: 'matchAll' as const },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
  }

  async function createCalendarFixture(engine: TableEngine) {
    const fixture = await createBaseWithTable(engine, 'Calendar', 'Events')
    const title = await addField(engine, fixture, 'Title', 'short_text')
    const status = await addField(engine, fixture, 'Status', 'single_select', {
      definition: {
        type: 'single_select',
        config: { options: SELECT_OPTIONS },
        nullable: true,
        defaultValue: null
      }
    })
    const due = await addField(engine, fixture, 'Due', 'date')
    const meeting = await addField(engine, fixture, 'Meeting', 'datetime')
    const priority = await addField(engine, fixture, 'Priority', 'integer')
    return { fixture, title, status, due, meeting, priority }
  }

  it('persists valid Calendar configs and validates calendar options strictly', async () => {
    const engine = createEngine()
    const { fixture, status, due, meeting, title } = await createCalendarFixture(engine)

    const saved = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Schedule',
      config: {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: {
          dateFieldId: due.fieldId,
          colorFieldId: status.fieldId,
          weekStartsOn: 0
        }
      }
    })
    expect(saved.config.viewType).toBe('calendar')
    expect(saved.config.calendar).toEqual({
      dateFieldId: due.fieldId,
      colorFieldId: status.fieldId,
      weekStartsOn: 0
    })
    const listed = await engine.listViews(fixture.baseId, fixture.tableId)
    expect(listed[0]?.config).toEqual(saved.config)

    const minimal = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Minimal schedule',
      config: {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: meeting.fieldId }
      }
    })
    expect(minimal.config.calendar).toEqual({ dateFieldId: meeting.fieldId })

    const invalidConfigs: unknown[] = [
      { ...emptyViewConfig(), viewType: 'calendar' },
      { ...emptyViewConfig(), viewType: 'calendar', calendar: null },
      { ...emptyViewConfig(), viewType: 'calendar', calendar: [] },
      { ...emptyViewConfig(), viewType: 'calendar', calendar: 'nope' },
      { ...emptyViewConfig(), viewType: 'calendar', calendar: {} },
      { ...emptyViewConfig(), viewType: 'calendar', calendar: { dateFieldId: '' } },
      { ...emptyViewConfig(), viewType: 'calendar', calendar: { dateFieldId: '   ' } },
      { ...emptyViewConfig(), viewType: 'calendar', calendar: { dateFieldId: 42 } },
      {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: '__proto__' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: 'constructor' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: 'prototype' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: due.fieldId, colorFieldId: '' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: due.fieldId, colorFieldId: '  ' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: due.fieldId, colorFieldId: 7 }
      },
      {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: due.fieldId, colorFieldId: '__proto__' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: due.fieldId, colorFieldId: 'constructor' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: due.fieldId, colorFieldId: 'prototype' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: due.fieldId, weekStartsOn: 2 }
      },
      {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: due.fieldId, weekStartsOn: -1 }
      },
      {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: due.fieldId, weekStartsOn: '1' }
      },
      // A calendar object present without viewType is still validated.
      {
        ...emptyViewConfig(),
        calendar: { dateFieldId: title.fieldId, weekStartsOn: 3 }
      }
    ]
    for (const config of invalidConfigs) {
      await expectJimoCode(
        engine.saveView({
          baseId: fixture.baseId,
          tableId: fixture.tableId,
          displayName: 'Invalid calendar',
          config: config as NamedViewConfig
        }),
        'INVALID_PAYLOAD'
      )
    }

    const prototypeCalendar = JSON.parse(
      '{"filter":{"kind":"matchAll"},"sorts":[],"hiddenFieldIds":[],"columnWidths":{},"viewType":"calendar","calendar":{"dateFieldId":"fld_due","__proto__":{"x":1}}}'
    ) as NamedViewConfig
    await expectJimoCode(
      engine.saveView({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Prototype calendar',
        config: prototypeCalendar
      }),
      'INVALID_PAYLOAD'
    )
  })

  it('remaps calendar dateFieldId/colorFieldId and preserves weekStartsOn when duplicating a table', async () => {
    const engine = createEngine()
    const { fixture, title, status, due, meeting, priority } =
      await createCalendarFixture(engine)
    const saved = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Due calendar',
      isDefault: true,
      config: {
        ...emptyViewConfig(),
        filter: filter(status.fieldId, 'EQ', stringValue('open')),
        sorts: [{ fieldId: priority.fieldId, direction: 'DESC' }],
        viewType: 'calendar',
        calendar: {
          dateFieldId: due.fieldId,
          colorFieldId: status.fieldId,
          weekStartsOn: 0
        }
      }
    })

    const copy = await engine.duplicateTable({
      baseId: fixture.baseId,
      sourceTableId: fixture.tableId,
      displayName: 'Events copy'
    })
    const schema = await engine.getBaseSchema(fixture.baseId)
    const copiedFields = schema.fieldsByTableId[copy.tableId] ?? []
    const copiedByName = new Map(copiedFields.map((field) => [field.displayName, field]))
    const copiedViews = await engine.listViews(fixture.baseId, copy.tableId)
    expect(copiedViews).toHaveLength(1)
    const copiedView = copiedViews[0]!
    expect(copiedView.config.viewType).toBe('calendar')
    expect(copiedView.config.calendar).toEqual({
      dateFieldId: copiedByName.get('Due')!.fieldId,
      colorFieldId: copiedByName.get('Status')!.fieldId,
      weekStartsOn: 0
    })
    expect(copiedView.config.calendar?.dateFieldId).not.toBe(due.fieldId)
    expect(copiedView.config.filter).toMatchObject({
      kind: 'predicate',
      fieldId: copiedByName.get('Status')!.fieldId
    })
    expect(copiedView.config.sorts).toEqual([
      { fieldId: copiedByName.get('Priority')!.fieldId, direction: 'DESC' }
    ])

    const datetimeCopy = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Meeting calendar',
      config: {
        ...emptyViewConfig(),
        viewType: 'calendar',
        calendar: { dateFieldId: meeting.fieldId }
      }
    })
    expect(datetimeCopy.config.calendar).toEqual({ dateFieldId: meeting.fieldId })
    void title
    const original = await engine.listViews(fixture.baseId, fixture.tableId)
    expect(original.find((view) => view.viewId === saved.viewId)?.config.calendar).toEqual(
      saved.config.calendar
    )
  })

  it('queries records through a Calendar view with its filter and sorts intact', async () => {
    const engine = createEngine()
    const { fixture, title, status, priority, due } = await createCalendarFixture(engine)
    await createRecord(engine, fixture, {
      [title.fieldId]: 'Low',
      [status.fieldId]: 'open',
      [priority.fieldId]: 1,
      [due.fieldId]: '2026-01-05'
    })
    await createRecord(engine, fixture, {
      [title.fieldId]: 'High',
      [status.fieldId]: 'open',
      [priority.fieldId]: 9,
      [due.fieldId]: '2026-01-06'
    })
    await createRecord(engine, fixture, {
      [title.fieldId]: 'Done',
      [status.fieldId]: 'done',
      [priority.fieldId]: 5,
      [due.fieldId]: '2026-01-07'
    })
    const view = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Open calendar',
      config: {
        ...emptyViewConfig(),
        filter: filter(status.fieldId, 'EQ', stringValue('open')),
        sorts: [{ fieldId: priority.fieldId, direction: 'DESC' }],
        viewType: 'calendar',
        calendar: { dateFieldId: due.fieldId, colorFieldId: status.fieldId }
      }
    })

    const response = await engine.queryRecords(fixture.baseId, fixture.tableId, {
      viewId: view.viewId
    })
    expect(response.totalCount).toBe(2)
    expect(response.records.map((record) => record.fields[title.fieldId])).toEqual([
      'High',
      'Low'
    ])
  })
})

describe('TableEngine Gallery named views', () => {
  function emptyViewConfig() {
    return {
      filter: { kind: 'matchAll' as const },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
  }

  async function createGalleryFixture(engine: TableEngine) {
    const fixture = await createBaseWithTable(engine, 'Gallery', 'Assets')
    const title = await addField(engine, fixture, 'Title', 'short_text')
    const cover = await addField(engine, fixture, 'Cover', 'attachment')
    const extraCover = await addField(engine, fixture, 'Extra Cover', 'attachment')
    const status = await addField(engine, fixture, 'Status', 'single_select', {
      definition: {
        type: 'single_select',
        config: { options: SELECT_OPTIONS },
        nullable: true,
        defaultValue: null
      }
    })
    const notes = await addField(engine, fixture, 'Notes', 'short_text')
    const extra = await addField(engine, fixture, 'Extra', 'short_text')
    return { fixture, title, cover, extraCover, status, notes, extra }
  }

  it('persists valid Gallery configs and allows omitted or empty gallery configs', async () => {
    const engine = createEngine()
    const { fixture, cover, extraCover, status, notes, extra } =
      await createGalleryFixture(engine)

    const saved = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Asset wall',
      config: {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: {
          coverFieldId: cover.fieldId,
          coverFit: 'contain',
          cardSize: 'large',
          cardFieldIds: [status.fieldId, notes.fieldId, extra.fieldId]
        }
      }
    })
    expect(saved.config.viewType).toBe('gallery')
    expect(saved.config.gallery).toEqual({
      coverFieldId: cover.fieldId,
      coverFit: 'contain',
      cardSize: 'large',
      cardFieldIds: [status.fieldId, notes.fieldId, extra.fieldId]
    })
    const listed = await engine.listViews(fixture.baseId, fixture.tableId)
    expect(listed[0]?.config).toEqual(saved.config)

    const omittedGallery = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Default gallery',
      config: { ...emptyViewConfig(), viewType: 'gallery' }
    })
    expect(omittedGallery.config.viewType).toBe('gallery')
    expect(omittedGallery.config).not.toHaveProperty('gallery')

    const emptyGallery = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'No cover gallery',
      config: { ...emptyViewConfig(), viewType: 'gallery', gallery: {} }
    })
    expect(emptyGallery.config.viewType).toBe('gallery')
    expect(emptyGallery.config.gallery).toEqual({})

    const titleOnlyGallery = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Title only gallery',
      config: {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { coverFieldId: cover.fieldId, cardFieldIds: [] }
      }
    })
    expect(titleOnlyGallery.config.gallery).toEqual({
      coverFieldId: cover.fieldId,
      cardFieldIds: []
    })

    const secondCoverGallery = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Second cover gallery',
      config: {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { coverFieldId: extraCover.fieldId, coverFit: 'cover', cardSize: 'medium' }
      }
    })
    expect(secondCoverGallery.config.gallery).toEqual({
      coverFieldId: extraCover.fieldId,
      coverFit: 'cover',
      cardSize: 'medium'
    })

    const gridView = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Grid',
      config: emptyViewConfig()
    })
    expect(gridView.config).not.toHaveProperty('viewType')
    expect(gridView.config).not.toHaveProperty('gallery')
  })

  it('rejects malformed Gallery viewType, gallery object, enum values and field ids', async () => {
    const engine = createEngine()
    const { fixture, cover, status, notes, extra } = await createGalleryFixture(engine)
    const invalidConfigs: unknown[] = [
      { ...emptyViewConfig(), viewType: 'carousel' },
      { ...emptyViewConfig(), viewType: 'gallery', gallery: null },
      { ...emptyViewConfig(), viewType: 'gallery', gallery: [] },
      { ...emptyViewConfig(), viewType: 'gallery', gallery: 'nope' },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { coverFieldId: '' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { coverFieldId: '   ' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { coverFieldId: 42 }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { coverFieldId: '__proto__' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { coverFieldId: 'constructor' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { coverFieldId: 'prototype' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { coverFit: 'fill' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { coverFit: 1 }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { cardSize: 'huge' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { cardSize: 2 }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { cardFieldIds: 'nope' }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { cardFieldIds: [notes.fieldId, 12] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { cardFieldIds: [''] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { cardFieldIds: ['  '] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { cardFieldIds: [notes.fieldId, notes.fieldId] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { cardFieldIds: ['__proto__'] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { cardFieldIds: ['constructor'] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { cardFieldIds: ['prototype'] }
      },
      {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: {
          cardFieldIds: Array.from(
            { length: MAX_GALLERY_CARD_FIELDS + 1 },
            (_, index) => `fld_gallery_card_${index}`
          )
        }
      },
      // A gallery object present without viewType is still validated.
      {
        ...emptyViewConfig(),
        gallery: { coverFieldId: cover.fieldId, cardFieldIds: [extra.fieldId, extra.fieldId] }
      }
    ]

    for (const config of invalidConfigs) {
      await expectJimoCode(
        engine.saveView({
          baseId: fixture.baseId,
          tableId: fixture.tableId,
          displayName: 'Invalid gallery',
          config: config as NamedViewConfig
        }),
        'INVALID_PAYLOAD'
      )
    }

    const prototypeGallery = JSON.parse(
      '{"filter":{"kind":"matchAll"},"sorts":[],"hiddenFieldIds":[],"columnWidths":{},"viewType":"gallery","gallery":{"coverFieldId":"fld_cover","__proto__":{"polluted":1}}}'
    ) as unknown
    await expectJimoCode(
      engine.saveView({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        displayName: 'Prototype gallery',
        config: prototypeGallery as NamedViewConfig
      }),
      'INVALID_PAYLOAD'
    )

    const accepted = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Max gallery cards',
      config: {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: {
          coverFieldId: status.fieldId,
          cardFieldIds: Array.from(
            { length: MAX_GALLERY_CARD_FIELDS },
            (_, index) => `fld_gallery_card_${index}`
          )
        }
      }
    })
    expect(accepted.config.gallery?.cardFieldIds).toHaveLength(MAX_GALLERY_CARD_FIELDS)
  })

  it('remaps Gallery coverFieldId/cardFieldIds when duplicating a table', async () => {
    const engine = createEngine()
    const { fixture, cover, title, status, notes, extra } =
      await createGalleryFixture(engine)
    const saved = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Asset wall',
      isDefault: true,
      config: {
        ...emptyViewConfig(),
        filter: filter(status.fieldId, 'EQ', stringValue('open')),
        sorts: [{ fieldId: title.fieldId, direction: 'ASC' }],
        viewType: 'gallery',
        gallery: {
          coverFieldId: cover.fieldId,
          coverFit: 'contain',
          cardSize: 'compact',
          cardFieldIds: [title.fieldId, notes.fieldId, extra.fieldId]
        }
      }
    })
    await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'No cover gallery',
      config: {
        ...emptyViewConfig(),
        viewType: 'gallery',
        gallery: { cardSize: 'large' }
      }
    })

    const copy = await engine.duplicateTable({
      baseId: fixture.baseId,
      sourceTableId: fixture.tableId,
      displayName: 'Assets copy'
    })
    const schema = await engine.getBaseSchema(fixture.baseId)
    const copiedFields = schema.fieldsByTableId[copy.tableId] ?? []
    const copiedByName = new Map(copiedFields.map((field) => [field.displayName, field]))
    const copiedViews = await engine.listViews(fixture.baseId, copy.tableId)
    expect(copiedViews).toHaveLength(2)
    const copiedGallery = copiedViews.find((view) => view.displayName === 'Asset wall')!
    expect(copiedGallery.config.viewType).toBe('gallery')
    expect(copiedGallery.config.gallery).toEqual({
      coverFieldId: copiedByName.get('Cover')!.fieldId,
      coverFit: 'contain',
      cardSize: 'compact',
      cardFieldIds: [
        copiedByName.get('Title')!.fieldId,
        copiedByName.get('Notes')!.fieldId,
        copiedByName.get('Extra')!.fieldId
      ]
    })
    expect(copiedGallery.config.gallery?.coverFieldId).not.toBe(cover.fieldId)
    expect(copiedGallery.config.filter).toMatchObject({
      kind: 'predicate',
      fieldId: copiedByName.get('Status')!.fieldId
    })
    expect(copiedGallery.config.sorts).toEqual([
      { fieldId: copiedByName.get('Title')!.fieldId, direction: 'ASC' }
    ])
    const copiedNoCover = copiedViews.find((view) => view.displayName === 'No cover gallery')!
    expect(copiedNoCover.config.gallery).toEqual({ cardSize: 'large' })

    const original = await engine.listViews(fixture.baseId, fixture.tableId)
    expect(
      original.find((view) => view.viewId === saved.viewId)?.config.gallery
    ).toEqual(saved.config.gallery)
  })
})
