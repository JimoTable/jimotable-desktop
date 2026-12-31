import { describe, expect, it } from 'vitest'
import {
  MAX_GALLERY_CARD_FIELDS,
  MAX_KANBAN_CARD_FIELDS,
  type CatalogField,
  type NamedViewConfig
} from '@shared/catalog/catalog-types'
import type { QueryFilterNode } from '@shared/query-dsl/query-dsl-types'
import {
  buildNamedViewConfigFromWorkingState,
  findInvalidFilterFieldIds,
  isNamedViewConfigDirty,
  normalizeGalleryConfig,
  orderFieldsByView,
  reconcileNamedViewConfig,
  type NamedViewWorkingState
} from './named-view-config-diff'

const now = '2026-01-01T00:00:00.000Z'

function viewField(fieldId: string, displayName: string, ordinal = 0): CatalogField {
  return {
    fieldId,
    baseId: 'base_1',
    tableId: 'tbl_1',
    displayName,
    fieldType: 'short_text',
    ordinal,
    unique: false,
    definition: { type: 'short_text', config: {}, nullable: true, defaultValue: null },
    createdAt: now,
    updatedAt: now
  }
}

const titleField = viewField('fld_title', '标题')
const statusField: CatalogField = {
  ...viewField('fld_status', '状态'),
  fieldType: 'single_select',
  definition: {
    type: 'single_select',
    config: { options: [{ key: 'todo', label: '待处理', color: 'blue' }] },
    nullable: true,
    defaultValue: null
  }
}
const fields = [titleField, statusField]

function workingState(
  overrides: Partial<NamedViewWorkingState> = {}
): NamedViewWorkingState {
  return {
    filter: { kind: 'matchAll' },
    sorts: [],
    groups: [],
    hiddenFieldIds: [],
    columnWidths: {},
    fieldOrder: [],
    ...overrides
  }
}

const predicateFilter: QueryFilterNode = {
  kind: 'predicate',
  fieldId: statusField.fieldId,
  operator: 'EQ',
  value: { type: 'STRING', value: 'todo' }
}

describe('buildNamedViewConfigFromWorkingState', () => {
  it('drops deleted fields and empty optional collections without writing density', () => {
    const config = buildNamedViewConfigFromWorkingState(
      workingState({
        filter: predicateFilter,
        sorts: [
          { fieldId: titleField.fieldId, direction: 'ASC' },
          { fieldId: 'fld_deleted', direction: 'DESC' }
        ],
        groups: [],
        hiddenFieldIds: [statusField.fieldId, 'fld_deleted'],
        columnWidths: { [titleField.fieldId]: 220, fld_deleted: 180 },
        columnSummaries: {}
      }),
      fields
    )

    expect(config).toEqual({
      filter: predicateFilter,
      sorts: [{ fieldId: titleField.fieldId, direction: 'ASC' }],
      hiddenFieldIds: [statusField.fieldId],
      columnWidths: { [titleField.fieldId]: 220 }
    })
    expect(config).not.toHaveProperty('density')
    expect(config).not.toHaveProperty('groups')
    expect(config).not.toHaveProperty('columnSummaries')
  })

  it('keeps non-empty groups and column summaries', () => {
    const config = buildNamedViewConfigFromWorkingState(
      workingState({
        groups: [{ fieldId: statusField.fieldId, direction: 'ASC' }],
        columnSummaries: { [titleField.fieldId]: 'count_filled', fld_deleted: 'sum' }
      }),
      fields
    )

    expect(config.groups).toEqual([{ fieldId: statusField.fieldId, direction: 'ASC' }])
    expect(config.columnSummaries).toEqual({ [titleField.fieldId]: 'count_filled' })
  })
})

const firstOrderedField = viewField('fld_first', '第一', 0)
const secondOrderedField = viewField('fld_second', '第二', 1)
const thirdOrderedField = viewField('fld_third', '第三', 2)
const orderedTableFields = [firstOrderedField, secondOrderedField, thirdOrderedField]

describe('orderFieldsByView', () => {
  it('returns the table ordinal order when fieldOrder is absent or empty', () => {
    expect(orderFieldsByView(orderedTableFields).map((field) => field.fieldId)).toEqual([
      'fld_first',
      'fld_second',
      'fld_third'
    ])
    const copied = orderFieldsByView(orderedTableFields, [])
    expect(copied.map((field) => field.fieldId)).toEqual([
      'fld_first',
      'fld_second',
      'fld_third'
    ])
    expect(copied).not.toBe(orderedTableFields)
  })

  it('applies the view order while ignoring unknown, deleted and duplicate ids', () => {
    expect(
      orderFieldsByView(orderedTableFields, [
        'fld_third',
        'fld_deleted',
        'fld_first',
        'fld_third'
      ]).map((field) => field.fieldId)
    ).toEqual(['fld_third', 'fld_first', 'fld_second'])
  })

  it('appends newly added fields in ordinal order after the saved prefix', () => {
    // fld_third is not in the saved order (it was added after the view was saved).
    expect(
      orderFieldsByView(orderedTableFields, ['fld_second', 'fld_first']).map(
        (field) => field.fieldId
      )
    ).toEqual(['fld_second', 'fld_first', 'fld_third'])
  })

  it('orders remaining fields by ordinal even when the input is not sorted', () => {
    expect(
      orderFieldsByView(
        [thirdOrderedField, firstOrderedField, secondOrderedField],
        ['fld_second']
      ).map((field) => field.fieldId)
    ).toEqual(['fld_second', 'fld_first', 'fld_third'])
  })
})

