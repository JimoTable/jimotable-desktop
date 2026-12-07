import type { CatalogField } from '@shared/catalog/catalog-types'

/**
 * Grouping only makes sense for low-cardinality scalars. Multi-value and
 * free-form payload columns would produce one bucket per record.
 */
export function isGroupableField(field: CatalogField): boolean {
  switch (field.fieldType) {
    case 'single_select':
    case 'boolean':
    case 'date':
    case 'datetime':
    case 'short_text':
    case 'integer':
    case 'decimal':
    case 'url':
    case 'email':
      return true
    case 'relation':
      return (
        field.definition.type === 'relation' &&
        field.definition.config.cardinality === 'SINGLE'
      )
    default:
      return false
  }
}

/** Lower rank wins; unique scalars fall to the end so names never group first. */
function groupPriority(field: CatalogField): number {
  switch (field.fieldType) {
    case 'single_select':
      return 0
    case 'boolean':
      return 1
    case 'relation':
      return 2
    case 'date':
      return 3
    default:
      return field.unique ? 5 : 4
  }
}

export function pickDefaultGroupField(
  fields: CatalogField[],
  usedFieldIds: ReadonlySet<string> = new Set()
): CatalogField | null {
  const candidates = fields
    .map((field, index) => ({ field, index }))
    .filter(({ field }) => isGroupableField(field) && !usedFieldIds.has(field.fieldId))
    .sort((left, right) => {
      const byPriority = groupPriority(left.field) - groupPriority(right.field)
      // Stable tie-break on catalog order keeps the pick deterministic.
      return byPriority !== 0 ? byPriority : left.index - right.index
    })
  return candidates[0]?.field ?? null
}
