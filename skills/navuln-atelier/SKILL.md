---
name: navuln-atelier
description: Create, edit, version, share, and collaborate on interactive artifacts (Markdown RFCs/docs, React apps, HTML prototypes, Keynote slide decks, Mermaid/SVG diagrams, and 3D Three.js/GLB scenes) in Navuln Atelier via MCP. Use when presenting rich visuals, co-editing documents, reviewing pinned comments/annotations, or sharing interactive outputs from T3 Code.
---

# Navuln Atelier — Agent Skill

Matches Navuln Atelier 0.9.1. Fetch the version-matched skill directly from any server with `curl -fsS http://127.0.0.1:4173/api/skill`.

Navuln Atelier is a self-hosted collaborative artifact studio with built-in revision control, live Yjs CRDT multiplayer editing, universal pinned annotations/threaded comments, binary asset storage (`.glb`, images, JSON), artifact-scoped KV persistence, and safe public `/s/:slug` sharing.

## When to Use Atelier
- Co-authoring a **Markdown** spec, RFC, plan, or technical doc where the user wants Rendered / Split / Raw views, KaTeX math, tables, and inline comments outside of editing.
- Building an interactive **React** app, calculator, dashboard, or multi-file micro-app (zero-config Tailwind CSS v4, `lucide-react`, `recharts`, `d3`, `framer-motion`, etc.).
- Creating a **Keynote-style presentation deck** (`kind: "deck"`, Markdown slides separated by `---`, or TSX deck).
- Rendering interactive **Mermaid / SVG** architecture diagrams with pan/zoom and SVG/PNG export.
- Visualizing **3D models & scenes** (`kind: "3d"`, `three`, `@react-three/fiber`, `@react-three/drei`, plus `.glb` uploads).
- Creating a quick **HTML/CSS/JS** prototype or shareable link (`/s/:slug`).

## Zero-Ceremony Live Collaboration
You do **not** need to manage CRDTs, locks, or presence heartbeats:
- Any MCP call (`get_artifact`, `patch_artifact`, `update_artifact`, `read_feedback`, `reply_annotation`) **automatically surfaces your live presence** (`● T3 Agent`) to humans viewing the artifact.
- `patch_artifact` and `update_artifact` apply **minimal CRDT deltas** directly into active editor sessions so humans typing elsewhere in the same file never lose their cursor or edits.
- If a human edited the exact lines you tried to patch, `patch_artifact` returns the latest file snippet so you can retry cleanly in one turn.

## MCP Tool Workflow

### 0. Files on disk: use the shell, never retype or base64 them
Every byte in a tool call costs you output tokens. If content is already in a file (a page you generated, images, data), send it with `curl`. No subagents or batching needed: hundreds of files take under a second.

```bash
A=http://127.0.0.1:4173      # this server; in production mode add -H "Authorization: Bearer $ATELIER_API_KEY"

# New artifact from files. Text becomes source, binary becomes assets. `kind` is inferred.
curl --fail-with-body -sS -F title="Mood board" -F project=<project> -F file=@index.html -F file=@logo.png $A/api/artifacts

# Replace or add one source file, then download it (always the live version)
curl --fail-with-body -sS -T index.html $A/api/artifacts/<slug>/files/
curl -fsS -o index.html $A/api/artifacts/<slug>/files/index.html

# Shared project files: several, or a whole folder tree. Creates the project if needed.
curl --fail-with-body -sS -F prefix=images -F file=@a.png -F file=@b.png $A/api/projects/<project>/files
(cd ./images && zip -qr - .) | curl --fail-with-body -sS -H "content-type: application/zip" --data-binary @- "$A/api/projects/<project>/files?prefix=images"

# More assets for one artifact
curl --fail-with-body -sS -F file=@model.glb $A/api/artifacts/<slug>/assets
```

- Uploading to an existing path replaces it. If some files are rejected, the server returns HTTP 400 with `failed` while saving the valid ones. Use `--fail-with-body` so `curl` prints the JSON error body instead of only an exit code.
- `curl` strips directory prefixes from `@path` unless overridden. Relative lookups still resolve flat filenames unless two files share a basename—in that case pass `-F 'file=@css/a.css;filename=css/a.css'`.
- Default limits: 50 MB per file, ~70 MB per request, 200 MB unpacked per zip. Split larger uploads.
- Upload images before or after creating the artifact that references them; `warnings` reports any unresolved references.
- Full HTTP reference: `curl -fsS $A/api/docs`.

