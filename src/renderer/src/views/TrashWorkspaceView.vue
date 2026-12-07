<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { TrashRecordItem, TrashTableItem } from '@shared/catalog/catalog-types'
import { useTrashStore, type TrashTab } from '../stores/trash-store'
import { useWorkspaceStore } from '../stores/workspace-store'

const workspace = useWorkspaceStore()
const trashStore = useTrashStore()
const emptyConfirmVisible = ref(false)

const activeTab = computed({
  get: () => trashStore.activeTab,
  set: (value: TrashTab) => trashStore.setActiveTab(value)
})

watch(
  () => workspace.activeBaseId,
  async () => {
    await trashStore.loadTrash()
  }
)

onMounted(async () => {
  await trashStore.loadTrash()
})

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

async function restoreRecord(item: TrashRecordItem): Promise<void> {
  await trashStore.restoreRecord(item)
}

async function purgeRecord(item: TrashRecordItem): Promise<void> {
  await trashStore.purgeRecord(item)
}

async function restoreTable(item: TrashTableItem): Promise<void> {
  await trashStore.restoreTable(item)
}

async function purgeTable(item: TrashTableItem): Promise<void> {
  await trashStore.purgeTable(item)
}

async function confirmEmpty(): Promise<void> {
  await trashStore.emptyTrash()
  emptyConfirmVisible.value = false
}
</script>

<template>
  <section class="trash-workspace">
    <header class="trash-header">
      <div>
        <h2>回收站</h2>
        <p>恢复被软删除的记录与数据表，或彻底清理释放空间。</p>
      </div>
      <a-button
        status="danger"
        type="secondary"
        :disabled="trashStore.totalCount === 0"
        aria-label="清空回收站"
        @click="emptyConfirmVisible = true"
      >
        清空回收站
      </a-button>
    </header>

    <a-alert v-if="trashStore.error" type="error" :show-icon="true" closable>
      {{ trashStore.error }}
    </a-alert>

    <a-tabs v-model:active-key="activeTab" class="trash-tabs">
      <a-tab-pane key="records" :title="`已删除记录 (${trashStore.trashRecords.length})`">
        <div v-if="trashStore.loading" class="trash-empty">正在加载回收站…</div>
        <div v-else-if="trashStore.trashRecords.length === 0" class="trash-empty">
          回收站里没有已删除记录。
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
              <a-button size="mini" type="secondary" @click="restoreRecord(item)">恢复记录</a-button>
              <a-button size="mini" status="danger" type="secondary" @click="purgeRecord(item)">
                永久删除
              </a-button>
            </div>
          </li>
        </ul>
      </a-tab-pane>

      <a-tab-pane key="tables" :title="`已删除数据表 (${trashStore.trashTables.length})`">
        <div v-if="trashStore.trashTables.length === 0" class="trash-empty">
          回收站里没有已删除数据表。
        </div>
        <ul v-else class="trash-list">
          <li v-for="item in trashStore.trashTables" :key="item.tableId" class="trash-item">
            <div class="trash-meta">
              <strong>{{ item.displayName }}</strong>
              <span class="trash-sub">删除于 {{ new Date(item.deletedAt).toLocaleString() }}</span>
            </div>
            <div class="trash-actions">
              <a-button size="mini" type="secondary" @click="restoreTable(item)">恢复数据表</a-button>
              <a-button size="mini" status="danger" type="secondary" @click="purgeTable(item)">
                永久删除
              </a-button>
            </div>
          </li>
        </ul>
      </a-tab-pane>
    </a-tabs>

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
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: var(--jt-space-3);
  padding: var(--jt-space-4) var(--jt-workspace-inline-padding);
  overflow-y: auto;
  background: var(--jt-surface);
}

.trash-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jt-space-3);
}

.trash-header h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
}

.trash-header p {
  margin: 4px 0 0;
  color: var(--jt-text-secondary);
  font-size: 12px;
}

.trash-tabs {
  display: flex;
  min-height: 0;
  flex-direction: column;
}

.trash-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.trash-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jt-space-3);
  padding: var(--jt-space-3);
  border: 1px solid var(--jt-border);
  border-radius: var(--jt-radius-md);
  background: var(--jt-surface);
}

.trash-meta {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
}

.trash-meta strong {
  overflow: hidden;
  font-size: 12px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trash-sub {
  color: var(--jt-text-muted);
  font-size: 10px;
}

.trash-actions {
  display: flex;
  flex-shrink: 0;
  gap: 6px;
}

.trash-empty {
  padding: var(--jt-space-6);
  border: 1px dashed var(--jt-border-strong);
  border-radius: var(--jt-radius-lg);
  color: var(--jt-text-muted);
  font-size: 12px;
  text-align: center;
}

.danger-copy {
  margin: 0;
  color: var(--jt-text-secondary);
  line-height: 1.7;
}
</style>
