<script setup lang="ts">
import { computed } from 'vue'
import type {
  AppearanceSettings,
  LeftSidebarAppearanceMode,
  ThemeMode,
  ThemePresetDefinition,
} from '@shared/appearance/appearance-settings-types'
import {
  MAX_LEFT_SIDEBAR_TINT_OPACITY,
  MIN_LEFT_SIDEBAR_TINT_OPACITY,
  normalizeLeftSidebarTintColor,
} from '@shared/appearance/appearance-settings-types'
import SettingsGroup from './SettingsGroup.vue'
import SettingsRow from './SettingsRow.vue'
import SettingsSegmentedControl from './SettingsSegmentedControl.vue'

const props = defineProps<{
  settings: AppearanceSettings
  lightPresets: readonly ThemePresetDefinition[]
  darkPresets: readonly ThemePresetDefinition[]
  updateAppearance: (patch: Partial<AppearanceSettings>) => void
}>()

const themeModeOptions = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
]

const leftSidebarOptions = [
  { value: 'default', label: '默认灰阶' },
  { value: 'tinted', label: '自定义着色' },
]

const tinted = computed(() => props.settings.leftSidebarAppearanceMode === 'tinted')
const tintOpacityPercent = computed(() => Math.round(props.settings.leftSidebarTintOpacity * 100))
const minTintPercent = Math.round(MIN_LEFT_SIDEBAR_TINT_OPACITY * 100)
const maxTintPercent = Math.round(MAX_LEFT_SIDEBAR_TINT_OPACITY * 100)

function onThemeMode(value: string): void {
  props.updateAppearance({ theme: value as ThemeMode })
}

function onLeftSidebarMode(value: string): void {
  props.updateAppearance({ leftSidebarAppearanceMode: value as LeftSidebarAppearanceMode })
}

function onTintColor(event: Event): void {
  const value = (event.target as HTMLInputElement).value
  props.updateAppearance({ leftSidebarTintColor: normalizeLeftSidebarTintColor(value) })
}

function onTintOpacity(event: Event): void {
  const percent = Number((event.target as HTMLInputElement).value)
  props.updateAppearance({ leftSidebarTintOpacity: percent / 100 })
}
</script>

