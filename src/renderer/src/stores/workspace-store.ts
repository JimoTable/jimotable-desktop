import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type {
  BaseSchemaSnapshot,
  CatalogBase,
  CatalogField,
  CatalogTable,
  FieldType
} from '@shared/catalog/catalog-types'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import type {
  CreateFieldInputWithoutTable,
  CreateTableInput,
  UpdateFieldInput
} from '@shared/rpc/backend-rpc-contract'
import type {
  InstantiateStarterTemplateInput,
  InstantiateStarterTemplateResult
} from '@shared/templates/starter-template-types'
import { readableJimoErrorMessage } from '../api/jimo-error-message'
import { runtimeApi } from '../api/runtime-transport'

const SIDEBAR_STORAGE_KEY = 'jimo.workspace.sidebarCollapsed'

export type WorkspaceModule = 'records' | 'trash' | 'templates'
export type SettingsSectionId = 'appearance' | 'general' | 'mcp' | 'network' | 'storage'

// The 52px rail toggle was retired when AppTitlebar took over the titlebar
// hide/show; clearing the old key keeps upgraded users from booting collapsed.
function clearLegacySidebarCollapsedPreference(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(SIDEBAR_STORAGE_KEY)
    }
  } catch {
    // Restricted storage (private mode, denied quota) must not block startup.
  }
}

function sampleFields(): CreateFieldInputWithoutTable[] {
  return [
    {
      displayName: '标题',
      fieldType: 'short_text',
      definition: { type: 'short_text', config: {}, nullable: false, defaultValue: null }
    },
    {
      displayName: '状态',
      fieldType: 'single_select',
      definition: {
        type: 'single_select',
        config: {
          options: [
            { key: 'todo', label: '待处理', color: 'blue' },
            { key: 'doing', label: '进行中', color: 'amber' },
            { key: 'done', label: '已完成', color: 'green' }
          ]
        },
        nullable: false,
        defaultValue: 'todo'
      }
    },
    {
      displayName: '截止日期',
      fieldType: 'date',
      definition: { type: 'date', config: {}, nullable: true, defaultValue: null }
    },
    {
      displayName: '已完成',
      fieldType: 'boolean',
      definition: { type: 'boolean', config: {}, nullable: true, defaultValue: false }
    },
    {
      displayName: '备注',
      fieldType: 'long_text',
      definition: { type: 'long_text', config: {}, nullable: true, defaultValue: null }
    }
  ]
}

