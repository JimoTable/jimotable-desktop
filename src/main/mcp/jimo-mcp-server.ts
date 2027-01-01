import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ErrorCode, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import {
  FIELD_TYPES,
  type BaseRecordSearchOptions,
  type NamedViewConfig,
  type TabularFormat
} from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import type {
  CommitChangeSetRequest,
  RecordQueryRequest
} from '@shared/query-dsl/query-dsl-types'
import type { JimoBackendApi } from '@shared/rpc/backend-rpc-contract'
import { z } from 'zod'
import { JIMO_APP_VERSION } from '../runtime-version'
import {
  commitChangeSetRequestSchema,
  fieldDefinitionSchema,
  namedViewConfigSchema,
  recordQuerySchema
} from './mcp-tool-schemas'
import {
  assertLocalFilePathAllowed,
  readLocalTabularFileBase64,
  resolveTabularFormat,
  validateAbsoluteFilePath,
  writeLocalTabularFile
} from './mcp-local-tabular-files'

const fieldTypeSchema = z.enum([...FIELD_TYPES])

function jsonResult(value: unknown): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value ?? null, null, 2) }]
  }
}

function errorResult(error: unknown): CallToolResult {
  const payload =
    error instanceof JimoError
      ? error.toPayload()
      : {
          code: 'INTERNAL_ERROR',
          message: error instanceof Error ? error.message : String(error)
        }
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }]
  }
}

async function execute(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return jsonResult(await fn())
  } catch (error) {
    return errorResult(error)
  }
}

function throwResourceError(error: unknown): never {
  if (error instanceof JimoError) {
    const invalidRequest =
      error.code === 'NOT_FOUND' ||
      error.code === 'INVALID_IDENTIFIER' ||
      error.code === 'INVALID_PAYLOAD'
    if (invalidRequest) {
      throw new McpError(ErrorCode.InvalidParams, error.message)
    }
  }
  // Resource errors must not leak local paths or stacks to remote MCP clients.
  throw new McpError(ErrorCode.InternalError, 'MCP resource read failed')
}

interface ToolConfig {
  description?: string
  inputSchema?: unknown
}

type ToolHandler = (args: Record<string, unknown>) => Promise<CallToolResult>
type ToolRegistrar = (name: string, config: ToolConfig, handler: ToolHandler) => unknown

export interface JimoMcpServerOptions {
  version?: string
  /** Only stdio or loopback HTTP MCP may read/write arbitrary local paths. */
  allowLocalFilePaths?: boolean
}

