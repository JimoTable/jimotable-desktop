# JimoTable

> Local-first, high-density data table desktop client with a built-in MCP Server and optional LAN Web/API access.

English | [简体中文](./README.zh-CN.md) | [Website](https://jimotable.jimo.studio)

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5.0-339933.svg)](https://nodejs.org/)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/workspace-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/images/workspace-light.png" />
    <img alt="JimoTable Workspace" src="./docs/images/workspace-light.png" width="100%" />
  </picture>
</p>

---

## Overview

**JimoTable** is a local-first structured data workspace designed for individuals, local teams, and AI agents. All Bases, tables, typed fields, views, records, attachments, and recycle bin state live in a single local SQLite database (`.jimo.sqlite`)—with no account login, no cloud lock-in, and zero native C++ addons.

### Key Features

- **Local-First SQLite Engine**: Built exclusively on Node 22's native `node:sqlite` (`DatabaseSync`) with atomic transactions, optimistic concurrency (`_version`), and single-file `.jimo.sqlite` backup/restore.
- **High-Density Workspace**: Multi-Base sidebar, resizable 3-pane inspector, 14 typed field editors, filtering, sorting, collapsible grouping, recycle bin, and Light/Dark themes (`JimoTable Light` / `JimoTable Dark`).
- **Built-in MCP Server**: Exposes Bases, schemas, queries, atomic changesets, attachments, and tabular import/export to AI coding agents over **stdio** and **Streamable HTTP** (`/mcp`), with one-click config detection & injection for Claude Code, Codex, Cursor, OpenCode, and Antigravity.
- **Optional LAN Mode & OpenAPI**: Listens on `127.0.0.1:18420` by default (zero-auth loopback). Enable LAN mode (`0.0.0.0`) on demand with mandatory access-key protection (`Authorization: Bearer` / `X-Jimo-Access-Key`), strict browser origin checks, dynamic OpenAPI documentation, and a built-in LAN Web UI.
- **Tabular Import / Export**: Preview, map, and atomically import/export CSV and XLSX files.
- **Standalone CLI**: Run the same backend headlessly outside Electron via `jimotable` (`serve`, `mcp`, `status`, `version`).

---

## Screenshots

### One-Click AI Agent MCP Setup

Auto-detects installed local AI coding clients (Claude Code, Codex, Cursor, OpenCode, Antigravity) with one-click config injection plus `stdio` and `Streamable HTTP` snippets:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/settings-mcp-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/images/settings-mcp.png" />
    <img alt="JimoTable AI Agent MCP Settings" src="./docs/images/settings-mcp.png" width="100%" />
  </picture>
</p>

### Optional LAN Web Workspace

Enable LAN mode on demand to collaborate from any browser on your local network with access-key protection:

<p align="center">
  <img alt="JimoTable LAN Web Workspace" src="./docs/images/lan-web.png" width="100%" />
</p>

---

## Installation

Pre-built desktop packages (Linux `.AppImage`, macOS `.dmg` / `.zip`, Windows `.exe`) are published on the GitHub **Releases** page with `SHA256SUMS.txt` verification manifests.

### Note on Unsigned Early Releases

Early open-source CI builds are currently **unsigned** (not notarized by Apple or signed with a commercial Authenticode certificate):

- **Linux (`.AppImage`)**: Make executable and run directly:
  ```bash
  chmod +x JimoTable-*.AppImage
  ./JimoTable-*.AppImage
  ```
- **macOS (`.dmg` / `.zip`)**: After dragging `JimoTable.app` into `/Applications`, remove the download quarantine attribute before first launch:
  ```bash
  xattr -cr /Applications/JimoTable.app
  ```
  Or open **System Settings → Privacy & Security** and click **Open Anyway**.
- **Windows (`.exe`)**: If Windows Defender SmartScreen shows an "Unknown publisher" warning, click **More info → Run anyway**.

---

## Quick Start (Development)

### Prerequisites

- **Node.js** `>= 22.5.0` (required for built-in `node:sqlite`)
- **pnpm** `11.x` (managed via `packageManager` / Corepack)

### Commands

```bash
# Install dependencies
pnpm install

# Launch Electron desktop shell in development mode
pnpm dev

# Launch standalone LAN web renderer on 127.0.0.1
pnpm dev:web

# Run the full quality gate (oxlint + tsc + vue-tsc + vitest)
pnpm check

# Build all production bundles (main, preload, renderer, backend, web, cli)
pnpm run build
```

### Platform Packaging

```bash
pnpm run build:unpack  # Unpacked desktop directory for local smoke testing
pnpm run build:linux   # Linux AppImage (x64)
pnpm run build:mac     # macOS dmg + zip (arm64 + x64)
pnpm run build:win     # Windows NSIS installer (x64)
```

---

## MCP & CLI Usage

### Connect an AI Coding Client via MCP

The easiest way is clicking **One-Click Inject** under **Settings → AI Agent MCP** inside JimoTable. You can also configure it manually:

**Streamable HTTP** (while JimoTable desktop or `jimotable serve` is running):

```json
{
  "mcpServers": {
    "jimotable": {
      "url": "http://127.0.0.1:18420/mcp"
    }
  }
}
```

**Local `stdio`** (runs headlessly against your local SQLite data directory):

```json
{
  "mcpServers": {
    "jimotable": {
      "command": "jimotable",
      "args": ["mcp", "--data-dir", "/path/to/jimotable-desktop"]
    }
  }
}
```

### Standalone CLI

```bash
jimotable serve --port 18420 --data-dir ~/.config/jimotable-desktop
jimotable mcp --data-dir ~/.config/jimotable-desktop
jimotable status
jimotable version
```

---

## Architecture

```text
src/
├── main/       # Electron main shell, tray, IPC, SQLite engine, Fastify HTTP/LAN API, MCP server, utilityProcess supervisor
├── preload/    # Minimal typed contextBridge surface
├── renderer/   # Vue 3 + Arco Design Vue UI, Pinia stores, settings, and LAN web entry
├── shared/     # Single source of truth for Catalog types, Query DSL, RPC contracts, errors, and CSP
└── cli/        # Standalone `jimotable` CLI (serve, mcp, status, version)
```

For engineering invariants and design conventions, see [AGENTS.md](./AGENTS.md) and [DESIGN.md](./DESIGN.md).

---

## Security & Privacy

- Data never leaves your machine unless you explicitly enable LAN mode.
- Local IPC and `127.0.0.1` requests require no login; non-loopback LAN requests enforce constant-time access-key verification and reject untrusted browser origins.
- Local file-path MCP import/export is strictly restricted to local stdio and loopback clients—never exposed over LAN.

To report a security vulnerability, please follow [SECURITY.md](./SECURITY.md).

---

## FAQ

**How is JimoTable different from cloud tools like Airtable or Feishu Bitable?**  
JimoTable is strictly local-first. Your entire workspace is stored in a single local `.jimo.sqlite` file powered by Node 22's built-in `node:sqlite`, with zero account login, zero cloud dependency, and instant LAN sharing only when you turn it on.

**How do AI coding agents connect to JimoTable?**  
JimoTable ships with a built-in MCP Server over both **stdio** and **Streamable HTTP** (`/mcp`), plus one-click configuration detection/injection for Claude Code, Codex, Cursor, OpenCode, and Antigravity. Agents can inspect schemas, query records, commit atomic changesets, and import/export local CSV/XLSX files without leaving your machine.

**What if I also need an AI Agent workbench for document deliverables or custom enterprise AI integration?**  
JimoTable focuses on local-first structured tables and MCP data storage. If you need a desktop AI Agent workbench that works with real documents to deliver Word, Excel, PPT, and PDF files, check out [JimoWork](https://jimowork.jimo.studio) and [JimoAI](https://jimo.studio/product/); for private deployment, commercial licensing, or custom enterprise AI agent engineering, see [Xiaohuodui FDE](https://xiaohuodui.cn).

---

## Ecosystem & Maintained By

JimoTable is developed and open-sourced by **Xiaohuodui (小火堆)** as part of the **JimoAI (积墨AI)** product ecosystem:

| Project / Service | Focus | Website |
| :--- | :--- | :--- |
| **JimoTable** | Local-first SQLite data table desktop client with built-in MCP Server & LAN API (this repository, GPL-3.0) | [jimotable.jimo.studio](https://jimotable.jimo.studio) |
| **JimoAI (积墨AI)** | Enterprise AI Agent building and application platform | [jimo.studio/product](https://jimo.studio/product/) |
| **JimoWork** | Desktop AI Agent workbench that works with real documents to deliver Word, Excel, PPT, and PDF files | [jimowork.jimo.studio](https://jimowork.jimo.studio) |
| **Xiaohuodui FDE (小火堆 FDE)** | Enterprise AI software customization, AI Agents, RAG, and Forward Deployed Engineering | [xiaohuodui.cn](https://xiaohuodui.cn) |

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) before opening a pull request, and make sure `pnpm check` passes.

---

## License & Commercial Licensing

Copyright (c) 2026 [Xiaohuodui (小火堆)](https://xiaohuodui.cn).

JimoTable is open-sourced under the **GNU General Public License v3.0 (GPL-3.0)** — see the [LICENSE](./LICENSE) file for full details.

For commercial closed-source licensing, enterprise private deployment, or custom AI Agent & MCP integration services, please reach out via [Xiaohuodui FDE](https://xiaohuodui.cn).
