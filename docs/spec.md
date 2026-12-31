# Navuln Atelier — Design & Architecture Specification

> **Product:** Navuln Atelier (`nnamon/atelier`)  
> **Posture:** Open-source, self-hosted interactive artifact studio for collaborative human + AI agent workflows (purpose-built for T3 Code and MCP-compatible harnesses).  
> **Visual Identity:** **Swiss Pure** — pure `#FFFFFF` / `#000000` Light & Dark modes, 1px hairline structure, 2px architectural geometry, zero decorative chrome. The artifact owns the color.

---

## 1. Product Goals & Design Principles

1. **Instant for one-off shares, capable for rich studio work.**  
   A single HTML snippet, diagram, or Markdown spec renders in milliseconds with zero bloat. When an agent builds a multi-file React presentation deck or an interactive Three.js 3D scene with `.glb` models, Atelier seamlessly bundles and serves it in the same studio.
2. **True two-way multiplayer collaboration (humans + agents together).**  
   Artifacts are living collaborative workspaces, not write-only previews. Multiple humans and AI agents can inspect and edit the same artifact simultaneously—seeing live cursors, what everyone is looking at, and streaming CRDT edits—while agents stay on dead-simple MCP tools with zero CRDT/sync ceremony. Humans pin spatial/text annotations directly on rendered output, push feedback back to T3 Code threads, or copy structured prompts in one tap.
3. **Native across Desktop, Phone, and Agent Side-Browsers.**  
   Designed deliberately for three distinct viewports—wide desktop studios, narrow embedded side-browsers inside coding harnesses like T3 Code (`360–820px`), and touch-first phones (iOS/Android PWA over Tailscale or VPS)—never a cramped, shrunk-down desktop layout.
4. **Self-contained server with native revision control.**  
   One container, one SQLite database (WAL mode), and one content-addressed asset store. Every agent update and human edit creates an immutable, diffable revision (`v1 → v2 → v3`) without external git-sync fragility.
5. **Zero-friction local speed, safe VPS public sharing.**  
   Runs locally with zero login friction alongside T3 Code, and promotes to a public VPS via a single environment toggle (`ATELIER_MODE=production`) with owner auth, unlisted/public `/s/:slug` links, and strict opaque-origin iframe sandboxing ("no vulns").
6. **Well-architected for agentic development.**  
   Strict TypeScript end-to-end with a single shared schema/contract package (`packages/shared`). Compiler + Zod boundaries prevent drift; a compact, high-signal integration test suite verifies real invariants instead of bloated mocked unit tests.

---

## 2. Visual System — Swiss Pure

> **Visual Reference:**  
> ![Navuln Atelier — Swiss Pure Reference](design/swiss-pure-sample.png)  
> Interactive HTML specimen (Desktop, T3 Side-Browser, Phone, Light & Dark): [`docs/design/swiss-pure-spec.html`](design/swiss-pure-spec.html)

### 2.1 Core Philosophy
**Swiss Pure** is an achromatic, precision-engineered studio frame inspired by Swiss typographic grids and industrial instrumentation (Braun, Teenage Engineering, Linear). The studio chrome is strictly black, white, and neutral gray—completely stepping back so the artifact (3D models, interactive slides, visualizations, React apps) owns all color and visual energy.

### 2.2 Color Tokens (Strictly Achromatic + Semantic Signal)

| Token | Light Mode | Dark Mode | Usage |
| :--- | :--- | :--- | :--- |
| `--bg` | `#FFFFFF` | `#000000` | Pure primary canvas & chrome surface (zero tint, zero cream/brown) |
| `--bg-subtle` | `#F4F4F5` | `#121212` | Segmented control wells, code blocks, subtle hover fill |
| `--bg-elevated` | `#FFFFFF` | `#0A0A0A` | Slide-over drawers, bottom sheets, popovers |
| `--fg` | `#000000` | `#FFFFFF` | Primary text, icons, high-contrast solid CTA fill |
| `--fg-muted` | `#666666` | `#888888` | Secondary labels, timestamps, DOM selectors, inactive tabs |
| `--border` | `#E5E5E5` | `#242424` | Structural `1px` hairlines dividing major regions |
| `--border-subtle` | `#EFEFEF` | `#181818` | Internal row separators inside lists & inspector rails |
| `--accent` | `#000000` | `#FFFFFF` | Primary action buttons, active pin badges, active segmented states |
| `--accent-fg` | `#FFFFFF` | `#000000` | Inverted text/icon on `--accent` |
| `--status-live` | `#16A34A` | `#22C55E` | The **only** ambient color: live WebSocket/MCP dot & `+added` diff lines |
| `--status-danger` | `#DC2626` | `#EF4444` | Destructive actions, runtime errors, `-removed` diff lines |
| `--status-warn` | `#D97706` | `#F59E0B` | Stale/unsaved draft warning only |
| `--radius` | `2px` | `2px` | Sharp architectural corners everywhere (circles reserved exclusively for `6px` status dots and numbered pin markers) |

