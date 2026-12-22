import React, { useEffect, useMemo, useState } from "react";
import type { ArtifactKind, ArtifactSummary } from "@atelier/shared";
import { LayoutGrid, List, Search, X } from "lucide-react";
import { api } from "../../lib/api.js";
import { KIND_LABEL } from "../../lib/format.js";
import { usePref } from "../../lib/prefs.js";

type Sort = "updated" | "created" | "title";

export interface ArtifactFilter {
  query: string;
  setQuery: (q: string) => void;
  kind: ArtifactKind | "";
  setKind: (k: ArtifactKind | "") => void;
  sort: Sort;
  setSort: (s: Sort) => void;
  layout: "grid" | "list";
  setLayout: (l: "grid" | "list") => void;
  /** Kinds present in the unfiltered set. */
  kinds: ArtifactKind[];
  results: ArtifactSummary[];
  filtering: boolean;
}

/** Filters a list in the browser, and asks the server's full-text index when there is a query. */
export function useArtifactFilter(source: ArtifactSummary[]): ArtifactFilter {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<ArtifactKind | "">("");
  const [sort, setSort] = usePref<Sort>("atelier_sort", "updated");
  const [layout, setLayout] = usePref<"grid" | "list">("atelier_layout", "grid");
  const [hits, setHits] = useState<ArtifactSummary[] | null>(null);
  const q = query.trim();

  useEffect(() => {
    if (!q) {
      setHits(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      api.listArtifacts({ q }).then(
        (res) => live && setHits(res.artifacts),
        () => {}
      );
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, source]);

  const kinds = useMemo(() => [...new Set(source.map((a) => a.kind))].sort(), [source]);
  const results = useMemo(() => {
    const byId = new Map(source.map((a) => [a.id, a]));
    // Search order is relevance, so sorting only applies without a query.
    const base =
      q && hits
        ? hits.flatMap((h) => (byId.has(h.id) ? [{ ...byId.get(h.id)!, snippet: h.snippet }] : []))
        : q
          ? source.filter((a) => a.title.toLowerCase().includes(q.toLowerCase()))
          : [...source].sort((a, b) =>
              sort === "title"
                ? a.title.localeCompare(b.title)
                : sort === "created"
                  ? b.createdAt.localeCompare(a.createdAt)
                  : b.updatedAt.localeCompare(a.updatedAt)
            );
    return kind ? base.filter((a) => a.kind === kind) : base;
  }, [source, hits, q, kind, sort]);

  return {
    query,
    setQuery,
    kind,
    setKind,
    sort,
    setSort,
    layout,
    setLayout,
    kinds,
    results,
    filtering: Boolean(q || kind),
  };
}

export const Toolbar: React.FC<{ filter: ArtifactFilter; placeholder: string }> = ({ filter: f, placeholder }) => (
  <div className="flex flex-wrap items-center gap-2">
    <div className="relative flex-1 min-w-[200px] max-w-md">
      <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--fg-muted)] pointer-events-none" />
      <input
        type="text"
        value={f.query}
        onChange={(e) => f.setQuery(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && f.setQuery("")}
        placeholder={placeholder}
        aria-label={placeholder}
        className="sp-input !pl-8 !pr-8"
      />
      {f.query && (
        <button
          type="button"
          onClick={() => f.setQuery("")}
          aria-label="Clear search"
          className="sp-icon-btn absolute right-1 top-1/2 -translate-y-1/2 !min-w-6 !h-6"
        >
          <X size={13} />
        </button>
      )}
    </div>
    {f.kinds.length > 1 && (
      <select
        value={f.kind}
        onChange={(e) => f.setKind(e.target.value as ArtifactKind | "")}
        aria-label="Filter by type"
        className="sp-select !w-auto"
      >
        <option value="">All types</option>
        {f.kinds.map((k) => (
          <option key={k} value={k}>
            {KIND_LABEL[k]}
          </option>
        ))}
      </select>
    )}
    <select
      value={f.sort}
      onChange={(e) => f.setSort(e.target.value as Sort)}
      aria-label="Sort by"
      disabled={Boolean(f.query.trim())}
      className="sp-select !w-auto disabled:opacity-50"
    >
      <option value="updated">Last updated</option>
      <option value="created">Newest</option>
      <option value="title">Title</option>
    </select>
    <div className="sp-seg" role="group" aria-label="Layout">
      {(["grid", "list"] as const).map((l) => (
        <button
          key={l}
          type="button"
          data-active={f.layout === l}
          aria-pressed={f.layout === l}
          aria-label={l === "grid" ? "Grid" : "List"}
          title={l === "grid" ? "Grid" : "List"}
          onClick={() => f.setLayout(l)}
          className="!px-2 !py-1.5"
        >
          {l === "grid" ? <LayoutGrid size={13} /> : <List size={13} />}
        </button>
      ))}
    </div>
  </div>
);
