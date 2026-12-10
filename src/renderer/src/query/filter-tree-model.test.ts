import { describe, expect, it } from 'vitest'
import type { CatalogField } from '@shared/catalog/catalog-types'
import type { QueryFilterNode } from '@shared/query-dsl/query-dsl-types'
import {
  composeFilterFromEditor,
  decomposeFilterForEditor,
  filterOperatorLabel,
  summarizeFilterNode,
  type FilterGroupNode,
  type FilterPredicateNode
} from './filter-tree-model'

const now = '2026-01-01T00:00:00.000Z'

const nameField: CatalogField = {
  fieldId: 'fld_name',
  baseId: 'base_1',
  tableId: 'tbl_1',
  displayName: '姓名',
  fieldType: 'short_text',
  ordinal: 0,
  unique: false,
  definition: { type: 'short_text', config: {}, nullable: true, defaultValue: null },
  createdAt: now,
  updatedAt: now
}
const roleField: CatalogField = {
  fieldId: 'fld_role',
  baseId: 'base_1',
  tableId: 'tbl_1',
  displayName: '决策角色',
  fieldType: 'single_select',
  ordinal: 1,
  unique: false,
  definition: {
    type: 'single_select',
    config: {
      options: [
        { key: 'decision', label: '决策者', color: 'blue' },
        { key: 'user', label: '使用者', color: 'green' }
      ]
    },
    nullable: true,
    defaultValue: null
  },
  createdAt: now,
  updatedAt: now
}
const activeField: CatalogField = {
  fieldId: 'fld_active',
  baseId: 'base_1',
  tableId: 'tbl_1',
  displayName: '活跃',
  fieldType: 'boolean',
  ordinal: 2,
  unique: false,
  definition: { type: 'boolean', config: {}, nullable: true, defaultValue: null },
  createdAt: now,
  updatedAt: now
}
const fieldById = new Map(
  [nameField, roleField, activeField].map((field) => [field.fieldId, field])
)

const namePredicate: FilterPredicateNode = {
  kind: 'predicate',
  fieldId: nameField.fieldId,
  operator: 'CONTAINS',
  value: { type: 'STRING', value: 'Ada' }
}
const rolePredicate: FilterPredicateNode = {
  kind: 'predicate',
  fieldId: roleField.fieldId,
  operator: 'EQ',
  value: { type: 'STRING', value: 'decision' }
}
const activePredicate: FilterPredicateNode = {
  kind: 'predicate',
  fieldId: activeField.fieldId,
  operator: 'EQ',
  value: { type: 'BOOLEAN', value: true }
}
const nestedOr: FilterGroupNode = {
  kind: 'or',
  children: [rolePredicate, activePredicate]
}

/** Rebuilds a filter from its editor decomposition exactly like the popover's Apply. */
function roundTrip(filter: QueryFilterNode): QueryFilterNode {
  const model = decomposeFilterForEditor(filter)
  return composeFilterFromEditor(
    model.logic,
    model.predicates,
    model.preservedNodes,
    model.rootKind,
    model.childOrder
  )
}

describe('decomposeFilterForEditor', () => {
  it('handles matchAll and a bare predicate without inventing a group', () => {
    expect(decomposeFilterForEditor({ kind: 'matchAll' })).toEqual({
      logic: 'AND',
      rootKind: 'matchAll',
      predicates: [],
      preservedNodes: [],
      childOrder: []
    })
    expect(decomposeFilterForEditor(namePredicate)).toEqual({
      logic: 'AND',
      rootKind: 'predicate',
      predicates: [namePredicate],
      preservedNodes: [],
      childOrder: ['predicate']
    })
  })

  it('keeps empty nested groups and matchAll children instead of dropping them', () => {
    const emptyAnd: QueryFilterNode = { kind: 'and', children: [] }
    const filter: QueryFilterNode = {
      kind: 'or',
      children: [namePredicate, nestedOr, emptyAnd, { kind: 'matchAll' }]
    }

    const model = decomposeFilterForEditor(filter)

    expect(model.logic).toBe('OR')
    expect(model.rootKind).toBe('or')
    expect(model.predicates).toEqual([namePredicate])
    expect(model.preservedNodes).toEqual([nestedOr, emptyAnd, { kind: 'matchAll' }])
    expect(model.childOrder).toEqual(['predicate', 'preserved', 'preserved', 'preserved'])
  })

  it('reports an empty root group as an and/or root, never as matchAll', () => {
    expect(decomposeFilterForEditor({ kind: 'or', children: [] }).rootKind).toBe('or')
    expect(decomposeFilterForEditor({ kind: 'and', children: [] }).rootKind).toBe('and')
  })
})

