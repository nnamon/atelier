import type { AnnotationAnchor, PresenceActor } from "./schemas.js";

/**
 * WebSocket messages exchanged on `/ws?artifactId=...`
 */
export type ClientWsMessage =
  | { type: "yjs_sync_step1"; stateVectorBase64: string; roomEpoch?: string }
  | { type: "yjs_update"; updateBase64: string; roomEpoch?: string }
  | { type: "awareness_update"; updateBase64: string }
  | {
      type: "presence_update";
      actor: Omit<PresenceActor, "updatedAt" | "actorType">;
    }
  | { type: "ping" };

export type ServerWsMessage =
  | {
      type: "init";
      artifactId: string;
      roomEpoch: string;
      selfActorId?: string;
      yjsStateBase64: string;
      presence: PresenceActor[];
      latestVersion: number;
    }
  | { type: "yjs_update"; updateBase64: string; origin?: string }
  | { type: "awareness_update"; updateBase64: string }
  | { type: "peer_left"; awarenessClientId: number }
  | { type: "presence_state"; presence: PresenceActor[] }
  | {
      type: "artifact_event";
      event:
        | "revision_created"
        | "annotation_updated"
        | "feedback_dispatched"
        | "asset_updated"
        | "kv_updated"
        | "meta_updated"
        | "trashed";
      artifactId: string;
      version?: number;
      actorLabel?: string;
    }
  | { type: "pong" };

/** Messages on `/ws/workspace`, which tells an open library to refetch. It answers any message with a pong. */
export type WorkspaceWsMessage = { type: "changed" } | { type: "pong" };

export interface SandboxPinItem {
  id: string;
  number: number;
  authorLabel: string;
  shortLabel: string;
  body: string;
  color: string;
  active: boolean;
  anchor: AnnotationAnchor;
}

/**
 * Typed postMessage protocol between the Studio/Viewer parent frame
 * and the opaque-origin (`sandbox="allow-scripts ..."`) artifact iframe.
 */
export type SandboxToHostMessage =
  | {
      channel: "atelier-sandbox";
      nonce: string;
      type: "ready";
    }
  | {
      channel: "atelier-sandbox";
      nonce: string;
      type: "kv_request";
      requestId: string;
      op: "get" | "set" | "delete" | "list";
      key?: string;
      value?: unknown;
    }
  | {
      channel: "atelier-sandbox";
      nonce: string;
      type: "runtime_error";
      message: string;
      stack?: string;
    }
  | {
      channel: "atelier-sandbox";
      nonce: string;
      type: "annotate_pick";
      anchor: AnnotationAnchor;
    }
  | {
      channel: "atelier-sandbox";
      nonce: string;
      type: "select_annotation";
      annotationId: string;
    }
  | {
      channel: "atelier-sandbox";
      nonce: string;
      type: "pointer_move";
      xPct: number;
      yPct: number;
    }
  | {
      channel: "atelier-sandbox";
      nonce: string;
      type: "scroll_top";
      scrollTop: number;
      maxScrollTop?: number;
    }
  | {
      channel: "atelier-sandbox";
      nonce: string;
      type: "slide_change";
      slideIndex: number;
      totalSlides: number;
    }
  | {
      channel: "atelier-sandbox";
      nonce: string;
      type: "capture_response";
      requestId: string;
      dataUrl?: string;
      error?: string;
    }
  | {
      channel: "atelier-sandbox";
      nonce: string;
      type: "picture";
      theme: "light" | "dark";
      bytes: ArrayBuffer;
      mimeType: string;
      viewportWidth: number;
      /** The page may still have been loading, so another picture may follow. */
      isDraft: boolean;
    };

export type HostToSandboxMessage =
  | {
      channel: "atelier-host";
      nonce: string;
      type: "kv_response";
      requestId: string;
      ok: boolean;
      result?: unknown;
      error?: string;
    }
  | {
      channel: "atelier-host";
      nonce: string;
      type: "set_theme";
      theme: "light" | "dark";
    }
  | {
      channel: "atelier-host";
      nonce: string;
      type: "set_annotate_mode";
      enabled: boolean;
    }
  | {
      channel: "atelier-host";
      nonce: string;
      type: "highlight_anchor";
      anchor: AnnotationAnchor | null;
    }
  | {
      channel: "atelier-host";
      nonce: string;
      type: "sync_pins";
      pins: SandboxPinItem[];
    }
  | {
      channel: "atelier-host";
      nonce: string;
      type: "set_chrome_inset";
      topPx: number;
    }
  | {
      channel: "atelier-host";
      nonce: string;
      type: "set_slide";
      slideIndex: number;
    }
  | {
      channel: "atelier-host";
      nonce: string;
      type: "capture_request";
      requestId: string;
    };

/** `GET /api/backups`. Backups are optional, so most fields exist only once they are turned on. */
export type BackupStatus =
  | { enabled: false }
  | {
      enabled: true;
      running: boolean;
      /** When the newest backup was last known to match the live data. */
      lastBackupAt: string | null;
      /** Why the latest attempt failed; null once one succeeds. */
      error: string | null;
      snapshots: number;
      oldestAt: string | null;
      folder: string;
      intervalMinutes: number;
      freeBytes: number | null;
      lowDisk: boolean;
    };
