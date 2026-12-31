import {
  formatBytes,
  type ActivityItem,
  type AnnotationAnchor,
  type AnnotationThread,
  type ArtifactDetail,
  type ArtifactKind,
  type ArtifactSummary,
  type AssetItem,
  type BackupStatus,
  type FeedbackDispatch,
  type InboxThread,
  type KvEntry,
  type ProjectFile,
  type ProjectSummary,
  type VersionDiff,
  type Visibility,
} from "@atelier/shared";

export interface SessionInfo {
  mode: "local" | "production";
  authenticated: boolean;
  publicUrl: string;
  t3DispatchConfigured: boolean;
  /** How large an uploaded file can be. */
  maxFileBytes: number;
  version?: string;
}

export interface ArtifactBundle {
  artifact: ArtifactDetail;
  annotations: AnnotationThread[];
}

export interface PublicArtifact {
  id: string;
  slug: string;
  title: string;
  kind: ArtifactKind;
  entryFile: string;
  visibility: Visibility;
  latestVersion: number;
  files: Record<string, string>;
  assets: AssetItem[];
  /** Only the shared project files this artifact references. */
  projectFiles: ProjectFile[];
  updatedAt: string;
}

/** Who is in an artifact right now, keyed by artifact id. */
export type ActiveArtifacts = Record<string, { agents: string[]; humans: number }>;

export interface SandboxPage {
  nonce: string;
  html: string;
  compileMs: number;
  cached: boolean;
  /** Set when this page will send back a picture for the library: the version it shows. */
  pictureOf: number | null;
}

/** A request that failed. `status` is null when no answer arrived. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code?: string
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** The server doesn't know this browser, or no longer does. */
export const isSignedOut = (err: unknown): boolean => err instanceof ApiError && err.code === "UNAUTHORIZED";

/** Whether the same request may work in a moment: there is no connection, or the server is just starting. */
export const isTemporary = (err: unknown): boolean =>
  err instanceof ApiError && (err.status === null || [502, 503, 504].includes(err.status));

/** A download that stays silent this long is dead, e.g. because the computer slept. */
const SILENCE_MS = 20_000;
/** The slowest upload that is still worth waiting for. */
const SLOWEST_BYTES_PER_MS = 10;

/** Reads an answer to the end. Gives up when nothing more arrives, which browsers can take many minutes to do. */
async function download(url: string, init: RequestInit): Promise<{ res: Response; text: string }> {
  const abort = new AbortController();
  let timer = setTimeout(() => abort.abort(), SILENCE_MS);
  try {
    const res = await fetch(url, { ...init, signal: abort.signal });
    const decoder = new TextDecoder();
    const reader = res.body?.getReader();
    let text = "";
    for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
      text += decoder.decode(part.value, { stream: true });
      clearTimeout(timer);
      timer = setTimeout(() => abort.abort(), SILENCE_MS);
    }
    return { res, text: text + decoder.decode() };
  } finally {
    clearTimeout(timer);
  }
}

async function send(url: string, init: RequestInit): Promise<{ res: Response; text: string }> {
  const res = await fetch(url, init);
  return { res, text: await res.text() };
}

const LOGIN = "/api/auth/login";

/** Atelier says why it refuses something. An error without a reason comes from a server in front of it. */
function withoutReason(status: number): string {
  if (status === 413) return "The server in front of Atelier doesn't let files this large through";
  if ([502, 503, 504].includes(status)) return `The server isn't answering right now (HTTP ${status})`;
  return `HTTP ${status}`;
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const options: RequestInit = {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { "content-type": "application/json" }),
      ...(init?.headers ?? {}),
    },
  };
  // An upload can be silent for as long as it takes, so only the others are timed.
  const { res, text } = await (init?.method ? send : download)(url, options).catch(() => {
    throw new ApiError("Can't reach the server", null);
  });
  let data: { error?: unknown; code?: string } | undefined;
  try {
    data = JSON.parse(text);
  } catch {
    if (res.ok) throw new ApiError("The server's answer was cut off", null);
  }
  if (!res.ok) {
    const error = data?.error;
    const message = typeof error === "string" ? error : error ? JSON.stringify(error) : withoutReason(res.status);
    const failure = new ApiError(message, res.status, data?.code);
    // The server's own words are for agents.
    if (isSignedOut(failure) && url !== LOGIN) failure.message = "You're signed out. Sign in from another tab, then try again.";
    throw failure;
  }
  return data as T;
}

