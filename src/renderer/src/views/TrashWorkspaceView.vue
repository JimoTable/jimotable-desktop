<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { TrashRecordItem, TrashTableItem } from '@shared/catalog/catalog-types'
import { useTrashStore, type TrashTab } from '../stores/trash-store'
import { useWorkspaceStore } from '../stores/workspace-store'

const workspace = useWorkspaceStore()
const trashStore = useTrashStore()
const emptyConfirmVisible = ref(false)
const emptying = ref(false)
const busyItemKeys = ref(new Set<string>())
const tabRefs = ref<HTMLButtonElement[]>([])

const recordsPanelEmpty = computed(
  () => trashStore.loading || trashStore.trashRecords.length === 0
)
const tablesPanelEmpty = computed(
  () => trashStore.loading || trashStore.trashTables.length === 0
)

const activeTab = computed<TrashTab>({
  get: () => trashStore.activeTab,
  set: (value: TrashTab) => trashStore.setActiveTab(value)
})

const tabs = computed(() => [
  { key: 'records' as const, label: '已删除记录', count: trashStore.trashRecords.length },
  { key: 'tables' as const, label: '已删除数据表', count: trashStore.trashTables.length }
])

watch(
  () => workspace.activeBaseId,
  async () => {
    // A pending confirmation belongs to the previous Base; once the active Base
    // changes, an open modal must not be able to empty the newly loading one.
    emptyConfirmVisible.value = false
    await trashStore.loadTrash()
  }
)

onMounted(async () => {
  await trashStore.loadTrash()
})

function onTabKeydown(event: KeyboardEvent, index: number): void {
  let nextIndex = index
  if (event.key === 'ArrowRight') {
    nextIndex = (index + 1) % tabs.value.length
  } else if (event.key === 'ArrowLeft') {
    nextIndex = (index - 1 + tabs.value.length) % tabs.value.length
  } else if (event.key === 'Home') {
    nextIndex = 0
  } else if (event.key === 'End') {
    nextIndex = tabs.value.length - 1
  } else {
    return
  }
  event.preventDefault()
  const nextTab = tabs.value[nextIndex]
  if (nextTab) {
    activeTab.value = nextTab.key
    tabRefs.value[nextIndex]?.focus()
  }
}

function recordSummary(item: TrashRecordItem): string {
  const values = Object.values(item.fields).filter(
    (value) => value !== null && value !== undefined && value !== ''
  )
  if (values.length === 0) {
    return item.recordId
  }
  return values
    .slice(0, 3)
    .map((value) => (typeof value === 'object' ? JSON.stringify(value) : String(value)))
    .join(' · ')
}

function itemBusyKey(kind: 'record' | 'table', id: string): string {
  return `${kind}:${id}`
}

function isItemBusy(key: string): boolean {
  return busyItemKeys.value.has(key)
}

/**
 * Row actions are destructive, so a double click must not queue a second
 * mutation: the key is claimed synchronously before the async call starts.
 */
async function runItemMutation(key: string, mutation: () => Promise<unknown>): Promise<void> {
  if (
    emptying.value ||
    trashStore.loading ||
    !trashStore.isActiveBaseLoaded ||
    busyItemKeys.value.has(key)
  ) {
    return
  }
  busyItemKeys.value.add(key)
  try {
    await mutation()
  } finally {
    busyItemKeys.value.delete(key)
  }
}

async function restoreRecord(item: TrashRecordItem): Promise<void> {
  await runItemMutation(itemBusyKey('record', item.recordId), () =>
    trashStore.restoreRecord(item)
  )
}

async function purgeRecord(item: TrashRecordItem): Promise<void> {
  await runItemMutation(itemBusyKey('record', item.recordId), () =>
    trashStore.purgeRecord(item)
  )
}

async function restoreTable(item: TrashTableItem): Promise<void> {
  await runItemMutation(itemBusyKey('table', item.tableId), () =>
    trashStore.restoreTable(item)
  )
}

async function purgeTable(item: TrashTableItem): Promise<void> {
  await runItemMutation(itemBusyKey('table', item.tableId), () => trashStore.purgeTable(item))
}

async function confirmEmpty(): Promise<void> {
  if (trashStore.loading || emptying.value || !trashStore.isActiveBaseLoaded) {
    return
  }
  emptying.value = true
  try {
    await trashStore.emptyTrash()
  } finally {
    emptying.value = false
    emptyConfirmVisible.value = false
  }
}
</script>

