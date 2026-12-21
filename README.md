<div align="center">

<img src="apps/web/public/icon.svg" width="56" height="56" alt="Navuln Atelier">

# Navuln Atelier

**A self-hosted interactive artifact studio for real-time human + AI agent collaboration.**

Create, co-edit, annotate, diff, version, and share **Markdown RFCs**, **React micro-apps**, **HTML prototypes**, **Keynote slide decks**, **Mermaid/SVG diagrams**, and **3D WebGL scenes**—built for [T3 Code](https://t3.codes), Claude Code, Codex, Antigravity, and any MCP-compatible coding agent.

[![CI](https://github.com/nnamon/atelier/actions/workflows/ci.yml/badge.svg)](https://github.com/nnamon/atelier/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/nnamon/atelier?color=16a34a&label=release)](https://github.com/nnamon/atelier/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-000000.svg)](LICENSE)
[![Runtime: Bun](https://img.shields.io/badge/runtime-Bun-111111.svg)](https://bun.sh)

[Feature Tour](#feature-tour) · [Supported Artifacts](#supported-artifact-types) · [Quick Start](#quick-start) · [Connect Agents (MCP & Watchers)](#connecting-coding-agents) · [Tailscale & VPS](#deployment--security) · [API Reference](docs/api.md)

</div>

<br />

<p align="center">
  <img
    src="docs/screenshots/hero-markdown-studio.png"
    alt="Navuln Atelier — Obsidian Reading View, inline Mermaid diagrams, non-blocking author comment pills, live collaborator presence, and active Agent watcher"
    width="100%"
  />
</p>

---

## Why Navuln Atelier?

Coding agents are great at generating specs, prototypes, and visualizations—but reviewing them in terminal scrollback or throwaway local files breaks down fast. **Navuln Atelier** gives humans and agents a persistent, self-hosted studio where both sides work on the same artifact without stepping on each other:

| Capability | What you get |
| :--- | :--- |
| **Obsidian Reading & 1-Tap Live Edit** | Native-DOM Reading View with `0px` scroll drift on 1,000+ line docs, 1-tap Obsidian Live Preview editing (`E`), and **exact reading-place preservation** across `Reading ↔ Live Edit ↔ Raw ↔ Split`. |
| **Quip-Style Redline Revision History** | Full-canvas word-level inline diffs (`del` red strikethrough + `ins` emerald underline) across prose, headings, lists, code blocks, and cell-by-cell tables—with any-to-any revision comparison (`vFrom → vTo`) and `↑ / ↓` hunk jumping. |
| **Multiplayer & Live Agent Presence** | Real-time Yjs CRDT co-editing, color-coded collaborator avatars & inline presence pills, one-tap Jump/Follow, and automatic presence whenever an agent reads, patches, or watches via MCP. |
| **Scroll-Locked Threaded Pins** | Pin threaded comments to text quotes, DOM elements inside React/HTML/3D sandboxes, or Keynote slides—never floating over content or blocking reading. |
| **Zero-Polling Agent Watchers** | Agents arm a blocking `GET /wait` or SSE `/events` watcher (zero idle tokens). The Studio shows **`● Agent listening`** and wakes the agent the instant you comment, reply, or click **Inform Agent**. |
| **Desktop, Side-Browser & Phone Native** | Swiss Pure `#FFFFFF` / `#000000` design with scroll-away GPU overlay chrome, compact `?embed=1` harness header, `16px` mobile inputs (zero iOS Safari auto-zoom), and horizontal-scrolling tables. |

---

## Feature Tour

### Quip-Style Inline Redline Revision History

Every human checkpoint and agent MCP patch creates an immutable content-addressed SQLite revision (`v1 → vN`) protected by cryptographic `roomEpoch` rollback guards. Click any revision in **History** to inspect word-level deletions and additions directly in place—switch between **Redline** (full document) and **Changes only**, compare any two revisions, step through edits with `↑ / ↓`, or restore in one click.

<p align="center">
  <img
    src="docs/screenshots/feature-quip-redline.png"
    alt="Navuln Atelier — Quip-style inline redline revision diff comparing v2 to v3 with word-level deletions and additions"
    width="100%"
  />
</p>

---

### Interactive React / TSX Split Studio & Spatial Pins

Edit multi-file TypeScript/React apps live in CodeMirror CRDT beside an opaque-origin sandboxed canvas bundled on the fly by `esbuild`—with `Tailwind CSS v4`, `lucide-react`, `recharts`, `d3`, `framer-motion`, persistent `window.atelier.storage` KV, and DOM-anchored spatial comment pins that stay locked to elements as you scroll.

<p align="center">
  <img
    src="docs/screenshots/studio-react-split.png"
    alt="Navuln Atelier — Multi-file React Split Studio with live CRDT CodeMirror editor, Recharts simulator, and scroll-locked spatial pin"
    width="100%"
  />
</p>

---

### Interactive 3D WebGL Scenes & Keynote Slide Decks

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/feature-3d-scene.png" alt="Navuln Atelier — Interactive Three.js 3D WebGL artifact" width="100%" />
      <br />
      <strong>Interactive 3D Scenes</strong> — <code>three</code>, <code>@react-three/fiber</code>, and <code>@react-three/drei</code> with singleton ESM pinning, binary <code>.glb</code>/texture uploads, and high-DPI PNG capture.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/feature-keynote-deck.png" alt="Navuln Atelier — Keynote Slide Deck with embedded Mermaid diagram" width="100%" />
      <br />
      <strong>Keynote Slide Decks</strong> — Author slides in Markdown (<code>---</code>) or TSX with keyboard/swipe navigation, slide overview grid, pure-SVG Mermaid diagrams, and slide-pinned feedback.
    </td>
  </tr>
</table>

---

### Phone-Native PWA & Artifact Library

<table>
  <tr>
    <td width="30%" valign="top">
      <img src="docs/screenshots/studio-mobile-phone.png" alt="Navuln Atelier — Phone-native mobile reading view" width="100%" />
      <br />
      <strong>Phone-Native PWA</strong> — Distraction-free scroll-away header &amp; ultra-slim 5-icon bottom bar, 1-tap Reading ↔ Edit toggle, live avatar stack, and zero iOS auto-zoom.
    </td>
    <td width="70%" valign="top">
      <img src="docs/screenshots/studio-library.png" alt="Navuln Atelier — Artifact Library index" width="100%" />
      <br />
      <strong>Artifact Library</strong> — Instant full-text search, kind &amp; project filters, open comment badges, share visibility indicators, and live server version badge.
    </td>
  </tr>
</table>

---

## Supported Artifact Types

| Kind | Entry File | Key Capabilities |
| :--- | :--- | :--- |
| `markdown` | `index.md` | Obsidian Reading View + 1-tap Live Edit (`E`), exact reading-place preservation, GFM tables, KaTeX math, pure-SVG Mermaid, inline presence & Quip redline diffs |
| `react` | `App.tsx` | Multi-file TSX/TS bundled via `esbuild`, Tailwind CSS v4, pinned ESM imports (`recharts`, `lucide-react`, `d3`, `framer-motion`), scroll-locked DOM pins, PNG capture |
| `html` | `index.html` | Single- or multi-file HTML/CSS/JS (sibling local CSS/JS auto-inlined inside opaque `srcdoc` sandbox) + persistent `window.atelier.storage` KV |
| `deck` | `slides.md` / `Deck.tsx` | Keynote-style slide decks with arrow/swipe navigation, overview grid, embedded Mermaid/KaTeX, and slide-pinned comments |
| `mermaid` | `index.mmd` | Pure-SVG pan/zoom canvas (`securityLevel: "strict"`), spatial pins, SVG & PNG export |
| `svg` | `index.svg` | DOMPurify-sanitized vector canvas with mobile viewport auto-fit, checkerboard toggle, zoom/pan, and PNG/SVG export |
| `3d` | `Scene.tsx` | `three`, `@react-three/fiber`, `@react-three/drei`, plus binary `.glb`/texture assets via `window.atelier.assets.url(...)` |

---

## How the Two-Way Loop Works

```mermaid
flowchart LR
  Human["Human<br/>(Desktop · Side-Browser · Phone)"]
  Atelier["Navuln Atelier<br/>(SQLite WAL · Yjs CRDT · /wait & SSE)"]
  Agent["Coding Agent<br/>(T3 Code · Claude Code · Codex · Antigravity)"]

  Human <-->|"Live Yjs CRDT + Presence + Pins"| Atelier
  Agent -->|"MCP: create / patch / reply / resolve"| Atelier
  Atelier -->|"Zero-polling wakeup: GET /wait or SSE"| Agent
```

1. **Agent publishes an artifact** over MCP (`create_artifact`) and shares clickable Studio or `?embed=1` side-browser links.
2. **Agent arms a zero-polling background watcher** on `/api/artifacts/<slug>/wait`. The Studio displays **`● Agent listening`**.
3. **Human reads, edits inline, inspects Quip redlines, or pins comments** from desktop, side-browser, or phone.
4. **Atelier wakes the agent immediately** on any human comment, reply, or **Inform Agent** click with the structured diff, open threads, and resume `cursor`.
5. **Agent applies minimal CRDT patches** (`patch_artifact`), replies (`reply_annotation`), resolves threads (`resolve_annotation`), and re-arms with `&after=<cursor>`.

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
- **Persistent Storage:** SQLite (`atelier.db`) + content-addressed blobs (`blobs/`) live in the `atelier_data` Docker volume.

### Local Development (Bun)

Requires [Bun](https://bun.sh) `>= 1.2`.

```bash
bun install
bun run dev
# API / WS / MCP: http://127.0.0.1:4173
# Vite Web UI:    http://127.0.0.1:5173
```

Run verification checks or build the single-process production server:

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

15 MCP tools are included out of the box: `create_artifact`, `update_artifact`, `patch_artifact`, `get_artifact`, `list_artifacts`, `delete_artifact`, `restore_revision`, `get_diff`, `read_feedback`, `create_annotation`, `reply_annotation`, `resolve_annotation`, `upload_asset`, `artifact_kv`, and `set_share`.

### 2. Install the Portable Agent Skill

Install [skills/navuln-atelier/SKILL.md](skills/navuln-atelier/SKILL.md) so agents know how to publish rich artifacts, format clickable links, and arm zero-polling `/wait` watchers:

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

```bash
# One-shot blocking watch (exits cleanly with JSON on next human comment, reply, or Inform Agent click)
curl -fsS "http://127.0.0.1:4173/api/artifacts/<slug>/wait?agent=Agent&timeout=600"

# Re-arm with returned `cursor` so events during edits are never missed
curl -fsS "http://127.0.0.1:4173/api/artifacts/<slug>/wait?after=<cursor>&agent=Agent&timeout=600"

# Or subscribe continuously via Server-Sent Events (SSE)
curl -N "http://127.0.0.1:4173/api/artifacts/<slug>/events?agent=Agent"
```

---

## Deployment & Security

### Tailscale Access (Phone + Laptop on Your Tailnet)

Bind strictly to localhost and your Tailscale IP (never `0.0.0.0` in `local` mode) so your phone can open artifacts over MagicDNS:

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

Copy [.env.example](.env.example) to `.env` and configure production authentication:

```env
ATELIER_MODE=production
ATELIER_PUBLIC_URL=https://atelier.yourdomain.com
ATELIER_OWNER_SECRET=replace-with-long-random-secret
ATELIER_API_KEY=replace-with-agent-mcp-token
```

Run `docker compose up -d --build` behind Caddy, Nginx, or Tailscale Funnel.

### Security Architecture

- **Opaque-Origin Sandboxing:** All HTML, React, 3D, and TSX Deck artifacts execute inside `sandbox="allow-scripts allow-forms allow-downloads allow-popups"` (`null` origin, never `allow-same-origin`) with strict CSP headers and nonce-verified `postMessage` bridges.
- **Zero Host-Origin XSS:** Markdown, Keynote decks, KaTeX, Mermaid (`securityLevel: "strict"`, pure SVG `htmlLabels: false`), and SVGs are sanitized with `DOMPurify`.
- **Sandboxed Binary Assets:** Uploaded `.glb`, images, and files are served from `/blob/:token/:filename` with `CSP: default-src 'none'; sandbox`, attachment headers for SVG/PDF, and automatic token rotation when reverting an artifact to `private`.
- **Public Share Isolation:** Unauthenticated `/s/:slug` routes only expose `unlisted`/`public` artifacts and strip `project`, `threadId`, annotations, and internal metadata.
- **Rollback-Immune CRDT Rooms:** Every hydrated Yjs room enforces a cryptographic `roomEpoch`, rejecting stale/sleeping tab updates and self-healing reconnecting clients cleanly.

---

## Documentation & Repository Layout

```text
atelier/
├── apps/
│   ├── server/          # Hono REST API, SQLite WAL store, Yjs CollabHub, /wait & SSE events, esbuild sandbox, MCP server
│   └── web/             # React 19 + Vite + Tailwind v4 Swiss Pure UI, Obsidian Reading/Edit & Quip Redline Diff viewer
├── packages/
│   └── shared/          # Shared Zod schemas, WS/postMessage protocols, word-level inline diff & prompt formatters
├── skills/
│   └── navuln-atelier/  # Portable agent skill (SKILL.md)
├── docs/
│   ├── api.md           # Complete REST, MCP, WebSocket, /wait & SSE, and window.atelier SDK reference
│   ├── spec.md          # Product design & architecture specification
│   └── screenshots/     # Light-mode product screenshots
├── Dockerfile           # Multi-stage non-root (USER bun) container build
└── docker-compose.yml   # Single-command persistent self-hosted stack
```

- **API & Protocol Reference:** [docs/api.md](docs/api.md)
- **Design & Architecture Spec:** [docs/spec.md](docs/spec.md)
- **Agent Skill:** [skills/navuln-atelier/SKILL.md](skills/navuln-atelier/SKILL.md)
- **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md)
- **License:** [MIT](LICENSE) — built under the **Navuln** indie studio umbrella.
