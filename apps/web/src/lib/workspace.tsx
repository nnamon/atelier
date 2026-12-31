import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ArtifactSummary, ProjectSummary } from "@atelier/shared";
import { toast } from "../components/ui.js";
import { getOrCreateSessionActor } from "./actor.js";
import { api, type ActiveArtifacts } from "./api.js";
import { errorMessage } from "./format.js";
import { navigate, studioPath } from "./nav.js";
import { useServerData } from "./serverData.js";
import { watchWorkspace } from "./watchWorkspace.js";

interface Workspace {
  artifacts: ArtifactSummary[];
  projects: ProjectSummary[];
  active: ActiveArtifacts;
  loaded: boolean;
  error: Error | null;
  isUnreachable: boolean;
  openThreadCount: number;
  /** Bumps on every server-side change, for views that fetch their own data. */
  revision: number;
  refresh: () => Promise<void>;
  star: (a: Pick<ArtifactSummary, "id" | "starred">) => Promise<void>;
  move: (a: Pick<ArtifactSummary, "id" | "title">, project: string | null) => Promise<void>;
  duplicate: (id: string) => Promise<void>;
  trash: (a: Pick<ArtifactSummary, "id" | "title">) => Promise<boolean>;
}

const NOTHING: Pick<Workspace, "artifacts" | "projects" | "active"> = { artifacts: [], projects: [], active: {} };

const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace(): Workspace {
  const ws = useContext(WorkspaceContext);
  if (!ws) throw new Error("useWorkspace must be used inside WorkspaceProvider");
  return ws;
}

/** Holds the artifact and project lists for the library, palette, and pickers, kept live over a WebSocket. */
export const WorkspaceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [revision, setRevision] = useState(0);
  const { data, error, isUnreachable, reload: refresh } = useServerData(async () => {
    const [{ artifacts, active }, { projects }] = await Promise.all([api.listArtifacts(), api.listProjects()]);
    return { artifacts, active, projects };
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = watchWorkspace(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        setRevision((r) => r + 1);
        void refresh();
      }, 250);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [refresh]);

  const value = useMemo<Workspace>(() => {
    const attempt = async (action: () => Promise<unknown>, fallback: string): Promise<boolean> => {
      try {
        await action();
        await refresh();
        return true;
      } catch (err) {
        toast(errorMessage(err, fallback), { error: true });
        return false;
      }
    };
    return {
      ...(data ?? NOTHING),
      loaded: data !== null,
      error,
      isUnreachable,
      revision,
      refresh,
      openThreadCount: data?.artifacts.reduce((n, a) => n + a.openAnnotationCount, 0) ?? 0,
      star: async (a) => {
        await attempt(() => api.updateArtifact(a.id, { starred: !a.starred }), "Could not update star");
      },
      move: async (a, project) => {
        const ok = await attempt(() => api.updateArtifact(a.id, { project }), "Could not move artifact");
        if (ok) toast(project ? `Moved “${a.title}” to ${project}` : `Removed “${a.title}” from its project`);
      },
      duplicate: async (id) => {
        await attempt(async () => {
          const { artifact } = await api.duplicateArtifact(id, getOrCreateSessionActor().label);
          navigate(studioPath(artifact.slug));
          toast("Created a private copy");
        }, "Could not duplicate");
      },
      trash: async (a) => {
        const ok = await attempt(() => api.trashArtifact(a.id), "Could not delete");
        if (ok) {
          toast(`Moved “${a.title}” to Trash`, {
            action: {
              label: "Undo",
              onClick: () => void attempt(() => api.untrashArtifact(a.id), "Could not restore"),
            },
          });
        }
        return ok;
      },
    };
  }, [data, error, isUnreachable, revision, refresh]);

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
};
