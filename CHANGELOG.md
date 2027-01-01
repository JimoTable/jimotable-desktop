# Changelog

All notable changes to JimoTable will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.4] - 2027-01-01

### Added
- Starter Templates Library & Base Template Creation (zero SQLite schema migration with `CATALOG_SCHEMA_VERSION` staying at `1` and zero new dependencies, 100% backward compatible with `v0.1.0–v0.2.3` backups): declarative `manifestVersion: 1` template blueprint catalog (`builtin-starter-templates.ts`) with 4 production-grade multi-table Base templates (`crm-pipeline` 5 tables / 43 fields, `project-delivery` 4 tables / 34 fields, `content-studio` 4 tables / 34 fields, `personal-hub` 3 tables / 27 fields) covering cross-table relations, unique business codes, column summaries, frozen columns, preset filters, all 4 view modes (Grid / Kanban / Calendar / Gallery), and connected relative-date (`$today±Nd`) sample records; offline `starter-template-validator.ts` validated against real `NamedViewStore` and `compileRecordQuery` plus non-nullable relation cycle detection; single-transaction atomic `BEGIN IMMEDIATE ... COMMIT` `StarterTemplateInstantiator` with topological sample-record insertion and full rollback; `listStarterTemplates` / `instantiateStarterTemplate` across `JimoBackendApi`, REST (`GET /api/v1/templates`, strict flat `POST /api/v1/templates/instantiate` under the existing LAN access-key guard), OpenAPI (`additionalProperties: false`), `RuntimeTransport`, and MCP tools (`jimo_list_starter_templates`, `jimo_apply_starter_template`); toggleable left-sidebar "模板库" workspace (`TemplatesWorkspaceView.vue`, controlled solely by `showSidebarTemplatesEntry` in Settings → 通用与桌面 without affecting Base creation, keeping unsaved drafts alive via `v-show`), unified `CreateBaseModal.vue` (always offering `空白创建 | 从模板创建` with 440px/680px progressive disclosure, IME Enter guards, dirty-draft confirmation, and post-create refresh isolation while leaving the "新建数据表" modal untouched), and on-demand `TemplateDetailModal.vue` for inspecting full relation chains, views, and field definitions.

## [0.2.3] - 2026-12-31

### Added
- Gallery View (`viewType: 'gallery'` and `gallery: { coverFieldId?, coverFit?, cardSize?, cardFieldIds? }` in `NamedViewConfig`, zero SQLite schema migration with `CATALOG_SCHEMA_VERSION` staying at `1` and zero new dependencies, 100% backward compatible with `v0.1.0–v0.2.2` backups): toolbar `表格 | 看板 | 日历 | 画廊` mode switcher and "画廊设置" popover (attachment cover field selector with explicit "无封面" persistence, `cover` / `contain` crop toggle, `compact` / `medium` / `large` card sizes, and up to 8 card summary fields with explicit `cardFieldIds: []` title-only preservation), `ViewTabs` gallery icon indicator, `GalleryView` monochrome responsive card grid (omitting `.gallery-cover` cleanly for coverless views and non-attachment tables, persistent `selectedRecordId` card highlighting, `IntersectionObserver` viewport enter/exit lazy loading with safe raster MIME allowlist excluding SVG/PDF, 10 MB metadata + decoded byte guard, max-4 concurrency queue with in-flight dedupe, 80-entry LRU `Blob ObjectURL` cache with deferred unpinning and snapshot-detached `URL.revokeObjectURL` cleanup on cover switches/unmount, clickable card relation chips, and Teleported viewport-clamped keyboard-navigable card `⋯` actions), full pagination/filter/sort/search parity, safe schema-change fallback when cover fields are deleted, plus `NamedViewStore` validation, `duplicateTable` gallery field-id remapping, and strict MCP `namedViewConfigSchema` support.
- Global Image Lightbox Viewer (`ImageLightboxModal` + `image-preview-store`): zero-dependency full-viewport monochrome frosted lightbox mounted at app root, wired to both Gallery card covers (hover zoom button + 220ms disambiguated double-click opening all safe raster images of that cover field including on-demand `>10 MB` images) and `RecordDrawer` image previews (retaining inline text/JSON previews and blocking `image/svg+xml` safely), supporting multi-image navigation (`←`/`→`/buttons/dots), wheel/button/double-click zoom (`25%–400%`), pointer-drag panning, `90°` rotation (`R`), original file download, `Esc`/backdrop close with focus restoration, 5-entry LRU `Blob ObjectURL` cleanup on close/Base-switch/unmount, and workspace `Ctrl/Cmd+Z` undo overlay guarding while open.

