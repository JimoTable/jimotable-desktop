# JimoTable Desktop — Contributor & Agent Engineering Guide (`AGENTS.md`)

This document is the engineering contract for everyone (human or AI agent) changing JimoTable Desktop. Read it before editing code and keep `pnpm check` green.

## 1. What This Project Is

JimoTable Desktop is a local-first, high-density data table desktop app. It manages Bases, tables, fields, views, records, CSV/XLSX import/export and a recycle bin entirely on the local machine, and exposes the same workspace to AI agents through a built-in MCP server and an optional LAN HTTP API.

There is no login, no tenant switching, no quota UI and no cloud dependency. The local SQLite file is the source of truth.

## 2. Architecture Overview

- `src/main/` — Electron main process: window/tray lifecycle, native dialogs, IPC registration, SQLite access, MCP config injection, and the `utilityProcess` backend supervisor.
- `src/preload/` — the typed, minimal `contextBridge` surface exposed to the renderer. Never widen it without a matching `src/shared/` contract.
- `src/renderer/` — Vue 3 + Arco Design Vue UI, Pinia stores, the full-page settings view, and the LAN web entry (`web-index.html`).
- `src/shared/` — the single source of truth for Catalog types, Query DSL v1, Runtime Access Config, error codes, RPC methods and appearance types. Do not invent parallel DTOs in `main` or `renderer`.
- `src/cli/` — the `jimotable` CLI (`serve`, `mcp`, `status`, `version`) that boots the same backend outside Electron.
- `scripts/` — build helpers for the backend entry, CLI bundle and platform icons.

The backend runs in a supervised `utilityProcess` and is reachable from the renderer over IPC; the LAN web build runs through the same backend.

## 3. Hard Invariants & Security Rules

1. **Built-in `node:sqlite` only**
   - Always load SQLite through `process.getBuiltinModule('node:sqlite').DatabaseSync`, wrapped in `src/main/sqlite/sync-database.ts`.
   - Never introduce `better-sqlite3` or any C++/`node-gyp` addon.
   - Clear prepared statement caches before executing `CREATE | ALTER | DROP | VACUUM | ATTACH | DETACH` DDL.
2. **SQL identifier safety**
   - Dynamic physical table and column names (`tbl_<id>`, `col_<id>`) MUST be generated and validated exclusively through `src/shared/identifiers/sql-identifier-guard.ts`.
   - User-provided display names, filter values and record payloads MUST NEVER be interpolated into SQL strings; bind every value through prepared statement parameters (`?`).
3. **Optimistic concurrency & atomicity**
   - Every record mutation (`update`, `softDelete`, `restore`) must enforce `expectedVersion` when provided, increment `_version` atomically, and throw `JimoError('VERSION_CONFLICT', ...)` on mismatch.
   - Batch `ChangeSet` commits and file imports must run inside a single `BEGIN IMMEDIATE ... COMMIT` transaction with full rollback on any row failure.
4. **Zero-auth loopback + safe LAN boundary**
   - Local Electron IPC and `127.0.0.1` loopback requests require no authentication.
   - HTTP listens on `127.0.0.1:18420` by default, with automatic port-conflict fallback at startup. Trusted browser `Origin` checks run on every request. When `lanEnabled: true` (`0.0.0.0`) and `lanAccessKeyEnabled: true` (enabled by default when LAN is turned on), every non-loopback request—except `OPTIONS` preflight requests, `/api/v1/health`, and the key-free static LAN Web shell (`GET`/`HEAD` `/`, `/web-index.html`, and `/assets/*` while `lanEnabled` is on, so the page can load and prompt for the key)—must validate `Authorization: Bearer <lanAccessKey>` or `X-Jimo-Access-Key`. Apart from `OPTIONS` preflight and `/api/v1/health`, every `/api/v1/*` route, every `/mcp` route, and every non-`GET`/`HEAD` request keeps this guard.
5. **Stable technical contracts**
   - Keep the package name `jimotable-desktop`, the CLI bin `jimotable`, the `.jimo.sqlite` file extension, IPC channels under `jimo:*`, the `X-Jimo-Access-Key` header and `appId` (`cn.xiaohuodui.jimotable.desktop`) unchanged. These are compatibility contracts, not branding.

## 4. Code Style & Naming

- **Domain-specific file naming**: never create vague files named `utils.ts`, `helpers.ts`, `common.ts` or `misc.ts`. Name every file after the exact domain concept it owns (for example `query-sql-compiler.ts`, `physical-table-ddl.ts`, `agent-mcp-config-injector.ts`).
- **Concise comments**: explain *why* a non-obvious invariant exists in one line; never narrate *what* obvious code does.
- **Design system**: all Vue UI work MUST follow `DESIGN.md` and `src/renderer/src/styles/tokens.css`. Never scatter raw hex colors in `.vue` files — use semantic tokens or `color-mix()`.
- **Brand wording**: user-facing copy uses `JimoTable` (capital J, capital T). Technical identifiers listed in §3 stay lowercase as specified.

## 5. Testing & Quality Gates

- **Isolated userData in tests and dev**: tests MUST create temporary directories (`fs.mkdtempSync(path.join(os.tmpdir(), 'jimo-test-'))`) and remove them in `afterEach`/`afterAll`. Never touch the real `~/.config/jimotable-desktop` in automated tests.
- **Background launch**: when launching Electron in automated checks, set `JIMO_BACKGROUND_LAUNCH=1` so test windows never steal OS desktop focus.
- **Required gate before completing any task**:
  ```bash
  pnpm check
  ```
  `pnpm check` runs `oxlint --deny-warnings`, the `tsc` node check, the `vue-tsc` web check and `vitest run`. Every task must leave it 100% green with zero lint warnings.
- **Build verification**:
  ```bash
  pnpm run build
  ```
  This type-checks and bundles the menubar shell, backend entry, LAN web build and CLI.

## 6. Contribution Workflow

1. Keep changes scoped and readable; do not commit generated output (`out/`, `release/`) or local machine state (`dev/`, local workspace config, `*.jimo.sqlite`).
2. Add or update tests next to the code they cover (`*.test.ts` beside the module).
3. Run `pnpm check` before asking for review; a red gate blocks merge.
4. Describe behaviour changes and migration notes in the pull request. If a stored setting or file format changes, keep backward compatibility or provide an explicit migration.

## 7. Local Development

```bash
pnpm install
pnpm dev        # Electron dev shell
pnpm dev:web    # LAN web renderer on 127.0.0.1
pnpm check      # lint + typecheck + unit tests
pnpm run build  # full production bundle
```

The desktop shell stores its SQLite database, attachments and logs under Electron's `userData` directory; the CLI accepts `--data-dir` to override it.
