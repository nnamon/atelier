<img src="apps/web/public/icon.svg" width="48" height="48" alt="Navuln Atelier">

# Navuln Atelier

An open-source, self-hosted interactive artifact studio purpose-built for **collaborative human + AI agent workflows** in [T3 Code](https://t3.codes) and any MCP-compatible coding harness.

- **Swiss Pure UI:** Pure `#FFFFFF` / `#000000` (Light & Dark), `1px` hairlines, `2px` corners, **100% edge-to-edge full-bleed canvas** across Desktop, T3 Code's embedded side-browser (`?embed=1`), and Phone-Native PWA.
- **Light for one-off shares, powerful for studio work:** Single-file `html`, `markdown` (GFM + KaTeX + Mermaid + explicit **Rendered / Split / Raw** toggle), `svg`, `mermaid`, Keynote-style slide `deck`s, multi-file `react` apps, and `3d` Three.js / `.glb` scenes compiled on-demand via `esbuild`.
- **Multiplayer + Zero-Ceremony Agent Presence:** Simultaneous conflict-free editing via server-hosted **Yjs CRDT** (`y-codemirror.next`) + live presence/follow strip. Agents call simple MCP tools (`create_artifact`, `patch_artifact`, `read_feedback`, `reply_annotation`, `resolve_annotation`) and automatically show up live without clobbering human edits.
- **Universal Annotate & Threaded Comments:** Pin comments to DOM elements, 3D points, slides, or Markdown text selections *without* editing content—humans and agents reply inside threads and resolve/reopen them cleanly.
- **Safe Public Sharing:** Zero-auth local mode by default; flip `ATELIER_MODE=production` + `ATELIER_OWNER_SECRET` for VPS hosting with owner login and strictly opaque-origin sandboxed `/s/:slug` links.

---

## Quick Start (Docker — Recommended)

```bash
docker compose up -d --build
# Studio: http://localhost:4173
# MCP:    http://localhost:4173/mcp
```

All SQLite revisions (`atelier.db`) and uploaded binary assets (`blobs/`) persist in the `atelier_data` Docker volume.

## Local Development (Bun)

```bash
bun install
bun run dev
# API / WS / MCP: http://127.0.0.1:4173
# Vite Web UI:    http://127.0.0.1:5173
```

Build and run unified single-process server:

```bash
bun run build
bun run start
```

## Connecting T3 Code (MCP)

Register Atelier's Streamable HTTP MCP endpoint in T3 Code:

- **URL:** `http://127.0.0.1:4173/mcp` (or `https://atelier.yourdomain.com/mcp` with `Authorization: Bearer <ATELIER_API_KEY>` in production)
- **Stdio fallback:** `bun run mcp`

When viewing an artifact inside T3 Code's side browser, open `/a/<slug>?embed=1` for zero-sidebar, 100%-width canvas ergonomics.

## VPS / Production Deployment

Copy `.env.example` to `.env` and set:

```env
ATELIER_MODE=production
ATELIER_PUBLIC_URL=https://atelier.yourdomain.com
ATELIER_OWNER_SECRET=replace-with-long-random-secret
ATELIER_API_KEY=replace-with-agent-mcp-token
```

Then run `docker compose up -d --build` behind Caddy / Nginx / Tailscale Funnel. Public/unlisted artifacts are served read-only at `/s/:slug` inside an opaque `null`-origin sandbox (`sandbox="allow-scripts allow-forms allow-downloads allow-popups"`, never `allow-same-origin`).

## Agent Skill & API Reference

- **Agent Skill:** [skills/navuln-atelier/SKILL.md](skills/navuln-atelier/SKILL.md) (also pre-installed in `.agents/skills/navuln-atelier/SKILL.md` for project agents)
- **API & Protocol Reference:** [docs/api.md](docs/api.md) (REST, MCP tools, WebSocket Yjs/Awareness protocol, and `window.atelier` Sandbox SDK)
- **Design & Architecture Spec:** [docs/spec.md](docs/spec.md) and [docs/design/](docs/design/)
