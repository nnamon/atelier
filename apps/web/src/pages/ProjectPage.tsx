import React, { useEffect, useMemo, useRef, useState } from "react";
import { formatBytes, type ProjectFile, type ProjectSummary } from "@atelier/shared";
import { AtSign, ExternalLink, MoreHorizontal, Trash2, Upload } from "lucide-react";
import { ArtifactCollection } from "../components/workspace/ArtifactItems.js";
import { ActivityFeed } from "../components/workspace/Inbox.js";
import { NewArtifactButton, PageHeader, Shell, type AppChrome } from "../components/workspace/Shell.js";
import { FilteredArtifacts, Toolbar, useArtifactFilter } from "../components/workspace/Toolbar.js";
import { Menu, toast } from "../components/ui.js";
import { api, ApiError } from "../lib/api.js";
import { copyText } from "../lib/clipboard.js";
import { byName, errorMessage, plural, relativeTime } from "../lib/format.js";
import { Link, navigate, projectPath } from "../lib/nav.js";
import { openOverlay } from "../lib/overlays.js";
import { useServerData } from "../lib/serverData.js";
import { droppedFiles, hasFiles, localFiles, uploadAll, type LocalFile } from "../lib/uploads.js";
import { useWorkspace } from "../lib/workspace.js";

/** Text that turns into a field on click; saves on blur or Enter, reverts on Escape. */
const EditableText: React.FC<{
  value: string;
  label: string;
  placeholder?: string;
  required?: boolean;
  multiline?: boolean;
  className: string;
  onSave: (next: string) => void;
}> = ({ value, label, placeholder, required, multiline, className, onSave }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const Field = multiline ? "textarea" : "input";
  if (draft === null) {
    return (
      <button
        type="button"
        onClick={() => {
          cancelled.current = false;
          setDraft(value);
        }}
        aria-label={`Edit ${label}`}
        title={`Edit ${label}`}
        className={`${className} text-left max-w-full cursor-text px-1.5 -mx-1.5 rounded-[2px] hover:bg-[var(--bg-subtle)] whitespace-pre-wrap break-words`}
      >
        {value || <span className="text-[var(--fg-muted)]">{placeholder}</span>}
      </button>
    );
  }
  return (
    <Field
      autoFocus
      aria-label={label}
      value={draft}
      rows={multiline ? 3 : undefined}
      onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value)}
      onKeyDown={(e: React.KeyboardEvent<HTMLElement>) => {
        if (e.key === "Escape") cancelled.current = true;
        if (e.key === "Escape" || (e.key === "Enter" && !(multiline && e.shiftKey))) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        const next = draft.trim();
        setDraft(null);
        if (!cancelled.current && next !== value && (next || !required)) onSave(next);
      }}
      className={`${className} w-full bg-[var(--bg)] border-0 outline-1 outline-[var(--fg)] px-1.5 -mx-1.5 rounded-[2px] resize-none`}
    />
  );
};

