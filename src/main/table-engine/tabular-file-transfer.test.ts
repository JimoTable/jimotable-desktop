import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { zipSync, strToU8, unzipSync, strFromU8 } from 'fflate'
import type { CatalogField, TabularImportColumnMapping } from '@shared/catalog/catalog-types'
import { QUERY_DSL_LIMITS } from '@shared/query-dsl/query-dsl-types'
import { TableEngine } from './table-engine'
import {
  TabularFileTransferService,
  formatCellForDisplayExport,
  neutralizeDisplayCsvFormula,
  parseCsvFile
} from './tabular-file-transfer'

const temporaryDirectories: string[] = []
const engines: TableEngine[] = []

function createEngine(): TableEngine {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-tabular-'))
  temporaryDirectories.push(directory)
  const engine = new TableEngine({ databasePath: join(directory, 'workspace.sqlite') })
  engines.push(engine)
  return engine
}

function base64(value: string | Uint8Array): string {
  return Buffer.from(value).toString('base64')
}

async function createTableFixture(
  engine: TableEngine,
  displayName: string,
  includeUniqueCode = false
): Promise<{
  baseId: string
  tableId: string
  title: CatalogField
  amount: CatalogField
  note: CatalogField
  code?: CatalogField
}> {
  const base = await engine.createBase({ displayName: 'Tabular test' })
  const table = await engine.createTable({ baseId: base.baseId, displayName })
  const title = await engine.createField({
    baseId: base.baseId,
    tableId: table.tableId,
    displayName: '标题',
    fieldType: 'short_text'
  })
  const amount = await engine.createField({
    baseId: base.baseId,
    tableId: table.tableId,
    displayName: '数量',
    fieldType: 'integer'
  })
  const note = await engine.createField({
    baseId: base.baseId,
    tableId: table.tableId,
    displayName: '备注',
    fieldType: 'long_text'
  })
  const code = includeUniqueCode
    ? await engine.createField({
        baseId: base.baseId,
        tableId: table.tableId,
        displayName: '编码',
        fieldType: 'short_text',
        unique: true
      })
    : undefined
  return { baseId: base.baseId, tableId: table.tableId, title, amount, note, code }
}

function mappingsFor(
  headers: string[],
  fields: CatalogField[]
): TabularImportColumnMapping[] {
  return headers.map((header) => ({
    sourceHeader: header,
    targetFieldId: fields.find((field) => field.displayName === header)?.fieldId ?? null
  }))
}

