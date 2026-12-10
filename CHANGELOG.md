# Changelog

All notable changes to JimoTable will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.3] - 2026-12-10

### Added
- Complete named-view lifecycle: update/overwrite the active view, revert unsaved tweaks, rename views, toggle a per-table default view (auto-applied on fresh table load with stale-request and concurrency guards), show dirty indicators, and persist per-view column summaries (`columnSummaries`) and independent column order (`fieldOrder`).
- Per-view independent column drag-to-reorder across both the `DataGrid` header (with hidden-column index mapping and accessible move-left/right menu fallbacks) and the toolbar Fields popover; reordering inside a named view stays local to that view while reordering inside the default table view persists table-level `jt_fields.ordinal`.
- Full-filtered-set SQL column summary bar (`<tfoot>` sticky footer + Query DSL `summaries` & MCP `jimo_query_records` support) covering counts, fill/empty rates, distinct counts, numeric sum/avg/min/max (with bigint exact decoding and per-column int64 overflow isolation), date earliest/latest, and boolean checked counts/percentages, with automatic silent refresh after edits and column reveals.
- One-click MCP connectivity and configuration diagnostics (`diagnoseMcpSetup` RPC + loopback-only `POST /api/v1/runtime/mcp-diagnostics` returning `403` to LAN callers): live no-redirect `/mcp` JSON-RPC `initialize` probe with latency measurement, stdio executable (`X_OK`) / CLI entry / AppImage ephemeral-path / data-dir checks, read-only drift inspection across all 14 MCP clients (including multiline Codex TOML `args` scanning and Antigravity dual-path parity), and inline one-click fix actions in Settings.
- Lossless nested filter preservation in `FilterBuilderPopover`: preserves nested `and`/`or` groups, `matchAll` children, and empty `and([])`/`or([])` logical semantics with human-readable summaries and explicit per-group removal instead of silently stripping them on edit.
- Electron window state persistence (`window-state.json` with atomic `0o600` writes): restores window size, position, and maximized state across restarts with multi-display `workArea` clamping (supporting negative secondary-monitor coordinates and disconnected-monitor fallback) while preserving `isMaximized` during `JIMO_BACKGROUND_LAUNCH=1`.

### Changed
- `ViewTabs` action menu (`⋯`) now reveals cleanly on hover, `:focus-within`, or while the dropdown is open, preventing visual clutter when multiple views are present.

### Fixed
- Guarded `ViewTabs` save and rename modals with `:on-before-ok` validation vetoes so empty, duplicate, or over-limit names keep the modal open consistently across button clicks and Enter submission.
- Reconciled saved views against deleted fields before applying so removed sort/group/column/summary references are dropped cleanly and invalid filter references fall back safely with a dismissible notice.
- Enforced `QUERY_DSL_LIMITS.maxSummaries` (100) and rejected prototype-sensitive keys across `NamedViewStore`, MCP Zod schemas, and the renderer store, while keeping legacy `density` read-compatible without ever writing it back from UI saves.

## [0.1.2] - 2026-12-09

### Added
- Version single source of truth: the packaged app version now comes from `package.json` via `JIMO_APP_VERSION`, and the release workflow refuses a tag that does not match it.
- MCP one-click injection now supports both `http` (Streamable HTTP) and `stdio` transports across all 14 supported MCP clients, including the recommended transport in runtime status and Antigravity dual-path detection/sync (`~/.gemini/config/mcp_config.json` & `~/.gemini/antigravity/mcp_config.json` with rollback on multi-file write failure).
- Live workspace synchronization for open clients: scoped workspace-change events over Electron IPC and LAN SSE, silent reconciliation of bases, schema, records, views and trash, reconnect reconciliation after outages, and SSE access-key recovery for LAN tabs that authenticate after the first load.
- Unsaved inspector edits are preserved through background refreshes: unchanged rows keep their object identity, dirty drafts survive unrelated row updates, and externally updated or deleted rows surface a conflict notice with the draft's original `expectedVersion`.
- Strict MCP tool schemas for Query DSL v1 requests, changesets, field definitions and named views, plus `jimo_list_views` / `jimo_save_view` / `jimo_delete_view` tools.
- Codex `config.toml` edits now pass a zero-dependency structural validator before writing, refusing malformed TOML, duplicate keys, and non-table or inline-table `mcp_servers` definitions while preserving the original bytes.
- LAN SSE streams are bounded by an active-connection cap and backpressure budget; stalled clients coalesce invalidations or are disconnected, and stream responses send `Referrer-Policy: no-referrer`.

### Fixed
- OpenCode MCP config is written in its native `{ type: 'local', command: [...] }` / `{ type: 'remote', url }` format instead of the unsupported `command` + `args` shape.
- AppImage installs warn before choosing `stdio` injection because the temporary mount path changes across restarts.
- LAN browser record writes are emitted with `origin: 'lan_api'` from the actual transport channel instead of being dropped as Electron self-events.
- A silent schema refresh can no longer undo a table the user switched to while the request was in flight.
- MCP schemas once again accept empty `and`/`or` nodes, empty select `options`, and attachment `maxFiles` values up to 1000.

## [0.1.1] - 2026-12-08

### Added
- Expanded MCP one-click client registry from 5 to 14 agents, adding 9 domestic clients (WorkBuddy, Qwen Code, Kimi Code, DeepSeek Harness, Trae, Qoder, CodeBuddy, iFlow CLI, OpenClaw) with platform/env path resolution, YAML 1.2 AST editing for DeepSeek Harness, comment-preserving JSON5/JSONC editing, and symlink-safe atomic writes.
- Added All/Detected filter tabs and domestic office agent quick-setup guides (Doubao Work and QwenWork) with LAN origin detection and access-key hints in MCP Settings.

### Changed
- Redesigned Trash workspace UI to align with JimoTable's monochrome design system and neutralized Arco tab hover/focus blue styles.

### Fixed
- Fixed double-active sidebar state when navigating to Trash and guarded against stale Base trash mutations and double-clicks.

## [0.1.0] - 2026-12-06

### Added
- Local-first SQLite workspace engine built on Node 22 built-in `node:sqlite` with atomic transactions, optimistic concurrency (`_version`), and `.jimo.sqlite` backup/restore.
- High-density desktop workspace with multi-Base sidebar, resizable 3-pane inspector, 14 typed field editors, filtering, sorting, collapsible grouping, recycle bin, and `JimoTable Light` / `JimoTable Dark` themes.
- Built-in MCP Server (stdio + Streamable HTTP `/mcp`) with local tabular file import/export guards and one-click MCP client configuration detection/injection.
- Optional LAN mode (`0.0.0.0`) with access-key authentication, strict browser Origin checks, dynamic OpenAPI spec, and bundled LAN Web UI.
- Standalone `jimotable` CLI (`serve`, `mcp`, `status`, `version`).
- Strict Content-Security-Policy (CSP) for Electron renderer and LAN Web, cross-platform Electron packaging (`AppImage`, `dmg`/`zip`, `nsis`), and GitHub Actions CI & Release workflows with SHA256 checksum verification.
- GPL-3.0 open-source license and contributor/security documentation.
