import { describe, expect, it } from 'vitest'
import type { CatalogField, FieldDefinition, FieldType } from '@shared/catalog/catalog-types'
import type { DataRecord } from '@shared/query-dsl/query-dsl-types'
import {
  buildKanbanColumns,
  canQuickCreateInKanbanColumn,
  resolveKanbanTitleField
} from './kanban-board-model'

const now = '2026-01-01T00:00:00.000Z'

function field(
  fieldId: string,
  displayName: string,
  fieldType: FieldType,
  definition?: FieldDefinition,
  ordinal = 0
): CatalogField {
  return {
    fieldId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName,
    fieldType,
    ordinal,
    unique: false,
    definition: definition ?? {
      type: 'short_text',
      config: {},
      nullable: true,
      defaultValue: null
    },
    createdAt: now,
    updatedAt: now
  }
}

function statusField(options = [
  { key: 'todo', label: '待处理', color: 'blue' as const },
  { key: 'doing', label: '进行中', color: 'amber' as const },
  { key: 'done', label: '已完成', color: 'green' as const }
], nullable = true): CatalogField {
  return field('fld_status', '状态', 'single_select', {
    type: 'single_select',
    config: { options },
    nullable,
    defaultValue: null
  })
}

function record(id: string, status: unknown): DataRecord {
  return {
    id,
    version: 1,
    fields: { fld_title: id, fld_status: status },
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  }
}