afterEach(() => {
  for (const engine of engines.splice(0)) {
    engine.close()
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('tabular file transfer', () => {
  it('parses RFC4180 CSV with Chinese, quotes and embedded newlines', () => {
    const rows = parseCsvFile(
      '\uFEFF标题,备注\r\n"中文, 含逗号","第一行\n第二行"\r\n"他说""你好""",ok\r\n'
    )
    expect(rows).toEqual([
      ['标题', '备注'],
      ['中文, 含逗号', '第一行\n第二行'],
      ['他说"你好"', 'ok']
    ])
  })

  it('round-trips CSV, creates fields and keeps the exported BOM', async () => {
    const engine = createEngine()
    const fixture = await createTableFixture(engine, 'CSV 表')
    const service = new TabularFileTransferService(engine)
    const csv = '标题,数量,备注\n"中文, 含逗号",42,"他说""你好"""\n'
    const preview = service.preview('csv', base64(csv))
    expect(preview.headers).toEqual(['标题', '数量', '备注'])
    expect(preview.totalRowsEstimate).toBe(1)
    expect(preview.sampleRows[0]).toMatchObject({ 标题: '中文, 含逗号', 数量: '42' })

    const result = service.executeTabularImport({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv',
      fileBytesBase64: base64(csv),
      mappings: mappingsFor(preview.headers, [fixture.title, fixture.amount, fixture.note])
    })
    expect(result.insertedCount).toBe(1)
    const query = await engine.queryRecords(fixture.baseId, fixture.tableId, {})
    expect(query.records[0]?.fields[fixture.title.fieldId]).toBe('中文, 含逗号')
    expect(query.records[0]?.fields[fixture.amount.fieldId]).toBe(42)

    const exported = service.exportTabular({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv'
    })
    expect(exported.fileName).toBe('CSV 表.csv')
    const text = Buffer.from(exported.bytesBase64, 'base64').toString('utf8')
    expect(text.charCodeAt(0)).toBe(0xfeff)
    expect(text).toContain('"中文, 含逗号"')
  })

  it('exports only requested fields in order and reports the row count', async () => {
    const engine = createEngine()
    const fixture = await createTableFixture(engine, '列选择表')
    await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: {
            [fixture.title.fieldId]: '标题一',
            [fixture.amount.fieldId]: 1,
            [fixture.note.fieldId]: '备注一'
          }
        },
        {
          kind: 'CREATE',
          fields: {
            [fixture.title.fieldId]: '标题二',
            [fixture.amount.fieldId]: 2,
            [fixture.note.fieldId]: '备注二'
          }
        }
      ]
    })
    const service = new TabularFileTransferService(engine)

    const csvExport = service.exportTabular({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv',
      query: { sorts: [{ fieldId: fixture.title.fieldId, direction: 'ASC' }] },
      fieldIds: [fixture.note.fieldId, fixture.title.fieldId]
    })
    expect(csvExport.rowCount).toBe(2)
    const rows = parseCsvFile(
      Buffer.from(csvExport.bytesBase64, 'base64').toString('utf8')
    )
    expect(rows[0]).toEqual(['备注', '标题'])
    expect(rows[1]).toEqual(['备注一', '标题一'])
    expect(rows[2]).toEqual(['备注二', '标题二'])

    const xlsxExport = service.exportTabular({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'xlsx',
      fieldIds: [fixture.amount.fieldId]
    })
    expect(xlsxExport.rowCount).toBe(2)
    const preview = service.preview('xlsx', xlsxExport.bytesBase64)
    expect(preview.headers).toEqual(['数量'])
    expect(preview.totalRowsEstimate).toBe(2)

    let unknownFieldError: unknown
    try {
      service.exportTabular({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        format: 'csv',
        fieldIds: ['fld_missing']
      })
    } catch (cause) {
      unknownFieldError = cause
    }
    expect(unknownFieldError).toMatchObject({ code: 'IMPORT_INVALID' })
    expect((unknownFieldError as Error).message).toContain('fld_missing')

    let emptyFieldIdsError: unknown
    try {
      service.exportTabular({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        format: 'csv',
        fieldIds: []
      })
    } catch (cause) {
      emptyFieldIdsError = cause
    }
    expect(emptyFieldIdsError).toMatchObject({ code: 'IMPORT_INVALID' })
    expect((emptyFieldIdsError as Error).message).toContain('fieldIds cannot be empty')

    let duplicateFieldIdsError: unknown
    try {
      service.exportTabular({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        format: 'csv',
        fieldIds: [fixture.title.fieldId, fixture.title.fieldId]
      })
    } catch (cause) {
      duplicateFieldIdsError = cause
    }
    expect(duplicateFieldIdsError).toMatchObject({ code: 'IMPORT_INVALID' })
    expect((duplicateFieldIdsError as Error).message).toContain('Duplicate fieldId in fieldIds')
  })

  it('round-trips XLSX for text and numeric fields', async () => {
    const engine = createEngine()
    const source = await createTableFixture(engine, '源表')
    const target = await createTableFixture(engine, '目标表')
    await engine.commitChangeSet(source.baseId, source.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: {
            [source.title.fieldId]: '中文标题',
            [source.amount.fieldId]: 7,
            [source.note.fieldId]: '带 "引号" 的备注'
          }
        }
      ]
    })
    const service = new TabularFileTransferService(engine)
    const exported = service.exportTabular({
      baseId: source.baseId,
      tableId: source.tableId,
      format: 'xlsx'
    })
    expect(exported.fileName).toBe('源表.xlsx')
    expect(exported.mimeType).toContain('spreadsheetml')

    const preview = service.preview('xlsx', exported.bytesBase64)
    expect(preview.headers).toEqual(['标题', '数量', '备注'])
    expect(preview.sampleRows[0]?.['标题']).toBe('中文标题')

    const result = service.executeTabularImport({
      baseId: target.baseId,
      tableId: target.tableId,
      format: 'xlsx',
      fileBytesBase64: exported.bytesBase64,
      mappings: mappingsFor(preview.headers, [target.title, target.amount, target.note])
    })
    expect(result.insertedCount).toBe(1)
    const query = await engine.queryRecords(target.baseId, target.tableId, {})
    expect(query.records[0]?.fields[target.title.fieldId]).toBe('中文标题')
    expect(query.records[0]?.fields[target.amount.fieldId]).toBe(7)
    expect(query.records[0]?.fields[target.note.fieldId]).toBe('带 "引号" 的备注')
  })

  it('upserts on a unique field and updates an existing row', async () => {
    const engine = createEngine()
    const fixture = await createTableFixture(engine, 'Upsert 表', true)
    const code = fixture.code as CatalogField
    const service = new TabularFileTransferService(engine)
    const first = service.executeTabularImport({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv',
      fileBytesBase64: base64('编码,标题\nA,旧标题\n'),
      mappings: [
        { sourceHeader: '编码', targetFieldId: code.fieldId },
        { sourceHeader: '标题', targetFieldId: fixture.title.fieldId }
      ],
      upsertUniqueFieldId: code.fieldId
    })
    expect(first.insertedCount).toBe(1)

    const second = service.executeTabularImport({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv',
      fileBytesBase64: base64('编码,标题\nA,新标题\n'),
      mappings: [
        { sourceHeader: '编码', targetFieldId: code.fieldId },
        { sourceHeader: '标题', targetFieldId: fixture.title.fieldId }
      ],
      upsertUniqueFieldId: code.fieldId
    })
    expect(second.updatedCount).toBe(1)
    const query = await engine.queryRecords(fixture.baseId, fixture.tableId, {})
    expect(query.totalCount).toBe(1)
    expect(query.records[0]?.fields[fixture.title.fieldId]).toBe('新标题')
  })

  it('rolls back the whole file when any row is invalid', async () => {
    const engine = createEngine()
    const fixture = await createTableFixture(engine, '原子表')
    const service = new TabularFileTransferService(engine)
    const csv = '标题,数量\n合法行,1\n非法行,not-a-number\n'
    const mappings = [
      { sourceHeader: '标题', targetFieldId: fixture.title.fieldId },
      { sourceHeader: '数量', targetFieldId: fixture.amount.fieldId }
    ]
    expect(() =>
      service.executeTabularImport({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        format: 'csv',
        fileBytesBase64: base64(csv),
        mappings
      })
    ).toThrowError(/requires an integer/)
    const query = await engine.queryRecords(fixture.baseId, fixture.tableId, {})
    expect(query.totalCount).toBe(0)
  })

  it('rolls back newly created fields when a later row fails', async () => {
    const engine = createEngine()
    const fixture = await createTableFixture(engine, '建列回滚表')
    const service = new TabularFileTransferService(engine)
    expect(() =>
      service.executeTabularImport({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        format: 'csv',
        fileBytesBase64: base64('新列,数量\n合法,1\n非法,not-a-number\n'),
        mappings: [
          {
            sourceHeader: '新列',
            targetFieldId: null,
            createField: { displayName: '新列', fieldType: 'short_text' }
          },
          { sourceHeader: '数量', targetFieldId: fixture.amount.fieldId }
        ]
      })
    ).toThrowError(/requires an integer/)
    const schema = await engine.getBaseSchema(fixture.baseId)
    const fields = schema.fieldsByTableId[fixture.tableId] ?? []
    expect(fields.some((field) => field.displayName === '新列')).toBe(false)
  })

  it('creates fields from mappings inside the same import transaction', async () => {
    const engine = createEngine()
    const fixture = await createTableFixture(engine, '建列表')
    const service = new TabularFileTransferService(engine)
    const result = service.executeTabularImport({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv',
      fileBytesBase64: base64('新列\n值\n'),
      mappings: [
        {
          sourceHeader: '新列',
          targetFieldId: null,
          createField: { displayName: '新列', fieldType: 'short_text' }
        }
      ]
    })
    expect(result.createdFieldIds).toHaveLength(1)
    const schema = await engine.getBaseSchema(fixture.baseId)
    const fields = schema.fieldsByTableId[fixture.tableId] ?? []
    expect(fields.some((field) => field.fieldId === result.createdFieldIds[0])).toBe(true)
  })

  it('rejects ZIP archives over the uncompressed byte budget', () => {
    const engine = createEngine()
    const service = new TabularFileTransferService(engine)
    const oversized = zipSync({
      'xl/worksheets/sheet1.xml': new Uint8Array(50 * 1024 * 1024 + 1)
    })
    expect(() => service.preview('xlsx', base64(oversized))).toThrowError(
      /50 MiB safety budget/
    )
  })

  it('rejects ZIP archives over the entry budget before extraction', () => {
    const engine = createEngine()
    const service = new TabularFileTransferService(engine)
    const entries: Record<string, Uint8Array> = {}
    for (let index = 0; index < 5001; index += 1) {
      entries[`f${index}.xml`] = strToU8('')
    }
    const bomb = zipSync(entries)
    expect(() => service.preview('xlsx', base64(bomb))).toThrowError(
      /more than 5000 ZIP entries/
    )
  })
})