## [0.2.2] - 2026-12-30

### Added
- Global Cross-Table Record Search (`Cmd/Ctrl+K` + MCP `jimo_search_base_records`, zero SQLite schema migration with `CATALOG_SCHEMA_VERSION` staying at `1` and zero new dependencies, 100% backward compatible with `v0.1.0–v0.2.1` backups): performance-bounded `BaseRecordSearchQuery` engine with zero `SELECT COUNT(*)`, reverse `rowid` B-tree scans (`ORDER BY rowid DESC LIMIT fetchLimit + 1`), logarithmic `ORDER BY rowid ASC/DESC LIMIT 1` endpoint probes, `20,000`-row chunked scans with a `250ms` wall-clock budget and `truncatedReason` (`limit` / `per_table_limit` / `time_budget`), `single_select`/`multi_select` option label & key pre-matching with column skipping, cheapest-first `OR` predicate ordering, minimal column projection, soft-deleted table/record and cross-Base isolation, and unified ASCII case-folding (`foldAsciiCase`) across SQL, JS matching, highlights, and cache keys; wired through `JimoBackendApi`, `POST /api/v1/bases/:baseId/records/search` (under the existing LAN access-key guard), OpenAPI, `RuntimeTransport`, and MCP `jimo_search_base_records`; upgraded `CommandPaletteModal` (`Cmd/Ctrl+K`) with 200ms debounced `>= 2`-char search, full IME composition guards (Enter/Arrow/Escape/keyCode 229), monotonic stale-response discarding, 20-entry per-session LRU cache, XSS-safe `<mark>` text highlighting, unified keyboard navigation, cross-table/settings/trash record deep-linking with dirty-draft interception, and updated Settings shortcut copy.

## [0.2.1] - 2026-12-24

### Added
- Calendar View (`viewType: 'calendar'` and `calendar: { dateFieldId, colorFieldId?, weekStartsOn? }` in `NamedViewConfig`, zero SQLite schema migration with `CATALOG_SCHEMA_VERSION` staying at `1` and zero new dependencies, 100% backward compatible with `v0.1.0–v0.2.0` backups): toolbar `表格 | 看板 | 日历` mode switcher and "日历设置" popover (date/datetime field selector, optional `single_select` color field, Monday/Sunday week-start toggle with live 42-day window reload), `ViewTabs` calendar icon indicator, `CalendarView` monochrome 6×7 month grid with pure-string `YYYY-MM-DD` bucketing for `date` fields and 1-day UTC-buffered local-timezone bucketing for `datetime` fields, isolated month-window queries (preserving grid filter/limit/offset/groups/summaries, with lossless filter simplification and completeness guard when near-limit filters exceed the 50-node / 8-depth Query DSL budget), drag-and-drop cross-day rescheduling (preserving local time-of-day on `datetime` fields and reusing optimistic concurrency, Live Sync, and 20-step `Ctrl/Cmd+Z` undo), day-cell `+` quick create prefilling date or local `09:00` datetime through the dirty-draft guard, viewport-clamped and dynamically repositioned Teleported `+N 更多` day overflow popover with keyboard focus management, no-date-field empty guidance, safe schema-change fallback/downgrade when date or color fields are deleted, plus `NamedViewStore` validation, `duplicateTable` calendar field-id remapping, and strict MCP `namedViewConfigSchema` support.