describe('buildKanbanColumns', () => {
  it('orders option lanes by definition and prepends 未分类 for nullable fields', () => {
    const groupField = statusField()
    const fields = [field('fld_title', '标题', 'short_text'), groupField]
    const records = [record('r1', 'todo'), record('r2', 'done'), record('r3', null)]
    const columns = buildKanbanColumns({
      fields,
      records,
      groupField,
      groupBuckets: [
        { groupValue: 'todo', count: 5 },
        { groupValue: 'done', count: 2 },
        { groupValue: null, count: 1 }
      ],
      totalCount: 8
    })

    expect(columns.map((column) => column.optionKey)).toEqual([
      null,
      'todo',
      'doing',
      'done'
    ])
    const uncategorized = columns[0]!
    expect(uncategorized.isUncategorized).toBe(true)
    expect(uncategorized.label).toBe('未分类')
    expect(uncategorized.records.map((item) => item.id)).toEqual(['r3'])
    expect(uncategorized.pageCount).toBe(1)
    expect(uncategorized.totalCount).toBe(1)

    const todo = columns.find((column) => column.optionKey === 'todo')!
    expect(todo.label).toBe('待处理')
    expect(todo.color).toBe('blue')
    expect(todo.pageCount).toBe(1)
    expect(todo.totalCount).toBe(5)
    const doing = columns.find((column) => column.optionKey === 'doing')!
    expect(doing.pageCount).toBe(0)
    expect(doing.totalCount).toBe(0)
  })

  it('places orphan option keys and historical nulls into 未分类 and hides it for non-nullable clean tables', () => {
    const nullableField = statusField()
    const fields = [nullableField]
    const orphanColumns = buildKanbanColumns({
      fields,
      records: [record('r1', 'legacy_key'), record('r2', 'todo')],
      groupField: nullableField
    })
    expect(orphanColumns[0]?.isUncategorized).toBe(true)
    expect(orphanColumns[0]?.records.map((item) => item.id)).toEqual(['r1'])

    const nonNullable = statusField(undefined, false)
    const withoutNulls = buildKanbanColumns({
      fields: [nonNullable],
      records: [record('r1', 'todo')],
      groupField: nonNullable,
      groupBuckets: [{ groupValue: 'todo', count: 1 }]
    })
    expect(withoutNulls.some((column) => column.isUncategorized)).toBe(false)
    expect(withoutNulls.map((column) => column.optionKey)).toEqual(['todo', 'doing', 'done'])

    const withHistoricalNull = buildKanbanColumns({
      fields: [nonNullable],
      records: [record('r1', 'todo')],
      groupField: nonNullable,
      groupBuckets: [
        { groupValue: 'todo', count: 1 },
        { groupValue: null, count: 1 }
      ]
    })
    expect(withHistoricalNull[0]?.isUncategorized).toBe(true)
    expect(withHistoricalNull[0]?.totalCount).toBe(1)
  })

  it('merges full-set bucket totals and hides only truly empty lanes when requested', () => {
    const groupField = statusField()
    const fields = [groupField]
    const records = [record('r1', 'todo')]
    const columns = buildKanbanColumns({
      fields,
      records,
      groupField,
      groupBuckets: [
        { groupValue: 'todo', count: 10 },
        { groupValue: 'done', count: 4 }
      ],
      hideEmptyColumns: true,
      totalCount: 14
    })
    expect(columns.map((column) => column.optionKey)).toEqual(['todo', 'done'])
    expect(columns.map((column) => column.pageCount)).toEqual([1, 0])
    expect(columns.map((column) => column.totalCount)).toEqual([10, 4])

    // Bucket totals keep a lane alive even when its cards live on another page.
    const secondPage = buildKanbanColumns({
      fields,
      records: [],
      groupField,
      groupBuckets: [
        { groupValue: 'todo', count: 10 },
        { groupValue: 'done', count: 4 }
      ],
      hideEmptyColumns: true,
      totalCount: 14
    })
    expect(secondPage.map((column) => column.optionKey)).toEqual(['todo', 'done'])
  })

  it('keeps all lanes visible on an empty board even when hideEmptyColumns is on', () => {
    const groupField = statusField()
    const columns = buildKanbanColumns({
      fields: [groupField],
      records: [],
      groupField,
      groupBuckets: [],
      hideEmptyColumns: true,
      totalCount: 0
    })
    expect(columns.map((column) => column.optionKey)).toEqual([
      null,
      'todo',
      'doing',
      'done'
    ])
  })

  it('falls back to page counts without buckets and returns no columns for invalid group fields', () => {
    const groupField = statusField()
    const columns = buildKanbanColumns({
      fields: [groupField],
      records: [record('r1', 'todo'), record('r2', 'done')],
      groupField
    })
    expect(columns.find((column) => column.optionKey === 'todo')?.totalCount).toBe(1)
    expect(columns.find((column) => column.optionKey === 'done')?.totalCount).toBe(1)
    expect(columns.find((column) => column.optionKey === null)?.totalCount).toBe(0)

    const textField = field('fld_title', '标题', 'short_text')
    expect(
      buildKanbanColumns({
        fields: [textField],
        records: [],
        groupField: textField
      })
    ).toEqual([])
    expect(
      buildKanbanColumns({
        fields: [],
        records: [],
        groupField: null
      })
    ).toEqual([])
  })
})

describe('resolveKanbanTitleField', () => {
  it('prefers the first text field outside the grouping field and avoids payload fields', () => {
    const groupField = statusField()
    const notes = field('fld_notes', '备注', 'long_text', undefined, 2)
    const title = field('fld_title', '标题', 'short_text', undefined, 1)
    const attachment = field('fld_files', '附件', 'attachment', undefined, 0)
    expect(
      resolveKanbanTitleField([attachment, groupField, notes, title], groupField.fieldId)?.fieldId
    ).toBe(title.fieldId)

    const integer = field('fld_num', '数值', 'integer', undefined, 1)
    expect(
      resolveKanbanTitleField([attachment, groupField, integer], groupField.fieldId)?.fieldId
    ).toBe(integer.fieldId)

    expect(resolveKanbanTitleField([groupField], groupField.fieldId)).toBeNull()
    expect(resolveKanbanTitleField([groupField, attachment], groupField.fieldId)?.fieldId).toBe(
      attachment.fieldId
    )
  })
})

