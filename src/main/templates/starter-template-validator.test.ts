import { describe, expect, it } from 'vitest'
import { JimoError } from '@shared/errors/jimo-error'
import {
  STARTER_TEMPLATE_LIMITS,
  type StarterTemplateManifest,
  type TemplateFieldBlueprint
} from '@shared/templates/starter-template-types'
import { BUILTIN_STARTER_TEMPLATES } from './builtin-starter-templates'
import {
  summarizeStarterTemplate,
  summarizeStarterTemplateCatalog,
  validateStarterTemplateCatalog,
  validateStarterTemplateManifest
} from './starter-template-validator'

function cloneManifest(manifest: StarterTemplateManifest): StarterTemplateManifest {
  return JSON.parse(JSON.stringify(manifest)) as StarterTemplateManifest
}

function minimalManifest(): StarterTemplateManifest {
  return {
    manifestVersion: 1,
    id: 'mini',
    name: 'Mini',
    category: 'personal',
    version: '1.0.0',
    description: 'Minimal valid template',
    relationChain: ['A'],
    tables: [
      {
        key: 'items',
        displayName: 'Items',
        fields: [
          {
            key: 'name',
            displayName: 'Name',
            fieldType: 'short_text',
            unique: true,
            definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
          },
          {
            key: 'status',
            displayName: 'Status',
            fieldType: 'single_select',
            definition: {
              type: 'single_select',
              config: { options: [{ key: 'open', label: 'Open', color: 'blue' }] },
              nullable: true,
              defaultValue: null
            }
          },
          {
            key: 'due',
            displayName: 'Due',
            fieldType: 'date'
          },
          {
            key: 'touched',
            displayName: 'Touched',
            fieldType: 'datetime'
          }
        ],
        views: [
          {
            displayName: 'Board',
            isDefault: true,
            viewType: 'kanban',
            kanban: { groupFieldKey: 'status' },
            columnSummaries: { name: 'count_filled' }
          }
        ],
        sampleRecords: [
          {
            key: 'one',
            fields: { name: 'One', status: 'open', due: '$today+1d', touched: '$today-2dT09:30:00' }
          }
        ]
      }
    ]
  }
}

function expectInvalid(manifest: unknown): void {
  expect(() => validateStarterTemplateManifest(manifest)).toThrow(JimoError)
}

function requiredTextDefinition() {
  return { type: 'short_text' as const, config: {}, nullable: false, defaultValue: null }
}

function relationField(
  key: string,
  displayName: string,
  targetTableKey: string,
  labelFieldKey: string,
  nullable: boolean
): TemplateFieldBlueprint {
  return {
    key,
    displayName,
    fieldType: 'relation',
    relationTarget: {
      targetTableKey,
      labelFieldKey,
      cardinality: 'SINGLE',
      onDelete: 'RESTRICT'
    },
    ...(nullable
      ? {}
      : {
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
          } as const
        })
  }
}

