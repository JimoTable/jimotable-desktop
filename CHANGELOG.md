# Changelog

All notable changes to JimoTable will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
