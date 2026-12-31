<script setup lang="ts">
import { ref, watch } from 'vue'
import type { NamedView } from '@shared/catalog/catalog-types'

const props = defineProps<{
  views: NamedView[]
  activeViewId: string | null
  compact?: boolean
  activeViewDirty?: boolean
  savingView?: boolean
}>()
const emit = defineEmits<{
  select: [viewId: string | null]
  save: [displayName: string]
  delete: [viewId: string]
  update: []
  revert: []
  rename: [viewId: string, displayName: string]
  'set-default': [viewId: string, isDefault: boolean]
}>()

const saveVisible = ref(false)
const draftName = ref('')
const formError = ref<string | null>(null)
const renameVisible = ref(false)
const renameTargetId = ref<string | null>(null)
const renameDraft = ref('')
const renameError = ref<string | null>(null)
const openMenuViewId = ref<string | null>(null)

function onMenuVisibleChange(viewId: string, open: boolean): void {
  if (open) {
    openMenuViewId.value = viewId
  } else if (openMenuViewId.value === viewId) {
    openMenuViewId.value = null
  }
}

// A removed view unmounts its dropdown without emitting popup-visible-change(false), so a stale
// id would make a later view reusing it (e.g. after a restore) open its menu unprompted.
watch(
  () => props.views,
  (nextViews) => {
    if (
      openMenuViewId.value !== null &&
      !nextViews.some((view) => view.viewId === openMenuViewId.value)
    ) {
      openMenuViewId.value = null
    }
  }
)

function isActive(view: NamedView): boolean {
  return props.activeViewId === view.viewId
}

function openSave(): void {
  draftName.value = ''
  formError.value = null
  saveVisible.value = true
}

const MAX_VIEWS = 20

function validateSaveName(): boolean {
  const name = draftName.value.trim()
  if (!name) {
    formError.value = '视图名称不能为空'
    return false
  }
  if (props.views.length >= MAX_VIEWS) {
    formError.value = `最多保存 ${MAX_VIEWS} 个命名视图`
    return false
  }
  if (props.views.some((candidate) => candidate.displayName === name)) {
    formError.value = '已存在同名视图'
    return false
  }
  formError.value = null
  return true
}

/** Shared by the modal's on-before-ok and Enter so both paths validate identically. */
function submitSave(): boolean {
  if (!validateSaveName()) {
    return false
  }
  saveVisible.value = false
  emit('save', draftName.value.trim())
  return true
}

function handleSaveBeforeOk(): boolean {
  if (props.savingView) {
    return false
  }
  return submitSave()
}

function handleSaveEnter(): void {
  if (props.savingView) {
    return
  }
  submitSave()
}

function openRename(view: NamedView): void {
  renameTargetId.value = view.viewId
  renameDraft.value = view.displayName
  renameError.value = null
  renameVisible.value = true
}

function validateRename(): boolean {
  const target = renameTargetId.value
  const name = renameDraft.value.trim()
  if (!target) {
    renameError.value = '请选择要重命名的视图'
    return false
  }
  if (!name) {
    renameError.value = '视图名称不能为空'
    return false
  }
  if (
    props.views.some(
      (candidate) => candidate.viewId !== target && candidate.displayName === name
    )
  ) {
    renameError.value = '已存在同名视图'
    return false
  }
  renameError.value = null
  return true
}

function submitRename(): boolean {
  if (!validateRename()) {
    return false
  }
  const target = renameTargetId.value as string
  renameVisible.value = false
  emit('rename', target, renameDraft.value.trim())
  return true
}

function handleRenameBeforeOk(): boolean {
  if (props.savingView) {
    return false
  }
  return submitRename()
}

function handleRenameEnter(): void {
  if (props.savingView) {
    return
  }
  submitRename()
}