describe('tabular export recordIds selection', () => {
  async function createRecordFixture(engine: TableEngine): Promise<{
    baseId: string
    tableId: string
    title: CatalogField
    amount: CatalogField
    note: CatalogField
    recordIdsByTitle: Record<string, string>
  }> {
    const fixture = await createTableFixture(engine, '记录导出表')
    const committed = await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: {
            [fixture.title.fieldId]: '一',
            [fixture.amount.fieldId]: 1,
            [fixture.note.fieldId]: '备注一'
          }
        },
        {
          kind: 'CREATE',
          fields: {
            [fixture.title.fieldId]: '二',
            [fixture.amount.fieldId]: 2,
            [fixture.note.fieldId]: '备注二'
          }
        },
        {
          kind: 'CREATE',
          fields: {
            [fixture.title.fieldId]: '三',
            [fixture.amount.fieldId]: 3,
            [fixture.note.fieldId]: '备注三'
          }
        }
      ]
    })
    const recordIdsByTitle: Record<string, string> = {}
    for (const record of committed.records) {
      recordIdsByTitle[String(record.fields[fixture.title.fieldId])] = record.id
    }
    return { ...fixture, recordIdsByTitle }
  }

  it('exports the exact recordIds subset in query.sorts order', async () => {
    const engine = createEngine()
    const fixture = await createRecordFixture(engine)
    const service = new TabularFileTransferService(engine)
    const ids = fixture.recordIdsByTitle
    const exported = service.exportTabular({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv',
      fieldIds: [fixture.title.fieldId, fixture.amount.fieldId],
      recordIds: [ids['三'] as string, ids['一'] as string],
      query: { sorts: [{ fieldId: fixture.amount.fieldId, direction: 'ASC' }] }
    })
    expect(exported.rowCount).toBe(2)
    const rows = parseCsvFile(
      Buffer.from(exported.bytesBase64, 'base64').toString('utf8')
    )
    expect(rows).toEqual([
      ['标题', '数量'],
      ['一', '1'],
      ['三', '3']
    ])

    const defaultOrder = service.exportTabular({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv',
      fieldIds: [fixture.title.fieldId],
      recordIds: [ids['三'] as string, ids['一'] as string]
    })
    const defaultRows = parseCsvFile(
      Buffer.from(defaultOrder.bytesBase64, 'base64').toString('utf8')
    )
    const expectedOrder = [
      [ids['一'] as string, '一'],
      [ids['三'] as string, '三']
    ]
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])))
      .map((entry) => [entry[1]])
    expect(defaultRows.slice(1)).toEqual(expectedOrder)
  })

  it('intersects recordIds with query.viewId filter and view sort order', async () => {
    const engine = createEngine()
    const fixture = await createRecordFixture(engine)
    const service = new TabularFileTransferService(engine)
    const ids = fixture.recordIdsByTitle
    const view = await engine.saveView({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      displayName: 'Amount >= 2',
      config: {
        filter: {
          kind: 'predicate',
          fieldId: fixture.amount.fieldId,
          operator: 'GTE',
          value: { type: 'INTEGER', value: 2 }
        },
        sorts: [{ fieldId: fixture.amount.fieldId, direction: 'DESC' }],
        hiddenFieldIds: [],
        columnWidths: {}
      }
    })

    const combined = service.exportTabular({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv',
      fieldIds: [fixture.title.fieldId, fixture.amount.fieldId],
      recordIds: [ids['一'] as string, ids['二'] as string, ids['三'] as string],
      query: { viewId: view.viewId }
    })
    expect(combined.rowCount).toBe(2)
    expect(
      parseCsvFile(Buffer.from(combined.bytesBase64, 'base64').toString('utf8'))
    ).toEqual([
      ['标题', '数量'],
      ['三', '3'],
      ['二', '2']
    ])

    const viewOnly = service.exportTabular({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv',
      fieldIds: [fixture.title.fieldId],
      query: { viewId: view.viewId }
    })
    expect(viewOnly.rowCount).toBe(2)
    expect(
      parseCsvFile(Buffer.from(viewOnly.bytesBase64, 'base64').toString('utf8'))
    ).toEqual([
      ['标题'],
      ['三'],
      ['二']
    ])
  })

  it('excludes soft-deleted records from a recordIds export', async () => {
    const engine = createEngine()
    const fixture = await createRecordFixture(engine)
    const service = new TabularFileTransferService(engine)
    const ids = fixture.recordIdsByTitle
    await engine.commitChangeSet(fixture.baseId, fixture.tableId, {
      operations: [{ kind: 'DELETE', recordId: ids['二'] as string }]
    })
    const exported = service.exportTabular({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv',
      fieldIds: [fixture.title.fieldId],
      recordIds: [ids['一'] as string, ids['二'] as string, ids['三'] as string],
      query: { sorts: [{ fieldId: fixture.amount.fieldId, direction: 'ASC' }] }
    })
    expect(exported.rowCount).toBe(2)
    expect(
      parseCsvFile(Buffer.from(exported.bytesBase64, 'base64').toString('utf8'))
    ).toEqual([
      ['标题'],
      ['一'],
      ['三']
    ])
  })

  it('rejects empty, duplicate, invalid and over-limit recordIds', async () => {
    const engine = createEngine()
    const fixture = await createRecordFixture(engine)
    const service = new TabularFileTransferService(engine)
    const ids = fixture.recordIdsByTitle
    const baseInput = {
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv' as const
    }
    const expectInvalid = (recordIds: unknown, messagePart: string): void => {
      let caught: unknown
      try {
        service.exportTabular({
          ...baseInput,
          recordIds: recordIds as string[]
        })
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({ code: 'IMPORT_INVALID' })
      expect((caught as Error).message).toContain(messagePart)
    }

    expectInvalid([], 'recordIds')
    expectInvalid(null, 'recordIds')
    expectInvalid([ids['一'], ids['一']], 'Duplicate recordId')
    expectInvalid(['not valid id!'], 'Invalid recordId')
    expectInvalid([5], 'recordIds entries')
    expectInvalid(
      Array.from({ length: QUERY_DSL_LIMITS.maxChangeSetOps + 1 }, () => ids['一'] as string),
      'at most'
    )
  })

  it('exports display values for selects, relations, attachments, booleans and json while raw stays default', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: '显示值导出' })
    const targetTable = await engine.createTable({ baseId: base.baseId, displayName: '客户' })
    const targetName = await engine.createField({
      baseId: base.baseId,
      tableId: targetTable.tableId,
      displayName: '名称',
      fieldType: 'short_text'
    })
    const targetCreated = await engine.commitChangeSet(base.baseId, targetTable.tableId, {
      operations: [{ kind: 'CREATE', fields: { [targetName.fieldId]: '客户甲' } }]
    })
    const targetRecordId = targetCreated.records[0]?.id as string

    const table = await engine.createTable({ baseId: base.baseId, displayName: '订单' })
    const title = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '标题',
      fieldType: 'short_text'
    })
    const amount = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '数量',
      fieldType: 'integer'
    })
    const single = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '客户级别',
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: {
          options: [
            { key: 'ka', label: 'KA大客户', color: 'blue' },
            { key: 'vip', label: 'VIP', color: 'green' }
          ]
        },
        nullable: true,
        defaultValue: null
      }
    })
    const multi = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '标签',
      fieldType: 'multi_select',
      definition: {
        type: 'multi_select',
        config: {
          options: [
            { key: 'ka', label: 'KA大客户', color: 'blue' },
            { key: 'vip', label: 'VIP', color: 'green' }
          ]
        },
        nullable: true,
        defaultValue: null
      }
    })
    const relation = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '客户',
      fieldType: 'relation',
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: targetTable.tableId,
          labelFieldId: targetName.fieldId,
          onDelete: 'RESTRICT'
        },
        nullable: true,
        defaultValue: null
      }
    })
    const attachment = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '附件',
      fieldType: 'attachment'
    })
    const flag = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '启用',
      fieldType: 'boolean'
    })
    const json = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '配置',
      fieldType: 'json'
    })
    const note = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '备注',
      fieldType: 'long_text'
    })
    const attachmentOne = {
      attachmentId: 'att_1',
      fileName: '合同.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 12,
      sha256: 'a'.repeat(64),
      createdAt: '2026-01-01T00:00:00.000Z'
    }
    const attachmentTwo = {
      attachmentId: 'att_2',
      fileName: '清单.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sizeBytes: 3,
      sha256: 'b'.repeat(64),
      createdAt: '2026-01-02T00:00:00.000Z'
    }
    const committed = await engine.commitChangeSet(base.baseId, table.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: {
            [title.fieldId]: '订单甲',
            [amount.fieldId]: 42,
            [single.fieldId]: 'ka',
            [multi.fieldId]: ['ka', 'vip'],
            [relation.fieldId]: targetRecordId,
            [attachment.fieldId]: [attachmentOne, attachmentTwo],
            [flag.fieldId]: true,
            [json.fieldId]: { ok: true }
          }
        },
        {
          kind: 'CREATE',
          fields: {
            [title.fieldId]: '订单乙',
            [amount.fieldId]: 7,
            [single.fieldId]: 'vip',
            [multi.fieldId]: [],
            [flag.fieldId]: false,
            [json.fieldId]: 'raw-json',
            [note.fieldId]: '备注乙'
          }
        }
      ]
    })
    const idsByTitle = new Map(
      committed.records.map((record) => [
        String(record.fields[title.fieldId]),
        record.id
      ])
    )
    const service = new TabularFileTransferService(engine)
    const orderedFieldIds = [
      title.fieldId,
      amount.fieldId,
      single.fieldId,
      multi.fieldId,
      relation.fieldId,
      attachment.fieldId,
      flag.fieldId,
      json.fieldId,
      note.fieldId
    ]
    const sorts = [{ fieldId: amount.fieldId, direction: 'DESC' as const }]

    const displayCsv = service.exportTabular({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'csv',
      valueMode: 'display',
      fieldIds: orderedFieldIds,
      query: { sorts }
    })
    expect(
      parseCsvFile(Buffer.from(displayCsv.bytesBase64, 'base64').toString('utf8'))
    ).toEqual([
      ['标题', '数量', '客户级别', '标签', '客户', '附件', '启用', '配置', '备注'],
      [
        '订单甲',
        '42',
        'KA大客户',
        'KA大客户, VIP',
        '客户甲',
        '合同.pdf, 清单.xlsx',
        '是',
        '{"ok":true}',
        ''
      ],
      ['订单乙', '7', 'VIP', '', '', '', '否', 'raw-json', '备注乙']
    ])

    const rawDefaultCsv = service.exportTabular({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'csv',
      fieldIds: orderedFieldIds,
      query: { sorts }
    })
    const explicitRawCsv = service.exportTabular({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'csv',
      valueMode: 'raw',
      fieldIds: orderedFieldIds,
      query: { sorts }
    })
    expect(explicitRawCsv.bytesBase64).toBe(rawDefaultCsv.bytesBase64)
    const rawRows = parseCsvFile(
      Buffer.from(rawDefaultCsv.bytesBase64, 'base64').toString('utf8')
    )
    expect(rawRows[1]).toMatchObject({
      0: '订单甲',
      1: '42',
      2: 'ka',
      3: '["ka","vip"]',
      4: targetRecordId,
      6: 'true',
      7: '{"ok":true}',
      8: ''
    })
    expect(rawRows[1]?.[5]).toContain('"attachmentId":"att_1"')
    expect(rawRows[1]?.[5]).toContain('合同.pdf')

    const displayXlsx = service.exportTabular({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'xlsx',
      valueMode: 'display',
      fieldIds: orderedFieldIds,
      query: { sorts }
    })
    const displayPreview = service.preview('xlsx', displayXlsx.bytesBase64)
    expect(displayPreview.sampleRows[0]).toMatchObject({
      标题: '订单甲',
      数量: '42',
      客户级别: 'KA大客户',
      标签: 'KA大客户, VIP',
      客户: '客户甲',
      附件: '合同.pdf, 清单.xlsx',
      启用: '是',
      备注: ''
    })
    expect(displayPreview.sampleRows[1]).toMatchObject({
      标题: '订单乙',
      数量: '7',
      客户级别: 'VIP',
      标签: '',
      客户: '',
      附件: '',
      启用: '否',
      配置: 'raw-json',
      备注: '备注乙'
    })
    const files = unzipSync(Buffer.from(displayXlsx.bytesBase64, 'base64'))
    const sheetXml = strFromU8(files['xl/worksheets/sheet1.xml'] as Uint8Array)
    expect(sheetXml).toContain('<v>42</v>')
    expect(sheetXml).toContain('<v>7</v>')

    const rawXlsx = service.exportTabular({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'xlsx',
      fieldIds: orderedFieldIds,
      query: { sorts }
    })
    const rawPreview = service.preview('xlsx', rawXlsx.bytesBase64)
    expect(rawPreview.sampleRows[0]?.['客户级别']).toBe('ka')
    expect(rawPreview.sampleRows[0]?.['标签']).toBe('["ka","vip"]')
    expect(rawPreview.sampleRows[0]?.['客户']).toBe(targetRecordId)
    expect(rawPreview.sampleRows[0]?.['启用']).toBe('TRUE')

    const view = await engine.saveView({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '大额订单',
      config: {
        filter: {
          kind: 'predicate',
          fieldId: amount.fieldId,
          operator: 'GTE',
          value: { type: 'INTEGER', value: 10 }
        },
        sorts,
        hiddenFieldIds: [],
        columnWidths: {}
      }
    })
    const combined = service.exportTabular({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'csv',
      valueMode: 'display',
      fieldIds: [title.fieldId, single.fieldId, relation.fieldId],
      recordIds: [
        idsByTitle.get('订单乙') as string,
        idsByTitle.get('订单甲') as string
      ],
      query: { viewId: view.viewId }
    })
    expect(combined.rowCount).toBe(1)
    expect(
      parseCsvFile(Buffer.from(combined.bytesBase64, 'base64').toString('utf8'))
    ).toEqual([
      ['标题', '客户级别', '客户'],
      ['订单甲', 'KA大客户', '客户甲']
    ])

    const queried = await engine.queryRecords(base.baseId, table.tableId, {
      sorts
    })
    const firstRecord = queried.records.find((record) => record.id === idsByTitle.get('订单甲'))
    expect(
      formatCellForDisplayExport(relation, { ...firstRecord!, expandedRelations: undefined })
    ).toBe(targetRecordId)
    expect(
      formatCellForDisplayExport(single, {
        ...firstRecord!,
        fields: { ...firstRecord!.fields, [single.fieldId]: 'missing_key' }
      })
    ).toBe('missing_key')
    expect(
      formatCellForDisplayExport(relation, {
        ...firstRecord!,
        expandedRelations: {
          [relation.fieldId]: [
            { recordId: 'rec_deleted', label: '', deleted: true }
          ]
        }
      })
    ).toBe('rec_deleted')
  })

  it('rejects invalid export valueMode values', async () => {
    const engine = createEngine()
    const fixture = await createTableFixture(engine, '非法模式')
    const service = new TabularFileTransferService(engine)
    for (const invalid of ['invalid', null, '', 1]) {
      let caught: unknown
      try {
        service.exportTabular({
          baseId: fixture.baseId,
          tableId: fixture.tableId,
          format: 'csv',
          valueMode: invalid as 'raw'
        })
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({ code: 'IMPORT_INVALID' })
      expect((caught as Error).message).toBe("valueMode must be 'raw' or 'display'")
    }
  })
})

