import type { CatalogField } from '@shared/catalog/catalog-types'
import type {
  QueryFilterNode,
  QueryOperator
} from '@shared/query-dsl/query-dsl-types'
import { selectOptionLabel } from './field-query-value'

export type FilterPredicateNode = Extract<QueryFilterNode, { kind: 'predicate' }>
export type FilterGroupNode = Extract<QueryFilterNode, { kind: 'and' | 'or' }>
export type FilterLogic = 'AND' | 'OR'
/** Structural shape of the stored root, kept so an untouched Apply round-trips exactly. */
export type FilterRootKind = 'matchAll' | 'predicate' | 'and' | 'or'
export type FilterFieldLookup =
  | ReadonlyMap<string, CatalogField>
  | Readonly<Record<string, CatalogField>>

function lookupField(
  fieldById: FilterFieldLookup,
  fieldId: string
): CatalogField | undefined {
  if (fieldById instanceof Map) {
    return fieldById.get(fieldId)
  }
  return (fieldById as Readonly<Record<string, CatalogField>>)[fieldId]
}

export type FilterChildSlot = 'predicate' | 'preserved'

export interface FilterEditorModel {
  logic: FilterLogic
  rootKind: FilterRootKind
  predicates: FilterPredicateNode[]
  /**
   * Every non-predicate child of the root, kept verbatim: nested groups (even empty
   * `and([])`/`or([])`) and `matchAll` children all change the query meaning and must
   * never be dropped behind the user's back.
   */
  preservedNodes: QueryFilterNode[]
  /**
   * Original child kinds in order, so an untouched Apply reproduces `and([or([]), P])`
   * and friends exactly instead of reordering the mixed tree.
   */
  childOrder: FilterChildSlot[]
}

export const FILTER_OPERATOR_LABELS: Record<QueryOperator, string> = {
  EQ: '等于',
  NE: '不等于',
  LT: '小于',
  LTE: '小于等于',
  GT: '大于',
  GTE: '大于等于',
  IS_NULL: '为空',
  IS_NOT_NULL: '不为空',
  CONTAINS: '包含',
  STARTS_WITH: '开头是',
  ENDS_WITH: '结尾是'
}

export function filterOperatorLabel(operator: QueryOperator): string {
  return FILTER_OPERATOR_LABELS[operator]
}

/**
 * Splits any stored filter into the flat editor rows, the untouched non-predicate children and
 * the root shape. Empty AND (true) and empty OR (false) are not interchangeable, so nothing is
 * dropped here; only the user may remove a preserved node or clear the filter.
 */
export function decomposeFilterForEditor(filter: QueryFilterNode): FilterEditorModel {
  if (filter.kind === 'matchAll') {
    return {
      logic: 'AND',
      rootKind: 'matchAll',
      predicates: [],
      preservedNodes: [],
      childOrder: []
    }
  }
  if (filter.kind === 'predicate') {
    return {
      logic: 'AND',
      rootKind: 'predicate',
      predicates: [filter],
      preservedNodes: [],
      childOrder: ['predicate']
    }
  }
  const predicates: FilterPredicateNode[] = []
  const preservedNodes: QueryFilterNode[] = []
  const childOrder: FilterChildSlot[] = []
  for (const child of filter.children) {
    if (child.kind === 'predicate') {
      predicates.push(child)
      childOrder.push('predicate')
    } else {
      preservedNodes.push(child)
      childOrder.push('preserved')
    }
  }
  return {
    logic: filter.kind === 'or' ? 'OR' : 'AND',
    rootKind: filter.kind,
    predicates,
    preservedNodes,
    childOrder
  }
}

/**
 * Rebuilds the filter on apply. A root that was an `and`/`or` group keeps its wrapper even when
 * it is empty or single-child, so unchanged Apply is a lossless round-trip; a root that was
 * `matchAll`/`predicate` only grows a group when the editor actually added siblings.
 */
export function composeFilterFromEditor(
  logic: FilterLogic,
  predicates: readonly FilterPredicateNode[],
  preservedNodes: readonly QueryFilterNode[],
  rootKind: FilterRootKind = 'matchAll',
  childOrder?: readonly FilterChildSlot[]
): QueryFilterNode {
  const groupKind = logic === 'OR' ? ('or' as const) : ('and' as const)
  if (rootKind === 'and' || rootKind === 'or') {
    const children: QueryFilterNode[] = []
    let predicateIndex = 0
    let preservedIndex = 0
    for (const slot of childOrder ?? []) {
      if (slot === 'predicate') {
        const predicate = predicates[predicateIndex]
        if (predicate) {
          children.push(predicate)
          predicateIndex += 1
        }
      } else {
        const preserved = preservedNodes[preservedIndex]
        if (preserved) {
          children.push(preserved)
          preservedIndex += 1
        }
      }
    }
    // Conditions added after the editor opened append after the untouched children.
    children.push(...predicates.slice(predicateIndex))
    children.push(...preservedNodes.slice(preservedIndex))
    return { kind: groupKind, children }
  }
  const children: QueryFilterNode[] = [...predicates, ...preservedNodes]
  if (children.length === 0) {
    return { kind: 'matchAll' }
  }
  if (children.length === 1) {
    return children[0] as QueryFilterNode
  }
  return { kind: groupKind, children }
}

function predicateValueLabel(field: CatalogField | undefined, value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return '(空)'
  }
  if (!field) {
    return Array.isArray(value) ? value.map((item) => String(item)).join('、') : String(value)
  }
  if (field.fieldType === 'boolean') {
    return value === true ? '是' : '否'
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => predicateValueLabel(field, item))
      .join('、')
  }
  if (field.fieldType === 'single_select' || field.fieldType === 'multi_select') {
    return selectOptionLabel(field, String(value))
  }
  if (typeof value === 'object') {
    return JSON.stringify(value)
  }
  return String(value)
}

function summarizePredicate(
  node: FilterPredicateNode,
  fieldById: FilterFieldLookup
): string {
  const field = lookupField(fieldById, node.fieldId)
  const fieldName = field?.displayName ?? node.fieldId
  const operatorLabel = filterOperatorLabel(node.operator)
  if (node.operator === 'IS_NULL' || node.operator === 'IS_NOT_NULL') {
    return `${fieldName} ${operatorLabel}`
  }
  return `${fieldName} ${operatorLabel} ${predicateValueLabel(field, node.value?.value)}`
}

function summarizeNode(
  node: QueryFilterNode,
  fieldById: FilterFieldLookup
): string {
  if (node.kind === 'matchAll') {
    return '匹配全部记录'
  }
  if (node.kind === 'predicate') {
    return summarizePredicate(node, fieldById)
  }
  const joiner = node.kind === 'or' ? ' 或 ' : ' 且 '
  if (node.children.length === 0) {
    return node.kind === 'or' ? '(空 OR 组：匹配不到记录)' : '(空 AND 组：匹配全部记录)'
  }
  return `(${node.children.map((child) => summarizeNode(child, fieldById)).join(joiner)})`
}

/** Renders any nested and/or tree as one readable Chinese expression. */
export function summarizeFilterNode(
  node: QueryFilterNode,
  fieldById: FilterFieldLookup
): string {
  return summarizeNode(node, fieldById)
}
