# Contributing to JimoTable

Thank you for your interest in contributing to **JimoTable**!

## Prerequisites

- **Node.js** `>= 22.5.0` (built-in `node:sqlite` is required)
- **pnpm** `11.x`

## Local Setup

```bash
pnpm install
pnpm dev        # Electron desktop shell with backend hot-restart
pnpm dev:web    # Standalone LAN web renderer on 127.0.0.1
```

## Engineering Guidelines

Please read [AGENTS.md](./AGENTS.md) and [DESIGN.md](./DESIGN.md) before making changes. Key invariants include:

1. **Built-in `node:sqlite` only** — never add `better-sqlite3` or C++/`node-gyp` native addons.
2. **SQL identifier safety** — dynamic table/column identifiers must go through `src/shared/identifiers/sql-identifier-guard.ts`; always bind user values via `?` parameters.
3. **Design tokens** — never scatter raw hex colors in `.vue` files; use semantic tokens from `src/renderer/src/styles/tokens.css`.
4. **Isolated tests** — automated tests must use temporary directories (`fs.mkdtempSync`) and never touch real user data directories; set `JIMO_BACKGROUND_LAUNCH=1` when launching Electron headlessly.
5. **Domain-specific filenames** — avoid generic names such as `utils.ts` or `helpers.ts`.

## Quality Gate

Before opening a pull request, ensure both checks pass locally:

```bash
pnpm check      # oxlint --deny-warnings + tsc + vue-tsc + vitest run
pnpm run build  # Full main, preload, renderer, backend, web, and CLI bundle
```

## Pull Request Process

1. Keep PRs focused and scoped to a single feature or fix.
2. Add or update unit tests next to the code you modify (`*.test.ts`).
3. Use clear commit messages (Conventional Commits recommended, e.g. `feat(grid): ...`, `fix(sqlite): ...`).
4. Do not commit build outputs (`out/`, `release/`) or local state (`dev/`, `*.jimo.sqlite`).

## Licensing

By contributing to JimoTable, you agree that your contributions will be licensed under the project's **GNU General Public License v3.0 (GPL-3.0)** — see [LICENSE](./LICENSE).