describe('buildNamedViewConfigFromWorkingState field order', () => {
  it('persists a custom order after dropping deleted and duplicate ids', () => {
    const config = buildNamedViewConfigFromWorkingState(
      workingState({
        fieldOrder: ['fld_third', 'fld_deleted', 'fld_third', 'fld_first']
      }),
      orderedTableFields
    )

    expect(config.fieldOrder).toEqual(['fld_third', 'fld_first'])
  })

  it('omits an order that is identical to the table ordinal order', () => {
    const config = buildNamedViewConfigFromWorkingState(
      workingState({ fieldOrder: ['fld_first', 'fld_second', 'fld_third'] }),
      orderedTableFields
    )

    expect(config).not.toHaveProperty('fieldOrder')
  })

  it('omits empty orders and orders made only of deleted fields', () => {
    expect(
      buildNamedViewConfigFromWorkingState(
        workingState({ fieldOrder: [] }),
        orderedTableFields
      )
    ).not.toHaveProperty('fieldOrder')
    expect(
      buildNamedViewConfigFromWorkingState(
        workingState({ fieldOrder: ['fld_deleted'] }),
        orderedTableFields
      )
    ).not.toHaveProperty('fieldOrder')
  })
})

describe('isNamedViewConfigDirty custom field order', () => {
  const savedWithOrder: NamedViewConfig = {
    filter: { kind: 'matchAll' },
    sorts: [],
    hiddenFieldIds: [],
    columnWidths: {},
    fieldOrder: ['fld_second', 'fld_first']
  }

  it('is clean when the saved custom order is untouched', () => {
    expect(
      isNamedViewConfigDirty(
        savedWithOrder,
        workingState({ fieldOrder: ['fld_second', 'fld_first'] }),
        orderedTableFields
      )
    ).toBe(false)
  })

  it('flags an order change and cleans up after saving the table default order', () => {
    const revertedWorking = workingState({
      fieldOrder: ['fld_first', 'fld_second', 'fld_third']
    })
    expect(isNamedViewConfigDirty(savedWithOrder, revertedWorking, orderedTableFields)).toBe(
      true
    )

    // Saving a view whose effective order equals the table default stays minimal...
    const savedAfterRevert = buildNamedViewConfigFromWorkingState(
      revertedWorking,
      orderedTableFields
    )
    expect(savedAfterRevert).not.toHaveProperty('fieldOrder')
    // ...and the view is clean again, so the save genuinely cleared the dirty state.
    expect(
      isNamedViewConfigDirty(savedAfterRevert, revertedWorking, orderedTableFields)
    ).toBe(false)
  })

  it('becomes dirty and clean again when starting from a default-order view', () => {
    const savedDefaultOrder: NamedViewConfig = {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
    const reorderedWorking = workingState({
      fieldOrder: ['fld_second', 'fld_first']
    })
    expect(
      isNamedViewConfigDirty(savedDefaultOrder, reorderedWorking, orderedTableFields)
    ).toBe(true)

    const savedCustomOrder = buildNamedViewConfigFromWorkingState(
      reorderedWorking,
      orderedTableFields
    )
    expect(savedCustomOrder.fieldOrder).toEqual(['fld_second', 'fld_first'])
    expect(
      isNamedViewConfigDirty(savedCustomOrder, reorderedWorking, orderedTableFields)
    ).toBe(false)
  })

  it('does not report false dirty when a new table field is appended', () => {
    expect(
      isNamedViewConfigDirty(
        savedWithOrder,
        workingState({ fieldOrder: ['fld_second', 'fld_first'] }),
        orderedTableFields
      )
    ).toBe(false)
    // An explicit trailing id is the same effective order as the implicit append.
    expect(
      isNamedViewConfigDirty(
        savedWithOrder,
        workingState({ fieldOrder: ['fld_second', 'fld_first', 'fld_third'] }),
        orderedTableFields
      )
    ).toBe(false)
  })
})

describe('reconcileNamedViewConfig field order', () => {
  it('drops deleted ids and deduplicates without changing a valid custom order', () => {
    const reconciled = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        fieldOrder: ['fld_third', 'fld_deleted', 'fld_third', 'fld_first']
      },
      orderedTableFields
    )

    expect(reconciled.config.fieldOrder).toEqual(['fld_third', 'fld_first'])
  })

  it('omits fieldOrder when every stored id no longer exists', () => {
    const reconciled = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        fieldOrder: ['fld_deleted']
      },
      orderedTableFields
    )

    expect(reconciled.config).not.toHaveProperty('fieldOrder')
  })
})

