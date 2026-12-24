---
name: navuln-atelier
description: Create, edit, version, share, and collaborate on interactive artifacts (Markdown RFCs/docs, React apps, HTML prototypes, Keynote slide decks, Mermaid/SVG diagrams, and 3D Three.js/GLB scenes) in Navuln Atelier via MCP. Use when presenting rich visuals, co-editing documents, reviewing pinned comments/annotations, or sharing interactive outputs from T3 Code.
---

# Navuln Atelier — Agent Skill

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
curl -fsS -F title="Mood board" -F project=<project> -F file=@index.html -F file=@logo.png $A/api/artifacts

# Replace or add one source file, then download it (always the live version)
curl -fsS -T index.html $A/api/artifacts/<slug>/files/
curl -fsS -o index.html $A/api/artifacts/<slug>/files/index.html

# Shared project files: several, or a whole folder tree. Creates the project if needed.
curl -fsS -F prefix=images -F file=@a.png -F file=@b.png $A/api/projects/<project>/files
(cd ./images && zip -qr - .) | curl -fsS -H "content-type: application/zip" --data-binary @- "$A/api/projects/<project>/files?prefix=images"

# More assets for one artifact
curl -fsS -F file=@model.glb $A/api/artifacts/<slug>/assets
```

- Uploading to a path that exists replaces it. If some files are refused, you get HTTP 400 with `failed`; the others are saved. Drop `-f` to see the message.
- Up to 50 MB a file and about 70 MB a request; a zip may unpack to 200 MB. Split anything larger.
- Upload images before or after creating the page that uses them. `warnings` lists whatever is still missing.
- Full HTTP reference: `curl $A/api/docs`. The latest version of this guide: `curl $A/api/skill`.

### 1. Create an Artifact
Call `create_artifact` with:
- `title`: concise human-readable title
- `kind`: `"markdown" | "react" | "html" | "deck" | "mermaid" | "svg" | "3d"`
- `content` (single-file) **or** `files` (multi-file map like `{"App.tsx": "...", "data.json": "..."}`)
- `project`: slug or name, created on first use. Group related artifacts in one project, and call `list_projects` first so you reuse an existing one.
- `threadId`: pass when available
- `visibility`: `"private"` (default), `"unlisted"`, or `"public"`

**Check the reply before you share the link.** Creating, updating or patching returns:
- `buildError`: the React, 3D or TSX deck code does not compile. The user would see an error page, so fix it first.
- `warnings`: images, assets or `@project/` files that will not load.

These checks do not run the page. Runtime errors, Mermaid syntax and layout still need a look in a browser if you have one. The first visit also makes the picture on the library card. To set one yourself: `curl -fsS -T shot.png $A/api/artifacts/<slug>/preview` (960 × 600 fits).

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
- Search earlier work with **`list_artifacts`** `{ query }`; it matches contents, not just titles.
- Explore a variant with **`duplicate_artifact`**. **`delete_artifact`** moves to Trash; **`undelete_artifact`** brings it back within 30 days.
- Prefer **`patch_artifact`** for targeted edits (low tokens, clean CRDT merge, preserves concurrent human edits).
- Use **`update_artifact`** to add/replace/delete multiple files or update metadata (`title`, `project`, `threadId`, `tags`).
- Rewriting a whole file you read earlier? Pass `ifVersion` with the version you read. If the user edited it since, the update is refused instead of overwriting their work.
- Unknown arguments are rejected by name, so a call that succeeds did everything you asked.
- Use **`get_diff`** (default args) to inspect direct edits the human made since your last agent revision.

### 3. Live Event Watcher & Feedback Loop (Auto-Wake on Comments!)
Do **not** ask the user to manually copy/paste comments back to you or poll in a loop. Atelier exposes real-time subscription endpoints so you wake up automatically the instant the user posts a comment, replies, or clicks **Send to agent**:

1. **Arm a zero-token background watcher** right after sharing an artifact for review (using your background shell/command tool, e.g. `WaitMsBeforeAsync: 500` or background bash):
   ```bash
   curl -fsS "http://127.0.0.1:4173/api/artifacts/<slug>/wait?agent=Agent&timeout=600"
   ```
   - While this request waits, the Studio UI automatically displays **`● Agent listening`** to the user.
   - By default it wakes immediately on any human **`annotation_created`**, **`annotation_replied`**, or **`feedback_dispatched`** (**Send to agent** click)—and ignores your own agent-authored replies so it never self-triggers.
   - To wait only until the user finishes batching multiple comments and clicks **Send to agent**, pass `&events=feedback_dispatched`.
   - For continuous streaming consumers, subscribe to the Server-Sent Events stream: `GET http://127.0.0.1:4173/api/artifacts/<slug>/events`.
2. **When the watcher exits with JSON**, it already includes `events`, `openAnnotations`, `diff`, `prompt`, and the next `cursor`. (You can also call **`read_feedback`** `{ idOrSlug }` anytime.)
3. Apply requested changes via **`patch_artifact`** / **`update_artifact`**.
4. Reply directly inside each comment thread via **`reply_annotation`** and resolve addressed threads via **`resolve_annotation`** (`{ annotationId, resolved: true, note: "Fixed in v4..." }`).
5. **Re-arm with `&after=<cursor>`** (passing the `cursor` returned by the previous `/wait` call) if collaboration is ongoing—any comments posted while you were editing are returned immediately so nothing is ever missed!

### 4. Assets, Persistent KV & Runtime SDK (`window.atelier`)
Inside `html`, `react`, `3d`, and TSX `deck` artifacts, `window.atelier` is injected automatically:
- **Assets:** Files uploaded to one artifact. In HTML and Markdown, use the plain name: `<img src="logo.png">`, `![Logo](logo.png)`. In code, use `window.atelier.assets.url("model.glb")`.
- **Shared files:** `window.atelier.project.url("images/a.png")` works for `<img src>` and `fetch()`. It knows the files that existed when the page loaded.
- **Network:** Scripts load from esm.sh, jsDelivr and unpkg, and images from any `https:` site. `fetch()` to other sites is blocked, so upload the data as a shared file.
- **State persistence:** Persist interactive app state across reloads with `await window.atelier.storage.get(key)` / `.set(key, val)` / `.delete(key)` / `.list()`, or seed/inspect it from MCP via `artifact_kv`.
- **Theme sync:** Read `window.atelier.theme` (`"light" | "dark"`) and subscribe with `window.atelier.onThemeChange(cb)`.

## Authoring Tips
- **React / 3D:** Export your root component as `export default function ...`. Bare npm imports (`three`, `@react-three/fiber`, `@react-three/drei`, `lucide-react`, `recharts`, `d3`) resolve automatically via pinned ESM. For WebGL PNG capture support, set `gl={{ preserveDrawingBuffer: true }}` on `<Canvas>`.
- **Markdown:** Standard GFM tables, `$inline$` / `$$block$$` KaTeX math, fenced ` ```mermaid ` blocks, highlighted code, footnotes, task lists the user can tick, and callouts (`> [!NOTE]`, `[!TIP]`, `[!WARNING]`) all render natively. Link other artifacts with `[[slug]]` or `[[slug|label]]`. YAML frontmatter shows as a small properties table.
- **Presentations (`kind: "deck"`):** Separate Markdown slides with `---` on its own line; keep each slide crisp and scannable for Keynote-style viewing.