### 2.3 Typography, Spacing & Hairline Grammar
- **Typefaces:**
  - **Sans:** `Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif` — clean, geometric, zero decorative serifs.
  - **Mono:** `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace` with `font-variant-numeric: tabular-nums` for revision IDs (`v4`), diff counts (`+14 -3`), DOM selectors (`#mesh-core`), and byte sizes.
- **Type Scale:**
  - Artifact / Page Title: `18px–20px`, `font-weight: 650`, `letter-spacing: -0.025em`, `line-height: 1.2`.
  - Section / Rail Heading: `11px`, `font-weight: 600`, `color: var(--fg-muted)`.
  - Primary UI / Body: `12.5px–13px`, `line-height: 1.45`.
  - Metadata / Code / Pills: `10.5px–11px` monospace.
- **Grid & Hairlines:**
  - `4px` base spacing rhythm (`4 / 8 / 12 / 16 / 24px`).
  - Hierarchy is established through **`1px solid var(--border)` structural hairlines**, generous negative space, and stark type contrast—never nested cards, glass gradients, or heavy drop shadows.
  - Primary button = solid inverted monochrome (`#000` bg / `#FFF` text in Light; `#FFF` bg / `#000` text in Dark). Secondary button = `1px solid var(--border)` transparent fill.

### 2.4 Swiss Pure Guardrails (Do / Don't)
- **Do:** Render the artifact canvas **100% edge-to-edge (`padding: 0`, `margin: 0`)**—flush from hairline to hairline across Desktop, T3 Side-Browser, Phone, and Public Share with zero dead margins or wrapper borders.
- **Do:** Use `1px` edge-to-edge hairlines to separate the top bar, stage, and collapsible inspector rail.
- **Do:** Reserve color strictly for functional signals (green = synced/added, red = error/removed) and the user's artifact content.
- **Don't:** Add wasteful padding/gutters around the artifact stage, warm beige/brown tints, decorative dot-grid backgrounds, pill-shaped buttons, blurred rainbow glows, or boxed cards-inside-cards.

### 2.5 Three-Form-Factor Adaptive Layouts

#### 1. Desktop Studio (`>= 1024px`)
```text
┌──────────────────────────────────────────────────────────────────────┐
│ [A] Atelier / chassis-3d-deck  [Canvas|Split|Code] [●T3][AM] v4 Share│ 42px hairline bar
├────────────────────────────────────────────────────┬─────────────────┤
│                                                    │ Review · 2 live │
│                                                    │ ● Agent viewing │
│                                                    │ ─────────────── │
│            FULL-BLEED ARTIFACT STAGE               │ ① Core Cutaway  │
│      (live pointers + opaque-origin sandbox)       │ Add explode…    │
│                                                    │ ─────────────── │
│                                                    │ Direct edits +1 │
│                                                    │ [Send to T3   ] │
│                                                    │ [Copy Prompt  ] │
└────────────────────────────────────────────────────┴─────────────────┘
```
- Collapsible docked right rail (`320px`, toggleable via `R`), resizable Split view (`Canvas | Split | Code`), full keyboard shortcuts (`A` annotate, `C` code, `R` review, `⌘S` save, `Esc` cancel).

#### 2. Embedded Side-Browser (`520px – 1023px`, or `?embed=1` in T3 Code)
```text
┌─────────────────────────────────────────────┐
│ [A] chassis-3d-deck v4  [Pin][Review 1][⋯]  │ 38px compact bar
├─────────────────────────────────────────────┤
│                                             │
│         100% WIDTH ARTIFACT STAGE           │
│     (no permanent sidebar beside chat)      │
│                                             │
├─────────────────────────────────────────────┤
│ ① Add explode toggle…          [Send to T3] │ optional slim sheet
└─────────────────────────────────────────────┘
```
- **Zero permanent sidebar** so artifacts never get squished when opened in T3 Code's side browser next to chat.
- Review, Code, Revisions, Assets, and KV open as crisp `1px`-bordered overlay drawers over the stage.
- Honors `?embed=1` and `?theme=dark|light` hints automatically.