describe('isNamedViewConfigDirty', () => {
  it('is clean for an untouched view including legacy density and empty collections', () => {
    const saved: NamedViewConfig = {
      filter: predicateFilter,
      sorts: [{ fieldId: titleField.fieldId, direction: 'ASC' }],
      groups: [],
      hiddenFieldIds: [],
      columnWidths: {},
      density: 'comfortable'
    }
    const current = workingState({
      filter: predicateFilter,
      sorts: [{ fieldId: titleField.fieldId, direction: 'ASC' }],
      groups: [],
      hiddenFieldIds: [],
      columnWidths: {},
      columnSummaries: {}
    })

    expect(isNamedViewConfigDirty(saved, current, fields)).toBe(false)
  })

  it('is clean when key order differs or summaries are omitted vs empty', () => {
    const saved: NamedViewConfig = {
      filter: {
        kind: 'and',
        children: [predicateFilter]
      },
      sorts: [],
      hiddenFieldIds: [statusField.fieldId, titleField.fieldId],
      columnWidths: { [statusField.fieldId]: 100, [titleField.fieldId]: 200 },
      columnSummaries: {}
    }
    const current = workingState({
      filter: predicateFilter,
      hiddenFieldIds: [titleField.fieldId, statusField.fieldId],
      columnWidths: { [titleField.fieldId]: 200, [statusField.fieldId]: 100 }
    })

    expect(isNamedViewConfigDirty(saved, current, fields)).toBe(false)
  })

  it('ignores references to fields deleted from the schema', () => {
    const saved: NamedViewConfig = {
      filter: { kind: 'matchAll' },
      sorts: [{ fieldId: 'fld_deleted', direction: 'ASC' }],
      groups: [{ fieldId: 'fld_deleted', direction: 'DESC' }],
      hiddenFieldIds: ['fld_deleted'],
      columnWidths: { fld_deleted: 150 },
      columnSummaries: { fld_deleted: 'count_all' }
    }

    expect(isNamedViewConfigDirty(saved, workingState(), fields)).toBe(false)
  })

  it('flags real filter, sort, hidden, width and summary changes', () => {
    const saved: NamedViewConfig = {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {},
      columnSummaries: { [titleField.fieldId]: 'count_all' }
    }

    expect(
      isNamedViewConfigDirty(saved, workingState({ filter: predicateFilter }), fields)
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        saved,
        workingState({ sorts: [{ fieldId: titleField.fieldId, direction: 'DESC' }] }),
        fields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        saved,
        workingState({ hiddenFieldIds: [titleField.fieldId] }),
        fields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        saved,
        workingState({ columnWidths: { [titleField.fieldId]: 300 } }),
        fields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        saved,
        workingState({ columnSummaries: { [titleField.fieldId]: 'sum' } }),
        fields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(saved, workingState({ columnSummaries: {} }), fields)
    ).toBe(true)
  })
})

describe('isNamedViewConfigDirty filter canonicalization truth table', () => {
  it('never treats logical false or([]) as logical true matchAll', () => {
    const savedEmptyOr: NamedViewConfig = {
      filter: { kind: 'or', children: [] },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }

    // or([]) matches nothing, matchAll matches everything: this is a real change.
    expect(isNamedViewConfigDirty(savedEmptyOr, workingState(), fields)).toBe(true)
    expect(
      isNamedViewConfigDirty(
        savedEmptyOr,
        workingState({ filter: { kind: 'or', children: [] } }),
        fields
      )
    ).toBe(false)
  })

  it('treats and([]) and matchAll and single-child wrappers as equivalent logical true', () => {
    const savedEmptyAnd: NamedViewConfig = {
      filter: { kind: 'and', children: [] },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
    expect(isNamedViewConfigDirty(savedEmptyAnd, workingState(), fields)).toBe(false)
    expect(
      isNamedViewConfigDirty(
        { ...savedEmptyAnd, filter: { kind: 'and', children: [predicateFilter] } },
        workingState({ filter: predicateFilter }),
        fields
      )
    ).toBe(false)
  })

  it('is clean for an unchanged Apply on mixed matchAll/empty-group trees', () => {
    const mixedFilter: QueryFilterNode = {
      kind: 'and',
      children: [{ kind: 'or', children: [] }, predicateFilter]
    }
    const saved: NamedViewConfig = {
      filter: mixedFilter,
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
    expect(isNamedViewConfigDirty(saved, workingState({ filter: mixedFilter }), fields)).toBe(
      false
    )

    const matchAllChild: QueryFilterNode = {
      kind: 'or',
      children: [{ kind: 'matchAll' }, predicateFilter]
    }
    expect(
      isNamedViewConfigDirty(
        { ...saved, filter: matchAllChild },
        workingState({ filter: matchAllChild }),
        fields
      )
    ).toBe(false)
  })

  it('flags a change from empty OR to empty AND inside a nested group', () => {
    const saved: NamedViewConfig = {
      filter: { kind: 'and', children: [{ kind: 'or', children: [] }, predicateFilter] },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
    const current = workingState({
      filter: { kind: 'and', children: [{ kind: 'and', children: [] }, predicateFilter] }
    })
    expect(isNamedViewConfigDirty(saved, current, fields)).toBe(true)
  })
})

describe('findInvalidFilterFieldIds / reconcileNamedViewConfig', () => {
  it('collects every deleted field referenced by nested predicates', () => {
    const filter: QueryFilterNode = {
      kind: 'or',
      children: [
        predicateFilter,
        {
          kind: 'and',
          children: [
            { kind: 'predicate', fieldId: 'fld_gone', operator: 'IS_NULL' },
            {
              kind: 'or',
              children: [
                {
                  kind: 'predicate',
                  fieldId: 'fld_gone',
                  operator: 'EQ',
                  value: { type: 'STRING', value: 'x' }
                }
              ]
            }
          ]
        },
        { kind: 'matchAll' }
      ]
    }

    expect(findInvalidFilterFieldIds(filter, fields)).toEqual(['fld_gone'])
    expect(findInvalidFilterFieldIds({ kind: 'matchAll' }, fields)).toEqual([])
  })

  it('drops stale sort/group/hidden/width/summary references but keeps the filter for the caller', () => {
    const reconciled = reconcileNamedViewConfig(
      {
        filter: predicateFilter,
        sorts: [
          { fieldId: titleField.fieldId, direction: 'ASC' },
          { fieldId: 'fld_deleted', direction: 'DESC' }
        ],
        groups: [{ fieldId: 'fld_deleted', direction: 'ASC' }],
        hiddenFieldIds: ['fld_deleted', statusField.fieldId],
        columnWidths: { fld_deleted: 180, [titleField.fieldId]: 220 },
        columnSummaries: { fld_deleted: 'sum', [titleField.fieldId]: 'count_all' }
      },

      fields
    )

    expect(reconciled.invalidFilterFieldIds).toEqual([])
    expect(reconciled.config.filter).toEqual(predicateFilter)
    expect(reconciled.config.sorts).toEqual([{ fieldId: titleField.fieldId, direction: 'ASC' }])
    expect(reconciled.config.groups).toBeUndefined()
    expect(reconciled.config.hiddenFieldIds).toEqual([statusField.fieldId])
    expect(reconciled.config.columnWidths).toEqual({ [titleField.fieldId]: 220 })
    expect(reconciled.config.columnSummaries).toEqual({ [titleField.fieldId]: 'count_all' })
  })

  it('reports a filter that references deleted fields so loading can fall back safely', () => {
    const reconciled = reconcileNamedViewConfig(
      {
        filter: { kind: 'predicate', fieldId: 'fld_deleted', operator: 'IS_NULL' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {}
      },
      fields
    )

    expect(reconciled.invalidFilterFieldIds).toEqual(['fld_deleted'])
  })
})

describe('frozenColumns view config', () => {
  it('omits frozenColumns for 0 and persists 1', () => {
    expect(
      buildNamedViewConfigFromWorkingState(workingState({ frozenColumns: 0 }), orderedTableFields)
    ).not.toHaveProperty('frozenColumns')
    expect(
      buildNamedViewConfigFromWorkingState(workingState(), orderedTableFields)
    ).not.toHaveProperty('frozenColumns')
    expect(
      buildNamedViewConfigFromWorkingState(workingState({ frozenColumns: 1 }), orderedTableFields)
    ).toHaveProperty('frozenColumns', 1)
  })

  it('preserves frozenColumns 1 through reconciliation and normalizes 0/omitted', () => {
    const preserved = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        frozenColumns: 1
      },
      orderedTableFields
    )
    expect(preserved.config.frozenColumns).toBe(1)

    const explicitZero = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        frozenColumns: 0
      },
      orderedTableFields
    )
    expect(explicitZero.config).not.toHaveProperty('frozenColumns')
  })

  it('treats omitted and explicit 0 as clean and 1 as dirty', () => {
    const savedWithout: NamedViewConfig = {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {}
    }
    const savedZero: NamedViewConfig = { ...savedWithout, frozenColumns: 0 }
    const savedOne: NamedViewConfig = { ...savedWithout, frozenColumns: 1 }

    expect(isNamedViewConfigDirty(savedWithout, workingState({ frozenColumns: 0 }), orderedTableFields)).toBe(false)
    expect(isNamedViewConfigDirty(savedZero, workingState(), orderedTableFields)).toBe(false)
    expect(isNamedViewConfigDirty(savedWithout, workingState({ frozenColumns: 1 }), orderedTableFields)).toBe(true)
    expect(isNamedViewConfigDirty(savedOne, workingState({ frozenColumns: 1 }), orderedTableFields)).toBe(false)
    expect(isNamedViewConfigDirty(savedOne, workingState({ frozenColumns: 0 }), orderedTableFields)).toBe(true)
  })
})

