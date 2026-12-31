import React, { useEffect, useMemo, useState } from "react";
import type { ArtifactKind, ArtifactSummary } from "@atelier/shared";
import { LayoutGrid, List, Search, X } from "lucide-react";
import { api } from "../../lib/api.js";
import { KIND_LABEL } from "../../lib/format.js";
import { navigate } from "../../lib/nav.js";
import { savePlace, useStepState } from "../../lib/places.js";
import { usePref } from "../../lib/prefs.js";
import { ArtifactCollection } from "./ArtifactItems.js";

type Sort = "updated" | "created" | "title";

interface Asked {
  query: string;
  kind: ArtifactKind | "";
}
const NOTHING_ASKED: Asked = { query: "", kind: "" };
const askedIn = (list: string) => `filter:${list}`;

export const LIBRARY = "all";

/** Opens the library with everything that matches. */
export function searchLibrary(query: string): void {
  navigate("/all");
  savePlace(askedIn(LIBRARY), { query, kind: "" } satisfies Asked);
}

/** Nobody reads through more finds than this. */
const MAX_HITS = 200;

interface Hits {
  /** What was asked for. */
  request: string;
  artifacts: ArtifactSummary[];
  total: number;
  /** Set when the server can't be reached. */
  hasFailed?: boolean;
}

/** The latest answer, so that Back from one of its artifacts shows the same list at once. */
let latestHits: Hits | null = null;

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
  /** Says what the results lack, if anything. */
  note: string | null;
}

/** Filters a list in the browser, and asks the server's full-text index when there is a query. */
export function useArtifactFilter(
  source: ArtifactSummary[],
  list: string,
  scope: { project?: string; starred?: boolean } = {}
): ArtifactFilter {
  const [{ query, kind }, setAsked] = useStepState(askedIn(list), NOTHING_ASKED);
  const [sort, setSort] = usePref<Sort>("atelier_sort", "updated");
  const [layout, setLayout] = usePref<"grid" | "list">("atelier_layout", "grid");
  const q = query.trim();
  const search = { ...scope, q, kind: kind || undefined, limit: MAX_HITS };
  const request = JSON.stringify(search);
  const [hits, setHits] = useState(latestHits?.request === request ? latestHits : null);

  useEffect(() => {
    if (!q) {
      setHits(null);
      return;
    }
    let live = true;
    const timer = setTimeout(async () => {
      const answer = await api.listArtifacts(search).catch(() => ({ artifacts: [], total: 0, hasFailed: true }));
      if (live) setHits((latestHits = { request, ...answer }));
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [request, source]);

  const kinds = useMemo(() => [...new Set(source.map((a) => a.kind))].sort(), [source]);
  const results = useMemo(() => {
    const byId = new Map(source.map((a) => [a.id, a]));
    // Search order is relevance, so sorting only applies without a query.
    const base =
      q && hits && !hits.hasFailed
        ? hits.artifacts.flatMap((h) => (byId.has(h.id) ? [{ ...byId.get(h.id)!, snippet: h.snippet }] : []))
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

  const answer = q && hits?.request === request ? hits : null;
  const note = answer?.hasFailed
    ? "Can't reach the server, so only titles were searched."
    : answer && answer.total > answer.artifacts.length
      ? `These are the best ${answer.artifacts.length} of ${answer.total.toLocaleString()} matches. Add a word to narrow them down.`
      : results.length === 0 && (answer || !q)
        ? "Nothing matches."
        : null;

  return {
    query,
    setQuery: (next) => setAsked({ query: next, kind }),
    kind,
    setKind: (next) => setAsked({ query, kind: next }),
    sort,
    setSort,
    layout,
    setLayout,
    kinds,
    results,
    note,
  };
}

/** What is left of a list after filtering it. */
export const FilteredArtifacts: React.FC<{ filter: ArtifactFilter; theme: "light" | "dark"; hideProject?: boolean }> = ({
  filter: { results, note, layout },
  ...rest
}) => (
  <>
    {results.length > 0 && <ArtifactCollection artifacts={results} layout={layout} {...rest} />}
    {note && <p className="m-0 text-[13.5px] text-[var(--fg-muted)]">{note}</p>}
  </>
);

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