#### 3. Phone-Native PWA (`< 520px`, iOS / Android)
```text
┌────────────────────────────┐
│ ← chassis-3d v4          ● │ 44px safe-area top bar
├────────────────────────────┤
│                            │
│    TOUCH-FIRST CANVAS      │
│  (100dvh, pinch/3D safe)   │
│                            │
├────────────────────────────┤
│ 1 pin · +1      [Send T3]  │ contextual action strip
├─────┬─────┬────┬─────┬─────┤
│Canv │ Pin │Rev │Code │Share│ 52px thumb-zone bar (≥44px targets)
└─────┴─────┴────┴─────┴─────┘
```
- Uses `100dvh`, `env(safe-area-inset-top/bottom)`, `>= 44×44px` touch targets, and zero accidental horizontal scroll.
- Explicit `Pin` mode prevents accidental pins while orbiting 3D scenes, swiping slides, or panning diagrams; tapping an element opens a clean bottom-sheet composer.
- Ships with `manifest.webmanifest` + Apple mobile web-app meta tags for true home-screen PWA feel over Tailscale or VPS.

#### 4. Library (`/`) & Public Share (`/s/:slug`)
- **Library (`/`):** Sidebar of projects with Home, All artifacts, Inbox, Starred, and Trash. Artifacts show as cards with a stored picture, or as compact rows. `⌘K` searches titles and contents. On phones and side-browsers the sidebar becomes a drawer.
- **Project (`/p/:slug`):** Its artifacts, its shared files (`@project/<path>`), and recent activity.
- **Public Share (`/s/:slug`):** Edge-to-edge full-viewport artifact stage across all devices with a whisper-quiet floating top-right control (`Fullscreen`, optional `Source`, `Export`) that never obstructs touch controls, slides, or 3D cameras.

#### 5. Tabs left open during an upgrade
A tab asks for files of its own version, which are gone after an upgrade. Instead of showing an error it reloads itself, at the address the person was going to. It does so at most once per version, so a page that keeps failing shows its error.

---

## 3. Artifact Types, Runtime & Bundling

Every artifact is modeled uniformly as a **typed file tree** (single file for quick shares, multiple files for micro-apps) with a primary `kind`:

| `kind` | Entry File(s) | Execution / Rendering Pipeline |
| :--- | :--- | :--- |
| `html` | `index.html` (+ optional CSS/JS/assets) | Direct HTML document rendered in sandboxed iframe with injected Atelier bridge. |
| `react` | `App.tsx` (+ optional sibling `.tsx/.ts/.css/.json` files) | On-demand server-side `esbuild` virtual-FS bundle (<50ms cached by revision hash) + React 19 runtime + Tailwind CSS. |
| `markdown` | `index.md` | Live-rendered GFM Markdown + KaTeX math + syntax-highlighted code blocks + embedded Mermaid blocks, with an explicit **Rendered / Split / Raw** toggle on all viewports & text-selection annotations. |
| `svg` | `index.svg` | Clean pan/zoom vector canvas with background checkerboard toggle, DOM element inspection/pinning, and SVG/PNG export. |
| `mermaid` | `index.mmd` | Live Mermaid diagram renderer with pan/zoom, theme-aware light/dark sync, and SVG/PNG export. |
| `deck` | `deck.tsx` or `slides.md` | Keynote-inspired full-bleed presentation runtime with keyboard/swipe slide navigation, slide counter, overview strip, and fullscreen presenter mode. |
| `3d` | `Scene.tsx` (+ `.glb`/`.gltf`/textures) | Same `esbuild` React/ESM pipeline with zero-config `three`, `@react-three/fiber`, `@react-three/drei` import resolution + direct asset URL mounting. |