describe('Kanban view config build/reconcile/dirty', () => {
  const secondSelect: CatalogField = {
    ...viewField('fld_stage', '阶段', 2),
    fieldType: 'single_select',
    definition: {
      type: 'single_select',
      config: { options: [{ key: 's1', label: '阶段一', color: 'green' }] },
      nullable: true,
      defaultValue: null
    }
  }
  const notesField = viewField('fld_notes', '备注', 3)
  const numberField = viewField('fld_num', '数量', 4)
  const manyFields = Array.from({ length: 10 }, (_, index) =>
    viewField(`fld_many_${index}`, `字段 ${index}`, index + 10)
  )
  const kanbanFields = [
    titleField,
    statusField,
    secondSelect,
    notesField,
    numberField,
    ...manyFields
  ]

  it('omits viewType/kanban for grid views and normalizes Kanban card fields', () => {
    const gridConfig = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'grid',
        kanban: {
          groupFieldId: statusField.fieldId,
          cardFieldIds: [notesField.fieldId],
          hideEmptyColumns: true
        }
      }),
      kanbanFields
    )
    expect(gridConfig).not.toHaveProperty('viewType')
    expect(gridConfig).not.toHaveProperty('kanban')

    const kanbanConfig = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'kanban',
        kanban: {
          groupFieldId: statusField.fieldId,
          cardFieldIds: [
            statusField.fieldId,
            notesField.fieldId,
            notesField.fieldId,
            'fld_deleted',
            ...manyFields.map((field) => field.fieldId)
          ],
          hideEmptyColumns: false
        }
      }),
      kanbanFields
    )
    expect(kanbanConfig.viewType).toBe('kanban')
    expect(kanbanConfig.kanban?.groupFieldId).toBe(statusField.fieldId)
    expect(kanbanConfig.kanban?.cardFieldIds).toEqual([
      notesField.fieldId,
      ...manyFields.slice(0, MAX_KANBAN_CARD_FIELDS - 1).map((field) => field.fieldId)
    ])
    expect(kanbanConfig.kanban).not.toHaveProperty('hideEmptyColumns')

    const withHiddenEmpty = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'kanban',
        kanban: {
          groupFieldId: statusField.fieldId,
          cardFieldIds: [],
          hideEmptyColumns: true
        }
      }),
      kanbanFields
    )
    expect(withHiddenEmpty.kanban).toEqual({
      groupFieldId: statusField.fieldId,
      hideEmptyColumns: true
    })
  })

  it('omits viewType/kanban when the grouping field is missing or not single_select', () => {
    const missing = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'kanban',
        kanban: { groupFieldId: 'fld_deleted' }
      }),
      kanbanFields
    )
    expect(missing).not.toHaveProperty('viewType')
    expect(missing).not.toHaveProperty('kanban')

    const notSelect = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'kanban',
        kanban: { groupFieldId: titleField.fieldId }
      }),
      kanbanFields
    )
    expect(notSelect).not.toHaveProperty('viewType')
    expect(notSelect).not.toHaveProperty('kanban')
  })

  it('falls back to the first single_select field with a notice and prunes card fields', () => {
    const reconciled = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'kanban',
        kanban: {
          groupFieldId: 'fld_deleted',
          cardFieldIds: [
            notesField.fieldId,
            'fld_deleted',
            notesField.fieldId,
            secondSelect.fieldId,
            numberField.fieldId
          ],
          hideEmptyColumns: true
        }
      },
      kanbanFields
    )
    expect(reconciled.config.viewType).toBe('kanban')
    expect(reconciled.config.kanban).toEqual({
      groupFieldId: statusField.fieldId,
      cardFieldIds: [notesField.fieldId, secondSelect.fieldId, numberField.fieldId],
      hideEmptyColumns: true
    })
    expect(reconciled.kanbanFallbackNotice).toContain(statusField.displayName)
  })

  it('falls back to grid with a notice when no single_select field remains', () => {
    const reconciled = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'kanban',
        kanban: { groupFieldId: statusField.fieldId, cardFieldIds: [notesField.fieldId] }
      },
      [titleField, notesField]
    )
    expect(reconciled.config).not.toHaveProperty('viewType')
    expect(reconciled.config).not.toHaveProperty('kanban')
    expect(reconciled.kanbanFallbackNotice).toBeTruthy()
    expect(reconciled.kanbanFallbackNotice).toContain('表格视图')
  })

  it('keeps a valid Kanban config clean and flags real Kanban setting changes', () => {
    const saved: NamedViewConfig = {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {},
      viewType: 'kanban',
      kanban: {
        groupFieldId: statusField.fieldId,
        cardFieldIds: [notesField.fieldId],
        hideEmptyColumns: true
      }
    }
    const current = workingState({
      viewType: 'kanban',
      kanban: {
        groupFieldId: statusField.fieldId,
        cardFieldIds: [notesField.fieldId],
        hideEmptyColumns: true
      }
    })
    expect(isNamedViewConfigDirty(saved, current, kanbanFields)).toBe(false)

    // false/[] are equivalent to omitted in both saved and current configs.
    const savedMinimal: NamedViewConfig = {
      ...saved,
      kanban: { groupFieldId: statusField.fieldId }
    }
    expect(
      isNamedViewConfigDirty(
        savedMinimal,
        workingState({
          viewType: 'kanban',
          kanban: {
            groupFieldId: statusField.fieldId,
            cardFieldIds: [],
            hideEmptyColumns: false
          }
        }),
        kanbanFields
      )
    ).toBe(false)
    // An explicit viewType: 'grid' is clean against the default grid working state.
    expect(
      isNamedViewConfigDirty(
        { ...saved, viewType: 'grid', kanban: undefined },
        workingState(),
        kanbanFields
      )
    ).toBe(false)

    expect(
      isNamedViewConfigDirty(
        saved,
        workingState({
          viewType: 'kanban',
          kanban: { groupFieldId: secondSelect.fieldId, cardFieldIds: [notesField.fieldId] }
        }),
        kanbanFields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        saved,
        workingState({
          viewType: 'kanban',
          kanban: {
            groupFieldId: statusField.fieldId,
            cardFieldIds: [notesField.fieldId],
            hideEmptyColumns: false
          }
        }),
        kanbanFields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        saved,
        workingState({
          viewType: 'kanban',
          kanban: { groupFieldId: statusField.fieldId }
        }),
        kanbanFields
      )
    ).toBe(true)
    expect(isNamedViewConfigDirty(saved, workingState({ viewType: 'grid' }), kanbanFields)).toBe(
      true
    )
  })
})

