# Navuln Atelier — API & Protocol Reference (v0.9.1)

This document defines the complete HTTP REST API, Streamable HTTP MCP interface, WebSocket multiplayer protocol, and `window.atelier` sandbox SDK.

---

## 1. Authentication & Security Boundaries

| Mode | Studio & `/api/*` & `/mcp` & `/ws` | Public `/s/:slug` & `/api/public/*` | Binary Blobs `/blob/:token/:filename` |
| :--- | :--- | :--- | :--- |
| `ATELIER_MODE=local` | Open on allowed local origins (no login friction) | Unlisted & public artifacts | Token-gated, `CSP: default-src 'none'; sandbox` |
| `ATELIER_MODE=production` | Requires `HttpOnly; SameSite=Lax` owner cookie (`POST /api/auth/login`) **or** `Authorization: Bearer <ATELIER_API_KEY>` | Unauthenticated read-only access for `visibility in ('unlisted', 'public')` only; strips `project`, `threadId`, annotations | Token-gated; tokens rotate on overwrite and when reverting to `private` |

- **CORS & WebSocket Origin:** Restricted to `ATELIER_PUBLIC_URL` (plus `ATELIER_ALLOWED_ORIGINS` and local dev ports in `local` mode). Arbitrary cross-origin browser requests with credentials are rejected (`403`).
- **Host:** In `local` mode, a request has to be for an IP address, a name without a dot, a name that ends in `.local`, `.localhost`, `.lan`, `.home`, `.home.arpa`, `.internal` or `.ts.net`, or one from `ATELIER_PUBLIC_URL` or `ATELIER_ALLOWED_ORIGINS`. Others are rejected (`403`), so that no website can reach a server without a sign-in through somebody's browser.
- **Error Envelope:** All `/api` errors return JSON `{ "error": "<human-readable message>", "code": "<MACHINE_CODE>", "details"?: ... }`. Unknown fields in a create, update or patch body are errors, not ignored. `413 TOO_LARGE` means the request is longer than 70 MB (a `413` without JSON comes from a proxy in front of Atelier), and `507 STORAGE` that the server could not write, for example because its disk is full. With `curl`, use `--fail-with-body` instead of `-f` to see `error`.
- **Lengths:** A comment can have up to 100,000 characters. What only describes the rest is cut off with `…` when it is too long: titles after 200 characters, tags 40, author labels 80, version messages 2,000, statuses 120 and quoted passages 500.
- **Reference:** `GET /api/docs` returns this document and `GET /api/skill` the agent guide, both matching the running version.

---

## 2. REST API

### Health & Session
- `GET /api/health` → `{ ok, name, mode, version }`
- `GET /api/auth/session` → `{ mode, authenticated, publicUrl, t3DispatchConfigured, maxFileBytes, version }`
- `POST /api/auth/login` — Body: `{ secret }` (rate-limited: 10 attempts / 5 min) → sets the `atelier_session` cookie, which lasts until 30 days after the last visit.
- `POST /api/auth/logout` → clears session cookie.

