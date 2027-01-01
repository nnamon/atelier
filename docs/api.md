# Navuln Atelier — API & Protocol Reference (v0.9.1)

This document defines the complete HTTP REST API, Streamable HTTP MCP interface, WebSocket multiplayer protocol, and `window.atelier` sandbox SDK.

---

## 1. Authentication & Security Boundaries

| Mode | Studio & `/api/*` & `/mcp` & `/ws` | Public `/s/:slug` & `/api/public/*` | Binary Blobs `/blob/:token/:filename` |
| :--- | :--- | :--- | :--- |
| `ATELIER_MODE=local` | Open on allowed local origins (no login friction) | Unlisted & public artifacts | Token-gated, `CSP: default-src 'none'; sandbox` |
| `ATELIER_MODE=production` | Requires `HttpOnly; SameSite=Lax` owner cookie (`POST /api/auth/login`) **or** `Authorization: Bearer <ATELIER_API_KEY>` | Unauthenticated read-only access for `visibility in ('unlisted', 'public')` only; strips `project`, `threadId`, annotations | Token-gated; tokens rotate on overwrite and when reverting to `private` |

- **CORS & WebSocket Origin:** Restricted to `ATELIER_PUBLIC_URL` (plus `ATELIER_ALLOWED_ORIGINS` and local dev ports in `local` mode). Arbitrary cross-origin browser requests with credentials are rejected (`403`).
- **Host Check (DNS Rebinding Protection):** In `local` mode, requests must target an IP address, single-label hostname, private/LAN/Tailscale suffix (`.local`, `.localhost`, `.lan`, `.home`, `.home.arpa`, `.internal`, `.ts.net`), or a hostname configured in `ATELIER_PUBLIC_URL` / `ATELIER_ALLOWED_ORIGINS`; other `Host` headers return `403`.
- **Error Envelope:** All `/api` errors return JSON `{ "error": "<human-readable message>", "code": "<MACHINE_CODE>", "details"?: ... }`. Unknown fields in create, update, or patch bodies are rejected. `413 TOO_LARGE` indicates the request exceeds the body limit (default 70 MB; a non-JSON `413` comes from an upstream reverse proxy), and `507 STORAGE` indicates a server write failure (e.g. disk full). With `curl`, use `--fail-with-body` instead of `-f` to print the error JSON.
- **Field Limits:** Comments accept up to 100,000 characters. Descriptive metadata fields are truncated with `…` past their limits: titles (200 chars), tags (40), author labels (80), revision messages (2,000), statuses (120), and quoted passages (500).
- **Self-Hosted Docs:** `GET /api/docs` (this reference) and `GET /api/skill` (agent skill) are served unauthenticated and match the running server version.

---

## 2. REST API

### Health & Session
- `GET /api/health` → `{ ok, name, mode, version }`
- `GET /api/auth/session` → `{ mode, authenticated, publicUrl, t3DispatchConfigured, maxFileBytes, version }`
- `POST /api/auth/login` — Body: `{ secret }` (rate-limited: 10 attempts / 5 min) → sets the `atelier_session` cookie, which lasts until 30 days after the last visit.
- `POST /api/auth/logout` → clears session cookie.

