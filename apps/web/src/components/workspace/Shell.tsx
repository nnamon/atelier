import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Folder,
  House,
  Inbox,
  Layers,
  LogOut,
  Menu as MenuIcon,
  Moon,
  Plus,
  Search,
  Star,
  Sun,
  Trash2,
} from "lucide-react";
import { MOD } from "../../lib/format.js";
import { importFiles } from "../../lib/importFiles.js";
import { stage, takeKeyboard } from "../../lib/keyboard.js";
import { Link, navigate, projectPath, studioPath, useLocation, type WorkspaceView } from "../../lib/nav.js";
import { openOverlay } from "../../lib/overlays.js";
import { holdPlace, openingPlace, savePlace } from "../../lib/places.js";
import { useWorkspace } from "../../lib/workspace.js";
import { BackupLine } from "./Backups.js";
import { BrandMark, Dialog, Kbd } from "../ui.js";

export interface AppChrome {
  theme: "light" | "dark";
  onToggleTheme: () => void;
  appVersion: string;
  /** Present only when the server uses owner sign-in. */
  onLogout?: () => void;
}

const VIEWS: Array<[WorkspaceView, string, string, React.ComponentType<{ size?: number }>]> = [
  ["home", "/", "Home", House],
  ["all", "/all", "All artifacts", Layers],
  ["inbox", "/inbox", "Inbox", Inbox],
  ["starred", "/starred", "Starred", Star],
];