### Dependency Resolution Strategy
- **Lightweight Core (built-in / bundled):** `react`, `react-dom`, `lucide-react`, Tailwind CSS utility runtime, `mermaid`, `katex`. Instant load with zero external round-trips for everyday artifacts.
- **On-Demand ESM Imports:** Any bare module specifier outside the built-in core (e.g. `three`, `@react-three/fiber`, `@react-three/drei`, `recharts`, `d3`, `framer-motion`, `canvas-confetti`) is rewritten cleanly by `esbuild` / browser `<script type="importmap">` to version-pinned `https://esm.sh/...` ESM modules.
- **Bundle Caching:** Compiled bundles are cached in-memory (LRU) keyed by `(artifactId, revisionId)`, making repeat loads and public shares sub-millisecond.

### Sandboxed Runtime & `window.atelier` Bridge
Security is first-class:
- **Opaque-origin isolation:** Artifact iframes render via `srcdoc` with `sandbox="allow-scripts allow-forms allow-downloads allow-popups allow-popups-to-escape-sandbox allow-modals allow-pointer-lock"` — **explicitly omitting `allow-same-origin`**. Untrusted artifact JS gets a `null` origin and cannot access studio cookies, owner APIs, localStorage, or parent DOM, while links opened in new tabs escape the sandbox cleanly.
- **Strict CSP:** Configurable `<meta http-equiv="Content-Security-Policy">` limiting scripts/styles/frames/connections to allowed ESM CDNs, `data:`/`blob:`, and Atelier's own asset origin. Images, audio and video may come from any `https:` site.
- **Pages behave as in a tab of their own:** A script that runs before the page (`frame.client.js`) stands in for what an opaque origin takes away: `localStorage`, `sessionStorage` and cookies per artifact, kept in the reader's browser by the studio; copying over plain `http`; links, forms, `#parts` and Back; `location.reload()`. The page always starts below the studio's bar, and a new version takes over without an empty moment and in the same place.
- **Files next to the page:** There is no folder a browser could look in, so `page.ts` puts what the HTML and CSS name in place as `data:` URIs, and bundles module scripts with what they import. `files.client.js` answers what the page asks for as it runs. The elements stay as they were written, so `defer`, `onload` and the like keep their meaning, and a downloaded copy needs nothing else.
- **Typed `postMessage` Bridge (`window.atelier`):** Authenticated with a per-mount random channel nonce between iframe and host:
  - `atelier.storage.get(key)` / `set(key, value)` / `delete(key)` / `list()` — Artifact-scoped KV persistence backed by SQLite, shared by everyone in the studio. The studio sends one change of an entry at a time and only the newest that waits, so the last value stays; without a connection it tries again. `onChange(listener)` hears of what others change. Visitors of `/s/:slug` have their own in their browser.
  - `atelier.assets.url(name)` — Resolves uploaded asset filenames (e.g. `enclosure.glb`) to CORS-enabled `/assets/:token/:name` URLs usable by Three.js `GLTFLoader`, `<img>`, `<audio>`, or `fetch()`.
  - `atelier.theme` & `atelier.onThemeChange(cb)` — Keeps artifacts synced with Light/Dark mode.
  - **Annotation Overlay Script (injected only in Studio mode):** Lightweight, non-invasive hover highlighter & click-to-pin capture that sends `{ selector, tagName, textQuote, bboxPct, viewport }` back to the parent frame—never alters artifact state or ships on public shares.
  - **Runtime Error Capture:** Forwards uncaught exceptions / `console.error` to a clean Swiss error bar in the Studio with a one-click **"Send error to agent"** action.

### Library Pictures
A library page never runs an artifact, however many cards it has. Cards show a picture (960 × 600, WebP or JPEG) stored per artifact and theme:
- **Who takes it:** The browser of whoever opens the latest saved version, when there is no current picture. The page waits until it has loaded, has stopped moving and is not being used, copies what is on screen into a self-contained SVG, draws that on a canvas, and sends the result to its host. The page itself is not changed, and the work is split up so it keeps responding. Diagrams are drawn by the studio directly.
- **Loading screens:** A visible element named or labelled as a loader, a large canvas with nothing on it, a page that never comes to rest, or one with little to see makes the picture a *draft*. A draft is shown, but the page is looked at again for up to 40 seconds, and on later visits, until one is certain. A plain loading screen is not stored at all while there is time to look again.
- **What it cannot show:** Pages inside the page (`<iframe>`), which no script may read.
- **When it is replaced:** By one of a newer version, by one that is more certain, or when a file the page uses has changed since. A phone-sized window only fills an empty card. Visitors of share links never send one.
- **Without one:** Markdown shows its opening as a miniature page, anything else its type. Agents can store a picture themselves with `PUT /api/artifacts/:id/preview`.