describe('tabular import inferred coercion and select options', () => {
  it('creates select fields with options from imported labels and JSON or delimited multi values', async () => {
    const engine = createEngine()
    const fixture = await createTableFixture(engine, '选项导入表')
    const service = new TabularFileTransferService(engine)
    const csv = [
      '状态,标签',
      '待处理,"[""urgent"", ""review""]"',
      '已完成,"urgent，待定"',
      '待处理,"[""A,B"", ""review""]"',
      '已完成,"urgent, review"',
      '待处理,',
      ',urgent'
    ].join('\n') + '\n'

    const result = service.executeTabularImport({
      baseId: fixture.baseId,
      tableId: fixture.tableId,
      format: 'csv',
      fileBytesBase64: base64(csv),
      mappings: [
        {
          sourceHeader: '状态',
          targetFieldId: null,
          createField: { displayName: '状态', fieldType: 'single_select' }
        },
        {
          sourceHeader: '标签',
          targetFieldId: null,
          createField: { displayName: '标签', fieldType: 'multi_select' }
        }
      ]
    })
    expect(result.insertedCount).toBe(6)
    expect(result.createdFieldIds).toHaveLength(2)

    const schema = await engine.getBaseSchema(fixture.baseId)
    const fields = schema.fieldsByTableId[fixture.tableId] ?? []
    const statusField = fields.find((field) => field.displayName === '状态')
    const tagsField = fields.find((field) => field.displayName === '标签')
    expect(statusField?.fieldType).toBe('single_select')
    expect(tagsField?.fieldType).toBe('multi_select')
    const statusOptions =
      statusField?.definition.type === 'single_select'
        ? statusField.definition.config.options
        : []
    const tagsOptions =
      tagsField?.definition.type === 'multi_select'
        ? tagsField.definition.config.options
        : []
    expect(statusOptions.map((option) => option.label)).toEqual(['待处理', '已完成'])
    expect(statusOptions.map((option) => option.key)).toEqual(['opt_1', 'opt_2'])
    expect(tagsOptions.map((option) => option.label)).toEqual([
      'urgent',
      'review',
      '待定',
      'A,B'
    ])
    expect(tagsOptions.map((option) => option.key)).toEqual([
      'opt_1',
      'opt_2',
      'opt_3',
      'opt_4'
    ])

    const keyOf = (options: typeof statusOptions, label: string): string => {
      const option = options.find((candidate) => candidate.label === label)
      if (!option) {
        throw new Error(`missing option ${label}`)
      }
      return option.key
    }
    const statusPending = keyOf(statusOptions, '待处理')
    const statusDone = keyOf(statusOptions, '已完成')
    const urgent = keyOf(tagsOptions, 'urgent')
    const review = keyOf(tagsOptions, 'review')
    const pendingTag = keyOf(tagsOptions, '待定')
    const combined = keyOf(tagsOptions, 'A,B')

    const query = await engine.queryRecords(fixture.baseId, fixture.tableId, {})
    expect(query.totalCount).toBe(6)
    const storedStatuses = query.records
      .map((record) => {
        const value = record.fields[statusField!.fieldId]
        return value === null ? 'null' : String(value)
      })
      .sort()
    expect(storedStatuses).toEqual(
      [statusPending, statusDone, statusPending, statusDone, statusPending, 'null'].sort()
    )
    const storedTags = query.records
      .map((record) => JSON.stringify(record.fields[tagsField!.fieldId]))
      .sort()
    expect(storedTags).toEqual(
      [
        JSON.stringify([urgent, review]),
        JSON.stringify([urgent, pendingTag]),
        JSON.stringify([combined, review]),
        JSON.stringify([urgent, review]),
        JSON.stringify(null),
        JSON.stringify([urgent])
      ].sort()
    )
  })

  it('imports populated select fields into a new table created without initial fields', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: '新建导入表 Base' })
    const table = await engine.createTable({
      baseId: base.baseId,
      displayName: '新建导入表',
      initialFields: []
    })
    const service = new TabularFileTransferService(engine)
    const result = service.executeTabularImport({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'csv',
      fileBytesBase64: base64('状态,标签\n待处理,urgent\n已完成,"[""review""]"\n'),
      mappings: [
        {
          sourceHeader: '状态',
          targetFieldId: null,
          createField: { displayName: '状态', fieldType: 'single_select' }
        },
        {
          sourceHeader: '标签',
          targetFieldId: null,
          createField: { displayName: '标签', fieldType: 'multi_select' }
        }
      ]
    })
    expect(result.insertedCount).toBe(2)
    expect(result.createdFieldIds).toHaveLength(2)

    const schema = await engine.getBaseSchema(base.baseId)
    const fields = schema.fieldsByTableId[table.tableId] ?? []
    expect(fields.map((field) => field.displayName)).toEqual(['状态', '标签'])
    const statusField = fields.find((field) => field.displayName === '状态')!
    const tagsField = fields.find((field) => field.displayName === '标签')!
    const query = await engine.queryRecords(base.baseId, table.tableId, {})
    expect(query.totalCount).toBe(2)
    expect(
      query.records.map((record) => record.fields[statusField.fieldId]).sort()
    ).toEqual(['opt_1', 'opt_2'])
    expect(
      query.records
        .map((record) => JSON.stringify(record.fields[tagsField.fieldId]))
        .sort()
    ).toEqual([JSON.stringify(['opt_1']), JSON.stringify(['opt_2'])].sort())
  })

  it('rejects select imports with more than 1000 distinct option labels', async () => {
    const engine = createEngine()
    const fixture = await createTableFixture(engine, '选项上限表')
    const service = new TabularFileTransferService(engine)
    const csv =
      '状态\n' +
      Array.from({ length: 1001 }, (_, index) => `选项${index}`).join('\n') +
      '\n'
    let caught: unknown
    try {
      service.executeTabularImport({
        baseId: fixture.baseId,
        tableId: fixture.tableId,
        format: 'csv',
        fileBytesBase64: base64(csv),
        mappings: [
          {
            sourceHeader: '状态',
            targetFieldId: null,
            createField: { displayName: '状态', fieldType: 'single_select' }
          }
        ]
      })
    } catch (cause) {
      caught = cause
    }
    expect(caught).toMatchObject({ code: 'IMPORT_INVALID' })
    expect((caught as Error).message).toContain('more than 1000')
    const schema = await engine.getBaseSchema(fixture.baseId)
    const fields = schema.fieldsByTableId[fixture.tableId] ?? []
    expect(fields.some((field) => field.displayName === '状态')).toBe(false)
  })

  it('imports every inferred field type with aligned booleans and trimmed typed values', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: '推断类型导入 Base' })
    const table = await engine.createTable({
      baseId: base.baseId,
      displayName: '推断类型导入',
      initialFields: []
    })
    const service = new TabularFileTransferService(engine)
    const csv = [
      '是,混合,整数,小数,日期,时间,链接,邮箱,多行,单行',
      '是,yes,42,3.5," 2026-01-01 "," 2026-01-01T10:30:00Z "," https://example.com/a "," user@example.com ","第一行\n第二行",普通文本',
      '否,否,-7,-0.5,2026-02-28,2026-02-28 11:00,https://example.com/b,other@example.com,多行二,单行二'
    ].join('\n') + '\n'
    const mappingTypes: Array<{
      header: string
      fieldType:
        | 'boolean'
        | 'integer'
        | 'decimal'
        | 'date'
        | 'datetime'
        | 'url'
        | 'email'
        | 'long_text'
        | 'short_text'
    }> = [
      { header: '是', fieldType: 'boolean' },
      { header: '混合', fieldType: 'boolean' },
      { header: '整数', fieldType: 'integer' },
      { header: '小数', fieldType: 'decimal' },
      { header: '日期', fieldType: 'date' },
      { header: '时间', fieldType: 'datetime' },
      { header: '链接', fieldType: 'url' },
      { header: '邮箱', fieldType: 'email' },
      { header: '多行', fieldType: 'long_text' },
      { header: '单行', fieldType: 'short_text' }
    ]
    const result = service.executeTabularImport({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'csv',
      fileBytesBase64: base64(csv),
      mappings: mappingTypes.map(({ header, fieldType }) => ({
        sourceHeader: header,
        targetFieldId: null,
        createField: { displayName: header, fieldType }
      }))
    })
    expect(result.insertedCount).toBe(2)
    expect(result.createdFieldIds).toHaveLength(10)

    const schema = await engine.getBaseSchema(base.baseId)
    const fields = schema.fieldsByTableId[table.tableId] ?? []
    const field = (displayName: string): CatalogField => {
      const found = fields.find((candidate) => candidate.displayName === displayName)
      if (!found) {
        throw new Error(`missing field ${displayName}`)
      }
      return found
    }
    const query = await engine.queryRecords(base.baseId, table.tableId, {})
    const rowsByInteger = new Map(
      query.records.map((record) => [record.fields[field('整数').fieldId], record])
    )
    const first = rowsByInteger.get(42)
    const second = rowsByInteger.get(-7)
    expect(first).toBeDefined()
    expect(second).toBeDefined()

    expect(first?.fields[field('是').fieldId]).toBe(true)
    expect(first?.fields[field('混合').fieldId]).toBe(true)
    expect(first?.fields[field('小数').fieldId]).toBe(3.5)
    expect(first?.fields[field('日期').fieldId]).toBe('2026-01-01')
    expect(first?.fields[field('时间').fieldId]).toBe('2026-01-01T10:30:00Z')
    expect(first?.fields[field('链接').fieldId]).toBe('https://example.com/a')
    expect(first?.fields[field('邮箱').fieldId]).toBe('user@example.com')
    expect(first?.fields[field('多行').fieldId]).toBe('第一行\n第二行')
    expect(first?.fields[field('单行').fieldId]).toBe('普通文本')

    expect(second?.fields[field('是').fieldId]).toBe(false)
    expect(second?.fields[field('混合').fieldId]).toBe(false)
    expect(second?.fields[field('小数').fieldId]).toBe(-0.5)
    expect(second?.fields[field('日期').fieldId]).toBe('2026-02-28')
    expect(second?.fields[field('时间').fieldId]).toBe('2026-02-28 11:00')
    expect(second?.fields[field('链接').fieldId]).toBe('https://example.com/b')
    expect(second?.fields[field('邮箱').fieldId]).toBe('other@example.com')
    expect(second?.fields[field('多行').fieldId]).toBe('多行二')
    expect(second?.fields[field('单行').fieldId]).toBe('单行二')
  })
})