let maxFileBytes = Infinity;

function formWith(file: File, name = file.name): FormData {
  // The server says so as well, but a browser is still sending then and only sees that the connection ends.
  if (file.size > maxFileBytes) {
    throw new ApiError(`Too large: ${formatBytes(file.size)}. A file can have up to ${formatBytes(maxFileBytes)}.`, 413);
  }
  const form = new FormData();
  form.append("file", file, name);
  return form;
}

export const api = {
  health: () => reqJson<{ ok: boolean }>("/api/health"),
  session: async () => {
    const session = await reqJson<SessionInfo>("/api/auth/session");
    ({ maxFileBytes } = session);
    return session;
  },
  login: (secret: string) =>
    reqJson<{ ok: boolean; authenticated: boolean }>(LOGIN, {
      method: "POST",
      body: JSON.stringify({ secret }),
    }),
  logout: () => reqJson<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),

  listArtifacts: (
    params: { q?: string; project?: string; kind?: ArtifactKind; starred?: boolean; trashed?: boolean; limit?: number } = {}
  ) => {
    const qs = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) if (value) qs.set(name, value === true ? "1" : String(value));
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    return reqJson<{ artifacts: ArtifactSummary[]; total: number; active: ActiveArtifacts }>(`/api/artifacts${suffix}`);
  },

  getExcerpt: (id: string) => reqJson<{ content: string }>(`/api/artifacts/${encodeURIComponent(id)}/excerpt`),

  savePreview: (
    idOrSlug: string,
    image: Blob,
    of: { theme: "light" | "dark"; version: number; viewportWidth: number; isDraft?: boolean }
  ) => {
    const qs = new URLSearchParams({ theme: of.theme, version: String(of.version), viewportWidth: String(of.viewportWidth) });
    if (of.isDraft) qs.set("draft", "1");
    return reqJson<{ saved: boolean }>(`/api/artifacts/${encodeURIComponent(idOrSlug)}/preview?${qs}`, {
      method: "PUT",
      headers: { "content-type": image.type },
      body: image,
    });
  },

  listInbox: () => reqJson<{ threads: InboxThread[] }>("/api/inbox"),

  backups: () => reqJson<BackupStatus>("/api/backups"),
  backUpNow: () => reqJson<BackupStatus>("/api/backups", { method: "POST" }),

  listActivity: (params: { project?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.project) qs.set("project", params.project);
    if (params.limit) qs.set("limit", String(params.limit));
    return reqJson<{ items: ActivityItem[] }>(`/api/activity?${qs.toString()}`);
  },

  listProjects: () => reqJson<{ projects: ProjectSummary[] }>("/api/projects"),

  getProject: (slug: string) =>
    reqJson<{ project: ProjectSummary; files: ProjectFile[] }>(`/api/projects/${encodeURIComponent(slug)}`),

  createProject: (body: { name: string; description?: string }) =>
    reqJson<{ project: ProjectSummary }>("/api/projects", { method: "POST", body: JSON.stringify(body) }),

  updateProject: (slug: string, body: { name?: string; description?: string }) =>
    reqJson<{ project: ProjectSummary }>(`/api/projects/${encodeURIComponent(slug)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  deleteProject: (slug: string) =>
    reqJson<{ ok: boolean }>(`/api/projects/${encodeURIComponent(slug)}`, { method: "DELETE" }),

  uploadProjectFile: (slug: string, file: File, path?: string) =>
    reqJson<{ file: ProjectFile }>(`/api/projects/${encodeURIComponent(slug)}/files`, {
      method: "POST",
      body: formWith(file, path),
    }),

  deleteProjectFile: (slug: string, path: string) =>
    reqJson<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(slug)}/files/${path.split("/").map(encodeURIComponent).join("/")}`,
      { method: "DELETE" }
    ),

  createArtifact: (body: {
    title: string;
    kind: ArtifactKind;
    files?: Record<string, string>;
    content?: string;
    project?: string;
    threadId?: string;
    visibility?: Visibility;
    authorType?: "human" | "agent";
    authorLabel?: string;
  }) =>
    reqJson<{ artifact: ArtifactDetail }>("/api/artifacts", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  /** `have`: tags of texts that `files` can leave out. */
  getArtifact: (idOrSlug: string, { version, have = [] }: { version?: number; have?: string[] } = {}) => {
    const qs = new URLSearchParams();
    if (version !== undefined) qs.set("v", String(version));
    if (have.length > 0) qs.set("have", have.join(","));
    return reqJson<ArtifactBundle & { fileTags: Record<string, string> }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}${qs.size > 0 ? `?${qs}` : ""}`
    );
  },

  updateArtifact: (
    idOrSlug: string,
    body: {
      title?: string;
      project?: string | null;
      starred?: boolean;
      threadId?: string | null;
      files?: Record<string, string>;
      deleteFiles?: string[];
      replaceAll?: boolean;
      authorType?: "human" | "agent";
      authorLabel?: string;
      message?: string;
    }
  ) =>
    reqJson<{ artifact: ArtifactDetail }>(`/api/artifacts/${encodeURIComponent(idOrSlug)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  duplicateArtifact: (idOrSlug: string, authorLabel: string) =>
    reqJson<{ artifact: ArtifactDetail }>(`/api/artifacts/${encodeURIComponent(idOrSlug)}/duplicate`, {
      method: "POST",
      body: JSON.stringify({ authorLabel }),
    }),

  trashArtifact: (idOrSlug: string) =>
    reqJson<{ ok: boolean }>(`/api/artifacts/${encodeURIComponent(idOrSlug)}`, { method: "DELETE" }),

  untrashArtifact: (idOrSlug: string) =>
    reqJson<{ artifact: ArtifactDetail }>(`/api/artifacts/${encodeURIComponent(idOrSlug)}/untrash`, {
      method: "POST",
    }),

  purgeArtifact: (idOrSlug: string) =>
    reqJson<{ ok: boolean }>(`/api/artifacts/${encodeURIComponent(idOrSlug)}?permanent=1`, {
      method: "DELETE",
    }),

  checkpoint: (idOrSlug: string, message?: string) =>
    reqJson<{ saved: boolean; artifact: ArtifactDetail }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/checkpoint`,
      { method: "POST", body: JSON.stringify({ message }) }
    ),

  restoreRevision: (idOrSlug: string, version: number, authorLabel: string) =>
    reqJson<{ artifact: ArtifactDetail }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/revisions/${version}/restore`,
      { method: "POST", body: JSON.stringify({ authorLabel }) }
    ),

  getDiff: (idOrSlug: string, from?: number, to?: number) => {
    const qs = new URLSearchParams();
    if (from !== undefined) qs.set("from", String(from));
    if (to !== undefined) qs.set("to", String(to));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return reqJson<VersionDiff>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/diff${suffix}`
    );
  },

  setShare: (
    idOrSlug: string,
    body: { visibility: Visibility; slug?: string; shareHistory?: boolean }
  ) =>
    reqJson<{ artifact: ArtifactDetail; shareUrl: string | null }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/share`,
      { method: "POST", body: JSON.stringify(body) }
    ),

  renderSandbox: (
    idOrSlug: string,
    body: {
      files?: Record<string, string>;
      version?: number;
      theme: "light" | "dark";
    }
  ) =>
    reqJson<SandboxPage>(`/api/artifacts/${encodeURIComponent(idOrSlug)}/sandbox`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  createAnnotation: (
    idOrSlug: string,
    body: {
      anchor: AnnotationAnchor;
      body: string;
      authorLabel?: string;
    }
  ) =>
    reqJson<{ annotation: AnnotationThread; notifiedWatchers?: number }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/annotations`,
      {
        method: "POST",
        body: JSON.stringify({
          authorType: "human",
          authorLabel: body.authorLabel ?? "You",
          anchor: body.anchor,
          body: body.body,
        }),
      }
    ),

  replyAnnotation: (annotationId: string, body: string, authorLabel = "You") =>
    reqJson<{ annotation: AnnotationThread; notifiedWatchers?: number }>(
      `/api/annotations/${encodeURIComponent(annotationId)}/replies`,
      {
        method: "POST",
        body: JSON.stringify({ authorType: "human", authorLabel, body }),
      }
    ),

  resolveAnnotation: (
    annotationId: string,
    resolved: boolean,
    note?: string,
    authorLabel = "You"
  ) =>
    reqJson<{ annotation: AnnotationThread }>(
      `/api/annotations/${encodeURIComponent(annotationId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify({ resolved, authorType: "human", authorLabel, note }),
      }
    ),

  deleteAnnotation: (annotationId: string) =>
    reqJson<{ ok: boolean }>(`/api/annotations/${encodeURIComponent(annotationId)}`, {
      method: "DELETE",
    }),

  getFeedbackPrompt: (idOrSlug: string, summary?: string) => {
    const qs = summary ? `?summary=${encodeURIComponent(summary)}` : "";
    return reqJson<{ prompt: string }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/feedback/prompt${qs}`
    );
  },

  dispatchFeedback: (
    idOrSlug: string,
    body: { summary?: string; threadId?: string; includeDiff?: boolean }
  ) =>
    reqJson<{
      dispatch: FeedbackDispatch;
      bridge: { delivered: boolean; reason?: string };
      notifiedWatchers?: number;
    }>(`/api/artifacts/${encodeURIComponent(idOrSlug)}/feedback`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  uploadAsset: (idOrSlug: string, file: File, name?: string) =>
    reqJson<{ asset: AssetItem }>(`/api/artifacts/${encodeURIComponent(idOrSlug)}/assets`, {
      method: "POST",
      body: formWith(file, name),
    }),

  deleteAsset: (assetId: string) =>
    reqJson<{ ok: boolean }>(`/api/assets/${encodeURIComponent(assetId)}`, {
      method: "DELETE",
    }),

  listKv: (idOrSlug: string) =>
    reqJson<{ entries: KvEntry[] }>(`/api/artifacts/${encodeURIComponent(idOrSlug)}/kv`),

  getKv: (idOrSlug: string, key: string) =>
    reqJson<{ key: string; found: boolean; value: unknown }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/kv/${encodeURIComponent(key)}`
    ),

  /** `from` comes back with the message that the entry has changed. */
  setKv: (idOrSlug: string, key: string, value: unknown, from?: string) => {
    const body = JSON.stringify({ value, from });
    return reqJson<{ entry: KvEntry }>(`/api/artifacts/${encodeURIComponent(idOrSlug)}/kv/${encodeURIComponent(key)}`, {
      method: "PUT",
      body,
      signal: AbortSignal.timeout(SILENCE_MS + body.length / SLOWEST_BYTES_PER_MS),
    });
  },

  deleteKv: (idOrSlug: string, key: string, from?: string) =>
    reqJson<{ deleted: boolean }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/kv/${encodeURIComponent(key)}${from ? `?from=${from}` : ""}`,
      { method: "DELETE", signal: AbortSignal.timeout(SILENCE_MS) }
    ),

  // Public unauthenticated routes
  getPublicArtifact: (slug: string, version?: number) => {
    const suffix = version !== undefined ? `?v=${version}` : "";
    return reqJson<PublicArtifact>(
      `/api/public/artifacts/${encodeURIComponent(slug)}${suffix}`
    );
  },

  renderPublicSandbox: (slug: string, { theme, version }: { theme: "light" | "dark"; version?: number }) => {
    const qs = new URLSearchParams({ theme });
    if (version !== undefined) qs.set("v", String(version));
    return reqJson<SandboxPage>(`/api/public/artifacts/${encodeURIComponent(slug)}/sandbox?${qs.toString()}`);
  },
};