### Exports
- **Standalone HTML (`.html`):** Self-contained single-file export (inlined bundle/styles + embedded small assets) that opens offline in any browser.
- **Source Archive (`.zip`):** Complete multi-file source tree + uploaded assets + `README.md`.
- **Raw / Vector / Raster:** `.md`, `.svg`, and high-DPI `.png` capture (from WebGL/Canvas/SVG/DOM).

---

## 4. Two-Way Human ↔ Agent Collaboration

### 4.1 Agent → Atelier (MCP Server + REST API + Live WebSocket)
Exposed on the same server:
- **Streamable HTTP MCP endpoint:** `POST/GET /mcp` (direct registration in T3 Code via `t3_mcp_server_update`, works locally and remotely on VPS with Bearer auth).
- **Optional stdio bridge CLI (`atelier-mcp`):** Thin stdio-to-HTTP proxy for local MCP clients that only speak stdio.
- **Live Sync:** Every mutation broadcasts typed events over WebSocket (`/ws`) so open desktop and mobile tabs hot-update instantaneously while preserving interactive state where possible.
- **Many open tabs:** The studio never holds an HTTP request open. Over plain HTTP a browser allows 6 connections per site for all its tabs together, so live updates use WebSockets, which have a limit of their own.

**MCP Tool Surface:**
| Tool | Purpose |
| :--- | :--- |
| `create_artifact` | Create a single-file or multi-file artifact (`title`, `kind`, `files`, optional `project`, `threadId`, `tags`, `visibility`, `message`). Returns `id`, `slug`, `studioUrl`, `shareUrl`, `revision`. |
| `update_artifact` | Upsert/delete files in an artifact, creating an immutable `agent` revision (`vN`) with optional revision `message`. |
| `patch_artifact` | Apply targeted search/replace edits to a specific file (low token overhead for large React/3D/deck files). |
| `get_artifact` | Read metadata, file tree, file contents (latest or pinned revision), assets, and share status. |
| `list_artifacts` | List/search artifacts filtered by `project`, `threadId`, `kind`, or query string. |
| `duplicate_artifact` | Copy an artifact into a new private one. |
| `delete_artifact` | Move an artifact to Trash for 30 days. |
| `list_projects` / `manage_project` | List, create, rename, and describe projects. |
| `project_files` | Manage files shared by every artifact in a project. |
| `get_diff` | Return unified diff between any two revisions (defaults to what people changed since the latest `agent` revision). |
| `read_feedback` | Fetch open/resolved pinned annotation threads (selectors, quotes, full human/agent reply history), pending human edits/diffs, and queued feedback dispatches. |
| `reply_annotation` | Post an agent reply inside an existing comment/annotation thread without modifying artifact content. |
| `resolve_annotation` | Mark an annotation thread `resolved` (or reopen it) with an optional final reply note. |
| `upload_asset` | Attach binary/data assets (base64 or local file path in local mode) like `.glb`, `.png`, `.json` to an artifact. |
| `artifact_kv` | Read, seed, or clear artifact-scoped KV entries. |
| `set_share` | Configure `private` / `unlisted` / `public` visibility and return `/s/:slug`. |

### 4.2 Human → Agent (All 4 Feedback Channels)
1. **Universal Pinned Annotations & Threaded Comments Panel:**  
   Available across **every** artifact type (`markdown`, `html`, `react`, `svg`, `mermaid`, `deck`, `3d`) so you can always discuss changes *without* editing the artifact source directly. Toggle `Annotate` (`A`) to pin any DOM element, 3D/canvas point, slide, or selected Markdown text—or open the Comments panel to start a general thread. Both humans and agents can **reply** inside threads, read full context, and **resolve / reopen** threads cleanly.
2. **Direct Human Editing with Automatic Diff Tracking:**  
   Built-in **CodeMirror 6** editor (with file-tree switcher for multi-file apps and live split preview for Markdown). Saving creates a `human`-authored revision (`vN`), and the Review rail displays a live `+added -removed` diff badge against the last agent revision.
3. **One-Click "Send to T3 Thread":**  
   Packages open annotations + human diff + optional note into a persisted **Feedback Dispatch** (`status: pending`), notifies connected MCP sessions immediately, and—when configured with a T3 Code local/remote bridge hook (`ATELIER_T3_DISPATCH_URL` / command)—pushes the structured message straight into the artifact's linked `threadId`.