describe('tabular display export formula neutralization', () => {
  it('neutralizes formula-triggered strings in display CSV only, preserving raw CSV, XLSX and negative numbers', async () => {
    expect(neutralizeDisplayCsvFormula('=1+1')).toBe("'=1+1")
    expect(neutralizeDisplayCsvFormula('+1+1')).toBe("'+1+1")
    expect(neutralizeDisplayCsvFormula('-1+1')).toBe("'-1+1")
    expect(neutralizeDisplayCsvFormula('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(neutralizeDisplayCsvFormula('\t=1+1')).toBe("'\t=1+1")
    expect(neutralizeDisplayCsvFormula(' =1+1')).toBe("' =1+1")
    expect(neutralizeDisplayCsvFormula(-42)).toBe(-42)
    expect(neutralizeDisplayCsvFormula(-3.14)).toBe(-3.14)
    expect(neutralizeDisplayCsvFormula('safe')).toBe('safe')
    expect(neutralizeDisplayCsvFormula(null)).toBeNull()

    const engine = createEngine()
    const base = await engine.createBase({ displayName: '公式中和' })
    const targetTable = await engine.createTable({
      baseId: base.baseId,
      displayName: '目标',
      initialFields: []
    })
    const targetLabel = await engine.createField({
      baseId: base.baseId,
      tableId: targetTable.tableId,
      displayName: '名称',
      fieldType: 'short_text'
    })
    const targetCommitted = await engine.commitChangeSet(base.baseId, targetTable.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: { [targetLabel.fieldId]: '@SUM(A1)' }
        }
      ]
    })
    const targetRecordId = targetCommitted.records[0]?.id as string

    const table = await engine.createTable({
      baseId: base.baseId,
      displayName: '订单',
      initialFields: []
    })
    const formulaHeader = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '=标题',
      fieldType: 'short_text'
    })
    const single = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '等级',
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: {
          options: [{ key: 'safe', label: '=1+1', color: 'blue' }]
        },
        nullable: true,
        defaultValue: null
      }
    })
    const relation = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '关联',
      fieldType: 'relation',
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
    const attachment = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '附件',
      fieldType: 'attachment'
    })
    const amount = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '数量',
      fieldType: 'integer'
    })
    const decimal = await engine.createField({
      baseId: base.baseId,
      tableId: table.tableId,
      displayName: '单价',
      fieldType: 'decimal'
    })
    const maliciousAttachment = {
      attachmentId: 'att_formula',
      fileName: '+cmd',
      mimeType: 'text/plain',
      sizeBytes: 1,
      sha256: 'c'.repeat(64),
      createdAt: '2026-01-01T00:00:00.000Z'
    }
    await engine.commitChangeSet(base.baseId, table.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: {
            [formulaHeader.fieldId]: '\t=1+1',
            [single.fieldId]: 'safe',
            [relation.fieldId]: targetRecordId,
            [attachment.fieldId]: [maliciousAttachment],
            [amount.fieldId]: -42,
            [decimal.fieldId]: -3.14
          }
        },
        {
          kind: 'CREATE',
          fields: {
            [formulaHeader.fieldId]: ' =1+1',
            [amount.fieldId]: -7,
            [decimal.fieldId]: -0.5
          }
        }
      ]
    })

    const service = new TabularFileTransferService(engine)
    const fieldIds = [
      formulaHeader.fieldId,
      single.fieldId,
      relation.fieldId,
      attachment.fieldId,
      amount.fieldId,
      decimal.fieldId
    ]
    const sorts = [{ fieldId: amount.fieldId, direction: 'ASC' as const }]

    const displayCsv = service.exportTabular({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'csv',
      valueMode: 'display',
      fieldIds,
      query: { sorts }
    })
    expect(
      parseCsvFile(Buffer.from(displayCsv.bytesBase64, 'base64').toString('utf8'))
    ).toEqual([
      ["'=标题", '等级', '关联', '附件', '数量', '单价'],
      ["'\t=1+1", "'=1+1", "'@SUM(A1)", "'+cmd", '-42', '-3.14'],
      ["' =1+1", '', '', '', '-7', '-0.5']
    ])

    const rawCsv = service.exportTabular({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'csv',
      fieldIds,
      query: { sorts }
    })
    const rawRows = parseCsvFile(
      Buffer.from(rawCsv.bytesBase64, 'base64').toString('utf8')
    )
    expect(rawRows[0]).toEqual(['=标题', '等级', '关联', '附件', '数量', '单价'])
    expect(rawRows[1]?.[0]).toBe('\t=1+1')
    expect(rawRows[1]?.[1]).toBe('safe')
    expect(rawRows[1]?.[2]).toBe(targetRecordId)
    expect(rawRows[1]?.[3]).toContain('+cmd')
    expect(rawRows[1]?.[4]).toBe('-42')
    expect(rawRows[1]?.[5]).toBe('-3.14')

    const displayXlsx = service.exportTabular({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'xlsx',
      valueMode: 'display',
      fieldIds: [single.fieldId],
      query: { sorts }
    })
    const files = unzipSync(Buffer.from(displayXlsx.bytesBase64, 'base64'))
    const sheetXml = strFromU8(files['xl/worksheets/sheet1.xml'] as Uint8Array)
    const sharedStringsXml = strFromU8(files['xl/sharedStrings.xml'] as Uint8Array)
    expect(sheetXml).toContain('t="s"')
    expect(sharedStringsXml).toContain('=1+1')
    expect(sharedStringsXml).not.toContain("'=1+1")
  })
})