## [0.2.0] - 2026-12-23

### Added
- Kanban View (`viewType: 'kanban'` and `kanban: { groupFieldId, cardFieldIds?, hideEmptyColumns? }` in `NamedViewConfig`, zero SQLite schema migration with `CATALOG_SCHEMA_VERSION` staying at `1`, 100% backward compatible with `v0.1.x` backups): toolbar `表格 | 看板` mode switcher and "看板设置" popover (grouping `single_select` field selector, up to 8 card summary fields, hide-empty-columns toggle), `ViewTabs` Kanban icon indicator, `KanbanBoard` monochrome swimlanes with `groupBuckets` full-filtered-set column totals and pagination banner, drag-and-drop cross-lane status moves reusing optimistic concurrency (`expectedVersion`), Live Sync and 20-step `Ctrl/Cmd+Z` undo, teleported viewport-clamped/scrollable card `⋯` action menu with full keyboard focus entry & Arrow/Home/End/Escape/Tab navigation, clickable card relation chips, inline text quick-create with IME/submission-lock/generation/context isolation and prefilled `RecordDrawer` fallback (with dirty-draft confirmation) for non-text or required-field tables, no-`single_select` empty guidance, plus `NamedViewStore` validation, `duplicateTable` Kanban field-id remapping, and strict MCP `namedViewConfigSchema` support.
- Record inspector save feedback and shortcut: monochrome `未保存` badge beside `记录 · vN`, strict success-only 1.8s in-place `✓ 已保存` / `✓ 已创建` feedback with context/edit/unmount timer cleanup, shared `records-store` 2s bottom-center frosted toast (`记录已保存` / `记录已创建` / `已撤销上一步编辑`) with unmount and table-switch cleanup, and `Ctrl/Cmd+S` save shortcut in `RecordDrawer` (guarded against IME, `defaultPrevented`, `saving`, `attachmentUploading`, and open confirmation dialogs) documented in Settings.

### Fixed
- Upgraded workspace overlay visibility detection (`hasVisibleWorkspaceOverlay`) to walk ancestor containers and verify inner `.arco-modal` / `.arco-drawer` visibility so closed Arco modal containers no longer block `Ctrl/Cmd+Z` workspace undo.
- Upgraded schema-change reconciliation (`reconcileActiveQueryWithSchema` + defensive `requestForPage` filtering) to prune deleted field IDs from active `sorts`, `groups`, `filter`, `hiddenFieldIds`, `fieldOrder`, `columnSummaries`, `columnWidths`, and Kanban config, eliminating `Unknown sort field` errors after deleting fields.

## [0.1.7] - 2026-12-23

### Fixed
- Stabilized HTTP API server tests on Node 22 Linux by sending `Connection: close` from `jsonRequest()` and non-SSE `fetch()` calls so undici keep-alive sockets cannot be reused across Fastify listener hot-rebinds, eliminating the `UND_ERR_SOCKET` ("other side closed") race in the storage stats test.

## [0.1.6] - 2026-12-23

