import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CatalogField, CatalogTable, NamedView } from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import type {
  StarterTemplateManifest,
  TemplateFieldBlueprint
} from '@shared/templates/starter-template-types'
import { TableEngine } from '../table-engine/table-engine'
import { instantiateStarterTemplate, resolveRelativeDateToken } from './starter-template-instantiator'

const temporaryDirectories: string[] = []
const engines: TableEngine[] = []

function createEngine(): TableEngine {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-templates-'))
  temporaryDirectories.push(directory)
  const engine = new TableEngine({ databasePath: join(directory, 'workspace.sqlite') })
  engines.push(engine)
  return engine
}

afterEach(() => {
  for (const engine of engines.splice(0)) {
    try {
      engine.close()
    } catch {
      // Already closed by a failing test.
    }
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const fixedNow = new Date(2026, 4, 15, 12, 0, 0)

function fieldsByDisplayName(fields: CatalogField[]): Map<string, CatalogField> {
  return new Map(fields.map((field) => [field.displayName, field]))
}

function tablesByDisplayName(tables: CatalogTable[]): Map<string, CatalogTable> {
  return new Map(tables.map((table) => [table.displayName, table]))
}

async function loadAllViews(engine: TableEngine, baseId: string, tables: CatalogTable[]): Promise<NamedView[]> {
  const views: NamedView[] = []
  for (const table of tables) {
    views.push(...(await engine.listViews(baseId, table.tableId)))
  }
  return views
}

describe('starter template instantiator', () => {
  const builtinCases = [
    {
      id: 'crm-pipeline',
      baseName: 'CRM 客户与商机管理',
      tableCount: 5,
      fieldCount: 43,
      relationCount: 8,
      records: 23,
      uniqueIndexes: 2,
      viewTypes: ['kanban', 'grid', 'calendar']
    },
    {
      id: 'project-delivery',
      baseName: '项目交付与任务协作',
      tableCount: 4,
      fieldCount: 34,
      relationCount: 5,
      records: 17,
      uniqueIndexes: 2,
      viewTypes: ['kanban', 'grid', 'calendar']
    },
    {
      id: 'content-studio',
      baseName: '内容创作与素材画廊',
      tableCount: 4,
      fieldCount: 34,
      relationCount: 3,
      records: 17,
      uniqueIndexes: 1,
      viewTypes: ['calendar', 'kanban', 'grid', 'gallery']
    },
    {
      id: 'personal-hub',
      baseName: '个人知识、订阅与资产中心',
      tableCount: 3,
      fieldCount: 27,
      relationCount: 0,
      records: 13,
      uniqueIndexes: 1,
      viewTypes: ['gallery', 'kanban', 'grid', 'calendar']
    }
  ] as const

  it('atomically instantiates all four built-in templates with calibrated schemas', async () => {
    for (const testCase of builtinCases) {
      const engine = createEngine()
      const result = await engine.instantiateStarterTemplate(
        { templateId: testCase.id, displayName: `  ${testCase.baseName}  ` },
        { now: fixedNow }
      )
      expect(result.base.displayName).toBe(testCase.baseName)
      expect(result.tables).toHaveLength(testCase.tableCount)
      expect(result.primaryTableId).toBe(result.tables[0]?.tableId)
      expect(result.createdRecordCount).toBe(testCase.records)

      const schema = await engine.getBaseSchema(result.base.baseId)
      expect(schema.tables).toHaveLength(testCase.tableCount)
      expect(schema.base.schemaVersion).toBeGreaterThan(1)
      const allFields = schema.tables.flatMap(
        (table) => schema.fieldsByTableId[table.tableId] ?? []
      )
      expect(allFields).toHaveLength(testCase.fieldCount)
      for (const table of schema.tables) {
        const fields = schema.fieldsByTableId[table.tableId] ?? []
        expect(fields.map((field) => field.ordinal)).toEqual(
          fields.map((_, index) => index)
        )
      }
      expect(allFields.filter((field) => field.fieldType === 'relation')).toHaveLength(
        testCase.relationCount
      )

      // Every relation resolves to an existing target table and label field.
      for (const relationField of allFields.filter((field) => field.fieldType === 'relation')) {
        const relationConfig =
          relationField.definition.type === 'relation' ? relationField.definition.config : null
        if (!relationConfig) {
          throw new Error('Relation field definition mismatch')
        }
        const target = schema.tables.find(
          (table) => table.tableId === relationConfig.targetTableId
        )
        expect(target, `${testCase.id}.${relationField.displayName}`).toBeDefined()
        const targetFields = schema.fieldsByTableId[target!.tableId] ?? []
        expect(
          targetFields.some((field) => field.fieldId === relationConfig.labelFieldId)
        ).toBe(true)
      }

      const uniqueIndexes = engine.database.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_uq_%'"
      )
      expect(uniqueIndexes).toHaveLength(testCase.uniqueIndexes)

      const views = await loadAllViews(engine, result.base.baseId, schema.tables)
      const viewTypes = [...new Set(views.map((view) => view.config.viewType ?? 'grid'))]
      expect(viewTypes.sort()).toEqual([...testCase.viewTypes].sort())
      for (const table of schema.tables) {
        const tableViews = views.filter((view) => view.tableId === table.tableId)
        if (tableViews.length > 0) {
          expect(tableViews.filter((view) => view.isDefault)).toHaveLength(1)
          for (const view of tableViews) {
            const query = await engine.queryRecords(result.base.baseId, table.tableId, {
              viewId: view.viewId
            })
            expect(query.totalCount).toBeGreaterThanOrEqual(0)
          }
        }
      }
    }
    expect(await createEngine().listStarterTemplates()).toHaveLength(4)
  })

  it('instantiates CRM relations, summaries, filters and relative sample dates', async () => {
    const engine = createEngine()
    const result = await engine.instantiateStarterTemplate(
      { templateId: 'crm-pipeline', displayName: '客户 CRM' },
      { now: fixedNow }
    )
    const schema = await engine.getBaseSchema(result.base.baseId)
    const tables = tablesByDisplayName(schema.tables)

    const customers = tables.get('客户公司')!
    const contacts = tables.get('联系人')!
    const opportunities = tables.get('销售商机')!
    const followUps = tables.get('跟进记录')!
    const contracts = tables.get('合同与回款')!

    const customerFields = fieldsByDisplayName(schema.fieldsByTableId[customers.tableId] ?? [])
    expect(customerFields.get('客户名称')?.unique).toBe(true)
    expect(customerFields.get('客户名称')?.definition.nullable).toBe(false)

    const customerViews = await engine.listViews(result.base.baseId, customers.tableId)
    expect(customerViews.map((view) => view.displayName)).toEqual(['客户状态看板', '重点大客户'])
    expect(customerViews[0]?.isDefault).toBe(true)
    expect(customerViews[0]?.config.viewType).toBe('kanban')
    expect(customerViews[0]?.config.kanban?.groupFieldId).toBe(
      customerFields.get('客户状态')?.fieldId
    )
    expect(customerViews[1]?.config.frozenColumns).toBe(1)
    expect(customerViews[1]?.config.columnSummaries).toEqual({
      [customerFields.get('年营收(万元)')!.fieldId]: 'sum'
    })
    expect(customerViews[1]?.config.filter).toMatchObject({ kind: 'or' })

    const opportunityFields = fieldsByDisplayName(
      schema.fieldsByTableId[opportunities.tableId] ?? []
    )
    const opportunityViews = await engine.listViews(result.base.baseId, opportunities.tableId)
    expect(opportunityViews[0]?.config.viewType).toBe('kanban')
    expect(opportunityViews[1]?.config.viewType).toBe('calendar')
    expect(opportunityViews[1]?.config.calendar?.dateFieldId).toBe(
      opportunityFields.get('预计成交日期')?.fieldId
    )
    expect(opportunityViews[2]?.config.columnSummaries).toEqual({
      [opportunityFields.get('预计金额(万元)')!.fieldId]: 'sum',
      [opportunityFields.get('赢单概率(%)')!.fieldId]: 'avg'
    })

    const opportunityRecords = await engine.queryRecords(
      result.base.baseId,
      opportunities.tableId,
      { limit: 100 }
    )
    const crmUpgrade = opportunityRecords.records.find(
      (record) => record.fields[opportunityFields.get('商机名称')!.fieldId] === '星河科技 CRM 升级'
    )
    expect(crmUpgrade?.fields[opportunityFields.get('预计成交日期')!.fieldId]).toBe('2026-05-25')
    expect(crmUpgrade?.fields[opportunityFields.get('预计金额(万元)')!.fieldId]).toBe(128)

    const followUpFields = fieldsByDisplayName(schema.fieldsByTableId[followUps.tableId] ?? [])
    const followUpRecords = await engine.queryRecords(result.base.baseId, followUps.tableId, {
      limit: 100
    })
    const firstFollowUp = followUpRecords.records.find(
      (record) => record.fields[followUpFields.get('记录标题')!.fieldId] === '首次需求沟通'
    )
    expect(firstFollowUp?.fields[followUpFields.get('跟进时间')!.fieldId]).toBe(
      '2026-05-03T10:30'
    )
    expect(firstFollowUp?.version).toBe(1)
    const negotiationFollowUp = followUpRecords.records.find(
      (record) =>
        record.fields[followUpFields.get('记录标题')!.fieldId] === '报价与商务条款沟通'
    )
    expect(negotiationFollowUp?.fields[followUpFields.get('跟进时间')!.fieldId]).toBe(
      '2026-05-09T16:30:00'
    )
    const upcomingFollowUp = followUpRecords.records.find(
      (record) => record.fields[followUpFields.get('记录标题')!.fieldId] === '青禾补货需求调研'
    )
    expect(upcomingFollowUp?.fields[followUpFields.get('跟进时间')!.fieldId]).toBe(
      '2026-05-18T15:00'
    )

    const contractFields = fieldsByDisplayName(schema.fieldsByTableId[contracts.tableId] ?? [])
    expect(contractFields.get('合同编号')?.unique).toBe(true)
    const contractRecords = await engine.queryRecords(result.base.baseId, contracts.tableId, {
      limit: 100
    })
    const signedContract = contractRecords.records.find(
      (record) =>
        record.fields[contractFields.get('合同名称')!.fieldId] === '星河科技 CRM 升级合同'
    )
    expect(signedContract?.fields[contractFields.get('签约日期')!.fieldId]).toBe('2026-05-03')
    expect(signedContract?.fields[contractFields.get('计划回款日期')!.fieldId]).toBe('2026-05-22')

    // Relation values resolve to actual target record ids and expand with the label field.
    const contactFields = fieldsByDisplayName(schema.fieldsByTableId[contacts.tableId] ?? [])
    const customerRelationFieldId = contactFields.get('所属客户')!.fieldId
    const contactRecords = await engine.queryRecords(result.base.baseId, contacts.tableId, {
      limit: 100,
      expands: [{ fieldId: customerRelationFieldId }]
    })
    const zhangWei = contactRecords.records.find(
      (record) => record.fields[contactFields.get('姓名')!.fieldId] === '张伟'
    )
    expect(zhangWei?.expandedRelations?.[customerRelationFieldId]?.[0]?.label).toBe('星河科技')

    const backlinks = await engine.listRecordBacklinks(
      result.base.baseId,
      customers.tableId,
      zhangWei?.fields[customerRelationFieldId] as string
    )
    expect(backlinks.length).toBeGreaterThan(0)
  })

  it('instantiates content gallery, calendar and kanban views with resolved keys', async () => {
    const engine = createEngine()
    const result = await engine.instantiateStarterTemplate(
      { templateId: 'content-studio', displayName: '内容工作台' },
      { now: fixedNow }
    )
    const schema = await engine.getBaseSchema(result.base.baseId)
    const tables = tablesByDisplayName(schema.tables)
    const assets = tables.get('灵感与素材画廊')!
    const assetFields = fieldsByDisplayName(schema.fieldsByTableId[assets.tableId] ?? [])
    const assetViews = await engine.listViews(result.base.baseId, assets.tableId)
    expect(assetViews[0]).toMatchObject({ displayName: '灵感画廊', isDefault: true })
    expect(assetViews[0]?.config.viewType).toBe('gallery')
    expect(assetViews[0]?.config.gallery?.coverFieldId).toBe(
      assetFields.get('封面预览')?.fieldId
    )
    expect(assetViews[1]?.config.kanban?.groupFieldId).toBe(
      assetFields.get('素材类型')?.fieldId
    )

    const topics = tables.get('内容选题与排期')!
    const topicFields = fieldsByDisplayName(schema.fieldsByTableId[topics.tableId] ?? [])
    const topicRecords = await engine.queryRecords(result.base.baseId, topics.tableId, {})
    const first = topicRecords.records.find(
      (record) => record.fields[topicFields.get('选题编号')!.fieldId] === 'TP-002'
    )
    expect(first?.fields[topicFields.get('计划发布日')!.fieldId]).toBe('2026-05-18')

    const analytics = tables.get('发布数据复盘')!
    const analyticsViews = await engine.listViews(result.base.baseId, analytics.tableId)
    const analyticsFields = fieldsByDisplayName(
      schema.fieldsByTableId[analytics.tableId] ?? []
    )
    expect(analyticsViews[0]?.config.columnSummaries).toEqual({
      [analyticsFields.get('曝光量')!.fieldId]: 'sum',
      [analyticsFields.get('阅读/播放量')!.fieldId]: 'sum',
      [analyticsFields.get('点赞收藏')!.fieldId]: 'sum',
      [analyticsFields.get('互动/线索数')!.fieldId]: 'sum'
    })
  })

  it('skips sample records when includeSampleRecords is false', async () => {
    const engine = createEngine()
    const result = await engine.instantiateStarterTemplate(
      {
        templateId: 'project-delivery',
        displayName: '空项目模板',
        includeSampleRecords: false
      },
      { now: fixedNow }
    )
    expect(result.createdRecordCount).toBe(0)
    expect(result.tables).toHaveLength(4)
    const schema = await engine.getBaseSchema(result.base.baseId)
    for (const table of schema.tables) {
      const query = await engine.queryRecords(result.base.baseId, table.tableId, {})
      expect(query.totalCount).toBe(0)
    }
    const views = await loadAllViews(engine, result.base.baseId, schema.tables)
    expect(views.length).toBeGreaterThan(0)
  })

  it('rolls back the entire instantiation atomically when a later step fails', async () => {
    const engine = createEngine()
    const original = engine.records.commitChangeSet.bind(engine.records)
    let calls = 0
    const spy = vi.spyOn(engine.records, 'commitChangeSet').mockImplementation((...args) => {
      calls += 1
      if (calls === 3) {
        throw new Error('injected sample failure')
      }
      return original(...args)
    })

    await expect(
      engine.instantiateStarterTemplate(
        { templateId: 'crm-pipeline', displayName: '失败回滚' },
        { now: fixedNow }
      )
    ).rejects.toThrow('injected sample failure')
    spy.mockRestore()

    expect(await engine.listBases()).toEqual([])
    expect(
      engine.database.get<{ total: number | bigint }>('SELECT COUNT(*) AS total FROM jt_tables')
        ?.total
    ).toBe(0)
    expect(
      engine.database.get<{ total: number | bigint }>('SELECT COUNT(*) AS total FROM jt_fields')
        ?.total
    ).toBe(0)
    expect(
      engine.database.get<{ total: number | bigint }>('SELECT COUNT(*) AS total FROM jt_views')
        ?.total
    ).toBe(0)
    expect(
      engine.database.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'jtd_%'")
    ).toEqual([])

    // The connection remains healthy and a retry succeeds from a clean workspace.
    const retried = await engine.instantiateStarterTemplate(
      { templateId: 'crm-pipeline', displayName: '成功重试' },
      { now: fixedNow }
    )
    expect(retried.createdRecordCount).toBe(23)
    expect(retried.tables).toHaveLength(5)
  })

  it('validates input before touching the database', async () => {
    const engine = createEngine()
    await expect(
      engine.instantiateStarterTemplate({ displayName: 'X' } as never)
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(
      engine.instantiateStarterTemplate({ templateId: 'missing', displayName: 'X' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      engine.instantiateStarterTemplate({ templateId: 'crm-pipeline', displayName: '   ' })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(
      engine.instantiateStarterTemplate({
        templateId: 'crm-pipeline',
        displayName: 'x'.repeat(121)
      })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(
      engine.instantiateStarterTemplate({
        templateId: 'crm-pipeline',
        displayName: 'X',
        includeSampleRecords: 'yes' as unknown as boolean
      })
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(
      engine.instantiateStarterTemplate({
        templateId: 'crm-pipeline',
        displayName: 'X',
        includeSampleRecord: false
      } as never)
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    await expect(
      engine.instantiateStarterTemplate({
        input: { templateId: 'crm-pipeline', displayName: 'X' }
      } as never)
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' })
    expect(await engine.listBases()).toEqual([])
  })

  it('inserts non-nullable forward sample relations in topological order on the initial INSERT', async () => {
    const engine = createEngine()
    const requiredText = { type: 'short_text' as const, config: {}, nullable: false, defaultValue: null }
    const customerRelation: TemplateFieldBlueprint = {
      key: 'customer',
      displayName: 'Customer',
      fieldType: 'relation',
      relationTarget: {
        targetTableKey: 'customers',
        labelFieldKey: 'name',
        cardinality: 'SINGLE',
        onDelete: 'RESTRICT'
      },
      definition: {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: 'tbl_placeholder',
          labelFieldId: 'fld_placeholder',
          onDelete: 'RESTRICT'
        },
        nullable: false,
        defaultValue: null
      }
    }
    const manifest: StarterTemplateManifest = {
      manifestVersion: 1,
      id: 'forward-relation',
      name: 'Forward Relation',
      category: 'crm',
      version: '1.0.0',
      description: 'Non-nullable relation to a later table and later row',
      relationChain: ['Orders', 'Customers'],
      tables: [
        {
          key: 'orders',
          displayName: 'Orders',
          fields: [
            {
              key: 'name',
              displayName: 'Name',
              fieldType: 'short_text',
              definition: requiredText
            },
            customerRelation
          ],
          sampleRecords: [
            { key: 'order-1', fields: { name: 'Order 1', customer: 'cust-2' } }
          ]
        },
        {
          key: 'customers',
          displayName: 'Customers',
          fields: [
            {
              key: 'name',
              displayName: 'Name',
              fieldType: 'short_text',
              definition: requiredText
            }
          ],
          sampleRecords: [
            { key: 'cust-1', fields: { name: 'Customer 1' } },
            { key: 'cust-2', fields: { name: 'Customer 2' } }
          ]
        }
      ]
    }
    const result = instantiateStarterTemplate(
      engine,
      { templateId: 'forward-relation', displayName: 'Forward Relation' },
      { templates: [manifest], now: fixedNow }
    )
    expect(result.createdRecordCount).toBe(3)
    expect(result.tables.map((table) => table.displayName)).toEqual(['Orders', 'Customers'])
    const schema = await engine.getBaseSchema(result.base.baseId)
    const orders = schema.tables.find((table) => table.displayName === 'Orders')!
    const orderFields = fieldsByDisplayName(schema.fieldsByTableId[orders.tableId] ?? [])
    const relationFieldId = orderFields.get('Customer')!.fieldId
    const orderRecords = await engine.queryRecords(result.base.baseId, orders.tableId, {
      expands: [{ fieldId: relationFieldId }]
    })
    expect(orderRecords.records).toHaveLength(1)
    expect(orderRecords.records[0]?.version).toBe(1)
    expect(orderRecords.records[0]?.expandedRelations?.[relationFieldId]?.[0]?.label).toBe(
      'Customer 2'
    )
  })

  it('patches nullable forward/cyclic sample relations in the second pass', async () => {
    const engine = createEngine()
    const manifest: StarterTemplateManifest = {
      manifestVersion: 1,
      id: 'nullable-cycle',
      name: 'Nullable Cycle',
      category: 'personal',
      version: '1.0.0',
      description: 'Nullable cycle',
      relationChain: ['Nodes'],
      tables: [
        {
          key: 'nodes',
          displayName: 'Nodes',
          fields: [
            {
              key: 'name',
              displayName: 'Name',
              fieldType: 'short_text',
              definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
            },
            {
              key: 'next',
              displayName: 'Next',
              fieldType: 'relation',
              relationTarget: {
                targetTableKey: 'nodes',
                labelFieldKey: 'name',
                cardinality: 'SINGLE',
                onDelete: 'SET_NULL'
              }
            }
          ],
          sampleRecords: [
            { key: 'a', fields: { name: 'A', next: 'b' } },
            { key: 'b', fields: { name: 'B', next: 'a' } }
          ]
        }
      ]
    }
    const result = instantiateStarterTemplate(
      engine,
      { templateId: 'nullable-cycle', displayName: 'Nullable Cycle' },
      { templates: [manifest], now: fixedNow }
    )
    expect(result.createdRecordCount).toBe(2)
    const schema = await engine.getBaseSchema(result.base.baseId)
    const nodes = schema.tables[0]!
    const nodeFields = fieldsByDisplayName(schema.fieldsByTableId[nodes.tableId] ?? [])
    const nextFieldId = nodeFields.get('Next')!.fieldId
    const records = await engine.queryRecords(result.base.baseId, nodes.tableId, {
      expands: [{ fieldId: nextFieldId }]
    })
    const recordA = records.records.find(
      (record) => record.fields[nodeFields.get('Name')!.fieldId] === 'A'
    )
    const recordB = records.records.find(
      (record) => record.fields[nodeFields.get('Name')!.fieldId] === 'B'
    )
    expect(recordA?.version).toBe(2)
    expect(recordB?.version).toBe(1)
    expect(recordA?.expandedRelations?.[nextFieldId]?.[0]?.label).toBe('B')
    expect(recordB?.expandedRelations?.[nextFieldId]?.[0]?.label).toBe('A')
  })

  it('resolves relative date tokens deterministically', () => {
    expect(resolveRelativeDateToken('$today', 'date', fixedNow)).toBe('2026-05-15')
    expect(resolveRelativeDateToken('$today+10d', 'date', fixedNow)).toBe('2026-05-25')
    expect(resolveRelativeDateToken('$today-12d', 'date', fixedNow)).toBe('2026-05-03')
    expect(resolveRelativeDateToken('$today+1dT14:30', 'datetime', fixedNow)).toBe(
      '2026-05-16T14:30'
    )
    expect(resolveRelativeDateToken('$todayT00:00:00', 'datetime', fixedNow)).toBe(
      '2026-05-15T00:00:00'
    )
    expect(resolveRelativeDateToken('$today', 'datetime', fixedNow)).toBe(
      '2026-05-15T00:00:00'
    )
    expect(resolveRelativeDateToken('$today+1', 'date', fixedNow)).toBeNull()
    expect(resolveRelativeDateToken('$todayT10:30', 'date', fixedNow)).toBeNull()
  })

  it('supports a custom template catalog and rejects unknown fields through JimoError', async () => {
    const engine = createEngine()
    const custom = {
      manifestVersion: 1 as const,
      id: 'custom-mini',
      name: 'Custom Mini',
      category: 'personal' as const,
      version: '1.0.0',
      description: 'One table custom template',
      relationChain: ['Items'],
      tables: [
        {
          key: 'items',
          displayName: 'Items',
          fields: [
            { key: 'name', displayName: 'Name', fieldType: 'short_text' as const },
            { key: 'due', displayName: 'Due', fieldType: 'date' as const }
          ],
          sampleRecords: [
            { key: 'a', fields: { name: 'A', due: '$today+2d' } }
          ]
        }
      ]
    }
    const result = instantiateStarterTemplate(
      engine,
      { templateId: 'custom-mini', displayName: 'Custom' },
      { templates: [custom], now: fixedNow }
    )
    expect(result.createdRecordCount).toBe(1)
    const schema = await engine.getBaseSchema(result.base.baseId)
    const table = schema.tables[0]!
    const fields = schema.fieldsByTableId[table.tableId]!
    const records = await engine.queryRecords(result.base.baseId, table.tableId, {})
    expect(records.records[0]?.fields[fields[1]!.fieldId]).toBe('2026-05-17')

    expect(() =>
      instantiateStarterTemplate(
        engine,
        { templateId: 'other', displayName: 'Missing' },
        { templates: [custom] }
      )
    ).toThrow(JimoError)
  })
})
