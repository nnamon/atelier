import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ArtifactSummary } from "@atelier/shared";
import { Search } from "lucide-react";
import { api } from "../../lib/api.js";
import { KIND_LABEL } from "../../lib/format.js";
import { navigate, projectPath, studioPath } from "../../lib/nav.js";
import { getPageCommands, openOverlay, type PaletteCommand } from "../../lib/overlays.js";
import { useWorkspace } from "../../lib/workspace.js";
import { Dialog } from "../ui.js";
import { Snippet } from "./ArtifactItems.js";
import { searchLibrary } from "./Toolbar.js";

interface Row extends PaletteCommand {
  detail?: React.ReactNode;
}

/** Every word must appear; earlier and word-start hits rank first. -1 means no match. */
function score(label: string, words: string[]): number {
  const text = label.toLowerCase();
  let total = 0;
  for (const w of words) {
    const at = text.indexOf(w);
    if (at === -1) return -1;
    total += at === 0 ? 3 : /[\s\-_/]/.test(text[at - 1]!) ? 2 : 1;
  }
  return total;
}

export const CommandPalette: React.FC<{ onToggleTheme: () => void; onClose: () => void }> = ({
  onToggleTheme,
  onClose,
}) => {
  const { artifacts, projects } = useWorkspace();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ query: string; artifacts: ArtifactSummary[]; total: number } | null>(null);
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const [pageCommands] = useState(getPageCommands);
  const trimmed = query.trim();

  useEffect(() => {
    if (trimmed.length < 2) return;
    let live = true;
    const timer = setTimeout(() => {
      api.listArtifacts({ q: trimmed, limit: 40 }).then(
        ({ artifacts, total }) => live && setHits({ query: trimmed, artifacts, total }),
        () => {} // Title matches below still work without the server.
      );
    }, 90);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [trimmed]);

  const rows = useMemo<Row[]>(() => {
    const words = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
    const projectName = (slug: string | null) => projects.find((p) => p.slug === slug)?.name ?? slug;
    const artifactRow = (a: ArtifactSummary, section: string): Row => ({
      id: `artifact:${a.id}`,
      label: a.title,
      section,
      hint: [KIND_LABEL[a.kind], projectName(a.project)].filter(Boolean).join(" · "),
      detail: a.snippet ? <Snippet text={a.snippet} /> : undefined,
      run: () => navigate(studioPath(a.slug)),
    });

    const commands: Row[] = [
      ...pageCommands,
      { id: "new", section: "Commands", label: "New artifact", hint: "N", run: () => openOverlay({ type: "new-artifact" }) },
      {
        id: "new-project",
        section: "Commands",
        label: "New project",
        run: () => openOverlay({ type: "new-project", onCreated: (slug) => navigate(projectPath(slug)) }),
      },
      { id: "theme", section: "Commands", label: "Toggle light or dark theme", run: onToggleTheme },
      { id: "shortcuts", section: "Commands", label: "Keyboard shortcuts", hint: "?", run: () => openOverlay({ type: "shortcuts" }) },
      ...(["home", "all", "inbox", "starred", "trash"] as const).map((v) => ({
        id: `go:${v}`,
        section: "Go to",
        label: v === "all" ? "All artifacts" : v[0]!.toUpperCase() + v.slice(1),
        run: () => navigate(v === "home" ? "/" : `/${v}`),
      })),
      ...projects.map((p) => ({ id: `project:${p.id}`, section: "Projects", label: p.name, run: () => navigate(projectPath(p.slug)) })),
    ];

    if (words.length === 0) {
      return [...artifacts.slice(0, 6).map((a) => artifactRow(a, "Recent")), ...commands.filter((c) => c.section !== "Projects")];
    }
    const byTitle = artifacts
      .map((a) => ({ a, s: score(`${a.title} ${a.slug}`, words) }))
      .filter((x) => x.s >= 0)
      .sort((x, y) => y.s - x.s)
      .slice(0, 8)
      .map((x) => artifactRow(x.a, "Artifacts"));
    const seen = new Set(byTitle.map((r) => r.id));
    const found = hits?.query === trimmed ? hits : { artifacts: [], total: 0 };
    const inText = found.artifacts
      .filter((a) => !seen.has(`artifact:${a.id}`))
      .slice(0, 8)
      .map((a) => artifactRow(a, "Found in text"));
    const more: Row[] =
      found.total > byTitle.length + inText.length
        ? [
            {
              id: "more",
              section: "More",
              label: `See all ${found.total.toLocaleString()} matches in the library`,
              run: () => searchLibrary(trimmed),
            },
          ]
        : [];
    const matched = commands
      .map((c) => ({ c, s: score(c.label, words) }))
      .filter((x) => x.s >= 0)
      .sort((x, y) => y.s - x.s)
      .map((x) => x.c);
    // Group by section in first-seen order so each heading appears once.
    const sections = [...new Set(matched.map((c) => c.section))];
    return [...byTitle, ...sections.flatMap((s) => matched.filter((c) => c.section === s)), ...inText, ...more];
  }, [trimmed, hits, artifacts, projects, pageCommands, onToggleTheme]);

  const at = Math.min(index, Math.max(0, rows.length - 1));
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [at, rows]);

  const run = (row: Row | undefined) => {
    if (!row) return;
    onClose();
    row.run();
  };

  return (
    <Dialog label="Search and commands" onClose={onClose} top className="sm:max-w-xl !overflow-hidden flex flex-col">
      <div className="flex items-center gap-2.5 px-4 border-b border-[var(--border)]">
        <Search size={15} className="text-[var(--fg-muted)] shrink-0" />
        <input
          data-autofocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setIndex((at + step + rows.length) % Math.max(1, rows.length));
            } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              run(rows[at]);
            }
          }}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={rows[at] ? `palette-${at}` : undefined}
          aria-label="Search artifacts, text, and commands"
          placeholder="Search artifacts, text, and commands"
          className="flex-1 min-w-0 h-12 bg-transparent border-0 outline-none text-[15px]"
        />
      </div>
      <div ref={listRef} id="palette-list" role="listbox" className="overflow-y-auto max-h-[min(60dvh,460px)] py-1.5">
        {rows.length === 0 && (
          <div className="px-4 py-6 text-center text-[13px] text-[var(--fg-muted)]">No matches for “{trimmed}”</div>
        )}
        {rows.map((row, i) => (
          <React.Fragment key={row.id}>
            {row.section !== rows[i - 1]?.section && <div className="sp-label px-4 pt-2.5 pb-1">{row.section}</div>}
            <div
              id={`palette-${i}`}
              role="option"
              aria-selected={i === at}
              onPointerMove={() => setIndex(i)}
              onClick={() => run(row)}
              className={`px-4 py-2 cursor-pointer ${i === at ? "bg-[var(--bg-subtle)]" : ""}`}
            >
              <div className="flex items-center gap-3 text-[13px]">
                <span className="flex-1 truncate font-medium">{row.label}</span>
                {row.hint && <span className="text-[11.5px] text-[var(--fg-muted)] shrink-0 max-w-[45%] truncate">{row.hint}</span>}
              </div>
              {row.detail && <div className="text-[12px] text-[var(--fg-muted)] line-clamp-1">{row.detail}</div>}
            </div>
          </React.Fragment>
        ))}
      </div>
    </Dialog>
  );
};
