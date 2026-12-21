import React, { useEffect, useState } from "react";
import { ATELIER_VERSION } from "@atelier/shared";
import { api, type SessionInfo } from "./lib/api.js";
import { LibraryPage } from "./pages/LibraryPage.js";
import { StudioPage } from "./pages/StudioPage.js";
import { PublicSharePage } from "./pages/PublicSharePage.js";
import { LoginPage } from "./pages/LoginPage.js";

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseLocation() {
  const path = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  const embedMode = params.get("embed") === "1";
  const vRaw = params.get("v");
  const version = vRaw && Number.isFinite(Number(vRaw)) ? Number(vRaw) : undefined;

  const shareMatch = path.match(/^\/s\/([^/]+)\/?$/);
  if (shareMatch) {
    return { route: "share" as const, slug: safeDecode(shareMatch[1]!), version, embedMode };
  }

  const studioMatch = path.match(/^\/a\/([^/]+)\/?$/);
  if (studioMatch) {
    return { route: "studio" as const, idOrSlug: safeDecode(studioMatch[1]!), embedMode };
  }

  return { route: "library" as const, embedMode };
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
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

export const App: React.FC = () => {
  return (
    <AppErrorBoundary>
      <AppInner />
    </AppErrorBoundary>
  );
};

const AppInner: React.FC = () => {
  const [loc, setLoc] = useState(parseLocation);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light"
  );

  useEffect(() => {
    const onPop = () => setLoc(parseLocation());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const refreshSession = () => {
    setSessionError(null);
    api
      .session()
      .then(setSession)
      .catch((err) => {
        setSessionError(err instanceof Error ? err.message : "Unable to reach Atelier server");
      });
  };

  useEffect(() => {
    if (loc.route !== "share") {
      refreshSession();
    }
  }, [loc.route]);

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
    localStorage.setItem("atelier_theme", next);
  };

  const navigate = (to: string) => {
    const suffix = loc.embedMode && !to.includes("embed=") ? (to.includes("?") ? "&embed=1" : "?embed=1") : "";
    window.history.pushState({}, "", `${to}${suffix}`);
    setLoc(parseLocation());
  };

  if (loc.route === "share") {
    return (
      <PublicSharePage
        slug={loc.slug}
        version={loc.version}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
    );
  }

  if (sessionError) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-3 p-6">
        <div className="mono text-xs text-[var(--danger)]">{sessionError}</div>
        <button type="button" onClick={refreshSession} className="sp-btn sp-btn-ghost">
          Retry Connection
        </button>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="w-full h-full flex items-center justify-center mono text-xs text-[var(--fg-muted)]">
        Connecting…
      </div>
    );
  }

  const appVersion = session.version || ATELIER_VERSION;

  if (session.mode === "production" && !session.authenticated) {
    return <LoginPage appVersion={appVersion} onSuccess={refreshSession} />;
  }

  if (loc.route === "studio") {
    return (
      <StudioPage
        idOrSlug={loc.idOrSlug}
        embedMode={loc.embedMode}
        theme={theme}
        appVersion={appVersion}
        onToggleTheme={toggleTheme}
        onBack={() => navigate("/")}
      />
    );
  }

  return (
    <LibraryPage
      theme={theme}
      embedMode={loc.embedMode}
      appVersion={appVersion}
      serverMode={session.mode}
      onToggleTheme={toggleTheme}
      onOpenArtifact={(slug) => navigate(`/a/${encodeURIComponent(slug)}`)}
      showLogout={session.mode === "production"}
      onLogout={async () => {
        await api.logout();
        refreshSession();
      }}
    />
  );
};