function handleViewMenu(view: NamedView, key: unknown): void {
  // Every menu action here mutates or reloads views; overlapping writes are rejected.
  if (props.savingView) {
    return
  }
  const action = String(key ?? '')
  if (action === 'update') {
    emit('update')
  } else if (action === 'revert') {
    emit('revert')
  } else if (action === 'rename') {
    openRename(view)
  } else if (action === 'toggle-default') {
    emit('set-default', view.viewId, !view.isDefault)
  } else if (action === 'save-as') {
    openSave()
  } else if (action === 'delete') {
    emit('delete', view.viewId)
  }
}
</script>

<template>
  <div class="view-tabs" :class="{ compact }" role="tablist" aria-label="数据视图">
    <div class="view-tab-group">
      <button
        type="button"
        class="view-tab"
        :class="{ active: activeViewId === null }"
        role="tab"
        :aria-selected="activeViewId === null"
        @click="emit('select', null)"
      >
        默认表格视图
      </button>
    </div>
    <div
      v-for="view in views"
      :key="view.viewId"
      class="view-tab-group"
      :class="{ 'menu-open': openMenuViewId === view.viewId }"
    >
      <button
        type="button"
        class="view-tab"
        :class="{ active: isActive(view) }"
        role="tab"
        :aria-selected="isActive(view)"
        @click="emit('select', view.viewId)"
      >
        <span
          v-if="view.isDefault"
          class="view-default-mark"
          title="默认视图"
          aria-hidden="true"
        >
          ★
        </span>
        <span
          v-if="view.config.viewType === 'kanban'"
          class="view-type-icon"
          title="看板视图"
          aria-hidden="true"
        >
          ▦
        </span>
        <span
          v-else-if="view.config.viewType === 'calendar'"
          class="view-type-icon calendar-view-icon"
          title="日历视图"
          aria-hidden="true"
        >
          ▤
        </span>
        <span
          v-else-if="view.config.viewType === 'gallery'"
          class="view-type-icon gallery-view-icon"
          title="画廊视图"
          aria-hidden="true"
        >
          ▩
        </span>
        <span class="view-tab-name">{{ view.displayName }}</span>
        <span
          v-if="isActive(view) && activeViewDirty"
          class="view-dirty-dot"
          title="有未保存的修改"
          aria-hidden="true"
        />
      </button>
      <a-dropdown
        position="br"
        trigger="click"
        @popup-visible-change="(open) => onMenuVisibleChange(view.viewId, open)"
        @select="(key) => handleViewMenu(view, key)"
      >
        <button
          type="button"
          class="view-menu"
          :aria-label="`视图 ${view.displayName} 操作`"
          title="视图操作"
        >
          ⋯
        </button>
        <template #content>
          <a-doption
            value="update"
            :disabled="savingView || !isActive(view) || !activeViewDirty"
          >
            保存当前修改
          </a-doption>
          <a-doption
            value="revert"
            :disabled="savingView || !isActive(view) || !activeViewDirty"
          >
            还原已保存配置
          </a-doption>
          <a-doption value="rename" :disabled="savingView">重命名视图</a-doption>
          <a-doption value="toggle-default" :disabled="savingView">
            {{ view.isDefault ? '取消默认视图' : '设为默认视图' }}
          </a-doption>
          <a-doption value="save-as" :disabled="savingView">另存为新视图</a-doption>
          <div class="jt-dropdown-divider" role="separator" />
          <a-doption value="delete" class="jt-doption-danger" :disabled="savingView">
            删除视图
          </a-doption>
        </template>
      </a-dropdown>
      <template v-if="isActive(view) && activeViewDirty">
        <button
          type="button"
          class="view-inline-action"
          :disabled="savingView"
          aria-label="保存当前视图修改"
          @click="emit('update')"
        >
          保存
        </button>
        <button
          type="button"
          class="view-inline-action"
          :disabled="savingView"
          aria-label="还原当前视图"
          @click="emit('revert')"
        >
          还原
        </button>
      </template>
    </div>
    <button
      type="button"
      class="save-view"
      :title="compact ? '保存当前视图' : undefined"
      aria-label="保存当前视图"
      :disabled="savingView"
      @click="openSave"
    >
      {{ compact ? '+' : '+ 保存当前视图' }}
    </button>

    <a-modal
      v-model:visible="saveVisible"
      title="保存当前视图"
      :width="420"
      :on-before-ok="handleSaveBeforeOk"
    >
      <a-input
        v-model="draftName"
        placeholder="例如：本周待处理"
        aria-label="视图名称"
        @press-enter="handleSaveEnter"
      />
      <p v-if="formError" class="form-error">{{ formError }}</p>
    </a-modal>

    <a-modal
      v-model:visible="renameVisible"
      title="重命名视图"
      :width="420"
      :on-before-ok="handleRenameBeforeOk"
    >
      <a-input
        v-model="renameDraft"
        placeholder="视图名称"
        aria-label="视图名称"
        @press-enter="handleRenameEnter"
      />
      <p v-if="renameError" class="form-error">{{ renameError }}</p>
    </a-modal>
  </div>