describe('Calendar view config build/reconcile/dirty', () => {
  const dateField: CatalogField = {
    ...viewField('fld_due', '截止日期', 2),
    fieldType: 'date',
    definition: { type: 'date', config: {}, nullable: true, defaultValue: null }
  }
  const meetingField: CatalogField = {
    ...viewField('fld_meeting', '会议时间', 3),
    fieldType: 'datetime',
    definition: { type: 'datetime', config: {}, nullable: true, defaultValue: null }
  }
  const calendarFields = [titleField, statusField, dateField, meetingField]

  it('emits calendar viewType/calendar only when the date field is valid and normalizes defaults', () => {
    const gridWithCalendar = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'grid',
        calendar: { dateFieldId: dateField.fieldId, colorFieldId: statusField.fieldId }
      }),
      calendarFields
    )
    expect(gridWithCalendar).not.toHaveProperty('viewType')
    expect(gridWithCalendar).not.toHaveProperty('calendar')

    const defaultMonday = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'calendar',
        calendar: {
          dateFieldId: dateField.fieldId,
          colorFieldId: statusField.fieldId,
          weekStartsOn: 1
        }
      }),
      calendarFields
    )
    expect(defaultMonday.viewType).toBe('calendar')
    expect(defaultMonday.calendar).toEqual({
      dateFieldId: dateField.fieldId,
      colorFieldId: statusField.fieldId
    })
    expect(defaultMonday.calendar).not.toHaveProperty('weekStartsOn')

    const sundayWithInvalidColor = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'calendar',
        calendar: {
          dateFieldId: meetingField.fieldId,
          colorFieldId: titleField.fieldId,
          weekStartsOn: 0
        }
      }),
      calendarFields
    )
    expect(sundayWithInvalidColor.calendar).toEqual({
      dateFieldId: meetingField.fieldId,
      weekStartsOn: 0
    })

    const invalidDate = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'calendar',
        calendar: { dateFieldId: titleField.fieldId }
      }),
      calendarFields
    )
    expect(invalidDate).not.toHaveProperty('viewType')
    expect(invalidDate).not.toHaveProperty('calendar')
  })

  it('falls back to the next date/datetime field or grid with recoverable notices', () => {
    const fallback = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'calendar',
        calendar: {
          dateFieldId: 'fld_deleted',
          colorFieldId: 'fld_deleted_color',
          weekStartsOn: 0
        }
      },
      calendarFields
    )
    expect(fallback.config.viewType).toBe('calendar')
    expect(fallback.config.calendar).toEqual({
      dateFieldId: dateField.fieldId,
      weekStartsOn: 0
    })
    expect(fallback.calendarFallbackNotice).toContain(dateField.displayName)

    const nonDateField = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'calendar',
        calendar: { dateFieldId: titleField.fieldId }
      },
      calendarFields
    )
    expect(nonDateField.config.calendar?.dateFieldId).toBe(dateField.fieldId)
    expect(nonDateField.calendarFallbackNotice).toBeTruthy()

    const downgraded = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'calendar',
        calendar: { dateFieldId: dateField.fieldId, colorFieldId: statusField.fieldId }
      },
      [titleField, statusField]
    )
    expect(downgraded.config).not.toHaveProperty('viewType')
    expect(downgraded.config).not.toHaveProperty('calendar')
    expect(downgraded.calendarFallbackNotice).toContain('表格视图')
  })

  it('silently drops a deleted or non-single_select color field without a fallback notice', () => {
    const reconciled = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'calendar',
        calendar: {
          dateFieldId: dateField.fieldId,
          colorFieldId: titleField.fieldId
        }
      },
      calendarFields
    )
    expect(reconciled.config.calendar).toEqual({ dateFieldId: dateField.fieldId })
    expect(reconciled.calendarFallbackNotice).toBeUndefined()
  })

  it('treats weekStartsOn: 1 as equal to omitted and flags real calendar setting changes', () => {
    const savedDefault: NamedViewConfig = {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {},
      viewType: 'calendar',
      calendar: { dateFieldId: dateField.fieldId, colorFieldId: statusField.fieldId }
    }
    const savedExplicitMonday: NamedViewConfig = {
      ...savedDefault,
      calendar: {
        dateFieldId: dateField.fieldId,
        colorFieldId: statusField.fieldId,
        weekStartsOn: 1
      }
    }
    const currentExplicitMonday = workingState({
      viewType: 'calendar',
      calendar: {
        dateFieldId: dateField.fieldId,
        colorFieldId: statusField.fieldId,
        weekStartsOn: 1
      }
    })
    expect(isNamedViewConfigDirty(savedDefault, currentExplicitMonday, calendarFields)).toBe(
      false
    )
    expect(
      isNamedViewConfigDirty(
        savedExplicitMonday,
        workingState({
          viewType: 'calendar',
          calendar: { dateFieldId: dateField.fieldId, colorFieldId: statusField.fieldId }
        }),
        calendarFields
      )
    ).toBe(false)
    expect(isNamedViewConfigDirty(savedDefault, currentExplicitMonday, calendarFields)).toBe(
      false
    )
    expect(
      isNamedViewConfigDirty(
        savedDefault,
        workingState({
          viewType: 'calendar',
          calendar: {
            dateFieldId: dateField.fieldId,
            colorFieldId: statusField.fieldId,
            weekStartsOn: 0
          }
        }),
        calendarFields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        savedDefault,
        workingState({
          viewType: 'calendar',
          calendar: { dateFieldId: meetingField.fieldId, colorFieldId: statusField.fieldId }
        }),
        calendarFields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        savedDefault,
        workingState({
          viewType: 'calendar',
          calendar: { dateFieldId: dateField.fieldId }
        }),
        calendarFields
      )
    ).toBe(true)
  })
})

