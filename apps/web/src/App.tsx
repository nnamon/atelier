import React, { useCallback, useEffect, useState } from "react";
import { ATELIER_VERSION } from "@atelier/shared";
import { Centered, ConfirmDialog, isDialogOpen, Toaster } from "./components/ui.js";
import { NewArtifactDialog, NewProjectDialog, ShortcutsDialog } from "./components/workspace/Dialogs.js";
import { CommandPalette } from "./components/workspace/CommandPalette.js";
import { api, type SessionInfo } from "./lib/api.js";
import { useLocation } from "./lib/nav.js";
import { isOutdated } from "./lib/outdated.js";
import { openOverlay, useOverlay } from "./lib/overlays.js";
import { WorkspaceProvider } from "./lib/workspace.js";
import { LoginPage } from "./pages/LoginPage.js";

const WorkspacePage = React.lazy(() => import("./pages/WorkspacePage.js").then((m) => ({ default: m.WorkspacePage })));
const ProjectPage = React.lazy(() => import("./pages/ProjectPage.js").then((m) => ({ default: m.ProjectPage })));
const StudioPage = React.lazy(() => import("./pages/StudioPage.js").then((m) => ({ default: m.StudioPage })));
const PublicSharePage = React.lazy(() =>
  import("./pages/PublicSharePage.js").then((m) => ({ default: m.PublicSharePage }))
);

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null; isChecked: boolean }
> {
  override state: { error: Error | null; isChecked: boolean } = { error: null, isChecked: false };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch() {
    void isOutdated().then((outdated) => {
      if (outdated) window.location.reload();
      else this.setState({ isChecked: true });
    });
  }

  override render() {
    if (this.state.error && !this.state.isChecked) return null;
    if (this.state.error) {
      return (
        <div className="w-full h-full flex flex-col items-center justify-center gap-3 p-6 bg-[var(--bg)] text-[var(--fg)]">
          <div className="text-sm font-semibold">Something went wrong rendering this view</div>
          <pre className="max-w-lg w-full p-3 border border-[var(--border)] bg-[var(--bg-subtle)] mono text-[11px] text-[var(--danger)] whitespace-pre-wrap overflow-auto">
            {this.state.error.message}
          </pre>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="sp-btn sp-btn-solid"
          >
            Reload Atelier
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

/** Dialogs reachable from every signed-in page, and the keys that open them. */
const Overlays: React.FC<{ onToggleTheme: () => void }> = ({ onToggleTheme }) => {
  const overlay = useOverlay();
  const { route } = useLocation();
  const close = () => openOverlay(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        e.stopPropagation();
        openOverlay({ type: "palette" });
        return;
      }
      const el = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || isDialogOpen()) return;
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) return;
      if (e.key === "?") {
        e.preventDefault();
        openOverlay({ type: "shortcuts" });
      } else if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        openOverlay({ type: "new-artifact", project: route.name === "project" ? route.slug : undefined });
      }
    };
    // Capture: the code editors bind Ctrl-K themselves.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [route]);

  if (!overlay) return null;
  switch (overlay.type) {
    case "palette":
      return <CommandPalette onToggleTheme={onToggleTheme} onClose={close} />;
    case "shortcuts":
      return <ShortcutsDialog onClose={close} />;
    case "new-artifact":
      return <NewArtifactDialog project={overlay.project} onClose={close} />;
    case "new-project":
      return <NewProjectDialog onCreated={overlay.onCreated ?? (() => {})} onClose={close} />;
    case "confirm":
      return <ConfirmDialog {...overlay} onClose={close} />;
  }
};

export const App: React.FC = () => (
  <AppErrorBoundary>
    <React.Suspense fallback={null}>
      <AppInner />
    </React.Suspense>
    <Toaster />
  </AppErrorBoundary>
);

const AppInner: React.FC = () => {
  const { route, embedMode } = useLocation();
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light"
  );
  const isShare = route.name === "share";

  const refreshSession = () => {
    setSessionError(null);
    api
      .session()
      .then(setSession)
      .catch((err) => {
        setSessionError(err instanceof Error ? err.message : "Unable to reach the Atelier server");
      });
  };

  useEffect(() => {
    if (!isShare) refreshSession();
  }, [isShare]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      document.documentElement.classList.toggle("dark", next === "dark");
      localStorage.setItem("atelier_theme", next);
      return next;
    });
  }, []);

  if (route.name === "share") {
    return <PublicSharePage slug={route.slug} version={route.version} theme={theme} onToggleTheme={toggleTheme} />;
  }

  if (sessionError) {
    return (
      <Centered>
        <div>{sessionError}</div>
        <button type="button" onClick={refreshSession} className="sp-btn sp-btn-ghost sp-btn-lg">
          Try again
        </button>
      </Centered>
    );
  }
  if (!session) return null;

  const appVersion = session.version || ATELIER_VERSION;
  if (session.mode === "production" && !session.authenticated) {
    return <LoginPage appVersion={appVersion} onSuccess={refreshSession} />;
  }

  const chrome = {
    theme,
    appVersion,
    onToggleTheme: toggleTheme,
    onLogout:
      session.mode === "production"
        ? async () => {
            await api.logout();
            refreshSession();
          }
        : undefined,
  };

  return (
    <WorkspaceProvider>
      {route.name === "studio" ? (
        <StudioPage idOrSlug={route.idOrSlug} threadId={route.threadId} embedMode={embedMode} {...chrome} />
      ) : route.name === "project" ? (
        <ProjectPage slug={route.slug} {...chrome} />
      ) : (
        <WorkspacePage view={route.view} {...chrome} />
      )}
      <Overlays onToggleTheme={toggleTheme} />
    </WorkspaceProvider>
  );
};
