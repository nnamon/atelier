import React, { useEffect, useMemo, useState } from "react";
import type { ArtifactSummary, ProjectSummary } from "@atelier/shared";
import { Folder, MessageSquare } from "lucide-react";
import { ArtifactCollection } from "../components/workspace/ArtifactItems.js";
import { InboxView } from "../components/workspace/Inbox.js";
import { NewArtifactButton, PageHeader, Shell, type AppChrome } from "../components/workspace/Shell.js";
import { Toolbar, useArtifactFilter } from "../components/workspace/Toolbar.js";
import { toast } from "../components/ui.js";
import { api } from "../lib/api.js";
import { copyText } from "../lib/clipboard.js";
import { errorMessage, KIND_LABEL, plural, relativeTime } from "../lib/format.js";
import { Link, projectPath, type WorkspaceView } from "../lib/nav.js";
import { openOverlay } from "../lib/overlays.js";
import { useWorkspace } from "../lib/workspace.js";

const Section: React.FC<{ title: string; to?: string; children: React.ReactNode }> = ({ title, to, children }) => (
  <section aria-label={title} className="flex flex-col gap-3">
    <div className="flex items-baseline justify-between">
      <h2 className="m-0 text-[14px] font-semibold tracking-tight">{title}</h2>
      {to && (
        <Link to={to} className="text-[12px] text-[var(--fg-muted)] no-underline hover:underline">
          View all
        </Link>
      )}
    </div>
    {children}
  </section>
);

const ProjectCard: React.FC<{ project: ProjectSummary }> = ({ project }) => (
  <div className="sp-card p-3.5 gap-1.5">
    <div className="flex items-center gap-2 min-w-0">
      <Folder size={14} className="shrink-0 text-[var(--fg-muted)]" />
      <Link
        to={projectPath(project.slug)}
        className="sp-card-link truncate text-[13.5px] font-semibold no-underline text-[var(--fg)]"
      >
        {project.name}
      </Link>
    </div>
    {project.description && (
      <p className="m-0 text-[12px] leading-snug text-[var(--fg-muted)] line-clamp-2">{project.description}</p>
    )}
    <div className="mt-auto flex items-center gap-2.5 text-[11.5px] text-[var(--fg-muted)] whitespace-nowrap">
      <span>{plural(project.artifactCount, "artifact")}</span>
      {project.fileCount > 0 && <span>{plural(project.fileCount, "file")}</span>}
      <span className="ml-auto inline-flex items-center gap-2.5">
        {project.openAnnotationCount > 0 && (
          <span className="inline-flex items-center gap-1 text-[var(--fg)]">
            <MessageSquare size={12} />
            {project.openAnnotationCount}
          </span>
        )}
        {relativeTime(project.updatedAt)}
      </span>
    </div>
  </div>
);

const EmptyWorkspace: React.FC = () => {
  const endpoint = `${location.origin}/mcp`;
  return (
    <div className="max-w-lg py-10 flex flex-col items-start gap-4">
      <h1 className="m-0 text-[24px] font-semibold tracking-tight">Make your first artifact</h1>
      <p className="m-0 text-[14px] leading-relaxed text-[var(--fg-muted)]">
        Start one here, or drop in Markdown, HTML, TSX, SVG, or Mermaid files. To let your coding agent publish here,
        add this MCP server to it:
      </p>
      <button
        type="button"
        title="Copy"
        onClick={() => void copyText(endpoint).then((ok) => ok && toast("Copied MCP address"))}
        className="mono text-[12.5px] px-3 py-2 border border-[var(--border)] bg-[var(--bg-subtle)] cursor-pointer max-w-full truncate"
      >
        {endpoint}
      </button>
      <button type="button" onClick={() => openOverlay({ type: "new-artifact" })} className="sp-btn sp-btn-solid sp-btn-lg">
        New artifact
      </button>
    </div>
  );
};

const HomeView: React.FC<{ theme: "light" | "dark" }> = ({ theme }) => {
  const { artifacts, projects } = useWorkspace();
  const recent = useMemo(
    () => [...artifacts].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8),
    [artifacts]
  );
  const unfiled = artifacts.filter((a) => !a.project);
  if (artifacts.length === 0 && projects.length === 0) return <EmptyWorkspace />;
  return (
    <>
      <PageHeader title="Home">
        <NewArtifactButton />
      </PageHeader>
      {projects.length > 0 && (
        <Section title="Projects">
          <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))]">
            {projects.map((p) => (
              <ProjectCard key={p.id} project={p} />
            ))}
          </div>
        </Section>
      )}
      {recent.length > 0 && (
        <Section title="Recent" to={artifacts.length > recent.length ? "/all" : undefined}>
          <ArtifactCollection artifacts={recent} layout="grid" theme={theme} />
        </Section>
      )}
      {projects.length > 0 && unfiled.length > 0 && (
        <Section title="Not in a project">
          <ArtifactCollection artifacts={unfiled} layout="list" theme={theme} />
        </Section>
      )}
    </>
  );
};

