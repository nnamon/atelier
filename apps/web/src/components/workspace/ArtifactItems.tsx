import React from "react";
import type { ArtifactSummary } from "@atelier/shared";
import {
  Copy,
  Download,
  ExternalLink,
  FolderInput,
  Globe,
  Link2,
  MessageSquare,
  MoreHorizontal,
  Star,
  Trash2,
} from "lucide-react";
import { copyText } from "../../lib/clipboard.js";
import { KIND_LABEL, plural, relativeTime } from "../../lib/format.js";
import { Link, projectPath, studioPath, withEmbed } from "../../lib/nav.js";
import { useWorkspace } from "../../lib/workspace.js";
import { Dialog, Menu, toast, type MenuItem } from "../ui.js";
import { Thumbnail } from "./Thumbnail.js";

/** Snippets arrive with matches wrapped in \u0001 … \u0002; the text itself is untrusted, so render it as text. */
export const Snippet: React.FC<{ text: string }> = ({ text }) => (
  <>
    {text.split("\u0001").map((part, i) => {
      if (i === 0) return part;
      const [hit, rest = ""] = part.split("\u0002");
      return (
        <React.Fragment key={i}>
          <mark className="bg-[color-mix(in_srgb,var(--warn)_28%,transparent)] text-[var(--fg)]">{hit}</mark>
          {rest}
        </React.Fragment>
      );
    })}
  </>
);

export const MoveToProjectDialog: React.FC<{
  artifact: Pick<ArtifactSummary, "id" | "title" | "project">;
  onClose: () => void;
}> = ({ artifact, onClose }) => {
  const { projects, move } = useWorkspace();
  const [name, setName] = React.useState("");
  const choose = (project: string | null) => {
    onClose();
    if (project !== artifact.project) void move(artifact, project);
  };
  const matches = projects.filter((p) => p.name.toLowerCase().includes(name.trim().toLowerCase()));
  const isNew = name.trim() && !projects.some((p) => p.name.toLowerCase() === name.trim().toLowerCase());
  return (
    <Dialog label="Move to project" title="Move to project" onClose={onClose} className="sm:max-w-sm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (matches.length === 1 && !isNew) choose(matches[0]!.slug);
          else if (name.trim()) choose(name.trim());
        }}
        className="px-5 pb-5 pt-2 flex flex-col gap-2"
      >
        <input
          data-autofocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Find or create a project"
          aria-label="Project name"
          className="sp-input"
        />
        <div className="max-h-64 overflow-y-auto -mx-1">
          {matches.map((p) => (
            <button key={p.id} type="button" onClick={() => choose(p.slug)} className="sp-menu-item">
              <span className="flex-1 text-left truncate">{p.name}</span>
              {p.slug === artifact.project && <span className="text-[11px] text-[var(--fg-muted)]">Current</span>}
            </button>
          ))}
          {isNew && (
            <button type="submit" className="sp-menu-item font-semibold">
              Create “{name.trim()}”
            </button>
          )}
          {artifact.project && !name.trim() && (
            <button type="button" onClick={() => choose(null)} className="sp-menu-item text-[var(--fg-muted)]">
              Remove from project
            </button>
          )}
        </div>
      </form>
    </Dialog>
  );
};

