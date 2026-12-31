import { z } from 'zod'
import {
  COLUMN_SUMMARY_OPS,
  FIELD_TYPES,
  GALLERY_CARD_SIZES,
  GALLERY_COVER_FITS,
  MAX_GALLERY_CARD_FIELDS,
  MAX_KANBAN_CARD_FIELDS,
  MAX_NAMED_VIEW_FIELD_ORDER,
  NAMED_VIEW_TYPES,
  SELECT_COLORS,
  type ColumnSummaryOp,
  type FieldDefinition,
  type NamedViewConfig
} from '@shared/catalog/catalog-types'
import {
  QUERY_DSL_LIMITS,
  QUERY_OPERATORS,
  QUERY_VALUE_TYPES,
  SORT_DIRECTIONS,
  type CommitChangeSetRequest,
  type QueryFilterNode,
  type RecordMutationOp,
  type RecordQueryRequest
} from '@shared/query-dsl/query-dsl-types'

/**
 * Strongly typed MCP tool schemas. They mirror the shared Catalog/Query DSL DTOs so agents see
 * real JSON Schema hints instead of opaque `z.any()` objects, while the backend keeps enforcing
 * the same limits during execution.
 */

// QUERY_VALUE_TYPES is the single source of truth; every member has one explicit variant here.
export const typedQueryValueSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('STRING'),
    value: z.string().describe('Plain text value')
  }),
  z.object({
    type: z.literal('STRING_ARRAY'),
    value: z.array(z.string()).describe('Multi-select or text list value')
  }),
  z.object({
    type: z.literal('INTEGER'),
    value: z.number().int().describe('Safe integer value')
  }),
  z.object({
    type: z.literal('DECIMAL'),
    value: z
      .union([z.number(), z.string()])
      .describe('Finite number or numeric string for exact decimals')
  }),
  z.object({
    type: z.literal('BOOLEAN'),
    value: z.boolean()
  }),
  z.object({
    type: z.literal('DATE'),
    value: z.string().describe('YYYY-MM-DD date string')
  }),
  z.object({
    type: z.literal('DATETIME'),
    value: z.string().describe('ISO-8601 datetime string')
  }),
  z.object({
    type: z.literal('JSON'),
    value: z.unknown().describe('Any JSON-serializable value')
  }),
  z.object({
    type: z.literal('RECORD_ID'),
    value: z.string().describe('Record identifier')
  }),
  z.object({
    type: z.literal('RECORD_ID_ARRAY'),
    value: z.array(z.string()).describe('Record identifier list')
  })
])

// Recursive lazy schema: the v4-mini JSON Schema converter emits a valid $ref/definitions graph,
// which the SDK's tools/list serializes without crashing.
export const queryFilterNodeSchema: z.ZodType<QueryFilterNode> = z.lazy(() =>
  z.union([
    z.object({
      kind: z.literal('matchAll')
    }),
    z.object({
      kind: z.literal('predicate'),
      fieldId: z.string().min(1).describe('Field identifier to filter on'),
      operator: z.enum([...QUERY_OPERATORS]).describe('Comparison operator'),
      value: typedQueryValueSchema
        .optional()
        .describe('Typed comparison value; omit for IS_NULL / IS_NOT_NULL')
    }),
    z.object({
      kind: z.literal('and'),
      // Empty AND is `true` and empty OR is `false` in query-sql-compiler.ts; stay compatible.
      children: z.array(queryFilterNodeSchema)
    }),
    z.object({
      kind: z.literal('or'),
      children: z.array(queryFilterNodeSchema)
    })
  ])
)

export const querySortSpecSchema = z.object({
  fieldId: z.string().min(1).describe('Field identifier to sort by'),
  direction: z.enum([...SORT_DIRECTIONS]).describe('ASC or DESC')
})

export const queryGroupSpecSchema = z.object({
  fieldId: z.string().min(1).describe('Field identifier to group by'),
  direction: z.enum([...SORT_DIRECTIONS]).describe('ASC or DESC')
})

export const queryExpandSpecSchema = z.object({
  fieldId: z.string().min(1).describe('Relation field identifier to expand'),
  includeDeleted: z.boolean().optional().describe('Include soft-deleted related records')
})

const columnSummaryOpSchema: z.ZodType<ColumnSummaryOp> = z.enum([...COLUMN_SUMMARY_OPS])

export const querySummarySpecSchema = z.object({
  fieldId: z.string().min(1).describe('Field identifier to summarize'),
  op: columnSummaryOpSchema.describe('Summary operator compatible with the field type')
})

