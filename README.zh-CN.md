# JimoTable

> 本地优先的高密度数据表格桌面客户端，内置 MCP Server 与可选局域网（LAN）Web / API 服务。

[English](./README.md) | 简体中文 | [官网](https://jimotable.jimo.studio)

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5.0-339933.svg)](https://nodejs.org/)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/workspace-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/images/workspace-light.png" />
    <img alt="JimoTable 高密度工作台" src="./docs/images/workspace-light.png" width="100%" />
  </picture>
</p>

---

## 项目简介

**JimoTable** 是一款面向个人、本地小团队与 AI 智能体的本地优先结构化数据表格工作台。所有 Base、数据表、强类型字段、视图、记录、附件与回收站均存储在本地单一 SQLite 文件（`.jimo.sqlite`）中——无需账号登录、无云端绑定、零 C++ 原生编译依赖。

### 核心特性

- **本地优先 SQLite 引擎**：完全基于 Node 22 内置 `node:sqlite`（`DatabaseSync`），支持原子事务、乐观并发控制（`_version`）与单文件 `.jimo.sqlite` 备份/恢复。
- **高密度桌面工作台**：多 Base 侧栏、可拖拽三段式检查器、14 种字段类型编辑器、筛选/排序/可折叠分组、回收站以及 `JimoTable Light` / `JimoTable Dark` 双模主题。
- **内置 MCP Server**：同时提供 **stdio** 与 **Streamable HTTP**（`/mcp`）协议，让 AI 编程助手安全读写表结构、查询记录、提交原子 ChangeSet、读写附件及导入导出表格；内置一键检测与注入配置，支持 Claude Code、Codex、Cursor、OpenCode 与 Antigravity。
- **可选局域网协作与 OpenAPI**：默认仅监听 `127.0.0.1:18420`（本机免鉴权）；按需开启 LAN 模式（`0.0.0.0`）后强制校验访问密钥（`Authorization: Bearer` / `X-Jimo-Access-Key`）与可信浏览器 Origin，并提供内置 LAN Web 端与动态 OpenAPI 文档。
- **CSV / XLSX 导入导出**：支持字段映射预览、原子事务批量导入与表格导出。
- **独立命令行工具**：通过 `jimotable` CLI（`serve`、`mcp`、`status`、`version`）可在脱离 Electron 窗口的情况下独立运行后端服务。

---

## 界面预览

### 内置 AI 智能体 MCP 一键接入

自动检测本机已安装的 Claude Code、Codex、Cursor、OpenCode 与 Antigravity，支持一键注入配置并提供 `stdio` / `Streamable HTTP` 手动片段：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/settings-mcp-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/images/settings-mcp.png" />
    <img alt="JimoTable AI 智能体 MCP 一键接入设置" src="./docs/images/settings-mcp.png" width="100%" />
  </picture>
</p>

### 局域网（LAN）浏览器协作界面

按需开启局域网模式后，同网段成员无需安装客户端，直接通过浏览器输入访问口令即可访问完整工作台：

<p align="center">
  <img alt="JimoTable 局域网 Web 工作台" src="./docs/images/lan-web.png" width="100%" />
</p>

---

## 安装与使用

GitHub **Releases** 页面提供三端预构建安装包（Linux `.AppImage`、macOS `.dmg` / `.zip`、Windows `.exe`）及对应的 `SHA256SUMS.txt` 校验清单。

### 关于早期无签名安装包的放行说明

当前开源早期阶段的 CI 产物为**无签名安装包**（尚未配置 Apple 公证与商业 Windows 代码签名证书），系统可能会提示“未知发布者”或拦截，手动放行即可正常使用：

- **Linux（`.AppImage`）**：赋予执行权限后直接运行：
  ```bash
  chmod +x JimoTable-*.AppImage
  ./JimoTable-*.AppImage
  ```
- **macOS（`.dmg` / `.zip`）**：将 `JimoTable.app` 拖入 `/Applications` 后，在终端清除下载隔离属性即可打开：
  ```bash
  xattr -cr /Applications/JimoTable.app
  ```
  或在 **系统设置 → 隐私与安全性** 底部点击 **仍要打开**。
- **Windows（`.exe`）**：如触发 Windows Defender SmartScreen 蓝屏提示，点击 **更多信息 → 仍要运行** 即可正常安装。

---

## 本地开发与构建

### 环境要求

- **Node.js** `>= 22.5.0`（需要内置 `node:sqlite`）
- **pnpm** `11.x`

### 常用命令

```bash
# 安装依赖
pnpm install

# 启动 Electron 开发环境（支持后端热重启）
pnpm dev

# 启动独立 LAN Web 前端开发服（127.0.0.1）
pnpm dev:web

# 运行全量质量门禁（oxlint + tsc + vue-tsc + vitest）
pnpm check

# 构建全量生产产物（main / preload / renderer / backend / web / cli）
pnpm run build
```

### 各平台打包命令

```bash
pnpm run build:unpack  # 本地免安装目录包（用于冒烟测试）
pnpm run build:linux   # Linux AppImage（x64）
pnpm run build:mac     # macOS dmg + zip（Apple Silicon arm64 + Intel x64）
pnpm run build:win     # Windows NSIS 安装包（x64）
```

---

## MCP 与 CLI 用法

### AI 编程客户端接入 MCP

最快捷的方式是在 JimoTable 桌面端的 **设置 → AI 智能体 MCP** 中直接点击 **一键注入**；也可手动粘贴以下配置：

**Streamable HTTP**（桌面端或 `jimotable serve` 运行时推荐）：

```json
{
  "mcpServers": {
    "jimotable": {
      "url": "http://127.0.0.1:18420/mcp"
    }
  }
}
```

**本地 `stdio`**（无需打开桌面窗口，直接读写本地 SQLite 数据目录）：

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

### 独立 CLI 命令

```bash
jimotable serve --port 18420 --data-dir ~/.config/jimotable-desktop
jimotable mcp --data-dir ~/.config/jimotable-desktop
jimotable status
jimotable version
```

---

## 目录架构

```text
src/
├── main/       # Electron 主进程、托盘、IPC、SQLite 引擎、Fastify HTTP/LAN API、MCP Server、utilityProcess 守护
├── preload/    # 最小化强类型 contextBridge 暴露层
├── renderer/   # Vue 3 + Arco Design Vue 桌面与 LAN Web 界面、Pinia 状态管理
├── shared/     # Catalog 类型、Query DSL、RPC 契约、错误码与 CSP 策略唯一真源
└── cli/        # 独立 `jimotable` CLI（serve / mcp / status / version）
```

详细的工程不变量与视觉设计规范请参阅 [AGENTS.md](./AGENTS.md) 和 [DESIGN.md](./DESIGN.md)。

---

## 安全与隐私

- 除非你主动开启 LAN 模式，所有数据仅保存在本机，不会对外发送任何遥测或同步请求。
- 本地 IPC 与 `127.0.0.1` 回环免鉴权；局域网非回环请求默认强制开启访问密钥（常量时间比对）与 Origin 白名单校验。
- MCP 本地文件路径导入/导出仅限本地 `stdio` 与回环请求，严格禁止局域网调用方访问本机文件系统。

如发现安全漏洞，请遵循 [SECURITY.md](./SECURITY.md) 中的私下披露流程。

---

## 常见问题（FAQ）

**JimoTable 与飞书多维表格、Airtable 等云端多维表格有什么区别？**  
JimoTable 坚持彻底的本地优先架构。所有表结构、记录、附件与回收站均保存在本机单一 `.jimo.sqlite` 文件中（基于 Node 22 内置 `node:sqlite`，零 C++ 编译依赖），无需登录账号、无云端依赖；仅在你主动开启 LAN 模式时提供局域网协作。

**AI 编程助手或智能体如何把 JimoTable 当作本地结构化数据底座？**  
JimoTable 内置 **stdio** 与 **Streamable HTTP**（`/mcp`）双协议 MCP Server，并在设置页提供 Claude Code、Codex、Cursor、OpenCode 与 Antigravity 的一键检测与配置注入。AI 智能体可直接在本机安全读写表结构、查询数据、提交原子 ChangeSet 以及导入导出本地 CSV/XLSX 文件。

**除了本地数据表格，如果还需要 AI 智能体直接交付办公文档或企业级 AI 定制怎么办？**  
JimoTable 专注本地优先的结构化数据表格与 MCP 数据底座；如果你需要围绕真实资料干活、直接交付 Word / Excel / PPT / PDF 的桌面 AI Agent 工作台，可了解 [JimoWork](https://jimowork.jimo.studio) 与 [积墨AI（JimoAI）](https://jimo.studio/product/)；如需商业闭源授权、企业私有化部署或定制 AI 智能体开发，可联系 [小火堆 FDE](https://xiaohuodui.cn)。

---

## 产品生态与研发团队

**JimoTable** 由 **小火堆（Xiaohuodui）** 研发并开源，属于 **积墨AI（JimoAI）** 产品体系中的本地优先数据表格底座：

| 产品 / 服务 | 定位说明 | 官网 |
| :--- | :--- | :--- |
| **JimoTable** | 本地优先 SQLite 数据表格桌面客户端，内置 MCP Server 与 LAN API（本仓库，GPL-3.0） | [jimotable.jimo.studio](https://jimotable.jimo.studio) |
| **积墨AI（JimoAI）** | 企业 AI 智能体构建和应用平台 | [jimo.studio/product](https://jimo.studio/product/) |
| **JimoWork** | 桌面 AI Agent 工作台，围绕真实资料干活，交付 Word、Excel、PPT、PDF | [jimowork.jimo.studio](https://jimowork.jimo.studio) |
| **小火堆 FDE** | 企业级 AI 软件定制、智能体（Agent）、RAG 与 FDE 私有化落地服务 | [xiaohuodui.cn](https://xiaohuodui.cn) |

---

## 参与贡献

欢迎提交 Issue 与 Pull Request！提交代码前请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)，并确保 `pnpm check` 100% 通过。

---

## 开源协议与商业授权

Copyright (c) 2026 [小火堆（Xiaohuodui）](https://xiaohuodui.cn).

本项目社区版采用 **GNU General Public License v3.0 (GPL-3.0)** 开源协议，完整条款请参阅 [LICENSE](./LICENSE)。

如需商业闭源二次开发授权、企业私有化部署支持，或基于 JimoTable + MCP 的企业级 AI 智能体定制研发，欢迎访问 [小火堆 FDE](https://xiaohuodui.cn) 联系我们。
