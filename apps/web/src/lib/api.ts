import type {
  AnnotationAnchor,
  AnnotationThread,
  ArtifactDetail,
  ArtifactKind,
  ArtifactSummary,
  AssetItem,
  FeedbackDispatch,
  KvEntry,
  PresenceActor,
  TreeDiff,
  Visibility,
} from "@atelier/shared";

export interface SessionInfo {
  mode: "local" | "production";
  authenticated: boolean;
  publicUrl: string;
  t3DispatchConfigured: boolean;
  version?: string;
}

export interface ArtifactBundleResponse {
  artifact: ArtifactDetail;
  annotations: AnnotationThread[];
  diff: { fromVersion: number; toVersion: number; diff: TreeDiff } | null;
  kv: KvEntry[];
  presence: PresenceActor[];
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
  updatedAt: string;
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { "content-type": "application/json" }),
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      typeof data?.error === "string"
        ? data.error
        : data?.error
          ? JSON.stringify(data.error)
          : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export const api = {
  session: () => reqJson<SessionInfo>("/api/auth/session"),
  login: (secret: string) =>
    reqJson<{ ok: boolean; authenticated: boolean }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ secret }),
    }),
  logout: () => reqJson<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),

  listArtifacts: (params?: { q?: string; kind?: string; project?: string; threadId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.kind) qs.set("kind", params.kind);
    if (params?.project) qs.set("project", params.project);
    if (params?.threadId) qs.set("threadId", params.threadId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return reqJson<{ artifacts: ArtifactSummary[] }>(`/api/artifacts${suffix}`);
  },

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

  getArtifact: (idOrSlug: string, version?: number) => {
    const suffix = version !== undefined ? `?v=${version}` : "";
    return reqJson<ArtifactBundleResponse>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}${suffix}`
    );
  },

  updateArtifact: (
    idOrSlug: string,
    body: {
      title?: string;
      project?: string | null;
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

  deleteArtifact: (idOrSlug: string) =>
    reqJson<{ ok: boolean }>(`/api/artifacts/${encodeURIComponent(idOrSlug)}`, {
      method: "DELETE",
    }),

  checkpoint: (idOrSlug: string, message?: string) =>
    reqJson<{ saved: boolean; artifact: ArtifactDetail }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/checkpoint`,
      { method: "POST", body: JSON.stringify({ message }) }
    ),

  restoreRevision: (idOrSlug: string, version: number) =>
    reqJson<{ artifact: ArtifactDetail }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/revisions/${version}/restore`,
      { method: "POST" }
    ),

  getDiff: (idOrSlug: string, from?: number, to?: number) => {
    const qs = new URLSearchParams();
    if (from !== undefined) qs.set("from", String(from));
    if (to !== undefined) qs.set("to", String(to));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return reqJson<{ fromVersion: number; toVersion: number; diff: TreeDiff }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/diff${suffix}`
    );
  },

  setShare: (idOrSlug: string, visibility: Visibility, slug?: string) =>
    reqJson<{ artifact: ArtifactDetail; shareUrl: string | null }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/share`,
      { method: "POST", body: JSON.stringify({ visibility, slug }) }
    ),

  renderSandbox: (
    idOrSlug: string,
    body: {
      files?: Record<string, string>;
      version?: number;
      theme: "light" | "dark";
      nonce: string;
    }
  ) =>
    reqJson<{ nonce: string; html: string; compileMs: number; cached: boolean }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/sandbox`,
      { method: "POST", body: JSON.stringify(body) }
    ),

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

  uploadAsset: (idOrSlug: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return reqJson<{ asset: AssetItem }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/assets`,
      { method: "POST", body: form }
    );
  },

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

  setKv: (idOrSlug: string, key: string, value: unknown) =>
    reqJson<{ entry: KvEntry }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/kv/${encodeURIComponent(key)}`,
      { method: "PUT", body: JSON.stringify({ value }) }
    ),

  deleteKv: (idOrSlug: string, key: string) =>
    reqJson<{ deleted: boolean }>(
      `/api/artifacts/${encodeURIComponent(idOrSlug)}/kv/${encodeURIComponent(key)}`,
      { method: "DELETE" }
    ),

  // Public unauthenticated routes
  getPublicArtifact: (slug: string, version?: number) => {
    const suffix = version !== undefined ? `?v=${version}` : "";
    return reqJson<PublicArtifact>(
      `/api/public/artifacts/${encodeURIComponent(slug)}${suffix}`
    );
  },

  renderPublicSandbox: (slug: string, theme: "light" | "dark", nonce: string, version?: number) => {
    const qs = new URLSearchParams({ theme, nonce });
    if (version !== undefined) qs.set("v", String(version));
    return reqJson<{ nonce: string; html: string; compileMs: number; cached: boolean }>(
      `/api/public/artifacts/${encodeURIComponent(slug)}/sandbox?${qs.toString()}`
    );
  },
};