export const recordQuerySchema = z
  .object({
    filter: queryFilterNodeSchema
      .optional()
      .describe('Recursive Query DSL filter tree; omit to match every record'),
    searchKeyword: z.string().optional().describe('Full-text keyword search'),
    sorts: z
      .array(querySortSpecSchema)
      .max(QUERY_DSL_LIMITS.maxSorts)
      .optional()
      .describe(`At most ${QUERY_DSL_LIMITS.maxSorts} sort specifications`),
    groups: z
      .array(queryGroupSpecSchema)
      .max(QUERY_DSL_LIMITS.maxGroups)
      .optional()
      .describe(`At most ${QUERY_DSL_LIMITS.maxGroups} group specifications`),
    expands: z.array(queryExpandSpecSchema).optional().describe('Relation expansions'),
    summaries: z
      .array(querySummarySpecSchema)
      .max(QUERY_DSL_LIMITS.maxSummaries)
      .optional()
      .describe(
        `At most ${QUERY_DSL_LIMITS.maxSummaries} column summaries computed over the full filtered set`
      ),
    limit: z
      .number()
      .int()
      .min(QUERY_DSL_LIMITS.minPageSize)
      .max(QUERY_DSL_LIMITS.maxPageSize)
      .optional()
      .describe(`Page size from ${QUERY_DSL_LIMITS.minPageSize} to ${QUERY_DSL_LIMITS.maxPageSize}`),
    offset: z.number().int().min(0).optional().describe('Zero-based row offset'),
    viewId: z
      .string()
      .min(1)
      .optional()
      .describe('Named view id whose saved filter, sorts, groups and summaries seed the query')
  })
  .describe('JimoTable Query DSL v1 request')

export const recordMutationOpSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('CREATE'),
    recordId: z.string().min(1).optional().describe('Optional client-supplied record id'),
    fields: z.record(z.string(), z.unknown()).describe('Field id to value map')
  }),
  z.object({
    kind: z.literal('UPDATE'),
    recordId: z.string().min(1),
    expectedVersion: z.number().int().min(1).optional().describe('Optimistic concurrency guard'),
    fields: z.record(z.string(), z.unknown()).describe('Field id to value map')
  }),
  z.object({
    kind: z.literal('DELETE'),
    recordId: z.string().min(1),
    expectedVersion: z.number().int().min(1).optional()
  }),
  z.object({
    kind: z.literal('RESTORE'),
    recordId: z.string().min(1),
    expectedVersion: z.number().int().min(1).optional()
  })
])

export const commitChangeSetRequestSchema = z.object({
  operations: z
    .array(recordMutationOpSchema)
    .min(1)
    .max(QUERY_DSL_LIMITS.maxChangeSetOps)
    .describe(`One atomic batch of at most ${QUERY_DSL_LIMITS.maxChangeSetOps} operations`),
  provenance: z
    .enum(['ui', 'mcp', 'lan_api', 'import'])
    .optional()
    .describe('Calling surface; MCP tools default it to "mcp"')
})

const selectOptionSchema = z.object({
  key: z.string().min(1).max(64).describe('Stable option key stored in records'),
  label: z.string().min(1).max(200).describe('Human-readable option label'),
  color: z.enum([...SELECT_COLORS]).describe('Design-system option color')
})

const selectOptionsConfigSchema = z.object({
  // field-value-codec.ts accepts an empty options list, so MCP must not reject it.
  options: z.array(selectOptionSchema).max(1_000)
})

function primitiveDefinitionSchema<T extends string>(type: T) {
  return z.object({
    type: z.literal(type),
    config: z.record(z.string(), z.unknown()).optional(),
    nullable: z.boolean().optional(),
    defaultValue: z.unknown().optional()
  })
}

export const fieldDefinitionSchema = z
  .discriminatedUnion('type', [
    z.object({
      type: z.literal('single_select'),
      config: selectOptionsConfigSchema,
      nullable: z.boolean().optional(),
      defaultValue: z.union([z.string(), z.null()]).optional()
    }),
    z.object({
      type: z.literal('multi_select'),
      config: selectOptionsConfigSchema,
      nullable: z.boolean().optional(),
      defaultValue: z.union([z.string(), z.array(z.string()), z.null()]).optional()
    }),
    z.object({
      type: z.literal('relation'),
      config: z.object({
        cardinality: z.enum(['SINGLE', 'MULTIPLE']),
        targetTableId: z.string().min(1),
        labelFieldId: z.string().min(1),
        onDelete: z.enum(['RESTRICT', 'SET_NULL'])
      }),
      nullable: z.boolean().optional(),
      defaultValue: z.null().optional()
    }),
    z.object({
      type: z.literal('attachment'),
      config: z.object({
        maxFiles: z.number().int().positive().max(1_000).optional()
      }),
      nullable: z.boolean().optional(),
      defaultValue: z.null().optional()
    }),
    primitiveDefinitionSchema('short_text'),
    primitiveDefinitionSchema('long_text'),
    primitiveDefinitionSchema('integer'),
    primitiveDefinitionSchema('decimal'),
    primitiveDefinitionSchema('boolean'),
    primitiveDefinitionSchema('date'),
    primitiveDefinitionSchema('datetime'),
    primitiveDefinitionSchema('url'),
    primitiveDefinitionSchema('email'),
    primitiveDefinitionSchema('json')
  ])
  .describe(
    `One of ${FIELD_TYPES.length} JimoTable field types with its definition metadata`
  )

