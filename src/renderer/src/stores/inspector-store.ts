import { ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { useWorkspaceStore } from './workspace-store'

export type InspectorTab = 'record' | 'schema'

export interface RecordNavigationEntry {
  baseId: string
  tableId: string
  tableName: string
  recordId: string
  recordLabel: string
}

export interface PendingRecordNavigation {
  mode: 'push' | 'pop' | 'create'
  targetTableId: string
  targetRecordId: string
  origin: RecordNavigationEntry | null
  initialFields?: Record<string, unknown>
}

const INSPECTOR_VISIBLE_KEY = 'jimo.inspector.visible'
const MAX_NAVIGATION_STACK = 20

function readVisible(): boolean {
  if (typeof localStorage === 'undefined') {
    return true
  }
  const saved = localStorage.getItem(INSPECTOR_VISIBLE_KEY)
  return saved === null ? true : saved === 'true'
}

export const useInspectorStore = defineStore('inspector', () => {
  const visible = ref(readVisible())
  const activeTab = ref<InspectorTab>('record')
  const selectedRecordId = ref<string | null>(null)
  const creatingRecord = ref(false)
  const initialFields = ref<Record<string, unknown> | null>(null)
  const fieldFormRequest = ref<{ fieldId: string | null; token: number } | null>(null)
  const contextGeneration = ref(0)
  const navigationStack = ref<RecordNavigationEntry[]>([])
  const pendingNavigation = ref<PendingRecordNavigation | null>(null)
  const recordDirty = ref(false)
  let fieldFormToken = 0
  let pendingTableJump: { tableId: string; recordId: string } | null = null
  const workspace = useWorkspaceStore()

  function bumpContext(): void {
    contextGeneration.value += 1
  }

  function resetTableContext(): void {
    selectedRecordId.value = null
    creatingRecord.value = false
    initialFields.value = null
    fieldFormRequest.value = null
    bumpContext()
  }

  function setRecordDirty(dirty: boolean): void {
    recordDirty.value = dirty === true
  }

  watch(
    () => [workspace.activeBaseId, workspace.activeTableId] as const,
    (next, previous) => {
      if (next[0] === previous[0] && next[1] === previous[1]) {
        return
      }
      if (next[0] !== previous[0]) {
        navigationStack.value = []
        pendingNavigation.value = null
        pendingTableJump = null
        recordDirty.value = false
        resetTableContext()
        return
      }
      const jump = pendingTableJump
      pendingTableJump = null
      pendingNavigation.value = null
      if (jump && jump.tableId === next[1] && selectedRecordId.value === jump.recordId) {
        creatingRecord.value = false
        initialFields.value = null
        return
      }
      recordDirty.value = false
      resetTableContext()
    }
  )

  function persist(): void {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(INSPECTOR_VISIBLE_KEY, String(visible.value))
    }
  }

  function setTab(tab: InspectorTab): void {
    if (activeTab.value !== tab) {
      if (activeTab.value === 'record') {
        recordDirty.value = false
      }
      bumpContext()
    }
    activeTab.value = tab
    visible.value = true
    persist()
  }

  function openRecord(recordId: string): void {
    selectedRecordId.value = recordId
    creatingRecord.value = false
    initialFields.value = null
    recordDirty.value = false
    bumpContext()
    setTab('record')
  }

  function performStartCreateRecord(fields?: Record<string, unknown>): void {
    pendingNavigation.value = null
    selectedRecordId.value = null
    creatingRecord.value = true
    initialFields.value = fields ? { ...fields } : null
    recordDirty.value = false
    bumpContext()
    setTab('record')
  }

  /**
   * Starts a new draft, but never discards a dirty draft without explicit confirmation.
   * Returns true when the create flow started immediately or false when it awaits confirmation.
   */
  function startCreateRecord(fields?: Record<string, unknown>): boolean {
    if (recordDirty.value) {
      pendingNavigation.value = {
        mode: 'create',
        targetTableId: '',
        targetRecordId: '',
        origin: null,
        ...(fields ? { initialFields: { ...fields } } : {})
      }
      return false
    }
    performStartCreateRecord(fields)
    return true
  }

  function clearRecord(): void {
    selectedRecordId.value = null
    creatingRecord.value = false
    initialFields.value = null
    recordDirty.value = false
    bumpContext()
  }

  function syncRecord(recordId: string): void {
    if (!visible.value || creatingRecord.value) {
      return
    }
    if (selectedRecordId.value !== recordId) {
      recordDirty.value = false
    }
    selectedRecordId.value = recordId
    activeTab.value = 'record'
    bumpContext()
  }

  function currentOriginEntry(): RecordNavigationEntry | null {
    const baseId = workspace.activeBaseId
    const tableId = workspace.activeTableId
    const recordId = selectedRecordId.value
    if (!baseId || !tableId || !recordId) {
      return null
    }
    const table = workspace.tables.find((candidate) => candidate.tableId === tableId)
    return {
      baseId,
      tableId,
      tableName: table?.displayName ?? tableId,
      recordId,
      recordLabel: recordId
    }
  }

  function performNavigation(
    targetTableId: string,
    targetRecordId: string,
    mode: 'push' | 'pop',
    origin: RecordNavigationEntry | null | undefined
  ): void {
    const sameCurrentRecord =
      workspace.activeTableId === targetTableId &&
      selectedRecordId.value === targetRecordId
    if (mode === 'push') {
      if (sameCurrentRecord) {
        // Self-links keep the mounted RecordDrawer and its dirty draft untouched, but still
        // reveal the record tab when the inspector was hidden or showing schema fields.
        pendingNavigation.value = null
        setTab('record')
        return
      }
      const entry = origin ?? currentOriginEntry()
      if (entry) {
        const next = [...navigationStack.value, { ...entry }]
        navigationStack.value =
          next.length > MAX_NAVIGATION_STACK ? next.slice(next.length - MAX_NAVIGATION_STACK) : next
      }
    } else {
      const next = [...navigationStack.value]
      next.pop()
      navigationStack.value = next
      if (sameCurrentRecord) {
        pendingNavigation.value = null
        setTab('record')
        return
      }
    }
    pendingNavigation.value = null
    recordDirty.value = false
    creatingRecord.value = false
    initialFields.value = null
    fieldFormRequest.value = null
    selectedRecordId.value = targetRecordId
    activeTab.value = 'record'
    visible.value = true
    persist()
    bumpContext()
    if (workspace.activeTableId !== targetTableId) {
      pendingTableJump = { tableId: targetTableId, recordId: targetRecordId }
      workspace.selectTable(targetTableId)
    }
  }

  /** Navigates to a linked record; returns false when a dirty draft requires confirmation. */
  function navigateToLinkedRecord(
    targetTableId: string,
    targetRecordId: string,
    origin?: RecordNavigationEntry
  ): boolean {
    if (!workspace.activeBaseId || !targetTableId || !targetRecordId) {
      return false
    }
    if (
      workspace.activeTableId === targetTableId &&
      selectedRecordId.value === targetRecordId
    ) {
      // Navigating a record to itself must not discard the draft or clear its dirty guard,
      // while still revealing the record tab if the inspector is hidden or on schema.
      pendingNavigation.value = null
      setTab('record')
      return true
    }
    if (recordDirty.value) {
      pendingNavigation.value = {
        mode: 'push',
        targetTableId,
        targetRecordId,
        origin: origin ? { ...origin } : null
      }
      return false
    }
    performNavigation(targetTableId, targetRecordId, 'push', origin)
    return true
  }

  /** Alias used by workspace views; keeps dirty-draft interception explicit at call sites. */
  function requestNavigateToLinkedRecord(
    targetTableId: string,
    targetRecordId: string,
    origin?: RecordNavigationEntry
  ): boolean {
    return navigateToLinkedRecord(targetTableId, targetRecordId, origin)
  }

  /** Pops the navigation stack; returns false when a dirty draft requires confirmation. */
  function navigateBack(): boolean {
    const top = navigationStack.value[navigationStack.value.length - 1]
    if (!top) {
      return false
    }
    if (recordDirty.value) {
      pendingNavigation.value = {
        mode: 'pop',
        targetTableId: top.tableId,
        targetRecordId: top.recordId,
        origin: null
      }
      return false
    }
    performNavigation(top.tableId, top.recordId, 'pop', null)
    return true
  }

  function confirmPendingNavigation(): void {
    const pending = pendingNavigation.value
    if (!pending) {
      return
    }
    if (pending.mode === 'create') {
      pendingNavigation.value = null
      performStartCreateRecord(pending.initialFields)
      return
    }
    performNavigation(
      pending.targetTableId,
      pending.targetRecordId,
      pending.mode,
      pending.origin
    )
  }

  function cancelPendingNavigation(): void {
    pendingNavigation.value = null
  }

  function openSchema(): void {
    setTab('schema')
  }

  function openFieldForm(fieldId: string | null): void {
    fieldFormToken += 1
    fieldFormRequest.value = { fieldId, token: fieldFormToken }
    bumpContext()
    setTab('schema')
  }

  function clearFieldFormRequest(): void {
    fieldFormRequest.value = null
  }

  function toggle(): void {
    visible.value = !visible.value
    persist()
  }

  function show(): void {
    visible.value = true
    persist()
  }

  function hide(): void {
    visible.value = false
    bumpContext()
    persist()
  }

  return {
    visible,
    activeTab,
    selectedRecordId,
    creatingRecord,
    initialFields,
    fieldFormRequest,
    contextGeneration,
    navigationStack,
    pendingNavigation,
    recordDirty,
    setRecordDirty,
    navigateToLinkedRecord,
    requestNavigateToLinkedRecord,
    navigateBack,
    confirmPendingNavigation,
    cancelPendingNavigation,
    setTab,
    openRecord,
    startCreateRecord,
    clearRecord,
    syncRecord,
    resetTableContext,
    clearFieldFormRequest,
    openSchema,
    openFieldForm,
    toggle,
    show,
    hide
  }
})