### Added
- Local storage health, safe orphan attachment GC, and SQLite `VACUUM`: added `getStorageStats` and `cleanupStorage` across shared contracts (`WorkspaceStorageStats`, `CleanupStorageInput`, `CleanupStorageResult`), `SyncDatabase.vacuum()` (clearing the prepared-statement cache and verifying `PRAGMA wal_checkpoint(TRUNCATE)` `busy === 0` before `VACUUM`, with actionable `STORAGE_ERROR` feedback when external CLI/MCP processes hold a WAL lock), `TableEngine.collectReferencedAttachmentIds()` (scanning all active and soft-deleted tables and records fail-closed on missing tables/columns or corrupted JSON), `LocalAttachmentStorage` (`inspectStorage` / `purgeOrphanAttachments` with a 10-minute grace period, finite/non-negative window validation, `BEGIN IMMEDIATE` reference re-scan to prevent TOCTOU races, strict path containment and symlink guards, and actual unlinked byte accounting), loopback-only REST endpoints (`GET /api/v1/runtime/storage-stats` and `POST /api/v1/runtime/storage-cleanup`, returning `403 FORBIDDEN` on LAN and intentionally omitted from MCP), HTTP/IPC transport, and a "空间占用与维护" section in `SettingsStorageSection.vue` (with LAN read-only degradation, protected-pending notice, and settings search catalog entry).
- Exhaustive RPC & HTTP anti-drift guards: moved `JIMO_BACKEND_RPC_METHODS` (40 methods) into `src/shared/rpc/backend-rpc-contract.ts` with a constrained compile-time `AssertNever` exhaustiveness check, extracted the shared pure HTTP route descriptor (`src/shared/rpc/backend-http-route-map.ts`), and added `Record<keyof JimoBackendApi, ...>` coverage tests across Electron IPC, HTTP transport, and a real `HttpApiServer` route table (zero 404s).

### Changed
- Removed the unused `@fastify/multipart` dependency from `package.json` and `pnpm-lock.yaml`; zero database schema migrations (`catalog_schema_version` remains `1`, 100% compatible with `v0.1.0–v0.1.5` backups).

### Fixed
- Hardened packaged MCP stdio CLI entry resolution (`resolveMcpStdioCommandForContext` in `core-runtime.ts`) to prioritize `app.asar.unpacked/out/cli/index.cjs` ahead of `app.asar` paths across both `app.asar/out/main` and `app.asar.unpacked/out/main` layouts.

## [0.1.5] - 2026-12-16

### Added
- Cross-table relation navigation and backlinks: `listRecordBacklinks` across the shared contract, table engine, core runtime, RPC bridge, REST (`GET .../records/:recordId/backlinks`), MCP (`jimo_list_record_backlinks`), HTTP transport, and renderer. Inbound SINGLE/MULTIPLE and self relations are grouped by source table and field with readable labels, truncation counts, soft-deleted exclusion, and `limitPerField` (1–100, default 20).
- Relational inspector navigation: DataGrid relation chips and RecordDrawer relation chips now navigate to linked records; the inspector keeps a 20-entry breadcrumb navigation stack with `← 返回` and clears it on Base switch, while dirty drafts are guarded by a discard confirmation dialog. Cross-page or filtered target records load through a fallback `getRecord` path with silent sync/save support and a clear deleted-record notice with back action.
- RecordDrawer bottom "被引用记录（Backlinks）" section with grouped source labels, counts, truncation hints, clickable source records, and silent refresh after save or external sync.
- Table reorder and duplicate: `reorderTable` / `duplicateTable` across the engine, runtime, RPC bridge, REST (`PATCH .../tables/:tableId/order`, `POST .../tables/:tableId/duplicate`), MCP (`jimo_reorder_table`, `jimo_duplicate_table`), and renderer transport. Duplication copies all 14 field families, unique indexes, self-relations, named views (recursively remapped field ids without writing legacy density), and optionally records with fresh ids and remapped self-relation values inside one atomic transaction.
- Sidebar table management: drag-and-drop reordering with before/after drop indicators (disabled while searching), move-up/move-down/duplicate table menu actions with boundary guards, and a prefilled duplicate-table dialog with inline validation and optional record copying that switches to the new table.

### Fixed
- Relation field nullability and labels are preserved through duplicates, and cross-table duplication rejects relation targets in the trash (`INVALID_SCHEMA`) with full catalog/physical rollback.
- Named view filter trees, sorts, groups, hidden columns, widths, summaries, explicit field order, and frozen-column settings are safely remapped when duplicating tables.

## [0.1.4] - 2026-12-16

