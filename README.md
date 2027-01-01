<div align="center">

<img src="apps/web/public/icon.svg" width="52" height="52" alt="Navuln Atelier">

# Navuln Atelier

**A self-hosted studio for interactive engineering artifacts — built for humans and coding agents.**

Run multi-file React simulators, 3D WebGL scenes, technical specs, diagrams, and slide decks in one workspace with live Yjs co-editing, spatial comments, word-level revision diffs, and an MCP server.

[![CI](https://github.com/nnamon/atelier/actions/workflows/ci.yml/badge.svg)](https://github.com/nnamon/atelier/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/nnamon/atelier?color=16a34a&label=release)](https://github.com/nnamon/atelier/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-000000.svg)](LICENSE)
[![Runtime: Bun](https://img.shields.io/badge/runtime-Bun-111111.svg)](https://bun.sh)

[Showcase](#showcase) · [Artifact types](#artifact-types) · [Quick start](#quick-start) · [Agents & MCP](#working-with-coding-agents) · [Deployment](#deployment--backups) · [API](docs/api.md)

</div>

<br />

<p align="center">
  <img
    src="docs/screenshots/feature-interactive-sim.png"
    alt="Interactive LSM compaction and SSTable key-range simulator running inside Navuln Atelier with spatial comments"
    width="100%"
  />
</p>

Terminal output is a poor medium for reviewing an architecture spec, poking at a latency model, or inspecting a 3D assembly. Atelier runs locally or on a VPS as a single Bun + SQLite process so you and your coding agents (T3 Code, Claude Code, Codex, Antigravity, or any MCP client) work on the same live artifacts instead of passing static files back and forth.

---

## Showcase

### Technical specs with live agent review

Markdown artifacts render with frontmatter, syntax-highlighted code, KaTeX math, Mermaid diagrams, footnotes, `[[wikilinks]]`, and shared project assets. Pin comments directly to a sentence or block without touching the source; press `E` to switch to Obsidian-style inline editing on the exact line you're reading.

<p align="center">
  <img
    src="docs/screenshots/hero-markdown-studio.png"
    alt="LSM compaction spec with embedded SVG pipeline diagram, threaded comments, and active agent listener"
    width="100%"
  />
</p>

### 3D WebGL CAD & interactive slide decks

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/feature-3d-scene.png" alt="Interactive Three.js CNC heatsink thermal CAD inspector" width="100%" />
      <br />
      <strong>3D WebGL scenes</strong> — Bundle <code>three</code>, <code>@react-three/fiber</code>, and <code>@react-three/drei</code> with custom HUD controls, <code>.glb</code>/texture uploads, spatial pins, and PNG capture.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/feature-keynote-deck.png" alt="Storage engine v2.4 review slide deck with embedded Mermaid diagram and benchmark table" width="100%" />
      <br />
      <strong>Slide decks</strong> — Write slides in Markdown (<code>---</code>) or TSX with embedded diagrams and tables, slide overview grid, slide-level pins, and print-to-PDF support.
    </td>
  </tr>
</table>

### Live split studio with shared project modules

Multi-file React, HTML, and 3D artifacts compile on the fly with `esbuild` inside an opaque-origin sandbox (`Tailwind CSS v4`, `recharts`, `lucide-react`, `d3`, `three`, and persistent `window.atelier.storage` KV). Artifacts in the same project can import shared JSON, TypeScript, and assets directly via `@project/...`.

<p align="center">
  <img
    src="docs/screenshots/studio-react-split.png"
    alt="Split studio editing App.tsx with @project imports alongside the running LSM compaction simulator"
    width="100%"
  />
</p>

### Word-level redline history

Every human save and agent patch writes an immutable SQLite revision (`v1 → vN`). Open **History** to inspect inline insertions and deletions across prose, lists, code, and table cells, compare any two revisions, step between changes with `↑ / ↓`, or restore an earlier snapshot.

<p align="center">
  <img
    src="docs/screenshots/feature-quip-redline.png"
    alt="Inline redline revision diff showing word-level deletions and additions in prose and table cells"
    width="100%"
  />
</p>

### Projects, shared files, and full-text search

Group related specs, simulators, diagrams, and 3D scenes into a project with a shared file store and activity feed. Update a dataset or diagram once and every artifact referencing `@project/...` picks it up.

<p align="center">
  <img
    src="docs/screenshots/studio-project.png"
    alt="Project workspace with a picture of every artifact, shared files, and activity feed"
    width="100%"
  />
</p>

```tsx
// React / 3D — import shared JSON, text, or TypeScript modules from the project
import benchmarks from "@project/data/benchmarks.json";
import { avgWriteAmp } from "@project/lib/stats";
```

```markdown
<!-- Markdown / Decks — embed shared project files and link sibling artifacts -->
![Write and compaction pipeline](@project/diagrams/lsm-tiers.svg)
Interactive numbers live in [[compaction-sim]].
```

Press `⌘K` / `Ctrl K` anywhere to search across titles and full document text, or browse from Home with a picture of every artifact, Stars, Inbox, and a 30-day Trash.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/studio-library.png" alt="Atelier home showing projects and a picture of every artifact" width="100%" />
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/studio-search.png" alt="Command-K full-text search matching across titles and document contents" width="100%" />
    </td>
  </tr>
</table>

### Desktop, harness side-panels, and phones

<table>
  <tr>
    <td width="30%" valign="top">
      <img src="docs/screenshots/studio-mobile-phone.png" alt="Reading an engineering spec on mobile" width="100%" />
    </td>
    <td valign="top">
      Atelier adapts across three layouts without shrinking the desktop UI:
      <ul>
        <li><strong>Desktop:</strong> Full studio with docked comments/history rail, split code editing, and keyboard shortcuts (<code>?</code> for the list).</li>
        <li><strong>Side-browser (<code>?embed=1</code>):</strong> Compact header and overlay drawers sized for narrow agent harness panels.</li>
        <li><strong>Phone / PWA:</strong> Scroll-away chrome, a 5-icon bottom bar, horizontal-scroll tables, pan/pinch diagrams, and 16px inputs so iOS Safari never auto-zooms.</li>
      </ul>
    </td>
  </tr>
</table>

---

## Artifact types

| Kind | Entry file | Notes |
| :--- | :--- | :--- |
| `markdown` | `index.md` | Reading view + 1-tap inline Live Edit (`E`), frontmatter, callouts, footnotes, `[[wikilinks]]`, GFM tables, KaTeX, Mermaid, redline diffs, print to PDF |
| `react` | `App.tsx` | Multi-file TSX/TS bundled by `esbuild`, Tailwind v4, pinned ESM imports (`recharts`, `lucide-react`, `d3`, `framer-motion`), `@project/*` imports, DOM-anchored pins, PNG capture |
| `html` | `index.html` | One page of any number of files, which find each other by name (CSS, scripts, modules, data, images). `localStorage`, copying, downloads, links and Back work as in a browser tab, and `window.atelier.storage` is shared by everyone |
| `deck` | `slides.md` / `Deck.tsx` | Slide decks (`---` Markdown or TSX) with arrow/swipe nav, overview grid, embedded Mermaid/KaTeX, slide pins, and one-slide-per-page print |
| `mermaid` | `index.mmd` | Pan/zoom pure-SVG canvas (`securityLevel: "strict"`), spatial pins, SVG & PNG export |
| `svg` | `index.svg` | DOMPurify-sanitized vector canvas with viewport fit, checkerboard toggle, zoom/pan, and PNG/SVG export |
| `3d` | `Scene.tsx` | `three`, `@react-three/fiber`, `@react-three/drei`, `.glb`/texture assets via `window.atelier.assets.url(...)`, PNG capture |

---

## Quick start

### Docker

```bash
git clone https://github.com/nnamon/atelier.git
cd atelier
docker compose up -d --build
```

- **Studio:** `http://localhost:4173`
- **MCP endpoint:** `http://localhost:4173/mcp`
- **Data:** SQLite (`atelier.db`) and content-addressed blobs live in the `atelier_data` Docker volume. A folder of your Mac or Windows PC works too, but is much slower, and file locks don't work there: another program that opens `atelier.db` while Atelier runs can lose you changes.

### Local development (Bun >= 1.2)

```bash
bun install
bun run dev
# Server / WS / MCP: http://127.0.0.1:4173
# Vite Web UI:       http://127.0.0.1:5173
```

```bash
bun run typecheck && bun test && bun run build && bun run start
```

Both ways read `.env`, if there is one, and keep their data in `./data`.

---

## Working with coding agents

### 1. Register the MCP server

Connect any MCP client to the Streamable HTTP endpoint (or run the HTTP-proxying stdio bridge via `bun run mcp`):

- **Local / Tailscale:** `http://127.0.0.1:4173/mcp`
- **Production VPS:** `https://atelier.yourdomain.com/mcp` with `Authorization: Bearer <ATELIER_API_KEY>`

20 MCP tools cover artifacts, projects, shared files, diffs, threaded annotations, KV, and sharing (`create_artifact`, `update_artifact`, `patch_artifact`, `get_artifact`, `list_artifacts`, `duplicate_artifact`, `delete_artifact`, `undelete_artifact`, `list_projects`, `manage_project`, `project_files`, `restore_revision`, `get_diff`, `read_feedback`, `create_annotation`, `reply_annotation`, `resolve_annotation`, `upload_asset`, `artifact_kv`, `set_share`). Every save validates compilation and flags broken asset references automatically.

### 2. Upload files or folders straight from disk

Instead of streaming large files or base64 images through LLM tokens, agents can push local files or entire directories over HTTP in one request:

```bash
# Publish a local page + images together
curl --fail-with-body -sS -F 'title=Benchmarks' -F 'kind=html' -F 'project=kv-store' \
  -F 'file=@index.html' -F 'file=@chart.webp' \
  http://127.0.0.1:4173/api/artifacts

# Upload a folder of shared assets into a project
curl --fail-with-body -sS -F 'prefix=renders' -F 'file=@./out/frame1.webp' -F 'file=@./out/frame2.webp' \
  http://127.0.0.1:4173/api/projects/chassis-v2/files
```

### 3. Zero-polling agent watchers

Agents can block on a single HTTP request (or SSE stream) and wake up the moment you leave a comment, reply, or click **Send to agent**:

```bash
# One-shot blocking wait (returns JSON with events, open comments, diff, and resume cursor)
curl --fail-with-body -sS "http://127.0.0.1:4173/api/artifacts/<slug>/wait?agent=Agent&timeout=1700"

# Re-arm using the returned cursor
curl --fail-with-body -sS "http://127.0.0.1:4173/api/artifacts/<slug>/wait?after=<cursor>&agent=Agent&timeout=1700"

# Continuous Server-Sent Events stream
curl -N "http://127.0.0.1:4173/api/artifacts/<slug>/events?agent=Agent"
```

### 4. Agent skill & self-hosted docs

The server serves its own up-to-date skill and API reference at `/api/skill` and `/api/docs`. Install the skill from there, and again after an upgrade, so that it fits the version and the address of your server:

```bash
mkdir -p ~/.agents/skills/navuln-atelier
curl -fsS http://127.0.0.1:4173/api/skill -o ~/.agents/skills/navuln-atelier/SKILL.md

# Optional symlinks for Claude Code, Codex, or Antigravity
ln -sfn ~/.agents/skills/navuln-atelier ~/.claude/skills/navuln-atelier
ln -sfn ~/.agents/skills/navuln-atelier ~/.codex/skills/navuln-atelier
mkdir -p ~/.gemini/config/skills
ln -sfn ~/.agents/skills/navuln-atelier ~/.gemini/config/skills/navuln-atelier
```

---

## Deployment & backups

### Tailscale (laptop + phone on your tailnet)

Bind strictly to localhost and your Tailscale IP (never `0.0.0.0` in `local` mode):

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

Safari, and every browser on an iPhone or iPad, runs the scripts of a plain `http` page from another computer several times slower. `tailscale serve --bg 4173` gives you `https`: put `https://<your-host>.ts.net` into both addresses above, and leave out the second `-p`.

### Home network (other computers, phone, tablet)

Atelier only answers on the computer it runs on, because `local` mode has no sign-in: whoever can reach it can read and change everything. To open it to your network, turn the sign-in on in `.env`:

```env
ATELIER_MODE=production
ATELIER_BIND_IP=0.0.0.0
ATELIER_PUBLIC_URL=http://<your-computer>.local:4173
ATELIER_OWNER_SECRET=<what you sign in with>
ATELIER_API_KEY=<what agents send as a Bearer token>
```

Then run `docker compose up -d` and open that address on the other device. Without Docker, set `ATELIER_HOST=0.0.0.0` instead of `ATELIER_BIND_IP`. Plain `http` is not encrypted, so do this only in a network you trust. It is also slower in Safari and on iPhones and iPads.

If Atelier has several addresses, such as one at home and one in your tailnet, put all of them into `ATELIER_ALLOWED_ORIGINS`. Links between artifacts then open at the one somebody is using, whichever they were written with.

### Production VPS

Copy [.env.example](.env.example) to `.env` and enable owner + API authentication behind Caddy, Nginx, or Tailscale Funnel:

```env
ATELIER_MODE=production
ATELIER_PUBLIC_URL=https://atelier.yourdomain.com
ATELIER_OWNER_SECRET=replace-with-long-random-secret
ATELIER_API_KEY=replace-with-agent-mcp-token
```

With Caddy, this is all it needs, `https` included:

```caddyfile
atelier.yourdomain.com {
  reverse_proxy 127.0.0.1:4173
}
```

Nginx has to pass on WebSockets, which live editing uses, and refuses files over 1 MB unless told otherwise:

```nginx
server {
  server_name atelier.yourdomain.com;
  client_max_body_size 80m;

  location / {
    proxy_pass http://127.0.0.1:4173;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

A file can have up to 50 MB. `ATELIER_MAX_ASSET_BYTES` changes that, for example `209715200` for 200 MB. The proxy then has to accept half as much again.

### Security model

- **Opaque-origin sandboxes:** HTML, React, 3D, and TSX Deck artifacts run inside a sandboxed iframe (`origin: null`, no `allow-same-origin`) with strict CSP and nonce-verified `postMessage` bridges.
- **Sanitized native views:** Markdown, decks, KaTeX, Mermaid (`securityLevel: "strict"`, pure SVG), and SVGs are sanitized with `DOMPurify`.
- **Isolated assets & shares:** Binary uploads are served from `/blob/:token/:filename` with `CSP: default-src 'none'; sandbox` and token rotation on private revert. Public `/s/:slug` links expose only `unlisted`/`public` artifacts and the shared files they reference, stripping comments and internal metadata.
- **Only under its own name:** In `local` mode, Atelier answers only when it is opened by an IP address, a name from your own network or tailnet, or an address from its settings. So a website can't have its own name lead to your computer and read your library through your browser (DNS rebinding).
- **No lost edits:** The server confirms every change and reports when it is saved. Until then the tab and the browser keep it, so it survives a restart of the server, a dead connection, a long time offline, and a closed tab. An agent that writes a file from an old copy is refused if that would undo what somebody changed.

### Backups (optional)

Automatic backups are off by default. Enable them with a host folder outside the Docker volume:

```bash
mkdir -p ./backups
sudo chown 1000 ./backups   # Linux only: Atelier runs as this user in its container
ATELIER_BACKUP_PATH=./backups docker compose -f docker-compose.yml -f docker-compose.backups.yml up -d
```

- Snapshots run hourly when data has changed (`ATELIER_BACKUP_INTERVAL_MINUTES`), before schema upgrades, and on demand from the sidebar. Texts and uploads are stored once for all of them, so each takes little room.
- Retention keeps 24 hourly, 14 daily and 8 weekly snapshots, the last 5 made by hand, and the last 3 from before an upgrade. Each snapshot is verified after creation (unencrypted).
- Restore with `scripts/restore.sh` (Docker) or `bun run backup list` / `bun run backup restore <id>` (non-Docker), using the version of Atelier that made the snapshot or a newer one. What was there before is kept under `replaced-<timestamp>/`.
- For off-machine copies (iCloud Drive, Dropbox, rsync), back up to a normal local folder and sync from the host rather than mounting a cloud folder into Docker.

---

## Repository layout

```text
atelier/
├── apps/
│   ├── server/          # Hono REST API, SQLite WAL store, Yjs CollabHub, /wait & SSE, esbuild sandbox, MCP server
│   └── web/             # React 19 + Vite + Tailwind v4 UI, Reading/Live Edit Markdown, Quip redline diffs
├── packages/
│   └── shared/          # Shared Zod schemas, WS/postMessage protocols, inline diff engine
├── skills/
│   └── navuln-atelier/  # Portable agent skill (SKILL.md)
├── scripts/             # Backup and restore helpers
├── docs/
│   ├── api.md           # REST, MCP, WebSocket, /wait & SSE, and window.atelier SDK reference
│   ├── spec.md          # Design & architecture specification
│   └── screenshots/     # Light-mode screenshots
├── Dockerfile
└── docker-compose.yml
```

- [API reference](docs/api.md) · [Architecture spec](docs/spec.md) · [Agent skill](skills/navuln-atelier/SKILL.md) · [Contributing](CONTRIBUTING.md) · [MIT License](LICENSE)