### Artifacts & Revisions (Owner Auth)
- `GET /api/artifacts` — Query: `q`, `kind`, `project`, `threadId`, `visibility`, `starred=1`, `trashed=1`, `limit` → `{ artifacts: ArtifactSummary[], total, active }`. Without `limit`, all matching artifacts are returned; `total` reports the full match count. `q` performs ranked full-text search across titles, slugs, tags, and rendered artifact text (including script string literals), returning a `snippet` per match.
- `POST /api/artifacts` — Body: `CreateArtifactInput` (`title`, `content` for the entry file and/or `files` map, optional `kind`, `entryFile`, `slug`, `project`, `threadId`, `tags`, `visibility`) → `201 { artifact, buildError?, warnings? }` (`409 CONFLICT` on duplicate slug). `kind` and `entryFile` are inferred from filenames; bare `content` defaults to `html`.
- `POST /api/artifacts` as `multipart/form-data` — One or more `file` parts plus any fields above (`tags` comma-separated). Text files (UTF-8, UTF-16, or windows-1252) become source files; binary files become assets. `title` defaults to the first filename, and `kind`/`entryFile` are inferred. Duplicate filenames are rejected; pass `;filename=css/a.css` in `curl` to preserve subdirectories. Returns a **receipt**: `201 { id, slug, version, filePaths, studioUrl, shareUrl, filesUrl, …, buildError?, warnings?, failed? }`.
- `GET /api/artifacts/:idOrSlug/files/<path>?v=<version>` — One source file as plain text (live content unless `v` is given).
- `PUT /api/artifacts/:idOrSlug/files/<path>?message=&authorLabel=&ifVersion=` — Replaces or adds one source file from the raw request body (`curl -T`) → receipt.
- `GET /api/artifacts/:idOrSlug` — Query: `?v=<version>&have=<tag>,<tag>` → `{ artifact, fileTags, annotations, presence, watchers }`. `fileTags` maps each file path to a content hash; passing known hashes in `have` omits unchanged file bodies from `artifact.files`. Note `artifact.latestVersion` always reports the head version while `artifact.viewingVersion` reports the inspected revision.
- `PATCH /api/artifacts/:idOrSlug` (or `PUT`) — Partial metadata or file updates (`content`, `files`, `deleteFiles`, `replaceAll`, `title`, `project`, `threadId`, `tags`, `starred`, `message`). → `{ artifact, buildError?, warnings? }`. With `ifVersion`, returns `409` unless that matches the latest version. Without `ifVersion`, agent updates that would overwrite human edits made since the last agent revision return `409` with the affected excerpts in `error`. Flushes live human Yjs edits first and syncs deltas live.
- `POST /api/artifacts/:idOrSlug/patch` — Targeted search/replace edits `{ filePath?, edits: [{ oldStr, newStr, replaceAll? }], message? }`. → `{ artifact, filePath, buildError?, warnings? }`. Returns `409` with latest file content on conflict.
- `DELETE /api/artifacts/:idOrSlug` → moves the artifact to Trash, where it is purged after 30 days. `?permanent=1` purges an artifact that is already in Trash.
- `POST /api/artifacts/:idOrSlug/untrash` → `{ artifact }`
- `POST /api/artifacts/:idOrSlug/duplicate` — Body: `{ title? }` → `201 { artifact }`. The copy is private and starts at version 1.
- `GET /api/artifacts/:idOrSlug/preview?theme=light|dark` — Returns the stored card thumbnail (`404` if none exists). Artifact summaries include `previews: [{ theme, version, url }]`.
- `PUT /api/artifacts/:idOrSlug/preview?theme=&version=` — Uploads a card thumbnail from the raw request body (`curl -T`): PNG, JPEG, or WebP, max 1 MB and 1600×1600 px (960×600 matches card aspect ratio). Normally captured automatically on first browser visit; use this to pre-populate or override a thumbnail. Returns `{ saved }`, which is `false` if a newer version already has a thumbnail.
- `DELETE /api/artifacts/:idOrSlug/preview` — Clears stored thumbnails so the next visit captures fresh ones.
- `GET /api/artifacts/:idOrSlug/excerpt` → `{ content }`, the first 5,000 characters of a text artifact.
- `POST /api/artifacts/:idOrSlug/checkpoint` — Flushes live human Yjs buffer into an immutable revision (`{ saved, artifact }`).
- `POST /api/artifacts/:idOrSlug/revisions/:version/restore` → creates a new revision matching `:version` and syncs live editors.
- `GET /api/artifacts/:idOrSlug/diff` — Query: `?from=<v>&to=<v>` → `{ fromVersion, toVersion, diff: { additions, deletions, files } }`. Defaults to human edits since the last agent revision; passing only `to` diffs that revision against its parent. Each file entry includes `path`, `status`, `additions`, `deletions`, and `lines` (`kind`, `text`, `oldLineNumber?`, `newLineNumber?`).
- `PUT /api/artifacts/:idOrSlug/share` (or `POST`) — Body: `{ visibility: "private" | "unlisted" | "public", slug?, shareHistory? }` → `{ artifact, shareUrl }`. `shareHistory` (off by default) lets visitors open older versions with `?v=`.