const Sidebar: React.FC<AppChrome> = ({ theme, onToggleTheme, appVersion, onLogout }) => {
  const { projects, openThreadCount } = useWorkspace();
  const { route } = useLocation();
  const isView = (v: WorkspaceView) => route.name === "workspace" && route.view === v;

  return (
    <div className="h-full flex flex-col px-2.5 py-3 gap-3 text-[var(--fg)]">
      <div className="flex items-center gap-2 px-2 h-7">
        <BrandMark />
        <span className="text-[13.5px] font-semibold tracking-tight">Atelier</span>
      </div>

      <button
        type="button"
        onClick={() => openOverlay({ type: "palette" })}
        className="sp-nav-item border border-[var(--border)] cursor-pointer"
      >
        <Search size={14} />
        <span className="flex-1 text-left">Search</span>
        <Kbd>{MOD}K</Kbd>
      </button>

      <nav aria-label="Library" className="flex flex-col gap-px">
        {VIEWS.map(([view, to, label, Icon]) => (
          <Link key={view} to={to} aria-current={isView(view) ? "page" : undefined} className="sp-nav-item">
            <Icon size={14} />
            <span className="flex-1">{label}</span>
            {view === "inbox" && openThreadCount > 0 && (
              <span className="text-[11.5px] font-semibold text-[var(--fg)]" aria-label={`${openThreadCount} open comments`}>
                {openThreadCount}
              </span>
            )}
          </Link>
        ))}
      </nav>

      <nav aria-label="Projects" className="flex-1 min-h-0 flex flex-col">
        <div className="flex items-center justify-between pl-2.5">
          <span className="sp-label">Projects</span>
          <button
            type="button"
            aria-label="New project"
            title="New project"
            onClick={() =>
              openOverlay({ type: "new-project", onCreated: (slug) => navigate(projectPath(slug)) })
            }
            className="sp-icon-btn"
          >
            <Plus size={14} />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-px">
          {projects.map((p) => (
            <Link
              key={p.id}
              to={projectPath(p.slug)}
              title={p.name}
              aria-current={route.name === "project" && route.slug === p.slug ? "page" : undefined}
              className="sp-nav-item shrink-0"
            >
              <Folder size={14} className="shrink-0" />
              <span className="flex-1 truncate">{p.name}</span>
              <span className="text-[11.5px]">{p.artifactCount}</span>
            </Link>
          ))}
        </div>
      </nav>

      <div className="flex flex-col gap-px">
        <Link to="/trash" aria-current={isView("trash") ? "page" : undefined} className="sp-nav-item">
          <Trash2 size={14} />
          Trash
        </Link>
        <BackupLine />
        <div className="flex items-center gap-0.5 pl-2.5 pt-1.5 text-[11.5px] text-[var(--fg-muted)]">
          <span data-testid="atelier-version" className="flex-1" title={`Navuln Atelier v${appVersion}`}>
            v{appVersion}
          </span>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"}
            title={theme === "dark" ? "Light theme" : "Dark theme"}
            className="sp-icon-btn"
          >
            {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
          </button>
          {onLogout && (
            <button type="button" onClick={onLogout} aria-label="Sign out" title="Sign out" className="sp-icon-btn">
              <LogOut size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

/** Files dragged in from the desktop, as opposed to text or an in-page drag. */
export const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes("Files");

interface ShellProps extends AppChrome {
  /** Imports dropped anywhere land in this project. */
  project?: string;
  scrollKey: string;
  children: React.ReactNode;
}

/** Library frame: sidebar on wide screens, drawer behind a menu button on phones and side browsers. */
export const Shell: React.FC<ShellProps> = ({ project, scrollKey, children, ...chrome }) => {
  const location = useLocation();
  const { refresh, openThreadCount, loaded } = useWorkspace();
  const [drawer, setDrawer] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => setDrawer(false), [location]);

  // Coming back from an artifact, or loading the page again, returns to the same spot in the list.
  const subject = `list:${scrollKey}`;
  useLayoutEffect(() => {
    if (!loaded) return;
    const main = mainRef.current!;
    const top = openingPlace<number>(subject) ?? 0;
    return holdPlace(main, main.firstElementChild!, () => (main.scrollTop = top));
  }, [subject, location.step, loaded]);
  useEffect(() => takeKeyboard(mainRef.current), [subject]);

  const handleDrop = async (e: React.DragEvent) => {
    dragDepth.current = 0;
    setDragging(false);
    if (!hasFiles(e) || e.defaultPrevented) return;
    e.preventDefault();
    const created = await importFiles([...e.dataTransfer.files], project);
    if (created.length === 1) navigate(studioPath(created[0]!));
    if (created.length > 0) void refresh();
  };

  return (
    <div
      className="relative w-full h-full flex bg-[var(--bg)] text-[var(--fg)] pt-safe"
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current++;
        setDragging(true);
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDragOver={(e) => hasFiles(e) && e.preventDefault()}
      onDrop={(e) => void handleDrop(e)}
    >
      <aside className="hidden lg:block w-[232px] shrink-0 border-r border-[var(--border)]">
        <Sidebar {...chrome} />
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="lg:hidden h-12 px-2 border-b border-[var(--border)] flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setDrawer(true)}
            aria-label={openThreadCount > 0 ? `Menu, ${openThreadCount} open comments` : "Menu"}
            className="sp-icon-btn relative !w-10 !h-10"
          >
            <MenuIcon size={18} />
            {openThreadCount > 0 && (
              <span className="absolute top-2 right-2 w-1.5 h-1.5 rounded-full bg-[var(--live)]" />
            )}
          </button>
          <Link to="/" className="flex items-center gap-2 text-inherit no-underline">
            <BrandMark />
            <span className="text-[14px] font-semibold tracking-tight">Atelier</span>
          </Link>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => openOverlay({ type: "palette" })}
            aria-label="Search"
            className="sp-icon-btn !w-10 !h-10"
          >
            <Search size={17} />
          </button>
          <button
            type="button"
            onClick={() => openOverlay({ type: "new-artifact", project })}
            aria-label="New artifact"
            className="sp-icon-btn !w-10 !h-10"
          >
            <Plus size={19} />
          </button>
        </header>
        <main
          {...stage}
          ref={mainRef}
          tabIndex={-1}
          onScroll={(e) => savePlace(subject, e.currentTarget.scrollTop)}
          className="flex-1 min-h-0 overflow-y-auto pb-safe outline-none"
        >
          <div className="max-w-[1240px] mx-auto px-4 sm:px-8 py-6 sm:py-9 flex flex-col gap-8">{children}</div>
        </main>
      </div>

      {drawer && (
        <Dialog
          label="Menu"
          onClose={() => setDrawer(false)}
          className="!w-[272px] !max-h-none h-full absolute left-0 top-0 !border-y-0 !border-l-0 pt-safe"
        >
          <Sidebar {...chrome} />
        </Dialog>
      )}

      {dragging && (
        <div className="absolute inset-0 z-40 m-2 border-2 border-dashed border-[var(--fg)] bg-[var(--bg)]/90 grid place-items-center pointer-events-none">
          <div className="text-center">
            <div className="text-[17px] font-semibold tracking-tight">Drop to import</div>
            <div className="mt-1 text-[13px] text-[var(--fg-muted)]">
              Markdown, HTML, TSX, JSX, SVG, and Mermaid files become artifacts
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const PageHeader: React.FC<{
  title: React.ReactNode;
  children?: React.ReactNode;
}> = ({ title, children }) => (
  <div className="flex items-start justify-between gap-4 min-h-9">
    <div className="min-w-0 flex-1">
      {typeof title === "string" ? <h1 className="m-0 text-[24px] leading-9 font-semibold tracking-tight">{title}</h1> : title}
    </div>
    {children && <div className="flex items-center gap-2 shrink-0">{children}</div>}
  </div>
);

export const NewArtifactButton: React.FC<{ project?: string }> = ({ project }) => (
  <button
    type="button"
    onClick={() => openOverlay({ type: "new-artifact", project })}
    className="sp-btn sp-btn-solid sp-btn-lg !hidden lg:!inline-flex"
  >
    <Plus size={14} />
    New artifact
  </button>
);
