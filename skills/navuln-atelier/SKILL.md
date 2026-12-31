---
name: navuln-atelier
description: Create, edit, version, share, and collaborate on interactive artifacts (Markdown RFCs/docs, React apps, HTML prototypes, Keynote slide decks, Mermaid/SVG diagrams, and 3D Three.js/GLB scenes) in Navuln Atelier via MCP. Use when presenting rich visuals, co-editing documents, reviewing pinned comments/annotations, or sharing interactive outputs from T3 Code.
---

# Navuln Atelier — Agent Skill

For Navuln Atelier 0.8.0. A server of another version has a guide that fits it: `curl -fsS http://127.0.0.1:4173/api/skill`.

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

- Uploading to a path that exists replaces it. If some files are refused, you get HTTP 400 with `failed`; the others are saved. `--fail-with-body` shows why something was refused, while `-f` would only say "error 400".
- `curl` sends the name of a file without its folder. Pages find it all the same, unless two files share a name. Then send the path as well: `-F 'file=@css/a.css;filename=css/a.css'`.
- Up to 50 MB a file and about 70 MB a request; a zip may unpack to 200 MB. Split anything larger.
- Upload images before or after creating the page that uses them. `warnings` lists whatever is still missing.
- Full HTTP reference: `curl -fsS $A/api/docs`.

### 1. Create an Artifact
Call `create_artifact` with:
- `title`: concise human-readable title
- `kind`: `"markdown" | "react" | "html" | "deck" | "mermaid" | "svg" | "3d"`. Goes by the file names if you leave it out.
- `content`: the text of the main file
- `files`: the other files, or all of them, by path: `{"App.tsx": "...", "data.json": "..."}`
- `project`: slug or name, created on first use. Group related artifacts in one project, and call `list_projects` first so you reuse an existing one.
- `threadId`: pass when available
- `visibility`: `"private"` (default), `"unlisted"`, or `"public"`

**Check the reply before you share the link.** Creating, updating or patching returns:
- `buildError`: the React, 3D or TSX deck code does not compile. The user would see an error page, so fix it first.
- `warnings`: files the artifact asks for and does not have, links that lead nowhere, and sites that pages may not load from.

These checks do not run the page. Runtime errors, Mermaid syntax and layout still need a look in a browser if you have one. The first visit also makes the picture on the library card. To set one yourself: `curl --fail-with-body -sS -T shot.png $A/api/artifacts/<slug>/preview` (960 × 600 fits).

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
- Search earlier work with **`list_artifacts`** `{ query }`; it matches what one can read in an artifact, not just titles.
- Explore a variant with **`duplicate_artifact`**. **`delete_artifact`** moves to Trash; **`undelete_artifact`** brings it back within 30 days.
- Prefer **`patch_artifact`** for targeted edits (low tokens, clean CRDT merge, preserves concurrent human edits).
- Use **`update_artifact`** to add/replace/delete multiple files or update metadata (`title`, `project`, `threadId`, `tags`).
- Sending a whole file? Pass `ifVersion` with the version it is based on. If there is a newer one, the update is refused, so you never overwrite what you have not read. Without `ifVersion`, only an update that would undo what the user changed is refused, and the error quotes it.
- Unknown arguments are rejected by name, so a call that succeeds did everything you asked.
- Use **`get_diff`** (default args) to see what the user changed since the last version an agent wrote.

### 3. Live Event Watcher & Feedback Loop (Auto-Wake on Comments!)
Do **not** ask the user to manually copy/paste comments back to you or poll in a loop. Atelier exposes real-time subscription endpoints so you wake up automatically the instant the user posts a comment, replies, or clicks **Send to agent**:

1. **Arm a zero-token background watcher** right after sharing an artifact for review (using your background shell/command tool, e.g. `WaitMsBeforeAsync: 500` or background bash):
   ```bash
   curl --fail-with-body -sS --retry 5 --retry-connrefused "http://127.0.0.1:4173/api/artifacts/<slug>/wait?agent=Agent&timeout=1700"
   ```
   - `timeout` is in seconds, up to a day. Choose the longest that fits the time limit of your background commands, so that you are woken up less often.
   - While this request waits, the Studio UI automatically displays **`● Agent listening`** to the user.
   - By default it wakes immediately on any human **`annotation_created`**, **`annotation_replied`**, or **`feedback_dispatched`** (**Send to agent** click)—and ignores your own agent-authored replies so it never self-triggers.
   - To wait only until the user finishes batching multiple comments and clicks **Send to agent**, pass `&events=feedback_dispatched`.
   - For continuous streaming consumers, subscribe to the Server-Sent Events stream: `GET http://127.0.0.1:4173/api/artifacts/<slug>/events`.
