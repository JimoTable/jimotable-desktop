import { ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { useWorkspaceStore } from './workspace-store'

export type InspectorTab = 'record' | 'schema'

const INSPECTOR_VISIBLE_KEY = 'jimo.inspector.visible'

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
  const fieldFormRequest = ref<{ fieldId: string | null; token: number } | null>(null)
  const contextGeneration = ref(0)
  let fieldFormToken = 0
  const workspace = useWorkspaceStore()

  function bumpContext(): void {
    contextGeneration.value += 1
  }

  function resetTableContext(): void {
    selectedRecordId.value = null
    creatingRecord.value = false
    fieldFormRequest.value = null
    bumpContext()
  }

  watch(
    () => [workspace.activeBaseId, workspace.activeTableId] as const,
    (next, previous) => {
      if (next[0] === previous[0] && next[1] === previous[1]) {
        return
      }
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
      bumpContext()
    }
    activeTab.value = tab
    visible.value = true
    persist()
  }

  function openRecord(recordId: string): void {
    selectedRecordId.value = recordId
    creatingRecord.value = false
    bumpContext()
    setTab('record')
  }

  function startCreateRecord(): void {
    selectedRecordId.value = null
    creatingRecord.value = true
    bumpContext()
    setTab('record')
  }

  function clearRecord(): void {
    selectedRecordId.value = null
    creatingRecord.value = false
    bumpContext()
  }

  function syncRecord(recordId: string): void {
    if (!visible.value || creatingRecord.value) {
      return
    }
    selectedRecordId.value = recordId
    activeTab.value = 'record'
    bumpContext()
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
    fieldFormRequest,
    contextGeneration,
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