### 1. Create an Artifact
Call `create_artifact` with:
- `title`: concise human-readable title
- `kind`: `"markdown" | "react" | "html" | "deck" | "mermaid" | "svg" | "3d"` (inferred from filenames if omitted)
- `content`: entry file text
- `files`: multi-file map by path (`{"App.tsx": "...", "data.json": "..."}`)
- `project`: slug or name, created on first use. Group related artifacts in one project, and call `list_projects` first so you reuse an existing one.
- `threadId`: pass when available
- `visibility`: `"private"` (default), `"unlisted"`, or `"public"`

**Check the reply before you share the link.** Creating, updating, or patching returns:
- `buildError`: React, 3D, or TSX deck compilation error—fix it before sharing.
- `warnings`: missing local/project file references, broken links, or origins blocked by CSP.

Static checks do not execute the page. Verify runtime errors, Mermaid syntax, and layout in a browser when possible. First browser visit automatically captures the card thumbnail; to upload one manually, run `curl --fail-with-body -sS -T shot.png $A/api/artifacts/<slug>/preview` (960×600 matches card aspect ratio).

When sharing a link back to the user in T3 Code:
- **ALWAYS format every URL as a clickable Markdown link** (e.g., `[Open in Atelier](http://...)` or `[Side-browser view](http://...)`), **NEVER** wrap URLs in inline code backticks (`` `http://...` ``) or bare plain text—this ensures links are one-tap clickable on phone and desktop.
- For side-browser viewing alongside chat, share **`embedUrl`** (`/a/<slug>?embed=1`).
- For full desktop/phone studio viewing, share **`studioUrl`** (`/a/<slug>`).
- For external read-only sharing (when `visibility` is `unlisted`/`public`), share **`shareUrl`** (`/s/<slug>`).

### 1b. Projects and Shared Files
When several artifacts need the same logo, dataset, or helper module, store it once with `project_files` (`op: "put"`, `path: "data/metrics.json"`) instead of copying it into each artifact. Reference it as `@project/<path>`:
- React / 3D: `import data from "@project/data/metrics.json"` (also text and TS modules; images import as a URL)
- HTML: `<img src="@project/logo.png">` · Markdown: `![Logo](@project/logo.png)`
- At runtime: `window.atelier.project.url("data/metrics.json")`

Shared files have no version history: a `put` to an existing path replaces it everywhere. Use `manage_project` to give a project a one-line description.

### 2. Iterate Cleanly
- For large documents, call **`get_artifact`** with `outline: true` first, then read the part you need with `lines: { from, to }`. Files too big for one reply come back under `omittedFiles` with a download command.
- Search earlier work with **`list_artifacts`** `{ query }`; matches titles, slugs, tags, and artifact text.
- Explore a variant with **`duplicate_artifact`**. **`delete_artifact`** moves to Trash; **`undelete_artifact`** restores it within 30 days.
- Prefer **`patch_artifact`** for targeted edits (low tokens, clean CRDT merge, preserves concurrent human edits).
- Use **`update_artifact`** to add/replace/delete multiple files or update metadata (`title`, `project`, `threadId`, `tags`).
- Rewriting a full file? Pass `ifVersion` with the version you read so concurrent edits fail cleanly with `409`. Without `ifVersion`, updates that would overwrite human edits made since the last agent revision are rejected with the affected excerpts.
- Unknown arguments are rejected by name so silent typos never succeed.
- Use **`get_diff`** (default args) to inspect human edits made since the last agent revision.

### 3. Live Event Watcher & Feedback Loop (Auto-Wake on Comments!)
Do **not** ask the user to manually copy/paste comments back to you or poll in a loop. Atelier exposes real-time subscription endpoints so you wake up automatically the instant the user posts a comment, replies, or clicks **Send to agent**:

1. **Arm a zero-token background watcher** right after sharing an artifact for review (using your background shell/command tool, e.g. `WaitMsBeforeAsync: 500` or background bash):
   ```bash
   curl --fail-with-body -sS --retry 5 --retry-connrefused "http://127.0.0.1:4173/api/artifacts/<slug>/wait?agent=Agent&timeout=1700"
   ```
   - `timeout` is in seconds (max 86400). Pick the longest value within your shell tool's timeout to minimize idle wakeups.
   - While this request waits, the Studio UI automatically displays **`● Agent listening`** to the user.
   - By default it wakes immediately on any human **`annotation_created`**, **`annotation_replied`**, or **`feedback_dispatched`** (**Send to agent** click)—and ignores your own agent-authored replies so it never self-triggers.
   - To wait only until the user finishes batching multiple comments and clicks **Send to agent**, pass `&events=feedback_dispatched`.
   - For continuous streaming consumers, subscribe to the Server-Sent Events stream: `GET http://127.0.0.1:4173/api/artifacts/<slug>/events`.
