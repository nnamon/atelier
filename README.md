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

Coding agents are good at producing specs, prototypes, and diagrams. Reviewing them in terminal scrollback or loose local files is the hard part. Atelier gives you and your agents one self-hosted place to work on the same artifact.

| Capability | What you get |
| :--- | :--- |
| **Projects with shared files** | Group related artifacts, and keep the images, data, and code they share in one place. Any artifact in the project can use `@project/data/readings.json`. |
| **A library you can find things in** | Live thumbnails, full-text search across titles and contents, stars, an inbox of open comments, an activity feed, and a 30-day Trash. |
| **Read, then edit in place** | A clean reading view with an outline, heading links, callouts, footnotes, math, and highlighted code. Press `E` to edit, and you stay on the same line. |
| **Redline history** | Word-by-word insertions and deletions inside the document, including tables. Compare any two versions. |
| **Live collaboration** | People and agents edit the same file at once, with presence and cursors. |
| **Comments that stay put** | Pin a thread to a sentence, a button in a running app, a 3D scene, or a slide. |
| **Agents that wake up** | An agent waits on one HTTP request and wakes when you comment, reply, or press **Send to agent**. No polling. |
| **Every screen** | Desktop, a chat side panel (`?embed=1`), and phones. |

---

## Feature Tour

### Projects

A project holds related artifacts and the files they share. Update a shared file once and every artifact that uses it follows.

<p align="center">
  <img src="docs/screenshots/studio-project.png" alt="A project page with artifact thumbnails, shared files, and recent activity" width="100%" />
</p>

Reference shared files by path:

```tsx
import readings from "@project/data/readings.json"; // React and 3D: JSON, text, and TypeScript modules
```

```markdown
![Harbour at dawn](@project/brand/harbour.svg)
See the [[harbour-dashboard]] for live numbers.
```

`[[slug]]` links one artifact to another, and each artifact lists what links back to it.

---

### Library, search, and inbox

Press `⌘K` / `Ctrl K` anywhere to search titles and contents or run a command. Press `?` for all shortcuts. Drop files onto the library to import them.

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/studio-library.png" alt="Library home with projects and recent artifacts" width="100%" /></td>
    <td width="50%" valign="top"><img src="docs/screenshots/studio-search.png" alt="Search palette showing matches inside documents" width="100%" /></td>
  </tr>
</table>

---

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

### On your phone

<table>
  <tr>
    <td width="32%" valign="top"><img src="docs/screenshots/studio-mobile-phone.png" alt="Reading a document on a phone" width="100%" /></td>
    <td valign="top">
      The header scrolls away while you read, and a five-button bar covers reading, annotating, comments, code, and sharing. Tables scroll sideways, diagrams pan and pinch, and inputs never trigger the iOS zoom. Add it to your home screen to use it like an app.
    </td>
  </tr>
</table>

---

## Supported Artifact Types

| Kind | Entry File | Key Capabilities |
| :--- | :--- | :--- |
| `markdown` | `index.md` | Obsidian Reading View + 1-tap Live Edit (`E`), GFM tables, callouts, footnotes, task lists, `[[links]]`, KaTeX math, highlighted code, Mermaid, redline diffs, print to PDF |
| `react` | `App.tsx` | Multi-file TSX/TS bundled via `esbuild`, Tailwind CSS v4, pinned ESM imports (`recharts`, `lucide-react`, `d3`, `framer-motion`), scroll-locked DOM pins, PNG capture |
| `html` | `index.html` | Single- or multi-file HTML/CSS/JS (sibling local CSS/JS auto-inlined inside opaque `srcdoc` sandbox) + persistent `window.atelier.storage` KV |
| `deck` | `slides.md` / `Deck.tsx` | Keynote-style slide decks with arrow/swipe navigation, overview grid, embedded Mermaid/KaTeX, slide-pinned comments, and one page per slide when printed |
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
4. **Atelier wakes the agent immediately** on any human comment, reply, or **Send to agent** click with the structured diff, open threads, and resume `cursor`.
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
- **Persistent Storage:** SQLite (`atelier.db`) + content-addressed blobs (`blobs/`) live in the `atelier_data` Docker volume. [Backups](#backups-optional) are optional.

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

20 MCP tools are included: `create_artifact`, `update_artifact`, `patch_artifact`, `get_artifact`, `list_artifacts`, `duplicate_artifact`, `delete_artifact`, `undelete_artifact`, `list_projects`, `manage_project`, `project_files`, `restore_revision`, `get_diff`, `read_feedback`, `create_annotation`, `reply_annotation`, `resolve_annotation`, `upload_asset`, `artifact_kv`, and `set_share`.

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
# One-shot blocking watch (exits cleanly with JSON on next human comment, reply, or Send to agent click)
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
- **Public Share Isolation:** Unauthenticated `/s/:slug` routes only expose `unlisted`/`public` artifacts, only the shared files they reference, and only the latest version unless you turn on version history for that share. They strip `project`, `threadId`, annotations, and internal metadata.
- **Rollback-Immune CRDT Rooms:** Every hydrated Yjs room enforces a cryptographic `roomEpoch`, rejecting stale/sleeping tab updates and self-healing reconnecting clients cleanly.

---

### Upgrading

The database upgrades itself on first start. Everything lives in the `/data` volume, so back it up first, or turn on backups and Atelier does that before each upgrade.

### Backups (optional)

Backups are off by default. To turn them on with Docker, choose a folder outside the volume:

```bash
mkdir -p ./backups
ATELIER_BACKUP_PATH=./backups docker compose -f docker-compose.yml -f docker-compose.backups.yml up -d
```

With `docker run`, add `-v /path/to/backups:/backups -e ATELIER_BACKUP_DIR=/backups`. Without Docker, set `ATELIER_BACKUP_DIR` to an existing folder. On Linux, the folder must be writable by user ID 1000.

- **When:** hourly if something changed (`ATELIER_BACKUP_INTERVAL_MINUTES`), before each upgrade, and on demand from **Backed up …** in the sidebar, which turns red if a backup fails or the disk is almost full.
- **What:** the whole database plus uploaded files. Each snapshot is read back and checked. They are not encrypted.
- **Kept:** 24 hourly, 14 daily and 8 weekly snapshots, plus the last 3 taken before an upgrade.

To restore the newest snapshot, or a particular one:

```bash
scripts/restore.sh                       # Docker: stops Atelier, restores, starts it again
bun run backup list                      # Without Docker: stop Atelier first
bun run backup restore 20260102T030405678Z
```

The replaced database is moved to `replaced-<time>/` in the data folder, not deleted. `bun run backup verify` checks every snapshot.

A backup on the same disk does not survive losing that disk. To keep a copy in iCloud Drive, Dropbox or similar, back up to an ordinary folder and sync it from the host. Do not mount a cloud folder into Docker Desktop: macOS can hold the mount until you answer a permission prompt, and no other container can start meanwhile.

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