export const useWorkspaceStore = defineStore('workspace', () => {
  clearLegacySidebarCollapsedPreference()
  const bases = ref<CatalogBase[]>([])
  const activeBaseId = ref<string | null>(null)
  const schema = ref<BaseSchemaSnapshot | null>(null)
  const activeTableId = ref<string | null>(null)
  const activeModule = ref<WorkspaceModule>('records')
  const settingsOpen = ref(false)
  const activeSettingsSection = ref<SettingsSectionId>('appearance')
  const runtimeStatus = ref<RuntimeStatusSnapshot | null>(null)
  const loading = ref(false)
  const schemaLoading = ref(false)
  const error = ref<string | null>(null)
  let baseRequestSeq = 0
  // Monotonic counter: a schema refresh that resolves after a user table switch must not undo it.
  let tableSelectionSeq = 0
  // Every schema replacement/mutation bumps this; stale rollbacks must never clobber a newer one.
  let schemaGeneration = 0
  let tableReorderInFlight = false

  const activeBase = computed(
    () => bases.value.find((base) => base.baseId === activeBaseId.value) ?? null
  )
  const tables = computed(() => schema.value?.tables ?? [])
  const activeTable = computed(
    () => tables.value.find((table) => table.tableId === activeTableId.value) ?? null
  )
  const fields = computed<CatalogField[]>(() =>
    activeTableId.value ? (schema.value?.fieldsByTableId[activeTableId.value] ?? []) : []
  )
  const fieldsByTableId = computed<Record<string, CatalogField[]>>(
    () => schema.value?.fieldsByTableId ?? {}
  )

  function clearSchema(): void {
    schema.value = null
    activeTableId.value = null
  }

  async function refreshRuntimeStatus(): Promise<void> {
    try {
      runtimeStatus.value = await runtimeApi.getRuntimeStatus()
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
    }
  }

  async function loadBases(options: { silent?: boolean } = {}): Promise<void> {
    const silent = options.silent === true
    if (!silent) {
      loading.value = true
      error.value = null
    }
    try {
      bases.value = await runtimeApi.listBases()
      if (bases.value.length === 0) {
        baseRequestSeq += 1
        activeBaseId.value = null
        clearSchema()
        schemaLoading.value = false
        return
      }
      const stillExists = bases.value.some((base) => base.baseId === activeBaseId.value)
      if (!stillExists) {
        // A silent reload still adopts the first Base, but never flashes the schema skeleton.
        await selectBase(bases.value[0]?.baseId ?? null, { silent })
      }
    } catch (cause) {
      if (!silent) {
        error.value = readableJimoErrorMessage(cause)
      }
    } finally {
      if (!silent) {
        loading.value = false
      }
    }
  }

  async function initialize(): Promise<void> {
    await refreshRuntimeStatus()
    await loadBases()
  }

  async function selectBase(
    baseId: string | null,
    options: {
      preserveActiveTable?: boolean
      silent?: boolean
      preferredTableId?: string
    } = {}
  ): Promise<void> {
    const requestId = (baseRequestSeq += 1)
    const silent = options.silent === true
    const selectionSeqAtRequest = tableSelectionSeq
    activeBaseId.value = baseId
    if (!silent) {
      // Silent refreshes keep the current snapshot mounted until the new one arrives.
      schema.value = null
    }
    if (!baseId) {
      activeTableId.value = null
      schemaLoading.value = false
      return
    }
    if (!options.preserveActiveTable) {
      activeTableId.value = null
    }
    if (!silent) {
      schemaLoading.value = true
      error.value = null
    }
    try {
      const snapshot = await runtimeApi.getBaseSchema(baseId)
      if (requestId !== baseRequestSeq || activeBaseId.value !== baseId) {
        return
      }
      schema.value = snapshot
      schemaGeneration += 1
      // Resolve the table to keep from the selection at response time. A user switch that lands
      // while the refresh is in flight therefore wins over the stale pre-await choice.
      const currentTableId = activeTableId.value
      const currentTableStillExists =
        currentTableId !== null &&
        snapshot.tables.some((table) => table.tableId === currentTableId)
      const userSwitchedTable = tableSelectionSeq !== selectionSeqAtRequest
      const preserveCurrent =
        currentTableStillExists &&
        (options.preserveActiveTable === true || userSwitchedTable)
      const preferredTableId = options.preferredTableId
      if (preferredTableId !== undefined) {
        activeTableId.value = snapshot.tables.some(
          (table) => table.tableId === preferredTableId
        )
          ? preferredTableId
          : (snapshot.tables[0]?.tableId ?? null)
      } else {
        activeTableId.value = preserveCurrent
          ? currentTableId
          : (snapshot.tables[0]?.tableId ?? null)
      }
    } catch (cause) {
      if (requestId !== baseRequestSeq || activeBaseId.value !== baseId) {
        return
      }
      if (!silent) {
        error.value = readableJimoErrorMessage(cause)
      }
    } finally {
      if (requestId === baseRequestSeq && activeBaseId.value === baseId) {
        schemaLoading.value = false
      }
    }
  }

  function selectTable(tableId: string | null): void {
    tableSelectionSeq += 1
    activeTableId.value = tableId
    if (tableId) {
      activeModule.value = 'records'
    }
  }

  function setModule(module: WorkspaceModule): void {
    activeModule.value = module
  }

  function openSettings(section?: SettingsSectionId): void {
    if (section) {
      activeSettingsSection.value = section
    }
    settingsOpen.value = true
  }

  function closeSettings(): void {
    settingsOpen.value = false
  }

  function rememberCommittedBase(base: CatalogBase): void {
    if (!bases.value.some((candidate) => candidate.baseId === base.baseId)) {
      bases.value = [...bases.value, base]
    }
  }

  async function createBase(displayName: string): Promise<CatalogBase | null> {
    loading.value = true
    error.value = null
    try {
      const base = await runtimeApi.createBase({ displayName })
      rememberCommittedBase(base)
      try {
        await selectBase(base.baseId)
      } catch (cause) {
        error.value = readableJimoErrorMessage(cause)
      }
      return base
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return null
    } finally {
      loading.value = false
    }
  }

  async function renameBase(baseId: string, displayName: string): Promise<void> {
    try {
      const updated = await runtimeApi.updateBase({ baseId, displayName })
      bases.value = bases.value.map((base) => (base.baseId === baseId ? updated : base))
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
    }
  }

  async function deleteBase(baseId: string): Promise<void> {
    // A deletion invalidates any in-flight schema load for the removed Base.
    const invalidationId = (baseRequestSeq += 1)
    try {
      await runtimeApi.deleteBase(baseId)
      bases.value = bases.value.filter((base) => base.baseId !== baseId)
      if (activeBaseId.value === baseId) {
        await selectBase(bases.value[0]?.baseId ?? null)
      } else if (invalidationId === baseRequestSeq) {
        schemaLoading.value = false
      }
    } catch (cause) {
      if (activeBaseId.value === baseId) {
        error.value = readableJimoErrorMessage(cause)
      }
      if (invalidationId === baseRequestSeq) {
        schemaLoading.value = false
      }
    }
  }

  async function reloadSchema(): Promise<void> {
    if (activeBaseId.value) {
      await selectBase(activeBaseId.value, { preserveActiveTable: true })
    }
  }

  /** Background sync entry point: re-reads the active schema without a loading skeleton. */
  async function refreshActiveSchema(options: { silent?: boolean } = {}): Promise<void> {
    if (activeBaseId.value) {
      await selectBase(activeBaseId.value, {
        preserveActiveTable: true,
        silent: options.silent === true
      })
    }
  }

  async function createTable(
    input: Omit<CreateTableInput, 'baseId'>
  ): Promise<CatalogTable | null> {
    if (!activeBaseId.value) {
      return null
    }
    try {
      const table = await runtimeApi.createTable({
        ...input,
        baseId: activeBaseId.value
      })
      await selectBase(activeBaseId.value)
      activeTableId.value = table.tableId
      activeModule.value = 'records'
      return table
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return null
    }
  }

  async function reorderTable(tableId: string, targetOrder: number): Promise<boolean> {
    const baseId = activeBaseId.value
    const currentSchema = schema.value
    if (!baseId || !currentSchema || tableReorderInFlight) {
      return false
    }
    if (
      typeof targetOrder !== 'number' ||
      !Number.isInteger(targetOrder) ||
      targetOrder < 0
    ) {
      error.value = '数据表排序位置无效'
      return false
    }
    const currentTables = currentSchema.tables
    const fromIndex = currentTables.findIndex((table) => table.tableId === tableId)
    if (fromIndex < 0) {
      return false
    }
    const clamped = Math.min(targetOrder, currentTables.length - 1)
    if (clamped === fromIndex) {
      return true
    }
    const previousTables = currentTables
    const reordered = currentTables.map((table) => ({ ...table }))
    const [moving] = reordered.splice(fromIndex, 1)
    if (!moving) {
      return false
    }
    reordered.splice(clamped, 0, moving)
    const mutationGeneration = (schemaGeneration += 1)
    schema.value = {
      ...currentSchema,
      tables: reordered.map((table, index) => ({ ...table, displayOrder: index }))
    }
    tableReorderInFlight = true
    try {
      const serverTables = await runtimeApi.reorderTable(baseId, tableId, clamped)
      if (activeBaseId.value === baseId && schema.value) {
        if (schemaGeneration === mutationGeneration && Array.isArray(serverTables)) {
          schema.value = { ...schema.value, tables: serverTables }
        } else if (schemaGeneration !== mutationGeneration) {
          await refreshActiveSchema({ silent: true })
        }
      }
      return true
    } catch (cause) {
      if (activeBaseId.value === baseId) {
        if (schemaGeneration === mutationGeneration && schema.value) {
          schema.value = { ...schema.value, tables: previousTables }
        } else {
          await refreshActiveSchema({ silent: true })
        }
        error.value = readableJimoErrorMessage(cause)
      }
      return false
    } finally {
      tableReorderInFlight = false
    }
  }

  async function duplicateTable(
    sourceTableId: string,
    displayName: string,
    includeRecords = true
  ): Promise<CatalogTable | null> {
    const baseId = activeBaseId.value
    if (!baseId) {
      return null
    }
    try {
      const table = await runtimeApi.duplicateTable({
        baseId,
        sourceTableId,
        displayName,
        includeRecords
      })
      if (activeBaseId.value === baseId) {
        await selectBase(baseId, { preserveActiveTable: true })
        if (activeBaseId.value === baseId) {
          selectTable(table.tableId)
        }
      }
      return table
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return null
    }
  }

  async function renameTable(tableId: string, displayName: string): Promise<void> {
    if (!activeBaseId.value) {
      return
    }
    try {
      await runtimeApi.renameTable(activeBaseId.value, tableId, displayName)
      await reloadSchema()
      activeTableId.value = tableId
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
    }
  }

  async function softDeleteTable(tableId: string): Promise<void> {
    if (!activeBaseId.value) {
      return
    }
    try {
      await runtimeApi.softDeleteTable(activeBaseId.value, tableId)
      await reloadSchema()
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
    }
  }

  async function createField(
    tableId: string,
    field: CreateFieldInputWithoutTable
  ): Promise<CatalogField | null> {
    if (!activeBaseId.value) {
      return null
    }
    try {
      const created = await runtimeApi.createField({
        ...field,
        baseId: activeBaseId.value,
        tableId
      })
      await reloadSchema()
      activeTableId.value = tableId
      return created
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return null
    }
  }

  async function updateField(input: UpdateFieldInput): Promise<CatalogField | null> {
    try {
      const updated = await runtimeApi.updateField(input)
      await reloadSchema()
      activeTableId.value = input.tableId
      return updated
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return null
    }
  }

  /**
   * Drag reorder is optimistic: headers reorder instantly, then the server
   * schema is reconciled so persisted ordinals stay the single source of truth.
   */
  async function reorderField(
    tableId: string,
    fieldId: string,
    targetOrdinal: number
  ): Promise<boolean> {
    const baseId = activeBaseId.value
    const currentFields = schema.value?.fieldsByTableId[tableId]
    if (!baseId || !currentFields || currentFields.length === 0) {
      return false
    }
    const fromIndex = currentFields.findIndex((field) => field.fieldId === fieldId)
    if (fromIndex < 0) {
      return false
    }
    const clamped = Math.min(
      Math.max(0, Math.trunc(targetOrdinal)),
      currentFields.length - 1
    )
    if (clamped === fromIndex) {
      return true
    }
    const previousFields = currentFields
    const reordered = [...currentFields]
    const [moved] = reordered.splice(fromIndex, 1)
    if (!moved) {
      return false
    }
    reordered.splice(clamped, 0, moved)
    // The optimistic mutation owns this generation until a newer schema change supersedes it.
    const mutationGeneration = (schemaGeneration += 1)
    schema.value!.fieldsByTableId[tableId] = reordered.map((field, index) =>
      field.ordinal === index ? field : { ...field, ordinal: index }
    )
    try {
      await runtimeApi.updateField({ baseId, tableId, fieldId, ordinal: clamped })
      if (activeBaseId.value === baseId) {
        // Silent reconcile keeps the grid mounted while ordinals settle server-side.
        await refreshActiveSchema({ silent: true })
      }
      return true
    } catch (cause) {
      if (activeBaseId.value === baseId && schemaGeneration === mutationGeneration) {
        // The exact pre-drag snapshot is still current, so restoring it is lossless.
        if (schema.value) {
          schema.value.fieldsByTableId[tableId] = previousFields
        }
      } else if (activeBaseId.value === baseId) {
        // A live refresh, field mutation or later reorder already replaced the schema; reconcile
        // from the backend instead of resurrecting deleted fields or hiding new ones.
        await refreshActiveSchema({ silent: true })
      }
      error.value = readableJimoErrorMessage(cause)
      return false
    }
  }

  async function deleteField(tableId: string, fieldId: string): Promise<void> {
    if (!activeBaseId.value) {
      return
    }
    try {
      await runtimeApi.deleteField(activeBaseId.value, tableId, fieldId)
      await reloadSchema()
      activeTableId.value = tableId
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
    }
  }

  async function createSampleWorkspace(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const base = await runtimeApi.createBase({ displayName: '示例工作区' })
      bases.value = [...bases.value, base]
      const table = await runtimeApi.createTable({
        baseId: base.baseId,
        displayName: '任务',
        initialFields: sampleFields()
      })
      await selectBase(base.baseId)
      activeTableId.value = table.tableId
      const tableFields = schema.value?.fieldsByTableId[table.tableId] ?? []
      const fieldByName = new Map(tableFields.map((field) => [field.displayName, field]))
      const title = fieldByName.get('标题')
      const status = fieldByName.get('状态')
      const due = fieldByName.get('截止日期')
      const done = fieldByName.get('已完成')
      const note = fieldByName.get('备注')
      if (title && status) {
        const samples = [
          { title: '梳理本地优先的数据模型', status: 'doing', due: '2026-01-10', done: false, note: 'Phase 3 前端工作台联调' },
          { title: '验证 MCP 一键接入', status: 'todo', due: '2026-01-12', done: false, note: 'Claude Code / Codex / Cursor' },
          { title: '完成局域网访问口令', status: 'done', due: '2026-01-05', done: true, note: 'Access Key + Web 工作台' }
        ]
        await runtimeApi.commitChangeSet(base.baseId, table.tableId, {
          operations: samples.map((sample) => ({
            kind: 'CREATE' as const,
            fields: {
              [title.fieldId]: sample.title,
              ...(status ? { [status.fieldId]: sample.status } : {}),
              ...(due ? { [due.fieldId]: sample.due } : {}),
              ...(done ? { [done.fieldId]: sample.done } : {}),
              ...(note ? { [note.fieldId]: sample.note } : {})
            }
          }))
        })
      }
      activeModule.value = 'records'
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
    } finally {
      loading.value = false
    }
  }

  async function instantiateStarterTemplate(
    input: InstantiateStarterTemplateInput
  ): Promise<InstantiateStarterTemplateResult | null> {
    loading.value = true
    error.value = null
    try {
      const result = await runtimeApi.instantiateStarterTemplate(input)
      // The Base is already committed once instantiate resolves; never report failure for a
      // post-create refresh error or the modal would stay open and risk a duplicate retry.
      rememberCommittedBase(result.base)
      activeModule.value = 'records'
      closeSettings()
      let refreshError: string | null = null
      try {
        bases.value = await runtimeApi.listBases()
        rememberCommittedBase(result.base)
      } catch (cause) {
        refreshError = readableJimoErrorMessage(cause)
      }
      try {
        await selectBase(result.base.baseId, { preferredTableId: result.primaryTableId })
      } catch (cause) {
        refreshError = refreshError ?? readableJimoErrorMessage(cause)
      }
      if (refreshError) {
        error.value = refreshError
      }
      return result
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return null
    } finally {
      loading.value = false
    }
  }

  return {
    bases,
    activeBaseId,
    schema,
    activeTableId,
    activeModule,
    settingsOpen,
    activeSettingsSection,
    runtimeStatus,
    loading,
    schemaLoading,
    error,
    activeBase,
    tables,
    activeTable,
    fields,
    fieldsByTableId,
    initialize,
    refreshRuntimeStatus,
    loadBases,
    selectBase,
    selectTable,
    setModule,
    openSettings,
    closeSettings,
    createBase,
    renameBase,
    deleteBase,
    reloadSchema,
    refreshActiveSchema,
    createTable,
    renameTable,
    reorderTable,
    duplicateTable,
    softDeleteTable,
    createField,
    updateField,
    reorderField,
    deleteField,
    createSampleWorkspace,
    instantiateStarterTemplate
  }
})

export type FieldTypeOption = { value: FieldType; label: string }