### Projects & Shared Files
Projects are addressed by slug or name, also in `/p/<slug or name>`. A slug never changes when the project is renamed.
- `GET /api/projects` → `{ projects }` with artifact, file, and open-comment counts
- `POST /api/projects` — Body: `{ name, slug?, description? }`
- `GET /api/projects/:slug` · `PATCH /api/projects/:slug` (`{ name?, description? }`)
- `DELETE /api/projects/:slug` — Removes the project and its shared files. Its artifacts stay in the library.
- `POST /api/projects/:slug/files` — `multipart/form-data` (`file`, repeatable; `path?` for a single file, `prefix?` for a folder, `authorLabel?`) or JSON `{ path, content | base64, mimeType? }`. Writing to an existing path replaces it; shared files have no version history.
- `POST /api/projects/:slug/files?prefix=&authorLabel=` with `Content-Type: application/zip` — Unpacks a zip, keeping its folders (2000 files, 200 MB unpacked).
- `PUT /api/projects/:slug/files/<path>` — Stores one file from the raw request body.
- `GET /api/projects/:slug/files/<path>` — Downloads one file, or a part of it (`Range`).
- `DELETE /api/projects/:slug/files/<path>`

Uploads create the project if it does not exist. If some files are refused, the reply is `400` with `files` (saved) and `failed`.

Maximum upload size is 50 MB per file (configurable via `ATELIER_MAX_ASSET_BYTES`). Filenames accept any characters except `"`. Asset lookups fall back to case-insensitive and Unicode-normalized matches when an exact path is not found.

Artifacts in the project refer to a file as `@project/<path>`: as a React/3D import, an HTML `src`/`href`, a Markdown image or link, or through `window.atelier.project.url(path)`.