2. **When the watcher exits with JSON**, it already includes `events`, `openAnnotations`, `diff`, `prompt`, and the next `cursor`. (You can also call **`read_feedback`** `{ idOrSlug }` anytime.) `"timedOut": true` means that nothing has happened yet: just re-arm. Do the same if it ends without JSON, because then the connection broke.
3. Apply requested changes via **`patch_artifact`** / **`update_artifact`**. The `filePath`, `line` and `slideIndex` of a comment say where its words are now, also after edits above them. `quoteNote` tells if they were changed or removed.
4. Reply directly inside each comment thread via **`reply_annotation`** and resolve addressed threads via **`resolve_annotation`** (`{ annotationId, resolved: true, note: "Fixed in v4..." }`). To ask about a passage yourself, use **`create_annotation`** with `anchor: { type: "text", quote: "some of its words" }`.
5. **Re-arm with `&after=<cursor>`** (passing the `cursor` returned by the previous `/wait` call) if collaboration is ongoing—any comments posted while you were editing are returned immediately so nothing is ever missed!

### 4. What Pages Can Do
`html`, `react`, `3d`, and TSX `deck` artifacts run in a sandbox, but behave as they would in a browser tab of their own.

- **Files next to the page** load by their plain name, however the page asks: `<img src="logo.png">`, `<link rel="stylesheet" href="css/a.css">`, `url(bg.svg)`, `<script type="module" src="js/main.js">` and what that imports, `fetch("data.json")`, `new Worker("work.js")`. In React: `import photo from "./photo.png"`, `import rows from "./rows.json"`. In Markdown: `![Logo](logo.png)`, and `[Data](data.csv)` becomes a download. A downloaded copy of the artifact keeps them. Workers can import other files and fetch them by a fixed name, but not by one made up as they run.
- **An artifact is one page.** A link to another `.html` file does not open. Make that page an artifact too and link to `/a/<slug>`; visitors of a shared page get to `/s/<slug>`.
- **Other sites:** Scripts, styles, frames and `fetch()` only reach esm.sh, jsDelivr and unpkg (plus Google Fonts), unless the server allows more with `ATELIER_ALLOWED_CDNS`. Upload any other data as a file. Images, audio and video load from every `https:` site. Links to other sites open in a new tab.
- **The usual browser features work:** `localStorage` and `sessionStorage` (kept in the reader's browser, apart from those of other artifacts), copying, `alert`/`confirm`/`prompt`, downloads, forms, `#parts` with the Back button, `location.reload()`, and keyboard events. `history.pushState` does not change the address.
- **A new version** replaces the page while somebody looks at it. They keep their place and what the page stored, but not what they typed into a form.
- **Leave no room for the studio's bar.** It is added at the top by itself.

`window.atelier` is there from the start:
- **State for everyone:** `await window.atelier.storage.get(key)` / `.set(key, val)` / `.delete(key)` / `.list()` is shared by all who open the artifact in the studio, and by all their tabs. `.onChange((key, value) => …)` is called when somebody else changes an entry, or you do with `artifact_kv`: show the new value, or two people overwrite each other. Keep things that change separately in entries of their own (`task:7`), not in one large object. Visitors of `/s/` have their own storage, in their browser. For what only concerns one reader, use `localStorage`.
- **Addresses:** `window.atelier.assets.url("model.glb")` for a file of the artifact and `window.atelier.project.url("images/a.png")` for a shared one, where a library wants an address. They know the files that existed when the page loaded.
- **Theme:** `window.atelier.theme` (`"light" | "dark"`), and `window.atelier.onThemeChange(cb)`.

## Authoring Tips
- **React / 3D:** Export your root component as `export default function ...`. Bare npm imports (`three`, `@react-three/fiber`, `@react-three/drei`, `lucide-react`, `recharts`, `d3`) resolve automatically via pinned ESM. For WebGL PNG capture support, set `gl={{ preserveDrawingBuffer: true }}` on `<Canvas>`.
- **Markdown:** Standard GFM tables, `$inline$` / `$$block$$` KaTeX math, fenced ` ```mermaid ` blocks, highlighted code, footnotes, task lists the user can tick, and callouts (`> [!NOTE]`, `[!TIP]`, `[!WARNING]`) all render natively. Link other artifacts with `[[slug]]` or `[[slug|label]]`. YAML frontmatter shows as a small properties table.
- **Presentations (`kind: "deck"`):** Separate Markdown slides with `---` on its own line; keep each slide crisp and scannable for Keynote-style viewing.