const SharedFiles: React.FC<{ project: ProjectSummary; files: ProjectFile[]; onChanged: () => void }> = ({
  project,
  files,
  onChanged,
}) => {
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const upload = async (list: LocalFile[]) => {
    if (list.length === 0) return;
    setBusy(true);
    const { length } = await uploadAll(list, (file, path) => api.uploadProjectFile(project.slug, file, path));
    setBusy(false);
    if (length > 0) toast(`Added ${plural(length, "file")}`);
    onChanged();
  };

  const copyReference = async (path: string) => {
    const ok = await copyText(`@project/${path}`);
    toast(ok ? `Copied @project/${path}` : "Your browser blocked the clipboard", { error: !ok });
  };

  return (
    <section
      aria-label="Shared files"
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        // Claims the drop, so the page doesn't also import it as an artifact.
        e.preventDefault();
        setOver(false);
        void droppedFiles(e.dataTransfer).then(upload);
      }}
      className={`relative ${over ? "z-50 outline-2 outline-dashed outline-offset-4 outline-[var(--live)] bg-[var(--bg)]" : ""}`}
    >
      <div className="flex items-center justify-between mb-2">
        <h2 className="m-0 text-[14px] font-semibold tracking-tight">Shared files</h2>
        <button type="button" disabled={busy} onClick={() => inputRef.current!.click()} className="sp-btn sp-btn-ghost">
          <Upload size={12} />
          {busy ? "Uploading…" : "Upload"}
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          // Otherwise nothing happens when the same file is chosen again.
          onClick={(e) => (e.currentTarget.value = "")}
          onChange={(e) => void upload(localFiles(e.target.files!))}
        />
      </div>
      {files.length === 0 ? (
        <p className="m-0 text-[12.5px] leading-relaxed text-[var(--fg-muted)]">
          Images, data, styles, and code that every artifact here can use. Reference one as{" "}
          <code className="mono text-[11.5px]">@project/name.png</code>.
        </p>
      ) : (
        <ul className="m-0 p-0 list-none border border-[var(--border)] divide-y divide-[var(--border-subtle)]">
          {files.map((f) => (
            <li key={f.id} className="sp-row flex items-center gap-2 pl-3 pr-1 py-1.5">
              <div className="min-w-0 flex-1">
                <a
                  href={f.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={f.path}
                  className="block truncate text-[12.5px] font-medium text-inherit no-underline hover:underline"
                >
                  {f.path}
                </a>
                <div className="text-[11.5px] text-[var(--fg-muted)] truncate">
                  {formatBytes(f.byteSize)} · {f.authorLabel} · {relativeTime(f.updatedAt)}
                </div>
              </div>
              <Menu
                label={`Actions for ${f.path}`}
                items={[
                  { label: "Copy reference", icon: <AtSign size={13} />, onSelect: () => void copyReference(f.path) },
                  {
                    label: "Open",
                    icon: <ExternalLink size={13} />,
                    onSelect: () => window.open(f.url, "_blank", "noopener"),
                  },
                  "divider",
                  {
                    label: "Delete…",
                    icon: <Trash2 size={13} />,
                    danger: true,
                    onSelect: () =>
                      openOverlay({
                        type: "confirm",
                        title: "Delete shared file?",
                        body: `Artifacts that use @project/${f.path} will stop finding it. This can't be undone.`,
                        confirmLabel: "Delete",
                        onConfirm: async () => {
                          try {
                            await api.deleteProjectFile(project.slug, f.path);
                          } catch (err) {
                            toast(errorMessage(err, "Could not delete the file"), { error: true });
                          }
                          onChanged();
                        },
                      }),
                  },
                ]}
              >
                <MoreHorizontal size={15} />
              </Menu>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

export const ProjectPage: React.FC<AppChrome & { slug: string }> = ({ slug, ...chrome }) => {
  const { artifacts, projects, revision, refresh } = useWorkspace();
  const { data, error, reload } = useServerData(() => api.getProject(slug), [slug], revision);
  // The server also finds a project by its name. The page then goes on at the project's own address.
  useEffect(() => {
    if (data && data.project.slug !== slug) navigate(projectPath(data.project.slug), { replace: true });
  }, [data]);

  // Switching projects: the list already knows the basics, so there is no blank frame.
  const project = data?.project.slug === slug ? data.project : projects.find((p) => p.slug === slug);
  const files = useMemo(() => (data?.project.slug === slug ? byName(data.files, (f) => f.path) : []), [data, slug]);
  const mine = useMemo(() => artifacts.filter((a) => a.project === project?.slug), [artifacts, project?.slug]);
  const filter = useArtifactFilter(mine, `p:${slug}`, { project: slug });

  useEffect(() => {
    if (project) document.title = `${project.name} — Navuln Atelier`;
  }, [project?.name]);

  const save = async (body: { name?: string; description?: string }) => {
    try {
      await api.updateProject(slug, body);
      await Promise.all([reload(), refresh()]);
    } catch (err) {
      toast(errorMessage(err, "Could not save"), { error: true });
    }
  };

  if (!project) {
    const isMissing = error instanceof ApiError && error.status === 404;
    return (
      <Shell {...chrome} scrollKey={`p:${slug}`}>
        {error && (
          <div className="flex flex-col items-start gap-3">
            <h1 className="m-0 text-[24px] font-semibold tracking-tight">{isMissing ? "Project not found" : "Could not load"}</h1>
            <p className="m-0 text-[13.5px] text-[var(--fg-muted)]">
              {isMissing ? "It may have been deleted. Its artifacts are still in your library." : error.message}
            </p>
            <Link to="/" className="sp-btn sp-btn-ghost sp-btn-lg no-underline">
              Go home
            </Link>
          </div>
        )}
      </Shell>
    );
  }

  return (
    <Shell {...chrome} project={project.slug} scrollKey={`p:${slug}`}>
      <div className="flex flex-col gap-1">
        <PageHeader
          title={
            <h1 className="m-0 text-[24px] leading-9 font-semibold tracking-tight">
              <EditableText
                key={slug}
                value={project.name}
                label="project name"
                required
                className="text-[24px] leading-9 font-semibold tracking-tight"
                onSave={(name) => void save({ name })}
              />
            </h1>
          }
        >
          <Menu
            label="Project actions"
            items={[
              {
                label: "Delete project…",
                icon: <Trash2 size={13} />,
                danger: true,
                onSelect: () =>
                  openOverlay({
                    type: "confirm",
                    title: "Delete project?",
                    body: `${
                      mine.length > 0
                        ? `${plural(mine.length, "artifact")} will stay in your library without a project. `
                        : ""
                    }${files.length > 0 ? `${plural(files.length, "shared file")} will be deleted for good.` : ""}`,
                    confirmLabel: "Delete project",
                    onConfirm: async () => {
                      try {
                        await api.deleteProject(slug);
                        navigate("/", { replace: true });
                        toast(`Deleted “${project.name}”`);
                        await refresh();
                      } catch (err) {
                        toast(errorMessage(err, "Could not delete the project"), { error: true });
                      }
                    },
                  }),
              },
            ]}
          >
            <MoreHorizontal size={16} />
          </Menu>
          <NewArtifactButton project={project.slug} />
        </PageHeader>
        <EditableText
          key={`${slug}:description`}
          value={project.description}
          label="description"
          placeholder="Add a description"
          multiline
          className="text-[13.5px] leading-relaxed max-w-2xl w-fit"
          onSave={(description) => void save({ description })}
        />
      </div>

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_280px] items-start">
        <section aria-label="Artifacts" className="min-w-0 flex flex-col gap-5">
          {mine.length === 0 ? (
            <p className="m-0 text-[13.5px] text-[var(--fg-muted)]">
              No artifacts here yet. Create one, move one in from its menu, or drop files on this page.
            </p>
          ) : (
            <>
              <Toolbar filter={filter} placeholder={`Search ${project.name}`} />
              <FilteredArtifacts filter={filter} theme={chrome.theme} hideProject />
            </>
          )}
        </section>
        <div className="flex flex-col gap-8 min-w-0">
          <SharedFiles
            project={project}
            files={files}
            onChanged={() => {
              void reload();
              void refresh();
            }}
          />
          <section aria-label="Activity">
            <h2 className="m-0 mb-3 text-[14px] font-semibold tracking-tight">Activity</h2>
            <ActivityFeed project={project.slug} limit={40} />
          </section>
        </div>
      </div>
    </Shell>
  );
};