describe('Gallery view config build/reconcile/dirty', () => {
  const coverField: CatalogField = {
    ...viewField('fld_cover', '封面', 0),
    fieldType: 'attachment',
    definition: { type: 'attachment', config: {}, nullable: true, defaultValue: null }
  }
  const secondCoverField: CatalogField = {
    ...viewField('fld_cover_2', '附图', 1),
    fieldType: 'attachment',
    definition: { type: 'attachment', config: {}, nullable: true, defaultValue: null }
  }
  const notesField = viewField('fld_notes', '备注', 4)
  const relationField: CatalogField = {
    ...viewField('fld_relation', '关联', 5),
    fieldType: 'relation',
    definition: {
      type: 'relation',
      config: {
        cardinality: 'SINGLE',
        targetTableId: 'tbl_other',
        labelFieldId: 'fld_label',
        onDelete: 'SET_NULL'
      },
      nullable: true,
      defaultValue: null
    }
  }
  const galleryManyFields = Array.from({ length: 10 }, (_, index) =>
    viewField(`fld_gallery_many_${index}`, `画廊字段 ${index}`, index + 10)
  )
  const galleryFields = [
    coverField,
    secondCoverField,
    titleField,
    statusField,
    notesField,
    relationField,
    ...galleryManyFields
  ]

  it('normalizes gallery config by pruning stale fields, defaults and duplicates', () => {
    expect(normalizeGalleryConfig(null, galleryFields)).toBeNull()
    expect(normalizeGalleryConfig({}, galleryFields)).toBeNull()
    expect(
      normalizeGalleryConfig(
        { coverFit: 'cover', cardSize: 'medium', cardFieldIds: [] },
        galleryFields
      )
    ).toEqual({ cardFieldIds: [] })
    expect(
      normalizeGalleryConfig(
        { coverFieldId: coverField.fieldId, cardFieldIds: ['fld_deleted'] },
        galleryFields
      )
    ).toEqual({ coverFieldId: coverField.fieldId, cardFieldIds: [] })
    expect(
      normalizeGalleryConfig(
        { coverFieldId: titleField.fieldId, coverFit: 'contain', cardSize: 'large' },
        galleryFields
      )
    ).toEqual({ coverFit: 'contain', cardSize: 'large' })
    expect(
      normalizeGalleryConfig(
        {
          coverFieldId: coverField.fieldId,
          cardFieldIds: [
            coverField.fieldId,
            notesField.fieldId,
            'fld_deleted',
            notesField.fieldId,
            ...galleryManyFields.map((field) => field.fieldId)
          ]
        },
        galleryFields
      )
    ).toEqual({
      coverFieldId: coverField.fieldId,
      cardFieldIds: [
        notesField.fieldId,
        ...galleryManyFields
          .slice(0, MAX_GALLERY_CARD_FIELDS - 1)
          .map((field) => field.fieldId)
      ]
    })
  })

  it('emits viewType gallery and only non-empty normalized gallery config', () => {
    const gridWithGallery = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'grid',
        gallery: { coverFieldId: coverField.fieldId }
      }),
      galleryFields
    )
    expect(gridWithGallery).not.toHaveProperty('viewType')
    expect(gridWithGallery).not.toHaveProperty('gallery')

    const noCover = buildNamedViewConfigFromWorkingState(
      workingState({ viewType: 'gallery', gallery: {} }),
      galleryFields
    )
    expect(noCover.viewType).toBe('gallery')
    expect(noCover).not.toHaveProperty('gallery')

    const defaultsOnly = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'gallery',
        gallery: { coverFit: 'cover', cardSize: 'medium' }
      }),
      galleryFields
    )
    expect(defaultsOnly.viewType).toBe('gallery')
    expect(defaultsOnly).not.toHaveProperty('gallery')

    const normalized = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'gallery',
        gallery: {
          coverFieldId: coverField.fieldId,
          coverFit: 'contain',
          cardSize: 'compact',
          cardFieldIds: [
            coverField.fieldId,
            notesField.fieldId,
            notesField.fieldId,
            'fld_deleted',
            titleField.fieldId
          ]
        }
      }),
      galleryFields
    )
    expect(normalized.viewType).toBe('gallery')
    expect(normalized.gallery).toEqual({
      coverFieldId: coverField.fieldId,
      coverFit: 'contain',
      cardSize: 'compact',
      cardFieldIds: [notesField.fieldId, titleField.fieldId]
    })

    const titleOnly = buildNamedViewConfigFromWorkingState(
      workingState({
        viewType: 'gallery',
        gallery: {
          coverFieldId: coverField.fieldId,
          coverFit: 'cover',
          cardSize: 'medium',
          cardFieldIds: []
        }
      }),
      galleryFields
    )
    expect(titleOnly.viewType).toBe('gallery')
    expect(titleOnly.gallery).toEqual({
      coverFieldId: coverField.fieldId,
      cardFieldIds: []
    })
  })

  it('reconciles deleted cover fields with a gentle notice and prunes card fields', () => {
    const deletedCover = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'gallery',
        gallery: {
          coverFieldId: 'fld_deleted',
          coverFit: 'contain',
          cardFieldIds: [notesField.fieldId, 'fld_deleted', notesField.fieldId]
        }
      },
      galleryFields
    )
    expect(deletedCover.config.viewType).toBe('gallery')
    expect(deletedCover.config.gallery).toEqual({
      coverFit: 'contain',
      cardFieldIds: [notesField.fieldId]
    })
    expect(deletedCover.galleryFallbackNotice).toContain('无封面')

    const nonAttachmentCover = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'gallery',
        gallery: { coverFieldId: titleField.fieldId, cardSize: 'large' }
      },
      galleryFields
    )
    expect(nonAttachmentCover.config.viewType).toBe('gallery')
    expect(nonAttachmentCover.config.gallery).toEqual({ cardSize: 'large' })
    expect(nonAttachmentCover.galleryFallbackNotice).toContain(titleField.displayName)

    const validGallery = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'gallery',
        gallery: {
          coverFieldId: coverField.fieldId,
          cardFieldIds: [notesField.fieldId, 'fld_deleted']
        }
      },
      galleryFields
    )
    expect(validGallery.config.viewType).toBe('gallery')
    expect(validGallery.config.gallery).toEqual({
      coverFieldId: coverField.fieldId,
      cardFieldIds: [notesField.fieldId]
    })
    expect(validGallery.galleryFallbackNotice).toBeUndefined()

    const omittedGallery = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'gallery'
      },
      galleryFields
    )
    expect(omittedGallery.config.viewType).toBe('gallery')
    expect(omittedGallery.config).not.toHaveProperty('gallery')
    expect(omittedGallery.galleryFallbackNotice).toBeUndefined()

    const titleOnlyGallery = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'gallery',
        gallery: {
          coverFieldId: coverField.fieldId,
          cardFieldIds: []
        }
      },
      galleryFields
    )
    expect(titleOnlyGallery.config.viewType).toBe('gallery')
    expect(titleOnlyGallery.config.gallery).toEqual({
      coverFieldId: coverField.fieldId,
      cardFieldIds: []
    })

    const allCardsDeleted = reconcileNamedViewConfig(
      {
        filter: { kind: 'matchAll' },
        sorts: [],
        hiddenFieldIds: [],
        columnWidths: {},
        viewType: 'gallery',
        gallery: {
          coverFieldId: coverField.fieldId,
          cardFieldIds: ['fld_deleted']
        }
      },
      galleryFields
    )
    expect(allCardsDeleted.config.gallery).toEqual({
      coverFieldId: coverField.fieldId,
      cardFieldIds: []
    })
  })

  it('keeps no-cover gallery views clean through save and apply round-trips', () => {
    const savedNoCover: NamedViewConfig = {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {},
      viewType: 'gallery',
      gallery: {}
    }
    const workingNoCover = workingState({ viewType: 'gallery', gallery: {} })
    expect(isNamedViewConfigDirty(savedNoCover, workingNoCover, galleryFields)).toBe(false)
    const omittedGallery: NamedViewConfig = {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {},
      viewType: 'gallery'
    }
    expect(
      isNamedViewConfigDirty(omittedGallery, workingNoCover, galleryFields)
    ).toBe(false)
    expect(isNamedViewConfigDirty(savedNoCover, workingState(), galleryFields)).toBe(true)

    const savedWithCover: NamedViewConfig = {
      ...savedNoCover,
      gallery: {
        coverFieldId: coverField.fieldId,
        coverFit: 'contain',
        cardSize: 'large',
        cardFieldIds: [notesField.fieldId, statusField.fieldId]
      }
    }
    const workingWithCover = workingState({
      viewType: 'gallery',
      gallery: {
        coverFieldId: coverField.fieldId,
        coverFit: 'contain',
        cardSize: 'large',
        cardFieldIds: [notesField.fieldId, statusField.fieldId]
      }
    })
    expect(isNamedViewConfigDirty(savedWithCover, workingWithCover, galleryFields)).toBe(
      false
    )
    // Explicit default values compare equal to omitted ones.
    expect(
      isNamedViewConfigDirty(
        {
          ...savedWithCover,
          gallery: {
            coverFieldId: coverField.fieldId,
            coverFit: 'cover',
            cardSize: 'medium',
            cardFieldIds: [notesField.fieldId, statusField.fieldId]
          }
        },
        workingWithCover,
        galleryFields
      )
    ).toBe(true)

    expect(
      isNamedViewConfigDirty(
        savedWithCover,
        workingState({ viewType: 'gallery', gallery: {} }),
        galleryFields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        savedWithCover,
        workingState({
          viewType: 'gallery',
          gallery: {
            coverFieldId: coverField.fieldId,
            coverFit: 'contain',
            cardSize: 'large',
            cardFieldIds: [statusField.fieldId, notesField.fieldId]
          }
        }),
        galleryFields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        savedWithCover,
        workingState({ viewType: 'gallery', gallery: { ...savedWithCover.gallery, coverFit: 'cover' } }),
        galleryFields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        savedWithCover,
        workingState({
          viewType: 'gallery',
          gallery: { ...savedWithCover.gallery, cardSize: 'medium' }
        }),
        galleryFields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        savedWithCover,
        workingState({
          viewType: 'gallery',
          gallery: { ...savedWithCover.gallery, coverFieldId: secondCoverField.fieldId }
        }),
        galleryFields
      )
    ).toBe(true)
  })

  it('keeps title-only gallery cardFieldIds: [] clean without snapping back to auto fields', () => {
    const savedTitleOnly: NamedViewConfig = {
      filter: { kind: 'matchAll' },
      sorts: [],
      hiddenFieldIds: [],
      columnWidths: {},
      viewType: 'gallery',
      gallery: {
        coverFieldId: coverField.fieldId,
        cardFieldIds: []
      }
    }
    const workingTitleOnly = workingState({
      viewType: 'gallery',
      gallery: {
        coverFieldId: coverField.fieldId,
        cardFieldIds: []
      }
    })
    expect(
      isNamedViewConfigDirty(savedTitleOnly, workingTitleOnly, galleryFields)
    ).toBe(false)
    // Auto mode (omitted cardFieldIds) is a real change from explicit title-only.
    expect(
      isNamedViewConfigDirty(
        savedTitleOnly,
        workingState({
          viewType: 'gallery',
          gallery: { coverFieldId: coverField.fieldId }
        }),
        galleryFields
      )
    ).toBe(true)
    expect(
      isNamedViewConfigDirty(
        {
          ...savedTitleOnly,
          gallery: { coverFieldId: coverField.fieldId }
        },
        workingTitleOnly,
        galleryFields
      )
    ).toBe(true)
    // The simplified auto-mode gallery config remains minimal and clean.
    expect(
      isNamedViewConfigDirty(
        {
          ...savedTitleOnly,
          gallery: { coverFieldId: coverField.fieldId }
        },
        workingState({
          viewType: 'gallery',
          gallery: { coverFieldId: coverField.fieldId }
        }),
        galleryFields
      )
    ).toBe(false)
  })
})
