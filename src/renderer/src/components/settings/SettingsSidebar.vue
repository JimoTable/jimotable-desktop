<script setup lang="ts">
import { computed, ref } from 'vue'
import type { SettingsSectionId } from '../../stores/workspace-store'
import UiIcon from '../UiIcon.vue'
import {
  SETTINGS_NAV_GROUPS,
  searchSettingsCatalog,
  settingsSectionById,
  type SettingsCatalogItem,
} from './settings-navigation-catalog'

const props = defineProps<{
  activeSection: SettingsSectionId
  leftSidebarStyleVars?: Record<string, string>
}>()

const emit = defineEmits<{
  'select-section': [section: SettingsSectionId]
  navigate: [target: { sectionId: SettingsSectionId; anchorId: string; fallbackAnchorId?: string }]
  close: []
}>()

const SETTINGS_RESULTS_LISTBOX_ID = 'settings-search-results'

const query = ref('')
const selectedIndex = ref(0)
const searchInputRef = ref<HTMLInputElement | null>(null)

const results = computed<SettingsCatalogItem[]>(() => searchSettingsCatalog(query.value))
const searching = computed(() => query.value.trim().length > 0)
const activeOptionId = computed(() =>
  searching.value && results.value.length > 0 ? optionId(selectedIndex.value) : undefined
)

function optionId(index: number): string {
  return `settings-search-option-${index}`
}

function scrollOptionIntoView(index: number): void {
  try {
    document.getElementById(optionId(index))?.scrollIntoView?.({ block: 'nearest' })
  } catch {
    // jsdom does not implement scrollIntoView; browser scrolling still applies.
  }
}

function moveSelection(nextIndex: number): void {
  const maxIndex = Math.max(0, results.value.length - 1)
  const clamped = Math.min(Math.max(0, nextIndex), maxIndex)
  selectedIndex.value = clamped
  scrollOptionIntoView(clamped)
}

function sectionLabel(sectionId: SettingsSectionId): string {
  return settingsSectionById(sectionId).title
}

function selectSection(sectionId: SettingsSectionId): void {
  emit('select-section', sectionId)
}

function jumpTo(item: SettingsCatalogItem): void {
  emit('navigate', {
    sectionId: item.sectionId,
    anchorId: item.anchorId,
    fallbackAnchorId: item.fallbackAnchorId,
  })
}

function clearSearch(): void {
  query.value = ''
  selectedIndex.value = 0
  searchInputRef.value?.focus()
}

function onSearchKeydown(event: KeyboardEvent): void {
  // IME confirmation emits Enter; never navigate while the composition is still open.
  if (event.isComposing) {
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (searching.value) {
      clearSearch()
    } else {
      emit('close')
    }
    return
  }
  if (!searching.value) {
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveSelection(selectedIndex.value + 1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveSelection(selectedIndex.value - 1)
  } else if (event.key === 'Enter') {
    const item = results.value[selectedIndex.value]
    if (item) {
      event.preventDefault()
      jumpTo(item)
    }
  }
}

function onQueryInput(): void {
  selectedIndex.value = 0
}
</script>

<template>
  <aside class="settings-sidebar" :style="props.leftSidebarStyleVars" aria-label="设置导航">
    <div class="settings-sidebar-top">
      <button type="button" class="settings-back" @click="emit('close')">
        <UiIcon name="arrow-left" :size="14" />
        <span>返回工作区</span>
      </button>
    </div>

    <div class="settings-search">
      <UiIcon name="search" :size="13" class="settings-search-icon" />
      <input
        ref="searchInputRef"
        v-model="query"
        type="text"
        class="settings-search-input"
        placeholder="搜索设置"
        aria-label="搜索设置"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="searching && results.length > 0"
        :aria-controls="searching ? SETTINGS_RESULTS_LISTBOX_ID : undefined"
        :aria-activedescendant="activeOptionId"
        autocomplete="off"
        spellcheck="false"
        @input="onQueryInput"
        @keydown="onSearchKeydown"
      />
      <button
        v-if="searching"
        type="button"
        class="settings-search-clear"
        aria-label="清空设置搜索"
        @click="clearSearch"
      >
        <UiIcon name="x" :size="12" />
      </button>
    </div>

    <nav v-if="!searching" class="settings-nav scrollbar-sleek" aria-label="设置分区">
      <div v-for="group in SETTINGS_NAV_GROUPS" :key="group.id" class="settings-nav-group">
        <span class="settings-nav-group-label">{{ group.label }}</span>
        <button
          v-for="section in group.sections"
          :key="section.id"
          type="button"
          class="settings-nav-item"
          :data-active="section.id === activeSection"
          :aria-current="section.id === activeSection ? 'page' : undefined"
          @click="selectSection(section.id)"
        >
          <UiIcon :name="section.icon" :size="14" class="settings-nav-icon" />
          <span class="settings-nav-copy">
            <span class="settings-nav-title">{{ section.title }}</span>
            <span class="settings-nav-description">{{ section.description }}</span>
          </span>
        </button>
      </div>
    </nav>

    <div
      v-else
      :id="SETTINGS_RESULTS_LISTBOX_ID"
      class="settings-results scrollbar-sleek"
      role="listbox"
      aria-label="设置搜索结果"
    >
      <button
        v-for="(item, index) in results"
        :key="item.key"
        :id="optionId(index)"
        type="button"
        class="settings-result"
        role="option"
        :aria-selected="index === selectedIndex"
        :data-selected="index === selectedIndex"
        @mouseenter="selectedIndex = index"
        @click="jumpTo(item)"
      >
        <span class="settings-result-copy">
          <span class="settings-result-title">{{ item.title }}</span>
          <span class="settings-result-description">{{ item.description }}</span>
        </span>
        <span class="settings-result-badge">{{ sectionLabel(item.sectionId) }}</span>
      </button>
      <p v-if="results.length === 0" class="settings-results-empty">没有匹配的设置项</p>
    </div>
  </aside>
</template>

<style scoped>
.settings-sidebar {
  display: flex;
  width: var(--jt-settings-sidebar-width);
  min-width: var(--jt-settings-sidebar-width);
  flex-direction: column;
  border-right: 1px solid var(--worktree-sidebar-border);
  background: var(--worktree-sidebar);
  color: var(--worktree-sidebar-foreground);
}

.settings-sidebar-top {
  box-sizing: border-box;
  display: flex;
  height: var(--jt-settings-header-height);
  flex-shrink: 0;
  align-items: center;
  padding: 0 8px;
  border-bottom: 1px solid var(--worktree-sidebar-border);
}

.settings-back {
  display: flex;
  width: 100%;
  height: 32px;
  align-items: center;
  gap: 7px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--jt-radius-md);
  background: transparent;
  color: var(--worktree-sidebar-foreground);
  font-family: var(--jt-font-ui);
  font-size: 13px;
  cursor: pointer;
}