### Artifacts & Revisions (Owner Auth)
- `GET /api/artifacts` — Query: `q`, `kind`, `project`, `threadId`, `visibility`, `starred=1`, `trashed=1`, `limit` → `{ artifacts: ArtifactSummary[], total, active }`. Without `limit` these are all of them, and `total` counts also those that `limit` leaves out. `q` finds words in titles, slugs, tags, and what one can read in the artifact, also what its scripts write. The best matches come first, each with a `snippet`.
- `POST /api/artifacts` — Body: `CreateArtifactInput` (`title`, `content` for the main file and `files` for the others or all of them, optional `kind`, `entryFile`, `slug`, `project`, `threadId`, `tags`, `visibility`) → `201 { artifact, buildError?, warnings? }` (returns `409 CONFLICT` on duplicate slug). `kind` and `entryFile` go by the file names; `content` alone counts as `html`.
- `POST /api/artifacts` as `multipart/form-data` — One or more `file` parts plus any of the fields above (`tags` comma-separated). Text in UTF-8, UTF-16 or windows-1252 becomes source files and anything else becomes assets. `title` defaults to the first file name, and `kind` and `entryFile` are inferred. Two files of the same name are refused; `curl` drops folders unless you add `;filename=css/a.css`. Returns a **receipt**: `201 { id, slug, version, filePaths, studioUrl, shareUrl, filesUrl, …, buildError?, warnings?, failed? }`.
- `GET /api/artifacts/:idOrSlug/files/<path>?v=<version>` — One source file as plain text (live content unless `v` is given).
- `PUT /api/artifacts/:idOrSlug/files/<path>?message=&authorLabel=&ifVersion=` — Replaces or adds one source file from the raw request body (`curl -T`) → receipt.
- `GET /api/artifacts/:idOrSlug` — Query: `?v=<version>&have=<tag>,<tag>` → `{ artifact, fileTags, annotations, presence, watchers }`. `fileTags` names the text of each file, and `artifact.files` leaves out those that you list in `have`. Note `artifact.latestVersion` always reports the head version while `artifact.viewingVersion` reports the inspected revision.
- `PATCH /api/artifacts/:idOrSlug` (or `PUT`) — Partial metadata or file updates (`content`, `files`, `deleteFiles`, `replaceAll`, `title`, `project`, `threadId`, `tags`, `starred`, `message`). → `{ artifact, buildError?, warnings? }`. With `ifVersion`, returns `409` unless that is still the latest version. Without it, an agent's update that would undo what people changed returns `409`, and `error` quotes what would be lost. Flushes live human Yjs edits first and syncs deltas live.
- `POST /api/artifacts/:idOrSlug/patch` — Targeted search/replace edits `{ filePath?, edits: [{ oldStr, newStr, replaceAll? }], message? }`. → `{ artifact, filePath, buildError?, warnings? }`. Returns `409` with latest file content on conflict.
- `DELETE /api/artifacts/:idOrSlug` → moves the artifact to Trash, where it is purged after 30 days. `?permanent=1` purges an artifact that is already in Trash.
- `POST /api/artifacts/:idOrSlug/untrash` → `{ artifact }`
- `POST /api/artifacts/:idOrSlug/duplicate` — Body: `{ title? }` → `201 { artifact }`. The copy is private and starts at version 1.
- `GET /api/artifacts/:idOrSlug/preview?theme=light|dark` — The picture on its library card, or `404` when there is none yet. Artifact lists name the stored ones as `previews: [{ theme, version, url }]`.
- `PUT /api/artifacts/:idOrSlug/preview?theme=&version=` — Stores a picture from the raw request body (`curl -T`): PNG, JPEG or WebP, at most 1 MB and 1600 × 1600 px. 960 × 600 fits the card. Opening an artifact in a browser does this by itself, so it is only needed for one nobody has opened, or to choose another picture. → `{ saved }`, which is `false` when a newer version already has one.
- `DELETE /api/artifacts/:idOrSlug/preview` — Removes its pictures. The next visit makes a new one.
- `GET /api/artifacts/:idOrSlug/excerpt` → `{ content }`, the first 5,000 characters of a text artifact.
- `POST /api/artifacts/:idOrSlug/checkpoint` — Flushes live human Yjs buffer into an immutable revision (`{ saved, artifact }`).
- `POST /api/artifacts/:idOrSlug/revisions/:version/restore` → creates a new revision matching `:version` and syncs live editors.
- `GET /api/artifacts/:idOrSlug/diff` — Query: `?from=<v>&to=<v>` → `{ fromVersion, toVersion, diff: { additions, deletions, files } }`. By default what people changed since the last version of an agent, and with only `to` what that version changed. A file has `path`, `status`, `additions`, `deletions` and `lines` (`kind`, `text`, `oldLineNumber?`, `newLineNumber?`).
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

A file can have up to 50 MB (`ATELIER_MAX_ASSET_BYTES`) and any name without `"`. If no file has exactly the name that an artifact asks for, one that differs only in case or in how its accents are put together will do.