<template>
  <SettingsGroup
    group-id="settings-group-interface"
    title="界面"
    description="主题模式与双槽位配色预设会即时应用到整个工作区"
  >
    <SettingsRow
      row-id="setting-theme-mode"
      label="主题模式"
      description="跟随系统会自动匹配当前操作系统的浅色或深色外观"
    >
      <template #control>
        <SettingsSegmentedControl
          :model-value="settings.theme"
          :options="themeModeOptions"
          :ariaLabel="'主题模式'"
          @update:model-value="onThemeMode"
        />
      </template>
    </SettingsRow>

    <SettingsRow
      row-id="setting-light-theme"
      label="浅色主题"
      description="仅在浅色外观下生效，可随时切换回 JimoTable Light"
    >
      <template #control>
        <div class="preset-grid" role="group" aria-label="浅色主题预设">
          <button
            v-for="preset in lightPresets"
            :key="preset.id"
            type="button"
            class="preset-swatch"
            :data-preset-id="preset.id"
            :data-active="settings.lightThemeId === preset.id"
            :aria-label="`使用浅色主题 ${preset.label}`"
            :aria-pressed="settings.lightThemeId === preset.id"
            @click="updateAppearance({ lightThemeId: preset.id })"
          >
            <span
              class="preset-preview"
              :style="{
                '--preset-bg': preset.preview.background,
                '--preset-sidebar': preset.preview.sidebar,
                '--preset-accent': preset.preview.accent,
              }"
            >
              <span class="preset-sidebar" aria-hidden="true" />
              <span class="preset-accent" aria-hidden="true" />
            </span>
            <span class="preset-label">{{ preset.label }}</span>
          </button>
        </div>
      </template>
    </SettingsRow>

    <SettingsRow
      row-id="setting-dark-theme"
      label="深色主题"
      description="仅在深色外观下生效，与浅色预设相互独立"
    >
      <template #control>
        <div class="preset-grid" role="group" aria-label="深色主题预设">
          <button
            v-for="preset in darkPresets"
            :key="preset.id"
            type="button"
            class="preset-swatch"
            :data-preset-id="preset.id"
            :data-active="settings.darkThemeId === preset.id"
            :aria-label="`使用深色主题 ${preset.label}`"
            :aria-pressed="settings.darkThemeId === preset.id"
            @click="updateAppearance({ darkThemeId: preset.id })"
          >
            <span
              class="preset-preview"
              :style="{
                '--preset-bg': preset.preview.background,
                '--preset-sidebar': preset.preview.sidebar,
                '--preset-accent': preset.preview.accent,
              }"
            >
              <span class="preset-sidebar" aria-hidden="true" />
              <span class="preset-accent" aria-hidden="true" />
            </span>
            <span class="preset-label">{{ preset.label }}</span>
          </button>
        </div>
      </template>
    </SettingsRow>
  </SettingsGroup>

  <SettingsGroup
    group-id="settings-group-sidebar"
    title="侧边栏"
    description="左侧 Base 与数据表导航栏的配色方式"
  >
    <SettingsRow
      row-id="setting-left-sidebar-mode"
      label="左侧边栏外观"
      description="默认模式跟随当前主题的灰阶，自定义着色会混入主色调"
    >
      <template #control>
        <SettingsSegmentedControl
          :model-value="settings.leftSidebarAppearanceMode"
          :options="leftSidebarOptions"
          :ariaLabel="'左侧边栏外观'"
          @update:model-value="onLeftSidebarMode"
        />
      </template>
    </SettingsRow>

    <template v-if="tinted">
      <SettingsRow
        row-id="setting-left-sidebar-tint"
        label="侧栏主色调"
        description="取色器与十六进制值保持同步"
      >
        <template #control>
          <div class="tint-color">
            <input
              type="color"
              class="tint-color-input"
              :value="settings.leftSidebarTintColor"
              aria-label="侧栏主色调"
              @input="onTintColor"
            />
            <code class="tint-color-value">{{ settings.leftSidebarTintColor }}</code>
          </div>
        </template>
      </SettingsRow>

      <SettingsRow
        row-id="setting-left-sidebar-opacity"
        label="混入强度"
        :description="`${minTintPercent}% – ${maxTintPercent}%，过高会削弱侧栏文字对比度`"
      >
        <template #control>
          <div class="tint-opacity">
            <input
              type="range"
              class="tint-opacity-input"
              :min="minTintPercent"
              :max="maxTintPercent"
              step="1"
              :value="tintOpacityPercent"
              aria-label="侧栏着色混入强度"
              @input="onTintOpacity"
            />
            <span class="tint-opacity-value">{{ tintOpacityPercent }}%</span>
          </div>
        </template>
      </SettingsRow>
    </template>
  </SettingsGroup>
</template>

<style scoped>
.preset-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
}

.preset-swatch {
  display: flex;
  width: 86px;
  flex-direction: column;
  gap: 5px;
  padding: 5px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-md);
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--jt-font-ui);
  font-size: 10.5px;
  text-align: left;
  cursor: pointer;
}

.preset-swatch:hover,
.preset-swatch:focus-visible {
  border-color: var(--ring);
  outline: none;
}

.preset-swatch[data-active='true'] {
  border-color: var(--foreground);
  color: var(--foreground);
  box-shadow: var(--jt-focus-ring);
}

.preset-swatch:focus-visible {
  box-shadow: var(--jt-focus-ring);
}

.preset-preview {
  position: relative;
  display: block;
  height: 34px;
  overflow: hidden;
  border-radius: 4px;
  background: var(--preset-bg);
}

.preset-sidebar {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 24%;
  background: var(--preset-sidebar);
}

.preset-accent {
  position: absolute;
  right: 8px;
  bottom: 8px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--preset-accent);
}

.preset-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tint-color {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tint-color-input {
  width: 28px;
  height: 28px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--jt-radius-sm);
  background: var(--background);
  cursor: pointer;
}

.tint-color-value {
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 11px;
  letter-spacing: 0.04em;
}

.tint-opacity {
  display: flex;
  align-items: center;
  gap: 10px;
}

.tint-opacity-input {
  width: 168px;
  accent-color: var(--primary);
}

.tint-opacity-value {
  min-width: 34px;
  color: var(--muted-foreground);
  font-family: var(--jt-font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

@media (max-width: 720px) {
  .preset-grid {
    justify-content: flex-start;
  }
}
</style>
