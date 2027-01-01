import type { ThemeMode } from '@shared/appearance/appearance-settings-types'
import type { SettingsSectionId, WorkspaceModule } from '../stores/workspace-store'

export type CommandPaletteAction =
  | { kind: 'select-base'; baseId: string }
  | { kind: 'select-table'; tableId: string }
  | { kind: 'select-view'; viewId: string }
  | { kind: 'new-base' }
  | { kind: 'new-table' }
  | { kind: 'new-record' }
  | { kind: 'open-transfer' }
  | { kind: 'open-record'; tableId: string; recordId: string }
  | { kind: 'open-settings'; section?: SettingsSectionId }
  | { kind: 'module'; module: WorkspaceModule }
  | { kind: 'open-templates' }
  | { kind: 'theme'; theme: ThemeMode }
