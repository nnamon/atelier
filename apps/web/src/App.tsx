import React, { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { ATELIER_VERSION } from "@atelier/shared";
import { Centered, ConfirmDialog, isDialogOpen, Toaster, Unreachable } from "./components/ui.js";
import { NewArtifactDialog, NewProjectDialog, ShortcutsDialog } from "./components/workspace/Dialogs.js";
import { CommandPalette } from "./components/workspace/CommandPalette.js";
import { api } from "./lib/api.js";
import { keyName } from "./lib/keyboard.js";
import { useLocation } from "./lib/nav.js";
import { shouldReload } from "./lib/outdated.js";
import { openOverlay, useOverlay } from "./lib/overlays.js";
import { lazyPart, loadAllParts } from "./lib/parts.js";
import "./lib/print.js";
import { SIGNED_OUT, useServerData } from "./lib/serverData.js";
import { remember } from "./lib/storage.js";
import { WorkspaceProvider } from "./lib/workspace.js";
import { LoginPage } from "./pages/LoginPage.js";

const WorkspacePage = lazyPart(() => import("./pages/WorkspacePage.js").then((m) => m.WorkspacePage));
const ProjectPage = lazyPart(() => import("./pages/ProjectPage.js").then((m) => m.ProjectPage));
const StudioPage = lazyPart(() => import("./pages/StudioPage.js").then((m) => m.StudioPage));
const PublicSharePage = lazyPart(() => import("./pages/PublicSharePage.js").then((m) => m.PublicSharePage));

interface AppErrorState {
  error: Error | null;
  isUnreachable: boolean;
  /** Loading the page again would not help. */
  isFinal: boolean;
}

class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, AppErrorState> {
  override state: AppErrorState = { error: null, isUnreachable: false, isFinal: false };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error) {
    void shouldReload(error, () => this.setState({ isUnreachable: true })).then((reload) => {
      if (reload) window.location.reload();
      else this.setState({ isFinal: true });
    });
  }

  override render() {
    if (this.state.error && !this.state.isFinal) return this.state.isUnreachable ? <Unreachable /> : null;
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
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && keyName(e) === "k") {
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
      } else if (keyName(e) === "n") {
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
  const isShare = route.name === "share";
  const {
    data: session,
    error: sessionError,
    isUnreachable,
    reload: refreshSession,
  } = useServerData(async () => (isShare ? null : api.session()), [isShare]);
  const [chosenTheme, setChosenTheme] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light"
  );
  const [isPrinting, setIsPrinting] = useState(false);
  // Paper is always light.
  const theme = isPrinting ? "light" : chosenTheme;

  useEffect(() => {
    window.addEventListener(SIGNED_OUT, refreshSession);
    return () => window.removeEventListener(SIGNED_OUT, refreshSession);
  }, [refreshSession]);

  const isSignedIn = session !== null && (session.mode !== "production" || session.authenticated);
  useEffect(() => {
    if (!isSignedIn) return;
    const timer = setTimeout(() => loadAllParts().catch(() => {}), 2_000);
    return () => clearTimeout(timer);
  }, [isSignedIn]);

  const toggleTheme = useCallback(() => {
    setChosenTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      remember("localStorage", "atelier_theme", next);
      return next;
    });
  }, []);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  useEffect(() => {
    const before = () => flushSync(() => setIsPrinting(true));
    const after = () => setIsPrinting(false);
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, []);

  if (route.name === "share") {
    return <PublicSharePage slug={route.slug} version={route.version} theme={theme} onToggleTheme={toggleTheme} />;
  }

  if (isUnreachable) return <Unreachable />;
  if (sessionError) {
    return (
      <Centered>
        <div>{sessionError.message}</div>
        <button type="button" onClick={() => void refreshSession()} className="sp-btn sp-btn-ghost sp-btn-lg">
          Try again
        </button>
      </Centered>
    );
  }
  if (!session) return null;

  const appVersion = session.version || ATELIER_VERSION;
  if (!isSignedIn) {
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
            await refreshSession();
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