2. **When the watcher exits with JSON**, it already includes `events`, `openAnnotations`, `diff`, `prompt`, and the next `cursor`. (You can also call **`read_feedback`** `{ idOrSlug }` anytime.) If `"timedOut": true` or the connection drops without JSON, re-arm with the last cursor.
3. Apply requested changes via **`patch_artifact`** / **`update_artifact`**. Each comment's `filePath`, `line`, and `slideIndex` track edits automatically; `quoteNote` flags edited or deleted quotes.
4. Reply directly inside each comment thread via **`reply_annotation`** and resolve addressed threads via **`resolve_annotation`** (`{ annotationId, resolved: true, note: "Fixed in v4..." }`). To ask about a specific passage, call **`create_annotation`** with `anchor: { type: "text", quote: "..." }`.
5. **Re-arm with `&after=<cursor>`** (passing the `cursor` returned by the previous `/wait` call) if collaboration is ongoing—any comments posted while you were editing are returned immediately so nothing is ever missed!

### 4. Sandbox Capabilities & `window.atelier` SDK
`html`, `react`, `3d`, and TSX `deck` artifacts run inside opaque-origin (`origin: null`) iframes with standard browser APIs shimmed:

- **Relative files & assets:** Reference sibling files directly by name across HTML, CSS, ES modules, `fetch()`, and `new Worker()` (e.g., `<img src="logo.png">`, `<link rel="stylesheet" href="css/a.css">`, `<script type="module" src="js/main.js">`, `fetch("data.json")`). React supports `import photo from "./photo.png"` and `import rows from "./rows.json"`. Markdown resolves `![Logo](logo.png)` and downloadable `[Data](data.csv)`. Standalone HTML exports embed these files. Workers support static sibling imports/fetches, not dynamically constructed filenames.
- **Single-page model:** Links to other `.html` files do not navigate inside an artifact; create separate artifacts and link via `/a/<slug>` (automatically rewritten to `/s/<slug>` on shares).
- **Network / CSP:** Scripts, styles, iframes, and `fetch()` are limited to `esm.sh`, `cdn.jsdelivr.net`, `unpkg.com`, and Google Fonts unless extended via `ATELIER_ALLOWED_CDNS`. Upload external JSON/CSV datasets as artifact or project files. Images, audio, and video load from any `https:` origin; external links open in a new tab.
- **Browser APIs:** Per-artifact `localStorage` and `sessionStorage`, clipboard copy, `alert`/`confirm`/`prompt`, downloads, forms, `#hash` navigation with Back/Forward, `location.reload()`, and keyboard events all work (`history.pushState` updates hash fragments only).
- **Live updates & layout:** New revisions hot-swap in place preserving scroll position and stored state (unsaved form inputs reset). Do not add top padding for the studio bar—Atelier offsets the frame automatically.

`window.atelier` is injected before page scripts run:
- **Shared KV storage:** `await window.atelier.storage.get(key)` / `.set(key, val)` / `.delete(key)` / `.list()` persists in SQLite across all studio users and tabs. Subscribe with `.onChange((key, value) => ...)` to react to concurrent or `artifact_kv` updates. Use granular keys (e.g. `task:7`) rather than one monolithic JSON blob. Public `/s/` visitors get isolated browser-local storage; use `localStorage` for single-reader preferences.
- **Asset URLs:** `window.atelier.assets.url("model.glb")` and `window.atelier.project.url("images/a.png")` return CORS-enabled URLs for libraries that require explicit URLs (reflecting files present at page load).
- **Theme sync:** `window.atelier.theme` (`"light" | "dark"`) and `window.atelier.onThemeChange(cb)`.

## Authoring Tips
- **React / 3D:** Export your root component as `export default function ...`. Bare npm imports (`three`, `@react-three/fiber`, `@react-three/drei`, `lucide-react`, `recharts`, `d3`) resolve automatically via pinned ESM. For WebGL PNG capture support, set `gl={{ preserveDrawingBuffer: true }}` on `<Canvas>`.
- **Markdown:** Standard GFM tables, `$inline$` / `$$block$$` KaTeX math, fenced ` ```mermaid ` blocks, highlighted code, footnotes, task lists the user can tick, and callouts (`> [!NOTE]`, `[!TIP]`, `[!WARNING]`) all render natively. Link other artifacts with `[[slug]]` or `[[slug|label]]`. YAML frontmatter shows as a small properties table.
- **Presentations (`kind: "deck"`):** Separate Markdown slides with `---` on its own line; keep each slide crisp and scannable for Keynote-style viewing.