describe('canQuickCreateInKanbanColumn', () => {
  const groupField = statusField()
  const title = field('fld_title', '标题', 'short_text')

  it('allows quick create when remaining fields are nullable or have defaults', () => {
    const nullable = field('fld_note', '备注', 'short_text')
    const defaulted = field('fld_state', '默认状态', 'single_select', {
      type: 'single_select',
      config: { options: [{ key: 'a', label: 'A', color: 'blue' }] },
      nullable: false,
      defaultValue: 'a'
    })
    const booleanDefault = field('fld_flag', '标记', 'boolean', {
      type: 'boolean',
      config: {},
      nullable: false,
      defaultValue: false
    })
    expect(
      canQuickCreateInKanbanColumn([groupField, title, nullable, defaulted, booleanDefault], groupField.fieldId, title.fieldId)
    ).toBe(true)
  })

  it('blocks quick create for required fields without defaults and missing titles', () => {
    const required = field('fld_owner', '负责人', 'short_text', {
      type: 'short_text',
      config: {},
      nullable: false,
      defaultValue: null
    })
    expect(
      canQuickCreateInKanbanColumn([groupField, title, required], groupField.fieldId, title.fieldId)
    ).toBe(false)

    const emptyStringDefault = field('fld_required_text', '必填文本', 'short_text', {
      type: 'short_text',
      config: {},
      nullable: false,
      defaultValue: ''
    })
    const emptyArrayDefault = field('fld_required_multi', '必填多选', 'multi_select', {
      type: 'multi_select',
      config: { options: [] },
      nullable: false,
      defaultValue: []
    })
    expect(
      canQuickCreateInKanbanColumn(
        [groupField, title, emptyStringDefault, emptyArrayDefault],
        groupField.fieldId,
        title.fieldId
      )
    ).toBe(false)
    expect(
      canQuickCreateInKanbanColumn([groupField, title], groupField.fieldId, null)
    ).toBe(false)
    expect(
      canQuickCreateInKanbanColumn([groupField, title], groupField.fieldId, 'fld_missing')
    ).toBe(false)
  })

  it('only permits plain-text short_text/long_text title fields for inline quick create', () => {
    const longText = field('fld_long', '说明', 'long_text', {
      type: 'long_text',
      config: {},
      nullable: true,
      defaultValue: null
    })
    expect(
      canQuickCreateInKanbanColumn([groupField, longText], groupField.fieldId, longText.fieldId)
    ).toBe(true)

    const nonTextFields: CatalogField[] = [
      field('fld_integer', '数量', 'integer', {
        type: 'integer',
        config: {},
        nullable: true,
        defaultValue: null
      }),
      field('fld_boolean', '完成', 'boolean', {
        type: 'boolean',
        config: {},
        nullable: true,
        defaultValue: null
      }),
      field('fld_relation', '关联', 'relation', {
        type: 'relation',
        config: {
          cardinality: 'SINGLE',
          targetTableId: 'tbl_target',
          labelFieldId: 'fld_label',
          onDelete: 'SET_NULL'
        },
        nullable: true,
        defaultValue: null
      }),
      field('fld_attachment', '附件', 'attachment', {
        type: 'attachment',
        config: {},
        nullable: true,
        defaultValue: null
      }),
      field('fld_json', '数据', 'json', {
        type: 'json',
        config: {},
        nullable: true,
        defaultValue: null
      }),
      field('fld_url', '链接', 'url', {
        type: 'url',
        config: {},
        nullable: true,
        defaultValue: null
      }),
      field('fld_date', '日期', 'date', {
        type: 'date',
        config: {},
        nullable: true,
        defaultValue: null
      }),
      field('fld_other_select', '其他单选', 'single_select', {
        type: 'single_select',
        config: { options: [{ key: 'a', label: 'A', color: 'blue' }] },
        nullable: true,
        defaultValue: null
      })
    ]
    for (const candidate of nonTextFields) {
      expect(
        canQuickCreateInKanbanColumn(
          [groupField, candidate, title],
          groupField.fieldId,
          candidate.fieldId
        )
      ).toBe(false)
    }
  })
})
