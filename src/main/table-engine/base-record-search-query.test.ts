import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  CatalogField,
  CatalogTable,
  FieldDefinition,
  FieldType
} from '@shared/catalog/catalog-types'
import {
  quoteSqliteIdentifier,
  toPhysicalColumnName,
  toPhysicalTableName
} from '@shared/identifiers/sql-identifier-guard'
import { BaseRecordSearchQuery } from './base-record-search-query'
import { TableEngine } from './table-engine'

const temporaryDirectories: string[] = []
const engines: TableEngine[] = []

function createEngine(): TableEngine {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-base-search-'))
  temporaryDirectories.push(directory)
  const engine = new TableEngine({ databasePath: join(directory, 'workspace.jimo.sqlite') })
  engines.push(engine)
  return engine
}

afterEach(() => {
  for (const engine of engines.splice(0)) {
    try {
      engine.close()
    } catch {
      // A test may already have closed it.
    }
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

async function addField(
  engine: TableEngine,
  baseId: string,
  tableId: string,
  displayName: string,
  fieldType: FieldType,
  definition?: FieldDefinition
): Promise<CatalogField> {
  return engine.createField({
    baseId,
    tableId,
    displayName,
    fieldType,
    ...(definition === undefined ? {} : { definition })
  })
}

async function addRecord(
  engine: TableEngine,
  baseId: string,
  tableId: string,
  fields: Record<string, unknown>
): Promise<string> {
  const result = await engine.commitChangeSet(baseId, tableId, {
    operations: [{ kind: 'CREATE', fields }]
  })
  const record = result.records[0]
  if (!record) {
    throw new Error('Expected a created record')
  }
  return record.id
}

async function createTable(
  engine: TableEngine,
  baseId: string,
  displayName: string
): Promise<CatalogTable> {
  return engine.createTable({ baseId, displayName })
}

function setUpdatedAt(
  engine: TableEngine,
  tableId: string,
  recordId: string,
  updatedAt: string
): void {
  const table = quoteSqliteIdentifier(toPhysicalTableName(tableId))
  engine.database.run(
    `UPDATE ${table} SET "_updated_at" = ? WHERE "_id" = ?`,
    updatedAt,
    recordId
  )
}

describe('BaseRecordSearchQuery', () => {
  it('searches across short/long/url/email/select fields and labels matched options', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Search Base' })
    const table = await createTable(engine, base.baseId, 'Tasks')
    const title = await addField(engine, base.baseId, table.tableId, 'Title', 'short_text')
    const notes = await addField(engine, base.baseId, table.tableId, 'Notes', 'long_text')
    const link = await addField(engine, base.baseId, table.tableId, 'Link', 'url')
    const email = await addField(engine, base.baseId, table.tableId, 'Email', 'email')
    const status = await addField(engine, base.baseId, table.tableId, 'Status', 'single_select', {
      type: 'single_select',
      config: {
        options: [
          { key: 'todo', label: '待处理', color: 'blue' },
          { key: 'done', label: '已完成', color: 'green' }
        ]
      },
      nullable: true,
      defaultValue: null
    })
    const tags = await addField(engine, base.baseId, table.tableId, 'Tags', 'multi_select', {
      type: 'multi_select',
      config: {
        options: [
          { key: 'urgent', label: '紧急', color: 'red' },
          { key: 'front', label: '前端', color: 'blue' }
        ]
      },
      nullable: true,
      defaultValue: null
    })
    const count = await addField(engine, base.baseId, table.tableId, 'Count', 'integer')

    const alphaId = await addRecord(engine, base.baseId, table.tableId, {
      [title.fieldId]: 'Alpha task',
      [notes.fieldId]: 'A long note with needle inside',
      [link.fieldId]: 'https://example.com/needle-path',
      [email.fieldId]: 'needle@example.com',
      [status.fieldId]: 'todo',
      [tags.fieldId]: ['urgent', 'front'],
      [count.fieldId]: 123
    })
    await addRecord(engine, base.baseId, table.tableId, {
      [title.fieldId]: 'Beta task',
      [notes.fieldId]: 'nothing here',
      [link.fieldId]: 'https://example.com/other',
      [email.fieldId]: 'beta@example.com',
      [status.fieldId]: 'done',
      [tags.fieldId]: ['front'],
      [count.fieldId]: 456
    })

    const query = engine.baseRecordSearch

    const byTitle = query.searchBaseRecords(base.baseId, 'Alpha')
    expect(byTitle.keyword).toBe('Alpha')
    expect(byTitle.items).toHaveLength(1)
    expect(byTitle.items[0]).toMatchObject({
      baseId: base.baseId,
      tableId: table.tableId,
      tableName: 'Tasks',
      recordId: alphaId,
      recordLabel: 'Alpha task',
      matchedFieldId: title.fieldId,
      matchedFieldName: 'Title',
      matchedFieldType: 'short_text',
      snippet: 'Alpha task',
      matchCount: 1
    })

    const byNotes = query.searchBaseRecords(base.baseId, 'needle inside')
    expect(byNotes.items[0]).toMatchObject({
      matchedFieldId: notes.fieldId,
      matchedFieldType: 'long_text'
    })
    expect(byNotes.items[0]?.snippet).toContain('needle inside')

    const byUrl = query.searchBaseRecords(base.baseId, 'example.com/needle')
    expect(byUrl.items[0]).toMatchObject({
      matchedFieldId: link.fieldId,
      matchedFieldType: 'url'
    })

    const byEmail = query.searchBaseRecords(base.baseId, 'needle@example')
    expect(byEmail.items[0]).toMatchObject({
      matchedFieldId: email.fieldId,
      matchedFieldType: 'email'
    })

    const bySelectLabel = query.searchBaseRecords(base.baseId, '待处理')
    expect(bySelectLabel.items).toHaveLength(1)
    expect(bySelectLabel.items[0]).toMatchObject({
      matchedFieldId: status.fieldId,
      matchedFieldType: 'single_select',
      snippet: '待处理'
    })

    const bySelectKey = query.searchBaseRecords(base.baseId, 'TODO')
    expect(bySelectKey.items).toHaveLength(1)
    expect(bySelectKey.items[0]).toMatchObject({
      matchedFieldId: status.fieldId,
      snippet: '待处理'
    })

    const byMultiLabel = query.searchBaseRecords(base.baseId, '紧急')
    expect(byMultiLabel.items).toHaveLength(1)
    expect(byMultiLabel.items[0]).toMatchObject({
      matchedFieldId: tags.fieldId,
      matchedFieldType: 'multi_select',
      snippet: '紧急, 前端'
    })

    const byMultiKey = query.searchBaseRecords(base.baseId, 'URGENT')
    expect(byMultiKey.items).toHaveLength(1)
    expect(byMultiKey.items[0]).toMatchObject({
      matchedFieldId: tags.fieldId,
      snippet: '紧急, 前端'
    })

    // Non-searchable field types are never queried.
    const byInteger = query.searchBaseRecords(base.baseId, '123')
    expect(byInteger.items).toEqual([])
    expect(byInteger.searchedTableCount).toBe(1)
    expect(byInteger.totalTableCount).toBe(1)
  })

  it('matches all searched fields, prefers the label field, and uses readable type priority', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Priority Base' })
    const table = await createTable(engine, base.baseId, 'Priority')
    const order = await addField(engine, base.baseId, table.tableId, 'Order', 'integer')
    const title = await addField(engine, base.baseId, table.tableId, 'Title', 'short_text')
    const notes = await addField(engine, base.baseId, table.tableId, 'Notes', 'long_text')
    const status = await addField(engine, base.baseId, table.tableId, 'Status', 'single_select', {
      type: 'single_select',
      config: { options: [{ key: 'hot', label: 'hot label', color: 'red' }] },
      nullable: true,
      defaultValue: null
    })
    await addRecord(engine, base.baseId, table.tableId, {
      [order.fieldId]: 42,
      [title.fieldId]: 'hot title',
      [notes.fieldId]: 'hot notes',
      [status.fieldId]: 'hot'
    })

    const response = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'hot')
    expect(response.items).toHaveLength(1)
    // The first readable field (integer Order) wins as the label even though it is not searched.
    expect(response.items[0]).toMatchObject({
      recordLabel: '42',
      matchedFieldId: title.fieldId,
      matchedFieldName: 'Title',
      matchCount: 3
    })
  })

  it('escapes LIKE wildcards and parameterizes SQL injection payloads', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Escape Base' })
    const table = await createTable(engine, base.baseId, 'Escapes')
    const text = await addField(engine, base.baseId, table.tableId, 'Text', 'short_text')
    const values = [
      '100% done',
      '100 done',
      'under_score',
      'underXscore',
      'back\\slash',
      "x' OR 1=1 --",
      "literal %' OR 1=1 --"
    ]
    for (const value of values) {
      await addRecord(engine, base.baseId, table.tableId, { [text.fieldId]: value })
    }
    const query = engine.baseRecordSearch

    const percent = query.searchBaseRecords(base.baseId, '100%')
    expect(percent.items.map((item) => item.recordLabel)).toEqual(['100% done'])

    const underscore = query.searchBaseRecords(base.baseId, 'under_score')
    expect(underscore.items.map((item) => item.recordLabel)).toEqual(['under_score'])

    const backslash = query.searchBaseRecords(base.baseId, 'back\\slash')
    expect(backslash.items.map((item) => item.recordLabel)).toEqual(['back\\slash'])

    const injection = query.searchBaseRecords(base.baseId, "x' OR 1=1 --")
    expect(injection.items.map((item) => item.recordLabel)).toEqual(["x' OR 1=1 --"])

    const wildcardInjection = query.searchBaseRecords(base.baseId, "%' OR 1=1 --")
    expect(wildcardInjection.items.map((item) => item.recordLabel)).toEqual([
      "literal %' OR 1=1 --"
    ])
  })

  it('isolates bases, soft-deleted tables and soft-deleted records', async () => {
    const engine = createEngine()
    const base1 = await engine.createBase({ displayName: 'Base One' })
    const base2 = await engine.createBase({ displayName: 'Base Two' })

    const active = await createTable(engine, base1.baseId, 'Active')
    const activeText = await addField(engine, base1.baseId, active.tableId, 'Text', 'short_text')
    const liveId = await addRecord(engine, base1.baseId, active.tableId, {
      [activeText.fieldId]: 'ghost live'
    })
    const deletedId = await addRecord(engine, base1.baseId, active.tableId, {
      [activeText.fieldId]: 'ghost deleted'
    })
    await engine.commitChangeSet(base1.baseId, active.tableId, {
      operations: [{ kind: 'DELETE', recordId: deletedId }]
    })

    const trashed = await createTable(engine, base1.baseId, 'Trashed')
    const trashedText = await addField(engine, base1.baseId, trashed.tableId, 'Text', 'short_text')
    await addRecord(engine, base1.baseId, trashed.tableId, {
      [trashedText.fieldId]: 'ghost trashed table'
    })
    await engine.softDeleteTable(base1.baseId, trashed.tableId)

    const other = await createTable(engine, base2.baseId, 'Other')
    const otherText = await addField(engine, base2.baseId, other.tableId, 'Text', 'short_text')
    await addRecord(engine, base2.baseId, other.tableId, {
      [otherText.fieldId]: 'ghost other base'
    })

    const first = engine.baseRecordSearch.searchBaseRecords(base1.baseId, 'ghost')
    expect(first.items.map((item) => item.recordId)).toEqual([liveId])
    expect(first.totalTableCount).toBe(1)
    expect(first.searchedTableCount).toBe(1)

    const second = engine.baseRecordSearch.searchBaseRecords(base2.baseId, 'ghost')
    expect(second.items.map((item) => item.tableId)).toEqual([other.tableId])

    await expect(
      Promise.resolve().then(() =>
        engine.baseRecordSearch.searchBaseRecords(base1.baseId, 'ghost', {
          tableIds: [trashed.tableId]
        })
      )
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      Promise.resolve().then(() =>
        engine.baseRecordSearch.searchBaseRecords(base1.baseId, 'ghost', {
          tableIds: ['tbl_missing']
        })
      )
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('orders tables by display order, honors tableIds and preferredTableId, and ranks ties', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Order Base' })
    const first = await createTable(engine, base.baseId, 'First')
    const second = await createTable(engine, base.baseId, 'Second')
    const firstTitle = await addField(engine, base.baseId, first.tableId, 'Title', 'short_text')
    const firstNotes = await addField(engine, base.baseId, first.tableId, 'Notes', 'long_text')
    const secondTitle = await addField(engine, base.baseId, second.tableId, 'Title', 'short_text')

    const firstExact = await addRecord(engine, base.baseId, first.tableId, {
      [firstTitle.fieldId]: 'match'
    })
    const secondExact = await addRecord(engine, base.baseId, second.tableId, {
      [secondTitle.fieldId]: 'match'
    })
    setUpdatedAt(engine, first.tableId, firstExact, '2026-01-02T00:00:00.000Z')
    setUpdatedAt(engine, second.tableId, secondExact, '2026-01-01T00:00:00.000Z')

    const firstPrefix = await addRecord(engine, base.baseId, first.tableId, {
      [firstTitle.fieldId]: 'match prefix'
    })
    const firstSubstring = await addRecord(engine, base.baseId, first.tableId, {
      [firstTitle.fieldId]: 'xmatch'
    })
    const firstNonTitle = await addRecord(engine, base.baseId, first.tableId, {
      [firstTitle.fieldId]: 'no title hit',
      [firstNotes.fieldId]: 'match body'
    })
    setUpdatedAt(engine, first.tableId, firstPrefix, '2026-01-03T00:00:00.000Z')
    setUpdatedAt(engine, first.tableId, firstSubstring, '2026-01-04T00:00:00.000Z')
    setUpdatedAt(engine, first.tableId, firstNonTitle, '2026-01-05T00:00:00.000Z')

    const ranked = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'match', {
      limit: 10,
      limitPerTable: 10
    })
    // title tier: exact (newer first) -> prefix -> substring -> non-title
    expect(ranked.items.map((item) => item.recordId)).toEqual([
      firstExact,
      secondExact,
      firstPrefix,
      firstSubstring,
      firstNonTitle
    ])

    const preferred = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'match', {
      limit: 10,
      limitPerTable: 10,
      preferredTableId: second.tableId
    })
    expect(preferred.items.slice(0, 2).map((item) => item.recordId)).toEqual([
      secondExact,
      firstExact
    ])

    const filtered = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'match', {
      limit: 10,
      limitPerTable: 10,
      tableIds: [second.tableId]
    })
    expect(filtered.items.map((item) => item.tableId)).toEqual([second.tableId])
    expect(filtered.items[0]?.tableName).toBe('Second')
  })

  it('breaks updatedAt and recordId ties deterministically', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Tie Base' })
    const table = await createTable(engine, base.baseId, 'Ties')
    const title = await addField(engine, base.baseId, table.tableId, 'Title', 'short_text')
    const beta = await addRecord(engine, base.baseId, table.tableId, { [title.fieldId]: 'tie' })
    const alpha = await addRecord(engine, base.baseId, table.tableId, { [title.fieldId]: 'tie' })
    const sameTime = '2026-02-01T00:00:00.000Z'
    setUpdatedAt(engine, table.tableId, beta, sameTime)
    setUpdatedAt(engine, table.tableId, alpha, sameTime)

    const response = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'tie')
    const expected = [alpha, beta].sort((left, right) => left.localeCompare(right))
    expect(response.items.map((item) => item.recordId)).toEqual(expected)
  })

  it('reports limit, per_table_limit and no truncation accurately without COUNT(*)', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Truncate Base' })
    const first = await createTable(engine, base.baseId, 'First')
    const second = await createTable(engine, base.baseId, 'Second')
    const firstTitle = await addField(engine, base.baseId, first.tableId, 'Title', 'short_text')
    const secondTitle = await addField(engine, base.baseId, second.tableId, 'Title', 'short_text')
    for (let index = 0; index < 6; index += 1) {
      await addRecord(engine, base.baseId, first.tableId, {
        [firstTitle.fieldId]: `per-table ${index}`
      })
    }
    await addRecord(engine, base.baseId, second.tableId, {
      [secondTitle.fieldId]: 'per-table extra'
    })

    const allSql: string[] = []
    const originalAll = engine.database.all.bind(engine.database)
    vi.spyOn(engine.database, 'all').mockImplementation(((sql: string, ...params: never[]) => {
      allSql.push(sql)
      return (originalAll as (...args: unknown[]) => unknown)(sql, ...params)
    }) as never)

    const perTable = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'per-table', {
      tableIds: [first.tableId]
    })
    expect(perTable.items).toHaveLength(5)
    expect(perTable.truncated).toBe(true)
    expect(perTable.truncatedReason).toBe('per_table_limit')
    const searchSql = allSql.filter((sql) => /FROM\s+"?jtd_/i.test(sql))
    expect(searchSql.length).toBeGreaterThan(0)
    expect(allSql.some((sql) => /COUNT\s*\(/i.test(sql))).toBe(false)
    expect(searchSql.every((sql) => /ORDER BY rowid DESC/i.test(sql))).toBe(true)
    expect(searchSql.every((sql) => /LIMIT \?/i.test(sql))).toBe(true)

    vi.restoreAllMocks()
    const globalLimit = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'per-table', {
      limit: 3,
      limitPerTable: 5
    })
    expect(globalLimit.items).toHaveLength(3)
    expect(globalLimit.truncated).toBe(true)
    expect(globalLimit.truncatedReason).toBe('limit')

    const remainingTables = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'per-table', {
      limit: 6,
      limitPerTable: 6
    })
    // First table has 6 matches (all), second table still remains after the global cap.
    expect(remainingTables.items).toHaveLength(6)
    expect(remainingTables.truncated).toBe(true)
    expect(remainingTables.truncatedReason).toBe('limit')
    expect(remainingTables.searchedTableCount).toBe(1)
    expect(remainingTables.totalTableCount).toBe(2)

    const exact = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'per-table', {
      limit: 10,
      limitPerTable: 10
    })
    expect(exact.items).toHaveLength(7)
    expect(exact.truncated).toBe(false)
    expect(exact.truncatedReason).toBeUndefined()
  })

  it('scans large tables in bounded rowid chunks and stops on the time budget', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Chunk Base' })
    const table = await createTable(engine, base.baseId, 'Big')
    const title = await addField(engine, base.baseId, table.tableId, 'Title', 'short_text')
    const ids: string[] = []
    for (let index = 0; index < 9; index += 1) {
      const recordId = await addRecord(engine, base.baseId, table.tableId, {
        [title.fieldId]: index % 2 === 0 ? `chunk hit ${index}` : `chunk miss ${index}`
      })
      ids.push(recordId)
      setUpdatedAt(
        engine,
        table.tableId,
        recordId,
        new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString()
      )
    }
    const chunkedQuery = new BaseRecordSearchQuery(engine.database, engine.catalog, {
      rowScanChunkSize: 2,
      timeBudgetMs: 10_000
    })
    const chunked = chunkedQuery.searchBaseRecords(base.baseId, 'chunk hit', {
      limit: 20,
      limitPerTable: 5
    })
    // Newest matching rows first; 5 matches exist (indices 8,6,4,2,0).
    expect(chunked.items.map((item) => item.recordId)).toEqual([
      ids[8],
      ids[6],
      ids[4],
      ids[2],
      ids[0]
    ])
    expect(chunked.truncated).toBe(false)

    const chunkSql: string[] = []
    const originalAll = engine.database.all.bind(engine.database)
    vi.spyOn(engine.database, 'all').mockImplementation(((sql: string, ...params: never[]) => {
      chunkSql.push(sql)
      return (originalAll as (...args: unknown[]) => unknown)(sql, ...params)
    }) as never)
    new BaseRecordSearchQuery(engine.database, engine.catalog, {
      rowScanChunkSize: 2,
      timeBudgetMs: 10_000
    }).searchBaseRecords(base.baseId, 'chunk hit', { limit: 20, limitPerTable: 5 })
    const chunkScans = chunkSql.filter((sql) => /LIMIT \?/i.test(sql))
    expect(chunkScans.length).toBeGreaterThan(1)
    expect(chunkScans.every((sql) => /rowid <= \? AND rowid > \?/i.test(sql))).toBe(true)
    vi.restoreAllMocks()

    const timedQuery = new BaseRecordSearchQuery(engine.database, engine.catalog, {
      rowScanChunkSize: 2,
      timeBudgetMs: 0
    })
    const timed = timedQuery.searchBaseRecords(base.baseId, 'chunk hit', {
      limit: 20,
      limitPerTable: 5
    })
    expect(timed.truncated).toBe(true)
    expect(timed.truncatedReason).toBe('time_budget')
    expect(timed.items.length).toBeGreaterThan(0)
    expect(timed.items.length).toBeLessThan(5)
    expect(timed.searchedTableCount).toBe(1)
    expect(timed.searchedTableCount).toBeLessThanOrEqual(timed.totalTableCount)

    // Time budget also stops before starting a subsequent table.
    const second = await createTable(engine, base.baseId, 'Second')
    const secondTitle = await addField(engine, base.baseId, second.tableId, 'Title', 'short_text')
    await addRecord(engine, base.baseId, second.tableId, { [secondTitle.fieldId]: 'chunk hit late' })
    const acrossTables = timedQuery.searchBaseRecords(base.baseId, 'chunk hit', {
      limit: 20,
      limitPerTable: 5
    })
    expect(acrossTables.truncated).toBe(true)
    expect(acrossTables.truncatedReason).toBe('time_budget')
    expect(acrossTables.searchedTableCount).toBe(1)
    expect(acrossTables.totalTableCount).toBe(2)
  })

  it('normalizes snippets to one line, caps them at 120 chars, and handles select labels', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Snippet Base' })
    const table = await createTable(engine, base.baseId, 'Snippets')
    const title = await addField(engine, base.baseId, table.tableId, 'Title', 'short_text')
    const notes = await addField(engine, base.baseId, table.tableId, 'Notes', 'long_text')
    const longPrefix = 'p'.repeat(90)
    const longSuffix = 's'.repeat(90)
    const recordId = await addRecord(engine, base.baseId, table.tableId, {
      [title.fieldId]: 'Snippet title',
      [notes.fieldId]: `${longPrefix}\n\tneedle marker ${longSuffix}`
    })

    const response = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'needle marker')
    expect(response.items).toHaveLength(1)
    const item = response.items[0]
    expect(item?.recordId).toBe(recordId)
    expect(item?.snippet).toContain('needle marker')
    expect(item?.snippet).not.toMatch(/\s{2,}/)
    expect(item?.snippet).not.toContain('\n')
    expect(item?.snippet.length).toBeLessThanOrEqual(120)
    expect(item?.snippet.startsWith('…')).toBe(true)
    expect(item?.snippet.endsWith('…')).toBe(true)
  })

  it('validates inputs and option boundaries', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Validation Base' })
    const table = await createTable(engine, base.baseId, 'Valid')
    const title = await addField(engine, base.baseId, table.tableId, 'Title', 'short_text')
    await addRecord(engine, base.baseId, table.tableId, { [title.fieldId]: 'valid row' })

    const run = (keyword: string, options?: unknown) =>
      engine.baseRecordSearch.searchBaseRecords(
        base.baseId,
        keyword,
        options as Parameters<BaseRecordSearchQuery['searchBaseRecords']>[2]
      )

    expect(() => engine.baseRecordSearch.searchBaseRecords('base_missing', 'x')).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' })
    )
    expect(() =>
      engine.baseRecordSearch.searchBaseRecords('not a base id', 'x')
    ).toThrow(expect.objectContaining({ code: 'INVALID_IDENTIFIER' }))
    expect(() =>
      engine.baseRecordSearch.searchBaseRecords(base.baseId, 123 as unknown as string)
    ).toThrow(expect.objectContaining({ code: 'INVALID_QUERY' }))
    expect(() => run('')).toThrow(expect.objectContaining({ code: 'INVALID_QUERY' }))
    expect(() => run('   ')).toThrow(expect.objectContaining({ code: 'INVALID_QUERY' }))
    expect(() => run('a'.repeat(201))).toThrow(expect.objectContaining({ code: 'INVALID_QUERY' }))
    expect(run(`  ${'a'.repeat(200)}  `).keyword).toBe('a'.repeat(200))
    expect(run('  valid  ').keyword).toBe('valid')

    for (const badOptions of [null, [], 'opts', 42]) {
      expect(() => run('valid', badOptions)).toThrow(
        expect.objectContaining({ code: 'INVALID_PAYLOAD' })
      )
    }
    for (const limit of [0, 101, 1.5, '5', null]) {
      expect(() => run('valid', { limit })).toThrow(
        expect.objectContaining({ code: 'INVALID_PAYLOAD' })
      )
    }
    for (const limitPerTable of [0, 51, 2.5, '5', null]) {
      expect(() => run('valid', { limitPerTable })).toThrow(
        expect.objectContaining({ code: 'INVALID_PAYLOAD' })
      )
    }
    expect(() => run('valid', { tableIds: [] })).toThrow(
      expect.objectContaining({ code: 'INVALID_PAYLOAD' })
    )
    expect(() => run('valid', { tableIds: Array.from({ length: 51 }, (_, i) => `tbl_${i}`) })).toThrow(
      expect.objectContaining({ code: 'INVALID_PAYLOAD' })
    )
    expect(() => run('valid', { tableIds: [table.tableId, table.tableId] })).toThrow(
      expect.objectContaining({ code: 'INVALID_PAYLOAD' })
    )
    expect(() => run('valid', { tableIds: ['bad id'] })).toThrow(
      expect.objectContaining({ code: 'INVALID_PAYLOAD' })
    )
    expect(() => run('valid', { tableIds: 'tbl_x' })).toThrow(
      expect.objectContaining({ code: 'INVALID_PAYLOAD' })
    )
    expect(() => run('valid', { preferredTableId: 'bad id' })).toThrow()
    expect(run('valid', { limit: 1, limitPerTable: 1 }).items).toHaveLength(1)
  })

  it('skips tables with no effective predicate while still counting them as searched', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Skip Base' })
    const emptySelect = await createTable(engine, base.baseId, 'SelectOnly')
    const status = await addField(
      engine,
      base.baseId,
      emptySelect.tableId,
      'Status',
      'single_select',
      {
        type: 'single_select',
        config: { options: [{ key: 'todo', label: 'Todo', color: 'blue' }] },
        nullable: true,
        defaultValue: null
      }
    )
    await addRecord(engine, base.baseId, emptySelect.tableId, { [status.fieldId]: 'todo' })

    const numeric = await createTable(engine, base.baseId, 'NumericOnly')
    const amount = await addField(engine, base.baseId, numeric.tableId, 'Amount', 'decimal')
    await addRecord(engine, base.baseId, numeric.tableId, { [amount.fieldId]: 12.5 })

    const all = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'never-present')
    expect(all.items).toEqual([])
    expect(all.searchedTableCount).toBe(2)
    expect(all.totalTableCount).toBe(2)

    // A select field with zero matching options is omitted from SQL entirely.
    const sql: string[] = []
    const originalAll = engine.database.all.bind(engine.database)
    vi.spyOn(engine.database, 'all').mockImplementation(((statement: string, ...params: never[]) => {
      sql.push(statement)
      return (originalAll as (...args: unknown[]) => unknown)(statement, ...params)
    }) as never)
    engine.baseRecordSearch.searchBaseRecords(base.baseId, 'no-option-match')
    expect(sql.some((statement) => /FROM\s+"?jtd_/i.test(statement))).toBe(false)
    vi.restoreAllMocks()
  })

  it('uses endpoint lookups without aggregate scans and keeps reverse rowid scans temp-btree free', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Plan Base' })
    const table = await createTable(engine, base.baseId, 'Plan')
    const title = await addField(engine, base.baseId, table.tableId, 'Title', 'short_text')
    for (let index = 0; index < 8; index += 1) {
      await addRecord(engine, base.baseId, table.tableId, {
        [title.fieldId]: `plan hit ${index}`
      })
    }

    const getSql: string[] = []
    const allSql: string[] = []
    const originalGet = engine.database.get.bind(engine.database)
    const originalAll = engine.database.all.bind(engine.database)
    vi.spyOn(engine.database, 'get').mockImplementation(((statement: string, ...params: never[]) => {
      getSql.push(statement)
      return (originalGet as (...args: unknown[]) => unknown)(statement, ...params)
    }) as never)
    vi.spyOn(engine.database, 'all').mockImplementation(((statement: string, ...params: never[]) => {
      allSql.push(statement)
      return (originalAll as (...args: unknown[]) => unknown)(statement, ...params)
    }) as never)
    let result: ReturnType<TableEngine['baseRecordSearch']['searchBaseRecords']>
    try {
      result = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'plan hit')
    } finally {
      vi.restoreAllMocks()
    }
    expect(result.items.length).toBeGreaterThan(0)

    const endpointSql = getSql.find(
      (statement) => /AS min_id/i.test(statement) && /AS max_id/i.test(statement)
    )
    expect(endpointSql).toBeDefined()
    expect(endpointSql).toContain('ORDER BY rowid ASC LIMIT 1')
    expect(endpointSql).toContain('ORDER BY rowid DESC LIMIT 1')
    expect(endpointSql).not.toMatch(/\bMIN\s*\(rowid\)/i)
    expect(endpointSql).not.toMatch(/\bMAX\s*\(rowid\)/i)

    const endpointPlan = engine.database
      .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${endpointSql}`)
      .map((row) => row.detail)
    expect(endpointPlan.join('\n')).not.toMatch(/USE TEMP B-TREE/i)
    expect(endpointPlan.filter((detail) => detail.startsWith('SCALAR SUBQUERY '))).toHaveLength(2)
    const endpointProbes = endpointPlan.filter(
      (detail) => /^(?:SCAN|SEARCH) /.test(detail) && detail !== 'SCAN CONSTANT ROW'
    )
    expect(endpointProbes).toHaveLength(2)
    for (const detail of endpointProbes) {
      expect(detail).toMatch(/^(?:SCAN|SEARCH) /)
    }

    // Bytecode has no aggregate step; each LIMIT 1 guard jumps straight to Return after the
    // endpoint row, so neither scalar subquery can fall into a full-table Next/Prev loop.
    const endpointOpcodes = engine.database.all<{ opcode: string; p2: number | bigint }>(
      `EXPLAIN ${endpointSql}`
    )
    expect(endpointOpcodes.some((operation) => operation.opcode === 'AggStep')).toBe(false)
    expect(endpointOpcodes.filter((operation) => operation.opcode === 'Last')).toHaveLength(1)
    const limitGuards = endpointOpcodes.filter((operation) => operation.opcode === 'DecrJumpZero')
    expect(limitGuards).toHaveLength(2)
    for (const guard of limitGuards) {
      const target = endpointOpcodes[Number(guard.p2)]
      expect(target?.opcode).toBe('Return')
    }

    const searchSql = allSql.filter((statement) => /FROM\s+"?jtd_/i.test(statement))
    expect(searchSql.length).toBeGreaterThan(0)
    for (const statement of searchSql) {
      expect(statement).toMatch(/ORDER BY rowid DESC/i)
      const plan = engine.database
        .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${statement}`)
        .map((row) => row.detail)
        .join('\n')
      expect(plan).not.toMatch(/USE TEMP B-TREE/i)
      expect(plan).toMatch(/SCAN|SEARCH/)
    }
  })

  it('checks the time budget before starting subsequent tables', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Budget Base' })
    const first = await createTable(engine, base.baseId, 'First')
    const second = await createTable(engine, base.baseId, 'Second')
    const firstTitle = await addField(engine, base.baseId, first.tableId, 'Title', 'short_text')
    const secondTitle = await addField(engine, base.baseId, second.tableId, 'Title', 'short_text')
    const firstId = await addRecord(engine, base.baseId, first.tableId, {
      [firstTitle.fieldId]: 'budget hit first'
    })
    await addRecord(engine, base.baseId, second.tableId, {
      [secondTitle.fieldId]: 'budget hit second'
    })
    const query = new BaseRecordSearchQuery(engine.database, engine.catalog, {
      timeBudgetMs: 0
    })
    const response = query.searchBaseRecords(base.baseId, 'budget hit')
    expect(response.items.map((item) => item.recordId)).toEqual([firstId])
    expect(response.truncated).toBe(true)
    expect(response.truncatedReason).toBe('time_budget')
    expect(response.searchedTableCount).toBe(1)
    expect(response.totalTableCount).toBe(2)
  })

  it('uses ASCII-only case folding consistently across SQL text, select options and snippets', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Case Base' })
    const table = await createTable(engine, base.baseId, 'Case')
    const title = await addField(engine, base.baseId, table.tableId, 'Title', 'short_text')
    const status = await addField(engine, base.baseId, table.tableId, 'Status', 'single_select', {
      type: 'single_select',
      config: {
        options: [
          { key: 'fruit_key', label: 'Äpfel', color: 'green' },
          { key: 'cyr_key', label: 'Привет', color: 'blue' }
        ]
      },
      nullable: true,
      defaultValue: null
    })
    const tags = await addField(engine, base.baseId, table.tableId, 'Tags', 'multi_select', {
      type: 'multi_select',
      config: {
        options: [
          { key: 'fruit_tag', label: 'Äpfel', color: 'green' },
          { key: 'cyr_tag', label: 'Привет', color: 'blue' }
        ]
      },
      nullable: true,
      defaultValue: null
    })
    const apfelId = await addRecord(engine, base.baseId, table.tableId, {
      [title.fieldId]: 'Äpfel Baum',
      [status.fieldId]: 'fruit_key',
      [tags.fieldId]: ['fruit_tag']
    })
    const asciiId = await addRecord(engine, base.baseId, table.tableId, {
      [title.fieldId]: 'Apfel plain',
      [status.fieldId]: null,
      [tags.fieldId]: null
    })
    const cyrId = await addRecord(engine, base.baseId, table.tableId, {
      [title.fieldId]: 'Привет мир',
      [status.fieldId]: 'cyr_key',
      [tags.fieldId]: ['cyr_tag']
    })
    const query = engine.baseRecordSearch

    const exactAccented = query.searchBaseRecords(base.baseId, 'Äpf')
    expect(exactAccented.items.map((item) => item.recordId)).toEqual([apfelId])
    expect(exactAccented.items[0]).toMatchObject({
      recordLabel: 'Äpfel Baum',
      matchCount: 3
    })
    expect(exactAccented.items[0]?.snippet).toContain('Äpf')
    expect(query.searchBaseRecords(base.baseId, 'äpf').items).toEqual([])

    const asciiFolded = query.searchBaseRecords(base.baseId, 'APFEL')
    expect(asciiFolded.items.map((item) => item.recordId)).toEqual([asciiId])
    expect(asciiFolded.items[0]?.recordLabel).toBe('Apfel plain')

    const exactCyrillic = query.searchBaseRecords(base.baseId, 'Привет')
    expect(exactCyrillic.items.map((item) => item.recordId)).toEqual([cyrId])
    expect(exactCyrillic.items[0]).toMatchObject({
      recordLabel: 'Привет мир',
      matchCount: 3
    })
    expect(query.searchBaseRecords(base.baseId, 'привет').items).toEqual([])
  })

  it('omits soft-deleted records and uses physical identifiers safely', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: 'Physical Base' })
    const table = await createTable(engine, base.baseId, 'Physical')
    const text = await addField(engine, base.baseId, table.tableId, 'Text', 'short_text')
    const withWildcard = await addRecord(engine, base.baseId, table.tableId, {
      [text.fieldId]: 'safe payload'
    })
    const deleted = await addRecord(engine, base.baseId, table.tableId, {
      [text.fieldId]: 'safe payload deleted'
    })
    await engine.commitChangeSet(base.baseId, table.tableId, {
      operations: [{ kind: 'DELETE', recordId: deleted }]
    })
    const response = engine.baseRecordSearch.searchBaseRecords(base.baseId, 'safe payload')
    expect(response.items.map((item) => item.recordId)).toEqual([withWildcard])
    const physicalTable = toPhysicalTableName(table.tableId)
    const physicalColumn = toPhysicalColumnName(text.fieldId)
    expect(
      engine.database.get<{ count: number }>(
        `SELECT COUNT(*) AS count FROM ${quoteSqliteIdentifier(physicalTable)} WHERE ${quoteSqliteIdentifier(physicalColumn)} IS NOT NULL`
      )?.count
    ).toBe(2)
  })
})