### Added
- Batch operations and multi-selection efficiency: upgraded `SelectionBar` with batch field editing (`BatchEditModal`, supporting scalar/select set & clear plus `multi_select` replace, append, remove, and nullable clear over atomic `commitChangeSet` with per-record `expectedVersion`), batch record duplication (clearing nullable unique fields, automatically generating collision-free `-copy` / `-copy-N` values for required or defaulted unique text fields via cross-table prefix lookup with SQLite `LIKE` byte capping, and guarding non-text required/defaulted unique fields), direct export of selected records, and `Shift+Click` continuous range selection skipping collapsed groups.
- High-frequency `DataGrid` editing and navigation: lossless cell clipboard copy/paste (`Ctrl/Cmd+C` / `Ctrl/Cmd+V` via `cell-clipboard-codec.ts` covering all 14 field types with exact raw key/label preservation and validation, two-layer native `copy`/`paste` + `navigator.clipboard` fallback, and Electron main-frame trusted-renderer clipboard permissions), visible monochrome cell focus rings and post-edit focus restoration, `Delete`/`Backspace` nullable cell clearing, editing-mode `Tab`/`Shift+Tab` cross-column navigation with silent post-save reload and bounded DOM focus restoration, IME composition guards (`isComposing` / `keyCode === 229`), first-column freeze (`frozenColumns: 0 | 1` persisted per named view), bottom inline quick-add row (aligned with the primary column, inline confirm/cancel buttons, empty-blur auto-close, IME guards, and draft retention on failure), workspace-level in-session 20-step optimistic undo (`Ctrl/Cmd+Z` with version rebasing, serialized execution, monotonic snapshot merging, and relation label refresh), unified bottom-center zero-layout-shift frosted-glass floating toast stack (2s transient notices + 4.5s auto-dismiss WCAG AA error pill with hover/focus pause and manual close), and updated Settings keyboard shortcut documentation.
- Import/Export & view parity: selected-record export (`ExportTabularInput.recordIds` with parameterized SQL `IN (?, ...)`, logical-ID validation, and `maxChangeSetOps` cap across IPC, REST, and MCP), human-readable display-value export (`ExportTabularInput.valueMode: 'display' | 'raw'`, checked by default in the desktop UI across selected/filtered/all scopes to export option labels, expanded relation titles with batched >20-relation expansion, attachment filenames, and `是`/`否` booleans, plus CSV spreadsheet formula neutralization while preserving raw mode for round-trip imports), sample-based automatic column type inference (`tabular-type-inference.ts`) with customizable new-field types (including automatic option generation from full file rows for newly created `single_select`/`multi_select` fields), and one-click "Import as New Table" with full transactional rollback (`purgeTable`) and Base-navigation race guards.
- MCP workflow closure: `jimo_query_records` (and REST `records/query` / `export`) now support querying directly by `viewId` with live schema reconciliation for deleted fields and field-type-compatible `columnSummaries`; added 4 missing MCP tools (`jimo_update_base`, `jimo_delete_base` with explicit `confirm: true`, `jimo_restore_table`, and `jimo_purge_record`) and 2 read-only MCP Resources (`jimotable://workspace/bases` and `jimotable://bases/{baseId}/schema`) under the existing LAN auth boundary.

### Fixed
- Fixed `TableTransferDrawer` column order export gap from `v0.1.3` so exporting with "按当前视图可见列与顺序导出" always passes `visibleFields` in exact view order even when no columns are hidden.
- Aligned tabular importer cell coercion with type inference (`是`/`否` boolean literals and trimmed `date`/`datetime`/`url`/`email` values) and shared a single `ColumnSummaryOp` compatibility table across query compilation, view-backed queries, and renderer formatting.
- Fixed `DataGrid` row checkbox selection in Chromium/Electron by removing `event.preventDefault()` on click, reconciling DOM `checked` state after `Shift+Click`, and moving the record expand button outside the checkbox `<label>`.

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
