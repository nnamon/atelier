<div align="center">

<img src="apps/web/public/icon.svg" width="56" height="56" alt="Navuln Atelier">

# Navuln Atelier

**An open-source, self-hosted interactive artifact studio for human + AI agent collaboration.**

Create, co-edit, annotate, version, and share Markdown RFCs, React micro-apps, HTML prototypes, Keynote slide decks, Mermaid/SVG diagrams, and 3D scenes—built for [T3 Code](https://t3.codes), Claude Code, Codex, Antigravity, and any MCP-compatible coding agent.

[![CI](https://github.com/nnamon/atelier/actions/workflows/ci.yml/badge.svg)](https://github.com/nnamon/atelier/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/nnamon/atelier?color=16a34a&label=release)](https://github.com/nnamon/atelier/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-000000.svg)](LICENSE)
[![Runtime: Bun](https://img.shields.io/badge/runtime-Bun-111111.svg)](https://bun.sh)

[Quick Start](#quick-start) · [Connect Agents (MCP & Watchers)](#connecting-coding-agents) · [Tailscale & VPS](#deployment--security) · [API Reference](docs/api.md)

</div>

<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/studio-markdown-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/studio-markdown-light.png" />
    <img alt="Navuln Atelier — Obsidian-style Live Preview Markdown, non-blocking author comment pills, and live agent watcher" src="docs/screenshots/studio-markdown-light.png" width="100%" />
  </picture>
</p>

---

## Why Navuln Atelier?

In local coding-agent harnesses, agents can write files or pop open one-off previews—but there is no persistent, self-hosted canvas where humans and agents truly **collaborate** on rich documents and interactive prototypes without stepping on each other's disk state.

**Navuln Atelier** closes the two-way loop:

- **Obsidian-style Live Preview Markdown:** Edit directly inside Rendered Markdown—headings, formatting, interactive checklists, horizontal-scrolling GFM tables, KaTeX math, and Mermaid diagrams render inline and reveal raw syntax only on the active line, synced live over Yjs CRDT.
- **Google Docs-style Multiplayer & Agent Presence:** Every session gets a distinct color and anonymous persona (e.g. `Anonymous Narwhal`, renameable anytime), live remote carets with legible name flags, one-tap Jump/Follow, and automatic live presence when agents read, patch, or listen via MCP.
- **Zero-Overlap Threaded Comments:** Pin comments to text quotes, DOM elements, slides, or 3D points *without* editing content. Comments appear as translucent quote highlights plus compact end-of-line author pills (`● 1 · Agent +1`), never blocking text.
- **Zero-Polling Agent Watchers (`/wait` & SSE `/events`):** Instead of copying prompts manually or burning tokens polling, agents subscribe to an artifact's blocking `/wait` or SSE `/events` endpoint. The Studio shows **`● Agent listening`** in real time and wakes the agent the instant you comment, reply, or click **Inform Agent**.
- **Rollback-Immune Revision Control:** Every save and agent patch produces an immutable content-addressed SQLite revision (`v1 → vN`) with unified diffs and one-click restore. Cryptographic `roomEpoch` guards make stale/sleeping mobile tabs mathematically incapable of rolling back newer agent work.
- **Swiss Pure Across Every Screen:** Pure `#FFFFFF` / `#000000` (Light & Dark), `1px` hairlines, `2px` corners, distraction-free scroll-away chrome, and full-bleed layouts engineered natively for **Desktop**, **T3 Code Side-Browser (`?embed=1`)**, and **Phone PWA**.

---

## Visual Tour

### Interactive React / TSX Split Studio
Zero-config `esbuild` virtual-FS bundling with live CodeMirror CRDT editing beside an opaque-origin sandboxed canvas (`Tailwind CSS v4`, `lucide-react`, `recharts`, `d3`, `three`, `@react-three/fiber`, and persistent `window.atelier.storage` KV).

<p align="center">
  <img src="docs/screenshots/studio-react-split.png" alt="Navuln Atelier — React TSX Split Mode with live CodeMirror and sandboxed simulator" width="100%" />
</p>

### Phone-Native Mobile & Artifact Library
<table>
  <tr>
    <td width="34%" align="center">
      <img src="docs/screenshots/studio-mobile-phone.png" alt="Navuln Atelier Phone-Native Mobile View" width="100%" />
      <br /><sub><b>Phone-Native PWA</b> — auto-hiding header & 36px bottom bar, horizontal-scroll tables, live avatar stack</sub>
    </td>
    <td width="66%" align="center">
      <img src="docs/screenshots/studio-library.png" alt="Navuln Atelier Artifact Library" width="100%" />
      <br /><sub><b>Artifact Library</b> — filter by project, kind, or search across Markdown, React, Decks, Diagrams & 3D</sub>
    </td>
  </tr>
</table>

---

## Supported Artifact Types

| Kind | Entry File | Capabilities |
| :--- | :--- | :--- |
| `markdown` | `index.md` | Obsidian Live Preview + Split/Raw toggle, GFM tables, KaTeX math, pure-SVG Mermaid diagrams, inline quote highlights & author comment pills |
| `react` | `App.tsx` | Multi-file TypeScript/JSX bundled via `esbuild`, Tailwind CSS v4, pinned ESM imports (`lucide-react`, `recharts`, `d3`, `framer-motion`), PNG capture |
| `html` | `index.html` | Single- or multi-file HTML/CSS/JS (sibling local CSS/JS auto-inlined inside opaque `srcdoc` sandbox) |
| `deck` | `slides.md` / `Deck.tsx` | Keynote-style slide decks (`---` Markdown slides or TSX), arrow/swipe navigation, slide overview grid, slide-pinned comments |
| `mermaid` | `index.mmd` | Interactive pan/zoom canvas, SVG & high-DPI PNG export, spatial annotations |
| `svg` | `index.svg` | Strict DOMPurify-sanitized vector canvas with checkerboard toggle, zoom/pan, and PNG/SVG export |
| `3d` | `Scene.tsx` | `three`, `@react-three/fiber`, `@react-three/drei`, plus binary `.glb`/texture uploads via `window.atelier.assets.url(...)` |

---

## How the Two-Way Loop Works

```mermaid
flowchart LR
  Human["Human<br/>(Desktop · Side-Browser · Phone)"]
  Atelier["Navuln Atelier<br/>(SQLite Revisions · Yjs CRDT · /wait & SSE)"]
  Agent["Coding Agent<br/>(T3 Code · Claude Code · Codex · Antigravity)"]

  Human <-->|"Live Yjs CRDT + Presence + Comments"| Atelier
  Agent -->|"MCP: create_artifact / patch_artifact / reply / resolve"| Atelier
  Atelier -->|"Auto-wake: GET /wait or SSE /events"| Agent
```

1. **Agent creates an artifact** via MCP (`create_artifact`) and shares clickable links (`studioUrl` or `embedUrl` for side-browser).
2. **Agent arms a background watcher** on `/api/artifacts/<slug>/wait` (zero polling, zero idle tokens). The Studio displays **`● Agent listening`**.
3. **Human reads, edits inline, or pins comments** from desktop or phone.
4. **Atelier wakes the agent immediately** on any human comment, reply, or **Inform Agent** click with the structured diff and open comment threads.
5. **Agent applies minimal CRDT patches** (`patch_artifact`), replies in threads (`reply_annotation`), resolves addressed comments (`resolve_annotation`), and re-arms with `&after=<cursor>`.

---

## Quick Start

### Docker (Recommended)

```bash
git clone https://github.com/nnamon/atelier.git
cd atelier
docker compose up -d --build
```

- **Studio:** `http://localhost:4173`
- **MCP Endpoint:** `http://localhost:4173/mcp`
- **Persistent Data:** SQLite (`atelier.db`) + binary blobs (`blobs/`) live in the `atelier_data` Docker volume.

### Local Development (Bun)

Requires [Bun](https://bun.sh) `>= 1.2`.

```bash
bun install
bun run dev
# API / WS / MCP: http://127.0.0.1:4173
# Vite Web UI:    http://127.0.0.1:5173
```

Run the full verification suite or build the single-process production server:

```bash
bun run typecheck
bun test
bun run build
bun run start
```

---

## Connecting Coding Agents

### 1. Register the MCP Server

Atelier exposes a **Streamable HTTP MCP** server at `/mcp` (plus a thin HTTP-proxying stdio adapter via `bun run mcp` so live WebSocket sync and agent presence stay unified):

- **Local / Tailscale:** `http://127.0.0.1:4173/mcp`
- **Production VPS:** `https://atelier.yourdomain.com/mcp` with header `Authorization: Bearer <ATELIER_API_KEY>`

15 MCP tools are provided out of the box: `create_artifact`, `update_artifact`, `patch_artifact`, `get_artifact`, `list_artifacts`, `delete_artifact`, `restore_revision`, `get_diff`, `read_feedback`, `create_annotation`, `reply_annotation`, `resolve_annotation`, `upload_asset`, `artifact_kv`, and `set_share`.

### 2. Install the Agent Skill

Copy or symlink [skills/navuln-atelier/SKILL.md](skills/navuln-atelier/SKILL.md) into your agent's global skills folder so agents automatically know how to create artifacts, format clickable links, and arm `/wait` watchers:

```bash
mkdir -p ~/.agents/skills/navuln-atelier
cp skills/navuln-atelier/SKILL.md ~/.agents/skills/navuln-atelier/SKILL.md

# Optional symlinks for Claude Code / Codex / Antigravity
ln -sfn ~/.agents/skills/navuln-atelier ~/.claude/skills/navuln-atelier
ln -sfn ~/.agents/skills/navuln-atelier ~/.codex/skills/navuln-atelier
mkdir -p ~/.gemini/config/skills
ln -sfn ~/.agents/skills/navuln-atelier ~/.gemini/config/skills/navuln-atelier
```

### 3. Zero-Polling Agent Watcher

Any agent or script can subscribe to live human comments and **Inform Agent** clicks without polling:

```bash
# One-shot blocking watch (exits cleanly with JSON on next human comment, reply, or Inform Agent click)
curl -fsS "http://127.0.0.1:4173/api/artifacts/<slug>/wait?agent=Agent&timeout=600"

# Re-arm using the returned `cursor` so events during edits are never missed
curl -fsS "http://127.0.0.1:4173/api/artifacts/<slug>/wait?after=<cursor>&agent=Agent&timeout=600"

# Or subscribe continuously via Server-Sent Events (SSE)
curl -N "http://127.0.0.1:4173/api/artifacts/<slug>/events?agent=Agent"
```

---

## Deployment & Security

### Tailscale Access (Phone + Laptop on Your Tailnet)

Bind strictly to localhost and your Tailscale IP (never `0.0.0.0` in `local` mode) so your phone can open artifacts directly over MagicDNS:

```bash
docker build -t navuln/atelier:latest .
docker run -d \
  --name navuln-atelier \
  --restart unless-stopped \
  -p 127.0.0.1:4173:4173 \
  -p <YOUR_TAILSCALE_IP>:4173:4173 \
  -e ATELIER_MODE=local \
  -e ATELIER_PUBLIC_URL=http://<your-host>.ts.net:4173 \
  -e ATELIER_ALLOWED_ORIGINS=http://<your-host>.ts.net:4173,http://<YOUR_TAILSCALE_IP>:4173,http://localhost:4173,http://127.0.0.1:4173 \
  -v atelier_data:/data \
  navuln/atelier:latest
```

### Production VPS Deployment

Copy [.env.example](.env.example) to `.env` and configure production auth:

```env
ATELIER_MODE=production
ATELIER_PUBLIC_URL=https://atelier.yourdomain.com
ATELIER_OWNER_SECRET=replace-with-long-random-secret
ATELIER_API_KEY=replace-with-agent-mcp-token
```

Run `docker compose up -d --build` behind Caddy, Nginx, or Tailscale Funnel.

### Security Architecture

- **Opaque-Origin Sandboxing:** All HTML, React, 3D, and TSX Deck artifacts execute inside `sandbox="allow-scripts allow-forms allow-downloads allow-popups"` (`null` origin, never `allow-same-origin`) with strict CSP headers and nonce-verified `postMessage` bridges.
- **Zero Host-Origin XSS:** Markdown, Keynote decks, KaTeX, Mermaid (`securityLevel: "strict"`, pure SVG `htmlLabels: false`), and raw SVGs are sanitized with `DOMPurify`.
- **Sandboxed Binary Assets:** Uploaded `.glb`, images, and files are served from `/blob/:token/:filename` with `CSP: default-src 'none'; sandbox`, attachment headers for SVG/PDF, and automatic token rotation when reverting an artifact to `private`.
- **Public Share Isolation:** Unauthenticated `/s/:slug` routes only expose `unlisted`/`public` artifacts and strip `project`, `threadId`, annotations, and internal metadata.
- **Rollback-Immune CRDT Rooms:** Every hydrated Yjs room enforces a cryptographic `roomEpoch`, rejecting stale or legacy WebSocket updates and self-healing reconnecting clients cleanly.

---

## Documentation & Project Layout

```text
atelier/
├── apps/
│   ├── server/          # Hono REST API, SQLite WAL store, Yjs CollabHub, /wait & SSE events, esbuild sandbox, MCP server
│   └── web/             # React 19 + Vite + Tailwind v4 Swiss Pure UI, Obsidian Live Preview editor
├── packages/
│   └── shared/          # Shared Zod schemas, WebSocket/postMessage protocols, unified diff & prompt formatters
├── skills/
│   └── navuln-atelier/  # Portable agent skill (SKILL.md)
├── docs/
│   ├── api.md           # Complete REST, MCP, WebSocket, /wait & SSE, and window.atelier SDK reference
│   ├── spec.md          # Product design & architecture specification
│   └── screenshots/     # Real captured product screenshots
├── Dockerfile           # Multi-stage non-root (USER bun) container build
└── docker-compose.yml   # Single-command persistent self-hosted stack
```

- **API & Protocol Reference:** [docs/api.md](docs/api.md)
- **Design & Architecture Spec:** [docs/spec.md](docs/spec.md)
- **Agent Skill:** [skills/navuln-atelier/SKILL.md](skills/navuln-atelier/SKILL.md)
- **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md)
- **License:** [MIT](LICENSE) — built under the **Navuln** indie studio umbrella.
