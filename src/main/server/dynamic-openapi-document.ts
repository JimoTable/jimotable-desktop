import {
  COLUMN_SUMMARY_OPS,
  MAX_NAMED_VIEW_FIELD_ORDER,
  type CatalogField
} from '@shared/catalog/catalog-types'
import { QUERY_DSL_LIMITS } from '@shared/query-dsl/query-dsl-types'
import type { JimoBackendApi } from '@shared/rpc/backend-rpc-contract'
import { MCP_CLIENT_AGENTS } from '@shared/runtime-config/access-config-types'

type JsonSchema = Record<string, unknown>

function jsonTypeForField(field: CatalogField): string {
  switch (field.fieldType) {
    case 'integer':
      return 'integer'
    case 'decimal':
      return 'number'
    case 'boolean':
      return 'boolean'
    case 'multi_select':
    case 'relation':
    case 'attachment':
      return 'array'
    case 'json':
      return 'object'
    default:
      return 'string'
  }
}

function fieldJsonSchema(field: CatalogField): JsonSchema {
  const schema: JsonSchema = {
    title: field.displayName,
    description: `${field.displayName} (${field.fieldType})`,
    type: jsonTypeForField(field),
    'x-jimo-field-id': field.fieldId,
    'x-jimo-field-type': field.fieldType,
    'x-jimo-unique': field.unique
  }
  if (field.fieldType === 'multi_select' || field.fieldType === 'relation' || field.fieldType === 'attachment') {
    schema.items = { type: 'string' }
  }
  if (field.fieldType === 'single_select' || field.fieldType === 'multi_select') {
    schema['x-jimo-definition'] = field.definition
  }
  return schema
}

function tableRecordSchema(fieldList: CatalogField[], tableTitle: string): JsonSchema {
  const properties: Record<string, JsonSchema> = {
    id: { type: 'string', description: 'Stable record identifier' },
    version: { type: 'integer', description: 'Optimistic concurrency version' },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
    deletedAt: { type: ['string', 'null'], format: 'date-time' },
    fields: {
      type: 'object',
      description: `Field values for ${tableTitle}`,
      properties: Object.fromEntries(fieldList.map((field) => [field.fieldId, fieldJsonSchema(field)])),
      required: fieldList.filter((field) => !field.definition.nullable).map((field) => field.fieldId)
    }
  }
  return {
    type: 'object',
    title: `${tableTitle} record`,
    description: `JimoTable record shape for ${tableTitle}`,
    properties,
    required: ['id', 'version', 'fields', 'createdAt', 'updatedAt']
  }
}

function jsonResponse(description: string, schemaRef: string): JsonSchema {
  return {
    description,
    content: { 'application/json': { schema: { $ref: schemaRef } } }
  }
}

/**
 * Generates the OpenAPI 3.1 document from the live catalog so newly created tables and fields
 * appear without a server restart.
 */
