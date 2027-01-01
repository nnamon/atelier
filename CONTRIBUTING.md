# Contributing to Navuln Atelier

Thanks for your interest in contributing to **Navuln Atelier**!

## Development Setup

Requires [Bun](https://bun.sh) `>= 1.2`.

```bash
bun install
bun run dev
# Server (REST / WS / MCP): http://127.0.0.1:4173
# Web UI (Vite HMR):        http://127.0.0.1:5173
```

## Verification Before Opening a PR

All pull requests run CI. Run these locally first:

```bash
bun run typecheck
bun test
bun run build
bunx playwright install   # once
bun run test:browsers     # add `--project firefox` for one browser, `-g "passage"` for some tests
```

The Playwright E2E tests in `e2e/` run the production build across Chromium, Firefox, and WebKit, verifying reading-place preservation, offline/CRDT durability, commenting, and sandbox behavior. Failed runs save traces under `test-results/` (inspect with `bunx playwright show-trace`).

## Architecture Principles

- **Swiss Pure UI:** Pure `#FFFFFF` / `#000000` Light & Dark surfaces, `1px` hairlines, `2px` radii, full-bleed canvases across Desktop, T3 Side-Browser (`?embed=1`), and Phone (`< 520px`).
- **Security First:** Never add `allow-same-origin` to artifact sandboxes, always sanitize untrusted HTML/SVG rendered on the Studio origin with `DOMPurify`, and validate external inputs with Zod schemas in `packages/shared`.
- **Zero-Rollback Collaboration:** Preserve `roomEpoch` guards on Yjs WebSocket updates and keep SQLite revisions immutable.
- **Agent-Friendly Ergonomics:** Keep MCP tools and `/wait` / `/events` subscription endpoints simple, deterministic, and low-token.