const FORBIDDEN_CONFIG_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype'
])

/**
 * Zod's record parser drops an own `__proto__` key while assigning the parsed map, so a plain
 * `.refine` would never see it. Rejecting at preprocess time preserves the guard.
 */
function rejectForbiddenConfigKeys(value: unknown): unknown {
  if (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>).some((key) =>
      FORBIDDEN_CONFIG_KEYS.has(key)
    )
  ) {
    return null
  }
  return value
}

const columnWidthsSchema = z.preprocess(
  rejectForbiddenConfigKeys,
  z.record(z.string(), z.number()).describe('Field id to column width in pixels')
)

const columnSummariesSchema = z.preprocess(
  rejectForbiddenConfigKeys,
  z
    .record(z.string().min(1), columnSummaryOpSchema)
    .refine((summaries) => Object.keys(summaries).length <= QUERY_DSL_LIMITS.maxSummaries, {
      message: `At most ${QUERY_DSL_LIMITS.maxSummaries} column summaries are allowed`
    })
    .describe('Field id to persisted summary operator')
)

const viewFieldOrderSchema = z
  .array(
    z
      .string()
      .min(1)
      .refine((fieldId) => fieldId.trim().length > 0, {
        message: 'fieldOrder entries must be non-empty field ids'
      })
  )
  .max(MAX_NAMED_VIEW_FIELD_ORDER)
  .refine((fieldOrder) => new Set(fieldOrder).size === fieldOrder.length, {
    message: 'fieldOrder must not contain duplicate field ids'
  })
  .refine(
    (fieldOrder) => fieldOrder.every((fieldId) => !FORBIDDEN_CONFIG_KEYS.has(fieldId)),
    { message: 'fieldOrder must not contain prototype-sensitive keys' }
  )
  .describe('View-owned column order; absent means the table ordinal order')

const kanbanFieldIdSchema = z
  .string()
  .min(1)
  .refine((fieldId) => fieldId.trim().length > 0, {
    message: 'kanban field ids must be non-empty'
  })
  .refine((fieldId) => !FORBIDDEN_CONFIG_KEYS.has(fieldId), {
    message: 'kanban field ids must not be prototype-sensitive keys'
  })

const kanbanCardFieldIdsSchema = z
  .array(kanbanFieldIdSchema)
  .max(MAX_KANBAN_CARD_FIELDS)
  .refine((fieldIds) => new Set(fieldIds).size === fieldIds.length, {
    message: 'kanban cardFieldIds must not contain duplicate field ids'
  })
  .describe(`Ordered card summary field ids (at most ${MAX_KANBAN_CARD_FIELDS})`)

const kanbanConfigSchema = z.preprocess(
  rejectForbiddenConfigKeys,
  z.object({
    groupFieldId: kanbanFieldIdSchema.describe('single_select field whose options define lanes'),
    cardFieldIds: kanbanCardFieldIdsSchema.optional(),
    hideEmptyColumns: z.boolean().optional()
  })
)

const calendarFieldIdSchema = z
  .string()
  .min(1)
  .refine((fieldId) => fieldId.trim().length > 0, {
    message: 'calendar field ids must be non-empty'
  })
  .refine((fieldId) => !FORBIDDEN_CONFIG_KEYS.has(fieldId), {
    message: 'calendar field ids must not be prototype-sensitive keys'
  })

const calendarConfigSchema = z.preprocess(
  rejectForbiddenConfigKeys,
  z.object({
    dateFieldId: calendarFieldIdSchema.describe('date or datetime field placing records on days'),
    colorFieldId: calendarFieldIdSchema
      .optional()
      .describe('Optional single_select field used for event chip colors'),
    weekStartsOn: z
      .union([z.literal(0), z.literal(1)])
      .optional()
      .describe('First day of week: 1 = Monday (default), 0 = Sunday')
  })
)

const galleryFieldIdSchema = z
  .string()
  .min(1)
  .refine((fieldId) => fieldId.trim().length > 0, {
    message: 'gallery field ids must be non-empty'
  })
  .refine((fieldId) => !FORBIDDEN_CONFIG_KEYS.has(fieldId), {
    message: 'gallery field ids must not be prototype-sensitive keys'
  })

