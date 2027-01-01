import type {
  AttachmentItemMetadata,
  BaseRecordSearchOptions,
  BaseRecordSearchResponse,
  BaseSchemaSnapshot,
  CatalogBase,
  CatalogField,
  CatalogTable,
  FieldDefinition,
  FieldType,
  NamedView,
  NamedViewConfig,
  RecordBacklinkGroup,
  TabularFormat,
  TabularImportPreview,
  TabularImportRequest,
  TabularImportResult,
  TrashRecordItem,
  TrashTableItem
} from '../catalog/catalog-types'
import type {
  CommitChangeSetRequest,
  CommitChangeSetResponse,
  DataRecord,
  RecordQueryRequest,
  RecordQueryResponse
} from '../query-dsl/query-dsl-types'
import type { JimoErrorPayload } from '../errors/jimo-error'
import type {
  CleanupStorageInput,
  CleanupStorageResult,
  DetectedMcpClientStatus,
  McpClientAgentId,
  McpDiagnosticsReport,
  McpTransportMode,
  RuntimeStatusSnapshot,
  UpdateLocalAccessConfigInput,
  WorkspaceStorageStats
} from '../runtime-config/access-config-types'
import type {
  InstantiateStarterTemplateInput,
  InstantiateStarterTemplateResult,
  StarterTemplateSummary
} from '../templates/starter-template-types'

export interface CreateBaseInput {
  displayName: string
}

export interface UpdateBaseInput {
  baseId: string
  displayName: string
}

export interface CreateTableInput {
  baseId: string
  displayName: string
  initialFields?: CreateFieldInputWithoutTable[]
}

export interface CreateFieldInputWithoutTable {
  displayName: string
  fieldType: FieldType
  unique?: boolean
  definition?: FieldDefinition
}

export interface CreateFieldInput extends CreateFieldInputWithoutTable {
  baseId: string
  tableId: string
}

export interface UpdateFieldInput {
  baseId: string
  tableId: string
  fieldId: string
  displayName?: string
  ordinal?: number
  unique?: boolean
  definition?: FieldDefinition
}

export interface SaveViewInput {
  baseId: string
  tableId: string
  viewId?: string
  displayName: string
  isDefault?: boolean
  config: NamedViewConfig
}

export interface DuplicateTableInput {
  baseId: string
  sourceTableId: string
  displayName: string
  includeRecords?: boolean
}

export interface ListRecordBacklinksOptions {
  limitPerField?: number
}

export interface UploadAttachmentInput {
  fileName: string
  mimeType: string
  bytesBase64: string
}

export type TabularExportValueMode = 'raw' | 'display'

export interface ExportTabularInput {
  baseId: string
  tableId: string
  format: TabularFormat
  /**
   * Cell value mode: omitted/'raw' keeps stored values (API/MCP default, backward compatible);
   * 'display' exports human-readable labels for select, relation, attachment and boolean fields.
   */
  valueMode?: TabularExportValueMode
  query?: RecordQueryRequest
  /**
   * Requested export columns, in order. Omit entirely to export every table
   * field; an empty array is rejected (IMPORT_INVALID) and entries must be
   * unique, because an empty selection would produce a headerless file.
   */
  fieldIds?: string[]
  /**
   * Optional record-id filter: exports only these non-deleted records, non-empty, unique and
   * capped at `QUERY_DSL_LIMITS.maxChangeSetOps`. Combined with `query`, rows still follow the
   * query's filter/search/sort semantics (including `query.viewId`).
   */
  recordIds?: string[]
}

export interface ExportTabularOutput {
  fileName: string
  mimeType: string
  bytesBase64: string
  rowCount: number
}

export interface BackendIpcSuccessEnvelope {
  ok: true
  result: unknown
}

export interface BackendIpcFailureEnvelope {
  ok: false
  error: JimoErrorPayload
}

export type BackendIpcEnvelope = BackendIpcSuccessEnvelope | BackendIpcFailureEnvelope

/**
 * Unified backend contract shared across Electron IPC (`window.jimoDesktop`),
 * Fastify HTTP (`/api/v1/...`), and MCP Server tools (`jimo_*`).
 */
export interface JimoBackendApi {
  // Runtime & Access Control
  getRuntimeStatus(): Promise<RuntimeStatusSnapshot>
  updateAccessConfig(input: UpdateLocalAccessConfigInput): Promise<RuntimeStatusSnapshot>
  injectMcpClientConfig(
    agentId: McpClientAgentId,
    transport?: McpTransportMode
  ): Promise<DetectedMcpClientStatus>
  removeMcpClientConfig(agentId: McpClientAgentId): Promise<DetectedMcpClientStatus>
  diagnoseMcpSetup(): Promise<McpDiagnosticsReport>
  exportWorkspaceBackup(destinationFilePath: string): Promise<{ exportedPath: string }>
  importWorkspaceBackup(sourceFilePath: string): Promise<{ restoredBasesCount: number }>
  getStorageStats(): Promise<WorkspaceStorageStats>
  cleanupStorage(input: CleanupStorageInput): Promise<CleanupStorageResult>