<template>
  <section class="trash-workspace" aria-label="回收站">
    <div class="trash-container">
      <header class="trash-header">
        <div class="trash-heading">
          <div class="trash-title-row">
            <h2>回收站</h2>
            <span class="trash-count">{{ trashStore.totalCount }} 项</span>
          </div>
          <p class="trash-description">恢复被软删除的记录与数据表，或彻底清理释放空间</p>
        </div>
        <button
          type="button"
          class="trash-btn trash-btn-danger"
          :disabled="
            trashStore.loading ||
            emptying ||
            !trashStore.isActiveBaseLoaded ||
            trashStore.totalCount === 0
          "
          aria-label="清空回收站"
          @click="emptyConfirmVisible = true"
        >
          清空回收站
        </button>
      </header>

      <div class="trash-toolbar">
        <div class="trash-tablist" role="tablist" aria-label="回收站分类">
          <button
            v-for="(tab, index) in tabs"
            :key="tab.key"
            :ref="(element) => { if (element) tabRefs[index] = element as HTMLButtonElement }"
            type="button"
            class="trash-tab"
            role="tab"
            :id="`trash-tab-${tab.key}`"
            :aria-selected="activeTab === tab.key"
            :aria-controls="`trash-panel-${tab.key}`"
            :tabindex="activeTab === tab.key ? 0 : -1"
            :data-active="activeTab === tab.key"
            @click="activeTab = tab.key"
            @keydown="onTabKeydown($event, index)"
          >
            <span>{{ tab.label }}</span>
            <span class="trash-tab-count">{{ tab.count }}</span>
          </button>
        </div>
      </div>

      <div class="trash-body scrollbar-sleek">
        <p v-if="trashStore.error" class="trash-error" role="alert">
          {{ trashStore.error }}
        </p>

        <div
          v-show="activeTab === 'records'"
          id="trash-panel-records"
          class="trash-panel"
          role="tabpanel"
          aria-labelledby="trash-tab-records"
          :hidden="activeTab !== 'records'"
          :tabindex="recordsPanelEmpty ? 0 : undefined"
        >
          <div v-if="trashStore.loading" class="trash-empty">
            <p class="trash-empty-title">正在加载回收站…</p>
          </div>
          <div v-else-if="trashStore.trashRecords.length === 0" class="trash-empty">
            <p class="trash-empty-title">暂无已删除记录</p>
            <p class="trash-empty-hint">从数据表中删除的记录会暂存在这里，支持随时恢复或彻底清理。</p>
          </div>
          <ul v-else class="trash-list">
            <li v-for="item in trashStore.trashRecords" :key="item.recordId" class="trash-item">
              <div class="trash-meta">
                <strong>{{ recordSummary(item) }}</strong>
                <span class="trash-sub">
                  {{ item.tableDisplayName }} · {{ new Date(item.deletedAt).toLocaleString() }} · v{{ item.version }}
                </span>
              </div>
              <div class="trash-actions">
                <button
                  type="button"
                  class="trash-btn"
                  :disabled="
                    isItemBusy(itemBusyKey('record', item.recordId)) ||
                    emptying ||
                    trashStore.loading ||
                    !trashStore.isActiveBaseLoaded
                  "
                  @click="restoreRecord(item)"
                >
                  恢复记录
                </button>
                <button
                  type="button"
                  class="trash-btn trash-btn-danger"
                  :disabled="
                    isItemBusy(itemBusyKey('record', item.recordId)) ||
                    emptying ||
                    trashStore.loading ||
                    !trashStore.isActiveBaseLoaded
                  "
                  @click="purgeRecord(item)"
                >
                  永久删除
                </button>
              </div>
            </li>
          </ul>
        </div>

        <div
          v-show="activeTab === 'tables'"
          id="trash-panel-tables"
          class="trash-panel"
          role="tabpanel"
          aria-labelledby="trash-tab-tables"
          :hidden="activeTab !== 'tables'"
          :tabindex="tablesPanelEmpty ? 0 : undefined"
        >
          <div v-if="trashStore.loading" class="trash-empty">
            <p class="trash-empty-title">正在加载回收站…</p>
          </div>
          <div v-else-if="trashStore.trashTables.length === 0" class="trash-empty">
            <p class="trash-empty-title">暂无已删除数据表</p>
            <p class="trash-empty-hint">移入回收站的数据表会暂存在这里，恢复后将重新回到左侧表列表。</p>
          </div>
          <ul v-else class="trash-list">
            <li v-for="item in trashStore.trashTables" :key="item.tableId" class="trash-item">
              <div class="trash-meta">
                <strong>{{ item.displayName }}</strong>
                <span class="trash-sub">删除于 {{ new Date(item.deletedAt).toLocaleString() }}</span>
              </div>
              <div class="trash-actions">
                <button
                  type="button"
                  class="trash-btn"
                  :disabled="
                    isItemBusy(itemBusyKey('table', item.tableId)) ||
                    emptying ||
                    trashStore.loading ||
                    !trashStore.isActiveBaseLoaded
                  "
                  @click="restoreTable(item)"
                >
                  恢复数据表
                </button>
                <button
                  type="button"
                  class="trash-btn trash-btn-danger"
                  :disabled="
                    isItemBusy(itemBusyKey('table', item.tableId)) ||
                    emptying ||
                    trashStore.loading ||
                    !trashStore.isActiveBaseLoaded
                  "
                  @click="purgeTable(item)"
                >
                  永久删除
                </button>
              </div>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <a-modal
      v-model:visible="emptyConfirmVisible"
      title="清空回收站"
      :width="440"
      ok-text="永久清空"
      :ok-button-props="{ status: 'danger' }"
      @ok="confirmEmpty"
    >
      <p class="danger-copy">
        将永久删除当前 Base 回收站中的全部数据表与记录，操作不可恢复。
      </p>
    </a-modal>
  </section>