const galleryCardFieldIdsSchema = z
  .array(galleryFieldIdSchema)
  .max(MAX_GALLERY_CARD_FIELDS)
  .refine((fieldIds) => new Set(fieldIds).size === fieldIds.length, {
    message: 'gallery cardFieldIds must not contain duplicate field ids'
  })
  .describe(`Ordered card summary field ids (at most ${MAX_GALLERY_CARD_FIELDS})`)

const galleryConfigSchema = z.preprocess(
  rejectForbiddenConfigKeys,
  z.object({
    coverFieldId: galleryFieldIdSchema
      .optional()
      .describe('Attachment field supplying card cover images; omit for no cover'),
    coverFit: z.enum([...GALLERY_COVER_FITS]).optional().describe('Cover image fit mode'),
    cardSize: z.enum([...GALLERY_CARD_SIZES]).optional().describe('Card wall density'),
    cardFieldIds: galleryCardFieldIdsSchema.optional()
  })
)

export const namedViewConfigSchema = z.object({
  filter: queryFilterNodeSchema.describe('Saved filter tree'),
  sorts: z
    .array(querySortSpecSchema)
    .max(QUERY_DSL_LIMITS.maxSorts)
    .describe('Saved sort specifications'),
  groups: z
    .array(queryGroupSpecSchema)
    .max(QUERY_DSL_LIMITS.maxGroups)
    .optional()
    .describe('Saved grouping specifications'),
  hiddenFieldIds: z.array(z.string().min(1)).describe('Hidden field identifiers'),
  columnWidths: columnWidthsSchema,
  fieldOrder: viewFieldOrderSchema.optional(),
  density: z.enum(['compact', 'standard', 'comfortable']).optional(),
  columnSummaries: columnSummariesSchema.optional(),
  frozenColumns: z
    .union([z.literal(0), z.literal(1)])
    .optional()
    .describe('Number of leading columns pinned in this view; omitted or 0 means none'),
  viewType: z
    .enum([...NAMED_VIEW_TYPES])
    .optional()
    .describe('View form; omitted or grid uses the data grid'),
  kanban: kanbanConfigSchema.optional().describe('Kanban board configuration'),
  calendar: calendarConfigSchema.optional().describe('Calendar view configuration'),
  gallery: galleryConfigSchema.optional().describe('Gallery view configuration')
}).superRefine((value, ctx) => {
  if (value.viewType === 'kanban' && value.kanban === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['kanban'],
      message: 'kanban config is required when viewType is kanban'
    })
  }
  if (value.viewType === 'calendar' && value.calendar === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['calendar'],
      message: 'calendar config is required when viewType is calendar'
    })
  }
})

export type TypedQueryValueInput = z.infer<typeof typedQueryValueSchema>
export type RecordQueryInput = z.infer<typeof recordQuerySchema>
export type RecordMutationOpInput = z.infer<typeof recordMutationOpSchema>
export type CommitChangeSetRequestInput = z.infer<typeof commitChangeSetRequestSchema>
export type FieldDefinitionInput = z.infer<typeof fieldDefinitionSchema>
export type NamedViewConfigInput = z.infer<typeof namedViewConfigSchema>

// Compile-time drift guards. `AssertTrue` fails the typecheck whenever its argument is not `true`,
// so a schema that drifts away from the shared engine contract can no longer compile silently.
type AssertTrue<T extends true> = T
type Assignable<From, To> = [From] extends [To] ? true : false
type MutuallyAssignable<A, B> =
  Assignable<A, B> extends true ? Assignable<B, A> : false

export type AssertRecordQueryCompatible = AssertTrue<
  MutuallyAssignable<RecordQueryInput, RecordQueryRequest>
>
export type AssertRecordMutationCompatible = AssertTrue<
  MutuallyAssignable<RecordMutationOpInput, RecordMutationOp>
>
export type AssertCommitChangeSetCompatible = AssertTrue<
  MutuallyAssignable<CommitChangeSetRequestInput, CommitChangeSetRequest>
>
export type AssertNamedViewConfigCompatible = AssertTrue<
  MutuallyAssignable<NamedViewConfigInput, NamedViewConfig>
>
// FieldDefinition requires `nullable`/`defaultValue` and combines single/multi select into one
// tag, so the comparable contract is the type-specific configuration union, checked both ways.
export type AssertFieldDefinitionCompatible = AssertTrue<
  MutuallyAssignable<NonNullable<FieldDefinitionInput['config']>, FieldDefinition['config']>
>

// QUERY_VALUE_TYPES must stay fully covered by the discriminated union above.
export type AssertQueryValueTypesCovered = AssertTrue<
  MutuallyAssignable<TypedQueryValueInput['type'], (typeof QUERY_VALUE_TYPES)[number]>
>