</template>

<style scoped>
.view-tabs.compact {
  min-height: auto;
  padding: 0;
  border-bottom: 0;
  background: transparent;
}

.view-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 34px;
  padding: 0 var(--jt-workspace-inline-padding);
  overflow-x: auto;
  border-bottom: 1px solid var(--jt-border);
  background: var(--jt-surface);
}

.view-tab-group {
  display: flex;
  flex-shrink: 0;
  align-items: center;
}

.view-tab {
  display: inline-flex;
  flex-shrink: 0;
  height: 26px;
  align-items: center;
  gap: 4px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-secondary);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.view-tab:hover {
  background: var(--jt-surface-hover);
  color: var(--jt-text);
}

.view-tab.active {
  border-color: var(--jt-border);
  background: var(--jt-surface-subtle);
  color: var(--jt-text);
  font-weight: 550;
}

.view-tab-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.view-default-mark {
  flex-shrink: 0;
  color: var(--jt-text-muted);
  font-size: 9px;
  line-height: 1;
}

.view-type-icon {
  flex-shrink: 0;
  color: var(--jt-text-muted);
  font-size: 10px;
  line-height: 1;
}

.view-dirty-dot {
  width: 5px;
  height: 5px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--jt-warning);
}

.view-menu {
  width: 0;
  height: 20px;
  padding: 0;
  margin-left: 0;
  overflow: hidden;
  border: 0;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  font-size: 11px;
  opacity: 0;
  pointer-events: none;
  cursor: pointer;
  transition: width 120ms ease, opacity 120ms ease;
}

.view-tab-group:hover .view-menu,
.view-tab-group:focus-within .view-menu,
.view-tab-group.menu-open .view-menu {
  width: 20px;
  margin-left: -2px;
  opacity: 1;
  pointer-events: auto;
}

.view-menu:hover {
  background: var(--jt-surface-hover);
  color: var(--jt-text);
}

.view-inline-action {
  flex-shrink: 0;
  height: 22px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-secondary);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.view-inline-action:hover:not(:disabled),
.view-inline-action:focus-visible:not(:disabled) {
  border-color: var(--jt-border);
  background: var(--jt-surface-hover);
  color: var(--jt-text);
}

.view-inline-action:disabled {
  color: var(--jt-text-muted);
  cursor: not-allowed;
}

.view-tabs.compact .view-tab {
  height: 22px;
  padding: 0 8px;
}

.view-tabs.compact .save-view {
  width: 22px;
  height: 22px;
  padding: 0;
}

.save-view {
  flex-shrink: 0;
  height: 24px;
  padding: 0 8px;
  border: 1px dashed var(--jt-border-strong);
  border-radius: var(--jt-radius-sm);
  background: transparent;
  color: var(--jt-text-muted);
  font-family: var(--jt-font-ui);
  font-size: 11px;
  cursor: pointer;
}

.save-view:hover:not(:disabled) {
  color: var(--jt-accent);
  border-color: var(--jt-accent);
}

.save-view:disabled {
  color: var(--jt-text-muted);
  cursor: not-allowed;
}

.view-tab:focus-visible,
.view-menu:focus-visible,
.view-inline-action:focus-visible,
.save-view:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.form-error {
  margin: 8px 0 0;
  color: var(--jt-danger);
  font-size: 12px;
}
</style>