4. **One-Tap "Copy as Prompt":**  
   Formats the exact same high-signal review payload (artifact ID/URL, revision, numbered annotations with selectors/quotes, and fenced unified diff) into clipboard Markdown for instant pasting into T3 Code mobile or any other agent harness.

### 4.3 Real-Time Multiplayer Collaboration & Seamless Agent Presence

Multiple humans (e.g. desktop + phone, or teammates on a shared instance) and AI agents can work on the same artifact simultaneously without stepping on each other or complicating agent tool calls:

- **Conflict-Free Simultaneous Editing (Yjs CRDT):**
  - Each open artifact maintains a server-hosted **Yjs** document (`Y.Map<Y.Text>` keyed by file path) synced over `/ws`. It is stored next to the artifact's versions, so tabs continue with the same one after a restart.
  - **No lost edits:** The server confirms every change and reports when it is saved as a version. Until then the tab keeps it, and `localStorage` does in case the tab closes. After any interruption the tab sends whatever the server is missing.
  - **Without a connection** the page stays as it is and can be edited. The studio says "Offline" next to the title, and explains it once if there are unsent edits. All code is loaded shortly after the start, so other pages and editors open too.
  - Multiple browser editors bind directly via `y-codemirror.next` for instant character-level collaboration, live remote cursors, and selection highlights.
  - Live preview rebundles automatically (debounced ~150ms) as edits stream in, while clean immutable SQLite **revisions (`v1, v2, v3...`)** are snapshotted on every agent mutation, explicit `⌘S` / `Save Version`, or after collaborative idle pauses (keeping revision history readable rather than noisy per-keystroke snapshots).
- **Live Presence & "What Everyone Is Looking At" (Awareness):**
  - Every connected participant broadcasts lightweight awareness state over `/ws`: `{ actorId, actorType: 'human' | 'agent', label, activeView: 'canvas' | 'code' | 'split' | 'review', activeFile, slideIndex, cursor, pointerPct, status }`.
  - **Swiss Pure Presence Strip:** Minimal `2px`-bordered monogram tiles (`AM`, `● T3 Agent`) in the top bar (and compact live badge on side-browser/phone). Clicking any collaborator's tile lets you **Follow** their current view/file/slide.
  - **Canvas Awareness:** Subtle, non-intrusive named hairline pointer markers + active-element focus rings when collaborators are inspecting or annotating the Canvas together (toggleable off with one click).
- **Zero-Ceremony Seamless Agent Integration:**
  - Agents **never** deal with CRDTs, binary sync, lock tokens, or manual heartbeats. They simply call the standard MCP tools (`get_artifact`, `patch_artifact`, `update_artifact`, `read_feedback`).
  - **Automatic Agent Presence:** Any MCP tool call on an artifact automatically registers/refreshes that agent's presence (`● Agent · viewing Scene.tsx` on reads; `● Agent · editing Scene.tsx` on writes) with a clean 45s auto-expire TTL. Agents may optionally pass a short `status` string, never required.
  - **CRDT-Aware Server-Side Patching:** When an agent calls `patch_artifact` or `update_artifact`, the server computes a minimal text diff and applies it directly as a Yjs `Y.Text` transaction onto the live room. Connected humans see the agent's edit flow live into their editor with an ephemeral agent cursor highlight—**without losing their own cursor or clobbering concurrent edits elsewhere in the file.**
  - **Graceful Conflict Feedback:** If an agent's `patch_artifact` `old_str` no longer matches because a human just edited those exact lines, the server returns a concise error containing the current surrounding snippet so the agent recovers immediately in one turn.

---

## 5. Data Model & Built-in Revision Control

Backed by **SQLite (`bun:sqlite` + Drizzle ORM, WAL mode, foreign keys enforced)** in `/data/atelier.db`, with binary assets stored content-addressed on disk at `/data/blobs/<sha256>`.