</template>

<style scoped>
.trash-workspace {
  box-sizing: border-box;
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  padding: 24px 32px 48px;
  overflow-y: auto;
  background: var(--background);
}

/* One aligned column keeps the header, action button, tabs and cards on the
   exact same left and right edges instead of a max-width panel floating left. */
.trash-container {
  display: flex;
  width: 100%;
  max-width: 880px;
  margin: 0 auto;
  flex-direction: column;
}

.trash-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jt-space-4);
}

.trash-heading {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}

.trash-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.trash-title-row h2 {
  margin: 0;
  color: var(--foreground);
  font-size: 17px;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.trash-count {
  padding: 1px 7px;
  border-radius: var(--jt-radius-round);
  background: var(--muted);
  color: var(--muted-foreground);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.trash-description {
  margin: 0;
  color: var(--muted-foreground);
  font-size: 12.5px;
  line-height: 1.5;
}

.trash-toolbar {
  display: flex;
  align-items: center;
  margin-top: 16px;
}

.trash-tablist {
  display: inline-flex;
  width: 100%;
  align-items: center;
  gap: 4px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border);
}

.trash-tab {
  display: inline-flex;
  height: 28px;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.trash-tab:hover,
.trash-tab:active {
  background: var(--accent);
  color: var(--foreground);
}

.trash-tab[data-active='true'] {
  border-color: var(--border);
  background: var(--accent);
  color: var(--foreground);
  font-weight: 600;
}

.trash-tab:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.trash-tab-count {
  color: var(--muted-foreground);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.trash-tab[data-active='true'] .trash-tab-count {
  color: var(--foreground);
}

.trash-body {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: var(--jt-space-4);
  margin-top: 20px;
}

.trash-error {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid var(--jt-danger-border);
  border-radius: var(--jt-radius-md);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
  font-size: 12px;
  line-height: 1.5;
}

.trash-panel {
  width: 100%;
}

.trash-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-lg);
  background: var(--card);
  list-style: none;
}

.trash-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jt-space-3);
  padding: 10px 14px;
  transition: background-color 120ms ease;
}

.trash-item + .trash-item {
  border-top: 1px solid var(--border);
}

.trash-item:hover {
  background: var(--accent);
}

.trash-meta {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.trash-meta strong {
  overflow: hidden;
  color: var(--foreground);
  font-size: 12.5px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trash-sub {
  color: var(--muted-foreground);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.trash-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
}

.trash-btn {
  display: inline-flex;
  height: 26px;
  align-items: center;
  justify-content: center;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: var(--background);
  color: var(--foreground);
  font-family: var(--jt-font-ui);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.trash-btn:hover:not(:disabled) {
  background: var(--accent);
}

.trash-btn:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.trash-btn:disabled {
  border-color: var(--border);
  background: var(--muted);
  color: var(--muted-foreground);
  cursor: not-allowed;
}

/* Opaque base keeps row-hover `--accent` from bleeding through the danger
   button and dropping the label below WCAG AA 4.5:1. */
.trash-btn-danger:not(:disabled) {
  border-color: var(--jt-danger-border);
  background: var(--background);
  color: color-mix(in srgb, var(--destructive) 80%, var(--foreground));
}

.trash-btn-danger:hover:not(:disabled) {
  border-color: var(--jt-danger-border);
  background: color-mix(in srgb, var(--destructive) 8%, var(--background));
}

.trash-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 40px 24px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-lg);
  background: var(--sidebar);
  text-align: center;
}

.trash-empty-title {
  margin: 0;
  color: var(--foreground);
  font-size: 13px;
  font-weight: 550;
}

.trash-empty-hint {
  margin: 0;
  color: var(--muted-foreground);
  font-size: 12px;
}

.danger-copy {
  margin: 0;
  color: var(--muted-foreground);
  line-height: 1.7;
}
</style>