const ListView: React.FC<{ title: string; source: ArtifactSummary[]; empty: string; theme: "light" | "dark" }> = ({
  title,
  source,
  empty,
  theme,
}) => {
  const filter = useArtifactFilter(source);
  return (
    <>
      <PageHeader title={title}>
        <NewArtifactButton />
      </PageHeader>
      {source.length === 0 ? (
        <p className="m-0 text-[13.5px] text-[var(--fg-muted)]">{empty}</p>
      ) : (
        <div className="flex flex-col gap-5">
          <Toolbar filter={filter} placeholder="Search titles and text" />
          {filter.results.length === 0 ? (
            <p className="m-0 text-[13.5px] text-[var(--fg-muted)]">Nothing matches.</p>
          ) : (
            <ArtifactCollection artifacts={filter.results} layout={filter.layout} theme={theme} />
          )}
        </div>
      )}
    </>
  );
};

const TrashView: React.FC = () => {
  const { revision, refresh } = useWorkspace();
  const [items, setItems] = useState<ArtifactSummary[] | null>(null);
  const load = () =>
    api.listArtifacts({ trashed: true }).then(
      (res) => setItems(res.artifacts),
      (err) => toast(errorMessage(err, "Could not load Trash"), { error: true })
    );
  useEffect(() => {
    void load();
  }, [revision]);

  const act = async (action: () => Promise<unknown>, done: string) => {
    try {
      await action();
      toast(done);
      await Promise.all([load(), refresh()]);
    } catch (err) {
      toast(errorMessage(err, "That didn't work"), { error: true });
    }
  };

  return (
    <>
      <PageHeader title="Trash">
        {items && items.length > 0 && (
          <button
            type="button"
            onClick={() =>
              openOverlay({
                type: "confirm",
                title: "Empty Trash?",
                body: `${plural(items.length, "artifact")} and all their versions, comments, and assets will be deleted for good.`,
                confirmLabel: "Delete for good",
                onConfirm: () => act(() => Promise.all(items.map((a) => api.purgeArtifact(a.id))), "Trash emptied"),
              })
            }
            className="sp-btn sp-btn-ghost sp-btn-lg"
          >
            Empty Trash
          </button>
        )}
      </PageHeader>
      <p className="m-0 -mt-5 text-[13px] text-[var(--fg-muted)]">
        {items?.length === 0 ? "Trash is empty." : "Deleted for good 30 days after they land here."}
      </p>
      {items && items.length > 0 && (
        <div className="border border-[var(--border)] divide-y divide-[var(--border-subtle)]">
          {items.map((a) => (
            <div key={a.id} className="flex items-center gap-3 px-3 py-2">
              <span className="w-16 shrink-0 text-[11.5px] text-[var(--fg-muted)]">{KIND_LABEL[a.kind]}</span>
              <span className="flex-1 min-w-0 truncate text-[13px] font-semibold">{a.title}</span>
              <span className="hidden sm:inline text-[11.5px] text-[var(--fg-muted)]">
                {a.deletedAt && relativeTime(a.deletedAt)}
              </span>
              <button
                type="button"
                onClick={() => void act(() => api.untrashArtifact(a.id), `Restored “${a.title}”`)}
                className="sp-btn sp-btn-ghost"
              >
                Restore
              </button>
              <button
                type="button"
                onClick={() =>
                  openOverlay({
                    type: "confirm",
                    title: "Delete for good?",
                    body: `“${a.title}” and all its versions, comments, and assets will be gone.`,
                    confirmLabel: "Delete for good",
                    onConfirm: () => act(() => api.purgeArtifact(a.id), "Deleted"),
                  })
                }
                className="sp-btn sp-btn-ghost !text-[var(--danger)]"
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
};

const TITLES: Record<WorkspaceView, string> = {
  home: "Atelier",
  all: "All artifacts",
  inbox: "Inbox",
  starred: "Starred",
  trash: "Trash",
};

export const WorkspacePage: React.FC<AppChrome & { view: WorkspaceView }> = ({ view, ...chrome }) => {
  const { artifacts, loaded, error, refresh } = useWorkspace();
  const starred = useMemo(() => artifacts.filter((a) => a.starred), [artifacts]);
  useEffect(() => {
    document.title = view === "home" ? "Navuln Atelier" : `${TITLES[view]} — Navuln Atelier`;
  }, [view]);

  return (
    <Shell {...chrome} scrollKey={view}>
      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 px-3.5 py-2.5 border border-[var(--danger)] text-[13px]">
          <span>{error}</span>
          <button type="button" onClick={() => void refresh()} className="sp-btn sp-btn-ghost">
            Retry
          </button>
        </div>
      )}
      {!loaded ? null : view === "home" ? (
        <HomeView theme={chrome.theme} />
      ) : view === "all" ? (
        <ListView key="all" title="All artifacts" source={artifacts} empty="No artifacts yet." theme={chrome.theme} />
      ) : view === "starred" ? (
        <ListView
          key="starred"
          title="Starred"
          source={starred}
          empty="Star an artifact to keep it here."
          theme={chrome.theme}
        />
      ) : view === "inbox" ? (
        <>
          <PageHeader title="Inbox" />
          <InboxView />
        </>
      ) : (
        <TrashView />
      )}
    </Shell>
  );
};