describe('starter template validator', () => {
  it('validates all four built-in templates with calibrated summaries', () => {
    const summaries = summarizeStarterTemplateCatalog(BUILTIN_STARTER_TEMPLATES)
    expect(summaries.map((summary) => summary.id)).toEqual([
      'crm-pipeline',
      'project-delivery',
      'content-studio',
      'personal-hub'
    ])
    const byId = new Map(summaries.map((summary) => [summary.id, summary]))

    expect(byId.get('crm-pipeline')).toMatchObject({
      tableCount: 5,
      totalFieldCount: 43,
      totalSampleRecordCount: 23
    })
    expect(byId.get('crm-pipeline')?.viewTypes).toEqual(['kanban', 'grid', 'calendar'])
    expect(byId.get('crm-pipeline')?.tables.map((table) => [table.displayName, table.fieldCount])).toEqual([
      ['客户公司', 9],
      ['联系人', 8],
      ['销售商机', 9],
      ['跟进记录', 8],
      ['合同与回款', 9]
    ])
    expect(
      byId
        .get('crm-pipeline')
        ?.tables.flatMap((table) => table.fieldSummaries)
        .filter((field) => field.fieldType === 'relation')
    ).toHaveLength(8)

    expect(byId.get('project-delivery')).toMatchObject({
      tableCount: 4,
      totalFieldCount: 34,
      totalSampleRecordCount: 17
    })
    expect(byId.get('project-delivery')?.viewTypes).toEqual(['kanban', 'grid', 'calendar'])

    expect(byId.get('content-studio')).toMatchObject({
      tableCount: 4,
      totalFieldCount: 34,
      totalSampleRecordCount: 17
    })
    expect(byId.get('content-studio')?.viewTypes).toEqual(['calendar', 'kanban', 'grid', 'gallery'])

    expect(byId.get('personal-hub')).toMatchObject({
      tableCount: 3,
      totalFieldCount: 27,
      totalSampleRecordCount: 13
    })
    expect(byId.get('personal-hub')?.viewTypes).toEqual(['gallery', 'kanban', 'grid', 'calendar'])

    expect(summaries.reduce((total, summary) => total + summary.tableCount, 0)).toBe(16)
    expect(
      summarizeStarterTemplate(BUILTIN_STARTER_TEMPLATES[0]!).tables.every(
        (table) => table.fieldCount === table.fieldSummaries.length
      )
    ).toBe(true)
  })

  it('accepts a minimal valid manifest with relative date tokens', () => {
    const manifest = minimalManifest()
    expect(validateStarterTemplateManifest(manifest)).toEqual(manifest)
    const summary = summarizeStarterTemplate(manifest)
    expect(summary).toMatchObject({
      id: 'mini',
      tableCount: 1,
      totalFieldCount: 4,
      totalSampleRecordCount: 1,
      viewTypes: ['kanban']
    })
  })

  it('rejects non-objects, wrong versions, invalid ids and prototype pollution keys', () => {
    expectInvalid(null)
    expectInvalid([])
    expectInvalid('manifest')

    const wrongVersion = { ...minimalManifest(), manifestVersion: 2 }
    expectInvalid(wrongVersion)

    for (const id of ['', 'A-upper', 'x', '-leading', '_leading', 'a'.repeat(65), 'has space']) {
      expectInvalid({ ...minimalManifest(), id })
    }

    const polluted = minimalManifest()
    Object.defineProperty(polluted, '__proto__', {
      value: { injected: true },
      enumerable: true,
      configurable: true
    })
    expectInvalid(polluted)

    const pollutedField = minimalManifest()
    pollutedField.tables[0]!.fields[0]!.definition = JSON.parse(
      '{"type":"short_text","config":{"__proto__":{"x":1}},"nullable":false,"defaultValue":null}'
    )
    expectInvalid(pollutedField)

    const pollutedSample = minimalManifest()
    pollutedSample.tables[0]!.sampleRecords![0]!.fields = JSON.parse(
      '{"name":"One","__proto__":{"polluted":true}}'
    )
    expectInvalid(pollutedSample)
  })

  it('rejects catalog duplicates and template limits', () => {
    expect(() =>
      validateStarterTemplateCatalog([minimalManifest(), minimalManifest()])
    ).toThrow(JimoError)
    const tooManyTemplates = Array.from({ length: STARTER_TEMPLATE_LIMITS.maxTemplates + 1 }, () =>
      minimalManifest()
    )
    expect(() => validateStarterTemplateCatalog(tooManyTemplates)).toThrow(JimoError)

    const tooManyTables = minimalManifest()
    tooManyTables.tables = Array.from(
      { length: STARTER_TEMPLATE_LIMITS.maxTablesPerTemplate + 1 },
      (_, index) => ({
        key: `table${index}`,
        displayName: `Table ${index}`,
        fields: [{ key: 'name', displayName: 'Name', fieldType: 'short_text' as const }]
      })
    )
    expectInvalid(tooManyTables)

    const tooManyFields = minimalManifest()
    tooManyFields.tables[0]!.fields = Array.from(
      { length: STARTER_TEMPLATE_LIMITS.maxFieldsPerTable + 1 },
      (_, index) => ({
        key: `f${index}`,
        displayName: `F${index}`,
        fieldType: 'short_text' as const
      })
    )
    expectInvalid(tooManyFields)

    const tooManyViews = minimalManifest()
    tooManyViews.tables[0]!.views = Array.from(
      { length: STARTER_TEMPLATE_LIMITS.maxViewsPerTable + 1 },
      (_, index) => ({ displayName: `View ${index}`, viewType: 'grid' as const })
    )
    expectInvalid(tooManyViews)

    const tooManySamples = minimalManifest()
    tooManySamples.tables[0]!.sampleRecords = Array.from(
      { length: STARTER_TEMPLATE_LIMITS.maxSampleRecordsPerTable + 1 },
      (_, index) => ({ fields: { name: `Name ${index}` } })
    )
    expectInvalid(tooManySamples)

    const tooLongName = minimalManifest()
    tooLongName.name = 'x'.repeat(STARTER_TEMPLATE_LIMITS.maxDisplayNameLength + 1)
    expectInvalid(tooLongName)
  })

  it('rejects duplicate table, field and sample record keys', () => {
    const duplicateTable = minimalManifest()
    duplicateTable.tables.push({ ...duplicateTable.tables[0]! })
    expectInvalid(duplicateTable)

    const duplicateField = minimalManifest()
    duplicateField.tables[0]!.fields.push({ ...duplicateField.tables[0]!.fields[0]! })
    expectInvalid(duplicateField)

    const duplicateRecord = minimalManifest()
    duplicateRecord.tables[0]!.sampleRecords!.push({
      key: 'one',
      fields: { name: 'Two' }
    })
    expectInvalid(duplicateRecord)
  })

  it('rejects dangling relation targets and label fields', () => {
    const relationManifest = cloneManifest(BUILTIN_STARTER_TEMPLATES[0]!)
    const contacts = relationManifest.tables.find((table) => table.key === 'contacts')!
    const relation = contacts.fields.find((field) => field.key === 'customer')!
    relation.relationTarget!.targetTableKey = 'missing'
    expectInvalid(relationManifest)

    const labelManifest = cloneManifest(BUILTIN_STARTER_TEMPLATES[0]!)
    const contactsLabel = labelManifest.tables.find((table) => table.key === 'contacts')!
    contactsLabel.fields.find((field) => field.key === 'customer')!.relationTarget!.labelFieldKey =
      'missing'
    expectInvalid(labelManifest)

    const relationLabel = minimalManifest()
    relationLabel.tables.push({
      key: 'notes',
      displayName: 'Notes',
      fields: [
        { key: 'name', displayName: 'Name', fieldType: 'short_text' },
        {
          key: 'parent',
          displayName: 'Parent',
          fieldType: 'relation',
          relationTarget: {
            targetTableKey: 'items',
            labelFieldKey: 'parent',
            cardinality: 'SINGLE',
            onDelete: 'SET_NULL'
          }
        }
      ]
    })
    expectInvalid(relationLabel)
  })

  it('rejects dangling view field keys and mismatched view field types', () => {
    const cases: Array<(manifest: StarterTemplateManifest) => void> = [
      (manifest) => {
        manifest.tables[0]!.views![0]!.filter = {
          kind: 'predicate',
          fieldKey: 'missing',
          operator: 'EQ',
          value: { type: 'STRING', value: 'open' }
        }
      },
      (manifest) => {
        manifest.tables[0]!.views![0]!.sorts = [{ fieldKey: 'missing', direction: 'ASC' }]
      },
      (manifest) => {
        manifest.tables[0]!.views![0]!.groups = [{ fieldKey: 'missing', direction: 'ASC' }]
      },
      (manifest) => {
        manifest.tables[0]!.views![0]!.hiddenFieldIds = ['missing']
      },
      (manifest) => {
        manifest.tables[0]!.views![0]!.fieldOrder = ['missing']
      },
      (manifest) => {
        manifest.tables[0]!.views![0]!.columnWidths = { missing: 120 }
      },
      (manifest) => {
        manifest.tables[0]!.views![0]!.columnSummaries = { missing: 'sum' }
      },
      (manifest) => {
        manifest.tables[0]!.views![0]!.kanban = { groupFieldKey: 'missing' }
      },
      (manifest) => {
        manifest.tables[0]!.views![0]!.kanban = { groupFieldKey: 'name' }
      },
      (manifest) => {
        manifest.tables[0]!.views![0]!.viewType = 'calendar'
        manifest.tables[0]!.views![0]!.calendar = { dateFieldKey: 'name' }
      },
      (manifest) => {
        manifest.tables[0]!.views![0]!.viewType = 'gallery'
        manifest.tables[0]!.views![0]!.gallery = { coverFieldKey: 'name' }
      },
      (manifest) => {
        manifest.tables[0]!.fields[1]!.fieldType = 'short_text'
        manifest.tables[0]!.fields[1]!.definition = undefined
      }
    ]
    for (const mutate of cases) {
      const manifest = minimalManifest()
      mutate(manifest)
      expectInvalid(manifest)
    }

    // Summaries must be type-compatible with the summarized field.
    const wrongSummary = minimalManifest()
    wrongSummary.tables[0]!.views![0]!.columnSummaries = { name: 'sum' }
    expectInvalid(wrongSummary)

    // Kanban and calendar views require their dedicated config.
    const kanbanWithoutConfig = minimalManifest()
    delete kanbanWithoutConfig.tables[0]!.views![0]!.kanban
    expectInvalid(kanbanWithoutConfig)

    const calendarWithoutConfig = minimalManifest()
    calendarWithoutConfig.tables[0]!.views![0]!.viewType = 'calendar'
    expectInvalid(calendarWithoutConfig)
  })

  it('rejects invalid relative date/datetime tokens and invalid sample values', () => {
    const invalidDateTokens = [
      '$today+3',
      '$today-',
      '$today+T1d',
      '$todayT10:30',
      '$today+1.5d',
      '2026-02-31'
    ]
    for (const token of invalidDateTokens) {
      const manifest = minimalManifest()
      manifest.tables[0]!.sampleRecords![0]!.fields.due = token
      expectInvalid(manifest)
    }

    const invalidDateTimeTokens = ['$todayT25:00', '$todayT10:60', '$todayT10', '$today+2dT09']
    for (const token of invalidDateTimeTokens) {
      const manifest = minimalManifest()
      manifest.tables[0]!.sampleRecords![0]!.fields.touched = token
      expectInvalid(manifest)
    }

    const missingRequired = minimalManifest()
    delete missingRequired.tables[0]!.sampleRecords![0]!.fields.name
    expectInvalid(missingRequired)

    const invalidOption = minimalManifest()
    invalidOption.tables[0]!.sampleRecords![0]!.fields.status = 'closed'
    expectInvalid(invalidOption)

    const unknownField = minimalManifest()
    unknownField.tables[0]!.sampleRecords![0]!.fields.unknown = 'x'
    expectInvalid(unknownField)

    const duplicateUnique = minimalManifest()
    duplicateUnique.tables[0]!.sampleRecords!.push({
      key: 'two',
      fields: { name: 'One', status: 'open' }
    })
    expectInvalid(duplicateUnique)

    const danglingRelationKey = cloneManifest(BUILTIN_STARTER_TEMPLATES[0]!)
    const contacts = danglingRelationKey.tables.find((table) => table.key === 'contacts')!
    const firstContact = contacts.sampleRecords![0]!
    firstContact.fields.customer = 'missing-customer'
    expectInvalid(danglingRelationKey)
  })

  it('rejects filters incompatible with the real Query DSL compiler', () => {
    const wrongOperand = minimalManifest()
    wrongOperand.tables[0]!.fields.push({
      key: 'count',
      displayName: 'Count',
      fieldType: 'integer'
    })
    wrongOperand.tables[0]!.views![0]!.filter = {
      kind: 'predicate',
      fieldKey: 'count',
      operator: 'EQ',
      value: { type: 'STRING', value: '1' }
    }
    expectInvalid(wrongOperand)

    const tooManyNodes = minimalManifest()
    tooManyNodes.tables[0]!.views![0]!.filter = {
      kind: 'or',
      children: Array.from({ length: 50 }, () => ({
        kind: 'predicate' as const,
        fieldKey: 'status',
        operator: 'EQ' as const,
        value: { type: 'STRING' as const, value: 'open' }
      }))
    }
    expectInvalid(tooManyNodes)

    // 50 nodes total (root + 49 children) stays within QUERY_DSL_LIMITS.maxFilterNodes.
    const atNodeLimit = minimalManifest()
    atNodeLimit.tables[0]!.views![0]!.filter = {
      kind: 'or',
      children: Array.from({ length: 49 }, () => ({
        kind: 'predicate' as const,
        fieldKey: 'status',
        operator: 'EQ' as const,
        value: { type: 'STRING' as const, value: 'open' }
      }))
    }
    expect(() => validateStarterTemplateManifest(atNodeLimit)).not.toThrow()

    const unsupportedSummary = minimalManifest()
    unsupportedSummary.tables[0]!.views![0]!.columnSummaries = { due: 'sum' }
    expectInvalid(unsupportedSummary)
  })

  it('accepts non-nullable forward sample relations crossing tables', () => {
    const manifest: StarterTemplateManifest = {
      manifestVersion: 1,
      id: 'forward-relation',
      name: 'Forward Relation',
      category: 'crm',
      version: '1.0.0',
      description: 'Non-nullable relation to a later table',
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
              definition: requiredTextDefinition()
            },
            relationField('customer', 'Customer', 'customers', 'name', false)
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
              definition: requiredTextDefinition()
            }
          ],
          sampleRecords: [
            { key: 'cust-1', fields: { name: 'Customer 1' } },
            { key: 'cust-2', fields: { name: 'Customer 2' } }
          ]
        }
      ]
    }
    expect(() => validateStarterTemplateManifest(manifest)).not.toThrow()
  })

  it('rejects non-nullable sample relation cycles and self-cycles with INVALID_PAYLOAD', () => {
    const cycleManifest = (nextValue: string): StarterTemplateManifest => ({
      manifestVersion: 1,
      id: 'relation-cycle',
      name: 'Relation Cycle',
      category: 'personal',
      version: '1.0.0',
      description: 'Cycle fixture',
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
              definition: requiredTextDefinition()
            },
            relationField('next', 'Next', 'nodes', 'name', false)
          ],
          sampleRecords:
            nextValue === 'a'
              ? [{ key: 'a', fields: { name: 'A', next: 'a' } }]
              : [
                  { key: 'a', fields: { name: 'A', next: 'b' } },
                  { key: 'b', fields: { name: 'B', next: 'a' } }
                ]
        }
      ]
    })

    for (const manifest of [cycleManifest('mutual'), cycleManifest('a')]) {
      let thrown: unknown
      try {
        validateStarterTemplateManifest(manifest)
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(JimoError)
      expect((thrown as JimoError).code).toBe('INVALID_PAYLOAD')
    }
  })

  it('allows nullable sample relation cycles for second-pass patching', () => {
    const manifest: StarterTemplateManifest = {
      manifestVersion: 1,
      id: 'nullable-cycle',
      name: 'Nullable Cycle',
      category: 'personal',
      version: '1.0.0',
      description: 'Nullable cycle fixture',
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
              definition: requiredTextDefinition()
            },
            relationField('next', 'Next', 'nodes', 'name', true)
          ],
          sampleRecords: [
            { key: 'a', fields: { name: 'A', next: 'b' } },
            { key: 'b', fields: { name: 'B', next: 'a' } }
          ]
        }
      ]
    }
    expect(() => validateStarterTemplateManifest(manifest)).not.toThrow()
  })
})