describe('tabular display export relation expansion batching', () => {
  it('exports more than 20 relation fields for empty and populated tables, while rejecting 21 explicit expands', async () => {
    const engine = createEngine()
    const base = await engine.createBase({ displayName: '多关联导出' })
    const targetTable = await engine.createTable({
      baseId: base.baseId,
      displayName: '目标',
      initialFields: []
    })
    const targetLabel = await engine.createField({
      baseId: base.baseId,
      tableId: targetTable.tableId,
      displayName: '名称',
      fieldType: 'short_text'
    })
    const firstTarget = await engine.commitChangeSet(base.baseId, targetTable.tableId, {
      operations: [
        { kind: 'CREATE', fields: { [targetLabel.fieldId]: '目标标签' } }
      ]
    })
    const firstTargetRecordId = firstTarget.records[0]?.id as string
    const secondTargetTable = await engine.createTable({
      baseId: base.baseId,
      displayName: '第二目标',
      initialFields: []
    })
    const secondTargetLabel = await engine.createField({
      baseId: base.baseId,
      tableId: secondTargetTable.tableId,
      displayName: '名称',
      fieldType: 'short_text'
    })
    const secondTarget = await engine.commitChangeSet(
      base.baseId,
      secondTargetTable.tableId,
      {
        operations: [
          { kind: 'CREATE', fields: { [secondTargetLabel.fieldId]: '第二十一标签' } }
        ]
      }
    )
    const secondTargetRecordId = secondTarget.records[0]?.id as string

    const table = await engine.createTable({
      baseId: base.baseId,
      displayName: '多关联表',
      initialFields: []
    })
    const relationFields: CatalogField[] = []
    for (let index = 1; index <= 21; index += 1) {
      const last = index === 21
      relationFields.push(
        await engine.createField({
          baseId: base.baseId,
          tableId: table.tableId,
          displayName: `关联${index}`,
          fieldType: 'relation',
          definition: {
            type: 'relation',
            config: {
              cardinality: 'SINGLE',
              targetTableId: last ? secondTargetTable.tableId : targetTable.tableId,
              labelFieldId: last ? secondTargetLabel.fieldId : targetLabel.fieldId,
              onDelete: 'SET_NULL'
            },
            nullable: true,
            defaultValue: null
          }
        })
      )
    }
    const service = new TabularFileTransferService(engine)
    const emptyExport = service.exportTabular({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'csv',
      valueMode: 'display'
    })
    expect(emptyExport.rowCount).toBe(0)
    expect(
      parseCsvFile(Buffer.from(emptyExport.bytesBase64, 'base64').toString('utf8'))[0]
    ).toEqual(relationFields.map((field) => field.displayName))

    await engine.commitChangeSet(base.baseId, table.tableId, {
      operations: [
        {
          kind: 'CREATE',
          fields: Object.fromEntries(
            relationFields.map((field, index) => [
              field.fieldId,
              index === 20 ? secondTargetRecordId : firstTargetRecordId
            ])
          )
        }
      ]
    })
    const populatedExport = service.exportTabular({
      baseId: base.baseId,
      tableId: table.tableId,
      format: 'csv',
      valueMode: 'display'
    })
    expect(populatedExport.rowCount).toBe(1)
    const rows = parseCsvFile(
      Buffer.from(populatedExport.bytesBase64, 'base64').toString('utf8')
    )
    expect(rows[0]).toEqual(relationFields.map((field) => field.displayName))
    expect(rows[1]).toHaveLength(21)
    expect(rows[1]?.slice(0, 20)).toEqual(Array.from({ length: 20 }, () => '目标标签'))
    expect(rows[1]?.[20]).toBe('第二十一标签')

    let caught: unknown
    try {
      service.exportTabular({
        baseId: base.baseId,
        tableId: table.tableId,
        format: 'csv',
        valueMode: 'display',
        query: {
          expands: relationFields.map((field) => ({ fieldId: field.fieldId }))
        }
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({ code: 'INVALID_QUERY' })
    expect((caught as Error).message).toContain('At most 20 expands are allowed')
  })
})