/** Builds a fresh MCP server with the JimoTable tool surface bound to one backend API. */
export function createJimoMcpServer(
  api: JimoBackendApi,
  options: JimoMcpServerOptions = {}
): McpServer {
  const server = new McpServer({
    name: 'jimotable',
    version: options.version ?? JIMO_APP_VERSION
  })
  // The SDK's generic zod inference is very deep; runtime validation still comes from these schemas.
  const registerTool = server.registerTool.bind(server) as unknown as ToolRegistrar

  registerTool(
    'jimo_list_bases',
    { description: 'List all JimoTable bases in the local workspace.' },
    async () => execute(() => api.listBases())
  )

  registerTool(
    'jimo_list_starter_templates',
    {
      description:
        'List built-in declarative starter templates with their tables, fields, views and relation chain.'
    },
    async () => execute(() => api.listStarterTemplates())
  )

  registerTool(
    'jimo_apply_starter_template',
    {
      description:
        'Atomically create a new Base from a built-in starter template, including tables, fields, relations, named views and optional sample records.',
      inputSchema: z
        .object({
          templateId: z
            .string()
            .min(1)
            .max(64)
            .describe('Starter template id from jimo_list_starter_templates'),
          displayName: z
            .string()
            .trim()
            .min(1)
            .max(120)
            .describe('Display name for the new Base'),
          includeSampleRecords: z
            .boolean()
            .optional()
            .describe('Include connected sample records (default true)')
        })
        .strict()
    },
    async (args) => {
      const { templateId, displayName, includeSampleRecords } = args as {
        templateId: string
        displayName: string
        includeSampleRecords?: boolean
      }
      return execute(() =>
        api.instantiateStarterTemplate({
          templateId,
          displayName,
          ...(includeSampleRecords === undefined ? {} : { includeSampleRecords })
        })
      )
    }
  )

  registerTool(
    'jimo_create_base',
    {
      description: 'Create a new JimoTable base.',
      inputSchema: { displayName: z.string().min(1).describe('Base display name') }
    },
    async (args) => {
      const { displayName } = args as { displayName: string }
      return execute(() => api.createBase({ displayName }))
    }
  )

  registerTool(
    'jimo_update_base',
    {
      description: 'Rename an existing base.',
      inputSchema: {
        baseId: z.string().min(1).describe('Base identifier'),
        displayName: z.string().min(1).describe('New base display name')
      }
    },
    async (args) => {
      const { baseId, displayName } = args as { baseId: string; displayName: string }
      return execute(() => api.updateBase({ baseId, displayName }))
    }
  )

  registerTool(
    'jimo_delete_base',
    {
      description: 'Permanently delete a base and every table inside it.',
      inputSchema: {
        baseId: z.string().min(1).describe('Base identifier'),
        confirm: z
          .literal(true)
          .describe('Must be true to permanently delete the base and all its tables')
      }
    },
    async (args) => {
      const { baseId, confirm } = args as { baseId: string; confirm: boolean }
      return execute(async () => {
        if (confirm !== true) {
          throw new JimoError(
            'INVALID_PAYLOAD',
            'confirm must be true to permanently delete the base and all its tables'
          )
        }
        await api.deleteBase(baseId)
        return { ok: true }
      })
    }
  )

  registerTool(
    'jimo_get_base_schema',
    {
      description: 'Read the complete schema snapshot of one base.',
      inputSchema: { baseId: z.string().min(1).describe('Base identifier') }
    },
    async (args) => {
      const { baseId } = args as { baseId: string }
      return execute(() => api.getBaseSchema(baseId))
    }
  )

  registerTool(
    'jimo_create_table',
    {
      description: 'Create a table inside a base, optionally with initial fields.',
      inputSchema: {
        baseId: z.string().min(1),
        displayName: z.string().min(1),
        initialFields: z
          .array(
            z.object({
              displayName: z.string().min(1),
              fieldType: fieldTypeSchema,
              unique: z.boolean().optional(),
              definition: fieldDefinitionSchema.optional()
            })
          )
          .optional()
      }
    },
    async (args) => {
      const { baseId, displayName, initialFields } = args as {
        baseId: string
        displayName: string
        initialFields?: unknown[]
      }
      return execute(() =>
        api.createTable({ baseId, displayName, initialFields: initialFields as never })
      )
    }
  )

  registerTool(
    'jimo_rename_table',
    {
      description: 'Rename an existing table.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        displayName: z.string().min(1)
      }
    },
    async (args) => {
      const { baseId, tableId, displayName } = args as {
        baseId: string
        tableId: string
        displayName: string
      }
      return execute(() => api.renameTable(baseId, tableId, displayName))
    }
  )

  registerTool(
    'jimo_reorder_table',
    {
      description: 'Move a table to a new position among active tables in a base.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        targetOrder: z.number().int().min(0).describe('Zero-based target position (clamped to the end)')
      }
    },
    async (args) => {
      const { baseId, tableId, targetOrder } = args as {
        baseId: string
        tableId: string
        targetOrder: number
      }
      return execute(() => api.reorderTable(baseId, tableId, targetOrder))
    }
  )

  registerTool(
    'jimo_duplicate_table',
    {
      description: 'Duplicate a table, its fields, named views, and optionally its records.',
      inputSchema: {
        baseId: z.string().min(1),
        sourceTableId: z.string().min(1),
        displayName: z.string().min(1).max(120),
        includeRecords: z.boolean().optional().describe('Also copy existing non-deleted records')
      }
    },
    async (args) => {
      const { baseId, sourceTableId, displayName, includeRecords } = args as {
        baseId: string
        sourceTableId: string
        displayName: string
        includeRecords?: boolean
      }
      return execute(() =>
        api.duplicateTable({
          baseId,
          sourceTableId,
          displayName,
          ...(includeRecords === undefined ? {} : { includeRecords })
        })
      )
    }
  )

  registerTool(
    'jimo_delete_table',
    {
      description: 'Soft delete a table, or permanently purge it with purge=true.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        purge: z.boolean().optional().describe('Permanently drop the table instead of trashing it')
      }
    },
    async (args) => {
      const { baseId, tableId, purge } = args as {
        baseId: string
        tableId: string
        purge?: boolean
      }
      return execute(async () => {
        if (purge === true) {
          await api.purgeTable(baseId, tableId)
        } else {
          await api.softDeleteTable(baseId, tableId)
        }
        return { ok: true, purged: purge === true }
      })
    }
  )

  registerTool(
    'jimo_restore_table',
    {
      description: 'Restore a soft-deleted table from the trash.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1)
      }
    },
    async (args) => {
      const { baseId, tableId } = args as { baseId: string; tableId: string }
      return execute(() => api.restoreTable(baseId, tableId))
    }
  )

  registerTool(
    'jimo_create_field',
    {
      description: 'Add a field to a table.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        displayName: z.string().min(1),
        fieldType: fieldTypeSchema,
        unique: z.boolean().optional(),
        definition: fieldDefinitionSchema.optional()
      }
    },
    async (args) => {
      const { baseId, tableId, displayName, fieldType, unique, definition } = args as {
        baseId: string
        tableId: string
        displayName: string
        fieldType: (typeof FIELD_TYPES)[number]
        unique?: boolean
        definition?: unknown
      }
      return execute(() =>
        api.createField({
          baseId,
          tableId,
          displayName,
          fieldType,
          unique,
          definition: definition as never
        })
      )
    }
  )

  registerTool(
    'jimo_update_field',
    {
      description: 'Rename, reorder, toggle uniqueness or change a field definition.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        fieldId: z.string().min(1),
        displayName: z.string().min(1).optional(),
        ordinal: z.number().int().nonnegative().optional(),
        unique: z.boolean().optional(),
        definition: fieldDefinitionSchema.optional()
      }
    },
    async (args) => {
      const { baseId, tableId, fieldId, displayName, ordinal, unique, definition } = args as {
        baseId: string
        tableId: string
        fieldId: string
        displayName?: string
        ordinal?: number
        unique?: boolean
        definition?: unknown
      }
      return execute(() =>
        api.updateField({
          baseId,
          tableId,
          fieldId,
          displayName,
          ordinal,
          unique,
          definition: definition as never
        })
      )
    }
  )

  registerTool(
    'jimo_delete_field',
    {
      description: 'Permanently remove a field and its physical column.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        fieldId: z.string().min(1)
      }
    },
    async (args) => {
      const { baseId, tableId, fieldId } = args as {
        baseId: string
        tableId: string
        fieldId: string
      }
      return execute(async () => {
        await api.deleteField(baseId, tableId, fieldId)
        return { ok: true }
      })
    }
  )

  registerTool(
    'jimo_query_records',
    {
      description: 'Query records with the JimoTable Query DSL v1, optionally through a named view.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        viewId: z
          .string()
          .min(1)
          .optional()
          .describe('Named view id; equivalent to query.viewId and must not conflict with it'),
        query: recordQuerySchema.optional()
      }
    },
    async (args) => {
      const { baseId, tableId, viewId, query } = args as {
        baseId: string
        tableId: string
        viewId?: string
        query?: Record<string, unknown>
      }
      return execute(() => {
        const request = (query ?? {}) as RecordQueryRequest
        if (viewId !== undefined && request.viewId !== undefined && request.viewId !== viewId) {
          throw new JimoError(
            'INVALID_PAYLOAD',
            'viewId conflicts with query.viewId; provide the same value or only one of them'
          )
        }
        const effectiveQuery: RecordQueryRequest =
          viewId === undefined ? request : { ...request, viewId }
        return api.queryRecords(baseId, tableId, effectiveQuery)
      })
    }
  )

  registerTool(
    'jimo_get_record',
    {
      description: 'Read one record by id.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        recordId: z.string().min(1)
      }
    },
    async (args) => {
      const { baseId, tableId, recordId } = args as {
        baseId: string
        tableId: string
        recordId: string
      }
      return execute(() => api.getRecord(baseId, tableId, recordId))
    }
  )

  registerTool(
    'jimo_list_record_backlinks',
    {
      description: 'List records in other fields or tables that reference this record.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        recordId: z.string().min(1),
        limitPerField: z.number().int().min(1).max(100).optional().describe('Maximum source records per relation field')
      }
    },
    async (args) => {
      const { baseId, tableId, recordId, limitPerField } = args as {
        baseId: string
        tableId: string
        recordId: string
        limitPerField?: number
      }
      return execute(() =>
        api.listRecordBacklinks(
          baseId,
          tableId,
          recordId,
          limitPerField === undefined ? undefined : { limitPerField }
        )
      )
    }
  )

  registerTool(
    'jimo_search_base_records',
    {
      description:
        'Search records across active tables in a base by keyword, returning ranked matches with table and field context.',
      inputSchema: {
        baseId: z.string().min(1).describe('Base identifier'),
        keyword: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .describe('Search keyword (1-200 characters after trimming)'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe('Maximum total matches returned (default 20)'),
        limitPerTable: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe('Maximum matches scanned per table (default 5)'),
        tableIds: z
          .array(z.string().min(1))
          .min(1)
          .max(50)
          .optional()
          .describe('Optional active table ids to restrict the search to'),
        preferredTableId: z
          .string()
          .min(1)
          .optional()
          .describe('Optional active table id prioritized first')
      }
    },
    async (args) => {
      const { baseId, keyword, limit, limitPerTable, tableIds, preferredTableId } = args as {
        baseId: string
        keyword: string
        limit?: number
        limitPerTable?: number
        tableIds?: string[]
        preferredTableId?: string
      }
      const options: BaseRecordSearchOptions = {
        ...(limit === undefined ? {} : { limit }),
        ...(limitPerTable === undefined ? {} : { limitPerTable }),
        ...(tableIds === undefined ? {} : { tableIds }),
        ...(preferredTableId === undefined ? {} : { preferredTableId })
      }
      return execute(() =>
        api.searchBaseRecords(
          baseId,
          keyword,
          Object.keys(options).length === 0 ? undefined : options
        )
      )
    }
  )

  registerTool(
    'jimo_commit_changeset',
    {
      description: 'Commit an atomic create/update/delete/restore ChangeSet.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        request: commitChangeSetRequestSchema
      }
    },
    async (args) => {
      const { baseId, tableId, request } = args as {
        baseId: string
        tableId: string
        request: CommitChangeSetRequest
      }
      return execute(() =>
        api.commitChangeSet(baseId, tableId, {
          ...request,
          // MCP writes are always attributable even when the client omits provenance.
          provenance: request.provenance ?? 'mcp'
        })
      )
    }
  )

  registerTool(
    'jimo_list_trash',
    {
      description: 'List trashed tables and/or records in a base.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1).optional()
      }
    },
    async (args) => {
      const { baseId, tableId } = args as { baseId: string; tableId?: string }
      return execute(async () => ({
        tables: await api.listTrashTables(baseId),
        records: await api.listTrashRecords(baseId, tableId)
      }))
    }
  )

  registerTool(
    'jimo_empty_trash',
    {
      description: 'Permanently empty all trashed tables and records in a base.',
      inputSchema: { baseId: z.string().min(1) }
    },
    async (args) => {
      const { baseId } = args as { baseId: string }
      return execute(() => api.emptyBaseTrash(baseId))
    }
  )

  registerTool(
    'jimo_purge_record',
    {
      description: 'Permanently purge a trashed record.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        recordId: z.string().min(1)
      }
    },
    async (args) => {
      const { baseId, tableId, recordId } = args as {
        baseId: string
        tableId: string
        recordId: string
      }
      return execute(async () => {
        await api.purgeRecord(baseId, tableId, recordId)
        return { ok: true }
      })
    }
  )

  const tabularFormatSchema = z.enum(['csv', 'xlsx'])
  const allowLocalFilePaths = options.allowLocalFilePaths === true

  registerTool(
    'jimo_preview_tabular_import',
    {
      description:
        'Parse a local CSV/XLSX file path and preview headers, sample rows and row count. Local stdio or loopback MCP only.',
      inputSchema: {
        filePath: z.string().min(1).describe('Absolute path to a local .csv or .xlsx file'),
        format: tabularFormatSchema.optional()
      }
    },
    async (args) => {
      const { filePath, format } = args as { filePath: string; format?: TabularFormat }
      return execute(() => {
        assertLocalFilePathAllowed(allowLocalFilePaths)
        validateAbsoluteFilePath(filePath, 'filePath')
        const resolvedFormat = resolveTabularFormat(filePath, format)
        const fileBytesBase64 = readLocalTabularFileBase64(filePath)
        return api.previewTabularImport(resolvedFormat, fileBytesBase64)
      })
    }
  )

  registerTool(
    'jimo_execute_tabular_import',
    {
      description:
        'Atomically import a local CSV/XLSX file path into one table, optionally upserting on a unique field. Local stdio or loopback MCP only.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        filePath: z.string().min(1).describe('Absolute path to a local .csv or .xlsx file'),
        format: tabularFormatSchema.optional(),
        mappings: z.array(
          z.object({
            sourceHeader: z.string(),
            targetFieldId: z.string().nullable(),
            createField: z
              .object({
                displayName: z.string().min(1),
                fieldType: fieldTypeSchema
              })
              .optional()
          })
        ),
        upsertUniqueFieldId: z.string().optional()
      }
    },
    async (args) => {
      const input = args as {
        baseId: string
        tableId: string
        filePath: string
        format?: TabularFormat
        mappings: Array<{
          sourceHeader: string
          targetFieldId: string | null
          createField?: { displayName: string; fieldType: string }
        }>
        upsertUniqueFieldId?: string
      }
      return execute(() => {
        assertLocalFilePathAllowed(allowLocalFilePaths)
        validateAbsoluteFilePath(input.filePath, 'filePath')
        const resolvedFormat = resolveTabularFormat(input.filePath, input.format)
        return api.executeTabularImport({
          baseId: input.baseId,
          tableId: input.tableId,
          format: resolvedFormat,
          fileBytesBase64: readLocalTabularFileBase64(input.filePath),
          mappings: input.mappings as never,
          upsertUniqueFieldId: input.upsertUniqueFieldId
        })
      })
    }
  )

  registerTool(
    'jimo_export_tabular',
    {
      description:
        'Export table records (optionally filtered) to a local CSV/XLSX file path and return only metadata. Local stdio or loopback MCP only.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        outputPath: z
          .string()
          .min(1)
          .describe('Absolute path to write; .csv or .xlsx is inferred when format is omitted'),
        format: tabularFormatSchema.optional(),
        query: recordQuerySchema.optional(),
        fieldIds: z.array(z.string().min(1)).optional(),
        recordIds: z
          .array(z.string().min(1))
          .optional()
          .describe('Optional explicit logical record ids to export; rows keep query ordering'),
        valueMode: z
          .enum(['raw', 'display'])
          .optional()
          .describe(
            "Cell value mode: 'raw' (default) exports stored values; 'display' exports human-readable labels for select, relation, attachment and boolean fields"
          ),
        overwrite: z.boolean().optional()
      }
    },
    async (args) => {
      const {
        baseId,
        tableId,
        outputPath,
        format,
        query,
        fieldIds,
        recordIds,
        valueMode,
        overwrite
      } = args as {
        baseId: string
        tableId: string
        outputPath: string
        format?: TabularFormat
        query?: RecordQueryRequest
        fieldIds?: string[]
        recordIds?: string[]
        valueMode?: 'raw' | 'display'
        overwrite?: boolean
      }
      return execute(async () => {
        assertLocalFilePathAllowed(allowLocalFilePaths)
        validateAbsoluteFilePath(outputPath, 'outputPath')
        const resolvedFormat = resolveTabularFormat(outputPath, format)
        const exported = await api.exportTabular({
          baseId,
          tableId,
          format: resolvedFormat,
          ...(query === undefined ? {} : { query }),
          ...(fieldIds === undefined ? {} : { fieldIds }),
          ...(recordIds === undefined ? {} : { recordIds }),
          ...(valueMode === undefined ? {} : { valueMode })
        })
        const written = writeLocalTabularFile(
          outputPath,
          exported.bytesBase64,
          overwrite ?? true
        )
        return {
          outputPath: written.outputPath,
          fileName: exported.fileName,
          format: resolvedFormat,
          mimeType: exported.mimeType,
          rowCount: exported.rowCount,
          byteLength: written.byteLength
        }
      })
    }
  )

  registerTool(
    'jimo_list_views',
    {
      description: 'List the named views saved on one table.',
      inputSchema: {
        baseId: z.string().min(1).describe('Base identifier'),
        tableId: z.string().min(1).describe('Table identifier')
      }
    },
    async (args) => {
      const { baseId, tableId } = args as { baseId: string; tableId: string }
      return execute(() => api.listViews(baseId, tableId))
    }
  )

  registerTool(
    'jimo_save_view',
    {
      description: 'Create or update a named view (filter, sorts, groups and column layout).',
      inputSchema: {
        baseId: z.string().min(1).describe('Base identifier'),
        tableId: z.string().min(1).describe('Table identifier'),
        viewId: z.string().min(1).optional().describe('Existing view id to update'),
        displayName: z.string().min(1).describe('View tab label'),
        isDefault: z.boolean().optional().describe('Make this the default view'),
        config: namedViewConfigSchema
      }
    },
    async (args) => {
      const { baseId, tableId, viewId, displayName, isDefault, config } = args as {
        baseId: string
        tableId: string
        viewId?: string
        displayName: string
        isDefault?: boolean
        config: NamedViewConfig
      }
      return execute(() =>
        api.saveView({
          baseId,
          tableId,
          displayName,
          config,
          ...(viewId === undefined ? {} : { viewId }),
          ...(isDefault === undefined ? {} : { isDefault })
        })
      )
    }
  )

  registerTool(
    'jimo_delete_view',
    {
      description: 'Permanently delete a named view.',
      inputSchema: {
        baseId: z.string().min(1).describe('Base identifier'),
        tableId: z.string().min(1).describe('Table identifier'),
        viewId: z.string().min(1).describe('View identifier')
      }
    },
    async (args) => {
      const { baseId, tableId, viewId } = args as {
        baseId: string
        tableId: string
        viewId: string
      }
      return execute(async () => {
        await api.deleteView(baseId, tableId, viewId)
        return { ok: true }
      })
    }
  )

  registerTool(
    'jimo_save_attachment',
    {
      description: 'Persist a local attachment file and return its metadata.',
      inputSchema: {
        fileName: z.string().min(1),
        mimeType: z.string().min(1),
        bytesBase64: z.string()
      }
    },
    async (args) => {
      const input = args as { fileName: string; mimeType: string; bytesBase64: string }
      return execute(() => api.saveAttachment(input))
    }
  )

  registerTool(
    'jimo_read_attachment',
    {
      description: 'Read an attachment metadata and base64 bytes by attachment id.',
      inputSchema: { attachmentId: z.string().min(1) }
    },
    async (args) => {
      const { attachmentId } = args as { attachmentId: string }
      return execute(() => api.readAttachmentBytes(attachmentId))
    }
  )

  server.registerResource(
    'workspace-bases',
    'jimotable://workspace/bases',
    {
      title: 'JimoTable Workspace Bases',
      description: 'Read-only list of bases in the local JimoTable workspace.',
      mimeType: 'application/json'
    },
    async (uri) => {
      try {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify(await api.listBases(), null, 2)
            }
          ]
        }
      } catch (error) {
        return throwResourceError(error)
      }
    }
  )

  const baseSchemaTemplate = new ResourceTemplate('jimotable://bases/{baseId}/schema', {
    list: async () => {
      try {
        const bases = await api.listBases()
        return {
          resources: bases.map((base) => ({
            uri: `jimotable://bases/${encodeURIComponent(base.baseId)}/schema`,
            name: `${base.displayName} schema`,
            mimeType: 'application/json'
          }))
        }
      } catch (error) {
        return throwResourceError(error)
      }
    }
  })

  server.registerResource(
    'base-schema',
    baseSchemaTemplate,
    {
      title: 'JimoTable Base Schema',
      description: 'Read-only schema snapshot of one base.',
      mimeType: 'application/json'
    },
    async (uri, variables) => {
      try {
        const rawBaseId = variables.baseId
        if (typeof rawBaseId !== 'string' || rawBaseId.length === 0) {
          throw new JimoError('INVALID_PAYLOAD', 'baseId is required for a schema resource')
        }
        let baseId: string
        try {
          baseId = decodeURIComponent(rawBaseId)
        } catch {
          throw new JimoError('INVALID_PAYLOAD', 'baseId is not valid percent-encoding')
        }
        const schema = await api.getBaseSchema(baseId)
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify(schema, null, 2)
            }
          ]
        }
      } catch (error) {
        return throwResourceError(error)
      }
    }
  )

  return server
}
