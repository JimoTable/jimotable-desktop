import { beforeAll, describe, expect, it } from 'vitest'
import type { CatalogField } from '@shared/catalog/catalog-types'
import type { QueryFilterNode } from '@shared/query-dsl/query-dsl-types'
import { buildTypedQueryValue } from './field-query-value'

type CompileRecordQuery = (
  tableId: string,
  request: { filter?: QueryFilterNode },
  fields: CatalogField[]
) => { sql: string; params: unknown[] }

let compileRecordQuery: CompileRecordQuery

beforeAll(async () => {
  // Keep the renderer tsconfig project free of node-only main files while still
  // exercising the real backend compiler at runtime.
  const modulePath = '../../../main/table-engine/query-sql-compiler'
  const compiler = (await import(/* @vite-ignore */ modulePath)) as {
    compileRecordQuery: CompileRecordQuery
  }
  compileRecordQuery = compiler.compileRecordQuery
})

const now = '2026-01-01T00:00:00.000Z'

function field(overrides: Partial<CatalogField> & Pick<CatalogField, 'fieldId' | 'fieldType'>): CatalogField {
  return {
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName: overrides.fieldId,
    ordinal: 0,
    unique: false,
    definition: { type: 'short_text', config: {}, nullable: true, defaultValue: null },
    createdAt: now,
    updatedAt: now,
    ...overrides,
    fieldId: overrides.fieldId,
    fieldType: overrides.fieldType
  } as CatalogField
}

const multiSelect = field({
  fieldId: 'fld_tags',
  fieldType: 'multi_select',
  definition: {
    type: 'multi_select',
    config: {
      options: [
        { key: 'todo', label: '待处理', color: 'blue' },
        { key: 'done', label: '完成', color: 'green' }
      ]
    },
    nullable: true,
    defaultValue: []
  }
})

const multipleRelation = field({
  fieldId: 'fld_links',
  fieldType: 'relation',
  definition: {
    type: 'relation',
    config: {
      targetTableId: 'tbl_2',
      labelFieldId: 'fld_title',
      cardinality: 'MULTIPLE',
      onDelete: 'RESTRICT'
    },
    nullable: true,
    defaultValue: null
  }
})

describe('typed CONTAINS query values', () => {
  it('uses scalar STRING for multi_select CONTAINS and compiles', () => {
    const value = buildTypedQueryValue(multiSelect, 'CONTAINS', 'todo')
    expect(value).toEqual({ type: 'STRING', value: 'todo' })

    const filter: QueryFilterNode = {
      kind: 'predicate',
      fieldId: multiSelect.fieldId,
      operator: 'CONTAINS',
      value
    }
    const compiled = compileRecordQuery('tbl_1', { filter }, [multiSelect])
    expect(compiled.sql).toContain('json_each')
    expect(compiled.params).toContain('todo')
  })

  it('uses scalar RECORD_ID for MULTIPLE relation CONTAINS and compiles', () => {
    const value = buildTypedQueryValue(multipleRelation, 'CONTAINS', 'rec_abc123')
    expect(value).toEqual({ type: 'RECORD_ID', value: 'rec_abc123' })

    const filter: QueryFilterNode = {
      kind: 'predicate',
      fieldId: multipleRelation.fieldId,
      operator: 'CONTAINS',
      value
    }
    const compiled = compileRecordQuery('tbl_1', { filter }, [multipleRelation])
    expect(compiled.sql).toContain('json_each')
    expect(compiled.params).toContain('rec_abc123')
  })

  it('keeps array types for equality operators', () => {
    expect(buildTypedQueryValue(multiSelect, 'EQ', 'todo,done')).toEqual({
      type: 'STRING_ARRAY',
      value: ['todo', 'done']
    })
    expect(
      buildTypedQueryValue(multipleRelation, 'EQ', 'rec_a,rec_b')
    ).toEqual({ type: 'RECORD_ID_ARRAY', value: ['rec_a', 'rec_b'] })
  })
})
