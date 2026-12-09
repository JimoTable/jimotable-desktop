import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import {
  FIELD_TYPES,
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
      description: 'Query records with the JimoTable Query DSL v1.',
      inputSchema: {
        baseId: z.string().min(1),
        tableId: z.string().min(1),
        query: recordQuerySchema.optional()
      }
    },
    async (args) => {
      const { baseId, tableId, query } = args as {
        baseId: string
        tableId: string
        query?: Record<string, unknown>
      }
      return execute(() =>
        api.queryRecords(baseId, tableId, (query ?? {}) as unknown as RecordQueryRequest)
      )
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
        overwrite: z.boolean().optional()
      }
    },
    async (args) => {
      const { baseId, tableId, outputPath, format, query, fieldIds, overwrite } = args as {
        baseId: string
        tableId: string
        outputPath: string
        format?: TabularFormat
        query?: RecordQueryRequest
        fieldIds?: string[]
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
          ...(fieldIds === undefined ? {} : { fieldIds })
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

  return server
}