export async function buildDynamicOpenApiDocument(
  api: JimoBackendApi,
  version: string
): Promise<Record<string, unknown>> {
  const bases = await api.listBases()
  const paths: Record<string, unknown> = {
    '/api/v1/health': {
      get: {
        operationId: 'getHealth',
        summary: 'Daemon health',
        responses: { '200': jsonResponse('Health status', '#/components/schemas/HealthStatus') }
      }
    },
    '/api/v1/runtime/status': {
      get: {
        operationId: 'getRuntimeStatus',
        summary: 'Runtime status',
        responses: {
          '200': jsonResponse('Runtime status', '#/components/schemas/RuntimeStatus')
        }
      }
    },
    '/api/v1/events': {
      get: {
        operationId: 'subscribeWorkspaceEvents',
        summary: 'Stream workspace change events',
        description:
          'Server-Sent Events stream (`event: workspace-changed`). Loopback requests are unauthenticated; LAN requests require the same access-key header as every other /api/v1 route, and a query-string key is never accepted.',
        responses: {
          '200': {
            description: 'SSE stream of WorkspaceChangeEvent frames',
            content: {
              'text/event-stream': {
                schema: { type: 'string', description: 'UTF-8 SSE frames' }
              }
            }
          },
          '401': { description: 'LAN access key missing or invalid' },
          '403': { description: 'Untrusted browser Origin' }
        }
      }
    },
    '/api/v1/runtime/mcp-clients/{agentId}/inject': {
      post: {
        operationId: 'injectMcpClientConfig',
        summary: 'Inject JimoTable into a local MCP client configuration',
        parameters: [
          {
            name: 'agentId',
            in: 'path',
            required: true,
            schema: { type: 'string', enum: [...MCP_CLIENT_AGENTS] }
          }
        ],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  transport: {
                    type: 'string',
                    enum: ['http', 'stdio'],
                    description:
                      'Transport to write into the client config; omitted keeps stdio backward compatibility.'
                  }
                }
              }
            }
          }
        },
        responses: {
          '200': jsonResponse(
            'Updated MCP client status',
            '#/components/schemas/DetectedMcpClientStatus'
          )
        }
      }
    },
    '/api/v1/runtime/mcp-diagnostics': {
      post: {
        operationId: 'diagnoseMcpSetup',
        summary: 'Run the loopback-only MCP connection self-check',
        description:
          'Probes the live /mcp endpoint, verifies stdio paths and reports installed MCP client drift. Only loopback callers are allowed; LAN callers receive 403.',
        responses: {
          '200': jsonResponse(
            'MCP diagnostics report',
            '#/components/schemas/McpDiagnosticsReport'
          ),
          '403': { description: 'Loopback-only: LAN callers are rejected' }
        }
      }
    },
    '/api/v1/tabular/preview': {
      post: {
        operationId: 'previewTabularImport',
        summary: 'Preview a CSV or XLSX import',
        responses: { '200': { description: 'Tabular preview' } }
      }
    },
    '/api/v1/attachments': {
      post: {
        operationId: 'saveAttachment',
        summary: 'Store a local attachment',
        responses: { '200': { description: 'Attachment metadata' } }
      }
    },
    '/api/v1/templates': {
      get: {
        operationId: 'listStarterTemplates',
        summary: 'List built-in starter templates',
        description:
          'Returns declarative Base template summaries (tables, fields, views and relation chain) that can be instantiated with a custom Base name.',
        responses: {
          '200': {
            description: 'Starter template summaries',
            content: {
              'application/json': {
                schema: {
                  type: 'array',
                  items: { $ref: '#/components/schemas/StarterTemplateSummary' }
                }
              }
            }
          },
          '401': { description: 'LAN access key missing or invalid' }
        }
      }
    },
    '/api/v1/templates/instantiate': {
      post: {
        operationId: 'instantiateStarterTemplate',
        summary: 'Atomically create a Base from a starter template',
        description:
          'Creates a new Base, all template tables, fields, cross-table relations, named views and optional connected sample records inside one SQLite transaction. The request body is strict: unknown keys, wrapped payloads and non-boolean includeSampleRecords values are rejected with 400.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['templateId', 'displayName'],
                properties: {
                  templateId: { type: 'string', minLength: 1, description: 'Starter template id' },
                  displayName: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 120,
                    description: 'New Base display name'
                  },
                  includeSampleRecords: {
                    type: 'boolean',
                    description: 'Include connected sample records (default true)'
                  }
                }
              }
            }
          }
        },
        responses: {
          '200': jsonResponse(
            'Created Base with tables and primary table id',
            '#/components/schemas/InstantiateStarterTemplateResult'
          ),
          '400': { description: 'Invalid template input' },
          '401': { description: 'LAN access key missing or invalid' },
          '404': { description: 'Starter template not found' },
          '409': { description: 'Unique constraint conflict while creating sample records' }
        }
      }
    },
    '/api/v1/attachments/{attachmentId}': {
      get: {
        operationId: 'readAttachment',
        summary: 'Download an attachment',
        parameters: [
          { name: 'attachmentId', in: 'path', required: true, schema: { type: 'string' } }
        ],
        responses: { '200': { description: 'Attachment bytes' } }
      }
    },
    '/api/v1/bases': {
      get: {
        operationId: 'listBases',
        summary: 'List bases',
        responses: { '200': { description: 'Bases', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/CatalogBase' } } } } } }
      },
      post: {
        operationId: 'createBase',
        summary: 'Create a base',
        responses: { '200': jsonResponse('Created base', '#/components/schemas/CatalogBase') }
      }
    },
    '/api/v1/bases/{baseId}/schema': {
      get: {
        operationId: 'getBaseSchema',
        summary: 'Get a base schema snapshot',
        parameters: [{ name: 'baseId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': jsonResponse('Base schema', '#/components/schemas/BaseSchemaSnapshot')
        }
      }
    },
    '/api/v1/bases/{baseId}/records/search': {
      post: {
        operationId: 'searchBaseRecords',
        summary: 'Search records across active tables in a base',
        parameters: [{ name: 'baseId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/BaseRecordSearchRequest' }
            }
          }
        },
        responses: {
          '200': jsonResponse(
            'Cross-table record search results',
            '#/components/schemas/BaseRecordSearchResponse'
          ),
          '400': { description: 'Invalid keyword or search options' },
          '401': { description: 'LAN access key missing or invalid' },
          '404': { description: 'Base or table not found' }
        }
      }
    }
  }

  const tableSchemas: Record<string, JsonSchema> = {}
  const workspaceBases: Array<Record<string, unknown>> = []
  for (const base of bases) {
    const snapshot = await api.getBaseSchema(base.baseId)
    workspaceBases.push({
      baseId: base.baseId,
      displayName: base.displayName,
      schemaVersion: base.schemaVersion,
      tables: snapshot.tables.map((table) => ({
        tableId: table.tableId,
        displayName: table.displayName,
        fields: (snapshot.fieldsByTableId[table.tableId] ?? []).map((field) => ({
          fieldId: field.fieldId,
          displayName: field.displayName,
          fieldType: field.fieldType,
          unique: field.unique,
          definition: field.definition
        }))
      }))
    })
    paths[`/api/v1/bases/${base.baseId}`] = {
      patch: {
        operationId: `updateBase_${base.baseId}`,
        summary: `Rename base ${base.displayName}`,
        parameters: [{ name: 'baseId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': jsonResponse('Updated base', '#/components/schemas/CatalogBase') }
      },
      delete: {
        operationId: `deleteBase_${base.baseId}`,
        summary: `Delete base ${base.displayName}`,
        responses: { '200': { description: 'Deleted' } }
      }
    }
    for (const table of snapshot.tables) {
      const fieldList = snapshot.fieldsByTableId[table.tableId] ?? []
      tableSchemas[table.tableId] = tableRecordSchema(fieldList, table.displayName)
      const tableBasePath = `/api/v1/bases/${base.baseId}/tables/${table.tableId}`
      paths[`${tableBasePath}/order`] = {
        patch: {
          operationId: `reorderTable_${table.tableId}`,
          summary: `Move ${table.displayName} to a new table position`,
          parameters: [{ name: 'targetOrder', in: 'query', required: false, schema: { type: 'integer', minimum: 0 } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['targetOrder'],
                  properties: { targetOrder: { type: 'integer', minimum: 0 } }
                }
              }
            }
          },
          responses: {
            '200': {
              description: 'Reordered tables',
              content: {
                'application/json': {
                  schema: { type: 'array', items: { $ref: '#/components/schemas/CatalogTable' } }
                }
              }
            }
          }
        }
      }
      paths[`${tableBasePath}/duplicate`] = {
        post: {
          operationId: `duplicateTable_${table.tableId}`,
          summary: `Duplicate ${table.displayName}`,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['displayName'],
                  properties: {
                    displayName: { type: 'string', minLength: 1, maxLength: 120 },
                    includeRecords: { type: 'boolean' }
                  }
                }
              }
            }
          },
          responses: {
            '200': jsonResponse('Created table', '#/components/schemas/CatalogTable')
          }
        }
      }
      paths[`${tableBasePath}/tabular/import`] = {
        post: {
          operationId: `importTabular_${table.tableId}`,
          summary: `Import CSV/XLSX into ${table.displayName}`,
          'x-jimo-base-id': base.baseId,
          'x-jimo-table-id': table.tableId,
          responses: { '200': { description: 'Import result' } }
        }
      }
      paths[`${tableBasePath}/tabular/export`] = {
        post: {
          operationId: `exportTabular_${table.tableId}`,
          summary: `Export ${table.displayName} as CSV/XLSX`,
          'x-jimo-base-id': base.baseId,
          'x-jimo-table-id': table.tableId,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['format'],
                  properties: {
                    format: { type: 'string', enum: ['csv', 'xlsx'] },
                    valueMode: {
                      type: 'string',
                      enum: ['raw', 'display'],
                      description:
                        "Cell value mode: 'raw' (default) exports stored values; 'display' exports human-readable labels for select, relation, attachment and boolean fields."
                    },
                    query: {
                      type: 'object',
                      description:
                        'Optional Query DSL filter/sorts/searchKeyword, or a named view via query.viewId. Pagination: when query.limit is omitted every matching row from query.offset onward is exported; when query.limit is provided at most query.limit rows starting at query.offset are exported.',
                      properties: {
                        viewId: {
                          type: 'string',
                          minLength: 1,
                          description:
                            'Named view whose saved filter, sorts, groups and summaries seed the export query; explicit query fields override it.'
                        },
                        filter: { type: 'object', description: 'Query DSL filter tree' },
                        searchKeyword: { type: 'string', description: 'Keyword search' },
                        sorts: {
                          type: 'array',
                          items: { type: 'object' },
                          description: 'Sort specifications'
                        },
                        groups: {
                          type: 'array',
                          items: { type: 'object' },
                          maxItems: QUERY_DSL_LIMITS.maxGroups,
                          description: 'Group specifications'
                        },
                        limit: {
                          type: 'integer',
                          minimum: 1,
                          maximum: 500,
                          description:
                            'Caps the exported row count; omitted means export every matching row.'
                        },
                        offset: {
                          type: 'integer',
                          minimum: 0,
                          description: 'First matching row to export.'
                        }
                      }
                    },
                    fieldIds: {
                      type: 'array',
                      items: { type: 'string' },
                      minItems: 1,
                      uniqueItems: true,
                      description:
                        'Unique field ids to export, in the requested order. Omit to export every table field; an empty selection is rejected.'
                    },
                    recordIds: {
                      type: 'array',
                      items: { type: 'string', minLength: 1 },
                      minItems: 1,
                      maxItems: QUERY_DSL_LIMITS.maxChangeSetOps,
                      uniqueItems: true,
                      description:
                        'Optional unique logical record ids to export; only non-deleted records in this list are exported and rows keep query ordering.'
                    }
                  }
                }
              }
            }
          },
          responses: {
            '200': {
              description: 'Base64 file output with exported row count',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      fileName: { type: 'string' },
                      mimeType: { type: 'string' },
                      bytesBase64: { type: 'string' },
                      rowCount: { type: 'integer' }
                    },
                    required: ['fileName', 'mimeType', 'bytesBase64', 'rowCount']
                  }
                }
              }
            }
          }
        }
      }
      paths[`${tableBasePath}/records/query`] = {
        post: {
          operationId: `queryRecords_${table.tableId}`,
          summary: `Query ${base.displayName} / ${table.displayName}`,
          description: `Query records of table "${table.displayName}" (${table.tableId}).`,
          'x-jimo-base-id': base.baseId,
          'x-jimo-table-id': table.tableId,
          'x-jimo-table-name': table.displayName,
          'x-jimo-fields': fieldList.map((field) => ({
            fieldId: field.fieldId,
            displayName: field.displayName,
            fieldType: field.fieldType,
            unique: field.unique
          })),
          requestBody: {
            required: false,
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/RecordQueryRequest' } }
            }
          },
          responses: {
            '200': jsonResponse(
              `${table.displayName} records`,
              `#/components/schemas/${table.tableId}`
            )
          }
        }
      }
      paths[`${tableBasePath}/records/{recordId}`] = {
        get: {
          operationId: `getRecord_${table.tableId}`,
          summary: `Read one record from ${table.displayName}`,
          parameters: [
            { name: 'recordId', in: 'path', required: true, schema: { type: 'string' } }
          ],
          responses: {
            '200': jsonResponse(
              `${table.displayName} record`,
              `#/components/schemas/${table.tableId}`
            )
          }
        }
      }
      paths[`${tableBasePath}/records/{recordId}/backlinks`] = {
        get: {
          operationId: `listRecordBacklinks_${table.tableId}`,
          summary: `List records referencing a ${table.displayName} record`,
          parameters: [
            { name: 'recordId', in: 'path', required: true, schema: { type: 'string' } },
            {
              name: 'limitPerField',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 100 }
            }
          ],
          responses: {
            '200': {
              description: 'Backlink groups',
              content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } }
            }
          }
        }
      }
      paths[`${tableBasePath}/records/change-sets:commit`] = {
        post: {
          operationId: `commitChanges_${table.tableId}`,
          summary: `Commit changes to ${table.displayName}`,
          description: `Atomic create/update/delete/restore batch for "${table.displayName}".`,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CommitChangeSetRequest' }
              }
            }
          },
          responses: {
            '200': jsonResponse(
              'Committed records',
              '#/components/schemas/CommitChangeSetResponse'
            )
          }
        }
      }
      paths[`${tableBasePath}/fields`] = {
        post: {
          operationId: `createField_${table.tableId}`,
          summary: `Create a field on ${table.displayName}`,
          description: `Field definitions for table "${table.displayName}".`,
          requestBody: {
            required: true,
            content: {
              'application/json': { schema: { type: 'object', additionalProperties: true } }
            }
          },
          responses: { '200': jsonResponse('Created field', '#/components/schemas/CatalogField') }
        }
      }
      paths[`${tableBasePath}/views`] = {
        get: {
          operationId: `listViews_${table.tableId}`,
          summary: `List named views for ${table.displayName}`,
          responses: {
            '200': { description: 'Views', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/NamedView' } } } } }
          }
        }
      }
      paths[`${tableBasePath}/trash`] = {
        delete: {
          operationId: `purgeTable_${table.tableId}`,
          summary: `Permanently purge ${table.displayName}`,
          responses: { '200': { description: 'Purged' } }
        }
      }
    }
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'JimoTable Local Workspace API',
      version,
      description:
        'Generated from the live JimoTable catalog. Loopback requests are unauthenticated; LAN requests require the configured access key.'
    },
    servers: [{ url: '/', description: 'Local JimoTable daemon' }],
    paths,
    components: {
      schemas: {
        HealthStatus: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            lanProtected: { type: 'boolean' }
          },
          required: ['ok', 'lanProtected']
        },
        RuntimeStatus: {
          type: 'object',
          additionalProperties: true,
          properties: {
            mcpEnvironment: {
              type: 'object',
              properties: {
                ephemeralStdioPath: { type: 'boolean' },
                recommendedTransport: { type: 'string', enum: ['http', 'stdio'] }
              },
              required: ['ephemeralStdioPath', 'recommendedTransport']
            }
          }
        },
        DetectedMcpClientStatus: {
          type: 'object',
          additionalProperties: true,
          properties: {
            agentId: { type: 'string', enum: [...MCP_CLIENT_AGENTS] },
            installed: { type: 'boolean' },
            installedTransport: { type: 'string', enum: ['http', 'stdio'] }
          }
        },
        McpDiagnosticsReport: {
          type: 'object',
          additionalProperties: true,
          properties: {
            generatedAt: { type: 'string', format: 'date-time' },
            overall: { type: 'string', enum: ['ok', 'warning', 'error'] },
            httpProbe: {
              type: 'object',
              additionalProperties: true,
              properties: {
                attempted: { type: 'boolean' },
                ok: { type: 'boolean' },
                url: { type: 'string' },
                latencyMs: { type: 'number' }
              }
            },
            stdioProbe: { type: 'object', additionalProperties: true },
            clients: { type: 'array', items: { type: 'object', additionalProperties: true } },
            items: { type: 'array', items: { type: 'object', additionalProperties: true } }
          }
        },
        CatalogBase: {
          type: 'object',
          properties: {
            baseId: { type: 'string' },
            displayName: { type: 'string' },
            schemaVersion: { type: 'integer' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' }
          }
        },
        CatalogTable: {
          type: 'object',
          properties: {
            tableId: { type: 'string' },
            baseId: { type: 'string' },
            displayName: { type: 'string' },
            displayOrder: { type: 'integer' },
            schemaVersion: { type: 'integer' },
            deletedAt: { type: ['string', 'null'] }
          }
        },
        CatalogField: {
          type: 'object',
          properties: {
            fieldId: { type: 'string' },
            tableId: { type: 'string' },
            baseId: { type: 'string' },
            displayName: { type: 'string' },
            fieldType: { type: 'string' },
            ordinal: { type: 'integer' },
            unique: { type: 'boolean' },
            definition: { type: 'object', additionalProperties: true }
          }
        },
        BaseSchemaSnapshot: { type: 'object', additionalProperties: true },
        StarterTemplateSummary: {
          type: 'object',
          additionalProperties: true,
          required: [
            'id',
            'name',
            'category',
            'version',
            'description',
            'relationChain',
            'tableCount',
            'totalFieldCount',
            'totalSampleRecordCount',
            'viewTypes',
            'tables'
          ],
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            category: { type: 'string', enum: ['crm', 'productivity', 'content', 'personal'] },
            version: { type: 'string' },
            description: { type: 'string' },
            relationChain: { type: 'array', items: { type: 'string' } },
            tableCount: { type: 'integer' },
            totalFieldCount: { type: 'integer' },
            totalSampleRecordCount: { type: 'integer' },
            viewTypes: {
              type: 'array',
              items: { type: 'string', enum: ['grid', 'kanban', 'calendar', 'gallery'] }
            },
            tables: { type: 'array', items: { type: 'object', additionalProperties: true } }
          }
        },
        InstantiateStarterTemplateResult: {
          type: 'object',
          required: ['base', 'tables', 'primaryTableId', 'createdRecordCount'],
          properties: {
            base: { $ref: '#/components/schemas/CatalogBase' },
            tables: {
              type: 'array',
              items: { $ref: '#/components/schemas/CatalogTable' }
            },
            primaryTableId: { type: 'string' },
            createdRecordCount: { type: 'integer' }
          }
        },
        BaseRecordSearchRequest: {
          type: 'object',
          required: ['keyword'],
          properties: {
            keyword: { type: 'string', minLength: 1, maxLength: 200 },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
            limitPerTable: { type: 'integer', minimum: 1, maximum: 50 },
            tableIds: {
              type: 'array',
              minItems: 1,
              maxItems: 50,
              items: { type: 'string' },
              description: 'Restrict the search to these active table ids'
            },
            preferredTableId: {
              type: 'string',
              description: 'Active table id scanned first and used as a ranking tie-breaker'
            }
          }
        },
        BaseRecordSearchResponse: {
          type: 'object',
          required: ['keyword', 'items', 'truncated', 'searchedTableCount', 'totalTableCount'],
          properties: {
            keyword: { type: 'string' },
            items: {
              type: 'array',
              items: { $ref: '#/components/schemas/BaseRecordSearchMatch' }
            },
            truncated: { type: 'boolean' },
            truncatedReason: {
              type: 'string',
              enum: ['limit', 'per_table_limit', 'time_budget']
            },
            searchedTableCount: { type: 'integer' },
            totalTableCount: { type: 'integer' }
          }
        },
        BaseRecordSearchMatch: {
          type: 'object',
          required: [
            'baseId',
            'tableId',
            'tableName',
            'recordId',
            'recordLabel',
            'matchedFieldId',
            'matchedFieldName',
            'matchedFieldType',
            'snippet',
            'matchCount',
            'updatedAt'
          ],
          properties: {
            baseId: { type: 'string' },
            tableId: { type: 'string' },
            tableName: { type: 'string' },
            recordId: { type: 'string' },
            recordLabel: { type: 'string' },
            matchedFieldId: { type: 'string' },
            matchedFieldName: { type: 'string' },
            matchedFieldType: { type: 'string' },
            snippet: { type: 'string' },
            matchCount: { type: 'integer' },
            updatedAt: { type: 'string' }
          }
        },
        WorkspaceChangeEvent: {
          type: 'object',
          properties: {
            seq: { type: 'integer', minimum: 1 },
            timestamp: { type: 'string', format: 'date-time' },
            scope: {
              type: 'string',
              enum: ['catalog', 'records', 'views', 'trash', 'backup', 'external']
            },
            origin: {
              type: 'string',
              enum: ['ui', 'mcp', 'lan_api', 'import', 'external_sqlite']
            },
            baseId: { type: 'string' },
            tableId: { type: 'string' }
          },
          required: ['seq', 'timestamp', 'scope', 'origin']
        },
        NamedViewConfig: {
          type: 'object',
          additionalProperties: true,
          properties: {
            filter: { type: 'object', description: 'Saved Query DSL filter tree' },
            sorts: {
              type: 'array',
              items: { type: 'object' },
              maxItems: QUERY_DSL_LIMITS.maxSorts,
              description: 'Saved sort specifications'
            },
            groups: {
              type: 'array',
              items: { type: 'object' },
              maxItems: QUERY_DSL_LIMITS.maxGroups,
              description: 'Saved group specifications'
            },
            hiddenFieldIds: {
              type: 'array',
              items: { type: 'string' },
              description: 'Hidden field identifiers'
            },
            columnWidths: {
              type: 'object',
              additionalProperties: { type: 'number' },
              description: 'Field id to column width in pixels'
            },
            fieldOrder: {
              type: 'array',
              items: { type: 'string' },
              maxItems: MAX_NAMED_VIEW_FIELD_ORDER,
              description: 'View-owned column order; absent means table ordinal order'
            },
            density: {
              type: 'string',
              enum: ['compact', 'standard', 'comfortable'],
              description: 'Legacy compatibility field'
            },
            columnSummaries: {
              type: 'object',
              additionalProperties: { type: 'string', enum: [...COLUMN_SUMMARY_OPS] },
              description: 'Field id to persisted summary operator'
            },
            frozenColumns: {
              type: 'integer',
              enum: [0, 1],
              description: 'Number of leading columns pinned in this view; omitted or 0 means none'
            }
          }
        },
        NamedView: {
          type: 'object',
          additionalProperties: true,
          properties: {
            viewId: { type: 'string' },
            baseId: { type: 'string' },
            tableId: { type: 'string' },
            displayName: { type: 'string' },
            displayOrder: { type: 'integer' },
            isDefault: { type: 'boolean' },
            config: { $ref: '#/components/schemas/NamedViewConfig' }
          }
        },
        RecordQueryRequest: {
          type: 'object',
          additionalProperties: true,
          properties: {
            viewId: {
              type: 'string',
              minLength: 1,
              description:
                'Named view whose saved filter, sorts, groups and column summaries seed this query; explicit query fields override it.'
            },
            filter: { type: 'object', description: 'Query DSL filter tree' },
            searchKeyword: { type: 'string', description: 'Full-text keyword search' },
            sorts: {
              type: 'array',
              items: { type: 'object' },
              maxItems: QUERY_DSL_LIMITS.maxSorts,
              description: 'Sort specifications'
            },
            groups: {
              type: 'array',
              items: { type: 'object' },
              maxItems: QUERY_DSL_LIMITS.maxGroups,
              description: 'Group specifications'
            },
            expands: {
              type: 'array',
              items: { type: 'object' },
              description: 'Relation expansions'
            },
            summaries: {
              type: 'array',
              items: { type: 'object' },
              maxItems: QUERY_DSL_LIMITS.maxSummaries,
              description: 'Column summaries computed over the filtered set'
            },
            limit: {
              type: 'integer',
              minimum: QUERY_DSL_LIMITS.minPageSize,
              maximum: QUERY_DSL_LIMITS.maxPageSize
            },
            offset: { type: 'integer', minimum: 0 }
          }
        },
        CommitChangeSetRequest: { type: 'object', additionalProperties: true },
        CommitChangeSetResponse: { type: 'object', additionalProperties: true },
        ...tableSchemas
      }
    },
    'x-jimo-workspace': {
      generatedAt: new Date().toISOString(),
      bases: workspaceBases
    }
  }
}
