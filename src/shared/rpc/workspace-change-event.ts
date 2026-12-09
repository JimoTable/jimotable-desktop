/**
 * Cross-process workspace change contract. One event never carries record payloads: a subscriber
 * only learns which slice changed so it can silently re-read the authoritative SQLite state.
 */
export type WorkspaceChangeScope =
  | 'catalog'
  | 'records'
  | 'views'
  | 'trash'
  | 'backup'
  | 'external'

export type WorkspaceChangeOrigin =
  | 'ui'
  | 'mcp'
  | 'lan_api'
  | 'import'
  | 'external_sqlite'

export interface WorkspaceChangeEvent {
  seq: number
  timestamp: string
  scope: WorkspaceChangeScope
  origin: WorkspaceChangeOrigin
  baseId?: string
  tableId?: string
}
