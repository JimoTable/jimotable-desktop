# Security Policy

## Security Architecture Overview

JimoTable is a local-first desktop application with an optional LAN HTTP/Web server and built-in MCP server. Its core security boundaries are:

- **Electron isolation**: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict Content-Security-Policy (CSP), and allow-listed external URL protocols (`http:`, `https:`, `mailto:`).
- **Loopback vs. LAN boundary**: Local Electron IPC and `127.0.0.1` loopback requests require no login. All browser requests enforce trusted `Origin` validation regardless of route. When LAN mode (`0.0.0.0`) is enabled and `lanAccessKeyEnabled` is on (enabled by default), all non-loopback requests—except `OPTIONS` preflight, `/api/v1/health`, and the static LAN Web shell (`GET`/`HEAD` `/`, `/web-index.html`, `/assets/*` while LAN is enabled, so the frontend can load and prompt for the key)—enforce constant-time access-key authentication (`Authorization: Bearer` or `X-Jimo-Access-Key`). The key-free shell exemption never applies to `/api/v1/*` (except health), `/mcp`, or non-`GET`/`HEAD` requests.
- **MCP local filesystem boundary**: Local file-path tabular import/export is strictly restricted to local `stdio` and loopback MCP clients; LAN callers are rejected.
- **SQL injection defense**: Dynamic physical table/column identifiers are strictly validated via `sql-identifier-guard.ts`, and all user data is bound via prepared statement parameters.

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.1.x` / `main` | Yes |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, please report them privately using **GitHub Security Advisories** (the **Security → Report a vulnerability** button in this repository).

Please include:
- A clear description of the vulnerability and affected component (Electron main/preload, LAN HTTP server, MCP server, SQLite layer, etc.).
- Steps to reproduce or a minimal proof of concept.
- Potential impact and any suggested remediation.

We will acknowledge receipt within 72 hours and work with you on a coordinated fix and disclosure timeline.
