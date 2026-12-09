import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { TrashRecordItem, TrashTableItem } from '@shared/catalog/catalog-types'
import { readableJimoErrorMessage } from '../api/jimo-error-message'
import { runtimeApi } from '../api/runtime-transport'
import { useRecordsStore } from './records-store'
import { useWorkspaceStore } from './workspace-store'

export type TrashTab = 'records' | 'tables'

export const useTrashStore = defineStore('trash', () => {
  const workspace = useWorkspaceStore()
  const recordsStore = useRecordsStore()
  const trashTables = ref<TrashTableItem[]>([])
  const trashRecords = ref<TrashRecordItem[]>([])
  const activeTab = ref<TrashTab>('records')
  const loading = ref(false)
  const error = ref<string | null>(null)
  /** Base whose trash is currently shown and fully loaded; null until a load succeeds. */
  const loadedBaseId = ref<string | null>(null)
  let trashRequestSeq = 0

  const totalCount = computed(
    () => trashTables.value.length + trashRecords.value.length
  )

  const isActiveBaseLoaded = computed(
    () => Boolean(workspace.activeBaseId) && loadedBaseId.value === workspace.activeBaseId
  )

  async function loadTrash(options: { silent?: boolean } = {}): Promise<void> {
    const silent = options.silent === true
    const requestId = (trashRequestSeq += 1)
    const baseId = workspace.activeBaseId
    if (!baseId) {
      trashTables.value = []
      trashRecords.value = []
      loadedBaseId.value = null
      loading.value = false
      return
    }
    // Never show Base A's rows under Base B: they stay cleared unless this load
    // succeeds, so a failed switch cannot leave stale deletable items behind.
    if (loadedBaseId.value !== baseId) {
      trashTables.value = []
      trashRecords.value = []
      loadedBaseId.value = null
    }
    if (!silent) {
      loading.value = true
      error.value = null
    }
    try {
      const [tables, records] = await Promise.all([
        runtimeApi.listTrashTables(baseId),
        runtimeApi.listTrashRecords(baseId)
      ])
      if (requestId !== trashRequestSeq || workspace.activeBaseId !== baseId) {
        return
      }
      trashTables.value = tables
      trashRecords.value = records
      loadedBaseId.value = baseId
    } catch (cause) {
      if (
        !silent &&
        requestId === trashRequestSeq &&
        workspace.activeBaseId === baseId
      ) {
        error.value = readableJimoErrorMessage(cause)
      }
    } finally {
      if (requestId === trashRequestSeq && workspace.activeBaseId === baseId) {
        loading.value = false
      }
    }
  }

  async function restoreRecord(item: TrashRecordItem): Promise<boolean> {
    try {
      await runtimeApi.commitChangeSet(item.baseId, item.tableId, {
        operations: [
          { kind: 'RESTORE', recordId: item.recordId, expectedVersion: item.version }
        ],
        provenance: 'ui'
      })
      await loadTrash()
      if (workspace.activeTableId === item.tableId) {
        await recordsStore.loadForActiveTable()
      }
      return true
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return false
    }
  }

  async function restoreTable(item: TrashTableItem): Promise<boolean> {
    try {
      await runtimeApi.restoreTable(item.baseId, item.tableId)
      await workspace.selectBase(item.baseId)
      workspace.selectTable(item.tableId)
      await loadTrash()
      await recordsStore.loadForActiveTable()
      return true
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return false
    }
  }

  async function purgeRecord(item: TrashRecordItem): Promise<boolean> {
    try {
      await runtimeApi.purgeRecord(item.baseId, item.tableId, item.recordId)
      await loadTrash()
      return true
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return false
    }
  }

  async function purgeTable(item: TrashTableItem): Promise<boolean> {
    try {
      await runtimeApi.purgeTable(item.baseId, item.tableId)
      await loadTrash()
      return true
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return false
    }
  }

  async function emptyTrash(): Promise<{ purgedTables: number; purgedRecords: number } | null> {
    if (!workspace.activeBaseId) {
      return null
    }
    try {
      const result = await runtimeApi.emptyBaseTrash(workspace.activeBaseId)
      await loadTrash()
      await workspace.reloadSchema()
      return result
    } catch (cause) {
      error.value = readableJimoErrorMessage(cause)
      return null
    }
  }

  function setActiveTab(tab: TrashTab): void {
    activeTab.value = tab
  }

  return {
    trashTables,
    trashRecords,
    activeTab,
    loading,
    error,
    loadedBaseId,
    isActiveBaseLoaded,
    totalCount,
    loadTrash,
    restoreRecord,
    restoreTable,
    purgeRecord,
    purgeTable,
    emptyTrash,
    setActiveTab
  }
})