const ArtifactMenu: React.FC<{ artifact: ArtifactSummary }> = ({ artifact }) => {
  const { star, duplicate, trash } = useWorkspace();
  const [moving, setMoving] = React.useState(false);
  const copy = async (path: string, done: string) => {
    const ok = await copyText(location.origin + path);
    toast(ok ? done : "Your browser blocked the clipboard", { error: !ok });
  };
  const items: MenuItem[] = [
    {
      label: "Open in new tab",
      icon: <ExternalLink size={13} />,
      onSelect: () => window.open(withEmbed(studioPath(artifact.slug)), "_blank", "noopener"),
    },
    { label: "Copy studio link", icon: <Link2 size={13} />, onSelect: () => copy(studioPath(artifact.slug), "Copied studio link") },
    ...(artifact.visibility !== "private"
      ? [
          {
            label: "Copy public link",
            icon: <Globe size={13} />,
            onSelect: () => void copy(`/s/${encodeURIComponent(artifact.slug)}`, "Copied public link"),
          },
        ]
      : []),
    "divider",
    { label: "Move to project…", icon: <FolderInput size={13} />, onSelect: () => setMoving(true) },
    { label: "Duplicate", icon: <Copy size={13} />, onSelect: () => void duplicate(artifact.id) },
    {
      label: artifact.starred ? "Remove star" : "Star",
      icon: <Star size={13} />,
      onSelect: () => void star(artifact),
    },
    {
      label: "Download HTML",
      icon: <Download size={13} />,
      href: `/api/artifacts/${encodeURIComponent(artifact.id)}/export/html`,
    },
    "divider",
    { label: "Move to Trash", icon: <Trash2 size={13} />, danger: true, onSelect: () => void trash(artifact) },
  ];
  return (
    <>
      <Menu label={`Actions for ${artifact.title}`} items={items} className="sp-icon-btn sp-reveal sp-card-action">
        <MoreHorizontal size={15} />
      </Menu>
      {moving && <MoveToProjectDialog artifact={artifact} onClose={() => setMoving(false)} />}
    </>
  );
};

const StarButton: React.FC<{ artifact: ArtifactSummary }> = ({ artifact }) => {
  const { star } = useWorkspace();
  return (
    <button
      type="button"
      aria-label={artifact.starred ? `Remove star from ${artifact.title}` : `Star ${artifact.title}`}
      title={artifact.starred ? "Remove star" : "Star"}
      aria-pressed={artifact.starred}
      data-active={artifact.starred}
      onClick={() => void star(artifact)}
      className="sp-icon-btn sp-reveal sp-card-action"
    >
      <Star size={14} fill={artifact.starred ? "currentColor" : "none"} className={artifact.starred ? "text-[var(--warn)]" : ""} />
    </button>
  );
};

const LiveBadge: React.FC<{ artifact: ArtifactSummary }> = ({ artifact }) => {
  const live = useWorkspace().active[artifact.id];
  if (!live) return null;
  const label = live.agents.length > 0 ? live.agents.join(", ") : live.humans === 1 ? "1 person" : `${live.humans} people`;
  return (
    <span className="inline-flex items-center gap-1.5 text-[var(--live)] font-medium min-w-0" title={`Here now: ${label}`}>
      <span className="w-1.5 h-1.5 rounded-full bg-[var(--live)] shrink-0" />
      <span className="truncate">{label}</span>
    </span>
  );
};

const Signals: React.FC<{ artifact: ArtifactSummary }> = ({ artifact }) => (
  <>
    {artifact.openAnnotationCount > 0 && (
      <span className="inline-flex items-center gap-1 text-[var(--fg)]" title={plural(artifact.openAnnotationCount, "open comment")}>
        <MessageSquare size={12} />
        {artifact.openAnnotationCount}
      </span>
    )}
    {artifact.visibility !== "private" && (
      <span title={artifact.visibility === "public" ? "Shared publicly" : "Shared by unlisted link"}>
        <Globe size={12} />
      </span>
    )}
  </>
);

interface ItemProps {
  artifact: ArtifactSummary;
  theme: "light" | "dark";
  /** Hide the project name when every item shares it. */
  hideProject?: boolean;
}

const ProjectLink: React.FC<{ slug: string }> = ({ slug }) => {
  const name = useWorkspace().projects.find((p) => p.slug === slug)?.name ?? slug;
  return (
    <Link to={projectPath(slug)} className="relative z-[1] truncate text-inherit no-underline hover:underline">
      {name}
    </Link>
  );
};