.settings-back:hover,
.settings-back:focus-visible {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
  outline: none;
}

.settings-back:focus-visible,
.settings-search-input:focus-visible,
.settings-nav-item:focus-visible,
.settings-result:focus-visible,
.settings-search-clear:focus-visible {
  outline: none;
  box-shadow: var(--jt-focus-ring);
}

.settings-search {
  display: flex;
  height: 30px;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
  margin: 12px 12px 8px;
  padding: 0 8px;
  border: 1px solid var(--worktree-sidebar-border);
  border-radius: var(--jt-radius-md);
  background: color-mix(in srgb, var(--worktree-sidebar-foreground) 4%, transparent);
}

.settings-search-icon {
  color: var(--muted-foreground);
}

.settings-search-input {
  min-width: 0;
  flex: 1;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--worktree-sidebar-foreground);
  font-family: var(--jt-font-ui);
  font-size: 12.5px;
}

.settings-search-input::placeholder {
  color: var(--muted-foreground);
}

.settings-search-clear {
  display: inline-flex;
  width: 18px;
  height: 18px;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted-foreground);
  cursor: pointer;
}

.settings-search-clear:hover {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
}

.settings-nav,
.settings-results {
  flex: 1;
  min-height: 0;
  padding: 0 8px 12px;
  overflow-y: auto;
}

.settings-nav-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-top: 10px;
}

.settings-nav-group-label {
  padding: 4px 8px;
  color: var(--muted-foreground);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

.settings-nav-item {
  display: flex;
  min-height: 34px;
  align-items: center;
  gap: 9px;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--jt-radius-lg);
  background: transparent;
  color: var(--worktree-sidebar-foreground);
  font-family: var(--jt-font-ui);
  text-align: left;
  cursor: pointer;
}

.settings-nav-item:hover {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
}

.settings-nav-item[data-active='true'] {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
  box-shadow: inset 0 0 0 1px var(--worktree-sidebar-border);
}

.settings-nav-icon {
  color: var(--muted-foreground);
}

.settings-nav-item[data-active='true'] .settings-nav-icon {
  color: var(--worktree-sidebar-accent-foreground);
}

.settings-nav-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 1px;
}

.settings-nav-title {
  font-size: 13px;
}

.settings-nav-description {
  overflow: hidden;
  color: var(--muted-foreground);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-result {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border: 0;
  border-radius: var(--jt-radius-md);
  background: transparent;
  color: var(--worktree-sidebar-foreground);
  font-family: var(--jt-font-ui);
  text-align: left;
  cursor: pointer;
}

.settings-result:hover,
.settings-result[data-selected='true'] {
  background: var(--worktree-sidebar-accent);
  color: var(--worktree-sidebar-accent-foreground);
}

.settings-result-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 1px;
}

.settings-result-title {
  font-size: 12.5px;
}

.settings-result-description {
  overflow: hidden;
  color: var(--muted-foreground);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-result-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border: 1px solid var(--worktree-sidebar-border);
  border-radius: var(--jt-radius-round);
  color: var(--muted-foreground);
  font-size: 9.5px;
}

.settings-results-empty {
  margin: 12px 4px;
  color: var(--muted-foreground);
  font-size: 12px;
}
</style>