### Workspace
- `GET /api/inbox` → `{ threads }`, open comment threads across all artifacts
- `GET /api/activity?project=&limit=` → `{ items }`, newest first
- Subscribe to live library updates via [`/ws/workspace`](#library-changes-wsworkspace).

### Sandboxed Rendering & Exports
- `POST /api/artifacts/:idOrSlug/sandbox` — Body: `{ files?, version?, theme, nonce? }` → `{ nonce, html, compileMs, cached, pictureOf }`. `pictureOf` is the version number for which the sandbox should capture a card thumbnail, or `null`.
- `GET /api/artifacts/:idOrSlug/export/html?theme=light|dark` → downloadable standalone `.html`.
- `GET /api/artifacts/:idOrSlug/export/zip` → downloadable `.zip` containing normalized source files, all attached binary assets under `assets/`, and `README.md`.

### Threaded Comments & Pinned Annotations
- `GET /api/artifacts/:idOrSlug/annotations?status=open|resolved` → `{ annotations: AnnotationThread[] }`
- `POST /api/artifacts/:idOrSlug/annotations` — Body: `{ anchor, body, authorType?, authorLabel? }` → `201 { annotation, notifiedWatchers }`
- `POST /api/annotations/:annotationId/replies` — Body: `{ body, authorType?, authorLabel? }` → `{ annotation, notifiedWatchers }`
- `POST /api/annotations/:annotationId/resolve` — Body: `{ resolved: boolean, note?, authorType?, authorLabel? }` → `{ annotation }`
- `DELETE /api/annotations/:annotationId` → `{ ok: true }`

An `anchor` specifies what a comment targets (omit for a general artifact comment):
- Target text with `{ "type": "text", "quote": "retries three times" }`, a source line with `{ "type": "text", "line": 42 }` (plus `filePath` if not the entry file), or a 0-indexed slide with `{ "type": "text", "slideIndex": 2 }`. For repeated quotes, include more surrounding text or add `line`.
- Agent requests targeting nonexistent lines, slides, or quotes return `400 WRONG_PLACE`.
- Anchors persist `before`, `after`, `near` (0–1 relative position), and `length` (alphanumeric character count for quotes >500 chars) so comments track their passage across edits. Responses report updated `filePath`, `line`, `slideIndex`, and `quoteNote` if the quoted text was edited, deleted, or became ambiguous.
- `selector`, `tagName`, and percentage/pixel coordinates are populated by spatial pins on rendered artifacts.

### Feedback Queue & Prompt Generation
- `GET /api/artifacts/:idOrSlug/feedback/prompt?summary=...` → `{ prompt: string }`
- `POST /api/artifacts/:idOrSlug/feedback` — Body: `{ summary?, threadId?, includeDiff?, annotationIds? }` → `201 { dispatch, bridge, notifiedWatchers }`. Wakes active `/wait` & `/events` agent watchers, queues feedback for MCP `read_feedback`, and optionally pushes to `ATELIER_T3_DISPATCH_URL`.
- `GET /api/artifacts/:idOrSlug/feedback` → `{ dispatches: FeedbackDispatch[] }`

### Event Subscriptions & Agent Watchers
- `GET /api/artifacts/:idOrSlug/wait?after=<seq>&events=annotation_created,annotation_replied,feedback_dispatched&timeout=300&agent=Agent` — One-shot blocking watcher (zero polling, zero idle tokens). Wakes immediately with `{ timedOut, artifactId, slug, cursor, events, openAnnotations, diff, prompt }` on human comments, replies, or **Send to agent** clicks. `events` returns up to the latest 100 events since `after` (`earlierEvents` indicates any omitted older count); `diff` contains human edits since the last agent revision (or `null`). Ignores agent-authored events by default (`includeAgent=1` to include) and displays `● Agent listening` in the Studio UI. `timeout` is in seconds (default 300, max 86400). Sends whitespace keepalives every 20s to prevent proxy idle timeouts. Returns `{ timedOut: true }` on timeout/shutdown, or `IN_TRASH` if the artifact is trashed while waiting.
- `GET /api/artifacts/:idOrSlug/events?after=<seq>&events=...&agent=Agent` — Standard Server-Sent Events (`text/event-stream`) subscription stream emitting `connected`, `annotation_created`, `annotation_replied`, `annotation_resolved`, `feedback_dispatched`, and `revision_created` with `Last-Event-ID` support and 20s keepalives.

### Binary Assets & Artifact-Scoped KV
- `POST /api/artifacts/:idOrSlug/assets` — Accepts `multipart/form-data` (`file`, repeatable) or JSON `{ filename, mimeType?, base64 }` → `201 { asset, assets }`.
- `DELETE /api/assets/:assetId` → `{ ok: true }`
- `GET /blob/:token/:filename` — Serves an asset or shared file with `Access-Control-Allow-Origin: *`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and HTTP `Range` support for media seeking and partial reads. Non-media files (including SVG) force `Content-Disposition: attachment`. Production private blobs return `Cache-Control: private, no-store`.
- `GET /api/artifacts/:idOrSlug/kv` → `{ entries: KvEntry[] }`
- `GET /api/artifacts/:idOrSlug/kv/:key` → `{ key, found, value }`
- `PUT /api/artifacts/:idOrSlug/kv/:key` — Body: `{ value }` (512 KB max) → `{ entry }`. Broadcasts `kv_updated` immediately to open pages via `atelier.storage.onChange`.
- `DELETE /api/artifacts/:idOrSlug/kv/:key` → `{ deleted }`

### Backups
- `GET /api/backups` → `{ enabled: false }`, or `{ enabled, running, lastBackupAt, error, snapshots, oldestAt, folder, intervalMinutes, freeBytes, lowDisk, missing }`. `missing` lists missing or corrupt uploads (`<artifact or project>/<file>`) not present in any backup.
- `POST /api/backups` — Backs up now and returns the same status (`400 BACKUPS_OFF` unless `ATELIER_BACKUP_DIR` is set)

### Public Unauthenticated Endpoints
- `GET /api/public/artifacts/:slug?v=<version>`
- `GET /api/public/artifacts/:slug/sandbox?theme=light|dark&nonce=...&v=<version>`
- `GET /api/public/artifacts/:slug/export/html?theme=light|dark&v=<version>`

---

## 3. MCP Server (`/mcp` & `bun run mcp`)

Endpoint: `POST /mcp` (Streamable HTTP JSON-RPC 2.0). For stdio-only harnesses, run `bun run mcp` (`apps/server/src/mcp/stdio.ts`), which proxies directly to `${ATELIER_URL}/mcp` so live WebSocket sync and agent presence stay unified.

| Tool | Description |
| :--- | :--- |
| `create_artifact` | Create single-file (`content`) or multi-file (`files`) artifact. Returns `id`, `slug`, `studioUrl`, `embedUrl` (`?embed=1`), `shareUrl`, `watchUrl`, `eventsUrl`. |
| `update_artifact` | Update metadata or files (`content` for entry file, `files` for others). Streams CRDT deltas live without clobbering human cursors; rejects updates without `ifVersion` if they would overwrite human edits made since the last agent revision. |
| `patch_artifact` | Targeted `{ oldStr, newStr, replaceAll? }` edits on `filePath` (defaults to `entryFile`). Returns surrounding conflict snippet if stale. |
| `get_artifact` | Read metadata, live files (or pinned `version`), revisions, assets, shared project files, backlinks, and URLs. For large files, `outline: true` lists headings and sizes, and `lines: { from, to }` reads one part. |
| `list_artifacts` | Filter by `project`, `threadId`, `kind`, `limit`, or search contents with `query` (returns a matching snippet). `total` says if there are more. |
| `duplicate_artifact` | Copy the latest files and assets into a new private artifact. |
| `delete_artifact` | Move an artifact to Trash (restorable for 30 days). |
| `list_projects` | List projects with descriptions and counts. |
| `manage_project` | Create a project, or change its name or description. |
| `project_files` | `list`, `get`, `put`, or `delete` files shared across a project as `@project/<path>`. |
| `undelete_artifact` | Restore an artifact from Trash. |
| `restore_revision` | Restore a previous version into a new head revision and sync live editors. |
| `get_diff` | Compact unified diff (`fromVersion`, `toVersion`, `additions`, `deletions`, `changedFiles`, `unified`), optionally scoped to one `filePath`. Defaults to human edits since the last agent revision. |
| `read_feedback` | Open comments and pinned threads, human edit summary since the last agent revision (`null` if unchanged), recent dispatches, and `formattedMarkdown`. |
| `create_annotation` | Post an agent comment or question without editing content. Optional `anchor` targets quoted text, a source line, or a 0-indexed slide. |
| `reply_annotation` | Reply inside an existing comment/annotation thread. |
| `resolve_annotation` | Resolve or reopen a thread with an optional final reply `note`. |
| `upload_asset` | Attach `.glb`, images, JSON, etc. via `base64` (MIME auto-inferred from extension; `localPath` requires `ATELIER_LOCAL_ASSET_ROOTS`). |
| `artifact_kv` | `list`, `get`, `set`, or `delete` persisted `window.atelier.storage` keys. |
| `set_share` | Set `private`, `unlisted`, or `public` visibility (and optional custom `slug`). |

Creating, updating, patching, and restoring return a receipt with `buildError` (for React/3D/TSX deck compilation failures) and `warnings` (missing local/project references, broken links, invalid module scripts, or origins blocked by CSP). REST write endpoints include these for agent callers (`authorType: "agent"`, the default). MCP replies cap file content at ~80,000 characters; larger files are listed in `omittedFiles` with a download command.

Every read/write/comment tool call automatically updates live agent presence (`● T3 Agent`) with a 45s TTL—zero heartbeat or CRDT ceremony required.

---

## 4. WebSocket Multiplayer Protocol (`/ws?artifactId=<idOrSlug>`)

- **Server → Client:**
  - `init`: `{ artifactId, roomEpoch, selfActorId?, yjsStateBase64, presence, latestVersion, isSaved, error? }`
  - `yjs_update`: `{ updateBase64, origin? }`
  - `yjs_ack`: `{ seq }` (the server has your changes up to `seq`)
  - `save_state`: `{ isSaved, error? }` (whether the live text is stored as a version, and why the last attempt failed)
  - `awareness_update`: `{ updateBase64 }` (CodeMirror remote cursors & selections via `y-protocols/awareness`; replayed on join)
  - `peer_left`: `{ awarenessClientId }` (cleans up departing collaborator's cursor immediately)
  - `presence_state`: `{ presence: PresenceActor[] }` (`activeLine`, `activeSection`, `activeView`, `status`, `color`)
  - `artifact_event`: `{ event, artifactId, version?, actorLabel?, key?, from? }`. With `kv_updated`, `key` is the entry, and `from` what the request that changed it had as `from`.
- **Client → Server:**
  - `yjs_sync_step1`: `{ stateVectorBase64, roomEpoch }`
  - `yjs_update`: `{ updateBase64, roomEpoch, seq? }` (server rejects updates whose `roomEpoch` does not match the active room and sends a fresh `init`)
  - `awareness_update`: `{ updateBase64 }`
  - `presence_update`: `{ actor }` (server enforces per-socket `actorId`, `actorType: "human"`, and strict hex `color`)
  - `ping` → `pong`

`roomEpoch` identifies the live Yjs document state, is persisted with the artifact, and survives server restarts. To prevent lost edits, clients:

1. tag each update with a monotonic `seq` and retain it locally until `yjs_ack` is followed by `save_state` (`isSaved: true`);
2. apply `init` on reconnect and resend any missing updates if `roomEpoch` matches;
3. merge local edits into the new document if `roomEpoch` changed (e.g., after a backup restore).

Maximum WebSocket frame size is 64 MiB (larger frames close the connection). Stored text normalizes `\r\n` to `\n`.

### Library Changes (`/ws/workspace`)

Emits `{ "type": "changed" }` on library mutations so open workspace views can refetch. Supports `ping` → `pong`.

Both WebSocket routes ignore trailing path segments (e.g. `/ws/workspace/<tab>` and `/ws/artifact/<tab>?artifactId=<idOrSlug>`). The studio appends a per-tab segment and probes `/api/health` before reconnecting to avoid Firefox's per-path WebSocket failure backoff.

---

## 5. Sandbox Runtime & `window.atelier` SDK

`html`, `react`, `3d`, and TSX `deck` artifacts run inside opaque-origin (`origin: null`) `srcdoc` iframes. Atelier shims standard browser capabilities safely inside the sandbox:

- **Relative files & modules:** References in HTML, CSS, and runtime calls (`fetch`, `XMLHttpRequest`, `Worker`, `Audio`, `src`, `innerHTML`, etc.) resolve against artifact files (`img/logo.png` matches `img/logo.png`, `img_logo.png`, or `logo.png`) and shared `@project/<path>` files. ES module graphs (including TS, JSON, and CSS) are bundled automatically.
- **Storage:** Per-artifact `localStorage` and `sessionStorage` are persisted in the reader's browser (up to 5 MB each); `document.cookie` persists for the page session.
- **Navigation:** Hash anchors (`#section`) and Back/Forward history work; `/a/<slug>` (or `/s/<slug>` on shares) navigates to sibling artifacts; external links open in a new tab.
- **Browser APIs:** Clipboard copy, modal dialogs, downloads, forms, `location.reload()`, and Studio keyboard shortcuts are bridged cleanly.

Scripts, styles, iframes, and `fetch()` are restricted by CSP to artifact files, `esm.sh`, `cdn.jsdelivr.net`, `unpkg.com`, and Google Fonts (override CDN origins via space-separated `ATELIER_ALLOWED_CDNS`). Images, audio, and video load from any `https:` origin.

`window.atelier` is injected before page scripts execute:

```ts
window.atelier.artifact          // { id, slug, title, kind, version }
window.atelier.theme             // "light" | "dark"
window.atelier.onThemeChange(cb) // returns unsubscribe()
window.atelier.assets.url(name)  // CORS URL for an artifact asset
window.atelier.project.files     // { "data/readings.json": url, ... }
window.atelier.project.url(path) // CORS URL for a shared project file
// Shared across all studio sessions; /s/ share visitors get isolated browser-local storage.
await window.atelier.storage.get(key)
await window.atelier.storage.set(key, value)
await window.atelier.storage.delete(key)
await window.atelier.storage.list()
window.atelier.storage.onChange((key, value) => {}) // fires on remote/agent KV updates; returns unsubscribe()
```
