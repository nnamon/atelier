import React, { useEffect, useMemo, useState } from "react";
import type { ArtifactKind, ArtifactSummary } from "@atelier/shared";
import {
  Globe,
  Lock,
  MessageSquare,
  Moon,
  Plus,
  Search,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api.js";
import { ARTIFACT_TEMPLATES } from "../lib/templates.js";

interface LibraryPageProps {
  theme: "light" | "dark";
  embedMode?: boolean;
  appVersion: string;
  serverMode?: "local" | "production";
  onToggleTheme: () => void;
  onOpenArtifact: (slug: string) => void;
  showLogout?: boolean;
  onLogout?: () => void;
}

const KIND_FILTERS: Array<{ id: "all" | ArtifactKind; label: string }> = [
  { id: "all", label: "All" },
  { id: "markdown", label: "Markdown" },
  { id: "react", label: "React" },
  { id: "deck", label: "Deck" },
  { id: "mermaid", label: "Diagram" },
  { id: "3d", label: "3D" },
  { id: "svg", label: "SVG" },
  { id: "html", label: "HTML" },
];

export const LibraryPage: React.FC<LibraryPageProps> = ({
  theme,
  embedMode = false,
  appVersion,
  serverMode,
  onToggleTheme,
  onOpenArtifact,
  showLogout,
  onLogout,
}) => {
  const [items, setItems] = useState<ArtifactSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | ArtifactKind>("all");
  const [projectFilter, setProjectFilter] = useState<string>("");
  const [createOpen, setCreateOpen] = useState(false);

  const [selectedTemplate, setSelectedTemplate] = useState(ARTIFACT_TEMPLATES[0]!);
  const [title, setTitle] = useState(ARTIFACT_TEMPLATES[0]!.title);
  const [project, setProject] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.listArtifacts({
        q: query.trim() || undefined,
        kind: kindFilter === "all" ? undefined : kindFilter,
        project: projectFilter || undefined,
      });
      setItems(res.artifacts);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load artifacts");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(load, 120);
    return () => clearTimeout(t);
  }, [query, kindFilter, projectFilter]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCreateOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const projects = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      if (item.project) set.add(item.project);
    }
    return Array.from(set).sort();
  }, [items]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setCreating(true);
    setCreateError(null);
    try {
      const { artifact } = await api.createArtifact({
        title: title.trim(),
        kind: selectedTemplate.kind,
        files: selectedTemplate.files,
        project: project.trim() || undefined,
        authorType: "human",
        authorLabel: "You",
      });
      setCreateOpen(false);
      onOpenArtifact(artifact.slug);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Failed to create artifact");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="w-full h-full flex flex-col bg-[var(--bg)] text-[var(--fg)] pt-safe pb-safe">
      <header className="h-11 px-3 sm:px-5 border-b border-[var(--border)] flex items-center justify-between gap-2 sm:gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-5 h-5 rounded-[2px] bg-[var(--accent)] text-[var(--accent-fg)] grid place-items-center shrink-0">
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
              <path
                d="M2.5 13.5L8 2.5L13.5 13.5M4.8 9.5H11.2"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <span className="text-[13px] font-semibold tracking-tight truncate">Navuln Atelier</span>
          <span
            data-testid="atelier-version"
            className="mono text-[10px] px-1.5 py-0.5 border border-[var(--border)] text-[var(--fg-muted)] shrink-0"
            title={`Navuln Atelier v${appVersion}`}
          >
            v{appVersion}
          </span>
          <span className="hidden sm:inline mono text-[10px] text-[var(--fg-muted)] border-l border-[var(--border)] pl-2.5 shrink-0">
            MCP /mcp
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleTheme}
            className="sp-btn sp-btn-ghost !px-2 !py-1.5"
            title="Toggle Light / Dark"
          >
            {theme === "dark" ? <Sun size={13} /> : <Moon size={13} />}
          </button>
          {showLogout && onLogout && (
            <button type="button" onClick={onLogout} className="sp-btn sp-btn-ghost !py-1.5">
              Sign out
            </button>
          )}
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="sp-btn sp-btn-solid !py-1.5"
          >
            <Plus size={13} />
            <span>
              New<span className="hidden sm:inline"> Artifact</span>
            </span>
          </button>
        </div>
      </header>

      {/* Filter & Search Bar */}
      <div className="px-3 sm:px-5 py-2.5 border-b border-[var(--border)] flex flex-col gap-2 shrink-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="relative flex-1 max-w-md">
            <Search
              size={13}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--fg-muted)] pointer-events-none"
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search artifacts, slugs, tags…"
              className="sp-input !pl-8 !py-1.5 text-[16px] md:text-[12px]"
            />
          </div>

          <div className="flex items-center gap-1 overflow-x-auto">
            {KIND_FILTERS.map((k) => (
              <button
                key={k.id}
                type="button"
                onClick={() => setKindFilter(k.id)}
                className={`px-2.5 py-1 text-[11px] font-semibold rounded-[2px] cursor-pointer whitespace-nowrap ${
                  kindFilter === k.id
                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                    : "text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
                }`}
              >
                {k.label}
              </button>
            ))}
          </div>
        </div>

        {(projects.length > 0 || projectFilter) && (
          <div className="flex items-center gap-1.5 overflow-x-auto text-[11px]">
            <span className="mono text-[10px] text-[var(--fg-muted)]">PROJECT:</span>
            <button
              type="button"
              onClick={() => setProjectFilter("")}
              className={`px-2 py-0.5 mono text-[10.5px] border cursor-pointer ${
                !projectFilter
                  ? "border-[var(--fg)] bg-[var(--bg-subtle)] text-[var(--fg)]"
                  : "border-[var(--border)] text-[var(--fg-muted)]"
              }`}
            >
              All
            </button>
            {projects.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setProjectFilter(p)}
                className={`px-2 py-0.5 mono text-[10.5px] border cursor-pointer ${
                  projectFilter === p
                    ? "border-[var(--fg)] bg-[var(--bg-subtle)] text-[var(--fg)]"
                    : "border-[var(--border)] text-[var(--fg-muted)]"
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Hairline Artifact Index */}
      <main className="flex-1 overflow-y-auto">
        {loadError && (
          <div className="px-4 py-3 border-b border-[var(--danger)] mono text-xs text-[var(--danger)] flex items-center justify-between">
            <span>{loadError}</span>
            <button type="button" onClick={load} className="sp-btn sp-btn-ghost !py-1">
              Retry
            </button>
          </div>
        )}

        {loading && items.length === 0 ? (
          <div className="p-10 text-center mono text-xs text-[var(--fg-muted)]">Loading…</div>
        ) : items.length === 0 ? (
          <div className="max-w-lg mx-auto px-6 py-16 text-center flex flex-col items-center gap-4">
            <div className="text-lg font-semibold tracking-tight">No artifacts yet</div>
            <p className="text-[13px] text-[var(--fg-muted)] leading-relaxed m-0">
              Create one here from a template—or connect T3 Code to{" "}
              <code className="mono px-1.5 py-0.5 bg-[var(--bg-subtle)] border border-[var(--border)]">
                {location.origin}/mcp
              </code>{" "}
              and ask an agent to publish directly to Atelier.
            </p>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="sp-btn sp-btn-solid !py-2 !px-4"
            >
              <Plus size={13} />
              Create First Artifact
            </button>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {items.map((item) => {
              const href = `/a/${encodeURIComponent(item.slug)}${embedMode ? "?embed=1" : ""}`;
              return (
                <div
                  key={item.id}
                  className="px-3 sm:px-5 py-3 hover:bg-[var(--bg-subtle)] flex items-center justify-between gap-3 transition-colors"
                >
                  <a
                    href={href}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                      e.preventDefault();
                      onOpenArtifact(item.slug);
                    }}
                    className="min-w-0 flex-1 no-underline text-inherit block"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[13.5px] font-semibold tracking-tight truncate">
                        {item.title}
                      </span>
                      <span className="mono text-[10px] uppercase px-1.5 py-0.5 border border-[var(--border)] text-[var(--fg-muted)] shrink-0">
                        {item.kind}
                      </span>
                      {item.project && (
                        <span className="hidden sm:inline mono text-[10px] text-[var(--fg-muted)] truncate">
                          {item.project}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 mt-1 mono text-[10.5px] text-[var(--fg-muted)]">
                      <span className="truncate">{item.slug}</span>
                      <span>v{item.latestVersion}</span>
                      <span>{new Date(item.updatedAt).toLocaleDateString()}</span>
                    </div>
                  </a>

                  <div className="flex items-center gap-3 shrink-0">
                    {item.openAnnotationCount > 0 && (
                      <span className="inline-flex items-center gap-1 mono text-[10.5px] text-[var(--fg)]">
                        <MessageSquare size={12} />
                        {item.openAnnotationCount}
                      </span>
                    )}
                    <span title={`Visibility: ${item.visibility}`} className="text-[var(--fg-muted)]">
                      {item.visibility === "private" ? (
                        <Lock size={12} />
                      ) : (
                        <Globe size={12} className="text-[var(--live)]" />
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!confirm(`Delete "${item.title}"?`)) return;
                        try {
                          await api.deleteArtifact(item.id);
                          load();
                        } catch (err) {
                          setLoadError(err instanceof Error ? err.message : "Delete failed");
                        }
                      }}
                      className="p-1.5 text-[var(--fg-muted)] hover:text-[var(--danger)] cursor-pointer"
                      title="Delete artifact"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <footer className="px-3 sm:px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 mono text-[10px] text-[var(--fg-muted)]">
          <span>Navuln Atelier v{appVersion}</span>
          <span>{serverMode ? `${serverMode} · ` : ""}MCP /mcp</span>
        </footer>
      </main>

      {/* New Artifact Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setCreateOpen(false)}
        >
          <form
            onSubmit={handleCreate}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg max-h-[90dvh] overflow-y-auto bg-[var(--bg)] border border-[var(--border)] p-5 flex flex-col gap-4 pb-safe"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold tracking-tight m-0">New Artifact</h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="p-1 text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {ARTIFACT_TEMPLATES.map((tpl) => {
                const active = tpl.kind === selectedTemplate.kind;
                return (
                  <button
                    key={tpl.kind}
                    type="button"
                    onClick={() => {
                      setSelectedTemplate(tpl);
                      setTitle(tpl.title);
                    }}
                    className={`text-left p-2.5 border cursor-pointer flex flex-col gap-0.5 ${
                      active
                        ? "border-[var(--fg)] bg-[var(--bg-subtle)]"
                        : "border-[var(--border)] hover:border-[var(--fg-muted)]"
                    }`}
                  >
                    <span className="text-[12px] font-semibold">{tpl.label}</span>
                    <span className="mono text-[10px] text-[var(--fg-muted)]">{tpl.ext}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-[11px] font-semibold text-[var(--fg-muted)]">Title</label>
              <input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="sp-input"
              />
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-[11px] font-semibold text-[var(--fg-muted)]">
                Project (optional)
              </label>
              <input
                value={project}
                onChange={(e) => setProject(e.target.value)}
                placeholder="e.g. atelier"
                className="sp-input"
              />
            </div>

            {createError && (
              <div className="mono text-[11px] text-[var(--danger)]">{createError}</div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="sp-btn sp-btn-ghost !py-2"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="sp-btn sp-btn-solid !py-2 !px-4"
              >
                {creating ? "Creating…" : "Create"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