Artifacts in the project refer to a file as `@project/<path>`: as a React/3D import, an HTML `src`/`href`, a Markdown image or link, or through `window.atelier.project.url(path)`.

### Workspace
- `GET /api/inbox` → `{ threads }`, open comment threads across all artifacts
- `GET /api/activity?project=&limit=` → `{ items }`, newest first
- To hear when something changes, connect to [`/ws/workspace`](#library-changes-wsworkspace).

### Sandboxed Rendering & Exports
- `POST /api/artifacts/:idOrSlug/sandbox` — Body: `{ files?, version?, theme, nonce? }` → `{ nonce, html, compileMs, cached, pictureOf }`. `pictureOf` is the version this page will send its host a picture of, or `null`.
- `GET /api/artifacts/:idOrSlug/export/html?theme=light|dark` → downloadable standalone `.html`.
- `GET /api/artifacts/:idOrSlug/export/zip` → downloadable `.zip` containing normalized source files, all attached binary assets under `assets/`, and `README.md`.

### Threaded Comments & Pinned Annotations
- `GET /api/artifacts/:idOrSlug/annotations?status=open|resolved` → `{ annotations: AnnotationThread[] }`
- `POST /api/artifacts/:idOrSlug/annotations` — Body: `{ anchor, body, authorType?, authorLabel? }` → `201 { annotation, notifiedWatchers }`
- `POST /api/annotations/:annotationId/replies` — Body: `{ body, authorType?, authorLabel? }` → `{ annotation, notifiedWatchers }`
- `POST /api/annotations/:annotationId/resolve` — Body: `{ resolved: boolean, note?, authorType?, authorLabel? }` → `{ annotation }`
- `DELETE /api/annotations/:annotationId` → `{ ok: true }`

An `anchor` says what a comment is about. Without one, it is about the whole artifact.
- Some words are enough: `{ "type": "text", "quote": "retries three times" }`. So is a place in the source, `{ "type": "text", "line": 42 }` with `filePath` unless it is the main file, or a slide, `{ "type": "text", "slideIndex": 2 }`, counted from 0. If the words are there more than once, quote more of them or add their `line`.
- Agents get `400 WRONG_PLACE` with the reason if there is no such place.
- A comment stays with its words when the text around them changes. For that, `before`, `after` and `near` (0 for the start of the text, 1 for its end) are stored along with them, and of a passage over 500 characters only the beginning, with the number of all its letters and digits as `length`. In answers, `filePath`, `line` and `slideIndex` always say where the words are now, and `quoteNote` tells if they were changed or removed, or if it isn't certain which of several places is meant.
- `selector`, `tagName` and the positions in percent and pixels come from clicks on a rendered artifact.

### Feedback Queue & Prompt Generation
- `GET /api/artifacts/:idOrSlug/feedback/prompt?summary=...` → `{ prompt: string }`
- `POST /api/artifacts/:idOrSlug/feedback` — Body: `{ summary?, threadId?, includeDiff?, annotationIds? }` → `201 { dispatch, bridge, notifiedWatchers }`. Wakes active `/wait` & `/events` agent watchers, queues feedback for MCP `read_feedback`, and optionally pushes to `ATELIER_T3_DISPATCH_URL`.
- `GET /api/artifacts/:idOrSlug/feedback` → `{ dispatches: FeedbackDispatch[] }`

### Event Subscriptions & Agent Watchers
- `GET /api/artifacts/:idOrSlug/wait?after=<seq>&events=annotation_created,annotation_replied,feedback_dispatched&timeout=300&agent=Agent` — One-shot blocking watcher (zero polling, zero idle tokens). Wakes immediately with `{ timedOut, artifactId, slug, cursor, events, openAnnotations, diff, prompt }` on human comments, replies, or **Send to agent** clicks. `events` are those since `after`: the latest 100, and `earlierEvents` says how many came before them. `diff` is what people changed since the last version of an agent, or `null`. Ignores agent-authored events by default (`includeAgent=1` to include). Surfaces `● Agent listening` live in the UI while connected. `timeout` is in seconds, 300 by default and at most a day. `timedOut: true` says that nothing has happened, because the time is up or the server is restarting. While it waits, a space arrives every 20 seconds, so that proxies and clients don't hang up. If the artifact goes to Trash meanwhile, the answer is `{ error, code: "IN_TRASH" }`.
- `GET /api/artifacts/:idOrSlug/events?after=<seq>&events=...&agent=Agent` — Standard Server-Sent Events (`text/event-stream`) subscription stream emitting `connected`, `annotation_created`, `annotation_replied`, `annotation_resolved`, `feedback_dispatched`, and `revision_created` with `Last-Event-ID` support and 20s keepalives.

### Binary Assets & Artifact-Scoped KV
- `POST /api/artifacts/:idOrSlug/assets` — Accepts `multipart/form-data` (`file`, repeatable) or JSON `{ filename, mimeType?, base64 }` → `201 { asset, assets }`.
- `DELETE /api/assets/:assetId` → `{ ok: true }`
- `GET /blob/:token/:filename` — Serves an asset or a shared file with `Access-Control-Allow-Origin: *`, `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`. `Range` gets a part of it, so a page can jump in a video or read a large file piece by piece. The address never leads to anything else, so browsers keep what they have. Everything but images, audio, video, fonts and 3D models is a download, SVG included.
- `GET /api/artifacts/:idOrSlug/kv` → `{ entries: KvEntry[] }`
- `GET /api/artifacts/:idOrSlug/kv/:key` → `{ key, found, value }`
- `PUT /api/artifacts/:idOrSlug/kv/:key` — Body: `{ value }` (512 KB max) → `{ entry }`. Pages that are open hear of it at once through `atelier.storage.onChange`.
- `DELETE /api/artifacts/:idOrSlug/kv/:key` → `{ deleted }`

### Backups
- `GET /api/backups` → `{ enabled: false }`, or `{ enabled, running, lastBackupAt, error, snapshots, oldestAt, folder, intervalMinutes, freeBytes, lowDisk, missing }`. `missing` lists uploads (`<artifact or project>/<file>`) that are gone or damaged and that no backup has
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
| `update_artifact` | Update metadata or files (`content` for the main file, `files` for others). Streams CRDT deltas live without clobbering human cursors, and refuses to undo what people changed unless `ifVersion` shows that you know of it. |
| `patch_artifact` | Targeted `{ oldStr, newStr, replaceAll? }` edits on `filePath` (defaults to `entryFile`). Returns surrounding conflict snippet if stale. |
| `get_artifact` | Read metadata, live files (or pinned `version`), revisions, assets, shared project files, backlinks, and URLs. For large files, `outline: true` lists headings and sizes, and `lines: { from, to }` reads one part. |
| `list_artifacts` | Filter by `project`, `threadId`, `kind`, `limit`, or search contents with `query` (returns a matching snippet). `total` says if there are more. |
| `duplicate_artifact` | Copy the latest files and assets into a new private artifact. |
| `delete_artifact` | Move an artifact to Trash (restorable for 30 days). |
| `list_projects` | List projects with descriptions and counts. |
| `manage_project` | Create a project, or change its name or description. |
| `project_files` | `list`, `get`, `put`, or `delete` files shared across a project as `@project/<path>`. |
| `undelete_artifact` | Take an artifact back out of Trash. |
| `restore_revision` | Restore a previous version into a new head revision and sync live editors. |
| `get_diff` | Compact unified diff (`fromVersion`, `toVersion`, `additions`, `deletions`, `changedFiles`, `unified`), of one file with `filePath`. By default what people changed since the last version of an agent. |
| `read_feedback` | Open comments and pinned threads, how much people changed since the last version of an agent (`null` if nothing), recent dispatches, and all of it as `formattedMarkdown`. |
| `create_annotation` | Post an agent comment or question without editing content. With an `anchor` it is about some words, a line or a slide. |
| `reply_annotation` | Reply inside an existing comment/annotation thread. |
| `resolve_annotation` | Resolve or reopen a thread with an optional final reply `note`. |
| `upload_asset` | Attach `.glb`, images, JSON, etc. via `base64` (MIME auto-inferred from extension; `localPath` requires `ATELIER_LOCAL_ASSET_ROOTS`). |
| `artifact_kv` | `list`, `get`, `set`, or `delete` persisted `window.atelier.storage` keys. |
| `set_share` | Set `private`, `unlisted`, or `public` visibility (and optional custom `slug`). |

Creating, updating, patching and restoring return a receipt with `buildError` (React, 3D and TSX decks that do not compile) and `warnings` (files an artifact asks for and does not have, module scripts that cannot run, links to pages it does not have, and sites that pages may not load from). The REST endpoints tell the same to callers with `authorType: "agent"`, the default. Replies are capped at about 80,000 characters of content; larger files are listed in `omittedFiles` with a download command.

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

`roomEpoch` names the live document. It is stored with the artifact and outlives a restart of the server. To never lose an edit, a client:

1. counts its changes in `seq` and keeps each one until its `yjs_ack` was followed by a `save_state` with `isSaved: true`;
2. applies the `init` it gets after reconnecting and, if the `roomEpoch` is the same, sends everything the server is missing;
3. merges its text into the new document if the `roomEpoch` is another one, for example after a backup was restored.

A message can have up to 64 MiB; a longer one ends the connection. Stored text always uses `\n` line ends, and `\r\n` is converted on arrival.

### Library changes (`/ws/workspace`)

The server sends `{ "type": "changed" }` when something in the library changed. It carries no details, so fetch what you show again. `ping` → `pong`.

Both sockets ignore whatever follows in the path, as in `/ws/workspace/<tab>` and `/ws/artifact/<tab>?artifactId=<idOrSlug>`. The studio puts a tab id there, because Firefox makes a path wait longer after each failed connection. For the same reason it asks `GET /api/health` or for the artifact's excerpt before it tries a failed connection again.

---

## 5. Pages in the Sandbox

`html`, `react`, `3d`, and TSX `deck` artifacts run in `srcdoc` iframes with an opaque origin. The studio gives back what that takes from a page:

- **Files by name.** Addresses in HTML, CSS and scripts, and what a script asks for as it runs (`fetch`, `XMLHttpRequest`, `Worker`, `Audio`, `src`, `innerHTML`, …), lead to the artifact's own files. `img/logo.png` finds `img/logo.png`, `img_logo.png` or `logo.png`, and `@project/<path>` a shared file. A module script and all it imports, also TypeScript, JSON and CSS, become one.
- **Storage.** `localStorage` and `sessionStorage` are kept in the reader's browser for each artifact, up to 5 MB each. Cookies last as long as the page is open.
- **Links.** `#parts` and Back work. `/a/<slug>` opens another artifact, `/s/<slug>` for visitors. Other sites open in a new tab.
- **The rest.** Copying, dialogs, downloads, forms, `location.reload()` and the studio's shortcuts work as well.

Scripts, styles, frames and requests may only reach the artifact's own files, `esm.sh`, `cdn.jsdelivr.net`, `unpkg.com` and Google Fonts. `ATELIER_ALLOWED_CDNS` replaces the three sites with a list of your own, separated by spaces. Images, audio and video may come from any `https:` site.

`window.atelier` is available from the start:

```ts
window.atelier.artifact          // { id, slug, title, kind, version }
window.atelier.theme             // "light" | "dark"
window.atelier.onThemeChange(cb) // returns unsubscribe()
window.atelier.assets.url(name)  // address of one of the artifact's files
window.atelier.project.files     // { "data/readings.json": url, ... }
window.atelier.project.url(path) // address of a shared project file
// Shared by everyone in the studio. Visitors of /s/ have their own, in their browser.
await window.atelier.storage.get(key)
await window.atelier.storage.set(key, value)
await window.atelier.storage.delete(key)
await window.atelier.storage.list()
window.atelier.storage.onChange((key, value) => {}) // somebody else changed or removed it; returns unsubscribe()
```
