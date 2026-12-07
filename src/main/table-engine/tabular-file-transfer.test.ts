import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import type { CatalogField, TabularImportColumnMapping } from '@shared/catalog/catalog-types'
import { TableEngine } from './table-engine'
import { TabularFileTransferService, parseCsvFile } from './tabular-file-transfer'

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