export const ArtifactCard: React.FC<ItemProps> = ({ artifact, theme, hideProject }) => (
  <div className="sp-card">
    <Thumbnail artifact={artifact} theme={theme} />
    <div className="absolute top-2 right-2 flex gap-1">
      <StarButton artifact={artifact} />
      <ArtifactMenu artifact={artifact} />
    </div>
    <div className="p-3 flex-1 flex flex-col gap-1.5 min-w-0">
      <Link
        to={studioPath(artifact.slug)}
        title={artifact.title}
        className="sp-card-link line-clamp-2 break-words text-[13.5px] leading-snug font-semibold no-underline text-[var(--fg)]"
      >
        {artifact.title}
      </Link>
      {artifact.snippet && (
        <p className="m-0 text-[12px] leading-snug text-[var(--fg-muted)] line-clamp-2">
          <Snippet text={artifact.snippet} />
        </p>
      )}
      <div className="mt-auto flex items-center gap-2.5 text-[11.5px] text-[var(--fg-muted)] min-w-0 whitespace-nowrap">
        <span>{KIND_LABEL[artifact.kind]}</span>
        {artifact.project && !hideProject && <ProjectLink slug={artifact.project} />}
        <LiveBadge artifact={artifact} />
        <span className="ml-auto inline-flex items-center gap-2.5 shrink-0">
          <Signals artifact={artifact} />
          <time dateTime={artifact.updatedAt} title={new Date(artifact.updatedAt).toLocaleString()}>
            {relativeTime(artifact.updatedAt)}
          </time>
        </span>
      </div>
    </div>
  </div>
);

export const ArtifactRow: React.FC<ItemProps> = ({ artifact, hideProject }) => (
  <div className="sp-row relative flex items-center gap-3 pl-3 pr-1.5 py-2 hover:bg-[var(--bg-subtle)]">
    <span className="w-16 shrink-0 text-[11.5px] text-[var(--fg-muted)]">{KIND_LABEL[artifact.kind]}</span>
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-3 min-w-0">
        <Link
          to={studioPath(artifact.slug)}
          className="sp-card-link truncate text-[13px] font-semibold no-underline text-[var(--fg)]"
        >
          {artifact.title}
        </Link>
        <span className="hidden sm:inline-flex items-center gap-3 min-w-0 text-[11.5px] text-[var(--fg-muted)]">
          {artifact.project && !hideProject && <ProjectLink slug={artifact.project} />}
          <LiveBadge artifact={artifact} />
        </span>
      </div>
      {artifact.snippet && (
        <p className="m-0 mt-0.5 text-[12px] leading-snug text-[var(--fg-muted)] line-clamp-1">
          <Snippet text={artifact.snippet} />
        </p>
      )}
    </div>
    <span className="inline-flex items-center gap-2.5 shrink-0 text-[11.5px] text-[var(--fg-muted)]">
      <Signals artifact={artifact} />
      <time dateTime={artifact.updatedAt} className="w-16 text-right">
        {relativeTime(artifact.updatedAt)}
      </time>
    </span>
    <span className="flex shrink-0">
      <StarButton artifact={artifact} />
      <ArtifactMenu artifact={artifact} />
    </span>
  </div>
);

export const ArtifactCollection: React.FC<{
  artifacts: ArtifactSummary[];
  layout: "grid" | "list";
  theme: "light" | "dark";
  hideProject?: boolean;
}> = ({ artifacts, layout, theme, hideProject }) =>
  layout === "grid" ? (
    <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))]">
      {artifacts.map((a) => (
        <ArtifactCard key={a.id} artifact={a} theme={theme} hideProject={hideProject} />
      ))}
    </div>
  ) : (
    <div className="border border-[var(--border)] divide-y divide-[var(--border-subtle)]">
      {artifacts.map((a) => (
        <ArtifactRow key={a.id} artifact={a} theme={theme} hideProject={hideProject} />
      ))}
    </div>
  );
