<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import type {
  AppearanceSettings,
  ThemePresetDefinition,
} from '@shared/appearance/appearance-settings-types'
import type { RuntimeStatusSnapshot } from '@shared/runtime-config/access-config-types'
import type { SettingsSectionId } from '../../stores/workspace-store'
import { settingsSectionById } from './settings-navigation-catalog'
import SettingsAppearanceSection from './SettingsAppearanceSection.vue'
import SettingsGeneralSection from './SettingsGeneralSection.vue'
import SettingsHeader from './SettingsHeader.vue'
import SettingsMcpSection from './SettingsMcpSection.vue'
import SettingsNetworkSection from './SettingsNetworkSection.vue'
import SettingsSidebar from './SettingsSidebar.vue'
import SettingsStorageSection from './SettingsStorageSection.vue'

const props = defineProps<{
  settings: AppearanceSettings
  lightPresets: readonly ThemePresetDefinition[]
  darkPresets: readonly ThemePresetDefinition[]
  leftSidebarStyleVars?: Record<string, string>
  updateAppearance: (patch: Partial<AppearanceSettings>) => void
  runtimeStatus: RuntimeStatusSnapshot | null
  isElectron: boolean
  activeSection: SettingsSectionId
  exportBackup: (destination: string) => Promise<void>
  importBackup: (source: string) => Promise<void>
}>()

const emit = defineEmits<{
  close: []
  'select-section': [section: SettingsSectionId]
  refreshed: [status: RuntimeStatusSnapshot]
  'overlay-change': [open: boolean]
}>()

const currentSection = ref<SettingsSectionId>(props.activeSection)
const contentRef = ref<HTMLElement | null>(null)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
let highlightTimer: ReturnType<typeof setTimeout> | null = null
let highlightedElement: HTMLElement | null = null

const sectionMeta = computed(() => settingsSectionById(currentSection.value))
const remoteView = computed(
  () => props.runtimeStatus !== null && props.runtimeStatus.userDataDir === ''
)

watch(
  () => props.activeSection,
  (section) => {
    currentSection.value = section
  }
)

onUnmounted(() => {
  if (highlightTimer) {
    clearTimeout(highlightTimer)
  }
  highlightedElement?.classList.remove('settings-anchor-highlight')
})

function scrollContentToTop(): void {
  try {
    contentRef.value?.scrollTo?.({ top: 0 })
  } catch {
    // jsdom does not implement element scrolling; real browsers do.
  }
}

function selectSection(section: SettingsSectionId): void {
  currentSection.value = section
  emit('select-section', section)
  error.value = null
  scrollContentToTop()
}

async function jumpToAnchor(target: {
  sectionId: SettingsSectionId
  anchorId: string
  fallbackAnchorId?: string
}): Promise<void> {
  if (target.sectionId !== currentSection.value) {
    currentSection.value = target.sectionId
    emit('select-section', target.sectionId)
  }
  await nextTick()
  // Dependent rows disappear when their controlling mode is off; the fallback keeps the jump useful.
  const element =
    document.getElementById(target.anchorId) ??
    (target.fallbackAnchorId ? document.getElementById(target.fallbackAnchorId) : null)
  if (!element) {
    return
  }
  if (highlightedElement && highlightedElement !== element) {
    highlightedElement.classList.remove('settings-anchor-highlight')
  }
  highlightedElement = element
  try {
    element.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  } catch {
    // jsdom does not implement scrollIntoView; the anchor highlight still applies.
  }
  element.classList.add('settings-anchor-highlight')
  if (highlightTimer) {
    clearTimeout(highlightTimer)
  }
  highlightTimer = setTimeout(() => {
    element.classList.remove('settings-anchor-highlight')
  }, 1400)
}

function onRefreshed(status: RuntimeStatusSnapshot): void {
  error.value = null
  notice.value = '接入设置已更新'
  emit('refreshed', status)
}

</script>

<template>
  <div class="settings-view-shell" aria-label="设置">
    <SettingsSidebar
      :active-section="currentSection"
      :left-sidebar-style-vars="leftSidebarStyleVars"
      @select-section="selectSection"
      @navigate="jumpToAnchor"
      @close="emit('close')"
    />

    <div class="settings-main">
      <SettingsHeader :section-title="sectionMeta.title" @close="emit('close')" />

      <div ref="contentRef" class="settings-scroll scrollbar-sleek">
        <div class="settings-content">
          <p v-if="remoteView" class="settings-banner warning" role="status">
            当前通过局域网访问，桌面行为、安全开关与本地路径仅允许在本机客户端中调整。
          </p>
          <p v-if="error" class="settings-banner error" role="alert">{{ error }}</p>
          <p v-if="notice" class="settings-banner success" role="status">{{ notice }}</p>

          <SettingsAppearanceSection
            v-if="currentSection === 'appearance'"
            :settings="settings"
            :light-presets="lightPresets"
            :dark-presets="darkPresets"
            :update-appearance="updateAppearance"
          />
          <SettingsGeneralSection
            v-else-if="currentSection === 'general'"
            :runtime-status="runtimeStatus"
            :is-electron="isElectron"
            :settings="settings"
            :update-appearance="updateAppearance"
            :export-backup="exportBackup"
            :import-backup="importBackup"
            @refreshed="onRefreshed"
            @overlay-change="(open) => emit('overlay-change', open)"
          />
          <SettingsMcpSection
            v-else-if="currentSection === 'mcp'"
            :runtime-status="runtimeStatus"
            @refreshed="onRefreshed"
          />
          <SettingsNetworkSection
            v-else-if="currentSection === 'network'"
            :runtime-status="runtimeStatus"
            :is-electron="isElectron"
            @refreshed="onRefreshed"
          />
          <SettingsStorageSection
            v-else
            :runtime-status="runtimeStatus"
            :is-electron="isElectron"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-view-shell {
  display: flex;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--background);
  color: var(--foreground);
}

.settings-main {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.settings-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.settings-content {
  display: flex;
  max-width: var(--jt-settings-content-max-width);
  flex-direction: column;
  gap: 24px;
  margin: 0 auto;
  padding: 24px 32px 96px;
}

.settings-banner {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  font-size: 12px;
  line-height: 1.5;
}

.settings-banner.warning {
  border-color: var(--jt-warning-border);
  background: var(--jt-warning-bg);
  color: var(--jt-warning-strong);
}

.settings-banner.error {
  border-color: var(--jt-danger-border);
  background: var(--jt-danger-bg);
  color: var(--jt-danger);
}

.settings-banner.success {
  border-color: color-mix(in srgb, var(--status-success) 25%, transparent);
  background: var(--jt-success-bg);
  color: var(--jt-success-strong);
}

.settings-content :deep(.settings-anchor-highlight) {
  animation: settings-anchor-flash 1400ms ease-out;
}

@keyframes settings-anchor-flash {
  from {
    background: color-mix(in srgb, var(--foreground) 8%, transparent);
  }

  to {
    background: transparent;
  }
}
</style>