describe('composeFilterFromEditor', () => {
  it('is an exact lossless round-trip for every truth-table shape', () => {
    const shapes: QueryFilterNode[] = [
      { kind: 'matchAll' },
      namePredicate,
      { kind: 'and', children: [namePredicate] },
      { kind: 'or', children: [namePredicate] },
      { kind: 'and', children: [] },
      { kind: 'or', children: [] },
      { kind: 'and', children: [{ kind: 'or', children: [] }, namePredicate] },
      { kind: 'or', children: [{ kind: 'matchAll' }, namePredicate] },
      { kind: 'and', children: [namePredicate, nestedOr] },
      { kind: 'or', children: [{ kind: 'matchAll' }] },
      { kind: 'and', children: [{ kind: 'or', children: [] }] }
    ]

    for (const shape of shapes) {
      expect(roundTrip(shape)).toEqual(shape)
    }
  })

  it('keeps logical false or([]) distinct from logical true matchAll and and([])', () => {
    expect(roundTrip({ kind: 'or', children: [] })).toEqual({ kind: 'or', children: [] })
    expect(roundTrip({ kind: 'and', children: [] })).toEqual({ kind: 'and', children: [] })
    expect(roundTrip({ kind: 'matchAll' })).toEqual({ kind: 'matchAll' })
  })

  it('drops the wrapper only when the root was matchAll or a bare predicate', () => {
    expect(composeFilterFromEditor('AND', [], [])).toEqual({ kind: 'matchAll' })
    expect(composeFilterFromEditor('OR', [], [], 'matchAll')).toEqual({ kind: 'matchAll' })
    expect(composeFilterFromEditor('AND', [namePredicate], [], 'predicate')).toBe(
      namePredicate
    )
  })

  it('applies the chosen logic when a group root is edited', () => {
    expect(
      composeFilterFromEditor('OR', [namePredicate], [nestedOr], 'and')
    ).toEqual({ kind: 'or', children: [namePredicate, nestedOr] })
    expect(composeFilterFromEditor('AND', [namePredicate], [], 'or')).toEqual({
      kind: 'and',
      children: [namePredicate]
    })
  })

  it('keeps matchAll children and empty groups while combining predicates', () => {
    const emptyOr: QueryFilterNode = { kind: 'or', children: [] }
    const matchAll: QueryFilterNode = { kind: 'matchAll' }
    expect(
      composeFilterFromEditor('AND', [namePredicate], [emptyOr], 'and')
    ).toEqual({ kind: 'and', children: [namePredicate, emptyOr] })
    expect(
      composeFilterFromEditor('OR', [namePredicate], [matchAll], 'or')
    ).toEqual({ kind: 'or', children: [namePredicate, matchAll] })
  })
})

describe('summarizeFilterNode', () => {
  it('exposes Chinese operator labels', () => {
    expect(filterOperatorLabel('IS_NOT_NULL')).toBe('不为空')
    expect(filterOperatorLabel('STARTS_WITH')).toBe('开头是')
  })

  it('renders a nested tree with field names, operators and option labels', () => {
    const summary = summarizeFilterNode(
      { kind: 'and', children: [namePredicate, nestedOr] },
      fieldById
    )

    expect(summary).toBe(
      '(姓名 包含 Ada 且 (决策角色 等于 决策者 或 活跃 等于 是))'
    )
  })

  it('omits the value for null operators and falls back to raw field ids', () => {
    const summary = summarizeFilterNode(
      {
        kind: 'predicate',
        fieldId: 'fld_missing',
        operator: 'IS_NULL'
      },
      fieldById
    )
    expect(summary).toBe('fld_missing 为空')
    expect(summarizeFilterNode({ kind: 'matchAll' }, fieldById)).toBe('匹配全部记录')
  })

  it('spells out empty AND (true) versus empty OR (false)', () => {
    expect(summarizeFilterNode({ kind: 'and', children: [] }, fieldById)).toContain('匹配全部记录')
    expect(summarizeFilterNode({ kind: 'or', children: [] }, fieldById)).toContain(
      '匹配不到记录'
    )
  })
})