  // Catalog & Schema (Synchronous SQLite DDL under the hood)
  listBases(): Promise<CatalogBase[]>
  createBase(input: CreateBaseInput): Promise<CatalogBase>
  updateBase(input: UpdateBaseInput): Promise<CatalogBase>
  deleteBase(baseId: string): Promise<void>
  getBaseSchema(baseId: string): Promise<BaseSchemaSnapshot>

  createTable(input: CreateTableInput): Promise<CatalogTable>
  renameTable(baseId: string, tableId: string, displayName: string): Promise<CatalogTable>
  reorderTable(baseId: string, tableId: string, targetOrder: number): Promise<CatalogTable[]>
  duplicateTable(input: DuplicateTableInput): Promise<CatalogTable>
  softDeleteTable(baseId: string, tableId: string): Promise<void>
  restoreTable(baseId: string, tableId: string): Promise<CatalogTable>
  purgeTable(baseId: string, tableId: string): Promise<void>

  createField(input: CreateFieldInput): Promise<CatalogField>
  updateField(input: UpdateFieldInput): Promise<CatalogField>
  deleteField(baseId: string, tableId: string, fieldId: string): Promise<void>

  // Starter Templates
  listStarterTemplates(): Promise<StarterTemplateSummary[]>
  instantiateStarterTemplate(
    input: InstantiateStarterTemplateInput
  ): Promise<InstantiateStarterTemplateResult>

  // Named Views
  listViews(baseId: string, tableId: string): Promise<NamedView[]>
  saveView(input: SaveViewInput): Promise<NamedView>
  deleteView(baseId: string, tableId: string, viewId: string): Promise<void>

  // Records & Query DSL
  queryRecords(
    baseId: string,
    tableId: string,
    query: RecordQueryRequest
  ): Promise<RecordQueryResponse>
  getRecord(baseId: string, tableId: string, recordId: string): Promise<DataRecord>
  listRecordBacklinks(
    baseId: string,
    tableId: string,
    recordId: string,
    options?: ListRecordBacklinksOptions
  ): Promise<RecordBacklinkGroup[]>
  searchBaseRecords(
    baseId: string,
    keyword: string,
    options?: BaseRecordSearchOptions
  ): Promise<BaseRecordSearchResponse>
  commitChangeSet(
    baseId: string,
    tableId: string,
    request: CommitChangeSetRequest
  ): Promise<CommitChangeSetResponse>

  // Trash & Purge
  listTrashTables(baseId: string): Promise<TrashTableItem[]>
  listTrashRecords(baseId: string, tableId?: string): Promise<TrashRecordItem[]>
  purgeRecord(baseId: string, tableId: string, recordId: string): Promise<void>
  emptyBaseTrash(baseId: string): Promise<{ purgedTables: number; purgedRecords: number }>

  // Import / Export & Local Attachments (Phase 4)
  previewTabularImport(format: TabularFormat, fileBytesBase64: string): Promise<TabularImportPreview>
  executeTabularImport(input: TabularImportRequest): Promise<TabularImportResult>
  exportTabular(input: ExportTabularInput): Promise<ExportTabularOutput>
  saveAttachment(input: UploadAttachmentInput): Promise<AttachmentItemMetadata>
  readAttachmentBytes(attachmentId: string): Promise<{
    metadata: AttachmentItemMetadata
    bytesBase64: string
  }>
}

/**
 * The renderer bridge names every method in the frozen backend contract. Keeping this
 * list explicit lets main register the same handlers before any window loads.
 */
export const JIMO_BACKEND_RPC_METHODS = [
  'getRuntimeStatus',
  'updateAccessConfig',
  'injectMcpClientConfig',
  'removeMcpClientConfig',
  'diagnoseMcpSetup',
  'exportWorkspaceBackup',
  'importWorkspaceBackup',
  'getStorageStats',
  'cleanupStorage',
  'listBases',
  'createBase',
  'updateBase',
  'deleteBase',
  'getBaseSchema',
  'createTable',
  'renameTable',
  'reorderTable',
  'duplicateTable',
  'softDeleteTable',
  'restoreTable',
  'purgeTable',
  'createField',
  'updateField',
  'deleteField',
  'listViews',
  'saveView',
  'deleteView',
  'queryRecords',
  'getRecord',
  'listRecordBacklinks',
  'searchBaseRecords',
  'commitChangeSet',
  'listTrashTables',
  'listTrashRecords',
  'purgeRecord',
  'emptyBaseTrash',
  'previewTabularImport',
  'executeTabularImport',
  'exportTabular',
  'saveAttachment',
  'readAttachmentBytes',
  'listStarterTemplates',
  'instantiateStarterTemplate'
] as const satisfies readonly (keyof JimoBackendApi)[]

type AssertNever<T extends never> = T
export type JimoBackendRpcMethod = (typeof JIMO_BACKEND_RPC_METHODS)[number]
export type AssertAllJimoBackendRpcMethodsRegistered = AssertNever<
  Exclude<keyof JimoBackendApi, JimoBackendRpcMethod>
>