### Core Tables
- `artifacts` — `id` (ULID/nanoid), `slug` (unique short URL), `title`, `kind`, `entry_file`, `project`, `thread_id`, `tags_json`, `visibility` (`private | unlisted | public`), `share_token`, `latest_revision_id`, `created_at`, `updated_at`.
- `blobs` — `hash` (SHA-256 PK), `content` (UTF-8 text for source files), `byte_size`, `created_at`. Content-addressed deduplication keeps revisions tiny.
- `revisions` — `id`, `artifact_id`, `version` (monotonic integer `1, 2, 3...`), `parent_revision_id`, `author_type` (`agent | human`), `author_label`, `message`, `manifest_json` (`Record<filePath, blobHash>`), `created_at`.
- `assets` — `id`, `artifact_id`, `filename`, `mime_type`, `byte_size`, `sha256` (stored in `/data/blobs/<sha256>`), `access_token`, `created_at`.
- `previews` — `artifact_id`, `theme`, `version`, `viewport_width`, `mime_type`, `byte_size`, `sha256` (stored in `/data/blobs/<sha256>`), `is_draft`, `created_at` (composite PK `(artifact_id, theme)`).
- `annotations` — `id`, `artifact_id`, `revision_id`, `author_type`, `author_label`, `status` (`open | resolved`), `anchor_type` (`element | text | point | general`), `anchor_json` (`quote` with what stands around it in `before`, `after` and `near`, `filePath`, `line`, `slideIndex`, `selector`, `xPct`, `yPct`), `body`, `created_at`, `resolved_at`.
- `annotation_replies` — `id`, `annotation_id`, `author_type` (`human | agent`), `author_label`, `body`, `created_at`. Full two-way threaded discussion per pin/comment.
- `feedback_dispatches` — `id`, `artifact_id`, `revision_id`, `thread_id`, `summary`, `payload_markdown`, `annotation_ids_json`, `status` (`pending | delivered | acknowledged`), `created_at`, `delivered_at`.
- `artifact_kv` — `artifact_id`, `key`, `value_json`, `updated_at` (composite PK `(artifact_id, key)`).

---

## 6. Deployment, Auth & Security Posture

### Single-Container Docker Architecture
- **Image:** Multi-stage `Dockerfile` on `oven/bun` (builds React/Vite static UI into `dist/web`, runs unified Bun server serving UI + REST + WS + `/mcp` + `/assets`).
- **Persistence:** Single mounted volume `/data` containing `atelier.db` and `/data/blobs/`. Live edits are saved after 4 s idle, every 15 s while typing, and on shutdown. Only one Atelier at a time can use a data folder. The second one is kept out by a lock (`atelier.lock`), or, where file locks don't work, by the first one's answer (`atelier.running`).
- **Clean-up:** Hourly. What was in Trash for 30 days is purged, and so are texts that no version has. An uploaded file goes a week after the last thing that used it.
- **Backups (optional, off by default):** `ATELIER_BACKUP_DIR` turns on verified, pruned snapshots (`apps/server/src/backup/`), taken in a separate process, which copies the database without opening it. A snapshot is the database without its texts. Those and the uploads are stored once for all snapshots, under their hash in `blobs/`.
- **Local Dev Speed:** Runs identically via `docker compose up` OR native `bun run dev` on macOS (sub-second startup, zero native compilation).

### Two Clean Operating Modes
1. **Local Mode (`ATELIER_MODE=local`, default):**
   - Zero login friction on `localhost`, LAN, or Tailscale.
   - Binds `127.0.0.1:4173` (or `0.0.0.0:4173` in Docker) with instant studio, MCP, and mobile Tailscale access.
2. **Production / VPS Mode (`ATELIER_MODE=production`):**
   - Controlled by `ATELIER_OWNER_SECRET` (required on boot; server refuses to start in production without it).
   - **Studio UI Auth:** Minimal Swiss sign-in screen validating the owner secret (constant-time comparison) → issues signed `HttpOnly; SameSite=Lax; Secure` session cookie.
   - **MCP / API Auth:** `Authorization: Bearer <ATELIER_API_KEY>` (or owner secret).
   - **Public Shares (`/s/:slug`):** Unauthenticated read-only access strictly scoped to artifacts with `visibility` in `('unlisted', 'public')`. Optional `?v=N` revision pinning. Private metadata (`threadId`, annotations, private artifacts, dispatches) is never exposed on public endpoints.
   - **Asset Serving Safety:** `X-Content-Type-Options: nosniff`, strict MIME validation, configurable max upload size (default 50 MB for `.glb`/textures), and opaque-origin iframe execution so uploaded assets can never compromise the studio origin.

---

## 7. Repository & Module Architecture

Monorepo managed with Bun workspaces, strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`):

```text
atelier/
├── docs/
│   └── spec.md                  # This specification
├── packages/
│   └── shared/                  # Single source of truth: Zod schemas, API/MCP/WS/Bridge types, diff helpers
├── apps/
│   ├── server/                  # Hono + Bun.serve + SQLite (Drizzle) + esbuild bundler + MCP server + WS hub
│   │   ├── src/
│   │   │   ├── db/              # Schema, migrations, SQLite connection, content-addressed blob & revision repo
│   │   │   ├── runtime/         # esbuild virtual-FS bundler, import-map resolver, sandbox HTML generator
│   │   │   ├── mcp/             # Streamable HTTP MCP server + stdio CLI bridge
│   │   │   ├── routes/          # REST API (artifacts, revisions, annotations, feedback, assets, kv, public, auth)
│   │   │   ├── ws/              # Real-time event hub
│   │   │   └── index.ts         # App entry + static web asset serving
│   │   └── tests/               # Compact high-signal integration test suite (real SQLite + Hono + esbuild + MCP)
│   └── web/                     # React 19 + Vite + Tailwind CSS v4 (Swiss Pure UI)
│       └── src/
│           ├── design/          # Swiss Pure tokens, theme provider, minimalist primitives
│           ├── components/      # Studio shell, SandboxHost, AnnotationOverlay, CodeMirror editor, DiffViewer, ReviewRail
│           └── pages/           # WorkspacePage, ProjectPage, StudioPage, PublicSharePage, LoginPage
├── Dockerfile                   # Multi-stage production container
├── docker-compose.yml           # Local & VPS ready single-volume compose setup
└── package.json                 # Workspace scripts (dev, build, typecheck, test, docker)
```

### Verification Strategy (High-Signal, Zero Bloat)
- **Static safety:** `bun run typecheck` across all 3 packages + strict Zod validation at every API/MCP/WebSocket/postMessage boundary.
- **Core integration suite (`bun test`):** ~6 focused real integration suites (in-memory SQLite + real Hono app + real `esbuild` + real MCP client) covering:
  1. Artifact CRUD, multi-file snapshots, content-addressed revision diffs & restore.
  2. `esbuild` TSX/multi-file/3D bundling & caching.
  3. Full MCP round-trip (`create_artifact → patch_artifact → read_feedback → resolve_annotation`).
  4. Annotations, human-edit diff tracking, and feedback dispatch formatting.
  5. Asset uploads, KV persistence, and standalone exports.
  6. Production auth & public share isolation (private leak prevention + sandbox security headers).

---

## 8. Implementation Milestones

| Milestone | Deliverable |
| :--- | :--- |
| **M1 · Foundation, Data & Multiplayer Engine** | Workspace setup, `packages/shared` Zod contracts, SQLite schema & migrations, content-addressed revision control + diff engine, server-hosted Yjs CRDT room & awareness hub (`/ws`), CRDT-aware patching, asset blob store, KV store, and REST API. |
| **M2 · Bundler, Sandbox & Runtime Bridge** | `esbuild` virtual-FS TSX/multi-file bundler, built-in lightweight core + `esm.sh` import map, opaque-origin `srcdoc` sandbox + CSP, `window.atelier` (`storage`, `assets`, `theme`, error capture, annotation overlay), Markdown/SVG/Mermaid/Deck/3D support. |
| **M3 · MCP Server & T3 Code Integration** | Streamable HTTP `/mcp` server + stdio `atelier-mcp` bridge, complete MCP tool surface, T3 thread dispatch hook, and T3 Code MCP registration snippet. |
| **M4 · Swiss Pure Studio & Public Viewer** | Three-form-factor Light/Dark Swiss Pure UI (Desktop Studio + T3 Code Embedded Side-Browser compact mode + Phone-Native thumb-bar & PWA): Library index, Studio view (Canvas/Split/collaborative `y-codemirror` editor with live cursors, presence strip + Follow mode + live canvas pointers, revision scrubber & diff viewer, mouse & touch spatial/text pinned annotations, Review rail/sheet, KV & Asset manager, `Send to T3 Thread` + `Copy as Prompt`, HTML/ZIP/PNG/SVG exports), and clean `/s/:slug` public viewer. |
| **M5 · Auth, Docker & Verification** | Production auth mode, single-container `Dockerfile` + `docker-compose.yml`, high-signal integration tests, `README.md` self-hosting & T3 Code setup guide, and end-to-end Docker smoke test. |
